// Transfers that were started and are not wanted any more: channels are cancelled by administrators, conversations by whoever moves them.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {world,ts,clock,approval} from './sim.mjs';
import {visit} from './dom.mjs';
import {leftovers} from './words.mjs';

const people=()=>({U1:{email:'u1@example.org',cu:'1',name:'Ada'},U2:{email:'u2@example.org',cu:'2',name:'Baran'},U3:{email:'u3@example.org',cu:'3',name:'Ece'}});
const lines=(name,authors,n,from=1)=>Array.from({length:n},(_,i)=>({ts:ts(from+i),user:authors[i%authors.length],text:name+' '+(from+i)}));
const place=(w,id,name,authors,n,extra={})=>{w.slack[id]={id,name,members:['U1','U2','U3'],...extra};w.history[id]=lines(name,authors,n)};
const sent=(w,name)=>w.shown().map(m=>m.content.split('\n').pop()).filter(t=>t.startsWith(name+' '));
const row=m=>[m.stage,m.code,m.run,m.lease,m.until],state=(w,label)=>{const m=w.move(label);return [m.stage,m.code,m.run].filter(x=>x!=='').join(' ')};
// A button that somebody presses in the middle of a run: the moment the nth message of a place has gone out.
const at=(w,name,n,press)=>{w.afterPost=async()=>{if(sent(w,name).length===n){w.afterPost=null;await press()}}};
const permissions=w=>JSON.stringify([w.all('SELECT * FROM mc_jobs ORDER BY id'),w.all('SELECT * FROM mc_dm_grants ORDER BY actor')]);
const press=async(ui,item,name)=>{const b=ui.find('li',item)[0]?.all().find(n=>n.tag==='button'&&name.test(n.textContent));if(!b)throw Error('no '+name+' in '+item+': '+ui.text());b.fire('click');await ui.settle()};
const buttons=(ui,item)=>ui.find('li',item)[0].all().filter(n=>n.tag==='button'&&n.textContent&&!item.test(n.textContent)).map(n=>n.textContent);

test('a channel that is cancelled in the middle of a run stops at once, and goes on later without repeating a message',async()=>{
  const w=world(people());place(w,'C1','genel',['U1','U2'],60);const a=await w.client('U1').login(),b=await w.client('U2').login();await a.allow('#genel');await b.allow('#genel');await w.cron(2);
  await a.op('#genel','start');const before=permissions(w);let answer;at(w,'genel',23,async()=>{answer=await a.op('#genel','out')});await w.cron(3);
  assert.equal(answer.ok,true);assert.equal(sent(w,'genel').length,23);assert.deepEqual(row(w.move('#genel')),['out','cancel',0,null,0]);
  const {ok,left}=w.move('#genel').stats;assert.deepEqual([ok,left],[23,37],'what the stopped run had delivered counts as well');assert.equal(permissions(w),before,'all permissions are as they were');assert.equal(w.channels[w.move('#genel').target].name,'genel','and where they went, although it was the first run');assert.equal(w.move('#genel').target_name,'genel');
  assert.ok((await a.api('events',{level:'audit'})).events.some(e=>e.text==='#genel · Aktarım iptal edildi'));
  // It stays like that until somebody includes it again.
  for(const op of ['start','pause','sync','retry','options','target','again','out'])assert.match((await a.op('#genel',op)).error,/Önce kanalı kapsama al/,op);
  for(let i=0;i<2;i++){
    assert.ok(w.move('#genel').started);await a.op('#genel','in');assert.deepEqual([state(w,'#genel'),w.move('#genel').started],['scan 1',null]);await w.cron(2);assert.equal(state(w,'#genel'),'send ready 0');assert.equal(sent(w,'genel').length,23,'nothing is sent before the start');
    if(!i){await a.op('#genel','out');assert.equal(state(w,'#genel'),'out cancel 0','also before it was started again');w.db.exec("UPDATE mc_moves SET started=1")}
  }
  await a.op('#genel','start');await w.cron(3);assert.equal(state(w,'#genel'),'done 0');assert.deepEqual(sent(w,'genel').sort(),lines('genel',['U1'],60).map(m=>m.text).sort(),'every message once');
});

