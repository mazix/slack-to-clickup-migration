// Slack conversations a person may pick, and the ClickUp conversation each of them goes to.
// Isolation rule: nobody can end up in the ClickUp conversation who was not in the Slack one.
import {Stop,check,enc,hash,slackUID,clickID,cleanName,byLabel,scopeOf,T} from './core.js';
import {stCall,cuCall,slackPages,clickPages,rowsOf,nextCursor} from './http.js';
import {groupAccess} from './config.js';
import {wordsOf} from './content.js';
import {directory,whyArchive} from './directory.js';
import {activeDMs} from './grants.js';

// --- Signed choices: a browser can only send back what Slack listed for this very session ---
const signKey=s=>crypto.subtle.importKey('raw',enc.encode(s.session),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
const proofData=(s,entry)=>enc.encode(JSON.stringify(['entry-3',s.team,s.uid,s.click,s.workspace,entry]));
export async function signEntries(s,entries){
  const key=await signKey(s);
  return Promise.all(entries.map(async entry=>{
    const sig=await crypto.subtle.sign('HMAC',key,proofData(s,entry));
    return {entry,proof:[...new Uint8Array(sig)].map(v=>v.toString(16).padStart(2,'0')).join('')};
  }));
}
export async function verifiedEntry(s,source){
  const {entry,proof}=source||{};
  check(entry&&typeof proof==='string'&&/^[a-f0-9]{64}$/.test(proof)&&
    await crypto.subtle.verify('HMAC',await signKey(s),Uint8Array.from(proof.match(/../g),v=>parseInt(v,16)),proofData(s,entry)),
    T('Seçim doğrulanamadı. Sayfayı yenile.','The choice could not be verified. Reload the page.'));
  return entry;
}

// --- Channels -------------------------------------------------------------
export const chatRoot=s=>'v3/workspaces/'+s.workspace+'/chat/channels';
export const sameName=(a,b)=>normalize(a)===normalize(b);
const normalize=n=>String(n||'').normalize('NFC').trim().replace(/^#/,'').toLowerCase();
// Names people take for the same channel although they are spelled differently, such as "Satış Ekibi" and "#satis-ekibi".
export const plainName=n=>normalize(n).replaceAll('ı','i').normalize('NFD').replace(/[^\p{L}\p{N}]/gu,'');
export const isChannel=c=>!!c&&c.type==='CHANNEL'&&clickID(c.id)&&['PUBLIC','PRIVATE'].includes(c.visibility)&&!c.archived&&!c.is_archived;
export const memberID=m=>String(m?.user_id??m?.user?.id??m?.id??m);
// Every channel this person can see in ClickUp.
export const chatChannels=s=>clickPages(s.ct,chatRoot(s),'channels','&channel_types=CHANNEL');
export async function listChannels(s){
  const list=await slackPages(s.st,'conversations.list',{types:'public_channel,private_channel',exclude_archived:'false'},'channels');
  const entries=list.filter(c=>/^[CG][A-Z0-9]+$/.test(c.id)&&c.name&&!c.is_mpim&&!c.is_im&&typeof c.is_private==='boolean'&&(!c.is_private||c.is_member))
    .map(c=>({id:c.id,label:'#'+cleanName(c.name),channel:true,private:c.is_private,archived:!!c.is_archived,shared:!!(c.is_ext_shared||c.is_pending_ext_shared)}));
  return entries.sort(byLabel);
}
// Current Slack state of a channel, read with the given person's access.
export async function slackChannel(token,id){
  const c=(await stCall(token,'conversations.info',{channel:id})).channel;
  if(c?.id!==id||c.is_im||c.is_mpim||typeof c.is_private!=='boolean'||c.is_private&&c.is_member!==true)
    throw Object.assign(new Stop(T('Slack kanalına erişim yok.','No access to the Slack channel.')),{rejected:true,code:'not_in_channel'});
  return {name:cleanName(c.name),priv:c.is_private,archived:!!c.is_archived};
}
export async function privateIndex(s){
  const channels=await slackPages(s.st,'users.conversations',{user:s.uid,types:'private_channel',exclude_archived:'false'},'channels');
  const map=new Map();
  for(const c of channels)if(/^[CG][A-Z0-9]+$/.test(c.id)&&c.name&&c.is_private===true&&c.is_member!==false&&!c.is_im&&!c.is_mpim)
    map.set(c.id,{id:c.id,label:'#'+cleanName(c.name),archived:!!c.is_archived});
  return [...map.values()];
}

// --- Direct and group messages --------------------------------------------
const groupBatch=10;
export async function groupMembers(token,id,uid){
  const ids=await slackPages(token,'conversations.members',{channel:id},'members');
  // A partial roster must never authorise a preview or a transfer.
  check(ids.every(slackUID)&&new Set(ids).size===ids.length,T('Grup üyeleri doğrulanamadı. Listeyi yenile.','The group members could not be verified. Reload the list.'));
  return ids.length>=2&&ids.includes(uid)?ids.sort():null;
}
export async function listDMs(env,s,batch){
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
export function placePrivate(s,entry,dir){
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
export const ownerOf=(mv,s)=>mv.roster?JSON.parse(mv.roster):{center:2,team:s.team,dm:mv.source,workspace:s.workspace};
const routeKey=owner=>hash(JSON.stringify(['route',owner]));
export async function pinnedTargets(db,owners){
  const keys=await Promise.all(owners.map(routeKey));
  const known=new Map((await db.prepare('SELECT k,state FROM sent WHERE k IN (SELECT value FROM json_each(?))').bind(JSON.stringify(keys)).all()).results.map(r=>[r.k,r.state]));
  return keys.map(k=>known.get(k)?.match(/^channel:([A-Za-z0-9_-]+)$/)?.[1]||'');
}
export const pinnedTarget=async(db,owner)=>(await pinnedTargets(db,[owner]))[0];
export const pinTarget=async(db,owner,id)=>db.prepare('INSERT OR REPLACE INTO sent(k,state) VALUES(?,?)').bind(await routeKey(owner),'channel:'+id).run();

// Opens the private ClickUp conversation with exactly these participants, or a channel only this person can see.
// A conversation that already received messages stays the place for the rest, also after someone left.
export async function openPrivate(db,s,place,entry,lang){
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
