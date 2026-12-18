import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRpcFixture} from './helpers/rpc-fixture.mjs';
import {cleanArtwork} from '../lib/kcac-artwork.mjs';

const jpg='data:image/jpeg;base64,';
const sample=readFileSync(new URL('../public/assets/kcac-prelim/p20-fast.jpeg',import.meta.url));
const jpeg=jpg+sample.toString('base64');
test('KCAC: only a normalized JPEG, no EXIF, author comments, URL or trailing bytes',()=>{
  const annotated=Buffer.concat([sample.subarray(0,2),Buffer.from([255,225,0,10]),Buffer.from('metadata'),
    Buffer.from([255,254,0,8]),Buffer.from('author'),sample.subarray(2)]);
  const safe=cleanArtwork(jpg+annotated.toString('base64'));
  assert.ok(safe);assert.equal(safe,cleanArtwork(jpeg));
  for(const bad of ['data:image/svg+xml,NOT-A-PHOTO','https://example.invalid/','',jpg+'AQ==',jpg+'A'.repeat(800000),
    jpg+Buffer.concat([sample,Buffer.from('unapproved')]).toString('base64')])assert.equal(cleanArtwork(bad),null);
});

test('KCAC: same system lead, scoped manager & judges, binding to a player, blind in both rounds, guarded submission',async t=>{
  const api=await createRpcFixture();
  t.after(()=>api.close());
  const {rpc,actor,db}=api;
  const deny=async(action,...args)=>{
    const r=await (await api.handle({action,args})).json();
    assert.equal(r.success,false,action);
    assert.doesNotMatch(JSON.stringify(r),/실명테스트|소속테스트|data:image|KCL-R[0-9]/);
  };
  const login=async(i,code,role,accountType='JUDGE')=>{
    const name='담당'+i,phone='010820000'+String(i).padStart(2,'0');
    await rpc('upsertOperatorAccount',{name,phone,access:code,role,accountType},actor);
    return rpc('judgeLogin',name,phone);
  };
  assert.deepEqual((await rpc('refreshAdminActor',actor)).actor.managedBlindCodes,['KCR','KCAC']);
  const lead=await login(21,'KCAC','운영팀장','TEAMLEAD');
  const other=await login(22,'KCR','운영팀장','TEAMLEAD');
  const judges=[];
  for(let i=0;i<10;i++)judges.push(await login(i,'KCAC',i<2?'헤드 심사위원':'패턴 심사위원'));
  const ids=judges.map(j=>j.operatorRows[0].rowIndex);
  const {revision}=await rpc('getKcacPanel2027',lead);
  await rpc('saveKcacPanel2027',{revision,heads:ids.slice(0,2),patterns:ids.slice(2),sensory:ids.slice(2,6)},lead);
  const round='예선',list=async(stage=round)=>(await rpc('getKcacArtworkList',{round:stage},lead)).list;
  for(let i=1;i<=2;i++)await rpc('upsertParticipant',{competitionCode:'KCAC',name:'실명테스트'+i,affiliation:'소속테스트',uniqueNo:String(i+50),prelimCupNo:String(i),finalCupNo:String(3-i)},actor);
  const [first,second]=await list();
  assert.equal(first.name,'실명테스트1');
  const record={round,id:first.id,number:first.number,version:first.version,revision:'',image:jpeg};
  for(const who of [other,judges[0],{...actor,judgeToken:judges[2].judgeToken},{}]){
    await deny('getKcacArtworkList',{round},who);await deny('saveKcacArtwork',record,who);
  }
  await deny('saveKcacArtwork',{...record,number:second.number},lead);
  await deny('saveKcacArtwork',{...record,version:'stale'},lead);
  await deny('saveKcacArtwork',{...record,image:'data:image/png;base64,AQ=='},lead);
  const saved=await rpc('saveKcacArtwork',record,actor);
  assert.ok(saved.revision);
  assert.equal((await list())[0].revision,saved.revision);
  assert.equal((await list('결선'))[1].revision,'');
  await deny('saveKcacArtwork',record,lead);
  const spec={round,id:first.id,number:first.number,revision:saved.revision};
  const scope={competitionCode:'KCAC',round,workflow:'kcac-live'};
  await deny('getPaperEntryParticipants',scope,other);
  await deny('getPaperEntryParticipants',scope,judges[2]);
  const cups=(await rpc('getPaperEntryParticipants',scope,lead)).participants;
  assert.doesNotMatch(JSON.stringify(cups),/실명테스트|소속테스트/);
  const assignment={...scope,participantKey:cups[0].key,operatorIds:[ids[2]]};
  await deny('createPaperEntrySessions',{...assignment,operatorIds:[ids[4]]},lead);
  const entry=(await rpc('createPaperEntrySessions',assignment,lead)).entries[0];
  const live={judgeToken:entry.token};
  assert.ok((await rpc('getKcacArtwork',spec,live)).image.startsWith(jpg));
  await deny('getKcacArtwork',{...spec,id:second.id,number:second.number},live);
  await deny('getKcacArtwork',spec,judges[4]);
  await deny('getKcacArtwork',{...spec,round:'결선'},judges[2]);
  for(const who of [lead,judges[2],judges[0]]){
    const photo=await rpc('getKcacArtwork',spec,who);
    assert.deepEqual(Object.keys(photo).sort(),['image','success']);
    assert.ok(photo.image.startsWith(jpg));
  }
  const mine=async()=>{
    const roster=await rpc('getParticipantAssignments','KCAC',judges[2]);
    assert.doesNotMatch(JSON.stringify(roster),/실명테스트|소속테스트|data:image/);
    return roster.assignments[0];
  };
  const a=await mine();assert.equal(a.photoRevision,saved.revision);
  assert.equal(a.display,'1번 컵 · A팀');
  await rpc('saveKcacArtwork',{...spec,version:first.version,remove:true},lead);
  await deny('getKcacArtwork',spec,judges[0]);
  const secondSave=await rpc('saveKcacArtwork',record,lead);
  const payload={competitionCode:'KCAC',judgeToken:judges[2].judgeToken,participantId:a.rowIndex,
    round,mode:'judge',photoRevision:a.photoRevision,rows:[{data:['1']}],
    kcac27:{team:a.team,seat:a.seat,order:a.order,scores:Object.fromEntries(globalThis.KCAC27Rules.fields.pattern.map(([k])=>[k,4]))}};
  await deny('submitScores',payload);
  await rpc('submitScores',{...payload,photoRevision:secondSave.revision});
  await deny('submitScores',{...payload,...live,photoRevision:secondSave.revision});
  assert.equal(db.prepare("SELECT COUNT(*) n FROM scores WHERE competition_code='KCAC'").get().n,1);
  await deny('saveKcacArtwork',{...record,revision:secondSave.revision,remove:true},actor);
  assert.equal((await list())[0].locked,true);
  assert.doesNotMatch(db.prepare("SELECT payload_json FROM scores WHERE competition_code='KCAC'").get().payload_json,/data:image|실명테스트|소속테스트/);
  await rpc('updateCompetitionAdminSettings',{code:'KCAC',currentRound:'결선',isActive:true},actor);
  await deny('getParticipantAssignments','KCAC',live);
  await deny('createPaperEntrySessions',assignment,lead);
  const b=await mine();
  assert.equal(b.rowIndex,second.id);
  assert.equal(b.number,'1');assert.equal(b.photoRevision,'');
  const archive=await rpc('beginAllCompetitionBackup',actor);
  const settings=await rpc('getAllCompetitionBackupPage',{backupId:archive.backupId,dataset:'operating_settings'},actor);
  assert.ok(settings.rows.some(r=>r.setting_key.startsWith('KCAC_2027_PHOTO:')));
  db.prepare("UPDATE participants SET name='새 명단' WHERE id=?").run(first.id);
  assert.equal((await list())[0].revision,'');
  await deny('getKcacArtwork',{...spec,revision:secondSave.revision},lead);
});
