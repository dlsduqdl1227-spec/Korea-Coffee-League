import assert from 'node:assert/strict';
import test from 'node:test';
import {createRpcFixture} from './helpers/rpc-fixture.mjs';
import {competitionCodes} from './helpers/round-ranking-fixture.mjs';
import {addPlanningScore,planningPlayers} from './helpers/planning-fixture.mjs';
import {evaluationAt} from '../lib/competition-planning.mjs';

const call=(api,action,input,actor=api.actor)=>api.handle({action,args:[input,actor]}).then(r=>r.json());
const table=(api,name)=>api.db.prepare(`SELECT * FROM ${name} ORDER BY id`).all();
const read=(api,code,actor)=>call(api,'getCompetitionPlanning',{competitionCode:code},actor);
test('KCR Q1 uses only the event dates, not registration dates or a meeting preset',async()=>{
  const api=await createRpcFixture();
  try{
    const competitionCode='KCR',{plan,revision}=await read(api,competitionCode);
    plan.dates={예선:{start:'2027-03-08',end:'2027-03-09'},결선:{start:'2027-03-10',end:''}};
    plan.opening={mode:'schedule'};
    const saved=await call(api,'saveCompetitionPlanning',{competitionCode,revision,plan});
    assert.ok(saved.success,saved.message);
    const stored=JSON.stringify((await read(api,competitionCode)).plan);
    for(const [day,round] of [['01-04'],['03-07'],['03-08','예선'],['03-09','예선'],['03-10','결선'],['03-11']]){
      const state=evaluationAt(stored,competitionCode,'2027-'+day);
      assert.equal(state.open,!!round,day);
      if(round)assert.equal(state.round,round,day);
    }
  }finally{api.close();}
});
test('Dec 15 schedule: direct MOC, day-specific KBC, no reserve week, no KCR or KCAC dates',async()=>{
  const api=await createRpcFixture();
  try{
    for(const [code,start,end,final,limit,format] of [
      ['MOB','06-03','06-04','09-24',12],['KBC','06-08','06-09','09-25',6],
      ['IKRC','06-16','06-18','09-23',12,'seed'],['MOC','06-23','06-25','09-22',24,'direct'],
      ['KTCC','06-29','07-02','09-22',8,'points']
    ]){
      const {meeting,revision}=await read(api,code);
      const saved=await call(api,'saveCompetitionPlanning',{competitionCode:code,revision,plan:meeting.plan});
      assert.equal(saved.success,true,code+': '+saved.message);
      const {plan,rounds}=await read(api,code);
      assert.deepEqual(plan,saved.plan);
      assert.deepEqual(plan.dates.예선,{start:'2027-'+start,end:'2027-'+end});
      assert.deepEqual(plan.dates.결선,{start:'2027-'+final,end:''});
      assert.equal(plan.finalFormat||undefined,format);
      assert.equal(plan.advancement.결선.limit,limit);
      assert.equal(rounds.includes('본선'),code==='KBC');
      const at=date=>evaluationAt(JSON.stringify(plan),code,'2027-'+date);
      assert.ok(at(start).open&&at(end).open&&at(final).open);
      assert.equal(at('07-07').open,false);
      if(code==='KBC')for(const day of ['06-10','06-11']){
        assert.equal(at(day).round,'본선');assert.equal(at(day).eventDate,'2027-'+day);
      }
    }
    const advance=targetRound=>call(api,'getCompetitionAdvancement',{competitionCode:'MOC',targetRound});
    assert.equal((await advance('결선')).sourceRound,'예선');
    assert.equal((await advance('본선')).success,false);
    for(const code of ['KCR','KCAC'])assert.equal((await read(api,code)).meeting,null);
  }finally{api.close();}
});
async function setPlan(api,code,{limit=code==='KCAC'?8:2,target=['MOC','KBC'].includes(code)?'본선':'결선'}={},actor){
  const cfg=await read(api,code,actor);
  assert.equal(cfg.success,true,cfg.message);
  cfg.plan.dates.예선={start:'2027-04-02',end:'2027-04-03'};
  if(cfg.rounds.includes('본선'))cfg.plan.dates.본선={start:'2027-04-05',end:'2027-04-06'};
  cfg.plan.dates.결선={start:'2027-04-09',end:''};
  cfg.plan.advancement[target].limit=limit;
  const saved=await call(api,'saveCompetitionPlanning',{competitionCode:code,revision:cfg.revision,plan:cfg.plan},actor);
  assert.equal(saved.success,true,saved.message);
  return saved;
}

