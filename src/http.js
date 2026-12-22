// Every call to Slack and ClickUp goes through here, so failures are classified once:
//   wait      seconds until the provider accepts calls again (HTTP 429)
//   rejected  the provider refused the request, nothing was created (4xx)
//   transient the outcome is unknown or temporary (timeout, network, 5xx, unreadable answer)
import {Stop,check,now} from './core.js';

export const meter={http:0};
const quotas=new Map();
const tidy=x=>String(x??'').replace(/[^\p{L}\p{N} .,:;_/()'-]/gu,' ').replace(/\s+/g,' ').trim().slice(0,140);
function resetIn(res){
  const after=Number(res.headers.get('Retry-After'));
  if(after>0)return after;
  let at=Number(res.headers.get('X-RateLimit-Reset'));
  if(at>1e12)at/=1000;
  return at>now()?at-now():0;
}
function noteQuota(authorization,res){
  const left=res.headers.get('X-RateLimit-Remaining'),seconds=resetIn(res);
  if(left===null||!authorization||!seconds)return;
  if(quotas.size>400)quotas.clear();
  quotas.set(authorization,{left:Number(left),until:now()+Math.ceil(seconds)});
}
// Seconds until this token has room again. Zero when unknown or free.
export function quotaWait(token){
  const q=quotas.get('Bearer '+token);
  return q&&q.left<1&&q.until>now()?q.until-now():0;
}
export async function timed(url,options,ms){
  meter.http++;
  return fetch(url,{...options,redirect:'manual',signal:AbortSignal.timeout(ms)});
}
// Cloudflare allows six open connections per invocation. An answer nobody reads would keep one of them.
export const discard=res=>{res.body?.cancel().catch(()=>{})};
const rejections=new Set([400,401,403,404,405,409,410,413,415,422]);

// Never follow a redirect with OAuth credentials. Only locally written messages reach the
// browser; the provider's own wording is kept in "detail" for the owner's event log.
export async function requestJSON(url,options,label,ms=18000){
  let res;
  try{res=await timed(url,options,ms)}
  catch(e){
    const late=e?.name==='TimeoutError'||e?.name==='AbortError';
    throw Object.assign(new Stop(label+(late?' • Zaman aşımı.':' • API bağlantısı kurulamadı.')),{transient:true,detail:late?'timeout':'network'});
  }
  noteQuota(options.headers?.Authorization,res);
  if(res.ok){
    let j;
    try{j=await res.json()}catch{throw Object.assign(new Stop(label+' • API yanıtı okunamadı.'),{transient:true,status:res.status,detail:'invalid json'})}
    if(!j||typeof j!=='object')throw Object.assign(new Stop(label+' • Boş yanıt.'),{transient:true,status:res.status,detail:'empty'});
    return j;
  }
  if(res.status===429){
    discard(res);
    throw Object.assign(new Stop(label+' • Kota doldu. Kısa süre sonra devam edilecek.'),{wait:Math.min(3600,Math.max(1,Math.ceil(resetIn(res)||62))),status:429});
  }
  let detail='';
  try{
    const text=(await res.text()).slice(0,2000);
    let j={};try{j=JSON.parse(text)}catch{}
    detail=tidy([j.ECODE,j.err||j.message||j.error].filter(x=>typeof x==='string').join(' '));
  }catch{}
  const e=new Stop(label+' • HTTP '+res.status+(res.status===413?'. ClickUp dosyayı boyutu nedeniyle reddetti.':res.status===401?'. Hesabı yeniden bağla.':'.'));
  e.status=res.status;e.detail=detail;
  if(rejections.has(res.status)||res.status>=300&&res.status<400)e.rejected=true;else e.transient=true;
  throw e;
}

// Cloudflare stopped the invocation at its request or query limit. Regular on the Free plan.
export const platformLimit=e=>/subrequests|too many api requests/i.test(String(e?.message));

export const deadLogin=new Set(['invalid_auth','not_authed','token_revoked','token_expired','account_inactive','missing_scope','org_login_required','no_permission']);
const slackHiccup=new Set(['internal_error','fatal_error','service_unavailable','request_timeout','ratelimited']);
async function call(url,token,label,body){
  const j=await requestJSON(url,{method:body?'POST':'GET',
    headers:{Authorization:'Bearer '+token,Accept:'application/json',...(body?{'Content-Type':'application/json'}:{})},
    ...(body?{body:JSON.stringify(body)}:{})},label);
  if(j.ok===false){
    const code=tidy(j.error);
    const e=new Stop(label+' • '+(deadLogin.has(code)||['channel_not_found','not_in_channel','thread_not_found'].includes(code)?code:'erişim sağlanamadı'));
    e.code=code;e.detail=code;
    if(slackHiccup.has(code))e.transient=true;else e.rejected=true;
    throw e;
  }
  return j;
}
export const stCall=(token,op,params={})=>call('https://slack.com/api/'+op+'?'+new URLSearchParams(params),token,'Slack '+op);
export const cuCall=(token,path,label,body)=>call('https://api.clickup.com/api/'+path,token,'ClickUp '+label,body);

export function rowsOf(j,key){
  const rows=[j?.data,j?.[key],j?.data?.[key],j].find(Array.isArray);
  check(rows,'ClickUp • '+key+' yanıtı doğrulanamadı.');
  return rows;
}
export async function slackPages(token,op,params,key,limit=200){
  const out=[];let cursor='';
  for(let n=0;n<40;n++){
    const j=await stCall(token,op,{...params,limit,...(cursor?{cursor}:{})});
    check(Array.isArray(j[key]),'Slack listesi eksik.');
    out.push(...j[key]);
    const next=j.response_metadata?.next_cursor;
    if(!next)return out;
    check(next!==cursor,'Slack listesi ilerlemedi.');cursor=next;
  }
  throw new Stop('Slack sayfa sınırı aşıldı. Eksik liste kullanılmadı.');
}
export const nextCursor=j=>j.next_cursor||j.pagination?.next_cursor||j.data?.next_cursor||j.data?.pagination?.next_cursor||'';
export async function clickPages(token,path,key,params=''){
  const rows=[];let cursor='';
  for(let n=0;n<40;n++){
    const j=await cuCall(token,path+'?limit=50'+params+(cursor?'&cursor='+encodeURIComponent(cursor):''),'listesi');
    rows.push(...rowsOf(j,key));
    const next=nextCursor(j);
    if(!next){
      check(!j.has_more&&!j.data?.has_more&&!j.pagination?.has_more&&!j.data?.pagination?.has_more,'ClickUp listesi eksik.');
      return rows;
    }
    check(next!==cursor,'ClickUp listesi ilerlemedi.');cursor=next;
  }
  throw new Stop('ClickUp sayfa sınırı aşıldı. Eksik liste kullanılmadı.');
}
