import assert from 'node:assert/strict';
import test from 'node:test';
import {createRpcFixture} from './helpers/rpc-fixture.mjs';
import {mark2027,ranking2027,seats2027} from '../lib/kcac-2027.mjs';
const r=globalThis.KCAC27Rules;
function sheet(round,seat,value=5){
  const kind=r.sheet(round,seat);
  return {team:'A',seat,order:1,scores:Object.fromEntries(r.fields[kind].map(([k])=>[k,value])),
    checks:kind==='pattern'?[]:kind==='head'?r.needs:r.checkTaste,
    decision:kind==='head'?{status:'정상',min:10,sec:0,technique:'에칭'}:undefined};
}
test('KCAC 2027 §§7.2–7.6: tenths, deductions, exact time limits and explicit missing fields',()=>{
  for(const [round,min,step] of [['예선',5,2],['결선',10,3]]){
    for(const [sec,penalty] of [['0.09',0],['0.10',step],['30.09',step],['30.10',step*2],['59.99',step*2]])
      assert.equal(r.penalties(round,r.clock(min,sec),4).timePenalty,penalty);
    assert.equal(r.penalties(round,r.clock(min+1,0),4).timeDQ,true);
  }
  for(const [i,n] of [9,9,9,6,0,0].entries())assert.equal(r.penalties('예선',2990,i).pairPenalty,n);
  for(const v of [undefined,null,0,0.8,1.1,4.9,5.2,'미수행'])assert.throws(()=>r.points('sensory','menu',v));
  assert.equal(r.points('head','finish','미수행'),0);
  assert.equal(r.points('pattern','finish',1.2),6);
  assert.equal(seats2027({heads:[1,2],sensory:[3,4,5,6]},'결선',8).team,'B');
});
test('KCAC direct blind cups: two simultaneous evaluators and a single head; separate rounds without a panel',async t=>{
  const api=await createRpcFixture();t.after(()=>api.close());
  const {actor,rpc}=api,accounts=[];
  for(let i=0;i<4;i++){
    const name='합성심사'+i,phone='0108100020'+i;
    await rpc('upsertOperatorAccount',{access:'KCAC',accountType:'JUDGE',role:i===0?'헤드 심사위원':'센서리 심사위원',name,phone},actor);
    accounts.push(await rpc('judgeLogin',name,phone));
  }
  await rpc('upsertParticipant',{competitionCode:'KCAC',name:'비공개',phone:'01081000001',uniqueNo:'1',prelimCupNo:'1',finalCupNo:'1'},actor);
  for(const round of ['예선','결선']){
    await rpc('updateCompetitionAdminSettings',{code:'KCAC',currentRound:round,isActive:true},actor);
    const roster=async i=>(await rpc('getParticipantAssignments','KCAC',{judgeToken:accounts[i].judgeToken,kcacYear:2027,round})).assignments;
    const [head,a,b]=await Promise.all([0,1,2].map(async i=>(await roster(i))[0]));
    assert.ok(a.identityHidden&&!a.name&&!a.team);
    assert.equal(a.seat,b.seat);
    const payload=(i,p)=>({competitionCode:'KCAC',judgeToken:accounts[i].judgeToken,participantId:p.rowIndex,round,mode:'judge',clientSubmissionId:'direct-'+round+'-'+i,
      kcac27:{...sheet(round,p.seat,4),order:p.order,team:p.team},rows:[{data:['1']}]});
    await Promise.all([rpc('submitScores',payload(1,a)),rpc('submitScores',payload(2,b))]);
    assert.equal((await roster(3)).length,0);
    assert.notEqual((await roster(1))[0].seat,(await roster(2))[0].seat);
    await rpc('submitScores',payload(0,head));
    if(round==='예선'){
      const j=(await roster(0))[0].judgment;
      await rpc('updateReviewRow','KCAC',j.rowIndex,{revision:j.revision,kcac27:{...j.input,decision:{min:5,sec:'10.04',pairs:3,status:'정상'}}},'수정완료','',accounts[0]);
    }
    const result=await rpc('getRanking','KCAC',actor,round);
    assert.equal(result.ranking.length,1);
    assert.equal((await rpc('getEventDesk',{code:'KCAC',round},actor)).events[0].complete,1);
  }
});

