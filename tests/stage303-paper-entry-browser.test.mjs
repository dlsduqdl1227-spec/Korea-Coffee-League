import {openFullSheet} from './helpers/browser-fixture.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createPaperEntryFixture} from './helpers/paper-entry-fixture.mjs';
import {createBrowserFixture,inspectPage} from './helpers/browser-fixture.mjs';
import {auditTextContrast} from './helpers/contrast-audit.mjs';
const api=await createPaperEntryFixture(),qa=await createBrowserFixture({apiHandler:api.handle,pagesHeaders:true});
fs.mkdirSync('tmp/stage303-qa',{recursive:true});
try{
 const headers=(await fetch(qa.origin+'/assessment/')).headers;
 assert.equal(headers.get('x-frame-options'),'SAMEORIGIN');assert.match(headers.get('content-security-policy'),/frame-ancestors 'self'/);assert.doesNotMatch(headers.get('content-security-policy'),/frame-ancestors 'none'/);
 const protectedHeaders=(await fetch(qa.origin+'/debriefing/')).headers;assert.equal(protectedHeaders.get('x-frame-options'),'DENY');assert.match(protectedHeaders.get('content-security-policy'),/frame-ancestors 'none'/);
 const page=await qa.page(390,900),configs=(await api.rpc('getConfig')).configs;
 await page.goto(qa.origin+'/assessment/');
 await page.evaluate(({actor,configs})=>{_judge=actor;_configs=configs;saveAssessmentSession_();loadTeamPanel();},{actor:api.leads.KBC,configs});
 await page.locator('#team-comp-list [data-act=paper-entry]').waitFor();assert.equal(await page.locator('#team-comp-list [data-act=paper-entry]').count(),1);
 await page.locator('#team-comp-list [data-act=paper-entry]').click();await page.locator('#paper-roster input').first().waitFor();
 assert.equal(await page.locator('#paper-day-wrap').isVisible(),false,'finals do not show the main-day control');
 await page.locator('#paper-round').selectOption('본선');assert.equal(await page.locator('#paper-day-wrap').isVisible(),true);await page.locator('#paper-round').selectOption('결선');
 for(const width of [320,390,768,1440]){await page.setViewportSize({width,height:900});assert.equal((await inspectPage(page)).pageOverflow,false);assert.deepEqual(await auditTextContrast(page,'#pPaperEntry'),[]);await page.screenshot({path:'tmp/stage303-qa/setup-'+width+'.png'});}
 await page.setViewportSize({width:390,height:900});
 await page.locator('#paper-participant').selectOption({index:1});
 for(const target of api.targets.KBC)await page.locator('#paper-roster input[value="'+target.id+'"]').check();
 await page.locator('#paper-confirm').check();await page.locator('#paper-start').click();
 await page.waitForFunction(()=>_paperWorkspace.frames[0]?.contentWindow._paperEntryFrameContext);
 const frame0=page.frames().find(frame=>frame!==page.mainFrame()&&frame.url().includes('paperEntry=1'));assert.ok(frame0);
 await frame0.waitForFunction(()=>document.getElementById('evalKbc').classList.contains('active')&&participantListForCode_('KBC').length>0);
 await openFullSheet(frame0);
 await frame0.waitForFunction(()=>document.getElementById('kbc-num').value==='1');assert.equal(await frame0.locator('#kbc-participant-select').isDisabled(),true);await frame0.locator('#kbc-comment').fill('심사위원 1 독립 기록');
 await frame0.evaluate(()=>{localStorage.setItem('isolation','judge-one');kclSaveActiveEvalDraftNow_(true);});
 await page.locator('#paper-judge-tabs button').nth(1).click();await page.waitForFunction(()=>_paperWorkspace.frames[1]?.contentWindow._paperEntryFrameContext);
 const frame1=page.frames().filter(frame=>frame!==page.mainFrame()&&frame.url().includes('paperEntry=1')).find(frame=>frame!==frame0);assert.ok(frame1);
 await frame1.waitForFunction(()=>document.getElementById('kbc-num').value==='1');assert.equal(await frame1.locator('#kbc-participant-select').isDisabled(),true);
 await openFullSheet(frame1);
 assert.equal(await frame1.locator('#kbc-comment').inputValue(),'');assert.equal(await frame1.evaluate(()=>localStorage.getItem('isolation')),null);
 await frame1.locator('#kbc-comment').fill('심사위원 2 보존 기록');await page.locator('#paper-judge-tabs button').first().click();
 assert.equal(await frame0.locator('#kbc-comment').inputValue(),'심사위원 1 독립 기록');assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('kclAssessmentSession')).judgeToken),api.leads.KBC.judgeToken);
 assert.equal(await frame0.evaluate(()=>_registryLiveSyncTimer),null,'no per-judge background polling');
 assert.equal(await frame0.evaluate(()=>_judge.name),api.targets.KBC[0].name);assert.equal(await frame1.evaluate(()=>_judge.name),api.targets.KBC[1].name);
 const submitted=page.waitForResponse(r=>r.request().postDataJSON()?.action==='submitScores');
 await frame0.evaluate(()=>{document.getElementById('kbc-end-time').value='09분00초';updateKbcTimeStatus_();kbcSubmit();});assert.equal((await(await submitted).json()).success,true);
 await page.waitForFunction(()=>_paperWorkspace.entries[0].savedCount===1);
 const before=api.db.prepare('SELECT * FROM scores WHERE competition_code=? AND judge_name=?').get('KBC',api.targets.KBC[0].name);assert.ok(before);assert.match(before.payload_json,/심사위원 1 독립 기록/);
 assert.equal(await frame1.locator('#kbc-comment').inputValue(),'심사위원 2 보존 기록');
 const previousToken=await page.evaluate(()=>_paperWorkspace.entries[0].token);
 await page.locator('#paper-reselect').click();await page.locator('#paper-roster input[value="'+api.targets.KBC[1].id+'"]').uncheck();await page.locator('#paper-start').click();
 await page.waitForFunction(previous=>_paperWorkspace.entries[0]?.token!==previous&&_paperWorkspace.frames[0]?.contentWindow._paperEntryFrameContext,previousToken);
 const replacement=page.frames().find(frame=>frame!==page.mainFrame()&&frame.url().includes('paperEntry=1'));
 await replacement.waitForFunction(()=>document.getElementById('kbc-num').value==='1');
 await openFullSheet(replacement);
 assert.equal(await replacement.evaluate(()=>participantListForCode_('KBC')[0].evaluationCompleted),false,'manager can re-enter completed evaluations');
 await replacement.locator('#kbc-comment').fill('팀장 대체 최종 기록');const replaced=page.waitForResponse(r=>r.request().postDataJSON()?.action==='submitScores');
 await replacement.evaluate(()=>{document.getElementById('kbc-end-time').value='09분00초';updateKbcTimeStatus_();kbcSubmit();});assert.equal((await(await replaced).json()).success,true);
 const after=api.db.prepare('SELECT * FROM scores WHERE id=?').get(before.id);assert.match(after.payload_json,/팀장 대체 최종 기록/);assert.ok(!after.payload_json.includes('심사위원 1 독립 기록'));assert.equal(after.judge_name,before.judge_name);
 const preview=await api.rpc('getAdminDebriefPreview','KBC','1','결선',api.actor);assert.ok(!JSON.stringify(preview).includes('paperEntryAudit'));assert.ok(!JSON.stringify(preview).includes(api.leads.KBC.name));assert.ok(!JSON.stringify(preview).includes('submittedAt'));
 await page.locator('#paper-close').click();
 // Wait for the intended top-level preview, not a navigation signal from a hidden paper-entry iframe.
 await Promise.all([
   page.waitForURL('**/debriefing/**',{waitUntil:'domcontentloaded'}),
   page.locator('#team-comp-list [data-act=debrief-preview]').click({noWaitAfter:true})
 ]);
 await page.waitForFunction(()=>_adminPreviewActor&&_adminPreviewOptionsCode==='KBC');assert.deepEqual(await page.locator('#sel-comp option').evaluateAll(options=>options.map(o=>o.value).filter(Boolean)),['KBC']);
 await api.rpc('setTeamLeadPreviewPolicy',{enabled:false},api.actor);
 await page.reload();await page.waitForFunction(()=>!document.getElementById('admin-preview-box').classList.contains('active'));assert.equal(await page.evaluate(()=>_adminPreviewActor),null);
 const admin=await qa.page();await admin.goto(qa.origin+'/assessment/');await admin.evaluate(actor=>{_judge=actor;loadAdminPanel();adminSwitchSection('run');},api.actor);
 await admin.locator('#teamlead-preview-toggle').waitFor();await admin.waitForFunction(()=>!document.getElementById('teamlead-preview-toggle').disabled);assert.equal(await admin.locator('#teamlead-preview-toggle').isChecked(),false);
 await admin.locator('#teamlead-preview-toggle').check();await admin.waitForFunction(()=>document.getElementById('teamlead-preview-policy-message').textContent==='저장했습니다.');assert.equal((await api.rpc('getTeamLeadPreviewPolicy',api.actor)).enabled,true);
 const ikrc=await api.rpc('getAdminDebriefPreview','IKRC','A-1','결선',api.actor),debrief=await qa.page();await debrief.goto(qa.origin+'/debriefing/');
 await debrief.evaluate(res=>{renderResult(res);showPanel('pResult');},ikrc);assert.equal(await debrief.locator('.ikrc-score-unit-note').count(),1);assert.equal(await debrief.locator('.ikrc-score-unit-note h3').innerText(),'[안내] 로스팅 평가 점수 표기 차이 안내');
 assert.deepEqual(await debrief.locator('.ikrc-score-unit-note p').allTextContents(),['대회 당일 공지된 로스팅 평가 점수와 웹 심사 시스템상에 표기된 점수가 일부 다를 수 있습니다.','이는 시스템 입력 방식에 따른 차이로\n실제 대회장에서 0.5점 단위로 수기 시트지 심사가 진행되었으나,\n디브리핑용 웹 심사 시스템이 0.2점 단위(짝수 표기)만 지원하여\n0.5점이 0.4점으로 대체 환산되어 표기되었습니다.']);
 await debrief.evaluate(res=>renderResult(res),ikrc);assert.equal(await debrief.locator('.ikrc-score-unit-note').count(),1);
 assert.deepEqual(page.qaErrors,[]);assert.deepEqual(admin.qaErrors,[]);assert.deepEqual(debrief.qaErrors,[]);
 console.log('Stage303 UI: multi-judge private original forms, independent drafts/tokens/storage, saved-name attribution, replacement instead of duplicate, lead preview scoping, admin-only close/reopen policy, IKRC note and responsive contrast passed.');
}finally{await qa.close();api.close();}
