// Small helpers shared by every module. No network access, no stored state.
export const enc=new TextEncoder();
export class Stop extends Error {}
export function check(ok,why){if(!ok)throw new Stop(why)}
export async function hash(s){
  const buf=await crypto.subtle.digest('SHA-256',enc.encode(s));
  return [...new Uint8Array(buf)].map(x=>x.toString(16).padStart(2,'0')).join('');
}
export const now=()=>Math.floor(Date.now()/1000);
export const rand=()=>crypto.randomUUID().replaceAll('-','');
export const sleep=ms=>new Promise(done=>setTimeout(done,ms));
export const mail=s=>String(s||'').toLowerCase().trim();
export const stamp=t=>typeof t==='string'&&/^\d{10}\.\d{6}$/.test(t);
export const slackUID=id=>typeof id==='string'&&/^[UW][A-Z0-9]+$/.test(id);
export const recordID=id=>typeof id==='string'&&/^[a-f0-9]{32}$/.test(id);
export const clickID=x=>typeof x==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(x);
export const cleanName=n=>String(n||'').replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,' ').trim().slice(0,80);
export const htmlSafe=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const byLabel=(a,b)=>a.label.localeCompare(b.label,'tr');
const dates=new Intl.DateTimeFormat('tr-TR',{timeZone:'Europe/Istanbul',day:'2-digit',month:'2-digit',
  year:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
export const slackDate=ts=>dates.format(new Date(Number(ts)*1000));
export const clock=seconds=>dates.format(new Date(seconds*1000)).slice(-8,-3);
export const WEEK=7*24*60*60;
export const scopeOf=s=>s.team+'-'+s.workspace;

// AES-GCM with bound context: a record copied to another row or user cannot be opened.
async function aesKey(secret){
  const bytes=await crypto.subtle.digest('SHA-256',enc.encode(secret));
  return crypto.subtle.importKey('raw',bytes,'AES-GCM',false,['encrypt','decrypt']);
}
export async function lockValue(secret,context,value){
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const out=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(context)},await aesKey(secret),enc.encode(JSON.stringify(value)));
  return btoa(String.fromCharCode(...iv,...new Uint8Array(out)));
}
export async function openValue(secret,context,text){
  const raw=Uint8Array.from(atob(text),c=>c.charCodeAt(0));
  const out=await crypto.subtle.decrypt({name:'AES-GCM',iv:raw.slice(0,12),additionalData:enc.encode(context)},await aesKey(secret),raw.slice(12));
  return JSON.parse(new TextDecoder().decode(out));
}
