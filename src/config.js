// Installation settings, branding and roles.
import {check,mail,cleanName,htmlSafe,T} from './core.js';

// Appearance is independent of the list of identities allowed into the workspace.
export const defaults={"name": "Migration Center", "domain": "", "team": "", "workspace": "", "admins": "", "logo": "", "color": "#5941ce", "language": "tr"};
export const version='3.5.0';
export const companyDomain=env=>mail(env.ALLOWED_EMAIL_DOMAIN??defaults.domain);
const matchesDomain=(email,domain)=>/^[^@\s]+@[^@\s]+$/.test(mail(email))&&mail(email).split('@')[1]===domain;
export const allowed=(env,email)=>matchesDomain(email,companyDomain(env));
export const colleague=(email,s)=>matchesDomain(email,mail(s.email).split('@')[1]);
// Somebody who joined Slack with a private address goes by the company address that EMAIL_ALIASES gives for it:
// "name@mail.example.com=name@example.org, …". It only says which ClickUp account is theirs. Signing in still takes both accounts.
export function slackMail(env,email){
  const own=mail(email);
  for(const pair of String(env.EMAIL_ALIASES||'').split(/[,;\n]+/)){
    const [from,to]=pair.split('=').map(mail);
    if(from&&to&&from===own)return to;
  }
  return own;
}
export const spaces=env=>({team:env.SLACK_TEAM_ID??defaults.team,workspace:env.CLICKUP_WORKSPACE_ID??defaults.workspace});
// The line above every moved message is read by the whole company, so it has one language. The interface follows each reader.
export const messageLanguage=env=>String(env.MESSAGE_LANGUAGE||defaults.language).trim().toLowerCase()==='en'?'en':'tr';
export const vaultReady=env=>env.MIGRATION_KEY?.length>=32&&env.MIGRATION_KEY!==env.SESSION_SECRET;

const admins=env=>[...new Set((env.MIGRATION_ADMINS??defaults.admins).split(',').map(mail).filter(Boolean))];
export const admin=(s,env)=>!!s.email&&admins(env).includes(s.email);
// Views that cut across people (event log, directory, undelivered messages) belong to one person.
// Several administrators without MIGRATION_OWNER means nobody sees them.
export function ownerEmail(env){
  const list=admins(env),chosen=mail(env.MIGRATION_OWNER);
  if(chosen)return list.includes(chosen)?chosen:'';
  return list.length===1?list[0]:'';
}
export const owner=(s,env)=>!!s.email&&ownerEmail(env)===s.email;

export function cfg(env){
  check(['SLACK_CLIENT_ID','SLACK_CLIENT_SECRET','CLICKUP_CLIENT_ID','CLICKUP_CLIENT_SECRET','APP_ORIGIN'].every(k=>env[k]?.trim())
    &&env.SESSION_SECRET?.length>=32&&env.DB?.prepare,T('Worker ayarları eksik. Değişkenleri ve DB bağlantısını kontrol et.','The Worker settings are incomplete. Check the variables and the DB binding.'));
  check(/^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(companyDomain(env)),T('ALLOWED_EMAIL_DOMAIN için tek bir şirket alan adı gerekli.','ALLOWED_EMAIL_DOMAIN needs exactly one company domain.'));
  check(/^T[A-Z0-9]+$/.test(spaces(env).team)&&/^\d+$/.test(spaces(env).workspace),T('Çalışma alanı kimliği hatalı.','The workspace ID is not valid.'));
}
export function branding(env){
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
export function labelOn(color){
  const l=color.slice(1).match(/../g).map(v=>Number.parseInt(v,16)/255).map(v=>v<0.04045?v/12.92:((v+.055)/1.055)**2.4);
  return l[0]*.2126+l[1]*.7152+l[2]*.0722>.179?'#11142b':'#fff';
}
// New installs list group metadata. Only explicit full mode requests group history.
export function groupMode(env){
  const flag=String(env.ENABLE_GROUP_DMS??'').trim().toLowerCase();
  return flag==='true'?'full':flag===''||flag==='list'?'list':'off';
}
export function groupAccess(s,env){
  if(groupMode(env)==='off')return {read:false,history:false,note:T('Grup DM’leri Worker ayarında kapalı. Taşımak için ENABLE_GROUP_DMS=true kullan.','Group DMs are turned off in the Worker settings. Set ENABLE_GROUP_DMS=true to move them.')};
  if(!s.groupRead&&!s.groups)return {read:false,history:false,note:T('Grup DM’leri için Slack’te mpim:read iznini ekle. Çıkış yapıp hesaplarını yeniden bağla.','Group DMs need the mpim:read scope in Slack. Then sign out and connect your accounts again.')};
  if(groupMode(env)==='list')return {read:true,history:false,note:T('Grup DM’leri yalnızca listelenir. Taşımak için ENABLE_GROUP_DMS=true ve mpim:history izniyle yeniden bağlan.','Group DMs are only listed. To move them, set ENABLE_GROUP_DMS=true and connect again with the mpim:history scope.')};
  if(!s.groups)return {read:true,history:false,note:T('Grup DM’lerini taşımak için Slack’te mpim:history iznini ekleyip yeniden bağlan.','To move group DMs, add the mpim:history scope in Slack and connect again.')};
  return {read:true,history:true,note:''};
}
