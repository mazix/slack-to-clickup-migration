// ── Overview ───────────────────────────────────────────────────────────────
// How fast this page saw messages arrive lately, so pauses and parallel work are included.
const trail=[];
function pace(moves){
  const t=now(),ok=sum(moves,'ok');
  if(!trail.length||t-trail.at(-1).t>=10)trail.push({t,ok});
  while(trail.length>1&&t-trail[0].t>600)trail.shift();
  const seconds=t-trail[0].t,gain=ok-trail[0].ok;
  return seconds>=90&&gain>0?gain/seconds*60:sum(moves.filter(m=>m.phase.key==='move'),'rate');
}
const reveal=id=>setTimeout(()=>el(id)?.scrollIntoView({block:'start'}),80);
const showChannels=state=>{S.find.state=groupOf[state]??state;S.find.channel='';location.hash='kanallar'};
function overview(){return S.me.admin?adminOverview():staffOverview()}
function adminOverview(){
  const all=channels(),inside=all.filter(m=>m.phase.key!=='out'),on=k=>inside.filter(m=>m.phase.key===k),moving=on('move'),done=[...on('done'),...on('look')];
  const total=sum(inside,'total'),left=sum(inside,'left'),pct=total?Math.floor((total-left)/total*100):0,speed=pace(inside),open=sum(moving,'left');
  const ready=on('ready'),scanning=on('scan'),act=inside.filter(m=>groups.act(m)&&!forOwner(m)),waiting=waitingAuthors(inside.filter(m=>m.code==='perm')),closed=done.length===inside.length&&!on('look').length,own=steps();
  const lead=[
    !inside.length&&'Bir kanala izin verildiğinde geçmişi taranır, aktarımı sen başlatırsın.',
    left>0&&num(left)+' mesaj kaldı.',
    moving.length>0&&speed>1&&'Süren aktarımlar yaklaşık '+span(open/speed*60)+' içinde biter.',
    scanning.length>0&&num(scanning.length)+' kanal hâlâ taranıyor, toplam artabilir.',
    closed&&inside.length>0&&'Kanallar tamam. Slack’i kapatmadan önce aşağıdaki listeyi gözden geçir.'].filter(Boolean).join(' ');
  return [h('div.top.wide',h('h1',!inside.length?'Geçiş henüz başlamadı':closed?'Bütün kanallar ClickUp’ta':total?'Geçişin %'+pct+suffix(pct)+' tamam':'Kanallar taranıyor'),h('p.lead',lead),
      h('div.actions',!inside.length&&h('a.btn.main',{href:'#izinler'},'Kanal izni ver'),
        ready.length>0&&btn(ready.length===1?ready[0].label+' kanalını başlat':num(ready.length)+' hazır kanalı başlat',()=>startMoves(ready),{kind:'main',key:'start-ready'}),
        waiting.size>0&&btn('Bekleyen '+num(waiting.size)+' kişiye hatırlatma kopyala',()=>askAuthors(inside.filter(m=>m.code==='perm')),{key:'ask-overview'}))),
    health(),
    inside.length>0&&h('section.crossing',{key:'sea'},crossing(asItems(inside),'kanal',x=>{S.open.add(x.id);showChannels(x.phase.key);reveal('c-'+x.id)}),legend(asItems(all),showChannels)),
    act.length>0&&h('section',{key:'act'},h('h2','Senden karar bekleyenler'),h('ul.rows.moves',act.slice(0,12).map(m=>h('li',{key:m.id},mark(m.phase.key),h('div',h('strong',m.label),h('span',stateText(m))),h('div.acts',nextStep(m))))),
      act.length>12&&link('Hepsini gör ('+num(act.length)+')',()=>showChannels('act'))),
    hourly(),
    S.me.owner&&inside.length>0&&exitList(inside),
    own.todo>0&&h('section',{key:'own'},h('h2','Kendi adımların'),own.rows)];
}
// Can Slack be closed? Every line is counted from live data, none is ticked by hand.
function exitList(inside){
  const c=S.coverage,p=S.people,openly=(c||[]).filter(x=>!x.archived),kept=(c||[]).length-openly.length;
  const finished=inside.filter(m=>['done','look'].includes(m.phase.key)).length,fix=sum(inside,'fix'),dm=(p||[]).reduce((n,x)=>({n:n.n+(x.dms?.n||0),done:n.done+(x.dms?.done||0)}),{n:0,done:0});
  const away=(p||[]).filter(x=>!x.dms);
  return h('section',{key:'exit'},h('h2','Slack’i kapatmaya hazır mıyız?'),
    h('ul.rows.exit',
      line('cover',c?!openly.length:null,'Bütün kanallar kapsamda',!c?'Karşılaştırılıyor…':openly.length?num(openly.length)+' kanala henüz kimse izin vermedi.':kept?'Arşivdeki '+num(kept)+' kanal Slack’te kalacak.':'Açıkta kanal yok.',btn('Kanalları gör',()=>{showChannels('');reveal('kapsam')},{key:'see-cover'})),
      line('moves',finished===inside.length,'Kanal aktarımları bitti',num(finished)+' / '+num(inside.length)+' kanal bitti.',btn('Kalanları gör',()=>showChannels(['act','wait','ready','move'].find(k=>inside.some(m=>groups[k](m)))||''),{key:'see-moves'})),
      line('fix',!fix,'Kontrol bekleyen mesaj yok',fix?num(fix)+' mesaj için karar ver.':'Hepsi yerine ulaştı.',btn('İncele',()=>showChannels('act'),{key:'see-fix'})),
      line('dms',p?!away.length&&dm.done===dm.n:null,'Özel sohbetler taşındı',!p?'Kişiler eşleştiriliyor…':(dm.n?num(dm.done)+' / '+num(dm.n)+' sohbet bitti. ':'')+(away.length?num(away.length)+' kişi henüz sohbetlerini taşımadı.':''),h('a.btn',{href:'#kisiler'},'Kişileri gör')),
      line('last',null,'Son eşitleme','Slack’i yazmaya kapattıktan sonra bir kez daha çalıştır. Yalnızca eksik mesajlar taşınır.',
        btn('Yeni mesajları al',async()=>{
          const list=channels().filter(m=>m.phase.key==='done');
          if(await ask({title:num(list.length)+' kanalda yeni mesajları al',ok:'Başlat',body:()=>[h('p','Biten kanalların geçmişi yeniden taranır, eksik mesajlar taşınır. Daha önce gelenler ikinci kez gönderilmez.')]}))await syncMoves(list);
        },{key:'last-sync',disabled:!inside.some(m=>m.phase.key==='done')}))));
}
function health(){
  const x=S.board.health;
  if(!x)return null;
  const quiet=now()-x.cron;
  if(!x.cron)return notice('bad',h('b','Arka plan görevi hiç çalışmadı.'),' Cloudflare’de Worker’a * * * * * zamanlamasıyla bir Cron Trigger ekle. O zamana kadar aktarım yalnızca bu sayfa açıkken ilerler.');
  if(quiet>Math.max(300,x.every*2.5))return notice('bad',h('b','Arka plan görevi '+span(quiet)+' önce durdu.'),' Cloudflare’de Cron Trigger ayarını kontrol et. Bu sayfa açıkken aktarım yine de ilerler.');
  if(x.every>150)return notice('warn',h('b','Arka plan görevi '+span(x.every)+' arayla çalışıyor.'),' Aktarımın hızlanması için Cron Trigger’ı * * * * * yap.');
  return null;
}
// What this person still has to do, for employees and administrators alike.
function steps(){
  const b=S.board,me=S.me,dms=b.dms,finished=dms.filter(m=>m.stage==='done').length,ended=dms.filter(m=>m.code==='reader').length;
  return {todo:[b.needs.length>0,!me.dmPermission&&!me.dmUnknown,!dms.length||ended>0].filter(Boolean).length,rows:h('ul.rows.exit',
    line('needs',!b.needs.length,'Kanallarına izin ver',b.needs.length?num(b.needs.length)+' kanal senin iznini bekliyor: '+list(b.needs.map(n=>n.entry.label)):'Şu anda senden izin bekleyen kanal yok.',
      btn(b.needs.length===1?'İzin ver':num(b.needs.length)+' kanala izin ver',()=>allowChannels(b.needs),{kind:'main',key:'need-overview'})),
    line('dm',me.dmPermission,'DM izni ver',me.dmPermission?until(me.dmExpires):'İsteğe bağlı. Sohbet arkadaşların, senin yazdıklarını senin hesabından taşıyabilir.',btn('DM izni ver',allowDM,{disabled:!me.vault,key:'dm-overview'})),
    line('dms',dms.length>0&&!ended,'Sohbetlerini taşı',ended?num(ended)+' sohbetin aktarımı durdu, iznini yenilemen gerekiyor.':dms.length?num(finished)+' / '+num(dms.length)+' sohbet bitti.':'Birebir ve grup sohbetlerini, kendine yazdığın notları seç.',
      h('a.btn',{href:'#sohbetler'},ended?'İzni yenile':'Sohbetleri seç')))};
}
const line=(key,ok,title,note,act)=>h('li',{key,'data-ok':ok===null?null:String(!!ok)},h('i.box',{'aria-hidden':'true'},!!ok&&icon(icons.check)),h('div',h('strong',title),h('span',note)),h('div.acts',!ok&&act));
function staffOverview(){
  const dms=S.board.dms.map(m=>({...m,phase:phase(m)})),allowed=S.board.grants.filter(g=>g.active&&g.move).map(g=>({id:g.id,label:g.label,goal:g.move.code==='ready'?'scan':'send',...g.move}));
  // Conversations come first. Someone who only allowed channels sees those instead.
  const shown=dms.length?asItems(dms):asItems(allowed.map(m=>({...m,phase:phase(m)}))),left=sum(dms,'left'),stuck=dms.filter(groups.act),{todo,rows}=steps(),details=()=>{location.hash=dms.length?'sohbetler':'izinler'};
  return [h('div.top',h('h1',todo?'Senden '+['','bir','iki','üç'][todo]+' adım bekleniyor':left?'Mesajların yolda':'Senden beklenen bir şey kalmadı'),
      h('p.lead',todo?'Tamamladıklarından sonrası arka planda ilerler, sayfayı kapatabilirsin.':left?num(left)+' mesajın sırada. Sayfayı kapatabilirsin, aktarım arka planda sürüyor.':'Yeni bir izin gerekirse burada görürsün.')),
    h('section',{key:'todo'},rows),
    shown.length>0&&h('section.crossing',{key:'sea'},crossing(shown,dms.length?'sohbet':'kanal',details),legend(shown,details)),
    stuck.length>0&&h('section',{key:'stuck'},h('h2','Senden karar bekleyenler'),h('ul.rows.moves',stuck.map(m=>h('li',{key:m.id},mark(m.phase.key),h('div',h('strong',m.label),h('span',stateText(m))),h('div.acts',dmActs(m))))))];
}

