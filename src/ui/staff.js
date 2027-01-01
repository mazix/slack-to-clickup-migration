// ── Signing in ─────────────────────────────────────────────────────────────
async function connect(provider,extra){
  const {url}=await api(provider,extra);
  if(url)location.assign(url);else await boot();
  await pause(4000);   // keep the button busy while the browser leaves
}
const seven=()=>T('İzin 7 gün sürer. İstediğin an kaldırabilirsin, çıkış yapmak izni kapatmaz.','The permission lasts 7 days. You can withdraw it at any time. Signing out does not end it.');
// The migration owner may answer for everyone who is connected. Whoever connects or gives a permission reads that beforehand.
const answers=()=>(S.board||S.me).behalf;
const dmPurpose=()=>T('Seninle birebir veya grup sohbeti olan iş arkadaşların kendi sohbetlerini taşırken, senin yazdığın mesajlar senin ClickUp hesabından gider.',
  'When colleagues move their direct or group conversations with you, the messages you wrote are sent from your ClickUp account.')
  +(answers()?T(' Kanallarda yazdıkların da bu erişimle, senin hesabından taşınır.',' What you wrote in channels is moved with this access as well, from your own account.'):'');
const dmTerms=()=>h('ul.terms',
  h('li',seven()),
  h('li',T('İzin süresince yazdığın yeni mesajlar da kapsama girer.','It also covers new messages you write during that time.')),
  answers()&&h('li',T('Geçiş sorumlusu, tek tek beklenmesin diye kanallara bağlı üyeler adına izin veriyor. İstemediğin kanalı “İzinler” sekmesinden reddedebilirsin.','So that nobody has to wait for single permissions, the migration owner allows channels on behalf of connected members. You can refuse any channel under “Permissions”.')),
  h('li',T('Mesajları yalnızca o sohbette olanlar görür. Yöneticiler özel sohbetlerin adını ve içeriğini göremez.','Only the people in a conversation see its messages. Administrators cannot see the names or the content of private conversations.')),
  h('li',T('ClickUp erişimin bu süre boyunca şifreli saklanır. Slack erişimin bu izinle saklanmaz.','Your ClickUp access is stored encrypted for that time. Your Slack access is not stored with this permission.')));
// Three messages cross the line in turn. Each has two sides: how it looks in Slack and how it arrives.
function crossingTalk(){
  const talks=[['Elif Kaya','10:24',T('14.03.2025 10:24:05 TSİ','14 Mar 2025 10:24:05 GMT+3'),T('Revize teklif ekte. Cumaya kadar onaylayalım.','The revised quote is attached. Let’s approve it by Friday.'),T('teklif-rev2.pdf','quote-rev2.pdf')],
    ['Murat Demir','10:31',T('14.03.2025 10:31:40 TSİ','14 Mar 2025 10:31:40 GMT+3'),T('Toplantıyı 14:30’a aldım, uygun mu?','I moved the meeting to 14:30, does that work?')],
    ['Zeynep Ak','11:02',T('14.03.2025 11:02:17 TSİ','14 Mar 2025 11:02:17 GMT+3'),T('Müşteri numuneleri onayladı.','The customer approved the samples.')]];
  return h('figure',h('div.flight',{'aria-hidden':'true'},talks.map(([who,at,stamp,words,paper],i)=>h('div.hop',{key:i,css:{'--i':String(i)}},h('div.leap',
      h('div.say',face(who),h('span.by',who+' ',h('time',at)),h('p',words),paper&&h('span.file',paper)),
      h('div.say.ours',face(who,true),h('span.by','Slack · '+who,h('time',stamp)),h('p',words),paper&&h('span.file',paper)))))),
    h('figcaption',T('Solda Slack’teki, sağda ClickUp’a ulaşan mesaj. Yazan kişi, tarih, yanıtlar ve dosyalar korunur.','On the left the message in Slack, on the right the one that arrived in ClickUp. Author, date, replies and files are kept.')));
}
function startView(){
  // Two permissions are ticked beforehand. What somebody cleared stays cleared, also when ClickUp has to be connected again.
  const me=S.me,linked=me.slack,wants={...me.wants,...S.find.wants};
  const want=(key,label,note)=>tick(label,wants[key],v=>{S.find.wants={...wants,[key]:v};draw()},{key,note});
  return [h('div.stage',{key:'stage',css:lined()},tide(),h('div.pitch',h('div.top',{key:'start'},
      h('h1',T('Slack’ten ClickUp’a geçiyoruz','We are moving from Slack to ClickUp')),
      h('p.lead',me.behalf?T('Yazışmaların ve dosyaların seninle gelsin. İki hesabını bağla, sohbetlerinden hangilerinin taşınacağını sen seç.','Bring your messages and files along. Connect your two accounts, then choose which conversations move.')
        :T('Yazışmaların ve dosyaların seninle gelsin. İki hesabını bağla, neyin taşınacağını sen seç.','Bring your messages and files along. Connect your two accounts, then choose what moves.')),
      me.message&&notice('bad',me.message)),crossingTalk())),
    h('section.start',
      h('ol.steps',
        h('li',{key:'slack','data-state':linked?'done':'now'},h('img',{src:logos.slack,alt:''}),
          h('div',h('strong',linked?T('Slack bağlandı','Slack is connected'):T('Slack hesabını bağla','Connect your Slack account')),h('span',linked?me.email:T('Yazışmaların buradan okunur. @{{domain}} adresini kullan.','Your messages are read from here. Use your @{{domain}} address.'))),
          linked?h('span.ok',icon(icons.check)):btn(T('Slack’i bağla','Connect Slack'),()=>connect('slack'),{kind:'main'})),
        h('li',{key:'click','data-state':linked?'now':'later',born:n=>linked&&setTimeout(()=>n.scrollIntoView({block:'nearest'}))},h('img',{src:logos.click,alt:''}),
          h('div',h('strong',T('ClickUp hesabını bağla','Connect your ClickUp account')),h('span',linked?T('Yazışmaların buraya taşınır. Bağlandığında aşağıdaki iki izni de 7 günlüğüne vermiş olursun. İstemediğinin işaretini kaldırabilirsin.','Your messages move here. Connecting also gives the two permissions below for 7 days. You can clear the box of any you do not want.'):T('Yazışmaların buraya taşınır. Önce Slack’i bağla.','Your messages move here. Connect Slack first.')),
            linked&&h('div.wants',want('dmConsent',giveDM(),dmPurpose()),
              h('details',h('summary',T('DM izni neyi kapsar?','What does the DM permission cover?')),dmTerms()),
              want('inventory',T('Özel kanallarımın adlarını geçiş sorumlusuyla paylaş','Share the names of my private channels with the migration owner'),
                T('Hiçbir kanal unutulmasın diye. Yalnızca ad, arşiv durumu ve iş e-postan görünür, mesajlar paylaşılmaz.','So that no channel is forgotten. Only the name, the archive state and your work email are visible. Messages are not shared.')),
              btn(T('ClickUp’ı bağla','Connect ClickUp'),()=>connect('clickup',{...wants,consentVersion}))))))),
  h('section.answers',h('h2',T('Merak edilenler','Common questions')),h('div',[
    [T('Slack’teki mesajlarım silinir mi?','Will my messages in Slack be deleted?'),T('Hayır. Slack’ten hiçbir şey silinmez, ClickUp’ta yeni kopyaları oluşturulur.','No. Nothing is deleted from Slack. New copies are created in ClickUp.')],
    [T('Özel mesajlarımı kim görür?','Who can see my private messages?'),T('Yalnızca o sohbette olanlar. Yöneticiler kanallarda ilerlemeyi, yazarları ve son mesajların tarihini görür. Özel sohbetlerin adını ve içeriğini göremez.','Only the people in that conversation. For channels, administrators see the progress, the authors and the dates of the last messages. They see neither the names nor the content of private conversations.')],
    [T('Sayfayı açık tutmam gerekir mi?','Do I have to keep this page open?'),T('Hayır. Aktarım arka planda sürer, istediğin zaman dönüp bakabilirsin.','No. The transfer runs in the background, and you can come back to look at any time.')],
    [T('ClickUp’ta bildirim gelir mi?','Will I get notifications in ClickUp?'),T('Taşınan her mesaj ClickUp’ta yeni mesaj sayılır, bildirim gelebilir. Geçiş bitene kadar sohbet bildirimlerini sessize alman yeterli.','Every moved message counts as a new one in ClickUp, so you may get notifications. Mute chat notifications until the migration is over.')]
  ].map(([q,a])=>h('details',{key:q},h('summary',q),h('p',a)))))];
}