test('official workflow: 3 independent submissions; only the assigned head judges once after scoring',async t=>{
  const f=await createRpcFixture();t.after(()=>f.close());
  const {actor,rpc}=f;
  async function reject(action,...args){const res=await(await f.handle({action,args})).json();assert.equal(res.success,false,action);}
  const accounts=[];
  for(let i=0;i<10;i++){
    const name='테스트'+i,phone='0108000000'+i;
    await rpc('upsertOperatorAccount',{access:'KCAC',accountType:'JUDGE',role:i<2?'헤드 심사위원':'패턴 심사위원',name,phone},actor);
    accounts.push(await rpc('judgeLogin',name,phone));
  }
  const panel=await rpc('getKcacPanel2027',actor);
  const ids=accounts.map((a,i)=>panel.judges.find(j=>j.name==='테스트'+i).id);
  const assignment={revision:panel.revision,heads:ids.slice(0,2),patterns:ids.slice(2),sensory:ids.slice(2,6)};
  await reject('saveKcacPanel2027',{...assignment,sensory:ids.slice(0,4)},actor);
  await reject('saveKcacPanel2027',assignment,accounts[0]);
  await rpc('saveKcacPanel2027',assignment,actor);
  for(let i=1;i<=8;i++)await rpc('upsertParticipant',{competitionCode:'KCAC',name:'비공개'+i,phone:'0108100000'+i,uniqueNo:String(i),prelimCupNo:String(i),finalCupNo:String(i)},actor);
  const list=async i=>(await rpc('getParticipantAssignments','KCAC',accounts[i])).assignments;
  const ranking=async round=>(await rpc('getRanking','KCAC',actor,round)).ranking;
  const round=async currentRound=>rpc('updateCompetitionAdminSettings',{code:'KCAC',currentRound,isActive:true},actor);
  const payload=(i,round,a,input)=>({competitionCode:'KCAC',judgeToken:accounts[i].judgeToken,participantId:a.rowIndex,round,mode:'judge',kcac27:input,rows:[{data:['1'],extraFields:{소계:999}}]});
  await round('예선');
  const roster=await list(2),a=roster[0];
  assert.deepEqual(roster.map(p=>p.number),['1','5']);
  assert.equal(a.name,'');
  const head=sheet('예선','head');
  head.scores.finish=4;head.scores.balance=4;
  await reject('submitScores',payload(2,'예선',a,head));
  await rpc('submitScores',payload(0,'예선',a,head));
  for(const i of [2,3]){
    const p=sheet('예선','pattern'+(i-1));p.scores.finish=3;p.scores.balance=i===2?4:5;
    await rpc('submitScores',payload(i,'예선',a,p));
    await reject('submitScores',payload(i,'예선',a,p));
  }
  assert.equal((await ranking('예선')).length,0);
  const assigned=(await list(0))[0];
  assert.deepEqual(assigned.totals,{head:27,pattern1:25,pattern2:26});
  const j=assigned.judgment;
  const updates={revision:j.revision,kcac27:{...head,decision:{min:5,sec:'10.04',pairs:3,status:'정상'}}};
  await reject('updateReviewRow','KCAC',j.rowIndex,updates,'수정완료','',accounts[2]);
  await rpc('updateReviewRow','KCAC',j.rowIndex,updates,'수정완료','',accounts[0]);
  await reject('updateReviewRow','KCAC',j.rowIndex,updates,'수정완료','',accounts[0]);
  assert.equal((await ranking('예선'))[0].score,70);
  await round('결선');
  assert.deepEqual((await list(1)).map(p=>p.number),['2','4','6','8']);
  assert.equal((await list(6)).length,0);
  const b=(await list(0))[0];
  assert.equal(b.name,'');
  assert.equal(b.identityHidden,true);
  assert.doesNotMatch(JSON.stringify(b),/비공개1/);
  for(const [i,seat] of [[0,'head'],[2,'sensory1'],[3,'sensory2']]){
    assert.equal((await ranking('결선')).length,0);
    const s=sheet('결선',seat);if(i===0)s.decision.sec='30.19';
    await rpc('submitScores',payload(i,'결선',b,s));
  }
  const [entry]=await ranking('결선');
  assert.equal(entry.score,94);assert.equal(entry.tie.sensory,30);
  for(const [stage,total] of [['예선',70],['결선',94]]){
    const view=await rpc('getAdminDebriefPreview','KCAC','1',stage,actor);
    assert.equal(view.rankInfos[0]?.totalScore,total);
    assert.equal(view.scores.length,3);
    assert.deepEqual(view.scores.map(s=>s.kcac27.seat).sort(),r.required(stage).sort());
    assert.ok(view.scores.every(s=>!s.payload&&!s.kcac27.operator&&!s.judgeName));
  }
  assert.equal((await ranking('예선'))[0].score,70);
  const options=await rpc('getPaperEntryParticipants',{competitionCode:'KCAC',round:'결선'},actor);
  const selected=options.participants[0];
  assert.deepEqual(selected.kcacSeats,{head:ids[0],sensory1:ids[2],sensory2:ids[3]});
  const paper={competitionCode:'KCAC',round:'결선',participantKey:selected.key,paperConfirmed:true,operatorIds:[ids[2]]};
  await reject('createPaperEntrySessions',{...paper,operatorIds:[ids[4]]},actor);
  const entries=(await rpc('createPaperEntrySessions',paper,actor)).entries;
  const revised=sheet('결선','sensory1');
  revised.scores.menu=4;
  await rpc('submitScores',{...payload(2,'결선',b,revised),judgeToken:entries[0].token});
  assert.equal((await ranking('결선'))[0].score,93);
  assert.equal((await ranking('예선'))[0].score,70);
});
test('§7.7 resolves only by whole seconds, then the two round-specific attributes; joint place for exact ties',()=>{
  function panel(round,num,time,adjust={},head={}){
    return r.required(round).map((seat,i)=>{
      const input=sheet(round,seat,3);
      if(i===0)Object.assign(input.scores,adjust);
      if(seat==='head'){
        input.decision={min:4,sec:time,status:'정상',pairs:4,technique:'병용'};
        Object.assign(input.scores,head);
      }
      const {info}=mark2027(input,{seat,round,operator:i+1,team:'A',playerId:num});
      return {unit:String(num),eligible:true,payload:{kcac27:info}};
    });
  }
  for(const round of ['예선','결선']){
    const group=(...args)=>panel(round,...args);
    const prelim=round==='예선';
    const rows=[...group(9,11.3),...group(1,11.4),...group(2,11.1,prelim?{balance:4,clarity:2}:{},prelim?{}:{finish:4,expression:2}),
      ...group(3,11.9,prelim?{finish:4,clarity:1}:{taste:4,menu:1}),...group(4,10.99)];
    const {ranked}=ranking2027(rows,round);
    assert.deepEqual(ranked.map(i=>i.rank),[1,2,3,4,4]);
    assert.deepEqual(ranked.slice(0,3).map(i=>i.unit),['4','3','2']);
    assert.ok(ranked[3].kcac27.unresolved&&ranked[4].kcac27.unresolved);
    assert.match(ranked[1].kcac27.decidedBy,/2순위/);
    assert.match(ranked[2].kcac27.decidedBy,/3순위/);
  }
});
