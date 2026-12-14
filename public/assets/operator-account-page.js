(function(){
  'use strict';
  const get=id=>document.getElementById(id);
  const params=new URLSearchParams(location.search),requested=params.get('view')||'manage',view=requested==='team'?'signup':requested,actor=KCLAccount.savedActor();
  if(requested!==view){params.set('view',view);history.replaceState(history.state,'',location.pathname+'?'+params.toString());}
  const paths=new Set(['/assessment/','/admin/','/registry/']);
  function nextPage(){
    try{
      const u=new URL(params.get('next')||((view==='manage'||view==='admin')?'/admin/':'/assessment/'),location.origin);
      if(u.origin===location.origin&&paths.has(u.pathname))return u.pathname+u.search;
    }catch{}
    return view==='manage'||view==='admin'?'/admin/':'/assessment/';
  }
  const home=nextPage(),status=get('account-status'),title=get('account-title'),intro=get('account-intro');
  get('account-back').href=home;get('account-finish-link').href=home;
  function statusAt(node,value='',error=false){node.textContent=value;node.dataset.error=String(error);}
  async function rpc(action,...args){
    const r=await KCLAccount.rpc(action,args);
    if(!r?.success)throw new Error(r?.message||'연결을 확인한 뒤 다시 시도해주세요.');
    return r;
  }
  async function busy(form,run,notice){
    const button=form.querySelector('button[type=submit]');
    if(button.disabled)return;
    button.disabled=true;form.setAttribute('aria-busy','true');
    const keep=button.textContent;button.textContent='처리 중…';statusAt(notice);
    try{await run();}catch(error){statusAt(notice,error.message||'요청을 처리하지 못했습니다.',true);}
    finally{button.disabled=false;button.textContent=keep;form.removeAttribute('aria-busy');}
  }
  function verifyPage(own,channels){
    const labels={
      signup:['회원가입','등록 명단과 같은 이름과 휴대폰 번호를 적어주세요. 관리자가 신청을 확인해 승인하면 로그인할 수 있습니다.','가입 신청'],
      admin:['관리자 아이디 등록','현재 로그인한 관리자의 등록 휴대폰으로 본인을 확인합니다.','관리자 아이디 등록'],
      reset:['비밀번호 찾기','등록한 연락처를 확인하고 새 비밀번호를 설정합니다.','비밀번호 변경'],
      find:['아이디 찾기','등록한 이름과 휴대폰 번호로 본인 확인 후 이메일 아이디를 확인합니다.','아이디 확인'],
      'verify-email':['복구 이메일 확인','등록한 이메일 주소가 본인 주소인지 확인합니다.','이메일 확인']
    };
    const mode=labels[view];
    if(!mode){statusAt(status,'요청하신 화면을 찾을 수 없습니다.',true);return;}
    title.textContent=mode[0];intro.textContent=mode[1];statusAt(status);
    if(view==='admin'&&(!own||own.role!=='admin'||own.enrolled||own.cutover)){
      statusAt(status,own?.enrolled?'이미 이메일 아이디가 등록되어 있습니다.':own?.cutover?'다른 사용자와 동일하게 회원가입 후 관리자 승인을 받아주세요.':'먼저 운영센터에서 관리자로 로그인해주세요.',true);return;
    }
    const request=get('account-request'),confirm=get('account-confirm'),verify=get('account-verify');
    const signup=view==='signup',recovery=view==='reset'||view==='find',find=view==='find',verifyEmail=view==='verify-email';
    if(verifyEmail){
      if(!own?.enrolled){statusAt(status,'로그인한 뒤 다시 열어주세요.',true);return;}
      if(own.recoveryEmailVerified){statusAt(status,'복구 이메일 확인이 완료된 계정입니다.');get('account-done').hidden=false;verify.hidden=false;request.hidden=true;return;}
      if(!channels?.email){statusAt(status,'현재 이메일 인증을 사용할 수 없습니다. 문자로 계정을 찾을 수 있습니다.');return;}
      intro.textContent=own.email+' 주소로 받은 인증번호를 입력해주세요.';
    }
    if(recovery){
      get('account-recovery-nav').hidden=false;
      for(const [id,tab] of [['account-find-link','find'],['account-reset-link','reset']]){
        const link=get(id);link.href='/account/?'+new URLSearchParams({view:tab,next:home});
        if(tab===view)link.setAttribute('aria-current','page');
      }
    }
    verify.hidden=false;
    const askName=signup||find;
    get('account-name-row').hidden=!askName;request.elements.name.required=askName;request.elements.name.disabled=!askName;
    const askEmail=!find&&!verifyEmail;
    get('account-email-row').hidden=!askEmail;request.elements.email.required=askEmail;request.elements.email.disabled=!askEmail;
    for(const [row,field] of [['account-signup-password-row','signupPassword'],['account-signup-repeat-row','signupRepeat']]){
      get(row).hidden=!signup;request.elements[field].required=signup;request.elements[field].disabled=!signup;
    }
    for(const field of ['password','repeat']){
      const input=confirm.elements[field],ask=!find&&!verifyEmail;
      input.closest('.kcl-account-field').hidden=!ask;input.required=ask;input.disabled=!ask;
    }
    const hasSms=channels?.sms!==false,hasEmail=channels?.email===true;
    const choice=get('account-channels');
    choice.hidden=!recovery;
    if(recovery){
      choice.querySelector('[value=sms]').disabled=!hasSms;
      choice.querySelector('[value=email]').disabled=!hasEmail;
      if(!hasSms&&hasEmail)request.elements.channel.value='email';
    }
    const channel=()=>verifyEmail?'email':recovery?request.elements.channel.value:'sms';
    function syncChannel(){
      const mail=channel()==='email',askPhone=signup||find||(view==='reset'&&!mail);
      get('account-phone-row').hidden=!askPhone;request.elements.phone.required=askPhone;request.elements.phone.disabled=!askPhone;
      const button=get('account-request-button');
      button.textContent=signup?'가입 신청':mail?'인증 이메일 받기':'인증 문자 받기';
      button.disabled=recovery&&!hasSms&&!hasEmail;
      get('account-channel-note').textContent=!hasSms&&!hasEmail?'지금은 인증을 이용할 수 없습니다. 운영팀에 문의해주세요.':
        !hasEmail?'현재는 문자 인증을 이용할 수 있습니다.':mail?'로그인 후 확인한 등록 이메일로만 보냅니다.':'등록된 휴대폰으로 보냅니다.';
    }
    choice.onchange=syncChannel;syncChannel();
    let challenge='';
    get('account-confirm-button').textContent=mode[2];
    request.onsubmit=event=>{
      event.preventDefault();
      void busy(request,async()=>{
        if(signup){
          const password=request.elements.signupPassword.value;
          if(password!==request.elements.signupRepeat.value)throw new Error('비밀번호가 서로 다릅니다.');
          const result=await rpc('submitOperatorSignup',{name:request.elements.name.value,
            phone:KCLPhone.digits(request.elements.phone.value),email:request.elements.email.value,password});
          request.reset();request.hidden=true;statusAt(status,result.message);
          get('account-done').hidden=false;get('account-finish-link').focus();return;
        }
        const method=channel();
        const result=await rpc(view==='admin'?'requestOperatorAccountSms':'requestOperatorRecovery',{
          mode:view,channel:method,name:request.elements.name.value,email:request.elements.email.value,
          phone:request.elements.phone.disabled?'':KCLPhone.digits(request.elements.phone.value)
        },view==='admin'||verifyEmail?actor:null);
        challenge=result.challengeToken;
        confirm.querySelector('label[for="account-code"]').textContent=method==='email'?'이메일로 받은 번호 6자리':'문자로 받은 번호 6자리';
        request.hidden=true;confirm.hidden=false;confirm.reset();
        statusAt(status,result.message);confirm.elements.code.focus();
      },status);
    };
    confirm.onsubmit=event=>{
      event.preventDefault();
      void busy(confirm,async()=>{
        if(confirm.elements.password.value!==confirm.elements.repeat.value)throw new Error('새 비밀번호가 서로 다릅니다.');
        const result=await rpc(view==='admin'?'completeOperatorAccountSms':'completeOperatorRecovery',{
          mode:view,challengeToken:challenge,code:confirm.elements.code.value,password:confirm.elements.password.value
        },view==='admin'||verifyEmail?actor:null);
        confirm.reset();request.reset();confirm.hidden=true;challenge='';
        statusAt(status,result.message||'새 계정을 등록했습니다.');
        if(result.judgeToken){
          KCLAccount.saveActor(result);location.replace(view==='admin'?'/account/?view=manage':home);return;
        }
        if(find){
          get('account-found-email').textContent=result.email;
          get('account-found').hidden=false;
        }
        get('account-done').hidden=false;
        get('account-finish-link').focus();
      },status);
    };
    get('account-request-again').onclick=()=>{
      if(confirm.getAttribute('aria-busy')==='true')return;
      challenge='';confirm.reset();confirm.hidden=true;request.hidden=false;statusAt(status);
      (find?request.elements.name:verifyEmail?get('account-request-button'):request.elements.email).focus();
    };
  }
  async function managePage(){
    title.textContent='계정 관리';intro.textContent='가입을 승인하고 이메일 로그인 계정을 관리합니다.';
    if(!actor){statusAt(status,'운영센터에서 관리자로 로그인해주세요.',true);return;}
    const own=await rpc('getOwnOperatorAccount',actor);
    if(own.role!=='admin'){statusAt(status,'가입 승인과 계정 관리는 전체 관리자만 사용할 수 있습니다.',true);return;}
    statusAt(status);get('account-manage').hidden=false;
    get('account-current').textContent=own.name+' · '+(own.email||'이메일 아이디 미등록');
    get('account-enroll-link').hidden=own.enrolled||own.cutover;
    get('account-recovery-settings').hidden=!own.enrolled||own.recoveryEmailVerified;
    let state='pending',page=0,rows=[],serial=0,resetTarget=null,selected=new Map(),allSelected=false,selectingAll=false,approving=false;
    const list=get('account-list'),listStatus=get('account-list-status'),all=get('account-select-all'),approve=get('account-approve');
    const identity=get('account-identity-confirm'),reject=get('account-reject');
    const prev=get('account-prev'),next=get('account-next'),selection=get('account-selection');
    const selectionSummary=get('account-selection-summary');
    const dialog=get('account-reset-dialog'),resetForm=get('account-reset-form'),resetStatus=get('account-reset-status');
    function node(tag,textValue,className){
      const element=document.createElement(tag);
      if(textValue)element.textContent=textValue;
      if(className)element.className=className;
      return element;
    }
    function refreshSelection(){
      all.disabled=(!rows.length&&!selected.size)||approving;all.checked=allSelected||selectingAll;
      all.indeterminate=!all.checked&&selected.size>0;
      identity.disabled=approving||!selected.size||[...selected.values()].some(value=>!value);
      approve.disabled=identity.disabled||!identity.checked;
      reject.disabled=approving||!selected.size||allSelected;
      approve.textContent=selected.size?(allSelected?'전체 ':'선택 ')+selected.size+'건 승인':'선택 승인';
      selectionSummary.hidden=state!=='pending'||!selected.size;
      selectionSummary.textContent=selected.size?(allSelected?'전체 페이지에서 승인 가능한 신청 ':'선택한 신청 ')+selected.size+'건':'';
      list.querySelectorAll('[data-account-check]').forEach(box=>{
        box.checked=selected.has(box.value);box.disabled=approving;
      });
    }
    function editPassword(row){
      resetTarget=row.id;resetForm.reset();statusAt(resetStatus);
      get('account-reset-target').textContent=(row.name||'')+' · '+row.email;
      dialog.showModal();resetForm.elements.current.focus();
    }
    get('account-reset-close').onclick=()=>{if(resetForm.getAttribute('aria-busy')!=='true')dialog.close();};
    dialog.addEventListener('cancel',event=>{if(resetForm.getAttribute('aria-busy')==='true')event.preventDefault();});
    dialog.addEventListener('close',()=>{resetForm.reset();resetTarget=null;});
    resetForm.onsubmit=event=>{
      event.preventDefault();
      if(!resetTarget)return;
      void busy(resetForm,async()=>{
        const result=await rpc('resetOperatorAccountPassword',{accountId:resetTarget,currentPassword:resetForm.elements.current.value,newPassword:resetForm.elements.temp.value},actor);
        dialog.close();await loadList(result.message);
      },resetStatus);
    };
    function render(){
      selection.hidden=state!=='pending';
      const content=rows.map(row=>{
        const li=node('li','',''+(state==='pending'?'needs-approval':''));
        const box=node(state==='pending'?'label':'div','','row-copy');
        const contact=node('small','','account-row-contact');
        contact.append(node('span',row.email),node('span',KCLPhone.format(row.phone),'account-row-phone'));
        box.append(node('strong',row.name||'명단 연결 필요'),contact);
        if(state==='pending')box.append(node('small',row.canApprove?'명단 일치 · '+({member:'심사·운영',team:'팀장',admin:'관리자'}[row.kind]||'')+' · '+row.access:'이름·연락처·명단 또는 시스템 관리자 권한을 확인해주세요.'));
        else if(row.mustChange)box.append(node('small','다음 로그인에서 비밀번호 변경 필요'));
        if(state==='pending'){
          const check=node('input');check.type='checkbox';check.value=row.id;check.id='approve-'+row.id;
          check.dataset.accountCheck='1';box.htmlFor=check.id;
          check.onchange=()=>{if(check.checked)selected.set(row.id,row.canApprove);else selected.delete(row.id);allSelected=false;identity.checked=false;refreshSelection();};
          li.append(check,box);
        }else{
          li.append(box);
          if(row.canReset){
            const button=node('button','비밀번호 재설정','kcl-account-secondary');button.type='button';
            button.setAttribute('aria-label',(row.name||row.email)+' 비밀번호 재설정');button.onclick=()=>editPassword(row);li.append(button);
          }
        }
        return li;
      });
      list.replaceChildren(...(content.length?content:[node('li',state==='pending'?'승인 대기 중인 계정이 없습니다.':'등록된 계정이 없습니다.','empty')]));
      refreshSelection();
    }
    async function loadList(message,keepSelection=false){
      const generation=++serial;
      if(!keepSelection){selected.clear();allSelected=false;identity.checked=false;}
      rows=[];render();prev.disabled=next.disabled=true;statusAt(listStatus,'불러오는 중…');
      try{
        const result=await rpc('getOperatorAccountRequests',{state,page},actor);
        if(generation!==serial)return;
        rows=result.rows;render();prev.disabled=page===0;next.disabled=!result.hasNext;
        statusAt(listStatus,message||((page+1)+'페이지 · '+rows.length+'개'));
      }catch(error){if(generation===serial)statusAt(listStatus,error.message,true);}
    }
    document.querySelectorAll('[data-account-tab]').forEach(tab=>{
      tab.onclick=()=>{
        if(approving||tab.dataset.accountTab===state)return;
        state=tab.dataset.accountTab;page=0;
        document.querySelectorAll('[data-account-tab]').forEach(btn=>btn.setAttribute('aria-pressed',String(btn===tab)));
        void loadList();
      };
    });
    all.onchange=async()=>{
      if(!all.checked){selected.clear();allSelected=false;identity.checked=false;refreshSelection();return;}
      approving=true;selectingAll=true;identity.checked=false;refreshSelection();
      try{
        const result=await rpc('getOperatorAccountRequests',{state:'pending',all:true},actor);
        selected=new Map(result.rows.filter(row=>row.canApprove).map(row=>[row.id,true]));
        allSelected=selected.size>0;
        const excluded=result.rows.length-selected.size;
        statusAt(listStatus,allSelected?'명단과 일치하는 '+selected.size+'건을 선택했습니다.'+(excluded?' 확인이 필요한 '+excluded+'건은 제외했습니다.':''):'지금 승인 가능한 신청이 없습니다.');
      }catch(error){statusAt(listStatus,error.message,true);}
      finally{selectingAll=false;approving=false;refreshSelection();}
    };
    identity.onchange=refreshSelection;
    async function handleRequests(rejecting){
      if(rejecting?reject.disabled:approve.disabled)return;
      if(rejecting&&!window.confirm('선택한 가입 신청을 반려할까요? 승인된 계정과 대회 기록은 변경되지 않습니다.'))return;
      approving=true;const ids=[...selected.keys()],verifiedIdentity=identity.checked;
      const wasAll=allSelected;refreshSelection();statusAt(listStatus,rejecting?'반려 중…':'승인 중…');
      try{
        const result=await rpc(rejecting?'rejectOperatorAccountRequests':'approveOperatorAccountRequests',{ids,verifiedIdentity},actor);
        if(wasAll)page=0;
        else if(rows.length===ids.length&&page>0)page--;
        await loadList(result.message);
      }catch(error){statusAt(listStatus,error.message,true);}
      finally{approving=false;refreshSelection();}
    }
    approve.onclick=()=>handleRequests(false);
    reject.onclick=()=>handleRequests(true);
    prev.onclick=()=>{if(!approving&&page>0){page--;void loadList('',true);}};
    next.onclick=()=>{if(!approving){page++;void loadList('',true);}};
    await loadList();
  }
  (async()=>{
    if(view==='manage'){await managePage();return;}
    const [own,settings]=await Promise.all([
      (view==='admin'||view==='verify-email')&&actor?rpc('getOwnOperatorAccount',actor).catch(()=>null):null,
      ['find','reset','verify-email'].includes(view)?rpc('getOperatorAccountMode').catch(()=>null):null
    ]);
    verifyPage(own,settings?.recovery);
  })().catch(error=>statusAt(status,error.message,true));
})();
