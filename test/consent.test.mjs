// Permissions: how long they last, what ends them, and what they never cover. Mock providers only.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {world,ts,clock,approval,site,load,age,team,ws} from './sim.mjs';

const WEEK=604800,space=team+'-'+ws,mod=await load('dmWriter,openCookie,hydrateSlack,colleague,allowed');
const people=()=>({U1:{email:'u1@example.org',cu:'1',name:'Ada'},U2:{email:'u2@example.org',cu:'2',name:'Baran'}});
function office(vars){
  const w=world(people(),vars);
  w.slack.C1={id:'C1',name:'genel',members:['U1','U2']};w.history.C1=[{ts:ts(1),user:'U1',text:'bir'},{ts:ts(2),user:'U2',text:'iki'}];
  w.dm=()=>w.get('SELECT * FROM mc_dm_grants');w.job=()=>w.get("SELECT * FROM mc_jobs WHERE source='C1' ORDER BY updated DESC");
  return w;
}
const near=(a,b)=>assert.ok(Math.abs(a-b)<60,a+' is not close to '+b);
const session=async(w,c)=>mod.openCookie(new Request(site,{headers:{Cookie:c.cookie}}),w.env);
const ada={uid:'U1',click:'1',email:'u1@example.org'};

test('seven days from each approval; signing in again, checking or approving twice never moves the deadline',async()=>{
  const w=office(),a=await w.client('U1').login(),t=clock.t;
  assert.equal((await a.api('status')).dmPermission,false);near((await a.api('status')).sessionExpires,t+WEEK);
  clock.t+=3600;await a.api('grantDM',approval);const dm=w.dm().expires;near(dm,t+3600+WEEK);
  clock.t+=3600;await a.allow('#genel');const {id,expiry}=w.job();near(expiry,t+7200+WEEK);
  clock.t+=7200;const b=await w.client('U1').login(true);await b.api('grantDM',approval);await b.allow('#genel');
  assert.equal(w.dm().expires,dm);assert.equal(w.job().id,id);assert.equal(w.job().expiry,expiry);
  assert.equal((await b.api('verifyGrant')).expires,dm);assert.equal((await b.api('verifyGrant',{id})).expires,expiry);
  assert.equal(w.get("SELECT COUNT(*) n FROM sent").n,0,'a check sends nothing');
  // Both end on the second, before any cleanup ran.
  clock.t=dm-5;assert.ok(await mod.dmWriter(w.env,space,ada));
  clock.t=dm+1;assert.ok(w.dm());assert.equal(await mod.dmWriter(w.env,space,ada),null);assert.equal((await b.api('status')).dmPermission,false);
  clock.t=expiry+1;assert.ok(w.job().secret);assert.equal((await b.api('board')).grants[0].active,false);
  await w.cron(12);assert.equal(w.job().secret,null);assert.equal(w.dm(),undefined);
});

test('signing out and withdrawing are independent, stored access is unreadable',async()=>{
  const w=office(),a=await w.client('U1').login(true),copy=w.client('U1');
  await a.allow('#genel');const {id}=w.job();copy.cookie=a.cookie;
  assert.ok(![w.dm().secret,w.job().secret].some(x=>/slack-|cu-/.test(x)));
  await a.api('logout');assert.match(a.set,/Max-Age=0/);assert.equal((await copy.api('status')).ready,false,'a copied cookie ends with the session');
  assert.ok(w.dm()&&w.job().secret);
  const writer=await mod.dmWriter(w.env,space,ada),valid=()=>{const r=writer.live();return !!w.get('SELECT 1 x WHERE '+r.sql,...r.args)};
  assert.ok(valid());
  const b=await w.client('U1').login();assert.ok((await b.api('status')).dmPermission);
  await b.api('revokeDM',{approved:true});assert.equal(valid(),false,'the rule checked before every message notices the withdrawal');assert.ok(w.job().secret);
  await b.api('grantDM',approval);assert.equal(valid(),false,'a new permission does not revive the old one');
  await b.api('revoke',{id});assert.equal(w.job().secret,null);assert.ok(w.dm());
});

