import assert from 'node:assert/strict';
import test from 'node:test';
import {createRpcFixture} from './helpers/rpc-fixture.mjs';
import {solidPng,appearanceGet} from './helpers/site-appearance-fixture.mjs';

test('public appearance is isolated from operations; only authorized people can change text or the icon',async()=>{
  const api=await createRpcFixture();
  const call=async(action,input,actor)=>await (await api.handle({action,args:[input,actor]})).json();
  const read=(path,headers)=>appearanceGet(api.env)(new Request('https://qa.test'+path,{headers}));
  try{
    const user={name:'합성 일반 관리자',phone:'01090003330'},team={name:'합성 팀장',phone:'01090003331'};
    await api.rpc('upsertOperatorAccount',{...user,accountType:'ADMIN',access:'ALL',role:'관리자'},api.actor);
    await api.rpc('upsertOperatorAccount',{...team,accountType:'TEAMLEAD',access:'KCR',role:'대회팀장'},api.actor);
    const ordinary={judgeToken:crypto.randomUUID()};
    api.db.prepare("INSERT INTO sessions(token,kind,payload_json,expires_at,created_at) VALUES(?,'admin',?,?,?)")
      .run(ordinary.judgeToken,JSON.stringify(user),new Date(Date.now()+60000).toISOString(),new Date().toISOString());
    const teamSession=await api.rpc('judgeLogin',team.name,team.phone,'');
    const operations=()=>['competitions','participants','scores','operators'].map(table=>JSON.stringify(api.db.prepare('SELECT * FROM '+table+' ORDER BY id').all()));
    const before=operations();
    const initial=await read('/api/site-icon');
    assert.equal(initial.status,302);assert.equal(initial.headers.get('location'),'/assets/kcl-tab-icon.svg');
    assert.deepEqual(await (await read('/api/site-copy?target=home')).json(),{title:'',description:''});
    const png=solidPng(),encoded=png.toString('base64');
    for(const actor of [null,teamSession]){
      assert.equal((await call('getSiteAppearance',{target:'home'},actor)).success,false);
      assert.equal((await call('saveSiteIcon',{png:encoded,revision:''},actor)).success,false);
      assert.equal((await call('saveSiteCopy',{target:'home',title:'테스트',description:'',revision:''},actor)).success,false);
    }
    const meta=await call('getSiteAppearance',{target:'home'},ordinary);
    assert.equal(meta.success,true);assert.equal(meta.canEditCopy,false);assert.equal(meta.copy,null);
    assert.equal((await call('saveSiteCopy',{target:'home',title:'테스트',description:'',revision:''},ordinary)).success,false);
    const inline={inline:true,target:'home',title:'',description:'',home:{brand:'KCL',MOCLogo:encoded},revision:''};
    for(const actor of [null,teamSession]){
      assert.equal((await call('saveSiteCopy',inline,actor)).success,false);
    }
    assert.equal((await call('saveSiteCopy',{...inline,target:'KCR'},ordinary)).success,false);
    for(const home of [{href:'url'},{brand:' '},{admin:'a'.repeat(17)},{KCRLogo:'http://example.com'}]){
      assert.equal((await call('saveSiteCopy',{...inline,home},ordinary)).success,false);
    }
    const changed=await call('saveSiteCopy',inline,ordinary);
    assert.equal(changed.success,true);
    assert.equal((await call('saveSiteCopy',inline,ordinary)).code,'APPEARANCE_CHANGED');
    const updated=await api.rpc('saveSiteCopy',{target:'home',title:'제목',description:'',revision:changed.copy.revision},api.actor);
    assert.deepEqual((await (await read('/api/site-copy?target=home')).json()).home,inline.home);
    assert.equal((await call('saveSiteCopy',{...inline,home:{},revision:updated.copy.revision},ordinary)).success,true);
    for(const png of ['not-an-image',solidPng([1,2,3,255],32).toString('base64')]){
      assert.equal((await call('saveSiteIcon',{png,revision:''},ordinary)).success,false);
    }
    const saved=await api.rpc('saveSiteIcon',{png:encoded,revision:''},ordinary);
    assert.equal(saved.icon.custom,true);
    const result=await read('/api/site-icon');
    assert.equal(result.headers.get('content-type'),'image/png');
    assert.equal(result.headers.get('x-content-type-options'),'nosniff');
    assert.deepEqual(Buffer.from(await result.arrayBuffer()),png);
    assert.equal((await read('/api/site-icon',{'If-None-Match':result.headers.get('etag')})).status,304);
    const replacement=await api.rpc('saveSiteIcon',{png:solidPng([177,62,44,255]).toString('base64'),revision:saved.icon.revision},api.actor);
    assert.equal((await call('saveSiteIcon',{remove:true,revision:saved.icon.revision},ordinary)).code,'APPEARANCE_CHANGED');
    assert.equal((await api.rpc('saveSiteIcon',{remove:true,revision:replacement.icon.revision},ordinary)).icon.custom,false);
    assert.equal((await read('/api/site-icon')).status,302);
    const home=await api.rpc('saveSiteCopy',{target:'home',title:'대회 안내',description:'심사 메뉴를 선택해주세요.',revision:''},api.actor);
    await api.rpc('saveSiteCopy',{target:'KCR',title:'KCR 특별 안내',description:'심사위원 안내 문구',revision:''},api.actor);
    assert.deepEqual(await (await read('/api/site-copy?target=home')).json(),{title:'대회 안내',description:'심사 메뉴를 선택해주세요.'});
    const scoped=await read('/api/site-copy?target=KCR');
    assert.equal(scoped.headers.get('cache-control'),'no-store');
    assert.deepEqual(await scoped.json(),{title:'KCR 특별 안내',description:'심사위원 안내 문구'});
    assert.deepEqual(await (await read('/api/site-copy?target=IKRC')).json(),{title:'',description:''});
    assert.equal((await read('/api/site-copy?target=unknown')).status,400);
    assert.equal((await call('saveSiteCopy',{target:'home',title:'틀린 수정',description:'',revision:''},api.actor)).code,'APPEARANCE_CHANGED');
    await api.rpc('saveSiteCopy',{target:'home',title:'',description:'',revision:home.copy.revision},api.actor);
    assert.deepEqual(await (await read('/api/site-copy?target=home')).json(),{title:'',description:''});
    assert.deepEqual(operations(),before);
    const audit=await api.rpc('getAccountSecurityEvents',api.actor);
    assert.ok(audit.events.some(event=>event.action==='SITE_ICON_CHANGED'));
    assert.ok(audit.events.some(event=>event.action==='SITE_COPY_CHANGED'));
  }finally{api.close();}
});
