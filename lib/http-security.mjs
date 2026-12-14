const LOOPBACK=new Set(['localhost','127.0.0.1','[::1]']);

export function isTrustedRequestOrigin(request){
  if(!request)return true;
  if(request.headers.get('Sec-Fetch-Site')==='cross-site')return false;
  const origin=request.headers.get('Origin');
  // Machine clients lack browser metadata and must still pass API auth.
  if(origin===null)return true;
  try{
    const source=new URL(origin),target=new URL(request.url);
    if(source.origin!==origin||!['http:','https:'].includes(source.protocol))return false;
    return source.origin===target.origin||LOOPBACK.has(source.hostname)&&LOOPBACK.has(target.hostname);
  }catch{return false;}
}

export async function readBoundedJson(request,maxBytes){
  const length=request.headers.get('Content-Length');
  if(length!==null&&/^\d+$/.test(length)&&Number(length)>maxBytes)return {ok:false,status:413};
  if(!request.body)return {ok:false,status:400};
  const reader=request.body.getReader();
  const decoder=new TextDecoder('utf-8',{fatal:true});
  let bytes=0,text='';
  try{
    for(;;){
      const {value,done}=await reader.read();
      if(done)break;
      bytes+=value.byteLength;
      if(bytes>maxBytes){
        void reader.cancel().catch(()=>{});
        return {ok:false,status:413};
      }
      text+=decoder.decode(value,{stream:true});
    }
    return {ok:true,value:JSON.parse(text+decoder.decode())};
  }catch{
    void reader.cancel().catch(()=>{});
    return {ok:false,status:400};
  }finally{reader.releaseLock();}
}
