import test from 'node:test';
import assert from 'node:assert/strict';
import {createRpcFixture} from './helpers/rpc-fixture.mjs';
import {createBrowserFixture,inspectPage} from './helpers/browser-fixture.mjs';

test('one competition follows the admin through all four steps without replacing other edits',async()=>{
  const api=await createRpcFixture(),qa=await createBrowserFixture({pagesHeaders:true,apiHandler:api.handle});
  try {
    const page=await qa.page(390,844,{hasTouch:true,reducedMotion:'reduce'});
    await page.addInitScript(actor=>{
      localStorage.setItem('kclAdminActor',JSON.stringify(actor));
      localStorage.setItem('kclAssessmentSession',JSON.stringify({judgeToken:actor.judgeToken}));
    },api.actor);
    const steps=['일정·진출','명단·권한','대회 설정','평가·결과'];
    const positions=new Map();
    async function layout(id){
      for(const width of [320,390,768,1440]){
        await page.setViewportSize({width,height:880});
        const nav=page.locator('nav[aria-label="대회 운영 순서"]:visible');
        await nav.getByText('평가·결과',{exact:true}).waitFor({state:'visible'});
        assert.deepEqual(await nav.locator('strong').allTextContents(),steps,id+' navigation at '+width);
        if(id!=='home'){
          const box=await nav.boundingBox();
          if(id==='schedule')positions.set(width,box);
          else if(id!=='run')assert.deepEqual(box,positions.get(width),id+' must not move the four steps at '+width);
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
    await page.goto(qa.origin+'/admin/?competition=IKRC');
    await page.locator('#adminMain').waitFor();
    assert.equal(await page.locator('#admin-overview-competition').inputValue(),'IKRC');
    assert.equal(await page.locator('#admin-overview-competition option').count(),6);
    assert.equal(await page.locator('#admin-overview-competition option[value=KCAC],#site-copy-target option[value=KCAC]').count(),0);
    await layout('home');
    await page.locator('#admin-overview-competition').selectOption('KCR');
    await page.locator('#admin-overview-planning').click();
    await page.locator('#admin-tab-planning[aria-pressed=true]').waitFor();
    const date=page.locator('#admin-section-planning:visible').getByLabel('예선 시작일',{exact:true});
    await date.waitFor();
    await layout('schedule');
    await page.locator('#pAdmin [data-step=registry]').click();
    await page.waitForFunction(()=>document.getElementById('comp')?.value==='KCR');
    assert.equal(await page.locator('.ops-steps [data-step=run]').getAttribute('href'),'/assessment/?admin=1&competition=KCR');
    await layout('registry');
    await page.locator('#admin-workspace-competition [data-kcl-code=MOB]').click();
    assert.equal(await page.locator('#comp').inputValue(),'MOB');
    await page.locator('#main [data-step=config]').click();
    await page.locator('#admin-tab-config[aria-pressed=true]').waitFor();
    await page.locator('#admin-config-card-MOB:visible').waitFor();
    await layout('config');
    const choose=code=>page.locator('#admin-workspace-competition [data-kcl-code='+code+']').click();
    await page.locator('#admin-tab-planning').click();
    await date.fill('2027-04-03');
    await page.locator('#admin-tab-config').click();
    await page.locator('#admin-cfg-name-MOB').fill('검토 중인 대회명');
    await choose('KCR');
    await page.locator('#admin-config-card-KCR [data-open-planning]').click();
    const plan=page.locator('#admin-section-planning [data-planning-code=KCR]');
    const setting=plan.getByLabel('평가 열기',{exact:true});
    await setting.waitFor();
    const original=await setting.isChecked();
    await setting.click();
    await plan.getByRole('button',{name:'일정·진출 기준 저장',exact:true}).click();
    await page.waitForFunction(v=>!!_adminConsole.configs.find(c=>c.code==='KCR').isActive!==v,original);
    await choose('MOB');
    await page.locator('#admin-tab-config').click();
    assert.equal(await page.locator('#admin-cfg-name-MOB').inputValue(),'검토 중인 대회명');
    await page.locator('#admin-tab-planning').click();
    assert.equal(await page.locator('#admin-section-planning [data-planning-code=MOB]').getByLabel('예선 시작일',{exact:true}).inputValue(),'2027-04-03');
    await page.locator('#admin-tab-run').click();
    assert.equal(await page.locator('#admin-workspace-competition [data-kcl-code=KCAC]').count(),0);
    for(const code of ['KCR','IKRC','MOC','MOB','KBC','KTCC']){
      await choose(code);
      const card=page.locator('#admin-comp-list [data-workspace-competition]:visible');
      assert.equal(await card.getAttribute('data-workspace-competition'),code);
      assert.equal(await card.locator('details:visible').count(),0);
      assert.ok(await card.locator('.ops-evaluation-actions [data-act=judge-qr]').isVisible());
      assert.equal(await card.locator('[data-act=score-backup],.workspace-operation-extras').count(),0);
      assert.equal(await card.locator('[data-act=paper-entry]').count(),1);
      assert.equal(await card.locator('[data-act=debrief-preview]').getAttribute('href'),'/debriefing/?from=admin&preview=1&comp='+code);
      assert.equal(await card.locator('[data-act=station-settings]').count(),['IKRC','KCR'].includes(code)?1:0);
      assert.equal(await page.locator('#admin-config-card-'+code+' .ops-station-editor').count(),0);
      assert.equal(await page.locator('#all-backup:visible').count(),1);
    }
    await layout('run');
    assert.deepEqual(scores(),before);
    assert.deepEqual(page.qaErrors,[]);assert.deepEqual(page.qaMissing,[]);
  }finally{await qa.close();api.close();}
});
