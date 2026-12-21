import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {createBrowserFixture,inspectPage} from './helpers/browser-fixture.mjs';

const out='tmp/stage331-qa';

test('site navigation shows a non-blocking progress line and reveals the new page',async()=>{
  const qa=await createBrowserFixture();
  fs.mkdirSync(out,{recursive:true});
  try{
    for(const width of [390,1440]){
      const page=await qa.page(width,860,{isMobile:width===390,hasTouch:width===390});
      await page.addInitScript(()=>{
        sessionStorage.setItem('kcl.homeIntro.seen.v2','1');
        localStorage.setItem('kcl.evalDraft.motion-qa','keep-draft');
        document.addEventListener('animationstart',event=>{
          if(event.animationName==='kcl-view-appear')document.documentElement.dataset.qaArrival='1';
        });
      });
      await page.goto(qa.origin+'/');
      await page.waitForFunction(()=>document.documentElement.dataset.qaArrival==='1');
      await page.waitForFunction(()=>!document.querySelector('.kcl-view-entering'));
      assert.equal(await page.locator('html').evaluate(el=>el.classList.contains('kcl-page-pending')),false);
      // Observe the outgoing style at the end of the real click dispatch. Chromium can
      // suspend evaluation of the old document while the new document is in flight.
      await page.evaluate(()=>{
        window.addEventListener('click',()=>{
          const el=document.documentElement;
          const bar=getComputedStyle(el,'::before');
          console.debug('kcl-motion-probe '+JSON.stringify({pending:el.classList.contains('kcl-page-pending'),
            animates:bar.animationName,pointer:bar.pointerEvents,overflow:el.scrollWidth>el.clientWidth+1}));
        },{once:true});
      });
      await page.route(/\/debriefing\/$/,async route=>{
        await new Promise(resolve=>setTimeout(resolve,350));
        await route.continue();
      });
      const [probe]=await Promise.all([
        page.waitForEvent('console',{predicate:message=>message.text().startsWith('kcl-motion-probe ')}),
        page.waitForRequest(request=>request.isNavigationRequest()&&new URL(request.url()).pathname==='/debriefing/'),
        page.locator('.home-role-nav a[href="/debriefing/"]').click()
      ]);
      assert.deepEqual(JSON.parse(probe.text().slice('kcl-motion-probe '.length)),
        {pending:true,animates:'kcl-page-progress',pointer:'none',overflow:false});
      await page.waitForURL('**/debriefing/');
      await page.waitForFunction(()=>document.documentElement.dataset.qaArrival==='1');
      assert.equal(await page.locator('html').evaluate(el=>el.classList.contains('kcl-page-pending')),false);
      assert.equal(await page.evaluate(()=>localStorage.getItem('kcl.evalDraft.motion-qa')),'keep-draft');
      assert.equal((await inspectPage(page)).pageOverflow,false);
      await page.screenshot({path:out+'/arrival-'+width+'.png'});
      await page.goBack();
      await page.locator('#home-title').waitFor();
      assert.equal(await page.locator('html').evaluate(el=>el.classList.contains('kcl-page-pending')),false);
      assert.deepEqual(page.qaErrors,[]);
      assert.deepEqual(page.qaMissing,[]);
      await page.close();
    }
  }finally{await qa.close();}
});

test('in-app views animate only when they change and preserve input, focus and layout',async()=>{
  const qa=await createBrowserFixture();
  try{
    const page=await qa.page(390,860,{hasTouch:true,isMobile:true});
    await page.goto(qa.origin+'/assessment/');
    const before=await page.evaluate(()=>{
      localStorage.setItem('kcl.evalDraft.motion-qa','score and note kept');
      const input=document.getElementById('kcl-login-email');
      input.value='motion-qa@example.test';input.focus();
      return {width:document.documentElement.scrollWidth,focus:document.activeElement.id,value:input.value};
    });
    const sameView=await page.evaluate(()=>{
      const active=KCLPageMotion.activeView();
      KCLPageMotion.reveal(active,active);
      return {width:document.documentElement.scrollWidth,focus:document.activeElement.id,value:document.getElementById('kcl-login-email').value};
    });
    assert.deepEqual(sameView,before);
    const changed=await page.evaluate(()=>{
      showPanel('pKtccSetup');
      const panel=document.getElementById('pKtccSetup');
      return {classPresent:panel.classList.contains('kcl-view-entering'),animation:getComputedStyle(panel).animationName};
    });
    assert.deepEqual(changed,{classPresent:true,animation:'kcl-view-appear'});
    await page.waitForFunction(()=>!document.querySelector('.kcl-view-entering'));
    assert.equal(await page.evaluate(()=>{showPanel('pKtccSetup');return !!document.querySelector('.kcl-view-entering');}),false);
    assert.equal(await page.locator('#kcl-login-email').inputValue(),'motion-qa@example.test');
    assert.equal(await page.evaluate(()=>localStorage.getItem('kcl.evalDraft.motion-qa')),'score and note kept');
    assert.equal((await inspectPage(page)).pageOverflow,false);
    assert.deepEqual(page.qaErrors,[]);
    await page.close();
  }finally{await qa.close();}
});

