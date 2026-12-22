import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {createRpcFixture} from './helpers/rpc-fixture.mjs';
import {createBrowserFixture,inspectPage} from './helpers/browser-fixture.mjs';
import {auditTextContrast} from './helpers/contrast-audit.mjs';
import {solidPng,appearanceGet} from './helpers/site-appearance-fixture.mjs';

test('operations title, identity and logout share a readable surface; live desk hover stays legible',async t=>{
  const api=await createRpcFixture(),qa=await createBrowserFixture({apiHandler:api.handle,pagesHeaders:true});
  t.after(async()=>{await qa.close();api.close();});
  const page=await qa.page(1222,844,{reducedMotion:'reduce'});
  await page.goto(qa.origin+'/admin/?competition=KTCC');
  const logout=page.locator('.kcl-account-row button');
  assert.equal(await logout.isVisible(),false);
  await page.evaluate(actor=>saveActor(actor),api.actor);
  await page.reload();
  const cards=page.locator('#admin-event-desk .ed-grid button');
  await cards.first().waitFor();
  await page.evaluate(()=>document.fonts.ready);
  for(const width of [1222,951,950,681,680,390,320]){
    await page.setViewportSize({width,height:844});
    if(width===681)await page.evaluate(()=>{
      document.documentElement.style.fontSize='125%';
      document.getElementById('welcome').textContent='긴이름확인용ABCDEF1234567890님 · 시스템관리자 · KCR·KCAC 팀장';
    });
    const header=page.locator('.kcl-admin-heading');
    assert.ok(await header.evaluate(el=>{
      const box=el.getBoundingClientRect();
      const parts=['h1','#welcome','button'].map(s=>el.querySelector(s).getBoundingClientRect());
      // Contrast alone cannot detect a label laid over a dark sibling by negative margins.
      return parts.every((r,i)=>r.width>0&&r.height>0&&r.top>=box.top+8&&r.bottom<=box.bottom-8&&
        r.left>=box.left+8&&r.right<=box.right-8&&parts.slice(i+1).every(b=>
          r.right<=b.left||b.right<=r.left||r.bottom<=b.top||b.bottom<=r.top));
    }),'title card geometry at '+width);
    assert.deepEqual(await auditTextContrast(page,'.kcl-admin-heading'),[]);
    assert.equal((await inspectPage(page)).pageOverflow,false);
  }
  await page.evaluate(()=>document.documentElement.style.removeProperty('font-size'));
  await page.setViewportSize({width:1222,height:844});
  await cards.first().click();
  const sheet=page.locator('dialog.ed-sheet[open]');
  await sheet.locator('.ed-tabs').waitFor();
  for(const button of await sheet.locator('button').all()){
    await button.hover();
    assert.deepEqual(await auditTextContrast(page,'dialog.ed-sheet[open]'),[]);
  }
  await sheet.locator('header button').click();
  await logout.click();
  await page.locator('#loginBox:not(.hidden)').waitFor();
  assert.equal(await page.locator('#welcome').isVisible(),false);
  assert.equal(await logout.isVisible(),false);
  assert.deepEqual(page.qaErrors,[]);
});