test('admin can set explicit preliminary/final dates for all events; non-managers and cross-event leads cannot change them',async()=>{
  const api=await createRpcFixture();
  try{
    await api.rpc('upsertOperatorAccount',{name:'MOB 운영 QA',phone:'01033801121',role:'대회팀장',accountType:'TEAMLEAD',access:'MOB'},api.actor);
    await api.rpc('upsertOperatorAccount',{name:'일반 심사 QA',phone:'01033801122',role:'센서리 심사위원',accountType:'JUDGE',access:'ALL'},api.actor);
    const lead=await api.rpc('judgeLogin','MOB 운영 QA','01033801121');
    const judge=await api.rpc('judgeLogin','일반 심사 QA','01033801122');
    const before=table(api,'competitions');
    for(const code of competitionCodes){
      const saved=await setPlan(api,code);
      assert.deepEqual((await read(api,code)).plan,saved.plan);
      assert.equal(saved.rounds.includes('본선'),['KBC','MOC'].includes(code));
    }
    await setPlan(api,'MOB',{},lead);
    assert.equal((await read(api,'MOB',judge)).success,false);
    assert.equal((await read(api,'KCR',lead)).success,false);
    assert.equal((await call(api,'getCompetitionAdvancement',{competitionCode:'KCR',targetRound:'결선'},lead)).success,false);
    assert.equal((await call(api,'applyCompetitionAdvancement',{competitionCode:'MOB',targetRound:'결선',confirmed:true},judge)).success,false);
    const args=await read(api,'KCR'),old=structuredClone(args);
    args.plan.dates.예선.start='2027-02-30';
    assert.match((await call(api,'saveCompetitionPlanning',args)).message,/예선 시작일/);
    args.plan.dates.예선.start='2027-04-10';args.plan.dates.예선.end='';
    assert.match((await call(api,'saveCompetitionPlanning',args)).message,/이전 경기/);
    old.plan.dates.결선.start='2027-04-10';assert.equal((await call(api,'saveCompetitionPlanning',old)).success,true);
    assert.equal((await call(api,'saveCompetitionPlanning',old)).stale,true,'an older settings form cannot replace newer dates');
    assert.deepEqual(table(api,'competitions'),before,'dates do not switch rounds, open events or modify existing settings');
    assert.deepEqual(table(api,'scores'),[]);
  }finally{api.close();}
});

