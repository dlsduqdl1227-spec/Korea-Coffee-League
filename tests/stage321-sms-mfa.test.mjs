import test from 'node:test';
import assert from 'node:assert/strict';
import {createSmsFixture} from './helpers/sms-fixture.mjs';
import {normalizeSmsNumber} from '../lib/solapi.mjs';

test('SMS enrollment needs no QR or encryption-key setup, verifies only the registered phone, and issues a protected session',async()=>{
  const api=await createSmsFixture();try{
    delete api.env.KCL_SECURITY_MASTER_SECRET;
    const before=JSON.stringify(['scores','participants','operators','competitions'].map(table=>api.db.prepare('SELECT * FROM '+table+' ORDER BY id').all()));
    assert.equal((await api.ok('getAccountSecurityStatus',api.actor)).configured,true);
    const setup=await api.ok('beginSmsMfaEnrollment',{useRecentLogin:true,phone:'01012345678'},api.actor),code=api.lastCode();assert.equal(api.messages.at(-1).to,api.actor.phone);assert.match(code,/^\d{6}$/);
    assert.equal((await api.call('getAdminConsoleData',{judgeToken:setup.challengeToken})).body.success,false);
    assert.equal((await api.call('completeSmsMfaEnrollment',{challengeToken:setup.challengeToken,code:'invalid'},api.actor)).body.success,false);
    const enabled=await api.ok('completeSmsMfaEnrollment',{challengeToken:setup.challengeToken,code},api.actor);assert.equal(enabled.actor.judgeToken,'cookie');assert.equal(enabled.recoveryCodes.length,8);
    assert.equal((await api.ok('getAccountSecurityStatus',enabled.actor)).method,'sms');assert.equal((await api.call('getAdminConsoleData',api.actor)).body.success,false);
    const stored=JSON.stringify(api.db.prepare("SELECT payload_json FROM sessions WHERE kind LIKE 'MFA_%'").all());assert.ok(!stored.includes('"code":"'+code+'"'));
    const smsLogs=JSON.stringify(api.db.prepare('SELECT message,response_json FROM sms_logs').all());assert.ok(!smsLogs.includes(code),'authentication codes are never saved in SMS logs');assert.match(smsLogs,/비공개/);
    assert.equal(JSON.stringify(['scores','participants','operators','competitions'].map(table=>api.db.prepare('SELECT * FROM '+table+' ORDER BY id').all())),before);
  }finally{api.close();}
});

test('SMS login, latest-code resend, recovery and management remain one-use and cannot bypass the original password',async()=>{
  const api=await createSmsFixture();try{
    const setup=await api.ok('beginSmsMfaEnrollment',{useRecentLogin:true},api.actor),enrolled=await api.ok('completeSmsMfaEnrollment',{challengeToken:setup.challengeToken,code:api.lastCode()},api.actor);
    api.clearCookie();const login=(await api.call('adminLogin',api.actor.phone,'local-qa-only','5061')).body;assert.equal(login.mfaMethod,'sms');assert.equal(login.success,false);
    assert.equal((await api.call('resendMfaLoginSms',{challengeToken:login.challengeToken})).body.success,false,'do not repeat charged sends immediately');
    const row=api.db.prepare('SELECT payload_json FROM sessions WHERE token=?').get(login.challengeToken),pending=JSON.parse(row.payload_json);pending.smsSentAt=new Date(Date.now()-61000).toISOString();api.db.prepare('UPDATE sessions SET payload_json=? WHERE token=?').run(JSON.stringify(pending),login.challengeToken);
    await api.ok('resendMfaLoginSms',{challengeToken:login.challengeToken});const code=api.lastCode();
    const results=await Promise.all([1,2].map(()=>api.call('verifyMfaLogin',{challengeToken:login.challengeToken,code})));assert.equal(results.filter(r=>r.body.success).length,1);
    const actor=results.find(r=>r.body.success).body;assert.equal(actor.judgeToken,'cookie');assert.equal((await api.ok('getAdminConsoleData',actor)).success,true);
    const management=await api.ok('requestMfaManagementSms',actor),managementCode=api.lastCode();
    assert.equal((await api.call('disableAccountMfa',{password:'wrong',secretCode:'5061',code:managementCode,smsChallengeToken:management.challengeToken},actor)).body.success,false);
    await api.ok('disableAccountMfa',{password:'local-qa-only',secretCode:'5061',code:managementCode,smsChallengeToken:management.challengeToken},actor);
    assert.equal((await api.ok('adminLogin',api.actor.phone,'local-qa-only','5061')).mfaRequired,undefined);
    assert.equal((await api.call('verifyMfaLogin',{challengeToken:login.challengeToken,code:enrolled.recoveryCodes[0],useRecovery:true})).body.success,false);
  }finally{api.close();}
});

