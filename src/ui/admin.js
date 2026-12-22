// ── Channel transfers (administrators) ─────────────────────────────────────
const whyText={'skip:system':'Slack sistem kaydı','skip:bot':'uygulama mesajı','skip:empty':'boş kayıt','skip:gone':'Slack’te silinmiş dosya','skip:deleted':'Slack’te silinmiş mesaj',
  'skip:other':'desteklenmeyen kayıt','skip:left-out':'taşınmaması seçilen','fix:file':'dosyası eksik','fix:rejected':'ClickUp’ın reddettiği','fix:denied':'yazma yetkisi olmayan',
  'fix:net':'bağlantı nedeniyle gitmeyen','fix:unsure':'sonucu belirsiz','ok:refs':'eki kontrol edilebilir','ok:differs':'görünümü kontrol edilebilir'};
const channels=()=>S.board.channels.map(m=>({...m,phase:phase(m)})).sort((a,b)=>a.label.localeCompare(b.label,'tr'));
const asItems=moves=>moves.map(m=>({id:m.id,m,phase:m.phase}));
const waitingAuthors=moves=>{
  const by=new Map();
  for(const m of moves)if(m.phase.key!=='out')for(const a of m.authors)if(a.state==='wait')by.set(a.name,[...(by.get(a.name)||[]),m.label]);
  return by;
};
const reminder=(who,items)=>'Merhaba'+(who?' '+who.split(' ')[0]:'')+', Slack’ten ClickUp’a geçiyoruz. Yazışmaların taşınması için senden şunlar bekleniyor:\n'
  +items.map((x,i)=>i+1+'. '+x).join('\n')+'\n\nAdres: '+location.origin+'\nÖnce Slack, sonra ClickUp hesabını bağlaman yeterli. İzinler 7 gün sürer, istediğin an kaldırabilirsin.';
