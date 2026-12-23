// KCR judge classes are a separate, quarter-scoped dataset. They never write
// competition scores, station assignments, participants or operator privileges.
export const KCR_CLASS_ACTIONS=[
  'getKcrClassState','getKcrClassManagement','getKcrClassPractice','saveKcrClassConfiguration','saveKcrClassCandidate',
  'requestKcrClassOtp','verifyKcrClassOtp','logoutKcrClass','startKcrClassExam',
  'saveKcrClassAnswer','submitKcrClassExam','saveKcrClassAssessment',
  'previewKcrClassMessages','sendKcrClassMessage'
];
const PREFIX='kcr.class.v1:',ATTEMPT='KCR_CLASS_EXAM_V1',ASSESSMENT='KCR_CLASS_ASSESSMENT_V1';
const CANDIDATE='KCR_CLASS_CANDIDATE_V1',AUTH='KCR_CLASS_AUTH_V1',OTP='KCR_CLASS_OTP_V1',NOTICE='KCR_CLASS_NOTICE_V1',PREVIEW='KCR_CLASS_SMS_PREVIEW_V1';
const FAR_FUTURE='2099-12-31T23:59:59.000Z';
const passText='「{{연도}} 코리아커피로스팅 {{분기}} 심사위원 클래스 합격 안내」\n\n{{이름}}님, 심사위원 클래스에 최종 합격하였음을 안내드립니다.\n아래 일정을 확인하시어 차질 없이 참석해 주시기 바랍니다.\n\n※ 필수 참석 ※\n- 심사위원 OT -\n{{OT일정}}\n\n- 예선 심사 -\n{{예선일정}}\n\n전 일정은 공식 심사위원 활동의 필수 과정이므로 반드시 참석해 주시기 바랍니다.\n{{추가안내}}';
const failText='「{{연도}} 코리아커피로스팅 {{분기}} 심사위원 클래스 결과 안내」\n\n{{이름}}님, 귀한 시간을 내어 심사위원 클래스에 참여해 주셔서 진심으로 감사드립니다.\n신중한 검토 결과, 아쉽게도 이번 최종 선발에는 함께하지 못하게 되었습니다.\n보여주신 관심과 노력에 감사드리며, 앞으로 더 좋은 기회로 다시 만나 뵙기를 바랍니다.\n\n코리아커피리그 운영팀 드림\n{{추가안내}}';
const str=value=>String(value??'').trim(),phone=value=>str(value).replace(/\D/g,''),json=value=>{try{return JSON.parse(value);}catch{return null;}};
const key=(kind,cohort,id='')=>kind+':'+cohort+(id?':'+id:'');
const deny=message=>({success:false,message});
const validId=value=>/^[a-f0-9]{32}$/.test(str(value));
const revisionError=()=>({success:false,conflict:true,message:'다른 화면에서 내용이 변경되었습니다. 새로 확인한 뒤 다시 저장해주세요.'});
const validQuestionCount=count=>count===20||count===25;
function examQuestions(bank){
  const excluded=new Set(bank.excludedQuestionIds||[]);
  return bank.questions.filter(question=>!excluded.has(question.id));
}

