// Slack → ClickUp Migration Center • Cloudflare Worker (ES module) • 3.7.0
// Built from src/ by build.mjs. Change the sources, not this file.

// ── core ──────────────────────────────────────────────────────────────────
// Small helpers shared by every module. No network access, no stored state.
const enc=new TextEncoder();

// Every text a person reads exists in Turkish and in English. T(turkish, english) keeps both, J`…` joins
// texts with plain parts, and the reader's language is picked when an answer leaves the Worker.
const T=(tr,en)=>({tr,en});
const isText=x=>typeof x?.tr==='string'&&typeof x.en==='string';
function J(glue,...parts){
  const side=k=>glue.reduce((out,piece,i)=>out+piece+(i<parts.length?isText(parts[i])?parts[i][k]:parts[i]:''),'');
  return T(side('tr'),side('en'));
}
const plural=(n,one)=>n+' '+one+(n===1?'':'s');
function inLanguage(x,lang){
  if(Array.isArray(x))return x.map(v=>inLanguage(v,lang));
  if(!x||typeof x!=='object')return x;
  return isText(x)?x[lang]:Object.fromEntries(Object.entries(x).map(([k,v])=>[k,inLanguage(v,lang)]));
}
// Stored texts keep both languages as JSON. Rows of earlier releases are plain Turkish.
const packed=(x,max=400)=>isText(x)?JSON.stringify(T(x.tr.slice(0,max),x.en.slice(0,max))):String(x).slice(0,max);
function unpacked(s){
  if(typeof s==='string'&&s.startsWith('{"tr":'))try{return JSON.parse(s)}catch{}
  return s;
}
class Stop extends Error{
  constructor(text){super(isText(text)?text.tr:text);this.text=text}
}
function check(ok,why){if(!ok)throw new Stop(why)}

async function hash(s){
  const buf=await crypto.subtle.digest('SHA-256',enc.encode(s));
  return [...new Uint8Array(buf)].map(x=>x.toString(16).padStart(2,'0')).join('');
}
const now=()=>Math.floor(Date.now()/1000);
const rand=()=>crypto.randomUUID().replaceAll('-','');
const sleep=ms=>new Promise(done=>setTimeout(done,ms));
const mail=s=>String(s||'').toLowerCase().trim();
const stamp=t=>typeof t==='string'&&/^\d{10}\.\d{6}$/.test(t);
const slackUID=id=>typeof id==='string'&&/^[UW][A-Z0-9]+$/.test(id);
const recordID=id=>typeof id==='string'&&/^[a-f0-9]{32}$/.test(id);
const clickID=x=>typeof x==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(x);
const cleanName=n=>String(n||'').replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,' ').trim().slice(0,80);
const htmlSafe=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const byLabel=(a,b)=>a.label.localeCompare(b.label,'tr');
const WEEK=7*24*60*60;
const scopeOf=s=>s.team+'-'+s.workspace;

// AES-GCM with bound context: a record copied to another row or user cannot be opened.
async function aesKey(secret){
  const bytes=await crypto.subtle.digest('SHA-256',enc.encode(secret));
  return crypto.subtle.importKey('raw',bytes,'AES-GCM',false,['encrypt','decrypt']);
}
async function lockValue(secret,context,value){
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const out=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(context)},await aesKey(secret),enc.encode(JSON.stringify(value)));
  return btoa(String.fromCharCode(...iv,...new Uint8Array(out)));
}
async function openValue(secret,context,text){
  const raw=Uint8Array.from(atob(text),c=>c.charCodeAt(0));
  const out=await crypto.subtle.decrypt({name:'AES-GCM',iv:raw.slice(0,12),additionalData:enc.encode(context)},await aesKey(secret),raw.slice(12));
  return JSON.parse(new TextDecoder().decode(out));
}

// ── http ──────────────────────────────────────────────────────────────────
// Every call to Slack and ClickUp goes through here, so failures are classified once:
//   wait      seconds until the provider accepts calls again (HTTP 429)
//   rejected  the provider refused the request, nothing was created (4xx)
//   transient the outcome is unknown or temporary (timeout, network, 5xx, unreadable answer)

const meter={http:0};
const quotas=new Map();
const tidy=x=>String(x??'').replace(/[^\p{L}\p{N} .,:;_/()'-]/gu,' ').replace(/\s+/g,' ').trim().slice(0,140);
function resetIn(res){
  const after=Number(res.headers.get('Retry-After'));
  if(after>0)return after;
  let at=Number(res.headers.get('X-RateLimit-Reset'));
  if(at>1e12)at/=1000;
  return at>now()?at-now():0;
}
function noteQuota(authorization,res){
  const left=res.headers.get('X-RateLimit-Remaining'),seconds=resetIn(res);
  if(left===null||!authorization||!seconds)return;
  if(quotas.size>400)quotas.clear();
  quotas.set(authorization,{left:Number(left),until:now()+Math.ceil(seconds)});
}
// Seconds until this token has room again. Zero when unknown or free.
function quotaWait(token){
  const q=quotas.get('Bearer '+token);
  return q&&q.left<1&&q.until>now()?q.until-now():0;
}
async function timed(url,options,ms){
  meter.http++;
  return fetch(url,{...options,redirect:'manual',signal:AbortSignal.timeout(ms)});
}
// Cloudflare allows six open connections per invocation. An answer nobody reads would keep one of them.
const discard=res=>{res.body?.cancel().catch(()=>{})};
const rejections=new Set([400,401,403,404,405,409,410,413,415,422]);

// Never follow a redirect with OAuth credentials. Only locally written messages reach the
// browser; the provider's own wording is kept in "detail" for the owner's event log.
async function requestJSON(url,options,label,ms=18000){
  let res;
  try{res=await timed(url,options,ms)}
  catch(e){
    const late=e?.name==='TimeoutError'||e?.name==='AbortError';
    throw Object.assign(new Stop(J`${label} • ${late?T('Zaman aşımı.','Timed out.'):T('API bağlantısı kurulamadı.','The API could not be reached.')}`),{transient:true,detail:late?'timeout':'network'});
  }
  noteQuota(options.headers?.Authorization,res);
  if(res.ok){
    let j;
    try{j=await res.json()}catch{throw Object.assign(new Stop(J`${label} • ${T('API yanıtı okunamadı.','The answer could not be read.')}`),{transient:true,status:res.status,detail:'invalid json'})}
    if(!j||typeof j!=='object')throw Object.assign(new Stop(J`${label} • ${T('Boş yanıt.','Empty answer.')}`),{transient:true,status:res.status,detail:'empty'});
    return j;
  }
  if(res.status===429){
    discard(res);
    throw Object.assign(new Stop(J`${label} • ${T('Kota doldu. Kısa süre sonra devam edilecek.','Rate limit reached. It continues shortly.')}`),{wait:Math.min(3600,Math.max(1,Math.ceil(resetIn(res)||62))),status:429});
  }
  let detail='';
  try{
    const text=(await res.text()).slice(0,2000);
    let j={};try{j=JSON.parse(text)}catch{}
    detail=tidy([j.ECODE,j.err||j.message||j.error].filter(x=>typeof x==='string').join(' '));
  }catch{}
  const e=new Stop(J`${label} • HTTP ${res.status}.${res.status===413?T(' ClickUp dosyayı boyutu nedeniyle reddetti.',' ClickUp refused the file because of its size.'):res.status===401?T(' Hesabı yeniden bağla.',' Connect the account again.'):''}`);
  e.status=res.status;e.detail=detail;
  if(rejections.has(res.status)||res.status>=300&&res.status<400)e.rejected=true;else e.transient=true;
  throw e;
}

// Cloudflare stopped the invocation at its request or query limit. Regular on the Free plan.
const platformLimit=e=>/subrequests|too many api requests/i.test(String(e?.message));

const deadLogin=new Set(['invalid_auth','not_authed','token_revoked','token_expired','account_inactive','missing_scope','org_login_required','no_permission']);
const slackHiccup=new Set(['internal_error','fatal_error','service_unavailable','request_timeout','ratelimited']);
async function call(url,token,label,body){
  const j=await requestJSON(url,{method:body?'POST':'GET',
    headers:{Authorization:'Bearer '+token,Accept:'application/json',...(body?{'Content-Type':'application/json'}:{})},
    ...(body?{body:JSON.stringify(body)}:{})},label);
  if(j.ok===false){
    const code=tidy(j.error);
    const e=new Stop(J`${label} • ${deadLogin.has(code)||['channel_not_found','not_in_channel','thread_not_found'].includes(code)?code:T('erişim sağlanamadı','no access')}`);
    e.code=code;e.detail=code;
    if(slackHiccup.has(code))e.transient=true;else e.rejected=true;
    throw e;
  }
  return j;
}
const stCall=(token,op,params={})=>call('https://slack.com/api/'+op+'?'+new URLSearchParams(params),token,'Slack '+op);
const cuCall=(token,path,label,body)=>call('https://api.clickup.com/api/'+path,token,J`ClickUp ${label}`,body);

function rowsOf(j,key){
  const rows=[j?.data,j?.[key],j?.data?.[key],j].find(Array.isArray);
  check(rows,T('ClickUp • '+key+' yanıtı doğrulanamadı.','ClickUp • The answer about '+key+' could not be verified.'));
  return rows;
}
async function slackPages(token,op,params,key,limit=200){
  const out=[];let cursor='';
  for(let n=0;n<40;n++){
    const j=await stCall(token,op,{...params,limit,...(cursor?{cursor}:{})});
    check(Array.isArray(j[key]),T('Slack listesi eksik.','The Slack list is incomplete.'));
    out.push(...j[key]);
    const next=j.response_metadata?.next_cursor;
    if(!next)return out;
    check(next!==cursor,T('Slack listesi ilerlemedi.','The Slack list did not move on.'));cursor=next;
  }
  throw new Stop(T('Slack sayfa sınırı aşıldı. Eksik liste kullanılmadı.','Slack returned too many pages. The incomplete list was not used.'));
}
const nextCursor=j=>j.next_cursor||j.pagination?.next_cursor||j.data?.next_cursor||j.data?.pagination?.next_cursor||'';
async function clickPages(token,path,key,params=''){
  const rows=[];let cursor='';
  for(let n=0;n<40;n++){
    const j=await cuCall(token,path+'?limit=50'+params+(cursor?'&cursor='+encodeURIComponent(cursor):''),T('listesi','list'));
    rows.push(...rowsOf(j,key));
    const next=nextCursor(j);
    if(!next){
      check(!j.has_more&&!j.data?.has_more&&!j.pagination?.has_more&&!j.data?.pagination?.has_more,T('ClickUp listesi eksik.','The ClickUp list is incomplete.'));
      return rows;
    }
    check(next!==cursor,T('ClickUp listesi ilerlemedi.','The ClickUp list did not move on.'));cursor=next;
  }
  throw new Stop(T('ClickUp sayfa sınırı aşıldı. Eksik liste kullanılmadı.','ClickUp returned too many pages. The incomplete list was not used.'));
}

// ── config ────────────────────────────────────────────────────────────────
// Installation settings, branding and roles.

// Appearance is independent of the list of identities allowed into the workspace.
const defaults={"name": "Migration Center", "domain": "", "team": "", "workspace": "", "admins": "", "logo": "", "color": "#5941ce", "language": "tr"};
const version='3.7.0';
const companyDomain=env=>mail(env.ALLOWED_EMAIL_DOMAIN??defaults.domain);
const matchesDomain=(email,domain)=>/^[^@\s]+@[^@\s]+$/.test(mail(email))&&mail(email).split('@')[1]===domain;
const allowed=(env,email)=>matchesDomain(email,companyDomain(env));
const colleague=(email,s)=>matchesDomain(email,mail(s.email).split('@')[1]);
// Somebody who joined Slack with a private address goes by the company address that EMAIL_ALIASES gives for it:
// "name@mail.example.com=name@example.org, …". It only says which ClickUp account is theirs. Signing in still takes both accounts.
function slackMail(env,email){
  const own=mail(email);
  for(const pair of String(env.EMAIL_ALIASES||'').split(/[,;\n]+/)){
    const [from,to]=pair.split('=').map(mail);
    if(from&&to&&from===own)return to;
  }
  return own;
}
const spaces=env=>({team:env.SLACK_TEAM_ID??defaults.team,workspace:env.CLICKUP_WORKSPACE_ID??defaults.workspace});
// The line above every moved message is read by the whole company, so it has one language. The interface follows each reader.
const messageLanguage=env=>String(env.MESSAGE_LANGUAGE||defaults.language).trim().toLowerCase()==='en'?'en':'tr';
const vaultReady=env=>env.MIGRATION_KEY?.length>=32&&env.MIGRATION_KEY!==env.SESSION_SECRET;

const admins=env=>[...new Set((env.MIGRATION_ADMINS??defaults.admins).split(',').map(mail).filter(Boolean))];
const admin=(s,env)=>!!s.email&&admins(env).includes(s.email);
// Views that cut across people (event log, directory, undelivered messages) belong to one person.
// Several administrators without MIGRATION_OWNER means nobody sees them.
function ownerEmail(env){
  const list=admins(env),chosen=mail(env.MIGRATION_OWNER);
  if(chosen)return list.includes(chosen)?chosen:'';
  return list.length===1?list[0]:'';
}
const owner=(s,env)=>!!s.email&&ownerEmail(env)===s.email;

function cfg(env){
  check(['SLACK_CLIENT_ID','SLACK_CLIENT_SECRET','CLICKUP_CLIENT_ID','CLICKUP_CLIENT_SECRET','APP_ORIGIN'].every(k=>env[k]?.trim())
    &&env.SESSION_SECRET?.length>=32&&env.DB?.prepare,T('Worker ayarları eksik. Değişkenleri ve DB bağlantısını kontrol et.','The Worker settings are incomplete. Check the variables and the DB binding.'));
  check(/^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(companyDomain(env)),T('ALLOWED_EMAIL_DOMAIN için tek bir şirket alan adı gerekli.','ALLOWED_EMAIL_DOMAIN needs exactly one company domain.'));
  check(/^T[A-Z0-9]+$/.test(spaces(env).team)&&/^\d+$/.test(spaces(env).workspace),T('Çalışma alanı kimliği hatalı.','The workspace ID is not valid.'));
}
function branding(env){
  const name=cleanName(env.COMPANY_NAME||defaults.name).trim()||'Migration Center';
  const raw=String(env.COMPANY_LOGO_URL??(name===defaults.name?defaults.logo:'')).trim();
  const color=String(env.BRAND_COLOR||defaults.color).trim();
  let logo='',origin='';
  if(/^data:image\/(?:png|webp|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(raw)&&raw.length<200000)logo=raw;
  else if(/^https:\/\//i.test(raw)&&raw.length<=2048){
    try{
      const u=new URL(raw);
      if(!u.username&&!u.password&&/^https:\/\/[a-z0-9.-]+(?::[0-9]+)?$/i.test(u.origin)){logo=u.href;origin=u.origin}
    }catch{}
  }
  const accent=/^#[a-f0-9]{6}$/i.test(color)?color:'#5941ce';
  return {name:htmlSafe(name),domain:htmlSafe(companyDomain(env)),logo:htmlSafe(logo),origin,accent,ink:labelOn(accent)};
}
// Dark or white label, whichever is readable on the chosen colour.
function labelOn(color){
  const l=color.slice(1).match(/../g).map(v=>Number.parseInt(v,16)/255).map(v=>v<0.04045?v/12.92:((v+.055)/1.055)**2.4);
  return l[0]*.2126+l[1]*.7152+l[2]*.0722>.179?'#11142b':'#fff';
}
// New installs list group metadata. Only explicit full mode requests group history.
function groupMode(env){
  const flag=String(env.ENABLE_GROUP_DMS??'').trim().toLowerCase();
  return flag==='true'?'full':flag===''||flag==='list'?'list':'off';
}
function groupAccess(s,env){
  if(groupMode(env)==='off')return {read:false,history:false,note:T('Grup DM’leri Worker ayarında kapalı. Taşımak için ENABLE_GROUP_DMS=true kullan.','Group DMs are turned off in the Worker settings. Set ENABLE_GROUP_DMS=true to move them.')};
  if(!s.groupRead&&!s.groups)return {read:false,history:false,note:T('Grup DM’leri için Slack’te mpim:read iznini ekle. Çıkış yapıp hesaplarını yeniden bağla.','Group DMs need the mpim:read scope in Slack. Then sign out and connect your accounts again.')};
  if(groupMode(env)==='list')return {read:true,history:false,note:T('Grup DM’leri yalnızca listelenir. Taşımak için ENABLE_GROUP_DMS=true ve mpim:history izniyle yeniden bağlan.','Group DMs are only listed. To move them, set ENABLE_GROUP_DMS=true and connect again with the mpim:history scope.')};
  if(!s.groups)return {read:true,history:false,note:T('Grup DM’lerini taşımak için Slack’te mpim:history iznini ekleyip yeniden bağlan.','To move group DMs, add the mpim:history scope in Slack and connect again.')};
  return {read:true,history:true,note:''};
}

// ── store ─────────────────────────────────────────────────────────────────
// D1 schema, event log and small settings. Message text, file bytes and tokens never enter these tables.

const schema='3';
const tables=[
  // Receipts shared with every earlier release. Keep the key format: it is what prevents duplicates.
  'CREATE TABLE IF NOT EXISTS sent(k TEXT PRIMARY KEY,state TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS mc_login(space TEXT,actor TEXT,login TEXT,expires INTEGER,PRIMARY KEY(space,actor,login))',
  'CREATE TABLE IF NOT EXISTS mc_slack_tokens(ref TEXT PRIMARY KEY,space TEXT NOT NULL,actor TEXT NOT NULL,secret TEXT NOT NULL,ver INTEGER NOT NULL DEFAULT 1,lease TEXT,until INTEGER NOT NULL DEFAULT 0)',
  'CREATE TABLE IF NOT EXISTS mc_slack_links(job TEXT PRIMARY KEY,ref TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS mc_slack_by_ref ON mc_slack_links(ref)',
  'CREATE TABLE IF NOT EXISTS mc_index(space TEXT,actor TEXT,email TEXT,items TEXT,seen INTEGER,PRIMARY KEY(space,actor))',
  'CREATE TABLE IF NOT EXISTS mc_dm_grants(space TEXT NOT NULL,actor TEXT NOT NULL,login TEXT NOT NULL,expires INTEGER NOT NULL,secret TEXT NOT NULL,PRIMARY KEY(space,actor))',
  // One row per permission. The remaining columns served the 2.x engine and stay for rollbacks.
  'CREATE TABLE IF NOT EXISTS mc_jobs(id TEXT PRIMARY KEY,space TEXT NOT NULL,actor TEXT NOT NULL,source TEXT NOT NULL,label TEXT NOT NULL,priv INTEGER NOT NULL,secret TEXT,expiry INTEGER,cutoff TEXT,target TEXT,roster TEXT,stage TEXT,marker TEXT,flag TEXT,lease TEXT,until INTEGER,updated INTEGER)',
  'CREATE INDEX IF NOT EXISTS mc_space ON mc_jobs(space,actor)',
  'CREATE INDEX IF NOT EXISTS mc_grants ON mc_jobs(space,source,actor,expiry)',
  // One row per conversation being moved.
  "CREATE TABLE IF NOT EXISTS mc_moves(id TEXT PRIMARY KEY,space TEXT NOT NULL,kind TEXT NOT NULL,source TEXT NOT NULL,actor TEXT NOT NULL DEFAULT '',label TEXT NOT NULL,priv INTEGER NOT NULL DEFAULT 1,target TEXT,target_name TEXT,roster TEXT,stage TEXT NOT NULL DEFAULT 'scan',marker TEXT NOT NULL DEFAULT '',goal TEXT NOT NULL DEFAULT 'scan',run INTEGER NOT NULL DEFAULT 1,opts TEXT NOT NULL DEFAULT '{}',code TEXT NOT NULL DEFAULT '',flag TEXT NOT NULL DEFAULT '',stats TEXT NOT NULL DEFAULT '{}',fails INTEGER NOT NULL DEFAULT 0,next INTEGER NOT NULL DEFAULT 0,lease TEXT,until INTEGER NOT NULL DEFAULT 0,started_by TEXT,created INTEGER,started INTEGER,updated INTEGER,finished INTEGER,UNIQUE(space,kind,source,actor))",
  'CREATE INDEX IF NOT EXISTS mc_moves_run ON mc_moves(run,next)',
  "CREATE TABLE IF NOT EXISTS mc_items(move TEXT NOT NULL,ts TEXT NOT NULL,root TEXT NOT NULL,actor TEXT NOT NULL,state TEXT NOT NULL,note TEXT NOT NULL DEFAULT '',tries INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(move,ts))",
  'CREATE INDEX IF NOT EXISTS mc_items_next ON mc_items(move,state,root,ts)',
  'CREATE INDEX IF NOT EXISTS mc_items_actor ON mc_items(move,actor,state,ts)',
  "CREATE TABLE IF NOT EXISTS mc_replies(move TEXT NOT NULL,ts TEXT NOT NULL,latest TEXT NOT NULL DEFAULT '',marker TEXT NOT NULL DEFAULT '',open INTEGER NOT NULL DEFAULT 1,PRIMARY KEY(move,ts))",
  "CREATE TABLE IF NOT EXISTS mc_authors(move TEXT NOT NULL,actor TEXT NOT NULL,label TEXT NOT NULL,email TEXT NOT NULL DEFAULT '',why TEXT NOT NULL DEFAULT '',pending INTEGER NOT NULL DEFAULT 0,last TEXT NOT NULL DEFAULT '',checked TEXT NOT NULL DEFAULT '',PRIMARY KEY(move,actor))",
  'CREATE INDEX IF NOT EXISTS mc_authors_actor ON mc_authors(actor,pending)',
  // ClickUp message id and attempt time for each receipt: threads and interrupted requests need them.
  "CREATE TABLE IF NOT EXISTS mc_posts(k TEXT PRIMARY KEY,msg TEXT NOT NULL DEFAULT '',at INTEGER NOT NULL DEFAULT 0,prior TEXT NOT NULL DEFAULT '',miss TEXT NOT NULL DEFAULT '')",
  "CREATE TABLE IF NOT EXISTS mc_events(id INTEGER PRIMARY KEY,space TEXT NOT NULL,at INTEGER NOT NULL,level TEXT NOT NULL,actor TEXT NOT NULL DEFAULT '',move TEXT NOT NULL DEFAULT '',code TEXT NOT NULL DEFAULT '',text TEXT NOT NULL)",
  'CREATE INDEX IF NOT EXISTS mc_events_space ON mc_events(space,id)',
  // Messages delivered per hour, for the chart. Counts only.
  'CREATE TABLE IF NOT EXISTS mc_hours(space TEXT NOT NULL,hour INTEGER NOT NULL,sent INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(space,hour))'
];
const ready=new WeakSet();
async function init(db){
  const raw=db.raw??db;
  if(ready.has(raw))return;
  let known={};
  const ask=()=>db.prepare("SELECT k,v FROM mc_meta WHERE k IN ('schema','reread','undm','weighed')").all();
  try{known=Object.fromEntries((await ask().catch(()=>sleep(250).then(ask))).results.map(r=>[r.k,r.v]))}
  // Only a database without this table is a new one. Whatever else went wrong, the next request looks again.
  catch(e){if(await db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE name='mc_meta'").first())throw e}
  if(known.schema!==schema){
    await db.batch(['CREATE TABLE IF NOT EXISTS mc_meta(k TEXT PRIMARY KEY,v TEXT NOT NULL)',...tables].map(sql=>db.prepare(sql)));
    // Permissions given before 3.0 keep their original, narrower terms.
    await db.prepare('ALTER TABLE mc_jobs ADD COLUMN terms INTEGER NOT NULL DEFAULT 1').run().catch(e=>{if(!/duplicate column/i.test(String(e?.message)))throw e});
    await db.batch([
      db.prepare(`INSERT OR IGNORE INTO mc_moves(id,space,kind,source,label,priv,created,updated)
        SELECT lower(hex(randomblob(16))),space,'channel',source,label,priv,?,? FROM mc_jobs WHERE secret IS NOT NULL AND expiry>? AND source!='dm' GROUP BY space,source`).bind(now(),now(),now()),
      db.prepare("INSERT OR REPLACE INTO mc_meta(k,v) VALUES('schema',?)").bind(schema),
      // A 2.6 DM permission ended with its login. Those logins cannot sign out any more, so close them here.
      db.prepare("DELETE FROM mc_dm_grants WHERE login NOT LIKE 'dm-%'"),
      // Scratch tables of the 2.x engine hold author names and addresses. An older release rebuilds them with a scan.
      ...['mc_queue','mc_author_rows','mc_author_scan','mc_author_checks','mc_create'].map(name=>db.prepare('DROP TABLE IF EXISTS '+name))
    ]);
  }
  if(!known.reread)await reread(db);
  // Up to 3.2.2 one failed read of that table set the database up again, and a permission to move conversations became
  // a channel called "DM" that nobody can read. The conversations themselves are rows of their own.
  if(!known.undm)await db.batch([db.prepare("DELETE FROM mc_moves WHERE kind='channel' AND source='dm'"),db.prepare("INSERT OR IGNORE INTO mc_meta(k,v) VALUES('undm','1')")]);
  if(!known.weighed)await weighAgain(db);
  ready.add(raw);
}
// Up to 3.2.4 nobody looked into ClickUp before a transfer. Channels that are ready or waiting, and of which nothing has
// arrived yet, get that look once. It takes a permission that can read them, so the others stay as they are until their
// start. The two minutes are for the release before this one, which would call them ready again without a look.
const weighAgain=db=>db.batch([
  db.prepare(`UPDATE mc_moves AS m SET run=1,next=?,code=CASE code WHEN 'ready' THEN '' ELSE code END
    WHERE NOT EXISTS(SELECT 1 FROM mc_meta WHERE k='weighed') AND kind='channel' AND stage='send' AND (code='ready' OR run=1) AND COALESCE(json_extract(stats,'$.ok'),0)=0
    AND EXISTS(SELECT 1 FROM mc_jobs j WHERE j.space=m.space AND j.source=m.source AND j.secret IS NOT NULL AND j.expiry>? AND j.terms>=2)`).bind(now()+120,now()),
  db.prepare("INSERT OR IGNORE INTO mc_meta(k,v) VALUES('weighed','1')")
]);
// Up to 3.2.0 a permission from 2.x could read a whole channel although it ends at its approval. What was written later is
// missing there, and nothing says so. Those channels are read once more from the start. A finished one is only checked:
// an administrator starts what turns up. The two minutes let a run of the release before this one end first.
async function reread(db){
  const old="EXISTS(SELECT 1 FROM mc_jobs j WHERE j.space=m.space AND j.source=m.source AND j.terms<2)",once="NOT EXISTS(SELECT 1 FROM mc_meta WHERE k='reread')";
  await db.batch([
    // A thread has been read when its last reply is on record.
    db.prepare(`UPDATE mc_replies SET open=1,marker='' WHERE ${once} AND move IN (SELECT id FROM mc_moves m WHERE kind='channel' AND ${old})
      AND (open=1 OR NOT EXISTS(SELECT 1 FROM mc_items i WHERE i.move=mc_replies.move AND i.ts=mc_replies.latest))`),
    db.prepare(`UPDATE mc_moves AS m SET stage='scan',marker='',lease=NULL,until=0,next=?,goal=CASE stage WHEN 'done' THEN 'scan' ELSE goal END,
      run=CASE WHEN code='ready' OR stage='done' AND code='' THEN 1 ELSE run END,code=CASE code WHEN 'ready' THEN '' ELSE code END
      WHERE ${once} AND kind='channel' AND stage!='out' AND ${old}`).bind(now()+120),
    db.prepare("INSERT OR IGNORE INTO mc_meta(k,v) VALUES('reread','1')")
  ]);
}
const setMeta=(db,k,v)=>db.prepare('INSERT OR REPLACE INTO mc_meta(k,v) VALUES(?,?)').bind(k,String(v)).run();
async function getMeta(db,k){return (await db.prepare('SELECT v FROM mc_meta WHERE k=?').bind(k).first())?.v}

// Levels: audit (who allowed or changed what), info, warn, error. Rows are written in one statement.
async function record(db,space,rows){
  if(!rows.length)return;
  const list=rows.map(r=>({at:r.at||now(),level:r.level,actor:r.actor||'',move:r.move||'',code:r.code||'',text:packed(r.text)}));
  await db.prepare(`INSERT INTO mc_events(space,at,level,actor,move,code,text)
    SELECT ?,json_extract(value,'$.at'),json_extract(value,'$.level'),json_extract(value,'$.actor'),json_extract(value,'$.move'),json_extract(value,'$.code'),json_extract(value,'$.text') FROM json_each(?)`)
    .bind(space,JSON.stringify(list)).run();
  // Workers Logs get the technical part only: no names, channels or addresses.
  for(const r of list)if(r.level==='warn'||r.level==='error')console.warn(JSON.stringify({at:r.at,level:r.level,move:r.move,code:r.code}));
}
const audit=(db,space,actor,text,move='')=>record(db,space,[{level:'audit',actor,move,text}]);

const DAY=86400;
async function purge(db){
  const t=now();
  await db.batch([
    db.prepare('DELETE FROM mc_index WHERE seen<=?').bind(t-WEEK),
    db.prepare('DELETE FROM mc_login WHERE expires<=?').bind(t),
    db.prepare('DELETE FROM mc_dm_grants WHERE expires<=?').bind(t),
    db.prepare("UPDATE mc_jobs SET secret=NULL,updated=?,stage='closed',flag='expired' WHERE secret IS NOT NULL AND expiry<=?").bind(t,t),
    db.prepare('DELETE FROM mc_jobs WHERE secret IS NULL AND updated<?').bind(t-30*DAY),
    // Progress details go after a quiet month. Receipts stay, so nothing is ever sent twice.
    ...['mc_items','mc_replies','mc_authors'].map(name=>db.prepare('DELETE FROM '+name+' WHERE move IN (SELECT id FROM mc_moves WHERE updated<?)').bind(t-30*DAY)),
    db.prepare("DELETE FROM mc_events WHERE level!='audit' AND at<?").bind(t-60*DAY),
    db.prepare('DELETE FROM mc_hours WHERE hour<?').bind(Math.floor(t/3600)-60*24),
    db.prepare("DELETE FROM mc_meta WHERE k LIKE 'member-%' AND CAST(v AS INTEGER)<?").bind(t-DAY),
    db.prepare('DELETE FROM mc_slack_links WHERE NOT EXISTS (SELECT 1 FROM mc_jobs j WHERE j.id=mc_slack_links.job AND j.secret IS NOT NULL AND j.expiry>?)').bind(t),
    db.prepare(`DELETE FROM mc_slack_tokens WHERE NOT EXISTS
      (SELECT 1 FROM mc_login l WHERE l.login=mc_slack_tokens.ref AND l.actor=mc_slack_tokens.actor AND l.space=mc_slack_tokens.space AND l.expires>?)
      AND NOT EXISTS (SELECT 1 FROM mc_slack_links r JOIN mc_jobs j ON j.id=r.job WHERE r.ref=mc_slack_tokens.ref
      AND j.actor=mc_slack_tokens.actor AND j.space=mc_slack_tokens.space AND j.secret IS NOT NULL AND j.expiry>?)`).bind(t,t)
  ]);
}
// D1 allows 1,000 queries per invocation. A batch counts once.
function metered(db){
  const m={raw:db.raw??db,used:0};
  const wrap=st=>({st,bind:(...a)=>wrap(st.bind(...a)),run:()=>{m.used++;return st.run()},first:(...a)=>{m.used++;return st.first(...a)},all:()=>{m.used++;return st.all()}});
  m.prepare=sql=>wrap(m.raw.prepare(sql));
  m.batch=list=>{m.used++;return m.raw.batch(list.map(x=>x.st))};
  return m;
}

// ── session ───────────────────────────────────────────────────────────────
// Sign-in with Slack and ClickUp, the encrypted session cookie and Slack token rotation.

const cookieName='__Host-migration';
const sessionSeconds=WEEK;
async function seal(env,s){
  const b=await lockValue(env.SESSION_SECRET,env.APP_ORIGIN,s);
  check(b.length<3800,T('Oturum boyutu tarayıcı sınırını aştı.','The session is too large for the browser.'));
  return cookieName+'='+b+'; Secure; HttpOnly; Path=/; SameSite=Lax; Max-Age='+Math.max(0,s.exp-now());
}
async function openCookie(req,env){
  try{
    const raw=(req.headers.get('Cookie')||'').split(/; */).find(x=>x.startsWith(cookieName+'='));
    if(!raw||raw.length>3900)return {};
    const s=await openValue(env.SESSION_SECRET,env.APP_ORIGIN,raw.slice(cookieName.length+1));
    return s.exp>now()?s:{};
  }catch{return {}}
}
const clearCookie=cookieName+'=; Secure; HttpOnly; Path=/; SameSite=Lax; Max-Age=0';

const slackScopes='im:read,im:history,users:read,users:read.email,files:read,channels:read,channels:history,groups:read,groups:history';
function authURL(env,provider,state){
  const slack=provider==='slack';
  const a=new URL(slack?'https://slack.com/oauth/v2/authorize':'https://app.clickup.com/api');
  a.search=new URLSearchParams({client_id:slack?env.SLACK_CLIENT_ID:env.CLICKUP_CLIENT_ID,
    redirect_uri:env.APP_ORIGIN+'/callback/'+provider,state,
    ...(slack?{team:spaces(env).team,user_scope:slackScopes+({full:',mpim:read,mpim:history',list:',mpim:read',off:''}[groupMode(env)])}:{})});
  return a.href;
}
const slackFixes=new Map([
  ['invalid_client_id',T('SLACK_CLIENT_ID değerini kontrol et.','Check SLACK_CLIENT_ID.')],
  ['bad_client_secret',T('SLACK_CLIENT_SECRET değerini App Credentials ile karşılaştır.','Compare SLACK_CLIENT_SECRET with App Credentials.')],
  ['invalid_client_secret',T('SLACK_CLIENT_SECRET değerini kontrol et.','Check SLACK_CLIENT_SECRET.')],
  ['bad_redirect_uri',T('Slack Redirect URLs ile APP_ORIGIN ve /callback/slack yolunu karşılaştır.','Compare the Slack Redirect URLs with APP_ORIGIN and the path /callback/slack.')],
  ['invalid_code',T('Kod geçersiz veya süresi dolmuş. Slack’i tekrar bağla.','The code is not valid or has expired. Connect Slack again.')],
  ['code_already_used',T('Kod zaten kullanılmış. Slack’i tekrar bağla.','The code was already used. Connect Slack again.')],
  ['oauth_authorization_url_mismatch',T('Slack uygulamasının OAuth sürümünü kontrol et.','Check the OAuth version of the Slack app.')],
  ['missing_scope',T('Slack kullanıcı izinlerini kontrol et.','Check the user scopes in Slack.')]
]);
async function exchange(env,s,provider,q){
  check(s.provider===provider&&s.state&&s.state===q.get('state')&&s.until>now(),T('Giriş doğrulanamadı. Tek sekmeden yeniden bağlan.','The sign-in could not be verified. Connect again from a single tab.'));
  check(q.get('code')&&!q.get('error'),T('İzin verilmedi. Yeniden bağlanabilirsin.','Access was not granted. You can connect again.'));
  const isSlack=provider==='slack';
  const params={code:q.get('code'),client_id:isSlack?env.SLACK_CLIENT_ID:env.CLICKUP_CLIENT_ID,
    client_secret:isSlack?env.SLACK_CLIENT_SECRET:env.CLICKUP_CLIENT_SECRET};
  if(isSlack)params.redirect_uri=env.APP_ORIGIN+'/callback/slack';
  const j=await requestJSON(isSlack?'https://slack.com/api/oauth.v2.access':'https://api.clickup.com/api/v2/oauth/token',
    {method:'POST',headers:{'Content-Type':isSlack?'application/x-www-form-urlencoded':'application/json',Accept:'application/json'},
    body:isSlack?new URLSearchParams(params).toString():JSON.stringify(params)},
    isSlack?'Slack OAuth [S1]':'ClickUp OAuth [C1]');
  const {team,workspace}=spaces(env);
  if(isSlack){
    const token=j.authed_user?.access_token,uid=j.authed_user?.id;
    if(!j.ok)throw new Stop(slackFixes.has(j.error)?J`Slack OAuth [S1] • ${j.error} — ${slackFixes.get(j.error)}`:T('Slack OAuth [S1] • Slack giriş kodunu kabul etmedi.','Slack OAuth [S1] • Slack did not accept the sign-in code.'));
    check(j.team?.id===team,T('Slack [S2] • Şirket çalışma alanıyla giriş yap.','Slack [S2] • Sign in with the company workspace.'));
    check(uid&&token,T('Slack [S3] • Kullanıcı erişimi alınamadı. User Token Scopes ayarlarını kontrol et.','Slack [S3] • No user access was returned. Check the User Token Scopes.'));
    const profile=(await stCall(token,'users.info',{user:uid})).user;
    const email=slackMail(env,profile?.profile?.email);
    check(profile?.id===uid&&!profile.is_bot&&!profile.is_app_user&&!profile.is_stranger&&!profile.deleted,T('Slack [S4] • Kullanıcı hesabı doğrulanamadı.','Slack [S4] • The user account could not be verified.'));
    check(email,T('Slack [S5] • E-posta okunamadı. users:read.email iznini kontrol et.','Slack [S5] • The email address could not be read. Check the users:read.email scope.'));
    check(allowed(env,email),T('Slack [S6] • @'+companyDomain(env)+' uzantılı şirket hesabınla giriş yap.','Slack [S6] • Sign in with your @'+companyDomain(env)+' company account.'));
    const scopes=new Set(String(j.authed_user?.scope||j.scope||'').split(/[, ]+/));
    const groupRead=scopes.has('mpim:read');
    let rotation;
    if(j.authed_user.refresh_token||j.authed_user.expires_in!=null){
      check(vaultReady(env),T('Slack erişim yenilemesi için MIGRATION_KEY gerekli.','Refreshing Slack access needs MIGRATION_KEY.'));
      rotation=readRotation(j.authed_user,token);
    }
    // The intermediate cookie is only for completing the OAuth handshake.
    return {uid,email,st:token,rotation,team,canFiles:scopes.has('files:read'),groups:groupRead&&scopes.has('mpim:history'),groupRead,exp:now()+600};
  }
  check(s.st&&s.team===team&&allowed(env,s.email),T('Önce izinli Slack hesabını bağla.','Connect an allowed Slack account first.'));
  check(j.access_token,T('ClickUp OAuth [C1] • Erişim alınamadı. ClickUp uygulama ayarlarını kontrol et.','ClickUp OAuth [C1] • No access was returned. Check the settings of the ClickUp app.'));
  const ct=j.access_token;
  const [user,teams]=await Promise.all([cuCall(ct,'v2/user',T('hesap','account')),cuCall(ct,'v2/team',T('çalışma alanı','workspace'))]);
  check(user.user?.id&&mail(user.user.email)===s.email,T('Slack ve ClickUp e-posta adresleri aynı olmalı.','Slack and ClickUp have to use the same email address.'));
  const target=teams.teams?.find(t=>String(t.id)===workspace);
  check(target,T('ClickUp çalışma alanı uyuşmuyor. Şirket alanını seç ve kimliğini kontrol et.','The ClickUp workspace does not match. Choose the company workspace and check its ID.'));
  return {st:s.st,canFiles:s.canFiles,groups:s.groups,groupRead:s.groupRead,ct,uid:s.uid,click:String(user.user.id),team,workspace,email:s.email,name:target.name,
    exp:now()+sessionSeconds,session:rand()};
}
async function recordLogin(db,s){
  await db.prepare('INSERT OR REPLACE INTO mc_login VALUES(?,?,?,?)').bind(scopeOf(s),s.uid,s.login,s.exp).run();
}

// Only used when Slack returns rotating credentials. A session and every permission from the same
// authorization share one refresh-token chain.
function readRotation(a,token){
  const seconds=Number(a?.expires_in);
  check(typeof token==='string'&&token&&typeof a?.refresh_token==='string'&&a.refresh_token&&
    Number.isSafeInteger(seconds)&&seconds>0&&(!a.token_type||a.token_type==='user'),T('Slack erişim süresi veya yenileme bilgisi alınamadı. Yeniden bağlan.','Slack returned no expiry or refresh token. Connect again.'));
  return {token,refresh:a.refresh_token,expires:now()+seconds};
}
const rotationContext=(env,s,ver)=>JSON.stringify(['slack-user-rotation-v1',env.APP_ORIGIN,scopeOf(s),s.uid,s.rot,ver]);
async function storeRotation(env,s,rotation){
  check(vaultReady(env),T('Slack yenileme anahtarı kullanılamıyor.','The key for Slack refresh tokens is not available.'));
  s.rot=s.login;
  const secret=await lockValue(env.MIGRATION_KEY,rotationContext(env,s,1),rotation);
  await env.DB.prepare('INSERT INTO mc_slack_tokens(ref,space,actor,secret) VALUES(?,?,?,?)').bind(s.rot,scopeOf(s),s.uid,secret).run();
  // No refresh token is kept in the completed browser session or copied into a permission.
  s.st=null;
}
async function hydrateSlack(env,s,job=null){
  const db=env.DB,space=scopeOf(s);
  const active=()=>job
    ?db.prepare('SELECT 1 AS ok FROM mc_slack_links r JOIN mc_jobs j ON j.id=r.job WHERE r.ref=? AND j.id=? AND j.actor=? AND j.space=? AND j.secret IS NOT NULL AND j.expiry>?').bind(s.rot,job,s.uid,space,now()).first()
    :db.prepare('SELECT 1 AS ok FROM mc_login WHERE login=? AND actor=? AND space=? AND expires>?').bind(s.rot,s.uid,space,now()).first();
  const retry=()=>{throw Object.assign(new Stop(T('Slack erişimi yenileniyor. Birkaç saniye sonra tekrar dene.','Slack access is being refreshed. Try again in a few seconds.')),{wait:3})};
  let lock='';
  try{
    check(await active(),T('Süre doldu veya izin kaldırıldı.','The permission expired or was withdrawn.'));
    const row=await db.prepare('SELECT secret,ver FROM mc_slack_tokens WHERE ref=? AND space=? AND actor=?').bind(s.rot,space,s.uid).first();
    check(row,T('Slack oturumu kapandı.','The Slack session has ended.'));
    const current=await openValue(env.MIGRATION_KEY,rotationContext(env,s,row.ver),row.secret);
    if(current.expires>now()+120){s.st=current.token;return}
    // Compare-and-swap excludes other Workers using this single-use refresh token.
    const lease=rand();
    const claim=await db.prepare('UPDATE mc_slack_tokens SET lease=?,until=? WHERE ref=? AND ver=? AND until<=?')
      .bind(lease,now()+60,s.rot,row.ver,now()).run();
    if(claim.meta.changes!==1)retry();
    lock=lease;
    check(await active(),T('İzin kapalı.','The permission is closed.'));
    const data=await requestJSON('https://slack.com/api/oauth.v2.access',{
      method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded',Accept:'application/json'},
      body:new URLSearchParams({client_id:env.SLACK_CLIENT_ID,client_secret:env.SLACK_CLIENT_SECRET,grant_type:'refresh_token',refresh_token:current.refresh}).toString()
    },T('Slack erişim yenileme','Slack access refresh'));
    const a=data.authed_user?.access_token?data.authed_user:data;
    check(data.ok===true&&(!a.id||a.id===s.uid)&&(!data.team?.id||data.team.id===s.team),T('Slack yenileme doğrulanamadı.','The Slack refresh could not be verified.'));
    const next=readRotation(a,a.access_token);
    const secret=await lockValue(env.MIGRATION_KEY,rotationContext(env,s,row.ver+1),next);
    const put=await db.prepare('UPDATE mc_slack_tokens SET secret=?,ver=ver+1,lease=NULL,until=0 WHERE ref=? AND ver=? AND lease=?')
      .bind(secret,s.rot,row.ver,lease).run();
    check(put.meta.changes===1&&await active(),T('İzin değişti.','The permission changed.'));
    lock='';s.st=next.token;
  }catch(e){
    if(e.wait||e.transient)throw e;
    throw Object.assign(new Stop(T('Slack erişimi yenilenemedi. Hesabı yeniden bağla ve gerekiyorsa kanal iznini yeniden ver.','Slack access could not be refreshed. Connect the account again and renew the channel permission if needed.')),{rotation:true,rejected:true});
  }finally{
    if(lock)await db.prepare('UPDATE mc_slack_tokens SET lease=NULL,until=0 WHERE ref=? AND lease=?').bind(s.rot,lock).run().catch(()=>{});
  }
}

// ── emoji ─────────────────────────────────────────────────────────────────
// Slack emoji names. Generated from emoji-datasource 16.0.0 by Cal Henderson (MIT licence).
// Only needed for older Slack messages: newer ones carry the character itself.
const emojiTable=`😀 grinning|😃 smiley|😄 smile|😁 grin|😆 laughing satisfied|😅 sweat_smile|🤣 rolling_on_the_floor_laughing|😂 joy|🙂 slightly_smiling_face|🙃 upside_down_face|🫠 melting_face|😉 wink|😊 blush|😇 innocent
🥰 smiling_face_with_3_hearts|😍 heart_eyes|🤩 star-struck grinning_face_with_star_eyes|😘 kissing_heart|😗 kissing|☺️ relaxed|😚 kissing_closed_eyes|😙 kissing_smiling_eyes|🥲 smiling_face_with_tear|😋 yum
😛 stuck_out_tongue|😜 stuck_out_tongue_winking_eye|🤪 zany_face grinning_face_with_one_large_and_one_small_eye|😝 stuck_out_tongue_closed_eyes|🤑 money_mouth_face|🤗 hugging_face
🤭 face_with_hand_over_mouth smiling_face_with_smiling_eyes_and_hand_covering_mouth|🫢 face_with_open_eyes_and_hand_over_mouth|🫣 face_with_peeking_eye|🤫 shushing_face face_with_finger_covering_closed_lips
🤔 thinking_face|🫡 saluting_face|🤐 zipper_mouth_face|🤨 face_with_raised_eyebrow face_with_one_eyebrow_raised|😐 neutral_face|😑 expressionless|😶 no_mouth|🫥 dotted_line_face|😶‍🌫️ face_in_clouds|😏 smirk|😒 unamused
🙄 face_with_rolling_eyes|😬 grimacing|😮‍💨 face_exhaling|🤥 lying_face|🫨 shaking_face|🙂‍↔️ head_shaking_horizontally|🙂‍↕️ head_shaking_vertically|😌 relieved|😔 pensive|😪 sleepy|🤤 drooling_face|😴 sleeping
🫩 face_with_bags_under_eyes|😷 mask|🤒 face_with_thermometer|🤕 face_with_head_bandage|🤢 nauseated_face|🤮 face_vomiting face_with_open_mouth_vomiting|🤧 sneezing_face|🥵 hot_face|🥶 cold_face|🥴 woozy_face
😵 dizzy_face|😵‍💫 face_with_spiral_eyes|🤯 exploding_head shocked_face_with_exploding_head|🤠 face_with_cowboy_hat|🥳 partying_face|🥸 disguised_face|😎 sunglasses|🤓 nerd_face|🧐 face_with_monocle|😕 confused
🫤 face_with_diagonal_mouth|😟 worried|🙁 slightly_frowning_face|☹️ white_frowning_face|😮 open_mouth|😯 hushed|😲 astonished|😳 flushed|🥺 pleading_face|🥹 face_holding_back_tears|😦 frowning|😧 anguished|😨 fearful
😰 cold_sweat|😥 disappointed_relieved|😢 cry|😭 sob|😱 scream|😖 confounded|😣 persevere|😞 disappointed|😓 sweat|😩 weary|😫 tired_face|🥱 yawning_face|😤 triumph|😡 rage|😠 angry
🤬 face_with_symbols_on_mouth serious_face_with_symbols_covering_mouth|😈 smiling_imp|👿 imp|💀 skull|☠️ skull_and_crossbones|💩 hankey poop shit|🤡 clown_face|👹 japanese_ogre|👺 japanese_goblin|👻 ghost|👽 alien
👾 space_invader|🤖 robot_face|😺 smiley_cat|😸 smile_cat|😹 joy_cat|😻 heart_eyes_cat|😼 smirk_cat|😽 kissing_cat|🙀 scream_cat|😿 crying_cat_face|😾 pouting_cat|🙈 see_no_evil|🙉 hear_no_evil|🙊 speak_no_evil
💌 love_letter|💘 cupid|💝 gift_heart|💖 sparkling_heart|💗 heartpulse|💓 heartbeat|💞 revolving_hearts|💕 two_hearts|💟 heart_decoration|❣️ heavy_heart_exclamation_mark_ornament|💔 broken_heart|❤️‍🔥 heart_on_fire
❤️‍🩹 mending_heart|❤️ heart|🩷 pink_heart|🧡 orange_heart|💛 yellow_heart|💚 green_heart|💙 blue_heart|🩵 light_blue_heart|💜 purple_heart|🤎 brown_heart|🖤 black_heart|🩶 grey_heart|🤍 white_heart|💋 kiss|💯 100
💢 anger|💥 boom collision|💫 dizzy|💦 sweat_drops|💨 dash|🕳️ hole|💬 speech_balloon|👁️‍🗨️ eye-in-speech-bubble|🗨️ left_speech_bubble|🗯️ right_anger_bubble|💭 thought_balloon|💤 zzz|👋 wave|🤚 raised_back_of_hand
🖐️ raised_hand_with_fingers_splayed|✋ hand raised_hand|🖖 spock-hand|🫱 rightwards_hand|🫲 leftwards_hand|🫳 palm_down_hand|🫴 palm_up_hand|🫷 leftwards_pushing_hand|🫸 rightwards_pushing_hand|👌 ok_hand
🤌 pinched_fingers|🤏 pinching_hand|✌️ v|🤞 crossed_fingers hand_with_index_and_middle_fingers_crossed|🫰 hand_with_index_finger_and_thumb_crossed|🤟 i_love_you_hand_sign|🤘 the_horns sign_of_the_horns|🤙 call_me_hand
👈 point_left|👉 point_right|👆 point_up_2|🖕 middle_finger reversed_hand_with_middle_finger_extended|👇 point_down|☝️ point_up|🫵 index_pointing_at_the_viewer|👍 +1 thumbsup|👎 -1 thumbsdown|✊ fist|👊 facepunch punch
🤛 left-facing_fist|🤜 right-facing_fist|👏 clap|🙌 raised_hands|🫶 heart_hands|👐 open_hands|🤲 palms_up_together|🤝 handshake|🙏 pray|✍️ writing_hand|💅 nail_care|🤳 selfie|💪 muscle|🦾 mechanical_arm|🦿 mechanical_leg
🦵 leg|🦶 foot|👂 ear|🦻 ear_with_hearing_aid|👃 nose|🧠 brain|🫀 anatomical_heart|🫁 lungs|🦷 tooth|🦴 bone|👀 eyes|👁️ eye|👅 tongue|👄 lips|🫦 biting_lip|👶 baby|🧒 child|👦 boy|👧 girl|🧑 adult
👱 person_with_blond_hair|👨 man|🧔 bearded_person|🧔‍♂️ man_with_beard|🧔‍♀️ woman_with_beard|👨‍🦰 red_haired_man|👨‍🦱 curly_haired_man|👨‍🦳 white_haired_man|👨‍🦲 bald_man|👩 woman|👩‍🦰 red_haired_woman
🧑‍🦰 red_haired_person|👩‍🦱 curly_haired_woman|🧑‍🦱 curly_haired_person|👩‍🦳 white_haired_woman|🧑‍🦳 white_haired_person|👩‍🦲 bald_woman|🧑‍🦲 bald_person|👱‍♀️ blond-haired-woman|👱‍♂️ blond-haired-man
🧓 older_adult|👴 older_man|👵 older_woman|🙍 person_frowning|🙍‍♂️ man-frowning|🙍‍♀️ woman-frowning|🙎 person_with_pouting_face|🙎‍♂️ man-pouting|🙎‍♀️ woman-pouting|🙅 no_good|🙅‍♂️ man-gesturing-no
🙅‍♀️ woman-gesturing-no|🙆 ok_woman|🙆‍♂️ man-gesturing-ok|🙆‍♀️ woman-gesturing-ok|💁 information_desk_person|💁‍♂️ man-tipping-hand|💁‍♀️ woman-tipping-hand|🙋 raising_hand|🙋‍♂️ man-raising-hand
🙋‍♀️ woman-raising-hand|🧏 deaf_person|🧏‍♂️ deaf_man|🧏‍♀️ deaf_woman|🙇 bow|🙇‍♂️ man-bowing|🙇‍♀️ woman-bowing|🤦 face_palm|🤦‍♂️ man-facepalming|🤦‍♀️ woman-facepalming|🤷 shrug|🤷‍♂️ man-shrugging
🤷‍♀️ woman-shrugging|🧑‍⚕️ health_worker|👨‍⚕️ male-doctor|👩‍⚕️ female-doctor|🧑‍🎓 student|👨‍🎓 male-student|👩‍🎓 female-student|🧑‍🏫 teacher|👨‍🏫 male-teacher|👩‍🏫 female-teacher|🧑‍⚖️ judge|👨‍⚖️ male-judge
👩‍⚖️ female-judge|🧑‍🌾 farmer|👨‍🌾 male-farmer|👩‍🌾 female-farmer|🧑‍🍳 cook|👨‍🍳 male-cook|👩‍🍳 female-cook|🧑‍🔧 mechanic|👨‍🔧 male-mechanic|👩‍🔧 female-mechanic|🧑‍🏭 factory_worker|👨‍🏭 male-factory-worker
👩‍🏭 female-factory-worker|🧑‍💼 office_worker|👨‍💼 male-office-worker|👩‍💼 female-office-worker|🧑‍🔬 scientist|👨‍🔬 male-scientist|👩‍🔬 female-scientist|🧑‍💻 technologist|👨‍💻 male-technologist
👩‍💻 female-technologist|🧑‍🎤 singer|👨‍🎤 male-singer|👩‍🎤 female-singer|🧑‍🎨 artist|👨‍🎨 male-artist|👩‍🎨 female-artist|🧑‍✈️ pilot|👨‍✈️ male-pilot|👩‍✈️ female-pilot|🧑‍🚀 astronaut|👨‍🚀 male-astronaut
👩‍🚀 female-astronaut|🧑‍🚒 firefighter|👨‍🚒 male-firefighter|👩‍🚒 female-firefighter|👮 cop|👮‍♂️ male-police-officer|👮‍♀️ female-police-officer|🕵️ sleuth_or_spy|🕵️‍♂️ male-detective|🕵️‍♀️ female-detective
💂 guardsman|💂‍♂️ male-guard|💂‍♀️ female-guard|🥷 ninja|👷 construction_worker|👷‍♂️ male-construction-worker|👷‍♀️ female-construction-worker|🫅 person_with_crown|🤴 prince|👸 princess|👳 man_with_turban
👳‍♂️ man-wearing-turban|👳‍♀️ woman-wearing-turban|👲 man_with_gua_pi_mao|🧕 person_with_headscarf|🤵 person_in_tuxedo|🤵‍♂️ man_in_tuxedo|🤵‍♀️ woman_in_tuxedo|👰 bride_with_veil|👰‍♂️ man_with_veil
👰‍♀️ woman_with_veil|🤰 pregnant_woman|🫃 pregnant_man|🫄 pregnant_person|🤱 breast-feeding|👩‍🍼 woman_feeding_baby|👨‍🍼 man_feeding_baby|🧑‍🍼 person_feeding_baby|👼 angel|🎅 santa|🤶 mrs_claus mother_christmas
🧑‍🎄 mx_claus|🦸 superhero|🦸‍♂️ male_superhero|🦸‍♀️ female_superhero|🦹 supervillain|🦹‍♂️ male_supervillain|🦹‍♀️ female_supervillain|🧙 mage|🧙‍♂️ male_mage|🧙‍♀️ female_mage|🧚 fairy|🧚‍♂️ male_fairy
🧚‍♀️ female_fairy|🧛 vampire|🧛‍♂️ male_vampire|🧛‍♀️ female_vampire|🧜 merperson|🧜‍♂️ merman|🧜‍♀️ mermaid|🧝 elf|🧝‍♂️ male_elf|🧝‍♀️ female_elf|🧞 genie|🧞‍♂️ male_genie|🧞‍♀️ female_genie|🧟 zombie
🧟‍♂️ male_zombie|🧟‍♀️ female_zombie|🧌 troll|💆 massage|💆‍♂️ man-getting-massage|💆‍♀️ woman-getting-massage|💇 haircut|💇‍♂️ man-getting-haircut|💇‍♀️ woman-getting-haircut|🚶 walking|🚶‍♂️ man-walking
🚶‍♀️ woman-walking|🚶‍➡️ person_walking_facing_right|🚶‍♀️‍➡️ woman_walking_facing_right|🚶‍♂️‍➡️ man_walking_facing_right|🧍 standing_person|🧍‍♂️ man_standing|🧍‍♀️ woman_standing|🧎 kneeling_person|🧎‍♂️ man_kneeling
🧎‍♀️ woman_kneeling|🧎‍➡️ person_kneeling_facing_right|🧎‍♀️‍➡️ woman_kneeling_facing_right|🧎‍♂️‍➡️ man_kneeling_facing_right|🧑‍🦯 person_with_probing_cane|🧑‍🦯‍➡️ person_with_white_cane_facing_right
👨‍🦯 man_with_probing_cane|👨‍🦯‍➡️ man_with_white_cane_facing_right|👩‍🦯 woman_with_probing_cane|👩‍🦯‍➡️ woman_with_white_cane_facing_right|🧑‍🦼 person_in_motorized_wheelchair
🧑‍🦼‍➡️ person_in_motorized_wheelchair_facing_right|👨‍🦼 man_in_motorized_wheelchair|👨‍🦼‍➡️ man_in_motorized_wheelchair_facing_right|👩‍🦼 woman_in_motorized_wheelchair
👩‍🦼‍➡️ woman_in_motorized_wheelchair_facing_right|🧑‍🦽 person_in_manual_wheelchair|🧑‍🦽‍➡️ person_in_manual_wheelchair_facing_right|👨‍🦽 man_in_manual_wheelchair|👨‍🦽‍➡️ man_in_manual_wheelchair_facing_right
👩‍🦽 woman_in_manual_wheelchair|👩‍🦽‍➡️ woman_in_manual_wheelchair_facing_right|🏃 runner running|🏃‍♂️ man-running|🏃‍♀️ woman-running|🏃‍➡️ person_running_facing_right|🏃‍♀️‍➡️ woman_running_facing_right
🏃‍♂️‍➡️ man_running_facing_right|💃 dancer|🕺 man_dancing|🕴️ man_in_business_suit_levitating|👯 dancers|👯‍♂️ men-with-bunny-ears-partying man-with-bunny-ears-partying
👯‍♀️ women-with-bunny-ears-partying woman-with-bunny-ears-partying|🧖 person_in_steamy_room|🧖‍♂️ man_in_steamy_room|🧖‍♀️ woman_in_steamy_room|🧗 person_climbing|🧗‍♂️ man_climbing|🧗‍♀️ woman_climbing|🤺 fencer
🏇 horse_racing|⛷️ skier|🏂 snowboarder|🏌️ golfer|🏌️‍♂️ man-golfing|🏌️‍♀️ woman-golfing|🏄 surfer|🏄‍♂️ man-surfing|🏄‍♀️ woman-surfing|🚣 rowboat|🚣‍♂️ man-rowing-boat|🚣‍♀️ woman-rowing-boat|🏊 swimmer
🏊‍♂️ man-swimming|🏊‍♀️ woman-swimming|⛹️ person_with_ball|⛹️‍♂️ man-bouncing-ball|⛹️‍♀️ woman-bouncing-ball|🏋️ weight_lifter|🏋️‍♂️ man-lifting-weights|🏋️‍♀️ woman-lifting-weights|🚴 bicyclist|🚴‍♂️ man-biking
🚴‍♀️ woman-biking|🚵 mountain_bicyclist|🚵‍♂️ man-mountain-biking|🚵‍♀️ woman-mountain-biking|🤸 person_doing_cartwheel|🤸‍♂️ man-cartwheeling|🤸‍♀️ woman-cartwheeling|🤼 wrestlers|🤼‍♂️ man-wrestling
🤼‍♀️ woman-wrestling|🤽 water_polo|🤽‍♂️ man-playing-water-polo|🤽‍♀️ woman-playing-water-polo|🤾 handball|🤾‍♂️ man-playing-handball|🤾‍♀️ woman-playing-handball|🤹 juggling|🤹‍♂️ man-juggling|🤹‍♀️ woman-juggling
🧘 person_in_lotus_position|🧘‍♂️ man_in_lotus_position|🧘‍♀️ woman_in_lotus_position|🛀 bath|🛌 sleeping_accommodation|🧑‍🤝‍🧑 people_holding_hands|👭 two_women_holding_hands women_holding_hands
👫 man_and_woman_holding_hands woman_and_man_holding_hands couple|👬 two_men_holding_hands men_holding_hands|💏 couplekiss|👩‍❤️‍💋‍👨 woman-kiss-man|👨‍❤️‍💋‍👨 man-kiss-man|👩‍❤️‍💋‍👩 woman-kiss-woman
💑 couple_with_heart|👩‍❤️‍👨 woman-heart-man|👨‍❤️‍👨 man-heart-man|👩‍❤️‍👩 woman-heart-woman|👨‍👩‍👦 man-woman-boy|👨‍👩‍👧 man-woman-girl|👨‍👩‍👧‍👦 man-woman-girl-boy|👨‍👩‍👦‍👦 man-woman-boy-boy
👨‍👩‍👧‍👧 man-woman-girl-girl|👨‍👨‍👦 man-man-boy|👨‍👨‍👧 man-man-girl|👨‍👨‍👧‍👦 man-man-girl-boy|👨‍👨‍👦‍👦 man-man-boy-boy|👨‍👨‍👧‍👧 man-man-girl-girl|👩‍👩‍👦 woman-woman-boy|👩‍👩‍👧 woman-woman-girl
👩‍👩‍👧‍👦 woman-woman-girl-boy|👩‍👩‍👦‍👦 woman-woman-boy-boy|👩‍👩‍👧‍👧 woman-woman-girl-girl|👨‍👦 man-boy|👨‍👦‍👦 man-boy-boy|👨‍👧 man-girl|👨‍👧‍👦 man-girl-boy|👨‍👧‍👧 man-girl-girl|👩‍👦 woman-boy
👩‍👦‍👦 woman-boy-boy|👩‍👧 woman-girl|👩‍👧‍👦 woman-girl-boy|👩‍👧‍👧 woman-girl-girl|🗣️ speaking_head_in_silhouette|👤 bust_in_silhouette|👥 busts_in_silhouette|🫂 people_hugging|👪 family
🧑‍🧑‍🧒 family_adult_adult_child|🧑‍🧑‍🧒‍🧒 family_adult_adult_child_child|🧑‍🧒 family_adult_child|🧑‍🧒‍🧒 family_adult_child_child|👣 footprints|🫆 fingerprint|🏻 skin-tone-2|🏼 skin-tone-3|🏽 skin-tone-4
🏾 skin-tone-5|🏿 skin-tone-6|🐵 monkey_face|🐒 monkey|🦍 gorilla|🦧 orangutan|🐶 dog|🐕 dog2|🦮 guide_dog|🐕‍🦺 service_dog|🐩 poodle|🐺 wolf|🦊 fox_face|🦝 raccoon|🐱 cat|🐈 cat2|🐈‍⬛ black_cat|🦁 lion_face|🐯 tiger
🐅 tiger2|🐆 leopard|🐴 horse|🫎 moose|🫏 donkey|🐎 racehorse|🦄 unicorn_face|🦓 zebra_face|🦌 deer|🦬 bison|🐮 cow|🐂 ox|🐃 water_buffalo|🐄 cow2|🐷 pig|🐖 pig2|🐗 boar|🐽 pig_nose|🐏 ram|🐑 sheep|🐐 goat
🐪 dromedary_camel|🐫 camel|🦙 llama|🦒 giraffe_face|🐘 elephant|🦣 mammoth|🦏 rhinoceros|🦛 hippopotamus|🐭 mouse|🐁 mouse2|🐀 rat|🐹 hamster|🐰 rabbit|🐇 rabbit2|🐿️ chipmunk|🦫 beaver|🦔 hedgehog|🦇 bat|🐻 bear
🐻‍❄️ polar_bear|🐨 koala|🐼 panda_face|🦥 sloth|🦦 otter|🦨 skunk|🦘 kangaroo|🦡 badger|🐾 feet paw_prints|🦃 turkey|🐔 chicken|🐓 rooster|🐣 hatching_chick|🐤 baby_chick|🐥 hatched_chick|🐦 bird|🐧 penguin
🕊️ dove_of_peace|🦅 eagle|🦆 duck|🦢 swan|🦉 owl|🦤 dodo|🪶 feather|🦩 flamingo|🦚 peacock|🦜 parrot|🪽 wing|🐦‍⬛ black_bird|🪿 goose|🐦‍🔥 phoenix|🐸 frog|🐊 crocodile|🐢 turtle|🦎 lizard|🐍 snake|🐲 dragon_face
🐉 dragon|🦕 sauropod|🦖 t-rex|🐳 whale|🐋 whale2|🐬 dolphin flipper|🦭 seal|🐟 fish|🐠 tropical_fish|🐡 blowfish|🦈 shark|🐙 octopus|🐚 shell|🪸 coral|🪼 jellyfish|🦀 crab|🦞 lobster|🦐 shrimp|🦑 squid|🦪 oyster
🐌 snail|🦋 butterfly|🐛 bug|🐜 ant|🐝 bee honeybee|🪲 beetle|🐞 ladybug lady_beetle|🦗 cricket|🪳 cockroach|🕷️ spider|🕸️ spider_web|🦂 scorpion|🦟 mosquito|🪰 fly|🪱 worm|🦠 microbe|💐 bouquet|🌸 cherry_blossom
💮 white_flower|🪷 lotus|🏵️ rosette|🌹 rose|🥀 wilted_flower|🌺 hibiscus|🌻 sunflower|🌼 blossom|🌷 tulip|🪻 hyacinth|🌱 seedling|🪴 potted_plant|🌲 evergreen_tree|🌳 deciduous_tree|🌴 palm_tree|🌵 cactus|🌾 ear_of_rice
🌿 herb|☘️ shamrock|🍀 four_leaf_clover|🍁 maple_leaf|🍂 fallen_leaf|🍃 leaves|🪹 empty_nest|🪺 nest_with_eggs|🍄 mushroom|🪾 leafless_tree|🍇 grapes|🍈 melon|🍉 watermelon|🍊 tangerine|🍋 lemon|🍋‍🟩 lime|🍌 banana
🍍 pineapple|🥭 mango|🍎 apple|🍏 green_apple|🍐 pear|🍑 peach|🍒 cherries|🍓 strawberry|🫐 blueberries|🥝 kiwifruit|🍅 tomato|🫒 olive|🥥 coconut|🥑 avocado|🍆 eggplant|🥔 potato|🥕 carrot|🌽 corn|🌶️ hot_pepper
🫑 bell_pepper|🥒 cucumber|🥬 leafy_green|🥦 broccoli|🧄 garlic|🧅 onion|🥜 peanuts|🫘 beans|🌰 chestnut|🫚 ginger_root|🫛 pea_pod|🍄‍🟫 brown_mushroom|🫜 root_vegetable|🍞 bread|🥐 croissant|🥖 baguette_bread
🫓 flatbread|🥨 pretzel|🥯 bagel|🥞 pancakes|🧇 waffle|🧀 cheese_wedge|🍖 meat_on_bone|🍗 poultry_leg|🥩 cut_of_meat|🥓 bacon|🍔 hamburger|🍟 fries|🍕 pizza|🌭 hotdog|🥪 sandwich|🌮 taco|🌯 burrito|🫔 tamale
🥙 stuffed_flatbread|🧆 falafel|🥚 egg|🍳 fried_egg cooking|🥘 shallow_pan_of_food|🍲 stew|🫕 fondue|🥣 bowl_with_spoon|🥗 green_salad|🍿 popcorn|🧈 butter|🧂 salt|🥫 canned_food|🍱 bento|🍘 rice_cracker|🍙 rice_ball
🍚 rice|🍛 curry|🍜 ramen|🍝 spaghetti|🍠 sweet_potato|🍢 oden|🍣 sushi|🍤 fried_shrimp|🍥 fish_cake|🥮 moon_cake|🍡 dango|🥟 dumpling|🥠 fortune_cookie|🥡 takeout_box|🍦 icecream|🍧 shaved_ice|🍨 ice_cream|🍩 doughnut
🍪 cookie|🎂 birthday|🍰 cake|🧁 cupcake|🥧 pie|🍫 chocolate_bar|🍬 candy|🍭 lollipop|🍮 custard|🍯 honey_pot|🍼 baby_bottle|🥛 glass_of_milk|☕ coffee|🫖 teapot|🍵 tea|🍶 sake|🍾 champagne|🍷 wine_glass|🍸 cocktail
🍹 tropical_drink|🍺 beer|🍻 beers|🥂 clinking_glasses|🥃 tumbler_glass|🫗 pouring_liquid|🥤 cup_with_straw|🧋 bubble_tea|🧃 beverage_box|🧉 mate_drink|🧊 ice_cube|🥢 chopsticks|🍽️ knife_fork_plate|🍴 fork_and_knife
🥄 spoon|🔪 hocho knife|🫙 jar|🏺 amphora|🌍 earth_africa|🌎 earth_americas|🌏 earth_asia|🌐 globe_with_meridians|🗺️ world_map|🗾 japan|🧭 compass|🏔️ snow_capped_mountain|⛰️ mountain|🌋 volcano|🗻 mount_fuji
🏕️ camping|🏖️ beach_with_umbrella|🏜️ desert|🏝️ desert_island|🏞️ national_park|🏟️ stadium|🏛️ classical_building|🏗️ building_construction|🧱 bricks|🪨 rock|🪵 wood|🛖 hut|🏘️ house_buildings
🏚️ derelict_house_building|🏠 house|🏡 house_with_garden|🏢 office|🏣 post_office|🏤 european_post_office|🏥 hospital|🏦 bank|🏨 hotel|🏩 love_hotel|🏪 convenience_store|🏫 school|🏬 department_store|🏭 factory
🏯 japanese_castle|🏰 european_castle|💒 wedding|🗼 tokyo_tower|🗽 statue_of_liberty|⛪ church|🕌 mosque|🛕 hindu_temple|🕍 synagogue|⛩️ shinto_shrine|🕋 kaaba|⛲ fountain|⛺ tent|🌁 foggy|🌃 night_with_stars|🏙️ cityscape
🌄 sunrise_over_mountains|🌅 sunrise|🌆 city_sunset|🌇 city_sunrise|🌉 bridge_at_night|♨️ hotsprings|🎠 carousel_horse|🛝 playground_slide|🎡 ferris_wheel|🎢 roller_coaster|💈 barber|🎪 circus_tent|🚂 steam_locomotive
🚃 railway_car|🚄 bullettrain_side|🚅 bullettrain_front|🚆 train2|🚇 metro|🚈 light_rail|🚉 station|🚊 tram|🚝 monorail|🚞 mountain_railway|🚋 train|🚌 bus|🚍 oncoming_bus|🚎 trolleybus|🚐 minibus|🚑 ambulance
🚒 fire_engine|🚓 police_car|🚔 oncoming_police_car|🚕 taxi|🚖 oncoming_taxi|🚗 car red_car|🚘 oncoming_automobile|🚙 blue_car|🛻 pickup_truck|🚚 truck|🚛 articulated_lorry|🚜 tractor|🏎️ racing_car|🏍️ racing_motorcycle
🛵 motor_scooter|🦽 manual_wheelchair|🦼 motorized_wheelchair|🛺 auto_rickshaw|🚲 bike|🛴 scooter|🛹 skateboard|🛼 roller_skate|🚏 busstop|🛣️ motorway|🛤️ railway_track|🛢️ oil_drum|⛽ fuelpump|🛞 wheel|🚨 rotating_light
🚥 traffic_light|🚦 vertical_traffic_light|🛑 octagonal_sign|🚧 construction|⚓ anchor|🛟 ring_buoy|⛵ boat sailboat|🛶 canoe|🚤 speedboat|🛳️ passenger_ship|⛴️ ferry|🛥️ motor_boat|🚢 ship|✈️ airplane|🛩️ small_airplane
🛫 airplane_departure|🛬 airplane_arriving|🪂 parachute|💺 seat|🚁 helicopter|🚟 suspension_railway|🚠 mountain_cableway|🚡 aerial_tramway|🛰️ satellite|🚀 rocket|🛸 flying_saucer|🛎️ bellhop_bell|🧳 luggage|⌛ hourglass
⏳ hourglass_flowing_sand|⌚ watch|⏰ alarm_clock|⏱️ stopwatch|⏲️ timer_clock|🕰️ mantelpiece_clock|🕛 clock12|🕧 clock1230|🕐 clock1|🕜 clock130|🕑 clock2|🕝 clock230|🕒 clock3|🕞 clock330|🕓 clock4|🕟 clock430|🕔 clock5
🕠 clock530|🕕 clock6|🕡 clock630|🕖 clock7|🕢 clock730|🕗 clock8|🕣 clock830|🕘 clock9|🕤 clock930|🕙 clock10|🕥 clock1030|🕚 clock11|🕦 clock1130|🌑 new_moon|🌒 waxing_crescent_moon|🌓 first_quarter_moon
🌔 moon waxing_gibbous_moon|🌕 full_moon|🌖 waning_gibbous_moon|🌗 last_quarter_moon|🌘 waning_crescent_moon|🌙 crescent_moon|🌚 new_moon_with_face|🌛 first_quarter_moon_with_face|🌜 last_quarter_moon_with_face
🌡️ thermometer|☀️ sunny|🌝 full_moon_with_face|🌞 sun_with_face|🪐 ringed_planet|⭐ star|🌟 star2|🌠 stars|🌌 milky_way|☁️ cloud|⛅ partly_sunny|⛈️ thunder_cloud_and_rain|🌤️ mostly_sunny sun_small_cloud
🌥️ barely_sunny sun_behind_cloud|🌦️ partly_sunny_rain sun_behind_rain_cloud|🌧️ rain_cloud|🌨️ snow_cloud|🌩️ lightning lightning_cloud|🌪️ tornado tornado_cloud|🌫️ fog|🌬️ wind_blowing_face|🌀 cyclone|🌈 rainbow
🌂 closed_umbrella|☂️ umbrella|☔ umbrella_with_rain_drops|⛱️ umbrella_on_ground|⚡ zap|❄️ snowflake|☃️ snowman|⛄ snowman_without_snow|☄️ comet|🔥 fire|💧 droplet|🌊 ocean|🎃 jack_o_lantern|🎄 christmas_tree|🎆 fireworks
🎇 sparkler|🧨 firecracker|✨ sparkles|🎈 balloon|🎉 tada|🎊 confetti_ball|🎋 tanabata_tree|🎍 bamboo|🎎 dolls|🎏 flags|🎐 wind_chime|🎑 rice_scene|🧧 red_envelope|🎀 ribbon|🎁 gift|🎗️ reminder_ribbon
🎟️ admission_tickets|🎫 ticket|🎖️ medal|🏆 trophy|🏅 sports_medal|🥇 first_place_medal|🥈 second_place_medal|🥉 third_place_medal|⚽ soccer|⚾ baseball|🥎 softball|🏀 basketball|🏐 volleyball|🏈 football
🏉 rugby_football|🎾 tennis|🥏 flying_disc|🎳 bowling|🏏 cricket_bat_and_ball|🏑 field_hockey_stick_and_ball|🏒 ice_hockey_stick_and_puck|🥍 lacrosse|🏓 table_tennis_paddle_and_ball|🏸 badminton_racquet_and_shuttlecock
🥊 boxing_glove|🥋 martial_arts_uniform|🥅 goal_net|⛳ golf|⛸️ ice_skate|🎣 fishing_pole_and_fish|🤿 diving_mask|🎽 running_shirt_with_sash|🎿 ski|🛷 sled|🥌 curling_stone|🎯 dart|🪀 yo-yo|🪁 kite|🔫 gun|🎱 8ball
🔮 crystal_ball|🪄 magic_wand|🎮 video_game|🕹️ joystick|🎰 slot_machine|🎲 game_die|🧩 jigsaw|🧸 teddy_bear|🪅 pinata|🪩 mirror_ball|🪆 nesting_dolls|♠️ spades|♥️ hearts|♦️ diamonds|♣️ clubs|♟️ chess_pawn|🃏 black_joker
🀄 mahjong|🎴 flower_playing_cards|🎭 performing_arts|🖼️ frame_with_picture|🎨 art|🧵 thread|🪡 sewing_needle|🧶 yarn|🪢 knot|👓 eyeglasses|🕶️ dark_sunglasses|🥽 goggles|🥼 lab_coat|🦺 safety_vest|👔 necktie
👕 shirt tshirt|👖 jeans|🧣 scarf|🧤 gloves|🧥 coat|🧦 socks|👗 dress|👘 kimono|🥻 sari|🩱 one-piece_swimsuit|🩲 briefs|🩳 shorts|👙 bikini|👚 womans_clothes|🪭 folding_hand_fan|👛 purse|👜 handbag|👝 pouch
🛍️ shopping_bags|🎒 school_satchel|🩴 thong_sandal|👞 mans_shoe shoe|👟 athletic_shoe|🥾 hiking_boot|🥿 womans_flat_shoe|👠 high_heel|👡 sandal|🩰 ballet_shoes|👢 boot|🪮 hair_pick|👑 crown|👒 womans_hat|🎩 tophat
🎓 mortar_board|🧢 billed_cap|🪖 military_helmet|⛑️ helmet_with_white_cross|📿 prayer_beads|💄 lipstick|💍 ring|💎 gem|🔇 mute|🔈 speaker|🔉 sound|🔊 loud_sound|📢 loudspeaker|📣 mega|📯 postal_horn|🔔 bell|🔕 no_bell
🎼 musical_score|🎵 musical_note|🎶 notes|🎙️ studio_microphone|🎚️ level_slider|🎛️ control_knobs|🎤 microphone|🎧 headphones|📻 radio|🎷 saxophone|🪗 accordion|🎸 guitar|🎹 musical_keyboard|🎺 trumpet|🎻 violin
🪕 banjo|🥁 drum_with_drumsticks|🪘 long_drum|🪇 maracas|🪈 flute|🪉 harp|📱 iphone|📲 calling|☎️ phone telephone|📞 telephone_receiver|📟 pager|📠 fax|🔋 battery|🪫 low_battery|🔌 electric_plug|💻 computer
🖥️ desktop_computer|🖨️ printer|⌨️ keyboard|🖱️ three_button_mouse|🖲️ trackball|💽 minidisc|💾 floppy_disk|💿 cd|📀 dvd|🧮 abacus|🎥 movie_camera|🎞️ film_frames|📽️ film_projector|🎬 clapper|📺 tv|📷 camera
📸 camera_with_flash|📹 video_camera|📼 vhs|🔍 mag|🔎 mag_right|🕯️ candle|💡 bulb|🔦 flashlight|🏮 izakaya_lantern lantern|🪔 diya_lamp|📔 notebook_with_decorative_cover|📕 closed_book|📖 book open_book|📗 green_book
📘 blue_book|📙 orange_book|📚 books|📓 notebook|📒 ledger|📃 page_with_curl|📜 scroll|📄 page_facing_up|📰 newspaper|🗞️ rolled_up_newspaper|📑 bookmark_tabs|🔖 bookmark|🏷️ label|💰 moneybag|🪙 coin|💴 yen|💵 dollar
💶 euro|💷 pound|💸 money_with_wings|💳 credit_card|🧾 receipt|💹 chart|✉️ email envelope|📧 e-mail|📨 incoming_envelope|📩 envelope_with_arrow|📤 outbox_tray|📥 inbox_tray|📦 package|📫 mailbox|📪 mailbox_closed
📬 mailbox_with_mail|📭 mailbox_with_no_mail|📮 postbox|🗳️ ballot_box_with_ballot|✏️ pencil2|✒️ black_nib|🖋️ lower_left_fountain_pen|🖊️ lower_left_ballpoint_pen|🖌️ lower_left_paintbrush|🖍️ lower_left_crayon
📝 memo pencil|💼 briefcase|📁 file_folder|📂 open_file_folder|🗂️ card_index_dividers|📅 date|📆 calendar|🗒️ spiral_note_pad|🗓️ spiral_calendar_pad|📇 card_index|📈 chart_with_upwards_trend
📉 chart_with_downwards_trend|📊 bar_chart|📋 clipboard|📌 pushpin|📍 round_pushpin|📎 paperclip|🖇️ linked_paperclips|📏 straight_ruler|📐 triangular_ruler|✂️ scissors|🗃️ card_file_box|🗄️ file_cabinet|🗑️ wastebasket
🔒 lock|🔓 unlock|🔏 lock_with_ink_pen|🔐 closed_lock_with_key|🔑 key|🗝️ old_key|🔨 hammer|🪓 axe|⛏️ pick|⚒️ hammer_and_pick|🛠️ hammer_and_wrench|🗡️ dagger_knife|⚔️ crossed_swords|💣 bomb|🪃 boomerang|🏹 bow_and_arrow
🛡️ shield|🪚 carpentry_saw|🔧 wrench|🪛 screwdriver|🔩 nut_and_bolt|⚙️ gear|🗜️ compression|⚖️ scales|🦯 probing_cane|🔗 link|⛓️‍💥 broken_chain|⛓️ chains|🪝 hook|🧰 toolbox|🧲 magnet|🪜 ladder|🪏 shovel|⚗️ alembic
🧪 test_tube|🧫 petri_dish|🧬 dna|🔬 microscope|🔭 telescope|📡 satellite_antenna|💉 syringe|🩸 drop_of_blood|💊 pill|🩹 adhesive_bandage|🩼 crutch|🩺 stethoscope|🩻 x-ray|🚪 door|🛗 elevator|🪞 mirror|🪟 window|🛏️ bed
🛋️ couch_and_lamp|🪑 chair|🚽 toilet|🪠 plunger|🚿 shower|🛁 bathtub|🪤 mouse_trap|🪒 razor|🧴 lotion_bottle|🧷 safety_pin|🧹 broom|🧺 basket|🧻 roll_of_paper|🪣 bucket|🧼 soap|🫧 bubbles|🪥 toothbrush|🧽 sponge
🧯 fire_extinguisher|🛒 shopping_trolley|🚬 smoking|⚰️ coffin|🪦 headstone|⚱️ funeral_urn|🧿 nazar_amulet|🪬 hamsa|🗿 moyai|🪧 placard|🪪 identification_card|🏧 atm|🚮 put_litter_in_its_place|🚰 potable_water
♿ wheelchair|🚹 mens|🚺 womens|🚻 restroom|🚼 baby_symbol|🚾 wc|🛂 passport_control|🛃 customs|🛄 baggage_claim|🛅 left_luggage|⚠️ warning|🚸 children_crossing|⛔ no_entry|🚫 no_entry_sign|🚳 no_bicycles|🚭 no_smoking
🚯 do_not_litter|🚱 non-potable_water|🚷 no_pedestrians|📵 no_mobile_phones|🔞 underage|☢️ radioactive_sign|☣️ biohazard_sign|⬆️ arrow_up|↗️ arrow_upper_right|➡️ arrow_right|↘️ arrow_lower_right|⬇️ arrow_down
↙️ arrow_lower_left|⬅️ arrow_left|↖️ arrow_upper_left|↕️ arrow_up_down|↔️ left_right_arrow|↩️ leftwards_arrow_with_hook|↪️ arrow_right_hook|⤴️ arrow_heading_up|⤵️ arrow_heading_down|🔃 arrows_clockwise
🔄 arrows_counterclockwise|🔙 back|🔚 end|🔛 on|🔜 soon|🔝 top|🛐 place_of_worship|⚛️ atom_symbol|🕉️ om_symbol|✡️ star_of_david|☸️ wheel_of_dharma|☯️ yin_yang|✝️ latin_cross|☦️ orthodox_cross|☪️ star_and_crescent
☮️ peace_symbol|🕎 menorah_with_nine_branches|🔯 six_pointed_star|🪯 khanda|♈ aries|♉ taurus|♊ gemini|♋ cancer|♌ leo|♍ virgo|♎ libra|♏ scorpius|♐ sagittarius|♑ capricorn|♒ aquarius|♓ pisces|⛎ ophiuchus
🔀 twisted_rightwards_arrows|🔁 repeat|🔂 repeat_one|▶️ arrow_forward|⏩ fast_forward|⏭️ black_right_pointing_double_triangle_with_vertical_bar|⏯️ black_right_pointing_triangle_with_double_vertical_bar|◀️ arrow_backward
⏪ rewind|⏮️ black_left_pointing_double_triangle_with_vertical_bar|🔼 arrow_up_small|⏫ arrow_double_up|🔽 arrow_down_small|⏬ arrow_double_down|⏸️ double_vertical_bar|⏹️ black_square_for_stop|⏺️ black_circle_for_record
⏏️ eject|🎦 cinema|🔅 low_brightness|🔆 high_brightness|📶 signal_strength|🛜 wireless|📳 vibration_mode|📴 mobile_phone_off|♀️ female_sign|♂️ male_sign|⚧️ transgender_symbol|✖️ heavy_multiplication_x|➕ heavy_plus_sign
➖ heavy_minus_sign|➗ heavy_division_sign|🟰 heavy_equals_sign|♾️ infinity|‼️ bangbang|⁉️ interrobang|❓ question|❔ grey_question|❕ grey_exclamation|❗ exclamation heavy_exclamation_mark|〰️ wavy_dash|💱 currency_exchange
💲 heavy_dollar_sign|⚕️ medical_symbol staff_of_aesculapius|♻️ recycle|⚜️ fleur_de_lis|🔱 trident|📛 name_badge|🔰 beginner|⭕ o|✅ white_check_mark|☑️ ballot_box_with_check|✔️ heavy_check_mark|❌ x
❎ negative_squared_cross_mark|➰ curly_loop|➿ loop|〽️ part_alternation_mark|✳️ eight_spoked_asterisk|✴️ eight_pointed_black_star|❇️ sparkle|©️ copyright|®️ registered|™️ tm|🫟 splatter|#️⃣ hash|*️⃣ keycap_star|0️⃣ zero
1️⃣ one|2️⃣ two|3️⃣ three|4️⃣ four|5️⃣ five|6️⃣ six|7️⃣ seven|8️⃣ eight|9️⃣ nine|🔟 keycap_ten|🔠 capital_abcd|🔡 abcd|🔢 1234|🔣 symbols|🔤 abc|🅰️ a|🆎 ab|🅱️ b|🆑 cl|🆒 cool|🆓 free|ℹ️ information_source|🆔 id|Ⓜ️ m
🆕 new|🆖 ng|🅾️ o2|🆗 ok|🅿️ parking|🆘 sos|🆙 up|🆚 vs|🈁 koko|🈂️ sa|🈷️ u6708|🈶 u6709|🈯 u6307|🉐 ideograph_advantage|🈹 u5272|🈚 u7121|🈲 u7981|🉑 accept|🈸 u7533|🈴 u5408|🈳 u7a7a|㊗️ congratulations|㊙️ secret
🈺 u55b6|🈵 u6e80|🔴 red_circle|🟠 large_orange_circle|🟡 large_yellow_circle|🟢 large_green_circle|🔵 large_blue_circle|🟣 large_purple_circle|🟤 large_brown_circle|⚫ black_circle|⚪ white_circle|🟥 large_red_square
🟧 large_orange_square|🟨 large_yellow_square|🟩 large_green_square|🟦 large_blue_square|🟪 large_purple_square|🟫 large_brown_square|⬛ black_large_square|⬜ white_large_square|◼️ black_medium_square
◻️ white_medium_square|◾ black_medium_small_square|◽ white_medium_small_square|▪️ black_small_square|▫️ white_small_square|🔶 large_orange_diamond|🔷 large_blue_diamond|🔸 small_orange_diamond|🔹 small_blue_diamond
🔺 small_red_triangle|🔻 small_red_triangle_down|💠 diamond_shape_with_a_dot_inside|🔘 radio_button|🔳 white_square_button|🔲 black_square_button|🏁 checkered_flag|🚩 triangular_flag_on_post|🎌 crossed_flags
🏴 waving_black_flag|🏳️ waving_white_flag|🏳️‍🌈 rainbow-flag|🏳️‍⚧️ transgender_flag|🏴‍☠️ pirate_flag|🇦🇨 flag-ac|🇦🇩 flag-ad|🇦🇪 flag-ae|🇦🇫 flag-af|🇦🇬 flag-ag|🇦🇮 flag-ai|🇦🇱 flag-al|🇦🇲 flag-am
🇦🇴 flag-ao|🇦🇶 flag-aq|🇦🇷 flag-ar|🇦🇸 flag-as|🇦🇹 flag-at|🇦🇺 flag-au|🇦🇼 flag-aw|🇦🇽 flag-ax|🇦🇿 flag-az|🇧🇦 flag-ba|🇧🇧 flag-bb|🇧🇩 flag-bd|🇧🇪 flag-be|🇧🇫 flag-bf|🇧🇬 flag-bg|🇧🇭 flag-bh|🇧🇮 flag-bi
🇧🇯 flag-bj|🇧🇱 flag-bl|🇧🇲 flag-bm|🇧🇳 flag-bn|🇧🇴 flag-bo|🇧🇶 flag-bq|🇧🇷 flag-br|🇧🇸 flag-bs|🇧🇹 flag-bt|🇧🇻 flag-bv|🇧🇼 flag-bw|🇧🇾 flag-by|🇧🇿 flag-bz|🇨🇦 flag-ca|🇨🇨 flag-cc|🇨🇩 flag-cd|🇨🇫 flag-cf
🇨🇬 flag-cg|🇨🇭 flag-ch|🇨🇮 flag-ci|🇨🇰 flag-ck|🇨🇱 flag-cl|🇨🇲 flag-cm|🇨🇳 cn flag-cn|🇨🇴 flag-co|🇨🇵 flag-cp|🇨🇶 flag-sark|🇨🇷 flag-cr|🇨🇺 flag-cu|🇨🇻 flag-cv|🇨🇼 flag-cw|🇨🇽 flag-cx|🇨🇾 flag-cy
🇨🇿 flag-cz|🇩🇪 de flag-de|🇩🇬 flag-dg|🇩🇯 flag-dj|🇩🇰 flag-dk|🇩🇲 flag-dm|🇩🇴 flag-do|🇩🇿 flag-dz|🇪🇦 flag-ea|🇪🇨 flag-ec|🇪🇪 flag-ee|🇪🇬 flag-eg|🇪🇭 flag-eh|🇪🇷 flag-er|🇪🇸 es flag-es|🇪🇹 flag-et
🇪🇺 flag-eu|🇫🇮 flag-fi|🇫🇯 flag-fj|🇫🇰 flag-fk|🇫🇲 flag-fm|🇫🇴 flag-fo|🇫🇷 fr flag-fr|🇬🇦 flag-ga|🇬🇧 gb uk flag-gb|🇬🇩 flag-gd|🇬🇪 flag-ge|🇬🇫 flag-gf|🇬🇬 flag-gg|🇬🇭 flag-gh|🇬🇮 flag-gi|🇬🇱 flag-gl
🇬🇲 flag-gm|🇬🇳 flag-gn|🇬🇵 flag-gp|🇬🇶 flag-gq|🇬🇷 flag-gr|🇬🇸 flag-gs|🇬🇹 flag-gt|🇬🇺 flag-gu|🇬🇼 flag-gw|🇬🇾 flag-gy|🇭🇰 flag-hk|🇭🇲 flag-hm|🇭🇳 flag-hn|🇭🇷 flag-hr|🇭🇹 flag-ht|🇭🇺 flag-hu|🇮🇨 flag-ic
🇮🇩 flag-id|🇮🇪 flag-ie|🇮🇱 flag-il|🇮🇲 flag-im|🇮🇳 flag-in|🇮🇴 flag-io|🇮🇶 flag-iq|🇮🇷 flag-ir|🇮🇸 flag-is|🇮🇹 it flag-it|🇯🇪 flag-je|🇯🇲 flag-jm|🇯🇴 flag-jo|🇯🇵 jp flag-jp|🇰🇪 flag-ke|🇰🇬 flag-kg
🇰🇭 flag-kh|🇰🇮 flag-ki|🇰🇲 flag-km|🇰🇳 flag-kn|🇰🇵 flag-kp|🇰🇷 kr flag-kr|🇰🇼 flag-kw|🇰🇾 flag-ky|🇰🇿 flag-kz|🇱🇦 flag-la|🇱🇧 flag-lb|🇱🇨 flag-lc|🇱🇮 flag-li|🇱🇰 flag-lk|🇱🇷 flag-lr|🇱🇸 flag-ls
🇱🇹 flag-lt|🇱🇺 flag-lu|🇱🇻 flag-lv|🇱🇾 flag-ly|🇲🇦 flag-ma|🇲🇨 flag-mc|🇲🇩 flag-md|🇲🇪 flag-me|🇲🇫 flag-mf|🇲🇬 flag-mg|🇲🇭 flag-mh|🇲🇰 flag-mk|🇲🇱 flag-ml|🇲🇲 flag-mm|🇲🇳 flag-mn|🇲🇴 flag-mo|🇲🇵 flag-mp
🇲🇶 flag-mq|🇲🇷 flag-mr|🇲🇸 flag-ms|🇲🇹 flag-mt|🇲🇺 flag-mu|🇲🇻 flag-mv|🇲🇼 flag-mw|🇲🇽 flag-mx|🇲🇾 flag-my|🇲🇿 flag-mz|🇳🇦 flag-na|🇳🇨 flag-nc|🇳🇪 flag-ne|🇳🇫 flag-nf|🇳🇬 flag-ng|🇳🇮 flag-ni|🇳🇱 flag-nl
🇳🇴 flag-no|🇳🇵 flag-np|🇳🇷 flag-nr|🇳🇺 flag-nu|🇳🇿 flag-nz|🇴🇲 flag-om|🇵🇦 flag-pa|🇵🇪 flag-pe|🇵🇫 flag-pf|🇵🇬 flag-pg|🇵🇭 flag-ph|🇵🇰 flag-pk|🇵🇱 flag-pl|🇵🇲 flag-pm|🇵🇳 flag-pn|🇵🇷 flag-pr|🇵🇸 flag-ps
🇵🇹 flag-pt|🇵🇼 flag-pw|🇵🇾 flag-py|🇶🇦 flag-qa|🇷🇪 flag-re|🇷🇴 flag-ro|🇷🇸 flag-rs|🇷🇺 ru flag-ru|🇷🇼 flag-rw|🇸🇦 flag-sa|🇸🇧 flag-sb|🇸🇨 flag-sc|🇸🇩 flag-sd|🇸🇪 flag-se|🇸🇬 flag-sg|🇸🇭 flag-sh
🇸🇮 flag-si|🇸🇯 flag-sj|🇸🇰 flag-sk|🇸🇱 flag-sl|🇸🇲 flag-sm|🇸🇳 flag-sn|🇸🇴 flag-so|🇸🇷 flag-sr|🇸🇸 flag-ss|🇸🇹 flag-st|🇸🇻 flag-sv|🇸🇽 flag-sx|🇸🇾 flag-sy|🇸🇿 flag-sz|🇹🇦 flag-ta|🇹🇨 flag-tc|🇹🇩 flag-td
🇹🇫 flag-tf|🇹🇬 flag-tg|🇹🇭 flag-th|🇹🇯 flag-tj|🇹🇰 flag-tk|🇹🇱 flag-tl|🇹🇲 flag-tm|🇹🇳 flag-tn|🇹🇴 flag-to|🇹🇷 flag-tr|🇹🇹 flag-tt|🇹🇻 flag-tv|🇹🇼 flag-tw|🇹🇿 flag-tz|🇺🇦 flag-ua|🇺🇬 flag-ug|🇺🇲 flag-um
🇺🇳 flag-un|🇺🇸 us flag-us|🇺🇾 flag-uy|🇺🇿 flag-uz|🇻🇦 flag-va|🇻🇨 flag-vc|🇻🇪 flag-ve|🇻🇬 flag-vg|🇻🇮 flag-vi|🇻🇳 flag-vn|🇻🇺 flag-vu|🇼🇫 flag-wf|🇼🇸 flag-ws|🇽🇰 flag-xk|🇾🇪 flag-ye|🇾🇹 flag-yt
🇿🇦 flag-za|🇿🇲 flag-zm|🇿🇼 flag-zw|🏴󠁧󠁢󠁥󠁮󠁧󠁿 flag-england|🏴󠁧󠁢󠁳󠁣󠁴󠁿 flag-scotland|🏴󠁧󠁢󠁷󠁬󠁳󠁿 flag-wales`;
let emojiMap;
function emojiChar(name){
  if(!emojiMap){
    emojiMap=new Map();
    for(const row of emojiTable.split(/[|\n]/)){const [char,...names]=row.split(" ");for(const n of names)emojiMap.set(n,char)}
  }
  return emojiMap.get(name);
}
// Keep times, addresses and keys such as 12:ab:34 literal: a name must stand on its own.
function emojify(text){
  return text.replace(/(^|[^A-Za-z0-9:])((?::[a-z0-9_+'-]+:)+)(?![A-Za-z0-9])/g,(all,before,run)=>{
    let out="";
    for(const [,name] of run.matchAll(/:([a-z0-9_+'-]+):/g)){
      const tone=name.match(/^skin-tone-([2-6])$/);
      out+=tone&&out?String.fromCodePoint(0x1f3f9+Number(tone[1])):emojiChar(name)||":"+name+":";
    }
    return before+out;
  });
}

// ── content ───────────────────────────────────────────────────────────────
// Turns one Slack message into what ClickUp will receive. Nothing is filtered by content:
// keys, card numbers and serials travel exactly as they were written.
// "source" describes the conversation: people (Slack id → name), bots (ids of app users), lang (language of
// the words added here), self (a private note without a header) and origin (the group a message came from).

const fileLimit=10;
const maxFileBytes=500*1024*1024;
const textLimit=39000;
const inlineTypes=new Set(['image/png','image/jpeg','image/gif','image/webp']);
const canRead=T('Slack’te User Token Scopes bölümüne files:read ekle. Çıkış yapıp Slack’i yeniden bağla.','Add files:read to the User Token Scopes in Slack. Then sign out and connect Slack again.');

// --- Words and dates added to a message in ClickUp ------------------------
const words={
  tr:{archive:'Slack arşivi',reply:'Yanıt',app:'uygulama',unnamed:'Uygulama',unknown:'Bilinmeyen',forwarded:'İletilen mesaj',hidden:'özel-kanal',image:'Görsel',file:'Dosya',files:'ekler',group:'grup',vault:'Slack geçmişi. Yalnızca sen görürsün.'},
  en:{archive:'Slack archive',reply:'Reply',app:'app',unnamed:'App',unknown:'Unknown',forwarded:'Forwarded message',hidden:'private-channel',image:'Image',file:'File',files:'files',group:'group',vault:'Slack history. Only you can see it.'}
};
const langOf=source=>source.lang==='en'?'en':'tr';
const wordsOf=source=>words[langOf(source)];
const shape={timeZone:'Europe/Istanbul',year:'numeric',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'};
const dates={tr:new Intl.DateTimeFormat('tr-TR',{...shape,month:'2-digit'}),en:new Intl.DateTimeFormat('en-GB',{...shape,month:'short'})};
const offsets=new Intl.DateTimeFormat('en-GB',{timeZone:shape.timeZone,timeZoneName:'shortOffset'});
const moment=ts=>new Date(Number(ts)*1000);
const written=(ts,source)=>dates[langOf(source)].format(moment(ts)).replace(',','');
// Turkish readers know TSİ. Everyone else gets the offset that applied on that day.
const zone=(ts,source)=>langOf(source)==='tr'?' TSİ':' '+offsets.formatToParts(moment(ts)).find(p=>p.type==='timeZoneName').value;

// --- Slack text -----------------------------------------------------------
const entity=s=>s.replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&');
const linkText=(url,label)=>{
  const bare=x=>x.replace(/^(https?:\/\/|mailto:|tel:)/i,'').replace(/\/$/,'');
  if(!label||bare(label)===bare(url))return /^(mailto|tel):/i.test(url)?label||bare(url):url;
  return label+' ('+url+')';
};
// Slack hides the names of private channels from non-members, so an unknown one stays unnamed.
const channelRef=(name,source)=>'#'+(name?name.replace(/^#/,''):wordsOf(source).hidden);
function token(x,source){
  const cut=x.indexOf('|'),head=cut<0?x:x.slice(0,cut),label=cut<0?'':x.slice(cut+1);
  if(head[0]==='@')return '@'+(source.people[head.slice(1)]||label||head.slice(1));
  if(head[0]==='#')return channelRef(source.people[head.slice(1)]||label,source);
  if(head[0]==='!'){
    if(/^!(here|channel|everyone)$/.test(head))return '@'+head.slice(1);
    return label||head.slice(1).split('^')[0];
  }
  return linkText(head,label);
}
function slackText(raw,source){
  return String(raw||'').split(/(```[\s\S]*?```|`[^`\n]+`)/).map((part,i)=>{
    const t=part.replace(/<([^<>]+)>/g,(all,x)=>token(x,source));
    return entity(i%2?t:emojify(t));
  }).join('').trim();
}

// Rich text keeps the author's characters apart from mentions and emoji, so it is preferred over "text".
const marks=[['code','`'],['strike','~'],['italic','_'],['bold','*']];
function styled(text,style){
  if(!style||!text.trim())return text;
  const [,before,core,after]=text.match(/^(\s*)([\s\S]*?)(\s*)$/);
  let out=core;
  for(const [name,mark] of marks)if(style[name])out=mark+out+mark;
  return before+out+after;
}
function inline(e,source){
  switch(e?.type){
    case 'text':return styled(String(e.text??''),e.style);
    case 'link':return linkText(String(e.url||''),e.text||'');
    case 'emoji':{
      if(typeof e.unicode==='string'&&/^[0-9a-f]+(-[0-9a-f]+)*$/i.test(e.unicode))return String.fromCodePoint(...e.unicode.split('-').map(h=>parseInt(h,16)));
      return emojify(':'+e.name+':');
    }
    case 'user':return '@'+(source.people[e.user_id]||e.user_id);
    case 'channel':return channelRef(source.people[e.channel_id],source);
    case 'usergroup':return '@'+(source.people[e.usergroup_id]||e.usergroup_id);
    case 'broadcast':return '@'+(e.range||'channel');
    case 'date':return e.fallback||written(e.timestamp,source);
    case 'color':return e.value||'';
    default:return typeof e?.text==='string'?e.text:'';
  }
}
const joined=(list,source)=>(list||[]).map(e=>inline(e,source)).join('');
function richText(block,source){
  const out=[],numbers=[];
  for(const part of block.elements||[]){
    if(part.type==='rich_text_list'){
      const depth=part.indent||0;
      numbers.length=depth+1;
      let n=part.style==='ordered'?(part.offset??numbers[depth]??0):0;
      for(const row of part.elements||[])out.push('  '.repeat(depth)+(part.style==='ordered'?++n+'. ':'• ')+joined(row.elements,source));
      if(part.style==='ordered')numbers[depth]=n;
      continue;
    }
    numbers.length=0;
    const text=joined(part.elements,source);
    if(part.type==='rich_text_preformatted')out.push('```\n'+text.replace(/\n$/,'')+'\n```');
    else if(part.type==='rich_text_quote')out.push(text.replace(/\n$/,'').split('\n').map(l=>'> '+l).join('\n'));
    else out.push(text.replace(/\n$/,''));
  }
  return out.join('\n');
}
// Cards written by apps: headers, sections, fields, context, images and tables.
function cardText(blocks,source){
  const out=[];
  const say=t=>t&&out.push(slackText(t.text??t,source));
  for(const b of blocks||[]){
    if(b.type==='rich_text')out.push(richText(b,source));
    else if(b.type==='image')out.push(linkText(String(b.image_url||b.slack_file?.url||''),b.title?.text||b.alt_text||''));
    else if(b.type==='context')out.push((b.elements||[]).map(e=>slackText(e.text||e.alt_text||'',source)).filter(Boolean).join(' '));
    else if(b.type==='table')out.push((b.rows||[]).map(r=>r.map(c=>c.type==='rich_text'?richText(c,source):slackText(c.text,source)).join(' | ')).join('\n'));
    else{say(b.text);for(const f of b.fields||[])say(f)}
  }
  return out.filter(x=>x.trim()).join('\n');
}
function humanText(m,source){
  const rich=(m.blocks||[]).filter(b=>b.type==='rich_text');
  if(rich.length){
    const text=rich.map(b=>richText(b,source)).join('\n').trim();
    if(text)return text;
  }
  return slackText(m.text,source)||cardText(m.blocks,source).trim();
}

// --- Files ----------------------------------------------------------------
function localFile(f){
  return f&&/^F[A-Z0-9]+$/.test(f.id)&&!f.is_external&&f.mode!=='external'&&
    f.filetype!=='remote'&&!f.external_url&&!f.is_tombstoned&&f.mode!=='tombstone'&&f.mode!=='hidden_by_limit';
}
function fileMime(f){
  const m=String(f.mimetype||'').split(';')[0].trim().toLowerCase();
  if(m==='image/jpg'||m==='image/pjpeg')return 'image/jpeg';
  return /^[a-z0-9][a-z0-9.+_-]{0,100}\/[a-z0-9][a-z0-9.+_-]{0,160}$/.test(m)?m:'application/octet-stream';
}
function fileName(f){
  const raw=String(f.name||f.title||f.id);
  const label=raw.replace(/[\x00-\x1f\x7f"\\/\u202a-\u202e\u2066-\u2069]/g,'_').trim();
  return label&&label!=='.'&&label!=='..'?label:String(f.id);
}
// files: will be uploaded · links: live elsewhere (Drive, OneDrive) · lost: cannot be moved, with the reason
function attachments(list){
  const files=[],links=[],lost=[],seen=new Set();
  for(const f of list){
    if(!f||seen.has(f.id))continue;
    seen.add(f.id);
    const name=fileName(f);
    if(f.mode==='tombstone'||f.is_tombstoned){lost.push({name:String(f.id),why:'gone'});continue}
    if(f.mode==='hidden_by_limit'){lost.push({name:String(f.id),why:'limit'});continue}
    if(!localFile(f)){
      const url=f.external_url||f.url_private||f.permalink;
      if(url)links.push('🔗 '+linkText(String(url),f.title||f.name||''));else lost.push({name,why:'access'});
      continue;
    }
    const size=Number(f.size),pending=f.file_access==='check_file_info';
    if(!pending&&(f.size==null||f.size===''||!Number.isSafeInteger(size)||size<0)){lost.push({name,why:'access'});continue}
    if(size>maxFileBytes){lost.push({name,why:'big'});continue}
    const mime=fileMime(f);
    files.push({id:f.id,name,size:pending?-1:size,mime,updated:f.updated||f.timestamp||0,
      inline:inlineTypes.has(mime)&&size!==0,legacy:inlineTypes.has(f.mimetype)&&size>0});
  }
  return {files,links,lost};
}

// --- Forwarded messages, app cards and link previews ----------------------
function quoted(a,source){
  // Slack asks the sender whether a private message may be shown. Undecided means hidden from others.
  if(a.private_channel_prompt)return a.from_url?'↪ '+a.from_url:'';
  const inner=(a.message_blocks||[]).flatMap(x=>x.message?.blocks||[]);
  const text=humanText({blocks:inner,text:a.text},source)||slackText(a.fallback,source);
  const who=source.people[a.author_id]||cleanName(a.author_name||a.author_subname);
  const head='↪ '+[wordsOf(source).forwarded,who,stamp(String(a.ts))?written(a.ts,source)+zone(a.ts,source):''].filter(Boolean).join(' · ');
  return [head,...text.split('\n').filter((l,i,all)=>l||all.length>1).map(l=>'> '+l)].join('\n');
}
function appCard(a,source){
  const lines=[a.pretext,a.author_name,a.title&&a.title_link?linkText(String(a.title_link),slackText(a.title,source)):a.title,a.text]
    .filter(Boolean).map((t,i)=>i===2&&a.title_link?t:slackText(t,source));
  for(const f of a.fields||[])lines.push([slackText(f.title,source),slackText(f.value,source)].filter(Boolean).join(': '));
  const body=cardText(a.blocks,source);
  if(body)lines.push(body);
  if(a.image_url)lines.push(String(a.image_url));
  return lines.filter(Boolean).join('\n')||slackText(a.fallback,source);
}
const shared=a=>a.is_share||a.is_msg_unfurl||a.is_reply_unfurl;

// --- Message kinds --------------------------------------------------------
// Slack's own notices about the conversation. Everything else is either moved or reported.
const notices=/^(channel|group)_(archive|unarchive|join|leave|name|purpose|topic|convert_to_private|convert_to_public|posting_permissions)$|^(pinned_item|unpinned_item|reminder_add|message_changed|message_deleted|message_replied|ekm_access_denied|tombstone|bot_add|bot_remove|bot_enable|bot_disable|sh_room_created|sh_room_shared|huddle_thread|app_conversation_join|file_mention|document_mention|channel_canvas_updated|tabbed_canvas_updated)$/;
const personal=new Set(['','file_share','me_message','thread_broadcast','reply_broadcast']);
function kindOf(m,bots){
  const sub=m.subtype||'';
  if(notices.test(sub)||m.hidden)return 'system';
  if(sub==='bot_message'||!slackUID(m.user)||m.user==='USLACKBOT'||bots?.has(m.user))return 'bot';
  return personal.has(sub)?'person':'other';
}
const actorOf=m=>slackUID(m.user)?m.user:String(m.bot_id||'APP').replace(/[^A-Z0-9]/g,'').slice(0,20)||'APP';
const appName=(m,source)=>cleanName(m.username||m.bot_profile?.name||source.people[m.user]||'')||wordsOf(source).unnamed;
const personName=(m,source)=>source.people[m.user]||cleanName(m.user_profile?.real_name||m.user_profile?.display_name)||m.user||wordsOf(source).unknown;

function item(m,source){
  check(stamp(m.ts),T('Slack tarihi doğrulanamadı.','The Slack date could not be verified.'));
  const ts=m.ts,kind=kindOf(m,source.bots),word=wordsOf(source);
  const parent=stamp(m.thread_ts)&&m.thread_ts!==ts?m.thread_ts:'';
  const row={ts,kind,parent,date:written(ts,source)+zone(ts,source),author:kind==='bot'?appName(m,source)+' ('+word.app+')':personName(m,source),
    thread:parent?' · '+word.reply+' → '+written(parent,source):'',body:'',files:[],lost:[],skip:'',code:''};
  const stop=(code,why)=>({...row,code,skip:why});
  if(kind==='system')return stop('system',T('Slack sistem kaydı','Slack system notice'));
  const extra=m.attachments||[],forwarded=extra.filter(shared);
  const {files,links,lost}=attachments([...(m.files||[]),...forwarded.flatMap(a=>a.files||[])]);
  const cards=kind==='bot'||m.bot_id?extra.filter(a=>!shared(a)):[];
  let main=humanText(m,source);
  if(kind==='bot'){
    const card=cardText(m.blocks,source).trim();
    if(card&&!card.includes(main))main=[main,card].filter(Boolean).join('\n');else main=card||main;
  }
  if(m.subtype==='me_message'&&main)main='_'+main+'_';
  const body=[main,...cards.map(a=>appCard(a,source)),...forwarded.map(a=>quoted(a,source)),...links].filter(x=>x.trim()).join('\n');
  if(files.length>fileLimit)lost.push(...files.splice(fileLimit).map(f=>({name:f.name,why:'many'})));
  if(kind==='other'&&!body&&!files.length)return stop('other',T('Desteklenmeyen Slack kaydı · '+m.subtype,'Unsupported Slack record · '+m.subtype));
  if(!body&&!files.length)return lost.some(x=>x.why!=='gone')?{...row,lost,empty:true}:stop(lost.length?'gone':'empty',lost.length?T('Dosya Slack’te silinmiş','The file was deleted in Slack'):T('Boş mesaj','Empty message'));
  return {...row,body,files,lost:lost.filter(x=>x.why!=='gone')};
}
// "archive" marks messages posted by another account on behalf of someone who cannot sign in any more.
function heading(row,source,{archive=false,threaded=false}={}){
  if(source.self)return '';
  return (archive?wordsOf(source).archive:'Slack')+(source.origin?' · '+wordsOf(source).group+': '+source.origin:'')+' · '+row.author+' · '+row.date+(threaded?'':row.thread);
}
const lostText={big:T('boyut sınırını aşıyor','over the size limit'),access:T('Slack’te erişilemiyor','not accessible in Slack'),limit:T('Slack planı gizliyor','hidden by the Slack plan'),many:T('mesajdaki 10 ek sınırını aşıyor','over the limit of 10 files per message'),
  refused:T('ClickUp reddetti','refused by ClickUp'),missing:T('Slack’ten indirilemedi','could not be downloaded from Slack'),format:T('dosya bozuk veya eksik','damaged or incomplete')};
// Notes are stored as a code and, after "|", what is known. For files that is a reason and the names, or
// only their number for private conversations.
function noteDetail(note){
  const [code,why,...names]=note.split('|'),list=names.join('|'),n=Number(list.match(/^#(\d+)$/)?.[1]);
  if(code!=='file'||!lostText[why])return note.slice(code.length+1);
  return J`${n?T(n+' dosya',plural(n,'file')):list} · ${lostText[why]}`;
}

// Long texts are split on line breaks, never inside a surrogate pair.
function pieces(text,limit=textLimit){
  const out=[];
  while(text.length>limit){
    let at=text.lastIndexOf('\n',limit);
    if(at<limit/2)at=text.lastIndexOf(' ',limit);
    if(at<limit/2)at=/[\ud800-\udbff]/.test(text[limit-1])?limit-1:limit;
    out.push(text.slice(0,at));text=text.slice(at).replace(/^\n/,'');
  }
  return [...out,text];
}
// Markdown is only needed to embed files. A caption joins them in one message when it has
// nothing Markdown could change; otherwise the exact text goes first as plain text.
const plainEnough=t=>!/[\\`*~\[\]<>|&\n]|(^|\W)_|_(\W|$)|^\s*([#+=-]|\d+[.)])/.test(t);
const escaped=t=>t.replace(/[\\`*_{}\[\]()<>#+!|~]/g,'\\$&');
const same=(a,b)=>flat(a)===flat(b);
const flat=s=>String(s??'').normalize('NFC').replace(/\\([!-/:-@[-`{-~])/g,'$1').replace(/\s+/g,' ').trim();

// ── files ─────────────────────────────────────────────────────────────────
// Copies one Slack file into ClickUp. Small files are buffered, large ones are streamed.

// Several conversations move at once inside 128 MB of memory, and a buffered file exists in a few copies.
const buffered=4*1024*1024;
const uploading=T('ClickUp dosya yükleme','ClickUp file upload');
const attachmentID=x=>typeof x==='string'&&/^[A-Za-z0-9_.-]{1,200}$/.test(x);
// "why" is a reason code: the message continues without this file and the file is reported.
const lose=(why,detail,status)=>{throw Object.assign(new Stop(T('Dosya aktarılamadı.','The file could not be moved.')),{why,detail,status})};
const patience=size=>90000+Math.min(600000,Math.ceil(Math.max(0,size)/1048576)*2000);

function fileURL(f){
  for(const addr of [f.url_private_download,f.url_private]){
    if(!addr)continue;
    try{
      const u=new URL(addr);
      if(u.origin==='https://files.slack.com'&&!u.username&&!u.password&&
         u.pathname.startsWith('/files-pri/')&&u.pathname.split('/')[2].endsWith('-'+f.id))return u.href;
    }catch{}
  }
  lose('access','no trusted url');
}
// The bytes decide how an image is shown. A wrong extension must not stop the transfer.
function sniff(a){
  const head=(...n)=>n.every((v,i)=>a[i]===v),ascii=(pos,n)=>String.fromCharCode(...a.slice(pos,pos+n));
  if(head(137,80,78,71,13,10,26,10))return 'image/png';
  if(head(255,216,255))return 'image/jpeg';
  if(['GIF87a','GIF89a'].includes(ascii(0,6)))return 'image/gif';
  if(ascii(0,4)==='RIFF'&&ascii(8,4)==='WEBP')return 'image/webp';
  return '';
}
function settleType(pic,chunks){
  if(!pic.inline)return;
  const head=new Uint8Array(12);
  let used=0;
  for(const c of chunks){if(used>11)break;head.set(c.subarray(0,12-used),used);used+=c.byteLength}
  const real=sniff(head);
  if(real)pic.mime=real;else{pic.inline=false;pic.mime='application/octet-stream'}
}
async function download(token,f,pic){
  const url=fileURL(f);
  let res;
  try{res=await timed(url,{headers:{Authorization:'Bearer '+token}},patience(pic.size))}
  catch{throw Object.assign(new Stop(T('Slack dosyası indirilemedi.','The Slack file could not be downloaded.')),{transient:true,detail:'file download'})}
  if(res.status!==200)discard(res);
  if(res.status===429)throw Object.assign(new Stop(T('Slack dosya kotası doldu.','Slack’s rate limit for files was reached.')),{wait:Number(res.headers.get('Retry-After'))||60});
  if(res.status>=500)throw Object.assign(new Stop(T('Slack dosyası indirilemedi. HTTP '+res.status,'The Slack file could not be downloaded. HTTP '+res.status)),{transient:true,status:res.status,detail:'file download'});
  if(res.status!==200||!res.body)lose(res.status===404||res.status===410?'missing':'access','slack file',res.status);
  const type=(res.headers.get('content-type')||'').split(';')[0].trim().toLowerCase();
  const html=type==='text/html'||type==='application/xhtml+xml';
  // A sign-in page instead of the file means the token may not read it.
  if(html&&type!==pic.mime&&!/\.x?html?$/i.test(pic.name)&&!/^(quip|canvas|docs|space)$/.test(f.mode||f.filetype||'')){discard(res);lose('access','login page')}
  // A canvas arrives as a web page without an extension. With one it opens after the move.
  if(html&&!/\.\w{1,8}$/.test(pic.name)){pic.name+='.html';pic.mime='text/html'}
  const declared=res.headers.get('content-encoding')?0:Number(res.headers.get('content-length')||0);
  if(declared>maxFileBytes){discard(res);lose('big','size '+declared)}
  return {body:res.body,size:declared||pic.size};
}
async function readAll(body,limit){
  const reader=body.getReader(),chunks=[];
  let used=0;
  while(true){
    const {done,value}=await reader.read();
    if(done)return {chunks,used};
    used+=value.byteLength;
    if(used>limit){await reader.cancel().catch(()=>{});lose('big','size '+used)}
    chunks.push(value);
  }
}
// Cloudflare streams large downloads directly into a fixed-size multipart body.
async function streamFile(body,pic,size,target,headers){
  const boundary='----migration'+rand();
  const reader=body.getReader(),prefix=[];
  let used=0;
  try{
    while(used<12){
      const {value,done}=await reader.read();
      if(done)lose('format','short file');
      prefix.push(value);used+=value.byteLength;
    }
  }catch(e){await reader.cancel().catch(()=>{});throw e}
  finally{reader.releaseLock()}
  settleType(pic,prefix);
  const start=enc.encode('--'+boundary+'\r\nContent-Disposition: form-data; name="attachment"; filename="'+pic.name+'"\r\nContent-Type: '+pic.mime+'\r\n\r\n');
  const end=enc.encode('\r\n--'+boundary+'--\r\n');
  const data=new FixedLengthStream(start.byteLength+size+end.byteLength);
  const ac=new AbortController();
  const pump=async()=>{
    try{
      const first=data.writable.getWriter();
      try{await first.write(start);for(const chunk of prefix)await first.write(chunk)}finally{first.releaseLock()}
      await body.pipeTo(data.writable,{preventClose:true,signal:ac.signal});
      const last=data.writable.getWriter();
      try{await last.write(end);await last.close()}finally{last.releaseLock()}
    }catch{
      await data.writable.abort().catch(()=>{});
      throw Object.assign(new Stop(T('Dosya akışı tamamlanmadı.','The file stream was interrupted.')),{transient:true,detail:'file stream'});
    }
  };
  try{
    const [response]=await Promise.all([requestJSON(target,{method:'POST',
      headers:{...headers,'Content-Type':'multipart/form-data; boundary='+boundary},body:data.readable},uploading,patience(size)),pump()]);
    return response;
  }catch(e){
    ac.abort();
    if(!body.locked)await body.cancel().catch(()=>{});
    if(!data.readable.locked)await data.readable.cancel().catch(()=>{});
    throw e;
  }
}
// Returns the ClickUp attachment id. An upload that already succeeded is reused after a retry.
async function uploadFile({db,reader,writer,workspace,target,key},m,pic){
  const k=await hash(JSON.stringify(['upload-3',key,target,writer.click,pic.id]));
  const old=(await db.prepare('SELECT state FROM sent WHERE k=?').bind(k).first())?.state;
  if(old?.startsWith('file:')&&attachmentID(old.slice(5)))return old.slice(5);
  let f=[...(m.files||[]),...(m.attachments||[]).flatMap(a=>a.files||[])].find(x=>x?.id===pic.id);
  if(pic.size<0||!f?.url_private_download&&!f?.url_private){
    try{f=(await stCall(reader,'files.info',{file:pic.id})).file}
    catch(e){if(e.rejected)lose('access',e.code);throw e}
    if(f?.id!==pic.id||!localFile(f))lose('access','files.info');
    pic.size=Number(f.size)||0;pic.mime=fileMime(f);pic.name=fileName(f);
  }
  const endpoint='https://api.clickup.com/api/v3/workspaces/'+workspace+'/chat_channels/'+target+'/attachments';
  const headers={Authorization:'Bearer '+writer.ct,Accept:'application/json'};
  const {body,size}=await download(reader,f,pic);
  let res;
  try{
    if(size>buffered&&typeof FixedLengthStream==='function')res=await streamFile(body,pic,size,endpoint,headers);
    else{
      let got;
      try{got=await readAll(body,maxFileBytes)}
      catch(e){if(e.why)throw e;throw Object.assign(new Stop(T('Slack dosyası yarıda kesildi.','The Slack file was cut off.')),{transient:true,detail:'file stream'})}
      settleType(pic,got.chunks);
      const form=new FormData();
      form.append('attachment',new Blob(got.chunks,{type:pic.mime}),pic.name);
      got.chunks.length=0;
      res=await requestJSON(endpoint,{method:'POST',headers,body:form},uploading,patience(got.used));
    }
  }catch(e){
    // Signed out or unknown channel is about the account or the target, not about this file.
    if(e.rejected&&![401,404].includes(e.status))lose(e.status===413?'big':'refused',e.detail,e.status);
    throw e;
  }
  const root=res.data??res,obj=root.attachment??root.attachments?.[0]??root[0]??root,id=obj?.id??obj?.attachment_id;
  if(!attachmentID(id))throw Object.assign(new Stop(T('ClickUp ek kimliği alınamadı.','ClickUp returned no attachment ID.')),{transient:true,detail:'attachment id'});
  await db.prepare('INSERT OR REPLACE INTO sent(k,state) VALUES(?,?)').bind(k,'file:'+id).run();
  return id;
}
const embed=(pic,id,n,source)=>(pic.inline?'!['+wordsOf(source).image:'['+wordsOf(source).file)+' '+n+'](#attachment#'+id+')';

// Match only attachment references returned for this message. Never open signed links.
function hasFiles(msg,ids){
  const found=new Set();
  const exact=value=>{if(typeof value==='string'&&ids.includes(value))found.add(value)};
  function link(raw){
    if(typeof raw!=='string'||!raw||raw.length>16000)return;
    if(raw.startsWith('#attachment#')){exact(raw.slice(12));return}
    let url;
    try{url=new URL(raw.replaceAll('&amp;','&'))}catch{return}
    if(url.protocol!=='https:'||!(url.hostname==='clickup.com'||url.hostname.endsWith('.clickup.com')||url.hostname.endsWith('.clickup-attachments.com')))return;
    for(const part of url.pathname.split('/')){
      let value;
      try{value=decodeURIComponent(part)}catch{continue}
      exact(value);exact(value.replace(/\.[a-z0-9_+-]{1,32}$/i,''));
    }
    for(const k of ['id','attachment','attachmentId','attachment_id','file_id','fileId'])exact(url.searchParams.get(k));
  }
  function walk(a){
    if(Array.isArray(a)){a.forEach(walk);return}
    if(typeof a==='string'){exact(a);link(a);return}
    if(!a||typeof a!=='object')return;
    for(const k of ['id','attachment_id','attachmentId','file_id','fileId'])exact(a[k]);
    for(const k of ['url','url_w_query','download_url','src','link','thumbnail_url'])link(a[k]);
    if(a.attachment)walk(a.attachment);
    if(a.file)walk(a.file);
  }
  for(const list of [msg.attachments,msg.attachment_ids,msg.inline_attachments,msg.files,msg.images]){
    if(Array.isArray(list))list.forEach(walk);
    else if(list&&typeof list==='object'){walk(list);for(const [key,value] of Object.entries(list)){exact(key);walk(value)}}
  }
  if(typeof msg.content==='string')for(const match of msg.content.matchAll(/(?:^|[^\\])!?\[[^\]\n]*\]\(<?([^\s)>]+)>?/gm))link(match[1]);
  return ids.every(id=>found.has(id));
}

// ── deliver ───────────────────────────────────────────────────────────────
// Delivers one Slack message exactly once. The receipt in "sent" is claimed before the request and
// settled after it, so a lost answer is looked up in ClickUp instead of being sent again blindly.

const settleAfter=30;   // seconds before an unanswered request is looked up
const resendAfter=75;   // seconds before a message that is certainly absent may be sent again
const receiptKey=(owner,ts)=>hash(JSON.stringify([owner,ts]));
const messageAuthor=msg=>msg.user_id??msg.creator_id??msg.user?.id??msg.creator?.id??msg.author?.id??msg.author_id;
const chat=job=>'v3/workspaces/'+job.workspace+'/chat/';
const requests={send:T('mesaj gönderimi','message delivery'),reply:T('yanıt gönderimi','reply delivery'),look:T('gönderim kontrolü','delivery check'),open:T('gönderim doğrulaması','delivery verification')};

// What is still missing, judging by the receipt. Older releases used several closing states.
function outstanding(state,files,miss=''){
  if(!state)return {text:true,files};
  if(state==='done')return {files};
  if(state==='done:image'||state==='done:manual')return {files:files.filter(f=>!f.legacy)};
  if(state==='done:files'||state==='done:manualfiles')return {files:miss?files.filter(f=>miss.split(',').includes(f.id)):[]};
  return {open:true,files};
}
const finished=state=>/^done:(files|manualfiles)$/.test(state||'');

const receipt='s.state,p.msg,p.at,p.prior,p.miss FROM';
const load=async(db,k)=>await db.prepare('SELECT '+receipt+' (SELECT ? AS k) q LEFT JOIN sent s ON s.k=q.k LEFT JOIN mc_posts p ON p.k=q.k').bind(k).first()||{};
// Receipts of many messages with one query. Only a hint: the claim checks the state again.
async function loadMany(db,keys){
  const rows=(await db.prepare('SELECT q.value k,'+receipt+' json_each(?) q LEFT JOIN sent s ON s.k=q.value LEFT JOIN mc_posts p ON p.k=q.value').bind(JSON.stringify(keys)).all()).results;
  return new Map(rows.map(r=>[r.k,r]));
}
// One claim per message. It only succeeds while the run and the author's permission are still valid.
async function claim(job,writer,k,ts,to,prior){
  const rules=[job.live?.(),writer.live?.(ts)].filter(Boolean),valid=['1',...rules.map(r=>r.sql)].join(' AND '),args=rules.flatMap(r=>r.args);
  const before=prior?'EXISTS(SELECT 1 FROM sent WHERE k=? AND state=?)':'NOT EXISTS(SELECT 1 FROM sent WHERE k=?)',was=prior?[k,prior]:[k];
  const db=job.db,done=await db.batch([
    db.prepare('INSERT INTO mc_posts(k,at,prior) SELECT ?,?,? WHERE '+before+' AND '+valid+' ON CONFLICT(k) DO UPDATE SET at=excluded.at,prior=excluded.prior').bind(k,now(),prior||'',...was,...args),
    prior?db.prepare('UPDATE sent SET state=? WHERE k=? AND state=? AND '+valid).bind(to,k,prior,...args)
      :db.prepare('INSERT INTO sent(k,state) SELECT ?,? WHERE '+before+' AND '+valid).bind(k,to,k,...args)
  ]);
  if(done[1].meta.changes===1)return;
  const state=(await load(db,k)).state;
  if((state||'')!==(prior||''))throw Object.assign(new Stop(T('Bu mesaj şu anda başka bir işlemde.','Another run is working on this message.')),{again:10,taken:true});
  throw Object.assign(new Stop(T('Aktarım durduruldu veya yazar izni kalktı.','The transfer was stopped or the author withdrew the permission.')),{lost:true});
}
const release=(job,k,from,prior)=>(prior?job.db.prepare('UPDATE sent SET state=? WHERE k=? AND state=?').bind(prior,k,from)
  :job.db.prepare('DELETE FROM sent WHERE k=? AND state=?').bind(k,from)).run();
const settle=(job,k,state,msg,miss='')=>job.db.batch([
  job.db.prepare('INSERT OR REPLACE INTO sent(k,state) VALUES(?,?)').bind(k,state),
  job.db.prepare("INSERT INTO mc_posts(k,msg,at,miss) VALUES(?,?,?,?) ON CONFLICT(k) DO UPDATE SET msg=CASE WHEN mc_posts.msg='' OR excluded.msg='' THEN mc_posts.msg||excluded.msg ELSE mc_posts.msg END,miss=excluded.miss").bind(k,msg||'',now(),miss)
]);

async function post(job,writer,k,ts,prior,to,body,parent,flatBody){
  await claim(job,writer,k,ts,to,prior);
  const send=async(path,name,content)=>{
    const res=await cuCall(writer.ct,path,name,{type:'message',...body,content}),msg=res.data??res;
    if(!clickID(String(msg.id??'')))throw Object.assign(new Stop(T('ClickUp mesaj kimliği alınamadı.','ClickUp returned no message ID.')),{transient:true,detail:'message id'});
    return {...msg,id:String(msg.id)};
  };
  try{
    if(parent){
      try{return await send(chat(job)+'messages/'+parent+'/replies',requests.reply,body.content)}
      // The thread cannot take replies. The refusal is certain, so the message goes to the conversation itself.
      catch(e){if(!e.rejected||![400,404].includes(e.status))throw e}
      delete body.send_reply_to_channel;
      return await send(chat(job)+'channels/'+job.target+'/messages',requests.send,flatBody);
    }
    return await send(chat(job)+'channels/'+job.target+'/messages',requests.send,body.content);
  }catch(e){
    if(e.wait||e.rejected)await release(job,k,to,prior);
    else if(e.transient)e.again=settleAfter;   // the claim stays: the message may exist
    throw e;
  }
}
// Returns the message, null when it is certainly absent, undefined when the list was inconclusive.
async function find(job,writer,since,match,parent,format){
  for(const path of [parent&&'messages/'+parent+'/replies','channels/'+job.target+'/messages'].filter(Boolean)){
    let cursor='',sure=false;
    for(let n=0;n<8&&!sure;n++){
      const j=await cuCall(writer.ct,chat(job)+path+'?limit=100&content_format='+encodeURIComponent(format)+(cursor?'&cursor='+encodeURIComponent(cursor):''),requests.look);
      const rows=rowsOf(j,path.endsWith('replies')?'replies':'messages');
      const hit=rows.find(r=>String(messageAuthor(r))===writer.click&&match(r));
      if(hit)return hit;
      const dates=rows.map(r=>Number(r.date)).filter(Boolean);
      cursor=nextCursor(j);
      sure=!cursor||dates.length>1&&dates[0]>=dates.at(-1)&&dates.at(-1)<since*1000;
    }
    if(!sure)return undefined;
  }
  return null;
}
const samePerson=(msg,writer)=>{
  const who=messageAuthor(msg);
  if(who!=null&&String(who)!==writer.click)throw Object.assign(new Stop(T('Mesaj beklenen ClickUp hesabından gitmedi. Aktarım durduruldu.','The message did not come from the expected ClickUp account. The transfer was stopped.')),{identity:true});
};
// ClickUp answered with an id, so the message exists. This only notices when it looks different.
async function readBack(job,writer,msg,looksRight,format){
  samePerson(msg,writer);
  if(looksRight(msg))return true;
  // An answer without the text is opened again a few times per run. Doing it always would halve the speed.
  if(msg.content===undefined&&(job.opened=(job.opened||0)+1)>3)return true;
  try{
    const r=await cuCall(writer.ct,chat(job)+'messages/'+msg.id+'?content_format='+encodeURIComponent(format),requests.open),fresh=r.data??r;
    samePerson(fresh,writer);
    return looksRight(fresh);
  }catch(e){if(e.identity)throw e;return true}
}

// An earlier attempt never got an answer. Look it up before doing anything else.
async function resume(job,writer,k,known,match,parent,format){
  const age=now()-known.at;
  if(age<settleAfter)throw Object.assign(new Stop(T('Önceki isteğin sonucu bekleniyor.','Waiting for the result of the previous request.')),{again:settleAfter-age});
  const hit=await find(job,writer,known.at-120,match,parent,format);
  if(hit)return {hit};
  if(hit===undefined)return {unsure:true};
  if(age<resendAfter)throw Object.assign(new Stop(T('Önceki isteğin sonucu kontrol ediliyor.','Checking the result of the previous request.')),{again:resendAfter-age});
  await release(job,k,known.state,known.prior);
  return {gone:true};
}

// A 2.x release stopped here without an answer and did not note when. Its message is looked for in the
// whole conversation, which is read once per run. Found means delivered, certainly absent means it can be
// sent. A message from the same second with another text stays a question for a person.
async function resumeOld(job,writer,k,known,m,parent,format){
  const age=now()-(job.born||0),row=item(m,{...job.source,lang:'tr'});   // 2.x wrote Turkish headers only
  if(age<300)throw Object.assign(new Stop(T('Önceki sürümün son isteği bekleniyor.','Waiting for the last request of the earlier release.')),{again:300-age});
  const starts=[(m.text||'').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&'),row.body].map(t=>flat(t).slice(0,80));
  const compare=x=>{
    const [first,...rest]=String(x.content??'').split('\n'),text=flat(rest.join('\n'));
    if(job.source.self)return starts.includes(flat(x.content).slice(0,80))?2:0;
    if(!/^\W*Slack/.test(first)||!flat(first).includes(row.date))return 0;
    return starts.some(s=>s?text.startsWith(s):flat(first).includes(flat(row.author)))?2:1;
  };
  let doubt=false;
  for(const path of [parent&&'messages/'+parent+'/replies','channels/'+job.target+'/messages'].filter(Boolean)){
    const read=(job.whole??={})[path+format]??=await readWhole(job,writer,path,format);
    for(const x of read.rows){const how=compare(x);if(how===2)return {hit:x};if(how)doubt=true}
    doubt||=!read.all;
  }
  if(doubt)return {unsure:true};
  await release(job,k,known.state,'');
  return {gone:true};
}
async function readWhole(job,writer,path,format){
  const rows=[];let cursor='';
  for(let n=0;n<40;n++){
    const j=await cuCall(writer.ct,chat(job)+path+'?limit=100&content_format='+encodeURIComponent(format)+(cursor?'&cursor='+encodeURIComponent(cursor):''),requests.look);
    rows.push(...rowsOf(j,path.endsWith('replies')?'replies':'messages'));
    cursor=nextCursor(j);
    if(!cursor)return {rows,all:true};
  }
  return {rows,all:false};
}

// Result: {state:'ok'|'skip'|'fix', note, msg}. A note on "ok" asks for a glance, "fix" needs a decision.
// Throws with wait, again, transient, lost, identity or status for the caller to schedule.
async function deliver(job,m,pickWriter,hint){
  const row=item(m,job.source),{db,source}=job;
  if(row.skip)return {state:'skip',note:row.code};
  const k=await receiptKey(job.owner,row.ts);
  let known=hint||await load(db,k),state=known.state||'';
  if(state==='done:manualfiles'||finished(state)&&!known.miss&&!row.lost.length)return {state:'ok',note:'',old:true,msg:known.msg||''};
  if(state==='done'&&!row.files.length&&!row.lost.length&&pieces(row.body).length===1)return {state:'ok',note:'',old:true,msg:known.msg||''};
  const writer=await pickWriter(row,m);
  const parent=row.parent?await job.parentID?.(row.parent)||'':'';
  const head=(threaded,extra='')=>{const h=heading(row,source,{archive:writer.archive,threaded});return h?h+extra:''};
  const join=(h,b)=>[h,b].filter(Boolean).join('\n');
  const broadcast=parent&&m.subtype==='thread_broadcast'?{send_reply_to_channel:true}:{};
  const notes=[];
  // Receipts that already name a ClickUp message are proof enough. Only the id has to be kept for replies.
  const named=state.match(/^verify(files|img)?:([A-Za-z0-9_-]+)/);
  if(named){
    state=named[1]==='files'?'done:files':named[1]==='img'?'done:image':'done';
    await settle(job,k,state,named[2]);known.msg=named[2];
  }
  const fileJob={db,reader:job.reader,writer,workspace:job.workspace,target:job.target,key:k};
  const lost=[...row.lost];
  async function upload(list){
    const got=[];
    for(const pic of list){
      try{got.push([pic,await uploadFile(fileJob,m,pic)])}
      catch(e){if(!e.why)throw e;lost.push({id:pic.id,name:pic.name,why:e.why});job.notice?.('file',e)}
    }
    return got;
  }
  const refs=got=>got.map(([pic,id],i)=>embed(pic,id,i+1,source)).join('\n');
  const missing=()=>lost.filter(x=>x.id).map(x=>x.id).join(',');

  if(state==='sending'||state==='pending'){
    // MESSAGE_LANGUAGE may have changed since the unanswered request, so both wordings are this message.
    const wordings=['tr','en'].map(lang=>{const s={...source,lang},r=item(m,s);return [true,false,!!parent].map(threaded=>join(heading(r,s,{archive:writer.archive,threaded}),r.body))});
    const r=!known.at?await resumeOld(job,writer,k,known,m,parent,'text/plain'):await resume(job,writer,k,known,x=>wordings.some(([a,b,start])=>same(x.content,a)||same(x.content,b)||
      !source.self&&flat(x.content).startsWith(flat(start).slice(0,160))),parent,'text/plain');
    if(r.unsure)return {state:'fix',note:'unsure'};
    if(r.hit){known.msg=String(r.hit.id);await settle(job,k,state='done',known.msg)}else state='';
  }
  if(state==='sending:image'&&!known.at){
    // Older releases sent pictures and documents of one message in two steps. Both kinds together cannot be told apart.
    const r=new Set(row.files.map(f=>!!f.legacy)).size>1?{unsure:true}:await resumeOld(job,writer,k,known,m,parent,'text/md');
    if(r.unsure||r.hit&&!/attachment/i.test(JSON.stringify([r.hit.content,r.hit.attachments])))return {state:'fix',note:'unsure'};
    if(r.hit){known.msg=String(r.hit.id);await settle(job,k,'done:files',known.msg,missing());return close()}
    state='';known={};
  }
  if(state==='sending:image'){
    // Attachment ids are unique to this message, so a single match identifies it.
    const tried=await upload(outstanding(known.prior||'',row.files,known.miss).files);
    const r=tried.length?await resume(job,writer,k,known,x=>tried.some(([,id])=>hasFiles(x,[id])),parent,'text/md'):{unsure:true};
    if(r.unsure)return {state:'fix',note:'unsure'};
    if(r.hit){
      known.miss=[...lost.filter(x=>x.id).map(x=>x.id),...tried.filter(([,id])=>!hasFiles(r.hit,[id])).map(([pic])=>pic.id)].join(',');
      await settle(job,k,state='done:files',known.prior?'':String(r.hit.id),known.miss);
      if(!known.miss)return close();
    }else state=known.prior||'';
    lost.length=0;lost.push(...row.lost);
  }
  let todo=outstanding(state,row.files,known.miss),got=null;
  if(todo.open)return {state:'fix',note:'unsure'};

  if(todo.text){
    const parts=pieces(row.body);
    if(todo.files.length&&parts.length===1&&plainEnough(row.body)){
      got=await upload(todo.files);
      if(got.length){
        const content=t=>join(join(escaped(head(t)),row.body),'\n'+refs(got)).trim();
        const msg=await post(job,writer,k,row.ts,'','sending:image',{content_format:'text/md',content:content(true),...broadcast},parent,content(false));
        known.msg=msg.id;
        await settle(job,k,'done:files',msg.id,missing());
        if(!await readBack(job,writer,msg,x=>hasFiles(x,got.map(g=>g[1])),'text/md'))notes.push('refs');
        return close();
      }
      if(!row.body)return close();
    }
    if(!row.body&&!todo.files.length)return close();
    if(row.body){
      const body=t=>join(head(t,parts.length>1?' · 1/'+parts.length:''),parts[0]);
      const msg=await post(job,writer,k,row.ts,'','sending',{content_format:'text/plain',content:body(!!parent),...broadcast},parent,body(false));
      await settle(job,k,state='done',msg.id);known={...known,msg:msg.id};
      if(!await readBack(job,writer,msg,x=>same(x.content,body(true))||same(x.content,body(false)),'text/plain'))notes.push('differs');
    }
  }
  // Parts of a very long message have their own receipts, so an interruption repeats nothing.
  const parts=known.msg&&row.body?pieces(row.body):[];
  for(let n=1;n<parts.length;n++){
    const pk=await hash(JSON.stringify([job.owner,row.ts,'part',n])),p=await load(db,pk);
    if(p.state==='done')continue;
    const content=join(head(true,' · '+(n+1)+'/'+parts.length),parts[n]);
    if(p.state){
      const r=await resume(job,writer,pk,p,x=>same(x.content,content),parent,'text/plain');
      if(r.unsure)return {state:'fix',note:'unsure'};
      if(r.hit){await settle(job,pk,'done',String(r.hit.id));continue}
    }
    const msg=await post(job,writer,pk,row.ts,'','sending',{content_format:'text/plain',content},parent,content);
    await settle(job,pk,'done',msg.id);
  }
  if(todo.files.length){
    got??=await upload(todo.files);
    if(got.length){
      // Files on their own message carry the author line too, so they stay readable after a later retry.
      const content=t=>join(escaped(head(t,row.body?' · '+wordsOf(source).files:'')),'\n'+refs(got)).trim();
      const msg=await post(job,writer,k,row.ts,state,'sending:image',{content_format:'text/md',content:content(true),...broadcast},parent,content(false));
      if(!row.body)known.msg=msg.id;
      await settle(job,k,'done:files',row.body?'':msg.id,missing());
      if(!await readBack(job,writer,msg,x=>hasFiles(x,got.map(g=>g[1])),'text/md'))notes.push('refs');
    }
  }
  return close();

  function close(){
    if(!lost.length)return {state:'ok',note:notes[0]||'',msg:known.msg||''};
    return {state:'fix',note:'file|'+lost[0].why+'|'+(job.names===false?'#'+lost.length:lost.map(x=>x.name).join(', ').slice(0,240)),msg:known.msg||''};
  }
}

// A person looked at ClickUp: close the receipt, or allow the message to be sent again.
async function decide(db,owner,ts,how){
  const k=await receiptKey(owner,ts),known=await load(db,k),state=known.state||'';
  if(how==='seen'){
    await settle({db},k,'done:manualfiles','','');
    return 'ok';
  }
  check(how==='resend',T('Geçersiz seçim.','Not a valid choice.'));
  check(!known.at||now()-known.at>=settleAfter,T('Önceki istek henüz sonuçlanmadı. Yarım dakika sonra dene.','The previous request has no result yet. Try again in half a minute.'));
  if(state==='sending'||state==='pending')await db.prepare('DELETE FROM sent WHERE k=? AND state=?').bind(k,state).run();
  else if(state==='sending:image')await release({db},k,state,known.prior);
  return 'new';
}

// ── directory ─────────────────────────────────────────────────────────────
// Who is who in both products. Accounts are matched by company e-mail address only.

const cache=new WeakMap(),channelNames=new WeakMap();
// Names of public channels, for mentions inside messages.
async function publicChannels(key,s){
  const hit=channelNames.get(key);
  if(hit&&hit.until>now())return hit.names;
  const names={};
  for(const c of await slackPages(s.st,'conversations.list',{types:'public_channel',exclude_archived:'false'},'channels'))if(c.is_private===false&&c.name)names[c.id]=cleanName(c.name);
  channelNames.set(key,{names,until:now()+600});
  return names;
}
async function directory(env,s,fresh=false){
  const key=env.DB.raw??env.DB,space=scopeOf(s),hit=cache.get(key);
  if(!fresh&&hit?.space===space&&hit.until>now())return hit;
  const [users,teams,channels]=await Promise.all([slackPages(s.st,'users.list',{},'members'),cuCall(s.ct,'v2/team',T('üye eşleştirme','member matching')),publicChannels(key,s)]);
  const members=teams.teams?.find(t=>String(t.id)===s.workspace)?.members;
  check(Array.isArray(members),T('ClickUp hesap listesi alınamadı.','The list of ClickUp accounts could not be read.'));
  const clickBy=new Map(),mailBy=new Map(),nameBy=new Map();
  for(const m of members){
    const email=mail(m.user?.email),id=String(m.user?.id??'');
    if(!/^\d+$/.test(id))continue;
    nameBy.set(id,cleanName(m.user.username)||email||id);
    if(!email)continue;
    mailBy.set(id,email);
    clickBy.set(email,clickBy.has(email)?null:id);   // two accounts with one address match nobody
  }
  const people=new Map(),names={...channels},bots=new Set(['USLACKBOT']);
  for(const u of users){
    if(!slackUID(u.id))continue;
    if(u.is_bot||u.is_app_user||u.id==='USLACKBOT')bots.add(u.id);
    const email=slackMail(env,u.profile?.email),name=cleanName(u.profile?.real_name||u.real_name||u.profile?.display_name||u.name)||u.id;
    names[u.id]=name;
    const outside=!!u.is_stranger||!!u.team_id&&u.team_id!==s.team||!u.deleted&&!colleague(email,s);
    people.set(u.id,{uid:u.id,name,email,active:!u.deleted,bot:bots.has(u.id),outside,click:!u.deleted&&!outside&&clickBy.get(email)||''});
  }
  const dir={space,until:now()+60,people,names,bots,mailBy,nameBy};
  cache.set(key,dir);
  return dir;
}
// Empty when the person can sign in and approve. Otherwise the reason their messages go through the archive account.
function whyArchive(dir,uid,members){
  const p=dir.people.get(uid);
  if(!p)return 'unknown';
  if(p.bot)return 'bot';
  if(!p.active)return 'left';
  if(p.outside)return 'outside';
  if(!p.click)return 'noclick';
  return members&&!members.has(uid)?'notmember':'';
}

// ── grants ────────────────────────────────────────────────────────────────
// Permissions. A channel permission covers one channel, a DM permission covers the author's own
// messages in shared conversations. Both last seven days from approval and can be withdrawn at any time.
// The migration owner can answer for people who are connected, see "On behalf of the authors".

// 7d-v2: permissions include messages written while they are valid and let the approving
// member's account post for people who cannot sign in any more.
const consentVersion='7d-v2';
const currentTerms=2;
const dmSource='dm';
function checkConsent(input){
  check(input.approved===true&&input.consentVersion===consentVersion,T('İzin koşulları güncellendi. Sayfayı yenileyip izni tekrar onayla.','The terms have changed. Reload the page and approve again.'));
}
const context=(env,j)=>JSON.stringify([env.APP_ORIGIN,j.space,j.id,j.actor,j.source,j.label,j.priv,j.expiry,j.cutoff]);
async function openGrant(env,j){
  let x;
  try{x=await openValue(env.MIGRATION_KEY,context(env,j),j.secret)}
  catch{throw Object.assign(new Stop(T('Kayıtlı izin açılamadı.','The stored permission could not be opened.')),{login:true})}
  if(x.uid!==j.actor||!allowed(env,x.email)||scopeOf(x)!==j.space)throw Object.assign(new Stop(T('Kayıtlı izin bu hesapla eşleşmiyor.','The stored permission does not match this account.')),{login:true});
  return x;
}
// "from" is another permission of the same person whose access opens this channel, see "On behalf of a member" below. What is
// created then says so and ends together with it. A permission the person gives later takes its place.
async function addGrant(env,s,{source,label,priv,allowCreate=false},from=null){
  check(vaultReady(env),T('İzinler için ayrı bir MIGRATION_KEY secret ekle.','Permissions need a separate MIGRATION_KEY secret.'));
  const db=env.DB,space=scopeOf(s),t=now();
  const active=await db.prepare("SELECT id,terms FROM mc_jobs WHERE space=? AND actor=? AND source=? AND priv=? AND secret IS NOT NULL AND expiry>? AND flag IS NOT 'lent' ORDER BY terms DESC,expiry DESC LIMIT 1").bind(space,s.uid,source,priv,t).first();
  // Approving again never slides an existing deadline. Only a permission under older terms is replaced.
  if(active?.terms>=currentTerms)return {id:active.id};
  const j={id:rand(),space,actor:s.uid,source,label,priv,expiry:from?from.expiry:t+WEEK};
  j.cutoff=j.expiry+'.000000';
  const secret=await lockValue(env.MIGRATION_KEY,context(env,j),{uid:s.uid,click:s.click,email:s.email,team:s.team,workspace:s.workspace,
    st:s.rot?null:s.st,rot:s.rot,ct:s.ct,canFiles:s.canFiles,groups:s.groups,allowCreate,allowArchive:true});
  await db.batch([
    db.prepare("INSERT INTO mc_jobs(id,space,actor,source,label,priv,secret,expiry,cutoff,stage,marker,flag,until,updated,terms) VALUES(?,?,?,?,?,?,?,?,?,'scan',?,?,0,?,?)")
      .bind(j.id,space,s.uid,source,label,priv,secret,j.expiry,j.cutoff,from?from.id:'',from?'lent':'',t,currentTerms),
    db.prepare("UPDATE mc_jobs SET secret=NULL,stage='closed',flag='replaced',updated=? WHERE space=? AND actor=? AND source=? AND id!=? AND secret IS NOT NULL").bind(t,space,s.uid,source,j.id),
    ...(s.rot?[db.prepare('INSERT INTO mc_slack_links(job,ref) VALUES(?,?)').bind(j.id,s.rot)]:[])
  ]);
  return {id:j.id,created:true};
}
async function dropGrant(db,s,id){
  check(recordID(id),T('Geçersiz izin.','Not a valid permission.'));
  const row=await db.prepare('SELECT label,source FROM mc_jobs WHERE id=? AND space=? AND actor=? AND secret IS NOT NULL').bind(id,scopeOf(s),s.uid).first();
  await db.batch([
    db.prepare("UPDATE mc_jobs SET secret=NULL,stage='closed',flag='withdrawn',lease=NULL,updated=? WHERE space=? AND actor=? AND id=?").bind(now(),scopeOf(s),s.uid,id),
    endLent(db,'space=? AND actor=? AND marker=?',scopeOf(s),s.uid,id)
  ]);
  return row;
}
// Ends what the owner opened with a member's access, and nothing a person has given.
const endLent=(db,where,...a)=>db.prepare("UPDATE mc_jobs SET secret=NULL,stage='closed',flag='ended',lease=NULL,updated=? WHERE flag='lent' AND secret IS NOT NULL AND "+where).bind(now(),...a);

// --- DM author permission -------------------------------------------------
const dmContext=(env,g)=>JSON.stringify(['dm-author-v1',env.APP_ORIGIN,g.space,g.actor,g.login,g.expires]);
async function grantDM(env,s){
  check(vaultReady(env),T('DM izinleri için MIGRATION_KEY gerekli.','DM permissions need MIGRATION_KEY.'));
  check(s.login&&s.ct&&s.exp>now()&&allowed(env,s.email)&&s.team===spaces(env).team&&s.workspace===spaces(env).workspace,T('İzin vermek için iki hesabını yeniden bağla.','Connect both accounts again to give permission.'));
  const db=env.DB,g={space:scopeOf(s),actor:s.uid,login:'dm-'+rand(),expires:now()+WEEK};
  const me=(await cuCall(s.ct,'v2/user',T('DM yazar hesabı','DM author account'))).user;
  check(String(me?.id)===s.click&&mail(me?.email)===s.email,T('ClickUp yazar hesabı doğrulanamadı.','The ClickUp account of the author could not be verified.'));
  const secret=await lockValue(env.MIGRATION_KEY,dmContext(env,g),{ct:s.ct,click:s.click,email:s.email,uid:s.uid});
  await db.prepare('DELETE FROM mc_dm_grants WHERE expires<=?').bind(now()).run();
  // Retry or reconnect must not slide a previously granted deadline.
  const put=await db.prepare('INSERT OR IGNORE INTO mc_dm_grants(space,actor,login,expires,secret) VALUES(?,?,?,?,?)').bind(g.space,g.actor,g.login,g.expires,secret).run();
  if(put.meta.changes)await audit(db,g.space,s.uid,T('DM yazar izni verildi · koşul '+consentVersion,'DM permission given · terms '+consentVersion));
}
async function revokeDM(db,s){
  const out=await db.prepare('DELETE FROM mc_dm_grants WHERE space=? AND actor=?').bind(scopeOf(s),s.uid).run();
  if(out.meta.changes)await audit(db,scopeOf(s),s.uid,T('DM yazar izni kaldırıldı','DM permission withdrawn'));
}
async function activeDMs(db,space,ids){
  const rows=await db.prepare('SELECT actor FROM mc_dm_grants WHERE space=? AND expires>? AND actor IN (SELECT value FROM json_each(?))').bind(space,now(),JSON.stringify(ids)).all();
  return new Set(rows.results.map(r=>r.actor));
}
// Opens another author's ClickUp access for their own messages. Their Slack access is never stored here.
async function dmWriter(env,space,account){
  const g=await env.DB.prepare('SELECT * FROM mc_dm_grants WHERE space=? AND actor=? AND expires>?').bind(space,account.uid,now()).first();
  if(!g)return null;
  let x;
  try{x=await openValue(env.MIGRATION_KEY,dmContext(env,g),g.secret)}catch{return null}
  if(x.uid!==account.uid||x.click!==account.click||x.email!==account.email||!x.ct)return null;
  return {uid:x.uid,ct:x.ct,click:x.click,email:x.email,grant:g.login,
    live:()=>({sql:'EXISTS(SELECT 1 FROM mc_dm_grants WHERE space=? AND actor=? AND login=? AND expires>?)',args:[g.space,g.actor,g.login,now()]})};
}
// --- On behalf of the authors ----------------------------------------------
// The migration owner may allow channels on behalf of everyone who is connected: all channels, or a single one through its
// options. What these people wrote still goes out from their own ClickUp account, with the access of another permission of
// theirs that is valid. No permission gets longer by this, and everybody can take it back, for one channel or for all.
// In these conditions m is a row of mc_moves and a one of mc_authors.
const onBehalf="COALESCE(json_extract(m.opts,'$.behalf'),(SELECT CAST(v AS INTEGER) FROM mc_meta WHERE k='behalf'),0)=1";
// Whoever withdrew a channel last has the last word on it, no matter who had allowed it.
const refusal=(m,a)=>`(EXISTS(SELECT 1 FROM mc_meta WHERE k='apart-'||${a}.actor) OR COALESCE((SELECT r.flag FROM mc_jobs r WHERE r.space=${m}.space AND r.source=${m}.source AND r.actor=${a}.actor ORDER BY r.updated DESC,r.rowid DESC LIMIT 1),'')='withdrawn')`;
const refused=refusal('m','a');
const connected="(EXISTS(SELECT 1 FROM mc_dm_grants d WHERE d.space=m.space AND d.actor=a.actor AND d.expires>?) OR EXISTS(SELECT 1 FROM mc_jobs c WHERE c.space=m.space AND c.actor=a.actor AND c.terms>=2 AND c.secret IS NOT NULL AND c.expiry>?))";
const mayAnswer=`(${onBehalf} AND NOT ${refused})`;
const behalfOn=async db=>(await db.prepare("SELECT v FROM mc_meta WHERE k='behalf'").first())?.v==='1';
const setBehalf=(db,space,on)=>db.batch(on?[
  db.prepare("INSERT OR REPLACE INTO mc_meta(k,v) VALUES('behalf','1')"),
  db.prepare("UPDATE mc_moves SET next=0 WHERE space=? AND kind='channel' AND run=1 AND code IN ('perm','reader')").bind(space)
]:[
  // Switched off, it is off everywhere. A channel that was left out of it stays left out.
  db.prepare("DELETE FROM mc_meta WHERE k='behalf'"),
  db.prepare("UPDATE mc_moves SET opts=json_remove(opts,'$.behalf') WHERE space=? AND kind='channel' AND json_extract(opts,'$.behalf')=1").bind(space),
  endLent(db,'space=?',space)
]);
// Somebody refuses a permission on their behalf, before or after it was given. One channel is kept as a withdrawn one of theirs.
async function decline(db,s,{source,all}){
  const space=scopeOf(s),t=now();
  if(typeof all==='boolean'){
    await db.batch([db.prepare(all?"INSERT OR REPLACE INTO mc_meta(k,v) VALUES(?,'1')":'DELETE FROM mc_meta WHERE k=?').bind('apart-'+s.uid),...(all?[endLent(db,'space=? AND actor=?',space,s.uid)]:[])]);
    return all?T('Adına kanal izni verilmesini bütünüyle reddetti','Refused all permissions on their behalf'):T('Adına kanal izni verilmesini yeniden kabul etti','Accepts permissions on their behalf again');
  }
  const mv=typeof source==='string'?await db.prepare(`SELECT m.label,m.priv FROM mc_moves m,(SELECT ? actor) a WHERE m.space=? AND m.kind='channel' AND m.source=? AND (EXISTS(SELECT 1 FROM mc_authors w WHERE w.move=m.id AND w.actor=a.actor)
    OR EXISTS(SELECT 1 FROM mc_jobs j WHERE j.space=m.space AND j.source=m.source AND j.actor=a.actor) OR EXISTS(SELECT 1 FROM mc_index i,json_each(i.items) e WHERE i.space=m.space AND i.actor=a.actor AND json_extract(e.value,'$.id')=m.source))`).bind(s.uid,space,source).first():null;
  check(mv,T('Kanal bulunamadı.','The channel was not found.'));
  await db.batch([endLent(db,'space=? AND actor=? AND source=?',space,s.uid,source),
    db.prepare("INSERT INTO mc_jobs(id,space,actor,source,label,priv,expiry,stage,marker,flag,until,updated,terms) VALUES(?,?,?,?,?,?,?,'closed','','withdrawn',0,?,?)").bind(rand(),space,s.uid,source,mv.label,mv.priv,t,t,currentTerms)]);
  return J`${mv.label} · ${T('Adına izin verilmesini reddetti','Refused a permission on their behalf')}`;
}
// The ClickUp access of somebody who is connected, whichever valid permission of theirs it came with.
async function anyAccess(env,space,account){
  const dm=await dmWriter(env,space,account);
  if(dm)return dm;
  const rows=(await env.DB.prepare('SELECT * FROM mc_jobs WHERE space=? AND actor=? AND terms>=2 AND secret IS NOT NULL AND expiry>? ORDER BY expiry DESC LIMIT 4').bind(space,account.uid,now()).all()).results;
  for(const j of rows){
    let x;
    try{x=await openGrant(env,j)}catch{continue}
    if(x.click===account.click&&x.email===account.email)return {uid:x.uid,ct:x.ct,click:x.click,email:x.email,grant:j.id,
      live:()=>({sql:'EXISTS(SELECT 1 FROM mc_jobs WHERE id=? AND secret IS NOT NULL AND expiry>?)',args:[j.id,now()]})};
  }
  return null;
}
async function answeredFor(env,move,space,account){
  const asked=`EXISTS(SELECT 1 FROM mc_authors a JOIN mc_moves m ON m.id=a.move WHERE a.move=? AND a.actor=? AND ${mayAnswer})`,args=[move,account.uid];
  if(!await env.DB.prepare('SELECT 1 AS ok WHERE '+asked).bind(...args).first())return null;
  const w=await anyAccess(env,space,account);
  // Asked again with every message, so taking it back counts from the next one on.
  return w&&{...w,answered:true,live:()=>{const l=w.live();return {sql:l.sql+' AND '+asked,args:[...l.args,...args]}}};
}
// --- On behalf of a member ---------------------------------------------------
// A private channel can only be read with the Slack access of somebody who is in it, and that access is stored with a channel
// permission or for moving direct messages, not by connecting. The owner may ask for a channel nobody has allowed. While
// channels are allowed on behalf of connected members, it is then opened with the access of one of them. Whoever shared the
// names of their private channels, or wrote in the channel, is known to be in it. Slack has the last word on that.
const usable="b.terms>=2 AND b.flag IS NOT 'lent' AND b.secret IS NOT NULL AND b.expiry>?";
async function lenders(db,mv){
  const rows=(await db.prepare(`SELECT b.* FROM mc_moves m JOIN (SELECT i.actor FROM mc_index i,json_each(i.items) e WHERE i.space=? AND i.seen>? AND json_extract(e.value,'$.id')=?
    UNION SELECT w.actor FROM mc_authors w WHERE w.move=? AND w.why='') a JOIN mc_jobs b ON b.space=m.space AND b.actor=a.actor
  WHERE m.id=? AND ${usable} AND ${mayAnswer} ORDER BY b.expiry DESC`).bind(mv.space,now()-WEEK,mv.source,mv.id,mv.id,now()).all()).results;
  return rows.filter((r,i)=>rows.findIndex(o=>o.actor===r.actor)===i).slice(0,12);   // each person once, with the permission that lasts longest
}
// The channels of the shared lists that could be opened this way.
const openable=async(db,space)=>new Set((await db.prepare(`WITH k AS (SELECT i.space,i.actor,json_extract(e.value,'$.id') source FROM mc_index i,json_each(i.items) e WHERE i.space=? AND i.seen>?)
  SELECT DISTINCT k.source FROM k WHERE EXISTS(SELECT 1 FROM mc_jobs b WHERE b.space=k.space AND b.actor=k.actor AND ${usable}) AND NOT ${refusal('k','k')}`).bind(space,now()-WEEK,now()).all()).results.map(r=>r.source));

// Read-only check for the person who gave the permission. Does not touch the deadline.
async function verifyOwnGrant(env,s,id,readable){
  const db=env.DB,space=scopeOf(s);
  let account,expires,live;
  if(id===undefined){
    const g=await db.prepare('SELECT * FROM mc_dm_grants WHERE space=? AND actor=? AND expires>?').bind(space,s.uid,now()).first();
    check(g,T('Aktif DM izni bulunamadı.','There is no active DM permission.'));
    account=await openValue(env.MIGRATION_KEY,dmContext(env,g),g.secret);expires=g.expires;
    live=()=>db.prepare('SELECT 1 FROM mc_dm_grants WHERE space=? AND actor=? AND login=? AND expires>?').bind(space,s.uid,g.login,now()).first();
  }else{
    check(recordID(id),T('Geçersiz izin.','Not a valid permission.'));
    const lookup=()=>db.prepare('SELECT * FROM mc_jobs WHERE id=? AND space=? AND actor=? AND expiry>? AND secret IS NOT NULL').bind(id,space,s.uid,now()).first();
    const j=await lookup();
    check(j,T('Aktif kanal izni bulunamadı.','There is no active channel permission.'));
    account=await openGrant(env,j);expires=j.expiry;live=lookup;
    if(account.rot)await hydrateSlack(env,account,id);
    if(j.source!==dmSource)await readable(account,j.source,!!j.priv);
  }
  check(account.uid===s.uid&&account.email===s.email&&account.click===s.click,T('İzin farklı bir hesaba ait.','The permission belongs to another account.'));
  const me=(await cuCall(account.ct,'v2/user',T('izin kontrolü','permission check'))).user;
  check(String(me?.id)===s.click&&mail(me?.email)===s.email,T('ClickUp hesabı doğrulanamadı.','The ClickUp account could not be verified.'));
  check(await live(),T('Kontrol sırasında izin kapandı.','The permission ended during the check.'));
  return {ok:true,expires};
}

// ── sources ───────────────────────────────────────────────────────────────
// Slack conversations a person may pick, and the ClickUp conversation each of them goes to.
// Isolation rule: nobody can end up in the ClickUp conversation who was not in the Slack one.

// --- Signed choices: a browser can only send back what Slack listed for this very session ---
const signKey=s=>crypto.subtle.importKey('raw',enc.encode(s.session),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
const proofData=(s,entry)=>enc.encode(JSON.stringify(['entry-3',s.team,s.uid,s.click,s.workspace,entry]));
async function signEntries(s,entries){
  const key=await signKey(s);
  return Promise.all(entries.map(async entry=>{
    const sig=await crypto.subtle.sign('HMAC',key,proofData(s,entry));
    return {entry,proof:[...new Uint8Array(sig)].map(v=>v.toString(16).padStart(2,'0')).join('')};
  }));
}
async function verifiedEntry(s,source){
  const {entry,proof}=source||{};
  check(entry&&typeof proof==='string'&&/^[a-f0-9]{64}$/.test(proof)&&
    await crypto.subtle.verify('HMAC',await signKey(s),Uint8Array.from(proof.match(/../g),v=>parseInt(v,16)),proofData(s,entry)),
    T('Seçim doğrulanamadı. Sayfayı yenile.','The choice could not be verified. Reload the page.'));
  return entry;
}

// --- Channels -------------------------------------------------------------
const chatRoot=s=>'v3/workspaces/'+s.workspace+'/chat/channels';
const sameName=(a,b)=>normalize(a)===normalize(b);
const normalize=n=>String(n||'').normalize('NFC').trim().replace(/^#/,'').toLowerCase();
// Names people take for the same channel although they are spelled differently, such as "Satış Ekibi" and "#satis-ekibi".
const plainName=n=>normalize(n).replaceAll('ı','i').normalize('NFD').replace(/[^\p{L}\p{N}]/gu,'');
const isChannel=c=>!!c&&c.type==='CHANNEL'&&clickID(c.id)&&['PUBLIC','PRIVATE'].includes(c.visibility)&&!c.archived&&!c.is_archived;
const memberID=m=>String(m?.user_id??m?.user?.id??m?.id??m);
// Every channel this person can see in ClickUp.
const chatChannels=s=>clickPages(s.ct,chatRoot(s),'channels','&channel_types=CHANNEL');
async function listChannels(s){
  const list=await slackPages(s.st,'conversations.list',{types:'public_channel,private_channel',exclude_archived:'false'},'channels');
  const entries=list.filter(c=>/^[CG][A-Z0-9]+$/.test(c.id)&&c.name&&!c.is_mpim&&!c.is_im&&typeof c.is_private==='boolean'&&(!c.is_private||c.is_member))
    .map(c=>({id:c.id,label:'#'+cleanName(c.name),channel:true,private:c.is_private,archived:!!c.is_archived,shared:!!(c.is_ext_shared||c.is_pending_ext_shared)}));
  return entries.sort(byLabel);
}
// Current Slack state of a channel, read with the given person's access.
async function slackChannel(token,id){
  const c=(await stCall(token,'conversations.info',{channel:id})).channel;
  if(c?.id!==id||c.is_im||c.is_mpim||typeof c.is_private!=='boolean'||c.is_private&&c.is_member!==true)
    throw Object.assign(new Stop(T('Slack kanalına erişim yok.','No access to the Slack channel.')),{rejected:true,code:'not_in_channel'});
  return {name:cleanName(c.name),priv:c.is_private,archived:!!c.is_archived};
}
async function privateIndex(s){
  const channels=await slackPages(s.st,'users.conversations',{user:s.uid,types:'private_channel',exclude_archived:'false'},'channels');
  const map=new Map();
  for(const c of channels)if(/^[CG][A-Z0-9]+$/.test(c.id)&&c.name&&c.is_private===true&&c.is_member!==false&&!c.is_im&&!c.is_mpim)
    map.set(c.id,{id:c.id,label:'#'+cleanName(c.name),archived:!!c.is_archived});
  return [...map.values()];
}

// --- Direct and group messages --------------------------------------------
const groupBatch=10;
async function groupMembers(token,id,uid){
  const ids=await slackPages(token,'conversations.members',{channel:id},'members');
  // A partial roster must never authorise a preview or a transfer.
  check(ids.every(slackUID)&&new Set(ids).size===ids.length,T('Grup üyeleri doğrulanamadı. Listeyi yenile.','The group members could not be verified. Reload the list.'));
  return ids.length>=2&&ids.includes(uid)?ids.sort():null;
}
async function listDMs(env,s,batch){
  const access=groupAccess(s,env),entries=[],dir=await directory(env,s);
  let groups=[],warning='';
  if(batch){
    check(access.read,access.note);
    const page=await verifiedEntry(s,batch);
    check(Array.isArray(page.groupPage)&&page.groupPage.length<=groupBatch,T('Geçersiz grup sayfası.','Not a valid group page.'));
    groups=page.groupPage;
  }else{
    const read=async types=>{
      for(const c of await slackPages(s.st,'users.conversations',{types,user:s.uid,exclude_archived:'false'},'channels')){
        if(c.is_member===false)continue;
        if(c.is_im&&!c.is_mpim&&/^D[A-Z0-9]+$/.test(c.id)&&slackUID(c.user)){
          if(dir.bots.has(c.user))continue;
          const self=c.user===s.uid;
          entries.push({id:c.id,self,group:false,label:self?'':dir.names[c.user]||c.user,people:{[s.uid]:dir.names[s.uid]||s.uid,[c.user]:dir.names[c.user]||c.user}});
        }else if(c.is_mpim&&!c.is_im&&/^[GC][A-Z0-9]+$/.test(c.id))groups.push(c.id);
      }
    };
    try{await read(access.read?'im,mpim':'im')}
    catch(e){
      if(!access.read||e.code!=='missing_scope')throw e;
      entries.length=0;groups=[];access.read=access.history=false;
      access.note=T('Grup DM’leri alınamadı. mpim:read iznini kontrol edip yeniden bağlan.','Group DMs could not be read. Check the mpim:read scope and connect again.');
      await read('im');
    }
    groups=[...new Set(groups)];
  }
  // Signed pages bind later roster lookups to the original Slack result.
  const pages=[];
  for(let i=groupBatch;i<groups.length;i+=groupBatch)pages.push({groupPage:groups.slice(i,i+groupBatch)});
  const ids=groups.slice(0,groupBatch);
  let wait=0;
  for(let i=0;i<ids.length&&!wait;i+=3)await Promise.all(ids.slice(i,i+3).map(async id=>{
    try{
      const members=await groupMembers(s.st,id,s.uid);
      if(members)entries.push({id,self:false,group:true,label:members.filter(u=>u!==s.uid).map(u=>dir.names[u]||u).sort((a,b)=>a.localeCompare(b,'tr')).join(', '),
        people:Object.fromEntries(members.map(u=>[u,dir.names[u]||u]))});
    }catch(e){
      if(e.wait)wait=Math.max(wait,e.wait);
      else warning=T('Üyeliği doğrulanamayan bazı gruplar gösterilmedi. Listeyi yenileyebilirsin.','Some groups are not shown because their members could not be verified. You can reload the list.');
    }
  }));
  if(wait){const left=ids.filter(id=>!entries.some(e=>e.id===id));if(left.length)pages.unshift({groupPage:left})}
  const twins=new Map();
  for(const e of entries)twins.set(e.label,(twins.get(e.label)||0)+1);
  for(const e of entries)if(!e.self&&twins.get(e.label)>1)e.label+=' · '+e.id.slice(-4);
  entries.sort((a,b)=>Number(b.self)-Number(a.self)||Number(a.group)-Number(b.group)||byLabel(a,b));
  const granted=await activeDMs(env.DB,scopeOf(s),entries.flatMap(e=>Object.keys(e.people)));
  const signed=await signEntries(s,entries);
  const sources=signed.map(x=>({...x,...standing(x.entry,s,dir,granted)}));
  return {sources,batches:await signEntries(s,pages),wait,access,warning};
}
// What the other side of a conversation looks like right now, for the list only.
function standing(e,s,dir,granted){
  if(e.self)return {status:'self'};
  const others=Object.keys(e.people).filter(u=>u!==s.uid),why=others.map(u=>whyArchive(dir,u));
  const here=others.filter((u,i)=>!why[i]),stuck=others.filter((u,i)=>why[i]==='noclick');
  if(stuck.length)return {status:'noclick',who:stuck.map(u=>e.people[u])};
  if(!here.length)return {status:'vault'};
  const waiting=here.filter(u=>!granted.has(u));
  return waiting.length?{status:'wait',who:waiting.map(u=>e.people[u])}:{status:'ready'};
}

// Resolves the people of a private conversation. Those who left or belong to another company are
// not invited anywhere; their messages stay with the remaining participants.
function placePrivate(s,entry,dir){
  const uids=Object.keys(entry.people).sort(),me=dir.people.get(s.uid);
  check(uids.includes(s.uid)&&me?.click===s.click&&me.email===s.email,T('Oturum hesabı değişti. Yeniden bağlan.','The account of this session has changed. Connect again.'));
  const self={slack:s.uid,dm:entry.id,click:s.click,workspace:s.workspace,team:s.team};
  if(entry.self)return {mode:'self',ids:[s.click],owner:self,recipients:[s.email]};
  const why=uids.map(u=>whyArchive(dir,u)),here=uids.filter((u,i)=>!why[i]),stuck=uids.filter((u,i)=>why[i]==='noclick');
  if(stuck.length)throw Object.assign(new Stop(T(stuck.map(u=>entry.people[u]).join(', ')+' için ClickUp hesabı yok. Hesap açılınca devam edilir.','No ClickUp account for '+stuck.map(u=>entry.people[u]).join(', ')+'. It continues once there is one.')),{hold:'noclick'});
  if(here.length<2)return {mode:'vault',ids:[s.click],owner:{vault:1,team:s.team,dm:entry.id,workspace:s.workspace,slack:s.uid,click:s.click},recipients:[s.email],
    partner:uids.filter(u=>u!==s.uid).map(u=>entry.people[u]).join(', ')};
  const ids=here.map(u=>dir.people.get(u).click).sort();
  check(new Set(ids).size===ids.length&&ids.length<=15,T('Sohbet katılımcıları ClickUp ile birebir eşleşmedi.','The people of the conversation do not match ClickUp one to one.'));
  return {mode:entry.group?'group':'dm',ids,recipients:here.map(u=>dir.people.get(u).email).sort(),
    owner:{shared:1,team:s.team,dm:entry.group?entry.id:uids,workspace:s.workspace,participants:ids}};
}
// Receipts and the target of a conversation are kept under one identity. For a channel it is fixed until someone
// starts over: that adds a round, and what was noted in earlier rounds no longer counts. A private conversation
// keeps the roster it started with.
const ownerOf=(mv,s)=>mv.roster?JSON.parse(mv.roster):{center:2,team:s.team,dm:mv.source,workspace:s.workspace};
const routeKey=owner=>hash(JSON.stringify(['route',owner]));
async function pinnedTargets(db,owners){
  const keys=await Promise.all(owners.map(routeKey));
  const known=new Map((await db.prepare('SELECT k,state FROM sent WHERE k IN (SELECT value FROM json_each(?))').bind(JSON.stringify(keys)).all()).results.map(r=>[r.k,r.state]));
  return keys.map(k=>known.get(k)?.match(/^channel:([A-Za-z0-9_-]+)$/)?.[1]||'');
}
const pinnedTarget=async(db,owner)=>(await pinnedTargets(db,[owner]))[0];
const pinTarget=async(db,owner,id)=>db.prepare('INSERT OR REPLACE INTO sent(k,state) VALUES(?,?)').bind(await routeKey(owner),'channel:'+id).run();

// Opens the private ClickUp conversation with exactly these participants, or a channel only this person can see.
// A conversation that already received messages stays the place for the rest, also after someone left.
async function openPrivate(db,s,place,entry,lang){
  const root=chatRoot(s),{mode,ids,owner}=place;
  const data=j=>j.data??j;
  let id=await pinnedTarget(db,owner),info;
  if(id)try{info=data(await cuCall(s.ct,root+'/'+id,T('önceki hedef','earlier target')))}
  catch(e){if(!e.rejected||e.status===401)throw e;id=''}   // deleted in ClickUp: the rest gets a new one
  if(!id&&mode==='vault'){
    // Channel names are unique in ClickUp, also against channels this person cannot see or that wait in the trash.
    const name='Slack DM · '+place.partner.slice(0,50)+' · '+(entry.people[s.uid]||s.email).slice(0,30),names=[name,name+' · '+entry.id.slice(-4)];
    if(owner.round)names.push(names[1]+' · '+owner.round);
    while(!info)try{info=data(await cuCall(s.ct,root,T('kişisel arşiv','personal archive'),{name:names.shift(),visibility:'PRIVATE',description:wordsOf({lang}).vault}))}
    catch(e){if(!e.rejected||e.status===401||!names.length)throw e}
  }else if(!id)info=data(await cuCall(s.ct,root+'/direct_message',T('hedef DM','target DM'),{user_ids:ids.filter(x=>x!==s.click)}));
  const types=id?['DM','SELF_DM','GROUP_DM','CHANNEL']:mode==='self'?['DM','SELF_DM']:mode==='vault'?['CHANNEL']:ids.length>2?['GROUP_DM']:['DM'];
  check(clickID(info?.id)&&types.includes(info.type)&&(!info.visibility||info.visibility==='PRIVATE'),T('Hedef özel sohbet doğrulanamadı. Gönderim durdu.','The private target could not be verified. Nothing was sent.'));
  const j=await cuCall(s.ct,root+'/'+info.id+'/members?limit=50',T('katılımcı kontrolü','member check'));
  const actual=rowsOf(j,'members').map(memberID),known=new Set([...ids,...id?owner.participants||[owner.click]:[]]);
  if(nextCursor(j)||!actual.every(x=>known.has(x))||!ids.every(x=>actual.includes(x)))
    throw Object.assign(new Stop(T('ClickUp katılımcıları Slack ile eşleşmedi. Mesaj gönderilmedi.','The people in ClickUp do not match Slack. Nothing was sent.')),{hold:'members'});
  if(!id)await pinTarget(db,owner,info.id);
  return {id:info.id,name:cleanName(info.name)};
}

// ── moves ─────────────────────────────────────────────────────────────────
// The engine. One row in mc_moves is one Slack conversation on its way to ClickUp. Work happens in
// short slices, driven by the cron trigger and, while a panel is open, by the browser as well.

// "hold" stops a run with a reason the panel understands: a code for its state and a text for the person. It is checked again by itself after "again"
// seconds, so most of them clear without anyone pressing a button. "stop" waits for a person.
const hold=(code,text,extra={})=>{throw Object.assign(new Stop(text),{hold:code,...extra})};
const names=(list,max=3)=>list.length>max?J`${list.slice(0,max).join(', ')}${T(' ve '+(list.length-max)+' kişi',' and '+plural(list.length-max,'other'))}`:list.join(', ');
const isDM=mv=>mv.kind!=='channel';
const breakerLimit=8;

async function ensureMove(db,{space,kind,source,actor='',label,priv,opts={}},goal='scan'){
  const t=now();
  await db.prepare('INSERT OR IGNORE INTO mc_moves(id,space,kind,source,actor,label,priv,goal,opts,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?)').bind(rand(),space,kind,source,actor,label,priv,goal,JSON.stringify(opts),t,t).run();
  return db.prepare('SELECT * FROM mc_moves WHERE space=? AND kind=? AND source=? AND actor=?').bind(space,kind,source,actor).first();
}
// A new permission may unblock waiting work. It is looked at right away, so the regular checks can be
// rare: hundreds of waiting conversations must not use up the quota of the ones that move.
const wake=(db,space,source)=>db.prepare("UPDATE mc_moves SET next=0 WHERE space=? AND source=? AND kind='channel' AND run=1 AND code IN ('perm','reader','archive')").bind(space,source).run();
const wakeFor=(db,space,actor)=>db.batch([
  db.prepare("UPDATE mc_moves SET next=0 WHERE space=? AND run=1 AND code='perm' AND id IN (SELECT move FROM mc_authors WHERE actor=? AND pending>0)").bind(space,actor),
  db.prepare("UPDATE mc_moves SET next=0 WHERE space=? AND kind!='channel' AND run=1 AND code='reader' AND actor=?").bind(space,actor),
  // Their access may open a channel that the owner asked for, see openReader.
  db.prepare("UPDATE mc_moves SET next=0 WHERE space=? AND kind='channel' AND run=1 AND code='reader' AND json_extract(opts,'$.open')=1").bind(space)
]);
// Someone without a ClickUp account at the time of the scan has one now, so their permission is asked for.
// Private channels wait for the next run, which also knows who is still a member.
const arrived=(db,s)=>db.prepare("UPDATE mc_authors SET why='' WHERE actor=? AND why='noclick' AND move IN (SELECT id FROM mc_moves WHERE space=? AND kind='channel' AND priv=0)").bind(s.uid,scopeOf(s)).run();
const seldom=1800;
// "Done" is only said of a history that was read within this many seconds. An older one is read once more first.
const fresh=60;

// --- Slices ---------------------------------------------------------------
const idle='lease IS NULL AND run=0';   // stopped by a person, and not started again since
const more=run=>Date.now()<run.end&&run.db.used<850&&meter.http-run.http<8000;
const say=(run,level,code,text)=>run.events.push({level,code,text,move:run.mv.id});
const label=mv=>isDM(mv)?'DM':mv.label;   // private conversations stay unnamed in the owner's log

async function runMove(env,id,ms){
  const db=env.DB.raw?env.DB:metered(env.DB),lease=rand(),t=now();
  const got=await db.prepare("UPDATE mc_moves SET lease=?,until=? WHERE id=? AND run=1 AND stage!='done' AND until<=? AND next<=?").bind(lease,t+Math.ceil(ms/1000)+180,id,t,t).run();
  if(got.meta.changes!==1)return false;
  const mv=await db.prepare('SELECT * FROM mc_moves WHERE id=? AND lease=?').bind(id,lease).first();
  if(!mv)return false;
  mv.next=0;
  const run={env:Object.create(env,{DB:{value:db}}),db,mv,lease,opts:JSON.parse(mv.opts),stats:JSON.parse(mv.stats),end:Date.now()+ms,began:Date.now(),http:meter.http,events:[],sent:0,before:mv.code};
  try{
    await openReader(run);
    if(mv.stage==='scan'||mv.stage==='threads')await scan(run);
    if(mv.stage==='send'&&(isDM(mv)||await weigh(run))){
      if(mv.goal==='send')await send(run);
      else{mv.run=0;mv.code='ready'}
    }
    mv.fails=0;
  }catch(e){settleError(run,e)}
  await close(run);
  return true;
}
function settleError(run,e){
  const {mv}=run,t=now(),flag=text=>{mv.flag=packed(text)};
  mv.flag='';
  const later=seconds=>{mv.next=t+Math.min(3600,Math.max(1,Math.ceil(seconds)))};
  if(e.hold){mv.code=e.hold;flag(e.text);if(e.stop)mv.run=0;else later(e.again||300)}
  else if(e.identity){mv.code='identity';flag(e.text);mv.run=0}
  else if(e.lost){later(1);return}
  else if(e.wait){mv.code='quota';later(e.wait)}
  else if(e.again){mv.code='retry';later(e.again)}
  // Slack closed this login in the middle of a slice. The next slice picks another reader or explains.
  else if(deadLogin.has(e.code)){mv.code='retry';later(5)}
  else if(platformLimit(e)){later(5);return}
  else{
    const known=e instanceof Stop,what=known?e.text:T('Beklenmeyen hata','Unexpected error'),more=e.detail||(known?'':String(e?.message));
    mv.fails++;mv.code=e.rejected?'error':'retry';
    later(e.rejected?600:[15,30,60,120,300,600][Math.min(5,mv.fails-1)]);
    flag(what);
    say(run,known&&!e.rejected?'warn':'error',mv.code,J`${label(mv)} · ${what}${more&&' · '+more.slice(0,200)}`);
    return;
  }
  // The same obstacle is written down once, not at every check.
  if(mv.code!==run.before&&!['quota','retry'].includes(mv.code))say(run,['perm','reader','decide'].includes(mv.code)?'info':'warn',mv.code,J`${label(mv)} · ${isDM(mv)&&['perm','noclick'].includes(mv.code)?T('Karşı taraf bekleniyor','Waiting for the other side'):e.text}`);
}
// Counters for the panel, kept on the row so that nobody has to scan the message list to draw a bar.
async function count(db,id){
  const rows=(await db.prepare("SELECT state,CASE WHEN instr(note,'|')>0 THEN substr(note,1,instr(note,'|')-1) ELSE note END code,COUNT(*) n,MIN(ts) first,MAX(ts) last FROM mc_items WHERE move=? GROUP BY 1,2").bind(id).all()).results;
  const sum={total:0,left:0,ok:0,skip:0,fix:0,look:0,why:{},first:0,last:0};
  for(const r of rows){
    sum.total+=r.n;
    // Slack's own notices, about somebody joining or about the archive, say nothing about when people wrote.
    if(r.state!=='skip'||r.code!=='system'){sum.first=Math.min(sum.first||Infinity,Math.floor(r.first));sum.last=Math.max(sum.last,Math.floor(r.last))}
    if(r.state==='new')sum.left+=r.n;
    else{sum[r.state]+=r.n;if(r.state==='ok'&&r.code)sum.look+=r.n;if(r.code)sum.why[r.state+':'+r.code]=(sum.why[r.state+':'+r.code]||0)+r.n}
  }
  return sum;
}
// What a slice found out about the two sides stays until the next one looks again.
const lasting=({read=0,begun,held,archived,there,part})=>({read,begun,held,archived,there,part});
async function tally(db,mv){
  const old=JSON.parse(mv.stats),sum={...await count(db,mv.id),...lasting(old),rate:old.rate||0,streak:0};
  await db.prepare('UPDATE mc_moves SET stats=? WHERE id=?').bind(JSON.stringify(sum),mv.id).run();
}
async function close(run){
  const {db,mv,stats}=run,t=now(),sum={...await count(db,mv.id),...lasting(stats)},sending=mv.stage==='send';
  const minutes=(Date.now()-run.began)/60000;
  sum.rate=run.sent?Math.round(((stats.rate||run.sent/Math.max(minutes,.05))*2+run.sent/Math.max(minutes,.05))/3):stats.rate||0;
  sum.streak=run.streak||0;
  sum.read=run.read||sum.read;
  if(sending&&!sum.left&&!mv.code){
    // The list of messages is as old as its scan, and people go on writing while it waits or moves.
    if(t-sum.read>fresh){mv.stage='scan';mv.marker=''}
    else{mv.stage='done';mv.run=0;mv.finished=t}
  }
  if(mv.stage==='done'){
    mv.code='';
    say(run,'info','done',J`${label(mv)} · ${T('Bitti · '+sum.ok+' mesaj taşındı','Done · '+plural(sum.ok,'message')+' moved')}${sum.fix?T(' · '+sum.fix+' kontrol bekliyor',' · '+sum.fix+' to check'):''}`);
  }
  // Once a transfer that somebody started is complete, "get new messages" moves them without another start.
  const put=await db.prepare("UPDATE mc_moves SET label=?,priv=?,target=?,target_name=?,roster=?,stage=?,marker=?,run=?,code=?,flag=?,stats=?,fails=?,next=?,finished=?,updated=?,goal=CASE WHEN ?='done' AND started IS NOT NULL THEN 'send' ELSE goal END,lease=NULL,until=0 WHERE id=? AND lease=?")
    .bind(mv.label,mv.priv,mv.target,mv.target_name,mv.roster,mv.stage,mv.marker,mv.run,mv.code,mv.code?mv.flag:'',JSON.stringify(sum),mv.fails,mv.next,mv.finished,t,mv.stage,mv.id,run.lease).run();
  // Somebody paused or cancelled it meanwhile. That stands. What this run had delivered by then is counted, and where it went is
  // kept, so that it can go on there later. A member's access it had just opened for a cancelled channel ends with the channel.
  if(!put.meta.changes)await db.batch([db.prepare('UPDATE mc_moves SET stats=?,target_name=CASE WHEN target IS NULL THEN ? ELSE target_name END,target=COALESCE(target,?),roster=COALESCE(roster,?) WHERE id=? AND '+idle).bind(JSON.stringify(sum),mv.target_name,mv.target,mv.roster,mv.id),
    endLent(db,"space=? AND source=? AND EXISTS(SELECT 1 FROM mc_moves WHERE id=? AND stage='out')",mv.space,mv.source,mv.id)]);
  // Authors are asked for their permission from here on: the list is complete, and it is known what ClickUp has.
  else if(sending&&!run.weighing||mv.stage==='done')await countAuthors(run);
  if(run.sent)await db.prepare('INSERT INTO mc_hours(space,hour,sent) VALUES(?,?,?) ON CONFLICT(space,hour) DO UPDATE SET sent=sent+excluded.sent').bind(mv.space,Math.floor(t/3600),run.sent).run();
  await record(db,mv.space,run.events);
}
async function countAuthors(run){
  const {db,mv}=run;
  await db.batch([
    db.prepare("UPDATE mc_authors SET pending=0 WHERE move=? AND pending!=0 AND actor NOT IN (SELECT DISTINCT actor FROM mc_items WHERE move=? AND state='new')").bind(mv.id,mv.id),
    db.prepare("INSERT INTO mc_authors(move,actor,label,pending,last) SELECT move,actor,actor,COUNT(*),MAX(ts) FROM mc_items WHERE move=? AND state='new' GROUP BY actor ON CONFLICT(move,actor) DO UPDATE SET pending=excluded.pending,last=excluded.last").bind(mv.id)
  ]);
}

// --- Reading side ---------------------------------------------------------
// Any permission under the current terms can read the channel. If one stops working, the next one takes over.
// One from 2.x ends at its approval. It still lets its author's own messages go, but read with it, a channel would look
// complete without everything that was written later.
async function openReader(run){
  const {env,db,mv}=run,private_=isDM(mv),lang=messageLanguage(env);
  const rows=(await db.prepare('SELECT * FROM mc_jobs WHERE space=? AND source=? AND secret IS NOT NULL AND expiry>?'+(private_?' AND actor=?':'')+' ORDER BY terms DESC,expiry DESC')
    .bind(mv.space,private_?dmSource:mv.source,now(),...(private_?[mv.actor]:[])).all()).results;
  const boss=ownerEmail(env),grants=[];
  for(const row of rows)try{grants.push({row,x:await openGrant(env,row)})}catch{}
  grants.sort((a,b)=>Number(b.x.email===boss)-Number(a.x.email===boss)||b.row.expiry-a.row.expiry);
  run.grants=grants;
  const readers=grants.filter(g=>g.row.terms>=2);
  let trouble='';
  const read=async g=>{
    try{
      if(g.x.rot)await hydrateSlack(env,g.x,g.row.id);
      await sameClickUp(g.x);
      const dir=run.dir=await directory(env,g.x);
      if(!private_){
        const c=await slackChannel(g.x.st,mv.source);
        if(Number(c.priv)!==g.row.priv){trouble=T('Kanalın gizliliği değişti. Yeni izin gerekli.','The channel’s visibility has changed. A new permission is needed.');return false}
        mv.label='#'+c.name;mv.priv=Number(c.priv);run.stats.archived=c.archived;
        run.members=c.priv?new Set(await channelRoster(g.x.st,mv.source)):null;
        run.owner=ownerOf(mv,g.x);
        run.source={people:dir.names,bots:dir.bots,lang};
      }else{
        const entry=await privateEntry(g.x,mv,dir),place=placePrivate(g.x,entry,dir);
        // Receipts belong to the first roster. Someone leaving later must not start the history again.
        if(mv.roster&&!entry.self)place.owner=JSON.parse(mv.roster);else mv.roster=JSON.stringify(place.owner);
        run.entry=entry;run.place=place;run.owner=place.owner;
        run.source={people:dir.names,bots:dir.bots,lang,self:entry.self,origin:place.mode==='vault'&&entry.group||entry.group&&place.ids.length===2?entry.label:''};
      }
      run.s={...g.x,grant:g.row.id};
      return true;
    }catch(e){
      if(!(e instanceof Stop)||e.wait||e.hold||e.transient||e.again)throw e;
      trouble=e.text;
      say(run,'warn','login',J`${label(mv)} · ${T('Okuma izni kullanılamadı','A reading permission could not be used')} · ${e.detail||e.code||e.text}`);
      return false;
    }
  };
  for(const g of readers)if(await read(g))return;
  // The owner asked for this channel on behalf of its members. The access of one who is connected opens it.
  if(run.opts?.open&&!private_)for(const from of await lenders(db,mv)){
    const g=await borrow(run,from);
    if(!g||!await read(g))continue;
    grants.push(g);
    say(run,'audit','behalf',J`${mv.label} · ${T('Geçiş sorumlusunun izniyle bir üyesinin Slack erişimiyle okunuyor','Read with the Slack access of a member, allowed by the migration owner')} · ${run.dir.names[g.x.uid]||g.x.email}`);
    return;
  }
  // Whoever reads next begins with a new scan. It goes from the newest message back, and more may have come in by then.
  mv.stage='scan';mv.marker='';
  hold('reader',private_?T('DM aktarım iznin bitti veya kaldırıldı. Yeniden başlat.','Your permission to move direct messages expired or was withdrawn. Start again.'):readers.length?J`${T('Kanalı okuyabilen izin kalmadı.','No permission is left that can read the channel.')} ${trouble}`
    :run.opts?.open&&!private_?T('Üyelerinden birinin izni bekleniyor. İstek, onların “Genel bakış” sekmesinde.','Waiting for the permission of one of its members, who find the request under “Overview”.')
    :grants.length?T('Bu kanalın izni eski koşullarla verilmiş, onaydan sonra yazılanları kapsamıyor. Bir üye iznini yenileyince sürer.','This channel was allowed under earlier terms, which do not cover what was written after the approval. It continues once a member renews the permission.')
    :T('Bu kanal için geçerli izin yok. Bir üyesi izin vermeli.','There is no valid permission for this channel. A member has to allow it.'),{again:seldom});
}
// Nothing is kept of somebody who is not in the channel any more or whose access has ended.
async function borrow({env,db,mv},from){
  try{
    const x=await openGrant(env,from);
    if(x.rot)await hydrateSlack(env,x,from.id);
    const c=await slackChannel(x.st,mv.source);
    if(!x.canFiles||Number(c.priv)!==mv.priv)return null;
    const {id}=await addGrant(env,x,{source:mv.source,label:'#'+c.name,priv:mv.priv,allowCreate:true},from),row=await db.prepare('SELECT * FROM mc_jobs WHERE id=?').bind(id).first();
    return {row,x:await openGrant(env,row)};
  }catch(e){
    if(!(e instanceof Stop)||e.wait||e.transient||e.again)throw e;
    return null;
  }
}
const identities=new Map();
async function sameClickUp(x){
  if(identities.get(x.ct)>now())return;
  const me=(await cuCall(x.ct,'v2/user',T('hesap doğrulama','account check'))).user;
  if(String(me?.id)!==x.click||mail(me?.email)!==x.email)throw Object.assign(new Stop(T('ClickUp hesabı izin verenle eşleşmiyor.','The ClickUp account does not match the person who gave the permission.')),{rejected:true});
  if(identities.size>400)identities.clear();
  identities.set(x.ct,now()+120);
}
async function channelRoster(token,id){
  const out=[];let cursor='';
  do{
    const j=await stCall(token,'conversations.members',{channel:id,limit:200,...(cursor?{cursor}:{})});
    check(Array.isArray(j.members),T('Slack kanal üyeleri okunamadı.','The members of the Slack channel could not be read.'));
    out.push(...j.members);cursor=j.response_metadata?.next_cursor||'';
  }while(cursor);
  return out;
}
async function privateEntry(x,mv,dir){
  const c=(await stCall(x.st,'conversations.info',{channel:mv.source})).channel,name=u=>dir.names[u]||u;
  check(c?.id===mv.source&&(c.is_im||c.is_mpim),T('Slack sohbetine erişilemedi.','The Slack conversation is not accessible.'));
  if(c.is_im)return {id:c.id,self:c.user===x.uid,group:false,label:name(c.user),people:{[x.uid]:name(x.uid),[c.user]:name(c.user)}};
  if(!x.groups)hold('scope',T('Grup DM’leri için Slack’te mpim:history izni gerekli.','Group DMs need the mpim:history scope in Slack.'),{again:seldom});
  const ids=await groupMembers(x.st,c.id,x.uid);
  check(ids,T('Bu grubun üyesi değilsin.','You are not a member of this group.'));
  return {id:c.id,self:false,group:true,label:ids.filter(u=>u!==x.uid).map(name).join(', '),people:Object.fromEntries(ids.map(u=>[u,name(u)]))};
}

// --- Scan: who wrote when. No text is stored. ------------------------------
async function scan(run){
  const {db,mv,s}=run;
  while(more(run)){
    let parent='';
    const p={channel:mv.source,limit:200};
    if(mv.stage==='threads'){
      const t=await db.prepare('SELECT ts,marker FROM mc_replies WHERE move=? AND open=1 ORDER BY ts LIMIT 1').bind(mv.id).first();
      if(!t){
        mv.stage='send';mv.marker='';run.read=now();
        const n=await db.prepare("SELECT COUNT(*) n,COALESCE(SUM(state='new'),0) rest FROM mc_items WHERE move=?").bind(mv.id).first();
        say(run,'info','scan',J`${label(mv)} · ${T('Tarama bitti · '+n.n+' kayıt, '+n.rest+' taşınacak','Scan finished · '+plural(n.n,'record')+', '+n.rest+' to move')}`);
        if(!n.rest){mv.stage='done';mv.run=0;mv.finished=now()}
        return;
      }
      parent=t.ts;p.ts=t.ts;if(t.marker)p.cursor=t.marker;
    }else if(mv.marker)p.cursor=mv.marker;
    let h;
    try{h=await stCall(s.st,parent?'conversations.replies':'conversations.history',p)}
    catch(e){
      if(parent&&e.code==='thread_not_found')h={messages:[]};
      else if(e.code==='invalid_cursor'){mv.marker='';if(parent)await db.prepare("UPDATE mc_replies SET marker='' WHERE move=? AND ts=?").bind(mv.id,parent).run();continue}
      else throw e;
    }
    check(Array.isArray(h.messages),T('Slack geçmişi okunamadı.','The Slack history could not be read.'));
    const next=h.response_metadata?.next_cursor||'';
    check(next||!h.has_more,T('Slack geçmişi eksik döndü.','Slack returned an incomplete history.'));
    await enqueue(run,h.messages,parent,next);
    if(!parent){mv.marker=next;if(!next)mv.stage='threads'}
    mv.code='';
  }
}
async function enqueue(run,messages,parent,next){
  const {db,mv,dir,source,opts}=run,rows=[],threads=[],authors=new Map();
  const list=messages.filter(m=>stamp(m.ts)&&m.ts!==parent);
  const keys=await Promise.all(list.map(m=>receiptKey(run.owner,m.ts)));
  const known=new Map((await db.prepare('SELECT k,state FROM sent WHERE k IN (SELECT value FROM json_each(?))').bind(JSON.stringify(keys)).all()).results.map(r=>[r.k,r.state]));
  if(known.size)run.stats.begun=true;   // some of it went to ClickUp before, also with an earlier release
  list.forEach((m,i)=>{
    const row=item(m,source),kind=kindOf(m,dir.bots),actor=actorOf(m),was=known.get(keys[i]);
    const root=parent||(stamp(m.thread_ts)&&m.thread_ts!==m.ts?m.thread_ts:m.ts);
    let state='new',note='';
    if(finished(was)||was==='done'&&!row.files.length)state='ok';
    else if(row.skip){state='skip';note=row.code}
    // App messages stay out unless asked for, but never when people replied to them.
    else if(kind==='bot'){note=m.reply_count>0?'thread':'bot';if(note==='bot'&&!opts.bots&&!was)state='skip'}
    rows.push([m.ts,root,actor,state,note]);
    if(!parent&&m.reply_count>0&&root===m.ts)threads.push([m.ts,String(m.latest_reply||m.reply_count)]);
    if(!authors.has(actor)&&kind!=='system'){
      const p=dir.people.get(actor);
      authors.set(actor,[actor,kind==='bot'?appName(m,source):p?.name||personName(m,source),p?.email||'',kind==='bot'?'bot':isDM(mv)?whyArchive(dir,actor):whyArchive(dir,actor,run.members)]);
    }
  });
  const mine='EXISTS(SELECT 1 FROM mc_moves WHERE id=? AND lease=?)',guard=[mv.id,run.lease],json=x=>JSON.stringify(x),col=n=>"json_extract(value,'$["+n+"]')";
  const jobs=[];
  if(rows.length)jobs.push(db.prepare('INSERT OR IGNORE INTO mc_items(move,ts,root,actor,state,note) SELECT ?,'+[0,1,2,3,4].map(col).join(',')+' FROM json_each(?) WHERE '+mine).bind(mv.id,json(rows),...guard));
  if(authors.size)jobs.push(db.prepare('INSERT INTO mc_authors(move,actor,label,email,why) SELECT ?,'+[0,1,2,3].map(col).join(',')+' FROM json_each(?) WHERE '+mine+' ON CONFLICT(move,actor) DO UPDATE SET label=excluded.label,email=excluded.email,why=excluded.why').bind(mv.id,json([...authors.values()]),...guard));
  if(threads.length)jobs.push(db.prepare("INSERT INTO mc_replies(move,ts,latest) SELECT ?,"+[0,1].map(col).join(',')+" FROM json_each(?) WHERE "+mine+" ON CONFLICT(move,ts) DO UPDATE SET open=CASE WHEN excluded.latest!=mc_replies.latest THEN 1 ELSE mc_replies.open END,marker=CASE WHEN excluded.latest!=mc_replies.latest THEN '' ELSE mc_replies.marker END,latest=excluded.latest").bind(mv.id,json(threads),...guard));
  if(parent)jobs.push(db.prepare('UPDATE mc_replies SET marker=?,open=? WHERE move=? AND ts=? AND '+mine).bind(next,next?1:0,mv.id,parent,...guard));
  if(jobs.length)await db.batch(jobs);
}

// --- Both sides, before the first message ----------------------------------
// A channel that is archived in Slack, or whose ClickUp channel has messages already, is not moved by default. Both
// sides are counted, and an administrator decides. "archived" and "anyway" in the options are those decisions.
// Returns false while the count is still under way.
async function weigh(run){
  const {db,mv,opts,stats}=run,pass=()=>{stats.held=false;return true};
  // What has begun goes on: by now its own messages are in ClickUp.
  if(opts.anyway||stats.ok||stats.begun)return pass();
  const pinned=await pinnedTarget(db,run.owner);
  if(pinned&&(mv.target||pinned)===pinned)return pass();
  run.weighing=true;
  if(!await countThere(run))return false;
  run.weighing=false;
  const {archived,there}=stats;
  if((!archived||opts.archived)&&there.n===0)return pass();
  stats.held=true;   // also while both sides are counted again
  const {n}=await db.prepare("SELECT COUNT(*) n FROM mc_items WHERE move=? AND NOT(state='skip' AND note='system')").bind(mv.id).first();
  hold('decide',J`${archived?T('Slack’te arşivlenmiş. ','Archived in Slack. '):''}${T('Slack’te '+n+' mesaj',plural(n,'message')+' in Slack')}, ${there.n===null?T('ClickUp’takiler sayılamadı','the ones in ClickUp could not be counted'):T('ClickUp’ta '+there.n+' mesaj',plural(there.n,'message')+' in ClickUp')}. ${T('Yönetici karar verene kadar bekletiliyor.','Held back until an administrator decides.')}`,{stop:true});
}
// Messages and replies in the ClickUp channel this one would go to, or in one with nearly the same name. The reader may
// not be in it, so everyone who allowed a private channel is asked before it counts as missing.
async function countThere(run){
  const {mv,s,stats}=run,near=plainName(mv.label),people=[s,...mv.priv?run.grants.filter(g=>g.row.terms>=2&&g.x.click!==s.click).slice(0,5).map(g=>g.x):[]];
  let c=stats.part;   // a long history is counted in several slices
  if(!c||now()-c.at>600||!people.some(x=>x.click===c.by)){
    c=stats.part={by:s.click,left:[],cursor:'',n:0,of:0,name:'',same:true,first:0,last:0,at:now()};
    for(const x of people){
      let list;
      try{list=await chatChannels(x)}catch(e){if(x===s||!e.rejected)throw e;continue}
      const exact=list.filter(t=>mv.target?t.id===mv.target:sameName(t.name,mv.label)),hits=exact.length||mv.target||!near?exact:list.filter(t=>plainName(t.name)===near);
      if(!hits.length)continue;
      Object.assign(c,{by:x.click,left:hits.map(t=>t.id),of:hits.length,name:cleanName(hits[0].name),same:!!exact.length});
      break;
    }
  }
  const {ct}=people.find(x=>x.click===c.by);
  while(c.left.length){
    if(!more(run))return false;
    let j;
    try{j=await cuCall(ct,chatRoot(s)+'/'+c.left[0]+'/messages?limit=100'+(c.cursor?'&cursor='+encodeURIComponent(c.cursor):''),T('mesaj sayımı','message count'))}
    catch(e){if(!e.rejected||e.status===401)throw e;c.n=null;break}   // no clear answer: a person decides
    const rows=rowsOf(j,'messages'),next=nextCursor(j);
    for(const m of rows){
      const at=Math.floor(Number(m.date)/1000);
      c.n+=1+(Number(m.replies_count)||0);
      if(at>0){c.first=Math.min(c.first||at,at);c.last=Math.max(c.last,at)}
    }
    if(!next||next===c.cursor||!rows.length)c.left.shift();
    c.cursor=next===c.cursor||!rows.length?'':next;c.at=now();mv.code='';
  }
  const {n,of,name,same,first,last}=c;
  stats.there={n,of,name,same,first,last,at:now()};stats.part=undefined;
  return true;
}

// --- Writing side ---------------------------------------------------------
async function send(run){
  const {db,mv,s}=run;
  await assignWriters(run);
  if(isDM(mv)){const t=await openPrivate(db,s,run.place,run.entry,run.source.lang);mv.target=t.id;mv.target_name=t.name}
  else await channelTarget(run);
  mv.code='';
  const parents=new Map(),done=[];
  // Results are written together. If a slice dies first, the receipts already say what was delivered.
  const flush=async()=>{if(done.length)await db.batch(done.splice(0))};
  const job={db,reader:s.st,workspace:s.workspace,target:mv.target,owner:run.owner,source:run.source,names:!isDM(mv),born:mv.created,
    live:()=>({sql:'EXISTS(SELECT 1 FROM mc_moves WHERE id=? AND lease=? AND run=1)',args:[mv.id,run.lease]}),
    parentID:async ts=>{
      if(!parents.has(ts))parents.set(ts,(await db.prepare('SELECT msg FROM mc_posts WHERE k=?').bind(await receiptKey(run.owner,ts)).first())?.msg||'');
      return parents.get(ts);
    },
    notice:(kind,e)=>say(run,'warn','file',J`${label(mv)} · ${T('Dosya aktarılamadı','A file could not be moved')} · ${[e.status&&'HTTP '+e.status,e.detail].filter(Boolean).join(' · ')}`)};
  run.streak=run.stats.streak||0;
  try{
    while(more(run)){
      const batch=(await db.prepare("SELECT ts,root,actor,tries FROM mc_items WHERE move=? AND state='new' ORDER BY root,ts LIMIT ?").bind(mv.id,run.end-Date.now()>15000?40:12).all()).results;
      if(!batch.length)return;
      const found=await fetchBatch(run,batch);
      const keys=new Map(await Promise.all([...new Set(batch.flatMap(i=>[i.ts,i.root]))].map(async t=>[t,await receiptKey(run.owner,t)]))),receipts=await loadMany(db,[...keys.values()]);
      for(const it of batch){const msg=receipts.get(keys.get(it.root))?.msg;if(msg&&!parents.get(it.root))parents.set(it.root,msg)}
      for(const it of batch){
        if(!more(run))return;
        const m=found.get(it.ts)||await fetchOne(run,it);
        if(!m){done.push(mark(run,it,'skip','deleted'));continue}
        const writer=run.writers.get(actorOf(m));
        if(!writer){   // not the author the scan saw: record the right one and start over with permissions
          await db.prepare('UPDATE mc_items SET actor=? WHERE move=? AND ts=?').bind(actorOf(m),mv.id,it.ts).run();
          return;
        }
        const pause=quotaWait(writer.ct);
        if(pause)await nap(run,pause);
        let r,hint=receipts.get(keys.get(it.ts));
        for(;;){
          try{r=await deliver(job,m,async()=>writer,hint);break}
          catch(e){
            const first=hint;
            hint=null;   // whatever happened, the next attempt reads the receipt again
            if(e.wait){await nap(run,e.wait);continue}
            if(e.taken&&first)continue;   // the other participant was faster with this one
            r=await judge(run,it,writer,e);break;
          }
        }
        if(it.root===it.ts&&r.msg)parents.set(it.ts,r.msg);
        done.push(mark(run,it,r.state,r.note));
        if(r.state==='ok'&&!r.old)run.sent++;
        if(r.state==='fix')run.streak++;else if(r.state==='ok'&&!r.old)run.streak=0;
        if(run.streak>=breakerLimit){run.streak=0;hold('breaker',T('Art arda '+breakerLimit+' mesaj taşınamadı. Nedenlerine bakıp devam ettir.',breakerLimit+' messages in a row could not be moved. Look at the reasons, then continue.'),{stop:true})}
      }
      await flush();
    }
  }finally{await flush().catch(()=>{})}
}
// Short quota pauses are waited out here, longer ones release the slice.
async function nap(run,seconds){
  if(run.end-Date.now()<(seconds+2)*1000||(run.naps=(run.naps||0)+1)>5)throw Object.assign(new Stop(T('Kota','Rate limit')),{wait:seconds});
  await sleep(seconds*1000);
}
const mark=(run,it,state,note='')=>run.db.prepare("UPDATE mc_items SET state=?,note=? WHERE move=? AND ts=? AND state='new' AND EXISTS(SELECT 1 FROM mc_moves WHERE id=? AND (lease=? OR "+idle+'))').bind(state,note,run.mv.id,it.ts,run.mv.id,run.lease);
// One message must never hold up the rest. Certain refusals are set aside, unclear ones are retried a few times.
async function judge(run,it,writer,e){
  if(e.lost||e.hold||e.identity)throw e;
  if(e.rejected&&e.status===401){
    identities.delete(writer.ct);
    await run.db.prepare("UPDATE mc_authors SET checked='' WHERE move=? AND actor=?").bind(run.mv.id,it.actor).run();
    throw Object.assign(new Stop(T('ClickUp bağlantısı geçersiz. Hesap yeniden doğrulanacak.','The ClickUp connection is not valid. The account will be checked again.')),{again:5});
  }
  if(e.rejected&&e.status===404){if(!isDM(run.mv))run.mv.target_name='';hold('target',T('ClickUp hedefi bulunamadı. Kanal silinmiş veya arşivlenmiş olabilir.','The ClickUp target was not found. The channel may have been deleted or archived.'))}
  if(e.rejected&&!deadLogin.has(e.code)){
    const why=['HTTP '+(e.status||'?'),e.detail].filter(Boolean).join(' · ');
    say(run,'warn','rejected',J`${label(run.mv)} · ${T('Mesaj reddedildi','Message refused')} · ${why}`);
    return {state:'fix',note:(e.status===403?'denied':'rejected')+'|'+why};
  }
  if(e.rejected)throw e;
  const tries=it.tries+1;
  await run.db.prepare('UPDATE mc_items SET tries=? WHERE move=? AND ts=?').bind(tries,run.mv.id,it.ts).run();
  if(tries>=5)return {state:'fix',note:(e.again?'unsure':'net')+'|'+(e.detail||'')};
  throw e;
}
async function fetchBatch(run,batch){
  const {s,mv}=run,found=new Map(),want=new Set(batch.map(i=>i.ts));
  const pages=async(op,p,limit)=>{
    let cursor='';
    for(let n=0;n<limit;n++){
      const h=await stCall(s.st,op,{channel:mv.source,inclusive:'true',limit:200,...p,...(cursor?{cursor}:{})});
      for(const m of h.messages||[])if(want.has(m.ts))found.set(m.ts,m);
      cursor=h.response_metadata?.next_cursor||'';
      if(!cursor)return;
    }
  };
  const mains=batch.filter(i=>i.root===i.ts).map(i=>i.ts).sort();
  if(mains.length)await pages('conversations.history',{oldest:mains[0],latest:mains.at(-1)},2);
  const threads=new Map();
  for(const i of batch)if(i.root!==i.ts)threads.set(i.root,[...(threads.get(i.root)||[]),i.ts]);
  for(const [root,list] of threads){
    list.sort();
    try{await pages('conversations.replies',{ts:root,oldest:list[0],latest:list.at(-1)},5)}
    catch(e){if(e.code!=='thread_not_found')throw e}
  }
  return found;
}
// The certain answer for a message the window did not contain. Missing here means deleted in Slack.
async function fetchOne(run,it){
  const {s,mv}=run,reply=it.root!==it.ts;
  try{
    const h=await stCall(s.st,reply?'conversations.replies':'conversations.history',{channel:mv.source,...(reply?{ts:it.root}:{}),oldest:it.ts,latest:it.ts,inclusive:'true',limit:5});
    return h.messages?.find(m=>m.ts===it.ts);
  }catch(e){if(e.code==='thread_not_found')return undefined;throw e}
}

// Everyone writes from their own account. People who cannot sign in any more are posted by the
// archive account, a member of the same conversation, with their name and the original time.
async function assignWriters(run){
  const {db,mv,s,dir,opts}=run,waiting=[],archived=[],answered=[];
  const rows=(await db.prepare("SELECT i.actor,COUNT(*) n,MAX(i.ts) last,COALESCE(MAX(a.label),i.actor) label,COALESCE(MAX(a.checked),'') checked,COALESCE(MAX(a.why),'') was FROM mc_items i LEFT JOIN mc_authors a ON a.move=i.move AND a.actor=i.actor WHERE i.move=? AND i.state='new' GROUP BY i.actor").bind(mv.id).all()).results;
  run.writers=new Map();
  for(const r of rows)r.why=whyArchive(dir,r.actor,isDM(mv)?null:run.members);
  // Accounts open and close after the scan. The lists of who still has to act follow.
  const moved=rows.filter(r=>r.why!==r.was&&r.was!=='bot');
  if(moved.length)await db.batch(moved.map(r=>db.prepare('UPDATE mc_authors SET why=? WHERE move=? AND actor=?').bind(r.why,mv.id,r.actor)));
  for(const r of rows){
    const why=r.why;
    if(!why){
      const w=await ownWriter(run,r);
      if(w){run.writers.set(r.actor,w);if(w.answered&&r.checked!==w.grant)answered.push(r.label);continue}
      if(!opts.archive){waiting.push(r.label);continue}
    }
    archived.push(r);
  }
  if(answered.length)say(run,'audit','behalf',J`${label(mv)} · ${T('Geçiş sorumlusunun izniyle kendi hesaplarından gönderilecekler','Sent from their own accounts, allowed by the migration owner')} · ${names(answered,10)}`);
  if(waiting.length)hold('perm',J`${T('İzin bekleniyor','Waiting for permission')} · ${names(waiting)}`,{again:seldom});
  if(!archived.length)return;
  const a=await archiveAccount(run,()=>true);
  if(!a)hold('archive',T('Giriş yapamayan '+archived.length+' yazarın mesajı için bu kanala güncel koşullarla izin veren bir üye gerekli.','The messages of '+plural(archived.length,'author')+' who cannot sign in need a member who allows this channel under the current terms.'),{again:seldom});
  for(const r of archived)run.writers.set(r.actor,{...a,archive:r.actor!==a.uid});
}
// The reader comes first, then any other member whose permission includes posting for absent authors.
async function archiveAccount(run,fits){
  const {mv,s}=run,own={x:s,row:{id:s.grant}};
  for(const g of isDM(mv)?[own]:[own,...run.grants.filter(g=>g.x.click!==s.click)]){
    if(!g.x.allowArchive||!fits(g.x.click))continue;
    try{await sameClickUp(g.x)}catch(e){if(!e.rejected)throw e;continue}
    return {uid:g.x.uid,ct:g.x.ct,click:g.x.click,archive:true,
      live:()=>({sql:'EXISTS(SELECT 1 FROM mc_jobs WHERE id=? AND secret IS NOT NULL AND expiry>?)',args:[g.row.id,now()]})};
  }
  return null;
}
async function ownWriter(run,r){
  const {env,db,mv,s,dir}=run,p=dir.people.get(r.actor);
  if(isDM(mv)){
    if(p.uid===s.uid)return {uid:s.uid,ct:s.ct,click:s.click};
    const w=await dmWriter(env,mv.space,p);
    if(!w)return null;
    if(r.checked!==w.grant)try{await sameClickUp(w);await checked(run,r,w.grant)}catch(e){if(!e.rejected)throw e;return null}
    return w;
  }
  const g=run.grants.find(g=>g.row.actor===p.uid&&g.row.priv===mv.priv&&g.x.click===p.click&&g.x.email===p.email&&(g.row.terms>=2||g.row.cutoff>r.last));
  // Checked again in the same statement that claims each message, so a withdrawal takes effect at once.
  const w=g?{uid:p.uid,ct:g.x.ct,click:g.x.click,email:g.x.email,grant:g.row.id,
    live:ts=>({sql:'EXISTS(SELECT 1 FROM mc_jobs WHERE id=? AND secret IS NOT NULL AND expiry>? AND (terms>=2 OR cutoff>?))',args:[g.row.id,now(),ts]})}:await answeredFor(env,mv.id,mv.space,p);
  if(!w)return null;
  if(r.checked!==w.grant)try{await sameClickUp(w);await checked(run,r,w.grant)}
  catch(e){
    if(!e.rejected)throw e;
    say(run,'warn','login',J`${mv.label} · ${T(r.label+' ClickUp bağlantısını yenilemeli',r.label+' has to renew the ClickUp connection')}`);
    return null;
  }
  return w;
}
const checked=(run,r,id)=>run.db.prepare('UPDATE mc_authors SET checked=? WHERE move=? AND actor=?').bind(id,run.mv.id,r.actor).run();

async function channelTarget(run){
  const {db,mv,s,dir,opts}=run,root=chatRoot(s),want=mv.priv?'PRIVATE':'PUBLIC';
  const pinned=await pinnedTarget(db,run.owner),id=mv.target||pinned;
  const again=!!mv.target_name&&mv.target===pinned;
  let info;
  if(id){
    try{const j=await cuCall(s.ct,root+'/'+id,T('hedef kanal','target channel'));info=j.data??j}catch(e){if(!e.rejected||e.status===401)throw e}
    if(!isChannel(info))hold('target',run.stats.ok?T('ClickUp’taki kanalı açılamıyor. Silindiyse baştan taşı. Arşivlenmişse veya '+s.email+' üye değilse orada düzelt ya da hedefi seç.','Its ClickUp channel cannot be opened. If it was deleted, start over. If it was archived or '+s.email+' is not a member, change that in ClickUp or choose the target.')
      :T('Seçili ClickUp kanalı açılamıyor. Silinmiş, arşivlenmiş veya '+s.email+' üye değil. Hedefi seç.','The chosen ClickUp channel cannot be opened. It was deleted or archived, or '+s.email+' is not a member. Choose the target.'));
  }else{
    const hits=(await chatChannels(s)).filter(c=>sameName(c.name,mv.label));
    if(hits.length>1)hold('target',T('ClickUp’ta '+mv.label+' adında birden fazla kanal var. Hedefi seç.','ClickUp has more than one channel named '+mv.label+'. Choose the target.'));
    info=hits[0]||await createChannel(run,want);
  }
  if(!isChannel(info)||info.visibility!==want){const name=cleanName(info?.name)||mv.label;hold('target',T('ClickUp’taki '+name+' kanalı '+(mv.priv?'özel':'herkese açık')+' değil. Aynı gizlilikte bir hedef seç.','The ClickUp channel '+name+' is not '+(mv.priv?'private':'public')+'. Choose a target with the same visibility.'))}
  if(mv.priv&&(info.location?.id||info.location_id||info.parent_id))hold('target',T('Özel kanal için Space veya List’e bağlı olmayan bir ClickUp kanalı seç.','For a private channel, choose a ClickUp channel that does not belong to a Space or List.'));
  let list;
  try{list=await clickPages(s.ct,root+'/'+info.id+'/members','members')}
  catch(e){
    if(!e.rejected||e.status===401||mv.priv)throw e;
    if(!opts.guests)hold('guests',T('Hedef kanalın üyeleri okunamadı. Şirket dışından üye olmadığını ClickUp’ta kontrol edip onayla.','The members of the target channel could not be read. Check in ClickUp that nobody from outside the company is in it, then approve.'));
    list=[];
  }
  const who=m=>dir.nameBy.get(memberID(m))||cleanName(m.name||m.username||m.user?.username)||memberID(m);
  if(mv.priv){
    const inSlack=new Set([...run.members].map(u=>dir.people.get(u)?.click).filter(Boolean));
    const extra=list.filter(m=>!inSlack.has(memberID(m)));
    if(extra.length)hold('members',J`${T('Hedefte Slack kanalının üyesi olmayan hesap var','The target has accounts that are not in the Slack channel')} · ${names(extra.map(who))}. ${T('Çıkarılınca devam eder.','It continues once they are removed.')}`);
    const ids=new Set(list.map(memberID)),missing=[...inSlack].filter(x=>!ids.has(x));
    if(!ids.has(s.click))hold('members',T('Okuyan hesap ('+s.email+') hedef kanalın üyesi değil. ClickUp’ta ekle.','The reading account ('+s.email+') is not a member of the target channel. Add it in ClickUp.'));
    if(missing.length&&!again)say(run,'warn','missing',J`${mv.label} · ${T('ClickUp kanalında olmayan Slack üyeleri','Slack members missing from the ClickUp channel')} · ${names(missing.map(x=>dir.nameBy.get(x)||x),10)}`);
    // Someone who is not in the ClickUp channel cannot post there. The archive account does it with their name.
    for(const [actor,w] of run.writers)if(!ids.has(w.click)){
      const a=await archiveAccount(run,click=>ids.has(click));
      if(!a)hold('archive',T('Hedef kanalda üye olmayan yazarlar için güncel koşullarla izin veren bir kanal üyesi gerekli.','Authors who are not in the target channel need a channel member who allows it under the current terms.'),{again:seldom});
      run.writers.set(actor,a);
    }
  }else if(!opts.guests){
    const outside=list.filter(m=>{const e=mail(m.email??m.user?.email)||dir.mailBy.get(memberID(m));return e&&!colleague(e,s)});
    if(outside.length)hold('guests',J`${T('Hedef kanalda şirket dışından hesap var','The target channel has accounts from outside the company')} · ${names(outside.map(who))}. ${T('Çıkarılınca veya geçiş sorumlusu onaylayınca sürer.','It continues once they are removed or the migration owner approves.')}`);
  }
  mv.target=info.id;mv.target_name=cleanName(info.name)||info.id;
  if(pinned!==info.id)await pinTarget(db,run.owner,info.id);
}
async function createChannel(run,visibility){
  const {mv,s,dir}=run,root=chatRoot(s);
  if(!s.allowCreate)hold('target',T('ClickUp’ta '+mv.label+' yok. Hedefi seç veya kanala yeniden izin ver.','ClickUp has no '+mv.label+'. Choose the target or allow the channel again.'));
  const members=run.members||new Set(await channelRoster(s.st,mv.source));
  let ids=[...new Set([...members].map(u=>dir.people.get(u)?.click).filter(x=>x&&x!==s.click))];
  if(ids.length>100){
    if(visibility==='PRIVATE')hold('target',T('Kanalda 100’den fazla üye var. ClickUp kanalını elle açıp hedef olarak seç.','The channel has more than 100 members. Create the ClickUp channel by hand and choose it as the target.'));
    ids=ids.slice(0,100);
  }
  let c;
  try{const j=await cuCall(s.ct,root,T('kanal oluşturma','channel creation'),{name:mv.label.slice(1),visibility,user_ids:ids});c=j.data??j}
  catch(e){
    if(!e.rejected||e.status===401)throw e;
    hold('target',T('ClickUp '+mv.label+' kanalını açmadı (HTTP '+e.status+'). Aynı adda göremediğin veya çöp kutusunda duran bir kanal olabilir. Onu kalıcı olarak sil ya da hedefi seç.','ClickUp did not create '+mv.label+' (HTTP '+e.status+'). There may be a channel with this name that you cannot see or that is still in the trash. Delete it for good or choose the target.'));
  }
  check(clickID(c?.id),T('Yeni kanal kimliği alınamadı.','ClickUp returned no ID for the new channel.'));
  say(run,'audit','created',J`${mv.label} · ${T('ClickUp kanalı açıldı','ClickUp channel created')} · ${visibility==='PRIVATE'?T('özel','private'):T('herkese açık','public')} · ${T(ids.length+1+' üye',plural(ids.length+1,'member'))}`);
  const j=await cuCall(s.ct,root+'/'+c.id,T('hedef kanal','target channel'));
  return j.data??j;
}

// --- Scheduling -----------------------------------------------------------
const runnable="SELECT id,actor FROM mc_moves WHERE run=1 AND stage!='done' AND next<=? AND until<=?";
// All slices of one invocation share a single D1 allowance.
async function runAll(outer,ms){
  const db=metered(outer.DB),env=Object.create(outer,{DB:{value:db}}),end=Date.now()+ms;
  for(let n=0;n<400&&Date.now()<end-3000&&db.used<800;n++){
    // "next" is zero for work that can go on and set for obstacles that are due for another look.
    // Three places go to the former and one to the latter, so neither can starve the other.
    const [free,late]=(await db.batch([" AND next=0 ORDER BY updated LIMIT 16"," AND next>0 ORDER BY next LIMIT 4"].map(sql=>db.prepare(runnable+sql).bind(now(),now())))).map(r=>r.results);
    // Private conversations of one person share that person's quota, so they take turns.
    const pick=[],busy=new Set(),take=(list,limit)=>{for(const m of list)if(pick.length<limit&&!pick.includes(m)&&!(m.actor&&busy.has(m.actor))){pick.push(m);busy.add(m.actor)}};
    take(free,3);take(late,pick.length+1);take(free,4);take(late,4);
    if(pick.length){
      await Promise.all(pick.map(m=>runMove(env,m.id,Math.min(45000,end-Date.now())).catch(e=>console.error(JSON.stringify({level:'error',code:'slice',move:m.id,text:String(e?.message).slice(0,200)})))));
      continue;
    }
    // Nothing is due yet. Stay for work that becomes due while this invocation still has time.
    const due=(await db.prepare("SELECT MIN(MAX(next,until)) t FROM mc_moves WHERE run=1 AND stage!='done'").first())?.t;
    if(!due||due*1000>end-5000)return;
    await sleep(Math.max(1000,due*1000-Date.now()));
  }
}
// One slice of whatever this person may drive. Returns false when there is nothing to do right now.
async function runOne(env,s,all,id,ms){
  const list=(await env.DB.prepare(runnable+" AND space=? AND (actor=? OR kind='channel' AND ?=1)"+(id?' AND id=?':'')+' ORDER BY updated LIMIT 1').bind(now(),now(),scopeOf(s),s.uid,Number(all),...(id?[id]:[])).all()).results;
  return list.length?runMove(env,list[0].id,ms):false;
}

// --- Buttons --------------------------------------------------------------
// Continue with messages that were put back in line. The history is only read again after them.
const requeue=(db,id)=>db.prepare("UPDATE mc_moves SET updated=?,goal='send',run=1,next=0,code='',fails=0,flag='',stage=CASE WHEN stage='done' THEN 'send' ELSE stage END WHERE id=? AND stage!='out'").bind(now(),id).run();
async function moveFor(db,s,id,isAdmin){
  check(recordID(id),T('Geçersiz kayıt.','Not a valid record.'));
  const mv=await db.prepare('SELECT * FROM mc_moves WHERE id=? AND space=?').bind(id,scopeOf(s)).first();
  check(mv&&(isDM(mv)?mv.actor===s.uid:isAdmin),T('Kayıt bulunamadı.','Record not found.'));
  return mv;
}
async function control(env,s,input,isAdmin){
  const db=env.DB,mv=await moveFor(db,s,input.id,isAdmin),t=now(),opts=JSON.parse(mv.opts),done=JSON.parse(mv.stats).ok||0;
  const set=(sql,...a)=>db.prepare('UPDATE mc_moves SET updated=?,'+sql+' WHERE id=?').bind(t,...a,mv.id).run();
  const note=text=>audit(db,mv.space,s.uid,J`${label(mv)} · ${text}`,mv.id);
  check(mv.stage!=='out'||input.op==='in',T('Önce kanalı kapsama al.','Include the channel first.'));
  switch(input.op){
    case 'start':{
      // A channel that is held back only moves when somebody who saw both numbers says so.
      const held=mv.code==='decide';
      check(!held||input.anyway===true,T('Bu kanal varsayılan olarak taşınmaz. İki taraftaki mesaj sayısına bakıp karar ver.','This channel does not move by default. Look at the number of messages on both sides, then decide.'));
      // A scan that was interrupted begins again at the top, for the same reason as with a new reader.
      await set("opts=?,stats=json_remove(stats,'$.held'),goal='send',run=1,next=0,code='',fails=0,marker='',started=COALESCE(started,?),started_by=?,stage=CASE WHEN stage='send' THEN stage ELSE 'scan' END",JSON.stringify(held?{...opts,archived:true,anyway:true}:opts),t,s.uid);
      return note(held?T('Bekletilen kanal için aktarım başlatıldı','Transfer started for a channel that was held back'):T('Aktarım başlatıldı','Transfer started'));
    }
    case 'pause':
      await set("run=0,lease=NULL,until=0,code='paused',flag=''");
      return note(T('Duraklatıldı','Paused'));
    // Reads the history again. Receipts keep everything that already arrived in place.
    case 'sync':
      check(mv.until<=t,T('Şu anda işleniyor. Birazdan yeniden dene.','It is being worked on right now. Try again shortly.'));
      await set("stage='scan',marker='',run=1,next=0,code='',fails=0,flag=''");
      return note(T('Yeniden tarama istendi','New scan requested'));
    case 'retry':
      await db.prepare("UPDATE mc_items SET state='new',tries=0,note='' WHERE move=? AND state='fix'").bind(mv.id).run();
      await requeue(db,mv.id);
      return note(T('Taşınamayanlar yeniden deneniyor','Trying again what could not be moved'));
    case 'options':{
      const next={...opts};
      for(const k of ['archive','bots','guests','behalf','open'])if(typeof input[k]==='boolean')next[k]=input[k];
      check(next.behalf===opts.behalf&&next.open===opts.open||!isDM(mv)&&owner(s,env),T('Başkaları adına yalnızca geçiş sorumlusu izin verebilir.','Only the migration owner can give permission on behalf of others.'));
      // The one way messages could reach someone outside the company, so it is not every administrator's to open.
      check(!next.guests||opts.guests||owner(s,env),T('Şirket dışından üyeleri yalnızca geçiş sorumlusu onaylayabilir.','Only the migration owner can approve members from outside the company.'));
      await set("opts=?,next=0,code=CASE WHEN code IN ('perm','guests','archive') THEN '' ELSE code END",JSON.stringify(next));
      if(next.behalf===false)await endLent(db,'space=? AND source=?',mv.space,mv.source).run();
      if(next.bots!==opts.bots)await db.batch([
        next.bots?db.prepare("UPDATE mc_items SET state='new' WHERE move=? AND state='skip' AND note='bot'").bind(mv.id):db.prepare("UPDATE mc_items SET state='skip' WHERE move=? AND state='new' AND note='bot'").bind(mv.id),
        db.prepare("UPDATE mc_moves SET stage='send',run=CASE WHEN goal='send' THEN 1 ELSE run END WHERE id=? AND stage='done' AND code!='lost' AND EXISTS(SELECT 1 FROM mc_items WHERE move=? AND state='new')").bind(mv.id,mv.id)
      ]);
      const on=k=>next[k]?T('açık','on'):T('kapalı','off');
      return note(J`${T('Seçenekler · izin vermeyenleri arşivden gönder','Options · post for people without permission')} ${on('archive')} · ${T('uygulama mesajları','app messages')} ${on('bots')} · ${T('harici üye onayı','approval of outside members')} ${on('guests')}${next.behalf===opts.behalf?'':J` · ${T('bağlı üyeler adına izin','permission on behalf of connected members')} ${on('behalf')}`}${next.open===opts.open?'':J` · ${T('üyelerinden istendi','members were asked')}`}`);
    }
    case 'target':
      check(!isDM(mv)&&clickID(input.target),T('Bir ClickUp kanalı seç.','Choose a ClickUp channel.'));
      check(!done||mv.code==='target',T('Aktarım başladıktan sonra hedef değiştirilemez.','The target cannot be changed once the transfer has started.'));
      // What another channel contains is counted and decided anew.
      await set("target=?,target_name=?,opts=json_remove(opts,'$.anyway'),next=0,run=CASE WHEN code IN ('ready','decide') THEN 1 ELSE run END,code=CASE WHEN code IN ('target','ready','decide') THEN '' ELSE code END",input.target,cleanName(input.name));
      return note(J`${T('Hedef seçildi','Target chosen')} · ${cleanName(input.name)}`);
    // A transfer that was started is cancelled by this, a channel that was not is left out. Without its lease, a run that is under
    // way sends nothing more and cannot bring the row back. Messages that arrived stay in ClickUp and their receipts stay here, so
    // nothing is sent twice if it is started again. What had been complete before only stops looking for new messages.
    case 'out':{
      const lost=mv.code==='lost',begun=!lost&&mv.stage!=='done'&&(mv.goal==='send'||done>0);
      check(begun||lost||!done,T('Aktarımı bitmiş, iptal edilecek bir şey yok.','Its transfer is finished, there is nothing to cancel.'));
      if(begun&&done&&mv.finished){
        await set("stage='done',run=0,lease=NULL,until=0,next=0,marker='',code='',flag=''");
        return note(T('Yeni mesajların aktarımı iptal edildi','Transfer of new messages cancelled'));
      }
      await set("stage='out',run=0,lease=NULL,until=0,code=?,flag='',opts=json_remove(opts,'$.archived','$.anyway','$.open')",begun?'cancel':'');
      if(!isDM(mv))await endLent(db,'space=? AND source=?',mv.space,mv.source).run();
      return note(begun?T('Aktarım iptal edildi','Transfer cancelled'):T('Kapsam dışına alındı','Left out'));
    }
    case 'in':
      check(mv.stage==='out',T('Kanal zaten kapsamda.','The channel is already included.'));
      await set("stage='scan',marker='',goal='scan',run=1,next=0,code='',flag='',started=NULL");
      return note(T('Kapsama alındı','Included again'));
    default:throw new Stop(T('Geçersiz işlem.','Not a valid action.'));
  }
}
async function listTargets(env,s,id){
  const mv=await moveFor(env.DB,s,id,true);
  check(!isDM(mv),T('Hedef yalnızca kanallar için seçilir.','A target can only be chosen for channels.'));
  const run={env,db:env.DB,mv:{...mv},stats:{},events:[]};
  await openReader(run);
  const want=run.mv.priv?'PRIVATE':'PUBLIC';
  let list=(await chatChannels(run.s)).filter(c=>isChannel(c)&&c.visibility===want);
  // The reader's private channels are not every administrator's business.
  if(run.mv.priv&&!owner(s,env)){const own=new Set((await chatChannels(s)).map(c=>c.id));list=list.filter(c=>own.has(c.id)||sameName(c.name,run.mv.label))}
  return {targets:list.map(c=>({id:c.id,label:cleanName(c.name)||c.id})).sort((a,b)=>a.label.localeCompare(b.label,'tr')),private:want==='PRIVATE'};
}

// ── again ─────────────────────────────────────────────────────────────────
// Starting over. When the ClickUp channel of an earlier transfer was deleted, its receipts still say that every
// message arrived. They are not removed: the conversation gets a new round, and only receipts of that round count.

const asked=T('hedef kanal','target channel');
// Does ClickUp still have the channel? It is there when this person's list has it, and gone when ClickUp says so.
// A private channel only answers its members, so those who allowed it are asked as well. Everything else is
// "hidden": no member could be asked, or the channel answers without being on the list, as one in the trash might.
async function look(env,s,mv,id,list){
  if(list.some(c=>c.id===id))return {state:'there',ct:s.ct};
  const open=async ct=>{
    try{await cuCall(ct,chatRoot(s)+'/'+id,asked);return 'there'}
    catch(e){if(e.wait)throw e;return !e.rejected?'hidden':e.status===401?'login':'gone'}
  };
  // The list was read with this login a moment ago, so a refused login is about the channel here.
  if(!['gone','login'].includes(await open(s.ct)))return {state:'hidden'};
  if(!mv.priv||mv.kind!=='channel')return {state:'gone'};
  const rows=(await env.DB.prepare('SELECT * FROM mc_jobs WHERE space=? AND source=? AND secret IS NOT NULL AND expiry>? ORDER BY expiry DESC LIMIT 6').bind(mv.space,mv.source,now()).all()).results;
  let member=rows.some(r=>r.actor===s.uid);
  for(const row of rows.filter(r=>r.actor!==s.uid)){
    let x;
    try{x=await openGrant(env,row)}catch{continue}
    const answer=await open(x.ct);
    if(answer==='there')return {state:answer,ct:x.ct};
    member||=answer==='gone';
  }
  return {state:member?'gone':'hidden'};
}
// Channels that were moved and then deleted in ClickUp look finished here until someone notices. This is how the
// panel notices. When a channel returns from the trash, a stopped transfer stays stopped, but a scan needs nobody to start it.
const perLook=30;
async function findLost(env,s){
  const db=env.DB,space=scopeOf(s),t=now();
  const rows=(await db.prepare("SELECT * FROM mc_moves WHERE space=? AND kind='channel' AND stage!='out' AND until<=? AND json_extract(stats,'$.ok')>0").bind(space,t).all()).results;
  if(!rows.length)return;
  const pins=await pinnedTargets(db,rows.map(mv=>ownerOf(mv,s))),list=await chatChannels(s),lost=[],back=[];
  let calls=0;
  for(const [i,mv] of rows.entries()){
    const id=mv.target||pins[i];
    if(!id)continue;
    if(list.some(c=>c.id===id)){if(mv.code==='lost')back.push(mv)}
    else if(mv.code!=='lost'&&calls++<perLook){
      let at;
      try{at=await look(env,s,mv,id,list)}catch(e){if(!e.wait)throw e;break}   // out of quota, the others follow next time
      if(at.state==='gone')lost.push(mv);
    }
  }
  if(!lost.length&&!back.length)return;
  // Nothing is written over a run or a decision that came in between.
  const put=(mv,set,...a)=>db.prepare('UPDATE mc_moves SET '+set+' WHERE id=? AND until<=? AND updated IS ? AND code=?').bind(...a,mv.id,now(),mv.updated,mv.code);
  await db.batch([...lost.map(mv=>put(mv,"code='lost',flag=?,run=0,next=0",packed(T('ClickUp’taki kanalı silinmiş. Baştan taşı veya kapsam dışına al.','Its ClickUp channel was deleted. Start over or leave it out.')))),
    ...back.map(mv=>put(mv,"code='',flag='',run=CASE WHEN goal='scan' AND stage IN ('scan','threads') THEN 1 ELSE run END"))]);
  await record(db,space,[...lost.map(mv=>({level:'warn',code:'lost',move:mv.id,text:J`${mv.label} · ${T('ClickUp’taki kanalı silinmiş','Its ClickUp channel was deleted')}`})),
    ...back.map(mv=>({level:'info',code:'back',move:mv.id,text:J`${mv.label} · ${T('ClickUp’taki kanalı yeniden açık','Its ClickUp channel is back')}`}))]);
}

// What an earlier transfer left in ClickUp: nothing on record (unknown), gone, hidden, or a place that is empty or full.
async function leftBehind(env,s,mv){
  const id=mv.target||(await pinnedTargets(env.DB,[ownerOf(mv,s)]))[0];
  if(!id)return {state:'unknown'};
  const at=await look(env,s,mv,id,await chatChannels(s));
  if(at.state!=='there')return at;
  // Without a clear answer it counts as full, so that a person decides.
  try{if(!rowsOf(await cuCall(at.ct,chatRoot(s)+'/'+id+'/messages?limit=1',asked),'messages').length)return {state:'empty',keep:id}}
  catch(e){if(e.wait)throw e}
  return {state:'full',keep:id};
}
// Channels can start over, and so can the archive of a conversation with someone who left, which is a channel too.
// The same people always meet in the same conversation in ClickUp, so there a new round would only repeat the old one.
async function movable(db,s,id,isAdmin){
  const mv=await moveFor(db,s,id,isAdmin);
  check(mv.kind==='channel'||mv.roster&&JSON.parse(mv.roster).vault,T('Birebir ve grup sohbetleri baştan taşınamaz. Mesajlar aynı sohbette iki kez görünürdü.','Direct and group conversations cannot start over. Their messages would appear twice in the same conversation.'));
  check(mv.stage!=='out',T('Önce kanalı kapsama al.','Include the channel first.'));
  return mv;
}
async function placeOf(env,s,id,isAdmin){
  const mv=await movable(env.DB,s,id,isAdmin),{state}=await leftBehind(env,s,mv);
  return {state,name:mv.target_name||''};
}
async function startOver(env,s,input,isAdmin){
  const db=env.DB,mv=await movable(db,s,input.id,isAdmin),left=await leftBehind(env,s,mv),talk=mv.kind!=='channel';
  check(left.state!=='full'||input.force===true,T('ClickUp’taki kanalı duruyor ve içinde mesaj var. Önce orada sil, yoksa mesajlar iki kez görünür.','Its ClickUp channel still exists and has messages in it. Delete it there first, or messages will appear twice.'));
  const owner=ownerOf(mv,s),t=now(),before=JSON.parse(mv.stats).ok||0,rewind="lease=NULL,until=0,stage='scan',marker='',flag='',updated=?";
  // The row stops first, so a slice that is still running ends before its next message. The new round begins once the
  // old progress is cleared. If something interrupts this, the transfer is paused in its old round and complete:
  // threads are cleared before messages, because a thread that is still on record would not be read again.
  await db.prepare("UPDATE mc_moves SET run=0,code='paused',"+rewind+' WHERE id=?').bind(t,mv.id).run();
  for(const name of ['mc_replies','mc_items','mc_authors'])await clear(db,name,mv.id);
  // Approving outside members was a decision about the old channel, so it is not carried over. That it should move
  // although it is archived in Slack is said by starting over, and "force" that it goes to where messages are already.
  const put=await db.prepare("UPDATE mc_moves SET run=1,code='',"+rewind+",roster=?,target=?,target_name=?,opts=?,goal='send',next=0,stats='{}',fails=0,started=?,started_by=?,finished=NULL WHERE id=? AND stage NOT IN ('out','done')")
    .bind(t,JSON.stringify({...owner,round:(owner.round||1)+1}),left.keep||null,left.keep?mv.target_name:'',JSON.stringify({...JSON.parse(mv.opts),guests:false,...(talk?{}:{archived:true,anyway:left.state==='full'})}),t,s.uid,mv.id).run();
  check(put.meta.changes===1,T('Bu sırada iptal edildi.','It was cancelled in the meantime.'));
  await audit(db,mv.space,s.uid,J`${talk?'DM':mv.label} · ${T('Baştan taşınıyor · önceki turda '+before+' mesaj taşınmıştı','Started over · '+plural(before,'message')+' had been moved before')}`,mv.id);
}
// D1 dislikes statements that touch very many rows, so a long history is cleared in portions.
async function clear(db,table,id){
  const portion=20000;
  while((await db.prepare(`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE move=? LIMIT ${portion})`).bind(id).run()).meta.changes>=portion);
}

// ── dm ────────────────────────────────────────────────────────────────────
// Direct messages: background transfer of whole conversations, and a preview for hand-picked messages.
// Message text is only ever shown to the person who can already read it in Slack.

async function chosen(env,s,source){
  const entry=await verifiedEntry(s,source);
  check(entry.id&&entry.people&&!entry.channel,T('Bir sohbet seç.','Choose a conversation.'));
  if(entry.group){const access=groupAccess(s,env);check(access.history,access.note)}
  return entry;
}
async function moveDMs(env,s,input){
  checkConsent(input);
  check(Array.isArray(input.sources)&&input.sources.length>0&&input.sources.length<=60,T('En az bir sohbet seç.','Choose at least one conversation.'));
  check(s.canFiles,T('Dosyalar için Slack’te files:read izni gerekli.','Files need the files:read scope in Slack.'));
  const entries=[];
  for(const source of input.sources)entries.push(await chosen(env,s,source));
  // The person's own Slack and ClickUp access is kept encrypted for this work, at most seven days.
  await addGrant(env,s,{source:dmSource,label:'DM',priv:1});
  await wakeFor(env.DB,scopeOf(s),s.uid);
  for(const e of entries){
    const kind=e.self?'self':e.group?'group':'dm';
    const mv=await ensureMove(env.DB,{space:scopeOf(s),kind,source:e.id,actor:s.uid,label:e.label,priv:1},'send');
    await env.DB.prepare("UPDATE mc_moves SET label=?,goal='send',run=1,next=0,code='',fails=0,flag='',opts=?,started=COALESCE(started,?),started_by=?,marker='',stage=CASE WHEN stage='send' THEN stage ELSE 'scan' END WHERE id=? AND until<=?")
      .bind(e.label,JSON.stringify({archive:input.archive===true}),now(),s.uid,mv.id,now()).run();
  }
  await audit(env.DB,scopeOf(s),s.uid,J`${T(entries.length+' özel sohbet için aktarım başlatıldı','Transfer started for '+plural(entries.length,'private conversation'))}${input.archive===true?T(' · izin vermeyenler arşiv olarak',' · people without permission through the archive'):''}`);
  return {count:entries.length};
}

// Receipts belong to the people the transfer started with, so a preview after someone left still knows what moved.
async function placed(env,s,entry,dir){
  const place=placePrivate(s,entry,dir);
  if(entry.self)return place;
  const mv=await env.DB.prepare("SELECT roster FROM mc_moves WHERE space=? AND kind!='channel' AND source=? AND actor=?").bind(scopeOf(s),entry.id,s.uid).first();
  return mv?.roster?{...place,owner:JSON.parse(mv.roster)}:place;
}
const receipts=async(db,keys)=>new Map((await db.prepare('SELECT s.k,s.state,p.miss FROM sent s LEFT JOIN mc_posts p ON p.k=s.k WHERE s.k IN (SELECT value FROM json_each(?))').bind(JSON.stringify(keys)).all()).results.map(r=>[r.k,r]));
const revision=(s,place,row)=>hash(JSON.stringify([s.session,place.owner,place.recipients,row]));
async function preview(env,s,input){
  const db=env.DB,entry=await chosen(env,s,input.source),dir=await directory(env,s),place=await placed(env,s,entry,dir);
  const n=input.remaining,thread=input.parent;
  check(n==='all'||Number.isSafeInteger(n)&&n>0,T('Pozitif bir tam sayı gir.','Enter a positive whole number.'));
  check(!input.before||stamp(input.before),T('Tarih sınırı geçersiz.','Not a valid date limit.'));
  check(!thread||stamp(thread),T('Geçersiz yanıt dizisi.','Not a valid thread.'));
  check(!input.cursor||typeof input.cursor==='string'&&input.cursor.length<1024,T('Geçersiz sayfa.','Not a valid page.'));
  const limit=n==='all'?50:Math.min(50,n);
  const h=await stCall(s.st,thread?'conversations.replies':'conversations.history',{channel:entry.id,limit:thread?50:limit,...(thread?{ts:thread}:{}),
    ...(input.cursor?{cursor:input.cursor}:{}),...(!thread&&input.before?{latest:input.before,inclusive:'false'}:{})});
  check(Array.isArray(h.messages),T('Geçmiş okunamadı.','The history could not be read.'));
  const messages=thread?h.messages.filter(m=>m.ts!==thread&&m.thread_ts===thread):h.messages.slice(0,limit);
  const source={people:dir.names,bots:dir.bots,lang:messageLanguage(env),self:entry.self};
  const list=messages.map(m=>({m,row:item(m,source)})).sort((a,b)=>b.row.ts.localeCompare(a.row.ts));
  const keys=await Promise.all(list.map(x=>receiptKey(place.owner,x.row.ts))),known=await receipts(db,keys);
  const granted=await activeDMs(db,scopeOf(s),Object.keys(entry.people));
  const rows=await Promise.all(list.map(async({m,row},i)=>{
    const was=known.get(keys[i]),left=outstanding(was?.state,row.files,was?.miss),uid=actorOf(m),why=uid===s.uid?'':whyArchive(dir,uid);
    const done=was&&!left.open&&!left.files.length,open=!!left.open;
    const waiting=!entry.self&&uid!==s.uid&&!why&&!granted.has(uid);
    const skip=row.skip||(done?moved:open?T('Gönderim sonucu belirsiz','Delivery result unclear'):waiting?T('Yazar izni bekleniyor · '+row.author,'Waiting for the author’s permission · '+row.author):'');
    return {ts:row.ts,parent:row.parent,author:row.author,skip,done:!!done,open,archive:!!why,
      text:skip?'':row.body,files:skip?[]:left.files.map(f=>({name:f.name,size:f.size,inline:f.inline})),onlyFiles:!!was&&!done&&!open,
      lost:row.lost.map(x=>J`${x.name} · ${lostText[x.why]}`),rev:skip?'':await revision(s,place,row)};
  }));
  const more=!!(h.has_more||h.response_metadata?.next_cursor||messages.length===limit);
  const next=!thread&&rows.length&&more&&(n==='all'||n>rows.length)?rows.at(-1).ts:null;
  check(!next||!input.before||next<input.before,T('Sayfalama ilerlemedi. Yeniden önizle.','The pages did not move on. Open the preview again.'));
  const cursor=thread?h.response_metadata?.next_cursor||'':'';
  check(!cursor||cursor!==input.cursor,T('Yanıt sayfası ilerlemedi.','The page of replies did not move on.'));
  return {rows,next,cursor,recipients:place.recipients,vault:place.mode==='vault',
    threads:thread?[]:messages.filter(m=>m.reply_count>0&&(!m.thread_ts||m.thread_ts===m.ts)).map(m=>m.ts)};
}
const moved=T('Önceden aktarılmış','Already moved');
async function sendPicked(env,s,input){
  check(stamp(input.ts)&&(!input.parent||stamp(input.parent)),T('Geçersiz mesaj.','Not a valid message.'));
  const db=env.DB,entry=await chosen(env,s,input.source),dir=await directory(env,s),place=await placed(env,s,entry,dir);
  check(entry.self||input.share===true,T('Ortak sohbet onayı gerekli.','Confirm that this conversation is shared.'));
  const h=await stCall(s.st,input.parent?'conversations.replies':'conversations.history',{channel:entry.id,...(input.parent?{ts:input.parent,oldest:input.ts}:{oldest:input.ts}),latest:input.ts,inclusive:'true',limit:3});
  const m=h.messages?.find(x=>x.ts===input.ts&&(!input.parent||x.thread_ts===input.parent));
  check(m,T('Kaynak mesaj bulunamadı. Tekrar önizle.','The Slack message was not found. Open the preview again.'));
  const source={people:dir.names,bots:dir.bots,lang:messageLanguage(env),self:entry.self,origin:place.mode==='vault'&&entry.group||entry.group&&place.ids.length===2?entry.label:''};
  check(input.rev===await revision(s,place,item(m,source)),T('Mesaj önizlemeden sonra değişti. Tekrar önizle.','The message changed after the preview. Open the preview again.'));
  const target=await openPrivate(db,s,place,entry,source.lang);
  const job={db,reader:s.st,workspace:s.workspace,target:target.id,owner:place.owner,source,
    parentID:async ts=>(await db.prepare('SELECT msg FROM mc_posts WHERE k=?').bind(await receiptKey(place.owner,ts)).first())?.msg||''};
  const r=await deliver(job,m,async()=>{
    const uid=actorOf(m);
    if(uid===s.uid)return {uid,ct:s.ct,click:s.click};
    if(whyArchive(dir,uid))return {uid:s.uid,ct:s.ct,click:s.click,archive:true};
    const w=await dmWriter(env,scopeOf(s),dir.people.get(uid));
    if(!w)throw new Stop(J`${T('Yazar izni yok veya süresi dolmuş','There is no permission from the author, or it has expired')} · ${entry.people[uid]||uid}.`);
    return w;
  });
  return {state:r.state,old:!!r.old,status:r.state==='ok'?(r.old?moved:r.note?T('Gönderildi. ClickUp’ta bir göz at.','Sent. Have a look at it in ClickUp.'):T('Gönderildi ve doğrulandı','Sent and verified'))
    :r.state==='skip'?T('Atlandı','Skipped'):r.note==='unsure'?T('Sonuç belirsiz. ClickUp’a bak ve aşağıdan seç.','The result is unclear. Look in ClickUp and choose below.'):J`${T('Eksik aktarıldı','Incomplete')} · ${noteDetail(r.note)}`,open:r.note==='unsure'};
}
async function settlePicked(env,s,input){
  check(stamp(input.ts)&&['seen','resend'].includes(input.how),T('Geçersiz seçim.','Not a valid choice.'));
  const entry=await chosen(env,s,input.source),place=await placed(env,s,entry,await directory(env,s));
  await decide(env.DB,place.owner,input.ts,input.how);
  return {ok:true};
}

// ── board ─────────────────────────────────────────────────────────────────
// What each person sees. Everybody gets their own work, administrators get channel transfers, and
// only the migration owner gets the views that cut across people. No view contains message text.

// A channel permission covers an author when it is active, matches the channel's visibility and reaches the last message.
const covered="EXISTS(SELECT 1 FROM mc_jobs g WHERE g.space=m.space AND g.source=m.source AND g.actor=a.actor AND g.priv=m.priv AND g.secret IS NOT NULL AND g.expiry>? AND (g.terms>=2 OR g.cutoff>a.last))";
// The owner opened the channel with this author's access.
const opened="EXISTS(SELECT 1 FROM mc_jobs g WHERE g.space=m.space AND g.source=m.source AND g.actor=a.actor AND g.flag='lent' AND g.secret IS NOT NULL AND g.expiry>?)";
// The migration owner allowed the channel on behalf of this author, who is connected.
const answered=`(${mayAnswer} AND ${connected})`,notHeld="COALESCE(json_extract(m.stats,'$.held'),0)=0";
// The channels in the lists of private channels that members shared with the owner.
const named="mc_index a,json_each(a.items) e JOIN mc_moves m ON m.space=a.space AND m.kind='channel' AND m.source=json_extract(e.value,'$.id')";
// Who is asked to allow a channel: authors whose waiting messages no permission covers and, once nobody's permission can
// read the channel, everyone whose own ran out or was given under earlier terms, and its members if the owner asked for it.
// Whoever withdrew theirs is left alone, and nobody is asked for a channel that is held back until an administrator decides.
const mustAllow=one=>`(SELECT a.actor,m.source,m.label,m.priv,a.pending FROM mc_authors a JOIN mc_moves m ON m.id=a.move
    WHERE m.space=?${one?' AND a.actor=?':''} AND m.kind='channel' AND m.stage!='out' AND ${notHeld} AND a.pending>0 AND a.why='' AND NOT ${covered} AND NOT ${answered}
  UNION ALL SELECT g.actor,m.source,m.label,m.priv,0 FROM mc_jobs g JOIN mc_moves m ON m.space=g.space AND m.source=g.source
    WHERE g.space=?${one?' AND g.actor=?':''} AND m.kind='channel' AND m.code='reader' AND (g.flag='expired' OR g.secret IS NOT NULL AND (g.terms<2 OR g.expiry<=?))
  UNION ALL SELECT a.actor,m.source,m.label,m.priv,0 FROM ${named} WHERE a.space=?${one?' AND a.actor=?':''} AND a.seen>? AND m.code='reader' AND json_extract(m.opts,'$.open')=1 AND NOT ${refused})`;
const known=({part,begun,held,...stats})=>stats;   // without notes the engine keeps for itself
const view=m=>({id:m.id,kind:m.kind,source:m.source,label:m.label,priv:!!m.priv,target:m.target_name||'',stage:m.stage,goal:m.goal,run:!!m.run,busy:m.until>now(),code:m.code,flag:unpacked(m.flag),next:m.next,
  stats:known(JSON.parse(m.stats)),opts:JSON.parse(m.opts),started:m.started,updated:m.updated,finished:m.finished});
// Who wrote the last messages of a channel, and when. The scan recorded both, so nothing is read from Slack for this.
const lastFive=`(SELECT json_group_array(json_array(ts,name,app)) FROM (SELECT i.ts ts,COALESCE(a.label,i.actor) name,COALESCE(a.why='bot',0) app
    FROM mc_items i LEFT JOIN mc_authors a ON a.move=i.move AND a.actor=i.actor
    WHERE i.move=m.id AND NOT(i.state='skip' AND i.note='system') ORDER BY i.ts DESC LIMIT 5))`;
const newestFirst=rows=>JSON.parse(rows).sort((a,b)=>a[0]<b[0]?1:-1).map(([ts,name,app])=>({at:Math.floor(ts),name,app:!!app}));
// "full" adds the authors and the last messages of every channel. An open page polls without them and keeps the last ones.
async function board(env,s,full=true){
  const db=env.DB,space=scopeOf(s),isAdmin=admin(s,env),isOwner=owner(s,env),t=now();
  // The name of a private channel that the owner added is known from a member who shared it with the owner. Other
  // administrators see the channel once a member allowed it.
  const allowedOnce="(m.priv=0 OR ?=1 OR json_extract(m.stats,'$.total')>0 OR EXISTS(SELECT 1 FROM mc_jobs g WHERE g.space=m.space AND g.source=m.source AND g.cutoff IS NOT NULL))";
  const [jobs,moves,needs,spoken,rules,authors,recent,members,index,hours]=(await db.batch([
    db.prepare('SELECT id,source,label,priv,expiry,terms,flag,updated,secret IS NOT NULL AND expiry>? AS active FROM mc_jobs WHERE space=? AND actor=? AND (secret IS NOT NULL OR updated>?) ORDER BY updated DESC,rowid DESC').bind(t,space,s.uid,t-WEEK),
    db.prepare("SELECT * FROM mc_moves m WHERE space=? AND (actor=? OR kind='channel' AND (?=1 AND "+allowedOnce+" OR EXISTS(SELECT 1 FROM mc_jobs g WHERE g.space=m.space AND g.source=m.source AND g.actor=? AND g.secret IS NOT NULL AND g.expiry>?))) ORDER BY label").bind(space,s.uid,Number(isAdmin),Number(isOwner),s.uid,t),
    db.prepare('SELECT source,label,priv,MAX(pending) pending FROM '+mustAllow(true)+' GROUP BY source ORDER BY label').bind(space,s.uid,t,t,t,space,s.uid,t,space,s.uid,t-WEEK),
    db.prepare(`SELECT m.* FROM mc_authors a JOIN mc_moves m ON m.id=a.move WHERE m.space=? AND a.actor=? AND a.why='' AND m.kind='channel' AND m.stage!='out' AND ${notHeld} AND NOT ${covered} AND ${answered} ORDER BY m.label`).bind(space,s.uid,t,t,t),
    db.prepare("SELECT k FROM mc_meta WHERE k IN ('behalf','apart-'||?)").bind(s.uid),
    db.prepare(`SELECT a.move,a.actor,a.label,a.why,a.pending,${covered} AS granted,${opened} AS opened,${mayAnswer} AS lent,${connected} AS linked,${refused} AS no FROM mc_authors a JOIN mc_moves m ON m.id=a.move WHERE m.space=? AND m.kind='channel' AND a.pending>0 AND ?=1 ORDER BY a.pending DESC`).bind(t,t,t,t,space,Number(isAdmin&&full)),
    db.prepare('SELECT m.id move,'+lastFive+" list FROM mc_moves m WHERE m.space=? AND m.kind='channel' AND ?=1").bind(space,Number(isAdmin&&full)),
    db.prepare(`SELECT m.id move,a.email FROM ${named} WHERE a.space=? AND a.seen>? AND m.code='reader' AND ?=1 ORDER BY a.email`).bind(space,t-WEEK,Number(isOwner&&full)),
    db.prepare('SELECT items,seen FROM mc_index WHERE space=? AND actor=? AND seen>?').bind(space,s.uid,t-WEEK),
    db.prepare('SELECT hour,sent FROM mc_hours WHERE space=? AND hour>? AND ?=1 ORDER BY hour').bind(space,Math.floor(t/3600)-48,Number(isAdmin))
  ])).map(r=>r.results);
  const by=new Map(),last=new Map(recent.map(r=>[r.move,newestFirst(r.list)]));
  for(const a of authors){
    if(!by.has(a.move))by.set(a.move,[]);
    // Whether somebody is connected or withdrew this channel. It is for the owner, who may answer for the connected ones.
    const tie=a.no?'no':a.linked?'on':'off';
    by.get(a.move).push({name:a.label,n:a.pending,why:a.why,tie:isOwner?tie:'',state:a.why==='bot'?'bot':a.why?'archive':a.granted?a.opened?'lent':'ok':a.lent&&tie==='on'?'lent':'wait'});
  }
  // A channel the owner opened with this person's access is listed with the ones allowed on their behalf.
  const lent=jobs.filter(j=>j.active&&j.flag==='lent'),mine=jobs.filter(j=>j.source!==dmSource&&!['lent','ended'].includes(j.flag)),progress=new Map(moves.filter(m=>m.kind==='channel').map(m=>[m.source,view(m)]));
  const wanted=await signEntries(s,needs.map(n=>({id:n.source,label:n.label,channel:true,private:!!n.priv,archived:false,shared:false})));
  return {now:t,full,admin:isAdmin,owner:isOwner,ownerSet:!!ownerEmail(env),
    grants:mine.map(j=>({id:j.id,source:j.source,label:j.label,priv:!!j.priv,expiry:j.expiry,active:!!j.active,old:j.terms<2,flag:j.flag,move:j.active&&progress.has(j.source)?brief(progress.get(j.source)):null})),
    needs:wanted.map((x,i)=>({...x,n:needs[i].pending})),
    behalf:rules.some(r=>r.k==='behalf'),apart:rules.some(r=>r.k!=='behalf'),spoken:[...spoken.map(m=>({source:m.source,label:m.label,reads:false,move:brief(view(m))})),...lent.filter(j=>progress.has(j.source)).map(j=>({source:j.source,label:j.label,reads:true,move:brief(progress.get(j.source))}))].sort(byLabel),
    dm:jobs.find(j=>j.source===dmSource&&j.active)||null,
    dms:moves.filter(m=>m.kind!=='channel'&&m.stage!=='out').map(m=>({...view(m),vault:!!JSON.parse(m.roster||'{}').vault})),
    cancelled:moves.filter(m=>m.kind!=='channel'&&m.stage==='out').map(m=>({source:m.source,ok:JSON.parse(m.stats).ok||0})),   // can be chosen again
    channels:isAdmin?moves.filter(m=>m.kind==='channel').map(m=>({...view(m),authors:by.get(m.id)||[],recent:last.get(m.id)||[],members:members.filter(x=>x.move===m.id).map(x=>x.email)})):[],
    index:index[0]?{count:JSON.parse(index[0].items).length,until:index[0].seen+WEEK}:null,
    hours:hours.map(r=>[r.hour,r.sent]),
    health:isAdmin?{cron:Number(await getMeta(db,'cron')||0),every:Number(await getMeta(db,'every')||0)}:null};
}
const brief=m=>({stage:m.stage,goal:m.goal,code:m.code,run:m.run,stats:{total:m.stats.total,ok:m.stats.ok,left:m.stats.left}});

async function people(env,s){
  const db=env.DB,space=scopeOf(s),t=now(),dir=await directory(env,s,true);
  const [logins,dm,needs,moves]=(await db.batch([
    db.prepare('SELECT actor,MAX(expires) until FROM mc_login WHERE space=? AND expires>? GROUP BY actor').bind(space,t),
    db.prepare('SELECT actor,expires until FROM mc_dm_grants WHERE space=? AND expires>?').bind(space,t),
    db.prepare('SELECT actor,label,MAX(pending) pending FROM '+mustAllow(false)+' GROUP BY actor,source ORDER BY 3 DESC').bind(space,t,t,t,space,t,space,t-WEEK),
    db.prepare("SELECT actor,COUNT(*) n,SUM(stage='done') done,SUM(COALESCE(json_extract(stats,'$.ok'),0)) ok,SUM(COALESCE(json_extract(stats,'$.left'),0)) rest,SUM(COALESCE(json_extract(stats,'$.fix'),0)) fix FROM mc_moves WHERE space=? AND kind!='channel' AND stage!='out' GROUP BY actor").bind(space)
  ])).map(r=>r.results);
  const map=rows=>new Map(rows.map(r=>[r.actor,r])),a=map(logins),b=map(dm),c=map(moves),want=new Map();
  for(const n of needs)want.set(n.actor,[...(want.get(n.actor)||[]),n]);
  return {people:[...dir.people.values()].filter(p=>p.active&&!p.bot&&!p.outside&&allowed(env,p.email)).map(p=>{
    const m=c.get(p.uid);
    return {label:p.name,email:p.email,click:!!p.click,login:a.get(p.uid)?.until||0,dm:b.get(p.uid)?.until||0,needs:(want.get(p.uid)||[]).map(n=>n.label),reads:(want.get(p.uid)||[]).filter(n=>!n.pending).map(n=>n.label),dms:m?{n:m.n,done:m.done,ok:m.ok,left:m.rest,fix:m.fix}:null};
  }).sort(byLabel)};
}
async function events(env,s,input){
  const before=Number.isSafeInteger(input.before)?input.before:Number.MAX_SAFE_INTEGER,level=['audit','info','warn','error'].includes(input.level)?input.level:'';
  const rows=(await env.DB.prepare('SELECT id,at,level,actor,code,text FROM mc_events WHERE space=? AND id<?'+(level?' AND level=?':'')+' ORDER BY id DESC LIMIT 100').bind(scopeOf(s),before,...(level?[level]:[])).all()).results;
  let names={};
  if(rows.some(r=>r.actor))try{names=(await directory(env,s)).names}catch{}
  return {events:rows.map(({actor,text,...r})=>({...r,text:unpacked(text),who:actor?names[actor]||actor:''})),next:rows.length===100?rows.at(-1).id:null};
}
// Slack channels nobody has allowed yet. Private ones appear only when the owner is a member or a member shared their list.
async function coverage(env,s){
  const db=env.DB,space=scopeOf(s),t=now();
  const listed=new Set((await db.prepare("SELECT source FROM mc_moves WHERE space=? AND kind='channel'").bind(space).all()).results.map(r=>r.source));
  const list=new Map((await listChannels(s)).map(c=>[c.id,{...c,mine:true,contacts:[]}]));
  for(const r of (await db.prepare('SELECT email,items FROM mc_index WHERE space=? AND seen>?').bind(space,t-WEEK).all()).results){
    if(!allowed(env,r.email))continue;
    for(const c of JSON.parse(r.items)){
      if(!list.has(c.id))list.set(c.id,{id:c.id,label:c.label,channel:true,private:true,archived:!!c.archived,shared:false,mine:false,contacts:[]});
      list.get(c.id).contacts.push(r.email);
    }
  }
  const able=await openable(db,space);
  const open=[...list.values()].filter(c=>!listed.has(c.id)).sort(byLabel),signed=await signEntries(s,open.map(({mine,contacts,...c})=>c));
  // Some of them were moved another way. Without an answer from ClickUp the list simply does not say so.
  const twins=new Set((await chatChannels(s).catch(()=>[])).map(c=>plainName(c.name)).filter(Boolean));
  return {channels:open.map((c,i)=>({label:c.label,private:c.private,archived:c.archived,shared:c.shared,contacts:c.contacts,mine:c.mine,able:!c.mine&&able.has(c.id),twin:twins.has(plainName(c.label)),source:signed[i]}))};
}
async function shareIndex(env,s){
  const data=await privateIndex(s),body=JSON.stringify(data);
  check(body.length<1500000,T('Liste tek kayıt için çok büyük.','The list is too large for one record.'));
  await env.DB.prepare('INSERT OR REPLACE INTO mc_index(space,actor,email,items,seen) VALUES(?,?,?,?,?)').bind(scopeOf(s),s.uid,s.email,body,now()).run();
  return {count:data.length};
}

// Messages that did not arrive, or arrived and deserve a glance. Slack opens the link only for people who may read it.
async function issues(env,s,id){
  const mv=await moveFor(env.DB,s,id,owner(s,env));
  const rows=(await env.DB.prepare(`SELECT i.ts,i.root,i.state,i.note,COALESCE(a.label,i.actor) name FROM mc_items i LEFT JOIN mc_authors a ON a.move=i.move AND a.actor=i.actor
    WHERE i.move=? AND (i.state='fix' OR i.state='ok' AND i.note!='' OR i.state='skip' AND i.note NOT IN ('system','bot')) ORDER BY i.state='fix' DESC,i.ts LIMIT 300`).bind(mv.id).all()).results;
  let site='';
  try{const u=new URL((await stCall(s.st,'auth.test')).url);if(u.protocol==='https:'&&u.hostname.endsWith('.slack.com'))site=u.origin}catch{}
  return {rows:rows.map(r=>{
    return {ts:r.ts,name:r.name,state:r.state,code:r.note.split('|')[0],detail:noteDetail(r.note),
      link:site?site+'/archives/'+mv.source+'/p'+r.ts.replace('.','')+(r.root!==r.ts?'?thread_ts='+r.root+'&cid='+mv.source:''):''};
  }),why:JSON.parse(mv.stats).why||{}};
}
async function resolve(env,s,input){
  const db=env.DB,mv=await moveFor(db,s,input.id,owner(s,env));
  check(stamp(input.ts),T('Geçersiz mesaj.','Not a valid message.'));
  const keep=ownerOf(mv,s);
  const put=(state,note='')=>db.prepare('UPDATE mc_items SET state=?,note=?,tries=0 WHERE move=? AND ts=?').bind(state,note,mv.id,input.ts).run();
  if(input.how==='seen'){await decide(db,keep,input.ts,'seen');await put('ok')}
  else if(input.how==='leave')await put('skip','left-out');
  else if(input.how==='retry'||input.how==='resend'){
    if(input.how==='resend')await decide(db,keep,input.ts,'resend');
    await put('new');
    await requeue(db,mv.id);
  }else check(false,T('Geçersiz seçim.','Not a valid choice.'));
  await tally(db,mv);
  await audit(db,mv.space,s.uid,J`${mv.kind==='channel'?mv.label:'DM'} · ${T('Bir mesaj için karar','Decision for one message')} · ${{seen:T('ClickUp’ta görüldü','seen in ClickUp'),leave:T('taşınmayacak','stays in Slack'),retry:T('yeniden denenecek','tried again'),resend:T('yeniden gönderilecek','sent again')}[input.how]}`,mv.id);
  return {ok:true};
}

// ── page ──────────────────────────────────────────────────────────────────
// The interface is one self-contained document. The build script puts the files from src/ui here.
const picture=svg=>'data:image/svg+xml;base64,'+btoa(svg);
// Browser tab: a bubble on each side, in the colours of the two worlds.
const icon=picture('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><linearGradient id="a"><stop stop-color="#6647f0"/><stop offset="1" stop-color="#0091ff"/></linearGradient><path fill="#e01e5a" d="M1 7a5 5 0 0 1 5-5h11a5 5 0 0 1 5 5v2h-6a7 7 0 0 0-7 7v2H1z"/><path fill="url(#a)" d="M12 17a5 5 0 0 1 5-5h9a5 5 0 0 1 5 5v13H17a5 5 0 0 1-5-5z"/></svg>');
const parts={
  shell:`<!doctype html>
<html lang="{{lang}}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{{name}} · Slack → ClickUp</title>
<link rel="icon" href="{{icon}}">
<style nonce="{{nonce}}">
{{fonts}}
{{style}}
</style></head>
<body>
<header class="head" id="head"><div class="tide" aria-hidden="true"><i class="wave c"></i><i class="wave b"></i><i class="wave a"></i><b class="shore"></b></div><div class="inner">
<div class="brand" {{own}}><img id="companyLogo" {{logo}} alt="{{alt}}" referrerpolicy="no-referrer"><strong>{{name}}</strong><span>Migration Center</span></div>
<nav id="nav"></nav>
<div id="account"></div>
</div></header>
<main id="main"></main>
<footer class="foot"><p id="note"></p><div id="motion"></div><p>v{{version}}</p></footer>
<dialog id="box" aria-labelledby="boxTitle"></dialog>
<div id="toasts" role="status" aria-live="polite"></div>
<noscript><p class="quiet">Bu sayfa için JavaScript gerekli. This page needs JavaScript.</p></noscript>
<script type="module" nonce="{{nonce}}">
{{script}}
</script>
</body></html>`,
  fonts:`/* Funnel Sans and Funnel Display, Copyright 2023 The Funnel Project Authors (https://github.com/Dicotype/Funnel).
   SIL Open Font License 1.1, see OFL.txt. Reduced to European Latin and embedded, so no page view reaches a font host. */
@font-face{font-family:"Center Sans";font-weight:400 700;font-display:swap;unicode-range:U+20-7E,U+A0-AC,U+AE-B4,U+B6-FF,U+102,U+131,U+152-153,U+2013-2014,U+2018-201A,U+201C-201E,U+2022,U+2026,U+2039-203A,U+20AC,U+2122,U+2212;src:url(data:font/woff2;base64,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) format("woff2")}
@font-face{font-family:"Center Sans";font-weight:400 700;font-display:swap;unicode-range:U+20,U+41,U+A0,U+C1,U+100-107,U+10A-113,U+116-11B,U+11E-123,U+126-127,U+12A-12B,U+12E-130,U+132-133,U+136-137,U+139-13E,U+141-148,U+14A-14D,U+150-151,U+154-15B,U+15E-161,U+164-165,U+16A-17E,U+218-21B;src:url(data:font/woff2;base64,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) format("woff2")}
@font-face{font-family:"Center Display";font-weight:500 700;font-display:swap;unicode-range:U+20-7E,U+A0-AC,U+AE-B4,U+B6-FF,U+102,U+131,U+152-153,U+2013-2014,U+2018-201A,U+201C-201E,U+2022,U+2026,U+2039-203A,U+20AC,U+2122,U+2212;src:url(data:font/woff2;base64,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) format("woff2")}
@font-face{font-family:"Center Display";font-weight:500 700;font-display:swap;unicode-range:U+20,U+41,U+A0,U+C1,U+100-107,U+10A-113,U+116-11B,U+11E-123,U+126-127,U+12A-12B,U+12E-130,U+132-133,U+136-137,U+139-13E,U+141-148,U+14A-14D,U+150-151,U+154-15B,U+15E-161,U+164-165,U+16A-17E,U+218-21B;src:url(data:font/woff2;base64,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) format("woff2")}`,
  style:`/* Two worlds. Whatever is still in Slack wears Slack's aubergine and its four flat colours, and each of the
   four says what the conversation waits for. Whatever has arrived wears ClickUp's two gradients. A wavy
   line between them stands where the migration stands. The company's own colour belongs to the buttons
   and links that move things forward. */
@property --f{syntax:"<number>";inherits:true;initial-value:1.08}
:root{
  color-scheme:light;
  --accent:{{accent}};--on:{{ink}};--mark:var(--accent);--link:var(--accent);--tint:#f0f1f4;
  --aubergine:#4a154b;--sky:#36c5f0;--green:#2eb67d;--yellow:#ecb22e;--berry:#e01e5a;
  --violet:#6647f0;--azure:#0768c8;--blue:#0091ff;--magenta:#c800be;--pink:#ff02f0;--orange:#f76808;
  --arrived:linear-gradient(100deg,var(--violet),var(--azure));--bright:linear-gradient(90deg,var(--violet),var(--blue));--glance:linear-gradient(100deg,var(--pink),var(--orange));
  --ink:#000;--soft:#5b5560;--line:#e8e1ea;--wash:#f6f2f7;--grey:#8d8492;
  --sans:"Center Sans",system-ui,-apple-system,"Segoe UI",sans-serif;--display:"Center Display","Center Sans",system-ui,-apple-system,"Segoe UI",sans-serif;
  --gutter:max(20px,calc((100vw - 1160px)/2));--bar:68px;
  --ease:cubic-bezier(.3,.7,.2,1);--spring:cubic-bezier(.3,1.5,.5,1);
  /* Chat bubbles: the sharp corner points left while a conversation is in Slack, right once it is in ClickUp */
  --theirs:30% 30% 30% 7%/36% 36% 36% 9%;--ours:30% 30% 7% 30%/36% 36% 9% 36%;
}
:is(.head,.stage,.bay){transition:--f 1.8s var(--ease)}
/* Any company colour works: marks and links are darkened just enough to stay readable on white. */
@supports(color:oklch(from red l c h)){
  :root{--mark:oklch(from var(--accent) min(l,.64) c h);--link:oklch(from var(--accent) min(l,.5) c h);--tint:oklch(from var(--accent) .965 min(c,.022) h)}
}
/* The states: colour, ink on it, light ground, dark text on that ground, sign */
[data-s]{--c:#fff;--o:var(--grey);--t:var(--wash);--d:var(--soft);--g:var(--g-out)}
[data-s=scan]{--c:var(--sky);--o:#000;--t:#e6f7fd;--d:#075f7b;--g:var(--g-scan)}
[data-s=ready]{--c:var(--green);--o:#000;--t:#e5f6ef;--d:#0a5f3f;--g:var(--g-ready)}
[data-s=wait]{--c:var(--yellow);--o:#000;--t:#fdf4dd;--d:#6b4700;--g:var(--g-wait)}
[data-s=stop]{--c:var(--berry);--o:#fff;--t:#fdebf1;--d:#a11141;--g:var(--g-stop)}
[data-s=paused]{--c:#8e5f90;--o:#fff;--t:#f4edf5;--d:#6b3f6d;--g:var(--g-paused)}
[data-s=move]{--c:linear-gradient(90deg,#1fa6da,var(--violet));--o:#fff;--t:#ebf0fe;--d:#3b33b4;--g:var(--g-move)}
[data-s=done]{--c:var(--arrived);--o:#fff;--t:#efecfe;--d:#4a34c4;--g:var(--g-done)}
[data-s=look]{--c:var(--glance);--o:#000;--t:#ffecf6;--d:#9b0f78;--g:var(--g-look)}
[data-s=held]{--c:#5a6472;--o:#fff;--t:#eff1f4;--d:#434c59;--g:var(--g-held)}
:root{
  --g-scan:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20' fill='none' stroke='%23000' stroke-width='2.6' stroke-linecap='round'%3E%3Ccircle cx='8.8' cy='8.8' r='4.9'/%3E%3Cpath d='m12.6 12.6 4 4'/%3E%3C/svg%3E");
  --g-ready:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20'%3E%3Cpath d='M6 4.6v10.8c0 1 1.1 1.6 2 1l8.2-5.4c.7-.5.7-1.5 0-2L8 3.6c-.9-.6-2 0-2 1Z'/%3E%3C/svg%3E");
  --g-wait:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20' fill='none' stroke='%23000' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='10' cy='10' r='7'/%3E%3Cpath d='M10 6v4l2.6 1.6'/%3E%3C/svg%3E");
  --g-stop:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20' fill='none' stroke='%23000' stroke-width='3.2' stroke-linecap='round'%3E%3Cpath d='M10 3.8v7M10 16.2h.01'/%3E%3C/svg%3E");
  --g-paused:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20'%3E%3Cpath d='M5.5 4h3.2v12H5.5zM11.3 4h3.2v12h-3.2z'/%3E%3C/svg%3E");
  --g-move:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20' fill='none' stroke='%23000' stroke-width='2.7' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M3.5 10h13M11 4.5l5.5 5.5-5.5 5.5'/%3E%3C/svg%3E");
  --g-done:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20' fill='none' stroke='%23000' stroke-width='3' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m4 10.6 4 4 8-9'/%3E%3C/svg%3E");
  --g-look:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20' fill='none' stroke='%23000' stroke-width='2.2' stroke-linejoin='round'%3E%3Cpath d='M2.5 10S5.3 4.8 10 4.8 17.5 10 17.5 10 14.7 15.2 10 15.2 2.5 10 2.5 10Z'/%3E%3Ccircle cx='10' cy='10' r='2'/%3E%3C/svg%3E");
  --g-held:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20' fill='none' stroke='%23000' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M3.4 4.6h13.2v3.6H3.4zM5 8.4v7.2h10V8.4M8.6 11.6h2.8'/%3E%3C/svg%3E");
  --g-out:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20' fill='none' stroke='%23000' stroke-width='2.6' stroke-linecap='round'%3E%3Cpath d='M5.5 10h9'/%3E%3C/svg%3E");
}
*{box-sizing:border-box}
[hidden]{display:none!important}
html{scroll-padding-top:92px}
body{margin:0;min-height:100vh;display:flex;flex-direction:column;background:#fff;color:var(--ink);font:400 15px/1.5 var(--sans);-webkit-font-smoothing:antialiased;overflow-wrap:anywhere}
h1,h2,h3,p,ul,ol,dl,dd,figure{margin:0;padding:0}
ul,ol{list-style:none}
h1,h2{font-family:var(--display);text-wrap:balance}
h1{font-size:clamp(34px,4.8vw,60px);line-height:1.04;font-weight:640;letter-spacing:-.024em;max-width:22ch}
h2{display:flex;align-items:center;gap:10px;font-size:24px;line-height:1.2;font-weight:620;letter-spacing:-.014em}
h3{font-size:15px;font-weight:620}
strong,b{font-weight:600}
button,input,select,textarea{font:inherit;color:inherit}
button{cursor:pointer}
a{color:var(--link)}
:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
:is(.head,.stage,.bay) :focus-visible{outline-color:#fff}
.icon{width:18px;height:18px;flex:none;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round;transition:transform .2s}
.icon.up{transform:rotate(180deg)}
.quiet,.hint{color:var(--soft)}
.quiet{padding:14px 0}
.lead{font-size:18px;line-height:1.45;max-width:60ch;text-wrap:pretty}

/* The tide: Slack's ground, three waves, ClickUp's shore. The header and the stage each have one, and both
   follow --f, the place of the line from 0 (left) to 1 (right). */
.tide{position:absolute;inset:0;z-index:-1;overflow:hidden;background:var(--aubergine);border-radius:inherit}
.wave{position:absolute;top:calc(var(--tile)*-1 - var(--under,0px));bottom:0;width:96px;animation:ripple linear infinite,sway ease-in-out infinite alternate;will-change:transform}
.wave.c{--tile:400px;left:calc(var(--f)*100% - 74px);background:#d91b56;-webkit-mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='96' height='400'%3E%3Cpath d='M24 0c26 70 22 140 0 200s-26 130 0 200h72V0Z'/%3E%3C/svg%3E") repeat-y;mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='96' height='400'%3E%3Cpath d='M24 0c26 70 22 140 0 200s-26 130 0 200h72V0Z'/%3E%3C/svg%3E") repeat-y;animation-duration:19s,9s}
.wave.b{--tile:320px;left:calc(var(--f)*100% - 48px);background:var(--magenta);-webkit-mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='96' height='320'%3E%3Cpath d='M22 0c20 50 18 110 0 160s-20 110 0 160h74V0Z'/%3E%3C/svg%3E") repeat-y;mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='96' height='320'%3E%3Cpath d='M22 0c20 50 18 110 0 160s-20 110 0 160h74V0Z'/%3E%3C/svg%3E") repeat-y;animation-duration:14s,7s;animation-direction:reverse,alternate}
.wave.a{--tile:240px;left:calc(var(--f)*100% - 20px);background:var(--violet);-webkit-mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='96' height='240'%3E%3Cpath d='M20 0c16 40 16 80 0 120s-16 80 0 120h76V0Z'/%3E%3C/svg%3E") repeat-y;mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='96' height='240'%3E%3Cpath d='M20 0c16 40 16 80 0 120s-16 80 0 120h76V0Z'/%3E%3C/svg%3E") repeat-y;animation-duration:9s,5s}
@keyframes ripple{to{transform:translateY(var(--tile))}}
@keyframes sway{from{translate:-6px}to{translate:6px}}
.shore{position:absolute;inset:0 0 0 calc(var(--f)*100% + 66px);background:linear-gradient(90deg,var(--violet),#3b57e4 55%,var(--azure))}
.glow{position:absolute;inset:auto 0 0 calc(var(--f)*100% + 66px);height:min(240px,46%);background:radial-gradient(420px 90% at 0 100%,#ff02f04d,transparent),radial-gradient(560px 90% at 100% 100%,#0091ff2e,transparent);-webkit-mask:linear-gradient(90deg,transparent,#000 90px);mask:linear-gradient(90deg,transparent,#000 90px)}
.ghosts{position:absolute;inset:0;-webkit-mask:linear-gradient(transparent,#000 90px);mask:linear-gradient(transparent,#000 90px)}
.ghost{position:absolute;left:-30%;top:var(--y);width:var(--size);aspect-ratio:1.18;border-radius:var(--theirs);background:#fff;opacity:.04;animation:drift var(--t) var(--at) linear infinite,bob 8s ease-in-out infinite alternate}
@keyframes drift{to{transform:translateX(150vw)}}
@keyframes bob{from{translate:0 -10px;rotate:-6deg}to{translate:0 12px;rotate:5deg}}

/* Frame */
.head{position:sticky;top:0;z-index:5;color:#fff}
.head .inner{display:flex;align-items:center;gap:26px;min-height:68px;padding:0 var(--gutter)}
.brand{display:flex;align-items:center;gap:11px;font-size:17px;min-width:0}
.brand strong{font-family:var(--display);letter-spacing:-.01em;white-space:nowrap}
.brand img{box-sizing:content-box;max-width:150px;height:28px;padding:7px 12px;border-radius:12px 12px 12px 3px;background:#fff;object-fit:contain}
/* A logo usually spells the name already, so it takes its place. data-own: no company name is set, the product's name is enough once. */
.brand img:not([hidden])~strong,.brand[data-own] img[hidden]~span{display:none}
.brand span{font-size:14px;white-space:nowrap}
.brand strong+span{padding-left:11px;border-left:1px solid #ffffff59}
#nav{position:relative;display:flex;gap:2px;margin-left:auto}
#nav:before{content:"";position:absolute;left:0;top:0;width:var(--wide,0);height:100%;border-radius:19px;background:#fff;transform:translateX(var(--at,0));transition:transform .45s var(--ease),width .45s var(--ease)}
#nav a{position:relative;display:flex;align-items:center;gap:7px;min-height:38px;padding:0 13px;border-radius:19px;color:#fff;text-decoration:none;font-weight:550;white-space:nowrap;transition:color .25s,background-color .15s}
#nav a:hover{background:#00000026}
#nav a[aria-current]{background:none;color:var(--aubergine)}
#nav .dot{min-width:20px;padding:0 6px;border-radius:10px;background:var(--berry);color:#fff;font-size:12px;line-height:20px;text-align:center}
#nav:empty{display:none}
#nav:empty+#account{margin-left:auto}
#account{display:flex;align-items:center;gap:12px;font-size:13.5px;min-width:0}
#account span{max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
:is(.head,.stage) .btn:not(.main){border-color:#ffffff73;background:#0000001f;color:#fff}
:is(.head,.stage) .btn:not(.main):hover:not(:disabled){border-color:#fff;background:#0000003d}
#account .btn{min-height:36px;padding:0 13px}
#account .btn.plain{padding:0 8px;margin-inline:-8px;border-color:transparent;background:none;font-weight:550}
main{flex:1;width:100%;padding:0 var(--gutter) 80px}
.foot{display:flex;flex-wrap:wrap;align-items:center;gap:6px 22px;padding:16px var(--gutter);border-top:1px solid var(--line);color:var(--soft);font-size:13px}
.foot #note{margin-right:auto}
section{margin-top:56px}
section>h2+*{margin-top:14px}
section>.hint{max-width:76ch}
section>.hint+*,.rows+.hint{margin-top:16px}

/* The stage every page opens on */
.stage{position:relative;isolation:isolate;overflow-x:clip;--under:var(--bar);margin-inline:calc(var(--gutter)*-1);padding:34px var(--gutter) 48px;color:#fff}
.stage+section{margin-top:40px}
.stage+.notice{margin-top:24px}
.top{display:grid;gap:14px}
.top>*{animation:enter .55s var(--ease) backwards}
.top>:nth-child(2){animation-delay:.07s}
.top>:nth-child(3){animation-delay:.14s}
@keyframes enter{from{opacity:0;transform:translateY(16px)}}
.actions{display:flex;flex-wrap:wrap;gap:10px;margin-top:8px}
.actions:empty{display:none}
.stage .btn.main{background:#fff;border-color:#fff;color:var(--aubergine)}
.stage .btn.main:hover:not(:disabled){background:#fff}
@media(min-width:1000px){
  .top.wide{grid-template-columns:minmax(0,1fr) auto;column-gap:40px}
  .top.wide>:not(.actions){grid-column:1}
  .top.wide .actions{grid-column:2;grid-row:1/3;align-self:end;justify-content:flex-end;max-width:520px}
}
.party{position:absolute;inset:0 0 0 58%;z-index:-1;overflow:hidden;pointer-events:none}
.party i:nth-child(6n+1){--c:var(--sky)}.party i:nth-child(6n+2){--c:var(--green)}.party i:nth-child(6n+3){--c:var(--yellow)}.party i:nth-child(6n+4){--c:#ff6f9c}.party i:nth-child(6n+5){--c:var(--pink)}.party i:nth-child(6n){--c:var(--glance)}
.party i{position:absolute;left:var(--x);top:-40px;width:var(--size);aspect-ratio:1.18;border-radius:var(--ours);background:var(--c);animation:fall var(--t) var(--at) cubic-bezier(.3,.1,.6,1) 2 both}
@keyframes fall{from{transform:none;rotate:0deg}85%{opacity:1}to{transform:translate(var(--dx),640px);rotate:var(--turn);opacity:0}}

/* Controls */
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:40px;padding:8px 17px;border:1px solid #cfc5d2;border-radius:12px;background:#fff;color:var(--ink);font-weight:560;line-height:1.25;text-align:center;text-decoration:none;transition:background-color .15s,border-color .15s,transform .2s var(--spring),box-shadow .2s}
.btn:hover:not(:disabled){border-color:#a996ad;transform:translateY(-1px);box-shadow:0 5px 14px #4a154b1f}
.btn:active:not(:disabled){transform:scale(.97);box-shadow:none}
.btn.main{background:var(--accent);border-color:var(--accent);color:var(--on)}
.btn.main:hover:not(:disabled){background:color-mix(in oklab,var(--accent) 90%,#000);border-color:transparent;box-shadow:0 7px 20px color-mix(in srgb,var(--accent) 42%,transparent)}
.btn.plain{min-height:34px;padding:4px 9px;margin-inline:-9px 0;border-color:transparent;background:none;color:var(--link)}
.btn.plain:hover:not(:disabled){background:var(--tint);transform:none;box-shadow:none}
[data-s] .btn.plain,[data-ok] .btn.plain{color:var(--ink)}
[data-s] .btn.plain:hover:not(:disabled){background:#ffffffb3}
.btn:disabled{cursor:default;opacity:.5}
.btn[aria-busy]{opacity:.75}
.btn[aria-busy]:after{content:"";width:13px;height:13px;border:2px solid;border-right-color:transparent;border-radius:50%;animation:turn .8s linear infinite}
@keyframes turn{to{transform:rotate(1turn)}}
.x{display:grid;place-items:center;width:36px;height:36px;padding:0;border:0;border-radius:12px;background:none;color:var(--soft)}
.x:hover{background:var(--wash);color:var(--ink)}
[data-s] .x:hover{background:#ffffffb3}
input[type=checkbox],input[type=radio]{width:18px;height:18px;margin:2px 0 0;accent-color:var(--mark);flex:none;cursor:pointer}
input:disabled{cursor:default}
.search{width:260px;max-width:100%;height:42px;padding:0 15px;border:1px solid #cfc5d2;border-radius:12px;background:#fff;transition:border-color .15s,box-shadow .15s}
.search:focus-visible{outline:0;border-color:var(--violet);box-shadow:0 0 0 3px #6647f038}
.search::placeholder{color:#6d6572}
.tools{display:flex;flex-wrap:wrap;align-items:center;gap:12px 14px;margin-bottom:14px}
.bulk{display:flex;flex-wrap:wrap;gap:10px;margin:16px 0 14px}
.segments{display:flex;flex-wrap:wrap;gap:6px}
.segments button{display:flex;align-items:center;gap:7px;min-height:38px;padding:5px 14px;border:0;border-radius:19px;background:var(--t,var(--wash));color:var(--d,var(--soft));font-weight:560;transition:background-color .15s,transform .2s var(--spring)}
.segments button:hover{transform:translateY(-1px)}
.segments button[aria-pressed=true]{background:var(--aubergine);color:#fff}
.segments button[data-s][aria-pressed=true]{background:var(--c);color:var(--o)}
.segments button[data-s=out][aria-pressed=true]{background:var(--soft);color:#fff}
.segments span{font-variant-numeric:tabular-nums;font-weight:640}
.tick{display:flex;gap:11px;cursor:pointer;font-weight:500}
.tick[data-off]{cursor:default;color:var(--soft)}
.tick small{display:block;color:var(--soft);font-size:13.5px;font-weight:400}
.tick small:empty{display:none}
.notice{padding:14px 18px;border-radius:16px 16px 16px 4px;background:var(--wash);margin:14px 0;animation:enter .4s var(--ease)}
.notice[data-kind=warn]{background:#fdf4dd;color:#4d3300}
.notice[data-kind=bad]{background:#fdebf1;color:#7c0c32}
summary{display:flex;align-items:center;justify-content:space-between;gap:12px;cursor:pointer;font-weight:560;list-style:none}
summary::-webkit-details-marker{display:none}
summary:after{content:"";width:8px;height:8px;margin:-4px 5px 0 0;border:solid currentColor;border-width:0 1.8px 1.8px 0;transform:rotate(45deg);transition:transform .2s;flex:none}
[open]>summary:after{margin-top:4px;transform:rotate(225deg)}
.terms{display:grid;gap:9px}
.terms li{position:relative;padding-left:20px}
.terms li:before{content:"";position:absolute;left:0;top:.55em;width:9px;height:8px;border-radius:var(--theirs);background:var(--sky)}
.terms li:nth-child(4n+2):before{background:var(--green)}
.terms li:nth-child(4n+3):before{background:var(--yellow)}
.terms li:nth-child(4n+4):before{background:var(--berry)}

/* One small bubble for the state of every conversation, with a sign for those who do not see the colour */
.mark,.bubble{position:relative;display:grid;place-items:center;border-radius:var(--theirs);background:var(--c);color:var(--o)}
.mark{width:32px;height:27px;flex:none;isolation:isolate}
.mark:after,.bubble:after,.tile:after{content:"";width:56%;aspect-ratio:1;background:currentColor;-webkit-mask:var(--g) center/contain no-repeat;mask:var(--g) center/contain no-repeat}
:is(.mark,.bubble):is([data-s=done],[data-s=look]){border-radius:var(--ours)}
.mark[data-s=out]{box-shadow:inset 0 0 0 1.5px var(--grey)}
.mark[data-s=move]{overflow:hidden}
.mark[data-s=move]:after{animation:pass 1.7s ease-in-out infinite}
@keyframes pass{0%{transform:translateX(-150%)}26%,74%{transform:none}to{transform:translateX(150%)}}
.mark[data-s=scan]:after{animation:peek 2.6s ease-in-out infinite}
@keyframes peek{0%,to{transform:translate(-2px,1px)}50%{transform:translate(3px,-1px)}}
.mark[data-s=stop]:before{content:"";position:absolute;inset:0;z-index:-1;border-radius:inherit;background:var(--berry);animation:ping 2.2s ease-out infinite}
@keyframes ping{0%{opacity:.55;transform:none}70%,to{opacity:0;transform:scale(1.7,1.8)}}

/* The crossing */
.sea{position:relative;height:var(--h);margin-top:32px;transition:height .7s var(--ease)}
.bank,.lane,.bubble,.tip{position:absolute;left:0;top:0}
.bank{width:var(--w);transform:translate(var(--x),var(--y));transition:transform .9s var(--ease)}
.where{display:flex;align-items:center;gap:9px;font-weight:600}
.where img{width:26px;height:26px;padding:5px;border-radius:8px;background:#fff}
.bank strong{display:block;margin-top:5px;font:640 44px/1.06 var(--display);letter-spacing:-.026em;font-variant-numeric:tabular-nums;white-space:nowrap}
.bank strong i{margin-left:8px;font:500 16px var(--sans);letter-spacing:0}
.unit{display:block;margin-top:2px;font-size:14px}
.bank[data-side=click]{text-align:right}
.bank[data-side=click] .where{justify-content:flex-end}
.lane{display:flex;justify-content:space-between;gap:12px;width:100%;height:47px;transform:translateY(var(--y));font-size:14.5px;transition:transform .9s var(--ease);animation:lane-in .6s var(--ease) backwards}
@keyframes lane-in{from{opacity:0}}
.lane{--hue:var(--sky)}.lane:nth-child(4n){--hue:var(--yellow)}.lane:nth-child(4n+1){--hue:var(--green)}.lane:nth-child(4n+2){--hue:#ff6f9c}
.laneName{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.laneNote{white-space:nowrap;font-weight:560;font-variant-numeric:tabular-nums}
.track{position:absolute;left:0;right:0;top:41px;height:4px;border-radius:2px;background:#ffffff3d;overflow:hidden}
.wake{position:absolute;inset:0;border-radius:2px;background:linear-gradient(90deg,var(--sky),#fff);transform:translateX(calc(var(--p)*100% - 100%));transition:transform .9s var(--ease)}
.lane[data-s=stop] .wake{background:#ff7ba3}
.lane[data-s=wait] .wake{background:var(--yellow)}
.lane:is([data-s=paused],[data-s=scan]) .wake{background:#d9b8db}
/* Messages on their way: one strip of small bubbles, seen through two windows that meet at the line. Left of
   it they have one of Slack's colours, right of it they are white and point the other way. */
.stream{position:absolute;left:0;right:0;top:24px;height:16px;overflow:hidden;--cut:max(0px,calc(var(--f)*var(--span) - var(--edge)))}
.stream b{position:absolute;inset:0;overflow:hidden}
.stream b:first-child{right:calc(100% - var(--cut))}
.stream b:last-child{left:var(--cut)}
.stream i{position:absolute;inset:0 0 0 -210px;background:var(--hue);animation:run var(--pace) linear infinite;-webkit-mask:var(--fleet) repeat-x;mask:var(--fleet) repeat-x;--fleet:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='210' height='16'%3E%3Cpath d='M8 7a4 4 0 0 1 4-4h7a4 4 0 0 1 4 4v3a4 4 0 0 1-4 4H8zM84 6a3 3 0 0 1 3-3h5a3 3 0 0 1 3 3v2a3 3 0 0 1-3 3h-8zM140 5a4 4 0 0 1 4-4h9a4 4 0 0 1 4 4v4a4 4 0 0 1-4 4h-13z'/%3E%3C/svg%3E")}
.stream b:last-child i{left:calc(-210px - var(--cut));background:#fff;--fleet:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='210' height='16'%3E%3Cpath d='M12 3h7a4 4 0 0 1 4 4v7H12a4 4 0 0 1-4-4V7a4 4 0 0 1 4-4zM87 3h5a3 3 0 0 1 3 3v5h-8a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3zM144 1h9a4 4 0 0 1 4 4v8h-13a4 4 0 0 1-4-4V5a4 4 0 0 1 4-4z'/%3E%3C/svg%3E")}
@keyframes run{to{transform:translateX(210px)}}
.stage{--span:100vw;--edge:var(--gutter)}
.bay{--span:calc(100vw - var(--gutter)*2);--edge:28px}
.bubble{width:var(--size);height:calc(var(--size)*.84);transform:translate(var(--x),var(--y));cursor:pointer;transition:transform .9s var(--ease),width .6s,height .6s,border-radius .6s;animation:hop 11s calc(var(--i)*-1.7s) infinite}
@keyframes hop{0%,93%,to{translate:0}95%{translate:0 -7px}97%{translate:0}98.5%{translate:0 -2px}}
.bubble[data-s=move]{box-shadow:0 0 0 2.5px #fff;overflow:hidden}
.bubble[data-s=move]:after{animation:pass 1.7s ease-in-out infinite}
.bubble[data-s=done]{--c:#fff;--o:var(--violet)}
.bubble[data-s=paused]{--c:#c9a6cb;--o:#000}
.bubble[data-tiny]{animation:none}
.bubble[data-tiny]:after{display:none}
.bubble:hover{outline:2.5px solid #fff;outline-offset:2px}
.tip{z-index:2;padding:6px 12px;border-radius:12px 12px 12px 3px;background:#fff;color:#000;font-size:13.5px;font-weight:550;white-space:nowrap;pointer-events:none;transform:translate(calc(var(--x) - 50%),calc(var(--y) - 100% - 10px));max-width:min(340px,80vw);overflow:hidden;text-overflow:ellipsis;box-shadow:0 6px 20px #00000040;animation:tip .18s var(--ease)}
@keyframes tip{from{opacity:0;translate:0 6px}}
.bay{position:relative;isolation:isolate;overflow:hidden;padding:26px 28px 34px;border-radius:28px 28px 28px 6px;color:#fff}
.bay .sea{margin-top:0}

/* How many conversations are in which state */
.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(128px,1fr));gap:10px;margin-top:22px}
.tile{position:relative;display:grid;align-content:end;gap:3px;min-height:104px;padding:13px 15px;border:0;border-radius:22px 22px 22px 5px;background:var(--c);color:var(--o);text-align:left;overflow:hidden;transition:transform .3s var(--spring),box-shadow .3s;animation:pop .5s calc(var(--i,0)*45ms) var(--spring) backwards}
@keyframes pop{from{opacity:0;transform:translateY(18px) scale(.92)}}
.tile:hover{transform:translateY(-5px) rotate(-1deg);box-shadow:0 14px 28px #4a154b33}
.tile:is([data-s=done],[data-s=look]){border-radius:22px 22px 5px 22px}
.tile:is([data-s=done],[data-s=look]):hover{transform:translateY(-5px) rotate(1deg)}
.tile[data-s=move]{--c:linear-gradient(100deg,#0f78ad,var(--violet))}
.tile[data-s=out]{--o:var(--soft);box-shadow:inset 0 0 0 1.5px var(--line)}
.tile b{font:640 32px/1 var(--display);letter-spacing:-.02em;font-variant-numeric:tabular-nums}
.tile span{font-size:13.5px;font-weight:560;line-height:1.25}
.tile:after{position:absolute;right:13px;top:13px;width:22px}

/* Messages per hour */
.hours{position:relative;display:flex;align-items:flex-end;gap:3px;height:220px;padding:36px 0 26px}
.hours:after{content:"";position:absolute;inset:auto 0 25px;border-top:1px solid #c9bdcc}
.hour{position:relative;display:flex;align-items:flex-end;flex:1;height:100%}
.hour i{display:block;width:100%;height:calc(var(--p)*100%);border-radius:7px 7px 2px 7px;background:linear-gradient(0deg,var(--violet),var(--blue)) bottom/100% 158px no-repeat;transform-origin:bottom;animation:grow .7s calc(var(--i)*14ms) var(--ease) backwards;transition:filter .15s}
@keyframes grow{from{transform:scaleY(0)}}
.hour[data-on] i{background:var(--glance)}
.value{position:absolute;z-index:1;left:50%;bottom:calc(var(--p)*100% + 6px);transform:translateX(-50%);font-size:14px;font-weight:600;white-space:nowrap}
.value[data-side=start]{left:0;transform:none}
.value[data-side=end]{left:auto;right:0;transform:none}
.hour[data-on] .value{padding:4px 11px;border-radius:11px 11px 3px 11px;background:var(--aubergine);color:#fff;font-weight:500}
.when{position:absolute;top:calc(100% + 6px);left:0;color:var(--soft);font-size:13px;white-space:nowrap}
.when[data-side=end]{left:auto;right:0}
.numbers{margin-top:14px}
.numbers summary{justify-content:flex-start;color:var(--link)}
.numbers .scroll{max-height:300px;max-width:340px;margin-top:8px;overflow-y:auto}

/* Lists. Every row is a chat bubble itself: it points left while something is open, right once it is done. */
.rows,.channels{display:grid;gap:6px}
.rows>li,.channel{border-radius:18px 18px 18px 5px;background:var(--t,var(--wash));animation:row .4s calc(min(var(--i,0),14)*28ms) var(--ease) backwards;transition:background-color .3s,border-radius .3s}
@keyframes row{from{opacity:0;transform:translateX(-14px)}}
.rows>li:is([data-s=done],[data-s=look],[data-ok=true]),.channel:is([data-s=done],[data-s=look]){border-radius:18px 18px 5px 18px}
.rows>li[data-ok=true]{background:#efecfe}
.rows>li{display:flex;align-items:center;gap:14px;min-height:62px;padding:10px 14px}
.rows>li>div:not(.acts,.progress){flex:1;min-width:0}
.rows>li>div>strong,.rows>li>div>span{display:block}
.rows strong{display:flex;align-items:center;gap:5px;font-weight:600}
.rows strong .icon,.title .icon{width:15px;height:15px;color:var(--soft);display:inline-block;vertical-align:-2px;margin-left:5px}
.rows span{color:var(--soft);font-size:14px}
.rows>li[data-s]>div>span{color:var(--d)}
.rows .tick{flex:1;padding:2px 0}
.rows .tick span{color:inherit;font-size:15px}
.rows.picks{gap:2px}
.rows.picks>li{min-height:52px;padding:7px 14px;border-radius:0;background:none;box-shadow:0 1px var(--line)}
.rows.picks>li:is(:hover,:has(input:checked)){border-radius:14px;background:var(--wash);box-shadow:none}
.rows.picks>li:has(input:checked){background:#efecfe}
.acts{display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:6px 14px}
.acts:empty{display:none}
.acts a:not(.btn){display:inline-flex;align-items:center;gap:5px;white-space:nowrap}
.acts a .icon{width:15px;height:15px}
.box{display:grid;place-items:center;width:32px;height:27px;border-radius:var(--theirs);background:#fff;box-shadow:inset 0 0 0 1.5px #b79fba;flex:none}
.box .icon{width:17px;height:17px;stroke-width:2.6}
.box path{stroke-dasharray:24;animation:draw .5s .25s ease-out backwards}
@keyframes draw{from{stroke-dashoffset:24}}
li[data-ok=true] .box{border-radius:var(--ours);background:var(--arrived);box-shadow:none;color:#fff}
.tally{display:inline-flex;gap:4px;margin-left:4px}
.tally i{width:17px;height:14px;border-radius:var(--theirs);box-shadow:inset 0 0 0 1.5px #b79fba}
.tally i[data-on]{border-radius:var(--ours);background:var(--arrived);box-shadow:none}
.progress{display:grid;gap:5px;width:190px;flex:none}
.rows .progress+.acts{width:clamp(250px,34%,310px)}
/* The second bar, for messages to check, lies below the first and shows past its end. */
.bar{position:relative;height:9px;border-radius:5px;background:#4a154b1f;overflow:hidden}
.bar i{position:absolute;inset:0;z-index:1;border-radius:5px;background:var(--bright);overflow:hidden;transform:translateX(calc(var(--w) - 100%));transition:transform .8s var(--ease)}
[data-s=move] .bar i:first-child:after{content:"";position:absolute;inset:0;background:linear-gradient(90deg,transparent,#ffffffb3,transparent);animation:sheen 1.8s ease-in-out infinite}
@keyframes sheen{from{transform:translateX(-100%)}to{transform:translateX(100%)}}
.bar .fix{z-index:0;background:var(--orange)}
/* What both sides have, each in its own colour. In a dialog the numbers are larger and the dates stand below. */
.sides{display:grid;gap:3px;width:190px;flex:none;font-size:13.5px}
.sides>div{--side:var(--aubergine);display:grid;grid-template-columns:auto 1fr;gap:0 10px;align-items:baseline}
.sides>[data-side=click]{--side:var(--violet)}
.sides dt{color:var(--soft)}
.sides dd{text-align:right;font-weight:600;font-variant-numeric:tabular-nums}
.sides>div:after{content:"";order:1;grid-column:1/-1;height:4px;border-radius:2px;background:linear-gradient(var(--side),var(--side)) 0/calc(var(--w)*100%) 100% no-repeat #4a154b1f}
.sides[data-big]{gap:14px;width:auto;font-size:15px}
.sides[data-big] dd:not(.dates){font:620 22px/1.2 var(--display)}
.sides[data-big]>div:after{height:9px;border-radius:5px;margin:4px 0}
.sides .dates{order:2;grid-column:1/-1;color:var(--soft);font-size:13.5px;font-weight:400;text-align:left}
#adina>.btn{margin-top:12px}
/* When the last messages were written, and by whom. The dates stand in a column of their own. */
.latest p{display:flex;flex-wrap:wrap;justify-content:space-between;gap:0 16px}
.latest p span,.latest time,.latest ul span{color:var(--soft);font-size:13.5px;font-variant-numeric:tabular-nums}
.latest :is(ol,ul){margin-top:6px}
.latest ol{display:grid;grid-template-columns:auto 24px minmax(0,1fr);gap:0 14px}
.latest li{display:grid;grid-template-columns:subgrid;grid-column:1/-1;align-items:center;min-height:32px;font-size:14.5px}
.latest time{white-space:nowrap}
.latest ul li{grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:0 10px;padding:5px 0;border-top:1px solid var(--line)}
.latest ul b{font-weight:560;overflow-wrap:anywhere}
.latest .face{width:24px;height:24px;border-radius:7px;font-size:10.5px}
.latest [data-app] .face{background:#4a154b1f;color:var(--ink)}
.more .latest{max-width:508px}
.count{color:var(--soft);font-size:13px;font-variant-numeric:tabular-nums}
.line{display:grid;grid-template-columns:32px minmax(0,1fr) 190px 190px 36px;align-items:center;gap:16px;min-height:64px;padding:9px 10px 9px 14px}
.line>.acts:empty{display:flex}
.title{padding:0;border:0;background:none;text-align:left}
.title strong,.title span{display:block}
.title strong{font-weight:600}
.title span{color:var(--d,var(--soft));font-size:14px}
.title .lately{color:var(--soft);font-size:13.5px}
.more{display:grid;gap:18px;padding:6px 22px 24px 62px;animation:enter .35s var(--ease)}
.facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:14px 24px}
.facts dt{color:var(--soft);font-size:13.5px}
.facts dd{font-weight:600}
.authors ul{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:4px 28px;margin-top:8px}
.authors li{display:flex;align-items:center;gap:12px;padding:7px 0;font-size:14px}
.authors li>div{flex:1;min-width:0}
.authors b{display:block;font-weight:600}
.authors span{color:var(--soft)}
.authors li[data-a=wait] div span{color:#6b4700;font-weight:600}
.options{display:grid;gap:12px}
.more>.acts{justify-content:flex-start;padding-left:9px}
.sticky{position:sticky;bottom:16px;z-index:3;display:flex;align-items:center;justify-content:space-between;gap:16px;margin-top:18px;padding:10px 10px 10px 20px;border-radius:20px 20px 5px 20px;background:linear-gradient(90deg,var(--aubergine),var(--violet));color:#fff;box-shadow:0 14px 34px #4a154b4d;animation:pop .4s var(--spring)}
.sticky .btn.main,.sticky .btn.main:hover:not(:disabled){border-color:#fff;background:#fff;color:var(--aubergine)}
.asked .bulk{align-items:center;margin-bottom:0}
.scroll{overflow-x:auto}
table{width:100%;border-collapse:collapse;text-align:left}
th,td{padding:12px 16px 12px 0;border-bottom:1px solid var(--line);font-weight:400;vertical-align:middle}
thead th{color:var(--soft);font-size:13.5px;white-space:nowrap}
tbody th strong,tbody th span{display:block}
tbody th span{color:var(--soft);font-size:13.5px}
th:last-child,td:last-child{padding-right:0;text-align:right}
.people tbody tr{animation:row .4s calc(min(var(--i,0),14)*28ms) var(--ease) backwards}
.who1{display:flex;align-items:center;gap:13px}
/* People are squares in one of Slack's colours, as in Slack. Whoever has done everything becomes a circle, as in ClickUp. */
.face{display:grid;place-items:center;width:38px;height:38px;flex:none;border-radius:10px;background:var(--sky);color:#000;font:640 14px var(--sans);letter-spacing:.01em;transition:border-radius .6s}
.face:before{content:attr(data-name)}
.face[data-hue="1"]{background:var(--green)}
.face[data-hue="2"]{background:var(--yellow)}
.face[data-hue="3"]{background:var(--berry);color:#fff}
.face[data-done]{border-radius:50%;background:var(--arrived);color:#fff}
.authors .face{width:30px;height:30px;border-radius:8px;font-size:12px}
.yes{display:inline-flex;align-items:center;vertical-align:middle;gap:7px;color:var(--soft)}
.yes[data-on]{color:var(--ink)}
.yes .icon{width:20px;height:20px;padding:3px;border-radius:50%;background:var(--arrived);color:#fff;stroke-width:3}
.events{display:grid}
.events li{position:relative;display:grid;grid-template-columns:20px 104px minmax(0,1fr) auto;gap:14px;align-items:baseline;padding:10px 0;border-bottom:1px solid var(--line);animation:row .4s calc(min(var(--i,0),14)*28ms) var(--ease) backwards}
.events li:before{content:"";align-self:center;width:18px;height:15px;border-radius:var(--ours);background:var(--bright)}
.events li[data-level=audit]:before{border-radius:var(--theirs);background:var(--green)}
.events li[data-level=warn]:before{border-radius:var(--theirs);background:var(--yellow)}
.events li[data-level=error]:before{border-radius:var(--theirs);background:var(--berry)}
.events time,.who{color:var(--soft);font-size:14px;font-variant-numeric:tabular-nums}
.events+.quiet+.btn,.events+.btn{margin-top:18px}

/* Signing in */
.pitch{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,620px);gap:clamp(24px,4vw,56px);align-items:center;padding-bottom:64px}
.pitch h1{font-size:clamp(40px,5.8vw,72px);max-width:9ch}
.pitch .top{gap:20px}
/* Three messages cross the line in turn. On the other side their author, date and file are still there. */
.flight{position:relative;height:408px;--dx:300px;--dy:22px}
.hop{position:absolute;left:0;width:300px;animation:cross 12s calc(var(--i)*-4s) infinite}
.hop:first-child{top:0}
.hop:nth-child(2){top:150px}
.hop:nth-child(3){top:268px}
@keyframes cross{
  0%{opacity:0;transform:translateY(16px)}5%{opacity:1;transform:none}30%{transform:none;animation-timing-function:cubic-bezier(.5,0,.3,1)}
  44%{transform:translate(var(--dx),var(--dy))}93%{opacity:1;transform:translate(var(--dx),var(--dy))}98%,to{opacity:0;transform:translate(var(--dx),calc(var(--dy) - 14px))}}
.leap{display:grid;animation:leap 12s calc(var(--i)*-4s) infinite}
@keyframes leap{0%,30%{transform:none;animation-timing-function:cubic-bezier(.2,.6,.4,1)}37%{transform:translateY(-58px) rotate(-5deg) scale(1.05);animation-timing-function:cubic-bezier(.6,0,.8,.4)}44%{transform:none}46%{transform:scale(1.04,.95)}49%,to{transform:none}}
.say{grid-area:1/1;display:grid;grid-template-columns:auto minmax(0,1fr);gap:2px 11px;align-content:center;padding:13px 15px 15px;border-radius:20px 20px 20px 4px;background:#fff;color:#000;font-size:15px;line-height:1.4;box-shadow:0 12px 30px #1d062040}
.say .face{grid-row:1/4;align-self:start;width:36px;height:36px;font-size:13px}
.say .by{font-size:13px;font-weight:640}
.say time{font-weight:400;color:var(--soft);white-space:nowrap}
.ours time{display:block}
.say.ours{border-radius:20px 20px 4px 20px;animation:arrived 12s calc(var(--i)*-4s) infinite}
.say:not(.ours){animation:left 12s calc(var(--i)*-4s) infinite}
@keyframes arrived{0%,36.5%{opacity:0}38.5%,to{opacity:1}}
@keyframes left{0%,37.5%{opacity:1}39%,to{opacity:0}}
/* Without motion the first message stands on the left and the others have arrived. */
.hop:not(:first-child){transform:translate(var(--dx),var(--dy))}
.hop:first-child .ours,.hop:not(:first-child) .say:not(.ours){opacity:0}
.file{display:inline-flex;align-items:center;gap:8px;justify-self:start;margin-top:5px;padding:5px 11px;border:1px solid;border-radius:10px;font-size:13.5px;line-height:1.4;border-color:color-mix(in srgb,currentColor 28%,transparent)}
.file:before{content:"";width:10px;height:13px;border:1.5px solid;border-radius:2px 5px 2px 2px}
figcaption{margin-top:10px;font-size:14px;max-width:56ch}
.start{position:relative;z-index:1;margin-top:-72px!important}
.steps{display:grid;grid-template-columns:1fr 1fr;border-radius:26px 26px 26px 6px;background:#fff;box-shadow:0 20px 60px #4a154b38}
.steps>li{display:flex;flex-wrap:wrap;gap:12px 16px;align-content:start;padding:26px 28px 28px}
.steps>li+li{border-left:1px solid var(--line)}
.steps>li>img{width:44px;height:44px;padding:9px;border-radius:13px;background:var(--wash);flex:none}
.steps>li>div{flex:1 1 220px;min-width:0}
.steps strong,.steps div>span{display:block}
.steps strong{font:620 20px/1.25 var(--display);letter-spacing:-.01em}
.steps div>span{margin-top:3px;color:var(--soft)}
.steps li[data-state=later] img{filter:grayscale(1);opacity:.6}
.steps li[data-state=later] strong{color:var(--soft)}
.steps>li>.btn{align-self:center;min-height:46px;padding-inline:22px;background:var(--aubergine);border-color:var(--aubergine)}
.steps>li>.btn:hover:not(:disabled){background:#611f69;box-shadow:0 7px 20px #4a154b66}
.steps>li>.btn{color:#fff}
.ok{align-self:center;display:grid;place-items:center;width:42px;height:36px;border-radius:var(--ours);background:var(--arrived);color:#fff;animation:pop .5s var(--spring)}
/* Once Slack is connected, the step that still has something to say gets the room. */
.steps>[data-state=done]>div{flex-basis:140px}
@media(min-width:1000px){.steps:has(>[data-state=done]){grid-template-columns:5fr 8fr}}
.wants{display:grid;gap:12px;margin-top:18px}
.wants .btn,.wants .btn:hover:not(:disabled){justify-self:start;min-height:50px;margin-top:8px;padding-inline:26px;border-color:transparent;background:var(--arrived);color:#fff}
.wants details{margin:-4px 0 6px;padding-left:29px;font-size:14px}
.wants summary{justify-content:flex-start;color:var(--link);font-weight:500}
.wants details>*+*{margin-top:10px}
.answers>div{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,440px),1fr));gap:6px 12px}
.answers details{align-self:start;padding:15px 18px;border-radius:18px 18px 18px 5px;background:var(--wash);transition:background-color .2s}
.answers details[open]{background:#efecfe;border-radius:18px 18px 5px 18px}
.answers p{margin-top:8px;color:var(--soft);max-width:60ch}

/* Dialogs and messages */
dialog{width:min(560px,calc(100vw - 32px));max-height:min(820px,calc(100dvh - 32px));padding:0;border:0;border-radius:24px 24px 24px 6px;color:var(--ink);box-shadow:0 24px 80px #2a0a2b66}
dialog[open]{display:flex;flex-direction:column;animation:bubble .32s var(--spring)}
dialog[open]:before{content:"";flex:none;height:7px;background:linear-gradient(90deg,var(--aubergine) 34%,var(--berry) 42%,var(--magenta) 50%,var(--violet) 60%,var(--azure))}
dialog[data-wide=yes]{width:min(860px,calc(100vw - 32px))}
dialog::backdrop{background:#2a0a2bb3;animation:fade .25s}
@keyframes bubble{from{opacity:0;transform:translateY(24px) scale(.95)}}
@keyframes fade{from{opacity:0}}
.boxhead{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;padding:20px 18px 6px 26px}
.boxhead h2{padding-top:4px}
.boxbody{display:grid;gap:14px;align-content:start;padding:8px 26px 24px;overflow-y:auto}
.boxfoot{display:flex;align-items:center;justify-content:flex-end;gap:10px;padding:14px 26px;border-top:1px solid var(--line)}
.boxfoot>span{margin-right:auto}
.names{font-weight:560}
.text{width:100%;padding:12px;border:1px solid #cfc5d2;border-radius:12px}
.issues h3{margin:8px 0}
.messages>li{display:grid;gap:7px;padding:14px 0;border-bottom:1px solid var(--line)}
.messages label{display:flex;gap:11px;cursor:pointer}
.messages .by{color:var(--soft)}
.messages .by b{color:var(--ink)}
.messages li>:not(label){margin-left:29px}
.messages p{white-space:pre-wrap;max-height:190px;overflow:auto}
.messages li[data-off] p:not(.state){color:var(--soft)}
.messages .state{color:var(--soft);font-size:14px}
.messages .state[data-bad],.lost{color:#a11141}
#toasts{position:fixed;z-index:9;left:50%;bottom:24px;display:grid;gap:8px;width:min(460px,calc(100vw - 32px));transform:translateX(-50%);pointer-events:none}
.toast{justify-self:center;padding:13px 20px;border-radius:20px 20px 5px 20px;background:var(--arrived);color:#fff;font-weight:550;box-shadow:0 12px 34px #2f1a8a59;animation:pop .45s var(--spring)}
.toast[data-kind=bad]{background:var(--berry);border-radius:20px 20px 20px 5px;box-shadow:0 12px 34px #7c0c3259}

/* Between the phone layout and a wide window, six tabs leave no room for the product's name next to a logo or a name. */
@media(min-width:981px) and (max-width:1240px){.brand img{max-width:120px}.brand:not([data-own]) span,.brand img:not([hidden])~span{display:none}#account span{max-width:110px}#nav a{padding:0 10px}.head .inner{gap:16px}}
@media(max-width:980px){
  .head .inner{flex-wrap:wrap;gap:0 16px;min-height:58px;padding-top:10px}
  .brand{flex:1}
  #nav{order:3;width:calc(100% + var(--gutter)*2);margin:8px calc(var(--gutter)*-1) 8px;padding:0 var(--gutter);overflow-x:auto;scrollbar-width:none}
  .pitch{grid-template-columns:1fr;gap:34px}
  .pitch h1{max-width:14ch}
  .line{grid-template-columns:32px minmax(0,1fr) 150px auto 36px}
  .line :is(.progress,.sides){width:auto}
}
@media(max-width:700px){
  .stage{padding-block:26px 38px}
  section{margin-top:44px}
  .lead{font-size:16px}
  .brand span,#account span{display:none}
  .search{width:100%}
  .btn{min-height:44px}
  .btn.plain{min-height:40px}
  .bank strong{font-size:38px}
  .party{inset:34% 0 0}
  .bay{padding:20px 18px 26px;--edge:18px}
  .tiles{grid-template-columns:repeat(auto-fill,minmax(104px,1fr));gap:8px}
  .tile{min-height:94px;padding:11px 12px}
  .tile b{font-size:27px}
  .tile span{font-size:13px}
  .line{grid-template-columns:32px minmax(96px,1fr) auto;gap:8px 12px;padding:12px 10px 12px 12px}
  .line .title{grid-column:2/-1;grid-row:1;padding-right:48px}
  .line .x{grid-column:3;grid-row:1;justify-self:end}
  .line :is(.progress,.sides){grid-column:2;grid-row:2}
  .line>.acts{grid-column:3;grid-row:2}
  .line>.acts:empty{display:none}
  .more{padding:4px 14px 20px}
  .rows>li{flex-wrap:wrap;gap:10px 12px;padding:12px}
  .rows>li>.acts{width:100%;justify-content:flex-start;padding-left:44px}
  .rows.picks>li>.acts{padding-left:88px}
  .issues .rows>li>.acts{padding-left:0}
  .rows.moves .progress{width:100%;padding-left:44px}
  .rows .progress+.acts{width:100%}
  .hours{gap:1px;height:190px}
  .hour i{border-radius:3px 3px 1px 3px;background-size:100% 128px}
  .rows .acts .btn:not(.plain){min-height:40px}
  .pitch{padding-bottom:56px}
  .flight{height:186px;--dx:calc(100vw - 40px - 260px);--dy:18px}
  .hop{width:260px;top:34px}
  .hop:nth-child(n+2){display:none}
  .steps{grid-template-columns:1fr}
  .steps>li{padding:20px}
  .steps>li+li{border-left:0;border-top:1px solid var(--line)}
  .steps>li>.btn,.wants .btn{width:100%}
  .events li{grid-template-columns:20px 1fr auto;gap:2px 10px}
  .events li>span:not(.who){grid-column:2/-1;grid-row:2}
  .events .who{text-align:right}
  .people thead{position:absolute;clip-path:inset(50%)}
  .people tr{display:grid;grid-template-columns:1fr 1fr;gap:8px 16px;padding:16px 0;border-bottom:1px solid var(--line)}
  .people th,.people td,.people td:last-child{padding:0;border:0;text-align:left}
  .people tbody th,.people .last{grid-column:1/-1}
  .people .last:empty{display:none}
  .people td:not(.last):before{content:attr(data-label);display:block;color:var(--soft);font-size:13px}
  .foot #note{width:100%}
  .sticky{bottom:10px;padding-left:16px}
  .boxhead,.boxbody,.boxfoot{padding-inline:18px}
  .boxfoot{flex-wrap:wrap}
  .boxfoot .btn{flex:1}
  .boxfoot>span{width:100%}
  .boxfoot>span:empty{display:none}
  input[type=search],textarea{font-size:16px}
}
/* No motion for whoever asked their system for less of it, or stopped it at the foot of the page. */
[data-still] *,[data-still] *:before,[data-still] *:after,[data-still] dialog::backdrop{animation:none!important;transition:none!important}
@media(prefers-reduced-motion:reduce){*,*:before,*:after,dialog::backdrop{animation:none!important;transition:none!important}}
@media(forced-colors:active){.mark,.bubble,.bar i,.sides>div:after,.wake,.box,.tile,.tide,.face{forced-color-adjust:none}}`,
  script:[`// ── Language ───────────────────────────────────────────────────────────────
// Every text stands in the code twice, T(turkish, english). A reader starts in the language of the browser,
// can switch in the header, and the choice stays on this device.
let lang=/^tr\\b/i.test(navigator.language||'')?'tr':'en';
try{lang=['tr','en'].find(x=>x===localStorage.getItem('language'))||lang}catch{}
document.documentElement.lang=lang;
const T=(tr,en)=>lang==='tr'?tr:en;

// ── Motion ─────────────────────────────────────────────────────────────────
// The page moves only for those who like it: the system setting counts, and a button at the foot of the
// page stops everything. The choice stays on this device.
let still=false;
try{still=localStorage.getItem('motion')==='off'}catch{}
document.documentElement.toggleAttribute('data-still',still);
const calm=()=>still||!globalThis.matchMedia||matchMedia('(prefers-reduced-motion:reduce)').matches;
function settle(on){
  still=on;document.documentElement.toggleAttribute('data-still',on);
  try{localStorage.setItem('motion',on?'off':'on')}catch{}
  draw();
}
// A number runs to its new value. The final text is on the page from the start, nothing waits for the motion.
function roll(node,to){
  const from=node.at??0,begin=Date.now();
  node.goal=to;
  if(calm()||document.hidden||from===to){node.at=to;return}
  const tell=()=>{
    if(node.goal!==to||!node.firstChild)return;
    const x=Math.min(1,(Date.now()-begin)/900);
    node.at=Math.round(from+(to-from)*(1-(1-x)**3));node.firstChild.data=num(node.at);
    if(x<1)setTimeout(tell,45);
  };
  queueMicrotask(tell);
}

// ── Requests ───────────────────────────────────────────────────────────────
// Every request goes through this one line. The offline preview replaces it with sample data.
const send=body=>fetch('/api',{method:'POST',headers:{'Content-Type':'application/json','Accept-Language':lang},body:JSON.stringify(body)});
const consentVersion='{{consent}}';
async function api(action,extra={}){
  let r,j;
  try{r=await send({action,...extra})}catch{throw Error(T('Bağlantı kurulamadı. İnternetini kontrol edip yeniden dene.','No connection. Check your internet and try again.'))}
  try{j=await r.json()}catch{throw Error(T('Sunucu yanıtı okunamadı. Birazdan yeniden dene.','The server’s answer could not be read. Try again shortly.'))}
  if(r.status===401){location.reload();throw Error(j.error)}
  if(j.error)throw Object.assign(Error(j.error),{wait:j.wait||0});
  return j;
}
const pause=ms=>new Promise(done=>setTimeout(done,ms));
// Long lists run into provider quotas. The answer says how long to wait, so waiting is all it takes.
async function patient(action,extra,stopped=()=>false){
  for(;;)try{return await api(action,extra)}
  catch(e){
    if(!e.wait||e.wait>120)throw e;
    for(let s=e.wait+1;s>0;s--){if(stopped())throw e;await pause(1000)}
  }
}

// ── View layer ─────────────────────────────────────────────────────────────
// h() describes an element, paint() changes only what differs on the page. Text enters as text
// nodes only, so a name or a message can never become markup.
const el=id=>document.getElementById(id);
const svgTags=new Set(['svg','path','g','circle','rect']);
const states=new Set(['value','checked','disabled','indeterminate','hidden']);
function h(sel,props,...kids){
  if(props===null||typeof props!=='object'||Array.isArray(props)||props.sel){if(props!==undefined)kids.unshift(props);props={}}
  const [tag,...names]=sel.split('.');
  return {sel,tag,key:props.key,props:{...props,class:[...names,props.class].filter(Boolean).join(' ')||null},
    kids:kids.flat(9).filter(x=>x||x===0).map(x=>typeof x==='object'?x:String(x))};
}
function dress(node,old,props){
  for(const k of new Set([...Object.keys(old),...Object.keys(props)])){
    const v=props[k];
    if(k==='key'||k==='born')continue;
    if(k==='count'){if(v!==old[k])roll(node,v);continue}
    if(k.startsWith('on')){
      const acts=node.acts??={};
      if(!(k in acts))node.addEventListener(k.slice(2),e=>acts[k]?.(e));
      acts[k]=v;
    }else if(k==='css'){
      for(const name in {...old.css,...v})if(old.css?.[name]!==v?.[name]){if(v?.[name]===undefined)node.style.removeProperty(name);else node.style.setProperty(name,v[name])}
    }else if(states.has(k)){
      const to=k==='value'?v??'':!!v;
      if(node[k]!==to)node[k]=to;
    }else if(old[k]!==v){
      if(v===undefined||v===null||v===false)node.removeAttribute(k);else node.setAttribute(k,v===true?'':v);
    }
  }
}
function paint(host,list){
  if(!host.shown)host.replaceChildren();
  const before=host.shown||new Map(),after=new Map(),tally={};
  for(const v of list){
    const kind=typeof v==='string'?'text':v.key===undefined?v.sel:v.sel+'|'+v.key,id=kind+'#'+(tally[kind]=(tally[kind]||0)+1),old=before.get(id);
    const node=old?.node||(typeof v==='string'?document.createTextNode(v):svgTags.has(v.tag)?document.createElementNS('http://www.w3.org/2000/svg',v.tag):document.createElement(v.tag));
    if(typeof v==='string'){if(old&&old.v!==v)node.data=v}
    else{
      dress(node,old?.v.props||{},v.props);
      paint(node,v.kids);
      if(v.tag==='select'&&node.value!==v.props.value)node.value=v.props.value;
      if(!old)v.props.born?.(node);
    }
    after.set(id,{v,node});before.delete(id);
  }
  for(const {node} of before.values())node.remove();
  let at=host.firstChild;
  for(const {node} of after.values())if(node===at)at=at.nextSibling;else host.insertBefore(node,at);
  host.shown=after;
}

// ── State ──────────────────────────────────────────────────────────────────
const S={me:null,board:null,drift:0,tab:'',busy:new Set(),toasts:[],box:null,find:{},open:new Set(),pick:new Set()};
let queued=false;
function draw(){
  if(queued)return;
  queued=true;
  queueMicrotask(()=>{queued=false;render()});
}
// One action at a time per button. Whatever goes wrong is said out loud, never swallowed.
async function run(key,act){
  if(S.busy.has(key))return;
  S.busy.add(key);draw();
  try{await act()}catch(e){toast(e.message,'bad')}
  finally{S.busy.delete(key);draw()}
}
let toastID=0;
function toast(text,kind='ok'){
  const t={id:++toastID,text,kind};
  S.toasts=[...S.toasts.slice(-2),t];draw();
  setTimeout(()=>{S.toasts=S.toasts.filter(x=>x!==t);draw()},kind==='bad'?9000:5000);
}
const now=()=>Math.floor(Date.now()/1000)+S.drift;

// ── Words and numbers ──────────────────────────────────────────────────────
const made=new Map(),once=(key,make)=>made.get(key)||made.set(key,make()).get(key),locale=()=>T('tr-TR','en-GB');
// Times are shown in the reader's own time zone.
const format=(options,fixed)=>t=>once((fixed||lang)+JSON.stringify(options),()=>new Intl.DateTimeFormat(fixed||locale(),options)).format(t*1000);
const num=n=>once(lang,()=>new Intl.NumberFormat(locale())).format(n||0);
const day=format({day:'numeric',month:'short'}),hour=format({hour:'2-digit',minute:'2-digit',hourCycle:'h23'}),fullTime=format({dateStyle:'short',timeStyle:'medium'},'sv-SE');
const moment=format({day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const when=t=>day(t)+' '+hour(t);
// English plural with its number: 1 channel, 2 channels
const some=(n,one)=>num(n)+' '+one+(n===1?'':'s');
function span(s){
  s=Math.max(0,Math.round(s));
  if(s<60)return s+T(' sn',' s');
  const m=Math.round(s/60),H=Math.floor(m/60),d=Math.floor(H/24),hours=n=>n+T(' sa',' h'),minutes=n=>n+T(' dk',' min');
  return d?T(d+' gün',some(d,'day'))+(H%24?' '+hours(H%24):''):H?hours(H)+(m%60?' '+minutes(m%60):''):minutes(m);
}
const list=(names,max=3,by=', ')=>names.length<=max?names.join(by):names.slice(0,max).join(by)+T(' ve '+(names.length-max)+' tane daha',' and '+(names.length-max)+' more');
// Turkish possessive after a number, as it is read aloud: %87’si, %40’ı, %53’ü
function suffix(n){
  const ones=['','i','si','ü','ü','i','sı','si','i','u'],tens=['','u','si','u','ı','si','ı','i','i','ı'];
  return '’'+(n===0?'ı':n%10?ones[n%10]:n%100?tens[n%100/10]:'ü');
}
const fold=s=>String(s).toLocaleLowerCase('tr').replaceAll('ı','i').normalize('NFD').replace(/\\p{M}/gu,'');
const matches=(text,query)=>fold(text).includes(fold(query||'').trim());

// ── Parts ──────────────────────────────────────────────────────────────────
const icon=(d,name='')=>h('svg',{viewBox:'0 0 20 20',class:'icon '+name,'aria-hidden':'true'},h('path',{d}));
const icons={lock:'M6 9V6.5a4 4 0 0 1 8 0V9M5 9h10v8H5z',more:'m6 8 4 4 4-4',close:'m5 5 10 10M15 5 5 15',check:'m4 10.5 4 4 8-9',out:'M8 4H4v12h12v-4M11 4h5v5M16 4l-7 7'};
const btn=(text,act,{kind='',key=text,...more}={})=>h('button.btn',{key,type:'button',class:kind,...more,disabled:more.disabled||S.busy.has(key),'aria-busy':S.busy.has(key)&&!S.box?'true':null,onclick:()=>run(key,act)},text);
const link=(text,act,more={})=>btn(text,act,{kind:'plain',...more});
const mark=state=>h('i.mark',{'data-s':state,'aria-hidden':'true'});
const search=(key,label)=>h('input.search',{type:'search',value:S.find[key]||'',placeholder:label,'aria-label':label,oninput:e=>{S.find[key]=e.target.value;draw()}});
const tick=(label,on,change,{note='',disabled=false,key}={})=>h('label.tick',{key,'data-off':disabled||null},h('input',{type:'checkbox',checked:on,disabled,onchange:e=>change(e.target.checked)}),h('span',label,note&&h('small',note)));
// Filters that stand for a state wear its colour.
const segments=(name,value,choices,change)=>h('div.segments',{role:'group','aria-label':name},choices.map(([id,label,n,state])=>
  h('button',{key:id,type:'button','data-s':state,'aria-pressed':String(value===id),onclick:()=>{change(id);draw()}},label,n!==undefined&&h('span',num(n)))));
// The initials are drawn by the stylesheet, so a name is read and found only once.
const face=(name,done)=>h('i.face',{'aria-hidden':'true','data-done':done||null,'data-hue':String([...name].reduce((n,c)=>n+c.codePointAt(0),0)%4),'data-name':name.split(/[\\s,]+/).slice(0,2).map(x=>[...x][0]||'').join('').toLocaleUpperCase('tr')});
const facts=(...rows)=>h('dl.facts',rows.filter(Boolean).map(([k,v])=>h('div',{key:k},h('dt',k),h('dd',v))));
const notice=(kind,...kids)=>h('div.notice',{'data-kind':kind,role:kind==='bad'?'alert':null},kids);
function bar(m){
  const s=m.stats||{},all=s.total||0,part=n=>all?n/all*100:0,fix=s.fix?Math.max(4,part(s.fix)):0,moved=Math.min(part((s.ok||0)+(s.skip||0)),100-fix);
  return h('div.bar',{role:'progressbar','aria-label':T(m.label+' ilerlemesi','Progress of '+m.label),'aria-valuemin':0,'aria-valuemax':100,'aria-valuenow':Math.floor(part(all-(s.left||0)))},
    h('i',{css:{'--w':moved+'%'}}),fix?h('i.fix',{css:{'--w':moved+fix+'%'}}):null);
}
async function copy(text,done){
  try{await navigator.clipboard.writeText(text);toast(done)}
  catch{S.box={title:T('Metni kopyala','Copy the text'),body:()=>[h('textarea.text',{readonly:true,rows:12,value:text,'aria-label':T('Metin','Text'),born:n=>n.select()})]};draw()}
}

// ── Dialogs ────────────────────────────────────────────────────────────────
// ask() resolves with the answers, or with null when the person changed their mind. "other" is a link for a third way out.
const ask=({form={},...box})=>new Promise(done=>{S.box={...box,form,done};draw()});
function closeBox(answer=null){
  const box=S.box;
  S.box=null;box?.done?.(answer);box?.closed?.();
  draw();
}
function dialog(){
  const box=S.box;
  if(!box)return [];
  return [h('div.boxhead',h('h2',{id:'boxTitle'},box.title),h('button.x',{type:'button','aria-label':T('Kapat','Close'),onclick:()=>closeBox()},icon(icons.close))),
    h('div.boxbody',box.body(box.form)),
    box.foot?h('div.boxfoot',box.foot(box.form)):box.ok&&h('div.boxfoot',box.other&&h('span',box.other()),
      h('button.btn',{type:'button',onclick:()=>closeBox()},box.back||T('Vazgeç','Cancel')),
      h('button.btn.main',{type:'button',disabled:box.ready&&!box.ready(box.form),onclick:()=>closeBox(box.form)},box.ok))].filter(Boolean);   // a dialog that only tells something has no buttons
}`,`// ── One vocabulary for the state of a conversation ─────────────────────────
// The crossing, the lists, the filters and the counters all read it from here.
const decisions=new Set(['lost','target','members','guests','breaker','identity','error','scope']);
const waits=new Set(['perm','archive','reader','noclick']);
const cancelled=n=>n?T('İptal edildi, '+num(n)+' mesajı ClickUp’ta','Cancelled, '+some(n,'message')+' in ClickUp'):T('İptal edildi','Cancelled');
// When permissions change, the server looks at the channel again within a minute. Until then its authors tell who is missing.
const wanting=m=>m.code==='perm'&&!m.next&&m.authors?.length?m.authors.filter(a=>a.state==='wait').map(a=>a.name):null;
function phase(m){
  const s=m.stats||{},say=(key,text)=>({key,text});
  if(m.stage==='out')return say('out',m.code==='cancel'?cancelled(s.ok):T('Kapsam dışı','Left out'));
  if(m.stage==='done'&&m.code!=='lost')return s.fix?say('look',T('Bitti, '+num(s.fix)+' mesaj kontrol bekliyor','Done, '+some(s.fix,'message')+' to check')):say('done',T('Bitti','Done'));
  if(m.code==='decide')return say('held',T('Bekletiliyor','Held back'));
  if(decisions.has(m.code))return say('stop',T('Senden karar bekliyor','Needs your decision'));
  if(wanting(m)?.length===0)return say('move',T('İzinler tamam, birazdan sürecek','Permissions are complete, continues shortly'));
  if(waits.has(m.code))return say('wait',T('İzin bekliyor','Waiting for permission'));
  if(m.code==='paused'||!m.run&&m.goal==='send')return say('paused',T('Duraklatıldı','Paused'));
  if(m.code==='ready'||m.stage==='send'&&m.goal!=='send'&&!m.run)return say('ready',T('Başlatmaya hazır','Ready to start'));
  if(m.stage==='send'&&m.goal!=='send')return say('scan',T('ClickUp’taki mesajlar sayılıyor','Counting the messages in ClickUp'));
  if(m.code==='quota')return say('move',m.next?T('Kota doldu, '+hour(m.next)+' sularında sürecek','Rate limit reached, continues around '+hour(m.next)):T('Kota doldu, birazdan sürecek','Rate limit reached, continues shortly'));
  if(m.code==='retry')return say('move',T('Kısa bir aradan sonra sürecek','Continues after a short break'));
  if(m.stage!=='send')return say('scan',s.ok?T('Yeni mesajlar aranıyor','Looking for new messages'):T('Geçmiş taranıyor','Scanning the history'));
  return say('move',T('Taşınıyor','Moving'));
}
// Why a channel does not move by default. The numbers of both sides stand next to it.
const whyHeld=({stats:{archived,there}})=>[archived&&T('Slack’te arşivlenmiş.','Archived in Slack.'),there?.n===null?T('ClickUp’taki mesajları sayılamadı.','Its messages in ClickUp could not be counted.'):there?.n>0&&(there.same?T('ClickUp’ta zaten mesajı var.','Has messages in ClickUp already.'):T('ClickUp’ta benzer adlı bir kanalda mesaj var.','ClickUp has messages in a channel with a similar name.'))].filter(Boolean).join(' ');
// Where a person has to act, the server says why. Everything else is said by the state itself.
function stateText(m){
  if(m.phase.key==='held')return whyHeld(m);
  if(!['wait','stop'].includes(m.phase.key)||!m.flag)return m.phase.text;
  if(wanting(m))return T('İzin bekleniyor: ','Waiting for permission: ')+list(wanting(m),3);
  const why=m.flag.replace(' · ',': ');
  return m.code==='error'&&m.next?why.replace(/\\.?$/,'. ')+T(hour(m.next)+' sularında yeniden denenecek.','Trying again around '+hour(m.next)+'.'):why;
}
const share=m=>{const s=m.stats||{};return s.total?1-(s.left||0)/s.total:0};
const percent=x=>T('%'+Math.floor(x*100),Math.floor(x*100)+'%');
const sum=(moves,key)=>moves.reduce((n,m)=>n+(m.stats?.[key]||0),0);

// ── The line between the two worlds ────────────────────────────────────────
// Every page opens on the same band: Slack's colours on the left, ClickUp's on the right. The line stands
// where the migration stands and moves left as messages arrive. The header repeats it at the top of the window.
let line=null;
function setLine(arrived){
  const at=arrived>=1?-.14:Math.max(.05,Math.min(.95,1-arrived));
  if(line===null||Math.abs(at-line)>=.004)line=at;   // smaller steps cannot be seen
}
const lined=()=>line===null?{}:{'--f':line.toFixed(4)};
// Waves in the header and on the stage run on one clock, so they meet without a step.
const inStep=node=>{for(const a of node.getAnimations?.({subtree:true})||[])a.startTime=0};
const ghosts=[[10,180,96,-20],[44,320,140,-95],[72,130,78,-52],[20,240,118,-66],[56,200,104,-12]];
const tide=plain=>h('div.tide',{key:'tide','aria-hidden':'true',born:inStep},h('i.wave.c'),h('i.wave.b'),h('i.wave.a'),h('b.shore'),h('b.glow'),
  !plain&&h('b.ghosts',ghosts.map(([y,size,t,at],i)=>h('i.ghost',{key:i,css:{'--y':y+'%','--size':size+'px','--t':t+'s','--at':at+'s'}}))));
const stage=(title,lead,{acts=[],more=null,wide=false}={})=>h('div.stage',{key:'stage',css:lined()},tide(),h('div.top'+(wide?'.wide':''),{key:S.tab},h('h1',title),h('p.lead',lead),h('div.actions',acts)),more);

// ── The crossing ───────────────────────────────────────────────────────────
// Left the messages still in Slack, right the ones in ClickUp, below them a lane for every conversation on
// its way. Each small bubble is one conversation. Its colour and its sign tell its state.
const logos={slack:'{{slacklogo}}',click:'{{clicklogo}}'};
let seaWidth=0,tip=null;
const between=(x,min,max)=>Math.max(min,Math.min(max,x));
function plan(items,W){
  const narrow=W<760,left=[],way=[],right=[],step=47,spots=new Map();
  for(const x of items)(['done','look'].includes(x.phase.key)?right:x.phase.key==='move'||x.m.stats?.ok?way:left).push(x);
  way.sort((a,b)=>share(b.m)-share(a.m));
  const shown=way.slice(0,narrow?4:5),back=[...way.slice(shown.length),...left],moves=items.map(x=>x.m),count={slack:sum(moves,'left'),click:sum(moves,'ok')};
  // The number needs its room, the bubbles share the rest.
  const text=n=>Math.max(narrow?0:236,num(n).length*(narrow?20:24)+84),wide=[text(count.slack),text(count.click)],gap=26,tall=narrow?112:98;
  const free=W-wide[0]-wide[1]-gap*2-40,part=back.length+right.length?between(back.length/(back.length+right.length),.22,.78):.5;
  const room=narrow?[W*.94,W*.94]:[free*part,free*(1-part)],groups=[back,right];
  const cols=(i,cell)=>Math.max(1,Math.floor((room[i]+4)/cell)),rows=(i,cell)=>Math.ceil(groups[i].length/cols(i,cell));
  let cell=40;
  while(cell>8&&Math.max(rows(0,cell),rows(1,cell))*cell*.92>tall)cell-=2;
  const size=cell>22?cell-6:cell>12?cell-4:cell-2,high=i=>rows(i,cell)*cell*.92;
  const pile=(i,x0,y0,mirrored)=>groups[i].forEach((x,n)=>{
    const c=n%cols(i,cell),r=Math.floor(n/cols(i,cell));
    spots.set(x.id,{x:mirrored?x0-c*cell-size:x0+c*cell,y:y0+r*cell*.92,size});
  });
  const banks=[{side:'slack',n:back.length+shown.length,x:0,y:0,w:narrow?W:wide[0]},{side:'click',n:right.length,x:narrow?0:W-wide[1],y:0,w:narrow?W:wide[1]}];
  let top;
  if(narrow){
    pile(0,2,104,false);
    top=104+high(0)+(back.length?14:0);banks[1].y=top+shown.length*step+(shown.length?22:6);
    pile(1,W-2,banks[1].y+100,true);
  }else{
    for(const i of [0,1])pile(i,i?W-wide[1]-gap:wide[0]+gap,Math.max(0,(tall-high(i))/2)+4,!!i);
    top=124;
  }
  const lanes=shown.map((x,i)=>{
    const y=top+i*step,p=share(x.m);
    spots.set(x.id,{x:between(p*W-13,0,W-26),y:y+20,size:26});
    return {x,y,p};
  });
  return {height:narrow?banks[1].y+100+high(1):shown.length?top+shown.length*step:104,banks,lanes,spots,count,more:way.length-shown.length};
}
const watch=node=>new ResizeObserver(()=>{if(node.clientWidth&&node.clientWidth!==seaWidth){seaWidth=node.clientWidth;draw()}}).observe(node);
function crossing(items,unit,open){
  const W=seaWidth||Math.min(1160,(globalThis.innerWidth||1200)-40),shown=items.filter(x=>x.phase.key!=='out'),p=plan(shown,W),px=n=>Math.round(n*10)/10+'px';
  const {count}=p,units=n=>unit==='channel'?T(num(n)+' kanal',some(n,'channel')):T(num(n)+' sohbet',some(n,'conversation'));
  return h('div.sea',{key:'sea',born:watch,role:'img','aria-label':T('Slack’te '+num(count.slack)+' mesaj kaldı, '+num(count.click)+' mesaj ClickUp’a ulaştı',some(count.slack,'message')+' left in Slack, '+some(count.click,'message')+' arrived in ClickUp'),css:{'--h':px(p.height)},onpointerleave:()=>{if(tip){tip=null;draw()}}},
    p.banks.map(l=>h('div.bank',{key:l.side,'data-side':l.side,css:{'--x':px(l.x),'--y':px(l.y),'--w':px(l.w)}},
      h('span.where',h('img',{src:logos[l.side],alt:''}),l.side==='slack'?T('Slack’te','In Slack'):T('ClickUp’ta','In ClickUp')),
      h('strong',h('span',{count:count[l.side]},num(count[l.side])),h('i',T('mesaj',count[l.side]===1?'message':'messages'))),h('span.unit',units(l.n)+(l.side==='slack'&&p.more>0?T(', '+p.more+' tanesi daha yolda',', '+p.more+' more on the way'):'')))),
    p.lanes.map(({x,y,p:at},i)=>h('div.lane',{key:x.id,'data-s':x.phase.key,css:{'--y':px(y),'--p':String(at),'--pace':(4.2+i*.7).toFixed(1)+'s'}},
      // Only a transfer that is sending right now has messages on the water.
      x.phase.key==='move'&&!['quota','retry'].includes(x.m.code)&&h('span.stream',h('b',{key:'l'},h('i')),h('b',{key:'r'},h('i'))),
      h('span.laneName',x.m.label),h('span.laneNote',x.phase.key==='move'?percent(at):x.phase.text),h('i.track',h('i.wake')))),
    shown.map((x,i)=>{
      const at=p.spots.get(x.id);
      return h('i.bubble',{key:x.id,'data-s':x.phase.key,'data-tiny':at.size<18||null,css:{'--x':px(at.x),'--y':px(at.y),'--size':px(at.size),'--i':String(i%17)},onclick:()=>open(x),
        onpointerenter:()=>{tip={x:at.x+at.size/2,y:at.y,text:x.m.label+': '+x.phase.text};draw()}});
    }),
    tip&&h('span.tip',{css:{'--x':px(between(tip.x,110,W-110)),'--y':px(tip.y)}},tip.text));
}
const legendText=()=>({move:T('Taşınıyor','Moving'),ready:T('Hazır','Ready'),wait:T('İzin bekliyor','Waiting for permission'),stop:T('Karar bekliyor','Needs a decision'),scan:T('Taranıyor','Scanning'),paused:T('Duraklatıldı','Paused'),
  look:T('Kontrol bekliyor','To check'),done:T('Bitti','Done'),held:T('Bekletiliyor','Held back'),out:T('Kapsam dışı','Left out')});
// The states as large bubbles with their counts. Each opens the list behind it.
function legend(items,open){
  const n={};
  for(const x of items)n[x.phase.key]=(n[x.phase.key]||0)+1;
  return h('div.tiles',Object.entries(legendText()).filter(([k])=>n[k]).map(([k,text],i)=>h('button.tile',{key:k,type:'button','data-s':k,css:{'--i':String(i)},onclick:()=>open(k)},h('b',{count:n[k]},num(n[k])),h('span',text))));
}`,`// ── Signing in ─────────────────────────────────────────────────────────────
async function connect(provider,extra){
  const {url}=await api(provider,extra);
  if(url)location.assign(url);else await boot();
  await pause(4000);   // keep the button busy while the browser leaves
}
const seven=()=>T('İzin 7 gün sürer. İstediğin an kaldırabilirsin, çıkış yapmak izni kapatmaz.','The permission lasts 7 days. You can withdraw it at any time. Signing out does not end it.');
// The migration owner may answer for everyone who is connected. Whoever connects or gives a permission reads that beforehand.
const answers=()=>(S.board||S.me).behalf;
const dmPurpose=()=>T('Seninle birebir veya grup sohbeti olan iş arkadaşların kendi sohbetlerini taşırken, senin yazdığın mesajlar senin ClickUp hesabından gider.',
  'When colleagues move their direct or group conversations with you, the messages you wrote are sent from your ClickUp account.')
  +(answers()?T(' Kanallarda yazdıkların da bu erişimle, senin hesabından taşınır.',' What you wrote in channels is moved with this access as well, from your own account.'):'');
const dmTerms=()=>h('ul.terms',
  h('li',seven()),
  h('li',T('İzin süresince yazdığın yeni mesajlar da kapsama girer.','It also covers new messages you write during that time.')),
  answers()&&h('li',T('Geçiş sorumlusu, tek tek beklenmesin diye kanallara bağlı üyeler adına izin veriyor. İstemediğin kanalı “İzinler” sekmesinden reddedebilirsin.','So that nobody has to wait for single permissions, the migration owner allows channels on behalf of connected members. You can refuse any channel under “Permissions”.')),
  h('li',T('Mesajları yalnızca o sohbette olanlar görür. Yöneticiler özel sohbetlerin adını ve içeriğini göremez.','Only the people in a conversation see its messages. Administrators cannot see the names or the content of private conversations.')),
  h('li',T('ClickUp erişimin bu süre boyunca şifreli saklanır. Slack erişimin bu izinle saklanmaz.','Your ClickUp access is stored encrypted for that time. Your Slack access is not stored with this permission.')));
// Three messages cross the line in turn. Each has two sides: how it looks in Slack and how it arrives.
function crossingTalk(){
  const talks=[['Elif Kaya','10:24',T('14.03.2025 10:24:05 TSİ','14 Mar 2025 10:24:05 GMT+3'),T('Revize teklif ekte. Cumaya kadar onaylayalım.','The revised quote is attached. Let’s approve it by Friday.'),T('teklif-rev2.pdf','quote-rev2.pdf')],
    ['Murat Demir','10:31',T('14.03.2025 10:31:40 TSİ','14 Mar 2025 10:31:40 GMT+3'),T('Toplantıyı 14:30’a aldım, uygun mu?','I moved the meeting to 14:30, does that work?')],
    ['Zeynep Ak','11:02',T('14.03.2025 11:02:17 TSİ','14 Mar 2025 11:02:17 GMT+3'),T('Müşteri numuneleri onayladı.','The customer approved the samples.')]];
  return h('figure',h('div.flight',{'aria-hidden':'true'},talks.map(([who,at,stamp,words,paper],i)=>h('div.hop',{key:i,css:{'--i':String(i)}},h('div.leap',
      h('div.say',face(who),h('span.by',who+' ',h('time',at)),h('p',words),paper&&h('span.file',paper)),
      h('div.say.ours',face(who,true),h('span.by','Slack · '+who,h('time',stamp)),h('p',words),paper&&h('span.file',paper)))))),
    h('figcaption',T('Solda Slack’teki, sağda ClickUp’a ulaşan mesaj. Yazan kişi, tarih, yanıtlar ve dosyalar korunur.','On the left the message in Slack, on the right the one that arrived in ClickUp. Author, date, replies and files are kept.')));
}
function startView(){
  // Two permissions are ticked beforehand. What somebody cleared stays cleared, also when ClickUp has to be connected again.
  const me=S.me,linked=me.slack,wants={...me.wants,...S.find.wants};
  const want=(key,label,note)=>tick(label,wants[key],v=>{S.find.wants={...wants,[key]:v};draw()},{key,note});
  return [h('div.stage',{key:'stage',css:lined()},tide(),h('div.pitch',h('div.top',{key:'start'},
      h('h1',T('Slack’ten ClickUp’a geçiyoruz','We are moving from Slack to ClickUp')),
      h('p.lead',me.behalf?T('Yazışmaların ve dosyaların seninle gelsin. İki hesabını bağla, sohbetlerinden hangilerinin taşınacağını sen seç.','Bring your messages and files along. Connect your two accounts, then choose which conversations move.')
        :T('Yazışmaların ve dosyaların seninle gelsin. İki hesabını bağla, neyin taşınacağını sen seç.','Bring your messages and files along. Connect your two accounts, then choose what moves.')),
      me.message&&notice('bad',me.message)),crossingTalk())),
    h('section.start',
      h('ol.steps',
        h('li',{key:'slack','data-state':linked?'done':'now'},h('img',{src:logos.slack,alt:''}),
          h('div',h('strong',linked?T('Slack bağlandı','Slack is connected'):T('Slack hesabını bağla','Connect your Slack account')),h('span',linked?me.email:T('Yazışmaların buradan okunur. @{{domain}} adresini kullan.','Your messages are read from here. Use your @{{domain}} address.'))),
          linked?h('span.ok',icon(icons.check)):btn(T('Slack’i bağla','Connect Slack'),()=>connect('slack'),{kind:'main'})),
        h('li',{key:'click','data-state':linked?'now':'later',born:n=>linked&&setTimeout(()=>n.scrollIntoView({block:'nearest'}))},h('img',{src:logos.click,alt:''}),
          h('div',h('strong',T('ClickUp hesabını bağla','Connect your ClickUp account')),h('span',linked?T('Yazışmaların buraya taşınır. Bağlandığında aşağıdaki iki izni de 7 günlüğüne vermiş olursun. İstemediğinin işaretini kaldırabilirsin.','Your messages move here. Connecting also gives the two permissions below for 7 days. You can clear the box of any you do not want.'):T('Yazışmaların buraya taşınır. Önce Slack’i bağla.','Your messages move here. Connect Slack first.')),
            linked&&h('div.wants',want('dmConsent',giveDM(),dmPurpose()),
              h('details',h('summary',T('DM izni neyi kapsar?','What does the DM permission cover?')),dmTerms()),
              want('inventory',T('Özel kanallarımın adlarını geçiş sorumlusuyla paylaş','Share the names of my private channels with the migration owner'),
                T('Hiçbir kanal unutulmasın diye. Yalnızca ad, arşiv durumu ve iş e-postan görünür, mesajlar paylaşılmaz.','So that no channel is forgotten. Only the name, the archive state and your work email are visible. Messages are not shared.')),
              btn(T('ClickUp’ı bağla','Connect ClickUp'),()=>connect('clickup',{...wants,consentVersion}))))))),
  h('section.answers',h('h2',T('Merak edilenler','Common questions')),h('div',[
    [T('Slack’teki mesajlarım silinir mi?','Will my messages in Slack be deleted?'),T('Hayır. Slack’ten hiçbir şey silinmez, ClickUp’ta yeni kopyaları oluşturulur.','No. Nothing is deleted from Slack. New copies are created in ClickUp.')],
    [T('Özel mesajlarımı kim görür?','Who can see my private messages?'),T('Yalnızca o sohbette olanlar. Yöneticiler kanallarda ilerlemeyi, yazarları ve son mesajların tarihini görür. Özel sohbetlerin adını ve içeriğini göremez.','Only the people in that conversation. For channels, administrators see the progress, the authors and the dates of the last messages. They see neither the names nor the content of private conversations.')],
    [T('Sayfayı açık tutmam gerekir mi?','Do I have to keep this page open?'),T('Hayır. Aktarım arka planda sürer, istediğin zaman dönüp bakabilirsin.','No. The transfer runs in the background, and you can come back to look at any time.')],
    [T('ClickUp’ta bildirim gelir mi?','Will I get notifications in ClickUp?'),T('Taşınan her mesaj ClickUp’ta yeni mesaj sayılır, bildirim gelebilir. Geçiş bitene kadar sohbet bildirimlerini sessize alman yeterli.','Every moved message counts as a new one in ClickUp, so you may get notifications. Mute chat notifications until the migration is over.')]
  ].map(([q,a])=>h('details',{key:q},h('summary',q),h('p',a)))))];
}

// ── Permissions ────────────────────────────────────────────────────────────
// While the owner allows channels on behalf of connected members, stored Slack access can open other private channels as well.
const alsoOpens=()=>answers()&&h('li',T('Geçiş sorumlusu, üyesi olduğun başka özel kanalları da bu erişimle taşıtabilir. Bunları “İzinler” sekmesinde görür ve reddedebilirsin.','The migration owner may have other private channels you are in moved with this access as well. You see them under “Permissions” and can refuse them.'));
const channelTerms=()=>h('ul.terms',
  h('li',seven()),
  h('li',T('Kanalın geçmişi ve izin süresince yazılan yeni mesajlar senin Slack erişiminle okunur.','The channel’s history and new messages written during that time are read with your Slack access.')),
  h('li',T('Yazdıkların senin ClickUp hesabından gider. Ayrılan veya giriş yapamayan yazarların mesajları, adları ve tarihleriyle senin hesabından gönderilebilir.','What you wrote is sent from your ClickUp account. Messages of authors who left or cannot sign in may be sent from your account, with their name and date.')),
  alsoOpens(),
  h('li',T('Aynı adda bir ClickUp kanalı yoksa, aynı gizlilikte ve aynı üyelerle senin hesabınla açılır.','If ClickUp has no channel with the same name, one is created with your account, with the same visibility and the same members.')),
  h('li',T('Erişimin süre bitene kadar şifreli saklanır. Mesaj metni kaydedilmez. Yöneticiler yalnızca kanal adını, yazar adlarını, ilerlemeyi ve son 5 mesajın kimden, ne zaman geldiğini görür.','Your access is stored encrypted until the permission ends. Message text is not stored. Administrators only see the channel name, the authors’ names, the progress, and who sent the last 5 messages and when.')));
const allowText=n=>T(num(n)+' kanala izin ver','Allow '+some(n,'channel'));
async function allowChannels(sources){
  const n=sources.length,label=sources[0].entry.label;
  if(!await ask({title:n===1?T(label+' için izin ver','Allow '+label):allowText(n),ok:T('İzin ver','Allow'),
    body:()=>[n>1&&h('p.names',list(sources.map(x=>x.entry.label),12)),channelTerms(),
      S.me.admin&&sources.some(x=>x.entry.archived)&&notice('warn',T('Seçtiklerin arasında Slack’te arşivlenmiş kanal var. Böyle kanallar varsayılan olarak taşınmaz, bunları sen eklemiş olursun.','Your choice includes a channel that is archived in Slack. Such channels do not move by default. This way you add them.')),
      sources.some(x=>x.entry.shared)&&notice('warn',T('Seçtiklerin arasında başka bir şirketle paylaşılan kanal var. O kişilerin mesajları da adlarıyla taşınır, ClickUp kanalına eklenmezler.','Your choice includes a channel shared with another company. The messages of those people are moved with their names, but they are not added to the ClickUp channel.'))]}))return;
  await each(sources,source=>patient('grant',{approved:true,consentVersion,allowCreate:true,source}),x=>x.entry.label,done=>T(num(done)+' kanala izin verildi',some(done,'channel')+' allowed'),T('İzin verildi','Channel allowed'));
  S.pick.clear();
  await refresh();
  if(S.me.owner&&S.coverage)loadCoverage().catch(()=>{});
}
// Runs one request per item and reports what worked and what did not, by name. Returns the ones that worked.
async function each(items,act,name,many,single){
  const failed=[],done=[];
  for(const x of items)try{await act(x);done.push(x)}catch(e){failed.push(h('li',{key:name(x)},h('b',name(x)),' ',e.message))}
  if(done.length)toast(done.length===1&&single?single:many(done.length));
  if(failed.length){S.box={title:T(num(failed.length)+' tanesi tamamlanamadı',num(failed.length)+' could not be completed'),body:()=>[h('ul.terms',failed)]};draw()}
  return done;
}
const giveDM=()=>T('DM izni ver','Give DM permission'),stays=()=>T('Taşınmış mesajlar ClickUp’ta kalır.','Messages that have already been moved stay in ClickUp.');
async function allowDM(){
  if(!await ask({title:giveDM(),ok:giveDM(),body:()=>[h('p',dmPurpose()),dmTerms()]}))return;
  await api('grantDM',{approved:true,consentVersion});
  await refresh(true);toast(T('DM izni verildi','DM permission given'));
}
async function dropDM(){
  if(!await ask({title:T('DM iznini kaldır','Withdraw DM permission'),ok:T('İzni kaldır','Withdraw'),body:()=>[h('p',T('İş arkadaşların sohbetlerinizi taşırken senin mesajların artık senin hesabından gönderilemez. ','When colleagues move your conversations, your messages can no longer be sent from your account. ')+stays())]}))return;
  await api('revokeDM',{approved:true});
  await refresh(true);toast(T('DM izni kaldırıldı','DM permission withdrawn'));
}
async function dropPermit(id,name,text){
  if(!await ask({title:T(name+' iznini kaldır','Withdraw the permission for '+name),ok:T('İzni kaldır','Withdraw'),body:()=>[h('p',text+' '+stays())]}))return;
  await api('revoke',{id});
  await refresh();toast(T('İzin kaldırıldı','Permission withdrawn'));
}
const verify=(id,name)=>link(T('Doğrula','Check'),async()=>{await api('verifyGrant',id?{id}:{});toast(T(name+' izni çalışıyor','The permission for '+name+' works'))},{key:'verify-'+(id||'dm')});
async function catalog(){
  if(!S.channels){const {sources,kept}=await patient('channels');Object.assign(S,{channels:sources,kept})}
  draw();
  return S.channels;
}
// Channels whose permission ended or was given under earlier terms. The ones this person cannot see stay with their members.
async function renew(...wanted){
  const known=await catalog(),hits=wanted.map(w=>known.find(x=>x.entry.id===w.source)).filter(Boolean),names=list(wanted.map(w=>w.label));
  if(!hits.length)throw Error(T(names+' kanalına erişimin yok. Bir üyesinin izin vermesi gerekiyor.','You have no access to '+names+'. One of its members has to allow it.'));
  await allowChannels(hits);
}
// Progress of a channel this person allowed: only its state and how far it is.
const progressOf=m=>phase({next:0,...m});
const stateOf=m=>{
  const p=progressOf(m);
  return p.key==='wait'?m.code==='reader'?T('Bir üyenin iznini yenilemesi bekleniyor','Waiting for a member to renew the permission'):T('Diğer yazarların izni bekleniyor','Waiting for the permission of other authors'):['stop','held'].includes(p.key)?T('Yöneticinin kararı bekleniyor','Waiting for an administrator’s decision')
    :p.key==='ready'?T('Yönetici başlatacak','An administrator will start it'):p.key==='move'?T('Taşınıyor, ','Moving, ')+percent(share(m)):p.text;
};
const until=t=>T('Bitiş '+when(t)+', '+span(t-now())+' kaldı','Ends '+when(t)+', '+span(t-now())+' left');
const endings=()=>({expired:T('Süre doldu','Expired'),withdrawn:T('İzin kaldırıldı','Withdrawn'),replaced:T('Yeni izinle değiştirildi','Replaced by a newer permission')});
function permitsView(){
  const b=S.board,me=S.me,active=b.grants.filter(g=>g.active),ended=b.grants.filter(g=>!g.active&&!active.some(a=>a.source===g.source));
  const row=(key,look,name,note,...acts)=>h('li',{key,...(typeof look==='boolean'?{'data-ok':String(look)}:{'data-s':look})},typeof look==='boolean'?ticked(look):mark(look),h('div',h('strong',name),h('span',note)),h('div.acts',acts));
  const allowed=new Set(active.filter(g=>!g.old).map(g=>g.source)),open=(S.channels||[]).filter(x=>!allowed.has(x.entry.id));
  const seen=open.filter(x=>matches(x.entry.label,S.find.catalog)&&(S.find.kind==='private'?x.entry.private:S.find.kind==='public'?!x.entry.private:true)),chosen=open.filter(x=>S.pick.has(x.entry.id));
  const usual=seen.filter(x=>!x.entry.archived),every=usual.length>0&&usual.every(x=>S.pick.has(x.entry.id));   // archived ones are only ticked one by one
  const drop=T('Kaldır','Withdraw'),talks=T('Sohbet aktarımı','moving your conversations');
  return [stage(T('İzinlerin','Your permissions'),T('Her izin 7 gün sürer. Çıkış yapmak izni kapatmaz, buradan istediğin an kaldırabilirsin.','Each permission lasts 7 days. Signing out does not end it. You can withdraw it here at any time.')),
    needsBlock(),spokenBlock(),
    h('section',h('h2',T('Geçerli izinler','Active permissions')),h('ul.rows',
      row('dm',!!me.dmPermission,T('DM izni','DM permission'),me.dmUnknown?T('Şu anda kontrol edilemiyor. Sayfayı yenile.','It cannot be checked right now. Reload the page.'):me.dmPermission?until(me.dmExpires):T('Kapalı. Sohbet arkadaşların senin yazdıklarını taşıyamaz.','Off. The people you talk to cannot move what you wrote.'),
        me.dmPermission?[verify('',T('DM','direct messages')),link(drop,dropDM,{key:'drop-dm'})]:btn(giveDM(),allowDM,{disabled:!me.vault})),
      b.dm&&row('job',true,T('Sohbet aktarımı','Moving your conversations'),until(b.dm.expiry),verify(b.dm.id,talks),
        link(drop,()=>dropPermit(b.dm.id,talks,T('Süren sohbet aktarımların durur.','Transfers of your conversations that are still running will stop.')),{key:'drop-job'})),
      active.map(g=>row(g.id,g.old?'wait':g.move?progressOf(g.move).key:'ready',g.label,(g.old?T('Eski koşullarla verildi. Yeni mesajları kapsaması için yenile. ','Given under earlier terms. Renew it to cover new messages. '):'')+(g.move?stateOf(g.move)+'. ':'')+until(g.expiry),
        g.old?btn(T('Yenile','Renew'),()=>renew(g),{key:'renew-'+g.id}):verify(g.id,g.label),
        link(drop,()=>dropPermit(g.id,g.label,T('Kanal artık senin erişiminle okunamaz ve yeni mesajların taşınamaz.','The channel can no longer be read with your access, and your new messages cannot be moved.')),{key:'drop-'+g.id}))),
      ended.map(g=>row(g.id,'out',g.label,endings()[g.flag]||T('İzin kapandı','The permission has ended'),btn(T('Yeniden izin ver','Allow again'),()=>renew(g),{key:'again-'+g.id}))))),
    h('section',{id:'katalog'},h('h2',T('Kanal izni ver','Allow channels')),
      h('p.hint',T('Bir kanalın taşınabilmesi için en az bir üyesinin izin vermesi yeterli. Aktarımı yöneticiler başlatır.','A channel can move once one of its members allows it. Administrators start the transfer.')),
      !S.channels?h('p.quiet',T('Kanallar yükleniyor…','Loading channels…')):[
        h('div.tools',search('catalog',T('Kanal ara','Search channels')),segments(T('Kanal türü','Channel type'),S.find.kind||'',[['',T('Tümü','All'),open.length],['public',T('Herkese açık','Public')],['private',T('Özel','Private')]],v=>{S.find.kind=v}),
          link(every?T('Seçimi kaldır','Clear selection'):T('Görünenleri seç','Select all shown'),()=>{for(const x of usual)S.pick[every?'delete':'add'](x.entry.id)},{key:'all-channels',disabled:!usual.length})),
        h('ul.rows.picks',seen.slice(0,400).map(x=>h('li',{key:x.entry.id},tick(x.entry.label,S.pick.has(x.entry.id),v=>{S.pick[v?'add':'delete'](x.entry.id);draw()},
          {note:[x.entry.private?T('Özel kanal','Private channel'):'',x.entry.archived?T('Slack’te arşivlenmiş','archived in Slack'):'',x.entry.shared?T('başka bir şirketle paylaşılıyor','shared with another company'):''].filter(Boolean).join(', ')})))),
        !seen.length&&h('p.quiet',S.channels.length?open.length?noChannel():T('Erişebildiğin bütün kanallara izin verdin.','You have allowed every channel you can access.'):T('Erişebildiğin bir kanal bulunamadı.','There is no channel you can access.')),
        S.kept>0&&h('p.hint',T('Slack’te arşivlenmiş '+num(S.kept)+' kanal bu listede yok, varsayılan olarak taşınmazlar. Taşınması gereken varsa geçiş yöneticisine söyle.',some(S.kept,'channel')+' archived in Slack '+(S.kept===1?'is':'are')+' not on this list and '+(S.kept===1?'does':'do')+' not move by default. If one has to move, tell a migration administrator.'))],
      chosen.length>0&&h('div.sticky',h('span',T(num(chosen.length)+' kanal seçildi',some(chosen.length,'channel')+' selected')),btn(allowText(chosen.length),()=>allowChannels(chosen),{kind:'main',key:'allow-chosen'}))),
    h('section',h('h2',T('Özel kanallarının adları','Names of your private channels')),
      h('p.hint',b.index?!b.index.count?T('Özel kanalın olmadığı için paylaşılan bir ad yok.','You have no private channels, so there are no names to share.')
        :T(num(b.index.count)+' özel kanalının adı '+when(b.index.until)+' tarihine kadar geçiş sorumlusuna görünüyor.','The migration owner can see the names of your private channels ('+num(b.index.count)+') until '+when(b.index.until)+'.')
        :T('Paylaşırsan geçiş sorumlusu, henüz kimsenin izin vermediği özel kanalları görür ve hiçbiri unutulmaz. Yalnızca ad, arşiv durumu ve iş e-postan paylaşılır.','If you share them, the migration owner can see private channels nobody has allowed yet, so none is forgotten. Only the name, the archive state and your work email are shared.')),
      b.index?btn(T('Paylaşımı kaldır','Stop sharing'),async()=>{await api('dropIndex',{approved:true});await refresh();toast(T('Paylaşım kaldırıldı','Sharing stopped'))})
        :btn(T('Kanal adlarını paylaş','Share channel names'),async()=>{const {count}=await patient('shareIndex',{approved:true});await refresh();toast(T(num(count)+' kanal adı paylaşıldı',some(count,'channel name')+' shared'))})),
    h('section',h('h2',T('Oturum','Session')),h('p.hint',T(me.email+' olarak bağlısın. Oturum '+when(me.sessionExpires)+' tarihinde kapanır.','You are signed in as '+me.email+'. The session ends on '+when(me.sessionExpires)+'.')),btn(T('Çıkış yap','Sign out'),leave,{key:'leave-2'}))];
}
// The migration owner may allow channels on behalf of connected members. Whoever does not want that says so here, before or
// after it happens, for one channel or for all of them. It is their last word until they allow the channel themselves.
const refuse=()=>T('Reddet','Refuse'),refuseAll=()=>T('Hepsini reddet','Refuse all');
// Whoever refused a channel, or withdrew their permission for it, is not asked again. They can still allow it.
const saidNo=n=>S.board.apart||S.board.grants.find(g=>g.source===n.entry.id)?.flag==='withdrawn';   // the latest comes first
const askedFor=()=>S.board.needs.filter(n=>!saidNo(n));
async function sayNo(x){
  const [title,ok,text]=x?[T(x.label+' için izni reddet','Refuse the permission for '+x.label),refuse(),T('Bu kanal senin Slack erişiminle okunmaz, yazdıkların senin hesabından gönderilmez. Geçiş sorumlusu da senin adına izin veremez. Fikrini değiştirirsen kendin izin verebilirsin.','This channel is not read with your Slack access, and what you wrote in it is not sent from your account. The migration owner cannot allow it on your behalf either. If you change your mind, you can allow it yourself.')]
    :[refuseAll(),refuseAll(),T('Geçiş sorumlusu senin adına hiçbir kanala izin veremez, sonradan eklenenlere de. Kanallar senin kendi iznini bekler.','The migration owner cannot allow any channel on your behalf, including ones that are added later. Channels wait for your own permission.')];
  if(!await ask({title,ok,body:()=>[h('p',text),h('p',T('Yöneticiler beklemeden taşımaya karar verirse mesajların, başında adın ve tarihiyle başka bir üyenin hesabından gider. ','If administrators decide not to wait, your messages are sent from another member’s account with your name and date. ')+stays())]}))return;
  await api('decline',x?{source:x.source}:{all:true});
  await refresh();toast(x?T('İzin reddedildi','Permission refused'):T('Hepsi reddedildi','All refused'));
}
function spokenBlock(){
  const {spoken,apart}=S.board;
  if(!spoken.length&&!apart&&!answers())return null;
  return h('section',{key:'spoken',id:'adina'},h('h2',T('Senin adına izin verilen kanallar','Channels allowed on your behalf')),
    h('p.hint',apart?T('Bunu kapattın. Kanallar senin kendi iznini bekliyor.','You turned this off. Channels wait for your own permission.')
      :!spoken.length?T('Geçiş sorumlusu, bağlı üyeler adına kanallara izin veriyor. Şu anda senin adına izin verdiği kanal yok.','The migration owner allows channels on behalf of connected members. There is none for you at the moment.')
      :T('Tek tek beklenmesin diye geçiş sorumlusu bu kanallara senin adına izin verdi. Yazdıkların senin ClickUp hesabından gider. İstemediğini reddedebilirsin.','So that nobody has to wait for single permissions, the migration owner allowed these channels on your behalf. What you wrote is sent from your ClickUp account. You can refuse any of them.')
        +(spoken.some(x=>x.reads)?T(' Slack erişiminle okunan kanallarda, giriş yapamayan üyelerin mesajları da adları ve tarihleriyle senin hesabından gidebilir.',' In channels read with your Slack access, messages of members who cannot sign in may also be sent from your account, with their name and date.'):'')),
    spoken.length>0&&h('ul.rows',spoken.map(x=>h('li',{key:x.source,'data-s':progressOf(x.move).key},mark(progressOf(x.move).key),h('div',h('strong',x.label),h('span',(x.reads?T('Slack erişiminle okunuyor. ','Read with your Slack access. '):'')+stateOf(x.move))),
      h('div.acts',link(refuse(),()=>sayNo(x),{key:'decline-'+x.source}))))),
    apart?btn(T('Yeniden aç','Turn it on again'),async()=>{await api('decline',{all:false});await refresh();toast(T('Yeniden açıldı','Turned on again'))},{key:'decline-off'})
      :link(refuseAll(),()=>sayNo(),{key:'decline-all'}));
}
const noChannel=()=>T('Bu aramaya uyan kanal yok.','No channel matches this search.');
function needsBlock(){
  const {needs,spoken}=S.board,open=askedFor();
  if(!needs.length)return null;
  return h('section.asked',{key:'needs'},h('h2',T('Senden izin bekleyen kanallar','Channels waiting for your permission')),
    h('ul.rows',needs.map(n=>h('li',{key:n.entry.id,'data-s':saidNo(n)?'out':'wait'},mark(saidNo(n)?'out':'wait'),h('div',h('strong',n.entry.label),h('span',saidNo(n)?T('Buna izin vermiyorsun. Fikrini değiştirirsen izin verebilirsin.','You do not allow this one. You can still change your mind.'):n.n?T(num(n.n)+' mesajın bu izni bekliyor',num(n.n)+' of your messages '+(n.n===1?'needs':'need')+' this permission'):T('Kanalın okunması için senin veya başka bir üyesinin izni gerekiyor','The channel can be read once you or another member allow it'))),
      h('div.acts',!saidNo(n)&&link(refuse(),()=>sayNo({source:n.entry.id,label:n.entry.label}),{key:'no-'+n.entry.id}),btn(T('İzin ver','Allow'),()=>allowChannels([n]),{key:'need-'+n.entry.id}))))),
    open.length>1&&h('div.bulk',btn(T(num(open.length)+' kanalın hepsine izin ver','Allow all '+num(open.length)+' channels'),()=>allowChannels(open),{kind:'main',key:'need-all'}),!spoken.length&&!answers()&&link(refuseAll(),()=>sayNo(),{key:'no-all'})));
}

// ── Conversations ──────────────────────────────────────────────────────────
// The label of a signed choice goes back unchanged, so notes to oneself only get their name on the page.
const ownNotes=()=>T('Kendime mesajlar','Notes to yourself'),nameOf=entry=>entry.self?ownNotes():entry.label;
async function loadDMs(){
  const mine=S.dms={rows:[],loading:true,left:0,access:null,warning:'',error:''},queue=[null];
  draw();
  try{
    while(queue.length){
      const batch=queue.shift(),j=await patient('listDMs',batch?{batch}:{},()=>S.dms!==mine);
      if(S.dms!==mine)return;
      mine.rows.push(...j.sources);mine.access??=j.access;mine.warning=j.warning||mine.warning;
      queue.unshift(...j.batches);mine.left=queue.length;draw();
      if(j.wait)await pause(j.wait*1000);
    }
  }catch(e){mine.error=e.message}
  finally{mine.loading=false;draw()}
}
const standing=x=>({self:T('Kendi notların, yalnızca sana görünür','Your own notes, visible only to you'),ready:x.entry.group?T('Herkes izin verdi','Everyone gave permission'):T('Karşı taraf izin verdi','The other person gave permission'),
  wait:T('İzni bekleniyor: ','Waiting for the permission of ')+list(x.who||[]),vault:T('Karşı taraf artık şirkette değil. Yalnızca senin göreceğin bir arşiv kanalına taşınır.','The other person is no longer in the company. It is moved to an archive channel that only you can see.'),
  noclick:T(list(x.who||[])+' için ClickUp hesabı açılmalı','A ClickUp account is needed for '+list(x.who||[]))})[x.status];
const moveText=n=>T(num(n)+' sohbeti taşı','Move '+some(n,'conversation')),startText=()=>T('Aktarımı başlat','Start transfer'),againText=()=>T('Yeniden izin ver','Give permission again');
async function moveDMs(sources){
  const n=sources.length,waiting=sources.filter(x=>x.status==='wait').length,name=nameOf(sources[0].entry);
  const form=await ask({title:n===1?T(name+' sohbetini taşı','Move the conversation “'+name+'”'):moveText(n),ok:startText(),form:{archive:false},body:f=>[
    h('ul.terms',
      h('li',T('Sohbetler arka planda taşınır, sayfayı kapatabilirsin.','Conversations are moved in the background. You can close this page.')),
      h('li',T('Slack ve ClickUp erişimin en çok 7 gün şifreli saklanır. İzinler sekmesinden istediğin an durdurabilirsin.','Your Slack and ClickUp access is stored encrypted for up to 7 days. You can stop at any time under Permissions.')),
      alsoOpens(),
      h('li',T('Karşı tarafın mesajları, DM izni verdiyse kendi hesabından gider.','Messages of the other person are sent from their own account if they gave DM permission.')),
      h('li',T('ClickUp bildirim gönderebilir. Aktarım sürerken sohbet bildirimlerini sessize al.','ClickUp may send notifications. Mute chat notifications while the transfer runs.'))),
    waiting>0&&tick(T('İzin vermeyenlerin mesajlarını benim hesabımdan gönder','Send the messages of people without permission from my account'),f.archive,v=>{f.archive=v;draw()},
      {note:T(num(waiting)+' sohbette karşı tarafın izni yok. İşaretlersen mesajları, başında adı ve tarihiyle senin hesabından gider. İşaretlemezsen sohbet izin gelene kadar bekler.',
        'The other person’s permission is missing in '+some(waiting,'conversation')+'. If you tick this, their messages are sent from your account with their name and date. If you do not, the conversation waits until the permission arrives.')})]});
  if(!form)return;
  for(let i=0;i<n;i+=40)await patient('moveDMs',{approved:true,consentVersion,archive:form.archive,sources:sources.slice(i,i+40).map(({entry,proof})=>({entry,proof}))});
  S.pick.clear();
  await refresh();toast(n===1?T('Aktarım başladı','Transfer started'):T(num(n)+' sohbetin aktarımı başladı','Transfer of '+some(n,'conversation')+' started'));
}
const op=(m,name,done,extra={})=>async()=>{await api('move',{id:m.id,op:name,confirmed:true,...extra});await refresh();toast(done)};
const said={pause:()=>[T('Duraklat','Pause'),T('Duraklatıldı','Paused')],go:()=>[T('Devam ettir','Continue'),T('Aktarım sürüyor','The transfer is running')],review:()=>T('İncele','Review'),fresh:()=>T('Yeni mesajları al','Get new messages'),looking:()=>T('Yeni mesajlar aranıyor','Looking for new messages')};
// What was started can be cancelled until it is complete. A channel that was not started yet is left out instead.
const endable=m=>(m.goal==='send'||m.stats.ok>0)&&m.code!=='lost'&&!['done','look','out'].includes(m.phase.key);
const cancelLink=m=>endable(m)&&link(T('İptal et','Cancel'),()=>cancelMoves([m]),{key:'cancel-'+m.id}),cancelAll=n=>T(num(n)+' aktarımı iptal et','Cancel '+some(n,'transfer'));
async function cancelMoves(moves){
  const n=moves.length,m=moves[0],name=m.label,talk=m.kind!=='channel',late=moves.filter(x=>x.finished&&x.stats.ok),every=late.length===n;
  if(!await ask({title:n>1?T(num(n)+' aktarım iptal edilsin mi?','Cancel '+some(n,'transfer')+'?'):talk?T(name+' sohbetinin aktarımı iptal edilsin mi?','Cancel the transfer of the conversation “'+name+'”?'):T(name+' aktarımı iptal edilsin mi?','Cancel the transfer of '+name+'?'),
    ok:n>1?T('Hepsini iptal et','Cancel all'):T('Aktarımı iptal et','Cancel transfer'),back:T('Geri dön','Go back'),body:()=>[
    n>1&&h('p.names',list(moves.map(x=>x.label),14,talk?'; ':', ')),   // a group is a list of names itself
    h('ul.terms',
      h('li',T('Taşınmış mesajlar ClickUp’ta kalır, sıradakiler taşınmaz. Slack’ten hiçbir şey silinmez.','Messages that have already been moved stay in ClickUp, the others do not move. Nothing is deleted from Slack.')),
      late.length>0&&h('li',n===1?T('Daha önce bitmişti, bitenler arasında kalır. Yalnızca yeni mesajların aktarımı durur.','It was finished before and stays with the finished ones. Only the transfer of new messages stops.')
        :T('Daha önce bitmiş olan '+num(late.length)+' tanesi bitenler arasında kalır, yalnızca yeni mesajların aktarımı durur.','Those that were finished before ('+num(late.length)+') stay with the finished ones. Only the transfer of new messages stops.')),
      !every&&h('li',(talk?T('“Taşınmayı bekleyenler” listesine döner, oradan yeniden seçebilirsin.','What you cancel returns to the list “Not moved yet”, where you can choose it again.')
        :T('“Kapsam dışı” listesine geçer, oradan yeniden kapsama alıp başlatabilirsin.','What you cancel goes to the list “Left out”, where you can include it again and then start it.'))
        +T(' Aktarım kaldığı yerden sürer, hiçbir mesaj iki kez gönderilmez.',' The transfer continues where it stopped, and nothing is sent twice.')),
      talk&&h('li',T('Sohbet aktarımı iznin açık kalır. İstersen onu “İzinler” sekmesinden kaldırabilirsin.','Your permission for moving conversations stays active. You can withdraw it under “Permissions”.')))]}))return;
  await each(moves,x=>api('move',{id:x.id,op:'out',confirmed:true}),x=>x.label,done=>T(num(done)+' aktarım iptal edildi',some(done,'transfer')+' cancelled'),T('Aktarım iptal edildi','Transfer cancelled'));
  await refresh();
}
function dmActs(m,source){
  const k=m.phase.key,again=m.code==='reader',[pauseText,paused]=said.pause(),[goText,running]=said.go();
  return [
    again&&source&&btn(againText(),()=>moveDMs([source]),{key:'again-'+m.id}),
    k==='wait'&&m.code==='perm'&&!m.opts.archive&&link(T('Beklemeden taşı','Move without waiting'),async()=>{
      if(!await ask({title:T('İzin beklemeden taşı','Move without waiting for permission'),ok:T('Beklemeden taşı','Move without waiting'),body:()=>[h('p',T('Karşı tarafın mesajları, başında adı ve tarihiyle senin hesabından gönderilir. Sohbeti yine yalnızca katılımcıları görür.','Messages of the other person are sent from your account, with their name and date. Still only the people in the conversation can see it.'))]}))return;
      await op(m,'options',T('Mesajlar senin hesabından gönderilecek','Messages will be sent from your account'),{archive:true})()},{key:'solo-'+m.id}),
    ['look','stop'].includes(k)&&(m.stats.fix>0||m.code==='breaker')&&btn(said.review(),()=>showIssues(m),{key:'issues-'+m.id}),
    ['move','scan','wait'].includes(k)&&!again&&link(pauseText,op(m,'pause',paused),{key:'pause-'+m.id}),
    ['paused','stop','ready'].includes(k)&&btn(k==='ready'?T('Başlat','Start'):goText,op(m,'start',running),{key:'go-'+m.id}),
    ['done','look'].includes(k)&&link(said.fresh(),op(m,'sync',said.looking()),{key:'sync-'+m.id}),
    cancelLink(m),
    // The archive of a conversation is a channel. It can be deleted in ClickUp and filled again.
    m.vault&&['done','look','paused'].includes(k)&&m.stats.ok>0&&link(overText(),()=>startOver([m]),{key:'over-'+m.id})];
}
function dmsView(){
  const d=S.dms||{rows:[],loading:true},q=S.find.dm,kind=S.find.dmKind||'',by=new Map(d.rows.map(x=>[x.entry.id,x]));
  const moves=S.board.dms.map(m=>({...m,phase:phase(m)})).sort((a,b)=>Number(['done'].includes(a.phase.key))-Number(['done'].includes(b.phase.key))||a.label.localeCompare(b.label,'tr'));
  const started=new Set(moves.map(m=>m.source)),dropped=new Map(S.board.cancelled.map(x=>[x.source,x.ok])),blocked=x=>x.status==='noclick'||x.entry.group&&!d.access?.history;
  const rest=d.rows.filter(x=>!started.has(x.entry.id)),type=x=>x.entry.group?'group':'dm';
  const seen=rest.filter(x=>matches(nameOf(x.entry),q)&&(!kind||type(x)===kind)),free=seen.filter(x=>!blocked(x)&&!dropped.has(x.entry.id)),chosen=rest.filter(x=>S.pick.has(x.entry.id)&&!blocked(x));
  const open=moves.filter(endable),ended=moves.filter(m=>m.code==='reader'),revive=ended.map(m=>by.get(m.source)).filter(Boolean);
  return [stage(T('Sohbetlerin','Your conversations'),T('Birebir ve grup sohbetlerin, kendine yazdığın notlarla birlikte taşınır. Sohbetin dışındaki kimse, yöneticiler dahil, göremez.','Direct and group conversations are moved, along with the notes you wrote to yourself. Nobody outside a conversation can see it, not even administrators.')),
    ended.length>0&&notice('warn',h('p',h('b',T(num(ended.length)+' sohbetin aktarımı durdu.','The transfer of '+some(ended.length,'conversation')+' has stopped.')),T(' 7 günlük aktarım iznin bitti veya kaldırıldı. Yeniden izin verirsen kaldığı yerden sürer.',' Your 7-day permission expired or was withdrawn. Give it again and the transfer continues where it stopped.')),
      btn(againText(),()=>moveDMs(revive),{key:'revive',disabled:!revive.length})),
    moves.length>0&&h('section',{key:'moves'},h('h2',T('Taşınanlar','Your transfers')),
      h('ul.rows.moves',moves.map((m,i)=>h('li',{key:m.id,'data-s':m.phase.key,css:{'--i':String(i)}},mark(m.phase.key),h('div',h('strong',m.label),h('span',stateText(m))),
        progress(m),h('div.acts',dmActs(m,by.get(m.source)))))),
      open.length>1&&h('div.bulk',btn(cancelAll(open.length),()=>cancelMoves(open),{key:'cancel-all'}))),
    h('section',{key:'rest'},h('h2',moves.length?T('Taşınmayı bekleyenler','Not moved yet'):T('Hangilerini taşıyalım?','Which ones should we move?')),
      h('div.tools',search('dm',T('Kişi ara','Search people')),segments(T('Sohbet türü','Conversation type'),kind,[['',T('Tümü','All'),rest.length],['dm',T('Birebir','Direct')],['group',T('Grup','Group')]],v=>{S.find.dmKind=v}),
        link(free.length&&free.every(x=>S.pick.has(x.entry.id))?T('Seçimi kaldır','Clear selection'):T('Görünenleri seç','Select all shown'),()=>{const all=free.every(x=>S.pick.has(x.entry.id));for(const x of free)S.pick[all?'delete':'add'](x.entry.id)},{key:'all-dms',disabled:!free.length}),
        link(T('Listeyi yenile','Reload list'),loadDMs,{key:'reload-dms',disabled:d.loading})),
      d.access?.note&&rest.some(x=>x.entry.group)&&notice('warn',d.access.note),d.warning&&notice('warn',d.warning),d.error&&notice('bad',d.error),
      h('ul.rows.picks',seen.slice(0,400).map((x,i)=>h('li',{key:x.entry.id,css:{'--i':String(i)}},face(nameOf(x.entry),!blocked(x)&&x.status!=='wait'),
        tick(nameOf(x.entry),S.pick.has(x.entry.id)&&!blocked(x),v=>{S.pick[v?'add':'delete'](x.entry.id);draw()},{note:[dropped.has(x.entry.id)&&cancelled(dropped.get(x.entry.id)),standing(x)].filter(Boolean).join('. '),disabled:blocked(x)}),
        !blocked(x)&&h('div.acts',link(T('Mesaj seç','Choose messages'),()=>openPicker(x),{key:'pick-'+x.entry.id}))))),
      d.loading?h('p.quiet',d.rows.length?T('Grup sohbetleri yükleniyor, '+num(d.left)+' sayfa kaldı…','Loading group conversations, '+some(d.left,'page')+' left…'):T('Sohbetler yükleniyor…','Loading conversations…'))
        :!seen.length&&!d.error&&h('p.quiet',rest.length?T('Bu aramaya uyan sohbet yok.','No conversation matches this search.'):d.rows.length?T('Bütün sohbetlerin taşınıyor veya taşındı.','All your conversations are moving or have moved.'):T('Taşınacak sohbet bulunamadı.','There are no conversations to move.')),
      chosen.length>0&&h('div.sticky',h('span',T(num(chosen.length)+' sohbet seçildi',some(chosen.length,'conversation')+' selected')),btn(moveText(chosen.length),()=>moveDMs(chosen),{kind:'main',key:'move-chosen'})))];
}

// ── Choosing single messages ───────────────────────────────────────────────
function openPicker(source){
  const P={source,range:'20',rows:[],chosen:new Set(),working:'',stop:false,to:'',ready:false};
  S.box={title:nameOf(source.entry),wide:true,body:()=>pickerBody(P),foot:()=>pickerFoot(P),closed(){P.stop=true}};
  draw();
}
async function readMessages(P){
  Object.assign(P,{rows:[],chosen:new Set(),stop:false,ready:false,working:T('Mesajlar okunuyor…','Reading messages…')});draw();
  const seen=new Set(),want=P.range==='all'?Infinity:Number(P.range),stopped=()=>P.stop;
  const add=rows=>{for(const r of rows)if(!seen.has(r.ts)){seen.add(r.ts);P.rows.push(r)}P.rows.sort((a,b)=>b.ts.localeCompare(a.ts));P.working=T(num(P.rows.length)+' mesaj okundu…',some(P.rows.length,'message')+' read…');draw()};
  try{
    let before,mains=0;
    do{
      const j=await patient('preview',{source:P.source,remaining:want===Infinity?'all':want-mains,...(before?{before}:{})},stopped);
      P.to=j.vault?T('Yalnızca senin göreceğin arşiv kanalı','An archive channel that only you can see'):j.recipients.join(', ');
      mains+=j.rows.length;add(j.rows);
      for(const parent of j.threads){
        let cursor='';
        do{
          if(P.stop)return;
          const t=await patient('preview',{source:P.source,remaining:50,parent,...(cursor?{cursor}:{})},stopped);
          add(t.rows);cursor=t.cursor;
        }while(cursor);
      }
      before=j.next;
    }while(before&&mains<want&&!P.stop);
    P.ready=true;
  }finally{P.working='';draw()}
}
async function sendMessages(P){
  const todo=P.rows.filter(r=>P.chosen.has(r.ts)).sort((a,b)=>a.ts.localeCompare(b.ts));
  P.stop=false;
  let n=0;
  for(const r of todo){
    if(P.stop)break;
    n++;P.working=T(num(n)+' / '+num(todo.length)+' gönderiliyor…','Sending '+num(n)+' of '+num(todo.length)+'…');draw();
    try{
      const j=await patient('send',{source:P.source,share:true,ts:r.ts,parent:r.parent,rev:r.rev},()=>P.stop);
      Object.assign(r,{result:j.status,done:j.state==='ok',open:j.open,skip:j.state==='ok'?'':r.skip});
    }catch(e){r.result=e.message;r.failed=true}
    P.chosen.delete(r.ts);
  }
  P.working='';draw();
}
function pickerBody(P){
  const free=P.rows.filter(r=>!r.skip&&!r.done);
  return [h('div.tools',segments(T('Mesaj aralığı','Range of messages'),P.range,[['20',T('Son 20','Last 20')],['100',T('Son 100','Last 100')],['all',T('Tümü','All')]],v=>{P.range=v}),
      btn(P.ready?T('Yeniden oku','Read again'):T('Mesajları göster','Show messages'),()=>readMessages(P),{key:'read',disabled:!!P.working}),
      free.length>0&&link(free.every(r=>P.chosen.has(r.ts))?T('Seçimi kaldır','Clear selection'):T('Uygun olanları seç','Select all that can be moved'),()=>{const all=free.every(r=>P.chosen.has(r.ts));for(const r of free)P.chosen[all?'delete':'add'](r.ts)},{key:'all-messages'})),
    P.to&&h('p.hint',T('Gideceği yer: ','They go to: '),h('b',P.to)),
    !P.rows.length&&h('p.quiet',P.working||(P.ready?T('Bu aralıkta mesaj yok.','There are no messages in this range.'):T('Yalnızca seçtiğin mesajlar gönderilir. Başlamak için bir aralık seç.','Only the messages you select are sent. Choose a range to begin.'))),
    h('ul.messages',P.rows.map(r=>h('li',{key:r.ts,'data-off':r.skip||r.done?true:null},
      h('label',h('input',{type:'checkbox',checked:P.chosen.has(r.ts),disabled:!!r.skip||r.done||!!P.working,onchange:e=>{P.chosen[e.target.checked?'add':'delete'](r.ts);draw()}}),
        h('span.by',h('b',r.author),' ',moment(Number(r.ts)),r.parent&&T(' (yanıt)',' (reply)'))),
      r.text&&h('p',r.text),r.files.map((f,i)=>h('span.file',{key:i+f.name},f.name)),
      r.lost.length>0&&h('p.lost',T('Taşınamayacak: ','Cannot move: ')+r.lost.join(', ')),
      (r.result||r.skip)&&h('p.state',{'data-bad':r.failed||r.open||null},r.result||r.skip),
      r.open&&h('div.acts',link(T('ClickUp’ta var','It is in ClickUp'),async()=>{await api('settle',{source:P.source,ts:r.ts,how:'seen'});Object.assign(r,{open:false,done:true,result:T('ClickUp’ta görüldü','Seen in ClickUp')})},{key:'seen-'+r.ts}),
        link(T('Yok, yeniden gönderilsin','It is not there, send it again'),async()=>{await api('settle',{source:P.source,ts:r.ts,how:'resend'});await readMessages(P)},{key:'resend-'+r.ts})))))];
}
function pickerFoot(P){
  return [h('span.quiet',P.working||(P.chosen.size?T(num(P.chosen.size)+' mesaj seçildi',some(P.chosen.size,'message')+' selected'):'')),
    P.working?h('button.btn',{type:'button',onclick:()=>{P.stop=true;draw()}},T('Durdur','Stop'))
      :btn(P.chosen.size?T(num(P.chosen.size)+' mesajı gönder','Send '+some(P.chosen.size,'message')):T('Mesaj seç','Select messages'),()=>sendMessages(P),{kind:'main',key:'send-chosen',disabled:!P.chosen.size})];
}`,`// ── Channel transfers (administrators) ─────────────────────────────────────
const whyText=()=>({'skip:system':T('Slack sistem kaydı','Slack system notices'),'skip:bot':T('uygulama mesajı','app messages'),'skip:empty':T('boş kayıt','empty records'),'skip:gone':T('Slack’te silinmiş dosya','files deleted in Slack'),
  'skip:deleted':T('Slack’te silinmiş mesaj','messages deleted in Slack'),'skip:other':T('desteklenmeyen kayıt','unsupported records'),'skip:left-out':T('taşınmaması seçilen','left in Slack on purpose'),
  'fix:file':T('dosyası eksik','missing file'),'fix:rejected':T('ClickUp’ın reddettiği','refused by ClickUp'),'fix:denied':T('yazma yetkisi olmayan','no right to post'),'fix:net':T('bağlantı nedeniyle gitmeyen','connection problem'),
  'fix:unsure':T('sonucu belirsiz','unclear result'),'ok:refs':T('eki kontrol edilebilir','files worth a look'),'ok:differs':T('görünümü kontrol edilebilir','text may look different')});
// What went into a channel that was deleted is not in ClickUp any more, so all of it counts as still to go.
const present=m=>m.code==='lost'?{...m,stats:{...m.stats,left:m.stats.total-m.stats.skip,ok:0,fix:0,look:0,why:{}}}:m;
const channels=()=>S.board.channels.map(present).map(m=>({...m,phase:phase(m)})).sort((a,b)=>a.label.localeCompare(b.label,'tr'));
const asItems=moves=>moves.map(m=>({id:m.id,m,phase:m.phase}));
// These stay in Slack, so they do not count for how far the migration is: left out by a person, or held back by default.
const staysBehind=m=>['out','held'].includes(m.phase.key);
const waitingAuthors=moves=>{
  const by=new Map();
  for(const m of moves)if(!staysBehind(m))for(const a of m.authors)if(a.state==='wait')by.set(a.name,[...(by.get(a.name)||[]),m.label]);
  return by;
};
// People without a permission in these channels: connected ones, whom the owner can answer for, others, and those who withdrew theirs.
const lacking=(moves,tie)=>new Set(moves.filter(m=>!staysBehind(m)).flatMap(m=>m.authors.filter(a=>a.state==='wait'&&a.tie===tie).map(a=>a.name)));
// Written in the language the page is in. For a colleague who reads the other one, switch the page first.
const reminder=(who,items)=>T('Merhaba','Hi')+(who?' '+who.split(' ')[0]:'')+T(', Slack’ten ClickUp’a geçiyoruz. Yazışmaların taşınması için senden şunlar bekleniyor:\\n',', we are moving from Slack to ClickUp. Your messages can move once you have done this:\\n')
  +items.map((x,i)=>i+1+'. '+x).join('\\n')+T('\\n\\nAdres: ','\\n\\nPage: ')+location.origin+T('\\nÖnce Slack, sonra ClickUp hesabını bağlaman yeterli. İzinler 7 gün sürer, istediğin an kaldırabilirsin.','\\nConnect your Slack account first, then ClickUp. Permissions last 7 days, and you can withdraw them at any time.');
function askAuthors(moves){
  const by=waitingAuthors(moves);
  return copy([...by].map(([who,labels])=>who+': '+labels.join(', ')).join('\\n')+'\\n\\n'+reminder('',[S.board.behalf?connectBoth()+' '+oneStep():T('“Genel bakış” sekmesinde senden istenen kanal izinlerini ver.','Allow the channels you are asked for under “Overview”.')]),T(num(by.size)+' kişilik hatırlatma kopyalandı','Reminder for '+people(by.size)+' copied'));
}
// For channels that any one of their members can open: who they are, as far as the shared lists tell.
function askMembers(rows){
  const by=new Map();
  for(const [name,mails] of rows)for(const who of mails)by.set(who,[...(by.get(who)||[]),name]);
  return copy([...by].map(([who,labels])=>who+': '+labels.join(', ')).join('\\n')+'\\n\\n'+reminder('',[T('“Genel bakış” sekmesinde adının yanındaki kanallara izin ver. Bir kanala tek kişinin izin vermesi yeterli.','Allow the channels next to your name under “Overview”. One person per channel is enough.')]),T(num(by.size)+' kişilik hatırlatma kopyalandı','Reminder for '+people(by.size)+' copied'));
}
const people=n=>num(n)+(n===1?' person':' people');
// What both sides have. Two bars of about the same length say that a channel was probably moved before.
const inSlack=m=>m.stats.total-(m.stats.why?.['skip:system']||0),fullDay=format({day:'numeric',month:'short',year:'numeric'}),stretch=t=>[...new Set([t.first,t.last].map(fullDay))].join(' – ');
function sides(m,dates){
  const s=m.stats,at=s.there,rows=[['slack',T('Slack’te','In Slack'),inSlack(m),{first:s.first,last:m.recent[0]?.at||s.last}],['click',T('ClickUp’ta','In ClickUp'),at?.n??null,at]],top=Math.max(1,...rows.map(r=>r[2]));
  return h('dl.sides',{'data-big':dates||null},rows.map(([side,name,n,t])=>h('div',{key:side,'data-side':side,css:{'--w':String((n||0)/top)}},h('dt',name),h('dd',n===null?T('bilinmiyor','unknown'):num(n)),dates&&n>0&&t.last>0&&h('dd.dates',stretch(t)))));
}
// The last messages in Slack, newest first: when, and by whom. They tell whether anybody still uses a channel, or only an app.
const sender=x=>x.app?T(x.name+' (uygulama)',x.name+' (app)'):x.name,lastOne=x=>fullDay(x.at)+' · '+sender(x);
function latest({recent,stats}){
  const n=recent.length;
  return n>0&&h('div.latest',h('p',h('b',n===1?T('Son mesaj','Last message'):T('Son '+n+' mesaj','Last '+n+' messages')),stats.read>0&&h('span',T(when(stats.read)+' taramasına göre','as of the scan on '+when(stats.read)))),
    h('ol',recent.map((x,i)=>h('li',{key:i,'data-app':x.app||null},h('time',moment(x.at)),face(x.name),h('span',sender(x))))));
}
// Before several channels start at once: the ones that have been quiet for the longest time come first.
function quietest(moves,max=12){
  const rows=[...moves].sort((a,b)=>(a.recent[0]?.at||0)-(b.recent[0]?.at||0)),rest=rows.length-max;
  return h('div.latest',h('p',h('b',T('Son mesajları','Their last messages')),h('span',T('en eskisi üstte','oldest first'))),
    h('ul',rows.slice(0,max).map(m=>h('li',{key:m.id},h('b',m.label),h('span',m.recent.length?lastOne(m.recent[0]):T('Kayıt yok','No records'))))),
    rest>0&&h('p.quiet',T('Son mesajı daha yeni olan '+num(rest)+' kanal daha var.','And '+some(rest,'channel')+' with newer messages.')));
}
const leaveOut=(m,key)=>link(T('Kapsam dışına al','Leave out'),async()=>{closeBox();await op(m,'out',T('Kapsam dışına alındı','Left out'))()},{key});
// Where the messages go, as far as the last count knows.
const goesTo=m=>{const at=m.stats.there;return m.target?'#'+m.target.replace(/^#/,''):!at?T('Aynı adlı kanal, yoksa açılır','Channel of the same name, created if missing'):at.of&&at.same?'#'+at.name.replace(/^#/,''):T('Yeni kanal açılır','A new channel is created')};
const whatGoes=moves=>h('li',T(num(sum(moves,'left'))+' mesaj, yazanların ClickUp hesaplarından yeni mesaj olarak gönderilir. Slack’ten hiçbir şey silinmez.',some(sum(moves,'left'),'message')+' will be sent as new messages from the ClickUp accounts of their authors. Nothing is deleted from Slack.'));
const mayNotify=()=>h('li',T('Kanal üyelerine ClickUp bildirimi gidebilir. Başlamadan haber vermek iyi olur.','Channel members may get ClickUp notifications. It helps to tell them before you start.'));
const startAll=n=>T(num(n)+' hazır kanalı başlat','Start '+some(n,'ready channel'));
async function startMoves(moves){
  const n=moves.length,waiting=waitingAuthors(moves).size,counted=moves.every(m=>!m.stats.ok&&m.stats.there?.n===0);   // once something has moved, the first count says nothing any more
  if(!await ask({title:n===1?T(moves[0].label+' aktarımını başlat','Start the transfer of '+moves[0].label):T(num(n)+' kanalın aktarımını başlat','Start the transfer of '+some(n,'channel')),ok:startText(),other:n===1&&!moves[0].stats.ok&&(()=>leaveOut(moves[0],'start-out')),body:()=>[
    n>1?quietest(moves):[counted&&sides(moves[0],true),latest(moves[0])],
    h('ul.terms',counted&&h('li',n>1?T('ClickUp’ta hiçbirinin mesajı yok.','None of them has messages in ClickUp.'):T('ClickUp’taki yeri: ','Place in ClickUp: ')+goesTo(moves[0])+'.'),whatGoes(moves),
      h('li',T('Aktarım arka planda sürer. Kota dolarsa bekleyip kendiliğinden devam eder.','The transfer runs in the background. When a rate limit is reached, it waits and continues by itself.')),
      waiting>0&&h('li',T(num(waiting)+' kişi henüz izin vermedi. Onların olduğu kanallar izin gelene kadar bekler.',people(waiting)+(waiting===1?' has':' have')+' not given permission yet. Their channels wait until then.')),
      mayNotify(),n>1&&h('li',T('Taşımak istemediğin bir kanal varsa önce onu kapsam dışına al.','If you do not want to move one of them, leave it out first.')))]}))return;
  await each(moves,m=>api('move',{id:m.id,op:'start',confirmed:true}),m=>m.label,done=>T(num(done)+' kanalın aktarımı başladı','Transfer of '+some(done,'channel')+' started'),T('Aktarım başladı','Transfer started'));
  await refresh();
}
// Archived in Slack, or already in ClickUp: such a channel only moves when an administrator has seen both numbers.
function decideMove(m){
  const at=m.stats.there||{n:0},name=at.name?'#'+at.name.replace(/^#/,''):'',missing=m.authors.filter(a=>a.state==='wait').length,again=T('Kanal daha önce taşındıysa aynı mesajlar iki kez görünür.','If the channel was moved before, the same messages will appear twice.');
  S.box={title:T(m.label+' taşınsın mı?','Move '+m.label+'?'),body:()=>[sides(m,true),latest(m),h('ul.terms',
      m.stats.archived&&h('li',T('Kanal Slack’te arşivlenmiş. Arşivdeki kanallar sen istemedikçe taşınmaz.','The channel is archived in Slack. Archived channels do not move unless you want them to.')),
      h('li',at.n===null?T('ClickUp’taki '+name+' kanalının mesajları sayılamadı. Taşımadan önce ClickUp’ta içine bak. ','The messages in the ClickUp channel '+name+' could not be counted. Have a look into it before you move this one. ')+again
        :!at.n?T('ClickUp’taki yeri: ','Place in ClickUp: ')+goesTo(m)+'.'
        :at.same?T('ClickUp’taki '+name+' kanalında zaten mesaj var, Slack’tekiler bunların altına eklenir. ','The ClickUp channel '+name+' has messages already. Those from Slack are added below them. ')+again
        :T('ClickUp’ta adı çok benzeyen '+name+' kanalında mesaj var. Taşırsan ClickUp’ta '+m.label+' adıyla ayrı bir kanal açılır. Mesajlar oraya değil '+name+' kanalına gitsin istiyorsan önce ayrıntılardan hedefi seç. ','ClickUp has messages in '+name+', a channel with nearly the same name. If you move this one, a separate channel '+m.label+' is created. To send the messages to '+name+' instead, choose it as the target in the details first. ')+again),
      missing>0&&h('li',T(num(missing)+' yazarın izni yok. Taşımaya karar verirsen onlardan istenir, kanal izinleri gelene kadar bekler.',some(missing,'author')+(missing===1?' has':' have')+' not given permission. If you decide to move the channel, they are asked, and it waits for them.')),
      whatGoes([m]),mayNotify())],
    foot:()=>[h('span',leaveOut(m,'held-out')),h('button.btn',{type:'button',onclick:()=>closeBox()},T('Vazgeç','Cancel')),
      btn(T('Yine de taşı','Move it anyway'),async()=>{closeBox();await op(m,'start',T('Aktarım başladı','Transfer started'),{anyway:true})()},{kind:'main',key:'held-go'})]};
  draw();
}
async function syncMoves(moves){
  await each(moves,m=>api('move',{id:m.id,op:'sync'}),m=>m.label,done=>T(num(done)+' kanalda yeni mesajlar aranıyor','Looking for new messages in '+some(done,'channel')),said.looking());
  await refresh();
}
// Sends a whole history once more. Where the ClickUp channel is still there, the dialog says so before anything appears twice.
const overText=()=>T('Baştan taşı','Start over'),overAll=n=>T('Silinen '+num(n)+' kanalı baştan taşı','Start over with '+some(n,'deleted channel'));
async function startOver(moves){
  const n=moves.length,m=moves[0],talk=m.kind!=='channel',{state,name}=n===1?await patient('place',{id:m.id}):{state:'gone',name:''};
  const target=!name?m.label:talk?name:'#'+name.replace(/^#/,''),full=state==='full',stays=full||state==='empty',warning={
    full:T('ClickUp’taki '+target+' kanalı duruyor ve içinde mesaj var. Önce onu ClickUp’ta sil, yoksa mesajlar iki kez görünür.','The ClickUp channel '+target+' is still there and has messages in it. Delete it in ClickUp first, or messages will appear twice.'),
    hidden:T('ClickUp’taki kanalı senin hesabından görünmüyor. Silindiğinden emin değilsen önce ClickUp’ta kontrol et, yoksa mesajlar iki kez taşınabilir.','Your account cannot see its ClickUp channel. If you are not sure that it was deleted, check in ClickUp first, or messages may be moved twice.'),
    unknown:T('Önceki aktarımın hangi ClickUp kanalına gittiği kayıtlı değil. O kanal duruyorsa önce sil, yoksa mesajlar iki kez görünür.','It is not on record which ClickUp channel the earlier transfer went to. If that channel is still there, delete it first, or messages will appear twice.')}[state];
  const form=await ask({title:talk?T(m.label+' sohbeti baştan taşınsın mı?','Move the conversation “'+m.label+'” again from the beginning?'):n===1?T(m.label+' baştan taşınsın mı?','Move '+m.label+' again from the beginning?'):T(num(n)+' kanal baştan taşınsın mı?','Move '+some(n,'channel')+' again from the beginning?'),ok:overText(),form:{force:false},ready:f=>!full||f.force,body:f=>[
    n>1&&h('p.names',list(moves.map(x=>x.label),14)),
    warning&&notice('warn',warning),
    full&&tick(T('Yine de her şeyi '+target+' kanalına yeniden gönder','Send everything to '+target+' once more anyway'),f.force,v=>{f.force=v;draw()}),
    h('ul.terms',
      h('li',stays?T('Slack’teki bütün geçmiş yeniden okunur ve '+target+' kanalına gönderilir.','The whole Slack history is read again and sent to '+target+'.')
        :talk?T('Slack’teki bütün geçmiş yeniden okunur ve yalnızca senin göreceğin yeni bir arşiv kanalına gönderilir.','The whole Slack history is read again and sent to a new archive channel that only you can see.')
        :T('Slack’teki bütün geçmiş yeniden okunur ve ClickUp’ta aynı adlı kanala gönderilir. Kanal yoksa açılır.','The whole Slack history is read again and sent to the ClickUp channel of the same name. If there is none, it is created.')),
      h('li',T('Süren izinler geçerli kalır. Süresi dolanlar yeniden istenir.','Permissions that are still valid keep working. Expired ones are asked for again.')),
      !talk&&h('li',T('Kanal üyelerine yeniden ClickUp bildirimi gidebilir.','Channel members may get ClickUp notifications again.')))]});
  if(!form)return;
  await each(moves,x=>patient('move',{id:x.id,op:'again',confirmed:true,force:form.force}),x=>x.label,done=>T(num(done)+' kanal baştan taşınıyor',some(done,'channel')+' started over'),T('Baştan taşınıyor','Started over'));
  await refresh();
}
// The migration owner answers for everyone who is connected. Their messages still go out from their own accounts.
async function answerForAll(){
  const all=channels().filter(m=>!staysBehind(m)),able=[...lacking(all,'on')],off=[...lacking(all,'off')],no=[...lacking(all,'no')],n=all.filter(m=>m.authors.some(a=>a.state==='wait'&&a.tie==='on')).length;
  if(!await ask({title:T('Bağlı üyeler adına izin ver','Allow on behalf of connected members'),ok:T('Onlar adına izin ver','Allow on their behalf'),body:()=>[
    h('p',T('Hesabını bağlamış ve izni süren herkesin kanal iznini sen vermiş olursun. Kanallar onları ayrıca beklemez, yazdıkları yine kendi ClickUp hesaplarından gider.','You give the channel permission for everyone who is connected and has a valid permission. Channels no longer wait for them, and what they wrote still goes out from their own ClickUp accounts.')),
    able.length>0&&h('p',T('Şu anda '+num(n)+' kanalda '+num(able.length)+' kişi: ','Right now '+people(able.length)+' in '+some(n,'channel')+': '),h('b',list(able,14))),
    off.length>0&&h('p',T('Süren izni olmayan şu kişileri kapsamaz: ','Not covered, because they have no valid permission: '),h('b',list(off,14))),
    no.length>0&&h('p',T('Reddettikleri kanallarda şu kişiler yine beklenir: ','Still waited for in the channels they refused: '),h('b',list(no,14))),
    h('ul.terms',
      h('li',T('Kimsenin izin vermediği özel kanalları da listeye ekleyebilirsin. Bağlı bir üyesinin kayıtlı Slack erişimi varsa kanal onunla okunur.','You can also add private channels nobody has allowed. If the Slack access of a connected member is stored, the channel is read with it.')),
      h('li',T('Yeni kanallar ve sonradan bağlananlar için de geçerlidir. Bir kanalı ayrıntılarından hariç tutabilirsin.','It also counts for new channels and for people who connect later. You can leave out single channels in their details.')),
      h('li',T('Herkes, adına izin verilen kanalları “İzinler” sekmesinde görür ve istemediğini reddedebilir.','Everyone sees the channels allowed on their behalf under “Permissions” and can refuse any of them.')),
      h('li',T('Kimsenin izni uzamaz. Her izin, verildiği günden 7 gün sonra biter.','Nobody’s permission gets longer. Each one ends 7 days after it was given.'))),
    notice('warn',T('Önce ekibine haber ver. Bağlanırken neyin taşınacağını kendilerinin seçeceğini okudular. İstemeyen, kendisinden istenen kanalı “İzinler” sekmesinde şimdiden reddedebilir.','Tell your team first. When they connected, they read that they would choose what moves. Whoever does not want this can refuse a channel they are asked for under “Permissions” beforehand.'))]}))return;
  await api('behalf',{on:true,confirmed:true});
  await refresh();toast(T('Bağlı üyeler adına izin verildi','Allowed on behalf of connected members'));
}
async function answerForNone(){
  if(!await ask({title:T('Başkaları adına izin vermeyi kapat','Stop allowing on behalf of others'),ok:T('İzin vermeyi kapat','Stop allowing'),body:()=>[h('p',T('Kanallar yeniden her yazarın kendi iznini bekler. ','Channels wait for each author’s own permission again. ')+stays())]}))return;
  await api('behalf',{on:false,confirmed:true});
  await refresh();toast(T('Başkaları adına izin verme kapatıldı','No longer allowed on behalf of others'));
}
const withoutText=()=>T('İzni olmayan yazarların mesajları, başında adı ve tarihiyle bu kanala izin veren bir üyenin hesabından gönderilir.','Messages of authors without permission are sent from the account of a member who allowed this channel, with the author’s name and date.');
// For several channels at once. Whoever is connected should be answered for first, so that their messages keep their account.
async function moveWithout(moves){
  const n=moves.length,able=lacking(moves,'on').size;
  if(!await ask({title:T(num(n)+' kanalı izin beklemeden taşı','Move '+some(n,'channel')+' without waiting'),ok:T('Beklemeden taşı','Move without waiting'),body:()=>[
    h('p.names',list([...waitingAuthors(moves).keys()],14)),
    h('p',withoutText()+' '+T('Giden mesajlar sonradan kendi hesaplarına geçmez.','What has been sent cannot be handed to their own accounts later.')),
    able>0&&notice('warn',T('Bunların '+num(able)+' tanesi hesabını bağlamış. Önce bağlı üyeler adına izin verirsen mesajları kendi hesaplarından gider.',people(able)+(able===1?' of them is':' of them are')+' connected. If you allow on their behalf first, their messages go out from their own accounts.'))]}))return;
  await each(moves,m=>api('move',{id:m.id,op:'options',confirmed:true,archive:true}),m=>m.label,done=>T(num(done)+' kanal beklemeden taşınıyor',some(done,'channel')+' moving without waiting'));
  await refresh();
}
async function setOption(m,name,on){
  const texts={archive:[T('İzin vermeyenleri beklemeden taşı','Move without waiting for missing permissions'),withoutText()],
    behalf:[T('Bağlı üyeler adına izin ver','Allow on behalf of connected members'),T(m.label+' kanalı, hesabını bağlamış yazarları ayrıca beklemez. Yazdıkları kendi ClickUp hesaplarından gider. Bunu “İzinler” sekmesinde görür ve reddedebilirler.',m.label+' no longer waits for authors who are connected. What they wrote is sent from their own ClickUp accounts. They see this under “Permissions” and can refuse it.')],
    guests:[T('Harici üyelere rağmen taşı','Move despite outside members'),T('Hedef ClickUp kanalında şirket dışından hesaplar var. Taşınan bütün mesajları ve dosyaları görebilirler.','The target channel in ClickUp has accounts from outside the company. They will be able to see every message and file that is moved.')]};
  if(on&&texts[name]&&!await ask({title:texts[name][0],ok:T('Onayla','Approve'),body:()=>[h('p',texts[name][1]),name==='guests'&&notice('warn',m.flag)]}))return;
  await api('move',{id:m.id,op:'options',confirmed:true,[name]:on});
  await refresh();
}
const pickText=()=>T('Hedefi seç','Choose target');
async function pickTarget(m){
  const {targets,private:priv}=await patient('targets',{id:m.id}),same=targets.find(t=>fold(t.label)===fold(m.label.slice(1))),find=T('ClickUp kanalı ara','Search ClickUp channels');
  const form=await ask({title:T(m.label+' nereye taşınsın?','Where should '+m.label+' go?'),ok:pickText(),form:{id:same?.id||'',q:''},ready:f=>!!f.id,body:f=>[
    h('p.hint',priv?T('Yalnızca özel ClickUp kanalları listelenir. Üyelerinin tamamı Slack kanalında da olmalı.','Only private ClickUp channels are listed. All of their members have to be in the Slack channel as well.'):T('Yalnızca herkese açık ClickUp kanalları listelenir.','Only public ClickUp channels are listed.')),
    h('input.search',{type:'search',value:f.q,placeholder:find,'aria-label':find,oninput:e=>{f.q=e.target.value;draw()}}),
    h('ul.rows.picks',targets.filter(t=>matches(t.label,f.q)).slice(0,200).map(t=>h('li',{key:t.id},h('label.tick',h('input',{type:'radio',name:'target',checked:f.id===t.id,onchange:()=>{f.id=t.id;draw()}}),h('span','#'+t.label))))),
    !targets.length&&h('p.quiet',T('Uygun bir ClickUp kanalı yok. ClickUp’ta aynı gizlilikte bir kanal açıp yeniden dene.','There is no suitable ClickUp channel. Create one with the same visibility in ClickUp, then try again.'))]});
  if(!form)return;
  await api('move',{id:m.id,op:'target',confirmed:true,target:form.id,name:targets.find(t=>t.id===form.id).label});
  await refresh();toast(T('Hedef seçildi','Target chosen'));
}
// Undelivered messages and accounts from outside the company are the migration owner's to decide.
const forOwner=m=>m.kind==='channel'&&!S.me.owner&&(m.phase.key==='look'||m.code==='guests');
// A channel that was only being scanned goes on with its scan. Nobody has started its transfer yet.
const goesOn=m=>m.goal==='send'?'start':'sync';
// The one thing to do next for a channel, in its row and in the attention list alike.
function nextStep(m){
  const k=m.phase.key,key=name=>({key:name+'-'+m.id}),go=(text=said.go()[0])=>btn(text,op(m,goesOn(m),m.goal==='send'?said.go()[1]:T('Tarama sürüyor','The scan is running')),key('go'));
  if(forOwner(m))return null;
  if(k==='ready')return btn(T('Başlat','Start'),()=>startMoves([m]),key('go'));
  if(k==='paused')return go();
  if(k==='done')return null;
  if(k==='look')return btn(said.review(),()=>showIssues(m),key('issues'));
  if(k==='held')return btn(T('Karar ver','Decide'),()=>decideMove(m),key('decide'));
  if(k==='out')return link(T('Kapsama al','Include'),op(m,'in',T('Kapsama alındı','Included again')),key('in'));
  if(k==='move'||k==='scan')return m.run?link(said.pause()[0],op(m,'pause',said.pause()[1]),key('pause')):null;
  if(m.code==='perm')return btn(T('Hatırlatmayı kopyala','Copy reminder'),()=>askAuthors([m]),key('ask'));
  if(m.code==='lost')return btn(overText(),()=>startOver([m]),key('over'));
  if(m.code==='target')return btn(pickText(),()=>pickTarget(m),key('target'));
  if(m.code==='guests')return btn(T('Onayla','Approve'),()=>setOption(m,'guests',true),key('guests'));
  if(m.code==='breaker'&&S.me.owner)return btn(T('Nedenleri gör','See the reasons'),()=>showIssues(m),key('issues'));
  if(m.code==='reader'&&m.opts.open&&m.members.length&&!openToMe(m))return btn(T('Hatırlatmayı kopyala','Copy reminder'),()=>askMembers([[m.label,m.members]]),key('ask'));
  if(locked(m))return btn(T('Kanala izin ver','Allow channel'),()=>allowOrAsk(m),key('renew'));
  return go(T('Yeniden dene','Try again'));
}
const askText=()=>T('Üyelerinden iste','Ask its members');
const locked=m=>m.code==='reader'||m.code==='archive';   // waits for any one member, not for a certain author
const openToMe=m=>locked(m)&&(!m.priv||S.board.needs.some(n=>n.entry.id===m.source));   // a private one may belong to others
const groups={'':()=>true,act:m=>['stop','look'].includes(m.phase.key),wait:m=>m.phase.key==='wait',ready:m=>m.phase.key==='ready',move:m=>['move','scan','paused'].includes(m.phase.key),done:m=>['done','look'].includes(m.phase.key),held:m=>m.phase.key==='held',out:m=>m.phase.key==='out'};
const groupOf={scan:'move',ready:'ready',wait:'wait',stop:'act',paused:'move',move:'move',look:'act',done:'done',held:'held',out:'out'};
function progress(m){
  const s=m.stats,read=['scan'].includes(m.phase.key);
  return h('div.progress',bar(m),h('span.count',read&&!s.ok?(s.total?T(num(s.total)+' kayıt okundu',some(s.total,'record')+' read'):T('Okunuyor','Reading')):s.total?num(s.total-s.left)+' / '+num(s.total):T('Kayıt yok','No records')));
}
const inRow=m=>['move','scan','paused'].includes(m.phase.key);   // cancelling stands next to pausing
function channelRow(m,i){
  const open=S.open.has(m.id),toggle=()=>{S.open[open?'delete':'add'](m.id);draw()};
  return h('li.channel',{key:m.id,id:'c-'+m.id,'data-s':m.phase.key,css:{'--i':String(i)}},
    h('div.line',mark(m.phase.key),
      h('button.title',{type:'button','aria-expanded':String(open),onclick:toggle},h('strong',m.label,m.priv&&icon(icons.lock)),h('span',stateText(m)),
        !m.stats.ok&&m.recent.length>0&&h('span.lately',T('Son mesaj ','Last message ')+lastOne(m.recent[0]))),
      m.phase.key==='held'?sides(m):progress(m),h('div.acts',nextStep(m),inRow(m)&&cancelLink(m)),
      h('button.x',{type:'button','aria-label':T(m.label+' ayrıntıları','Details of '+m.label),'aria-expanded':String(open),onclick:toggle},icon(icons.more,open?'up':''))),
    open&&channelMore(m));
}
function channelMore(m){
  const s=m.stats,k=m.phase.key,started=s.ok>0,lost=m.code==='lost',texts=whyText(),messages=n=>T(num(n)+' mesaj',some(n,'message'));
  const at=!started&&!lost&&s.there,both=at?[[T('Slack’te','In Slack'),messages(inSlack(m))],[T('ClickUp’ta','In ClickUp'),at.n===null?T('Sayılamadı','Not counted'):messages(at.n)]]:[];
  const states={ok:T('İzin verdi','Gave permission'),lent:T('Adına izin verildi','Allowed on their behalf'),wait:k==='held'?T('İzni yok, karar verince istenir','No permission yet, asked once you decide'):T('İzni bekleniyor','Permission is missing'),archive:T('Giriş yapamıyor, arşivden gider','Cannot sign in, sent through the archive'),bot:T('Uygulama','App')};
  const why=Object.entries(s.why||{}).map(([id,n])=>T(num(n)+' '+(texts[id]||id),(texts[id]||id)+' ('+num(n)+')')).join(', ');
  return h('div.more',
    facts(...both,[T('Taşınan','Moved'),messages(s.ok)],[k==='out'?T('Slack’te kalan','Left in Slack'):T('Sırada','To go'),messages(s.left)],[T('Atlanan','Skipped'),T(num(s.skip)+' kayıt',some(s.skip,'record'))],[T('Kontrol bekleyen','To check'),messages(s.fix)],
      [T('ClickUp hedefi','Target in ClickUp'),lost?T('Silinmiş','Deleted'):goesTo(m)],s.archived&&[T('Slack’teki durumu','State in Slack'),T('Arşivlenmiş','Archived')],m.started&&[T('Başladı','Started'),when(m.started)],m.finished&&k==='done'&&[T('Bitti','Finished'),when(m.finished)]),
    latest(m),
    m.members.length>0&&h('p.hint',T('Bildiğimiz üyeleri: ','Members we know of: ')+list(m.members,12)+'.'),
    why&&h('p.hint',T('Ayrıntı: ','Details: ')+why+'.'),
    forOwner(m)&&h('p.hint',T('Buna geçiş sorumlusu karar verir.','This is for the migration owner to decide.')),
    k!=='out'&&m.authors.length>0&&h('div.authors',h('b',T('Mesajı sırada olanlar','Authors with messages to go')),h('ul',m.authors.slice(0,60).map(a=>h('li',{key:a.name+a.state,'data-a':a.state},face(a.name,['ok','lent'].includes(a.state)),h('div',h('b',a.name),h('span',states[a.state]+(a.state==='wait'&&k!=='held'&&{on:T(', hesabı bağlı',', connected'),no:T(', reddetti',', refused')}[a.tie]||''))),h('span',messages(a.n))))),
      m.authors.length>60&&h('p.quiet',T(num(m.authors.length-60)+' kişi daha var.','And '+num(m.authors.length-60)+' more.'))),
    k!=='out'&&h('div.options',
      tick(T('Bağlı üyeler adına izin ver','Allow on behalf of connected members'),m.opts.behalf??S.board.behalf,v=>run('opt-'+m.id,()=>setOption(m,'behalf',v)),{note:T('Hesabını bağlamış yazarlar ayrıca beklenmez, yazdıkları kendi ClickUp hesaplarından gider.','Authors who are connected are not waited for. What they wrote is sent from their own ClickUp accounts.'),disabled:!S.me.owner}),
      tick(T('İzin vermeyenleri bekleme','Do not wait for missing permissions'),!!m.opts.archive,v=>run('opt-'+m.id,()=>setOption(m,'archive',v)),{note:T('Mesajları, başında adı ve tarihiyle izin veren bir üyenin hesabından gider.','Their messages are sent from the account of a member who gave permission, with name and date.')}),
      tick(T('Uygulama mesajlarını da taşı','Move app messages as well'),!!m.opts.bots,v=>run('opt-'+m.id,()=>setOption(m,'bots',v)),{note:T('Kapalıyken yalnızca yanıt almış uygulama mesajları taşınır.','When this is off, only app messages that got replies are moved.')}),
      (m.code==='guests'||m.opts.guests)&&tick(T('Hedefteki harici üyeleri onayla','Approve outside members in the target'),!!m.opts.guests,v=>run('opt-'+m.id,()=>setOption(m,'guests',v)),{disabled:!S.me.owner&&!m.opts.guests})),
    h('div.acts',
      k!=='out'&&(s.fix>0||s.look>0)&&S.me.owner&&link(T('Kontrol listesini aç','Open the review list'),()=>showIssues(m),{key:'open-issues-'+m.id}),
      (!started||m.code==='target')&&k!=='out'&&!lost&&link(pickText(),()=>pickTarget(m),{key:'open-target-'+m.id}),
      ['done','look'].includes(k)&&link(said.fresh(),()=>syncMoves([m]),{key:'open-new-'+m.id}),
      ['ready','paused','wait','stop','held'].includes(k)&&!lost&&link(k==='held'?T('Sayıları yenile','Count both sides again'):T('Geçmişi yeniden tara','Scan the history again'),()=>syncMoves([m]),{key:'open-sync-'+m.id}),
      m.run&&['wait','stop'].includes(k)&&link(said.pause()[0],op(m,'pause',said.pause()[1]),{key:'open-pause-'+m.id}),
      started&&!['move','scan','out'].includes(k)&&link(overText(),()=>startOver([m]),{key:'open-over-'+m.id}),
      !inRow(m)&&cancelLink(m),
      !started&&k!=='out'&&!endable(m)&&link(T('Kapsam dışına al','Leave out'),op(m,'out',T('Kapsam dışına alındı','Left out')),{key:'open-out-'+m.id})));
}
function channelsView(){
  const all=channels(),state=S.find.state||'',seen=all.filter(m=>groups[state](m)&&matches(m.label,S.find.channel)),n=k=>all.filter(groups[k]).length;
  const ready=seen.filter(groups.ready),done=seen.filter(m=>m.phase.key==='done'),waiting=seen.filter(m=>m.code==='perm'&&m.phase.key==='wait'),shut=seen.filter(openToMe),going=seen.filter(m=>m.run&&['move','scan'].includes(m.phase.key)),held=seen.filter(m=>m.phase.key==='paused'),lost=seen.filter(m=>m.code==='lost'),open=['act','wait','move'].includes(state)?seen.filter(endable):[];
  const forAll=(moves,op,many)=>async()=>{await each(moves,m=>api('move',{id:m.id,op:op(m),confirmed:true}),m=>m.label,many);await refresh()};
  const labels=[['',T('Tümü','All')],['act',T('Karar bekleyen','Needs a decision')],['wait',T('İzin bekleyen','Needs permission')],['ready',T('Hazır','Ready')],['move',T('Süren','Running')],['done',T('Biten','Done')],['held',T('Bekletilen','Held back')],['out',T('Kapsam dışı','Left out')]];
  return [stage(T('Kanallar','Channels'),T('Bir üye izin verdiğinde kanal burada belirir ve geçmişi taranır. Tarama bitince aktarımı sen başlatırsın.','A channel appears here once a member allows it, and its history is scanned. When the scan is finished, you start the transfer.')),
    h('section',
      h('div.tools',search('channel',T('Kanal ara','Search channels')),segments(T('Durum','State'),state,labels.filter(([k])=>!k||n(k)||k===state).map(([k,t])=>[k,t,n(k),k==='act'?'stop':k||null]),v=>{S.find.state=v})),
      (lost.length>1||ready.length>1||waiting.length>1||shut.length>1||S.me.owner&&!S.board.behalf&&lacking(seen,'on').size>0||state==='done'&&done.length>1||state==='move'&&going.length+held.length>1||open.length>1)&&h('div.bulk',
        state==='move'&&going.length>1&&btn(T('Süren '+num(going.length)+' aktarımı duraklat','Pause '+num(going.length)+' running transfers'),forAll(going,()=>'pause',done=>T(num(done)+' aktarım duraklatıldı',some(done,'transfer')+' paused')),{key:'pause-all'}),
        state==='move'&&held.length>1&&btn(T('Duraklatılan '+num(held.length)+' aktarımı sürdür','Continue '+num(held.length)+' paused transfers'),forAll(held,goesOn,done=>T(num(done)+' aktarım sürüyor',some(done,'transfer')+' running')),{key:'resume-all'}),
        lost.length>1&&btn(overAll(lost.length),()=>startOver(lost),{kind:'main',key:'over-all'}),
        shut.length>1&&btn(allowText(shut.length),()=>renew(...shut),{kind:'main',key:'renew-all'}),
        ready.length>1&&btn(startAll(ready.length),()=>startMoves(ready),{kind:'main',key:'start-all'}),
        S.me.owner&&!S.board.behalf&&lacking(seen,'on').size>0&&btn(T('Bağlı üyeler adına izin ver','Allow on behalf of connected members'),answerForAll,{kind:'main',key:'behalf-all'}),
        waiting.length>1&&btn(T('İzin bekleyenlere hatırlatma kopyala','Copy a reminder for missing permissions'),()=>askAuthors(waiting),{key:'ask-all'}),
        state==='wait'&&waiting.length>1&&btn(T('İzin beklemeden taşı','Move without waiting'),()=>moveWithout(waiting),{key:'without-all'}),
        state==='done'&&done.length>1&&btn(T('Bitenlerde yeni mesajları al','Get new messages in finished channels'),()=>syncMoves(done),{key:'sync-all'}),
        open.length>1&&btn(cancelAll(open.length),()=>cancelMoves(open),{key:'cancel-all'})),
      S.board.behalf&&h('p.hint',T('Bağlı üyeler adına kanal iznini geçiş sorumlusu veriyor. Kanallar yalnızca süren izni olmayanları bekler. ','The migration owner allows channels on behalf of connected members. Channels only wait for people without a valid permission. '),S.me.owner&&link(T('İzin vermeyi kapat','Stop allowing'),answerForNone,{key:'behalf-off'})),
      state==='held'&&h('p.hint',T('Slack’te arşivlenmiş veya ClickUp’ta zaten mesajı olan kanallar varsayılan olarak taşınmaz. İki taraftaki mesaj sayısına bakıp her biri için karar ver.','Channels that are archived in Slack or have messages in ClickUp already do not move by default. Look at the number of messages on both sides and decide for each of them.')),
      h('ul.channels',seen.map(channelRow)),
      !seen.length&&h('p.quiet',all.length?noChannel():T('Henüz izin verilmiş kanal yok. İlk izni İzinler sekmesinden sen de verebilirsin.','No channel has been allowed yet. You can give the first permission yourself under Permissions.'))),
    S.me.owner?uncovered():!S.board.ownerSet&&notice('warn',T('Kişi listesi, kayıtlar ve kapsam görünümü kapalı. Worker’da MIGRATION_OWNER değişkenine tek bir yönetici e-postası yaz.','The list of people, the activity log and the coverage view are turned off. Set MIGRATION_OWNER in the Worker to the email address of one administrator.'))];
}
// Private channels the owner is not in. Their members find the request on their pages, and one of them is enough. While channels
// are allowed on behalf of connected members, those with the stored access of a member are read right away.
async function openFor(rows){
  const n=rows.length,direct=rows.filter(x=>S.board.behalf&&x.able),others=rows.filter(x=>!direct.includes(x)),names=x=>h('b',list(x.map(x=>x.label),14));
  if(!await ask({title:direct.length===n?n===1?T(rows[0].label+' kanalına üyesi adına izin ver','Allow '+rows[0].label+' on a member’s behalf'):T(num(n)+' kanala üyeleri adına izin ver','Allow '+some(n,'channel')+' on behalf of their members'):n===1?T(rows[0].label+' kanalını üyelerinden iste','Ask the members of '+rows[0].label):T(num(n)+' kanalı üyelerinden iste','Ask the members of '+some(n,'channel')),
    ok:others.length?T('İste, hatırlatmayı kopyala','Ask and copy a reminder'):T('Onlar adına izin ver','Allow on their behalf'),body:()=>[
    direct.length>0&&h('p',T('Hesabını bağlamış bir üyesinin kayıtlı Slack erişimiyle okunur. Tarama bitince yukarıdaki listeden başlatabilirsin: ','Read with the stored Slack access of a connected member. When the scan is finished, you can start the transfer in the list above: '),names(direct)),
    others.length>0&&h('p',T('Üyelerinin “Genel bakış” sekmesinde izin isteği olarak çıkar. Birinin izin vermesi yeterli: ','Its members find the request under “Overview”. The permission of one of them is enough: '),names(others)),
    h('ul.terms',
      h('li',T('İçeriklerini sen görmezsin. ClickUp’ta da yalnızca kanalın üyeleri görür.','You do not see what is in them. In ClickUp, too, only the members of a channel can see it.')),
      direct.length>0&&h('li',T('Erişimi kullanılan üye bunu “İzinler” sekmesinde görür ve reddedebilir. O zaman başka bir bağlı üyenin erişimi denenir.','The member whose access is used sees this under “Permissions” and can refuse it. Then the access of another connected member is tried.')),
      rows.some(x=>x.archived)&&h('li',T('Slack’te arşivlenmiş olanlar da sen eklediğin için taşınır.','Channels that are archived in Slack move as well, because you add them.')))]}))return;
  const added=await each(rows,x=>api('add',{source:x.source}),x=>x.label,done=>T(num(done)+' kanal listeye eklendi',some(done,'channel')+' added to the list'),T('Listeye eklendi','Added to the list'));
  const asked=others.filter(x=>added.includes(x));
  if(asked.length)await askMembers(asked.map(x=>[x.label,x.contacts]));
  await refresh();await loadCoverage();
}
// A channel on the list that no permission can read any more. The owner may not be in it either.
async function allowOrAsk(m){
  if(m.code!=='reader'||!m.priv||!S.me.owner||(await catalog()).some(x=>x.entry.id===m.source))return renew(m);
  if(!await ask({title:T(m.label+' kanalını üyelerinden iste','Ask the members of '+m.label),ok:askText(),body:()=>[
    h('p',T('Bu özel kanalın üyesi değilsin. İstek, üyelerinin “Genel bakış” sekmesinde çıkar, birinin izin vermesi yeterli.','You are not in this private channel. Its members find the request under “Overview”, and the permission of one of them is enough.')
      +(S.board.behalf?T(' Bağlı bir üyesinin kayıtlı Slack erişimi varsa kanal beklemeden onunla okunur.',' If the Slack access of a connected member is stored, the channel is read with it right away.'):''))]}))return;
  await op(m,'options',T('Üyelerinden istendi','Its members were asked'),{open:true})();
}
// Channels nobody has allowed yet: the ones that would be left behind.
async function loadCoverage(){S.coverage=(await patient('coverage')).channels;draw()}
function uncovered(){
  const c=S.coverage,q=S.find.cover,seen=(c||[]).filter(x=>matches(x.label,q)&&(S.find.archived||!x.archived)),usual=seen.filter(x=>!x.archived),mine=usual.filter(x=>x.mine),old=(c||[]).filter(x=>x.archived).length;
  const allow=async rows=>{await allowChannels(rows.map(x=>x.source));await loadCoverage()},theirs=usual.filter(x=>!x.mine),able=theirs.filter(x=>x.able),opens=x=>S.board.behalf&&x.able,direct=theirs.filter(opens),others=theirs.filter(x=>!opens(x));
  return h('section',{key:'coverage',id:'kapsam'},h('h2',T('Henüz izin verilmemiş kanallar','Channels nobody has allowed yet')),
    h('p.hint',T('Bunlar için kimse izin vermedi, bu hâliyle Slack’te kalırlar. Özel kanallar yalnızca sen üyeysen veya bir üye kanal adlarını paylaştıysa görünür. Slack’te arşivlenmiş olanlar varsayılan olarak taşınmaz, istediklerini “Arşivdekileri göster” ile açıp tek tek ekleyebilirsin.','Nobody gave permission for these, so they would stay in Slack. Private channels only appear if you are a member or a member shared their channel names. Those archived in Slack do not move by default. Use “Show archived ones” to add the ones you want.')),
    theirs.length>0&&h('p.hint',T('Üyesi olmadığın bir özel kanal ancak bir üyesinin Slack erişimiyle okunabilir. Bu erişim hesap bağlayınca değil, bir kanala izin verince veya sohbet aktarımı başlatınca saklanır.','A private channel you are not in can only be read with the Slack access of a member. That access is not stored when somebody connects, but when they allow a channel or start moving conversations.')),
    !S.board.behalf&&able.length>0&&h('p.hint',T('Bu kanalların '+num(able.length)+' tanesinde bağlı bir üyenin erişimi kayıtlı. Bağlı üyeler adına izin verirsen bunları sen başlatabilirsin. ','For '+some(able.length,'channel')+' the access of a connected member is stored. If you allow on behalf of connected members, you can start '+(able.length===1?'it':'them')+' yourself. '),link(T('Bağlı üyeler adına izin ver','Allow on behalf of connected members'),answerForAll,{key:'cover-behalf'})),
    !c?h('p.quiet',T('Kanallar karşılaştırılıyor…','Comparing channels…')):[
      h('div.tools',search('cover',T('Kanal ara','Search channels')),old>0&&tick(T('Arşivdekileri göster ('+num(old)+')','Show archived ones ('+num(old)+')'),!!S.find.archived,v=>{S.find.archived=v;draw()}),link(T('Yenile','Reload'),loadCoverage,{key:'reload-coverage'})),
      (mine.length>1||direct.length>1||others.length>1)&&h('div.bulk',
        direct.length>1&&btn(T(num(direct.length)+' kanala üyeleri adına izin ver','Allow '+num(direct.length)+' channels on behalf of their members'),()=>openFor(direct),{kind:'main',key:'cover-direct'}),
        mine.length>1&&btn(T(num(mine.length)+' kanala kendi hesabımla izin ver','Allow '+num(mine.length)+' channels with my account'),()=>allow(mine),{key:'cover-all'}),
        others.length>1&&btn(T(num(others.length)+' kanalı üyelerinden iste','Ask the members of '+num(others.length)+' channels'),()=>openFor(others),{key:'cover-ask'})),
      h('ul.rows',seen.slice(0,300).map((x,i)=>h('li',{key:x.source.entry.id,'data-s':'out',css:{'--i':String(i)}},mark('out'),
        h('div',h('strong',x.label,x.private&&icon(icons.lock)),h('span',[x.archived&&T('Slack’te arşivlenmiş','Archived in Slack'),x.twin&&T('ClickUp’ta aynı adlı bir kanal var','ClickUp has a channel of the same name'),x.shared&&T('Başka bir şirketle paylaşılıyor','Shared with another company'),x.contacts.length>0&&T('Üyesi: ','Member: ')+list(x.contacts),!x.mine&&x.able&&T('Bir üyesinin Slack erişimi kayıtlı','The Slack access of a member is stored')].filter(Boolean).join('. '))),
        h('div.acts',x.mine?link(x.archived?T('Ekle','Add'):T('İzin ver','Allow'),()=>allow([x]),{key:'cover-'+x.source.entry.id})
          :btn(opens(x)?T('Üyesi adına izin ver','Allow on a member’s behalf'):askText(),()=>openFor([x]),{key:'open-'+x.source.entry.id}))))),
      !seen.length&&h('p.quiet',c.length?noChannel():T('Bildiğimiz bütün kanallar kapsamda.','Every channel we know of is covered.'))]);
}

// ── Messages that need a look ──────────────────────────────────────────────
const issueText=()=>({file:T('Dosya taşınamadı','A file could not be moved'),rejected:T('ClickUp mesajı kabul etmedi','ClickUp did not accept the message'),denied:T('Yazanın bu hedefe yazma yetkisi yok','The author may not post in this target'),
  net:T('Bağlantı sorunu nedeniyle gönderilemedi','Not sent because of a connection problem'),unsure:T('Gönderildi mi belli değil, ClickUp’ta ara','It is unclear whether it arrived, look for it in ClickUp'),
  refs:T('Taşındı, ekin görünümüne göz at','Moved, have a look at its files'),differs:T('Taşındı, metin farklı görünebilir','Moved, the text may look different'),gone:T('Dosyası Slack’te silinmiş','Its file was deleted in Slack'),empty:T('Boş kayıt','Empty record'),
  deleted:T('Slack’te silinmiş','Deleted in Slack'),other:T('Desteklenmeyen Slack kaydı','Unsupported Slack record'),'left-out':T('Taşınmaması seçildi','Left in Slack on purpose')});
async function showIssues(m){
  const B={rows:null},load=async()=>{B.rows=(await patient('issues',{id:m.id})).rows;draw()};
  const settle=async(r,how)=>{await api('resolve',{id:m.id,ts:r.ts,how});B.rows=B.rows.filter(x=>x!==r);await refresh()};
  S.box={title:m.kind==='channel'?T(m.label+' kontrol listesi','Review list of '+m.label):T('Kontrol listesi','Review list'),wide:true,body:()=>{
    if(!B.rows)return [h('p.quiet',T('Liste hazırlanıyor…','Preparing the list…'))];
    const act=B.rows.filter(r=>r.state==='fix'),look=B.rows.filter(r=>r.state==='ok'),skip=B.rows.filter(r=>r.state==='skip'),texts=issueText();
    const block=(title,rows,acts)=>rows.length>0&&h('div.issues',{key:title},h('h3',title+' ('+num(rows.length)+')'),h('ul.rows',rows.map(r=>h('li',{key:r.ts},
      h('div',h('strong',texts[r.code]||r.code),h('span',r.name+', '+when(Number(r.ts))+(r.detail?'. '+r.detail.replaceAll(' · ',', '):''))),
      h('div.acts',r.link&&h('a',{href:r.link,target:'_blank',rel:'noopener noreferrer'},T('Slack’te aç','Open in Slack'),icon(icons.out)),acts?.(r))))));
    const key=(name,r)=>({key:name+r.ts});
    return [!B.rows.length&&h('p.quiet',T('Kontrol bekleyen mesaj yok.','There are no messages to check.')),
      block(T('Karar bekleyenler','Needs a decision'),act,r=>[
        r.code==='unsure'?btn(T('Yok, yeniden gönder','It is not there, send it again'),()=>settle(r,'resend'),key('resend',r)):btn(T('Yeniden dene','Try again'),()=>settle(r,'retry'),key('retry',r)),
        link(r.code==='unsure'?T('ClickUp’ta var','It is in ClickUp'):T('Böyle kalsın','Leave it as it is'),()=>settle(r,'seen'),key('seen',r)),
        r.code!=='unsure'&&r.code!=='file'&&link(T('Taşıma','Do not move'),()=>settle(r,'leave'),key('leave',r))]),
      block(T('Göz atılabilir','Worth a look'),look,r=>[link(T('Baktım, sorun yok','Checked, all good'),()=>settle(r,'seen'),key('seen',r))]),block(T('Taşınmayanlar','Not moved'),skip)];
  },foot:()=>[h('span'),B.rows?.some(r=>r.state==='fix'&&r.code!=='unsure')&&btn(T('Hepsini yeniden dene','Try all again'),async()=>{await op(m,'retry',T('Yeniden deneniyor','Trying again'))();closeBox()},{key:'retry-all'}),
    m.code==='breaker'&&btn(T('Aktarıma devam et','Continue the transfer'),async()=>{await op(m,'start',said.go()[1])();closeBox()},{kind:'main',key:'go-on'})]};
  draw();
  await load();
}

// ── People and records (migration owner) ───────────────────────────────────
async function loadPeople(){S.people=(await patient('people')).people;S.peopleAt=now();draw()}
const missing=p=>[!p.click&&T('ClickUp hesabını aç.','Set up your ClickUp account.'),!p.login&&connectBoth(),p.needs.length>0&&(S.board.behalf&&!p.dm&&!p.reads.length?oneStep():T('Şu kanallara izin ver: ','Allow these channels: ')+p.needs.join(', ')+'.'),
  !p.dm&&!(S.board.behalf&&p.needs.length)&&T('İstersen “İzinler” sekmesinden DM izni ver, sohbet arkadaşların beklemesin.','If you like, give the DM permission under “Permissions”, so that nobody has to wait for you.'),!p.dms&&moveTalks()].filter(Boolean);
// While the owner allows channels on behalf of connected members, this one permission is enough for all of them.
const oneStep=()=>T('DM izni ver, kanallarda yazdıkların da onunla taşınır. Kutusu bağlanırken seçili gelir, bağlıysan “İzinler” sekmesindedir.','Give the DM permission, which also moves what you wrote in channels. Its box is ticked when you connect. If you are connected, it is under “Permissions”.');
const connectBoth=()=>T('Slack ve ClickUp hesaplarını bağla.','Connect your Slack and ClickUp accounts.'),moveTalks=()=>T('“Sohbetler” sekmesinden özel sohbetlerini taşı.','Move your private conversations under “Direct messages”.');
function peopleView(){
  const all=S.people,q=S.find.person,only=S.find.people??'open',late=p=>missing(p).length>0;
  const seen=(all||[]).filter(p=>matches(p.label+' '+p.email,q)&&(only==='all'||late(p))),n=f=>(all||[]).filter(f).length;
  const state=(on,yes,no)=>h('span.yes',{'data-on':on?true:null},!!on&&icon(icons.check),on?yes:no);
  const heads=[T('Kişi','Person'),T('Hesaplar','Accounts'),T('DM izni','DM permission'),T('Kanal izinleri','Channel permissions'),T('Sohbetleri','Conversations'),T('Hatırlatma','Reminder')];
  return [stage(T('Kişiler','People'),all?T('Bağlanan '+num(n(p=>p.login))+', DM izni veren '+num(n(p=>p.dm))+', sohbetlerini taşıyan '+num(n(p=>p.dms))+'. Toplam '+num(all.length)+' kişi.','Connected: '+num(n(p=>p.login))+', DM permission: '+num(n(p=>p.dm))+', moving conversations: '+num(n(p=>p.dms))+'. '+people(all.length)+' in total.')
      :T('Slack ve ClickUp üyeleri eşleştiriliyor…','Matching the members of Slack and ClickUp…')),
    all&&h('section',
      h('div.tools',search('person',T('Kişi ara','Search people')),segments(T('Kişiler','People'),only,[['open',T('Eksiği olanlar','With open steps'),n(late)],['all',T('Tümü','All'),all.length]],v=>{S.find.people=v}),
        btn(T('Genel hatırlatma metnini kopyala','Copy a general reminder'),()=>copy(reminder('',[connectBoth(),T('“Genel bakış” sekmesinde senden istenen izinleri ver.','Give the permissions you are asked for under “Overview”.'),moveTalks()]),T('Hatırlatma metni kopyalandı','Reminder copied')),{key:'remind-all'}),link(T('Yenile','Reload'),loadPeople,{key:'reload-people'})),
      h('div.scroll',h('table.people',h('thead',h('tr',heads.map((t,i)=>h('th',{key:i,scope:'col'},t)))),
        h('tbody',seen.map((p,i)=>h('tr',{key:p.email,css:{'--i':String(i)}},
          h('th',{scope:'row'},h('div.who1',face(p.label,!late(p)),h('div',h('strong',p.label),h('span',p.email)))),
          h('td',{'data-label':heads[1]},p.click?state(p.login,T('Bağlı','Connected'),T('Bağlanmadı','Not connected')):h('span.yes',T('ClickUp hesabı yok','No ClickUp account'))),
          h('td',{'data-label':heads[2]},state(p.dm,T('Bitiş ','Ends ')+when(p.dm),T('Yok','None'))),
          h('td',{'data-label':heads[3]},p.needs.length?h('span.yes',T(num(p.needs.length)+' kanal bekliyor',some(p.needs.length,'channel')+' waiting')):state(true,T('Eksik yok','Complete'),'')),
          h('td',{'data-label':heads[4]},p.dms?[T(num(p.dms.done)+' / '+num(p.dms.n)+' bitti',num(p.dms.done)+' of '+num(p.dms.n)+' done'),p.dms.fix>0&&T(', '+num(p.dms.fix)+' mesaj kontrol bekliyor',', '+some(p.dms.fix,'message')+' to check')]:T('Başlamadı','Not started')),
          h('td.last',missing(p).length>0&&link(T('Hatırlat','Remind'),()=>copy(reminder(p.label,missing(p)),T(p.label+' için metin kopyalandı','Reminder for '+p.label+' copied')),{key:'remind-'+p.email}))))))),
      !seen.length&&h('p.quiet',q?T('Bu aramaya uyan kişi yok.','Nobody matches this search.'):T('Herkes üzerine düşeni tamamladı.','Everyone has done their part.')))];
}
// The server separates subject and details with a dot. Shown as a sentence with the subject in front.
function sentence(text){
  const [head,...rest]=text.replaceAll(' • ',', ').split(' · ');
  return h('span',rest.length?[h('b',head),' ',rest.join(', ')]:head);
}
const levelText=()=>({audit:T('İzin ve kararlar','Permissions and decisions'),info:T('İlerleme','Progress'),warn:T('Uyarılar','Warnings'),error:T('Hatalar','Errors')});
async function loadEvents(more){
  const L=more?S.events:S.events={rows:[],next:undefined},level=S.find.level||'';
  draw();
  const j=await patient('events',{...(more?{before:L.next}:{}),...(level?{level}:{})});
  L.rows.push(...j.events);L.next=j.next;draw();
}
async function saveEvents(){
  const rows=[],level=S.find.level||'',kinds=levelText();
  let before;
  do{
    const j=await patient('events',{...(before?{before}:{}),...(level?{level}:{})});
    rows.push(...j.events);before=j.next;
  }while(before&&rows.length<20000);
  // A leading apostrophe keeps spreadsheets from reading a cell as a formula. The separator is the one
  // spreadsheets expect in that language.
  const cell=v=>'"'+String(v).replace(/^[=+\\-@\\t]/,'\\'$&').replaceAll('"','""')+'"';
  const csv='\\ufeff'+[[T('Tarih','Date'),T('Tür','Type'),T('Kişi','Person'),T('Kayıt','Entry')],...rows.map(r=>[fullTime(r.at),kinds[r.level],r.who,r.text])].map(r=>r.map(cell).join(T(';',','))).join('\\r\\n');
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'}));a.download=T('gecis-kayitlari.csv','migration-activity.csv');a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),60000);
  toast(T(num(rows.length)+' kayıt indirildi',num(rows.length)+(rows.length===1?' entry':' entries')+' downloaded'));
}
function recordsView(){
  const L=S.events,q=S.find.event,seen=(L?.rows||[]).filter(e=>matches(e.text+' '+e.who,q));
  return [stage(T('Kayıtlar','Activity'),T('Kim neye izin verdi, ne başladı, ne takıldı. Mesaj metni ve özel sohbet adları burada yer almaz.','Who allowed what, what started and what got stuck. Message text and the names of private conversations do not appear here.')),
    h('section',h('div.tools',search('event',T('Kayıtlarda ara','Search activity')),segments(T('Kayıt türü','Type of entry'),S.find.level||'',[['',T('Tümü','All')],...Object.entries(levelText()).map(([k,t])=>[k,t,undefined,{audit:'ready',info:'done',warn:'wait',error:'stop'}[k]])],v=>{S.find.level=v;run('events-'+v,()=>loadEvents())}),
        btn(T('CSV indir','Download CSV'),saveEvents,{key:'save-events'}),link(T('Yenile','Reload'),()=>loadEvents(),{key:'reload-events'})),
      h('ol.events',seen.map((e,i)=>h('li',{key:e.id,'data-level':e.level,css:{'--i':String(i)}},h('time',when(e.at)),sentence(e.text),h('span.who',e.who)))),
      L?.next===undefined?h('p.quiet',T('Kayıtlar yükleniyor…','Loading activity…')):!seen.length&&h('p.quiet',T('Kayıt yok.','There are no entries.')),
      L?.next&&btn(T('Daha eski kayıtlar','Older entries'),()=>loadEvents(true),{key:'older'}))];
}`,`// ── Overview ───────────────────────────────────────────────────────────────
// How fast this page saw messages arrive lately, so pauses and parallel work are included.
const trail=[];
function pace(moves){
  const t=now(),ok=sum(moves,'ok');
  if(!trail.length||t-trail.at(-1).t>=10)trail.push({t,ok});
  while(trail.length>1&&t-trail[0].t>600)trail.shift();
  const seconds=t-trail[0].t,gain=ok-trail[0].ok;
  return seconds>=90&&gain>0?gain/seconds*60:sum(moves.filter(m=>m.phase.key==='move'),'rate');
}
const reveal=id=>setTimeout(()=>el(id)?.scrollIntoView({block:'start'}),80);
const showChannels=state=>{S.find.state=groupOf[state]??state;S.find.channel='';location.hash='kanallar'};
function overview(){return S.me.admin?adminOverview():staffOverview()}
function adminOverview(){
  const all=channels(),inside=all.filter(m=>!staysBehind(m)),held=all.filter(groups.held),on=k=>inside.filter(m=>m.phase.key===k),moving=on('move'),done=[...on('done'),...on('look')];
  const total=sum(inside,'total'),left=sum(inside,'left'),pct=total?Math.floor((total-left)/total*100):0,speed=pace(inside),open=sum(moving,'left');
  const ready=on('ready'),scanning=on('scan'),act=inside.filter(m=>groups.act(m)&&!forOwner(m)),waiting=waitingAuthors(inside.filter(m=>m.code==='perm')),closed=done.length===inside.length&&!on('look').length,lost=inside.filter(m=>m.code==='lost'),shut=inside.filter(locked).length,mine=inside.filter(openToMe),able=lacking(inside,'on').size,own=steps();
  const lead=[
    !inside.length&&T('Bir kanala izin verildiğinde geçmişi taranır, aktarımı sen başlatırsın.','Once a channel is allowed, its history is scanned and you start the transfer.'),
    left>0&&T(num(left)+' mesaj kaldı.',some(left,'message')+' left.'),
    shut>0&&T(num(shut)+' kanal bir üyesinin iznini bekliyor.',some(shut,'channel')+(shut===1?' waits':' wait')+' for the permission of a member.'),
    moving.length>0&&speed>1&&T('Süren aktarımlar yaklaşık '+span(open/speed*60)+' içinde biter.','Running transfers finish in about '+span(open/speed*60)+'.'),
    held.length>0&&T(num(held.length)+' kanal varsayılan olarak taşınmıyor, kararı sende.',some(held.length,'channel')+(held.length===1?' does':' do')+' not move by default. You decide.'),
    scanning.length>0&&T(num(scanning.length)+' kanal hâlâ taranıyor, toplam artabilir.','The total may grow, '+some(scanning.length,'channel')+(scanning.length===1?' is':' are')+' still being scanned.'),
    closed&&inside.length>0&&T('Kanallar tamam. Slack’i kapatmadan önce aşağıdaki listeyi gözden geçir.','The channels are done. Go through the list below before you close Slack.')].filter(Boolean).join(' ');
  return [stage(!inside.length?T('Geçiş henüz başlamadı','The migration has not started yet'):closed?T('Bütün kanallar ClickUp’ta','All channels are in ClickUp'):total?T('Geçişin %'+pct+suffix(pct)+' tamam','The migration is '+pct+'% done'):shut&&!scanning.length?T('Kanallar izin bekliyor','Channels are waiting for permission'):T('Kanallar taranıyor','Channels are being scanned'),lead,
      {wide:true,acts:[!inside.length&&h('a.btn.main',{href:'#izinler'},T('Kanal izni ver','Allow channels')),
        mine.length>0&&btn(mine.length===1?T(mine[0].label+' kanalına izin ver','Allow '+mine[0].label):allowText(mine.length),()=>renew(...mine),{kind:ready.length?'':'main',key:'renew-overview'}),
        ready.length>0&&btn(ready.length===1?T(ready[0].label+' kanalını başlat','Start '+ready[0].label):startAll(ready.length),()=>startMoves(ready),{kind:'main',key:'start-ready'}),
        S.me.owner&&!S.board.behalf&&able>0&&btn(T('Bağlı '+num(able)+' kişi adına izin ver','Allow on behalf of '+people(able)),answerForAll,{kind:ready.length?'':'main',key:'behalf-overview'}),
        waiting.size>0&&btn(T('Bekleyen '+num(waiting.size)+' kişiye hatırlatma kopyala','Copy a reminder for '+people(waiting.size)),()=>askAuthors(inside.filter(m=>m.code==='perm')),{key:'ask-overview'})],
      more:[closed&&inside.length>0&&party(),inside.length>0&&crossing(asItems(inside),'channel',x=>{S.open.add(x.id);showChannels(x.phase.key);reveal('c-'+x.id)})]}),
    health(),
    all.length>0&&h('section',{key:'states'},legend(asItems(all),showChannels)),
    act.length>0&&h('section',{key:'act'},h('h2',decide()),lost.length>1&&h('div.bulk',btn(overAll(lost.length),()=>startOver(lost),{kind:'main',key:'over-overview'})),h('ul.rows.moves',act.slice(0,12).map((m,i)=>h('li',{key:m.id,'data-s':m.phase.key,css:{'--i':String(i)}},mark(m.phase.key),h('div',h('strong',m.label),h('span',stateText(m))),h('div.acts',nextStep(m))))),
      act.length>12&&link(T('Hepsini gör ('+num(act.length)+')','See all ('+num(act.length)+')'),()=>showChannels('act'),{key:'see-all'})),
    hourly(),
    S.me.owner&&inside.length>0&&exitList(inside,held.length),
    own.todo>0&&h('section',{key:'own'},h('h2',T('Kendi adımların','Your own steps')),own.rows)];
}
const decide=()=>T('Senden karar bekleyenler','Waiting for your decision'),finishedTalks=(done,n)=>T(num(done)+' / '+num(n)+' sohbet bitti.',num(done)+' of '+some(n,'conversation')+' done.');
// Can Slack be closed? Every line is counted from live data, none is ticked by hand.
function exitList(inside,held){
  const c=S.coverage,p=S.people,openly=(c||[]).filter(x=>!x.archived),kept=(c||[]).length-openly.length,twins=openly.filter(x=>x.twin).length;
  const finished=inside.filter(m=>['done','look'].includes(m.phase.key)).length,fix=sum(inside,'fix'),dm=(p||[]).reduce((n,x)=>({n:n.n+(x.dms?.n||0),done:n.done+(x.dms?.done||0)}),{n:0,done:0});
  const away=(p||[]).filter(x=>!x.dms),covered=c?!openly.length:null,arrived=finished===inside.length,talked=p?!away.length&&dm.done===dm.n:null;
  return h('section',{key:'exit'},h('h2',T('Slack’i kapatmaya hazır mıyız?','Are we ready to close Slack?'),h('span.tally',{'aria-hidden':'true'},[covered,arrived,...(held?[false]:[]),!fix,talked,false].map((on,i)=>h('i',{key:i,'data-on':on||null})))),
    h('ul.rows',
      step('cover',covered,T('Bütün kanallar kapsamda','Every channel is covered'),!c?T('Karşılaştırılıyor…','Comparing…'):openly.length?T(num(openly.length)+' kanala henüz kimse izin vermedi.'+(twins?' '+num(twins)+' tanesinin ClickUp’ta aynı adlı kanalı var.':''),some(openly.length,'channel')+(openly.length===1?' has':' have')+' not been allowed by anyone yet.'+(twins?' ClickUp has a channel of the same name for '+num(twins)+' of them.':'')):kept?T('Arşivdeki '+num(kept)+' kanal Slack’te kalacak.',some(kept,'archived channel')+' will stay in Slack.'):T('Açıkta kanal yok.','No channel is left behind.'),btn(T('Kanalları gör','See channels'),()=>{showChannels('');reveal('kapsam')},{key:'see-cover'}),c?'wait':'scan'),
      step('moves',arrived,T('Kanal aktarımları bitti','Channel transfers are finished'),T(num(finished)+' / '+num(inside.length)+' kanal bitti.',num(finished)+' of '+some(inside.length,'channel')+' done.'),btn(T('Kalanları gör','See the rest'),()=>showChannels(['act','wait','ready','move'].find(k=>inside.some(m=>groups[k](m)))||''),{key:'see-moves'}),'move'),
      held>0&&step('held',false,T('Bekletilen kanallar','Channels held back'),T(num(held)+' kanal, Slack’te arşivlendiği veya ClickUp’ta zaten mesajı olduğu için bekletiliyor. Karar vermezsen Slack’te kalır.',some(held,'channel')+(held===1?' is held back because it is archived in Slack or has':' are held back because they are archived in Slack or have')+' messages in ClickUp already. Without your decision '+(held===1?'it stays':'they stay')+' in Slack.'),btn(T('Kanalları gör','See channels'),()=>showChannels('held'),{key:'see-held'}),'held'),
      step('fix',!fix,T('Kontrol bekleyen mesaj yok','No messages left to check'),fix?T(num(fix)+' mesaj için karar ver.','Decide about '+some(fix,'message')+'.'):T('Hepsi yerine ulaştı.','Everything arrived.'),btn(said.review(),()=>showChannels('act'),{key:'see-fix'}),'look'),
      step('dms',talked,T('Özel sohbetler taşındı','Private conversations have been moved'),!p?T('Kişiler eşleştiriliyor…','Matching people…'):[dm.n>0&&finishedTalks(dm.done,dm.n),away.length>0&&T(num(away.length)+' kişi henüz sohbetlerini taşımadı.',people(away.length)+(away.length===1?' has':' have')+' not moved their conversations yet.')].filter(Boolean).join(' '),h('a.btn',{href:'#kisiler'},T('Kişileri gör','See people')),p?'wait':'scan'),
      step('last',null,T('Son eşitleme','Final sync'),T('Slack’i yazmaya kapattıktan sonra bir kez daha çalıştır. Yalnızca eksik mesajlar taşınır.','Run it once more after Slack is closed for new messages. Only missing messages are moved.'),
        btn(said.fresh(),async()=>{
          const list=channels().filter(m=>m.phase.key==='done');
          if(await ask({title:T(num(list.length)+' kanalda yeni mesajları al','Get new messages in '+some(list.length,'channel')),ok:T('Başlat','Start'),body:()=>[h('p',T('Biten kanalların geçmişi yeniden taranır, eksik mesajlar taşınır. Daha önce gelenler ikinci kez gönderilmez.','The history of finished channels is scanned again and missing messages are moved. Messages that already arrived are not sent twice.'))]}))await syncMoves(list);
        },{key:'last-sync',disabled:!inside.some(m=>m.phase.key==='done')}),covered&&arrived&&!fix&&talked?'ready':'out')));
}
function health(){
  const x=S.board.health;
  if(!x)return null;
  const quiet=now()-x.cron;
  if(!x.cron)return notice('bad',h('b',T('Arka plan görevi hiç çalışmadı.','The background task has never run.')),T(' Cloudflare’de Worker’a * * * * * zamanlamasıyla bir Cron Trigger ekle. O zamana kadar aktarım yalnızca bu sayfa açıkken ilerler.',' Add a Cron Trigger with the schedule * * * * * to the Worker in Cloudflare. Until then, transfers only move while this page is open.'));
  if(quiet>Math.max(300,x.every*2.5))return notice('bad',h('b',T('Arka plan görevi '+span(quiet)+' önce durdu.','The background task stopped '+span(quiet)+' ago.')),T(' Cloudflare’de Cron Trigger ayarını kontrol et. Bu sayfa açıkken aktarım yine de ilerler.',' Check the Cron Trigger in Cloudflare. Transfers still move while this page is open.'));
  if(x.every>150)return notice('warn',h('b',T('Arka plan görevi '+span(x.every)+' arayla çalışıyor.','The background task runs every '+span(x.every)+'.')),T(' Aktarımın hızlanması için Cron Trigger’ı * * * * * yap.',' Set the Cron Trigger to * * * * * to make transfers faster.'));
  return null;
}
// What this person still has to do, for employees and administrators alike.
function steps(){
  const b=S.board,needs=askedFor(),me=S.me,dms=b.dms,finished=dms.filter(m=>m.stage==='done').length,ended=dms.filter(m=>m.code==='reader').length;
  return {todo:[needs.length>0,!me.dmPermission&&!me.dmUnknown,!dms.length||ended>0].filter(Boolean).length,rows:h('ul.rows',
    step('needs',!needs.length,T('Kanallarına izin ver','Allow your channels'),needs.length?T(num(needs.length)+' kanal senin iznini bekliyor: ',some(needs.length,'channel')+(needs.length===1?' waits':' wait')+' for your permission: ')+list(needs.map(n=>n.entry.label)):b.spoken.length?[T('Geçiş sorumlusu '+num(b.spoken.length)+' kanala senin adına izin verdi. ','The migration owner allowed '+some(b.spoken.length,'channel')+' on your behalf. '),h('a',{href:'#izinler'},T('Gör','See them'))]:T('Şu anda senden izin bekleyen kanal yok.','No channel is waiting for your permission.'),
      btn(needs.length===1?T('İzin ver','Allow'):allowText(needs.length),()=>allowChannels(needs),{kind:'main',key:'need-overview'}),'stop'),
    step('dm',me.dmPermission,giveDM(),me.dmPermission?until(me.dmExpires):T('İsteğe bağlı. Sohbet arkadaşların, senin yazdıklarını senin hesabından taşıyabilir.','Optional. People you talk to can then move the messages you wrote, sent from your own account.'),btn(giveDM(),allowDM,{disabled:!me.vault,key:'dm-overview'}),'ready'),
    step('dms',dms.length>0&&!ended,T('Sohbetlerini taşı','Move your conversations'),ended?T(num(ended)+' sohbetin aktarımı durdu, iznini yenilemen gerekiyor.','The transfer of '+some(ended,'conversation')+' stopped. Your permission has to be renewed.'):dms.length?finishedTalks(finished,dms.length):T('Birebir ve grup sohbetlerini, kendine yazdığın notları seç.','Choose direct and group conversations and the notes you wrote to yourself.'),
      h('a.btn',{href:'#sohbetler'},ended?T('İzni yenile','Renew permission'):T('Sohbetleri seç','Choose conversations')),ended?'stop':'ready'))};
}
const ticked=(ok,look)=>ok?h('i.box',{key:'ok','aria-hidden':'true'},icon(icons.check)):look?mark(look):h('i.box',{key:'open','aria-hidden':'true'});
// When everything has arrived, bubbles in the colours of both worlds rain on the stage. Once per visit.
const party=()=>!S.cheered&&h('div.party',{key:'party','aria-hidden':'true',born:()=>setTimeout(()=>{S.cheered=true;draw()},14000)},Array.from({length:46},(_,i)=>h('i',{key:i,css:{'--x':(i*61%100)+'%','--size':(12+i*7%17)+'px','--t':(3.4+i*13%24/10).toFixed(1)+'s','--at':(i*29%26/10).toFixed(1)+'s','--dx':(i*47%160-80)+'px','--turn':(i*83%720-360)+'deg'}})));
// An open step wears the colour of the state it waits for.
const step=(key,ok,title,note,act,look)=>h('li',{key,'data-ok':ok===null?null:String(!!ok),'data-s':ok?null:look},ticked(ok,look),h('div',h('strong',title),h('span',note)),h('div.acts',!ok&&act));
function staffOverview(){
  const dms=S.board.dms.map(m=>({...m,phase:phase(m)})),allowed=S.board.grants.filter(g=>g.active&&g.move).map(g=>({id:g.id,label:g.label,goal:g.move.code==='ready'?'scan':'send',...g.move}));
  // Conversations come first. Someone who only allowed channels sees those instead.
  const shown=dms.length?asItems(dms):asItems(allowed.map(m=>({...m,phase:phase(m)}))),left=sum(dms,'left'),stuck=dms.filter(groups.act),{todo,rows}=steps(),details=()=>{location.hash=dms.length?'sohbetler':'izinler'};
  // Open steps come before the picture. Once there are none, the picture moves up onto the stage.
  const sea=shown.length>0&&crossing(shown,dms.length?'conversation':'channel',details),states=shown.length>0&&legend(shown,details);
  return [stage(todo?T('Senden '+['','bir','iki','üç'][todo]+' adım bekleniyor',['','One step is','Two steps are','Three steps are'][todo]+' waiting for you'):left?T('Mesajların yolda','Your messages are on their way'):T('Senden beklenen bir şey kalmadı','There is nothing left for you to do'),
      todo?T('Tamamladıklarından sonrası arka planda ilerler, sayfayı kapatabilirsin.','Everything after that runs in the background, and you can close this page.'):left?T(num(left)+' mesajın sırada. Sayfayı kapatabilirsin, aktarım arka planda sürüyor.',some(left,'message')+' to go. You can close this page, the transfer runs in the background.'):T('Yeni bir izin gerekirse burada görürsün.','If another permission is needed, you will see it here.'),{more:!todo&&sea}),
    h('section',{key:'todo'},rows),
    sea&&h('section',{key:'sea'},todo>0&&h('div.bay',{css:lined()},tide(true),sea),states),
    stuck.length>0&&h('section',{key:'stuck'},h('h2',decide()),h('ul.rows.moves',stuck.map((m,i)=>h('li',{key:m.id,'data-s':m.phase.key,css:{'--i':String(i)}},mark(m.phase.key),h('div',h('strong',m.label),h('span',stateText(m))),h('div.acts',dmActs(m))))))];
}

// ── Frame ──────────────────────────────────────────────────────────────────
// address, name, page, who may open it, what to load when it opens
const tabs=[['ozet',()=>T('Genel bakış','Overview'),overview,null,()=>S.me.owner&&S.people&&now()-S.peopleAt>60&&loadPeople().catch(()=>{})],['kanallar',()=>T('Kanallar','Channels'),channelsView,me=>me.admin,()=>findLost(60)],['kisiler',()=>T('Kişiler','People'),peopleView,me=>me.owner,()=>now()-(S.peopleAt||0)<60||run('people',loadPeople)],
  ['kayitlar',()=>T('Kayıtlar','Activity'),recordsView,me=>me.owner,()=>run('events',loadEvents)],['sohbetler',()=>T('Sohbetler','Direct messages'),dmsView,null,()=>S.dms||loadDMs()],['izinler',()=>T('İzinler','Permissions'),permitsView,null,()=>S.channels||run('catalog',catalog)]];
const allowedTabs=()=>tabs.filter(t=>!t[3]||t[3](S.me));
function route(){
  const next=allowedTabs().find(t=>t[0]===location.hash.slice(1))||tabs[0];
  if(S.tab===next[0])return;
  S.tab=next[0];S.pick.clear();tip=null;
  scrollTo(0,0);
  next[4]?.();
  draw();
  setTimeout(()=>el('nav').querySelector('[aria-current]')?.scrollIntoView({inline:'center',block:'nearest'}),50);
}
const title=document.title;
const headline=()=>{const m=channels().filter(x=>!staysBehind(x)),t=sum(m,'total');return t?percent((t-sum(m,'left'))/t):T('Hazırlık','Preparing')};
// Everything is said again in the other language, including what the Worker words.
async function speak(to){
  lang=to;document.documentElement.lang=to;
  try{localStorage.setItem('language',to)}catch{}
  S.dms=S.events=null;draw();
  S.me=await api('status');
  if(!S.me.ready)return;
  await refresh();
  tabs.find(t=>t[0]===S.tab)?.[4]?.();
  pulse();   // an answer still on its way would arrive in the old language
}
async function leave(){await api('logout');S.board=null;trail.length=0;location.hash='';await boot()}
// Messages per hour over the last two days: shows at a glance whether the night was used.
let hourTip=null;
function hourly(){
  const rows=S.board.hours;
  if(rows.length<3)return null;
  const last=Math.floor(now()/3600),by=new Map(rows),bars=Array.from({length:48},(_,i)=>({t:last-47+i,n:by.get(last-47+i)||0})),top=Math.max(...bars.map(b=>b.n)),peak=bars.findIndex(b=>b.n===top);
  const label=b=>when(b.t*3600),pick=i=>()=>{hourTip=i;draw()};
  const x=S.board.health;
  const total=bars.reduce((n,b)=>n+b.n,0),clock=b=>new Date(b.t*3600000).getHours();
  return h('section',{key:'hours'},h('h2',T('Saat saat taşınan mesajlar','Messages moved per hour')),
    x?.cron>0&&h('p.hint',T('Aktarım sen yokken de sürer. Arka plan görevi en son '+span(now()-x.cron)+' önce çalıştı.','Transfers continue while you are away. The background task last ran '+span(now()-x.cron)+' ago.')),
    h('div.hours',{role:'img','aria-label':T('Son 48 saatte '+num(total)+' mesaj taşındı, en yoğun saat '+label(bars[peak]),some(total,'message')+' moved in the last 48 hours, most of them at '+label(bars[peak])),onpointerleave:pick(null)},
      bars.map((b,i)=>h('div.hour',{key:b.t,'data-on':hourTip===i?true:null,css:{'--p':String(top?b.n/top:0),'--i':String(i)},onpointerenter:pick(i)},
        (hourTip===null?i===peak:hourTip===i)&&h('span.value',{'data-side':i<4?'start':i>43?'end':null},hourTip===null?num(b.n):[h('b',T(num(b.n)+' mesaj',some(b.n,'message'))),' '+label(b)]),h('i'),
        clock(b)%12===0&&h('span.when',{'data-side':i>43?'end':null},clock(b)?'12:00':day(b.t*3600))))),
    h('details.numbers',h('summary',T('Sayıları göster','Show the numbers')),h('div.scroll',h('table',h('thead',h('tr',h('th',{scope:'col'},T('Saat','Hour')),h('th',{scope:'col'},T('Mesaj','Messages')))),h('tbody',bars.filter(b=>b.n).reverse().map(b=>h('tr',{key:b.t},h('td',label(b)),h('td',num(b.n)))))))));
}
// The share of messages that have arrived is the place where the two colours meet.
function arrivedShare(){
  if(!S.me?.ready)return S.me?.32:null;
  if(!S.board)return null;
  const moves=S.me.admin?channels().filter(m=>!staysBehind(m)):S.board.dms.map(m=>({...m,phase:phase(m)})),total=sum(moves,'total');
  if(!total)return S.me.admin?0:(3-steps().todo)*.3;
  return moves.every(m=>m.phase.key==='done')?1:Math.min(.97,1-sum(moves,'left')/total);
}
let opened=null;
function render(){
  const ready=S.me?.ready&&S.board,other=T('en','tr'),again=()=>link(T('Yeniden dene','Try again'),boot,{key:'again'});
  el('nav').setAttribute('aria-label',T('Bölümler','Sections'));
  paint(el('nav'),ready?allowedTabs().map(t=>h('a',{key:t[0],href:'#'+t[0],'aria-current':S.tab===t[0]?'page':null},t[1](),t[0]==='ozet'&&askedFor().length>0&&h('b.dot',{title:T('İznin bekleniyor','Waiting for your permission')},num(askedFor().length)))):[]);
  paint(el('account'),[link(other==='en'?'English':'Türkçe',()=>speak(other),{key:'language',lang:other}),S.me?.slack&&h('span',S.me.email),S.me?.slack&&btn(T('Çıkış','Sign out'),leave,{key:'leave'})].filter(Boolean));
  const here=el('nav').querySelector('[aria-current]');   // the white pill slides behind the open tab
  if(here)for(const [name,to] of [['--at',here.offsetLeft],['--wide',here.offsetWidth]])el('nav').style.setProperty(name,to+'px');
  paint(el('note'),[T('İçerik yalnızca Slack, Cloudflare ve ClickUp arasında işlenir. Mesaj metni kaydedilmez.','Content is only processed by Slack, Cloudflare and ClickUp. Message text is not stored.')]);
  paint(el('motion'),[link(still?T('Hareketi başlat','Start motion'):T('Hareketi durdur','Stop motion'),()=>settle(!still),{key:'motion'})]);
  const arrived=arrivedShare(),blank=text=>[h('div.stage',{key:'stage'},tide(),h('div.top',{key:'wait'},h('p.lead',S.fault?'':text))),S.fault&&notice('bad',S.fault,' ',again())];
  if(arrived!==null)setLine(arrived);
  if(line!==null)el('head').style.setProperty('--f',line.toFixed(4));
  // The stage always comes first, whatever has to be said stands right below it.
  const [top,...rest]=!S.me?blank(T('Yükleniyor…','Loading…')):!S.me.ready?startView():!S.board?blank(T('Durum yükleniyor…','Loading your status…')):(tabs.find(t=>t[0]===S.tab)||tabs[0])[2]();
  paint(el('main'),[top,...(ready?[S.fault&&notice('bad',S.fault+T(' Birazdan kendiliğinden yeniden denenecek.',' Trying again shortly.')),S.me.message&&notice('bad',S.me.message),!S.me.vault&&notice('bad',T('MIGRATION_KEY tanımlı değil. İzin ve aktarım çalışmaz.','MIGRATION_KEY is not set. Permissions and transfers do not work.'))]:[]),...rest].filter(Boolean));
  paint(el('toasts'),S.toasts.map(t=>h('div.toast',{key:t.id,'data-kind':t.kind},t.text)));
  document.title=(ready&&S.me.admin?headline()+' · ':'')+title;
  const box=el('box');
  box.dataset.wide=S.box?.wide?'yes':'';
  paint(box,dialog());
  // Each dialog is opened once. The browser reports a closed one a moment later, and it must not come back until then.
  if(!S.box){if(box.open)box.close()}else if(S.box!==opened&&!box.open)box.showModal();
  opened=S.box;
  // What does not fit into the window can be scrolled with the keyboard as well.
  const body=box.querySelector('.boxbody');
  if(body)body.tabIndex=body.scrollHeight>body.clientHeight?0:-1;
}
// Once a minute, and after every action of this person, the answer includes the authors and last messages of each channel.
let fullAt=0;
async function refresh(me){
  if(me)S.me=await api('status');
  take(await api('board'));
}
function take(b){
  if(S.board&&b.now<S.board.now)return;   // an older answer that arrived late
  if(b.full)fullAt=Date.now();
  else{const old=new Map((S.board?.channels||[]).map(m=>[m.id,m]));for(const m of b.channels){const {authors=[],recent=[],members=[]}=old.get(m.id)||{};Object.assign(m,{authors,recent,members})}}
  for(const m of b.dms)if(m.kind==='self')m.label=ownNotes();
  S.board=b;S.drift=b.now-Math.floor(Date.now()/1000);S.fault='';draw();
}

// Someone may delete a channel in ClickUp after it was moved. An administrator's open page looks for that every
// few minutes, and as soon as it comes back into view.
let lookedAt=0;
async function findLost(seconds){
  if(!S.me?.admin||!S.board?.channels.some(m=>m.stats.ok>0)||Date.now()-lookedAt<seconds*1000)return;
  const said=lang;
  lookedAt=Date.now();
  try{const {board}=await api('lost');if(said===lang)take(board)}catch{}   // it looks again later, nothing waits for the answer
}

// ── Heartbeat ──────────────────────────────────────────────────────────────
// Cloudflare moves messages every minute on its own. An open page lends a hand and shows it live.
let beat=0;
async function pulse(){
  const id=++beat;
  let rest=1500;
  while(id===beat){
    await pause(rest);
    if(id!==beat||!S.me?.ready||!S.board)return;
    try{
      const moves=[...S.board.dms,...S.board.channels],going=moves.filter(m=>m.run&&m.stage!=='done'),due=going.some(m=>!m.busy&&m.next<=now());
      const full=Date.now()-fullAt>60000,j=due?await api('tick',{full}):{board:await api('board',{full})};
      if(id!==beat)return;
      take(j.board);findLost(300);
      rest=j.worked?600:going.length?6000:20000;
      if(document.hidden)rest=Math.max(rest,60000);
    }catch(e){
      rest=Math.max(15000,(e.wait||0)*1000);
      S.fault=e.message;draw();
    }
  }
}
async function boot(){
  try{
    S.me=await api('status');S.fault='';
    if(!S.me.ready){beat++;S.board=S.dms=S.channels=S.people=S.events=S.coverage=null;S.tab='';draw();return}
    await refresh();
    S.tab='';route();
    if(S.me.owner&&!S.coverage)Promise.all([S.people||loadPeople(),loadCoverage()]).catch(e=>toast(e.message,'bad'));
    pulse();
  }catch(e){S.fault=e.message;draw()}
}
new ResizeObserver(()=>{document.documentElement.style.setProperty('--bar',el('head').offsetHeight+'px');draw()}).observe(el('head'));
inStep(el('head'));
const picture=el('companyLogo');
picture.onerror=()=>{picture.hidden=true};
if(picture.complete&&!picture.naturalWidth)picture.hidden=true;
addEventListener('hashchange',()=>{if(S.me?.ready)route()});
el('box').addEventListener('close',()=>{if(S.box&&!el('box').open)closeBox()});
el('box').addEventListener('click',e=>{if(e.target===el('box'))closeBox()});
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&S.board){pulse();findLost(20)}});
addEventListener('focus',()=>findLost(20));
// Times left and "minutes ago" move on without a request.
setInterval(()=>{if(S.board&&!document.hidden)draw()},30000);
boot();`].join('\n\n'),
  slacklogo:picture(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 124 124">
<g fill="#36C5F0"><rect y="32" width="59" height="27" rx="13.5"/><path d="M59 27H45.5A13.5 13.5 0 1 1 59 13.5Z"/></g>
<g fill="#2EB67D" transform="rotate(90 62 62)"><rect y="32" width="59" height="27" rx="13.5"/><path d="M59 27H45.5A13.5 13.5 0 1 1 59 13.5Z"/></g>
<g fill="#ECB22E" transform="rotate(180 62 62)"><rect y="32" width="59" height="27" rx="13.5"/><path d="M59 27H45.5A13.5 13.5 0 1 1 59 13.5Z"/></g>
<g fill="#E01E5A" transform="rotate(270 62 62)"><rect y="32" width="59" height="27" rx="13.5"/><path d="M59 27H45.5A13.5 13.5 0 1 1 59 13.5Z"/></g></svg>`),
  clicklogo:picture(`<svg width="64" height="64" viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg">
<path fill-rule="evenodd" clip-rule="evenodd" d="M6.43828 50.2095C5.81176 49.4456 5.94882 48.3212 6.71918 47.7027L14.0169 41.8433C14.6535 41.3322 15.5841 41.4476 16.1032 42.0777C21.06 48.0956 26.32 50.8815 32.142 50.8815C37.9238 50.8815 43.0403 48.135 47.7801 42.1839C48.2888 41.5452 49.2172 41.4131 49.8629 41.9129L57.2604 47.6377C58.0415 48.2422 58.1989 49.3637 57.5855 50.1379C50.5775 58.9839 41.9971 63.6446 32.142 63.6446C22.3156 63.6446 13.6586 59.013 6.43828 50.2095Z" fill="url(#paint0_linear_8_569)"/>
<path fill-rule="evenodd" clip-rule="evenodd" d="M32.4953 17.1804C32.2202 16.9368 31.8067 16.9367 31.5314 17.1801L15.663 31.2116C15.0564 31.748 14.1285 31.6857 13.599 31.0731L7.40986 23.9122C6.88774 23.3082 6.95019 22.3961 7.54979 21.8688L31.0527 1.20062C31.6021 0.717503 32.4248 0.717611 32.9741 1.20088L56.4822 21.8847C57.0822 22.4125 57.1439 23.3256 56.6205 23.9294L50.4164 31.0866C49.8862 31.6982 48.9589 31.7594 48.353 31.2229L32.4953 17.1804Z" fill="url(#paint1_linear_8_569)"/>
<defs>
<linearGradient id="paint0_linear_8_569" x1="5.3335" y1="32.1624" x2="58.6653" y2="32.1624" gradientUnits="userSpaceOnUse">
<stop offset="0.225962" stop-color="#6647F0"/>
<stop offset="0.793269" stop-color="#0091FF"/>
</linearGradient>
<linearGradient id="paint1_linear_8_569" x1="5.3335" y1="31.6447" x2="58.6653" y2="31.6447" gradientUnits="userSpaceOnUse">
<stop stop-color="#FF02F0"/>
<stop offset="0.778846" stop-color="#F76808"/>
</linearGradient>
</defs>
</svg>`)
};
// Replaces {{name}} marks. Values may contain marks themselves, one level deep.
function page(nonce,brand,lang){
  const own=brand.name==='Migration Center';
  const values={...parts,nonce,lang,version,consent:consentVersion,name:brand.name,domain:brand.domain,accent:brand.accent,ink:brand.ink,icon,
    logo:brand.logo?'src="'+brand.logo+'"':'hidden',alt:own?'':brand.name,own:own?'data-own':''};
  const fill=(text,depth=0)=>text.replace(/\{\{([a-z]+)\}\}/g,(all,k)=>k in values?depth<1?fill(values[k],depth+1):values[k]:all);
  return fill(parts.shell);
}

// ── index ─────────────────────────────────────────────────────────────────
// Slack → ClickUp Migration Center · Cloudflare Worker entry point.

// Reads at most "limit" bytes, whatever the Content-Length header claims.
async function readBody(req,limit){
  const reader=req.body?.getReader(),chunks=[];
  let used=0;
  while(reader){
    const {done,value}=await reader.read();
    if(done)break;
    used+=value.byteLength;
    if(used>limit){await reader.cancel().catch(()=>{});throw new Stop(T('İstek çok uzun.','The request is too long.'))}
    chunks.push(value);
  }
  return new TextDecoder().decode(await new Blob(chunks).arrayBuffer());
}
// An administrator whose ClickUp membership ended loses the panel within minutes, even with a valid cookie.
const members=new Map();
async function stillMember(env,s){
  if(members.get(s.login)>now())return true;
  const key='member-'+s.login;
  let teams;
  try{teams=(await cuCall(s.ct,'v2/team',T('yönetici doğrulama','administrator check'))).teams}
  catch(e){
    if(e.rejected)return false;
    // Transfers may be using up this very quota. The panel must not go dark then, so a recent answer counts.
    if(Number(await getMeta(env.DB,key)||0)>now()-3600)return true;
    throw e;
  }
  if(!teams?.some(t=>String(t.id)===s.workspace))return false;
  if(members.size>200)members.clear();
  members.set(s.login,now()+300);
  await setMeta(env.DB,key,now());
  return true;
}
async function status(env,s,auth,ready){
  let dm=null,unknown=false,behalf=false;
  try{behalf=await behalfOn(env.DB)}catch{}
  if(ready)try{dm=await env.DB.prepare('SELECT expires,login FROM mc_dm_grants WHERE space=? AND actor=? AND expires>?').bind(scopeOf(s),s.uid,now()).first()}catch{unknown=true}
  return {slack:!!auth,ready,vault:vaultReady(env),admin:ready&&admin(s,env),owner:ready&&owner(s,env),email:auth?s.email:'',workspace:ready?s.name:'',
    sessionExpires:ready?s.exp:null,dmPermission:!!dm,dmExpires:dm?.expires??null,dmUnknown:unknown,behalf,
    wants:{dmConsent:s.dmConsent!==null,inventory:s.inventory!==false},message:s.error||(auth&&!s.canFiles?canRead:'')};   // ticked beforehand on the sign-in page
}
const needsSlack=new Set(['listDMs','shareIndex','channels','grant','preview','send','settle','moveDMs','coverage','people','issues','events']);
const shareFirst=T('Önce paylaşım seçimini onayla.','Confirm sharing first.');
const adminActions=new Set(['targets','people','events','coverage','lost','place','add','behalf']);
// An archived channel is not moved by default. Only an administrator puts one on the list, then its members can allow it too.
const listed=async(db,space)=>new Set((await db.prepare("SELECT source FROM mc_moves WHERE space=? AND kind='channel' AND stage!='out'").bind(space).all()).results.map(r=>r.source));

async function act(env,s,input,ctx){
  const db=env.DB,isAdmin=admin(s,env),isOwner=owner(s,env),space=scopeOf(s),action=input.action;
  if(isAdmin&&(adminActions.has(action)||['board','tick','move','issues','resolve'].includes(action)))check(await stillMember(env,s),T('ClickUp üyeliğin doğrulanamadı. Yeniden bağlan.','Your ClickUp membership could not be verified. Connect again.'));
  if(s.rot&&needsSlack.has(action))await hydrateSlack(env,s);
  switch(action){
    case 'verifyGrant':return verifyOwnGrant(env,s,input.id,async(account,source,priv)=>{
      check((await slackChannel(account.st,source)).priv===priv,T('Kanalın gizliliği değişti. İzni yeniden ver.','The channel’s visibility has changed. Give the permission again.'));
    });
    case 'grantDM':checkConsent(input);await grantDM(env,s);await wakeFor(db,space,s.uid);return {ok:true,dmPermission:true};
    case 'revokeDM':check(input.approved===true,T('İzni kaldırmayı onayla.','Confirm that you withdraw the permission.'));await revokeDM(db,s);return {ok:true,dmPermission:false};
    case 'channels':{
      const all=await listChannels(s),on=isAdmin?null:await listed(db,space),open=all.filter(c=>isAdmin||!c.archived||on.has(c.id));
      return {sources:await signEntries(s,open),kept:all.length-open.length};
    }
    // For a private channel the administrator is not in. Its members find it on their pages from now on. When the owner adds it
    // while channels are allowed on behalf of connected members, the access of one of them may open it right away.
    case 'add':{
      check(isAdmin,T('Yönetici yetkisi gerekli.','Administrator rights are needed.'));
      const entry=await verifiedEntry(s,input.source);
      check(entry.channel===true&&(entry.archived===true||isOwner&&entry.private===true),T('Bir kanal seç.','Choose a channel.'));
      const mv=await ensureMove(db,{space,kind:'channel',source:entry.id,label:entry.label,priv:Number(entry.private),opts:{...(entry.archived?{archived:true}:{}),...(isOwner&&entry.private?{open:true}:{})}});
      await audit(db,space,s.uid,J`${entry.label} · ${entry.archived?T('Arşivdeki kanal listeye eklendi','Archived channel added to the list'):T('Kanal üyeleri adına listeye eklendi','Added to the list on behalf of its members')}`,mv.id);
      return {ok:true};
    }
    case 'grant':{
      checkConsent(input);
      check(s.canFiles,canRead);
      const entry=await verifiedEntry(s,input.source);
      check(entry.channel===true,T('Bir kanal seç.','Choose a channel.'));
      const c=await slackChannel(s.st,entry.id);
      check(c.priv===entry.private,T('Kanalın gizliliği değişti. Listeyi yenile.','The channel’s visibility has changed. Reload the list.'));
      check(!c.archived||isAdmin||(await listed(db,space)).has(entry.id),T('Bu kanal Slack’te arşivlenmiş. Taşınması gerekiyorsa geçiş yöneticisi eklemeli.','This channel is archived in Slack. If it has to move, a migration administrator adds it first.'));
      const label='#'+c.name,g=await addGrant(env,s,{source:entry.id,label,priv:Number(c.priv),allowCreate:input.allowCreate===true});
      const mv=await ensureMove(db,{space,kind:'channel',source:entry.id,label,priv:Number(c.priv),opts:c.archived?{archived:isAdmin}:{}});
      if(g.created)await audit(db,space,s.uid,J`${label} · ${T('Kanal izni verildi · koşul ','Channel permission given · terms ')}${consentVersion}`,mv.id);
      await wake(db,space,entry.id);
      await wakeFor(db,space,s.uid);
      return {id:g.id};
    }
    case 'behalf':{
      check(isOwner,T('Başkaları adına yalnızca geçiş sorumlusu izin verebilir.','Only the migration owner can give permission on behalf of others.'));
      check(input.confirmed===true,T('Önce onayla.','Confirm first.'));
      const on=input.on===true;
      await setBehalf(db,space,on);
      await audit(db,space,s.uid,on?T('Bütün kanallarda bağlı üyeler adına izin verildi','All channels allowed on behalf of connected members'):T('Bağlı üyeler adına verilen kanal izni kaldırıldı','Permission on behalf of connected members withdrawn'));
      return {ok:true};
    }
    case 'decline':{
      const text=await decline(db,s,input);
      await audit(db,space,s.uid,text);
      if(input.all===false)await wakeFor(db,space,s.uid);
      return {ok:true};
    }
    case 'revoke':{
      const row=await dropGrant(db,s,input.id);
      if(row)await audit(db,space,s.uid,J`${row.source===dmSource?T('DM aktarımı','DM transfer'):row.label} · ${T('İzin kaldırıldı','Permission withdrawn')}`);
      await purge(db);
      return {ok:true};
    }
    case 'shareIndex':{
      check(input.approved===true,shareFirst);
      const shared=await shareIndex(env,s);
      await wakeFor(db,space,s.uid);
      return shared;
    }
    case 'dropIndex':check(input.approved===true,shareFirst);await db.prepare('DELETE FROM mc_index WHERE space=? AND actor=?').bind(space,s.uid).run();return {ok:true};
    case 'listDMs':return listDMs(env,s,input.batch);
    case 'moveDMs':return moveDMs(env,s,input);
    case 'preview':return preview(env,s,input);
    case 'send':return sendPicked(env,s,input);
    case 'settle':return settlePicked(env,s,input);
    case 'board':return board(env,s,input.full!==false);
    // One slice of work for this person's own panel. The cron trigger does the same without a browser.
    case 'tick':{
      check(vaultReady(env),T('İzinler için ayrı bir MIGRATION_KEY secret ekle.','Permissions need a separate MIGRATION_KEY secret.'));
      if(input.id!==undefined)await moveFor(db,s,input.id,isAdmin);
      const work=runOne(env,s,isAdmin,input.id,15000);
      ctx?.waitUntil?.(work.catch(()=>{}));
      return {worked:await work,board:await board(env,s,input.full!==false)};
    }
    case 'move':
      check(recordID(input.id),T('Geçersiz kayıt.','Not a valid record.'));
      if(['start','out','in','target','options','again'].includes(input.op))check(input.confirmed===true,T('Önce onayla.','Confirm first.'));
      await (input.op==='again'?startOver:control)(env,s,input,isAdmin);
      return {ok:true};
    case 'place':return placeOf(env,s,input.id,isAdmin);
    case 'lost':case 'targets':
      check(isAdmin,T('Yönetici yetkisi gerekli.','Administrator rights are needed.'));
      if(action==='targets')return listTargets(env,s,input.id);
      await findLost(env,s);
      return {board:await board(env,s)};
    case 'issues':return issues(env,s,input.id);
    case 'resolve':return resolve(env,s,input);
    case 'people':case 'events':case 'coverage':
      check(isOwner,T('Bu görünüm yalnızca geçiş sorumlusuna açık.','Only the migration owner can open this view.'));
      return ({people,events,coverage})[action](env,s,input);
    default:throw new Stop(T('Geçersiz işlem.','Not a valid action.'));
  }
}

// The page sends its reader's choice in Accept-Language. The first visit carries the browser's own.
const readerLanguage=req=>/^\s*(tr\b|\*|$)/i.test(req.headers.get('Accept-Language')||'')?'tr':'en';

export default {
  // Runs without a browser: continues started transfers, then cleans up expired permissions.
  async scheduled(event,env){
    const db=env.DB,last=Number(await init(db).then(()=>getMeta(db,'cron'))||0),t=now();
    await setMeta(db,'cron',t);
    if(last&&t>last)await setMeta(db,'every',t-last);
    if(Number(await getMeta(db,'purged')||0)<t-600){await purge(db);await setMeta(db,'purged',t)}
    if(vaultReady(env)&&env.SLACK_TEAM_ID)await runAll(env,/^\*(\/1)? \* \* \* \*$/.test(event?.cron||'* * * * *')?52000:240000);
  },
  async fetch(req,env,ctx){
    const url=new URL(req.url),p=url.pathname,nonce=rand(),lang=readerLanguage(req);
    const brand=branding(env);
    const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY',
      'Strict-Transport-Security':'max-age=31536000','Cross-Origin-Opener-Policy':'same-origin','Permissions-Policy':'camera=(), microphone=(), geolocation=()',
      'Content-Security-Policy':"default-src 'none'; img-src data: "+brand.origin+"; font-src data:; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+"'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"};
    const json=(j,status=200)=>Response.json(inLanguage(j,lang),{status,headers});
    const back=()=>new Response(null,{status:303,headers:{...headers,Location:'/'}});
    const callback=req.method==='GET'&&['/callback/slack','/callback/clickup'].includes(p);
    let phase=T('Ayarlar','Settings'),session;
    try{
      cfg(env);
      check(url.protocol==='https:'&&url.origin===env.APP_ORIGIN,T('APP_ORIGIN ayarını kontrol et. Sonda / kullanma.','Check APP_ORIGIN. It must not end with a slash.'));
      if(req.method==='GET'&&p==='/'&&!url.search)return new Response(page(nonce,brand,lang),{headers:{...headers,'Content-Type':'text/html;charset=UTF-8'}});
      const s=session=await openCookie(req,env);
      if(callback){
        phase=p.endsWith('/slack')?'Slack OAuth':'ClickUp OAuth';
        const fresh=await exchange(env,s,p.split('/')[2],url.searchParams);
        if(fresh.ct){
          await init(env.DB);
          fresh.login=rand();
          await recordLogin(env.DB,fresh);
          await arrived(env.DB,fresh);
          if(s.rotation)await storeRotation(env,fresh,s.rotation);
          if(s.dmConsent===consentVersion)try{await grantDM(env,fresh);await wakeFor(env.DB,scopeOf(fresh),fresh.uid)}catch{fresh.error=T('DM izni kaydedilemedi. İzni tekrar ver.','The DM permission could not be saved. Give it again.')}
          if(s.inventory===true)try{await shareIndex(env,{...fresh,st:s.st})}catch{fresh.error=T('Kanal adları paylaşılamadı. İzinler sekmesinden yeniden deneyebilirsin.','The channel names could not be shared. You can try again under Permissions.')}
        }
        phase=J`${phase} • ${T('Oturum kaydı','Session record')}`;
        headers['Set-Cookie']=await seal(env,fresh);
        return back();
      }
      if(req.method!=='POST'||p!=='/api'||url.search||req.headers.get('Origin')!==url.origin||
         req.headers.get('Content-Type')!=='application/json'||Number(req.headers.get('Content-Length')||0)>65536)return json({error:T('İstek reddedildi.','The request was refused.')},403);
      const input=JSON.parse(await readBody(req,65536)),action=input.action;
      phase=T('Oturum','Session');
      if(action==='logout'){
        if(s.login){
          await init(env.DB);
          await env.DB.prepare('DELETE FROM mc_login WHERE space=? AND actor=? AND login=?').bind(scopeOf(s),s.uid,s.login).run();
          if(s.rot)await purge(env.DB).catch(()=>{});
        }
        headers['Set-Cookie']=clearCookie;
        return json({ok:true});
      }
      await init(env.DB);
      if(s.login){
        const live=await env.DB.prepare('SELECT 1 AS ok FROM mc_login WHERE space=? AND actor=? AND login=? AND expires>?').bind(scopeOf(s),s.uid,s.login,now()).first();
        if(!live){
          headers['Set-Cookie']=clearCookie;
          if(action==='status')return json(await status(env,{},false,false));
          return json({error:T('Oturum kapatıldı. Yeniden bağlan.','The session has ended. Connect again.')},401);
        }
      }
      const {team,workspace}=spaces(env);
      const auth=!!(s.st||s.rot)&&s.team===team&&allowed(env,s.email),ready=!!(auth&&s.ct&&s.workspace===workspace&&s.session&&s.login);
      if(action==='status')return json(await status(env,s,auth,ready));
      if(action==='slack'||action==='clickup'){
        check(action==='slack'||auth&&!ready,T('Önce Slack hesabını bağla.','Connect your Slack account first.'));
        if(action==='clickup'&&input.dmConsent===true)check(input.consentVersion===consentVersion,T('Yeni izin koşulları için sayfayı yenile.','Reload the page to see the new terms.'));
        const state=rand(),until=now()+600;
        const keep=action==='slack'?{}:{inventory:input.inventory===true,dmConsent:input.dmConsent===true?consentVersion:null,uid:s.uid,st:s.st,rotation:s.rotation,canFiles:s.canFiles,groups:s.groups,groupRead:s.groupRead,email:s.email,team};
        headers['Set-Cookie']=await seal(env,{...keep,provider:action,state,until,exp:until});
        return json({url:authURL(env,action,state)});
      }
      if(!ready)return json({error:T('Oturum süresi doldu. Yeniden bağlan.','Your session has expired. Connect again.')},401);
      phase=T('İşlem','Action');
      return json(await act(env,s,input,ctx));
    }catch(e){
      if(!(e instanceof Stop))console.error(JSON.stringify({level:'error',code:'request',phase:phase.en??phase,text:String(e?.message).slice(0,200)}));
      const error=e instanceof Stop?e.text:platformLimit(e)?T('Cloudflare’in tek çalıştırmadaki istek sınırı doldu. Worker’ın Workers Paid planında olduğunu kontrol et.','Cloudflare’s limit of requests per run was reached. Check that the Worker is on the Workers Paid plan.')
        :J`${phase} • ${T('Beklenmeyen hata. Yeniden dene.','Unexpected error. Try again.')}`;
      if(callback&&url.origin===env.APP_ORIGIN&&env.SESSION_SECRET?.length>=32){
        const keep=p==='/callback/clickup'&&session?.provider==='clickup'&&session.state&&session.state===url.searchParams.get('state')&&session.until>now()&&
          session.st&&session.team===spaces(env).team&&allowed(env,session.email);
        const saved=keep?{inventory:session.inventory,dmConsent:session.dmConsent,uid:session.uid,team:session.team,email:session.email,st:session.st,rotation:session.rotation,canFiles:session.canFiles,groups:session.groups,groupRead:session.groupRead,exp:session.exp}:{exp:now()+180};
        headers['Set-Cookie']=await seal(env,{...saved,error});
        return back();
      }
      return json({error,wait:e.wait||e.again||0},e.wait?429:400);
    }
  }
};
