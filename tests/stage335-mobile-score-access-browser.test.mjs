import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {createAllDebriefFixture} from './helpers/all-debrief-fixture.mjs';
import {createBrowserFixture,inspectPage} from './helpers/browser-fixture.mjs';

test('mobile assessment steps find unopened sections without clearing fields or changing cup screens',async()=>{
  const api=await createAllDebriefFixture(),qa=await createBrowserFixture({apiHandler:api.handle});
  const out='tmp/stage335-qa';fs.mkdirSync(out,{recursive:true});
  try{
    const page=await qa.page(390,780,{hasTouch:true,isMobile:true,reducedMotion:'reduce'});
    await page.goto(qa.origin+'/assessment/');
    await page.evaluate(actor=>{
      _judge=actor;refreshParticipantAssignmentsForActiveComp_=()=>{};
      _selComp={code:'KBC',currentRound:'결선',optionSettings:{},isActive:true};startKbc();
    },api.actor);
    const kbc=page.locator('#evalKbc'),title=kbc.locator('.evaluation-flow-location strong');
    assert.equal(await title.textContent(),'참가자');
    assert.equal(await kbc.locator('#kbc-service-block').isVisible(),false);
    assert.equal(await kbc.locator('.evaluation-flow-footer').isVisible(),true);
    await kbc.locator('.evaluation-flow-toggle').tap();
    assert.deepEqual(await kbc.locator('.evaluation-flow-choice:visible strong').allTextContents(),
      ['참가자','서비스','에스프레소','시그니처','기물 운용','코멘트','시간·제출']);
    await kbc.getByRole('button',{name:/시간·제출 미확인/}).tap();
    await kbc.locator('.evaluation-flow-next').tap();
    assert.equal(await title.textContent(),'서비스');
    assert.match(await kbc.locator('.evaluation-flow-message').textContent(),/아직 열지 않은/);
    await kbc.locator('#kbc-service-rows input[type=range]').first().evaluate(slider=>{
      slider.value='4.2';slider.dispatchEvent(new Event('change',{bubbles:true}));
    });
    const score=await kbc.locator('#kbc-service-rows input[type=range]').first().inputValue();
    assert.equal(score,'4.2');
    assert.equal(await kbc.locator('#kbc-presentation').getAttribute('min'),'1');
    const before=Number(await kbc.locator('#kbc-total').textContent());
    await kbc.locator('#zero-kbc-presentation').tap();
    assert.equal(await kbc.locator('#kbc-presentation').isDisabled(),true);
    assert.equal(await kbc.locator('#d-kbc-presentation').textContent(),'수용 불가');
    assert.equal(Number(await kbc.locator('#kbc-total').textContent()),Number((before-4.2).toFixed(1)));
    await kbc.locator('#zero-kbc-presentation').tap();
    assert.equal(Number(await kbc.locator('#kbc-total').textContent()),before);
    await kbc.locator('.evaluation-flow-next').tap();
    assert.equal(await title.textContent(),'에스프레소');
    for(let n=1;n<=4;n++){
      assert.equal(await kbc.locator('#kbc-sensory-rows .score-row:visible').count(),1);
      assert.equal(await kbc.locator('.evaluation-flow-detail').textContent(),n+'/4');
      await kbc.locator('.evaluation-flow-next').tap();
    }
    assert.equal(await title.textContent(),'시그니처');
    await kbc.locator('.evaluation-flow-toggle').tap();
    await kbc.getByRole('button',{name:/코멘트 미확인/}).tap();
    await kbc.locator('#kbc-comment').fill('이동해도 유지하는 심사 메모');
    await kbc.locator('.evaluation-flow-next').tap();
    await kbc.locator('#kbc-end-time').fill('0705');
    const originalTime=await kbc.locator('#kbc-end-time').inputValue();
    await kbc.locator('.evaluation-flow-toggle').tap();
    await kbc.getByRole('button',{name:'전체 평가표 보기',exact:true}).tap();
    assert.equal(await kbc.locator('#kbc-service-block').isVisible(),true);
    assert.equal(await kbc.locator('#kbc-service-rows input[type=range]').first().inputValue(),score);
    assert.equal(await kbc.locator('#kbc-comment').inputValue(),'이동해도 유지하는 심사 메모');
    assert.equal(await kbc.locator('#kbc-end-time').inputValue(),originalTime);
    await kbc.getByRole('button',{name:'단계별 보기',exact:true}).tap();
    assert.equal((await inspectPage(page)).pageOverflow,false);
    await page.screenshot({path:out+'/kbc-mobile-steps.png'});
    await page.evaluate(()=>openOfficialClock_('KBC','결선'));
    await page.waitForFunction(()=>document.querySelector('#clock-unit').options.length>1);
    await page.locator('#clock-unit').selectOption('175');
    assert.equal(await page.locator('#clock-save').isEnabled(),true);
    await page.locator('#clock-time').fill('1005');
    assert.equal(await page.locator('#official-clock').evaluate(el=>el.scrollWidth<=el.clientWidth),true);
    await page.screenshot({path:out+'/clock-mobile.png'});
    await page.locator('#official-clock').getByRole('button',{name:'닫기'}).tap();
    await page.evaluate(()=>{
      _judge={name:'합성 심사',type:'JUDGE',role:'센서리 심사위원',access:'KBC,MOB',roleMap:{KBC:'센서리 심사위원',MOB:'헤드 심사위원'}};
      startKbc();
    });
    assert.equal(await kbc.locator('#kbc-finish-check .timer-box').evaluate(el=>el.style.display),'none');
    assert.equal(await kbc.locator('#eval-disq-panel-kbc').count(),0);
    assert.equal(await kbc.locator('#kbc-finish-title').textContent(),'제출 전 확인');

    await page.evaluate(()=>{
      _judge={name:'합성 센서리',type:'JUDGE',role:'센서리 심사위원',access:'MOB',roleMap:{MOB:'센서리 심사위원'}};
      _selComp={code:'MOB',currentRound:'예선',isActive:true};startMob();
    });
    const mob=page.locator('#evalMob');
    assert.equal(await mob.locator('#mob-header-penalty-wrap').isVisible(),false);
    assert.equal(await mob.locator('#eval-disq-panel-mob').count(),0);
    assert.equal(await mob.locator('.rating-exception').count(),1);
    assert.deepEqual(await page.evaluate(()=>{
      const el=document.getElementById('zero-mob-s6');
      const before=mobScoreBreakdown_().sensoryTotal;
      el.click();
      const delta=before-mobScoreBreakdown_().sensoryTotal;
      const zero=mobScoreValue_('mob-s6');
      el.click();
      return [delta,zero,mobScoreValue_('mob-s6')];
    }),[3,0,3]);
    await mob.locator('.evaluation-flow-toggle').tap();
    const available=await mob.locator('.evaluation-flow-choice:visible strong').allTextContents();
    assert.ok(available.includes('브루잉 센서리'));
    for(const step of ['테크니컬','시연시간','시그니처'])assert.ok(!available.includes(step),step);
    await page.evaluate(()=>{
      _selComp={code:'KCR',currentRound:'예선',isActive:true};
      initCuppingEval([1,2,3],'예선평가','Blending',false,false,{id:'qa',label:'스테이션 1',start:1,end:3});
    });
    await page.locator('#evalCupping.active').waitFor();
    assert.equal(await page.locator('#evalCupping .evaluation-flow').count(),0);
    assert.equal(await page.locator('#cupping-attr-tabs').isVisible(),true);
    const slider=page.locator('#cupping-score-slider');
    assert.equal(await slider.getAttribute('min'),'1');
    await slider.evaluate(el=>{el.value='0';el.dispatchEvent(new Event('input',{bubbles:true}));});
    assert.equal(await page.evaluate(()=>_cupping.cups[0].flavor),1);
    assert.equal(await page.locator('#eval-disq-panel-kcr').count(),0);
    await page.evaluate(()=>{
      _judge={name:'모의 헤드',type:'JUDGE',role:'헤드 심사위원',access:'KCR',roleMap:{KCR:'헤드 심사위원'}};
      rerenderCurrentEvaluationDisqualification_('KCR');
    });
    await page.locator('#eval-disq-panel-kcr').tap({timeout:4000});
    const ruling=page.locator('#eval-ruling-dialog');
    await ruling.locator('input').check();
    await ruling.locator('textarea').fill('모의 판정');
    await page.screenshot({path:out+'/ruling-mobile.png'});
    await ruling.locator('[type=submit]').tap({timeout:4000});
    assert.deepEqual(await page.evaluate(()=>{
      switchCuppingCup(1);
      const second=evalDisqualificationPayload_('KCR').disqualified;
      switchCuppingCup(0);
      return [second,evalDisqualificationPayload_('KCR').reason];
    }),[false,'모의 판정']);
    assert.deepEqual(await page.evaluate(()=>{
      const h='Espresso Flavor(플레이버)',other='Espresso Clean Cup(클린컵)';
      _reviewState={code:'KBC',headers:[h,other],current:{rowIndex:1,[h]:0,[other]:0.4}};
      scheduleReviewAutoSave=()=>{};
      const root=document.getElementById('review-edit-fields');
      root.replaceChildren();
      appendReviewEvalLikeFields(root,[{label:h,score:{h,idx:0,val:0,editable:true}}]);
      appendReviewScoreField(root,other,1,0.4,true);
      const a=document.getElementById('review-eval-input-0'),b=document.getElementById('review-input-1');
      const read=()=>{syncReviewControlsFromDom_();normalizeReviewNumbers();return [Number(a.value),Number(b.value)];};
      const first=read();
      const zero=document.getElementById('zero-review-0');
      zero.click();
      const second=read();
      zero.click();
      const r=document.getElementById('review-range-1');
      r.value='1.2';r.dispatchEvent(new Event('input',{bubbles:true}));
      return [first,second,read()];
    }),[[0,0.4],[1,0.4],[0,1.2]]);
    assert.deepEqual(page.qaErrors,[]);
  }finally{await qa.close();api.close();}
});

