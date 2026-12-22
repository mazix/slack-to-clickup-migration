// ── Signing in ─────────────────────────────────────────────────────────────
async function connect(provider,extra){
  const {url}=await api(provider,extra);
  if(url)location.assign(url);else await boot();
  await pause(4000);   // keep the button busy while the browser leaves
}
const dmTerms=()=>[
  h('p','Seninle birebir veya grup sohbeti olan iş arkadaşların kendi sohbetlerini taşırken, senin yazdığın mesajlar senin ClickUp hesabından gider.'),
  h('ul.terms',
    h('li','İzin 7 gün sürer. İstediğin an kaldırabilirsin, çıkış yapmak izni kapatmaz.'),
    h('li','İzin süresince yazdığın yeni mesajlar da kapsama girer.'),
    h('li','Mesajları yalnızca o sohbette olanlar görür. Yöneticiler özel sohbetlerin adını ve içeriğini göremez.'),
    h('li','ClickUp erişimin bu süre boyunca şifreli saklanır. Slack erişimin bu izinle saklanmaz.'))];
function startView(){
  const me=S.me,linked=me.slack,inventory=S.find.inventory??me.inventory;   // the choice made before the first sign-in comes back with it
  const join=(text,dm)=>btn(text,()=>connect('clickup',{inventory,dmConsent:dm,consentVersion}),{key:'click-'+dm,class:'wide'});
  return [h('section.start',
    h('div.pitch',
      h('h1','Slack’ten ClickUp’a geçiyoruz'),
      h('p.lead','Yazışmaların ve dosyaların seninle gelsin. İki hesabını bağla, neyin taşınacağını sen seç.'),
      me.message&&notice('bad',me.message),
      h('ol.steps',
        h('li',{key:'slack','data-state':linked?'done':'now'},h('img',{src:logos.slack,alt:''}),
          h('div',h('strong',linked?'Slack bağlandı':'Slack hesabını bağla'),h('span',linked?me.email:'Yazışmaların buradan okunur. @{{domain}} adresini kullan.')),
          linked?h('span.ok',icon(icons.check)):btn('Slack’i bağla',()=>connect('slack',{inventory}),{kind:'main'})),
        h('li',{key:'click','data-state':linked?'now':'later'},h('img',{src:logos.click,alt:''}),
          h('div',h('strong','ClickUp hesabını bağla'),h('span',linked?'Özel sohbetlerde yazdıkların da taşınabilsin mi?':'Yazışmaların buraya taşınır. Önce Slack’i bağla.'),
            linked&&h('div.choice',join('Evet, DM izniyle bağla',true),join('Hayır, yalnızca bağla',false)),
            linked&&h('details',h('summary','DM izni neyi kapsar?'),dmTerms())))),
      tick('Özel kanallarımın adlarını geçiş sorumlusuyla paylaş',!!inventory,v=>{S.find.inventory=v;draw()},
        {note:'İsteğe bağlı. Hiçbir kanal unutulmasın diye yalnızca ad, arşiv durumu ve iş e-postan 7 gün görünür. Mesajlar paylaşılmaz.'})),
    h('figure.talk',
      h('div.say.theirs',h('span.by','Elif Kaya ',h('time','10:24')),h('p','Revize teklif ekte. Cumaya kadar onaylayalım.'),h('span.file','teklif-rev2.pdf')),
      h('div.say.ours',h('span.by','Slack · Elif Kaya · 14.03.2025 10:24:05 TSİ'),h('p','Revize teklif ekte. Cumaya kadar onaylayalım.'),h('span.file','teklif-rev2.pdf')),
      h('figcaption','Solda Slack’teki, sağda ClickUp’a ulaşan mesaj. Yazan kişi, tarih, yanıtlar ve dosyalar korunur.'))),
  h('section.answers',h('h2','Merak edilenler'),h('div',[
    ['Slack’teki mesajlarım silinir mi?','Hayır. Slack’ten hiçbir şey silinmez, ClickUp’ta yeni kopyaları oluşturulur.'],
    ['Özel mesajlarımı kim görür?','Yalnızca o sohbette olanlar. Yöneticiler kanal adlarını ve ilerlemeyi görür, özel sohbetlerin adını ve içeriğini göremez.'],
    ['Sayfayı açık tutmam gerekir mi?','Hayır. Aktarım arka planda sürer, istediğin zaman dönüp bakabilirsin.'],
    ['ClickUp’ta bildirim gelir mi?','Taşınan her mesaj ClickUp’ta yeni mesaj sayılır, bildirim gelebilir. Geçiş bitene kadar sohbet bildirimlerini sessize alman yeterli.']
  ].map(([q,a])=>h('details',{key:q},h('summary',q),h('p',a)))))];
}

