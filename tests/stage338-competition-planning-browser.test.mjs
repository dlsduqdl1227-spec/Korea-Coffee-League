import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {createRpcFixture} from './helpers/rpc-fixture.mjs';
import {createBrowserFixture,inspectPage,selectOperationsCompetition} from './helpers/browser-fixture.mjs';
import {planningPlayers,addPlanningScore} from './helpers/planning-fixture.mjs';

test('planning tab stores dates and safely assigns the confirmed shortlist at mobile and desktop sizes',async()=>{
  const api=await createRpcFixture(),qa=await createBrowserFixture({apiHandler:api.handle,pagesHeaders:true});
  try{
    await planningPlayers(api,'KCR');
    await api.rpc('upsertParticipant',{competitionCode:'KCR',name:'추가 선수',phone:'01033800501',prelimCupNo:'5'},api.actor);
    addPlanningScore(api,'KCR','5',5);
    for(let i=6;i<=42;i++){
      await api.rpc('upsertParticipant',{competitionCode:'KCR',name:'테스트 선수 '+i,phone:'0103381'+String(i).padStart(4,'0'),prelimCupNo:String(i)},api.actor);
      addPlanningScore(api,'KCR',String(i),(43-i)/10);
    }
    const scoreSnapshot=()=>api.db.prepare('SELECT * FROM scores ORDER BY id').all();
    const before=scoreSnapshot();
    const page=await qa.page(320,820,{hasTouch:true,reducedMotion:'reduce'});
    await page.addInitScript(token=>localStorage.setItem('kclAssessmentSession',JSON.stringify({judgeToken:token})),api.actor.judgeToken);
    await page.goto(qa.origin+'/assessment/?workspace=judge');
    await selectOperationsCompetition(page,'KCR');
    await page.getByRole('button',{name:'대회 설정',exact:true}).click();
    const card=page.locator('#admin-section-planning .competition-planning[data-planning-code=KCR]');
    const first=card.getByLabel('예선 시작일',{exact:true}),preview=card.getByRole('button',{name:'진출자 선택',exact:true});
    await first.waitFor();
    await first.fill('2027-04-02');await card.getByLabel('예선 종료일 (선택)').fill('2027-04-03');
    await card.getByLabel('결선 시작일',{exact:true}).fill('2027-04-09');
    await card.getByLabel('결선 진출 인원',{exact:true}).fill('2');
    assert.equal(await card.getByLabel(/배정 번호/).count(),0);
    assert.equal(await preview.isDisabled(),true);
    await card.getByRole('button',{name:'일정·진출 기준 저장',exact:true}).click();
    await card.getByRole('status').getByText('일정과 진출 기준을 저장했습니다.',{exact:false}).waitFor();
    await preview.click();
    const entries=card.locator('.planning-candidates li');
    await entries.first().waitFor();
    assert.deepEqual(await entries.locator('b').allTextContents(),Array.from({length:40},(_,i)=>(i+1)+'위'));
    const list=card.locator('.planning-candidates');
    assert.equal(await list.evaluate(el=>el.scrollHeight<=el.clientHeight+1),true,'no nested scrollbar');
    await entries.nth(39).locator('label').click();
    assert.equal(await entries.nth(39).locator('input').isChecked(),true);
    await card.getByText('선택 해제',{exact:true}).click();
    const assign=card.getByRole('button',{name:'결선 진출 확정',exact:true});
    assert.equal(await entries.locator('input:checked').count(),0);
    await card.getByText('상위 2명 선택').click();
    assert.equal(await entries.locator('label:visible').count(),40);
    assert.equal(await entries.locator('input:checked').count(),2);
    await entries.nth(1).locator('label').click();
    const search=card.getByRole('searchbox');
    await search.fill('추가');
    await entries.filter({hasText:'추가 선수'}).locator('label').click();
    await card.getByText('선택만 보기').click();
    assert.deepEqual(await entries.locator('label:visible b').allTextContents(),['1위','3위']);
    assert.equal(await assign.isDisabled(),true);
    await card.getByRole('checkbox',{name:/순위에 없는 1명/}).check();
    assert.equal(await assign.isEnabled(),true);
    fs.mkdirSync('tmp/stage346-qa',{recursive:true});
    for(const width of [320,390,768,1440]){
      await page.setViewportSize({width,height:820});
      const state=await inspectPage(page);
      assert.equal(state.pageOverflow,false,'planning at '+width+'px');
      assert.deepEqual(state.overflow,[],'controls visible at '+width+'px');
      await card.locator('.planning-result').screenshot({path:'tmp/stage346-qa/picker-'+width+'.png'});
    }
    await assign.click();
    await card.getByRole('status').getByText('결선 진출자 2명·팀을 배정했습니다.',{exact:false}).waitFor();
    assert.deepEqual(api.db.prepare("SELECT prelim_cup_no FROM participants WHERE competition_code='KCR' AND final_cup_no<>'' ORDER BY final_cup_no").all().map(p=>p.prelim_cup_no),['5','2']);
    await preview.click();
    await card.getByRole('status').getByText('기존 결선 진출자 명단이 있습니다.',{exact:false}).waitFor();
    await page.locator('#admin-workspace-competition [data-kcl-code=KBC]').click();
    const kbc=page.locator('#admin-section-planning .competition-planning[data-planning-code=KBC]');
    await kbc.getByLabel('본선 시작일',{exact:true}).waitFor();
    assert.equal(await kbc.getByLabel('예선 시작일',{exact:true}).inputValue(),'');
    assert.equal(await kbc.getByLabel('진출 단계').getByRole('option').count(),2);
    await page.locator('#admin-workspace-competition [data-kcl-code=KCR]').click();
    assert.equal(await first.inputValue(),'2027-04-02');
    assert.deepEqual(scoreSnapshot(),before);
    assert.deepEqual(page.qaErrors,[]);assert.deepEqual(page.qaMissing,[]);

    await api.rpc('upsertOperatorAccount',{name:'일정 팀장 QA',phone:'01033802201',accountType:'TEAMLEAD',role:'대회팀장',access:'MOB'},api.actor);
    const lead=await api.rpc('judgeLogin','일정 팀장 QA','01033802201');
    const team=await qa.page(390);
    await team.addInitScript(token=>localStorage.setItem('kclAssessmentSession',JSON.stringify({judgeToken:token})),lead.judgeToken);
    await team.goto(qa.origin+'/assessment/?competition=MOB&workspace=team');
    await team.locator('#pTeam.active [data-team-step=planning]').click();
    await team.locator('#pTeam.active').getByLabel('예선 시작일',{exact:true}).waitFor();
    assert.deepEqual(await team.locator('#pTeam.active .competition-planning').evaluateAll(cards=>cards.map(card=>card.dataset.planningCode)),['MOB']);
    assert.deepEqual(team.qaErrors,[]);assert.deepEqual(team.qaMissing,[]);
  }finally{await qa.close();api.close();}
});

