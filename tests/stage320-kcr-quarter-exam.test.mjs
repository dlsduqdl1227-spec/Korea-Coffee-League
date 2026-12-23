import test from 'node:test';
import assert from 'node:assert/strict';
import {createSmsFixture} from './helpers/sms-fixture.mjs';
const bank=(offset=0)=>({format:'KCR_CLASS_QUESTION_BANK',version:1,source:'Synthetic QA, not a real examination key',questions:Array.from({length:25},(_,i)=>({id:'q'+i,prompt:'QA 객관식 문항 '+(i+1),choices:['QA 선택 A','QA 선택 B','QA 선택 C','QA 선택 D'],correct:(i+offset)%4,category:'QA',source:'QA 조항',explanation:'QA 전용 해설'}))});
async function call(api,action,input,actor=api.actor,cookie=''){const response=await api.handle({action,args:[input,actor]},{headers:cookie?{Cookie:cookie}:{}});return {body:await response.json(),response};}
async function ok(api,action,input,actor=api.actor,cookie=''){const r=await call(api,action,input,actor,cookie);assert.equal(r.body.success,true,action+': '+r.body.message);return r;}
async function configure(api,cohort='2027-Q1'){
  await ok(api,'saveKcrClassConfiguration',{cohort,expectedRevision:0,bank:bank(),open:true,reviewConfirmed:true});
  const candidate=(await ok(api,'saveKcrClassCandidate',{cohort,expectedRevision:0,name:'QA 응시자',phone:'01032000001',affiliation:'QA 소속'})).body.candidate;
  return candidate;
}
async function login(api,candidate,cohort='2027-Q1'){
  const pending=(await ok(api,'requestKcrClassOtp',{cohort,name:candidate.name,phone:candidate.phone},{})).body;
  const verified=await ok(api,'verifyKcrClassOtp',{cohort,challengeToken:pending.challengeToken,code:api.lastCode()},{});
  return {actor:{classToken:'cookie'},cookie:verified.response.headers.get('Set-Cookie').split(';')[0],pending};
}
function secretSnapshot(api,attempt){return JSON.parse(api.db.prepare("SELECT payload_json FROM sessions WHERE kind='KCR_CLASS_EXAM_V1' AND json_extract(payload_json,'$.id')=?").get(attempt.id).payload_json);}
async function answer(api,login,attempt,amount){const snapshot=secretSnapshot(api,attempt);for(const question of snapshot.questions.slice(0,amount))attempt=(await ok(api,'saveKcrClassAnswer',{cohort:attempt.cohort,attemptId:attempt.id,expectedRevision:attempt.revision,questionId:question.id,answer:question.correct},login.actor,login.cookie)).body.attempt;return attempt;}

