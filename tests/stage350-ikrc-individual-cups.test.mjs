import assert from 'node:assert/strict';
import test from 'node:test';
import {createRpcFixture} from './helpers/rpc-fixture.mjs';

test('IKRC uses explicitly chosen blind cups in that order and leaves other rounds and saved scores untouched',async()=>{
  const api=await createRpcFixture();
  const rpc=(action,...args)=>api.handle({action,args}).then(r=>r.json());
  try{
    await api.rpc('updateCompetitionAdminSettings',{code:'IKRC',currentRound:'결선',isActive:true},api.actor);
    const start=(await api.rpc('getConfig')).configs.find(c=>c.code==='IKRC');
    const previous=start.optionSettings.ikrcStations.byRound.결선;
    const before=api.db.prepare('SELECT * FROM scores ORDER BY id').all();
    const stations=[{...previous[0],cupNumbers:['A-17','2','A-94']}];
    assert.equal((await rpc('saveIkrcStationSettings',{editRound:'결선',previousStations:previous,stations:[{...stations[0],cupNumbers:['A-17','17']}]},api.actor)).success,false);
    assert.equal((await rpc('saveIkrcStationSettings',{editRound:'결선',previousStations:previous,stations:[{...stations[0],cupNumbers:['B-17']}]},api.actor)).success,false);
    await api.rpc('saveIkrcStationSettings',{editRound:'결선',previousStations:previous,stations},api.actor);
    const active=(await api.rpc('getConfig')).configs.find(c=>c.code==='IKRC');
    assert.deepEqual(active.optionSettings.ikrcStations.byRound.예선,start.optionSettings.ikrcStations.byRound.예선);
    assert.deepEqual(active.optionSettings.ikrcStations.byRound.결선[0].cupNumbers,['17','2','94']);
    const expected=['A-17','A-2','A-94'];
    const cut=await api.rpc('getStationCupParticipants','IKRC','결선',api.actor);
    assert.deepEqual(cut.stations[0].cups.map(cup=>cup.unit),expected);
    const blind=await api.rpc('getIkrcBlindAssignments',api.actor);
    assert.deepEqual(blind.units.map(cup=>cup.unit),expected);
    const scores=units=>({competitionCode:'IKRC',judgeToken:api.actor.judgeToken,mode:'competition',round:'결선',stationId:previous[0].id,stationPrefix:'A',stationSampleCount:units.length,
      rows:units.map(unit=>({data:[unit],extraFields:{'컵번호':unit,'총점':30,종합코멘트:'컵 배열 검증'}}))});
    assert.equal((await rpc('submitScores',scores(['A-17','A-3','A-94']))).success,false);
    assert.deepEqual(api.db.prepare('SELECT * FROM scores ORDER BY id').all(),before);
    await api.rpc('submitScores',scores(expected));
    assert.deepEqual(api.db.prepare("SELECT unit FROM scores WHERE competition_code='IKRC' ORDER BY id").all().map(row=>row.unit),expected);
  }finally{api.close();}
});
