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
  const all=channels(),inside=all.filter(m=>!staysBehind(m)),held=all.filter(groups.held),on=k=>inside.filter(m=>m.phase.key===k),moving=on('move'),done=[...on('done'),...on('look')];
  const total=sum(inside,'total'),left=sum(inside,'left'),pct=total?Math.floor((total-left)/total*100):0,speed=pace(inside),open=sum(moving,'left');
  const ready=on('ready'),scanning=on('scan'),act=inside.filter(m=>groups.act(m)&&!forOwner(m)),waiting=waitingAuthors(inside.filter(m=>m.code==='perm')),closed=done.length===inside.length&&!on('look').length,lost=inside.filter(m=>m.code==='lost'),shut=inside.filter(locked).length,mine=inside.filter(openToMe),able=lacking(inside,'on').size,own=steps();
  const lead=[
    !inside.length&&T('Bir kanala izin verildiğinde geçmişi taranır, aktarımı sen başlatırsın.','Once a channel is allowed, its history is scanned and you start the transfer.'),
    left>0&&T(num(left)+' mesaj kaldı.',some(left,'message')+' left.'),
    shut>0&&T(num(shut)+' kanal bir üyesinin iznini bekliyor.',some(shut,'channel')+(shut===1?' waits':' wait')+' for the permission of a member.'),
    moving.length>0&&speed>1&&T('Süren aktarımlar yaklaşık '+span(open/speed*60)+' içinde biter.','Running transfers finish in about '+span(open/speed*60)+'.'),
    held.length>0&&T(num(held.length)+' kanal varsayılan olarak taşınmıyor, kararı sende.',some(held.length,'channel')+(held.length===1?' does':' do')+' not move by default. You decide.'),
    scanning.length>0&&T(num(scanning.length)+' kanal hâlâ taranıyor, toplam artabilir.','The total may grow, '+some(scanning.length,'channel')+(scanning.length===1?' is':' are')+' still being scanned.'),
    closed&&inside.length>0&&T('Kanallar tamam. Slack’i kapatmadan önce aşağıdaki listeyi gözden geçir.','The channels are done. Go through the list below before you close Slack.')].filter(Boolean).join(' ');
  return [stage(!inside.length?T('Geçiş henüz başlamadı','The migration has not started yet'):closed?T('Bütün kanallar ClickUp’ta','All channels are in ClickUp'):total?T('Geçişin %'+pct+suffix(pct)+' tamam','The migration is '+pct+'% done'):shut&&!scanning.length?T('Kanallar izin bekliyor','Channels are waiting for permission'):T('Kanallar taranıyor','Channels are being scanned'),lead,
      {wide:true,acts:[!inside.length&&h('a.btn.main',{href:'#izinler'},T('Kanal izni ver','Allow channels')),
        mine.length>0&&btn(mine.length===1?T(mine[0].label+' kanalına izin ver','Allow '+mine[0].label):allowText(mine.length),()=>renew(...mine),{kind:ready.length?'':'main',key:'renew-overview'}),
        ready.length>0&&btn(ready.length===1?T(ready[0].label+' kanalını başlat','Start '+ready[0].label):startAll(ready.length),()=>startMoves(ready),{kind:'main',key:'start-ready'}),
        S.me.owner&&!S.board.behalf&&able>0&&btn(T('Bağlı '+num(able)+' kişi adına izin ver','Allow on behalf of '+people(able)),answerForAll,{kind:ready.length?'':'main',key:'behalf-overview'}),
        waiting.size>0&&btn(T('Bekleyen '+num(waiting.size)+' kişiye hatırlatma kopyala','Copy a reminder for '+people(waiting.size)),()=>askAuthors(inside.filter(m=>m.code==='perm')),{key:'ask-overview'})],
      more:[closed&&inside.length>0&&party(),inside.length>0&&crossing(asItems(inside),'channel',x=>{S.open.add(x.id);showChannels(x.phase.key);reveal('c-'+x.id)})]}),
    health(),
    all.length>0&&h('section',{key:'states'},legend(asItems(all),showChannels)),
    act.length>0&&h('section',{key:'act'},h('h2',decide()),lost.length>1&&h('div.bulk',btn(overAll(lost.length),()=>startOver(lost),{kind:'main',key:'over-overview'})),h('ul.rows.moves',act.slice(0,12).map((m,i)=>h('li',{key:m.id,'data-s':m.phase.key,css:{'--i':String(i)}},mark(m.phase.key),h('div',h('strong',m.label),h('span',stateText(m))),h('div.acts',nextStep(m))))),
      act.length>12&&link(T('Hepsini gör ('+num(act.length)+')','See all ('+num(act.length)+')'),()=>showChannels('act'),{key:'see-all'})),
    hourly(),
    S.me.owner&&inside.length>0&&exitList(inside,held.length),
    own.todo>0&&h('section',{key:'own'},h('h2',T('Kendi adımların','Your own steps')),own.rows)];
}
const decide=()=>T('Senden karar bekleyenler','Waiting for your decision'),finishedTalks=(done,n)=>T(num(done)+' / '+num(n)+' sohbet bitti.',num(done)+' of '+some(n,'conversation')+' done.');
// Can Slack be closed? Every line is counted from live data, none is ticked by hand.
function exitList(inside,held){
  const c=S.coverage,p=S.people,openly=(c||[]).filter(x=>!x.archived),kept=(c||[]).length-openly.length,twins=openly.filter(x=>x.twin).length;
  const finished=inside.filter(m=>['done','look'].includes(m.phase.key)).length,fix=sum(inside,'fix'),dm=(p||[]).reduce((n,x)=>({n:n.n+(x.dms?.n||0),done:n.done+(x.dms?.done||0)}),{n:0,done:0});
  const away=(p||[]).filter(x=>!x.dms),covered=c?!openly.length:null,arrived=finished===inside.length,talked=p?!away.length&&dm.done===dm.n:null;
  return h('section',{key:'exit'},h('h2',T('Slack’i kapatmaya hazır mıyız?','Are we ready to close Slack?'),h('span.tally',{'aria-hidden':'true'},[covered,arrived,...(held?[false]:[]),!fix,talked,false].map((on,i)=>h('i',{key:i,'data-on':on||null})))),
    h('ul.rows',
      step('cover',covered,T('Bütün kanallar kapsamda','Every channel is covered'),!c?T('Karşılaştırılıyor…','Comparing…'):openly.length?T(num(openly.length)+' kanala henüz kimse izin vermedi.'+(twins?' '+num(twins)+' tanesinin ClickUp’ta aynı adlı kanalı var.':''),some(openly.length,'channel')+(openly.length===1?' has':' have')+' not been allowed by anyone yet.'+(twins?' ClickUp has a channel of the same name for '+num(twins)+' of them.':'')):kept?T('Arşivdeki '+num(kept)+' kanal Slack’te kalacak.',some(kept,'archived channel')+' will stay in Slack.'):T('Açıkta kanal yok.','No channel is left behind.'),btn(T('Kanalları gör','See channels'),()=>{showChannels('');reveal('kapsam')},{key:'see-cover'}),c?'wait':'scan'),
      step('moves',arrived,T('Kanal aktarımları bitti','Channel transfers are finished'),T(num(finished)+' / '+num(inside.length)+' kanal bitti.',num(finished)+' of '+some(inside.length,'channel')+' done.'),btn(T('Kalanları gör','See the rest'),()=>showChannels(['act','wait','ready','move'].find(k=>inside.some(m=>groups[k](m)))||''),{key:'see-moves'}),'move'),
      held>0&&step('held',false,T('Bekletilen kanallar','Channels held back'),T(num(held)+' kanal, Slack’te arşivlendiği veya ClickUp’ta zaten mesajı olduğu için bekletiliyor. Karar vermezsen Slack’te kalır.',some(held,'channel')+(held===1?' is held back because it is archived in Slack or has':' are held back because they are archived in Slack or have')+' messages in ClickUp already. Without your decision '+(held===1?'it stays':'they stay')+' in Slack.'),btn(T('Kanalları gör','See channels'),()=>showChannels('held'),{key:'see-held'}),'held'),
      step('fix',!fix,T('Kontrol bekleyen mesaj yok','No messages left to check'),fix?T(num(fix)+' mesaj için karar ver.','Decide about '+some(fix,'message')+'.'):T('Hepsi yerine ulaştı.','Everything arrived.'),btn(said.review(),()=>showChannels('act'),{key:'see-fix'}),'look'),
      step('dms',talked,T('Özel sohbetler taşındı','Private conversations have been moved'),!p?T('Kişiler eşleştiriliyor…','Matching people…'):[dm.n>0&&finishedTalks(dm.done,dm.n),away.length>0&&T(num(away.length)+' kişi henüz sohbetlerini taşımadı.',people(away.length)+(away.length===1?' has':' have')+' not moved their conversations yet.')].filter(Boolean).join(' '),h('a.btn',{href:'#kisiler'},T('Kişileri gör','See people')),p?'wait':'scan'),
      step('last',null,T('Son eşitleme','Final sync'),T('Slack’i yazmaya kapattıktan sonra bir kez daha çalıştır. Yalnızca eksik mesajlar taşınır.','Run it once more after Slack is closed for new messages. Only missing messages are moved.'),
        btn(said.fresh(),async()=>{
          const list=channels().filter(m=>m.phase.key==='done');
          if(await ask({title:T(num(list.length)+' kanalda yeni mesajları al','Get new messages in '+some(list.length,'channel')),ok:T('Başlat','Start'),body:()=>[h('p',T('Biten kanalların geçmişi yeniden taranır, eksik mesajlar taşınır. Daha önce gelenler ikinci kez gönderilmez.','The history of finished channels is scanned again and missing messages are moved. Messages that already arrived are not sent twice.'))]}))await syncMoves(list);
        },{key:'last-sync',disabled:!inside.some(m=>m.phase.key==='done')}),covered&&arrived&&!fix&&talked?'ready':'out')));
}
function health(){
  const x=S.board.health;
  if(!x)return null;
  const quiet=now()-x.cron;
  if(!x.cron)return notice('bad',h('b',T('Arka plan görevi hiç çalışmadı.','The background task has never run.')),T(' Cloudflare’de Worker’a * * * * * zamanlamasıyla bir Cron Trigger ekle. O zamana kadar aktarım yalnızca bu sayfa açıkken ilerler.',' Add a Cron Trigger with the schedule * * * * * to the Worker in Cloudflare. Until then, transfers only move while this page is open.'));
  if(quiet>Math.max(300,x.every*2.5))return notice('bad',h('b',T('Arka plan görevi '+span(quiet)+' önce durdu.','The background task stopped '+span(quiet)+' ago.')),T(' Cloudflare’de Cron Trigger ayarını kontrol et. Bu sayfa açıkken aktarım yine de ilerler.',' Check the Cron Trigger in Cloudflare. Transfers still move while this page is open.'));
  if(x.every>150)return notice('warn',h('b',T('Arka plan görevi '+span(x.every)+' arayla çalışıyor.','The background task runs every '+span(x.every)+'.')),T(' Aktarımın hızlanması için Cron Trigger’ı * * * * * yap.',' Set the Cron Trigger to * * * * * to make transfers faster.'));
  return null;
}
// What this person still has to do, for employees and administrators alike.
function steps(){
  const b=S.board,needs=askedFor(),me=S.me,dms=b.dms,finished=dms.filter(m=>m.stage==='done').length,ended=dms.filter(m=>m.code==='reader').length;
  return {todo:[needs.length>0,!me.dmPermission&&!me.dmUnknown,!dms.length||ended>0].filter(Boolean).length,rows:h('ul.rows',
    step('needs',!needs.length,T('Kanallarına izin ver','Allow your channels'),needs.length?T(num(needs.length)+' kanal senin iznini bekliyor: ',some(needs.length,'channel')+(needs.length===1?' waits':' wait')+' for your permission: ')+list(needs.map(n=>n.entry.label)):b.spoken.length?[T('Geçiş sorumlusu '+num(b.spoken.length)+' kanala senin adına izin verdi. ','The migration owner allowed '+some(b.spoken.length,'channel')+' on your behalf. '),h('a',{href:'#izinler'},T('Gör','See them'))]:T('Şu anda senden izin bekleyen kanal yok.','No channel is waiting for your permission.'),
      btn(needs.length===1?T('İzin ver','Allow'):allowText(needs.length),()=>allowChannels(needs),{kind:'main',key:'need-overview'}),'stop'),
    step('dm',me.dmPermission,giveDM(),me.dmPermission?until(me.dmExpires):T('İsteğe bağlı. Sohbet arkadaşların, senin yazdıklarını senin hesabından taşıyabilir.','Optional. People you talk to can then move the messages you wrote, sent from your own account.'),btn(giveDM(),allowDM,{disabled:!me.vault,key:'dm-overview'}),'ready'),
    step('dms',dms.length>0&&!ended,T('Sohbetlerini taşı','Move your conversations'),ended?T(num(ended)+' sohbetin aktarımı durdu, iznini yenilemen gerekiyor.','The transfer of '+some(ended,'conversation')+' stopped. Your permission has to be renewed.'):dms.length?finishedTalks(finished,dms.length):T('Birebir ve grup sohbetlerini, kendine yazdığın notları seç.','Choose direct and group conversations and the notes you wrote to yourself.'),
      h('a.btn',{href:'#sohbetler'},ended?T('İzni yenile','Renew permission'):T('Sohbetleri seç','Choose conversations')),ended?'stop':'ready'))};
}
const ticked=(ok,look)=>ok?h('i.box',{key:'ok','aria-hidden':'true'},icon(icons.check)):look?mark(look):h('i.box',{key:'open','aria-hidden':'true'});
// When everything has arrived, bubbles in the colours of both worlds rain on the stage. Once per visit.
const party=()=>!S.cheered&&h('div.party',{key:'party','aria-hidden':'true',born:()=>setTimeout(()=>{S.cheered=true;draw()},14000)},Array.from({length:46},(_,i)=>h('i',{key:i,css:{'--x':(i*61%100)+'%','--size':(12+i*7%17)+'px','--t':(3.4+i*13%24/10).toFixed(1)+'s','--at':(i*29%26/10).toFixed(1)+'s','--dx':(i*47%160-80)+'px','--turn':(i*83%720-360)+'deg'}})));
// An open step wears the colour of the state it waits for.
const step=(key,ok,title,note,act,look)=>h('li',{key,'data-ok':ok===null?null:String(!!ok),'data-s':ok?null:look},ticked(ok,look),h('div',h('strong',title),h('span',note)),h('div.acts',!ok&&act));
function staffOverview(){
  const dms=S.board.dms.map(m=>({...m,phase:phase(m)})),allowed=S.board.grants.filter(g=>g.active&&g.move).map(g=>({id:g.id,label:g.label,goal:g.move.code==='ready'?'scan':'send',...g.move}));
  // Conversations come first. Someone who only allowed channels sees those instead.
  const shown=dms.length?asItems(dms):asItems(allowed.map(m=>({...m,phase:phase(m)}))),left=sum(dms,'left'),stuck=dms.filter(groups.act),{todo,rows}=steps(),details=()=>{location.hash=dms.length?'sohbetler':'izinler'};
  // Open steps come before the picture. Once there are none, the picture moves up onto the stage.
  const sea=shown.length>0&&crossing(shown,dms.length?'conversation':'channel',details),states=shown.length>0&&legend(shown,details);
  return [stage(todo?T('Senden '+['','bir','iki','üç'][todo]+' adım bekleniyor',['','One step is','Two steps are','Three steps are'][todo]+' waiting for you'):left?T('Mesajların yolda','Your messages are on their way'):T('Senden beklenen bir şey kalmadı','There is nothing left for you to do'),
      todo?T('Tamamladıklarından sonrası arka planda ilerler, sayfayı kapatabilirsin.','Everything after that runs in the background, and you can close this page.'):left?T(num(left)+' mesajın sırada. Sayfayı kapatabilirsin, aktarım arka planda sürüyor.',some(left,'message')+' to go. You can close this page, the transfer runs in the background.'):T('Yeni bir izin gerekirse burada görürsün.','If another permission is needed, you will see it here.'),{more:!todo&&sea}),
    h('section',{key:'todo'},rows),
    sea&&h('section',{key:'sea'},todo>0&&h('div.bay',{css:lined()},tide(true),sea),states),
    stuck.length>0&&h('section',{key:'stuck'},h('h2',decide()),h('ul.rows.moves',stuck.map((m,i)=>h('li',{key:m.id,'data-s':m.phase.key,css:{'--i':String(i)}},mark(m.phase.key),h('div',h('strong',m.label),h('span',stateText(m))),h('div.acts',dmActs(m))))))];
}

