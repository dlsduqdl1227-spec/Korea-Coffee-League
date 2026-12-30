import test from 'node:test';
import assert from 'node:assert/strict';
import {createRpcFixture} from './helpers/rpc-fixture.mjs';
import {createSmsFixture} from './helpers/sms-fixture.mjs';

test('14-day security history pages remain bounded and repeated denials reach the alert list',async()=>{
  const api=await createRpcFixture();
  try{
    const insert=api.db.prepare("INSERT INTO security_events(action,status,target,created_at) VALUES('ADMIN_LOGIN_FAILED','DENIED',?,?)");
    const now=Date.now(), day=86400000;
    const target='ip:198.51.100.100', at=new Date(now-13*day).toISOString();
    for(let i=0;i<5;i++)insert.run(target,at);
    api.db.exec('CREATE TABLE mc_security_signals(id TEXT PRIMARY KEY,ip TEXT,reason TEXT,hits INTEGER,last_at INTEGER,evidence TEXT)');
    const token='e'.repeat(32),evidence=api.db.prepare('SELECT MAX(id) AS id FROM security_events WHERE target=?').get(target).id;
    api.db.prepare('INSERT INTO mc_security_signals VALUES(?,?,?,?,?,?)').run(token,target.slice(3),'repeated',5,Date.parse(at),String(evidence));
    insert.run('ip:198.51.100.200',new Date(now-15*day).toISOString());
    for(let i=0;i<105;i++)insert.run('ip:203.0.113.'+(i+1),new Date(now-day).toISOString());
    const options={filter:'denied'};
    const first=await api.rpc('getAccountSecurityEvents',api.actor,options);
    const next=await api.rpc('getAccountSecurityEvents',api.actor,{...options,before:first.next});
    assert.equal(first.events.length,100);assert.equal(next.next,null);
    assert.deepEqual(first.signalDays.map(row=>row.count),[1]);
    assert.deepEqual(next.signalDays,first.signalDays);
    assert.equal(first.outcomes.failed,110);
    const ids=[...first.events,...next.events].map(x=>x.eventId);
    assert.equal(new Set(ids).size,106);
    assert.deepEqual(first.alerts.map(x=>[x.ip,x.count]),[['198.51.100.100',5]]);
    const fromMessenger=await api.rpc('getAccountSecurityEvents',api.actor,{incident:token});
    assert.equal(fromMessenger.incident.eventId,evidence);assert.equal(fromMessenger.incident.ip,target.slice(3));
    assert.equal((await api.rpc('getAccountSecurityEvents',api.actor,{incident:'f'.repeat(32)})).incident,null);
    assert.equal(next.events.some(x=>x.ip==='198.51.100.200'),false);
  }finally{api.close();}
});

test('closing new operator MFA enrollment does not send SMS or bypass previously active authentication',async()=>{
  const fixture=await createSmsFixture();
  try{
    // A request pending at deploy time must not enable MFA after enrollment closes.
    const pending=await fixture.ok('beginSmsMfaEnrollment',{useRecentLogin:true},fixture.actor),code=fixture.lastCode();
    delete fixture.env.KCL_OPERATOR_MFA_ENROLLMENT;
    for(const [action,input] of [
      ['beginSmsMfaEnrollment',{useRecentLogin:true}],
      ['completeSmsMfaEnrollment',{challengeToken:pending.challengeToken,code}],
      ['beginMfaEnrollment',{useRecentLogin:true}],
      ['completeMfaEnrollment',{challengeToken:pending.challengeToken,code}]
    ])assert.equal((await fixture.call(action,input,fixture.actor)).body.code,'MFA_ENROLLMENT_DISABLED');
    assert.equal(fixture.messages.length,1,'no new enrollment message is sent');
    assert.equal((await fixture.ok('getAccountSecurityStatus',fixture.actor)).enrollmentOpen,false);
    const login=()=>fixture.call('adminLogin',fixture.env.KCL_ADMIN_PHONE,fixture.env.KCL_ADMIN_PASSWORD,fixture.env.KCL_ADMIN_SECRET_CODE);
    assert.equal((await login()).body.success,true);
    fixture.env.KCL_OPERATOR_MFA_ENROLLMENT='enabled';
    const next=await fixture.ok('beginSmsMfaEnrollment',{useRecentLogin:true},fixture.actor);
    await fixture.ok('completeSmsMfaEnrollment',{challengeToken:next.challengeToken,code:fixture.lastCode()},fixture.actor);
    fixture.clearCookie();
    delete fixture.env.KCL_OPERATOR_MFA_ENROLLMENT;
    const challenge=(await login()).body;
    assert.equal(challenge.mfaRequired,true);
    assert.equal((await fixture.ok('verifyMfaLogin',{challengeToken:challenge.challengeToken,code:fixture.lastCode()})).success,true);
  }finally{fixture.close();}
});