test('saving today in the schedule opens MOB without a second setting or a separate preliminary date',async()=>{
  const api=await createRpcFixture(),qa=await createBrowserFixture({apiHandler:api.handle,pagesHeaders:true});
  try{
    await api.rpc('updateCompetitionAdminSettings',{code:'MOB',currentRound:'결선',isActive:false},api.actor);
    const page=await qa.page(320,820,{hasTouch:true,reducedMotion:'reduce'});
    await page.addInitScript(token=>localStorage.setItem('kclAssessmentSession',JSON.stringify({judgeToken:token})),api.actor.judgeToken);
    await page.goto(qa.origin+'/assessment/?workspace=judge');
    await selectOperationsCompetition(page,'MOB','planning');
    const settings=page.locator('#admin-config-card-MOB');
    assert.equal(await settings.getByLabel('대회 오픈',{exact:true}).count(),0);
    assert.equal(await settings.getByLabel('대회명',{exact:true}).isVisible(),true);
    const card=page.locator('#admin-section-planning [data-planning-code=MOB]');
    const date=card.getByLabel('예선 시작일',{exact:true});await date.waitFor();
    assert.equal(await card.getByText('예선 평가일',{exact:true}).count(),0);
    const today=new Date(Date.now()+9*60*60*1000).toISOString().slice(0,10);
    await date.fill(today);
    assert.equal(await card.getByLabel('일정에 맞춰 평가 자동 오픈',{exact:true}).isChecked(),true);
    assert.equal(await card.getByLabel('평가 구분',{exact:true}).isVisible(),false);
    const save=card.getByRole('button',{name:'일정·진출 기준 저장',exact:true});await save.click();
    await card.getByText('예선 평가 중',{exact:true}).waitFor();
    await page.waitForFunction(()=>_adminConsole.configs.find(c=>c.code==='MOB')?.currentRound==='예선'&&_adminConsole.configs.find(c=>c.code==='MOB')?.isActive);
    for(const width of [320,768,1440]){
      await page.setViewportSize({width,height:820});
      const layout=await inspectPage(page);assert.equal(layout.pageOverflow,false);assert.deepEqual(layout.overflow,[]);
    }
    assert.deepEqual(page.qaErrors,[]);assert.deepEqual(page.qaMissing,[]);
  }finally{await qa.close();api.close();}
});