test('a pause counts what the run had delivered, too, and a run that was overtaken spoils nothing',async()=>{
  const w=world(people());place(w,'C1','genel',['U1'],60);const a=await w.client('U1').login();await a.allow('#genel');await w.cron(2);
  await a.op('#genel','start');at(w,'genel',17,()=>a.op('#genel','pause'));await w.cron(2);assert.deepEqual([state(w,'#genel'),w.move('#genel').stats.ok,sent(w,'genel').length],['send paused 0',17,17]);
  // ClickUp takes five minutes to refuse one message. By then the next run has moved that one and all the others.
  await a.op('#genel','start');let slow=0;w.fault=async r=>{if(r.method!=='POST'||!/genel 20$/.test(r.body?.content||'')||slow++)return;clock.t+=300;await w.cron(3);assert.equal(state(w,'#genel'),'done 0');return new Response('{"err":"no"}',{status:400,headers:{'Content-Type':'application/json'}})};
  await w.cron(2);assert.ok(slow);assert.deepEqual([state(w,'#genel'),w.move('#genel').stats.ok,w.move('#genel').stats.fix],['done 0',60,0]);assert.equal(w.get("SELECT COUNT(*) n FROM mc_items WHERE state!='ok'").n,0);assert.equal(new Set(sent(w,'genel')).size,60);
});

