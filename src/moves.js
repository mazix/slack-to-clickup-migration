// The engine. One row in mc_moves is one Slack conversation on its way to ClickUp. Work happens in
// short slices, driven by the cron trigger and, while a panel is open, by the browser as well.
import {Stop,check,now,rand,mail,sleep,stamp,clock,cleanName,clickID,recordID,scopeOf} from './core.js';
import {stCall,cuCall,clickPages,quotaWait,deadLogin,platformLimit,meter} from './http.js';
import {colleague,owner,ownerEmail} from './config.js';
import {hydrateSlack} from './session.js';
import {metered,record,audit} from './store.js';
import {item,kindOf,actorOf,appName,personName} from './content.js';
import {directory,whyArchive} from './directory.js';
import {openGrant,dmWriter,dmSource} from './grants.js';
import {chatRoot,isChannel,memberID,sameName,slackChannel,groupMembers,placePrivate,openPrivate,pinnedTarget,pinTarget} from './sources.js';
import {deliver,loadMany,receiptKey,finished} from './deliver.js';

// "hold" stops a run with a reason the panel understands. It is checked again by itself after "again"
// seconds, so most of them clear without anyone pressing a button. "stop" waits for a person.
const hold=(code,text,extra={})=>{throw Object.assign(new Stop(text),{hold:code,...extra})};
const names=(list,max=3)=>list.slice(0,max).join(', ')+(list.length>max?' ve '+(list.length-max)+' kişi':'');
const isDM=mv=>mv.kind!=='channel';
const breakerLimit=8;

export async function ensureMove(db,{space,kind,source,actor='',label,priv},goal='scan'){
  const t=now();
  await db.prepare('INSERT OR IGNORE INTO mc_moves(id,space,kind,source,actor,label,priv,goal,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?)').bind(rand(),space,kind,source,actor,label,priv,goal,t,t).run();
  return db.prepare('SELECT * FROM mc_moves WHERE space=? AND kind=? AND source=? AND actor=?').bind(space,kind,source,actor).first();
}
// A new permission may unblock waiting work. It is looked at right away, so the regular checks can be
// rare: hundreds of waiting conversations must not use up the quota of the ones that move.
export const wake=(db,space,source)=>db.prepare("UPDATE mc_moves SET next=0 WHERE space=? AND source=? AND kind='channel' AND run=1 AND code IN ('perm','reader','archive')").bind(space,source).run();
export const wakeDMs=(db,space,actor)=>db.batch([
  db.prepare("UPDATE mc_moves SET next=0 WHERE space=? AND kind!='channel' AND run=1 AND code='perm' AND id IN (SELECT move FROM mc_authors WHERE actor=? AND pending>0)").bind(space,actor),
  db.prepare("UPDATE mc_moves SET next=0 WHERE space=? AND kind!='channel' AND run=1 AND code='reader' AND actor=?").bind(space,actor)
]);
// Someone without a ClickUp account at the time of the scan has one now, so their permission is asked for.
// Private channels wait for the next run, which also knows who is still a member.
export const arrived=(db,s)=>db.prepare("UPDATE mc_authors SET why='' WHERE actor=? AND why='noclick' AND move IN (SELECT id FROM mc_moves WHERE space=? AND kind='channel' AND priv=0)").bind(s.uid,scopeOf(s)).run();
const seldom=1800;

// --- Slices ---------------------------------------------------------------
const more=run=>Date.now()<run.end&&run.db.used<850&&meter.http-run.http<8000;
const say=(run,level,code,text)=>run.events.push({level,code,text,move:run.mv.id});
const label=mv=>isDM(mv)?'DM':mv.label;   // private conversations stay unnamed in the owner's log

