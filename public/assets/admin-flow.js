// All three admin screens share the same step order and competition links.
(function(){
  'use strict';
  const root=document.documentElement, marker='kclOpsDestination';
  let clearTimer,deadline,placeholder;
  function reveal(){
    placeholder?.remove();placeholder=null;
    root.classList.remove('ops-arriving');
  }
  function finish(){
    clearTimeout(clearTimer);clearTimeout(deadline);
    root.classList.remove('ops-busy');
    reveal();
  }
  function begin(){
    finish();
    root.classList.add('ops-busy');
    deadline=setTimeout(finish,4500);
  }
  function ready(){
    if(!root.classList.contains('ops-busy'))return;
    reveal();
    clearTimeout(clearTimer);
    clearTimer=setTimeout(finish,340);
  }
  // Carry only the destination URL across the registry boundary, never account data or draft values.
  try{
    const next=JSON.parse(sessionStorage.getItem(marker)||'null');
    sessionStorage.removeItem(marker);
    if(next&&Date.now()-next.time<10000&&next.url===location.pathname+location.search){
      begin();root.classList.add('ops-arriving');
    }
  }catch{}
  window.addEventListener('pageshow',event=>{if(event.persisted)finish();});
  // Keep the same public heading, competition buttons and step bar during the
  // round trip to the registry. Never put a previous page's HTML in storage.
  function showFrame(nav,mode){
    const query=new URLSearchParams(location.search);
    const requested=query.get('step');
    const active=mode==='registry'?'registry':mode==='operations'&&requested==='run'?'run':'planning';
    const comp=KCLCompetitions.get(query.get(mode==='registry'?'comp':'competition'));
    if(!comp||!KCLCompetitions.isListed(comp))return;
    const frame=document.createElement('div');
    frame.className='ops-placeholder';
    frame.inert=true;
    const header=document.createElement('div');
    header.className='ops-header';header.textContent='‹ 운영센터';
    const context=document.createElement('section'),title=document.createElement('h2');
    context.className='ops-context';title.textContent='대회 운영';
    const picker=document.createElement('div');
    picker.className='kcl-competition-switch';
    renderPicker(picker,KCLCompetitions.all.filter(KCLCompetitions.isListed),comp.code,()=>{});
    const current=document.createElement('div'),name=document.createElement('strong'),status=document.createElement('span');
    current.className='ops-current';name.textContent=comp.label;status.textContent='불러오는 중…';
    current.append(name,status);context.append(title,picker,current);
    const bar=nav.cloneNode(true);
    bar.removeAttribute('aria-label');
    for(const el of bar.children){
      el.removeAttribute('id');el.classList.toggle('active',el.dataset.step===active);
      el.removeAttribute('data-step');
    }
    frame.append(header,context,bar);
    placeholder=frame;document.body.append(frame);
  }
  function navigate(event){
    if(event.defaultPrevented||event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
    const link=event.target.closest('a[data-step]');
    if(!link||link.origin!==location.origin)return;
    if(link.getAttribute('aria-current')==='page'){event.preventDefault();return;}
    begin();
    try{sessionStorage.setItem(marker,JSON.stringify({url:link.pathname+link.search,time:Date.now()}));}catch{}
  }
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
  const steps=[
    ['planning','대회 설정','대회명·일정·진출'],
    ['registry','명단·권한','선수 등록·심사 배정'],
    ['run','평가·결과','점수·순위·디브리핑']
  ];
  function routes(code){
    const value=encodeURIComponent(code||'');
    const ops='/assessment/?admin=1'+(value?'&competition='+value:'');
    return {
      home:'/admin/'+(value?'?competition='+value:''),
      registry:'/registry/'+(value?'?comp='+value:''),
      schedule:'/registry/?view=schedule'+(value?'&comp='+value:''),
      planning:ops+'&step=planning',config:ops+'&step=planning',run:ops+'&step=run',
      debrief:'/debriefing/?from=admin&preview=1'+(value?'&comp='+value:'')
    };
  }
  function mount(nav,mode,onStep){
    const overview=mode==='overview';
    nav.addEventListener('click',navigate);
    for(const [index,[key,label,hint]] of steps.entries()){
      const local=mode==='operations'&&key!=='registry';
      const item=document.createElement(local?'button':'a');
      item.dataset.step=key;
      if(local){
        item.id='admin-tab-'+key;item.type='button';
        item.setAttribute('aria-controls','admin-section-'+key);
        item.onclick=()=>{
          if(item.getAttribute('aria-pressed')==='true')return;
          begin();
          onStep(key);
          if(!document.querySelector('#admin-section-planning.active [data-planning-code]:not([hidden])[aria-busy=true]'))ready();
        };
      }else if(mode==='registry'&&key==='registry')item.setAttribute('aria-current','page');
      else if(mode==='schedule'&&key==='planning')item.setAttribute('aria-current','location');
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
    if(!overview&&root.classList.contains('ops-arriving'))showFrame(nav,mode);
    return code=>{
      const links=routes(code);
      for(const link of nav.querySelectorAll('a[data-step]'))link.href=links[link.dataset.step];
      if(root.classList.contains('ops-arriving')&&code&&mode!=='overview')ready();
      return links;
    };
  }
  window.KCLAdminFlow=Object.freeze({mount,routes,renderPicker,ready});
})();
