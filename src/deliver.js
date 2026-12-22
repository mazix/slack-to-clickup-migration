// Delivers one Slack message exactly once. The receipt in "sent" is claimed before the request and
// settled after it, so a lost answer is looked up in ClickUp instead of being sent again blindly.
import {Stop,check,hash,now,clickID,T} from './core.js';
import {cuCall,rowsOf,nextCursor} from './http.js';
import {item,heading,pieces,plainEnough,escaped,same,flat,wordsOf} from './content.js';
import {uploadFile,embed,hasFiles} from './files.js';

const settleAfter=30;   // seconds before an unanswered request is looked up
const resendAfter=75;   // seconds before a message that is certainly absent may be sent again
export const receiptKey=(owner,ts)=>hash(JSON.stringify([owner,ts]));
export const messageAuthor=msg=>msg.user_id??msg.creator_id??msg.user?.id??msg.creator?.id??msg.author?.id??msg.author_id;
const chat=job=>'v3/workspaces/'+job.workspace+'/chat/';
const requests={send:T('mesaj gönderimi','message delivery'),reply:T('yanıt gönderimi','reply delivery'),look:T('gönderim kontrolü','delivery check'),open:T('gönderim doğrulaması','delivery verification')};

// What is still missing, judging by the receipt. Older releases used several closing states.
export function outstanding(state,files,miss=''){
  if(!state)return {text:true,files};
  if(state==='done')return {files};
  if(state==='done:image'||state==='done:manual')return {files:files.filter(f=>!f.legacy)};
  if(state==='done:files'||state==='done:manualfiles')return {files:miss?files.filter(f=>miss.split(',').includes(f.id)):[]};
  return {open:true,files};
}
export const finished=state=>/^done:(files|manualfiles)$/.test(state||'');

const receipt='s.state,p.msg,p.at,p.prior,p.miss FROM';
const load=async(db,k)=>await db.prepare('SELECT '+receipt+' (SELECT ? AS k) q LEFT JOIN sent s ON s.k=q.k LEFT JOIN mc_posts p ON p.k=q.k').bind(k).first()||{};
// Receipts of many messages with one query. Only a hint: the claim checks the state again.
export async function loadMany(db,keys){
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
export async function deliver(job,m,pickWriter,hint){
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
export async function decide(db,owner,ts,how){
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
