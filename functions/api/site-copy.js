import {readSiteCopy,siteCopyScope} from '../../lib/site-appearance.mjs';

export async function onRequestGet({request,env}){
  const scope=siteCopyScope(new URL(request.url).searchParams.get('target'));
  const headers={'Content-Type':'application/json; charset=utf-8','X-Content-Type-Options':'nosniff','Cache-Control':'no-store'};
  if(!scope)return new Response('{}',{status:400,headers});
  try{
    const {title,description,home}=await readSiteCopy(env.DB,scope);
    return new Response(JSON.stringify({title,description,home}),{headers});
  }catch{return new Response('{}',{headers});}
}