test('approval needs the current terms',async()=>{
  const w=office(),a=await w.client('U1').login(),{sources}=await a.api('channels');
  for(const old of [{approved:true},{approved:true,consentVersion:'7d-v1'},{consentVersion:'7d-v2'}]){
    assert.match((await a.api('grantDM',old)).error,/koşulları güncellendi/);assert.match((await a.api('grant',{...old,source:sources[0]})).error,/koşulları güncellendi/);
    assert.match((await a.api('moveDMs',{...old,sources:[]})).error,/koşulları güncellendi/);
  }
  assert.equal(w.dm(),undefined);assert.equal(w.job(),undefined);
});

test('somebody registered in Slack with a private address goes by the company address in EMAIL_ALIASES, and nobody else notices',async()=>{
  const w=office();Object.assign(w.users,{U3:{email:'u3@example.org',cu:'3',name:'Ece'}});Object.assign(w.users.U2,{slackEmail:'Baran@mail.example.com'});w.slack.D1={id:'D1',members:['U1','U2']};w.history.D1=[{ts:ts(1),user:'U1',text:'a'},{ts:ts(2),user:'U2',text:'b'}];
  w.history.C1=[1,2,3,4].map(i=>({ts:ts(i),user:'U'+(i%2+1),text:'m'+i}));
  const knock=async(id,code=w.users[id].cu)=>{const c=w.client(id);for(const [p,k] of [['slack',id],['clickup',code]]){const {url}=await c.api(p,{});await c.request('/callback/'+p+'?code='+k+'&state='+new URL(url).searchParams.get('state'));const s=await c.api('status');if(p==='slack'?!s.slack:!s.ready)return [c,s.message]}return [c,'']};
  const state=async c=>{const m=(await c.api('board')).channels[0];return Object.fromEntries(m.authors.map(a=>[a.name,a.state]))},dm=async c=>(await c.dms()).find(x=>x.entry.id==='D1').status;
  // Without it he cannot come in. His messages would go through the archive and his conversations to a private one.
  const a=await w.client('U1').login(true);await a.allow('#genel');await w.cron(2);
  assert.match((await knock('U2'))[1],/Slack \[S6\]/);assert.deepEqual(await state(a),{Ada:'ok',Baran:'archive'});assert.equal(await dm(a),'vault');
  // Entries that say nothing, that lead out of the company or that belong to somebody else change nothing.
  for(const list of ['baran@mail.example.com','=u2@example.org','baran@mail.example.com=','ece@mail.example.com=u2@example.org','baran@mail.example.com=u2@other.example.com']){w.env.EMAIL_ALIASES=list;assert.match((await knock('U2'))[1],/Slack \[S6\]/,list)}
  const before=w.all('SELECT id,actor,secret,expiry FROM mc_jobs').concat(w.all('SELECT actor,secret,expires FROM mc_dm_grants'));
  w.env.EMAIL_ALIASES=' ece@mail.example.com=u3@example.org ;\n BARAN@mail.example.com = u2@example.org ';clock.t+=61;
  // An alias opens no ClickUp account: he has to sign in to the one with that address.
  assert.match((await knock('U2','3'))[1],/aynı olmalı/);
  assert.equal((await a.api('status')).ready,true);assert.equal((await a.api('status')).dmPermission,true);assert.deepEqual(w.all('SELECT id,actor,secret,expiry FROM mc_jobs').concat(w.all('SELECT actor,secret,expires FROM mc_dm_grants')),before,'every permission stays as it was given');
  await a.op('#genel','start');await w.cron(2);assert.deepEqual(await state(a),{Ada:'ok',Baran:'wait'});assert.equal(w.shown().length,0,'his messages wait for him now');assert.equal(await dm(a),'wait');
  const [b,said]=await knock('U2');assert.equal(said,'');assert.equal((await b.api('status')).email,'u2@example.org');assert.deepEqual((await b.api('board')).needs.map(n=>n.entry.label),['#genel']);
  await b.allow('#genel');await b.api('grantDM',approval);await w.cron(3);
  assert.deepEqual(w.shown().map(m=>m.user_id),['2','1','2','1']);assert.equal(await dm(a),'ready');
  const boss=(await a.api('people')).people.find(p=>p.label==='Baran');assert.deepEqual([boss.email,boss.click,!!boss.login],['u2@example.org',true,true]);
});