export async function runMove(env,id,ms){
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
    if(mv.stage==='send'){
      if(mv.goal==='send')await send(run);
      else{mv.run=0;mv.code='ready';mv.flag='Tarama bitti. Başlatılabilir.'}
    }
    mv.fails=0;
  }catch(e){settleError(run,e)}
  await close(run);
  return true;
}
function settleError(run,e){
  const {mv}=run,t=now();
  const later=seconds=>{mv.next=t+Math.min(3600,Math.max(1,Math.ceil(seconds)))};
  if(e.hold){mv.code=e.hold;mv.flag=e.message;if(e.stop)mv.run=0;else later(e.again||300)}
  else if(e.identity){mv.code='identity';mv.flag=e.message;mv.run=0}
  else if(e.lost){later(1);return}
  else if(e.wait){mv.code='quota';later(e.wait);mv.flag='API kotası doldu. '+clock(mv.next)+' sularında devam edecek.'}
  else if(e.again){mv.code='retry';mv.flag=e.message;later(e.again)}
  // Slack closed this login in the middle of a slice. The next slice picks another reader or explains.
  else if(deadLogin.has(e.code)){mv.code='retry';mv.flag='Slack erişimi yeniden kontrol ediliyor.';later(5)}
  else if(platformLimit(e)){later(5);return}
  else{
    const known=e instanceof Stop;
    mv.fails++;mv.code=e.rejected?'error':'retry';
    later(e.rejected?600:[15,30,60,120,300,600][Math.min(5,mv.fails-1)]);
    mv.flag=(known?e.message:'Beklenmeyen hata.')+' '+clock(mv.next)+' sularında yeniden denenecek.';
    say(run,known&&!e.rejected?'warn':'error',mv.code,label(mv)+' · '+(known?e.message:'Beklenmeyen hata')+(e.detail||!known?' · '+(e.detail||String(e?.message)).slice(0,200):''));
    return;
  }
  // The same obstacle is written down once, not at every check.
  if(mv.code!==run.before&&!['quota','retry'].includes(mv.code))say(run,['perm','reader'].includes(mv.code)?'info':'warn',mv.code,label(mv)+' · '+(isDM(mv)&&['perm','noclick'].includes(mv.code)?'Karşı taraf bekleniyor':mv.flag));
}
// Counters for the panel, kept on the row so that nobody has to scan the message list to draw a bar.
async function count(db,id){
  const rows=(await db.prepare("SELECT state,CASE WHEN instr(note,'|')>0 THEN substr(note,1,instr(note,'|')-1) ELSE note END code,COUNT(*) n FROM mc_items WHERE move=? GROUP BY 1,2").bind(id).all()).results;
  const sum={total:0,left:0,ok:0,skip:0,fix:0,look:0,why:{}};
  for(const r of rows){
    sum.total+=r.n;
    if(r.state==='new')sum.left+=r.n;
    else{sum[r.state]+=r.n;if(r.state==='ok'&&r.code)sum.look+=r.n;if(r.code)sum.why[r.state+':'+r.code]=(sum.why[r.state+':'+r.code]||0)+r.n}
  }
  return sum;
}
export async function tally(db,mv){
  const old=JSON.parse(mv.stats),sum={...await count(db,mv.id),rate:old.rate||0,streak:0};
  await db.prepare("UPDATE mc_moves SET stats=?,flag=CASE WHEN stage='done' THEN ? ELSE flag END WHERE id=?").bind(JSON.stringify(sum),doneText(sum),mv.id).run();
}
const doneText=sum=>sum.fix?'Bitti. '+sum.fix+' mesaj kontrol bekliyor.':'Bitti';
async function close(run){
  const {db,mv,stats}=run,t=now(),sum=await count(db,mv.id);
  const minutes=(Date.now()-run.began)/60000;
  sum.rate=run.sent?Math.round(((stats.rate||run.sent/Math.max(minutes,.05))*2+run.sent/Math.max(minutes,.05))/3):stats.rate||0;
  sum.streak=run.streak||0;
  if(mv.stage==='send'&&!sum.left&&!mv.code){mv.stage='done';mv.run=0;mv.finished=t}
  if(mv.stage==='done'){
    mv.code='';mv.flag=doneText(sum);
    say(run,'info','done',label(mv)+' · Bitti · '+sum.ok+' mesaj taşındı'+(sum.fix?' · '+sum.fix+' kontrol bekliyor':''));
  }
  const put=await db.prepare('UPDATE mc_moves SET label=?,priv=?,target=?,target_name=?,roster=?,stage=?,marker=?,run=?,code=?,flag=?,stats=?,fails=?,next=?,finished=?,updated=?,lease=NULL,until=0 WHERE id=? AND lease=?')
    .bind(mv.label,mv.priv,mv.target,mv.target_name,mv.roster,mv.stage,mv.marker,mv.run,mv.code,mv.flag,JSON.stringify(sum),mv.fails,mv.next,mv.finished,t,mv.id,run.lease).run();
  if(put.meta.changes===1&&mv.stage!=='scan')await countAuthors(run);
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
// Any valid permission for the channel can read it. If one stops working, the next one takes over.
async function openReader(run){
  const {env,db,mv}=run,private_=isDM(mv);
  const rows=(await db.prepare('SELECT * FROM mc_jobs WHERE space=? AND source=? AND secret IS NOT NULL AND expiry>?'+(private_?' AND actor=?':'')+' ORDER BY terms DESC,expiry DESC')
    .bind(mv.space,private_?dmSource:mv.source,now(),...(private_?[mv.actor]:[])).all()).results;
  const boss=ownerEmail(env),grants=[];
  for(const row of rows)try{grants.push({row,x:await openGrant(env,row)})}catch{}
  grants.sort((a,b)=>Number(b.x.email===boss)-Number(a.x.email===boss)||b.row.terms-a.row.terms||b.row.expiry-a.row.expiry);
  run.grants=grants;
  let trouble='';
  for(const g of grants){
    try{
      if(g.x.rot)await hydrateSlack(env,g.x,g.row.id);
      await sameClickUp(g.x);
      const dir=run.dir=await directory(env,g.x);
      if(!private_){
        const c=await slackChannel(g.x.st,mv.source);
        if(Number(c.priv)!==g.row.priv){trouble='Kanalın gizliliği değişti. Yeni izin gerekli.';continue}
        mv.label='#'+c.name;mv.priv=Number(c.priv);
        run.members=c.priv?new Set(await channelRoster(g.x.st,mv.source)):null;
        run.owner={center:2,team:g.x.team,dm:mv.source,workspace:g.x.workspace};
        run.source={people:dir.names,bots:dir.bots};
      }else{
        const entry=await privateEntry(g.x,mv,dir),place=placePrivate(g.x,entry,dir);
        // Receipts belong to the first roster. Someone leaving later must not start the history again.
        if(mv.roster&&!entry.self)place.owner=JSON.parse(mv.roster);else mv.roster=JSON.stringify(place.owner);
        run.entry=entry;run.place=place;run.owner=place.owner;
        run.source={people:dir.names,bots:dir.bots,self:entry.self,origin:place.mode==='vault'&&entry.group||entry.group&&place.ids.length===2?'grup: '+entry.label:''};
      }
      run.s={...g.x,grant:g.row.id};run.cutoff=g.row.terms>=2?'':g.row.cutoff;
      return;
    }catch(e){
      if(!(e instanceof Stop)||e.wait||e.hold||e.transient||e.again)throw e;
      trouble=e.message;
      say(run,'warn','login',label(mv)+' · Okuma izni kullanılamadı · '+(e.detail||e.code||e.message));
    }
  }
  hold('reader',private_?'DM aktarım iznin bitti veya kaldırıldı. Yeniden başlat.':grants.length?'Kanalı okuyabilen izin kalmadı. '+trouble:'Bu kanal için geçerli izin yok. Bir üye yeniden izin vermeli.',{again:seldom});
}
const identities=new Map();
async function sameClickUp(x){
  if(identities.get(x.ct)>now())return;
  const me=(await cuCall(x.ct,'v2/user','hesap doğrulama')).user;
  if(String(me?.id)!==x.click||mail(me?.email)!==x.email)throw Object.assign(new Stop('ClickUp hesabı izin verenle eşleşmiyor.'),{rejected:true});
  if(identities.size>400)identities.clear();
  identities.set(x.ct,now()+120);
}
async function channelRoster(token,id){
  const out=[];let cursor='';
  do{
    const j=await stCall(token,'conversations.members',{channel:id,limit:200,...(cursor?{cursor}:{})});
    check(Array.isArray(j.members),'Slack kanal üyeleri okunamadı.');
    out.push(...j.members);cursor=j.response_metadata?.next_cursor||'';
  }while(cursor);
  return out;
}
async function privateEntry(x,mv,dir){
  const c=(await stCall(x.st,'conversations.info',{channel:mv.source})).channel,name=u=>dir.names[u]||u;
  check(c?.id===mv.source&&(c.is_im||c.is_mpim),'Slack sohbetine erişilemedi.');
  if(c.is_im)return {id:c.id,self:c.user===x.uid,group:false,label:name(c.user),people:{[x.uid]:name(x.uid),[c.user]:name(c.user)}};
  if(!x.groups)hold('scope','Grup DM’leri için Slack’te mpim:history izni gerekli.',{again:seldom});
  const ids=await groupMembers(x.st,c.id,x.uid);
  check(ids,'Bu grubun üyesi değilsin.');
  return {id:c.id,self:false,group:true,label:ids.filter(u=>u!==x.uid).map(name).join(', '),people:Object.fromEntries(ids.map(u=>[u,name(u)]))};
}

// --- Scan: who wrote when. No text is stored. ------------------------------
async function scan(run){
  const {db,mv,s}=run;
  while(more(run)){
    let parent='';
    const p={channel:mv.source,limit:200,...(run.cutoff?{latest:run.cutoff}:{})};
    if(mv.stage==='threads'){
      const t=await db.prepare('SELECT ts,marker FROM mc_replies WHERE move=? AND open=1 ORDER BY ts LIMIT 1').bind(mv.id).first();
      if(!t){
        mv.stage='send';mv.marker='';
        const n=await db.prepare("SELECT COUNT(*) n,COALESCE(SUM(state='new'),0) rest FROM mc_items WHERE move=?").bind(mv.id).first();
        say(run,'info','scan',label(mv)+' · Tarama bitti · '+n.n+' kayıt, '+n.rest+' taşınacak');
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
    check(Array.isArray(h.messages),'Slack geçmişi okunamadı.');
    const next=h.response_metadata?.next_cursor||'';
    check(next||!h.has_more,'Slack geçmişi eksik döndü.');
    await enqueue(run,h.messages,parent,next);
    if(!parent){mv.marker=next;if(!next)mv.stage='threads'}
    mv.code='';mv.flag=mv.stage==='scan'?'Geçmiş taranıyor':'Yanıtlar taranıyor';
  }
}
async function enqueue(run,messages,parent,next){
  const {db,mv,dir,source,opts}=run,people=source.people,rows=[],threads=[],authors=new Map();
  const list=messages.filter(m=>stamp(m.ts)&&m.ts!==parent&&(!run.cutoff||m.ts<run.cutoff));
  const keys=await Promise.all(list.map(m=>receiptKey(run.owner,m.ts)));
  const known=new Map((await db.prepare('SELECT k,state FROM sent WHERE k IN (SELECT value FROM json_each(?))').bind(JSON.stringify(keys)).all()).results.map(r=>[r.k,r.state]));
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
      authors.set(actor,[actor,kind==='bot'?appName(m,people):p?.name||personName(m,people),p?.email||'',kind==='bot'?'bot':isDM(mv)?whyArchive(dir,actor):whyArchive(dir,actor,run.members)]);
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

// --- Writing side ---------------------------------------------------------
async function send(run){
  const {db,mv,s}=run;
  await assignWriters(run);
  if(isDM(mv)){const t=await openPrivate(db,s,run.place,run.entry);mv.target=t.id;mv.target_name=t.name}
  else await channelTarget(run);
  mv.code='';mv.flag='Aktarılıyor';
  const parents=new Map(),done=[];
  // Results are written together. If a slice dies first, the receipts already say what was delivered.
  const flush=async()=>{if(done.length)await db.batch(done.splice(0))};
  const job={db,reader:s.st,workspace:s.workspace,target:mv.target,owner:run.owner,source:run.source,names:!isDM(mv),born:mv.created,
    live:()=>({sql:'EXISTS(SELECT 1 FROM mc_moves WHERE id=? AND lease=? AND run=1)',args:[mv.id,run.lease]}),
    parentID:async ts=>{
      if(!parents.has(ts))parents.set(ts,(await db.prepare('SELECT msg FROM mc_posts WHERE k=?').bind(await receiptKey(run.owner,ts)).first())?.msg||'');
      return parents.get(ts);
    },
    notice:(kind,e)=>say(run,'warn','file',label(mv)+' · Dosya aktarılamadı · '+[e.status&&'HTTP '+e.status,e.detail].filter(Boolean).join(' · '))};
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
        if(run.streak>=breakerLimit){run.streak=0;hold('breaker','Art arda '+breakerLimit+' mesaj taşınamadı. Nedenlerine bakıp devam ettir.',{stop:true})}
      }
      await flush();
    }
  }finally{await flush().catch(()=>{})}
}
// Short quota pauses are waited out here, longer ones release the slice.
async function nap(run,seconds){
  if(run.end-Date.now()<(seconds+2)*1000||(run.naps=(run.naps||0)+1)>5)throw Object.assign(new Stop('Kota'),{wait:seconds});
  await sleep(seconds*1000);
}
const mark=(run,it,state,note='')=>run.db.prepare('UPDATE mc_items SET state=?,note=? WHERE move=? AND ts=? AND EXISTS(SELECT 1 FROM mc_moves WHERE id=? AND lease=?)').bind(state,note,run.mv.id,it.ts,run.mv.id,run.lease);
// One message must never hold up the rest. Certain refusals are set aside, unclear ones are retried a few times.
async function judge(run,it,writer,e){
  if(e.lost||e.hold||e.identity)throw e;
  if(e.rejected&&e.status===401){
    identities.delete(writer.ct);
    await run.db.prepare("UPDATE mc_authors SET checked='' WHERE move=? AND actor=?").bind(run.mv.id,it.actor).run();
    throw Object.assign(new Stop('ClickUp bağlantısı geçersiz. Hesap yeniden doğrulanacak.'),{again:5});
  }
  if(e.rejected&&e.status===404){if(!isDM(run.mv))run.mv.target_name='';hold('target','ClickUp hedefi bulunamadı. Kanal silinmiş veya arşivlenmiş olabilir.')}
  if(e.rejected&&!deadLogin.has(e.code)){
    const why=['HTTP '+(e.status||'?'),e.detail].filter(Boolean).join(' · ');
    say(run,'warn','rejected',label(run.mv)+' · Mesaj reddedildi · '+why);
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
  const {db,mv,s,dir,opts}=run,waiting=[],archived=[];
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
      if(w){run.writers.set(r.actor,w);continue}
      if(!opts.archive){waiting.push(r.label);continue}
    }
    archived.push(r);
  }
  if(waiting.length)hold('perm','İzin bekleniyor · '+names(waiting),{again:seldom});
  if(!archived.length)return;
  const a=await archiveAccount(run,()=>true);
  if(!a)hold('archive','Giriş yapamayan '+archived.length+' yazarın mesajı için bu kanala güncel koşullarla izin veren bir üye gerekli.',{again:seldom});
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
  if(!g)return null;
  if(r.checked!==g.row.id)try{await sameClickUp(g.x);await checked(run,r,g.row.id)}
  catch(e){
    if(!e.rejected)throw e;
    say(run,'warn','login',mv.label+' · '+r.label+' ClickUp bağlantısını yenilemeli');
    return null;
  }
  // Checked again in the same statement that claims each message, so a withdrawal takes effect at once.
  return {uid:p.uid,ct:g.x.ct,click:g.x.click,
    live:ts=>({sql:'EXISTS(SELECT 1 FROM mc_jobs WHERE id=? AND secret IS NOT NULL AND expiry>? AND (terms>=2 OR cutoff>?))',args:[g.row.id,now(),ts]})};
}
const checked=(run,r,id)=>run.db.prepare('UPDATE mc_authors SET checked=? WHERE move=? AND actor=?').bind(id,run.mv.id,r.actor).run();

