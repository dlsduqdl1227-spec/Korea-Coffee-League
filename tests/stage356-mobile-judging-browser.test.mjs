import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {createRpcFixture} from './helpers/rpc-fixture.mjs';
import {createBrowserFixture,inspectPage} from './helpers/browser-fixture.mjs';

const out='tmp/stage356-mobile';fs.mkdirSync(out,{recursive:true});
test('MOC and KTCC use one page at a time on small phones, non-touch windows and desktop',async()=>{
  const api=await createRpcFixture(),qa=await createBrowserFixture({apiHandler:api.handle});
  try{
    for(const [w,h,touch] of [[320,568,true],[390,844,false],[1280,800,false]]){
      const p=await qa.page(w,h,{isMobile:touch,hasTouch:touch,reducedMotion:'reduce'});
      await p.goto(qa.origin+'/assessment/');
      for(const code of ['MOC','KTCC']){
        await p.evaluate(({actor,code})=>{
          _judge=actor;refreshParticipantAssignmentsForActiveComp_=()=>{};
          _selComp={code,currentRound:'결선',isActive:true,optionSettings:{},finalFormat:code==='MOC'?'direct':'points'};
          setEvaluationPurpose_('competition');
          if(code==='MOC')initMocTargets([12,13,14,15,16]);
          else initKtccTargets([{num:12,teamName:'파도'},{num:13,teamName:'바다'}]);
        },{actor:api.actor,code});
        const form=p.locator('.eval-wrap.active'),next=form.locator('.evaluation-flow-next');
        await p.evaluate(()=>document.fonts.ready.then(()=>true));
        for(const selector of ['.quick-target-nav','.evaluation-flow-map']){
          assert.ok(await form.locator(selector).evaluate(el=>el.scrollWidth<=el.clientWidth+1&&
            new Set([...el.children].filter(b=>b.offsetWidth).map(b=>b.offsetTop)).size===1),code+' '+w+' '+selector);
        }
        for(let i=1;i<=5;i++){
          const primary=i===1?form.locator('[data-ox-start]'):next;
          assert.equal(await primary.isVisible(),true);
          if(i===1)assert.equal(await next.isVisible(),false);
          else assert.match(await form.locator('.evaluation-flow-footer').innerText(),new RegExp(i+' / 5'));
          // Wait for the page transition and asynchronous logo layout. Require
          // two consecutive frames that fit, without forcing a scroll or resize.
          const box=await form.locator('.eval-content').evaluate(async e=>{
            let fit=0,size;
            for(let n=0;n<45&&fit<2;n++){
              await new Promise(requestAnimationFrame);
              size=[e.scrollWidth-e.clientWidth,e.scrollHeight-e.clientHeight];
              fit=e.clientHeight>0&&size.every(v=>v<=1)?fit+1:0;
            }
            return fit===2?size:[...size,Infinity];
          });
          assert.ok(box.every(n=>n<=1),code+' '+w+' step '+i+': '+box);
          if(i===2){
            const tiles=form.locator('.ox-tiles:visible button');
            assert.equal(await tiles.count(),code==='MOC'?3:2);
            assert.equal(await tiles.first().getAttribute('data-sign'),'');
            assert.equal(await form.locator('[onclick^="toggleMocCup"]:visible,[onclick^="setKtccSectionAnswerCount"]:visible').count(),0);
            await tiles.first().click();
            const modal=p.locator('.kcl-placard');
            if(code==='MOC'){
              assert.ok(await modal.locator('.ox-origin').isVisible());
              await modal.locator('[data-answer=X]').click();
            }
            await modal.locator('[data-answer=O]').click();
            await modal.locator('[data-next]').click();
            await modal.locator('[data-answer=X]').click();
            await modal.locator('[data-close]').click();
            assert.equal(await form.locator('.eval-total-val').innerText(),'1');
            await tiles.nth(code==='MOC'?1:0).click();
            assert.equal(await modal.locator('.ox-verdict b').innerText(),'O');
            assert.match(await modal.locator('.ox-points strong').innerText(),/^1 \/ [78]점$/);
            assert.ok(await modal.evaluate(d=>d.scrollWidth<=d.clientWidth+1&&d.scrollHeight<=d.clientHeight+1));
            await modal.locator('[data-edit]').click();
            await modal.locator('[data-answer=X]').click();
            await modal.locator('[data-close]').click();
            assert.equal(await form.locator('.ox-tiles:visible [data-sign=X]').count(),code==='MOC'?3:2);
            assert.equal(await form.locator('.eval-total-val').innerText(),'0');
          }
          if(code==='MOC'&&[2,3].includes(i)){
            const countries=await form.locator('.quick-choice-row:visible button').evaluateAll(nodes=>nodes.map(n=>n.offsetTop));
            assert.equal(countries.length,6);
            for(const row of new Set(countries))assert.equal(countries.filter(y=>y===row).length,w<660?3:6);
          }
          const rect=await primary.boundingBox();
          assert.ok(rect&&rect.y+rect.height<=h+1);
          if(i===1)await form.locator('.evaluation-flow-tab:visible').nth(1).click();
          else if(i<5)await next.click();
        }
        await form.locator('.evaluation-flow-previous').click();
        assert.match(await form.locator('.evaluation-flow-footer').innerText(),/4 \/ 5/);
      }
      assert.deepEqual(p.qaErrors,[]);
      await p.close();
    }
  }finally{await qa.close();api.close();}
});
test('field flow: separate stopwatch, unanswered countries, reversible section void and team changes',async()=>{
  const api=await createRpcFixture(),qa=await createBrowserFixture({apiHandler:api.handle});
  try{
    const p=await qa.page(360,740,{isMobile:true,hasTouch:true});
    p.setDefaultTimeout(8000);
    for(const code of ['MOC','KTCC']){
      const cfg=await api.rpc('getCompetitionPlanning',{competitionCode:code},api.actor);
      cfg.plan.opening={mode:'manual',round:'결선',open:true};
      if(code==='KTCC')cfg.plan.finalFormat='points';
      await api.rpc('saveCompetitionPlanning',{competitionCode:code,revision:cfg.revision,plan:cfg.plan},api.actor);
    }
    const sign=async(code,total)=>{
      assert.equal(api.db.prepare('SELECT count(*) n FROM scores WHERE competition_code=?').get(code).n,0);
      const next=p.locator('.eval-wrap.active .evaluation-flow-next');
      await next.tap();
      assert.ok(await p.locator('#sigModal').isVisible(),await next.innerText());
      assert.match(await p.locator('#sigInfo').innerText(),code==='MOC'?/05분 37.04초/:/07분 03.09초/);
      await p.locator('#sigModal .sig-cancel').tap();
      assert.equal(api.db.prepare('SELECT count(*) n FROM scores WHERE competition_code=?').get(code).n,0);
      await next.tap();
      await p.waitForFunction(()=>_sigState.ctx&&!_sigState.hasInk);
      const box=await p.locator('#sigCanvas').boundingBox();
      assert.ok(box?.width>100&&box.height>=90,'signing area survives a quick cancel and reopen');
      await p.mouse.move(box.x+20,box.y+35);
      await p.mouse.down();await p.mouse.move(box.x+80,box.y+70,{steps:8});await p.mouse.up();
      assert.ok(await p.evaluate(()=>_sigState.hasInk),'stroke registered on reopened canvas');
      const sent=p.waitForResponse(r=>r.request().postDataJSON()?.action==='submitWithSignature');
      await p.locator('#sigModal .sig-btn:not(.sig-btn-clear)').tap();
      const response=await sent,saved=await response.json();
      assert.ok(saved.success,saved.message);
      const ranks=await api.rpc('getRanking',code,api.actor,'결선');
      assert.equal(ranks.ranking[0].rankingScore,total);
      return response.request().postDataJSON();
    };
    await p.goto(qa.origin+'/assessment/');
    await p.evaluate(actor=>{
      _judge=actor;refreshParticipantAssignmentsForActiveComp_=()=>{};
      _selComp={code:'MOC',currentRound:'결선',isActive:true,optionSettings:{}};
      initMocTargets([31,32]);
    },api.actor);
    const active=p.locator('.eval-wrap.active'),modal=p.locator('.kcl-placard'),sheet=p.locator('.ox-sheet[open]');
    const begin=active.locator('[data-ox-start]'),time=active.locator('[data-ox-time]');
    const parts=sheet.locator('.ox-time input'),apply=sheet.locator('[data-apply]');
    const answer=async v=>{await modal.locator('[data-answer='+v+']').tap();await modal.locator('[data-next]').tap();};
    await time.tap();
    assert.ok(await apply.isDisabled());
    await parts.nth(0).fill('6');await parts.nth(1).fill('61');
    assert.ok(await apply.isDisabled());
    await parts.nth(1).fill('00');await parts.nth(2).fill('01');
    assert.ok(await apply.isDisabled());
    await sheet.locator('[type=checkbox]').check();
    assert.ok(await apply.isEnabled());
    await parts.nth(0).fill('5');await parts.nth(1).fill('37');await parts.nth(2).fill('04');
    await p.screenshot({path:out+'/stopwatch.png'});
    await apply.tap();
    assert.match(await time.innerText(),/05:37.04/);
    await p.locator('#moc-target-nav button').nth(1).tap();
    assert.match(await time.innerText(),/기록/);
    await p.locator('#moc-target-nav button').first().tap();
    assert.match(await time.innerText(),/05:37.04/);
    await begin.tap();
    assert.equal(await modal.locator('nav button').count(),6);
    assert.match(await modal.locator('.ox-position').innerText(),/세션 1 · 국가 입력/);
    await modal.locator('nav button').nth(1).tap();
    await modal.locator('.ox-origin button').first().tap();
    assert.equal(await modal.locator('.ox-origin input').inputValue(),'에티오피아');
    assert.equal(await p.locator('#moc-score-display').innerText(),'0');
    assert.equal(await modal.locator('[data-next]').isDisabled(),true);
    await modal.locator('[data-answer=O]').tap();
    assert.match(await modal.locator('.ox-position').innerText(),/1번 문제/);
    await answer('O');
    await modal.locator('[data-answer=O]').tap();
    assert.equal(await modal.locator('.ox-verdict b').textContent(),'◎');
    assert.equal(await p.locator('#moc-target-nav .active .cup-btn-state').innerText(),'3/6');
    assert.equal(await p.evaluate(()=>KCLPlacard.fields('MOC')['제출 당시 O/X']),'OO');
    for(const [width,height] of [[320,568],[568,320],[360,740]]){
      await p.setViewportSize({width,height});
      assert.ok(await modal.evaluate(d=>{
        const ring=d.querySelector('.ox-verdict b').getBoundingClientRect();
        const caption=d.querySelector('.ox-verdict strong').getBoundingClientRect();
        return ring.width>0&&Math.abs(ring.width-ring.height)<1&&
          (ring.bottom<caption.top||ring.right<caption.left)&&d.scrollHeight<=d.clientHeight+1;
      }),'double ring and caption stay separate at '+width);
    }
    assert.equal(await p.locator('#moc-score-display').innerText(),'3');
    await modal.locator('[data-edit]').tap();
    await modal.locator('[data-answer=X]').tap();
    assert.equal(await modal.locator('.ox-verdict b').textContent(),'X');
    assert.equal(await p.locator('#moc-score-display').innerText(),'2');
    await modal.locator('[data-edit]').tap();await answer('O');
    assert.match(await modal.locator('.ox-position').innerText(),/세션 2 · 국가 입력/);
    await modal.locator('.ox-origin input').fill('케냐');
    await modal.locator('[data-close]').tap();
    await begin.tap();
    assert.equal(await modal.locator('.ox-origin input').inputValue(),'케냐');
    await modal.locator('[data-answer=X]').tap();
    await answer('O');
    await modal.locator('[data-answer=O]').tap();
    assert.equal(await modal.locator('.ox-verdict b').textContent(),'O');
    await modal.locator('[data-next]').tap();
    assert.ok(await active.locator('[data-ox-summary]').isVisible());
    await active.locator('.evaluation-flow-previous').tap();
    assert.ok(await p.locator('#moc-country-status').isVisible());
    assert.equal(await p.locator('#moc-final-extras [aria-pressed=true]').count(),2);
    assert.equal(await p.locator('#moc-score-display').innerText(),'6');
    assert.equal(await p.evaluate(()=>KCLPlacard.fields('MOC')['제출 당시 국가 O/X']),'OX');
    await p.locator('#mocS2CountryY').tap();
    await active.locator('.evaluation-flow-next').tap();
    assert.equal(await p.locator('#moc-final-big').innerText(),'7');
    await p.screenshot({path:out+'/countries.png',animations:'disabled'});
    const submitted=await sign('MOC',7);
    const submittedExtra=submitted.args[0].rows[0].extraFields;
    assert.equal(submittedExtra['제출 당시 O/X'],'OOOO');
    assert.equal(submittedExtra['Section1 지정국가'],'에티오피아');
    assert.equal(submittedExtra['Section2 지정국가'],'케냐');
    assert.equal(submittedExtra['제출 당시 국가 O/X'],'OO');
    delete submittedExtra['제출 당시 국가 O/X'];
    assert.match((await (await api.handle(submitted)).json()).message,/O\/X/);
    submittedExtra['제출 당시 국가 O/X']='XO';
    assert.match((await (await api.handle(submitted)).json()).message,/O\/X/);
    await p.evaluate(()=>{
      hideEval();
      _selComp={code:'KTCC',currentRound:'결선',finalFormat:'points',isActive:true,optionSettings:{}};
      initKtccTargets([{num:1,teamName:'샘플 A'},{num:2,teamName:'샘플 B'}]);
    });
    await time.tap();
    await parts.nth(0).fill('7');await parts.nth(1).fill('03');await parts.nth(2).fill('09');await apply.tap();
    await begin.tap();await modal.locator('[data-answer=O]').tap();
    await modal.locator('[data-incident]').tap();
    assert.ok(await apply.isDisabled());
    await sheet.locator('input[value="컵 쏟음"]').check();
    await p.screenshot({path:out+'/incident.png'});
    await apply.tap();
    assert.equal(await modal.locator('.ox-verdict b').innerText(),'X');
    await modal.locator('[data-incident]').tap();await apply.tap();
    assert.equal(await modal.locator('.ox-verdict b').innerText(),'O');
    await modal.locator('[data-next]').tap();await answer('X');
    await modal.locator('[data-incident]').tap();await sheet.locator('input').first().check();await apply.tap();
    await modal.locator('[data-next]').tap();
    assert.match(await modal.locator('.ox-position').innerText(),/5번 문제/);
    await answer('O');await answer('O');
    assert.equal(await p.locator('#ktcc-final-big').innerText(),'5');
    assert.equal(await p.locator('#ktcc-score-display').innerText(),'5');
    assert.equal(await p.locator('#ktcc-end-time').inputValue(),'07분 03.09초');
    await p.locator('#ktcc-target-nav button').nth(1).tap();
    assert.equal(await p.evaluate(()=>KCLPlacard.check('KTCC')),false);
    assert.ok(await p.locator('#ktcc-section1-cups').isVisible());
    await p.evaluate(()=>{for(let n=1;n<=3;n++)setKtccSectionAnswerCount('section'+n,0);});
    assert.equal(await p.evaluate(()=>KCLPlacard.check('KTCC')),true);
    await p.locator('#ktcc-target-nav button').first().tap();
    assert.equal(await p.evaluate(()=>KCLPlacard.fields('KTCC')['제출 당시 O/X']),'OX--OO');
    assert.equal(await p.evaluate(()=>ktccSectionWrongText_('section2')),'제출 개수 불일치');
    await begin.tap();
    assert.ok(await active.locator('[data-ox-summary]').isVisible());
    assert.equal(await p.locator('#ktcc-end-time').inputValue(),'07분 03.09초');
    await p.screenshot({path:out+'/ktcc-check.png',animations:'disabled'});
    const ktcc=await sign('KTCC',5);
    const fields=ktcc.args[0].rows[0].extraFields;
    assert.equal(fields['Section2 전체오답사유'],'제출 개수 불일치');
    assert.equal(fields['제출 당시 O/X'],'OX--OO');
    ktcc.args[0].rows[0].data[11]=0;
    assert.match((await (await api.handle(ktcc)).json()).message,/O\/X/);
    assert.deepEqual(p.qaErrors,[]);
  }finally{await qa.close();api.close();}
});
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
test('balanced mobile maps keep the current attribute, controls and both directions visible',async()=>{
  const api=await createRpcFixture(),qa=await createBrowserFixture({apiHandler:api.handle});
  try{
    const page=await qa.page(360,640,{hasTouch:true,isMobile:true,reducedMotion:'reduce'});
    await page.goto(qa.origin+'/assessment/');
    await page.evaluate(actor=>{_judge=actor;refreshParticipantAssignmentsForActiveComp_=()=>{};},api.actor);
    for(const code of ['KBC','MOB','KCR','IKRC']){
      await page.evaluate(code=>{
        _selComp={code,currentRound:code==='KCR'?'예선':'결선',isActive:true,optionSettings:{}};
        setEvaluationPurpose_('competition');
        if(code==='KBC')startKbc();
        if(code==='MOB')startMob();
        if(code==='KCR')initCuppingEval([1,2,3,4,5,6,7,8,9],'예선평가','Blending',false,false,{id:'qa',label:'스테이션 1',start:1,end:9});
        if(code==='IKRC')initIkrcSamples(['A-1','A-2','A-3'],{id:'qa',label:'A'});
      },code);
      const form=page.locator('.eval-wrap.active'),cup=['KCR','IKRC'].includes(code);
      const map=form.locator(cup?'.sensory-attribute-switcher':'.evaluation-flow-map');
      const next=form.locator('.evaluation-flow-next'),prev=form.locator('.evaluation-flow-previous');
      assert.equal(await prev.textContent(),'이전');assert.equal(await next.textContent(),'다음');
      await page.evaluate(()=>document.fonts.ready);
      const geometry=await map.evaluate(el=>{
        const cells=[...el.children].filter(b=>b.offsetHeight).map(b=>b.getBoundingClientRect());
        const rows=[...new Set(cells.map(b=>b.top))];
        return {counts:rows.map(y=>cells.filter(b=>b.top===y).length),fits:el.scrollWidth<=el.clientWidth+1&&cells.every(b=>b.height>=44)};
      });
      assert.deepEqual(geometry.counts,code==='IKRC'?[3,3]:[4,4],code);
      assert.ok(geometry.fits,code);
      const pages=cup?await map.locator('.attr-tab').count():Number((await form.locator('.evaluation-flow-position').innerText()).split('/')[1]);
      let testedTag=false;
      for(let index=0;index<pages;index++){
        if(index)await next.evaluate(b=>b.click());
        assert.equal(await map.locator('[aria-current=step]').count(),1,code+' '+index);
        if(!cup)assert.equal(await map.locator('.evaluation-flow-marks i[data-current]').count(),1);
        const content=form.locator('.eval-content');
        if(!await content.locator('.score-row:visible,.score-display:visible').count())continue;
        // Quick tags bind on the next animation frame, including after a cup change.
        await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
        const overflow=await content.evaluate(el=>Math.max(el.scrollHeight-el.clientHeight,el.scrollWidth-el.clientWidth));
        assert.ok(overflow<=1,code+' step '+(index+1)+' overflow '+overflow);
        const tag=content.locator('.kcl-tag-launch:visible').first();
        if(!testedTag&&await tag.count()){
          await tag.tap();
          const dialog=page.locator('#kcl-smart-tag-picker[open]');
          const field=dialog.locator('.kcl-tag-picker-custom input');
          await field.fill('청사과 향',{timeout:3500});
          await field.press('Enter');
          assert.match(await dialog.locator('.kcl-tag-picker-selected').innerText(),/청사과 향/);
          await dialog.locator('.kcl-tag-picker-done').tap();
          testedTag=true;
        }
      }
      assert.ok(testedTag,code);
      if(cup){
        await form.locator('.cup-flow-tools').tap({timeout:2500});
        assert.ok(await form.locator('.evaluation-rubric').isVisible());
        await form.locator('.cup-flow-tools').tap();
        await prev.tap();
        assert.ok(await form.locator('.attr-card .score-display').isVisible());
      }else{
        await form.locator('.evaluation-flow-toggle').tap();
        await form.locator('.evaluation-page-jump').first().tap();
        assert.equal(await form.locator('.score-row:visible').count(),1);
        const range=form.locator('.score-row:visible input[type=range]').first();
        await range.fill('4');
        const score=await range.inputValue();
        await next.tap();await prev.tap();
        assert.equal(await range.inputValue(),score);
        assert.ok(await form.locator('.evaluation-flow-list').isHidden());
      }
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
   assert.ok(await begin.evaluate(btn=>btn.getBoundingClientRect().bottom<=innerHeight&&btn.getBoundingClientRect().height>=44),'placard starts above fold');
   await page.setViewportSize({width:844,height:390});
   assert.ok(await form.locator('.eval-content').evaluate(el=>el.clientHeight>=280));
   await page.setViewportSize({width:360,height:740});
   if(!isMoc)assert.equal(await form.locator('#ktcc-tournament-block').isVisible(),false);
   await begin.tap();
   assert.equal(await modal.locator('nav button').count(),isMoc?4:6);
   assert.doesNotMatch(await modal.locator('nav').textContent(),/국가/);
   await page.setViewportSize({width:568,height:320});
   assert.ok(await modal.evaluate(d=>{
     const buttons=d.querySelector('.ox-choices').getBoundingClientRect();
     return buttons.top>=d.querySelector('.ox-points').getBoundingClientRect().bottom&&
       buttons.bottom<=d.querySelector('footer').getBoundingClientRect().top&&d.scrollHeight<=d.clientHeight+1;
   }),code+' landscape verdict choices clear the score and navigation');
   await page.setViewportSize({width:360,height:740});
   await modal.locator('[data-answer=X]').tap();
   await page.screenshot({path:out+'/'+code+'-first.png'});
   assert.deepEqual(page.qaErrors,[]);
   assert.ok(await modal.locator('[data-edit]').isEnabled(),await modal.innerText());
   await modal.locator('[data-edit]').tap();
   await modal.locator('[data-answer=O]').tap();
   assert.equal(await modal.locator('.ox-verdict b').innerText(),'O');
   await page.screenshot({path:out+'/'+code+'-placard.png'});
   await swipe(modal.locator('.ox-verdict b'));
   assert.match(await modal.locator('.ox-position').innerText(),/2번 문제/);
   assert.ok(await modal.locator('[data-next]').isDisabled(),'a swipe cannot decide a new question');
   await modal.locator('[data-prev]').tap();
   assert.equal(await modal.locator('.ox-verdict b').innerText(),'O');
   await modal.locator('[data-close]').tap();
   await page.locator('#'+prefix+'-target-nav button').nth(1).tap();
   assert.equal(await begin.textContent(),'O/X 판정 시작');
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