// ── Permissions ────────────────────────────────────────────────────────────
// While the owner allows channels on behalf of connected members, stored Slack access can open other private channels as well.
const alsoOpens=()=>answers()&&h('li',T('Geçiş sorumlusu, üyesi olduğun başka özel kanalları da bu erişimle taşıtabilir. Bunları “İzinler” sekmesinde görür ve reddedebilirsin.','The migration owner may have other private channels you are in moved with this access as well. You see them under “Permissions” and can refuse them.'));
const channelTerms=()=>h('ul.terms',
  h('li',seven()),
  h('li',T('Kanalın geçmişi ve izin süresince yazılan yeni mesajlar senin Slack erişiminle okunur.','The channel’s history and new messages written during that time are read with your Slack access.')),
  h('li',T('Yazdıkların senin ClickUp hesabından gider. Ayrılan veya giriş yapamayan yazarların mesajları, adları ve tarihleriyle senin hesabından gönderilebilir.','What you wrote is sent from your ClickUp account. Messages of authors who left or cannot sign in may be sent from your account, with their name and date.')),
  alsoOpens(),
  h('li',T('Aynı adda bir ClickUp kanalı yoksa, aynı gizlilikte ve aynı üyelerle senin hesabınla açılır.','If ClickUp has no channel with the same name, one is created with your account, with the same visibility and the same members.')),
  h('li',T('Erişimin süre bitene kadar şifreli saklanır. Mesaj metni kaydedilmez. Yöneticiler yalnızca kanal adını, yazar adlarını, ilerlemeyi ve son 5 mesajın kimden, ne zaman geldiğini görür.','Your access is stored encrypted until the permission ends. Message text is not stored. Administrators only see the channel name, the authors’ names, the progress, and who sent the last 5 messages and when.')));
