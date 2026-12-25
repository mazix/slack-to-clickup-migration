// Whole transfers against simulated providers, with the failures that stopped earlier versions.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {world,ts,rich,file,png,clock,approval,site,load,age} from './sim.mjs';

const people=more=>({U1:{email:'u1@example.org',cu:'1',name:'Ada'},U2:{email:'u2@example.org',cu:'2',name:'Baran'},U3:{email:'u3@example.org',cu:'3',name:'Ece'},...more});
const gone={UX:{email:'cem@example.org',name:'Cem',deleted:true}};
const open=(w,history,members=['U1','U2'])=>{w.slack.C1={id:'C1',name:'genel',members};w.history.C1=history};
const secret=(w,history,members=['U1','U2'])=>{w.slack.C1={id:'C1',name:'gizli',priv:true,members};w.history.C1=history};
const say=(n,user,text,extra)=>({ts:ts(n),user,text,...extra});
async function start(w,label='#genel',ids=['U1','U2']){
  const c={};
  for(const id of ids){c[id]=await w.client(id).login();await c[id].allow(label)}
  const first=c.U1||await w.client('U1').login();
  await w.cron(2);
  const r=await first.op(label,'start');assert.equal(r.error,undefined);
  return {...c,U1:first};
}
const bodies=w=>w.texts();
const uniq=list=>assert.equal(new Set(list).size,list.length,'a message was sent twice');

test('a channel moves without a browser: order, real threads, own accounts, archive for people who left',async()=>{
  const w=world(people(gone));
  open(w,[say(1,'U1','konu A'),say(2,'U2','konu B'),say(3,'U2','A yanıtı',{thread_ts:ts(1)}),say(4,'UX','ayrılanın mesajı'),say(5,'U1','son')]);
  const a=await w.client('U1').login(),b=await w.client('U2').login();
  await a.allow('#genel');await w.cron(1);
  const j=(await a.api('board')).channels[0];
  assert.equal(j.code,'ready');
  assert.deepEqual(j.authors.map(x=>[x.name,x.state]).sort(),[['Ada','ok'],['Baran','wait'],['Cem','archive']]);
  await a.op('#genel','start');await w.cron(2);
  assert.equal(w.move('#genel').code,'perm');assert.equal(w.shown().length,0,'nothing may be sent while an author is missing');
  // Baran sees exactly which channel waits for him and approves it. Nobody presses start again.
  const need=(await b.api('board')).needs;assert.deepEqual(need.map(n=>[n.entry.label,n.n]),[['#genel',2]]);
  assert.equal((await b.api('grant',{...approval,source:need[0]})).error,undefined);
  await w.cron(2);
  assert.equal(w.move('#genel').stage,'done');
  const out=w.shown(),top=out.filter(m=>!m.parent);
  assert.deepEqual(top.map(m=>[m.user_id,m.content.split('\n')[1]]),[['1','konu A'],['2','konu B'],['1','ayrılanın mesajı'],['1','son']]);
  assert.match(top[2].content,/^Slack arşivi · Cem · /);
  const reply=out.find(m=>m.parent);assert.equal(reply.parent,top[0].id);assert.equal(reply.user_id,'2');assert.doesNotMatch(reply.content,/Yanıt →/);
});

