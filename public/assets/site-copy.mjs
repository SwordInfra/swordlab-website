// Explicit bindings allow the website to switch language without reloading forms
// or an in-progress installation. Tests and non-browser consumers use English.
const fallback=(source,args)=>source.replace(/\{(\d+)\}/g,(m,i)=>Number(i)<args.length?String(args[i]):m);
export function setCopy(el,source,...args){
  if(globalThis.SwordLabI18n)globalThis.SwordLabI18n.bindText(el,source,...args);
  else el.textContent=fallback(source,args);
}
export function setRichCopy(el,source,node){
  if(globalThis.SwordLabI18n)globalThis.SwordLabI18n.bindRichText(el,source,node);
  else {const [before,after='']=source.split('{0}');el.replaceChildren(before,node,after);}
}
