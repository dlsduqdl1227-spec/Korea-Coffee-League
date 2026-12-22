(function(){
  'use strict';
  const revision=new URLSearchParams(location.search).get('appearance');
  function read(target){
    const url=new URL('/api/site-copy',location.origin);
    url.searchParams.set('target',target);
    if(/^[a-f0-9-]{36}$/.test(revision||''))url.searchParams.set('v',revision);
    return fetch(url,{credentials:'omit'}).then(response=>response.ok?response.json():null).catch(()=>null);
  }
  window.KCLSiteCopy=Object.freeze({read});
  const title=document.getElementById('home-title');
  if(!title)return;
  const fields=new Map();
  function add(key,selector,label,limit){
    const el=typeof selector==='string'?document.querySelector(selector):selector;
    if(!el)return;
    const image=el.tagName==='IMG';
    fields.set(key,{el,label,limit,image,original:image?el.getAttribute('src'):el.textContent});
  }
  add('brand','.home-welcome-brand','리그명',56);
  const intro=document.getElementById('kcl-home-splash-logo');
  const introPreview=new Image(42,42);
  introPreview.src=intro?.getAttribute('src')||'/assets/logos/kcl.svg';
  add('introLogo',introPreview,'시작 로고');
  add('title',title,'홈 제목',56);
  add('judge','.home-role-card:first-child strong','심사 메뉴',16);
  add('debrief','.home-role-card:nth-child(2) strong','디브리핑 메뉴',16);
  add('signup','.home-signup-link strong','가입 메뉴',16);
  add('admin','.home-admin-link strong','운영 메뉴',16);
  add('install','#home-install-label','설치 버튼',28);
  add('guide','#home-guide-title','대회 안내 제목',32);
  add('privacy','.home-legal a:first-child','개인정보 메뉴',32);
  add('usage','.home-legal a:last-child','이용 안내 메뉴',32);
  add('copyright','.home-legal small','저작권 문구',100);
  for(const item of document.querySelectorAll('.home-guide-item[data-guide]')){
    const key=item.dataset.guide;
    add(key+'Name',item.querySelector('h3'),key+' 대회명',48);
    add(key+'English',item.querySelector('p'),key+' 영문명',72);
    add(key+'Logo',item.querySelector('img'),key+' 로고');
  }
  function render(values){
    for(const [key,{el,original,image}] of fields){
      const value=values[key];
      if(image){
        const src=value?'data:image/png;base64,'+value:original;
        if(el.getAttribute('src')!==src)el.src=src;
        if(key==='introLogo'&&intro?.isConnected&&intro.getAttribute('src')!==src)intro.src=src;
      }else el.textContent=value||original;
    }
    document.title=(values.brand||fields.get('brand').original)+' · '+title.textContent;
  }
  function valuesFor(copy){return {...copy.home,title:copy.title||''};}
  let editing=false;
  function refresh(){
    read('home').then(copy=>{
      if(copy&&!editing)render(valuesFor(copy));
    }); // The built-in menu remains usable if this optional read fails.
  }
  refresh();
  const requested=new URLSearchParams(location.search).get('edit')==='home';
  let admin=false;
  try{admin=!!localStorage.getItem('kclAdminActor');}catch{}
  if(requested||admin)import('./home-editor.js?v=377').then(({mount})=>mount({
    fields,render,valuesFor,requested,setEditing:value=>{editing=value;}
  }));
  window.addEventListener('pageshow',event=>{if(event.persisted)refresh();});
})();
