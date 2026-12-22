// Small helpers shared by every module. No network access, no stored state.
export const enc=new TextEncoder();

// Every text a person reads exists in Turkish and in English. T(turkish, english) keeps both, J`…` joins
// texts with plain parts, and the reader's language is picked when an answer leaves the Worker.
export const T=(tr,en)=>({tr,en});
const isText=x=>typeof x?.tr==='string'&&typeof x.en==='string';
export function J(glue,...parts){
  const side=k=>glue.reduce((out,piece,i)=>out+piece+(i<parts.length?isText(parts[i])?parts[i][k]:parts[i]:''),'');
  return T(side('tr'),side('en'));
}
export const plural=(n,one)=>n+' '+one+(n===1?'':'s');
export function inLanguage(x,lang){
  if(Array.isArray(x))return x.map(v=>inLanguage(v,lang));
  if(!x||typeof x!=='object')return x;
  return isText(x)?x[lang]:Object.fromEntries(Object.entries(x).map(([k,v])=>[k,inLanguage(v,lang)]));
}
// Stored texts keep both languages as JSON. Rows of earlier releases are plain Turkish.
export const packed=(x,max=400)=>isText(x)?JSON.stringify(T(x.tr.slice(0,max),x.en.slice(0,max))):String(x).slice(0,max);
export function unpacked(s){
  if(typeof s==='string'&&s.startsWith('{"tr":'))try{return JSON.parse(s)}catch{}
  return s;
}
export class Stop extends Error{
  constructor(text){super(isText(text)?text.tr:text);this.text=text}
}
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