// ── Permissions ────────────────────────────────────────────────────────────
const channelTerms=()=>h('ul.terms',
  h('li','İzin 7 gün sürer. İstediğin an kaldırabilirsin, çıkış yapmak izni kapatmaz.'),
  h('li','Kanalın geçmişi ve izin süresince yazılan yeni mesajlar senin Slack erişiminle okunur.'),
  h('li','Yazdıkların senin ClickUp hesabından gider. Ayrılan veya giriş yapamayan yazarların mesajları, adları ve tarihleriyle senin hesabından gönderilebilir.'),
  h('li','Aynı adda bir ClickUp kanalı yoksa, aynı gizlilikte ve aynı üyelerle senin hesabınla açılır.'),
  h('li','Erişimin süre bitene kadar şifreli saklanır. Mesaj metni kaydedilmez, yöneticiler yalnızca kanal adını, yazar adlarını ve ilerlemeyi görür.'));
async function allowChannels(sources){
  const n=sources.length;
  if(!await ask({title:n===1?sources[0].entry.label+' için izin ver':num(n)+' kanala izin ver',ok:'İzin ver',
    body:()=>[n>1&&h('p.names',list(sources.map(x=>x.entry.label),12)),channelTerms(),
      sources.some(x=>x.entry.shared)&&notice('warn','Seçtiklerin arasında başka bir şirketle paylaşılan kanal var. O kişilerin mesajları da adlarıyla taşınır, ClickUp kanalına eklenmezler.')]}))return;
  await each(sources,source=>patient('grant',{approved:true,consentVersion,allowCreate:true,source}),x=>x.entry.label,'kanala izin verildi','İzin verildi');
  S.pick.clear();
  await refresh();
  if(S.me.owner&&S.coverage)loadCoverage().catch(()=>{});
}
// Runs one request per item and reports what worked and what did not, by name.
async function each(items,act,name,many,single){
  const failed=[];let done=0;
  for(const x of items)try{await act(x);done++}catch(e){failed.push(h('li',{key:name(x)},h('b',name(x)),' ',e.message))}
  if(done)toast(done===1&&single?single:num(done)+' '+many);
  if(failed.length){S.box={title:num(failed.length)+' tanesi tamamlanamadı',body:()=>[h('ul.terms',failed)]};draw()}
}
async function allowDM(){
  if(!await ask({title:'DM izni ver',ok:'DM izni ver',body:dmTerms}))return;
  await api('grantDM',{approved:true,consentVersion});
  await refresh(true);toast('DM izni verildi');
}
async function dropDM(){
  if(!await ask({title:'DM iznini kaldır',ok:'İzni kaldır',body:()=>[h('p','İş arkadaşların sohbetlerinizi taşırken senin mesajların artık senin hesabından gönderilemez. Taşınmış mesajlar ClickUp’ta kalır.')]}))return;
  await api('revokeDM',{approved:true});
  await refresh(true);toast('DM izni kaldırıldı');
}
async function dropPermit(g,text){
  if(!await ask({title:g.label+' iznini kaldır',ok:'İzni kaldır',body:()=>[h('p',text)]}))return;
  await api('revoke',{id:g.id});
  await refresh();toast('İzin kaldırıldı');
}
const verify=(id,label)=>link('Doğrula',async()=>{await api('verifyGrant',id?{id}:{});toast(label+' izni çalışıyor')},{key:'verify-'+(id||'dm')});
async function catalog(){
  S.channels??=(await patient('channels')).sources;
  draw();
  return S.channels;
}
async function renew(sourceID,label){
  const hit=(await catalog()).find(x=>x.entry.id===sourceID);
  if(!hit)throw Error(label+' kanalına erişimin yok. Bir üyesinin izin vermesi gerekiyor.');
  await allowChannels([hit]);
}
// Progress of a channel this person allowed: only its state and how far it is.
const stateOf=m=>{
  const p=phase({goal:m.code==='ready'?'scan':'send',next:0,...m});
  return p.key==='wait'?'Diğer yazarların izni bekleniyor':p.key==='stop'?'Yöneticinin kararı bekleniyor':p.key==='ready'?'Yönetici başlatacak':p.key==='move'?'Taşınıyor, %'+Math.floor(share(m)*100):p.text;
};
const until=t=>'Bitiş '+when(t)+', '+span(t-now())+' kaldı';
function permitsView(){
  const b=S.board,me=S.me,active=b.grants.filter(g=>g.active),ended=b.grants.filter(g=>!g.active&&!active.some(a=>a.source===g.source));
  const row=(key,name,note,...acts)=>h('li',{key},h('div',h('strong',name),h('span',note)),h('div.acts',acts));
  const allowed=new Set(active.filter(g=>!g.old).map(g=>g.source)),open=(S.channels||[]).filter(x=>!allowed.has(x.entry.id));
  const seen=open.filter(x=>matches(x.entry.label,S.find.catalog)&&(S.find.kind==='private'?x.entry.private:S.find.kind==='public'?!x.entry.private:true)),chosen=open.filter(x=>S.pick.has(x.entry.id));
  return [h('div.top',h('h1','İzinlerin'),h('p.lead','Her izin 7 gün sürer. Çıkış yapmak izni kapatmaz, buradan istediğin an kaldırabilirsin.')),
    needsBlock(),
    h('section',h('h2','Geçerli izinler'),h('ul.rows',
      row('dm','DM izni',me.dmUnknown?'Şu anda kontrol edilemiyor. Sayfayı yenile.':me.dmPermission?until(me.dmExpires):'Kapalı. Sohbet arkadaşların senin yazdıklarını taşıyamaz.',
        me.dmPermission?[verify('','DM'),link('Kaldır',dropDM,{key:'drop-dm'})]:btn('DM izni ver',allowDM,{disabled:!me.vault})),
      b.dm&&row('job','Sohbet aktarımı',until(b.dm.expiry),verify(b.dm.id,'Sohbet aktarımı'),
        link('Kaldır',()=>dropPermit({id:b.dm.id,label:'Sohbet aktarımı'},'Süren sohbet aktarımların durur. Taşınmış mesajlar ClickUp’ta kalır.'),{key:'drop-job'})),
      active.map(g=>row(g.id,g.label,(g.old?'Eski koşullarla verildi. Yeni mesajları kapsaması için yenile. ':'')+(g.move?stateOf(g.move)+'. ':'')+until(g.expiry),
        g.old?btn('Yenile',()=>renew(g.source,g.label),{key:'renew-'+g.id}):verify(g.id,g.label),
        link('Kaldır',()=>dropPermit(g,'Kanal artık senin erişiminle okunamaz ve yeni mesajların taşınamaz. Taşınmış mesajlar ClickUp’ta kalır.'),{key:'drop-'+g.id}))),
      ended.map(g=>row(g.id,g.label,g.flag||'İzin kapandı',btn('Yeniden izin ver',()=>renew(g.source,g.label),{key:'again-'+g.id}))))),
    h('section',{id:'katalog'},h('h2','Kanal izni ver'),
      h('p.hint','Bir kanalın taşınabilmesi için en az bir üyesinin izin vermesi yeterli. Aktarımı yöneticiler başlatır.'),
      !S.channels?h('p.quiet','Kanallar yükleniyor…'):[
        h('div.tools',search('catalog','Kanal ara'),segments('Kanal türü',S.find.kind||'',[['','Tümü',open.length],['public','Herkese açık'],['private','Özel']],v=>{S.find.kind=v}),
          link(seen.length&&seen.every(x=>S.pick.has(x.entry.id))?'Seçimi kaldır':'Görünenleri seç',()=>{const all=seen.every(x=>S.pick.has(x.entry.id));for(const x of seen)S.pick[all?'delete':'add'](x.entry.id)},{key:'all-channels',disabled:!seen.length})),
        h('ul.rows.picks',seen.slice(0,400).map(x=>h('li',{key:x.entry.id},tick(x.entry.label,S.pick.has(x.entry.id),v=>{S.pick[v?'add':'delete'](x.entry.id);draw()},
          {note:[x.entry.private?'Özel kanal':'',x.entry.archived?'arşivde':'',x.entry.shared?'başka bir şirketle paylaşılıyor':''].filter(Boolean).join(', ')})))),
        !seen.length&&h('p.quiet',S.channels.length?open.length?'Bu aramaya uyan kanal yok.':'Erişebildiğin bütün kanallara izin verdin.':'Erişebildiğin bir kanal bulunamadı.')],
      chosen.length>0&&h('div.sticky',h('span',num(chosen.length)+' kanal seçildi'),btn(num(chosen.length)+' kanala izin ver',()=>allowChannels(chosen),{kind:'main',key:'allow-chosen'}))),
    h('section',h('h2','Özel kanallarının adları'),
      h('p.hint',b.index?num(b.index.count)+' özel kanalının adı '+when(b.index.until)+' tarihine kadar geçiş sorumlusuna görünüyor.':'Paylaşırsan geçiş sorumlusu, henüz kimsenin izin vermediği özel kanalları görür ve hiçbiri unutulmaz. Yalnızca ad, arşiv durumu ve iş e-postan paylaşılır.'),
      b.index?btn('Paylaşımı kaldır',async()=>{await api('dropIndex',{approved:true});await refresh();toast('Paylaşım kaldırıldı')})
        :btn('Kanal adlarını paylaş',async()=>{const {count}=await patient('shareIndex',{approved:true});await refresh();toast(num(count)+' kanal adı paylaşıldı')})),
    h('section',h('h2','Oturum'),h('p.hint',me.email+' olarak bağlısın. Oturum '+when(me.sessionExpires)+' tarihinde kapanır.'),btn('Çıkış yap',leave,{key:'leave-2'}))];
}
function needsBlock(){
  const needs=S.board.needs;
  if(!needs.length)return null;
  return h('section.asked',{key:'needs'},h('h2','Senden izin bekleyen kanallar'),
    h('ul.rows',needs.map(n=>h('li',{key:n.entry.id},h('div',h('strong',n.entry.label),h('span',num(n.n)+' mesajın bu izni bekliyor')),
      h('div.acts',btn('İzin ver',()=>allowChannels([n]),{key:'need-'+n.entry.id}))))),
    needs.length>1&&btn(num(needs.length)+' kanalın hepsine izin ver',()=>allowChannels(needs),{kind:'main',key:'need-all'}));
}

