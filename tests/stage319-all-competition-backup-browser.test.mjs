import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import XLSX from 'xlsx';
import {createAllDebriefFixture} from './helpers/all-debrief-fixture.mjs';
import {createBrowserFixture,inspectPage} from './helpers/browser-fixture.mjs';
import {auditTextContrast} from './helpers/contrast-audit.mjs';
import {verifyOperationalBackup} from '../lib/operational-backup.mjs';
import {readStoredZip} from '../public/assets/backup-zip.js';

const snapshot=api=>JSON.stringify(['competitions','operators','participants','scores'].map(table=>api.db.prepare('SELECT * FROM '+table+' ORDER BY id').all()));
async function openAdmin(qa,api,width=1440){
  const page=await qa.page(width,1100);
  await page.addInitScript(actor=>{localStorage.setItem('kclAdminActor',JSON.stringify(actor));localStorage.setItem('kclAssessmentSession',JSON.stringify({judgeToken:actor.judgeToken}));},api.actor);
  await page.goto(qa.origin+'/assessment/?admin=1#all-backup');
  await page.locator('#pAdmin.active').waitFor();
  await page.locator('#all-backup-start').waitFor();
  assert.equal(await page.locator('#admin-tab-planning').getAttribute('aria-pressed'),'true');
  assert.equal(await page.locator('#admin-section-run').isVisible(),false);
  await page.waitForFunction(()=>document.getElementById('all-backup-start').getBoundingClientRect().bottom<=innerHeight);
  return page;
}

test('one download contains all original records plus seven readable Excel workbooks, without altering any competition',async()=>{
  const api=await createAllDebriefFixture();let reports=0,inFlight=0,maxInFlight=0;
  const qa=await createBrowserFixture({pagesHeaders:true,apiHandler:async(body,options)=>{
    if(body.action==='getScoreBackupReport'){reports++;inFlight++;maxInFlight=Math.max(maxInFlight,inFlight);try{return await api.handle(body,options);}finally{inFlight--;}}
    return api.handle(body,options);
  }});
  try{
    const row=api.db.prepare("SELECT id,payload_json FROM scores WHERE competition_code='KCAC' ORDER BY id LIMIT 1").get(),payload=JSON.parse(row.payload_json);
    payload.rows[0].extraFields.종합코멘트='=SUM(1,2) / QA 원문 유지';api.db.prepare('UPDATE scores SET payload_json=? WHERE id=?').run(JSON.stringify(payload),row.id);
    const before=snapshot(api),page=await openAdmin(qa,api);
    for(const width of [320,390,768,1440]){await page.setViewportSize({width,height:1100});assert.equal((await inspectPage(page)).pageOverflow,false);assert.deepEqual(await auditTextContrast(page,'#all-backup'),[]);}
    const downloading=page.waitForEvent('download');await page.locator('#all-backup-start').click();
    const download=await downloading;assert.match(download.suggestedFilename(),/^KCL_ALL_COMPETITIONS_.*\.zip$/);
    const bytes=fs.readFileSync(await download.path()),verified=await verifyOperationalBackup(bytes),entries=readStoredZip(bytes);
    assert.equal(verified.verified,true);assert.equal(verified.rows.scores.length,api.db.prepare('SELECT COUNT(*) n FROM scores').get().n);
    assert.equal(reports,7);assert.equal(maxInFlight,1,'spread work across sequential requests instead of a single giant Worker job');
    for(const code of verified.manifest.competitionCodes){const wb=XLSX.read(entries.get(code+'/'+code+'_점수검수백업.xlsx'),{type:'array'});assert.ok(wb.SheetNames.length>0);for(const sheet of Object.values(wb.Sheets))for(const cell of Object.values(sheet))if(cell&&typeof cell==='object')assert.equal(cell.f,undefined,'authored text is never executed as an Excel formula');}
    await page.waitForFunction(()=>!document.getElementById('all-backup-start').disabled);assert.match(await page.locator('#all-backup-progress').innerText(),/ZIP을 준비/);
    assert.deepEqual(page.qaErrors,[]);assert.deepEqual(page.qaMissing,[]);assert.equal(snapshot(api),before);
    fs.mkdirSync('tmp/stage319-qa',{recursive:true});await page.locator('#all-backup').screenshot({path:'tmp/stage319-qa/all-backup.png'});await page.close();
  }finally{await qa.close();api.close();}
});

test('mobile file delivery, failed page reads and cancellation never publish an incomplete backup',async()=>{
  const api=await createAllDebriefFixture();let mode='normal',downloads=0,releaseRead=null;
  const qa=await createBrowserFixture({apiHandler:async(body,options)=>{
    if(body.action==='getAllCompetitionBackupPage'&&mode==='fail')return Response.json({success:false,message:'QA 중단된 수집'});
    if(body.action==='getAllCompetitionBackupPage'&&mode==='hold')await new Promise(resolve=>{releaseRead=resolve;});
    return api.handle(body,options);
  }});
  try{
    const before=snapshot(api),page=await openAdmin(qa,api,390);page.on('download',()=>downloads++);
    await page.locator('#all-backup-excel').uncheck();await page.locator('#all-backup-start').click();await page.locator('#fileDeliveryModal.active').waitFor();
    assert.equal(downloads,0,'mobile offers an explicit save/open action');assert.match(await page.locator('#file-delivery-download').getAttribute('download'),/\.zip$/);
    const mobile=await page.evaluate(async()=>Array.from(new Uint8Array(await _preparedFileDelivery.blob.arrayBuffer())));assert.equal((await verifyOperationalBackup(new Uint8Array(mobile))).verified,true);
    await page.evaluate(()=>closeFileDelivery_());await page.waitForFunction(()=>!document.getElementById('all-backup-start').disabled);
    mode='fail';await page.locator('#all-backup-start').click();await page.waitForFunction(()=>document.getElementById('all-backup-progress').textContent.includes('QA 중단된 수집'));assert.equal(await page.locator('#all-backup-start').isEnabled(),true);
    assert.equal(await page.locator('#fileDeliveryModal.active').count(),0);assert.equal(downloads,0);
    mode='hold';await page.locator('#all-backup-start').click();await page.waitForFunction(()=>document.getElementById('all-backup-progress').textContent.includes('원본 자료 수집'));await page.locator('#all-backup-cancel').click();
    // Wait for our synthetic request to arrive, not a production network request.
    for(let i=0;!releaseRead&&i<100;i++)await new Promise(resolve=>setTimeout(resolve,10));assert.ok(releaseRead);mode='normal';releaseRead();
    await page.waitForFunction(()=>document.getElementById('all-backup-progress').textContent.includes('수집을 취소했습니다'));
    assert.equal(await page.locator('#all-backup-start').isEnabled(),true);assert.equal(downloads,0);assert.equal(snapshot(api),before);assert.deepEqual(page.qaErrors,[]);await page.close();
  }finally{if(releaseRead)releaseRead();await qa.close();api.close();}
});