test('all seven events take the official previous-round rank, keep prior scores and add reverse order only to the next stage',async()=>{
  const api=await createRpcFixture();
  try{
    for(const code of competitionCodes)await planningPlayers(api,code,code==='KCAC'?8:2);
    const scores=table(api,'scores'),before=table(api,'participants'),settings=table(api,'competitions');
    for(const code of competitionCodes){
      const targetRound=['MOC','KBC'].includes(code)?'본선':'결선',input={competitionCode:code,targetRound};
      await setPlan(api,code,{target:targetRound});
      const rank=(await api.rpc('getRanking',code,api.actor,'예선')).ranking.filter(row=>!row.disqualified);
      const plan=await call(api,'getCompetitionAdvancement',input);
      assert.equal(plan.ready,true,code+': '+plan.message);
      assert.deepEqual(plan.candidates.map(p=>p.sourceNumber),rank.map(p=>p.unit));
      assert.equal(plan.unrankedCount,1);assert.equal(plan.disqualifiedCount,1);
      assert.ok(plan.candidates.every(p=>p.name&&p.phone===undefined&&p.id===undefined));
      const apply={...input,revision:plan.revision,confirmed:true,selectedKeys:plan.candidates.map(p=>p.key)};
      assert.equal((await call(api,'applyCompetitionAdvancement',apply)).success,false,'unranked participant requires confirmation');
      const result=await call(api,'applyCompetitionAdvancement',{...apply,confirmUnranked:true});
      assert.equal(result.success,true,code+': '+result.message);
      assert.equal(result.assigned,code==='KCAC'?8:2);
      assert.equal((await call(api,'getCompetitionAdvancement',input)).ready,false,'existing assignments are protected');
      const column=targetRound==='본선'?'main_cup_no':'final_cup_no';
      const assigned=table(api,'participants').filter(p=>p.competition_code===code&&p[column]);
      assert.deepEqual(assigned.map(p=>p[column]).sort(),code==='KCR'?['201','202']:code==='KCAC'?['1','2','3','4','5','6','7','8']:['1','2']);
      if(code==='KBC')assert.deepEqual(assigned.sort((a,b)=>a.main_cup_no-b.main_cup_no).map(p=>JSON.parse(p.extra_json).roundSchedules.본선),
        [{order:1,day:'1',date:'2027-04-05'},{order:2,day:'2',date:'2027-04-06'}]);
      assert.ok(assigned.every(row=>JSON.parse(row.extra_json).roundSchedules[targetRound].order>0));
      assert.ok(assigned.every(row=>JSON.parse(row.extra_json).roundSchedules.예선.date==='2027-04-02'));
      if(targetRound==='본선')assert.ok(assigned.every(row=>!row.final_cup_no));
    }
    assert.deepEqual(table(api,'scores'),scores);
    assert.deepEqual(table(api,'competitions'),settings);
    assert.deepEqual(table(api,'participants').map(p=>[p.id,p.phone,p.prelim_cup_no]),before.map(p=>[p.id,p.phone,p.prelim_cup_no]));
  }finally{api.close();}
});

test('cutoff ties, returned evaluations, existing records and concurrent changes cannot partially assign players',async()=>{
  let racing=false,api;
  api=await createRpcFixture({beforeBatch(stmts){
    if(racing&&stmts.some(statement=>statement.params[1]==='QUALIFICATION_WRITE_GUARD')){
      racing=false;
      api.db.prepare("UPDATE scores SET payload_json=replace(payload_json,'기존 심사 원문','검수 심사 원문') WHERE competition_code='KCR' AND unit='1'").run();
    }
  }});
  try{
    for(let i=1;i<=2;i++)await api.rpc('upsertParticipant',{competitionCode:'KCR',name:'KCR QA '+i,phone:'0103380020'+i,prelimCupNo:String(i)},api.actor);
    addPlanningScore(api,'KCR','1',10,{photo:'data:image/jpeg;base64,'+'a'.repeat(400_000)});
    const second=addPlanningScore(api,'KCR','2',10);
    await setPlan(api,'KCR',{limit:1});
    const input={competitionCode:'KCR',targetRound:'결선'};
    const preview=()=>call(api,'getCompetitionAdvancement',input);
    const tied=await preview();
    assert.match(tied.message,/동점/);
    assert.match((await call(api,'applyCompetitionAdvancement',{...input,revision:tied.revision,confirmed:true,selectedKeys:[tied.candidates[0].key]})).message,/동점/);
    api.db.prepare("UPDATE scores SET review_status='반려' WHERE id=?").run(second);
    assert.match((await preview()).message,/반려/);
    api.db.prepare("UPDATE scores SET review_status='검수완료',total_score=20,payload_json=replace(payload_json,'10','20') WHERE id=?").run(second);
    const plan=await preview();assert.equal(plan.ready,true,plan.message);
    const before=table(api,'participants');
    const apply=()=>call(api,'applyCompetitionAdvancement',{...input,revision:plan.revision,confirmed:true,selectedKeys:[plan.candidates[0].key]});
    racing=true;
    assert.equal((await apply()).stale,true);
    assert.deepEqual(table(api,'participants'),before,'same-length score edit cancels the entire write');
    assert.equal(api.db.prepare("SELECT COUNT(*) n FROM sessions WHERE kind='QUALIFICATION_WRITE_GUARD'").get().n,0);
    addPlanningScore(api,'KCR','201',30,{round:'Final'});
    assert.match((await preview()).message,/이미 시작/);
    assert.deepEqual(table(api,'participants'),before);
  }finally{api.close();}
});

