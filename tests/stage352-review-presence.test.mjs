import assert from 'node:assert/strict';
import test from 'node:test';
import {createRpcFixture} from './helpers/rpc-fixture.mjs';
import {seedRoundRankings, competitionCodes, roundsFor} from './helpers/round-ranking-fixture.mjs';

test('review activity is temporary, scoped, and never changes submitted scores or their ranking',async()=>{
  const api=await createRpcFixture();
  try {
    await seedRoundRankings(api,{review:false});
    await api.rpc('upsertOperatorAccount',{name:'검수 상태 팀장 QA',phone:'01035201100',role:'대회팀장',accountType:'TEAMLEAD',access:'MOC'},api.actor);
    await api.rpc('upsertOperatorAccount',{name:'검수 상태 심사 QA',phone:'01035201200',role:'센서리심사위원',accountType:'JUDGE',access:'MOC'},api.actor);
    const lead=await api.rpc('judgeLogin','검수 상태 팀장 QA','01035201100');
    const judge=await api.rpc('judgeLogin','검수 상태 심사 QA','01035201200');
    const admin={...api.actor,reviewScope:'manage'},manager={...lead,reviewScope:'manage'};
    const get=(competitionCode,round,actor=admin)=>api.rpc('getActiveReviewPresence',{competitionCode,round},actor).then(r=>r.active.map(item=>item.id));
    const set=(action,scope,lease,actor=admin)=>api.rpc('setReviewPresence',{...scope,action,lease},actor);
    const probe=(action,request,actor)=>api.handle({action,args:[request,actor]}).then(r=>r.json());
    const before=api.db.prepare('SELECT * FROM scores ORDER BY id').all();
    for(const code of competitionCodes)for(const round of roundsFor(code)){
      const score=before.find(row=>row.competition_code===code&&row.round===round),lease=crypto.randomUUID();
      const scope={competitionCode:code,round,rows:[score.id]};
      assert.deepEqual(await get(code,round),[]);
      assert.equal((await set('open',scope,lease)).active,true);
      assert.deepEqual(await get(code,round),[score.id]);
      assert.equal((await api.rpc('getRanking',code,admin,round)).ranking.length,1);
      assert.equal((await set('renew',scope,lease)).active,true);
      await set('close',scope,lease);
      assert.deepEqual(await get(code,round),[]);
      assert.equal((await set('renew',scope,lease)).active,false);
    }

    const score=before.find(row=>row.competition_code==='MOC'&&row.round==='결선');
    const scope={competitionCode:'MOC',round:'결선',rows:[score.id]},first=crypto.randomUUID(),second=crypto.randomUUID(),late=crypto.randomUUID();
    assert.equal((await probe('getActiveReviewPresence',scope,judge)).success,false);
    assert.equal((await probe('getActiveReviewPresence',{...scope,competitionCode:'KBC'},manager)).success,false);
    assert.equal((await probe('setReviewPresence',{...scope,action:'open',lease:late},judge)).success,false);
    assert.equal((await probe('setReviewPresence',{...scope,round:'본선',action:'open',lease:late},manager)).success,false);
    assert.equal((await probe('setReviewPresence',{...scope,competitionCode:'KBC',action:'open',lease:late},admin)).success,false);
    await set('close',scope,late,manager);
    assert.equal((await set('open',scope,late,manager)).active,false,'a delayed open cannot revive a closed editor');
    await set('open',scope,first,manager);await set('open',scope,second,admin);
    await set('close',scope,first,manager);
    await set('close',scope,second,manager);
    assert.deepEqual(await get('MOC','결선',manager),[score.id],'one reviewer cannot dismiss another active editor');
    assert.deepEqual(await get('MOC','본선',manager),[]);
    assert.deepEqual(await get('KBC','결선'),[]);
    const notice=await api.rpc('getActiveReviewPresence',scope,manager);
    assert.deepEqual(Object.keys(notice.active[0]).sort(),['id','remainingMs']);
    assert.ok(notice.active[0].remainingMs>0&&notice.active[0].remainingMs<=55000);
    api.db.prepare("UPDATE sessions SET expires_at='2000-01-01T00:00:00.000Z' WHERE kind='REVIEW_PRESENCE_V1:MOC:결선'").run();
    assert.deepEqual(await get('MOC','결선',manager),[],'a disconnected browser expires without closing');
    assert.equal((await set('renew',scope,second,admin)).active,false);
    assert.deepEqual(api.db.prepare('SELECT * FROM scores ORDER BY id').all(),before);
  }finally{api.close();}
});
