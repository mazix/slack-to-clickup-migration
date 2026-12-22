// Direct messages: background transfer of whole conversations, and a preview for hand-picked messages.
// Message text is only ever shown to the person who can already read it in Slack.
import {Stop,check,hash,now,stamp,scopeOf} from './core.js';
import {stCall} from './http.js';
import {groupAccess} from './config.js';
import {item,actorOf,lostText} from './content.js';
import {directory,whyArchive} from './directory.js';
import {verifiedEntry,placePrivate,openPrivate} from './sources.js';
import {activeDMs,addGrant,dmWriter,dmSource,checkConsent} from './grants.js';
import {ensureMove,wakeDMs} from './moves.js';
import {deliver,decide,receiptKey,outstanding} from './deliver.js';
import {audit} from './store.js';

async function chosen(env,s,source){
  const entry=await verifiedEntry(s,source);
  check(entry.id&&entry.people&&!entry.channel,'Bir sohbet seç.');
  if(entry.group){const access=groupAccess(s,env);check(access.history,access.note)}
  return entry;
}
export async function moveDMs(env,s,input){
  checkConsent(input);
  check(Array.isArray(input.sources)&&input.sources.length>0&&input.sources.length<=60,'En az bir sohbet seç.');
  check(s.canFiles,'Dosyalar için Slack’te files:read izni gerekli.');
  const entries=[];
  for(const source of input.sources)entries.push(await chosen(env,s,source));
  // The person's own Slack and ClickUp access is kept encrypted for this work, at most seven days.
  await addGrant(env,s,{source:dmSource,label:'DM aktarımı',priv:1});
  await wakeDMs(env.DB,scopeOf(s),s.uid);
  for(const e of entries){
    const kind=e.self?'self':e.group?'group':'dm';
    const mv=await ensureMove(env.DB,{space:scopeOf(s),kind,source:e.id,actor:s.uid,label:e.label,priv:1},'send');
    await env.DB.prepare("UPDATE mc_moves SET label=?,goal='send',run=1,next=0,code='',fails=0,flag='Sırada',opts=?,started=COALESCE(started,?),started_by=?,stage=CASE WHEN stage='done' THEN 'scan' ELSE stage END WHERE id=? AND until<=?")
      .bind(e.label,JSON.stringify({archive:input.archive===true}),now(),s.uid,mv.id,now()).run();
  }
  await audit(env.DB,scopeOf(s),s.uid,entries.length+' özel sohbet için aktarım başlatıldı'+(input.archive===true?' · izin vermeyenler arşiv olarak':''));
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
export async function preview(env,s,input){
  const db=env.DB,entry=await chosen(env,s,input.source),dir=await directory(env,s),place=await placed(env,s,entry,dir);
  const n=input.remaining,thread=input.parent;
  check(n==='all'||Number.isSafeInteger(n)&&n>0,'Pozitif bir tam sayı gir.');
  check(!input.before||stamp(input.before),'Tarih sınırı geçersiz.');
  check(!thread||stamp(thread),'Geçersiz yanıt dizisi.');
  check(!input.cursor||typeof input.cursor==='string'&&input.cursor.length<1024,'Geçersiz sayfa.');
  const limit=n==='all'?50:Math.min(50,n);
  const h=await stCall(s.st,thread?'conversations.replies':'conversations.history',{channel:entry.id,limit:thread?50:limit,...(thread?{ts:thread}:{}),
    ...(input.cursor?{cursor:input.cursor}:{}),...(!thread&&input.before?{latest:input.before,inclusive:'false'}:{})});
  check(Array.isArray(h.messages),'Geçmiş okunamadı.');
  const messages=thread?h.messages.filter(m=>m.ts!==thread&&m.thread_ts===thread):h.messages.slice(0,limit);
  const source={people:dir.names,bots:dir.bots,self:entry.self};
  const list=messages.map(m=>({m,row:item(m,source)})).sort((a,b)=>b.row.ts.localeCompare(a.row.ts));
  const keys=await Promise.all(list.map(x=>receiptKey(place.owner,x.row.ts))),known=await receipts(db,keys);
  const granted=await activeDMs(db,scopeOf(s),Object.keys(entry.people));
  const rows=await Promise.all(list.map(async({m,row},i)=>{
    const was=known.get(keys[i]),left=outstanding(was?.state,row.files,was?.miss),uid=actorOf(m),why=uid===s.uid?'':whyArchive(dir,uid);
    const done=was&&!left.open&&!left.files.length,open=!!left.open;
    const waiting=!entry.self&&uid!==s.uid&&!why&&!granted.has(uid);
    const skip=row.skip||(done?'Önceden aktarılmış':open?'Gönderim sonucu belirsiz':waiting?'Yazar izni bekleniyor · '+row.author:'');
    return {ts:row.ts,parent:row.parent,date:row.date,author:row.author,thread:row.thread,skip,done:!!done,open,archive:!!why,
      text:skip?'':row.body,files:skip?[]:left.files.map(f=>({name:f.name,size:f.size,inline:f.inline})),onlyFiles:!!was&&!done&&!open,
      lost:row.lost.map(x=>x.name+' · '+lostText[x.why]),rev:skip?'':await revision(s,place,row)};
  }));
  const more=!!(h.has_more||h.response_metadata?.next_cursor||messages.length===limit);
  const next=!thread&&rows.length&&more&&(n==='all'||n>rows.length)?rows.at(-1).ts:null;
  check(!next||!input.before||next<input.before,'Sayfalama ilerlemedi. Yeniden önizle.');
  const cursor=thread?h.response_metadata?.next_cursor||'':'';
  check(!cursor||cursor!==input.cursor,'Yanıt sayfası ilerlemedi.');
  return {rows,next,cursor,recipients:place.recipients,vault:place.mode==='vault',
    threads:thread?[]:messages.filter(m=>m.reply_count>0&&(!m.thread_ts||m.thread_ts===m.ts)).map(m=>m.ts)};
}
export async function sendPicked(env,s,input){
  check(stamp(input.ts)&&(!input.parent||stamp(input.parent)),'Geçersiz mesaj.');
  const db=env.DB,entry=await chosen(env,s,input.source),dir=await directory(env,s),place=await placed(env,s,entry,dir);
  check(entry.self||input.share===true,'Ortak sohbet onayı gerekli.');
  const h=await stCall(s.st,input.parent?'conversations.replies':'conversations.history',{channel:entry.id,...(input.parent?{ts:input.parent,oldest:input.ts}:{oldest:input.ts}),latest:input.ts,inclusive:'true',limit:3});
  const m=h.messages?.find(x=>x.ts===input.ts&&(!input.parent||x.thread_ts===input.parent));
  check(m,'Kaynak mesaj bulunamadı. Tekrar önizle.');
  const source={people:dir.names,bots:dir.bots,self:entry.self,origin:place.mode==='vault'&&entry.group||entry.group&&place.ids.length===2?'grup: '+entry.label:''};
  check(input.rev===await revision(s,place,item(m,source)),'Mesaj önizlemeden sonra değişti. Tekrar önizle.');
  const target=await openPrivate(db,s,place,entry);
  const job={db,reader:s.st,workspace:s.workspace,target:target.id,owner:place.owner,source,
    parentID:async ts=>(await db.prepare('SELECT msg FROM mc_posts WHERE k=?').bind(await receiptKey(place.owner,ts)).first())?.msg||''};
  const r=await deliver(job,m,async()=>{
    const uid=actorOf(m);
    if(uid===s.uid)return {uid,ct:s.ct,click:s.click};
    if(whyArchive(dir,uid))return {uid:s.uid,ct:s.ct,click:s.click,archive:true};
    const w=await dmWriter(env,scopeOf(s),dir.people.get(uid));
    if(!w)throw new Stop('Yazar izni yok veya süresi dolmuş · '+(entry.people[uid]||uid)+'.');
    return w;
  });
  return {state:r.state,old:!!r.old,status:r.state==='ok'?(r.old?'Önceden aktarılmış':r.note?'Gönderildi. ClickUp’ta bir göz at.':'Gönderildi ve doğrulandı')
    :r.state==='skip'?'Atlandı':r.note==='unsure'?'Sonuç belirsiz. ClickUp’a bak ve aşağıdan seç.':'Eksik aktarıldı · '+(r.note.split('|')[1]||''),open:r.note==='unsure'};
}
export async function settlePicked(env,s,input){
  check(stamp(input.ts)&&['seen','resend'].includes(input.how),'Geçersiz seçim.');
  const entry=await chosen(env,s,input.source),place=await placed(env,s,entry,await directory(env,s));
  await decide(env.DB,place.owner,input.ts,input.how);
  return {ok:true};
}
