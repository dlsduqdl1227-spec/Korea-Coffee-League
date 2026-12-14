import assert from 'node:assert/strict';
import test from 'node:test';
import {createRpcFixture} from './helpers/rpc-fixture.mjs';

test('operator ID and password recovery by registered, verified contact only',async()=>{
  const api=await createRpcFixture(),fallback=globalThis.fetch,messages=new Map();
  const email='judge-352@example.test',name='복구 검수',phone='01035200011',other='01035200012',password='original-QA-352',updated='updated-QA-352';
  Object.assign(api.env,{SMS_PROVIDER:'solapi',SOLAPI_API_KEY:'fake-solapi',SOLAPI_API_SECRET:'fake-secret-for-recovery-qa-352',SOLAPI_FROM:'01035200999'});
  globalThis.fetch=async(url,opts)=>{
    const request=JSON.parse(opts.body);
    if(url==='https://api.resend.com/emails'){
      assert.deepEqual(request.to,[email]);
      assert.match(opts.headers['Idempotency-Key'],/^kcl-account-[0-9a-f]{32}$/);
      messages.set(email,/\[(\d{6})\]/.exec(request.text)[1]);
      return Response.json({id:'qa-email'});
    }
    assert.equal(new URL(url).origin,'https://api.solapi.com');
    const message=request.messages[0];assert.equal(message.to,phone);
    messages.set(phone,/\[(\d{6})\]/.exec(message.text)[1]);
    return Response.json({groupInfo:{count:{registeredSuccess:1,registeredFailed:0,total:1}}});
  };
  const call=async(action,...args)=>(await api.handle({action,args})).json();
  const request=(data,actor)=>call('requestOperatorRecovery',data,actor);
  const verify=(mode,token,code,newPassword,actor)=>call('completeOperatorRecovery',{mode,challengeToken:token,code,password:newPassword},actor);
  async function login(){
    const login=await api.handle({action:'loginOperatorAccount',args:[{scope:'assessment',email,password}]});
    assert.equal((await login.json()).success,true);
    return {judgeToken:login.headers.get('Set-Cookie').split(';')[0].split('=')[1]};
  }
  try{
    await api.rpc('upsertOperatorAccount',{name,phone,accountType:'JUDGE',role:'센서리 심사위원',access:'KCR'},api.actor);
    await api.rpc('submitOperatorSignup',{name,email,phone,password});
    const pending=(await api.rpc('getOperatorAccountRequests',{state:'pending'},api.actor)).rows[0];
    assert.equal((await request({mode:'find',channel:'sms',name,phone})).success,true);
    assert.equal(messages.size,0);
    await api.rpc('approveOperatorAccountRequests',{ids:[pending.id],verifiedIdentity:true},api.actor);
    const auth=await login();
    assert.deepEqual((await api.rpc('getOperatorAccountMode')).recovery,{sms:true,email:false});
    assert.equal((await request({mode:'reset',channel:'email',email})).success,false);
    const unknown=await request({mode:'find',channel:'sms',name,phone:other});
    const good=await request({mode:'find',channel:'sms',name,phone});
    assert.equal(good.message,unknown.message);assert.deepEqual(Object.keys(good),Object.keys(unknown));
    assert.equal(good.email,undefined);
    const smsCode=messages.get(phone);
    assert.equal((await verify('reset',good.challengeToken,smsCode,updated)).success,false);
    assert.equal((await verify('find',unknown.challengeToken,smsCode)).success,false);
    const result=await Promise.all([1,2].map(()=>verify('find',good.challengeToken,smsCode)));
    assert.equal(result.filter(r=>r.success&&r.email===email).length,1);
    Object.assign(api.env,{KCL_RECOVERY_RESEND_API_KEY:'fake-resend',KCL_RECOVERY_EMAIL_FROM:'verify@example.test'});
    const unenrolled=await request({mode:'reset',channel:'email',email});
    assert.equal(unenrolled.success,true);assert.equal(messages.has(email),false);
    assert.equal((await request({mode:'verify-email',channel:'email',email})).success,false);
    const enroll=await request({mode:'verify-email',channel:'email',email:'ignored@example.test'},auth);
    assert.equal(enroll.success,true);
    assert.equal((await verify('verify-email',enroll.challengeToken,messages.get(email))).success,false);
    assert.equal((await verify('verify-email',enroll.challengeToken,messages.get(email),null,auth)).success,true);
    assert.equal((await api.rpc('getOwnOperatorAccount',auth)).recoveryEmailVerified,true);
    const recovery=await request({mode:'reset',channel:'email',email});
    const code=messages.get(email);
    assert.equal((await call('completeOperatorAccountSms',{challengeToken:recovery.challengeToken,code,password:updated})).success,false);
    assert.equal((await verify('reset',recovery.challengeToken,code,updated)).success,true);
    assert.equal((await verify('reset',recovery.challengeToken,code,password)).success,false);
    assert.equal((await call('getOwnOperatorAccount',auth)).success,false);
    assert.equal((await call('loginOperatorAccount',{scope:'assessment',email,password:updated})).success,true);
    assert.doesNotMatch(JSON.stringify(api.db.prepare('SELECT * FROM security_events').all()),/example\.test|original-QA|updated-QA/);
  }finally{globalThis.fetch=fallback;api.close();}
});
