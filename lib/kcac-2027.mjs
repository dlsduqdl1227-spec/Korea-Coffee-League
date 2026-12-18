import '../public/assets/kcac-2027-rules.js';
const rules=globalThis.KCAC27Rules;
const requireValue=(ok,message)=>{if(!ok)throw new Error(message);};
const text=(value,max=300)=>String(value??'').trim().slice(0,max);

export function panel2027(input,judges,identity){
  const ids=(entries,length)=>{
    requireValue(Array.isArray(entries)&&entries.length===length&&entries.every(n=>Number.isSafeInteger(n)&&n>0),'빈 심사 자리를 확인해주세요.');
    return entries.slice();
  };
  const heads=ids(input?.heads,2),patterns=ids(input.patterns,8);
  const sensory=input.sensory?.length?ids(input.sensory,4):[];
  const people=[...heads,...patterns].map(id=>judges.find(row=>Number(row.id)===id));
  requireValue(people.every(Boolean),'KCAC 심사위원 등록을 확인해주세요.');
  requireValue(new Set(people.map(identity)).size===10,'같은 심사위원은 예선에서 한 자리만 맡을 수 있습니다.');
  requireValue(people.every((p,i)=>i<2?/헤드|head/i.test(p.role):!/헤드|head/i.test(p.role)),'헤드 2명과 패턴 심사위원 8명을 구분해주세요.');
  requireValue(new Set(sensory).size===sensory.length&&sensory.every(id=>patterns.includes(id)),'결선 센서리는 예선 패턴 심사위원 중 서로 다른 4명입니다.');
  return {heads,patterns,sensory};
}
export function seats2027(panel,round,order,assignedTeam=''){
  const prelim=round==='예선',parity=(order-1)%2;
  if(!Number.isInteger(order)||order<1||!prelim&&order>8)return null;
  const override=/^([A-D])(?:팀|조)?$/i.exec(assignedTeam);
  const i=prelim?(override?'ABCD'.indexOf(override[1].toUpperCase()):(order-1)%4):parity;
  const list=prelim?panel.patterns:panel.sensory;
  const prefix=prelim?'pattern':'sensory';
  if(!list?.length)return null;
  return {team:'ABCD'[i],seats:{head:panel.heads[parity],[prefix+'1']:list[i*2],[prefix+'2']:list[i*2+1]}};
}
export function mark2027(input,context){
  const {seat,round}=context;
  requireValue(['예선','결선'].includes(round)&&rules.required(round).includes(seat),'현재 라운드에 없는 담당입니다.');
  const prelim=round==='예선',head=seat==='head',kind=rules.sheet(round,seat);
  const extras=input?.decision;
  requireValue(!extras||head,'판정은 담당 헤드만 기록합니다.');
  const pending=head&&prelim&&!extras;
  requireValue(!head||prelim||extras,'결선 판정과 시연 시간을 확인해주세요.');
  const info={...context,scores:{},notes:{},tags:{},comment:text(input?.comment,3000),checks:[],pending};
  const columns={'심사기준':'KCAC 2027','심사팀':context.team,'담당':rules.roles[seat],'종합코멘트':info.comment};
  if(head&&!pending){
    const status=extras.status;
    requireValue(['정상','실격','재확인',...(prelim?['무효','보완 요청']:[])].includes(status),'유효한 판정을 선택해주세요.');
    const reason=text(extras.reason),detail=text(extras.detail,600);
    if(status==='실격')requireValue(rules.violations[round].includes(reason)&&(reason!=='기타'||detail),'실격 사유를 확인해주세요.');
    else if(status!=='정상')requireValue(detail,'판정 근거를 입력해주세요.');
    const regular=status==='정상';
    const ticks=regular?rules.clock(extras.min,extras.sec):null;
    const pairs=prelim&&regular&&ticks<3600?extras.pairs:null;
    if(prelim&&regular&&ticks<3600)requireValue(Number.isSafeInteger(pairs)&&pairs>=0&&pairs<=999,'상단 인정 쌍 수를 0 이상 정수로 입력해주세요.');
    const penalty=rules.penalties(round,ticks,pairs);
    const decision={status:penalty.timeDQ?'실격':status,reason:penalty.timeDQ?'시연 시간 초과':status==='실격'?reason:'',detail,
      ...(ticks!==null?{min:Math.floor(ticks/600),sec:(ticks%600)/10,ticks}:{}),pairs,
      timePenalty:penalty.timePenalty,pairPenalty:pairs===null?0:penalty.pairPenalty};
    if(!prelim){
      decision.techTime=!!extras.techTime;
      decision.corrected=!!extras.corrected;
      decision.technique=['프리푸어','에칭','병용'].includes(extras.technique)?extras.technique:'';
      if(decision.status==='정상')requireValue(decision.technique,'창작 기법을 선택해주세요.');
    }else decision.recount=!!extras.recount;
    info.decision=decision;
    Object.assign(columns,{'판정':decision.status,'시연 시간':ticks===null?'':rules.timeText(ticks),'시간감점':decision.timePenalty,
      '실격여부':decision.status==='실격'?'Y':'N','실격사유':decision.reason});
    if(pairs!==null)Object.assign(columns,{'상단 인정 쌍 수':pairs,'리프수':pairs*2,'리프수감점':decision.pairPenalty});
  }
  const excluded=info.decision&&info.decision.status!=='정상';
  const required=prelim?[]:head?rules.needs:rules.checkTaste;
  info.checks=required.filter(k=>input?.checks?.includes?.(k));
  requireValue(excluded||info.checks.length===required.length,'필수 확인 항목을 모두 확인해주세요.');
  for(const title of rules.notes[kind])info.notes[title]=text(input?.notes?.[title],500);
  const definitions=rules.fields[kind];
  requireValue(Object.keys(input?.scores||{}).every(key=>definitions.some(f=>f[0]===key)),'담당 범위 밖의 점수가 있습니다.');
  let fifths=0;
  const totals={};
  for(const [key,label,weight,,section] of definitions){
    const value=input?.scores?.[key];
    if(excluded&&value==null)continue;
    const weighted=rules.points(kind,key,value)*weight;
    fifths+=weighted;
    totals[section]=(totals[section]||0)+weighted;
    info.scores[key]=value;
    columns[label+(weight>1?' ×2':'')]=value;
    if(Array.isArray(input?.tags?.[key])){
      info.tags[key]=input.tags[key].slice(0,12).map(t=>text(t,60)).filter(Boolean);
      columns[label+' 스마트태그']=info.tags[key].join(' · ');
    }
  }
  info.groups=Object.fromEntries(Object.entries(totals).map(([k,n])=>[k,n/5]));
  info.gross=fifths/5;
  for(const [k,n] of Object.entries(info.groups))columns[k+' 소계']=n;
  columns['소계']=info.gross;
  return {info,columns};
}