test('signing in gives only what the page said in the ClickUp step, and nothing under older terms',async()=>{
  const w=office(),c=w.client('U1'),all={dmConsent:true,inventory:true,consentVersion:'7d-v2'},rows=()=>w.get('SELECT (SELECT COUNT(*) FROM mc_dm_grants)+(SELECT COUNT(*) FROM mc_index) n').n;
  const step=async(provider,body,code)=>{const {url}=await c.api(provider,body);return c.request('/callback/'+provider+'?code='+code+'&state='+new URL(url).searchParams.get('state'))};
  assert.deepEqual((await c.api('status')).wants,{dmConsent:true,inventory:true},'the boxes are ticked beforehand');
  await step('slack',all,'U1');assert.match((await c.api('clickup',{...all,consentVersion:'7d-v1'})).error,/sayfayı yenile/);
  await step('clickup',{},'1');assert.equal((await c.api('status')).ready,true);assert.equal(rows(),0,'a ticked box counts only once the page sent it');
  await c.api('logout');await step('slack',{},'U1');await step('clickup',all,'1');assert.equal(rows(),2);
});

test('a permission given under the 2.x terms reads no channel, because later messages would be missing without a word',async()=>{
  const w=office(),a=await w.client('U1').login(),b=await w.client('U2').login(),state=()=>{const m=w.move('#genel');return [m.stage,m.code,m.run,w.shown().length]};
  await a.allow('#genel');await b.allow('#genel');await age(w);
  clock.t+=600;w.history.C1.push({ts:Math.floor(clock.t)+'.000100',user:'U2',text:'izinden sonra'});
  await a.op('#genel','start');await w.cron(3);
  assert.deepEqual(state(),['scan','reader',1,0]);assert.match(w.move('#genel').flag,/izni eski koşullarla verilmiş, onaydan sonra yazılanları kapsamıyor/);
  assert.deepEqual(w.log.filter(r=>/conversations\.(history|replies)/.test(r.path)),[],'nothing is read with it');assert.ok((await a.api('board')).grants[0].old);
  // Whoever gave such a permission is asked for a new one, each on their own page and in the owner’s list.
  const needs=async c=>(await c.api('board')).needs.map(n=>[n.entry.label,n.n]);assert.deepEqual([await needs(a),await needs(b)],[[['#genel',0]],[['#genel',0]]]);assert.deepEqual((await a.api('people')).people.map(p=>p.needs),[['#genel'],['#genel']]);
  // Ada renews, and the channel is read to the end by itself. Baran is asked before any of his messages move: his last one is newer than his permission.
  await a.allow('#genel');assert.deepEqual(w.all("SELECT terms,secret IS NOT NULL live FROM mc_jobs WHERE actor='U1' ORDER BY terms"),[{terms:1,live:0},{terms:2,live:1}]);
  await w.cron(1);assert.deepEqual(state(),['send','perm',1,0]);assert.match(w.move('#genel').flag,/Baran/);assert.deepEqual([await needs(a),await needs(b)],[[],[['#genel',2]]]);
  // She changes her mind, and her own message waits again. Baran could bring the channel back, and two messages of his wait as well: one request, with their number.
  await a.api('revoke',{id:w.get("SELECT id FROM mc_jobs WHERE actor='U1' AND terms=2").id});await a.op('#genel','sync');await w.cron(1);assert.equal(w.move('#genel').code,'reader');assert.deepEqual([await needs(a),await needs(b)],[[['#genel',1]],[['#genel',2]]]);await a.allow('#genel');
  await b.allow('#genel');await w.cron(1);assert.deepEqual(state(),['done','',0,3]);assert.deepEqual(w.texts(),['bir','iki','izinden sonra']);
});

