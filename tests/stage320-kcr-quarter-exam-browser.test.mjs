import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createSmsFixture} from './helpers/sms-fixture.mjs';
import {createBrowserFixture,inspectPage} from './helpers/browser-fixture.mjs';
import {auditTextContrast} from './helpers/contrast-audit.mjs';
const bank={format:'KCR_CLASS_QUESTION_BANK',version:1,source:'Synthetic only',questions:Array.from({length:25},(_,i)=>({id:'q'+i,prompt:'QA 규정 문항 '+(i+1)+' · 허용되는 판단을 선택해주세요.',choices:['QA 선택 A','QA 선택 B','QA 선택 C','QA 선택 D'],correct:i%4,category:i<11?'실격':'심사',source:'QA 조항',explanation:'QA 해설'}))};
async function configure(api){await api.ok('saveKcrClassConfiguration',{cohort:'2027-Q1',expectedRevision:0,bank,open:true,reviewConfirmed:true},api.actor);return (await api.ok('saveKcrClassCandidate',{cohort:'2027-Q1',expectedRevision:0,name:'QA 응시자',phone:'01032000001',affiliation:'QA 소속'},api.actor)).candidate;}

test('phone-only class login, accessible question navigation, draft restore and private submission work on mobile and desktop',async()=>{
  const api=await createSmsFixture(),qa=await createBrowserFixture({pagesHeaders:true,apiHandler:api.handle});fs.mkdirSync('tmp/stage320-qa',{recursive:true});
  try{
    await configure(api);const page=await qa.page(390,1000);
    await page.goto(qa.origin+'/');
    assert.equal(await page.getByRole('link',{name:'KCR 이론시험 응시',exact:true}).count(),0);
    assert.equal(await page.locator('a[href^="/competition/"]').count(),0);
    // Candidates receive a direct link; they do not need a judge account.
    await page.goto(qa.origin+'/kcr-class/?view=exam');
    assert.equal(await page.evaluate(()=>localStorage.getItem('kclAssessmentSession')),null);
    await page.locator('#class-login-name').fill('QA 응시자');await page.locator('#class-login-phone').fill('01032000001');await page.getByRole('button',{name:'인증번호 받기',exact:true}).click();await page.locator('#class-login-code').waitFor();await page.locator('#class-login-code').fill(api.lastCode());await page.getByRole('button',{name:'확인하고 접속',exact:true}).click();await page.locator('#class-start').waitFor();
    assert.equal(await page.locator('#class-tabs').isVisible(),false);await page.locator('#class-start').click();await page.locator('#class-exam').waitFor();assert.equal(await page.locator('#class-choices input').count(),4);assert.equal(await page.locator('#class-question-numbers button').count(),25);
    for(const selector of ['.class-context','.class-intro','.kcl-site-header','#class-submit'])assert.equal(await page.locator(selector).isVisible(),false);
    await page.locator('#class-choices input').nth(0).check();await page.waitForFunction(()=>document.getElementById('class-save-state').textContent==='저장 완료');
    await page.getByRole('button',{name:'다음 문항',exact:true}).click();
    assert.equal(await page.locator('#class-question-text').innerText(),bank.questions[1].prompt);
    await page.getByRole('button',{name:'1번 문항 · 선택함',exact:true}).click();
    assert.equal(await page.locator('#class-choices input').nth(0).isChecked(),true);
    await page.locator('#class-question-map-open').click();
    assert.equal(await page.locator('.class-question-map-grid button').count(),25);
    assert.match(await page.locator('#class-map-summary').innerText(),/미응답 24문항/);
    await page.locator('#class-first-missing').click();
    assert.equal(await page.locator('#class-question-progress').innerText(),'2 / 25문항');
    await page.locator('#class-question-map-open').click();
    await page.locator('.class-question-map-grid').getByRole('button',{name:'25번 문항',exact:true}).click();
    assert.equal(await page.locator('#class-question-text').innerText(),bank.questions[24].prompt);
    await page.locator('#class-question-numbers').getByRole('button',{name:'1번 문항 · 선택함',exact:true}).click();
    for(const width of [320,390,768,1440]){await page.setViewportSize({width,height:1000});assert.equal((await inspectPage(page)).pageOverflow,false);assert.deepEqual(await auditTextContrast(page,'#class-candidate-panel'),[]);}
    await page.setViewportSize({width:390,height:1000});await page.locator('#class-exam').screenshot({path:'tmp/stage320-qa/exam-mobile.png'});
    const deadline=JSON.parse(api.db.prepare("SELECT payload_json FROM sessions WHERE kind='KCR_CLASS_EXAM_V1'").get().payload_json).deadlineAt;
    await page.reload();await page.locator('#class-exam').waitFor();assert.equal(await page.locator('#class-choices input').nth(0).isChecked(),true);assert.equal(JSON.parse(api.db.prepare("SELECT payload_json FROM sessions WHERE kind='KCR_CLASS_EXAM_V1'").get().payload_json).deadlineAt,deadline);
    await page.locator('#class-question-map-open').click();
    await page.locator('#class-submit').click();await page.locator('#class-submitted').waitFor();assert.doesNotMatch(await page.locator('#class-submitted').innerText(),/4점|100점|정답 1/);await page.locator('#class-submitted-logout').click();await page.locator('#class-login-name').waitFor();assert.equal(await page.locator('#class-login-name').inputValue(),'');assert.deepEqual(page.qaErrors,[]);assert.deepEqual(page.qaMissing,[]);await page.close();
  }finally{await qa.close();api.close();}
});

