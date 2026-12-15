import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createBrowserFixture,inspectPage,selectOperationsCompetition} from './helpers/browser-fixture.mjs';
import {createRpcFixture} from './helpers/rpc-fixture.mjs';

const api=await createRpcFixture();const qa=await createBrowserFixture({includePaused:true,apiHandler:api.handle});
fs.mkdirSync('tmp/rounds-qa',{recursive:true});
try{
  for(const width of [360,768,1440]){
    const page=await qa.page(width);
    await page.goto(qa.origin+'/assessment/');
    await page.evaluate(actor=>{_judge=actor;loadAdminPanel();},api.actor);
    for(const code of ['KBC','MOC','MOB','KCAC','IKRC','KCR','KTCC']){
      await selectOperationsCompetition(page,code,'planning');
      const card=page.locator('#admin-section-planning [data-planning-code='+code+']');
      const round=card.getByLabel('평가 구분',{exact:true});
      await round.waitFor();
      assert.deepEqual(await round.locator('option').allTextContents(),['KBC','MOC'].includes(code)?['예선','본선','결선']:['예선','결선']);
      if(!['KBC','MOC'].includes(code))continue;
      await round.selectOption('결선');
      const response=page.waitForResponse(r=>r.url().includes('/api/rpc')&&r.request().postDataJSON()?.action==='saveCompetitionPlanning');
      await card.getByRole('button',{name:'일정·진출 기준 저장',exact:true}).click();
      assert.equal((await (await response).json()).success,true);
      await page.waitForFunction(code=>_adminConsole.configs.find(c=>c.code===code)?.currentRound==='결선',code);
    }
    await selectOperationsCompetition(page,'KBC','planning');
    await page.screenshot({path:'tmp/rounds-qa/admin-'+width+'.png'});
    assert.equal((await inspectPage(page)).pageOverflow,false);
    // Reuse the real API with a team-lead-shaped UI actor; auth remains local-only.
    await page.evaluate(actor=>{_judge={judgeToken:actor.judgeToken,name:'QA 팀장',phone:actor.phone,type:'TEAMLEAD',accountType:'TEAMLEAD',role:'대회팀장',access:'KBC,MOC',accountTypeMap:{KBC:'TEAMLEAD',MOC:'TEAMLEAD'},roleMap:{KBC:'대회팀장',MOC:'대회팀장'}};loadTeamPanel();},api.actor);
    await page.locator('[data-team-competition=KBC] [data-team-step=planning]').click();
    const team=page.locator('[data-team-competition=KBC] .competition-planning');
    const stage=team.getByLabel('평가 구분',{exact:true});
    await stage.waitFor();
    assert.equal(await team.getByLabel('본선 평가 날짜',{exact:true}).isVisible(),false);
    assert.equal(await stage.inputValue(),'결선');
    await stage.selectOption('본선');
    await team.getByLabel('본선 평가 날짜',{exact:true}).fill('2027-01-04');
    const saved=page.waitForResponse(r=>r.url().includes('/api/rpc')&&r.request().postDataJSON()?.action==='saveCompetitionPlanning');
    await team.getByRole('button',{name:'일정·진출 기준 저장',exact:true}).click();
    assert.equal((await (await saved).json()).success,true);
    await team.getByLabel('본선 평가 날짜',{exact:true}).waitFor();
    assert.equal((await api.rpc('getConfig')).configs.find(c=>c.code==='KBC').currentRound,'본선');
    await page.screenshot({path:'tmp/rounds-qa/team-'+width+'.png'});
    assert.equal((await inspectPage(page)).pageOverflow,false);
    // Same scoring form in both stages; only storage/draft identities differ.
    await page.evaluate(actor=>{_judge=actor;refreshParticipantAssignmentsForActiveComp_=()=>{};},api.actor);
    const kbc=[];const moc=[];
    for(const round of ['본선','결선']){
      kbc.push(await page.evaluate(round=>{hideOverlay();_selComp={code:'KBC',currentRound:round};startKbc();const attrs=KBC_SERVICE.concat(KBC_ESPRESSO,KBC_SIGNATURE_SENSORY,KBC_MACHINE);attrs.forEach(a=>document.getElementById(a.id).value='5');calcKbcTotal();return {attrs:attrs.map(a=>[a.id,a.weight||1]),total:document.getElementById('kbc-total').textContent,key:kclDraftKey_('KBC')};},round));
      moc.push(await page.evaluate(round=>{_selComp={code:'MOC',currentRound:round};initMocTargets([1]);return {cups:[_moc.s1Cups.length,_moc.s2Cups.length],limit:mocTimeLimitMs_(),key:kclDraftKey_('MOC')};},round));
    }
    assert.deepEqual(kbc[0].attrs,kbc[1].attrs);assert.equal(Number(kbc[0].total),60);assert.equal(Number(kbc[1].total),60);assert.notEqual(kbc[0].key,kbc[1].key);
    assert.deepEqual(moc[0].cups,[6,6]);assert.deepEqual(moc[1].cups,[6,6]);assert.equal(moc[0].limit,360000);assert.equal(moc[1].limit,360000);assert.notEqual(moc[0].key,moc[1].key);
    assert.deepEqual(page.qaErrors,[]);await page.close({runBeforeUnload:false});
    console.log('Stage206 shared final admin/team UI, canonical saves and score-sheet parity passed at '+width+'px.');
  }
}finally{await qa.close();api.close();}
