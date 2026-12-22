// ── One vocabulary for the state of a conversation ─────────────────────────
// The crossing, the lists, the filters and the counters all read it from here.
const decisions=new Set(['target','members','guests','breaker','identity','error','scope']);
const waits=new Set(['perm','archive','reader','noclick']);
function phase(m){
  const s=m.stats||{},say=(key,text)=>({key,text});
  if(m.stage==='out')return say('out',T('Kapsam dışı','Left out'));
  if(m.stage==='done')return s.fix?say('look',T('Bitti, '+num(s.fix)+' mesaj kontrol bekliyor','Done, '+some(s.fix,'message')+' to check')):say('done',T('Bitti','Done'));
  if(decisions.has(m.code))return say('stop',T('Senden karar bekliyor','Needs your decision'));
  if(waits.has(m.code))return say('wait',T('İzin bekliyor','Waiting for permission'));
  if(m.code==='paused'||!m.run&&m.goal==='send')return say('paused',T('Duraklatıldı','Paused'));
  if(m.code==='ready'||m.stage==='send'&&m.goal!=='send')return say('ready',T('Başlatmaya hazır','Ready to start'));
  if(m.code==='quota')return say('move',m.next?T('Kota doldu, '+hour(m.next)+' sularında sürecek','Rate limit reached, continues around '+hour(m.next)):T('Kota doldu, birazdan sürecek','Rate limit reached, continues shortly'));
  if(m.code==='retry')return say('move',T('Kısa bir aradan sonra sürecek','Continues after a short break'));
  if(m.stage!=='send')return say('scan',s.ok?T('Yeni mesajlar aranıyor','Looking for new messages'):T('Geçmiş taranıyor','Scanning the history'));
  return say('move',T('Taşınıyor','Moving'));
}
// Where a person has to act, the server says why. Everything else is said by the state itself.
function stateText(m){
  if(!['wait','stop'].includes(m.phase.key)||!m.flag)return m.phase.text;
  const why=m.flag.replace(' · ',': ');
  return m.code==='error'&&m.next?why.replace(/\.?$/,'. ')+T(hour(m.next)+' sularında yeniden denenecek.','Trying again around '+hour(m.next)+'.'):why;
}
const share=m=>{const s=m.stats||{};return s.total?1-(s.left||0)/s.total:0};
const percent=x=>T('%'+Math.floor(x*100),Math.floor(x*100)+'%');
const sum=(moves,key)=>moves.reduce((n,m)=>n+(m.stats?.[key]||0),0);

