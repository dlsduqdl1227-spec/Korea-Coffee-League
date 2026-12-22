import test from 'node:test';
import assert from 'node:assert/strict';
import {createBrowserFixture} from './helpers/browser-fixture.mjs';
import {createRpcFixture} from './helpers/rpc-fixture.mjs';

test('KCAC live desk: mobile start, assigned seats, pending head, ranking and debrief',async t=>{
  const api=await createRpcFixture(),{actor,rpc}=api;
  const qa=await createBrowserFixture({pagesHeaders:true,apiHandler:api.handle});
  t.after(async()=>{await qa.close();api.close()});
  for(let i=0;i<10;i++)await rpc('upsertOperatorAccount',{access:'KCAC',accountType:'JUDGE',role:i<2?'헤드 심사위원':'패턴 심사위원',name:'패널'+i,phone:'0109020000'+i},actor);
  const {judges,revision}=await rpc('getKcacPanel2027',actor);
  const ids=judges.map(j=>j.id);
  await rpc('saveKcacPanel2027',{revision,heads:ids.slice(0,2),patterns:ids.slice(2),sensory:ids.slice(2,6)},actor);
  await rpc('upsertParticipant',{competitionCode:'KCAC',name:'블라인드선수',phone:'01090372011',uniqueNo:'10',prelimCupNo:'1',finalCupNo:'1'},actor);
  const p=await qa.page(375,667,{isMobile:true,hasTouch:true,reducedMotion:'reduce'});
  p.setDefaultTimeout(10000);
  // A role called 운영팀장 must not fall through to the general 운영진 restriction.
  await rpc('upsertOperatorAccount',{access:'KCAC',accountType:'TEAMLEAD',role:'운영팀장',name:'담당팀장',phone:'01090200088'},actor);
  const lead=await rpc('judgeLogin','담당팀장','01090200088');
  await rpc('updateCompetitionAdminSettings',{code:'KCAC',currentRound:'예선',isActive:true},actor);
  await p.goto(qa.origin+'/assessment/?workspace=team&competition=KCAC');
  await p.evaluate(lead=>{_judge=lead;hideOverlay();showPanel('pTeam');loadTeamPanel();},lead);
  const team=p.locator('[data-team-competition=KCAC]');
  await team.locator('[data-act=eval]').click();
  await p.locator('[data-cup="0"]').click();
  assert.equal(await p.locator('dialog[open] [data-seat]').count(),3);
  await p.locator('dialog[open] [data-action=close]').click();
  await team.locator('[data-act=paper-entry]').click();
  await p.locator('#paper-participant').selectOption({index:1});
  await p.locator('#paper-select-all').click();
  assert.equal(await p.locator('#paper-roster input:checked').count(),3);
  await p.addInitScript(a=>{
    localStorage.setItem('kclAdminActor',JSON.stringify(a));
    localStorage.setItem('kclAssessmentSession',JSON.stringify({judgeToken:a.judgeToken}));
  },actor);
  const sheet=p.locator('dialog.kc27[open]').last();
  const cmd=key=>sheet.locator('[data-action="'+key+'"]').click();
  const next=()=>cmd('next');
  async function start(currentRound){
    await rpc('updateCompetitionAdminSettings',{code:'KCAC',currentRound,isActive:true},actor);
    await p.goto(qa.origin+'/assessment/?admin=1&competition=KCAC&step=run');
    await p.locator('#admin-tab-run[aria-pressed=true]').waitFor();
    assert.deepEqual(await p.evaluate(()=>KCLCompetitions.all.filter(KCLCompetitions.isListed).map(c=>c.code).sort()),['KBC','KCAC','KCR','KTCC','MOB','MOC']);
    const card=p.locator('[data-workspace-competition=KCAC]:visible');
    await card.getByText('대회 평가 시작',{exact:true}).click();
    await sheet.locator('[data-cup="0"]').click();
    assert.doesNotMatch(await sheet.innerText(),/블라인드선수|미리보기/);
  }
  const pick=key=>sheet.locator('[data-seat="'+key+'"]').click();
  const rated=async n=>{
    for(let i=0;i<n;i++){
      await sheet.locator('.kc-five:not(.kc-steps) [data-point="4"]').click();
      await next();
    }
  };
  const submitted=async()=>{
    await next();
    // The active score form also announces local drafts. Only the desk confirms a server save.
    await sheet.locator('p[role=status]:not([data-hint]), [role=alert]:not(:empty)').first().waitFor();
    assert.match(await sheet.innerText(),/저장 완료/);
  };
  const rank=async round=>(await rpc('getRanking','KCAC',actor,round)).ranking;
  await start('예선');
  for(const seat of ['head','pattern1','pattern2']){
    await pick(seat);await rated(5);await submitted();
    assert.equal((await rank('예선')).length,0);
    if(seat!=='pattern2')assert.equal(await sheet.locator('[data-seat=head]').isDisabled(),true);
  }
  await pick('head');
  await sheet.locator('[data-decision=min]').fill('4');
  await sheet.locator('[data-decision=sec]').fill('59');
  await sheet.locator('[data-decision=pairs]').fill('5');
  await next();await submitted();
  await cmd('close');
  await start('결선');
  for(const seat of ['sensory1','sensory2','head']){
    await pick(seat);
    await sheet.locator('[data-note]').first().waitFor();
    for(const input of await sheet.locator('[data-check]').all())await input.check();
    await next();
    if(seat==='head'){
      for(const input of await sheet.locator('[data-check]').all())await input.check();
      await next();await rated(8);
      await sheet.locator('[data-decision=min]').fill('9');
      await sheet.locator('[data-decision=sec]').fill('02.0');
      await sheet.locator('[data-decision=technique]').selectOption('프리푸어');await next();
    }else await rated(4);
    await submitted();
    if(seat!=='head')assert.equal((await rank('결선')).length,0);
  }
  await cmd('close');
  await p.locator('[data-workspace-competition=KCAC]:visible [data-act=review]').click();
  await p.locator('#review-admin-round').selectOption('결선');
  const row=p.locator('#review-list .review-item').filter({hasText:'센서리 ①'}).first();
  await row.locator('.review-edit-btn').click();
  await next();
  await sheet.locator('.kc-five:not(.kc-steps) [data-point="5"]').click();
  await sheet.locator('nav button').last().click();
  await sheet.locator('[data-comment]').fill('검수 후 단맛이 더 또렷합니다.');
  const edit=p.waitForResponse(r=>r.url().includes('/api/rpc')&&r.request().postDataJSON()?.action==='resubmitFinalEvaluations');
  await next();
  const result=await(await edit).json();
  assert.ok(result.success,result.message);
  for(const round of ['예선','결선']){
    const ranked=await rank(round);
    assert.equal(ranked.length,1);
    const report=await rpc('getAdminDebriefPreview','KCAC','1',round,actor);
    assert.equal(report.scores.length,3);
    assert.equal(report.rankInfos[0].totalScore,ranked[0].score);
    if(round==='결선')assert.ok(ranked[0].score>80);
    await publicReport(api,p,qa.origin,'KCAC',round,'블라인드선수',ranked[0].score,3);
    assert.doesNotMatch(JSON.stringify(report.scores),/패널[0-9]|paperEntryAudit|kcac-live/);
  }
  assert.deepEqual(p.qaErrors,[]);
});

