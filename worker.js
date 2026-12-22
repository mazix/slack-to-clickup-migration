// Slack → ClickUp Migration Center • Cloudflare Worker (ES module)
// 2.8.0 · Configurable branding, responsive interface and seven-day consents.
const enc = new TextEncoder();
class Stop extends Error {}
function check(ok, why) { if (!ok) throw new Stop(why); }
async function hash(s) {
  const buf = await crypto.subtle.digest('SHA-256', enc.encode(s));
  return [...new Uint8Array(buf)].map(x => x.toString(16).padStart(2,'0')).join('');
}
// Never follow a redirect with OAuth credentials. Avoid redirect:"error" on older Workers.
// Only locally defined messages should reach the browser, never upstream secrets or request URLs.
async function requestJSON(url,options,label,timeoutMs=18000) {
  let res;
  try {
    const signal=typeof AbortSignal!=='undefined' && typeof AbortSignal.timeout==='function'
      ? AbortSignal.timeout(timeoutMs) : undefined;
    res=await fetch(url,{...options,redirect:'manual',...(signal?{signal}:{})});
  } catch(e) {
    const timeout=e?.name==='TimeoutError'||e?.name==='AbortError';
    throw new Stop(label+(timeout?' • Zaman aşımı. Yeniden dene.':' • API bağlantısı kurulamadı. [NET]'));
  }
  if(res.status>=300 && res.status<400)
    throw new Stop(label+' • Beklenmeyen yönlendirme engellendi. HTTP '+res.status);
  if(res.status===429){
    const err=new Stop(label+' • Kota doldu. Bir süre bekleyip tekrar dene.');
    err.wait=Math.max(2, Number(res.headers.get('Retry-After')) || 62);
    throw err;
  }
  if(res.status===413&&label==='ClickUp dosya yükleme')throw new Stop('ClickUp dosyayı boyutu nedeniyle reddetti (HTTP 413). Çalışma alanının yükleme sınırını kontrol et.');
  if([400,401,403,404,413,422].includes(res.status)){const e=new Stop(label+' • HTTP '+res.status+'. İzinleri ve dosya sınırlarını kontrol et.');e.rejected=true;throw e}
  check(res.ok,label+' • HTTP '+res.status+'. Uygulama ayarlarını ve izinleri kontrol et.');
  let j;
  try{j=await res.json()}catch{throw new Stop(label+' • API yanıtı JSON olarak okunamadı. [JSON]')}
  check(j && typeof j==='object',label+' • Boş veya geçersiz yanıt.');
  return j;
}
async function call(url, authorization, label, body) {
  const j=await requestJSON(url,{
    method: body ? 'POST' : 'GET',
    headers:{Authorization:authorization,Accept:'application/json',
      ...(body?{'Content-Type':'application/json'}:{})},
    ...(body?{body:JSON.stringify(body)}:{})
  },label);
  if (j.ok === false) {
    const e = ['invalid_auth','not_authed','token_revoked','token_expired','missing_scope',
      'channel_not_found','not_in_channel','account_inactive','ratelimited'].includes(j.error) ? j.error : 'erişim sağlanamadı';
    const error=new Stop(label+' • '+e);error.code=e;throw error;
  }
  return j;
}
function array(j, key) {
  const rows = [j?.data, j?.[key], j?.data?.[key], j].find(Array.isArray);
  check(rows, 'ClickUp • '+key+' yanıtı doğrulanamadı.');
  return rows;
}
const fmt = new Intl.DateTimeFormat('tr-TR',{timeZone:'Europe/Istanbul',day:'2-digit',month:'2-digit',
  year:'numeric', hour:'2-digit', minute:'2-digit', second:'2-digit',hourCycle:'h23'});
