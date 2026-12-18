export const COMPETITION_PLANNING_ACTIONS=Object.freeze([
  'getCompetitionPlanning','saveCompetitionPlanning','getCompetitionAdvancement','applyCompetitionAdvancement'
]);
const planKey=code=>'competition_planning_v1:'+code;
export const evaluationPlanColumn="(SELECT setting_value FROM system_settings WHERE setting_key='competition_planning_v1:'||competitions.code) AS evaluation_plan";
const RECORD='QUALIFICATION_WRITE_GUARD';
const clean=value=>String(value??'').trim();
const finalFormats={KTCC:'points',IKRC:'seed',MOC:'direct'};
// The Dec 15 meeting assigned full preliminary windows. Preferred weekdays
// and the reserve week are notes only, never extra judging dates.
const season2027={
  MOB:['06-03','06-04','09-24',12,'목·금','종일'],
  KBC:['06-08','06-09','09-25',6,'수·목','종일'],
  IKRC:['06-16','06-18','09-23',12,'수·목','종일'],
  MOC:['06-23','06-25','09-22',24,'목·금','오전'],
  KTCC:['06-29','07-02','09-22',8,'목·금','오후']
};
export function meetingPlan2027(code){
  if(!Object.hasOwn(season2027,code))return null;
  const [start,end,final,limit,preferred,session]=season2027[code];
  const dates={예선:{start:'2027-'+start,end:'2027-'+end}};
  const advancement={};
  if(code==='KBC'){
    dates.본선={start:'2027-06-10',end:'2027-06-11'};
    advancement.본선={limit:0,firstNumber:1};
  }
  dates.결선={start:'2027-'+final,end:''};
  advancement.결선={limit,firstNumber:1};
  const plan={dates,advancement,opening:{mode:'schedule'}};
  if(finalFormats[code])plan.finalFormat=finalFormats[code];
  return {preferred,session,plan};
}
function roundsForPlan(code,rounds,format){
  return code==='MOC'&&format==='direct'?rounds.filter(r=>r!=='본선'):rounds;
}
export function plannedFinalFormat(cfg){
  const selected=json(cfg?.evaluation_plan).finalFormat;
  return selected&&selected===finalFormats[cfg?.code]?selected:'';
}
const json=(value,fallback={})=>{try{return JSON.parse(value??'null')??fallback;}catch{return fallback;}};
const object=value=>value&&typeof value==='object'&&!Array.isArray(value)?value:{};
const fail=(message,extra={})=>({success:false,message,...extra});
const finiteInt=(value,min,max)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=min&&value<=max;
const unitKey=value=>clean(value).toUpperCase().replace(/\s+/g,'').replace(/^0+(?=\d+$)/,'');
const defaultFirst=(code,target)=>code==='KCR'&&target==='결선'?201:1;
function dateKey(value){
  if(value==='')return '';
  if(typeof value!=='string'||!/^20\d{2}-\d{2}-\d{2}$/.test(value))return null;
  const date=new Date(value+'T00:00:00.000Z');
  return Number.isFinite(date.valueOf())&&date.toISOString().slice(0,10)===value?value:null;
}
function qualificationLimit(code,target){return target==='결선'?({KBC:6,KCAC:8}[code]||400):400;}
function eventDates({start,end}){
  if(!start)return [];
  const first=Date.parse(start),last=Date.parse(end||start);
  return Array.from({length:1+(last-first)/86400000},(_,index)=>new Date(first+index*86400000).toISOString().slice(0,10));
}
const dateAllocationIndex=(index,count,days)=>Math.floor(index*Math.min(count,days)/count)+1;
function emptyPlan(code,rounds){
  return {dates:Object.fromEntries(rounds.map(round=>[round,{start:'',end:''}])),
    advancement:Object.fromEntries(rounds.slice(1).map(round=>[round,{limit:0,firstNumber:defaultFirst(code,round)}]))};
}
function validatePlan(code,rounds,value){
  const plan=emptyPlan(code,rounds);
  if(value?.finalFormat){
    if(value.finalFormat!==finalFormats[code])return {error:'이 대회에 맞는 결선 방식을 선택해주세요.'};
    plan.finalFormat=value.finalFormat;
  }
  let previousEnd='';
  for(const round of rounds){
    const supplied=object(object(value?.dates)[round]);
    const start=dateKey(supplied.start??''),end=dateKey(supplied.end??'');
    if(start===null||end===null||end&&(!start||end<start))return {error:`${round} 시작일과 종료일을 확인해주세요.`};
    if(code==='KBC'&&round==='본선'&&end&&Date.parse(end)-Date.parse(start)>30*86400000)return {error:'KBC 본선 기간은 31일 이내로 지정해주세요.'};
    if(start&&previousEnd&&(start<previousEnd||start===previousEnd&&value?.opening?.mode==='schedule')){
      return {error:value?.opening?.mode==='schedule'?`${round} 일정이 이전 경기와 겹칩니다. 같은 날 두 라운드를 진행하면 수동 운영을 선택해주세요.`:`${round} 일정은 이전 경기 일정부터 확인해주세요.`};
    }
    plan.dates[round]={start,end};
    if(start)previousEnd=end||start;
  }
  for(const target of rounds.slice(1)){
    const supplied=object(object(value?.advancement)[target]);
    const limit=supplied.limit??0,firstNumber=supplied.firstNumber??defaultFirst(code,target);
    if(!finiteInt(limit,0,qualificationLimit(code,target))||!finiteInt(firstNumber,1,99999)||firstNumber+Math.max(0,limit-1)>99999){
      return {error:`${target} 진출 인원은 최대 ${qualificationLimit(code,target)}명·팀이고, 배정 번호는 1~99999입니다.`};
    }
    if(code==='KBC'&&target==='결선'&&(limit!==0&&limit!==6||firstNumber!==1)){
      return {error:'KBC 최종 결선은 6명, 번호는 1~6번으로 운영합니다.'};
    }
    if(code==='KCAC'&&target==='결선'){
      if(limit&&limit!==8||firstNumber!==1)return {error:'KCAC 결선은 8명, 경기 순번은 1~8번입니다.'};
      plan.advancement[target]={limit:8,firstNumber:1};
    }else plan.advancement[target]={limit,firstNumber};
  }
  if(value?.opening!==undefined){
    const opening=object(value.opening);
    if(opening.mode==='schedule'){
      if(!rounds.some(round=>plan.dates[round].start))return {error:'자동으로 평가를 열려면 시작일을 한 개 이상 입력해주세요.'};
      plan.opening={mode:'schedule'};
    }else if(opening.mode==='manual'&&rounds.includes(opening.round)&&typeof opening.open==='boolean'){
      const eventDate=code==='KBC'&&opening.round==='본선'?dateKey(opening.eventDate??''):'';
      if(eventDate===null||code==='KBC'&&opening.round==='본선'&&opening.open&&!eventDate)return {error:'본선 평가 날짜를 선택해주세요.'};
      plan.opening={mode:'manual',round:opening.round,open:opening.open,...(eventDate?{eventDate}:{})};
    }else return {error:'평가 오픈 방식을 확인해주세요.'};
  }
  return {plan};
}
const storedPlan=(value,code,rounds)=>validatePlan(code,rounds,json(value)).plan||emptyPlan(code,rounds);
const revisionOf=(ctx,code,value)=>ctx.hash(JSON.stringify([code,value]));
async function readConfig(ctx,code){return ctx.db.prepare('SELECT * FROM competitions WHERE code=?').bind(code).first();}

