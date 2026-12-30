(() => {
  'use strict';
  const button=document.getElementById('home-install-button');
  const guide=document.getElementById('home-install-guide');
  const status=document.getElementById('home-install-status');
  if(!button||!guide||!status)return;
  const ua=navigator.userAgent||'';
  const ios=/iPhone|iPad|iPod/i.test(ua)||navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1;
  const android=/Android/i.test(ua);
  const desktop=!ios&&!android;
  if(desktop){
    document.getElementById('home-install-label').textContent='KCL 앱 설치';
    document.getElementById('home-install-title').textContent='KCL 앱 설치';
    document.getElementById('home-install-device').textContent='설치하면 KCL 평가를 독립 창으로 열 수 있습니다.';
  }
  if(window.isSecureContext&&'serviceWorker' in navigator){
    navigator.serviceWorker.register('/kcl-install-sw.js').catch(()=>{});
  }
  const standalone=matchMedia('(display-mode: standalone)');
  let pending=null,installed=standalone.matches||navigator.standalone===true;
  const sync=()=>{button.hidden=installed;};
  function markInstalled() {
    installed=true;pending=null;sync();
    if(guide.open)guide.close();
    status.textContent=desktop?'설치한 KCL 앱을 열 수 있습니다.':'홈 화면에서 KCL 심사를 열 수 있습니다.';status.hidden=false;
  }
  function showGuide() {
    const steps=ios
      ? ['Safari의 공유 버튼을 누르세요.','목록에서 ‘홈 화면에 추가’를 선택하세요.','‘웹 앱으로 열기’가 보이면 켠 뒤 ‘추가’를 누르세요.']
      : android ? ['Chrome 또는 삼성 인터넷에서 이 페이지를 여세요.','브라우저 메뉴(⋮ 또는 ☰)에서 ‘앱 설치’ 또는 ‘홈 화면에 추가’를 선택하세요.','확인하면 홈 화면에 KCL 심사 아이콘이 생깁니다.']
      : /Edg\//.test(ua) ? ['Edge 주소창의 설치 아이콘 또는 메뉴의 ‘앱’을 여세요.','‘이 사이트를 앱으로 설치’를 선택하세요.','설치 후 바탕 화면 바로가기나 작업 표시줄 고정을 선택할 수 있습니다.']
      : /Macintosh/.test(ua)&&/Safari\//.test(ua)&&!/Chrome\//.test(ua) ? ['Safari의 파일 메뉴에서 ‘Dock에 추가’를 선택하세요.','Dock의 KCL 아이콘으로 평가 창을 여세요.']
      : ['Chrome 또는 Microsoft Edge에서 이 주소를 여세요.','Chrome 주소창의 설치 아이콘이나 ‘전송, 저장 및 공유’ 메뉴에서 설치를 선택하세요.','Windows에서는 시작 메뉴에서 KCL을 찾아 실행하거나 작업 표시줄에 고정할 수 있습니다.'];
    const items=steps.map(step=>{const item=document.createElement('li');item.textContent=step;return item;});
    document.getElementById('home-install-steps').replaceChildren(...items);
    if(!guide.open)guide.showModal();
  }
  window.addEventListener('beforeinstallprompt',event=>{
    if(ios||installed||typeof event.prompt!=='function')return;
    event.preventDefault();pending=event;sync();
  });
  window.addEventListener('appinstalled',markInstalled);
  standalone.addEventListener?.('change',event=>{
    if(event.matches)markInstalled();
  });
  button.addEventListener('click',async()=>{
    if(installed)return;
    if(!pending){showGuide();return;}
    const event=pending;pending=null;button.disabled=true;
    try{
      const prompted=await event.prompt();
      const choice=prompted?.outcome?prompted:await event.userChoice;
      if(choice?.outcome==='accepted')markInstalled();
    }catch{
      showGuide();
    }finally{
      button.disabled=false;sync();
    }
  });
  sync();
})();