test('quarter-scoped phone authentication, 25x4-point grading, 30-minute immutable clock and private results preserve every competition',async()=>{
  const api=await createSmsFixture();try{
    const before=JSON.stringify(['scores','participants','operators','competitions'].map(t=>api.db.prepare('SELECT * FROM '+t+' ORDER BY id').all()));
    const candidate=await configure(api),self=await login(api,candidate),scope={cohort:'2027-Q1'};
    assert.match(self.cookie,/__Host-kcr_class_session=/);
    const unknown=await call(api,'startKcrClassExam',scope,{});assert.equal(unknown.body.success,false);
    let attempt=(await ok(api,'startKcrClassExam',{...scope,startedAt:'2099-01-01',durationSeconds:99999},self.actor,self.cookie)).body.attempt;
    assert.equal(Date.parse(attempt.deadlineAt)-Date.parse(attempt.startedAt),1800000);assert.equal(attempt.questions.length,25);
    secretSnapshot(api,attempt).questions.forEach((question,i)=>{assert.deepEqual(question.choices.slice().sort(),bank().questions[i].choices.slice().sort());assert.equal(question.choices[question.correct],bank().questions[i].choices[i%4]);});
    assert.doesNotMatch(JSON.stringify(attempt),/"(?:correct|explanation|score|result)":/);
    const originalId=attempt.id,startedAt=attempt.startedAt;attempt=await answer(api,self,attempt,18);
    const snapshot=secretSnapshot(api,attempt);
    const practice=await ok(api,'getKcrClassPractice',scope,{...api.actor,classToken:'cookie'},self.cookie);
    assert.equal(practice.body.questions.length,25);
    assert.doesNotMatch(JSON.stringify(practice.body),/"(?:correct|explanation|attempt|candidate|answers|score|result|roster)":/);
    assert.equal((await call(api,'getKcrClassPractice',scope,self.actor,self.cookie)).body.success,false);
    assert.deepEqual(secretSnapshot(api,attempt),snapshot,'practice must not touch the current official attempt');
    const repeated=(await ok(api,'startKcrClassExam',scope,self.actor,self.cookie)).body.attempt;assert.equal(repeated.id,originalId);assert.equal(repeated.startedAt,startedAt);
    const originalQuestions=secretSnapshot(api,attempt).questions,newBank=bank(1);
    newBank.questions.splice(2,0,newBank.questions.shift());
    await ok(api,'saveKcrClassConfiguration',{...scope,expectedRevision:1,bank:newBank,open:true,reviewConfirmed:true});
    assert.deepEqual(secretSnapshot(api,attempt).questions,originalQuestions,'reordering or changing answers preserves a running attempt');
    const submitted=(await ok(api,'submitKcrClassExam',{...scope,attemptId:attempt.id,expectedRevision:attempt.revision},self.actor,self.cookie)).body;
    assert.equal(submitted.attempt.status,'SUBMITTED');assert.doesNotMatch(JSON.stringify(submitted),/"(?:correct|explanation|score|result)":/);
    const report=(await ok(api,'getKcrClassManagement',scope)).body;assert.equal(report.roster[0].attempt.result.score,72);assert.equal(report.roster[0].attempt.result.passed,true,'18/25 clears a 70-point cutoff');
    const newer=(await ok(api,'saveKcrClassCandidate',{...scope,expectedRevision:0,name:'QA 다음 응시자',phone:'01032000004'})).body.candidate,newLogin=await login(api,newer);
    const nextAttempt=(await ok(api,'startKcrClassExam',scope,newLogin.actor,newLogin.cookie)).body.attempt;
    assert.deepEqual(nextAttempt.questions.slice(0,3).map(item=>item.id),['q1','q2','q0'],'new attempts receive the reordered questions');
    const late=(await ok(api,'saveKcrClassAnswer',{...scope,attemptId:attempt.id,expectedRevision:submitted.attempt.revision,questionId:'q24',answer:0},self.actor,self.cookie)).body;assert.equal(late.attempt.answers.q24,undefined);
    for(const action of ['getKcrClassManagement','saveKcrClassConfiguration','saveKcrClassAssessment','previewKcrClassMessages'])assert.equal((await call(api,action,scope,self.actor,self.cookie)).body.success,false);
    assert.equal((await call(api,'getKcrClassState',{cohort:'2027-Q2'},self.actor,self.cookie)).body.candidate,null);
    assert.equal((await api.handle({action:'getAdminConsoleData',args:[{judgeToken:self.cookie.split('=')[1]}]},{headers:{Cookie:self.cookie}})).status,200);
    const denied=await(await api.handle({action:'getAdminConsoleData',args:[{judgeToken:self.cookie.split('=')[1]}]},{headers:{Cookie:self.cookie}})).json();assert.equal(denied.success,false,'class session never becomes an operating account');
    assert.equal(JSON.stringify(['scores','participants','operators','competitions'].map(t=>api.db.prepare('SELECT * FROM '+t+' ORDER BY id').all())),before);
  }finally{api.close();}
});

