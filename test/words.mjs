// Reads the texts out of the sources: which strings stand in T(turkish, english), and which stand alone.
import {readFileSync,readdirSync} from 'node:fs';

const root=new URL('../src/',import.meta.url);
export const files=[...readdirSync(root).filter(f=>/\.js$/.test(f)&&f!=='emoji.js'),...readdirSync(new URL('ui/',root)).filter(f=>/\.js$/.test(f)).map(f=>'ui/'+f)];

// A tokenizer just good enough for this code base: strings, templates, regular expressions, comments, brackets.
export function texts(name){
  const code=readFileSync(new URL(name,root),'utf8'),pairs=[],alone=[],stack=[];
  let i=0,last='';
  const line=()=>code.slice(0,i).split('\n').length;
  const note=text=>{
    const pair=stack.findLast(f=>f.name==='T');
    if(pair)(pair.sides[pair.arg]??=[]).push(text);else alone.push({text,at:name+':'+line(),inside:stack.map(f=>f.name).filter(Boolean)});
  };
  const word=x=>{const pair=stack.findLast(f=>f.name==='T');if(pair)(pair.names[pair.arg]??=new Set()).add(x)};
  while(i<code.length){
    const c=code[i],two=code.slice(i,i+2);
    if(two==='//'){i=code.indexOf('\n',i);if(i<0)break;continue}
    if(two==='/*'){i=code.indexOf('*/',i)+2;continue}
    if(c==="'"||c==='"'){
      let j=i+1,text='';
      for(;code[j]!==c;j++)if(code[j]==='\\'){text+=code[j+1]==='n'?'\n':code[j+1];j++}else text+=code[j];
      note(text);i=j+1;last='x';continue;
    }
    if(c==='`'||c==='}'&&stack.at(-1)?.name==='${'){
      if(c==='}')stack.pop();
      let j=i+1,text='';
      for(;code[j]!=='`'&&code.slice(j,j+2)!=='${';j++)if(code[j]==='\\')text+=code[++j];else text+=code[j];
      if(text)note(text);
      if(code[j]==='`'){i=j+1;last='x'}else{stack.push({name:'${'});i=j+2;last='('}
      continue;
    }
    if(c==='/'&&/[(,=:[!&|?{};>+\n]|^$/.test(last)){
      let j=i+1,set=false;
      for(;set||code[j]!=='/';j++)if(code[j]==='\\')j++;else if(code[j]==='[')set=true;else if(code[j]===']')set=false;
      i=j+1;while(/[a-z]/.test(code[i]))i++;
      last='x';continue;
    }
    const id=code.slice(i).match(/^[A-Za-z_$][\w$]*/)?.[0];
    if(id){
      if(last!=='.')word(id);
      i+=id.length;
      if(code[i]==='('){stack.push({name:id,arg:0,sides:[],names:[],at:name+':'+line()});i++;last='(';continue}
      last=/^(return|typeof|case|of|in)$/.test(id)?'(':'x';continue;
    }
    if('([{'.includes(c))stack.push({name:'',arg:0,sides:[],names:[]});
    if(')]}'.includes(c)){const f=stack.pop();if(f?.name==='T')pairs.push({at:f.at,count:f.arg+1,tr:(f.sides[0]||[]).join(' '),en:(f.sides[1]||[]).join(' '),names:[0,1].map(k=>[...f.names[k]||[]])})}
    if(c===','&&stack.length)stack.at(-1).arg++;
    if(!/\s/.test(c))last=c;
    i++;
  }
  return {pairs,alone};
}
export const wordsIn=text=>(text.replaceAll('İ','i').toLowerCase().match(/\p{L}+/gu)||[]).filter(w=>w.length>2);
const all=files.map(texts),english=new Set(all.flatMap(f=>f.pairs.flatMap(p=>wordsIn(p.en))));
// Words that only ever occur on the Turkish side. Finding one in an English page means something was left behind.
export const turkish=new Set(all.flatMap(f=>f.pairs.flatMap(p=>wordsIn(p.tr))).filter(w=>!english.has(w)));
export const leftovers=text=>[...new Set(wordsIn(text).filter(w=>turkish.has(w)||/[çğıöşü]/.test(w)))];
