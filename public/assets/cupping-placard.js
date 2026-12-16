// Each mark is the verdict on one submitted answer, not a physical cup position.
// The marks belong to the target draft. A placard never performs a network submit.
(function(){
  'use strict';
  let dialog,active;
  const source=code=>code==='MOC'?_moc:_ktcc;
  const target=code=>code==='MOC'?currentMocTarget_():currentKtccTarget_();
  const count=code=>code==='MOC'?4:6;
  const prefix=code=>code.toLowerCase();
  const unit=code=>document.getElementById(code==='MOC'?'moc-player-num':'ktcc-team-num').value.trim();
  const name=code=>document.getElementById(code==='MOC'?'moc-player-name':'ktcc-team-name').value.trim();
  const locked=code=>target(code).done||source(code).submitting;
  const root=code=>document.getElementById(code==='MOC'?'evalMoc':'evalKtcc');
  const correct=marks=>marks.filter(mark=>mark==='O').length;
  function persist(code){
    if(code==='MOC')saveCurrentMocDraft_();else saveCurrentKtccDraft_();
    kclSaveActiveEvalDraftNow_(true);
  }
  function refresh(code){
    const t=target(code),marks=t.ox?.marks;
    const panel=root(code);
    const start=panel.querySelector('[data-ox-start]');
    const display=marks?.map((v,i)=>invalid(code,i)?'×':v);
    start.textContent=marks?'O/X 팻말 · '+display.filter(Boolean).length+'/'+marks.length+' 판정':'O/X 팻말 시작';
    start.disabled=!!locked(code);
    const owner=code==='MOC'?'moc-player-':'ktcc-team-';
    for(const field of ['name','num'])document.getElementById(owner+field).disabled=!!marks||!!locked(code);
    for(let s=1;s<=count(code)/2;s++){
      const block=panel.querySelector('#'+prefix(code)+'-section'+s+'-cups');
      const pair=marks?.slice((s-1)*2,s*2);
      block.querySelectorAll('button').forEach((button,i)=>{
        // Preserve the KTCC whole-section invalidation control.
        if(code==='MOC'||i<3)button.hidden=!!pair;
      });
      let open=panel.querySelector('[data-ox-session="'+s+'"]');
      if(!open){
        open=document.createElement('button');open.type='button';open.className='ox-session';
        open.dataset.oxSession=s;open.onclick=()=>launch(code,(s-1)*2);block.before(open);
      }
      open.textContent=pair?'판정  '+pair.map(value=>value||'—').join('  ')+'  ·  다시 보기':'O/X 팻말로 판정';
      open.disabled=!!locked(code);
      if(code==='KTCC')open.hidden=ktccSectionInvalid_('section'+s);
    }
    const summary=panel.querySelector('[data-ox-summary]');
    summary.hidden=!marks;summary.textContent=marks?'제출 순서  '+display.map(v=>v||'–').join('  '):'';
  }
  function apply(code){
    const marks=target(code).ox.marks;
    for(let s=1;s<=marks.length/2;s++){
      const section='section'+s,pair=marks.slice((s-1)*2,s*2);
      if(code==='KTCC'){
        ktccSetSectionCount_(section,correct(pair));renderKtccCups(section);
      }else{
        // The official MOC score sheet stores counts. Do not invent physical
        // cup numbers for the submitted answers or overwrite manual selections.
        renderMocCups(section);
      }
    }
    if(code==='MOC')updateMocScore();else updateKtccScore();
    persist(code);refresh(code);
  }
  function build(){
    dialog=document.createElement('dialog');dialog.className='kcl-placard';
    dialog.setAttribute('aria-label','O/X 현장 판정');
    dialog.innerHTML=`
      <header><strong data-owner></strong><button type="button" data-close>평가표</button></header>
      <div class="ox-position" role="status"></div>
      <nav aria-label="문제 이동"></nav>
      <div class="ox-board" aria-live="polite">
        <div class="ox-choices">
          <button type="button" data-answer="O"><b>O</b>정답</button>
          <button type="button" data-answer="X"><b>X</b>오답</button>
        </div>
        <div class="ox-verdict" hidden><b></b><strong></strong></div>
      </div>
      <footer>
        <button type="button" data-prev>이전</button>
        <button type="button" data-edit>판정 변경</button>
        <button type="button" data-next>다음 문제</button>
      </footer>`;
    document.body.append(dialog);
    dialog.querySelector('[data-close]').onclick=()=>dialog.close();
    dialog.onclose=()=>{
      if(dialog.open)return;
      if(active&&valid()&&!active.t.ox.marks.some(Boolean)){
        delete active.t.ox;
        persist(active.code);refresh(active.code);
      }
      active=null;
    };
    dialog.querySelectorAll('[data-answer]').forEach(button=>button.onclick=()=>{
      if(!valid())return;
      const {code,t,index}=active;
      if(t.ox.marks[index]&&!active.edit)return;
      t.ox.marks[index]=button.dataset.answer;
      apply(code);draw(index);
    });
    dialog.querySelector('[data-prev]').onclick=()=>draw(active.index-1);
    dialog.querySelector('[data-edit]').onclick=()=>draw(active.index,true);
    dialog.querySelector('[data-next]').onclick=()=>{
      if(!valid())return;
      const {code,index}=active;
      if(index+1<count(code))draw(index+1);
      else{
        const missing=missingIndex(code);
        if(missing>=0){draw(missing);return;}
        dialog.close();
        KCLMobileScoreFlow.completeSessions(root(code));
      }
    };
  }
  function valid(){
    if(!active)return false;
    const {code,t}=active;
    if(root(code).classList.contains('active')&&t===target(code)&&!locked(code)&&t.ox.unit===unit(code)&&t.ox.round===source(code).round)return true;
    if(dialog.open)dialog.close();return false;
  }
  const invalid=(code,i)=>code==='KTCC'&&ktccSectionInvalid_('section'+(1+Math.floor(i/2)));
  const missingIndex=code=>target(code).ox.marks.findIndex((v,i)=>!v&&!invalid(code,i));
  function draw(index,edit=false){
    if(!valid())return;
    const {code,t}=active,marks=t.ox.marks;
    if(index<0||index>=marks.length)return;
    active.index=index;active.edit=edit;
    const marked=marks[index],voided=invalid(code,index);
    const sign=voided?'X':edit?'':marked;
    const section=1+Math.floor(index/2);
    const get=selector=>dialog.querySelector(selector);
    get('[data-owner]').textContent=code+' · '+name(code);
    get('.ox-position').textContent='세션 '+section+' · '+(index+1)+'번 문제 / '+marks.length;
    const nav=get('nav');nav.replaceChildren();
    marks.forEach((v,i)=>{
      const b=document.createElement('button');b.type='button';
      b.textContent=(i+1)+' '+(invalid(code,i)?'×':v||'–');
      b.setAttribute('aria-label',(i+1)+'번 문제 '+(invalid(code,i)?'전체 오답':v||'미판정'));
      if(i===index)b.setAttribute('aria-current','step');
      b.onclick=()=>draw(i);nav.append(b);
    });
    get('.ox-choices').hidden=!!sign;
    get('.ox-verdict').hidden=!sign;
    get('.ox-verdict b').textContent=sign;
    get('.ox-verdict strong').textContent=voided?'세션 전체 오답':sign==='O'?'정답':'오답';
    dialog.dataset.sign=sign;
    get('[data-prev]').disabled=!index;
    get('[data-edit]').disabled=!sign||voided;
    get('[data-next]').disabled=!sign;
    get('[data-next]').textContent=index+1<marks.length?'다음 문제':missingIndex(code)>=0?'미판정 보기':'입력 확인';
  }
  function launch(code,index){
    const t=target(code),model=source(code);
    if(locked(code))return;
    if(!unit(code)||!name(code)){toast('평가 대상을 먼저 선택해주세요.',true);return;}
    if(!t.ox){
      if([model.s1Cups,model.s2Cups,model.s3Cups].some(cups=>cups?.some(c=>c.isAnswer==='O'))){
        toast('기존 입력이 있습니다. 팻말로 전환하려면 먼저 정답 선택을 해제해주세요.',true);return;
      }
      t.ox={unit:unit(code),round:model.round,marks:Array(count(code)).fill('')};
      apply(code);
    }
    if(!dialog)build();
    active={code,t};
    dialog.showModal();draw(index??Math.max(0,missingIndex(code)));
  }
  function check(code){
    const {ox}=target(code);
    if(!ox)return true;
    if(ox.unit!==unit(code)||ox.round!==source(code).round){
      toast('판정한 대상과 일치하지 않습니다. 참가자 또는 팀을 확인해주세요.',true);return false;
    }
    const missing=missingIndex(code);
    if(missing<0)return true;
    launch(code,missing);return false;
  }
  function fields(code){
    const {ox}=target(code);
    if(!ox)return {};
    return {'제출 당시 O/X':ox.marks.map((v,i)=>invalid(code,i)?'-':v).join('')};
  }
  function mocCorrect(section){
    const ox=currentMocTarget_().ox;
    return ox?correct(ox.marks.slice(2*section-2,2*section)):_moc['s'+section+'Cups'].filter(c=>c.isAnswer==='O').length;
  }
  window.KCLPlacard=Object.freeze({launch,refresh,check,fields,mocCorrect});
})();