test('candidate keeps the active quarter and position, retries an unsaved answer and reviews before expiry',async()=>{
  const api=await createSmsFixture(),cohort='2027-Q3';
  let offline=true,submissions=0;
  const qa=await createBrowserFixture({pagesHeaders:true,apiHandler:(body,request)=>{
    if(body.action==='saveKcrClassAnswer'&&offline)return Response.json({success:false,message:'연결 확인'});
    if(body.action==='submitKcrClassExam')submissions++;
    return api.handle(body,request);
  }});
  try{
    const mock={...bank,questions:bank.questions.slice(0,20)};
    await api.ok('saveKcrClassConfiguration',{cohort,expectedRevision:0,bank:mock,open:true,reviewConfirmed:true},api.actor);
    await api.ok('saveKcrClassCandidate',{cohort,expectedRevision:0,name:'QA 분기',phone:'01032000041'},api.actor);
    const page=await qa.page(390,844),find=id=>page.locator('#class-'+id);
    await page.goto(qa.origin+'/kcr-class/?view=exam');
    await find('login-name').waitFor();
    await find('quarter').selectOption('3');
    await find('notice').waitFor({state:'hidden'});
    await find('login-name').fill('QA 분기');
    await find('login-phone').fill('01032000041');
    await find('login-form').locator('button').click();
    await find('login-code').waitFor();
    await find('login-code').fill(api.lastCode());
    await find('verify-form').locator('[type=submit]').click();
    await find('start').click();
    await find('next').click();
    await find('choices').locator('label').nth(1).click();
    await find('retry-save').waitFor();
    await find('question-map-open').click();
    await find('submit').click();
    await find('question-map').waitFor({state:'hidden'});
    assert.equal(submissions,0);
    offline=false;
    await find('retry-save').click();
    await find('save-state').filter({hasText:'저장 완료'}).waitFor();
    await page.clock.install();
    await page.reload();
    await find('exam').waitFor();
    assert.equal(await find('quarter').inputValue(),'3');
    assert.equal(await find('question-progress').innerText(),'2 / 20문항');
    assert.equal(await find('choices').locator('input').nth(1).isChecked(),true);
    for(const [width,height] of [[320,568],[390,844],[768,1024],[1280,760]]){
      await page.setViewportSize({width,height});
      assert.equal((await inspectPage(page)).pageOverflow,false);
      const footer=await page.locator('.class-exam-footer').boundingBox();
      const choices=await find('choices').boundingBox();
      assert.ok(choices.y+choices.height<=footer.y);
      await find('question-map-open').click();
      const dialog=await find('question-map').boundingBox();
      assert.ok(dialog.x>=0&&dialog.x+dialog.width<=width&&dialog.y>=0&&dialog.y+dialog.height<=height);
      assert.deepEqual(await auditTextContrast(page,'#class-question-map'),[]);
      await find('map-close').click();
    }
    await find('question-map-open').click();
    await page.clock.fastForward(1801000);
    await find('submitted').waitFor();
    assert.equal(submissions,1);
    assert.equal(await find('question-map').isVisible(),false);
    assert.equal(await find('choices').locator('input').count(),0);
    assert.match(await find('completion').innerText(),/시간이 끝나/);
    assert.deepEqual(page.qaErrors,[]);
  }finally{await qa.close();api.close();}
});

