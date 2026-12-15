import assert from 'node:assert/strict';
import test from 'node:test';
import {createRpcFixture} from './helpers/rpc-fixture.mjs';
import {createBrowserFixture,inspectPage} from './helpers/browser-fixture.mjs';
import {seedRoundRankings} from './helpers/round-ranking-fixture.mjs';

test('an administrator sees a team lead’s live review and the notice clears on save or leaving the editor',async()=>{
  const api=await createRpcFixture(),qa=await createBrowserFixture({apiHandler:api.handle});
  try {
    await seedRoundRankings(api,{review:false});
    await api.rpc('upsertOperatorAccount',{name:'검수 표시 팀장 QA',phone:'01035202100',role:'대회팀장',accountType:'TEAMLEAD',access:'MOC'},api.actor);
    const lead=await api.rpc('judgeLogin','검수 표시 팀장 QA','01035202100');
    const editor=await qa.page(390,850),observer=await qa.page(1440,925);
    async function list(page,actor,back,round) {
      await page.goto(qa.origin+'/assessment/');
      await page.evaluate(({actor,back,round})=>{
        _judge=actor;_selComp={code:'MOC',name:'MOC',currentRound:'결선'};_reviewCalibrationOnly=false;
        goReviewByCode('MOC','MOC',back,round);
      },{actor,back,round});
      await page.locator('#review-list .review-edit-btn').waitFor();
    }
    const presence=(round)=>api.rpc('getActiveReviewPresence',{competitionCode:'MOC',round},api.actor).then(r=>r.active.length);
    const notice=observer.locator('#review-list .review-presence-badge');
    const q=(res,action,phase)=>new URL(res.url()).pathname==='/api/rpc'&&res.request().postDataJSON()?.action===action&&(!phase||res.request().postDataJSON().args[0].action===phase);
    await list(observer,api.actor,'pAdmin','결선');
    assert.equal(await notice.isVisible(),false);
    await list(editor,lead,'pTeam','결선');
    let started=editor.waitForResponse(res=>q(res,'setReviewPresence','open'));
    await editor.locator('#review-list .review-edit-btn').click();
    assert.equal((await (await started).json()).active,true);
    await notice.waitFor({state:'visible'});
    assert.equal(await notice.innerText(),'검수 중');
    assert.equal(await presence('결선'),1);
    assert.equal(await presence('본선'),0);
    assert.equal((await inspectPage(observer)).pageOverflow,false);
    const saved=editor.waitForResponse(res=>q(res,'resubmitFinalEvaluations'));
    const stopped=editor.waitForResponse(res=>q(res,'setReviewPresence','close'));
    await editor.locator('#review-edit-save-only').click();
    assert.equal((await (await saved).json()).success,true);
    assert.equal((await (await stopped).json()).success,true);
    await notice.waitFor({state:'hidden'});
    assert.equal(await presence('결선'),0);

    await list(editor,lead,'pTeam','예선');
    started=editor.waitForResponse(res=>q(res,'setReviewPresence','open'));
    await editor.locator('#review-list .review-edit-btn').click();
    assert.equal((await (await started).json()).active,true);
    const leaving=editor.waitForResponse(res=>q(res,'setReviewPresence','close'));
    await editor.evaluate(()=>backToReviewList());
    assert.equal((await (await leaving).json()).success,true);
    assert.equal(await presence('예선'),0);
    assert.deepEqual([...editor.qaErrors,...observer.qaErrors],[]);
  }finally{await qa.close();api.close();}
});
