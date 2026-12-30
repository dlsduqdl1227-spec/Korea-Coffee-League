import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRpcFixture} from './helpers/rpc-fixture.mjs';
import {createBrowserFixture,inspectPage} from './helpers/browser-fixture.mjs';
import {auditTextContrast} from './helpers/contrast-audit.mjs';

test('administrator sees durable security records and the confirmed temporary block dialog fits phones',async()=>{
  const api=await createRpcFixture(),qa=await createBrowserFixture({apiHandler:(body,options)=>api.handle(body,{...options,headers:{...options.headers,'CF-Connecting-IP':'198.51.100.10'}})});
  fs.mkdirSync('tmp/stage323-qa',{recursive:true});
  try{
    await api.handle({action:'adminLogin',args:['synthetic login','incorrect','incorrect']},{headers:{'CF-Connecting-IP':'2001:db8:2531:aa:4c3d:b3ff:fefd:d111'}});
    const page=await qa.page(320,850);
    await page.addInitScript(actor=>localStorage.setItem('kclAdminActor',JSON.stringify(actor)),api.actor);
    await page.goto(qa.origin+'/account/?view=manage');
    await page.locator('#account-security-tabs').getByRole('link',{name:'보안 센터'}).click();
    await page.waitForFunction(()=>document.querySelector('#audit-active')?.textContent==='0');
    assert.ok(await page.locator('#audit-bars i').count()>=14);
    assert.match(await page.locator('#audit-denominator').innerText(),/최근 14일/);
    assert.equal(await page.locator('#audit-legend li').count(),3);
    await page.locator('#audit-actionable').check();
    await page.getByText('현재 목록에 차단 가능한 접속이 없습니다.').waitFor();
    await page.locator('#audit-actionable').uncheck();
    await page.getByRole('navigation',{name:'보안 메뉴'}).getByRole('link',{name:'의심 알림'}).waitFor();
    assert.equal(await page.locator('#security-events').isVisible(),false);
    await page.getByRole('link',{name:'보안 내역',exact:true}).click();
    await page.locator('#security-events').getByText('관리자 로그인 실패',{exact:true}).waitFor();
    assert.equal(await page.locator('#mfa-settings').isVisible(),false);
    await page.selectOption('#security-filter','denied');
    assert.equal(await page.locator('#security-events .security-row').count(),1);
    const audits=async()=>{const info=await inspectPage(page);assert.equal(info.pageOverflow,false);assert.deepEqual(info.overflow,[]);assert.deepEqual(await auditTextContrast(page,'#account-security-page'),[]);};
    for(const width of [320,390,768,1440]){
      await page.setViewportSize({width,height:850});await audits();
      if([390,1440].includes(width))await page.screenshot({path:'tmp/stage323-qa/security-'+width+'.png',fullPage:true});
    }
    await page.setViewportSize({width:320,height:850});
    await page.getByRole('button',{name:/^차단 2001:/}).click();
    await page.locator('#security-block-dialog').waitFor();
    assert.equal(await page.locator('#security-block-hours').inputValue(),'1');
    await audits();
    await page.getByRole('button',{name:'취소',exact:true}).click();
    await page.getByRole('link',{name:'접속 차단',exact:true}).click();
    assert.match(await page.locator('#security-blocks').innerText(),/현재 차단된 접속 주소가 없습니다/);
    await page.getByRole('link',{name:'보안 내역',exact:true}).click();
    await page.getByRole('button',{name:/^차단 2001:/}).click();
    await page.selectOption('#security-block-reason','repeated_failures');
    await page.getByRole('button',{name:'차단 적용',exact:true}).click();
    await page.locator('#security-blocks').getByText('2001:db8:2531:aa:4c3d:b3ff:fefd:d111',{exact:true}).waitFor();
    await page.locator('#security-blocks').getByRole('button',{name:/차단 해제/}).click();
    await page.getByRole('button',{name:'차단 해제',exact:true}).click();
    await page.locator('#security-blocks').getByText('현재 차단된 접속 주소가 없습니다.',{exact:true}).waitFor();
    assert.deepEqual(page.qaErrors,[]);
    const guest=await qa.page(390,850);await guest.goto(qa.origin+'/security/');
    await guest.getByText('운영센터에서 전체관리자 계정으로 로그인해 주세요.',{exact:true}).waitFor();
    assert.equal(await guest.locator('#security-audit').isVisible(),false);
    await guest.goto(qa.origin+'/account/?view=manage');
    assert.equal(await guest.locator('#account-security-tabs').isVisible(),false);
  }finally{await qa.close();api.close();}
});
