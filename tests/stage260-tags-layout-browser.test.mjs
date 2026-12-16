import {openFullSheet} from './helpers/browser-fixture.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createBrowserFixture,inspectPage} from './helpers/browser-fixture.mjs';
const qa=await createBrowserFixture();fs.mkdirSync('tmp/stage260-qa',{recursive:true});
async function custom(page,scope,label){
 await page.locator(scope+' .kcl-tag-launch').first().click();
 const input=page.locator('#kcl-smart-tag-picker .kcl-tag-picker-custom input');
 await input.fill(label);await input.press('Enter');
 assert.match(await page.locator('#kcl-smart-tag-picker .kcl-tag-picker-selected').innerText(),new RegExp(label));
 await page.locator('#kcl-smart-tag-picker .kcl-tag-picker-done').click();
 assert.equal(await page.locator(scope+' .custom-tag-row').first().isVisible(),false);
 assert.equal(await page.locator(scope+' .kcl-tag-fallback').first().isVisible(),false);
}
async function compact(page,selector){
 await page.evaluate(async()=>{await document.fonts.ready;});
 const boxes=await page.locator(selector).evaluateAll(els=>els.map(e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,align:getComputedStyle(e).textAlign};}));
 assert.ok(boxes.length>=6);
 assert.ok(new Set(boxes.map(b=>Math.round(b.y))).size<=2,'tabs must fit into no more than two rows');
 const overflowing=await page.locator(selector).evaluateAll(els=>els.filter(e=>{
  const range=document.createRange();range.selectNodeContents(e);
  const bounds=e.getBoundingClientRect();
  return e.scrollWidth>e.clientWidth+1||[...range.getClientRects()].some(text=>text.left<bounds.left-1||text.right>bounds.right+1);
 }).map(e=>e.textContent));
 assert.deepEqual(overflowing,[],`attribute labels cannot overflow their button at ${page.viewportSize().width}px`);
 for(let i=0;i<boxes.length;i++){
  const box=boxes[i];assert.equal(box.align,'center');assert.ok(box.height>=44);
  if(i){const before=boxes[i-1];assert.ok(box.y>before.y||(box.y===before.y&&box.x>=before.x+before.width));}
 }
}
try{
 for(const width of [320,390,768,1440]){
  const page=await qa.page(width,844);await page.goto(qa.origin+'/assessment/');
  await page.evaluate(()=>{_judge={name:'QA',type:'ADMIN',accountType:'ADMIN',judgeToken:'local'};refreshParticipantAssignmentsForActiveComp_=()=>{};kclMaybeRestoreDraftForActiveEval_=()=>{};_selComp={code:'KCR',name:'KCR',currentRound:'결선',isActive:true};initCuppingEval([201,202],'결선평가','Blending',true,false,{id:'qa',label:'스테이션 1',start:201,end:202});renderLogoSlots();});
  await compact(page,'#cupping-attr-tabs .attr-tab');
  assert.equal(await page.locator('#evalCupping [data-comp-logo=KCR]').count(),1);
  assert.equal(await page.locator('#evalCupping .eval-header img').evaluate(el=>el.complete&&el.naturalWidth>0),true);
  await page.locator('#kcr-sensory-comment-flavor').fill('직접 쓴 원문 유지');
  const peer=await page.evaluate(()=>JSON.stringify(_cupping.cups[1]));
  await custom(page,'#cupping-attr-card','귤껍질, 꽃향');
  assert.equal(await page.locator('#kcr-sensory-comment-flavor').inputValue(),'직접 쓴 원문 유지');
  const id=await page.evaluate(()=>_cupping.cups[0].flavorTagIds[0]);assert.ok(!id.includes(','));
  assert.deepEqual(await page.evaluate(id=>KcrSensoryTags.labels(JSON.parse(JSON.stringify([id]))),id),['귤껍질, 꽃향']);
  await page.locator('#cupping-next-cup').click();await page.locator('#cupping-previous-cup').click();
  assert.equal(await page.evaluate(()=>JSON.stringify(_cupping.cups[1])),peer);
  assert.equal(await page.evaluate(()=>_cupping.cups[0].flavorTagIds[0]),id);
  await page.screenshot({path:`tmp/stage260-qa/kcr-${width}.png`});
  await page.evaluate(()=>{hideEval();_selComp={code:'KBC',name:'KBC',currentRound:'예선'};startKbc();});
  await openFullSheet(page);
  await custom(page,'#evalKbc','직접 기록 향미');
  assert.match(await page.evaluate(()=>JSON.stringify(kbcCollectTagPayload_())),/직접 기록 향미/);
  await page.evaluate(()=>{hideEval();_selComp={code:'MOB',name:'MOB',currentRound:'예선'};startMob();});
  await openFullSheet(page);
  await custom(page,'#evalMob','은은한 꽃향');
  assert.equal((await inspectPage(page)).pageOverflow,false);
  assert.deepEqual(page.qaErrors,[]);assert.deepEqual(page.qaMissing,[]);await page.close();
 }
}finally{await qa.close();}
console.log('Stage260: visible ordered attribute tabs, compact logo, KCR/KBC/MOB direct tags, cup isolation and 320/390/768/1440px passed.');
