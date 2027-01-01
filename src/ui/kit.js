// ── Language ───────────────────────────────────────────────────────────────
// Every text stands in the code twice, T(turkish, english). A reader starts in the language of the browser,
// can switch in the header, and the choice stays on this device.
let lang=/^tr\b/i.test(navigator.language||'')?'tr':'en';
try{lang=['tr','en'].find(x=>x===localStorage.getItem('language'))||lang}catch{}
document.documentElement.lang=lang;
const T=(tr,en)=>lang==='tr'?tr:en;

// ── Motion ─────────────────────────────────────────────────────────────────
// The page moves only for those who like it: the system setting counts, and a button at the foot of the
// page stops everything. The choice stays on this device.
let still=false;
try{still=localStorage.getItem('motion')==='off'}catch{}
document.documentElement.toggleAttribute('data-still',still);
const calm=()=>still||!globalThis.matchMedia||matchMedia('(prefers-reduced-motion:reduce)').matches;
function settle(on){
  still=on;document.documentElement.toggleAttribute('data-still',on);
  try{localStorage.setItem('motion',on?'off':'on')}catch{}
  draw();
}
// A number runs to its new value. The final text is on the page from the start, nothing waits for the motion.
function roll(node,to){
  const from=node.at??0,begin=Date.now();
  node.goal=to;
  if(calm()||document.hidden||from===to){node.at=to;return}
  const tell=()=>{
    if(node.goal!==to||!node.firstChild)return;
    const x=Math.min(1,(Date.now()-begin)/900);
    node.at=Math.round(from+(to-from)*(1-(1-x)**3));node.firstChild.data=num(node.at);
    if(x<1)setTimeout(tell,45);
  };
  queueMicrotask(tell);
}

// ── Requests ───────────────────────────────────────────────────────────────
// Every request goes through this one line. The offline preview replaces it with sample data.
const send=body=>fetch('/api',{method:'POST',headers:{'Content-Type':'application/json','Accept-Language':lang},body:JSON.stringify(body)});
const consentVersion='{{consent}}';
async function api(action,extra={}){
  let r,j;
  try{r=await send({action,...extra})}catch{throw Error(T('Bağlantı kurulamadı. İnternetini kontrol edip yeniden dene.','No connection. Check your internet and try again.'))}
  try{j=await r.json()}catch{throw Error(T('Sunucu yanıtı okunamadı. Birazdan yeniden dene.','The server’s answer could not be read. Try again shortly.'))}
  if(r.status===401){location.reload();throw Error(j.error)}
  if(j.error)throw Object.assign(Error(j.error),{wait:j.wait||0});
  return j;
}
const pause=ms=>new Promise(done=>setTimeout(done,ms));
// Long lists run into provider quotas. The answer says how long to wait, so waiting is all it takes.
async function patient(action,extra,stopped=()=>false){
  for(;;)try{return await api(action,extra)}
  catch(e){
    if(!e.wait||e.wait>120)throw e;
    for(let s=e.wait+1;s>0;s--){if(stopped())throw e;await pause(1000)}
  }
}

// ── View layer ─────────────────────────────────────────────────────────────
// h() describes an element, paint() changes only what differs on the page. Text enters as text
// nodes only, so a name or a message can never become markup.
const el=id=>document.getElementById(id);
const svgTags=new Set(['svg','path','g','circle','rect']);
const states=new Set(['value','checked','disabled','indeterminate','hidden']);
function h(sel,props,...kids){
  if(props===null||typeof props!=='object'||Array.isArray(props)||props.sel){if(props!==undefined)kids.unshift(props);props={}}
  const [tag,...names]=sel.split('.');
  return {sel,tag,key:props.key,props:{...props,class:[...names,props.class].filter(Boolean).join(' ')||null},
    kids:kids.flat(9).filter(x=>x||x===0).map(x=>typeof x==='object'?x:String(x))};
}
function dress(node,old,props){
  for(const k of new Set([...Object.keys(old),...Object.keys(props)])){
    const v=props[k];
    if(k==='key'||k==='born')continue;
    if(k==='count'){if(v!==old[k])roll(node,v);continue}
    if(k.startsWith('on')){
      const acts=node.acts??={};
      if(!(k in acts))node.addEventListener(k.slice(2),e=>acts[k]?.(e));
      acts[k]=v;
    }else if(k==='css'){
      for(const name in {...old.css,...v})if(old.css?.[name]!==v?.[name]){if(v?.[name]===undefined)node.style.removeProperty(name);else node.style.setProperty(name,v[name])}
    }else if(states.has(k)){
      const to=k==='value'?v??'':!!v;
      if(node[k]!==to)node[k]=to;
    }else if(old[k]!==v){
      if(v===undefined||v===null||v===false)node.removeAttribute(k);else node.setAttribute(k,v===true?'':v);
    }
  }
}
function paint(host,list){
  if(!host.shown)host.replaceChildren();
  const before=host.shown||new Map(),after=new Map(),tally={};
  for(const v of list){
    const kind=typeof v==='string'?'text':v.key===undefined?v.sel:v.sel+'|'+v.key,id=kind+'#'+(tally[kind]=(tally[kind]||0)+1),old=before.get(id);
    const node=old?.node||(typeof v==='string'?document.createTextNode(v):svgTags.has(v.tag)?document.createElementNS('http://www.w3.org/2000/svg',v.tag):document.createElement(v.tag));
    if(typeof v==='string'){if(old&&old.v!==v)node.data=v}
    else{
      dress(node,old?.v.props||{},v.props);
      paint(node,v.kids);
      if(v.tag==='select'&&node.value!==v.props.value)node.value=v.props.value;
      if(!old)v.props.born?.(node);
    }
    after.set(id,{v,node});before.delete(id);
  }
  for(const {node} of before.values())node.remove();
  let at=host.firstChild;
  for(const {node} of after.values())if(node===at)at=at.nextSibling;else host.insertBefore(node,at);
  host.shown=after;
}

