// Channels that are archived in Slack, or that have messages in ClickUp already, stay where they are by default.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {world,ts,clock,approval} from './sim.mjs';
import {visit} from './dom.mjs';

const people=more=>({U1:{email:'u1@example.org',cu:'1',name:'Ada'},U2:{email:'u2@example.org',cu:'2',name:'Baran'},U3:{email:'u3@example.org',cu:'3',name:'Ece'},...more});
const say=(n,user,text,extra)=>({ts:ts(n),user,text,...extra});
const channel=(w,id,name,history,extra={})=>{w.slack[id]={id,name,members:['U1','U2'],...extra};w.history[id]=history};
// What is in ClickUp before anything moves: so many messages by a colleague, the first of them with that many replies.
function there(w,name,n,replies=0,extra={}){
  const id='there'+w.seq++;
  w.channels[id]={id,type:'CHANNEL',name,visibility:'PUBLIC',members:['1','2','3'],...extra};
  const put=(k,parent)=>{const m='x'+w.seq++;w.messages[m]={id:m,channel:id,parent,user_id:'3',content:'önceden '+k,format:'text/plain',date:(1700040000+k)*1000,n:-1e6+w.seq};return m};
  for(let i=0;i<n;i++){const m=put(i);if(!i)for(let r=0;r<replies;r++)put(1000+r,m)}
  return id;
}
const moved=w=>w.shown().filter(m=>/^Slack/.test(m.content)),texts=w=>moved(w).map(m=>m.content.split('\n').at(-1));
const state=(w,label)=>{const m=w.move(label);return [m.stage,m.code,m.run].join(' ')};
const both=(w,label)=>{const {archived,there:at}=w.move(label).stats;return [archived,at.n,at.of,at.same]};
const row=async(c,label)=>(await c.api('board')).channels.find(m=>m.label===label),asked=async c=>(await c.api('board')).needs.map(n=>n.entry.label).sort();

test('an archived channel and one that ClickUp has already wait for an administrator, who sees both numbers',async()=>{
  const w=world(people());
  channel(w,'C1','eski',[say(1,'U1','e1'),say(2,'U2','e2')]);
  channel(w,'C2','satış',[say(1,'U1','s1'),say(2,'U2','s2'),say(3,'U2','s3',{thread_ts:ts(1)}),say(4,'U1','',{subtype:'channel_join'})]);
  channel(w,'C3','yeni',[say(1,'U1','y1'),say(2,'U2','y2')]);channel(w,'C4','boş',[say(1,'U1','b1'),say(2,'U2','b2')]);
  const old=there(w,'satış',230,40);there(w,'boş',0);
  const a=await w.client('U1').login(),b=await w.client('U2').login();await a.allow('#eski','#satış','#yeni','#boş');w.slack.C1.archived=true;await w.cron(1);
  assert.deepEqual(['#eski','#satış','#yeni','#boş'].map(l=>state(w,l)),['send decide 0','send decide 0','send ready 0','send ready 0']);
  assert.deepEqual(['#eski','#satış','#yeni','#boş'].map(l=>both(w,l)),[[true,0,0,true],[false,270,1,true],[false,0,0,true],[false,0,1,true]],'messages and replies, over several pages');
  const seen=await row(a,'#satış');assert.equal(seen.flag,'Slack’te 3 mesaj, ClickUp’ta 270 mesaj. Yönetici karar verene kadar bekletiliyor.');assert.equal((await row(a,'#eski')).flag,'Slack’te arşivlenmiş. Slack’te 2 mesaj, ClickUp’ta 0 mesaj. Yönetici karar verene kadar bekletiliyor.');
  assert.deepEqual([seen.stats.there.name,seen.stats.there.first,seen.stats.there.last,seen.stats.first,seen.stats.last],['satış',1700040000,1700040229,1797000001,1797000003]);
  assert.ok(!('part' in seen.stats)&&!('begun' in seen.stats));assert.deepEqual(seen.authors.map(x=>[x.name,x.state]).sort(),[['Ada','ok'],['Baran','wait']]);
  // Nobody is asked for a channel that may never move, and no button starts it in passing.
  assert.deepEqual(await asked(b),['#boş','#yeni']);assert.deepEqual((await a.api('people')).people.find(p=>p.label==='Baran').needs.sort(),['#boş','#yeni']);
  for(const l of ['#eski','#satış'])assert.match((await a.op(l,'start')).error,/varsayılan olarak taşınmaz/);
  assert.match((await b.op('#satış','start',{anyway:true})).error,/bulunamadı/,'only administrators decide');
  await w.cron(40);assert.equal(moved(w).length,0);assert.equal(state(w,'#satış'),'send decide 0');
  assert.equal(w.get("SELECT COUNT(*) n FROM mc_events WHERE code='decide' AND level='info'").n,2,'written down once each');
  // The administrator decides. From here on it is a transfer like any other.
  for(const l of ['#eski','#satış'])assert.equal((await a.op(l,'start',{anyway:true})).error,undefined);
  assert.deepEqual(await asked(b),['#boş','#eski','#satış','#yeni']);await w.cron(1);assert.deepEqual(['#eski','#satış'].map(l=>w.move(l).code),['perm','perm']);
  await b.allow('#satış');await b.allow('#eski');await w.cron(2);
  assert.deepEqual(['#eski','#satış'].map(l=>state(w,l)),['done  0','done  0']);assert.deepEqual(texts(w).sort(),['e1','e2','s1','s2','s3']);
  assert.deepEqual([...new Set(moved(w).filter(m=>/s\d$/.test(m.content)).map(m=>m.channel))],[old],'into the channel that was there');
  assert.equal(w.shown().length,275,'what was there stays');assert.ok(Object.values(w.channels).some(c=>c.name==='eski'),'the other one is new');
  assert.ok((await a.api('events')).events.some(e=>e.text==='#satış · Bekletilen kanal için aktarım başlatıldı'));
});