// ── Frame ──────────────────────────────────────────────────────────────────
const tabs=[['ozet','Genel bakış',overview,null,()=>S.me.owner&&S.people&&now()-S.peopleAt>60&&loadPeople().catch(()=>{})],['kanallar','Kanallar',channelsView,me=>me.admin],['kisiler','Kişiler',peopleView,me=>me.owner,()=>now()-(S.peopleAt||0)<60||run('people',loadPeople)],
  ['kayitlar','Kayıtlar',recordsView,me=>me.owner,()=>run('events',loadEvents)],['sohbetler','Sohbetler',dmsView,null,()=>S.dms||loadDMs()],['izinler','İzinler',permitsView,null,()=>S.channels||run('catalog',catalog)]];
const allowedTabs=()=>tabs.filter(t=>!t[3]||t[3](S.me));
function route(){
  const next=allowedTabs().find(t=>t[0]===location.hash.slice(1))||tabs[0];
  if(S.tab===next[0])return;
  S.tab=next[0];S.pick.clear();tip=null;
  scrollTo(0,0);
  next[4]?.();
  draw();
  setTimeout(()=>el('nav').querySelector('[aria-current]')?.scrollIntoView({inline:'center',block:'nearest'}),50);
}
const title=document.title;
const headline=()=>{const m=channels().filter(x=>x.phase.key!=='out'),t=sum(m,'total');return t?'%'+Math.floor((t-sum(m,'left'))/t*100):'Hazırlık'};
async function leave(){await api('logout');S.board=null;trail.length=0;location.hash='';await boot()}
// Messages per hour over the last two days: shows at a glance whether the night was used.
let hourTip=null;
function hourly(){
  const rows=S.board.hours;
  if(rows.length<3)return null;
  const last=Math.floor(now()/3600),by=new Map(rows),bars=Array.from({length:48},(_,i)=>({t:last-47+i,n:by.get(last-47+i)||0})),top=Math.max(...bars.map(b=>b.n)),peak=bars.findIndex(b=>b.n===top);
  const label=b=>when(b.t*3600),pick=i=>()=>{hourTip=i;draw()};
  const x=S.board.health;
  return h('section',{key:'hours'},h('h2','Saat saat taşınan mesajlar'),
    x?.cron>0&&h('p.hint','Aktarım sen yokken de sürer. Arka plan görevi en son '+span(now()-x.cron)+' önce çalıştı.'),
    h('div.hours',{role:'img','aria-label':'Son 48 saatte '+num(bars.reduce((n,b)=>n+b.n,0))+' mesaj taşındı, en yoğun saat '+label(bars[peak]),onpointerleave:pick(null)},
      bars.map((b,i)=>h('div.hour',{key:b.t,'data-on':hourTip===i?true:null,css:{'--p':String(top?b.n/top:0)},onpointerenter:pick(i)},
        (hourTip===null?i===peak:hourTip===i)&&h('span.value',{'data-side':i<4?'start':i>43?'end':null},hourTip===null?num(b.n):[h('b',num(b.n)+' mesaj'),' '+label(b)]),h('i'),
        ['00:00','12:00'].includes(hour(b.t*3600))&&h('span.when',{'data-side':i>43?'end':null},hour(b.t*3600)==='12:00'?'12:00':day(b.t*3600))))),
    h('details.numbers',h('summary','Sayıları göster'),h('div.scroll',h('table',h('thead',h('tr',h('th',{scope:'col'},'Saat'),h('th',{scope:'col'},'Mesaj'))),h('tbody',bars.filter(b=>b.n).reverse().map(b=>h('tr',{key:b.t},h('td',label(b)),h('td',num(b.n)))))))));
}
function render(){
  const ready=S.me?.ready&&S.board;
  paint(el('nav'),ready?allowedTabs().map(t=>h('a',{key:t[0],href:'#'+t[0],'aria-current':S.tab===t[0]?'page':null},t[1],t[0]==='ozet'&&S.board.needs.length>0&&h('b.dot',{title:'İznin bekleniyor'},num(S.board.needs.length)))):[]);
  paint(el('account'),S.me?.slack?[h('span',S.me.email),h('button.btn',{type:'button',disabled:S.busy.has('leave'),onclick:()=>run('leave',leave)},'Çıkış')]:[]);
  paint(el('main'),!S.me?[S.fault?notice('bad',S.fault,' ',link('Yeniden dene',boot)):h('p.quiet','Yükleniyor…')]:!S.me.ready?startView()
    :!S.board?[S.fault?notice('bad',S.fault,' ',link('Yeniden dene',boot)):h('p.quiet','Durum yükleniyor…')]:[S.fault&&notice('bad',S.fault+' Birazdan kendiliğinden yeniden denenecek.'),S.me.message&&notice('bad',S.me.message),!S.me.vault&&notice('bad','MIGRATION_KEY tanımlı değil. İzin ve aktarım çalışmaz.'),...(tabs.find(t=>t[0]===S.tab)||tabs[0])[2]()].filter(Boolean));
  paint(el('toasts'),S.toasts.map(t=>h('div.toast',{key:t.id,'data-kind':t.kind},t.text)));
  document.title=(ready&&S.me.admin?headline()+' · ':'')+title;
  const box=el('box');
  box.dataset.wide=S.box?.wide?'yes':'';
  paint(box,dialog());
  if(S.box&&!box.open)box.showModal();else if(!S.box&&box.open)box.close();
}
// Once a minute, and after every action of this person, the answer includes the authors of each channel.
let fullAt=0;
async function refresh(me){
  if(me)S.me=await api('status');
  take(await api('board'));
}
function take(b){
  if(S.board&&b.now<S.board.now)return;   // an older answer that arrived late
  if(b.full)fullAt=Date.now();
  else{const old=new Map((S.board?.channels||[]).map(m=>[m.id,m.authors]));for(const m of b.channels)m.authors=old.get(m.id)||[]}
  S.board=b;S.drift=b.now-Math.floor(Date.now()/1000);S.fault='';draw();
}

