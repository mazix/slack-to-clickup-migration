// Channels allowed on behalf of connected members: whose account sends what, and who has the last word.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {world,ts,clock,approval,site} from './sim.mjs';
import {visit} from './dom.mjs';

const DAY=86400,people=()=>({U1:{email:'u1@example.org',cu:'1',name:'Ada'},U2:{email:'u2@example.org',cu:'2',name:'Baran'},U3:{email:'u3@example.org',cu:'3',name:'Ece'},U4:{email:'u4@example.org',cu:'4',name:'Deniz'},U5:{email:'u5@example.org',cu:'5',name:'Can'},UX:{email:'x@example.org',name:'Cem',deleted:true}});
const channel=(w,id,name,authors,extra={})=>{w.slack[id]={id,name,priv:true,members:['U1','U2','U3','U4','U5'],...extra};w.history[id]=authors.map((user,i)=>({ts:ts(i+1),user,text:user+' '+name+' '+i}))};
// Who sent it, whether it says "archive", and what it says.
const sent=(w,name)=>w.shown().map(m=>[m.user_id,/^Slack arşivi/.test(m.content)?'arşiv':'kendi',m.content.split('\n').pop()]).filter(m=>m[2].includes(' '+name+' ')).map(([by,how,text])=>[text.split(' ')[0],by,how].join(' '));
const perms=w=>JSON.stringify([w.all('SELECT * FROM mc_jobs ORDER BY id'),w.all('SELECT * FROM mc_dm_grants ORDER BY actor'),w.all('SELECT * FROM mc_login ORDER BY login')]);
const waits=(w,label)=>{const m=w.move(label);return m.code==='perm'?JSON.parse(m.flag).tr.split(' · ')[1]:m.code||m.stage},yes={on:true,confirmed:true},no={on:false,confirmed:true};
const authors=async(c,label)=>Object.fromEntries((await c.api('board')).channels.find(m=>m.label===label).authors.map(a=>[a.name,a.state+' '+a.tie]));
const mine=async c=>{const b=await c.api('board');return [b.needs.map(n=>n.entry.label),b.spoken.map(x=>x.label)]};
const only=vars=>world(people(),{MIGRATION_ADMINS:'u1@example.org',...vars});