// Seed only the disposable OTP table. Never contact the SMS provider.
async function publicReport(api,p,origin,code,round,username,expected,count=1){
  api.db.prepare("UPDATE competitions SET debriefing=1,option_settings=json_set(option_settings,'$.debriefingPhases',json_array(?)) WHERE code=?").run(round,code);
  api.db.prepare('INSERT INTO otps(competition_code,name,phone,otp,expires_at) VALUES(?,?,?,?,?)').run(code,username,'01090372011','219219','2099-01-01T00:00:00Z');
  await p.goto(origin+'/debriefing/');
  await p.waitForFunction(()=>_configs.length>0);
  await p.evaluate(({code,round,username})=>{
    _compCode=code;_name=username;_phone='01090372011';_requestedDebriefPhase=round;
    showPanel(document.getElementById('inp-otp').closest('.panel').id);
  },{code,round,username});
  await p.locator('#inp-otp').fill('219219');
  const response=p.waitForResponse(r=>r.url().includes('/api/rpc')&&r.request().postDataJSON()?.action==='verifyOTP');
  await p.locator('#btn-verify').click();
  const visible=await(await response).json();
  assert.ok(visible.success,visible.message);
  assert.equal(visible.scores.length,count);
  assert.ok(visible.scores.every(s=>s.round===round));
  assert.equal(visible.rankInfos[0].totalScore,expected);
  assert.doesNotMatch(JSON.stringify(visible.scores),/paperEntryAudit|kcac-live|judgeToken|judgePhone/);
  await p.locator('#pResult .rank-box').first().waitFor();
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
  assert.deepEqual(p.qaErrors,[]);
}

