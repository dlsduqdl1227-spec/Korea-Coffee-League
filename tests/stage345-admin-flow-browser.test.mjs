import test from 'node:test';
import assert from 'node:assert/strict';
import {createRpcFixture} from './helpers/rpc-fixture.mjs';
import {createBrowserFixture,inspectPage} from './helpers/browser-fixture.mjs';

test('three shared admin steps keep competition information and schedule drafts independent',async()=>{
  const api=await createRpcFixture(),qa=await createBrowserFixture({pagesHeaders:true,apiHandler:api.handle});
  try {
    const page=await qa.page(390,844,{hasTouch:true,reducedMotion:'reduce'});
    await page.addInitScript(actor=>{
      localStorage.setItem('kclAdminActor',JSON.stringify(actor));
      localStorage.setItem('kclAssessmentSession',JSON.stringify({judgeToken:actor.judgeToken}));
    },api.actor);
    const steps=['대회 설정','명단·권한','평가·결과'];
    const positions=new Map();
    async function checkSummary(label){
      const card=page.locator('.ops-context .ops-current:visible').first();
      await card.locator('span').waitFor();
      const result=await card.evaluate(el=>{
        const box=el.getBoundingClientRect(),range=document.createRange();
        const lines=Array.from(el.children).flatMap(child=>{
          range.selectNodeContents(child);
          return [...range.getClientRects()].filter(r=>r.width>1);
        });
        // Checking scrollWidth alone misses white text cut by a rounded dark corner.
        return el.children.length===2&&lines.length>=2&&el.scrollWidth<=el.clientWidth+1&&
          lines.every(r=>r.left>=box.left+12&&r.right<=box.right-12&&r.top>=box.top+8&&r.bottom<=box.bottom-8);
      });
      assert.ok(result,label+' keeps every line inset from the competition card edges');
    }
    async function layout(id){
      for(const width of [320,390,393,768,1440]){
        await page.setViewportSize({width,height:880});
        const nav=page.locator('nav[aria-label="대회 운영 순서"]:visible');
        await nav.getByText('평가·결과',{exact:true}).waitFor({state:'visible'});
        await page.evaluate(async()=>{await document.fonts.ready;await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));});
        assert.deepEqual(await nav.locator('strong').allTextContents(),steps,id+' navigation at '+width);
        if(id!=='home'){
          await checkSummary(id+' at '+width);
          const box=await nav.boundingBox();
          if(id==='settings')positions.set(width,box);
          if(id==='settings'||id==='registry'){
            const placement=await nav.evaluate(el=>({gap:el.getBoundingClientRect().top-el.previousElementSibling.getBoundingClientRect().bottom,sticky:getComputedStyle(el).position==='sticky'}));
            assert.ok(placement.sticky&&placement.gap>=-1&&placement.gap<=24,id+' places the sticky steps directly under the competition heading at '+width);
          }
          if(id==='registry'){
            const previous=positions.get(width);
            assert.ok(['x','width','height'].every(key=>Math.abs(previous[key]-box[key])<=1),id+' retains step bar alignment at '+width);
          }
        }
        const state=await inspectPage(page);
        assert.deepEqual(state.overflow,[],id+' at '+width);
        assert.equal(state.pageOverflow,false);
        assert.ok(await nav.locator(':scope > *').evaluateAll(items=>items.every(el=>el.clientHeight>=44&&el.scrollWidth<=el.clientWidth+1)));
        if(width===390||width===1440)await page.screenshot({path:'tmp/stage345-qa/'+id+'-'+width+'.png'});
      }
      await page.setViewportSize({width:390,height:844});
    }
    const scores=()=>api.db.prepare('SELECT * FROM scores ORDER BY id').all();
    const before=scores();
    await page.goto(qa.origin+'/admin/?competition=KCAC');
    await page.locator('#adminMain').waitFor();
    assert.equal(await page.locator('#admin-overview-competition').inputValue(),'KCAC');
    assert.equal(await page.locator('#admin-overview-competition option').count(),6);
    assert.equal(await page.locator('#admin-overview-competition option[value=IKRC],#site-copy-target option[value=IKRC]').count(),0);
    assert.equal(await page.locator('#admin-competition-preparing').isVisible(),false);
    await page.locator('.kcl-admin-cards:visible').first().waitFor();
    await page.locator('.desk-switch [data-kcl-code=KBC]').click();
    assert.equal(await page.locator('#desk-name').innerText(),'코리아 바리스타 챔피언십');
    assert.equal(await page.locator('#admin-competition-preparing').isVisible(),false);
    await layout('home');
    await page.locator('.desk-switch [data-kcl-code=KCR]').click();
    await page.locator('#admin-overview-planning').click();
    await page.locator('#admin-tab-planning[aria-pressed=true]').waitFor();
    const kcrInfo=page.locator('#admin-section-planning #admin-config-card-KCR');
    const plan=page.locator('#admin-section-planning [data-planning-code=KCR]');
    await kcrInfo.getByLabel('대회명',{exact:true}).waitFor();
    await plan.getByLabel('예선 시작일',{exact:true}).waitFor();
    assert.equal(await page.locator('#admin-tab-config,#admin-section-config').count(),0);
    await layout('settings');
    await page.locator('#pAdmin [data-step=registry]').click();
    await page.waitForFunction(()=>document.getElementById('comp')?.value==='KCR');
    assert.equal(await page.locator('.ops-steps [data-step=run]').getAttribute('href'),'/assessment/?admin=1&competition=KCR&step=run');
    await layout('registry');
    await page.locator('#admin-workspace-competition [data-kcl-code=KCAC]').click();
    assert.equal(await page.locator('#comp').inputValue(),'KCAC');
    await page.locator('#main .ops-steps:visible').waitFor();
    await page.locator('#admin-workspace-competition [data-kcl-code=MOB]').click();
    assert.equal(await page.locator('#comp').inputValue(),'MOB');
    await page.locator('#main [data-step=planning]').click();
    await page.locator('#admin-tab-planning[aria-pressed=true]').waitFor();
    await page.locator('#admin-config-card-MOB:visible').waitFor();
    const choose=code=>page.locator('#admin-workspace-competition [data-kcl-code='+code+']').click();
    const mobDate=page.locator('#admin-section-planning [data-planning-code=MOB]').getByLabel('예선 시작일',{exact:true});
    await mobDate.fill('2027-04-03');
    await page.locator('#admin-cfg-name-MOB').fill('검토 중인 대회명');
    await choose('KCR');
    await kcrInfo.getByLabel('대회명',{exact:true}).fill('KCR 대회명 검토');
    const setting=plan.getByLabel('평가 열기',{exact:true});
    await setting.waitFor();
    const original=await setting.isChecked();
    await setting.click();
    await plan.getByRole('button',{name:'일정·진출 기준 저장',exact:true}).click();
    await page.waitForFunction(v=>!!_adminConsole.configs.find(c=>c.code==='KCR').isActive!==v,original);
    assert.equal(await kcrInfo.getByLabel('대회명',{exact:true}).inputValue(),'KCR 대회명 검토');
    assert.notEqual(api.db.prepare("SELECT name FROM competitions WHERE code='KCR'").get().name,'KCR 대회명 검토');
    const kcrDate=plan.getByLabel('예선 시작일',{exact:true});
    await kcrDate.fill('2027-04-04');
    await kcrInfo.getByRole('button',{name:'대회 정보 저장',exact:true}).click();
    await page.waitForFunction(()=>_adminConsole.configs.find(c=>c.code==='KCR')?.name==='KCR 대회명 검토');
    assert.equal(await kcrDate.inputValue(),'2027-04-04');
    assert.equal((await api.rpc('getCompetitionPlanning',{competitionCode:'KCR'},api.actor)).plan.dates.예선.start,'');
    await choose('MOB');
    assert.equal(await page.locator('#admin-cfg-name-MOB').inputValue(),'검토 중인 대회명');
    assert.equal(await mobDate.inputValue(),'2027-04-03');
    await page.locator('#admin-tab-run').click();
    assert.equal(await page.locator('#admin-workspace-competition [data-kcl-code=IKRC]').count(),0);
    for(const code of ['KCAC','KCR','MOC','MOB','KBC','KTCC']){
      await choose(code);
      await checkSummary(code+' results');
      const card=page.locator('#admin-comp-list [data-workspace-competition]:visible');
      assert.equal(await card.getAttribute('data-workspace-competition'),code);
      assert.equal(await card.locator('details:visible').count(),0);
      assert.ok(await card.locator((code==='KCAC'?'.kc-prepare':'.ops-evaluation-actions')+' [data-act=judge-qr]').isVisible());
      assert.equal(await card.locator('.kc-prepare [data-act=kcac-photos]').count(),code==='KCAC'?1:0);
      assert.equal(await card.locator('[data-act=score-backup],.workspace-operation-extras').count(),0);
      assert.equal(await card.locator('[data-act=paper-entry]').count(),1);
      assert.equal(await card.locator('[data-act=debrief-preview]').getAttribute('href'),'/debriefing/?from=admin&preview=1&comp='+code);
      assert.equal(await card.locator('[data-act=station-settings]').count(),code==='KCR'?1:0);
      assert.equal(await page.locator('#admin-config-card-'+code+' .ops-station-editor').count(),0);
      assert.equal(await page.locator('#all-backup:visible').count(),1);
    }
    await layout('run');
    await page.goto(qa.origin+'/assessment/?admin=1&competition=KCR&step=config');
    await page.locator('#admin-tab-planning[aria-pressed=true]').waitFor();
    await kcrInfo.getByRole('heading',{name:'대회 기본 정보'}).waitFor();
    await plan.locator('a.planning-schedule-link').click();
    await page.locator('#main [data-step=planning][aria-current=location]').click();
    await page.locator('#admin-tab-planning[aria-pressed=true]').waitFor();
    assert.equal(new URL(page.url()).searchParams.get('competition'),'KCR');
    assert.deepEqual(scores(),before);
    assert.deepEqual(page.qaErrors,[]);assert.deepEqual(page.qaMissing,[]);
  }finally{await qa.close();api.close();}
});
