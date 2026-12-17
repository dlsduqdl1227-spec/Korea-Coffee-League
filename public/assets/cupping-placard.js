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
  const finalMoc=code=>code==='MOC'&&source(code).round!=='qual';
  // Display the country first, but keep its two verdicts separate from the
  // four signed cup marks. A country name alone never awards a point.
  function questions(code){
    const t=target(code),items=[];
    for(let first=0;first<count(code);first+=2){
      const section=first/2+1,voided=invalid(code,first);
      const perfect=finalMoc(code)&&t.countries?.[section-1]==='O'&&
        t.ox?.marks[first]==='O'&&t.ox.marks[first+1]==='O';
      if(finalMoc(code)){
        const mark=t.countries?.[section-1]||'';
        items.push({section,country:true,mark,label:'국가 입력'});
      }
      for(const cup of [first,first+1]){
        items.push({section,cup,voided,mark:voided?'X':t.ox?.marks[cup]||'',perfect:perfect&&cup===first+1,label:(cup+1)+'번 문제'});
      }
    }
    return items;
  }
  const missingIndex=code=>questions(code).findIndex(q=>!q.mark);
  const firstIn=(code,section)=>questions(code).findIndex(q=>q.section===section);
  // Read verdicts directly. Only drafts started on an older sheet use cup counts.
  function score(code){
    const t=target(code),marks=t?.ox?.marks;
    const sections=Array.from({length:count(code)/2},(_,i)=>{
      if(invalid(code,2*i))return 0;
      if(marks)return correct(marks.slice(2*i,2*i+2));
      return code==='MOC'?_moc['s'+(i+1)+'Cups'].filter(c=>c.isAnswer==='O').length:ktccSectionScore_('section'+(i+1));
    });
    const base=sections.reduce((a,b)=>a+b,0);
    const perfect=code==='MOC'?(base===4?1:0):(sections[2]===2?2:0);
    const country=finalMoc(code)?correct(t?.countries||[]):0;
    const bonus=perfect+country;
    const max=code==='KTCC'?8:finalMoc(code)?7:5;
    const breakdown='기본 '+base+'점 · '+(code==='MOC'?'4잔 보너스':'세션 3 보너스')+' +'+perfect+(finalMoc(code)?' · 국가 +'+country:'');
    return {sections,base,bonus,country,total:base+bonus,max,breakdown};
  }
  function legacy(code){
    const t=target(code),model=source(code);
    return !t.ox&&(t.done||Object.values(t.countsChecked||{}).some(Boolean)||
      [model.s1Cups,model.s2Cups,model.s3Cups].some(cups=>cups?.some(c=>c.isAnswer==='O')));
  }
  const clockText=ms=>ms>0?formatTimerMs_(ms,true).replace('분 ',':').replace('초',''):'';
  const elapsed=(code,t)=>code==='MOC'?currentTimerMs_(t):Math.round((parseKtccTimeSeconds_(t.snapshot?.endTime)||0)*1000);
  function status(code){
    const panel=root(code),model=source(code),p=prefix(code);
    const buttons=panel.querySelectorAll('#'+p+'-target-nav .cup-btn');
    const timeButton=panel.querySelector('[data-ox-time]');
    let submitted=0,timed=0;
    model.targets.forEach((t,i)=>{
      const btn=buttons[i],isCurrent=t===target(code),clock=clockText(elapsed(code,t));
      if(clock)timed++;
      if(t.done)submitted++;
      if(isCurrent){
        timeButton.disabled=!!locked(code);
        timeButton.textContent=clock?'시간 '+clock:'종료 시간 기록';
      }
      if(!btn)return;
      const judged=t.ox?.marks.filter((v,k)=>v||t.snapshot?.sectionInvalid?.['section'+(1+Math.floor(k/2))]).length;
      const answers=finalMoc(code)?t.countries?.filter(Boolean).length||0:0;
      const decisions=count(code)+(finalMoc(code)?2:0);
      const counts=code==='KTCC'&&!t.ox?[1,2,3].filter(n=>t.countsChecked?.['section'+n]||t.snapshot?.sectionInvalid?.['section'+n]||
        t.snapshot?.['s'+n+'Cups']?.some(c=>c.isAnswer==='O')).length:0;
      const stage=t.done?'제출 완료':judged!=null?
        judged+answers<decisions?(judged+answers)+'/'+decisions:clock?'서명 대기':'시간 필요':
        counts?'세션 '+counts+'/3':clock||'';
      btn.setAttribute('aria-pressed',String(isCurrent));
      if(code==='MOC'&&t.num)btn.querySelector('.cup-btn-num').textContent=t.num+'번';
      btn.querySelector('.cup-btn-score').hidden=true;
      btn.querySelector('.cup-btn-state').textContent=stage;
      btn.title=[t.teamName||t.playerName||t.label,stage||'대기',clock!==stage&&clock].filter(Boolean).join(' · ');
      btn.setAttribute('aria-label',btn.title);
    });
    const summary=panel.querySelector('#'+p+'-timer-summary');
    summary.textContent=timed||submitted?'시간 '+timed+'/'+model.targets.length+'  ·  제출 '+submitted+'/'+model.targets.length:'';
    panel.querySelector('.target-quick-head').hidden=!summary.textContent;
    const selected=buttons[model.targetIdx];
    if(selected){
      const nav=selected.parentElement,x=selected.getBoundingClientRect().left-nav.getBoundingClientRect().left;
      if(x<0||x+selected.offsetWidth>nav.clientWidth)nav.scrollLeft+=x;
    }
  }
  function persist(code){
    if(code==='MOC')saveCurrentMocDraft_();else saveCurrentKtccDraft_();
    kclSaveActiveEvalDraftNow_(true);
  }
  function guard(code){
    const t=target(code),id=unit(code),owner=name(code),actor=_judge?.judgeToken,round=_selComp.currentRound;
    return ()=>_judge?.judgeToken===actor&&_selComp?.code===code&&_selComp.currentRound===round&&
      root(code).classList.contains('active')&&t===target(code)&&!locked(code)&&unit(code)===id&&name(code)===owner;
  }
  function sheet(code,title,content,accept){
    const current=guard(code),el=document.createElement('dialog');
    el.className='ox-sheet';el.setAttribute('aria-label',title);
    el.innerHTML='<strong></strong><h3></h3>'+content+'<footer><button type="button" data-cancel>취소</button><button type="button" data-apply>적용</button></footer>';
    el.querySelector('strong').textContent=code+' · '+name(code);
    el.querySelector('h3').textContent=title;
    el.querySelector('[data-cancel]').onclick=()=>el.close();
    el.querySelector('[data-apply]').onclick=()=>{
      if(!current()){el.close();toast('대상이 바뀌었습니다. 다시 확인해주세요.',true);return;}
      if(accept()!==false)el.close();
    };
    el.onclose=()=>el.remove();
    document.body.append(el);return el;
  }
  function time(code){
    if(locked(code))return;
    if(!unit(code)||!name(code)){toast('평가 대상을 먼저 선택해주세요.',true);return;}
    const t=target(code),initial=clockText(elapsed(code,t)),limit=code==='MOC'?mocTimeLimitMs_():480000;
    const el=sheet(code,'종료 시간 기록',
      '<div class="ox-time">'+['분','초','1/100초'].map(l=>'<label>'+l+'<input type="text" inputmode="numeric" maxlength="2" placeholder="00" autocomplete="off"></label>').join('')+
      '</div><p role="status"></p><label hidden><input type="checkbox"> 시간 초과 실격을 확인했습니다</label>',()=>{
        if(!validate())return false;
        if(code==='MOC'){
          document.getElementById('moc-end-time').value=formatTimerMs_(ms,true);
          onTimerManualInput_('MOC');
        }else{
          setKtccSplitTimeInputs_(formatKtccElapsedTime_(ms/1000));onKtccSplitTimeInput_();
        }
        persist(code);refresh(code);
      });
    const inputs=[...el.querySelectorAll('.ox-time input')],consent=el.querySelector('[type=checkbox]'),note=el.querySelector('p');
    let ms;
    function validate(){
      const [m,s,c]=inputs.map(i=>Number(i.value));
      ms=m*60000+s*1000+c*10;
      const invalid=inputs.some(i=>!/^\d{0,2}$/.test(i.value))||s>59;
      const over=!invalid&&ms>limit;
      consent.parentElement.hidden=!over;
      note.textContent=invalid?'숫자만 입력하세요. 초는 00~59입니다.':(ms?clockText(ms)+' · ':'')+'제한 '+clockText(limit);
      const ready=!invalid&&ms>0&&(!over||consent.checked);
      el.querySelector('[data-apply]').disabled=!ready;
      return ready;
    }
    inputs.forEach((input,i)=>{
      input.value=initial.split(/[:.]/)[i]||'';
      input.onfocus=()=>input.select();
      input.oninput=()=>{consent.checked=false;validate();};
    });
    consent.onchange=validate;
    validate();el.showModal();
  }
  function incident(section){
    const code='KTCC',t=target(code),undo=ktccSectionInvalid_(section);
    if(locked(code)||!/^section[1-3]$/.test(section))return;
    if(!unit(code)||!name(code)){KCLMobileScoreFlow.go(root(code),'entry','평가할 팀을 선택해주세요.');return;}
    const title='세션 '+section.at(-1)+' · 전체 오답';
    const el=sheet(code,title,undo?'<p>전체 오답을 해제하면 이전 판정이 복원됩니다.</p>':
      '<p>구획을 50% 이상 벗어난 잔은 해당 잔만 X로 판정하세요.</p>'+
      ['제출 개수 불일치','컵 쏟음'].map(label=>'<label><input type="radio" name="reason" value="'+label+'">'+label+'</label>').join(''),()=>{
        const reason=el.querySelector('input:checked')?.value;
        if(!undo&&!reason)return false;
        if(!t.invalidReasons)t.invalidReasons={};
        if(undo)delete t.invalidReasons[section];else t.invalidReasons[section]=reason;
        if(!t.ox&&!legacy(code))begin(code);
        ktccToggleSectionInvalid_(section);
        persist(code);
        if(dialog?.open&&active?.t===t)draw(active.index);
      });
    const action=el.querySelector('[data-apply]');
    action.textContent=undo?'전체 오답 해제':'전체 오답 적용';
    action.disabled=!undo;
    el.onchange=()=>{action.disabled=false;};
    el.showModal();
  }
  function begin(code){
    const t=target(code);
    if(!t.ox)t.ox={unit:unit(code),round:source(code).round,marks:Array(count(code)).fill('')};
    return t.ox;
  }
  function questionTiles(code,section,block,items){
    const pair=document.createElement('div');pair.className='ox-tiles';
    items.forEach((q,index)=>{
      if(q.section!==section)return;
      const btn=document.createElement('button'),label=document.createElement('span'),result=document.createElement('b');
      btn.type='button';btn.dataset.oxQuestion=index;btn.dataset.sign=q.mark;
      label.textContent=q.country?'국가':(q.cup+1)+'번';
      result.textContent=q.perfect?'◎':q.mark||'›';
      btn.setAttribute('aria-label','세션 '+section+' '+q.label+' · '+(q.perfect?'두 잔·국가 모두 정답':q.mark||'미판정'));
      btn.disabled=!!locked(code);
      btn.onclick=()=>launch(code,index);
      btn.append(label,result);pair.append(btn);
    });
    block.prepend(pair);
  }
  function refresh(code){
    const t=target(code),marks=t.ox?.marks;
    const panel=root(code);
    const start=panel.querySelector('[data-ox-start]');
    const items=questions(code);
    start.textContent=!marks?'O/X 판정 시작':items.every(q=>q.mark)?'입력 확인':'판정 이어서 · '+items.filter(q=>q.mark).length+'/'+items.length;
    const old=legacy(code);
    start.disabled=!!locked(code);
    start.hidden=!!old;
    const owner=code==='MOC'?'moc-player-':'ktcc-team-';
    for(const field of ['name','num'])document.getElementById(owner+field).disabled=!!marks||!!locked(code);
    for(let s=1;s<=count(code)/2;s++){
      const block=panel.querySelector('#'+prefix(code)+'-section'+s+'-cups');
      block.querySelector('.ox-tiles')?.remove();
      const voided=invalid(code,(s-1)*2);
      block.querySelectorAll('button').forEach((button,i)=>{
        // Preserve the KTCC whole-section invalidation control.
        if(code==='MOC'||i<3)button.hidden=!old;
      });
      if(!old&&!voided)questionTiles(code,s,block,items);
    }
    const summary=panel.querySelector('[data-ox-summary]');
    summary.hidden=!marks;
    summary.replaceChildren();
    if(marks){
      const add=(label,value,go)=>{
        const b=document.createElement('button');b.type='button';b.disabled=!!locked(code);
        b.textContent=label+'\n'+value;b.onclick=go;summary.appendChild(b);
      };
      for(let n=0;n<marks.length;n+=2){
        const section=1+n/2,group=items.filter(q=>q.section===section);
        const value=group.map(q=>q.country?'국가 '+(q.mark||'–')+' ·':q.mark||'–').join(' ');
        add('세션 '+section,invalid(code,n)?'전체 오답':value,()=>launch(code,firstIn(code,section)));
      }
    }
    status(code);
  }
  function apply(code){
    // Mirror counts for legacy KTCC snapshots; verdicts remain the source of truth.
    if(code==='KTCC'){
      const marks=target(code).ox.marks;
      for(let s=1;s<=3;s++)ktccSetSectionCount_('section'+s,correct(marks.slice(2*s-2,2*s)));
    }
    if(code==='MOC')updateMocScore();else updateKtccScore();
    persist(code);refresh(code);
  }
  function build(){
    dialog=document.createElement('dialog');dialog.className='kcl-placard';
    dialog.setAttribute('aria-label','O/X 현장 판정');
    dialog.innerHTML=`
      <header><button type="button" data-close>‹ 평가표</button><strong data-owner></strong><div class="ox-points"><strong></strong></div></header>
      <nav aria-label="문제 이동"></nav>
      <div class="ox-phase"><div class="ox-position" role="status"></div><button type="button" data-incident></button></div>
      <div class="ox-board" aria-live="polite">
        <section class="ox-origin" hidden>
          <input type="text" aria-label="지정 국가" placeholder="국가 직접 입력 또는 아래에서 선택" autocomplete="off" enterkeyhint="done">
          <div></div>
        </section>
        <div class="ox-choices">
          <button type="button" data-answer="O"><b>O</b><span>정답</span></button>
          <button type="button" data-answer="X"><b>X</b><span>오답</span></button>
        </div>
        <div class="ox-verdict" hidden><b></b><strong></strong></div>
      </div>
      <footer>
        <button type="button" data-prev>이전</button>
        <button type="button" data-edit>판정 변경</button>
        <button type="button" data-next>다음</button>
      </footer>`;
    document.body.append(dialog);
    const origin=dialog.querySelector('.ox-origin');
    const input=origin.querySelector('input');
    function saveOrigin(){
      if(!valid()||active.code!=='MOC'||origin.hidden)return;
      setMocCountry(questions('MOC')[active.index].section,input.value);
      syncOrigin(input.value.trim());
    }
    input.oninput=saveOrigin;
    input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();input.blur();}};
    for(const country of MOC_COUNTRIES){
      const b=document.createElement('button');
      b.type='button';b.textContent=country;
      b.onclick=()=>{input.value=country;saveOrigin();};
      origin.querySelector('div').append(b);
    }
    dialog.querySelector('[data-close]').onclick=()=>dialog.close();
    dialog.onclose=()=>{
      if(dialog.open)return;
      if(active&&valid()&&!questions(active.code).some(q=>q.mark)){
        delete active.t.ox;
        persist(active.code);refresh(active.code);
      }
      active=null;
    };
    dialog.querySelectorAll('[data-answer]').forEach(button=>button.onclick=()=>{
      if(!valid())return;
      const {code,t,index}=active;
      const question=questions(code)[index];
      if(question.voided)return;
      if(question.country){
        setMocCountryBonus(question.section,button.dataset.answer==='O');
        const first=question.section*2-2;
        draw(index+(t.ox.marks[first]?2:1));
        return;
      }
      if(question.mark&&!active.edit)return;
      t.ox.marks[question.cup]=button.dataset.answer;
      apply(code);
      draw(index);
    });
    dialog.querySelector('[data-incident]').onclick=()=>{if(valid())incident('section'+(1+Math.floor(active.index/2)));};
    dialog.querySelector('[data-prev]').onclick=()=>draw(active.index-1);
    dialog.querySelector('[data-edit]').onclick=()=>draw(active.index,true);
    // Only swipe an already displayed verdict. A gesture must never mark an
    // answer, change targets, or complete the round on the last question.
    window.KCLMobileScoreFlow?.swipe?.(dialog.querySelector('.ox-verdict'),step=>{
      if(!dialog.open||!valid()||active.edit)return;
      const {index,code}=active,items=questions(code);
      if(!items[index].mark||items[index].country)return;
      const next=step<0?index-1:nextIndex(items,index);
      if(next>=0&&next<items.length)draw(next);
    });
    dialog.querySelector('[data-next]').onclick=()=>{
      if(!valid())return;
      const {code,index}=active;
      const items=questions(code),next=nextIndex(items,index);
      if(next<items.length)draw(next);
      else{
        const missing=missingIndex(code);
        if(missing>=0){draw(missing);return;}
        dialog.close();
        finish(code);
      }
    };
  }
  function valid(){
    if(!active)return false;
    const {code,t}=active;
    if(active.current()&&t.ox?.unit===unit(code)&&t.ox.round===source(code).round)return true;
    if(dialog.open)dialog.close();return false;
  }
  const invalid=(code,i)=>code==='KTCC'&&ktccSectionInvalid_('section'+(1+Math.floor(i/2)));
  const nextIndex=(items,index)=>items[index].voided?items[index].section*2:index+1;
  function syncOrigin(value){
    dialog.querySelectorAll('.ox-origin button').forEach(b=>b.setAttribute('aria-pressed',String(b.textContent===value)));
  }
  function draw(index,edit=false){
    if(!valid())return;
    const {code}=active,items=questions(code);
    if(index<0||index>=items.length)return;
    // Number shortcuts and resume must not bypass a pending country decision.
    if(finalMoc(code)&&!items[index].country&&!target(code).countries?.[items[index].section-1]){
      index=firstIn(code,items[index].section);edit=false;
    }
    active.index=index;active.edit=edit;
    const {section,voided,mark,perfect,country,label}=items[index];
    const sign=edit||country?'':mark;
    const get=selector=>dialog.querySelector(selector);
    const origin=get('.ox-origin');
    origin.hidden=!(country||(code==='MOC'&&!finalMoc(code)&&!sign));
    dialog.toggleAttribute('data-origin',!origin.hidden);
    if(!origin.hidden){
      const value=val_('moc-s'+section+'-country');
      origin.querySelector('input').value=value;
      syncOrigin(value);
    }
    get('[data-owner]').textContent=code+' · '+name(code);
    get('[data-incident]').hidden=code!=='KTCC';
    get('[data-incident]').textContent=voided?'오답 해제':'세션 전체 오답';
    get('.ox-position').textContent='세션 '+section+' · '+label;
    const {total,breakdown,max}=score(code);
    const dq=document.getElementById(prefix(code)+'-score-display').textContent==='DQ';
    get('.ox-points').title=dq?'실격':breakdown;
    get('.ox-points strong').textContent=dq?'DQ':total+' / '+max+'점';
    get('[data-answer=O] span').textContent=country?'국가 정답 +1점':'정답';
    get('[data-answer=X] span').textContent=country?'국가 오답 0점':'오답';
    for(const button of dialog.querySelectorAll('[data-answer]')){
      if(country)button.setAttribute('aria-pressed',String(button.dataset.answer===mark));
      else button.removeAttribute('aria-pressed');
    }
    const nav=get('nav');nav.replaceChildren();
    items.forEach((q,i)=>{
      const b=document.createElement('button');b.type='button';
      const result=document.createElement('b');
      b.textContent=q.country?'국가':q.cup+1;
      result.textContent=q.perfect?'◎':q.mark;
      b.append(result);
      if(i&&items[i-1].section!==q.section)b.className='ox-new-section';
      b.dataset.sign=q.mark;
      b.setAttribute('aria-label','세션 '+q.section+' '+q.label+' · '+(q.voided?'전체 오답':q.mark||'미판정'));
      if(i===index)b.setAttribute('aria-current','step');
      b.onclick=()=>draw(i);nav.append(b);
    });
    get('.ox-choices').hidden=!!sign;
    get('.ox-verdict').hidden=!sign;
    get('.ox-verdict b').textContent=sign&&perfect?'◎':sign;
    dialog.toggleAttribute('data-perfect',!!sign&&!!perfect);
    get('.ox-verdict strong').textContent=voided?ktccSectionWrongText_('section'+section):
      perfect?'두 잔·국가 모두 정답':
      sign==='O'?'정답 · 1점':'오답 · 0점';
    dialog.dataset.sign=sign;
    get('[data-prev]').disabled=!index;
    get('[data-edit]').hidden=!!country;
    get('[data-edit]').disabled=!sign||voided;
    get('[data-next]').disabled=country?!mark:!sign;
    const next=items[nextIndex(items,index)];
    get('[data-next]').textContent=next?(next.country?'국가 입력':'다음'):missingIndex(code)>=0?'미판정 보기':'입력 확인';
  }
  const needsCountry=code=>finalMoc(code)&&target(code).countries?.some(v=>!v);
  function finish(code){
    KCLMobileScoreFlow.completeSessions(root(code),!needsCountry(code));
  }
  function launch(code,index){
    const t=target(code);
    if(locked(code))return;
    if(!unit(code)||!name(code)){toast('평가 대상을 먼저 선택해주세요.',true);return;}
    if(!t.ox){
      if(legacy(code)){
        toast('기존 입력이 있습니다. 팻말로 전환하려면 먼저 정답 선택을 해제해주세요.',true);return;
      }
      begin(code);
      apply(code);
    }
    if(index==null&&missingIndex(code)<0){finish(code);return;}
    if(!dialog)build();
    active={code,t,current:guard(code)};
    dialog.showModal();draw(index??Math.max(0,missingIndex(code)));
  }
  function check(code){
    const t=target(code),{ox}=t;
    if(locked(code))return false;
    if(!ox&&!legacy(code)){
      KCLMobileScoreFlow.go(root(code),'session1','각 잔을 O 또는 X로 판정하세요.');
      return false;
    }
    if(!ox&&code==='KTCC'){
      const missing=[1,2,3].find(n=>!t.countsChecked?.['section'+n]&&!ktccSectionInvalid_('section'+n)&&!ktccSectionRawCount_('section'+n));
      if(missing){
        KCLMobileScoreFlow.go(root(code),'session'+missing,'세션 '+missing+' 정답 수를 선택하세요. 모두 틀리면 0개입니다.');
        return false;
      }
    }
    if(ox&&(ox.unit!==unit(code)||ox.round!==source(code).round)){
      toast('판정한 대상과 일치하지 않습니다. 참가자 또는 팀을 확인해주세요.',true);return false;
    }
    const missing=ox?missingIndex(code):-1;
    if(missing>=0){launch(code,missing);return false;}
    if(needsCountry(code)){
      KCLMobileScoreFlow.go(root(code),'answers','두 국가 답안을 각각 O 또는 X로 판정하세요.');
      return false;
    }
    return true;
  }
  function fields(code){
    const {ox}=target(code);
    if(!ox)return {};
    const values={'제출 당시 O/X':ox.marks.map((v,i)=>invalid(code,i)?'-':v).join('')};
    if(finalMoc(code))values['제출 당시 국가 O/X']=target(code).countries.join('');
    return values;
  }
  window.KCLPlacard=Object.freeze({launch,refresh,status,time,incident,check,fields,score,guard});
})();