test('mobile feedback follows the actual save, prevents repeat taps and releases on failure',async t=>{
  const qa=await createBrowserFixture();
  t.after(()=>qa.close());
  const page=await qa.page(390,844,{isMobile:true,hasTouch:true});
  await page.goto(qa.origin+'/assessment/');
  const saves=[];
  await page.route('**/api/rpc*',async route=>{
    if(route.request().postDataJSON()?.action!=='saveKcrStationSettings')return route.continue();
    saves.push(reply=>route.fulfill({status:200,json:reply}));
  });
  await page.evaluate(()=>{
    const button=document.createElement('button');
    button.id='save-check';
    button.onclick=()=>{
      window.qaCommits=(window.qaCommits||0)+1;
      google.script.run.withSuccessHandler(()=>{}).withFailureHandler(()=>{}).saveKcrStationSettings({});
    };
    document.body.append(button);
    document.getElementById('kcl-login-email').value='keep@example.test';
    button.click();button.click();
  });
  const wait=async count=>{
    for(let i=0;i<100&&saves.length<count;i++)await page.waitForTimeout(25);
    assert.equal(saves.length,count);
  };
  await wait(1);
  const button=page.locator('#save-check'),status=page.locator('#kcl-activity');
  assert.equal(await page.evaluate(()=>window.qaCommits),1);
  assert.equal(await button.getAttribute('aria-busy'),'true');
  assert.equal(await status.getAttribute('data-state'),'work');
  assert.equal(await status.evaluate(el=>getComputedStyle(el).pointerEvents),'none');
  await saves[0]({success:false,message:'retry'});
  await status.waitFor({state:'hidden'});
  assert.equal(await button.getAttribute('aria-busy'),null);
  assert.equal(await page.locator('#kcl-login-email').inputValue(),'keep@example.test');
  await button.evaluate(el=>el.click());
  await wait(2);
  await saves[1]({success:true});
  await page.waitForFunction(()=>document.getElementById('kcl-activity').dataset.state==='done');
  assert.equal(await status.innerText(),'저장 완료');
  await status.waitFor({state:'hidden'});
  assert.equal(await button.getAttribute('aria-busy'),null);
  assert.equal(await page.evaluate(()=>window.qaCommits),2);
});

test('reduced motion, blocked assets and non-navigation clicks leave pages usable',async()=>{
  const qa=await createBrowserFixture();
  try{
    const reduced=await qa.page(390,860,{reducedMotion:'reduce'});
    await reduced.goto(qa.origin+'/assessment/');
    assert.deepEqual(await reduced.evaluate(()=>{
      KCLPageMotion.begin();
      showPanel('pKtccSetup');
      return [document.documentElement.classList.contains('kcl-page-pending'),!!document.querySelector('.kcl-view-entering')];
    }),[false,false]);
    await reduced.getByRole('button',{name:'홈',exact:true}).click();
    await reduced.locator('#home-title').waitFor();
    assert.equal(await reduced.locator('#kcl-home-splash').isVisible(),false);
    assert.deepEqual(reduced.qaErrors,[]);
    await reduced.close();

    const normal=await qa.page(390,860);
    await normal.goto(qa.origin+'/');
    assert.deepEqual(await normal.evaluate(()=>{
      const anchor=document.createElement('a');
      document.body.append(anchor);
      const pending=()=>document.documentElement.classList.contains('kcl-page-pending');
      const click=extra=>anchor.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,...extra}));
      // Use the real skip control for same-document navigation; no new page should be loading.
      anchor.href='#home-title';anchor.click();const hash=pending();
      anchor.href='/admin/';anchor.addEventListener('click',event=>event.preventDefault(),{once:true});
      anchor.click();const cancelled=pending();
      anchor.target='_blank';click({ctrlKey:true});const modified=pending();anchor.remove();
      // A restored page must never keep showing an old loading indicator.
      KCLPageMotion.begin();window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
      return [hash,cancelled,modified,pending()];
    }),[false,false,false,false]);
    await normal.close();
    const noMotionScript=await qa.page(390,860);
    await noMotionScript.route('**/assets/kcl-page-motion.js*',route=>route.abort());
    await noMotionScript.goto(qa.origin+'/');
    await noMotionScript.locator('.home-role-nav a[href^="/assessment/"]').click();
    await noMotionScript.locator('#judge-entry-title').waitFor();
    assert.equal(await noMotionScript.locator('html').evaluate(el=>el.classList.contains('kcl-page-pending')),false);
    await noMotionScript.close();
  }finally{await qa.close();}
});
