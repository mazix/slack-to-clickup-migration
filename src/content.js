// Turns one Slack message into what ClickUp will receive. Nothing is filtered by content:
// keys, card numbers and serials travel exactly as they were written.
import {check,stamp,slackUID,cleanName,slackDate} from './core.js';
import {emojify} from './emoji.js';

export const fileLimit=10;
export const maxFileBytes=500*1024*1024;
export const textLimit=39000;
const inlineTypes=new Set(['image/png','image/jpeg','image/gif','image/webp']);
export const canRead='Slack’te User Token Scopes bölümüne files:read ekle. Çıkış yapıp Slack’i yeniden bağla.';

// --- Slack text -----------------------------------------------------------
const entity=s=>s.replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&');
const linkText=(url,label)=>{
  const bare=x=>x.replace(/^(https?:\/\/|mailto:|tel:)/i,'').replace(/\/$/,'');
  if(!label||bare(label)===bare(url))return /^(mailto|tel):/i.test(url)?label||bare(url):url;
  return label+' ('+url+')';
};
// Slack hides the names of private channels from non-members, so an unknown one stays unnamed.
const channelRef=name=>name?'#'+name.replace(/^#/,''):'#özel-kanal';
function token(x,people){
  const cut=x.indexOf('|'),head=cut<0?x:x.slice(0,cut),label=cut<0?'':x.slice(cut+1);
  if(head[0]==='@')return '@'+(people[head.slice(1)]||label||head.slice(1));
  if(head[0]==='#')return channelRef(people[head.slice(1)]||label);
  if(head[0]==='!'){
    if(/^!(here|channel|everyone)$/.test(head))return '@'+head.slice(1);
    return label||head.slice(1).split('^')[0];
  }
  return linkText(head,label);
}
export function slackText(raw,people={}){
  return String(raw||'').split(/(```[\s\S]*?```|`[^`\n]+`)/).map((part,i)=>{
    const t=part.replace(/<([^<>]+)>/g,(all,x)=>token(x,people));
    return entity(i%2?t:emojify(t));
  }).join('').trim();
}

// Rich text keeps the author's characters apart from mentions and emoji, so it is preferred over "text".
const marks=[['code','`'],['strike','~'],['italic','_'],['bold','*']];
function styled(text,style){
  if(!style||!text.trim())return text;
  const [,before,core,after]=text.match(/^(\s*)([\s\S]*?)(\s*)$/);
  let out=core;
  for(const [name,mark] of marks)if(style[name])out=mark+out+mark;
  return before+out+after;
}
function inline(e,people){
  switch(e?.type){
    case 'text':return styled(String(e.text??''),e.style);
    case 'link':return linkText(String(e.url||''),e.text||'');
    case 'emoji':{
      if(typeof e.unicode==='string'&&/^[0-9a-f]+(-[0-9a-f]+)*$/i.test(e.unicode))return String.fromCodePoint(...e.unicode.split('-').map(h=>parseInt(h,16)));
      return emojify(':'+e.name+':');
    }
    case 'user':return '@'+(people[e.user_id]||e.user_id);
    case 'channel':return channelRef(people[e.channel_id]);
    case 'usergroup':return '@'+(people[e.usergroup_id]||e.usergroup_id);
    case 'broadcast':return '@'+(e.range||'channel');
    case 'date':return e.fallback||slackDate(e.timestamp);
    case 'color':return e.value||'';
    default:return typeof e?.text==='string'?e.text:'';
  }
}
const joined=(list,people)=>(list||[]).map(e=>inline(e,people)).join('');
function richText(block,people){
  const out=[],numbers=[];
  for(const part of block.elements||[]){
    if(part.type==='rich_text_list'){
      const depth=part.indent||0;
      numbers.length=depth+1;
      let n=part.style==='ordered'?(part.offset??numbers[depth]??0):0;
      for(const row of part.elements||[])out.push('  '.repeat(depth)+(part.style==='ordered'?++n+'. ':'• ')+joined(row.elements,people));
      if(part.style==='ordered')numbers[depth]=n;
      continue;
    }
    numbers.length=0;
    const text=joined(part.elements,people);
    if(part.type==='rich_text_preformatted')out.push('```\n'+text.replace(/\n$/,'')+'\n```');
    else if(part.type==='rich_text_quote')out.push(text.replace(/\n$/,'').split('\n').map(l=>'> '+l).join('\n'));
    else out.push(text.replace(/\n$/,''));
  }
  return out.join('\n');
}
// Cards written by apps: headers, sections, fields, context, images and tables.
function cardText(blocks,people){
  const out=[];
  const say=t=>t&&out.push(slackText(t.text??t,people));
  for(const b of blocks||[]){
    if(b.type==='rich_text')out.push(richText(b,people));
    else if(b.type==='image')out.push(linkText(String(b.image_url||b.slack_file?.url||''),b.title?.text||b.alt_text||''));
    else if(b.type==='context')out.push((b.elements||[]).map(e=>slackText(e.text||e.alt_text||'',people)).filter(Boolean).join(' '));
    else if(b.type==='table')out.push((b.rows||[]).map(r=>r.map(c=>c.type==='rich_text'?richText(c,people):slackText(c.text,people)).join(' | ')).join('\n'));
    else{say(b.text);for(const f of b.fields||[])say(f)}
  }
  return out.filter(x=>x.trim()).join('\n');
}
function humanText(m,people){
  const rich=(m.blocks||[]).filter(b=>b.type==='rich_text');
  if(rich.length){
    const text=rich.map(b=>richText(b,people)).join('\n').trim();
    if(text)return text;
  }
  return slackText(m.text,people)||cardText(m.blocks,people).trim();
}

// --- Files ----------------------------------------------------------------
export function localFile(f){
  return f&&/^F[A-Z0-9]+$/.test(f.id)&&!f.is_external&&f.mode!=='external'&&
    f.filetype!=='remote'&&!f.external_url&&!f.is_tombstoned&&f.mode!=='tombstone'&&f.mode!=='hidden_by_limit';
}
export function fileMime(f){
  const m=String(f.mimetype||'').split(';')[0].trim().toLowerCase();
  if(m==='image/jpg'||m==='image/pjpeg')return 'image/jpeg';
  return /^[a-z0-9][a-z0-9.+_-]{0,100}\/[a-z0-9][a-z0-9.+_-]{0,160}$/.test(m)?m:'application/octet-stream';
}
export function fileName(f){
  const raw=String(f.name||f.title||f.id);
  const label=raw.replace(/[\x00-\x1f\x7f"\\/\u202a-\u202e\u2066-\u2069]/g,'_').trim();
  return label&&label!=='.'&&label!=='..'?label:'dosya-'+f.id;
}
// files: will be uploaded · links: live elsewhere (Drive, OneDrive) · lost: cannot be moved, with the reason
function attachments(list){
  const files=[],links=[],lost=[],seen=new Set();
  for(const f of list){
    if(!f||seen.has(f.id))continue;
    seen.add(f.id);
    const name=fileName(f);
    if(f.mode==='tombstone'||f.is_tombstoned){lost.push({name:'Silinmiş dosya',why:'gone'});continue}
    if(f.mode==='hidden_by_limit'){lost.push({name:'Slack planının gizlediği dosya',why:'limit'});continue}
    if(!localFile(f)){
      const url=f.external_url||f.url_private||f.permalink;
      if(url)links.push('🔗 '+linkText(String(url),f.title||f.name||''));else lost.push({name,why:'access'});
      continue;
    }
    const size=Number(f.size),pending=f.file_access==='check_file_info';
    if(!pending&&(f.size==null||f.size===''||!Number.isSafeInteger(size)||size<0)){lost.push({name,why:'access'});continue}
    if(size>maxFileBytes){lost.push({name,why:'big'});continue}
    const mime=fileMime(f);
    files.push({id:f.id,name,size:pending?-1:size,mime,updated:f.updated||f.timestamp||0,
      inline:inlineTypes.has(mime)&&size!==0,legacy:inlineTypes.has(f.mimetype)&&size>0});
  }
  return {files,links,lost};
}

// --- Forwarded messages, app cards and link previews ----------------------
function quoted(a,people){
  // Slack asks the sender whether a private message may be shown. Undecided means hidden from others.
  if(a.private_channel_prompt)return a.from_url?'↪ '+a.from_url:'';
  const inner=(a.message_blocks||[]).flatMap(x=>x.message?.blocks||[]);
  const text=humanText({blocks:inner,text:a.text},people)||slackText(a.fallback,people);
  const who=people[a.author_id]||cleanName(a.author_name||a.author_subname);
  const head='↪ '+['İletilen mesaj',who,stamp(String(a.ts))?slackDate(a.ts)+' TSİ':''].filter(Boolean).join(' · ');
  return [head,...text.split('\n').filter((l,i,all)=>l||all.length>1).map(l=>'> '+l)].join('\n');
}
function appCard(a,people){
  const lines=[a.pretext,a.author_name,a.title&&a.title_link?linkText(String(a.title_link),slackText(a.title,people)):a.title,a.text]
    .filter(Boolean).map((t,i)=>i===2&&a.title_link?t:slackText(t,people));
  for(const f of a.fields||[])lines.push([slackText(f.title,people),slackText(f.value,people)].filter(Boolean).join(': '));
  const body=cardText(a.blocks,people);
  if(body)lines.push(body);
  if(a.image_url)lines.push(String(a.image_url));
  return lines.filter(Boolean).join('\n')||slackText(a.fallback,people);
}
const shared=a=>a.is_share||a.is_msg_unfurl||a.is_reply_unfurl;

// --- Message kinds --------------------------------------------------------
// Slack's own notices about the conversation. Everything else is either moved or reported.
const notices=/^(channel|group)_(archive|unarchive|join|leave|name|purpose|topic|convert_to_private|convert_to_public|posting_permissions)$|^(pinned_item|unpinned_item|reminder_add|message_changed|message_deleted|message_replied|ekm_access_denied|tombstone|bot_add|bot_remove|bot_enable|bot_disable|sh_room_created|sh_room_shared|huddle_thread|app_conversation_join|file_mention|document_mention|channel_canvas_updated|tabbed_canvas_updated)$/;
const personal=new Set(['','file_share','me_message','thread_broadcast','reply_broadcast']);
export function kindOf(m,bots){
  const sub=m.subtype||'';
  if(notices.test(sub)||m.hidden)return 'system';
  if(sub==='bot_message'||!slackUID(m.user)||m.user==='USLACKBOT'||bots?.has(m.user))return 'bot';
  return personal.has(sub)?'person':'other';
}
export const actorOf=m=>slackUID(m.user)?m.user:String(m.bot_id||'APP').replace(/[^A-Z0-9]/g,'').slice(0,20)||'APP';
export const appName=(m,people={})=>cleanName(m.username||m.bot_profile?.name||people[m.user]||'')||'Uygulama';

export const personName=(m,people)=>people[m.user]||cleanName(m.user_profile?.real_name||m.user_profile?.display_name)||m.user||'Bilinmeyen';

// people: Slack id → name. bots: ids of app users. With "self" set the message is a private note without a header.
export function item(m,source){
  check(stamp(m.ts),'Slack tarihi doğrulanamadı.');
  const people=source.people||{},ts=m.ts,kind=kindOf(m,source.bots);
  const parent=stamp(m.thread_ts)&&m.thread_ts!==ts?m.thread_ts:'';
  const row={ts,kind,parent,date:slackDate(ts),author:kind==='bot'?appName(m,people)+' (uygulama)':personName(m,people),
    thread:parent?' · Yanıt → '+slackDate(parent):'',body:'',files:[],lost:[],skip:'',code:''};
  const stop=(code,why)=>({...row,code,skip:why});
  if(kind==='system')return stop('system','Slack sistem kaydı');
  const extra=m.attachments||[],forwarded=extra.filter(shared);
  const {files,links,lost}=attachments([...(m.files||[]),...forwarded.flatMap(a=>a.files||[])]);
  const cards=kind==='bot'||m.bot_id?extra.filter(a=>!shared(a)):[];
  let main=humanText(m,people);
  if(kind==='bot'){
    const card=cardText(m.blocks,people).trim();
    if(card&&!card.includes(main))main=[main,card].filter(Boolean).join('\n');else main=card||main;
  }
  if(m.subtype==='me_message'&&main)main='_'+main+'_';
  const body=[main,...cards.map(a=>appCard(a,people)),...forwarded.map(a=>quoted(a,people)),...links].filter(x=>x.trim()).join('\n');
  if(files.length>fileLimit)lost.push(...files.splice(fileLimit).map(f=>({name:f.name,why:'many'})));
  if(kind==='other'&&!body&&!files.length)return stop('other','Desteklenmeyen Slack kaydı · '+m.subtype);
  if(!body&&!files.length)return lost.some(x=>x.why!=='gone')?{...row,lost,empty:true}:stop(lost.length?'gone':'empty',lost.length?'Dosya Slack’te silinmiş':'Boş mesaj');
  return {...row,body,files,lost:lost.filter(x=>x.why!=='gone')};
}
// "archive" marks messages posted by another account on behalf of someone who cannot sign in any more.
export function heading(row,source,{archive=false,threaded=false}={}){
  if(source.self)return '';
  return (archive?'Slack arşivi':'Slack')+(source.origin?' · '+source.origin:'')+' · '+row.author+' · '+row.date+' TSİ'+(threaded?'':row.thread);
}
export const lostText={big:'boyut sınırını aşıyor',access:'Slack’te erişilemiyor',limit:'Slack planı gizliyor',many:'mesajdaki 10 ek sınırını aşıyor',refused:'ClickUp reddetti',missing:'Slack’ten indirilemedi',format:'dosya bozuk veya eksik'};

// Long texts are split on line breaks, never inside a surrogate pair.
export function pieces(text,limit=textLimit){
  const out=[];
  while(text.length>limit){
    let at=text.lastIndexOf('\n',limit);
    if(at<limit/2)at=text.lastIndexOf(' ',limit);
    if(at<limit/2)at=/[\ud800-\udbff]/.test(text[limit-1])?limit-1:limit;
    out.push(text.slice(0,at));text=text.slice(at).replace(/^\n/,'');
  }
  return [...out,text];
}
// Markdown is only needed to embed files. A caption joins them in one message when it has
// nothing Markdown could change; otherwise the exact text goes first as plain text.
export const plainEnough=t=>!/[\\`*~\[\]<>|&\n]|(^|\W)_|_(\W|$)|^\s*([#+=-]|\d+[.)])/.test(t);
export const escaped=t=>t.replace(/[\\`*_{}\[\]()<>#+!|~]/g,'\\$&');
export const same=(a,b)=>flat(a)===flat(b);
export const flat=s=>String(s??'').normalize('NFC').replace(/\\([!-/:-@[-`{-~])/g,'$1').replace(/\s+/g,' ').trim();
