// Two languages: nothing is left untranslated, each reader gets their own, and moved messages have one.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {world,ts,rich,file,png,clock,approval} from './sim.mjs';
import {visit} from './dom.mjs';
import {files,texts,turkish,leftovers} from './words.mjs';

const people=()=>({U1:{email:'u1@example.org',cu:'1',name:'Ada'},U2:{email:'u2@example.org',cu:'2',name:'Sam'},U3:{email:'u3@example.org',cu:'3',name:'Max'},UX:{email:'lee@example.org',name:'Lee',deleted:true}});
const say=(n,user,text,more)=>({ts:ts(n),user,text,...more});
const english=c=>({...c,api:async(action,extra={})=>{const r=await c.request('/api',{action,...extra},{'Accept-Language':'en-GB,en;q=0.9,tr;q=0.8'});return {http:r.status,...await r.json()}}});

test('every text in the code stands in both languages, with the same values in it',()=>{
  // Words the Worker adds to messages have a table of their own. The rest are addresses inside the page and the name of a language.
  const table=readFileSync(new URL('../src/content.js',import.meta.url),'utf8').match(/^  tr:\{.*\},$/m)[0],known=new Set(['ozet','kanallar','kisiler','kayitlar','sohbetler','izinler','kapsam','katalog','Türkçe',' TSİ']);
  const helpers=new Set('T J n s x num some plural people percent suffix list span when hour day label length names map join count'.split(' '));
  let pairs=0;
  for(const name of files){
    const {pairs:found,alone}=texts(name);
    for(const p of found){
      pairs++;assert.equal(p.count,2,p.at+' needs a Turkish and an English text');
      assert.deepEqual(leftovers(p.en).filter(w=>name!=='ui/demo.js'||!p.tr.includes('Mert')),[],p.at+' · '+p.en);
      const [a,b]=p.names.map(l=>new Set(l.filter(x=>!helpers.has(x)))),lost=[...a].filter(x=>!b.has(x)).concat([...b].filter(x=>!a.has(x)));
      if(name!=='ui/demo.js'&&name!=='ui/crossing.js')assert.deepEqual(lost,[],p.at+' puts different values into the two languages');
    }
    if(name!=='ui/demo.js')for(const a of alone)if(!/\b(SELECT|UPDATE|INSERT|DELETE|CREATE)\b/.test(a.text)&&!table.includes("'"+a.text+"'")&&!known.has(a.text.replace('#','')))assert.deepEqual(leftovers(a.text),[],a.at+' · '+a.text);
  }
  assert.ok(pairs>700&&turkish.size>700,'the reader of the sources still finds the texts');
});

test('the sample company of the preview speaks English as well',()=>{
  const page={};new Function('globalThis',readFileSync(new URL('../src/ui/demo.js',import.meta.url),'utf8'))(page);
  const crew=new Set('ada yılmaz baran koç ece kaplan deniz arslan selin öztürk mert aydın zeynep şahin kerem doğan ipek çelik onur kılıç naz erdem tolga uçar defne acar emre tunç pınar güneş can bulut lale sezer umut eren cem polat'.split(' '));
  const ask=(action,more={})=>page.demo.answer({action,...more},'en'),sample=ask('board').channels.find(m=>m.stats.fix).id;
  const answers=[ask('board'),...['people','events','coverage','channels','targets','listDMs'].map(a=>ask(a,{id:sample})),ask('issues',{id:sample}),ask('preview',{source:ask('listDMs').sources[2],remaining:'all'}),ask('send')];
  const strings=x=>typeof x==='string'?[x]:x&&typeof x==='object'?Object.values(x).flatMap(strings):[];
  for(const s of strings(answers).filter(s=>!/@|^https:/.test(s)))assert.deepEqual(leftovers(s).filter(w=>!crew.has(w)),[],s);
});