test('SOLAPI rejection and missing credentials never become successful MFA setup or dev-mode authentication',async()=>{
  const api=await createSmsFixture();try{
    api.setMode('rejected');assert.equal((await api.call('beginSmsMfaEnrollment',{useRecentLogin:true},api.actor)).body.success,false);
    assert.equal((await api.ok('getAccountSecurityStatus',api.actor)).enabled,false);
    delete api.env.SOLAPI_API_KEY;assert.equal((await api.call('beginSmsMfaEnrollment',{useRecentLogin:true},api.actor)).body.success,false);
    assert.equal((await api.ok('adminLogin',api.actor.phone,'local-qa-only','5061')).success,true);
  }finally{api.close();}
});

test('diagnoses inactive production credentials without sending a text or exposing SOLAPI response contents',async()=>{
  const api=await createSmsFixture();try{
    assert.equal((await api.call('getSmsDiagnostics',{})).body.success,false);
    assert.equal(api.checks.length,0);
    api.setMode('inactive');
    const send=(await api.call('beginSmsMfaEnrollment',{useRecentLogin:true},api.actor)).body;
    assert.equal(send.success,false);assert.equal(send.challengeToken,undefined);
    const diagnostics=await api.ok('getSmsDiagnostics',api.actor);
    assert.deepEqual(diagnostics.checks,{sender:'KEY_INACTIVE',balance:'KEY_INACTIVE'});
    assert.deepEqual(diagnostics.responses.sender,{httpStatus:400,providerCode:'InactiveApiKey'});
    assert.equal(diagnostics.last.reason,'KEY_INACTIVE');assert.equal(diagnostics.last.httpStatus,400);
    assert.equal(api.checks.length,2);assert.equal(api.messages.length,1);
    const stored=api.db.prepare('SELECT message,response_json FROM sms_logs').get();
    assert.ok(!JSON.stringify([send,diagnostics,stored]).includes(api.lastCode()));
    assert.doesNotMatch(JSON.stringify([send,diagnostics,stored]),/Synthetic private provider text|synthetic-qa-(?:key|secret)/);
    api.setMode('unknown-2xx');
    const unknown=(await api.call('beginSmsMfaEnrollment',{useRecentLogin:true},api.actor)).body;
    assert.equal(unknown.success,false);assert.equal(unknown.challengeToken,undefined);
    assert.equal(api.db.prepare('SELECT status FROM sms_logs ORDER BY id DESC LIMIT 1').get().status,'UNKNOWN');
    assert.equal((await api.ok('getAccountSecurityStatus',api.actor)).enabled,false);
    api.setMode('redirect');
    assert.equal((await api.call('beginSmsMfaEnrollment',{useRecentLogin:true},api.actor)).body.success,false);
    assert.equal(api.db.prepare("SELECT json_extract(response_json,'$.httpStatus') AS http FROM sms_logs ORDER BY id DESC LIMIT 1").get().http,302);
    assert.equal(api.messages.length,3,'each attempt sends at most one request to the authorized provider endpoint');
  }finally{api.close();}
});

test('domestic normalization reuses the active sender and a failed resend keeps the last accepted login code',async()=>{
  const api=await createSmsFixture();try{
    assert.equal(normalizeSmsNumber('+82 10-5555-6789'),'01055556789');
    assert.equal(normalizeSmsNumber('0082-2-388-5061'),'023885061');
    assert.equal(normalizeSmsNumber('1588-1234'),'15881234');
    delete api.env.SOLAPI_FROM;api.env.SMS_FROM='+82 10 0000 0001';
    assert.equal((await api.ok('getSystemStatus',api.actor)).smsReady,true);
    assert.deepEqual((await api.ok('getSmsDiagnostics',api.actor)).checks,{sender:'ACTIVE',balance:'BALANCE_PRESENT'});
    const setup=await api.ok('beginSmsMfaEnrollment',{useRecentLogin:true},api.actor);
    assert.equal(api.messages.at(-1).from,'01000000001');
    await api.ok('completeSmsMfaEnrollment',{challengeToken:setup.challengeToken,code:api.lastCode()},api.actor);
    api.clearCookie();
    const login=(await api.call('adminLogin',api.actor.phone,'local-qa-only','5061')).body,previousCode=api.lastCode();
    const row=api.db.prepare('SELECT payload_json FROM sessions WHERE token=?').get(login.challengeToken),pending=JSON.parse(row.payload_json);
    pending.smsSentAt=new Date(Date.now()-61000).toISOString();
    api.db.prepare('UPDATE sessions SET payload_json=? WHERE token=?').run(JSON.stringify(pending),login.challengeToken);
    api.setMode('rejected');assert.equal((await api.call('resendMfaLoginSms',{challengeToken:login.challengeToken})).body.success,false);
    assert.equal((await api.ok('verifyMfaLogin',{challengeToken:login.challengeToken,code:previousCode})).judgeToken,'cookie');
  }finally{api.close();}
});

