/* Step navigation is presentation only. The original controls and submit
   handlers are kept in the DOM, including while another step is displayed. */
(function(){
  'use strict';
  const plans={
    evalKbc:{target:'kbc-num',submit:'button[onclick="kbcSubmit()"]',steps:[
      ['entry','참가자'],['service','서비스'],['espresso','에스프레소'],['signature','시그니처'],
      ['equipment','기물 운용'],['comment','코멘트'],['finish','시간·제출']]},
    evalMob:{target:'mob-num',submit:'#mob-submit-btn',steps:[
      ['entry','참가자'],['technical','테크니컬'],['brewing','브루잉 센서리'],
      ['signature','시그니처'],['comment','코멘트'],['time','시연시간'],['finish','제출 확인']]},
    evalKcac:{target:'kcac-num',submit:'#kcac-save-next-btn,#kcac-submit-dock button,#kcac-overall-comment-panel button[onclick="kcacSubmitAll()"]',steps:[
      ['entry','참가자'],['guide','사진·가이드'],['attributes','점수·태그'],['save','컵 저장'],['finish','코멘트·제출']]},
    evalMoc:{target:'moc-player-num',submit:'#moc-submit-btn',steps:[
      ['entry','참가자'],['session1','세션 1'],['session2','세션 2'],['answers','답안지 확인'],['finish','시간·제출']]},
    evalKtcc:{target:'ktcc-team-num',submit:'#ktcc-submit-btn',steps:[
      ['entry','평가 대상 팀'],['session1','세션 1'],['session2','세션 2'],['session3','세션 3'],['finish','시간·서명 제출']]}
  };
  const states=new WeakMap();
  const make=(tag,cls,text)=>{const el=document.createElement(tag);if(cls)el.className=cls;if(text)el.textContent=text;return el;};
  const makeButton=(cls,text)=>{const el=make('button',cls,text);el.type='button';return el;};
  const visibleByRole=(node,form)=>{
    for(let el=node;el&&el!==form;el=el.parentElement){
      if(el.hidden||el.style.display==='none'||el.classList.contains('hidden'))return false;
      if(!el.hasAttribute('data-eval-step-off')&&getComputedStyle(el).display==='none')return false;
    }
    return true;
  };
  const targetKey=state=>{
    const day=state.form.querySelector('#kbc-main-day')?.value||'';
    const jar=state.form.id==='evalKcac'?state.form.querySelector('[data-kcac-score]')?.dataset.kcacJarIndex:'';
    return [state.form.dataset.evaluationRound,day,state.target?.value,jar].join(':');
  };
  const stepsFor=state=>state.parts.filter(part=>part.nodes.some(node=>visibleByRole(node,state.form)));
  const unopened=state=>state.pages.filter(page=>!state.opened.has(page.key));
  const canUse=state=>state.form.classList.contains('active');
  const motion=window.matchMedia('(prefers-reduced-motion: reduce)');
  function animate(content,direction){
    content.scrollTop=0;
    if(!direction||motion.matches||!content.animate)return;
    content.getAnimations().filter(animation=>animation.id==='kcl-card').forEach(animation=>animation.cancel());
    content.animate([{transform:'translateX('+(direction>0?12:-12)+'%)',opacity:.4},{transform:'none',opacity:1}],
      {duration:185,easing:'cubic-bezier(.2,.75,.25,1)',id:'kcl-card'});
  }
  // Touch only, with generous axis/edge guards. Never consume the native gestures
  // used by scoring, a tag sheet, drawing, text selection or the browser back edge.
  function swipe(content,move){
    let start;
    content.addEventListener('touchstart',event=>{
      start=null;
      if(event.touches.length!==1||event.target.closest('input,select,textarea,button,label,a,canvas,video,details,[contenteditable],[role="slider"],.score-row-slider-wrap,.slider-wrap,.cup-nav'))return;
      if(event.target.closest('dialog')!==content.closest('dialog'))return;
      const {clientX:x,clientY:y,identifier:id}=event.touches[0];
      if(x>24&&x<innerWidth-24)start={x,y,id,scroll:content.scrollTop};
    },{passive:true});
    content.addEventListener('touchcancel',()=>{start=null;},{passive:true});
    content.addEventListener('touchend',event=>{
      const origin=start;start=null;
      if(!origin||event.touches.length||Math.abs(content.scrollTop-origin.scroll)>10||!window.getSelection()?.isCollapsed)return;
      const touch=event.changedTouches[0];if(!touch||touch.identifier!==origin.id)return;
      const dx=touch.clientX-origin.x,dy=touch.clientY-origin.y;
      if(Math.abs(dx)>=48&&Math.abs(dx)>Math.abs(dy)*1.8)move(dx<0?1:-1);
    },{passive:true});
  }
  function progress(track,index,count){
    track.hidden=!count;
    track.style.setProperty('--progress',((index+1)*100/(count||1))+'%');
  }
  function pagesFor(state){
    return state.available.flatMap(part=>{
      const rows=part.nodes.flatMap(node=>Array.from(node.querySelectorAll('.score-row')))
        .filter(row=>visibleByRole(row,state.form));
      return rows.length?rows.map((row,i)=>({part,row,key:part.key+':'+(row.id||i),i,count:rows.length})):
        [{part,key:part.key}];
    });
  }
  function announce(state,text){state.message.textContent=text||'';state.message.hidden=!text;}
  function closeList(state){
    state.list.hidden=true;
    state.toggle.setAttribute('aria-expanded','false');
  }
  const compactNames={brewing:'브루잉',finish:'제출',guide:'가이드',answers:'답안지'};
  // A mark means the judge has opened a page. Default slider values are not proof of scoring.
  function drawMap(state){
    const count=state.available.length;
    state.map.style.setProperty('--columns',count<=3?count+1:Math.ceil(count/2));
    state.map.toggleAttribute('data-side',count>=4&&count%2===0);
    for(const part of state.parts){
      const pages=state.pages.filter(page=>page.part===part);
      part.tab.hidden=!pages.length;
      if(!pages.length)continue;
      const selected=part===state.current.part;
      const seen=pages.filter(page=>state.opened.has(page.key)).length;
      const status=!seen?'미확인':(selected?'현재':'열어봄')+(pages.length>1?' '+seen+'/'+pages.length:'');
      part.tab.setAttribute('aria-label',part.title+' · '+status);
      if(selected)part.tab.setAttribute('aria-current','step');
      else part.tab.removeAttribute('aria-current');
      part.button.toggleAttribute('data-current',selected);
      part.status.textContent=status;
      part.marks.replaceChildren(...pages.map(page=>{
        const mark=make('i');
        mark.toggleAttribute('data-seen',state.opened.has(page.key));
        mark.toggleAttribute('data-current',page===state.current);
        return mark;
      }));
    }
  }
  function showList(state){
    for(const part of state.parts){
      const pages=state.pages.filter(page=>page.part===part);
      part.group.hidden=!pages.length;
      part.jumps.replaceChildren(...pages.filter(page=>page.count>1).map(page=>{
        const name=page.row.querySelector('.score-row-name')?.textContent.trim()||'항목 '+(page.i+1);
        const jump=makeButton('evaluation-page-jump',name);
        if(page===state.current)jump.setAttribute('aria-current','step');
        jump.dataset.seen=state.opened.has(page.key)?'열어봄':'미확인';
        jump.addEventListener('click',()=>{select(state,page);state.toggle.focus({preventScroll:true});});
        return jump;
      }));
    }
    state.list.hidden=false;
    state.toggle.setAttribute('aria-expanded','true');
    state.list.scrollTop=0;
    (state.list.querySelector('[aria-current=step]')||state.list.querySelector('[data-current]'))?.scrollIntoView({block:'nearest'});
  }
  function update(state,reset=false){
    const enabled=canUse(state);
    state.nav.hidden=!enabled;
    if(!enabled){delete state.form.dataset.evalView;state.footer.hidden=true;return;}
    state.form.dataset.evalView=state.all?'all':'steps';
    state.nav.dataset.view=state.form.dataset.evalView;
    const key=targetKey(state);
    if(reset||state.targetKey!==key){
      state.targetKey=key;state.current=null;state.opened.clear();
      if(!state.all)state.content.scrollTop=0;
      announce(state,'');
    }
    state.available=stepsFor(state);
    // The placard is the primary action, not a second route beside “next”.
    // Keep the same controls (and their draft handlers) in full-sheet view.
    if(state.placardActions){
      const host=state.all?state.entry:state.footer;
      if(state.placardActions.parentNode!==host)host.append(state.placardActions);
      if(state.all)state.placardActions.hidden=false;
    }
    if(state.all){state.footer.hidden=true;closeList(state);return;}
    const selectedBefore=state.current;
    state.pages=pagesFor(state);
    state.current=state.pages.find(page=>page.key===selectedBefore?.key)||state.pages[0];
    if(state.current)state.opened.add(state.current.key);
    for(const part of state.parts)for(const node of part.nodes)
      node.toggleAttribute('data-eval-step-off',part!==state.current?.part);
    for(const page of state.pages)page.row?.toggleAttribute('data-eval-step-off',page!==state.current);
    state.footer.hidden=!state.pages.length;
    const index=state.pages.indexOf(state.current);
    if(state.placardActions)state.placardActions.hidden=state.current?.part.key!=='entry';
    progress(state.track,index,state.pages.length);
    state.position.textContent=index<0?'':(index+1)+' / '+state.pages.length;
    state.title.textContent=state.current?.part.title||'평가 항목';
    state.detail.textContent=state.current?.count>1?(state.current.i+1)+'/'+state.current.count:'';
    state.previous.disabled=index<=0;
    const next=state.pages[index+1];
    state.next.disabled=index<0||(!next&&!submitButton(state));
    state.next.textContent=next?'다음':(unopened(state).length?'미확인 보기':'제출 확인');
    if(!next&&state.current?.part.key==='finish'&&state.form.querySelector('[data-ox-start]')){
      const original=state.form.querySelector(state.plan.submit);
      if(original?.disabled)state.next.textContent=original.textContent;
      else if(!unopened(state).length)state.next.textContent='확인 서명 후 제출';
    }
    if(state.current?.part.key==='save'&&!next&&!unopened(state).length)state.next.textContent='컵 저장 · 다음';
    drawMap(state);
    if(!state.list.hidden)showList(state);
    if(selectedBefore?.key!==state.current?.key)state.content.scrollTop=0;
  }
  function select(state,page){
    if(!page||!state.pages.includes(page))return;
    const direction=state.pages.indexOf(page)-state.pages.indexOf(state.current);
    state.current=page;closeList(state);
    announce(state,'');
    update(state);
    if(direction)animate(state.content,direction);
  }
  function submitButton(state){
    if(state.form.dataset.evalView==='steps'&&state.current?.part.key==='finish'&&state.form.id!=='evalKcac'){
      // The dock is the single visible action. Reuse the normal button handler
      // so it still respects locks, field checks and confirmation signatures.
      const btn=state.form.querySelector(state.plan.submit);
      if(btn&&!btn.disabled&&!btn.hidden&&btn.style.display!=='none'&&visibleByRole(btn.parentElement,state.form))return btn;
      return;
    }
    if(state.current?.part.key==='save')return state.form.querySelector('#kcac-save-next-btn:not(:disabled)');
    return Array.from(state.form.querySelectorAll(state.plan.submit)).find(button=>
      !button.disabled&&visibleByRole(button,state.form)&&button.getClientRects().length);
  }
  function firstUnopened(state){
    const missing=unopened(state);
    if(!missing.length)return false;
    select(state,missing[0]);
    announce(state,'제출 전에 아직 열지 않은 항목을 확인해주세요.');
    return true;
  }
  function changeView(state,all){
    state.all=all;
    // The one unsplit scroll view remains available whenever it is preferred.
    state.content.querySelectorAll('[data-eval-step-off]').forEach(node=>node.removeAttribute('data-eval-step-off'));
    update(state);
    if(all){
      const node=state.current?.row||state.current?.part.nodes.find(item=>visibleByRole(item,state.form));
      if(node)state.content.scrollTop=Math.max(0,state.content.scrollTop+node.getBoundingClientRect().top-state.content.getBoundingClientRect().top-10);
    }else state.content.scrollTop=0;
  }
  function prepareReferences(content){
    const references=content.querySelectorAll('#kbc-comment-reference,#mob-comment-reference,#kcac-comment-reference,.attr-card>.kcr-comment-reference');
    for(const ref of references){
      if(ref.previousElementSibling?.classList.contains('evaluation-ref-toggle'))continue;
      const toggle=makeButton('evaluation-ref-toggle','항목별 평가 보기');
      toggle.setAttribute('aria-expanded','false');
      toggle.onclick=()=>{
        const expand=toggle.getAttribute('aria-expanded')!=='true';
        toggle.setAttribute('aria-expanded',String(expand));
        toggle.textContent=expand?'항목별 평가 접기':'항목별 평가 보기';
      };
      ref.before(toggle);
    }
  }
  function build(form,plan){
    const content=form.querySelector('.eval-content');
    if(!content)return null;
    prepareReferences(content);
    const state={form,plan,content,target:document.getElementById(plan.target),opened:new Set(),available:[],parts:[],all:false};
    state.entry=content.querySelector('[data-eval-step="entry"]');
    state.placardActions=state.entry?.querySelector('.ox-actions');
    const nav=make('nav','evaluation-flow');nav.setAttribute('aria-label','단계별 평가');
    const map=make('div','evaluation-flow-map');
    const location=make('div','evaluation-flow-location');location.setAttribute('role','status');
    const position=make('span','evaluation-flow-position'),title=make('strong',null);
    const detail=make('span','evaluation-flow-detail'),track=make('div','evaluation-progress');
    location.append(title,detail,position,track);
    const toggle=makeButton('evaluation-flow-toggle','전체');
    toggle.setAttribute('aria-label','전체 항목 목록');
    const toSteps=makeButton('evaluation-flow-to-steps','단계별 보기');
    const list=make('div','evaluation-flow-list');list.id=form.id+'-flow-list';
    toggle.setAttribute('aria-controls',list.id);closeList({list,toggle});
    const message=make('p','evaluation-flow-message');message.setAttribute('role','status');message.hidden=true;
    map.append(toggle);
    nav.append(map,toSteps,list,message);
    const footer=make('nav','evaluation-flow-footer');footer.setAttribute('aria-label','이전·다음 평가 단계');
    const previous=makeButton('evaluation-flow-previous','이전'),next=makeButton('evaluation-flow-next','다음');
    footer.append(previous,location,next);
    Object.assign(state,{nav,map,list,toggle,position,title,message,footer,previous,next,detail,track});
    for(const [key,label] of plan.steps){
      const partTitle=form.id==='evalKbc' && key==='finish' && !window.canEditDisqualificationForCode_('KBC')?'제출 확인':label;
      const nodes=Array.from(content.querySelectorAll('[data-eval-step="'+key+'"]'));
      if(!nodes.length)continue;
      const button=makeButton('evaluation-flow-choice','');
      const status=make('small',null,'미확인');
      button.append(make('strong',null,partTitle),status);
      const group=make('div','evaluation-flow-group'),jumps=make('div','evaluation-flow-jumps');
      group.append(button,jumps);
      const tab=makeButton('evaluation-flow-tab',key==='entry'&&form.id==='evalKtcc'?'대상 팀':compactNames[key]||partTitle);
      const marks=make('span','evaluation-flow-marks');marks.setAttribute('aria-hidden','true');tab.append(marks);
      map.insertBefore(tab,toggle);
      const part={key,title:partTitle,nodes,button,status,group,jumps,tab,marks};
      function jump(){
        select(state,unopened(state).find(page=>page.part===part)||state.pages.find(page=>page.part===part));
      }
      tab.addEventListener('click',jump);
      button.addEventListener('click',()=>{jump();tab.focus({preventScroll:true});});
      state.parts.push(part);list.appendChild(group);
    }
    const toAll=makeButton('evaluation-flow-to-all','전체 평가표 보기');list.prepend(toAll);
    toAll.addEventListener('click',()=>changeView(state,true));
    toSteps.addEventListener('click',()=>changeView(state,false));
    toggle.addEventListener('click',()=>{
      if(list.hidden)showList(state);else closeList(state);
    });
    nav.addEventListener('keydown',event=>{
      if(event.key==='Escape'&&!list.hidden){closeList(state);toggle.focus({preventScroll:true});event.stopPropagation();}
    });
    form.addEventListener('pointerdown',event=>{if(!list.hidden&&!nav.contains(event.target))closeList(state);});
    const move=direction=>{
      if(!canUse(state)||state.all||!list.hidden)return;
      select(state,state.pages[state.pages.indexOf(state.current)+direction]);
    };
    swipe(content,move);
    previous.addEventListener('click',()=>move(-1));
    next.addEventListener('click',()=>{
      const part=state.pages[state.pages.indexOf(state.current)+1];
      if(part)select(state,part);
      else if(!firstUnopened(state))submitButton(state)?.click();
    });
    form.addEventListener('click',event=>{
      if(state.all||!canUse(state)||!event.target.closest?.(plan.submit))return;
      if(firstUnopened(state)){event.preventDefault();event.stopImmediatePropagation();}
    },true);
    const checkTarget=()=>{if(canUse(state)&&state.targetKey!==targetKey(state))update(state);};
    form.addEventListener('change',checkTarget);
    form.addEventListener('input',checkTarget);
    form.addEventListener('click',event=>{
      if(event.target.closest?.('#moc-target-nav,#ktcc-target-nav'))queueMicrotask(checkTarget);
    });
    form.insertBefore(nav,content);form.appendChild(footer);
    const observer=new MutationObserver(()=>{
      if(!canUse(state)||state.all)return;
      const visible=stepsFor(state);
      if(state.targetKey!==targetKey(state)||visible.length!==state.available.length||pagesFor(state).length!==state.pages.length||
        visible.some((part,index)=>part!==state.available[index]))update(state);
    });
    const guards=new Set();
    for(const part of state.parts)for(const node of part.nodes)
      for(let el=node;el&&el!==content;el=el.parentElement)guards.add(el);
    for(const guard of guards)observer.observe(guard,{attributes:true,attributeFilter:['class','style','hidden']});
    const signature=form.querySelector('#mob-tech-rows');
    if(signature)observer.observe(signature,{subtree:true,attributes:true,attributeFilter:['style']});
    const attrs=form.querySelector('#kcac-attrs');
    if(attrs)observer.observe(attrs,{childList:true});
    return state;
  }
  function cupControls(form){
    const tabs=form.querySelector('.sensory-attribute-switcher'),content=form.querySelector('.eval-content');
    const footer=make('nav','evaluation-flow-footer cup-step-footer');
    footer.setAttribute('aria-label','현재 컵의 평가 항목 이동');
    const prev=makeButton('evaluation-flow-previous','이전'),next=makeButton('evaluation-flow-next','다음');
    const status=make('div','cup-step-status'),label=make('span'),track=make('div','evaluation-progress');
    status.setAttribute('role','status');
    status.append(label,track);footer.append(prev,status,next);form.append(footer);
    const submit=content.querySelector('button[onclick="cuppingSubmitAll()"]');
    const originalSlot=submit&&document.createComment('desktop-submit');
    if(submit)submit.before(originalSlot);
    const tools=makeButton('cup-flow-tools','기준·설정');
    tools.setAttribute('aria-expanded','false');
    form.append(tools);
    function options(open){
      form.toggleAttribute('data-cup-tools',open);
      tools.setAttribute('aria-expanded',String(open));
      tools.textContent=open?'평가로':'기준·설정';
      content.scrollTop=0;
    }
    tools.onclick=()=>options(!form.hasAttribute('data-cup-tools'));
    form.addEventListener('click',event=>{
      if(form.hasAttribute('data-cup-tools')&&event.target.closest('.attr-tab,.cup-nav,.multi-cup-navigation,.kcr-current-cup'))options(false);
    },true);
    function prepareCard(){
      content.querySelector('.kcl-tag-launch')?.classList.add('cup-step-tags');
      prepareReferences(content);
    }
    new MutationObserver(prepareCard).observe(content,{childList:true,subtree:true});
    prepareCard();
    const buttons=()=>Array.from(tabs.querySelectorAll('.attr-tab'));
    let last=-1;
    function sync(reset=false){
      const all=buttons(),i=all.findIndex(btn=>btn.classList.contains('active'));
      footer.hidden=!canUse({form})||i<0;
      tools.hidden=footer.hidden;
      if(submit&&footer.hidden&&submit.parentNode===tabs)originalSlot.after(submit);
      if(submit&&!footer.hidden&&submit.parentNode!==tabs)tabs.append(submit);
      if(reset||footer.hidden)options(false);
      if(footer.hidden){last=-1;return;}
      all.forEach((button,index)=>{
        if(i===index)button.setAttribute('aria-current','step');
        else button.removeAttribute('aria-current');
      });
      if(i===last&&!reset)return;
      if(!reset&&last!==-1)animate(content,i-last);
      last=i;
      prev.disabled=i===0;next.disabled=i===all.length-1;
      label.textContent=all[i].textContent.trim()+' · '+(i+1)+'/'+all.length;
      progress(track,i,all.length);
    }
    function move(step){
      if(footer.hidden||!form.classList.contains('active'))return;
      if(form.hasAttribute('data-cup-tools'))options(false);
      const all=buttons(),i=all.findIndex(btn=>btn.classList.contains('active'));
      if(i>=0)all[i+step]?.click();
    }
    prev.onclick=()=>move(-1);next.onclick=()=>move(1);
    swipe(content,move);
    new MutationObserver(()=>sync()).observe(tabs,{childList:true,subtree:true,attributes:true,attributeFilter:['class']});
    return ()=>sync(true);
  }
  function install(form){
    if(form.querySelector('.sensory-attribute-switcher')){
      if(!states.has(form))states.set(form,cupControls(form));
      states.get(form)();return;
    }
    if(!plans[form.id])return;
    let state=states.get(form);
    if(!state){state=build(form,plans[form.id]);if(!state)return;states.set(form,state);}
    if(form.id==='evalKbc'){
      const last=state.parts.find(part=>part.key==='finish');
      if(last){
        last.title=window.canEditDisqualificationForCode_('KBC')?'시간·제출':'제출 확인';
        last.button.querySelector('strong').textContent=last.title;
        last.tab.firstChild.textContent=compactNames.finish||last.title;
      }
    }
    state.all=false;closeList(state);update(state,true);
  }
  function revealInput(node){
    const section=node?.closest('[data-eval-step]'),state=section&&states.get(section.closest('.eval-wrap'));
    if(state&&!state.all&&canUse(state)){
      update(state);select(state,state.pages.find(page=>page.row?page.row.contains(node):page.part.nodes.includes(section)));
    }
  }
  function completeSessions(form,answersDone=false){
    const state=states.get(form);
    if(!state||state.all||!canUse(state)){go(form,answersDone?'finish':'answers');return;}
    if(answersDone)state.opened.add('answers');
    for(const page of state.pages)if(/^session\d$/.test(page.key))state.opened.add(page.key);
    select(state,state.pages.find(page=>page.key==='finish'||(!answersDone&&page.key==='answers')));
  }
  function go(form,key,message){
    const state=states.get(form);
    if(state&&!state.all&&canUse(state)){
      update(state);
      select(state,state.pages.find(page=>page.key===key));
      if(message)announce(state,message);
    }else{
      form.querySelector('[data-eval-step="'+key+'"]')?.scrollIntoView({block:'start'});
      if(message)toast(message,true);
    }
  }
  window.KCLMobileScoreFlow=Object.freeze({install,revealInput,completeSessions,go,swipe});
})();
