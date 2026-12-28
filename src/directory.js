// Who is who in both products. Accounts are matched by company e-mail address only.
import {check,mail,now,slackUID,cleanName,scopeOf,T} from './core.js';
import {slackPages,cuCall} from './http.js';
import {colleague,slackMail} from './config.js';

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
export async function directory(env,s,fresh=false){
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
export function whyArchive(dir,uid,members){
  const p=dir.people.get(uid);
  if(!p)return 'unknown';
  if(p.bot)return 'bot';
  if(!p.active)return 'left';
  if(p.outside)return 'outside';
  if(!p.click)return 'noclick';
  return members&&!members.has(uid)?'notmember':'';
}