test('it still lets its author’s own messages go, and never stands in the way of a permission that reads more',async()=>{
  const w=office(),a=await w.client('U1').login(),b=await w.client('U2').login();
  await a.allow('#genel');await b.allow('#genel');await age(w,'U1');   // the owner’s, which reads first otherwise
  clock.t+=600;w.history.C1.push({ts:Math.floor(clock.t)+'.000100',user:'U2',text:'sonra'});w.log.length=0;
  await a.op('#genel','start');await w.cron(2);
  assert.equal(w.move('#genel').stage,'done');assert.deepEqual(w.shown().map(m=>[m.user_id,m.content.split('\n')[1]]),[['1','bir'],['2','iki'],['2','sonra']]);
  const reads=w.log.filter(r=>/conversations\.(history|replies)/.test(r.path));assert.ok(reads.length&&reads.every(r=>r.auth.endsWith('U2')));
  // Slack closes Baran’s login. Approving once more would not change his permission, so only Ada is asked.
  w.users.U2.revoked=true;await a.op('#genel','sync');await w.cron(1);assert.equal(w.move('#genel').code,'reader');assert.match(w.move('#genel').flag,/okuyabilen izin kalmadı/);
  assert.deepEqual(await Promise.all([a,b].map(async c=>(await c.api('board')).needs.length)),[1,0]);
});

test('rotating Slack access: one refresh chain for session and permission, removed when both are gone',async()=>{
  const w=office();w.rotate=true;
  const a=await w.client('U1').login(true);await a.allow('#genel');const {id,expiry}=w.job();
  const s=await session(w,a);assert.ok(!s.rotation&&!s.st,'the cookie holds no Slack token');
  assert.ok(!w.get('SELECT * FROM mc_slack_tokens').secret.includes('refresh-'));
  clock.t+=43300;await a.api('channels');assert.equal(w.refreshes,1);await a.api('channels');assert.equal(w.refreshes,1);
  await a.api('logout');assert.ok(w.get('SELECT ref FROM mc_slack_tokens'),'the permission still needs the chain');
  clock.t+=43300;await w.cron(2);assert.equal(w.refreshes,2);assert.equal(w.stale,0);assert.equal(w.job().expiry,expiry);
  w.rotate=false;const b=await w.client('U1').login();await b.api('revoke',{id});
  assert.equal(w.get('SELECT ref FROM mc_slack_tokens'),undefined);assert.ok(w.dm());
});

test('with rotating Slack access no request of the page goes out without a token',async()=>{
  const w=office();w.rotate=true;w.slack.D1={id:'D1',members:['U1','U2']};w.history.D1=[{ts:ts(1),user:'U1',text:'x'}];
  const a=await w.client('U1').login(true);await a.allow('#genel');await w.cron(1);
  const source=(await a.api('listDMs')).sources[0],{id}=w.move('#genel'),row=(await a.api('preview',{source,remaining:'all'})).rows[0],message={source,share:true,ts:row.ts,parent:'',rev:row.rev};
  w.afterPost=()=>new Response('x',{status:502});await a.api('send',message);w.afterPost=null;
  const inputs={settle:{...message,how:'seen'},preview:{source,remaining:'all'},issues:{id},targets:{id},move:{id,op:'sync'},moveDMs:{...approval,sources:[source]},shareIndex:approval,grantDM:approval,resolve:{id,ts:row.ts,how:'seen'},verifyGrant:{},dropIndex:approval,revokeDM:approval};
  for(const action of ['board','tick','people','events','coverage','channels','listDMs',...Object.keys(inputs)]){
    clock.t+=700;   // longer than anything stays in memory
    const r=await a.api(action,inputs[action]);assert.equal(r.error,undefined,action+' '+r.error);
  }
  assert.deepEqual(w.log.filter(r=>/slack\.com$/.test(r.host)&&!r.path.includes('oauth')&&!r.auth.startsWith('slack-')),[]);
});

test('parallel readers never spend a refresh token twice, and a refused refresh extends nothing',async()=>{
  const w=office();w.rotate=true;
  const a=await w.client('U1').login(true);await a.allow('#genel');const {expiry}=w.job(),{expires}=w.dm(),s=await session(w,a);
  clock.t+=43300;
  const got=await Promise.allSettled([1,2,3].map(()=>mod.hydrateSlack(w.env,{...s})));
  assert.ok(got.some(r=>r.status==='fulfilled'));assert.equal(w.refreshes,1);
  clock.t+=43300;w.denyRefresh=true;assert.match((await a.api('channels')).error,/yenilenemedi/);
  assert.equal(w.job().expiry,expiry);assert.equal(w.dm().expires,expires);
});

