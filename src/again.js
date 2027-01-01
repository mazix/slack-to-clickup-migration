// Starting over. When the ClickUp channel of an earlier transfer was deleted, its receipts still say that every
// message arrived. They are not removed: the conversation gets a new round, and only receipts of that round count.
import {check,now,scopeOf,packed,plural,T,J} from './core.js';
import {cuCall,rowsOf} from './http.js';
import {record,audit} from './store.js';
import {openGrant} from './grants.js';
import {chatRoot,chatChannels,ownerOf,pinnedTargets} from './sources.js';
import {moveFor} from './moves.js';

const asked=T('hedef kanal','target channel');
// Does ClickUp still have the channel? It is there when this person's list has it, and gone when ClickUp says so.
// A private channel only answers its members, so those who allowed it are asked as well. Everything else is
// "hidden": no member could be asked, or the channel answers without being on the list, as one in the trash might.
async function look(env,s,mv,id,list){
  if(list.some(c=>c.id===id))return {state:'there',ct:s.ct};
  const open=async ct=>{
    try{await cuCall(ct,chatRoot(s)+'/'+id,asked);return 'there'}
    catch(e){if(e.wait)throw e;return !e.rejected?'hidden':e.status===401?'login':'gone'}
  };
  // The list was read with this login a moment ago, so a refused login is about the channel here.
  if(!['gone','login'].includes(await open(s.ct)))return {state:'hidden'};
  if(!mv.priv||mv.kind!=='channel')return {state:'gone'};
  const rows=(await env.DB.prepare('SELECT * FROM mc_jobs WHERE space=? AND source=? AND secret IS NOT NULL AND expiry>? ORDER BY expiry DESC LIMIT 6').bind(mv.space,mv.source,now()).all()).results;
  let member=rows.some(r=>r.actor===s.uid);
  for(const row of rows.filter(r=>r.actor!==s.uid)){
    let x;
    try{x=await openGrant(env,row)}catch{continue}
    const answer=await open(x.ct);
    if(answer==='there')return {state:answer,ct:x.ct};
    member||=answer==='gone';
  }
  return {state:member?'gone':'hidden'};
}
// Channels that were moved and then deleted in ClickUp look finished here until someone notices. This is how the
// panel notices. When a channel returns from the trash, a stopped transfer stays stopped, but a scan needs nobody to start it.
const perLook=30;
export async function findLost(env,s){
  const db=env.DB,space=scopeOf(s),t=now();
  const rows=(await db.prepare("SELECT * FROM mc_moves WHERE space=? AND kind='channel' AND stage!='out' AND until<=? AND json_extract(stats,'$.ok')>0").bind(space,t).all()).results;
  if(!rows.length)return;
  const pins=await pinnedTargets(db,rows.map(mv=>ownerOf(mv,s))),list=await chatChannels(s),lost=[],back=[];
  let calls=0;
  for(const [i,mv] of rows.entries()){
    const id=mv.target||pins[i];
    if(!id)continue;
    if(list.some(c=>c.id===id)){if(mv.code==='lost')back.push(mv)}
    else if(mv.code!=='lost'&&calls++<perLook){
      let at;
      try{at=await look(env,s,mv,id,list)}catch(e){if(!e.wait)throw e;break}   // out of quota, the others follow next time
      if(at.state==='gone')lost.push(mv);
    }
  }
  if(!lost.length&&!back.length)return;
  // Nothing is written over a run or a decision that came in between.
  const put=(mv,set,...a)=>db.prepare('UPDATE mc_moves SET '+set+' WHERE id=? AND until<=? AND updated IS ? AND code=?').bind(...a,mv.id,now(),mv.updated,mv.code);
  await db.batch([...lost.map(mv=>put(mv,"code='lost',flag=?,run=0,next=0",packed(T('ClickUp’taki kanalı silinmiş. Baştan taşı veya kapsam dışına al.','Its ClickUp channel was deleted. Start over or leave it out.')))),
    ...back.map(mv=>put(mv,"code='',flag='',run=CASE WHEN goal='scan' AND stage IN ('scan','threads') THEN 1 ELSE run END"))]);
  await record(db,space,[...lost.map(mv=>({level:'warn',code:'lost',move:mv.id,text:J`${mv.label} · ${T('ClickUp’taki kanalı silinmiş','Its ClickUp channel was deleted')}`})),
    ...back.map(mv=>({level:'info',code:'back',move:mv.id,text:J`${mv.label} · ${T('ClickUp’taki kanalı yeniden açık','Its ClickUp channel is back')}`}))]);
}