test('twenty questions use five points each, keep archived questions and grade prior attempts with their original scale',async()=>{
  const api=await createSmsFixture();try{
    const scope={cohort:'2027-Q1'},otherScope={cohort:'2027-Q2'},prior=await configure(api),priorLogin=await login(api,prior);
    let original=(await ok(api,'startKcrClassExam',scope,priorLogin.actor,priorLogin.cookie)).body.attempt;
    const originalSnapshot=secretSnapshot(api,original),base=bank(),excludedQuestionIds=['q1','q4','q10','q13','q19'];
    await ok(api,'saveKcrClassConfiguration',{...otherScope,expectedRevision:0,bank:base,open:false});
    const otherBefore=(await ok(api,'getKcrClassManagement',otherScope)).body.config;
    for(const invalid of [['q1'],['q1','q4','q10','q13','missing'],['q1','q4','q10','q13','q13']]){
      const reply=await call(api,'saveKcrClassConfiguration',{...scope,expectedRevision:1,bank:{...base,excludedQuestionIds:invalid},open:false});
      assert.equal(reply.body.success,false);
    }
    await ok(api,'saveKcrClassConfiguration',{...scope,expectedRevision:1,bank:{...base,excludedQuestionIds},open:false});
    const saved=(await ok(api,'getKcrClassManagement',scope)).body.config;
    assert.equal(saved.open,false);assert.deepEqual(saved.questions,base.questions);assert.deepEqual(saved.excludedQuestionIds,excludedQuestionIds);
    assert.deepEqual((await ok(api,'getKcrClassManagement',otherScope)).body.config,otherBefore);
    const publicState=(await ok(api,'getKcrClassState',scope,{})).body;
    assert.equal(publicState.questionCount,20);assert.equal(publicState.open,false);assert.equal(publicState.durationSeconds,1800);
    assert.doesNotMatch(JSON.stringify(publicState),/"(?:correct|explanation|excludedQuestionIds|score)":/);
    assert.deepEqual(secretSnapshot(api,original),originalSnapshot);
    original=await answer(api,priorLogin,original,18);
    await ok(api,'submitKcrClassExam',{...scope,attemptId:original.id,expectedRevision:original.revision},priorLogin.actor,priorLogin.cookie);
    assert.equal((await call(api,'saveKcrClassConfiguration',{...scope,expectedRevision:2,open:true})).body.success,false);
    await ok(api,'saveKcrClassConfiguration',{...scope,expectedRevision:2,bank:base,open:true,reviewConfirmed:true});
    assert.deepEqual((await ok(api,'getKcrClassManagement',scope)).body.config.excludedQuestionIds,excludedQuestionIds,'an older client editing the same question bank keeps the saved selection');
    const newer=[];
    for(const amount of [13,14]){
      const candidate=(await ok(api,'saveKcrClassCandidate',{...scope,expectedRevision:0,name:'QA '+amount,phone:'010320000'+amount})).body.candidate,self=await login(api,candidate);
      let attempt=(await ok(api,'startKcrClassExam',scope,self.actor,self.cookie)).body.attempt;
      assert.deepEqual(attempt.questions.map(q=>q.id),base.questions.filter(q=>!excludedQuestionIds.includes(q.id)).map(q=>q.id));
      assert.equal(Date.parse(attempt.deadlineAt)-Date.parse(attempt.startedAt),1800000);
      assert.doesNotMatch(JSON.stringify(attempt),/"(?:correct|explanation|score)":/);
      attempt=await answer(api,self,attempt,amount);
      await ok(api,'submitKcrClassExam',{...scope,attemptId:attempt.id,expectedRevision:attempt.revision},self.actor,self.cookie);
      newer.push(candidate.id);
    }
    await ok(api,'saveKcrClassConfiguration',{...scope,expectedRevision:3,bank:{...base,excludedQuestionIds:[]},open:false});
    const report=(await ok(api,'getKcrClassManagement',scope)).body;
    assert.deepEqual(report.config.excludedQuestionIds,[]);
    const scores=[prior.id,...newer].map(id=>{const {score,correct,total,passed}=report.roster.find(c=>c.id===id).attempt.result;return [score,correct,total,passed];});
    assert.deepEqual(scores,[[72,18,25,true],[65,13,20,false],[70,14,20,true]]);
  }finally{api.close();}
});

