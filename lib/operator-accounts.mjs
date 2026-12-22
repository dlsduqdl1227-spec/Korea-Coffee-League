import {scrypt, timingSafeEqual} from 'node:crypto';
import {Buffer} from 'node:buffer';

export const OPERATOR_ACCOUNT_ONLY = 'operator_account_password_only_v1';
export const OPERATOR_ACCOUNT_TABLE = `CREATE TABLE IF NOT EXISTS operator_accounts (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  phone TEXT NOT NULL UNIQUE,
  operator_name TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL CHECK(kind IN ('member','team','admin')),
  state TEXT NOT NULL CHECK(state IN ('pending','active')),
  password_hash TEXT NOT NULL,
  version TEXT NOT NULL,
  must_change INTEGER NOT NULL DEFAULT 0 CHECK(must_change IN (0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`;
const CHALLENGE = 'OPERATOR_ACCOUNT_SMS_V1';
const ACTION_LIST = [
  'getOperatorAccountMode', 'getOwnOperatorAccount', 'getOperatorAccountRequests',
  'submitOperatorSignup', 'requestOperatorAccountSms', 'completeOperatorAccountSms', 'loginOperatorAccount',
  'requestOperatorRecovery', 'completeOperatorRecovery',
  'approveOperatorAccountRequests', 'rejectOperatorAccountRequests', 'resetOperatorAccountPassword', 'changeOperatorAccountPassword',
  'activateOperatorAccountLogin','editOperatorLogin','deleteOperatorLogin'
];
export const OPERATOR_ACCOUNT_ACTIONS = Object.freeze(ACTION_LIST);
const clean = v => typeof v === 'string' ? v.trim() : '';
const iso = offset => new Date(Date.now() + (offset || 0)).toISOString();
const id = () => crypto.randomUUID().replaceAll('-', '');
const isId = value => /^[a-f0-9]{32}$/.test(clean(value));
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;
const MAX_BULK_APPROVAL = 500;
const passValid = value => typeof value === 'string' && [...value].length >= MIN_PASSWORD_LENGTH && value.length <= MAX_PASSWORD_LENGTH;
const emailValue = v => {
  const email = clean(v).toLowerCase();
  return email.length <= 254 && /^[a-z0-9.!#$%&'*+/=?^_{|}~-]{1,64}@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(email) &&
    !email.startsWith('.') && !email.split('@')[0].endsWith('.') && !email.includes('..') ? email : '';
};
const nameKey = v => clean(v).replace(/\s+/g,'').toLowerCase();
const validName = v => v && v.length<=80 && !/[\u0000-\u001f\u007f]/.test(v);
const encoder = new TextEncoder();
const invalidLogin = () => ({success:false,message:'이메일 아이디 또는 비밀번호를 확인해주세요.'});
const invalidCode = () => ({success:false,message:'인증번호가 일치하지 않거나 만료되었습니다. 확인 후 다시 시도해주세요.'});
const denied = () => ({success:false,message:'이 작업을 실행할 권한이 없습니다.'});
const changed = () => ({success:false,message:'계정 상태가 변경되었습니다. 다시 확인해주세요.'});
const passError = () => ({success:false,message:`새 비밀번호를 ${MIN_PASSWORD_LENGTH}~${MAX_PASSWORD_LENGTH}자로 입력해주세요.`});
const rateError = () => ({success:false,message:'요청이 많습니다. 잠시 후 다시 시도해주세요.'});
const hex = bytes => Buffer.from(bytes).toString('hex');
const bin = value => Buffer.from(value, 'hex');
const SELECT_ACCOUNT = 'SELECT id,email,phone,operator_name,kind,state,password_hash,version,must_change FROM operator_accounts';
const DUMMY_HASH = 's1:' + '0'.repeat(32) + ':' + '0'.repeat(64);

// A bounded OWASP scrypt profile supported natively by workerd's node:crypto.
// No dependency on the Workers WebCrypto PBKDF2 iteration ceiling.
function derivePassword(value, salt) {
  return new Promise((resolve,reject) => {
    scrypt(value, salt, 32, {N:32768,r:8,p:3,maxmem:64*1024*1024}, (error,key) => error ? reject(error) : resolve(key));
  });
}
async function hashPassword(value) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return 's1:' + hex(salt) + ':' + hex(await derivePassword(value, salt));
}
async function validPassword(value, hash) {
  if (typeof value !== 'string' || value.length > 128) return false;
  const parts = /^s1:([0-9a-f]{32}):([0-9a-f]{64})$/.exec(hash || DUMMY_HASH);
  if (!parts) return false;
  return timingSafeEqual(await derivePassword(value, bin(parts[1])),bin(parts[2])) && !!hash;
}
function randomDigits() {
  const bytes = new Uint32Array(1);
  do { crypto.getRandomValues(bytes); } while (bytes[0] >= 4294000000);
  return String(bytes[0] % 1000000).padStart(6,'0');
}
async function codeProof(secret, token, code) {
  const key = await crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return hex(await crypto.subtle.sign('HMAC',key,encoder.encode('KCL operator account SMS v1\0'+token+'\0'+code)));
}
const parse = (raw,fallback=null) => { try { return JSON.parse(raw); } catch { return fallback; } };
export async function operatorAccountOnly(db) {
  // A fresh installation still has an authenticated bootstrap path. Once
  // an administrator has set up email login, do not issue new legacy sessions.
  const row = await db.prepare(`SELECT EXISTS(SELECT 1 FROM system_settings WHERE setting_key=? AND setting_value='1')
    OR EXISTS(SELECT 1 FROM operator_accounts WHERE kind='admin' AND state='active') AS required`).bind(OPERATOR_ACCOUNT_ONLY).first();
  return Number(row?.required)===1;
}
export async function linkedOperatorAccount(db, name, phone) {
  const row = await db.prepare(SELECT_ACCOUNT+' WHERE phone=? AND state=\'active\'').bind(phone).first();
  return row && nameKey(row.operator_name) === nameKey(name) ? row : null;
}
export async function accountSessionRecord(db, payload) {
  if (!isId(payload?.operatorCredentialId) || !isId(payload?.operatorCredentialVersion)) return null;
  const row = await db.prepare(`SELECT id,phone,operator_name,kind FROM operator_accounts
    WHERE id=? AND version=? AND state='active' AND must_change=0`).bind(payload.operatorCredentialId,payload.operatorCredentialVersion).first();
  return row && row.phone === payload.phone && nameKey(row.operator_name) === nameKey(payload.name) ? row : null;
}
async function rosterForPhone(db,phone,ctx) {
  const {results=[]} = await db.prepare('SELECT id,name,phone,account_type,role,access FROM operators WHERE phone=? ORDER BY id').bind(phone).all();
  return results.map(row=>rosterRole(row,ctx));
}
function rosterRole(row,ctx) {
  return {...row,kind:ctx.isAdminRow(row)?'admin':ctx.operatorType(row)==='TEAMLEAD'?'team':'member'};
}
async function rosterForAccounts(rows,ctx){
  if(!rows.length)return new Map();
  const {results=[]}=await ctx.db.prepare(`SELECT id,name,phone,account_type,role,access FROM operators
    WHERE phone IN (SELECT value FROM json_each(?)) ORDER BY id`).bind(JSON.stringify([...new Set(rows.map(row=>row.phone))])).all();
  const byPhone=new Map();
  for(const row of results){
    if(!byPhone.has(row.phone))byPhone.set(row.phone,[]);
    byPhone.get(row.phone).push(rosterRole(row,ctx));
  }
  return byPhone;
}
const APPROVAL_ISSUES=Object.freeze({
  NO_ROSTER:'담당 대회와 역할을 선택해주세요.',
  NAME_MISMATCH:'신청 이름이 같은 연락처로 등록된 명단의 이름과 다릅니다.',
  AMBIGUOUS_IDENTITY:'같은 연락처가 서로 다른 이름으로 등록되어 있습니다. 운영 명단에서 중복을 확인해주세요.',
  LEGACY_NAME_REQUIRED:'이름이 없는 이전 신청입니다. 팀장·관리자는 이름을 입력해 다시 신청해야 합니다.',
  SYSTEM_ADMIN_REQUIRED:'관리자 계정 신청은 이메일로 로그인한 시스템 관리자만 승인할 수 있습니다.',
  NO_ACCESS:'운영 명단에 이름 또는 담당 대회 권한이 빠져 있습니다.',
});
const APPROVAL_ROLES=Object.freeze({
  team:['TEAMLEAD','팀장','team'],
  sensory:['JUDGE','센서리 심사위원','member'],
  technical:['JUDGE','테크니컬 심사위원','member'],
  sensoryHead:['JUDGE','센서리 헤드 심사위원','member'],
  technicalHead:['JUDGE','테크니컬 헤드 심사위원','member'],
  staff:['STAFF','운영진','member'],
});
function approvalDecision(rows,submittedName,canApproveAdmin) {
  if(!rows.length)return {issue:'NO_ROSTER'};
  const identities = new Set(rows.map(row=>nameKey(row.name)).filter(Boolean));
  const identity=nameKey(submittedName);
  if(!identities.size)return {issue:'NO_ACCESS'};
  if(identities.size!==1)return {issue:'AMBIGUOUS_IDENTITY'};
  if(identity&&!identities.has(identity))return {issue:'NAME_MISMATCH'};
  // Older SMS-verified pending requests did not store a name; keep them
  // reviewable without turning them into a route to privileged enrollment.
  if(!identity&&rows.some(row=>row.kind!=='member'))return {issue:'LEGACY_NAME_REQUIRED'};
  const kind=rows.some(row=>row.kind==='admin')?'admin':rows.some(row=>row.kind==='team')?'team':'member';
  if(kind==='admin'&&!canApproveAdmin)return {issue:'SYSTEM_ADMIN_REQUIRED'};
  const link=rows.find(row=>row.kind===kind&&nameKey(row.name)&&clean(row.access));
  return link?{link}:{issue:'NO_ACCESS'};
}
function adminRequiredActor(ctx,actor){return !!actor && !actor._paperEntry && ctx.isAdmin(actor);}
function isSystem(ctx,actor){return adminRequiredActor(ctx,actor) && ctx.isSystem(actor);}
async function attempt(ctx,prefix,key,count,seconds) {
  return ctx.limit(prefix+':'+await ctx.hash(key),count,seconds);
}
async function submitSignup(input,ctx) {
  const name=clean(input.name),email=emailValue(input.email),phone=ctx.normalizePhone(input.phone);
  if(!validName(name))return {success:false,message:'등록 명단과 일치하는 이름을 입력해주세요.'};
  if(!/^010\d{8}$/.test(phone))return {success:false,message:'올바른 휴대폰 번호를 입력해주세요.'};
  if(!email)return {success:false,message:'올바른 이메일 아이디를 입력해주세요.'};
  if(!passValid(input.password))return passError();
  if(!(await attempt(ctx,'operator-signup-ip',ctx.ip,20,900)&&
    await attempt(ctx,'operator-signup-email',email,4,900)&&await attempt(ctx,'operator-signup-phone',phone,4,900)))return rateError();
  const hash=await hashPassword(input.password),now=iso();
  const result=await ctx.db.prepare(`INSERT INTO operator_accounts(id,email,phone,operator_name,kind,state,password_hash,version,created_at,updated_at)
    VALUES (?,?,?,?,'member','pending',?,?,?,?) ON CONFLICT DO NOTHING`).bind(id(),email,phone,name,hash,id(),now,now).run();
  if(result.meta?.changes===1)await ctx.audit('OPERATOR_SIGNUP_REQUESTED',name,'운영 계정','SUCCESS','관리자 확인 대기');
  // Do not reveal whether someone else's email or phone is already registered.
  return {success:true,pending:true,message:'가입 신청을 확인했습니다. 이미 신청한 경우 중복되지 않습니다. 관리자가 본인과 명단을 확인해 승인한 뒤 로그인할 수 있습니다.'};
}
async function reauthSystem(ctx,actor,password,regular=false) {
  if (!(regular?adminRequiredActor(ctx,actor):isSystem(ctx,actor)) || !isId(actor.operatorCredentialId)) return false;
  if (!await attempt(ctx,'operator-management-auth',actor.operatorCredentialId,8,600)) return false;
  const account = await ctx.db.prepare(SELECT_ACCOUNT+' WHERE id=?').bind(actor.operatorCredentialId).first();
  return account?.version===actor.operatorCredentialVersion && account.kind==='admin' && account.state==='active' && !account.must_change &&
    await validPassword(password,account.password_hash);
}
function requestAccepted(token) {
  return {success:true,challengeToken:token,expiresIn:300,
    message:'등록 정보가 일치하면 인증 문자가 도착합니다. 5분 안에 6자리를 입력해주세요.'};
}
async function requestCode(input, actorArg, ctx, legacy) {
  const mode=clean(input.mode);
  const name=clean(input.name);
  const email=mode==='find'?'':emailValue(input.email);
  if(mode==='signup'||mode==='team')return {success:false,code:'OPERATOR_SIGNUP_REQUIRED',message:'회원가입 화면에서 가입을 신청해주세요.'};
  if (!(legacy?['admin','reset']:['reset','find']).includes(mode) ||
      (input.channel&&input.channel!=='sms')) return denied();
  if (['admin','reset'].includes(mode)&&!email)
    return {success:false,message:'올바른 이메일 아이디를 입력해주세요.'};
  if(mode==='find'&&!validName(name))return {success:false,message:'가입할 때 적은 이름을 입력해주세요.'};
  if(mode==='admin'&&await operatorAccountOnly(ctx.db))return denied();
  const actor = mode==='admin' ? await ctx.getActor(actorArg) : null;
  if (mode==='admin' && !adminRequiredActor(ctx,actor)) return denied();
  const phone=ctx.normalizePhone(actor?actor.phone:input.phone);
  if (!/^010\d{8}$/.test(phone))
    return {success:false,message:'등록한 휴대폰 번호를 입력해주세요.'};
  if (!ctx.proofSecret||!ctx.smsReady)
    return {success:false,message:'현재 인증 문자를 이용할 수 없습니다. 운영팀에 문의해주세요.'};
  if (!(await attempt(ctx,'operator-sms-ip',ctx.ip,36,900) &&
    (!email || await attempt(ctx,'operator-sms-email',email,4,900)) &&
    await attempt(ctx,'operator-sms-phone',phone,4,900))) return rateError();
  const token = id(), now = iso(), expires = iso(300000);
  const accepted=()=>requestAccepted(token);
  const record = {mode,channel:'sms',email,phone};
  if(mode!=='admin') {
    const key=mode==='reset'?'email':'phone',value=mode==='reset'?email:phone;
    const account=await ctx.db.prepare(`SELECT id,email,phone,operator_name,version
      FROM operator_accounts WHERE ${key}=? AND state='active'`).bind(value).first();
    if(!account || (mode==='find'&&nameKey(account.operator_name)!==nameKey(name)) ||
        (mode==='reset'&&account.phone!==phone))return accepted();
    record.accountId = account.id;
    record.version = account.version;
    record.email=account.email;
  } else {
    if(await ctx.db.prepare('SELECT id FROM operator_accounts WHERE email=? OR phone=?').bind(email,phone).first())return accepted();
    const roster = await rosterForPhone(ctx.db,phone,ctx);
    const entered=nameKey(actor.name);
    const identity=roster.find(row=>row.kind==='admin'&&nameKey(row.name)===entered);
    if(!identity||roster.some(row=>nameKey(row.name)!==entered))return accepted();
    record.name=identity.name;
    record.ownerTokenHash=await ctx.hash(actor.judgeToken);
  }
  const code=randomDigits();
  record.proof=await codeProof(ctx.proofSecret,token,code);
  const clear=()=>ctx.db.prepare('DELETE FROM sessions WHERE token=? AND kind=?').bind(token,CHALLENGE).run();
  await ctx.db.prepare('DELETE FROM sessions WHERE kind=? AND expires_at<=?').bind(CHALLENGE,now).run();
  await ctx.db.prepare('INSERT INTO sessions(token,kind,payload_json,expires_at,created_at) VALUES(?,?,?,?,?)')
    .bind(token,CHALLENGE,JSON.stringify(record),expires,now).run();
  const deliver=ctx.sms(phone,'[KCL] 계정 인증번호 ['+code+']\n요청하지 않았다면 무시하세요.',{competition_code:'ALL',purpose:'operator-account-otp'})
    .then(sent=>{if(!sent?.success||sent.devMode)return clear();})
    .catch(async()=>{try{await clear();}catch{}});
  // The response does not wait on SOLAPI, including for unknown accounts.
  // The non-Workers fallback is used by the isolated transport tests.
  if(ctx.waitUntil)ctx.waitUntil(deliver);
  else await deliver;
  return accepted();
}
async function actorForAccount(ctx,account,scope) {
  const actor = await ctx.hydrate(account.operator_name,account.phone);
  if (!actor || ctx.isAdmin(actor)!==(account.kind==='admin')) return null;
  // An active, roster-verified admin already has assessment access via the
  // operations center. Direct sign-in must issue the exact same identity.
  // Site-owner checks belong to the privileged actions, never the entry URL.
  if (scope==='assessment') return actor;
  return scope==='admin' && ctx.isAdmin(actor) ? actor : null;
}
async function completeCode(input, actorArg, ctx, legacy) {
  const token=clean(input.challengeToken), code=clean(input.code);
  if (!isId(token)||!/^\d{6}$/.test(code)||!ctx.proofSecret) return invalidCode();
  if (!await attempt(ctx,'operator-verify-ip',ctx.ip,100,900)) return rateError();
  const row=await ctx.db.prepare('SELECT payload_json,expires_at FROM sessions WHERE token=? AND kind=? AND expires_at>?')
    .bind(token,CHALLENGE,iso()).first();
  const record=parse(row?.payload_json);
  if (!record) return invalidCode();
  if(!(legacy?['admin','reset']:['reset','find']).includes(record.mode)||
     (record.channel&&record.channel!=='sms')||(!legacy&&record.mode!==input.mode))return invalidCode();
  if (['admin','reset'].includes(record.mode)&&!passValid(input.password)) return passError();
  if (!await attempt(ctx,'operator-verify-token',token,6,300) ||
      !await attempt(ctx,'operator-verify-phone',record.phone,16,900)) {
    await ctx.accessAudit('OPERATOR_LOGIN_RATE_LIMITED','DENIED','',{sample:true});
    return invalidCode();
  }
  if (!/^[a-f0-9]{64}$/.test(record.proof||'') ||
      !timingSafeEqual(bin(record.proof),bin(await codeProof(ctx.proofSecret,token,code)))) {
    await ctx.accessAudit('OPERATOR_ACCOUNT_SMS_FAILED','DENIED');
    return invalidCode();
  }
  const {mode, email, phone, name=''}=record;
  const now=iso(),binding=[token,CHALLENGE,row.payload_json,now];
  const exists='EXISTS(SELECT 1 FROM sessions WHERE token=? AND kind=? AND payload_json=? AND expires_at>?)';
  const active='EXISTS(SELECT 1 FROM operator_accounts WHERE id=? AND version=? AND email=? AND phone=? AND state=\'active\')';
  const current=[record.accountId,record.version,email,phone];
  const consume=ctx.db.prepare('DELETE FROM sessions WHERE token=? AND kind=? AND payload_json=?').bind(...binding.slice(0,3));
  if(mode==='find'){
    const used=await ctx.db.prepare('DELETE FROM sessions WHERE token=? AND kind=? AND payload_json=? AND expires_at>? AND '+active)
      .bind(...binding,...current).run();
    if(used.meta?.changes!==1)return invalidCode();
    await ctx.audit('OPERATOR_ID_RECOVERED','','운영 계정','SUCCESS','문자 본인 확인 완료');
    return {success:true,email,message:'아이디를 확인했습니다.'};
  }
  let actor=null;
  if (mode==='admin') {
    if(await operatorAccountOnly(ctx.db))return denied();
    actor=await ctx.getActor(actorArg);
    if (!adminRequiredActor(ctx,actor)||actor.phone!==phone||nameKey(actor.name)!==nameKey(name)||
        record.ownerTokenHash!==await ctx.hash(actor.judgeToken)) return denied();
    const found=await rosterForPhone(ctx.db,phone,ctx);
    if(!found.some(operator=>operator.kind==='admin'&&nameKey(operator.name)===nameKey(name))||
        found.some(operator=>nameKey(operator.name)!==nameKey(name)))return changed();
  }
  const hash=await hashPassword(input.password), version=id();
  const savedAt=iso();
  let stmt,accountId=id();
  if (mode==='reset') {
    stmt=ctx.db.prepare(`UPDATE operator_accounts SET password_hash=?,version=?,must_change=0,updated_at=?
      WHERE id=? AND version=? AND email=? AND phone=? AND state='active' AND `+exists)
      .bind(hash,version,savedAt,...current,...binding.slice(0,3),savedAt);
  } else {
    stmt=ctx.db.prepare(`INSERT INTO operator_accounts(id,email,phone,operator_name,kind,state,password_hash,version,created_at,updated_at)
      SELECT ?,?,?,?,?,?,?,?,?,? WHERE `+exists+`
        AND NOT EXISTS(SELECT 1 FROM operator_accounts WHERE kind='admin' AND state='active')
        AND NOT EXISTS(SELECT 1 FROM system_settings WHERE setting_key=? AND setting_value='1') ON CONFLICT DO NOTHING`)
      .bind(accountId,email,phone,name,'admin','active',hash,version,savedAt,savedAt,...binding.slice(0,3),savedAt,OPERATOR_ACCOUNT_ONLY);
  }
  const [saved]=await ctx.db.batch([stmt,consume]);
  if (saved.meta?.changes!==1) return changed();
  const event=mode==='reset'?'OPERATOR_PASSWORD_RECOVERED':'OPERATOR_ACCOUNT_ENROLLED';
  await ctx.audit(event,actor?.name||name,'운영 계정','SUCCESS','문자 본인 확인 완료');
  if (mode==='reset') return {success:true,message:'비밀번호를 변경했습니다. 새 비밀번호로 다시 로그인해주세요.'};
  const account=await ctx.db.prepare(SELECT_ACCOUNT+' WHERE id=?').bind(accountId).first();
  const verified=await actorForAccount(ctx,account,'admin');
  if (!verified) return {success:true,message:'아이디와 비밀번호를 등록했습니다. 등록 권한이 유효한 날에 로그인해주세요.'};
  return ctx.createSession(verified,account);
}
async function login(input, ctx, change=false) {
  const email=emailValue(input.email),scope=clean(input.scope),password=input.password;
  if (!email||!['admin','assessment'].includes(scope)||typeof password!=='string'||!password||password.length>128) return invalidLogin();
  if (!(await attempt(ctx,'operator-login-ip',ctx.ip,150,600)&&await attempt(ctx,'operator-login-email',email,12,600))) {
    await ctx.accessAudit('OPERATOR_LOGIN_RATE_LIMITED','DENIED','',{sample:true});
    return rateError();
  }
  const account=await ctx.db.prepare(SELECT_ACCOUNT+' WHERE email=?').bind(email).first();
  if (!await validPassword(password,account?.password_hash)) {
    await ctx.accessAudit('OPERATOR_ACCOUNT_LOGIN_FAILED','DENIED');
    return invalidLogin();
  }
  if (account.state==='pending') return {success:false,code:'APPROVAL_REQUIRED',message:'가입 승인 대기 중입니다. 담당 관리자에게 문의해주세요.'};
  const actor=await actorForAccount(ctx,account,scope);
  if (!actor) return {success:false,message:scope==='admin'?'전체 관리자 권한이 확인되지 않습니다.':
    account.kind==='admin'?'활성 관리자 등록 정보를 확인할 수 없습니다.':'이 화면에 접근할 수 없거나 현재 적용일이 아닙니다. 해당 운영 화면 또는 관리자에게 확인해주세요.'};
  if (account.must_change&&!change) return {success:false,changeRequired:true,message:'관리자가 비밀번호를 재설정했습니다. 본인 비밀번호를 새로 정해주세요.'};
  if (change) {
    if (!passValid(input.newPassword)) return passError();
    if (password===input.newPassword) return {success:false,message:'기존과 다른 새 비밀번호를 입력해주세요.'};
    const next=id();
    const saved=await ctx.db.prepare('UPDATE operator_accounts SET password_hash=?,version=?,must_change=0,updated_at=? WHERE id=? AND version=? AND state=\'active\'')
      .bind(await hashPassword(input.newPassword),next,iso(),account.id,account.version).run();
    if (saved.meta?.changes!==1) return changed();
    account.version=next;
    await ctx.audit('OPERATOR_PASSWORD_CHANGED',actor.name,'운영 계정','SUCCESS','비밀번호 변경');
  }
  return ctx.createSession(actor,account);
}
async function ownAccount(actorArg,ctx) {
  const actor=await ctx.getActor(actorArg);
  if (!actor || actor._paperEntry) return denied();
  const row=await linkedOperatorAccount(ctx.db,actor.name,actor.phone);
  return {success:true,name:actor.name,role:ctx.isAdmin(actor)?'admin':ctx.isTeam(actor)?'team':'member',
    email:row?.email||'',enrolled:!!row,
    systemAdmin:isSystem(ctx,actor),cutover:await operatorAccountOnly(ctx.db)};
}
async function listAccounts(input, actor, ctx) {
  if (!adminRequiredActor(ctx,actor)) return denied();
  const state=input.state==='active'?'active':'pending',page=Math.min(500,Math.max(0,Number(input.page)||0))|0;
  const all=state==='pending'&&input.all===true,limit=all?MAX_BULK_APPROVAL:25;
  // Password hashes, session versions and authentication proofs are never selected for this response.
  const {results}=await ctx.db.prepare(`SELECT id,email,phone,operator_name,kind,created_at,updated_at,must_change
    FROM operator_accounts WHERE state=? ORDER BY created_at DESC,id LIMIT ? OFFSET ?`).bind(state,limit+1,all?0:page*25).all();
  if(all&&results.length>limit)return {success:false,message:'대기 신청이 500건을 넘습니다. 확인한 신청을 나누어 선택 승인해주세요.'};
  const selection=results.slice(0,limit),byPhone=await rosterForAccounts(selection,ctx);
  const rows=selection.map(row=>{
    const {link,issue}=state==='pending'?approvalDecision(byPhone.get(row.phone)||[],row.operator_name,isSystem(ctx,actor)&&isId(actor.operatorCredentialId)):{};
    const canAssign=issue==='NO_ROSTER'&&row.kind==='member'&&!!validName(row.operator_name)&&/^010\d{8}$/.test(row.phone);
    return {id:row.id,email:row.email,phone:row.phone,name:row.operator_name||link?.name||'',access:link?.access||'',canApprove:!!link,
      ...(issue?{approvalIssue:issue,canAssign,approvalMessage:issue==='NO_ROSTER'&&!canAssign?'이전 신청입니다. 이름과 연락처를 입력해 다시 신청해주세요.':APPROVAL_ISSUES[issue]}:{}),
      editable:!!actor.operatorCredentialId&&actor.operatorCredentialId!==row.id&&row.kind!=='admin'&&!(byPhone.get(row.phone)||[]).some(r=>r.kind==='admin'),
      updatedAt:row.updated_at,kind:link?.kind||row.kind,createdAt:row.created_at,mustChange:!!row.must_change,canReset:isSystem(ctx,actor)&&state==='active'&&row.id!==actor.operatorCredentialId};
  });
  return {success:true,rows,hasNext:!all&&results.length>25,...(state==='pending'?{assignmentOptions:{competitions:ctx.competitionCodes,roles:Object.entries(APPROVAL_ROLES).map(([value,[,label]])=>({value,label}))}}:{})};
}
async function approveAccounts(input,actor,ctx) {
  if (!adminRequiredActor(ctx,actor)) return denied();
  if(input.verifiedIdentity!==true)return {success:false,message:'신청자 본인과 부여할 권한을 확인한 뒤 승인해주세요.'};
  const ids=input.ids;
  if (!Array.isArray(ids)||!ids.length||ids.length>MAX_BULK_APPROVAL||ids.some(value=>!isId(value))||new Set(ids).size!==ids.length)
    return {success:false,message:'승인할 신청을 선택해주세요.'};
  const grants=new Map(),assignments=input.assignments===undefined?[]:input.assignments;
  const invalidAssignment=()=>({success:false,code:'INVALID_ASSIGNMENT',message:'선택한 신청의 담당 대회와 역할을 다시 확인해주세요.'});
  if(!Array.isArray(assignments)||assignments.length>ids.length)return invalidAssignment();
  const approvedIds=new Set(ids);
  for(const grant of assignments){
    if(!grant||!approvedIds.has(grant.id)||grants.has(grant.id)||!ctx.competitionCodes.includes(grant.competition)||typeof grant.role!=='string'||!Object.hasOwn(APPROVAL_ROLES,grant.role))return invalidAssignment();
    grants.set(grant.id,grant);
  }
  const selection=(await ctx.db.prepare(SELECT_ACCOUNT+
    " WHERE state='pending' AND kind='member' AND id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(ids)).all()).results;
  if (selection.length!==ids.length) return changed();
  const byPhone=await rosterForAccounts(selection,ctx);
  const matched=[];
  for(const row of selection){
    const {link,issue}=approvalDecision(byPhone.get(row.phone)||[],row.operator_name,isSystem(ctx,actor)&&isId(actor.operatorCredentialId));
    const grant=grants.get(row.id),base={id:row.id,submittedName:row.operator_name,nextVersion:id()};
    if(grant){
      if(issue!=='NO_ROSTER')return issue?{success:false,code:issue,message:APPROVAL_ISSUES[issue]}:changed();
      if(!validName(row.operator_name)||!/^010\d{8}$/.test(row.phone))return invalidAssignment();
      const [type,role,kind]=APPROVAL_ROLES[grant.role];
      matched.push({...base,create:1,name:row.operator_name,type,role,kind,access:grant.competition});
    }else if(link){
      matched.push({...base,create:0,row:link.id,name:link.name,role:link.role,type:link.account_type,kind:link.kind,access:link.access});
    }else return {success:false,code:issue,message:APPROVAL_ISSUES[issue]};
  }
  const payload=JSON.stringify(matched),now=iso();
  const activate=ctx.db.prepare(`WITH candidates AS MATERIALIZED (
    SELECT a.id,json_extract(j.value,'$.name') AS name,json_extract(j.value,'$.kind') AS kind,
      json_extract(j.value,'$.nextVersion') AS next_version FROM json_each(?) j
    JOIN operator_accounts a ON a.id=json_extract(j.value,'$.id') AND a.state='pending' AND a.kind='member'
      AND a.operator_name=json_extract(j.value,'$.submittedName')
    WHERE (json_extract(j.value,'$.create')=0 AND EXISTS(SELECT 1 FROM operators o
      WHERE o.id=json_extract(j.value,'$.row') AND o.phone=a.phone
      AND o.name=json_extract(j.value,'$.name') AND o.role IS json_extract(j.value,'$.role')
      AND o.account_type=json_extract(j.value,'$.type') AND o.access=json_extract(j.value,'$.access')))
      OR (json_extract(j.value,'$.create')=1 AND NOT EXISTS(SELECT 1 FROM operators o WHERE o.phone=a.phone)
        AND EXISTS(SELECT 1 FROM competitions c WHERE c.code=json_extract(j.value,'$.access')))
  )
    UPDATE operator_accounts SET state='active',operator_name=(SELECT name FROM candidates WHERE id=operator_accounts.id),
      kind=(SELECT kind FROM candidates WHERE id=operator_accounts.id),version=(SELECT next_version FROM candidates WHERE id=operator_accounts.id),updated_at=?
    WHERE id IN (SELECT id FROM candidates) AND (SELECT COUNT(*) FROM candidates)=?`)
    .bind(payload,now,ids.length);
  // D1 runs both statements in one transaction. Only rows activated by this
  // exact approval can create a grant; a competing approval cannot replay one.
  const [result]=grants.size?await ctx.db.batch([activate,ctx.db.prepare(`INSERT INTO operators
    (account_type,name,affiliation,phone,access,team_group,role,effective_date,created_at,updated_at)
    SELECT json_extract(j.value,'$.type'),a.operator_name,'',a.phone,json_extract(j.value,'$.access'),'',json_extract(j.value,'$.role'),'',?,?
    FROM json_each(?) j JOIN operator_accounts a ON a.id=json_extract(j.value,'$.id') AND a.state='active'
      AND a.version=json_extract(j.value,'$.nextVersion') WHERE json_extract(j.value,'$.create')=1`).bind(now,now,payload)]):[await activate.run()];
  if (result.meta?.changes!==ids.length) return changed();
  await ctx.audit('OPERATOR_SIGNUP_APPROVED',actor.name,'운영 계정','SUCCESS',ids.length+'건 승인'+(grants.size?' · 신규 대회 권한 '+grants.size+'건':''));
  return {success:true,approved:ids.length,message:ids.length+'건을 승인했습니다.'};
}
async function rejectAccounts(input,actor,ctx){
  if(!adminRequiredActor(ctx,actor))return denied();
  const ids=input.ids;
  if(!Array.isArray(ids)||!ids.length||ids.length>25||ids.some(x=>!isId(x))||new Set(ids).size!==ids.length)
    return {success:false,message:'반려할 신청을 선택해주세요.'};
  const result=await ctx.db.prepare(`WITH pending AS MATERIALIZED (
    SELECT id FROM operator_accounts WHERE state='pending' AND kind='member' AND id IN (SELECT value FROM json_each(?))
  ) DELETE FROM operator_accounts WHERE state='pending' AND kind='member' AND id IN (SELECT id FROM pending)
    AND (SELECT COUNT(*) FROM pending)=?`).bind(JSON.stringify(ids),ids.length).run();
  if(result.meta?.changes!==ids.length)return changed();
  await ctx.audit('OPERATOR_SIGNUP_REJECTED',actor.name,'운영 계정','SUCCESS',ids.length+'건 반려');
  return {success:true,rejected:ids.length,message:ids.length+'건을 반려했습니다. 필요한 경우 다시 신청할 수 있습니다.'};
}
async function changeLogin(input,actor,ctx,remove) {
  if(!await reauthSystem(ctx,actor,input.currentPassword,true))return denied();
  const target=clean(input.accountId);
  if(!isId(target)||target===actor.operatorCredentialId)return denied();
  const row=await ctx.db.prepare('SELECT id,email,operator_name,phone,version,state,kind,updated_at FROM operator_accounts WHERE id=?').bind(target).first();
  if(!row||row.updated_at!==input.updatedAt||row.state!==input.state)return changed();
  const roster=await rosterForPhone(ctx.db,row.phone,ctx);
  if(row.kind==='admin'||roster.some(r=>r.kind==='admin'))return denied();
  const name=clean(input.name),email=emailValue(input.email),phone=ctx.normalizePhone(input.phone||'');
  if(!remove&&(!validName(name)||!email||!/^010\d{8}$/.test(phone)))return {success:false,message:'이름·이메일·휴대폰 번호를 확인해주세요.'};
  const sync=!remove&&row.state==='active'&&(name!==row.operator_name||phone!==row.phone);
  if(sync&&roster.some(r=>nameKey(r.name)!==nameKey(row.operator_name)))return changed();
  const where=`WHERE id=? AND state=? AND version=? AND kind<>'admin'
    AND EXISTS(SELECT 1 FROM operator_accounts a WHERE a.id=? AND a.version=? AND a.kind='admin' AND a.state='active' AND a.must_change=0)
    AND (SELECT count(*) FROM operators WHERE phone=?)=?
    AND NOT EXISTS(SELECT 1 FROM operators o WHERE o.phone=? AND NOT EXISTS
      (SELECT 1 FROM json_each(?) j WHERE o.id=json_extract(j.value,'$.id') AND o.name=json_extract(j.value,'$.name')
        AND o.role IS json_extract(j.value,'$.role') AND o.account_type IS json_extract(j.value,'$.account_type')))`;
  const guard=[target,row.state,row.version,actor.operatorCredentialId,actor.operatorCredentialVersion,row.phone,roster.length,row.phone,JSON.stringify(roster)];
  const now=iso(),version=id();
  const statements=remove?[ctx.db.prepare('DELETE FROM operator_accounts '+where).bind(...guard)]:
    [ctx.db.prepare(`UPDATE operator_accounts SET operator_name=?,email=?,phone=?,version=?,updated_at=? ${where}
       AND NOT EXISTS(SELECT 1 FROM operator_accounts b WHERE b.id<>? AND (b.email=? OR b.phone=?))
       AND NOT EXISTS(SELECT 1 FROM operators WHERE phone=? AND phone<>?)`)
       .bind(name,email,phone,version,now,...guard,target,email,phone,phone,row.phone)];
  // Only update linked roster identities after an exact account revision match.
  // Historical scores and permissions are not rewritten, including on deletion.
  if(sync)statements.push(ctx.db.prepare(`UPDATE operators SET name=?,phone=?,updated_at=? WHERE phone=?
    AND EXISTS(SELECT 1 FROM operator_accounts WHERE id=? AND version=?)`).bind(name,phone,now,row.phone,target,version));
  const [saved]=await ctx.db.batch(statements);
  if(saved.meta?.changes!==1)return {success:false,message:'다른 계정·명단과 중복되거나 정보가 변경됐습니다. 새로고침 후 확인해주세요.'};
  await ctx.audit(remove?'OPERATOR_LOGIN_DELETED':'OPERATOR_LOGIN_UPDATED',actor.name,row.operator_name,'SUCCESS','로그인 계정 '+target+' · '+row.state);
  return {success:true,message:remove?'계정을 삭제했습니다. 기존 명단과 평가는 보존됩니다.':'계정 정보를 수정했습니다. 이전 로그인은 만료됩니다.'};
}
async function resetBySystem(input,actor,ctx) {
  if (!await reauthSystem(ctx,actor,input.currentPassword)) return denied();
  const target=clean(input.accountId);
  if (!isId(target)||target===actor.operatorCredentialId) return {success:false,message:'다른 등록 계정을 선택해주세요. 본인 계정은 비밀번호 찾기를 이용해주세요.'};
  if (!passValid(input.newPassword)) return passError();
  const account=await ctx.db.prepare(SELECT_ACCOUNT+' WHERE id=? AND state=\'active\'').bind(target).first();
  if (!account) return changed();
  const expected=actor.operatorCredentialVersion;
  const saved=await ctx.db.prepare(`UPDATE operator_accounts SET password_hash=?,version=?,must_change=1,updated_at=?
    WHERE id=? AND version=? AND EXISTS(SELECT 1 FROM operator_accounts admin
      WHERE admin.id=? AND admin.version=? AND admin.kind='admin' AND admin.state='active' AND admin.must_change=0)`)
    .bind(await hashPassword(input.newPassword),id(),iso(),target,account.version,actor.operatorCredentialId,expected).run();
  if (saved.meta?.changes!==1) return changed();
  await ctx.audit('OPERATOR_PASSWORD_RESET_BY_SYSTEM',actor.name,account.operator_name,'SUCCESS','임시 비밀번호 재설정 · 기존 세션 무효화');
  return {success:true,message:'임시 비밀번호를 설정했습니다. 이전 로그인은 만료되며 사용자는 다음 로그인에서 비밀번호를 바꿔야 합니다.'};
}
async function activate(input,actor,ctx) {
  if (!await reauthSystem(ctx,actor,input.currentPassword)) return denied();
  const roster=(await ctx.db.prepare('SELECT name,phone,account_type,role FROM operators').all()).results.filter(ctx.isAdminRow)
    .filter(row=>!(row.name==='관리자'&&row.phone==='01000000000'));
  const registered=(await ctx.db.prepare("SELECT operator_name,phone FROM operator_accounts WHERE kind='admin' AND state='active' AND must_change=0").all()).results;
  const uncovered=roster.some(row=>!registered.some(account=>account.phone===row.phone&&nameKey(account.operator_name)===nameKey(row.name)));
  if (uncovered||!roster.length) return {success:false,message:'등록된 모든 관리자가 이메일 아이디를 설정한 뒤 전환할 수 있습니다.'};
  if (!ctx.smsReady||!ctx.proofSecret) return {success:false,message:'문자 본인 확인 연결을 먼저 점검해주세요.'};
  const now=iso();
  const checks=`NOT EXISTS (SELECT 1 FROM operators o
    WHERE (o.account_type='ADMIN' OR o.role LIKE '%관리자%' OR o.role LIKE '%총괄%' OR LOWER(o.role) LIKE '%admin%')
      AND NOT(o.name='관리자' AND o.phone='01000000000')
      AND NOT EXISTS(SELECT 1 FROM operator_accounts a WHERE a.phone=o.phone AND a.kind='admin'
        AND a.state='active' AND a.must_change=0 AND REPLACE(LOWER(a.operator_name),' ','')=REPLACE(LOWER(o.name),' ','')))`;
  const gate=ctx.db.prepare(`INSERT OR IGNORE INTO system_settings(setting_key,setting_value,updated_at,updated_by)
    SELECT ?,'1',?,? WHERE `+checks+` AND EXISTS(SELECT 1 FROM operator_accounts
      WHERE id=? AND version=? AND kind='admin' AND state='active' AND must_change=0)`)
    .bind(OPERATOR_ACCOUNT_ONLY,now,actor.name,actor.operatorCredentialId,actor.operatorCredentialVersion);
  const removeCode=ctx.db.prepare("DELETE FROM system_settings WHERE setting_key=? AND EXISTS(SELECT 1 FROM system_settings WHERE setting_key=? AND setting_value='1')")
    .bind(ctx.legacyCodeKey,OPERATOR_ACCOUNT_ONLY);
  const [switched]=await ctx.db.batch([gate,removeCode]);
  if (switched.meta?.changes!==1 && !await operatorAccountOnly(ctx.db)) return changed();
  if (switched.meta?.changes===1) await ctx.audit('OPERATOR_PASSWORD_ONLY_ACTIVATED',actor.name,'로그인','SUCCESS','기존 공통 보안번호 삭제 · 구 로그인 종료');
  return {success:true,cutover:true,message:'이메일 로그인으로 전환했습니다. 기존 공통 보안번호는 삭제했습니다.'};
}
export async function runOperatorAccountAction(action,args,ctx) {
  const input=args[0] && typeof args[0]==='object' ? args[0] : {};
  if (action==='getOperatorAccountMode') return {success:true,credentialLogin:true,cutover:await operatorAccountOnly(ctx.db),
    recovery:{sms:!!(ctx.smsReady&&ctx.proofSecret)}};
  if (action==='getOwnOperatorAccount') return ownAccount(args[0],ctx);
  if (action==='submitOperatorSignup') return submitSignup(input,ctx);
  if (action==='requestOperatorAccountSms'||action==='requestOperatorRecovery') return requestCode(input,args[1],ctx,action==='requestOperatorAccountSms');
  if (action==='completeOperatorAccountSms'||action==='completeOperatorRecovery') return completeCode(input,args[1],ctx,action==='completeOperatorAccountSms');
  if (action==='loginOperatorAccount') return login(input,ctx);
  if (action==='changeOperatorAccountPassword') return login(input,ctx,true);
  const actor=await ctx.getActor(args[1]);
  if (action==='getOperatorAccountRequests') return listAccounts(input,actor,ctx);
  if (action==='approveOperatorAccountRequests') return approveAccounts(input,actor,ctx);
  if (action==='rejectOperatorAccountRequests') return rejectAccounts(input,actor,ctx);
  if (action==='resetOperatorAccountPassword') return resetBySystem(input,actor,ctx);
  if (action==='editOperatorLogin'||action==='deleteOperatorLogin')return changeLogin(input,actor,ctx,action==='deleteOperatorLogin');
  if (action==='activateOperatorAccountLogin') return activate(input,actor,ctx);
  return denied();
}