// ── Heartbeat ──────────────────────────────────────────────────────────────
// Cloudflare moves messages every minute on its own. An open page lends a hand and shows it live.
let beat=0;
async function pulse(){
  const id=++beat;
  let rest=1500;
  while(id===beat){
    await pause(rest);
    if(id!==beat||!S.me?.ready||!S.board)return;
    try{
      const moves=[...S.board.dms,...S.board.channels],going=moves.filter(m=>m.run&&m.stage!=='done'),due=going.some(m=>!m.busy&&m.next<=now());
      const full=Date.now()-fullAt>60000,j=due?await api('tick',{full}):{board:await api('board',{full})};
      if(id!==beat)return;
      take(j.board);
      rest=j.worked?600:going.length?6000:20000;
      if(document.hidden)rest=Math.max(rest,60000);
    }catch(e){
      rest=Math.max(15000,(e.wait||0)*1000);
      S.fault=e.message;draw();
    }
  }
}
async function boot(){
  try{
    S.me=await api('status');S.fault='';
    if(!S.me.ready){beat++;S.board=S.dms=S.channels=S.people=S.events=S.coverage=null;S.tab='';draw();return}
    await refresh();
    S.tab='';route();
    if(S.me.owner&&!S.coverage)Promise.all([S.people||loadPeople(),loadCoverage()]).catch(e=>toast(e.message,'bad'));
    pulse();
  }catch(e){S.fault=e.message;draw()}
}
const picture=el('companyLogo');
picture.onerror=()=>{picture.hidden=true};
if(picture.complete&&!picture.naturalWidth)picture.hidden=true;
addEventListener('hashchange',()=>{if(S.me?.ready)route()});
el('box').addEventListener('close',()=>{if(S.box&&!el('box').open)closeBox()});
el('box').addEventListener('click',e=>{if(e.target===el('box'))closeBox()});
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&S.board)pulse()});
// Times left and "minutes ago" move on without a request.
setInterval(()=>{if(S.board&&!document.hidden)draw()},30000);
boot();
