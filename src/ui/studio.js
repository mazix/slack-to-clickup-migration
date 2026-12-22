{
  const $=id=>document.getElementById(id),root=document.documentElement,brand={name:'',color:$('brandHex').value,logo:''};
  const say=(text,bad)=>{$('brandNote').textContent=text;$('brandNote').className=bad?'lost':'hint'};
  // Same rule as the Worker: dark or white label, whichever is readable on the colour.
  const labelOn=c=>{const l=c.slice(1).match(/../g).map(v=>Number.parseInt(v,16)/255).map(v=>v<0.04045?v/12.92:((v+.055)/1.055)**2.4);return l[0]*.2126+l[1]*.7152+l[2]*.0722>.179?'#11142b':'#fff'};
  function show(){
    root.style.setProperty('--accent',brand.color);root.style.setProperty('--on',labelOn(brand.color));
    document.querySelector('.brand strong').textContent=brand.name||'Migration Center';
    document.querySelector('.brand span').hidden=!brand.name;
    const logo=$('companyLogo');
    if(brand.logo)logo.src=brand.logo;
    logo.hidden=!brand.logo;
  }
  const source=$('code').value;
  function build(){
    const line=source.match(/^const defaults=(\{.*\});$/m),values={...JSON.parse(line[1]),color:brand.color,logo:brand.logo,...(brand.name?{name:brand.name}:{})};
    return source.replace(line[0],()=>'const defaults='+JSON.stringify(values)+';');
  }
  const changed=()=>{show();$('code').value=build()};
  $('brandOpen').onclick=()=>$('brandBox').showModal();
  $('brandClose').onclick=()=>$('brandBox').close();
  $('brandName').oninput=e=>{brand.name=e.target.value.replace(/[\x00-\x1f\x7f]/g,' ').trim();changed()};
  $('brandColor').oninput=e=>{brand.color=$('brandHex').value=e.target.value;changed()};
  $('brandHex').oninput=e=>{if(/^#[a-f0-9]{6}$/i.test(e.target.value)){brand.color=$('brandColor').value=e.target.value;changed()}};
  $('brandLogo').onchange=e=>{
    const file=e.target.files[0];
    if(!file)return;
    if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>140*1024){e.target.value='';say('PNG, JPEG veya WebP biçiminde, en fazla 140 KB bir dosya seç.',true);return}
    const reader=new FileReader();
    reader.onload=()=>{brand.logo=reader.result;say('');changed()};
    reader.readAsDataURL(file);
  };
  $('codeCopy').onclick=async()=>{
    try{await navigator.clipboard.writeText(build());say('Kod kopyalandı.')}
    catch{$('code').closest('details').open=true;$('code').select();say('Tarayıcı kopyalamaya izin vermedi. Aşağıdaki seçili metni kopyala.',true)}
  };
  $('codeSave').onclick=()=>{
    const a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob([build()],{type:'text/javascript'}));a.download='worker.js';a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),60000);say('worker.js indirildi. Logolu dosyayı herkese açık depoya ekleme.');
  };
  const views={login:['staff',0],staff:['staff',2],owner:['owner',2]};
  for(const b of document.querySelectorAll('[data-view]'))b.onclick=()=>{
    for(const x of document.querySelectorAll('[data-view]'))x.setAttribute('aria-pressed',String(x===b));
    globalThis.demo.show(...views[b.dataset.view]);globalThis.demo.restart();
  };
}
