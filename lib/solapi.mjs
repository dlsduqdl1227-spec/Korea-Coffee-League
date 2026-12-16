const ROOT='https://api.solapi.com';
const SEND_PATH='/messages/v4/send-many/detail';
const SENDER_PATH='/senderid/v1/numbers/active';
const BALANCE_PATH='/cash/v1/balance';
const clean=value=>String(value??'').trim();

export function normalizeSmsNumber(value){
  const digits=clean(value).replace(/\D/g,'');
  const korean=/^(?:00)?82(0?[1-9]\d{7,10})$/.exec(digits)?.[1];
  if(!korean)return digits;
  return /^(?:0|1[568]\d{6}$)/.test(korean)?korean:'0'+korean;
}

export function smsSettings(env){
  const provider=(clean(env.SMS_PROVIDER)||clean(env.KCL_SMS_PROVIDER)).toLowerCase();
  const key=clean(env.SOLAPI_API_KEY),secret=clean(env.SOLAPI_API_SECRET);
  const from=normalizeSmsNumber(clean(env.SOLAPI_FROM)||env.SMS_FROM);
  return {provider,key,secret,from,ready:provider==='solapi'&&!!key&&!!secret&&/^(?:0\d{8,10}|1[568]\d{6})$/.test(from)};
}

export const SMS_DIAGNOSTIC_MESSAGES=Object.freeze({
  CONFIG:'KCL 운영 환경에서 SOLAPI 키·시크릿·발신번호 설정을 확인해주세요.',
  KEY_INACTIVE:'SOLAPI 발송 키가 비활성 상태입니다. 사용 가능한 발송 키로 연결을 갱신해야 합니다.',
  API_AUTH:'SOLAPI가 API 인증을 거부했습니다. 발송 키와 시크릿이 같은 쌍인지 확인해주세요.',
  OVERSEAS_IP_BLOCKED:'SOLAPI가 해외 서버에서의 API 요청을 차단했습니다. SOLAPI에 허용된 발송 환경을 확인해주세요.',
  IP_RESTRICTED:'SOLAPI가 서버 IP를 허용하지 않았습니다. 발송 키의 고정 발신 IP 설정을 확인해주세요.',
  ACCESS_DENIED:'SOLAPI에서 요청 권한을 허용하지 않았습니다. API 키의 기능별 권한을 확인해주세요.',
  SENDER:'SOLAPI에서 KCL 발신번호를 사용할 수 없습니다. 등록·활성 상태를 확인해주세요.',
  RECIPIENT:'문자를 받을 휴대폰 번호 형식 또는 수신 상태를 확인해주세요.',
  BALANCE:'SOLAPI 문자 발송 잔액이 부족하거나 차감에 실패했습니다.',
  LIMIT:'SOLAPI 발송 한도 또는 요청 제한에 도달했습니다. 발송 한도를 확인해주세요.',
  MESSAGE:'SOLAPI에서 문자 형식 또는 내용을 거부했습니다.',
  REJECTED:'SOLAPI에서 발송을 거부했습니다. 발송 내역과 계정 상태를 확인해주세요.',
  UNCONFIRMED:'SOLAPI의 접수 결과를 확인하지 못했습니다. 중복 발송을 막기 위해 자동으로 재시도하지 않습니다.',
  NETWORK:'SOLAPI에 연결하지 못했거나 응답 시간이 초과됐습니다. 자동으로 다시 발송하지 않습니다.',
  DEV:'운영 문자 제공업체가 설정되지 않아 실제 문자를 보내지 않았습니다.',
  LEGACY:'이전 발송 실패에는 원인이 기록되지 않았습니다. 연결을 확인하거나 본인 번호로 한 번만 테스트해주세요.',
});

