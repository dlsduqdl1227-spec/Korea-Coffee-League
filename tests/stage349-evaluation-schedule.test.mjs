import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {createRpcFixture} from './helpers/rpc-fixture.mjs';
import {competitionCodes} from './helpers/round-ranking-fixture.mjs';

const clock=Symbol.for('kcl.schedule.clock');
const source=fs.readFileSync(new URL('../functions/api/rpc.js',import.meta.url),'utf8').replace(
  'function koreaDateKey_(date = new Date())',"function koreaDateKey_(date = new Date(globalThis[Symbol.for('kcl.schedule.clock')]||Date.now()))");
const call=(api,action,...args)=>api.handle({action,args}).then(r=>r.json());
const read=(api,competitionCode)=>api.rpc('getCompetitionPlanning',{competitionCode},api.actor);
const save=(api,p)=>call(api,'saveCompetitionPlanning',p,api.actor);
const config=async(api,code)=>(await api.rpc('getConfig')).configs.find(c=>c.code===code);
const payload=(code,round,actor,unit='1')=>({competitionCode:code,round,judgeToken:actor.judgeToken,unit,
  mode:'judge',rows:[{data:[unit],extraFields:{정답수:3,총점:3,종료시간:'04:30',종합코멘트:'스케줄 테스트 원문'}}]});

test('all seven evaluation entries use the Korean date; MOC submissions follow the opened round and preserve the prior record',async()=>{
  globalThis[clock]='2027-04-01T14:59:59.000Z';
  const api=await createRpcFixture({source});
  try{
    const before=api.db.prepare('SELECT * FROM competitions ORDER BY code').all();
    for(const code of competitionCodes){
      const p=await read(api,code);
      p.plan.opening={mode:'schedule'};
      p.plan.dates.예선={start:'2027-04-02',end:'2027-04-03'};
      if(p.rounds.includes('본선'))p.plan.dates.본선={start:'2027-04-04',end:'2027-04-06'};
      p.plan.dates.결선={start:'2027-04-07',end:''};
      assert.equal((await save(api,p)).success,true,code);
      assert.equal((await config(api,code)).isActive,false,code);
    }
    assert.deepEqual(api.db.prepare('SELECT * FROM competitions ORDER BY code').all(),before,'no persistent state rewritten');
    assert.equal((await call(api,'submitScores',payload('MOC','예선',api.actor))).success,false,'even management judge entry observes closed schedules');
    globalThis[clock]='2027-04-01T15:00:00.000Z';
    assert.ok((await api.rpc('getConfig')).configs.every(c=>c.isActive&&c.currentRound==='예선'));
    await api.rpc('upsertParticipant',{competitionCode:'MOC',name:'합성 선수',phone:'01034900100',prelimCupNo:'1',mainCupNo:'1',finalCupNo:'1'},api.actor);
    await api.rpc('submitScores',payload('MOC','예선',api.actor));
    const prelim=api.db.prepare("SELECT * FROM scores WHERE competition_code='MOC'").get();
    globalThis[clock]='2027-04-03T15:00:00.000Z';
    const moc=await config(api,'MOC');assert.equal(moc.currentRound,'본선');assert.equal(moc.isActive,true);
    assert.equal((await config(api,'KCR')).isActive,false,'only supported/open rounds appear');
    assert.match((await call(api,'submitScores',payload('MOC','예선',api.actor))).message,/운영 라운드가 다릅니다/);
    await api.rpc('submitScores',payload('MOC','본선',api.actor));
    assert.equal((await config(api,'KBC')).evaluationDate,'2027-04-04');
    globalThis[clock]='2027-04-04T15:00:00.000Z';
    assert.equal((await config(api,'KBC')).evaluationDate,'2027-04-05');
    globalThis[clock]='2027-04-05T15:00:00.000Z';
    assert.equal((await config(api,'KBC')).evaluationDate,'2027-04-06','a third main date does not require a numbered subround');
    await api.rpc('upsertParticipant',{competitionCode:'KBC',name:'합성 날짜 선수',phone:'01034900101',mainCupNo:'1',extra:{roundSchedules:{본선:{date:'2027-04-06'}}}},api.actor);
    await api.rpc('upsertParticipant',{competitionCode:'KBC',name:'합성 날짜 선수 둘',phone:'01034900102',mainCupNo:'2',extra:{roundSchedules:{본선:{date:'2027-04-05'}}}},api.actor);
    assert.deepEqual((await api.rpc('getParticipantAssignments','KBC',api.actor)).assignments.map(row=>row.number),['1']);
    assert.match((await call(api,'submitScores',{...payload('KBC','본선',api.actor),evaluationDate:'2027-04-05'})).message,/본선 날짜가 바뀌었습니다/);
    assert.match((await call(api,'submitScores',{...payload('KBC','본선',api.actor,'2'),evaluationDate:'2027-04-06'})).message,/배정된 선수만/);
    await api.rpc('submitScores',{...payload('KBC','본선',api.actor),evaluationDate:'2027-04-06'});
    assert.deepEqual((await api.rpc('getPaperEntryRoster',{competitionCode:'KBC'},api.actor)).mainDates,['2027-04-05','2027-04-06']);
    globalThis[clock]='2027-04-06T15:00:00.000Z';
    assert.ok((await api.rpc('getConfig')).configs.every(c=>c.isActive&&c.currentRound==='결선'));
    await api.rpc('submitScores',payload('MOC','결선',api.actor));
    assert.deepEqual(api.db.prepare("SELECT * FROM scores WHERE competition_code='MOC' AND round='예선'").get(),prelim);
    assert.deepEqual(api.db.prepare("SELECT round FROM scores WHERE competition_code='MOC' ORDER BY id").all().map(x=>x.round),['예선','본선','결선']);
    globalThis[clock]='2027-04-07T15:00:00.000Z';
    assert.ok((await api.rpc('getConfig')).configs.every(c=>!c.isActive));
    assert.deepEqual(api.db.prepare('SELECT * FROM competitions ORDER BY code').all(),before,'opening/closing are read-only');
  }finally{api.close();delete globalThis[clock];}
});

