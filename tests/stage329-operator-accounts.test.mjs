import assert from 'node:assert/strict';
import test from 'node:test';
import {createRpcFixture} from './helpers/rpc-fixture.mjs';
import {OPERATOR_ACCOUNT_ONLY} from '../lib/operator-accounts.mjs';
import {readFileSync} from 'node:fs';

test('a transient startup read cannot initiate schema writes or block the login page',async()=>{
  const source=readFileSync(new URL('../functions/api/rpc.js',import.meta.url),'utf8').replace('let stage=','if(request.headers.has("X-Cold")){schemaChecked=false;defaultsChecked=false;}let stage=');
  const api=await createRpcFixture({source});
  try{
    const prepare=api.env.DB.prepare;
    let reads=0,writes=0;
    api.env.DB.prepare=sql=>{
      if(/FROM sqlite_master|COUNT\(\*\) AS n FROM competitions/i.test(sql)&&++reads%2===1)throw Error('temporary read');
      if(/^\s*(CREATE|ALTER|INSERT|UPDATE|DELETE)/i.test(sql))writes++;
      return prepare(sql);
    };
    const response=await api.handle({action:'getOperatorAccountMode',args:[]},{headers:{'X-Cold':'1'}});
    assert.equal((await response.json()).success,true);
    assert.equal(reads,4);
    assert.equal(writes,0);
  }finally{api.close();}
});

test('direct and preassigned approvals can be mixed; a roster conflict aborts the complete batch',async()=>{
  let race=false,api;
  const phones=['01032901801','01032901802','01032901803'];
  api=await createRpcFixture({beforeBatch(statements){
    if(!race||!statements[0]?.sql.includes('next_version FROM json_each'))return;
    race=false;
    api.db.prepare("INSERT INTO operators(account_type,name,phone,access,role) VALUES('JUDGE','다른 등록자',?,'MOB','센서리 심사위원')").run(phones[1]);
  }});
  try{
    const call=async(action,...args)=>(await api.handle({action,args})).json();
    const saved=JSON.stringify(api.db.prepare('SELECT * FROM scores ORDER BY id').all());
    await api.rpc('upsertOperatorAccount',{accountType:'JUDGE',name:'테스트 0',phone:phones[0],access:'MOB',role:'센서리 심사위원'},api.actor);
    for(const [index,phone] of phones.entries())await api.rpc('submitOperatorSignup',{name:'테스트 '+index,phone,email:`bulk-${index}@example.test`,password:'qa-bulk-pass'});
    const rows=(await api.rpc('getOperatorAccountRequests',{state:'pending'},api.actor)).rows;
    const requestIds=phones.map(phone=>rows.find(row=>row.phone===phone).id);
    const team={id:requestIds[1],competition:'MOB',role:'team'},judge={id:requestIds[2],competition:'KCR',role:'sensory'};
    const approve=(ids,assignments)=>call('approveOperatorAccountRequests',{ids,assignments,verifiedIdentity:true},api.actor);
    race=true;
    assert.equal((await approve(requestIds,[team,judge])).success,false);
    assert.equal(race,false,'the competing operator row was added between validation and the transaction');
    assert.equal(api.db.prepare("SELECT COUNT(*) n FROM operator_accounts WHERE state='active'").get().n,0);
    assert.equal((await approve(requestIds,[team,judge])).code,'NAME_MISMATCH');
    assert.equal((await approve([requestIds[0],requestIds[2]],[judge])).approved,2);
    assert.deepEqual(api.db.prepare('SELECT account_type,access FROM operators WHERE phone=?').get(phones[2]),Object.assign(Object.create(null),{account_type:'JUDGE',access:'KCR'}));
    assert.equal(api.db.prepare('SELECT COUNT(*) n FROM operators WHERE phone=?').get(phones[1]).n,1);
    assert.equal(JSON.stringify(api.db.prepare('SELECT * FROM scores ORDER BY id').all()),saved);
  }finally{api.close();}
});