test('once the first message has arrived nobody is asked any more',async()=>{
  const w=world(people());channel(w,'C1','genel',Array.from({length:300},(_,i)=>say(i+1,'U1','m'+i)));w.limit=100;
  const a=await w.client('U1').login();await a.allow('#genel');await w.cron(1);await a.op('#genel','start');await w.cron(1);
  const n=moved(w).length;assert.ok(n>20&&n<300,'in the middle, '+n);
  w.slack.C1.archived=true;w.messages.talk={id:'talk',channel:moved(w)[0].channel,user_id:'3',content:'araya giren',format:'text/plain',date:clock.t*1000,n:w.seq++};
  await a.op('#genel','pause');await a.op('#genel','start');await w.cron(6);assert.equal(state(w,'#genel'),'done  0');assert.equal(new Set(texts(w)).size,300);assert.equal(texts(w).length,300);
  w.history.C1.push({ts:Math.floor(clock.t)+'.000100',user:'U1',text:'sonradan'});await a.op('#genel','sync');await w.cron(2);assert.equal(state(w,'#genel'),'done  0');assert.equal(texts(w).at(-1),'sonradan');
  // A finished channel that waits for a start again does not show the count from before the transfer.
  w.db.exec("UPDATE mc_moves SET goal='scan'");w.history.C1.push({ts:Math.floor(clock.t)+'.000200',user:'U1',text:'daha sonra'});await a.op('#genel','sync');await w.cron(1);assert.equal(state(w,'#genel'),'send ready 0');
  const ui=await visit(a);await ui.click(/^#genel kanalını başlat$/);assert.match(ui.text('box'),/1 mesaj, yazanların ClickUp hesaplarından/);assert.doesNotMatch(ui.text('box'),/ClickUp’ta0|ClickUp’taki yeri/);
});

test('what an earlier release moved without noting where it went is not asked about either',async()=>{
  const {createHash}=await import('node:crypto'),h=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
  const w=world(people());channel(w,'C1','genel',[say(1,'U1','eskiden gitti'),say(2,'U1','yeni')]);there(w,'genel',1);
  w.db.exec('CREATE TABLE sent(k TEXT PRIMARY KEY,state TEXT NOT NULL)');w.db.prepare('INSERT INTO sent VALUES(?,?)').run(h([{center:2,team:'TABC',dm:'C1',workspace:'123'},ts(1)]),'done');
  const a=await w.client('U1').login();await a.allow('#genel');await w.cron(1);assert.equal(state(w,'#genel'),'send ready 0');
  // The same channel as a release before this one leaves it: only the counter says that something has arrived.
  w.db.exec("UPDATE mc_moves SET stats=json_remove(stats,'$.begun')");await a.op('#genel','start');await w.cron(1);assert.equal(state(w,'#genel'),'done  0');assert.deepEqual(texts(w),['yeni']);
});

test('a slice that dies right after its first messages does not mistake them for somebody else’s',async()=>{
  const w=world(people());channel(w,'C1','genel',Array.from({length:8},(_,i)=>say(i+1,'U1','m'+i)));
  let left=3,dead=false;const DB=w.env.DB,alive=f=>(...x)=>{if(dead)throw Error('D1_ERROR: network');return f(...x)};w.env.DB={...DB,prepare:alive(DB.prepare),batch:alive(DB.batch)};
  const a=await w.client('U1').login();await a.allow('#genel');await w.cron(1);await a.op('#genel','start');
  w.afterPost=()=>{dead=!--left};assert.ok((await a.api('tick')).error);assert.equal(moved(w).length,3);assert.equal(w.move('#genel').stats.ok,0,'nothing about them was written down');
  w.afterPost=null;dead=false;clock.t+=400;await w.cron(8);
  assert.equal(state(w,'#genel'),'done  0');assert.deepEqual(texts(w).sort(),Array.from({length:8},(_,i)=>'m'+i));
});

test('only administrators add archived channels, also a private one they are not in',async()=>{
  const w=world(people(),{MIGRATION_ADMINS:'u1@example.org,u3@example.org',MIGRATION_OWNER:'u1@example.org'});
  channel(w,'C1','eski',[say(1,'U2','e1')],{archived:true});channel(w,'C2','arşiv-özel',[say(1,'U2','a1')],{archived:true,priv:true,members:['U2']});channel(w,'C3','canlı',[say(1,'U2','c1')]);
  const a=await w.client('U1').login(),b=await w.client('U2').login(),names=async c=>{const r=await c.api('channels');return [r.sources.map(x=>x.entry.label),r.kept]};
  assert.deepEqual(await names(b),[['#canlı'],2]);assert.deepEqual(await names(a),[['#canlı','#eski'],0]);
  // A choice that was listed before the channel was archived does not help either.
  w.slack.C1.archived=false;const old=(await b.api('channels')).sources.find(x=>x.entry.label==='#eski');w.slack.C1.archived=true;
  assert.match((await b.api('grant',{...approval,source:old})).error,/Slack’te arşivlenmiş.*geçiş yöneticisi eklemeli/);assert.equal(w.get('SELECT COUNT(*) n FROM mc_jobs').n+w.get('SELECT COUNT(*) n FROM mc_moves').n,0);
  // Added by hand: that was the decision, so it is ready like the others, and its members can allow it now.
  await a.allow('#eski');await w.cron(1);assert.equal(state(w,'#eski'),'send ready 0');assert.deepEqual(both(w,'#eski'),[true,0,0,true]);assert.deepEqual(await names(b),[['#canlı','#eski'],1]);assert.deepEqual(await asked(b),['#eski']);
  await b.allow('#eski');await a.op('#eski','start');await w.cron(1);assert.deepEqual(texts(w),['e1']);
  // The private one. Its name is known because a member shared it.
  await b.api('shareIndex',{approved:true});const x=(await a.api('coverage')).channels.find(c=>c.label==='#arşiv-özel');assert.deepEqual([x.archived,x.mine,x.contacts],[true,false,['u2@example.org']]);
  assert.match((await a.api('grant',{...approval,source:x.source})).error,/channel_not_found|erişim/,'a proof opens nothing that Slack does not');
  assert.match((await b.api('add',{source:x.source})).error,/Yönetici yetkisi/);const e=await w.client('U3').login();assert.match((await e.api('add',{source:x.source})).error,/doğrulanamadı/);
  const live=(await a.api('channels')).sources.find(c=>c.entry.label==='#canlı');assert.match((await a.api('add',{source:live})).error,/Bir kanal seç/);
  assert.equal((await a.api('add',{source:x.source})).error,undefined);await w.cron(1);assert.equal(w.move('#arşiv-özel').code,'reader');assert.ok(!(await a.api('coverage')).channels.some(c=>c.label==='#arşiv-özel'));
  // Its name was shared with the owner. The other administrator sees it once a member allows it.
  assert.ok(await row(a,'#arşiv-özel'));assert.equal(await row(e,'#arşiv-özel'),undefined);assert.ok(await row(e,'#eski'));
  assert.deepEqual(await names(b),[['#arşiv-özel','#canlı','#eski'],0]);await b.allow('#arşiv-özel');await w.cron(1);assert.equal(state(w,'#arşiv-özel'),'send ready 0');assert.ok(await row(e,'#arşiv-özel'));
  // Left out again, it is as closed to the others as before.
  await a.op('#arşiv-özel','out');assert.deepEqual(await names(b),[['#canlı','#eski'],1]);
  await a.op('#arşiv-özel','in');await w.cron(1);assert.equal(state(w,'#arşiv-özel'),'send decide 0','the default holds again');
});

test('a long count goes on after every pause, and nobody is asked before it is over',async()=>{
  const w=world(people());channel(w,'C1','genel',[say(1,'U1','m1'),say(2,'U2','m2')]);there(w,'genel',2450,70);
  const a=await w.client('U1').login(),b=await w.client('U2').login();await a.allow('#genel');clock.t=Math.ceil(clock.t/60)*60;w.limit=12;w.log.length=0;
  await w.cron(1);let m=await row(a,'#genel');assert.deepEqual([m.stage,m.code,m.stats.there],['send','quota',undefined]);assert.deepEqual([await asked(b),m.authors],[[],[]]);
  for(let i=0;i<8&&w.move('#genel').code!=='decide';i++)await w.cron(1);
  assert.deepEqual(both(w,'#genel'),[false,2520,1,true]);assert.equal(w.log.filter(r=>/messages$/.test(r.path)&&r.quota).length,25,'every page once');
  assert.deepEqual(await asked(b),[]);assert.equal(moved(w).length,0);
  // The same when it is not the quota that ends a slice but its time. The page says what is going on.
  w.limit=null;w.latency=1.5;await a.op('#genel','sync');await a.api('tick');m=await row(a,'#genel');assert.deepEqual([m.stage,m.code,m.run,await asked(b)],['send','',true,[]]);
  const ui=await visit(a);await ui.go('kanallar');assert.match(ui.text(),/#genelClickUp’taki mesajlar sayılıyor/);assert.equal(ui.find('button',/^Başlat$/).length,0);assert.match(ui.text(),/Süren1/);
  for(let i=0;i<9&&w.move('#genel').code!=='decide';i++)await a.api('tick');assert.deepEqual(both(w,'#genel'),[false,2520,1,true]);
});

test('without a clear answer a person decides, and an outage only delays the question',async()=>{
  const w=world(people());channel(w,'C1','genel',[say(1,'U1','m1'),say(2,'U2','m2')]);there(w,'genel',3);const a=await w.client('U1').login(),b=await w.client('U2').login();await a.allow('#genel');
  const messages=status=>r=>r.method==='GET'&&/channels\/[^/]+\/messages$/.test(r.path)?new Response('{"err":"x"}',{status}):null;
  w.fault=messages(503);await w.cron(1);assert.equal(w.move('#genel').code,'retry');
  w.fault=messages(403);await w.cron(3);assert.equal(w.move('#genel').code,'decide');assert.equal(w.move('#genel').stats.there.n,null);assert.match((await row(a,'#genel')).flag,/Slack’te 2 mesaj, ClickUp’takiler sayılamadı/);
  w.fault=null;await a.op('#genel','sync');await w.cron(1);assert.deepEqual(both(w,'#genel'),[false,3,1,true]);assert.deepEqual(await asked(b),[]);
  // The administrator empties the ClickUp channel instead and has both sides counted again.
  w.messages={};await a.op('#genel','sync');await w.cron(1);assert.equal(state(w,'#genel'),'send ready 0');assert.deepEqual(await asked(b),['#genel']);
});

test('the other side is found under nearly the same name, and by any member who allowed a private channel',async()=>{
  const w=world(people());channel(w,'C1','satis-ekibi',[say(1,'U1','s1')]);channel(w,'C2','gizli',[say(1,'U1','g1'),say(2,'U2','g2')],{priv:true});channel(w,'C3','🔔',[say(1,'U1','z1')]);
  there(w,'📣 Satış Ekibi',7);there(w,'gizli',5,0,{visibility:'PRIVATE',members:['2','3']});there(w,'🎉',4);
  const a=await w.client('U1').login(),b=await w.client('U2').login();await a.allow('#satis-ekibi','#gizli','#🔔');await b.allow('#gizli');await w.cron(1);
  assert.deepEqual([state(w,'#satis-ekibi'),both(w,'#satis-ekibi'),w.move('#satis-ekibi').stats.there.name],['send decide 0',[false,7,1,false],'📣 Satış Ekibi']);
  assert.deepEqual([state(w,'#gizli'),both(w,'#gizli')],['send decide 0',[false,5,1,true]],'the reader is not in that one');
  assert.equal(state(w,'#🔔'),'send ready 0','names without letters are only compared as they are');
  // Moved anyway it gets a channel of its own name, as always. The other one is only used when it is chosen.
  await a.op('#satis-ekibi','start',{anyway:true});await w.cron(1);assert.equal(w.channels[moved(w)[0].channel].name,'satis-ekibi');
});

test('another target is counted as well, and an earlier decision does not carry over to it',async()=>{
  const w=world(people());channel(w,'C1','genel',[say(1,'U1','m1')]);const full=there(w,'dolu',9),empty=there(w,'temiz',0),twin=there(w,'genel',2);
  const a=await w.client('U1').login(),to=(target,name)=>a.op('#genel','target',{target,name});await a.allow('#genel');await w.cron(1);assert.deepEqual(both(w,'#genel'),[false,2,1,true]);
  await to(empty,'temiz');await w.cron(1);assert.deepEqual([state(w,'#genel'),...both(w,'#genel')],['send ready 0',false,0,1,true]);
  await to(full,'dolu');await w.cron(1);assert.deepEqual([state(w,'#genel'),...both(w,'#genel')],['send decide 0',false,9,1,true]);
  // Decided for that one, then stopped by an account from outside and sent elsewhere: the question comes back.
  w.users.G={email:'dis@musteri.com',cu:'9',name:'Müşteri'};w.channels[full].members.push('9');await a.op('#genel','start',{anyway:true});await w.cron(1);assert.equal(w.move('#genel').code,'guests');
  await to(twin,'genel');await w.cron(6);assert.deepEqual([state(w,'#genel'),both(w,'#genel')[1]],['send decide 0',2]);assert.equal(moved(w).length,0);
  await to(empty,'temiz');await w.cron(1);assert.equal(state(w,'#genel'),'done  0','it had been started');assert.equal(moved(w)[0].channel,empty);
  // Nothing arrived in the first place it went to. The next one is looked at before the second attempt.
  channel(w,'C2','retli',Array.from({length:8},(_,i)=>say(i+1,'U1','r'+i)));w.fault=r=>r.method==='POST'&&/\nr\d$/.test(r.body?.content||'')?new Response('{"err":"x"}',{status:422}):null;
  await a.allow('#retli');await w.cron(1);await a.op('#retli','start');await w.cron(1);assert.equal(w.move('#retli').code,'breaker');w.fault=null;
  await a.op('#retli','target',{target:twin,name:'genel'});await a.op('#retli','retry');await w.cron(1);assert.deepEqual([state(w,'#retli'),both(w,'#retli')[1]],['send decide 0',2]);
});

test('starting over does not ask about the archive again, but it does about messages that are not its own',async()=>{
  const w=world(people());channel(w,'C1','genel',[say(1,'U1','m1')]);const a=await w.client('U1').login();await a.allow('#genel');await w.cron(1);await a.op('#genel','start');await w.cron(1);assert.equal(state(w,'#genel'),'done  0');
  const remove=()=>{for(const c of Object.values(w.channels).filter(c=>c.name==='genel')){delete w.channels[c.id];for(const m of w.shown())if(m.channel===c.id)delete w.messages[m.id]}};
  w.slack.C1.archived=true;remove();await a.api('lost');assert.equal(w.move('#genel').code,'lost');await a.op('#genel','again');await w.cron(1);assert.equal(state(w,'#genel'),'done  0');assert.deepEqual(texts(w),['m1']);
  // This time somebody has set up the channel anew and it is in use.
  remove();await a.api('lost');there(w,'genel',6);await a.op('#genel','again');await w.cron(1);assert.deepEqual([state(w,'#genel'),...both(w,'#genel')],['send decide 0',true,6,1,true]);
  await a.op('#genel','start',{anyway:true});await w.cron(1);assert.equal(state(w,'#genel'),'done  0');assert.equal(w.shown().length,7);
  // Into a channel that is still there it goes on purpose, so there is nothing left to ask.
  assert.match((await a.op('#genel','again')).error,/iki kez/);await a.op('#genel','again',{force:true});await w.cron(1);assert.equal(state(w,'#genel'),'done  0');assert.equal(w.shown().length,8);
});

test('after the upgrade ready and waiting channels are looked at once, and permissions stay as they are',async()=>{
  const w=world(people()),names=['hazır-dolu','hazır-boş','hazır-arşiv','bekler-dolu','bekler-boş','yarım','bitti','durdu','izinsiz'];
  names.forEach((name,i)=>channel(w,'C'+(i+1),name,[say(1,'U1',name+' 1'),say(2,'U2',name+' 2')]));
  const a=await w.client('U1').login(true),b=await w.client('U2').login(true),l=n=>'#'+n;await a.allow(...names.map(l));await b.allow('#yarım','#bitti');await w.cron(1);
  for(const n of ['bekler-dolu','bekler-boş','yarım','bitti','durdu'])await a.op(l(n),'start');
  let stop=true;w.fault=r=>stop&&r.method==='POST'&&/yarım 2/.test(r.body?.content||'')?new Response('{}',{status:429,headers:{'Retry-After':'30'}}):null;await w.cron(1);stop=false;await a.op('#durdu','pause');
  // As 3.2.4 leaves it behind: nothing is known about ClickUp, and nobody has looked for archived channels.
  w.db.exec("UPDATE mc_moves SET stats=json_remove(stats,'$.there','$.archived','$.begun','$.first','$.last');DELETE FROM mc_meta WHERE k='weighed'");
  w.db.prepare("UPDATE mc_jobs SET secret=NULL,flag='withdrawn' WHERE source=?").run(w.move('#izinsiz').source);
  for(const n of ['hazır-dolu','bekler-dolu','yarım','durdu'])there(w,n,4);w.slack.C3.archived=true;w.slack.C7.archived=true;
  const bytes=()=>JSON.stringify(['mc_jobs','mc_dm_grants','mc_login'].map(t=>w.all('SELECT * FROM '+t+' ORDER BY 1,2,3'))),rows=()=>w.all('SELECT id,stage,run,code,next,opts FROM mc_moves ORDER BY id'),was=bytes(),deploy=()=>{w.env.DB={...w.env.DB}};
  const half=w.move('#yarım').next;assert.ok(half>0);assert.deepEqual(names.slice(0,3).map(n=>state(w,l(n))),Array(3).fill('send ready 0'));deploy();w.log.length=0;await a.api('board');
  assert.deepEqual(names.map(n=>state(w,l(n))),['send  1','send  1','send  1','send perm 1','send perm 1','send quota 1','done  0','send paused 0','send ready 0']);assert.equal(w.move('#yarım').next,half,'what is on its way is not held up');
  await w.cron(1);assert.equal(w.log.filter(r=>r.host==='api.clickup.com'&&r.path.endsWith('/channels')).length,0,'a run of the release before this one ends first');
  await w.cron(3);assert.deepEqual(names.map(n=>state(w,l(n))),['send decide 0','send ready 0','send decide 0','send decide 0','send perm 1','done  0','done  0','send paused 0','send ready 0']);
  assert.equal(bytes(),was,'permissions, DM permissions and sessions are the same bytes');assert.deepEqual(await asked(b),['#bekler-boş','#durdu','#hazır-boş','#izinsiz']);
  // The others are asked about when they go on, and it happens once.
  await a.op('#durdu','start');await w.cron(1);assert.equal(state(w,'#durdu'),'send decide 0');const then=rows();deploy();await a.api('board');assert.deepEqual(rows(),then);
});

test('the panel: both numbers in the row, a decision with everything in view, and a checklist that remembers',async()=>{
  const w=world(people());channel(w,'C1','eski',[say(1,'U1','e1')],{archived:true});channel(w,'C2','satış',[say(1,'U1','s1'),say(2,'U2','s2')]);channel(w,'C3','yeni',[say(1,'U1','y1')]);channel(w,'C4','gelen',[say(1,'U1','g1')]);
  channel(w,'C5','özel-arşiv',[say(1,'U2','ö1')],{archived:true,priv:true,members:['U2']});channel(w,'C6','ikiz',[say(1,'U1','i1')]);there(w,'satış',30,5);there(w,'ikiz',2);
  const a=await w.client('U1').login(),b=await w.client('U2').login();await b.api('shareIndex',{approved:true});await a.allow('#satış','#yeni','#gelen');w.slack.C4.archived=true;await w.cron(1);
  const ui=await visit(a);assert.match(ui.text(),/2 kanal varsayılan olarak taşınmıyor, kararı sende/);assert.match(ui.text(),/Slack’te1mesaj/,'only what is going to move');assert.match(ui.text(),/2Bekletiliyor/);
  assert.match(ui.text(),/Bekletilen kanallar2 kanal, Slack’te arşivlendiği veya ClickUp’ta zaten mesajı olduğu için bekletiliyor\. Karar vermezsen Slack’te kalır\./);
  assert.equal(ui.find('button',/^#yeni kanalını başlat$/).length,1,'the others are not part of it');
  await ui.click(/^2Bekletiliyor$/);assert.match(ui.text(),/#gelenSlack’te arşivlenmiş\.Son mesaj 11 Ara 2026 · AdaSlack’te1ClickUp’ta0Karar ver/);assert.match(ui.text(),/#satışClickUp’ta zaten mesajı var\.Son mesaj 11 Ara 2026 · BaranSlack’te2ClickUp’ta35Karar ver/);
  await ui.click(/^#satış/);assert.match(ui.text(),/Slack’te2 mesajClickUp’ta35 mesajTaşınan0 mesaj/);assert.match(ui.text(),/İzni yok, karar verince istenir/);
  const open=label=>{ui.find('li',new RegExp('^'+label))[0].all().find(n=>n.tag==='button'&&n.textContent==='Karar ver').fire('click');return ui.settle()};
  await open('#satış');assert.match(ui.text('box'),/#satış taşınsın mı\?Slack’te211 Ara 2026ClickUp’ta3515 Kas 2023Son 2 mesaj\d+ \S+ \d\d:\d\d taramasına göre11 Ara 2026 \d\d:\d\dBaran11 Ara 2026 \d\d:\d\dAdaClickUp’taki #satış kanalında zaten mesaj var/);assert.match(ui.text('box'),/Slack’tekiler bunların altına eklenir\. Kanal daha önce taşındıysa aynı mesajlar iki kez görünür/);assert.match(ui.text('box'),/1 yazarın izni yok/);
  await ui.click(/^Vazgeç$/,'box');assert.equal(state(w,'#satış'),'send decide 0');
  await open('#satış');await ui.click(/^Yine de taşı$/,'box');assert.match(ui.text('toasts'),/Aktarım başladı/);assert.equal(JSON.parse(w.move('#satış').opts).anyway,true);await w.cron(1);assert.equal(w.move('#satış').code,'perm');
  await open('#gelen');assert.match(ui.text('box'),/Kanal Slack’te arşivlenmiş.*ClickUp’taki yeri: Yeni kanal açılır/);await ui.click(/^Kapsam dışına al$/,'box');assert.equal(w.move('#gelen').stage,'out');assert.match(ui.text(),/Bu aramaya uyan kanal yok/);
  // The start dialog of a channel without anything to decide shows both sides too.
  await ui.click(/^Tümü/);await ui.click(/^Başlat$/);assert.match(ui.text('box'),/#yeni aktarımını başlat.*Slack’te1.*ClickUp’ta0.*ClickUp’taki yeri: Yeni kanal açılır/);await ui.click(/^Vazgeç$/,'box');
  // Channels nobody allowed: the archived ones appear on request and are added one by one.
  assert.match(ui.text(),/#ikizClickUp’ta aynı adlı bir kanal var/);await ui.go('ozet');assert.match(ui.text(),/1 kanala henüz kimse izin vermedi\. 1 tanesinin ClickUp’ta aynı adlı kanalı var/);await ui.go('kanallar');assert.doesNotMatch(ui.text(),/#eski/);await ui.check(/Arşivdekileri göster \(2\)/);assert.match(ui.text(),/#eskiSlack’te arşivlenmişEkle/);assert.equal(ui.find('button',/kanala kendi hesabımla izin ver/).length,0,'one of three is left for the button, so there is none');
  const add=(label,text='Ekle')=>{ui.find('li',new RegExp('^'+label))[0].all().find(n=>n.tag==='button'&&n.textContent===text).fire('click');return ui.settle()};
  await add('#özel-arşiv','Üyelerinden iste');assert.match(ui.text('box'),/#özel-arşiv kanalını üyelerinden iste.*Slack’te arşivlenmiş olanlar da sen eklediğin için taşınır/);await ui.click(/^İste, hatırlatmayı kopyala$/,'box');assert.match(ui.copied.at(-1),/^u2@example\.org: #özel-arşiv\n.*“Genel bakış” sekmesinde adının yanındaki kanallara izin ver/s);assert.ok(w.move('#özel-arşiv'));
  await add('#eski');assert.match(ui.text('box'),/Slack’te arşivlenmiş kanal var\. Böyle kanallar varsayılan olarak taşınmaz, bunları sen eklemiş olursun/);await ui.click(/^İzin ver$/,'box');await w.cron(1);assert.equal(state(w,'#eski'),'send ready 0');
  // A colleague is told why a channel is missing from the list, and finds the ones that were added.
  channel(w,'C7','kapalı',[],{archived:true});const his=await visit(b);await his.go('izinler');assert.match(his.text(),/#özel-arşiv/);assert.doesNotMatch(his.text(),/#kapalı/);assert.doesNotMatch(his.text(),/#gelen/);assert.match(his.text(),/Slack’te arşivlenmiş 2 kanal bu listede yok, varsayılan olarak taşınmazlar/);
});

test('an administrator ticks archived channels one by one, never with the rest',async()=>{
  const w=world(people());channel(w,'C1','eski',[],{archived:true});channel(w,'C2','satış',[]);channel(w,'C3','yeni',[]);const ui=await visit(await w.client('U1').login());
  await ui.go('izinler');await ui.click(/^Görünenleri seç$/);assert.match(ui.text(),/2 kanal seçildi/);await ui.click(/^Seçimi kaldır$/);assert.doesNotMatch(ui.text(),/kanal seçildi/);
  await ui.check(/^#eski/);assert.match(ui.text(),/1 kanal seçildi/);assert.match(ui.text(),/#eskiSlack’te arşivlenmiş/);await ui.click(/^Görünenleri seç$/);assert.match(ui.text(),/3 kanal seçildi/);
});
