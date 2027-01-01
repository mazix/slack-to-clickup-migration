// What each person sees. Everybody gets their own work, administrators get channel transfers, and
// only the migration owner gets the views that cut across people. No view contains message text.
import {check,stamp,now,WEEK,scopeOf,byLabel,unpacked,T,J} from './core.js';
import {stCall} from './http.js';
import {admin,owner,ownerEmail,allowed} from './config.js';
import {noteDetail} from './content.js';
import {directory} from './directory.js';
import {signEntries,listChannels,privateIndex,ownerOf,chatChannels,plainName} from './sources.js';
import {dmSource,mayAnswer,connected,refused,openable} from './grants.js';
import {getMeta,audit} from './store.js';
import {moveFor,requeue,tally} from './moves.js';
import {decide} from './deliver.js';

// A channel permission covers an author when it is active, matches the channel's visibility and reaches the last message.
const covered="EXISTS(SELECT 1 FROM mc_jobs g WHERE g.space=m.space AND g.source=m.source AND g.actor=a.actor AND g.priv=m.priv AND g.secret IS NOT NULL AND g.expiry>? AND (g.terms>=2 OR g.cutoff>a.last))";
// The owner opened the channel with this author's access.
const opened="EXISTS(SELECT 1 FROM mc_jobs g WHERE g.space=m.space AND g.source=m.source AND g.actor=a.actor AND g.flag='lent' AND g.secret IS NOT NULL AND g.expiry>?)";
// The migration owner allowed the channel on behalf of this author, who is connected.
const answered=`(${mayAnswer} AND ${connected})`,notHeld="COALESCE(json_extract(m.stats,'$.held'),0)=0";
// The channels in the lists of private channels that members shared with the owner.
const named="mc_index a,json_each(a.items) e JOIN mc_moves m ON m.space=a.space AND m.kind='channel' AND m.source=json_extract(e.value,'$.id')";
// Who is asked to allow a channel: authors whose waiting messages no permission covers and, once nobody's permission can
// read the channel, everyone whose own ran out or was given under earlier terms, and its members if the owner asked for it.
// Whoever withdrew theirs is left alone, and nobody is asked for a channel that is held back until an administrator decides.
const mustAllow=one=>`(SELECT a.actor,m.source,m.label,m.priv,a.pending FROM mc_authors a JOIN mc_moves m ON m.id=a.move
    WHERE m.space=?${one?' AND a.actor=?':''} AND m.kind='channel' AND m.stage!='out' AND ${notHeld} AND a.pending>0 AND a.why='' AND NOT ${covered} AND NOT ${answered}
  UNION ALL SELECT g.actor,m.source,m.label,m.priv,0 FROM mc_jobs g JOIN mc_moves m ON m.space=g.space AND m.source=g.source
    WHERE g.space=?${one?' AND g.actor=?':''} AND m.kind='channel' AND m.code='reader' AND (g.flag='expired' OR g.secret IS NOT NULL AND (g.terms<2 OR g.expiry<=?))
  UNION ALL SELECT a.actor,m.source,m.label,m.priv,0 FROM ${named} WHERE a.space=?${one?' AND a.actor=?':''} AND a.seen>? AND m.code='reader' AND json_extract(m.opts,'$.open')=1 AND NOT ${refused})`;
const known=({part,begun,held,...stats})=>stats;   // without notes the engine keeps for itself
const view=m=>({id:m.id,kind:m.kind,source:m.source,label:m.label,priv:!!m.priv,target:m.target_name||'',stage:m.stage,goal:m.goal,run:!!m.run,busy:m.until>now(),code:m.code,flag:unpacked(m.flag),next:m.next,
  stats:known(JSON.parse(m.stats)),opts:JSON.parse(m.opts),started:m.started,updated:m.updated,finished:m.finished});
// Who wrote the last messages of a channel, and when. The scan recorded both, so nothing is read from Slack for this.
const lastFive=`(SELECT json_group_array(json_array(ts,name,app)) FROM (SELECT i.ts ts,COALESCE(a.label,i.actor) name,COALESCE(a.why='bot',0) app
    FROM mc_items i LEFT JOIN mc_authors a ON a.move=i.move AND a.actor=i.actor
    WHERE i.move=m.id AND NOT(i.state='skip' AND i.note='system') ORDER BY i.ts DESC LIMIT 5))`;
