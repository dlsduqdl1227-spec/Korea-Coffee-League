(function(){
  'use strict';
  const by=id=>document.getElementById(id),details=by('judge-screen-preview');
  if(!details)return;
  const comp=by('admin-overview-competition'),round=by('judge-preview-round'),role=by('judge-preview-role');
  const host=by('judge-preview-host'),caption=by('judge-preview-caption'),button=by('judge-preview-open');
  let options=[],generation=0;
  function resetPreview(){host.replaceChildren();caption.textContent='';}
  function compOption(){return options.find(item=>item.code===comp.value);}
  function roundOption(){return compOption()?.rounds.find(item=>item.round===round.value);}
  function renderRoles(){
    role.replaceChildren();
    for(const option of roundOption()?.roles||[])role.add(new Option(option.label,option.key));
  }
  function renderRounds(){
    round.replaceChildren();
    for(const option of compOption()?.rounds||[])round.add(new Option(option.round,option.round));
    renderRoles();
  }
  async function authorize(actor){
    const run=++generation;
    details.hidden=true;details.open=false;resetPreview();
    try{
      const response=await KCLAccount.rpc('getJudgeScreenPreview',[actor]);
      if(run!==generation||!response?.success)return;
      options=(response.competitions||[]).filter(KCLCompetitions.isReady);
      renderRounds();
      details.hidden=!compOption();
    }catch{}
  }
  function render(){
    if(details.hidden||!details.open)return;
    const selected=roundOption()?.roles.find(item=>item.key===role.value);
    if(!selected)return;
    const selection={code:comp.value,round:round.value,role:selected.key,label:selected.label};
    const frame=document.createElement('iframe');
    frame.title=selection.code+' '+selection.round+' '+selection.label+' 화면 미리보기';
    frame.setAttribute('sandbox','allow-scripts');
    frame.referrerPolicy='no-referrer';
    frame.src='/assessment/?judgeViewPreview=1';
    frame.addEventListener('load',()=>{
      if(frame.isConnected)frame.contentWindow.postMessage({type:'kcl:judge-view-preview',selection},'*');
    },{once:true});
    caption.textContent=selection.code+' · '+selection.round+' · '+selection.label+
      (selection.code==='KBC'?' · 현재 KBC는 공통 평가표입니다.':'');
    host.replaceChildren(frame);
    // Keep the role selector and the start of the new sheet visible together.
    if(host.getBoundingClientRect().top>window.innerHeight-180){
      details.scrollIntoView({block:'start',behavior:'instant'});
    }
  }
  const changed=()=>{if(host.firstElementChild)render();};
  comp.addEventListener('change',()=>{
    details.hidden=!compOption();
    if(details.hidden){resetPreview();return;}
    renderRounds();changed();
  });
  round.addEventListener('change',()=>{renderRoles();changed();});
  role.addEventListener('change',changed);
  button.addEventListener('click',render);
  details.addEventListener('toggle',()=>{if(!details.open)resetPreview();});
  window.KCLJudgePreviewMenu=Object.freeze({authorize});
})();
