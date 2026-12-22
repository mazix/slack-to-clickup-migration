// Copies one Slack file into ClickUp. Small files are buffered, large ones are streamed.
import {Stop,hash,rand,enc,T} from './core.js';
import {requestJSON,stCall,timed,discard} from './http.js';
import {localFile,fileMime,fileName,maxFileBytes,wordsOf} from './content.js';

// Several conversations move at once inside 128 MB of memory, and a buffered file exists in a few copies.
const buffered=4*1024*1024;
const uploading=T('ClickUp dosya yükleme','ClickUp file upload');
const attachmentID=x=>typeof x==='string'&&/^[A-Za-z0-9_.-]{1,200}$/.test(x);
// "why" is a reason code: the message continues without this file and the file is reported.
const lose=(why,detail,status)=>{throw Object.assign(new Stop(T('Dosya aktarılamadı.','The file could not be moved.')),{why,detail,status})};
const patience=size=>90000+Math.min(600000,Math.ceil(Math.max(0,size)/1048576)*2000);

function fileURL(f){
  for(const addr of [f.url_private_download,f.url_private]){
    if(!addr)continue;
    try{
      const u=new URL(addr);
      if(u.origin==='https://files.slack.com'&&!u.username&&!u.password&&
         u.pathname.startsWith('/files-pri/')&&u.pathname.split('/')[2].endsWith('-'+f.id))return u.href;
    }catch{}
  }
  lose('access','no trusted url');
}
// The bytes decide how an image is shown. A wrong extension must not stop the transfer.
function sniff(a){
  const head=(...n)=>n.every((v,i)=>a[i]===v),ascii=(pos,n)=>String.fromCharCode(...a.slice(pos,pos+n));
  if(head(137,80,78,71,13,10,26,10))return 'image/png';
  if(head(255,216,255))return 'image/jpeg';
  if(['GIF87a','GIF89a'].includes(ascii(0,6)))return 'image/gif';
  if(ascii(0,4)==='RIFF'&&ascii(8,4)==='WEBP')return 'image/webp';
  return '';
}
function settleType(pic,chunks){
  if(!pic.inline)return;
  const head=new Uint8Array(12);
  let used=0;
  for(const c of chunks){if(used>11)break;head.set(c.subarray(0,12-used),used);used+=c.byteLength}
  const real=sniff(head);
  if(real)pic.mime=real;else{pic.inline=false;pic.mime='application/octet-stream'}
}
async function download(token,f,pic){
  const url=fileURL(f);
  let res;
  try{res=await timed(url,{headers:{Authorization:'Bearer '+token}},patience(pic.size))}
  catch{throw Object.assign(new Stop(T('Slack dosyası indirilemedi.','The Slack file could not be downloaded.')),{transient:true,detail:'file download'})}
  if(res.status!==200)discard(res);
  if(res.status===429)throw Object.assign(new Stop(T('Slack dosya kotası doldu.','Slack’s rate limit for files was reached.')),{wait:Number(res.headers.get('Retry-After'))||60});
  if(res.status>=500)throw Object.assign(new Stop(T('Slack dosyası indirilemedi. HTTP '+res.status,'The Slack file could not be downloaded. HTTP '+res.status)),{transient:true,status:res.status,detail:'file download'});
  if(res.status!==200||!res.body)lose(res.status===404||res.status===410?'missing':'access','slack file',res.status);
  const type=(res.headers.get('content-type')||'').split(';')[0].trim().toLowerCase();
  const html=type==='text/html'||type==='application/xhtml+xml';
  // A sign-in page instead of the file means the token may not read it.
  if(html&&type!==pic.mime&&!/\.x?html?$/i.test(pic.name)&&!/^(quip|canvas|docs|space)$/.test(f.mode||f.filetype||'')){discard(res);lose('access','login page')}
  // A canvas arrives as a web page without an extension. With one it opens after the move.
  if(html&&!/\.\w{1,8}$/.test(pic.name)){pic.name+='.html';pic.mime='text/html'}
  const declared=res.headers.get('content-encoding')?0:Number(res.headers.get('content-length')||0);
  if(declared>maxFileBytes){discard(res);lose('big','size '+declared)}
  return {body:res.body,size:declared||pic.size};
}
async function readAll(body,limit){
  const reader=body.getReader(),chunks=[];
  let used=0;
  while(true){
    const {done,value}=await reader.read();
    if(done)return {chunks,used};
    used+=value.byteLength;
    if(used>limit){await reader.cancel().catch(()=>{});lose('big','size '+used)}
    chunks.push(value);
  }
}
// Cloudflare streams large downloads directly into a fixed-size multipart body.
async function streamFile(body,pic,size,target,headers){
  const boundary='----migration'+rand();
  const reader=body.getReader(),prefix=[];
  let used=0;
  try{
    while(used<12){
      const {value,done}=await reader.read();
      if(done)lose('format','short file');
      prefix.push(value);used+=value.byteLength;
    }
  }catch(e){await reader.cancel().catch(()=>{});throw e}
  finally{reader.releaseLock()}
  settleType(pic,prefix);
  const start=enc.encode('--'+boundary+'\r\nContent-Disposition: form-data; name="attachment"; filename="'+pic.name+'"\r\nContent-Type: '+pic.mime+'\r\n\r\n');
  const end=enc.encode('\r\n--'+boundary+'--\r\n');
  const data=new FixedLengthStream(start.byteLength+size+end.byteLength);
  const ac=new AbortController();
  const pump=async()=>{
    try{
      const first=data.writable.getWriter();
      try{await first.write(start);for(const chunk of prefix)await first.write(chunk)}finally{first.releaseLock()}
      await body.pipeTo(data.writable,{preventClose:true,signal:ac.signal});
      const last=data.writable.getWriter();
      try{await last.write(end);await last.close()}finally{last.releaseLock()}
    }catch{
      await data.writable.abort().catch(()=>{});
      throw Object.assign(new Stop(T('Dosya akışı tamamlanmadı.','The file stream was interrupted.')),{transient:true,detail:'file stream'});
    }
  };
  try{
    const [response]=await Promise.all([requestJSON(target,{method:'POST',
      headers:{...headers,'Content-Type':'multipart/form-data; boundary='+boundary},body:data.readable},uploading,patience(size)),pump()]);
    return response;
  }catch(e){
    ac.abort();
    if(!body.locked)await body.cancel().catch(()=>{});
    if(!data.readable.locked)await data.readable.cancel().catch(()=>{});
    throw e;
  }
}
// Returns the ClickUp attachment id. An upload that already succeeded is reused after a retry.
export async function uploadFile({db,reader,writer,workspace,target,key},m,pic){
  const k=await hash(JSON.stringify(['upload-3',key,target,writer.click,pic.id]));
  const old=(await db.prepare('SELECT state FROM sent WHERE k=?').bind(k).first())?.state;
  if(old?.startsWith('file:')&&attachmentID(old.slice(5)))return old.slice(5);
  let f=[...(m.files||[]),...(m.attachments||[]).flatMap(a=>a.files||[])].find(x=>x?.id===pic.id);
  if(pic.size<0||!f?.url_private_download&&!f?.url_private){
    try{f=(await stCall(reader,'files.info',{file:pic.id})).file}
    catch(e){if(e.rejected)lose('access',e.code);throw e}
    if(f?.id!==pic.id||!localFile(f))lose('access','files.info');
    pic.size=Number(f.size)||0;pic.mime=fileMime(f);pic.name=fileName(f);
  }
  const endpoint='https://api.clickup.com/api/v3/workspaces/'+workspace+'/chat_channels/'+target+'/attachments';
  const headers={Authorization:'Bearer '+writer.ct,Accept:'application/json'};
  const {body,size}=await download(reader,f,pic);
  let res;
  try{
    if(size>buffered&&typeof FixedLengthStream==='function')res=await streamFile(body,pic,size,endpoint,headers);
    else{
      let got;
      try{got=await readAll(body,maxFileBytes)}
      catch(e){if(e.why)throw e;throw Object.assign(new Stop(T('Slack dosyası yarıda kesildi.','The Slack file was cut off.')),{transient:true,detail:'file stream'})}
      settleType(pic,got.chunks);
      const form=new FormData();
      form.append('attachment',new Blob(got.chunks,{type:pic.mime}),pic.name);
      got.chunks.length=0;
      res=await requestJSON(endpoint,{method:'POST',headers,body:form},uploading,patience(got.used));
    }
  }catch(e){
    // Signed out or unknown channel is about the account or the target, not about this file.
    if(e.rejected&&![401,404].includes(e.status))lose(e.status===413?'big':'refused',e.detail,e.status);
    throw e;
  }
  const root=res.data??res,obj=root.attachment??root.attachments?.[0]??root[0]??root,id=obj?.id??obj?.attachment_id;
  if(!attachmentID(id))throw Object.assign(new Stop(T('ClickUp ek kimliği alınamadı.','ClickUp returned no attachment ID.')),{transient:true,detail:'attachment id'});
  await db.prepare('INSERT OR REPLACE INTO sent(k,state) VALUES(?,?)').bind(k,'file:'+id).run();
  return id;
}
export const embed=(pic,id,n,source)=>(pic.inline?'!['+wordsOf(source).image:'['+wordsOf(source).file)+' '+n+'](#attachment#'+id+')';

