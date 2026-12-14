(function(){
 'use strict';
 var panel=document.querySelector('#pAdmin .admin-console-inner');if(!panel)return;
 var selected='',teamSelected='',title=panel.querySelector('h2');
 function renderPicker(group,cfgs,active,choose){
  var signature=JSON.stringify(cfgs.map(function(c){return [c.code,c.name];}));
  if(group.dataset.options!==signature){
   group.replaceChildren();
   cfgs.forEach(function(c){
    var button=document.createElement('button');button.type='button';button.dataset.kclCode=c.code;
    var comp=window.KCLCompetitions&&KCLCompetitions.get(c.code);
    var shortName=comp?comp.label:(c.name||'대회');
    var code=document.createElement('strong'),name=document.createElement('small');
    code.textContent=c.code;name.textContent=shortName;button.append(code,name);
    button.setAttribute('aria-label',c.code+' '+shortName);
    group.appendChild(button);
   });
   group.dataset.options=signature;
  }
  Array.from(group.children).forEach(function(button){
   button.setAttribute('aria-pressed',String(button.dataset.kclCode===active));
   button.onclick=function(){choose(button.dataset.kclCode);};
  });
 }
 var nav=document.createElement('nav');nav.className='workspace-operations-nav';nav.setAttribute('aria-label','운영센터 이동');
 [['/admin/','운영센터 홈'],['/registry/','등록·데이터 관리'],['/assessment/?admin=1','대회 운영'],['/debriefing/?from=admin&preview=1','디브리핑 확인']].forEach(function(pair){var a=document.createElement('a');a.href=pair[0];a.textContent=pair[1]==='등록·데이터 관리'?'등록·데이터':pair[1]==='디브리핑 확인'?'디브리핑':pair[1];a.setAttribute('aria-label',pair[1]);if(pair[1]==='대회 운영')a.setAttribute('aria-current','page');nav.appendChild(a);});title.before(nav);
 var context=document.createElement('section');context.className='workspace-operation-context';context.setAttribute('aria-label','운영 대회');
 var label=document.createElement('h3');label.className='kcl-context-label';label.textContent='운영할 대회';context.appendChild(label);
 var picker=document.createElement('div');picker.id='admin-workspace-competition';picker.className='kcl-competition-switch';picker.setAttribute('role','group');picker.setAttribute('aria-label','운영할 대회 선택');context.appendChild(picker);
 var note=document.createElement('p');note.className='kcl-context-note';note.setAttribute('role','status');context.appendChild(note);
 var notice=document.createElement('section');notice.id='admin-comp-announcement';notice.hidden=true;notice.setAttribute('aria-label','심사 안내 미리보기');
 var noticeContent=document.createElement('p');noticeContent.className='kcl-context-note';notice.append(document.createElement('h3'),noticeContent);context.appendChild(notice);
 document.getElementById('admin-sub').after(context);
 var security=document.getElementById('login-security-card'),common=document.createElement('div');common.className='workspace-common-settings';
 var manage=document.createElement('a');manage.href='/account/?view=manage&next=%2Fassessment%2F%3Fadmin%3D1';manage.className='kcl-inline-link';manage.textContent='가입 승인·계정 관리';
 security.hidden=true;common.append(manage,security);panel.appendChild(common);
 document.getElementById('admin-permission-guide').textContent='명단 등록·수정은 등록·데이터 관리에서, 평가 확인·순위·스테이션은 이 화면에서 관리합니다.';
 document.getElementById('admin-tab-run').textContent='평가·결과';document.getElementById('admin-tab-config').textContent='대회 설정';
 panel.querySelectorAll('.admin-footer-actions button').forEach(function(button){if(button.textContent==='등록·데이터 관리')button.remove();else if(button.textContent==='관리 정보 새로고침')button.textContent='새로고침';});
 var health=document.getElementById('server-health-card');document.getElementById('admin-comp-list').after(health);
 var utilities=document.createElement('div');utilities.className='workspace-global-tools';
 var kcrClassLink=document.getElementById('admin-kcr-class-link');
 if(kcrClassLink)utilities.appendChild(kcrClassLink);
 utilities.appendChild(document.getElementById('all-backup-tools'));
 common.before(utilities);
 panel.querySelectorAll('#admin-section-run>.admin-section').forEach(function(heading){heading.remove();});
 function selectAdminCompetition(code){selected=code;refresh();}
 function filter(){
  panel.querySelectorAll('[data-workspace-competition]').forEach(function(card){card.hidden=card.dataset.workspaceCompetition!==selected;card.dataset.kclCode=card.dataset.workspaceCompetition;});
  var code=encodeURIComponent(selected);
  nav.children[1].href='/registry/'+(code?'?comp='+code:'');
  nav.children[3].href='/debriefing/?from=admin&preview=1'+(code?'&comp='+code:'');
  if(kcrClassLink)kcrClassLink.hidden=selected!=='KCR';
  updateCompetitionAnnouncement_(notice,isAdminRole()?selected:'');
  if(window.KCLCompetitionPlanning)KCLCompetitionPlanning.activateSelection();
 }
 function refresh(){
  var cfgs=(_adminConsole&&_adminConsole.configs)||_configs||[];
  if(!cfgs.some(function(c){return c.code===selected;})){
   var requested=requestedCompetitionCode_();
   var initial=cfgs.find(function(c){return c.code===requested;})||cfgs.find(function(c){return _selComp&&c.code===_selComp.code;})||cfgs[0];
   selected=initial?initial.code:'';
  }
  renderPicker(picker,cfgs,selected,selectAdminCompetition);
  var current=cfgs.find(function(c){return c.code===selected;});
  note.textContent=current?current.code+' · '+(current.name||current.code):'대회를 불러오는 중입니다.';
  document.querySelectorAll('#admin-comp-list>.admin-comp-card').forEach(function(card){
   var actions=card.querySelector('.admin-comp-actions');if(!actions||card.querySelector('.workspace-operation-extras'))return;
   var extras=document.createElement('details');extras.className='workspace-operation-extras';var caption=document.createElement('summary');caption.textContent='심사 도구·스테이션·백업';extras.appendChild(caption);var more=document.createElement('div');more.className='admin-comp-actions';extras.appendChild(more);
   Array.from(actions.children).forEach(function(control){if(!control.classList.contains('station-workflow-actions')&&!['eval','review','rank','debrief-preview'].includes(control.dataset.act))more.appendChild(control);});if(more.children.length)card.appendChild(extras);
  });
  filter();
 }
 // Team tools keep their existing nodes, IDs and event handlers. The quick
 // actions stay first; editing a competition's settings is an explicit step.
 function arrangeTeamCard(card) {
  var actions=card.querySelector('.team-actions');if(!actions||card.querySelector('.kcl-team-settings'))return;
  var settings=document.createElement('details');settings.className='kcl-team-settings';
  var summary=document.createElement('summary');summary.textContent='운영 설정';settings.appendChild(summary);
  Array.from(card.children).slice(1,Array.prototype.indexOf.call(card.children,actions)).forEach(function(node){settings.appendChild(node);});
  var save=actions.querySelector('[data-act=save-cfg]');
  if(save){var controls=document.createElement('div');controls.className='admin-comp-actions kcl-team-save';controls.appendChild(save);settings.appendChild(controls);}
  actions.after(settings);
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
   cards.forEach(function(card){card.hidden=card.dataset.teamCompetition!==active;});
   classLink.hidden=active!=='KCR'||!isTeamLeaderForCode_('KCR');
   classLink.style.display=classLink.hidden?'none':'';
  }
  choose(initial);
 };
 for(const name of ['adminRenderRunCards_','adminRenderConfigList_']){var original=window[name];window[name]=(function(fn){return function(){var result=fn.apply(this,arguments);refresh();return result;};})(original);}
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
