import assert from 'node:assert/strict';
import {createAllDebriefFixture} from './helpers/all-debrief-fixture.mjs';
import {createBrowserFixture,inspectPage,openLegacyLogin} from './helpers/browser-fixture.mjs';
import {auditTextContrast} from './helpers/contrast-audit.mjs';

const api=await createAllDebriefFixture(),qa=await createBrowserFixture({apiHandler:api.handle,pagesHeaders:true});
const mixed={name:'운영 동선 확인 계정',phone:'01077890001'};
const single={name:'KCR 팀장 확인 계정',phone:'01077890002'};
const macros=['competitions','scores','participants','operators'];
const snapshot=()=>Object.fromEntries(macros.map(t=>[t,api.db.prepare('SELECT * FROM '+t+' ORDER BY rowid').all()]));
const open=async(page,path)=>page.goto(qa.origin+path);
async function login(page,u){
 await openLegacyLogin(page);
 await page.locator('#inp-name').fill(u.name);
 await page.locator('#inp-phone').fill(u.phone);
 assert.match(await page.locator('#inp-phone').inputValue(),/^010-\d{4}-\d{4}$/);
 await page.locator('#judge-login-button').click();
}
try{
 for(const [accountType,code,role] of [['TEAMLEAD','KCR','대회팀장'],['TEAMLEAD','KBC','대회팀장'],['JUDGE','MOB','센서리 헤드 심사위원']]){
  await api.rpc('upsertOperatorAccount',{...mixed,accountType,access:code,role},api.actor);
 }
 await api.rpc('upsertOperatorAccount',{...single,accountType:'TEAMLEAD',access:'KCR',role:'대회팀장'},api.actor);
 for(const code of ['KCR','MOB','KBC','KCAC','IKRC'])await api.rpc('updateCompetitionAdminSettings',{code,isActive:true,debriefing:['MOB','KCAC','IKRC'].includes(code),currentRound:'예선'},api.actor);
 const role=await api.rpc('judgeLogin',mixed.name,mixed.phone);
 assert.deepEqual((await api.rpc('getAdminConsoleData',role)).configs.map(c=>c.code).sort(),['KBC','KCR']);
 for(const [action,args] of [['getAdminConsoleData',[role,'MOB']],['getRegistryData',['MOB',role]],['deleteLoginSecurityCode',[role]]]){
  assert.equal((await (await api.handle({action,args})).json()).success,false,action);
 }
 const adminOnly=await (await api.handle({action:'judgeLogin',args:[api.actor.name,api.actor.phone]})).json();
 assert.equal(adminOnly.code,'ADMIN_LOGIN_REQUIRED');
 const records=snapshot();
 const page=await qa.page(360,850);
 await open(page,'/assessment/?competition=KCR&workspace=team');
 assert.equal(await page.locator('#judge-entry-title').textContent(),'팀장 운영 로그인');
 assert.doesNotMatch(await page.locator('#pLogin').innerText(),/KCR/);
 assert.equal(await page.locator('#comp-list .comp-card').count(),0);
 assert.equal(await page.locator('#inp-security-code').isVisible(),false);
 await login(page,mixed);
 await page.locator('#team-workspace-title[data-kcl-code=KCR]').waitFor();
 assert.deepEqual(await page.locator('#team-comp-list [data-team-competition]').evaluateAll(ns=>ns.map(n=>n.dataset.teamCompetition)),['KCR']);
 assert.equal(await page.locator('#team-workspace-competition').isVisible(),false);
 await open(page,'/assessment/');await page.locator('#pTeam.active').waitFor();
 assert.deepEqual(await page.locator('#team-workspace-competition button').evaluateAll(ns=>ns.map(n=>n.dataset.kclCode).sort()),['KBC','KCR']);
 await page.locator('#team-workspace-competition [data-kcl-code=KCR]').click();
 assert.equal(await page.locator('#team-comp-list [data-team-competition=MOB]').count(),0);
 const visibleCards=()=>page.locator('#team-comp-list [data-team-competition]:visible').evaluateAll(ns=>ns.map(n=>n.dataset.teamCompetition));
 assert.deepEqual(await visibleCards(),['KCR']);
 assert.equal(await page.locator('#kcr-team-class-link').isVisible(),true);
 const run=page.locator('#team-comp-list [data-team-competition=KCR] .ops-team-run');
 assert.ok(await run.locator('.ops-evaluation-actions [data-act=judge-qr]').isVisible());
 assert.ok(await run.locator('.ops-results [data-act=score-backup]').isVisible());
 await run.locator('[data-act=kcr-stations]').click();
 await run.locator('.ops-station-editor').waitFor();
 await run.locator('[data-station-close]').click();
 assert.equal(await run.locator('.ops-station-editor').isVisible(),false);
 await page.locator('[data-team-competition=KCR] [data-team-step=planning]').click();
 assert.equal(await page.locator('[data-team-competition=KCR] [data-team-step=config]').count(),0);
 await page.locator('[data-team-competition=KCR]').getByLabel('예선 시작일',{exact:true}).waitFor();
 await page.locator('#team-workspace-competition [data-kcl-code=KBC]').click();
 assert.deepEqual(await visibleCards(),['KBC']);
 assert.equal(await page.locator('#kcr-team-class-link').isVisible(),false);
 assert.equal(await page.locator('[data-team-competition=KBC] [data-team-step=config]').count(),0);
 await page.locator('[data-team-competition=KBC]').getByLabel('본선 시작일',{exact:true}).waitFor();
 for(const width of [360,768,1440]){
  await page.setViewportSize({width,height:850});
  assert.equal((await inspectPage(page)).pageOverflow,false);
  assert.deepEqual(await auditTextContrast(page,'#pTeam'),[]);
 }
 // The same account can judge only its assigned MOB role, even on reload.
 await open(page,'/assessment/?competition=MOB&workspace=judge');
 await page.locator('#pSelect.active').waitFor();
 assert.equal(await page.locator('#comp-list .comp-card').count(),1);
 assert.equal(await page.locator('#btn-eval').innerText(),'MOB 헤드 켈리브레이션 입력');
 assert.equal(await page.locator('#btn-calibration').isVisible(),true);
 assert.equal(await page.locator('#pSelect a[href="/kcr-class/?view=exam"]').count(),0);
 await page.reload();await page.locator('#pSelect.active').waitFor();
 assert.equal(await page.evaluate(()=>_selComp?.code),'MOB');
 // An open, unassigned competition never becomes an evaluation entry point.
 await open(page,'/assessment/?competition=KCAC&workspace=judge');
 await page.locator('#pSelect.active').waitFor();
 assert.equal(await page.locator('#comp-list .comp-card').count(),0);
 assert.equal(await page.locator('#btn-eval').isDisabled(),true);
 // Even a legacy assignment to a previously open event must not select its old form.
 await page.evaluate(()=>{_judge.access='KCAC,IKRC';renderCompList();});
 assert.match(await page.locator('#comp-list').innerText(),/규정 개편 중/);
 assert.deepEqual(await page.locator('#comp-list [role=button],#btn-eval:visible,#btn-review:visible').allTextContents(),[]);
 assert.equal(await page.evaluate(()=>_selComp),null);
 // Stored QR codes have no workspace parameter. The other active assignment
 // must never be automatically selected in their place.
 const qr=await qa.page(360,740);
 for(const code of ['KCAC','IKRC']){
  await qr.goto(await page.evaluate(code=>judgeEntryUrl_({code}),code));
  await qr.evaluate(configs=>{
    _judge={role:'심사위원',accountType:'JUDGE',access:'KCAC,IKRC,KCR'};
    _configs=configs;
    showPanel('pSelect');
  },(await api.rpc('getConfig')).configs);
  assert.equal(await qr.evaluate(()=>_selComp),null);
  assert.equal(await qr.locator('#comp-list .assigned-comp-pick,#comp-list [data-kcl-code=IKRC]').count(),0);
  await qr.locator('#judge-assignment-links a').waitFor();
 }
 // A different person must not inherit the prior team's available controls.
 const solo=await qa.page(390,850);
 await open(solo,'/assessment/?competition=MOB&workspace=team');await login(solo,single);
 await solo.locator('#pTeam.active').waitFor();
 assert.equal(await solo.locator('#team-workspace-competition').isVisible(),false);
 assert.equal(await solo.locator('#team-comp-list [data-team-competition]').count(),0);
 assert.match(await solo.locator('#team-comp-list').innerText(),/해당 대회의 운영팀장 계정/);
 const player=await qa.page(360,850);
 await open(player,'/debriefing/?comp=KCR');await player.getByText('이 대회의 디브리핑은 아직 공개되지 않았습니다.',{exact:true}).waitFor();
 assert.equal(await player.locator('#public-identity-fields').isVisible(),false);
 assert.equal(await player.locator('#sel-comp option[value=MOB]').count(),0);
 await open(player,'/debriefing/?comp=MOB');
 await player.waitForFunction(()=>document.getElementById('sel-comp')?.value==='MOB');
 await player.locator('#public-identity-fields').waitFor();
 assert.equal(await player.locator('#sel-comp').inputValue(),'MOB');
 assert.equal(await player.locator('#debrief-comp-field').isVisible(),false);
 await player.locator('#inp-phone').fill('01032000001');
 assert.equal(await player.locator('#inp-phone').inputValue(),'010-3200-0001');
 await player.locator('#debrief-entry-context').click();await player.waitForURL(qa.origin+'/debriefing/');
 await player.locator('#debrief-comp-field').waitFor();
 assert.equal(await player.locator('#sel-comp option[value=MOB]').count(),1);
 assert.equal(await player.locator('#sel-comp option[value=KCAC],#sel-comp option[value=IKRC]').count(),0);
 for(const code of ['IKRC','KCAC']){
   await open(player,'/debriefing/?comp='+code);
   await player.locator('#debrief-public-status:not([hidden])').waitFor();
   assert.equal(await player.locator('#public-identity-fields').isVisible(),false);
 }
 await open(player,'/debriefing/?comp=MOB');
 await player.getByRole('button',{name:/뒤로가기/}).click();
 await player.waitForURL(qa.origin+'/debriefing/');
 // The login form does not display an unused code field, but still honors an
 // active code until an authenticated administrator deletes that setting.
 api.env.KCL_LOGIN_SECURITY_PEPPER='fixture-only-security-code-pepper';
 await api.rpc('setLoginSecurityCode',{code:'4819',confirmCode:'4819'},api.actor);
 const protectedPage=await qa.page(390,850);
 await open(protectedPage,'/assessment/?competition=KCR&workspace=team');await login(protectedPage,single);
 await protectedPage.locator('#inp-security-code').waitFor();
 await protectedPage.locator('#inp-security-code').fill('4819');
 await protectedPage.locator('#judge-login-button').click();
 await protectedPage.locator('#pTeam.active').waitFor();
 assert.equal((await api.rpc('deleteLoginSecurityCode',api.actor)).enabled,false);
 for(const p of [page,solo,player]){
  assert.deepEqual(p.qaErrors,[]);
  assert.deepEqual(p.qaMissing,[]);
 }
 assert.deepEqual(snapshot(),records,'viewing a workspace must not change any official record or setting');
 console.log('Stage327: scoped team login, mixed judging/management, persisted session, restricted roster, publication and three viewport sizes passed.');
}finally{await qa.close();api.close();}