const newestFirst=rows=>JSON.parse(rows).sort((a,b)=>a[0]<b[0]?1:-1).map(([ts,name,app])=>({at:Math.floor(ts),name,app:!!app}));
// "full" adds the authors and the last messages of every channel. An open page polls without them and keeps the last ones.
export async function board(env,s,full=true){
  const db=env.DB,space=scopeOf(s),isAdmin=admin(s,env),isOwner=owner(s,env),t=now();
  // The name of a private channel that the owner added is known from a member who shared it with the owner. Other
  // administrators see the channel once a member allowed it.
  const allowedOnce="(m.priv=0 OR ?=1 OR json_extract(m.stats,'$.total')>0 OR EXISTS(SELECT 1 FROM mc_jobs g WHERE g.space=m.space AND g.source=m.source AND g.cutoff IS NOT NULL))";
  const [jobs,moves,needs,spoken,rules,authors,recent,members,index,hours]=(await db.batch([
    db.prepare('SELECT id,source,label,priv,expiry,terms,flag,updated,secret IS NOT NULL AND expiry>? AS active FROM mc_jobs WHERE space=? AND actor=? AND (secret IS NOT NULL OR updated>?) ORDER BY updated DESC,rowid DESC').bind(t,space,s.uid,t-WEEK),
    db.prepare("SELECT * FROM mc_moves m WHERE space=? AND (actor=? OR kind='channel' AND (?=1 AND "+allowedOnce+" OR EXISTS(SELECT 1 FROM mc_jobs g WHERE g.space=m.space AND g.source=m.source AND g.actor=? AND g.secret IS NOT NULL AND g.expiry>?))) ORDER BY label").bind(space,s.uid,Number(isAdmin),Number(isOwner),s.uid,t),
    db.prepare('SELECT source,label,priv,MAX(pending) pending FROM '+mustAllow(true)+' GROUP BY source ORDER BY label').bind(space,s.uid,t,t,t,space,s.uid,t,space,s.uid,t-WEEK),
    db.prepare(`SELECT m.* FROM mc_authors a JOIN mc_moves m ON m.id=a.move WHERE m.space=? AND a.actor=? AND a.why='' AND m.kind='channel' AND m.stage!='out' AND ${notHeld} AND NOT ${covered} AND ${answered} ORDER BY m.label`).bind(space,s.uid,t,t,t),
    db.prepare("SELECT k FROM mc_meta WHERE k IN ('behalf','apart-'||?)").bind(s.uid),
    db.prepare(`SELECT a.move,a.actor,a.label,a.why,a.pending,${covered} AS granted,${opened} AS opened,${mayAnswer} AS lent,${connected} AS linked,${refused} AS no FROM mc_authors a JOIN mc_moves m ON m.id=a.move WHERE m.space=? AND m.kind='channel' AND a.pending>0 AND ?=1 ORDER BY a.pending DESC`).bind(t,t,t,t,space,Number(isAdmin&&full)),
    db.prepare('SELECT m.id move,'+lastFive+" list FROM mc_moves m WHERE m.space=? AND m.kind='channel' AND ?=1").bind(space,Number(isAdmin&&full)),
    db.prepare(`SELECT m.id move,a.email FROM ${named} WHERE a.space=? AND a.seen>? AND m.code='reader' AND ?=1 ORDER BY a.email`).bind(space,t-WEEK,Number(isOwner&&full)),
    db.prepare('SELECT items,seen FROM mc_index WHERE space=? AND actor=? AND seen>?').bind(space,s.uid,t-WEEK),
    db.prepare('SELECT hour,sent FROM mc_hours WHERE space=? AND hour>? AND ?=1 ORDER BY hour').bind(space,Math.floor(t/3600)-48,Number(isAdmin))
  ])).map(r=>r.results);
  const by=new Map(),last=new Map(recent.map(r=>[r.move,newestFirst(r.list)]));
  for(const a of authors){
    if(!by.has(a.move))by.set(a.move,[]);
    // Whether somebody is connected or withdrew this channel. It is for the owner, who may answer for the connected ones.
    const tie=a.no?'no':a.linked?'on':'off';
    by.get(a.move).push({name:a.label,n:a.pending,why:a.why,tie:isOwner?tie:'',state:a.why==='bot'?'bot':a.why?'archive':a.granted?a.opened?'lent':'ok':a.lent&&tie==='on'?'lent':'wait'});
  }
  // A channel the owner opened with this person's access is listed with the ones allowed on their behalf.
  const lent=jobs.filter(j=>j.active&&j.flag==='lent'),mine=jobs.filter(j=>j.source!==dmSource&&!['lent','ended'].includes(j.flag)),progress=new Map(moves.filter(m=>m.kind==='channel').map(m=>[m.source,view(m)]));
  const wanted=await signEntries(s,needs.map(n=>({id:n.source,label:n.label,channel:true,private:!!n.priv,archived:false,shared:false})));
  return {now:t,full,admin:isAdmin,owner:isOwner,ownerSet:!!ownerEmail(env),
    grants:mine.map(j=>({id:j.id,source:j.source,label:j.label,priv:!!j.priv,expiry:j.expiry,active:!!j.active,old:j.terms<2,flag:j.flag,move:j.active&&progress.has(j.source)?brief(progress.get(j.source)):null})),
    needs:wanted.map((x,i)=>({...x,n:needs[i].pending})),
    behalf:rules.some(r=>r.k==='behalf'),apart:rules.some(r=>r.k!=='behalf'),spoken:[...spoken.map(m=>({source:m.source,label:m.label,reads:false,move:brief(view(m))})),...lent.filter(j=>progress.has(j.source)).map(j=>({source:j.source,label:j.label,reads:true,move:brief(progress.get(j.source))}))].sort(byLabel),
    dm:jobs.find(j=>j.source===dmSource&&j.active)||null,
    dms:moves.filter(m=>m.kind!=='channel'&&m.stage!=='out').map(m=>({...view(m),vault:!!JSON.parse(m.roster||'{}').vault})),
    cancelled:moves.filter(m=>m.kind!=='channel'&&m.stage==='out').map(m=>({source:m.source,ok:JSON.parse(m.stats).ok||0})),   // can be chosen again
    channels:isAdmin?moves.filter(m=>m.kind==='channel').map(m=>({...view(m),authors:by.get(m.id)||[],recent:last.get(m.id)||[],members:members.filter(x=>x.move===m.id).map(x=>x.email)})):[],
    index:index[0]?{count:JSON.parse(index[0].items).length,until:index[0].seen+WEEK}:null,
    hours:hours.map(r=>[r.hour,r.sent]),
    health:isAdmin?{cron:Number(await getMeta(db,'cron')||0),every:Number(await getMeta(db,'every')||0)}:null};
}
const brief=m=>({stage:m.stage,goal:m.goal,code:m.code,run:m.run,stats:{total:m.stats.total,ok:m.stats.ok,left:m.stats.left}});

