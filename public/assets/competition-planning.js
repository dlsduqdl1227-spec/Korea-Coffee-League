(function(){
  'use strict';
  const make=(tag,content,cls)=>{
    const el=document.createElement(tag);
    if(content)el.textContent=content;
    if(cls)el.className=cls;
    return el;
  };
  const btn=(text,primary=false)=>{const el=make('button',text,primary?'btn':'btn-outline');el.type='button';return el;};
  const label=(text,control)=>{const el=make('label');el.append(make('span',text),control);return el;};
  const fieldset=text=>{const el=make('fieldset');el.appendChild(make('legend',text));return el;};
  const date=()=>Object.assign(make('input'),{type:'date',min:'2000-01-01',max:'2099-12-31'});
  const integer=(min,max)=>Object.assign(make('input'),{type:'number',inputMode:'numeric',min,max,step:'1'});
  const selectable='.competition-planning[data-workspace-competition]';
  function create(competitionCode,actor,team=false){
    const root=make(team?'details':'section',null,'competition-planning');
    if(team)root.appendChild(make('summary','일정·진출 관리'));
    else root.dataset.workspaceCompetition=competitionCode;
    root.dataset.planningCode=competitionCode;
    const form=make('form'),status=make('p','일정을 불러오고 있습니다.','planning-status');
    status.setAttribute('role','status');
    const buttons=make('div',null,'planning-actions'),save=btn('일정·진출 기준 저장',true),reload=btn('다시 불러오기');
    save.type='submit';save.disabled=true;
    buttons.append(save,reload);form.append(buttons);
    const body=make('div',null,'planning-body'),result=make('section',null,'planning-advancement');
    body.append(form,status,result);
    root.append(body);
    let model=null,busy=false,dirty=false,current=null,readDates=new Map(),readRules=new Map(),target=null,preview=null,apply=null,unranked=null;
    const request=(name,input)=>KCLAccount.rpc(name,[{competitionCode,...input},actor()]);
    function tell(message,error=false){status.textContent=message;status.dataset.error=String(error);}
    function controls(){
      for(const child of form.querySelectorAll('input,button'))child.disabled=busy||(!model&&child===save);
      if(target)target.disabled=busy||!model;
      if(preview)preview.disabled=busy||dirty||!model;
      if(apply)apply.disabled=busy||!current?.ready||!!(unranked&&!unranked.checked);
      if(unranked)unranked.disabled=busy;
    }
    function state(value){busy=value;root.setAttribute('aria-busy',String(value));controls();}
    function clearPreview(){current=null;unranked=null;apply=null;const old=result.querySelector('.planning-result');if(old)old.remove();}
    function stale(){clearPreview();dirty=true;controls();tell('수정한 내용을 저장하면 최신 순위로 진출자를 확인할 수 있습니다.');}
    function renderPlanning(){
      clearPreview();readDates=new Map();readRules=new Map();
      const dates=fieldset('경기 일정'),rules=fieldset('진출 기준');
      dates.append(make('p','여러 날 진행할 때만 종료일을 입력하세요. 일정 저장으로 대회가 열리지는 않습니다.','planning-note'));
      model.rounds.forEach((round,index)=>{
        const range=make('div',null,'planning-fields'),start=date(),end=date();
        start.value=model.plan.dates[round].start;end.value=model.plan.dates[round].end;
        range.append(label(round+' 시작일',start),label(round+' 종료일 (선택)',end));dates.append(range);
        if(competitionCode==='KBC'&&round==='본선')dates.append(make('p','두 날짜가 다르면 경연 역순으로 1·2일차에 절반씩 배정합니다. 날짜를 하나만 입력하면 전원 1일차입니다.','planning-note'));
        readDates.set(round,{start,end});
        if(!index)return;
        const finalKbc=competitionCode==='KBC'&&round==='결선';
        const numbers=make('div',null,'planning-fields'),limit=integer(1,finalKbc?6:400),firstNumber=integer(1,99999);
        const rule=model.plan.advancement[round];
        limit.value=rule.limit||'';limit.placeholder=finalKbc?'6명':'진출 인원';
        firstNumber.value=rule.firstNumber;firstNumber.required=true;firstNumber.readOnly=finalKbc;
        numbers.append(label(round+' 진출 인원',limit),label(round+' 첫 배정 번호',firstNumber));
        rules.append(make('p',model.rounds[index-1]+' 순위 → '+round,'planning-note'),numbers);
        readRules.set(round,{limit,firstNumber});
      });
      form.replaceChildren(dates,rules,buttons);
      target=make('select');
      model.rounds.slice(1).forEach((round,index)=>{
        const option=make('option',model.rounds[index]+' → '+round);option.value=round;target.appendChild(option);
      });
      target.onchange=function(){clearPreview();tell('선택한 회차의 진출 예정 명단을 확인할 수 있습니다.');controls();};
      preview=btn('순위에서 진출자 확인');preview.onclick=showPreview;
      const tools=make('div',null,'planning-preview-controls');
      tools.append(label('배정할 회차',target),preview);
      result.replaceChildren(make('h4','진출 명단 배정'),
        make('p','동점이나 번호 연결 문제는 확인이 필요합니다. 기존 명단과 평가 기록은 덮어쓰지 않습니다.','planning-note'),tools);
      controls();
    }
    async function load(){
      if(busy)return;
      if(dirty&&!confirm('저장하지 않은 일정 변경을 취소하고 다시 불러올까요?'))return;
      state(true);tell('일정을 불러오고 있습니다.');
      try{
        const res=await request('getCompetitionPlanning',{});
        if(!res.success)throw Error(res.message);
        model=res;dirty=false;delete root.dataset.edited;renderPlanning();tell('');
      }catch(error){tell(error.message||'일정을 불러오지 못했습니다. 다시 시도해주세요.',true);}
      finally{state(false);}
    }
    form.oninput=()=>{root.dataset.edited='true';stale();};
    form.onsubmit=async event=>{
      event.preventDefault();if(!model||busy)return;
      const plan={dates:{},advancement:{}};
      readDates.forEach(({start,end},round)=>plan.dates[round]={start:start.value,end:end.value});
      readRules.forEach(({limit,firstNumber},round)=>plan.advancement[round]={limit:Number(limit.value),firstNumber:Number(firstNumber.value)});
      clearPreview();state(true);tell('선택한 대회의 일정과 기준을 저장합니다.');
      const chosen=target.value;
      try{
        const res=await request('saveCompetitionPlanning',{plan,revision:model.revision});
        if(!res.success)throw Error(res.message);
        model=res;dirty=false;delete root.dataset.edited;renderPlanning();target.value=chosen;tell(res.message);
      }catch(error){tell(error.message||'저장하지 못했습니다. 입력은 그대로 유지됩니다.',true);}
      finally{state(false);}
    };
    async function showPreview(){
      if(busy||dirty)return;
      clearPreview();state(true);tell('공식 순위와 등록 명단을 대조하는 중입니다.');
      try{
        const res=await request('getCompetitionAdvancement',{targetRound:target.value});
        if(!res.success)throw Error(res.message);
        current=res;tell(res.message,!res.ready);
        if(!res.candidates.length)return;
        const block=make('div',null,'planning-result'),list=make('ol',null,'planning-candidates');
        list.setAttribute('aria-label','진출 예정 경연 순서');
        res.candidates.forEach(row=>{
          const li=make('li'),detail=make('div');
          const names=[row.name,row.affiliation].filter(Boolean).join(' · ');
          detail.append(make('strong',names||'참가자 '+row.sourceNumber),
            make('small',res.sourceRound+' '+row.rank+'위 · '+row.sourceNumber+'번 · '+row.score+'점'));
          if(row.schedule?.date)detail.append(make('small',row.schedule.day+'일차 · '+row.schedule.date));
          li.append(make('b',row.number+'번'),detail);list.appendChild(li);
        });
        block.append(make('h5',res.targetRound+' 진출 예정'),list);
        if(res.disqualifiedCount)block.append(make('p','실격 '+res.disqualifiedCount+'명·팀 제외','planning-note'));
        if(res.unrankedCount){
          unranked=Object.assign(make('input'),{type:'checkbox'});unranked.onchange=controls;
          const acknowledgement=label('순위에 없는 '+res.unrankedCount+'명·팀을 확인했습니다. 이번 배정에서 제외합니다.',unranked);
          acknowledgement.className='planning-ack';block.append(acknowledgement);
        }
        if(res.ready){apply=btn(res.candidates.length+'명·팀 배정',true);apply.onclick=commit;block.append(apply);}
        result.append(block);
      }catch(error){tell(error.message||'순위를 확인하지 못했습니다. 다시 시도해주세요.',true);}
      finally{state(false);}
    }
    async function commit(){
      const plan=current;
      if(busy||!plan?.ready||unranked&&!unranked.checked)return;
      if(!confirm(plan.sourceRound+' 심사를 마쳤다면 '+plan.targetRound+' 진출자 '+plan.candidates.length+'명·팀을 배정할까요? 이전 경기 점수와 코멘트는 유지됩니다.'))return;
      const confirmUnranked=!!unranked?.checked;
      state(true);tell('확인한 진출 명단을 배정하고 있습니다.');
      try{
        const res=await request('applyCompetitionAdvancement',{targetRound:plan.targetRound,revision:plan.revision,confirmed:true,confirmUnranked});
        clearPreview();tell(res.message||'배정 결과를 확인하지 못했습니다.',!res.success);
      }catch(error){clearPreview();tell(error.message||'연결을 확인한 뒤 명단을 다시 확인해주세요.',true);}
      finally{state(false);}
    }
    reload.onclick=load;
    root.loadCompetitionPlanning=()=>{if(!model&&!busy)load();};
    if(team)root.addEventListener('toggle',()=>{if(root.open)root.loadCompetitionPlanning();});
    return root;
  }
  function activateSelection(){
    const panel=document.getElementById('admin-section-planning');
    if(!panel?.classList.contains('active'))return;
    panel.querySelector(selectable+':not([hidden])')?.loadCompetitionPlanning();
  }
  window.KCLCompetitionPlanning={create,activateSelection};
})();
