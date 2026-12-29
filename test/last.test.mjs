// The last messages of a channel in Slack: when, and by whom. They tell an administrator what nobody needs any more.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {world,ts,clock,approval} from './sim.mjs';
import {visit} from './dom.mjs';

const DAY=86400,people={U1:{email:'u1@example.org',cu:'1',name:'Ada'},U2:{email:'u2@example.org',cu:'2',name:'Baran'},U3:{email:'u3@example.org',cu:'3',name:'Ece'},U4:{email:'u4@example.org',name:'Cem',deleted:true},UB:{name:'Stok Botu',bot:true}};
const say=(n,user,text,extra)=>({ts:ts(n),user,text,...extra}),card=(n,username,text)=>({ts:ts(n),subtype:'bot_message',bot_id:'B77',username,text});
const channel=(w,id,name,history,extra={})=>{w.slack[id]={id,name,members:['U1','U2'],...extra};w.history[id]=history};
const row=async(c,label,more)=>(await c.api('board',more)).channels.find(m=>m.label===label),lately=async(c,label,more)=>(await row(c,label,more)).recent.map(x=>[x.at-1797000000,x.name+(x.app?' *':'')]);
const press=(ui,label,text)=>{ui.find('li',new RegExp('^'+label))[0].all().find(n=>n.tag==='button'&&n.textContent===text).fire('click');return ui.settle()};

test('an administrator sees when the last five messages were written and by whom, and not a word of them',async()=>{
  const w=world({...people});
  // The newest message is a reply to the oldest one. After it, Slack only noted that somebody joined.
  channel(w,'C1','satış',[say(1,'U1','söz-1'),say(2,'U2','söz-2'),say(3,'U1','söz-3'),say(4,'U4','söz-4'),say(5,'UB','söz-5'),card(6,'Jira','söz-6'),say(7,'U2','söz-7',{thread_ts:ts(1)}),say(8,'U3','',{subtype:'channel_join'}),say(9,'U1','',{subtype:'channel_topic'})]);
  channel(w,'C2','kısa',[say(1,'U2','söz-8'),say(2,'U1','söz-9')]);channel(w,'C3','sessiz',[say(1,'U1','',{subtype:'channel_join'})]);channel(w,'C4','kapalı',[say(1,'U2','söz-10')],{archived:true,priv:true,members:['U2']});
  w.slack.D1={id:'D1',members:['U1','U2']};w.history.D1=[say(1,'U1','söz-11'),say(2,'U2','söz-12')];
  const a=await w.client('U1').login(true),b=await w.client('U2').login(true);await b.api('shareIndex',{approved:true});await a.allow('#satış','#kısa','#sessiz');await b.allow('#satış');
  await a.api('add',{source:(await a.api('coverage')).channels.find(c=>c.label==='#kapalı').source});
  await a.api('moveDMs',{...approval,sources:(await a.dms()).filter(x=>x.entry.id==='D1')});await w.cron(2);
  assert.deepEqual(await lately(a,'#satış'),[[7,'Baran'],[6,'Jira *'],[5,'Stok Botu *'],[4,'Cem'],[3,'Ada']],'newest first, with replies, apps and people who left');
  assert.deepEqual(await lately(a,'#kısa'),[[2,'Ada'],[1,'Baran']]);
  assert.deepEqual([(await row(a,'#sessiz')).stage,await lately(a,'#sessiz'),await lately(a,'#kapalı')],['done',[],[]],'notices are no messages, and what nobody allowed was not read');
  const {first,last}=(await row(a,'#satış')).stats;assert.deepEqual([first,last],[1797000001,1797000007],'neither do they count for the dates');
  // Names and times are all there is, and only administrators get them.
  const all=await a.api('board');assert.doesNotMatch(JSON.stringify(all),/söz-/);assert.deepEqual(Object.keys(all.channels.find(m=>m.label==='#satış').recent[0]).sort(),['app','at','name']);
  assert.ok(all.dms.length&&all.dms.every(m=>!('recent' in m)));
  const his=await b.api('board');assert.ok(his.grants.length&&!his.channels.length);assert.doesNotMatch(JSON.stringify(his),/recent|Stok Botu|Jira/);
  // An open page asks for them once a minute. A new message shows up with the next scan.
  assert.deepEqual(await lately(a,'#satış',{full:false}),[]);
  w.history.C1.push(say(60,'U1','söz-13'));clock.t+=60;assert.equal((await lately(a,'#satış')).length,5);assert.equal((await lately(a,'#satış'))[0][0],7);
  await a.op('#satış','sync');await w.cron(1);assert.deepEqual((await lately(a,'#satış')).slice(0,2),[[60,'Ada'],[7,'Baran']]);
  // Starting over forgets them until the history has been read again.
  await a.op('#satış','again');assert.deepEqual(await lately(a,'#satış'),[]);await w.cron(1);assert.equal((await lately(a,'#satış')).length,5);
});

