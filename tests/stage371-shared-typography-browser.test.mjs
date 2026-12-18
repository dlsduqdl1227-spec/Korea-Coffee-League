import test from 'node:test';
import assert from 'node:assert/strict';
import {createBrowserFixture} from './helpers/browser-fixture.mjs';
import {createRpcFixture} from './helpers/rpc-fixture.mjs';

test('common screen typography is loaded locally and stays readable across judging modes',async t=>{
  const api=await createRpcFixture();
  const qa=await createBrowserFixture({pagesHeaders:true,apiHandler:api.handle});
  t.after(async()=>{await qa.close();api.close()});
  const p=await qa.page(390,844,{isMobile:true,hasTouch:true,reducedMotion:'reduce'});
  p.setDefaultTimeout(6000);
  for(const path of ['/','/admin/','/account/','/debriefing/','/assessment/']){
    await p.goto(qa.origin+path);
    const loaded=await p.evaluate(async()=>{
      const faces=await document.fonts.load('600 16px Pretendard','평가 Score 012');
      return faces.some(f=>f.status==='loaded')&&getComputedStyle(document.body).fontFamily.startsWith('Pretendard');
    });
    assert.ok(loaded,path);
  }
  for(const code of ['KBC','MOB','KCR','IKRC','MOC','KTCC']){
    await p.evaluate(({actor,code})=>{
      _judge=actor;
      refreshParticipantAssignmentsForActiveComp_=()=>{};
      _selComp={code,currentRound:code==='KCR'?'예선':'결선',isActive:true,optionSettings:{},finalFormat:code==='MOC'?'direct':'points'};
      setEvaluationPurpose_('competition');
      if(code==='KBC')startKbc();
      if(code==='MOB')startMob();
      if(code==='KCR')initCuppingEval([1,2,3,4,5,6,7,8,9],'예선평가','Blending',false,false,{id:'qa',label:'스테이션 1',start:1,end:9});
      if(code==='IKRC')initIkrcSamples(['A-1','A-2','A-3'],{id:'qa',label:'A'});
      if(code==='MOC')initMocTargets([12,13,14,15,16]);
      if(code==='KTCC')initKtccTargets([{num:12,teamName:'파도'},{num:13,teamName:'바다'}]);
    },{actor:api.actor,code});
    const form=p.locator('.eval-wrap.active');
    if(['KBC','MOB'].includes(code))await form.locator('.evaluation-flow-next').click();
    const ox=['MOC','KTCC'].includes(code);
    const ratios=await form.evaluate(async root=>{
      await document.fonts.ready;
      await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
      function type(selector){
        const nodes=Array.from(root.querySelectorAll(selector)).filter(n=>n.offsetHeight);
        return [...new Set(nodes.map(n=>{
          const style=getComputedStyle(n);
          return style.fontFamily.startsWith('Pretendard')?parseFloat(style.fontSize):-1;
        }))];
      }
      return {
        title:type('.eval-title'),total:type('.eval-total-val'),
        steps:type('.evaluation-flow-map > button,.sensory-attribute-switcher .attr-tab'),
        name:type('.score-row-name,.attr-card:has(>.score-display)>h3'),
        score:type('.score-row-bignum,.attr-card>.score-display'),
        ticks:type('.score-labels span,.score-row-scale span,.mob-score-scale small'),
        buttons:type('.evaluation-flow-next,.ox-actions [data-ox-start]'),
        fields:type('input[type=text],textarea,select')
      };
    });
    assert.ok(ratios.fields.every(size=>size>=16),code);
    delete ratios.fields;
    assert.deepEqual(ratios,{title:[18],total:[24],steps:[14],name:ox?[]:[18],score:ox?[]:[30],ticks:ox?[]:[12],buttons:[16]},code);
    if(code==='MOB'||code==='KCR'){
      // The longest technical explanation and the weighted sweetness scale
      // must both leave room for the notes field above the fixed footer.
      await p.setViewportSize({width:320,height:568});
      for(let i=0;i<(code==='MOB'?2:3);i++)await form.locator('.evaluation-flow-next').click();
      const fits=await form.evaluate(async root=>{
        await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
        const content=root.querySelector('.eval-content');
        const note=[...content.querySelectorAll('textarea')].find(n=>n.offsetHeight);
        const next=root.querySelector('.evaluation-flow-next');
        return note && note.getBoundingClientRect().bottom<=next.getBoundingClientRect().top
          && content.scrollHeight<=content.clientHeight+1 && content.scrollWidth<=content.clientWidth+1;
      });
      assert.equal(fits,true,code+' compact layout');
      await p.setViewportSize({width:390,height:844});
    }
  }
  assert.deepEqual(p.qaErrors,[]);
});
