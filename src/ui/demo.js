// Sample company for preview.html. Answers the same requests as the Worker, from memory only.
// test/ui.test.mjs compares the shape of these answers with the real ones.
(()=>{
const now=()=>Math.floor(Date.now()/1000),DAY=86400,WEEK=7*DAY,t0=now(),clone=x=>JSON.parse(JSON.stringify(x));
// Like the Worker, sample texts keep both languages until an answer is given.
const T=(tr,en)=>({tr,en}),isText=x=>typeof x?.tr==='string',J=(glue,...parts)=>{const side=k=>glue.reduce((o,g,i)=>o+g+(i<parts.length?isText(parts[i])?parts[i][k]:parts[i]:''),'');return T(side('tr'),side('en'))};
const inLanguage=(x,lang)=>Array.isArray(x)?x.map(v=>inLanguage(v,lang)):!x||typeof x!=='object'?x:isText(x)?x[lang]:Object.fromEntries(Object.entries(x).map(([k,v])=>[k,inLanguage(v,lang)]));
const crew=['Ada Yılmaz','Baran Koç','Ece Kaplan','Deniz Arslan','Selin Öztürk','Mert Aydın','Zeynep Şahin','Kerem Doğan','İpek Çelik','Onur Kılıç','Naz Erdem','Tolga Uçar','Defne Acar','Emre Tunç','Pınar Güneş','Can Bulut','Lale Sezer','Umut Eren'];
const ascii=s=>s.toLocaleLowerCase('tr').replace(/[çğıöşü]/g,c=>({'ç':'c','ğ':'g','ı':'i','ö':'o','ş':'s','ü':'u'}[c]));
const mail=name=>ascii(name).replace(' ','.')+'@example.org';
let seq=0;
const id=()=>(++seq).toString(16).padStart(32,'0'),proof='0'.repeat(64);
const entry=(source,label,more={})=>({entry:{id:source,label,channel:true,private:false,archived:false,shared:false,...more},proof});
const year=365*DAY,stats=(total,ok,more={})=>({total,left:Math.max(0,total-ok-(more.skip||0)-(more.fix||0)),ok,skip:0,fix:0,look:0,why:{},first:t0-5*year,last:t0-3*3600,rate:0,streak:0,read:0,...more});
// name in both languages, total, moved, state, extra
const rows=[
  ['genel','general',8420,8420],['duyurular','announcements',640,640],['ürün-tasarımı','product-design',3910,3910],['müşteri-başarısı','customer-success',5230,5230],['iş-ortakları','partners',1180,1180],['tedarik','procurement',2040,2040],['kalite','quality',1760,1760],
  ['ofis','office',2890,2890],['kitap-kulübü','book-club',410,410],['satın-alma','purchasing',1330,1330],['basın','press',290,290],['etkinlikler','events',860,860],['bölge-ege','region-west',1490,1490],['bölge-marmara','region-north',2210,2210],['eğitim','training',720,720],
  ['arge','research',4480,4480],['prototip','prototype',1970,1970],['depo','warehouse',930,930],
  ['yazılım','engineering',12640,9310,'move'],['satış','sales',9870,6120,'move'],['destek','support',11250,4390,'move'],['pazarlama','marketing',4310,1240,'move'],['üretim','production',6120,690,'move'],
  ['finans','finance',2380,0,'perm',{priv:true,who:[['Onur Kılıç',412],['Lale Sezer',96]]}],['lojistik','logistics',1870,0,'perm',{who:[['Zeynep Şahin',233,'on']]}],['saha-ekibi','field-team',2640,0,'perm',{quiet:160,who:[['Kerem Doğan',540,'on'],['Pınar Güneş',75]]}],
  ['yönetim','management',980,0,'ready',{priv:true}],['insan-kaynakları','human-resources',1240,0,'ready',{priv:true}],['sunucu-anahtarları','server-keys',360,0,'ready',{priv:true,quiet:430}],['mobil-uygulama','mobile-app',3050,0,'ready',{app:true}],
  ['bayi-destek','dealer-support',1420,310,'guests'],['proje-anka','project-phoenix',2190,0,'target'],['web-sitesi','website',1680,1677,'look'],['yemekhane','canteen',1510,0,'scan'],['test','test',44,0,'out'],
  ['fuar','trade-fair',830,512,'lost'],['staj','internship',640,640,'lost'],
  ['ihracat','export',1413,0,'held',{there:1380,since:5*year}],['servis','service',2260,0,'held',{there:18,since:12*DAY}],['eski-projeler','old-projects',1320,0,'held',{archived:true,quiet:880}]
];
const moves=rows.map(([tr,en,total,ok,state='done',more={}],i)=>{
  const s={id:id(),kind:'channel',source:'C'+(1000+i),label:T('#'+tr,'#'+en),priv:!!more.priv,target:ok?T(tr,en):'',stage:'done',goal:'send',run:false,busy:false,code:'',flag:'',next:0,stats:stats(total,ok,{skip:0}),opts:{},
    started:t0-DAY*2+i*900,updated:t0-60*i,finished:null,authors:[],members:[]};
  if(state==='done'){const skip=Math.round(total*.012);s.stats=stats(total,total-skip,{skip,why:{'skip:system':Math.ceil(skip*.7),'skip:bot':Math.floor(skip*.3)}});s.finished=t0-DAY+i*1500}
  if(state==='move')Object.assign(s,{stage:'send',run:true,stats:stats(total,ok,{skip:40,rate:92,why:{'skip:system':40}}),authors:[[1,.4],[2,.35],[5,.25]].map(([k,p])=>({name:crew[(i+k)%18],n:Math.round((total-ok)*p),why:'',tie:'on',state:'ok'}))});
  if(state==='perm')Object.assign(s,{stage:'send',run:true,code:'perm',next:t0+40,flag:J`${T('İzin bekleniyor','Waiting for permission')} · ${more.who.map(w=>w[0]).join(', ')}`,authors:[...more.who.map(([name,n,tie='off'])=>({name,n,why:'',tie,state:'wait'})),{name:'Ada Yılmaz',n:310,why:'',tie:'on',state:'ok'},{name:'Cem Polat',n:188,why:'left',tie:'off',state:'archive'}]});
  if(state==='ready')Object.assign(s,{stage:'send',goal:'scan',code:'ready',started:null,authors:[{name:'Ada Yılmaz',n:Math.round(total*.5),why:'',tie:'on',state:'ok'},{name:'Baran Koç',n:Math.round(total*.3),why:'',tie:'on',state:'ok'},{name:'Cem Polat',n:Math.round(total*.2),why:'left',tie:'off',state:'archive'}]});
  if(state==='guests')Object.assign(s,{stage:'send',run:true,code:'guests',next:t0+200,flag:T('Hedef kanalda şirket dışından hesap var · bayi@example.com. Çıkarılınca veya geçiş sorumlusu onaylayınca sürer.','The target channel has accounts from outside the company · dealer@example.com. It continues once they are removed or the migration owner approves.')});
  if(state==='target')Object.assign(s,{stage:'send',run:true,code:'target',next:t0+200,flag:T('ClickUp’ta #'+tr+' adında birden fazla kanal var. Hedefi seç.','ClickUp has more than one channel named #'+en+'. Choose the target.')});
  if(state==='lost')Object.assign(s,{stage:ok<total?'send':'done',code:'lost',flag:T('ClickUp’taki kanalı silinmiş. Baştan taşı veya kapsam dışına al.','Its ClickUp channel was deleted. Start over or leave it out.')});
  if(state==='look')s.stats=stats(total,ok,{fix:3,why:{'fix:file':2,'fix:unsure':1}});
  if(state==='scan')Object.assign(s,{stage:'scan',goal:'scan',run:true,started:null,stats:stats(total,0)});
  if(state==='out')Object.assign(s,{stage:'out',started:null});
  if(state==='held')Object.assign(s,{stage:'send',goal:'scan',code:'decide',flag:'',started:null,authors:[{name:'Ada Yılmaz',n:Math.round(total*.6),why:'',tie:'on',state:'ok'},{name:'Umut Eren',n:Math.round(total*.4),why:'',tie:'off',state:'wait'}]});
  // What the last count found on both sides. A channel that moved had nothing in ClickUp before.
  const n=more.there||0;
  Object.assign(s.stats,{read:t0-2*3600,archived:!!more.archived,there:{n,of:n?1:0,name:n?T(tr,en):'',same:true,first:n?t0-more.since:0,last:n?t0-DAY:0,at:t0-3600}});
  // Who wrote last. Some channels have been quiet for a long time, and in one of them only an app still writes.
  const quiet=more.quiet||0,last=t0-3*3600-quiet*DAY;
  s.stats.last=last;s.recent=[0,1.4,5,21,26].map((hours,k)=>({at:Math.round(last-hours*3600*(quiet?9:1)),name:more.app?T('Stok Botu','Stock Bot'):crew[(i+[0,3,0,7,12][k])%18],app:!!more.app}));
  return s;
});
const named=tr=>moves.find(m=>m.label.tr==='#'+tr).label;
const talk=(kind,label,total,ok,state,more={})=>({id:id(),kind,source:'D'+(2000+seq),label,priv:true,target:'',stage:state==='done'?'done':'send',goal:'send',run:state!=='done',busy:false,code:'',flag:'',next:0,stats:stats(total,ok,{rate:60}),opts:{archive:false},started:t0-7200,updated:t0-30,finished:null,vault:false,...more});
const roles={
  owner:{name:'Ada Yılmaz',dm:t0+5*DAY,needs:[],talks:[]},
  staff:{name:'Ece Kaplan',dm:0,needs:[['C1023',named('finans'),412,true],['C1024',named('lojistik'),233,false],['C1025',named('saha-ekibi'),540,false]],
    talks:[talk('dm','Baran Koç',820,820,'done'),talk('dm','Ada Yılmaz',1240,610,'move'),talk('self','',96,96,'done'),
      talk('dm','Cem Polat',148,148,'done',{vault:true}),talk('dm','Mert Aydın',310,0,'perm',{code:'perm',next:t0+60,flag:T('İzin bekleniyor · Mert Aydın','Waiting for permission · Mert Aydın')}),talk('group','Ada Yılmaz, Selin Öztürk',455,120,'move')]}
};
let role='owner',step=2,shared=false,over=false;
// The owner may answer for connected authors, in all channels or in single ones. Each of them can take it back.
let behalf=false;
const solo={owner:false,staff:false},declined=new Set(),answered=m=>m.opts.behalf??behalf;
function speak(m){
  for(const a of m.authors)if(a.tie==='on'&&['wait','lent'].includes(a.state))a.state=answered(m)?'lent':'wait';
  const left=m.authors.filter(a=>a.state==='wait').map(a=>a.name);
  if(m.code==='perm')Object.assign(m,left.length&&!m.opts.archive?{flag:J`${T('İzin bekleniyor','Waiting for permission')} · ${left.join(', ')}`}:{code:'',flag:''});
}
// A channel the owner asked for opens with the stored access of a member, or waits for one of them.
function lend(m){
  if(!m.opts.open||m.stage!=='scan'||m.stats.total)return;
  if(behalf&&able.has(m.source))Object.assign(m,{code:'',flag:'',next:0,members:[]});
  else Object.assign(m,{code:'reader',flag:T('Üyelerinden birinin izni bekleniyor. İstek, onların “Genel bakış” sekmesinde.','Waiting for the permission of one of its members, who find the request under “Overview”.'),next:now()+1800,members:contacts[m.source].map(mail)});
}
const start=clone(moves);
// Shows the last day: every channel and every conversation has arrived.
function finish(on){
  if(on===over)return;
  over=on;moves.splice(0,moves.length,...clone(start));moves.forEach(speak);
  if(on)for(const m of moves)if(m.stage!=='out'){const s=m.stats;Object.assign(s,{total:s.total||1510,ok:(s.total||1510)-s.skip,left:0,fix:0});Object.assign(m,{stage:'done',goal:'send',run:false,code:'',flag:'',next:0,finished:t0-3600,authors:[]})}
}
const me=()=>roles[role],grants={owner:[],staff:[]};
const permit=(m,days,old=false)=>({id:id(),source:m.source,label:m.label,priv:m.priv,expiry:t0+days*DAY,active:true,old,flag:''});
grants.owner=[moves[0],moves[18],moves[19],moves[26]].map((m,i)=>permit(m,3+i));
grants.staff=[permit(moves[0],4),permit(moves[18],6),permit(moves[2],1,true)];
const free=[entry('C1101',T('#bisiklet','#cycling')),entry('C1102',T('#eski-kampanyalar','#old-campaigns'),{archived:true}),entry('C1103',T('#tedarikçi-ortak','#supplier-shared'),{shared:true}),entry('C1104',T('#strateji','#strategy'),{private:true})];
// Private channels of others, known because a member shared their names. For some of them the access of a member is stored.
const apart=[entry('C1105',T('#yatırım-komitesi','#investment-committee'),{private:true}),entry('C1106',T('#2019-taşınma','#2019-move'),{private:true,archived:true}),entry('C1107',T('#fiyat-listesi','#price-list'),{private:true}),entry('C1108',T('#ihale-hazırlık','#tender-prep'),{private:true}),entry('C1109',T('#bayi-sözleşmeleri','#dealer-contracts'),{private:true})];
const contacts={C1105:['Baran Koç'],C1106:['Baran Koç'],C1107:['Selin Öztürk','Mert Aydın'],C1108:['Selin Öztürk'],C1109:['İpek Çelik','Onur Kılıç']},able=new Set(['C1105','C1107','C1108']);
const allowedNote=T('Kanal izni verildi · koşul 7d-v2','Channel permission given · terms 7d-v2'),dmNote=T('DM yazar izni verildi · koşul 7d-v2','DM permission given · terms 7d-v2'),doneNote=n=>T('Bitti · '+n+' mesaj taşındı','Done · '+n+' messages moved');
const log=[['info','',J`${named('pazarlama')} · ${T('Tarama bitti · 4310 kayıt, 4270 taşınacak','Scan finished · 4310 records, 4270 to move')}`],['warn','',J`${named('bayi-destek')} · ${T('Hedef kanalda şirket dışından hesap var · bayi@example.com','The target channel has accounts from outside the company · dealer@example.com')}`],
  ['audit','Ada Yılmaz',J`${named('üretim')} · ${T('Aktarım başlatıldı','Transfer started')}`],['warn','',J`${named('web-sitesi')} · ${T('Dosya aktarılamadı','A file could not be moved')} · HTTP 413`],['info','',J`${named('depo')} · ${doneNote(919)}`],
  ['audit','Baran Koç',J`${named('satış')} · ${allowedNote}`],['error','',J`${named('arge')} · ${T('ClickUp mesaj gönderimi • HTTP 503.','ClickUp message delivery • HTTP 503.')}`],['info','',J`${named('prototip')} · ${doneNote(1946)}`],
  ['info','',J`${named('ihracat')} · ${T('Slack’te 1413 mesaj, ClickUp’ta 1380 mesaj. Yönetici karar verene kadar bekletiliyor.','1413 messages in Slack, 1380 messages in ClickUp. Held back until an administrator decides.')}`],['audit','Selin Öztürk',dmNote],['audit','Ada Yılmaz',J`${named('test')} · ${T('Kapsam dışına alındı','Left out')}`],['info','',J`DM · ${doneNote(820)}`]]
  .map(([level,who,text],i)=>({id:900-i,at:t0-240*i*i-60,level,code:'',text,who}));
const note=(text,level='audit')=>log.unshift({id:901+log.length,at:now(),level,code:'',text,who:level==='audit'?me().name:''});
const brief=m=>({stage:m.stage,goal:m.goal,code:m.code,run:m.run,stats:{total:m.stats.total,ok:m.stats.ok,left:m.stats.left}});
function board(){
  const boss=role==='owner',r=me(),last=Math.floor(now()/3600);
  const spoken=r.needs.filter(([source])=>r.dm&&!solo[role]&&!declined.has(source)&&answered(moves.find(m=>m.source===source))).map(n=>n[0]);
  return {now:now(),full:true,admin:boss,owner:boss,ownerSet:true,grants:grants[role].map(g=>{const m=moves.find(m=>m.source===g.source);return {...g,move:g.active&&m?brief(m):null}}),
    needs:r.needs.filter(n=>!spoken.includes(n[0])).map(([source,label,n,priv])=>({...entry(source,label,{private:priv}),n})),
    behalf,apart:solo[role],spoken:spoken.map(source=>{const m=moves.find(m=>m.source===source);return {source,label:m.label,reads:false,move:brief(m)}}),dm:r.talks.length?{id:'d'.repeat(32),source:'dm',label:'DM',priv:1,expiry:t0+6*DAY,terms:2,flag:'',updated:t0,active:1}:null,
    dms:clone(r.talks.filter(t=>t.stage!=='out')),cancelled:r.talks.filter(t=>t.stage==='out').map(t=>({source:t.source,ok:t.stats.ok})),channels:boss?clone(moves):[],index:shared?{count:4,until:t0+WEEK}:null,hours:boss?Array.from({length:41},(_,i)=>[last-40+i,Math.max(0,Math.round(2100+1500*Math.sin(i/3.4)+700*Math.sin(i*1.7)))]).filter(([,n],i)=>n&&(i<17||i>19)):[],health:boss?{cron:now()-22,every:60}:null};
}
// One slice of pretend work, so the page can be seen while things move.
function work(){
  let did=false;
  for(const m of [...moves,...me().talks]){
    if(!m.run||m.code)continue;
    const s=m.stats;did=true;m.updated=now();
    if(m.stage==='scan'){
      s.total+=140;s.left=s.total;
      if(s.total>2600){m.stage='send';if(m.goal==='scan')Object.assign(m,{run:false,code:'ready'})}
      continue;
    }
    const n=Math.min(s.left,8+Math.round(Math.random()*26));
    s.ok+=n;s.left-=n;
    for(const a of m.authors||[])a.n=Math.min(a.n,s.left);
    if(!s.left){Object.assign(m,{stage:'done',run:false,finished:now(),target:m.kind==='channel'?T(m.label.tr.slice(1),m.label.en.slice(1)):''});note(J`${m.kind==='channel'?m.label:'DM'} · ${doneNote(s.ok)}`,'info')}
  }
  return did;
}
const find=key=>[...moves,...me().talks].find(m=>m.id===key);
const others=()=>crew.filter(n=>n!==me().name);
const lines=[T('Revize teklif ekte. Cumaya kadar onaylayalım.','The revised quote is attached. Let’s approve it by Friday.'),T('Test sunucusunun anahtarı: sk_test_4eC39HqLyjWD','The key of the test server: sk_test_4eC39HqLyjWD'),T('Toplantıyı 14:30’a aldım, uygun mu?','I moved the meeting to 14:30, does that work?'),
  T('Müşteri numuneleri onayladı.','The customer approved the samples.'),T('Montaj fotoğraflarını ekledim.','I added the assembly photos.'),T('Teşekkürler, bakıyorum.','Thanks, I am looking at it.')];
const ops={
  start(m,x){if(x?.anyway)Object.assign(m.opts,{archived:true,anyway:true});Object.assign(m,{goal:'send',run:true,code:'',flag:'',started:m.started||now(),stage:{done:'scan',out:'send'}[m.stage]||m.stage})},
  pause(m){Object.assign(m,{run:false,code:'paused',flag:''})},
  sync(m){if(m.goal==='scan'&&m.stage==='scan')return Object.assign(m,{run:true,code:'',flag:''});Object.assign(m,{run:true,code:'',stage:'send',flag:''});m.stats.total+=12;m.stats.left+=12},
  retry(m){const s=m.stats;s.left+=s.fix;s.fix=0;s.why={};Object.assign(m,{run:true,code:'',stage:'send',flag:''})},
  options(m,x){for(const k of ['archive','bots','guests','behalf'])if(typeof x[k]==='boolean')m.opts[k]=x[k];if(x.guests&&m.code==='guests')Object.assign(m,{code:'',flag:''});if(m.authors)speak(m)},
  target(m,x){Object.assign(m,{target:x.name,code:'',flag:''})},
  again(m){Object.assign(m,{stage:'scan',goal:'send',run:true,code:'',flag:'',target:'',started:now(),finished:null,authors:[],recent:[],stats:stats(0,0)})},
  out(m){
    const begun=m.code!=='lost'&&(m.goal==='send'||m.stats.ok>0);
    Object.assign(m,begun&&m.finished?{stage:'done',run:false,code:'',flag:''}:{stage:'out',run:false,code:begun?'cancel':'',flag:''});
  },
  in(m){Object.assign(m,{stage:m.stats.total?'send':'scan',goal:'scan',run:!m.stats.total,code:m.stats.total?'ready':'',flag:''})}
};
const opText=(x,m)=>({start:T('Aktarım başlatıldı','Transfer started'),pause:T('Duraklatıldı','Paused'),sync:T('Yeniden tarama istendi','New scan requested'),retry:T('Taşınamayanlar yeniden deneniyor','Trying again what could not be moved'),again:T('Baştan taşınıyor','Started over'),options:T('Seçenekler değişti','Options changed'),
  target:J`${T('Hedef seçildi','Target chosen')} · ${x.name||''}`,out:m.stage==='out'&&m.code!=='cancel'?T('Kapsam dışına alındı','Left out'):T('Aktarım iptal edildi','Transfer cancelled'),in:T('Kapsama alındı','Included again')})[x.op];
const act={
  status:()=>({slack:step>0,ready:step===2,vault:true,admin:step===2&&role==='owner',owner:step===2&&role==='owner',email:step?mail(me().name):'',workspace:step===2?'Example':'',sessionExpires:step===2?t0+6*DAY:null,
    dmPermission:!!me().dm,dmExpires:me().dm||null,dmUnknown:false,behalf,wants:{dmConsent:true,inventory:true},message:''}),
  slack(){step=1;return {url:''}},
  clickup(x){step=2;if(x.dmConsent)me().dm=t0+WEEK;shared=!!x.inventory;return {url:''}},
  logout(){step=0;return {ok:true}},
  board,tick:()=>({worked:work(),board:board()}),
  verifyGrant:()=>({ok:true,expires:t0+5*DAY}),
  grantDM(){me().dm=t0+WEEK;note(dmNote);return {ok:true,dmPermission:true}},
  revokeDM(){me().dm=0;note(T('DM yazar izni kaldırıldı','DM permission withdrawn'));return {ok:true,dmPermission:false}},
  channels(){
    const boss=role==='owner',all=[...moves.slice(0,boss?moves.length:22).map(m=>entry(m.source,m.label,{private:m.priv,archived:!!m.stats.archived})),...free],open=all.filter(x=>boss||!x.entry.archived);
    return {sources:open.sort((a,b)=>a.entry.label.tr.localeCompare(b.entry.label.tr,'tr')),kept:all.length-open.length};
  },
  add({source:{entry:e}}){
    const i=apart.findIndex(x=>x.entry.id===e.id),{label}=apart.splice(i,1)[0].entry,m={...clone(moves[33]),id:id(),source:e.id,label,priv:true,stage:'scan',goal:'scan',run:true,opts:{open:true},stats:stats(0,0,{archived:e.archived}),authors:[],recent:[]};
    moves.push(m);lend(m);
    note(J`${label} · ${e.archived?T('Arşivdeki kanal listeye eklendi','Archived channel added to the list'):T('Kanal üyeleri adına listeye eklendi','Added to the list on behalf of its members')}`);
    return {ok:true};
  },
  grant({source:{entry:e}}){
    const i=free.findIndex(x=>x.entry.id===e.id),label=i<0?moves.find(m=>m.source===e.id).label:free[i].entry.label;
    let m=moves.find(m=>m.source===e.id);
    if(!m){m={...clone(moves[33]),id:id(),source:e.id,label,priv:e.private,stage:'scan',goal:'scan',run:true,code:'',flag:'',stats:stats(0,0)};moves.push(m)}
    grants[role]=[...grants[role].filter(g=>g.source!==e.id),permit(m,7)];
    me().needs=me().needs.filter(n=>n[0]!==e.id);
    if(i>=0)free.splice(i,1);
    note(J`${label} · ${allowedNote}`);
    return {id:grants[role].at(-1).id};
  },
  behalf({on}){
    behalf=on;
    for(const m of moves){if(!on&&m.opts.behalf)delete m.opts.behalf;speak(m);lend(m)}
    note(on?T('Bütün kanallarda bağlı üyeler adına izin verildi','All channels allowed on behalf of connected members'):T('Bağlı üyeler adına verilen kanal izni kaldırıldı','Permission on behalf of connected members withdrawn'));
    return {ok:true};
  },
  decline({source,all}){
    if(typeof all==='boolean')solo[role]=all;
    else{const m=moves.find(m=>m.source===source);declined.add(source);grants[role].unshift({...permit(m,0),active:false,flag:'withdrawn'})}
    return {ok:true};
  },
  revoke(x){const g=grants[role].find(g=>g.id===x.id);if(g)Object.assign(g,{active:false,flag:'withdrawn'});return {ok:true}},
  shareIndex(){shared=true;return {count:4}},dropIndex(){shared=false;return {ok:true}},
  listDMs(){
    const people=o=>Object.fromEntries([me().name,...o].map((n,i)=>['U'+i,n])),known=me().talks,src=(label,kind,i)=>known.find(t=>t.label===label&&t.kind===kind)?.source||(kind==='group'?'G':'D')+(3000+i);
    const one=others().slice(0,14).map((n,i)=>({entry:{id:src(n,'dm',i),self:false,group:false,label:n,people:people([n])},proof,status:['ready','wait','ready','ready','wait'][i%5],...(i%5===1||i%5===4?{who:[n]}:{})}));
    one.push({entry:{id:'D3090',self:false,group:false,label:'Cem Polat',people:people(['Cem Polat'])},proof,status:'vault'});
    const group=[['Ada Yılmaz','Selin Öztürk'],['Baran Koç','Mert Aydın','Naz Erdem']].map((g,i)=>g.filter(n=>n!==me().name)).map((g,i)=>({entry:{id:src(g.join(', '),'group',50+i),self:false,group:true,label:g.join(', '),people:people(g)},proof,status:i?'wait':'ready',...(i?{who:[g[1]]}:{})}));
    return {sources:[{entry:{id:src('','self',99),self:true,group:false,label:'',people:people([])},proof,status:'self'},...one,...group],batches:[],wait:0,access:{read:true,history:true,note:''},warning:''};
  },
  moveDMs(x){
    for(const {entry:e} of x.sources){
      const old=me().talks.find(t=>t.source===e.id);
      if(old)ops.start(old);
      else me().talks.push({...talk(e.self?'self':e.group?'group':'dm',e.label,200+e.label.length*37,0,'move'),source:e.id,opts:{archive:!!x.archive}});
    }
    const n=x.sources.length;
    note(T(n+' özel sohbet için aktarım başlatıldı','Transfer started for '+n+' private conversation'+(n===1?'':'s')));
    return {count:n};
  },
  preview(x){
    const names=Object.values(x.source.entry.people),n=Math.min(x.remaining==='all'?12:x.remaining,12);
    return {rows:x.parent||x.before?[]:Array.from({length:n},(_,i)=>{
      const t=t0-3600*(i+1)*5,done=i===4,wait=x.source.status==='wait'&&i%3===1,skip=done?T('Önceden aktarılmış','Already moved'):wait?J`${T('Yazar izni bekleniyor','Waiting for the author’s permission')} · ${names[1]}`:'';
      return {ts:t+'.000100',parent:'',author:names[i%names.length]||names[0],skip,done,open:false,archive:false,text:skip?'':lines[i%lines.length],
        files:skip||i%4?[]:[{name:i?T('montaj-0'+i+'.jpg','assembly-0'+i+'.jpg'):T('teklif-rev2.pdf','quote-rev2.pdf'),size:184000,inline:!!i}],onlyFiles:false,lost:[],rev:skip?'':'demo'};
    }),next:null,cursor:'',recipients:names.map(mail),vault:x.source.status==='vault',threads:[]};
  },
  send:()=>({state:'ok',old:false,status:T('Gönderildi ve doğrulandı','Sent and verified'),open:false}),settle:()=>({ok:true}),
  move(x){const m=find(x.id);ops[x.op](m,x);note(J`${m.kind==='channel'?m.label:'DM'} · ${opText(x,m)}`);return {ok:true}},
  lost:()=>({board:board()}),place(x){const m=find(x.id);return {state:m.code==='lost'?'gone':'full',name:m.target||''}},
  targets:()=>({targets:[T('proje-anka','project-phoenix'),T('proje-anka-2025','project-phoenix-2025'),T('anka-arşiv','phoenix-archive')].map((label,i)=>({id:'t'+i,label})),private:false}),
  issues(x){
    const m=find(x.id),row=(i,name,state,code,detail='')=>({ts:t0-DAY*(20+i)+'.000100',name,state,code,detail,link:'https://example.slack.com/archives/'+m.source});
    return {rows:m.stats.fix?[row(1,'Defne Acar','fix','file',T('sunum.mov · boyut sınırını aşıyor','showreel.mov · over the size limit')),row(2,'Emre Tunç','fix','file',T('çizim.step · Slack’ten indirilemedi','drawing.step · could not be downloaded from Slack')),row(3,'Defne Acar','fix','unsure')].slice(3-m.stats.fix).concat(row(4,'Can Bulut','ok','refs')):[],why:m.stats.why};
  },
  resolve(x){const m=find(x.id),s=m.stats;s.fix=Math.max(0,s.fix-1);if(x.how==='seen')s.ok++;else if(x.how==='leave')s.skip++;else{s.left++;Object.assign(m,{stage:'send',run:true,code:''})}return {ok:true}},
  people:()=>({people:over?crew.map((label,i)=>({label,email:mail(label),click:true,login:t0+4*DAY,dm:t0+(2+i%5)*DAY,needs:[],reads:[],dms:{n:6+i*3%17,done:6+i*3%17,ok:900+i*317,left:0,fix:0}})):crew.map((label,i)=>({label,email:mail(label),click:i!==16,login:i<13&&i!==9?t0+4*DAY:0,dm:i%3!==2&&i<13?t0+(2+i%5)*DAY:0,needs:i===9||i===16?[named('finans')]:!behalf&&i===6?[named('lojistik')]:i===14||!behalf&&i===7?[named('saha-ekibi')]:[],reads:[],
    dms:i<11&&i!==9?{n:6+i*3%17,done:i%4===1?3+i%3:6+i*3%17,ok:900+i*317,left:i%4===1?240:0,fix:0}:null}))}),
  events:x=>({events:log.filter(e=>!x.level||e.level===x.level),next:null}),
  coverage:()=>({channels:over?[]:[...free,...apart].map(x=>{
    const {label,private:priv,archived,shared}=x.entry,mine=free.includes(x);
    return {label,private:priv,archived,shared,contacts:mine?[]:contacts[x.entry.id].map(mail),mine,able:able.has(x.entry.id),twin:x.entry.id==='C1101',source:x};
  })})
};
const answer=(body,lang)=>inLanguage(clone(act[body.action](body)),lang);
globalThis.demo=async body=>{
  await new Promise(done=>setTimeout(done,body.action==='tick'?700:180+Math.random()*160));
  const said=answer(body,document.documentElement.lang);
  return {status:200,json:async()=>said};
};
globalThis.demo.answer=answer;
globalThis.demo.show=(who,at,end=false)=>{role=who;step=at;finish(end)};
})();
