import {createMfaFixture} from './mfa-fixture.mjs';
// Synthetic SMS transport only. Never contact SOLAPI or send to real phones.
export async function createSmsFixture(options={}){
  const api=await createMfaFixture(options),original=globalThis.fetch,messages=[],checks=[];let mode='accepted';
  Object.assign(api.env,{SMS_PROVIDER:'solapi',SOLAPI_API_KEY:'synthetic-qa-key',SOLAPI_API_SECRET:'synthetic-qa-secret',SOLAPI_FROM:'01000000001'});
  globalThis.fetch=async(url,init)=>{
    if(init.redirect!=='manual')throw new Error('Pages compatibility date requires manual mode; HMAC must not follow redirects.');
    if(init.method==='GET'&&['https://api.solapi.com/senderid/v1/numbers/active','https://api.solapi.com/cash/v1/balance'].includes(url)){
      checks.push(url);
      if(mode==='inactive')return Response.json({errorCode:'InactiveApiKey',errorMessage:'Synthetic private provider text'}, {status:400});
      if(mode==='signature-mismatch')return Response.json({errorCode:'SignatureDoesNotMatch',errorMessage:'Synthetic private provider text'}, {status:400});
      if(mode==='overseas')return Response.json({errorCode:'OverseasAccessBlocked',errorMessage:'Synthetic private provider text'}, {status:403});
      return Response.json(url.endsWith('/active')?[{phoneNumber:'01000000001',status:'ACTIVE'}]:{balance:1000,point:0});
    }
    if(url!=='https://api.solapi.com/messages/v4/send-many/detail')throw new Error('External network is forbidden in this fixture');
    const body=JSON.parse(init.body);messages.push(...body.messages);
    if(mode==='network-error')throw new Error('Synthetic timeout');
    if(mode==='unknown-2xx')return Response.json({});
    if(mode==='redirect')return new Response(null,{status:302,headers:{Location:'https://not-a-valid-sms-host.example/'}});
    if(mode==='inactive')return Response.json({errorCode:'InactiveApiKey',errorMessage:'Synthetic private provider text '+body.messages[0].text},{status:400});
    if(mode==='signature-mismatch')return Response.json({errorCode:'SignatureDoesNotMatch',errorMessage:'Synthetic private provider text '+body.messages[0].text},{status:400});
    if(mode==='overseas')return Response.json({errorCode:'OverseasAccessBlocked',errorMessage:'Synthetic private provider text '+body.messages[0].text},{status:403});
    return Response.json(mode==='rejected'?{failedMessageList:[{statusCode:'FAKE_REJECTED'}]}:{groupInfo:{count:{registeredSuccess:1,registeredFailed:0}}});
  };
  return {...api,messages,checks,lastCode:()=>messages.at(-1)?.text.match(/\[(\d{6})\]/)?.[1],setMode:value=>{mode=value;},close:()=>{globalThis.fetch=original;api.close();}};
}
