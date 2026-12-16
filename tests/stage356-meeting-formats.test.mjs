import assert from 'node:assert/strict';
import {createRpcFixture} from './helpers/rpc-fixture.mjs';
import {seedIkrcFinal,ikrcFinalSubmission} from './helpers/ikrc-final-fixture.mjs';

const api=await createRpcFixture();
const reject=async(action,...args)=>assert.equal((await(await api.handle({action,args})).json()).success,false,action);
try{
  const {participants,judges,stations}=await seedIkrcFinal(api);
  const plan=await api.rpc('getCompetitionPlanning',{competitionCode:'IKRC'},api.actor);
  plan.plan.opening={mode:'manual',round:'결선',open:true};
  plan.plan.finalFormat='seed';
  await api.rpc('saveCompetitionPlanning',{competitionCode:'IKRC',revision:plan.revision,plan:plan.plan},api.actor);
  api.db.prepare("UPDATE participants SET extra_json='{}' WHERE competition_code='IKRC'").run();
  await reject('submitScores',ikrcFinalSubmission(judges[1],stations[0],6));
  const seed=await api.rpc('getIkrcSeedToCupConsole',api.actor);
  assert.equal(seed.seedOnly,true);assert.equal(seed.finalists.length,12);assert.equal(seed.panel,null);
  for(const [i,score] of [0,3,3,1].entries()){
    await api.rpc('updateIkrcSeedToCupResult',{targetType:'participantId',targetValue:String(participants[i].id),expectedSavedAt:''},score,'운영 메모 비공개',api.actor);
  }
  const res=await api.rpc('getRanking','IKRC',api.actor,'결선');
  assert.deepEqual(res.ranking.map(r=>[r.rank,r.totalScore]),[[1,3],[1,3],[3,1],[4,0]]);
  assert.equal((await api.rpc('getRanking','IKRC',api.actor,'예선')).ranking.length,0);
  const preview=(await api.rpc('getAdminDebriefPreviewOptions','IKRC',api.actor)).options;
  assert.equal(preview.length,4);
  const result=await api.rpc('getAdminDebriefPreview','IKRC',preview[0].unit,'결선',api.actor,'결선');
  assert.equal(result.scores.length,1);assert.equal(result.rankInfo.totalScore,3);
  assert.equal(result.rankInfo.sharedRank,true);
  assert.doesNotMatch(JSON.stringify(result),/운영 메모 비공개|roastingScore|averageFormula/);
  const detail=await api.rpc('getRankingDetail','IKRC',preview[0].unit,'결선',api.actor);
  assert.equal(detail.totalScore,3);
  const saved=await api.rpc('getCompetitionPlanning',{competitionCode:'IKRC'},api.actor);
  saved.plan.finalFormat='';
  await reject('saveCompetitionPlanning',{competitionCode:'IKRC',revision:saved.revision,plan:saved.plan},api.actor);
}finally{api.close();}
