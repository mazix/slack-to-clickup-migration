// The interface is one self-contained document. The build script puts the files from src/ui here.
import {version} from './config.js';
import {consentVersion} from './grants.js';
const picture=svg=>'data:image/svg+xml;base64,'+btoa(svg);
// Browser tab: a bubble on each side, in the colours of the two worlds.
const icon=picture('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><linearGradient id="a"><stop stop-color="#6647f0"/><stop offset="1" stop-color="#0091ff"/></linearGradient><path fill="#e01e5a" d="M1 7a5 5 0 0 1 5-5h11a5 5 0 0 1 5 5v2h-6a7 7 0 0 0-7 7v2H1z"/><path fill="url(#a)" d="M12 17a5 5 0 0 1 5-5h9a5 5 0 0 1 5 5v13H17a5 5 0 0 1-5-5z"/></svg>');
const parts={
  shell:FILE('ui/index.html'),
  fonts:FILE('ui/fonts.css'),
  style:FILE('ui/style.css'),
  script:[FILE('ui/kit.js'),FILE('ui/crossing.js'),FILE('ui/staff.js'),FILE('ui/admin.js'),FILE('ui/app.js')].join('\n\n'),
  slacklogo:picture(FILE('ui/slack.svg')),
  clicklogo:picture(FILE('ui/clickup.svg'))
};
// Replaces {{name}} marks. Values may contain marks themselves, one level deep.
export function page(nonce,brand,lang){
  const own=brand.name==='Migration Center';
  const values={...parts,nonce,lang,version,consent:consentVersion,name:brand.name,domain:brand.domain,accent:brand.accent,ink:brand.ink,icon,
    logo:brand.logo?'src="'+brand.logo+'"':'hidden',alt:own?'':brand.name,own:own?'data-own':''};
  const fill=(text,depth=0)=>text.replace(/\{\{([a-z]+)\}\}/g,(all,k)=>k in values?depth<1?fill(values[k],depth+1):values[k]:all);
  return fill(parts.shell);
}