function defaultConfig(cohort){return {schemaVersion:1,cohort,revision:0,title:cohort.slice(0,4)+' KCR '+cohort.at(-1)+'분기 심사위원 클래스',open:false,bankVersion:'',source:'',questions:[],excludedQuestionIds:[],otSchedule:'',prelimSchedule:'',additionalNotice:'',passTemplate:passText,failTemplate:failText};}
function validateBank(bank,previousExclusions=[]){
  if(!bank||bank.format!=='KCR_CLASS_QUESTION_BANK'||bank.version!==1||!Array.isArray(bank.questions)||!validQuestionCount(bank.questions.length))throw new Error('문항 파일은 객관식 20문항 또는 25문항 형식이어야 합니다.');
  const ids=new Set();
  const questions=bank.questions.map(q=>{
    const id=str(q?.id),prompt=str(q?.prompt),choices=Array.isArray(q?.choices)?q.choices.map(str):null,correct=q?.correct;
    if(!/^[a-zA-Z0-9_-]{1,48}$/.test(id)||['__proto__','prototype','constructor'].includes(id)||ids.has(id)||!prompt||prompt.length>1500||!Array.isArray(choices)||choices.length!==4||choices.some(c=>!c||c.length>700)||new Set(choices).size!==4||!Number.isInteger(correct)||correct<0||correct>3)throw new Error('문항 ID·문제·서로 다른 선택지 4개·정답을 확인해주세요.');
    ids.add(id);return {id,prompt,choices,correct,category:str(q.category).slice(0,60),source:str(q.source).slice(0,200),explanation:str(q.explanation).slice(0,1500)};
  });
  // Older open tabs don't send exclusions. Keep them when editing the same bank.
  const excludedQuestionIds=Object.hasOwn(bank,'excludedQuestionIds')?bank.excludedQuestionIds:
    questions.length===25&&previousExclusions.every(id=>ids.has(id))?previousExclusions:[];
  if(!Array.isArray(excludedQuestionIds)||excludedQuestionIds.some(id=>!ids.has(id))||
    new Set(excludedQuestionIds).size!==excludedQuestionIds.length||!validQuestionCount(questions.length-excludedQuestionIds.length)){
    throw new Error('사용할 문제는 20문항 또는 25문항이어야 합니다. 제외할 문제를 확인해주세요.');
  }
  return {questions,source:str(bank.source).slice(0,500),excludedQuestionIds};
}
function effectiveStatus(attempt,now){return attempt.status==='SUBMITTED'||now>=Date.parse(attempt.deadlineAt)?'SUBMITTED':'RUNNING';}
function shuffledQuestions(questions){
  return questions.map(question=>{
    const order=[0,1,2,3],bytes=new Uint32Array(1);
    for(let i=order.length-1;i>0;i--){const n=i+1,ceiling=Math.floor(4294967296/n)*n;do{crypto.getRandomValues(bytes);}while(bytes[0]>=ceiling);const j=bytes[0]%n;[order[i],order[j]]=[order[j],order[i]];}
    return {...question,choices:order.map(index=>question.choices[index]),correct:order.indexOf(question.correct)};
  });
}
function grade(attempt,now){
  if(!attempt||effectiveStatus(attempt,now)!=='SUBMITTED')return null;
  const total=attempt.questions.length;
  const correct=attempt.questions.filter(q=>attempt.answers[q.id]===q.correct).length;
  // Grade against the immutable attempt, never the current configuration.
  const score=total?correct*(100/total):0;
  return {score,correct,total,passed:score>=70,finishedAt:attempt.finishedAt||attempt.deadlineAt,timedOut:attempt.timedOut===true||(!attempt.finishedAt&&now>=Date.parse(attempt.deadlineAt))};
}
function publicAttempt(attempt,now){
  if(!attempt)return null;
  return {id:attempt.id,cohort:attempt.cohort,revision:attempt.revision,status:effectiveStatus(attempt,now),startedAt:attempt.startedAt,deadlineAt:attempt.deadlineAt,serverNow:new Date(now).toISOString(),remainingSeconds:Math.max(0,Math.ceil((Date.parse(attempt.deadlineAt)-now)/1000)),answers:attempt.answers,questions:attempt.questions.map(({id,prompt,choices,category})=>({id,prompt,choices,category}))};
}
async function first(db,sql,...args){return db.prepare(sql).bind(...args).first();}
async function records(db,kind,cohort){return (await db.prepare('SELECT token,payload_json FROM sessions WHERE kind=? AND token LIKE ? ORDER BY token LIMIT 501').bind(kind,kind+':'+cohort+':%').all()).results||[];}
async function getRecord(db,kind,cohort,id){const row=await first(db,'SELECT payload_json FROM sessions WHERE token=? AND kind=?',key(kind,cohort,id),kind);return {raw:row?.payload_json??null,value:json(row?.payload_json)};}
async function writeRecord(db,kind,cohort,id,value,previous,now){
  const result=await db.prepare(`INSERT INTO sessions(token,kind,payload_json,expires_at,created_at) VALUES(?,?,?,?,?)
    ON CONFLICT(token) DO UPDATE SET payload_json=excluded.payload_json WHERE sessions.kind=excluded.kind AND sessions.payload_json IS ?`)
    .bind(key(kind,cohort,id),kind,JSON.stringify(value),FAR_FUTURE,new Date(now).toISOString(),previous).run();
  return Number(result.meta?.changes)===1;
}
async function configuration(db,cohort){const row=await first(db,'SELECT setting_value FROM system_settings WHERE setting_key=?',PREFIX+cohort);return {raw:row?.setting_value??null,value:json(row?.setting_value)||defaultConfig(cohort)};}
async function candidates(db,cohort){return (await records(db,CANDIDATE,cohort)).map(row=>json(row.payload_json)).filter(Boolean);}
function finalRecommendation(result,assessment){if(!result)return 'PENDING';if(!result.passed||assessment?.calibration==='FAIL')return 'FAIL';return assessment?.calibration==='PASS'?'PASS':'PENDING';}
function fillTemplate(template,candidate,config){
  const vars={'연도':config.cohort.slice(0,4),'분기':config.cohort.at(-1)+'분기','이름':candidate.name,'OT일정':config.otSchedule,'예선일정':config.prelimSchedule,'추가안내':config.additionalNotice};
  return template.replace(/\{\{([^}]+)\}\}/g,(match,name)=>Object.hasOwn(vars,name)?str(vars[name]):match).trim();
}

