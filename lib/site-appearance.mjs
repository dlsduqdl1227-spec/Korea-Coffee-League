export const SITE_ICON_DEFAULT='/assets/kcl-tab-icon.svg';
export const SITE_ICON_KEY='appearance.site-icon.v1';
const COPY_PREFIX='appearance.site-copy.v1:';
const COPY_SCOPES=new Set(['home','KBC','KTCC','MOC','MOB','KCR','IKRC','KCAC']);
const PNG_MAX_BYTES=24*1024;
const PNG_SIGNATURE=[137,80,78,71,13,10,26,10];
const CONFLICT={success:false,code:'APPEARANCE_CHANGED',message:'다른 관리자가 이 설정을 변경했습니다. 다시 열어 최신 상태를 확인해주세요.'};

export function siteCopyScope(value){
  if(typeof value!=='string')return '';
  const scope=value.toLowerCase()==='home'?'home':value.toUpperCase();
  return COPY_SCOPES.has(scope)?scope:'';
}

// The browser re-encodes uploads on a 64×64 canvas. Only a bounded, single
// PNG image is persisted or served; neither HTML nor user-supplied SVG is used.
export function decodeSiteIcon(value){
  return decodePng(value,64,PNG_MAX_BYTES);
}
function decodePng(value,sizePx,maxBytes){
  if(typeof value!=='string'||!value.length||value.length>Math.ceil(maxBytes/3)*4||
    value.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/.test(value))return null;
  let bytes;
  try{bytes=Uint8Array.from(atob(value),c=>c.charCodeAt(0));}catch{return null;}
  if(bytes.length<57||bytes.length>maxBytes||!PNG_SIGNATURE.every((n,i)=>bytes[i]===n))return null;
  const view=new DataView(bytes.buffer);
  if(view.getUint32(8)!==13||view.getUint32(12)!==0x49484452||view.getUint32(16)!==sizePx||view.getUint32(20)!==sizePx)return null;
  let pixels=false;
  for(let i=33;i+12<=bytes.length;){
    const size=view.getUint32(i),type=view.getUint32(i+4),end=i+size+12;
    if(end>bytes.length||type===0x49484452||type===0x6163544c||type===0x6663544c||type===0x66644154)return null;
    if(type===0x49444154&&size>0)pixels=true;
    if(type===0x49454e44)return size===0&&end===bytes.length&&pixels?bytes:null;
    i=end;
  }
  return null;
}

async function loadSetting(db,key){
  const row=await db.prepare('SELECT setting_value FROM system_settings WHERE setting_key=?').bind(key).first();
  const raw=row?.setting_value??null;
  let data=null;
  try{data=raw?JSON.parse(raw):null;}catch{}
  const revision=/^[a-f0-9-]{36}$/.test(data?.revision||'')?data.revision:raw===null?'':'invalid';
  return {raw,data,revision};
}

async function replaceSetting(db,key,previous,value,actorName){
  let statement;
  if(value===null){
    if(previous.raw===null)return true;
    statement=db.prepare('DELETE FROM system_settings WHERE setting_key=? AND setting_value=?').bind(key,previous.raw);
  }else{
    const row=JSON.stringify(value),stamp=new Date().toISOString();
    statement=previous.raw===null
      ?db.prepare('INSERT OR IGNORE INTO system_settings(setting_key,setting_value,updated_at,updated_by) VALUES(?,?,?,?)').bind(key,row,stamp,actorName)
      :db.prepare('UPDATE system_settings SET setting_value=?,updated_at=?,updated_by=? WHERE setting_key=? AND setting_value=?').bind(row,stamp,actorName,key,previous.raw);
  }
  return (await statement.run()).meta?.changes===1;
}

function iconMeta(setting){
  const custom=setting.raw!==null;
  return {custom,revision:setting.revision,href:custom?'/api/site-icon?v='+setting.revision:SITE_ICON_DEFAULT};
}
export async function siteIconSettings(db){return iconMeta(await loadSetting(db,SITE_ICON_KEY));}
export async function readSiteIcon(db){
  const setting=await loadSetting(db,SITE_ICON_KEY);
  return {bytes:decodeSiteIcon(setting.data?.png),revision:setting.revision};
}
export async function changeSiteIcon(db,input,actorName){
  const deleting=input?.remove===true;
  if(!deleting&&!decodeSiteIcon(input?.png))return {success:false,message:'이미지를 읽을 수 없습니다. PNG, JPG 또는 WebP 파일을 다시 선택해주세요.'};
  const setting=await loadSetting(db,SITE_ICON_KEY);
  if(setting.revision!==input?.revision)return CONFLICT;
  const value=deleting?null:{revision:crypto.randomUUID(),png:input.png};
  if(!await replaceSetting(db,SITE_ICON_KEY,setting,value,actorName))return CONFLICT;
  return {success:true,icon:iconMeta({raw:value,revision:value?.revision||''})};
}

function displayText(value,max){
  if(typeof value!=='string')return null;
  const clean=value.replace(/[\u0000-\u001f\u007f]+/g,' ').trim();
  return clean.length<=max?clean:null;
}
const HOME_LIMITS=new Map(Object.entries({
  brand:56,judge:16,debrief:16,signup:16,admin:16,install:28,guide:32,privacy:32,usage:32,copyright:100,introLogo:0
}));
for(const code of ['KBC','KTCC','MOC','MOB','KCR','KCAC']){
  HOME_LIMITS.set(code+'Name',48);
  HOME_LIMITS.set(code+'English',72);
  HOME_LIMITS.set(code+'Logo',0);
}
function cleanHome(fields){
  if(!fields||typeof fields!=='object'||Array.isArray(fields))return null;
  const result={};
  for(const [key,raw] of Object.entries(fields)){
    if(!HOME_LIMITS.has(key))return null;
    const limit=HOME_LIMITS.get(key);
    const value=limit?displayText(raw,limit):(key==='introLogo'?decodePng(raw,256,280*1024):decodeSiteIcon(raw))&&raw;
    if(!value)return null;
    result[key]=value;
  }
  return result;
}
function copyMeta(setting){
  const {title,description,home}=setting.data||{};
  return {revision:setting.revision,title:displayText(title,56)||'',description:displayText(description,140)||'',...(home?{home}:{})};
}
export async function readSiteCopy(db,scope){
  return copyMeta(await loadSetting(db,COPY_PREFIX+scope));
}
export async function changeSiteCopy(db,input,actorName){
  const scope=siteCopyScope(input?.target),title=displayText(input?.title,56),description=displayText(input?.description,140);
  if(!scope||title===null||description===null)return {success:false,message:'수정할 화면, 제목(56자), 안내(140자)를 확인해주세요.'};
  const key=COPY_PREFIX+scope,setting=await loadSetting(db,key);
  if(setting.revision!==input?.revision)return CONFLICT;
  // The inline editor and the older title form share one optimistic revision.
  const fields=scope==='home'&&input.home!==undefined?cleanHome(input.home):setting.data?.home||{};
  if(!fields)return {success:false,message:'홈 문구 길이와 로고 이미지 형식을 확인해주세요.'};
  const overrides=Object.keys(fields).length?{home:fields}:null;
  const value=title||description||overrides?{revision:crypto.randomUUID(),title,description,...overrides}:null;
  if(!await replaceSetting(db,key,setting,value,actorName))return CONFLICT;
  return {success:true,copy:copyMeta({data:value,revision:value?.revision||''})};
}