test('home separates judge login, player OTP and the admin center; mixed assignments stay separate',async()=>{
  const api=await createAllDebriefFixture(),qa=await createBrowserFixture({apiHandler:api.handle});
  const originalFetch=globalThis.fetch,mailbox=new Map();
  Object.assign(api.env,{SMS_PROVIDER:'solapi',SOLAPI_API_KEY:'synthetic-key',SOLAPI_API_SECRET:'synthetic-preview-provider-key',SOLAPI_FROM:'01033500999'});
  globalThis.fetch=async(url,options)=>{
    if(new URL(typeof url==='string'?url:url.url).origin!=='https://api.solapi.com')return originalFetch(url,options);
    const message=JSON.parse(options.body).messages[0];
    mailbox.set(message.to,/\[(\d{6})\]/.exec(message.text)?.[1]);
    return Response.json({groupInfo:{count:{registeredSuccess:1,registeredFailed:0,total:1}}});
  };
  try{
    api.db.prepare('UPDATE competitions SET is_active=1,debriefing=1').run();
    const name='합성 복수 배정 심사위원',phone='01090003355';
    for(const [type,role,access] of [['JUDGE','센서리 심사위원','KBC,MOB'],['TEAMLEAD','대회팀장','KCR']]){
      api.db.prepare('INSERT INTO operators(account_type,name,phone,role,access) VALUES(?,?,?,?,?)').run(type,name,phone,role,access);
    }
    const email='mixed-roles@example.test',password='QA'+crypto.randomUUID().slice(0,12);
    await api.rpc('submitOperatorSignup',{email,name,phone,password});
    const pending=(await api.rpc('getOperatorAccountRequests',{state:'pending'},api.actor)).rows.find(row=>row.email===email);
    await api.rpc('approveOperatorAccountRequests',{ids:[pending.id],verifiedIdentity:true},api.actor);
    assert.equal(mailbox.size,0,'signup and approval never send SMS');
    const judge=await qa.page(390,844,{hasTouch:true,isMobile:true,reducedMotion:'reduce'});
    const logosBeforeLogin=[];
    const recordLogo=request=>{
      const path=new URL(request.url()).pathname;
      if(path.startsWith('/assets/logos/')&&path.endsWith('.png'))logosBeforeLogin.push(path);
    };
    judge.on('request',recordLogo);
    await judge.goto(qa.origin+'/');
    assert.equal(await judge.locator('.home-competitions, [data-kcl-code], a[href^="/competition/"]').count(),0);
    await judge.waitForFunction(()=>[...document.querySelectorAll('.home-guide-item img')].every(img=>img.complete&&img.naturalWidth>0));
    const guideLogos=await judge.locator('.home-guide-item img').evaluateAll(imgs=>imgs.map(img=>new URL(img.src).pathname));
    assert.equal(guideLogos.length,6,'the public guide has six informational logos');
    assert.deepEqual([...new Set(logosBeforeLogin)].sort(),guideLogos.sort(),'only guide logos are loaded before leaving home');
    logosBeforeLogin.length=0;
    await judge.locator('.home-role-nav a[href^="/assessment/"]').tap();
    await judge.locator('#pLogin.active').waitFor();
    assert.equal(await judge.locator('#pSelect').isVisible(),false);
    assert.equal(await judge.locator('#comp-list .comp-card,.comp-card-logo').count(),0);
    assert.deepEqual(logosBeforeLogin,[],'the judging login does not fetch competition logos');
    judge.off('request',recordLogo);
    await judge.locator('#kcl-login-email').fill(email);
    await judge.locator('#kcl-login-password').fill(password);
    await judge.locator('.kcl-credential-entry form').getByRole('button',{name:'로그인',exact:true}).tap();
    await judge.locator('#pSelect.active').waitFor();
    assert.equal(await judge.locator('#judge-workspace-title').textContent(),'내 배정 대회');
    assert.deepEqual((await judge.locator('#comp-list .comp-card').evaluateAll(cards=>cards.map(card=>card.dataset.kclCode))).sort(),['KBC','KCR','MOB']);
    assert.equal(await judge.locator('#comp-list .comp-card-logo:visible').count(),3);
    assert.deepEqual(await judge.locator('#comp-list .assigned-kcr-exam').evaluateAll(links=>links.map(link=>link.closest('.comp-card').dataset.kclCode)),['KCR']);
    assert.deepEqual(await judge.locator('.assigned-team-link').evaluateAll(links=>links.map(link=>link.closest('.comp-card').dataset.kclCode)),['KCR']);
    await judge.locator('.assigned-team-link').tap();
    await judge.locator('#pTeam.active [data-team-competition=KCR]').waitFor();
    assert.equal(await judge.locator('#pTeam.active [data-team-competition]').count(),1);
    await judge.goto(qa.origin+'/admin/');
    assert.equal(await judge.locator('#adminMain').isVisible(),false);
    await judge.goto(qa.origin+'/assessment/?workspace=judge');
    await judge.locator('#pSelect.active').getByRole('button',{name:'로그아웃',exact:true}).tap();
    await judge.locator('#pLogin.active').waitFor();
    assert.equal(await judge.locator('#comp-list .comp-card').count(),0);
    await judge.goto(qa.origin+'/assessment/?competition=KCR&workspace=judge');
    assert.doesNotMatch(await judge.locator('#pLogin.active').innerText(),/KCR/);
    assert.equal(await judge.locator('#comp-list .comp-card').count(),0);

    const player=await qa.page(390,844,{hasTouch:true,isMobile:true,reducedMotion:'reduce'});
    const playerNavigation=[];
    player.on('request',request=>{if(request.isNavigationRequest())playerNavigation.push(new URL(request.url()).pathname);});
    await player.goto(qa.origin+'/');
    await player.locator('.home-role-nav a[href="/debriefing/"]').tap();
    await player.locator('#sel-comp').selectOption('MOB');
    const participant=api.cases.find(item=>item.code==='MOB');
    await player.getByRole('textbox',{name:'참가자 이름 또는 팀명',exact:true}).fill(participant.name);
    await player.getByRole('textbox',{name:'등록된 휴대폰 번호',exact:true}).fill(participant.phone);
    await player.locator('#btn-send-otp').tap();
    await player.locator('#pStep2.active').waitFor();
    const otp=api.db.prepare('SELECT otp FROM otps WHERE competition_code=? AND phone=? ORDER BY id DESC LIMIT 1').get('MOB',participant.phone);
    assert.match(otp.otp,/^\d{6}$/);
    await player.locator('#inp-otp').fill(otp.otp);
    await player.locator('#btn-verify').tap();
    await player.locator('#pResult.active').waitFor();
    assert.equal(await player.locator('#res-name').textContent(),participant.name);
    assert.deepEqual(playerNavigation,['/','/debriefing/']);
    assert.deepEqual(judge.qaErrors,[]);assert.deepEqual(player.qaErrors,[]);
  }finally{globalThis.fetch=originalFetch;await qa.close();api.close();}
});
