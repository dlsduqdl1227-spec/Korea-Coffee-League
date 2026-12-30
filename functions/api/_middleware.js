import {isTrustedRequestOrigin} from '../../lib/http-security.mjs';

const ROUTES=new Map([
  ['/api/health',['GET']],
  ['/api/registration',['GET']],
  ['/api/rpc',['POST','OPTIONS']],
  ['/api/operations',['POST']],
  ['/api/deployment-readiness',['GET']],
  ['/api/site-copy',['GET']],
  ['/api/site-icon',['GET']]
]);
const PRIVATE_HEADERS={
  'Cache-Control':'no-store',
  'X-Content-Type-Options':'nosniff',
  'X-Frame-Options':'DENY',
  'Referrer-Policy':'no-referrer',
  'X-Robots-Tag':'noindex, noarchive'
};
function reject(status,error,extra={}){
  return Response.json({success:false,error},{status,headers:{...PRIVATE_HEADERS,...extra}});
}
export async function onRequest({request,next}){
  const {pathname,origin}=new URL(request.url),methods=ROUTES.get(pathname);
  if(!methods)return reject(404,'not_found');
  if(!methods.includes(request.method))return reject(405,'method_not_allowed',{Allow:methods.join(', ')});
  if(request.method!=='GET'&&!isTrustedRequestOrigin(request))return reject(403,'forbidden_origin');
  // November's one-time corrections are retired. Only authenticated
  // management routes may write scores or assignments now.
  if(request.headers.has('X-KCL-Correction'))return reject(410,'retired_operation');
  const original=await next(),response=new Response(original.body,original);
  for(const [name,value] of Object.entries(PRIVATE_HEADERS)){
    if(name==='Cache-Control'&&pathname==='/api/site-icon'&&response.headers.has(name))continue;
    response.headers.set(name,value);
  }
  const allowed=response.headers.get('Access-Control-Allow-Origin');
  if(allowed!==origin&&!(allowed&&allowed===request.headers.get('Origin')&&isTrustedRequestOrigin(request))){
    response.headers.delete('Access-Control-Allow-Origin');
    response.headers.delete('Access-Control-Allow-Credentials');
  }
  return response;
}

