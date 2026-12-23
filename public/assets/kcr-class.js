(function(){
  'use strict';
  var state=null,management=null,bank=null,bankRevision=null,questionIndex=0,tab='',pending=new Map(),saving=false,savePaused=false,submitting=false,loginChallenge='',preview=null,sending=false,stopSending=false,timer=null,clockBase=0,clockRemaining=0,contextRevision=0,configDirty=false,noticeDirty=false,configSaving=false;
  var pageView=new URLSearchParams(location.search).get('view'),managerTabs=['config','roster','results'];
  const practice=pageView==='practice';
  var $=function(id){return document.getElementById(id);};
  var initialCohort=new URL(location.href).searchParams.get('cohort');
  if(/^(?:20[2-9][0-9]|2100)-Q[1-4]$/.test(initialCohort)){
    $('class-year').value=initialCohort.slice(0,4);
    $('class-quarter').value=initialCohort.at(-1);
  }
  function keepCohort(){
    if(practice||tab!=='candidate')return;
    var url=new URL(location.href);
    url.searchParams.set('view','exam');
    url.searchParams.set('cohort',cohort());
    history.replaceState(null,'',url);
  }
  function cohort(){return $('class-year').value+'-Q'+$('class-quarter').value;}
  function actor(){return Object.assign({classToken:'cookie'},KCLAccount.savedActor()||{});}
  function rpc(action,input){
    if(practice){
      if(action!=='getKcrClassPractice')throw new Error('모의시험에서는 실제 시험을 변경할 수 없습니다.');
      return KCLAccount.rpc(action,[{cohort:cohort()},KCLAccount.savedActor()||{}]);
    }
    return KCLAccount.rpc(action,[Object.assign({cohort:cohort()},input||{}),actor()]);
  }
  function success(result){if(!result?.success)throw new Error(result?.message||'요청을 완료하지 못했습니다.');return result;}
  function notice(message,error){$('class-notice').textContent=message;$('class-notice').hidden=!message;$('class-notice').classList.toggle('error',!!error);}
  function node(tag,text,className){var element=document.createElement(tag);if(text!==undefined)element.textContent=text;if(className)element.className=className;return element;}
  function button(text,run,className){var element=node('button',text,className||'secondary');element.type='button';element.onclick=run;return element;}
  function busy(form,value){form.querySelectorAll('button').forEach(function(el){el.disabled=value;});}
  function syncCandidateView(){
    var context=document.querySelector('.class-context'),candidate=tab==='candidate';
    var view=!candidate?'':state?.attempt?.status==='RUNNING'?'exam':state?.attempt?'submitted':state?.candidate?'ready':loginChallenge?'verify':'login';
    document.body.dataset.examStep=view;
    if(view==='ready')$('class-start').after(context);
    else if(candidate)$('class-login-form').before(context);
    else $('class-notice').before(context);
    context.hidden=practice||(candidate&&view!=='login'&&!(view==='ready'&&!state.open));
    context.querySelectorAll('label').forEach(label=>label.hidden=view==='ready');
    $('class-refresh').hidden=candidate&&!!state?.open;
    $('class-page-help').hidden=candidate;
    $('class-login-title').textContent=view==='verify'?'문자 인증':'본인 확인';
    $('class-login-guide').hidden=view==='verify';
  }
  function switchTab(name){
    if(sending)return;
    var running=state?.attempt?.status==='RUNNING',manager=state?.canManage;
    if(running)name='candidate';
    if(managerTabs.includes(name)&&!manager)name='access';
    tab=name;
    var operating=managerTabs.includes(tab);
    document.querySelectorAll('[data-class-panel]').forEach(panel=>{panel.hidden=panel.dataset.classPanel!==tab;});
    document.querySelectorAll('[data-class-tab]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.classTab===tab)));
    $('class-tabs').hidden=!operating;
    $('class-mode-switch').hidden=!manager||running;
    $('class-mode-switch').textContent=operating?'응시 화면 보기':'문제·운영 보기';
    $('class-page-title').textContent=practice?'KCR 모의시험':tab==='candidate'?'KCR 이론시험':'KCR 클래스 운영';
    $('class-page-help').textContent='연도와 분기를 선택해 문제, 응시자, 결과를 관리합니다.';
    syncCandidateView();
    if(running)keepCohort();
  }
  function lockManagement(value){for(var id of ['class-config-panel','class-roster-panel','class-results-panel'])$(id).inert=value;}
  function clearManagement(){
    $('class-practice').hidden=true;
    management=null;bank=null;bankRevision=null;configDirty=noticeDirty=false;
    document.querySelectorAll('.class-question-editor').forEach(dialog=>{dialog.close();dialog.remove();});
    ['class-config-form','class-candidate-form','class-notice-form','class-assessment-form'].forEach(id=>$(id).reset());
    ['class-bank-review','class-roster','class-message-targets','class-message-previews','class-message-history','class-theory-result'].forEach(id=>$(id).replaceChildren());
    $('class-bank-state').textContent='문제를 불러오는 중…';$('class-bank-empty').hidden=true;$('class-bank-composition').hidden=true;$('class-exam-status').textContent='비공개';$('class-exam-settings').open=false;$('class-candidate-editor').open=false;
    $('class-result-candidate').replaceChildren(new Option('응시자를 선택해주세요',''));$('class-result-detail').hidden=true;$('class-message-preview-area').hidden=true;preview=null;
  }
  function draftKey(){return state?.attempt?'kcrClassDraft:'+state.attempt.id:'';}
  function saveDraft(){try{var key=draftKey();if(key){if(pending.size)localStorage.setItem(key,JSON.stringify({revision:state.attempt.revision,answers:Array.from(pending)}));else localStorage.removeItem(key);}}catch{}}
  function restoreDraft(){
    pending.clear();savePaused=false;try{
      var saved=JSON.parse(localStorage.getItem(draftKey())||'null');if(!saved||state.attempt.status!=='RUNNING')return;
      for(var pair of saved.answers||[]){if(state.attempt.questions.some(q=>q.id===pair[0])&&Number.isInteger(pair[1])&&pair[1]>=0&&pair[1]<=3&&state.attempt.answers[pair[0]]!==pair[1]){pending.set(pair[0],pair[1]);state.attempt.answers[pair[0]]=pair[1];}}
      savePaused=pending.size>0&&saved.revision!==state.attempt.revision;
    }catch{}
    if(pending.size)showQuestion(questionIndex);
    if(savePaused){$('class-save-state').textContent='이 기기에 미저장 선택이 있습니다. 현재 문항을 확인하고 다시 저장해주세요.';$('class-retry-save').hidden=false;}else if(pending.size)flushAnswers();
  }
  function clock(attempt){clockBase=performance.now();clockRemaining=Math.max(0,Date.parse(attempt.deadlineAt)-Date.parse(attempt.serverNow));}
  function numberButton(q,index,onClick){
    var answered=Object.hasOwn(state.attempt.answers,q.id);
    var chip=button(String(index+1),onClick,answered?'answered':'secondary');
    chip.setAttribute('aria-label',(index+1)+'번 문항'+(answered?' · 선택함':''));
    chip.setAttribute('aria-current',String(index===questionIndex));
    return chip;
  }
  function centerNumber(){
    var strip=$('class-question-numbers'),current=strip.querySelector('[aria-current=true]');
    if(!current||!strip.clientWidth)return;
    // Fit an odd number of whole buttons so the active number can stay centered.
    var gap=parseFloat(getComputedStyle(strip).columnGap);
    var slots=Math.max(1,Math.floor((strip.clientWidth+gap)/(44+gap)));
    if(slots%2===0)slots--;
    var step=(strip.clientWidth+gap)/slots;
    strip.style.setProperty('--chip-width',(step-gap)+'px');
    strip.scrollLeft=Math.max(0,(questionIndex-Math.floor(slots/2))*step);
  }
  function renderNumbers(){
    var attempt=state.attempt,strip=$('class-question-numbers');
    strip.replaceChildren(...attempt.questions.map((q,i)=>numberButton(q,i,()=>showQuestion(i,true))));
    var count=Object.keys(attempt.answers).length;
    $('class-answer-count').textContent=count+' / '+attempt.questions.length+'문항 선택';
    $('class-map-label').textContent=count===attempt.questions.length&&$('class-review').hidden?'답안 확인':'전체 문항';
    centerNumber();
  }
  function showQuestion(index,navigate){
    if(state?.attempt?.status!=='RUNNING')return;
    var attempt=state.attempt,total=attempt.questions.length;
    questionIndex=Math.max(0,Math.min(index,total-1));
    var q=attempt.questions[questionIndex],prompt=$('class-question-text');
    prompt.textContent=q.prompt;
    $('class-question-progress').textContent=(questionIndex+1)+' / '+total+'문항';
    $('class-position-track').max=total;
    $('class-position-track').value=questionIndex+1;
    var choices=$('class-choices');choices.replaceChildren();
    q.choices.forEach(function(choice,i){
      var label=node('label',undefined,'class-choice'),input=document.createElement('input');
      input.type='radio';input.name='class-answer';input.value=String(i);input.checked=attempt.answers[q.id]===i;
      input.onchange=function(){if(input.checked)choose(q.id,i);};
      label.append(input,node('span',String(i+1),'class-option-number'),node('span',choice));
      choices.appendChild(label);
    });
    $('class-previous').disabled=questionIndex===0;
    $('class-next').disabled=questionIndex===total-1;
    $('class-next').hidden=questionIndex===total-1;
    $('class-review').hidden=questionIndex!==total-1;
    renderNumbers();
    if(navigate){
      if(!practice)try{sessionStorage.setItem(positionKey(),String(questionIndex));}catch{}
      prompt.focus({preventScroll:true});
      window.scrollTo({top:0,behavior:'instant'});
    }
  }
  function showQuestionMap(){
    if(state?.attempt?.status!=='RUNNING')return;
    var attempt=state.attempt,dialog=$('class-question-map');
    var missing=attempt.questions.findIndex(q=>!Object.hasOwn(attempt.answers,q.id));
    var count=Object.keys(attempt.answers).length,total=attempt.questions.length;
    $('class-map-time').textContent=$('class-timer').textContent;
    $('class-map-summary').replaceChildren(node('span','응답 '+count+'문항'),node('span','미응답 '+(total-count)+'문항'));
    function jump(index){dialog.close();showQuestion(index,true);}
    dialog.querySelector('.class-question-map-grid').replaceChildren(...attempt.questions.map((q,i)=>numberButton(q,i,()=>jump(i))));
    $('class-first-missing').hidden=missing===-1;
    $('class-first-missing').onclick=()=>jump(missing);
    dialog.showModal();
  }
  function choose(id,value){
    if(submitting||state?.attempt?.status!=='RUNNING'||clockRemaining-(performance.now()-clockBase)<=0)return;
    state.attempt.answers[id]=value;renderNumbers();
    if(practice)return;
    pending.set(id,value);saveDraft();
    if(!savePaused)flushAnswers();
  }
  function flushAnswers(){
    if(saving)return saving;
    if(savePaused||!pending.size)return;
    saving=saveAnswers().finally(()=>{saving=false;});
    return saving;
  }
  async function saveAnswers(){
    $('class-retry-save').hidden=true;
    $('class-save-state').textContent='저장 중…';
    try{
      while(pending.size&&state?.attempt?.status==='RUNNING'){
        var pair=pending.entries().next().value,id=pair[0],value=pair[1],attempt=state.attempt;
        var reply=await rpc('saveKcrClassAnswer',{attemptId:attempt.id,expectedRevision:attempt.revision,questionId:id,answer:value});
        if(state.attempt!==attempt)return;
        if(!reply.success){
          if(reply.conflict&&reply.attempt?.answers[id]===value)reply.success=true;
          else{if(reply.attempt){var local=Object.assign({},attempt.answers);state.attempt=reply.attempt;for(var [q,v]of pending)state.attempt.answers[q]=local[q]??v;clock(reply.attempt);}throw new Error(reply.message);}
        }
        state.attempt=reply.attempt;clock(reply.attempt);
        if(pending.get(id)===value)pending.delete(id);
        for(var [q,v]of pending)state.attempt.answers[q]=v;
        saveDraft();
        if(state.attempt.status==='SUBMITTED'){pending.clear();saveDraft();renderCandidate();return;}
      }
      $('class-save-state').textContent='저장 완료';
    }catch(error){savePaused=true;saveDraft();$('class-save-state').textContent='미저장 · '+(error.message||'연결을 확인해 주세요.');$('class-retry-save').hidden=false;}
  }
  function tick(){
    if(!state?.attempt||state.attempt.status!=='RUNNING')return;
    var seconds=Math.max(0,Math.ceil((clockRemaining-(performance.now()-clockBase))/1000));$('class-timer').textContent=String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0');$('class-timer').classList.toggle('warning',seconds<=300);
    if($('class-question-map').open)$('class-map-time').textContent=$('class-timer').textContent;
    if(!seconds&&!submitting)submitExam(true);
  }
  function positionKey(){return 'kcrClassPosition:'+state.attempt.id;}
  function renderCandidate(){
    clearInterval(timer);
    var hasCandidate=practice||!!state.candidate,attempt=state.attempt,running=attempt?.status==='RUNNING';
    $('class-login-card').hidden=hasCandidate;
    $('class-ready-card').hidden=!hasCandidate||!!attempt;
    $('class-exam').hidden=!running;
    $('class-submitted').hidden=attempt?.status!=='SUBMITTED';
    if(practice){
      $('class-exam-title').textContent=state.title;
      $('class-candidate-name').textContent='연습용입니다. 실제 응시 기록이나 성적에 반영되지 않습니다.';
      $('class-candidate-question-count').textContent='객관식 '+state.questionCount+'문항';
      $('class-start').textContent='모의시험 시작';
    }else if(hasCandidate){
      $('class-candidate-name').textContent=[state.candidate.name,state.candidate.affiliation].filter(Boolean).join(' · ');
      $('class-exam-title').textContent=state.title;
      $('class-candidate-question-count').textContent=state.questionCount?'객관식 '+state.questionCount+'문항':'문항 준비 중';
      $('class-start').disabled=!state.open||!state.bankReady||!state.candidate.enabled;
      $('class-start').textContent=state.open&&state.bankReady?'시험 시작':'시험 오픈 대기';
    }
    if(tab==='candidate')switchTab('candidate');
    if(running){
      if(!practice)try{questionIndex=Number.parseInt(sessionStorage.getItem(positionKey()),10)||0;}catch{}
      $('class-question').disabled=false;
      $('class-save-state').textContent=practice?'모의 · 기록 안 됨':'자동 저장';
      $('class-retry-save').hidden=true;
      clock(attempt);showQuestion(questionIndex);tick();timer=setInterval(tick,1000);
    }else{
      $('class-question-map').close();
      if(!attempt)$('class-completion').textContent='답안을 제출했습니다.';
      if(attempt&&!practice){
        pending.clear();saveDraft();
        try{sessionStorage.removeItem(positionKey());}catch{}
      }
      $('class-question-text').textContent='';
      $('class-choices').replaceChildren();
      $('class-question-numbers').replaceChildren();
      $('class-question-map').querySelector('.class-question-map-grid').replaceChildren();
    }
  }
  function backToQuestions(){
    location.replace('/kcr-class/?view=questions&cohort='+cohort());
  }
  async function loadPractice(){
    document.querySelector('.class-context').hidden=true;
    $('class-page-title').textContent=$('class-running-title').textContent='KCR 모의시험';
    $('class-page-help').hidden=true;
    $('class-logout').textContent='문제 관리로 돌아가기';
    $('class-logout').onclick=backToQuestions;
    $('class-submitted-logout').textContent='다시 연습하기';
    $('class-submitted-logout').onclick=()=>location.reload();
    var back=document.querySelector('#class-submitted a');
    back.href=$('class-exit').href='/kcr-class/?view=questions&cohort='+cohort();
    back.textContent='문제 관리로 돌아가기';
    document.querySelector('#class-ready-card .mc-muted').textContent='제한시간이 끝나면 자동으로 종료됩니다. 새로고침하거나 나가면 연습 답안이 사라집니다.';
    $('class-result-note').textContent='실제 응시 기록과 점수에는 반영되지 않았습니다.';
    $('class-map-title').textContent='모의 답안 확인';
    $('class-submit').textContent='모의 제출';
    try{
      var paper=success(await rpc('getKcrClassPractice'));
      state={title:paper.title,cohort:paper.cohort,durationSeconds:paper.durationSeconds,
        questionCount:paper.questions.length,questions:paper.questions.map((q,i)=>({...q,id:String(i+1)}))};
      switchTab('candidate');renderCandidate();notice('');
    }catch(error){notice(error.message,true);}
  }
  async function refresh(){
    if(practice)return;
    if(sending||configSaving)return;
    if(saving||pending.size){notice('미저장 선택을 먼저 저장한 뒤 새로고침해주세요.',true);return;}
    var requested=cohort(),requestRevision=++contextRevision;
    lockManagement(true);
    try{
      var result=success(await rpc('getKcrClassState',{cohort:requested}));if(requested!==cohort()||requestRevision!==contextRevision)return;
      state=result;questionIndex=0;renderCandidate();if(state.attempt?.status==='RUNNING')restoreDraft();
      if(!state.canManage)clearManagement();
      if(state.attempt?.status==='RUNNING')switchTab('candidate');
      else if(state.canManage)switchTab(tab==='candidate'||managerTabs.includes(tab)?tab:pageView==='exam'?'candidate':'config');
      else switchTab(pageView==='questions'?'access':'candidate');
      notice(tab==='candidate'&&!state.attempt&&!state.open?'아직 시험이 열리지 않았습니다. 운영팀 안내를 확인해주세요.':'');
      if(state.canManage&&managerTabs.includes(tab))await loadManagement();
    }catch(error){notice(error.message,true);}finally{if(requested===cohort()&&requestRevision===contextRevision)lockManagement(false);}
  }
  async function startExam(){
    if(practice){
      if(!state?.questions||state.attempt)return;
      var now=Date.now();
      state.attempt={status:'RUNNING',answers:{},questions:state.questions,
        serverNow:new Date(now).toISOString(),deadlineAt:new Date(now+state.durationSeconds*1000).toISOString()};
      questionIndex=0;renderCandidate();window.scrollTo(0,0);
      return;
    }
    if(!window.confirm('지금부터 30분 동안 진행됩니다. 시험을 시작할까요?'))return;
    var b=$('class-start');b.disabled=true;
    try{
      state.attempt=success(await rpc('startKcrClassExam')).attempt;
      questionIndex=0;notice('');renderCandidate();window.scrollTo(0,0);
    }catch(e){notice(e.message,true);}finally{b.disabled=false;}
  }
  async function submitExam(automatic){
    if(submitting||state?.attempt?.status!=='RUNNING')return;
    if(practice){
      var missing=state.questionCount-Object.keys(state.attempt.answers).length;
      if(!automatic&&!window.confirm((missing?'미응답 '+missing+'문항이 있습니다. ':'')+'모의시험을 종료할까요? 실제 기록에는 반영되지 않습니다.'))return;
      state={title:state.title,questionCount:state.questionCount,attempt:{status:'SUBMITTED'}};
      $('class-completion').textContent=automatic?'시간이 끝나 모의시험을 종료했습니다.':'모의시험을 마쳤습니다.';
      renderCandidate();window.scrollTo(0,0);
      return;
    }
    if(!automatic){
      if(saving)$('class-submit').textContent='저장 중…';
      await flushAnswers();
      if(submitting||state?.attempt?.status!=='RUNNING')return;
      $('class-submit').textContent='시험 제출';
      if(saving||pending.size){
        $('class-question-map').close();
        $('class-save-state').scrollIntoView({block:'center'});
        return;
      }
      var count=state.attempt.questions.length-Object.keys(state.attempt.answers).length;
      if(!window.confirm((count?'미응답 '+count+'문항이 있습니다. ':'')+'제출 후에는 수정할 수 없습니다. 제출할까요?'))return;
    }
    submitting=true;$('class-submit').disabled=true;$('class-submit').textContent='제출 중…';$('class-question').disabled=true;
    try{
      var reply=success(await rpc('submitKcrClassExam',{attemptId:state.attempt.id,expectedRevision:state.attempt.revision}));
      state.attempt=reply.attempt;
      $('class-completion').textContent=automatic?'시험 시간이 끝나 저장된 답안이 제출되었습니다.':'답안을 제출했습니다.';
      renderCandidate();notice('');window.scrollTo(0,0);
    }catch(e){
      $('class-question-map').close();notice(e.message,true);window.scrollTo(0,0);
      if(automatic){
        clearInterval(timer);
        $('class-save-state').textContent='시간이 끝났습니다. 연결 후 새로고침해 제출 상태를 확인해 주세요.';
      }else $('class-question').disabled=false;
    }finally{submitting=false;$('class-submit').disabled=false;$('class-submit').textContent='시험 제출';}
  }
  function activeQuestions(config){
    var omitted=new Set(config?.excludedQuestionIds||[]);
    return (config?.questions||[]).filter(q=>!omitted.has(q.id));
  }
  function bankDraft(){
    if(!bank){
      var config=management.config;
      bankRevision=config.revision;bank={format:'KCR_CLASS_QUESTION_BANK',version:1,source:config.source,questions:config.questions.slice(),excludedQuestionIds:(config.excludedQuestionIds||[]).slice()};
    }
    return bank;
  }
  function showBank(selected){
    $('class-practice').hidden=!state?.canManage;
    var list=$('class-bank-review'),config=bank||management?.config,questions=activeQuestions(config),archived=(config?.questions?.length||0)-questions.length;
    if(selected==null)selected=Array.from(list.children).findIndex(item=>item.firstElementChild.open);
    list.replaceChildren();$('class-bank-empty').hidden=questions.length>0;
    $('class-bank-state').textContent=questions.length+'문항'+(questions.length?' · 실격 '+questions.filter(q=>q.category==='실격').length+'문항':'')+(archived?' · 보관 '+archived+'문항':'')+(bank?' · 저장 전':'');
    $('class-bank-composition').hidden=config?.questions?.length!==25;
    $('class-exam-format').textContent=(questions.length?'객관식 '+questions.length+'문항 · ':'')+'30분 · 100점 만점 · 70점 이상 기준';
    questions.forEach(function(q,index){
      var item=node('li',undefined,'class-bank-question'),details=node('details'),summary=node('summary'),inner=node('div',undefined,'class-question-detail');
      details.name='class-question-items';details.open=index===Math.max(0,selected);
      summary.append(node('span',String(index+1).padStart(2,'0'),'class-question-number'),node('span',q.prompt,'class-question-prompt'));
      var options=node('ol',undefined,'class-question-options');
      q.choices.forEach(function(value,i){
        var option=node('li',undefined,q.correct===i?'correct':'');option.append(node('span',(i+1)+'. '+value));
        if(q.correct===i)option.appendChild(node('strong','정답','class-correct-label'));options.appendChild(option);
      });
      var revise=button('문제 수정',function(){editBankQuestion(index,revise);});revise.setAttribute('aria-label',(index+1)+'번 문항 수정');
      inner.append(options,node('p','근거: '+q.source,'mc-muted'));
      if(q.explanation)inner.appendChild(node('p','해설: '+q.explanation,'class-question-explanation'));
      inner.appendChild(revise);details.append(summary,inner);item.appendChild(details);list.appendChild(item);
    });
  }
  function changeBankComposition(opener){
    var original=bank||management?.config;
    if(original?.questions.length!==25)return;
    var editingCohort=cohort(),excluded=new Set(original.excludedQuestionIds||[]),dialog=node('dialog',undefined,'class-question-editor class-question-selection');
    var list=node('div',undefined,'class-question-selection-list'),status=node('p','','mc-muted'),apply=button('구성 반영',commit,'class-selection-apply');
    status.setAttribute('role','status');dialog.setAttribute('aria-label','시험 문항 구성');
    function close(){dialog.close();dialog.remove();if(opener.isConnected)opener.focus();}
    var inputs=original.questions.map(function(q,i){
      var label=node('label',undefined,'class-question-selection-row'),input=document.createElement('input'),prompt=node('span',(i+1)+'. '+q.prompt+(q.category?' · '+q.category:''));
      input.type='checkbox';input.value=q.id;input.checked=excluded.has(q.id);input.setAttribute('aria-label',(i+1)+'번 문항 제외');
      prompt.id='class-selection-prompt-'+i;input.setAttribute('aria-describedby',prompt.id);input.onchange=update;label.append(input,prompt);list.appendChild(label);return input;
    });
    function selection(){return inputs.filter(input=>input.checked).map(input=>input.value);}
    function update(){
      var count=selection().length;
      status.textContent=count===0?'25문항 사용':count===5?'20문항 사용 · 5문항 보관':count+'문항 선택 · 5개를 선택하거나 모두 해제하세요.';
      apply.disabled=(count!==0&&count!==5)||inputs.every(input=>input.checked===excluded.has(input.value));
    }
    function commit(){
      if(!management||editingCohort!==cohort()||original!==(bank||management.config)){status.textContent='문제 목록이 바뀌었습니다. 창을 닫고 다시 열어주세요.';return;}
      var chosen=selection();if(chosen.length!==0&&chosen.length!==5)return;
      bankDraft().excludedQuestionIds=chosen;configDirty=true;$('class-reviewed').checked=false;
      showBank(0);close();$('class-exam-settings').open=true;
      notice((25-chosen.length)+'문항으로 구성했습니다. 시험 설정 저장을 눌러 반영하세요.');
    }
    var actions=node('div',undefined,'mc-actions');actions.append(apply,button('취소',close));
    dialog.append(node('h2','시험 문항 구성'),node('p','보관할 문항 5개를 선택해 시험을 20문항으로 구성하세요. 모두 해제하면 25문항을 사용합니다.'),list,status,actions);
    dialog.addEventListener('cancel',function(event){event.preventDefault();close();});document.body.appendChild(dialog);update();dialog.showModal();
  }
  function editBankQuestion(index,opener){
    if(!management)return;var original=bank||management.config,questions=activeQuestions(original),q=questions[index];if(!q)return;
    var editingCohort=cohort();
    var dialog=node('dialog',undefined,'kcl-mfa-dialog class-question-editor'),form=document.createElement('form'),editError=node('p','','class-inline-error');editError.setAttribute('role','alert');dialog.setAttribute('aria-label',(index+1)+'번 문항 수정');dialog.append(node('h2',(index+1)+'번 문항 수정'),node('p','저장 후 시작하는 시험부터 적용됩니다.'));
    function field(title,name,value,multi,max){var label=node('label',title),input=document.createElement(multi?'textarea':'input');input.name=name;input.value=value||'';input.maxLength=max||700;input.required=name!=='explanation';label.appendChild(input);form.appendChild(label);return input;}
    var number=field('문제 번호','position',String(index+1),false);
    number.type='number';number.min='1';number.max=String(questions.length);number.step='1';number.inputMode='numeric';number.setAttribute('aria-describedby','class-question-position-help');
    var help=node('p','번호를 바꾸면 해당 위치로 이동하고, 사이에 있는 문제는 자동으로 순서가 바뀝니다.','mc-muted');help.id='class-question-position-help';form.appendChild(help);
    field('문제','prompt',q.prompt,true,1500);q.choices.forEach(function(text,i){field('선택지 '+(i+1),'choice'+i,text,false,700);});
    var correctLabel=node('label'),correctText=node('span','정답'),correct=document.createElement('select');correctText.id='class-question-correct-label';correct.name='correct';correct.setAttribute('aria-labelledby',correctText.id);q.choices.forEach(function(_,i){correct.add(new Option((i+1)+'번',String(i)));});correct.value=String(q.correct);correctLabel.append(correctText,correct);form.appendChild(correctLabel);
    field('분류','category',q.category,false,60);field('규정 근거','source',q.source,false,200);field('운영진용 해설','explanation',q.explanation,true,1500);
    var actions=node('div',undefined,'mc-actions'),save=node('button','수정 반영'),cancel=button('취소',close);save.type='submit';actions.append(save,cancel);form.append(editError,actions);dialog.appendChild(form);
    function close(){dialog.close();dialog.remove();if(opener?.isConnected)opener.focus();}
    form.onsubmit=function(event){
      event.preventDefault();
      var current=activeQuestions(bank||management?.config),position=number.valueAsNumber;
      if(!management||editingCohort!==cohort()||original!==(bank||management.config)||current[index]?.id!==q.id){
        editError.textContent='분기 또는 문제 목록이 바뀌었습니다. 창을 닫고 다시 열어주세요.';return;
      }
      if(!Number.isInteger(position)||position<1||position>current.length){
        editError.textContent='문제 번호는 1~'+current.length+' 사이의 정수로 입력해주세요.';return;
      }
      var choices=Array.from({length:4},(_,i)=>form.elements['choice'+i].value.trim()),prompt=form.elements.prompt.value.trim();
      if(!prompt||choices.some(v=>!v)||new Set(choices).size!==4){editError.textContent='문제와 서로 다른 선택지 4개를 입력해주세요.';return;}
      var updated=Object.assign({},q,{prompt,choices,correct:Number(correct.value),category:form.elements.category.value.trim(),source:form.elements.source.value.trim(),explanation:form.elements.explanation.value.trim()});
      // Reorder active positions without changing stored question identities or archived slots.
      var draft=bankDraft(),excluded=new Set(draft.excludedQuestionIds);
      current.splice(index,1);current.splice(position-1,0,updated);
      draft.questions=draft.questions.map(question=>excluded.has(question.id)?question:current.shift());
      configDirty=true;$('class-reviewed').checked=false;
      showBank(position-1);close();$('class-exam-settings').open=true;
      $('class-bank-review').children[position-1].querySelector('summary').focus();
      notice((position===index+1?'문제를 수정했습니다.':(index+1)+'번 문제를 '+position+'번으로 옮겼습니다.')+' 시험 설정 저장을 눌러 반영하세요.');
    };
    dialog.addEventListener('cancel',function(event){event.preventDefault();close();});document.body.appendChild(dialog);dialog.showModal();number.focus();
  }
  async function loadManagement(){
    var requested=cohort(),revision=contextRevision,result=success(await rpc('getKcrClassManagement',{cohort:requested}));if(requested!==cohort()||revision!==contextRevision||!state?.canManage||!managerTabs.includes(tab))return;management=result;var cfg=management.config;
    $('class-exam-status').textContent=cfg.open?'시험 열림':'비공개';
    if(!configDirty){$('class-config-title').value=cfg.title;$('class-open').checked=cfg.open;}
    if(!noticeDirty){$('class-ot-schedule').value=cfg.otSchedule;$('class-prelim-schedule').value=cfg.prelimSchedule;$('class-additional-notice').value=cfg.additionalNotice;$('class-pass-template').value=cfg.passTemplate;$('class-fail-template').value=cfg.failTemplate;}
    if(!bank)showBank();renderRoster();renderResults();renderMessageTargets();
    var history=$('class-message-history');history.replaceChildren();management.messageHistory.forEach(function(item){var c=management.roster.find(c=>c.id===item.candidateId),row=node('p',(c?.name||'응시자')+' · '+item.state+' · '+new Date(item.finishedAt||item.createdAt).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'}),'class-message-history-item');history.appendChild(row);});if(!management.messageHistory.length)history.appendChild(node('p','아직 발송 요청이 없습니다.','mc-muted'));
  }
  function resetCandidate(){$('class-candidate-form').reset();$('class-candidate-id').value='';$('class-candidate-revision').value='0';$('class-new-enabled').checked=true;}
  function renderRoster(){
    var list=$('class-roster');list.replaceChildren();
    management.roster.forEach(function(c){var row=node('div',undefined,'class-person'),copy=node('div');copy.append(node('strong',c.name),node('p',KCLPhone.format(c.phone)+' · '+(c.affiliation||'소속 미입력')),node('p',(c.attempt?c.attempt.status==='SUBMITTED'?'제출 완료':'응시 중':'응시 전')+(c.enabled?'':' · 신규 응시 중지')));row.append(copy,button('수정',function(){$('class-candidate-editor').open=true;$('class-candidate-id').value=c.id;$('class-candidate-revision').value=c.revision;$('class-new-name').value=c.name;$('class-new-phone').value=KCLPhone.format(c.phone);$('class-new-affiliation').value=c.affiliation;$('class-new-enabled').checked=c.enabled;$('class-new-name').focus();}));list.appendChild(row);});
    if(!management.roster.length)list.appendChild(node('p','등록한 응시자가 없습니다.','mc-muted'));
  }
  function renderResults(){
    var select=$('class-result-candidate'),old=select.value;select.replaceChildren(new Option('응시자를 선택해주세요',''));
    management.roster.forEach(function(c){select.add(new Option(c.name+' · '+(c.attempt?.status==='SUBMITTED'?'제출 완료':c.attempt?'응시 중':'응시 전'),c.id));});if(management.roster.some(c=>c.id===old))select.value=old;showResult();
  }
  function showResult(){
    var c=management?.roster.find(c=>c.id===$('class-result-candidate').value);$('class-result-detail').hidden=!c;if(!c)return;
    var result=c.attempt?.result;$('class-theory-result').textContent=result?'이론시험 '+result.score+' / 100점 · '+result.correct+' / '+result.total+'문항 정답 · '+(result.passed?'70점 기준 충족':'70점 기준 미달')+(result.timedOut?' · 시간 종료':''):'아직 제출된 이론시험이 없습니다.';
    var a=c.assessment;$('class-calibration').value=a?.calibration||'PENDING';$('class-calibration-sd').value=a?.standardDeviation??'';$('class-calibration-note').value=a?.calibrationNote||'';$('class-final-decision').value=a?.decision||'PENDING';$('class-decision-reason').value=a?.reason||'';
  }
  function renderMessageTargets(){
    var list=$('class-message-targets');list.replaceChildren();management.roster.forEach(function(c){var row=node('div',undefined,'class-person'),label=node('label'),input=document.createElement('input');input.type='checkbox';input.value=c.id;input.className='class-message-target';input.disabled=!['PASS','FAIL'].includes(c.assessment?.decision);var text=node('span',c.name+' · '+(c.assessment?.decision==='PASS'?'합격':c.assessment?.decision==='FAIL'?'불합격':'확정 전'));text.appendChild(node('small',KCLPhone.format(c.phone)));label.append(input,text);row.appendChild(label);list.appendChild(row);});$('class-message-preview').disabled=!management.smsReady;
  }
  async function saveConfig(noticeOnly){
    if(!management||management.config.cohort!==cohort())throw new Error('선택한 분기 설정을 먼저 불러와주세요.');var cfg=management.config,input={expectedRevision:cfg.revision,open:noticeOnly?cfg.open:$('class-open').checked,title:noticeOnly?cfg.title:$('class-config-title').value};
    for(var [field,id]of [['otSchedule','class-ot-schedule'],['prelimSchedule','class-prelim-schedule'],['additionalNotice','class-additional-notice'],['passTemplate','class-pass-template'],['failTemplate','class-fail-template']])input[field]=noticeOnly?$(id).value:cfg[field];
    if(!noticeOnly&&bank){input.bank=bank;input.expectedRevision=bankRevision;}
    if(input.open&&(!management.config.open||input.bank)&&!$('class-reviewed').checked)throw new Error('문항·정답·실격 기준을 검토한 뒤 확인에 체크해주세요.');
    input.reviewConfirmed=$('class-reviewed').checked;var response=success(await rpc('saveKcrClassConfiguration',input));if(noticeOnly){noticeDirty=false;if(bank&&bankRevision===cfg.revision)bankRevision=response.revision;}else{bank=null;bankRevision=null;configDirty=false;$('class-bank-file').value='';$('class-reviewed').checked=false;}await loadManagement();notice(response.message||'저장했습니다.');
  }
  async function saveSettingsFrom(form,noticeOnly){
    if(configSaving)return;
    configSaving=true;busy(form,true);
    var controls=document.querySelectorAll('.class-context input,.class-context select,.class-context button');
    controls.forEach(el=>el.disabled=true);
    try{await saveConfig(noticeOnly);var section=$(noticeOnly?'class-message-settings':'class-exam-settings');section.open=false;section.querySelector('summary').focus();}catch(error){notice(error.message,true);}
    finally{configSaving=false;busy(form,false);controls.forEach(el=>el.disabled=false);}
  }
  async function previewMessages(){
    try{
      var ids=Array.from(document.querySelectorAll('.class-message-target:checked')).map(el=>el.value);preview=success(await rpc('previewKcrClassMessages',{candidateIds:ids,retryRejected:$('class-message-retry-rejected').checked}));var list=$('class-message-previews');list.replaceChildren();
      preview.recipients.forEach(function(recipient){var card=node('article',undefined,'class-message-card');card.append(node('h3',recipient.name+' · '+KCLPhone.format(recipient.phone)),node('pre',recipient.text));list.appendChild(card);});$('class-message-confirmed').checked=false;$('class-message-preview-area').hidden=false;$('class-message-progress').textContent=preview.recipients.length+'명 · 5분 이내 확인 후 발송해주세요.';
    }catch(e){notice(e.message,true);}
  }
  async function sendMessages(){
    if(sending||!preview)return;if(!$('class-message-confirmed').checked){notice('발송 대상·문구·비용 발생 확인에 체크해주세요.',true);return;}
    if(!window.confirm(preview.recipients.length+'명에게 결과 안내 문자를 발송할까요? 발송 비용이 발생하며 전송한 문자는 취소할 수 없습니다.'))return;
    sending=true;stopSending=false;$('class-message-send').disabled=true;$('class-message-stop').hidden=false;$('class-message-stop').disabled=false;document.querySelectorAll('.class-context input,.class-context select,.class-context button').forEach(el=>el.disabled=true);
    var accepted=0;
    try{for(var recipient of preview.recipients){if(stopSending)break;$('class-message-progress').textContent=recipient.name+' · 발송 요청 중…';var result=await rpc('sendKcrClassMessage',{previewId:preview.previewId,candidateId:recipient.candidateId,confirmed:true});if(!result.success)throw new Error(result.message);accepted++;}$('class-message-progress').textContent=accepted+'명 발송 요청 접수'+(stopSending?' · 이후 발송을 중지했습니다.':' · 실제 수신 여부는 발송 내역을 확인해주세요.');}
    catch(e){$('class-message-progress').textContent=accepted+'명 접수 후 중단했습니다. '+e.message+' 자동 재발송하지 않습니다.';}
    finally{sending=false;preview=null;$('class-message-send').disabled=false;$('class-message-stop').hidden=true;document.querySelectorAll('.class-context input,.class-context select,.class-context button').forEach(el=>el.disabled=false);await loadManagement();}
  }
  $('class-refresh').onclick=refresh;
  ['class-year','class-quarter'].forEach(function(id){$(id).onchange=function(){
    if(state&&(state.attempt?.status==='RUNNING'||pending.size||((configDirty||noticeDirty||bank)&&!window.confirm('저장하지 않은 운영 설정이 있습니다. 분기를 바꿀까요?')))){
      notice(state.attempt?.status==='RUNNING'?'응시 중에는 분기를 바꿀 수 없습니다.':'현재 분기를 유지합니다.',state.attempt?.status==='RUNNING');
      var parts=state.cohort.split('-Q');$('class-year').value=parts[0];$('class-quarter').value=parts[1];return;
    }
    keepCohort();
    clearManagement();resetCandidate();loginChallenge='';$('class-verify-form').hidden=true;$('class-login-form').hidden=false;refresh();
  };});
  document.querySelectorAll('[data-class-tab]').forEach(function(b){b.onclick=function(){if(sending||configSaving)return;switchTab(b.dataset.classTab);notice('');};});
  $('class-mode-switch').onclick=async function(){
    if(sending||configSaving||state?.attempt?.status==='RUNNING')return;
    if(managerTabs.includes(tab)){
      if((configDirty||noticeDirty||bank)&&!window.confirm('저장하지 않은 설정을 닫고 응시 화면으로 이동할까요?'))return;
      clearManagement();pageView='exam';switchTab('candidate');
    }else if(state?.canManage){pageView='questions';switchTab('config');}
    var url=new URL(location.href);url.searchParams.set('view',pageView);history.replaceState(null,'',url);
    await refresh();
  };
  $('class-login-form').onsubmit=async function(event){event.preventDefault();busy(this,true);try{var result=success(await rpc('requestKcrClassOtp',{name:this.elements.name.value,phone:KCLPhone.digits(this.elements.phone.value)}));loginChallenge=result.challengeToken;this.hidden=true;$('class-verify-form').hidden=false;syncCandidateView();$('class-login-code').focus();notice(result.message);}catch(e){notice(e.message,true);}finally{busy(this,false);}};
  $('class-verify-form').onsubmit=async function(event){event.preventDefault();busy(this,true);try{success(await rpc('verifyKcrClassOtp',{challengeToken:loginChallenge,code:this.elements.code.value}));this.reset();await refresh();}catch(e){notice(e.message,true);}finally{busy(this,false);}};
  $('class-login-back').onclick=function(){
    loginChallenge='';$('class-verify-form').reset();$('class-login-form').hidden=false;$('class-verify-form').hidden=true;
    syncCandidateView();notice('');$('class-login-phone').focus();
  };
  async function logoutCandidate(){try{success(await rpc('logoutKcrClass'));pending.clear();loginChallenge='';$('class-login-form').reset();$('class-login-form').hidden=false;$('class-verify-form').reset();$('class-verify-form').hidden=true;await refresh();}catch(e){notice(e.message,true);}}
  $('class-logout').onclick=logoutCandidate;$('class-submitted-logout').onclick=logoutCandidate;
  $('class-start').onclick=startExam;
  $('class-previous').onclick=()=>showQuestion(questionIndex-1,true);
  $('class-next').onclick=()=>showQuestion(questionIndex+1,true);
  $('class-review').onclick=$('class-question-map-open').onclick=showQuestionMap;
  $('class-map-close').onclick=()=>$('class-question-map').close();
  $('class-submit').onclick=()=>submitExam(false);
  $('class-retry-save').onclick=function(){savePaused=false;flushAnswers();};
  $('class-exit').onclick=function(event){
    if(practice){
      event.preventDefault();
      if(window.confirm('나가면 연습 답안이 사라집니다. 모의시험을 종료할까요?'))backToQuestions();
      return;
    }
    if(pending.size||saving){
      event.preventDefault();
      $('class-save-state').scrollIntoView({block:'center'});
    }else if(!window.confirm('나가도 시험 시간은 계속 흐릅니다. 나갈까요?'))event.preventDefault();
  };
  new ResizeObserver(centerNumber).observe($('class-question-numbers'));
  $('class-practice').onclick=function(){
    if(!state?.canManage||tab!=='config'||sending||configSaving)return;
    if(configDirty||noticeDirty||bank){notice('수정한 내용을 저장한 후 모의시험을 시작해 주세요.',true);return;}
    if(management?.config.cohort!==cohort()||!activeQuestions(management.config).length){
      notice('선택한 분기에 시험 문항을 먼저 저장해 주세요.',true);return;
    }
    location.assign('/kcr-class/?view=practice&cohort='+cohort());
  };
  $('class-bank-pick').onclick=function(){$('class-bank-file').click();};
  $('class-bank-composition').onclick=function(){changeBankComposition(this);};
  $('class-bank-file').onchange=async function(){
    var requested=cohort(),revision=contextRevision;
    try{
      var file=this.files[0];if(!file)return;
      if(file.size>2*1024*1024)throw new Error('문제 파일이 너무 큽니다.');
      var parsed=JSON.parse(await file.text());
      if(requested!==cohort()||revision!==contextRevision||tab!=='config'||!state?.canManage||!management)return;
      if(parsed?.format!=='KCR_CLASS_QUESTION_BANK'||parsed.version!==1||!Array.isArray(parsed.questions)||![20,25].includes(parsed.questions.length)||
        parsed.questions.some(q=>!q||typeof q.prompt!=='string'||!Array.isArray(q.choices)||q.choices.length!==4||q.choices.some(v=>typeof v!=='string')||!Number.isInteger(q.correct)||q.correct<0||q.correct>3)){
        throw new Error('관리자 전용 20문항 또는 25문항 파일을 선택해주세요.');
      }
      var excluded=Object.hasOwn(parsed,'excludedQuestionIds')?parsed.excludedQuestionIds:[],known=new Set(parsed.questions.map(q=>q.id));
      if(!Array.isArray(excluded)||new Set(excluded).size!==excluded.length||excluded.some(id=>!known.has(id))||![20,25].includes(parsed.questions.length-excluded.length))throw new Error('제외할 문제를 확인해주세요.');
      bank=Object.assign({},parsed,{excludedQuestionIds:excluded});bankRevision=management.config.revision;configDirty=true;showBank(0);$('class-reviewed').checked=false;
      $('class-exam-settings').open=true;notice('문제 '+activeQuestions(bank).length+'개를 불러왔습니다. 아직 저장하지 않았습니다.');
    }catch(e){notice(e.message,true);}finally{this.value='';}
  };
  $('class-config-form').onsubmit=function(event){event.preventDefault();saveSettingsFrom(this,false);};
  $('class-config-form').addEventListener('input',function(){configDirty=true;});$('class-notice-form').addEventListener('input',function(){noticeDirty=true;});
  $('class-notice-form').onsubmit=function(event){event.preventDefault();saveSettingsFrom(this,true);};
  $('class-candidate-form').onsubmit=async function(event){event.preventDefault();busy(this,true);try{success(await rpc('saveKcrClassCandidate',{id:$('class-candidate-id').value||undefined,expectedRevision:Number($('class-candidate-revision').value||0),name:$('class-new-name').value,phone:KCLPhone.digits($('class-new-phone').value),affiliation:$('class-new-affiliation').value,enabled:$('class-new-enabled').checked}));resetCandidate();$('class-candidate-editor').open=false;await loadManagement();notice('응시자를 저장했습니다.');}catch(e){notice(e.message,true);}finally{busy(this,false);}};
  $('class-candidate-add').onclick=function(){resetCandidate();$('class-candidate-editor').open=true;$('class-new-name').focus();};
  $('class-candidate-cancel').onclick=function(){resetCandidate();$('class-candidate-editor').open=false;$('class-candidate-add').focus();};
  $('class-roster-import').onclick=async function(){var button=this;button.disabled=true;try{var rows=$('class-roster-paste').value.split(/\r?\n/).filter(line=>line.trim()).map(line=>line.split(/\t|,/).map(v=>v.trim()));if(!rows.length||rows.length>100||rows.some(row=>row.length<2))throw new Error('한 번에 1~100명의 성함·전화번호·소속을 입력해주세요.');if(!window.confirm(rows.length+'명의 명단을 검토했습니다. 이 분기에 등록할까요?'))return;var added=0,skipped=0;for(var row of rows){if(management.roster.some(c=>c.phone===row[1].replace(/\D/g,''))){skipped++;continue;}var result=success(await rpc('saveKcrClassCandidate',{expectedRevision:0,name:row[0],phone:row[1],affiliation:row.slice(2).join(', '),enabled:true}));management.roster.push(result.candidate);added++;}await loadManagement();notice(added+'명 등록 · 중복 '+skipped+'명 건너뜀.');}catch(e){notice(e.message,true);await loadManagement();}finally{button.disabled=false;}};
  $('class-result-candidate').onchange=showResult;
  $('class-assessment-form').onsubmit=async function(event){event.preventDefault();var c=management.roster.find(c=>c.id===$('class-result-candidate').value);if(!c)return;busy(this,true);try{success(await rpc('saveKcrClassAssessment',{candidateId:c.id,expectedRevision:c.assessment?.revision||0,calibration:$('class-calibration').value,standardDeviation:$('class-calibration-sd').value,calibrationNote:$('class-calibration-note').value,decision:$('class-final-decision').value,reason:$('class-decision-reason').value}));await loadManagement();notice('최종 판정을 저장했습니다. 문자는 발송하지 않았습니다.');}catch(e){notice(e.message,true);}finally{busy(this,false);}};
  $('class-message-select-all').onclick=function(){document.querySelectorAll('.class-message-target:not(:disabled)').forEach(el=>el.checked=true);};$('class-message-clear').onclick=function(){document.querySelectorAll('.class-message-target').forEach(el=>el.checked=false);};$('class-message-preview').onclick=previewMessages;$('class-message-send').onclick=sendMessages;$('class-message-stop').onclick=function(){stopSending=true;this.disabled=true;$('class-message-progress').textContent='현재 발송 요청 후 중지합니다. 이미 전송한 문자는 취소되지 않습니다.';};
  window.addEventListener('beforeunload',function(event){if(sending||pending.size||saving||configSaving||configDirty||noticeDirty){event.preventDefault();event.returnValue='';}});
  window.addEventListener('storage',function(event){
    if(!['kclAdminActor','kclAssessmentSession',null].includes(event.key))return;
    if(practice){location.reload();return;}
    contextRevision++;
    if(state)state.canManage=false;
    clearManagement();lockManagement(false);switchTab(pageView==='questions'?'access':'candidate');
    notice('운영 계정이 변경되었습니다. 새로고침해 권한을 다시 확인해주세요.');
  });
  if(practice){
    window.addEventListener('pageshow',event=>{if(event.persisted)location.reload();});
    loadPractice();
  }else refresh();
})();
