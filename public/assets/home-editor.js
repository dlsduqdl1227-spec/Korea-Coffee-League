// Loaded only for a remembered operator or an explicit edit link. The server
// checks the current session separately on entering edit mode and publishing.
async function adminRpc(action,values={}){
  let actor;
  try{
    actor=JSON.parse(localStorage.getItem('kclAssessmentSession')||'null');
    if(!actor?.judgeToken)actor=JSON.parse(localStorage.getItem('kclAdminActor')||'null');
  }catch{}
  if(!actor?.judgeToken)throw Error('운영센터에서 관리자로 로그인해주세요.');
  const response=await fetch('/api/rpc',{
    method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({action,args:[{...values,target:'home',inline:true},{judgeToken:actor.judgeToken}]}),
    signal:AbortSignal.timeout(20000)
  });
  const data=await response.json();
  if(!response.ok||!data.success||!data.copy)throw Error(data.message||'관리자 권한을 확인해주세요.');
  return data.copy;
}

async function logo(file,size){
  if(!file||file.size>5*1024*1024||!/^image\/(png|jpeg|webp)$/.test(file.type))throw Error('5MB 이하 PNG, JPG, WebP 파일을 선택해주세요.');
  const img=new Image(),url=URL.createObjectURL(file);
  try{
    img.src=url;
    await img.decode();
    const canvas=document.createElement('canvas');
    canvas.width=canvas.height=size;
    const scale=size/Math.max(img.naturalWidth,img.naturalHeight);
    const w=img.naturalWidth*scale,h=img.naturalHeight*scale;
    const ctx=canvas.getContext('2d');
    ctx.imageSmoothingQuality='high';
    ctx.drawImage(img,(size-w)/2,(size-h)/2,w,h);
    return canvas.toDataURL('image/png').split(',')[1];
  }catch{throw Error('이미지를 열 수 없습니다. 다른 파일을 선택해주세요.');}
  finally{URL.revokeObjectURL(url);}
}

