(()=>{
  const panel=document.getElementById('home-registration');
  if(!panel)return;
  const title=panel.querySelector('strong'),date=panel.querySelector('span');
  const home=panel.href,defaultTitle=title.textContent,defaultDate=date.textContent;
  const dateFormat={timeZone:'Asia/Seoul',month:'long',day:'numeric',weekday:'short'};
  const day=new Intl.DateTimeFormat('ko-KR',dateFormat);
  const fmt=new Intl.DateTimeFormat('ko-KR',{...dateFormat,hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const names={player:'선수',judge:'심사위원'};
  const interval=300000;
  let timer,reading=false;
  function reset(message){
    title.textContent=defaultTitle;date.textContent=message;panel.href=home;
  }
  function show(event){
    const slots=Object.entries(event.slots||{}).filter(([role,slot])=>names[role]&&slot);
    const open=slots.filter(([,slot])=>slot.status==='open');
    const soon=status=>slots.filter(([,slot])=>slot.status===status&&Number.isFinite(slot.start)).sort((a,b)=>a[1].start-b[1].start);
    let label='대회별 접수 일정 보기';
    if(open.length)label=open.map(([role])=>names[role]).join('·')+' 접수 중 · 신청하기';
    else{
      const scheduled=soon('scheduled'),announced=soon('announced');
      if(scheduled.length){
        const first=scheduled[0][1].start;
        label=scheduled.filter(([,slot])=>slot.start===first).map(([role])=>names[role]).join('·')+' · '+fmt.format(first)+' 접수 시작 (한국시간)';
      }else if(announced.length)label=day.format(announced[0][1].start)+' 접수 예정일 (공지) · 접수 시각 미정';
    }
    title.textContent=event.title;date.textContent=label;panel.href=home+'/'+event.slug;
  }
  async function refresh(){
    if(reading||document.hidden)return;
    clearTimeout(timer);reading=true;let delay=interval;
    try{
      const response=await fetch('/api/registration',{cache:'no-store',signal:AbortSignal.timeout(10000)});
      if(!response.ok)throw Error();
      const data=await response.json();
      if(!Array.isArray(data.events))throw Error();
      const event=data.events.find(item=>item&&/^[a-z0-9][a-z0-9-]*$/.test(item.slug)&&item.title);
      if(event)show(event);else reset('현재 공개된 접수 일정이 없습니다.');
      if(Number.isFinite(data.nextChange)&&data.nextChange>data.serverNow)delay=Math.min(interval,Math.max(20,data.nextChange-data.serverNow));
    }catch{reset(defaultDate);delay=15000;}
    finally{reading=false;if(!document.hidden)timer=setTimeout(refresh,delay);}
  }
  document.addEventListener('visibilitychange',refresh);window.addEventListener('online',refresh);
  window.addEventListener('pageshow',event=>{if(event.persisted)void refresh();});void refresh();
})();
