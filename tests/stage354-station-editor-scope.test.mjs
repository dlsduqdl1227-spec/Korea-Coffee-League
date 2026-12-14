import assert from 'node:assert/strict';
import test from 'node:test';
import {createRpcFixture} from './helpers/rpc-fixture.mjs';

test('station-only saves preserve live round, publication, other competitions and score records',async()=>{
  const api=await createRpcFixture();
  const prelim=[{id:'prelim-a',label:'스테이션 1',prefix:'A',start:1,end:7,prelimDay:1,process:'Washed'}];
  const final=[{id:'final-b',label:'스테이션 1',prefix:'B',start:10,end:16,process:'Washed'}];
  const flags={washed:true,natural:true,blending:false};
  try{
    for(const code of ['KCR','IKRC']){
      const key=code==='KCR'?'kcrStations':'ikrcStations';
      await api.rpc('updateCompetitionAdminSettings',{code,currentRound:'예선',debriefing:true,isActive:true,
        optionSettings:{debriefingPhases:['예선'],[key]:{byRound:{예선:prelim,결선:final}},...(code==='KCR'?{kcrProcesses:flags}:{})}},api.actor);
    }
    const read=code=>api.db.prepare('SELECT * FROM competitions WHERE code=?').get(code);
    const scores=()=>api.db.prepare('SELECT * FROM scores ORDER BY id').all(),before=scores();
    const kcrBefore=read('KCR'),ikrcBefore=read('IKRC'),mobBefore=read('MOB');
    const call=async(action,payload,actor=api.actor)=>(await api.handle({action,args:[payload,actor]})).json();
    const kcrOptions=JSON.parse(kcrBefore.option_settings);
    const ikrcOptions=JSON.parse(ikrcBefore.option_settings);
    const editIkrc={editRound:'결선',previousStations:ikrcOptions.ikrcStations.byRound.결선,
      stations:ikrcOptions.ikrcStations.byRound.결선.map(row=>({...row,end:17}))};
    assert.equal((await call('saveIkrcStationSettings',editIkrc,{judgeToken:'not-a-session'})).success,false);
    const ikrc=await api.rpc('saveIkrcStationSettings',editIkrc,api.actor);
    assert.equal(ikrc.stations[0].end,17);
    assert.equal(ikrc.optionSettings.ikrcStations.stations[0].end,7);
    assert.equal(read('IKRC').current_round,'예선');
    assert.equal((await call('saveIkrcStationSettings',{...editIkrc,stations:[{...editIkrc.stations[0],end:18}]})).success,false);
    assert.deepEqual(read('KCR'),kcrBefore);
    const close={round:'예선',stations:kcrOptions.kcrStations.byRound.예선,previousStations:kcrOptions.kcrStations.byRound.예선,
      closedPrelimDays:[1],previousClosedDays:[],processes:{...flags,natural:false},previousProcesses:flags};
    const kcr=await api.rpc('saveKcrStationSettings',close,api.actor);
    assert.deepEqual(kcr.optionSettings.kcrStations.closedPrelimDays,[1]);
    assert.equal(kcr.optionSettings.kcrProcesses.natural,false);
    assert.deepEqual(kcr.optionSettings.kcrStations.byRound.결선,kcrOptions.kcrStations.byRound.결선);
    assert.equal((await call('saveKcrStationSettings',{...close,stations:[{...close.stations[0],end:8}]})).success,false);
    for(const code of ['KCR','IKRC']){
      const actual=read(code);
      assert.equal(actual.current_round,'예선');assert.equal(actual.is_active,1);assert.equal(actual.debriefing,1);
      assert.deepEqual(JSON.parse(actual.option_settings).debriefingPhases,['예선']);
    }
    assert.deepEqual(read('MOB'),mobBefore);
    assert.deepEqual(scores(),before);
  }finally{api.close();}
});
