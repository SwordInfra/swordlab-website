// The public site uses one locale preference across product, account and console pages.
// Only explicitly bound application strings are translated; user data is never inspected.
(() => {
  const key = 'swordlab-language';
  const labels = Object.freeze({en:'English','zh-CN':'简体中文','zh-TW':'繁體中文',ja:'日本語'});
  const supported = Object.keys(labels);
  const catalogs = globalThis.SwordLabTranslations || {};
  const staticBindings = [];
  const textBindings = new Map(), attributeBindings = new Map(), richBindings = new Map();
  const preferenceListeners = new Set();
  const valid = value => value === 'auto' || supported.includes(value);
  function resolveLocale(languages = []) {
    for (const language of languages) {
      const parts = String(language).toLowerCase().replaceAll('_','-').split('-');
      if (parts[0] === 'ja') return 'ja';
      if (parts[0] === 'en') return 'en';
      if (parts[0] === 'zh') {
        if (parts.includes('hans')) return 'zh-CN';
        if (parts.includes('hant') || ['tw','hk','mo'].some(r=>parts.includes(r))) return 'zh-TW';
        return 'zh-CN';
      }
    }
    return 'en';
  }
  let preference = 'auto';
  try { const saved = globalThis.localStorage?.getItem(key); if (valid(saved)) preference = saved; } catch {}
  const browserLocale = () => resolveLocale(globalThis.navigator?.languages?.length ? globalThis.navigator.languages : [globalThis.navigator?.language || 'en']);
  let locale = preference === 'auto' ? browserLocale() : preference;
  const doc = globalThis.document;
  function t(source, ...args) {
    const catalog = catalogs[locale];
    const value = catalog && Object.hasOwn(catalog,source) ? catalog[source] : source;
    return value.replace(/\{(\d+)\}/g,(match,index)=>Number(index)<args.length?String(args[index]):match);
  }
  const normalized = value => value.trim().replace(/\s+/g,' ');
  const known = source => Object.hasOwn(catalogs['zh-CN'] || {},source);
  function bindText(el,source,...args) {
    if (!el) return;
    richBindings.delete(el);
    textBindings.set(el,{source,args});
    el.textContent=t(source,...args);
  }
  function bindAttribute(el,name,source,...args) {
    if (!el) return;
    if (!attributeBindings.has(el)) attributeBindings.set(el,new Map());
    attributeBindings.get(el).set(name,{source,args});
    el.setAttribute(name,t(source,...args));
  }
  // Interpolate an inline element (e.g. an email address) without HTML or user-data translation.
  function bindRichText(el,source,node) {
    textBindings.delete(el);
    const render = () => {
      const [before,after=''] = t(source).split('{0}');
      el.replaceChildren(before,node,after);
    };
    richBindings.set(el,render);render();
  }
  function renderAll() {
    if (doc) doc.documentElement.lang=locale;
    for (const render of staticBindings) render();
    for (const [el,{source,args}] of textBindings) {
      if (!el.isConnected) { textBindings.delete(el); continue; }
      el.textContent=t(source,...args);
    }
    for (const [el,attrs] of attributeBindings) {
      if (!el.isConnected) { attributeBindings.delete(el); continue; }
      for (const [name,{source,args}] of attrs) el.setAttribute(name,t(source,...args));
    }
    for (const [el,render] of richBindings) {
      if (!el.isConnected) {richBindings.delete(el);continue;}
      render();
    }
    for (const listener of preferenceListeners) listener();
  }
  function selectPreference(value,persist=true) {
    if (!valid(value)) return;
    preference=value;locale=value==='auto'?browserLocale():value;
    if (persist) {try {globalThis.localStorage?.setItem(key,value);} catch {}}
    renderAll();
  }
  function localizeStatic(root=doc) {
    const walker=doc.createTreeWalker(root===doc?doc.documentElement:root,4);
    for (let node=walker.nextNode();node;node=walker.nextNode()) {
      if (node.parentElement?.closest('script,style,template,[data-i18n-ignore],[data-i18n-source]')) continue;
      const raw=node.nodeValue, source=normalized(raw);
      if (!known(source)) continue;
      const leading=raw.match(/^\s*/)[0],trailing=raw.match(/\s*$/)[0];
      // Capture each node in its own closure (the walker variable changes).
      const target=node;
      const update=()=>{if(target.isConnected){const compact=(locale.startsWith('zh-')||locale==='ja')&&target.parentElement?.closest('[data-i18n-compact]');target.nodeValue=compact?t(source):leading+t(source)+trailing;}};
      staticBindings.push(update);update();
    }
    for (const el of root.querySelectorAll('[data-i18n-source]')) {
      bindText(el,el.dataset.i18nSource);
    }
    for (const el of root.querySelectorAll('[aria-label],[title],[placeholder],[alt],meta[name="description"]')) {
      if(el.closest('[data-i18n-ignore]'))continue;
      for(const name of ['aria-label','title','placeholder','alt','content']){
        const source=el.getAttribute(name);
        if(source===null||!known(normalized(source)))continue;
        const update=()=>{if(el.isConnected&&!attributeBindings.get(el)?.has(name))el.setAttribute(name,t(normalized(source)));};
        staticBindings.push(update);update();
      }
    }
  }
  function installPicker() {
    const nav=doc.querySelector('.site-header .nav > nav');
    if(!nav)return;
    const wrapper=doc.createElement('label');wrapper.className='site-language';
    const icon=doc.createElementNS('http://www.w3.org/2000/svg','svg');
    icon.setAttribute('viewBox','0 0 24 24');icon.setAttribute('aria-hidden','true');
    for(const [tag,attrs] of [['circle',{cx:12,cy:12,r:9}],['ellipse',{cx:12,cy:12,rx:4,ry:9}],['path',{d:'M3 12h18'}]]){
      const shape=doc.createElementNS('http://www.w3.org/2000/svg',tag);
      for(const [name,value] of Object.entries(attrs))shape.setAttribute(name,value);
      icon.append(shape);
    }
    const select=doc.createElement('select');
    const display=doc.createElement('span');display.className='site-language-current';display.setAttribute('aria-hidden','true');
    const chevron=doc.createElement('span');chevron.className='site-language-chevron';chevron.setAttribute('aria-hidden','true');
    const auto=doc.createElement('option');auto.value='auto';select.append(auto);
    for(const [id,label] of Object.entries(labels)){
      const option=doc.createElement('option');option.value=id;option.lang=id;option.textContent=label;select.append(option);
    }
    function refresh(){auto.textContent=t('Browser default');select.setAttribute('aria-label',t('Language'));select.title=t('Language');select.value=preference;display.textContent=labels[locale];}
    preferenceListeners.add(refresh);refresh();
    select.addEventListener('change',()=>selectPreference(select.value));
    wrapper.append(icon,display,chevron,select);
    nav.insertBefore(wrapper,nav.querySelector('.theme-toggle'));
  }
  function initPage(){if(!doc||doc.documentElement.dataset.localeReady)return;doc.documentElement.dataset.localeReady='true';localizeStatic();installPicker();}
  if(doc)doc.documentElement.lang=locale;
  globalThis.addEventListener?.('storage',event=>{if(event.key===key)selectPreference(valid(event.newValue)?event.newValue:'auto',false);});
  globalThis.addEventListener?.('languagechange',()=>{if(preference==='auto')selectPreference('auto',false);});
  globalThis.SwordLabI18n=Object.freeze({t,bindText,bindAttribute,bindRichText,initPage,localizeStatic,initialTitle:doc?.title,resolveLocale,setPreference:selectPreference,get locale(){return locale;},get preference(){return preference;}});
})();