test('a permission can only be checked and withdrawn by the person who gave it',async()=>{
  const w=office(),a=await w.client('U1').login(true),b=await w.client('U2').login();
  await a.allow('#genel');const {id}=w.job();
  assert.match((await b.api('verifyGrant',{id})).error,/bulunamadı/);await b.api('revoke',{id});assert.ok(w.job().secret);
  assert.match((await b.api('verifyGrant')).error,/bulunamadı/);assert.ok(w.dm());
});

test('an ended session is told apart from an error, so the page can offer the sign-in again',async()=>{
  const w=office(),a=await w.client('U1').login();
  clock.t+=WEEK+5;assert.equal((await a.api('status')).ready,false);assert.equal((await a.api('board')).http,401);
});

test('branding cannot insert markup and is separate from who may enter',async()=>{
  const w=office({COMPANY_NAME:'Demo & Co <test>',BRAND_COLOR:'#005944',COMPANY_LOGO_URL:'https://assets.example.org/logo.svg?x=2&y=4'}),a=w.client('U1');
  const r=await a.request('/'),text=await r.text();
  assert.ok(text.includes('Demo &amp; Co &lt;test&gt;'));assert.ok(text.includes('--accent:#005944;'));assert.ok(text.includes('https://assets.example.org/logo.svg?x=2&amp;y=4'));
  assert.match(r.headers.get('content-security-policy'),/img-src data: https:\/\/assets\.example\.org;/);
  await a.login();w.env.ALLOWED_EMAIL_DOMAIN='wrong.example.org';assert.equal((await a.api('status')).ready,false);
});

test('in the header a logo takes the place of the company name',async()=>{
  const head=async env=>{const t=await (await office(env).client('U1').request('/')).text();return {bar:t.match(/<div class="brand"[\s\S]*?<\/div>/)[0],rules:t.match(/<style[\s\S]*?<\/style>/)[0]}};
  const logo='https://assets.example.org/logo.svg',named=await head({COMPANY_NAME:'Demo',COMPANY_LOGO_URL:logo}),bare=await head({COMPANY_LOGO_URL:logo}),plain=await head({});
  // The name is still there for screen readers and for a logo that does not load.
  assert.match(named.bar,/^<div class="brand" ><img id="companyLogo" src="[^"]+" alt="Demo"/);assert.ok(named.bar.includes('<strong>Demo</strong><span>Migration Center</span>'));
  assert.ok(named.rules.includes('.brand img:not([hidden])~strong,.brand[data-own] img[hidden]~span{display:none}'));
  assert.match(bare.bar,/^<div class="brand" data-own><img id="companyLogo" src="[^"]+" alt=""/);
  assert.match(plain.bar,/^<div class="brand" data-own><img id="companyLogo" hidden alt=""/);
});

test('an unusable logo or colour falls back, a missing company domain closes the site',async()=>{
  const w=office({COMPANY_LOGO_URL:'javascript:alert(1)',BRAND_COLOR:'red;--oops:1'}),a=w.client('U1'),doc=await (await a.request('/')).text();
  assert.doesNotMatch(doc,/javascript:alert|--oops:1/);assert.ok(doc.includes('id="companyLogo" hidden'));assert.match(doc,/--accent:#5941ce/);
  w.env.ALLOWED_EMAIL_DOMAIN='';assert.equal((await a.request('/')).status,400);
});

test('only one exact company domain counts as inside',()=>{
  const env={ALLOWED_EMAIL_DOMAIN:'example.org'},s={email:'u1@example.org'};
  assert.equal(mod.colleague('team@example.org',s),true);
  for(const address of ['no@other.org','x@other.org@example.org','y@notexample.org','z@sub.example.org']){assert.equal(mod.colleague(address,s),false);assert.equal(mod.allowed(env,address),false)}
});
