import test from 'node:test';
import assert from 'node:assert/strict';
import {createBrowserFixture} from './helpers/browser-fixture.mjs';
import {createRpcFixture} from './helpers/rpc-fixture.mjs';

test('KCAC photos: select by player, inspect as assigned judge, move crosshair, submit, lock and review',async t=>{
  const api=await createRpcFixture();
  const qa=await createBrowserFixture({pagesHeaders:true,apiHandler:api.handle});
  t.after(async()=>{await qa.close();api.close();});
  const {rpc,actor}=api;
  const ids=[];
  for(let i=0;i<10;i++){
    const name='패널'+i,phone='0109020000'+i;
    await rpc('upsertOperatorAccount',{name,phone,accountType:'JUDGE',access:'KCAC',role:i<2?'헤드 심사위원':'패턴 심사위원'},actor);
    ids.push(api.db.prepare('SELECT id FROM operators WHERE name=?').get(name).id);
  }
  const {revision}=await rpc('getKcacPanel2027',actor);
  await rpc('saveKcacPanel2027',{revision,heads:ids.slice(0,2),patterns:ids.slice(2),sensory:ids.slice(2,6)},actor);
  await rpc('upsertParticipant',{competitionCode:'KCAC',name:'실명확인용',affiliation:'소속확인용',uniqueNo:'99',prelimCupNo:'7',finalCupNo:'1'},actor);
  const page=await qa.page(390,844,{hasTouch:true,reducedMotion:'reduce'});
  await page.addInitScript(a=>{
    localStorage.setItem('kclAdminActor',JSON.stringify(a));
    localStorage.setItem('kclAssessmentSession',JSON.stringify({judgeToken:a.judgeToken}));
  },actor);
  await page.goto(qa.origin+'/assessment/?admin=1&competition=KCAC');
  page.setDefaultTimeout(6500);
  await page.locator('#admin-tab-planning[aria-pressed=true]').waitFor();
  await page.locator('#admin-tab-run').click();
  await page.locator('[data-act=kcac-photos]:visible').click();
  const sheet=page.locator('dialog.kc27[open]').last();
  await sheet.getByText('7번 컵 · 실명확인용').click();
  const bytes=await page.evaluate(()=>{
    const c=document.createElement('canvas');c.width=c.height=800;
    const g=c.getContext('2d');g.fillStyle='#ddd';g.fillRect(0,0,800,800);
    g.fillStyle='#966a40';g.arc(400,400,335,0,2*Math.PI);g.fill();
    return c.toDataURL().split(',')[1];
  });
  await sheet.locator('input[type=file]').setInputFiles({name:'실명확인용.png',mimeType:'image/png',buffer:Buffer.from(bytes,'base64')});
  await sheet.locator('.kc-sample img').waitFor();
  const save=sheet.locator('[data-action=save]');
  assert.equal(await save.isDisabled(),true);
  await sheet.locator('input[type=checkbox]').check();
  await save.click();
  await sheet.getByText(/등록됨/).waitFor();
  await page.screenshot({path:'tmp/stage370/list.png'});
  const judge=await rpc('judgeLogin','패널2','01090200002');
  const config=(await rpc('getConfig')).configs.find(c=>c.code==='KCAC');
  const mobile=await qa.page(390,844,{hasTouch:true,reducedMotion:'reduce'});
  mobile.setDefaultTimeout(6500);
  await mobile.goto(qa.origin+'/assessment/');
  await mobile.evaluate(([j,c])=>{_judge=j;_configs=[c];_selComp=c;return startKcac();},[judge,config]);
  const form=mobile.locator('dialog.kc27[open]').last();
  await form.getByText('7번 컵',{exact:false}).click();
  await form.locator('.kc-thumbnail img').waitFor();
  const type=await form.evaluate(root=>['h2','.kc-value strong','.kc-five small','footer button'].map(selector=>{
    const style=getComputedStyle(root.querySelector(selector));
    return style.fontFamily.startsWith('Pretendard')?parseFloat(style.fontSize):-1;
  }));
  assert.deepEqual(type,[18,30,12,16]);
  assert.doesNotMatch(await mobile.locator('body').innerText(),/실명확인용|소속확인용/);
  await mobile.screenshot({path:'tmp/stage370/score.png'});
  for(const [width,height] of [[320,568],[320,844],[360,640],[390,844],[768,844],[1440,844]]){
    await mobile.setViewportSize({width,height});
    await mobile.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    assert.ok(await form.locator('section').evaluate(s=>s.scrollWidth<=s.clientWidth+1&&s.scrollHeight<=s.clientHeight+1),'photo at '+width);
    assert.ok(await form.evaluate(s=>{
      const rect=q=>s.querySelector(q).getBoundingClientRect();
      const track=rect('[data-kc-score]');
      return track.height>=44&&track.top>=rect('.kc-value').bottom-1&&track.bottom<=rect('.kc-five').top+1;
    }),'slider touch area and labels at '+width);
  }
  await mobile.setViewportSize({width:390,height:844});
  const cmd=key=>form.locator('[data-action="'+key+'"]').click();
  await cmd('photo');await cmd('lines');await cmd('in');
  assert.equal(await form.locator('output').innerText(),'1.5×');
  await form.locator('.kc-canvas').tap({position:{x:130,y:290}});
  const cx=await form.locator('.kc-cross').evaluate(el=>el.style.getPropertyValue('--cx'));
  assert.ok(parseFloat(cx)<50);
  await mobile.screenshot({path:'tmp/stage370/view.png'});
  await cmd('close');
  await form.locator('.kc-five [data-point="4"]').first().click();
  await cmd('next');await cmd('photo');
  // The saved guide is drawn on image load. A second dialog may mount
  // before the browser finishes decoding its copy of the JPEG.
  await form.locator('.kc-cross').waitFor({state:'visible'});
  assert.equal(await form.locator('.kc-cross').evaluate(el=>el.style.getPropertyValue('--cx')),cx);
  await cmd('reset');assert.equal(await form.locator('.kc-cross').isVisible(),false);await cmd('close');
  for(let i=0;i<4;i++){await form.locator('.kc-five [data-point="4"]').first().click();await cmd('next');}
  assert.doesNotMatch(await mobile.evaluate(()=>JSON.stringify(localStorage)),/실명확인용|소속확인용|data:image/);
  await cmd('next');
  await form.getByText(/저장 완료/).waitFor();
  const review=await rpc('getReviewList','KCAC',judge);
  assert.doesNotMatch(JSON.stringify(review),/실명확인용|소속확인용|data:image/);
  assert.match(JSON.stringify(review),/photoRevision/);
  await sheet.locator('[data-round=예선]').click();
  await sheet.getByText('보기',{exact:true}).click();
  assert.equal(await sheet.locator('[type=file]').count(),0);
  assert.deepEqual([...page.qaErrors,...mobile.qaErrors],[]);
});
