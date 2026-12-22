(function(){
  'use strict';
  window.parseKcrStationCupNumbers_=function(text){
    var values=String(text||'').trim().split(/[\s,，]+/).filter(Boolean);
    if(!values.length||values.length>20||values.some(function(n){return !/^\d+$/.test(n)||Number(n)<1||Number(n)>999;}))
      return {ok:false,message:'1~999 사이 컵번호를 1~20개 입력해주세요.'};
    var numbers=values.map(function(n){return String(Number(n));});
    if(new Set(numbers).size!==numbers.length)return {ok:false,message:'중복된 컵번호를 제거해주세요.'};
    return {ok:true,numbers:numbers};
  };
  window.parseIkrcStationCupNumbers_=function(text,stationPrefix){
    const prefix=String(stationPrefix||'').toUpperCase()+'-';
    const parts=String(text||'').toUpperCase().trim().split(/[\s,，]+/).filter(Boolean);
    const numbers=parts.map(value=>value.startsWith(prefix)?value.slice(prefix.length):value);
    if(!numbers.length||numbers.length>50||numbers.some(value=>!/^\d+$/.test(value)||Number(value)<1||Number(value)>99))
      return {ok:false,message:'스테이션 코드가 일치하는 1~99 사이 번호를 1~50개 입력해주세요.'};
    const normalized=numbers.map(value=>String(Number(value)));
    if(new Set(normalized).size!==numbers.length)return {ok:false,message:'중복된 컵번호를 제거해주세요.'};
    return {ok:true,numbers:normalized};
  };
  function config(){return (_configs||[]).filter(function(c){return c.code==='KCR';})[0];}
  function pane(panel,key){
    panel.dataset.stationView=key;
    panel.querySelectorAll('[data-station-pane]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.stationPane===key)));
    if(key==='batch')batchPlan(panel);
    else window.refreshStationSelection_(panel);
  }
  function selectable(panel){
    const rows=Array.from(panel.querySelectorAll('[data-ikrc-station-row]'));
    return rows.filter(row=>{
      const input=row.querySelector('[data-station-select]');
      if(!input)return false;
      const day=Number(value(row,'prelimDay'));
      const closed=day&&panel.dataset.kcrRound==='예선'&&panel.querySelector('[data-kcr-close-day="'+day+'"]')?.checked;
      input.disabled=!!closed;
      if(row.hidden||closed)input.checked=false;
      return !row.hidden&&!closed;
    });
  }
  const picked=row=>!!row.querySelector('[data-station-select]:checked');
  window.refreshStationSelection_=function(panel){
    if(!panel)return;
    const bar=panel.querySelector('[data-station-selection]');
    if(!bar)return;
    const rows=selectable(panel),count=rows.filter(picked).length;
    const all=panel.querySelector('[data-station-all]');
    const visible=panel.querySelectorAll('[data-ikrc-station-row]:not([hidden])').length;
    const total=panel.querySelectorAll('[data-ikrc-station-row]').length;
    all.disabled=!rows.length;
    all.textContent=rows.length&&count===rows.length?'선택 해제':visible===total?'전체 선택':'표시 항목 선택';
    bar.hidden=!count;
    bar.querySelector('strong').textContent=count+'개 선택';
  };
  window.removeSelectedKcrStations_=function(panel,rows){
    if(!panel||panel.dataset.saving==='true'||!rows.length)return;
    const allowed=new Set(selectable(panel));
    if(rows.some(row=>!allowed.has(row)))return toast('마감된 스테이션은 삭제할 수 없습니다.',true);
    const list=panel.querySelector('.ikrc-station-config-list');
    const names=rows.slice(0,5).map(row=>row.dataset.stationLabel).join(', ')+(rows.length>5?' 외 '+(rows.length-5)+'개':'');
    if(!confirm(panel.dataset.kcrRound+' · 스테이션 '+rows.length+'개를 목록에서 삭제할까요?\n'+names+
      '\n제출된 평가 기록은 유지됩니다. 스테이션 저장을 누르면 적용됩니다.'))return;
    rows.forEach(row=>row.remove());
    list.dataset.cleared=String(!list.querySelector('[data-ikrc-station-row]'));
    ikrcRenumberStationConfigRows_(list);
    markStationEditorDirty_(list);
    kcrFilterStationConfigRows_(panel);
    batchPlan(panel,true);
    const status=panel.querySelector('[data-station-edit-status]');
    status.textContent=rows.length+'개 삭제 예정 · 스테이션 저장을 눌러주세요.';
    toast(status.textContent);
  };
  document.addEventListener('click',event=>{
    const button=event.target.closest('button[data-station-pane],[data-station-all],[data-station-delete]');
    const panel=button?.closest('[data-kcr-station-manager]');
    if(!panel||panel.dataset.saving==='true')return;
    if(button.dataset.stationPane)return pane(panel,button.dataset.stationPane);
    const rows=selectable(panel);
    if(button.hasAttribute('data-station-delete'))return removeSelectedKcrStations_(panel,rows.filter(picked));
    const checked=!rows.every(picked);
    rows.forEach(row=>row.querySelector('[data-station-select]').checked=checked);
    refreshStationSelection_(panel);
  });
  window.kcrBatchHtml_=function(cfg,stations){
    const options=competitionOptionSettings_(cfg),prelim=cfg.currentRound==='예선';
    const raw=options.kcrStations||{};
    const saved=raw.byRound?.[cfg.currentRound]?.length||raw.stations?.length;
    const last=stations.reduce((n,s)=>s.useForCompetition?Math.max(n,s.end):n,0);
    const processes=KCR_PROCESS_OPTIONS.filter(o=>!!o.season===(options.kcrSeason==='2027-Q1'));
    const selected=processes.find(o=>kcrProcessIsOpen_(cfg,o.key));
    return `<div class="kcr-batch" data-kcr-batch>
      <div class="kcr-batch-head"><strong>컵 일괄 배치</strong>
        <select data-batch-mode aria-label="배치 방식">
          <option value="append">이어 붙이기</option>
          <option value="replace" ${saved?'':'selected'}>전체 다시 배치</option>
        </select>
      </div>
      <div class="kcr-batch-range">
        <label>시작 번호<input type="number" inputmode="numeric" min="1" max="999" data-batch-start value="${saved&&last<999?last+1:1}"></label>
        <label>마지막 번호<input type="number" inputmode="numeric" min="1" max="999" data-batch-end placeholder="예: 200"></label>
        <label>한 번에 (컵)<input type="number" inputmode="numeric" min="1" max="20" data-batch-size value="9"></label>
      </div>
      <div class="kcr-batch-options">
        <label>프로세스<select data-batch-process>${processes.map(o=>'<option value="'+o.value+'"'+(o===selected?' selected':'')+'>'+escHtml(o.label)+'</option>').join('')}</select></label>
        ${prelim?'<label>예선 일차<select data-batch-day><option value="">미지정</option><option value="1">1일차</option><option value="2">2일차</option></select></label>':''}
      </div>
      <div data-batch-preview role="status">마지막 번호를 입력하면 배정 범위가 표시됩니다.</div>
      <button class="btn-outline" type="button" data-batch-apply disabled>목록에 반영</button>
    </div>`;
  };
  function officialNumbers(row){
    if(value(row,'purpose')==='calibration')return [];
    if(value(row,'cupSelection')==='individual'){
      const cups=parseKcrStationCupNumbers_(value(row,'cupNumbers'));
      return cups.ok?cups.numbers.map(Number):null;
    }
    const a=Number(value(row,'start')),b=Number(value(row,'end'));
    return Number.isInteger(a)&&Number.isInteger(b)&&a>=1&&b>=a&&b<=999&&b-a<20?
      Array.from({length:b-a+1},(_,i)=>a+i):null;
  }
  function batchPlan(panel,resetStart=false){
    const box=panel.querySelector('[data-kcr-batch]');
    if(!box)return;
    const get=key=>box.querySelector('[data-batch-'+key+']');
    const output=get('preview'),apply=get('apply');
    const rows=Array.from(panel.querySelectorAll('[data-ikrc-station-row]'));
    const replace=get('mode').value==='replace',offset=replace?0:rows.length;
    const day=Number(get('day')?.value)||null;
    const process=get('process').value;
    const assigned=replace?[]:rows.map(officialNumbers);
    if(resetStart)get('start').value=1+assigned.reduce((n,set)=>set?Math.max(n,...set):n,0);
    const start=Number(get('start').value),end=Number(get('end').value),size=Number(get('size').value);
    apply.disabled=true;
    const warn=msg=>{output.textContent=msg;};
    if(replace&&rows.some(row=>row.querySelector('fieldset[disabled]')))
      return warn('마감된 스테이션은 다시 배치할 수 없습니다. 이어 붙이기를 선택하세요.');
    if(day&&panel.querySelector('[data-kcr-close-day="'+day+'"]')?.checked)return warn('마감된 일차입니다. 다른 일차를 선택하세요.');
    const toggle=document.getElementById(panel.dataset.kcrPrefix+'-kcr-process-'+kcrProcessKeyFromValue_(process)+'-KCR');
    if(!toggle?.checked)return warn('사용할 프로세스를 운영 설정에서 켜주세요.');
    if(!get('end').value)return warn('마지막 번호를 입력하면 배정 범위가 표시됩니다.');
    if(![start,end].every(n=>Number.isInteger(n)&&n>=1&&n<=999)||end<start)return warn('1~999 사이에서 시작 번호부터 순서대로 입력하세요.');
    if(!Number.isInteger(size)||size<1||size>20)return warn('한 번에 1~20컵씩 배치할 수 있습니다.');
    if(assigned.includes(null))return warn('기존 스테이션의 컵번호를 먼저 확인하세요.');
    const conflict=assigned.flat().find(n=>n>=start&&n<=end);
    if(conflict)return warn(conflict+'번 컵이 이미 배정되어 있습니다. 번호 또는 배치 방식을 확인하세요.');
    const total=end-start+1,count=Math.ceil(total/size);
    if(offset+count>KCR_MAX_STATIONS)return warn('최대 '+KCR_MAX_STATIONS+'개입니다. 한 번에 평가할 컵 수를 늘려주세요.');
    const ranges=Array.from({length:count},(_,i)=>({start:start+i*size,end:Math.min(end,start+(i+1)*size-1)}));
    const rangesText=ranges.map((s,i)=>(offset+i+1)+'번: '+s.start+(s.end===s.start?'':'–'+s.end));
    output.textContent=total+'컵 · '+count+'개 스테이션 · 마지막 '+(end-ranges[count-1].start+1)+'컵\n'+
      (count>3?[...rangesText.slice(0,2),'…',rangesText[count-1]]:rangesText).join('  /  ');
    apply.disabled=false;
    return {ranges,process,day,replace,offset};
  }
  function refreshBatch(event){
    const panel=event.target.closest('[data-kcr-station-manager]');
    if(!panel)return;
    if(event.target.matches('[data-station-select],[data-kcr-close-day]')){
      refreshStationSelection_(panel);
      if(event.target.matches('[data-station-select]'))return;
    }
    if(event.target.matches('[data-kcr-day-filter]')){
      const day=panel.querySelector('[data-batch-day]');
      if(day)day.value=event.target.value==='all'?'':event.target.value;
    }
    if(!event.target.matches('[data-kcr-edit-round]'))
      batchPlan(panel,event.target.matches('[data-batch-mode]'));
  }
  document.addEventListener('input',refreshBatch);
  document.addEventListener('change',refreshBatch);
  document.addEventListener('click',function(event){
    const button=event.target.closest('[data-batch-apply]');
    if(!button)return;
    const panel=button.closest('[data-kcr-station-manager]');
    if(panel.dataset.saving==='true')return;
    const plan=batchPlan(panel);
    if(!plan)return;
    const {ranges,process,day,replace,offset}=plan;
    const list=panel.querySelector('.ikrc-station-config-list');
    if(replace&&!confirm(panel.dataset.kcrRound+' 스테이션 '+list.childElementCount+'개를 '+ranges.length+'개로 다시 배치할까요?\n이 라운드의 기존 배치와 저장 전 수정사항이 교체됩니다. 제출 기록은 바뀌지 않습니다.'))return;
    const used=new Set(replace?[]:Array.from(list.children,row=>row.dataset.stationPrefix));
    let prefixIndex=0;
    const html=ranges.map(({start,end},i)=>{
      while(used.has(ikrcDefaultStationPrefix_(prefixIndex)))prefixIndex++;
      const prefix=ikrcDefaultStationPrefix_(prefixIndex++);
      const station={id:'batch-'+crypto.randomUUID(),prefix,start,end,process,prelimDay:day,
        useForCalibration:false,useForCompetition:true};
      return ikrcStationConfigRowHtml_(station,offset+i,'KCR');
    }).join('');
    if(replace)list.innerHTML=html;
    else list.insertAdjacentHTML('beforeend',html);
    panel.querySelector('[data-kcr-day-filter]').value='all';
    ikrcRenumberStationConfigRows_(list);
    markStationEditorDirty_(list);
    kcrFilterStationConfigRows_(panel);
    panel.querySelector('[data-batch-mode]').value='append';
    panel.querySelector('[data-batch-end]').value='';
    batchPlan(panel,true);
    pane(panel,'list');
    const message=ranges.length+'개 배치 완료 · 확인 후 스테이션 저장을 눌러주세요.';
    panel.querySelector('[data-batch-preview]').textContent=message;
    toast(message);
  });
  document.addEventListener('change',function(event){
    if(!event.target.matches('[data-kcr-edit-round]'))return;
    var panel=event.target.closest('[data-kcr-station-manager]'),cfg=config();
    if(cfg)ikrcRenderStationConfigForRound_(panel.dataset.kcrPrefix,cfg,event.target.value,true);
  });
  document.addEventListener('click',async function(event){
    var button=event.target.closest('[data-kcr-save-stations]');if(!button)return;
    var panel=button.closest('[data-kcr-station-manager]'),cfg=config(),round=panel.dataset.kcrRound;
    if(!cfg||panel.dataset.saving==='true')return;
    var parsed=configSelectableOptionsPayload_('KCR',panel.dataset.kcrPrefix,cfg);if(!parsed)return;
    var stations=parsed.kcrStations.byRound[round],list=panel.querySelector('.ikrc-station-config-list');
    var previous=JSON.parse(panel.dataset.loadedStations||'[]'),owner=_judge.judgeToken;
    var previousClosedDays=JSON.parse(panel.dataset.loadedClosedDays||'[]');
    var previousProcesses=JSON.parse(panel.dataset.loadedProcesses||'{}');
    var revision=list.dataset.editRevision||'0',status=panel.querySelector('[data-station-edit-status]');
    panel.dataset.saving='true';button.disabled=true;status.textContent='스테이션 저장 중…';
    const closing=round==='예선'?(parsed.kcrStations.closedPrelimDays||[]).filter(day=>!previousClosedDays.map(Number).includes(day)):[];
    if(closing.length){
      try{
        if(!await KCLEventDesk.check('KCR',[round],adminActorPayload_(),closing))return finish('마감을 취소했습니다.');
        if(!panel.isConnected||_judge?.judgeToken!==owner||revision!==(list.dataset.editRevision||'0'))return finish('설정이 변경되었습니다. 다시 확인해주세요.',true);
      }catch(ex){return finish(ex.message,true);}
    }
    function finish(message,failed){
      panel.dataset.saving='false';button.disabled=false;
      if(panel.isConnected&&_judge&&_judge.judgeToken===owner){status.textContent=message;toast(message,!!failed);}
    }
    google.script.run.withSuccessHandler(function(res){
      if(!res||!res.success){finish(res&&res.message||'저장하지 못했습니다. 입력 내용은 유지됩니다.',true);return;}
      if(!_judge||_judge.judgeToken!==owner)return finish('저장 완료');
      // Update configuration references, never an active evaluation or its draft.
      [(_configs||[]),(_adminConsole&&_adminConsole.configs||[])].forEach(function(configs){
        configs.forEach(function(c){if(c.code==='KCR')c.optionSettings=res.optionSettings;});
      });
      if(panel.isConnected&&panel.dataset.kcrRound===round){
        var saved=kcrStationSettings_({code:'KCR',currentRound:round,optionSettings:res.optionSettings});
        var closedDays=res.optionSettings.kcrStations?.closedPrelimDays||[];
        panel.dataset.loadedStations=JSON.stringify(saved);
        panel.dataset.loadedClosedDays=JSON.stringify(closedDays);
        panel.dataset.loadedProcesses=JSON.stringify(kcrProcessSettings_(cfg));
        if((list.dataset.editRevision||'0')===revision)list.dataset.stationDirty='false';
        if(typeof resetStationCupIdentity_==='function')resetStationCupIdentity_(panel.dataset.kcrPrefix,'KCR',round);
        if((list.dataset.editRevision||'0')===revision&&round==='예선'&&closedDays.join()!==previousClosedDays.join()){
          panel.dataset.saving='false';
          ikrcRenderStationConfigForRound_(panel.dataset.kcrPrefix,cfg,round,true);
        }
      }
      finish(res.message+((list.dataset.editRevision||'0')!==revision?' · 저장 중 바꾼 내용은 다시 저장해주세요.':''));
    }).withFailureHandler(function(){finish('연결을 확인한 뒤 다시 저장해주세요. 입력 내용은 유지됩니다.',true);})
      .saveKcrStationSettings({round:round,stations:stations,previousStations:previous,
        clearRound:!stations.length,
        processes:parsed.kcrProcesses,previousProcesses:previousProcesses,
        ...(round==='예선'?{closedPrelimDays:parsed.kcrStations.closedPrelimDays,previousClosedDays:previousClosedDays}:{})},adminActorPayload_());
  });
  window.stationCupIdentityHtml_=function(code,prefix,round){
    if(!isAdminRole())return '';
    return '<details class="station-cup-identities" data-cup-code="'+code+'" data-cup-prefix="'+prefix+'" data-cup-round="'+escHtml(round)+'"><summary>컵번호 · 선수 확인</summary>'+
      '<p class="station-config-help">저장된 스테이션 기준입니다. 미연결·중복 항목을 확인해 주세요.</p>'+
      '<button type="button" class="btn-outline" data-cup-load>선수 연결 불러오기</button><div data-cup-result role="status"></div></details>';
  };
  window.resetStationCupIdentity_=function(prefix,code,round){
    document.querySelectorAll('[data-cup-code]').forEach(function(box){
      if(box.dataset.cupCode!==code||box.dataset.cupPrefix!==prefix)return;
      box.dataset.cupRound=round;box._request=(box._request||0)+1;box._data=null;
      box.querySelector('[data-cup-result]').textContent='';box.querySelector('[data-cup-load]').disabled=false;
    });
  };
  function renderCupStation(box){
    var select=box.querySelector('[data-cup-station]'),station=box._data.stations.find(function(s){return s.id===select.value;});
    var rows=box.querySelector('[data-cup-rows]');
    if(!station){rows.textContent='대회평가용 스테이션이 없습니다.';return;}
    rows.innerHTML=station.cups.map(function(cup){
      var label=cup.status==='duplicate'?'중복 연결 · 확인 필요':cup.status==='unassigned'?'선수 미연결':'';
      return '<div class="station-cup-person"><b>'+escHtml(cup.unit)+'번 컵</b><div>'+cup.participants.map(function(p){return '<strong>'+escHtml(p.name)+'</strong><span>'+escHtml(p.affiliation)+'</span>';}).join('')+
        (label?'<span class="station-cup-warning">'+label+'</span>':'')+'</div></div>';
    }).join('');
  }
  document.addEventListener('change',function(event){if(event.target.matches('[data-cup-station]'))renderCupStation(event.target.closest('[data-cup-code]'));});
  document.addEventListener('click',function(event){
    var button=event.target.closest('[data-cup-load]');if(!button)return;
    var box=button.closest('[data-cup-code]'),result=box.querySelector('[data-cup-result]');
    var token=box._request=(box._request||0)+1;
    button.disabled=true;result.textContent='선수 연결을 불러오는 중입니다.';
    function failed(message){if(token!==box._request||!box.isConnected)return;button.disabled=false;result.textContent=message||'불러오지 못했습니다. 다시 시도해주세요.';}
    google.script.run.withSuccessHandler(function(data){
      if(token!==box._request||!box.isConnected)return;
      if(!data||!data.success){failed(data&&data.message);return;}
      button.disabled=false;button.textContent='새로고침';box._data=data;
      result.innerHTML='<label class="station-cup-select">'+escHtml(data.currentRound)+' · 스테이션<select data-cup-station>'+data.stations.map(function(s){return '<option value="'+escHtml(s.id)+'">'+escHtml(s.label)+(s.prelimDay?' · '+escHtml(s.prelimDay)+'일차':'')+'</option>';}).join('')+'</select></label><div data-cup-rows></div>';
      renderCupStation(box);
    }).withFailureHandler(function(){failed('연결을 불러오지 못했습니다. 다시 시도해주세요.');}).getStationCupParticipants(box.dataset.cupCode,box.dataset.cupRound,adminActorPayload_());
  });
  function value(row,key){var input=row.querySelector('[data-field="'+key+'"]');return input?input.value:'';}
  function summary(row){
    var code=row.dataset.competitionCode;
    var first=value(row,'start'),last=value(row,'end'),prefix=code==='IKRC'?value(row,'prefix')+'-':'';
    var purpose=value(row,'purpose');
    if(!purpose){
      var cal=row.querySelector('[data-field=useForCalibration]'),official=row.querySelector('[data-field=useForCompetition]');
      purpose=cal&&cal.checked?(official&&official.checked?'both':'calibration'):'competition';
    }
    var individual=value(row,'cupSelection')==='individual';
    row.querySelectorAll('.kcr-station-range-field').forEach(function(el){el.hidden=individual;});
    var field=row.querySelector('.kcr-cup-numbers');if(field)field.hidden=!individual;
    var selected=individual?(code==='IKRC'?parseIkrcStationCupNumbers_(value(row,'cupNumbers'),value(row,'prefix')):parseKcrStationCupNumbers_(value(row,'cupNumbers'))):null;
    var parts=[individual?(selected.ok?selected.numbers.map(number=>prefix+number).join(', '):'컵번호 입력 필요'):prefix+first+' ~ '+prefix+last];
    var count=Number(last)-Number(first)+1;
    if(individual)count=selected.ok?selected.numbers.length:0;
    if(count>0)parts.push(count+'명');
    var status=row.querySelector('[data-cup-selection-status]');
    if(status)status.textContent=individual?(selected.ok?count+'컵 선택됨':selected.message):'';
    if(code!=='KCR'||purpose!=='competition')parts.push({both:'대회평가 · 켈리브레이션',calibration:'켈리브레이션',competition:'대회평가'}[purpose]||'용도 미선택');
    var panel=row.closest('[data-kcr-station-manager]');
    if(code==='KCR'&&(!panel||panel.dataset.kcrRound==='예선')&&value(row,'prelimDay'))parts.push(value(row,'prelimDay')+'일차');
    if(code==='KCR'&&value(row,'process'))parts.push(value(row,'process'));
    var text=row.querySelector('[data-station-summary]');if(text)text.textContent=parts.join(' · ');
  }
  window.refreshStationEditorSummaries_=function(container){
    if(container)container.querySelectorAll('[data-ikrc-station-row]').forEach(summary);
  };
  window.markStationEditorDirty_=function(list){
    if(!list)return;
    list.dataset.stationDirty='true';
    list.dataset.editRevision=String(Number(list.dataset.editRevision||0)+1);
    var status=list.parentElement.querySelector('[data-station-edit-status]');
    if(list.parentElement.matches('[data-kcr-station-manager]'))batchPlan(list.parentElement);
    if(status)status.textContent='변경사항이 있습니다. 설정 저장을 눌러 반영하세요.';
  };
  function changed(event){
    if(event.target.matches('[data-station-select]'))return;
    var row=event.target.closest('[data-ikrc-station-row]');
    if(!row){
      if(event.target.matches('[data-kcr-close-day],input[id*="-kcr-process-"]')){
        var panel=event.target.closest('[data-kcr-station-manager]');
        if(panel)window.markStationEditorDirty_(panel.querySelector('.ikrc-station-config-list'));
      }
      return;
    }
    if(event.target.matches('[data-field="cupSelection"]')&&event.target.value==='individual'){
      var input=row.querySelector('[data-field="cupNumbers"]');
      if(!input.value.trim()){
        var first=Number(value(row,'start')),last=Number(value(row,'end'));
        const max=row.dataset.competitionCode==='IKRC'?50:20;
        if(first>0&&last>=first&&last-first<max)input.value=Array.from({length:last-first+1},function(_,i){return first+i;}).join(', ');
      }
    }
    summary(row);
    window.markStationEditorDirty_(row.parentElement);
  }
  document.addEventListener('input',changed);
  document.addEventListener('change',changed);
  // One expanded editor per list keeps long mobile station lists manageable.
  document.addEventListener('toggle',function(event){
    var row=event.target;
    if(!row.matches||!row.matches('details.station-editor[open]'))return;
    row.parentElement.querySelectorAll('details.station-editor[open]').forEach(function(other){if(other!==row)other.open=false;});
  },true);
})();
