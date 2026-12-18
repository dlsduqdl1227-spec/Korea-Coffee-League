(function(){
  'use strict';
  const by=id=>document.getElementById(id),panel=by('admin-site-appearance');
  if(!panel||!window.KCLCompetitions)return;
  const ops=by('admin-overview-competition'),scope=by('site-copy-target');
  for(const competition of KCLCompetitions.all.filter(KCLCompetitions.isListed)){
    const label=competition.code+' · '+competition.label+(competition.preparing?' · 준비 중':'');
    ops.add(new Option(competition.label,competition.code));
    if(KCLCompetitions.isReady(competition))scope.add(new Option(label,competition.code));
  }
  const setCompetition=KCLAdminFlow.mount(document.querySelector('#adminMain .kcl-admin-cards'),'overview');
  const picker=document.querySelector('.desk-switch'),status=by('desk-status');
  const choices=KCLCompetitions.all.filter(KCLCompetitions.isListed);
  const configs=new Map();
  function drawPicker(){
    KCLAdminFlow.renderPicker(picker,choices,ops.value,code=>{
      if(ops.value===code)return;
      ops.value=code;ops.dispatchEvent(new Event('change',{bubbles:true}));
    });
    for(const button of picker.querySelectorAll('button:not(:has(img))')){
      const img=new Image(34,34);img.alt='';img.src='/assets/logos/'+KCLCompetitions.get(button.dataset.kclCode).logo;
      button.prepend(img);
    }
    by('desk-name').textContent=KCLCompetitions.get(ops.value)?.label||'';
    const config=configs.get(ops.value);
    status.textContent=config?config.currentRound+(config.isActive?' 평가 중':' 평가 닫힘')+' · 디브리핑 '+(config.debriefing?'공개':'비공개'):'';
  }
  const requested=KCLCompetitions.get(new URLSearchParams(location.search).get('competition'));
  if(requested&&KCLCompetitions.isListed(requested))ops.value=requested.code;
  function updateDestinations(){
    drawPicker();
    const code=ops.value,competition=KCLCompetitions.get(code);
    const notice=by('admin-competition-preparing');
    const ready=!!competition&&KCLCompetitions.isReady(competition);
    notice.hidden=ready;
    if(!ready&&competition){
      notice.querySelector('img').src='/assets/logos/'+competition.logo;
      notice.querySelector('h3').textContent=competition.name;
    }
    const debrief=by('admin-overview-debrief');
    document.querySelector('#adminMain .kcl-admin-cards').hidden=!ready;
    debrief.parentElement.hidden=!ready;
    if(ready)debrief.href=setCompetition(code).debrief;
    by('admin-overview-kcr-class').hidden=code!=='KCR';
  }
  updateDestinations();
  ops.addEventListener('change',updateDestinations);
  window.addEventListener('pageshow',updateDestinations);
  window.addEventListener('kcl:desk-ready',async ev=>{
    const actor=ev.detail;
    by('admin-backup-link').hidden=!actor.managedBlindCodes?.includes('KCAC');
    try{
      const result=await KCLAccount.rpc('getAdminConsoleData',[{judgeToken:actor.judgeToken}]);
      if(!result.success)return;
      for(const c of result.configs)configs.set(c.code,c);
      drawPicker();
    }catch{status.textContent='대회 상태 조회 불가';}
  });
  const preview=by('site-icon-preview'),mode=by('site-icon-mode'),file=by('site-icon-file');
  const save=by('site-icon-save'),remove=by('site-icon-remove'),form=by('site-copy-form');
  const title=by('site-copy-title'),description=by('site-copy-description'),copySave=by('site-copy-save');
  const descriptionLabel=by('site-copy-description-label');
  const pageLink=by('site-copy-preview'),feedback=by('site-appearance-status');
  const pngPrefix='data:image/png;base64,';
  let icon=null,copy=null,candidate='',activeScope='home',busy=false;
  const report=(message,error=false)=>{feedback.textContent=message;feedback.dataset.error=String(error);};

  function disableControls(){
    file.disabled=busy||!icon;
    save.disabled=busy||!icon||!candidate;
    remove.disabled=busy||!icon?.custom;
    scope.disabled=busy;
    title.disabled=copySave.disabled=busy||!copy;
    description.disabled=busy||!copy||activeScope==='home';
  }
  function showIcon(){
    if(!icon)return;
    preview.src=candidate||icon.href;
    mode.textContent=candidate?'저장 전 미리보기':icon.custom?'사용자 지정 아이콘':'기본 KCL 아이콘';
  }
  function showCopy(){
    form.hidden=!copy;
    if(!copy)return;
    title.value=copy.title;
    description.value=copy.description;
    const competition=KCLCompetitions.get(activeScope);
    descriptionLabel.hidden=description.hidden=!competition;
    title.placeholder=competition?.label||'Assessment System';
    description.placeholder='선택한 대회에 표시할 안내';
    const href=new URL(competition?KCLCompetitions.entry(competition.code,'judge'):'/',location.origin);
    if(copy.revision)href.searchParams.set('appearance',copy.revision);
    pageLink.href=href.href;
    pageLink.textContent=competition?'심사 화면 보기':'홈 화면 보기';
  }
  async function run(action){
    if(busy)return;
    busy=true;disableControls();
    try{await action();}
    catch(error){report(error?.message||'설정을 변경하지 못했습니다. 다시 시도해주세요.',true);}
    finally{busy=false;disableControls();}
  }
  async function rpc(action,input){
    const actor=readActor();
    if(!actor)throw new Error('운영센터에서 관리자로 다시 로그인해주세요.');
    const result=await KCLAccount.rpc(action,[input,actor]);
    if(!result?.success)throw new Error(result?.message||'설정을 확인하지 못했습니다.');
    return result;
  }
  async function load(target,refreshIcon){
    report('설정 확인 중…');
    const result=await rpc('getSiteAppearance',{target});
    if(refreshIcon){icon=result.icon;candidate='';file.value='';showIcon();}
    activeScope=target;copy=result.canEditCopy?result.copy:null;showCopy();report('');
  }
  panel.addEventListener('toggle',()=>{
    if(panel.open&&!busy){
      icon=copy=null;form.hidden=true;
      run(()=>load(scope.value,true));
    }
  });
  scope.addEventListener('change',()=>{
    if(copy&&(title.value!==copy.title||description.value!==copy.description)&&
      !window.confirm('저장하지 않은 안내 문구가 있습니다. 다른 화면으로 이동할까요?')){
      scope.value=activeScope;return;
    }
    const target=scope.value;
    run(async()=>{try{await load(target,false);}catch(error){scope.value=activeScope;throw error;}});
  });
  async function squarePng(upload){
    if(!['image/png','image/jpeg','image/webp'].includes(upload.type)||upload.size>5*1024*1024)
      throw new Error('PNG·JPG·WebP 이미지(5MB 이하)를 선택해주세요.');
    const url=URL.createObjectURL(upload);
    try{
      const image=new Image();image.src=url;
      await image.decode().catch(()=>{throw new Error('이미지를 읽지 못했습니다. 다른 이미지로 시도해주세요.');});
      if(!image.naturalWidth||!image.naturalHeight||Math.max(image.naturalWidth,image.naturalHeight)>4096)
        throw new Error('가로·세로 4096px 이하의 이미지를 선택해주세요.');
      const canvas=document.createElement('canvas');canvas.width=canvas.height=64;
      const scale=64/Math.max(image.naturalWidth,image.naturalHeight);
      const width=image.naturalWidth*scale,height=image.naturalHeight*scale;
      canvas.getContext('2d').drawImage(image,(64-width)/2,(64-height)/2,width,height);
      const data=canvas.toDataURL('image/png');
      if(!data.startsWith(pngPrefix))throw new Error('아이콘 미리보기를 만들지 못했습니다.');
      return data;
    }finally{URL.revokeObjectURL(url);}
  }
  file.addEventListener('change',()=>{
    const upload=file.files[0];candidate='';showIcon();disableControls();
    if(!upload)return;
    run(async()=>{candidate=await squarePng(upload);showIcon();report('미리보기를 확인한 뒤 아이콘을 저장하세요.');});
  });
  async function changeIcon(removeCustom){
    const result=await rpc('saveSiteIcon',{remove:removeCustom,revision:icon.revision,png:removeCustom?undefined:candidate.slice(pngPrefix.length)});
    icon=result.icon;candidate='';file.value='';showIcon();
    document.querySelector('link[rel=icon]').href=icon.href;
    report(removeCustom?'사용자 지정 아이콘을 삭제하고 기본 KCL 아이콘으로 복원했습니다.':'탭 아이콘을 변경했습니다. 다른 탭의 아이콘은 캐시에 따라 잠시 후 바뀔 수 있습니다.');
  }
  save.addEventListener('click',()=>{if(icon&&candidate)run(()=>changeIcon(false));});
  remove.addEventListener('click',()=>{
    if(icon?.custom&&window.confirm('사용자 지정 아이콘을 삭제하고 기본 KCL 아이콘으로 돌아갈까요?'))run(()=>changeIcon(true));
  });
  form.addEventListener('submit',event=>{
    event.preventDefault();
    if(!copy)return;
    run(async()=>{
      const result=await rpc('saveSiteCopy',{target:activeScope,title:title.value,description:activeScope==='home'?copy.description:description.value,revision:copy.revision});
      copy=result.copy;showCopy();
      // A unique preview URL also refreshes after restoring both default fields.
      const href=new URL(pageLink.href);href.searchParams.set('appearance',copy.revision||crypto.randomUUID());pageLink.href=href.href;
      report('안내 문구를 저장했습니다. '+(activeScope==='home'?'홈에서 확인할 수 있습니다.':'해당 대회 심사 화면에서 확인할 수 있습니다.'));
    });
  });
})();