async function channelTarget(run){
  const {db,mv,s,dir,opts}=run,root=chatRoot(s),want=mv.priv?'PRIVATE':'PUBLIC',kind=mv.priv?'özel':'herkese açık';
  const pinned=await pinnedTarget(db,run.owner),id=mv.target||pinned;
  const again=!!mv.target_name&&mv.target===pinned;
  let info;
  if(id){
    try{const j=await cuCall(s.ct,root+'/'+id,'hedef kanal');info=j.data??j}catch(e){if(!e.rejected||e.status===401)throw e}
    if(!isChannel(info))hold('target','Seçili ClickUp kanalı açılamıyor. Silinmiş, arşivlenmiş veya '+(s.email||'okuyan hesap')+' üye değil. Hedefi seç.');
  }else{
    const hits=(await clickPages(s.ct,root,'channels','&channel_types=CHANNEL')).filter(c=>sameName(c.name,mv.label));
    if(hits.length>1)hold('target','ClickUp’ta '+mv.label+' adında birden fazla kanal var. Hedefi seç.');
    info=hits[0]||await createChannel(run,want);
  }
  if(!isChannel(info)||info.visibility!==want)hold('target','ClickUp’taki '+(cleanName(info?.name)||mv.label)+' kanalı '+kind+' değil. Aynı gizlilikte bir hedef seç.');
  if(mv.priv&&(info.location?.id||info.location_id||info.parent_id))hold('target','Özel kanal için Space veya List’e bağlı olmayan bir ClickUp kanalı seç.');
  let list;
  try{list=await clickPages(s.ct,root+'/'+info.id+'/members','members')}
  catch(e){
    if(!e.rejected||e.status===401||mv.priv)throw e;
    if(!opts.guests)hold('guests','Hedef kanalın üyeleri okunamadı. Şirket dışından üye olmadığını ClickUp’ta kontrol edip onayla.');
    list=[];
  }
  const who=m=>dir.nameBy.get(memberID(m))||cleanName(m.name||m.username||m.user?.username)||memberID(m);
  if(mv.priv){
    const inSlack=new Set([...run.members].map(u=>dir.people.get(u)?.click).filter(Boolean));
    const extra=list.filter(m=>!inSlack.has(memberID(m)));
    if(extra.length)hold('members','Hedefte Slack kanalının üyesi olmayan hesap var · '+names(extra.map(who))+'. Çıkarılınca devam eder.');
    const ids=new Set(list.map(memberID)),missing=[...inSlack].filter(x=>!ids.has(x));
    if(!ids.has(s.click))hold('members','Okuyan hesap ('+s.email+') hedef kanalın üyesi değil. ClickUp’ta ekle.');
    if(missing.length&&!again)say(run,'warn','missing',mv.label+' · ClickUp kanalında olmayan Slack üyeleri · '+names(missing.map(x=>dir.nameBy.get(x)||x),10));
    // Someone who is not in the ClickUp channel cannot post there. The archive account does it with their name.
    for(const [actor,w] of run.writers)if(!ids.has(w.click)){
      const a=await archiveAccount(run,click=>ids.has(click));
      if(!a)hold('archive','Hedef kanalda üye olmayan yazarlar için güncel koşullarla izin veren bir kanal üyesi gerekli.',{again:seldom});
      run.writers.set(actor,a);
    }
  }else if(!opts.guests){
    const outside=list.filter(m=>{const e=mail(m.email??m.user?.email)||dir.mailBy.get(memberID(m));return e&&!colleague(e,s)});
    if(outside.length)hold('guests','Hedef kanalda şirket dışından hesap var · '+names(outside.map(who))+'. Çıkarılınca veya geçiş sorumlusu onaylayınca sürer.');
  }
  mv.target=info.id;mv.target_name=cleanName(info.name)||info.id;
  if(pinned!==info.id)await pinTarget(db,run.owner,info.id);
}
async function createChannel(run,visibility){
  const {mv,s,dir}=run,root=chatRoot(s);
  if(!s.allowCreate)hold('target','ClickUp’ta '+mv.label+' yok. Hedefi seç veya kanala yeniden izin ver.');
  const members=run.members||new Set(await channelRoster(s.st,mv.source));
  let ids=[...new Set([...members].map(u=>dir.people.get(u)?.click).filter(x=>x&&x!==s.click))];
  if(ids.length>100){
    if(visibility==='PRIVATE')hold('target','Kanalda 100’den fazla üye var. ClickUp kanalını elle açıp hedef olarak seç.');
    ids=ids.slice(0,100);
  }
  let c;
  try{const j=await cuCall(s.ct,root,'kanal oluşturma',{name:mv.label.slice(1),visibility,user_ids:ids});c=j.data??j}
  catch(e){
    if(!e.rejected||e.status===401)throw e;
    hold('target','ClickUp '+mv.label+' kanalını açmadı (HTTP '+e.status+'). Aynı adda göremediğin bir kanal olabilir. Hedefi seç.');
  }
  check(clickID(c?.id),'Yeni kanal kimliği alınamadı.');
  say(run,'audit','created',mv.label+' · ClickUp kanalı açıldı · '+(visibility==='PRIVATE'?'özel':'herkese açık')+' · '+(ids.length+1)+' üye');
  const j=await cuCall(s.ct,root+'/'+c.id,'hedef kanal');
  return j.data??j;
}

