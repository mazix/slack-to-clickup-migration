// ── Channel transfers (administrators) ─────────────────────────────────────
const whyText=()=>({'skip:system':T('Slack sistem kaydı','Slack system notices'),'skip:bot':T('uygulama mesajı','app messages'),'skip:empty':T('boş kayıt','empty records'),'skip:gone':T('Slack’te silinmiş dosya','files deleted in Slack'),
  'skip:deleted':T('Slack’te silinmiş mesaj','messages deleted in Slack'),'skip:other':T('desteklenmeyen kayıt','unsupported records'),'skip:left-out':T('taşınmaması seçilen','left in Slack on purpose'),
  'fix:file':T('dosyası eksik','missing file'),'fix:rejected':T('ClickUp’ın reddettiği','refused by ClickUp'),'fix:denied':T('yazma yetkisi olmayan','no right to post'),'fix:net':T('bağlantı nedeniyle gitmeyen','connection problem'),
  'fix:unsure':T('sonucu belirsiz','unclear result'),'ok:refs':T('eki kontrol edilebilir','files worth a look'),'ok:differs':T('görünümü kontrol edilebilir','text may look different')});
// What went into a channel that was deleted is not in ClickUp any more, so all of it counts as still to go.
const present=m=>m.code==='lost'?{...m,stats:{...m.stats,left:m.stats.total-m.stats.skip,ok:0,fix:0,look:0,why:{}}}:m;
const channels=()=>S.board.channels.map(present).map(m=>({...m,phase:phase(m)})).sort((a,b)=>a.label.localeCompare(b.label,'tr'));
const asItems=moves=>moves.map(m=>({id:m.id,m,phase:m.phase}));
// These stay in Slack, so they do not count for how far the migration is: left out by a person, or held back by default.
const staysBehind=m=>['out','held'].includes(m.phase.key);
const waitingAuthors=moves=>{
  const by=new Map();
  for(const m of moves)if(!staysBehind(m))for(const a of m.authors)if(a.state==='wait')by.set(a.name,[...(by.get(a.name)||[]),m.label]);
  return by;
};
// People without a permission in these channels: connected ones, whom the owner can answer for, others, and those who withdrew theirs.
const lacking=(moves,tie)=>new Set(moves.filter(m=>!staysBehind(m)).flatMap(m=>m.authors.filter(a=>a.state==='wait'&&a.tie===tie).map(a=>a.name)));
// Written in the language the page is in. For a colleague who reads the other one, switch the page first.
const reminder=(who,items)=>T('Merhaba','Hi')+(who?' '+who.split(' ')[0]:'')+T(', Slack’ten ClickUp’a geçiyoruz. Yazışmaların taşınması için senden şunlar bekleniyor:\n',', we are moving from Slack to ClickUp. Your messages can move once you have done this:\n')
  +items.map((x,i)=>i+1+'. '+x).join('\n')+T('\n\nAdres: ','\n\nPage: ')+location.origin+T('\nÖnce Slack, sonra ClickUp hesabını bağlaman yeterli. İzinler 7 gün sürer, istediğin an kaldırabilirsin.','\nConnect your Slack account first, then ClickUp. Permissions last 7 days, and you can withdraw them at any time.');