const allowText=n=>T(num(n)+' kanala izin ver','Allow '+some(n,'channel'));
async function allowChannels(sources){
  const n=sources.length,label=sources[0].entry.label;
  if(!await ask({title:n===1?T(label+' için izin ver','Allow '+label):allowText(n),ok:T('İzin ver','Allow'),
    body:()=>[n>1&&h('p.names',list(sources.map(x=>x.entry.label),12)),channelTerms(),
      S.me.admin&&sources.some(x=>x.entry.archived)&&notice('warn',T('Seçtiklerin arasında Slack’te arşivlenmiş kanal var. Böyle kanallar varsayılan olarak taşınmaz, bunları sen eklemiş olursun.','Your choice includes a channel that is archived in Slack. Such channels do not move by default. This way you add them.')),
      sources.some(x=>x.entry.shared)&&notice('warn',T('Seçtiklerin arasında başka bir şirketle paylaşılan kanal var. O kişilerin mesajları da adlarıyla taşınır, ClickUp kanalına eklenmezler.','Your choice includes a channel shared with another company. The messages of those people are moved with their names, but they are not added to the ClickUp channel.'))]}))return;
  await each(sources,source=>patient('grant',{approved:true,consentVersion,allowCreate:true,source}),x=>x.entry.label,done=>T(num(done)+' kanala izin verildi',some(done,'channel')+' allowed'),T('İzin verildi','Channel allowed'));
  S.pick.clear();
  await refresh();
  if(S.me.owner&&S.coverage)loadCoverage().catch(()=>{});
}
// Runs one request per item and reports what worked and what did not, by name. Returns the ones that worked.
async function each(items,act,name,many,single){
  const failed=[],done=[];
  for(const x of items)try{await act(x);done.push(x)}catch(e){failed.push(h('li',{key:name(x)},h('b',name(x)),' ',e.message))}
  if(done.length)toast(done.length===1&&single?single:many(done.length));
  if(failed.length){S.box={title:T(num(failed.length)+' tanesi tamamlanamadı',num(failed.length)+' could not be completed'),body:()=>[h('ul.terms',failed)]};draw()}
  return done;
}
const giveDM=()=>T('DM izni ver','Give DM permission'),stays=()=>T('Taşınmış mesajlar ClickUp’ta kalır.','Messages that have already been moved stay in ClickUp.');
async function allowDM(){
  if(!await ask({title:giveDM(),ok:giveDM(),body:()=>[h('p',dmPurpose()),dmTerms()]}))return;
  await api('grantDM',{approved:true,consentVersion});
  await refresh(true);toast(T('DM izni verildi','DM permission given'));
}
async function dropDM(){
  if(!await ask({title:T('DM iznini kaldır','Withdraw DM permission'),ok:T('İzni kaldır','Withdraw'),body:()=>[h('p',T('İş arkadaşların sohbetlerinizi taşırken senin mesajların artık senin hesabından gönderilemez. ','When colleagues move your conversations, your messages can no longer be sent from your account. ')+stays())]}))return;
  await api('revokeDM',{approved:true});
  await refresh(true);toast(T('DM izni kaldırıldı','DM permission withdrawn'));
}
async function dropPermit(id,name,text){
  if(!await ask({title:T(name+' iznini kaldır','Withdraw the permission for '+name),ok:T('İzni kaldır','Withdraw'),body:()=>[h('p',text+' '+stays())]}))return;
  await api('revoke',{id});
  await refresh();toast(T('İzin kaldırıldı','Permission withdrawn'));
}
const verify=(id,name)=>link(T('Doğrula','Check'),async()=>{await api('verifyGrant',id?{id}:{});toast(T(name+' izni çalışıyor','The permission for '+name+' works'))},{key:'verify-'+(id||'dm')});
async function catalog(){
  if(!S.channels){const {sources,kept}=await patient('channels');Object.assign(S,{channels:sources,kept})}
  draw();
  return S.channels;
}
// Channels whose permission ended or was given under earlier terms. The ones this person cannot see stay with their members.
async function renew(...wanted){
  const known=await catalog(),hits=wanted.map(w=>known.find(x=>x.entry.id===w.source)).filter(Boolean),names=list(wanted.map(w=>w.label));
  if(!hits.length)throw Error(T(names+' kanalına erişimin yok. Bir üyesinin izin vermesi gerekiyor.','You have no access to '+names+'. One of its members has to allow it.'));
  await allowChannels(hits);
}
// Progress of a channel this person allowed: only its state and how far it is.
const progressOf=m=>phase({next:0,...m});
const stateOf=m=>{
  const p=progressOf(m);
  return p.key==='wait'?m.code==='reader'?T('Bir üyenin iznini yenilemesi bekleniyor','Waiting for a member to renew the permission'):T('Diğer yazarların izni bekleniyor','Waiting for the permission of other authors'):['stop','held'].includes(p.key)?T('Yöneticinin kararı bekleniyor','Waiting for an administrator’s decision')
    :p.key==='ready'?T('Yönetici başlatacak','An administrator will start it'):p.key==='move'?T('Taşınıyor, ','Moving, ')+percent(share(m)):p.text;
};
const until=t=>T('Bitiş '+when(t)+', '+span(t-now())+' kaldı','Ends '+when(t)+', '+span(t-now())+' left');
const endings=()=>({expired:T('Süre doldu','Expired'),withdrawn:T('İzin kaldırıldı','Withdrawn'),replaced:T('Yeni izinle değiştirildi','Replaced by a newer permission')});
function permitsView(){
  const b=S.board,me=S.me,active=b.grants.filter(g=>g.active),ended=b.grants.filter(g=>!g.active&&!active.some(a=>a.source===g.source));
  const row=(key,look,name,note,...acts)=>h('li',{key,...(typeof look==='boolean'?{'data-ok':String(look)}:{'data-s':look})},typeof look==='boolean'?ticked(look):mark(look),h('div',h('strong',name),h('span',note)),h('div.acts',acts));
  const allowed=new Set(active.filter(g=>!g.old).map(g=>g.source)),open=(S.channels||[]).filter(x=>!allowed.has(x.entry.id));
  const seen=open.filter(x=>matches(x.entry.label,S.find.catalog)&&(S.find.kind==='private'?x.entry.private:S.find.kind==='public'?!x.entry.private:true)),chosen=open.filter(x=>S.pick.has(x.entry.id));
  const usual=seen.filter(x=>!x.entry.archived),every=usual.length>0&&usual.every(x=>S.pick.has(x.entry.id));   // archived ones are only ticked one by one
  const drop=T('Kaldır','Withdraw'),talks=T('Sohbet aktarımı','moving your conversations');
  return [stage(T('İzinlerin','Your permissions'),T('Her izin 7 gün sürer. Çıkış yapmak izni kapatmaz, buradan istediğin an kaldırabilirsin.','Each permission lasts 7 days. Signing out does not end it. You can withdraw it here at any time.')),
    needsBlock(),spokenBlock(),
    h('section',h('h2',T('Geçerli izinler','Active permissions')),h('ul.rows',
      row('dm',!!me.dmPermission,T('DM izni','DM permission'),me.dmUnknown?T('Şu anda kontrol edilemiyor. Sayfayı yenile.','It cannot be checked right now. Reload the page.'):me.dmPermission?until(me.dmExpires):T('Kapalı. Sohbet arkadaşların senin yazdıklarını taşıyamaz.','Off. The people you talk to cannot move what you wrote.'),
        me.dmPermission?[verify('',T('DM','direct messages')),link(drop,dropDM,{key:'drop-dm'})]:btn(giveDM(),allowDM,{disabled:!me.vault})),
      b.dm&&row('job',true,T('Sohbet aktarımı','Moving your conversations'),until(b.dm.expiry),verify(b.dm.id,talks),
        link(drop,()=>dropPermit(b.dm.id,talks,T('Süren sohbet aktarımların durur.','Transfers of your conversations that are still running will stop.')),{key:'drop-job'})),
      active.map(g=>row(g.id,g.old?'wait':g.move?progressOf(g.move).key:'ready',g.label,(g.old?T('Eski koşullarla verildi. Yeni mesajları kapsaması için yenile. ','Given under earlier terms. Renew it to cover new messages. '):'')+(g.move?stateOf(g.move)+'. ':'')+until(g.expiry),
        g.old?btn(T('Yenile','Renew'),()=>renew(g),{key:'renew-'+g.id}):verify(g.id,g.label),
        link(drop,()=>dropPermit(g.id,g.label,T('Kanal artık senin erişiminle okunamaz ve yeni mesajların taşınamaz.','The channel can no longer be read with your access, and your new messages cannot be moved.')),{key:'drop-'+g.id}))),
      ended.map(g=>row(g.id,'out',g.label,endings()[g.flag]||T('İzin kapandı','The permission has ended'),btn(T('Yeniden izin ver','Allow again'),()=>renew(g),{key:'again-'+g.id}))))),
    h('section',{id:'katalog'},h('h2',T('Kanal izni ver','Allow channels')),
      h('p.hint',T('Bir kanalın taşınabilmesi için en az bir üyesinin izin vermesi yeterli. Aktarımı yöneticiler başlatır.','A channel can move once one of its members allows it. Administrators start the transfer.')),
      !S.channels?h('p.quiet',T('Kanallar yükleniyor…','Loading channels…')):[
        h('div.tools',search('catalog',T('Kanal ara','Search channels')),segments(T('Kanal türü','Channel type'),S.find.kind||'',[['',T('Tümü','All'),open.length],['public',T('Herkese açık','Public')],['private',T('Özel','Private')]],v=>{S.find.kind=v}),
          link(every?T('Seçimi kaldır','Clear selection'):T('Görünenleri seç','Select all shown'),()=>{for(const x of usual)S.pick[every?'delete':'add'](x.entry.id)},{key:'all-channels',disabled:!usual.length})),
        h('ul.rows.picks',seen.slice(0,400).map(x=>h('li',{key:x.entry.id},tick(x.entry.label,S.pick.has(x.entry.id),v=>{S.pick[v?'add':'delete'](x.entry.id);draw()},
          {note:[x.entry.private?T('Özel kanal','Private channel'):'',x.entry.archived?T('Slack’te arşivlenmiş','archived in Slack'):'',x.entry.shared?T('başka bir şirketle paylaşılıyor','shared with another company'):''].filter(Boolean).join(', ')})))),
        !seen.length&&h('p.quiet',S.channels.length?open.length?noChannel():T('Erişebildiğin bütün kanallara izin verdin.','You have allowed every channel you can access.'):T('Erişebildiğin bir kanal bulunamadı.','There is no channel you can access.')),
        S.kept>0&&h('p.hint',T('Slack’te arşivlenmiş '+num(S.kept)+' kanal bu listede yok, varsayılan olarak taşınmazlar. Taşınması gereken varsa geçiş yöneticisine söyle.',some(S.kept,'channel')+' archived in Slack '+(S.kept===1?'is':'are')+' not on this list and '+(S.kept===1?'does':'do')+' not move by default. If one has to move, tell a migration administrator.'))],
      chosen.length>0&&h('div.sticky',h('span',T(num(chosen.length)+' kanal seçildi',some(chosen.length,'channel')+' selected')),btn(allowText(chosen.length),()=>allowChannels(chosen),{kind:'main',key:'allow-chosen'}))),
    h('section',h('h2',T('Özel kanallarının adları','Names of your private channels')),
      h('p.hint',b.index?!b.index.count?T('Özel kanalın olmadığı için paylaşılan bir ad yok.','You have no private channels, so there are no names to share.')
        :T(num(b.index.count)+' özel kanalının adı '+when(b.index.until)+' tarihine kadar geçiş sorumlusuna görünüyor.','The migration owner can see the names of your private channels ('+num(b.index.count)+') until '+when(b.index.until)+'.')
        :T('Paylaşırsan geçiş sorumlusu, henüz kimsenin izin vermediği özel kanalları görür ve hiçbiri unutulmaz. Yalnızca ad, arşiv durumu ve iş e-postan paylaşılır.','If you share them, the migration owner can see private channels nobody has allowed yet, so none is forgotten. Only the name, the archive state and your work email are shared.')),
      b.index?btn(T('Paylaşımı kaldır','Stop sharing'),async()=>{await api('dropIndex',{approved:true});await refresh();toast(T('Paylaşım kaldırıldı','Sharing stopped'))})
        :btn(T('Kanal adlarını paylaş','Share channel names'),async()=>{const {count}=await patient('shareIndex',{approved:true});await refresh();toast(T(num(count)+' kanal adı paylaşıldı',some(count,'channel name')+' shared'))})),
    h('section',h('h2',T('Oturum','Session')),h('p.hint',T(me.email+' olarak bağlısın. Oturum '+when(me.sessionExpires)+' tarihinde kapanır.','You are signed in as '+me.email+'. The session ends on '+when(me.sessionExpires)+'.')),btn(T('Çıkış yap','Sign out'),leave,{key:'leave-2'}))];
}
// The migration owner may allow channels on behalf of connected members. Whoever does not want that says so here, before or
// after it happens, for one channel or for all of them. It is their last word until they allow the channel themselves.
const refuse=()=>T('Reddet','Refuse'),refuseAll=()=>T('Hepsini reddet','Refuse all');
// Whoever refused a channel, or withdrew their permission for it, is not asked again. They can still allow it.
const saidNo=n=>S.board.apart||S.board.grants.find(g=>g.source===n.entry.id)?.flag==='withdrawn';   // the latest comes first
const askedFor=()=>S.board.needs.filter(n=>!saidNo(n));
async function sayNo(x){
  const [title,ok,text]=x?[T(x.label+' için izni reddet','Refuse the permission for '+x.label),refuse(),T('Bu kanal senin Slack erişiminle okunmaz, yazdıkların senin hesabından gönderilmez. Geçiş sorumlusu da senin adına izin veremez. Fikrini değiştirirsen kendin izin verebilirsin.','This channel is not read with your Slack access, and what you wrote in it is not sent from your account. The migration owner cannot allow it on your behalf either. If you change your mind, you can allow it yourself.')]
    :[refuseAll(),refuseAll(),T('Geçiş sorumlusu senin adına hiçbir kanala izin veremez, sonradan eklenenlere de. Kanallar senin kendi iznini bekler.','The migration owner cannot allow any channel on your behalf, including ones that are added later. Channels wait for your own permission.')];
  if(!await ask({title,ok,body:()=>[h('p',text),h('p',T('Yöneticiler beklemeden taşımaya karar verirse mesajların, başında adın ve tarihiyle başka bir üyenin hesabından gider. ','If administrators decide not to wait, your messages are sent from another member’s account with your name and date. ')+stays())]}))return;
  await api('decline',x?{source:x.source}:{all:true});
  await refresh();toast(x?T('İzin reddedildi','Permission refused'):T('Hepsi reddedildi','All refused'));
}
function spokenBlock(){
  const {spoken,apart}=S.board;
  if(!spoken.length&&!apart&&!answers())return null;
  return h('section',{key:'spoken',id:'adina'},h('h2',T('Senin adına izin verilen kanallar','Channels allowed on your behalf')),
    h('p.hint',apart?T('Bunu kapattın. Kanallar senin kendi iznini bekliyor.','You turned this off. Channels wait for your own permission.')
      :!spoken.length?T('Geçiş sorumlusu, bağlı üyeler adına kanallara izin veriyor. Şu anda senin adına izin verdiği kanal yok.','The migration owner allows channels on behalf of connected members. There is none for you at the moment.')
      :T('Tek tek beklenmesin diye geçiş sorumlusu bu kanallara senin adına izin verdi. Yazdıkların senin ClickUp hesabından gider. İstemediğini reddedebilirsin.','So that nobody has to wait for single permissions, the migration owner allowed these channels on your behalf. What you wrote is sent from your ClickUp account. You can refuse any of them.')
        +(spoken.some(x=>x.reads)?T(' Slack erişiminle okunan kanallarda, giriş yapamayan üyelerin mesajları da adları ve tarihleriyle senin hesabından gidebilir.',' In channels read with your Slack access, messages of members who cannot sign in may also be sent from your account, with their name and date.'):'')),
    spoken.length>0&&h('ul.rows',spoken.map(x=>h('li',{key:x.source,'data-s':progressOf(x.move).key},mark(progressOf(x.move).key),h('div',h('strong',x.label),h('span',(x.reads?T('Slack erişiminle okunuyor. ','Read with your Slack access. '):'')+stateOf(x.move))),
      h('div.acts',link(refuse(),()=>sayNo(x),{key:'decline-'+x.source}))))),
    apart?btn(T('Yeniden aç','Turn it on again'),async()=>{await api('decline',{all:false});await refresh();toast(T('Yeniden açıldı','Turned on again'))},{key:'decline-off'})
      :link(refuseAll(),()=>sayNo(),{key:'decline-all'}));
}
const noChannel=()=>T('Bu aramaya uyan kanal yok.','No channel matches this search.');
function needsBlock(){
  const {needs,spoken}=S.board,open=askedFor();
  if(!needs.length)return null;
  return h('section.asked',{key:'needs'},h('h2',T('Senden izin bekleyen kanallar','Channels waiting for your permission')),
    h('ul.rows',needs.map(n=>h('li',{key:n.entry.id,'data-s':saidNo(n)?'out':'wait'},mark(saidNo(n)?'out':'wait'),h('div',h('strong',n.entry.label),h('span',saidNo(n)?T('Buna izin vermiyorsun. Fikrini değiştirirsen izin verebilirsin.','You do not allow this one. You can still change your mind.'):n.n?T(num(n.n)+' mesajın bu izni bekliyor',num(n.n)+' of your messages '+(n.n===1?'needs':'need')+' this permission'):T('Kanalın okunması için senin veya başka bir üyesinin izni gerekiyor','The channel can be read once you or another member allow it'))),
      h('div.acts',!saidNo(n)&&link(refuse(),()=>sayNo({source:n.entry.id,label:n.entry.label}),{key:'no-'+n.entry.id}),btn(T('İzin ver','Allow'),()=>allowChannels([n]),{key:'need-'+n.entry.id}))))),
    open.length>1&&h('div.bulk',btn(T(num(open.length)+' kanalın hepsine izin ver','Allow all '+num(open.length)+' channels'),()=>allowChannels(open),{kind:'main',key:'need-all'}),!spoken.length&&!answers()&&link(refuseAll(),()=>sayNo(),{key:'no-all'})));
}

