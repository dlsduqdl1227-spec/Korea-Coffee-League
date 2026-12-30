(function(){
  'use strict';
  const byId=id=>document.getElementById(id);
  const labels={
    ADMIN_LOGIN_FAILED:'관리자 로그인 실패',OPERATOR_LOGIN_FAILED:'운영 계정 로그인 실패',
    ASSESSMENT_LOGIN_SECURITY_FAILED:'평가 로그인 보안번호 실패',OPERATOR_LOGIN_RATE_LIMITED:'반복 로그인 요청 제한',
    ADMIN_LOGIN_SUCCESS:'관리자 로그인',OPERATOR_LOGIN_SUCCESS:'운영 계정 로그인',SECURITY_ACCESS_DENIED:'보안 메뉴 접근 거부',
    ACCESS_IP_BLOCKED:'차단된 IP의 접속',ACCESS_IP_BLOCK_ADDED:'접속 차단 적용',ACCESS_IP_BLOCK_REMOVED:'접속 차단 해제',
    LOGIN_SECURITY_CODE_CREATED:'전체 로그인 보안번호 생성',LOGIN_SECURITY_CODE_CHANGED:'전체 로그인 보안번호 변경',
    LOGIN_SECURITY_CODE_DELETED:'전체 로그인 보안번호 삭제',OPERATOR_REGISTRY_CHANGED:'운영 계정·등록 권한 변경',
    ADMIN_REGISTRY_CHANGED:'관리자 명단 변경',REGISTRY_RESET:'대회 기록 정리',
    ADMIN_ALL_BACKUP_STARTED:'전체 백업 요청',ADMIN_ALL_BACKUP_COMPLETED:'전체 백업 수집 완료',
    MFA_ENABLED:'2단계 인증 설정',MFA_DISABLED:'2단계 인증 해제',MFA_ENROLLMENT_STARTED:'2단계 인증 등록 요청',
    MFA_LOGIN_SUCCESS:'2단계 인증 로그인',MFA_RECOVERY_LOGIN:'복구 코드 로그인',
    MFA_RECOVERY_ROTATED:'복구 코드 재발급',MFA_VERIFICATION_FAILED:'2단계 인증 실패',
    OPERATOR_ACCOUNT_LOGIN_FAILED:'이메일 로그인 실패',OPERATOR_ACCOUNT_SMS_FAILED:'계정 문자 인증 실패',
    OPERATOR_SIGNUP_REQUESTED:'운영 계정 가입 요청',OPERATOR_SIGNUP_APPROVED:'운영 계정 가입 승인',
    OPERATOR_ACCOUNT_ENROLLED:'기존 운영 계정 전환',OPERATOR_PASSWORD_RECOVERED:'본인 확인 후 비밀번호 변경',
    OPERATOR_ID_RECOVERED:'아이디 찾기 완료',
    OPERATOR_PASSWORD_CHANGED:'비밀번호 변경',OPERATOR_PASSWORD_RESET_BY_SYSTEM:'시스템 관리자 비밀번호 재설정',
    OPERATOR_PASSWORD_ONLY_ACTIVATED:'이메일 로그인 전환',
    SITE_ICON_CHANGED:'탭 아이콘 변경·복원',SITE_COPY_CHANGED:'공개 안내 문구 변경'
  };
  const number=new Intl.NumberFormat('ko-KR');
  const date=new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
  const format=value=>Number.isFinite(Date.parse(value))?date.format(new Date(value)):'확인 불가';
  const node=(tag,value,cls)=>{const el=document.createElement(tag);if(value)el.textContent=value;if(cls)el.className=cls;return el;};
  const empty=(list,message)=>list.replaceChildren(node('li',message,'security-empty'));
  const incidentToken=new URLSearchParams(location.search).get('incident');
  function renderIncident(item){
    const box=byId('messenger-incident');
    if(!box||!incidentToken)return;
    box.hidden=false;box.replaceChildren(node('h2','메신저에서 연 보안 알림'));
    if(!item){box.append(node('p','보관 기간이 지났거나 찾을 수 없는 알림입니다.'));return;}
    const reason={repeated:'인증 실패 반복',limited:'인증 요청 횟수 제한',blocked:'차단된 IP 재접속'}[item.reason];
    box.append(node('strong','코리아커피리그 · '+reason),node('p',item.ip+' · '+item.hits+'회 · '+format(item.lastAt)));
    box.append(item.canBlock?action('이 접속 차단',item,false):node('p',item.blocked?'현재 차단 중입니다.':'이 기록에서는 새 차단을 적용할 수 없습니다.'));
  }

  let api, actor, notify, data, selected, opener, cursor=null, busy=false, loading=false, initialized=false, afterMutation='';
  const dayMs=86400000;
  const kstDay=ms=>new Date(ms+9*3600000).toISOString().slice(0,10);
  function renderBoard(){
    const bars=byId('audit-bars'),range=byId('audit-range');
    bars.replaceChildren();range.replaceChildren();
    const ring=byId('audit-ring'),rate=byId('audit-rate'),legend=byId('audit-legend'),denominator=byId('audit-denominator');
    legend.replaceChildren();ring.style.removeProperty('background-image');rate.textContent='—';denominator.textContent='조회 대기';ring.setAttribute('aria-label','비율을 계산할 수 없습니다');
    byId('audit-signals').textContent='—';byId('audit-active').textContent='—';
    byId('audit-asof').textContent=data?'갱신 '+format(new Date(data.asOf||Date.now()).toISOString()):'조회 지연';
    if(!data){bars.setAttribute('aria-label','추이를 조회할 수 없습니다.');return;}
    if(data.outcomes){
      const {success,failed,restricted}=data.outcomes,total=success+failed+restricted;
      const parts=[['성공',success,'#78dec2'],['실패',failed,'#f1b968'],['차단·제한',restricted,'#f48e98']];
      const pct=n=>new Intl.NumberFormat('ko-KR',{maximumFractionDigits:1}).format(100*n/total)+'%';
      denominator.textContent=(data.monitoringStartedAt&&Date.parse(data.since)===data.monitoringStartedAt?format(new Date(data.monitoringStartedAt).toISOString())+' 시작':'최근 14일')+' · '+number.format(total)+'건';
      rate.textContent=total?pct(success):'—';
      if(total)ring.style.backgroundImage='conic-gradient(#78dec2 0 '+(100*success/total)+'%,#f1b968 0 '+(100*(success+failed)/total)+'%,#f48e98 0 100%)';
      ring.setAttribute('aria-label',total?'성공 비율 '+pct(success)+' · '+number.format(total)+'건 중 '+number.format(success)+'건':'기록 0건 · 비율 없음');
      for(const [label,count,color] of parts){const line=node('li'),dot=node('i');dot.style.backgroundColor=color;line.append(dot,node('span',label),node('b',number.format(count)+'건'));legend.append(line);}
    }
    byId('audit-active').textContent=number.format(data.activeBlocks.length);
    if(!Array.isArray(data.signalDays)||!Number.isFinite(data.asOf)||!Number.isFinite(Date.parse(data.since))){bars.setAttribute('aria-label','추이 집계 대기');return;}
    byId('audit-signals').textContent=number.format(data.signalDays.reduce((n,d)=>n+d.count,0));
    const days=new Map(data.signalDays.map(d=>[d.day,d.count])), end=kstDay(data.asOf);
    const max=Math.max(1,...days.values()), description=[];
    for(let at=Date.parse(kstDay(Date.parse(data.since))+'T00:00:00Z');at<=Date.parse(end+'T00:00:00Z');at+=dayMs){
      const key=new Date(at).toISOString().slice(0,10),count=days.get(key)||0;
      const bar=node('i');bar.style.height=(count?Math.max(8,Math.round(count*100/max)):3)+'%';
      bar.dataset.active=String(count>0);bar.title=key+' · '+count+'건';bars.append(bar);
      if(count)description.push(bar.title);
    }
    bars.setAttribute('aria-label',description.join(', ')||'최근 14일 의심 신호 0건');
    range.append(node('span',kstDay(Date.parse(data.since)).slice(5).replace('-','.')),node('span','오늘'));
  }
  function begin(entry, remove, source){
    const form=byId('security-block-form'), modal=byId('security-block-dialog');
    selected={entry,remove};opener=source;
    form.reset();form.elements.reason.required=!remove;
    byId('security-block-error').textContent='';
    byId('security-block-title').textContent=remove?'접속 차단 해제':'접속 일시 차단';
    byId('security-block-description').textContent=remove
      ? entry.ip+' 주소의 차단을 즉시 해제할까요?'
      : entry.ip+' 주소에서 오는 KCL 앱 요청을 차단합니다. 같은 와이파이·공용 네트워크의 정상 사용자도 차단될 수 있습니다.';
    byId('security-block-options').hidden=remove;
    byId('security-block-submit').textContent=remove?'차단 해제':'차단 적용';
    byId('security-block-submit').classList.toggle('security-danger',!remove);
    modal.showModal();byId('security-block-cancel').focus();
  }
  function action(text,item,remove){
    const button=node('button',text,remove?'secondary':'secondary security-outline-danger');
    button.type='button';button.setAttribute('aria-label',text+' '+item.ip);
    button.onclick=()=>begin(item,remove,button);return button;
  }
  function renderEvents(){
    const list=byId('security-events'), mode=byId('security-filter').value;
    const records=(data?.events||[]).filter(item=>mode==='all'||(mode==='denied')===(item.status==='DENIED'));
    if(!records.length){empty(list,'선택한 유형의 보안 기록이 없습니다.');return;}
    list.replaceChildren(...records.map(item=>{
      const row=node('li','','security-row'), text=node('div','','security-row-copy');
      const status=item.status==='DENIED'?'거부':item.status==='SUCCESS'?'완료':'요청';
      const heading=node('div','','security-row-head');
      heading.append(node('strong',labels[item.action]||'보안 활동'),node('span',status+' · '+number.format(item.count)+'건','security-tag'+(item.status==='DENIED'?' denied':'')));
      text.append(heading,node('p',[
        '최근 '+format(item.lastAt),item.actorName,item.ip?'IP '+item.ip+(item.isOwnIp?' (현재 접속)':''):'IP 기록 없음'
      ].filter(Boolean).join(' · '),'mc-muted'));
      row.appendChild(text);
      if(item.canBlock)row.appendChild(action('차단',item,false));
      else if(item.blocked)row.appendChild(node('span','차단 중','security-tag denied'));
      return row;
    }));
  }
  function renderSignals(){
    const list=byId('security-signals');
    const actionable=byId('audit-actionable').checked;
    const items=(data?.alerts||[]).filter(item=>!actionable||item.canBlock);
    if(!items.length){empty(list,actionable?'현재 목록에 차단 가능한 접속이 없습니다.':'최근 14일에 확인할 의심 접속이 없습니다.');return;}
    list.replaceChildren(...items.map(item=>{
      const row=node('li','','security-row'), copy=node('div','','security-row-copy');
      row.dataset.signal=item.blockedAttempt?'blocked':item.limited?'limited':'repeated';
      copy.append(node('strong',item.blockedAttempt?'차단된 주소에서 재접속':item.limited?'로그인 시도 제한':'인증 실패 반복'),
        node('p',[format(item.lastAt),item.ip,'기록 '+number.format(item.count)+'건'].join(' · '),'mc-muted'));
      row.appendChild(copy);
      if(item.canBlock)row.appendChild(action('차단',item,false));
      else if(data.activeBlocks.some(block=>block.ip===item.ip)){const link=node('a','차단 관리 →','audit-manage');link.href='#blocks';row.append(link);}
      return row;
    }));
  }
  function renderBlocks(){
    const list=byId('security-blocks');
    if(!data.activeBlocks.length){empty(list,'현재 차단된 접속 주소가 없습니다.');return;}
    list.replaceChildren(...data.activeBlocks.map(item=>{
      const row=node('li','','security-row'), text=node('div','','security-row-copy');
      text.append(node('strong',item.ip),node('p',[item.reason,item.actorName,'만료 '+format(item.expiresAt)].filter(Boolean).join(' · '),'mc-muted'));
      row.append(text,action('차단 해제',item,true));return row;
    }));
  }
  async function refresh(feedback,before=null){
    if(loading){if(feedback)afterMutation=feedback;return;}
    loading=true;
    const button=byId('security-refresh');
    const filter=byId('security-filter');
    button.disabled=true;byId('audit-refresh').disabled=true;filter.disabled=true;byId('security-audit').setAttribute('aria-busy','true');
    try{
      const result=await api('getAccountSecurityEvents',[actor,{filter:filter.value,before,...(incidentToken?{incident:incidentToken}:{})}]);
      if(!result?.success)throw new Error(result?.message||'보안 기록을 불러오지 못했습니다.');
      data=result;
      cursor=before;
      renderBoard();renderSignals();renderEvents();renderBlocks();renderIncident(result.incident);
      byId('security-first').hidden=!cursor;byId('security-more').hidden=!data.next;
      notify(feedback||(result.ipAvailable?'':'현재 접속 IP를 확인할 수 없어 새 차단을 적용할 수 없습니다.'),false);
    }catch(error){
      // Don't keep showing possibly privileged data after a session expires.
      data=null;
      const box=byId('messenger-incident');if(box){box.replaceChildren();box.hidden=true;}
      renderBoard();
      byId('security-first').hidden=true;byId('security-more').hidden=true;
      empty(byId('security-signals'),'의심 알림을 불러올 수 없습니다.');
      empty(byId('security-events'),'기록을 불러올 수 없습니다.');
      empty(byId('security-blocks'),'차단 목록을 불러올 수 없습니다.');
      notify(error.message||'보안 기록을 불러오지 못했습니다.',true);
    }finally{button.disabled=false;byId('audit-refresh').disabled=false;filter.disabled=false;loading=false;byId('security-audit').setAttribute('aria-busy','false');if(afterMutation){const message=afterMutation;afterMutation='';void refresh(message);}}
  }
  function install(){
    if(initialized)return;
    initialized=true;
    const modal=byId('security-block-dialog'),form=byId('security-block-form'),cancel=byId('security-block-cancel'),submit=byId('security-block-submit');
    const tabs=[...document.querySelectorAll('.security-tabs a')];
    function selectSection(){
      const active=tabs.some(link=>link.hash===location.hash)?location.hash:'#alerts';
      for(const link of tabs){
        const selected=link.hash===active;
        byId(link.hash.slice(1)).hidden=!selected;
        if(selected)link.setAttribute('aria-current','page');else link.removeAttribute('aria-current');
      }
    }
    window.addEventListener('hashchange',selectSection);selectSection();
    if(new URLSearchParams(location.search).get('securityFilter')==='failures')byId('security-filter').value='denied';
    byId('audit-actionable').onchange=renderSignals;
    byId('audit-refresh').onclick=()=>refresh('',cursor);
    byId('security-filter').onchange=()=>{renderEvents();refresh();};
    byId('security-first').onclick=()=>refresh();
    byId('security-more').onclick=()=>{if(data?.next)refresh('',data.next);};
    byId('security-refresh').onclick=()=>refresh();
    setInterval(()=>{if(!document.hidden&&!cursor&&!busy&&!modal.open)refresh();},60000);
    cancel.onclick=()=>{if(!busy)modal.close();};
    modal.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
    modal.addEventListener('close',()=>{if(opener?.isConnected)opener.focus();selected=null;});
    form.onsubmit=async event=>{
      event.preventDefault();
      if(!selected||busy)return;
      busy=true;cancel.disabled=submit.disabled=true;
      byId('security-block-error').textContent='';
      try{
        const {entry,remove}=selected;
        const input=remove?{ip:entry.ip}:{eventId:entry.eventId,hours:Number(form.elements.hours.value),reason:form.elements.reason.value};
        const result=await api(remove?'unblockOperatorIp':'blockOperatorIp',[input,actor]);
        if(!result?.success)throw new Error(result?.message||'변경을 적용하지 못했습니다.');
        opener=null;modal.close();location.hash='blocks';selectSection();await refresh(result.message);
        tabs.find(link=>link.hash==='#blocks').focus();
      }catch(error){byId('security-block-error').textContent=error.message||'변경을 적용하지 못했습니다.';}
      finally{busy=false;cancel.disabled=submit.disabled=false;}
    };
  }
  window.KCLSecurityAudit={load:function(account,rpc,message){actor=account;api=rpc;notify=message;install();return refresh();}};
})();
