// The interface is one self-contained document. The build script puts the files from src/ui here.
import {version} from './config.js';
import {consentVersion} from './grants.js';
const picture=svg=>'data:image/svg+xml;base64,'+btoa(svg);
// Browser tab: the two bubbles of the interface, in the company's colour.
const icon=accent=>picture('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><path fill="#9097a1" d="M2 7a4 4 0 0 1 4-4h12a4 4 0 0 1 4 4v3h-6a6 6 0 0 0-6 6v1H2z"/><path fill="'+accent+'" d="M12 16a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4v13H16a4 4 0 0 1-4-4z"/></svg>');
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
  const values={...parts,nonce,lang,version,consent:consentVersion,name:brand.name,domain:brand.domain,accent:brand.accent,ink:brand.ink,icon:icon(brand.accent),
    logo:brand.logo?'src="'+brand.logo+'"':'hidden',alt:own?'':brand.name,own:own?'data-own':''};
  const fill=(text,depth=0)=>text.replace(/\{\{([a-z]+)\}\}/g,(all,k)=>k in values?depth<1?fill(values[k],depth+1):values[k]:all);
  return fill(parts.shell);
}