test('a checklist works without a saved quota; the server rejects missing, foreign, duplicate and stale selections',async()=>{
  const api=await createRpcFixture();
  try{
    for(const code of ['KCR','MOB'])await planningPlayers(api,code);
    const input={competitionCode:'KCR',targetRound:'결선'};
    const view=await call(api,'getCompetitionAdvancement',input);
    assert.equal(view.limit,0);
    assert.deepEqual(view.candidates.map(p=>p.sourceNumber),['2','1']);
    const key=view.candidates[1].key;
    const apply=selectedKeys=>call(api,'applyCompetitionAdvancement',{...input,confirmed:true,confirmUnranked:true,revision:view.revision,selectedKeys});
    const before=table(api,'participants');
    for(const keys of [undefined,[],[key,key],[key,'not-a-candidate'],['3']]){
      assert.equal((await apply(keys)).success,false);
    }
    const other=await call(api,'applyCompetitionAdvancement',{...input,competitionCode:'MOB',confirmed:true,confirmUnranked:true,revision:view.revision,selectedKeys:[key]});
    assert.equal(other.stale,true);
    addPlanningScore(api,'KCR','4',35);
    assert.equal((await apply([key])).stale,true);
    assert.deepEqual(table(api,'participants'),before);
    const fresh=await call(api,'getCompetitionAdvancement',input);
    const selectedKeys=[fresh.candidates.find(c=>c.sourceNumber==='1').key];
    const result=await call(api,'applyCompetitionAdvancement',{...input,confirmed:true,selectedKeys,revision:fresh.revision});
    assert.equal(result.success,true,result.message);
    assert.deepEqual(table(api,'participants').filter(r=>r.final_cup_no).map(r=>[r.competition_code,r.prelim_cup_no,r.final_cup_no]),[['KCR','1','201']]);
  }finally{api.close();}
});

test('blind participant labels in advancement follow the existing competition privacy rules',async()=>{
  const api=await createRpcFixture();
  try{
    await planningPlayers(api,'KCR');
    await setPlan(api,'KCR');
    await api.rpc('upsertOperatorAccount',{name:'KCR 운영 QA',phone:'01033801123',role:'대회팀장',accountType:'TEAMLEAD',access:'KCR'},api.actor);
    const lead=await api.rpc('judgeLogin','KCR 운영 QA','01033801123');
    const plan=await call(api,'getCompetitionAdvancement',{competitionCode:'KCR',targetRound:'결선'},lead);
    assert.equal(plan.ready,true,plan.message);
    assert.ok(plan.candidates.every(p=>p.sourceNumber&&p.name===undefined&&p.affiliation===undefined));
  }finally{api.close();}
});

test('a separate main round qualifies against main scores and not preliminary or unrelated events',async()=>{
  const api=await createRpcFixture();
  try{
    for(let i=1;i<=3;i++)for(const code of ['MOC','KBC']){
      await api.rpc('upsertParticipant',{competitionCode:code,name:code+' 가상 '+i,phone:'0103380030'+i,
        prelimCupNo:String(i),mainCupNo:String(i+10)},api.actor);
      addPlanningScore(api,code,String(i),100-i);
      addPlanningScore(api,code,String(i+10),10*i,{round:'본선'});
    }
    await setPlan(api,'MOC',{target:'결선',limit:2});
    const input={competitionCode:'MOC',targetRound:'결선'};
    const preview=await call(api,'getCompetitionAdvancement',input);
    assert.equal(preview.sourceRound,'본선');
    assert.deepEqual(preview.candidates.map(p=>p.sourceNumber),['13','12','11']);
    const selectedKeys=preview.candidates.slice(0,2).map(p=>p.key);
    assert.equal((await call(api,'applyCompetitionAdvancement',{...input,revision:preview.revision,confirmed:true,selectedKeys})).success,true);
    assert.deepEqual(table(api,'participants').map(p=>[p.competition_code,p.main_cup_no,p.final_cup_no||'']),
      [['MOC','11',''],['KBC','11',''],['MOC','12','1'],['KBC','12',''],['MOC','13','2'],['KBC','13','']]);
  }finally{api.close();}
});