test('KCR practice is manager-only, available before opening, and never creates an official attempt',async()=>{
  const api=await createSmsFixture(),actions=[];
  const qa=await createBrowserFixture({pagesHeaders:true,apiHandler:(body,request)=>{
    actions.push(body.action);
    return api.handle(body,request);
  }});
  try{
    const cohort='2027-Q2',excludedQuestionIds=['q0','q2','q11','q17','q22'];
    await api.ok('saveKcrClassConfiguration',{cohort,expectedRevision:0,bank:{...bank,excludedQuestionIds},open:false},api.actor);
    async function account(name,phone,access,accountType='TEAMLEAD'){
      await api.ok('upsertOperatorAccount',{name,phone,access,accountType,role:accountType==='JUDGE'?'센서리 심사위원':'대회팀장'},api.actor);
      return api.ok('judgeLogin',name,phone,'');
    }
    const lead=await account('QA 팀장','01032000051','KCR');
    const judge=await account('QA 심사','01032000052','KCR','JUDGE');
    const otherLead=await account('QA 타 대회','01032000053','MOB');
    for(const actor of [{},judge,otherLead]){
      const denied=await (await api.handle({action:'getKcrClassPractice',args:[{cohort},actor]})).json();
      assert.equal(denied.success,false);
      assert.equal(denied.questions,undefined);
    }
    const paper=await api.ok('getKcrClassPractice',{cohort},lead);
    assert.equal(paper.durationSeconds,1800);
    assert.deepEqual(paper.questions.map(q=>q.prompt),bank.questions.filter(q=>!excludedQuestionIds.includes(q.id)).map(q=>q.prompt));
    for(const q of paper.questions)assert.deepEqual(Object.keys(q).sort(),['choices','prompt']);
    await assert.rejects(api.rpc('getKcrClassPractice',{cohort:'2027-Q1'},lead),/시험 문항/);
    const before=await api.ok('getKcrClassManagement',{cohort},api.actor);
    for(const actor of [api.actor,lead]){
      const page=await qa.page(390,844);
      await page.addInitScript(a=>localStorage.setItem('kclAssessmentSession',JSON.stringify(a)),actor);
      const find=id=>page.locator('#class-'+id);
      await page.goto(qa.origin+'/kcr-class/?view=questions&cohort='+cohort);
      await find('practice').waitFor();
      const start=actions.length;
      await find('practice').click();
      await find('start').waitFor();
      assert.equal(await find('candidate-question-count').innerText(),'객관식 20문항');
      assert.equal(await find('login-card').isVisible(),false);
      assert.equal(await find('bank-review').innerText(),'');
      await find('start').click();
      await find('choices').locator('label').nth(2).click();
      await find('next').click();
      await find('previous').click();
      assert.equal(await find('choices').locator('input').nth(2).isChecked(),true);
      await find('question-map-open').click();
      assert.match(await find('map-summary').innerText(),/미응답 19문항/);
      await find('submit').click();
      await find('submitted').waitFor();
      assert.match(await find('result-note').innerText(),/반영되지 않았습니다/);
      assert.equal(await find('choices').locator('input').count(),0);
      assert.deepEqual(await page.evaluate(()=>[...Object.keys(localStorage),...Object.keys(sessionStorage)].filter(k=>k.startsWith('kcrClass'))),[]);
      await find('submitted-logout').click();
      await find('start').waitFor();
      await page.clock.install();
      await find('start').click();
      assert.equal(await find('choices').locator('input:checked').count(),0);
      await find('question-map-open').click();
      await page.clock.fastForward(1801000);
      await find('submitted').waitFor();
      assert.match(await find('completion').innerText(),/시간이 끝나/);
      assert.deepEqual(actions.slice(start),['getKcrClassPractice','getKcrClassPractice']);
      await find('submitted').locator('a').click();
      await find('practice').waitFor();
      assert.equal(await find('quarter').inputValue(),'2');
      assert.deepEqual(page.qaErrors,[]);
      await page.close();
    }
    assert.equal(api.messages.length,0);
    assert.equal(api.db.prepare("SELECT count(*) AS n FROM sessions WHERE kind='KCR_CLASS_EXAM_V1'").get().n,0);
    assert.deepEqual(await api.ok('getKcrClassManagement',{cohort},api.actor),before);
  }finally{await qa.close();api.close();}
});

