// The interface as the Worker serves it, clicked through against simulated Slack and ClickUp.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {world,ts,clock,approval,file,png,age} from './sim.mjs';
import {visit} from './dom.mjs';

const read=name=>readFileSync(new URL('../'+name,import.meta.url),'utf8');
const people=()=>({U1:{email:'u1@example.org',cu:'1',name:'Ada Yılmaz'},U2:{email:'u2@example.org',cu:'2',name:'Baran Koç'},U3:{email:'u3@example.org',cu:'3',name:'<img src=x>'},UX:{email:'cem@example.org',name:'Cem',deleted:true}});
const say=(n,user,text,more)=>({ts:ts(n),user,text,...more});
function office(vars){
  const w=world(people(),vars);
  w.slack.C1={id:'C1',name:'genel',members:['U1','U2','U3']};w.history.C1=Array.from({length:30},(_,i)=>say(i+1,'U'+(i%3+1),'m'+i));
  w.slack.C2={id:'C2',name:'satış',members:['U1','U2']};w.history.C2=[say(1,'U1','a'),say(2,'U2','b')];
  w.slack.C3={id:'C3',name:'gizli',priv:true,members:['U1']};w.history.C3=[say(1,'U1','g')];
  w.slack.D1={id:'D1',members:['U1','U2']};w.history.D1=[say(1,'U1','selam'),say(2,'U2','merhaba')];
  return w;
}
// Follows the redirect to the provider and back, then opens the page again.
async function authorize(w,c,ui,id){
  const url=new URL(ui.redirect),slack=url.hostname==='slack.com';
  const r=await c.request('/callback/'+(slack?'slack':'clickup')+'?code='+(slack?id:w.users[id].cu)+'&state='+url.searchParams.get('state'));
  assert.equal(r.status,303);
  return visit(c);
}

