(function(){
  'use strict';
  const fmt=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'});
  function day(row){
    const d=new Date(row.submittedAt);
    return Number.isNaN(+d)?'날짜 미상':fmt.format(d);
  }
  function show(records,current){
    const code=_reviewState.code,actor=reviewActorPayload_(code);
    const host=document.getElementById('review-list');
    if(!reviewManageScopeForCode_(code)||!current())return;
    document.getElementById('review-title').textContent=code+' · 평가 내역 관리';
    document.getElementById('review-stat').textContent='켈리브레이션 '+records.length+'건 · 공식 순위 제외';
    document.getElementById('review-nav-summary').textContent='연습 기록';
    if(code==='MOB'){
      document.getElementById('review-total-label').textContent='전체 기록';
      document.getElementById('review-count-val').textContent=records.length;
    }
    if(!records.length){
      host.innerHTML='<p class="practice-empty">저장된 켈리브레이션 기록이 없습니다.</p>';
      return;
    }
    const root=document.createElement('section');
    root.className='practice-history';
    root.innerHTML='<div class="practice-head"><h3>켈리브레이션</h3><select aria-label="연습 날짜와 라운드"><option value="">전체 보기</option></select></div>'+
      '<div class="practice-stats"></div><div class="station-select-bar"><strong>제출 기록</strong><button type="button" data-all>전체 선택</button></div>'+
      '<div class="practice-rows"></div><div class="mono-selection" hidden><strong role="status"></strong><button type="button">선택 삭제</button></div>'+
      '<p role="status" class="practice-state"></p>';
    host.prepend(root);
    if(code==='KCR'&&host.querySelector('#kcr-comparison-station')){
      const title=document.createElement('h3');
      title.className='practice-compare-title';
      title.textContent='컵별 비교 · 최신 평가 기준';
      root.after(title);
    }
    const find=s=>root.querySelector(s),filter=find('select'),all=find('[data-all]'),action=find('.mono-selection');
    const erase=action.querySelector('button'),notice=find('.practice-state'),limit=100;
    const scope=r=>[day(r),r.round].filter(Boolean).join(' · ');
    for(const key of new Set(records.map(scope)))filter.add(new Option(key,key));
    const items=find('.practice-rows');
    let visible=[],busy=false;
    const selected=()=>Array.from(items.querySelectorAll('input:checked:not(:disabled)'),input=>visible[Number(input.value)]);
    function sync(){
      const count=selected().length,total=items.querySelectorAll('input:enabled').length;
      all.disabled=busy||!total;
      all.textContent=count?'선택 해제':total>limit?'100건 선택':'전체 선택';
      action.hidden=!count;
      action.querySelector('strong').textContent=count+'건 선택';
      erase.disabled=busy;
    }
    function render(){
      visible=records.filter(row=>!filter.value||scope(row)===filter.value);
      const judges=new Set(visible.map(r=>r.judge).filter(Boolean));
      const cups=new Set(visible.map(r=>[scope(r),r.stationId,r.unit].join('|')));
      find('.practice-stats').innerHTML=[['심사위원',judges.size+'명'],[code==='MOB'?'참가 번호':'평가 컵',cups.size+'개'],['제출',visible.length+'건']].map(([name,value])=>'<div>'+name+'<b>'+value+'</b></div>').join('');
      items.innerHTML=visible.map((r,i)=>{
        const info=[scope(r),r.stationId?.startsWith('practice:')?'':r.station,r.role].filter(Boolean).join(' · ');
        const title=[r.unit?r.unit+'번':'번호 미상',r.judge||'심사위원'].join(' · ');
        const pts=Number.isFinite(r.total)?Number(r.total.toFixed(2))+'점':'—';
        return '<label><input type="checkbox" value="'+i+'" '+(r.locked?'disabled':'')+'><span><b>'+escHtml(title)+'</b><small>'+escHtml(info)+'</small></span><strong>'+pts+(r.locked?'<small>마감</small>':r.count>1?'<small>'+r.count+'개 묶음</small>':'')+'</strong></label>';
      }).join('');
      items.scrollTop=0;
      notice.textContent='';
      sync();
    }
    filter.onchange=render;
    items.onchange=e=>{
      if(selected().length>limit){e.target.checked=false;notice.textContent='한 번에 최대 100건까지 선택하세요.';}
      sync();
    };
    all.onclick=()=>{
      const check=!selected().length;
      items.querySelectorAll('input:enabled').forEach((input,i)=>input.checked=check&&i<limit);
      sync();
    };
    erase.onclick=()=>{
      const rows=selected();
      if(busy||!rows.length||!current())return;
      const sets=new Set(rows.map(scope));
      const units=rows.reduce((n,r)=>n+r.count,0);
      const summary=Array.from(sets).slice(0,3).join('\n')+(sets.size>3?' 외 '+(sets.size-3)+'개 일정':'');
      if(!confirm(code+' 켈리브레이션 '+rows.length+'건'+(units!==rows.length?' (총 '+units+'개 평가)':'')+'을 삭제할까요?\n'+summary+'\n대회 평가와 순위는 유지됩니다. 삭제한 연습 기록은 되돌릴 수 없습니다.'))return;
      busy=true;filter.disabled=true;items.inert=true;sync();
      notice.textContent='삭제 중…';
      const done=res=>{
        if(!current()||!root.isConnected)return;
        if(!res?.success){
          busy=false;filter.disabled=false;items.inert=false;sync();
          notice.textContent=res?.message||'처리 결과를 확인할 수 없습니다. 목록을 새로고침해주세요.';
          return;
        }
        toast(res.message);
        window.KCLInvalidateEvaluationViews?.(code);
        refreshCurrentReviewList_();
      };
      google.script.run.withSuccessHandler(done).withFailureHandler(()=>done(null))
        .deleteCalibrationRecords(code,rows.map(({id,revision})=>({id,revision})),actor);
    };
    render();
  }
  window.KCLPracticeHistory={show};
})();
