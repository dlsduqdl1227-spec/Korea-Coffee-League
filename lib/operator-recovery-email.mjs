const clean = value => typeof value === 'string' ? value.trim() : '';

export function operatorRecoveryEmailSettings(env) {
  const apiKey = clean(env.KCL_RECOVERY_RESEND_API_KEY);
  const from = clean(env.KCL_RECOVERY_EMAIL_FROM);
  return {apiKey,from,ready:!!apiKey && /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(from)};
}

export async function sendOperatorRecoveryEmail(settings,to,code,token) {
  if(!settings.ready)return {success:false};
  try{
    const response=await fetch('https://api.resend.com/emails',{
      method:'POST',
      headers:{Authorization:'Bearer '+settings.apiKey,'Content-Type':'application/json','Idempotency-Key':'kcl-account-'+token},
      signal:AbortSignal.timeout(7000),
      body:JSON.stringify({from:'KCL <'+settings.from+'>',to:[to],subject:'[KCL] 계정 인증번호',
        text:'인증번호: ['+code+']\n5분 안에 입력해주세요. 요청하지 않았다면 이 메일을 무시하세요.'})
    });
    const data=await response.json();
    return {success:response.ok&&typeof data?.id==='string'&&!!data.id};
  }catch{
    // Do not expose provider payloads, recipient, or code.
    return {success:false};
  }
}