test('a first visit: two accounts, two permissions ticked beforehand, and what somebody clears stays cleared',async()=>{
  const w=office(),given=()=>['mc_dm_grants','mc_index'].map(t=>w.all('SELECT actor FROM '+t+' ORDER BY actor').map(r=>r.actor).join());
  const dm=/^DM izni ver/,names=/^Özel kanallarımın adlarını/,ticks=ui=>[dm,names].map(t=>ui.find('label',t)[0].all().find(n=>n.tag==='input').checked);
  const arrive=async id=>{const c=w.client(id);let ui=await visit(c);await ui.click(/Slack’i bağla/);ui=await authorize(w,c,ui,id);assert.match(ui.text(),/Slack bağlandı/);return [c,ui]};
  const refuse=async(c,ui)=>{await c.request('/callback/clickup?error=access_denied&state='+new URL(ui.redirect).searchParams.get('state'));return visit(c)};
  const first=await visit(w.client('U2'));
  assert.match(first.text(),/Slack’ten ClickUp’a geçiyoruz/);assert.equal(first.find('button',/ClickUp/).length+first.find('label',/./).length,0,'one step at a time');
  // Left as it is, both are given and it says so.
  let [c,ui]=await arrive('U2');
  assert.deepEqual(ticks(ui),[true,true]);assert.match(ui.text(),/aşağıdaki iki izni de 7 günlüğüne vermiş olursun/);assert.match(ui.text(),/senin yazdığın mesajlar senin ClickUp hesabından gider/);
  await ui.click(/^ClickUp’ı bağla$/);assert.deepEqual(given(),['',''],'nothing is given before ClickUp agrees');ui=await authorize(w,c,ui,'U2');
  assert.deepEqual(given(),['U2','U2']);assert.match(ui.text(),/Senden .* adım bekleniyor/);assert.equal(w.shown().length,0);assert.doesNotMatch(ui.text('nav'),/Kanallar|Kişiler|Kayıtlar/);
  await ui.go('izinler');assert.match(ui.text(),/DM izniBitiş/);assert.match(ui.text(),/Özel kanalın olmadığı için paylaşılan bir ad yok/);
  // One is cleared. ClickUp is left without an answer first, then it says no, and the choice is still there.
  [c,ui]=await arrive('U1');await ui.check(dm,false);assert.deepEqual(ticks(ui),[false,true]);await ui.click(/^ClickUp’ı bağla$/);
  assert.deepEqual(ticks(await visit(c)),[false,true]);
  ui=await refuse(c,ui);
  assert.match(ui.text(),/İzin verilmedi/);assert.deepEqual(ticks(ui),[false,true]);await ui.click(/^ClickUp’ı bağla$/);ui=await authorize(w,c,ui,'U1');
  assert.deepEqual(given(),['U2','U1,U2']);await ui.go('izinler');assert.match(ui.text(),/DM izniKapalı/);assert.match(ui.text(),/1 özel kanalının adı .+ tarihine kadar geçiş sorumlusuna görünüyor/);
  await ui.click(/^DM izni ver$/);for(const part of [/senin yazdığın mesajlar senin ClickUp hesabından gider/,/7 gün sürer/,/yazdığın yeni mesajlar/,/içeriğini göremez/,/şifreli saklanır/])assert.match(ui.text('box'),part);await ui.click(/^Vazgeç$/,'box');assert.deepEqual(given(),['U2','U1,U2']);
  // Both are cleared, one of them after a change of mind. The accounts are connected all the same.
  [c,ui]=await arrive('U3');await ui.check(names,false);await ui.check(dm,false);await ui.check(names,true);await ui.check(names,false);assert.deepEqual(ticks(ui),[false,false]);
  await ui.click(/^ClickUp’ı bağla$/);assert.deepEqual(ticks(await visit(c)),[false,false]);ui=await refuse(c,ui);assert.deepEqual(ticks(ui),[false,false]);
  await ui.click(/^ClickUp’ı bağla$/);ui=await authorize(w,c,ui,'U3');
  assert.deepEqual(given(),['U2','U1,U2']);assert.equal((await c.api('status')).ready,true);assert.match(ui.text(),/Senden .* adım bekleniyor/);
});