// ── Conversations ──────────────────────────────────────────────────────────
async function loadDMs(){
  const mine=S.dms={rows:[],loading:true,left:0,access:null,warning:'',error:''},queue=[null];
  draw();
  try{
    while(queue.length){
      const batch=queue.shift(),j=await patient('listDMs',batch?{batch}:{},()=>S.dms!==mine);
      if(S.dms!==mine)return;
      mine.rows.push(...j.sources);mine.access??=j.access;mine.warning=j.warning||mine.warning;
      queue.unshift(...j.batches);mine.left=queue.length;draw();
      if(j.wait)await pause(j.wait*1000);
    }
  }catch(e){mine.error=e.message}
  finally{mine.loading=false;draw()}
}
const standing=x=>({self:'Kendi notların, yalnızca sana görünür',ready:x.entry.group?'Herkes izin verdi':'Karşı taraf izin verdi',
  wait:'İzni bekleniyor: '+list(x.who||[]),vault:'Karşı taraf artık şirkette değil. Yalnızca senin göreceğin bir arşiv kanalına taşınır.',
  noclick:list(x.who||[])+' için ClickUp hesabı açılmalı'})[x.status];
async function moveDMs(sources){
  const n=sources.length,waiting=sources.filter(x=>x.status==='wait').length;
  const form=await ask({title:n===1?sources[0].entry.label+' sohbetini taşı':num(n)+' sohbeti taşı',ok:'Aktarımı başlat',form:{archive:false},body:f=>[
    h('ul.terms',
      h('li','Sohbetler arka planda taşınır, sayfayı kapatabilirsin.'),
      h('li','Slack ve ClickUp erişimin en çok 7 gün şifreli saklanır. İzinler sekmesinden istediğin an durdurabilirsin.'),
      h('li','Karşı tarafın mesajları, DM izni verdiyse kendi hesabından gider.'),
      h('li','ClickUp bildirim gönderebilir. Aktarım sürerken sohbet bildirimlerini sessize al.')),
    waiting>0&&tick('İzin vermeyenlerin mesajlarını benim hesabımdan gönder',f.archive,v=>{f.archive=v;draw()},
      {note:num(waiting)+' sohbette karşı tarafın izni yok. İşaretlersen mesajları, başında adı ve tarihiyle senin hesabından gider. İşaretlemezsen sohbet izin gelene kadar bekler.'})]});
  if(!form)return;
  for(let i=0;i<n;i+=40)await patient('moveDMs',{approved:true,consentVersion,archive:form.archive,sources:sources.slice(i,i+40).map(({entry,proof})=>({entry,proof}))});
  S.pick.clear();
  await refresh();toast(n===1?'Aktarım başladı':num(n)+' sohbetin aktarımı başladı');
}
const op=(m,name,done,extra={})=>async()=>{await api('move',{id:m.id,op:name,confirmed:true,...extra});await refresh();toast(done)};
function dmActs(m,source){
  const k=m.phase.key,again=m.code==='reader';
  return [
    again&&source&&btn('Yeniden izin ver',()=>moveDMs([source]),{key:'again-'+m.id}),
    k==='wait'&&m.code==='perm'&&!m.opts.archive&&link('Beklemeden taşı',async()=>{
      if(!await ask({title:'İzin beklemeden taşı',ok:'Beklemeden taşı',body:()=>[h('p','Karşı tarafın mesajları, başında adı ve tarihiyle senin hesabından gönderilir. Sohbeti yine yalnızca katılımcıları görür.')]}))return;
      await op(m,'options','Mesajlar senin hesabından gönderilecek',{archive:true})()},{key:'solo-'+m.id}),
    ['look','stop'].includes(k)&&(m.stats.fix>0||m.code==='breaker')&&btn('İncele',()=>showIssues(m),{key:'issues-'+m.id}),
    ['move','scan','wait'].includes(k)&&!again&&link('Duraklat',op(m,'pause','Duraklatıldı'),{key:'pause-'+m.id}),
    ['paused','stop','ready'].includes(k)&&btn(k==='ready'?'Başlat':'Devam ettir',op(m,'start','Aktarım sürüyor'),{key:'go-'+m.id}),
    ['done','look'].includes(k)&&link('Yeni mesajları al',op(m,'sync','Yeni mesajlar aranıyor'),{key:'sync-'+m.id})];
}
function dmsView(){
  const d=S.dms||{rows:[],loading:true},q=S.find.dm,kind=S.find.dmKind||'',by=new Map(d.rows.map(x=>[x.entry.id,x]));
  const moves=S.board.dms.map(m=>({...m,phase:phase(m)})).sort((a,b)=>Number(['done'].includes(a.phase.key))-Number(['done'].includes(b.phase.key))||a.label.localeCompare(b.label,'tr'));
  const started=new Set(moves.map(m=>m.source)),blocked=x=>x.status==='noclick'||x.entry.group&&!d.access?.history;
  const rest=d.rows.filter(x=>!started.has(x.entry.id)),type=x=>x.entry.group?'group':'dm';
  const seen=rest.filter(x=>matches(x.entry.label,q)&&(!kind||type(x)===kind)),free=seen.filter(x=>!blocked(x)),chosen=rest.filter(x=>S.pick.has(x.entry.id)&&!blocked(x));
  const ended=moves.filter(m=>m.code==='reader'),revive=ended.map(m=>by.get(m.source)).filter(Boolean);
  return [h('div.top',h('h1','Sohbetlerin'),h('p.lead','Birebir ve grup sohbetlerin, kendine yazdığın notlarla birlikte taşınır. Sohbetin dışındaki kimse, yöneticiler dahil, göremez.')),
    ended.length>0&&notice('warn',h('p',h('b',num(ended.length)+' sohbetin aktarımı durdu.'),' 7 günlük aktarım iznin bitti veya kaldırıldı. Yeniden izin verirsen kaldığı yerden sürer.'),
      btn('Yeniden izin ver',()=>moveDMs(revive),{key:'revive',disabled:!revive.length})),
    moves.length>0&&h('section',{key:'moves'},h('h2','Taşınanlar'),
      h('ul.rows.moves',moves.map(m=>h('li',{key:m.id},mark(m.phase.key),h('div',h('strong',m.kind==='self'?'Kendime mesajlar':m.label),h('span',stateText(m))),
        progress(m),h('div.acts',dmActs(m,by.get(m.source))))))),
    h('section',{key:'rest'},h('h2',moves.length?'Taşınmayı bekleyenler':'Hangilerini taşıyalım?'),
      h('div.tools',search('dm','Kişi ara'),segments('Sohbet türü',kind,[['','Tümü',rest.length],['dm','Birebir'],['group','Grup']],v=>{S.find.dmKind=v}),
        link(free.length&&free.every(x=>S.pick.has(x.entry.id))?'Seçimi kaldır':'Görünenleri seç',()=>{const all=free.every(x=>S.pick.has(x.entry.id));for(const x of free)S.pick[all?'delete':'add'](x.entry.id)},{key:'all-dms',disabled:!free.length}),
        link('Listeyi yenile',loadDMs,{disabled:d.loading})),
      d.access?.note&&rest.some(x=>x.entry.group)&&notice('warn',d.access.note),d.warning&&notice('warn',d.warning),d.error&&notice('bad',d.error),
      h('ul.rows.picks',seen.slice(0,400).map(x=>h('li',{key:x.entry.id},
        tick(x.entry.label,S.pick.has(x.entry.id)&&!blocked(x),v=>{S.pick[v?'add':'delete'](x.entry.id);draw()},{note:standing(x),disabled:blocked(x)}),
        !blocked(x)&&h('div.acts',link('Mesaj seç',()=>openPicker(x),{key:'pick-'+x.entry.id}))))),
      d.loading?h('p.quiet',d.rows.length?'Grup sohbetleri yükleniyor, '+num(d.left)+' sayfa kaldı…':'Sohbetler yükleniyor…')
        :!seen.length&&!d.error&&h('p.quiet',rest.length?'Bu aramaya uyan sohbet yok.':d.rows.length?'Bütün sohbetlerin taşınıyor veya taşındı.':'Taşınacak sohbet bulunamadı.'),
      chosen.length>0&&h('div.sticky',h('span',num(chosen.length)+' sohbet seçildi'),btn(num(chosen.length)+' sohbeti taşı',()=>moveDMs(chosen),{kind:'main',key:'move-chosen'})))];
}