function office(vars){
  const w=world(people(),vars);
  w.slack.C1={id:'C1',name:'general',members:['U1','U2','U3']};w.history.C1=[...Array.from({length:12},(_,i)=>say(i+1,'U'+(i%3+1),'note '+i)),say(20,'UX','old one'),say(21,'U1','drawing',{files:[file(w,'F1','a.step','application/step',png,{gone:true})]}),say(22,'U1','x',{subtype:'channel_join'})];
  w.slack.C2={id:'C2',name:'sales',members:['U1','U2']};w.history.C2=[say(1,'U1','a'),say(2,'U2','b')];
  w.slack.C3={id:'C3',name:'secret',priv:true,members:['U1','U3']};w.history.C3=[say(1,'U1','g')];
  w.slack.C4={id:'C4',name:'old',members:['U1'],archived:true};w.history.C4=[];
  w.slack.D1={id:'D1',members:['U1','U2']};w.history.D1=[say(1,'U1','hello'),say(2,'U2','hi')];
  w.slack.D0={id:'D0',members:['U1','U1']};w.history.D0=[say(1,'U1','remember')];
  w.slack.G1={id:'G1',members:['U1','U2','U3']};w.history.G1=[say(1,'U3','all')];
  w.users.G={email:'guest@customer.com',cu:'9',name:'Guest'};w.channels.g={id:'g',type:'CHANNEL',name:'sales',visibility:'PUBLIC',members:['1','2','9']};
  return w;
}