test('manager workflow reviews a private question file, keeps quarters independent, and previews final result texts without sending',async()=>{
  const api=await createSmsFixture(),qa=await createBrowserFixture({pagesHeaders:true,apiHandler:api.handle});
  try{
    const page=await qa.page(390,1000);await page.addInitScript(actor=>localStorage.setItem('kclAdminActor',JSON.stringify(actor)),api.actor);await page.goto(qa.origin+'/admin/');
    await page.locator('.desk-switch [data-kcl-code=KCR]').click();
    await page.getByRole('link',{name:'KCR 시험 문제',exact:true}).click();
    await page.getByText('등록된 문제가 없습니다',{exact:true}).waitFor();assert.equal(await page.locator('#class-tab-config').getAttribute('aria-pressed'),'true');assert.equal(await page.locator('#class-candidate-panel').isVisible(),false);
    await page.locator('#class-bank-file').setInputFiles({name:'QA-private-bank.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(bank))});await page.getByRole('button',{name:'1번 문항 수정',exact:true}).click();
    const editor=page.getByRole('dialog',{name:'1번 문항 수정',exact:true}),position=editor.getByLabel('문제 번호',{exact:true});
    assert.equal(await position.inputValue(),'1');
    await position.fill('26');await editor.getByRole('button',{name:'수정 반영',exact:true}).click();assert.equal(await editor.isVisible(),true,'an out-of-range number does not change the draft');
    await position.fill('3');await editor.getByLabel('문제',{exact:true}).fill('QA 수정한 규정 문항');await editor.getByLabel('정답',{exact:true}).selectOption('2');await editor.getByLabel('운영진용 해설',{exact:true}).fill('QA 수정한 해설');
    await editor.getByRole('button',{name:'수정 반영',exact:true}).click();
    const question=page.locator('#class-bank-review .class-bank-question').nth(2);
    assert.match(await question.locator('summary').innerText(),/03[\s\S]*QA 수정한 규정 문항/);
    assert.match(await question.locator('.class-question-explanation').innerText(),/해설: QA 수정한 해설/);
    assert.equal((await api.ok('getKcrClassManagement',{cohort:'2027-Q1'},api.actor)).config.questions.length,0,'moving a question only edits the draft until explicit save');
    assert.equal(await page.locator('#class-open').isChecked(),false);
    await page.getByRole('button',{name:'시험 설정 저장',exact:true}).click();await page.waitForFunction(()=>document.getElementById('class-notice').textContent.startsWith('저장했습니다.'));
    const stored=(await api.ok('getKcrClassManagement',{cohort:'2027-Q1'},api.actor)).config;
    assert.equal(stored.open,false,'saving a question draft must not open the exam');
    assert.deepEqual(stored.questions.slice(0,3).map(item=>item.id),['q1','q2','q0']);
    assert.equal(stored.questions[2].correct,2);assert.equal(stored.questions[2].explanation,'QA 수정한 해설');
    await page.reload();await question.locator('summary').waitFor();
    assert.match(await question.locator('summary').innerText(),/QA 수정한 규정 문항/);
    await page.locator('#class-tab-roster').click();await page.getByRole('button',{name:'응시자 추가',exact:true}).click();await page.locator('#class-new-name').fill('QA 응시자');await page.locator('#class-new-phone').fill('01032000001');await page.locator('#class-new-affiliation').fill('QA 소속');await page.getByRole('button',{name:'응시자 저장',exact:true}).click();await page.locator('#class-roster .class-person').waitFor();
    assert.equal(api.messages.length,0,'opening a class or registering a candidate never sends messages');
    await page.locator('#class-tab-config').click();
    assert.equal(await page.locator('#class-bank-review li.class-bank-question').count(),25);
    assert.equal(await page.locator('#class-bank-review li.class-bank-question details[open]').count(),1);
    for(const width of [320,390,768,1440]){await page.setViewportSize({width,height:1000});const layout=await inspectPage(page);assert.equal(layout.pageOverflow,false);assert.deepEqual(layout.overflow,[]);assert.deepEqual(await auditTextContrast(page,'#class-config-panel'),[]);}
    await page.setViewportSize({width:390,height:1000});await page.screenshot({path:'tmp/stage320-qa/manage-questions-mobile.png'});
    await page.locator('#class-tab-results').click();await page.locator('#class-result-candidate').selectOption({label:'QA 응시자 · 응시 전'});assert.match(await page.locator('#class-theory-result').innerText(),/아직 제출/);assert.equal(await page.locator('.class-message-target').isDisabled(),true);
    await page.locator('#class-quarter').selectOption('2');await page.waitForFunction(()=>document.getElementById('class-bank-state').textContent.startsWith('0문항'));assert.equal(await page.locator('#class-bank-review .class-bank-question').count(),0);assert.equal(await page.locator('#class-roster .class-person').count(),0);assert.equal(await page.locator('#class-message-targets .class-person').count(),0);assert.equal(api.messages.length,0);assert.deepEqual(page.qaErrors,[]);assert.deepEqual(page.qaMissing,[]);await page.close();
  }finally{await qa.close();api.close();}
});

test('a direct question link shows a protected entry; admin exam view never fetches or leaves private question details in the DOM',async()=>{
  const api=await createSmsFixture(),actions=[],qa=await createBrowserFixture({apiHandler:(body,request)=>{actions.push(body.action);return api.handle(body,request);}});
  try{
    await configure(api);
    const guest=await qa.page(390,850);await guest.goto(qa.origin+'/kcr-class/?view=questions');await guest.getByRole('link',{name:'관리자 로그인',exact:true}).waitFor();assert.equal(await guest.locator('#class-bank-review li').count(),0);assert.equal(actions.includes('getKcrClassManagement'),false);
    await guest.getByRole('link',{name:'관리자 로그인',exact:true}).click();
    await guest.locator('.kcl-legacy-login > summary').click();await guest.locator('#loginName').fill(api.env.KCL_ADMIN_PHONE);await guest.locator('#loginPhone').fill(api.env.KCL_ADMIN_PASSWORD);await guest.locator('#loginSecret').fill(api.env.KCL_ADMIN_SECRET_CODE);await guest.locator('#admin-login-button').click();await guest.locator('#class-bank-review .class-bank-question').first().waitFor();
    assert.equal(new URL(guest.url()).searchParams.get('view'),'questions');
    await guest.getByRole('button',{name:'응시 화면 보기',exact:true}).click();await guest.locator('#class-login-name').waitFor();assert.equal(await guest.locator('#class-bank-review li').count(),0);assert.equal(await guest.locator('#class-tabs').isVisible(),false);
    const loads=actions.filter(a=>a==='getKcrClassManagement').length;
    await guest.reload();await guest.locator('#class-login-name').waitFor();assert.equal(actions.filter(a=>a==='getKcrClassManagement').length,loads);
    await guest.getByRole('button',{name:'문제·운영 보기',exact:true}).click();await guest.locator('#class-bank-review .class-bank-question').first().waitFor();assert.equal(await guest.locator('#class-bank-review .class-bank-question').count(),25);assert.equal(api.messages.length,0);
    const page=await qa.page(390,850);
    for(const [code,phone] of [['MOB','01032000022'],['KCR','01032000023']]){
      const name=code+' QA 팀장';
      await api.ok('upsertOperatorAccount',{accountType:'TEAMLEAD',name,phone,access:code,role:'대회팀장'},api.actor);
      const lead=await api.ok('judgeLogin',name,phone,'');
      await page.goto(qa.origin+'/assessment/');await page.evaluate(actor=>{_judge=actor;loadTeamPanel();},lead);await page.locator('#pTeam.active').waitFor();
      assert.equal(await page.locator('#kcr-team-class-link').isVisible(),code==='KCR');
    }
  }finally{await qa.close();api.close();}
});

test('the manager can keep five questions in reserve, and a shorter exam shows twenty answer slots',async()=>{
  const api=await createSmsFixture(),qa=await createBrowserFixture({pagesHeaders:true,apiHandler:api.handle});
  try{
    const cohort='2027-Q1',page=await qa.page(390,850);
    await api.ok('saveKcrClassConfiguration',{cohort,expectedRevision:0,bank,open:false},api.actor);
    await page.addInitScript(actor=>localStorage.setItem('kclAdminActor',JSON.stringify(actor)),api.actor);await page.goto(qa.origin+'/kcr-class/?view=questions');
    await page.getByRole('button',{name:'문항 구성 변경',exact:true}).click();
    const selection=page.getByRole('dialog',{name:'시험 문항 구성',exact:true}),apply=selection.getByRole('button',{name:'구성 반영',exact:true});
    assert.equal(await selection.getByRole('checkbox').count(),25);assert.equal(await apply.isDisabled(),true);
    for(const no of [13,14,17,19,21])await selection.getByRole('checkbox',{name:no+'번 문항 제외',exact:true}).check();
    assert.equal(await selection.getByRole('status').innerText(),'20문항 사용 · 5문항 보관');
    for(const width of [320,390,768,1440]){
      await page.setViewportSize({width,height:850});
      const box=await selection.boundingBox();assert.ok(box.x>=0&&box.x+box.width<=width);assert.equal((await inspectPage(page)).pageOverflow,false);
    }
    await apply.click();
    await page.getByText('20문항 · 실격 11문항 · 보관 5문항 · 저장 전',{exact:true}).waitFor();
    assert.equal(await page.locator('#class-bank-review .class-bank-question').count(),20);
    assert.equal(await page.locator('#class-open').isChecked(),false);
    await page.getByRole('button',{name:'시험 설정 저장',exact:true}).click();await page.waitForFunction(()=>document.getElementById('class-notice').textContent.startsWith('저장했습니다.'));
    await page.reload();await page.getByText('20문항 · 실격 11문항 · 보관 5문항',{exact:true}).waitFor();
    await page.getByRole('button',{name:'1번 문항 수정',exact:true}).click();
    const editor=page.getByRole('dialog',{name:'1번 문항 수정',exact:true});
    assert.equal(await editor.getByLabel('문제 번호',{exact:true}).getAttribute('max'),'20');
    await editor.getByRole('button',{name:'취소',exact:true}).click();
    const saved=(await api.ok('getKcrClassManagement',{cohort},api.actor)).config;
    assert.deepEqual(saved.questions,bank.questions);assert.deepEqual(saved.excludedQuestionIds,['q12','q13','q16','q18','q20']);
    assert.equal(saved.open,false);
    await api.ok('saveKcrClassConfiguration',{cohort,expectedRevision:saved.revision,open:true,reviewConfirmed:true},api.actor);
    await api.ok('saveKcrClassCandidate',{cohort,expectedRevision:0,name:'QA 짧은 시험',phone:'01032000031'},api.actor);
    await page.setViewportSize({width:390,height:850});
    await page.getByRole('button',{name:'응시 화면 보기',exact:true}).click();
    await page.locator('#class-login-name').fill('QA 짧은 시험');await page.locator('#class-login-phone').fill('01032000031');
    await page.getByRole('button',{name:'인증번호 받기',exact:true}).click();await page.locator('#class-login-code').waitFor();await page.locator('#class-login-code').fill(api.lastCode());await page.getByRole('button',{name:'확인하고 접속',exact:true}).click();
    await page.getByText('객관식 20문항',{exact:true}).waitFor();
    await page.locator('#class-start').click();await page.locator('#class-exam').waitFor();
    assert.equal(await page.locator('#class-question-numbers button').count(),20);
    await page.getByRole('button',{name:'20번 문항',exact:true}).click();
    assert.equal(await page.locator('#class-question-progress').innerText(),'20 / 20문항');
    assert.equal(await page.locator('#class-next').isHidden(),true);
    assert.equal(await page.locator('#class-map-label').innerText(),'전체 문항');
    await page.getByRole('button',{name:'제출 전 답안 검토'}).click();
    assert.equal(await page.locator('#class-map-time').isVisible(),true);
    assert.equal(await page.locator('#class-answer-count').innerText(),'0 / 20문항 선택');
    let confirmation='';page.once('dialog',dialog=>{confirmation=dialog.message();});
    await page.locator('#class-submit').click();await page.locator('#class-submitted').waitFor();assert.match(confirmation,/미응답 20문항/);
    assert.equal(await page.locator('#kcl-activity').isVisible(),false);
    assert.doesNotMatch(await page.locator('#class-submitted').innerText(),/0점|70점|정답 0/);
    assert.deepEqual(page.qaErrors,[]);assert.deepEqual(page.qaMissing,[]);
  }finally{await qa.close();api.close();}
});