// ── Choosing single messages ───────────────────────────────────────────────
function openPicker(source){
  const P={source,range:'20',rows:[],chosen:new Set(),working:'',stop:false,to:'',ready:false};
  S.box={title:source.entry.self?'Kendime mesajlar':source.entry.label,wide:true,body:()=>pickerBody(P),foot:()=>pickerFoot(P),closed(){P.stop=true}};
  draw();
}
async function readMessages(P){
  Object.assign(P,{rows:[],chosen:new Set(),stop:false,ready:false,working:'Mesajlar okunuyor…'});draw();
  const seen=new Set(),want=P.range==='all'?Infinity:Number(P.range),stopped=()=>P.stop;
  const add=rows=>{for(const r of rows)if(!seen.has(r.ts)){seen.add(r.ts);P.rows.push(r)}P.rows.sort((a,b)=>b.ts.localeCompare(a.ts));P.working=num(P.rows.length)+' mesaj okundu…';draw()};
  try{
    let before,mains=0;
    do{
      const j=await patient('preview',{source:P.source,remaining:want===Infinity?'all':want-mains,...(before?{before}:{})},stopped);
      P.to=j.vault?'Yalnızca senin göreceğin arşiv kanalı':j.recipients.join(', ');
      mains+=j.rows.length;add(j.rows);
      for(const parent of j.threads){
        let cursor='';
        do{
          if(P.stop)return;
          const t=await patient('preview',{source:P.source,remaining:50,parent,...(cursor?{cursor}:{})},stopped);
          add(t.rows);cursor=t.cursor;
        }while(cursor);
      }
      before=j.next;
    }while(before&&mains<want&&!P.stop);
    P.ready=true;
  }finally{P.working='';draw()}
}
async function sendMessages(P){
  const todo=P.rows.filter(r=>P.chosen.has(r.ts)).sort((a,b)=>a.ts.localeCompare(b.ts));
  P.stop=false;
  let n=0;
  for(const r of todo){
    if(P.stop)break;
    P.working=num(++n)+' / '+num(todo.length)+' gönderiliyor…';draw();
    try{
      const j=await patient('send',{source:P.source,share:true,ts:r.ts,parent:r.parent,rev:r.rev},()=>P.stop);
      Object.assign(r,{result:j.status,done:j.state==='ok',open:j.open,skip:j.state==='ok'?'':r.skip});
    }catch(e){r.result=e.message;r.failed=true}
    P.chosen.delete(r.ts);
  }
  P.working='';draw();
}
function pickerBody(P){
  const free=P.rows.filter(r=>!r.skip&&!r.done);
  return [h('div.tools',segments('Mesaj aralığı',P.range,[['20','Son 20'],['100','Son 100'],['all','Tümü']],v=>{P.range=v}),
      btn(P.ready?'Yeniden oku':'Mesajları göster',()=>readMessages(P),{key:'read',disabled:!!P.working}),
      free.length>0&&link(free.every(r=>P.chosen.has(r.ts))?'Seçimi kaldır':'Uygun olanları seç',()=>{const all=free.every(r=>P.chosen.has(r.ts));for(const r of free)P.chosen[all?'delete':'add'](r.ts)},{key:'all-messages'})),
    P.to&&h('p.hint','Gideceği yer: ',h('b',P.to)),
    !P.rows.length&&h('p.quiet',P.working||(P.ready?'Bu aralıkta mesaj yok.':'Yalnızca seçtiğin mesajlar gönderilir. Başlamak için bir aralık seç.')),
    h('ul.messages',P.rows.map(r=>h('li',{key:r.ts,'data-off':r.skip||r.done?true:null},
      h('label',h('input',{type:'checkbox',checked:P.chosen.has(r.ts),disabled:!!r.skip||r.done||!!P.working,onchange:e=>{P.chosen[e.target.checked?'add':'delete'](r.ts);draw()}}),
        h('span.by',h('b',r.author),' ',r.date,r.parent&&' (yanıt)')),
      r.text&&h('p',r.text),r.files.map((f,i)=>h('span.file',{key:i+f.name},f.name)),
      r.lost.length>0&&h('p.lost','Taşınamayacak: '+r.lost.join(', ')),
      (r.result||r.skip)&&h('p.state',{'data-bad':r.failed||r.open||null},r.result||r.skip),
      r.open&&h('div.acts',link('ClickUp’ta var',async()=>{await api('settle',{source:P.source,ts:r.ts,how:'seen'});Object.assign(r,{open:false,done:true,result:'ClickUp’ta görüldü'})},{key:'seen-'+r.ts}),
        link('Yok, yeniden gönderilsin',async()=>{await api('settle',{source:P.source,ts:r.ts,how:'resend'});await readMessages(P)},{key:'resend-'+r.ts})))))];
}
function pickerFoot(P){
  return [h('span.quiet',P.working||(P.chosen.size?num(P.chosen.size)+' mesaj seçildi':'')),
    P.working?h('button.btn',{type:'button',onclick:()=>{P.stop=true;draw()}},'Durdur')
      :btn(P.chosen.size?num(P.chosen.size)+' mesajı gönder':'Mesaj seç',()=>sendMessages(P),{kind:'main',key:'send-chosen',disabled:!P.chosen.size})];
}
