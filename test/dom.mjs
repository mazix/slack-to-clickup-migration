// A very small document: enough to run the real interface against the real Worker without a browser
// or packages. Layout, styles and focus are out of scope here.
import {clock,site} from './sim.mjs';

class Leaf{
  constructor(){this.parent=null}
  remove(){const p=this.parent;if(p){p.nodes.splice(p.nodes.indexOf(this),1);this.parent=null}}
  get nextSibling(){const s=this.parent?.nodes;return s?.[s.indexOf(this)+1]||null}
}
class Text extends Leaf{constructor(data){super();this.data=data}get textContent(){return this.data}}
class Element extends Leaf{
  constructor(tag){super();Object.assign(this,{tag,nodes:[],attributes:{},handlers:{},dataset:{},value:'',checked:false,disabled:false,hidden:false,open:false,clientWidth:1160});
    const map=this.styles={};this.style={setProperty(k,v){map[k]=v},removeProperty(k){delete map[k]}}}
  get firstChild(){return this.nodes[0]||null}
  get textContent(){return this.nodes.map(n=>n.textContent).join('')}
  insertBefore(n,ref){n.remove();const i=ref?this.nodes.indexOf(ref):-1;this.nodes.splice(i<0?this.nodes.length:i,0,n);n.parent=this}
  replaceChildren(){for(const n of [...this.nodes])n.remove()}
  setAttribute(k,v){this.attributes[k]=String(v)}
  removeAttribute(k){delete this.attributes[k]}
  toggleAttribute(k,on){if(on)this.setAttribute(k,'');else this.removeAttribute(k)}
  addEventListener(type,f){(this.handlers[type]??=[]).push(f)}
  fire(type,extra={}){for(const f of this.handlers[type]||[])f({target:this,...extra})}
  all(){return this.nodes.flatMap(n=>n instanceof Element?[n,...n.all()]:[])}
  querySelector(){return this.all().find(n=>'aria-current' in n.attributes)}
  showModal(){this.open=true}
  close(){if(this.open){this.open=false;setImmediate(()=>this.fire('close'))}}
  scrollIntoView(){}
  select(){}
}
// Opens the page for a signed-in or new client, exactly as the Worker serves it. The browser keeps what the
// page stores between visits.
export async function visit(client,language='tr-TR'){
  const kept=client.kept??=new Map();
  const html=await (await client.request('/')).text(),script=html.match(/<script type="module" nonce="[^"]+">([\s\S]+?)<\/script>/)[1];
  const nodes=new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(m=>[m[1],new Element('div')])),timers=[],copied=[];
  let pending=0,hash='',changed=()=>{};
  const ui={html,script,copied,redirect:'',reloaded:false,get page(){return page.document.documentElement},get lang(){return page.document.documentElement.lang},
    el:id=>nodes.get(id),text:(id='main')=>nodes.get(id).textContent,
    async settle(){for(let quiet=0;quiet<4;){await new Promise(done=>setImmediate(done));quiet=pending?0:quiet+1}},
    async advance(ms){clock.t+=ms/1000;const due=timers.filter(t=>t.at<=clock.t*1000);for(const t of due){timers.splice(timers.indexOf(t),1);t.f()}await ui.settle()},
    find:(tag,match,id='main')=>nodes.get(id).all().filter(n=>n.tag===tag&&match.test(n.textContent)),
    async click(match,id='main'){const b=[...ui.find('button',match,id)][0];if(!b)throw Error('no button '+match+' in: '+ui.text(id));if(b.disabled)throw Error(match+' is disabled');b.fire('click');await ui.settle()},
    async check(match,on=true,id='main'){const box=ui.find('label',match,id)[0]?.all().find(n=>n.tag==='input');if(!box)throw Error('no option '+match+' in: '+ui.text(id));box.checked=on;box.fire('change');await ui.settle()},
    async go(to){location.hash=to;await ui.settle()}};
  const location={origin:site,pathname:'/',get hash(){return hash&&'#'+hash},set hash(v){hash=String(v).replace(/^#/,'');changed()},assign(url){ui.redirect=url},reload(){ui.reloaded=true}};
  const page={location,localStorage:{getItem:k=>kept.get(k)??null,setItem:(k,v)=>{kept.set(k,String(v))}},document:{title:'Migration Center',hidden:false,documentElement:Object.assign(new Element('html'),{lang:''}),getElementById:ui.el,createElement:t=>new Element(t),createElementNS:(ns,t)=>new Element(t),createTextNode:t=>new Text(t),addEventListener(){}},
    fetch:async(url,o)=>{pending++;try{return await client.request(url,JSON.parse(o.body),{'Accept-Language':o.headers['Accept-Language']})}finally{pending--}},
    navigator:{language,clipboard:{writeText:async t=>{if(ui.noClipboard)throw Error('NotAllowedError');copied.push(t)}}},addEventListener:(type,f)=>{if(type==='hashchange')changed=f},scrollTo(){},history:{replaceState(){}},
    ResizeObserver:class{constructor(f){this.f=f}observe(){this.f()}},setTimeout:(f,ms=0)=>{timers.push({f,at:clock.t*1000+ms})},setInterval(){}};
  new Function(...Object.keys(page),'"use strict";'+script)(...Object.values(page));
  await ui.settle();
  return ui;
}