test('mobile scoring: assigned judge/staff, signature, registration, correction, standings and participant report',async()=>{
  const api=await createRpcFixture(),{actor,rpc}=api;
  const qa=await createBrowserFixture({apiHandler:api.handle,pagesHeaders:true});
  try{
  for (const code of ['KBC','MOB','MOC','KTCC','KCR']){
  const p=await qa.page(390,844,{isMobile:true,hasTouch:true,reducedMotion:'reduce'});p.setDefaultTimeout(10000);
  try{
      const round='예선',unit='1';
      const station={id:'station1',label:'스테이션 1',prefix:'KCR',start:1,end:1,useForCompetition:true,useForCalibration:true,process:'Blending'};
      const opts=code==='KCR'?{kcrProcesses:{blending:true},kcrStations:{byRound:{예선:[station]},stations:[station]}}:{};
      await rpc('upsertParticipant',{competitionCode:code,name:'검증선수',teamName:'테스트팀',phone:'01090372011',uniqueNo:'1',prelimCupNo:'1',mainCupNo:'1',finalCupNo:'1'},actor);
      await rpc('updateCompetitionAdminSettings',{code,currentRound:round,isActive:true,optionSettings:opts},actor);
      const staff=code==='MOC'||code==='KTCC',name=code+'모바일',phone='0109999037'+['KBC','MOB','MOC','KTCC','KCR'].indexOf(code);
      await rpc('upsertOperatorAccount',{access:code,accountType:staff?'STAFF':'JUDGE',role:staff?'운영진':'센서리 심사위원',name,phone},actor);
      const judge=await rpc('judgeLogin',name,phone);
      const cfg=(await rpc('getConfig')).configs.find(c=>c.code===code);
      await p.goto(qa.origin+'/assessment/');
      await p.evaluate(({judge,cfg})=>{_judge=judge;_configs=[cfg];_selComp=cfg;hideOverlay();renderCompList();showPanel('pSelect');}, {judge,cfg});
      await p.locator(code==='KCR'?'[data-kcr-mode=eval]':'#btn-eval').click();
      const form=p.locator('.eval-wrap.active'),next=()=>form.locator('.evaluation-flow-next').click();

      if(staff||['KBC','MOB'].includes(code)){
       const picker=p.locator('select.participant-picker:visible').first();
       await picker.selectOption({index:1});
       if(staff){
        const title=code==='MOC'?'Moc':'Ktcc';
        await p.locator('[onclick="add'+title+'Target()"]').click();
        await p.locator('[onclick="start'+title+'Single()"]').click();
       }
      }
    if(code==='KCR')await form.waitFor(); // A single open station starts after the roster check.
      if(staff){
       const ox=p.locator('.kcl-placard');
       await form.locator('[data-ox-start]').click();
       for(const mark of (code==='MOC'?'OOXO':'OXXOOO')){
         await ox.locator('[data-answer='+mark+']').click();
         await ox.locator('[data-next]').click();
       }
      }else {
        const cupping=code==='KCR';
        const steps=cupping?6:8;
        for(let i=0;i<steps;i++){
          const slider=form.locator('input[type=range]:visible').first();
          if(await slider.count())await slider.press('ArrowRight');
          const note=form.locator('textarea:visible').first();
          if(await note.count())await note.fill('밸런스와 여운이 깔끔합니다.');
          await next();
        }
        if(cupping){
          const note=form.locator('textarea:visible').first();
          if(await note.count())await note.fill('산미와 단맛의 조화가 좋습니다.');
        }
      }
      if(code==='KBC'){
        assert.equal(await p.locator('#kbc-end-time').isVisible(),false,'sensory judges submit without the official clock');
        assert.equal(await p.locator('#eval-disq-panel-kbc').count(),0);
      }
      if(code==='MOC')await p.locator('#moc-end-time').fill('04:20.00');
      if(code==='KTCC')await p.locator('#ktcc-end-min').fill('4');
      const saved=p.waitForResponse(r=>r.url().includes('/api/rpc')&&r.request().postDataJSON()?.action?.startsWith('submit'));
      if(code==='KCR')await form.getByText('평가완료',{exact:true}).first().click();

      else await next();
      if(staff){
       const canvas=p.locator('#sigCanvas');await canvas.waitFor();
       const b=await canvas.boundingBox();
       await p.mouse.move(b.x+20,b.y+15);await p.mouse.down();await p.mouse.move(b.x+90,b.y+60,{steps:4});await p.mouse.up();
       await p.locator('[onclick="confirmSignature()"]').click();
      }

      const data=await(await saved).json();if(!data.success)throw Error(data.message);
      const manager={...actor,reviewScope:'manage',manageReview:true,round};
      const before=(await rpc('getRanking',code,actor,round)).ranking;
      const rev=await rpc('getReviewList',code,manager);
      const report=await rpc('getAdminDebriefPreview',code,unit,round,actor);
      assert.equal(rev.list.length,1);
      assert.equal(report.scores.length,1);
      assert.equal(before.length,1);
      assert.equal(report.rankInfos[0].totalScore,before[0].score);
      if(staff)assert.equal(before[0].score,code==='KTCC'?6:3);
      await p.goto(qa.origin+'/assessment/');
      await p.evaluate(({actor,cfg})=>{_judge=actor;_selComp=cfg;hideOverlay();goReviewByCode(cfg.code,cfg.code,'pAdmin','예선');},{actor,cfg});

      await p.locator('#review-list .review-edit-btn').first().click();
      await p.locator('#review-edit-save-only').waitFor();

      if(staff){
       const idx=rev.headers.indexOf(code==='MOC'?'정답수':'Section1 정답수');
       const count=p.locator('#review-edit-fields input:visible[data-col="'+idx+'"]').first();await count.fill('2');await count.blur();
      }
      const field=p.locator('#review-edit-fields textarea[data-col="'+rev.headers.indexOf('종합코멘트')+'"]');
      if(await field.isVisible())await field.fill('검수완료 '+code+' 실제 의견을 입력합니다.');
      const slider=p.locator('#review-edit-fields input[id^=review-eval-range]:visible').first();
      if(await slider.count())await slider.press('End');
      const upd=p.waitForResponse(r=>r.url().includes('/api/rpc')&&r.request().postDataJSON()?.action==='updateReviewRow');
      await p.locator('#review-edit-save-only').click();
      const edited=await(await upd).json();if(!edited.success)throw Error(edited.message);
      const after=(await rpc('getRanking',code,actor,round)).ranking;
      const check=await rpc('getAdminDebriefPreview',code,unit,round,actor);
      assert.equal(after.length,1);
      assert.equal(check.scores.length,1);
      assert.notEqual(after[0].score,before[0].score);
      if(staff)assert.equal(after[0].score,code==='KTCC'?7:2);
      assert.equal(check.rankInfos[0].totalScore,after[0].score);
      await p.evaluate(code=>goRankingByCode(code,code,'예선'),code);
      const displayed=await p.locator('.rank-score:visible').first().innerText();
      assert.equal(parseFloat(displayed),after[0].score);
      await publicReport(api,p,qa.origin,code,round,staff&&code==='KTCC'?'테스트팀':'검증선수',after[0].score);
    }catch(error){error.message=code+': '+error.message;throw error;}
    finally{await p.close();}
  }
  }finally{await qa.close();api.close();}
});