// ── Conversations ──────────────────────────────────────────────────────────
// The label of a signed choice goes back unchanged, so notes to oneself only get their name on the page.
const ownNotes=()=>T('Kendime mesajlar','Notes to yourself'),nameOf=entry=>entry.self?ownNotes():entry.label;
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
const standing=x=>({self:T('Kendi notların, yalnızca sana görünür','Your own notes, visible only to you'),ready:x.entry.group?T('Herkes izin verdi','Everyone gave permission'):T('Karşı taraf izin verdi','The other person gave permission'),
  wait:T('İzni bekleniyor: ','Waiting for the permission of ')+list(x.who||[]),vault:T('Karşı taraf artık şirkette değil. Yalnızca senin göreceğin bir arşiv kanalına taşınır.','The other person is no longer in the company. It is moved to an archive channel that only you can see.'),
  noclick:T(list(x.who||[])+' için ClickUp hesabı açılmalı','A ClickUp account is needed for '+list(x.who||[]))})[x.status];
const moveText=n=>T(num(n)+' sohbeti taşı','Move '+some(n,'conversation')),startText=()=>T('Aktarımı başlat','Start transfer'),againText=()=>T('Yeniden izin ver','Give permission again');
async function moveDMs(sources){
  const n=sources.length,waiting=sources.filter(x=>x.status==='wait').length,name=nameOf(sources[0].entry);
  const form=await ask({title:n===1?T(name+' sohbetini taşı','Move the conversation “'+name+'”'):moveText(n),ok:startText(),form:{archive:false},body:f=>[
    h('ul.terms',
      h('li',T('Sohbetler arka planda taşınır, sayfayı kapatabilirsin.','Conversations are moved in the background. You can close this page.')),
      h('li',T('Slack ve ClickUp erişimin en çok 7 gün şifreli saklanır. İzinler sekmesinden istediğin an durdurabilirsin.','Your Slack and ClickUp access is stored encrypted for up to 7 days. You can stop at any time under Permissions.')),
      alsoOpens(),
      h('li',T('Karşı tarafın mesajları, DM izni verdiyse kendi hesabından gider.','Messages of the other person are sent from their own account if they gave DM permission.')),
      h('li',T('ClickUp bildirim gönderebilir. Aktarım sürerken sohbet bildirimlerini sessize al.','ClickUp may send notifications. Mute chat notifications while the transfer runs.'))),
    waiting>0&&tick(T('İzin vermeyenlerin mesajlarını benim hesabımdan gönder','Send the messages of people without permission from my account'),f.archive,v=>{f.archive=v;draw()},
      {note:T(num(waiting)+' sohbette karşı tarafın izni yok. İşaretlersen mesajları, başında adı ve tarihiyle senin hesabından gider. İşaretlemezsen sohbet izin gelene kadar bekler.',
        'The other person’s permission is missing in '+some(waiting,'conversation')+'. If you tick this, their messages are sent from your account with their name and date. If you do not, the conversation waits until the permission arrives.')})]});
  if(!form)return;
  for(let i=0;i<n;i+=40)await patient('moveDMs',{approved:true,consentVersion,archive:form.archive,sources:sources.slice(i,i+40).map(({entry,proof})=>({entry,proof}))});
  S.pick.clear();
  await refresh();toast(n===1?T('Aktarım başladı','Transfer started'):T(num(n)+' sohbetin aktarımı başladı','Transfer of '+some(n,'conversation')+' started'));
}
const op=(m,name,done,extra={})=>async()=>{await api('move',{id:m.id,op:name,confirmed:true,...extra});await refresh();toast(done)};
const said={pause:()=>[T('Duraklat','Pause'),T('Duraklatıldı','Paused')],go:()=>[T('Devam ettir','Continue'),T('Aktarım sürüyor','The transfer is running')],review:()=>T('İncele','Review'),fresh:()=>T('Yeni mesajları al','Get new messages'),looking:()=>T('Yeni mesajlar aranıyor','Looking for new messages')};
// What was started can be cancelled until it is complete. A channel that was not started yet is left out instead.
const endable=m=>(m.goal==='send'||m.stats.ok>0)&&m.code!=='lost'&&!['done','look','out'].includes(m.phase.key);
const cancelLink=m=>endable(m)&&link(T('İptal et','Cancel'),()=>cancelMoves([m]),{key:'cancel-'+m.id}),cancelAll=n=>T(num(n)+' aktarımı iptal et','Cancel '+some(n,'transfer'));
async function cancelMoves(moves){
  const n=moves.length,m=moves[0],name=m.label,talk=m.kind!=='channel',late=moves.filter(x=>x.finished&&x.stats.ok),every=late.length===n;
  if(!await ask({title:n>1?T(num(n)+' aktarım iptal edilsin mi?','Cancel '+some(n,'transfer')+'?'):talk?T(name+' sohbetinin aktarımı iptal edilsin mi?','Cancel the transfer of the conversation “'+name+'”?'):T(name+' aktarımı iptal edilsin mi?','Cancel the transfer of '+name+'?'),
    ok:n>1?T('Hepsini iptal et','Cancel all'):T('Aktarımı iptal et','Cancel transfer'),back:T('Geri dön','Go back'),body:()=>[
    n>1&&h('p.names',list(moves.map(x=>x.label),14,talk?'; ':', ')),   // a group is a list of names itself
    h('ul.terms',
      h('li',T('Taşınmış mesajlar ClickUp’ta kalır, sıradakiler taşınmaz. Slack’ten hiçbir şey silinmez.','Messages that have already been moved stay in ClickUp, the others do not move. Nothing is deleted from Slack.')),
      late.length>0&&h('li',n===1?T('Daha önce bitmişti, bitenler arasında kalır. Yalnızca yeni mesajların aktarımı durur.','It was finished before and stays with the finished ones. Only the transfer of new messages stops.')
        :T('Daha önce bitmiş olan '+num(late.length)+' tanesi bitenler arasında kalır, yalnızca yeni mesajların aktarımı durur.','Those that were finished before ('+num(late.length)+') stay with the finished ones. Only the transfer of new messages stops.')),
      !every&&h('li',(talk?T('“Taşınmayı bekleyenler” listesine döner, oradan yeniden seçebilirsin.','What you cancel returns to the list “Not moved yet”, where you can choose it again.')
        :T('“Kapsam dışı” listesine geçer, oradan yeniden kapsama alıp başlatabilirsin.','What you cancel goes to the list “Left out”, where you can include it again and then start it.'))
        +T(' Aktarım kaldığı yerden sürer, hiçbir mesaj iki kez gönderilmez.',' The transfer continues where it stopped, and nothing is sent twice.')),
      talk&&h('li',T('Sohbet aktarımı iznin açık kalır. İstersen onu “İzinler” sekmesinden kaldırabilirsin.','Your permission for moving conversations stays active. You can withdraw it under “Permissions”.')))]}))return;
  await each(moves,x=>api('move',{id:x.id,op:'out',confirmed:true}),x=>x.label,done=>T(num(done)+' aktarım iptal edildi',some(done,'transfer')+' cancelled'),T('Aktarım iptal edildi','Transfer cancelled'));
  await refresh();
}
function dmActs(m,source){
  const k=m.phase.key,again=m.code==='reader',[pauseText,paused]=said.pause(),[goText,running]=said.go();
  return [
    again&&source&&btn(againText(),()=>moveDMs([source]),{key:'again-'+m.id}),
    k==='wait'&&m.code==='perm'&&!m.opts.archive&&link(T('Beklemeden taşı','Move without waiting'),async()=>{
      if(!await ask({title:T('İzin beklemeden taşı','Move without waiting for permission'),ok:T('Beklemeden taşı','Move without waiting'),body:()=>[h('p',T('Karşı tarafın mesajları, başında adı ve tarihiyle senin hesabından gönderilir. Sohbeti yine yalnızca katılımcıları görür.','Messages of the other person are sent from your account, with their name and date. Still only the people in the conversation can see it.'))]}))return;
      await op(m,'options',T('Mesajlar senin hesabından gönderilecek','Messages will be sent from your account'),{archive:true})()},{key:'solo-'+m.id}),
    ['look','stop'].includes(k)&&(m.stats.fix>0||m.code==='breaker')&&btn(said.review(),()=>showIssues(m),{key:'issues-'+m.id}),
    ['move','scan','wait'].includes(k)&&!again&&link(pauseText,op(m,'pause',paused),{key:'pause-'+m.id}),
    ['paused','stop','ready'].includes(k)&&btn(k==='ready'?T('Başlat','Start'):goText,op(m,'start',running),{key:'go-'+m.id}),
    ['done','look'].includes(k)&&link(said.fresh(),op(m,'sync',said.looking()),{key:'sync-'+m.id}),
    cancelLink(m),
    // The archive of a conversation is a channel. It can be deleted in ClickUp and filled again.
    m.vault&&['done','look','paused'].includes(k)&&m.stats.ok>0&&link(overText(),()=>startOver([m]),{key:'over-'+m.id})];
}
function dmsView(){
  const d=S.dms||{rows:[],loading:true},q=S.find.dm,kind=S.find.dmKind||'',by=new Map(d.rows.map(x=>[x.entry.id,x]));
  const moves=S.board.dms.map(m=>({...m,phase:phase(m)})).sort((a,b)=>Number(['done'].includes(a.phase.key))-Number(['done'].includes(b.phase.key))||a.label.localeCompare(b.label,'tr'));
  const started=new Set(moves.map(m=>m.source)),dropped=new Map(S.board.cancelled.map(x=>[x.source,x.ok])),blocked=x=>x.status==='noclick'||x.entry.group&&!d.access?.history;
  const rest=d.rows.filter(x=>!started.has(x.entry.id)),type=x=>x.entry.group?'group':'dm';
  const seen=rest.filter(x=>matches(nameOf(x.entry),q)&&(!kind||type(x)===kind)),free=seen.filter(x=>!blocked(x)&&!dropped.has(x.entry.id)),chosen=rest.filter(x=>S.pick.has(x.entry.id)&&!blocked(x));
  const open=moves.filter(endable),ended=moves.filter(m=>m.code==='reader'),revive=ended.map(m=>by.get(m.source)).filter(Boolean);
  return [stage(T('Sohbetlerin','Your conversations'),T('Birebir ve grup sohbetlerin, kendine yazdığın notlarla birlikte taşınır. Sohbetin dışındaki kimse, yöneticiler dahil, göremez.','Direct and group conversations are moved, along with the notes you wrote to yourself. Nobody outside a conversation can see it, not even administrators.')),
    ended.length>0&&notice('warn',h('p',h('b',T(num(ended.length)+' sohbetin aktarımı durdu.','The transfer of '+some(ended.length,'conversation')+' has stopped.')),T(' 7 günlük aktarım iznin bitti veya kaldırıldı. Yeniden izin verirsen kaldığı yerden sürer.',' Your 7-day permission expired or was withdrawn. Give it again and the transfer continues where it stopped.')),
      btn(againText(),()=>moveDMs(revive),{key:'revive',disabled:!revive.length})),
    moves.length>0&&h('section',{key:'moves'},h('h2',T('Taşınanlar','Your transfers')),
      h('ul.rows.moves',moves.map((m,i)=>h('li',{key:m.id,'data-s':m.phase.key,css:{'--i':String(i)}},mark(m.phase.key),h('div',h('strong',m.label),h('span',stateText(m))),
        progress(m),h('div.acts',dmActs(m,by.get(m.source)))))),
      open.length>1&&h('div.bulk',btn(cancelAll(open.length),()=>cancelMoves(open),{key:'cancel-all'}))),
    h('section',{key:'rest'},h('h2',moves.length?T('Taşınmayı bekleyenler','Not moved yet'):T('Hangilerini taşıyalım?','Which ones should we move?')),
      h('div.tools',search('dm',T('Kişi ara','Search people')),segments(T('Sohbet türü','Conversation type'),kind,[['',T('Tümü','All'),rest.length],['dm',T('Birebir','Direct')],['group',T('Grup','Group')]],v=>{S.find.dmKind=v}),
        link(free.length&&free.every(x=>S.pick.has(x.entry.id))?T('Seçimi kaldır','Clear selection'):T('Görünenleri seç','Select all shown'),()=>{const all=free.every(x=>S.pick.has(x.entry.id));for(const x of free)S.pick[all?'delete':'add'](x.entry.id)},{key:'all-dms',disabled:!free.length}),
        link(T('Listeyi yenile','Reload list'),loadDMs,{key:'reload-dms',disabled:d.loading})),
      d.access?.note&&rest.some(x=>x.entry.group)&&notice('warn',d.access.note),d.warning&&notice('warn',d.warning),d.error&&notice('bad',d.error),
      h('ul.rows.picks',seen.slice(0,400).map((x,i)=>h('li',{key:x.entry.id,css:{'--i':String(i)}},face(nameOf(x.entry),!blocked(x)&&x.status!=='wait'),
        tick(nameOf(x.entry),S.pick.has(x.entry.id)&&!blocked(x),v=>{S.pick[v?'add':'delete'](x.entry.id);draw()},{note:[dropped.has(x.entry.id)&&cancelled(dropped.get(x.entry.id)),standing(x)].filter(Boolean).join('. '),disabled:blocked(x)}),
        !blocked(x)&&h('div.acts',link(T('Mesaj seç','Choose messages'),()=>openPicker(x),{key:'pick-'+x.entry.id}))))),
      d.loading?h('p.quiet',d.rows.length?T('Grup sohbetleri yükleniyor, '+num(d.left)+' sayfa kaldı…','Loading group conversations, '+some(d.left,'page')+' left…'):T('Sohbetler yükleniyor…','Loading conversations…'))
        :!seen.length&&!d.error&&h('p.quiet',rest.length?T('Bu aramaya uyan sohbet yok.','No conversation matches this search.'):d.rows.length?T('Bütün sohbetlerin taşınıyor veya taşındı.','All your conversations are moving or have moved.'):T('Taşınacak sohbet bulunamadı.','There are no conversations to move.')),
      chosen.length>0&&h('div.sticky',h('span',T(num(chosen.length)+' sohbet seçildi',some(chosen.length,'conversation')+' selected')),btn(moveText(chosen.length),()=>moveDMs(chosen),{kind:'main',key:'move-chosen'})))];
}

