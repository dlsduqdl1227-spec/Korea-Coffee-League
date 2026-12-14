(function(){
 'use strict';
 var panel=document.querySelector('#pAdmin .admin-console-inner');if(!panel)return;
 var selected='',teamSelected='';
 const renderPicker=KCLAdminFlow.renderPicker;
 const by=id=>document.getElementById(id);
 const picker=by('admin-workspace-competition'),notice=by('admin-comp-announcement');
 const nav=panel.querySelector('.ops-steps');
 const updateLinks=KCLAdminFlow.mount(nav,'operations',section=>{
   adminSwitchSection(section);
   // Switching from the bottom of a long station list must reveal the new section.
   by('pAdmin').scrollTop=0;
 });
 const requestedStep=new URLSearchParams(location.search).get('step');
 if(isAdminCenterEntry_()&&['config','planning'].includes(requestedStep))_adminPreferredSection=requestedStep;
 const current=panel.querySelector('.ops-current');
 function selectAdminCompetition(code){selected=code;refresh();}
 function refresh(){
  const cfgs=(_adminConsole&&_adminConsole.configs)||_configs||[];
  const cfg=cfgs.find(c=>c.code===selected)||cfgs.find(c=>c.code===requestedCompetitionCode_())||
    cfgs.find(c=>_selComp&&c.code===_selComp.code)||cfgs[0];
  selected=cfg?cfg.code:'';
  renderPicker(picker,cfgs,selected,selectAdminCompetition);
  panel.querySelectorAll('[data-workspace-competition]').forEach(card=>{
    card.hidden=card.dataset.workspaceCompetition!==selected;
    card.dataset.kclCode=card.dataset.workspaceCompetition;
  });
  const links=updateLinks(selected);
  by('ops-home').href=links.home;
  by('admin-kcr-class-link').hidden=selected!=='KCR';
  current.replaceChildren();
  if(cfg){
    const name=document.createElement('strong'),status=document.createElement('span');
    name.textContent=KCLCompetitions.get(selected)?.label||cfg.name||selected;
    status.textContent=[competitionRoundLabel_(selected,cfg.currentRound,cfg.optionSettings),
      cfg.isActive?'대회 오픈':'대회 닫힘',cfg.debriefing?'디브리핑 '+debriefPublicationLabel_(cfg)+' 공개':'디브리핑 비공개'].join(' · ');
    current.append(name,status);
  }else current.textContent='대회를 불러오는 중입니다.';
  updateCompetitionAnnouncement_(notice,isAdminRole()?selected:'');
  if(window.KCLCompetitionPlanning)KCLCompetitionPlanning.activateSelection();
 }
 function pendingEdits(){
   return panel.querySelector('[data-workspace-competition][data-edited=true],.ikrc-station-config-list[data-station-dirty=true]');
 }
 by('ops-refresh').onclick=()=>{
   if(!pendingEdits()||confirm('저장하지 않은 변경을 취소하고 운영 정보를 다시 불러올까요?'))loadAdminPanel();
 };
 window.addEventListener('beforeunload',event=>{
   if(by('pAdmin').classList.contains('active')&&pendingEdits()){
     event.preventDefault();event.returnValue=true;
   }
 });
 by('admin-config-list').addEventListener('input',event=>{
   const card=event.target.closest('[data-workspace-competition]');
   if(!card||event.target.matches('[data-kcr-day-filter],[data-kcr-edit-round],[data-cup-station]'))return;
   if(!event.target.closest('[data-ikrc-station-row]'))card.dataset.edited='true';
   card.querySelector('.ops-save span').textContent='저장 전 변경사항';
 });
 window.KCLOperations={refresh};
 window.addEventListener('kcl:mob-day-saved',event=>{
   for(const cfg of [...(_configs||[]),...(_adminConsole?.configs||[])]){
     if(cfg.code==='MOB')cfg.optionSettings=Object.assign({},cfg.optionSettings,{mobParticipantDate:event.detail.date});
   }
 });
 // Team tools keep their existing nodes, IDs and event handlers. The quick
 // actions stay first; editing a competition's settings is an explicit step.
 var teamStep='run';
 function arrangeTeamCard(card) {
  var actions=card.querySelector('.team-actions');if(!actions||card.querySelector('.kcl-team-settings'))return;
  var settings=document.createElement('section');settings.className='kcl-team-settings';
  var title=document.createElement('h3');title.textContent='운영 설정';settings.appendChild(title);
  Array.from(card.children).slice(1,Array.prototype.indexOf.call(card.children,actions)).forEach(function(node){settings.appendChild(node);});
  var save=actions.querySelector('[data-act=save-cfg]');
  if(save){var controls=document.createElement('div');controls.className='admin-comp-actions kcl-team-save';controls.appendChild(save);settings.appendChild(controls);}
  actions.after(settings);
  const schedule=card.querySelector('[data-planning-code]');
  const publication=card.querySelector('.ops-publication');
  const station=actions.querySelector('[data-act=kcr-stations]');
  if(station)settings.appendChild(station);
  const nav=document.createElement('nav');nav.className='ops-steps team-steps';nav.setAttribute('aria-label','담당 대회 운영 순서');
  const sections={planning:[schedule],config:[settings],run:[actions,publication]};
  function select(key){
   teamStep=key;
   Object.entries(sections).forEach(([step,nodes])=>nodes.filter(Boolean).forEach(node=>{node.hidden=step!==key;}));
   nav.querySelectorAll('button').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.teamStep===key)));
   if(key==='planning')schedule?.loadCompetitionPlanning();
  }
  [['planning','일정·진출'],['config','대회 설정'],['run','평가·결과']].forEach(([key,label])=>{
   const button=document.createElement('button');button.type='button';button.dataset.teamStep=key;button.textContent=label;
   button.onclick=()=>select(key);nav.append(button);
  });
  card.children[0].after(nav);card.selectTeamStep=select;
 }
 window.finishTeamWorkspace_=function(cfgs,loading){
  var group=document.getElementById('team-workspace-competition'),heading=document.getElementById('team-workspace-title'),classLink=document.getElementById('kcr-team-class-link');
  var requested=requestedCompetitionCode_(),first=cfgs.find(function(c){return c.code===requested;})||cfgs[0];
  var initial=cfgs.some(function(c){return c.code===teamSelected;})?teamSelected:(first?first.code:'');
  var cards=Array.from(document.querySelectorAll('#team-comp-list [data-team-competition]'));
  cards.forEach(arrangeTeamCard);
  group.hidden=cfgs.length<2;
  function choose(code){
   var cfg=cfgs.find(function(c){return c.code===code;});
   var active=cfg?cfg.code:'';
   if(!loading)teamSelected=active;
   renderPicker(group,cfgs,active,choose);
   heading.textContent=cfg?cfg.code+' 대회 운영':'담당 대회 운영';
   heading.dataset.kclCode=active;
   cards.forEach(function(card){card.hidden=card.dataset.teamCompetition!==active;if(!card.hidden)card.selectTeamStep?.(teamStep);});
   classLink.hidden=active!=='KCR'||!isTeamLeaderForCode_('KCR');
   classLink.style.display=classLink.hidden?'none':'';
  }
  choose(initial);
 };

 refresh();
})();

