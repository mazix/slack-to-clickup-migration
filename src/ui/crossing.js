// ── One vocabulary for the state of a conversation ─────────────────────────
// The crossing, the lists, the filters and the counters all read it from here.
const decisions=new Set(['lost','target','members','guests','breaker','identity','error','scope']);
const waits=new Set(['perm','archive','reader','noclick']);
const cancelled=n=>n?T('İptal edildi, '+num(n)+' mesajı ClickUp’ta','Cancelled, '+some(n,'message')+' in ClickUp'):T('İptal edildi','Cancelled');
// When permissions change, the server looks at the channel again within a minute. Until then its authors tell who is missing.
const wanting=m=>m.code==='perm'&&!m.next&&m.authors?.length?m.authors.filter(a=>a.state==='wait').map(a=>a.name):null;
function phase(m){
  const s=m.stats||{},say=(key,text)=>({key,text});
  if(m.stage==='out')return say('out',m.code==='cancel'?cancelled(s.ok):T('Kapsam dışı','Left out'));
  if(m.stage==='done'&&m.code!=='lost')return s.fix?say('look',T('Bitti, '+num(s.fix)+' mesaj kontrol bekliyor','Done, '+some(s.fix,'message')+' to check')):say('done',T('Bitti','Done'));
  if(m.code==='decide')return say('held',T('Bekletiliyor','Held back'));
  if(decisions.has(m.code))return say('stop',T('Senden karar bekliyor','Needs your decision'));
  if(wanting(m)?.length===0)return say('move',T('İzinler tamam, birazdan sürecek','Permissions are complete, continues shortly'));
  if(waits.has(m.code))return say('wait',T('İzin bekliyor','Waiting for permission'));
  if(m.code==='paused'||!m.run&&m.goal==='send')return say('paused',T('Duraklatıldı','Paused'));
  if(m.code==='ready'||m.stage==='send'&&m.goal!=='send'&&!m.run)return say('ready',T('Başlatmaya hazır','Ready to start'));
  if(m.stage==='send'&&m.goal!=='send')return say('scan',T('ClickUp’taki mesajlar sayılıyor','Counting the messages in ClickUp'));
  if(m.code==='quota')return say('move',m.next?T('Kota doldu, '+hour(m.next)+' sularında sürecek','Rate limit reached, continues around '+hour(m.next)):T('Kota doldu, birazdan sürecek','Rate limit reached, continues shortly'));
  if(m.code==='retry')return say('move',T('Kısa bir aradan sonra sürecek','Continues after a short break'));
  if(m.stage!=='send')return say('scan',s.ok?T('Yeni mesajlar aranıyor','Looking for new messages'):T('Geçmiş taranıyor','Scanning the history'));
  return say('move',T('Taşınıyor','Moving'));
}
// Why a channel does not move by default. The numbers of both sides stand next to it.
const whyHeld=({stats:{archived,there}})=>[archived&&T('Slack’te arşivlenmiş.','Archived in Slack.'),there?.n===null?T('ClickUp’taki mesajları sayılamadı.','Its messages in ClickUp could not be counted.'):there?.n>0&&(there.same?T('ClickUp’ta zaten mesajı var.','Has messages in ClickUp already.'):T('ClickUp’ta benzer adlı bir kanalda mesaj var.','ClickUp has messages in a channel with a similar name.'))].filter(Boolean).join(' ');
// Where a person has to act, the server says why. Everything else is said by the state itself.
function stateText(m){
  if(m.phase.key==='held')return whyHeld(m);
  if(!['wait','stop'].includes(m.phase.key)||!m.flag)return m.phase.text;
  if(wanting(m))return T('İzin bekleniyor: ','Waiting for permission: ')+list(wanting(m),3);
  const why=m.flag.replace(' · ',': ');
  return m.code==='error'&&m.next?why.replace(/\.?$/,'. ')+T(hour(m.next)+' sularında yeniden denenecek.','Trying again around '+hour(m.next)+'.'):why;
}
const share=m=>{const s=m.stats||{};return s.total?1-(s.left||0)/s.total:0};
const percent=x=>T('%'+Math.floor(x*100),Math.floor(x*100)+'%');
const sum=(moves,key)=>moves.reduce((n,m)=>n+(m.stats?.[key]||0),0);

