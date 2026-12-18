// One anonymous, normalized JPEG per KCAC entrant and stage. Not part of
// participants.extra_json, public config, scoring payloads or downloadable URLs.
const prefix=round=>'KCAC_2027_PHOTO:'+round+':';
export async function artworkKey(row,round,hash){
  // A different person reusing a number (or a recycled roster row) must not
  // inherit this picture. Schedule and order edits can follow the same entrant.
  const binding=await hash(JSON.stringify([row.id,row.created_at,row.name,row.phone,row.unique_no]));
  return prefix(round)+row.id+':'+binding;
}
export async function artworkIndex(db,round){
  const {results}=await db.prepare('SELECT setting_key,updated_at FROM system_settings WHERE setting_key GLOB ?')
    .bind(prefix(round)+'*').all();
  return new Map(results.map(row=>[row.setting_key,row.updated_at]));
}
const header='data:image/jpeg;base64,';
export function cleanArtwork(value){
  if(typeof value!=='string'||value.length>800000||!value.startsWith(header))return null;
  let raw;
  try{raw=atob(value.slice(header.length));}catch{return null;}
  const byte=i=>raw.charCodeAt(i),word=i=>byte(i)*256+byte(i+1);
  if(word(0)!==0xffd8)return null;
  let pos=2,frame=false,table=false,out=raw.slice(0,2);
  while(pos<raw.length){
    const start=pos;
    if(byte(pos++)!==255)return null;
    const marker=byte(pos++),size=word(pos);
    if(!(size>=2)||pos+size>raw.length)return null;
    pos+=size;
    // Only accept a single baseline scan produced by the upload canvas.
    // Remove APP metadata (including EXIF and thumbnails) and JPEG comments.
    if(marker>=224&&marker<=239||marker===254)continue;
    if(marker===192){
      if(frame||size<11||byte(start+4)!==8)return null;
      const w=word(start+7),h=word(start+5);
      if(Math.min(w,h)<32||Math.max(w,h)>2000)return null;
      frame=true;
    }else if(marker===219)table=true;
    else if(marker===218){
      if(!frame||!table||size<8)return null;
      for(let i=pos;i<raw.length;i++){
        if(byte(i)!==255)continue;
        const next=byte(++i);
        if(next===0||next>=208&&next<=215)continue;
        if(next!==217||i!==raw.length-1||i<=pos+1)return null;
        return header+btoa(out+raw.slice(start));
      }
      return null;
    }else if(marker!==196&&marker!==221)return null;
    out+=raw.slice(start,pos);
  }
  return null;
}

export const artChanged='사진 또는 배정이 바뀌었습니다. 목록을 새로고침한 뒤 해당 컵을 다시 확인해주세요.';
export async function saveArtwork(db,{key,round,row,unit,actor,input,now}){
  const image=input.remove===true?null:cleanArtwork(input.image);
  if(!image&&input.remove!==true)return {success:false,message:'사진을 읽을 수 없습니다. JPG·PNG·WebP 사진을 다시 선택해주세요.'};
  if(typeof input.revision!=='string')return {success:false,message:artChanged};
  const condition='EXISTS(SELECT 1 FROM participants WHERE competition_code=\'KCAC\' AND id=? AND updated_at IS ?) '+
    "AND COALESCE((SELECT updated_at FROM system_settings WHERE setting_key=?),'')=? "+
    "AND NOT EXISTS(SELECT 1 FROM scores WHERE competition_code='KCAC' AND round=? "+
    "AND (unit=? OR json_extract(payload_json,'$.kcac27.playerId')=?))";
  const args=[row.id,row.updated_at,key,input.revision,round,unit,row.id];
  const revision=now===input.revision?new Date(Date.parse(now)+1).toISOString():now;
  const result=image?await db.prepare('INSERT INTO system_settings(setting_key,setting_value,updated_at,updated_by) SELECT ?,?,?,? WHERE '+condition+
    ' ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,updated_at=excluded.updated_at,updated_by=excluded.updated_by')
    .bind(key,JSON.stringify({image}),revision,actor.name,...args).run()
    :await db.prepare('DELETE FROM system_settings WHERE setting_key=? AND '+condition).bind(key,...args).run();
  return result.meta.changes?{success:true,revision:image?revision:'',message:image?'사진을 저장했습니다.':'사진을 삭제했습니다.'}
    :{success:false,message:'이미 평가가 제출됐거나 사진·선수 정보가 변경되었습니다. 목록을 새로고침해주세요.'};
}
