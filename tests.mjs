// Node 24+. Local, in-memory DB and mock providers. No requests leave the process.
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,existsSync} from 'node:fs';
import {test} from 'node:test';
import {Script} from 'node:vm';
const code=readFileSync(existsSync('worker.js')?'worker.js':'worker.mjs','utf8');
const mod=await import('data:text/javascript;base64,'+Buffer.from(code+'\nexport {dmWriter,openCookie,activeDMs,seal,dmVault,hydrateSlack,vault};').toString('base64'));
const worker=mod.default;
const T=1797858000,W=604800,site='https://migration.example',space='TABC-123',email='test@example.org';
let time=T,env,db,rot,refreshes,deny,oldAuth,unexpected;
Date.now=()=>time*1000;
function setup(rotation=false){
 time=T;rot=rotation;refreshes=0;deny=false;oldAuth=0;unexpected=[];
 db=new DatabaseSync(':memory:');
 const DB={prepare(sql){
  const stmt=db.prepare(sql);let args=[];
  return {bind(...a){args=a;return this},run(){return Promise.resolve({meta:stmt.run(...args)})},first(){return Promise.resolve(stmt.get(...args)??null)},all(){return Promise.resolve({results:stmt.all(...args)})}}
 },async batch(q){db.exec('BEGIN');try{const a=await Promise.all(q.map(s=>s.run()));db.exec('COMMIT');return a}catch(e){db.exec('ROLLBACK');throw e}}};
 env={DB,APP_ORIGIN:site,ALLOWED_EMAIL_DOMAIN:'example.org',SLACK_TEAM_ID:'TABC',CLICKUP_WORKSPACE_ID:'123',SESSION_SECRET:'s'.repeat(36),MIGRATION_KEY:'m'.repeat(36),SLACK_CLIENT_ID:'s',SLACK_CLIENT_SECRET:'ss',CLICKUP_CLIENT_ID:'c',CLICKUP_CLIENT_SECRET:'cc',MIGRATION_ADMINS:email};
}
const get=(sql,...a)=>db.prepare(sql).get(...a);
const snap=()=>get('SELECT * FROM mc_dm_grants');
const job=()=>get('SELECT * FROM mc_jobs');
const json=j=>Response.json(j);
globalThis.fetch=async(url,options={})=>{
 const u=new URL(url),p=u.pathname;
 if(p==='/api/oauth.v2.access'){
  const params=new URLSearchParams(options.body);
  if(params.get('grant_type')==='refresh_token'){
   refreshes++;if(deny)return json({ok:false,error:'invalid_refresh_token'});
   const n=Number(params.get('refresh_token').split('-').at(-1))+1;
   return json({ok:true,token_type:'user',access_token:'slack-'+n,refresh_token:'refresh-'+n,expires_in:43200,team:{id:'TABC'}});
  }
  return json({ok:true,team:{id:'TABC'},authed_user:{id:'U123',access_token:'slack-0',scope:'files:read,users:read',...(rot?{token_type:'user',refresh_token:'refresh-0',expires_in:43200}:{})}});
 }
 const channel={id:'C123',name:'demo',is_private:true,is_member:true};
 if(u.hostname==='slack.com'&&rot&&time>=T+43200&&options.headers.Authorization==='Bearer slack-0'&&p!=='/api/users.info')oldAuth++;
 if(p==='/api/users.info')return json({ok:true,user:{id:'U123',profile:{email}}});
 if(p==='/api/users.list')return json({ok:true,members:[{id:'U123',profile:{email}}]});
 if(p==='/api/auth.test')return json({ok:true,team_id:'TABC',user_id:'U123'});
 if(p==='/api/v2/oauth/token')return json({access_token:'click-credential'});
 if(p==='/api/v2/user')return json({user:{id:12345,email}});
 if(p==='/api/v2/team')return json({teams:[{id:123,name:'Example'}]});
 if(p==='/api/users.conversations'||p==='/api/conversations.list')return json({ok:true,channels:[channel]});
 if(p==='/api/conversations.info')return json({ok:true,channel});
 if(p==='/api/conversations.history')return json({ok:true,messages:[]});
 if(p==='/api/v3/workspaces/123/chat/channels')return json({data:[]});
 unexpected.push(p);throw Error('Unexpected network access');
};
const approval={consentVersion:'7d-v1',approved:true};
function client(){
 const c={cookie:'',async request(path,body){
  const r=await worker.fetch(new Request(site+path,{method:body?'POST':'GET',headers:{Cookie:c.cookie,Origin:site,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined}),env);
  const cookie=r.headers.get('set-cookie');if(cookie){c.set=cookie;c.cookie=cookie.split(';')[0]}
  return r;
 },async api(action,extra={},ok=true){
  const r=await c.request('/api',{action,...extra});const data=await r.json();assert.equal(r.ok,ok,action+' '+JSON.stringify(data));return data;
 },async login(dm=false,inventory=false){
  for(const provider of ['slack','clickup']){
   const {url}=await c.api(provider,{dmConsent:dm,inventory,...approval});
   assert.match(c.set,/Max-Age=600$/);
   const state=new URL(url).searchParams.get('state');
   const callback=await c.request('/callback/'+provider+'?code=mock&state='+state);
   assert.equal(callback.status,303);
  }
  const status=await c.api('status');
  assert.equal(status.ready,true,status.message);assert.match(c.set,/Max-Age=604800$/);return status;
 },async value(){return mod.openCookie(new Request(site,{headers:{Cookie:c.cookie}}),env)},
 async grant(){const {sources}=await c.api('channels');return c.api('grant',{...approval,source:sources[0]})}
 };return c;
}
const person={team:'TABC',workspace:'123',uid:'U456',source:{people:{U123:'Test'}},accounts:{U123:{id:'12345',email}}};
test('7 days from each explicit approval, no renewal on re-login, expiry before cleanup',async()=>{
 setup();const a=client(),b=client();
 const status=await a.login(false,true);assert.equal(status.dmPermission,false);assert.equal(status.sessionExpires,T+W);
 time+=3600;await a.api('grantDM',approval);assert.equal(snap().expires,T+3600+W);
 time+=3600;const {id}=await a.grant();assert.equal(job().expiry,T+7200+W);
 time+=7200;await worker.scheduled({},env);assert.ok(snap());assert.ok(job().secret);
 const st=await b.login(true);assert.equal(st.dmExpires,T+3600+W);assert.equal((await b.grant()).id,id);assert.equal(job().expiry,T+7200+W);
 time=T+W-1;assert.ok((await a.api('status')).ready);time++;assert.equal((await a.api('status')).ready,false);
 assert.equal((await b.api('board')).meta,null);
 time=T+W+3599;const author=await mod.dmWriter(person,env,'U123');await author.guard();
 time++;assert.equal((await b.api('status')).dmPermission,false);assert.ok(snap());await assert.rejects(author.guard);
 await assert.rejects(()=>mod.dmWriter(person,env,'U123'));await worker.scheduled({},env);assert.equal(snap(),undefined);assert.ok(job().secret);
 time=T+W+7199;assert.ok((await b.api('board')).jobs[0].active);
 time++;await b.api('step',{id,mode:'scan',confirmed:true},false);assert.ok(job().secret);
 await worker.scheduled({},env);assert.equal(job().secret,null);assert.equal(job().stage,'closed');assert.deepEqual(unexpected,[]);
});
test('logout and explicit withdrawal are independent, including guard before send',async()=>{
 setup();const a=client(),b=client(),copy=client();
 await a.login(true);const {id}=await a.grant();copy.cookie=a.cookie;
 assert.ok(!snap().secret.includes('click-credential'));assert.ok(!job().secret.includes('slack-0'));
 await a.api('logout');assert.match(a.set,/Max-Age=0/);assert.equal((await copy.api('status')).ready,false);
 assert.ok(snap());assert.ok(job().secret);time+=3600*3;await worker.scheduled({},env);
 const writer=await mod.dmWriter(person,env,'U123');assert.ok((await b.login(false)).dmPermission);
 await b.api('revokeDM',{approved:true});assert.equal(snap(),undefined);assert.ok(job().secret);
 await b.api('grantDM',approval);await assert.rejects(writer.guard);
 await b.api('revoke',{id});assert.equal(job().secret,null);assert.ok(snap());
 await b.api('revokeDM',{approved:true});await b.api('logout');assert.equal((await a.login(false)).dmPermission,false);
});
test('a pre-upgrade client cannot approve a longer grant with the old confirmation',async()=>{
 setup();const a=client();await a.login(false);
 await a.api('grantDM',{approved:true},false);assert.equal(snap(),undefined);
 const {sources}=await a.api('channels');await a.api('grant',{approved:true,source:sources[0]},false);
 assert.equal(job(),undefined);
 const s=await a.value();delete s.sessionVersion;s.exp=T+3600;
 a.cookie=(await mod.seal(env,s)).split(';')[0];
 const g={space,actor:s.uid,login:s.login,expires:s.exp};
 const secret=await mod.dmVault(env,g,{uid:s.uid,email,click:s.click,ct:s.ct});
 db.prepare('INSERT INTO mc_dm_grants VALUES(?,?,?,?,?)').run(g.space,g.actor,g.login,g.expires,secret);
 await worker.scheduled({},env);
 assert.equal((await a.api('status')).dmExpires,T+3600);await a.api('logout');assert.equal(snap(),undefined);
});
test('rotating Slack user, shared refresh chain, independent grant after logout, cleanup',async()=>{
 setup(true);const a=client(),b=client();
 await a.login(true,true);const {id}=await a.grant();const row=get('SELECT * FROM mc_slack_tokens');assert.ok(row&&!row.secret.includes('refresh-0'));
 const session=await a.value();assert.ok(!session.rotation&&!session.st);
 time+=43201;await a.api('channels');assert.equal(refreshes,1);await a.api('channels');assert.equal(refreshes,1);
 time+=100;await a.api('logout');assert.ok(get('SELECT ref FROM mc_slack_tokens'));
 time+=43201;rot=false;await b.login(false);rot=true;const step=await b.api('step',{id,confirmed:true,mode:'scan'});assert.match(step.flag,/Yanıtlar/);assert.equal(refreshes,2);assert.equal(oldAuth,0);
 assert.equal(job().expiry,T+W);assert.equal(snap().expires,T+W);
 await b.api('revoke',{id});assert.equal(get('SELECT * FROM mc_slack_tokens'),undefined);assert.ok(snap());
 assert.deepEqual(unexpected,[]);
});
test('concurrent readers never spend the same refresh twice, failures do not renew grants',async()=>{
 setup(true);const a=client();await a.login(true);await a.grant();
 const x=await a.value();time+=43201;
 const res=await Promise.allSettled([mod.hydrateSlack(env,{...x}),mod.hydrateSlack(env,{...x})]);
 assert.ok(res.some(r=>r.status==='fulfilled'));assert.equal(refreshes,1);
 time+=43201;deny=true;const msg=await a.api('channels',{},false);assert.match(msg.error,/yenilenemedi/);
 assert.equal(job().expiry,T+W);assert.equal(snap().expires,T+W);
 await a.api('revokeDM',{approved:true});assert.equal(snap(),undefined);
 time=T+W;await worker.scheduled({},env);assert.equal(get('SELECT * FROM mc_slack_tokens'),undefined);
});
test('worker UI parses and includes explicit consent and separate connection',async()=>{
 setup();const doc=await (await client().request('/')).text();
 new Script(doc.match(/<script nonce="[^"]+">([\s\S]+?)<\/script>/)[1]);
 assert.match(doc,/7 günlük DM izni ver/);assert.match(doc,/Yalnızca ClickUp’ı bağla/);
 assert.doesNotMatch(doc,/24 saat|bir saat|oturum sonuna kadar/);
});
test('verify current DM and channel credentials without sending or changing time limits',async()=>{
 setup();const a=client();await a.login(true);const {id}=await a.grant();
 time+=8200;
 assert.equal((await a.api('verifyGrant')).expires,T+W);
 assert.equal((await a.api('verifyGrant',{id})).expires,T+W);
 assert.equal(snap().expires,T+W);assert.equal(job().expiry,T+W);
 assert.equal(get('SELECT count(*) AS n FROM sent').n,0);
 db.prepare("UPDATE mc_jobs SET actor='UOTHER' WHERE id=?").run(id);
 await a.api('verifyGrant',{id},false);
 await a.api('revokeDM',approval);await a.api('verifyGrant',{},false);
 assert.deepEqual(unexpected,[]);
});
test('client handlers show expiry in Istanbul, check grants, revoke DM and allow sign-in without sharing',async()=>{
 setup();const a=client();await a.login(true);await a.grant();
 const doc=await (await a.request('/')).text();
 const node=(tag='div')=>({tag,children:[],textContent:'',hidden:false,disabled:false,dataset:{},value:'',setAttribute(){},replaceChildren(...children){this.children=children},append(...children){this.children.push(...children)}});
 const elements=new Map([...doc.matchAll(/\bid="([^"]+)"/g)].map(m=>[m[1],node()]));
 const el=id=>{assert.ok(elements.has(id),id);return elements.get(id)};
 let last;
 const js=doc.match(/<script nonce="[^"]+">([\s\S]+?)<\/script>/)[1];
 const run=new Script(js);
 await run.runInNewContext({document:{getElementById:el,createElement:node},fetch:async(_,q)=>{last=JSON.parse(q.body);return a.request('/api',last)},confirm:()=>true,location:{assign(){}},setTimeout:()=>1,clearTimeout(){}});
 assert.match(el('sessionStatus').textContent,/TSİ/);
 assert.equal(el('dmConsentStatus').textContent,new Date((T+W)*1000).toLocaleString('tr-TR',{timeZone:'Europe/Istanbul'})+' TSİ');
 assert.equal(el('verifyDM').hidden,false);
 await el('verifyDM').onclick();assert.match(el('checkResult').textContent,/doğrulandı/);
 const verify=el('jobs').children[0].children[4].children.find(button=>button.textContent==='İzni doğrula');
 await verify.onclick();assert.match(el('notice').textContent,/doğrulandı/);
 await el('revokeDM').onclick();assert.equal(snap(),undefined);
 await el('logout').onclick();assert.match(a.set,/Max-Age=0/);
 await el('slack').onclick();const state=(await a.value()).state;await a.request('/callback/slack?code=test&state='+state);
 await el('connectOnly').onclick();assert.equal(last.dmConsent,false);
});
test('company configuration is separate from access control and cannot insert markup into the UI',async()=>{
 setup();env.COMPANY_NAME='Demo & Co <test>';env.BRAND_COLOR='#005944';env.COMPANY_LOGO_URL='https://assets.example.org/logo.svg?x=2&y=4';
 const a=client(),r=await a.request('/');const text=await r.text();
 assert.ok(text.includes('Demo &amp; Co &lt;test&gt;'));assert.ok(text.includes('--accent:#005944;'));
 assert.ok(text.includes('https://assets.example.org/logo.svg?x=2&amp;y=4'));
 assert.match(r.headers.get('content-security-policy'),/img-src data: https:\/\/assets.example.org;/);
 assert.ok((await a.login(true)).ready);
 env.ALLOWED_EMAIL_DOMAIN='wrong.example.org';
 assert.equal((await a.api('status')).ready,false);
});
test('invalid logo and color fall back safely, incomplete workspace fails closed',async()=>{
 setup();const a=client();
 env.COMPANY_LOGO_URL='javascript:alert(1)';env.BRAND_COLOR='red;--oops:1';
 const doc=await (await a.request('/')).text();
 assert.doesNotMatch(doc,/javascript:alert|--oops:1/);
 assert.ok(doc.includes('id="companyLogo" hidden'));assert.match(doc,/--accent:#5941ce/);
 env.ALLOWED_EMAIL_DOMAIN='';const bad=await a.request('/');assert.equal(bad.status,400);
});
test('DM and channel participant checks keep a single exact company domain',async()=>{
 setup();const m=await import('data:text/javascript;base64,'+Buffer.from(code+'\nexport {colleague,allowed};').toString('base64'));
 assert.equal(m.colleague('team@example.org',{email}),true);
 for(const address of ['no@other.org','x@other.org@example.org','y@notexample.org','z@sub.example.org']){
  assert.equal(m.colleague(address,{email}),false);assert.equal(m.allowed(env,address),false);
 }
});