const add=(a,b)=>Math.round((a+b)*5)/5;
const tieFields=round=>round==='예선'?['time','completion','balance']:['time','sensory','patternCompletion'];
const labels={time:'시연 시간',completion:'패턴 완성도 합계',balance:'패턴 균형 합계',sensory:'센서리 합계',patternCompletion:'패턴 완성도'};
export const rule2027=round=>'총점 → '+tieFields(round).map(k=>labels[k]).join(' → ');
export function compare2027(a,b,round){
  for(const key of tieFields(round)){
    const diff=a.tie[key]-b.tie[key];
    if(diff)return key==='time'?diff:-diff;
  }
  return 0;
}
// Only completed, independent panels may create a place. No averaging, no
// scores carried across rounds, no historical ranking overrides or unit tie-break.
export function ranking2027(rows,round){
  const groups=new Map(),ranked=[],pending=[];
  for(const row of rows){
    const key=row.unit;
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(row);
  }
  for(const [unit,group] of groups){
    const valid=group.filter(r=>r.eligible);
    const panel=valid.map(r=>r.payload.kcac27);
    const head=panel.find(p=>p.seat==='head'),decision=head?.decision;
    const status=decision?.status;
    const skip=reason=>pending.push({unit,round,count:panel.length,reason});
    if(status&&status!=='정상'){skip(status);continue;}
    if(valid.some(r=>r.disqualified)){skip('실격');continue;}
    if(!rules.required(round).every(seat=>panel.some(p=>p.seat===seat))||panel.length!==3||
        new Set(panel.map(p=>p.operator)).size!==3||new Set(panel.map(p=>p.team)).size!==1||
        new Set(panel.map(p=>p.playerId)).size!==1||panel.some(p=>p.round!==round)){
      skip(panel.length>=3?'배정 확인':'채점 중');continue;
    }
    if(!decision||!Number.isInteger(decision.ticks)){skip('헤드 판정 대기');continue;}
    const prelim=round==='예선',time=Math.floor(decision.ticks/10);
    const gross=panel.reduce((n,p)=>add(n,p.gross),0);
    const deduction=Math.min(gross,decision.timePenalty+decision.pairPenalty);
    const total=add(gross,-deduction);
    const sum=key=>panel.reduce((n,p)=>add(n,Number(p.scores[key])||0),0);
    const tie=prelim?{time,completion:sum('finish')*2,balance:sum('balance')}:
      {time,sensory:panel.reduce((n,p)=>add(n,p.groups['센서리']||0),0),patternCompletion:sum('finish')*2};
    const name=valid[0].participantName||'';
    const summary=tieFields(round).map(k=>labels[k]+' '+(k==='time'?time+'초':tie[k]+'점')).join(' · ');
    ranked.push({unit,unitDisplay:unit,round,teamSummary:head.team,playerNameSummary:name,nameSummary:name,
      playerAffiliationSummary:valid[0].participantAffiliation||'',judgeCount:3,totalCount:3,reviewedCount:3,
      rankingScore:total,totalScore:total,calculatedScore:total,avgScore:total,score:total,disqualified:false,
      scoreBasis:'3인 합계 '+gross+'점 − 감점 '+deduction+'점',tie,tieBreakRule:rule2027(round),tieBreakSummary:summary,
      kcac27:{gross,deduction,team:head.team,order:head.order,pairs:decision.pairs,time:rules.timeText(decision.ticks),
        timePenalty:decision.timePenalty,pairPenalty:decision.pairPenalty,totals:Object.fromEntries(panel.map(p=>[p.seat,p.gross]))}});
  }
  ranked.sort((a,b)=>b.score-a.score||compare2027(a,b,round));
  ranked.forEach((entry,i)=>{
    entry.totalInRound=ranked.length;
    const peers=[ranked[i-1],ranked[i+1]].filter(p=>p?.score===entry.score);
    const tied=peers.filter(p=>compare2027(p,entry,round)===0);
    entry.rank=tied.includes(ranked[i-1])?ranked[i-1].rank:i+1;
    if(!peers.length)return;
    const keys=tieFields(round);
    const index=Math.max(...peers.map(p=>keys.findIndex(k=>p.tie[k]!==entry.tie[k])));
    entry.kcac27.unresolved=!!tied.length;
    entry.kcac27.decidedBy=tied.length?'완전 동점 · 진출·시상 시 사전 공지 절차 적용':(index+1)+'순위 '+labels[keys[index]];
    entry.tieBreakSummary=entry.kcac27.decidedBy+' · '+entry.tieBreakSummary;
  });
  return {ranked,pending};
}