test('KTCC team lead edits schedule and session topics within one tab without losing either draft',async()=>{
  const api=await createRpcFixture(),qa=await createBrowserFixture({apiHandler:api.handle,pagesHeaders:true});
  try{
    await api.rpc('updateCompetitionAdminSettings',{code:'KTCC',currentRound:'결선',isActive:false},api.actor);
    await api.rpc('upsertOperatorAccount',{name:'KTCC 설정 QA',phone:'01033802401',accountType:'TEAMLEAD',role:'대회팀장',access:'KTCC'},api.actor);
    const lead=await api.rpc('judgeLogin','KTCC 설정 QA','01033802401');
    const page=await qa.page(390,900,{hasTouch:true,reducedMotion:'reduce'});
    await page.addInitScript(token=>localStorage.setItem('kclAssessmentSession',JSON.stringify({judgeToken:token})),lead.judgeToken);
    await page.goto(qa.origin+'/assessment/?competition=KTCC&workspace=team');
    const team=page.locator('#pTeam.active [data-team-competition=KTCC]');
    await team.getByRole('button',{name:'대회 설정',exact:true}).click();
    assert.deepEqual(await team.locator('.team-steps button').allTextContents(),['대회 설정','평가·결과']);
    assert.equal(await team.getByRole('heading',{name:'세션별 주제',exact:true}).isVisible(),true);
    assert.equal(await team.locator('[data-act=eval]').isVisible(),false);
    const today=new Date(Date.now()+9*3600000).toISOString().slice(0,10);
    const nextDay=new Date(Date.now()+33*3600000).toISOString().slice(0,10);
    const draftTopic='수정 중인 커핑 주제';
    const topic=team.locator('#team-cfg-ktcc-theme-qual-section1-KTCC'),date=team.getByLabel('예선 시작일',{exact:true});
    await topic.fill(draftTopic);await date.fill(today);
    await team.getByRole('button',{name:'일정·진출 기준 저장',exact:true}).click();
    await page.waitForFunction(()=>_configs.some(c=>c.code==='KTCC'&&c.currentRound==='예선'&&c.isActive));
    assert.equal(await topic.inputValue(),draftTopic);
    assert.equal(await date.inputValue(),today);
    await date.fill(nextDay);
    await team.getByRole('button',{name:'세션 주제 저장',exact:true}).click();
    await page.waitForFunction(topic=>_configs.find(c=>c.code==='KTCC')?.optionSettings?.ktccThemes?.qual?.section1===topic,draftTopic);
    assert.equal(await date.inputValue(),nextDay);
    assert.equal((await api.rpc('getCompetitionPlanning',{competitionCode:'KTCC'},lead)).plan.dates.예선.start,today);
    assert.deepEqual(page.qaErrors,[]);assert.deepEqual(page.qaMissing,[]);
  }finally{await qa.close();api.close();}
});

