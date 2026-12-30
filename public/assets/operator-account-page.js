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
      signup:['회원가입','심사·운영 계정은 관리자 승인 후 로그인할 수 있습니다. 선수는 가입 없이 홈에서 선수 디브리핑을 선택하세요.','가입 신청'],
      admin:['관리자 아이디 등록','현재 로그인한 관리자의 등록 휴대폰으로 본인을 확인합니다.','관리자 아이디 등록'],
      reset:['비밀번호 찾기','이메일 아이디와 등록된 휴대폰 번호를 입력한 뒤 문자로 인증합니다.','비밀번호 변경'],
      find:['아이디 찾기','이름과 등록된 휴대폰 번호를 입력한 뒤 문자로 인증합니다.','아이디 확인']
    };
    const mode=labels[view];
    if(!mode){statusAt(status,'요청하신 화면을 찾을 수 없습니다.',true);return;}
    title.textContent=mode[0];intro.textContent=mode[1];statusAt(status);
    if(view==='admin'&&(!own||own.role!=='admin'||own.enrolled||own.cutover)){
      statusAt(status,own?.enrolled?'이미 이메일 아이디가 등록되어 있습니다.':own?.cutover?'다른 사용자와 동일하게 회원가입 후 관리자 승인을 받아주세요.':'먼저 운영센터에서 관리자로 로그인해주세요.',true);return;
    }
    const request=get('account-request'),confirm=get('account-confirm'),verify=get('account-verify');
    const signup=view==='signup',recovery=view==='reset'||view==='find',find=view==='find';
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
    const askPhone=view!=='admin',askEmail=!find;
    get('account-phone-row').hidden=!askPhone;request.elements.phone.required=askPhone;request.elements.phone.disabled=!askPhone;
    get('account-email-row').hidden=!askEmail;request.elements.email.required=askEmail;request.elements.email.disabled=!askEmail;
    for(const [row,field] of [['account-signup-password-row','signupPassword'],['account-signup-repeat-row','signupRepeat']]){
      get(row).hidden=!signup;request.elements[field].required=signup;request.elements[field].disabled=!signup;
    }
    for(const field of ['password','repeat']){
      const input=confirm.elements[field],ask=!find;
      input.closest('.kcl-account-field').hidden=!ask;input.required=ask;input.disabled=!ask;
    }
    if(signup){
      if(!params.has('next'))get('account-back').href='/';
      get('account-signup-guide').hidden=false;
      get('account-request-button').textContent='가입 신청';
    }
    if(recovery&&channels?.sms===false){
      get('account-request-button').disabled=true;
      statusAt(status,'지금은 인증 문자를 보낼 수 없습니다. 운영팀에 문의해주세요.',true);
    }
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
        const result=await rpc(view==='admin'?'requestOperatorAccountSms':'requestOperatorRecovery',{
          mode:view,name:request.elements.name.value,email:request.elements.email.value,
          phone:request.elements.phone.disabled?'':KCLPhone.digits(request.elements.phone.value)
        },view==='admin'?actor:null);
        challenge=result.challengeToken;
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
        },view==='admin'?actor:null);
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
      (find?request.elements.name:request.elements.email).focus();
    };
  }
  async function managePage(){
    title.textContent='계정 관리';intro.textContent='가입을 승인하고 이메일 로그인 계정을 관리합니다.';
    if(!actor){statusAt(status,'운영센터에서 관리자로 로그인해주세요.',true);return;}
    const own=await rpc('getOwnOperatorAccount',actor);
    if(own.role!=='admin'){statusAt(status,'가입 승인과 계정 관리는 전체 관리자만 사용할 수 있습니다.',true);return;}
    statusAt(status);get('account-security-tabs').hidden=false;get('account-manage').hidden=false;
    get('account-current').textContent=own.name+' · '+(own.email||'이메일 아이디 미등록');
    get('account-enroll-link').hidden=own.enrolled||own.cutover;
    let state='pending',page=0,rows=[],serial=0,resetTarget=null,selected=new Map(),allSelected=false,selectingAll=false,approving=false;
    let assignmentOptions={competitions:[],roles:[]};
    const drafts=new Map();
    const list=get('account-list'),listStatus=get('account-list-status'),all=get('account-select-all'),approve=get('account-approve');
    const identity=get('account-identity-confirm'),reject=get('account-reject');
    const prev=get('account-prev'),next=get('account-next'),selection=get('account-selection');
    const selectionSummary=get('account-selection-summary'),removeBlocked=get('account-remove-blocked'),recheck=get('account-recheck');
    const dialog=get('account-reset-dialog'),resetForm=get('account-reset-form'),resetStatus=get('account-reset-status');
    function node(tag,textValue,className){
      const element=document.createElement(tag);
      if(textValue)element.textContent=textValue;
      if(className)element.className=className;
      return element;
    }
    function eligible(row){const grant=drafts.get(row.id);return row.canApprove||!!(row.canAssign&&grant?.competition&&grant.role);}
    function refreshSelection(){
      const blocked=[...selected.values()].filter(value=>!value).length;
      all.disabled=(!rows.length&&!selected.size)||approving;all.checked=allSelected||selectingAll;
      all.indeterminate=!all.checked&&selected.size>0;
      identity.disabled=approving||!selected.size||blocked>0;
      approve.disabled=identity.disabled||!identity.checked;
      reject.disabled=approving||!selected.size||allSelected;
      approve.textContent=selected.size?(allSelected?'전체 ':'선택 ')+selected.size+'건 승인':'선택 승인';
      removeBlocked.hidden=!blocked;removeBlocked.disabled=approving;recheck.disabled=approving;
      selectionSummary.hidden=state!=='pending'||(!rows.length&&!selected.size);
      const steps=!selected.size?(rows.some(eligible)?'승인할 신청을 선택해주세요.':rows.some(row=>row.canAssign)?'신청의 담당 대회와 역할을 선택해주세요.':'신청별 승인 불가 사유를 확인해주세요.'):
        blocked?blocked+'건의 대회·역할 또는 승인 불가 사유를 확인해주세요.':identity.checked?'승인할 준비가 됐습니다.':'아래에서 신청자 본인과 부여할 권한을 확인해주세요.';
      selectionSummary.textContent=(selected.size?(allSelected?'승인 가능한 신청 ':'선택한 신청 ')+selected.size+'건 · ':'')+steps;
      list.querySelectorAll('[data-account-check]').forEach(box=>{
        box.checked=selected.has(box.value);box.disabled=approving;
      });
      list.querySelectorAll('.account-grant select').forEach(control=>{control.disabled=approving;});
    }
    function changeLogin(row,remove){
      const modal=get('login-change'),form=get('login-change-form'),fields=get('login-fields'),notice=get('login-change-status');
      const original={state,accountId:row.id,updatedAt:row.updatedAt};
      form.reset();statusAt(notice);
      fields.hidden=fields.disabled=remove;
      get('login-change-title').textContent=remove?'로그인 계정 삭제':'계정 정보 수정';
      get('login-change-info').textContent=row.name+' · '+row.email+' — '+(remove?
        '로그인 계정만 삭제합니다. 명단·배정·평가 기록은 남습니다. 다시 이용하려면 가입과 승인이 필요합니다.':
        state==='active'?'연결된 대회 명단의 이름·연락처도 변경되며 이전 로그인은 만료됩니다.':'수정 후 신청자와 권한을 다시 확인해 승인해주세요.');
      get('login-change-save').textContent=remove?'계정 삭제':'변경 저장';
      form.elements.person.value=row.name;form.elements.email.value=row.email;form.elements.mobile.value=row.phone;
      modal.oncancel=ev=>{if(form.getAttribute('aria-busy')==='true')ev.preventDefault();};
      modal.onclose=()=>{form.reset();form.onsubmit=null;};
      get('login-change-close').onclick=()=>{if(form.getAttribute('aria-busy')!=='true')modal.close();};
      form.onsubmit=ev=>{
        ev.preventDefault();
        if(remove&&!confirm(row.name+' · '+row.email+' 계정을 삭제할까요?'))return;
        void busy(form,async()=>{
          const result=await rpc(remove?'deleteOperatorLogin':'editOperatorLogin',{...original,currentPassword:form.elements.current.value,
            ...(!remove?{name:form.elements.person.value,email:form.elements.email.value,phone:form.elements.mobile.value}:{})},actor);
          modal.close();await loadList(result.message);
        },notice);
      };
      modal.showModal();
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
    function grantFields(row){
      const group=node('div','','account-grant');
      const draft=drafts.get(row.id)||{competition:'',role:''};
      const catalog=window.KCLCompetitions;
      const competitions=assignmentOptions.competitions.filter(code=>!catalog||catalog.isReady({code})).map(code=>({value:code,label:catalog?.get(code)?.label?code+' · '+catalog.get(code).label:code}));
      for(const [key,label,choices] of [['competition','담당 대회',competitions],['role','역할',assignmentOptions.roles]]){
        const field=node('label'),caption=node('span',label),control=node('select');
        caption.id='grant-'+key+'-'+row.id;
        control.setAttribute('aria-labelledby',caption.id);
        control.append(new Option('선택해주세요',''),...choices.map(item=>new Option(item.label,item.value)));
        control.value=draft[key];
        control.onchange=()=>{
          draft[key]=control.value;drafts.set(row.id,draft);
          if(selected.has(row.id)){
            selected.set(row.id,eligible(row));
            if(!eligible(row))allSelected=false;
          }
          identity.checked=false;refreshSelection();
        };
        field.append(caption,control);group.append(field);
      }
      return group;
    }
    function render(){
      selection.hidden=state!=='pending';
      const content=rows.map(row=>{
        const li=node('li','',''+(state==='pending'?'needs-approval':''));
        const box=node(state==='pending'?'label':'div','','row-copy');
        const contact=node('small','','account-row-contact');
        contact.append(node('span',row.email),node('span',KCLPhone.format(row.phone),'account-row-phone'));
        box.append(node('strong',row.name||'명단 연결 필요'),contact);
        if(state==='pending')box.append(node('small',row.canApprove?'명단 일치 · '+({member:'심사·운영',team:'팀장',admin:'관리자'}[row.kind]||'')+' · '+row.access:row.approvalMessage||'이름·연락처와 등록 권한을 확인해주세요.'));
        else if(row.mustChange)box.append(node('small','다음 로그인에서 비밀번호 변경 필요'));
        if(state==='pending'){
          const check=node('input');check.type='checkbox';check.value=row.id;check.id='approve-'+row.id;
          check.dataset.accountCheck='1';box.htmlFor=check.id;
          check.onchange=()=>{if(check.checked)selected.set(row.id,eligible(row));else selected.delete(row.id);allSelected=false;identity.checked=false;refreshSelection();};
          li.append(check,box);
          if(row.canAssign)li.append(grantFields(row));
        }else{
          li.append(box);
          if(row.canReset){
            const button=node('button','비밀번호 재설정','kcl-account-secondary');button.type='button';
            button.setAttribute('aria-label',(row.name||row.email)+' 비밀번호 재설정');button.onclick=()=>editPassword(row);li.append(button);
          }
        }
        if(row.editable){
          const group=node('div','','kcl-account-actions');group.style.gridColumn='1 / -1';
          for(const text of ['수정','삭제']){
            const b=node('button',text,'kcl-account-secondary');
            b.type='button';b.setAttribute('aria-label',(row.name||row.email)+' 계정 '+text);
            b.onclick=()=>changeLogin(row,text==='삭제');group.append(b);
          }
          li.append(group);
        }
        return li;
      });
      list.replaceChildren(...(content.length?content:[node('li',state==='pending'?'승인 대기 중인 계정이 없습니다.':'등록된 계정이 없습니다.','empty')]));
      refreshSelection();
    }
    async function loadList(message,keepSelection=false){
      const generation=++serial;
      if(!keepSelection){selected.clear();drafts.clear();allSelected=false;identity.checked=false;}
      rows=[];render();prev.disabled=next.disabled=true;statusAt(listStatus,'불러오는 중…');
      try{
        const result=await rpc('getOperatorAccountRequests',{state,page},actor);
        if(generation!==serial)return;
        rows=result.rows;assignmentOptions=result.assignmentOptions||assignmentOptions;
        for(const row of rows){if(!row.canAssign)drafts.delete(row.id);if(selected.has(row.id))selected.set(row.id,eligible(row));}
        render();prev.disabled=page===0;next.disabled=!result.hasNext;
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
        for(const row of result.rows)if(!row.canAssign)drafts.delete(row.id);
        selected=new Map(result.rows.filter(eligible).map(row=>[row.id,true]));
        allSelected=selected.size>0;
        const excluded=result.rows.length-selected.size;
        statusAt(listStatus,allSelected?'승인 가능한 '+selected.size+'건을 선택했습니다.'+(excluded?' 확인이 필요한 '+excluded+'건은 제외했습니다.':''):'담당 대회와 역할을 지정한 뒤 다시 선택해주세요.');
      }catch(error){statusAt(listStatus,error.message,true);}
      finally{selectingAll=false;approving=false;refreshSelection();}
    };
    identity.onchange=refreshSelection;
    removeBlocked.onclick=()=>{
      for(const [id,eligible] of selected)if(!eligible)selected.delete(id);
      identity.checked=false;refreshSelection();
    };
    recheck.onclick=()=>{if(!approving)void loadList('신청 목록을 새로 불러왔습니다.');};
    async function handleRequests(rejecting){
      if(rejecting?reject.disabled:approve.disabled)return;
      if(rejecting&&!window.confirm('선택한 가입 신청을 반려할까요? 승인된 계정과 대회 기록은 변경되지 않습니다.'))return;
      approving=true;const ids=[...selected.keys()],verifiedIdentity=identity.checked;
      const wasAll=allSelected;refreshSelection();statusAt(listStatus,rejecting?'반려 중…':'승인 중…');
      try{
        const assignments=ids.filter(id=>drafts.get(id)?.competition&&drafts.get(id)?.role).map(id=>({id,...drafts.get(id)}));
        const result=await rpc(rejecting?'rejectOperatorAccountRequests':'approveOperatorAccountRequests',{ids,verifiedIdentity,...(!rejecting&&assignments.length?{assignments}:{})},actor);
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
      view==='admin'&&actor?rpc('getOwnOperatorAccount',actor).catch(()=>null):null,
      ['find','reset'].includes(view)?rpc('getOperatorAccountMode').catch(()=>null):null
    ]);
    verifyPage(own,settings?.recovery);
  })().catch(error=>statusAt(status,error.message,true));
})();