export async function people(env,s){
  const db=env.DB,space=scopeOf(s),t=now(),dir=await directory(env,s,true);
  const [logins,dm,needs,moves]=(await db.batch([
    db.prepare('SELECT actor,MAX(expires) until FROM mc_login WHERE space=? AND expires>? GROUP BY actor').bind(space,t),
    db.prepare('SELECT actor,expires until FROM mc_dm_grants WHERE space=? AND expires>?').bind(space,t),
    db.prepare('SELECT actor,label,MAX(pending) pending FROM '+mustAllow(false)+' GROUP BY actor,source ORDER BY 3 DESC').bind(space,t,t,t,space,t,space,t-WEEK),
    db.prepare("SELECT actor,COUNT(*) n,SUM(stage='done') done,SUM(COALESCE(json_extract(stats,'$.ok'),0)) ok,SUM(COALESCE(json_extract(stats,'$.left'),0)) rest,SUM(COALESCE(json_extract(stats,'$.fix'),0)) fix FROM mc_moves WHERE space=? AND kind!='channel' AND stage!='out' GROUP BY actor").bind(space)
  ])).map(r=>r.results);
  const map=rows=>new Map(rows.map(r=>[r.actor,r])),a=map(logins),b=map(dm),c=map(moves),want=new Map();
  for(const n of needs)want.set(n.actor,[...(want.get(n.actor)||[]),n]);
  return {people:[...dir.people.values()].filter(p=>p.active&&!p.bot&&!p.outside&&allowed(env,p.email)).map(p=>{
    const m=c.get(p.uid);
    return {label:p.name,email:p.email,click:!!p.click,login:a.get(p.uid)?.until||0,dm:b.get(p.uid)?.until||0,needs:(want.get(p.uid)||[]).map(n=>n.label),reads:(want.get(p.uid)||[]).filter(n=>!n.pending).map(n=>n.label),dms:m?{n:m.n,done:m.done,ok:m.ok,left:m.rest,fix:m.fix}:null};
  }).sort(byLabel)};
}
export async function events(env,s,input){
  const before=Number.isSafeInteger(input.before)?input.before:Number.MAX_SAFE_INTEGER,level=['audit','info','warn','error'].includes(input.level)?input.level:'';
  const rows=(await env.DB.prepare('SELECT id,at,level,actor,code,text FROM mc_events WHERE space=? AND id<?'+(level?' AND level=?':'')+' ORDER BY id DESC LIMIT 100').bind(scopeOf(s),before,...(level?[level]:[])).all()).results;
  let names={};
  if(rows.some(r=>r.actor))try{names=(await directory(env,s)).names}catch{}
  return {events:rows.map(({actor,text,...r})=>({...r,text:unpacked(text),who:actor?names[actor]||actor:''})),next:rows.length===100?rows.at(-1).id:null};
}
// Slack channels nobody has allowed yet. Private ones appear only when the owner is a member or a member shared their list.
export async function coverage(env,s){
  const db=env.DB,space=scopeOf(s),t=now();
  const listed=new Set((await db.prepare("SELECT source FROM mc_moves WHERE space=? AND kind='channel'").bind(space).all()).results.map(r=>r.source));
  const list=new Map((await listChannels(s)).map(c=>[c.id,{...c,mine:true,contacts:[]}]));
  for(const r of (await db.prepare('SELECT email,items FROM mc_index WHERE space=? AND seen>?').bind(space,t-WEEK).all()).results){
    if(!allowed(env,r.email))continue;
    for(const c of JSON.parse(r.items)){
      if(!list.has(c.id))list.set(c.id,{id:c.id,label:c.label,channel:true,private:true,archived:!!c.archived,shared:false,mine:false,contacts:[]});
      list.get(c.id).contacts.push(r.email);
    }
  }
  const able=await openable(db,space);
  const open=[...list.values()].filter(c=>!listed.has(c.id)).sort(byLabel),signed=await signEntries(s,open.map(({mine,contacts,...c})=>c));
  // Some of them were moved another way. Without an answer from ClickUp the list simply does not say so.
  const twins=new Set((await chatChannels(s).catch(()=>[])).map(c=>plainName(c.name)).filter(Boolean));
  return {channels:open.map((c,i)=>({label:c.label,private:c.private,archived:c.archived,shared:c.shared,contacts:c.contacts,mine:c.mine,able:!c.mine&&able.has(c.id),twin:twins.has(plainName(c.label)),source:signed[i]}))};
}
export async function shareIndex(env,s){
  const data=await privateIndex(s),body=JSON.stringify(data);
  check(body.length<1500000,T('Liste tek kayıt için çok büyük.','The list is too large for one record.'));
  await env.DB.prepare('INSERT OR REPLACE INTO mc_index(space,actor,email,items,seen) VALUES(?,?,?,?,?)').bind(scopeOf(s),s.uid,s.email,body,now()).run();
  return {count:data.length};
}

