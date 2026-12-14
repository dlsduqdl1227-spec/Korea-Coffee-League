import assert from 'node:assert/strict';
import test from 'node:test';
import {createBrowserFixture} from './helpers/browser-fixture.mjs';

test('same-origin CSP keeps Excel import/export and Pretendard working without a browser CDN',async()=>{
  const qa=await createBrowserFixture({pagesHeaders:true});
  try{
    const page=await qa.page(390,844,{reducedMotion:'reduce'});
    const remote=[];
    await page.route('**/*',route=>{
      const host=new URL(route.request().url()).origin;
      if(host===qa.origin)return route.continue();
      remote.push(host);
      return route.abort();
    });
    await page.addInitScript(()=>{
      window.kclPolicyIssues=[];
      document.addEventListener('securitypolicyviolation',event=>window.kclPolicyIssues.push(event.effectiveDirective));
    });
    const registry=await page.goto(qa.origin+'/registry/');
    const csp=registry.headers()['content-security-policy'];
    assert.match(csp,/script-src 'self'/);
    assert.doesNotMatch(csp,/https?:\/\/|unsafe-eval/);
    assert.match(csp,/frame-ancestors 'none'/);
    await page.waitForFunction(()=>window.XLSX?.version==='0.20.3');
    const values=await page.evaluate(()=>{
      const wb=XLSX.utils.book_new(),sheet=XLSX.utils.aoa_to_sheet([['이름','대회'],['합성 참가자','KCR']]);
      XLSX.utils.book_append_sheet(wb,sheet,'선수');
      const bytes=XLSX.write(wb,{bookType:'xlsx',type:'array',compression:true});
      return XLSX.utils.sheet_to_json(XLSX.read(bytes,{type:'array'}).Sheets['선수'],{header:1});
    });
    assert.deepEqual(values,[['이름','대회'],['합성 참가자','KCR']]);
    const fonts=await page.evaluate(async()=>(await document.fonts.load('16px Pretendard','한글')).map(font=>font.status));
    assert.deepEqual(fonts,['loaded']);
    assert.deepEqual(await page.evaluate(()=>window.kclPolicyIssues),[]);
    const judge=await page.goto(qa.origin+'/assessment/');
    assert.match(judge.headers()['content-security-policy'],/frame-ancestors 'self'/);
    assert.doesNotMatch(judge.headers()['content-security-policy'],/https?:\/\/|unsafe-eval/);
    assert.equal(await page.evaluate(()=>new Promise(resolve=>ensureXlsxLib_(resolve))),true);
    assert.equal(await page.evaluate(()=>window.XLSX.version),'0.20.3');
    assert.deepEqual(await page.evaluate(()=>window.kclPolicyIssues),[]);
    assert.deepEqual(remote,[]);
    assert.deepEqual(page.qaErrors,[]);
    assert.deepEqual(page.qaMissing,[]);
  }finally{await qa.close();}
});

test('saved review tags and thumbnail URLs keep punctuation as data',async()=>{
  const qa=await createBrowserFixture({pagesHeaders:true});
  try{
    const page=await qa.page(390,844);
    await page.goto(qa.origin+'/assessment/');
    const label='과일 "배" & \'자두\' · &#39;';
    const image='/assets/kcl-tab-icon.svg?캡션="예시"&버전=1';
    const result=await page.evaluate(({label,image})=>{
      let clicked;
      window.toggleReviewSmartTag=(...args)=>{clicked=args;};
      const tagWrap=document.createElement('div');
      tagWrap.innerHTML=reviewSelectedSmartTagsHtml_(7,[label],false);
      const tag=tagWrap.firstElementChild;
      document.body.append(tagWrap);
      tag.click();
      tagWrap.remove();
      const gallery=document.createElement('template');
      gallery.innerHTML=detailMediaHtml_({payload:{rows:[{media:{snapshots:[{full:image,thumb:image}]}}]}},'KCAC');
      const thumb=gallery.content.querySelector('img');
      return {clicked,text:tag.textContent,tagAttrs:tag.getAttributeNames(),image:thumb.getAttribute('src'),imageAttrs:thumb.getAttributeNames()};
    },{label,image});
    assert.deepEqual(result,{clicked:[7,label],text:label+' ×',tagAttrs:['class','onclick'],image,imageAttrs:['src','alt']});
    assert.deepEqual(page.qaErrors,[]);
  }finally{await qa.close();}
});