test('reports SOLAPI HTTP 400 signature mismatch as an authentication problem, not a phone or network error',async()=>{
  const api=await createSmsFixture();try{
    api.setMode('signature-mismatch');
    const diag=await api.ok('getSmsDiagnostics',api.actor);
    assert.deepEqual(diag.checks,{sender:'API_AUTH',balance:'API_AUTH'});
    assert.deepEqual(diag.responses.sender,{httpStatus:400,providerCode:'SignatureDoesNotMatch'});
    assert.match(diag.senderMessage,/키와 시크릿이 같은 쌍/);
    assert.equal(api.messages.length,0);
    const failed=(await api.call('beginSmsMfaEnrollment',{useRecentLogin:true},api.actor)).body;
    assert.equal(failed.success,false);assert.equal(failed.challengeToken,undefined);
    assert.equal(api.messages.length,1);
    const result=await api.ok('getSmsDiagnostics',api.actor);
    assert.equal(result.last.reason,'API_AUTH');
    assert.doesNotMatch(JSON.stringify([failed,result]),/Synthetic private provider text|synthetic-qa-(?:key|secret)/);
  }finally{api.close();}
});

test('a provider outage still permits a one-use recovery code and concurrent resend sends only once',async()=>{
  const api=await createSmsFixture();try{
    const setup=await api.ok('beginSmsMfaEnrollment',{useRecentLogin:true},api.actor),enrolled=await api.ok('completeSmsMfaEnrollment',{challengeToken:setup.challengeToken,code:api.lastCode()},api.actor);
    api.setMode('network-error');const login=(await api.call('adminLogin',api.actor.phone,'local-qa-only','5061')).body;assert.equal(login.mfaRequired,true);assert.equal(login.smsUnavailable,true);
    assert.equal((await api.ok('verifyMfaLogin',{challengeToken:login.challengeToken,code:enrolled.recoveryCodes[0],useRecovery:true})).judgeToken,'cookie');
    api.setMode('accepted');const next=(await api.call('adminLogin',api.actor.phone,'local-qa-only','5061')).body,row=api.db.prepare('SELECT payload_json FROM sessions WHERE token=?').get(next.challengeToken),pending=JSON.parse(row.payload_json);pending.smsSentAt=new Date(Date.now()-61000).toISOString();api.db.prepare('UPDATE sessions SET payload_json=? WHERE token=?').run(JSON.stringify(pending),next.challengeToken);
    const count=api.messages.length;await Promise.all([1,2].map(()=>api.call('resendMfaLoginSms',{challengeToken:next.challengeToken})));assert.equal(api.messages.length,count+1);
  }finally{api.close();}
});

test('diagnoses overseas blocking and distinguishes phone authentication channels without sending or disclosing personal data',async()=>{
  const api=await createSmsFixture();try{
    const insert=api.db.prepare('INSERT INTO sms_logs(provider,competition_code,recipient_name,phone,purpose,status,message,response_json,created_at) VALUES (?,?,?,?,?,?,?,?,?)');
    const log=(purpose,status,details)=>insert.run('solapi','ALL','PRIVATE_QA_NAME','01032100999',purpose,status,'QA OTP 321729',JSON.stringify(details),new Date().toISOString());
    log('operator-account-otp','FAILED',{reason:'OVERSEAS_IP_BLOCKED',httpStatus:403});
    log('class-login-otp','DEV',{});
    log('otp','UNKNOWN',{reason:'NETWORK'});
    log('test','FAILED',{reason:'KEY_INACTIVE'});
    log('test','SENT',{httpStatus:200});
    log('class-result-2027-Q1','FAILED',{reason:'LIMIT'});
    api.setMode('overseas');
    const d=await api.ok('getSmsDiagnostics',api.actor);
    assert.deepEqual(d.checks,{sender:'OVERSEAS_IP_BLOCKED',balance:'OVERSEAS_IP_BLOCKED'});
    assert.deepEqual(d.responses.sender,{httpStatus:403,providerCode:'OverseasAccessBlocked'});
    const by=Object.fromEntries(d.channels.map(c=>[c.purpose,c.last]));
    assert.deepEqual(Object.keys(by),['operator-account-otp','otp','class-login-otp','mfa-otp','test']);
    assert.equal(by['operator-account-otp'].reason,'OVERSEAS_IP_BLOCKED');
    assert.equal(by.otp.reason,'NETWORK');assert.equal(by['class-login-otp'].reason,'DEV');
    assert.equal(by['mfa-otp'],null);assert.equal(by.test.accepted,true);
    assert.doesNotMatch(JSON.stringify(d),/PRIVATE_QA_NAME|01032100999|321729|Synthetic private provider text/);
    assert.equal(api.messages.length,0,'checking diagnostics never sends a message');
    assert.equal((await api.call('beginSmsMfaEnrollment',{useRecentLogin:true},api.actor)).body.success,false);
    assert.equal((await api.ok('getSmsDiagnostics',api.actor)).channels.find(c=>c.purpose==='mfa-otp').last.reason,'OVERSEAS_IP_BLOCKED');
    assert.equal(api.messages.length,1,'provider rejection is not automatically retried');
  }finally{api.close();}
});