// ── The line between the two worlds ────────────────────────────────────────
// Every page opens on the same band: Slack's colours on the left, ClickUp's on the right. The line stands
// where the migration stands and moves left as messages arrive. The header repeats it at the top of the window.
let line=null;
function setLine(arrived){
  const at=arrived>=1?-.14:Math.max(.05,Math.min(.95,1-arrived));
  if(line===null||Math.abs(at-line)>=.004)line=at;   // smaller steps cannot be seen
}
const lined=()=>line===null?{}:{'--f':line.toFixed(4)};
// Waves in the header and on the stage run on one clock, so they meet without a step.
const inStep=node=>{for(const a of node.getAnimations?.({subtree:true})||[])a.startTime=0};
const ghosts=[[10,180,96,-20],[44,320,140,-95],[72,130,78,-52],[20,240,118,-66],[56,200,104,-12]];
const tide=plain=>h('div.tide',{key:'tide','aria-hidden':'true',born:inStep},h('i.wave.c'),h('i.wave.b'),h('i.wave.a'),h('b.shore'),h('b.glow'),
  !plain&&h('b.ghosts',ghosts.map(([y,size,t,at],i)=>h('i.ghost',{key:i,css:{'--y':y+'%','--size':size+'px','--t':t+'s','--at':at+'s'}}))));
const stage=(title,lead,{acts=[],more=null,wide=false}={})=>h('div.stage',{key:'stage',css:lined()},tide(),h('div.top'+(wide?'.wide':''),{key:S.tab},h('h1',title),h('p.lead',lead),h('div.actions',acts)),more);