test('admin overview, icon upload/restore and public copy work on a touch screen',async()=>{
  const api=await createRpcFixture(),qa=await createBrowserFixture({apiHandler:api.handle,siteAppearance:appearanceGet(api.env),pagesHeaders:true});
  const out='tmp/stage333-qa';fs.mkdirSync(out,{recursive:true});
  try{
    await api.rpc('updateCompetitionAdminSettings',{code:'KCR',isActive:true,currentRound:'예선'},api.actor);
    const page=await qa.page(390,844,{hasTouch:true,isMobile:true,reducedMotion:'reduce'});
    await page.goto(qa.origin+'/admin/');
    assert.equal(await page.locator('#admin-site-appearance').isVisible(),false);
    await page.evaluate(actor=>{saveActor(actor);},api.actor);
    await page.reload();
    await page.locator('#adminMain:not(.hidden)').waitFor();
    const events=page.locator('#admin-event-desk .ed-grid button');
    await events.first().waitFor();
    assert.equal(await events.count(),6);
    assert.deepEqual(await page.locator('#adminMain h2').allTextContents(),['대회 운영','대회별 제출 현황','계정·보안','사이트 설정']);
    await page.locator('.desk-switch [data-kcl-code=KCR]').click();
    assert.equal(await page.locator('#admin-overview-kcr-class').isVisible(),true);
    await page.locator('.desk-switch [data-kcl-code=MOB]').click();
    assert.equal(await page.locator('#admin-overview-kcr-class').isVisible(),false);
    assert.equal(await page.locator('#admin-overview-registry').getAttribute('href'),'/registry/?comp=MOB');
    assert.equal(await page.locator('#admin-overview-operations').getAttribute('href'),'/assessment/?admin=1&competition=MOB&step=run');
    assert.equal(await page.locator('#admin-overview-debrief').getAttribute('href'),'/debriefing/?from=admin&preview=1&comp=MOB');
    for(const width of [320,390,1440]){
      await page.setViewportSize({width,height:900});
      assert.equal((await inspectPage(page)).pageOverflow,false);
      if(width!==320)await page.screenshot({path:out+'/dashboard-'+width+'.png'});
    }
    await page.setViewportSize({width:390,height:844});
    await page.locator('#admin-site-appearance summary').tap();
    await page.waitForFunction(()=>!document.getElementById('site-icon-file').disabled);
    assert.equal(await page.locator('#site-copy-form').isVisible(),true);
    assert.equal(await page.locator('#site-icon-remove').isDisabled(),true);
    await page.locator('#site-icon-file').setInputFiles({name:'qa-icon.png',mimeType:'image/png',buffer:solidPng()});
    await page.waitForFunction(()=>!document.getElementById('site-icon-save').disabled);
    await page.waitForFunction(()=>document.getElementById('site-icon-preview').src.startsWith('data:image/png;'));
    await page.locator('#site-icon-save').tap();
    await page.waitForFunction(()=>document.getElementById('site-icon-mode').textContent==='사용자 지정 아이콘');
    assert.equal((await page.request.get(qa.origin+'/api/site-icon')).headers()['content-type'],'image/png');
    assert.match(await page.locator('link[rel=icon]').getAttribute('href'),/\/api\/site-icon\?v=/);
    await page.locator('#site-icon-remove').tap();
    await page.waitForFunction(()=>document.getElementById('site-icon-mode').textContent==='기본 KCL 아이콘');
    assert.equal((await page.request.get(qa.origin+'/api/site-icon',{maxRedirects:0})).status(),302);
    await page.locator('#site-copy-target').selectOption('KCR');
    await page.waitForFunction(()=>!document.getElementById('site-copy-title').disabled&&document.getElementById('site-copy-title').placeholder==='코리아 커피 로스팅');
    await page.locator('#site-copy-title').fill('KCR 심사 안내');
    await page.locator('#site-copy-description').fill('이용하실 심사 메뉴를 선택해주세요.');
    await page.locator('#site-copy-save').tap();
    await page.waitForFunction(()=>document.getElementById('site-appearance-status').textContent.includes('안내 문구를 저장했습니다'));
    const pub=await qa.page(320,568,{hasTouch:true,isMobile:true,reducedMotion:'reduce'});
    const previewUrl=new URL(await page.locator('#site-copy-preview').getAttribute('href'));
    assert.equal(previewUrl.pathname,'/assessment/');
    assert.equal(previewUrl.searchParams.get('competition'),'KCR');
    assert.equal(previewUrl.searchParams.get('workspace'),'judge');
    await pub.goto(previewUrl.href);
    assert.equal(await pub.locator('#pLogin').isVisible(),true);
    assert.equal(await pub.locator('#judge-comp-announcement').isVisible(),false);
    assert.doesNotMatch(await pub.locator('#pLogin').innerText(),/KCR/);
    await pub.evaluate(token=>localStorage.setItem('kclAssessmentSession',JSON.stringify({judgeToken:token})),api.actor.judgeToken);
    await pub.reload();
    const notice=pub.locator('#pAdmin.active #admin-comp-announcement');
    await notice.getByRole('heading',{name:'KCR 심사 안내'}).waitFor();
    assert.equal(await notice.locator('p').textContent(),'이용하실 심사 메뉴를 선택해주세요.');
    assert.equal(await pub.locator('#pSelect').isVisible(),false);
    await api.rpc('upsertOperatorAccount',{name:'KCR 안내 확인 QA',phone:'01033300123',accountType:'JUDGE',role:'센서리 심사위원',access:'KCR'},api.actor);
    const judge=await api.rpc('judgeLogin','KCR 안내 확인 QA','01033300123');
    await pub.evaluate(token=>localStorage.setItem('kclAssessmentSession',JSON.stringify({judgeToken:token})),judge.judgeToken);
    await pub.reload();
    await pub.getByRole('heading',{name:'KCR 심사 안내'}).waitFor();
    assert.equal(await pub.locator('#judge-comp-announcement-text').textContent(),'이용하실 심사 메뉴를 선택해주세요.');
    assert.equal(await pub.locator('#comp-list [data-kcl-code=KCR] .assigned-kcr-exam').isVisible(),true);
    assert.equal((await inspectPage(pub)).pageOverflow,false);
    await pub.goto(qa.origin+'/');
    assert.equal(await pub.locator('.home-role-nav a:visible').count(),4);
    assert.equal(await pub.getByRole('heading',{level:1}).textContent(),'KCL 평가시스템');
    assert.equal(await pub.getByRole('heading',{level:1}).evaluate(el=>el.closest('[lang]').lang),'ko');
    await page.locator('#site-copy-title').fill('');
    await page.locator('#site-copy-description').fill('');
    await page.locator('#site-copy-save').tap();
    await page.waitForFunction(()=>document.getElementById('site-appearance-status').textContent.includes('안내 문구를 저장했습니다'));
    await Promise.all([
      pub.waitForResponse(response=>response.url().includes('/api/site-copy?target=KCR')),
      pub.goto(await page.locator('#site-copy-preview').getAttribute('href'))
    ]);
    await pub.locator('#pSelect.active #comp-list [data-kcl-code=KCR]').waitFor();
    assert.equal(await pub.locator('#judge-comp-announcement').isVisible(),false);
    const stored=await api.rpc('getSiteAppearance',{target:'home'},api.actor);
    const legacyDescription='기존에 저장된 홈 설명';
    assert.equal((await api.rpc('saveSiteCopy',{target:'home',title:'',description:legacyDescription,revision:stored.copy.revision},api.actor)).success,true);
    await page.locator('#site-copy-target').selectOption('home');
    await page.waitForFunction(()=>!document.getElementById('site-copy-title').disabled&&document.getElementById('site-copy-title').placeholder==='KCL 평가시스템');
    assert.equal(await page.locator('#site-copy-description').isVisible(),false);
    await page.locator('#site-copy-title').fill('KCL 운영 홈');
    await page.locator('#site-copy-save').tap();
    await page.waitForFunction(()=>document.getElementById('site-appearance-status').textContent.includes('홈에서 확인할 수 있습니다'));
    await pub.goto(await page.locator('#site-copy-preview').getAttribute('href'));
    await pub.getByRole('heading',{name:'KCL 운영 홈',exact:true}).waitFor();
    assert.equal(await pub.getByRole('heading',{level:1}).getAttribute('lang'),null);
    assert.doesNotMatch(await pub.locator('body').innerText(),new RegExp(legacyDescription));
    assert.equal((await api.rpc('getSiteAppearance',{target:'home'},api.actor)).copy.description,legacyDescription);
    await page.goto(qa.origin+'/?edit=home');
    const edit=page.locator('#home-editor'),dialog=page.locator('#home-field-dialog');
    await edit.waitFor();
    assert.equal(await page.locator('[data-home-edit]').count(),30);
    await page.locator('[data-home-edit="introLogo"]').click();
    await dialog.locator('input').setInputFiles({name:'intro.png',mimeType:'image/png',buffer:solidPng()});
    await dialog.locator('img[src^="data:"]').waitFor();
    await dialog.locator('[type=submit]').click();
    assert.equal(await page.locator('#home-intro-edit img').evaluate(img=>img.naturalWidth),256);
    await page.locator('[data-home-edit="judge"]').click();
    await dialog.locator('input').fill('심사 시작');
    await dialog.locator('[type=submit]').click();
    await page.locator('[data-home-edit="KBCLogo"]').click();
    await dialog.locator('input').setInputFiles({name:'logo.png',mimeType:'image/png',buffer:solidPng()});
    await dialog.locator('img[src^="data:"]').waitFor();
    await dialog.locator('[type=submit]').click();
    await edit.locator('[data-save]').click();
    await edit.waitFor({state:'hidden'});
    const visitor=await qa.page(320,700,{isMobile:true,hasTouch:true,reducedMotion:'reduce'});
    await visitor.goto(qa.origin+'/');
    await visitor.getByText('심사 시작',{exact:true}).waitFor();
    assert.equal(await visitor.locator('.home-edit-launch').count(),0);
    assert.match(await visitor.locator('[data-guide=KBC] img').getAttribute('src'),/^data:image\/png;/);
    assert.equal(await visitor.locator('.home-role-card').first().getAttribute('href'),'/assessment/?workspace=judge');
    await page.locator('.home-edit-launch').click();
    await page.locator('[data-home-edit="judge"]').click();
    await dialog.locator('[data-reset]').click();
    await dialog.locator('[type=submit]').click();
    await edit.locator('[data-exit]').click();
    assert.equal(await page.locator('.home-role-card strong').first().textContent(),'심사 시작');
    assert.deepEqual(visitor.qaErrors,[]);
    assert.deepEqual(page.qaErrors,[]);assert.deepEqual(pub.qaErrors,[]);
    assert.deepEqual(page.qaMissing,[]);assert.deepEqual(pub.qaMissing,[]);
  }finally{await qa.close();api.close();}
});
