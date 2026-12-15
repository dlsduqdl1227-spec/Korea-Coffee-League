// Optional, live notice for the management review list. Never blocks a save.
(function () {
  'use strict';
  const heartbeatMs=22000,pollMs=8000,maxIdleMs=120000;
  let editor=null,watcher=null;
  const visible=()=>document.visibilityState!=='hidden'&&!window.KCLRolePreviewFrame;
  const token=()=>typeof _judge!=='undefined'&&_judge?.judgeToken||'';
  const scoreIds=items=>[...new Set(items.map(item=>Number(String(item.scoreRowId||item.rowIndex||'').split(/[:#.]/)[0])).filter(id=>Number.isSafeInteger(id)&&id>0))].sort((a,b)=>a-b);

  async function rpc(action,request,actor,keepalive=false) {
    try {
      const response=await fetch('/api/rpc',{method:'POST',credentials:'same-origin',cache:'no-store',keepalive,
        headers:{'Content-Type':'application/json'},body:JSON.stringify({action,args:[request,actor]}),
        signal:keepalive?undefined:globalThis.AbortSignal?.timeout?.(6000)});
      return response.ok?await response.json():null;
    } catch (_) {return null;}
  }
  function closeLease(session) {
    if(!session)return;
    clearTimeout(session.timer);
    const lease=session.lease;session.lease='';
    if(lease)void rpc('setReviewPresence',{...session.scope,action:'close',lease},session.actor,true);
  }
  async function touchEditor(session) {
    clearTimeout(session.timer);
    if(editor!==session||session.finished||!visible()||activePanelId_()!=='pReviewEdit'||Date.now()-session.activity>=maxIdleMs){closeLease(session);return;}
    const opening=!session.lease;
    if(opening)session.lease=crypto.randomUUID();
    const lease=session.lease;
    const result=await rpc('setReviewPresence',{...session.scope,action:opening?'open':'renew',lease,rows:session.rows},session.actor);
    if(editor!==session||session.lease!==lease)return;
    if(result?.success===false){closeLease(session);return;}
    if(result?.active===false)session.lease='';
    session.timer=setTimeout(()=>touchEditor(session),heartbeatMs);
  }
  function edit(item) {
    if(!item||!token()||!globalThis.crypto?.randomUUID||!canReviewEditAny_()||reviewIsCalibration_(item,_reviewState.code)||window.KCLRolePreviewFrame){closeLease(editor);editor=null;return;}
    const code=_reviewState.code,round=item.round||item['라운드']||'예선';
    const group=item.finalWorkflow?finalCorrectionItems_(item).filter(canCorrectFinalItem_):[item];
    const rows=scoreIds(group),actor={judgeToken:token(),reviewScope:reviewManageScopeForCode_(code)?'manage':'own'};
    if(!rows.length){closeLease(editor);editor=null;return;}
    const key=JSON.stringify([actor.judgeToken,actor.reviewScope,code,round,rows]);
    if(editor?.key===key)return;
    closeLease(editor);
    editor={key,scope:{competitionCode:code,round},rows,actor,activity:Date.now()};
    void touchEditor(editor);
  }
  function finish(item) {
    if(!editor||!editor.rows.includes(scoreIds([item])[0]))return;
    editor.finished=true;closeLease(editor);
  }
  function showBadge(badge,active) {
    const ids=badge.dataset.reviewPresenceIds.split(',');
    badge.hidden=!ids.some(id=>(active?.get(id)||0)>Date.now());
  }
  function paint() {
    const list=document.getElementById('review-list');
    list?.querySelectorAll('.review-presence-badge').forEach(badge=>showBadge(badge,watcher?.active));
  }
  function attach(row,items,code) {
    if(!reviewManageScopeForCode_(code)||_reviewState.calibrationOnly||items.every(item=>reviewIsCalibration_(item,code)))return;
    const ids=scoreIds(items),name=row.querySelector('.review-info-name');
    if(!ids.length||!name)return;
    const badge=document.createElement('span');badge.className='review-presence-badge';badge.hidden=true;
    badge.dataset.reviewPresenceIds=ids.join(',');badge.textContent='검수 중';
    name.append(badge);showBadge(badge,watcher?.active);
  }
  async function poll(session) {
    if(watcher!==session||!visible()||activePanelId_()!=='pReview')return;
    const now=Date.now(),result=await rpc('getActiveReviewPresence',session.scope,session.actor);
    if(watcher!==session||!visible()||activePanelId_()!=='pReview')return;
    if(result?.success&&Array.isArray(result.active))session.active=new Map(result.active.map(v=>[String(v.id),now+Math.max(0,Math.min(55000,Number(v.remainingMs)||0))]));
    if(result?.success===false)session.active.clear();
    paint();
    session.timer=setTimeout(()=>poll(session),pollMs);
  }
  function watch() {
    const code=_reviewState.code,round=_reviewState.adminReviewRound;
    if(!visible()||!token()||!round||!reviewManageScopeForCode_(code)||_reviewState.calibrationOnly){clearTimeout(watcher?.timer);watcher=null;paint();return;}
    if(watcher?.key===_reviewState.fetchKey){paint();return;}
    clearTimeout(watcher?.timer);
    watcher={key:_reviewState.fetchKey,scope:{competitionCode:code,round},actor:{judgeToken:token(),reviewScope:'manage'},active:new Map()};
    paint();void poll(watcher);
  }
  function panel(id) {
    if(id!=='pReviewEdit'){closeLease(editor);editor=null;}
    if(id==='pReview'){watch();return;}
    clearTimeout(watcher?.timer);watcher=null;
  }
  function noteInteraction(event) {
    if(!editor||!event.target.closest?.('#pReviewEdit.active'))return;
    if(editor.finished&&!event.target.closest('#review-edit-fields'))return;
    if(editor.finished&&event.target.closest('.review-eval-like-tab,.review-group-tabs'))return;
    editor.finished=false;editor.activity=Date.now();
    if(!editor.lease)void touchEditor(editor);
  }
  ['pointerdown','keydown','input','change'].forEach(event=>document.addEventListener(event,noteInteraction,true));
  document.addEventListener('visibilitychange',()=>{
    if(!visible()){closeLease(editor);clearTimeout(watcher?.timer);watcher=null;return;}
    if(activePanelId_()==='pReview')watch();
    if(editor&&!editor.finished){editor.activity=Date.now();void touchEditor(editor);}
  });
  window.addEventListener('pagehide',()=>{closeLease(editor);clearTimeout(watcher?.timer);watcher=null;});
  window.addEventListener('pageshow',event=>{if(!event.persisted)return;if(activePanelId_()==='pReview')watch();if(editor&&!editor.finished)void touchEditor(editor);});
  window.KCLReviewPresence={attach,edit,finish,panel};
})();