// What an earlier transfer left in ClickUp: nothing on record (unknown), gone, hidden, or a place that is empty or full.
async function leftBehind(env,s,mv){
  const id=mv.target||(await pinnedTargets(env.DB,[ownerOf(mv,s)]))[0];
  if(!id)return {state:'unknown'};
  const at=await look(env,s,mv,id,await chatChannels(s));
  if(at.state!=='there')return at;
  // Without a clear answer it counts as full, so that a person decides.
  try{if(!rowsOf(await cuCall(at.ct,chatRoot(s)+'/'+id+'/messages?limit=1',asked),'messages').length)return {state:'empty',keep:id}}
  catch(e){if(e.wait)throw e}
  return {state:'full',keep:id};
}
// Channels can start over, and so can the archive of a conversation with someone who left, which is a channel too.
// The same people always meet in the same conversation in ClickUp, so there a new round would only repeat the old one.
async function movable(db,s,id,isAdmin){
  const mv=await moveFor(db,s,id,isAdmin);
  check(mv.kind==='channel'||mv.roster&&JSON.parse(mv.roster).vault,T('Birebir ve grup sohbetleri baştan taşınamaz. Mesajlar aynı sohbette iki kez görünürdü.','Direct and group conversations cannot start over. Their messages would appear twice in the same conversation.'));
  check(mv.stage!=='out',T('Önce kanalı kapsama al.','Include the channel first.'));
  return mv;
}
export async function placeOf(env,s,id,isAdmin){
  const mv=await movable(env.DB,s,id,isAdmin),{state}=await leftBehind(env,s,mv);
  return {state,name:mv.target_name||''};
}
export async function startOver(env,s,input,isAdmin){
  const db=env.DB,mv=await movable(db,s,input.id,isAdmin),left=await leftBehind(env,s,mv),talk=mv.kind!=='channel';
  check(left.state!=='full'||input.force===true,T('ClickUp’taki kanalı duruyor ve içinde mesaj var. Önce orada sil, yoksa mesajlar iki kez görünür.','Its ClickUp channel still exists and has messages in it. Delete it there first, or messages will appear twice.'));
  const owner=ownerOf(mv,s),t=now(),before=JSON.parse(mv.stats).ok||0,rewind="lease=NULL,until=0,stage='scan',marker='',flag='',updated=?";
  // The row stops first, so a slice that is still running ends before its next message. The new round begins once the
  // old progress is cleared. If something interrupts this, the transfer is paused in its old round and complete:
  // threads are cleared before messages, because a thread that is still on record would not be read again.
  await db.prepare("UPDATE mc_moves SET run=0,code='paused',"+rewind+' WHERE id=?').bind(t,mv.id).run();
  for(const name of ['mc_replies','mc_items','mc_authors'])await clear(db,name,mv.id);
  // Approving outside members was a decision about the old channel, so it is not carried over. That it should move
  // although it is archived in Slack is said by starting over, and "force" that it goes to where messages are already.
  const put=await db.prepare("UPDATE mc_moves SET run=1,code='',"+rewind+",roster=?,target=?,target_name=?,opts=?,goal='send',next=0,stats='{}',fails=0,started=?,started_by=?,finished=NULL WHERE id=? AND stage NOT IN ('out','done')")
    .bind(t,JSON.stringify({...owner,round:(owner.round||1)+1}),left.keep||null,left.keep?mv.target_name:'',JSON.stringify({...JSON.parse(mv.opts),guests:false,...(talk?{}:{archived:true,anyway:left.state==='full'})}),t,s.uid,mv.id).run();
  check(put.meta.changes===1,T('Bu sırada iptal edildi.','It was cancelled in the meantime.'));
  await audit(db,mv.space,s.uid,J`${talk?'DM':mv.label} · ${T('Baştan taşınıyor · önceki turda '+before+' mesaj taşınmıştı','Started over · '+plural(before,'message')+' had been moved before')}`,mv.id);
}
// D1 dislikes statements that touch very many rows, so a long history is cleared in portions.
async function clear(db,table,id){
  const portion=20000;
  while((await db.prepare(`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE move=? LIMIT ${portion})`).bind(id).run()).meta.changes>=portion);
}