test('expiry, stale edits, parallel OTP guesses and cross-candidate access cannot reset a clock, add late answers or reveal grades',async()=>{
  const api=await createSmsFixture();try{
    const candidate=await configure(api),pending=(await ok(api,'requestKcrClassOtp',{cohort:'2027-Q1',name:candidate.name,phone:candidate.phone},{})).body;
    const guesses=await Promise.all(Array.from({length:12},()=>call(api,'verifyKcrClassOtp',{cohort:'2027-Q1',challengeToken:pending.challengeToken,code:'invalid'},{})));
    assert.ok(guesses.every(r=>!r.body.success));const record=JSON.parse(api.db.prepare('SELECT payload_json FROM sessions WHERE token=?').get(pending.challengeToken).payload_json);assert.equal(record.tries,5);
    assert.equal((await call(api,'verifyKcrClassOtp',{cohort:'2027-Q1',challengeToken:pending.challengeToken,code:api.lastCode()},{})).body.success,false);
    const self=await login(api,candidate),scope={cohort:'2027-Q1'};let attempt=(await ok(api,'startKcrClassExam',scope,self.actor,self.cookie)).body.attempt;
    const saved=(await ok(api,'saveKcrClassAnswer',{...scope,attemptId:attempt.id,expectedRevision:attempt.revision,questionId:'q0',answer:secretSnapshot(api,attempt).questions[0].correct},self.actor,self.cookie)).body.attempt;
    assert.equal((await call(api,'saveKcrClassAnswer',{...scope,attemptId:attempt.id,expectedRevision:attempt.revision,questionId:'q1',answer:1},self.actor,self.cookie)).body.conflict,true);
    const token='KCR_CLASS_EXAM_V1:2027-Q1:'+candidate.id,row=api.db.prepare('SELECT payload_json FROM sessions WHERE token=?').get(token),expired=JSON.parse(row.payload_json);expired.deadlineAt=new Date(Date.now()-1000).toISOString();api.db.prepare('UPDATE sessions SET payload_json=? WHERE token=?').run(JSON.stringify(expired),token);
    const late=(await ok(api,'saveKcrClassAnswer',{...scope,attemptId:attempt.id,expectedRevision:saved.revision,questionId:'q1',answer:1},self.actor,self.cookie)).body.attempt;assert.equal(late.status,'SUBMITTED');assert.equal(late.answers.q1,undefined);
    assert.equal((await ok(api,'getKcrClassManagement',scope)).body.roster[0].attempt.result.score,4);
    const second=(await ok(api,'saveKcrClassCandidate',{...scope,expectedRevision:0,name:'QA 다른 응시자',phone:'01032000002',affiliation:'QA'})).body.candidate,other=await login(api,second);
    assert.equal((await call(api,'submitKcrClassExam',{...scope,attemptId:attempt.id,expectedRevision:saved.revision},other.actor,other.cookie)).body.success,false);
    await api.rpc('upsertOperatorAccount',{accountType:'JUDGE',name:'QA 헤드',phone:'01032000003',access:'KCR',role:'헤드 심사위원'},api.actor);const head=await api.rpc('judgeLogin','QA 헤드','01032000003');assert.equal((await call(api,'getKcrClassManagement',scope,head)).body.success,false);
  }finally{api.close();}
});