test('an English reader meets no Turkish on any page, in any dialog, or in anything the Worker says',async()=>{
  const w=office(),seen=[];
  const clean=(ui,...parts)=>{for(const id of parts.length?parts:['main','nav','toasts','note'])if(ui.el(id)){const t=ui.text(id);seen.push(t);assert.deepEqual(leftovers(t),[],id+': '+t.slice(0,600))}};
  // Signing in
  const c=w.client('U1');let ui=await visit(c,'en-US');
  assert.equal(ui.lang,'en');assert.match(ui.text(),/We are moving from Slack to ClickUp/);clean(ui);await ui.click(/Connect Slack/);
  for(const [provider,code] of [['slack','U1'],['clickup','1']]){
    await c.request('/callback/'+provider+'?code='+code+'&state='+new URL(ui.redirect).searchParams.get('state'));ui=await visit(c,'en-US');clean(ui);
    if(provider==='slack'){for(const box of [/^Give DM permission/,/^Share the names of my private channels/])await ui.check(box,false);await ui.click(/^Connect ClickUp$/)}
  }
  assert.match(ui.text(),/The migration has not started yet/);
  // Allowing channels, then everything an owner sees while they are scanned, wait and move
  await ui.go('izinler');clean(ui);await ui.click(/Select all shown/);assert.match(ui.text(),/3 channels selected/,'archived ones are only ticked by hand');await ui.check(/^#old/);await ui.click(/^Allow 4 channels$/);assert.match(ui.text('box'),/lasts 7 days.*archived in Slack\. Such channels do not move by default\. This way you add them/);clean(ui,'box');await ui.click(/^Allow$/,'box');clean(ui);
  await w.cron(1);await ui.advance(20000);await ui.go('ozet');clean(ui);await ui.click(/^Start/);clean(ui,'box');await ui.click(/Start transfer/,'box');clean(ui);
  await w.cron(2);await ui.advance(20000);await ui.advance(7000);clean(ui);assert.match(ui.text(),/No channel is left behind/);
  await ui.go('kanallar');clean(ui);for(const name of [/^#general/,/^#sales/,/^#secret/,/^#old/])await ui.click(name);clean(ui);
  await ui.click(/^Copy reminder$/);assert.match(ui.copied.at(-1),/we are moving from Slack to ClickUp/);assert.deepEqual(leftovers(ui.copied.at(-1)),[]);
  for(const label of ui.find('label',/Do not wait for missing permissions/)){
    const box=label.all().find(n=>n.tag==='input');box.checked=true;box.fire('change');await ui.settle();clean(ui,'box');await ui.click(/^Approve$/,'box');
  }
  await w.cron(3);await ui.advance(20000);clean(ui);assert.match(ui.text(),/The target channel has accounts from outside the company: Guest\. It continues once/);
  await ui.click(/^Approve$/);clean(ui,'box');await ui.click(/^Approve$/,'box');await w.cron(1);await ui.advance(20000);
  await ui.click(/^Review$/);clean(ui,'box');assert.match(ui.text('box'),/A file could not be moved.*a\.step, could not be downloaded from Slack/);ui.el('box').close();await ui.settle();
  // Someone deletes one of the channels in ClickUp, the other is still there
  await ui.click(/^#general/);await ui.click(/^#sales/);await ui.click(/^Start over$/);assert.match(ui.text('box'),/still there and has messages in it/);clean(ui,'box');await ui.click(/^Cancel$/,'box');
  delete w.channels[Object.values(w.channels).find(c=>c.name==='general').id];await ui.advance(301000);await ui.advance(7000);clean(ui);assert.match(ui.text(),/#generalIts ClickUp channel was deleted\. Start over or leave it out/);
  await ui.click(/^#general/);clean(ui);await ui.click(/^Start over$/);assert.match(ui.text('box'),/Move #general again from the beginning\?/);clean(ui,'box');await ui.click(/^Start over$/,'box');clean(ui);await w.cron(2);await ui.advance(20000);clean(ui);
  await ui.go('kisiler');clean(ui);await ui.click(/^Remind$/);assert.deepEqual(leftovers(ui.copied.at(-1)),[]);
  await ui.go('kayitlar');clean(ui);assert.match(ui.text(),/#general Transfer started/);assert.match(ui.text(),/Done, \d+ messages moved/);
  // Private conversations and single messages
  await ui.go('sohbetler');clean(ui);assert.match(ui.text(),/Notes to yourself/);await ui.click(/Select all shown/);await ui.click(/^Move 3 conversations$/);clean(ui,'box');await ui.click(/Start transfer/,'box');
  await w.cron(2);await ui.advance(20000);clean(ui);assert.match(ui.text(),/Waiting for permission: /);await ui.click(/Move without waiting/);clean(ui,'box');await ui.click(/^Cancel$/,'box');
  // Its own permissions, withdrawn and expired
  await ui.go('izinler');clean(ui);await ui.click(/^Check$/);clean(ui);await ui.click(/^Withdraw$/);clean(ui,'box');await ui.click(/^Withdraw$/,'box');clean(ui);
  clock.t+=604800;await w.cron(12);ui=await visit(await w.client('U1').login(),'en-US');await ui.go('sohbetler');clean(ui);assert.match(ui.text(),/Your 7-day permission expired/);
  assert.ok(seen.length>50,'the walk really happened');
});

test('the choice of a reader stays in the browser, and switching says everything again',async()=>{
  const w=office(),a=await w.client('U1').login();await a.allow('#sales');await w.cron(1);await a.op('#sales','options',{archive:true});await a.op('#sales','start');await w.cron(1);
  let ui=await visit(a,'de-DE');assert.equal(ui.lang,'en','whoever does not read Turkish starts in English');
  assert.match(ui.text(),/accounts from outside the company: Guest/);
  await ui.click(/^Türkçe$/,'account');assert.equal(ui.lang,'tr');assert.match(ui.text(),/şirket dışından hesap var: Guest/);assert.match(ui.text('nav'),/Genel bakış/);
  await ui.go('kayitlar');assert.match(ui.text(),/Aktarım başlatıldı/);await ui.click(/^English$/,'account');assert.match(ui.text(),/Transfer started/);assert.doesNotMatch(ui.text(),/Aktarım başlatıldı/);
  await ui.click(/^Türkçe$/,'account');ui=await visit(a,'en-US');assert.equal(ui.lang,'tr');
});

test('an answer still on its way while the reader switches is not shown in the old language',async()=>{
  const w=office(),a=await w.client('U1').login();await a.allow('#sales','#secret');await w.cron(1);await a.op('#sales','start');await w.cron(1);await a.op('#secret','start');
  const ui=await visit(a);await ui.go('kanallar');assert.match(ui.text(),/İzin bekleniyor: Sam/);
  let release;const gate=new Promise(done=>{release=done}),until=async ok=>{for(let i=0;i<20000&&!ok();i++)await new Promise(done=>setImmediate(done))};
  let held=0;w.fault=r=>r.path.endsWith('conversations.info')?(held++,gate.then(()=>null)):null;
  const slow=ui.advance(3000);await until(()=>held);assert.equal(held,1,'the page is moving messages and has no answer yet');
  const click=ui.click(/^English$/,'account');await until(()=>/Waiting for permission: Sam/.test(ui.text()));assert.match(ui.text(),/Waiting for permission: Sam/);
  release();await Promise.all([slow,click]);assert.match(ui.text(),/Waiting for permission: Sam/);assert.doesNotMatch(ui.text(),/İzin bekleniyor/);
});

test('neither is what the page found out about deleted channels',async()=>{
  const w=office(),a=await w.client('U1').login();await a.allow('#secret');await w.cron(1);await a.op('#secret','start');await w.cron(1);for(const id of Object.keys(w.channels))if(w.channels[id].name==='secret')delete w.channels[id];
  const ui=await visit(a);assert.match(ui.text(),/Bütün kanallar ClickUp’ta/);
  let release;const gate=new Promise(done=>{release=done}),until=async ok=>{for(let i=0;i<20000&&!ok();i++)await new Promise(done=>setImmediate(done))};
  let held=0;w.fault=r=>r.method==='GET'&&r.path.endsWith('/chat/channels')?(held++,gate.then(()=>null)):null;
  const slow=ui.advance(3000);await until(()=>held);assert.equal(held,1);const click=ui.click(/^English$/,'account');await until(()=>/All channels are in ClickUp/.test(ui.text()));
  release();let old=0;for(let i=0;i<600;i++){if(/silinmiş/.test(ui.text()))old++;await new Promise(done=>setImmediate(done))}
  await Promise.all([slow,click]);assert.equal(old,0,'not even for a moment');await ui.advance(301000);assert.match(ui.text(),/Its ClickUp channel was deleted/);
});

test('one stored reason, two readers; without a preference the answer is Turkish',async()=>{
  const w=office(),a=await w.client('U1').login(),e=english(a);await a.allow('#general');await w.cron(1);await a.op('#general','start');await w.cron(1);
  const flag=async c=>(await c.api('board')).channels[0].flag;
  assert.equal(await flag(a),'İzin bekleniyor · Sam, Max');assert.equal(await flag(e),'Waiting for permission · Sam, Max');
  assert.match((await e.api('move',{id:'x',op:'start',confirmed:true})).error,/^Not a valid record/);assert.match((await a.api('move',{id:'x',op:'start',confirmed:true})).error,/^Geçersiz kayıt/);
  const bad=await a.request('/callback/slack?code=x&state=y');assert.equal(bad.status,303);assert.match((await e.api('status')).message,/could not be verified/);
  // Rows an earlier release wrote are shown as they are.
  w.db.exec("INSERT INTO mc_events(space,at,level,text) SELECT space,at,'info','#eski · Bitti' FROM mc_events LIMIT 1");
  const b=english(await w.client('U1').login());assert.ok((await b.api('events')).events.some(x=>x.text==='#eski · Bitti'));
});

test('MESSAGE_LANGUAGE=en: headers, archive, replies, forwards and files are English in ClickUp',async()=>{
  const w=office({MESSAGE_LANGUAGE:'en'});delete w.channels.g;
  w.history.C2=[say(1,'U1','parent'),say(2,'U2','late reply',{thread_ts:ts(90)}),say(3,'UX','bye'),say(4,'U1','',{attachments:[{is_share:true,author_id:'U2',ts:ts(0),text:'see this'}]}),say(5,'U1','plan & more',{files:[file(w,'F5','plan.pdf','application/pdf',png)]}),say(6,'U1','in <#C9>')];
  w.history.C2.push(say(90,'U1','root'));
  const a=await w.client('U1').login(),b=await w.client('U2').login();await a.allow('#sales');await b.allow('#sales');await w.cron(1);await a.op('#sales','start');await w.cron(2);
  assert.equal(w.move('#sales').stage,'done');const out=w.shown().map(m=>m.content);
  assert.match(out[0],/^Slack · Ada · \d\d [A-Z][a-z]+ 2026 \d\d:\d\d:\d\d GMT\+3\nparent$/);assert.ok(out.some(t=>/^Slack archive · Lee · /.test(t)));
  assert.ok(out.some(t=>/\n↪ Forwarded message · Sam · .* GMT\+3\n> see this/.test(t)));assert.ok(out.some(t=>/ · files\n\n\[File 1\]\(#attachment#/.test(t)));assert.ok(out.some(t=>/\nin #private-channel$/.test(t)));
  assert.deepEqual(leftovers(out.join('\n')),[]);
});

test('changing the language of messages in the middle repeats nothing',async()=>{
  const w=office();delete w.channels.g;w.history.C2=[say(1,'U1','first'),say(2,'UX','from the archive'),say(3,'U2','second',{thread_ts:ts(1)}),say(4,'U1','third')];
  const a=await w.client('U1').login(),b=await w.client('U2').login();await a.allow('#sales');await b.allow('#sales');await w.cron(1);await a.op('#sales','start');
  // Each message arrives, but its answer is lost, and the company changes the setting before the next look.
  const lost=new Set();w.afterPost=m=>{const k=m.content.split('\n')[1];if(lost.has(k))return null;lost.add(k);w.env.MESSAGE_LANGUAGE=w.env.MESSAGE_LANGUAGE==='en'?'tr':'en';return new Response('x',{status:502})};
  await w.cron(12);
  assert.equal(w.move('#sales').stage,'done');assert.equal(w.move('#sales').stats.fix,0);assert.deepEqual(w.shown().map(m=>m.content.split('\n')[1]).sort(),['first','from the archive','second','third']);
});
