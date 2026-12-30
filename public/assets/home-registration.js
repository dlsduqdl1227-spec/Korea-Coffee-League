(()=>{
  const panel=document.getElementById('home-registration');
  if(!panel)return;
  const title=panel.querySelector('strong'),date=panel.querySelector('span');
  const fmt=new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',month:'long',day:'numeric',weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  let timer,reading=false;
  async function refresh(){
    if(reading||document.hidden)return;
    clearTimeout(timer);reading=true;
    try{
      const response=await fetch('/api/registration',{cache:'no-store'});
      if(!response.ok)throw Error();
      const data=await response.json(),event=data.events?.[0];
      if(!event||!/^[a-z0-9-]+$/.test(event.slug))return;
      title.textContent=event.title;
      const slots=Object.entries(event.slots);
      const active=slots.filter(([,s])=>s.status==='open');
      const next=slots.filter(([,s])=>['scheduled','announced'].includes(s.status)&&s.start).sort((a,b)=>a[1].start-b[1].start)[0];
      date.textContent=active.length?active.map(([role])=>role==='judge'?'심사위원':'선수').join('·')+' 접수 중 · 신청하기':next?fmt.format(next[1].start)+' 접수 시작 (한국시간)':'대회별 접수 일정 보기';
      panel.href='https://monthlycoffee.co.kr/league/'+event.slug;
      timer=setTimeout(refresh,data.nextChange?Math.min(300000,Math.max(40,data.nextChange-data.serverNow)):300000);
    }catch{timer=setTimeout(refresh,15000);}
    finally{reading=false;}
  }
  document.addEventListener('visibilitychange',refresh);window.addEventListener('pageshow',event=>{if(event.persisted)void refresh();});void refresh();
})();