function askAuthors(moves){
  const by=waitingAuthors(moves);
  return copy([...by].map(([who,labels])=>who+': '+labels.join(', ')).join('\n')+'\n\n'+reminder('',[S.board.behalf?connectBoth()+' '+oneStep():T('“Genel bakış” sekmesinde senden istenen kanal izinlerini ver.','Allow the channels you are asked for under “Overview”.')]),T(num(by.size)+' kişilik hatırlatma kopyalandı','Reminder for '+people(by.size)+' copied'));
}
// For channels that any one of their members can open: who they are, as far as the shared lists tell.
function askMembers(rows){
  const by=new Map();
  for(const [name,mails] of rows)for(const who of mails)by.set(who,[...(by.get(who)||[]),name]);
  return copy([...by].map(([who,labels])=>who+': '+labels.join(', ')).join('\n')+'\n\n'+reminder('',[T('“Genel bakış” sekmesinde adının yanındaki kanallara izin ver. Bir kanala tek kişinin izin vermesi yeterli.','Allow the channels next to your name under “Overview”. One person per channel is enough.')]),T(num(by.size)+' kişilik hatırlatma kopyalandı','Reminder for '+people(by.size)+' copied'));
}
const people=n=>num(n)+(n===1?' person':' people');
// What both sides have. Two bars of about the same length say that a channel was probably moved before.
const inSlack=m=>m.stats.total-(m.stats.why?.['skip:system']||0),fullDay=format({day:'numeric',month:'short',year:'numeric'}),stretch=t=>[...new Set([t.first,t.last].map(fullDay))].join(' – ');
function sides(m,dates){
  const s=m.stats,at=s.there,rows=[['slack',T('Slack’te','In Slack'),inSlack(m),{first:s.first,last:m.recent[0]?.at||s.last}],['click',T('ClickUp’ta','In ClickUp'),at?.n??null,at]],top=Math.max(1,...rows.map(r=>r[2]));
  return h('dl.sides',{'data-big':dates||null},rows.map(([side,name,n,t])=>h('div',{key:side,'data-side':side,css:{'--w':String((n||0)/top)}},h('dt',name),h('dd',n===null?T('bilinmiyor','unknown'):num(n)),dates&&n>0&&t.last>0&&h('dd.dates',stretch(t)))));
}
// The last messages in Slack, newest first: when, and by whom. They tell whether anybody still uses a channel, or only an app.
const sender=x=>x.app?T(x.name+' (uygulama)',x.name+' (app)'):x.name,lastOne=x=>fullDay(x.at)+' · '+sender(x);
function latest({recent,stats}){
  const n=recent.length;
  return n>0&&h('div.latest',h('p',h('b',n===1?T('Son mesaj','Last message'):T('Son '+n+' mesaj','Last '+n+' messages')),stats.read>0&&h('span',T(when(stats.read)+' taramasına göre','as of the scan on '+when(stats.read)))),
    h('ol',recent.map((x,i)=>h('li',{key:i,'data-app':x.app||null},h('time',moment(x.at)),face(x.name),h('span',sender(x))))));
}
// Before several channels start at once: the ones that have been quiet for the longest time come first.
function quietest(moves,max=12){
  const rows=[...moves].sort((a,b)=>(a.recent[0]?.at||0)-(b.recent[0]?.at||0)),rest=rows.length-max;
  return h('div.latest',h('p',h('b',T('Son mesajları','Their last messages')),h('span',T('en eskisi üstte','oldest first'))),
    h('ul',rows.slice(0,max).map(m=>h('li',{key:m.id},h('b',m.label),h('span',m.recent.length?lastOne(m.recent[0]):T('Kayıt yok','No records'))))),
    rest>0&&h('p.quiet',T('Son mesajı daha yeni olan '+num(rest)+' kanal daha var.','And '+some(rest,'channel')+' with newer messages.')));
}
const leaveOut=(m,key)=>link(T('Kapsam dışına al','Leave out'),async()=>{closeBox();await op(m,'out',T('Kapsam dışına alındı','Left out'))()},{key});
// Where the messages go, as far as the last count knows.
const goesTo=m=>{const at=m.stats.there;return m.target?'#'+m.target.replace(/^#/,''):!at?T('Aynı adlı kanal, yoksa açılır','Channel of the same name, created if missing'):at.of&&at.same?'#'+at.name.replace(/^#/,''):T('Yeni kanal açılır','A new channel is created')};
const whatGoes=moves=>h('li',T(num(sum(moves,'left'))+' mesaj, yazanların ClickUp hesaplarından yeni mesaj olarak gönderilir. Slack’ten hiçbir şey silinmez.',some(sum(moves,'left'),'message')+' will be sent as new messages from the ClickUp accounts of their authors. Nothing is deleted from Slack.'));
const mayNotify=()=>h('li',T('Kanal üyelerine ClickUp bildirimi gidebilir. Başlamadan haber vermek iyi olur.','Channel members may get ClickUp notifications. It helps to tell them before you start.'));
const startAll=n=>T(num(n)+' hazır kanalı başlat','Start '+some(n,'ready channel'));
async function startMoves(moves){
  const n=moves.length,waiting=waitingAuthors(moves).size,counted=moves.every(m=>!m.stats.ok&&m.stats.there?.n===0);   // once something has moved, the first count says nothing any more
  if(!await ask({title:n===1?T(moves[0].label+' aktarımını başlat','Start the transfer of '+moves[0].label):T(num(n)+' kanalın aktarımını başlat','Start the transfer of '+some(n,'channel')),ok:startText(),other:n===1&&!moves[0].stats.ok&&(()=>leaveOut(moves[0],'start-out')),body:()=>[
    n>1?quietest(moves):[counted&&sides(moves[0],true),latest(moves[0])],
    h('ul.terms',counted&&h('li',n>1?T('ClickUp’ta hiçbirinin mesajı yok.','None of them has messages in ClickUp.'):T('ClickUp’taki yeri: ','Place in ClickUp: ')+goesTo(moves[0])+'.'),whatGoes(moves),
      h('li',T('Aktarım arka planda sürer. Kota dolarsa bekleyip kendiliğinden devam eder.','The transfer runs in the background. When a rate limit is reached, it waits and continues by itself.')),
      waiting>0&&h('li',T(num(waiting)+' kişi henüz izin vermedi. Onların olduğu kanallar izin gelene kadar bekler.',people(waiting)+(waiting===1?' has':' have')+' not given permission yet. Their channels wait until then.')),
      mayNotify(),n>1&&h('li',T('Taşımak istemediğin bir kanal varsa önce onu kapsam dışına al.','If you do not want to move one of them, leave it out first.')))]}))return;
  await each(moves,m=>api('move',{id:m.id,op:'start',confirmed:true}),m=>m.label,done=>T(num(done)+' kanalın aktarımı başladı','Transfer of '+some(done,'channel')+' started'),T('Aktarım başladı','Transfer started'));
  await refresh();
}
// Archived in Slack, or already in ClickUp: such a channel only moves when an administrator has seen both numbers.
function decideMove(m){
  const at=m.stats.there||{n:0},name=at.name?'#'+at.name.replace(/^#/,''):'',missing=m.authors.filter(a=>a.state==='wait').length,again=T('Kanal daha önce taşındıysa aynı mesajlar iki kez görünür.','If the channel was moved before, the same messages will appear twice.');
  S.box={title:T(m.label+' taşınsın mı?','Move '+m.label+'?'),body:()=>[sides(m,true),latest(m),h('ul.terms',
      m.stats.archived&&h('li',T('Kanal Slack’te arşivlenmiş. Arşivdeki kanallar sen istemedikçe taşınmaz.','The channel is archived in Slack. Archived channels do not move unless you want them to.')),
      h('li',at.n===null?T('ClickUp’taki '+name+' kanalının mesajları sayılamadı. Taşımadan önce ClickUp’ta içine bak. ','The messages in the ClickUp channel '+name+' could not be counted. Have a look into it before you move this one. ')+again
        :!at.n?T('ClickUp’taki yeri: ','Place in ClickUp: ')+goesTo(m)+'.'
        :at.same?T('ClickUp’taki '+name+' kanalında zaten mesaj var, Slack’tekiler bunların altına eklenir. ','The ClickUp channel '+name+' has messages already. Those from Slack are added below them. ')+again
        :T('ClickUp’ta adı çok benzeyen '+name+' kanalında mesaj var. Taşırsan ClickUp’ta '+m.label+' adıyla ayrı bir kanal açılır. Mesajlar oraya değil '+name+' kanalına gitsin istiyorsan önce ayrıntılardan hedefi seç. ','ClickUp has messages in '+name+', a channel with nearly the same name. If you move this one, a separate channel '+m.label+' is created. To send the messages to '+name+' instead, choose it as the target in the details first. ')+again),
      missing>0&&h('li',T(num(missing)+' yazarın izni yok. Taşımaya karar verirsen onlardan istenir, kanal izinleri gelene kadar bekler.',some(missing,'author')+(missing===1?' has':' have')+' not given permission. If you decide to move the channel, they are asked, and it waits for them.')),
      whatGoes([m]),mayNotify())],
    foot:()=>[h('span',leaveOut(m,'held-out')),h('button.btn',{type:'button',onclick:()=>closeBox()},T('Vazgeç','Cancel')),
      btn(T('Yine de taşı','Move it anyway'),async()=>{closeBox();await op(m,'start',T('Aktarım başladı','Transfer started'),{anyway:true})()},{kind:'main',key:'held-go'})]};
  draw();
}
async function syncMoves(moves){
  await each(moves,m=>api('move',{id:m.id,op:'sync'}),m=>m.label,done=>T(num(done)+' kanalda yeni mesajlar aranıyor','Looking for new messages in '+some(done,'channel')),said.looking());
  await refresh();
}
// Sends a whole history once more. Where the ClickUp channel is still there, the dialog says so before anything appears twice.
const overText=()=>T('Baştan taşı','Start over'),overAll=n=>T('Silinen '+num(n)+' kanalı baştan taşı','Start over with '+some(n,'deleted channel'));
async function startOver(moves){
  const n=moves.length,m=moves[0],talk=m.kind!=='channel',{state,name}=n===1?await patient('place',{id:m.id}):{state:'gone',name:''};
  const target=!name?m.label:talk?name:'#'+name.replace(/^#/,''),full=state==='full',stays=full||state==='empty',warning={
    full:T('ClickUp’taki '+target+' kanalı duruyor ve içinde mesaj var. Önce onu ClickUp’ta sil, yoksa mesajlar iki kez görünür.','The ClickUp channel '+target+' is still there and has messages in it. Delete it in ClickUp first, or messages will appear twice.'),
    hidden:T('ClickUp’taki kanalı senin hesabından görünmüyor. Silindiğinden emin değilsen önce ClickUp’ta kontrol et, yoksa mesajlar iki kez taşınabilir.','Your account cannot see its ClickUp channel. If you are not sure that it was deleted, check in ClickUp first, or messages may be moved twice.'),
    unknown:T('Önceki aktarımın hangi ClickUp kanalına gittiği kayıtlı değil. O kanal duruyorsa önce sil, yoksa mesajlar iki kez görünür.','It is not on record which ClickUp channel the earlier transfer went to. If that channel is still there, delete it first, or messages will appear twice.')}[state];
  const form=await ask({title:talk?T(m.label+' sohbeti baştan taşınsın mı?','Move the conversation “'+m.label+'” again from the beginning?'):n===1?T(m.label+' baştan taşınsın mı?','Move '+m.label+' again from the beginning?'):T(num(n)+' kanal baştan taşınsın mı?','Move '+some(n,'channel')+' again from the beginning?'),ok:overText(),form:{force:false},ready:f=>!full||f.force,body:f=>[
    n>1&&h('p.names',list(moves.map(x=>x.label),14)),
    warning&&notice('warn',warning),
    full&&tick(T('Yine de her şeyi '+target+' kanalına yeniden gönder','Send everything to '+target+' once more anyway'),f.force,v=>{f.force=v;draw()}),
    h('ul.terms',
      h('li',stays?T('Slack’teki bütün geçmiş yeniden okunur ve '+target+' kanalına gönderilir.','The whole Slack history is read again and sent to '+target+'.')
        :talk?T('Slack’teki bütün geçmiş yeniden okunur ve yalnızca senin göreceğin yeni bir arşiv kanalına gönderilir.','The whole Slack history is read again and sent to a new archive channel that only you can see.')
        :T('Slack’teki bütün geçmiş yeniden okunur ve ClickUp’ta aynı adlı kanala gönderilir. Kanal yoksa açılır.','The whole Slack history is read again and sent to the ClickUp channel of the same name. If there is none, it is created.')),
      h('li',T('Süren izinler geçerli kalır. Süresi dolanlar yeniden istenir.','Permissions that are still valid keep working. Expired ones are asked for again.')),
      !talk&&h('li',T('Kanal üyelerine yeniden ClickUp bildirimi gidebilir.','Channel members may get ClickUp notifications again.')))]});
  if(!form)return;
  await each(moves,x=>patient('move',{id:x.id,op:'again',confirmed:true,force:form.force}),x=>x.label,done=>T(num(done)+' kanal baştan taşınıyor',some(done,'channel')+' started over'),T('Baştan taşınıyor','Started over'));
  await refresh();
}
// The migration owner answers for everyone who is connected. Their messages still go out from their own accounts.
async function answerForAll(){
  const all=channels().filter(m=>!staysBehind(m)),able=[...lacking(all,'on')],off=[...lacking(all,'off')],no=[...lacking(all,'no')],n=all.filter(m=>m.authors.some(a=>a.state==='wait'&&a.tie==='on')).length;
  if(!await ask({title:T('Bağlı üyeler adına izin ver','Allow on behalf of connected members'),ok:T('Onlar adına izin ver','Allow on their behalf'),body:()=>[
    h('p',T('Hesabını bağlamış ve izni süren herkesin kanal iznini sen vermiş olursun. Kanallar onları ayrıca beklemez, yazdıkları yine kendi ClickUp hesaplarından gider.','You give the channel permission for everyone who is connected and has a valid permission. Channels no longer wait for them, and what they wrote still goes out from their own ClickUp accounts.')),
    able.length>0&&h('p',T('Şu anda '+num(n)+' kanalda '+num(able.length)+' kişi: ','Right now '+people(able.length)+' in '+some(n,'channel')+': '),h('b',list(able,14))),
    off.length>0&&h('p',T('Süren izni olmayan şu kişileri kapsamaz: ','Not covered, because they have no valid permission: '),h('b',list(off,14))),
    no.length>0&&h('p',T('Reddettikleri kanallarda şu kişiler yine beklenir: ','Still waited for in the channels they refused: '),h('b',list(no,14))),
    h('ul.terms',
      h('li',T('Kimsenin izin vermediği özel kanalları da listeye ekleyebilirsin. Bağlı bir üyesinin kayıtlı Slack erişimi varsa kanal onunla okunur.','You can also add private channels nobody has allowed. If the Slack access of a connected member is stored, the channel is read with it.')),
      h('li',T('Yeni kanallar ve sonradan bağlananlar için de geçerlidir. Bir kanalı ayrıntılarından hariç tutabilirsin.','It also counts for new channels and for people who connect later. You can leave out single channels in their details.')),
      h('li',T('Herkes, adına izin verilen kanalları “İzinler” sekmesinde görür ve istemediğini reddedebilir.','Everyone sees the channels allowed on their behalf under “Permissions” and can refuse any of them.')),
      h('li',T('Kimsenin izni uzamaz. Her izin, verildiği günden 7 gün sonra biter.','Nobody’s permission gets longer. Each one ends 7 days after it was given.'))),
    notice('warn',T('Önce ekibine haber ver. Bağlanırken neyin taşınacağını kendilerinin seçeceğini okudular. İstemeyen, kendisinden istenen kanalı “İzinler” sekmesinde şimdiden reddedebilir.','Tell your team first. When they connected, they read that they would choose what moves. Whoever does not want this can refuse a channel they are asked for under “Permissions” beforehand.'))]}))return;
  await api('behalf',{on:true,confirmed:true});
  await refresh();toast(T('Bağlı üyeler adına izin verildi','Allowed on behalf of connected members'));
}
async function answerForNone(){
  if(!await ask({title:T('Başkaları adına izin vermeyi kapat','Stop allowing on behalf of others'),ok:T('İzin vermeyi kapat','Stop allowing'),body:()=>[h('p',T('Kanallar yeniden her yazarın kendi iznini bekler. ','Channels wait for each author’s own permission again. ')+stays())]}))return;
  await api('behalf',{on:false,confirmed:true});
  await refresh();toast(T('Başkaları adına izin verme kapatıldı','No longer allowed on behalf of others'));
}
const withoutText=()=>T('İzni olmayan yazarların mesajları, başında adı ve tarihiyle bu kanala izin veren bir üyenin hesabından gönderilir.','Messages of authors without permission are sent from the account of a member who allowed this channel, with the author’s name and date.');
// For several channels at once. Whoever is connected should be answered for first, so that their messages keep their account.
async function moveWithout(moves){
  const n=moves.length,able=lacking(moves,'on').size;
  if(!await ask({title:T(num(n)+' kanalı izin beklemeden taşı','Move '+some(n,'channel')+' without waiting'),ok:T('Beklemeden taşı','Move without waiting'),body:()=>[
    h('p.names',list([...waitingAuthors(moves).keys()],14)),
    h('p',withoutText()+' '+T('Giden mesajlar sonradan kendi hesaplarına geçmez.','What has been sent cannot be handed to their own accounts later.')),
    able>0&&notice('warn',T('Bunların '+num(able)+' tanesi hesabını bağlamış. Önce bağlı üyeler adına izin verirsen mesajları kendi hesaplarından gider.',people(able)+(able===1?' of them is':' of them are')+' connected. If you allow on their behalf first, their messages go out from their own accounts.'))]}))return;
  await each(moves,m=>api('move',{id:m.id,op:'options',confirmed:true,archive:true}),m=>m.label,done=>T(num(done)+' kanal beklemeden taşınıyor',some(done,'channel')+' moving without waiting'));
  await refresh();
}
async function setOption(m,name,on){
  const texts={archive:[T('İzin vermeyenleri beklemeden taşı','Move without waiting for missing permissions'),withoutText()],
    behalf:[T('Bağlı üyeler adına izin ver','Allow on behalf of connected members'),T(m.label+' kanalı, hesabını bağlamış yazarları ayrıca beklemez. Yazdıkları kendi ClickUp hesaplarından gider. Bunu “İzinler” sekmesinde görür ve reddedebilirler.',m.label+' no longer waits for authors who are connected. What they wrote is sent from their own ClickUp accounts. They see this under “Permissions” and can refuse it.')],
    guests:[T('Harici üyelere rağmen taşı','Move despite outside members'),T('Hedef ClickUp kanalında şirket dışından hesaplar var. Taşınan bütün mesajları ve dosyaları görebilirler.','The target channel in ClickUp has accounts from outside the company. They will be able to see every message and file that is moved.')]};
  if(on&&texts[name]&&!await ask({title:texts[name][0],ok:T('Onayla','Approve'),body:()=>[h('p',texts[name][1]),name==='guests'&&notice('warn',m.flag)]}))return;
  await api('move',{id:m.id,op:'options',confirmed:true,[name]:on});
  await refresh();
}
const pickText=()=>T('Hedefi seç','Choose target');
async function pickTarget(m){
  const {targets,private:priv}=await patient('targets',{id:m.id}),same=targets.find(t=>fold(t.label)===fold(m.label.slice(1))),find=T('ClickUp kanalı ara','Search ClickUp channels');
  const form=await ask({title:T(m.label+' nereye taşınsın?','Where should '+m.label+' go?'),ok:pickText(),form:{id:same?.id||'',q:''},ready:f=>!!f.id,body:f=>[
    h('p.hint',priv?T('Yalnızca özel ClickUp kanalları listelenir. Üyelerinin tamamı Slack kanalında da olmalı.','Only private ClickUp channels are listed. All of their members have to be in the Slack channel as well.'):T('Yalnızca herkese açık ClickUp kanalları listelenir.','Only public ClickUp channels are listed.')),
    h('input.search',{type:'search',value:f.q,placeholder:find,'aria-label':find,oninput:e=>{f.q=e.target.value;draw()}}),
    h('ul.rows.picks',targets.filter(t=>matches(t.label,f.q)).slice(0,200).map(t=>h('li',{key:t.id},h('label.tick',h('input',{type:'radio',name:'target',checked:f.id===t.id,onchange:()=>{f.id=t.id;draw()}}),h('span','#'+t.label))))),
    !targets.length&&h('p.quiet',T('Uygun bir ClickUp kanalı yok. ClickUp’ta aynı gizlilikte bir kanal açıp yeniden dene.','There is no suitable ClickUp channel. Create one with the same visibility in ClickUp, then try again.'))]});
  if(!form)return;
  await api('move',{id:m.id,op:'target',confirmed:true,target:form.id,name:targets.find(t=>t.id===form.id).label});
  await refresh();toast(T('Hedef seçildi','Target chosen'));
}
// Undelivered messages and accounts from outside the company are the migration owner's to decide.
const forOwner=m=>m.kind==='channel'&&!S.me.owner&&(m.phase.key==='look'||m.code==='guests');
// A channel that was only being scanned goes on with its scan. Nobody has started its transfer yet.
const goesOn=m=>m.goal==='send'?'start':'sync';
// The one thing to do next for a channel, in its row and in the attention list alike.
function nextStep(m){
  const k=m.phase.key,key=name=>({key:name+'-'+m.id}),go=(text=said.go()[0])=>btn(text,op(m,goesOn(m),m.goal==='send'?said.go()[1]:T('Tarama sürüyor','The scan is running')),key('go'));
  if(forOwner(m))return null;
  if(k==='ready')return btn(T('Başlat','Start'),()=>startMoves([m]),key('go'));
  if(k==='paused')return go();
  if(k==='done')return null;
  if(k==='look')return btn(said.review(),()=>showIssues(m),key('issues'));
  if(k==='held')return btn(T('Karar ver','Decide'),()=>decideMove(m),key('decide'));
  if(k==='out')return link(T('Kapsama al','Include'),op(m,'in',T('Kapsama alındı','Included again')),key('in'));
  if(k==='move'||k==='scan')return m.run?link(said.pause()[0],op(m,'pause',said.pause()[1]),key('pause')):null;
  if(m.code==='perm')return btn(T('Hatırlatmayı kopyala','Copy reminder'),()=>askAuthors([m]),key('ask'));
  if(m.code==='lost')return btn(overText(),()=>startOver([m]),key('over'));
  if(m.code==='target')return btn(pickText(),()=>pickTarget(m),key('target'));
  if(m.code==='guests')return btn(T('Onayla','Approve'),()=>setOption(m,'guests',true),key('guests'));
  if(m.code==='breaker'&&S.me.owner)return btn(T('Nedenleri gör','See the reasons'),()=>showIssues(m),key('issues'));
  if(m.code==='reader'&&m.opts.open&&m.members.length&&!openToMe(m))return btn(T('Hatırlatmayı kopyala','Copy reminder'),()=>askMembers([[m.label,m.members]]),key('ask'));
  if(locked(m))return btn(T('Kanala izin ver','Allow channel'),()=>allowOrAsk(m),key('renew'));
  return go(T('Yeniden dene','Try again'));
}
const askText=()=>T('Üyelerinden iste','Ask its members');
const locked=m=>m.code==='reader'||m.code==='archive';   // waits for any one member, not for a certain author
const openToMe=m=>locked(m)&&(!m.priv||S.board.needs.some(n=>n.entry.id===m.source));   // a private one may belong to others
const groups={'':()=>true,act:m=>['stop','look'].includes(m.phase.key),wait:m=>m.phase.key==='wait',ready:m=>m.phase.key==='ready',move:m=>['move','scan','paused'].includes(m.phase.key),done:m=>['done','look'].includes(m.phase.key),held:m=>m.phase.key==='held',out:m=>m.phase.key==='out'};
const groupOf={scan:'move',ready:'ready',wait:'wait',stop:'act',paused:'move',move:'move',look:'act',done:'done',held:'held',out:'out'};
function progress(m){
  const s=m.stats,read=['scan'].includes(m.phase.key);
  return h('div.progress',bar(m),h('span.count',read&&!s.ok?(s.total?T(num(s.total)+' kayıt okundu',some(s.total,'record')+' read'):T('Okunuyor','Reading')):s.total?num(s.total-s.left)+' / '+num(s.total):T('Kayıt yok','No records')));
}
const inRow=m=>['move','scan','paused'].includes(m.phase.key);   // cancelling stands next to pausing
function channelRow(m,i){
  const open=S.open.has(m.id),toggle=()=>{S.open[open?'delete':'add'](m.id);draw()};
  return h('li.channel',{key:m.id,id:'c-'+m.id,'data-s':m.phase.key,css:{'--i':String(i)}},
    h('div.line',mark(m.phase.key),
      h('button.title',{type:'button','aria-expanded':String(open),onclick:toggle},h('strong',m.label,m.priv&&icon(icons.lock)),h('span',stateText(m)),
        !m.stats.ok&&m.recent.length>0&&h('span.lately',T('Son mesaj ','Last message ')+lastOne(m.recent[0]))),
      m.phase.key==='held'?sides(m):progress(m),h('div.acts',nextStep(m),inRow(m)&&cancelLink(m)),
      h('button.x',{type:'button','aria-label':T(m.label+' ayrıntıları','Details of '+m.label),'aria-expanded':String(open),onclick:toggle},icon(icons.more,open?'up':''))),
    open&&channelMore(m));
}
function channelMore(m){
  const s=m.stats,k=m.phase.key,started=s.ok>0,lost=m.code==='lost',texts=whyText(),messages=n=>T(num(n)+' mesaj',some(n,'message'));
  const at=!started&&!lost&&s.there,both=at?[[T('Slack’te','In Slack'),messages(inSlack(m))],[T('ClickUp’ta','In ClickUp'),at.n===null?T('Sayılamadı','Not counted'):messages(at.n)]]:[];
  const states={ok:T('İzin verdi','Gave permission'),lent:T('Adına izin verildi','Allowed on their behalf'),wait:k==='held'?T('İzni yok, karar verince istenir','No permission yet, asked once you decide'):T('İzni bekleniyor','Permission is missing'),archive:T('Giriş yapamıyor, arşivden gider','Cannot sign in, sent through the archive'),bot:T('Uygulama','App')};
  const why=Object.entries(s.why||{}).map(([id,n])=>T(num(n)+' '+(texts[id]||id),(texts[id]||id)+' ('+num(n)+')')).join(', ');
  return h('div.more',
    facts(...both,[T('Taşınan','Moved'),messages(s.ok)],[k==='out'?T('Slack’te kalan','Left in Slack'):T('Sırada','To go'),messages(s.left)],[T('Atlanan','Skipped'),T(num(s.skip)+' kayıt',some(s.skip,'record'))],[T('Kontrol bekleyen','To check'),messages(s.fix)],
      [T('ClickUp hedefi','Target in ClickUp'),lost?T('Silinmiş','Deleted'):goesTo(m)],s.archived&&[T('Slack’teki durumu','State in Slack'),T('Arşivlenmiş','Archived')],m.started&&[T('Başladı','Started'),when(m.started)],m.finished&&k==='done'&&[T('Bitti','Finished'),when(m.finished)]),
    latest(m),
    m.members.length>0&&h('p.hint',T('Bildiğimiz üyeleri: ','Members we know of: ')+list(m.members,12)+'.'),
    why&&h('p.hint',T('Ayrıntı: ','Details: ')+why+'.'),
    forOwner(m)&&h('p.hint',T('Buna geçiş sorumlusu karar verir.','This is for the migration owner to decide.')),
    k!=='out'&&m.authors.length>0&&h('div.authors',h('b',T('Mesajı sırada olanlar','Authors with messages to go')),h('ul',m.authors.slice(0,60).map(a=>h('li',{key:a.name+a.state,'data-a':a.state},face(a.name,['ok','lent'].includes(a.state)),h('div',h('b',a.name),h('span',states[a.state]+(a.state==='wait'&&k!=='held'&&{on:T(', hesabı bağlı',', connected'),no:T(', reddetti',', refused')}[a.tie]||''))),h('span',messages(a.n))))),
      m.authors.length>60&&h('p.quiet',T(num(m.authors.length-60)+' kişi daha var.','And '+num(m.authors.length-60)+' more.'))),
    k!=='out'&&h('div.options',
      tick(T('Bağlı üyeler adına izin ver','Allow on behalf of connected members'),m.opts.behalf??S.board.behalf,v=>run('opt-'+m.id,()=>setOption(m,'behalf',v)),{note:T('Hesabını bağlamış yazarlar ayrıca beklenmez, yazdıkları kendi ClickUp hesaplarından gider.','Authors who are connected are not waited for. What they wrote is sent from their own ClickUp accounts.'),disabled:!S.me.owner}),
      tick(T('İzin vermeyenleri bekleme','Do not wait for missing permissions'),!!m.opts.archive,v=>run('opt-'+m.id,()=>setOption(m,'archive',v)),{note:T('Mesajları, başında adı ve tarihiyle izin veren bir üyenin hesabından gider.','Their messages are sent from the account of a member who gave permission, with name and date.')}),
      tick(T('Uygulama mesajlarını da taşı','Move app messages as well'),!!m.opts.bots,v=>run('opt-'+m.id,()=>setOption(m,'bots',v)),{note:T('Kapalıyken yalnızca yanıt almış uygulama mesajları taşınır.','When this is off, only app messages that got replies are moved.')}),
      (m.code==='guests'||m.opts.guests)&&tick(T('Hedefteki harici üyeleri onayla','Approve outside members in the target'),!!m.opts.guests,v=>run('opt-'+m.id,()=>setOption(m,'guests',v)),{disabled:!S.me.owner&&!m.opts.guests})),
    h('div.acts',
      k!=='out'&&(s.fix>0||s.look>0)&&S.me.owner&&link(T('Kontrol listesini aç','Open the review list'),()=>showIssues(m),{key:'open-issues-'+m.id}),
      (!started||m.code==='target')&&k!=='out'&&!lost&&link(pickText(),()=>pickTarget(m),{key:'open-target-'+m.id}),
      ['done','look'].includes(k)&&link(said.fresh(),()=>syncMoves([m]),{key:'open-new-'+m.id}),
      ['ready','paused','wait','stop','held'].includes(k)&&!lost&&link(k==='held'?T('Sayıları yenile','Count both sides again'):T('Geçmişi yeniden tara','Scan the history again'),()=>syncMoves([m]),{key:'open-sync-'+m.id}),
      m.run&&['wait','stop'].includes(k)&&link(said.pause()[0],op(m,'pause',said.pause()[1]),{key:'open-pause-'+m.id}),
      started&&!['move','scan','out'].includes(k)&&link(overText(),()=>startOver([m]),{key:'open-over-'+m.id}),
      !inRow(m)&&cancelLink(m),
      !started&&k!=='out'&&!endable(m)&&link(T('Kapsam dışına al','Leave out'),op(m,'out',T('Kapsam dışına alındı','Left out')),{key:'open-out-'+m.id})));
}
function channelsView(){
  const all=channels(),state=S.find.state||'',seen=all.filter(m=>groups[state](m)&&matches(m.label,S.find.channel)),n=k=>all.filter(groups[k]).length;
  const ready=seen.filter(groups.ready),done=seen.filter(m=>m.phase.key==='done'),waiting=seen.filter(m=>m.code==='perm'&&m.phase.key==='wait'),shut=seen.filter(openToMe),going=seen.filter(m=>m.run&&['move','scan'].includes(m.phase.key)),held=seen.filter(m=>m.phase.key==='paused'),lost=seen.filter(m=>m.code==='lost'),open=['act','wait','move'].includes(state)?seen.filter(endable):[];
  const forAll=(moves,op,many)=>async()=>{await each(moves,m=>api('move',{id:m.id,op:op(m),confirmed:true}),m=>m.label,many);await refresh()};
  const labels=[['',T('Tümü','All')],['act',T('Karar bekleyen','Needs a decision')],['wait',T('İzin bekleyen','Needs permission')],['ready',T('Hazır','Ready')],['move',T('Süren','Running')],['done',T('Biten','Done')],['held',T('Bekletilen','Held back')],['out',T('Kapsam dışı','Left out')]];
  return [stage(T('Kanallar','Channels'),T('Bir üye izin verdiğinde kanal burada belirir ve geçmişi taranır. Tarama bitince aktarımı sen başlatırsın.','A channel appears here once a member allows it, and its history is scanned. When the scan is finished, you start the transfer.')),
    h('section',
      h('div.tools',search('channel',T('Kanal ara','Search channels')),segments(T('Durum','State'),state,labels.filter(([k])=>!k||n(k)||k===state).map(([k,t])=>[k,t,n(k),k==='act'?'stop':k||null]),v=>{S.find.state=v})),
      (lost.length>1||ready.length>1||waiting.length>1||shut.length>1||S.me.owner&&!S.board.behalf&&lacking(seen,'on').size>0||state==='done'&&done.length>1||state==='move'&&going.length+held.length>1||open.length>1)&&h('div.bulk',
        state==='move'&&going.length>1&&btn(T('Süren '+num(going.length)+' aktarımı duraklat','Pause '+num(going.length)+' running transfers'),forAll(going,()=>'pause',done=>T(num(done)+' aktarım duraklatıldı',some(done,'transfer')+' paused')),{key:'pause-all'}),
        state==='move'&&held.length>1&&btn(T('Duraklatılan '+num(held.length)+' aktarımı sürdür','Continue '+num(held.length)+' paused transfers'),forAll(held,goesOn,done=>T(num(done)+' aktarım sürüyor',some(done,'transfer')+' running')),{key:'resume-all'}),
        lost.length>1&&btn(overAll(lost.length),()=>startOver(lost),{kind:'main',key:'over-all'}),
        shut.length>1&&btn(allowText(shut.length),()=>renew(...shut),{kind:'main',key:'renew-all'}),
        ready.length>1&&btn(startAll(ready.length),()=>startMoves(ready),{kind:'main',key:'start-all'}),
        S.me.owner&&!S.board.behalf&&lacking(seen,'on').size>0&&btn(T('Bağlı üyeler adına izin ver','Allow on behalf of connected members'),answerForAll,{kind:'main',key:'behalf-all'}),
        waiting.length>1&&btn(T('İzin bekleyenlere hatırlatma kopyala','Copy a reminder for missing permissions'),()=>askAuthors(waiting),{key:'ask-all'}),
        state==='wait'&&waiting.length>1&&btn(T('İzin beklemeden taşı','Move without waiting'),()=>moveWithout(waiting),{key:'without-all'}),
        state==='done'&&done.length>1&&btn(T('Bitenlerde yeni mesajları al','Get new messages in finished channels'),()=>syncMoves(done),{key:'sync-all'}),
        open.length>1&&btn(cancelAll(open.length),()=>cancelMoves(open),{key:'cancel-all'})),
      S.board.behalf&&h('p.hint',T('Bağlı üyeler adına kanal iznini geçiş sorumlusu veriyor. Kanallar yalnızca süren izni olmayanları bekler. ','The migration owner allows channels on behalf of connected members. Channels only wait for people without a valid permission. '),S.me.owner&&link(T('İzin vermeyi kapat','Stop allowing'),answerForNone,{key:'behalf-off'})),
      state==='held'&&h('p.hint',T('Slack’te arşivlenmiş veya ClickUp’ta zaten mesajı olan kanallar varsayılan olarak taşınmaz. İki taraftaki mesaj sayısına bakıp her biri için karar ver.','Channels that are archived in Slack or have messages in ClickUp already do not move by default. Look at the number of messages on both sides and decide for each of them.')),
      h('ul.channels',seen.map(channelRow)),
      !seen.length&&h('p.quiet',all.length?noChannel():T('Henüz izin verilmiş kanal yok. İlk izni İzinler sekmesinden sen de verebilirsin.','No channel has been allowed yet. You can give the first permission yourself under Permissions.'))),
    S.me.owner?uncovered():!S.board.ownerSet&&notice('warn',T('Kişi listesi, kayıtlar ve kapsam görünümü kapalı. Worker’da MIGRATION_OWNER değişkenine tek bir yönetici e-postası yaz.','The list of people, the activity log and the coverage view are turned off. Set MIGRATION_OWNER in the Worker to the email address of one administrator.'))];
}
// Private channels the owner is not in. Their members find the request on their pages, and one of them is enough. While channels
// are allowed on behalf of connected members, those with the stored access of a member are read right away.
async function openFor(rows){
  const n=rows.length,direct=rows.filter(x=>S.board.behalf&&x.able),others=rows.filter(x=>!direct.includes(x)),names=x=>h('b',list(x.map(x=>x.label),14));
  if(!await ask({title:direct.length===n?n===1?T(rows[0].label+' kanalına üyesi adına izin ver','Allow '+rows[0].label+' on a member’s behalf'):T(num(n)+' kanala üyeleri adına izin ver','Allow '+some(n,'channel')+' on behalf of their members'):n===1?T(rows[0].label+' kanalını üyelerinden iste','Ask the members of '+rows[0].label):T(num(n)+' kanalı üyelerinden iste','Ask the members of '+some(n,'channel')),
    ok:others.length?T('İste, hatırlatmayı kopyala','Ask and copy a reminder'):T('Onlar adına izin ver','Allow on their behalf'),body:()=>[
    direct.length>0&&h('p',T('Hesabını bağlamış bir üyesinin kayıtlı Slack erişimiyle okunur. Tarama bitince yukarıdaki listeden başlatabilirsin: ','Read with the stored Slack access of a connected member. When the scan is finished, you can start the transfer in the list above: '),names(direct)),
    others.length>0&&h('p',T('Üyelerinin “Genel bakış” sekmesinde izin isteği olarak çıkar. Birinin izin vermesi yeterli: ','Its members find the request under “Overview”. The permission of one of them is enough: '),names(others)),
    h('ul.terms',
      h('li',T('İçeriklerini sen görmezsin. ClickUp’ta da yalnızca kanalın üyeleri görür.','You do not see what is in them. In ClickUp, too, only the members of a channel can see it.')),
      direct.length>0&&h('li',T('Erişimi kullanılan üye bunu “İzinler” sekmesinde görür ve reddedebilir. O zaman başka bir bağlı üyenin erişimi denenir.','The member whose access is used sees this under “Permissions” and can refuse it. Then the access of another connected member is tried.')),
      rows.some(x=>x.archived)&&h('li',T('Slack’te arşivlenmiş olanlar da sen eklediğin için taşınır.','Channels that are archived in Slack move as well, because you add them.')))]}))return;
  const added=await each(rows,x=>api('add',{source:x.source}),x=>x.label,done=>T(num(done)+' kanal listeye eklendi',some(done,'channel')+' added to the list'),T('Listeye eklendi','Added to the list'));
  const asked=others.filter(x=>added.includes(x));
  if(asked.length)await askMembers(asked.map(x=>[x.label,x.contacts]));
  await refresh();await loadCoverage();
}
// A channel on the list that no permission can read any more. The owner may not be in it either.
async function allowOrAsk(m){
  if(m.code!=='reader'||!m.priv||!S.me.owner||(await catalog()).some(x=>x.entry.id===m.source))return renew(m);
  if(!await ask({title:T(m.label+' kanalını üyelerinden iste','Ask the members of '+m.label),ok:askText(),body:()=>[
    h('p',T('Bu özel kanalın üyesi değilsin. İstek, üyelerinin “Genel bakış” sekmesinde çıkar, birinin izin vermesi yeterli.','You are not in this private channel. Its members find the request under “Overview”, and the permission of one of them is enough.')
      +(S.board.behalf?T(' Bağlı bir üyesinin kayıtlı Slack erişimi varsa kanal beklemeden onunla okunur.',' If the Slack access of a connected member is stored, the channel is read with it right away.'):''))]}))return;
  await op(m,'options',T('Üyelerinden istendi','Its members were asked'),{open:true})();
}
// Channels nobody has allowed yet: the ones that would be left behind.
async function loadCoverage(){S.coverage=(await patient('coverage')).channels;draw()}
function uncovered(){
  const c=S.coverage,q=S.find.cover,seen=(c||[]).filter(x=>matches(x.label,q)&&(S.find.archived||!x.archived)),usual=seen.filter(x=>!x.archived),mine=usual.filter(x=>x.mine),old=(c||[]).filter(x=>x.archived).length;
  const allow=async rows=>{await allowChannels(rows.map(x=>x.source));await loadCoverage()},theirs=usual.filter(x=>!x.mine),able=theirs.filter(x=>x.able),opens=x=>S.board.behalf&&x.able,direct=theirs.filter(opens),others=theirs.filter(x=>!opens(x));
  return h('section',{key:'coverage',id:'kapsam'},h('h2',T('Henüz izin verilmemiş kanallar','Channels nobody has allowed yet')),
    h('p.hint',T('Bunlar için kimse izin vermedi, bu hâliyle Slack’te kalırlar. Özel kanallar yalnızca sen üyeysen veya bir üye kanal adlarını paylaştıysa görünür. Slack’te arşivlenmiş olanlar varsayılan olarak taşınmaz, istediklerini “Arşivdekileri göster” ile açıp tek tek ekleyebilirsin.','Nobody gave permission for these, so they would stay in Slack. Private channels only appear if you are a member or a member shared their channel names. Those archived in Slack do not move by default. Use “Show archived ones” to add the ones you want.')),
    theirs.length>0&&h('p.hint',T('Üyesi olmadığın bir özel kanal ancak bir üyesinin Slack erişimiyle okunabilir. Bu erişim hesap bağlayınca değil, bir kanala izin verince veya sohbet aktarımı başlatınca saklanır.','A private channel you are not in can only be read with the Slack access of a member. That access is not stored when somebody connects, but when they allow a channel or start moving conversations.')),
    !S.board.behalf&&able.length>0&&h('p.hint',T('Bu kanalların '+num(able.length)+' tanesinde bağlı bir üyenin erişimi kayıtlı. Bağlı üyeler adına izin verirsen bunları sen başlatabilirsin. ','For '+some(able.length,'channel')+' the access of a connected member is stored. If you allow on behalf of connected members, you can start '+(able.length===1?'it':'them')+' yourself. '),link(T('Bağlı üyeler adına izin ver','Allow on behalf of connected members'),answerForAll,{key:'cover-behalf'})),
    !c?h('p.quiet',T('Kanallar karşılaştırılıyor…','Comparing channels…')):[
      h('div.tools',search('cover',T('Kanal ara','Search channels')),old>0&&tick(T('Arşivdekileri göster ('+num(old)+')','Show archived ones ('+num(old)+')'),!!S.find.archived,v=>{S.find.archived=v;draw()}),link(T('Yenile','Reload'),loadCoverage,{key:'reload-coverage'})),
      (mine.length>1||direct.length>1||others.length>1)&&h('div.bulk',
        direct.length>1&&btn(T(num(direct.length)+' kanala üyeleri adına izin ver','Allow '+num(direct.length)+' channels on behalf of their members'),()=>openFor(direct),{kind:'main',key:'cover-direct'}),
        mine.length>1&&btn(T(num(mine.length)+' kanala kendi hesabımla izin ver','Allow '+num(mine.length)+' channels with my account'),()=>allow(mine),{key:'cover-all'}),
        others.length>1&&btn(T(num(others.length)+' kanalı üyelerinden iste','Ask the members of '+num(others.length)+' channels'),()=>openFor(others),{key:'cover-ask'})),
      h('ul.rows',seen.slice(0,300).map((x,i)=>h('li',{key:x.source.entry.id,'data-s':'out',css:{'--i':String(i)}},mark('out'),
        h('div',h('strong',x.label,x.private&&icon(icons.lock)),h('span',[x.archived&&T('Slack’te arşivlenmiş','Archived in Slack'),x.twin&&T('ClickUp’ta aynı adlı bir kanal var','ClickUp has a channel of the same name'),x.shared&&T('Başka bir şirketle paylaşılıyor','Shared with another company'),x.contacts.length>0&&T('Üyesi: ','Member: ')+list(x.contacts),!x.mine&&x.able&&T('Bir üyesinin Slack erişimi kayıtlı','The Slack access of a member is stored')].filter(Boolean).join('. '))),
        h('div.acts',x.mine?link(x.archived?T('Ekle','Add'):T('İzin ver','Allow'),()=>allow([x]),{key:'cover-'+x.source.entry.id})
          :btn(opens(x)?T('Üyesi adına izin ver','Allow on a member’s behalf'):askText(),()=>openFor([x]),{key:'open-'+x.source.entry.id}))))),
      !seen.length&&h('p.quiet',c.length?noChannel():T('Bildiğimiz bütün kanallar kapsamda.','Every channel we know of is covered.'))]);
}

// ── Messages that need a look ──────────────────────────────────────────────
const issueText=()=>({file:T('Dosya taşınamadı','A file could not be moved'),rejected:T('ClickUp mesajı kabul etmedi','ClickUp did not accept the message'),denied:T('Yazanın bu hedefe yazma yetkisi yok','The author may not post in this target'),
  net:T('Bağlantı sorunu nedeniyle gönderilemedi','Not sent because of a connection problem'),unsure:T('Gönderildi mi belli değil, ClickUp’ta ara','It is unclear whether it arrived, look for it in ClickUp'),
  refs:T('Taşındı, ekin görünümüne göz at','Moved, have a look at its files'),differs:T('Taşındı, metin farklı görünebilir','Moved, the text may look different'),gone:T('Dosyası Slack’te silinmiş','Its file was deleted in Slack'),empty:T('Boş kayıt','Empty record'),
  deleted:T('Slack’te silinmiş','Deleted in Slack'),other:T('Desteklenmeyen Slack kaydı','Unsupported Slack record'),'left-out':T('Taşınmaması seçildi','Left in Slack on purpose')});
async function showIssues(m){
  const B={rows:null},load=async()=>{B.rows=(await patient('issues',{id:m.id})).rows;draw()};
  const settle=async(r,how)=>{await api('resolve',{id:m.id,ts:r.ts,how});B.rows=B.rows.filter(x=>x!==r);await refresh()};
  S.box={title:m.kind==='channel'?T(m.label+' kontrol listesi','Review list of '+m.label):T('Kontrol listesi','Review list'),wide:true,body:()=>{
    if(!B.rows)return [h('p.quiet',T('Liste hazırlanıyor…','Preparing the list…'))];
    const act=B.rows.filter(r=>r.state==='fix'),look=B.rows.filter(r=>r.state==='ok'),skip=B.rows.filter(r=>r.state==='skip'),texts=issueText();
    const block=(title,rows,acts)=>rows.length>0&&h('div.issues',{key:title},h('h3',title+' ('+num(rows.length)+')'),h('ul.rows',rows.map(r=>h('li',{key:r.ts},
      h('div',h('strong',texts[r.code]||r.code),h('span',r.name+', '+when(Number(r.ts))+(r.detail?'. '+r.detail.replaceAll(' · ',', '):''))),
      h('div.acts',r.link&&h('a',{href:r.link,target:'_blank',rel:'noopener noreferrer'},T('Slack’te aç','Open in Slack'),icon(icons.out)),acts?.(r))))));
    const key=(name,r)=>({key:name+r.ts});
    return [!B.rows.length&&h('p.quiet',T('Kontrol bekleyen mesaj yok.','There are no messages to check.')),
      block(T('Karar bekleyenler','Needs a decision'),act,r=>[
        r.code==='unsure'?btn(T('Yok, yeniden gönder','It is not there, send it again'),()=>settle(r,'resend'),key('resend',r)):btn(T('Yeniden dene','Try again'),()=>settle(r,'retry'),key('retry',r)),
        link(r.code==='unsure'?T('ClickUp’ta var','It is in ClickUp'):T('Böyle kalsın','Leave it as it is'),()=>settle(r,'seen'),key('seen',r)),
        r.code!=='unsure'&&r.code!=='file'&&link(T('Taşıma','Do not move'),()=>settle(r,'leave'),key('leave',r))]),
      block(T('Göz atılabilir','Worth a look'),look,r=>[link(T('Baktım, sorun yok','Checked, all good'),()=>settle(r,'seen'),key('seen',r))]),block(T('Taşınmayanlar','Not moved'),skip)];
  },foot:()=>[h('span'),B.rows?.some(r=>r.state==='fix'&&r.code!=='unsure')&&btn(T('Hepsini yeniden dene','Try all again'),async()=>{await op(m,'retry',T('Yeniden deneniyor','Trying again'))();closeBox()},{key:'retry-all'}),
    m.code==='breaker'&&btn(T('Aktarıma devam et','Continue the transfer'),async()=>{await op(m,'start',said.go()[1])();closeBox()},{kind:'main',key:'go-on'})]};
  draw();
  await load();
}

// ── People and records (migration owner) ───────────────────────────────────
async function loadPeople(){S.people=(await patient('people')).people;S.peopleAt=now();draw()}
const missing=p=>[!p.click&&T('ClickUp hesabını aç.','Set up your ClickUp account.'),!p.login&&connectBoth(),p.needs.length>0&&(S.board.behalf&&!p.dm&&!p.reads.length?oneStep():T('Şu kanallara izin ver: ','Allow these channels: ')+p.needs.join(', ')+'.'),
  !p.dm&&!(S.board.behalf&&p.needs.length)&&T('İstersen “İzinler” sekmesinden DM izni ver, sohbet arkadaşların beklemesin.','If you like, give the DM permission under “Permissions”, so that nobody has to wait for you.'),!p.dms&&moveTalks()].filter(Boolean);
// While the owner allows channels on behalf of connected members, this one permission is enough for all of them.
const oneStep=()=>T('DM izni ver, kanallarda yazdıkların da onunla taşınır. Kutusu bağlanırken seçili gelir, bağlıysan “İzinler” sekmesindedir.','Give the DM permission, which also moves what you wrote in channels. Its box is ticked when you connect. If you are connected, it is under “Permissions”.');
const connectBoth=()=>T('Slack ve ClickUp hesaplarını bağla.','Connect your Slack and ClickUp accounts.'),moveTalks=()=>T('“Sohbetler” sekmesinden özel sohbetlerini taşı.','Move your private conversations under “Direct messages”.');
function peopleView(){
  const all=S.people,q=S.find.person,only=S.find.people??'open',late=p=>missing(p).length>0;
  const seen=(all||[]).filter(p=>matches(p.label+' '+p.email,q)&&(only==='all'||late(p))),n=f=>(all||[]).filter(f).length;
  const state=(on,yes,no)=>h('span.yes',{'data-on':on?true:null},!!on&&icon(icons.check),on?yes:no);
  const heads=[T('Kişi','Person'),T('Hesaplar','Accounts'),T('DM izni','DM permission'),T('Kanal izinleri','Channel permissions'),T('Sohbetleri','Conversations'),T('Hatırlatma','Reminder')];
  return [stage(T('Kişiler','People'),all?T('Bağlanan '+num(n(p=>p.login))+', DM izni veren '+num(n(p=>p.dm))+', sohbetlerini taşıyan '+num(n(p=>p.dms))+'. Toplam '+num(all.length)+' kişi.','Connected: '+num(n(p=>p.login))+', DM permission: '+num(n(p=>p.dm))+', moving conversations: '+num(n(p=>p.dms))+'. '+people(all.length)+' in total.')
      :T('Slack ve ClickUp üyeleri eşleştiriliyor…','Matching the members of Slack and ClickUp…')),
    all&&h('section',
      h('div.tools',search('person',T('Kişi ara','Search people')),segments(T('Kişiler','People'),only,[['open',T('Eksiği olanlar','With open steps'),n(late)],['all',T('Tümü','All'),all.length]],v=>{S.find.people=v}),
        btn(T('Genel hatırlatma metnini kopyala','Copy a general reminder'),()=>copy(reminder('',[connectBoth(),T('“Genel bakış” sekmesinde senden istenen izinleri ver.','Give the permissions you are asked for under “Overview”.'),moveTalks()]),T('Hatırlatma metni kopyalandı','Reminder copied')),{key:'remind-all'}),link(T('Yenile','Reload'),loadPeople,{key:'reload-people'})),
      h('div.scroll',h('table.people',h('thead',h('tr',heads.map((t,i)=>h('th',{key:i,scope:'col'},t)))),
        h('tbody',seen.map((p,i)=>h('tr',{key:p.email,css:{'--i':String(i)}},
          h('th',{scope:'row'},h('div.who1',face(p.label,!late(p)),h('div',h('strong',p.label),h('span',p.email)))),
          h('td',{'data-label':heads[1]},p.click?state(p.login,T('Bağlı','Connected'),T('Bağlanmadı','Not connected')):h('span.yes',T('ClickUp hesabı yok','No ClickUp account'))),
          h('td',{'data-label':heads[2]},state(p.dm,T('Bitiş ','Ends ')+when(p.dm),T('Yok','None'))),
          h('td',{'data-label':heads[3]},p.needs.length?h('span.yes',T(num(p.needs.length)+' kanal bekliyor',some(p.needs.length,'channel')+' waiting')):state(true,T('Eksik yok','Complete'),'')),
          h('td',{'data-label':heads[4]},p.dms?[T(num(p.dms.done)+' / '+num(p.dms.n)+' bitti',num(p.dms.done)+' of '+num(p.dms.n)+' done'),p.dms.fix>0&&T(', '+num(p.dms.fix)+' mesaj kontrol bekliyor',', '+some(p.dms.fix,'message')+' to check')]:T('Başlamadı','Not started')),
          h('td.last',missing(p).length>0&&link(T('Hatırlat','Remind'),()=>copy(reminder(p.label,missing(p)),T(p.label+' için metin kopyalandı','Reminder for '+p.label+' copied')),{key:'remind-'+p.email}))))))),
      !seen.length&&h('p.quiet',q?T('Bu aramaya uyan kişi yok.','Nobody matches this search.'):T('Herkes üzerine düşeni tamamladı.','Everyone has done their part.')))];
}
// The server separates subject and details with a dot. Shown as a sentence with the subject in front.
function sentence(text){
  const [head,...rest]=text.replaceAll(' • ',', ').split(' · ');
  return h('span',rest.length?[h('b',head),' ',rest.join(', ')]:head);
}
const levelText=()=>({audit:T('İzin ve kararlar','Permissions and decisions'),info:T('İlerleme','Progress'),warn:T('Uyarılar','Warnings'),error:T('Hatalar','Errors')});
async function loadEvents(more){
  const L=more?S.events:S.events={rows:[],next:undefined},level=S.find.level||'';
  draw();
  const j=await patient('events',{...(more?{before:L.next}:{}),...(level?{level}:{})});
  L.rows.push(...j.events);L.next=j.next;draw();
}
async function saveEvents(){
  const rows=[],level=S.find.level||'',kinds=levelText();
  let before;
  do{
    const j=await patient('events',{...(before?{before}:{}),...(level?{level}:{})});
    rows.push(...j.events);before=j.next;
  }while(before&&rows.length<20000);
  // A leading apostrophe keeps spreadsheets from reading a cell as a formula. The separator is the one
  // spreadsheets expect in that language.
  const cell=v=>'"'+String(v).replace(/^[=+\-@\t]/,'\'$&').replaceAll('"','""')+'"';
  const csv='\ufeff'+[[T('Tarih','Date'),T('Tür','Type'),T('Kişi','Person'),T('Kayıt','Entry')],...rows.map(r=>[fullTime(r.at),kinds[r.level],r.who,r.text])].map(r=>r.map(cell).join(T(';',','))).join('\r\n');
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'}));a.download=T('gecis-kayitlari.csv','migration-activity.csv');a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),60000);
  toast(T(num(rows.length)+' kayıt indirildi',num(rows.length)+(rows.length===1?' entry':' entries')+' downloaded'));
}
function recordsView(){
  const L=S.events,q=S.find.event,seen=(L?.rows||[]).filter(e=>matches(e.text+' '+e.who,q));
  return [stage(T('Kayıtlar','Activity'),T('Kim neye izin verdi, ne başladı, ne takıldı. Mesaj metni ve özel sohbet adları burada yer almaz.','Who allowed what, what started and what got stuck. Message text and the names of private conversations do not appear here.')),
    h('section',h('div.tools',search('event',T('Kayıtlarda ara','Search activity')),segments(T('Kayıt türü','Type of entry'),S.find.level||'',[['',T('Tümü','All')],...Object.entries(levelText()).map(([k,t])=>[k,t,undefined,{audit:'ready',info:'done',warn:'wait',error:'stop'}[k]])],v=>{S.find.level=v;run('events-'+v,()=>loadEvents())}),
        btn(T('CSV indir','Download CSV'),saveEvents,{key:'save-events'}),link(T('Yenile','Reload'),()=>loadEvents(),{key:'reload-events'})),
      h('ol.events',seen.map((e,i)=>h('li',{key:e.id,'data-level':e.level,css:{'--i':String(i)}},h('time',when(e.at)),sentence(e.text),h('span.who',e.who)))),
      L?.next===undefined?h('p.quiet',T('Kayıtlar yükleniyor…','Loading activity…')):!seen.length&&h('p.quiet',T('Kayıt yok.','There are no entries.')),
      L?.next&&btn(T('Daha eski kayıtlar','Older entries'),()=>loadEvents(true),{key:'older'}))];
}