// --- Scheduling -----------------------------------------------------------
const runnable="SELECT id,actor FROM mc_moves WHERE run=1 AND stage!='done' AND next<=? AND until<=?";
// All slices of one invocation share a single D1 allowance.
export async function runAll(outer,ms){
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
export async function runOne(env,s,all,id,ms){
  const list=(await env.DB.prepare(runnable+" AND space=? AND (actor=? OR kind='channel' AND ?=1)"+(id?' AND id=?':'')+' ORDER BY updated LIMIT 1').bind(now(),now(),scopeOf(s),s.uid,Number(all),...(id?[id]:[])).all()).results;
  return list.length?runMove(env,list[0].id,ms):false;
}

// --- Buttons --------------------------------------------------------------
// Continue with messages that were put back in line, without reading the history again.
export const requeue=(db,id)=>db.prepare("UPDATE mc_moves SET updated=?,goal='send',run=1,next=0,code='',fails=0,flag='Sırada',stage=CASE WHEN stage='done' THEN 'send' ELSE stage END WHERE id=?").bind(now(),id).run();
export async function moveFor(db,s,id,isAdmin){
  check(recordID(id),'Geçersiz kayıt.');
  const mv=await db.prepare('SELECT * FROM mc_moves WHERE id=? AND space=?').bind(id,scopeOf(s)).first();
  check(mv&&(isDM(mv)?mv.actor===s.uid:isAdmin),'Kayıt bulunamadı.');
  return mv;
}
export async function control(env,s,input,isAdmin){
  const db=env.DB,mv=await moveFor(db,s,input.id,isAdmin),t=now(),opts=JSON.parse(mv.opts),done=JSON.parse(mv.stats).ok||0;
  const set=(sql,...a)=>db.prepare('UPDATE mc_moves SET updated=?,'+sql+' WHERE id=?').bind(t,...a,mv.id).run();
  const note=text=>audit(db,mv.space,s.uid,label(mv)+' · '+text,mv.id);
  switch(input.op){
    case 'start':
      check(mv.stage!=='out','Önce kanalı kapsama al.');
      await set("goal='send',run=1,next=0,code='',fails=0,started=COALESCE(started,?),started_by=?,stage=CASE WHEN stage='done' THEN 'scan' ELSE stage END",t,s.uid);
      return note('Aktarım başlatıldı');
    case 'pause':
      await set("run=0,lease=NULL,until=0,code='paused',flag='Duraklatıldı'");
      return note('Duraklatıldı');
    // Reads the history again. Receipts keep everything that already arrived in place.
    case 'sync':
      check(!['out'].includes(mv.stage)&&mv.until<=t,'Şu anda işleniyor. Birazdan yeniden dene.');
      await set("stage='scan',marker='',run=1,next=0,code='',fails=0,flag='Yeni mesajlar aranıyor'");
      return note('Yeniden tarama istendi');
    case 'retry':
      await db.prepare("UPDATE mc_items SET state='new',tries=0,note='' WHERE move=? AND state='fix'").bind(mv.id).run();
      await requeue(db,mv.id);
      return note('Taşınamayanlar yeniden deneniyor');
    case 'options':{
      const next={...opts};
      for(const k of ['archive','bots','guests'])if(typeof input[k]==='boolean')next[k]=input[k];
      // The one way messages could reach someone outside the company, so it is not every administrator's to open.
      check(!next.guests||opts.guests||owner(s,env),'Şirket dışından üyeleri yalnızca geçiş sorumlusu onaylayabilir.');
      await set("opts=?,next=0,code=CASE WHEN code IN ('perm','guests','archive') THEN '' ELSE code END",JSON.stringify(next));
      if(next.bots!==opts.bots)await db.batch([
        next.bots?db.prepare("UPDATE mc_items SET state='new' WHERE move=? AND state='skip' AND note='bot'").bind(mv.id):db.prepare("UPDATE mc_items SET state='skip' WHERE move=? AND state='new' AND note='bot'").bind(mv.id),
        db.prepare("UPDATE mc_moves SET stage='send',run=CASE WHEN goal='send' THEN 1 ELSE run END WHERE id=? AND stage='done' AND EXISTS(SELECT 1 FROM mc_items WHERE move=? AND state='new')").bind(mv.id,mv.id)
      ]);
      const on=k=>next[k]?'açık':'kapalı';
      return note('Seçenekler · izin vermeyenleri arşivden gönder '+on('archive')+' · uygulama mesajları '+on('bots')+' · harici üye onayı '+on('guests'));
    }
    case 'target':
      check(!isDM(mv)&&clickID(input.target),'Bir ClickUp kanalı seç.');
      check(!done||mv.code==='target','Aktarım başladıktan sonra hedef değiştirilemez.');
      await set("target=?,target_name=?,next=0,code=CASE WHEN code='target' THEN '' ELSE code END",input.target,cleanName(input.name));
      return note('Hedef seçildi · '+cleanName(input.name));
    case 'out':
      check(!isDM(mv)&&!done,'Aktarımı başlamış kanal kapsam dışına alınamaz.');
      await set("stage='out',run=0,code='',flag='Kapsam dışı'");
      return note('Kapsam dışına alındı');
    case 'in':
      check(mv.stage==='out','Kanal zaten kapsamda.');
      await set("stage='scan',marker='',goal='scan',run=1,next=0,flag=''");
      return note('Kapsama alındı');
    default:throw new Stop('Geçersiz işlem.');
  }
}
export async function listTargets(env,s,id){
  const mv=await moveFor(env.DB,s,id,true);
  check(!isDM(mv),'Hedef yalnızca kanallar için seçilir.');
  const run={env,db:env.DB,mv:{...mv},events:[]};
  await openReader(run);
  const want=run.mv.priv?'PRIVATE':'PUBLIC';
  const all=ct=>clickPages(ct,chatRoot(run.s),'channels','&channel_types=CHANNEL');
  let list=(await all(run.s.ct)).filter(c=>isChannel(c)&&c.visibility===want);
  // The reader's private channels are not every administrator's business.
  if(run.mv.priv&&!owner(s,env)){const own=new Set((await all(s.ct)).map(c=>c.id));list=list.filter(c=>own.has(c.id)||sameName(c.name,run.mv.label))}
  return {targets:list.map(c=>({id:c.id,label:cleanName(c.name)||c.id})).sort((a,b)=>a.label.localeCompare(b.label,'tr')),private:want==='PRIVATE'};
}
