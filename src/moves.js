// The engine. One row in mc_moves is one Slack conversation on its way to ClickUp. Work happens in
// short slices, driven by the cron trigger and, while a panel is open, by the browser as well.
import {Stop,check,now,rand,mail,sleep,stamp,cleanName,clickID,recordID,scopeOf,T,J,plural,packed} from './core.js';
import {stCall,cuCall,clickPages,rowsOf,nextCursor,quotaWait,deadLogin,platformLimit,meter} from './http.js';
import {colleague,owner,ownerEmail,messageLanguage} from './config.js';
import {hydrateSlack} from './session.js';
import {metered,record,audit} from './store.js';
import {item,kindOf,actorOf,appName,personName} from './content.js';
import {directory,whyArchive} from './directory.js';
import {openGrant,addGrant,endLent,lenders,dmWriter,answeredFor,dmSource} from './grants.js';
import {chatRoot,chatChannels,isChannel,memberID,sameName,plainName,slackChannel,groupMembers,placePrivate,openPrivate,ownerOf,pinnedTarget,pinTarget} from './sources.js';
import {deliver,loadMany,receiptKey,finished} from './deliver.js';

// "hold" stops a run with a reason the panel understands: a code for its state and a text for the person. It is checked again by itself after "again"
// seconds, so most of them clear without anyone pressing a button. "stop" waits for a person.
const hold=(code,text,extra={})=>{throw Object.assign(new Stop(text),{hold:code,...extra})};
const names=(list,max=3)=>list.length>max?J`${list.slice(0,max).join(', ')}${T(' ve '+(list.length-max)+' kişi',' and '+plural(list.length-max,'other'))}`:list.join(', ');
const isDM=mv=>mv.kind!=='channel';
const breakerLimit=8;

export async function ensureMove(db,{space,kind,source,actor='',label,priv,opts={}},goal='scan'){
  const t=now();
  await db.prepare('INSERT OR IGNORE INTO mc_moves(id,space,kind,source,actor,label,priv,goal,opts,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?)').bind(rand(),space,kind,source,actor,label,priv,goal,JSON.stringify(opts),t,t).run();
  return db.prepare('SELECT * FROM mc_moves WHERE space=? AND kind=? AND source=? AND actor=?').bind(space,kind,source,actor).first();
}
// A new permission may unblock waiting work. It is looked at right away, so the regular checks can be
// rare: hundreds of waiting conversations must not use up the quota of the ones that move.
export const wake=(db,space,source)=>db.prepare("UPDATE mc_moves SET next=0 WHERE space=? AND source=? AND kind='channel' AND run=1 AND code IN ('perm','reader','archive')").bind(space,source).run();
export const wakeFor=(db,space,actor)=>db.batch([
  db.prepare("UPDATE mc_moves SET next=0 WHERE space=? AND run=1 AND code='perm' AND id IN (SELECT move FROM mc_authors WHERE actor=? AND pending>0)").bind(space,actor),
  db.prepare("UPDATE mc_moves SET next=0 WHERE space=? AND kind!='channel' AND run=1 AND code='reader' AND actor=?").bind(space,actor),
  // Their access may open a channel that the owner asked for, see openReader.
  db.prepare("UPDATE mc_moves SET next=0 WHERE space=? AND kind='channel' AND run=1 AND code='reader' AND json_extract(opts,'$.open')=1").bind(space)
]);
// Someone without a ClickUp account at the time of the scan has one now, so their permission is asked for.
// Private channels wait for the next run, which also knows who is still a member.
export const arrived=(db,s)=>db.prepare("UPDATE mc_authors SET why='' WHERE actor=? AND why='noclick' AND move IN (SELECT id FROM mc_moves WHERE space=? AND kind='channel' AND priv=0)").bind(s.uid,scopeOf(s)).run();
const seldom=1800;
// "Done" is only said of a history that was read within this many seconds. An older one is read once more first.
const fresh=60;

// --- Slices ---------------------------------------------------------------
const idle='lease IS NULL AND run=0';   // stopped by a person, and not started again since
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
export async function tally(db,mv){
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
// Continue with messages that were put back in line. The history is only read again after them.
export const requeue=(db,id)=>db.prepare("UPDATE mc_moves SET updated=?,goal='send',run=1,next=0,code='',fails=0,flag='',stage=CASE WHEN stage='done' THEN 'send' ELSE stage END WHERE id=? AND stage!='out'").bind(now(),id).run();
export async function moveFor(db,s,id,isAdmin){
  check(recordID(id),T('Geçersiz kayıt.','Not a valid record.'));
  const mv=await db.prepare('SELECT * FROM mc_moves WHERE id=? AND space=?').bind(id,scopeOf(s)).first();
  check(mv&&(isDM(mv)?mv.actor===s.uid:isAdmin),T('Kayıt bulunamadı.','Record not found.'));
  return mv;
}
export async function control(env,s,input,isAdmin){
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
export async function listTargets(env,s,id){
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