export async function mount({fields,render,valuesFor,requested,setEditing}){
  const shell=document.querySelector('.home-shell');
  const note=document.createElement('div');
  note.setAttribute('role','status');
  const explain=error=>error.name==='Error'?error.message:'연결 상태를 확인한 뒤 다시 시도해주세요.';
  let copy;
  try{copy=await adminRpc('getSiteAppearance');}
  catch(error){
    if(requested){note.textContent=explain(error);shell.prepend(note);}
    return;
  }
  const style=document.createElement('link');
  style.rel='stylesheet';style.href='/assets/home-editor.css?v=377';document.head.append(style);
  const launch=document.createElement('button');
  launch.className='home-edit-launch';launch.type='button';launch.textContent='홈 편집';
  shell.prepend(launch);
  const panel=document.createElement('aside');
  panel.id='home-editor';panel.hidden=true;
  panel.innerHTML='<div><strong>홈 편집</strong><button type="button" data-exit>취소</button><button type="button" data-save>저장</button></div>';
  panel.append(note);
  const introButton=document.createElement('button');
  introButton.type='button';introButton.id='home-intro-edit';
  introButton.append(fields.get('introLogo').el,'시작 로고');
  introButton.hidden=true;shell.prepend(introButton);
  const dialog=document.createElement('dialog');
  dialog.id='home-field-dialog';
  dialog.setAttribute('aria-labelledby','home-field-label');
  dialog.innerHTML='<form><label id="home-field-label" for="home-field-input"></label>'+
    '<img width="80" height="80" alt="로고 미리보기" hidden>'+
    '<input id="home-field-input" required autocomplete="off"><p role="status"></p>'+
    '<div><button type="button" data-reset>기본값</button><button type="button" data-close>취소</button><button type="submit">적용</button></div></form>';
  document.body.append(panel,dialog);
  const save=panel.querySelector('[data-save]'),exit=panel.querySelector('[data-exit]');
  const input=dialog.querySelector('input'),sample=dialog.querySelector('img'),info=dialog.querySelector('p');
  const apply=dialog.querySelector('[type=submit]');
  const install=document.getElementById('home-install-button');
  const controls=new Map();
  for(const [key,field] of fields){
    const target=field.el.closest('a,button')||field.el;
    controls.set(target,key);
  }
  let draft,current,chosen,active=false,saving=false,installHidden,upload=0;
  function changed(){
    const saved=valuesFor(copy);
    return [...fields.keys()].some(key=>draft[key]!==saved[key]);
  }
  function paint(){
    render(draft);save.disabled=!changed();
    note.textContent=save.disabled?'바꿀 문구나 로고를 누르세요.':'미리보기 · 저장하면 홈에 공개됩니다.';
  }
  function edit(key){
    if(saving)return;
    current=key;
    const field=fields.get(key);
    chosen=draft[key];
    dialog.querySelector('label').textContent=field.label;
    input.type=field.image?'file':'text';
    input.value='';input.required=!field.image;
    sample.hidden=!field.image;
    if(field.image){
      input.accept='image/png,image/jpeg,image/webp';
      sample.src=field.el.src;info.textContent='PNG · JPG · WebP / 최대 5MB';
    }else{
      input.maxLength=field.limit;input.value=field.el.textContent;
      info.textContent='최대 '+field.limit+'자';
    }
    apply.disabled=false;
    dialog.showModal();input.focus();
    if(!field.image)input.select();
  }
  input.addEventListener('change',async()=>{
    if(input.type!=='file'||!input.files.length)return;
    const ticket=++upload;
    apply.disabled=true;info.textContent='로고 확인 중…';
    try{
      const encoded=await logo(input.files[0],current==='introLogo'?256:64);
      if(ticket!==upload)return;
      chosen=encoded;sample.src='data:image/png;base64,'+encoded;
      info.textContent='';apply.disabled=false;
    }catch(error){if(ticket===upload)info.textContent=explain(error);}
  });
  dialog.querySelector('[data-reset]').onclick=()=>{
    upload++;chosen=undefined;
    const field=fields.get(current);
    if(field.image){input.value='';sample.src=field.original;}
    else input.value=field.original;
    info.textContent='기본값으로 되돌립니다.';apply.disabled=false;
  };
  dialog.querySelector('[data-close]').onclick=()=>dialog.close();
  dialog.onclose=()=>{upload++;};
  dialog.querySelector('form').onsubmit=event=>{
    event.preventDefault();
    const field=fields.get(current),value=field.image?chosen:input.value.trim();
    if(!field.image&&!value){info.textContent='문구를 입력해주세요.';return;}
    if(!value||value===field.original)delete draft[current];
    else draft[current]=value;
    dialog.close();paint();
  };

  function intercept(event){
    if(!active)return;
    if(event.type==='keydown'&&!['Enter',' '].includes(event.key))return;
    const target=event.target.closest('[data-home-edit]');
    if(!controls.has(target))return;
    event.preventDefault();event.stopImmediatePropagation();edit(controls.get(target));
  }
  shell.addEventListener('click',intercept,true);
  shell.addEventListener('keydown',intercept,true);
  window.addEventListener('beforeunload',event=>{
    if(active&&changed()){event.preventDefault();event.returnValue='';}
  });
  function toggle(on){
    active=on;setEditing(on);
    panel.hidden=!on;launch.hidden=on;
    introButton.hidden=!on;
    if(on)installHidden=install.hidden;
    install.hidden=on?false:installHidden;
    for(const [target,key] of controls){
      if(on)target.dataset.homeEdit=key;
      else delete target.dataset.homeEdit;
      if(target.matches('button,a'))continue;
      if(on){
        target.tabIndex=0;target.setAttribute('role','button');
        target.setAttribute('aria-label',fields.get(key).label+' 편집');
      }else for(const attr of ['tabindex','role','aria-label'])target.removeAttribute(attr);
    }
    if(on){draft=valuesFor(copy);paint();}
    else{
      render(valuesFor(copy));
      const url=new URL(location.href);
      url.searchParams.delete('edit');
      history.replaceState(history.state,'',url);
    }
  }
  launch.onclick=async()=>{
    launch.disabled=true;
    try{copy=await adminRpc('getSiteAppearance');toggle(true);}
    catch(error){launch.textContent=explain(error);}
    finally{launch.disabled=false;}
  };
  exit.onclick=()=>{if(!changed()||confirm('저장하지 않은 변경을 취소할까요?'))toggle(false);};
  save.onclick=async()=>{
    if(saving||!changed())return;
    saving=exit.disabled=save.disabled=true;note.textContent='저장 중…';
    const {title='',...home}=draft;
    try{
      copy=await adminRpc('saveSiteCopy',{revision:copy.revision,title,description:copy.description,home});
      toggle(false);launch.textContent='저장 완료 · 홈 편집';
    }catch(error){note.textContent=explain(error);}
    finally{saving=exit.disabled=save.disabled=false;}
  };
  if(requested)toggle(true);
}
