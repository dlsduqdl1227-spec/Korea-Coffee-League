(function(){
  'use strict';
  if(window.parent===window||window.origin!=='null'||new URLSearchParams(location.search).get('judgeViewPreview')!=='1')return;
  const policy=document.createElement('meta');
  policy.httpEquiv='Content-Security-Policy';policy.content="connect-src 'none'; form-action 'none'";
  document.head.appendChild(policy);
  const menus={
    KBC:{view:'evalKbc',rounds:['예선','본선','결선'],roles:['sensory','technical','head']},
    MOB:{view:'evalMob',rounds:['예선','결선'],roles:['sensory','technical','sensory-head','technical-head']},
    KCR:{view:'evalCupping',rounds:['예선','결선'],roles:['sensory','head']},
    IKRC:{view:'evalIkrc',rounds:['예선','결선'],roles:['sensory','head']},
    KCAC:{view:'evalKcac',rounds:['예선','결선'],roles:['head','pattern','sensory']},
    MOC:{view:'evalMoc',rounds:['예선','본선','결선'],roles:['staff']},
    KTCC:{view:'evalKtcc',rounds:['예선','결선'],roles:['staff']}
  };
  const titles={sensory:'센서리 심사위원',technical:'테크니컬 심사위원',head:'헤드 심사위원',
    'sensory-head':'센서리 헤드 심사위원','technical-head':'테크니컬 헤드 심사위원',
    pattern:'패턴디자인 헤드 심사위원','sensory-regular':'일반우유 센서리 헤드','sensory-oat':'오트 센서리 헤드',staff:'운영진'};
  function start(selection){
    const {code,round,role}=selection,menu=Object.hasOwn(menus,code)?menus[code]:null;
    if(!menu||!menu.rounds.includes(round)||!menu.roles.includes(role))return;
    if(code==='KCAC'&&role!=='head'&&role!==(round==='예선'?'pattern':'sensory'))return;
    const form=document.getElementById(menu.view);
    const label=titles[role],head=label.includes('헤드');
    // This actor is entirely synthetic: no admin token or participant record
    // enters the opaque iframe. The CSP also forbids all network writes.
    window._judge={name:'샘플 심사위원',type:role==='staff'?'STAFF':head?'HEAD':'JUDGE',role:label,
      access:code,roleMap:{[code]:label},accountTypeMap:{[code]:head?'HEAD':'JUDGE'}};
    window._selComp={code,name:KCLCompetitions.get(code).name,currentRound:round,isActive:true,optionSettings:{kbcMainDay:'1'}};
    window._configs=[window._selComp];
    const blind=['KCR','IKRC'].includes(code)||(code==='KCAC'&&round==='예선');
    const participant={number:'1',roundCupNo:'1',rowIndex:'preview-1',name:blind?'':'샘플 참가자',identityHidden:blind,operatingDay:'1'};
    window._participantAssignments={[code]:{loading:false,loaded:true,list:[participant],policy:{identityHidden:blind}}};
    window.refreshParticipantAssignmentsForActiveComp_=requested=>{
      if(requested&&requested!==code)return;
      for(const control of participantControlsForCode_(code))renderParticipantControl_(code,control);
    };
    document.body.classList.add('judge-role-preview-frame');
    const notice=document.createElement('p');
    notice.className='judge-role-preview-notice';notice.textContent=label+' · 미리보기 · 저장 안 됨';
    form.prepend(notice);form.dataset.previewOnly='true';
    const station={id:'preview',label:'샘플 스테이션',start:1,end:3};
    switch(code){
      case 'KBC':startKbc();break;
      case 'MOB':
        setEvaluationPurpose_(head?'calibration':'competition',head?'all':'');
        startMob();break;
      case 'KCR':initCuppingEval([1,2,3],round+' 평가','Blending',round==='결선',false,station);break;
      case 'IKRC':window._ikrcPreviewOnly=true;initIkrcSamples(['A-1','A-2','A-3'],station);break;
      case 'KCAC': KCLArt.preview(round,role);break;
      case 'MOC':initMocTargets([1,2]);break;
      case 'KTCC':initKtccTargets([{num:1,teamName:'샘플 팀'}]);break;
    }
  }
  function listen(){
    document.querySelector('#pLogin')?.classList.remove('active');
    window.addEventListener('message',function receive(event){
      if(event.source!==window.parent||event.origin!==location.origin||event.data?.type!=='kcl:judge-view-preview')return;
      window.removeEventListener('message',receive);
      start(event.data.selection||{});
    });
  }
  window.KCLRolePreviewFrame=Object.freeze({active:true,listen});
})();
