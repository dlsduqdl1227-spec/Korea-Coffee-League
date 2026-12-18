import assert from 'node:assert/strict';
import test from 'node:test';
import {createRpcFixture} from './helpers/rpc-fixture.mjs';
import {createBrowserFixture} from './helpers/browser-fixture.mjs';

test('system administrator can compare isolated sensory, technical and head previews without sending scores',async()=>{
  const api=await createRpcFixture(),qa=await createBrowserFixture({includePaused:true,apiHandler:api.handle,pagesHeaders:true});
  try{
    const outside={name:'합성 일반 관리자',phone:'01090003366'};
    await api.rpc('upsertOperatorAccount',{...outside,accountType:'ADMIN',role:'관리자',access:'ALL'},api.actor);
    const ordinary={judgeToken:crypto.randomUUID()};
    api.db.prepare("INSERT INTO sessions(token,kind,payload_json,expires_at,created_at) VALUES(?,'admin',?,?,?)")
      .run(ordinary.judgeToken,JSON.stringify(outside),new Date(Date.now()+60000).toISOString(),new Date().toISOString());
    for(const actor of [null,ordinary]){
      const result=await api.handle({action:'getJudgeScreenPreview',args:[actor]});
      assert.equal((await result.json()).success,false);
    }
    const before=JSON.stringify(api.db.prepare('SELECT * FROM scores ORDER BY id').all());
    const page=await qa.page(390,844,{isMobile:true,hasTouch:true,reducedMotion:'reduce'}),frameWrites=[];
    page.on('request',request=>{
      if(new URL(request.url()).pathname==='/api/rpc'&&request.frame()!==page.mainFrame())frameWrites.push(request.postDataJSON()?.action);
    });
    await page.addInitScript(actor=>{
      if(top===self)localStorage.setItem('kclAdminActor',JSON.stringify(actor));
    },api.actor);
    await page.goto(qa.origin+'/admin/?competition=MOB');
    const panel=page.locator('#judge-screen-preview');
    await panel.waitFor();
    await panel.locator('summary').tap();
    assert.equal(await page.locator('#admin-overview-competition').inputValue(),'MOB');
    await page.locator('#judge-preview-open').tap();
    const iframe=page.locator('#judge-preview-host iframe');
    const child=page.frameLocator('#judge-preview-host iframe');
    assert.equal(await iframe.getAttribute('sandbox'),'allow-scripts');
    await child.locator('#evalMob.active').waitFor();
    assert.match(await child.locator('.judge-role-preview-notice').textContent(),/^센서리 심사위원/);
    assert.equal(await child.locator('#mob-tech-block').isVisible(),false);
    assert.equal(await child.locator('#mob-submit-btn').isVisible(),false);
    await page.locator('#judge-preview-role').selectOption('technical');
    await child.getByText('테크니컬 심사위원 · 미리보기 · 저장 안 됨',{exact:true}).waitFor();
    assert.equal(await child.locator('#mob-sensory-block').isVisible(),false);
    await child.locator('#evalMob .evaluation-flow-toggle').click();
    await child.getByRole('button',{name:/테크니컬 미확인/}).click();
    assert.equal(await child.locator('#mob-tech-block').isVisible(),true);
    await page.locator('#judge-preview-role').selectOption('sensory-head');
    await child.getByText('센서리 헤드 심사위원 · 미리보기 · 저장 안 됨',{exact:true}).waitFor();
    assert.match(await child.locator('#mobCalibrationNotice').textContent(),/켈리브레이션/);
    await page.locator('#admin-overview-competition').selectOption('KCR');
    await child.locator('#evalCupping.active').waitFor();
    assert.equal(await child.locator('#cupping-attr-tabs').isVisible(),true);
    await page.locator('#admin-overview-competition').selectOption('KCAC');
    await page.locator('#judge-preview-round').selectOption('결선');
    await page.locator('#judge-preview-role').selectOption('sensory');
    await child.locator('.kc27[open]').waitFor();
    assert.match(await child.locator('.kc27').innerText(),/두 잔 모두 100 mL/);
    assert.deepEqual(await page.locator('#judge-preview-role option').evaluateAll(opts=>opts.map(o=>o.value)),['head','sensory']);
    assert.deepEqual(frameWrites,[]);
    assert.deepEqual(page.qaErrors,[]);
    assert.equal(JSON.stringify(api.db.prepare('SELECT * FROM scores ORDER BY id').all()),before);
  }finally{await qa.close();api.close();}
});