// ── The crossing ───────────────────────────────────────────────────────────
// Left the messages still in Slack, right the ones in ClickUp, below them a lane for every conversation on
// its way. Each small bubble is one conversation. Its colour and its sign tell its state.
const logos={slack:'{{slacklogo}}',click:'{{clicklogo}}'};
let seaWidth=0,tip=null;
const between=(x,min,max)=>Math.max(min,Math.min(max,x));
function plan(items,W){
  const narrow=W<760,left=[],way=[],right=[],step=47,spots=new Map();
  for(const x of items)(['done','look'].includes(x.phase.key)?right:x.phase.key==='move'||x.m.stats?.ok?way:left).push(x);
  way.sort((a,b)=>share(b.m)-share(a.m));
  const shown=way.slice(0,narrow?4:5),back=[...way.slice(shown.length),...left],moves=items.map(x=>x.m),count={slack:sum(moves,'left'),click:sum(moves,'ok')};
  // The number needs its room, the bubbles share the rest.
  const text=n=>Math.max(narrow?0:236,num(n).length*(narrow?20:24)+84),wide=[text(count.slack),text(count.click)],gap=26,tall=narrow?112:98;
  const free=W-wide[0]-wide[1]-gap*2-40,part=back.length+right.length?between(back.length/(back.length+right.length),.22,.78):.5;
  const room=narrow?[W*.94,W*.94]:[free*part,free*(1-part)],groups=[back,right];
  const cols=(i,cell)=>Math.max(1,Math.floor((room[i]+4)/cell)),rows=(i,cell)=>Math.ceil(groups[i].length/cols(i,cell));
  let cell=40;
  while(cell>8&&Math.max(rows(0,cell),rows(1,cell))*cell*.92>tall)cell-=2;
  const size=cell>22?cell-6:cell>12?cell-4:cell-2,high=i=>rows(i,cell)*cell*.92;
  const pile=(i,x0,y0,mirrored)=>groups[i].forEach((x,n)=>{
    const c=n%cols(i,cell),r=Math.floor(n/cols(i,cell));
    spots.set(x.id,{x:mirrored?x0-c*cell-size:x0+c*cell,y:y0+r*cell*.92,size});
  });
  const banks=[{side:'slack',n:back.length+shown.length,x:0,y:0,w:narrow?W:wide[0]},{side:'click',n:right.length,x:narrow?0:W-wide[1],y:0,w:narrow?W:wide[1]}];
  let top;
  if(narrow){
    pile(0,2,104,false);
    top=104+high(0)+(back.length?14:0);banks[1].y=top+shown.length*step+(shown.length?22:6);
    pile(1,W-2,banks[1].y+100,true);
  }else{
    for(const i of [0,1])pile(i,i?W-wide[1]-gap:wide[0]+gap,Math.max(0,(tall-high(i))/2)+4,!!i);
    top=124;
  }
  const lanes=shown.map((x,i)=>{
    const y=top+i*step,p=share(x.m);
    spots.set(x.id,{x:between(p*W-13,0,W-26),y:y+20,size:26});
    return {x,y,p};
  });
  return {height:narrow?banks[1].y+100+high(1):shown.length?top+shown.length*step:104,banks,lanes,spots,count,more:way.length-shown.length};
}
const watch=node=>new ResizeObserver(()=>{if(node.clientWidth&&node.clientWidth!==seaWidth){seaWidth=node.clientWidth;draw()}}).observe(node);
function crossing(items,unit,open){
  const W=seaWidth||Math.min(1160,(globalThis.innerWidth||1200)-40),shown=items.filter(x=>x.phase.key!=='out'),p=plan(shown,W),px=n=>Math.round(n*10)/10+'px';
  const {count}=p,units=n=>unit==='channel'?T(num(n)+' kanal',some(n,'channel')):T(num(n)+' sohbet',some(n,'conversation'));
  return h('div.sea',{key:'sea',born:watch,role:'img','aria-label':T('Slack’te '+num(count.slack)+' mesaj kaldı, '+num(count.click)+' mesaj ClickUp’a ulaştı',some(count.slack,'message')+' left in Slack, '+some(count.click,'message')+' arrived in ClickUp'),css:{'--h':px(p.height)},onpointerleave:()=>{if(tip){tip=null;draw()}}},
    p.banks.map(l=>h('div.bank',{key:l.side,'data-side':l.side,css:{'--x':px(l.x),'--y':px(l.y),'--w':px(l.w)}},
      h('span.where',h('img',{src:logos[l.side],alt:''}),l.side==='slack'?T('Slack’te','In Slack'):T('ClickUp’ta','In ClickUp')),
      h('strong',h('span',{count:count[l.side]},num(count[l.side])),h('i',T('mesaj',count[l.side]===1?'message':'messages'))),h('span.unit',units(l.n)+(l.side==='slack'&&p.more>0?T(', '+p.more+' tanesi daha yolda',', '+p.more+' more on the way'):'')))),
    p.lanes.map(({x,y,p:at},i)=>h('div.lane',{key:x.id,'data-s':x.phase.key,css:{'--y':px(y),'--p':String(at),'--pace':(4.2+i*.7).toFixed(1)+'s'}},
      // Only a transfer that is sending right now has messages on the water.
      x.phase.key==='move'&&!['quota','retry'].includes(x.m.code)&&h('span.stream',h('b',{key:'l'},h('i')),h('b',{key:'r'},h('i'))),
      h('span.laneName',x.m.label),h('span.laneNote',x.phase.key==='move'?percent(at):x.phase.text),h('i.track',h('i.wake')))),
    shown.map((x,i)=>{
      const at=p.spots.get(x.id);
      return h('i.bubble',{key:x.id,'data-s':x.phase.key,'data-tiny':at.size<18||null,css:{'--x':px(at.x),'--y':px(at.y),'--size':px(at.size),'--i':String(i%17)},onclick:()=>open(x),
        onpointerenter:()=>{tip={x:at.x+at.size/2,y:at.y,text:x.m.label+': '+x.phase.text};draw()}});
    }),
    tip&&h('span.tip',{css:{'--x':px(between(tip.x,110,W-110)),'--y':px(tip.y)}},tip.text));
}
const legendText=()=>({move:T('Taşınıyor','Moving'),ready:T('Hazır','Ready'),wait:T('İzin bekliyor','Waiting for permission'),stop:T('Karar bekliyor','Needs a decision'),scan:T('Taranıyor','Scanning'),paused:T('Duraklatıldı','Paused'),
  look:T('Kontrol bekliyor','To check'),done:T('Bitti','Done'),held:T('Bekletiliyor','Held back'),out:T('Kapsam dışı','Left out')});
// The states as large bubbles with their counts. Each opens the list behind it.
function legend(items,open){
  const n={};
  for(const x of items)n[x.phase.key]=(n[x.phase.key]||0)+1;
  return h('div.tiles',Object.entries(legendText()).filter(([k])=>n[k]).map(([k,text],i)=>h('button.tile',{key:k,type:'button','data-s':k,css:{'--i':String(i)},onclick:()=>open(k)},h('b',{count:n[k]},num(n[k])),h('span',text))));
}
