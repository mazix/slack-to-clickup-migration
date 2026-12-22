// Sign-in with Slack and ClickUp, the encrypted session cookie and Slack token rotation.
import {Stop,check,now,rand,mail,WEEK,scopeOf,lockValue,openValue} from './core.js';
import {requestJSON,stCall,cuCall} from './http.js';
import {allowed,companyDomain,spaces,vaultReady,groupMode} from './config.js';

const cookieName='__Host-migration';
const sessionSeconds=WEEK;
export async function seal(env,s){
  const b=await lockValue(env.SESSION_SECRET,env.APP_ORIGIN,s);
  check(b.length<3800,'Oturum boyutu tarayıcı sınırını aştı.');
  return cookieName+'='+b+'; Secure; HttpOnly; Path=/; SameSite=Lax; Max-Age='+Math.max(0,s.exp-now());
}
export async function openCookie(req,env){
  try{
    const raw=(req.headers.get('Cookie')||'').split(/; */).find(x=>x.startsWith(cookieName+'='));
    if(!raw||raw.length>3900)return {};
    const s=await openValue(env.SESSION_SECRET,env.APP_ORIGIN,raw.slice(cookieName.length+1));
    return s.exp>now()?s:{};
  }catch{return {}}
}
export const clearCookie=cookieName+'=; Secure; HttpOnly; Path=/; SameSite=Lax; Max-Age=0';

const slackScopes='im:read,im:history,users:read,users:read.email,files:read,channels:read,channels:history,groups:read,groups:history';
export function authURL(env,provider,state){
  const slack=provider==='slack';
  const a=new URL(slack?'https://slack.com/oauth/v2/authorize':'https://app.clickup.com/api');
  a.search=new URLSearchParams({client_id:slack?env.SLACK_CLIENT_ID:env.CLICKUP_CLIENT_ID,
    redirect_uri:env.APP_ORIGIN+'/callback/'+provider,state,
    ...(slack?{team:spaces(env).team,user_scope:slackScopes+({full:',mpim:read,mpim:history',list:',mpim:read',off:''}[groupMode(env)])}:{})});
  return a.href;
}
const slackFixes=new Map([
  ['invalid_client_id','SLACK_CLIENT_ID değerini kontrol et.'],
  ['bad_client_secret','SLACK_CLIENT_SECRET değerini App Credentials ile karşılaştır.'],
  ['invalid_client_secret','SLACK_CLIENT_SECRET değerini kontrol et.'],
  ['bad_redirect_uri','Slack Redirect URLs ile APP_ORIGIN ve /callback/slack yolunu karşılaştır.'],
  ['invalid_code','Kod geçersiz veya süresi dolmuş. Slack’i tekrar bağla.'],
  ['code_already_used','Kod zaten kullanılmış. Slack’i tekrar bağla.'],
  ['oauth_authorization_url_mismatch','Slack uygulamasının OAuth sürümünü kontrol et.'],
  ['missing_scope','Slack kullanıcı izinlerini kontrol et.']
]);
export async function exchange(env,s,provider,q){
  check(s.provider===provider&&s.state&&s.state===q.get('state')&&s.until>now(),'Giriş doğrulanamadı. Tek sekmeden yeniden bağlan.');
  check(q.get('code')&&!q.get('error'),'İzin verilmedi. Yeniden bağlanabilirsin.');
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
    if(!j.ok)throw new Stop('Slack OAuth [S1] • '+(slackFixes.has(j.error)?j.error+' — '+slackFixes.get(j.error):'Slack giriş kodunu kabul etmedi.'));
    check(j.team?.id===team,'Slack [S2] • Şirket çalışma alanıyla giriş yap.');
    check(uid&&token,'Slack [S3] • Kullanıcı erişimi alınamadı. User Token Scopes ayarlarını kontrol et.');
    const profile=(await stCall(token,'users.info',{user:uid})).user;
    const email=mail(profile?.profile?.email);
    check(profile?.id===uid&&!profile.is_bot&&!profile.is_app_user&&!profile.is_stranger&&!profile.deleted,'Slack [S4] • Kullanıcı hesabı doğrulanamadı.');
    check(email,'Slack [S5] • E-posta okunamadı. users:read.email iznini kontrol et.');
    check(allowed(env,email),'Slack [S6] • @'+companyDomain(env)+' uzantılı şirket hesabınla giriş yap.');
    const scopes=new Set(String(j.authed_user?.scope||j.scope||'').split(/[, ]+/));
    const groupRead=scopes.has('mpim:read');
    let rotation;
    if(j.authed_user.refresh_token||j.authed_user.expires_in!=null){
      check(vaultReady(env),'Slack erişim yenilemesi için MIGRATION_KEY gerekli.');
      rotation=readRotation(j.authed_user,token);
    }
    // The intermediate cookie is only for completing the OAuth handshake.
    return {inventory:!!s.inventory,uid,email,st:token,rotation,team,canFiles:scopes.has('files:read'),groups:groupRead&&scopes.has('mpim:history'),groupRead,exp:now()+600};
  }
  check(s.st&&s.team===team&&allowed(env,s.email),'Önce izinli Slack hesabını bağla.');
  check(j.access_token,'ClickUp OAuth [C1] • Erişim alınamadı. ClickUp uygulama ayarlarını kontrol et.');
  const ct=j.access_token;
  const [user,teams]=await Promise.all([cuCall(ct,'v2/user','hesap'),cuCall(ct,'v2/team','çalışma alanı')]);
  check(user.user?.id&&mail(user.user.email)===s.email,'Slack ve ClickUp e-posta adresleri aynı olmalı.');
  const target=teams.teams?.find(t=>String(t.id)===workspace);
  check(target,'ClickUp çalışma alanı uyuşmuyor. Şirket alanını seç ve kimliğini kontrol et.');
  return {st:s.st,canFiles:s.canFiles,groups:s.groups,groupRead:s.groupRead,ct,uid:s.uid,click:String(user.user.id),team,workspace,email:s.email,name:target.name,
    exp:now()+sessionSeconds,session:rand()};
}
export async function recordLogin(db,s){
  await db.prepare('INSERT OR REPLACE INTO mc_login VALUES(?,?,?,?)').bind(scopeOf(s),s.uid,s.login,s.exp).run();
}

