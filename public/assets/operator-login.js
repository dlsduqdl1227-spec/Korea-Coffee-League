(function(){
 'use strict';
 const pathFor=(view,next)=>'/account/?'+new URLSearchParams({view,next:next||location.pathname+location.search});
 let modePromise;
 function mode(){
   if(!modePromise)modePromise=KCLAccount.rpc('getOperatorAccountMode',[]).catch(()=>null);
   return modePromise;
 }
 function field(form,label,opts){
   const row=document.createElement('div');row.className='kcl-login-field';
   const input=document.createElement('input');Object.assign(input,opts);
   const title=document.createElement('label');title.htmlFor=input.id;title.textContent=label;
   row.append(title,input);form.append(row);return {row,input,title};
 }
 async function mount(legacy,options){
   if(!legacy)return;
   const settings=mode();
   legacy.hidden=true;
   const scope=options.scope,team=!!options.team,next=location.pathname+location.search;
   const mountPoint=document.createElement('div');mountPoint.className='kcl-credential-entry';
   const form=document.createElement('form');form.setAttribute('aria-label','이메일 로그인');
   const email=field(form,'이메일 아이디',{id:'kcl-login-email',name:'username',type:'email',autocomplete:'username',required:true,maxLength:254});
   const password=field(form,'비밀번호',{id:'kcl-login-password',name:'password',type:'password',autocomplete:'current-password',required:true,maxLength:128});
   const nextPassword=field(form,'새 비밀번호 (8~128자)',{id:'kcl-login-new-password',name:'newPassword',type:'password',autocomplete:'new-password',minLength:8,maxLength:128,disabled:true});
   nextPassword.row.hidden=true;
   const submit=document.createElement('button');submit.type='submit';submit.textContent='로그인';form.append(submit);
   const message=document.createElement('p');message.setAttribute('role','status');message.className='kcl-account-status';
   const links=document.createElement('nav');links.setAttribute('aria-label','계정 도움말');links.className='kcl-credential-links';
   function link(text,view){
     const a=document.createElement('a');a.textContent=text;a.href=pathFor(view,next);links.append(a);
   }
   link('회원가입','signup');
   link('아이디 찾기','find');
   link('비밀번호 찾기','reset');
   mountPoint.append(form,message,links);
   legacy.before(mountPoint);
   if(options.hint)options.hint.textContent=scope==='admin'?'관리자 전용':team?'담당 대회 팀장·시스템관리자':'심사위원·팀장·시스템관리자';
   form.onsubmit=async event=>{
     event.preventDefault();
     if(submit.disabled)return;
     const changing=!nextPassword.input.disabled;
     const idle=changing?'비밀번호 변경 후 로그인':'로그인';
     submit.disabled=true;submit.textContent='확인 중…';message.textContent='';message.dataset.error='false';
     try{
       const result=await KCLAccount.rpc(changing?'changeOperatorAccountPassword':'loginOperatorAccount',[
         {scope,email:email.input.value,password:password.input.value,newPassword:nextPassword.input.value}
       ]);
       if(result.changeRequired){
         nextPassword.row.hidden=false;nextPassword.input.disabled=false;nextPassword.input.required=true;
         password.title.textContent='임시 비밀번호';email.input.readOnly=true;
         nextPassword.input.focus();message.textContent=result.message;submit.textContent='비밀번호 변경 후 로그인';return;
       }
       if(!result.success)throw new Error(result.message||'로그인 정보를 확인할 수 없습니다.');
       form.reset();nextPassword.row.hidden=true;nextPassword.input.disabled=true;email.input.readOnly=false;
       password.title.textContent='비밀번호';
       await options.onLogin(result);
     }catch(error){
       message.textContent=error.message||'연결 상태를 확인한 뒤 다시 시도해주세요.';message.dataset.error='true';
     }finally{
       submit.disabled=false;submit.textContent=nextPassword.input.disabled?'로그인':idle==='로그인'?'비밀번호 변경 후 로그인':idle;
     }
   };
   const policy=await settings;
   if(policy?.credentialLogin&&policy.cutover===false&&legacy.isConnected){
     // Keep a way to initialize the very first administrator in a new installation.
     const details=document.createElement('details'),summary=document.createElement('summary');
     details.className='kcl-legacy-login';summary.textContent='초기 설정용 로그인';details.append(summary);
     legacy.before(details);details.append(legacy);legacy.hidden=false;
   }
 }
 window.KCLOperatorLogin={mount,mode,pathFor};
})();