test('SMS-free signup, verified approval, existing role linkage, email-only login and recovery',async()=>{
  const api=await createRpcFixture(),oldAdmin=api.actor,originalFetch=globalThis.fetch,mailbox=new Map();
  Object.assign(api.env,{SMS_PROVIDER:'solapi',SOLAPI_API_KEY:'synthetic-key',SOLAPI_API_SECRET:'synthetic-test-key-only-for-fake-provider',SOLAPI_FROM:'01032900999'});
  globalThis.fetch=async(url,opts)=>{
    assert.equal(new URL(url).origin,'https://api.solapi.com');
    const message=JSON.parse(opts.body).messages[0];
    mailbox.set(message.to,/\[(\d{6})\]/.exec(message.text)?.[1]);
    return Response.json({groupInfo:{count:{registeredSuccess:1,registeredFailed:0,total:1}}});
  };
  const pw='P'+crypto.randomUUID().slice(0,7),updated='N'+crypto.randomUUID().slice(0,7);
  const adminEmail='system-329@example.test';
  const phoneA='01032900001', phoneB='01032900002', phoneC='01032900003', leadPhone='01032900004', adminPhone='01032900006';
  const emailA='judge-a@example.test', emailB='judge-b@example.test', emailC='judge-c@example.test', leadEmail='team@example.test';
  const call=async(action,...args)=>(await api.handle({action,args})).json();
  const expectFailure=async(action,...args)=>assert.equal((await call(action,...args)).success,false,action);
  async function expectShortPassword(action,...args){
    const result=await call(action,...args);
    assert.equal(result.success,false,action);
    assert.match(result.message,/8~128자/);
  }
  async function enroll(mode,email,phone,actor,name){
    const response=await api.rpc('requestOperatorAccountSms',{mode,email,phone,name,role:'ADMIN',access:'ALL'},actor);
    const code=mailbox.get(phone);
    assert.match(code,/^\d{6}$/);
    await expectShortPassword('completeOperatorAccountSms',{challengeToken:response.challengeToken,code,password:pw.slice(1)},actor);
    const result=await api.handle({action:'completeOperatorAccountSms',args:[{challengeToken:response.challengeToken,code,password:pw},actor]});
    const data=await result.json();
    assert.equal(data.success,true,data.message);
    const cookie=result.headers.get('Set-Cookie')?.split(';')[0];
    if(cookie){
      assert.match(result.headers.get('Set-Cookie'),/Secure; HttpOnly; SameSite=Strict/);
      assert.equal(data.judgeToken,'cookie');
    }
    return {data,auth:cookie?{judgeToken:cookie.split('=')[1]}:null,code,token:response.challengeToken};
  }
  async function signup(email,phone,name){
    const r=await api.rpc('submitOperatorSignup',{email,phone,name,password:pw,role:'ADMIN',access:'ALL'});
    assert.equal(r.pending,true);assert.equal(r.challengeToken,undefined);assert.equal(r.judgeToken,undefined);
  }
  const requestFor=async(email,actor)=>(await api.rpc('getOperatorAccountRequests',{state:'pending'},actor)).rows.find(row=>row.email===email);
  async function login(email,password,scope='assessment'){
    const response=await api.handle({action:'loginOperatorAccount',args:[{email,password,scope}]});
    const data=await response.json(),cookie=response.headers.get('Set-Cookie')?.split(';')[0];
    return {data,auth:cookie?{judgeToken:cookie.split('=')[1]}:null};
  }
  async function roster(name,phone,code,type='JUDGE'){
    return api.rpc('upsertOperatorAccount',{accountType:type,name,phone,access:code,role:type==='TEAMLEAD'?'대회팀장':type==='ADMIN'?'관리자':'센서리 심사위원'},oldAdmin);
  }
  try{
    assert.equal((await api.rpc('getOperatorAccountMode')).cutover,false);
    const scoreBefore=api.db.prepare('SELECT * FROM scores').all();
    Object.assign(api.env,{KCL_LOGIN_SECURITY_PEPPER:'synthetic-test-dedicated-key-32-bytes'});
    await api.rpc('setLoginSecurityCode',{code:'7329',confirmCode:'7329'},oldAdmin);
    await roster('검증 심사 A',phoneA,'MOB');await roster('검증 심사 A',phoneA,'KBC');
    await roster('검증 심사 B',phoneB,'MOC');
    await roster('검증 팀장',leadPhone,'MOB','TEAMLEAD');await roster('검증 팀장',leadPhone,'KBC');
    await roster('다른 관리자',adminPhone,'ALL','ADMIN');
    const oldSecond=await api.rpc('adminLogin',adminPhone,api.env.KCL_ADMIN_PASSWORD,api.env.KCL_ADMIN_SECRET_CODE);
    const oldJudge=await api.rpc('judgeLogin','검증 심사 A',phoneA,'7329');
    await expectFailure('submitOperatorSignup',{email:emailA,phone:phoneA,password:pw});
    await expectShortPassword('submitOperatorSignup',{email:emailA,phone:phoneA,name:'검증 심사 A',password:pw.slice(1)});
    await signup(emailA,phoneA,'검증 심사 A');await signup(emailB,phoneB,'검증 심사 B');await signup(emailC,phoneC,'검증 심사 C');
    await signup('duplicate@example.test',phoneA,'검증 심사 A');
    await expectFailure('requestOperatorAccountSms',{mode:'signup',email:'retired@example.test',phone:phoneA});
    await expectFailure('requestOperatorAccountSms',{mode:'team',name:'검증 팀장',email:leadEmail,phone:leadPhone});
    assert.equal(mailbox.size,0,'neither signup nor a retired enrollment request sends an SMS');
    assert.equal((await login(emailA,pw)).data.code,'APPROVAL_REQUIRED');
    await expectFailure('getOperatorAccountRequests',{state:'pending'},oldJudge);
    const pending=(await api.rpc('getOperatorAccountRequests',{state:'pending'},oldAdmin)).rows;
    assert.deepEqual(pending.map(row=>row.email).sort(),[emailA,emailB,emailC]);
    assert.equal(pending.find(row=>row.email===emailC).canApprove,false);
    assert.equal(pending.find(row=>row.email===emailC).approvalIssue,'NO_ROSTER');
    assert.equal(JSON.stringify(pending).includes('password_hash'),false);
    await expectFailure('approveOperatorAccountRequests',{ids:[pending[0].id]},oldAdmin);
    await expectFailure('approveOperatorAccountRequests',{ids:pending.map(row=>row.id),verifiedIdentity:true},oldAdmin);
    assert.equal(api.db.prepare("SELECT COUNT(*) AS n FROM operator_accounts WHERE state='active'").get().n,0);
    const idA=pending.find(row=>row.email===emailA).id;
    assert.equal((await api.rpc('approveOperatorAccountRequests',{ids:[idA],verifiedIdentity:true},oldAdmin)).approved,1);
    await roster('검증 심사 C',phoneC,'KTCC');
    assert.equal((await api.rpc('approveOperatorAccountRequests',{ids:pending.filter(row=>row.id!==idA).map(row=>row.id),verifiedIdentity:true},oldAdmin)).approved,2);
    assert.equal((await login(emailA.toUpperCase(),pw)).data.name,'검증 심사 A');
    assert.equal((await login(emailA,pw,'admin')).data.success,false);
    await expectFailure('refreshAdminActor',oldJudge);
    await signup('mismatched@example.test',leadPhone,'등록된 이름과 불일치');
    const invalid=await requestFor('mismatched@example.test',oldAdmin);
    assert.equal(invalid.canApprove,false);
    assert.equal(invalid.approvalIssue,'NAME_MISMATCH');
    await expectFailure('approveOperatorAccountRequests',{ids:[invalid.id],verifiedIdentity:true},oldAdmin);
    await expectFailure('rejectOperatorAccountRequests',{ids:[invalid.id,idA]},oldAdmin);
    assert.equal((await api.rpc('rejectOperatorAccountRequests',{ids:[invalid.id]},oldAdmin)).rejected,1);
    await signup(leadEmail,leadPhone,'검증 팀장');
    const leadRequest=await requestFor(leadEmail,oldAdmin);
    await api.rpc('approveOperatorAccountRequests',{ids:[leadRequest.id],verifiedIdentity:true},oldAdmin);
    const lead=await login(leadEmail,pw);
    assert.equal(lead.data.name,'검증 팀장');assert.equal(lead.data.accountType,'TEAMLEAD');
    const leadScope=await api.rpc('getAdminConsoleData',lead.auth);
    assert.deepEqual(leadScope.configs.map(row=>row.code),['MOB']);
    await expectFailure('approveOperatorAccountRequests',{ids:[idA],verifiedIdentity:true},lead.auth);
    await expectFailure('rejectOperatorAccountRequests',{ids:[idA]},lead.auth);
    const sys=await enroll('admin',adminEmail,oldAdmin.phone,oldAdmin);
    assert.equal(sys.data.accountType,'ADMIN');
    await expectFailure('refreshAdminActor',oldAdmin);
    assert.equal((await api.rpc('getOwnOperatorAccount',sys.auth)).systemAdmin,true);
    const direct=await login(adminEmail,pw);
    assert.equal(direct.data.success,true,direct.data.message);
    assert.equal(direct.data.accountType,'ADMIN');
    assert.equal(direct.data.access,'ALL');
    assert.equal((await api.rpc('getOwnOperatorAccount',direct.auth)).systemAdmin,true);
    assert.ok((await api.rpc('getAdminConsoleData',direct.auth)).configs.some(c=>c.code==='KTCC'));
    assert.equal((await login(adminEmail,pw+'!')).auth,null);
    assert.equal((await api.rpc('getOperatorAccountMode')).cutover,true);
    await expectFailure('adminLogin',adminPhone,api.env.KCL_ADMIN_PASSWORD,api.env.KCL_ADMIN_SECRET_CODE);
    await expectFailure('judgeLogin','검증 팀장',leadPhone,'7329');
    await expectFailure('activateOperatorAccountLogin',{currentPassword:pw},sys.auth);
    const secondEmail='another-admin@example.test';
    await signup(secondEmail,adminPhone,'다른 관리자');
    const secondRequest=await requestFor(secondEmail,sys.auth);
    assert.equal(secondRequest.kind,'admin');
    assert.equal((await requestFor(secondEmail,oldSecond)).canApprove,false);
    assert.equal((await requestFor(secondEmail,oldSecond)).approvalIssue,'SYSTEM_ADMIN_REQUIRED');
    await expectFailure('approveOperatorAccountRequests',{ids:[secondRequest.id],verifiedIdentity:true},oldSecond);
    await api.rpc('approveOperatorAccountRequests',{ids:[secondRequest.id],verifiedIdentity:true},sys.auth);
    const second=await login(secondEmail,pw,'admin');
    assert.equal((await api.rpc('getOwnOperatorAccount',second.auth)).systemAdmin,false);
    const secondDirect=await login(secondEmail,pw);
    assert.equal(secondDirect.data.success,true,'an operations-center admin can use the assessment login directly');
    assert.equal(secondDirect.data.accountType,'ADMIN');
    assert.equal((await api.rpc('getOwnOperatorAccount',secondDirect.auth)).systemAdmin,false);
    assert.deepEqual((await api.rpc('getAdminConsoleData',secondDirect.auth)).configs.map(c=>c.code),
      (await api.rpc('getAdminConsoleData',second.auth)).configs.map(c=>c.code));
    await expectFailure('resetOperatorAccountPassword',{accountId:idA,currentPassword:pw,newPassword:updated},secondDirect.auth);
    const newLeadPhone='01032900007',newLeadEmail='late-team@example.test';
    await signup(newLeadEmail,newLeadPhone,'신규 팀장');
    const newLeadRequest=await requestFor(newLeadEmail,second.auth);
    assert.equal(newLeadRequest.approvalIssue,'NO_ROSTER');
    assert.equal(newLeadRequest.canAssign,true);
    const leadGrant={id:newLeadRequest.id,competition:'KBC',role:'team'};
    const activateNew=(actor,grant=leadGrant,verifiedIdentity=true)=>call('approveOperatorAccountRequests',{ids:[newLeadRequest.id],verifiedIdentity,assignments:[grant]},actor);
    for(const result of await Promise.all([activateNew(lead.auth),activateNew(second.auth,{...leadGrant,role:'admin'}),activateNew(second.auth,{...leadGrant,competition:'ALL'}),activateNew(second.auth,leadGrant,false)]))assert.equal(result.success,false);
    assert.equal(api.db.prepare('SELECT COUNT(*) AS n FROM operators WHERE phone=?').get(newLeadPhone).n,0);
    const simultaneous=await Promise.all([activateNew(second.auth),activateNew(second.auth,{...leadGrant,competition:'KBC'})]);
    assert.equal(simultaneous.filter(result=>result.success).length,1);
    assert.equal(api.db.prepare('SELECT COUNT(*) AS n FROM operators WHERE phone=?').get(newLeadPhone).n,1);
    assert.deepEqual((await api.rpc('getAdminConsoleData',(await login(newLeadEmail,pw)).auth)).configs.map(row=>row.code),['KBC']);
    await expectFailure('resetOperatorAccountPassword',{accountId:idA,currentPassword:pw,newPassword:updated},second.auth);
    const browserA=(await login(emailA,pw)).auth;
    const wrongEmail=await api.rpc('requestOperatorAccountSms',{mode:'reset',email:emailA,phone:phoneB});
    await expectFailure('completeOperatorAccountSms',{challengeToken:wrongEmail.challengeToken,code:mailbox.get(phoneB),password:updated});
    const proof=await api.rpc('requestOperatorAccountSms',{mode:'reset',email:emailA,phone:phoneA});
    const otp=mailbox.get(phoneA);
    await expectShortPassword('completeOperatorAccountSms',{challengeToken:proof.challengeToken,code:otp,password:updated.slice(1)});
    await expectFailure('completeOperatorAccountSms',{challengeToken:proof.challengeToken,code:otp==='000000'?'000001':'000000',password:updated});
    const parallel=await Promise.all([1,2].map(()=>call('completeOperatorAccountSms',{challengeToken:proof.challengeToken,code:otp,password:updated})));
    assert.equal(parallel.filter(result=>result.success).length,1,'only one request can consume a checked OTP');
    await expectFailure('refreshAdminActor',browserA);
    assert.equal((await login(emailA,pw)).data.success,false);
    assert.equal((await login(emailA,updated)).data.success,true);
    const currentA=(await login(emailA,updated)).auth;
    await expectShortPassword('resetOperatorAccountPassword',{accountId:idA,currentPassword:pw,newPassword:pw.slice(1)},sys.auth);
    await api.rpc('resetOperatorAccountPassword',{accountId:idA,currentPassword:pw,newPassword:pw},sys.auth);
    await expectFailure('refreshAdminActor',currentA);
    const temporary=await login(emailA,pw);assert.equal(temporary.data.changeRequired,true);assert.equal(temporary.auth,null);
    await expectShortPassword('changeOperatorAccountPassword',{email:emailA,scope:'assessment',password:pw,newPassword:updated.slice(1)});
    const refreshed=await call('changeOperatorAccountPassword',{email:emailA,scope:'assessment',password:pw,newPassword:updated});
    assert.equal(refreshed.success,true);
    await api.rpc('activateOperatorAccountLogin',{currentPassword:pw},sys.auth);
    assert.equal((await api.rpc('getOperatorAccountMode')).cutover,true);
    assert.equal(api.db.prepare('SELECT setting_value FROM system_settings WHERE setting_key=?').get(OPERATOR_ACCOUNT_ONLY).setting_value,'1');
    assert.equal(api.db.prepare("SELECT * FROM system_settings WHERE setting_key='assessment_login_security_code'").get(),undefined);
    await expectFailure('setLoginSecurityCode',{code:'7329',confirmCode:'7329'},sys.auth);
    await expectFailure('adminLogin',oldAdmin.phone,api.env.KCL_ADMIN_PASSWORD,api.env.KCL_ADMIN_SECRET_CODE);
    await expectFailure('judgeLogin','검증 팀장',leadPhone,'7329');
    assert.equal((await login(adminEmail,pw,'admin')).data.success,true);
    assert.equal((await login(leadEmail,pw)).data.success,true);
    const audits=api.db.prepare('SELECT action,actor_name,target,message FROM security_events').all();
    assert.ok(audits.some(event=>event.action==='OPERATOR_PASSWORD_ONLY_ACTIVATED'));
    assert.ok(audits.some(event=>event.action==='OPERATOR_PASSWORD_RESET_BY_SYSTEM'));
    assert.doesNotMatch(JSON.stringify(audits),/example\.test/);
    assert.equal(JSON.stringify(audits).includes(pw),false);
    assert.equal(JSON.stringify(audits).includes(updated),false);
    assert.equal(api.db.prepare("SELECT password_hash FROM operator_accounts WHERE email=?").get(emailA).password_hash.startsWith('s1:'),true);
    const target=async()=> (await api.rpc('getOperatorAccountRequests',{state:'active'},sys.auth)).rows.find(r=>r.id===idA);
    const entry=await target();
    assert.equal(entry.editable,true);
    const edit={accountId:idA,updatedAt:entry.updatedAt,state:'active',name:'변경 심사',email:'edited@example.test',phone:'01017892634',currentPassword:pw};
    await expectFailure('editOperatorLogin',edit,currentA);
    await api.rpc('editOperatorLogin',edit,sys.auth);
    await expectFailure('deleteOperatorLogin',edit,sys.auth);
    const user=await login(edit.email,updated);
    assert.equal(user.data.success,true);
    await api.rpc('deleteOperatorLogin',{...edit,updatedAt:(await target()).updatedAt},sys.auth);
    assert.equal(await target(),undefined);
    await expectFailure('refreshAdminActor',user.auth);
    assert.equal((await login(edit.email,updated)).data.success,false);
    assert.deepEqual(api.db.prepare('SELECT * FROM scores').all(),scoreBefore);
  } finally{globalThis.fetch=originalFetch;api.close();}
});
