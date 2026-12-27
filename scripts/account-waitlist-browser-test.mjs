import {checkBrandSelect} from './brand-select-browser-test.mjs';
import assert from 'node:assert/strict';
export async function testWaitlistAdmin(browser,url){
 for(const width of [1440,375]){
  const page=await browser.newPage({viewport:{width,height:900},colorScheme:width===1440?'dark':'light'});
  try{
   const errors=[],mutations=[],now=Date.now();
   page.on('pageerror',e=>errors.push(e.message));
   const entries=[
    {id:'a',email:'alice@example.test',status:'pending',requested_at:now},
    {id:'b',email:'bob@example.test',status:'pending',requested_at:now},
    {id:'c',email:'charlie@example.test',status:'activated',requested_at:now,approved_at:now,expires_at:now+604800000},
    {id:'d',email:'<script>@example.test',status:'delivery_failed',requested_at:now,approved_at:now,expires_at:now+604800000}
   ];
   let disabled=false,forbidden=false;
   await page.route('**/admin/api/orna/waitlist**',route=>{
    if(disabled||forbidden)return route.fulfill({status:disabled?404:403,json:{error:'unavailable'}});
    const req=route.request(),q=new URL(req.url()).searchParams;
    if(req.method()==='GET'){
     const rows=entries.filter(e=>(q.get('status')==='all'||e.status===q.get('status'))&&e.email.includes(q.get('search')||''));
     return route.fulfill({json:{entries:rows,total:rows.length,page:1,limit:20}});
    }
    const b=req.postDataJSON();mutations.push(b);
    if(b.action==='add'||b.action==='add_and_approve'){
     const row={id:'e',email:b.email,status:b.action==='add'?'pending':'invited',requested_at:now};
     entries.push(row);
     return route.fulfill({json:b.action==='add'?{ok:true}:{results:[{id:row.id,status:row.status}]}});
    }
    const results=b.ids.map(id=>{
     const e=entries.find(x=>x.id===id);
     e.status=b.action==='revoke'?'revoked':id==='b'?'delivery_failed':'invited';
     return {id,status:e.status};
    });
    return route.fulfill({json:{results}});
   });
   await page.goto(url+'/admin/account/waitlist/');
    assert.equal(await page.locator('a[href="/admin/account/invitations/"]').count(),0);
   await page.getByText('共 4 条申请',{exact:true}).waitFor();
   assert.equal(await page.locator('#waitlist-rows script').count(),0);
   assert.equal(await page.locator('#waitlist-rows tr').count(),4);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   await page.screenshot({path:'artifacts/admin-waitlist-'+width+'.png',fullPage:true});
   await checkBrandSelect(page.locator('#waitlist-filter'),'waitlist-picker-'+width);
   await page.getByRole('checkbox',{name:'选择本页可审批申请'}).check();
   assert.equal(await page.locator('#waitlist-rows input:checked').count(),2);
   page.once('dialog',d=>d.accept());
   await page.getByRole('button',{name:'批量审批'}).click();
   await page.getByText('审批完成：成功 1，发送失败 1，未处理 0。',{exact:true}).waitFor();
   assert.deepEqual(mutations.at(-1),{action:'approve',ids:['a','b']});
   await page.getByRole('combobox',{name:'状态筛选'}).selectOption('delivery_failed');
   await page.getByText('共 2 条申请',{exact:true}).waitFor();
   assert.equal(await page.locator('#waitlist-rows tr').count(),2);
   await page.getByRole('searchbox',{name:'搜索邮箱'}).fill('<script>');
   await page.getByRole('button',{name:'搜索',exact:true}).click();
   await page.getByText('共 1 条申请',{exact:true}).waitFor();
   page.once('dialog',d=>d.accept());
   await page.getByRole('button',{name:'重发',exact:true}).click();
   await page.getByText('重发完成：成功 1，发送失败 0，未处理 0。',{exact:true}).waitFor();
   assert.deepEqual(mutations.at(-1),{action:'resend',ids:['d']});
   await page.getByRole('combobox',{name:'状态筛选'}).selectOption('all');
   await page.getByRole('searchbox',{name:'搜索邮箱'}).fill('');
   await page.getByRole('button',{name:'搜索',exact:true}).click();
   await page.getByText('共 4 条申请',{exact:true}).waitFor();
   page.once('dialog',d=>d.accept());
   await page.locator('#waitlist-rows tr').filter({hasText:'alice@example.test'}).getByRole('button',{name:'撤销'}).click();
   await page.getByText('撤销完成：成功 1，发送失败 0，未处理 0。',{exact:true}).waitFor();
   await page.getByRole('textbox',{name:'邀请邮箱'}).fill('new@example.test');
   page.once('dialog',d=>d.accept());
   await page.getByRole('button',{name:'添加并邀请'}).click();
   await page.getByText('邀请完成：成功 1，发送失败 0，未处理 0。',{exact:true}).waitFor();
   assert.deepEqual(mutations.at(-1),{action:'add_and_approve',email:'new@example.test'});
   disabled=true;
   await page.reload();
   await page.getByText('候补名单尚未启用。',{exact:true}).waitFor();
   assert.equal(await page.locator('#waitlist-content').isVisible(),false);
   disabled=false;forbidden=true;
   await page.reload();
   await page.getByText('需要管理员权限。',{exact:true}).waitFor();
   assert.equal(await page.locator('#waitlist-content').isVisible(),false);
   assert.deepEqual(errors,[]);
  }finally{await page.close();}
 }
}
