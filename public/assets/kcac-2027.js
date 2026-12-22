(function(){
  'use strict';
  const R=window.KCAC27Rules;
  const e=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const rpc=(action,...args)=>new Promise((resolve,reject)=>google.script.run
    .withSuccessHandler(result=>result?.success?resolve(result):reject(new Error(result?.message||'저장 결과를 확인해주세요.')))
    .withFailureHandler(()=>reject(new Error('연결을 확인해주세요. 작성 내용은 유지됩니다.')))[action](...args));
  const auth=()=>({judgeToken:_judge.judgeToken});
  const make=title=>{
    const dialog=document.createElement('dialog');
    dialog.className='kc27';dialog.setAttribute('aria-label',title);
    document.body.append(dialog);dialog.onclose=()=>dialog.remove();dialog.showModal();return dialog;
  };
  const btn=(key,label,cls='')=>'<button type="button" data-action="'+key+'" class="'+cls+'">'+label+'</button>';
  const error= (box,msg)=>{const el=box.querySelector('[role=alert]');if(el){el.textContent=msg;el.scrollIntoView({block:'nearest'});}};
  const alertBox='<p class="kc-alert" role="alert"></p>';
  const bar=(title,back='닫기')=>'<header>'+btn('close',back)+'<strong>'+title+'</strong><span>KCAC</span></header>';
  function simple(title){
    const box=make(title);
    box.innerHTML=bar(title)+'<section class="kc-scroll">불러오는 중…</section>';
    box.querySelector('button').onclick=()=>box.close();
    return [box,box.querySelector('section')];
  }
const art=window.KCACArtwork({make,simple,btn,rpc,auth,e,error,alertBox,bar});
async function manage(){
    const [box,body]=simple('심사팀 배정');
    try{
      const data=await rpc('getKcacPanel2027',auth());
      if(!box.open)return;
      const {panel,judges,revision}=data;
      const select=(group,i,options,label)=>'<label>'+label+'<select name="'+group+'"><option value="">선택</option>'+
        options.map(j=>'<option value="'+j.id+'" '+(panel?.[group]?.[i]===j.id?'selected':'')+'>'+e(j.name)+(j.team?' · '+e(j.team):'')+'</option>').join('')+'</select></label>';
      const row=(key,name,index,choices)=>'<div class="kc-row"><b>'+name+'</b>'+[0,1].map(n=>select(key,2*index+n,choices,key==='heads'?(n?'짝수 · B팀':'홀수 · A팀'):(key==='patterns'?'패턴 ':'센서리 ')+(n+1))).join('')+'</div>';
      body.innerHTML='<h2>헤드 · 2명</h2><p>예선은 심사 순서에 따라 교대합니다. 결선은 경기 순번 기준입니다.</p>'+
        row('heads','공통',0,judges.filter(j=>j.head))+
        '<h2>예선 · 패턴 8명</h2><p>심사번호 순으로 A → B → C → D팀을 반복합니다. 선수에게 지정한 팀이 있으면 우선합니다.</p>'+
        Array.from('ABCD',(name,i)=>row('patterns',name+'팀',i,judges.filter(j=>!j.head))).join('')+
        '<h2>결선 · 센서리 4명</h2><p>예선 패턴 심사위원 중 4명을 선택합니다. 아직 미정이면 네 자리를 모두 비워두세요.</p><div data-finals></div>'+
        alertBox+btn('save','배정 저장','primary');
      const values=key=>Array.from(body.querySelectorAll('[name='+key+']'),v=>Number(v.value));
      function finalists(){
        const ids=values('patterns'),prior=values('sensory');
        const options=judges.filter(j=>ids.includes(j.id));
        body.querySelector('[data-finals]').innerHTML=['A','B'].map((n,i)=>row('sensory',n+'팀',i,options)).join('');
        body.querySelectorAll('[name=sensory]').forEach((el,i)=>{if(prior.length)el.value=prior[i]||'';});
      }
      finalists();
      body.onchange=ev=>{if(ev.target.name==='patterns')finalists();};
      const save=body.querySelector('[data-action=save]');
      save.onclick=async()=>{
        save.disabled=true;
        try{
          const req={revision,heads:values('heads'),patterns:values('patterns'),sensory:values('sensory').filter(Boolean)};
          const result=await rpc('saveKcacPanel2027',req,auth());
          box.close();toast(result.message);
        }catch(ex){error(box,ex.message);save.disabled=false;}
      };
    }catch(ex){body.textContent=ex.message;}
  }
  const label=(round,seat)=>R.roles[seat]+' 심사위원';
  function preview(round,role){
    const seat=role==='head'?'head':(round==='예선'?'pattern1':'sensory1');
  form({seat,number:'1',team:'A',order:1},round,{preview:true});
  }
  function manager(){
    const [box,body]=simple('평가표 미리보기');
    body.innerHTML=['예선','결선'].map(round=>'<h2>'+round+(round==='예선'?' · 로제타 90점':' · 현장 시연 100점')+'</h2>'+
      ['head',round==='예선'?'pattern':'sensory'].map(role=>btn(round+role,(role==='head'?'헤드':role==='pattern'?'패턴':'센서리')+' · '+R.max(round,role)+'점')).join('')).join('')+
      '<p>미리보기는 저장되지 않습니다. 실제 심사표를 옮길 때는 팀장 수기 입력에서 담당 심사위원을 선택하세요.</p>'+btn('panel','심사팀 배정','primary');
    body.onclick=ev=>{
      const key=ev.target.closest('button')?.dataset.action;
      if(key==='panel'){box.close();manage();}
      else if(key)preview(key.slice(0,2),key.slice(2));
    };
  }
  // The desk opens the same blind sheets as the assigned judges. A live ticket
  // is limited to one cup/seat and cannot replace a submitted result.
  async function desk(){
    const round=_selComp.currentRound,owner=_judge.judgeToken;
    const [box,body]=simple(round+' · 대회 평가 시작');
    const scope={competitionCode:'KCAC',round,workflow:'kcac-live'};
    const current=()=>box.open&&owner===_judge.judgeToken&&_selComp?.code==='KCAC'&&_selComp.currentRound===round;
    const seats=R.required(round);
    let people=[],judges,selected,loading=false;
    const progress=p=>seats.filter(key=>p.status[key]&&p.status[key]!=='반려').length;
    function paint(message=''){
      const status=message?'<p role="status">'+e(message)+'</p>':'';
      if(!selected){
        body.innerHTML='<div class="kc-line"><strong>컵 선택 · '+people.length+'명</strong>'+btn('refresh','새로고침')+'</div>'+status+
          (people.length?people.map((p,i)=>{
            const done=progress(p),pending=done===3&&p.status.head==='판정 대기';
            return '<button type="button" class="kc-person" data-cup="'+i+'"><span>'+e(art.cup(p.unit))+'</span><b>'+
              (pending?'헤드 판정':done===3?'완료':done+' / 3')+'</b></button>';
          }).join(''):'<p>명단·권한에서 이 단계의 컵 번호를 배정해주세요.</p>')+alertBox;
      }else{
        const p=selected;
        body.innerHTML='<div class="kc-line"><strong>'+e(art.cup(p.unit))+'</strong>'+btn('back','컵 변경')+'</div>'+status+
          '<p>평가할 심사위원을 선택하세요.</p>'+
          seats.map(seat=>{
            const judge=judges.get(p.kcacSeats[seat]),state=p.status[seat];
            if(p.kcacDirect&&!state){
              const first=seats.find(s=>!p.status[s]&&(s==='head')===(seat==='head'));
              if(first!==seat)return '';
              const choices=[...judges.values()].filter(j=>j.head===(seat==='head')&&!Object.values(p.kcacSeats).includes(j.id));
              return '<h3>'+(seat==='head'?'헤드':round==='예선'?'패턴':'센서리')+'</h3>'+
                (choices.map(j=>'<button type="button" class="kc-person" data-seat="'+seat+'" data-operator="'+Number(j.id)+'"><span>'+e(j.name)+'</span><b>평가하기</b></button>').join('')||'<p>등록된 심사위원이 없습니다.</p>');
            }
            const decide=state==='판정 대기'&&progress(p)===3;
            return '<button type="button" class="kc-person" data-seat="'+seat+'" '+(!judge||state&&!decide?'disabled':'')+'><span>'+
              e(judge?.name||'배정 확인 필요')+'<small>'+label(round,seat)+'</small></span><b>'+(decide?'판정하기':state||'평가하기')+'</b></button>';
          }).join('')+alertBox;
      }
      body.scrollTop=0;
    }
    async function refresh(message=''){
      if(loading||!current())return;
      loading=true;
      try{
        const [list,panel]=await Promise.all([rpc('getPaperEntryParticipants',scope,auth()),rpc('getKcacPanel2027',auth())]);
        if(!current())return;
        people=list.participants;
        judges=new Map(panel.judges.map(j=>[j.id,j]));
        selected=people.find(p=>p.key===selected?.key);
        paint(message);
      }catch(ex){
        body.innerHTML='<p role="alert">'+e(ex.message)+'</p>'+btn('refresh','다시 확인')+btn('preview','양식 확인');
      }finally{loading=false;}
    }
    body.onclick=async ev=>{
      const button=ev.target.closest('button');
      if(!button||loading||!current())return;
      const {cup,seat,action}=button.dataset;
      if(action==='preview')return manager();
      if(action==='refresh')return refresh();
      if(action==='back'){selected=null;return refresh();}
      if(cup!==undefined){selected=people[Number(cup)];return paint();}
      if(!seat||!selected)return;
      const p=selected,id=Number(button.dataset.operator)||p.kcacSeats[seat];
      loading=true;button.disabled=true;
      try{
        const res=await rpc('createPaperEntrySessions',{...scope,participantKey:p.key,operatorIds:[id]},auth());
        if(!current())return;
        const ticket=res.entries[0];
        const roster=await rpc('getParticipantAssignments','KCAC',{judgeToken:ticket.token,kcacYear:2027,round});
        if(!current())return;
        const a=roster.assignments[0];
        if(roster.currentRound!==round||roster.assignments.length!==1||a.seat!==seat||a.evaluationCompleted&&!a.judgment)
          throw new Error('제출 상태나 심사팀이 바뀌었습니다. 다시 확인해주세요.');
        form(a,round,{after:refresh,edit:a.judgment,ticket});
      }catch(ex){
        loading=false;await refresh(ex.message);
      }finally{loading=false;button.disabled=false;}
    };
    await refresh();
  }
  async function open(){
    if(!_judge.paperEntry&&(isAdminRole()||isTeamLeaderForCode_('KCAC')))return desk();
    const round=_selComp.currentRound,token=_judge.judgeToken;
    const [box,body]=simple(round+' · 내 심사');
    let serial=0;
    async function refresh(message=''){
      const ticket=++serial;
      body.textContent='배정을 확인하는 중…';
      try{
        const res=await rpc('getParticipantAssignments','KCAC',{judgeToken:token,kcacYear:2027,round});
        if(!box.open||ticket!==serial||_judge.judgeToken!==token)return;
        if(res.currentRound!==round)throw new Error('평가 단계가 바뀌었습니다. 대회 목록에서 다시 열어주세요.');
        const entries=res.assignments||[];
        const row=(p,i)=>{
          const status=p.pending?(p.judgment?'판정하기':'채점 '+p.count+'/3'):p.evaluationCompleted?'완료':'평가하기';
      const caption=art.cup(p.number);
          const disabled=p.evaluationCompleted&&!p.judgment;
      return '<button type="button" class="kc-person" data-i="'+i+'" '+(disabled?'disabled':'')+'><span>'+e(caption)+'<small>'+(p.team?e(p.team)+'팀 · ':'')+label(round,p.seat)+(p.photoRevision?' · 사진':'')+'</small></span><b>'+status+'</b></button>';
        };
        body.innerHTML='<div class="kc-line"><strong>'+entries.filter(p=>p.evaluationCompleted&&!p.pending).length+' / '+entries.length+' 완료</strong>'+btn('refresh','새로고침')+'</div>'+
          (message?'<p role="status">'+e(message)+'</p>':'')+
          (entries.length?entries.map(row).join(''):'<p>현재 평가 가능한 컵이 없습니다. 컵 번호와 제출 현황을 확인해주세요.</p>');
        const choose=i=>form(entries[i],round,{after:refresh,edit:entries[i].judgment});
        body.onclick=ev=>{
          const b=ev.target.closest('button');
          if(b?.dataset.action==='refresh')refresh();
          else if(b?.dataset.i)choose(Number(b.dataset.i));
        };
        if(_judge.paperEntry&&entries.length===1&&!message)choose(0);
      }catch(ex){body.textContent=ex.message;}
    }
    await refresh();
  }
  const tagSets={
    finish:['흐름이 자연스러움','연결이 매끄러움','끝마감 보완','구조가 불명확함'],
    balance:['좌우 대칭','균일한 간격','중심축 흔들림','여백 불균형'],
    surface:['매끄러운 표면','고운 기포','큰 기포','얼룩'],
    position:['안정된 위치','적절한 크기','한쪽으로 치우침','여백 부족'],
    clarity:['선명한 대비','또렷한 경계','선의 겹침','번짐'],
    taste:['조화로운 단맛','깔끔한 여운','쓴맛 도드라짐','산미 도드라짐'],
    texture:['실키함','부드러움','고른 밀도','거친 거품'],
    menu:['근거가 명확함','배합 설명 보완','온도 설명 보완'],
    match:['향미 일치','질감 일치','향미 차이','질감 차이'],
    expression:['풍부한 디테일','명확한 표현','묘사 보완'],
    flow:['자연스러운 전환','정확한 타이밍','전달력 보완'],
    theme:['주제가 명확함','작품과 연결됨','의도 설명 보완'],
    tech:['안정적인 추출','정확한 스티밍','장비 조작 보완'],
    clean:['정돈된 작업대','깨끗한 잔','도구 위생 보완']
  };
  function review(item){
    const saved=item.payload.kcac27;
    const locked=item.finalWorkflow?!canCorrectFinalItem_(item):item.managerPaperFinal&&!reviewManageScopeForCode_('KCAC');
    const edit={rowIndex:item.rowIndex,revision:item.kcacRevision||item.finalRevision,input:saved};
    form({...saved,number:item.unit},item.round,{edit,locked,reason:item.returnReason,
      after:()=>goReviewByCode('KCAC',_reviewState.name,_reviewState.backPanel)});
  }
  function form(a,round,{preview=false,locked=false,edit=null,after,reason='',ticket=null}={}){
    const {seat,team,order,number}=a,head=seat==='head',pre=round==='예선',kind=R.sheet(round,seat);
    const defs=R.fields[kind],max=R.max(round,seat),onlyDecision=!!a.judgment;
    const paper=!!window._judge?.paperEntry;
    const needsDecision=head&&(!pre||onlyDecision||preview||paper||edit?.input.decision);
    const box=make(round+' '+label(round,seat));
    const draftOwner=paper?_paperEntryFrameContext?.draftScope||kclDraftActor_('KCAC'):preview?'':kclDraftActor_('KCAC');
    // In direct mode either judge may finish first. Restoring a draft must not
    // depend on which of the two identical sheet positions remains available.
    const draftSeat=team?seat:seat.replace(/[12]$/,'');
    const draftKey=['KCAC27',round,draftSeat,team,order,number,a.rowIndex||a.playerId,edit?.revision||'new',draftOwner].join(':')+(ticket?':live:'+ticket.operatorId:'')+(a.photoRevision?':'+a.photoRevision:'');
    const draftable=!preview&&!locked;
    const owner=window._judge?.judgeToken;
  const viewState={};
  let draft=null,saving=false,storageWarning=false,photo='',loading=false,photoError='';
    if(draftable)try{draft=JSON.parse(localStorage.getItem(draftKey));}catch{}
    const state=draft?.state||structuredClone(edit?.input||{scores:{},tags:{},checks:[],notes:{},comment:''});
    // A slider lock belongs to this draft, not to the official score or the next reviewer.
    const locks=draft?.locks||{};
    const decision=state.decision||{status:'정상'};
    if(needsDecision)state.decision=decision;
    const id=draft?.id||crypto.randomUUID();
    const steps=[
      ...(!pre?[{key:'notes',title:'기록'}]:[]),
    ...(!pre&&head?[{key:'checks',title:'요건'}]:[]),
      ...defs.map(([key,title,weight,hint,group])=>({key,title,weight,hint,group})),
      ...(needsDecision?[{key:'decision',title:'판정'}]:[]),
      {key:'review',title:'확인'}
    ];
    let index=onlyDecision?steps.length-2:Math.min(draft?.index||0,steps.length-1);
    function save(){
      if(!draftable)return;
      try{localStorage.setItem(draftKey,JSON.stringify({state,index,id,locks}));storageWarning=false;box.dataset.saved='true';}catch{storageWarning=true;}
      if(box.querySelector('[data-hint]'))hint();
    }
    const total=()=>defs.reduce((s,[key,,w])=>s+(Number(state.scores[key])||0)*w*5,0)/5;
  const offset=steps.findIndex(step=>step.weight);
  const ready=k=>k==='checks'?R.needs.every(item=>state.checks.includes(item)):
    k==='notes'?kind==='sensory'?R.checkTaste.every(item=>state.checks.includes(item)):Object.values(state.notes).some(Boolean):
    k==='decision'?!!state.decision&&(decision.status!=='정상'||!!decision.sec&&decision.min!==undefined):state.scores[k]!=null;
    const numberField=(label,key,place,mode='numeric')=>'<label>'+label+'<input data-decision="'+key+'" inputmode="'+mode+'" placeholder="'+place+'" value="'+e(decision[key])+'"></label>';
    const checks=items=>items.map(k=>'<label class="kc-check"><input type="checkbox" data-check="'+k+'" '+(state.checks.includes(k)?'checked':'')+'>'+k+'</label>').join('');
    const select=(key,title,options)=>'<label>'+title+'<select data-decision="'+key+'">'+options.map(v=>'<option value="'+v+'" '+(v===decision[key]?'selected':'')+'>'+(v||'선택')+'</option>').join('')+'</select></label>';
    function notes(){
      return '<h2>시연 기록</h2><p>선수가 설명한 내용만 기록하세요. 작성은 선택입니다.</p>'+
        (head?'':'<div class="kc-checks">'+checks(R.checkTaste)+'</div>')+
        R.notes[kind].map(k=>'<label>'+k+'<input data-note="'+k+'" value="'+e(state.notes[k])+'" maxlength="500"></label>').join('');
    }
    function score(step){
      const {key,title,hint,group,weight}=step;
      const tags=state.tags[key]||[];
      const guide=['','매우 미흡','미흡','기준 충족','우수','매우 우수'];
      return '<div class="kc-line"><strong>'+group+'</strong><span>'+weight*5+'점 만점</span></div>'+
        '<h2>'+title+(weight>1?' <small>×2</small>':'')+'</h2><p>'+hint+'</p>'+
        '<div class="kc-value"><strong></strong><span></span></div>'+
        '<div class="kc-scale"><input type="range" class="score-slider" data-kc-score min="1" max="5" step="0.2" data-score-step="0.2" aria-label="'+e(title)+' 점수">'+
        '<div class="kc-five">'+[1,2,3,4,5].map(n=>'<button type="button" data-point="'+n+'">'+n+'<small>'+guide[n]+'</small></button>').join('')+'</div></div>'+
        (kind==='sensory'?'<p>'+(group==='센서리'?'음료 자체의 품질을 평가하세요.':'설명하지 않은 항목은 1점입니다.')+'</p>':'')+
        '<div class="kc-score-tools"><label class="kc-check"><input type="checkbox" data-kc-lock>점수 잠금</label>'+
        (kind==='sensory'?'':'<button type="button" data-point="미수행">미수행 · 0점</button>')+
        btn('tags','태그 선택'+(tags.length?' · '+tags.length:''))+'</div>'+
        (tags.length?'<p>'+tags.map(e).join(' · ')+'</p>':'');
    }
    // Keep the range mounted during drag so mobile browsers retain pointer capture and focus.
    function syncScore(){
      const {key,title,weight}=steps[index],points=state.scores[key],graded=ready(key);
      const slider=box.querySelector('[data-kc-score]'),lock=box.querySelector('[data-kc-lock]');
      const fixed=locked||onlyDecision, numeric=typeof points==='number';
      const value=numeric?points.toFixed(1):graded?'미수행':'—';
      const reflected=graded?'반영 '+((numeric?points:0)*weight).toFixed(1)+'점':'0.2점 단위';
      box.querySelector('.kc-value strong').textContent=value;
      box.querySelector('.kc-value span').textContent=reflected;
      slider.value=numeric?points:3;
      slider.dataset.unset=String(!numeric);
      slider.style.setProperty('--kc-fill',numeric?(points-1)*25+'%':'0%');
      slider.setAttribute('aria-valuetext',graded?value+(numeric?'점':'')+' · '+reflected:'미입력');
      lock.disabled=fixed||!graded;
      lock.checked=graded&&!!locks[key];
      slider.disabled=fixed||lock.checked;
      for(const b of box.querySelectorAll('[data-point]')){
        b.disabled=slider.disabled;
        b.setAttribute('aria-pressed',String(b.dataset.point===String(points)));
      }
      box.querySelector('[data-kc-total]').textContent=total().toFixed(1);
      const tab=box.querySelector('nav [aria-current=step]');
      tab.classList.toggle('filled',graded);
      tab.setAttribute('aria-label',title+(graded?' 입력 완료':''));
    }
    function setPoint(point){
      const {key,weight}=steps[index];
      if(!weight||saving||locked||onlyDecision||locks[key])return;
      state.scores[key]=point==='미수행'?point:Number(point);
      box.querySelector('.kc-alert').textContent='';
      syncScore();
      save();
    }
    function chooseTags(key){
      const [sheet,body]=simple('평가 태그');
      const tags=state.tags[key]||(state.tags[key]=[]);
      function show(){
        body.innerHTML='<div class="kc-tags">'+[...new Set([...tagSets[key],...tags])].map(t=>'<button data-tag="'+e(t)+'" aria-pressed="'+tags.includes(t)+'">'+e(t)+'</button>').join('')+'</div>'+
          '<label>직접 입력<input maxlength="60"></label>'+btn('add','태그 추가')+btn('done','선택 완료','primary');
      }
      show();
      body.onclick=ev=>{
        const b=ev.target.closest('button');if(!b)return;
        if(b.dataset.action==='done'){sheet.close();return;}
        const tag=(b.dataset.tag||body.querySelector('input').value).trim();
        if(!tag)return;
        if(tags.includes(tag))tags.splice(tags.indexOf(tag),1);
        else if(tags.length<12)tags.push(tag);
        save();show();
      };
      sheet.addEventListener('close',()=>render());
    }
  function paintPhoto(){
    const slot=box.querySelector('[data-artwork]');
    if(!slot)return;
    const compact=!steps[index].weight;
    slot.innerHTML=btn('photo',photo?'<img alt="심사 작품"><span>확대 · 중심선</span>':loading?'사진을 불러오는 중…':'사진 다시 불러오기',
      'kc-thumbnail'+(compact?' compact':''))+(photoError?'<p class="kc-alert">'+e(photoError)+'</p>':'');
    if(photo)slot.querySelector('img').src=photo;
    slot.querySelector('button').disabled=loading;
  }
  async function loadPhoto(){
    if(loading||owner!==_judge.judgeToken)return;
    loading=true;photoError='';paintPhoto();
    try{
        const res=await art.get(round,a.rowIndex||a.playerId,number,a.photoRevision,{judgeToken:ticket?.token||owner});
      const image=new Image();
      image.src=res.image;await image.decode();
      if(box.open&&owner===_judge.judgeToken)photo=res.image;
    }catch(ex){photoError=ex.message||'사진을 표시할 수 없습니다.';}
    finally{loading=false;if(box.open)paintPhoto();}
  }
  function showPhoto(){
    if(photo)art.viewer(number,photo,viewState);
    else loadPhoto();
  }
    function adjudicate(){
      const checkFlag=(key,title)=>'<label class="kc-check"><input type="checkbox" data-decision="'+key+'" '+(decision[key]?'checked':'')+'>'+title+'</label>';
      const status=decision.status;
      return '<h2>헤드 판정</h2>'+
      (pre?'<p>0쌍은 9점 감점입니다. 로제타 구조가 전혀 없을 때만 미수행 실격입니다.</p>':'')+
        select('status','판정',['정상','재확인','실격',...(pre?['무효','보완 요청']:[])])+
        (status==='실격'?select('reason','실격 사유',['',...R.violations[round]]):'')+
        (status==='정상'?'<p>테크니컬 타임을 제외한 공식 기록 · 0.1초 미만 버림</p><div class="kc-pair">'+
          numberField('시연 시간 · 분','min',pre?'5':'10')+numberField('초','sec','00.0','decimal')+'</div>'+
          (pre?numberField('상단 인정 쌍 수','pairs','0 이상')+checkFlag('recount','후보 쌍별 재판정 · 다수결 확인')+
            '<p>중복 리프 없이 최다 쌍을 우선하며, 동수면 높이 차 합이 작은 조합을 적용합니다.</p>':
            select('technique','창작 기법',['','프리푸어','에칭','병용'])+
      '<div class="kc-checks">'+checkFlag('corrected','순서 위반 시정')+checkFlag('techTime','테크니컬 타임 발생')+'</div>'):
          '<p>'+(status==='보완 요청'?'24시간 이내 링크 권한 또는 캡처만 1회 보완. 원본 교체·재촬영 불가.':status==='재확인'?'확정 전에는 순위에서 제외됩니다.':'두 헤드가 근거와 선수 소명을 확인한 뒤 확정하세요.')+'</p>')+
        '<label>판정 근거'+(status==='정상'?' · 선택':'')+'<input data-decision="detail" maxlength="600" value="'+e(decision.detail)+'"></label>';
    }
    function penalty(){
      if(!needsDecision)return '';
      if(decision.status!=='정상')return decision.status+' · 순위 제외';
      try{
        const t=R.clock(decision.min,decision.sec);
        const {timeDQ,timePenalty,pairPenalty}=R.penalties(round,t,decision.pairs);
        if(timeDQ)return R.timeText(t)+' · 실격';
        let line=R.timeText(t)+' · 시간 −'+timePenalty+'점';
        if(pre)line+=Number.isInteger(decision.pairs)?' · '+decision.pairs+'쌍 ('+decision.pairs*2+'개) −'+pairPenalty+'점':' · 쌍 수 미입력';
        if(a.totals&&(!pre||Number.isInteger(decision.pairs))){
          const sum=Object.values(a.totals).reduce((v,n)=>v+n,0);
          line+=' · 3인 합계 '+sum.toFixed(1)+' → '+Math.max(0,sum-timePenalty-pairPenalty).toFixed(1)+'점';
        }
        return line;
      }catch{return '시연 시간 미입력';}
    }
    function summary(){
      return '<h2>제출 전 확인</h2><div class="kc-review">'+defs.map(([key,title,w],i)=>
      '<button data-step="'+(i+offset)+'"><span>'+title+(w===2?' ×2':'')+'</span><b>'+(ready(key)?state.scores[key]==='미수행'?'미수행':(state.scores[key]*w).toFixed(1):'미입력')+'</b></button>').join('')+'</div>'+
        (needsDecision?'<p class="kc-penalty">'+e(penalty())+'</p>':pre&&head?'<p>3명 채점 후 심사 목록에서 리프·시간을 판정합니다.</p>':'')+
        (a.totals?'<p>'+R.required(round).map(k=>R.roles[k]+' '+a.totals[k]).join(' · ')+'</p>':'')+
        '<label>심사 코멘트<textarea data-comment maxlength="3000" rows="3" placeholder="선수에게 전달할 의견">'+e(state.comment)+'</textarea></label>';
    }
    function render(direction=0){
      const step=steps[index],reviewing=step.key==='review';
    const main=step.weight?score(step):reviewing?summary():step.key==='notes'?notes():step.key==='checks'?
      '<h2>제출 요건</h2><p>화이트커피 2잔 → 창작 라떼아트 1잔<br>제출 순서대로 확인하세요. 위반 사항은 판정에서 기록합니다.</p><div class="kc-checks">'+checks(R.needs)+'</div>':adjudicate();
    const where=e(art.cup(number))+(team?' · '+e(team)+'팀':'');
      const detail=round+' · '+label(round,seat)+(ticket?' · '+e(ticket.name):preview?' · 미리보기':locked?' · 읽기 전용':'');
      box.innerHTML='<header>'+btn('close','닫기')+'<div><strong>'+where+'</strong><small>'+detail+'</small></div>'+
        '<b><span data-kc-total>'+total().toFixed(1)+'</span><small> / '+max+'점</small></b></header>'+
        '<nav aria-label="평가 진행">'+steps.map((s,i)=>'<button data-step="'+i+'" aria-label="'+e(s.title)+(ready(s.key)?' 입력 완료':'')+'" aria-current="'+(index===i?'step':'false')+'" class="'+(ready(s.key)?'filled':'')+'">'+
      (s.weight?i-offset+1:s.title)+'</button>').join('')+'</nav>'+
      '<section class="kc-scroll" data-slide="'+direction+'">'+(reason?'<p>반려 사유 · '+e(reason)+'</p>':'')+
      (a.photoRevision?'<div data-artwork></div>':pre&&step.weight?'<small>사진 미등록</small>':'')+main+'</section>'+
        '<footer>'+alertBox+'<small data-hint></small><div>'+btn('prev','이전')+'<span>'+(index+1)+' / '+steps.length+'</span>'+
        btn('next',reviewing?(preview||locked?'닫기':onlyDecision?'판정 확정':edit?'수정 저장':paper?'수기 저장':'제출'):'다음','primary')+'</div></footer>';
      box.querySelector('[data-action=prev]').disabled=index===0;
    paintPhoto();
      if(step.weight)syncScore();
      if(locked||onlyDecision&&step.key!=='decision'){
        box.querySelectorAll('section input,section textarea,section select,section button:not([data-step]):not([data-action=photo])').forEach(el=>el.disabled=true);
      }
      hint();
    }
    function hint(){
      const status=box.querySelector('[data-hint]');
      status.classList.toggle('draft-error',storageWarning);
      status.setAttribute('role',storageWarning?'alert':'status');
      status.textContent=storageWarning?'저장 실패 · 닫지 말고 다시 저장':steps[index].key==='decision'?penalty():
        preview?'미리보기 · 저장 안 됨':draft?'임시저장 복원 · '+defs.filter(f=>ready(f[0])).length+'/'+defs.length+' 입력':box.dataset.saved?'임시저장됨':'';
      if(storageWarning){status.tabIndex=0;status.onclick=save;status.onkeydown=ev=>{if(ev.key==='Enter'||ev.key===' ')save();};}
      else{status.removeAttribute('tabindex');status.onclick=status.onkeydown=null;}
    }
    function move(i){
      if(i<0||i>=steps.length||i===index)return;
      const direction=i>index?1:-1;
      index=i;save();render(direction);
    }
    function validate(){
      const focus=(key,msg)=>{move(steps.findIndex(s=>s.key===key));throw new Error(msg);};
      let dq=false;
      if(needsDecision&&decision.status==='정상'){
        let time;
        try{time=R.clock(decision.min,decision.sec);}catch(ex){focus('decision',ex.message);}
        dq=R.penalties(round,time,decision.pairs).timeDQ;
        if(!dq&&pre&&(!Number.isSafeInteger(decision.pairs)||decision.pairs<0||decision.pairs>999))focus('decision','상단 인정 쌍 수를 입력해주세요.');
      if(!dq&&!pre&&!decision.technique)focus('decision','창작 기법을 선택해주세요.');
      if(!dq&&!pre&&!ready('checks'))focus('checks','필수 제출 요건을 확인해주세요.');
      }
      if(!dq&&(!needsDecision||decision.status==='정상')){
        if(kind==='sensory'&&!R.checkTaste.every(k=>state.checks.includes(k)))focus('notes','지정 제품과 두 잔의 제공량을 확인해주세요.');
        for(const [key,title] of defs)if(!ready(key))focus(key,title+' 점수를 선택해주세요.');
      }
    }
    async function submit(){
      if(preview||locked){box.close();return;}
      if(saving)return;
      try{
        validate();
        if(owner!==_judge.judgeToken)throw new Error('로그인이 변경되었습니다. 화면을 다시 열어주세요.');
    if(a.photoRevision&&!photo)throw new Error('등록된 사진을 확인한 뒤 제출해주세요.');
        const text=art.cup(number)+' · '+label(round,seat)+(ticket?' · '+ticket.name:'');
        if(!confirm(text+'\n개인 점수 '+total().toFixed(1)+' / '+max+'점\n'+(penalty()?penalty()+'\n':'')+(paper?'같은 심사위원의 기존 기록이 있으면 교체합니다.\n':'')+'저장할까요?'))return;
        saving=true;box.querySelector('footer .primary').textContent='저장 중…';box.inert=true;
        let result;
        if(edit){
          const updates={kcac27:state,revision:edit.revision};
          const actor=onlyDecision?(ticket?{...auth(),reviewScope:'manage'}:auth()):reviewActorPayload_('KCAC');
          result=pre?await rpc('updateReviewRow','KCAC',edit.rowIndex,updates,'수정완료','',actor):
            await rpc('resubmitFinalEvaluations',{competitionCode:'KCAC',round,entries:[{rowIndex:edit.rowIndex,revision:edit.revision,updates}]},actor);
        }else{
          result=await rpc('submitScores',{competitionCode:'KCAC',round,mode:'judge',judgeToken:ticket?.token||owner,clientSubmissionId:id,
        participantId:a.rowIndex,photoRevision:a.photoRevision||'',kcac27:{...state,team,seat,order},rows:[{data:[number]}]});
        }
        try{localStorage.removeItem(draftKey);}catch{}
        if(paper&&window.parent!==window)window.parent.postMessage({type:'kcl-paper-submitted',inserted:result.inserted||1},location.origin);
        box.close();
        if(owner===_judge.judgeToken)after?.(pre&&head&&!needsDecision?'저장 완료 · 3인 채점 후 판정해주세요.':'저장 완료 · '+text);
      }catch(ex){
        if(saving){box.inert=false;saving=false;render();}
        error(box,ex.message||'저장 실패 · 입력 내용은 유지됩니다.');
      }
    }
    box.oninput=ev=>{
      const el=ev.target,data=el.dataset;
      if(el.matches('[data-kc-score]'))return setPoint(el.value);
      if(el.matches('[data-kc-lock]')){
        locks[steps[index].key]=el.checked;
        syncScore();save();return;
      }
      if(data.note)state.notes[data.note]=el.value;
      if(el.hasAttribute('data-comment'))state.comment=el.value;
      if(data.check)state.checks=el.checked?[...new Set([...state.checks,data.check])]:state.checks.filter(v=>v!==data.check);
      if(data.decision){
        const key=data.decision;
        decision[key]=el.type==='checkbox'?el.checked:key==='pairs'?(/^\d+$/.test(el.value)?Number(el.value):null):el.value;
        if(key==='status'){delete decision.reason;render();}
      }
      save();hint();
    };
    box.onkeydown=ev=>{
      if(ev.target.matches('[data-kc-score]')&&['Enter',' '].includes(ev.key)){
        ev.preventDefault();setPoint(ev.target.value);
      }
    };
    // Some mobile browsers send neither input nor click on a stationary thumb.
    // Only an intentional tap on the unset midpoint can commit that initial 3.
    let thumbTap;
    box.onpointerdown=ev=>{
      thumbTap=ev.isPrimary&&ev.button===0&&ev.target.matches('[data-kc-score]:enabled[data-unset=true]')?ev:null;
    };
    box.onpointercancel=()=>{thumbTap=null;};
    box.onpointerup=ev=>{
      const start=thumbTap;thumbTap=null;
      if(!start||ev.target!==start.target||ev.pointerId!==start.pointerId||ev.target.dataset.unset!=='true')return;
      const rect=ev.target.getBoundingClientRect();
      if(Math.abs(ev.clientX-rect.left-rect.width/2)<=16&&Math.hypot(ev.clientX-start.clientX,ev.clientY-start.clientY)<=8)setPoint(ev.target.value);
    };
    box.onclick=ev=>{
      if(ev.target.matches('[data-kc-score]')&&ev.target.dataset.unset==='true'&&ev.detail===0)return setPoint(ev.target.value);
      const b=ev.target.closest('[data-step],[data-point],[data-action]');
      if(!b||saving)return;
      const {action,step,point}=b.dataset;
      if(step!=null){move(Number(step));return;}
      if(point!=null)return setPoint(point);
      if(action==='close')box.requestExit();
      if(action==='prev')move(index-1);
      if(action==='next')index===steps.length-1?submit():move(index+1);
      if(action==='tags')chooseTags(steps[index].key);
      if(action==='photo')showPhoto();
    };
    let touch;
    box.ontouchstart=ev=>{touch=ev.touches.length===1&&!ev.target.closest('input,select,textarea,.kc-scale')?ev.touches[0]:null;};
    box.ontouchcancel=()=>{touch=null;};
    box.ontouchend=ev=>{
      if(!touch||saving)return;
      const end=ev.changedTouches[0],dx=end.clientX-touch.clientX,dy=end.clientY-touch.clientY;
      touch=null;
      if(Math.abs(dx)>55&&Math.abs(dx)>Math.abs(dy)*1.6)move(index+(dx<0?1:-1));
    };
    box.requestExit=()=>{
      if(saving)return;
      if(draftable&&!confirm((storageWarning?'임시저장에 실패했습니다. 입력이 사라질 수 있습니다.':'아직 제출하지 않은 평가입니다.')+'\n평가를 닫고 돌아갈까요?'))return;
      if(draftable)save();
      box.close();
    };
    box.oncancel=ev=>{ev.preventDefault();box.requestExit();};
    render();
  if(a.photoRevision)loadPhoto();
  }
window.KCLArt=Object.freeze({open,preview,review,manage,photos:art.manage});
})();