// Only used when Slack returns rotating credentials. A session and every permission from the same
// authorization share one refresh-token chain.
function readRotation(a,token){
  const seconds=Number(a?.expires_in);
  check(typeof token==='string'&&token&&typeof a?.refresh_token==='string'&&a.refresh_token&&
    Number.isSafeInteger(seconds)&&seconds>0&&(!a.token_type||a.token_type==='user'),'Slack erişim süresi veya yenileme bilgisi alınamadı. Yeniden bağlan.');
  return {token,refresh:a.refresh_token,expires:now()+seconds};
}
const rotationContext=(env,s,ver)=>JSON.stringify(['slack-user-rotation-v1',env.APP_ORIGIN,scopeOf(s),s.uid,s.rot,ver]);
export async function storeRotation(env,s,rotation){
  check(vaultReady(env),'Slack yenileme anahtarı kullanılamıyor.');
  s.rot=s.login;
  const secret=await lockValue(env.MIGRATION_KEY,rotationContext(env,s,1),rotation);
  await env.DB.prepare('INSERT INTO mc_slack_tokens(ref,space,actor,secret) VALUES(?,?,?,?)').bind(s.rot,scopeOf(s),s.uid,secret).run();
  // No refresh token is kept in the completed browser session or copied into a permission.
  s.st=null;
}
export async function hydrateSlack(env,s,job=null){
  const db=env.DB,space=scopeOf(s);
  const active=()=>job
    ?db.prepare('SELECT 1 AS ok FROM mc_slack_links r JOIN mc_jobs j ON j.id=r.job WHERE r.ref=? AND j.id=? AND j.actor=? AND j.space=? AND j.secret IS NOT NULL AND j.expiry>?').bind(s.rot,job,s.uid,space,now()).first()
    :db.prepare('SELECT 1 AS ok FROM mc_login WHERE login=? AND actor=? AND space=? AND expires>?').bind(s.rot,s.uid,space,now()).first();
  const retry=()=>{throw Object.assign(new Stop('Slack erişimi yenileniyor. Birkaç saniye sonra tekrar dene.'),{wait:3})};
  let lock='';
  try{
    check(await active(),'Süre doldu veya izin kaldırıldı.');
    const row=await db.prepare('SELECT secret,ver FROM mc_slack_tokens WHERE ref=? AND space=? AND actor=?').bind(s.rot,space,s.uid).first();
    check(row,'Slack oturumu kapandı.');
    const current=await openValue(env.MIGRATION_KEY,rotationContext(env,s,row.ver),row.secret);
    if(current.expires>now()+120){s.st=current.token;return}
    // Compare-and-swap excludes other Workers using this single-use refresh token.
    const lease=rand();
    const claim=await db.prepare('UPDATE mc_slack_tokens SET lease=?,until=? WHERE ref=? AND ver=? AND until<=?')
      .bind(lease,now()+60,s.rot,row.ver,now()).run();
    if(claim.meta.changes!==1)retry();
    lock=lease;
    check(await active(),'İzin kapalı.');
    const data=await requestJSON('https://slack.com/api/oauth.v2.access',{
      method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded',Accept:'application/json'},
      body:new URLSearchParams({client_id:env.SLACK_CLIENT_ID,client_secret:env.SLACK_CLIENT_SECRET,grant_type:'refresh_token',refresh_token:current.refresh}).toString()
    },'Slack erişim yenileme');
    const a=data.authed_user?.access_token?data.authed_user:data;
    check(data.ok===true&&(!a.id||a.id===s.uid)&&(!data.team?.id||data.team.id===s.team),'Slack yenileme doğrulanamadı.');
    const next=readRotation(a,a.access_token);
    const secret=await lockValue(env.MIGRATION_KEY,rotationContext(env,s,row.ver+1),next);
    const put=await db.prepare('UPDATE mc_slack_tokens SET secret=?,ver=ver+1,lease=NULL,until=0 WHERE ref=? AND ver=? AND lease=?')
      .bind(secret,s.rot,row.ver,lease).run();
    check(put.meta.changes===1&&await active(),'İzin değişti.');
    lock='';s.st=next.token;
  }catch(e){
    if(e.wait||e.transient)throw e;
    throw Object.assign(new Stop('Slack erişimi yenilenemedi. Hesabı yeniden bağla ve gerekiyorsa kanal iznini yeniden ver.'),{rotation:true,rejected:true});
  }finally{
    if(lock)await db.prepare('UPDATE mc_slack_tokens SET lease=NULL,until=0 WHERE ref=? AND lease=?').bind(s.rot,lock).run().catch(()=>{});
  }
}