// Resolve at read/submit time, not by changing score data or running a midnight write job.
export function evaluationAt(value,code,today){
  const plan=json(value),opening=plan.opening;
  if(opening?.mode==='manual')return {...opening,date:today};
  if(opening?.mode!=='schedule')return null;
  const ranges=Object.entries(plan.dates||{}).filter(([,range])=>range?.start)
    .sort((a,b)=>a[1].start.localeCompare(b[1].start));
  const active=ranges.find(([, {start,end}])=>start<=today&&today<=(end||start));
  const next=ranges.map(([round,{start}])=>({round,date:start>today?start:''}))
    .filter(entry=>entry.date).sort((a,b)=>a.date.localeCompare(b.date))[0];
  const last=ranges.filter(([,range])=>range.start<=today).at(-1);
  const round=active?.[0]||last?.[0]||next?.round||'';
  const eventDate=code==='KBC'&&active?.[0]==='본선'?today:'';
  return {mode:'schedule',round,open:!!active,date:today,...(eventDate?{eventDate}:{}),...(next?{next}:{})};
}

export async function runCompetitionPlanningAction(action,[input,actorArg],ctx){
  const code=clean(input?.competitionCode).toUpperCase(),allRounds=ctx.rounds(code);
  if(!allRounds)return fail('운영할 대회를 선택해주세요.');
  const auth=await ctx.authorize(actorArg,code);
  if(!auth.ok)return auth.res;
  if(auth.actor._paperEntry)return fail('관리자 또는 담당 대회 팀장 계정이 필요합니다.');
  const cfg=await readConfig(ctx,code);
  if(!cfg)return fail('등록된 대회 설정을 찾지 못했습니다.');
  const key=planKey(code),setting=await ctx.db.prepare('SELECT setting_value FROM system_settings WHERE setting_key=?').bind(key).first();
  const value=setting?.setting_value??null,revision=await revisionOf(ctx,code,value);
  const oldRounds=roundsForPlan(code,allRounds,json(value).finalFormat);
  const rounds=action==='saveCompetitionPlanning'
    ?roundsForPlan(code,allRounds,input.plan?.finalFormat??json(value).finalFormat):oldRounds;
  const options=json(cfg.option_settings);
  const divisions=code==='KCR'&&options.kcrSeason==='2027-Q1'
    ?(Array.isArray(options.kcrDivisions)?options.kcrDivisions:[]):undefined;
  const status=stored=>evaluationAt(stored,code,ctx.today())||{
    mode:'legacy',round:rounds.includes(cfg.current_round)?cfg.current_round:rounds[0],open:!!cfg.is_active,
    ...(code==='KBC'?{day:options.kbcMainDay==='2'?'2':'1'}:{})
  };
  if(action==='getCompetitionPlanning')return {success:true,competitionCode:code,rounds,revision,plan:storedPlan(value,code,rounds),evaluation:status(value),meeting:meetingPlan2027(code),divisions};
  if(action==='saveCompetitionPlanning'){
    if(input.revision!==revision)return fail('다른 화면에서 일정 또는 진출 기준이 바뀌었습니다. 다시 불러와 주세요.',{stale:true});
    if(!rounds.every(round=>Object.hasOwn(object(input.plan?.dates),round))||
      !rounds.slice(1).every(round=>Object.hasOwn(object(input.plan?.advancement),round))){
      return fail('전체 날짜와 진출 기준을 다시 불러와 주세요.');
    }
    const previous=storedPlan(value,code,oldRounds);
    if(code==='MOC'&&!rounds.includes('본선')&&(input.plan.dates.본선||input.plan.advancement.본선))return fail('2027 MOC는 예선에서 결선으로 바로 진출합니다. 일정을 다시 불러와주세요.');
    const checked=validatePlan(code,rounds,{...input.plan,opening:input.plan.opening??previous.opening,
      finalFormat:input.plan.finalFormat??previous.finalFormat});
    if(checked.error)return fail(checked.error);
    if(code==='KBC'&&checked.plan.opening?.mode==='manual'&&checked.plan.opening.open&&checked.plan.opening.round==='결선'){
      const roster=await ctx.db.prepare("SELECT COUNT(NULLIF(TRIM(main_cup_no),'')) AS main,COUNT(NULLIF(TRIM(final_cup_no),'')) AS final FROM participants WHERE competition_code='KBC'").first();
      if(roster?.main&&!roster.final)return fail('본선 명단에서 결선 진출자를 먼저 배정해주세요.');
    }
    const next=JSON.stringify(checked.plan);
    const changing=previous.finalFormat!==checked.plan.finalFormat;
    // A format change must never reinterpret submitted finals or an existing Seed score.
    const guard=changing?`AND NOT EXISTS(SELECT 1 FROM scores WHERE competition_code=? AND COALESCE(round,'') NOT IN ('예선','본선'))
      ${code==='MOC'?"AND NOT EXISTS(SELECT 1 FROM scores WHERE competition_code='MOC' AND round='본선') AND NOT EXISTS(SELECT 1 FROM participants WHERE competition_code='MOC' AND (COALESCE(main_cup_no,'')<>'' OR COALESCE(final_cup_no,'')<>''))":''}
      AND NOT EXISTS(SELECT 1 FROM sessions WHERE ?='IKRC' AND kind='IKRC_SEED_RESULT' AND COALESCE(json_extract(payload_json,'$.deleted'),0)=0)`:'';
    const saved=await ctx.db.prepare(`INSERT INTO system_settings(setting_key,setting_value,updated_at,updated_by)
      SELECT ?,?,?,? WHERE (SELECT setting_value FROM system_settings WHERE setting_key=?) IS ?
      ${guard}
      ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,updated_at=excluded.updated_at,updated_by=excluded.updated_by`)
      .bind(key,next,ctx.now(),auth.actor.name,key,value,...(changing?[code,code]:[])).run();
    if(changing&&saved.meta?.changes!==1)return fail(code==='MOC'?'본선·결선 배정이나 기록이 있거나 일정이 변경되어 방식을 바꿀 수 없습니다.':'결선 기록이 있거나 일정이 변경되어 방식을 바꿀 수 없습니다. 기존 기록은 유지됩니다.',{stale:true});
    if(saved.meta?.changes!==1)return fail('다른 운영 담당자가 먼저 저장했습니다. 다시 불러와 주세요.',{stale:true});
    const evaluation=status(next);
    return {success:true,competitionCode:code,rounds,revision:await revisionOf(ctx,code,next),
      plan:checked.plan,evaluation,meeting:meetingPlan2027(code),divisions,message:'일정과 진출 기준을 저장했습니다. '+(evaluation.mode==='schedule'?'평가는 입력한 일정에 맞춰 자동으로 열립니다.':'평가 오픈은 수동 운영 상태입니다.')};
  }
  const target=clean(input.targetRound),source=rounds[rounds.indexOf(target)-1];
  if(!source)return fail('진출할 경기 회차를 확인해주세요.');
  const plan=storedPlan(value,code,rounds),criteria=plan.advancement[target];
  if(code==='KBC'&&target==='결선')criteria.limit=6;
  if(code==='KCAC'&&target==='결선'){criteria.limit=8;criteria.firstNumber=1;}
  const column=target==='본선'?'main_cup_no':'final_cup_no';
  const context=await buildAdvancement(ctx,{code,source,target,column,criteria,dates:plan.dates[target],cfg,revision,value});
  const {view}=context;
  if(action==='getCompetitionAdvancement'){
    const visible=ctx.canIdentify(auth.actor,code,source);
    return {...view,candidates:view.candidates.map(({id,name,affiliation,...entry})=>visible?{...entry,name,affiliation}:entry)};
  }
  if(!view.ready)return fail(view.message);
  if(input.revision!==view.revision)return fail('순위나 배정이 바뀌었습니다. 최신 명단에서 다시 선택해주세요.',{stale:true});
  // Keys identify positions in this exact, server-verified ranking, never destination cup numbers.
  const keys=input.selectedKeys;
  if(!Array.isArray(keys)||!keys.length||keys.length>qualificationLimit(code,target)||new Set(keys).size!==keys.length){
    return fail('진출할 선수·팀을 중복 없이 선택해주세요.');
  }
  if(criteria.limit&&keys.length!==criteria.limit)return fail(`${target} 진출 인원 ${criteria.limit}명·팀을 선택해주세요.`);
  const selected=new Set(keys);
  const picks=view.candidates.filter(p=>selected.has(p.key));
  if(picks.length!==keys.length)return fail('선택한 선수·팀이 해당 경기의 진출 대상이 아닙니다.');
  if(code==='KCAC'&&target==='결선'){
    const threshold=view.candidates[7].rank;
    if(picks.some(p=>p.rank>threshold)||view.candidates.some(p=>p.rank<threshold&&!selected.has(p.key)))
      return fail('예선 상위 8명만 진출합니다. 경계 순위가 완전히 같으면 사전 공지한 절차에 따라 선택해주세요.');
  }
  if(criteria.firstNumber+picks.length-1>99999)return fail('배정 가능한 번호 범위를 초과했습니다.');
  if(view.cutoffTie&&input.confirmTie!==true)return fail('동점 판정 결과와 선택한 명단을 확인해주세요.');
  if(input.confirmed!==true||view.unrankedCount>0&&input.confirmUnranked!==true){
    return fail('진출 예정 명단과 미집계 인원을 확인한 뒤 반영해주세요.');
  }
  // Recompute order and dates from the chosen set; never accept them from the browser.
  const dates=view.days;
  const assignments=picks.reverse().map((p,index)=>{
    const schedule={};
    if(dates.length){
      const day=p.reservedDay||dateAllocationIndex(index,picks.length,dates.length);
      if(!dates[day-1])return null;
      Object.assign(schedule,{date:dates[day-1],day:String(day)});
    }
    return {...p,number:String(criteria.firstNumber+index),schedule};
  });
  if(assignments.includes(null))return fail('선택한 선수의 본선 배정 날짜를 확인해주세요.');
  const saved=await applyAdvancement(ctx,{code,source,target,column,context,assignments});
  if(!saved)return fail('다른 화면에서 평가·선수 배정·설정이 바뀌었습니다. 다시 확인해주세요.',{stale:true});
  return {success:true,competitionCode:code,targetRound:target,assigned:assignments.length,
    message:`${target} 진출자 ${assignments.length}명·팀을 배정했습니다. 이전 경기 점수는 이월하지 않았습니다.`};
}

