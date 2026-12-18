// Images stay in the open dialog, never in a draft, filename or public asset.
'use strict';
window.KCACArtwork=function({make,simple,btn,rpc,auth,e,error,alertBox,bar}){
  const cup=number=>String(number)+'번 컵';
  const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));
  const get=(round,id,number,revision,actor=auth())=>rpc('getKcacArtwork',{round,id,number,revision},actor);
  async function encode(file){
    if(!file||!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>25*1024*1024)
      throw new Error('25MB 이하 JPG, PNG 또는 WebP 사진을 선택해주세요.');
    const src=new Image(),url=URL.createObjectURL(file);
    try{
      src.src=url;
      await src.decode();
      const canvas=document.createElement('canvas'),g=canvas.getContext('2d',{alpha:false});
      for(const edge of [1920,1600,1280,960]){
        const scale=Math.min(1,edge/Math.max(src.naturalWidth,src.naturalHeight));
        canvas.width=Math.round(src.naturalWidth*scale);canvas.height=Math.round(src.naturalHeight*scale);
        if(Math.min(canvas.width,canvas.height)<32)break;
        g.fillStyle='#fff';g.fillRect(0,0,canvas.width,canvas.height);
        g.drawImage(src,0,0,canvas.width,canvas.height);
        for(const quality of [.93,.85,.76]){
          const data=canvas.toDataURL('image/jpeg',quality);
          if(data.startsWith('data:image/jpeg;base64,')&&data.length<=800000)return data;
        }
      }
    }catch{}finally{URL.revokeObjectURL(url);}
    throw new Error('사진을 변환하지 못했습니다. 다른 사진을 선택해주세요.');
  }
  function viewer(number,src,state={}){
    const box=make('작품 확대');
    box.classList.add('kc-view');
    box.innerHTML=bar(e(cup(number)),'완료')+
      '<div class="kc-canvas"><div class="kc-paper"><img alt="심사 작품" draggable="false"><div class="kc-cross" hidden><span></span></div></div></div>'+
      '<div class="kc-controls"><div>'+btn('out','−')+'<output>1×</output>'+btn('in','+')+btn('lines','중심선')+btn('reset','초기화')+'</div>'+
      '<p aria-live="polite"></p></div>';
    const frame=box.querySelector('.kc-canvas'),paper=box.querySelector('.kc-paper'),image=box.querySelector('img');
    const guide=box.querySelector('.kc-cross'),button=k=>box.querySelector('[data-action="'+k+'"]');
    const line=button('lines');
    button('in').setAttribute('aria-label','확대');button('out').setAttribute('aria-label','축소');
    const reset=()=>Object.assign(state,{zoom:1,x:0,y:0,cx:.5,cy:.5,lines:false});
    if(!state.zoom)reset();
    let width,height,left,top;
    function draw(){
      if(!image.naturalWidth||!frame.clientWidth||!frame.clientHeight)return;
      const w=frame.clientWidth,h=frame.clientHeight;
      const fit=Math.min(w/image.naturalWidth,h/image.naturalHeight)*state.zoom;
      width=image.naturalWidth*fit;height=image.naturalHeight*fit;
      const bound=(d,box)=>Math.max(0,(d-box)/2);
      state.x=clamp(state.x,-bound(width,w),bound(width,w));
      state.y=clamp(state.y,-bound(height,h),bound(height,h));
      left=(w-width)/2+state.x;top=(h-height)/2+state.y;
      Object.assign(paper.style,{width:width+'px',height:height+'px',transform:'translate('+left+'px,'+top+'px)'});
      guide.hidden=!state.lines;
      guide.style.setProperty('--cx',100*state.cx+'%');
      guide.style.setProperty('--cy',100*state.cy+'%');
      line.setAttribute('aria-pressed',String(state.lines));
      button('out').disabled=state.zoom<=1;button('in').disabled=state.zoom>=6;
      box.querySelector('output').textContent=Number(state.zoom.toFixed(1))+'×';
      const tip=state.lines?'잔 중심을 탭하거나 십자선을 끌어 맞추세요.':'두 손가락으로 확대하고 한 손가락으로 이동하세요.';
      const note=box.querySelector('p');
      if(note.textContent!==tip)note.textContent=tip;
    }
    const touches=new Map();
    const point=ev=>{
      const {left,top}=frame.getBoundingClientRect();
      return {x:ev.clientX-left,y:ev.clientY-top};
    };
    let initial;
    function start(allowLine){
      if(!touches.size){initial=null;return;}
      const [a,b]=touches.values();
      initial={a,b,x:state.x,y:state.y,zoom:state.zoom,moved:false,allowLine,
        drag:allowLine&&state.lines&&!b&&Math.hypot(a.x-left-state.cx*width,a.y-top-state.cy*height)<30};
    }
    function place(p){
      state.cx=clamp((p.x-left)/width,0,1);state.cy=clamp((p.y-top)/height,0,1);draw();
    }
    frame.onpointerdown=ev=>{
      if(!width||touches.size>=2)return;
      frame.setPointerCapture(ev.pointerId);
      touches.set(ev.pointerId,point(ev));start(touches.size===1);
    };
    frame.onpointermove=ev=>{
      if(!touches.has(ev.pointerId))return;
      const p=point(ev);
      touches.set(ev.pointerId,p);
      const [a,b]=touches.values(),s=initial;
      if(b){
        const zoom=state.zoom=clamp(s.zoom*Math.hypot(a.x-b.x,a.y-b.y)/Math.max(1,Math.hypot(s.a.x-s.b.x,s.a.y-s.b.y)),1,6);
        const dx=frame.clientWidth/2,dy=frame.clientHeight/2;
        state.x=(a.x+b.x)/2-dx-((s.a.x+s.b.x)/2-dx-s.x)*zoom/s.zoom;
        state.y=(a.y+b.y)/2-dy-((s.a.y+s.b.y)/2-dy-s.y)*zoom/s.zoom;
      }else{
        if(Math.hypot(a.x-s.a.x,a.y-s.a.y)>5)s.moved=true;
        if(s.drag){place(p);return;}
        state.x=s.x+a.x-s.a.x;state.y=s.y+a.y-s.a.y;
      }
      draw();
    };
    frame.onpointerup=frame.onpointercancel=frame.onlostpointercapture=ev=>{
      if(!touches.delete(ev.pointerId))return;
      if(!touches.size&&ev.type==='pointerup'&&state.lines&&initial.allowLine&&!initial.moved){
        const p=point(ev);
        if(p.x>=left&&p.x<=left+width&&p.y>=top&&p.y<=top+height)place(p);
      }
      start(false);
    };
    box.onkeydown=ev=>{
      const d={ArrowUp:[0,-1],ArrowDown:[0,1],ArrowRight:[1,0],ArrowLeft:[-1,0]}[ev.key];
      if(!state.lines||!width||!d)return;
      ev.preventDefault();
      place({x:left+state.cx*width+d[0],y:top+state.cy*height+d[1]});
    };
    box.onclick=ev=>{
      const action=ev.target.closest('button')?.dataset.action;
      if(action==='close')box.close();
      if(action==='lines')state.lines=!state.lines;
      if(action==='reset')reset();
      if(action==='in'||action==='out'){
        const z=state.zoom;
        state.zoom=clamp(z+(action==='in'?.5:-.5),1,6);
        state.x*=state.zoom/z;state.y*=state.zoom/z;
      }
      draw();
    };
    const observer=new ResizeObserver(draw);
    observer.observe(frame);box.addEventListener('close',()=>observer.disconnect());
    image.onload=draw;image.src=src;
  }
  async function manage(){
    const [box,body]=simple('선수 사진');
    const token=auth().judgeToken;
    let round='예선',ticket=0,players=[],missing=false;
    body.innerHTML='<div class="kc-pair"><button data-round="예선">예선</button><button data-round="결선">결선</button></div>'+
      '<div class="kc-search"><input type="search" aria-label="선수 찾기" placeholder="컵번호 또는 이름">'+btn('missing','미등록')+'</div>'+
      '<p role="status"></p><div class="kc-list"></div>';
    const search=body.querySelector('input'),list=body.querySelector('.kc-list'),status=body.querySelector('p');
    function draw(){
      const term=search.value.trim().toLowerCase();
      status.textContent='사진 등록 '+players.filter(p=>p.revision).length+' / '+players.length+'명';
      list.innerHTML=players.map((p,i)=>{
        if(missing&&p.revision||term&&!(p.number+' '+p.name).toLowerCase().includes(term))return '';
        return '<button class="kc-person" data-i="'+i+'" '+(p.locked&&!p.revision?'disabled':'')+'>'+
          '<span><strong>'+e(cup(p.number))+' · '+e(p.name)+'</strong><small>'+e(p.affiliation||'무소속')+'</small></span>'+
          '<b>'+(p.locked?(p.revision?'보기':'미등록 · 마감'):p.revision?'등록됨':'등록')+'</b></button>';
      }).join('')||'<p>'+(players.length?'조건에 맞는 선수가 없습니다.':'명단·권한에서 '+round+' 컵번호를 먼저 배정해주세요.')+'</p>';
    }
    async function load(r){
      const serial=++ticket;
      round=r;
      for(const b of body.querySelectorAll('[data-round]'))b.setAttribute('aria-pressed',String(b.dataset.round===r));
      players=[];list.replaceChildren();status.textContent='명단을 확인하는 중…';
      try{
        const result=await rpc('getKcacArtworkList',{round:r},auth());
        if(!box.open||ticket!==serial||token!==auth().judgeToken)return;
        players=result.list;draw();
      }catch(ex){if(ticket===serial)status.textContent=ex.message;}
    }
    search.oninput=draw;
    body.onclick=ev=>{
      const b=ev.target.closest('button');if(!b)return;
      if(b.dataset.round){search.value='';load(b.dataset.round);}
      else if(b.dataset.action==='missing'){missing=!missing;b.setAttribute('aria-pressed',String(missing));draw();}
      else if(b.dataset.i)edit(players[Number(b.dataset.i)]);
    };
    function edit(p){
      const [sheet,area]=simple(e(round+' · '+cup(p.number)));
      const {id,number,revision,version,locked}=p;
      let pending='',busy=false,current='',sequence=0;
      area.innerHTML='<h2>'+e(p.name)+'</h2><p>'+e(p.affiliation||'무소속')+'</p>'+
        '<button class="kc-sample" data-action="show" disabled>'+(revision?'사진을 불러오는 중…':'사진 미등록')+'</button>'+
        (locked?'<p>평가가 제출되어 사진을 변경할 수 없습니다.</p>':
        '<input type="file" hidden accept="image/jpeg,image/png,image/webp">'+btn('choose',revision?'새 사진 선택':'사진 선택')+
        '<label class="kc-check"><input type="checkbox">선수·컵번호가 맞고 사진에 이름, 얼굴, 소속 등 식별 정보가 없습니다.</label>'+
        '<p>첫 평가 제출 후에는 교체하거나 삭제할 수 없습니다.</p>')+alertBox;
      const show=area.querySelector('.kc-sample'),file=area.querySelector('[type=file]'),check=area.querySelector('[type=checkbox]');
      const foot=document.createElement('footer');
      if(!locked){
        foot.innerHTML='<div>'+(revision?btn('remove','삭제'):'')+btn('save','사진 저장','primary')+'</div>';
        sheet.append(foot);
      }
      const save=foot.querySelector('[data-action=save]');
      const update=()=>{if(save)save.disabled=busy||!pending||!check.checked;};
      function display(source){
        current=source;show.disabled=false;
        const image=new Image();image.alt='선택한 작품 확대';image.src=source;
        show.replaceChildren(image);
      }
      if(revision)get(round,id,number,revision).then(result=>{
        if(sheet.open&&!sequence&&token===auth().judgeToken)display(result.image);
      }).catch(ex=>{if(!sequence){show.textContent='사진 확인 필요';error(sheet,ex.message);}});
      update();
      show.onclick=()=>viewer(number,current);
      if(locked)return;
      check.onchange=update;
      area.querySelector('[data-action=choose]').onclick=()=>file.click();
      file.onchange=async()=>{
        const chosen=file.files[0];if(!chosen)return;
        const seq=++sequence;
        check.checked=false;pending='';update();file.value='';
        show.disabled=true;show.textContent='사진을 준비하는 중…';error(sheet,'');
        try{
          const data=await encode(chosen);
          if(seq!==sequence||!sheet.open)return;
          display(data);pending=data;check.checked=false;update();
        }catch(ex){
          if(seq!==sequence)return;
          show.textContent='사진을 다시 선택해주세요.';error(sheet,ex.message);
        }
      };
      sheet.oncancel=ev=>{if(busy)ev.preventDefault();};
      foot.onclick=async ev=>{
        const action=ev.target.closest('button')?.dataset.action;
        if(busy||!action||token!==auth().judgeToken)return;
        const remove=action==='remove';
        if(!remove&&(!pending||!check.checked))return;
        if(revision&&!confirm(round+' · '+cup(number)+' · '+p.name+' 사진을 '+(remove?'삭제':'교체')+'할까요?'))return;
        busy=true;sheet.inert=true;update();
        try{
          const result=await rpc('saveKcacArtwork',{round,id,number,revision,version,...(remove?{remove}:{image:pending})},auth());
          p.revision=result.revision;
          sheet.close();draw();status.textContent=cup(number)+' · '+result.message+' '+status.textContent;
        }catch(ex){busy=false;sheet.inert=false;update();error(sheet,ex.message);}
      };
    }
    await load(round);
  }
  return {cup,get,viewer,manage};
};