test('overlaps require manual mode; MOB uses assigned dates and not a stale separate preliminary day',async()=>{
  globalThis[clock]='2027-04-02T02:00:00.000Z';
  const api=await createRpcFixture({source});
  try{
    await api.rpc('updateCompetitionAdminSettings',{code:'MOB',optionSettings:{mobParticipantDate:'2027-03-18'}},api.actor);
    const p=await read(api,'MOB');p.plan.opening={mode:'schedule'};
    p.plan.dates.예선={start:'2027-04-02',end:'2027-04-03'};
    p.plan.dates.결선={start:'2027-04-03',end:''};
    assert.match((await save(api,p)).message,/겹칩니다/);
    p.plan.dates.결선.start='2027-04-04';assert.equal((await save(api,p)).success,true);
    await api.rpc('upsertOperatorAccount',{name:'일정 심사 QA',phone:'01034900201',role:'센서리 심사위원',accountType:'JUDGE',access:'MOB'},api.actor);
    const judge=await api.rpc('judgeLogin','일정 심사 QA','01034900201');
    for(const [i,date] of ['2027-04-02','2027-04-03'].entries())await api.rpc('upsertParticipant',{
      competitionCode:'MOB',name:'합성 선수 '+i,phone:'0103490030'+i,prelimCupNo:String(i+1),extra:{roundSchedules:{예선:{date}}}
    },api.actor);
    assert.deepEqual((await api.rpc('getParticipantAssignments','MOB',judge)).assignments.map(row=>row.number),['1']);
    assert.match((await call(api,'submitScores',payload('MOB','예선',judge,'2'))).message,/오늘 참가자를 다시 선택/);
    globalThis[clock]='2027-04-03T02:00:00.000Z';
    assert.deepEqual((await api.rpc('getParticipantAssignments','MOB',judge)).assignments.map(row=>row.number),['2']);
    const fresh=await read(api,'MOB');fresh.plan.opening={mode:'manual',round:'예선',open:false};
    assert.equal((await save(api,fresh)).success,true);
    assert.equal((await config(api,'MOB')).isActive,false);
    assert.equal((await config(api,'MOC')).evaluationMode,undefined);
  }finally{api.close();delete globalThis[clock];}
});