// Keep manual MOC totals exact without changing other scoring displays.
(function(){
 'use strict';
 var originalFormat=window.fmtRankingScore_;
 window.fmtRankingScore_=function(value,digits,code,basis){
  if(String(code||'').toUpperCase()==='MOC'&&/^수기 결선 (확정점수|최종 순위)$/.test(String(basis||'')))return String(value);
  return originalFormat.apply(this,arguments);
 };
 var originalDetail=window.renderRankingDetail;
 window.renderRankingDetail=function(result){
  var rendered=originalDetail.apply(this,arguments),rank=result&&result.rankInfo;
  if(result&&result.compCode==='MOC'&&rank&&rank.manualFinalResult){
   var summary=document.querySelector('#ranking-detail-body .detail-summary .detail-sub');
   if(summary)summary.textContent='점수: '+(rank.rankingScore==null?'미입력':String(rank.rankingScore))+' · 경기시간: '+(rank.endTimeDisplay||'미입력');
  }
  return rendered;
 };
})();

// KBC machine/equipment scores use their own detail labels and a five-point scale.
(function(){
 'use strict';
 var original=window.kbcPresentationDetailField_;if(typeof original!=='function')return;
 window.kbcPresentationDetailField_=function(header){
  var h=String(header||'');
  if(!/Machine.*Equipment|머신.*기물|기물.*운용/i.test(h))return original.apply(this,arguments);
  if(/번호|연락처|전화|휴대폰|이름|선수명|참가자명|소속|심사위원|서명|participant|judge|name|phone|token|secret/i.test(h))return null;
  if(isSmartTagHeader(h))return {kind:'detail',label:'Machine & Equipment Smart Tags(머신·기물 운용 스마트태그)'};
  if(/코멘트|메모|Comment|Feedback|Note|의견|심사평/i.test(h))return {kind:'comment',label:'Machine & Equipment Comment(머신·기물 운용 코멘트)'};
  return {kind:'score',label:'Machine & Equipment Professionalism(머신 및 기물 운용 전문성)'};
 };
})();

// MOC ranking rounds are independent, even though evaluation forms share rules.
(function(){
 'use strict';
 var open=window.goRankingByCode,change=window.changeRankingRound_;
 window.goRankingByCode=function(code,name,round){
  var result=open.apply(this,arguments);
  if(String(code||'').toUpperCase()==='MOC'){
   var select=document.getElementById('ranking-round-select');
   select.innerHTML='<option value="예선">예선</option><option value="본선">본선</option><option value="결선">결선</option>';
   select.value=_rankingContext.round;document.getElementById('ranking-stage-wrap').hidden=true;
   document.getElementById('ranking-sub').textContent='조회 라운드: '+_rankingContext.round;
  }
  return result;
 };
 window.changeRankingRound_=function(round,exact){
  if(_rankingContext&&_rankingContext.code==='MOC')return window.goRankingByCode('MOC',_rankingContext.name,round);
  return change.apply(this,arguments);
 };
})();
