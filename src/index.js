// Slack → ClickUp Migration Center · Cloudflare Worker entry point.
import {Stop,check,now,rand,scopeOf,recordID,inLanguage,T,J} from './core.js';
import {cuCall,platformLimit} from './http.js';
import {cfg,branding,allowed,spaces,admin,owner,vaultReady} from './config.js';
import {init,purge,audit,setMeta,getMeta} from './store.js';
import {seal,openCookie,clearCookie,authURL,exchange,recordLogin,storeRotation,hydrateSlack} from './session.js';
import {canRead} from './content.js';
import {consentVersion,checkConsent,addGrant,dropGrant,grantDM,revokeDM,verifyOwnGrant,behalfOn,setBehalf,decline,dmSource} from './grants.js';
import {listDMs,listChannels,signEntries,verifiedEntry,slackChannel} from './sources.js';
import {ensureMove,wake,wakeFor,arrived,runAll,runOne,control,listTargets,moveFor} from './moves.js';
import {moveDMs,preview,sendPicked,settlePicked} from './dm.js';
import {findLost,placeOf,startOver} from './again.js';
import {board,people,events,coverage,shareIndex,issues,resolve} from './board.js';
import {page} from './page.js';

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
