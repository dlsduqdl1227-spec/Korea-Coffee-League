import test from 'node:test';
import assert from 'node:assert/strict';
import {createRpcFixture} from './helpers/rpc-fixture.mjs';
import {seedKcrStations,stationSubmission} from './helpers/kcr-station-fixture.mjs';

test('practice management isolates official and stale records and requires a scoped manager',async t=>{
  const api=await createRpcFixture();
  t.after(()=>api.close());
  const {judges,lead,stations}=await seedKcrStations(api);
  const manager=a=>({judgeToken:a.judgeToken,reviewScope:'manage',calibrationOnly:true,manageCalibration:true});
  const list=async (code='KCR')=>(await api.rpc('getReviewList',code,manager(api.actor))).practiceHistory;
  const erase=async (who,items,code='KCR')=>(await api.handle({action:'deleteCalibrationRecords',args:[code,items,manager(who)]})).json();
  for(const judge of judges){
    await api.rpc('submitScores',stationSubmission(judge,stations[0],7,true));
    await api.rpc('submitScores',stationSubmission(judge,stations[1],21));
  }
  const official=()=>api.db.prepare("SELECT * FROM scores WHERE mode='judge' ORDER BY id").all();
  const saved=official();
  assert.equal(saved.length,4);
  const first=await list();
  assert.equal(first.length,4);
  assert.ok(first.every(r=>r.revision&&!r.locked&&!r.payload_json&&!r.judgeToken));
  for(const judge of judges){
    assert.equal((await erase(judge,first)).success,false);
    const resp=await api.handle({action:'getReviewList',args:['KCR',manager(judge)]});
    assert.equal((await resp.json()).success,false);
  }
  assert.equal((await erase(lead,first,'MOB')).success,false);
  assert.equal((await erase(api.actor,[first[0],{...first[1],id:saved[0].id}])).success,false);
  assert.equal((await erase(api.actor,[first[0],first[0]])).success,false);
  api.db.prepare('UPDATE scores SET total_score=13 WHERE id=?').run(first[0].id);
  assert.equal((await erase(lead,first)).stale,true);
  assert.equal((await list()).length,4);
  const current=await list();
  const removed=await erase(lead,current.slice(0,2));
  assert.equal(removed.deleted,2,removed.message);
  assert.equal((await list()).length,2);
  assert.equal((await erase(api.actor,current.slice(2))).deleted,2);
  assert.equal((await list()).length,0);
  const {calibration}=await api.rpc('getKcrStationEvaluationState',{judgeToken:judges[0].judgeToken,directCalibration:true});
  await api.rpc('submitScores',{...stationSubmission(judges[0],{...calibration,start:1,end:2},21,true),mode:'KCR 켈리브레이션',directCalibration:true});
  assert.equal((await list()).length,2);
  assert.equal((await erase(api.actor,await list())).deleted,2);
  assert.equal((await api.rpc('getKcrStationEvaluationState',{judgeToken:judges[0].judgeToken,directCalibration:true})).calibration.firstCup,1);
  assert.deepEqual(official(),saved);
  assert.equal((await api.rpc('getRanking','KCR',api.actor,'예선')).ranking.length,2);
  api.db.prepare("INSERT INTO scores(competition_code,round,unit,mode,submitted_at,payload_json) VALUES('MOB','결선','1','judge','2027-03-01','{}'),('MOB','결선','1','켈리브레이션/팀별','2027-03-01','{}')").run();
  const mob=await list('MOB');
  assert.equal(mob.length,1);
  assert.equal((await erase(api.actor,mob,'MOB')).deleted,1);
  assert.equal(api.db.prepare("SELECT mode FROM scores WHERE competition_code='MOB'").get().mode,'judge');
});
