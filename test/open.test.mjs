// Private channels nobody has allowed. The owner asks for them, and the stored access of a connected member opens them.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {world,ts,clock,approval,age} from './sim.mjs';
import {visit} from './dom.mjs';

const DAY=86400,people=()=>({U1:{email:'u1@example.org',cu:'1',name:'Ada'},U2:{email:'u2@example.org',cu:'2',name:'Baran'},U3:{email:'u3@example.org',cu:'3',name:'Ece'},U4:{email:'u4@example.org',cu:'4',name:'Deniz'},UX:{email:'x@example.org',name:'Cem',deleted:true}});
// Ada, the owner, is in none of them.
const channel=(w,id,name,authors,extra={})=>{w.slack[id]={id,name,priv:true,members:['U2','U3'],...extra};w.history[id]=authors.map((user,i)=>({ts:ts(i+1),user,text:user+' '+name+' '+i}))};
const company=vars=>{const w=world(people(),{MIGRATION_ADMINS:'u1@example.org',...vars});channel(w,'C1','plan',['U2','U3','UX','U2']);channel(w,'C2','baran',['U2'],{members:['U2']});channel(w,'C3','ece',['U3'],{members:['U3']});w.slack.D1={id:'D1',members:['U2','U3']};w.history.D1=[{ts:ts(1),user:'U3',text:'selam'}];return w};
const share=c=>c.api('shareIndex',{approved:true}),yes={on:true,confirmed:true},no={on:false,confirmed:true};
const uncovered=async a=>Object.fromEntries((await a.api('coverage')).channels.map(c=>[c.label,c]));
const add=async(a,...labels)=>{const all=await uncovered(a);for(const l of labels){const r=await a.api('add',{source:all[l].source});if(r.error)throw Error(r.error)}};
const lent=w=>w.all("SELECT actor,source,expiry,marker FROM mc_jobs WHERE flag='lent' AND secret IS NOT NULL ORDER BY rowid"),flags=(w,actor)=>w.all('SELECT source,flag FROM mc_jobs WHERE actor=? ORDER BY rowid',actor).map(r=>r.source+' '+r.flag);
const state=(w,label)=>{const m=w.move(label);return [m.stage,m.code].filter(Boolean).join(' ')};
const mine=async c=>{const b=await c.api('board');return {needs:b.needs.map(n=>n.entry.label),spoken:b.spoken.map(x=>x.label+(x.reads?' okunuyor':'')),grants:b.grants.filter(g=>g.active).map(g=>g.label)}};
const authors=async(a,label)=>Object.fromEntries((await a.api('board')).channels.find(m=>m.label===label).authors.map(x=>[x.name,x.state+' '+x.tie]));
const sent=(w,name)=>w.shown().map(m=>[m.user_id,/^Slack arşivi/.test(m.content)?'arşiv':'kendi',m.content.split('\n').pop()]).filter(m=>m[2].includes(' '+name+' ')).map(([by,how,text])=>[text.split(' ')[0],by,how].join(' '));

