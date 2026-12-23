import assert from 'node:assert/strict';

// Exercise the actual popup in Chromium, including focus, Escape and disabled rows.
// Basing this on option bounds catches invisible overlays on compact language pickers.
export async function checkBrandSelect(select,screenshot){
  const page=select.page();
  const value=await select.inputValue();
  await select.scrollIntoViewIfNeeded();
  await select.focus();
  await page.keyboard.press('Space');
  await page.waitForFunction(el=>el.matches(':open'),await select.elementHandle(),{timeout:3000});
  const styles=await select.evaluate(el=>{
    const trigger=el.closest('.site-language')||el;
    const control=getComputedStyle(trigger),popup=getComputedStyle(el,'::picker(select)');
    const chosen=getComputedStyle(el.selectedOptions[0]);
    const check=getComputedStyle(el.selectedOptions[0],'::checkmark');
    const rows=Array.from(el.options);
    const disabled=rows.find(o=>o.disabled);
    return {
      interactive:getComputedStyle(el).appearance==='base-select'&&popup.appearance==='base-select',
      visible:rows.every(o=>{
        const box=o.getBoundingClientRect();
        return box.height>=32&&box.width>0&&box.left>=0&&box.right<=innerWidth+1;
      }),
      styled:check.borderRightWidth==='2px'&&popup.borderRadius==='12px'&&popup.boxShadow!=='none'&&control.borderRadius==='10px',
      accent:chosen.color===control.borderTopColor&&chosen.backgroundColor!=='rgba(0, 0, 0, 0)',
      disabled:!disabled||getComputedStyle(disabled).cursor==='not-allowed'
    };
  });
  assert.deepEqual(styles,{interactive:true,visible:true,styled:true,accent:true,disabled:true},'Branded dropdown '+select);
  if(screenshot)await page.screenshot({path:'artifacts/'+screenshot+'.png'});
  await page.keyboard.press('Escape');
  assert.equal(await select.inputValue(),value);
  assert.ok(await select.evaluate(el=>!el.matches(':open')&&el===document.activeElement));
}