test('connected authors write from their own accounts once the owner answers for them',async()=>{
  const w=only();channel(w,'C1','ekip',['U1','U2','U3','U4','U5','UX','U2']);channel(w,'C2','başka',['U4']);
  // Baran connected with the DM permission, Deniz without it but allowed another channel, Can cleared every box, Ece never came.
  const a=await w.client('U1').login(),b=await w.client('U2').login(true),d=await w.client('U4').login(),c=await w.client('U5').login();
  await a.allow('#ekip');await d.allow('#başka');await w.cron(2);await a.op('#ekip','start');await w.cron(1);
  assert.equal(waits(w,'#ekip'),'Baran, Ece, Deniz ve 1 kişi');assert.deepEqual(await authors(a,'#ekip'),{Ada:'ok on',Baran:'wait on',Ece:'wait off',Deniz:'wait on',Can:'wait off',Cem:'archive off'});assert.deepEqual(await mine(b),[['#ekip'],[]]);
  const before=perms(w);
  for(const [who,extra,what] of [[a,{on:true},/Önce onayla/],[b,yes,/Yalnızca|yalnızca/],[c,yes,/yalnızca/]])assert.match((await who.api('behalf',extra)).error,what);
  assert.equal((await a.api('status')).behalf,false);assert.equal((await a.api('behalf',yes)).ok,true);assert.equal((await a.api('status')).behalf,true);
  // The channel looks again by itself. Only people without any valid permission are left to wait for.
  await w.cron(1);assert.equal(waits(w,'#ekip'),'Ece, Can');assert.deepEqual(await authors(a,'#ekip'),{Ada:'ok on',Baran:'lent on',Ece:'wait off',Deniz:'lent on',Can:'wait off',Cem:'archive off'});assert.equal(sent(w,'ekip').length,0);
  assert.deepEqual([await mine(b),await mine(d),await mine(c)],[[[],['#ekip']],[[],['#ekip']],[['#ekip'],[]]]);
  await a.op('#ekip','options',{archive:true});await w.cron(3);
  assert.deepEqual(sent(w,'ekip'),['U1 1 kendi','U2 2 kendi','U3 1 arşiv','U4 4 kendi','U5 1 arşiv','UX 1 arşiv','U2 2 kendi']);assert.equal(w.move('#ekip').stage,'done');
  assert.equal(perms(w),before,'nobody’s permission was touched or made longer');
  const log=(await a.api('events',{level:'audit'})).events.map(e=>e.text);assert.ok(log.some(t=>/Bütün kanallarda bağlı üyeler adına izin verildi/.test(t)));assert.equal(log.filter(t=>/#ekip · Geçiş sorumlusunun izniyle kendi hesaplarından gönderilecekler · Baran, Deniz/.test(t)).length,1);
});

test('reading a channel still takes the permission of one of its members',async()=>{
  const w=only();channel(w,'C1','ekip',['U1','U2']);channel(w,'C2','sessiz',['U2','U3']);
  const a=await w.client('U1').login(),b=await w.client('U2').login(true);await a.allow('#ekip');await a.api('behalf',yes);w.log.length=0;await w.cron(3);
  const read=()=>[...new Set(w.log.filter(r=>/conversations\.(history|replies)/.test(r.path)).map(r=>r.q.channel))];
  assert.deepEqual(read(),['C1']);assert.equal(w.move('#sessiz'),undefined);
  // Ada's own permission runs out. What the others gave does not open the channel for reading.
  w.db.exec("UPDATE mc_jobs SET expiry=1 WHERE actor='U1'");await a.op('#ekip','sync');w.log.length=0;await w.cron(1);assert.equal(w.move('#ekip').code,'reader');assert.deepEqual(read(),[]);
  await b.allow('#sessiz');await w.cron(1);assert.deepEqual(read(),['C2']);
});

test('everybody has the last word on their own messages, down to the next one',async()=>{
  const w=only(),turns=Array.from({length:12},(_,i)=>i%2?'U2':'U1');channel(w,'C1','ekip',turns);channel(w,'C2','proje',turns);channel(w,'C3','eski',['U1','U2']);
  const a=await w.client('U1').login(),b=await w.client('U2').login(true);await a.allow('#ekip','#proje','#eski');
  // Baran had allowed one channel himself and withdrew it. Nobody allows that one for him again.
  await b.allow('#eski');await b.api('revoke',{id:(await b.api('board')).grants.find(g=>g.label==='#eski').id});
  await a.api('behalf',yes);await w.cron(1);for(const l of ['#ekip','#proje','#eski'])await a.op(l,'start');
  assert.deepEqual(await mine(b),[['#eski'],['#ekip','#proje']]);assert.equal((await authors(a,'#eski')).Baran,'wait no');
  let hit=0;w.afterPost=async row=>{if(/ ekip /.test(row.content)&&++hit===5)assert.equal((await b.api('decline',{source:'C1'})).ok,true)};
  await w.cron(3);assert.equal(sent(w,'ekip').filter(x=>/^U2 2/.test(x)).length,2,'not one more after he said no');assert.deepEqual([waits(w,'#ekip'),waits(w,'#eski'),w.move('#proje').stage],['Baran','Baran','done']);assert.equal(sent(w,'proje').length,12);
  assert.deepEqual(await mine(b),[['#ekip','#eski'],['#proje']]);const gone=(await b.api('board')).grants.filter(g=>g.label==='#ekip');assert.deepEqual(gone.map(g=>[g.active,g.flag]),[[false,'withdrawn']]);
  assert.ok((await a.api('events')).events.some(e=>/#ekip · Adına izin verilmesini reddetti/.test(e.text)&&e.who==='Baran'));
  // His own permission counts as always.
  await b.allow('#ekip');await w.cron(3);assert.equal(w.move('#ekip').stage,'done');assert.equal(sent(w,'ekip').length,12);
  // No channel at all, also none that comes later.
  await b.api('decline',{all:true});assert.deepEqual([(await b.api('board')).apart,await mine(b)],[true,[['#eski'],[]]]);channel(w,'C4','yeni',['U2','U1']);await a.allow('#yeni');await w.cron(1);await a.op('#yeni','start');await w.cron(1);assert.equal(waits(w,'#yeni'),'Baran');
  await b.api('decline',{all:false});await w.cron(3);assert.equal(w.move('#yeni').stage,'done');assert.deepEqual(sent(w,'yeni'),['U2 2 kendi','U1 1 kendi']);assert.equal(waits(w,'#eski'),'Baran','a channel he withdrew stays withdrawn');
  for(const x of [{source:'C9'},{source:5},{}])assert.match((await b.api('decline',x)).error,/bulunamadı/);assert.match((await (await w.client('U3').login()).api('decline',{source:'C1'})).error,/bulunamadı/,'only authors have something to withdraw');
});

test('it ends with the permission it rests on, for one channel or for all of them',async()=>{
  const w=only();for(const [id,name] of [['C1','bir'],['C2','iki'],['C3','üç']])channel(w,id,name,['U2','U1']);
  const a=await w.client('U1').login(),b=await w.client('U2').login(true);await a.allow('#bir','#iki','#üç');await a.api('behalf',yes);await a.op('#iki','options',{behalf:false});await w.cron(1);
  assert.deepEqual([(await authors(a,'#bir')).Baran,(await authors(a,'#iki')).Baran],['lent on','wait on']);for(const l of ['#bir','#iki'])await a.op(l,'start');await w.cron(3);
  assert.equal(w.move('#bir').stage,'done');assert.equal(waits(w,'#iki'),'Baran','a channel can be left out of it');assert.match((await a.api('events')).events.map(e=>e.text).join('\n'),/#iki · Seçenekler .* · bağlı üyeler adına izin kapalı/);
  // Seven days after Baran connected it is over, without anybody doing anything.
  const {expires}=w.get('SELECT expires FROM mc_dm_grants');clock.t=expires;await a.login();await a.allow('#üç');await a.op('#üç','start');await w.cron(2);assert.equal(waits(w,'#üç'),'Baran');assert.equal((await authors(a,'#üç')).Baran,'wait off');
  await b.login(true);await w.cron(2);assert.equal(w.move('#üç').stage,'done');
  // Withdrawing the DM permission takes the access away as well.
  w.history.C1.push({ts:ts(5000),user:'U2',text:'U2 bir 9'});await b.api('revokeDM',{approved:true});await a.allow('#bir');await a.op('#bir','sync');await w.cron(2);assert.equal(waits(w,'#bir'),'Baran');
  // One channel alone, then switched off everywhere. The exception stays one when it is switched on again.
  await b.api('grantDM',approval);await a.api('behalf',no);await a.op('#bir','options',{behalf:true});assert.deepEqual([(await authors(a,'#bir')).Baran,(await a.api('status')).behalf],['lent on',false]);
  await a.api('behalf',no);assert.equal((await authors(a,'#bir')).Baran,'wait on');await a.api('behalf',yes);assert.deepEqual([(await authors(a,'#bir')).Baran,(await authors(a,'#iki')).Baran],['lent on','wait on']);
});

test('whoever connects later is covered at once, and only the owner decides about others',async()=>{
  const w=only({MIGRATION_ADMINS:'u1@example.org,u4@example.org',MIGRATION_OWNER:'u1@example.org'});channel(w,'C1','ekip',['U1','U2','U3']);
  const a=await w.client('U1').login(),other=await w.client('U4').login();await a.allow('#ekip');await a.api('behalf',yes);await w.cron(1);await a.op('#ekip','start');await w.cron(1);assert.equal(waits(w,'#ekip'),'Baran, Ece');
  assert.match((await other.api('behalf',no)).error,/yalnızca geçiş sorumlusu/);assert.match((await other.op('#ekip','options',{behalf:false})).error,/yalnızca geçiş sorumlusu/);assert.equal((await other.op('#ekip','options',{bots:true})).ok,true);
  assert.deepEqual([await authors(other,'#ekip'),await authors(a,'#ekip')],[{Ada:'ok ',Baran:'wait ',Ece:'wait '},{Ada:'ok on',Baran:'wait off',Ece:'wait off'}],'who is connected is the owner’s to know');
  // Nobody has to press anything: signing in with the box ticked is enough, the channel does not sleep until its next check.
  await w.cron(1);assert.ok(w.move('#ekip').next>clock.t+600);await w.client('U2').login(true);assert.equal(w.move('#ekip').next,0);await w.cron(1);assert.equal(waits(w,'#ekip'),'Ece');
  await w.client('U3').login(true);await w.cron(3);assert.deepEqual(sent(w,'ekip'),['U1 1 kendi','U2 2 kendi','U3 3 kendi']);
  // Someone who was taken out of the private channel does not learn of it here, and does not write there either.
  channel(w,'C2','dar',['U1','U2']);await a.allow('#dar');await w.cron(1);w.slack.C2.members=['U1'];await a.op('#dar','start');await w.cron(2);assert.deepEqual(sent(w,'dar'),['U1 1 kendi','U2 1 arşiv']);assert.deepEqual((await mine(await w.client('U2').login()))[1],['#ekip']);
  // Conversations have nothing to do with it.
  w.slack.D1={id:'D1',members:['U1','U5']};w.history.D1=[{ts:ts(1),user:'U1',text:'d1'},{ts:ts(2),user:'U5',text:'d2'}];await a.api('moveDMs',{...approval,sources:(await a.dms()).filter(x=>x.entry.id==='D1')});const id=w.get("SELECT id FROM mc_moves WHERE kind!='channel'").id;
  assert.match((await a.api('move',{id,op:'options',confirmed:true,behalf:true})).error,/yalnızca geçiş sorumlusu/);
});

test('only a valid permission of the same account counts, and a no only for whoever said it',async()=>{
  const w=only();channel(w,'C1','ekip',['U1','U2','U4','U2','U4','U4']);channel(w,'C2','başka',['U4','U5']);channel(w,'C3','takas',['U1','U4']);channel(w,'C4','geç',['U1','U5']);
  const a=await w.client('U1').login(),b=await w.client('U2').login(true),d=await w.client('U4').login();await a.allow('#ekip','#takas','#geç');await d.allow('#başka');await a.api('behalf',yes);await w.cron(1);
  const both=async()=>{const x=await authors(a,'#ekip');return [x.Baran,x.Deniz]},put=sql=>w.db.exec(sql);assert.deepEqual(await both(),['lent on','lent on']);
  await b.api('decline',{source:'C1'});assert.deepEqual(await both(),['wait no','lent on']);
  // He allows the channel himself after that. When this has run out, his last word was not a no any more.
  await b.allow('#ekip');assert.equal((await both())[0],'ok on');put("UPDATE mc_jobs SET expiry=1 WHERE actor='U2'");await w.cron(1);assert.deepEqual(await both(),['lent on','lent on']);
  // What ran out counts for nothing, even before it is cleaned up. Terms of 2.x covered old messages only.
  const {expires}=w.get('SELECT expires FROM mc_dm_grants'),{expiry}=w.get("SELECT expiry FROM mc_jobs WHERE actor='U4'");
  put('UPDATE mc_dm_grants SET expires=1');assert.deepEqual(await both(),['wait off','lent on']);put('UPDATE mc_dm_grants SET expires='+expires);
  put("UPDATE mc_jobs SET expiry=1 WHERE actor='U4'");assert.deepEqual(await both(),['lent on','wait off']);put("UPDATE mc_jobs SET terms=1,expiry="+expiry+" WHERE actor='U4'");assert.deepEqual(await both(),['lent on','wait off']);put("UPDATE mc_jobs SET terms=2 WHERE actor='U4'");assert.deepEqual(await both(),['lent on','lent on']);
  // Channels that are held back or left out are not listed, nothing of them moves.
  assert.deepEqual((await mine(d))[1],['#ekip','#takas']);put("UPDATE mc_moves SET stats=json_set(stats,'$.held',json('true')) WHERE label='#takas'");assert.deepEqual((await mine(d))[1],['#ekip']);
  put("UPDATE mc_moves SET stats=json_remove(stats,'$.held') WHERE label='#takas'");await a.op('#takas','out');assert.deepEqual((await mine(d))[1],['#ekip']);await a.op('#takas','in');assert.deepEqual((await mine(d))[1],['#ekip','#takas']);
  // The permission it rests on is asked again with every message as well.
  const other=(await d.api('board')).grants.find(g=>g.active).id;let hit=0;w.afterPost=async row=>{if(/^U4 ekip |\nU4 ekip /.test(row.content)&&++hit===1)await d.api('revoke',{id:other})};
  await a.op('#ekip','start');await w.cron(2);assert.deepEqual(sent(w,'ekip'),['U1 1 kendi','U2 2 kendi','U4 4 kendi','U2 2 kendi']);assert.equal(waits(w,'#ekip'),'Deniz');
  // Her address belongs to another ClickUp account by now. Nothing is sent from the one she had connected.
  await d.allow('#başka');w.users.U4.cu='44';await w.cron(2);assert.equal(waits(w,'#ekip'),'Deniz');assert.equal(sent(w,'ekip').length,4);w.users.U4.cu='4';clock.t+=1800;await w.cron(2);assert.equal(w.move('#ekip').stage,'done');
  // Any channel somebody allows wakes the others that wait for them, too.
  await a.op('#geç','start');await w.cron(1);const c=await w.client('U5').login();assert.equal(waits(w,'#geç'),'Can');assert.ok(w.move('#geç').next>clock.t);await c.allow('#başka');assert.equal(w.move('#geç').next,0);await w.cron(1);assert.deepEqual(sent(w,'geç'),['U1 1 kendi','U5 5 kendi']);
});

test('the owner reads who is left out, other administrators only see the choice',async()=>{
  const w=only({MIGRATION_ADMINS:'u1@example.org,u4@example.org',MIGRATION_OWNER:'u1@example.org'});for(const [id,name] of [['C1','ekip'],['C2','proje']])channel(w,id,name,['U1','U2','U3']);channel(w,'C3','ikili',['U1','U2']);
  const a=await w.client('U1').login(),b=await w.client('U2').login(true),c=await w.client('U3').login(true),other=await w.client('U4').login();await a.allow('#ekip','#proje','#ikili');await c.allow('#ekip');for(const g of (await c.api('board')).grants)await c.api('revoke',{id:g.id});
  await w.cron(1);for(const l of ['#ekip','#proje','#ikili'])await a.op(l,'start');await w.cron(1);const ui=await visit(a),box=page=>{const n=page.find('label',/^Bağlı üyeler adına izin ver/)[0].all().find(n=>n.tag==='input');return [n.checked,n.disabled]};
  // Moving without waiting would hand Baran's messages to somebody else's account, although he is connected.
  await ui.go('kanallar');await ui.click(/^İzin bekleyen/);await ui.click(/^İzin beklemeden taşı$/);assert.match(ui.text('box'),/Bunların 2 tanesi hesabını bağlamış/);await ui.click(/^Vazgeç$/,'box');
  await ui.click(/^Bağlı üyeler adına izin ver$/);assert.match(ui.text('box'),/Şu anda 3 kanalda 2 kişi: Baran, Ece/);assert.match(ui.text('box'),/Reddettikleri kanallarda şu kişiler yine beklenir: Ece/);await ui.click(/^Vazgeç$/,'box');
  await ui.click(/^#ekip/);assert.deepEqual(box(ui),[false,false]);assert.match(ui.text(),/#ekipİzin bekleniyor: Baran, Ece/);assert.match(ui.text(),/#ikiliİzin bekleniyor: Baran/);
  // The rows follow at once, although the server looks at the channels a little later.
  await a.api('behalf',yes);await ui.advance(70000);assert.deepEqual(box(ui),[true,false]);assert.match(ui.text(),/#ekipİzin bekleniyor: Ece/);assert.match(ui.text(),/İzin bekleyen1/);await ui.click(/^Tümü/);for(const l of ['#ikili','#proje'])assert.match(ui.text(),new RegExp(l+'İzinler tamam, birazdan sürecek'));assert.equal(ui.find('button',/hatırlatma kopyala$/).length,0);
  // Once it has looked, its answer counts: Baran took the app off his ClickUp account, so his permission is of no use.
  w.users.U2.cuRevoked=true;await w.cron(1);await ui.advance(70000);assert.match(ui.text(),/#ikiliİzin bekleniyor: Baran/);assert.match(ui.text(),/#ekipİzin bekleniyor: Baran, Ece/);
  w.users.U2.cuRevoked=false;clock.t+=1800;await w.cron(1);await ui.advance(70000);assert.match(ui.text(),/#ikiliBitti/);assert.match(ui.text(),/#ekipİzin bekleniyor: Ece/);
  const page=await visit(other);await page.go('kanallar');assert.match(page.text(),/Bağlı üyeler adına kanal iznini geçiş sorumlusu veriyor/);assert.equal(page.find('button',/^İzin vermeyi kapat$/).length,0);await page.click(/^#ekip/);assert.deepEqual(box(page),[true,true]);assert.match(page.text(),/BaranAdına izin verildi/);
  assert.match((await b.api('behalf',no)).error,/yalnızca geçiş sorumlusu/);
});

test('a no counts before the owner has answered for anybody',async()=>{
  const w=only();for(const [id,name] of [['C1','ekip'],['C2','proje'],['C3','plan']])channel(w,id,name,['U1','U2','U3']);
  const a=await w.client('U1').login(),b=await w.client('U2').login(true),c=await w.client('U3').login(true);await a.allow('#ekip','#proje','#plan');await w.cron(1);for(const l of ['#ekip','#proje','#plan'])await a.op(l,'start');await w.cron(1);
  // Told in time, Baran refuses one of the channels he is asked for, and Ece all of them. Allowing stays possible.
  const his=await visit(b),hers=await visit(c),press=async(ui,row,label)=>{ui.find('li',row)[0].all().find(n=>n.tag==='button'&&n.textContent===label).fire('click');await ui.settle()};
  await his.go('izinler');assert.doesNotMatch(his.text(),/Senin adına izin verilen/);await press(his,/^#ekip/,'Reddet');assert.match(his.text('box'),/#ekip için izni reddet.*Geçiş sorumlusu da senin adına izin veremez/);await his.click(/^Vazgeç$/,'box');assert.equal((await b.api('board')).grants.length,0);
  await press(his,/^#ekip/,'Reddet');await his.click(/^Reddet$/,'box');assert.match(his.text('toasts'),/İzin reddedildi/);assert.match(his.text(),/#ekipBuna izin vermiyorsun\. Fikrini değiştirirsen izin verebilirsin\.İzin ver#plan1 mesajın bu izni bekliyorReddetİzin ver/);
  // Nobody is reminded of what they refused, and it is not among those that are allowed in one go.
  await his.click(/^2 kanalın hepsine izin ver$/);assert.match(his.text('box'),/#plan, #proje/);assert.doesNotMatch(his.text('box'),/#ekip/);await his.click(/^Vazgeç$/,'box');
  await his.go('ozet');assert.match(his.text(),/2 kanal senin iznini bekliyor: #plan, #proje/);assert.match(his.text('nav'),/Genel bakış2/);
  await hers.go('izinler');assert.equal(hers.find('button',/^Hepsini reddet$/).length,1);await a.op('#proje','options',{behalf:true});await hers.advance(70000);assert.match(hers.text(),/2 kanalın hepsine izin ver.*Senin adına izin verilen kanallar.*#proje/);assert.equal(hers.find('button',/^Hepsini reddet$/).length,1,'offered once');
  await hers.click(/^Hepsini reddet$/);await hers.click(/^Hepsini reddet$/,'box');assert.match(hers.text(),/Bunu kapattın.*Yeniden aç/);assert.equal(hers.find('button',/^(Hepsini reddet|Reddet)$/).length,0);assert.equal(hers.find('button',/hepsine izin ver$/).length,0);await hers.go('ozet');assert.match(hers.text(),/Şu anda senden izin bekleyen kanal yok/);assert.doesNotMatch(hers.text('nav'),/Genel bakış\d/);await his.go('izinler');
  await a.api('behalf',yes);await w.cron(2);assert.deepEqual([waits(w,'#ekip'),waits(w,'#proje'),waits(w,'#plan')],['Baran, Ece','Ece','Ece']);assert.deepEqual([await mine(b),await mine(c)],[[['#ekip'],['#plan','#proje']],[['#ekip','#plan','#proje'],[]]]);assert.equal(w.shown().filter(m=>/^U[23] /m.test(m.content)).length,0);
  await his.advance(70000);await press(his,/^#plan/,'Reddet');await his.click(/^Reddet$/,'box');assert.deepEqual(await mine(b),[['#ekip','#plan'],['#proje']]);
  await press(his,/^#ekip/,'İzin ver');await his.click(/^İzin ver$/,'box');await w.cron(1);assert.equal(waits(w,'#ekip'),'Ece');
  // Whoever is only asked to open a channel for reading has nothing in it to refuse.
  channel(w,'C4','sessiz',['U1']);await b.allow('#sessiz');w.db.exec("UPDATE mc_jobs SET expiry=1 WHERE label='#sessiz'");await w.cron(2);await his.advance(70000);assert.match(his.text(),/#sessizKanalın okunması için senin veya başka bir üyesinin izni gerekiyorİzin ver/);
});

test('the pages say it to the owner, to the person and to whoever connects next',async()=>{
  const w=only();for(const [id,name] of [['C1','ekip'],['C2','proje']])channel(w,id,name,['U1','U2','U3']);channel(w,'C3','dar',['U1','U3']);
  const a=await w.client('U1').login(),b=await w.client('U2').login(true);await a.allow('#ekip','#proje','#dar');await w.cron(1);for(const l of ['#ekip','#proje','#dar'])await a.op(l,'start');await w.cron(1);
  const start=await visit(w.client('U3'));assert.match(start.text(),/neyin taşınacağını sen seç/);assert.doesNotMatch(start.text(),/Kanallarda yazdıkların/);
  const ui=await visit(a);await ui.click(/^Bağlı 1 kişi adına izin ver$/);
  assert.match(ui.text('box'),/yazdıkları yine kendi ClickUp hesaplarından gider/);assert.match(ui.text('box'),/Şu anda 2 kanalda 1 kişi: Baran/);assert.match(ui.text('box'),/Süren izni olmayan şu kişileri kapsamaz: Ece/);assert.match(ui.text('box'),/Önce ekibine haber ver/);
  await ui.click(/^Vazgeç$/,'box');assert.equal((await a.api('status')).behalf,false);await ui.go('kanallar');await ui.click(/^Bağlı üyeler adına izin ver$/);await ui.click(/^Onlar adına izin ver$/,'box');assert.match(ui.text('toasts'),/Bağlı üyeler adına izin verildi/);
  assert.match(ui.text(),/Kanallar yalnızca süren izni olmayanları bekler\. İzin vermeyi kapat/);assert.equal(ui.find('button',/^Bağlı üyeler adına izin ver$/).length,0,'offered once');
  await ui.click(/^#ekip/);assert.match(ui.text(),/BaranAdına izin verildi/);assert.match(ui.text(),/Eceİzni bekleniyor1 mesaj/);await ui.check(/^Bağlı üyeler adına izin ver/,false);assert.equal(JSON.parse(w.move('#ekip').opts).behalf,false);assert.match(ui.text(),/Baranİzni bekleniyor, hesabı bağlı/);
  await ui.check(/^Bağlı üyeler adına izin ver/);assert.match(ui.text('box'),/#ekip kanalı, hesabını bağlamış yazarları ayrıca beklemez/);await ui.click(/^Onayla$/,'box');assert.equal(JSON.parse(w.move('#ekip').opts).behalf,true);
  // Baran finds it on his first page and can take back one channel or all of them.
  const his=await visit(b);assert.match(his.text(),/Geçiş sorumlusu 2 kanala senin adına izin verdi\. Gör/);await his.go('izinler');assert.match(his.text(),/Senin adına izin verilen kanallar.*senin ClickUp hesabından gider.*#ekip.*#proje/);
  await his.find('li',/^#proje/)[0].all().find(n=>n.tag==='button').fire('click');await his.settle();assert.match(his.text('box'),/#proje için izni reddet.*senin hesabından gönderilmez.*başka bir üyenin hesabından gider\. Taşınmış mesajlar ClickUp’ta kalır/);await his.click(/^Reddet$/,'box');assert.deepEqual(await mine(b),[['#proje'],['#ekip']]);assert.match(his.text(),/#projeBuna izin vermiyorsun\. Fikrini değiştirirsen izin verebilirsin\.İzin ver/);
  await his.click(/^Hepsini reddet$/);assert.match(his.text('box'),/senin adına hiçbir kanala izin veremez, sonradan eklenenlere de/);await his.click(/^Hepsini reddet$/,'box');assert.match(his.text(),/Bunu kapattın/);await ui.advance(70000);assert.match(ui.text(),/Baranİzni bekleniyor, reddetti/);
  await his.click(/^Yeniden aç$/);assert.deepEqual(await mine(b),[['#proje'],['#ekip']]);
  // Ece connects now and reads it beforehand.
  const next=w.client('U3');await next.request('/callback/slack?code=U3&state='+new URL((await next.api('slack',{})).url).searchParams.get('state'));const page=await visit(next);
  assert.match(page.text(),/sohbetlerinden hangilerinin taşınacağını sen seç/);assert.match(page.text(),/Kanallarda yazdıkların da bu erişimle, senin hesabından taşınır\./);assert.match(page.text(),/İstemediğin kanalı “İzinler” sekmesinden reddedebilirsin/);
  // A reminder asks for the one step that is left, and lists channels only for somebody who has to allow them one by one.
  await w.cron(1);await ui.advance(70000);await ui.go('kisiler');const remind=async who=>{ui.find('tr',who)[0].all().find(n=>n.tag==='button'&&n.textContent==='Hatırlat').fire('click');await ui.settle();return ui.copied.at(-1)};
  assert.match(await remind(/Ece/),/\n1\. Slack ve ClickUp hesaplarını bağla\.\n2\. DM izni ver, kanallarda yazdıkların da onunla taşınır\..*\n3\. “Sohbetler”/);assert.match(await remind(/Baran/),/\n1\. Şu kanallara izin ver: #proje\.\n/);
  await ui.go('kanallar');await ui.click(/^İzin bekleyenlere hatırlatma kopyala$/);assert.match(ui.copied.at(-1),/Ece: #dar, #ekip, #proje.*\n1\. Slack ve ClickUp hesaplarını bağla\. DM izni ver, kanallarda/s);
  // The rest need not be waited for. Several channels take one click, and the dialog says what that means.
  await ui.click(/^İzin bekleyen/);await ui.click(/^İzin beklemeden taşı$/);assert.match(ui.text('box'),/3 kanalı izin beklemeden taşı/);assert.match(ui.text('box'),/sonradan kendi hesaplarına geçmez/);await ui.click(/^Beklemeden taşı$/,'box');
  for(const l of ['#ekip','#proje','#dar'])assert.equal(JSON.parse(w.move(l).opts).archive,true);await w.cron(3);assert.deepEqual([sent(w,'ekip'),sent(w,'proje')],[['U1 1 kendi','U2 2 kendi','U3 1 arşiv'],['U1 1 kendi','U2 1 arşiv','U3 1 arşiv']]);
  await ui.advance(70000);await ui.click(/^İzin vermeyi kapat$/);assert.match(ui.text('box'),/kendi iznini bekler/);await ui.click(/^İzin vermeyi kapat$/,'box');assert.equal((await a.api('status')).behalf,false);
});
