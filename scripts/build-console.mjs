// Build only from public files. No account data, environment or checkout state.
import {readFile,writeFile} from 'node:fs/promises';
import {transform} from 'esbuild';
import {pages} from '../src/products/orna/console-asset.mjs';
const source=path=>readFile(new URL('../public'+path,import.meta.url),'utf8');
const asset=file=>source('/assets/'+file);
const templates=Object.fromEntries(await Promise.all([...pages.keys()].map(async path=>[path,await source(path+'index.html')])));
const js=await Promise.all(['orna-early','site-i18n-catalog','site-i18n','theme'].map(name=>asset(name+'.js')));
const css=(await Promise.all(['site','account','orna-billing'].map(name=>asset(name+'.css')))).join('\n');
const classic=js.join('\n;\n');
for(const [suffix,value] of [['js',classic],['css',css]]){
  await writeFile(new URL('../public/assets/orna-presentation.'+suffix,import.meta.url),value);
}

// Include strings for every sidebar destination so changing locale continues
// to work on a warm navigation. Keep the original full public catalog intact.
const files=new Set(['site.js','orna-authorization-state.mjs','site-copy.mjs','orna-retain.js']);
for(const html of Object.values(templates)){
  for(const [,name] of html.matchAll(/<script type="module" src="\/assets\/([^"]+)"/g))files.add(name);
}
const corpus=[...Object.values(templates),js[0],js[2],js[3],...await Promise.all([...files].map(asset))]
  .join('\n').replaceAll('&amp;','&').replaceAll('&#39;',"'").replaceAll("\\'","'").replaceAll('&quot;','"').replace(/\s+/g,' ');
const catalog=JSON.parse(js[1].slice(js[1].indexOf('{'),js[1].lastIndexOf('}')+1));
for(const dict of Object.values(catalog)){
  for(const key of Object.keys(dict))if(!corpus.includes(key))delete dict[key];
}
js[1]='globalThis.SwordLabTranslations='+JSON.stringify(catalog);
async function minify(text,loader){
  return (await transform(text,{loader,minify:true,charset:'utf8',target:'es2022'})).code;
}
export const bundle={templates,script:await minify(js.join('\n;\n'),'js'),
  style:await minify(css.replaceAll('url("orna-home/','url("/assets/orna-home/'),'css'),
  header:await minify(await asset('site.js'),'js')};
if(/<\/(script|style)/i.test(bundle.script+bundle.style+bundle.header))throw Error('Unsafe inline resource');
await writeFile(new URL('../src/console-bundle.mjs',import.meta.url),'export default '+JSON.stringify(bundle)+';\n');
