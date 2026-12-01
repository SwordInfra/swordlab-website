const links=[...document.querySelectorAll('.guide-toc a')];
const sections=links.map(a=>document.querySelector(a.hash)).filter(Boolean);
function highlight(){
  const atEnd=window.scrollY+window.innerHeight>=document.documentElement.scrollHeight-3;
  const current=atEnd?sections.at(-1):sections.filter(section=>section.getBoundingClientRect().top<=100).at(-1)||sections[0];
  for(const link of links){
    if(link.hash==='#'+current?.id)link.setAttribute('aria-current','location');
    else link.removeAttribute('aria-current');
  }
}
window.addEventListener('scroll',highlight,{passive:true});
window.addEventListener('hashchange',highlight);
highlight();
