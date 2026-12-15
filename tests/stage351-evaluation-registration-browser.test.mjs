import assert from 'node:assert/strict';
import test from 'node:test';
import {createRpcFixture} from './helpers/rpc-fixture.mjs';
import {createBrowserFixture,inspectPage} from './helpers/browser-fixture.mjs';
import {seedRoundRankings} from './helpers/round-ranking-fixture.mjs';

test('MOC team lead sees official preliminary scores before review and edits the final in the same workspace',async()=>{
  const api=await createRpcFixture(),qa=await createBrowserFixture({apiHandler:api.handle});
  try{
    await seedRoundRankings(api,{review:false});
    await api.rpc('upsertOperatorAccount',{name:'화면 팀장 QA',phone:'01035101111',role:'대회팀장',accountType:'TEAMLEAD',access:'MOC'},api.actor);
    const lead=await api.rpc('judgeLogin','화면 팀장 QA','01035101111');
    const page=await qa.page(390,850);
    await page.goto(qa.origin+'/assessment/');
    page.removeAllListeners('dialog');page.on('dialog',d=>d.accept());
    await page.evaluate(actor=>{
      _judge=actor;_selComp={code:'MOC',name:'MOC',currentRound:'결선'};_reviewCalibrationOnly=false;
      goReviewByCode('MOC','MOC','pTeam','예선');
    },lead);
    await page.locator('#review-list .review-item').getByText('공식 제출 · 순위 반영',{exact:true}).waitFor();
    assert.equal(await page.locator('#review-list .review-item').count(),1);
    await page.locator('#review-admin-round').selectOption('결선');
    await page.locator('#review-list .final-return-btn').waitFor();
    assert.equal(await page.locator('#review-title').innerText(),'MOC · 평가 내역 관리');
    await page.locator('#review-list .review-edit-btn').first().click();
    assert.equal(await page.locator('#review-edit-save-only').innerText(),'수정완료');
    const saved=page.waitForResponse(r=>r.url().includes('/api/rpc')&&r.request().postDataJSON()?.action==='resubmitFinalEvaluations');
    await page.locator('#review-edit-save-only').click();
    assert.equal((await (await saved).json()).success,true,'team lead saves directly without pending approval');
    assert.equal((await api.rpc('getRanking','MOC',api.actor,'결선')).ranking.length,1);
    assert.equal((await inspectPage(page)).pageOverflow,false);
    assert.deepEqual(page.qaErrors,[]);
  }finally{await qa.close();api.close();}
});