async function requestSolapi(settings,path,body){
  const date=new Date().toISOString().replace(/\.\d{3}Z$/,'Z');
  const hex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
  const salt=hex(crypto.getRandomValues(new Uint8Array(16)));
  const enc=new TextEncoder();
  const key=await crypto.subtle.importKey('raw',enc.encode(settings.secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const signature=hex(new Uint8Array(await crypto.subtle.sign('HMAC',key,enc.encode(date+salt))));
  const headers={'Authorization':`HMAC-SHA256 apiKey=${settings.key}, date=${date}, salt=${salt}, signature=${signature}`,'Content-Type':'application/json'};
  // Pages uses a 2025 compatibility date. `redirect: 'error'` there fails
  // before sending the request. Manual mode protects the HMAC in that runtime.
  const response=await fetch(ROOT+path,{method:body?'POST':'GET',headers,...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(9000),redirect:'manual'});
  let payload=null;
  try{payload=await response.json();}catch{}
  return {httpStatus:response.status,ok:response.ok,payload};
}

function responseIssue(httpStatus,payload){
  const entry=Array.isArray(payload?.failedMessageList)?payload.failedMessageList[0]:null;
  const code=clean(payload?.errorCode),statusCode=clean(entry?.statusCode);
  // Provider text is inspected in memory only. Never log, echo or store it.
  const detail=[code,payload?.errorMessage,payload?.message,entry?.statusMessage].filter(v=>typeof v==='string').join(' ').slice(0,1200);
  if(code==='InactiveApiKey'||/비활성.*(?:키|Key)|(?:키|Key).*비활성/i.test(detail))return 'KEY_INACTIVE';
  if((code||clean(payload?.code))==='OverseasAccessBlocked')return 'OVERSEAS_IP_BLOCKED';
  if(/IP.?NotAllowed|InvalidIp|허용.?IP|지정한 IP|허용되지 않은 IP|IP 주소.*제한/i.test(detail))return 'IP_RESTRICTED';
  if(httpStatus===401||/InvalidApiKey|InvalidSignature|ExpiredApiKey|SignatureMismatch|SignatureDoesNotMatch/i.test(code))return 'API_AUTH';
  if(['1030','2025','2230'].includes(statusCode)||/NotEnough(?:Balance|Cash|Point)|Insufficient(?:Balance|Funds)|잔액\s*(?:부족|차감 실패)/i.test(detail))return 'BALANCE';
  if(httpStatus===429||/QuotaExceeded|TooManyRequests|발송\s*한도/i.test(detail))return 'LIMIT';
  if(['1060','1062','2062','3013'].includes(statusCode)||/InvalidSender|UnregisteredSender|발신번호/i.test(detail))return 'SENDER';
  if(['1061','1065','2061','2065','3010','3032'].includes(statusCode)||/InvalidRecipient|수신번호|수신거부/.test(detail))return 'RECIPIENT';
  if(httpStatus===403||/PermissionDenied|InsufficientScope|권한.*없/i.test(detail))return 'ACCESS_DENIED';
  if(['1011','1025','1027','1028','1029','1031'].includes(statusCode))return 'MESSAGE';
  return 'REJECTED';
}

function result(state,reason='',httpStatus=null){
  return {success:state==='ACCEPTED',provider:'solapi',state,reason,httpStatus,message:SMS_DIAGNOSTIC_MESSAGES[reason]||''};
}

export async function submitSolapiMessage(env,recipient,text){
  const settings=smsSettings(env),to=normalizeSmsNumber(recipient);
  if(!settings.ready)return result('NOT_SENT','CONFIG');
  if(!/^01\d{8,9}$/.test(to))return result('NOT_SENT','RECIPIENT');
  if(!clean(text)||new TextEncoder().encode(text).length>2000)return result('NOT_SENT','MESSAGE');
  try{
    const {httpStatus,ok,payload}=await requestSolapi(settings,SEND_PATH,{messages:[{to,from:settings.from,text,autoTypeDetect:true}]});
    if(httpStatus>=500||httpStatus===408||httpStatus>=300&&httpStatus<400)return result('UNKNOWN','UNCONFIRMED',httpStatus);
    const failed=Array.isArray(payload?.failedMessageList)&&payload.failedMessageList.length>0;
    const counts=payload?.groupInfo?.count;
    if(!ok||failed||Number(counts?.registeredFailed)>0||payload?.errorCode)return result('REJECTED',responseIssue(httpStatus,payload),httpStatus);
    // This API sends one message per request. A 2xx response with no positive
    // per-message acknowledgement is not evidence that SOLAPI accepted it.
    if(Number(counts?.registeredSuccess)===1||Array.isArray(payload?.messageList)&&payload.messageList.some(row=>['2000','3000','4000'].includes(clean(row?.statusCode))))return result('ACCEPTED','',httpStatus);
    return result('UNKNOWN','UNCONFIRMED',httpStatus);
  }catch{return result('UNKNOWN','NETWORK');}
}

export async function inspectSolapiConnection(env){
  const settings=smsSettings(env);
  if(!settings.ready)return {sender:'CONFIG',balance:'CONFIG',responses:{}};
  async function read(path,interpret){
    try{
      const {httpStatus,ok,payload}=await requestSolapi(settings,path);
      const errorCode=clean(payload?.errorCode||payload?.code);
      // Only the admin can see a short machine identifier, never a provider
      // message, request header, account number or credential.
      const providerCode=!ok&&/^[A-Za-z][A-Za-z_]{2,45}$/.test(errorCode)&&errorCode!==settings.key&&errorCode!==settings.secret?errorCode:'';
      const reason=httpStatus>=500||httpStatus===408||httpStatus>=300&&httpStatus<400?'UNCONFIRMED':!ok||payload?.errorCode?responseIssue(httpStatus,payload):interpret(payload);
      return {reason,httpStatus,providerCode};
    }catch{return {reason:'NETWORK',httpStatus:null,providerCode:''};}
  }
  const [sender,balance]=await Promise.all([
    read(SENDER_PATH,payload=>Array.isArray(payload)?(payload.some(row=>row?.status==='ACTIVE'&&normalizeSmsNumber(row.phoneNumber)===settings.from)?'ACTIVE':'SENDER'):'UNCONFIRMED'),
    read(BALANCE_PATH,payload=>typeof payload?.balance==='number'?(payload.balance+Math.max(0,Number(payload.point)||0)>0?'BALANCE_PRESENT':'BALANCE'):'UNCONFIRMED')
  ]);
  return {sender:sender.reason,balance:balance.reason,responses:{sender:{httpStatus:sender.httpStatus,providerCode:sender.providerCode},balance:{httpStatus:balance.httpStatus,providerCode:balance.providerCode}}};
}