async function buildAdvancement(ctx,{code,source,target,column,criteria,dates,cfg,revision,value}){
  const basic={success:true,competitionCode:code,sourceRound:source,targetRound:target,limit:criteria.limit,
    ready:false,revision:'',candidates:[],unrankedCount:0,disqualifiedCount:0};
  const state=message=>({view:{...basic,message}});
  // These cheap guards also keep completed events out of the ranking hot path.
  const guard=await ctx.db.prepare(`SELECT
    EXISTS(SELECT 1 FROM participants WHERE competition_code=? AND TRIM(COALESCE(${column},''))<>'') assigned,
    EXISTS(SELECT 1 FROM scores WHERE competition_code=? AND round=?) started`).bind(code,code,target).first();
  if(guard?.started)return state(`${target} 평가가 이미 시작됐습니다. 기존 명단과 점수를 유지합니다.`);
  if(guard?.assigned)return state(`기존 ${target} 진출자 명단이 있습니다. 명단·권한에서 확인해주세요.`);
  const splitKbc=code==='KBC'&&target==='본선';
  if(splitKbc&&!dates.start)return state('KBC 본선 평가표에서 일차를 구분하려면 본선 시작일을 먼저 저장해주세요.');
  const before=await ctx.db.prepare('SELECT setting_value FROM system_settings WHERE setting_key=?').bind(ctx.registryKey).first();
  const data=await ctx.rank(code,source);
  if(!data.cfg||data.cfg.option_settings!==cfg.option_settings||data.cfg.current_round!==cfg.current_round)return state('대회 설정이 변경되었습니다. 다시 확인해주세요.');
  if(data.occupiedRounds.has(target))return state(`${target} 평가가 이미 시작됐습니다. 기존 명단과 점수를 유지합니다.`);
  if(data.occupiedRounds.has(''))return state('경기 회차가 확인되지 않는 기존 평가가 있습니다. 평가 기록을 확인해주세요.');
  if(code==='IKRC'&&data.participantRows.some(row=>clean(json(row.extra_json).ikrcBlindAssignments?.[target]))){
    return state('기존 결선 블라인드 배정이 있습니다. 블라인드 연결을 유지합니다.');
  }
  const lookup=new Map();
  const players=data.participantRows.filter(row=>{
    if(!ctx.eligibleParticipant(row,code,source))return false;
    const key=unitKey(ctx.participantUnit(row,code,source));
    if(key)lookup.set(key,[...(lookup.get(key)||[]),row]);
    return true;
  });
  const ranked=data.ranking.filter(row=>row.round===source),linked=new Map(),owned=new Set();
  for(const row of ranked){
    const match=lookup.get(unitKey(row.unit))||[];
    if(match.length!==1||owned.has(match[0].id))return state(`${source} 점수와 선수·팀 번호가 정확히 연결되지 않습니다. 등록과 평가 목록을 확인해주세요.`);
    linked.set(row,match[0]);owned.add(match[0].id);
  }
  // A head/sensory competition can omit an all-DQ entry from the visible
  // ranking. Count it as disqualified, not as an unsubmitted evaluation.
  let omittedDisqualified=0;
  for(const unit of data.disqualifiedUnits){
    const group=lookup.get(unitKey(unit))||[];
    if(group.length===1&&!owned.has(group[0].id)){owned.add(group[0].id);omittedDisqualified++;}
  }
  const allowed=ranked.filter(row=>!row.disqualified&&Number.isFinite(row.rankingScore));
  const days=splitKbc?eventDates(dates):[];
  if(data.pending)return state(`${source}에 반려되거나 아직 순위에 반영되지 않은 평가가 있습니다. 먼저 처리해주세요.`);
  if(!allowed.length)return state(`${source}에 진출자를 선택할 수 있는 공식 순위가 없습니다.`);
  const candidates=allowed.map((row,index)=>{
    const p=linked.get(row);
    let reservedDay=0;
    if(splitKbc){
      const reserved=ctx.participantSchedule(p,target);
      if(reserved.date||reserved.day){
        const day=reserved.date?days.indexOf(reserved.date)+1:Number(reserved.day);
        reservedDay=days[day-1]?day:-1;
      }
    }
    return {id:p.id,key:'row-'+index,rank:row.rank,sourceNumber:row.unit,score:row.rankingScore,
      name:code==='KTCC'?p.team_name||p.name:p.name,affiliation:p.affiliation||'',reservedDay};
  });
  Object.assign(basic,{days,candidates,unrankedCount:players.length-owned.size,disqualifiedCount:ranked.filter(row=>row.disqualified).length+omittedDisqualified});
  if(allowed.length<criteria.limit)return state(`진출 기준은 ${criteria.limit}명·팀입니다. 현재 유효한 ${source} 순위는 ${allowed.length}명·팀입니다.`);
  const cutoff=allowed[criteria.limit-1],next=criteria.limit?allowed[criteria.limit]:null;
  const decided=next&&Number.isInteger(cutoff.officialRank)&&Number.isInteger(next.officialRank)&&cutoff.officialRank!==next.officialRank;
  basic.cutoffTie=!!next&&!decided&&cutoff.rankingScore===next.rankingScore&&ctx.compareTie(code,cutoff,next,source)===0;
  const after=await ctx.db.prepare('SELECT setting_value FROM system_settings WHERE setting_key=?').bind(ctx.registryKey).first();
  if(before?.setting_value!==after?.setting_value)return state('선수 정보가 변경되었습니다. 다시 확인해주세요.');
  const snapshot=data.snapshot;
  const sourceRevision=await ctx.hash(JSON.stringify([revision,source,target,before?.setting_value??null,
    [...linked].map(([row,p])=>[p.id,p.name,p.team_name,p.affiliation,row.unit,row.rank,row.rankingScore,row.tie,row.disqualified]),
    candidates.map(p=>[p.id,p.reservedDay]),basic.cutoffTie,data.pending,basic.unrankedCount,basic.disqualifiedCount]));
  return {snapshot,config:cfg.option_settings,currentRound:cfg.current_round,planningValue:value,registryRevision:before?.setting_value??null,view:{...basic,ready:true,revision:sourceRevision,
    message:basic.cutoffTie?'진출 커트라인에 동점이 있습니다. 판정 결과에 따라 직접 선택해주세요.':''}};
}