const maxBytes=20*1024*1024;
// MIME only decides whether ClickUp should render the attachment inline.
const inlineTypes=new Set(['image/png','image/jpeg','image/gif','image/webp']);
const fileLimit=10;
const canRead='Slack’te User Token Scopes bölümüne files:read ekle. Çıkış yapıp Slack’i yeniden bağla.';
function localFile(f){
  return f && /^F[A-Z0-9]+$/.test(f.id) && !f.is_external && f.mode!=='external' &&
    f.filetype!=='remote' && !f.external_url && !f.is_tombstoned && f.mode!=='tombstone';
}
function fileMime(f){
  const m=String(f.mimetype||'').split(';')[0].trim().toLowerCase();
  if(m==='image/jpg'||m==='image/pjpeg')return 'image/jpeg';
  return /^[a-z0-9][a-z0-9.+_-]{0,100}\/[a-z0-9][a-z0-9.+_-]{0,160}$/.test(m)?m:'application/octet-stream';
}
function fileName(f){
  const raw=String(f.name||f.title||f.id);
  const label=raw.replace(/[\x00-\x1f\x7f"\\/\u202a-\u202e\u2066-\u2069]/g,'_').trim();
  return label&&label!=='.'&&label!=='..'?label:'dosya-'+f.id;
}
function attachments(m){
  const all=Array.isArray(m.files)?m.files:[];
  const files=[],reasons=[];
  for(const f of all){
    if(!localFile(f)){reasons.push('Harici, silinmiş veya erişilemeyen ek.');continue}
    const size=Number(f.size),name=fileName(f);
    if(f.size==null||f.size===''||!Number.isSafeInteger(size)||size<0){
      reasons.push(name+' için boyut alınamadı. '+canRead);continue;
    }
    if(size>maxBytes){
      reasons.push(name+' ('+(size/1048576).toFixed(2).replace('.',',')+' MiB) 20 MiB sınırını aşıyor.');continue;
    }
    const mime=fileMime(f);
    files.push({id:f.id,name,size,mime,updated:f.updated||f.timestamp||0,
      inline:inlineTypes.has(mime)&&size>0,legacy:inlineTypes.has(f.mimetype)&&size>0});
  }
  return {files,missing:all.length-files.length,reason:[...new Set(reasons)].join(' ')};
}
function fileURL(f){
  check(localFile(f),'Harici dosyalar desteklenmiyor.');
  for(const addr of [f.url_private_download,f.url_private]){
    if(!addr)continue;
    try{
      const u=new URL(addr);
      if(u.origin==='https://files.slack.com' && !u.username && !u.password &&
         u.pathname.startsWith('/files-pri/') && u.pathname.split('/')[2].endsWith('-'+f.id))return u.href;
    }catch{}
  }
  throw new Stop('Güvenilir Slack dosya adresi bulunamadı. '+canRead);
}
function matchesMime(a,mime){
  const head=(...n)=>n.every((v,i)=>a[i]===v);
  const ascii=(pos,n)=>String.fromCharCode(...a.slice(pos,pos+n));
  if(mime==='image/png')return head(137,80,78,71,13,10,26,10);
  if(mime==='image/jpeg')return head(255,216,255);
  if(mime==='image/gif')return ['GIF87a','GIF89a'].includes(ascii(0,6));
  return mime==='image/webp'&&ascii(0,4)==='RIFF'&&ascii(8,4)==='WEBP';
}
// Cloudflare streams large downloads directly into a fixed-size multipart body.
async function streamFile(body,pic,target,headers) {
  const boundary='----migration'+rand();
  const start=enc.encode('--'+boundary+'\r\nContent-Disposition: form-data; name="attachment"; filename="'+pic.name+'"\r\nContent-Type: '+pic.mime+'\r\n\r\n');
  const end=enc.encode('\r\n--'+boundary+'--\r\n');
  const data=new FixedLengthStream(start.byteLength+pic.size+end.byteLength);
  const reader=body.getReader(), prefix=[], signature=new Uint8Array(12);
  let used=0;
  try{
    while(used<12){
      const {value,done}=await reader.read();
      check(!done,'Dosya eksik indi. Tekrar önizle.');
      check(used+value.byteLength<=pic.size,'Dosya boyutu önizleme ile eşleşmedi.');
      signature.set(value.subarray(0,12-used),used);
      prefix.push(value);
      used+=value.byteLength;
    }
    check(!pic.inline||matchesMime(signature,pic.mime),'Görselin dosya biçimi doğrulanamadı.');
  }catch(e){
    await reader.cancel().catch(()=>{});
    throw e;
  }finally{reader.releaseLock()}
  const ac=new AbortController();
  const pump=async()=>{
    try{
      const first=data.writable.getWriter();
      try{
        await first.write(start);
        for(const chunk of prefix)await first.write(chunk);
      }finally{first.releaseLock()}
      await body.pipeTo(data.writable,{preventClose:true,signal:ac.signal});
      const last=data.writable.getWriter();
      try{await last.write(end);await last.close()}finally{last.releaseLock()}
    }catch{
      await data.writable.abort().catch(()=>{});
      throw new Stop('Dosya akışı tamamlanmadı. Dosya boyutu ve bağlantıyı kontrol et.');
    }
  };
  const options={method:'POST',headers:{...headers,'Content-Type':'multipart/form-data; boundary='+boundary},body:data.readable};
  try{
    const [response]=await Promise.all([requestJSON(target,options,'ClickUp dosya yükleme',90000),pump()]);
    return response;
  }catch(e){
    ac.abort();
    if(!body.locked)await body.cancel().catch(()=>{});
    if(!data.readable.locked)await data.readable.cancel().catch(()=>{});
    throw e;
  }
}

async function fileBody(s,m,pic){
  let f=m.files.find(x=>x.id===pic.id);
  if(!f?.url_private_download&&!f?.url_private){
    f=(await stCall(s.st,'files.info',{file:pic.id})).file;
    check(f?.id===pic.id&&localFile(f)&&Number(f.size)===pic.size&&(!pic.inline||fileMime(f)===pic.mime),'Slack dosyası değişti. Tekrar önizle.');
  }
  const url=fileURL(f);
  let res;
  try{
    res=await fetch(url,{headers:{Authorization:'Bearer '+s.st},redirect:'manual',
      ...(typeof AbortSignal!=='undefined'&&AbortSignal.timeout?{signal:AbortSignal.timeout(90000)}:{})});
  }catch{throw new Stop('Slack dosyası indirilemedi. Bağlantıyı kontrol et.')}
  if(res.status===429){const e=new Stop('Slack dosya kotası doldu.');e.wait=Number(res.headers.get('Retry-After'))||60;throw e}
  check(res.status===200&&res.body,'Slack dosyası indirilemedi. HTTP '+res.status+'. '+canRead);
  const type=(res.headers.get('content-type')||'').split(';')[0].trim().toLowerCase();
  const htmlResponse=type==='text/html'||type==='application/xhtml+xml';
  check(!htmlResponse||type===pic.mime||/\.x?html?$/i.test(pic.name),'Slack dosya yerine giriş sayfası döndürdü. '+canRead);
  check(Number(res.headers.get('content-length')||0)<=maxBytes,'Dosya 20 MiB sınırını aşıyor.');
  const sizeHeader=res.headers.get('content-length');
  check(!sizeHeader||res.headers.get('content-encoding')||Number(sizeHeader)===pic.size,'Dosya boyutu önizleme ile eşleşmedi.');
  return res.body;
}
async function toBlob(body,pic){
  const reader=body.getReader();
  const chunks=[];
  let used=0;
  while(true){
    const {done,value}=await reader.read();
    if(done)break;
    used+=value.byteLength;
    if(used>pic.size||used>maxBytes){await reader.cancel();throw new Stop('Dosya boyutu önizleme ile eşleşmedi.')}
    chunks.push(value);
  }
  check(used===pic.size,'Dosya eksik indi. Yeni önizleme ile tekrar dene.');
  const blob=new Blob(chunks,{type:pic.mime});
  check(!pic.inline||matchesMime(new Uint8Array(await blob.slice(0,12).arrayBuffer()),pic.mime),'Görselin dosya biçimi doğrulanamadı.');
  return blob;
}
const attachmentID=x=>typeof x==='string'&&/^[A-Za-z0-9_.-]{1,200}$/.test(x);
async function uploadFile(s,m,pic,dm,db,key){
  const k=await hash(JSON.stringify(['upload',key,dm.id,pic]));
  const old=await db.prepare('SELECT state FROM sent WHERE k=?').bind(k).first();
  if(old?.state.startsWith('file:')&&attachmentID(old.state.slice(5)))return old.state.slice(5);
  const target='https://api.clickup.com/api/v3/workspaces/'+s.workspace+'/chat_channels/'+dm.id+'/attachments';
  const headers={Authorization:'Bearer '+s.ct,Accept:'application/json'};
  if(s.guard)await s.guard();
  const body=await fileBody(s,m,pic);
  let res;
  if(pic.size>8*1024*1024&&typeof FixedLengthStream==='function'){
    if(s.guard&&s.strictAuthor)await s.guard();
    res=await streamFile(body,pic,target,headers);
  }else{
    const form=new FormData();
    form.append('attachment',await toBlob(body,pic),pic.name);
    if(s.guard&&s.strictAuthor)await s.guard();
    res=await requestJSON(target,{method:'POST',headers,body:form},'ClickUp dosya yükleme',90000);
  }
  const root=res.data??res;
  const obj=root.attachment??root.attachments?.[0]??root[0]??root;
  const id=obj?.id??obj?.attachment_id;
  check(attachmentID(id),'ClickUp ek kimliği doğrulanamadı. Mesaj gönderilmedi.');
  await db.prepare('INSERT OR REPLACE INTO sent(k,state) VALUES(?,?)').bind(k,'file:'+id).run();
  return id;
}
function caption(text){
  // Keep source text literal in ClickUp Markdown. Do not allow user-provided attachment directives.
  return text.replace(/[\\`*_{}\[\]()<>#+!|~\-]/g,'\\$&').replace(/^(\s*\d+)\./gm,'$1\\.');
}
function mediaPlan(row,state){
  if(row.skip)return {skip:row.skip};
  if(state==='done:manualfiles')return {complete:true,skip:'ClickUp’ta gördüğünü onayladın.'};
  if(state==='done:files'||(state==='done'&&!row.files.length))return {complete:true,skip:'Önceden aktarılmış'};
  if(state==='sending'||state==='sending:image')return {skip:'Gönderim sonucu belirsiz. Tekrar gönderilmedi. ClickUp’ı kontrol et.'};
  // v1.3.x receipts covered only the original four image MIME types, not documents in mixed messages.
  if(state==='done:manual'||state==='done:image'||state?.startsWith('verifyimg:')){
    const priorFiles=row.files.filter(f=>f.legacy);
    const rest=row.files.filter(f=>!f.legacy);
    if(state.startsWith('verifyimg:')){
      row.files=priorFiles;
      return {verify:true,deferred:rest.length};
    }
    row.files=rest;
    if(!rest.length)return {complete:true,skip:state==='done:manual'?'ClickUp’ta gördüğünü onayladın.':'Önceden aktarılmış'};
    return {only:true};
  }
  if(state==='pending'||state?.startsWith('verify:')||state?.startsWith('verifyfiles:'))return {verify:true};
  if(state==='done')return {only:true};
  check(!state,'Aktarım kaydı tanınamadı. Otomatik gönderim durduruldu.');
  return {};
}
async function revision(s,owner,row,only){
  return hash(JSON.stringify([s.session,owner,s.recipients,row,!!only]));
}
function targetType(s,dm){
  if(s.source.channel)return isChannel(dm)&&dm.id===s.target&&dm.visibility===(s.source.private?'PRIVATE':'PUBLIC');
  const types=s.source.self?['DM','SELF_DM']:s.source.group?['GROUP_DM']:['DM'];
  return types.includes(dm.type)&&(!dm.visibility||dm.visibility==='PRIVATE');
}
async function verifyTarget(click,path,s){
  if(s.source.channel)return channelMembers(s,click);
  const j=await click(path+'/members?limit=50','katılımcı kontrolü');
  const actual=array(j,'members').map(m=>String(m?.user_id??m?.user?.id??m?.id??m)).sort();
  check(!j.next_cursor&&!j.has_more&&!j.pagination?.next_cursor&&!j.data?.next_cursor&&
    !j.data?.has_more&&!j.data?.pagination?.next_cursor&&JSON.stringify(actual)===JSON.stringify(s.ids),
    'ClickUp katılımcıları Slack ile eşleşmedi. Mesaj gönderilmedi.');
}
// Resolve recipients before preview. Never create a ClickUp conversation here.
async function resolveTarget(s){
  if(s.source.self){s.ids=[s.click];s.recipients=[s.email];return}
  const src=s.source;
  let uids=Object.keys(src.people).sort();
  if(src.group){
    const roster=await groupMembers(s,s.dm);
    check(roster&&JSON.stringify(uids)===JSON.stringify(roster),'Grup üyeleri değişti veya doğrulanamadı. Listeyi yenile.');
  }
  check(uids.includes(s.uid)&&uids.length>=2&&uids.length<=15&&(!src.group?uids.length===2:uids.length>=3),
    'Sohbet katılımcıları doğrulanamadı.');
  const teams=await cuCall(s.ct,'v2/team','çalışma alanı üyeleri');
  const members=teams.teams?.find(t=>String(t.id)===s.workspace)?.members;
  check(Array.isArray(members),'ClickUp üye listesi alınamadı. Alıcı doğrulanamadı.');
  const ids=[],recipients=[],accounts={};
  for(const uid of uids){
    const u=(await stCall(s.st,'users.info',{user:uid})).user;
    const email=mail(u?.profile?.email);
    check(u?.id===uid&&!u.deleted&&!u.is_bot&&!u.is_app_user&&!u.is_stranger&&colleague(email,s)&&
      (!u.team_id||u.team_id===s.team),'Şirkete ait aktif bir Slack hesabı doğrulanamadı. '+uid);
    const hits=members.filter(m=>mail(m.user?.email)===email);
    check(hits.length===1&&/^\d+$/.test(String(hits[0].user.id)),'ClickUp’ta tek bir hesapla eşleşmeyen adres · '+email);
    const id=String(hits[0].user.id);
    check(uid!==s.uid||(s.click===id&&email===s.email),'Oturum hesabı değişti. Yeniden bağlan.');
    ids.push(id);recipients.push(email);accounts[uid]={id,email};
    const label=cleanName(u.profile?.real_name||u.real_name||u.profile?.display_name||u.name)||uid;
    src.people[uid]=label;
  }
  check(new Set(ids).size===uids.length,'İki farklı üye aynı ClickUp hesabıyla eşleşti.');
  const labels=uids.map(uid=>src.people[uid]);
  for(const uid of uids)if(labels.filter(v=>v===src.people[uid]).length>1)src.people[uid]+=' · '+uid;
  s.ids=ids.sort();s.recipients=recipients.sort();s.accounts=accounts;
}
// Self preserves all v1.4 D1 keys. Shared messages have a single key per source and target roster.
function ownerOf(s){
  if(s.source.channel)return {center:2,team:s.team,dm:s.dm,workspace:s.workspace};
  if(s.source.self)return {slack:s.uid,dm:s.dm,click:s.click,workspace:s.workspace,team:s.team};
  return {shared:1,team:s.team,dm:s.source.group?s.dm:Object.keys(s.source.people).sort(),workspace:s.workspace,participants:s.ids};
}
// Match only attachment references returned for this message. Never open signed links.
function imageRefs(msg,ids){
  const found=new Set();
  function exact(value){
    if(typeof value==='string'&&ids.includes(value))found.add(value);
  }
  function link(raw){
    if(typeof raw!=='string'||!raw||raw.length>16000)return;
    if(raw.startsWith('#attachment#')){exact(raw.slice(12));return}
    let url;
    try{url=new URL(raw.replaceAll('&amp;','&'))}catch{return}
    if(url.protocol!=='https:'||!(url.hostname==='clickup.com'||url.hostname.endsWith('.clickup.com')))return;
    for(const part of url.pathname.split('/')){
      let value;
      try{value=decodeURIComponent(part)}catch{continue}
      exact(value);
      exact(value.replace(/\.[a-z0-9_+-]{1,32}$/i,''));
    }
    for(const k of ['id','attachment','attachmentId','attachment_id','file_id','fileId'])exact(url.searchParams.get(k));
  }
  function attachment(a){
    if(Array.isArray(a)){a.forEach(attachment);return}
    if(typeof a==='string'){exact(a);link(a);return}
    if(!a||typeof a!=='object')return;
    for(const k of ['id','attachment_id','attachmentId','file_id','fileId'])exact(a[k]);
    for(const k of ['url','url_w_query','download_url','src','link','thumbnail_url'])link(a[k]);
    if(a.attachment)attachment(a.attachment);
    if(a.file)attachment(a.file);
  }
  for(const collection of [msg.attachments,msg.attachment_ids,msg.inline_attachments,msg.files,msg.images]){
    if(Array.isArray(collection))collection.forEach(attachment);
    else if(collection&&typeof collection==='object'){
      attachment(collection);
      for(const [key,value] of Object.entries(collection)){exact(key);attachment(value)}
    }
  }
  if(typeof msg.content==='string'){
    for(const match of msg.content.matchAll(/(?:^|[^\\])!?\[[^\]\n]*\]\(<?([^\s)>]+)>?/gm))link(match[1]);
  }
  return ids.every(id=>found.has(id));
}
const imgState=state=>typeof state==='string'&&/^verify(?:img|files):[a-zA-Z0-9_-]+(?::[a-zA-Z0-9_.-]{1,200}){1,10}$/.test(state);
const reviewKey=(s,k,state)=>hash(JSON.stringify(['receipt',s.session,k,state]));
async function reviewImage(s,db,input){
  check(/^\d{10}\.\d{6}$/.test(input.ts),'Geçersiz kayıt.');
  const key=await hash(JSON.stringify([ownerOf(s),input.ts]));
  const saved=await db.prepare('SELECT state FROM sent WHERE k=?').bind(key).first();
  check(imgState(saved?.state)&&input.review===await reviewKey(s,key,saved.state),'Bekleyen kayıt değişti. Yeniden önizle.');
  const [_,id,...ids]=saved.state.split(':');
  const manual=input.action==='confirmImage';
  if(manual)check(input.confirmed===true,'Önce eki ClickUp’ta kontrol et.');
  if(manual&&s.source.self){
    await finishImage(db,key,saved.state,true);
    return {status:'ClickUp’ta gördüğünü onayladın.'};
  }
  const root='v3/workspaces/'+s.workspace+'/chat/';
  const click=(path,label)=>cuCall(s.ct,path,label);
  let expected=s.ids;
  if(!s.source.self){
    check(!input.parent||stamp(input.parent),'Geçersiz yanıt.');
    const h=input.parent?await stCall(s.st,'conversations.replies',{channel:s.dm,ts:input.parent,oldest:input.ts,latest:input.ts,inclusive:'true',limit:3}):
      await stCall(s.st,'conversations.history',{channel:s.dm,latest:input.ts,inclusive:'true',limit:1});
    const original=h.messages?.find(m=>m.ts===input.ts&&(!input.parent||m.thread_ts===input.parent));
    const acct=original&&s.accounts?.[original.user];
    check(acct,'Kaynak mesajın gerçek yazarı doğrulanamadı.');
    expected=[acct.id];
  }
  const msg=await readImageMessage(click,root,id,expected,!s.source.self);
  const channel=msg.channel_id??msg.channel?.id;
  if(!channel||!/^[a-zA-Z0-9_-]+$/.test(channel))
    return pendingImage(s,key,saved.state);
  const path=root+'channels/'+channel;
  const info=await click(path,'sohbet doğrulama');
  const dm=info.data??info;
  check(dm.id===channel&&targetType(s,dm),'Hedef sohbet doğrulanamadı.');
  await verifyTarget(click,path,s);
  if(manual){await finishImage(db,key,saved.state,true);return {status:'ClickUp’ta gördüğünü onayladın.'}}
  const identity=s.source.self?s:{...s,click:expected[0],strictAuthor:true};
  return verifyImages(identity,db,click,root,channel,key,id,ids,true,msg,saved.state);
}
const messageAuthor=msg=>msg.user_id??msg.creator_id??msg.user?.id??msg.creator?.id??msg.author?.id??msg.author_id;
async function readImageMessage(click,root,id,user,strict=false){
  const reply=await click(root+'messages/'+id+'?content_format=text%2Fmd','ek doğrulama');
  const msg=reply.data??reply;
  const author=messageAuthor(msg);
  check(String(msg.id)===String(id)&&(!strict&&author==null||user.includes(String(author))),'ClickUp mesajı bu hesapla eşleşmiyor.');
  return msg;
}
async function finishImage(db,key,state,manual=false){
  const target=state.startsWith('verifyimg:')?(manual?'done:manual':'done:image'):(manual?'done:manualfiles':'done:files');
  const result=await db.prepare('UPDATE sent SET state=? WHERE k=? AND state=?').bind(target,key,state).run();
  if(result.meta.changes!==1){
    const latest=await db.prepare('SELECT state FROM sent WHERE k=?').bind(key).first();
    check(['done:image','done:manual','done:files','done:manualfiles'].includes(latest?.state),'Kayıt değişti. Önizlemeyi yenile.');
  }
}
async function pendingImage(s,key,state){
  return {pending:true,review:await reviewKey(s,key,state),status:'Mesaj oluşturuldu. Ekleri ClickUp’ta kontrol et. Yeniden gönderilmeyecek.'};
}
async function verifyImages(s,db,click,root,channel,key,id,ids,resume,first,receipt){
  const state=receipt||['verifyfiles',id,...ids].join(':');
  for(let n=0;n<2;n++){
    if(n)await new Promise(r=>setTimeout(r,750));
    const msg=(!n&&first)||await readImageMessage(click,root,id,(s.source.channel||s.strictAuthor)?[s.click]:s.ids,!!(s.source.channel||s.strictAuthor));
    const target=msg.channel_id??msg.channel?.id;
    check(!target||target===channel,'Ekin hedefi doğrulanamadı. ClickUp’ı kontrol et.');
    if(imageRefs(msg,ids)){
      await finishImage(db,key,state);
      return {status:resume?'Önceden gönderilen ek doğrulandı':ids.length+' ek gönderildi ve doğrulandı'};
    }
  }
  return pendingImage(s,key,state);
}

async function attachmentMessage(s,db,dm,m,row,path,root,click,key,prior,only){
  let id,ids=[];
  const resume=imgState(prior);
  if(resume){
    const parts=prior.split(':');
    id=parts[1];ids=parts.slice(2);
    check(/^[a-zA-Z0-9_-]+$/.test(id)&&ids.length&&ids.every(attachmentID),'Dosya gönderim kaydı okunamadı.');
  }else{
    check(s.canFiles,canRead);
    const text=only?'':caption(row.text);
    check(text.length+row.files.length*250<40000,'Bu dosya açıklaması ClickUp için çok uzun.');
    const lock=only?
      await db.prepare("UPDATE sent SET state='sending:image' WHERE k=? AND state=?").bind(key,prior).run():
      await db.prepare("INSERT OR IGNORE INTO sent(k,state) VALUES(?, 'sending:image')").bind(key).run();
    if(lock.meta.changes!==1)return {status:'Ek için başka bir işlem var. Yeniden önizle.',locked:true};
    let attempted=false;
    try{
      for(const pic of row.files)ids.push(await uploadFile(s,m,pic,dm,db,key));
      const content=[text,...ids.map((a,i)=>(row.files[i].inline?'![Görsel ':'[Dosya ')+(i+1)+'](#attachment#'+a+')')].filter(Boolean).join('\n\n');
      if(s.guard)await s.guard();
      attempted=true;
      const p=await click(path+'/messages','dosya gönderimi',{type:'message',content_format:'text/md',content});
      id=(p.data??p).id;
      check(id&&/^[A-Za-z0-9_-]+$/.test(id),'ClickUp gönderim sonucu belirsiz. DM’i kontrol et.');
    }catch(e){
      if(!attempted||e.wait||e.rejected){
        if(only)await db.prepare("UPDATE sent SET state=? WHERE k=? AND state='sending:image'").bind(prior,key).run();
        else await db.prepare("DELETE FROM sent WHERE k=? AND state='sending:image'").bind(key).run();
      }
      throw e;
    }
    const saved=await db.prepare("UPDATE sent SET state=? WHERE k=? AND state='sending:image'").bind(['verifyfiles',id,...ids].join(':'),key).run();
    check(saved.meta.changes===1,'ClickUp mesaj kimliği kaydedilemedi. DM’i kontrol et.');
  }
  return verifyImages(s,db,click,root,dm.id,key,id,ids,resume,undefined,resume?prior:null);
}

function item(m,owner,source) {
  const {files,missing,reason}=attachments(m);
  const ts = m.ts;
  check(/^\d{10}\.\d{6}$/.test(ts), 'Slack tarihi doğrulanamadı.');
  const date = fmt.format(new Date(Number(ts)*1000));
  let text = (m.text || '').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&').trim();
  let skip = '';
  if(!/^[UW][A-Z0-9]+$/.test(m.user)||!Object.hasOwn(source.people,m.user)||m.bot_id||(m.subtype&&!['file_share','me_message','thread_broadcast'].includes(m.subtype))) skip='Otomatik veya desteklenmeyen mesaj';
  else if(files.length>fileLimit) skip='Tek mesajda en fazla 10 ek destekleniyor.';
  else if(!text&&!files.length) skip=reason||'Metin yok';
  else if(text.length > 39800) skip='Uzunluk sınırını aşıyor';
  else if(/(?:^|[^0-9])(?:[0-9][ -]?){12,18}[0-9](?![0-9])/.test(text)) skip='Olası kart numarası';
  else if(/(?:SG\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{16,}|xox[baprs]-|pk_\d+_|-----BEGIN .*PRIVATE KEY-----)/i.test(text)) skip='Olası erişim anahtarı';
  const author=source.people[m.user]||m.user;
  const parent=stamp(m.thread_ts)&&m.thread_ts!==ts?m.thread_ts:'';
  const thread=parent?' · Yanıt → '+fmt.format(new Date(Number(parent)*1000)):'';
  const header=source.self?'':'Slack · '+author+' · '+date+' TSİ'+thread;
  const body=text;
  if(!skip&&header)text=[header,body].filter(Boolean).join('\n');
  if(text.length>39800)skip='Uzunluk sınırını aşıyor';
  return {ts,date,author,parent,thread,body:skip?'':body,skip,files:skip?[]:files,missing,reason:skip?'':reason,text:skip?'':text};

}
const cookieName='__Host-sixdm';
const WEEK=7*24*60*60;
const SESSION_SECONDS=WEEK;
const DM_SECONDS=WEEK;
const CHANNEL_SECONDS=WEEK;
// Older tabs and OAuth redirects cannot opt someone into longer storage.
const consentVersion='7d-v1';
function checkConsent(input){
 check(input.approved===true&&input.consentVersion===consentVersion,'İzin koşulları güncellendi. Sayfayı yenileyip 7 günlük izni tekrar onayla.');
}
const now=()=>Math.floor(Date.now()/1000);
const rand=()=>crypto.randomUUID().replaceAll('-','');
const mail=s=>String(s||'').toLowerCase().trim();
// Company-wide access; no per-person pilot list. Workspace and OAuth identity
// validation remain mandatory. Administrative privileges are separate.
// Appearance is independent of the list of identities allowed into the workspace.
const defaults={"name": "Migration Center", "domain": "", "team": "", "workspace": "", "admins": "", "logo": "", "color": "#5941ce"};
const companyDomain=env=>mail(env.ALLOWED_EMAIL_DOMAIN??defaults.domain);
const matchesDomain=(email,domain)=>/^[^@\s]+@[^@\s]+$/.test(mail(email))&&mail(email).split('@')[1]===domain;
const allowed=(env,email)=>matchesDomain(email,companyDomain(env));
const colleague=(email,s)=>matchesDomain(email,mail(s.email).split('@')[1]);
const spaces=env=>({team:env.SLACK_TEAM_ID??defaults.team,workspace:env.CLICKUP_WORKSPACE_ID??defaults.workspace});
const htmlSafe=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function branding(env){
 const name=cleanName(env.COMPANY_NAME||defaults.name).trim()||'Migration Center';
 const raw=String(env.COMPANY_LOGO_URL??(name===defaults.name?defaults.logo:'')).trim();
 const color=String(env.BRAND_COLOR||defaults.color).trim();
 let logo='',origin='';
 if(/^data:image\/(?:png|webp|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(raw)&&raw.length<200000)logo=raw;
 else if(/^https:\/\//i.test(raw)&&raw.length<=2048){
   try{
    const u=new URL(raw);
    if(!u.username&&!u.password&&/^https:\/\/[a-z0-9.-]+(?::[0-9]+)?$/i.test(u.origin)){
      logo=u.href;origin=u.origin;
    }
   }catch{}
 }
 // Use a contrast-aware label on the primary action.
 const accent=/^#[a-f0-9]{6}$/i.test(color)?color:'#5941ce';
 const l=accent.slice(1).match(/../g).map(v=>Number.parseInt(v,16)/255).map(v=>v<0.04045?v/12.92:((v+.055)/1.055)**2.4);
 return {name:htmlSafe(name),domain:htmlSafe(companyDomain(env)),logo:htmlSafe(logo),origin,accent,ink:l[0]*.2126+l[1]*.7152+l[2]*.0722>.179?'#11142b':'#fff'};
}
const stCall=(token,op,params={})=>call('https://slack.com/api/'+op+'?'+new URLSearchParams(params),'Bearer '+token,'Slack '+op);
const cuCall=(token,path,label,body)=>call('https://api.clickup.com/api/'+path,'Bearer '+token,'ClickUp '+label,body);
const cfg=env=>{
  check(['SLACK_CLIENT_ID','SLACK_CLIENT_SECRET','CLICKUP_CLIENT_ID','CLICKUP_CLIENT_SECRET','APP_ORIGIN'].every(k=>env[k]?.trim())
    && env.SESSION_SECRET?.length>=32 && env.DB?.prepare,'Worker ayarları eksik. Değişkenleri ve DB bağlantısını kontrol et.');
  check(/^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(companyDomain(env)),'ALLOWED_EMAIL_DOMAIN için tek bir şirket alan adı gerekli.');
  check(/^T[A-Z0-9]+$/.test(spaces(env).team)&&/^\d+$/.test(spaces(env).workspace),'Çalışma alanı kimliği hatalı.');
};
async function keyFor(env) {
  const bytes=await crypto.subtle.digest('SHA-256',enc.encode(env.SESSION_SECRET));
  return crypto.subtle.importKey('raw',bytes,'AES-GCM',false,['encrypt','decrypt']);
}
async function seal(env,s) {
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const value=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(env.APP_ORIGIN)},await keyFor(env),enc.encode(JSON.stringify(s)));
  const b=btoa(String.fromCharCode(...iv,...new Uint8Array(value)));
  check(b.length<3800,'Oturum boyutu tarayıcı sınırını aştı.');
  return cookieName+'='+b+'; Secure; HttpOnly; Path=/; SameSite=Lax; Max-Age='+Math.max(0,s.exp-now());
}
async function openCookie(req,env){
  try{
    const raw=(req.headers.get('Cookie')||'').split(/; */).find(x=>x.startsWith(cookieName+'='));
    if(!raw||raw.length>3900)return {};
    const data=Uint8Array.from(atob(raw.slice(cookieName.length+1)),c=>c.charCodeAt(0));
    const val=await crypto.subtle.decrypt({name:'AES-GCM',iv:data.slice(0,12),additionalData:enc.encode(env.APP_ORIGIN)},await keyFor(env),data.slice(12));
    const s=JSON.parse(new TextDecoder().decode(val));
    return s.exp>now()?s:{};
  }catch{return {}}
}
const clearCookie=cookieName+'=; Secure; HttpOnly; Path=/; SameSite=Lax; Max-Age=0';
// New installs list group metadata. Only explicit full mode requests group history.
function groupMode(env){
  const flag=String(env.ENABLE_GROUP_DMS??'').trim().toLowerCase();
  return flag==='true'?'full':flag===''||flag==='list'?'list':'off';
}
function groupAccess(s,env){
  if(groupMode(env)==='off')return {read:false,history:false,note:'Grup DM’leri Worker ayarında kapalı. Listelemek için ENABLE_GROUP_DMS=list kullan.'};
  if(!s.groupRead&&!s.groups)return {read:false,history:false,note:'Grup DM’leri için Slack’te mpim:read iznini ekle. Çıkış yapıp hesaplarını yeniden bağla.'};
  if(groupMode(env)==='list')return {read:true,history:false,note:'Grup DM’leri yalnızca listelenir. Önizleme ve aktarım için ENABLE_GROUP_DMS=true ve mpim:history izniyle yeniden bağlan.'};
  if(!s.groups)return {read:true,history:false,note:'Grup DM’leri listelenir. Önizleme ve aktarım için Slack’te mpim:history iznini ekleyip yeniden bağlan.'};
  return {read:true,history:true,note:''};
}
function authURL(env,provider,state){
  const slack=provider==='slack';
  const a=new URL(slack?'https://slack.com/oauth/v2/authorize':'https://app.clickup.com/api');
  a.search=new URLSearchParams({client_id:slack?env.SLACK_CLIENT_ID:env.CLICKUP_CLIENT_ID,
    redirect_uri:env.APP_ORIGIN+'/callback/'+provider,state,
    ...(slack?{team:spaces(env).team,user_scope:'im:read,im:history,users:read,users:read.email,files:read,channels:read,channels:history,groups:read,groups:history'+({full:',mpim:read,mpim:history',list:',mpim:read',off:''}[groupMode(env)])}:{})});
  return a.href;
}
async function exchange(env,s,provider,q){
  check(s.provider===provider && s.state && s.state===q.get('state') && s.until>now(),'Giriş doğrulanamadı. Tek sekmeden yeniden bağlan.');
  check(q.get('code')&&!q.get('error'),'İzin verilmedi. Yeniden bağlanabilirsin.');
  const isSlack=provider==='slack';
  const params={code:q.get('code'),client_id:isSlack?env.SLACK_CLIENT_ID:env.CLICKUP_CLIENT_ID,
    client_secret:isSlack?env.SLACK_CLIENT_SECRET:env.CLICKUP_CLIENT_SECRET};
  if(isSlack)params.redirect_uri=env.APP_ORIGIN+'/callback/slack';
  const j=await requestJSON(isSlack?'https://slack.com/api/oauth.v2.access':'https://api.clickup.com/api/v2/oauth/token',
    {method:'POST',headers:{'Content-Type':isSlack?'application/x-www-form-urlencoded':'application/json',Accept:'application/json'},
    body:isSlack?new URLSearchParams(params).toString():JSON.stringify(params)},
    isSlack?'Slack OAuth [S1]':'ClickUp OAuth [C1]');
  const {team,workspace}=spaces(env);
  if(isSlack){
    const token=j.authed_user?.access_token,uid=j.authed_user?.id;
    if(!j.ok){
      const fixes=new Map([
        ['invalid_client_id','SLACK_CLIENT_ID değerini kontrol et.'],
        ['bad_client_secret','SLACK_CLIENT_SECRET değerini App Credentials ile karşılaştır.'],
        ['invalid_client_secret','SLACK_CLIENT_SECRET değerini kontrol et.'],
        ['bad_redirect_uri','Slack Redirect URLs ile APP_ORIGIN ve /callback/slack yolunu karşılaştır.'],
        ['invalid_code','Kod geçersiz veya süresi dolmuş. Slack’i tekrar bağla.'],
        ['code_already_used','Kod zaten kullanılmış. Slack’i tekrar bağla.'],
        ['oauth_authorization_url_mismatch','Slack uygulamasının OAuth sürümünü kontrol et.'],
        ['missing_scope','Slack kullanıcı izinlerini kontrol et.']
      ]);
      throw new Stop('Slack OAuth [S1] • '+(fixes.has(j.error)?j.error+' — '+fixes.get(j.error):'Slack giriş kodunu kabul etmedi.'));
    }
    check(j.team?.id===team,'Slack [S2] • Şirket çalışma alanıyla giriş yap.');
    check(uid && token,'Slack [S3] • Kullanıcı erişimi alınamadı. User Token Scopes ayarlarını kontrol et.');
    const profile=(await stCall(token,'users.info',{user:uid})).user;
    const email=mail(profile?.profile?.email);
    check(profile?.id===uid && !profile.is_bot && !profile.is_app_user && !profile.is_stranger && !profile.deleted,'Slack [S4] • Kullanıcı hesabı doğrulanamadı.');
    check(email,'Slack [S5] • E-posta okunamadı. users:read.email iznini kontrol et.');
    check(allowed(env,email),'Slack [S6] • @'+companyDomain(env)+' uzantılı şirket hesabınla giriş yap.');
    const canFiles=String(j.authed_user?.scope||j.scope||'').split(/[, ]+/).includes('files:read');
    const grants=new Set(String(j.authed_user?.scope||'').split(/[, ]+/));
    const groupRead=grants.has('mpim:read');
    const groups=groupRead&&grants.has('mpim:history');
    const rotating=j.authed_user.refresh_token||j.authed_user.expires_in!=null;
    let rotation;
    if(rotating){
      check(vaultReady(env),'Slack erişim yenilemesi için MIGRATION_KEY gerekli.');
      rotation=readRotation(j.authed_user,token);
    }
    // The intermediate cookie is only for completing the OAuth handshake.
    return {inventory:!!s.inventory,uid,email,st:token,rotation,team,canFiles,groups,groupRead,exp:now()+600};
  }
  check(s.st&&s.team===team&&allowed(env,s.email),'Önce izinli Slack hesabını bağla.');
  check(j.access_token,'ClickUp OAuth [C1] • Erişim alınamadı. ClickUp uygulama ayarlarını kontrol et.');
  const ct=j.access_token;
  const [user,teams]=await Promise.all([cuCall(ct,'v2/user','hesap'),cuCall(ct,'v2/team','çalışma alanı')]);
  check(user.user?.id && mail(user.user.email)===s.email,'Slack ve ClickUp e-posta adresleri aynı olmalı.');
  const target=teams.teams?.find(t=>String(t.id)===workspace);
  check(target,'ClickUp çalışma alanı uyuşmuyor. Şirket alanını seç ve kimliğini kontrol et.');
  return {st:s.st,canFiles:s.canFiles,groups:s.groups,groupRead:s.groupRead,ct,uid:s.uid,click:String(user.user.id),team,workspace,email:s.email,name:target.name,
    exp:now()+SESSION_SECONDS,session:rand(),sessionVersion:2};
}
// Bind a source to the Slack identity and the current OAuth session.
// No channel choice is stored in a shared cookie or trusted from the client.
const stamp=t=>typeof t==='string'&&/^\d{10}\.\d{6}$/.test(t);
const cleanName=n=>String(n||'').replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,' ').trim().slice(0,80);
async function sourceKey(s){
  return crypto.subtle.importKey('raw',enc.encode(s.session),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
}
const proofData=(s,entry)=>enc.encode(JSON.stringify(['dm-1.5',s.team,s.uid,s.click,s.workspace,entry]));
async function signEntry(s,key,entry){
  const sig=await crypto.subtle.sign('HMAC',key,proofData(s,entry));
  return {entry,proof:[...new Uint8Array(sig)].map(v=>v.toString(16).padStart(2,'0')).join('')};
}
async function verifiedEntry(s,source){
  const {entry,proof}=source||{};
  check(entry&&typeof proof==='string'&&/^[a-f0-9]{64}$/.test(proof)&&
    await crypto.subtle.verify('HMAC',await sourceKey(s),Uint8Array.from(proof.match(/../g),v=>parseInt(v,16)),proofData(s,entry)),
    'Sohbet seçimi doğrulanamadı. Sayfayı yenile.');
  return entry;
}
async function chooseSource(s,input){
  const entry=await verifiedEntry(s,input.source);
  check(entry.id&&!entry.groupPage,'Bir sohbet seç.');
  s.dm=entry.id;s.source=entry;
}
const groupBatchSize=10;
const slackUID=id=>typeof id==='string'&&/^[UW][A-Z0-9]+$/.test(id);
async function groupMembers(s,id){
  const r=await stCall(s.st,'conversations.members',{channel:id,limit:100});
  const ids=r.members;
  // A partial roster must never authorize a preview or a transfer.
  check(Array.isArray(ids)&&!r.response_metadata?.next_cursor&&!r.has_more&&ids.every(slackUID)&&
    new Set(ids).size===ids.length,'Grup üyeleri doğrulanamadı. Listeyi yenile.');
  return ids.length>=3&&ids.includes(s.uid)?ids.sort():null;
}
async function recordLogin(db,s){
  await db.prepare('CREATE TABLE IF NOT EXISTS mc_login(space TEXT,actor TEXT,login TEXT,expires INTEGER,PRIMARY KEY(space,actor,login))').run();
  await db.prepare('DELETE FROM mc_login WHERE expires<=?').bind(now()).run();
  await db.prepare('INSERT OR REPLACE INTO mc_login VALUES(?,?,?,?)').bind(scopeOf(s),s.uid,s.login,s.exp).run();
}
// Only used when Slack returns rotating user credentials. Sessions and channel
// grants from the same authorization must share a single refresh-token chain.
const oauthSchema=[
 'CREATE TABLE IF NOT EXISTS mc_login(space TEXT,actor TEXT,login TEXT,expires INTEGER,PRIMARY KEY(space,actor,login))',
 'CREATE TABLE IF NOT EXISTS mc_slack_tokens(ref TEXT PRIMARY KEY,space TEXT NOT NULL,actor TEXT NOT NULL,secret TEXT NOT NULL,ver INTEGER NOT NULL DEFAULT 1,lease TEXT,until INTEGER NOT NULL DEFAULT 0)',
 'CREATE TABLE IF NOT EXISTS mc_slack_links(job TEXT PRIMARY KEY,ref TEXT NOT NULL)',
 'CREATE INDEX IF NOT EXISTS mc_slack_by_ref ON mc_slack_links(ref)'
];
function readRotation(a,token){
 const seconds=Number(a?.expires_in);
 check(typeof token==='string'&&token&&typeof a?.refresh_token==='string'&&a.refresh_token&&
  Number.isSafeInteger(seconds)&&seconds>0&&(!a.token_type||a.token_type==='user'),'Slack erişim süresi veya yenileme bilgisi alınamadı. Yeniden bağlan.');
 return {token,refresh:a.refresh_token,expires:now()+seconds};
}
async function rotationVault(env,s,version,value){
 check(vaultReady(env),'Slack yenileme anahtarı kullanılamıyor.');
 const key=await keyFor({SESSION_SECRET:env.MIGRATION_KEY});
 const additionalData=enc.encode(JSON.stringify(['slack-user-rotation-v1',env.APP_ORIGIN,scopeOf(s),s.uid,s.rot,version]));
 if(value){
   const iv=crypto.getRandomValues(new Uint8Array(12));
   const bytes=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData},key,enc.encode(JSON.stringify(value)));
   return btoa(String.fromCharCode(...iv,...new Uint8Array(bytes)));
 }
 const bytes=Uint8Array.from(atob(s.secret),c=>c.charCodeAt(0));
 return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12),additionalData},key,bytes.slice(12))));
}
async function storeRotation(env,s,rotation){
 await init(env.DB);
 s.rot=s.login;
 const secret=await rotationVault(env,s,1,rotation);
 await env.DB.prepare('INSERT INTO mc_slack_tokens(ref,space,actor,secret) VALUES(?,?,?,?)')
   .bind(s.rot,scopeOf(s),s.uid,secret).run();
 // No refresh token is kept in the completed browser session or copied into a job.
 s.st=null;
}
async function cleanupOAuth(db){
 await db.prepare('DELETE FROM mc_slack_links WHERE NOT EXISTS (SELECT 1 FROM mc_jobs j WHERE j.id=mc_slack_links.job AND j.secret IS NOT NULL AND j.expiry>?)').bind(now()).run();
 await db.prepare(`DELETE FROM mc_slack_tokens WHERE NOT EXISTS
  (SELECT 1 FROM mc_login l WHERE l.login=mc_slack_tokens.ref AND l.actor=mc_slack_tokens.actor AND l.space=mc_slack_tokens.space AND l.expires>?)
  AND NOT EXISTS (SELECT 1 FROM mc_slack_links r JOIN mc_jobs j ON j.id=r.job WHERE r.ref=mc_slack_tokens.ref
   AND j.actor=mc_slack_tokens.actor AND j.space=mc_slack_tokens.space AND j.secret IS NOT NULL AND j.expiry>?)`).bind(now(),now()).run();
}
async function hydrateSlack(env,s,job=null){
 const db=env.DB,space=scopeOf(s);
 const active=()=>job
   ?db.prepare('SELECT 1 AS ok FROM mc_slack_links r JOIN mc_jobs j ON j.id=r.job WHERE r.ref=? AND j.id=? AND j.actor=? AND j.space=? AND j.secret IS NOT NULL AND j.expiry>?').bind(s.rot,job,s.uid,space,now()).first()
   :db.prepare('SELECT 1 AS ok FROM mc_login WHERE login=? AND actor=? AND space=? AND expires>?').bind(s.rot,s.uid,space,now()).first();
 const retry=()=>{const e=new Stop('Slack erişimi yenileniyor. Birkaç saniye sonra tekrar dene.');e.wait=3;throw e};
 let lock='';
 try{
   check(await active(),'Süre doldu veya izin kaldırıldı.');
   const row=await db.prepare('SELECT secret,ver FROM mc_slack_tokens WHERE ref=? AND space=? AND actor=?').bind(s.rot,space,s.uid).first();
   check(row,'Slack oturumu kapandı.');
   const current=await rotationVault(env,{...s,secret:row.secret},row.ver);
   if(current.expires>now()+120){s.st=current.token;return}
   // Compare-and-swap excludes other Workers using this single-use refresh token.
   const lease=rand();
   const claim=await db.prepare('UPDATE mc_slack_tokens SET lease=?,until=? WHERE ref=? AND ver=? AND until<=?')
     .bind(lease,now()+60,s.rot,row.ver,now()).run();
   if(claim.meta.changes!==1)retry();
   lock=lease;
   check(await active(),'İzin kapalı.');
   const data=await requestJSON('https://slack.com/api/oauth.v2.access',{
     method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded',Accept:'application/json'},
     body:new URLSearchParams({client_id:env.SLACK_CLIENT_ID,client_secret:env.SLACK_CLIENT_SECRET,grant_type:'refresh_token',refresh_token:current.refresh}).toString()
   },'Slack erişim yenileme');
   const a=data.authed_user?.access_token?data.authed_user:data;
   check(data.ok===true&&(!a.id||a.id===s.uid)&&(!data.team?.id||data.team.id===s.team),'Slack yenileme doğrulanamadı.');
   const next=readRotation(a,a.access_token);
   const secret=await rotationVault(env,s,row.ver+1,next);
   const put=await db.prepare('UPDATE mc_slack_tokens SET secret=?,ver=ver+1,lease=NULL,until=0 WHERE ref=? AND ver=? AND lease=?')
     .bind(secret,s.rot,row.ver,lease).run();
   check(put.meta.changes===1&&await active(),'İzin değişti.');
   lock='';s.st=next.token;
 }catch(e){
   if(e.wait)throw e;
   const error=new Stop('Slack erişimi yenilenemedi. Hesabı yeniden bağla ve gerekiyorsa kanal iznini yeniden ver.');
   error.rotation=true;throw error;
 }finally{
   if(lock)await db.prepare('UPDATE mc_slack_tokens SET lease=NULL,until=0 WHERE ref=? AND lease=?').bind(s.rot,lock).run().catch(()=>{});
 }
}

const initializedDMs=new WeakSet();
async function initDM(db){
 if(initializedDMs.has(db))return;
 await db.prepare("CREATE TABLE IF NOT EXISTS mc_dm_grants(space TEXT NOT NULL,actor TEXT NOT NULL,login TEXT NOT NULL,expires INTEGER NOT NULL,secret TEXT NOT NULL,PRIMARY KEY(space,actor))").run();
 initializedDMs.add(db);
}
async function dmVault(env,g,value){
 check(vaultReady(env),'Ortak DM yazar izinleri için MIGRATION_KEY gerekli.');
 const key=await keyFor({SESSION_SECRET:env.MIGRATION_KEY});
 const additionalData=enc.encode(JSON.stringify(['dm-author-v1',env.APP_ORIGIN,g.space,g.actor,g.login,g.expires]));
 if(value){
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const bytes=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData},key,enc.encode(JSON.stringify(value)));
  return btoa(String.fromCharCode(...iv,...new Uint8Array(bytes)));
 }
 const raw=Uint8Array.from(atob(g.secret),c=>c.charCodeAt(0));
 return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:raw.slice(0,12),additionalData},key,raw.slice(12))));
}
// Read-only check for the signed-in grant owner. Does not touch the consent deadline.
async function verifyOwnGrant(env,s,id){
 const db=env.DB,space=scopeOf(s);
 let account,expires,live;
 if(id===undefined){
  await initDM(db);
  const g=await db.prepare('SELECT * FROM mc_dm_grants WHERE space=? AND actor=? AND expires>?').bind(space,s.uid,now()).first();
  check(g,'Aktif DM izni bulunamadı.');
  account=await dmVault(env,g);expires=g.expires;
  live=()=>db.prepare('SELECT 1 FROM mc_dm_grants WHERE space=? AND actor=? AND login=? AND expires>?').bind(space,s.uid,g.login,now()).first();
 }else{
  check(typeof id==='string'&&/^[a-f0-9]{32}$/.test(id),'Geçersiz izin.');
  await init(db);
  const lookup=()=>db.prepare('SELECT * FROM mc_jobs WHERE id=? AND space=? AND actor=? AND expiry>? AND secret IS NOT NULL').bind(id,space,s.uid,now()).first();
  const j=await lookup();
  check(j,'Aktif kanal izni bulunamadı.');
  account=await vault(env,j);expires=j.expiry;live=lookup;
  check(account.uid===s.uid&&scopeOf(account)===space,'Kanal hesabı değişti.');
  if(account.rot)await hydrateSlack(env,account,id);
  await checkSlackChannel({...account,dm:j.source,source:{private:!!j.priv,label:j.label}});
 }
 check(account.uid===s.uid&&account.email===s.email&&account.click===s.click,'İzin farklı bir hesaba ait.');
 const me=(await cuCall(account.ct,'v2/user','izin kontrolü')).user;
 check(String(me?.id)===s.click&&mail(me?.email)===s.email,'ClickUp hesabı doğrulanamadı.');
 check(await live(),'Kontrol sırasında izin kapandı.');
 return {ok:true,expires};
}
async function grantDM(env,s){
 check(s.login&&s.ct&&s.exp>now()&&allowed(env,s.email)&&s.team===spaces(env).team&&s.workspace===spaces(env).workspace,'İzin vermek için iki hesabını yeniden bağla.');
 const db=env.DB;
 // Keep the old encrypted row format. The login column is now a unique grant ID.
 const g={space:scopeOf(s),actor:s.uid,login:'dm-'+rand(),expires:now()+DM_SECONDS};
 const me=(await cuCall(s.ct,'v2/user','DM yazar hesabı')).user;
 check(String(me?.id)===s.click&&mail(me?.email)===s.email,'ClickUp yazar hesabı doğrulanamadı.');
 const secret=await dmVault(env,g,{ct:s.ct,click:s.click,email:s.email,uid:s.uid});
 await initDM(db);
 await db.prepare('DELETE FROM mc_dm_grants WHERE expires<=?').bind(now()).run();
 // Retry / reconnect must not slide a previously granted deadline.
 await db.prepare('INSERT OR IGNORE INTO mc_dm_grants(space,actor,login,expires,secret) VALUES(?,?,?,?,?)').bind(g.space,g.actor,g.login,g.expires,secret).run();
}
async function revokeDM(db,s,all=false){
 await initDM(db);
 if(all)await db.prepare('DELETE FROM mc_dm_grants WHERE space=? AND actor=?').bind(scopeOf(s),s.uid).run();
 else if(s.login)await db.prepare('DELETE FROM mc_dm_grants WHERE space=? AND actor=? AND login=?').bind(scopeOf(s),s.uid,s.login).run();
}
async function activeDMs(db,s,ids){
 await initDM(db);
 const active=new Set();
 for(let i=0;i<ids.length;i+=90){
  const part=ids.slice(i,i+90);
  const rows=await db.prepare('SELECT actor FROM mc_dm_grants WHERE space=? AND expires>? AND actor IN ('+part.map(()=>'?').join(',')+')').bind(scopeOf(s),now(),...part).all();
  for(const row of rows.results)active.add(row.actor);
 }
 return active;
}
async function annotateLogins(db,s,entries,enabled=true){
 let active;
 try{
  const ids=[...new Set(entries.flatMap(e=>Object.keys(e.people)))].filter(id=>id!==s.uid);
  active=enabled?await activeDMs(db,s,ids):new Set();
 }catch{for(const e of entries)if(!e.self)e.permission='İzin durumu bilinmiyor';return}
 for(const e of entries)if(!e.self){
    const others=Object.keys(e.people).filter(id=>id!==s.uid);
    const count=others.filter(id=>active.has(id)).length;
    e.permission=(count===others.length?'İzin var':'İzin bekleniyor')+(e.group?' ('+count+'/'+others.length+')':'');
 }
}
// Requester supplies the Slack history and files. Only the actual recorded author can
// supply the ClickUp write identity; the other user's Slack token is never stored.
async function dmWriter(s,env,uid){
 const acct=s.accounts?.[uid];
 check(acct&&allowed(env,acct.email),'Slack mesajının gerçek yazar hesabı eşleşmedi.');
 let ct=s.ct,guard;
 if(uid!==s.uid){
  check(vaultReady(env),'DM yazar izinleri için MIGRATION_KEY gerekli.');
  await initDM(env.DB);
  const g=await env.DB.prepare('SELECT * FROM mc_dm_grants WHERE space=? AND actor=? AND expires>?').bind(scopeOf(s),uid,now()).first();
  check(g,'Yazar izni yok veya süresi dolmuş · '+s.source.people[uid]+'. DM yazar izni vermesi gerekiyor.');
  let x;
  try{x=await dmVault(env,g)}catch{throw new Stop('Yazarın DM izni doğrulanamadı. Hesabını bağlayıp DM iznini yeniden vermeli.')}
  check(x.uid===uid&&x.click===acct.id&&x.email===acct.email&&typeof x.ct==='string'&&x.ct,'Yazarın DM hesabı değişti. Hesabını bağlayıp DM iznini yeniden vermeli.');
  ct=x.ct;
  guard=async()=>{
    const live=await env.DB.prepare('SELECT login FROM mc_dm_grants WHERE space=? AND actor=? AND login=? AND expires>?').bind(g.space,g.actor,g.login,now()).first();
    check(live,'Yazarın DM aktarım izni kaldırıldı veya süresi doldu.');
  };
 }else check(acct.id===s.click&&acct.email===s.email,'Kendi ClickUp hesabın eşleşmedi.');
 const me=(await cuCall(ct,'v2/user','gerçek DM yazarı')).user;
 check(String(me?.id)===acct.id&&mail(me?.email)===acct.email,'ClickUp gönderen hesabı doğrulanamadı. Gönderim durdu.');
 if(guard)await guard();
 return {...s,ct,click:acct.id,email:acct.email,guard,strictAuthor:true};
}
async function listDMs(s,env,batch){
  const access=groupAccess(s,env),channels=new Map(),names=new Map(),bots=new Set();
  const warnings=new Set(),key=await sourceKey(s);
  let groupIds=[];
  async function pages(op,params,field,accept){
    let cursor='';
    for(let page=0;page<18;page++){
      const j=await stCall(s.st,op,{...params,limit:200,...(cursor?{cursor}:{})});
      check(Array.isArray(j[field]),'Slack listesi okunamadı.');
      for(const row of j[field])accept(row);
      const next=j.response_metadata?.next_cursor;
      if(!next)return;
      check(next!==cursor,'Slack listesi ilerlemedi.');
      cursor=next;
    }
    warnings.add('Liste kısmi. Slack sayfa sınırına ulaşıldı.');
  }
  if(batch){
    check(access.read,access.note);
    const page=await verifiedEntry(s,batch);
    check(Array.isArray(page.groupPage)&&page.groupPage.length<=groupBatchSize&&!page.id,'Geçersiz grup sayfası.');
    groupIds=page.groupPage;
  }else{
    const scan=read=>pages('users.conversations',{types:read?'im,mpim':'im',user:s.uid},'channels',c=>{
      if(c.is_member===false)return;
      if(c.is_im&&!c.is_mpim&&/^D[A-Z0-9]+$/.test(c.id)&&slackUID(c.user))channels.set(c.id,c.user);
      else if(read&&c.is_mpim&&!c.is_im&&/^[GC][A-Z0-9]+$/.test(c.id))groupIds.push(c.id);
    });
    try{await scan(access.read)}
    catch(e){
      if(!access.read||e.code!=='missing_scope')throw e;
      groupIds=[];channels.clear();
      access.read=access.history=false;access.note='Grup DM’leri alınamadı. mpim:read iznini kontrol edip yeniden bağlan.';
      await scan(false);
    }
    groupIds=[...new Set(groupIds)];
  }
  try{
    await pages('users.list',{},'members',u=>{
      if(u.is_bot||u.id==='USLACKBOT'||u.is_app_user)bots.add(u.id);
      names.set(u.id,cleanName(u.profile?.real_name||u.real_name||u.profile?.display_name||u.name)||u.id);
    });
  }catch{warnings.add('Bazı isimler yerine Slack kimlikleri gösteriliyor.')}
  const entries=[],name=id=>names.get(id)||id;
  for(const [id,peer] of channels){
    if(bots.has(peer)||peer==='USLACKBOT')continue;
    const self=peer===s.uid,people={[s.uid]:name(s.uid),[peer]:name(peer)};
    entries.push({id,self,group:false,label:self?'Kendime mesajlar':name(peer),people});
  }
  // Page proofs bind further roster lookups to the original user's Slack result.
  const batches=[];
  for(let i=groupBatchSize;i<groupIds.length;i+=groupBatchSize){
    batches.push(await signEntry(s,key,{groupPage:groupIds.slice(i,i+groupBatchSize)}));
  }
  const ids=groupIds.slice(0,groupBatchSize);
  let wait=0;
  for(let i=0;i<ids.length;i+=3){
    await Promise.all(ids.slice(i,i+3).map(async id=>{
      try{
        const members=await groupMembers(s,id);
        if(!members)return;
        const people=Object.fromEntries(members.map(uid=>[uid,name(uid)]));
        const label=members.filter(uid=>uid!==s.uid).map(name).sort((a,b)=>a.localeCompare(b,'tr')).join(', ');
        entries.push({id,self:false,group:true,label,people});
      }catch(e){
        if(e.wait){wait=Math.max(wait,e.wait);return}
        warnings.add('Üyeliği doğrulanamayan bazı gruplar gösterilmedi. Listeyi yenileyebilirsin.');
      }
    }));
    if(wait){
      const pending=ids.slice(i).filter(id=>!entries.some(e=>e.id===id));
      if(pending.length)batches.unshift(await signEntry(s,key,{groupPage:pending}));
      break;
    }
  }
  const counts=new Map();
  for(const e of entries)counts.set(e.label,(counts.get(e.label)||0)+1);
  for(const e of entries)if(!e.self&&!e.group&&counts.get(e.label)>1)e.label+=' · '+e.id;
  entries.sort((a,b)=>Number(b.self)-Number(a.self)||Number(a.group)-Number(b.group)||a.label.localeCompare(b.label,'tr'));
  await annotateLogins(env.DB,s,entries,vaultReady(env));
  const sources=await Promise.all(entries.map(entry=>signEntry(s,key,entry)));
  return {sources,batches,wait,access,warning:[...warnings].join(' ')};
}
async function preview(s,input,db){
  const owner=ownerOf(s);
  const n=input.remaining;
  check(n==='all'||(Number.isSafeInteger(n)&&n>0),'Pozitif bir tam sayı gir.');
  const limit=n==='all'?50:Math.min(50,n);
  check(!input.before||/^\d{10}\.\d{6}$/.test(input.before),'Tarih sınırı geçersiz.');
  const thread=input.parent;
  check(!thread||stamp(thread),'Geçersiz yanıt dizisi.');
  check(!input.cursor||typeof input.cursor==='string'&&input.cursor.length<1024,'Geçersiz sayfa.');
  const h=thread?await stCall(s.st,'conversations.replies',{channel:s.dm,ts:thread,limit:50,
    ...(input.cursor?{cursor:input.cursor}:{}),...(input.after?{oldest:input.after,inclusive:'false'}:{})}):
    await stCall(s.st,'conversations.history',{channel:s.dm,limit,...(input.before?{latest:input.before,inclusive:'false'}:{})});
  check(Array.isArray(h.messages),'Geçmiş okunamadı.');
  const messages=thread?h.messages.filter(m=>m.ts!==thread&&m.thread_ts===thread):h.messages.slice(0,limit);
  const threads=thread?[]:messages.filter(m=>m.reply_count>0&&(!m.thread_ts||m.thread_ts===m.ts)).map(m=>m.ts);
  const rows=messages.map(m=>item(m,owner,s.source)).sort((a,b)=>b.ts.localeCompare(a.ts));
  const more=!!(h.has_more||h.response_metadata?.next_cursor||rows.length===limit);
  const next=!thread&&rows.length&&more&&(n==='all'||n>rows.length)?rows.at(-1).ts:null;
  check(!next||!input.before||next<input.before,'Sayfalama ilerlemedi. Yeniden önizle.');
  const cursor=thread?h.response_metadata?.next_cursor||'':'';
  const after=thread&&h.has_more&&!cursor?rows[0]?.ts:'';
  check(!thread||!h.has_more||cursor||after,'Yanıtlar eksik. Tekrar önizle.');
  check(!cursor||cursor!==input.cursor,'Yanıt sayfası ilerlemedi.');
  check(!after||!input.after||after>input.after,'Yanıt tarihi ilerlemedi.');
  const states=[];
  const keys=await Promise.all(rows.map(r=>hash(JSON.stringify([owner,r.ts]))));
  if(rows.length){
    const q="SELECT k,state FROM sent WHERE k IN ("+keys.map(()=>'?').join(',')+")";
    const hit=await db.prepare(q).bind(...keys).all();
    const known=new Map(hit.results.map(x=>[x.k,x.state]));
    rows.forEach((r,i)=>{states[i]=known.get(keys[i])});
  }
  const usersByTS=new Map(messages.map(m=>[m.ts,m.user]));
  let authorized=new Set();
  if(!s.source.self)try{authorized=await activeDMs(db,s,Object.keys(s.source.people).filter(uid=>uid!==s.uid))}catch{}
  const out=await Promise.all(rows.map(async (r,i)=>{
    const plan=mediaPlan(r,states[i]);
    const writer=usersByTS.get(r.ts);
    const needsGrant=!s.source.self&&writer!==s.uid&&!authorized.has(writer);
    const skip=plan.skip||(needsGrant?'Yazar izni bekleniyor · '+r.author:((r.files.length&&!s.canFiles&&!plan.verify)?canRead:''));
    const review=imgState(states[i])?await reviewKey(s,keys[i],states[i]):'';
    return {ts:r.ts,date:r.date,author:r.author,thread:r.thread,parent:r.parent,skip,review,deferred:plan.deferred||0,verify:!!plan.verify,only:!!plan.only,
      files:skip?[]:r.files.map(p=>({name:p.name,size:p.size,inline:p.inline})),missing:r.missing,reason:r.reason,
      text:skip||plan.only?'':r.body,rev:skip?'':await revision(s,owner,r,plan.only)};
  }));
  return {rows:out,next,threads,cursor,after,workspace:s.name,recipients:s.recipients};
}
async function send(s,input,db,env){
  check(/^\d{10}\.\d{6}$/.test(input.ts),'Geçersiz mesaj.');
  const owner=ownerOf(s);
  check(!input.parent||stamp(input.parent),'Geçersiz yanıt.');
  const h=input.parent?await stCall(s.st,'conversations.replies',{channel:s.dm,ts:input.parent,oldest:input.ts,latest:input.ts,inclusive:'true',limit:3}):
    await stCall(s.st,'conversations.history',{channel:s.dm,latest:input.ts,inclusive:'true',limit:1});
  const original=h.messages?.find(m=>m.ts===input.ts&&(!input.parent||m.thread_ts===input.parent));
  check(original,'Kaynak mesaj bulunamadı. Tekrar önizle.');
  check(!s.source.channel||s.requiredAuthor===original.user,'Kaynak mesaj yazarı değişti. Gönderim durdu.');
  const row=item(original,owner,s.source);
  const fingerprint=await hash(JSON.stringify([owner,row.ts]));
  const previous=await db.prepare('SELECT state FROM sent WHERE k=?').bind(fingerprint).first();
  const plan=mediaPlan(row,previous?.state);
  if(plan.complete)return {status:'Önceden aktarılmış'};
  if(['sending','sending:image'].includes(previous?.state))return {status:'Başka bir gönderim sürüyor veya doğrulama bekliyor.',locked:true};
  check(!plan.skip,plan.skip);
  check(input.rev===await revision(s,owner,row,plan.only),'Önizleme veya oturum değişti. Tekrar önizle.');
  if(!s.source.self&&!s.source.channel)s=await dmWriter(s,env,original.user);
  if(s.source.self)check(original.user===s.uid,'Kendi notunun yazarı doğrulanamadı.');
  const click=(path,label,body)=>cuCall(s.ct,path,label,body);
  const root='v3/workspaces/'+owner.workspace+'/chat/';
  let dmRes;
  if(s.source.channel)dmRes=await channelInfo(s,s.ct);
  else{
    // Reuse the canonical target rather than creating a conversation as a different author.
    const routeKey=!s.source.self?await hash(JSON.stringify(['route',owner])):null;
    const pinned=routeKey?await db.prepare('SELECT state FROM sent WHERE k=?').bind(routeKey).first():null;
    if(pinned){
      check(/^channel:[A-Za-z0-9_-]+$/.test(pinned.state),'Önceki DM hedefi doğrulanamadı.');
      dmRes=await click(root+'channels/'+pinned.state.slice(8),'önceki DM hedefi');
      const existing=dmRes.data??dmRes;
      check(existing.id===pinned.state.slice(8),'Önceki DM hedefi değişti.');
    }else{
      if(s.guard)await s.guard();
      dmRes=await click(root+'channels/direct_message','hedef DM',{user_ids:s.ids.filter(id=>id!==s.click)});
    }
  }
  const dm=dmRes.data??dmRes;
  check(typeof dm.id==='string' && /^[a-zA-Z0-9_-]+$/.test(dm.id) && targetType(s,dm), 'Hedef özel DM doğrulanamadı. Gönderim durdu.');
  if(s.source.channel)check(normalize(dm.name)===normalize(s.source.label),'Hedef adı değişti.');
  const path = root+'channels/'+dm.id;
  await verifyTarget(click,path,s);
  if(!s.source.self){
    // Pin the first verified DM to this roster across different OAuth sessions.
    const routeKey=await hash(JSON.stringify(['route',owner]));
    await db.prepare('INSERT OR IGNORE INTO sent(k,state) VALUES(?,?)').bind(routeKey,'channel:'+dm.id).run();
    const pinned=await db.prepare('SELECT state FROM sent WHERE k=?').bind(routeKey).first();
    check(pinned?.state==='channel:'+dm.id,'Aynı kişilere farklı bir ClickUp DM’i döndü. Gönderim durdu.');
  }
  if(row.files.length && (!plan.verify||imgState(previous?.state))){
    return attachmentMessage(s,db,dm,original,row,path,root,click,fingerprint,previous?.state,plan.only);
  }
  // Only v1.0/v1.1 pending records can have a visible legacy prefix.
  if(previous?.state==='pending'){
    const oldHeader='Slack · '+row.date+' TSİ · SLK-'+row.ts.replace('.','')+'\n';
    const history=await click(path+'/messages?limit=100&content_format=text%2Fplain','önceki sürüm kontrolü');
    const matches=array(history,'messages').filter(m=>m.content?.trim()===oldHeader+row.text);
    check(matches.length===1,'Eski aktarım doğrulanamadı. Yeni mesaj gönderilmedi. ClickUp’ı kontrol et.');
    await db.prepare("UPDATE sent SET state='done' WHERE k=? AND state='pending'").bind(fingerprint).run();
    return {status:'Önceden aktarılmış'};
  }
  let id;
  if(previous){
    // Only verify the exact ID returned by ClickUp. Equal message bodies are not evidence of delivery.
    check(/^verify:[a-zA-Z0-9_-]+$/.test(previous.state),'Gönderim sonucu belirsiz. Tekrar gönderilmedi. ClickUp’ı kontrol et.');
    id=previous.state.slice(7);
  }else{
    const lock=await db.prepare("INSERT OR IGNORE INTO sent(k,state) VALUES(?, 'sending')").bind(fingerprint).run();
    if(lock.meta.changes!==1)return {status:'Eşzamanlı işlem nedeniyle tekrar gönderilmedi.',locked:true};
    let post;
    try{
      if(s.guard){try{await s.guard()}catch(e){e.rejected=true;throw e}}
      post=await click(path+'/messages','mesaj gönderimi',{type:'message',content_format:'text/plain',content:row.text});
    }catch(e){
      if(e.wait||e.rejected)await db.prepare("DELETE FROM sent WHERE k=? AND state='sending'").bind(fingerprint).run();
      throw e;
    }
    id=(post.data??post).id;
    check(id && /^[a-zA-Z0-9_-]+$/.test(id),'Gönderim belirsiz. Önce ClickUp’ı kontrol et.');
    const receipt=await db.prepare("UPDATE sent SET state=? WHERE k=? AND state='sending'").bind('verify:'+id,fingerprint).run();
    check(receipt.meta.changes===1,'Gönderim kaydı doğrulanamadı. Önce ClickUp’ı kontrol et.');
  }
  const read=await click(root+'messages/'+id+'?content_format=text%2Fplain','gönderim doğrulaması');
  const msg=read.data??read;
  check(String(msg.id)===String(id) && msg.content?.trim()===row.text &&
    (!msg.channel_id || msg.channel_id===dm.id) && ((s.source.channel||s.strictAuthor)?String(messageAuthor(msg))===s.click:(!msg.user_id || s.ids.includes(String(msg.user_id)))),
    'Gönderim sonrası doğrulama başarısız. ClickUp’ı kontrol et.');
  await db.prepare("UPDATE sent SET state='done' WHERE k=?").bind(fingerprint).run();
  return {status:previous?'Önceden gönderildi ve doğrulandı':'Gönderildi ve doğrulandı'};
}
const rootOf=s=>'v3/workspaces/'+s.workspace+'/chat/channels';
const scopeOf=s=>s.team+'-'+s.workspace;
const admin=(s,env)=>(env.MIGRATION_ADMINS??defaults.admins).split(',').map(mail).includes(s.email);
const cID=x=>typeof x==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(x);
const isChannel=c=>c&&c.type==='CHANNEL'&&cID(c.id)&&['PUBLIC','PRIVATE'].includes(c.visibility)&&!c.archived&&!c.is_archived;
async function slackPages(s,op,params,key){
  const out=[];let cursor='';
  for(let n=0;n<15;n++){
    const j=await stCall(s.st,op,{...params,limit:200,...(cursor?{cursor}:{})});
    check(Array.isArray(j[key]),'Slack listesi eksik.');
    out.push(...j[key]);
    const next=j.response_metadata?.next_cursor;
    if(!next)return out;
    check(next!==cursor,'Slack listesi ilerlemedi.');cursor=next;
  }
  throw new Stop('Slack sayfa sınırı aşıldı. Eksik liste kullanılmadı.');
}
async function clickPages(call,path,key,params=''){
  const rows=[];let cursor='';
  for(let n=0;n<14;n++){
    const j=await call(path+'?limit=50'+params+(cursor?'&cursor='+encodeURIComponent(cursor):''),'ClickUp listesi');
    const part=array(j,key);
    rows.push(...part);
    const next=j.next_cursor||j.pagination?.next_cursor||j.data?.next_cursor||j.data?.pagination?.next_cursor;
    if(!next){
      check(!j.has_more&&!j.data?.has_more&&!j.pagination?.has_more&&!j.data?.pagination?.has_more,'ClickUp üye listesi eksik.');
      return rows;
    }
    check(next!==cursor,'ClickUp listesi ilerlemedi.');cursor=next;
  }
  throw new Stop('ClickUp sayfa sınırı aşıldı.');
}
async function channels(s){
  const list=await slackPages(s,'conversations.list',{types:'public_channel,private_channel',exclude_archived:'false'},'channels');
  const targets=await clickPages((p,l)=>cuCall(s.ct,p,l),rootOf(s),'channels','&channel_types=CHANNEL');
  const key=await sourceKey(s);
  const sources=[];
  for(const c of list){
    if(!/^[CG][A-Z0-9]+$/.test(c.id)||c.is_mpim||c.is_im||c.is_ext_shared||c.is_pending_ext_shared||typeof c.is_private!=='boolean'||(c.is_private&&!c.is_member))continue;
    const entry={id:c.id,label:'#'+cleanName(c.name),channel:true,private:c.is_private,archived:!!c.is_archived};
    sources.push(await signEntry(s,key,entry));
  }
  const sort=(a,b)=>a.label.localeCompare(b.label,'tr');
  return {sources:sources.sort((a,b)=>sort(a.entry,b.entry)),targets:targets.filter(isChannel).map(c=>({id:c.id,label:cleanName(c.name)||c.id,private:c.visibility==='PRIVATE'})).sort(sort)};
}
async function checkSlackChannel(s){
  const c=(await stCall(s.st,'conversations.info',{channel:s.dm})).channel;
  check(c?.id===s.dm&&!c.is_mpim&&!c.is_im&&!c.is_ext_shared&&!c.is_pending_ext_shared&&
    c.is_private===s.source.private&&(!c.is_private||c.is_member===true)&&'#'+cleanName(c.name)===s.source.label,
    'Slack kanalına erişim veya kanal bilgisi değişti. Listeyi yenile.');
}
async function channelInfo(s,token){
  const j=await cuCall(token,rootOf(s)+'/'+s.target,'hedef kanal');
  const c=j.data??j;
  check(isChannel(c)&&c.id===s.target&&c.visibility===(s.source.private?'PRIVATE':'PUBLIC'),'Kanal türü veya gizliliği eşleşmedi.');
  check(!s.source.private||(!c.location?.id&&!c.location_id&&!c.parent_id),'Özel kanal için bağımsız bir ClickUp kanalı seç.');
  return c;
}
async function channelMembers(s,call){
  if(!s.source.private)return;
  const list=await clickPages(call,rootOf(s)+'/'+s.target+'/members','members');
  const ids=list.map(m=>String(m?.user_id??m?.user?.id??m?.id??m)).sort();
  check(JSON.stringify(ids)===JSON.stringify(s.ids),'Özel kanalın üye listeleri birebir eşleşmedi. Aktarım durdu.');
}
async function matchChannel(s,input){
  await mapMembers(s,false);
  await inspectChannel(s,input);
}
async function inspectChannel(s,input){
  check(cID(input.target),'Bir ClickUp kanalı seç.');
  s.target=input.target;
  await checkSlackChannel(s);
  const c=await channelInfo(s,s.ct);
  s.destination=cleanName(c.name)||s.target;
  await channelMembers(s,(p,l)=>cuCall(s.ct,p,l));
  s.recipients=[s.destination+' · '+(s.source.private?'Özel · '+s.ids.length+' üye':'Herkese açık')+' · '+s.target];
}

async function mapMembers(s,creating){
  await checkSlackChannel(s);
  const members=(s.source.private||creating)?new Set(await slackPages(s,'conversations.members',{channel:s.dm},'members')):null;
  if(s.source.private)check(members.has(s.uid),'Özel kanal üyeliği doğrulanamadı.');
  const users=await slackPages(s,'users.list',{},'members');
  const team=(await cuCall(s.ct,'v2/team','üye eşleştirme')).teams?.find(t=>String(t.id)===s.workspace);
  check(Array.isArray(team?.members),'ClickUp hesap listesi alınamadı.');
  const emails=new Map();
  for(const m of team.members){
    const email=mail(m.user?.email);
    if(email)emails.set(email,emails.has(email)?null:String(m.user.id));
  }
  const people={},accounts={},ids=[];
  for(const u of users){
    if(!/^[UW][A-Z0-9]+$/.test(u.id)||(members&&!members.has(u.id)))continue;
    if(u.is_bot||u.is_app_user||u.id==='USLACKBOT'){members?.delete(u.id);continue}
    const email=mail(u.profile?.email),id=emails.get(email);
    if(!u.deleted&&!u.is_stranger&&(!u.team_id||u.team_id===s.team)&&colleague(email,s)&&/^\d+$/.test(id)){
      check(!ids.includes(id),'Aynı ClickUp hesabıyla eşleşen birden fazla Slack hesabı var.');
      ids.push(id);accounts[u.id]={id,email};members?.delete(u.id);
    }
    people[u.id]=cleanName(u.profile?.real_name||u.real_name||u.profile?.display_name||u.name)||u.id;
  }
  check(!members?.size,'Kaynak kanaldaki '+(members?.size||0)+' kullanıcı eşleşmedi. Üyelikleri kontrol et.');
  if(creating&&!s.source.private&&!accounts[s.uid]){
    check(emails.get(s.email)===s.click,'Kanalı açan hesap doğrulanamadı.');
    accounts[s.uid]={id:s.click,email:s.email};ids.push(s.click);
  }
  check(accounts[s.uid]?.id===s.click&&accounts[s.uid].email===s.email,'Kendi hesap eşleşmen doğrulanamadı.');
  s.ids=ids.sort();s.accounts=accounts;s.source.people=people;
}
// One replaceable snapshot per volunteer. No OAuth token or Slack message is stored here.
async function privateIndex(s){
 const channels=await slackPages(s,'users.conversations',{user:s.uid,types:'private_channel',exclude_archived:'false'},'channels');
 const map=new Map();
 for(const c of channels){
  if(!/^[CG][A-Z0-9]+$/.test(c.id)||!c.name||c.is_private!==true||c.is_member===false||c.is_im||c.is_mpim||c.is_ext_shared||c.is_pending_ext_shared)continue;
  map.set(c.id,{id:c.id,label:'#'+cleanName(c.name),archived:!!c.is_archived});
 }
 return [...map.values()];
}
async function shareIndex(s,db){
 const data=await privateIndex(s);
 const body=JSON.stringify(data);
 check(enc.encode(body).length<1500000,'Liste tek kayıt için çok büyük.');
 await db.prepare('INSERT OR REPLACE INTO mc_index(space,actor,email,items,seen) VALUES(?,?,?,?,?)').bind(scopeOf(s),s.uid,s.email,body,now()).run();
 return {count:data.length};
}
async function inventory(s,env,rows){
 const records=await env.DB.prepare('SELECT actor,email,items,seen FROM mc_index WHERE space=? AND seen>? AND (actor=? OR ?=1) ORDER BY seen DESC').bind(scopeOf(s),now()-WEEK,s.uid,Number(admin(s,env))).all();
 const own=records.results.find(r=>r.actor===s.uid);
 const meta=own?{count:JSON.parse(own.items).length,seen:own.seen}:null;
 if(!admin(s,env))return {meta};
 let myIds=null;
 try{if(s.st)myIds=new Set((await privateIndex(s)).map(c=>c.id))}catch{}
 const groups=new Map();
 function entry(c,seen){
   if(!groups.has(c.id))groups.set(c.id,{label:c.label,seen,archived:!!c.archived,contacts:[],member:myIds?myIds.has(c.id):null,state:'none',ids:[]});
   return groups.get(c.id);
 }
 for(const r of records.results){
  if(!allowed(env,r.email))continue;
  for(const c of JSON.parse(r.items)){
   const e=entry(c,r.seen);
   if(!e.contacts.includes(r.email))e.contacts.push(r.email);
  }
 }
 for(const j of rows){
  if(!j.priv)continue;
  const e=entry({id:j.source,label:j.label},j.updated);
  e.ids.push(j.id);
  if(j.stage==='done')e.state='done';
  else if(j.active&&j.expiry>now()&&e.state!=='done')e.state='requested';
  else if(e.state==='none')e.state='closed';
 }
 return {meta,index:[...groups.values()].sort((a,b)=>a.label.localeCompare(b.label,'tr')),membershipKnown:!!myIds};
}
const vaultReady=env=>env.MIGRATION_KEY?.length>=32&&env.MIGRATION_KEY!==env.SESSION_SECRET;
const initializedDBs=new WeakSet();
async function init(db){
 if(initializedDBs.has(db))return;
 for(const sql of [
  ...oauthSchema,
  "CREATE TABLE IF NOT EXISTS mc_index(space TEXT,actor TEXT,email TEXT,items TEXT,seen INTEGER,PRIMARY KEY(space,actor))",
  "CREATE TABLE IF NOT EXISTS mc_create(space TEXT,source TEXT,stamp INTEGER,PRIMARY KEY(space,source))",
  "CREATE TABLE IF NOT EXISTS sent(k TEXT PRIMARY KEY,state TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS mc_jobs(id TEXT PRIMARY KEY,space TEXT NOT NULL,actor TEXT NOT NULL,source TEXT NOT NULL,label TEXT NOT NULL,priv INTEGER NOT NULL,secret TEXT,expiry INTEGER,cutoff TEXT,target TEXT,roster TEXT,stage TEXT,marker TEXT,flag TEXT,lease TEXT,until INTEGER,updated INTEGER)",
  "CREATE INDEX IF NOT EXISTS mc_space ON mc_jobs(space,actor)",
  "CREATE TABLE IF NOT EXISTS mc_queue(job TEXT,ts TEXT,parent TEXT,thread TEXT,state TEXT,PRIMARY KEY(job,ts))",
  "CREATE INDEX IF NOT EXISTS mc_next ON mc_queue(job,state,ts)",
  "CREATE INDEX IF NOT EXISTS mc_threads ON mc_queue(job,thread,ts)",
  "CREATE TABLE IF NOT EXISTS mc_author_scan(job TEXT PRIMARY KEY,complete INTEGER NOT NULL DEFAULT 0)",
  "CREATE TABLE IF NOT EXISTS mc_author_rows(job TEXT,ts TEXT,actor TEXT NOT NULL,label TEXT NOT NULL,email TEXT NOT NULL,PRIMARY KEY(job,ts))",
  "CREATE INDEX IF NOT EXISTS mc_author_actor ON mc_author_rows(job,actor,ts)",
  "CREATE TABLE IF NOT EXISTS mc_author_checks(job TEXT,actor TEXT,grant_id TEXT,PRIMARY KEY(job,actor))",
  "CREATE INDEX IF NOT EXISTS mc_grants ON mc_jobs(space,source,actor,expiry)"
 ])await db.prepare(sql).run();
 initializedDBs.add(db);
}
async function purge(db){
 await db.prepare('DELETE FROM mc_index WHERE seen<=?').bind(now()-WEEK).run();
 await db.prepare('DELETE FROM mc_create WHERE stamp<=?').bind(now()-300).run();
 await db.prepare("UPDATE mc_jobs SET secret=NULL,updated=?,flag=CASE WHEN stage='done' THEN flag ELSE 'Süre doldu' END,stage=CASE WHEN stage='done' THEN stage ELSE 'closed' END WHERE secret IS NOT NULL AND expiry<=?").bind(now(),now()).run();
 await db.prepare("DELETE FROM mc_queue WHERE job NOT IN (SELECT id FROM mc_jobs WHERE updated>=?)").bind(now()-7*86400).run();
 await db.prepare("DELETE FROM mc_author_rows WHERE job NOT IN (SELECT id FROM mc_jobs WHERE secret IS NOT NULL AND expiry>?)").bind(now()).run();
 await db.prepare("DELETE FROM mc_author_scan WHERE job NOT IN (SELECT id FROM mc_jobs WHERE secret IS NOT NULL AND expiry>?)").bind(now()).run();
 await db.prepare("DELETE FROM mc_author_checks WHERE job NOT IN (SELECT id FROM mc_jobs WHERE secret IS NOT NULL AND expiry>?)").bind(now()).run();
 await db.prepare("DELETE FROM mc_jobs WHERE secret IS NULL AND updated<?").bind(now()-7*86400).run();
}
async function vault(env,j,value){
 check(vaultReady(env),'MIGRATION_KEY ayrı bir Worker secret olarak tanımlanmalı.');
 const key=await keyFor({SESSION_SECRET:env.MIGRATION_KEY});
 const additionalData=enc.encode(JSON.stringify([env.APP_ORIGIN,j.space,j.id,j.actor,j.source,j.label,j.priv,j.expiry,j.cutoff]));
 if(value){
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const out=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData},key,enc.encode(JSON.stringify(value)));
  return btoa(String.fromCharCode(...iv,...new Uint8Array(out)));
 }
 const bytes=Uint8Array.from(atob(j.secret),c=>c.charCodeAt(0));
 return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12),additionalData},key,bytes.slice(12))));
}
const normalize=n=>String(n||'').trim().replace(/^#/,'').toLowerCase();
async function grant(s,env,input){
 check(input.approved===true&&s.source.channel===true&&s.canFiles,'Kanal ve dosya yetkisi gerekli.');
 await checkSlackChannel(s);
 const db=env.DB,space=scopeOf(s);
 const active=await db.prepare("SELECT id FROM mc_jobs WHERE space=? AND actor=? AND source=? AND secret IS NOT NULL AND expiry>?").bind(space,s.uid,s.dm,now()).first();
 if(active)return {id:active.id};
 const j={id:rand(),space,actor:s.uid,source:s.dm,label:s.source.label,priv:Number(s.source.private),expiry:now()+CHANNEL_SECONDS,cutoff:now()+'.000000'};
 const secret=await vault(env,j,{uid:s.uid,click:s.click,email:s.email,team:s.team,workspace:s.workspace,st:s.rot?null:s.st,rot:s.rot,ct:s.ct,canFiles:s.canFiles,allowCreate:input.allowCreate===true});
 const insert=db.prepare("INSERT INTO mc_jobs(id,space,actor,source,label,priv,secret,expiry,cutoff,stage,marker,flag,until,updated) VALUES(?,?,?,?,?,?,?,?,?,'scan','','İzin verildi',0,?)")
   .bind(j.id,j.space,j.actor,j.source,j.label,j.priv,secret,j.expiry,j.cutoff,now());
 if(s.rot){
   await db.batch([insert,db.prepare("INSERT INTO mc_slack_links(job,ref) VALUES(?,?)").bind(j.id,s.rot)]);
 }else await insert.run();
 return {id:j.id};
}
async function stats(db,id){
 const q=await db.prepare("SELECT COUNT(*) total,COALESCE(SUM(state='ok'),0) done,COALESCE(SUM(state='skip'),0) skipped,COALESCE(SUM(state='review'),0) review FROM mc_queue WHERE job=?").bind(id).first();
 return q;
}
// Only eligible, not-yet-delivered message authors participate in the gate.
const authorQuery=`WITH writers AS (
  SELECT r.job,r.actor,MAX(r.label) label,MAX(r.email) email,MAX(r.ts) last,COUNT(*) messages
  FROM mc_author_rows r JOIN mc_author_scan a ON a.job=r.job AND a.complete=1
  JOIN mc_jobs j ON j.id=r.job
  WHERE j.space=? AND (j.actor=? OR ?=1) AND j.secret IS NOT NULL AND j.expiry>?
    AND j.stage IN ('send','done') AND (? IS NULL OR j.id=?)
    AND (? IS NULL OR (j.lease=? AND j.until>?))
  GROUP BY r.job,r.actor
 ) SELECT w.*, (SELECT g.id FROM mc_jobs g WHERE g.space=j.space AND g.source=j.source AND g.actor=w.actor
   AND g.label=j.label AND g.priv=j.priv AND g.expiry>? AND g.cutoff>w.last AND g.secret IS NOT NULL
   AND (g.target IS NULL OR COALESCE(?,j.target) IS NULL OR g.target=COALESCE(?,j.target)) ORDER BY g.expiry DESC,g.id LIMIT 1) AS grant_id, (SELECT c.grant_id FROM mc_author_checks c WHERE c.job=w.job AND c.actor=w.actor) AS checked_id
 FROM writers w JOIN mc_jobs j ON j.id=w.job
 ORDER BY w.label,w.actor`;
function summarizeAuthors(rows,scanned,env){
 const authors=scanned?rows.map(r=>({name:r.label,allowed:!!r.grant_id&&allowed(env,r.email),messages:r.messages})):[];
 const authorized=authors.filter(a=>a.allowed).length;
 return {scanned,required:authors.length,authorized,ready:scanned&&authorized===authors.length,authors};
}
async function authorStatus(db,j,env){
 const scan=await db.prepare("SELECT complete FROM mc_author_scan WHERE job=?").bind(j.id).first();
 const scanned=scan?.complete===1&&['send','done'].includes(j.stage);
 const rows=scanned?(await db.prepare(authorQuery).bind(j.space,j.actor,0,now(),j.id,j.id,null,null,now(),now(),j.target??null,j.target??null).all()).results:[];
 return {...summarizeAuthors(rows,scanned,env),rows};
}
async function requireAuthors(db,j,env,verified=false){
 const status=await authorStatus(db,j,env);
 if(!status.scanned||!status.ready){
  const e=new Stop('Tüm mesaj yazarlarının geçerli kanal izni gerekli.');
  e.stage=status.scanned?'Yazar izinleri eksik · '+status.authorized+'/'+status.required:'Önce kanal geçmişini tara';
  e.rejected=true;throw e;
 }
 if(verified&&status.rows.some(r=>r.checked_id!==r.grant_id)){
  const e=new Stop('Yazar yetkisi değişti. Hesapları yeniden doğrula.');
  e.stage='Yazar izinleri değişti · tekrar doğrula';e.rejected=true;throw e;
 }
 return status;
}
async function authorWriteGuard(db,j,env,actor,grantID){
 const rows=(await db.prepare(authorQuery).bind(j.space,j.actor,0,now(),j.id,j.id,j.lease,j.lease,now(),now(),j.target??null,j.target??null).all()).results;
 if(!rows.length||rows.some(r=>!r.grant_id||r.checked_id!==r.grant_id||!allowed(env,r.email))||
    actor&&!rows.some(r=>r.actor===actor&&r.grant_id===grantID)){
  const e=new Stop('Yazar izni veya işlem durumu değişti.');e.stage='Yazar izinleri değişti · tekrar doğrula';e.rejected=true;throw e;
 }
}
async function board(s,env){
 const db=env.DB;
 const rows=await db.prepare("SELECT j.id,j.space,j.source,j.label,j.priv,j.expiry,j.flag,j.stage,j.actor,j.target,j.secret IS NOT NULL AS active,j.updated,COALESCE(a.complete,0) AS complete FROM mc_jobs j LEFT JOIN mc_author_scan a ON a.job=j.id WHERE j.space=? AND (j.actor=? OR ?=1) ORDER BY j.updated DESC").bind(scopeOf(s),s.uid,Number(admin(s,env))).all();
 const counts=await db.prepare("SELECT job,COUNT(*) total,SUM(state='ok') done,SUM(state='skip') skipped,SUM(state='review') review FROM mc_queue WHERE job IN (SELECT id FROM mc_jobs WHERE space=? AND (actor=? OR ?=1)) GROUP BY job").bind(scopeOf(s),s.uid,Number(admin(s,env))).all();
 const map=new Map(counts.results.map(x=>[x.job,x]));
 const isAdmin=admin(s,env);
 const authorRows=(await db.prepare(authorQuery).bind(scopeOf(s),s.uid,Number(isAdmin),now(),null,null,null,null,now(),now(),null,null).all()).results;
 const byJob=new Map();
 for(const r of authorRows){if(!byJob.has(r.job))byJob.set(r.job,[]);byJob.get(r.job).push(r)}
 const jobs=rows.results.map(j=>{
  const {actor,source,space,target,complete,...x}=j;
  const active=!!x.active&&x.expiry>now();
  const {authors,...summary}=summarizeAuthors(byJob.get(j.id)||[],active&&complete===1&&['send','done'].includes(j.stage),env);
  return {...x,...map.get(x.id),...summary,...(isAdmin?{authors}:{}),mine:actor===s.uid,active,flag:x.active&&x.expiry<=now()?'Süre doldu':x.flag};
 });
 return {...await inventory(s,env,rows.results),jobs,admin:isAdmin};
}
async function stopJob(s,env,input){
 const db=env.DB;
 if(input.action==='revoke'){
  await db.prepare("UPDATE mc_jobs SET secret=NULL,stage='closed',flag='İzin kaldırıldı',lease=NULL,updated=? WHERE space=? AND actor=? AND id=?").bind(now(),scopeOf(s),s.uid,input.id).run();
  for(const table of ['mc_queue','mc_author_rows','mc_author_scan','mc_author_checks'])
   await db.prepare("DELETE FROM "+table+" WHERE job=? AND EXISTS(SELECT id FROM mc_jobs WHERE id=? AND secret IS NULL AND actor=?)").bind(input.id,input.id,s.uid).run();
 }else{
  check(admin(s,env),'Yönetici yetkisi gerekli.');
  await db.prepare("UPDATE mc_jobs SET flag='Duraklatıldı',lease=NULL,until=0 WHERE id=? AND space=? AND secret IS NOT NULL AND stage!='done'").bind(input.id,scopeOf(s)).run();
 }
 return {ok:true};
}
async function assertLive(db,j){
 const live=await db.prepare("SELECT id FROM mc_jobs WHERE id=? AND lease=? AND expiry>? AND secret IS NOT NULL AND until>?").bind(j.id,j.lease,now(),now()).first();
 check(live,'Yetki veya işlem süresi doldu.');
}
async function targetFor(s,j,db,canCreate){
 const rows=await clickPages((p,l)=>cuCall(s.ct,p,l),rootOf(s),'channels','&channel_types=CHANNEL');
 const hits=rows.filter(c=>normalize(c.name)===normalize(j.label));
 const visibility=j.priv?'PRIVATE':'PUBLIC';
 if(hits.length===1&&isChannel(hits[0])&&hits[0].visibility===visibility)return hits[0].id;
 const fail=stage=>{const e=new Stop('Hedef');e.stage=stage;throw e};
 if(hits.length)fail('Hedef adı çakışıyor veya gizlilik farklı');
 if(!canCreate)fail('Otomatik açılış için yeni aktarım izni gerekli');
 const owner={center:2,team:s.team,dm:s.dm,workspace:s.workspace};
 const key=await hash(JSON.stringify(['route',owner]));
 if(await db.prepare('SELECT state FROM sent WHERE k=?').bind(key).first())fail('Önceki hedef görünmüyor. Yeni kanal açılmadı.');
 await mapMembers(s,true);
 const ids=s.ids.filter(id=>id!==s.click);
 if(ids.length>100)fail('100 üye sınırı aşıldı. Hedefi elle hazırla.');
 const lock=await db.prepare('INSERT OR IGNORE INTO mc_create(space,source,stamp) VALUES(?,?,?)').bind(j.space,j.source,now()).run();
 if(!lock.meta.changes)fail('Kanal açma isteği bekliyor. Listeyi yeniden kontrol et.');
 await s.guard();
 let result;
 try{result=await cuCall(s.ct,rootOf(s),'kanal oluşturma',{name:j.label.slice(1),visibility,user_ids:ids})}
 catch{fail('Kanal oluşturma doğrulanamadı. ClickUp’ı kontrol et.')}
 const c=result.data??result;
 if(!cID(c.id))fail('Yeni kanal kimliği doğrulanamadı');
 s.target=c.id;
 const confirmed=await channelInfo(s,s.ct);
 if(normalize(confirmed.name)!==normalize(j.label))fail('Yeni kanal adı doğrulanamadı');
 const roster=await clickPages((p,l)=>cuCall(s.ct,p,l),rootOf(s)+'/'+s.target+'/members','members');
 const users=roster.map(m=>String(m?.user_id??m?.user?.id??m?.id??m)).sort();
 if(JSON.stringify(users)!==JSON.stringify(s.ids))fail('Yeni kanalda üye eşleşmesi bekleniyor');
 return c.id;
}
async function enqueue(s,j,db,rows,parent){
 // Read only author metadata; the message body and attachment names never enter D1.
 const users=await slackPages(s,'users.list',{},'members');
 const people={},emails={},bots=new Set();
 for(const u of users){
  if(!slackUID(u.id))continue;
  if(u.is_bot||u.is_app_user||u.id==='USLACKBOT'){bots.add(u.id);continue}
  people[u.id]=cleanName(u.profile?.real_name||u.real_name||u.profile?.display_name||u.name)||u.id;
  emails[u.id]=mail(u.profile?.email);
 }
 for(const m of rows)if(slackUID(m.user)&&!bots.has(m.user)&&!Object.hasOwn(people,m.user))people[m.user]=m.user;
 s.source.people=people;
 const records=[],authors=[];
 const owner=ownerOf(s);
 const relevant=rows.filter(m=>stamp(m.ts)&&m.ts<j.cutoff&&m.ts!==parent);
 const keys=await Promise.all(relevant.map(m=>hash(JSON.stringify([owner,m.ts]))));
 const hits=keys.length?await db.prepare("SELECT k,state FROM sent WHERE k IN ("+keys.map(()=>'?').join(',')+")").bind(...keys).all():{results:[]};
 const known=new Map(hits.results.map(r=>[r.k,r.state]));
 const fingerprints=new Map(relevant.map((m,i)=>[m.ts,keys[i]]));
 for(const m of rows){
  check(stamp(m.ts),'Tarih okunamadı.');
  if(m.ts>=j.cutoff||m.ts===parent)continue;
  if(parent)check(m.thread_ts===parent,'Yanıt eşleşmedi.');
  const row=item(m,owner,s.source),old=known.get(fingerprints.get(m.ts)),plan=mediaPlan(row,old);
  const state=plan.complete?'ok':plan.skip?(old||row.missing?'review':'skip'):'new';
  records.push([m.ts,parent||((stamp(m.thread_ts)&&m.thread_ts!==m.ts)?m.thread_ts:''),!parent&&m.reply_count>0?'open':'',state]);
  if(state==='new')authors.push([m.ts,m.user,people[m.user]||m.user,emails[m.user]||'']);
 }
 // Insert metadata first. If a step is interrupted before queue insert, retry is idempotent.
 if(authors.length)await db.prepare("INSERT OR IGNORE INTO mc_author_rows(job,ts,actor,label,email) SELECT ?,json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]'),json_extract(value,'$[3]') FROM json_each(?) WHERE EXISTS (SELECT id FROM mc_jobs WHERE id=? AND lease=? AND secret IS NOT NULL)").bind(j.id,JSON.stringify(authors),j.id,j.lease).run();
 if(records.length)await db.prepare("INSERT OR IGNORE INTO mc_queue(job,ts,parent,thread,state) SELECT ?,json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]'),json_extract(value,'$[3]') FROM json_each(?) WHERE EXISTS (SELECT id FROM mc_jobs WHERE id=? AND lease=? AND secret IS NOT NULL)").bind(j.id,JSON.stringify(records),j.id,j.lease).run();
}
async function scan(s,j,db){
 const parent=j.stage==='threads'?(await db.prepare("SELECT ts FROM mc_queue WHERE job=? AND thread='open' ORDER BY ts LIMIT 1").bind(j.id).first())?.ts:'';
 if(j.stage==='threads'&&!parent){
  await db.prepare("UPDATE mc_author_scan SET complete=1 WHERE job=? AND EXISTS(SELECT id FROM mc_jobs WHERE id=? AND lease=? AND secret IS NOT NULL)").bind(j.id,j.id,j.lease).run();
  j.stage='send';j.marker='';return
 }
 const p={channel:s.dm,limit:50,latest:j.cutoff,inclusive:'false'};
 if(j.marker&&j.marker.startsWith('c:'))p.cursor=j.marker.slice(2);
 else if(j.marker){if(parent)p.oldest=j.marker;else p.latest=j.marker}
 if(parent)p.ts=parent;
 const h=await stCall(s.st,parent?'conversations.replies':'conversations.history',p);
 check(Array.isArray(h.messages),'Slack geçmişi okunamadı.');
 await enqueue(s,j,db,h.messages,parent);
 const cursor=h.response_metadata?.next_cursor;
 let next=cursor?'c:'+cursor:'';
 if(!next&&h.has_more){
  next=h.messages.filter(m=>m.ts!==parent).at(-1)?.ts;
  check(stamp(next),'Eksik sayfa.');
 }
 check(!next||next!==j.marker,'Sayfa ilerlemedi.');
 j.marker=next;
 if(!next&&parent)await db.prepare("UPDATE mc_queue SET thread='' WHERE job=? AND ts=?").bind(j.id,parent).run();
 else if(!next)j.stage='threads';
}
// A second participant can permit their own messages only for the same selected source.
// Keep the operator out of the read and send credentials, even for public channels.
async function channelAuthor(s,j,env,m){
 const acct=s.accounts[m.user];
 const fail=()=>{const e=new Stop('Yazarın kanal izni veya hesap eşleşmesi geçersiz.');e.stage='Yazarın izni veya hesabı doğrulanamadı';e.rejected=true;throw e};
 if(!acct||!allowed(env,acct.email))fail();
 const candidate=await env.DB.prepare("SELECT * FROM mc_jobs WHERE space=? AND source=? AND actor=? AND label=? AND priv=? AND expiry>? AND cutoff>? AND secret IS NOT NULL AND (target IS NULL OR ? IS NULL OR target=?) ORDER BY expiry DESC,id LIMIT 1")
  .bind(j.space,j.source,m.user,j.label,j.priv,now(),m.ts,j.target??null,j.target??null).first();
 if(!candidate)fail();
 const who=await vault(env,candidate);
 if(who.uid!==m.user||who.email!==acct.email||who.click!==acct.id||scopeOf(who)!==j.space||!who.canFiles)fail();
 if(who.rot)await hydrateSlack(env,who,candidate.id);
 const author={...s,rot:who.rot,uid:who.uid,click:who.click,ct:who.ct,email:who.email,st:who.st,canFiles:who.canFiles,requiredAuthor:m.user,grantID:candidate.id};
 await checkSlackChannel(author);
 const me=(await cuCall(author.ct,'v2/user','yazar doğrulama')).user;
 if(String(me?.id)!==author.click||mail(me?.email)!==author.email)fail();
 author.guard=async()=>{
  if(s.authorWrites)return authorWriteGuard(env.DB,j,env,m.user,candidate.id);
  await s.guard();
  const ok=await env.DB.prepare('SELECT id FROM mc_jobs WHERE id=? AND expiry>? AND secret IS NOT NULL AND cutoff>? AND (target IS NULL OR ? IS NULL OR target=?)').bind(candidate.id,now(),m.ts,j.target??null,j.target??null).first();
  if(!ok)fail();
 };
 return author;
}
// Validate one remaining OAuth identity per step, before target creation or message sending.
async function preflight(s,j,db,env,status){
 const valid=new Map(status.rows.map(r=>[r.actor,r.checked_id]));
 const pending=status.rows.find(r=>valid.get(r.actor)!==r.grant_id);
 if(!pending)return {done:true,count:status.required};
 await mapMembers(s,false);
 const fail=new Stop('Yazar hesabı doğrulanamadı.');
 fail.stage='Yazarın Slack veya ClickUp hesabı doğrulanamadı · '+pending.label;
 let author;
 try{author=await channelAuthor(s,j,env,{user:pending.actor,ts:pending.last});await author.guard()}
 catch(e){if(e.wait||e.stage)throw e;throw fail}
 if(author.grantID!==pending.grant_id)throw fail;
 await db.prepare("INSERT OR REPLACE INTO mc_author_checks(job,actor,grant_id) SELECT ?,?,? WHERE EXISTS(SELECT id FROM mc_jobs WHERE id=? AND lease=? AND secret IS NOT NULL)").bind(j.id,pending.actor,author.grantID,j.id,j.lease).run();
 return {done:false,count:status.rows.filter(r=>valid.get(r.actor)===r.grant_id).length+1};
}
async function deliver(s,j,db,env){
 const q=await db.prepare("SELECT ts,parent FROM mc_queue WHERE job=? AND state='new' ORDER BY ts LIMIT 1").bind(j.id).first();
 if(!q){j.stage='done';return}
 const h=q.parent?await stCall(s.st,'conversations.replies',{channel:s.dm,ts:q.parent,oldest:q.ts,latest:q.ts,inclusive:'true',limit:3}):
 await stCall(s.st,'conversations.history',{channel:s.dm,latest:q.ts,inclusive:'true',limit:1});
 const original=h.messages?.find(m=>m.ts===q.ts&&(!q.parent||m.thread_ts===q.parent));
 let state='skip';
 if(original){
  const scanned=await db.prepare('SELECT actor FROM mc_author_rows WHERE job=? AND ts=?').bind(j.id,q.ts).first();
  if(scanned?.actor!==original.user||!s.accounts[original.user]){
   const e=new Stop('Yazar veya hesap değişti.');e.stage='Kaynak yazarı veya hesabı değişti · yeniden tara';throw e;
  }
  const owner=ownerOf(s),row=item(original,owner,s.source);
  const key=await hash(JSON.stringify([owner,q.ts]));
  const old=await db.prepare('SELECT state FROM sent WHERE k=?').bind(key).first();
  const plan=mediaPlan(row,old?.state);
  if(plan.complete)state='ok';
  else if(!plan.skip){
   await assertLive(db,j);
   const actor=await channelAuthor(s,j,env,original);
   const result=await send(actor,{ts:q.ts,parent:q.parent,rev:await revision(s,owner,row,plan.only)},db);
   state=result.locked||result.pending||row.missing?'review':'ok';
  }else if(old||row.missing)state='review';
 }
 await db.prepare("UPDATE mc_queue SET state=? WHERE job=? AND ts=? AND EXISTS(SELECT id FROM mc_jobs WHERE id=? AND lease=?)").bind(state,j.id,q.ts,j.id,j.lease).run();
}
async function step(s,env,input){
 check(admin(s,env)&&input.confirmed===true&&['scan','send','rescan'].includes(input.mode),'Yönetici onayı ve işlem türü gerekli.');
 const db=env.DB,id=input.id,lease=rand(),scanning=input.mode!=='send';
 const lock=await db.prepare("UPDATE mc_jobs SET lease=?,until=? WHERE id=? AND space=? AND expiry>? AND secret IS NOT NULL AND stage IN ('scan','threads','send') AND until<=?").bind(lease,now()+240,id,scopeOf(s),now(),now()).run();
 check(lock.meta.changes===1,'İşlem başka bir sekmede, bitmiş veya yetki süresi dolmuş. Listeyi yenile.');
 const j=await db.prepare('SELECT * FROM mc_jobs WHERE id=? AND lease=?').bind(id,lease).first();
 check(j,'İşlem durduruldu.');
 let flag='Yetki veya erişim kontrolü gerekli',halt=false,wait=0;
 try{
  const x=await vault(env,j);
  check(x.uid===j.actor&&allowed(env,x.email)&&scopeOf(x)===j.space,'Erişim kapatıldı.');
  if(x.rot)await hydrateSlack(env,x,j.id);
  x.source={channel:true,id:j.source,label:j.label,private:!!j.priv};x.dm=j.source;x.session=rand();
  x.guard=()=>assertLive(db,j);
  const me=(await cuCall(x.ct,'v2/user','hesap doğrulama')).user;
  check(String(me?.id)===x.click&&mail(me?.email)===x.email,'Hesap eşleşmedi.');
  await checkSlackChannel(x);
  await assertLive(db,j);
  if(scanning){
   const marker=await db.prepare('SELECT complete FROM mc_author_scan WHERE job=?').bind(j.id).first();
   // v2.3 queues did not track authors. Rebuild only this job's metadata; preserve global receipts and pinned destination.
   if(!marker||input.mode==='rescan'){
    await db.prepare("DELETE FROM mc_author_scan WHERE job=? AND EXISTS(SELECT id FROM mc_jobs WHERE id=? AND lease=?)").bind(j.id,j.id,j.lease).run();
    await db.prepare("DELETE FROM mc_queue WHERE job=? AND EXISTS(SELECT id FROM mc_jobs WHERE id=? AND lease=?)").bind(j.id,j.id,j.lease).run();
    await db.prepare("DELETE FROM mc_author_rows WHERE job=? AND EXISTS(SELECT id FROM mc_jobs WHERE id=? AND lease=?)").bind(j.id,j.id,j.lease).run();
    await db.prepare("DELETE FROM mc_author_checks WHERE job=? AND EXISTS(SELECT id FROM mc_jobs WHERE id=? AND lease=?)").bind(j.id,j.id,j.lease).run();
    // Persist the reset before marking the new scan as initialized.
    const reset=await db.prepare("UPDATE mc_jobs SET stage='scan',marker='' WHERE id=? AND lease=? AND secret IS NOT NULL").bind(j.id,j.lease).run();
    check(reset.meta.changes===1,'Tarama durduruldu.');
    j.stage='scan';j.marker='';
    await db.prepare("INSERT INTO mc_author_scan(job,complete) SELECT ?,0 WHERE EXISTS(SELECT id FROM mc_jobs WHERE id=? AND lease=? AND secret IS NOT NULL)").bind(j.id,j.id,j.lease).run();
   }
   flag='Tarama durdu · Slack erişimini ve API sınırlarını kontrol et';
   if(j.stage!=='send')await scan(x,j,db);
   halt=j.stage==='send';
   flag=({scan:'Geçmiş taranıyor',threads:'Yanıtlar taranıyor',send:'Tarama tamamlandı · yazar izinlerini kontrol et'})[j.stage];
  }else{
   // Gate on the server, before target creation, before every delivery, and again just before a POST.
   const permissions=await requireAuthors(db,j,env);
   x.guard=async()=>{
    await assertLive(db,j);
    await requireAuthors(db,j,env);
   };
   flag='Yazar hesapları doğrulanıyor';
   const verified=await preflight(x,j,db,env,permissions);
   if(!verified.done){
    flag='Yazar hesapları doğrulanıyor · '+verified.count+'/'+permissions.required;
   }else if(!(await db.prepare("SELECT ts FROM mc_queue WHERE job=? AND state='new' LIMIT 1").bind(j.id).first())){
    j.stage='done';flag='Tarama ve aktarım bitti';
   }else{
   x.guard=async()=>{await assertLive(db,j);await requireAuthors(db,j,env,true)};
   const target=j.target||await targetFor(x,j,db,input.create===true&&x.allowCreate===true);
   flag='Hedef veya üyelik kontrolü gerekli';
   await matchChannel(x,{target});
   check(normalize(x.destination)===normalize(j.label),'Kanal adı değişti.');
   const roster=await hash(JSON.stringify([j.source,target,j.priv,j.priv?x.ids:[]]));
   check(!j.roster||j.roster===roster,'Üyeler değişti.');
   j.target=target;j.roster=roster;
   await assertLive(db,j);
   const fresh=await requireAuthors(db,j,env);
   x.guard=async()=>{await assertLive(db,j);await requireAuthors(db,j,env)};
   const rechecked=await preflight(x,j,db,env,fresh);
   if(!rechecked.done){flag='Yazar hesapları yeniden doğrulanıyor · '+rechecked.count+'/'+fresh.required;}
   else{
   x.authorWrites=true;
   x.guard=()=>authorWriteGuard(db,j,env);
   flag='Aktarım durdu · erişimi ve API sınırlarını kontrol et';
   await deliver(x,j,db,env);
   flag=j.stage==='done'?'Tarama ve aktarım bitti':'Aktarılıyor';
   }
   }
  }
 }catch(e){
  if(e.wait){wait=Math.min(3600,Math.ceil(e.wait));flag='API kotası bekleniyor'}
  else {halt=true;if(e.stage)flag=e.stage;else if(e.rotation)flag=e.message}
 }
 const result=await db.prepare("UPDATE mc_jobs SET target=?,roster=?,stage=?,marker=?,flag=?,updated=?,lease=NULL,until=? WHERE id=? AND lease=? AND secret IS NOT NULL").bind(j.target,j.roster,j.stage,j.marker,flag,now(),wait?now()+wait:0,id,lease).run();
 check(result.meta.changes===1,'İşlem durduruldu.');
 return {flag,wait,halt:halt||j.stage==='done',...await stats(db,id)};
}

export default {
 async scheduled(event,env){
  const db=env.DB;
  await init(db);await initDM(db);await purge(db);
  await db.prepare('DELETE FROM mc_dm_grants WHERE expires<=?').bind(now()).run();
  await db.prepare('DELETE FROM mc_login WHERE expires<=?').bind(now()).run();
  await cleanupOAuth(db);
 },
 async fetch(req,env){
  const url=new URL(req.url),p=url.pathname,nonce=rand();
  const brand=branding(env);
  const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff',
    'Referrer-Policy':'no-referrer','X-Frame-Options':'DENY',
    'Content-Security-Policy':"default-src 'none'; img-src data: "+brand.origin+"; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+"'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"};
  const json=(j,status=200)=>Response.json(j,{status,headers});
  const back=()=>new Response(null,{status:303,headers:{...headers,Location:'/'}});
  const callback=req.method==='GET' && ['/callback/slack','/callback/clickup'].includes(p);
  let phase='Ayarlar';
  let session;
  try{
   cfg(env);
   check(url.protocol==='https:' && url.origin===env.APP_ORIGIN,'APP_ORIGIN ayarını kontrol et. Sonda / kullanma.');
   if(req.method==='GET'&&p==='/'&&!url.search)
    return new Response(page(nonce,brand),{headers:{...headers,'Content-Type':'text/html;charset=UTF-8'}});
   const s=await openCookie(req,env);
   session=s;
   if(callback){
    phase=p.endsWith('/slack')?'Slack OAuth':'ClickUp OAuth';
    const fresh=await exchange(env,s,p.split('/')[2],url.searchParams);
    if(fresh.ct){
      fresh.login=rand();
      await recordLogin(env.DB,fresh);
      if(s.rotation)await storeRotation(env,fresh,s.rotation);
      if(s.dmConsent===consentVersion)try{await grantDM(env,fresh)}catch{fresh.error='DM yazar izni kaydedilemedi. İzni tekrar ver.'}
    }
    if(fresh.ct&&s.inventory===true){
      try{await init(env.DB);await shareIndex({...fresh,st:s.st},env.DB)}
      catch{fresh.error='Kanal adları paylaşılamadı. Takip sekmesinden yeniden deneyebilirsin.'}
    }
    phase+=' • Oturum kaydı';
    headers['Set-Cookie']=await seal(env,fresh);return back();
   }
   if(req.method!=='POST'||!['/api','/pilot'].includes(p)||url.search||req.headers.get('Origin')!==url.origin||
      req.headers.get('Content-Type')!=='application/json'||Number(req.headers.get('Content-Length')||0)>8192)
     return json({error:'İstek reddedildi.'},403);
   const text=await req.text();check(text.length<=8192,'İstek çok uzun.');
   const input=JSON.parse(text),action=input.action;
   phase='Oturum';
   if(action==='logout'){
     if(s.login){
       // A 2.6 grant was explicitly scoped to its old login. Respect that promise.
       if(s.sessionVersion!==2)await revokeDM(env.DB,s);
       await env.DB.prepare('DELETE FROM mc_login WHERE space=? AND actor=? AND login=?').bind(scopeOf(s),s.uid,s.login).run();
       if(s.rot)await cleanupOAuth(env.DB).catch(()=>{});
     }
     headers['Set-Cookie']=clearCookie;return json({ok:true})
   }
   if(s.sessionVersion===2){
     const live=await env.DB.prepare('SELECT 1 AS ok FROM mc_login WHERE space=? AND actor=? AND login=? AND expires>?').bind(scopeOf(s),s.uid,s.login,now()).first();
     if(!live){
       headers['Set-Cookie']=clearCookie;
       if(action==='status')return json({slack:false,ready:false,dmPermission:false,vault:vaultReady(env)});
       return json({error:'Oturum kapatıldı. Yeniden bağlan.'},401);
     }
   }
   const {team,workspace}=spaces(env);
   const auth=(s.st||s.rot) && s.team===team && allowed(env,s.email);
   const ready=!!(auth && s.ct && s.workspace===workspace && s.session);
   if(action==='status'){
     let dmExpires=null,dmUnknown=false,legacyDM=false;
     if(ready&&s.login)try{
       await initDM(env.DB);
       const grant=await env.DB.prepare('SELECT expires,login FROM mc_dm_grants WHERE space=? AND actor=? AND expires>?').bind(scopeOf(s),s.uid,now()).first();
       dmExpires=grant?.expires??null;legacyDM=!!grant&&!grant.login.startsWith('dm-');
     }catch{dmUnknown=true}
     const dmPermission=!!dmExpires;
     return json({dmPermission,dmExpires,dmUnknown,legacyDM,sessionExpires:ready?s.exp:null,vault:vaultReady(env),admin:!!ready&&admin(s,env),slack:!!auth,ready,inventory:!!s.inventory,email:auth?s.email:'',message:s.error||(auth&&!s.canFiles?canRead:''),workspace:ready?s.name:''});
   }
   if(action==='slack'||action==='clickup'){
     check(action==='slack'||(auth&&!ready),'Önce Slack hesabını bağla.');
     if(action==='clickup'&&input.dmConsent===true)check(input.consentVersion===consentVersion,'Yeni izin süresi için sayfayı yenile.');
     const state=rand(),until=now()+600;
     const old=action==='slack'?{inventory:input.inventory===true}:{inventory:input.inventory===true,dmConsent:input.dmConsent===true&&input.consentVersion===consentVersion?consentVersion:null,uid:s.uid,st:s.st,rotation:s.rotation,canFiles:s.canFiles,groups:s.groups,groupRead:s.groupRead,email:s.email,team};
     headers['Set-Cookie']=await seal(env,{...old,provider:action,state,until,exp:until});
     return json({url:authURL(env,action,state)});
   }
   check(ready,'Oturum süresi doldu. Yeniden bağlan ve aynı aralığı önizle.');
   if(action==='verifyGrant'){
     phase='İzin doğrulama';
     return json(await verifyOwnGrant(env,s,input.id));
   }
   if(action==='grantDM'||action==='revokeDM'){
     check(input.approved===true,'DM yazar iznini açıkça onayla.');
     if(action==='grantDM'){checkConsent(input);await grantDM(env,s)}else await revokeDM(env.DB,s,true);
     return json({ok:true,dmPermission:action==='grantDM'});
   }
   if(s.rot&&['listDMs','shareIndex','channels','grant','preview','send','checkImage','confirmImage'].includes(action))await hydrateSlack(env,s);
   if(action==='listDMs'){
     phase='Slack sohbetleri';
     return json(await listDMs(s,env,input.batch));
   }
   if(['shareIndex','dropIndex'].includes(action)){
     await init(env.DB);
     check(input.approved===true,'Önce paylaşım seçimini onayla.');
     if(action==='dropIndex'){
       await env.DB.prepare('DELETE FROM mc_index WHERE space=? AND actor=?').bind(scopeOf(s),s.uid).run();
       return json({ok:true});
     }
     return json(await shareIndex(s,env.DB));
   }
   if(['channels','grant','board','revoke','pause','step'].includes(action)){
     phase='Kanal yönetimi';
     if(!['board','revoke'].includes(action))check(vaultReady(env),'Kanal işlemleri için ayrı bir MIGRATION_KEY secret ekle.');
     await init(env.DB);
     if(action==='channels')return json(await channels(s));
     if(action==='grant'){
       checkConsent(input);
       await chooseSource(s,input);
       return json(await grant(s,env,input));
     }
     if(action==='board'){
       await purge(env.DB);
       if(s.rot&&admin(s,env))try{await hydrateSlack(env,s)}catch{s.st=null}
       return json(await board(s,env))
     }
     check(typeof input.id==='string'&&/^[0-9a-f]{32}$/.test(input.id),'Geçersiz kayıt.');
     if(action==='step'){
       try{return json(await step(s,env,input))}
       catch(e){throw new Stop('İşlem sürüyor, tamamlandı ya da izin kapandı. Paneli yenile.')}
     }
     const result=await stopJob(s,env,input);
     if(action==='revoke')await cleanupOAuth(env.DB).catch(()=>{});
     return json(result);
   }
   await chooseSource(s,input);
   check(!s.source.channel,'Kanal içeriği kullanıcı ekranına gönderilmez.');
   if(s.source.group){
     const access=groupAccess(s,env);
     check(access.history,access.note);
   }
   phase='Alıcı eşleştirme';
   await resolveTarget(s);
   if(action==='send'&&!s.source.self)check(input.share===true,'Ortak DM onayı gerekli.');
   if(action==='preview'){
     phase='Önizleme ve D1 kontrolü';
     if(!input.before)await env.DB.prepare('CREATE TABLE IF NOT EXISTS sent(k TEXT PRIMARY KEY, state TEXT NOT NULL)').run();
     return json(await preview(s,input,env.DB));
   }
   if((action==='checkImage'||action==='confirmImage')&&s.dm){
     phase='Ek kaydı';
     return json(await reviewImage(s,env.DB,input));
   }
   check(action==='send' && s.dm,'Önce önizle.');
   phase='Aktarım ve D1 kontrolü';
   return json(await send(s,input,env.DB,env));
  }catch(e){
   const error=e instanceof Stop?e.message:phase+' • Beklenmeyen hata. [WORKER]';
   if(callback&&url.origin===env.APP_ORIGIN&&env.SESSION_SECRET?.length>=32){
     const keep=p==='/callback/clickup' && session?.provider==='clickup' &&
        session.state && session.state===url.searchParams.get('state') && session.until>now() &&
        session.st && session.team===spaces(env).team && allowed(env,session.email);
     const saved=keep?{uid:session.uid,team:session.team,email:session.email,st:session.st,rotation:session.rotation,canFiles:session.canFiles,groups:session.groups,groupRead:session.groupRead,exp:session.exp}:{exp:now()+180};
     headers['Set-Cookie']=await seal(env,{...saved,error});return back();
   }
   return json({error,wait:e.wait||0},e.wait?429:400);
  }
 }
};
function page(nonce,brand){return `<!doctype html>
<html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${brand.name} · Slack → ClickUp</title>
<style nonce="${nonce}">
:root{--ink:#1e243e;--muted:#606780;--line:#e2e5ef;--accent:${brand.accent};--on:${brand.ink};--faint:#f3f2fe;--green:#117563;--bg:#f6f7fd;--shadow:0 2px 4px #28235d04,0 12px 40px #2b24540a}
*{box-sizing:border-box}body{margin:0;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;color:var(--ink);background:var(--bg);-webkit-font-smoothing:antialiased}
#shell{min-height:100vh;background:radial-gradient(ellipse 42% 420px at 29% 13%,#e3f5f7a3,transparent),radial-gradient(ellipse 43% 480px at 74% 8%,#ede6ffb5,transparent)}
button,input,select{font:inherit;color:inherit}button{cursor:pointer;border:1px solid transparent;font-weight:650;font-size:14px;line-height:1.4;background:var(--accent);color:var(--on);border-radius:11px;min-height:40px;padding:10px 16px;transition:box-shadow .18s,transform .18s,background-color .18s;overflow-wrap:anywhere}
button:hover:not(:disabled){box-shadow:0 4px 14px #3131541a;transform:translateY(-1px);filter:brightness(.98)}
button:active:not(:disabled){transform:translateY(1px)}button:disabled{cursor:default;background:#f0f1f7;color:#74798e}
button.light,#refresh,#clear,#logout,#stop{border-color:var(--line);background:#fff;color:#3d4362}
button.danger{background:#fff5f5;color:#ab334b;border-color:#f8dce2}button:focus-visible,input:focus-visible,summary:focus-visible,select:focus-visible,article:focus-visible{outline:3px solid #9e97f6;outline-offset:3px}
.bar{border-bottom:1px solid var(--line);background:#fff}
.barinner,.wordmark,.toolbar,.whoLine,.miniRoute,.provider,.appIcon,.route,.bubble,.linked{display:flex;align-items:center}
.barinner{max-width:1110px;padding:13px 26px;min-height:70px;margin:auto;justify-content:space-between;gap:16px}
.wordmark{gap:9px;min-width:0;font-size:21px;color:#183e52;letter-spacing:-.04em}
#companyLogo{max-width:140px;height:41px;object-fit:contain;flex:none}#companyName{font-weight:760;overflow-wrap:anywhere}
#productName{padding-left:16px;margin-left:9px;border-left:1px solid #dbdeec;font-size:14px;font-weight:580;letter-spacing:-.012em;color:#595f76}
.toolbar{gap:14px;flex:none}.version{font:12px ui-monospace,monospace;color:#71758c}#logout{min-height:34px;padding:6px 12px;font-size:13px}
main{max-width:780px;margin:auto;padding:0 22px 42px}#shell[data-state=ready] main{max-width:1010px;padding-top:28px}
.hero{text-align:center;position:relative;isolation:isolate;padding:44px 0 26px}
.hero:before{content:"";position:absolute;z-index:-1;inset:0 0 12%;background:radial-gradient(#8d96ba56 .9px,transparent 1.1px) center/18px 18px;mask-image:radial-gradient(ellipse 50% 62% at 50% 34%,black,transparent)}
.route{justify-content:center;margin:0 0 20px}
.appIcon{height:74px;width:74px;border-radius:22px;justify-content:center;background:#fff;border:1px solid #e6e6f3;box-shadow:0 12px 30px -8px #6964c735,0 2px 5px #3339670c}
.appIcon img{width:42px;height:42px}.flight{position:relative;width:156px;display:grid;place-items:center}.flight>svg{width:100%;display:block}
.bubble{position:absolute;border:1px solid #e3dbfc;border-radius:12px;background:white;width:35px;height:35px;justify-content:center;box-shadow:0 3px 7px #5251cb14;animation:glide 4.8s ease-in-out infinite;color:#6248dd}
.bubble svg{width:19px;height:19px}
@keyframes glide{0%,23%,92%,100%{transform:translateX(0)}46%{transform:translateX(46px);opacity:1}51%{transform:translateX(50px);opacity:0}52%{transform:translateX(-50px);opacity:0}62%{opacity:1}}
@keyframes enter{from{opacity:0;transform:translateY(5px)}to{opacity:1;transform:translateY(0)}}
@keyframes pass{0%{background-position:85% 0}100%{background-position:0% 0}}
@keyframes arrive{0%{box-shadow:0 0 0 0 #1aa88939}100%{box-shadow:0 0 0 8px #1aa88900}}
h1,h2,p{margin:0}h1{font-size:clamp(31px,5.8vw,45px);letter-spacing:-.05em;line-height:1.15;font-weight:760}h1 em{font-style:normal;color:#5941ce;color:color-mix(in srgb,var(--accent) 82%,#161731)}
h2{font-size:20px;line-height:1.35;letter-spacing:-.028em;font-weight:720}p,small,#who,aside{color:var(--muted)}small{font-size:13px}.hero p{margin:9px auto 0;font-size:16px}
section{padding:26px 30px;border:1px solid var(--line);border-radius:22px;background:white;box-shadow:var(--shadow);animation:enter .35s ease-out}
.whoLine{justify-content:space-between;gap:16px;flex-wrap:wrap}#who{font-size:14px;margin-top:5px;overflow-wrap:anywhere}
.connections{display:grid;gap:10px;margin-top:22px}.provider{gap:14px;padding:16px 18px;border:1px solid #e1e3ef;border-radius:15px;min-height:78px}
.provider>img,.miniRoute img{height:29px;width:29px;flex:none}.provider small,.provider strong{display:block}.provider strong{font-size:16px;letter-spacing:-.01em}.provider button,.actions{margin-left:auto}.actions{display:grid;gap:6px;justify-items:end}
#connectOnly{padding:6px 10px;min-height:30px;border:none;color:#545972;font-size:13px;text-decoration:underline;text-underline-offset:3px}
#shell[data-state=start] #sourceCard,#shell[data-state=slack] #destCard{border-color:#d3d0f6;box-shadow:0 0 0 3px #edeafd77}
#shell[data-state=slack] #slack,.linked{color:var(--green);background:#e6f8f1;font-size:13px;border-radius:40px;padding:5px 11px;min-height:26px;animation:arrive .55s ease-out}
#shell[data-state=start] #clickup{background:#f3f4f9;color:#75798d}
#dmConsentNote{font-size:13px;margin-top:17px}#dmConsentNote strong,#optin strong{color:#373c57}
details{margin-top:8px}summary{cursor:pointer;color:#484e75;font-weight:630;min-height:24px}details p{margin:7px 0}
#optin{display:flex;align-items:flex-start;gap:11px;border-top:1px solid var(--line);margin-top:16px;padding-top:15px;font-size:14px;cursor:pointer}
#optin span span{display:block;color:#626780;font-size:13px;margin-top:3px}#optin small{color:#676681;margin-left:6px;font-size:12px}
input[type=checkbox]{accent-color:var(--accent);height:17px;width:17px;margin:2px 0 0;flex:none;cursor:pointer}
aside{text-align:center;font-size:13px;line-height:1.6;padding:17px 12px 0}#shell:not([data-state=ready]) .afterLogin{display:none}
.miniRoute{gap:11px;color:#7b829f}.miniRoute img{height:23px;width:23px}.linked{gap:6px;font-weight:650}.linked:before{content:"";width:7px;height:7px;border-radius:100%;background:#1aa889}
.times{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin:18px 0 10px}
.times>div{background:#f6f7fb;border-radius:12px;padding:13px 16px;display:grid;gap:5px;font-variant-numeric:tabular-nums}
.times b{color:#656c87;font-weight:570;font-size:13px}.times strong,.times span{font-weight:650;font-size:14px}
.times div[data-live=yes]{background:#edf9f5;color:#156853}.times div[data-live=yes] b{color:#307163}#grantNote{display:block}
.row{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:12px}
#dmConsentControls button,#jobs button,#privateRows button{font-size:13px;min-height:36px;padding:8px 13px}
.workspace{margin-top:18px;padding-top:17px}
#tabs{display:flex;gap:6px;background:#f3f4fa;padding:5px;border-radius:14px}
#tabs button{flex:1;display:flex;align-items:center;justify-content:center;gap:8px;padding:10px 8px;color:#565d7a;background:transparent}
#tabs button svg{width:18px;height:18px}
#tabs button[aria-pressed=true]{color:#43349f;background:#fff;box-shadow:0 2px 5px #37345c14}
#boardView,#channelsView,#range,#review{padding-top:22px;animation:enter .26s ease-out}
#center p,#range p{margin:6px 0 12px;font-size:14px}
.shareBox{padding:18px 20px;margin-bottom:22px;border-radius:14px;border:1px solid #e2e3f3;background:linear-gradient(112deg,#f8f8ff,#f5f8fd)}
.shareBox strong{font-size:16px}#privateBoard{padding-bottom:20px;border-bottom:1px solid var(--line);margin-bottom:22px}
#boardLabel{margin-right:auto}#metrics,#target{font-size:14px;color:#3a446f;background:#f1f4fd;padding:13px 16px;border-radius:12px;margin-top:12px}
#metrics:empty,#hint:empty,#target:empty{display:none}
#catalog,#jobs,#privateRows,#rows{max-height:520px;overflow-y:auto;margin:14px 0;scrollbar-width:thin}
#privateRows{max-height:360px}#counts{margin-top:15px;font-size:14px;color:#4a5578}
#privateRows article,#jobs article{padding:16px 4px;overflow-wrap:anywhere;border-bottom:1px solid var(--line)}
#jobs small,#privateRows small,#myIndex,#hint{display:block;margin-top:6px}#jobs article:last-child,#privateRows article:last-child{border-bottom:0}
#privateRows button{margin-top:8px}#jobs .shareBox{margin:15px 0 0}#jobs:empty{margin:0}
.tag{float:right;font-size:12px;color:#434a60;background:#f0f1f5;padding:4px 10px;border-radius:20px;margin-left:7px;font-weight:640}
.tag.none{background:#fff5df;color:#845815}.tag.requested{background:#edeaff;color:#57429c}.tag.done{background:#e2f7ef;color:#126b58}
input[type=search],input[type=number],select{background:#fff;border:1px solid #d5d9e8;border-radius:10px;padding:11px 13px;min-width:0;font-size:14px;max-width:100%}
#query{width:100%;margin-top:12px}#findPrivate,#source,#limit,#dmSearch{flex:1;min-width:150px}#count{max-width:130px}
#catalog label,article label,.row label,#tools label{display:flex;align-items:center;gap:10px;overflow-wrap:anywhere;font-weight:600;font-size:14px}
#catalog label{padding:15px 7px;border-bottom:1px solid var(--line);cursor:pointer}#catalog small{margin-left:auto;text-align:right;font-weight:420}
#catalog label:has(input:checked),#rows article:has(input:checked){background:#f5f3ff}
#dmFilters{display:flex;align-items:center;flex-wrap:wrap;gap:7px;margin-bottom:22px}#dmFilters button{background:#f3f4f9;color:#485374;border-radius:12px;padding:9px 13px}
#dmFilters button[aria-pressed=true]{background:#283450;color:#fff}
#range>small{display:block;margin-top:10px}#range>label{font-weight:650;font-size:14px}#target{margin-bottom:17px;overflow-wrap:anywhere}
#groupNote:not(:empty),article.waiting{background:#fff7e7;color:#755316;border-radius:12px;padding:12px;margin:12px 0}
#rows article{border:1px solid var(--line);padding:16px;margin-bottom:10px;border-radius:15px;transition:background .2s;overflow-wrap:anywhere}
#rows article small{display:block;margin-top:8px}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f5f6fb;border-radius:4px 13px 13px;padding:11px 15px;font:inherit;max-height:225px;overflow:auto;margin:9px 0 0 27px}
progress{appearance:none;display:block;accent-color:var(--accent);background:#eeeff7;border:0;width:100%;height:7px;border-radius:9px;overflow:hidden;margin:11px 0}
progress::-webkit-progress-bar{background:#eeeff7}progress::-webkit-progress-value{background:var(--accent);border-radius:8px;transition:width .24s ease-out}
progress:indeterminate::-webkit-progress-bar{background:linear-gradient(90deg,#edeefb 25%,#aea3ee 50%,#edeefb 75%);background-size:250% 100%;animation:pass 1.25s infinite}
#status:not(:empty),#notice:not(:empty),#checkResult:not(:empty){border:1px solid #d0eee5;border-radius:11px;background:#effbf7;color:#176451;font-size:14px;font-weight:540;padding:12px 15px;overflow-wrap:anywhere;margin-top:14px;animation:enter .2s ease-out}
#status.err:not(:empty),#notice.err:not(:empty),#checkResult.err:not(:empty){border-color:#f5d6dc;color:#9b2b40;background:#fff4f6}
@media(max-width:650px){
 .barinner{padding:12px 16px;min-height:60px;gap:8px}.wordmark{font-size:18px;gap:6px}#productName{display:none}.toolbar{gap:6px}.toolbar:has(#logout:not([hidden])) .version{display:none}
 #companyLogo{height:34px;max-width:95px}main{padding:0 13px 30px}#shell[data-state=ready] main{padding-top:14px}section{padding:18px 16px;border-radius:18px}
 .hero{padding:30px 0 21px}.hero p{font-size:14px;max-width:310px}.appIcon{width:56px;height:56px;border-radius:17px}.appIcon img{width:32px;height:32px}.flight{width:120px}.route{margin-bottom:15px}
 .provider{flex-wrap:wrap;gap:10px;padding:13px 14px}.provider>img{width:25px;height:25px}.provider>button,.provider .actions,.provider .actions button{width:100%}
 #shell[data-state=slack] #slack{width:auto}.provider small{font-size:12px}
 .times{grid-template-columns:1fr;gap:6px}.times>div{padding:12px}.times strong,.times span{font-size:13px}
 #tabs button{font-size:13px;flex-direction:column;gap:4px;padding:7px 3px;line-height:1.23}#tabs button svg{width:16px;height:16px}
 .shareBox{padding:15px}.row button{flex:auto;padding:10px 12px}#dmFilters button{flex:auto;font-size:13px;padding:8px}
 #catalog label{flex-wrap:wrap}#catalog small{flex-basis:100%;text-align:left;margin-left:27px}
 input[type=search],input[type=number],select{font-size:16px;width:100%}#count{max-width:none}#findPrivate,#source,#dmSearch{flex-basis:100%}
 pre{margin-left:0}h2{font-size:18px}aside{font-size:12px}#who{font-size:13px}
}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important;transform:none!important}}
[hidden]{display:none!important}
</style></head><body>
<div id="shell" data-state="start">
<header class="bar"><div class="barinner">
<div class="wordmark"><img id="companyLogo" ${brand.logo?'src="'+brand.logo+'"':'hidden'} alt="" referrerpolicy="no-referrer"><strong id="companyName">${brand.name}</strong><span id="productName" ${brand.name==='Migration Center'?'hidden':''}>Migration Center</span></div>
<div class="toolbar"><span class="version">v2.8.0</span><button id="logout" hidden>Çıkış</button></div>
</div></header>
<main>
<div class="hero" id="intro">
<div class="route" aria-hidden="true">
<div class="appIcon"><img src="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMjQgMTI0Ij4KPGcgZmlsbD0iIzM2QzVGMCI+PHJlY3QgeT0iMzIiIHdpZHRoPSI1OSIgaGVpZ2h0PSIyNyIgcng9IjEzLjUiLz48cGF0aCBkPSJNNTkgMjdINDUuNUExMy41IDEzLjUgMCAxIDEgNTkgMTMuNVoiLz48L2c+CjxnIGZpbGw9IiMyRUI2N0QiIHRyYW5zZm9ybT0icm90YXRlKDkwIDYyIDYyKSI+PHJlY3QgeT0iMzIiIHdpZHRoPSI1OSIgaGVpZ2h0PSIyNyIgcng9IjEzLjUiLz48cGF0aCBkPSJNNTkgMjdINDUuNUExMy41IDEzLjUgMCAxIDEgNTkgMTMuNVoiLz48L2c+CjxnIGZpbGw9IiNFQ0IyMkUiIHRyYW5zZm9ybT0icm90YXRlKDE4MCA2MiA2MikiPjxyZWN0IHk9IjMyIiB3aWR0aD0iNTkiIGhlaWdodD0iMjciIHJ4PSIxMy41Ii8+PHBhdGggZD0iTTU5IDI3SDQ1LjVBMTMuNSAxMy41IDAgMSAxIDU5IDEzLjVaIi8+PC9nPgo8ZyBmaWxsPSIjRTAxRTVBIiB0cmFuc2Zvcm09InJvdGF0ZSgyNzAgNjIgNjIpIj48cmVjdCB5PSIzMiIgd2lkdGg9IjU5IiBoZWlnaHQ9IjI3IiByeD0iMTMuNSIvPjxwYXRoIGQ9Ik01OSAyN0g0NS41QTEzLjUgMTMuNSAwIDEgMSA1OSAxMy41WiIvPjwvZz48L3N2Zz4K" alt=""></div>
<div class="flight"><svg viewBox="0 0 168 68" fill="none"><path d="M0 34C56 34 44 6 84 6S112 34 168 34" stroke="#c2b4ee" stroke-dasharray="3 5"/><path d="M0 34C56 34 44 62 84 62S112 34 168 34" stroke="#9edfdc" stroke-dasharray="3 5"/><path d="M0 34H162" stroke="#b8bbd6" stroke-width="1.8" stroke-dasharray="3 4"/><path d="m156 29 6 5-6 5" stroke="#9991ca" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
<span class="bubble"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H9l-5 3v-4a3 3 0 0 1-1-2V7a3 3 0 0 1 3-3Z"/><path d="M8 9h8m-8 4h5"/></svg></span></div>
<div class="appIcon"><img src="data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iNjQiIGhlaWdodD0iNjQiIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj4KPHBhdGggZmlsbC1ydWxlPSJldmVub2RkIiBjbGlwLXJ1bGU9ImV2ZW5vZGQiIGQ9Ik02LjQzODI4IDUwLjIwOTVDNS44MTE3NiA0OS40NDU2IDUuOTQ4ODIgNDguMzIxMiA2LjcxOTE4IDQ3LjcwMjdMMTQuMDE2OSA0MS44NDMzQzE0LjY1MzUgNDEuMzMyMiAxNS41ODQxIDQxLjQ0NzYgMTYuMTAzMiA0Mi4wNzc3QzIxLjA2IDQ4LjA5NTYgMjYuMzIgNTAuODgxNSAzMi4xNDIgNTAuODgxNUMzNy45MjM4IDUwLjg4MTUgNDMuMDQwMyA0OC4xMzUgNDcuNzgwMSA0Mi4xODM5QzQ4LjI4ODggNDEuNTQ1MiA0OS4yMTcyIDQxLjQxMzEgNDkuODYyOSA0MS45MTI5TDU3LjI2MDQgNDcuNjM3N0M1OC4wNDE1IDQ4LjI0MjIgNTguMTk4OSA0OS4zNjM3IDU3LjU4NTUgNTAuMTM3OUM1MC41Nzc1IDU4Ljk4MzkgNDEuOTk3MSA2My42NDQ2IDMyLjE0MiA2My42NDQ2QzIyLjMxNTYgNjMuNjQ0NiAxMy42NTg2IDU5LjAxMyA2LjQzODI4IDUwLjIwOTVaIiBmaWxsPSJ1cmwoI3BhaW50MF9saW5lYXJfOF81NjkpIi8+CjxwYXRoIGZpbGwtcnVsZT0iZXZlbm9kZCIgY2xpcC1ydWxlPSJldmVub2RkIiBkPSJNMzIuNDk1MyAxNy4xODA0QzMyLjIyMDIgMTYuOTM2OCAzMS44MDY3IDE2LjkzNjcgMzEuNTMxNCAxNy4xODAxTDE1LjY2MyAzMS4yMTE2QzE1LjA1NjQgMzEuNzQ4IDE0LjEyODUgMzEuNjg1NyAxMy41OTkgMzEuMDczMUw3LjQwOTg2IDIzLjkxMjJDNi44ODc3NCAyMy4zMDgyIDYuOTUwMTkgMjIuMzk2MSA3LjU0OTc5IDIxLjg2ODhMMzEuMDUyNyAxLjIwMDYyQzMxLjYwMjEgMC43MTc1MDMgMzIuNDI0OCAwLjcxNzYxMSAzMi45NzQxIDEuMjAwODhMNTYuNDgyMiAyMS44ODQ3QzU3LjA4MjIgMjIuNDEyNSA1Ny4xNDM5IDIzLjMyNTYgNTYuNjIwNSAyMy45Mjk0TDUwLjQxNjQgMzEuMDg2NkM0OS44ODYyIDMxLjY5ODIgNDguOTU4OSAzMS43NTk0IDQ4LjM1MyAzMS4yMjI5TDMyLjQ5NTMgMTcuMTgwNFoiIGZpbGw9InVybCgjcGFpbnQxX2xpbmVhcl84XzU2OSkiLz4KPGRlZnM+CjxsaW5lYXJHcmFkaWVudCBpZD0icGFpbnQwX2xpbmVhcl84XzU2OSIgeDE9IjUuMzMzNSIgeTE9IjMyLjE2MjQiIHgyPSI1OC42NjUzIiB5Mj0iMzIuMTYyNCIgZ3JhZGllbnRVbml0cz0idXNlclNwYWNlT25Vc2UiPgo8c3RvcCBvZmZzZXQ9IjAuMjI1OTYyIiBzdG9wLWNvbG9yPSIjNjY0N0YwIi8+CjxzdG9wIG9mZnNldD0iMC43OTMyNjkiIHN0b3AtY29sb3I9IiMwMDkxRkYiLz4KPC9saW5lYXJHcmFkaWVudD4KPGxpbmVhckdyYWRpZW50IGlkPSJwYWludDFfbGluZWFyXzhfNTY5IiB4MT0iNS4zMzM1IiB5MT0iMzEuNjQ0NyIgeDI9IjU4LjY2NTMiIHkyPSIzMS42NDQ3IiBncmFkaWVudFVuaXRzPSJ1c2VyU3BhY2VPblVzZSI+CjxzdG9wIHN0b3AtY29sb3I9IiNGRjAyRjAiLz4KPHN0b3Agb2Zmc2V0PSIwLjc3ODg0NiIgc3RvcC1jb2xvcj0iI0Y3NjgwOCIvPgo8L2xpbmVhckdyYWRpZW50Pgo8L2RlZnM+Cjwvc3ZnPgo=" alt=""></div>
</div>
<h1>Slack’ten <em>ClickUp’a</em></h1>
<p>Kanallarını ve özel mesajlarını ekleriyle birlikte taşı.</p></div>
<section class="account">
<div class="whoLine"><div><h2 id="accountTitle">Hesaplarını bağla</h2><div id="who" data-domain="${brand.domain}">İki hesapta da aynı şirket e-postanı kullan.</div></div>
<div class="miniRoute" id="connected" hidden><img src="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMjQgMTI0Ij4KPGcgZmlsbD0iIzM2QzVGMCI+PHJlY3QgeT0iMzIiIHdpZHRoPSI1OSIgaGVpZ2h0PSIyNyIgcng9IjEzLjUiLz48cGF0aCBkPSJNNTkgMjdINDUuNUExMy41IDEzLjUgMCAxIDEgNTkgMTMuNVoiLz48L2c+CjxnIGZpbGw9IiMyRUI2N0QiIHRyYW5zZm9ybT0icm90YXRlKDkwIDYyIDYyKSI+PHJlY3QgeT0iMzIiIHdpZHRoPSI1OSIgaGVpZ2h0PSIyNyIgcng9IjEzLjUiLz48cGF0aCBkPSJNNTkgMjdINDUuNUExMy41IDEzLjUgMCAxIDEgNTkgMTMuNVoiLz48L2c+CjxnIGZpbGw9IiNFQ0IyMkUiIHRyYW5zZm9ybT0icm90YXRlKDE4MCA2MiA2MikiPjxyZWN0IHk9IjMyIiB3aWR0aD0iNTkiIGhlaWdodD0iMjciIHJ4PSIxMy41Ii8+PHBhdGggZD0iTTU5IDI3SDQ1LjVBMTMuNSAxMy41IDAgMSAxIDU5IDEzLjVaIi8+PC9nPgo8ZyBmaWxsPSIjRTAxRTVBIiB0cmFuc2Zvcm09InJvdGF0ZSgyNzAgNjIgNjIpIj48cmVjdCB5PSIzMiIgd2lkdGg9IjU5IiBoZWlnaHQ9IjI3IiByeD0iMTMuNSIvPjxwYXRoIGQ9Ik01OSAyN0g0NS41QTEzLjUgMTMuNSAwIDEgMSA1OSAxMy41WiIvPjwvZz48L3N2Zz4K" alt="Slack"><span>→</span><img src="data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iNjQiIGhlaWdodD0iNjQiIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj4KPHBhdGggZmlsbC1ydWxlPSJldmVub2RkIiBjbGlwLXJ1bGU9ImV2ZW5vZGQiIGQ9Ik02LjQzODI4IDUwLjIwOTVDNS44MTE3NiA0OS40NDU2IDUuOTQ4ODIgNDguMzIxMiA2LjcxOTE4IDQ3LjcwMjdMMTQuMDE2OSA0MS44NDMzQzE0LjY1MzUgNDEuMzMyMiAxNS41ODQxIDQxLjQ0NzYgMTYuMTAzMiA0Mi4wNzc3QzIxLjA2IDQ4LjA5NTYgMjYuMzIgNTAuODgxNSAzMi4xNDIgNTAuODgxNUMzNy45MjM4IDUwLjg4MTUgNDMuMDQwMyA0OC4xMzUgNDcuNzgwMSA0Mi4xODM5QzQ4LjI4ODggNDEuNTQ1MiA0OS4yMTcyIDQxLjQxMzEgNDkuODYyOSA0MS45MTI5TDU3LjI2MDQgNDcuNjM3N0M1OC4wNDE1IDQ4LjI0MjIgNTguMTk4OSA0OS4zNjM3IDU3LjU4NTUgNTAuMTM3OUM1MC41Nzc1IDU4Ljk4MzkgNDEuOTk3MSA2My42NDQ2IDMyLjE0MiA2My42NDQ2QzIyLjMxNTYgNjMuNjQ0NiAxMy42NTg2IDU5LjAxMyA2LjQzODI4IDUwLjIwOTVaIiBmaWxsPSJ1cmwoI3BhaW50MF9saW5lYXJfOF81NjkpIi8+CjxwYXRoIGZpbGwtcnVsZT0iZXZlbm9kZCIgY2xpcC1ydWxlPSJldmVub2RkIiBkPSJNMzIuNDk1MyAxNy4xODA0QzMyLjIyMDIgMTYuOTM2OCAzMS44MDY3IDE2LjkzNjcgMzEuNTMxNCAxNy4xODAxTDE1LjY2MyAzMS4yMTE2QzE1LjA1NjQgMzEuNzQ4IDE0LjEyODUgMzEuNjg1NyAxMy41OTkgMzEuMDczMUw3LjQwOTg2IDIzLjkxMjJDNi44ODc3NCAyMy4zMDgyIDYuOTUwMTkgMjIuMzk2MSA3LjU0OTc5IDIxLjg2ODhMMzEuMDUyNyAxLjIwMDYyQzMxLjYwMjEgMC43MTc1MDMgMzIuNDI0OCAwLjcxNzYxMSAzMi45NzQxIDEuMjAwODhMNTYuNDgyMiAyMS44ODQ3QzU3LjA4MjIgMjIuNDEyNSA1Ny4xNDM5IDIzLjMyNTYgNTYuNjIwNSAyMy45Mjk0TDUwLjQxNjQgMzEuMDg2NkM0OS44ODYyIDMxLjY5ODIgNDguOTU4OSAzMS43NTk0IDQ4LjM1MyAzMS4yMjI5TDMyLjQ5NTMgMTcuMTgwNFoiIGZpbGw9InVybCgjcGFpbnQxX2xpbmVhcl84XzU2OSkiLz4KPGRlZnM+CjxsaW5lYXJHcmFkaWVudCBpZD0icGFpbnQwX2xpbmVhcl84XzU2OSIgeDE9IjUuMzMzNSIgeTE9IjMyLjE2MjQiIHgyPSI1OC42NjUzIiB5Mj0iMzIuMTYyNCIgZ3JhZGllbnRVbml0cz0idXNlclNwYWNlT25Vc2UiPgo8c3RvcCBvZmZzZXQ9IjAuMjI1OTYyIiBzdG9wLWNvbG9yPSIjNjY0N0YwIi8+CjxzdG9wIG9mZnNldD0iMC43OTMyNjkiIHN0b3AtY29sb3I9IiMwMDkxRkYiLz4KPC9saW5lYXJHcmFkaWVudD4KPGxpbmVhckdyYWRpZW50IGlkPSJwYWludDFfbGluZWFyXzhfNTY5IiB4MT0iNS4zMzM1IiB5MT0iMzEuNjQ0NyIgeDI9IjU4LjY2NTMiIHkyPSIzMS42NDQ3IiBncmFkaWVudFVuaXRzPSJ1c2VyU3BhY2VPblVzZSI+CjxzdG9wIHN0b3AtY29sb3I9IiNGRjAyRjAiLz4KPHN0b3Agb2Zmc2V0PSIwLjc3ODg0NiIgc3RvcC1jb2xvcj0iI0Y3NjgwOCIvPgo8L2xpbmVhckdyYWRpZW50Pgo8L2RlZnM+Cjwvc3ZnPgo=" alt="ClickUp"><span class="linked">Bağlı</span></div></div>
<div class="connections" id="connections">
<div class="provider" id="sourceCard"><img src="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMjQgMTI0Ij4KPGcgZmlsbD0iIzM2QzVGMCI+PHJlY3QgeT0iMzIiIHdpZHRoPSI1OSIgaGVpZ2h0PSIyNyIgcng9IjEzLjUiLz48cGF0aCBkPSJNNTkgMjdINDUuNUExMy41IDEzLjUgMCAxIDEgNTkgMTMuNVoiLz48L2c+CjxnIGZpbGw9IiMyRUI2N0QiIHRyYW5zZm9ybT0icm90YXRlKDkwIDYyIDYyKSI+PHJlY3QgeT0iMzIiIHdpZHRoPSI1OSIgaGVpZ2h0PSIyNyIgcng9IjEzLjUiLz48cGF0aCBkPSJNNTkgMjdINDUuNUExMy41IDEzLjUgMCAxIDEgNTkgMTMuNVoiLz48L2c+CjxnIGZpbGw9IiNFQ0IyMkUiIHRyYW5zZm9ybT0icm90YXRlKDE4MCA2MiA2MikiPjxyZWN0IHk9IjMyIiB3aWR0aD0iNTkiIGhlaWdodD0iMjciIHJ4PSIxMy41Ii8+PHBhdGggZD0iTTU5IDI3SDQ1LjVBMTMuNSAxMy41IDAgMSAxIDU5IDEzLjVaIi8+PC9nPgo8ZyBmaWxsPSIjRTAxRTVBIiB0cmFuc2Zvcm09InJvdGF0ZSgyNzAgNjIgNjIpIj48cmVjdCB5PSIzMiIgd2lkdGg9IjU5IiBoZWlnaHQ9IjI3IiByeD0iMTMuNSIvPjxwYXRoIGQ9Ik01OSAyN0g0NS41QTEzLjUgMTMuNSAwIDEgMSA1OSAxMy41WiIvPjwvZz48L3N2Zz4K" alt=""><div><strong>Slack</strong><small id="slackCaption">Kaynak hesap</small></div><button id="slack" disabled>Slack’i bağla</button></div>
<div class="provider" id="destCard"><img src="data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iNjQiIGhlaWdodD0iNjQiIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj4KPHBhdGggZmlsbC1ydWxlPSJldmVub2RkIiBjbGlwLXJ1bGU9ImV2ZW5vZGQiIGQ9Ik02LjQzODI4IDUwLjIwOTVDNS44MTE3NiA0OS40NDU2IDUuOTQ4ODIgNDguMzIxMiA2LjcxOTE4IDQ3LjcwMjdMMTQuMDE2OSA0MS44NDMzQzE0LjY1MzUgNDEuMzMyMiAxNS41ODQxIDQxLjQ0NzYgMTYuMTAzMiA0Mi4wNzc3QzIxLjA2IDQ4LjA5NTYgMjYuMzIgNTAuODgxNSAzMi4xNDIgNTAuODgxNUMzNy45MjM4IDUwLjg4MTUgNDMuMDQwMyA0OC4xMzUgNDcuNzgwMSA0Mi4xODM5QzQ4LjI4ODggNDEuNTQ1MiA0OS4yMTcyIDQxLjQxMzEgNDkuODYyOSA0MS45MTI5TDU3LjI2MDQgNDcuNjM3N0M1OC4wNDE1IDQ4LjI0MjIgNTguMTk4OSA0OS4zNjM3IDU3LjU4NTUgNTAuMTM3OUM1MC41Nzc1IDU4Ljk4MzkgNDEuOTk3MSA2My42NDQ2IDMyLjE0MiA2My42NDQ2QzIyLjMxNTYgNjMuNjQ0NiAxMy42NTg2IDU5LjAxMyA2LjQzODI4IDUwLjIwOTVaIiBmaWxsPSJ1cmwoI3BhaW50MF9saW5lYXJfOF81NjkpIi8+CjxwYXRoIGZpbGwtcnVsZT0iZXZlbm9kZCIgY2xpcC1ydWxlPSJldmVub2RkIiBkPSJNMzIuNDk1MyAxNy4xODA0QzMyLjIyMDIgMTYuOTM2OCAzMS44MDY3IDE2LjkzNjcgMzEuNTMxNCAxNy4xODAxTDE1LjY2MyAzMS4yMTE2QzE1LjA1NjQgMzEuNzQ4IDE0LjEyODUgMzEuNjg1NyAxMy41OTkgMzEuMDczMUw3LjQwOTg2IDIzLjkxMjJDNi44ODc3NCAyMy4zMDgyIDYuOTUwMTkgMjIuMzk2MSA3LjU0OTc5IDIxLjg2ODhMMzEuMDUyNyAxLjIwMDYyQzMxLjYwMjEgMC43MTc1MDMgMzIuNDI0OCAwLjcxNzYxMSAzMi45NzQxIDEuMjAwODhMNTYuNDgyMiAyMS44ODQ3QzU3LjA4MjIgMjIuNDEyNSA1Ny4xNDM5IDIzLjMyNTYgNTYuNjIwNSAyMy45Mjk0TDUwLjQxNjQgMzEuMDg2NkM0OS44ODYyIDMxLjY5ODIgNDguOTU4OSAzMS43NTk0IDQ4LjM1MyAzMS4yMjI5TDMyLjQ5NTMgMTcuMTgwNFoiIGZpbGw9InVybCgjcGFpbnQxX2xpbmVhcl84XzU2OSkiLz4KPGRlZnM+CjxsaW5lYXJHcmFkaWVudCBpZD0icGFpbnQwX2xpbmVhcl84XzU2OSIgeDE9IjUuMzMzNSIgeTE9IjMyLjE2MjQiIHgyPSI1OC42NjUzIiB5Mj0iMzIuMTYyNCIgZ3JhZGllbnRVbml0cz0idXNlclNwYWNlT25Vc2UiPgo8c3RvcCBvZmZzZXQ9IjAuMjI1OTYyIiBzdG9wLWNvbG9yPSIjNjY0N0YwIi8+CjxzdG9wIG9mZnNldD0iMC43OTMyNjkiIHN0b3AtY29sb3I9IiMwMDkxRkYiLz4KPC9saW5lYXJHcmFkaWVudD4KPGxpbmVhckdyYWRpZW50IGlkPSJwYWludDFfbGluZWFyXzhfNTY5IiB4MT0iNS4zMzM1IiB5MT0iMzEuNjQ0NyIgeDI9IjU4LjY2NTMiIHkyPSIzMS42NDQ3IiBncmFkaWVudFVuaXRzPSJ1c2VyU3BhY2VPblVzZSI+CjxzdG9wIHN0b3AtY29sb3I9IiNGRjAyRjAiLz4KPHN0b3Agb2Zmc2V0PSIwLjc3ODg0NiIgc3RvcC1jb2xvcj0iI0Y3NjgwOCIvPgo8L2xpbmVhckdyYWRpZW50Pgo8L2RlZnM+Cjwvc3ZnPgo=" alt=""><div><strong>ClickUp</strong><small id="clickCaption">Hedef hesap</small></div>
<div class="actions"><button id="clickup" disabled>ClickUp’ı bağla ve 7 günlük DM izni ver</button><button id="connectOnly" class="light" hidden>Yalnızca ClickUp’ı bağla</button></div></div>
</div>
<div id="dmConsentNote">
<p><strong>DM izni isteğe bağlı.</strong> İzin verirsen aynı birebir veya grup sohbetindeki kişiler, senin yazdığın mesajları senin ClickUp hesabından aktarabilir. İzin 7 gün sürer ve çıkış yaptığında devam eder.</p>
<details><summary>İzin kapsamı ve gizlilik</summary><p>ClickUp erişimin bu süre boyunca şifreli saklanır. İzni istediğin zaman kaldırabilirsin. Tekrar giriş yapmak süreyi uzatmaz. Bağlantı kurmak aktarım başlatmaz ve yöneticilere özel mesajlarını göstermez.</p></details>
</div>
<label id="optin" hidden><input type="checkbox" id="catalogConsent"><span><strong>Özel kanal listemi paylaş</strong> <small>İsteğe bağlı</small><span>Dahili özel kanallarımın adları, arşiv durumu ve iş e-postam 7 gün yöneticilerle paylaşılsın. Mesajlar ve dosyalar dahil değildir.</span></span></label>
<div id="accessTimes" hidden aria-live="polite"><div class="times"><div><b>Giriş oturumu</b><strong id="sessionStatus"></strong></div><div id="dmTimeBox"><b>DM yazar izni</b><span id="dmConsentStatus"></span></div></div><small id="grantNote"></small></div>
<div class="row" id="dmConsentControls" hidden><button id="allowDM" hidden>7 günlük DM izni ver</button><button id="verifyDM" class="light" hidden>DM iznini doğrula</button><button id="revokeDM" class="danger" hidden>DM yazar iznini kaldır</button></div>
<div role="status" id="checkResult" aria-live="polite"></div>
</section>
<section class="workspace" id="workArea" hidden>
<div id="center" hidden>
<nav id="tabs" aria-label="İşlem türü"><button id="showBoard" aria-pressed="true"><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linejoin="round" stroke-linecap="round"><path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z"/></svg>Takip</button><button id="showChannels" aria-pressed="false"><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linejoin="round" stroke-linecap="round"><path d="M10 3 6 21M18 3l-4 18M4 8h17M3 16h17"/></svg>Kanal izni ver</button><button id="showDM" aria-pressed="false"><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linejoin="round" stroke-linecap="round"><path d="M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-6 3V6a2 2 0 0 1 2-2Z M8 9h8M8 13h4"/></svg>DM aktar</button></nav>
<div id="boardView"><div class="shareBox">
<strong>Özel kanal listem</strong>
<p>Yalnızca dahili özel kanallarının adlarını, arşiv durumunu ve iş e-postanı yöneticilerle 7 gün paylaş. DM’ler, mesajlar ve dosyalar dahil edilmez. Aktarım için ayrıca kanal izni vermen gerekir.</p>
<div class="row"><button id="publishIndex" class="light">Listeyi paylaş</button><button id="dropIndex" class="danger" hidden>Paylaşımı kaldır</button></div>
<small id="myIndex"></small>
</div>
<div id="privateBoard" hidden>
<h2>Özel kanal takibi</h2>
<p>Üyelerin paylaştığı listeler ve izin kayıtları birleştirilir. Kanallar Slack kimliğine göre tekilleştirilir. Üyelik bilgin yenileme anına aittir.</p>
<div class="row"><input type="search" id="findPrivate" aria-label="Kanal veya kişi ara" placeholder="Kanal veya kişi ara"><select id="filterState" aria-label="Talep durumu"><option value="any">Tüm durumlar</option><option value="none">Talep edilmedi</option><option value="requested">Aktarım istendi</option><option value="closed">İzin kapalı</option><option value="done">İşlem bitti</option></select></div>
<div class="row"><label><input type="checkbox" id="outside"> Üyesi olmadığım kanallar</label></div>
<small id="memberWarning"></small><div id="counts"></div><div id="privateRows"></div>
</div>

<div class="row"><h2 id="boardLabel">Kanal aktarımları</h2><button id="reload" class="light">Yenile</button></div>
<div id="metrics">İzin kayıtları yükleniyor…</div>
<div id="jobs"></div>
</div>
<div id="channelsView" hidden>
<h2>Aktarılabilecek kanalları seç</h2>
<p>İzin her kanal için 7 gün sürer. Sadece onay anına kadar yazılan mesajları ve ekleri kapsar. Çıkış yapmak izni kaldırmaz.</p>
<details><summary>Kanal erişimi ve gönderim koşulları</summary><p>Yöneticiler seçtiğin Slack kanallarının adını, gizlilik durumunu ve ilerlemeyi görür. Yalnızca aynı adlı ve aynı gizlilikteki ClickUp kanalına aktarım başlatabilirler. Hedef yoksa senin hesabınla yeni bir kanal açılabilir. Özel kanalda kullanıcılar da eşleşmelidir.</p>
<p>Uygulama, Slack ve ClickUp erişimini 7 gün boyunca şifreli saklar. Takip sekmesinden iznini dilediğin zaman kaldırabilirsin. İzin verdiğin kanalda yönetici geçmişi tarayıp yalnızca aktarılacak mesajların yazar adlarını ve izin durumunu görür. Tüm gerekli yazarlar aynı kanal için izin verince gönderim başlar. Mesajların yalnızca kendi hesabından gönderilir. Özgün ad ve tarih metinde yer alır. Bildirim gidebilir.</p></details>
<input type="search" id="query" aria-label="Kanal ara" placeholder="Kanal ara">
<div id="catalog"></div>
<button id="approve" disabled>İzin ver</button>
</div>
<div role="status" aria-live="polite" id="notice"></div>
</div>

<div id="range" hidden>
<div id="dmFilters" role="group" aria-label="Sohbet türü">
<button type="button" id="dmAll" aria-pressed="true">Tümü</button>
<button type="button" id="dmDirect" aria-pressed="false">Birebir</button>
<button type="button" id="dmGroup" aria-pressed="false">Grup DM’leri</button>
<input id="dmSearch" type="search" placeholder="Katılımcı ara" aria-label="Katılımcı ara">
</div>
<label for="source">Slack sohbeti</label>
<div class="row"><select id="source" disabled><option value="">Kendime mesajlar</option></select>
<button id="refresh" type="button">Listeyi yenile</button></div>
<progress id="dmProgress" hidden aria-label="Sohbetler yükleniyor"></progress>
<small>İzin göstergesi diğer katılımcıların aktif DM yazar izinlerine dayanır. Her mesaj gerçek yazarının hesabından gider. İzni olmayan yazara ait mesajlar seçilemez; kendi mesajlarını aktarabilirsin. İzin geldikten sonra listeyi yenile ve tekrar önizle.</small>
<small id="hint"  role="status"></small>
<small id="groupNote" role="status"></small>
<div id="target"></div>
<label for="limit">Mesaj aralığı</label>
<div class="row">
<select id="limit"><option value="3">Son 3 mesaj</option><option value="5">Son 5 mesaj</option><option value="100">Son 100 mesaj</option><option value="custom">Özel sayı</option><option value="all">En baştan tümü</option></select>
<input hidden id="count" aria-label="Son kaç mesaj" type="number" step="1" min="1" value="25">
<button id="preview">Önizle</button><button id="stop" hidden>Durdur</button>
</div><small>Slack’e yüklenen her dosya türü desteklenir. PNG, JPEG, GIF ve WebP mesaj içinde görünür. Diğer dosyalar indirilebilir ek olarak gider. Dosya başına 20 MiB ve mesaj başına 10 ek sınırı vardır. Seçilen ana mesajların yanıtları da alınır. Harici bağlantılardaki dosyalar taşınmaz.</small>
</div>
<div role="status" id="status" aria-live="polite"></div>
<div id="review" hidden>
<div id="tools"><label><input type="checkbox" id="all"> Uygun mesajların tümünü seç</label></div>
<div id="rows"></div>
<div class="row"><button disabled id="send">Mesaj seç</button><button id="clear">Önizlemeyi kapat</button></div>
</div>
</section>
<aside>Oturum ve izinler 7 gün geçerlidir. <span class="afterLogin">Kanal aktarımı sürerken bu sekmeyi açık tut. </span>İçerik Cloudflare üzerinden geçer.</aside>
</main></div><script nonce="${nonce}">
const el=id=>document.getElementById(id);
const brandImage=el('companyLogo');
brandImage.onerror=()=>{brandImage.hidden=true};
if(brandImage.complete&&!brandImage.naturalWidth)brandImage.hidden=true;
const consentVersion='${consentVersion}';
const localTime=seconds=>new Date(seconds*1000).toLocaleString('tr-TR',{timeZone:'Europe/Istanbul'})+' TSİ';
let expiryTimer;
function paintAccess(j){
 clearTimeout(expiryTimer);
 el('accessTimes').hidden=!j.ready;
 el('dmConsentControls').hidden=!j.ready;
 el('allowDM').hidden=!j.ready||j.dmPermission||j.dmUnknown||!j.vault;
 el('verifyDM').hidden=!j.ready||!j.dmPermission||!j.vault;
 el('revokeDM').hidden=!j.ready||(!j.dmPermission&&!j.dmUnknown);
 if(!j.ready)return;
 el('grantNote').textContent=j.legacyDM?'Önceki DM izni eski oturuma bağlı. 7 günlük izin için mevcut DM iznini kaldırıp yeniden onayla.':'Çıkış yalnızca oturumu kapatır. Her aktarım izni kendi bitiş saatine kadar geçerlidir. Tekrar giriş yapmak süreyi uzatmaz.';
 el('dmTimeBox').dataset.live=j.dmPermission&&!j.dmUnknown&&j.vault?'yes':'no';
 el('sessionStatus').textContent=localTime(j.sessionExpires);
 el('dmConsentStatus').textContent=j.dmUnknown?'DM izni şu anda kontrol edilemiyor. Sayfayı yenile.':j.dmPermission?localTime(j.dmExpires)+(j.vault?'':' · Erişim anahtarı kullanılamıyor'):j.vault?'DM yazar izni kapalı':'DM yazar izni için MIGRATION_KEY gerekli.';
 const until=Math.min(j.sessionExpires,j.dmExpires||j.sessionExpires);
 expiryTimer=setTimeout(async()=>{
  try{
   const fresh=await api({action:'status'});
   if(!fresh.ready||fresh.email!==j.email){location.replace('/');return}
   paintAccess(fresh);
  }catch{el('dmConsentStatus').textContent='İzin durumunu görmek için sayfayı yenile.'}
 },Math.max(3000,until*1000-Date.now()+1000));
}
let items=[],busy=false,stop=false,recipients='';
const accountMessage=(s,bad=false)=>{el('checkResult').textContent=s;el('checkResult').className=bad?'err':''};
const message=(s,bad=false)=>{
 if(el('workArea').hidden)return accountMessage(s,bad);
 el('status').textContent=s;el('status').className=bad?'err':'';
};
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const sources=new Map();
const current=()=>sources.get(el('source').value);
let dmMode='All',dmEpoch=0,access=null,loadingDMs='';
const dmWarnings=new Set();
const byName=(a,b)=>a.entry.label.localeCompare(b.entry.label,'tr')||a.entry.id.localeCompare(b.entry.id);
const fold=x=>x.toLocaleLowerCase('tr').replaceAll('ı','i');
function drawDMs(keep=false){
 const picker=el('source'),old=keep?picker.value:'',q=fold(el('dmSearch').value.trim());
 const all=[...sources.values()],direct=all.filter(s=>!s.entry.group&&!s.entry.self).sort(byName);
 const groups=all.filter(s=>s.entry.group).sort(byName);
 for(const m of ['All','Direct','Group'])el('dm'+m).setAttribute('aria-pressed',String(dmMode===m));
 el('dmDirect').textContent='Birebir ('+direct.length+')';
 el('dmGroup').textContent='Grup DM’leri ('+groups.length+')';
 const self=all.find(s=>s.entry.self),showSelf=dmMode==='All'&&!q;
 const first=showSelf&&self?new Option('Kendime mesajlar',self.entry.id):new Option('Sohbet seç','');
 picker.replaceChildren(first);
 let matches=0;
 function add(list,title){
   const block=document.createElement('optgroup'),counts=new Map();
   block.label=title;
   for(const {entry:e} of list)counts.set(e.label,(counts.get(e.label)||0)+1);
   for(const {entry:e} of list){
     if(q&&!fold(e.label).includes(q))continue;
     const label=e.group?Object.keys(e.people).length+' kişi · '+e.label+(counts.get(e.label)>1?' · '+e.id:''):e.label;
     block.append(new Option(label+(e.permission?' · '+e.permission:''),e.id));matches++;
   }
   if(block.children.length)picker.append(block);
 }
 if(dmMode!=='Group')add(direct,'Birebir sohbetler');
 if(dmMode!=='Direct')add(groups,'Grup DM’leri');
 if(!matches&&!first.value)first.textContent=loadingDMs?'Sohbetler yükleniyor…':q?'Eşleşme bulunamadı':dmMode==='Group'?'Grup DM’i bulunamadı':'Sohbet bulunamadı';
 picker.selectedIndex=0;
 if(old&&[...picker.options].some(o=>o.value===old))picker.value=old;
 el('hint').textContent=[q?matches+' eşleşme':'',groups.length?'Kişi sayısına sen de dahilsin.':'',loadingDMs,...dmWarnings].filter(Boolean).join(' ');
 el('groupNote').textContent=access?.note||'';
}
for(const mode of ['All','Direct','Group'])el('dm'+mode).onclick=()=>{
 if(busy||dmMode===mode)return;
 dmMode=mode;drawDMs();reset();
};
el('dmSearch').oninput=()=>{if(!busy){drawDMs();reset()}};
async function loadSources(){
 if(busy)return;
 const epoch=++dmEpoch;
 busy=true;stop=false;sources.clear();dmWarnings.clear();access=null;
 loadingDMs='Slack sohbetlerin yükleniyor…';drawDMs();reset();el('dmProgress').hidden=false;el('stop').hidden=true;
 const queue=[];
 let wait=0,delays=0;
 try{
   do{
     if(wait){
       if(++delays>3)throw Error('Slack kotası doldu.');
       loadingDMs='Slack kotası doldu. Gruplar '+wait+' saniye sonra yeniden denenecek.';
       el('hint').textContent=loadingDMs;await pause(wait*1000);
       if(epoch!==dmEpoch)return;
     }
     const batch=queue.shift();
     const result=await api({action:'listDMs',batch});
     if(epoch!==dmEpoch)return;
     access=result.access;
     for(const src of result.sources)sources.set(src.entry.id,src);
     if(result.warning)dmWarnings.add(result.warning);
     queue.unshift(...(result.batches||[]));wait=result.wait||0;
     loadingDMs=queue.length?'Diğer grup DM’leri yükleniyor…':'';
     el('hint').textContent=loadingDMs;
   }while(queue.length);
 }catch(err){
   dmWarnings.add(err.message+' Listeyi yenilemeyi dene.');sources.clear();
 }finally{
   if(epoch===dmEpoch){
     loadingDMs='';busy=false;el('dmProgress').hidden=true;drawDMs();describe();update();
     if(!sources.size)el('source').disabled=true;
   }
 }
}
function describe(){
 const e=current()?.entry;
 el('target').textContent=(e?.permission?e.permission+' · ':'')+(!e?(dmMode==='Group'?'Üyesi olduğun grup DM’leri yalnızca senin listende görünür.':'Listeden bir sohbet seç.'):
 e.self?'Hedef · Kendi ClickUp sohbetin':e.group&&!access?.history?'Grup DM’i · Sen, '+e.label+'. Yalnızca listeleme izni var.':
 (e.group?'Grup DM’i · Sen, '+e.label:'Birebir DM · '+e.label)+'. Onayladığında aynı katılımcıların ClickUp sohbeti kullanılır veya yenisi oluşturulur. Katılımcılar bildirim alabilir.');
}
el('source').onchange=reset;
el('refresh').onclick=loadSources;
async function api(data){
 if(['preview','send','checkImage','confirmImage'].includes(data.action)){
   if(!current())throw Error('Önce sohbet seç.');
   data.source=current();
 }
 for(let attempt=0;attempt<4;attempt++){
   const r=await fetch('/api',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
   let j;
   try{j=await r.json()}catch{throw Error('Worker yanıtı okunamadı. HTTP '+r.status)}
   if(r.ok)return j;
   if(r.status!==429||attempt===3||!j.wait||!busy||data.batch)throw Error(j.error||'İstek tamamlanamadı.');
   for(let n=Math.ceil(j.wait);n>0;n--){
    if(stop)throw Error('İşlem durduruldu.');
    message('API kotası doldu. '+n+' saniye sonra yeniden denenecek.');await pause(1000);
   }
 }
}
async function start(){
 try{
  const j=await api({action:'status'});
  el('catalogConsent').checked=j.inventory;el('optin').hidden=j.ready;el('slack').disabled=j.slack;el('clickup').disabled=!j.slack||j.ready;
  el('logout').hidden=!j.slack;el('range').hidden=!j.ready;
  el('shell').dataset.state=j.ready?'ready':j.slack?'slack':'start';
  el('intro').hidden=!!j.ready;
  el('connections').hidden=!!j.ready;
  el('workArea').hidden=!j.ready;
  el('connected').hidden=!j.ready;
  el('accountTitle').textContent=j.ready?'Hesaplarım':j.slack?'ClickUp hesabını bağla':'Hesaplarını bağla';
  if(j.slack)el('slack').textContent='✓ Bağlı';
  if(j.ready)el('clickup').textContent='✓ ClickUp bağlı';
  el('dmConsentNote').hidden=j.ready;
  el('connectOnly').hidden=!j.slack||j.ready||!j.vault;
  if(!j.vault&&!j.ready)el('clickup').textContent='ClickUp’ı bağla';
  el('clickup').dataset.consent=j.vault?'yes':'no';
  paintAccess(j);
  el('who').textContent=j.email?(j.email+(j.ready?' · '+j.workspace:'')):'Her iki hesap için de aynı @'+el('who').dataset.domain+' adresini kullan.';
  if(j.ready){
   el('center').hidden=false;
   el('boardLabel').textContent=j.admin?'Kanal aktarımları':'Verdiğim izinler';
   await refreshBoard();if(!j.vault)notice('Kanal işlemleri için Worker’a MIGRATION_KEY eklenmeli.',true);
   el('range').hidden=true;
  }
  if(j.message)accountMessage(j.message,true);
  else if(j.slack&&!j.ready)el('clickCaption').textContent='Bağlantı bekliyor';
 }catch(e){message(e.message,true)}
}
for(const id of ['slack','clickup','connectOnly','logout'])el(id).onclick=async()=>{
 const action=id==='connectOnly'?'clickup':id;
 const dmConsent=id==='clickup'&&el('clickup').dataset.consent==='yes';
 const button=el(id),label=button.textContent;
 button.disabled=true;button.textContent=action==='logout'?'Çıkılıyor…':'Bağlanıyor…';
 try{const j=await api({action,inventory:el('catalogConsent').checked,dmConsent,consentVersion});location.assign(j.url||'/')}
 catch(e){button.disabled=false;button.textContent=label;accountMessage(e.message,true)}
};
async function verifyGrant(button,id){
 if(busy||working||button.disabled)return;
 const original=button.textContent;
 button.disabled=true;button.textContent='Kontrol ediliyor…';
 const feedback=id?notice:accountMessage;
 try{
  const r=await api({action:'verifyGrant',id});
  feedback((id?'Kanal izni, Slack kanal erişimi ve ClickUp hesabı':'DM izni ve ClickUp hesabı')+' doğrulandı. Bitiş · '+localTime(r.expires));
 }catch(e){feedback(e.message,true)}
 finally{button.textContent=original;button.disabled=false}
}
el('verifyDM').onclick=()=>verifyGrant(el('verifyDM'));
for(const [id,action] of [['allowDM','grantDM'],['revokeDM','revokeDM']])el(id).onclick=async()=>{
 if(busy||working)return;
 if(!confirm(action==='grantDM'?'Birebir ve grup DM’lerinde kendi mesajlarının, aynı sohbetin üyelerince senin ClickUp hesabından aktarılmasına 7 gün izin veriyor musun? ClickUp erişimin bu süre boyunca şifreli saklanır. Çıkış yapmak izni kaldırmaz. İzni istediğin zaman iptal edebilirsin.':'Ortak DM yazar iznini kaldırmak istiyor musun? Daha önce gönderilmiş mesajlar korunur.'))return;
 try{await api({action,approved:true,consentVersion});location.assign('/')}catch(e){message(e.message,true)}
};
const eligible=()=>items.filter(i=>!i.r.skip&&!i.done&&!i.review);
const selected=()=>eligible().filter(i=>i.pick);
function update(){
 const n=selected().length,total=eligible().length;
 el('send').disabled=busy||!n;el('send').textContent=n?n+(current()?.entry.self?' mesajı kendime aktar':' mesajı ortak DM’e aktar'):'Mesaj seç';
 el('all').checked=n>0&&n===total;el('all').indeterminate=n>0&&n<total;
 for(const id of ['all','clear','preview','count','limit','logout','allowDM','revokeDM','source','refresh','dmAll','dmDirect','dmGroup','dmSearch'])el(id).disabled=busy;
 el('preview').disabled=busy||!current()||!!(current().entry.group&&!access?.history);
 el('stop').hidden=!busy;el('rows').inert=busy;
}
function reset(){items=[];recipients='';describe();el('review').hidden=true;el('rows').replaceChildren();message('');update()}
el('limit').onchange=()=>{reset();el('count').hidden=el('limit').value!=='custom'};
el('count').oninput=reset;
el('clear').onclick=reset;
el('stop').onclick=()=>{stop=true;message('Devam eden istek bitince duracak…')};
function reviewButtons(i){
 if(!i.card||!i.review||i.actions)return;
 const area=document.createElement('div'),again=document.createElement('button'),yes=document.createElement('button');
 area.className='row';again.textContent='Tekrar kontrol et';yes.textContent='ClickUp’ta gördüm';
 again.type=yes.type='button';
 const act=async manual=>{
   if(busy)return;
   if(manual&&!confirm('Bu mesajdaki tüm ekleri hedef ClickUp sohbetinde gördün mü? Sadece aktarım kaydı güncellenecek.'))return;
   busy=true;update();el('stop').hidden=true;
   try{
    const j=await api({action:manual?'confirmImage':'checkImage',review:i.review,ts:i.r.ts,parent:i.r.parent,confirmed:manual});
    i.note.textContent=i.result=j.status;
    if(!j.pending){area.remove();i.review='';i.card.className='';if(i.r.deferred)i.note.textContent+=' Kalan ekler için yeniden önizle.'}
    message(items.filter(x=>x.review).length+' mesaj kontrol bekliyor. Hiçbir dosya yeniden gönderilmedi.');
   }catch(e){message(e.message,true)}
   finally{busy=false;update()}
 };
 again.onclick=()=>act(false);yes.onclick=()=>act(true);
 area.append(again,yes);i.card.append(area);i.actions=area;i.card.className='waiting';
}

function paint(){
 const root=el('rows');root.replaceChildren();
 let start=0;
 function append(){
  const end=Math.min(start+50,items.length);
  for(;start<end;start++){
   const i=items[start],r=i.r;
   const card=document.createElement('article'),label=document.createElement('label'),box=document.createElement('input'),txt=document.createElement('pre'),note=document.createElement('small');
   box.type='checkbox';box.checked=!!i.pick;box.disabled=!!r.skip||!!i.done||!!i.review;
   box.onchange=()=>{i.pick=box.checked;update()};label.append(box,document.createTextNode(r.author+' · '+r.date+' TSİ'+r.thread));
   const files=(r.files||[]).map(f=>(f.inline?'Görsel · ':'Dosya · ')+f.name+'  ·  '+(f.size>=1048576?(f.size/1048576).toFixed(2).replace('.',',')+' MiB':Math.ceil(f.size/1024)+' KiB'));
   txt.textContent=r.skip||[r.text,...files].filter(Boolean).join('\\n');
   note.textContent=i.result||(i.review?(r.deferred?'Önce bu görsel aktarımını doğrula. Ardından kalan '+r.deferred+' ek için yeniden önizle.':'Mesaj oluşturuldu. Ekleri kontrol et. Yeniden gönderilmeyecek.'):r.skip?'Atlandı':[
     r.verify?'Sadece önceki gönderimi doğrula':r.only?'Önceki aktarım korunur. Yalnızca eksik dosyalar yeni mesaj olarak gider.':files.length?'Dosyalar tek mesajda gönderilecek.':'',
     r.missing?r.missing+' ek kapsam dışında kalacak. '+r.reason:''].filter(Boolean).join(' '));
   card.append(label,txt,note);root.append(card);i.box=box;i.note=note;i.card=card;reviewButtons(i);
  }
  if(start<items.length){
   const more=document.createElement('button');more.textContent='Sonraki mesajları göster';
   more.onclick=()=>{more.remove();append()};root.append(more);
  }
 }
 append();
}
el('all').onchange=()=>{for(const i of eligible()){i.pick=el('all').checked;if(i.box)i.box.checked=i.pick}update()};
el('preview').onclick=async()=>{
 if(busy)return;
 reset();
 const mode=el('limit').value;
 const n=mode==='all'?Infinity:Number(mode==='custom'?el('count').value:mode);
 if(mode!=='all'&&(!Number.isSafeInteger(n)||n<1))return message('Pozitif bir tam sayı gir.',true);
 busy=true;stop=false;update();
 try{
  let before=null,mainCount=0;
  const seen=new Set();
  function collect(page){
    const names=page.recipients.join(', ');
    if(recipients&&recipients!==names)throw Error('Katılımcılar değişti. Yeniden önizle.');
    recipients=names;
    for(const r of page.rows){
      if(seen.has(r.ts))continue;
      seen.add(r.ts);items.push({r,pick:false,review:r.review});
    }
  }
  do{
   message(items.length+' kayıt okundu. Önizleme hazırlanıyor…');
   const j=await api({action:'preview',remaining:n===Infinity?'all':n-mainCount,before});
   mainCount+=j.rows.length;collect(j);
   for(const parent of j.threads){
     if(stop)break;
     let cursor='',after='';
     do{
       message(items.length+' mesaj okundu. Yanıtlar alınıyor…');
       const page=await api({action:'preview',parent,cursor,after,remaining:'all'});
       collect(page);cursor=page.cursor;after=page.after;
       if((cursor||after)&&!stop)await pause(1250);
     }while((cursor||after)&&!stop);
   }
   before=j.next;
   if(before && mainCount<n && !stop)await pause(1300);
  }while(before && mainCount<n && !stop);
  if(stop){reset();message('Önizleme durduruldu. Mesaj gönderilmedi.');return}
  if(!current().entry.self)el('target').textContent=(current().entry.group?'ClickUp grup DM’i · ':'Ortak ClickUp DM’i · ')+recipients+'. Tüm katılımcılar geçmişi görebilir ve bildirim alabilir.';
  items.sort((a,b)=>a.r.ts.localeCompare(b.r.ts));paint();el('review').hidden=!items.length;
  const pending=items.filter(i=>i.review).length;
  message(items.length+' kayıt okundu. '+eligible().length+' mesaj seçilebilir. '+(pending?pending+' mesaj kontrol bekliyor.':'Henüz gönderim yapılmadı.'));
 }catch(e){reset();message(e.message,true)}finally{busy=false;update()}
};
el('send').onclick=async()=>{
 const list=selected();
 const totalFiles=list.reduce((n,i)=>n+(i.r.verify?0:i.r.files?.length||0),0);
 if(busy||!list.length||!confirm(current().entry.label+' · '+list.length+' mesaj kontrol edilecek. '+(totalFiles?totalFiles+' dosya ClickUp’a yüklenecek. İçerikler zararlı yazılım veya hassas bilgi için taranmaz. ':'')+(current().entry.self?'Kişisel sohbetine aktarmak istiyor musun?':'Ortak DM katılımcıları · '+recipients+'. Gerekirse yeni DM oluşturulur. Her mesaj kendi gerçek yazarının hesabından gönderilir. İzni olmayan yazarın mesajı aktarılmaz. Katılımcılar bildirim alabilir. Aktarılsın mı?')))return;
 busy=true;stop=false;update();let done=0,prior=0;
 try{
  let waiting=0,locked=0;
  for(const i of list){
   if(stop)break;
   message((done+prior+waiting+locked+1)+' / '+list.length+' kontrol ediliyor…');
   const j=await api({action:'send',share:!current().entry.self,ts:i.r.ts,parent:i.r.parent,rev:i.r.rev});
   if(j.locked)locked++;else if(j.pending){waiting++;i.review=j.review;reviewButtons(i)}
   else if(j.status.startsWith('Önceden'))prior++;else done++;
   i.done=true;i.pick=false;i.result=j.status;
   if(i.note)i.note.textContent=j.status;
   if(i.box){i.box.checked=false;i.box.disabled=true}
   if(done+prior+waiting+locked<list.length&&!stop)await pause(current().entry.self?1300:Math.max(3300,recipients.split(', ').length*1350));
  }
  message((stop?'Durduruldu. ':'Tamamlandı. ')+done+' yeni, '+prior+' önceden aktarılmış. '+(locked?locked+' kayıt için başka bir işlem var. Yeniden önizle. ':'')+(waiting?waiting+' mesaj kontrol bekliyor.':''));
 }catch(e){message(e.message+' Devam etmeden önce ClickUp’ı kontrol et.',true)}
 finally{busy=false;update()}
};
let inventoryRows=[];
const states={none:'Talep edilmedi',requested:'Aktarım istendi',done:'İşlem bitti',closed:'İzin kapalı'};
function paintInventory(){
 const q=el('findPrivate').value.toLocaleLowerCase('tr').trim(),filter=el('filterState').value;
 const rows=inventoryRows.filter(c=>(!filter||filter==='any'||filter===c.state)&&(!el('outside').checked||c.member===false)&&[c.label,...c.contacts].join(' ').toLocaleLowerCase('tr').includes(q));
 el('counts').textContent=rows.length+' / '+inventoryRows.length+' özel kanal · '+rows.filter(r=>r.state==='none').length+' talep bekliyor';
 const root=el('privateRows');root.replaceChildren();
 for(const c of rows){
  const card=node('article',''),status=node('span',states[c.state]);
  status.className='tag '+c.state;
  card.append(status,node('strong',c.label+(c.archived?' · Arşiv':'')),node('small',c.member===null?'Üyelik bilinmiyor':c.member?'Üyesin':'Üye değilsin'));
  if(c.contacts.length)card.append(node('small','Listeyi paylaşanlar · '+c.contacts.join(', ')));
  card.append(node('small','Son kayıt · '+new Date(c.seen*1000).toLocaleString('tr-TR',{timeZone:'Europe/Istanbul'})+' TSİ'));
  if(c.ids.length)card.append(btn('İzin kayıtlarına git',()=>{const a=el('job-'+c.ids[0]);if(a){a.scrollIntoView({block:'center'});a.focus()}},'light'));
  root.append(card);
 }
 if(!rows.length)root.append(node('small','Bu filtreye uyan kayıt yok.'));
}
for(const key of ['filterState','outside','findPrivate'])el(key).oninput=paintInventory;
async function changeInventory(remove){
 if(working||busy)return;
 const msg=remove?'Paylaştığın kanal listesi silinsin mi? Ayrı verdiğin aktarım izinleri korunur.':'Üyesi olduğun dahili özel Slack kanallarının adları ve arşiv durumu, iş e-postanla birlikte 7 gün boyunca geçiş yöneticilerine gösterilsin mi? Mesaj ve dosya alınmaz. Bu işlem aktarım izni vermez.';
 if(!confirm(msg))return;
 lockPanel(true);
 try{
  const result=await api({action:remove?'dropIndex':'shareIndex',approved:true});
  notice(remove?'Liste paylaşımın kaldırıldı.':result.count+' özel kanalın adı paylaşıldı. Aktarım talebi açılmadı.');
 }catch(e){notice(e.message,true)}
 finally{lockPanel(false);await refreshBoard()}
}
el('publishIndex').onclick=()=>changeInventory(false);
el('dropIndex').onclick=()=>changeInventory(true);
let channelList=[],running='',cancelJob=false,working=false;
const approved=new Set();
const notice=(t,err=false)=>{el('notice').className=err?'err':'';el('notice').textContent=t};
function node(tag,t){const x=document.createElement(tag);x.textContent=t;return x}
function btn(t,action,style=''){const b=node('button',t);b.type='button';b.className=style;b.onclick=action;return b}
function lockPanel(flag){
 working=flag;
 for(const id of ['showBoard','showChannels','showDM','reload','logout','approve','publishIndex','dropIndex'])el(id).disabled=flag;
 el('approve').disabled=flag||!approved.size;
}
async function tab(id){
 if(busy||working)return;
 for(const name of ['Board','Channels','DM'])el('show'+name).setAttribute('aria-pressed',String(name===id));
 el('boardView').hidden=id!=='Board';el('channelsView').hidden=id!=='Channels';
 el('range').hidden=id!=='DM';reset();notice('');
 if(id==='DM'){await loadSources();return}
 dmEpoch++;
 if(id==='Board'){await refreshBoard();return}
 lockPanel(true);approved.clear();el('catalog').replaceChildren();el('query').value='';
 try{
  notice('Slack ve ClickUp kanalları alınıyor…');
  const data=await api({action:'channels'});
  const norm=x=>x.trim().replace(/^#/,'').toLowerCase();
  channelList=data.sources.map(src=>({src,match:data.targets.filter(x=>x.private===src.entry.private&&norm(x.label)===norm(src.entry.label)).length===1}));
  renderCatalog();notice(channelList.length+' kanal listelendi. Eksik hedef, aktarım başlatıldığında oluşturulabilir.');
 }catch(e){channelList=[];notice(e.message,true)}finally{lockPanel(false)}
}
function grantCount(){el('approve').disabled=working||!approved.size;el('approve').textContent=approved.size?approved.size+' kanala 7 gün izin ver':'Kanal seç'}
function renderCatalog(){
 const root=el('catalog');root.replaceChildren();const query=el('query').value.toLocaleLowerCase('tr');
 for(const {src,match} of channelList){
  const e=src.entry;if(!e.label.toLocaleLowerCase('tr').includes(query))continue;
  const row=node('label',''),b=node('input','');b.type='checkbox';b.checked=approved.has(src);
  b.onchange=()=>{if(b.checked)approved.add(src);else approved.delete(src);grantCount()};
  row.append(b,node('span',e.label+(e.archived?' · Arşiv':'')),node('small',(e.private?'Özel':'Açık')+' · '+(match?'Hedef bulundu':'Hedef kontrolü')));root.append(row);
 }
 grantCount();
}
el('query').oninput=renderCatalog;
el('approve').onclick=async()=>{
 const chosen=[...approved];
 if(!chosen.length||working||!confirm(chosen.map(x=>x.entry.label).join(', ')+' için yöneticiye 7 gün aktarım başlatma izni verilsin mi? Çıkış yapmak izni kaldırmaz. Mevcut izinler uzatılmaz. Hedef yoksa aynı ad ve gizlilikle kanal açılabilir. Yazar adları ve izin durumu yöneticilere gösterilir. Tüm gerekli yazarlar izin verince yalnızca kendi yazdığın mesajlar ve ekler senin ClickUp hesabından ortak kanala gönderilir. İzni Takip sekmesinden kaldırabilirsin.'))return;
 lockPanel(true);el('catalog').inert=true;let n=0;
 try{
  for(const source of chosen){
   await api({action:'grant',source,approved:true,consentVersion,allowCreate:true});n++;approved.delete(source);
  }
  notice(n+' kanal için izin kaydı mevcut. Yönetici tarayabilir; diğer mesaj yazarlarının izinleri tamamlandığında aktarım başlayabilir. Mevcut izinlerin süresi uzatılmaz.');
 }catch(e){notice(n+' kanal kaydedildi. '+e.message,true)}
 finally{el('catalog').inert=false;lockPanel(false);renderCatalog()}
};
async function refreshBoard(){
 if(working||busy)return;
 lockPanel(true);
 try{
  const {jobs,admin,index=[],meta,membershipKnown}=await api({action:'board'});
  el('dropIndex').hidden=!meta;
  el('publishIndex').textContent=meta?'Listemi güncelle':'Listeyi paylaş';
  el('myIndex').textContent=meta?meta.count+' kanal · Paylaşım bitişi · '+localTime(meta.seen+604800):'Listen paylaşılmıyor.';
  el('privateBoard').hidden=!admin;
  if(admin){
   inventoryRows=index;el('outside').disabled=!membershipKnown;
   if(!membershipKnown)el('outside').checked=false;
   el('memberWarning').textContent=membershipKnown?'':'Slack üyeliğin doğrulanamadı. Üyelik filtresi kapalı.';
   paintInventory();
  }
  el('metrics').textContent=jobs.length?jobs.length+' izin kaydı   ·   '+jobs.filter(j=>j.active&&j.stage!=='done').length+' açık   ·   '+jobs.filter(j=>j.stage==='done').length+' tamamlanmış':'Henüz kayıt yok. Kanal izni ver sekmesinden bir kanal seçebilirsin.';
  const root=el('jobs');root.replaceChildren();
  for(const j of jobs){
   const li=node('article',''),row=node('div',''),p=node('progress',''),info=node('small','');
   li.id='job-'+j.id;li.tabIndex=-1;row.className='row';p.setAttribute('aria-label','İşlenen mesajlar');
   function show(x){
    p.max=Math.max(1,x.total||0);p.value=(x.done||0)+(x.skipped||0)+(x.review||0);
    info.textContent=x.flag+' · '+(x.total||0)+' kayıt · '+(x.done||0)+' doğrulandı · '+(x.skipped||0)+' atlandı · '+(x.review||0)+' kontrol gerekli';
   }
   show(j);
   li.append(node('strong',j.label+' · '+(j.priv?'Özel':'Açık')+(j.mine?' · Benim iznim':'')),node('small',j.active?'İzin bitişi · '+localTime(j.expiry):'Yetki kapalı'),p,info,row);
   if(admin&&j.scanned){
    const status=node('div','');status.className='shareBox';
    status.append(node('strong','Yazar izinleri · '+j.authorized+'/'+j.required));
    status.append(node('small',j.ready?'İzin kayıtları tamam. Aktarım öncesi tüm yazar hesapları doğrulanacak.':'Eksik, süresi dolmuş veya geçmişi kapsamayan kanal izni var. Aktarım başlatılamaz.'));
    for(const a of j.authors||[])status.append(node('small',(a.allowed?'✓ İzin var · ':'○ İzin bekleniyor · ')+a.name+' · '+a.messages+' mesaj'));
    if(!j.required)status.append(node('small','Yeni aktarılacak uygun mesaj yazarı yok.'));
    li.append(status);
   }
   if(admin&&j.active&&j.stage!=='done'){
    let action=j.scanned?'send':'scan';
    const run=async(mode)=>{
     const sending=mode==='send';
     if(working||sending&&!j.ready)return;
     if(!confirm(sending?j.label+' kanalındaki uygun mesajlar kendi yazarlarının hesaplarından gönderilecek. Gerekirse aynı ad ve gizlilikle yeni kanal açılır. Bildirim gidebilir. Önceki aktarımlar tekrar gönderilmez. Onaylıyor musun?':j.label+' geçmişini yazar izinleri için tara. Mesaj içeriği gösterilmez veya gönderilmez.'))return;
     lockPanel(true);running=j.id;cancelJob=false;startJob.hidden=true;retry.hidden=true;stopJob.hidden=false;
     try{
      while(!cancelJob){
       const v=await api({action:'step',id:j.id,mode,confirmed:true,create:sending});show(v);
       if(mode==='rescan')mode='scan';
       if(v.halt||cancelJob)break;
       for(let n=v.wait||4;n>0&&!cancelJob;n--)await pause(1000);
      }
     }catch(e){notice(e.message,true)}
     finally{running='';lockPanel(false);await refreshBoard()}
    };
    const startJob=btn(j.scanned?(j.done?'Aktarıma devam et':'Aktarımı başlat'):'Yazar izinlerini tara',()=>run(action));
    startJob.disabled=j.scanned&&!j.ready;
    const retry=btn('Yeniden tara',()=>run('rescan'),'light');retry.hidden=!j.scanned;
    const stopJob=btn('Duraklat',async()=>{
     if(running!==j.id)return;
     cancelJob=true;
     try{await api({action:'pause',id:j.id});notice('Yeni adımlar durduruldu. Başlamış istek tamamlanabilir.')}catch(e){notice(e.message,true)}
    },'light');stopJob.hidden=true;row.append(startJob,retry,stopJob);
   }
   if(j.mine&&j.active){
    const verify=btn('İzni doğrula',()=>verifyGrant(verify,j.id),'light');
    row.append(verify);
   }
   if(j.mine&&j.active)row.append(btn('İzni kaldır',async()=>{
    if(!confirm('Bu kanala verdiğin izin silinsin mi? Gönderilmiş mesajlar kalır.'))return;
    try{await api({action:'revoke',id:j.id});if(j.id===running)cancelJob=true;notice('İzin ve saklanan erişim bilgileri kaldırıldı.');await refreshBoard()}catch(e){notice(e.message,true)}
   },'danger'));
   root.append(li);
  }
 }catch(e){notice(e.message,true);el('metrics').textContent='Kayıtlar alınamadı.'}
 finally{lockPanel(false)}
}
el('reload').onclick=async()=>{
 if(working||busy)return;
 try{
  const j=await api({action:'status'});
  if(!j.ready){location.replace('/');return}
  paintAccess(j);await refreshBoard();
 }catch(e){notice(e.message,true)}
};
for(const mode of ['Board','Channels','DM'])el('show'+mode).onclick=()=>tab(mode);

start();
</script></body></html>`}