test('the panel shows them where somebody decides, and a channel can be left out right there',async()=>{
  const w=world({...people}),old=-400*DAY;
  channel(w,'C1','anket',[say(old,'U2','a1'),...[1,2,3,4,5,6].map(n=>card(n*DAY-9*DAY,'Anket','a'+n))]);channel(w,'C2','proje',[say(old-DAY,'U1','p1'),say(old,'U2','p2'),say(-DAY,'U1','',{subtype:'channel_archive'})]);channel(w,'C3','canlı',[say(-2*DAY,'U1','c1'),say(-DAY,'U2','c2')]);
  const a=await w.client('U1').login(),b=await w.client('U2').login();await a.allow('#anket','#proje','#canlı');await b.allow('#canlı','#proje','#anket');await w.cron(1);
  const {id,stats}=w.move('#proje');assert.deepEqual([stats.last,w.move('#anket').stats.last],[1797000000+old,1797000000-3*DAY],'an app counts, a notice does not');
  // As 3.3.0 left it: the notice about the archive counted as the last date, and the oldest rows do not know when they were read.
  w.db.prepare('UPDATE mc_moves SET stats=? WHERE id=?').run(JSON.stringify({...stats,last:1797000000-DAY,read:0}),id);
  const asked=[],{request}=a;a.request=(path,body,headers)=>{asked.push(body?.full);return request(path,body,headers)};
  const ui=await visit(a);await ui.go('kanallar');
  assert.match(ui.text(),/#anketBaşlatmaya hazırSon mesaj 8 Ara 2026 · Anket \(uygulama\)/);assert.match(ui.text(),/#canlıBaşlatmaya hazırSon mesaj 10 Ara 2026 · Baran/);assert.match(ui.text(),/#projeBaşlatmaya hazırSon mesaj 6 Kas 2025 · Baran/);
  // Several at once: the one that has been quiet for the longest time comes first.
  await ui.click(/^3 hazır kanalı başlat$/);assert.match(ui.text('box'),/Son mesajlarıen eskisi üstte#proje6 Kas 2025 · Baran#anket8 Ara 2026 · Anket \(uygulama\)#canlı10 Ara 2026 · Baran/);assert.match(ui.text('box'),/önce onu kapsam dışına al/);await ui.click(/^Vazgeç$/,'box');
  // One of them: both dates of the bar and the list speak of messages, not of the archive.
  await press(ui,'#proje','Başlat');assert.match(ui.text('box'),/Slack’te25 Kas 2025 – 6 Kas 2025.*Son 2 mesaj6 Kas 2025 \d\d:\d\dBaran5 Kas 2025 \d\d:\d\dAda/);assert.doesNotMatch(ui.text('box'),/taramasına göre/);
  await ui.click(/^Kapsam dışına al$/,'box');assert.match(ui.text('toasts'),/Kapsam dışına alındı/);assert.deepEqual([w.move('#proje').stage,w.move('#proje').run],['out',0]);assert.equal(ui.el('box').open,false);
  await w.cron(2);assert.equal(w.shown().length,0,'nothing was started on the way out');
  await press(ui,'#anket','Başlat');assert.match(ui.text('box'),/Son 5 mesaj\d+ \S+ \d\d:\d\d taramasına göre8 Ara 2026 \d\d:\d\dAnket \(uygulama\)7 Ara 2026 \d\d:\d\dAnket \(uygulama\)/);assert.equal(ui.find('li',/Anket \(uygulama\)$/,'box').length,5);await ui.click(/^Vazgeç$/,'box');
  // The details keep the list when the page asks for less, and still show it once the channel has moved.
  await ui.click(/^#canlı/);assert.match(ui.text(),/Son 2 mesaj.*10 Ara 2026 \d\d:\d\dBaran9 Ara 2026 \d\d:\d\dAda/);
  asked.length=0;for(let i=0;i<3;i++)await ui.advance(20000);assert.equal(asked.at(-1),false,'the page did ask for less');
  assert.match(ui.text(),/Son 2 mesaj/);assert.match(ui.text(),/Mesajı sırada olanlarAdaİzin verdi/);
  await press(ui,'#canlı','Başlat');await ui.click(/^Aktarımı başlat$/,'box');await w.cron(3);await ui.advance(70000);await ui.advance(70000);
  assert.equal(w.move('#canlı').stage,'done');assert.doesNotMatch(ui.text(),/#canlı[^#]*Son mesaj /);assert.match(ui.text(),/Son 2 mesaj/);
  // What has begun to move is finished or paused, no longer left out in passing.
  w.history.C3.push(say(90000,'U1','c3'));await a.op('#canlı','sync');await w.cron(1);await a.op('#canlı','pause');w.db.exec("UPDATE mc_moves SET code='ready',goal='scan',stage='send',run=0 WHERE label='#canlı'");await ui.advance(70000);
  await press(ui,'#canlı','Başlat');assert.match(ui.text('box'),/#canlı aktarımını başlat/);assert.equal(ui.find('button',/Kapsam dışına al/,'box').length,0);await ui.click(/^Vazgeç$/,'box');
  // Whoever allows a channel reads beforehand that administrators see this much and no more.
  channel(w,'C4','sırada',[]);const his=await visit(b);await his.go('izinler');await his.check(/^#sırada/);await his.click(/^1 kanala izin ver$/);assert.match(his.text('box'),/Mesaj metni kaydedilmez\. Yöneticiler yalnızca kanal adını, yazar adlarını, ilerlemeyi ve son 5 mesajın kimden, ne zaman geldiğini görür/);
});

test('a long list of ready channels keeps the quietest twelve in view, in either language',async()=>{
  const w=world({...people});for(let i=0;i<14;i++)channel(w,'C'+i,'k'+String(i).padStart(2,'0'),[say(-i*40*DAY,'U1','x')]);
  const a=await w.client('U1').login();await a.allow(...Array.from({length:14},(_,i)=>'#k'+String(i).padStart(2,'0')));await w.cron(2);
  const ui=await visit(a,'en-GB');await ui.click(/^Start 14 ready channels$/);const text=ui.text('box');
  assert.match(text,/Their last messagesoldest first#k13\d+ \S+ 2025 · Ada#k12/);assert.match(text,/#k02\d+ \S+ 2026 · AdaAnd 2 channels with newer messages\./);assert.doesNotMatch(text,/#k01|#k00/);
  await ui.click(/^Cancel$/,'box');await ui.go('kanallar');await press(ui,'#k13','Start');assert.match(ui.text('box'),/Last messageas of the scan on \d+ \S+ \d\d:\d\d\d+ \S+ 2025, \d\d:\d\dAda/);await ui.click(/^Leave out$/,'box');assert.equal(w.move('#k13').stage,'out');
});