// A transaction-local marker lets us compare large score snapshots in small
// bound chunks without adding a schema or rewriting a score. It is removed in
// the same batch and is never a login token.
const SCORE_FIELDS=['id','round','mode','unit','submitted_at','judge_name','team','role','total_score','review_status','disqualified','payload_json'];
const SCORE_CHUNK_BYTES=380_000;
const utf8=new TextEncoder();
function scoreGuardStatements(db,guard,code,rows){
  const statements=[];
  let chunk=[],size=2;
  const flush=()=>{
    if(!chunk.length)return;
    const compare=SCORE_FIELDS.map((field,i)=>field==='payload_json'
      ?`(json_extract(e.value,'$[${i}]') IS NULL OR s.${field} IS json_extract(e.value,'$[${i}]'))`
      :`s.${field} IS json_extract(e.value,'$[${i}]')`).join(' AND ');
    statements.push(db.prepare(`DELETE FROM sessions WHERE token=? AND EXISTS(SELECT 1 FROM json_each(?) e
      WHERE NOT EXISTS(SELECT 1 FROM scores s WHERE s.id=json_extract(e.value,'$[0]') AND s.competition_code=? AND ${compare}))`)
      .bind(guard,`[${chunk.join(',')}]`,code));
    chunk=[];size=2;
  };
  for(const row of rows){
    const values=SCORE_FIELDS.map(field=>row[field]??null);
    let text=JSON.stringify(values),bytes=utf8.encode(text).length;
    if(bytes>SCORE_CHUNK_BYTES){
      const large=values.pop();values.push(null);text=JSON.stringify(values);bytes=utf8.encode(text).length;
      let offset=1;
      for(const part of large.match(/[\s\S]{1,48000}/gu)||[]){
        const length=[...part].length;
        statements.push(db.prepare(`DELETE FROM sessions WHERE token=? AND NOT EXISTS(SELECT 1 FROM scores
          WHERE id=? AND competition_code=? AND substr(payload_json,?,?) IS ?)`)
          .bind(guard,row.id,code,offset,length,part));
        offset+=length;
      }
      statements.push(db.prepare('DELETE FROM sessions WHERE token=? AND NOT EXISTS(SELECT 1 FROM scores WHERE id=? AND competition_code=? AND length(payload_json)=?)')
        .bind(guard,row.id,code,offset-1));
    }
    if(size+bytes+1>SCORE_CHUNK_BYTES)flush();
    chunk.push(text);size+=bytes+1;
  }
  flush();return statements;
}
async function applyAdvancement(ctx,{code,source,target,column,context,assignments}){
  const db=ctx.db,guard='QUALIFICATION_GUARD:'+crypto.randomUUID(),stamp=ctx.now();
  const {snapshot,config,currentRound,planningValue,registryRevision}=context;
  const checks=[db.prepare(`INSERT INTO sessions(token,kind,payload_json,expires_at,created_at)
    SELECT ?,?,'{}',?,? WHERE EXISTS(SELECT 1 FROM competitions WHERE code=? AND option_settings IS ? AND current_round IS ?)
    AND (SELECT setting_value FROM system_settings WHERE setting_key=?) IS ?
    AND (SELECT setting_value FROM system_settings WHERE setting_key=?) IS ?
    AND (SELECT COUNT(*) FROM scores WHERE competition_code=?)=?
    AND NOT EXISTS(SELECT 1 FROM scores WHERE competition_code=? AND round=?)
    AND NOT EXISTS(SELECT 1 FROM participants WHERE competition_code=? AND TRIM(COALESCE(${column},''))<>'')`)
    .bind(guard,RECORD,stamp,stamp,code,config,currentRound,planKey(code),planningValue,ctx.registryKey,registryRevision,code,snapshot.scores.length,code,target,code)];
  checks.push(...scoreGuardStatements(db,guard,code,snapshot.scores));
  for(const witness of snapshot.sessionGroups){
    const expected=JSON.stringify(witness.entries);
    checks.push(db.prepare(`DELETE FROM sessions WHERE token=? AND (
    (SELECT COUNT(*) FROM sessions WHERE kind=? AND expires_at>?)<>json_array_length(?)
    OR EXISTS (SELECT 1 FROM json_each(?) e WHERE NOT EXISTS(SELECT 1 FROM sessions
      WHERE kind=? AND token=json_extract(e.value,'$[0]') AND payload_json IS json_extract(e.value,'$[1]') AND expires_at>?)))`)
      .bind(guard,witness.kind,stamp,expected,expected,witness.kind,stamp));
  }
  const changes=assignments.map((p,index)=>[p.id,p.number,JSON.stringify({
    roundSchedules:{[target]:{order:index+1,...p.schedule}},
    finalistSelections:{[target]:{qualificationRank:p.rank,sourceRound:source,source:'selected-ranking',assignedAt:stamp}}
  })]);
  const update=db.prepare(`WITH plan AS (SELECT json_extract(value,'$[0]') id,json_extract(value,'$[1]') number,
    json_extract(value,'$[2]') patch FROM json_each(?)),
    allowed AS MATERIALIZED (SELECT 1 WHERE EXISTS(SELECT 1 FROM sessions WHERE token=? AND kind=?)
      AND (SELECT COUNT(*) FROM plan p JOIN participants r ON r.id=p.id AND r.competition_code=?
        AND (r.extra_json IS NULL OR json_valid(r.extra_json)) AND TRIM(COALESCE(r.${column},''))='')=?)
    UPDATE participants SET ${column}=(SELECT number FROM plan WHERE id=participants.id),
      extra_json=json_patch(COALESCE(extra_json,'{}'),(SELECT patch FROM plan WHERE id=participants.id)),updated_at=?
    WHERE competition_code=? AND id IN(SELECT id FROM plan) AND EXISTS(SELECT 1 FROM allowed)`)
    .bind(JSON.stringify(changes),guard,RECORD,code,changes.length,stamp,code);
  const result=await db.batch([...checks,update,db.prepare('DELETE FROM sessions WHERE token=? AND kind=?').bind(guard,RECORD)]);
  return result.at(-2)?.meta?.changes===changes.length;
}
