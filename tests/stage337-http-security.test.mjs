import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import test from 'node:test';
import {onRequest} from '../functions/api/_middleware.js';
import {onRequestGet as registration} from '../functions/api/registration.js';
import {onRequestPost} from '../functions/api/rpc.js';
import {onRequest as staticRoute} from '../functions/[[path]].js';
import {readBoundedJson} from '../lib/http-security.mjs';
import {createAllDebriefFixture} from './helpers/all-debrief-fixture.mjs';

const origin='https://kcl-qa.test';
const request=(path,options)=>new Request(origin+path,options);

test('the public KCL entry can read the official registration calendar through the deployed API route',async t=>{
  const start=Date.parse('2027-01-04T09:00:00+09:00');
  const calendar={events:[{slug:'kcr',slots:{player:{start},judge:{start}}}]};
  const upstream=t.mock.method(globalThis,'fetch',async url=>{
    assert.equal(url,'https://monthlycoffee.co.kr/api/league/registration');
    return Response.json(calendar);
  });
  const result=await onRequest({request:request('/api/registration'),next:registration});
  assert.equal(result.status,200);
  assert.deepEqual(await result.json(),calendar);
  assert.equal(result.headers.get('Cache-Control'),'no-store');
  const write=await onRequest({request:request('/api/registration',{method:'POST'}),next:registration});
  assert.equal(write.status,405);
  assert.equal(upstream.mock.callCount(),1);
});

test('configuration and repository paths never fall through to public assets',async()=>{
  for(const path of ['/.env.staging','/example/.dev.vars.local','/project/.git/config','/.svn']){
    const response=await staticRoute({request:request(path),next:()=>assert.fail('private path must not reach static assets')});
    assert.equal(response.status,404);
    assert.equal(response.headers.get('Cache-Control'),'no-store');
  }
  for(const path of ['/','/robots.txt','/sitemap.xml','/api/health']){
    const response=await staticRoute({request:request(path),next:()=>new Response('public route')});
    assert.equal(await response.text(),'public route');
  }
});

test('API routing denies foreign browser writes, unknown routes and wrong methods before handlers',async()=>{
  for(const [req,status] of [
    [request('/api/junk'),404],
    [request('/api/rpc'),405],
    [request('/api/rpc',{method:'POST',headers:{Origin:'https://other.test'}}),403],
    [request('/api/operations',{method:'POST',headers:{'Sec-Fetch-Site':'cross-site'}}),403],
    [request('/api/rpc',{method:'POST',headers:{Origin:'null'}}),403]
  ]){
    const result=await onRequest({request:req,next:()=>assert.fail('must reject before calling handlers')});
    assert.equal(result.status,status);
    assert.match(result.headers.get('Content-Type'),/^application\/json/);
    assert.equal(result.headers.get('Cache-Control'),'no-store');
    assert.equal(result.headers.get('X-Content-Type-Options'),'nosniff');
  }
  const accepted=await onRequest({request:request('/api/rpc',{method:'POST',headers:{Origin:origin,'Sec-Fetch-Site':'same-origin'}}),
    next:()=>Response.json({success:true},{headers:{'Cache-Control':'public','Access-Control-Allow-Origin':'*','Set-Cookie':'qa=only; Secure; HttpOnly'}})});
  assert.equal(accepted.status,200);
  assert.equal(accepted.headers.get('Cache-Control'),'no-store');
  assert.equal(accepted.headers.get('Access-Control-Allow-Origin'),null);
  assert.match(accepted.headers.get('Set-Cookie'),/HttpOnly/);
  const icon=await onRequest({request:request('/api/site-icon'),next:()=>new Response(null,{status:304,headers:{'Cache-Control':'public, max-age=60',ETag:'"fixture"'}})});
  assert.equal(icon.status,304);
  assert.equal(icon.headers.get('Cache-Control'),'public, max-age=60');
  assert.equal(icon.headers.get('ETag'),'"fixture"');
});

test('the real byte limit applies without Content-Length and accepts split Korean UTF-8',async()=>{
  const text=JSON.stringify({value:'평가'});
  const bytes=new TextEncoder().encode(text);
  const chunks=new ReadableStream({start(stream){for(const byte of bytes)stream.enqueue(Uint8Array.of(byte));stream.close();}});
  assert.deepEqual(await readBoundedJson(request('/api/rpc',{method:'POST',body:chunks,duplex:'half'}),bytes.length),{ok:true,value:{value:'평가'}});
  assert.deepEqual(await readBoundedJson(request('/api/rpc',{method:'POST',body:text}),bytes.length-1),{ok:false,status:413});
  assert.deepEqual(await readBoundedJson(request('/api/rpc',{method:'POST',body:'{'}),50),{ok:false,status:400});
});

test('malformed or unknown RPC actions never touch the database or echo raw identifiers',async()=>{
  let calls=0;
  const env={DB:{prepare(){calls++;throw new Error('unexpected database access');}}};
  for(const body of ['null','[]','{"action":12}','{"action":"unused-qa-action"}','{"action":"constructor"}']){
    const result=await onRequestPost({request:request('/api/rpc',{method:'POST',body}),env});
    assert.equal(result.status,400);
    assert.doesNotMatch(await result.text(),/unused-qa-action|constructor/);
  }
  const oversized=await onRequestPost({request:request('/api/rpc',{method:'POST',body:'x'.repeat(8*1024*1024+1)}),env});
  assert.equal(oversized.status,413);
  assert.equal(calls,0);
});

test('only the newest debrief code is valid and concurrent confirmation consumes it once',async()=>{
  const api=await createAllDebriefFixture();
  try{
    const {code,name,phone}=api.cases.find(item=>item.code==='MOB');
    api.db.prepare('UPDATE competitions SET debriefing=1 WHERE code=?').run(code);
    const insert=api.db.prepare('INSERT INTO otps(competition_code,name,phone,otp,expires_at) VALUES(?,?,?,?,?)');
    insert.run(code,name,phone,'501501','2099-01-01T00:00:00Z');
    insert.run(code,name,phone,'502502','2099-01-01T00:00:00Z');
    const verify=otp=>api.handle({action:'verifyOTP',args:[name,phone,code,otp]}).then(r=>r.json());
    assert.equal((await verify('501501')).success,false);
    const sameCode=await Promise.all([verify('502502'),verify('502502')]);
    assert.equal(sameCode.filter(item=>item.success).length,1);
    assert.equal((await verify('501501')).success,false);
    assert.equal((await verify('502502')).success,false);
    assert.equal(api.db.prepare("SELECT COUNT(*) n FROM sessions WHERE kind='debrief'").get().n,1);
  }finally{api.close();}
});

test('committed spreadsheet and font files match their pinned release digests',()=>{
  const result=execFileSync(process.execPath,['scripts/sync-web-vendor.mjs','--check'],{encoding:'utf8'});
  assert.match(result,/Verified 4 pinned browser assets/);
});
