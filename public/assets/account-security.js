(function(){
  'use strict';
  if(window.KCLAccount)return;
  var pendingLogin=false;
  if(!document.querySelector('link[href^="/assets/account-security.css"]')){var css=document.createElement('link');css.rel='stylesheet';css.href='/assets/account-security.css?v=318';css.dataset.kclMfaStyle='1';document.head.appendChild(css);}
  function rpc(action,args){return new Promise(function(resolve,reject){google.script.run.withSuccessHandler(resolve).withFailureHandler(reject)[action].apply(null,args||[]);});}
  function requireSuccess(result){if(!result||!result.success)throw new Error(result&&result.message||'요청을 완료하지 못했습니다.');return result;}
  function savedActor(){try{var admin=JSON.parse(localStorage.getItem('kclAdminActor')||'null'),session=JSON.parse(localStorage.getItem('kclAssessmentSession')||'null');return session&&session.judgeToken?session:admin&&admin.judgeToken?admin:null;}catch{return null;}}
  function saveActor(actor){if(!actor||!actor.judgeToken)return;try{localStorage.setItem('kclAssessmentSession',JSON.stringify({judgeToken:actor.judgeToken}));var roles=String(actor.accountType||actor.type||'')+' '+String(actor.role||'');if(/ADMIN|TEAMLEAD|관리자|팀장/i.test(roles))localStorage.setItem('kclAdminActor',JSON.stringify(actor));else localStorage.removeItem('kclAdminActor');}catch{}}
  function dialog(title){var element=document.createElement('dialog');element.className='kcl-mfa-dialog';element.setAttribute('aria-label',title);var heading=document.createElement('h2');heading.textContent=title;element.appendChild(heading);document.body.appendChild(element);return element;}
  function text(parent,content,className){var node=document.createElement('p');node.textContent=content;if(className)node.className=className;parent.appendChild(node);return node;}
  function completeLogin(result){
    if(!result?.mfaRequired)return Promise.resolve(result).then(requireSuccess);
    if(pendingLogin)return Promise.reject(new Error('2단계 인증이 이미 진행 중입니다.'));
    pendingLogin=true;
    return new Promise(function(resolve,reject){
      var prior=document.activeElement,modal=dialog('2단계 인증'),busy=false,ended=false;
      text(modal,result.mfaMethod==='sms'?(result.smsUnavailable?result.message:result.maskedPhone+' 번호로 문자를 보냈습니다. 받은 6자리 번호를 입력해주세요.'):'기존 인증 앱의 6자리 번호 또는 복구 코드를 입력해주세요.');
      var form=document.createElement('form');modal.appendChild(form);
      form.innerHTML='<label for="kcl-mfa-code">인증번호</label><input id="kcl-mfa-code" name="code" autocomplete="one-time-code" inputmode="numeric" maxlength="40" required><label class="kcl-mfa-check"><input type="checkbox" name="recovery">일회용 복구 코드 사용</label><p class="kcl-mfa-error" role="alert"></p><div class="kcl-mfa-actions"><button type="submit">로그인 완료</button><button type="button" data-cancel>취소</button></div>';
      var field=form.elements.code,recovery=form.elements.recovery,error=form.querySelector('[role=alert]'),submit=form.querySelector('[type=submit]'),cancel=form.querySelector('[data-cancel]');
      var timer=setTimeout(function(){if(!busy)finish(null,new Error('인증 요청이 만료되었습니다. 처음부터 다시 로그인해주세요.'));},300000);
      function finish(actor,failure){if(ended)return;ended=true;pendingLogin=false;clearTimeout(timer);field.value='';modal.close();modal.remove();if(prior&&prior.isConnected)prior.focus();failure?reject(failure):resolve(actor);}
      recovery.onchange=function(){field.value='';field.inputMode=recovery.checked?'text':'numeric';form.querySelector('label[for=kcl-mfa-code]').textContent=recovery.checked?'복구 코드':'인증번호';field.focus();};
      if(result.mfaMethod==='sms'&&!result.phoneChanged){var resend=document.createElement('button');resend.type='button';resend.textContent='인증 문자 다시 받기';form.appendChild(resend);resend.onclick=async function(){resend.disabled=true;try{var reply=requireSuccess(await rpc('resendMfaLoginSms',[{challengeToken:result.challengeToken}]));error.textContent=reply.message;field.value='';}catch(e){error.textContent=e.message;}finally{resend.disabled=false;}};}
      cancel.onclick=function(){if(!busy)finish(null,new Error('2단계 인증을 취소했습니다.'));};
      modal.addEventListener('cancel',function(event){event.preventDefault();if(!busy)finish(null,new Error('2단계 인증을 취소했습니다.'));});
      form.onsubmit=async function(event){event.preventDefault();if(busy)return;error.textContent='';busy=true;submit.disabled=cancel.disabled=true;submit.textContent='확인 중…';try{var response=requireSuccess(await rpc('verifyMfaLogin',[{challengeToken:result.challengeToken,code:field.value.trim(),useRecovery:recovery.checked}]));finish(response);}catch(e){error.textContent=e.message||'인증 정보를 확인해주세요.';field.focus();}finally{busy=false;submit.disabled=cancel.disabled=false;submit.textContent='로그인 완료';}};
      modal.showModal();field.focus();
    });
  }
  function showRecoveryCodes(codes){
    return new Promise(function(resolve){
      var modal=dialog('복구 코드 8개를 보관해주세요');
      text(modal,'휴대폰을 잃어버렸을 때 쓰는 일회용 코드입니다. 다시 표시되지 않으니 지금 복사하거나 파일로 보관해주세요.');
      var list=document.createElement('div');list.className='kcl-mfa-codes';codes.forEach(function(value){var node=document.createElement('code');node.textContent=value;list.appendChild(node);});modal.appendChild(list);
      var controls=document.createElement('div');controls.className='kcl-mfa-actions';controls.innerHTML='<button type="button" data-copy>복사</button><button type="button" data-download>파일로 저장</button><button type="button" data-done>보관했어요 · 완료</button>';modal.appendChild(controls);
      var error=text(modal,'','kcl-mfa-error'),done=controls.querySelector('[data-done]');
      controls.querySelector('[data-copy]').onclick=async function(){try{await navigator.clipboard.writeText('KCL 일회용 복구 코드\n'+codes.join('\n'));error.textContent='복사했습니다. 안전한 곳에 저장해주세요.';}catch{error.textContent='복사하지 못했습니다. 각 코드를 직접 선택해 보관해주세요.';}};
      controls.querySelector('[data-download]').onclick=function(){var url=URL.createObjectURL(new Blob(['KCL 일회용 복구 코드\n\n'+codes.join('\n')+'\n\n각 코드는 한 번만 사용할 수 있습니다. 승인된 안전한 저장소에 보관해주세요.'],{type:'text/plain;charset=utf-8'})),anchor=document.createElement('a');anchor.href=url;anchor.download='KCL_일회용_복구코드.txt';document.body.appendChild(anchor);anchor.click();anchor.remove();setTimeout(function(){URL.revokeObjectURL(url);},60000);};
      modal.addEventListener('cancel',function(event){event.preventDefault();error.textContent='복구 코드를 보관한 뒤 “보관했어요 · 완료”를 눌러주세요.';});
      done.onclick=function(){list.replaceChildren();codes=[];modal.close();modal.remove();resolve();};modal.showModal();
    });
  }
  async function mountPage(){
    if(!document.getElementById('account-security-page'))return;
    var actor=savedActor(),status=null,pending=null,managementToken='';
    var notice=document.getElementById('security-notice'),begin=document.getElementById('mfa-enroll-form'),confirm=document.getElementById('mfa-confirm-form'),manage=document.getElementById('mfa-manage-form');
    function message(value,error){notice.textContent=value;notice.classList.toggle('error',!!error);}
    function credentials(form){return {password:form.elements.password?.value||'',secretCode:form.elements.secretCode?.value||'',securityCode:form.elements.securityCode?.value||''};}
    function credentialFields(){
      document.querySelectorAll('[data-admin-credential]').forEach(function(node){node.hidden=!status.isAdmin;node.querySelectorAll('input').forEach(function(input){input.disabled=!status.isAdmin;});});
      document.querySelectorAll('[data-judge-credential]').forEach(function(node){node.hidden=status.isAdmin;node.querySelector('input').disabled=status.isAdmin;});
    }
    async function refresh(){
      status=requireSuccess(await rpc('getAccountSecurityStatus',[actor]));actor=status.actor;saveActor(actor);
      if(status.isAdmin!==true){document.getElementById('security-audit').hidden=true;document.getElementById('mfa-settings').hidden=true;throw Error('보안 센터는 전체관리자 전용입니다.');}
      document.getElementById('security-profile').textContent='전체관리자 · '+actor.name;
      document.getElementById('mfa-settings').hidden=!status.enabled&&!status.enrollmentOpen;
      document.getElementById('mfa-state').textContent=status.enabled?(status.method==='sms'?'문자 인증 사용 중 · '+status.maskedPhone:'기존 인증 앱 사용 중'):'미등록 · 기존 로그인 유지';
      document.getElementById('mfa-phone').textContent=status.maskedPhone;
      document.getElementById('mfa-key-warning').hidden=!status.enrollmentOpen||status.smsReady||status.enabled;
      begin.hidden=!status.enrollmentOpen||status.enabled||!status.smsReady;confirm.hidden=true;pending=null;
      manage.hidden=!status.enabled;document.getElementById('mfa-manage-details').hidden=!status.enabled;
      document.getElementById('mfa-enroll-credentials').hidden=!status.reauthenticationRequired;
      document.getElementById('mfa-management-sms').hidden=status.method!=='sms';
      credentialFields();document.getElementById('security-audit').hidden=!status.isAdmin;
      if(status.isAdmin&&window.KCLSecurityAudit)await window.KCLSecurityAudit.load(actor,rpc,message);
    }
    if(!actor){
      message('운영센터에서 전체관리자 계정으로 로그인해 주세요.',true);
      var token=new URLSearchParams(location.search).get('incident');
      if(/^[a-f0-9]{32}$/.test(token||'')){
        var link=document.createElement('a');link.href='/admin/?securityIncident='+token;link.textContent='로그인하고 알림 열기';notice.append(' ',link);
      }
      return;
    }
    try{
      await refresh();
      if(!status.isAdmin)message(status.enabled||status.enrollmentOpen?'본인 계정의 인증 설정만 확인할 수 있습니다.':'보안 기록은 총관리자만 확인할 수 있습니다.',!status.enabled&&!status.enrollmentOpen);
    }catch(e){message(e.message,true);return;}
    begin.onsubmit=async function(event){
      event.preventDefault();var button=begin.querySelector('button');button.disabled=true;
      try{
        var input=credentials(begin);input.useRecentLogin=!status.reauthenticationRequired;
        var result=await rpc('beginSmsMfaEnrollment',[input,actor]);
        if(result?.code==='MFA_REAUTH_REQUIRED'){status.reauthenticationRequired=true;document.getElementById('mfa-enroll-credentials').hidden=false;message(result.message,true);return;}
        pending=requireSuccess(result);begin.reset();begin.hidden=true;confirm.hidden=false;confirm.elements.code.focus();
        message(result.maskedPhone+' 번호로 인증 문자를 보냈습니다. 5분 이내에 입력해주세요.');
      }catch(e){message(e.message,true);}finally{button.disabled=false;}
    };
    confirm.onsubmit=async function(event){
      event.preventDefault();if(!pending)return;
      var button=confirm.querySelector('[type=submit]'),cancel=document.getElementById('mfa-enrollment-cancel');if(button.disabled)return;button.disabled=cancel.disabled=true;
      try{
        var result=requireSuccess(await rpc('completeSmsMfaEnrollment',[{challengeToken:pending.challengeToken,code:confirm.elements.code.value},actor]));
        actor=result.actor;saveActor(actor);pending=null;confirm.reset();confirm.hidden=true;
        await showRecoveryCodes(result.recoveryCodes);await refresh();message('문자 2단계 인증을 설정했습니다. 다음 로그인부터 등록된 휴대폰으로 받은 번호를 입력해주세요.');
      }catch(e){message(e.message,true);}finally{button.disabled=cancel.disabled=false;}
    };
    document.getElementById('mfa-enrollment-cancel').onclick=async function(){
      if(confirm.querySelector('[type=submit]').disabled)return;var current=pending;pending=null;confirm.reset();confirm.hidden=true;begin.hidden=false;
      try{if(current)requireSuccess(await rpc('cancelMfaEnrollment',[{challengeToken:current.challengeToken},actor]));message('설정을 취소했습니다. 기존 로그인은 그대로입니다.');}catch{message('확인 창을 닫았습니다. 미완료 요청은 5분 후 만료됩니다.');}
    };
    document.getElementById('mfa-management-sms').onclick=async function(){
      var button=this;button.disabled=true;
      try{var result=requireSuccess(await rpc('requestMfaManagementSms',[actor]));managementToken=result.challengeToken;manage.elements.code.focus();message(result.message);}catch(e){message(e.message,true);}finally{button.disabled=false;}
    };
    manage.onsubmit=async function(event){
      event.preventDefault();var disable=event.submitter?.value==='disable';
      if(disable&&!window.confirm('2단계 인증을 해제할까요? 해당 계정의 이전 세션은 만료됩니다.'))return;
      var buttons=manage.querySelectorAll('button');buttons.forEach(function(button){button.disabled=true;});
      try{
        var input=Object.assign(credentials(manage),{code:manage.elements.code.value,useRecovery:manage.elements.useRecovery.checked,smsChallengeToken:managementToken});
        var result=requireSuccess(await rpc(disable?'disableAccountMfa':'changeMfaRecoveryCodes',[input,actor]));
        actor=result.actor;saveActor(actor);managementToken='';manage.reset();if(result.recoveryCodes)await showRecoveryCodes(result.recoveryCodes);await refresh();message(result.message);
      }catch(e){message(e.message,true);}finally{buttons.forEach(function(button){button.disabled=false;});}
    };
  }
  window.KCLAccount={rpc:rpc,completeLogin:completeLogin,savedActor:savedActor,saveActor:saveActor,showRecoveryCodes:showRecoveryCodes};
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mountPage);else mountPage();
})();