// ── Choosing single messages ───────────────────────────────────────────────
function openPicker(source){
  const P={source,range:'20',rows:[],chosen:new Set(),working:'',stop:false,to:'',ready:false};
  S.box={title:nameOf(source.entry),wide:true,body:()=>pickerBody(P),foot:()=>pickerFoot(P),closed(){P.stop=true}};
  draw();
}
async function readMessages(P){
  Object.assign(P,{rows:[],chosen:new Set(),stop:false,ready:false,working:T('Mesajlar okunuyor…','Reading messages…')});draw();
  const seen=new Set(),want=P.range==='all'?Infinity:Number(P.range),stopped=()=>P.stop;
  const add=rows=>{for(const r of rows)if(!seen.has(r.ts)){seen.add(r.ts);P.rows.push(r)}P.rows.sort((a,b)=>b.ts.localeCompare(a.ts));P.working=T(num(P.rows.length)+' mesaj okundu…',some(P.rows.length,'message')+' read…');draw()};
  try{
    let before,mains=0;
    do{
      const j=await patient('preview',{source:P.source,remaining:want===Infinity?'all':want-mains,...(before?{before}:{})},stopped);
      P.to=j.vault?T('Yalnızca senin göreceğin arşiv kanalı','An archive channel that only you can see'):j.recipients.join(', ');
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
    n++;P.working=T(num(n)+' / '+num(todo.length)+' gönderiliyor…','Sending '+num(n)+' of '+num(todo.length)+'…');draw();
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
  return [h('div.tools',segments(T('Mesaj aralığı','Range of messages'),P.range,[['20',T('Son 20','Last 20')],['100',T('Son 100','Last 100')],['all',T('Tümü','All')]],v=>{P.range=v}),
      btn(P.ready?T('Yeniden oku','Read again'):T('Mesajları göster','Show messages'),()=>readMessages(P),{key:'read',disabled:!!P.working}),
      free.length>0&&link(free.every(r=>P.chosen.has(r.ts))?T('Seçimi kaldır','Clear selection'):T('Uygun olanları seç','Select all that can be moved'),()=>{const all=free.every(r=>P.chosen.has(r.ts));for(const r of free)P.chosen[all?'delete':'add'](r.ts)},{key:'all-messages'})),
    P.to&&h('p.hint',T('Gideceği yer: ','They go to: '),h('b',P.to)),
    !P.rows.length&&h('p.quiet',P.working||(P.ready?T('Bu aralıkta mesaj yok.','There are no messages in this range.'):T('Yalnızca seçtiğin mesajlar gönderilir. Başlamak için bir aralık seç.','Only the messages you select are sent. Choose a range to begin.'))),
    h('ul.messages',P.rows.map(r=>h('li',{key:r.ts,'data-off':r.skip||r.done?true:null},
      h('label',h('input',{type:'checkbox',checked:P.chosen.has(r.ts),disabled:!!r.skip||r.done||!!P.working,onchange:e=>{P.chosen[e.target.checked?'add':'delete'](r.ts);draw()}}),
        h('span.by',h('b',r.author),' ',moment(Number(r.ts)),r.parent&&T(' (yanıt)',' (reply)'))),
      r.text&&h('p',r.text),r.files.map((f,i)=>h('span.file',{key:i+f.name},f.name)),
      r.lost.length>0&&h('p.lost',T('Taşınamayacak: ','Cannot move: ')+r.lost.join(', ')),
      (r.result||r.skip)&&h('p.state',{'data-bad':r.failed||r.open||null},r.result||r.skip),
      r.open&&h('div.acts',link(T('ClickUp’ta var','It is in ClickUp'),async()=>{await api('settle',{source:P.source,ts:r.ts,how:'seen'});Object.assign(r,{open:false,done:true,result:T('ClickUp’ta görüldü','Seen in ClickUp')})},{key:'seen-'+r.ts}),
        link(T('Yok, yeniden gönderilsin','It is not there, send it again'),async()=>{await api('settle',{source:P.source,ts:r.ts,how:'resend'});await readMessages(P)},{key:'resend-'+r.ts})))))];
}
function pickerFoot(P){
  return [h('span.quiet',P.working||(P.chosen.size?T(num(P.chosen.size)+' mesaj seçildi',some(P.chosen.size,'message')+' selected'):'')),
    P.working?h('button.btn',{type:'button',onclick:()=>{P.stop=true;draw()}},T('Durdur','Stop'))
      :btn(P.chosen.size?T(num(P.chosen.size)+' mesajı gönder','Send '+some(P.chosen.size,'message')):T('Mesaj seç','Select messages'),()=>sendMessages(P),{kind:'main',key:'send-chosen',disabled:!P.chosen.size})];
}
