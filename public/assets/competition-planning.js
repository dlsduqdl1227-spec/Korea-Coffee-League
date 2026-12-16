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
  const prelim2027={MOB:['06-02','06-04'],KBC:['06-09','06-11'],IKRC:['06-16','06-18'],MOC:['06-23','06-25'],KTCC:['06-30','07-02']};
  const formats={KTCC:['points','점수 순위','토너먼트'],IKRC:['seed','Seed to Cup 단독','로스팅 + Seed to Cup']};
  function create(competitionCode,actor,team=false){
    const root=make('section',null,'competition-planning');
    if(!team)root.dataset.workspaceCompetition=competitionCode;
    root.dataset.planningCode=competitionCode;
    const form=make('form'),status=make('p','일정을 불러오고 있습니다.','planning-status');
    status.setAttribute('role','status');
    const buttons=make('div',null,'planning-actions'),save=btn('일정·진출 기준 저장',true),reload=btn('다시 불러오기');
    save.type='submit';save.disabled=true;
    buttons.append(save,reload);form.append(buttons);
    const body=make('div',null,'planning-body'),result=make('section',null,'planning-advancement');
    body.append(form,status,result);
    root.append(body);
    let model=null,busy=false,dirty=false,current=null,readDates=new Map(),readRules=new Map(),target=null,preview=null;
    let automatic,manual,manualRound,manualDay,manualOpen,finalFormat,openingTouched=false;
    const unit=competitionCode==='KTCC'?'팀':'명';
    const request=(name,input)=>KCLAccount.rpc(name,[{competitionCode,...input},actor()]);
    function tell(message,error=false){status.textContent=message;status.dataset.error=String(error);}
    function controls(){
      for(const child of form.querySelectorAll('input,button,select'))child.disabled=busy||(!model&&child===save);
      if(target)target.disabled=busy||!model;
      if(preview)preview.disabled=busy||dirty||!model;
      if(current)current.disabled=busy||dirty;
    }
    function state(value){busy=value;root.setAttribute('aria-busy',String(value));controls();}
    function allowDiscard(){return !current?.querySelector('.planning-candidates input:checked')||confirm('체크한 진출자 선택을 취소할까요?');}
    function clearPreview(){
      current?.remove();current=null;
      if(!dirty)delete root.dataset.edited;
      if(preview)preview.textContent='진출자 선택';
    }
    function stale(){dirty=true;controls();tell('수정한 내용을 저장하면 최신 순위로 진출자를 확인할 수 있습니다.');}
    function renderPlanning(){
      clearPreview();readDates=new Map();readRules=new Map();openingTouched=false;
      const dates=fieldset('일정 · 평가 오픈'),rules=fieldset('진출 기준');
      rules.append(make('p','인원을 비워두면 직접 선택합니다.','planning-note'));
      const limits=make('div',null,'planning-fields');rules.append(limits);
      dates.append(make('p','저장한 기간에 평가가 열립니다. 하루만 진행하면 시작일만 입력하세요. 한국 시간 기준입니다.','planning-note'));
      if(prelim2027[competitionCode]){
        const [start,end]=prelim2027[competitionCode].map(value=>'2027-'+value);
        const preset=btn('2027 예선안 불러오기 · '+start.slice(5).replace('-','/')+' – '+end.slice(5).replace('-','/'));
        preset.onclick=()=>{
          const fields=readDates.get('예선');
          if((fields.start.value||fields.end.value)&&!confirm('이 화면의 예선 날짜를 2027년 일정안으로 바꿀까요? 저장 전까지 운영에는 반영되지 않습니다.'))return;
          fields.start.value=start;fields.end.value=end;
          fields.start.dispatchEvent(new Event('input',{bubbles:true}));
          tell('예선 날짜만 불러왔습니다. 결선 방식과 오픈 설정을 확인한 뒤 저장하세요.');
        };
        dates.append(preset,make('p','예비 주간 7/7–9 · 결선 행사 9/22–25, 킨텍스. 실제 경기일은 별도로 지정하세요.','planning-note'));
      }
      model.rounds.forEach((round,index)=>{
        const range=make('div',null,'planning-fields'),start=date(),end=date();
        start.value=model.plan.dates[round].start;end.value=model.plan.dates[round].end;
        for(const field of [start,end])field.addEventListener('input',()=>{
          if(model.evaluation?.mode!=='schedule'&&!openingTouched&&field.value){automatic.checked=true;updateOpeningControls();}
        });
        range.append(label(round+' 시작일',start),label(round+' 종료일 (선택)',end));dates.append(range);
        if(competitionCode==='KBC'&&round==='본선')dates.append(make('p','본선은 날짜별로 배정된 선수를 표시합니다.','planning-note'));
        readDates.set(round,{start,end});
        if(!index)return;
        const finalKbc=competitionCode==='KBC'&&round==='결선';
        const limit=integer(1,finalKbc?6:400);
        const rule=model.plan.advancement[round];
        limit.value=finalKbc?6:rule.limit||'';limit.placeholder='직접 선택';limit.readOnly=finalKbc;
        limits.append(label(round+' 진출 '+(unit==='팀'?'팀 수':'인원'),limit));
        readRules.set(round,limit);
      });
      const evaluation=model.evaluation||{mode:'legacy',round:model.rounds[0],open:false};
      if(formats[competitionCode]){
        const [value,title,legacy]=formats[competitionCode];
        finalFormat=make('select');
        finalFormat.add(new Option(legacy+' (기존)',''));
        finalFormat.add(new Option(title+' (2027안)',value));
        finalFormat.value=model.plan.finalFormat||'';
        dates.append(label('결선 방식',finalFormat),make('p',competitionCode==='IKRC'
          ?'2027안은 로스팅 없이 Seed to Cup만 진행합니다. 시연 중 공식 앱 외 사용 금지.'
          :'2027안은 대진 없이 총점순으로 집계합니다. 소속이 달라도 개인끼리 팀을 구성할 수 있습니다.','planning-note'));
      }
      const stateLabel=evaluation.round+(evaluation.eventDate?' · '+evaluation.eventDate:'');
      const openingStatus=evaluation.open?stateLabel+' 평가 중':evaluation.next?`평가 닫힘 · 다음 ${evaluation.next.round} ${evaluation.next.date}`:'평가 닫힘';
      dates.append(make('p',openingStatus,'planning-note planning-opening-status'));
      automatic=Object.assign(make('input'),{type:'checkbox',checked:evaluation.mode==='schedule'});
      const autoLabel=label('일정에 맞춰 평가 자동 오픈',automatic);autoLabel.className='planning-ack';dates.append(autoLabel);
      manual=make('div',null,'planning-fields');
      manualRound=make('select');model.rounds.forEach(round=>manualRound.add(new Option(round,round)));
      manualRound.setAttribute('aria-label','평가 구분');
      manualRound.value=evaluation.round||model.rounds[0];
      manualOpen=Object.assign(make('input'),{type:'checkbox',checked:evaluation.open});
      const openLabel=label('평가 열기',manualOpen);openLabel.className='planning-ack';
      manual.append(label('평가 구분',manualRound));
      if(competitionCode==='KBC'){
        manualDay=date();manualDay.value=evaluation.eventDate||model.plan.dates.본선?.start||'';
        manual.append(label('본선 평가 날짜',manualDay));
      }
      manual.append(openLabel);dates.append(manual);
      automatic.oninput=()=>{openingTouched=true;updateOpeningControls();};
      manualRound.oninput=()=>{openingTouched=true;updateOpeningControls();};
      manualOpen.oninput=()=>{openingTouched=true;};
      if(manualDay)manualDay.oninput=()=>{openingTouched=true;};
      form.replaceChildren(dates,rules,buttons);
      target=make('select');
      model.rounds.slice(1).forEach((round,index)=>{
        const option=make('option',model.rounds[index]+' → '+round);option.value=round;target.appendChild(option);
      });
      target.onchange=function(){
        if(!allowDiscard()){target.value=current.dataset.target;return;}
        clearPreview();tell('');controls();
      };
      preview=btn('진출자 선택');preview.onclick=showPreview;
      const tools=make('div',null,'planning-preview-controls');
      tools.append(label('진출 단계',target),preview);
      result.replaceChildren(make('h4','진출자 관리'),tools);
      updateOpeningControls();controls();
    }
    function updateOpeningControls(){
      manual.hidden=automatic.checked;
      if(manualDay)manualDay.closest('label').hidden=manualRound.value!=='본선';
    }
    async function load(){
      if(busy)return;
      if(dirty&&!confirm('저장하지 않은 일정 변경을 취소하고 다시 불러올까요?')||!allowDiscard())return;
      state(true);tell('일정을 불러오고 있습니다.');
      try{
        const res=await request('getCompetitionPlanning',{});
        if(!res.success)throw Error(res.message);
        model=res;dirty=false;delete root.dataset.edited;renderPlanning();tell('');
      }catch(error){tell(error.message||'일정을 불러오지 못했습니다. 다시 시도해주세요.',true);}
      finally{
        state(false);
        if(!team&&!root.hidden&&root.closest('#admin-section-planning.active'))window.KCLAdminFlow?.ready();
      }
    }
    form.oninput=()=>{root.dataset.edited='true';stale();};
    form.onsubmit=async event=>{
      event.preventDefault();if(!model||busy||!allowDiscard())return;
      const plan={dates:{},advancement:{}};
      if(finalFormat)plan.finalFormat=finalFormat.value;
      readDates.forEach(({start,end},round)=>plan.dates[round]={start:start.value,end:end.value});
      readRules.forEach((limit,round)=>plan.advancement[round]={...model.plan.advancement[round],limit:Number(limit.value)});
      if(automatic.checked)plan.opening={mode:'schedule'};
      else if(openingTouched||model.plan.opening)plan.opening={mode:'manual',round:manualRound.value,open:manualOpen.checked,...(manualDay&&manualRound.value==='본선'?{eventDate:manualDay.value}:{})};
      clearPreview();state(true);tell('선택한 대회의 일정과 기준을 저장합니다.');
      const chosen=target.value;
      try{
        const res=await request('saveCompetitionPlanning',{plan,revision:model.revision});
        if(!res.success)throw Error(res.message);
        const previous=model.evaluation,previousFormat=model.plan.finalFormat;
        model=res;dirty=false;delete root.dataset.edited;renderPlanning();target.value=chosen;tell(res.message);
        if(previousFormat!==model.plan.finalFormat||['round','open','eventDate','mode'].some(key=>previous?.[key]!==res.evaluation?.[key])){
          window.dispatchEvent(new CustomEvent('kcl:evaluation-schedule-saved',{detail:{competitionCode,team,message:res.message}}));
        }
      }catch(error){tell(error.message||'저장하지 못했습니다. 입력은 그대로 유지됩니다.',true);}
      finally{state(false);}
    };
    async function showPreview(){
      if(busy||dirty)return;
      if(!allowDiscard())return;
      clearPreview();state(true);tell('공식 순위와 등록 명단을 확인합니다.');
      try{
        const res=await request('getCompetitionAdvancement',{targetRound:target.value});
        if(!res.success)throw Error(res.message);
        if(!res.candidates?.length){tell(res.message,true);return;}
        tell('');renderSelection(res);
        preview.textContent='명단 새로고침';
      }catch(error){tell(error.message||'명단을 확인하지 못했습니다. 다시 시도해주세요.',true);}
      finally{state(false);}
    }
    function renderSelection(data){
      const block=fieldset(data.sourceRound+' 순위 · '+data.candidates.length+unit);
      current=block;block.className='planning-result';block.dataset.target=data.targetRound;
      const group=make('div',null,'planning-picks'),list=make('ol',null,'planning-candidates');
      list.setAttribute('aria-label',data.sourceRound+' 1위부터 전체 순위');
      const count=make('strong'),only=btn('선택만 보기'),reset=btn('선택 해제');
      const search=Object.assign(make('input'),{type:'search',placeholder:data.candidates[0].name?'이름·소속·번호 검색':'참가번호 검색'});
      search.setAttribute('aria-label',search.placeholder);
      const empty=make('li','표시할 대상이 없습니다.','planning-note');
      const apply=btn(data.targetRound+' 진출 확정',true),checks=[];
      const selected=new Set();
      let chosenOnly=false;
      const max=data.limit||400;
      const items=data.candidates.map(row=>{
        const li=make('li'),box=Object.assign(make('input'),{type:'checkbox',value:row.key});
        const title=row.name||'참가번호 '+row.sourceNumber;
        const pick=make('label'),detail=make('span');
        const note=make('small',[row.affiliation,row.name?row.sourceNumber+'번':'',row.score+'점'].filter(Boolean).join(' · '));
        detail.append(make('strong',title),note);
        if(row.reservedDay===-1)detail.append(make('small','본선 배정 날짜 확인 필요'));
        pick.append(box,make('b',row.rank+'위'),detail);li.append(pick);list.append(li);
        box.onchange=()=>{if(box.checked)selected.add(row.key);else selected.delete(row.key);update();};
        return {li,box,row,match:[title,row.affiliation,row.sourceNumber].join(' ').toLowerCase()};
      });
      list.append(empty);
      function update(){
        if(selected.size)root.dataset.edited='true';else if(!dirty)delete root.dataset.edited;
        let visible=0;
        const query=search.value.trim().toLowerCase();
        for(const {li,box,row,match} of items){
          box.checked=selected.has(row.key);
          box.disabled=row.reservedDay===-1||(!box.checked&&selected.size>=max);
          li.hidden=(chosenOnly&&!box.checked)||!match.includes(query);
          if(!li.hidden)visible++;
        }
        empty.hidden=visible!==0;
        reset.disabled=!selected.size;
        only.setAttribute('aria-pressed',String(chosenOnly));
        only.textContent=chosenOnly?'전체 보기':'선택만 보기';
        count.textContent=selected.size+(data.limit?' / '+max:'')+unit+' 선택';
        apply.disabled=!data.ready||!selected.size||!!data.limit&&selected.size!==max||checks.some(c=>!c.checked);
      }
      function acknowledge(text){
        const box=Object.assign(make('input'),{type:'checkbox'});
        box.onchange=update;checks.push(box);
        const field=label(text,box);field.className='planning-ack';block.append(field);
      }
      function showAll(){chosenOnly=false;search.value='';update();}
      search.oninput=update;
      only.onclick=()=>{chosenOnly=!chosenOnly;search.value='';update();};
      reset.onclick=()=>{selected.clear();showAll();};
      if(data.ready&&data.limit&&!data.cutoffTie){
        const top=btn('상위 '+max+unit+' 선택');
        top.onclick=()=>{
          selected.clear();
          items.slice(0,max).forEach(({row})=>{if(row.reservedDay!==-1)selected.add(row.key);});
          showAll();
        };
        group.append(top);
      }
      group.append(only,reset);
      count.setAttribute('aria-live','polite');
      if(!data.ready||data.cutoffTie)block.append(make('p',data.message,'planning-note'));
      else if(data.limit)block.append(make('p',data.limit+unit+'을 선택하세요. 교체하려면 먼저 체크를 해제하세요.','planning-note'));
      if(data.disqualifiedCount)block.append(make('p','실격 '+data.disqualifiedCount+unit+' 제외','planning-note'));
      if(data.unrankedCount)acknowledge('순위에 없는 '+data.unrankedCount+unit+'을 확인했습니다. 이번 배정에서 제외합니다.');
      if(data.cutoffTie)acknowledge('진출 기준에 동점이 있어 판정 결과와 대조했습니다.');
      const footer=make('div',null,'planning-submit');
      footer.append(count,apply);
      const feedback=make('p',null,'planning-status');feedback.setAttribute('role','alert');
      block.append(make('p','선택한 명단은 순위 역순으로 자동 배정됩니다.','planning-note'),search,group,list,footer,feedback);
      result.append(block);update();
      apply.onclick=async()=>{
        if(busy||dirty||!data.ready||apply.disabled||current!==block)return;
        const picks=data.candidates.filter(row=>selected.has(row.key)).reverse();
        const names=picks.map((row,i)=>{
          const day=row.reservedDay||Math.floor(i*Math.min(picks.length,data.days.length)/picks.length)+1;
          return (data.days[day-1]?data.days[day-1]+' · ':'')+(row.name||'참가번호 '+row.sourceNumber);
        });
        const summary=names.length<=12?names.join('\n'):names.slice(0,5).join(', ')+' 외 '+(names.length-5)+unit;
        if(!confirm(competitionCode+' · '+data.sourceRound+' → '+data.targetRound+' '+picks.length+unit+'을 확정할까요?\n\n'+summary+'\n\n이전 경기 점수는 이월되지 않습니다.'))return;
        state(true);feedback.textContent='진출 명단을 저장합니다.';
        try{
          const res=await request('applyCompetitionAdvancement',{targetRound:data.targetRound,revision:data.revision,
            selectedKeys:[...selected],confirmed:true,confirmUnranked:!!data.unrankedCount,confirmTie:!!data.cutoffTie});
          if(res.success||res.stale){clearPreview();tell(res.message,!res.success);}
          else feedback.textContent=res.message||'진출 명단을 저장하지 못했습니다.';
        }catch{feedback.textContent='연결 상태를 확인하고 명단을 다시 확인해주세요.';}
        finally{state(false);}
      };
    }
    reload.onclick=load;
    root.loadCompetitionPlanning=()=>{if(!model&&!busy)load();};
    if(!team){
      const link=make('a','선수별 일정·경연순서','planning-schedule-link');
      link.href=KCLAdminFlow.routes(competitionCode).schedule;
      body.append(link);
    }
    return root;
  }
  function activateSelection(){
    const panel=document.getElementById('admin-section-planning');
    if(!panel?.classList.contains('active'))return;
    panel.querySelector(selectable+':not([hidden])')?.loadCompetitionPlanning();
  }
  window.KCLCompetitionPlanning={create,activateSelection};
})();
