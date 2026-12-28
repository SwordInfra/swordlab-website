// Keep relative CSS URLs and classic-script order. These files contain only
// public presentation code. Personalized responses stay outside the build.
import {readFile,writeFile} from 'node:fs/promises';
const asset=file=>new URL('../public/assets/'+file,import.meta.url);
for(const [suffix,parts] of [
  ['js',['orna-early','site-i18n-catalog','site-i18n','theme']],
  ['css',['site','account','orna-billing']]
]){
  const sources=await Promise.all(parts.map(name=>readFile(asset(name+'.'+suffix),'utf8')));
  await writeFile(asset('orna-presentation.'+suffix),sources.join(suffix==='js'?'\n;\n':'\n'));
}