// ── Frame ──────────────────────────────────────────────────────────────────
// address, name, page, who may open it, what to load when it opens
const tabs=[['ozet',()=>T('Genel bakış','Overview'),overview,null,()=>S.me.owner&&S.people&&now()-S.peopleAt>60&&loadPeople().catch(()=>{})],['kanallar',()=>T('Kanallar','Channels'),channelsView,me=>me.admin,()=>findLost(60)],['kisiler',()=>T('Kişiler','People'),peopleView,me=>me.owner,()=>now()-(S.peopleAt||0)<60||run('people',loadPeople)],
  ['kayitlar',()=>T('Kayıtlar','Activity'),recordsView,me=>me.owner,()=>run('events',loadEvents)],['sohbetler',()=>T('Sohbetler','Direct messages'),dmsView,null,()=>S.dms||loadDMs()],['izinler',()=>T('İzinler','Permissions'),permitsView,null,()=>S.channels||run('catalog',catalog)]];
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
const headline=()=>{const m=channels().filter(x=>!staysBehind(x)),t=sum(m,'total');return t?percent((t-sum(m,'left'))/t):T('Hazırlık','Preparing')};
// Everything is said again in the other language, including what the Worker words.
async function speak(to){
  lang=to;document.documentElement.lang=to;
  try{localStorage.setItem('language',to)}catch{}
  S.dms=S.events=null;draw();
  S.me=await api('status');
  if(!S.me.ready)return;
  await refresh();
  tabs.find(t=>t[0]===S.tab)?.[4]?.();
  pulse();   // an answer still on its way would arrive in the old language
}
async function leave(){await api('logout');S.board=null;trail.length=0;location.hash='';await boot()}
// Messages per hour over the last two days: shows at a glance whether the night was used.
let hourTip=null;
function hourly(){
  const rows=S.board.hours;
  if(rows.length<3)return null;
  const last=Math.floor(now()/3600),by=new Map(rows),bars=Array.from({length:48},(_,i)=>({t:last-47+i,n:by.get(last-47+i)||0})),top=Math.max(...bars.map(b=>b.n)),peak=bars.findIndex(b=>b.n===top);
  const label=b=>when(b.t*3600),pick=i=>()=>{hourTip=i;draw()};
  const x=S.board.health;
  const total=bars.reduce((n,b)=>n+b.n,0),clock=b=>new Date(b.t*3600000).getHours();
  return h('section',{key:'hours'},h('h2',T('Saat saat taşınan mesajlar','Messages moved per hour')),
    x?.cron>0&&h('p.hint',T('Aktarım sen yokken de sürer. Arka plan görevi en son '+span(now()-x.cron)+' önce çalıştı.','Transfers continue while you are away. The background task last ran '+span(now()-x.cron)+' ago.')),
    h('div.hours',{role:'img','aria-label':T('Son 48 saatte '+num(total)+' mesaj taşındı, en yoğun saat '+label(bars[peak]),some(total,'message')+' moved in the last 48 hours, most of them at '+label(bars[peak])),onpointerleave:pick(null)},
      bars.map((b,i)=>h('div.hour',{key:b.t,'data-on':hourTip===i?true:null,css:{'--p':String(top?b.n/top:0),'--i':String(i)},onpointerenter:pick(i)},
        (hourTip===null?i===peak:hourTip===i)&&h('span.value',{'data-side':i<4?'start':i>43?'end':null},hourTip===null?num(b.n):[h('b',T(num(b.n)+' mesaj',some(b.n,'message'))),' '+label(b)]),h('i'),
        clock(b)%12===0&&h('span.when',{'data-side':i>43?'end':null},clock(b)?'12:00':day(b.t*3600))))),
    h('details.numbers',h('summary',T('Sayıları göster','Show the numbers')),h('div.scroll',h('table',h('thead',h('tr',h('th',{scope:'col'},T('Saat','Hour')),h('th',{scope:'col'},T('Mesaj','Messages')))),h('tbody',bars.filter(b=>b.n).reverse().map(b=>h('tr',{key:b.t},h('td',label(b)),h('td',num(b.n)))))))));
}
// The share of messages that have arrived is the place where the two colours meet.
function arrivedShare(){
  if(!S.me?.ready)return S.me?.32:null;
  if(!S.board)return null;
  const moves=S.me.admin?channels().filter(m=>!staysBehind(m)):S.board.dms.map(m=>({...m,phase:phase(m)})),total=sum(moves,'total');
  if(!total)return S.me.admin?0:(3-steps().todo)*.3;
  return moves.every(m=>m.phase.key==='done')?1:Math.min(.97,1-sum(moves,'left')/total);
}
let opened=null;
function render(){
  const ready=S.me?.ready&&S.board,other=T('en','tr'),again=()=>link(T('Yeniden dene','Try again'),boot,{key:'again'});
  el('nav').setAttribute('aria-label',T('Bölümler','Sections'));
  paint(el('nav'),ready?allowedTabs().map(t=>h('a',{key:t[0],href:'#'+t[0],'aria-current':S.tab===t[0]?'page':null},t[1](),t[0]==='ozet'&&askedFor().length>0&&h('b.dot',{title:T('İznin bekleniyor','Waiting for your permission')},num(askedFor().length)))):[]);
  paint(el('account'),[link(other==='en'?'English':'Türkçe',()=>speak(other),{key:'language',lang:other}),S.me?.slack&&h('span',S.me.email),S.me?.slack&&btn(T('Çıkış','Sign out'),leave,{key:'leave'})].filter(Boolean));
  const here=el('nav').querySelector('[aria-current]');   // the white pill slides behind the open tab
  if(here)for(const [name,to] of [['--at',here.offsetLeft],['--wide',here.offsetWidth]])el('nav').style.setProperty(name,to+'px');
  paint(el('note'),[T('İçerik yalnızca Slack, Cloudflare ve ClickUp arasında işlenir. Mesaj metni kaydedilmez.','Content is only processed by Slack, Cloudflare and ClickUp. Message text is not stored.')]);
  paint(el('motion'),[link(still?T('Hareketi başlat','Start motion'):T('Hareketi durdur','Stop motion'),()=>settle(!still),{key:'motion'})]);
  const arrived=arrivedShare(),blank=text=>[h('div.stage',{key:'stage'},tide(),h('div.top',{key:'wait'},h('p.lead',S.fault?'':text))),S.fault&&notice('bad',S.fault,' ',again())];
  if(arrived!==null)setLine(arrived);
  if(line!==null)el('head').style.setProperty('--f',line.toFixed(4));
  // The stage always comes first, whatever has to be said stands right below it.
  const [top,...rest]=!S.me?blank(T('Yükleniyor…','Loading…')):!S.me.ready?startView():!S.board?blank(T('Durum yükleniyor…','Loading your status…')):(tabs.find(t=>t[0]===S.tab)||tabs[0])[2]();
  paint(el('main'),[top,...(ready?[S.fault&&notice('bad',S.fault+T(' Birazdan kendiliğinden yeniden denenecek.',' Trying again shortly.')),S.me.message&&notice('bad',S.me.message),!S.me.vault&&notice('bad',T('MIGRATION_KEY tanımlı değil. İzin ve aktarım çalışmaz.','MIGRATION_KEY is not set. Permissions and transfers do not work.'))]:[]),...rest].filter(Boolean));
  paint(el('toasts'),S.toasts.map(t=>h('div.toast',{key:t.id,'data-kind':t.kind},t.text)));
  document.title=(ready&&S.me.admin?headline()+' · ':'')+title;
  const box=el('box');
  box.dataset.wide=S.box?.wide?'yes':'';
  paint(box,dialog());
  // Each dialog is opened once. The browser reports a closed one a moment later, and it must not come back until then.
  if(!S.box){if(box.open)box.close()}else if(S.box!==opened&&!box.open)box.showModal();
  opened=S.box;
  // What does not fit into the window can be scrolled with the keyboard as well.
  const body=box.querySelector('.boxbody');
  if(body)body.tabIndex=body.scrollHeight>body.clientHeight?0:-1;
}
// Once a minute, and after every action of this person, the answer includes the authors and last messages of each channel.
let fullAt=0;
async function refresh(me){
  if(me)S.me=await api('status');
  take(await api('board'));
}
function take(b){
  if(S.board&&b.now<S.board.now)return;   // an older answer that arrived late
  if(b.full)fullAt=Date.now();
  else{const old=new Map((S.board?.channels||[]).map(m=>[m.id,m]));for(const m of b.channels){const {authors=[],recent=[],members=[]}=old.get(m.id)||{};Object.assign(m,{authors,recent,members})}}
  for(const m of b.dms)if(m.kind==='self')m.label=ownNotes();
  S.board=b;S.drift=b.now-Math.floor(Date.now()/1000);S.fault='';draw();
}

