// Joins src/ into the two files people actually use: worker.js (paste or deploy) and preview.html
// (opens offline with sample data). No packages needed. "node build.mjs --check" verifies both.
import {readFileSync,writeFileSync} from 'node:fs';
const read=name=>readFileSync(new URL('src/'+name,import.meta.url),'utf8');
const order=['core','http','config','store','session','emoji','content','files','deliver','directory','grants','sources','moves','again','dm','board','page','index'];
const literal=text=>'`'+text.replace(/\\/g,'\\\\').replace(/`/g,'\\`').replace(/\$\{/g,'\\${')+'`';

function bundle(){
  const seen=new Map(),parts=[];
  for(const name of order){
    let code=read(name+'.js');
    for(const [,list,from] of code.matchAll(/^import \{([^}]*)\} from '\.\/([a-z]+)\.js';$/gm)){
      if(order.indexOf(from)<0)throw Error(name+': unknown module '+from);
      for(const id of list.split(',').map(x=>x.trim()).filter(Boolean)){
        if(/\sas\s/.test(id))throw Error(name+': renamed import '+id);
        if(!new RegExp('^export (?:async )?(?:function|class|const|let) '+id+'\\b|^export const [^;]*\\b'+id+'=','m').test(read(from+'.js')))throw Error(name+': '+from+' does not export '+id);
        if(code.split(new RegExp('\\b'+id.replace('$','\\$')+'\\b')).length<3)throw Error(name+': unused import '+id);
      }
    }
    code=code.replace(/^import \{[^}]*\} from '\.\/[a-z]+\.js';\n/gm,'');
    if(/^import /m.test(code))throw Error(name+': unsupported import');
    if(name!=='index')code=code.replace(/^export /gm,'');
    for(const [,id] of code.matchAll(/^(?:async )?(?:function|class|const|let) ([A-Za-z_$][\w$]*)/gm)){
      if(seen.has(id))throw Error('"'+id+'" is defined in both '+seen.get(id)+' and '+name);
      seen.set(id,name);
    }
    code=code.replace(/FILE\('([^']+)'\)/g,(all,file)=>literal(read(file).trimEnd()));
    parts.push('// ── '+name+' '+'─'.repeat(Math.max(3,70-name.length))+'\n'+code.trim());
  }
  const version=read('config.js').match(/version='([^']+)'/)[1];
  return '// Slack → ClickUp Migration Center • Cloudflare Worker (ES module) • '+version+'\n// Built from src/ by build.mjs. Change the sources, not this file.\n\n'+parts.join('\n\n')+'\n';
}
const worker=bundle();
const out={'worker.js':worker};
try{
  const {preview}=await import('./src/ui/preview.mjs');
  out['preview.html']=preview(worker,read);
}catch(e){if(e.code!=='ERR_MODULE_NOT_FOUND')throw e;console.warn('preview skipped')}
let stale=false;
for(const [name,text] of Object.entries(out)){
  const file=new URL(name,import.meta.url);
  let old='';try{old=readFileSync(file,'utf8')}catch{}
  if(old===text)continue;
  if(process.argv.includes('--check')){stale=true;console.error(name+' is out of date. Run: node build.mjs')}
  else{writeFileSync(file,text);console.log(name+' · '+(text.length/1024).toFixed(0)+' KB')}
}
process.exitCode=stale?1:0;
