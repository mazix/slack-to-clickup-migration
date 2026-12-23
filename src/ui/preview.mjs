// preview.html: the real interface with sample data, plus the brand editor. Opens from disk, needs no network.
const scripts=['kit','crossing','staff','admin','app'];
const once=(text,from,to)=>{
  const out=text.replace(from,()=>to);
  if(out===text)throw Error('preview: nothing to replace for '+from);
  return out;
};
export function preview(worker,read){
  const ui=name=>read('ui/'+name).trimEnd(),config=read('config.js');
  const brand=JSON.parse(config.match(/^export const defaults=(\{.*\});$/m)[1]),version=config.match(/version='([^']+)'/)[1],consent=read('grants.js').match(/consentVersion='([^']+)'/)[1];
  const picture=name=>'data:image/svg+xml;base64,'+Buffer.from(ui(name)).toString('base64');
  let script=scripts.map(name=>ui(name+'.js')).join('\n\n');
  script=once(script,/^const send=.*$/m,'const send=globalThis.demo;');
  script+=`
globalThis.demo.restart=()=>{beat++;Object.assign(S,{me:null,board:null,dms:null,channels:null,people:null,events:null,coverage:null,tab:'',find:{},box:null,cheered:false});S.open.clear();S.pick.clear();trail.length=0;try{history.replaceState(null,'',location.pathname)}catch{location.hash=''}boot()};
// Inside a frame of another page a link to #… would leave the preview, setting the address does not.
addEventListener('click',e=>{const a=e.target.closest?.('a[href^="#"]');if(a){e.preventDefault();location.hash=a.getAttribute('href')}});`;
  const values={lang:'tr',style:ui('style.css')+'\n'+ui('studio.css'),fonts:ui('fonts.css'),script,version,consent,name:brand.name,domain:'example.org',accent:brand.color,ink:'#fff',color:brand.color,
    logo:'hidden',alt:'',own:'data-own',icon:'data:,',slacklogo:picture('slack.svg'),clicklogo:picture('clickup.svg'),
    code:worker.replace(/&/g,'&amp;').replace(/</g,'&lt;')};
  const fill=(text,depth=0)=>text.replace(/\{\{([a-z]+)\}\}/g,(all,k)=>k in values?depth<1&&k!=='code'?fill(values[k],depth+1):values[k]:all);
  let html=once(ui('index.html'),'<meta charset="utf-8">',`<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; connect-src 'none'">`);
  html=html.replaceAll(' nonce="{{nonce}}"','');
  html=once(html,'<title>','<title>Demo · ');
  html=once(html,'<body>','<body>\n'+ui('studio.html'));
  html=once(html,'<script type="module">','<script>\n'+ui('demo.js')+'\n</script>\n<script type="module">');
  html=once(html,'</body>','<script type="module">\n'+ui('studio.js')+'\n</script>\n</body>');
  return fill(html)+'\n';
}