// ── State ──────────────────────────────────────────────────────────────────
const S={me:null,board:null,drift:0,tab:'',busy:new Set(),toasts:[],box:null,find:{},open:new Set(),pick:new Set()};
let queued=false;
function draw(){
  if(queued)return;
  queued=true;
  queueMicrotask(()=>{queued=false;render()});
}
// One action at a time per button. Whatever goes wrong is said out loud, never swallowed.
async function run(key,act){
  if(S.busy.has(key))return;
  S.busy.add(key);draw();
  try{await act()}catch(e){toast(e.message,'bad')}
  finally{S.busy.delete(key);draw()}
}
let toastID=0;
function toast(text,kind='ok'){
  const t={id:++toastID,text,kind};
  S.toasts=[...S.toasts.slice(-2),t];draw();
  setTimeout(()=>{S.toasts=S.toasts.filter(x=>x!==t);draw()},kind==='bad'?9000:5000);
}
const now=()=>Math.floor(Date.now()/1000)+S.drift;

// ── Words and numbers ──────────────────────────────────────────────────────
const made=new Map(),once=(key,make)=>made.get(key)||made.set(key,make()).get(key),locale=()=>T('tr-TR','en-GB');
// Times are shown in the reader's own time zone.
const format=(options,fixed)=>t=>once((fixed||lang)+JSON.stringify(options),()=>new Intl.DateTimeFormat(fixed||locale(),options)).format(t*1000);
const num=n=>once(lang,()=>new Intl.NumberFormat(locale())).format(n||0);
const day=format({day:'numeric',month:'short'}),hour=format({hour:'2-digit',minute:'2-digit',hourCycle:'h23'}),fullTime=format({dateStyle:'short',timeStyle:'medium'},'sv-SE');
const moment=format({day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const when=t=>day(t)+' '+hour(t);
// English plural with its number: 1 channel, 2 channels
const some=(n,one)=>num(n)+' '+one+(n===1?'':'s');
function span(s){
  s=Math.max(0,Math.round(s));
  if(s<60)return s+T(' sn',' s');
  const m=Math.round(s/60),H=Math.floor(m/60),d=Math.floor(H/24),hours=n=>n+T(' sa',' h'),minutes=n=>n+T(' dk',' min');
  return d?T(d+' gün',some(d,'day'))+(H%24?' '+hours(H%24):''):H?hours(H)+(m%60?' '+minutes(m%60):''):minutes(m);
}
const list=(names,max=3,by=', ')=>names.length<=max?names.join(by):names.slice(0,max).join(by)+T(' ve '+(names.length-max)+' tane daha',' and '+(names.length-max)+' more');
// Turkish possessive after a number, as it is read aloud: %87’si, %40’ı, %53’ü
function suffix(n){
  const ones=['','i','si','ü','ü','i','sı','si','i','u'],tens=['','u','si','u','ı','si','ı','i','i','ı'];
  return '’'+(n===0?'ı':n%10?ones[n%10]:n%100?tens[n%100/10]:'ü');
}
const fold=s=>String(s).toLocaleLowerCase('tr').replaceAll('ı','i').normalize('NFD').replace(/\p{M}/gu,'');
const matches=(text,query)=>fold(text).includes(fold(query||'').trim());

// ── Parts ──────────────────────────────────────────────────────────────────
const icon=(d,name='')=>h('svg',{viewBox:'0 0 20 20',class:'icon '+name,'aria-hidden':'true'},h('path',{d}));
const icons={lock:'M6 9V6.5a4 4 0 0 1 8 0V9M5 9h10v8H5z',more:'m6 8 4 4 4-4',close:'m5 5 10 10M15 5 5 15',check:'m4 10.5 4 4 8-9',out:'M8 4H4v12h12v-4M11 4h5v5M16 4l-7 7'};
const btn=(text,act,{kind='',key=text,...more}={})=>h('button.btn',{key,type:'button',class:kind,...more,disabled:more.disabled||S.busy.has(key),'aria-busy':S.busy.has(key)&&!S.box?'true':null,onclick:()=>run(key,act)},text);
const link=(text,act,more={})=>btn(text,act,{kind:'plain',...more});
const mark=state=>h('i.mark',{'data-s':state,'aria-hidden':'true'});
const search=(key,label)=>h('input.search',{type:'search',value:S.find[key]||'',placeholder:label,'aria-label':label,oninput:e=>{S.find[key]=e.target.value;draw()}});
const tick=(label,on,change,{note='',disabled=false,key}={})=>h('label.tick',{key,'data-off':disabled||null},h('input',{type:'checkbox',checked:on,disabled,onchange:e=>change(e.target.checked)}),h('span',label,note&&h('small',note)));
// Filters that stand for a state wear its colour.
const segments=(name,value,choices,change)=>h('div.segments',{role:'group','aria-label':name},choices.map(([id,label,n,state])=>
  h('button',{key:id,type:'button','data-s':state,'aria-pressed':String(value===id),onclick:()=>{change(id);draw()}},label,n!==undefined&&h('span',num(n)))));
// The initials are drawn by the stylesheet, so a name is read and found only once.
const face=(name,done)=>h('i.face',{'aria-hidden':'true','data-done':done||null,'data-hue':String([...name].reduce((n,c)=>n+c.codePointAt(0),0)%4),'data-name':name.split(/[\s,]+/).slice(0,2).map(x=>[...x][0]||'').join('').toLocaleUpperCase('tr')});
const facts=(...rows)=>h('dl.facts',rows.filter(Boolean).map(([k,v])=>h('div',{key:k},h('dt',k),h('dd',v))));
const notice=(kind,...kids)=>h('div.notice',{'data-kind':kind,role:kind==='bad'?'alert':null},kids);
function bar(m){
  const s=m.stats||{},all=s.total||0,part=n=>all?n/all*100:0,fix=s.fix?Math.max(4,part(s.fix)):0,moved=Math.min(part((s.ok||0)+(s.skip||0)),100-fix);
  return h('div.bar',{role:'progressbar','aria-label':T(m.label+' ilerlemesi','Progress of '+m.label),'aria-valuemin':0,'aria-valuemax':100,'aria-valuenow':Math.floor(part(all-(s.left||0)))},
    h('i',{css:{'--w':moved+'%'}}),fix?h('i.fix',{css:{'--w':moved+fix+'%'}}):null);
}
async function copy(text,done){
  try{await navigator.clipboard.writeText(text);toast(done)}
  catch{S.box={title:T('Metni kopyala','Copy the text'),body:()=>[h('textarea.text',{readonly:true,rows:12,value:text,'aria-label':T('Metin','Text'),born:n=>n.select()})]};draw()}
}

// ── Dialogs ────────────────────────────────────────────────────────────────
// ask() resolves with the answers, or with null when the person changed their mind. "other" is a link for a third way out.
const ask=({form={},...box})=>new Promise(done=>{S.box={...box,form,done};draw()});
function closeBox(answer=null){
  const box=S.box;
  S.box=null;box?.done?.(answer);box?.closed?.();
  draw();
}
function dialog(){
  const box=S.box;
  if(!box)return [];
  return [h('div.boxhead',h('h2',{id:'boxTitle'},box.title),h('button.x',{type:'button','aria-label':T('Kapat','Close'),onclick:()=>closeBox()},icon(icons.close))),
    h('div.boxbody',box.body(box.form)),
    box.foot?h('div.boxfoot',box.foot(box.form)):box.ok&&h('div.boxfoot',box.other&&h('span',box.other()),
      h('button.btn',{type:'button',onclick:()=>closeBox()},box.back||T('Vazgeç','Cancel')),
      h('button.btn.main',{type:'button',disabled:box.ready&&!box.ready(box.form),onclick:()=>closeBox(box.form)},box.ok))].filter(Boolean);   // a dialog that only tells something has no buttons
}
