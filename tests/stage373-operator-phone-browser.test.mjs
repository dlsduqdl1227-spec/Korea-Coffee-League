import assert from 'node:assert/strict';
import test from 'node:test';
import {createRpcFixture} from './helpers/rpc-fixture.mjs';
import {createBrowserFixture,selectOperationsCompetition} from './helpers/browser-fixture.mjs';
import {seedKcrStations,stationSubmission} from './helpers/kcr-station-fixture.mjs';

test('KCR phone: station selection, empty round, fair start, practice management and notice contrast',async t=>{
  const api=await createRpcFixture(),qa=await createBrowserFixture({apiHandler:api.handle,pagesHeaders:true});
  t.after(async()=>{await qa.close();api.close()});
  const {judges,stations,lead}=await seedKcrStations(api);
  for(const judge of judges)await api.rpc('submitScores',stationSubmission(judge,stations[0],21,true));
  await api.rpc('submitScores',stationSubmission(judges[0],stations[1],21));
  const p=await qa.page(375,755,{isMobile:true,hasTouch:true,reducedMotion:'reduce'});
  p.setDefaultTimeout(8500);
  async function start(){
    await p.goto(qa.origin+'/assessment/');
    await p.evaluate(actor=>{_judge=actor;_adminPreferredSection='config';loadAdminPanel();},api.actor);
    await selectOperationsCompetition(p,'KCR','stations');
  }
  await start();
  const panel=p.locator('#admin-station-editor-KCR [data-kcr-station-manager]');
  const entries=panel.locator('[data-ikrc-station-row]');
  const screen=async name=>{
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
    if(process.env.KCL_CAPTURE_373){
      await panel.locator('.station-select-bar').evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
      await p.screenshot({path:'tmp/kcl-373-style/'+name+'.png'});
    }
  };
  const save=async()=>{
    const saved=p.waitForResponse(r=>r.request().postDataJSON()?.action==='saveKcrStationSettings');
    await panel.locator('[data-kcr-save-stations]').tap();
    const data=await(await saved).json();assert.ok(data.success,data.message);
    return data.optionSettings.kcrStations.byRound;
  };
  await panel.waitFor();
  await entries.nth(0).locator('[data-station-select]').tap();
  await entries.nth(2).locator('[data-station-select]').tap();
  assert.equal(await panel.locator('details.station-editor[open]').count(),0);
  assert.equal(await panel.locator('[data-station-select]:checked').count(),2);
  assert.notEqual(await entries.nth(0).evaluate(el=>getComputedStyle(el).borderColor),
    await entries.nth(1).evaluate(el=>getComputedStyle(el).borderColor),'only checked stations get the selected border');
  assert.equal(await panel.locator('[data-station-dirty=true]').count(),0);
  await screen('station');
  await p.evaluate(()=>{window.confirm=()=>false;});
  await panel.locator('[data-station-delete]').tap();
  assert.equal(await entries.count(),3);
  await p.evaluate(()=>{window.confirm=()=>true;});
  await panel.locator('[data-station-delete]').tap();
  assert.equal(await entries.count(),1);
  const after=await save();
  assert.deepEqual(after.예선.map(s=>s.id),['stable-b']);
  assert.equal(after.결선.length,3);
  await panel.locator('[data-station-all]').tap();
  await panel.locator('[data-station-delete]').tap();
  assert.equal((await save()).예선.length,0);
  await start();
  assert.equal(await entries.count(),0);
  assert.equal((await api.rpc('getKcrStationEvaluationState',judges[0])).completion.stations.length,0);
  await panel.locator('[data-station-pane=batch]').tap();
  await panel.locator('[data-batch-end]').fill('4');
  await panel.locator('[data-batch-apply]').tap();
  assert.equal(await entries.count(),1);
  assert.equal((await save()).예선.length,1);
  const before=await api.rpc('getRanking','KCR',api.actor,'예선');
  await p.evaluate(lead=>{_judge=lead;_selComp=_configs.find(c=>c.code==='KCR');_reviewCalibrationOnly=false;goReviewByCode('KCR','KCR','pTeam');},lead);
  await p.locator('#review-mode [data-practice=yes]').tap();
  const rows=p.locator('.practice-rows input');
  await rows.first().waitFor();
  assert.equal(await rows.count(),4);
  await rows.first().tap();
  // A direct (no-station) calibration uses the long daily title.
  await p.evaluate(()=>{document.getElementById('review-count-val').textContent='2027-03-01 켈리브레이션';});
  for(const width of [320,390,768]){
    await p.setViewportSize({width,height:width===320?640:844});
    await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const layout=await p.evaluate(()=>{
      const box=selector=>document.querySelector(selector).getBoundingClientRect();
      const refresh=box('#review-list-refresh'),title=box('#review-title');
      return [
        title.right<=box('#review-count-val').left+1,
        box('#review-mode').right<=refresh.left+1,
        refresh.right<=innerWidth+1,
        box('.practice-history .mono-selection').bottom<=box('.practice-rows').top+1,
        document.documentElement.scrollWidth<=innerWidth+1
      ];
    });
    assert.deepEqual(layout,[true,true,true,true,true],width+'px: title, refresh and selected records stay separate');
  }
  if(process.env.KCL_CAPTURE_373)await p.screenshot({path:'tmp/kcl-373-style/practice.png'});
  await p.locator('.practice-history .mono-selection button').tap();
  await p.waitForFunction(()=>document.querySelectorAll('.practice-rows input').length===3);
  assert.deepEqual((await api.rpc('getRanking','KCR',api.actor,'예선')).ranking,before.ranking);
  await p.locator('#review-mode [data-practice=no]').tap();
  await p.locator('#review-admin-round-control:visible').waitFor();
  await p.evaluate(actor=>{_judge=actor;showPanel('pSelect');goReviewByCode('KCR','KCR','pSelect');},judges[0]);
  assert.equal(await p.locator('#review-mode').isVisible(),false);
  for(const edited of [false,true]){
    const contrast=await p.evaluate(done=>{
      const id='kbc-comment-warning';setCommentWarning(id,'sample',done);
      const el=document.getElementById(id),css=getComputedStyle(el);
      const lum=color=>color.match(/\d+/g).slice(0,3).map(Number).map(x=>x/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4).reduce((n,v,i)=>n+v*[.2126,.7152,.0722][i],.05);
      const a=lum(css.color),b=lum(css.backgroundColor);
      return Math.max(a,b)/Math.min(a,b);
    },edited);
    assert.ok(contrast>=4.5,contrast);
  }
  assert.deepEqual(p.qaErrors,[]);
});