test('the owner starts a private channel with the stored access of a connected member',async()=>{
  const w=company(),a=await w.client('U1').login(),b=await w.client('U2').login(true),e=await w.client('U3').login(true);await b.allow('#baran');await share(b);
  let x=(await uncovered(a))['#plan'];assert.deepEqual([x.mine,x.able,x.contacts],[false,true,['u2@example.org']]);assert.match((await a.api('grant',{...approval,source:x.source})).error,/channel_not_found|erişim/);
  const base=w.get("SELECT * FROM mc_jobs WHERE source='C2'");await a.api('behalf',yes);await add(a,'#plan');assert.equal((await uncovered(a))['#plan'],undefined);await w.cron(2);
  // What opens it belongs to Baran, ends with the permission it was taken from, and leaves that one alone.
  assert.deepEqual(lent(w),[{actor:'U2',source:'C1',expiry:base.expiry,marker:base.id}]);assert.deepEqual(w.get("SELECT * FROM mc_jobs WHERE source='C2'"),base);
  assert.equal(state(w,'#plan'),'send ready');assert.deepEqual(await authors(a,'#plan'),{Baran:'lent on',Ece:'lent on',Cem:'archive off'});
  assert.deepEqual([await mine(b),await mine(e)],[{needs:[],spoken:['#plan okunuyor'],grants:['#baran']},{needs:[],spoken:['#plan'],grants:[]}]);
  // Everyone writes from their own account, whoever left from Baran's, and nobody but the members is in the new channel.
  await a.op('#plan','start');await w.cron(2);assert.equal(w.move('#plan').stage,'done');assert.deepEqual(sent(w,'plan'),['U2 2 kendi','U3 3 kendi','UX 2 arşiv','U2 2 kendi']);
  const target=w.channels[w.move('#plan').target];assert.deepEqual([target.visibility,[...target.members].sort()],['PRIVATE',['2','3']]);
  const log=(await a.api('events',{level:'audit'})).events.map(e=>e.text);assert.ok(log.some(t=>/#plan · Kanal üyeleri adına listeye eklendi/.test(t)));assert.ok(log.some(t=>/#plan · Geçiş sorumlusunun izniyle bir üyesinin Slack erişimiyle okunuyor · Baran/.test(t)));
});

test('connecting alone leaves no access to read with, so the members are asked and any one of them is enough',async()=>{
  const w=company(),a=await w.client('U1').login(),b=await w.client('U2').login(true),e=await w.client('U3').login(true),d=await w.client('U4').login(true);for(const c of [b,e,d])await share(c);
  await a.api('behalf',yes);const x=(await uncovered(a))['#plan'];assert.deepEqual([x.able,x.contacts],[false,['u2@example.org','u3@example.org']]);await add(a,'#plan');await w.cron(1);
  assert.equal(state(w,'#plan'),'scan reader');assert.match(JSON.parse(w.move('#plan').flag).tr,/Üyelerinden birinin izni bekleniyor/);assert.deepEqual((await a.api('board')).channels.find(m=>m.label==='#plan').members,['u2@example.org','u3@example.org']);
  assert.deepEqual([(await mine(b)).needs,(await mine(e)).needs,(await mine(d)).needs],[['#plan'],['#plan'],[]]);assert.equal(lent(w).length,0);
  assert.deepEqual((await a.api('people')).people.map(p=>[p.label,p.needs,p.reads]),[['Ada',[],[]],['Baran',['#plan'],['#plan']],['Deniz',[],[]],['Ece',['#plan'],['#plan']]]);
  // Whoever is asked can say no, and is not asked again.
  assert.equal((await b.api('decline',{source:'C1'})).ok,true);assert.deepEqual([(await mine(b)).needs,(await mine(e)).needs],[[],['#plan']]);
  // Ece starts moving a conversation. That stores her Slack access, and the channel goes on by itself.
  assert.ok(w.move('#plan').next>clock.t);await e.api('moveDMs',{...approval,sources:[(await e.dms()).find(s=>s.entry.id==='D1')]});assert.equal(w.move('#plan').next,0);await w.cron(1);
  assert.deepEqual(lent(w).map(l=>l.actor),['U3']);assert.equal(state(w,'#plan'),'send ready');assert.deepEqual([(await mine(b)).needs,(await mine(e)).needs],[['#plan'],[]],'Baran wrote in it and may still change his mind');
  // Without the switch nothing is opened for anybody. A member opens it with one click.
  const v=company(),o=await v.client('U1').login(),m=await v.client('U2').login(true);await m.allow('#baran');await share(m);assert.equal((await uncovered(o))['#plan'].able,true);await add(o,'#plan');await v.cron(1);
  assert.deepEqual([state(v,'#plan'),lent(v).length,await mine(m)],['scan reader',0,{needs:['#plan'],spoken:[],grants:['#baran']}]);const [need]=(await m.api('board')).needs;assert.equal((await m.api('grant',{...approval,allowCreate:true,source:need})).error,undefined);await v.cron(1);assert.equal(state(v,'#plan'),'send ready');
  // Ece never shared her list, but by now it is known that she wrote in the channel. Her access takes over from his.
  const n=await v.client('U3').login(true);await n.allow('#ece');await m.api('revoke',{id:(await m.api('board')).grants.find(g=>g.label==='#plan').id});await o.api('behalf',yes);await o.op('#plan','sync');await v.cron(1);assert.deepEqual([state(v,'#plan'),lent(v).map(l=>l.actor)],['send ready',['U3']]);
  // Before anybody has read it, only a list tells who is in it. Sharing one later is enough.
  const z=company(),r=await z.client('U1').login(),s=await z.client('U2').login(true),t=await z.client('U3').login(true);await share(s);await t.allow('#ece');await r.api('behalf',yes);await add(r,'#plan');await z.cron(1);assert.equal(state(z,'#plan'),'scan reader');assert.ok(z.move('#plan').next>clock.t);
  await share(t);assert.equal(z.move('#plan').next,0);await z.cron(1);assert.deepEqual([state(z,'#plan'),lent(z).map(l=>l.actor)],['send ready',['U3']]);
  // Turned on later, the channel does not have to be added again.
  const u=company(),p=await u.client('U1').login(),q=await u.client('U2').login(true);await q.allow('#baran');await share(q);await add(p,'#plan');await u.cron(1);assert.equal(state(u,'#plan'),'scan reader');await p.api('behalf',yes);await u.cron(1);assert.deepEqual([state(u,'#plan'),lent(u).length],['send ready',1]);
});

test('whoever does not want it takes it back, and the next member takes over',async()=>{
  const w=company(),a=await w.client('U1').login(),e=await w.client('U3').login(true);await e.allow('#ece');clock.t+=60;const b=await w.client('U2').login(true);await b.allow('#baran');for(const c of [b,e])await share(c);
  await a.api('behalf',yes);await add(a,'#plan');await w.cron(1);assert.deepEqual(lent(w).map(l=>l.actor),['U2'],'the permission that lasts longest');
  assert.equal((await b.api('decline',{source:'C1'})).ok,true);assert.deepEqual(flags(w,'U2'),['C2 ','C1 ended','C1 withdrawn']);assert.deepEqual(await mine(b),{needs:['#plan'],spoken:[],grants:['#baran']},'he can still allow it himself');assert.deepEqual((await b.api('board')).grants.map(g=>g.label+' '+g.flag),['#plan withdrawn','#baran ']);
  await a.op('#plan','sync');await w.cron(1);assert.deepEqual([lent(w).map(l=>l.actor),state(w,'#plan')],[['U3'],'send ready']);assert.deepEqual(await authors(a,'#plan'),{Baran:'wait no',Ece:'lent on',Cem:'archive off'});
  // Taking back the permission it rests on ends it as well. So does a no to everything, and switching it off.
  await e.api('revoke',{id:(await e.api('board')).grants.find(g=>g.label==='#ece').id});assert.deepEqual([lent(w).length,flags(w,'U3')],[0,['C3 withdrawn','C1 ended']]);
  await e.allow('#ece');await w.cron(1);await a.op('#plan','sync');await w.cron(1);assert.deepEqual(lent(w).map(l=>l.actor),['U3']);await e.api('decline',{all:true});assert.equal(lent(w).length,0);await a.op('#plan','sync');await w.cron(1);assert.equal(state(w,'#plan'),'scan reader');const his=await visit(b);assert.match(his.text(),/Şu anda senden izin bekleyen kanal yok/,'nobody who said no is asked again');await his.go('izinler');assert.match(his.text(),/#planBuna izin vermiyorsun/);
  await e.api('decline',{all:false});await w.cron(1);assert.deepEqual(lent(w).map(l=>l.actor),['U3']);await a.api('behalf',no);assert.deepEqual([lent(w).length,(await mine(e)).spoken],[0,[]]);assert.ok(w.all("SELECT * FROM mc_jobs WHERE source='C3' AND secret IS NOT NULL").length,'their own permission stays');
  // For a single channel, and when it is left out.
  await a.api('behalf',yes);await w.cron(1);await a.op('#plan','sync');await w.cron(1);assert.equal(lent(w).length,1);await a.op('#plan','options',{behalf:false});assert.equal(lent(w).length,0);await a.op('#plan','options',{behalf:true});await a.op('#plan','sync');await w.cron(1);assert.equal(lent(w).length,1);
  await a.op('#plan','out');assert.equal(lent(w).length,0);assert.equal(JSON.parse(w.move('#plan').opts).open,undefined);
});

test('it never outlasts the permission it rests on, and a permission of their own takes its place',async()=>{
  const w=company(),a=await w.client('U1').login(),b=await w.client('U2').login(true);await b.allow('#baran');clock.t+=3*DAY;await share(b);await a.api('behalf',yes);await add(a,'#plan');await w.cron(1);
  const [l]=lent(w);assert.equal(l.expiry,w.get("SELECT expiry FROM mc_jobs WHERE source='C2'").expiry);assert.ok(l.expiry<clock.t+4*DAY+1);
  await b.allow('#plan');assert.deepEqual(flags(w,'U2'),['C2 ','C1 replaced','C1 ']);assert.deepEqual(await mine(b),{needs:[],spoken:[],grants:['#plan','#baran']});await w.cron(1);assert.deepEqual(await authors(a,'#plan'),{Baran:'ok on',Ece:'wait off',Cem:'archive off'});
  assert.ok(w.get("SELECT expiry FROM mc_jobs WHERE source='C1' AND secret IS NOT NULL").expiry>clock.t+6.9*DAY);
  // Without one, the channel closes with the permission, and its members are asked.
  const v=company(),o=await v.client('U1').login(),m=await v.client('U2').login(true);await m.allow('#baran');clock.t+=3*DAY;await share(m);await o.api('behalf',yes);await add(o,'#plan');await v.cron(1);clock.t+=4*DAY+60;await v.cron(1);await (await v.client('U1').login()).op('#plan','sync');await v.cron(1);
  assert.deepEqual([lent(v).length,state(v,'#plan')],[0,'scan reader']);assert.deepEqual((await mine(await v.client('U2').login())).needs,['#baran','#plan']);
  // A list counts for a week.
  const z=company(),r=await z.client('U1').login(),s=await z.client('U2').login(true);await s.allow('#baran');await share(s);await r.api('behalf',yes);await z.cron(1);await add(r,'#plan');z.db.exec('UPDATE mc_index SET seen=seen-'+7*DAY);await z.cron(1);assert.deepEqual([lent(z).length,state(z,'#plan')],[0,'scan reader']);
  // Permissions of 2.x covered less, so nothing is taken from them.
  const u=company(),p=await u.client('U1').login(),q=await u.client('U2').login(true);await q.allow('#baran');await age(u);await share(q);await p.api('behalf',yes);assert.equal((await uncovered(p))['#plan'].able,false);await add(p,'#plan');await u.cron(1);assert.deepEqual([lent(u).length,state(u,'#plan')],[0,'scan reader']);
});

test('a name on a list opens nothing by itself',async()=>{
  const w=company({MIGRATION_ADMINS:'u1@example.org,u4@example.org',MIGRATION_OWNER:'u1@example.org'}),a=await w.client('U1').login(),b=await w.client('U2').login(true),other=await w.client('U4').login();await b.allow('#baran');await share(b);await a.api('behalf',yes);
  channel(w,'C5','açık',['U2'],{priv:false,members:undefined});const open=(await a.api('channels')).sources.find(s=>s.entry.label==='#açık');assert.match((await a.api('add',{source:open})).error,/Bir kanal seç/);
  const {source}=(await uncovered(a))['#plan'];assert.match((await other.api('add',{source})).error,/doğrulanamadı/);assert.match((await b.api('add',{source})).error,/Yönetici yetkisi/);
  channel(w,'C8','deniz',['U4'],{members:['U4']});await other.allow('#açık');await share(other);assert.match((await other.api('add',{source:(await other.api('channels')).sources.find(s=>s.entry.label==='#deniz')})).error,/Bir kanal seç/);
  await b.api('decline',{all:true});assert.equal((await uncovered(a))['#plan'].able,false,'his access is not on offer');await b.api('decline',{all:false});assert.equal((await uncovered(a))['#plan'].able,true);
  // Baran left the channel after he shared his list. Slack does not let him in, so nothing is read and nothing is kept.
  w.slack.C1.members=['U3'];await add(a,'#plan');await w.cron(1);assert.deepEqual([state(w,'#plan'),lent(w).length,flags(w,'U2')],['scan reader',0,['C2 ']]);assert.equal(w.log.some(r=>/conversations\.history/.test(r.path)&&r.q.channel==='C1'),false);assert.equal(w.log.some(r=>r.q.channel==='C1'&&/U4/.test(r.auth)),false,'nobody else is tried');
  // Public by now, although the list says private. That is not what the owner asked for.
  Object.assign(w.slack.C1,{members:['U2','U3'],priv:false});await a.op('#plan','sync');await w.cron(1);assert.deepEqual([state(w,'#plan'),lent(w).length],['scan reader',0]);Object.assign(w.slack.C1,{members:['U3'],priv:true});
  assert.match((await other.op('#plan','options',{open:false})).error,/yalnızca geçiş sorumlusu/);assert.equal((await other.api('board')).channels.some(m=>m.label==='#plan'),false,'its name is only the owner’s to know');
  await b.api('decline',{source:'C1'});assert.equal((await other.api('board')).channels.some(m=>m.label==='#plan'),false,'a no does not tell it either');
  // Ece is in it. Her access opens it, and what ClickUp has already still waits for a decision.
  const e=await w.client('U3').login(true);w.channels.X1={id:'X1',type:'CHANNEL',name:'plan',visibility:'PRIVATE',members:['3']};w.messages.y={id:'y',channel:'X1',user_id:'3',content:'eski',format:'text/plain',date:1700000000000,n:0};
  await share(e);await e.allow('#ece');assert.match((await b.api('decline',{source:'C3'})).error,/bulunamadı/,'he has nothing to do with that one');await w.cron(1);assert.deepEqual([lent(w).map(l=>l.actor),state(w,'#plan')],[['U3'],'send decide']);assert.ok((await other.api('board')).channels.some(m=>m.label==='#plan'));
  // Archived ones are not held back for being archived once the owner has added them.
  channel(w,'C6','eski',['U3'],{archived:true,members:['U3']});await share(e);await add(a,'#eski');await w.cron(1);assert.deepEqual([state(w,'#eski'),JSON.parse(w.move('#eski').opts)],['send ready',{archived:true,open:true}]);
});

test('a channel somebody had allowed is only opened for others once the owner asks for it',async()=>{
  const w=company({MIGRATION_ADMINS:'u1@example.org,u4@example.org',MIGRATION_OWNER:'u1@example.org'}),a=await w.client('U1').login(),b=await w.client('U2').login(true),e=await w.client('U3').login(true),other=await w.client('U4').login();await b.allow('#baran');for(const c of [b,e])await share(c);await a.api('behalf',yes);
  await e.allow('#plan');await w.cron(1);await e.api('revoke',{id:(await e.api('board')).grants.find(g=>g.label==='#plan').id});await a.op('#plan','sync');await w.cron(1);assert.deepEqual([state(w,'#plan'),lent(w).length,(await mine(b)).spoken],['scan reader',0,['#plan']]);
  const seen=async c=>(await c.api('board')).channels.find(m=>m.label==='#plan').members;assert.deepEqual([await seen(a),await seen(other)],[['u2@example.org','u3@example.org'],[]],'who is in it is the owner’s to know');
  // From the row of the channel. Ada is not in it, so the button asks the members instead of failing.
  const ui=await visit(a);await ui.go('kanallar');await ui.click(/^Kanala izin ver$/);assert.match(ui.text('box'),/#plan kanalını üyelerinden iste.*üyesi değilsin.*kayıtlı Slack erişimi varsa kanal beklemeden onunla okunur/);await ui.click(/^Üyelerinden iste$/,'box');assert.equal(JSON.parse(w.move('#plan').opts).open,true);
  await w.cron(1);assert.deepEqual([state(w,'#plan'),lent(w).map(l=>l.actor)],['send ready',['U2']]);
  // Without the switch the others are asked from then on, and before that nobody is.
  const v=company(),o=await v.client('U1').login(),m=await v.client('U2').login(true),n=await v.client('U3').login(true);await share(m);await n.allow('#plan');await n.api('revoke',{id:(await n.api('board')).grants[0].id});await v.cron(1);assert.deepEqual([state(v,'#plan'),(await mine(m)).needs],['scan reader',[]]);await o.op('#plan','options',{open:true});assert.deepEqual((await mine(m)).needs,['#plan']);
});

test('with rotating Slack access the channel hangs on the same chain as the permission it rests on',async()=>{
  const w=company();w.rotate=true;const a=await w.client('U1').login(),b=await w.client('U2').login(true);await b.allow('#baran');await share(b);await a.api('behalf',yes);await add(a,'#plan');await w.cron(1);assert.equal(state(w,'#plan'),'send ready');
  assert.equal(new Set(w.all('SELECT l.ref FROM mc_slack_links l JOIN mc_jobs j ON j.id=l.job WHERE j.actor=\'U2\'').map(r=>r.ref)).size,1);clock.t+=43300;w.history.C1.push({ts:Math.floor(clock.t)+'.000100',user:'U2',text:'U2 plan 9'});
  await a.op('#plan','sync');await w.cron(2);assert.deepEqual([w.stale,w.move('#plan').code,w.move('#plan').stats.total],[0,'ready',5]);
  // Slack closes his login. The channel waits for another member and keeps no broken permission.
  w.users.U2.revoked=true;await a.op('#plan','sync');await w.cron(2);assert.equal(w.move('#plan').code,'reader');
});

test('when the browser does not copy, or some of several channels fail, a dialog says so',async()=>{
  const w=company();channel(w,'C4','bütçe',['U2']);const a=await w.client('U1').login(),b=await w.client('U2').login(true);await share(b);
  const ui=await visit(a);await ui.go('kanallar');ui.noClipboard=true;ui.find('li',/^#plan/)[0].all().find(n=>n.tag==='button'&&n.textContent==='Üyelerinden iste').fire('click');await ui.settle();await ui.click(/^İste, hatırlatmayı kopyala$/,'box');
  assert.equal(ui.el('box').open,true);assert.match(ui.text('box'),/Metni kopyala/);assert.match(ui.el('box').all().find(n=>n.tag==='textarea').value,/^u2@example\.org: #plan\n/);ui.el('box').all().find(n=>n.attributes['aria-label']==='Kapat').fire('click');await ui.settle();
  // One of the two fails. The dialog names it, and the reminder is only about the other one.
  ui.noClipboard=false;await ui.click(/^2 kanalı üyelerinden iste$/);const send=w.env.DB.prepare;w.env.DB.prepare=sql=>{const st=send(sql);return /INSERT OR IGNORE INTO mc_moves/.test(sql)?{...st,bind:(...x)=>{if(x[5]==='#bütçe')throw Error('D1_ERROR');return st.bind(...x)}}:st};
  await ui.click(/^İste, hatırlatmayı kopyala$/,'box');assert.equal(ui.el('box').open,true);assert.match(ui.text('box'),/1 tanesi tamamlanamadı.*#bütçe/);assert.match(ui.text('toasts'),/Listeye eklendi/);assert.match(ui.copied.at(-1),/^u2@example\.org: #baran\n/);
});

test('the owner’s list says what opens a channel, and the member sees whose access it is',async()=>{
  const w=company();channel(w,'C4','bütçe',['U2']);channel(w,'C7','gizli-ece',['U3'],{members:['U3']});const a=await w.client('U1').login(),b=await w.client('U2').login(true),e=await w.client('U3').login(true);await b.allow('#baran');for(const c of [b,e])await share(c);
  const early=await visit(b);await early.go('izinler');await early.check(/^#plan/);await early.click(/^1 kanala izin ver$/);assert.match(early.text('box'),/#plan için izin ver/);assert.doesNotMatch(early.text('box'),/başka özel kanalları/);await early.click(/^Vazgeç$/,'box');
  const ui=await visit(a);await ui.go('kanallar');assert.match(ui.text(),/ancak bir üyesinin Slack erişimiyle okunabilir\. Bu erişim hesap bağlayınca değil/);assert.match(ui.text(),/Bu kanalların 2 tanesinde bağlı bir üyenin erişimi kayıtlı/);assert.match(ui.text(),/#bütçeÜyesi: u2@example\.orgu?.*Bir üyesinin Slack erişimi kayıtlı/);assert.equal(ui.find('button',/üyeleri adına izin ver$/).length,0);assert.equal(ui.find('button',/^4 kanalı üyelerinden iste$/).length,1);
  // Turned on from here, the ones with stored access can be started, the others are asked for.
  await ui.click(/^Bağlı üyeler adına izin ver$/);assert.match(ui.text('box'),/Kimsenin izin vermediği özel kanalları da listeye ekleyebilirsin/);await ui.click(/^Onlar adına izin ver$/,'box');assert.doesNotMatch(ui.text(),/tanesinde bağlı bir üyenin/);
  await ui.click(/^2 kanala üyeleri adına izin ver$/);assert.match(ui.text('box'),/2 kanala üyeleri adına izin ver.*kayıtlı Slack erişimiyle okunur.*#bütçe, #plan.*İçeriklerini sen görmezsin.*reddedebilir/);assert.doesNotMatch(ui.text('box'),/#ece/);await ui.click(/^Vazgeç$/,'box');assert.equal(w.all('SELECT * FROM mc_moves').length,1);
  await ui.click(/^2 kanala üyeleri adına izin ver$/);await ui.click(/^Onlar adına izin ver$/,'box');assert.match(ui.text('toasts'),/2 kanal listeye eklendi/);await w.cron(1);await ui.advance(70000);assert.match(ui.text(),/#planBaşlatmaya hazır/);assert.doesNotMatch(ui.text(),/#planÜyesi/);
  await ui.click(/^2 kanalı üyelerinden iste$/);assert.match(ui.text('box'),/“Genel bakış” sekmesinde izin isteği olarak çıkar.*#ece, #gizli-ece/);await ui.click(/^İste, hatırlatmayı kopyala$/,'box');assert.match(ui.copied.at(-1),/^u3@example\.org: #ece, #gizli-ece\n/);
  await w.cron(1);await ui.advance(70000);assert.match(ui.text(),/#eceÜyelerinden birinin izni bekleniyor/);await ui.advance(20000);ui.find('li',/^#ece/)[0].all().find(n=>n.tag==='button'&&n.textContent==='Hatırlatmayı kopyala').fire('click');await ui.settle();assert.match(ui.copied.at(-1),/^u3@example\.org: #ece\n/);await ui.click(/^#ece/);assert.match(ui.text(),/Bildiğimiz üyeleri: u3@example\.org\./);
  // Ece has the DM permission, but that does not open a channel. Her reminder names the channels.
  await ui.go('kisiler');ui.find('tr',/Ece/)[0].all().find(n=>n.tag==='button'&&n.textContent==='Hatırlat').fire('click');await ui.settle();assert.match(ui.copied.at(-1),/Şu kanallara izin ver: #ece, #gizli-ece\./);
  await e.api('revokeDM',approval);await ui.advance(70000);await ui.go('ozet');await ui.go('kisiler');ui.find('tr',/Ece/)[0].all().find(n=>n.tag==='button'&&n.textContent==='Hatırlat').fire('click');await ui.settle();assert.match(ui.copied.at(-1),/Şu kanallara izin ver: #plan, #ece, #gizli-ece\./,'the DM permission alone would not open them');
  const hers=await visit(e);assert.match(hers.text(),/3 kanal senin iznini bekliyor: #ece, #gizli-ece, #plan/);await hers.go('izinler');assert.equal(hers.find('button',/^Hepsini reddet$/).length,1);
  // Baran is told that his Slack access reads it, and what that means for people who left.
  const his=await visit(b);assert.match(his.text(),/Geçiş sorumlusu 2 kanala senin adına izin verdi/);await his.go('izinler');assert.match(his.text(),/giriş yapamayan üyelerin mesajları da adları ve tarihleriyle senin hesabından gidebilir/);assert.match(his.text(),/#planSlack erişiminle okunuyor\. Yönetici başlatacak/);assert.equal(his.find('li',/^#plan/).length,2,'once with his permissions, once in the list to choose from');
  his.find('li',/^#planSlack/)[0].all().find(n=>n.tag==='button'&&n.textContent==='Reddet').fire('click');await his.settle();assert.match(his.text('box'),/Bu kanal senin Slack erişiminle okunmaz/);await his.click(/^Reddet$/,'box');assert.doesNotMatch(his.text(),/#planSlack/);
  // Whoever gives a permission from now on reads that it may open other channels, too. Before, nothing said so.
  await his.click(/^#gizli-olmayan$|^Görünenleri seç$/);await his.click(/kanala izin ver$/);assert.match(his.text('box'),/üyesi olduğun başka özel kanalları da bu erişimle taşıtabilir/);await his.click(/^Vazgeç$/,'box');
  // Somebody with nothing on the list finds the way to refuse everything beforehand.
  const c=await visit(await w.client('U4').login(true));await c.go('izinler');assert.match(c.text(),/Şu anda senin adına izin verdiği kanal yok.*Hepsini reddet/);await a.api('behalf',no);await c.advance(70000);assert.doesNotMatch(c.text(),/Hepsini reddet/);
});
