// All three admin screens share the same step order and competition links.
(function(){
  'use strict';
  const steps=[
    ['planning','일정·진출','경기 날짜와 진출 인원'],
    ['registry','명단·권한','선수 등록과 심사위원 배정'],
    ['config','대회 설정','평가 시작 전 오픈 설정'],
    ['run','평가·결과','점수 입력과 순위 확인']
  ];
  function routes(code){
    const value=encodeURIComponent(code||'');
    const ops='/assessment/?admin=1'+(value?'&competition='+value:'');
    return {
      home:'/admin/'+(value?'?competition='+value:''),
      registry:'/registry/'+(value?'?comp='+value:''),
      planning:ops+'&step=planning',config:ops+'&step=config',run:ops,
      debrief:'/debriefing/?from=admin&preview=1'+(value?'&comp='+value:'')
    };
  }
  function mount(nav,mode,onStep){
    const overview=mode==='overview';
    for(const [index,[key,label,hint]] of steps.entries()){
      const local=mode==='operations'&&key!=='registry';
      const item=document.createElement(local?'button':'a');
      item.dataset.step=key;
      if(local){
        item.id='admin-tab-'+key;item.type='button';
        item.setAttribute('aria-controls','admin-section-'+key);
        item.onclick=()=>onStep(key);
      }else if(mode==='registry'&&key==='registry')item.setAttribute('aria-current','page');
      if(overview){
        item.id='admin-overview-'+(key==='run'?'operations':key);
        item.className='admin-card kcl-admin-card';
      }
      const number=document.createElement('span'),name=document.createElement('strong');
      number.className='flow-number';number.setAttribute('aria-hidden','true');
      number.textContent=String(index+1).padStart(2,'0');name.textContent=label;
      item.append(number,name);
      if(overview){
        const text=document.createElement('span'),arrow=document.createElement('span');
        text.className='kcl-card-note';text.textContent=hint;
        arrow.className='kcl-card-arrow';arrow.setAttribute('aria-hidden','true');arrow.textContent='→';
        item.append(text,arrow);
      }
      nav.append(item);
    }
    return code=>{
      const links=routes(code);
      for(const link of nav.querySelectorAll('a[data-step]'))link.href=links[link.dataset.step];
      return links;
    };
  }
  window.KCLAdminFlow=Object.freeze({mount,routes});
})();