test('nobody is asked any more for a channel whose transfer was cancelled',async()=>{
  const w=world(people());place(w,'C1','genel',['U1','U2'],6);const a=await w.client('U1').login(),b=await w.client('U2').login(),asked=async()=>[(await b.api('board')).needs.map(n=>n.entry.label),(await a.api('people')).people.find(p=>p.label==='Baran').needs];
  await a.allow('#genel');await w.cron(2);await a.op('#genel','start');await w.cron(1);assert.equal(state(w,'#genel'),'send perm 1');assert.deepEqual(await asked(),[['#genel'],['#genel']]);
  await a.op('#genel','out');assert.deepEqual(await asked(),[[],[]]);
  // A permission that comes later does not bring it back. Who gave it reads what became of the channel.
  await b.allow('#genel');await w.cron(3);assert.equal(state(w,'#genel'),'out cancel 0');assert.equal(w.shown().length,0);const his=await visit(b);await his.go('izinler');assert.match(his.text(),/#genelİptal edildi\. Bitiş/);
  await a.op('#genel','in');await w.cron(1);await a.op('#genel','start');await w.cron(2);assert.equal(state(w,'#genel'),'done 0');assert.equal(sent(w,'genel').length,6);
});

test('a conversation is cancelled by the person who moves it, and their other ones go on',async()=>{
  const w=world(people());for(const [id,other,n] of [['D1','U1',40],['D2','U3',8]]){w.slack[id]={id,members:['U2',other]};w.history[id]=lines(id,['U2',other],n)}
  const a=await w.client('U1').login(true),b=await w.client('U2').login(true),e=await w.client('U3').login(true),choose=async(...ids)=>b.api('moveDMs',{...approval,sources:(await b.dms()).filter(x=>ids.includes(x.entry.id))});
  await choose('D1','D2');const before=permissions(w),id=w.get("SELECT id FROM mc_moves WHERE source='D1'").id,cancel=c=>c.api('move',{id,op:'out',confirmed:true});
  // Neither the migration owner nor the other person in it can do that.
  at(w,'D1',15,async()=>{for(const c of [a,e])assert.match((await cancel(c)).error,/bulunamadı/);assert.equal((await cancel(b)).ok,true)});await w.cron(4);
  assert.deepEqual([sent(w,'D1').length,sent(w,'D2').length],[15,8]);assert.equal(permissions(w),before);
  const seen=await b.api('board');assert.deepEqual([seen.dms.map(m=>m.source+' '+m.stage),seen.cancelled],[['D2 done'],[{source:'D1',ok:15}]]);assert.equal(!!seen.dm,true,'the permission for moving conversations is still there');
  assert.deepEqual((await a.api('people')).people.find(p=>p.label==='Baran').dms,{n:1,done:1,ok:8,left:0,fix:0});assert.ok((await a.api('events')).events.some(x=>x.text==='DM · Aktarım iptal edildi'),'without a name');
  // Chosen again, it goes on where it stopped.
  await choose('D1');assert.deepEqual((await b.api('board')).cancelled,[]);await w.cron(3);assert.deepEqual(sent(w,'D1').sort(),lines('D1',['U2'],40).map(m=>m.text).sort());
});

test('cancelled in its first run, a conversation still goes on in the same place, even when somebody has left by then',async()=>{
  const w=world(people());w.slack.D1={id:'D1',members:['U1','U2']};w.history.D1=lines('D1',['U1','U2'],40);await w.client('U1').login(true);const b=await w.client('U2').login(true),choose=async()=>b.api('moveDMs',{...approval,sources:await b.dms()});
  await choose();at(w,'D1',15,()=>b.api('move',{id:w.get('SELECT id FROM mc_moves').id,op:'out',confirmed:true}));await w.cron(2);assert.equal(sent(w,'D1').length,15);
  w.users.U1.deleted=true;await choose();await w.cron(3);assert.deepEqual([sent(w,'D1').length,new Set(sent(w,'D1')).size],[40,40]);assert.deepEqual(Object.values(w.channels).map(c=>c.type),['DM']);
});

test('cancelling the look for new messages leaves a finished transfer finished',async()=>{
  const w=world(people());place(w,'C1','genel',['U1'],5);const a=await w.client('U1').login();await a.allow('#genel');await w.cron(2);await a.op('#genel','start');await w.cron(2);
  const {finished}=w.move('#genel');assert.equal(state(w,'#genel'),'done 0');assert.match((await a.op('#genel','out')).error,/Aktarımı bitmiş/);
  w.history.C1.push(...lines('genel',['U1'],30,6));await a.op('#genel','sync');at(w,'genel',12,()=>a.op('#genel','out'));await w.cron(3);
  const m=w.move('#genel');assert.deepEqual([row(m),m.finished,m.stats.ok,m.stats.left],[['done','',0,null,0],finished,12,23]);assert.equal(sent(w,'genel').length,12);assert.ok((await a.api('events')).events.some(e=>e.text==='#genel · Yeni mesajların aktarımı iptal edildi'));
  await a.op('#genel','sync');await w.cron(3);assert.equal(state(w,'#genel'),'done 0');assert.equal(new Set(sent(w,'genel')).size,35);assert.equal(sent(w,'genel').length,35);
});

test('a channel that was deleted in ClickUp is left out, nothing of it is there any more',async()=>{
  const w=world(people());place(w,'C1','genel',['U1'],60);const a=await w.client('U1').login();await a.allow('#genel');await w.cron(2);await a.op('#genel','start');at(w,'genel',20,()=>a.op('#genel','pause'));await w.cron(2);
  delete w.channels[w.move('#genel').target];await a.api('lost');assert.equal(state(w,'#genel'),'send lost 0');const ui=await visit(a);await ui.go('kanallar');await ui.click(/^#genel/);assert.ok(buttons(ui,/^#genel/).includes('Kapsam dışına al'));assert.ok(!buttons(ui,/^#genel/).includes('İptal et'));
  await press(ui,/^#genel/,/^Kapsam dışına al$/);assert.equal(state(w,'#genel'),'out 0');assert.match(ui.text(),/#genelKapsam dışı/);assert.doesNotMatch(ui.text(),/İptal edildi/);
});

test('cancelled while its history is being cleared, a channel does not start over',async()=>{
  const w=world(people());place(w,'C1','genel',['U1'],6);const a=await w.client('U1').login();await a.allow('#genel');await w.cron(2);await a.op('#genel','start');await w.cron(2);delete w.channels[w.move('#genel').target];await a.api('lost');
  const prepare=w.env.DB.prepare;let once=false;w.env.DB.prepare=sql=>{const st=prepare(sql);return /DELETE FROM mc_items/.test(sql)&&!once?{...st,bind:(...x)=>({run:async()=>{once=true;assert.equal((await a.op('#genel','out')).ok,true);return st.bind(...x).run()}})}:st};
  const there=()=>w.shown().filter(m=>w.channels[m.channel]).length;
  assert.match((await a.op('#genel','again')).error,/Bu sırada iptal edildi/);assert.ok(once);await w.cron(2);assert.deepEqual([state(w,'#genel'),there()],['done 0',0]);
  w.env.DB.prepare=prepare;await a.api('lost');assert.equal(state(w,'#genel'),'done lost 0','it is still known to be deleted');await a.op('#genel','again');await w.cron(3);assert.deepEqual([state(w,'#genel'),there()],['done 0',6]);
});

test('what is left out stays out: during its scan, and when somebody decides about single messages later',async()=>{
  const w=world(people());place(w,'C1','genel',['U1'],900);place(w,'C2','red',['U1'],3);const a=await w.client('U1').login();await a.allow('#genel');
  let pages=0;w.fault=async r=>{if(/conversations\.history$/.test(r.path)&&++pages===2){w.fault=null;assert.equal((await a.op('#genel','out')).ok,true)}};await w.cron(3);
  assert.equal(pages,2);assert.deepEqual(row(w.move('#genel')),['out','',0,null,0],'its transfer had not been started, so none was cancelled');assert.ok((await a.api('events')).events.some(e=>e.text==='#genel · Kapsam dışına alındı'));
  // ClickUp refused every message of this one. Trying one again waits until the channel is included again.
  await a.allow('#red');await w.cron(1);await a.op('#red','start');w.fault=async r=>r.method==='POST'&&/messages$/.test(r.path)?new Response('{"err":"no"}',{status:400,headers:{'Content-Type':'application/json'}}):null;await w.cron(2);w.fault=null;
  assert.deepEqual([state(w,'#red'),w.move('#red').stats.fix],['done 0',3]);await a.op('#red','out');assert.equal(state(w,'#red'),'out 0');
  const {id}=w.move('#red');for(const {ts:t} of (await a.api('issues',{id})).rows)assert.equal((await a.api('resolve',{id,ts:t,how:'retry'})).ok,true);await w.cron(2);assert.equal(state(w,'#red'),'out 0');assert.equal(sent(w,'red').length,0);
  await a.op('#red','in');await w.cron(1);await a.op('#red','start');await w.cron(2);assert.deepEqual([state(w,'#red'),sent(w,'red').length],['done 0',3]);
});

test('access that was opened on behalf of a member ends with the channel, even when a run is just opening it',async()=>{
  const company=async()=>{const w=world(people(),{MIGRATION_ADMINS:'u1@example.org'});place(w,'C1','plan',['U2','U3'],8,{priv:true,members:['U2','U3']});place(w,'C2','baran',['U2'],2,{priv:true,members:['U2']});
    const a=await w.client('U1').login(),b=await w.client('U2').login(true);await w.client('U3').login(true);await b.allow('#baran');await b.api('shareIndex',{approved:true});await a.api('behalf',{on:true,confirmed:true});await a.api('add',{source:(await a.api('coverage')).channels.find(c=>c.label==='#plan').source});return {w,a,b}};
  const lent=w=>w.get("SELECT COUNT(*) n FROM mc_jobs WHERE flag='lent' AND secret IS NOT NULL").n,own=w=>JSON.stringify(w.all("SELECT * FROM mc_jobs WHERE flag=''"));
  let {w,a,b}=await company();await w.cron(1);await a.op('#plan','start');at(w,'plan',3,async()=>{assert.equal(lent(w),1);await a.op('#plan','out')});const before=own(w);await w.cron(2);
  assert.deepEqual([state(w,'#plan'),lent(w),sent(w,'plan').length],['out cancel 0',0,3]);assert.equal(own(w),before);assert.deepEqual((await b.api('board')).spoken,[]);
  ({w,a,b}=await company());await w.cron(1);await a.op('#plan','start');at(w,'plan',3,()=>a.op('#plan','pause'));await w.cron(2);assert.deepEqual([state(w,'#plan'),lent(w)],['send paused 0',1],'a pause keeps it');
  ({w,a,b}=await company());let once=false;w.fault=async r=>{if(/conversations\.info$/.test(r.path)&&r.q.channel==='C1'&&!once){once=true;await a.op('#plan','out')}};await w.cron(2);
  assert.ok(once);assert.deepEqual([state(w,'#plan'),lent(w)],['out 0',0]);assert.ok(w.get("SELECT 1 AS ok FROM mc_jobs WHERE flag='ended'"),'it had been opened by then');
});

test('the channel page: cancelling stands next to pausing, asks first, and works for several at once',async()=>{
  const w=world(people());for(const [id,name,who,n] of [['C1','bir',['U1'],400],['C2','iki',['U1'],400],['C3','üç',['U1','U2'],6],['C4','dört',['U2'],4],['C5','beş',['U1'],500]])place(w,id,name,who,n);
  for(const [id,name] of [['C6','altı'],['C7','yedi']]){place(w,id,name,['U1'],3);for(const k of ['x','y'])w.channels[k+id]={id:k+id,type:'CHANNEL',name,visibility:'PUBLIC',members:['1']}}   // ClickUp has two of each
  w.fault=async r=>r.method==='POST'&&/bir 3$/.test(r.body?.content||'')?new Response('{"err":"no"}',{status:400,headers:{'Content-Type':'application/json'}}):null;
  const a=await w.client('U1').login(),first=['#bir','#iki','#üç','#dört','#altı','#yedi'];await a.allow(...first);await w.cron(3);for(const l of first)await a.op(l,'start');await w.cron(1);await a.allow('#beş');await a.op('#beş','pause');
  const ui=await visit(a),filter=async name=>{await ui.click(new RegExp('^'+name))};await ui.go('kanallar');assert.equal(ui.find('button',/aktarımı iptal et$/).length,0,'only where a state was chosen');
  await filter('Karar bekleyen');await ui.click(/^2 aktarımı iptal et$/);assert.match(ui.text('box'),/#altı, #yedi/);await ui.click(/^Geri dön$/,'box');await filter('Süren');
  assert.deepEqual([buttons(ui,/^#bir/),buttons(ui,/^#beş/)],[['Duraklat','İptal et'],['Devam ettir']],'only a transfer that was started can be cancelled');
  await press(ui,/^#bir/,/^Duraklat$/);assert.deepEqual(buttons(ui,/^#bir/),['Devam ettir','İptal et']);
  // The question says what happens to the messages on both sides. Going back changes nothing.
  await press(ui,/^#bir/,/^İptal et$/);assert.match(ui.text('box'),/#bir aktarımı iptal edilsin mi\?.*Taşınmış mesajlar ClickUp’ta kalır, sıradakiler taşınmaz\. Slack’ten hiçbir şey silinmez.*“Kapsam dışı” listesine geçer.*hiçbir mesaj iki kez gönderilmez/);assert.doesNotMatch(ui.text('box'),/bitmiş|Sohbet|Vazgeç/);
  await ui.click(/^Geri dön$/,'box');assert.equal(state(w,'#bir'),'send paused 0');await press(ui,/^#bir/,/^İptal et$/);await ui.click(/^Aktarımı iptal et$/,'box');assert.equal(state(w,'#bir'),'out cancel 0');assert.match(ui.text('toasts'),/Aktarım iptal edildi/);assert.equal(ui.find('li',/^#bir/).length,0);
  // Left out, it says how much is in ClickUp, and the details offer nothing but to include it again.
  await filter('Kapsam dışı');const {ok:n,fix}=w.move('#bir').stats;assert.ok(n>0);assert.equal(fix,1);assert.match(ui.text(),new RegExp('#birİptal edildi, '+n+' mesajı ClickUp’ta'));await ui.click(/^#bir/);assert.match(ui.text(),new RegExp('Slack’te kalan'+(399-n)+' mesaj'));assert.doesNotMatch(ui.text(),/Sırada|Mesajı sırada olanlar/);assert.deepEqual(buttons(ui,/^#bir/),['Kapsama al']);
  // Channels that wait for somebody are cancelled in their details, or all together. The one in between keeps its own way out.
  await filter('İzin bekleyen');await ui.click(/^#üç/);assert.deepEqual(buttons(ui,/^#üç/),['Hatırlatmayı kopyala','Hedefi seç','Geçmişi yeniden tara','Duraklat','İptal et']);
  await ui.click(/^2 aktarımı iptal et$/);assert.match(ui.text('box'),/2 aktarım iptal edilsin mi\?.*#dört, #üç/);await ui.click(/^Hepsini iptal et$/,'box');assert.match(ui.text('toasts'),/2 aktarım iptal edildi/);assert.deepEqual([state(w,'#üç'),state(w,'#dört')],['out cancel 0','out cancel 0']);assert.match(ui.text(),/Kapsam dışı3/);
  // Included again it is ready, and there is still a way out.
  await filter('Kapsam dışı');await press(ui,/^#bir/,/^Kapsama al$/);await w.cron(1);await ui.advance(70000);await filter('Hazır');assert.deepEqual(buttons(ui,/^#bir/).slice(0,1),['Başlat']);assert.ok(buttons(ui,/^#bir/).includes('İptal et'));assert.ok(!buttons(ui,/^#bir/).includes('Kapsam dışına al'));
  // The same question in English.
  await ui.click(/^English$/,'account');await ui.click(/^Ready/);await press(ui,/^#bir/,/^Cancel$/);assert.match(ui.text('box'),/Cancel the transfer of #bir\?.*stay in ClickUp, the others do not move.*goes to the list “Left out”.*Go back.*Cancel transfer/);assert.deepEqual(leftovers(ui.text('box').replace('#bir','')),[]);
});

test('a scan that was paused or failed goes on as a scan, nobody has started its transfer',async()=>{
  const w=world(people());place(w,'C1','bir',['U1'],5);place(w,'C2','iki',['U1'],5);const a=await w.client('U1').login();await a.allow('#bir','#iki');for(const l of ['#bir','#iki'])await a.op(l,'pause');
  const ui=await visit(a);await ui.go('kanallar');await press(ui,/^#bir/,/^Devam ettir$/);assert.match(ui.text('toasts'),/Tarama sürüyor/);await w.cron(2);assert.deepEqual([state(w,'#bir'),w.shown().length],['send ready 0',0]);
  await a.op('#bir','pause');await ui.advance(70000);await ui.click(/^Süren/);await ui.click(/^Duraklatılan 2 aktarımı sürdür$/);await w.cron(2);assert.deepEqual([state(w,'#bir'),state(w,'#iki'),w.shown().length],['send ready 0','send ready 0',0]);
  // ClickUp refuses to say what it has. Trying again counts once more, it does not send anything.
  await a.op('#iki','sync');w.fault=async r=>r.method==='GET'&&/\/chat\/channels$/.test(r.path)?new Response('{"err":"no"}',{status:403,headers:{'Content-Type':'application/json'}}):null;await w.cron(1);w.fault=null;assert.equal(w.move('#iki').code,'error');
  await ui.advance(70000);await ui.click(/^Karar bekleyen/);await press(ui,/^#iki/,/^Yeniden dene$/);await w.cron(2);assert.deepEqual([state(w,'#iki'),w.shown().length],['send ready 0',0]);
  // One that was started goes on sending.
  await a.op('#bir','start');await a.op('#bir','pause');await ui.advance(70000);await ui.click(/^Süren/);await press(ui,/^#bir/,/^Devam ettir$/);assert.match(ui.text('toasts'),/Aktarım sürüyor/);assert.equal(state(w,'#bir'),'send 1');await w.cron(2);assert.equal(sent(w,'bir').length,5);
});

test('the page for conversations: a cancelled one can be chosen again, but is never swept along with the rest',async()=>{
  const w=world({...people(),U4:{email:'u4@example.org',cu:'4',name:'Deniz'}});for(const [id,members,n] of [['D1',['U1','U2'],300],['D2',['U2','U3'],300],['G1',['U1','U2','U3'],300],['D3',['U2'],5],['D4',['U2','U4'],5]]){w.slack[id]={id,members};w.history[id]=lines(id,members,n)}
  await w.client('U1').login(true);await w.client('U3').login(true);await w.client('U4').login(true);const b=await w.client('U2').login(true),all=await b.dms(),move=(...ids)=>b.api('moveDMs',{...approval,sources:all.filter(x=>ids.includes(x.entry.id))});await move('D3');await w.cron(2);await move('D1','D2','G1');await w.cron(1);
  const ui=await visit(b);await ui.go('sohbetler');assert.deepEqual(buttons(ui,/^Ada(?!,)/),['Duraklat','İptal et']);await press(ui,/^Ada(?!,)/,/^İptal et$/);
  assert.match(ui.text('box'),/Ada sohbetinin aktarımı iptal edilsin mi\?.*Taşınmış mesajlar ClickUp’ta kalır.*“Taşınmayı bekleyenler” listesine döner.*Sohbet aktarımı iznin açık kalır.*“İzinler”/);await ui.click(/^Aktarımı iptal et$/,'box');
  const ok=w.get("SELECT json_extract(stats,'$.ok') n,stage FROM mc_moves WHERE source='D1'");assert.equal(ok.stage,'out');assert.match(ui.text(),new RegExp('Ada'+(ok.n?'İptal edildi, '+ok.n+' mesajı ClickUp’ta':'İptal edildi')+'\\. Karşı taraf izin verdi'));assert.ok(!ui.find('li',/^Ada(?!,)/)[0].textContent.includes('Duraklat'));
  // "Select all" takes the one that was never chosen, not the one somebody cancelled.
  await ui.click(/^Görünenleri seç$/);assert.match(ui.text(),/1 sohbet seçildi/);await ui.click(/^Seçimi kaldır$/);
  // The remaining two at once. A group is a list of names itself, so the names are kept apart.
  await ui.click(/^2 aktarımı iptal et$/);assert.match(ui.text('box'),/2 aktarım iptal edilsin mi\?(Ada, Ece; Ece|Ece; Ada, Ece)/);await ui.click(/^Hepsini iptal et$/,'box');assert.deepEqual((await b.api('board')).dms.map(m=>m.source),['D3']);assert.equal(ui.find('button',/aktarımı iptal et$/).length,0);
  await ui.go('ozet');assert.match(ui.text(),/1 \/ 1 sohbet bitti/);await ui.go('sohbetler');
  // Chosen by hand it goes on, and arrives complete.
  const left=sent(w,'D1').length;await ui.check(/^Ada(?!,)/);await ui.click(/^1 sohbeti taşı$/);await ui.click(/^Aktarımı başlat$/,'box');await w.cron(6);assert.ok(left<300);assert.deepEqual([sent(w,'D1').length,new Set(sent(w,'D1')).size],[300,300]);
  // Finished, there is nothing to cancel any more. New messages are another matter.
  await ui.advance(70000);assert.deepEqual(buttons(ui,/^Ada(?!,)/),['Yeni mesajları al']);w.history.D1.push(...lines('D1',['U2'],3,301));await press(ui,/^Ada(?!,)/,/^Yeni mesajları al$/);await press(ui,/^Ada(?!,)/,/^İptal et$/);
  assert.match(ui.text('box'),/Daha önce bitmişti, bitenler arasında kalır\. Yalnızca yeni mesajların aktarımı durur/);assert.doesNotMatch(ui.text('box'),/Taşınmayı bekleyenler/);await ui.click(/^Aktarımı iptal et$/,'box');assert.match(ui.text(),/AdaBitti/);await w.cron(2);assert.equal(sent(w,'D1').length,300);
});

test('the sample company of the preview cancels like the Worker',()=>{
  const page={};new Function('globalThis',readFileSync(new URL('../src/ui/demo.js',import.meta.url),'utf8'))(page);const ask=(action,more)=>page.demo.answer({action,...more},'tr'),out=m=>ask('move',{id:m.id,op:'out'}),again=m=>ask('board').channels.find(x=>x.id===m.id);
  const [going,ready,done]=[m=>m.run&&m.stage==='send'&&m.goal==='send'&&!m.code,m=>m.code==='ready',m=>m.stage==='done'&&m.finished].map(f=>ask('board').channels.find(f));
  for(const [m,want] of [[going,['out','cancel']],[ready,['out','']]]){out(m);const x=again(m);assert.deepEqual([x.stage,x.code,x.run],[...want,false]);assert.match(ask('events').events[0].text,want[1]?/Aktarım iptal edildi/:/Kapsam dışına alındı/)}
  ask('move',{id:done.id,op:'sync'});out(done);assert.deepEqual([again(done).stage,again(done).code],['done','']);ask('move',{id:going.id,op:'in'});assert.deepEqual([again(going).code,again(going).stats.ok],['ready',going.stats.ok]);
  page.demo.show('staff',2);const talk=ask('board').dms.find(m=>m.run);out(talk);assert.ok(!ask('board').dms.some(m=>m.id===talk.id));assert.deepEqual(ask('board').cancelled,[{source:talk.source,ok:talk.stats.ok}]);
  ask('moveDMs',{sources:ask('listDMs').sources.filter(x=>x.entry.id===talk.source)});const back=ask('board').dms.find(m=>m.id===talk.id);assert.deepEqual([back.stage,back.run,back.code,ask('board').cancelled],['send',true,'',[]]);
});