test('KCL uses the current full administrator role for security independently of the configured owner name',async()=>{
  const fixture=await createRpcFixture();
  try{
    assert.equal((await fixture.rpc('getAccountSecurityStatus',fixture.actor)).actor.systemAdmin,true);
    fixture.env.KCL_ADMIN_NAME='별도 예시 시스템 관리자';
    const current=await fixture.rpc('getAccountSecurityStatus',fixture.actor);
    assert.equal(current.isAdmin,true);assert.equal(current.actor.systemAdmin,false);
    assert.equal((await fixture.rpc('getAccountSecurityEvents',fixture.actor)).success,true);
    await assert.rejects(fixture.rpc('getAccountSecurityEvents',{systemAdmin:true,type:'ADMIN'}),/전체관리자/);
  }finally{fixture.close();}
});

test('operator audit is administrator-only; evidence-based IP blocks expire and never block the current admin by choice',async()=>{
  const api=await createRpcFixture();
  const adminIp='198.51.100.10',targetIp='198.51.100.20';
  const call=async(action,args=[],ip=adminIp,otherHeaders={})=>{
    const response=await api.handle({action,args},{headers:{'CF-Connecting-IP':ip,...otherHeaders}});
    return {response,body:await response.json()};
  };
  try{
    await api.rpc('upsertOperatorAccount',{accountType:'TEAMLEAD',name:'합성 운영팀장',phone:'01090001111',access:'KCR',role:'대회팀장'},api.actor);
    const lead=await api.rpc('judgeLogin','합성 운영팀장','01090001111','');
    const lookup=async()=> (await call('getAccountSecurityEvents',[api.actor])).body;
    const badLogin=ip=>call('adminLogin',['synthetic-user-not-loggable','synthetic-password-not-loggable','synthetic-secret-not-loggable'],ip);
    await badLogin(adminIp);await badLogin(targetIp);await badLogin(targetIp);
    await badLogin('2001:db8:0:0:0:0:0:20');
    for(const actor of [lead,{accountType:'ADMIN',name:'invalid claims'}]){
      assert.equal((await call('getAccountSecurityEvents',[actor])).body.success,false);
      assert.equal((await call('blockOperatorIp',[{eventId:1,hours:1,reason:'repeated_failures'},actor])).body.success,false);
      assert.equal((await call('unblockOperatorIp',[{ip:targetIp},actor])).body.success,false);
    }
    const {response}=await call('getAccountSecurityEvents',[api.actor]);
    assert.equal(response.headers.get('cache-control'),'no-store');
    const audit=await lookup();
    assert.equal(audit.success,true);assert.deepEqual(audit.activeBlocks,[]);
    assert.doesNotMatch(JSON.stringify(audit),/not-loggable|01090001111|judgeToken/);
    const denied=audit.events.filter(event=>event.action==='ADMIN_LOGIN_FAILED');
    const own=denied.find(event=>event.ip===adminIp),target=denied.find(event=>event.ip===targetIp),v6=denied.find(event=>event.ip==='2001:db8::20');
    assert.equal(own.canBlock,false);assert.equal(own.isOwnIp,true);assert.equal(target.canBlock,true);
    assert.equal(denied.filter(event=>event.ip===targetIp).reduce((sum,event)=>sum+event.count,0),2);
    await badLogin('');
    const ipless=(await lookup()).events.find(event=>event.action==='ADMIN_LOGIN_FAILED'&&!event.ip);
    assert.equal(ipless.canBlock,false);
    const opt=(eventId,hours=1)=>({eventId,hours,reason:'repeated_failures'});
    for(const input of [opt(own.eventId),opt(target.eventId,0),opt(ipless.eventId),opt(999999)])assert.equal((await call('blockOperatorIp',[input,api.actor])).body.success,false);
    const set=await Promise.all([call('blockOperatorIp',[opt(target.eventId),api.actor]),call('blockOperatorIp',[opt(v6.eventId),api.actor])]);
    assert.ok(set.every(result=>result.body.success),'concurrent changes to different addresses must both persist');
    const blocked=await call('getAdminConsoleData',[api.actor],targetIp,{'X-Forwarded-For':adminIp,'X-Real-IP':adminIp});
    assert.equal(blocked.response.status,403);assert.equal(blocked.body.code,'ACCESS_BLOCKED');
    assert.equal((await call('ping',[],'2001:0db8:0:0::20')).response.status,403,'equivalent IPv6 is blocked');
    assert.equal((await call('getAdminConsoleData',[api.actor],adminIp,{'X-Forwarded-For':targetIp})).body.success,true);
    assert.equal((await call('getAdminConsoleData',[api.actor],'',{'X-Forwarded-For':targetIp})).body.success,true);
    assert.deepEqual((await lookup()).activeBlocks.map(item=>item.ip).sort(),[targetIp,'2001:db8::20'].sort());
    assert.equal((await call('unblockOperatorIp',[{ip:targetIp},api.actor])).body.success,true);
    assert.equal((await call('ping',[],targetIp)).body.success,true);
    assert.ok((await lookup()).events.some(event=>event.action==='ACCESS_IP_BLOCK_REMOVED'&&event.ip===targetIp));
    const clock=Date.now;
    try{
      Date.now=()=>clock()+3_601_000;
      assert.equal((await call('ping',[],'2001:db8::20')).body.success,true,'an expired block does not stop a request');
      assert.deepEqual((await lookup()).activeBlocks,[]);
    }finally{Date.now=clock;}
  }finally{api.close();}
});
