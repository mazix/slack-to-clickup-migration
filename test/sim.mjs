// In-memory Slack, ClickUp and D1 for the tests. Runs the built worker.js unchanged; nothing leaves the process.
import {DatabaseSync} from 'node:sqlite';
import {AsyncLocalStorage} from 'node:async_hooks';
import {readFileSync} from 'node:fs';

export const site='https://migration.example',team='TABC',ws='123';
export const T0=1797858000;
export const clock={t:T0};
Date.now=()=>Math.round(clock.t*1000);
const realTimeout=globalThis.setTimeout;
globalThis.setTimeout=(fn,ms=0,...a)=>realTimeout(()=>{clock.t+=ms/1000;fn(...a)},0);
AbortSignal.timeout=()=>new AbortController().signal;
console.warn=()=>{};

const code=readFileSync(new URL('../worker.js',import.meta.url),'utf8');
export const load=extra=>import('data:text/javascript;base64,'+Buffer.from(code+'\nexport {'+extra+'};').toString('base64'));
const {default:worker}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
const invocation=new AsyncLocalStorage();
let worlds=0;

export const ts=n=>(1797000000+n)+'.000100';
export const rich=(...elements)=>[{type:'rich_text',elements:[{type:'rich_text_section',elements}]}];

export function world(users,vars={}){
  clock.t=Math.max(clock.t,T0)+100000;   // a fresh stretch of time keeps in-memory caches of earlier tests out
  const n=++worlds;
  const w={users,slack:{},history:{},files:{},channels:{},messages:{},uploads:{},seq:1,log:[],fault:null,latency:.15,limit:null,used:{},
    rotate:false,chains:[],refreshes:0,stale:0,denyRefresh:false};   // Slack token rotation, one chain per authorization
  const db=w.db=new DatabaseSync(':memory:');
  w.get=(sql,...a)=>{const r=db.prepare(sql).get(...a);return r&&{...r}};
  w.all=(sql,...a)=>db.prepare(sql).all(...a).map(r=>({...r}));
  const spend=()=>{const i=invocation.getStore();if(i&&++i.db>1000)throw Error('D1_ERROR: Too many API requests by single Worker invocation.')};
  const statement=(sql,args=[])=>({sql,args,
    bind(...a){if(a.length>100)throw Error('D1: too many SQL variables');if(a.includes(undefined))throw Error('D1_TYPE_ERROR: Type undefined not supported: '+sql);return statement(sql,a)},
    exec(){const st=db.prepare(sql);return /^\s*(SELECT|WITH)/i.test(sql)?{results:st.all(...args).map(r=>({...r})),meta:{changes:0}}:{results:[],meta:{...st.run(...args)}}},
    async run(){spend();return this.exec()},
    async first(){spend();const r=db.prepare(sql).get(...args);return r?{...r}:null},
    async all(){spend();return {results:db.prepare(sql).all(...args).map(r=>({...r}))}}});
  const DB={prepare:sql=>statement(sql),
    async batch(list){spend();db.exec('BEGIN');try{const out=list.map(s=>s.exec());db.exec('COMMIT');return out}catch(e){db.exec('ROLLBACK');throw e}}};
  w.env={DB,APP_ORIGIN:site,ALLOWED_EMAIL_DOMAIN:'example.org',SLACK_TEAM_ID:team,CLICKUP_WORKSPACE_ID:ws,SESSION_SECRET:'s'.repeat(36),MIGRATION_KEY:'m'.repeat(36),
    SLACK_CLIENT_ID:'s',SLACK_CLIENT_SECRET:'ss',CLICKUP_CLIENT_ID:'c',CLICKUP_CLIENT_SECRET:'cc',MIGRATION_ADMINS:'u1@example.org',ENABLE_GROUP_DMS:'true',...vars};

  const J=(o,status=200,h={})=>new Response(JSON.stringify(o),{status,headers:{'Content-Type':'application/json',...h}});
  const slackUser=id=>{const u=users[id];return {id,team_id:u.team||team,deleted:!!u.deleted,is_bot:!!u.bot,is_stranger:!!u.team,profile:{email:u.slackEmail??u.email,real_name:u.name||id}}};
  const clickUser=id=>Object.values(users).find(u=>u.cu===id);
  const st=id=>'slack-'+n+'-'+id,ct=id=>'cu-'+n+'-'+id;
  const plain=m=>m.format==='text/plain'?m.content:m.content.replace(/!?\[([^\]]*)\]\(#attachment#[^)]+\)/g,'$1').replace(/\\([!-/:-@[-`{-~])/g,'$1');
  const show=(m,format)=>({id:m.id,type:'message',user_id:m.user_id,parent_channel:m.channel,...(m.parent?{parent_message:m.parent}:{}),date:m.date,content:format==='text/plain'?plain(m):m.content,replies_count:Object.values(w.messages).filter(x=>x.parent===m.id).length});
  w.shown=()=>Object.values(w.messages).sort((a,b)=>a.n-b.n);
  // Pages like ClickUp's: newest first, 50 to a page unless asked, never more than 100.
  const listed=(rows,q)=>{const at=Number((q.get('cursor')||'c0').slice(1)),size=Math.min(100,Number(q.get('limit')||50)),next=at+size<rows.length?'c'+(at+size):'';return {data:rows.reverse().slice(at,at+size).map(x=>show(x,q.get('content_format'))),...(next?{next_cursor:next}:{})}};
  w.texts=channel=>w.shown().filter(m=>!channel||m.channel===channel).map(m=>m.content.split('\n').slice(1).join('\n'));

  globalThis.fetch=async(url,o={})=>{
    const u=new URL(url),p=u.pathname,q=u.searchParams,method=o.method||'GET',auth=(o.headers?.Authorization||'').replace('Bearer ','');
    const rec={method,host:u.hostname,path:p,auth,q:Object.fromEntries(q),body:typeof o.body==='string'&&o.body.startsWith('{')?JSON.parse(o.body):null};
    w.log.push(rec);clock.t+=w.latency;
    await null;
    const f=w.fault&&await w.fault(rec,o);
    if(f)return f;
    if(u.hostname==='slack.com'){
      const op=p.replace('/api/','');
      const pair=(c,i)=>({token_type:'user',access_token:st(c.id)+'~'+i+'.'+c.n,refresh_token:'refresh-'+i+'.'+c.n,expires_in:43200});
      if(op==='oauth.v2.access'){
        const form=new URLSearchParams(o.body);
        if(form.get('grant_type')==='refresh_token'){
          w.refreshes++;
          const [i,k]=form.get('refresh_token').slice(8).split('.').map(Number),c=w.chains[i];
          if(w.denyRefresh||!c||c.n!==k)return J({ok:false,error:'invalid_refresh_token'});
          c.n++;c.until=clock.t+43200;
          return J({ok:true,team:{id:team},...pair(c,i)});
        }
        const id=form.get('code'),i=w.rotate?w.chains.push({id,n:0,until:clock.t+43200})-1:-1;
        return J({ok:true,team:{id:team},authed_user:{id,access_token:st(id),scope:'files:read,users:read,mpim:read,mpim:history',...(i<0?{}:pair(w.chains[i],i))}});
      }
      const [plainToken,chain]=auth.split('~'),me=Object.keys(users).find(id=>st(id)===plainToken);
      if(chain){const [i,k]=chain.split('.').map(Number),c=w.chains[i];if(c.n!==k||c.until<=clock.t){w.stale++;return J({ok:false,error:'token_expired'})}}
      if(!me||users[me].revoked||users[me].deleted)return J({ok:false,error:'token_revoked'});
      const chan=w.slack[q.get('channel')],inside=c=>!c.members||c.members.includes(me);
      const shape=c=>({id:c.id,name:c.name,is_private:!!c.priv,is_member:inside(c),is_archived:!!c.archived,is_ext_shared:!!c.shared});
      if(op==='auth.test')return J({ok:true,url:'https://acme.slack.com/',team_id:team,user_id:me});
      if(op==='users.info')return J({ok:true,user:slackUser(q.get('user'))});
      if(op==='users.list')return J({ok:true,members:Object.keys(users).map(slackUser)});
      if(op==='conversations.list')return J({ok:true,channels:Object.values(w.slack).filter(c=>c.id[0]==='C'&&(!c.priv||q.get('types').includes('private')&&inside(c))).map(shape)});
      if(op==='users.conversations'){
        const types=q.get('types').split(',');
        return J({ok:true,channels:Object.values(w.slack).filter(c=>c.members?.includes(me)).filter(c=>types.includes(c.id[0]==='D'?'im':c.id[0]==='G'?'mpim':c.priv?'private_channel':'public_channel'))
          .map(c=>c.id[0]==='D'?{id:c.id,is_im:true,user:c.members.find(x=>x!==me)||me}:c.id[0]==='G'?{id:c.id,is_mpim:true}:shape(c))});
      }
      if(!chan||(chan.priv||chan.id[0]!=='C')&&!inside(chan))return J({ok:false,error:'channel_not_found'});
      if(op==='conversations.info')return J({ok:true,channel:chan.id[0]==='D'?{id:chan.id,is_im:true,user:chan.members.find(x=>x!==me)||me}:chan.id[0]==='G'?{id:chan.id,is_mpim:true}:shape(chan)});
      if(op==='conversations.members')return J({ok:true,members:chan.members||Object.keys(users)});
      if(op==='conversations.history'||op==='conversations.replies'){
        const all=w.history[chan.id]||[],parent=q.get('ts'),reply=op.endsWith('replies');
        const replies=t=>all.filter(m=>m.thread_ts===t&&m.ts!==t);
        let m=reply?all.filter(x=>x.ts===parent||x.thread_ts===parent):all.filter(x=>!x.thread_ts||x.thread_ts===x.ts||x.subtype==='thread_broadcast');
        if(reply&&!m.some(x=>x.ts===parent))return J({ok:false,error:'thread_not_found'});
        m=m.map(x=>{const r=replies(x.ts);return r.length?{...x,thread_ts:x.ts,reply_count:r.length,latest_reply:r.map(y=>y.ts).sort().at(-1)}:x});
        const inc=q.get('inclusive')==='true',L=q.get('latest'),O=q.get('oldest'),root=m.filter(x=>x.ts===parent);
        if(L)m=m.filter(x=>inc?x.ts<=L:x.ts<L);
        if(O)m=m.filter(x=>inc?x.ts>=O:x.ts>O);
        if(reply)m=[...root,...m.filter(x=>x.ts!==parent)];
        m.sort((a,b)=>reply?a.ts.localeCompare(b.ts):b.ts.localeCompare(a.ts));
        const at=Number((q.get('cursor')||'n0').slice(1)),size=Number(q.get('limit')||100),more=at+size<m.length;
        return J({ok:true,messages:m.slice(at,at+size),has_more:more,response_metadata:more?{next_cursor:'n'+(at+size)}:{}});
      }
      if(op==='files.info')return J({ok:true,file:pub(w.files[q.get('file')])});
      throw Error('sim: slack '+op);
    }
    if(u.hostname==='files.slack.com'){
      const fl=w.files[p.split('/')[2].split('-').at(-1)];
      if(!fl||fl.gone)return new Response('nope',{status:404});
      return new Response(fl.bytes,{status:200,headers:{'content-type':fl.mimetype,'content-length':String(fl.bytes.length)}});
    }
    if(p==='/api/v2/oauth/token')return J({access_token:ct(JSON.parse(o.body).code)});
    const cu=Object.values(users).find(x=>x.cu&&ct(x.cu)===auth);
    if(!cu||cu.cuRevoked)return J({err:'Token invalid',ECODE:'OAUTH_025'},401);
    if(w.limit){   // requests per minute and token, with ClickUp's headers
      const window=Math.floor(clock.t/60),key=auth+window;w.used[key]=(w.used[key]||0)+1;
      const h={'X-RateLimit-Limit':String(w.limit),'X-RateLimit-Remaining':String(Math.max(0,w.limit-w.used[key])),'X-RateLimit-Reset':String((window+1)*60)};
      if(w.used[key]>w.limit)return J({err:'Rate limit reached'},429,h);
      rec.quota=h;
    }
    const R=(x,status=200)=>J(x,status,rec.quota||{});
    if(p==='/api/v2/user')return R({user:{id:Number(cu.cu),email:cu.email}});
    if(p==='/api/v2/team')return R({teams:cu.outOfWorkspace?[]:[{id:ws,name:'Example',members:Object.values(users).filter(x=>x.cu&&!x.noClickUp).map(x=>({user:{id:Number(x.cu),email:x.email,username:x.name}}))}]});
    const base='/api/v3/workspaces/'+ws+'/chat',visible=c=>c.visibility==='PUBLIC'&&c.type==='CHANNEL'||c.members.includes(cu.cu);
    let m;
    const make=(c)=>{const id='ch'+w.seq++;return w.channels[id]={id,...c}};
    if(p===base+'/channels'&&method==='GET')return R({data:Object.values(w.channels).filter(c=>c.type==='CHANNEL'&&visible(c)).map(({members,...c})=>c)});
    if(p===base+'/channels'&&method==='POST'){
      if(Object.values(w.channels).some(c=>c.name===rec.body.name))return R({status:400,message:'Channel name already exists'},400);
      const {members,...c}=make({type:'CHANNEL',name:rec.body.name,visibility:rec.body.visibility,members:[...new Set([cu.cu,...(rec.body.user_ids||[])])]});
      return R({data:c},201);
    }
    if(p===base+'/channels/direct_message'){
      const members=[...new Set([cu.cu,...rec.body.user_ids])].sort();
      const c=Object.values(w.channels).find(x=>x.type!=='CHANNEL'&&JSON.stringify(x.members)===JSON.stringify(members))||make({type:members.length>2?'GROUP_DM':'DM',visibility:'PRIVATE',members});
      return R({data:{id:c.id,type:c.type,visibility:c.visibility}});
    }
    if((m=p.match(/\/chat\/channels\/([^/]+)\/members$/))){const c=w.channels[m[1]];return c&&visible(c)?R({data:c.members.map(id=>({id,email:clickUser(id)?.email,username:clickUser(id)?.name}))}):R({err:'no'},404)}
    const add=async(channel,parent)=>{
      const c=w.channels[channel];
      if(!c||!visible(c))return R({err:'Channel not found'},404);
      if(rec.body.content.length>40000)return R({err:'Content too long'},400);
      const id='msg'+w.seq++,row=w.messages[id]={id,channel,parent,user_id:cu.cu,content:rec.body.content,format:rec.body.content_format,broadcast:!!rec.body.send_reply_to_channel,date:Math.round(clock.t*1000),n:w.seq};
      return await w.afterPost?.(row)||R({data:show(row,rec.body.content_format)},201);
    };
    if((m=p.match(/\/chat\/channels\/([^/]+)\/messages$/))){
      if(method==='POST')return add(m[1]);
      const c=w.channels[m[1]];
      if(!c||!visible(c))return R({err:'Channel not found'},404);
      return R(listed(w.shown().filter(x=>x.channel===m[1]&&!x.parent),q));
    }
    if((m=p.match(/\/chat\/messages\/([^/]+)\/replies$/))){
      const parent=w.messages[m[1]];
      if(!parent)return R({err:'Message not found'},404);
      if(parent.parent)return R({err:'Replies cannot have replies'},400);
      if(method==='POST')return add(parent.channel,parent.id);
      return R(listed(w.shown().filter(x=>x.parent===parent.id),q));
    }
    if((m=p.match(/\/chat\/channels\/([^/]+)$/))){const c=w.channels[m[1]];if(!c||!visible(c))return R({err:'no'},404);const {members,...x}=c;return R({data:x})}
    if((m=p.match(/\/chat\/messages\/([^/]+)$/)))return w.messages[m[1]]?R({data:show(w.messages[m[1]],q.get('content_format'))}):R({err:'no'},404);
    if((m=p.match(/\/chat_channels\/([^/]+)\/attachments$/))){
      const blob=o.body.get('attachment'),id='att'+w.seq++;
      w.uploads[id]={id,name:blob.name,type:blob.type,bytes:new Uint8Array(await blob.arrayBuffer()),by:cu.cu};
      return R({data:{id,title:blob.name}});
    }
    throw Error('sim: clickup '+method+' '+p);
  };
  w.client=id=>client(w,id);
  // Minutes of unattended work, exactly as Cloudflare would trigger it.
  w.cron=async(minutes=5)=>{
    for(let i=0;i<minutes;i++){
      const next=clock.t+60;
      await invocation.run({db:0},()=>worker.scheduled({cron:'* * * * *'},w.env));
      clock.t=Math.max(clock.t,next);
    }
  };
  w.move=label=>{const m=w.get('SELECT * FROM mc_moves WHERE label=?',label);return m&&{...m,stats:JSON.parse(m.stats)}};
  return w;
}
const pub=f=>{const {bytes,gone,...x}=f;return x};
export function file(w,id,name,mimetype,bytes,extra={}){
  w.files[id]={id,name,mimetype,size:bytes.length,bytes,url_private_download:'https://files.slack.com/files-pri/TABC-'+id+'/download/'+encodeURIComponent(name),...extra};
  return pub(w.files[id]);
}
export const png=Uint8Array.from([137,80,78,71,13,10,26,10,0,0,0,0,1,2]);
export const approval={approved:true,consentVersion:'7d-v2'};
// Turns permissions into ones given under the 2.x terms, the way an upgraded database holds them: they end at their approval.
let vault;
export async function age(w,actor){
  vault??=await load('openGrant,lockValue,context');
  for(const j of w.all('SELECT * FROM mc_jobs WHERE secret IS NOT NULL').filter(j=>!actor||j.actor===actor)){
    const {allowArchive,...x}=await vault.openGrant(w.env,j),old={...j,cutoff:Math.floor(clock.t)+'.000000'};
    w.db.prepare('UPDATE mc_jobs SET cutoff=?,secret=?,terms=1 WHERE id=?').run(old.cutoff,await vault.lockValue(w.env.MIGRATION_KEY,vault.context(w.env,old),x),j.id);
  }
}

function client(w,id){
  const c={cookie:'',async request(path,body,headers={}){
    const r=await invocation.run({db:0},()=>worker.fetch(new Request(site+path,{method:body?'POST':'GET',headers:{Cookie:c.cookie,Origin:site,'Content-Type':'application/json',...headers},body:body?JSON.stringify(body):undefined}),w.env,{waitUntil(){}}));
    const k=r.headers.get('set-cookie');if(k){c.set=k;c.cookie=k.split(';')[0]}
    return r;
  },async api(action,extra={}){
    const r=await c.request('/api',{action,...extra});return {http:r.status,...await r.json()};
  },async login(dm=false){
    for(const [provider,codeFor] of [['slack',id],['clickup',w.users[id].cu]]){
      const {url,error}=await c.api(provider,{dmConsent:dm,inventory:false,consentVersion:'7d-v2'});
      if(!url)throw Error(error);
      const state=new URL(url).searchParams.get('state');
      const r=await c.request('/callback/'+provider+'?code='+codeFor+'&state='+state);
      if(r.status!==303)throw Error('login failed');
    }
    const s=await c.api('status');if(!s.ready)throw Error('not ready: '+s.message);return c;
  },async allow(...labels){
    const {sources,error}=await c.api('channels');if(!sources)throw Error(error);
    for(const label of labels){
      const source=sources.find(s=>s.entry.label===label);if(!source)throw Error('no channel '+label+' for '+id);
      const r=await c.api('grant',{...approval,allowCreate:true,source});if(r.error)throw Error(r.error);
    }
    return c;
  },op(label,op,extra={}){return c.api('move',{id:w.move(label).id,op,confirmed:true,...extra})},
  async dms(){
    const out=[];let batch;
    for(;;){const r=await c.api('listDMs',{batch});if(r.error)throw Error(r.error);out.push(...r.sources);batch=r.batches[0];if(!batch)return out}
  }};
  return c;
}