// ── The crossing ───────────────────────────────────────────────────────────
// Two big chat bubbles: theirs on the left in grey, ours on the right in the company's colour. Their
// sizes follow the messages on each side, and every conversation is one small bubble on its way.
const logos={slack:'{{slacklogo}}',click:'{{clicklogo}}'};
let seaWidth=0,tip=null;
const between=(x,min,max)=>Math.max(min,Math.min(max,x));
function plan(items,W){
  const narrow=W<760,left=[],way=[],right=[],pad=narrow?18:24,head=94,step=48,spots=new Map(),lanes=[];
  for(const x of items)(['done','look'].includes(x.phase.key)?right:x.phase.key==='move'||x.m.stats?.ok?way:left).push(x);
  way.sort((a,b)=>share(b.m)-share(a.m));
  const shown=way.slice(0,narrow?4:6),back=[...way.slice(shown.length),...left];
  const moved=sum(items.map(x=>x.m),'ok'),open=sum(items.map(x=>x.m),'left'),part=moved+open?moved/(moved+open):right.length/Math.max(1,items.length);
  const water=narrow?0:shown.length?Math.max(360,W*.4):20,land=W-water;
  const L=narrow?Math.round(W*.92):Math.round(between(land*(1-part),Math.min(250,land/2),land-Math.min(270,land/2))),R=narrow?L:land-L;
  const cols=(w,cell)=>Math.max(1,Math.floor((w-pad*2+4)/cell)),rows=(n,w,cell)=>Math.ceil(n/cols(w,cell))*cell*.86;
  const room=narrow?170:Math.max(104,shown.length*step-head-pad);
  let cell=46;
  while(cell>8&&Math.max(rows(back.length,L,cell),rows(right.length,R,cell))>room)cell-=2;
  const size=cell>24?cell-7:cell>12?cell-5:cell-2,box=(n,w)=>pad*2+head+Math.max(rows(n,w,cell),cell*.86)-(cell-size);
  const pile=(group,w,x0,y0,mirrored)=>group.forEach((x,i)=>{
    const c=i%cols(w,cell),r=Math.floor(i/cols(w,cell));
    spots.set(x.id,{x:mirrored?x0+w-pad-c*cell-size:x0+pad+c*cell,y:y0+pad+head+r*cell*.86,size});
  });
  const lane=(x,i,top,x0,x1)=>{
    const p=share(x.m),y=top+i*step;
    spots.set(x.id,{x:x0+p*(x1-x0)-10,y:y+21,size:20});
    lanes.push({x,y,x0,w:x1-x0,p});
  };
  const a={side:'slack',n:back.length+shown.length,x:0,y:0,w:L,h:box(back.length,L)},b={side:'click',n:right.length,x:W-R,y:0,w:R,h:box(right.length,R)};
  let height;
  if(narrow){
    shown.forEach((x,i)=>lane(x,i,a.h+16,4,W-4));
    b.y=a.h+(shown.length?shown.length*step+20:12);height=b.y+b.h;
  }else{
    height=a.h=b.h=Math.max(a.h,b.h,shown.length*step+16);
    shown.forEach((x,i)=>lane(x,i,(height-shown.length*step)/2+4,L+34,W-R-34));
  }
  pile(back,L,0,a.y,false);pile(right,R,b.x,b.y,true);
  return {height,lands:[a,b],lanes,spots,more:way.length-shown.length};
}
const watch=node=>new ResizeObserver(()=>{if(node.clientWidth!==seaWidth){seaWidth=node.clientWidth;draw()}}).observe(node);
function crossing(items,unit,open){
  const W=seaWidth||1160,shown=items.filter(x=>x.phase.key!=='out'),p=plan(shown,W),moves=shown.map(x=>x.m),px=n=>Math.round(n*10)/10+'px';
  const count={slack:sum(moves,'left'),click:sum(moves,'ok')},units=n=>unit==='channel'?T(num(n)+' kanal',some(n,'channel')):T(num(n)+' sohbet',some(n,'conversation'));
  return h('div.sea',{born:watch,role:'img','aria-label':T('Slack’te '+num(count.slack)+' mesaj kaldı, '+num(count.click)+' mesaj ClickUp’a ulaştı',some(count.slack,'message')+' left in Slack, '+some(count.click,'message')+' arrived in ClickUp'),css:{'--h':px(p.height)},onpointerleave:()=>{if(tip){tip=null;draw()}}},
    p.lands.map(l=>h('div.land',{key:l.side,'data-side':l.side,css:{'--x':px(l.x),'--y':px(l.y),'--w':px(l.w),'--h':px(l.h)}},
      h('span.where',h('img',{src:logos[l.side],alt:''}),l.side==='slack'?T('Slack’te','In Slack'):T('ClickUp’ta','In ClickUp')),
      h('strong',num(count[l.side]),h('span',T('mesaj',count[l.side]===1?'message':'messages'))),h('span.unit',units(l.n)+(l.side==='slack'&&p.more>0?T(', '+p.more+' tanesi daha yolda',', '+p.more+' more on the way'):'')))),
    p.lanes.map(l=>h('div.lane',{key:l.x.id,'data-s':l.x.phase.key,css:{'--x':px(l.x0),'--y':px(l.y),'--w':px(l.w),'--p':String(l.p)}},
      h('span.laneName',l.x.m.label),h('span.laneNote',l.x.phase.key==='move'?percent(l.p):l.x.phase.text),h('i.track',h('i.wake')))),
    shown.map(x=>{
      const at=p.spots.get(x.id);
      return h('i.bubble',{key:x.id,'data-s':x.phase.key,css:{'--x':px(at.x),'--y':px(at.y),'--size':px(at.size)},onclick:()=>open(x),
        onpointerenter:()=>{tip={x:at.x+at.size/2,y:at.y,text:x.m.label+': '+x.phase.text};draw()}});
    }),
    tip&&h('span.tip',{css:{'--x':px(between(tip.x,110,W-110)),'--y':px(tip.y)}},tip.text));
}
const legendText=()=>({scan:T('Taranıyor','Scanning'),ready:T('Hazır','Ready'),wait:T('İzin bekliyor','Waiting for permission'),stop:T('Karar bekliyor','Needs a decision'),paused:T('Duraklatıldı','Paused'),
  move:T('Taşınıyor','Moving'),look:T('Kontrol bekliyor','To check'),done:T('Bitti','Done'),out:T('Kapsam dışı','Left out')});
function legend(items,open){
  const n={};
  for(const x of items)n[x.phase.key]=(n[x.phase.key]||0)+1;
  return h('div.legend',Object.entries(legendText()).filter(([k])=>n[k]).map(([k,text])=>h('button',{key:k,type:'button',onclick:()=>open(k)},mark(k),text,h('b',num(n[k])))));
}
