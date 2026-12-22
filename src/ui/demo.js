// Sample company for preview.html. Answers the same requests as the Worker, from memory only.
// test/ui.test.mjs compares the shape of these answers with the real ones.
(()=>{
const now=()=>Math.floor(Date.now()/1000),DAY=86400,WEEK=7*DAY,T=now(),clone=x=>JSON.parse(JSON.stringify(x));
const crew=['Ada Yılmaz','Baran Koç','Ece Kaplan','Deniz Arslan','Selin Öztürk','Mert Aydın','Zeynep Şahin','Kerem Doğan','İpek Çelik','Onur Kılıç','Naz Erdem','Tolga Uçar','Defne Acar','Emre Tunç','Pınar Güneş','Can Bulut','Lale Sezer','Umut Eren'];
const ascii=s=>s.toLocaleLowerCase('tr').replace(/[çğıöşü]/g,c=>({'ç':'c','ğ':'g','ı':'i','ö':'o','ş':'s','ü':'u'}[c]));
const mail=name=>ascii(name).replace(' ','.')+'@example.org';
let seq=0;
const id=()=>(++seq).toString(16).padStart(32,'0'),proof='0'.repeat(64);
const entry=(source,label,more={})=>({entry:{id:source,label,channel:true,private:false,archived:false,shared:false,...more},proof});
const stats=(total,ok,more={})=>({total,left:Math.max(0,total-ok-(more.skip||0)-(more.fix||0)),ok,skip:0,fix:0,look:0,why:{},rate:0,streak:0,...more});
// name, total, moved, state, extra
const rows=[
  ['genel',8420,8420],['duyurular',640,640],['ürün-tasarımı',3910,3910],['müşteri-başarısı',5230,5230],['iş-ortakları',1180,1180],['tedarik',2040,2040],['kalite',1760,1760],
  ['ofis',2890,2890],['kitap-kulübü',410,410],['satın-alma',1330,1330],['basın',290,290],['etkinlikler',860,860],['bölge-ege',1490,1490],['bölge-marmara',2210,2210],['eğitim',720,720],
  ['arge',4480,4480],['prototip',1970,1970],['depo',930,930],
  ['yazılım',12640,9310,'move'],['satış',9870,6120,'move'],['destek',11250,4390,'move'],['pazarlama',4310,1240,'move'],['üretim',6120,690,'move'],
  ['finans',2380,0,'perm',{priv:true,who:[['Onur Kılıç',412],['Lale Sezer',96]]}],['lojistik',1870,0,'perm',{who:[['Umut Eren',233]]}],['saha-ekibi',2640,0,'perm',{who:[['Kerem Doğan',540],['Pınar Güneş',75]]}],
  ['yönetim',980,0,'ready',{priv:true}],['insan-kaynakları',1240,0,'ready',{priv:true}],['sunucu-anahtarları',360,0,'ready',{priv:true}],['mobil-uygulama',3050,0,'ready'],
  ['bayi-destek',1420,310,'guests'],['proje-anka',2190,0,'target'],['web-sitesi',1680,1677,'look'],['yemekhane',1510,0,'scan'],['test',44,0,'out']
];
const moves=rows.map(([name,total,ok,state='done',more={}],i)=>{
  const s={id:id(),kind:'channel',source:'C'+(1000+i),label:'#'+name,priv:!!more.priv,target:ok?name:'',stage:'done',goal:'send',run:false,busy:false,code:'',flag:'Bitti',next:0,stats:stats(total,ok,{skip:0}),opts:{},
    started:T-DAY*2+i*900,updated:T-60*i,finished:null,authors:[]};
  if(state==='done'){const skip=Math.round(total*.012);s.stats=stats(total,total-skip,{skip,why:{'skip:system':Math.ceil(skip*.7),'skip:bot':Math.floor(skip*.3)}});s.finished=T-DAY+i*1500}
  if(state==='move')Object.assign(s,{stage:'send',run:true,flag:'Aktarılıyor',stats:stats(total,ok,{skip:40,rate:92,why:{'skip:system':40}}),authors:[[1,.4],[2,.35],[5,.25]].map(([k,p])=>({name:crew[(i+k)%18],n:Math.round((total-ok)*p),why:'',state:'ok'}))});
  if(state==='perm')Object.assign(s,{stage:'send',run:true,code:'perm',next:T+40,flag:'İzin bekleniyor · '+more.who.map(w=>w[0]).join(', '),authors:[...more.who.map(([name,n])=>({name,n,why:'',state:'wait'})),{name:'Ada Yılmaz',n:310,why:'',state:'ok'},{name:'Cem Polat',n:188,why:'left',state:'archive'}]});
  if(state==='ready')Object.assign(s,{stage:'send',goal:'scan',code:'ready',flag:'Tarama bitti. Başlatılabilir.',started:null,authors:[{name:'Ada Yılmaz',n:Math.round(total*.5),why:'',state:'ok'},{name:'Baran Koç',n:Math.round(total*.3),why:'',state:'ok'},{name:'Cem Polat',n:Math.round(total*.2),why:'left',state:'archive'}]});
  if(state==='guests')Object.assign(s,{stage:'send',run:true,code:'guests',next:T+200,flag:'Hedef kanalda şirket dışından hesap var · bayi@example.com. Çıkarılınca veya geçiş sorumlusu onaylayınca sürer.'});
  if(state==='target')Object.assign(s,{stage:'send',run:true,code:'target',next:T+200,flag:'ClickUp’ta #proje-anka adında birden fazla kanal var. Hedefi seç.'});
  if(state==='look')s.stats=stats(total,ok,{fix:3,why:{'fix:file':2,'fix:unsure':1}});
  if(state==='scan')Object.assign(s,{stage:'scan',goal:'scan',run:true,flag:'Geçmiş taranıyor',started:null,stats:stats(total,0)});
  if(state==='out')Object.assign(s,{stage:'out',flag:'Kapsam dışı',started:null});
  return s;
});
const talk=(kind,label,total,ok,state,more={})=>({id:id(),kind,source:'D'+(2000+seq),label,priv:true,target:'',stage:state==='done'?'done':'send',goal:'send',run:state!=='done',busy:false,code:'',flag:state==='done'?'Bitti':'Aktarılıyor',next:0,stats:stats(total,ok,{rate:60}),opts:{archive:false},started:T-7200,updated:T-30,finished:null,...more});
const roles={
  owner:{name:'Ada Yılmaz',dm:T+5*DAY,needs:[],talks:[]},
  staff:{name:'Ece Kaplan',dm:0,needs:[['C1023','#finans',412,true],['C1024','#lojistik',233,false],['C1025','#saha-ekibi',540,false]],
    talks:[talk('dm','Baran Koç',820,820,'done'),talk('dm','Ada Yılmaz',1240,610,'move'),talk('self','Kendime mesajlar',96,96,'done'),
      talk('dm','Mert Aydın',310,0,'perm',{code:'perm',next:T+60,flag:'İzin bekleniyor · Mert Aydın'}),talk('group','Ada Yılmaz, Selin Öztürk',455,120,'move')]}
};
let role='owner',step=2,shared=false;
const me=()=>roles[role],grants={owner:[],staff:[]};
const permit=(m,days,old=false)=>({id:id(),source:m.source,label:m.label,priv:m.priv,expiry:T+days*DAY,active:true,old,flag:'İzin verildi'});
grants.owner=[moves[0],moves[18],moves[19],moves[26]].map((m,i)=>permit(m,3+i));
grants.staff=[permit(moves[0],4),permit(moves[18],6),permit(moves[2],1,true)];
const free=[entry('C1101','#bisiklet'),entry('C1102','#eski-kampanyalar',{archived:true}),entry('C1103','#tedarikçi-ortak',{shared:true}),entry('C1104','#strateji',{private:true})];
const log=[['info','','#pazarlama · Tarama bitti · 4.310 kayıt, 4.270 taşınacak'],['warn','','#bayi-destek · Hedef kanalda şirket dışından hesap var · bayi@example.com'],['audit','Ada Yılmaz','#üretim · Aktarım başlatıldı'],
  ['warn','','#web-sitesi · Dosya aktarılamadı · HTTP 413'],['info','','#depo · Bitti · 919 mesaj taşındı'],['audit','Baran Koç','#satış · Kanal izni verildi · koşul 7d-v2'],['error','','#arge · ClickUp mesaj gönderimi • HTTP 503.'],
  ['info','','#prototip · Bitti · 1.946 mesaj taşındı'],['audit','Selin Öztürk','DM yazar izni verildi · koşul 7d-v2'],['audit','Ada Yılmaz','#test · Kapsam dışına alındı'],['info','','DM · Bitti · 820 mesaj taşındı']]
  .map(([level,who,text],i)=>({id:900-i,at:T-240*i*i-60,level,code:'',text,who}));
const note=(text,level='audit')=>log.unshift({id:901+log.length,at:now(),level,code:'',text,who:level==='audit'?me().name:''});
const brief=m=>({stage:m.stage,code:m.code,run:m.run,stats:{total:m.stats.total,ok:m.stats.ok,left:m.stats.left}});
function board(){
  const boss=role==='owner',r=me();
  const last=Math.floor(now()/3600);
  return {now:now(),full:true,admin:boss,owner:boss,ownerSet:true,grants:grants[role].map(g=>{const m=moves.find(m=>m.source===g.source);return {...g,move:g.active&&m?brief(m):null}}),
    needs:r.needs.map(([source,label,n,priv])=>({...entry(source,label,{private:priv}),n})),dm:r.talks.length?{id:'d'.repeat(32),source:'dm',label:'DM aktarımı',priv:1,expiry:T+6*DAY,terms:2,flag:'İzin verildi',updated:T,active:1}:null,
    dms:clone(r.talks),channels:boss?clone(moves):[],index:shared?{count:4,until:T+WEEK}:null,hours:boss?Array.from({length:41},(_,i)=>[last-40+i,Math.max(0,Math.round(2100+1500*Math.sin(i/3.4)+700*Math.sin(i*1.7)))]).filter(([,n],i)=>n&&(i<17||i>19)):[],health:boss?{cron:now()-22,every:60}:null};
}
// One slice of pretend work, so the page can be seen while things move.
function work(){
  let did=false;
  for(const m of [...moves,...me().talks]){
    if(!m.run||m.code)continue;
    const s=m.stats;did=true;m.updated=now();
    if(m.stage==='scan'){
      s.total+=140;s.left=s.total;
      if(s.total>2600){m.stage='send';if(m.goal==='scan')Object.assign(m,{run:false,code:'ready',flag:'Tarama bitti. Başlatılabilir.'})}
      continue;
    }
    const n=Math.min(s.left,8+Math.round(Math.random()*26));
    s.ok+=n;s.left-=n;
    for(const a of m.authors||[])a.n=Math.min(a.n,s.left);
    if(!s.left){Object.assign(m,{stage:'done',run:false,flag:'Bitti',finished:now(),target:m.label.slice(1)});note((m.kind==='channel'?m.label:'DM')+' · Bitti · '+s.ok.toLocaleString('tr-TR')+' mesaj taşındı','info')}
  }
  return did;
}
const find=key=>[...moves,...me().talks].find(m=>m.id===key);
const others=()=>crew.filter(n=>n!==me().name);
const lines=['Revize teklif ekte. Cumaya kadar onaylayalım.','Test sunucusunun anahtarı: sk_test_4eC39HqLyjWD','Toplantıyı 14:30’a aldım, uygun mu?','Müşteri numuneleri onayladı.','Montaj fotoğraflarını ekledim.','Teşekkürler, bakıyorum.'];
const ops={
  start(m){Object.assign(m,{goal:'send',run:true,code:'',flag:'Aktarılıyor',started:m.started||now(),stage:m.stage==='done'?'scan':m.stage})},
  pause(m){Object.assign(m,{run:false,code:'paused',flag:'Duraklatıldı'})},
  sync(m){Object.assign(m,{run:true,code:'',stage:'send',flag:'Yeni mesajlar aranıyor'});m.stats.total+=12;m.stats.left+=12},
  retry(m){const s=m.stats;s.left+=s.fix;s.fix=0;s.why={};Object.assign(m,{run:true,code:'',stage:'send',flag:'Sırada'})},
  options(m,x){for(const k of ['archive','bots','guests'])if(typeof x[k]==='boolean')m.opts[k]=x[k];if(x.guests&&m.code==='guests'||x.archive&&m.code==='perm')Object.assign(m,{code:'',flag:'Aktarılıyor'})},
  target(m,x){Object.assign(m,{target:x.name,code:'',flag:'Aktarılıyor'})},
  out(m){Object.assign(m,{stage:'out',run:false,code:'',flag:'Kapsam dışı'})},
  in(m){Object.assign(m,{stage:'scan',goal:'scan',run:true,code:'',flag:'Geçmiş taranıyor'})}
};
const act={
  status:()=>({slack:step>0,ready:step===2,vault:true,admin:step===2&&role==='owner',owner:step===2&&role==='owner',email:step?mail(me().name):'',workspace:step===2?'Example':'',sessionExpires:step===2?T+6*DAY:null,
    dmPermission:!!me().dm,dmExpires:me().dm||null,dmUnknown:false,inventory:false,message:''}),
  slack(){step=1;return {url:''}},
  clickup(x){step=2;if(x.dmConsent)me().dm=T+WEEK;shared=!!x.inventory;return {url:''}},
  logout(){step=0;return {ok:true}},
  board,tick:()=>({worked:work(),board:board()}),
  verifyGrant:()=>({ok:true,expires:T+5*DAY}),
  grantDM(){me().dm=T+WEEK;note('DM yazar izni verildi · koşul 7d-v2');return {ok:true,dmPermission:true}},
  revokeDM(){me().dm=0;note('DM yazar izni kaldırıldı');return {ok:true,dmPermission:false}},
  channels:()=>({sources:[...moves.slice(0,role==='owner'?40:22).map(m=>entry(m.source,m.label,{private:m.priv})),...free].sort((a,b)=>a.entry.label.localeCompare(b.entry.label,'tr'))}),
  grant({source:{entry:e}}){
    let m=moves.find(m=>m.source===e.id);
    if(!m){m={...clone(moves[33]),id:id(),source:e.id,label:e.label,priv:e.private,stage:'scan',goal:'scan',run:true,code:'',flag:'Geçmiş taranıyor',stats:stats(0,0)};moves.push(m);moves.sort((a,b)=>a.label.localeCompare(b.label,'tr'))}
    grants[role]=[...grants[role].filter(g=>g.source!==e.id),permit(m,7)];
    me().needs=me().needs.filter(n=>n[0]!==e.id);
    const i=free.findIndex(x=>x.entry.id===e.id);if(i>=0)free.splice(i,1);
    note(e.label+' · Kanal izni verildi · koşul 7d-v2');
    return {id:grants[role].at(-1).id};
  },
  revoke(x){const g=grants[role].find(g=>g.id===x.id);if(g)Object.assign(g,{active:false,flag:'İzin kaldırıldı'});return {ok:true}},
  shareIndex(){shared=true;return {count:4}},dropIndex(){shared=false;return {ok:true}},
  listDMs(){
    const people=o=>Object.fromEntries([me().name,...o].map((n,i)=>['U'+i,n])),known=me().talks,src=(label,kind,i)=>known.find(t=>t.label===label&&t.kind===kind)?.source||(kind==='group'?'G':'D')+(3000+i);
    const one=others().slice(0,14).map((n,i)=>({entry:{id:src(n,'dm',i),self:false,group:false,label:n,people:people([n])},proof,status:['ready','wait','ready','ready','wait'][i%5],...(i%5===1||i%5===4?{who:[n]}:{})}));
    one.push({entry:{id:'D3090',self:false,group:false,label:'Cem Polat',people:people(['Cem Polat'])},proof,status:'vault'});
    const group=[['Ada Yılmaz','Selin Öztürk'],['Baran Koç','Mert Aydın','Naz Erdem']].map((g,i)=>g.filter(n=>n!==me().name)).map((g,i)=>({entry:{id:src(g.join(', '),'group',50+i),self:false,group:true,label:g.join(', '),people:people(g)},proof,status:i?'wait':'ready',...(i?{who:[g[1]]}:{})}));
    return {sources:[{entry:{id:src('Kendime mesajlar','self',99),self:true,group:false,label:'Kendime mesajlar',people:people([])},proof,status:'self'},...one,...group],batches:[],wait:0,access:{read:true,history:true,note:''},warning:''};
  },
  moveDMs(x){
    for(const {entry:e} of x.sources){
      const old=me().talks.find(t=>t.source===e.id);
      if(old)ops.start(old);
      else me().talks.push({...talk(e.self?'self':e.group?'group':'dm',e.label,200+e.label.length*37,0,'move'),source:e.id,opts:{archive:!!x.archive}});
    }
    note(x.sources.length+' özel sohbet için aktarım başlatıldı');
    return {count:x.sources.length};
  },
  preview(x){
    const names=Object.values(x.source.entry.people),n=Math.min(x.remaining==='all'?12:x.remaining,12);
    return {rows:x.parent||x.before?[]:Array.from({length:n},(_,i)=>{
      const t=T-3600*(i+1)*5,done=i===4,wait=x.source.status==='wait'&&i%3===1,skip=done?'Önceden aktarılmış':wait?'Yazar izni bekleniyor · '+names[1]:'';
      return {ts:t+'.000100',parent:'',date:new Date(t*1000).toLocaleString('tr-TR').replace(',',''),author:names[i%names.length]||names[0],thread:'',skip,done,open:false,archive:false,text:skip?'':lines[i%lines.length],
        files:skip||i%4?[]:[{name:i?'montaj-0'+i+'.jpg':'teklif-rev2.pdf',size:184000,inline:!!i}],onlyFiles:false,lost:[],rev:skip?'':'demo'};
    }),next:null,cursor:'',recipients:names.map(mail),vault:x.source.status==='vault',threads:[]};
  },
  send:()=>({state:'ok',old:false,status:'Gönderildi ve doğrulandı',open:false}),settle:()=>({ok:true}),
  move(x){const m=find(x.id);ops[x.op](m,x);note((m.kind==='channel'?m.label:'DM')+' · '+({start:'Aktarım başlatıldı',pause:'Duraklatıldı',sync:'Yeniden tarama istendi',retry:'Taşınamayanlar yeniden deneniyor',options:'Seçenekler değişti',target:'Hedef seçildi · '+x.name,out:'Kapsam dışına alındı',in:'Kapsama alındı'})[x.op]);return {ok:true}},
  targets:()=>({targets:['proje-anka','proje-anka-2025','anka-arşiv'].map((label,i)=>({id:'t'+i,label})),private:false}),
  issues(x){
    const m=find(x.id),row=(i,name,state,code,detail='')=>({ts:T-DAY*(20+i)+'.000100',name,state,code,detail,link:'https://example.slack.com/archives/'+m.source});
    return {rows:m.stats.fix?[row(1,'Defne Acar','fix','file','1 dosya · boyut sınırını aşıyor'),row(2,'Emre Tunç','fix','file','1 dosya · Slack’ten indirilemedi'),row(3,'Defne Acar','fix','unsure')].slice(3-m.stats.fix).concat(row(4,'Can Bulut','ok','refs')):[],why:m.stats.why};
  },
  resolve(x){const m=find(x.id),s=m.stats;s.fix=Math.max(0,s.fix-1);if(x.how==='seen')s.ok++;else if(x.how==='leave')s.skip++;else{s.left++;Object.assign(m,{stage:'send',run:true,code:''})}return {ok:true}},
  people:()=>({people:crew.map((label,i)=>({label,email:mail(label),click:i!==16,login:i<13&&i!==9?T+4*DAY:0,dm:i%3!==2&&i<13?T+(2+i%5)*DAY:0,needs:i===9||i===16?['#finans']:i===17?['#lojistik']:i===7||i===14?['#saha-ekibi']:[],
    dms:i<11&&i!==9?{n:6+i*3%17,done:i%4===1?3+i%3:6+i*3%17,ok:900+i*317,left:i%4===1?240:0,fix:0}:null}))}),
  events:x=>({events:log.filter(e=>!x.level||e.level===x.level),next:null}),
  coverage:()=>({channels:[...free.map(x=>({label:x.entry.label,private:x.entry.private,archived:x.entry.archived,shared:x.entry.shared,contacts:[],source:x})),
    {label:'#yatırım-komitesi',private:true,archived:false,shared:false,contacts:[mail('Baran Koç')],source:null}]})
};
globalThis.demo=async body=>{
  await new Promise(done=>setTimeout(done,body.action==='tick'?700:180+Math.random()*160));
  const answer=clone(act[body.action](body));
  return {status:200,json:async()=>answer};
};
globalThis.demo.act=act;
globalThis.demo.show=(who,at)=>{role=who;step=at};
})();