test('an employee reads the terms, can still say no, and approves everything that waits in one go',async()=>{
  const w=office(),a=await w.client('U1').login();await a.allow('#genel','#satış');await w.cron(2);
  await a.op('#genel','start');await a.op('#satış','start');await w.cron(1);
  const ui=await visit(await w.client('U2').login());
  assert.match(ui.text(),/2 kanal senin iznini bekliyor: #genel, #satış/);
  await ui.click(/2 kanala izin ver/);
  const terms=ui.text('box');for(const part of [/7 gün/,/izin süresince yazılan yeni mesajlar/,/Ayrılan veya giriş yapamayan yazarların/,/şifreli saklanır/,/İstediğin an kaldırabilirsin/])assert.match(terms,part);
  await ui.click(/Vazgeç/,'box');assert.equal(ui.el('box').open,false);assert.equal(w.get("SELECT COUNT(*) n FROM mc_jobs WHERE actor='U2'").n,0);
  await ui.click(/2 kanala izin ver/);await ui.click(/^İzin ver$/,'box');
  assert.match(ui.text('toasts'),/2 kanala izin verildi/);assert.match(ui.text(),/Şu anda senden izin bekleyen kanal yok/);
  await w.cron(2);assert.equal(w.move('#satış').stage,'done','approval alone was enough');
  await ui.advance(20000);await ui.go('izinler');assert.match(ui.text(),/#genelDiğer yazarların izni bekleniyor\. Bitiş/);assert.match(ui.text(),/#satışBitti\. Bitiş/);
});

test('the owner starts what is ready, sees it arrive, and is told what still blocks closing Slack',async()=>{
  const w=office(),a=await w.client('U1').login(),b=await w.client('U2').login(),e=await w.client('U3').login();
  await a.allow('#genel','#satış');await b.allow('#genel','#satış');await e.allow('#genel');await w.cron(2);
  const ui=await visit(a);
  assert.match(ui.text(),/Geçişin %0’ı tamam/);await ui.click(/2 hazır kanalı başlat/);await ui.click(/Aktarımı başlat/,'box');
  for(let i=0;i<40&&w.all("SELECT 1 FROM mc_moves WHERE stage!='done'").length;i++)await ui.advance(7000);
  await ui.advance(7000);await ui.advance(7000);
  assert.equal(w.shown().length,32,'an open page is enough, no cron ran');assert.match(ui.text(),/Bütün kanallar ClickUp’ta/);
  assert.match(ui.text(),/Slack’te0mesaj/);assert.match(ui.text(),/ClickUp’ta32mesaj/);
  assert.match(ui.text(),/1 kanala henüz kimse izin vermedi/);assert.match(ui.text(),/3 kişi henüz sohbetlerini taşımadı/);
  await ui.go('kanallar');assert.match(ui.text(),/Henüz izin verilmemiş kanallar.*#gizli/);
  await ui.go('kisiler');assert.match(ui.text(),/<img src=x>/,'names stay text');await ui.click(/Hatırlat/);assert.match(ui.copied[0],/Merhaba .*“Sohbetler”/s);
  await ui.go('kayitlar');assert.match(ui.text(),/#genel Aktarım başlatıldı/);
});

test('an administrator who is not the owner is offered only what they may do',async()=>{
  const w=office({MIGRATION_ADMINS:'u1@example.org,u2@example.org',MIGRATION_OWNER:'u1@example.org'}),a=await w.client('U1').login(),b=await w.client('U2').login();
  w.users.G={email:'dis@musteri.com',cu:'9',name:'Müşteri'};w.channels.g={id:'g',type:'CHANNEL',name:'satış',visibility:'PUBLIC',members:['1','2','9']};
  w.history.C3.push(say(2,'U1','ek',{files:[file(w,'F1','x.pdf','application/pdf',png,{gone:true})]}));
  await a.allow('#satış','#gizli');await b.allow('#satış');await w.cron(1);for(const c of ['#satış','#gizli'])await a.op(c,'start');await w.cron(2);
  const boss=await visit(a),other=await visit(b);
  assert.match(boss.text(),/Senden karar bekleyenler/);assert.deepEqual([...new Set(boss.find('button',/^(Onayla|İncele)$/).map(n=>n.textContent))].sort(),['Onayla','İncele']);
  assert.doesNotMatch(other.text(),/Senden karar bekleyenler/);assert.equal(other.find('button',/^(Onayla|İncele)$/).length,0);
  await other.go('kanallar');assert.equal(other.find('button',/^(Onayla|İncele)$/).length,0);await other.click(/^#satış/);assert.match(other.text(),/Buna geçiş sorumlusu karar verir/);assert.equal(other.find('label',/harici üyeleri onayla/)[0].all().find(n=>n.tag==='input').disabled,true);
});

test('private conversations move in the background, and the page explains when the seven days are over',async()=>{
  const w=office(),a=await w.client('U1').login(),ui=await visit(a);
  await ui.go('sohbetler');assert.match(ui.text(),/Baran Koçİzni bekleniyor: Baran Koç/);
  await ui.check(/^Baran Koç/);await ui.click(/1 sohbeti taşı/);assert.match(ui.text('box'),/en çok 7 gün şifreli saklanır/);
  await ui.click(/Aktarımı başlat/,'box');await w.cron(1);await ui.advance(20000);
  assert.match(ui.text(),/İzin bekleniyor: Baran Koç/);assert.equal(w.shown().length,0);
  clock.t+=604800;await w.cron(12);
  const again=await visit(await w.client('U1').login());assert.match(again.text(),/1 sohbetin aktarımı durdu/);
  await again.go('sohbetler');assert.match(again.text(),/7 günlük aktarım iznin bitti/);
  await again.click(/^Yeniden izin ver$/);await again.check(/İzin vermeyenlerin mesajlarını/,true,'box');await again.click(/Aktarımı başlat/,'box');
  await w.cron(3);assert.equal(w.move('Baran Koç').stage,'done');assert.equal(w.shown().length,2);
});

test('single messages: the preview shows the destination, sends only what is ticked',async()=>{
  const w=office(),a=await w.client('U1').login();await (await w.client('U2').login()).api('grantDM',approval);
  const ui=await visit(a);await ui.go('sohbetler');await ui.click(/Mesaj seç/);await ui.click(/Mesajları göster/,'box');
  assert.match(ui.text('box'),/Gideceği yer: u1@example\.org, u2@example\.org/);assert.match(ui.text('box'),/merhaba/);
  await ui.check(/Ada Yılmaz/,true,'box');await ui.click(/1 mesajı gönder/,'box');
  assert.match(ui.text('box'),/Gönderildi ve doğrulandı/);assert.deepEqual(w.shown().map(m=>m.content.split('\n')[1]),['selam']);
});

test('an outage is shown and passes, an ended session leads back to the sign-in',async()=>{
  const w=office(),a=await w.client('U1').login(),ui=await visit(a),DB=w.env.DB;
  w.env.DB={...DB,batch:async()=>{throw Error('D1_ERROR: network')}};await ui.advance(30000);assert.match(ui.text(),/yeniden denenecek/);
  w.env.DB=DB;await ui.advance(30000);assert.doesNotMatch(ui.text(),/yeniden denenecek/);
  clock.t+=604800;await ui.advance(30000);assert.equal(ui.reloaded,true);
});

test('a dialog that is being closed is not opened again by an update that arrives in between',async()=>{
  const w=office(),a=await w.client('U1').login();await a.allow('#satış');await w.cron(1);const ui=await visit(a);await ui.go('kanallar');
  await ui.click(/^Başlat$/);assert.equal(ui.el('box').open,true);
  // The browser closes the dialog first and says so a moment later. The page is drawn once in between.
  ui.el('box').close();const search=ui.el('main').all().find(n=>n.tag==='input');search.value='sat';search.fire('input');await ui.settle();
  assert.equal(ui.el('box').open,false);await ui.click(/^Başlat$/);assert.equal(ui.el('box').open,true,'the next one opens as usual');
});

test('the line between the two colours stands where the migration stands',async()=>{
  const w=office(),a=await w.client('U1').login(),b=await w.client('U2').login(),e=await w.client('U3').login();
  const ui=await visit(a),line=()=>Number(ui.el('head').styles['--f']),all=()=>ui.el('main').all();
  assert.equal(line(),.95,'nothing has arrived, a strip of the other side is in sight');
  await a.allow('#genel','#satış','#gizli');await b.allow('#genel','#satış');await e.allow('#genel');await w.cron(2);await ui.advance(20000);
  await a.op('#genel','start');await w.cron(1);await ui.advance(20000);
  const moved=w.shown().length,total=33;assert.ok(moved>=30&&moved<total);assert.ok(Math.abs(line()-(1-moved/total))<.01,line()+' for '+moved+' of '+total);
  const stage=all().find(n=>n.attributes.class==='stage');assert.equal(Number(stage.styles['--f']),line(),'the page and its header agree');
  assert.equal(all().filter(n=>n.attributes.class==='party').length,0);
  for(const c of ['#satış','#gizli'])await a.op(c,'start');await w.cron(3);await ui.advance(20000);
  assert.match(ui.text(),/Bütün kanallar ClickUp’ta/);assert.ok(line()<0,'no strip of the old colour is left');assert.equal(all().filter(n=>n.attributes.class==='party').length,1);
  assert.equal(all().find(n=>n.attributes.class==='tile'&&n.attributes['data-s']==='done').textContent,'3Bitti');
});

test('channels that only have permissions under earlier terms say so, and everyone finds the ones they can allow again',async()=>{
  const w=office(),a=await w.client('U1').login(),b=await w.client('U2').login();for(const [id,name] of [['C5','ekip'],['C6','plan']]){w.slack[id]={id,name,priv:true,members:['U2']};w.history[id]=[say(1,'U2',name)]}
  await a.allow('#genel','#satış','#gizli');await b.allow('#genel','#satış','#ekip','#plan');await (await w.client('U3').login()).allow('#genel');await age(w);clock.t+=60;w.history.C2.push({ts:Math.floor(clock.t)+'.000100',user:'U1',text:'sonra'});await w.cron(1);
  const ui=await visit(a);assert.match(ui.text(),/Kanallar izin bekliyor5 kanal bir üyesinin iznini bekliyor\./);assert.equal(ui.find('button',/^3 kanala izin ver$/).length,2,'at the top and among the own steps');await ui.click(/^3 kanala izin ver$/);
  // The other two are private channels of someone else.
  assert.match(ui.text('box'),/3 kanala izin ver.*#genel, #gizli, #satış.*7 gün/);assert.doesNotMatch(ui.text('box'),/ekip|plan/);await ui.click(/^Vazgeç$/,'box');
  await ui.go('kanallar');await ui.click(/^3 kanala izin ver$/);await ui.click(/^İzin ver$/,'box');assert.match(ui.text('toasts'),/3 kanala izin verildi/);
  await w.cron(1);await ui.advance(20000);assert.deepEqual(['#genel','#satış','#gizli'].map(l=>w.move(l).code),['ready','ready','ready']);assert.equal(w.move('#satış').stats.left,3);
  assert.match(ui.text(),/#ekipBu kanalın izni eski koşullarla verilmiş, onaydan sonra yazılanları kapsamıyor\. Bir üye iznini yenileyince sürer\./);assert.equal(ui.find('button',/kanala izin ver$/).length,0);
  await ui.click(/^Kanala izin ver$/);assert.equal(ui.el('box').open,false);assert.match(ui.text('toasts'),/#ekip kanalına erişimin yok\. Bir üyesinin izin vermesi gerekiyor/);
  // The owner sees who can help, and Baran is asked on his own page.
  await ui.go('kisiler');const row=ui.find('tr',/Baran Koç/)[0];assert.match(row.textContent,/2 kanal bekliyor/);row.all().find(n=>n.tag==='button'&&n.textContent==='Hatırlat').fire('click');await ui.settle();assert.match(ui.copied.at(-1),/Şu kanallara izin ver: #ekip, #plan\./);
  const his=await visit(b);assert.match(his.text(),/2 kanal senin iznini bekliyor: #ekip, #plan/);await his.go('izinler');assert.match(his.text(),/#ekipKanalın okunması için senin veya başka bir üyesinin izni gerekiyor/);
  assert.match(his.text(),/#ekipEski koşullarla verildi\. Yeni mesajları kapsaması için yenile\. Bir üyenin iznini yenilemesi bekleniyor\. Bitiş/);
  his.find('li',/^#ekipEski/)[0].all().find(n=>n.tag==='button'&&n.textContent==='Yenile').fire('click');await his.settle();assert.match(his.text('box'),/#ekip için izin ver/);await his.click(/^İzin ver$/,'box');
  await w.cron(1);assert.deepEqual(['#ekip','#plan'].map(l=>w.move(l).code),['ready','reader']);await his.advance(20000);await his.go('ozet');assert.match(his.text(),/1 kanal senin iznini bekliyor: #plan/);
});

test('channels deleted in ClickUp are pointed out, and one button moves them again',async()=>{
  const w=office(),a=await w.client('U1').login(),b=await w.client('U2').login(),e=await w.client('U3').login();
  await a.allow('#genel','#satış','#gizli');await b.allow('#genel','#satış');await e.allow('#genel');await w.cron(2);for(const c of ['#genel','#satış','#gizli'])await a.op(c,'start');await w.cron(3);assert.equal(w.shown().length,33);
  const ui=await visit(a);assert.match(ui.text(),/Bütün kanallar ClickUp’ta/);
  for(const name of ['genel','satış']){const c=Object.values(w.channels).find(c=>c.name===name);delete w.channels[c.id];for(const m of w.shown())if(m.channel===c.id)delete w.messages[m.id]}
  await ui.advance(2000);assert.match(ui.text(),/Senden karar bekleyenler.*#genelClickUp’taki kanalı silinmiş\. Baştan taşı veya kapsam dışına al\./,'the open page notices by itself');
  assert.doesNotMatch(ui.text(),/Bütün kanallar ClickUp’ta/);assert.match(ui.text(),/ClickUp’ta1mesaj/,'what was in the deleted channels no longer counts as arrived');
  await ui.click(/^Silinen 2 kanalı baştan taşı$/);assert.match(ui.text('box'),/#genel, #satış.*Kanal yoksa açılır.*Süresi dolanlar yeniden istenir/);await ui.click(/Vazgeç/,'box');await w.cron(1);assert.equal(w.shown().length,1);
  await ui.go('kanallar');await ui.click(/^#genel/);assert.match(ui.text(),/ClickUp hedefiSilinmiş/);assert.equal(ui.find('button',/Hedefi seç|Geçmişi yeniden tara/).length,0,'only two ways to go');assert.equal(ui.find('button',/^Kapsam dışına al$/).length,1);
  await ui.click(/^Silinen 2 kanalı baştan taşı$/);await ui.click(/^Baştan taşı$/,'box');assert.match(ui.text('toasts'),/2 kanal baştan taşınıyor/);
  for(let i=0;i<40&&w.all("SELECT 1 FROM mc_moves WHERE stage!='done'").length;i++)await ui.advance(7000);
  assert.equal(w.shown().length,33);await ui.advance(7000);await ui.go('ozet');assert.match(ui.text(),/Bütün kanallar ClickUp’ta/);
  // A channel that is still there gets a warning, and the button waits for a deliberate answer.
  await ui.go('kanallar');await ui.click(/^#genel/);await ui.click(/^#gizli/);await ui.click(/^Baştan taşı$/);
  assert.match(ui.text('box'),/#gizli baştan taşınsın mı\?.*duruyor ve içinde mesaj var\. Önce onu ClickUp’ta sil/);const go=()=>ui.find('button',/^Baştan taşı$/,'box')[0];assert.equal(go().disabled,true);
  await ui.check(/Yine de her şeyi/,true,'box');assert.equal(go().disabled,false);await ui.click(/^Baştan taşı$/,'box');assert.match(ui.text('toasts'),/Baştan taşınıyor/);await w.cron(2);assert.equal(w.shown().length,34);
});

test('an employee can start over with the archive of a former colleague, not with a shared conversation',async()=>{
  const w=office();w.slack.D9={id:'D9',members:['U2','UX']};w.history.D9=[say(1,'UX','eski'),say(2,'U2','not')];
  const b=await w.client('U2').login(true),ui=await visit(b);await ui.go('sohbetler');await ui.click(/Görünenleri seç/);await ui.click(/2 sohbeti taşı/);await ui.check(/İzin vermeyenlerin mesajlarını/,true,'box');await ui.click(/Aktarımı başlat/,'box');
  await w.cron(2);await ui.advance(20000);assert.equal(w.shown().length,4);assert.equal(ui.find('button',/^Yeni mesajları al$/).length,2);assert.equal(ui.find('button',/^Baştan taşı$/).length,1);
  const c=Object.values(w.channels).find(c=>c.type==='CHANNEL');delete w.channels[c.id];
  await ui.click(/^Baştan taşı$/);assert.match(ui.text('box'),/Cem sohbeti baştan taşınsın mı\?.*yalnızca senin göreceğin yeni bir arşiv kanalına/);assert.doesNotMatch(ui.text('box'),/bildirimi/);await ui.click(/^Baştan taşı$/,'box');await w.cron(2);
  assert.equal(w.shown().length,6);assert.equal(w.log.filter(r=>r.path.endsWith('/channels')&&r.method==='POST').length,2);
});

test('whoever does not like motion stops it once and for all on this device',async()=>{
  const w=office(),a=await w.client('U1').login();let ui=await visit(a);const still=()=>'data-still' in ui.page.attributes;
  assert.equal(still(),false);await ui.click(/^Hareketi durdur$/,'motion');assert.equal(still(),true);
  ui=await visit(a);assert.equal(still(),true);await ui.click(/^Hareketi başlat$/,'motion');assert.equal(still(),false);
  ui=await visit(a);assert.equal(still(),false);
});

test('every state has its own colour, sign and words, and all of them can be read',()=>{
  const css=read('src/ui/style.css'),js=read('src/ui/crossing.js'),named=Object.fromEntries([...css.matchAll(/--([a-z]+):(#[0-9a-f]{6})/g)].map(m=>[m[1],m[2]]));
  const light=h=>{const [r,g,b]=h.slice(1).match(/../g).map(x=>parseInt(x,16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);return .2126*r+.7152*g+.0722*b};
  const long=c=>c.length===4?'#'+[...c.slice(1)].map(x=>x+x).join(''):c,ratio=(a,b)=>{const [x,y]=[light(long(a)),light(long(b))].sort((p,q)=>q-p);return (x+.05)/(y+.05)};
  const states=new Set([...js.matchAll(/say\('([a-z]+)'/g)].map(m=>m[1])),words=new Set([...js.match(/legendText=\(\)=>\(\{[\s\S]*?\}\)/)[0].matchAll(/([a-z]+):T\(/g)].map(m=>m[1]));
  assert.deepEqual([...states].sort(),[...words].sort());assert.equal(states.size,10);
  const signs=new Set();
  for(const s of states){
    if(s==='out')continue;   // hollow, the default
    const rule=css.match(new RegExp('^\\[data-s='+s+'\\]\\{(.*)\\}$','m'))?.[1];assert.ok(rule,s+' has a rule');
    const v=Object.fromEntries(rule.split(';').map(x=>x.split(/:(.*)/s).slice(0,2)));
    assert.ok(ratio(v['--d'],v['--t'])>=4.5,s+' text on its light ground');
    const flat=v['--c'].startsWith('#')?v['--c']:named[v['--c'].match(/^var\(--([a-z]+)\)$/)?.[1]];
    if(flat)assert.ok(ratio(v['--o'],flat)>=4.5,s+' sign on its colour');
    signs.add(v['--g']);assert.ok(css.includes(v['--g'].slice(4,-1)+':url('),s+' has a sign');
  }
  assert.equal(signs.size,9);
  for(const ground of ['aubergine','berry','magenta','violet','azure'])assert.ok(ratio('#fff',named[ground])>=4.5,'white text on '+ground);
});

test('the page has no inline styles, no markup from strings and nothing left to fill in',async()=>{
  const w=office(),{html,script}=await visit(w.client('U1')),r=await w.client('U1').request('/');
  assert.doesNotMatch(html,/\{\{[a-z]+\}\}/);assert.doesNotMatch(script,/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(/);
  assert.doesNotMatch(html.replace(script,''),/\sstyle="|\son[a-z]+="/);
  assert.doesNotMatch(html,/https?:\/\/(?!github\.com\/Dicotype|www\.w3\.org)[a-z0-9.-]+\.(?:com|org|net|io)\/[^"'\s]*\.(?:css|js|woff2?)/,'nothing is loaded from elsewhere');
  const csp=r.headers.get('content-security-policy');for(const part of ["default-src 'none'","font-src data:","connect-src 'self'","base-uri 'none'","frame-ancestors 'none'"])assert.ok(csp.includes(part),part);
});

// preview.html would silently drift from the product if its sample answers had another shape.
test('the sample company answers like the Worker',async()=>{
  const w=office({MIGRATION_ADMINS:'u1@example.org'});
  w.history.C1.push(say(40,'U1','dosya',{files:[file(w,'F1','x.pdf','application/pdf',png,{gone:true})]}));
  const a=await w.client('U1').login(true),b=await w.client('U2').login();
  w.slack.C8={id:'C8',name:'açık',members:['U1']};w.slack.C9={id:'C9',name:'ortak-gizli',priv:true,members:['U2']};
  await a.allow('#genel','#satış','#gizli');await b.allow('#satış');await b.api('shareIndex',{approved:true});
  await w.cron(2);await a.op('#satış','start');await a.op('#genel','options',{archive:true});await a.op('#genel','start');
  await a.api('moveDMs',{...approval,sources:(await a.dms()).filter(x=>x.entry.id==='D1')});await w.cron(3);
  w.history.D1.push(say(9,'U1','ek',{files:[file(w,'F2','plan.pdf','application/pdf',png)]}));
  const D1=(await a.dms()).find(x=>x.entry.id==='D1'),genel=w.move('#genel').id;
  const page={};new Function('globalThis',read('src/ui/demo.js'))(page);
  const demo=(action,more)=>page.demo.answer({action,...more},'tr'),sample=demo('board').channels.find(m=>m.stats.fix).id;
  const paths=(x,at='')=>Array.isArray(x)?x.flatMap(v=>paths(v,at+'[]')):x&&typeof x==='object'?Object.entries(x).flatMap(([k,v])=>[at+'.'+k,...paths(v,at+'.'+k)]):[];
  const same=(name,real,mine)=>{
    const clean=p=>[...new Set(paths(p))].filter(k=>!/\.(why|opts|people)\./.test(k)).sort(),{http,...answer}=real;
    assert.equal(answer.error,undefined,name+' '+answer.error);
    const missing=clean(answer).filter(k=>!clean(mine).includes(k)),extra=clean(mine).filter(k=>!clean(answer).includes(k));
    // A list that happens to be empty on one side says nothing about its items.
    const open=(k,other)=>{
      const seen=clean(other);
      for(let i=k.indexOf('[]');i>=0;i=k.indexOf('[]',i+2))if((!i||seen.includes(k.slice(0,i)))&&!seen.some(o=>o.startsWith(k.slice(0,i)+'[]')))return true;
      return false;
    };
    assert.deepEqual([missing.filter(k=>!open(k,mine)),extra.filter(k=>!open(k,answer))],[[],[]],name);
  };
  same('status',await a.api('status'),demo('status'));same('board',await a.api('board'),{...demo('board'),needs:[{entry:{id:'',label:'',channel:true,private:true,archived:true,shared:true},proof:'',n:1}],dms:(page.demo.show('staff',2),demo('board').dms),dm:demo('board').dm,index:null});
  page.demo.show('owner',2);
  for(const action of ['people','events','coverage','channels','listDMs'])same(action,await a.api(action),demo(action));
  same('issues',await a.api('issues',{id:genel}),demo('issues',{id:sample}));same('targets',await a.api('targets',{id:genel}),demo('targets'));same('place',await a.api('place',{id:genel}),demo('place',{id:sample}));assert.deepEqual(Object.keys(demo('lost')),['board']);
  same('preview',await a.api('preview',{source:D1,remaining:'all'}),demo('preview',{source:demo('listDMs').sources[1],remaining:'all'}));
});
