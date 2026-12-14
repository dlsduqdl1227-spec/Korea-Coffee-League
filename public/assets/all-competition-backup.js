(function(){
  'use strict';
  if(window.KCLBackup)return;
  var active=false;
  var link=document.createElement('link');link.rel='stylesheet';link.href='/assets/all-competition-backup.css?v=348';document.head.appendChild(link);
  function rpc(action,args){return new Promise(function(resolve,reject){google.script.run.withSuccessHandler(function(result){if(!result?.success)reject(new Error(result?.message||'백업 요청을 완료하지 못했습니다.'));else resolve(result);}).withFailureHandler(reject)[action].apply(null,args||[]);});}
  async function download(options){
    if(active)throw new Error('전체 대회 백업이 이미 진행 중입니다.');
    active=true;
    var start=document.getElementById('all-backup-start'),cancel=document.getElementById('all-backup-cancel'),progress=document.getElementById('all-backup-progress'),checkbox=document.getElementById('all-backup-excel'),cancelled=false,backup=null,entries=[],totalBytes=0;
    start.disabled=true;checkbox.disabled=true;cancel.hidden=false;cancel.onclick=function(){cancelled=true;cancel.disabled=true;progress.textContent='현재 요청이 끝나는 대로 수집을 취소합니다. 기존 평가 기록은 변경되지 않습니다.';};
    function check(){if(cancelled)throw new Error('BACKUP_CANCELLED');}
    function show(message){progress.textContent=message;}
    try{
      var zip=await import('/assets/backup-zip.js?v=319');
      show('전체 대회 백업 범위를 확인합니다…');backup=await rpc('beginAllCompetitionBackup',[options.actor]);check();
      var counts={},files=[],readTimes=[];
      async function add(name,data){check();var entry=await zip.prepareZipEntry(name,data);totalBytes+=entry.size;if(totalBytes>512*1024*1024)throw new Error('자료가 512MB를 초과해 웹 백업을 중단했습니다. Cloudflare D1 원본 내보내기를 이용해주세요. 기존 기록은 변경되지 않았습니다.');entries.push(entry);files.push({name:entry.name,size:entry.size,sha256:entry.sha256});await new Promise(function(resolve){setTimeout(resolve,0);});}
      for(var dataset of backup.datasets){
        var cursor=0,page=0,count=0,done=false;
        do{
          check();show('원본 자료 수집 · '+dataset.key+'\n'+count.toLocaleString('ko-KR')+' / '+dataset.count.toLocaleString('ko-KR')+'건');
          var result=await rpc('getAllCompetitionBackupPage',[{backupId:backup.backupId,dataset:dataset.key,after:cursor},options.actor]);check();
          if(!result.done&&result.nextCursor<=cursor)throw new Error('백업 페이지가 진행되지 않아 중단했습니다. 다시 시도해주세요.');
          await add('_data/'+dataset.key+'/part-'+String(++page).padStart(4,'0')+'.json',JSON.stringify({schemaVersion:1,dataset:dataset.key,table:dataset.table,readAt:result.readAt,rows:result.rows},null,2));
          count+=result.rows.length;cursor=result.nextCursor;done=result.done;readTimes.push(result.readAt);
        }while(!done);
        counts[dataset.key]=count;
        if(count!==dataset.count)throw new Error('수집 도중 자료 수가 바뀌었습니다. 수정 작업이 끝난 후 전체 백업을 다시 시작해주세요.');
      }
      if(checkbox.checked){
        var ready=await new Promise(function(resolve){options.ensureXlsx(resolve);});if(!ready||!window.XLSX)throw new Error('엑셀 구성요소를 불러오지 못했습니다. 엑셀 포함을 해제한 뒤 원본 자료 백업을 다시 시도할 수 있습니다.');
        for(var i=0;i<backup.competitionCodes.length;i++){
          check();var code=backup.competitionCodes[i];show('대회별 조회용 엑셀 구성 · '+code+' ('+(i+1)+' / '+backup.competitionCodes.length+')');
          var report=await rpc('getScoreBackupReport',[code,options.actor]);check();
          var workbook=options.buildWorkbook(report),bytes=XLSX.write(workbook,{bookType:'xlsx',type:'array',compression:true});
          await add(code+'/'+code+'_점수검수백업.xlsx',new Uint8Array(bytes));workbook=null;report=null;bytes=null;
        }
      }
      check();show('파일 무결성과 수집 범위를 확인합니다…');
      await add('백업안내.txt','KCL 전체 대회 운영자료 백업\n\n_data 폴더의 JSON은 선수·운영자·점수·설정과 보조 운영기록입니다. 예선/본선/결선 및 검수상태와 관계없이 보존합니다. DB에 들어 있는 사진·서명은 원본 JSON에 포함합니다. 외부 URL 파일과 서버 시크릿, 로그인 세션, 인증 앱 키·복구 코드는 포함하지 않습니다.\n\n이 파일은 조회 시점별로 수집한 운영자료이며 DB 전체 시점 복구를 대체하지 않습니다. 수정 중인 자료는 서로 다른 시점일 수 있습니다. 원본 DB 복구는 Cloudflare D1 Time Travel과 별도 자산 백업을 사용해야 합니다. 복구는 운영 DB가 아닌 격리 환경에서 먼저 검증해주세요.\n\n파일별 SHA-256과 테이블 범위는 manifest.json을 확인하세요. scripts/verify-operational-backup.mjs로 오프라인 무결성 검증이 가능합니다. 개인정보가 포함되므로 승인된 저장소에 보관하고 선수·심사위원에게 전체 파일을 공유하지 마세요.');
      var manifest={format:'KCL_OPERATIONAL_BACKUP',schemaVersion:1,createdAt:backup.createdAt,collectedThrough:readTimes[readTimes.length-1]||backup.createdAt,competitionCodes:backup.competitionCodes,snapshotPolicy:backup.snapshotPolicy,datasets:backup.datasets,counts,excluded:backup.excluded,attachments:backup.attachments,files:files.slice()};
      var manifestEntry=await zip.prepareZipEntry('manifest.json',JSON.stringify(manifest,null,2));entries.push(manifestEntry);
      var blob=zip.createStoredZip(entries);check();await rpc('finishAllCompetitionBackup',[{backupId:backup.backupId,counts},options.actor]);check();
      var stamp=new Date().toLocaleString('sv-SE',{timeZone:'Asia/Seoul',hour12:false}).replace(/[-: ]/g,'');
      options.deliver(blob,'KCL_ALL_COMPETITIONS_운영자료백업_'+stamp+'.zip');
      show('7개 대회 백업 ZIP을 준비했습니다. 다운로드하거나 저장/열기 버튼으로 안전한 곳에 보관해주세요.\n인증 키·로그인 세션과 외부 파일 원본은 포함되지 않습니다.');
      return {success:true};
    }catch(error){
      if(backup)try{await rpc('cancelAllCompetitionBackup',[{backupId:backup.backupId},options.actor]);}catch{}
      if(error.message==='BACKUP_CANCELLED'){show('자료 수집을 취소했습니다. 부분 백업 파일은 내려받지 않았으며 기존 기록은 그대로입니다.');return {cancelled:true};}
      show('백업을 완료하지 못했습니다. 부분 파일은 정상 백업으로 내려받지 않습니다.\n'+(error.message||'연결 상태를 확인해주세요.'));throw error;
    }finally{active=false;entries=[];start.disabled=false;checkbox.disabled=false;cancel.hidden=true;cancel.disabled=false;cancel.onclick=null;}
  }
  window.KCLBackup={download:download};
})();