test('scheduled KBC opens the main day by date without a numbered day selector',async()=>{
  const api=await createRpcFixture(),qa=await createBrowserFixture({apiHandler:api.handle});
  try{
    const today=new Date(Date.now()+9*3600000).toISOString().slice(0,10);
    const tomorrow=new Date(Date.now()+33*3600000).toISOString().slice(0,10);
    for(const [i,date] of [today,tomorrow].entries())await api.rpc('upsertParticipant',{
      competitionCode:'KBC',name:'본선 날짜 QA '+i,phone:'0103380360'+i,mainCupNo:String(i+1),extra:{roundSchedules:{본선:{date}}}
    },api.actor);
    const plan=await api.rpc('getCompetitionPlanning',{competitionCode:'KBC'},api.actor);
    plan.plan.opening={mode:'schedule'};plan.plan.dates.본선={start:today,end:tomorrow};
    await api.rpc('saveCompetitionPlanning',plan,api.actor);
    const page=await qa.page(390);
    await page.goto(qa.origin+'/assessment/');await page.evaluate(actor=>{_judge=actor;loadAdminPanel();},api.actor);
    await selectOperationsCompetition(page,'KBC');
    await page.locator('#admin-comp-list [data-workspace-competition=KBC] [data-act=eval]').click();
    await page.getByText('본선 · '+today,{exact:true}).waitFor();
    assert.equal(await page.locator('#kbc-main-day-wrap').isVisible(),false);
    await page.waitForFunction(()=>document.querySelectorAll('#kbc-participant-select option').length===2);
    assert.match(await page.locator('#kbc-participant-select').innerText(),/본선 날짜 QA 0/);
    assert.doesNotMatch(await page.locator('#kbc-participant-select').innerText(),/본선 날짜 QA 1/);
    assert.deepEqual(page.qaErrors,[]);
  }finally{await qa.close();api.close();}
});

test('IKRC station editor accepts the same individual cup mode as KCR',async()=>{
  const api=await createRpcFixture(),qa=await createBrowserFixture({includePaused:true,apiHandler:api.handle});
  try{
    await api.rpc('updateCompetitionAdminSettings',{code:'IKRC',currentRound:'예선',isActive:true},api.actor);
    const page=await qa.page(390);
    await page.goto(qa.origin+'/assessment/');await page.evaluate(actor=>{_judge=actor;loadAdminPanel();},api.actor);
    await selectOperationsCompetition(page,'IKRC','stations');
    const panel=page.locator('#admin-station-editor-IKRC');
    const first=panel.locator('[data-ikrc-station-row]').first();await first.locator('summary').click();
    await first.locator('[data-field=cupSelection]').selectOption('individual');
    await first.locator('[data-field=cupNumbers]').fill('A-17, 2, A-94');
    assert.equal(await first.locator('[data-field=start]').isVisible(),false);
    assert.match(await first.locator('[data-station-summary]').innerText(),/A-17, A-2, A-94/);
    const saved=page.waitForResponse(r=>r.request().postDataJSON()?.action==='saveIkrcStationSettings');
    await panel.locator('[data-save-ikrc-stations]').click();
    assert.equal((await (await saved).json()).success,true);
    const cups=await api.rpc('getStationCupParticipants','IKRC','예선',api.actor);
    assert.deepEqual(cups.stations[0].cups.map(entry=>entry.unit),['A-17','A-2','A-94']);
    assert.deepEqual(page.qaErrors,[]);
  }finally{await qa.close();api.close();}
});