// Match only attachment references returned for this message. Never open signed links.
export function hasFiles(msg,ids){
  const found=new Set();
  const exact=value=>{if(typeof value==='string'&&ids.includes(value))found.add(value)};
  function link(raw){
    if(typeof raw!=='string'||!raw||raw.length>16000)return;
    if(raw.startsWith('#attachment#')){exact(raw.slice(12));return}
    let url;
    try{url=new URL(raw.replaceAll('&amp;','&'))}catch{return}
    if(url.protocol!=='https:'||!(url.hostname==='clickup.com'||url.hostname.endsWith('.clickup.com')||url.hostname.endsWith('.clickup-attachments.com')))return;
    for(const part of url.pathname.split('/')){
      let value;
      try{value=decodeURIComponent(part)}catch{continue}
      exact(value);exact(value.replace(/\.[a-z0-9_+-]{1,32}$/i,''));
    }
    for(const k of ['id','attachment','attachmentId','attachment_id','file_id','fileId'])exact(url.searchParams.get(k));
  }
  function walk(a){
    if(Array.isArray(a)){a.forEach(walk);return}
    if(typeof a==='string'){exact(a);link(a);return}
    if(!a||typeof a!=='object')return;
    for(const k of ['id','attachment_id','attachmentId','file_id','fileId'])exact(a[k]);
    for(const k of ['url','url_w_query','download_url','src','link','thumbnail_url'])link(a[k]);
    if(a.attachment)walk(a.attachment);
    if(a.file)walk(a.file);
  }
  for(const list of [msg.attachments,msg.attachment_ids,msg.inline_attachments,msg.files,msg.images]){
    if(Array.isArray(list))list.forEach(walk);
    else if(list&&typeof list==='object'){walk(list);for(const [key,value] of Object.entries(list)){exact(key);walk(value)}}
  }
  if(typeof msg.content==='string')for(const match of msg.content.matchAll(/(?:^|[^\\])!?\[[^\]\n]*\]\(<?([^\s)>]+)>?/gm))link(match[1]);
  return ids.every(id=>found.has(id));
}
