import assert from 'node:assert/strict';
import test from 'node:test';
import {createRpcFixture} from './helpers/rpc-fixture.mjs';
import {createBrowserFixture,inspectPage,selectOperationsCompetition} from './helpers/browser-fixture.mjs';
import {planningPlayers} from './helpers/planning-fixture.mjs';

test('planning tab stores dates and safely assigns the confirmed shortlist at mobile and desktop sizes',async()=>{
  const api=await createRpcFixture(),qa=await createBrowserFixture({apiHandler:api.handle,pagesHeaders:true});
  try{
    await planningPlayers(api,'KCR');
    const scoreSnapshot=()=>api.db.prepare('SELECT * FROM scores ORDER BY id').all();
    const before=scoreSnapshot();
    const page=await qa.page(320,820,{hasTouch:true,reducedMotion:'reduce'});
    await page.addInitScript(token=>localStorage.setItem('kclAssessmentSession',JSON.stringify({judgeToken:token})),api.actor.judgeToken);
    await page.goto(qa.origin+'/assessment/?workspace=judge');
    await selectOperationsCompetition(page,'KCR');
    await page.getByRole('button',{name:'일정·진출',exact:true}).click();
    const card=page.locator('#admin-section-planning .competition-planning[data-planning-code=KCR]');
    const first=card.getByLabel('예선 시작일',{exact:true}),preview=card.getByRole('button',{name:'순위에서 진출자 확인',exact:true});
    await first.waitFor();
    await first.fill('2027-04-02');await card.getByLabel('예선 종료일 (선택)').fill('2027-04-03');
    await card.getByLabel('결선 시작일',{exact:true}).fill('2027-04-09');
    await card.getByLabel('결선 진출 인원',{exact:true}).fill('2');
    assert.equal(await card.getByLabel('결선 첫 배정 번호',{exact:true}).inputValue(),'201');
    assert.equal(await preview.isDisabled(),true);
    await card.getByRole('button',{name:'일정·진출 기준 저장',exact:true}).click();
    await card.getByRole('status').getByText('일정과 진출 기준을 저장했습니다.',{exact:false}).waitFor();
    await preview.click();
    const entries=card.locator('.planning-candidates li');
    await entries.first().waitFor();
    assert.deepEqual(await entries.locator(':scope>b').allTextContents(),['201번','202번']);
    const assign=card.getByRole('button',{name:'2명·팀 배정',exact:true});
    assert.equal(await assign.isDisabled(),true);
    await card.getByRole('checkbox',{name:/순위에 없는 1명·팀/}).check();
    assert.equal(await assign.isEnabled(),true);
    for(const width of [320,390,768,1440]){
      await page.setViewportSize({width,height:820});
      const state=await inspectPage(page);
      assert.equal(state.pageOverflow,false,'planning at '+width+'px');
      assert.deepEqual(state.overflow,[],'controls visible at '+width+'px');
    }
    await assign.click();
    await card.getByRole('status').getByText('결선 진출자 2명·팀을 배정했습니다.',{exact:false}).waitFor();
    await preview.click();
    await card.getByRole('status').getByText('기존 결선 진출자 명단이 있습니다.',{exact:false}).waitFor();
    await page.locator('#admin-workspace-competition [data-kcl-code=KBC]').click();
    const kbc=page.locator('#admin-section-planning .competition-planning[data-planning-code=KBC]');
    await kbc.getByLabel('본선 시작일',{exact:true}).waitFor();
    assert.equal(await kbc.getByLabel('예선 시작일',{exact:true}).inputValue(),'');
    assert.equal(await kbc.getByLabel('배정할 회차').getByRole('option').count(),2);
    await page.locator('#admin-workspace-competition [data-kcl-code=KCR]').click();
    assert.equal(await first.inputValue(),'2027-04-02');
    assert.deepEqual(scoreSnapshot(),before);
    assert.deepEqual(page.qaErrors,[]);assert.deepEqual(page.qaMissing,[]);

    await api.rpc('upsertOperatorAccount',{name:'일정 팀장 QA',phone:'01033802201',accountType:'TEAMLEAD',role:'대회팀장',access:'MOB'},api.actor);
    const lead=await api.rpc('judgeLogin','일정 팀장 QA','01033802201');
    const team=await qa.page(390);
    await team.addInitScript(token=>localStorage.setItem('kclAssessmentSession',JSON.stringify({judgeToken:token})),lead.judgeToken);
    await team.goto(qa.origin+'/assessment/?competition=MOB&workspace=team');
    await team.locator('#pTeam.active .competition-planning summary').click();
    await team.locator('#pTeam.active').getByLabel('예선 시작일',{exact:true}).waitFor();
    assert.deepEqual(await team.locator('#pTeam.active .competition-planning').evaluateAll(cards=>cards.map(card=>card.dataset.planningCode)),['MOB']);
    assert.deepEqual(team.qaErrors,[]);assert.deepEqual(team.qaMissing,[]);
  }finally{await qa.close();api.close();}
});
