// KCL: block sensitive / probing paths with a real 404.
// Everything else falls through to the normal Pages static/SPA handling.
const PRIVATE_SEGMENT=/^(?:\.(?:git|svn|hg)$|\.(?:env|dev\.vars)(?:\.|$))/i;
function blockedStaticPath(pathname){
  let path;
  try{path=decodeURIComponent(pathname).replaceAll('\\','/');}catch{return true;}
  if(path==='/.well-known/security.txt')return false;
  return path.toLowerCase().startsWith('/.well-known/')||path.split('/').some(segment=>PRIVATE_SEGMENT.test(segment));
}
export async function onRequest(context) {
  const { request } = context;
  const url = new URL(request.url);
  const pathname = url.pathname;
  if (pathname === '/api' || pathname.startsWith('/api/')) return context.next();
  if (!blockedStaticPath(pathname)) return context.next();
  return new Response('Not Found\n', {
    status: 404,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
