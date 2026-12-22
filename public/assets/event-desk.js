(function(){
  'use strict';
  const el=(tag,text,cls)=>{
    const n=document.createElement(tag);
    if(text!=null)n.textContent=text;
    if(cls)n.className=cls;
    return n;
  };
  const btn=(text,fn,cls)=>{
    const b=el('button',text,cls);b.type='button';b.onclick=fn;return b;
  };
  const rpc=async(action,input,actor)=>{
    const out=await KCLAccount.rpc(action,[input,{judgeToken:actor.judgeToken}]);
    if(!out?.success)throw Error(out?.message||'조회하지 못했습니다. 다시 확인해주세요.');
    return out;
  };
  const get=async(code,round,actor)=>(await rpc('getEventDesk',{code,round},actor)).events[0];
  function sheet(title){
    const d=el('dialog',null,'ed-sheet'),bar=el('header'),body=el('div');
    d.setAttribute('aria-label',title);
    bar.append(el('strong',title),btn('닫기',()=>d.close()));
    d.append(bar,body);d.onclose=()=>d.remove();
    document.body.append(d);d.showModal();
    return {d,body};
  }
  function summary(s){
    if(!s.total)return '대상 없음';
    const parts=[];
    if(s.unknown)parts.push('인원 미설정 '+s.unknown+'건');
    if(s.missing)parts.push('미제출 '+s.missing+'건');
    if(s.waiting)parts.push('판정 대기 '+s.waiting+'건');
    if(s.excess)parts.push('인원 초과 '+s.excess+'건');
    if(s.pendingClock)parts.push('시간 선기록 '+s.pendingClock+'건');
    return parts.join(' · ')||'제출 완료';
  }
  function details(code,round,actor){
    const {d,body}=sheet(code+' · 제출 현황');
    let generation=0;
    async function load(r){
      const id=++generation;
      body.textContent='제출 내역 확인 중…';
      try{
        const s=await get(code,r,actor);
        if(!d.open||id!==generation)return;
        const tabs=el('div',null,'ed-tabs');
        for(const value of s.rounds)tabs.append(btn(value,()=>load(value),s.round===value?'ed-primary':''));
        const title=el('h3',s.complete+' / '+s.total+' 완료'),note=el('p',summary(s));
        body.replaceChildren(tabs,title,note);
        if(!s.fixed){
          const form=el('form'),alert=el('p'),fields=el('div',null,'ed-fields');
          function field(title,count,placeholder){
            const label=el('label',title),n=el('input');n.type='number';n.min=1;n.max=100;n.inputMode='numeric';
            n.value=count||'';n.placeholder=placeholder;label.append(n);fields.append(label);return n;
          }
          const count=field('한 대상당 심사 인원',s.count,'미설정');
          const stations=s.stations.map(x=>[x.id,field(x.label,x.count,'기본값')]);
          const save=btn('인원 저장',null,'ed-primary');save.type='submit';
          alert.setAttribute('role','status');
          form.append(fields,save,alert);body.append(form);
          form.onsubmit=async ev=>{
            ev.preventDefault();if(save.disabled)return;
            save.disabled=true;
            try{
              const byStation=Object.fromEntries(stations.map(([key,n])=>[key,Number(n.value)]));
              await rpc('saveEventTarget',{code,round:s.round,revision:s.revision,count:Number(count.value),byStation},actor);
              if(id===generation&&d.open){await load(s.round);refresh();}
            }catch(ex){alert.textContent=ex.message;save.disabled=false;}
          };
        }
        const list=el('ul'),toggle=el('input');toggle.type='checkbox';toggle.checked=s.total!==s.complete;
        const label=el('label','확인 필요한 대상만');label.prepend(toggle);
        const line=el('div',null,'ed-line');line.append(label,btn('새로고침',()=>load(s.round)));
        body.append(line,list);
        function draw(){
          list.replaceChildren();
          for(const u of s.units){
            if(toggle.checked&&u.expected&&u.expected===u.submitted&&!u.pending)continue;
            const station=s.stations.find(st=>st.id===u.station);
            const row=el('li'),detail=u.pending?'판정 대기':!u.expected?'인원 미설정':u.missing?u.missing+'건 미제출':u.submitted>u.expected?'초과':'완료';
            row.append(el('span',(station?station.label+' · ':'')+u.unit+'번'),el('b',u.submitted+' / '+(u.expected||'–')+' · '+detail));
            list.append(row);
          }
        }
        toggle.onchange=draw;draw();
      }catch(ex){body.replaceChildren(el('p',ex.message),btn('다시 확인',()=>load(r)));}
    }
    load(round);
  }
  function recheck(items,actor,update){
    const {round,recheck:info}=items[0];
    const {d,body}=sheet('KCR '+round+' · 재심사');
    const order=[],picks=el('div',null,'ed-fields'),preview=el('p'),status=el('p');
    const undo=btn('한 단계 취소',()=>{order.pop();draw();});
    const apply=btn('순위 확정',async()=>{
      if(!confirm(round+' 재심사 순위를 확정할까요?\n'+preview.textContent+'\n제출 점수는 바뀌지 않습니다.'))return;
      body.inert=true;
      try{
        await rpc('resolveKcrRecheck',{code:'KCR',round,signature:info.signature,revision:info.revision,order},actor);
        d.close();update();
      }catch(ex){body.inert=false;status.textContent=ex.message;}
    },'ed-primary');
    status.setAttribute('role','status');
    body.append(el('p',info.start+'위부터 재심사 결과 순서대로 컵을 선택하세요.'),picks,preview,undo,apply,status);
    function draw(){
      picks.replaceChildren();
      for(const i of items){
        const unit=String(i.unit),b=btn(unit+'번 컵',()=>{order.push(unit);draw();});
        b.disabled=order.includes(unit);picks.append(b);
      }
      preview.textContent=order.map((n,i)=>(info.start+i)+'위 '+n+'번').join(' → ');
      undo.disabled=!order.length;apply.disabled=order.length!==items.length;
    }
    draw();
  }
  function ranking(res,items,actor,update){
    const host=document.getElementById('rank-event-desk');
    host.replaceChildren();
    if(!actor?.judgeToken||!res.compCode||!window.KCLCompetitions?.isReady({code:res.compCode}))return;
    const code=res.compCode;
    host.append(btn('제출 현황 · 마감 점검',()=>details(code,res.selectedRound||'',actor)));
    const groups=new Map();
    for(const i of items)if(i.recheck&&code==='KCR'){
      if(!groups.has(i.recheck.signature))groups.set(i.recheck.signature,[]);
      groups.get(i.recheck.signature).push(i);
    }
    for(const group of groups.values()){
      const {round,recheck:r}=group[0];
      const title=round+' '+r.start+'~'+(r.start+r.count-1)+'위 · '+(r.pending?'재심사 대기':'재심사 결과 수정');
      host.append(btn(title,()=>recheck(group,actor,()=>{if(host.contains(document.activeElement)||document.getElementById('pRanking')?.classList.contains('active'))update();}),r.pending?'ed-primary':''));
    }
  }
  async function check(code,rounds,actor,days){
    const warnings=[];
    for(const round of rounds){
      const s=await get(code,round,actor);
      const relevant=days?s.units.filter(u=>days.includes(Number(s.stations.find(x=>x.id===u.station)?.day))):s.units;
      const gaps=relevant.filter(u=>!u.expected||u.submitted!==u.expected||u.pending);
      if(gaps.length)warnings.push(round+' · '+gaps.length+'개 대상 확인 필요'+(days?'':' ('+summary(s)+')'));
    }
    return !warnings.length||confirm(warnings.join('\n')+'\n제출 현황을 확인하셨나요? 그대로 진행할까요?');
  }
  const host=document.getElementById('admin-event-desk');
  let current=null,busy=false;
  async function refresh(){
    if(!host||!current||busy||document.hidden||!host.parentElement.getClientRects().length)return;
    const actor=current;busy=true;
    try{
      const result=await rpc('getEventDesk',{},actor);
      if(actor!==current)return;
      const line=el('div',null,'ed-line'),grid=el('div',null,'ed-grid');
      line.append(el('h2','대회별 제출 현황'),btn('새로고침',refresh));
      for(const s of result.events){
        const b=btn('',()=>details(s.code,s.round,actor));
        b.append(el('strong',s.code+' · '+s.round),el('span',(s.active?'평가 중':'닫힘')+' · 디브리핑 '+(s.published?'공개':'비공개')),
          el('b',s.complete+' / '+s.total),el('span',summary(s)));
        grid.append(b);
      }
      host.replaceChildren(line,grid,el('small',new Date().toLocaleTimeString('ko-KR')+' 기준 · 1분마다 확인'));
    }catch(ex){
      if(actor===current)host.replaceChildren(el('p',ex.message),btn('현황 다시 확인',refresh));
    }finally{busy=false;if(current!==actor)refresh();}
  }
  if(host){
    window.addEventListener('kcl:desk-ready',ev=>{current=ev.detail;host.replaceChildren();refresh();});
    document.addEventListener('visibilitychange',refresh);
    setInterval(refresh,60000);
  }
  window.KCLEventDesk={ranking,check,details};
})();