// Someone may delete a channel in ClickUp after it was moved. An administrator's open page looks for that every
// few minutes, and as soon as it comes back into view.
let lookedAt=0;
async function findLost(seconds){
  if(!S.me?.admin||!S.board?.channels.some(m=>m.stats.ok>0)||Date.now()-lookedAt<seconds*1000)return;
  const said=lang;
  lookedAt=Date.now();
  try{const {board}=await api('lost');if(said===lang)take(board)}catch{}   // it looks again later, nothing waits for the answer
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
      take(j.board);findLost(300);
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
new ResizeObserver(()=>{document.documentElement.style.setProperty('--bar',el('head').offsetHeight+'px');draw()}).observe(el('head'));
inStep(el('head'));
const picture=el('companyLogo');
picture.onerror=()=>{picture.hidden=true};
if(picture.complete&&!picture.naturalWidth)picture.hidden=true;
addEventListener('hashchange',()=>{if(S.me?.ready)route()});
el('box').addEventListener('close',()=>{if(S.box&&!el('box').open)closeBox()});
el('box').addEventListener('click',e=>{if(e.target===el('box'))closeBox()});
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&S.board){pulse();findLost(20)}});
addEventListener('focus',()=>findLost(20));
// Times left and "minutes ago" move on without a request.
setInterval(()=>{if(S.board&&!document.hidden)draw()},30000);
boot();
