import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {createRpcFixture} from './helpers/rpc-fixture.mjs';
import {createBrowserFixture,inspectPage} from './helpers/browser-fixture.mjs';

const out='tmp/stage356-mobile';fs.mkdirSync(out,{recursive:true});
const swipe=(el,dx=-150,dy=0)=>el.evaluate((node,[dx,dy])=>{
  const trigger=(type,x,y)=>{
    const touch=new Touch({target:node,identifier:7,clientX:x,clientY:y});
    node.dispatchEvent(new TouchEvent(type,{bubbles:true,touches:type==='touchstart'?[touch]:[],changedTouches:[touch]}));
  };
  trigger('touchstart',190,300);trigger('touchend',190+dx,300+dy);
},[dx,dy]);
test('mobile horizontal gestures keep sliders, cup selection, vertical scroll and progress independent',async()=>{
  const api=await createRpcFixture(),qa=await createBrowserFixture({apiHandler:api.handle});
  try{
    const page=await qa.page(375,730,{isMobile:true,hasTouch:true});
    await page.goto(qa.origin+'/assessment/');
    await page.evaluate(actor=>{_judge=actor;refreshParticipantAssignmentsForActiveComp_=()=>{};},api.actor);
    for(const code of ['KBC','MOB','KCR','IKRC']){
      await page.evaluate(code=>{
        _selComp={code,currentRound:'예선',isActive:true,optionSettings:{}};
        setEvaluationPurpose_('competition');
        if(code==='KBC')startKbc();
        if(code==='MOB')startMob();
        if(code==='KCR')initCuppingEval([1,2,3,4,5,6,7,8,9],'예선평가','Blending',false,false,{id:'qa',label:'스테이션 1',start:1,end:9});
        if(code==='IKRC')initIkrcSamples(['A-1','A-2','A-3'],{id:'qa',label:'QA 스테이션'});
      },code);
      const form=page.locator('.eval-wrap.active'),content=form.locator('.eval-content');
      const cup=['KCR','IKRC'].includes(code);
      const status=form.locator(cup?'.cup-step-status':'.evaluation-flow-position');
      const start=await status.textContent({timeout:2000});
      await swipe(content,-100,130);assert.equal(await status.textContent(),start);
      await swipe(content);
      const next=await status.textContent();assert.notEqual(next,start,code);
      const range=content.locator('input[type=range]:visible').first();
      if(await range.count())await swipe(range);
      assert.equal(await status.textContent(),next);
      await page.screenshot({path:out+'/'+code+'-swipe.png',animations:'disabled'});
      if(cup){
        const shortcut=form.locator('.cup-step-tags');
        await shortcut.tap({timeout:1800});
        assert.equal(await page.locator('#kcl-smart-tag-picker').isVisible(),true);
        await page.locator('#kcl-smart-tag-picker .kcl-tag-picker-done').tap();
        assert.equal(await status.textContent(),next);
      }
      assert.equal((await inspectPage(page)).pageOverflow,false,code);
      await page.setViewportSize({width:844,height:390});
      assert.ok(await content.evaluate(el=>el.clientHeight>=280),'usable landscape scoring area: '+code);
      assert.equal(await status.textContent(),next);
      await page.setViewportSize({width:375,height:730});
      await swipe(content,150);
      assert.equal(await status.textContent(),start,code);
    }
    assert.deepEqual(page.qaErrors,[]);
  }finally{await qa.close();api.close();}
});
test('mobile O/X placard: individual target, explicit verdict, original verdict persisted only after sign-off',async()=>{
 const api=await createRpcFixture(),qa=await createBrowserFixture({apiHandler:api.handle});
 try{
  for(const code of ['MOC','KTCC']){
   const page=await qa.page(360,740,{isMobile:true,hasTouch:true});
   const isMoc=code==='MOC',prefix=code.toLowerCase();
   const plan=await api.rpc('getCompetitionPlanning',{competitionCode:code},api.actor);
   plan.plan.opening={mode:'manual',round:isMoc?'예선':'결선',open:true};
   if(!isMoc)plan.plan.finalFormat='points';
   await api.rpc('saveCompetitionPlanning',{competitionCode:code,revision:plan.revision,plan:plan.plan},api.actor);
   const cfg=(await api.rpc('getConfig')).configs.find(c=>c.code===code);
   await page.goto(qa.origin+'/assessment/');
   await page.evaluate(({actor,cfg})=>{
     _judge=actor;_selComp=cfg;refreshParticipantAssignmentsForActiveComp_=()=>{};
     if(cfg.code==='MOC')initMocTargets([12,13]);else initKtccTargets([{num:12,teamName:'파도'},{num:13,teamName:'바다'}]);
   },{actor:api.actor,cfg});
   const form=page.locator('.eval-wrap.active'),modal=page.locator('.kcl-placard');
   const begin=form.locator('[data-ox-start]');
   await page.setViewportSize({width:320,height:568});
   assert.ok(await begin.evaluate(btn=>btn.getBoundingClientRect().bottom<=btn.closest('.eval-content').getBoundingClientRect().bottom),'placard starts above fold');
   await page.setViewportSize({width:844,height:390});
   assert.ok(await form.locator('.eval-content').evaluate(el=>el.clientHeight>=280));
   await page.setViewportSize({width:360,height:740});
   if(!isMoc)assert.equal(await form.locator('#ktcc-tournament-block').isVisible(),false);
   await begin.tap();
   await modal.locator('[data-answer=X]').tap();
   await page.screenshot({path:out+'/'+code+'-first.png'});
   assert.deepEqual(page.qaErrors,[]);
   assert.ok(await modal.locator('[data-edit]').isEnabled(),await modal.innerText());
   await modal.locator('[data-edit]').tap();
   await modal.locator('[data-answer=O]').tap();
   assert.equal(await modal.locator('.ox-verdict b').innerText(),'O');
   await page.screenshot({path:out+'/'+code+'-placard.png'});
   await modal.locator('[data-close]').tap();
   await page.locator('#'+prefix+'-target-nav button').nth(1).tap();
   assert.equal(await begin.textContent(),'O/X 팻말 시작');
   await page.locator('#'+prefix+'-target-nav button').first().tap();
   assert.match(await begin.textContent(),/1\//);
   await page.evaluate(code=>{
     hideEval();
     if(code==='MOC')initMocTargets([12,13]);else initKtccTargets([{num:12,teamName:'파도'},{num:13,teamName:'바다'}]);
   },code);
   assert.match(await begin.textContent(),/1\//,'resume original roster after leaving');
   await page.evaluate(code=>code==='MOC'?mocRequestSign():ktccRequestSign(),code);
   assert.match(await modal.locator('.ox-position').textContent(),/2번 문제/,'signing too early reopens the missing question');
   const marks=isMoc?'OOXO':'OXXOOO';
   for(const mark of marks.slice(1)){
     await modal.locator('[data-answer='+mark+']').tap();
     await modal.locator('[data-next]').tap();
   }
   assert.equal(await modal.isVisible(),false);
   assert.equal(await form.locator('[data-ox-summary]').isVisible(),true);
   assert.equal(await form.locator('#'+prefix+'-final-big').innerText(),isMoc?'3':'6');
   assert.equal(api.db.prepare('SELECT count(*) n FROM scores WHERE competition_code=?').get(code).n,0);
   if(isMoc)await page.locator('#moc-end-time').fill('04:20.00');else await page.locator('#ktcc-end-min').fill('4');
   const result=page.waitForResponse(r=>r.request().postDataJSON()?.action==='submitWithSignature');
   await page.evaluate(moc=>(moc?submitMocFinal:submitKtccFinal)('data:image/png;base64,AA=='),isMoc);
   const response=await result;
   const saved=await response.json();assert.ok(saved.success,saved.message);
   const request=response.request().postDataJSON();
   request.args[0].rows[0].extraFields['제출 당시 O/X']='X'.repeat(marks.length);
   const mismatch=await (await api.handle(request)).json();
   assert.equal(mismatch.success,false);
   assert.match(mismatch.message,/O\/X/);
   request.args[0].rows[0].extraFields['제출 당시 O/X']=marks.slice(1);
   assert.match((await(await api.handle(request)).json()).message,/O\/X/);
   const row=api.db.prepare('SELECT * FROM scores WHERE competition_code=?').get(code);
   assert.equal(JSON.parse(row.payload_json).rows[0].extraFields['제출 당시 O/X'],marks);
   const ranks=await api.rpc('getRanking',code,api.actor,cfg.currentRound);
   assert.equal(ranks.ranking[0].rankingScore,isMoc?3:6);
   if(!isMoc){
     assert.equal(ranks.ranking[0].ktccStage,'점수 순위');
     await page.goto(qa.origin+'/debriefing/');
     const [points,tournament]=await page.evaluate(()=>['점수 순위',''].map(format=>
       buildReportIntro({competition:'KTCC'},[{round:'결선','결선 방식':format}]).textContent));
     assert.match(points,/총점.*종료시간/);
     assert.doesNotMatch(points,/경기를 선택|진출 결과/);
     assert.match(tournament,/경기를 선택/);
   }
   assert.deepEqual(page.qaErrors,[]);await page.close();
  }
 }finally{await qa.close();api.close();}
});
