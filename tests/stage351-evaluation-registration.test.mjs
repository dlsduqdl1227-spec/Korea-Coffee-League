import assert from 'node:assert/strict';
import test from 'node:test';
import {createRpcFixture} from './helpers/rpc-fixture.mjs';
import {seedRoundRankings,competitionCodes,roundsFor} from './helpers/round-ranking-fixture.mjs';

test('all newly submitted official rounds rank without review and an authorized edit is reflected immediately',async()=>{
  const api=await createRpcFixture(),call=(action,...args)=>api.handle({action,args}).then(r=>r.json());
  const manager={...api.actor,reviewScope:'manage'};
  try{
    await seedRoundRankings(api,{review:false});
    const original=api.db.prepare('SELECT * FROM scores ORDER BY id').all();
    for(const code of competitionCodes){
      const unit=code==='IKRC'?'A-1':'1';
      for(const round of roundsFor(code)){
        const result=await api.rpc('getRanking',code,api.actor,round);
        assert.equal(result.ranking.length,1,`${code} ${round} official submission must rank before review`);
        const preview=await api.rpc('getAdminDebriefPreview',code,unit,round,api.actor);
        assert.equal(preview.scores.length,1,`${code} ${round} preview uses the same registration rules`);
        const sideReport=await api.rpc('getFinalReport',code,api.actor,round);
        assert.ok(sideReport.rows.length>0,`${code} ${round} report includes the official submission`);
      }
      const list=await api.rpc('getReviewList',code,{...manager,round:'예선'});
      assert.equal(list.list.length,1,code+' preliminary review isolated from later rounds');
      const row=list.list[0];
      assert.equal(row.registeredEvaluation,true);
      const comment=list.headers.indexOf('종합코멘트');assert.ok(comment>=0,code);
      await api.rpc('updateReviewRow',code,row.rowIndex,{[comment]:'검수 변경 확인 '+code},'수정완료','관리자',manager);
      const updated=await api.rpc('getAdminDebriefPreview',code,unit,'예선',api.actor);
      assert.equal(updated.scores[0]['종합코멘트'],'검수 변경 확인 '+code);
    }
    assert.deepEqual(api.db.prepare("SELECT * FROM scores WHERE round<>'예선' ORDER BY id").all(),original.filter(row=>row.round!=='예선'));
    const moc=await api.rpc('getReviewList','MOC',{...manager,round:'예선'});
    const points=moc.headers.indexOf('정답수');assert.ok(points>=0);
    const beforeScore=(await api.rpc('getRanking','MOC',api.actor,'예선')).ranking[0].score;
    await api.rpc('updateReviewRow','MOC',moc.list[0].rowIndex,{[points]:1},'수정완료','관리자',manager);
    const afterScore=(await api.rpc('getRanking','MOC',api.actor,'예선')).ranking[0].score;
    assert.ok(afterScore<beforeScore,'score edits change the ranking on the next read without a second review');

    await api.rpc('upsertOperatorAccount',{name:'검수 팀장 QA',phone:'01035101101',role:'대회팀장',accountType:'TEAMLEAD',access:'MOC'},api.actor);
    const lead={...await api.rpc('judgeLogin','검수 팀장 QA','01035101101'),reviewScope:'manage'};
    const final=await api.rpc('getReviewList','MOC',{...lead,round:'결선'});
    const target=final.list[0],entry={rowIndex:target.rowIndex,revision:target.finalRevision,updates:{[final.headers.indexOf('종합코멘트')]:'담당 팀장 검수'}};
    const edit={competitionCode:'MOC',round:'결선',entries:[entry]};
    assert.equal((await call('resubmitFinalEvaluations',edit,{...lead,reviewScope:'own'})).success,false);
    assert.equal((await call('resubmitFinalEvaluations',edit,lead)).success,true);
    assert.equal((await call('resubmitFinalEvaluations',edit,lead)).success,false,'stale revision does not overwrite a newer edit');
    assert.equal((await api.rpc('getAdminDebriefPreview','MOC','1','결선',api.actor)).scores[0]['종합코멘트'],'담당 팀장 검수');
  }finally{api.close();}
});
