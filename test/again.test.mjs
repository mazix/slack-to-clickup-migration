// Starting over after the ClickUp side was deleted: everything arrives once more, nothing arrives twice.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {world,ts,file,png,clock,approval} from './sim.mjs';

const people=more=>({U1:{email:'u1@example.org',cu:'1',name:'Ada'},U2:{email:'u2@example.org',cu:'2',name:'Baran'},U3:{email:'u3@example.org',cu:'3',name:'Ece'},UX:{email:'cem@example.org',name:'Cem',deleted:true},...more});
const say=(n,user,text,extra)=>({ts:ts(n),user,text,...extra});
const channel=(w,id,name,history,more)=>{w.slack[id]={id,name,members:['U1','U2'],...more};w.history[id]=history};
const uniq=list=>assert.equal(new Set(list).size,list.length,'a message was sent twice');
// What deleting a channel in ClickUp does: it is gone for everyone, with everything in it.
function remove(w,name){
  const c=Object.values(w.channels).find(c=>c.name===name),had=w.shown().filter(m=>m.channel===c.id);
  delete w.channels[c.id];for(const m of had)delete w.messages[m.id];
  return {back(){w.channels[c.id]=c;for(const m of had)w.messages[m.id]=m},id:c.id,had};
}
async function start(w,labels,ids=['U1','U2']){
  const c={};
  for(const id of ids){c[id]=await w.client(id).login();await c[id].allow(...labels)}
  await w.cron(2);
  for(const label of labels)assert.equal((await c.U1.op(label,'start')).error,undefined);
  return c;
}
const state=(w,label)=>{const m=w.move(label);return [m.stage,m.code]};
const plain=m=>[m.user_id,m.content.replace(/#attachment#\w+/g,'#'),!!m.parent];

test('a channel deleted in ClickUp is noticed, and starting over moves its whole history into a new one',async()=>{
  const w=world(people()),long=Array.from({length:900},(_,i)=>'satır '+i+' '+'x'.repeat(40)).join('\n');
  channel(w,'C1','genel',[say(1,'U1','bir'),say(2,'U2','yanıt',{thread_ts:ts(1)}),say(3,'UX','ayrılan'),say(4,'U1','dosya',{files:[file(w,'F1','a.png','image/png',png)]}),say(5,'U2',long),say(6,'U1','katıldı',{subtype:'channel_join'})]);
  channel(w,'C2','satış',[say(1,'U1','kalan')]);
  const {U1}=await start(w,['#genel','#satış']);await w.cron(3);
  assert.deepEqual([state(w,'#genel'),state(w,'#satış')],[['done',''],['done','']]);
  const old=remove(w,'genel');assert.equal(old.had.length,6);
  // Reading the history again is not enough: every receipt still says that the message arrived.
  await U1.op('#genel','sync');await w.cron(2);assert.deepEqual(state(w,'#genel'),['done','']);assert.equal(w.shown().length,1);
  const seen=(await U1.api('lost')).board.channels;
  assert.deepEqual(seen.map(c=>[c.label,c.code]),[['#genel','lost'],['#satış','']]);assert.match(seen[0].flag,/silinmiş\. Baştan taşı/);
  await U1.api('lost');assert.equal(w.get("SELECT COUNT(*) n FROM mc_events WHERE code='lost'").n,1,'written down once');
  await w.cron(10);assert.deepEqual(state(w,'#genel'),['done','lost'],'nothing happens without a decision');
  assert.deepEqual(await U1.api('place',{id:w.move('#genel').id}),{http:200,state:'gone',name:'genel'});
  assert.match((await U1.api('move',{id:w.move('#genel').id,op:'again'})).error,/onayla/);
  assert.equal((await U1.op('#genel','again')).error,undefined);
  assert.equal(w.get('SELECT COUNT(*) n FROM mc_items WHERE move=?',w.move('#genel').id).n,0);
  await w.cron(3);assert.deepEqual(state(w,'#genel'),['done','']);
  const fresh=w.shown().filter(m=>m.channel!==w.shown()[0].channel);
  assert.deepEqual(fresh.map(plain),old.had.map(plain),'the same messages, authors, files and order as the first time');
  assert.equal(new Set(fresh.map(m=>m.channel)).size,1);assert.notEqual(fresh[0].channel,old.id);assert.equal(fresh.find(m=>m.parent).parent,fresh[0].id,'the reply hangs on its new parent');
  assert.equal(Object.keys(w.uploads).length,2,'files are uploaded again, the old ones went with the channel');
  assert.equal(w.shown().filter(m=>m.content.endsWith('kalan')).length,1,'other channels are left alone');
  // From here on it is an ordinary transfer: only new messages follow.
  w.history.C1.push(say(100,'U2','sonradan'));await U1.op('#genel','sync');await w.cron(3);
  assert.deepEqual(w.shown().slice(7).map(m=>m.content.split('\n')[1]),['sonradan']);assert.match((await U1.api('events')).events.map(e=>e.text).join('\n'),/#genel · Baştan taşınıyor · önceki turda 5 mesaj taşınmıştı/);
});

test('a transfer that waited for permissions is noticed too, and may start over a second time or be left out',async()=>{
  const w=world(people());channel(w,'C1','genel',[say(1,'U1','bir'),say(2,'U1','iki')]);
  const {U1}=await start(w,['#genel'],['U1']);await w.cron(2);
  w.history.C1.push(say(3,'U2','üç'));await U1.op('#genel','sync');await w.cron(2);assert.deepEqual(state(w,'#genel'),['send','perm']);
  // Taken out of the trash again, it is a stopped transfer that a person continues.
  const gone=remove(w,'genel');await U1.api('lost');gone.back();await U1.api('lost');assert.deepEqual([...state(w,'#genel'),w.move('#genel').run],['send','',0]);await U1.op('#genel','start');await w.cron(1);assert.deepEqual(state(w,'#genel'),['send','perm']);
  for(const round of [2,3]){
    remove(w,'genel');await U1.api('lost');assert.deepEqual(state(w,'#genel'),[round===2?'send':'done','lost']);assert.equal(w.move('#genel').run,0);
    await U1.op('#genel','again');await w.cron(2);
    if(round===2){assert.deepEqual(state(w,'#genel'),['send','perm']);assert.equal(w.shown().length,0,'as before, nobody’s message goes without permission');await (await w.client('U2').login()).allow('#genel');await w.cron(2)}
    assert.deepEqual(w.shown().map(m=>[m.user_id,m.content.split('\n')[1]]),[['1','bir'],['1','iki'],['2','üç']]);assert.equal(JSON.parse(w.move('#genel').roster).round,round);
  }
  remove(w,'genel');await U1.api('lost');assert.equal((await U1.op('#genel','out')).error,undefined,'a channel nobody wants in ClickUp is not nagged about');
  await U1.api('lost');assert.deepEqual(state(w,'#genel'),['out','']);assert.match((await U1.op('#genel','again')).error,/kapsama al/);
});

test('while the ClickUp channel is still there, starting over is refused or goes into it on purpose',async()=>{
  const w=world(people());channel(w,'C1','genel',[say(1,'U1','bir'),say(2,'U2','iki')]);
  const {U1}=await start(w,['#genel']);await w.cron(2);
  const id=w.move('#genel').id,home=w.shown()[0].channel,where=async()=>(await U1.api('place',{id})).state;
  await U1.api('lost');assert.deepEqual(state(w,'#genel'),['done','']);
  assert.equal(await where(),'full');assert.match((await U1.op('#genel','again')).error,/duruyor ve içinde mesaj var/);await w.cron(2);assert.equal(w.shown().length,2);
  // Its messages were deleted by hand: the channel itself is used again.
  w.messages={};assert.equal(await where(),'empty');await U1.op('#genel','again');await w.cron(2);
  assert.deepEqual(w.shown().map(m=>[m.channel,m.content.split('\n')[1]]),[[home,'bir'],[home,'iki']]);
  await U1.op('#genel','again',{force:true});await w.cron(2);assert.deepEqual(w.shown().map(m=>m.channel),[home,home,home,home]);
  // It comes back from the trash before anyone decided.
  const gone=remove(w,'genel');await U1.api('lost');assert.deepEqual(state(w,'#genel'),['done','lost']);gone.back();await U1.api('lost');assert.deepEqual(state(w,'#genel'),['done','']);
});

test('when ClickUp gives no clear answer nothing is claimed, the person decides, and the doubtful channel is not used again',async()=>{
  for(const odd of ['answers by its id','fails by its id','hides its messages']){
    const w=world(people());channel(w,'C1','genel',[say(1,'U1','bir')]);const {U1}=await start(w,['#genel'],['U1']);await w.cron(2);
    const c=Object.values(w.channels)[0],id=w.move('#genel').id,by=await U1.api('place',{id});assert.equal(by.state,'full');
    if(odd!=='hides its messages'){c.type='TRASHED';c.name='in the trash'}
    w.fault=r=>r.method==='GET'&&(odd==='fails by its id'&&r.path.endsWith('/'+c.id)||odd==='hides its messages'&&r.path.endsWith('/messages'))?new Response('x',{status:500}):null;
    await U1.api('lost');assert.deepEqual(state(w,'#genel'),['done',''],odd);
    const {state:at}=await U1.api('place',{id});assert.equal(at,odd==='hides its messages'?'full':'hidden');
    const r=await U1.op('#genel','again');w.fault=null;await w.cron(2);
    if(at==='full'){assert.match(r.error,/duruyor/);continue}
    assert.deepEqual(state(w,'#genel'),['done','']);assert.notEqual(w.shown()[1].channel,c.id,odd);
  }
});

test('starting over in the middle of a run: the old round ends at once, the new one is complete',async()=>{
  const w=world(people());channel(w,'C1','genel',Array.from({length:60},(_,i)=>say(i+1,i%2?'U2':'U1','m'+i,i%7===3?{thread_ts:ts(i)}:{})));
  const {U1}=await start(w,['#genel']);let hit=0;const home=()=>w.shown()[0].channel;
  w.afterPost=async()=>{if(++hit===25)await U1.op('#genel','again',{force:true})};
  await w.cron(4);w.afterPost=null;
  assert.deepEqual(state(w,'#genel'),['done','']);assert.equal(w.move('#genel').stats.ok,60);
  const texts=w.shown().map(m=>m.content.split('\n')[1]);assert.equal(texts.length,85,'25 before, all 60 after');uniq(texts.slice(25));assert.equal(new Set(w.shown().map(m=>m.channel)).size,1);assert.ok(home());
});

test('a start over that is interrupted leaves a paused transfer without gaps',async()=>{
  for(const breakAt of ['mc_replies','mc_items','mc_authors','roster=?'])for(const next of ['again','start']){
    const w=world(people());channel(w,'C1','genel',[say(1,'U1','bir'),say(2,'U2','yanıt',{thread_ts:ts(1)}),say(3,'U1','iki')]);
    const {U1,U2}=await start(w,['#genel']);await w.cron(2);
    // One message is still to go when the channel disappears: a reply in a thread that was read before.
    await U2.api('revoke',{id:(await U2.api('board')).grants.find(g=>g.active).id});w.history.C1.push(say(4,'U2','geç yanıt',{thread_ts:ts(1)}));
    await U1.op('#genel','sync');await w.cron(2);assert.deepEqual(state(w,'#genel'),['send','perm']);assert.equal(w.move('#genel').stats.left,1);
    const gone=remove(w,'genel');await U1.api('lost');await U2.allow('#genel');
    const DB=w.env.DB;w.env.DB={...DB,prepare:sql=>{if(sql.includes(breakAt)&&/^(DELETE|UPDATE mc_moves SET run=1)/.test(sql))throw Error('D1_ERROR: network');return DB.prepare(sql)}};
    assert.match((await U1.op('#genel','again')).error,/Beklenmeyen hata/);w.env.DB=DB;
    assert.deepEqual([w.move('#genel').run,w.move('#genel').code],[0,'paused'],breakAt);assert.equal(w.move('#genel').roster,null);
    // Pressing the button again is all it takes. If the channel came back instead, the old round goes on where it was.
    if(next==='start')gone.back();
    await U1.op('#genel',next);await w.cron(3);assert.deepEqual(w.shown().map(m=>m.content.split('\n')[1]).sort(),['bir','geç yanıt','iki','yanıt'],breakAt+' '+next);assert.deepEqual(state(w,'#genel'),['done','']);
  }
});

test('a private channel: only an answer from one of its members proves that it is gone',async()=>{
  const w=world(people(),{MIGRATION_ADMINS:'u1@example.org,u3@example.org',MIGRATION_OWNER:'u3@example.org'});channel(w,'C1','gizli',[say(1,'U1','sır')],{priv:true});
  const a=await w.client('U1').login(),b=await w.client('U2').login(),boss=await w.client('U3').login();await a.allow('#gizli');await w.cron(1);await a.op('#gizli','start');await w.cron(2);
  const id=w.move('#gizli').id,at=async c=>(await c.api('place',{id})).state;
  // The other administrator cannot see the channel, but the member who allowed it can.
  assert.deepEqual([await at(a),await at(boss)],['full','full']);await boss.api('lost');assert.deepEqual(state(w,'#gizli'),['done','']);
  const gone=remove(w,'gizli');assert.deepEqual([await at(a),await at(boss)],['gone','gone']);
  w.users.U1.cuRevoked=true;assert.equal(await at(boss),'hidden','a member whose login ended knows nothing');w.users.U1.cuRevoked=false;assert.equal(await at(boss),'gone');
  await a.api('revoke',{id:(await a.api('board')).grants.find(g=>g.active).id});assert.equal(await at(boss),'hidden','nobody is left who could know');
  await boss.api('lost');assert.deepEqual(state(w,'#gizli'),['done','']);gone.back();
  assert.match((await b.api('place',{id})).error,/bulunamadı/);assert.match((await b.api('lost')).error,/Yönetici/);assert.match((await b.op('#gizli','again',{force:true})).error,/bulunamadı/);
});

test('permissions that ran out are asked for again, and the new round continues by itself',async()=>{
  const w=world(people());channel(w,'C1','genel',[say(1,'U1','bir'),say(2,'U2','iki')]);await start(w,['#genel']);await w.cron(2);
  remove(w,'genel');clock.t+=8*86400;await w.cron(1);
  const a=await w.client('U1').login(),b=await w.client('U2').login();await a.api('lost');assert.deepEqual(state(w,'#genel'),['done','lost'],'a public channel needs nobody’s permission to be looked for');
  await a.op('#genel','again');await w.cron(2);assert.deepEqual(state(w,'#genel'),['scan','reader']);assert.match(w.move('#genel').flag,/Bir üyesi izin vermeli/);
  assert.deepEqual((await b.api('board')).needs.map(n=>[n.entry.label,n.n]),[['#genel',0]],'everyone whose permission ran out can bring it back');
  await a.allow('#genel');await w.cron(2);assert.deepEqual(state(w,'#genel'),['send','perm']);assert.deepEqual((await b.api('board')).needs.map(n=>n.entry.label),['#genel']);
  await b.allow('#genel');await w.cron(2);assert.deepEqual(state(w,'#genel'),['done','']);assert.equal(w.shown().length,2);
});

test('a name ClickUp keeps for the channel in its trash: the reason is said, and it goes on once the name is free',async()=>{
  const w=world(people());channel(w,'C1','genel',[say(1,'U1','bir')]);const {U1}=await start(w,['#genel'],['U1']);await w.cron(2);
  remove(w,'genel');let taken=true;w.fault=r=>taken&&r.method==='POST'&&r.path.endsWith('/channels')?new Response('{"err":"Channel name already exists"}',{status:400}):null;
  await U1.api('lost');await U1.op('#genel','again');await w.cron(2);
  assert.deepEqual(state(w,'#genel'),['send','target']);assert.match(w.move('#genel').flag,/çöp kutusunda duran bir kanal/);
  taken=false;await w.cron(6);assert.deepEqual(state(w,'#genel'),['done','']);assert.equal(w.shown().length,1);
});

test('what was approved for the old channel does not hold for the next one',async()=>{
  const w=world(people({G:{email:'dis@musteri.com',cu:'9',name:'Müşteri'}}));channel(w,'C1','genel',[say(1,'U1','şirket içi')]);
  w.channels.chG={id:'chG',type:'CHANNEL',name:'genel',visibility:'PUBLIC',members:['1','9']};
  const {U1}=await start(w,['#genel'],['U1']);await w.cron(1);await U1.op('#genel','options',{guests:true});await w.cron(2);assert.equal(w.shown().length,1);
  remove(w,'genel');w.channels.chH={id:'chH',type:'CHANNEL',name:'genel',visibility:'PUBLIC',members:['1','9']};
  w.users.UB={name:'HubSpot',bot:true};w.history.C1.push(say(2,'UB','Alarm'));clock.t+=120;await U1.op('#genel','sync');await w.cron(2);
  await U1.api('lost');assert.deepEqual(state(w,'#genel'),['done','lost']);
  // Other choices may be made before the decision. They start nothing by themselves and hold for the new round.
  await U1.op('#genel','options',{bots:true});await w.cron(1);assert.deepEqual(state(w,'#genel'),['done','lost']);
  await U1.op('#genel','again');await w.cron(2);
  assert.deepEqual(state(w,'#genel'),['send','guests']);assert.equal(w.shown().length,0);assert.deepEqual(JSON.parse(w.move('#genel').opts),{guests:false,bots:true,archived:true,anyway:false});
  w.channels.chH.members=['1'];await w.cron(6);assert.deepEqual(w.shown().map(m=>m.content.split('\n')[1]),['şirket içi','Alarm']);
});

test('a long history is cleared in portions, and only that of the one channel',async()=>{
  const w=world(people());channel(w,'C1','genel',[say(1,'U1','bir')]);channel(w,'C2','satış',[say(1,'U1','iki')]);const {U1}=await start(w,['#genel','#satış'],['U1']);await w.cron(2);
  for(const label of ['#genel','#satış'])w.db.prepare("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<45000) INSERT INTO mc_items(move,ts,root,actor,state) SELECT ?,(1600000000+i)||'.000100','x','U1','ok' FROM n").run(w.move(label).id);
  remove(w,'genel');await U1.api('lost');assert.equal((await U1.op('#genel','again')).error,undefined);
  const rows=label=>w.get('SELECT COUNT(*) n FROM mc_items WHERE move=?',w.move(label).id).n;assert.deepEqual([rows('#genel'),rows('#satış')],[0,45001]);
  await w.cron(2);assert.equal(rows('#genel'),1);assert.equal(w.shown().filter(m=>m.content.endsWith('bir')).length,1);
});

test('channels that 2.8 moved are known by the target it noted, and start over like the others',async()=>{
  const h=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex'),owner={center:2,team:'TABC',dm:'C1',workspace:'123'},w=world(people());
  channel(w,'C1','genel',[say(1,'U1','eskiden gitti'),say(2,'U1','bu da')]);
  w.db.exec('CREATE TABLE sent(k TEXT PRIMARY KEY,state TEXT NOT NULL)');const put=w.db.prepare('INSERT INTO sent VALUES(?,?)');
  put.run(h([owner,ts(1)]),'done');put.run(h([owner,ts(2)]),'done');put.run(h(['route',owner]),'channel:silindi');
  const {U1}=await start(w,['#genel'],['U1']);await w.cron(2);assert.deepEqual(state(w,'#genel'),['done','']);assert.equal(w.shown().length,0);
  await U1.api('lost');assert.deepEqual(state(w,'#genel'),['done','lost']);await U1.op('#genel','again');await w.cron(2);
  assert.deepEqual(w.shown().map(m=>m.content.split('\n')[1]),['eskiden gitti','bu da']);assert.equal(w.get('SELECT state FROM sent WHERE k=?',h([owner,ts(1)])).state,'done','older receipts are left as they were');
});

test('decisions about single messages belong to the round they were made in',async()=>{
  const w=world(people());channel(w,'C1','genel',[say(1,'U1','bir'),say(2,'U1','iki')]);const {U1}=await start(w,['#genel'],['U1']);await w.cron(2);
  remove(w,'genel');await U1.api('lost');let refuse=true;w.fault=r=>refuse&&r.method==='POST'&&/iki$/.test(r.body?.content||'')?new Response('{"err":"x"}',{status:422}):null;
  await U1.op('#genel','again');await w.cron(2);const id=w.move('#genel').id,{rows}=await U1.api('issues',{id});assert.deepEqual(rows.map(r=>r.ts),[ts(2)]);
  refuse=false;await U1.api('resolve',{id,ts:ts(2),how:'retry'});await w.cron(2);assert.deepEqual(w.shown().map(m=>m.content.split('\n')[1]),['bir','iki']);
  // In the new round an answer gets lost, and the list of messages does not settle whether it arrived.
  let lose=true;w.history.C1.push(say(3,'U1','üç'));
  w.fault=r=>lose&&r.method==='POST'&&/üç$/.test(r.body?.content||'')?(lose=false,new Response('x',{status:502})):r.method==='GET'&&r.path.endsWith('/messages')?new Response('{"data":[],"next_cursor":"x"}'):null;
  await U1.op('#genel','sync');await w.cron(4);assert.deepEqual((await U1.api('issues',{id})).rows.map(r=>[r.ts,r.code]),[[ts(3),'unsure']]);
  await U1.api('resolve',{id,ts:ts(3),how:'resend'});await w.cron(2);assert.deepEqual(w.shown().map(m=>m.content.split('\n')[1]),['bir','iki','üç']);assert.equal(w.move('#genel').stats.fix,0);
});

test('the archive of a conversation with someone who left can start over, conversations between people cannot',async()=>{
  const w=world(people());w.slack.D9={id:'D9',members:['U1','UX']};w.history.D9=[say(1,'UX','anahtar kimde?'),say(2,'U1','bende')];
  w.slack.D1={id:'D1',members:['U1','U2']};w.history.D1=[say(1,'U1','selam'),say(2,'U2','merhaba')];w.slack.D0={id:'D0',members:['U1','U1']};w.history.D0=[say(1,'U1','kendime')];
  const a=await w.client('U1').login(),b=await w.client('U2').login(true);await a.api('moveDMs',{...approval,sources:await a.dms()});await w.cron(3);
  const board=async()=>Object.fromEntries((await a.api('board')).dms.map(m=>[m.label,m.vault]));assert.deepEqual(await board(),{Cem:true,Baran:false,'':false});
  for(const label of ['Baran',''])assert.match((await a.op(label,'again',{force:true})).error,/aynı sohbette iki kez görünürdü/);
  const id=w.move('Cem').id;assert.match((await b.api('move',{id,op:'again',confirmed:true})).error,/bulunamadı/);assert.equal((await a.api('place',{id})).state,'full');
  // The first two names are still taken by archives in the trash.
  const seen=[];
  for(const round of [2,3]){
    const old=remove(w,Object.values(w.channels).find(c=>c.type==='CHANNEL').name);seen.push(old.had.map(plain));w.channels['t'+round]={id:'t'+round,type:'TRASHED',name:round===2?'Slack DM · Cem · Ada':'Slack DM · Cem · Ada · D9',visibility:'PRIVATE',members:[]};
    assert.equal((await a.api('place',{id})).state,'gone');await a.op('Cem','again');await w.cron(2);assert.deepEqual(state(w,'Cem'),['done','']);
  }
  const home=Object.values(w.channels).find(c=>c.type==='CHANNEL');assert.deepEqual([home.name,home.visibility,home.members],['Slack DM · Cem · Ada · D9 · 3','PRIVATE',['1']]);
  assert.deepEqual(w.shown().filter(m=>m.channel===home.id).map(plain),seen[0]);
  const source=(await a.dms()).find(x=>x.entry.id==='D9');assert.deepEqual((await a.api('preview',{source,remaining:'all'})).rows.map(r=>r.done),[true,true],'the preview knows the new round');
});

test('looking for deleted channels costs little and never blocks the panel',async()=>{
  const w=world(people());for(let i=1;i<=45;i++)channel(w,'C'+i,'kanal-'+i,[say(1,'U1','x'+i)],{members:['U1']});
  const labels=Array.from({length:45},(_,i)=>'#kanal-'+(i+1)),{U1}=await start(w,labels,['U1']);await w.cron(6);assert.equal(w.get("SELECT COUNT(*) n FROM mc_moves WHERE stage='done'").n,45);
  const calls=async()=>{const n=w.log.length;const r=await U1.api('lost');assert.equal(r.error,undefined);return w.log.slice(n).filter(x=>x.host==='api.clickup.com').length};
  assert.ok(await calls()<=2,'one list is enough while everything is there');
  for(let i=1;i<=45;i++)remove(w,'kanal-'+i);
  assert.ok(await calls()<=32);assert.equal(w.get("SELECT COUNT(*) n FROM mc_moves WHERE code='lost'").n,30);await calls();assert.equal(w.get("SELECT COUNT(*) n FROM mc_moves WHERE code='lost'").n,45);assert.ok(await calls()<=2);
  w.fault=r=>r.host==='api.clickup.com'&&r.path.endsWith('/channels')?new Response('x',{status:503}):null;assert.ok((await U1.api('lost')).error);assert.equal((await U1.api('board')).error,undefined);
});

test('a deleted channel counts as deleted whichever refusal ClickUp chooses for it',async()=>{
  for(const status of [400,401,403,404,410]){
    const w=world(people());channel(w,'C1','genel',[say(1,'U1','bir')]);const {U1}=await start(w,['#genel'],['U1']);await w.cron(2);
    const {id}=remove(w,'genel');w.fault=r=>r.path.endsWith('/'+id)?new Response('{"err":"no"}',{status}):null;
    assert.equal((await U1.api('lost')).error,undefined);assert.deepEqual(state(w,'#genel'),['done','lost'],status);assert.equal((await U1.op('#genel','again')).error,undefined);await w.cron(2);assert.equal(w.shown().length,1);
  }
});

test('when the quota ends in the middle of looking, what is known so far is kept and the rest follows',async()=>{
  const w=world(people());for(let i=1;i<=6;i++)channel(w,'C'+i,'kanal-'+i,[say(1,'U1','x'+i)],{members:['U1']});
  const {U1}=await start(w,Array.from({length:6},(_,i)=>'#kanal-'+(i+1)),['U1']);await w.cron(4);for(let i=1;i<=6;i++)remove(w,'kanal-'+i);
  let n=0;w.fault=r=>r.method==='GET'&&/\/channels\/[^/]+$/.test(r.path)&&++n>4?new Response('{}',{status:429,headers:{'Retry-After':'20'}}):null;
  assert.equal((await U1.api('lost')).error,undefined);assert.equal(w.get("SELECT COUNT(*) n FROM mc_moves WHERE code='lost'").n,4);
  w.fault=null;await U1.api('lost');assert.equal(w.get("SELECT COUNT(*) n FROM mc_moves WHERE code='lost'").n,6);
});