// Messages that did not arrive, or arrived and deserve a glance. Slack opens the link only for people who may read it.
export async function issues(env,s,id){
  const mv=await moveFor(env.DB,s,id,owner(s,env));
  const rows=(await env.DB.prepare(`SELECT i.ts,i.root,i.state,i.note,COALESCE(a.label,i.actor) name FROM mc_items i LEFT JOIN mc_authors a ON a.move=i.move AND a.actor=i.actor
    WHERE i.move=? AND (i.state='fix' OR i.state='ok' AND i.note!='' OR i.state='skip' AND i.note NOT IN ('system','bot')) ORDER BY i.state='fix' DESC,i.ts LIMIT 300`).bind(mv.id).all()).results;
  let site='';
  try{const u=new URL((await stCall(s.st,'auth.test')).url);if(u.protocol==='https:'&&u.hostname.endsWith('.slack.com'))site=u.origin}catch{}
  return {rows:rows.map(r=>{
    return {ts:r.ts,name:r.name,state:r.state,code:r.note.split('|')[0],detail:noteDetail(r.note),
      link:site?site+'/archives/'+mv.source+'/p'+r.ts.replace('.','')+(r.root!==r.ts?'?thread_ts='+r.root+'&cid='+mv.source:''):''};
  }),why:JSON.parse(mv.stats).why||{}};
}
export async function resolve(env,s,input){
  const db=env.DB,mv=await moveFor(db,s,input.id,owner(s,env));
  check(stamp(input.ts),T('Geçersiz mesaj.','Not a valid message.'));
  const keep=ownerOf(mv,s);
  const put=(state,note='')=>db.prepare('UPDATE mc_items SET state=?,note=?,tries=0 WHERE move=? AND ts=?').bind(state,note,mv.id,input.ts).run();
  if(input.how==='seen'){await decide(db,keep,input.ts,'seen');await put('ok')}
  else if(input.how==='leave')await put('skip','left-out');
  else if(input.how==='retry'||input.how==='resend'){
    if(input.how==='resend')await decide(db,keep,input.ts,'resend');
    await put('new');
    await requeue(db,mv.id);
  }else check(false,T('Geçersiz seçim.','Not a valid choice.'));
  await tally(db,mv);
  await audit(db,mv.space,s.uid,J`${mv.kind==='channel'?mv.label:'DM'} · ${T('Bir mesaj için karar','Decision for one message')} · ${{seen:T('ClickUp’ta görüldü','seen in ClickUp'),leave:T('taşınmayacak','stays in Slack'),retry:T('yeniden denenecek','tried again'),resend:T('yeniden gönderilecek','sent again')}[input.how]}`,mv.id);
  return {ok:true};
}
