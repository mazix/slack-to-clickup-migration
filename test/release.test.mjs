// The files people download: complete, free of organisation details, and consistent with each other.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read=name=>readFileSync(new URL('../'+name,import.meta.url),'utf8');
const worker=read('worker.js'),preview=read('preview.html');
const api=await import('data:text/javascript;base64,'+Buffer.from(worker+'\nexport {item,heading,outstanding,authURL,placePrivate,maxFileBytes,version};').toString('base64'));
const source={people:{U1:'Alex',U2:'Sam'},bots:new Set()},msg={ts:'1725984000.123456',user:'U1',text:'hello'};
const jpeg={id:'F1',name:'pic.jpg',mimetype:'image/jpeg',size:32};
const doc={id:'F2',name:'test.docx',size:1024,mimetype:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'};

test('the offline preview contains this exact Worker and cannot reach a network',()=>{
  const embedded=preview.match(/<textarea id="code"[^>]*>([\s\S]*?)<\/textarea>/)?.[1];assert.ok(embedded);
  assert.ok(embedded.replaceAll('&lt;','<').replaceAll('&amp;','&')===worker,'Run node build.mjs');
  const policy=preview.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1].split(';').map(s=>s.trim());
  for(const part of ["default-src 'none'",'img-src data:',"connect-src 'none'","form-action 'none'"])assert.ok(policy.includes(part),part);
  assert.doesNotMatch(preview.replace(embedded,''),/fetch\('\/api'|\{\{[a-z]+\}\}/,'sample data only, nothing left to fill in');
});

test('the public build names no organisation, person, workspace or secret',()=>{
  const defaults=JSON.parse(worker.match(/^const defaults=(.+);$/m)[1]);
  assert.deepEqual(defaults,{name:'Migration Center',domain:'',team:'',workspace:'',admins:'',logo:'',color:'#5941ce'});
  const sample=read('wrangler.toml.example');
  assert.match(sample,/^ALLOWED_EMAIL_DOMAIN = "example.org"$/m);assert.match(sample,/^MIGRATION_ADMINS = "admin@example.org"$/m);assert.match(sample,/^MIGRATION_OWNER = "admin@example.org"$/m);
  for(const key of ['SLACK_TEAM_ID','CLICKUP_WORKSPACE_ID','SLACK_CLIENT_ID','CLICKUP_CLIENT_ID','database_id'])assert.ok(sample.includes(key+' = "REPLACE_WITH_'),key);
  assert.doesNotMatch(sample,/(?:CLIENT_SECRET|MIGRATION_KEY|SESSION_SECRET)\s*=/);
  // Addresses in code, sample data and documents use reserved domains only.
  for(const name of ['worker.js','src/ui/demo.js','README.md','SECURITY.md','docs/KURULUM.md','wrangler.toml.example'])
    for(const [,domain] of read(name).matchAll(/[\w.+-]+@([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi))assert.match(domain,/(^|\.)example\.(org|com)$|\.js$/,name+': '+domain);
});

test('versions, cron, limits and settings agree between the code and the documents',()=>{
  assert.equal(JSON.parse(read('package.json')).version,api.version);assert.ok(worker.startsWith('// Slack → ClickUp Migration Center • Cloudflare Worker (ES module) • '+api.version));
  assert.match(read('wrangler.toml.example'),/^crons = \["\* \* \* \* \*"\]$/m);
  const guide=read('docs/KURULUM.md'),settings=new Set([...worker.matchAll(/\benv\.([A-Z][A-Z_]+)\b/g)].map(m=>m[1]).filter(k=>k!=='DB'));
  assert.ok(settings.size>15);
  for(const key of settings){assert.ok(guide.includes('`'+key+'`'),key+' is missing in docs/KURULUM.md')}
  const size=api.maxFileBytes/1024**2+' MiB';for(const name of ['README.md','docs/KURULUM.md'])assert.ok(read(name).includes(size),name+' should name the file limit '+size);
});

test('only full group mode asks Slack for group history',()=>{
  for(const [mode,list,history] of [['false',false,false],['list',true,false],['true',true,true]]){
    const env={ENABLE_GROUP_DMS:mode,APP_ORIGIN:'https://migration.example.org',SLACK_TEAM_ID:'TABC'},q=new URL(api.authURL(env,'slack','test')).searchParams,scopes=q.get('user_scope').split(',');
    assert.equal(scopes.includes('mpim:read'),list);assert.equal(scopes.includes('mpim:history'),history);assert.equal(q.get('redirect_uri'),env.APP_ORIGIN+'/callback/slack');
    assert.ok(!scopes.some(s=>/write|admin/.test(s)),'Slack is only read');
  }
});

test('notes to oneself stay as written, shared messages name the author and the Slack time',()=>{
  const row=api.item(msg,source);
  assert.equal(api.heading(row,{...source,self:true}),'');assert.equal(row.body,'hello');
  assert.equal(api.heading(row,source),'Slack · Alex · '+row.date+' TSİ');assert.equal(api.heading(row,source,{archive:true}),'Slack arşivi · Alex · '+row.date+' TSİ');
});

test('files travel with their message; receipts of earlier releases leave only what is missing',()=>{
  const {files}=api.item({...msg,files:[jpeg,doc]},source),names=(state,miss)=>api.outstanding(state,files,miss).files.map(f=>f.name);
  assert.deepEqual(files.map(f=>[f.name,f.inline]),[['pic.jpg',true],['test.docx',false]]);
  assert.deepEqual(names('done:image'),['test.docx']);assert.deepEqual(names('done:files'),[]);assert.deepEqual(names('done:files','F2'),['test.docx']);assert.equal(api.outstanding('sending:image',files).open,true);
});

test('a file that cannot move is reported, never dropped in silence',()=>{
  const lost=files=>api.item({...msg,files},source).lost.map(f=>f.why);
  assert.deepEqual(lost([{...doc,size:api.maxFileBytes}]),[]);assert.deepEqual(lost([{...doc,size:api.maxFileBytes+1}]),['big']);
  assert.deepEqual(lost([{...doc,mode:'hidden_by_limit'}]),['limit']);assert.deepEqual(lost(Array.from({length:11},(_,i)=>({...doc,id:'F'+i}))),['many']);
  assert.match(api.item({...msg,files:[{...doc,is_external:true,external_url:'https://drive.example.org/1'}]},source).body,/drive\.example\.org/);
});

test('both people of a conversation share one receipt, whatever id Slack shows them',()=>{
  const person=(uid,click)=>[uid,{uid,name:uid,email:uid.toLowerCase()+'@example.org',active:true,bot:false,outside:false,click}],dir={people:new Map([person('U1','12'),person('U2','34')])};
  const s=(uid,click)=>({uid,click,email:uid.toLowerCase()+'@example.org',team:'TABC',workspace:'123'}),entry=id=>({id,self:false,group:false,people:{U1:'Alex',U2:'Sam'}});
  assert.deepEqual(api.placePrivate(s('U1','12'),entry('D1'),dir).owner,api.placePrivate(s('U2','34'),entry('D2'),dir).owner);
  assert.notDeepEqual(api.placePrivate(s('U1','12'),entry('D1'),dir).owner,api.placePrivate({...s('U1','12'),workspace:'456'},entry('D1'),dir).owner);
});
