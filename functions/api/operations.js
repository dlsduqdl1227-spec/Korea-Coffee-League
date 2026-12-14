import {RELEASE_INFO} from '../../lib/release-info.mjs';
import {verifyOperationsToken} from '../../lib/ops-auth.mjs';
import {readBoundedJson} from '../../lib/http-security.mjs';
import {runCompetitionAudit} from './rpc.js';
const headers={'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
export async function onRequestPost({request,env}){
  const token=/^Bearer ([A-Za-z0-9_.-]+)$/.exec(request.headers.get('Authorization')||'')?.[1];
  let stage='token_format';
  if(!await verifyOperationsToken(token,{onReject:code=>{stage=code;}}))return new Response(JSON.stringify({success:false,error:'unauthorized',stage}),{status:401,headers});
  const parsed=await readBoundedJson(request,1024);
  if(!parsed.ok)return new Response(JSON.stringify({success:false,error:parsed.status===413?'request_too_large':'invalid_request'}),{status:parsed.status,headers});
  const body=parsed.value;
  if(!['KBC','KTCC','MOC','MOB','KCR','IKRC','KCAC'].includes(body?.competition))return new Response(JSON.stringify({success:false,error:'invalid_competition'}),{status:400,headers});
  try{
    const audit=await runCompetitionAudit(env,body.competition);
    // The requested one-time MOC registration is verified without exporting
    // participant identities or giving automation any write capability.
    let registrationReady=true;
    if(body.competition==='MOC'){
      const receipt=await env.DB.prepare("SELECT setting_value FROM system_settings WHERE setting_key='moc_final_participants_20261113_v1'").first();
      try{registrationReady=JSON.parse(receipt?.setting_value||'{}').status==='applied';}catch{registrationReady=false;}
    }
    if(body.competition==='KBC'){
      const receipt=await env.DB.prepare("SELECT setting_value FROM system_settings WHERE setting_key='kbc_final_order_20261113_reverse_v1'").first();
      try{registrationReady=JSON.parse(receipt?.setting_value||'{}').status==='applied';}catch{registrationReady=false;}
    }
    // Machine access reveals a health flag only. No counts, rounds, issues,
    // identities, score records or private metadata leave this endpoint.
    return new Response(JSON.stringify({success:true,release:RELEASE_INFO,healthy:audit.status==='ok'&&registrationReady}),{headers});
  }
  catch{return new Response(JSON.stringify({success:false,error:'audit_unavailable',release:RELEASE_INFO}),{status:503,headers});}
}