test('human calibration decisions, editable notices, confirmation and at-most-once sends stay private and never actually transmit QA messages',async()=>{
  const api=await createSmsFixture();try{
    const candidate=await configure(api),self=await login(api,candidate),scope={cohort:'2027-Q1'};let attempt=(await ok(api,'startKcrClassExam',scope,self.actor,self.cookie)).body.attempt;attempt=await answer(api,self,attempt,25);await ok(api,'submitKcrClassExam',{...scope,attemptId:attempt.id,expectedRevision:attempt.revision},self.actor,self.cookie);
    assert.equal((await call(api,'previewKcrClassMessages',{...scope,candidateIds:[candidate.id]})).body.success,false,'notices require an explicit human final decision');
    await ok(api,'saveKcrClassAssessment',{...scope,candidateId:candidate.id,expectedRevision:0,calibration:'PASS',standardDeviation:'0.4',calibrationNote:'합성 테스트 평가 확인',decision:'PASS',reason:''});
    assert.equal((await call(api,'previewKcrClassMessages',{...scope,candidateIds:[candidate.id]})).body.success,false,'never copy obsolete example dates into a real notice');
    await ok(api,'saveKcrClassConfiguration',{...scope,expectedRevision:1,open:true,otSchedule:'QA 일정 확정',prelimSchedule:'QA 예선 일정 확정',additionalNotice:'QA 추가 안내'});
    const preview=(await ok(api,'previewKcrClassMessages',{...scope,candidateIds:[candidate.id]})).body;assert.match(preview.recipients[0].text,/합격/);assert.doesNotMatch(preview.recipients[0].text,/100점|72점|이론점수/);
    const before=api.messages.length;
    assert.equal((await call(api,'sendKcrClassMessage',{...scope,previewId:preview.previewId,candidateId:candidate.id})).body.success,false);assert.equal(api.messages.length,before);
    const request={...scope,previewId:preview.previewId,candidateId:candidate.id,confirmed:true},sent=await Promise.all([1,2].map(()=>call(api,'sendKcrClassMessage',request)));assert.equal(api.messages.length,before+1);assert.ok(sent.some(r=>r.body.state==='ACCEPTED'));
    assert.equal((await call(api,'previewKcrClassMessages',{...scope,candidateIds:[candidate.id]})).body.success,false,'a matching preview cannot resend a completed or uncertain notice');
    const config=(await ok(api,'getKcrClassManagement',scope)).body.config;
    await ok(api,'saveKcrClassConfiguration',{...scope,expectedRevision:config.revision,open:true,passTemplate:config.passTemplate+'\nQA 다른 안내'});
    const rejectedPreview=(await ok(api,'previewKcrClassMessages',{...scope,candidateIds:[candidate.id]})).body;api.setMode('rejected');
    assert.equal((await call(api,'sendKcrClassMessage',{...scope,previewId:rejectedPreview.previewId,candidateId:candidate.id,confirmed:true})).body.state,'REJECTED');
    assert.equal((await call(api,'previewKcrClassMessages',{...scope,candidateIds:[candidate.id]})).body.success,false);
    const retry=(await ok(api,'previewKcrClassMessages',{...scope,candidateIds:[candidate.id],retryRejected:true})).body;api.setMode('accepted');
    assert.equal((await ok(api,'sendKcrClassMessage',{...scope,previewId:retry.previewId,candidateId:candidate.id,confirmed:true})).body.state,'ACCEPTED');
    const history=(await ok(api,'getKcrClassManagement',scope)).body.messageHistory;assert.ok(history.some(item=>item.previousAttempts.some(attempt=>attempt.state==='REJECTED')));
    assert.equal((await call(api,'previewKcrClassMessages',{...scope,candidateIds:[candidate.id],retryRejected:true})).body.success,false);
    assert.equal((await ok(api,'getKcrClassState',scope,self.actor,self.cookie)).body.attempt.status,'SUBMITTED');
    assert.doesNotMatch(JSON.stringify((await ok(api,'getKcrClassState',scope,self.actor,self.cookie)).body),/"(?:result|score|decision|calibration)":/);
  }finally{api.close();}
});
