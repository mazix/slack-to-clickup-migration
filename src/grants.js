// Permissions. A channel permission covers one channel, a DM permission covers the author's own
// messages in shared conversations. Both last seven days from approval and can be withdrawn at any time.
// The migration owner can answer for people who are connected, see "On behalf of the authors".
import {Stop,check,now,rand,mail,recordID,WEEK,scopeOf,lockValue,openValue,T,J} from './core.js';
import {cuCall} from './http.js';
import {allowed,spaces,vaultReady} from './config.js';
import {hydrateSlack} from './session.js';
import {audit} from './store.js';

// 7d-v2: permissions include messages written while they are valid and let the approving
// member's account post for people who cannot sign in any more.
export const consentVersion='7d-v2';
const currentTerms=2;
export const dmSource='dm';
export function checkConsent(input){
  check(input.approved===true&&input.consentVersion===consentVersion,T('İzin koşulları güncellendi. Sayfayı yenileyip izni tekrar onayla.','The terms have changed. Reload the page and approve again.'));
}
const context=(env,j)=>JSON.stringify([env.APP_ORIGIN,j.space,j.id,j.actor,j.source,j.label,j.priv,j.expiry,j.cutoff]);
export async function openGrant(env,j){
  let x;
  try{x=await openValue(env.MIGRATION_KEY,context(env,j),j.secret)}
  catch{throw Object.assign(new Stop(T('Kayıtlı izin açılamadı.','The stored permission could not be opened.')),{login:true})}
  if(x.uid!==j.actor||!allowed(env,x.email)||scopeOf(x)!==j.space)throw Object.assign(new Stop(T('Kayıtlı izin bu hesapla eşleşmiyor.','The stored permission does not match this account.')),{login:true});
  return x;
}
// "from" is another permission of the same person whose access opens this channel, see "On behalf of a member" below. What is
// created then says so and ends together with it. A permission the person gives later takes its place.
export async function addGrant(env,s,{source,label,priv,allowCreate=false},from=null){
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
export async function dropGrant(db,s,id){
  check(recordID(id),T('Geçersiz izin.','Not a valid permission.'));
  const row=await db.prepare('SELECT label,source FROM mc_jobs WHERE id=? AND space=? AND actor=? AND secret IS NOT NULL').bind(id,scopeOf(s),s.uid).first();
  await db.batch([
    db.prepare("UPDATE mc_jobs SET secret=NULL,stage='closed',flag='withdrawn',lease=NULL,updated=? WHERE space=? AND actor=? AND id=?").bind(now(),scopeOf(s),s.uid,id),
    endLent(db,'space=? AND actor=? AND marker=?',scopeOf(s),s.uid,id)
  ]);
  return row;
}
// Ends what the owner opened with a member's access, and nothing a person has given.
export const endLent=(db,where,...a)=>db.prepare("UPDATE mc_jobs SET secret=NULL,stage='closed',flag='ended',lease=NULL,updated=? WHERE flag='lent' AND secret IS NOT NULL AND "+where).bind(now(),...a);

// --- DM author permission -------------------------------------------------
const dmContext=(env,g)=>JSON.stringify(['dm-author-v1',env.APP_ORIGIN,g.space,g.actor,g.login,g.expires]);
export async function grantDM(env,s){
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
export async function revokeDM(db,s){
  const out=await db.prepare('DELETE FROM mc_dm_grants WHERE space=? AND actor=?').bind(scopeOf(s),s.uid).run();
  if(out.meta.changes)await audit(db,scopeOf(s),s.uid,T('DM yazar izni kaldırıldı','DM permission withdrawn'));
}
export async function activeDMs(db,space,ids){
  const rows=await db.prepare('SELECT actor FROM mc_dm_grants WHERE space=? AND expires>? AND actor IN (SELECT value FROM json_each(?))').bind(space,now(),JSON.stringify(ids)).all();
  return new Set(rows.results.map(r=>r.actor));
}
// Opens another author's ClickUp access for their own messages. Their Slack access is never stored here.
export async function dmWriter(env,space,account){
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
export const refused=refusal('m','a');
export const connected="(EXISTS(SELECT 1 FROM mc_dm_grants d WHERE d.space=m.space AND d.actor=a.actor AND d.expires>?) OR EXISTS(SELECT 1 FROM mc_jobs c WHERE c.space=m.space AND c.actor=a.actor AND c.terms>=2 AND c.secret IS NOT NULL AND c.expiry>?))";
export const mayAnswer=`(${onBehalf} AND NOT ${refused})`;
export const behalfOn=async db=>(await db.prepare("SELECT v FROM mc_meta WHERE k='behalf'").first())?.v==='1';
export const setBehalf=(db,space,on)=>db.batch(on?[
  db.prepare("INSERT OR REPLACE INTO mc_meta(k,v) VALUES('behalf','1')"),
  db.prepare("UPDATE mc_moves SET next=0 WHERE space=? AND kind='channel' AND run=1 AND code IN ('perm','reader')").bind(space)
]:[
  // Switched off, it is off everywhere. A channel that was left out of it stays left out.
  db.prepare("DELETE FROM mc_meta WHERE k='behalf'"),
  db.prepare("UPDATE mc_moves SET opts=json_remove(opts,'$.behalf') WHERE space=? AND kind='channel' AND json_extract(opts,'$.behalf')=1").bind(space),
  endLent(db,'space=?',space)
]);
// Somebody refuses a permission on their behalf, before or after it was given. One channel is kept as a withdrawn one of theirs.
export async function decline(db,s,{source,all}){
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
export async function answeredFor(env,move,space,account){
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
export async function lenders(db,mv){
  const rows=(await db.prepare(`SELECT b.* FROM mc_moves m JOIN (SELECT i.actor FROM mc_index i,json_each(i.items) e WHERE i.space=? AND i.seen>? AND json_extract(e.value,'$.id')=?
    UNION SELECT w.actor FROM mc_authors w WHERE w.move=? AND w.why='') a JOIN mc_jobs b ON b.space=m.space AND b.actor=a.actor
  WHERE m.id=? AND ${usable} AND ${mayAnswer} ORDER BY b.expiry DESC`).bind(mv.space,now()-WEEK,mv.source,mv.id,mv.id,now()).all()).results;
  return rows.filter((r,i)=>rows.findIndex(o=>o.actor===r.actor)===i).slice(0,12);   // each person once, with the permission that lasts longest
}
// The channels of the shared lists that could be opened this way.
export const openable=async(db,space)=>new Set((await db.prepare(`WITH k AS (SELECT i.space,i.actor,json_extract(e.value,'$.id') source FROM mc_index i,json_each(i.items) e WHERE i.space=? AND i.seen>?)
  SELECT DISTINCT k.source FROM k WHERE EXISTS(SELECT 1 FROM mc_jobs b WHERE b.space=k.space AND b.actor=k.actor AND ${usable}) AND NOT ${refusal('k','k')}`).bind(space,now()-WEEK,now()).all()).results.map(r=>r.source));

// Read-only check for the person who gave the permission. Does not touch the deadline.
export async function verifyOwnGrant(env,s,id,readable){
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