function askAuthors(moves){
  const by=waitingAuthors(moves);
  return copy([...by].map(([who,labels])=>who+': '+labels.join(', ')).join('\n')+'\n\n'+reminder('',['“Genel bakış” sekmesinde senden istenen kanal izinlerini ver.']),num(by.size)+' kişilik hatırlatma kopyalandı');
}
async function startMoves(moves){
  const n=moves.length,waiting=waitingAuthors(moves).size;
  if(!await ask({title:n===1?moves[0].label+' aktarımını başlat':num(n)+' kanalın aktarımını başlat',ok:'Aktarımı başlat',body:()=>[
    n>1&&h('p.names',list(moves.map(m=>m.label),14)),
    h('ul.terms',
      h('li',num(sum(moves,'left'))+' mesaj, yazanların ClickUp hesaplarından yeni mesaj olarak gönderilir. Slack’ten hiçbir şey silinmez.'),
      h('li','Aktarım arka planda sürer. Kota dolarsa bekleyip kendiliğinden devam eder.'),
      waiting>0&&h('li',num(waiting)+' kişi henüz izin vermedi. Onların olduğu kanallar izin gelene kadar bekler.'),
      h('li','Kanal üyelerine ClickUp bildirimi gidebilir. Başlamadan haber vermek iyi olur.'))]}))return;
  await each(moves,m=>api('move',{id:m.id,op:'start',confirmed:true}),m=>m.label,'kanalın aktarımı başladı','Aktarım başladı');
  await refresh();
}
async function syncMoves(moves){
  await each(moves,m=>api('move',{id:m.id,op:'sync'}),m=>m.label,'kanalda yeni mesajlar aranıyor','Yeni mesajlar aranıyor');
  await refresh();
}
async function setOption(m,name,on){
  const texts={archive:['İzin vermeyenleri beklemeden taşı','İzni olmayan yazarların mesajları, başında adı ve tarihiyle bu kanala izin veren bir üyenin hesabından gönderilir.'],
    guests:['Harici üyelere rağmen taşı','Hedef ClickUp kanalında şirket dışından hesaplar var. Taşınan bütün mesajları ve dosyaları görebilirler.']};
  if(on&&texts[name]&&!await ask({title:texts[name][0],ok:'Onayla',body:()=>[h('p',texts[name][1]),name==='guests'&&notice('warn',m.flag)]}))return;
  await api('move',{id:m.id,op:'options',confirmed:true,[name]:on});
  await refresh();
}
async function pickTarget(m){
  const {targets,private:priv}=await patient('targets',{id:m.id}),same=targets.find(t=>fold(t.label)===fold(m.label.slice(1)));
  const form=await ask({title:m.label+' nereye taşınsın?',ok:'Hedefi seç',form:{id:same?.id||'',q:''},ready:f=>!!f.id,body:f=>[
    h('p.hint',priv?'Yalnızca özel ClickUp kanalları listelenir. Üyelerinin tamamı Slack kanalında da olmalı.':'Yalnızca herkese açık ClickUp kanalları listelenir.'),
    h('input.search',{type:'search',value:f.q,placeholder:'ClickUp kanalı ara','aria-label':'ClickUp kanalı ara',oninput:e=>{f.q=e.target.value;draw()}}),
    h('ul.rows.picks',targets.filter(t=>matches(t.label,f.q)).slice(0,200).map(t=>h('li',{key:t.id},h('label.tick',h('input',{type:'radio',name:'target',checked:f.id===t.id,onchange:()=>{f.id=t.id;draw()}}),h('span','#'+t.label))))),
    !targets.length&&h('p.quiet','Uygun bir ClickUp kanalı yok. ClickUp’ta aynı gizlilikte bir kanal açıp yeniden dene.')]});
  if(!form)return;
  await api('move',{id:m.id,op:'target',confirmed:true,target:form.id,name:targets.find(t=>t.id===form.id).label});
  await refresh();toast('Hedef seçildi');
}
// Undelivered messages and accounts from outside the company are the migration owner's to decide.
const forOwner=m=>m.kind==='channel'&&!S.me.owner&&(m.phase.key==='look'||m.code==='guests');
// The one thing to do next for a channel, in its row and in the attention list alike.
function nextStep(m){
  const k=m.phase.key,key=name=>({key:name+'-'+m.id}),go=(text='Devam ettir')=>btn(text,op(m,'start','Aktarım sürüyor'),key('go'));
  if(forOwner(m))return null;
  if(k==='ready')return btn('Başlat',()=>startMoves([m]),key('go'));
  if(k==='paused')return go();
  if(k==='done')return null;
  if(k==='look')return btn('İncele',()=>showIssues(m),key('issues'));
  if(k==='out')return link('Kapsama al',op(m,'in','Kapsama alındı'),key('in'));
  if(k==='move'||k==='scan')return m.run?link('Duraklat',op(m,'pause','Duraklatıldı'),key('pause')):null;
  if(m.code==='perm')return btn('Hatırlatmayı kopyala',()=>askAuthors([m]),key('ask'));
  if(m.code==='target')return btn('Hedefi seç',()=>pickTarget(m),key('target'));
  if(m.code==='guests')return btn('Onayla',()=>setOption(m,'guests',true),key('guests'));
  if(m.code==='breaker'&&S.me.owner)return btn('Nedenleri gör',()=>showIssues(m),key('issues'));
  if(m.code==='reader'||m.code==='archive')return btn('Kanala izin ver',()=>renew(m.source,m.label),key('renew'));
  return go('Yeniden dene');
}
const groups={'':()=>true,act:m=>['stop','look'].includes(m.phase.key),wait:m=>m.phase.key==='wait',ready:m=>m.phase.key==='ready',move:m=>['move','scan','paused'].includes(m.phase.key),done:m=>['done','look'].includes(m.phase.key),out:m=>m.phase.key==='out'};
const groupOf={scan:'move',ready:'ready',wait:'wait',stop:'act',paused:'move',move:'move',look:'act',done:'done',out:'out'};
function progress(m){
  const s=m.stats,read=['scan'].includes(m.phase.key);
  return h('div.progress',bar(m),h('span.count',read&&!s.ok?(s.total?num(s.total)+' kayıt okundu':'Okunuyor'):s.total?num(s.total-s.left)+' / '+num(s.total):'Kayıt yok'));
}
function channelRow(m){
  const open=S.open.has(m.id),toggle=()=>{S.open[open?'delete':'add'](m.id);draw()};
  return h('li.channel',{key:m.id,id:'c-'+m.id,'data-open':open||null},
    h('div.line',mark(m.phase.key),
      h('button.title',{type:'button','aria-expanded':String(open),onclick:toggle},h('strong',m.label,m.priv&&icon(icons.lock)),h('span',stateText(m))),
      progress(m),h('div.acts',nextStep(m)),
      h('button.x',{type:'button','aria-label':m.label+' ayrıntıları','aria-expanded':String(open),onclick:toggle},icon(icons.more,open?'up':''))),
    open&&channelMore(m));
}
function channelMore(m){
  const s=m.stats,k=m.phase.key,started=s.ok>0,states={ok:'İzin verdi',wait:'İzni bekleniyor',archive:'Giriş yapamıyor, arşivden gider',bot:'Uygulama'};
  const why=Object.entries(s.why||{}).map(([id,n])=>num(n)+' '+(whyText[id]||id)).join(', ');
  return h('div.more',
    facts(['Taşınan',num(s.ok)+' mesaj'],['Sırada',num(s.left)+' mesaj'],['Atlanan',num(s.skip)+' kayıt'],['Kontrol bekleyen',num(s.fix)+' mesaj'],
      ['ClickUp hedefi',m.target?'#'+m.target.replace(/^#/,''):'Aynı adlı kanal, yoksa açılır'],m.started&&['Başladı',when(m.started)],m.finished&&k==='done'&&['Bitti',when(m.finished)]),
    why&&h('p.hint','Ayrıntı: '+why+'.'),
    forOwner(m)&&h('p.hint','Buna geçiş sorumlusu karar verir.'),
    m.authors.length>0&&h('div.authors',h('h3','Mesajı sırada olanlar'),h('ul',m.authors.slice(0,60).map(a=>h('li',{key:a.name+a.state,'data-s':a.state},h('div',h('b',a.name),h('span',states[a.state])),h('span',num(a.n)+' mesaj')))),
      m.authors.length>60&&h('p.quiet',num(m.authors.length-60)+' kişi daha var.')),
    k!=='out'&&h('div.options',
      tick('İzin vermeyenleri bekleme',!!m.opts.archive,v=>run('opt-'+m.id,()=>setOption(m,'archive',v)),{note:'Mesajları, başında adı ve tarihiyle izin veren bir üyenin hesabından gider.'}),
      tick('Uygulama mesajlarını da taşı',!!m.opts.bots,v=>run('opt-'+m.id,()=>setOption(m,'bots',v)),{note:'Kapalıyken yalnızca yanıt almış uygulama mesajları taşınır.'}),
      (m.code==='guests'||m.opts.guests)&&tick('Hedefteki harici üyeleri onayla',!!m.opts.guests,v=>run('opt-'+m.id,()=>setOption(m,'guests',v)),{disabled:!S.me.owner&&!m.opts.guests})),
    h('div.acts',
      (s.fix>0||s.look>0)&&S.me.owner&&link('Kontrol listesini aç',()=>showIssues(m),{key:'open-issues-'+m.id}),
      (!started||m.code==='target')&&k!=='out'&&link('Hedefi seç',()=>pickTarget(m),{key:'open-target-'+m.id}),
      ['done','look'].includes(k)&&link('Yeni mesajları al',()=>syncMoves([m]),{key:'open-new-'+m.id}),
      ['ready','paused','wait','stop'].includes(k)&&link('Geçmişi yeniden tara',()=>syncMoves([m]),{key:'open-sync-'+m.id}),
      m.run&&['wait','stop'].includes(k)&&link('Duraklat',op(m,'pause','Duraklatıldı'),{key:'open-pause-'+m.id}),
      !started&&k!=='out'&&link('Kapsam dışına al',op(m,'out','Kapsam dışına alındı'),{key:'open-out-'+m.id})));
}
function channelsView(){
  const all=channels(),state=S.find.state||'',seen=all.filter(m=>groups[state](m)&&matches(m.label,S.find.channel)),n=k=>all.filter(groups[k]).length;
  const ready=seen.filter(groups.ready),done=seen.filter(m=>m.phase.key==='done'),waiting=seen.filter(m=>m.code==='perm'),going=seen.filter(m=>m.run&&['move','scan'].includes(m.phase.key)),held=seen.filter(m=>m.phase.key==='paused');
  const forAll=(moves,op,extra,text)=>async()=>{await each(moves,m=>api('move',{id:m.id,op,...extra}),m=>m.label,text);await refresh()};
  const labels=[['','Tümü'],['act','Karar bekleyen'],['wait','İzin bekleyen'],['ready','Hazır'],['move','Süren'],['done','Biten'],['out','Kapsam dışı']];
  return [h('div.top',h('h1','Kanallar'),h('p.lead','Bir üye izin verdiğinde kanal burada belirir ve geçmişi taranır. Tarama bitince aktarımı sen başlatırsın.')),
    h('section',
      h('div.tools',search('channel','Kanal ara'),segments('Durum',state,labels.filter(([k])=>!k||n(k)||k===state).map(([k,t])=>[k,t,n(k)]),v=>{S.find.state=v})),
      (ready.length>1||waiting.length>1||state==='done'&&done.length>1||state==='move'&&going.length+held.length>1)&&h('div.bulk',
        state==='move'&&going.length>1&&btn('Süren '+num(going.length)+' aktarımı duraklat',forAll(going,'pause',{},'aktarım duraklatıldı'),{key:'pause-all'}),
        state==='move'&&held.length>1&&btn('Duraklatılan '+num(held.length)+' aktarımı sürdür',forAll(held,'start',{confirmed:true},'aktarım sürüyor'),{key:'resume-all'}),
        ready.length>1&&btn(num(ready.length)+' hazır kanalı başlat',()=>startMoves(ready),{kind:'main',key:'start-all'}),
        waiting.length>1&&btn('İzin bekleyenlere hatırlatma kopyala',()=>askAuthors(waiting),{key:'ask-all'}),
        state==='done'&&done.length>1&&btn('Bitenlerde yeni mesajları al',()=>syncMoves(done),{key:'sync-all'})),
      h('ul.channels',seen.map(channelRow)),
      !seen.length&&h('p.quiet',all.length?'Bu aramaya uyan kanal yok.':'Henüz izin verilmiş kanal yok. İlk izni İzinler sekmesinden sen de verebilirsin.')),
    S.me.owner?uncovered():!S.board.ownerSet&&notice('warn','Kişi listesi, kayıtlar ve kapsam görünümü kapalı. Worker’da MIGRATION_OWNER değişkenine tek bir yönetici e-postası yaz.')];
}
// Channels nobody has allowed yet: the ones that would be left behind.
async function loadCoverage(){S.coverage=(await patient('coverage')).channels;draw()}
function uncovered(){
  const c=S.coverage,q=S.find.cover,seen=(c||[]).filter(x=>matches(x.label,q)&&(S.find.archived||!x.archived)),mine=seen.filter(x=>x.source),old=(c||[]).filter(x=>x.archived).length;
  return h('section',{key:'coverage',id:'kapsam'},h('h2','Henüz izin verilmemiş kanallar'),
    h('p.hint','Bunlar için kimse izin vermedi, bu hâliyle Slack’te kalırlar. Özel kanallar yalnızca sen üyeysen veya bir üye kanal adlarını paylaştıysa görünür.'),
    !c?h('p.quiet','Kanallar karşılaştırılıyor…'):[
      h('div.tools',search('cover','Kanal ara'),old>0&&tick('Arşivdekileri göster ('+num(old)+')',!!S.find.archived,v=>{S.find.archived=v;draw()}),link('Yenile',loadCoverage,{key:'reload-coverage'})),
      mine.length>1&&h('div.bulk',btn(num(mine.length)+' kanala kendi hesabımla izin ver',async()=>{await allowChannels(mine.map(x=>x.source));await loadCoverage()},{key:'cover-all'})),
      h('ul.rows',seen.slice(0,300).map(x=>h('li',{key:x.label+(x.source?.entry.id||x.contacts[0]||'')},
        h('div',h('strong',x.label,x.private&&icon(icons.lock)),h('span',[x.archived&&'Arşivde',x.shared&&'Başka bir şirketle paylaşılıyor',x.contacts.length>0&&'Üyesi: '+list(x.contacts)].filter(Boolean).join('. '))),
        h('div.acts',x.source?link('İzin ver',async()=>{await allowChannels([x.source]);await loadCoverage()},{key:'cover-'+x.source.entry.id})
          :btn('İstek metnini kopyala',()=>copy(reminder('',['İzinler sekmesinde '+x.label+' kanalına izin ver.']),'İstek metni kopyalandı'),{key:'askfor-'+x.label}))))),
      !seen.length&&h('p.quiet',(c.length?'Bu aramaya uyan kanal yok.':'Bildiğimiz bütün kanallar kapsamda.'))]);
}

// ── Messages that need a look ──────────────────────────────────────────────
const issueText={file:'Dosya taşınamadı',rejected:'ClickUp mesajı kabul etmedi',denied:'Yazanın bu hedefe yazma yetkisi yok',net:'Bağlantı sorunu nedeniyle gönderilemedi',unsure:'Gönderildi mi belli değil, ClickUp’ta ara',
  refs:'Taşındı, ekin görünümüne göz at',differs:'Taşındı, metin farklı görünebilir',gone:'Dosyası Slack’te silinmiş',empty:'Boş kayıt',deleted:'Slack’te silinmiş',other:'Desteklenmeyen Slack kaydı','left-out':'Taşınmaması seçildi'};
async function showIssues(m){
  const B={rows:null},load=async()=>{B.rows=(await patient('issues',{id:m.id})).rows;draw()};
  const settle=async(r,how)=>{await api('resolve',{id:m.id,ts:r.ts,how});B.rows=B.rows.filter(x=>x!==r);await refresh()};
  S.box={title:m.kind==='channel'?m.label+' kontrol listesi':'Kontrol listesi',wide:true,body:()=>{
    if(!B.rows)return [h('p.quiet','Liste hazırlanıyor…')];
    const act=B.rows.filter(r=>r.state==='fix'),look=B.rows.filter(r=>r.state==='ok'),skip=B.rows.filter(r=>r.state==='skip');
    const block=(title,rows,acts)=>rows.length>0&&h('div.issues',{key:title},h('h3',title+' ('+num(rows.length)+')'),h('ul.rows',rows.map(r=>h('li',{key:r.ts},
      h('div',h('strong',issueText[r.code]||r.code),h('span',r.name+', '+when(Number(r.ts))+(r.detail?'. '+r.detail.replaceAll(' · ',', '):''))),
      h('div.acts',r.link&&h('a',{href:r.link,target:'_blank',rel:'noopener noreferrer'},'Slack’te aç',icon(icons.out)),acts?.(r))))));
    const key=(name,r)=>({key:name+r.ts});
    return [!B.rows.length&&h('p.quiet','Kontrol bekleyen mesaj yok.'),
      block('Karar bekleyenler',act,r=>[
        r.code==='unsure'?btn('Yok, yeniden gönder',()=>settle(r,'resend'),key('resend',r)):btn('Yeniden dene',()=>settle(r,'retry'),key('retry',r)),
        link(r.code==='unsure'?'ClickUp’ta var':'Böyle kalsın',()=>settle(r,'seen'),key('seen',r)),
        r.code!=='unsure'&&r.code!=='file'&&link('Taşıma',()=>settle(r,'leave'),key('leave',r))]),
      block('Göz atılabilir',look,r=>[link('Baktım, sorun yok',()=>settle(r,'seen'),key('seen',r))]),block('Taşınmayanlar',skip)];
  },foot:()=>[h('span'),B.rows?.some(r=>r.state==='fix'&&r.code!=='unsure')&&btn('Hepsini yeniden dene',async()=>{await op(m,'retry','Yeniden deneniyor')();closeBox()},{key:'retry-all'}),
    m.code==='breaker'&&btn('Aktarıma devam et',async()=>{await op(m,'start','Aktarım sürüyor')();closeBox()},{kind:'main',key:'go-on'})]};
  draw();
  await load();
}

// ── People and records (migration owner) ───────────────────────────────────
async function loadPeople(){S.people=(await patient('people')).people;S.peopleAt=now();draw()}
const missing=p=>[!p.click&&'ClickUp hesabını aç.',!p.login&&'Slack ve ClickUp hesaplarını bağla.',p.needs.length>0&&'Şu kanallara izin ver: '+p.needs.join(', ')+'.',!p.dm&&'İstersen “İzinler” sekmesinden DM izni ver, sohbet arkadaşların beklemesin.',!p.dms&&'“Sohbetler” sekmesinden özel sohbetlerini taşı.'].filter(Boolean);
function peopleView(){
  const all=S.people,q=S.find.person,only=S.find.people??'open',late=p=>missing(p).length>0;
  const seen=(all||[]).filter(p=>matches(p.label+' '+p.email,q)&&(only==='all'||late(p))),n=f=>(all||[]).filter(f).length;
  const state=(on,yes,no)=>h('span.yes',{'data-on':on?true:null},!!on&&icon(icons.check),on?yes:no);
  return [h('div.top',h('h1','Kişiler'),h('p.lead',all?'Bağlanan '+num(n(p=>p.login))+', DM izni veren '+num(n(p=>p.dm))+', sohbetlerini taşıyan '+num(n(p=>p.dms))+'. Toplam '+num(all.length)+' kişi.':'Slack ve ClickUp üyeleri eşleştiriliyor…')),
    all&&h('section',
      h('div.tools',search('person','Kişi ara'),segments('Kişiler',only,[['open','Eksiği olanlar',n(late)],['all','Tümü',all.length]],v=>{S.find.people=v}),
        btn('Genel hatırlatma metnini kopyala',()=>copy(reminder('',['Slack ve ClickUp hesaplarını bağla.','“Genel bakış” sekmesinde senden istenen izinleri ver.','“Sohbetler” sekmesinden özel sohbetlerini taşı.']),'Hatırlatma metni kopyalandı')),link('Yenile',loadPeople,{key:'reload-people'})),
      h('div.scroll',h('table.people',h('thead',h('tr',['Kişi','Hesaplar','DM izni','Kanal izinleri','Sohbetleri','Hatırlatma'].map((t,i)=>h('th',{key:i,scope:'col'},t)))),
        h('tbody',seen.map(p=>h('tr',{key:p.email},
          h('th',{scope:'row'},h('strong',p.label),h('span',p.email)),
          h('td',{'data-label':'Hesaplar'},p.click?state(p.login,'Bağlı','Bağlanmadı'):h('span.yes','ClickUp hesabı yok')),
          h('td',{'data-label':'DM izni'},state(p.dm,'Bitiş '+when(p.dm),'Yok')),
          h('td',{'data-label':'Kanal izinleri'},p.needs.length?h('span.yes',num(p.needs.length)+' kanal bekliyor'):state(true,'Eksik yok','')),
          h('td',{'data-label':'Sohbetleri'},p.dms?[num(p.dms.done)+' / '+num(p.dms.n)+' bitti',p.dms.fix>0&&', '+num(p.dms.fix)+' mesaj kontrol bekliyor']:'Başlamadı'),
          h('td.last',missing(p).length>0&&link('Hatırlat',()=>copy(reminder(p.label,missing(p)),p.label+' için metin kopyalandı'),{key:'remind-'+p.email}))))))),
      !seen.length&&h('p.quiet',q?'Bu aramaya uyan kişi yok.':'Herkes üzerine düşeni tamamladı.'))];
}
// The server separates subject and details with a dot. Shown as a sentence with the subject in front.
function sentence(text){
  const [head,...rest]=text.replaceAll(' • ',', ').split(' · ');
  return h('span',rest.length?[h('b',head),' ',rest.join(', ')]:head);
}
const levelText={audit:'İzin ve kararlar',info:'İlerleme',warn:'Uyarılar',error:'Hatalar'};
async function loadEvents(more){
  const L=more?S.events:S.events={rows:[],next:undefined},level=S.find.level||'';
  draw();
  const j=await patient('events',{...(more?{before:L.next}:{}),...(level?{level}:{})});
  L.rows.push(...j.events);L.next=j.next;draw();
}
async function saveEvents(){
  const rows=[],level=S.find.level||'';
  let before;
  do{
    const j=await patient('events',{...(before?{before}:{}),...(level?{level}:{})});
    rows.push(...j.events);before=j.next;
  }while(before&&rows.length<20000);
  // A leading apostrophe keeps spreadsheets from reading a cell as a formula.
  const cell=v=>'"'+String(v).replace(/^[=+\-@\t]/,'\'$&').replaceAll('"','""')+'"';
  const csv='\ufeff'+[['Tarih','Tür','Kişi','Kayıt'],...rows.map(r=>[fullTime(r.at),levelText[r.level],r.who,r.text])].map(r=>r.map(cell).join(';')).join('\r\n');
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'}));a.download='gecis-kayitlari.csv';a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),60000);
  toast(num(rows.length)+' kayıt indirildi');
}
function recordsView(){
  const L=S.events,q=S.find.event,seen=(L?.rows||[]).filter(e=>matches(e.text+' '+e.who,q));
  return [h('div.top',h('h1','Kayıtlar'),h('p.lead','Kim neye izin verdi, ne başladı, ne takıldı. Mesaj metni ve özel sohbet adları burada yer almaz.')),
    h('section',h('div.tools',search('event','Kayıtlarda ara'),segments('Kayıt türü',S.find.level||'',[['','Tümü'],...Object.entries(levelText)],v=>{S.find.level=v;run('events-'+v,()=>loadEvents())}),
        btn('CSV indir',saveEvents),link('Yenile',()=>loadEvents(),{key:'reload-events'})),
      h('ol.events',seen.map(e=>h('li',{key:e.id,'data-level':e.level},h('time',when(e.at)),sentence(e.text),h('span.who',e.who)))),
      L?.next===undefined?h('p.quiet','Kayıtlar yükleniyor…'):!seen.length&&h('p.quiet','Kayıt yok.'),
      L?.next&&btn('Daha eski kayıtlar',()=>loadEvents(true),{key:'older'}))];
}
