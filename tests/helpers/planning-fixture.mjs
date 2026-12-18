export function addPlanningScore(api,code,unit,score,{round='예선',status='검수완료',photo='',dq=false}={}){
  const extra={총점:score,정답수:score,종합코멘트:'기존 심사 원문',종료시간:'04:30'};
  if(code==='KCAC')extra['잔용도']='예선 패턴평가';
  if(code==='MOB')extra['센서리 총점']=score;
  const payload={competitionCode:code,round,unit,totalScore:score,rows:[{data:[unit],extraFields:extra}]};
  if(photo)payload.rows[0].media={snapshots:[{full:photo}]};
  return Number(api.db.prepare(`INSERT INTO scores(competition_code,round,unit,mode,role,judge_name,submitted_at,total_score,review_status,disqualified,payload_json)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(code,round,unit,'judge','센서리 심사위원','합성 심사','2027-04-02T00:00:00.000Z',score,status,dq?1:0,JSON.stringify(payload)).lastInsertRowid);
}

export async function planningPlayers(api,code,limit=2){
  for(let i=1;i<=limit+2;i++){
    const unit=code==='IKRC'?'A-'+i:String(i);
    await api.rpc('upsertParticipant',{competitionCode:code,name:code+' 선수 '+i,teamName:code==='KTCC'?'가상 팀 '+i:'',
    affiliation:'가상 소속',phone:'010338000'+String(i).padStart(2,'0'),uniqueNo:String(i),prelimCupNo:String(i),
      extra:{roundSchedules:{예선:{date:'2027-04-02',order:i}},notes:'이전 기록 유지',...(code==='IKRC'?{ikrcBlindAssignments:{예선:unit}}:{})}},api.actor);
    if(i<=limit+1)addPlanningScore(api,code,unit,i*10,{dq:i===limit+1});
  }
}