test('keys, card numbers, serials and multi-line secrets arrive character by character',async()=>{
  const list=['IMEI 490154203237518','4111 1111 1111 1111','TR33 0006 1005 1978 6457 8413 26','AKIAIOSFODNN7EXAMPLE','xoxb-1234-5678-abcDEF','pk_123_ABCDEF','ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    'şifre: p@ss:100:w*rd!_~`#','-----BEGIN RSA PRIVATE KEY-----\nMIIEow==\n-----END RSA PRIVATE KEY-----','DB_URL=postgres://u:p%40@h:5432/x?a=1&b=<2>'];
  const w=world(people()),esc=t=>t.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  open(w,[...list.map((t,i)=>say(i+1,'U1',esc(t))),
    ...list.map((t,i)=>say(i+20,'U1',esc(t),{blocks:rich({type:'text',text:t})})),
    ...list.map((t,i)=>say(i+40,'U1',esc(t),{files:[file(w,'F'+i,'anahtar.txt','text/plain',png)]}))]);
  await start(w,'#genel',['U1']);await w.cron(3);
  assert.equal(w.move('#genel').stage,'done');
  const got=bodies(w);
  for(const t of list)assert.equal(got.filter(x=>x===t||x.startsWith(t+'\n\n[Dosya')).length,3,t);
  assert.equal(Object.keys(w.uploads).length,list.length);
});

test('forwarded messages, app cards and Drive links keep their content; system notices are not losses',async()=>{
  const w=world(people({UB:{name:'HubSpot',bot:true}}));
  open(w,[say(1,'U1','',{attachments:[{is_share:true,author_id:'U2',ts:ts(0),text:'Müşteri 12 Ocak’ta istiyor',files:[file(w,'F1','teklif.pdf','application/pdf',png)]}]}),
    say(2,'U1','plan',{files:[{id:'F2',is_external:true,mode:'external',title:'Bütçe',external_url:'https://docs.google.com/d/1'}]}),
    say(3,'UB','Alarm 1'),say(4,'UB','Alarm 2'),say(5,'U2','bakıyorum',{thread_ts:ts(4)}),say(6,'U1','katıldı',{subtype:'channel_join'}),say(7,'U1','',{files:[{id:'F3',mode:'tombstone'}]})]);
  const {U1}=await start(w);await w.cron(2);
  const text=bodies(w).join('\n');
  assert.match(text,/İletilen mesaj · Baran.*\n> Müşteri 12 Ocak’ta istiyor/);assert.match(text,/Bütçe \(https:\/\/docs\.google\.com\/d\/1\)/);
  assert.equal(Object.values(w.uploads)[0].name,'teklif.pdf');
  assert.match(text,/Alarm 2/,'an app message people replied to is context');assert.doesNotMatch(text,/Alarm 1/);
  const s=w.move('#genel').stats;assert.deepEqual(s.why,{'skip:bot':1,'skip:gone':1,'skip:system':1});assert.equal(s.fix,0);
  // Turning app messages on brings the rest without repeating anything.
  await U1.op('#genel','options',{bots:true});await w.cron(2);
  assert.equal(bodies(w).filter(t=>t==='Alarm 1').length,1);uniq(w.shown().map(m=>m.content));
});

test('a file ClickUp refuses does not hold up the channel, is reported, and can be sent later on its own',async()=>{
  const w=world(people());let refuse=true;
  open(w,[say(1,'U1','bir'),say(2,'U1','çizim ektedir\nrev 2',{files:[file(w,'F1','çizim.step','application/step',png),file(w,'F2','foto.png','image/png',png)]}),say(3,'U2','üç'),say(4,'U2','dört',{files:[file(w,'F3','yok.pdf','application/pdf',png,{gone:true})]})]);
  w.fault=async(r,o)=>refuse&&r.path.endsWith('/attachments')&&o.body.get('attachment').name.endsWith('.step')?new Response('{"err":"Storage limit"}',{status:400}):null;
  const {U1}=await start(w);await w.cron(2);
  assert.equal(w.move('#genel').stage,'done');
  assert.deepEqual(bodies(w).map(t=>t.trim()),['bir','çizim ektedir\nrev 2','![Görsel 1](#attachment#'+Object.values(w.uploads)[0].id+')','üç','dört']);
  const {rows}=await U1.api('issues',{id:w.move('#genel').id});
  assert.deepEqual(rows.map(r=>[r.state,r.code,r.detail]),[['fix','file','çizim.step · ClickUp reddetti'],['fix','file','yok.pdf · Slack’ten indirilemedi']]);
  assert.match(rows[0].link,/^https:\/\/acme\.slack\.com\/archives\/C1\/p1797000002000100$/);
  refuse=false;await U1.op('#genel','retry');await w.cron(2);
  const added=w.shown().slice(5);assert.equal(added.length,1);assert.match(added[0].content,/^Slack · Ada · .* · ekler\n\n\[Dosya 1\]/);
  assert.deepEqual(Object.values(w.uploads).map(u=>u.name).sort(),['foto.png','çizim.step']);
  assert.equal(w.move('#genel').stats.fix,1,'the file missing in Slack stays on the list');
});

test('a canvas becomes a page that opens, a sign-in page is never stored in place of a file, bytes stay as they were',async()=>{
  const w=world(people()),html=()=>new Response('<html>x</html>',{headers:{'content-type':'text/html; charset=utf-8'}}),bytes=crypto.getRandomValues(new Uint8Array(60000));
  open(w,[say(1,'U1','notlar',{files:[file(w,'F1','Toplantı notları','application/vnd.slack-docs',png,{mode:'quip',filetype:'quip'})]}),say(2,'U1','teklif',{files:[file(w,'F2','teklif.pdf','application/pdf',png)]}),say(3,'U1','kayıt',{files:[file(w,'F3','ham.bin','application/octet-stream',bytes)]})]);
  w.fault=r=>r.host==='files.slack.com'&&!r.path.includes('F3')?html():null;
  const {U1}=await start(w,'#genel',['U1']);await w.cron(2);
  assert.deepEqual(Object.values(w.uploads).map(u=>[u.name,u.type]),[['Toplantı notları.html','text/html'],['ham.bin','application/octet-stream']]);
  assert.deepEqual(Object.values(w.uploads)[1].bytes,bytes);
  assert.deepEqual((await U1.api('issues',{id:w.move('#genel').id})).rows.map(r=>r.detail),['teklif.pdf · Slack’te erişilemiyor']);
});

test('one refused message is set aside, eight in a row stop the run for a person to look',async()=>{
  const w=world(people());
  open(w,[say(1,'U1','bir'),say(2,'U1','reddedilen'),say(3,'U2','üç'),...Array.from({length:12},(_,i)=>say(10+i,'U1','kötü '+i))]);
  w.fault=r=>r.method==='POST'&&/reddedilen|kötü/.test(r.body?.content||'')?new Response('{"err":"Invalid content"}',{status:422}):null;
  const {U1}=await start(w);await w.cron(3);
  const m=w.move('#genel');assert.equal(m.code,'breaker');assert.equal(m.run,0);assert.deepEqual(bodies(w),['bir','üç']);
  assert.equal(w.get("SELECT COUNT(*) n FROM mc_items WHERE state='fix'").n,9);
  assert.equal(w.get("SELECT COUNT(*) n FROM sent WHERE state LIKE 'sending%'").n,0,'a certain refusal must not leave a claim behind');
  w.fault=null;await U1.op('#genel','retry');await w.cron(2);
  assert.equal(bodies(w).length,15);uniq(bodies(w));assert.equal(w.move('#genel').stats.fix,0);
});

test('a lost answer is looked up: delivered messages are adopted, missing ones are sent once more',async()=>{
  const w=world(people());
  open(w,[say(1,'U1','ulaştı'),say(2,'U1','ulaşmadı'),say(3,'U2','yanıt',{thread_ts:ts(1)}),say(4,'U1','dosya',{files:[file(w,'F1','a.png','image/png',png)]}),say(5,'U2','son')]);
  const seen=new Set(),once=k=>!seen.has(k)&&seen.add(k);
  w.afterPost=m=>/\nulaştı$|\nyanıt$|\ndosya/.test(m.content)&&once(m.content)?new Response('bad gateway',{status:502}):null;
  w.fault=r=>r.method==='POST'&&/ulaşmadı$/.test(r.body?.content||'')&&once('x')?new Response('x',{status:504}):null;
  await start(w);await w.cron(8);
  assert.equal(w.move('#genel').stage,'done');assert.equal(w.move('#genel').stats.fix,0);
  assert.equal(w.shown().length,5);uniq(w.shown().map(m=>m.content));
  assert.deepEqual(w.shown().filter(m=>!m.parent).map(m=>m.content.split('\n')[1]),['ulaştı','ulaşmadı','dosya','son'],'order survives the retries');
});

test('an answer that only names the message is enough, so reading back does not eat the quota',async()=>{
  const w=world(people());open(w,Array.from({length:60},(_,i)=>say(i+1,'U1','m'+i)));
  w.afterPost=m=>new Response(JSON.stringify({data:{id:m.id}}),{status:201});await start(w,'#genel',['U1']);await w.cron(2);
  assert.equal(w.move('#genel').stage,'done');assert.equal(w.move('#genel').stats.look,0);assert.equal(bodies(w).length,60);
  assert.ok(w.log.filter(r=>r.method==='GET'&&/chat\/messages\/[^/]+$/.test(r.path)).length<=9);
});

test('timeouts and outages on reads pass by themselves',async()=>{
  const w=world(people());let n=0;
  open(w,Array.from({length:30},(_,i)=>say(i+1,i%2?'U2':'U1','m'+i)));
  await start(w);
  w.fault=r=>++n%9===0&&r.method==='GET'?new Response('x',{status:503}):n%13===0&&r.method==='GET'?Promise.reject(Object.assign(new Error('t'),{name:'TimeoutError'})):null;
  await w.cron(60);
  assert.equal(w.move('#genel').stage,'done');assert.equal(bodies(w).length,30);uniq(bodies(w));
});

test('1,200 messages at 100 requests per minute: no loss, no duplicate, inside the platform limits',async()=>{
  const w=world(people());w.limit=100;w.latency=.3;
  open(w,Array.from({length:1200},(_,i)=>say(i+1,'U'+(i%3+1),'m'+i,i%10===5?{thread_ts:ts(i-4)}:{})),['U1','U2','U3']);
  await start(w,'#genel',['U1','U2','U3']);
  let minutes=0;while(w.move('#genel').stage!=='done'&&minutes<60){await w.cron(1);minutes++}
  assert.equal(w.move('#genel').stage,'done');assert.equal(bodies(w).length,1200);uniq(bodies(w));
  assert.ok(minutes<15,'took '+minutes+' minutes');
  const denied=w.log.filter((r,i)=>r.method==='POST'&&r.path.includes('/messages')).length-1200;
  assert.ok(denied<40,'the quota headers should prevent most refusals, saw '+denied);
  assert.deepEqual(w.shown().filter(m=>!m.parent).map(m=>Number(m.content.split('\nm')[1])),[...Array(1200).keys()].filter(i=>i%10!==5));
});

test('waiting conversations leave the quota alone, and a permission wakes only what waits for it',async()=>{
  const crowd=Object.fromEntries(Array.from({length:30},(_,i)=>['U'+(i+1),{email:'u'+(i+1)+'@example.org',cu:String(i+1),name:'Kişi '+(i+1)}])),w=world(crowd);
  for(let k=2;k<=30;k++){w.slack['D'+k]={id:'D'+k,members:['U1','U'+k]};w.history['D'+k]=[say(k,'U'+k,'soru '+k)]}
  open(w,Array.from({length:120},(_,i)=>say(100+i,'U1','m'+i)),['U1']);
  const a=await w.client('U1').login(),b=await w.client('U7').login();
  await a.api('moveDMs',{...approval,sources:await a.dms()});await a.allow('#genel');await w.cron(3);
  assert.equal(w.get("SELECT COUNT(*) n FROM mc_moves WHERE code='perm'").n,29);
  const calls=async minutes=>{const n=w.log.length;await w.cron(minutes);return w.log.length-n};
  assert.ok(await calls(20)<10,'nobody is asked every minute whether something changed');
  await b.api('grantDM',approval);const woken=await calls(1);assert.ok(woken<20,'only one of 29 conversations is opened, saw '+woken+' requests');
  assert.deepEqual(w.texts(),['soru 7']);
  await a.op('#genel','start');await w.cron(2);assert.equal(w.move('#genel').stage,'done','work that can go on comes first');
});

test('private channel: nobody outside the Slack channel can be in the target',async()=>{
  const w=world(people({U4:{email:'u4@example.org',cu:'4',name:'Deniz'}}));
  secret(w,[say(1,'U1','özel bir'),say(2,'U2','özel iki'),say(3,'U4','kanaldan ayrılmış biri')]);
  w.channels.chX={id:'chX',type:'CHANNEL',name:'gizli',visibility:'PRIVATE',members:['1','2','3']};
  const {U1}=await start(w,'#gizli');await w.cron(2);
  let m=w.move('#gizli');assert.equal(m.code,'members');assert.match(m.flag,/Ece/);assert.equal(w.shown().length,0);
  // Once the extra account is gone the transfer continues by itself.
  w.channels.chX.members=['1','2'];await w.cron(7);
  assert.equal(w.move('#gizli').stage,'done');
  assert.deepEqual(w.shown().map(x=>[x.user_id,x.content.split(' · ')[0]]),[['1','Slack'],['2','Slack'],['1','Slack arşivi']]);
  assert.deepEqual(w.channels.chX.members,['1','2'],'a former member is archived, never added');
});

test('a new private channel gets exactly the current members, a wrong visibility is never used',async()=>{
  const w=world(people());secret(w,[say(1,'U1','x')],['U1','U2']);
  w.channels.chP={id:'chP',type:'CHANNEL',name:'gizli',visibility:'PUBLIC',members:['1']};
  const {U1}=await start(w,'#gizli');await w.cron(2);
  assert.equal(w.move('#gizli').code,'target');assert.equal(w.shown().length,0);
  delete w.channels.chP;await w.cron(6);
  const c=Object.values(w.channels)[0];assert.equal(c.visibility,'PRIVATE');assert.deepEqual([...c.members].sort(),['1','2']);assert.equal(w.shown().length,1);
});

test('outside guests in a public target stop the transfer until the owner decides',async()=>{
  const w=world(people({G:{email:'dis@musteri.com',cu:'9',name:'Müşteri'}}));
  open(w,[say(1,'U1','şirket içi')]);
  w.channels.chG={id:'chG',type:'CHANNEL',name:'genel',visibility:'PUBLIC',members:['1','9']};
  const {U1}=await start(w,'#genel',['U1']);await w.cron(2);
  assert.equal(w.move('#genel').code,'guests');assert.match(w.move('#genel').flag,/Müşteri/);assert.equal(w.shown().length,0);
  w.env.MIGRATION_ADMINS='u1@example.org,u2@example.org';w.env.MIGRATION_OWNER='u1@example.org';
  assert.match((await (await w.client('U2').login()).op('#genel','options',{guests:true})).error,/yalnızca geçiş sorumlusu/);
  await U1.op('#genel','options',{guests:true});await w.cron(2);assert.equal(w.shown().length,1);
});

test('direct messages stay between the two people, each writing from their own account',async()=>{
  const w=world(people());
  w.slack.D1={id:'D1',members:['U1','U2']};w.history.D1=[say(1,'U1','selam'),say(2,'U2','şifre xoxb-9-9-abc'),say(3,'U1','tamam',{thread_ts:ts(2)})];
  const a=await w.client('U1').login(),b=await w.client('U2').login(),e=await w.client('U3').login();
  const src=(await a.dms()).find(x=>x.entry.id==='D1');assert.equal(src.status,'wait');
  assert.equal((await a.api('moveDMs',{...approval,sources:[src]})).count,1);
  await w.cron(2);assert.equal(w.move('Baran').code,'perm');assert.equal(w.shown().length,0);
  await b.api('grantDM',approval);await w.cron(1);
  assert.equal(w.move('Baran').stage,'done');
  assert.deepEqual(w.shown().map(m=>m.user_id),['1','2','1']);
  const c=Object.values(w.channels);assert.equal(c.length,1);assert.deepEqual([c[0].type,c[0].members],['DM',['1','2']]);
  // Nobody else learns about it: not a colleague, not the administrator's channel list or log.
  assert.deepEqual((await e.api('board')).dms,[]);assert.deepEqual((await b.api('board')).dms,[]);
  const boss=await a.api('events');assert.ok(!JSON.stringify(boss.events).includes('Baran ·')&&!JSON.stringify(boss.events).includes('xoxb'));
  const foreign=await e.api('issues',{id:w.move('Baran').id});assert.match(foreign.error,/bulunamadı/);
  assert.match((await e.api('move',{id:w.move('Baran').id,op:'sync'})).error,/bulunamadı/);
  assert.ok((await e.api('preview',{source:src,remaining:'all'})).error,'a signed choice only works in the session that listed it');
});

test('without the other side’s permission a person can still archive the conversation from their own account',async()=>{
  const w=world(people());w.slack.D1={id:'D1',members:['U1','U2']};w.history.D1=[say(1,'U1','a'),say(2,'U2','b')];
  const a=await w.client('U1').login(),src=(await a.dms()).find(x=>x.entry.id==='D1');
  await a.api('moveDMs',{...approval,sources:[src],archive:true});await w.cron(2);
  assert.deepEqual(w.shown().map(m=>[m.user_id,m.content.split(' · ').slice(0,2).join(' · ')]),[['1','Slack · Ada'],['1','Slack arşivi · Baran']]);
  assert.deepEqual(Object.values(w.channels)[0].members,['1','2']);
});

test('a permission to move conversations never turns into a channel, not even when the database fails while an instance starts',async()=>{
  const w=world(people());w.slack.D1={id:'D1',members:['U1','U2']};w.history.D1=[1,2,3].map(i=>({ts:ts(i),user:'U'+(i%2+1),text:'m'+i}));
  const a=await w.client('U1').login(true);await w.client('U2').login(true);
  await a.api('moveDMs',{...approval,sources:(await a.dms()).filter(x=>!x.entry.self)});await w.cron(3);
  const DB=w.env.DB,rows=()=>w.all('SELECT kind,source,stage FROM mc_moves ORDER BY kind'),only=[{kind:'dm',source:'D1',stage:'done'}];
  // Every instance of the Worker has a database object of its own and looks at the schema once.
  const instance=(fails=0)=>{w.env.DB={...DB,prepare:sql=>/SELECT k,v FROM mc_meta/.test(sql)&&fails-->0?{all:async()=>{throw Error('D1_ERROR: Network connection lost.')}}:DB.prepare(sql)}};
  instance(1);assert.equal((await a.api('status')).ready,true,'one failure passes unnoticed');assert.deepEqual(rows(),only);
  instance(2);assert.match((await a.api('status')).error,/Yeniden dene/);assert.equal((await a.api('status')).ready,true,'the next request looks again');await w.cron(3);assert.deepEqual(rows(),only);
  // The same setup runs when a database comes back to an older schema.
  w.db.exec("UPDATE mc_meta SET v='2' WHERE k='schema'");instance();await a.api('status');assert.deepEqual(rows(),only);
  // Releases up to 3.2.2 could leave such a channel behind. It waits for a permission nobody can give, and people are asked for it.
  const {space}=w.get('SELECT space FROM mc_moves');
  w.db.prepare("INSERT INTO mc_moves(id,space,kind,source,label,priv,code,created,updated) VALUES(?,?,'channel','dm','DM',1,'reader',1,1)").run('d'.repeat(32),space);
  w.db.exec("DELETE FROM mc_meta WHERE k='undm'");w.db.exec("UPDATE mc_jobs SET flag='expired',secret=NULL WHERE source='dm'");
  let b=await a.api('board');assert.deepEqual([b.channels.map(m=>m.label),b.needs.map(n=>n.entry.label)],[['DM'],['DM']]);
  instance();b=await a.api('board');assert.deepEqual([b.channels.length,b.needs.length,b.dms.length],[0,0,1]);assert.deepEqual(rows(),only);
});
test('a conversation with someone who left goes to a channel only its owner can see',async()=>{
  const w=world(people(gone));
  w.slack.D9={id:'D9',members:['U1','UX']};w.history.D9=[say(1,'UX','anahtar kimde?'),say(2,'U1','bende')];
  w.slack.G1={id:'G1',members:['U1','U2','UX']};w.history.G1=[say(1,'UX','grup eski'),say(2,'U2','grup iki')];
  w.slack.D0={id:'D0',members:['U1','U1']};w.history.D0=[say(1,'U1','kendime not')];
  const a=await w.client('U1').login(),b=await w.client('U2').login(true);
  const list=await a.dms();assert.deepEqual(list.map(x=>[x.entry.id,x.status]),[['D0','self'],['D9','vault'],['G1','ready']]);
  await a.api('moveDMs',{...approval,sources:list});await w.cron(3);
  for(const label of ['Cem',''])assert.equal(w.move(label).stage,'done',w.move(label).flag);
  const by=id=>w.shown().filter(m=>m.channel===id),vault=Object.values(w.channels).find(c=>c.type==='CHANNEL');
  assert.deepEqual([vault.visibility,vault.members],['PRIVATE',['1']]);assert.match(vault.name,/^Slack DM · Cem · Ada$/);
  assert.deepEqual(by(vault.id).map(m=>m.content.split(' · ')[0]),['Slack arşivi','Slack']);
  const pair=Object.values(w.channels).find(c=>JSON.stringify(c.members)==='["1","2"]');
  assert.deepEqual(by(pair.id).map(m=>[m.user_id,m.content.split('\n')[1]]),[['1','grup eski'],['2','grup iki']]);
  assert.match(by(pair.id)[0].content,/grup: /);
  const self=Object.values(w.channels).find(c=>JSON.stringify(c.members)==='["1"]'&&c.type==='DM');assert.equal(by(self.id)[0].content,'kendime not');
});

test('someone leaves in the middle: the rest follows into the same conversation, and the preview still knows what moved',async()=>{
  for(const cleared of [false,true]){
    const w=world(people());
    w.slack.D1={id:'D1',members:['U1','U2']};w.history.D1=[say(1,'U1','bir'),say(2,'U2','iki')];
    w.slack.G1={id:'G1',members:['U1','U2','U3']};w.history.G1=[say(1,'U3','grup bir'),say(2,'U2','grup iki')];
    const a=await w.client('U1').login();for(const id of ['U2','U3'])await w.client(id).login(true);
    await a.api('moveDMs',{...approval,sources:await a.dms()});await w.cron(2);
    assert.equal(w.shown().length,4);const places=Object.keys(w.channels).length;
    w.history.D1.push(say(3,'U2','veda'),say(4,'U1','güle güle'));w.history.G1.push(say(3,'U2','grup veda'),say(4,'U3','grup son'));
    w.users.U2.deleted=true;
    if(cleared){w.users.U2.noClickUp=true;for(const c of Object.values(w.channels))c.members=c.members.filter(x=>x!=='2')}
    clock.t+=120;for(const m of w.all('SELECT id FROM mc_moves'))await a.api('move',{id:m.id,op:'sync'});
    await w.cron(3);
    assert.equal(w.shown().length,8,JSON.stringify(w.all('SELECT flag FROM mc_moves')));uniq(w.shown().map(m=>m.channel+m.content));assert.equal(Object.keys(w.channels).length,places,'no second conversation');
    const source=(await a.dms()).find(x=>x.entry.id==='D1');
    assert.deepEqual((await a.api('preview',{source,remaining:'all'})).rows.map(r=>r.done),[true,true,true,true]);
    // Somebody new in the ClickUp conversation still stops everything.
    w.channels[w.shown()[0].channel].members.push('3','9');w.history.D1.push(say(9,'U1','sır'));w.history.G1.push(say(9,'U1','sır'));
    for(const m of w.all('SELECT id FROM mc_moves'))await a.api('move',{id:m.id,op:'sync'});
    await w.cron(2);assert.equal(w.shown().filter(m=>m.channel===w.shown()[0].channel).length,4);assert.ok(w.all('SELECT code FROM mc_moves').some(m=>m.code==='members'));
  }
});

test('a private conversation deleted in ClickUp is opened again for what is still missing',async()=>{
  const w=world(people());w.slack.D1={id:'D1',members:['U1','U2']};w.history.D1=[say(1,'U1','bir'),say(2,'U1','iki',{thread_ts:ts(1)})];
  const a=await w.client('U1').login();await w.client('U2').login(true);
  await a.api('moveDMs',{...approval,sources:await a.dms()});await w.cron(1);assert.equal(w.shown().length,2);
  const old=w.shown()[0].channel;delete w.channels[old];w.messages={};
  w.history.D1.push(say(3,'U2','üç',{thread_ts:ts(1)}));await a.api('move',{id:w.move('Baran').id,op:'sync'});await w.cron(2);
  assert.equal(w.move('Baran').stage,'done',w.move('Baran').flag);assert.deepEqual(w.shown().map(m=>[m.user_id,m.content.split('\n')[1]]),[['2','üç']]);
  assert.deepEqual(w.channels[w.shown()[0].channel].members,['1','2']);assert.match(w.shown()[0].content,/Yanıt →/,'its parent is gone, so it says what it answers');
});

test('an account opened after the scan: its owner is asked, and the lists name them as waiting',async()=>{
  const w=world(people());w.users.U2.noClickUp=true;open(w,[say(1,'U1','a'),say(2,'U2','b')]);
  w.slack.C2={id:'C2',name:'gizli',priv:true,members:['U1','U2']};w.history.C2=[say(1,'U1','a'),say(2,'U2','b')];
  const a=await w.client('U1').login();await a.allow('#genel','#gizli');await w.cron(1);
  const lists=async()=>(await a.api('board')).channels.map(c=>c.authors.map(x=>x.name+' '+x.state).sort().join());
  assert.deepEqual(await lists(),['Ada ok,Baran archive','Ada ok,Baran archive']);
  w.users.U2.noClickUp=false;clock.t+=120;const b=await w.client('U2').login(),asked=async()=>(await b.api('board')).needs.map(n=>n.entry.label);
  assert.deepEqual(await asked(),['#genel']);await a.op('#gizli','start');await w.cron(1);assert.deepEqual(await asked(),['#genel','#gizli']);
  assert.deepEqual(await lists(),['Ada ok,Baran wait','Ada ok,Baran wait']);
});

test('pausing and withdrawing a permission take effect before the next message',async()=>{
  const w=world(people());open(w,Array.from({length:40},(_,i)=>say(i+1,i%2?'U2':'U1','m'+i)));
  const {U1,U2}=await start(w);let hit=0;
  w.afterPost=async()=>{if(++hit===7)await U2.api('revoke',{id:(await U2.api('board')).grants.find(g=>g.active).id})};
  await w.cron(1);
  const n=w.shown().filter(m=>m.user_id==='2').length;assert.equal(n,3,'no message from Baran after the withdrawal');
  assert.equal(w.move('#genel').code,'perm');
  hit=100;await U2.allow('#genel');
  w.afterPost=async()=>{if(++hit===105)await U1.op('#genel','pause')};
  const before=w.shown().length;await w.cron(1);assert.equal(w.shown().length-before,5);
  await w.cron(3);assert.equal(w.shown().length-before,5,'a paused channel stays paused');
  w.afterPost=null;await U1.op('#genel','start');await w.cron(2);assert.equal(bodies(w).length,40);uniq(bodies(w));
});

test('browser, cron and both participants at once never duplicate a message',async()=>{
  const w=world(people());open(w,Array.from({length:60},(_,i)=>say(i+1,i%2?'U2':'U1','k'+i)));
  w.slack.D1={id:'D1',members:['U1','U2']};w.history.D1=Array.from({length:40},(_,i)=>say(i+1,i%2?'U2':'U1','d'+i));
  const {U1,U2}=await start(w);
  for(const c of [U1,U2]){await c.api('grantDM',approval);await c.api('moveDMs',{...approval,sources:(await c.dms()).filter(x=>x.entry.id==='D1')})}
  for(let i=0;i<6;i++){await Promise.all([U1.api('tick'),U2.api('tick'),w.cron(1),U1.api('tick'),U2.api('tick')])}
  await w.cron(6);
  assert.deepEqual(w.all('SELECT DISTINCT stage FROM mc_moves').map(x=>x.stage),['done']);
  assert.equal(bodies(w).length,100);uniq(bodies(w));assert.equal(Object.keys(w.channels).length,2);
});

test('messages written later are picked up by a new scan, including replies in old threads',async()=>{
  const w=world(people());open(w,[say(1,'U1','bir'),say(2,'U2','iki'),say(3,'U2','ilk yanıt',{thread_ts:ts(1)})]);
  const {U1}=await start(w);await w.cron(2);assert.equal(w.shown().length,3);
  w.history.C1.push(say(100,'U2','sonradan'),say(101,'U1','geç yanıt',{thread_ts:ts(1)}));
  const reads=()=>w.log.filter(r=>r.path.endsWith('conversations.replies')).length,n=reads();
  await U1.op('#genel','sync');await w.cron(3);
  assert.equal(w.move('#genel').stage,'done');assert.deepEqual(bodies(w).slice(3).sort(),['geç yanıt','sonradan']);uniq(bodies(w));
  assert.equal(w.shown().find(m=>/geç yanıt/.test(m.content)).parent,w.shown()[0].id);assert.ok(reads()-n<=2,'unchanged threads are not read again');
});

// Written right now. The number keeps several of them apart.
const fresh=(user,text,n=1,extra)=>({ts:Math.floor(clock.t)+'.'+String(n).padStart(6,'0'),user,text,...extra});
const pages=w=>w.log.filter(r=>r.path.endsWith('conversations.history')&&!r.q.oldest);

test('a transfer is done when Slack has nothing more, not when the list from its scan is empty',async()=>{
  const w=world(people());open(w,[say(1,'U1','bir'),say(2,'U2','iki')],['U1','U2','U3']);
  const a=await w.client('U1').login(),b=await w.client('U2').login(),e=await w.client('U3').login();await a.allow('#genel');await b.allow('#genel');await w.cron(1);assert.equal(w.move('#genel').code,'ready');
  clock.t+=2*86400;w.history.C1.push(fresh('U1','iki gün sonra'),fresh('U2','geç yanıt',2,{thread_ts:ts(1)}),fresh('U3','izni olmayan',3));
  await a.op('#genel','start');await w.cron(2);
  // Everything that was known has moved. Ece wrote in the meantime, so the channel asks for her instead of calling itself done.
  assert.deepEqual([w.move('#genel').stage,w.move('#genel').code],['send','perm']);assert.match(w.move('#genel').flag,/Ece/);assert.deepEqual(bodies(w),['bir','iki']);
  assert.deepEqual((await a.api('board')).channels[0].authors.map(x=>[x.name,x.n,x.state]).sort(),[['Ada',1,'ok'],['Baran',1,'ok'],['Ece',1,'wait']]);
  await e.allow('#genel');await w.cron(1);
  assert.equal(w.move('#genel').stage,'done');assert.deepEqual(bodies(w).sort(),['bir','geç yanıt','iki','iki gün sonra','izni olmayan']);assert.equal(w.shown().find(m=>/geç yanıt/.test(m.content)).parent,w.shown()[0].id);
});

test('the last look costs one scan and ends, although people keep writing',async()=>{
  const w=world(people());open(w,Array.from({length:240},(_,i)=>say(i+1,'U1','m'+i)));w.limit=100;
  const {U1}=await start(w,'#genel',['U1']);w.log.length=0;let n=0;
  w.afterPost=()=>{if(++n%40===0)w.history.C1.push(fresh('U1','yeni'+n,n))};
  await w.cron(6);assert.equal(w.move('#genel').stage,'done');assert.equal(bodies(w).length,246);uniq(bodies(w));
  assert.equal(pages(w).length,2,'two pages, read once');
  // Asked again right away there is nothing to look at twice.
  w.afterPost=null;w.log.length=0;await U1.op('#genel','sync');await w.cron(1);assert.equal(pages(w).length,2);assert.equal(w.move('#genel').stage,'done');
});

test('an interrupted scan begins again at the top, where new messages may have come in',async()=>{
  for(const way of ['paused','without a reader','chosen again']){
    // Hundreds of notices that stay in Slack and one message: sending is over at once, so only the scan itself can find the later one.
    const w=world(people()),old=[...Array.from({length:900},(_,i)=>say(i+1,'U1','',{subtype:'channel_join'})),say(901,'U1','bir')],talk=way==='chosen again',label=talk?'Baran':'#genel';
    open(w,[...old]);w.slack.D1={id:'D1',members:['U1','U2']};w.history.D1=[...old];const a=await w.client('U1').login(),choose=async()=>a.api('moveDMs',{...approval,sources:await a.dms()});
    let n=0;w.fault=r=>r.path.endsWith('conversations.history')&&++n>3?new Response('{"ok":false,"error":"ratelimited"}',{status:429,headers:{'Retry-After':'70'}}):null;
    await(talk?choose():a.allow(label));await w.cron(1);assert.deepEqual([w.move(label).stage,w.move(label).marker],['scan','n600']);
    if(way==='without a reader')await a.api('revoke',{id:(await a.api('board')).grants[0].id});else await a.op(label,'pause');
    await w.cron(3);clock.t+=3*86400;w.fault=null;w.history[talk?'D1':'C1'].push(fresh('U1','hafta sonu'));
    if(way==='paused')await a.op(label,'start');else if(talk)await choose();else{assert.equal(w.move(label).code,'reader');await a.allow(label)}
    await w.cron(2);
    if(way==='without a reader')assert.deepEqual([w.move(label).code,w.move(label).stats.left],['ready',2]);
    else{assert.equal(w.move(label).stage,'done');assert.deepEqual(bodies(w),['bir','hafta sonu'],way)}
  }
});

test('a list that is seconds old is enough, and a last look nobody can take waits without open messages',async()=>{
  const w=world(people());open(w,[say(1,'U1','bir')]);w.slack.C2={id:'C2',name:'satış',members:['U1']};w.history.C2=[say(1,'U1','iki')];
  const a=await w.client('U1').login(),show=l=>{const m=w.move(l);return [m.stage,m.code,m.stats.left]},authors=async()=>(await a.api('board')).channels.find(c=>c.label==='#satış').authors.map(x=>[x.name,x.n]);
  await a.allow('#genel');await a.api('tick');assert.deepEqual(show('#genel'),['send','ready',1]);await a.op('#genel','start');await a.api('tick');assert.deepEqual(show('#genel'),['done','',0]);assert.equal(pages(w).length,1);
  // Here the last message takes a while, and the permission ends right after it.
  await a.allow('#satış');await w.cron(1);assert.deepEqual(await authors(),[['Ada',1]]);const {id}=(await a.api('board')).grants.find(g=>g.label==='#satış');w.afterPost=async()=>{clock.t+=90;await a.api('revoke',{id})};
  await a.op('#satış','start');await w.cron(2);assert.deepEqual(show('#satış'),['scan','reader',0]);assert.deepEqual(await authors(),[]);assert.deepEqual((await a.api('board')).needs,[],'whoever withdrew a permission is not asked for it');
  w.afterPost=null;await a.allow('#satış');await w.cron(1);assert.deepEqual(show('#satış'),['done','',0]);assert.deepEqual(bodies(w),['bir','iki']);
});

test('a channel that had nothing to move still waits for its start when something comes in',async()=>{
  const w=world(people());open(w,[]);const a=await w.client('U1').login();await a.allow('#genel');await w.cron(1);assert.equal(w.move('#genel').stage,'done');
  w.history.C1.push(fresh('U1','ilk'));await a.op('#genel','sync');await w.cron(2);assert.equal(w.move('#genel').code,'ready');assert.equal(w.shown().length,0);
  await a.op('#genel','start');await w.cron(1);assert.equal(w.move('#genel').stage,'done');w.history.C1.push(fresh('U1','ikinci',2));await a.op('#genel','sync');await w.cron(1);assert.deepEqual(bodies(w),['ilk','ikinci']);
});

test('a long message is split without losing a character',async()=>{
  const w=world(people()),long=Array.from({length:900},(_,i)=>'satır '+i+' '+'x'.repeat(40)).join('\n');
  open(w,[say(1,'U1',long),say(2,'U1','sonra')]);
  let cut=true;w.afterPost=m=>/2\/2/.test(m.content)&&cut?(cut=false,new Response('x',{status:502})):null;
  await start(w,'#genel',['U1']);await w.cron(4);
  assert.equal(w.shown().length,3);assert.equal(bodies(w).slice(0,2).join('\n'),long);assert.match(w.shown()[0].content,/ · 1\/2\n/);
});

test('the administrator can map a channel to another name, but not to another visibility or after the start',async()=>{
  const w=world(people());open(w,[say(1,'U1','x'),say(2,'U1','y')]);
  w.channels.a={id:'a',type:'CHANNEL',name:'Sohbet',visibility:'PUBLIC',members:['1','2']};w.channels.b={id:'b',type:'CHANNEL',name:'Kapalı',visibility:'PRIVATE',members:['1']};
  const a=await w.client('U1').login();await a.allow('#genel');await w.cron(1);
  const id=w.move('#genel').id,{targets}=await a.api('targets',{id});assert.deepEqual(targets.map(t=>t.label),['Sohbet']);
  await a.op('#genel','target',{target:'b',name:'Kapalı'});await a.op('#genel','start');await w.cron(1);
  assert.equal(w.move('#genel').code,'target');assert.equal(w.shown().length,0);
  await a.op('#genel','target',{target:'a',name:'Sohbet'});await w.cron(2);
  assert.deepEqual(w.shown().map(m=>m.channel),['a','a']);
  assert.match((await a.op('#genel','target',{target:'b',name:'Kapalı'})).error,/hedef değiştirilemez/);
});

test('other administrators do not learn the names of private ClickUp channels they are not in',async()=>{
  const w=world(people(),{MIGRATION_ADMINS:'u1@example.org,u2@example.org',MIGRATION_OWNER:'u1@example.org'});secret(w,[say(1,'U3','x')],['U3']);
  for(const [id,name] of [['p1','Ece özel'],['p2','Gizli']])w.channels[id]={id,type:'CHANNEL',name,visibility:'PRIVATE',members:['3']};
  const a=await w.client('U1').login(),b=await w.client('U2').login();await (await w.client('U3').login()).allow('#gizli');await w.cron(1);
  const id=w.move('#gizli').id,seen=async c=>(await c.api('targets',{id})).targets.map(t=>t.label);
  assert.deepEqual(await seen(a),['Ece özel','Gizli']);assert.deepEqual(await seen(b),['Gizli']);
});

test('views across people belong to one owner; other administrators run channels only',async()=>{
  const w=world(people(),{MIGRATION_ADMINS:'u1@example.org, u2@example.org'});open(w,[say(1,'U1','x')]);
  const a=await w.client('U1').login(),b=await w.client('U2').login(),e=await w.client('U3').login();await a.allow('#genel');await w.cron(1);
  const id=w.move('#genel').id;
  for(const action of ['people','events','coverage'])for(const c of [a,b,e])assert.match((await c.api(action)).error,/yalnızca geçiş sorumlusuna/);
  assert.equal((await a.api('board')).ownerSet,false);
  w.env.MIGRATION_OWNER='u1@example.org';
  assert.equal((await a.api('people')).people.length,3);assert.match((await b.api('people')).error,/geçiş sorumlusuna/);
  assert.match((await b.api('issues',{id})).error,/bulunamadı/);assert.equal((await b.api('board')).channels.length,1);assert.equal((await e.api('board')).channels.length,0);
  assert.match((await e.op('#genel','start')).error,/bulunamadı/);
  assert.equal((await e.api('tick')).worked,false);
  // Someone who was removed from ClickUp keeps a valid cookie but not the panel.
  w.users.U1.outOfWorkspace=true;clock.t+=400;assert.match((await a.api('people')).error,/üyeliğin doğrulanamadı/);
});

test('the panel keeps answering while the owner’s own transfer uses up the quota',async()=>{
  const w=world(people()),a=await w.client('U1').login();assert.equal((await a.api('board')).admin,true);
  w.fault=r=>r.host==='api.clickup.com'?new Response('{"err":"Rate limit reached"}',{status:429,headers:{'X-RateLimit-Remaining':'0','X-RateLimit-Reset':String(Math.round(clock.t+50))}}):null;
  clock.t+=400;assert.equal((await a.api('board')).admin,true);
  clock.t+=4000;assert.equal((await a.api('board')).http,429,'an answer from the last hour counts, not an older one');
  w.fault=null;w.users.U1.cuRevoked=true;assert.match((await a.api('board')).error,/doğrulanamadı/);
});

test('picking single messages: preview, permission, changed text and an unclear result',async()=>{
  const w=world(people());w.slack.D1={id:'D1',members:['U1','U2']};
  w.history.D1=[say(1,'U1','bir'),say(2,'U2','iki'),say(3,'U1','üç')];
  const a=await w.client('U1').login(),source=(await a.dms()).find(x=>x.entry.id==='D1');
  const look=()=>a.api('preview',{source,remaining:'all'});
  let rows=(await look()).rows;assert.deepEqual(rows.map(r=>r.skip),['','Yazar izni bekleniyor · Baran','']);assert.equal(rows[1].text,'');
  const send=r=>a.api('send',{source,share:true,ts:r.ts,parent:r.parent,rev:r.rev});
  assert.match((await send(rows[2])).status,/doğrulandı/);
  w.history.D1[2].text='üç (düzenlendi)';assert.match((await send(rows[0])).error,/değişti/);
  w.afterPost=()=>new Response('x',{status:502});rows=(await look()).rows;const lost=await send(rows[0]);assert.match(lost.error,/HTTP 502/);w.afterPost=null;
  rows=(await look()).rows;assert.equal(rows[0].open,true);assert.equal(rows[2].done,true);
  assert.match((await a.api('settle',{source,ts:rows[0].ts,how:'resend'})).error,/Yarım dakika/);
  clock.t+=60;await a.api('settle',{source,ts:rows[0].ts,how:'seen'});
  rows=(await look()).rows;assert.equal(rows[0].done,true);assert.equal(w.shown().length,2);
});

test('receipts, permissions and targets of version 2.8 stay valid after the upgrade',async()=>{
  const {createHash}=await import('node:crypto'),h=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
  const w=world(people());open(w,[say(1,'U1','eskiden gitti'),say(2,'U1','yeni'),say(3,'U1','',{files:[file(w,'F1','a.png','image/png',png)]})]);
  w.channels.old={id:'old',type:'CHANNEL',name:'eski-ad',visibility:'PUBLIC',members:['1','2']};
  const owner={center:2,team:'TABC',dm:'C1',workspace:'123'};
  w.db.exec('CREATE TABLE sent(k TEXT PRIMARY KEY,state TEXT NOT NULL)');
  const put=w.db.prepare('INSERT INTO sent VALUES(?,?)');
  put.run(h([owner,ts(1)]),'done');put.run(h([owner,ts(3)]),'done:files');put.run(h(['route',owner]),'channel:old');
  await start(w,'#genel',['U1']);await w.cron(2);
  assert.equal(w.move('#genel').stage,'done');assert.deepEqual(w.shown().map(m=>[m.channel,m.content.split('\n')[1]]),[['old','yeni']]);
});

test('a complete 2.8 database opens in 3.0, and 2.8 could still open it after a rollback',async()=>{
  const {readFileSync}=await import('node:fs'),schema=JSON.parse(readFileSync(new URL('schema-2.8.json',import.meta.url),'utf8'));
  const w=world(people());open(w,[say(1,'U1','x')]);
  for(const sql of schema)w.db.exec(sql);
  w.db.exec("INSERT INTO mc_queue VALUES('j','1','','','new');INSERT INTO mc_author_rows VALUES('j','1','U1','Ada','u1@example.org')");
  await w.cron(1);await start(w,'#genel',['U1']);await w.cron(2);assert.equal(w.move('#genel').stage,'done');
  assert.equal(w.get("SELECT COUNT(*) n FROM sqlite_master WHERE name='mc_author_rows'").n,0,'scratch data with names and addresses is gone');
  for(const sql of schema)w.db.exec(sql);
  w.db.exec("INSERT INTO mc_jobs(id,space,actor,source,label,priv,secret,expiry,cutoff,stage,marker,flag,until,updated) VALUES('r','s','U1','C1','#genel',0,NULL,0,'','scan','','',0,0)");
});

test('channels that an earlier 3.x read with a 2.x permission are read once more, and only what is missing moves',async()=>{
  const w=world(people()),names=['bitti','tam','bekler','hazır','durdu','silindi','dışarıda','yeni'],label=n=>'#'+n;
  names.forEach((name,i)=>{const id='C'+(i+1);w.slack[id]={id,name,members:['U1','U2']};w.history[id]=[say(1,'U1',name+' konu'),say(2,'U2',name+' yanıt',{thread_ts:ts(1)}),say(3,'U1',name+' iki')]});
  const a=await w.client('U1').login(),b=await w.client('U2').login(),state=name=>{const m=w.move(label(name));return [m.stage,m.code,m.run].join(' ')},sent=()=>w.texts().filter(t=>/geç/.test(t)).sort();
  await a.allow(...names.map(label));await b.allow(...names.map(label));await w.cron(1);await a.op('#dışarıda','out');
  for(const n of names.filter(n=>!['hazır','dışarıda'].includes(n)))await a.op(label(n),'start');await w.cron(2);
  // What such a release leaves behind: later messages are unknown, a thread with a later reply counts as read, and nobody is told.
  await age(w);clock.t+=600;
  names.forEach((name,i)=>{if(name==='tam')return;const reply=fresh('U2',name+' geç yanıt',1,{thread_ts:ts(1)});w.history['C'+(i+1)].push(reply,fresh('U1',name+' geç mesaj',2));w.db.prepare('UPDATE mc_replies SET latest=? WHERE move=?').run(reply.ts,w.move(label(name)).id)});
  w.db.exec("UPDATE mc_moves SET stats=json_remove(stats,'$.read');DELETE FROM mc_meta WHERE k='reread';DELETE FROM mc_jobs WHERE source='C8'");
  w.db.prepare("UPDATE mc_moves SET stage='send',code='paused',run=0 WHERE label='#durdu'").run();w.db.prepare("UPDATE mc_moves SET code='lost',run=0 WHERE label='#silindi'").run();
  w.db.prepare("UPDATE mc_moves SET stage='send',run=1,lease='önceki',until=? WHERE label='#bekler'").run(Math.floor(clock.t)+200);
  for(const n of names)if(n!=='bekler'){const c=w.move(label(n)).source;for(const x of n==='bitti'?[a]:[a,b])if(!['hazır','yeni'].includes(n))await x.allow(label(n))}
  const deploy=()=>{w.env.DB={...w.env.DB}},before=w.shown().length;deploy();w.log.length=0;await a.api('board');
  assert.deepEqual(names.map(state),['scan  1','scan  1','scan  1','scan  1','scan paused 0','scan lost 0','out  0','done  0']);
  // A run of the earlier release may still be on its way. It has lost its hold, and nothing starts before it has ended.
  assert.equal(w.get("SELECT COUNT(*) n FROM mc_moves WHERE lease IS NOT NULL").n,0);await w.cron(1);assert.equal(pages(w).length,0);
  await w.cron(3);
  assert.deepEqual(names.map(state),['send ready 0','done  0','scan reader 1','scan reader 1','scan paused 0','scan lost 0','out  0','done  0']);
  assert.deepEqual(w.log.filter(r=>r.path.endsWith('conversations.replies')).map(r=>r.q.channel),['C1'],'threads that are complete are not read again');
  assert.equal(w.shown().length,before,'finished channels are only checked');assert.equal(w.move('#bitti').stats.left,2);assert.equal(w.move('#bitti').goal,'scan','an administrator starts what turned up');assert.equal(new Set(pages(w).map(r=>r.q.channel)).size,2);
  await b.allow('#bitti');for(const n of ['bekler','hazır']){await a.allow(label(n));await b.allow(label(n))}
  for(const n of ['bitti','durdu'])await a.op(label(n),'start');await w.cron(2);assert.deepEqual(['bitti','bekler','hazır','durdu'].map(state),['done  0','done  0','send ready 0','done  0']);
  assert.deepEqual(sent(),['bekler geç mesaj','bekler geç yanıt','bitti geç mesaj','bitti geç yanıt','durdu geç mesaj','durdu geç yanıt']);uniq(bodies(w));
  for(const m of w.shown().filter(m=>/geç yanıt/.test(m.content)))assert.match(w.messages[m.parent].content,/konu$/);
  // The one that counted as deleted turns up again. Its check needs nobody to start it.
  await a.api('lost');assert.equal(state('silindi'),'scan  1');await w.cron(1);assert.equal(state('silindi'),'send ready 0');
  // The complete one is as finished as before: new messages move without another start.
  w.history.C2.push(fresh('U1','tam geç mesaj',3));await a.op('#tam','sync');await w.cron(1);assert.equal(state('tam'),'done  0');assert.ok(sent().includes('tam geç mesaj'));
  // It happens once. The next start of the Worker leaves everything as it is.
  const rows=()=>w.all('SELECT id,stage,run,code,marker FROM mc_moves ORDER BY id'),was=rows();deploy();await a.api('board');assert.deepEqual(rows(),was);
});

test('messages that 2.8 left without an answer are looked up in the whole conversation, not asked about one by one',async()=>{
  const {createHash}=await import('node:crypto'),h=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex'),{item}=await load('item');
  const w=world(people()),pic=id=>[file(w,id,id+'.png','image/png',png)],when=n=>item(say(n,'U1','x'),{people:{}}).date;
  open(w,[say(1,'U1','merhaba &lt;@U2&gt;'),say(2,'U1','hiç gitmedi'),say(3,'U1','resimli',{files:pic('F3')}),say(4,'U1','resmi gitmedi',{files:pic('F4')}),say(5,'U1','sonra düzenlendi'),say(6,'U2','yeni')]);
  w.channels.old={id:'old',type:'CHANNEL',name:'genel',visibility:'PUBLIC',members:['1','2']};
  const was=(n,content)=>{w.messages['old'+n]={id:'old'+n,channel:'old',user_id:'1',content,format:'text/md',date:clock.t*1000-9e7+n,n:-10+n}};
  was(1,'Slack · Ada · '+when(1)+' TSİ\nmerhaba <@U2>');was(3,'Slack · Ada · '+when(3)+' TSİ\nresimli\n\n![Görsel 1](#attachment#att0)');was(5,'Slack · Ada · '+when(5)+' TSİ\nilk hâli');
  w.db.exec('CREATE TABLE sent(k TEXT PRIMARY KEY,state TEXT NOT NULL)');
  const owner={center:2,team:'TABC',dm:'C1',workspace:'123'},put=w.db.prepare('INSERT INTO sent VALUES(?,?)');
  for(const [n,state] of [[1,'sending'],[2,'sending'],[3,'sending:image'],[4,'sending:image'],[5,'sending']])put.run(h([owner,ts(n)]),state);
  const {U1}=await start(w);await w.cron(9);
  assert.equal(w.move('#genel').stage,'done');
  assert.deepEqual(w.shown().slice(3).map(m=>m.content.split('\n')[1]),['hiç gitmedi','resmi gitmedi','yeni']);
  assert.deepEqual((await U1.api('issues',{id:w.move('#genel').id})).rows.map(r=>[r.ts,r.code]),[[ts(5),'unsure']]);
});

test('the database never holds message text, file names of private chats or readable tokens',async()=>{
  const w=world(people(gone));open(w,[say(1,'U1','GIZLIMETIN bir'),say(2,'UX','GIZLIMETIN iki')]);
  w.slack.D1={id:'D1',members:['U1','U2']};w.history.D1=[say(1,'U1','GIZLIMETIN dm',{files:[file(w,'F1','GIZLIDOSYA.pdf','application/pdf',png,{gone:true})]})];
  const {U1}=await start(w);await U1.api('moveDMs',{...approval,sources:(await U1.dms()).filter(x=>x.entry.id==='D1')});await w.cron(3);
  assert.equal(w.move('Baran').stats.fix,1);
  const dump=JSON.stringify(w.all("SELECT name FROM sqlite_master WHERE type='table'").map(t=>w.all('SELECT * FROM '+t.name)));
  assert.doesNotMatch(dump,/GIZLIMETIN|GIZLIDOSYA|slack-\d+-U|cu-\d+-\d/);
  assert.equal(w.shown().length,3);
});

test('on the Free plan the panel names the reason instead of an unexpected error',async()=>{
  const w=world(people());open(w,[say(1,'U1','x')]);
  const a=await w.client('U1').login(),DB=w.env.DB;
  w.env.DB={...DB,batch:async()=>{throw Error('Too many subrequests by single Worker invocation.')}};
  assert.match((await a.api('board')).error,/Workers Paid/);
  w.env.DB=DB;assert.equal((await a.api('board')).error,undefined);
});

test('requests are bounded and answers carry strict headers',async()=>{
  const w=world(people()),c=w.client('U1');
  const r=await c.request('/');for(const k of ['strict-transport-security','content-security-policy','permissions-policy','x-frame-options'])assert.ok(r.headers.get(k),k);
  let read=0;const big=new ReadableStream({pull(x){if(read>5e6)return x.close();read+=65536;x.enqueue(new Uint8Array(65536).fill(97))}});
  const {default:worker}=await import('data:text/javascript;base64,'+Buffer.from((await import('node:fs')).readFileSync(new URL('../worker.js',import.meta.url),'utf8')).toString('base64'));
  const bad=await worker.fetch(new Request(site+'/api',{method:'POST',duplex:'half',body:big,headers:{Origin:site,'Content-Type':'application/json'}}),w.env);
  assert.equal(bad.status,400);assert.ok(read<400000,'read '+read+' bytes');
});