export async function runKcrClassAction(action,input,context){
  const {env,actor,manager,allowed,authArg,deps}=context,db=env.DB,now=deps.now(),cohort=str(input?.cohort);
  if(!/^(?:20\d{2}|2100)-Q[1-4]$/.test(cohort))return deny('연도와 1~4분기를 선택해주세요.');
  input=input&&typeof input==='object'?input:{};
  const configState=await configuration(db,cohort),config=configState.value;
  // Practice is a read-only paper, not a candidate session, even if the
  // browser also has an active class cookie. Never return an answer key.
  if(action==='getKcrClassPractice'){
    if(!manager)return deny('KCR 팀장 또는 관리자만 모의시험을 이용할 수 있습니다.');
    const questions=examQuestions(config);
    if(!validQuestionCount(questions.length))return deny('선택한 분기에 시험 문항을 먼저 저장해 주세요.');
    return {success:true,cohort,title:config.title,durationSeconds:1800,
      questions:shuffledQuestions(questions).map(({prompt,choices})=>({prompt,choices}))};
  }
  async function identify(){
    // Exam access is phone-verified and scoped to this class. A legacy judge's
    // name/phone-only sign-in does not prove possession of that phone.
    const token=authArg?.classToken==='cookie'?deps.classCookie:str(authArg?.classToken);
    if(!validId(token))return null;
    const session=await first(db,'SELECT payload_json FROM sessions WHERE token=? AND kind=? AND expires_at>?',token,AUTH,new Date(now).toISOString()),auth=json(session?.payload_json);
    if(auth?.cohort!==cohort)return null;
    const candidate=(await getRecord(db,CANDIDATE,cohort,auth.candidateId)).value;
    return candidate&&auth.identity===await deps.hash(candidate.name+'\0'+phone(candidate.phone))?candidate:null;
  }
  async function myAttempt(candidate){return getRecord(db,ATTEMPT,cohort,candidate.id);}
  const managerOnly=['getKcrClassManagement','saveKcrClassConfiguration','saveKcrClassCandidate','saveKcrClassAssessment','previewKcrClassMessages','sendKcrClassMessage'];
  if(managerOnly.includes(action)&&!manager)return deny('KCR 대회팀장 또는 전체 관리자 권한이 필요합니다.');

  if(action==='getKcrClassState'){
    const candidate=await identify(),attempt=candidate?(await myAttempt(candidate)).value:null,questionCount=examQuestions(config).length;
    return {success:true,cohort,title:config.title,canManage:manager,configured:config.revision>0,open:config.open,bankReady:validQuestionCount(questionCount),durationSeconds:1800,questionCount:attempt?.questions.length??questionCount,candidate:candidate?{id:candidate.id,name:candidate.name,affiliation:candidate.affiliation,enabled:candidate.enabled!==false}:null,attempt:publicAttempt(attempt,now)};
  }
  if(action==='getKcrClassManagement'){
    const roster=await candidates(db,cohort),attempts=new Map((await records(db,ATTEMPT,cohort)).map(r=>{const v=json(r.payload_json);return [v?.candidateId,v];})),assessments=new Map((await records(db,ASSESSMENT,cohort)).map(r=>{const v=json(r.payload_json);return [v?.candidateId,v];}));
    const notices=(await db.prepare('SELECT payload_json FROM sessions WHERE kind=? AND token LIKE ? ORDER BY created_at DESC LIMIT 100').bind(NOTICE,NOTICE+':'+cohort+':%').all()).results||[];
    return {success:true,config,smsReady:!!deps.smsReady,messageHistory:notices.map(row=>json(row.payload_json)).filter(Boolean),roster:roster.map(candidate=>{const a=attempts.get(candidate.id),assessment=assessments.get(candidate.id),result=grade(a,now);return {...candidate,attempt:a?{id:a.id,status:effectiveStatus(a,now),startedAt:a.startedAt,deadlineAt:a.deadlineAt,bankVersion:a.bankVersion,result}:null,assessment:assessment||null,recommendation:finalRecommendation(result,assessment)};}),note:'시험 점수는 KCR 팀장과 관리자에게만 표시됩니다. 켈리브레이션 판정과 최종 선발은 운영진이 확인합니다.'};
  }
  if(action==='saveKcrClassConfiguration'){
    if(input.expectedRevision!==config.revision)return revisionError();
    let bank={questions:config.questions,source:config.source,excludedQuestionIds:config.excludedQuestionIds||[]},bankVersion=config.bankVersion;
    if(input.bank){try{bank=validateBank(input.bank,bank.excludedQuestionIds);}catch(error){return deny(error.message);}bankVersion=deps.uuid();}
    if(input.open===true&&!validQuestionCount(examQuestions(bank).length))return deny('검토한 20문항 또는 25문항을 먼저 등록해주세요.');
    if(input.open===true&&(!config.open||input.bank)&&input.reviewConfirmed!==true)return deny('문항·정답·실격 기준을 검토한 뒤 시험을 열어주세요.');
    const updated={...config,...bank,bankVersion,revision:config.revision+1,open:input.open===true};
    for(const field of ['title','otSchedule','prelimSchedule','additionalNotice','passTemplate','failTemplate'])if(Object.hasOwn(input,field)){updated[field]=str(input[field]);if(updated[field].length>1800)return deny('제목·일정·문자 문구의 길이를 줄여주세요.');}
    if(!updated.title||!updated.passTemplate||!updated.failTemplate)return deny('클래스 제목과 합격·불합격 안내 문구를 입력해주세요.');
    const result=await db.prepare(`INSERT INTO system_settings(setting_key,setting_value,updated_at,updated_by) VALUES(?,?,?,?)
      ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,updated_at=excluded.updated_at,updated_by=excluded.updated_by WHERE system_settings.setting_value IS ?`).bind(PREFIX+cohort,JSON.stringify(updated),new Date(now).toISOString(),actor.name,configState.raw).run();
    if(Number(result.meta?.changes)!==1)return revisionError();
    await deps.audit('KCR_CLASS_CONFIG_SAVED',actor.name,cohort,'SUCCESS','분기 클래스 설정 저장');
    return {success:true,revision:updated.revision,message:'저장했습니다. 이미 시작한 시험의 문항·시간·정답 기준은 변경하지 않습니다.'};
  }
  if(action==='saveKcrClassCandidate'){
    const id=input.id?str(input.id):deps.uuid();if(!validId(id))return deny('응시자 식별값을 확인해주세요.');
    const previous=await getRecord(db,CANDIDATE,cohort,id),old=previous.value;
    if((old?.revision||0)!==input.expectedRevision)return revisionError();
    const roster=await candidates(db,cohort);if(!old&&roster.length>=500)return deny('분기별 응시자는 최대 500명입니다.');
    const name=str(input.name),p=phone(input.phone),affiliation=str(input.affiliation);
    if(!name||name.length>60||!/^01\d{8,9}$/.test(p)||affiliation.length>200)return deny('성함·휴대폰 번호·소속을 확인해주세요.');
    if(roster.some(c=>c.id!==id&&phone(c.phone)===p))return deny('이 분기에 이미 등록된 휴대폰 번호입니다. 기존 응시자를 수정해주세요.');
    if(old&&(await myAttempt(old)).value&&(old.name!==name||phone(old.phone)!==p))return deny('응시가 시작된 계정의 이름·연락처는 바로 바꾸지 않습니다. 기록 확인 후 운영 책임자에게 문의해주세요.');
    const value={id,cohort,name,phone:p,affiliation,enabled:input.enabled!==false,revision:(old?.revision||0)+1,updatedAt:new Date(now).toISOString()};
    if(!await writeRecord(db,CANDIDATE,cohort,id,value,previous.raw,now))return revisionError();return {success:true,candidate:value};
  }
  if(action==='requestKcrClassOtp'){
    const name=str(input.name),p=phone(input.phone);
    if(!name||!/^01\d{8,9}$/.test(p))return deny('등록한 성함과 휴대폰 번호를 입력해주세요.');
    if(!await deps.limit('kcr-class-otp:'+await deps.hash(cohort+'\0'+p),3,600)||!await deps.limit('kcr-class-otp-ip:'+deps.ip,600,600))return deny('인증번호 요청이 많습니다. 잠시 후 다시 시도해주세요.');
    const roster=await candidates(db,cohort),candidate=roster.find(c=>c.enabled!==false&&c.name.replace(/\s/g,'')===name.replace(/\s/g,'')&&phone(c.phone)===p),token=deps.uuid();
    if(!candidate)return {success:true,challengeToken:token,message:'등록된 정보가 일치하는 경우 인증번호를 전송합니다. 문자 수신 후 입력해주세요.'};
    const bytes=new Uint32Array(1);do{crypto.getRandomValues(bytes);}while(bytes[0]>=4294000000);
    const code=String(bytes[0]%1000000).padStart(6,'0'),salt=deps.uuid();
    const sent=await deps.sms(p,'[KCL] KCR 시험 인증번호 ['+code+']\n요청 안 했다면 무시하세요.',{competition_code:'KCR',recipient_name:candidate.name,purpose:'class-login-otp'});
    if(!sent.success||sent.devMode)return deny('인증 문자를 발송하지 못했습니다. 운영팀에 문자 연결 설정을 확인해주세요.');
    const value={cohort,candidateId:candidate.id,identity:await deps.hash(candidate.name+'\0'+p),salt,hash:await deps.hash(salt+'\0'+code),tries:0};
    await db.prepare('INSERT INTO sessions(token,kind,payload_json,expires_at,created_at) VALUES(?,?,?,?,?)').bind(token,OTP,JSON.stringify(value),new Date(now+300000).toISOString(),new Date(now).toISOString()).run();
    return {success:true,challengeToken:token,message:'인증번호를 전송했습니다. 5분 이내에 입력해주세요.'};
  }
  if(action==='verifyKcrClassOtp'){
    if(!await deps.limit('kcr-class-verify-ip:'+deps.ip,1500,300))return deny('인증 시도가 많습니다. 잠시 후 다시 시도해주세요.');
    const token=str(input.challengeToken),row=await first(db,"UPDATE sessions SET payload_json=json_set(payload_json,'$.tries',json_extract(payload_json,'$.tries')+1) WHERE token=? AND kind=? AND expires_at>? AND json_extract(payload_json,'$.cohort')=? AND json_extract(payload_json,'$.tries')<5 RETURNING payload_json",token,OTP,new Date(now).toISOString(),cohort),pending=json(row?.payload_json);
    if(!pending||pending.cohort!==cohort)return deny('인증 요청이 만료되었거나 인증번호가 올바르지 않습니다.');
    const candidate=(await getRecord(db,CANDIDATE,cohort,pending.candidateId)).value;
    if(!candidate||candidate.enabled===false||pending.identity!==await deps.hash(candidate.name+'\0'+phone(candidate.phone)))return deny('응시 등록 정보를 다시 확인해주세요.');
    if(!/^\d{6}$/.test(str(input.code))||!deps.equal(await deps.hash(pending.salt+'\0'+str(input.code)),pending.hash)){
      return deny('인증번호를 확인해주세요.');
    }
    const authToken=deps.uuid(),guard=deps.uuid(),created=new Date(now).toISOString(),expires=new Date(now+21600000).toISOString();
    try{await db.batch([
      db.prepare("INSERT INTO sessions(token,kind,payload_json,expires_at,created_at) SELECT ?,CASE WHEN EXISTS(SELECT 1 FROM sessions WHERE token=? AND kind=? AND payload_json=? AND expires_at>?) THEN 'KCR_CLASS_GUARD' ELSE NULL END,'{}',?,?").bind(guard,token,OTP,row.payload_json,created,expires,created),
      db.prepare('INSERT INTO sessions(token,kind,payload_json,expires_at,created_at) VALUES(?,?,?,?,?)').bind(authToken,AUTH,JSON.stringify({cohort,candidateId:candidate.id,identity:pending.identity}),expires,created),
      db.prepare('DELETE FROM sessions WHERE token=? AND kind=?').bind(token,OTP),db.prepare('DELETE FROM sessions WHERE token=?').bind(guard)
    ]);}catch(error){if(/NOT NULL constraint failed/.test(String(error)))return deny('인증번호가 이미 사용되었거나 요청이 변경되었습니다.');throw error;}
    deps.setClassSession(authToken);return {success:true,classToken:'cookie',cohort,name:candidate.name};
  }
  if(action==='logoutKcrClass'){
    if(validId(deps.classCookie))await db.prepare('DELETE FROM sessions WHERE token=? AND kind=?').bind(deps.classCookie,AUTH).run();deps.clearClassSession();return {success:true};
  }
  const candidate=await identify();
  if(['startKcrClassExam','saveKcrClassAnswer','submitKcrClassExam'].includes(action)){
    if(!candidate)return deny('이 분기에 등록한 응시자 본인으로 로그인해주세요.');
    let previous=await myAttempt(candidate),attempt=previous.value;
    if(action==='startKcrClassExam'){
      if(attempt)return {success:true,attempt:publicAttempt(attempt,now)};
      const questions=examQuestions(config);
      if(!config.open||!validQuestionCount(questions.length)||candidate.enabled===false)return deny('아직 시험이 열리지 않았거나 응시 권한이 없습니다.');
      attempt={id:deps.uuid(),cohort,candidateId:candidate.id,revision:1,bankVersion:config.bankVersion,questions:shuffledQuestions(questions),answers:{},startedAt:new Date(now).toISOString(),deadlineAt:new Date(now+1800000).toISOString(),status:'RUNNING'};
      if(!await writeRecord(db,ATTEMPT,cohort,candidate.id,attempt,null,now)){previous=await myAttempt(candidate);if(!previous.value)return revisionError();attempt=previous.value;}
      return {success:true,attempt:publicAttempt(attempt,now)};
    }
    if(!attempt||input.attemptId!==attempt.id)return deny('먼저 시험 시작 버튼을 눌러주세요.');
    if(effectiveStatus(attempt,now)==='SUBMITTED')return {success:true,attempt:publicAttempt(attempt,now),message:'제출이 완료되었거나 시험 시간이 종료되었습니다.'};
    if(input.expectedRevision!==attempt.revision)return {...revisionError(),attempt:publicAttempt(attempt,now)};
    const next={...attempt,answers:{...attempt.answers},revision:attempt.revision+1};
    if(action==='saveKcrClassAnswer'){
      if(!attempt.questions.some(q=>q.id===input.questionId)||(input.answer!==null&&(!Number.isInteger(input.answer)||input.answer<0||input.answer>3)))return deny('문항과 선택지를 확인해주세요.');
      if(input.answer===null)delete next.answers[input.questionId];else next.answers[input.questionId]=input.answer;
    }else{next.status='SUBMITTED';next.finishedAt=new Date(now).toISOString();}
    if(!await writeRecord(db,ATTEMPT,cohort,candidate.id,next,previous.raw,now))return {...revisionError(),attempt:publicAttempt((await myAttempt(candidate)).value,now)};
    return {success:true,attempt:publicAttempt(next,now),message:action==='submitKcrClassExam'?'제출했습니다. 결과는 운영진만 확인할 수 있습니다.':'저장했습니다.'};
  }
  if(action==='saveKcrClassAssessment'){
    const c=(await getRecord(db,CANDIDATE,cohort,str(input.candidateId))).value;if(!c)return deny('응시자를 확인해주세요.');
    const previous=await getRecord(db,ASSESSMENT,cohort,c.id),old=previous.value;
    if(input.expectedRevision!==(old?.revision||0))return revisionError();
    if(!['PENDING','PASS','FAIL'].includes(input.calibration)||!['PENDING','PASS','FAIL'].includes(input.decision))return deny('켈리브레이션과 최종 판정을 선택해주세요.');
    const result=grade((await myAttempt(c)).value,now),recommended=finalRecommendation(result,{calibration:input.calibration}),reason=str(input.reason);
    if(input.decision!=='PENDING'&&(!result||input.calibration==='PENDING'))return deny('제출된 이론시험과 켈리브레이션 결과를 먼저 확인해주세요.');
    if(input.decision!=='PENDING'&&input.decision!==recommended&&reason.length<10)return deny('기준과 다른 최종 판정은 운영 책임자의 검토 사유를 10자 이상 남겨주세요.');
    const sd=input.standardDeviation===''||input.standardDeviation==null?null:Number(input.standardDeviation);
    if(sd!==null&&(!Number.isFinite(sd)||sd<0||sd>100))return deny('표준편차는 0~100 범위로 입력해주세요.');
    const value={candidateId:c.id,cohort,revision:(old?.revision||0)+1,calibration:input.calibration,standardDeviation:sd,calibrationNote:str(input.calibrationNote).slice(0,2000),decision:input.decision,reason:reason.slice(0,2000),confirmedBy:actor.name,confirmedAt:new Date(now).toISOString()};
    if(!await writeRecord(db,ASSESSMENT,cohort,c.id,value,previous.raw,now))return revisionError();return {success:true,assessment:value};
  }
  if(action==='previewKcrClassMessages'){
    if(!deps.smsReady)return deny('SOLAPI 문자 발송 연결을 먼저 확인해주세요.');
    if(!Array.isArray(input.candidateIds)||!input.candidateIds.length||input.candidateIds.length>100||new Set(input.candidateIds).size!==input.candidateIds.length)return deny('문자를 보낼 응시자를 1~100명 선택해주세요.');
    const roster=await candidates(db,cohort),recipients=[];
    for(const id of input.candidateIds){
      const c=roster.find(r=>r.id===id),assessment=c?(await getRecord(db,ASSESSMENT,cohort,id)).value:null;
      if(!c||!assessment||!['PASS','FAIL'].includes(assessment.decision))return deny('최종 합격·불합격을 확정한 응시자만 선택해주세요.');
      if(assessment.decision==='PASS'&&(!config.otSchedule||!config.prelimSchedule))return deny('합격 안내에 들어갈 심사위원 OT와 예선 심사 일정을 먼저 입력해주세요.');
      const text=fillTemplate(assessment.decision==='PASS'?config.passTemplate:config.failTemplate,c,config);
      if(!text||/\{\{[^}]*\}\}|____|__월|__일/.test(text)||new TextEncoder().encode(text).length>2000)return deny('미완성 날짜·알 수 없는 치환 문구가 있거나 문자가 너무 깁니다. 문구를 수정해주세요.');
      const fingerprint=await deps.hash(JSON.stringify([cohort,c.id,phone(c.phone),assessment.decision,text])),notice=await getRecord(db,NOTICE,cohort,fingerprint);
      if(notice.value&&(!['REJECTED','NOT_SENT'].includes(notice.value.state)||input.retryRejected!==true))return deny('선택한 대상에 동일 안내의 발송 이력이 있습니다. 명확한 거부·미발송 건만 재시도 확인 후 처리할 수 있으며, 접수 불확실 건은 SOLAPI에서 먼저 확인해주세요.');
      recipients.push({candidateId:id,name:c.name,phone:phone(c.phone),decision:assessment.decision,assessmentRevision:assessment.revision,text,fingerprint,previousNotice:notice.raw});
    }
    const token=deps.uuid(),value={cohort,manager:await deps.hash(actor.name+'\0'+phone(actor.phone)),configRevision:config.revision,recipients};
    await db.prepare('INSERT INTO sessions(token,kind,payload_json,expires_at,created_at) VALUES(?,?,?,?,?)').bind(token,PREVIEW,JSON.stringify(value),new Date(now+300000).toISOString(),new Date(now).toISOString()).run();
    return {success:true,previewId:token,expiresIn:300,recipients:recipients.map(({previousNotice,...recipient})=>recipient)};
  }
  if(action==='sendKcrClassMessage'){
    if(input.confirmed!==true)return deny('대상·문구와 문자 발송 비용 발생을 확인해주세요.');
    const row=await first(db,'SELECT payload_json FROM sessions WHERE token=? AND kind=? AND expires_at>?',str(input.previewId),PREVIEW,new Date(now).toISOString()),preview=json(row?.payload_json);
    if(!preview||preview.cohort!==cohort||preview.manager!==await deps.hash(actor.name+'\0'+phone(actor.phone))||preview.configRevision!==config.revision)return deny('미리보기가 만료되었거나 설정이 변경되었습니다. 다시 확인해주세요.');
    const recipient=preview.recipients.find(r=>r.candidateId===input.candidateId);if(!recipient)return deny('확인한 발송 대상이 아닙니다.');
    const c=(await getRecord(db,CANDIDATE,cohort,recipient.candidateId)).value,a=(await getRecord(db,ASSESSMENT,cohort,recipient.candidateId)).value;
    if(!c||phone(c.phone)!==recipient.phone||a?.revision!==recipient.assessmentRevision)return deny('응시자나 최종 판정이 변경되었습니다. 미리보기를 다시 확인해주세요.');
    const previousNotice=json(recipient.previousNotice),previousAttempts=previousNotice?[...(previousNotice.previousAttempts||[]),{state:previousNotice.state,createdAt:previousNotice.createdAt,finishedAt:previousNotice.finishedAt}].slice(-20):[];
    const sending={cohort,candidateId:c.id,state:'SENDING',fingerprint:recipient.fingerprint,decision:recipient.decision,text:recipient.text,phone:recipient.phone,createdAt:new Date(now).toISOString(),requestedBy:actor.name,previousAttempts};
    if(!await writeRecord(db,NOTICE,cohort,recipient.fingerprint,sending,recipient.previousNotice||null,now)){const existing=(await getRecord(db,NOTICE,cohort,recipient.fingerprint)).value;return {success:existing?.state==='ACCEPTED',duplicate:true,state:existing?.state||'UNKNOWN',message:'이미 처리한 안내입니다. 문자 발송 이력을 확인해주세요.'};}
    let state='UNKNOWN',message='전송 결과를 확정하지 못했습니다. 중복 발송을 막기 위해 자동 재시도하지 않습니다.';
    try{
      const sent=await deps.sms(recipient.phone,recipient.text,{competition_code:'KCR',recipient_name:recipient.name,purpose:'class-result-'+cohort});
      if(sent.devMode||sent.state==='NOT_SENT'){state='NOT_SENT';message=sent.message||'실발송 설정이 없어 발송하지 않았습니다.';}
      else if(sent.success){state='ACCEPTED';message='문자 서비스가 발송 요청을 접수했습니다. 실제 수신 여부는 발송 내역에서 확인해주세요.';}
      else if(sent.state==='REJECTED'){state='REJECTED';message=sent.message||'문자 서비스가 발송을 거부했습니다. 발송 내역과 설정을 확인해주세요.';}
    }catch{}
    const updated={...sending,state,finishedAt:new Date(deps.now()).toISOString()};
    await writeRecord(db,NOTICE,cohort,recipient.fingerprint,updated,JSON.stringify(sending),deps.now());
    await deps.audit('KCR_CLASS_NOTICE',actor.name,cohort,state,'심사위원 클래스 결과 안내');
    return {success:state==='ACCEPTED',state,message};
  }
  return deny('지원하지 않는 클래스 요청입니다.');
}
