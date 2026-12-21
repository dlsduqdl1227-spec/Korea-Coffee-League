/* Decorative only: never delay a link, focus a control or touch a draft. */
(function(){
  'use strict';
  if(window.top!==window)return; // The embedded paper-entry sheet keeps its own lifecycle.
  var root=document.documentElement;
  var reduced=window.matchMedia?window.matchMedia('(prefers-reduced-motion: reduce)'):{matches:false};
  var routes=new Set(['/','/competition/','/assessment/','/debriefing/','/admin/','/account/','/registry/','/kcr-class/','/security/','/camera/']);
  var pendingTimer,viewTimer,enteringView;
  // One status surface, independent of the score form. No navigation delay,
  // API parameters, credentials or participant details are held by the indicator.
  var notice=document.createElement('div');
  notice.id='kcl-activity';
  notice.hidden=true;
  notice.setAttribute('role','status');
  notice.setAttribute('aria-live','polite');
  notice.setAttribute('aria-atomic','true');
  notice.innerHTML='<div class="kcl-activity-card"><span aria-hidden="true"></span><b></b></div>';
  document.body.appendChild(notice);
  var message=notice.querySelector('b'),recentTrigger,noticeTimer,triggerTimer;
  var requests=new Set(),activeButtons=new WeakMap(),groupFailed=false;
  function display(mode,label){
    clearTimeout(noticeTimer);
    notice.dataset.state=mode;
    message.textContent=label;
    notice.hidden=false;
  }
  function dismiss(when){
    clearTimeout(noticeTimer);
    noticeTimer=setTimeout(function(){
      notice.hidden=true;
      message.textContent='';
    },when);
  }
  function routeFeedback(ms){
    if(reduced.matches||requests.size||root.classList.contains('kcl-home-intro')||notice.dataset.state==='done'&&!notice.hidden)return;
    display('route','이동 중');
    dismiss(ms||4200);
  }
  function track(action){
    var button=recentTrigger;
    var commit=/^(submit|complete|confirm|finalize|resubmit|returnFinal|save|upsert|delete|updateReview|updateCompetition|approve|reject|apply|import|reset|sendOTP|verifyOTP)/.test(action);
    var load=/^(get|list|load|fetch|search|login|adminLogin|judgeLogin|operatorLogin|request|verify|register)/.test(action);
    if(!commit&&(!button||!load))return;
    if(/(heartbeat|presence|draft|autosave|health|usage)/i.test(action))return;
    var label=!commit?'불러오는 중':/^(submit|resubmit)/.test(action)?'제출 중':
      /^delete/.test(action)?'삭제 중':/^(save|upsert|update)/.test(action)?'저장 중':'처리 중';
    if(!requests.size)groupFailed=false;
    var item={button:button,commit:commit,label:label};
    requests.add(item);
    if(button&&commit){
      if(!activeButtons.has(button))activeButtons.set(button,{busy:button.getAttribute('aria-busy'),count:0});
      activeButtons.get(button).count++;
      button.setAttribute('aria-busy','true');
      button.classList.add('kcl-in-flight');
    }
    // Never turn a quick read or a background poll into a flashing overlay.
    clearTimeout(noticeTimer);
    if(commit||notice.dataset.state==='work'&&!notice.hidden)display('work',label);
    else noticeTimer=setTimeout(function(){if(requests.has(item))display('work',label);},180);
    return function(ok){
      if(!requests.delete(item))return;
      var entry=commit&&button&&activeButtons.get(button);
      if(entry&&!--entry.count){
        button.classList.remove('kcl-in-flight');
        if(entry.busy===null)button.removeAttribute('aria-busy');
        else button.setAttribute('aria-busy',entry.busy);
        activeButtons.delete(button);
      }
      if(commit&&!ok)groupFailed=true;
      if(requests.size){
        display('work',requests.values().next().value.label);
      }else if(commit&&ok&&!groupFailed){
        display('done',label==='제출 중'?'제출 완료':label==='저장 중'?'저장 완료':label==='삭제 중'?'삭제 완료':'완료');
        dismiss(730);
      }else{
        clearTimeout(noticeTimer);
        notice.hidden=true;
      }
    };
  }
  function trigger(event){
    var button=event.submitter||event.target.closest?.('button,input[type=submit],[role=button]');
    if(!button)return;
    if(activeButtons.has(button)){
      event.preventDefault();event.stopImmediatePropagation();return;
    }
    recentTrigger=button;
    clearTimeout(triggerTimer);
    triggerTimer=setTimeout(function(){recentTrigger=null;},0);
    if(event.type==='click'&&button.matches('.ops-steps button,[data-team-step],.kcl-competition-switch button,.desk-switch button,.kcl-account-tabs button,.class-tabs button,[data-practice],[data-station-pane]')&&
        !button.matches(':disabled,.active,[aria-current],[aria-pressed=true],[aria-selected=true]'))routeFeedback(320);
  }
  document.addEventListener('click',trigger,true);
  document.addEventListener('submit',trigger,true);
  function activeView(){
    return document.querySelector('.eval-wrap.active,.panel.active')||document.querySelector('main');
  }
  function stopPending(){
    clearTimeout(pendingTimer);
    root.classList.remove('kcl-page-pending');
    if(notice.dataset.state==='route'){clearTimeout(noticeTimer);notice.hidden=true;}
  }
  function clearReveal(){
    clearTimeout(viewTimer);
    if(enteringView){enteringView.classList.remove('kcl-view-entering');enteringView=null;}
  }
  function begin(){
    if(reduced.matches||root.classList.contains('kcl-page-pending'))return;
    root.classList.add('kcl-page-pending');
    routeFeedback();
    // Even a cancelled or unusually slow navigation must leave the page usable.
    pendingTimer=setTimeout(stopPending,4200);
  }
  function reveal(view,previous){
    if(!view||view===previous||view===enteringView||reduced.matches||root.classList.contains('kcl-home-intro'))return;
    if(previous)routeFeedback(320);
    clearReveal();
    enteringView=view;
    view.classList.add('kcl-view-entering');
    viewTimer=setTimeout(clearReveal,280);
  }
  function linkedPage(anchor){
    if(!anchor||anchor.hasAttribute('download')||(anchor.target&&anchor.target.toLowerCase()!=='_self'))return false;
    var url;
    try{url=new URL(anchor.href,location.href);}catch(e){return false;}
    if(url.origin!==location.origin||!/^https?:$/.test(url.protocol))return false;
    if(url.pathname===location.pathname&&url.search===location.search)return false;
    var path=url.pathname.replace(/\/index\.html$/,'/');
    return routes.has(path.endsWith('/')?path:path+'/');
  }
  document.addEventListener('click',function(event){
    if(event.defaultPrevented||event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
    var anchor=event.target.closest&&event.target.closest('a[href]');
    if(linkedPage(anchor))begin();
  });
  window.addEventListener('pagehide',function(){
    stopPending();clearReveal();clearTimeout(noticeTimer);
    notice.hidden=true;
    recentTrigger=null;
  });
  window.addEventListener('pageshow',function(event){
    stopPending();
    if(event.persisted)reveal(activeView());
  });
  if(reduced.addEventListener)reduced.addEventListener('change',function(event){
    if(event.matches){stopPending();clearReveal();}
  });
  window.KCLPageMotion=Object.freeze({activeView:activeView,begin:begin,reveal:reveal,track:track});
  reveal(activeView());
})();
