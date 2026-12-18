import assert from 'node:assert/strict';
import test from 'node:test';
import {createRpcFixture} from './helpers/rpc-fixture.mjs';
import {createBrowserFixture} from './helpers/browser-fixture.mjs';

test('KCAC 2027 touch screens, blind assignment, draft and submission through Pages RPC',async t=>{
  const api=await createRpcFixture();
  const qa=await createBrowserFixture({apiHandler:api.handle,pagesHeaders:true});
  t.after(async()=>{await qa.close();api.close();});
  const {rpc,actor}=api,accounts=[];
  for(let i=0;i<10;i++){
    const name='심사'+i,phone='0108300000'+i;
    await rpc('upsertOperatorAccount',{access:'KCAC',accountType:'JUDGE',role:i<2?'헤드 심사위원':'패턴 심사위원',name,phone},actor);
    accounts.push(await rpc('judgeLogin',name,phone));
  }
  const panel=await rpc('getKcacPanel2027',actor);
  const ids=accounts.map((_,i)=>panel.judges.find(j=>j.name==='심사'+i).id);
  await rpc('saveKcacPanel2027',{heads:ids.slice(0,2),patterns:ids.slice(2),sensory:ids.slice(2,6),revision:panel.revision},actor);
  await rpc('upsertParticipant',{competitionCode:'KCAC',name:'익명선수',phone:'01090001234',uniqueNo:'1',prelimCupNo:'1',finalCupNo:'1'},actor);
  const page=await qa.page(390,844,{hasTouch:true,reducedMotion:'reduce'});
  async function start(round,i){
    await rpc('updateCompetitionAdminSettings',{code:'KCAC',currentRound:round,isActive:true},actor);
    const config=(await rpc('getConfig')).configs.find(c=>c.code==='KCAC');
    assert.equal(config.kcacYear,2027);
    await page.goto(qa.origin+'/assessment/');
    await page.evaluate(([judge,config])=>{_judge=judge;_configs=[config];_selComp=config;return startKcac();},[accounts[i],config]);
    const card=page.locator('dialog .kc-person').first();
    await card.waitFor();
    if(round==='예선')assert.doesNotMatch(await card.innerText(),/익명선수/);
    await card.click();
  }
  const sheet=page.locator('dialog.kc27[open]').last();
  const next=()=>sheet.locator('[data-action=next]').click();
  const choose=async v=>{await sheet.locator('.kc-five:not(.kc-steps) [data-point="'+v+'"]').click();await next();};
  await start('예선',2);
  await sheet.locator('nav button').last().click();
  await next();
  assert.match(await sheet.locator('[role=alert]').innerText(),/패턴 완성도/);
  await sheet.locator('[data-action=tags]').click();
  await sheet.locator('[data-tag]').first().click();
  await sheet.locator('[data-action=done]').click();
  await choose(4);
  await sheet.locator('[data-action=close]').click();
  await page.locator('.kc-person').first().click();
  assert.match(await sheet.locator('h2').innerText(),/패턴 균형/);
  for(let i=0;i<4;i++)await choose(3);
  await next();
  await sheet.getByText(/저장 완료/).waitFor();
  await start('결선',2);
  for(const input of await sheet.locator('[data-check]').all())await input.check();
  await next();
  assert.equal(await sheet.locator('[data-point=미수행]').count(),0);
  for(let i=0;i<4;i++)await choose(5);
  await next();
  await sheet.getByText(/저장 완료/).waitFor();
  await start('결선',0);
  await next();
  for(const input of await sheet.locator('[data-check]').all())await input.check();
  await next();
  for(const width of [320,390,768,1440]){
    await page.setViewportSize({width,height:844});
    assert.ok(await sheet.evaluate(d=>[d,...d.querySelectorAll('header,nav,section,footer')].every(n=>n.scrollWidth<=n.clientWidth+1)),'overflow '+width);
  }
  for(let i=0;i<8;i++)await choose(5);
  await sheet.locator('[data-decision=min]').fill('10');
  await sheet.locator('[data-decision=sec]').fill('30.1');
  await sheet.locator('[data-decision=technique]').selectOption('에칭');
  for(const input of await sheet.locator('[data-check]').all())await input.check();
  assert.match(await sheet.locator('footer').innerText(),/시간 −6점/);
  await next();await next();
  await sheet.getByText(/저장 완료/).waitFor();
  assert.deepEqual(page.qaErrors,[]);
});
