import assert from 'node:assert/strict';
import test from 'node:test';
import {createBrowserFixture,inspectPage} from './helpers/browser-fixture.mjs';
import {createRpcFixture} from './helpers/rpc-fixture.mjs';

test('login recovery links and mobile SMS ID lookup',async()=>{
  const api=await createRpcFixture(),qa=await createBrowserFixture({apiHandler:api.handle,pagesHeaders:true});
  const previousFetch=globalThis.fetch;
  const name='계정 찾기 검수',phone='01035200201',email='find-352@example.test';
  let sms='';
  Object.assign(api.env,{SMS_PROVIDER:'solapi',SOLAPI_API_KEY:'fake',SOLAPI_API_SECRET:'sms-qa-bounded-proof-352',SOLAPI_FROM:'01035200999'});
  globalThis.fetch=async(url,opts)=>{
    assert.equal(new URL(url).origin,'https://api.solapi.com');
    const message=JSON.parse(opts.body).messages[0];
    assert.equal(message.to,phone);
    sms=/\[(\d{6})\]/.exec(message.text)[1];
    return Response.json({groupInfo:{count:{registeredSuccess:1,registeredFailed:0,total:1}}});
  };
  try{
    await api.rpc('upsertOperatorAccount',{name,phone,accountType:'JUDGE',role:'센서리 심사위원',access:'KCR'},api.actor);
    await api.rpc('submitOperatorSignup',{name,email,phone,password:'QA_password_352'});
    const {rows}=await api.rpc('getOperatorAccountRequests',{state:'pending'},api.actor);
    await api.rpc('approveOperatorAccountRequests',{verifiedIdentity:true,ids:[rows[0].id]},api.actor);
    const p=await qa.page(320,820,{hasTouch:true});
    await p.goto(qa.origin+'/assessment/?workspace=judge');
    await p.getByRole('link',{name:'아이디 찾기',exact:true}).click();
    await p.getByLabel('이름',{exact:true}).fill(name);
    await p.getByLabel('휴대폰 번호',{exact:true}).fill(phone);
    assert.equal(await p.locator('#account-email').isVisible(),false);
    assert.equal(await p.getByRole('radio',{name:'이메일 인증'}).isDisabled(),true);
    assert.equal((await inspectPage(p)).pageOverflow,false);
    await p.getByRole('button',{name:'인증 문자 받기'}).click();
    await p.locator('#account-code').waitFor();
    assert.match(sms,/^\d{6}$/);
    await p.locator('#account-code').fill(sms);
    assert.equal(await p.locator('#account-password').isVisible(),false);
    const done=p.waitForResponse(response=>response.request().postDataJSON()?.action==='completeOperatorRecovery');
    await p.getByRole('button',{name:'아이디 확인'}).click();
    const result=await (await done).json();
    assert.equal(result.success,true,result.message);
    await p.getByText(email,{exact:true}).waitFor();
    await p.getByRole('link',{name:'비밀번호 찾기',exact:true}).click();
    await p.getByLabel('이메일 아이디',{exact:true}).waitFor();
    assert.equal(await p.getByLabel('휴대폰 번호',{exact:true}).isVisible(),true);
    assert.deepEqual(p.qaErrors,[]);assert.deepEqual(p.qaMissing,[]);
  }finally{globalThis.fetch=previousFetch;await qa.close();api.close();}
});
