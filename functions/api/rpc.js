import {randomBase32,matchTotp,encryptTotpSecret,decryptTotpSecret,recoveryDigest,generateRecoveryCodes} from '../../lib/totp.mjs';
import {KCR_CLASS_ACTIONS,runKcrClassAction} from '../../lib/kcr-class.mjs';
import {smsSettings,normalizeSmsNumber,SMS_DIAGNOSTIC_MESSAGES,submitSolapiMessage,inspectSolapiConnection} from '../../lib/solapi.mjs';
import {auditOperatorAccess,changeOperatorIpBlock,operatorIpBlocked,readOperatorSecurity,recordedAccessDenial} from '../../lib/operator-security.mjs';
import {OPERATOR_ACCOUNT_ONLY,OPERATOR_ACCOUNT_TABLE,OPERATOR_ACCOUNT_ACTIONS,accountSessionRecord,linkedOperatorAccount,operatorAccountOnly,runOperatorAccountAction} from '../../lib/operator-accounts.mjs';
import {siteCopyScope,siteIconSettings,readSiteCopy,changeSiteIcon,changeSiteCopy} from '../../lib/site-appearance.mjs';
import {isTrustedRequestOrigin,readBoundedJson} from '../../lib/http-security.mjs';
import {COMPETITION_PLANNING_ACTIONS,runCompetitionPlanningAction,evaluationAt,evaluationPlanColumn,plannedFinalFormat} from '../../lib/competition-planning.mjs';
import {panel2027,seats2027,mark2027,ranking2027,compare2027,rule2027} from '../../lib/kcac-2027.mjs';
import {artworkKey,artworkIndex,saveArtwork,artChanged} from '../../lib/kcac-artwork.mjs';

const COMPETITION_CODES = ['KBC', 'KTCC', 'MOC', 'MOB', 'KCR', 'IKRC', 'KCAC'];
const COMPETITION_NAMES = {
  KBC: 'Korea Barista Championship',
  KTCC: 'Korea Team Cupping Championship',
  MOC: 'Master of Cupping',
  MOB: 'Master of Brewing',
  KCR: 'Korea Coffee Roasting',
  IKRC: 'IKAWA Korea Roasting Championship',
  KCAC: 'Korea Coffee Art Championship'
};
const COMPETITION_ROUNDS = {
  KBC: ['예선','본선','결선'],
  MOC: ['예선','본선','결선'],
  MOB: ['예선','결선'],
  KTCC: ['예선','결선'],
  KCR: ['예선','결선'],
  IKRC: ['예선','결선'],
  KCAC: ['예선','결선']
};
const LOGIN_SECURITY_SETTING_KEY = 'assessment_login_security_code';
const LOGIN_SECURITY_HMAC_ALGORITHM = 'HMAC-SHA256';
const REGISTRY_REVISION_SETTING_KEY = 'registry_live_revision';
const D1_FREE_DAILY_READ_LIMIT = 5000000;
const D1_FREE_DAILY_WRITE_LIMIT = 100000;
// 이 계정은 Workers Paid를 사용합니다. D1의 실제 포함량은 일일 무료 한도가 아니라
// 청구 주기 기준(읽기 250억 / 쓰기 5천만 행)으로 표시해야 합니다.
const D1_PAID_CYCLE_READ_LIMIT = 25000000000;
const D1_PAID_CYCLE_WRITE_LIMIT = 50000000;
const D1_INCLUDED_STORAGE_LIMIT_BYTES = 5000000000;
const D1_USAGE_DEFAULT_PLAN = 'workers_paid';
const D1_USAGE_DEFAULT_CYCLE_START_DAY = 2;
const D1_USAGE_CACHE_TTL_MS = 3 * 60 * 1000;
const D1_USAGE_FORCE_REFRESH_MIN_MS = 60 * 1000;
const D1_USAGE_DEFAULT_ACCOUNT_ID = '8a36d483451bf789cbd72a724f6a842a';
const D1_USAGE_DEFAULT_KCL_DATABASE_ID = '503c0f26-389c-480c-b109-d5e53de8fc71';
const D1_USAGE_DEFAULT_THECUP_DATABASE_ID = '40d049eb-3cf2-4906-a5ce-c40d2dd63c34';

// Cache only completed checks. A second Pages request must never inherit an
// outstanding D1 operation (or the cancellation of the first request).
let schemaChecked = false;
let defaultsChecked = false;
const __readRateLimits = new Map();
let __readLimitSweepAt=0;
const __d1UsageMemoryCache = new Map();
const RUNTIME_SCHEMA_OBJECTS = [
  'competitions', 'operators', 'operator_accounts', 'sessions', 'participants', 'scores', 'otps', 'sms_logs', 'rate_limits', 'security_events', 'system_settings',
  'idx_scores_comp', 'idx_scores_comp_id', 'idx_scores_submitter_unit', 'idx_participants_comp', 'idx_operators_phone', 'idx_operators_phone_id',
  'idx_participants_lookup', 'idx_participants_unit', 'idx_participants_comp_phone_id', 'idx_scores_unit', 'idx_otps_lookup', 'idx_sessions_kind', 'idx_sessions_expires_at',
  'idx_sms_logs_comp', 'idx_security_events_action', 'idx_scores_client_submission_unit', 'idx_scores_kcr_evaluation_key', 'idx_scores_final_evaluation_key', 'idx_operators_effective_date',
  'trg_participants_registry_revision_insert', 'trg_participants_registry_revision_update', 'trg_participants_registry_revision_delete',
  'trg_operators_registry_revision_insert', 'trg_operators_registry_revision_update', 'trg_operators_registry_revision_delete'
];
// A failed read is not evidence of a missing schema or missing accounts.
// Only retry the read, never an account write or a submitted evaluation.
async function startupRead_(read) {
  try { return await read(); }
  catch { return read(); }
}
async function runtimeSchemaReady_(db) {
  return startupRead_(async () => {
    const placeholders = RUNTIME_SCHEMA_OBJECTS.map(() => '?').join(',');
    const found = await db.prepare(`SELECT name FROM sqlite_master WHERE name IN (${placeholders})`)
      .bind(...RUNTIME_SCHEMA_OBJECTS).all();
    const names = new Set((found.results || []).map(row => safeStr(row && row.name)));
    if (RUNTIME_SCHEMA_OBJECTS.some(name => !names.has(name))) return false;
    // sqlite_master에는 열 정보가 없으므로 현장 권한 날짜 필드까지 한 번 더 확인합니다.
    const info = await db.prepare('PRAGMA table_info(operators)').all();
    if (!(info.results||[]).some(column=>column.name==='effective_date')) return false;
    return true;
  });
}
async function runtimeDefaultDataReady_(env) {
  return startupRead_(async () => {
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM competitions').first();
    if (!count || Number(count.n || 0) < COMPETITION_CODES.length) return false;
    const adminName = safeStr(env.KCL_ADMIN_NAME);
    const adminPhone = normalizePhone(env.KCL_ADMIN_PHONE);
    const adminAffiliation = safeStr(env.KCL_ADMIN_AFFILIATION) || 'KCL';
    const isLegacyDefaultAdmin = adminName === '관리자' && adminPhone === '01000000000';
    if (!adminName || !adminPhone || isLegacyDefaultAdmin) return true;
    const admin = await env.DB.prepare(`SELECT id FROM operators
      WHERE name=? AND phone=? AND account_type='ADMIN' AND access='ALL' AND role='관리자' AND affiliation=? LIMIT 1`)
      .bind(adminName, adminPhone, adminAffiliation).first();
    return !!(admin && admin.id);
  });
}
async function ensureRuntimeReady_(env) {
  // Cloudflare의 새 Worker isolate마다 CREATE TABLE/INDEX를 반복하면 대회 동시 접속 시
  // D1 쓰기 잠금과 초기 응답 지연이 생길 수 있습니다. 완성된 스키마는 읽기 확인만 하고,
  // 실제 누락이 있을 때에만 안전한 IF NOT EXISTS 마이그레이션을 수행합니다.
  if (!schemaChecked) {
    if (!await runtimeSchemaReady_(env.DB)) await ensureSchema(env.DB);
    schemaChecked=true;
  }
  if (!defaultsChecked) {
    if (!await runtimeDefaultDataReady_(env)) await ensureDefaultData(env);
    defaultsChecked=true;
  }
}

function normalizeRoundForCompetition_(code, round) {
  code = safeStr(code).toUpperCase();
  let r = safeStr(round || '예선');
  if (/qual|prelim|예선|온라인/i.test(r)) r = '예선';
  else if (/semi|main|본선/i.test(r)) r = '본선';
  else if (/final|결선/i.test(r)) r = '결선';
  const allowed = COMPETITION_ROUNDS[code] || ['예선','결선'];
  if (!allowed.includes(r)) r = allowed[0] || '예선';
  return r;
}
function participantRoundPolicy_(code, round) {
  code = safeStr(code).toUpperCase();
  const r = normalizeRoundForCompetition_(code, round || '예선');
  const base = { mode:'VISIBLE', numberLabel: r + '번호', identityHidden:false, directInput:false };
  if (code === 'KCR') return { mode:'BLIND', numberLabel: r === '결선' ? '결선출품번호' : '예선출품번호', identityHidden:true, directInput:false };
  if (code === 'KCAC') return {
    mode:'BLIND',
    numberLabel:r === '예선' ? '예선블라인드번호' : '결선참가번호',
    identityHidden:true,
    directInput:false
  };
  if (code === 'IKRC') return { mode:'BLIND_SAMPLE', numberLabel:r === '결선' ? '결선샘플번호' : '예선샘플번호', identityHidden:true, directInput:false };
  if (code === 'KTCC') return { mode:'TEAM_VISIBLE', numberLabel:r === '결선' ? '결선팀번호' : '예선팀번호', identityHidden:false, directInput:true };
  if (code === 'MOC') return { mode:'DIRECT_VISIBLE', numberLabel:r + '참가자번호', identityHidden:false, directInput:true };
  if (code === 'MOB') return { mode:'STAGE_VISIBLE', numberLabel:r + '참가자번호', identityHidden:false, directInput:true };
  if (code === 'KBC') return { mode:'STAGE_VISIBLE', numberLabel:r + '참가자번호', identityHidden:false, directInput:true };
  return base;
}
function actorCanSeeParticipantIdentity_(actor, code) {
  if (safeStr(code).toUpperCase() === 'KCAC') return canLinkKcacArtwork_(actor);
  if (safeStr(code).toUpperCase() === 'KCR') return !!hasAdmin(actor);
  return !!(hasAdmin(actor) || hasManageAccess(actor, code));
}

function canLinkKcacArtwork_(actor){
  return !!actor&&!actor._paperEntry&&actor.managedBlindCodes?.includes('KCAC')===true;
}


export async function onRequestPost(context) {
  const { request } = context;
  const env = {...context.env,__kclCookieSession:readOperationalCookie_(request),__kcrClassCookie:readOperationalCookie_(request,'__Host-kcr_class_session'),
    __kclWaitUntil:typeof context.waitUntil==='function'?promise=>context.waitUntil(promise):null};
  let stage='R1';
  try {
    if (!isTrustedRequestOrigin(request)) {
      return json({ success: false, message: '허용되지 않은 요청 출처입니다.' }, 403, request);
    }
    const parsed=await readBoundedJson(request,8*1024*1024);
    if (!parsed.ok&&parsed.status===413) {
      return json({ success: false, message: '요청 데이터가 너무 큽니다. 파일을 나누어 다시 시도해주세요.' }, 413, request);
    }
    const body=parsed.value;
    if(!parsed.ok||!body||typeof body!=='object'||Array.isArray(body))return json({success:false,message:'요청 형식이 올바르지 않습니다.'},400,request);
    const method=body.action||body.method;
    const action=typeof method==='string'?method.trim():'';
    if(!action||action.length>80)return json({success:false,message:'요청 기능을 확인해주세요.'},400,request);
    const args = (Array.isArray(body.args) ? body.args : []).map(arg=>{
      if(!arg||typeof arg!=='object'||Array.isArray(arg)||!env.__kclCookieSession)return arg;
      const copy={...arg};
      for(const key of ['judgeToken','actorToken','operatorToken','adminToken','sessionToken'])if(copy[key]==='cookie')copy[key]=env.__kclCookieSession;
      return copy;
    });
    const handler=resolveRpcHandler_(action,args,env,request);
    // Invalid actions cannot create arbitrary D1 rate-limit rows or trigger
    // initialization. The same resolver selects and runs known actions.
    if(!handler)return json({success:false,message:'지원하지 않는 요청입니다.'},400,request);
    stage='R2';
    await ensureRuntimeReady_(env);

    stage='R3';
    if (await operatorIpBlocked(env.DB,request)) {
      await auditOperatorAccess(env.DB,request,'ACCESS_IP_BLOCKED','DENIED','',{sample:true});
      return json({success:false,code:'ACCESS_BLOCKED',message:'이 접속 주소는 일시 차단되었습니다. 운영 담당자에게 문의해주세요.'},403,request);
    }
    stage='R4';
    const ip = clientIp_(request);
    const generalKey = 'api:' + action + ':' + await sha256Hex_(ip || 'unknown');
    // Live review/ranking screens poll frequently. A D1 write for every safe read
    // creates avoidable database contention when many judges share the venue Wi-Fi.
    // Keep the same per-isolate abuse guard for reads; retain durable D1 limiting
    // for submissions and all state-changing actions.
    const generalLimit = isReadOnlyRpcAction_(action)
      ? memoryRateLimit_(generalKey, 2400, 60)
      : await rateLimit_(env, generalKey, 240, 60);
    if (!generalLimit.ok) return json({ success: false, message: '요청이 너무 많습니다. 잠시 후 다시 시도해주세요.' }, 429, request);

    stage='R5';
    const result = await handler();
    stage='R6';
    const response=json(result,200,request,new Set([env.__kclCookieSession,env.__kclSetSession].filter(Boolean)));
    if(env.__kclSetSession)response.headers.set('Set-Cookie',operationalSessionCookie_(env.__kclSetSession));
    if(env.__kclClearSession)response.headers.set('Set-Cookie',operationalSessionCookie_('',0));
    if(env.__kcrClassSetSession)response.headers.append('Set-Cookie',operationalSessionCookie_(env.__kcrClassSetSession,21600,'__Host-kcr_class_session'));
    if(env.__kcrClassClearSession)response.headers.append('Set-Cookie',operationalSessionCookie_('',0,'__Host-kcr_class_session'));
    return response;
  } catch (err) {
    // Never log error text, request bodies, login identifiers or SQL.
    const cause=String(err?.message||'');
    const reason=/different request|I\/O on behalf|request context/i.test(cause)?'CONTEXT':
      /D1_|SQLITE/i.test(cause)?'DATABASE':/limit|too many/i.test(cause)?'LIMIT':
      ['TypeError','RangeError','SyntaxError','AbortError'].includes(err?.name)?err.name:'RequestFailure';
    try { console.error('KCL_RPC_ERROR','KCL-'+stage,reason); } catch (_) {}
    return json({ success: false, code:'KCL-'+stage, message:'서버 처리 중 오류가 발생했습니다. 잠시 후 다시 시도해주세요. ('+stage+')' }, 500, request);
  } finally {
    if(env.SECURITY_RELAY && env.__kclWaitUntil && recordedAccessDenial(request))
      env.__kclWaitUntil(env.SECURITY_RELAY.fetch('https://security.internal/relay',{method:'POST'})
        .then(response=>response.body?.cancel()).catch(()=>console.error('KCL_SECURITY_RELAY_RETRY')));
  }
}

export async function onRequestOptions(context) {
  const request = context && context.request;
  if (request && !isTrustedRequestOrigin(request)) return new Response(null, { status: 403, headers: securityHeaders_() });
  return new Response(null, { status: 204, headers: corsHeaders_(request) });
}

function json(data, status = 200, request = null, hiddenTokens = null) {
  return new Response(JSON.stringify(data || {},hiddenTokens?(key,value)=>key==='_paperEntry'?undefined:typeof value==='string'&&hiddenTokens.has(value)?'cookie':value:undefined), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders_(request), ...securityHeaders_() }
  });
}
function corsHeaders_(request) {
  const origin = request ? safeStr(request.headers.get('Origin')) : '';
  const headers = {
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Vary': 'Origin'
  };
  if (origin && isTrustedRequestOrigin(request)) headers['Access-Control-Allow-Origin'] = origin;
  return headers;
}
function securityHeaders_() {
  return {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store'
  };
}
function clientIp_(request) {
  return safeStr(request && (request.headers.get('CF-Connecting-IP') || request.headers.get('X-Forwarded-For') || request.headers.get('X-Real-IP'))).split(',')[0].trim() || '0.0.0.0';
}
function isReadOnlyRpcAction_(action) {
  return /^(ping|get|list|load|fetch|search|validate|check|generate)/i.test(safeStr(action));
}
function memoryRateLimit_(key, limit, windowSeconds) {
  const now = Date.now();
  const current = __readRateLimits.get(key);
  if (!current || current.resetAt <= now) {
    if (!current&&__readRateLimits.size>=4096) {
      if(now>=__readLimitSweepAt){
        __readLimitSweepAt=now+1000;
        for(const [storedKey,value] of __readRateLimits){
          if(value.resetAt<=now)__readRateLimits.delete(storedKey);
        }
      }
      if(__readRateLimits.size>=4096)return {ok:false,remaining:0};
    }
    __readRateLimits.set(key, { count:1, resetAt:now + windowSeconds * 1000 });
    return { ok:true, remaining:Math.max(0, limit - 1) };
  }
  if (current.count >= limit) return { ok:false, remaining:0, resetAt:new Date(current.resetAt).toISOString() };
  current.count += 1;
  return { ok:true, remaining:Math.max(0, limit - current.count) };
}
function safeStr(v) { return String(v ?? '').trim(); }
function normalizePhone(v) { return String(v ?? '').replace(/[^0-9]/g, ''); }
function nowIso() { return new Date().toISOString(); }
function uuid() { return crypto.randomUUID().replace(/-/g, ''); }
function boolInt(v) { return v ? 1 : 0; }
function parseJson(v, fallback = {}) { try { return v ? JSON.parse(v) : fallback; } catch { return fallback; } }
function accessCodes_(access) {
  const raw = String(access || '').toUpperCase().trim();
  if (!raw) return [];
  if (raw === '*' || raw === 'ALL') return ['ALL'];
  return Array.from(new Set(raw.split(/[;,/|]+/).map(x => x.trim()).filter(Boolean)));
}
function normalizeAccess_(access) {
  const codes = accessCodes_(access);
  if (codes.includes('ALL')) return 'ALL';
  return codes.filter(c => COMPETITION_CODES.includes(c)).sort((a,b) => COMPETITION_CODES.indexOf(a) - COMPETITION_CODES.indexOf(b)).join(',');
}
function normalizeAccountType_(type, role='') {
  const raw = String(type || '').toUpperCase().replace(/\s+/g, '');
  const r = safeStr(role);
  if (raw === 'ADMIN' || raw === '관리자' || raw === '전체관리자' || raw === '총괄관리자' || /관리자|admin|총괄/i.test(r)) return 'ADMIN';
  if (raw === 'TEAMLEAD' || raw === 'LEADER' || raw === '대회팀장' || raw === '팀장' || /팀장|team\s*lead|leader/i.test(r)) return 'TEAMLEAD';
  if (raw === 'STAFF' || raw === 'OPERATOR' || raw === '운영진' || raw === '스텝' || /운영|스텝|staff|operator/i.test(r)) return 'STAFF';
  return 'JUDGE';
}

function normalizePersonName_(v) {
  return safeStr(v).replace(/\s+/g, '').toLowerCase();
}
function normalizeEffectiveDate_(v) {
  const raw = safeStr(v);
  if (!raw) return '';
  const match = raw.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})$/);
  if (!match) return '';
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return '';
  return String(year).padStart(4, '0') + '-' + String(month).padStart(2, '0') + '-' + String(day).padStart(2, '0');
}
function koreaDateKey_(date = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone:'Asia/Seoul', year:'numeric', month:'2-digit', day:'2-digit' }).formatToParts(date);
    const map = {};
    parts.forEach(part => { if (part.type !== 'literal') map[part.type] = part.value; });
    return normalizeEffectiveDate_([map.year, map.month, map.day].join('-'));
  } catch (_) {
    return normalizeEffectiveDate_(date.toISOString().slice(0, 10));
  }
}
function operatorRowsForEffectiveDate_(rows, dateKey = koreaDateKey_()) {
  const source = Array.isArray(rows) ? rows : [];
  const effectiveDate = normalizeEffectiveDate_(dateKey) || koreaDateKey_();
  const selected = [];
  source.filter(operatorIsAdminRow_).forEach(row => selected.push(row));
  for (const code of COMPETITION_CODES) {
    const candidates = source.filter(row => !operatorIsAdminRow_(row) && accessCodes_(row.access || '').some(value => value === 'ALL' || value === code));
    const dated = candidates.filter(row => normalizeEffectiveDate_(row.effective_date || row.effectiveDate) === effectiveDate);
    const fallback = candidates.filter(row => !normalizeEffectiveDate_(row.effective_date || row.effectiveDate));
    (dated.length ? dated : fallback).forEach(row => selected.push({ ...row, access:code, effective_date:normalizeEffectiveDate_(row.effective_date || row.effectiveDate) }));
  }
  const merged = new Map();
  selected.forEach(row => {
    const key = [row.id == null ? '' : row.id, normalizeAccess_(row.access), normalizeEffectiveDate_(row.effective_date || row.effectiveDate)].join('|');
    if (!merged.has(key)) merged.set(key, row);
  });
  return Array.from(merged.values()).sort((a,b) => Number(a.id || 0) - Number(b.id || 0));
}
function operatorIdentityKey_(name, phone) {
  const normalizedName = normalizePersonName_(name);
  const normalizedPhone = normalizePhone(phone);
  return normalizedName && normalizedPhone ? normalizedName + '|' + normalizedPhone : '';
}
function operatorIsAdminRow_(row) {
  if (!row) return false;
  // ALL is a competition-access scope, not an account-type promotion.
  return normalizeAccountType_(row.account_type || row.accountType || '', row.role || '') === 'ADMIN';
}
function operatorRowsForLogin_(rows, name, phone) {
  const all = Array.isArray(rows) ? rows : [];
  const inputName = normalizePersonName_(name);
  // 같은 연락처의 여러 계정 중, 로그인 이름과 일치하는 행을 모두 병합합니다.
  // 예: KCR 대회팀장 + KCAC 대회팀장 + ALL 전체관리자
  // 개발용 기본 관리자(관리자 / 01000000000)처럼 다른 이름의 행이 섞여 권한을 오판하지 않도록 이름 일치 기준을 유지합니다.
  const exact = all.filter(r => normalizePersonName_(r.name) === inputName);
  const merged = new Map();
  exact.forEach(r => { if (r && r.id !== undefined) merged.set(String(r.id), r); });
  return operatorRowsForEffectiveDate_(Array.from(merged.values()));
}

function typeRank_(type, role='') {
  const t = normalizeAccountType_(type, role);
  if (t === 'ADMIN') return 100;
  if (t === 'TEAMLEAD') return 80;
  if (t === 'STAFF') return 60;
  return 40;
}
function bestOperatorRow_(rows) {
  return (rows || []).slice().sort((a,b) => typeRank_(b.account_type, b.role) - typeRank_(a.account_type, a.role) || Number(a.id || 0) - Number(b.id || 0))[0] || null;
}
function hasTeamLead(actor) {
  if (!actor) return false;
  if (String(actor.type || actor.accountType || '').toUpperCase() === 'TEAMLEAD' || /팀장|team\s*lead|leader/i.test(actor.role || '')) return true;
  const accountTypeMap = actor.accountTypeMap && typeof actor.accountTypeMap === 'object' ? actor.accountTypeMap : {};
  const roleMap = actor.roleMap && typeof actor.roleMap === 'object' ? actor.roleMap : {};
  return Object.keys(accountTypeMap).some(code => normalizeAccountType_(accountTypeMap[code], roleMap[code] || '') === 'TEAMLEAD')
    || Object.keys(roleMap).some(code => /팀장|team\s*lead|leader/i.test(safeStr(roleMap[code])));
}
function actorAccessCodes_(actor) { return accessCodes_(actor && actor.access); }
function actorAccountTypeForCode_(actor, code) {
  if (!actor) return '';
  const normalizedCode = safeStr(code).toUpperCase();
  const accountTypeMap = actor.accountTypeMap && typeof actor.accountTypeMap === 'object' ? actor.accountTypeMap : {};
  const roleMap = actor.roleMap && typeof actor.roleMap === 'object' ? actor.roleMap : {};
  if (normalizedCode && (accountTypeMap[normalizedCode] || roleMap[normalizedCode])) {
    return normalizeAccountType_(accountTypeMap[normalizedCode] || '', roleMap[normalizedCode] || '');
  }
  const rows = Array.isArray(actor.operatorRows) ? actor.operatorRows : [];
  const scoped = rows.find(row => accessCodes_(row && row.access).some(value => value === 'ALL' || value === normalizedCode));
  if (scoped) return normalizeAccountType_(scoped.accountType || scoped.account_type || '', scoped.role || '');
  return normalizeAccountType_(actor.type || actor.accountType || '', actor.role || '');
}
function hasManageAccess(actor, code) {
  if (!actor) return false;
  if (hasAdmin(actor)) return true;
  return hasAccess(actor, code) && actorAccountTypeForCode_(actor, code) === 'TEAMLEAD';
}
function actorManageCodes_(actor) {
  if (hasAdmin(actor)) return COMPETITION_CODES.slice();
  return COMPETITION_CODES.filter(code => hasManageAccess(actor, code));
}
function strictCompetitionCode_(competitionCode, label='초기화') {
  const code = safeStr(competitionCode).toUpperCase();
  if (!code || code === 'ALL' || code === '*') {
    return { code, error: { success:false, message: label + '할 대회를 하나만 선택하세요. 전체 초기화는 안전상 지원하지 않습니다.' } };
  }
  if (!COMPETITION_CODES.includes(code)) {
    return { code, error: { success:false, message: '알 수 없는 대회코드입니다: ' + code } };
  }
  return { code, error:null };
}
function isStaffActorForCode_(actor, code) {
  if (!actor || !hasAccess(actor, code)) return false;
  const t = actorAccountTypeForCode_(actor, code);
  if (t === 'STAFF') return true;
  const rows = Array.isArray(actor.operatorRows) ? actor.operatorRows : [];
  return rows.some(r => normalizeAccountType_(r.accountType || r.account_type || '', r.role || '') === 'STAFF' && hasAccess({ access: r.access || actor.access, role: r.role || '', type: r.accountType || r.account_type || '' }, code));
}
function operatorRowVisibleToActor_(actor, row) {
  if (hasAdmin(actor)) return true;
  const actorCodes = actorManageCodes_(actor);
  if (!actorCodes.length) return false;
  if (actorCodes.includes('ALL')) return true;
  const rowCodes = accessCodes_(row && row.access);
  if (rowCodes.includes('ALL')) return false;
  return rowCodes.some(c => actorCodes.includes(c));
}


async function ensureSchema(db) {
  const statements = [
    `CREATE TABLE IF NOT EXISTS competitions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      current_round TEXT DEFAULT '예선',
      sheet_name TEXT,
      debriefing INTEGER NOT NULL DEFAULT 0,
      sms_prefix TEXT,
      option_settings TEXT DEFAULT '{}',
      updated_at TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS operators (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_type TEXT NOT NULL DEFAULT 'JUDGE',
      name TEXT NOT NULL,
      affiliation TEXT,
      phone TEXT NOT NULL,
      access TEXT DEFAULT '',
      team_group TEXT DEFAULT '',
      role TEXT DEFAULT '센서리 심사위원',
      effective_date TEXT DEFAULT '',
      created_at TEXT,
      updated_at TEXT
    )`,
    OPERATOR_ACCOUNT_TABLE,
    `CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS participants (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      competition_code TEXT NOT NULL,
      name TEXT,
      affiliation TEXT,
      phone TEXT,
      unique_no TEXT,
      prelim_cup_no TEXT,
      main_cup_no TEXT,
      final_cup_no TEXT,
      cup_no TEXT,
      sample_no TEXT,
      team_name TEXT,
      team_no TEXT,
      extra_json TEXT DEFAULT '{}',
      created_at TEXT,
      updated_at TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS scores (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      submitted_at TEXT NOT NULL,
      competition_code TEXT NOT NULL,
      round TEXT,
      judge_name TEXT,
      team TEXT,
      role TEXT,
      mode TEXT,
      unit TEXT,
      participant_name TEXT,
      total_score REAL,
      disqualified INTEGER NOT NULL DEFAULT 0,
      disqualification_reason TEXT,
      review_status TEXT NOT NULL DEFAULT '미검수',
      payload_json TEXT NOT NULL,
      signature_data TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS otps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      competition_code TEXT,
      name TEXT,
      phone TEXT,
      otp TEXT,
      expires_at TEXT,
      used_at TEXT,
      created_at TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS sms_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      provider TEXT,
      competition_code TEXT,
      recipient_name TEXT,
      phone TEXT,
      purpose TEXT,
      status TEXT,
      message TEXT,
      response_json TEXT,
      created_at TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS rate_limits (
      key TEXT PRIMARY KEY,
      count INTEGER NOT NULL DEFAULT 0,
      reset_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS security_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action TEXT,
      actor_name TEXT,
      target TEXT,
      status TEXT,
      message TEXT,
      created_at TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS system_settings (
      setting_key TEXT PRIMARY KEY,
      setting_value TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      updated_by TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_scores_comp ON scores(competition_code, round)`,
    `CREATE INDEX IF NOT EXISTS idx_scores_comp_id ON scores(competition_code, id)`,
    `CREATE INDEX IF NOT EXISTS idx_scores_submitter_unit ON scores(competition_code, round, judge_name, unit, id DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_participants_comp ON participants(competition_code)`,
    `CREATE INDEX IF NOT EXISTS idx_operators_phone ON operators(name, phone)`,
    `CREATE INDEX IF NOT EXISTS idx_operators_phone_id ON operators(phone, id)`,
    `CREATE INDEX IF NOT EXISTS idx_participants_lookup ON participants(competition_code, name, phone)`,
    `CREATE INDEX IF NOT EXISTS idx_participants_unit ON participants(competition_code, unique_no, cup_no, sample_no, team_no)`,
    `CREATE INDEX IF NOT EXISTS idx_participants_comp_phone_id ON participants(competition_code, phone, id)`,
    `CREATE INDEX IF NOT EXISTS idx_scores_unit ON scores(competition_code, unit, review_status)`,
    `CREATE INDEX IF NOT EXISTS idx_otps_lookup ON otps(competition_code, name, phone, id DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_sessions_kind ON sessions(kind)`,
    `CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at)`,
    `CREATE INDEX IF NOT EXISTS idx_sms_logs_comp ON sms_logs(competition_code, phone, created_at)`,
    `CREATE INDEX IF NOT EXISTS idx_security_events_action ON security_events(action, created_at)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_scores_client_submission_unit
      ON scores(competition_code, judge_name, json_extract(payload_json, '$.clientSubmissionId'), unit)
      WHERE COALESCE(json_extract(payload_json, '$.clientSubmissionId'), '') <> ''`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_scores_kcr_evaluation_key
      ON scores(json_extract(payload_json, '$.kcrEvaluationKey'))
      WHERE competition_code='KCR' AND COALESCE(json_extract(payload_json, '$.kcrEvaluationKey'), '') <> ''`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_scores_final_evaluation_key
      ON scores(json_extract(payload_json, '$.finalEvaluationKey'))
      WHERE COALESCE(json_extract(payload_json, '$.finalEvaluationKey'), '') <> ''`,
    ...['INSERT','UPDATE','DELETE'].flatMap(operation => ['participants','operators'].map(table => `
      CREATE TRIGGER IF NOT EXISTS trg_${table}_registry_revision_${operation.toLowerCase()}
      AFTER ${operation} ON ${table}
      BEGIN
        INSERT INTO system_settings (setting_key, setting_value, updated_at, updated_by)
        VALUES ('${REGISTRY_REVISION_SETTING_KEY}', '1', strftime('%Y-%m-%dT%H:%M:%fZ','now'), 'database')
        ON CONFLICT(setting_key) DO UPDATE SET
          setting_value=CAST(COALESCE(setting_value,'0') AS INTEGER)+1,
          updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),
          updated_by='database';
      END`))
  ];
  for (const sql of statements) await db.prepare(sql).run();
  const operatorColumns = await db.prepare('PRAGMA table_info(operators)').all();
  const hasEffectiveDate = (operatorColumns.results || []).some(column => safeStr(column.name).toLowerCase() === 'effective_date');
  if (!hasEffectiveDate) await db.prepare("ALTER TABLE operators ADD COLUMN effective_date TEXT DEFAULT ''").run();
  await db.prepare('CREATE INDEX IF NOT EXISTS idx_operators_effective_date ON operators(effective_date, access, name)').run();
}

async function ensureDefaultData(env) {
  const db = env.DB;
  const count = await db.prepare('SELECT COUNT(*) AS n FROM competitions').first();
  if (!count || Number(count.n) === 0) {
    for (const code of COMPETITION_CODES) {
      await db.prepare(`INSERT INTO competitions (code, name, is_active, current_round, sheet_name, debriefing, sms_prefix, option_settings, updated_at)
        VALUES (?, ?, 1, '예선', ?, 0, ?, '{}', ?)`)
        .bind(code, COMPETITION_NAMES[code] || code, code, code, nowIso()).run();
    }
  }
  // 1.0ver-final: 이전 개발용 기본 관리자(관리자 / 01000000000)는 자동 생성하지 않습니다.
  // 이미 등록된 실제 관리자/대회팀장 계정이 있는 경우, 기존 개발용 계정은 자동 정리합니다.
  const legacyDefaultCount = await db.prepare(`SELECT COUNT(*) AS n FROM operators WHERE name='관리자' AND phone='01000000000' AND (account_type='ADMIN' OR role='관리자' OR access='ALL')`).first();
  if (legacyDefaultCount && Number(legacyDefaultCount.n || 0) > 0) {
    const otherCount = await db.prepare(`SELECT COUNT(*) AS n FROM operators WHERE NOT (name='관리자' AND phone='01000000000')`).first();
    if (otherCount && Number(otherCount.n || 0) > 0) {
      await db.prepare(`DELETE FROM operators WHERE name='관리자' AND phone='01000000000' AND (account_type='ADMIN' OR role='관리자' OR access='ALL')`).run();
    }
  }

  // 환경변수에 명시한 관리자만 선택적으로 생성합니다.
  // 1.0ver-env-fix: 이미 같은 이름/연락처의 대회팀장 행이 있어도 전체관리자 행을 별도로 보장합니다.
  // 기존 개발용 기본값(관리자 / 01000000000)은 완전히 무시합니다.
  const adminName = safeStr(env.KCL_ADMIN_NAME);
  const adminPhone = normalizePhone(env.KCL_ADMIN_PHONE);
  const adminAffiliation = safeStr(env.KCL_ADMIN_AFFILIATION) || 'KCL';
  const isLegacyDefaultAdmin = adminName === '관리자' && adminPhone === '01000000000';
  if (adminName && adminPhone && !isLegacyDefaultAdmin) {
    const foundAdmin = await db.prepare(`
      SELECT id FROM operators
      WHERE name=? AND phone=?
        AND (account_type='ADMIN' OR access='ALL' OR role LIKE '%관리자%' OR role LIKE '%총괄%')
      LIMIT 1
    `).bind(adminName, adminPhone).first();
    if (foundAdmin && foundAdmin.id) {
      await db.prepare(`
        UPDATE operators
        SET account_type='ADMIN', access='ALL', role='관리자', affiliation=?, updated_at=?
        WHERE id=?
      `).bind(adminAffiliation, nowIso(), foundAdmin.id).run();
    } else {
      await db.prepare(`INSERT INTO operators (account_type, name, affiliation, phone, access, team_group, role, created_at, updated_at)
        VALUES ('ADMIN', ?, ?, ?, 'ALL', '', '관리자', ?, ?)`)
        .bind(adminName, adminAffiliation, adminPhone, nowIso(), nowIso()).run();
    }
  }
}

function resolveRpcHandler_(action,args,env,request){
  if(OPERATOR_ACCOUNT_ACTIONS.includes(action))return ()=>{
    const provider=smsSettings(env);
    return runOperatorAccountAction(action,args,{
      db:env.DB,ip:clientIp_(request),hash:sha256Hex_,
      limit:async(key,count,seconds)=>(await authRateLimit_(env,key,count,seconds)).ok,
      getActor:arg=>getActor(env,arg),hydrate:(name,phone)=>hydrateActorFromOperators_(env,{name,phone}),
      isAdmin:hasAdmin,isTeam:hasTeamLead,isAdminRow:operatorIsAdminRow_,
      competitionCodes:COMPETITION_CODES,
      isSystem:actor=>isSiteSystemAdmin_(env,actor),
      operatorType:row=>normalizeAccountType_(row.account_type,row.role),normalizePhone:normalizeSmsNumber,
      legacyCodeKey:LOGIN_SECURITY_SETTING_KEY,smsReady:provider.ready,
      proofSecret:mfaMaster_(env)||provider.secret,
      waitUntil:env.__kclWaitUntil,
      sms:(...values)=>sendSms_(env,...values),
      audit:(...values)=>logSecurityEvent_(env,...values),
      accessAudit:(...values)=>auditOperatorAccess(env.DB,request,...values),
      createSession:(actor,account)=>createOperatorCredentialSession_(env,actor,account,request)
    });
  };
  if(KCR_CLASS_ACTIONS.includes(action))return async ()=>{
    const actor=await getActor(env,args[1]);
    return runKcrClassAction(action,args[0],{
      env,actor,authArg:args[1],manager:!!actor&&!actor._paperEntry&&hasManageAccess(actor,'KCR'),allowed:!!actor&&!actor._paperEntry&&hasAccess(actor,'KCR'),
      deps:{now:()=>Date.now(),uuid,hash:sha256Hex_,equal:timingSafeEqual_,classCookie:env.__kcrClassCookie,smsReady:mfaSmsReady_(env),
        setClassSession:token=>{env.__kcrClassSetSession=token;},clearClassSession:()=>{env.__kcrClassClearSession=true;},
        limit:async(key,count,seconds)=>(await authRateLimit_(env,key,count,seconds)).ok,ip:await sha256Hex_(clientIp_(request)),
        sms:(to,text,meta)=>sendSms_(env,to,text,meta),audit:(...values)=>logSecurityEvent_(env,...values)}
    });
  };
  if(COMPETITION_PLANNING_ACTIONS.includes(action))return ()=>runCompetitionPlanningAction(action,args,{
    db:env.DB,now:nowIso,today:koreaDateKey_,hash:sha256Hex_,registryKey:REGISTRY_REVISION_SETTING_KEY,compareTie:compareTie_,
    rounds:code=>Object.hasOwn(COMPETITION_ROUNDS,code)?COMPETITION_ROUNDS[code]:null,
    authorize:(actor,code)=>requireManageActorForCode_(env,actor,code,'관리자 또는 담당 대회 팀장만 일정과 진출을 관리할 수 있습니다.'),
    canIdentify:(actor,code,round)=>!participantRoundPolicy_(code,round).identityHidden||actorCanSeeParticipantIdentity_(actor,code),
    participantSchedule:participantScheduleForRound_,
    eligibleParticipant:(row,code,round)=>round==='예선'?!kcrPrelimPending_(row):!!safeStr(participantRoundNumber_(row,code,round)),
    participantUnit:(row,code,round)=>code==='IKRC'?ikrcBlindUnitFromRow_(row,round)
      :round==='예선'?firstNonEmpty([row.prelim_cup_no,row.cup_no,row.sample_no,row.team_no,row.unique_no]):participantRoundNumber_(row,code,round),
    rank:(code,round)=>buildRankingData_(env,code,round,code==='KCR','',true)
  });
  const handlers = {
    ping: async () => ({ success: true, message: 'KCL Cloudflare API 연결 성공', now: nowIso() }),
    getConfig: () => getConfig(env,args[0]),
    getPaperEntryRoster: () => getPaperEntryRoster_(env,args[0],args[1]),
    getPaperEntryParticipants: () => getPaperEntryParticipants_(env,args[0],args[1]),
    createPaperEntrySessions: () => createPaperEntrySessions_(env,args[0],args[1]),
    getPaperEntryBootstrap: () => getPaperEntryBootstrap_(env,args[0]),
    getDebriefPreviewAccess: () => getDebriefPreviewAccess_(env,args[0]),
    getTeamLeadPreviewPolicy: () => getTeamLeadPreviewPolicy_(env,args[0]),
    setTeamLeadPreviewPolicy: () => setTeamLeadPreviewPolicy_(env,args[0],args[1]),
    getKtccFinalTeams: () => getKtccFinalTeams_(env, args[0]),
    getKtccFinalDecision: () => getKtccFinalDecision_(env, args[0], args[1]),
    setKtccFinalDecision: () => setKtccFinalDecision_(env, args[0], args[1]),
    getKtccHiddenMission: () => getKtccHiddenMission_(env, args[0], args[1]),
    setKtccHiddenMission: () => setKtccHiddenMission_(env, args[0], args[1]),
    getKcrStationEvaluationState: () => getKcrStationEvaluationState(env, args[0]),
    judgeLogin: () => judgeLogin(env, args[0], args[1], args[2], request),
    adminLogin: () => adminLogin(env, args[0], args[1], args[2], request),
    getAccountSecurityStatus: () => getAccountSecurityStatus_(env,args[0]),
    beginMfaEnrollment: () => beginMfaEnrollment_(env,args[0],args[1],request),
    beginSmsMfaEnrollment: () => beginSmsMfaEnrollment_(env,args[0],args[1],request),
    completeSmsMfaEnrollment: () => completeSmsMfaEnrollment_(env,args[0],args[1],request),
    resendMfaLoginSms: () => resendMfaLoginSms_(env,args[0],request),
    requestMfaManagementSms: () => requestMfaManagementSms_(env,args[0],request),
    completeMfaEnrollment: () => completeMfaEnrollment_(env,args[0],args[1],request),
    cancelMfaEnrollment: () => cancelMfaEnrollment_(env,args[0],args[1]),
    verifyMfaLogin: () => verifyMfaLogin_(env,args[0],request),
    changeMfaRecoveryCodes: () => changeMfaSettings_(env,args[0],args[1],false,request),
    disableAccountMfa: () => changeMfaSettings_(env,args[0],args[1],true,request),
    getAccountSecurityEvents: () => getAccountSecurityEvents_(env,args[0],request,args[1]),
    blockOperatorIp: () => changeOperatorIpBlock_(env,args[0],args[1],request,false),
    unblockOperatorIp: () => changeOperatorIpBlock_(env,args[0],args[1],request,true),
    getLoginSecurityStatus: () => getLoginSecurityStatus(env, args[0]),
    setLoginSecurityCode: () => setLoginSecurityCode(env, args[0], args[1]),
    deleteLoginSecurityCode: () => deleteLoginSecurityCode(env, args[0]),
    getAdminConsoleData: () => getAdminConsoleData(env, args[0], args[1]),
    getD1DailyUsage: () => getD1DailyUsage(env, args[0], args[1]),
    getOperationalHealth: () => getOperationalHealth(env, args[0]),
    updateCompetitionAdminSettings: () => updateCompetitionAdminSettings(env, args[0], args[1]),
    saveKcrStationSettings: () => saveKcrStationSettings(env, args[0], args[1]),
    upsertOperatorAccount: () => upsertOperatorAccount(env, args[0], args[1]),
    deleteOperatorAccount: () => deleteOperatorAccount(env, args[0], args[1]),
    listOperators: () => listOperators(env, args[0], args[1]),
    clearOperators: () => clearOperators(env, args[0], args[1]),
    getRegistryData: () => getRegistryData(env, args[0], args[1]),
    listParticipants: () => listParticipants(env, args[0], args[1]),
    upsertParticipant: () => upsertParticipant(env, args[0], args[1]),
    deleteParticipant: () => deleteParticipant(env, args[0], args[1]),
    getSelectiveResetOptions: () => getSelectiveResetOptions(env, args[0], args[1]),
    deleteSelectedParticipantData: () => deleteSelectedParticipantData(env, args[0], args[1]),
    deleteSelectedScoreData: () => deleteSelectedScoreData(env, args[0], args[1]),
    clearParticipants: () => clearParticipants(env, args[0], args[1]),
    clearScores: () => clearScores(env, args[0], args[1]),
    importParticipants: () => importParticipants(env, args[0], args[1]),
    importOperators: () => importOperators(env, args[0], args[1]),
    applyOperatorDateSchedule: () => applyOperatorDateSchedule(env, args[0], args[1]),
    bulkApplyOperatorEffectiveDate: () => bulkApplyOperatorEffectiveDate(env, args[0], args[1]),
    bulkUpdateOperatorAssignments: () => bulkUpdateOperatorAssignments(env, args[0], args[1]),
    previewRegistryBatch: () => previewRegistryBatch(env, args[0], args[1]),
    applyRegistryBatch: () => applyRegistryBatch(env, args[0], args[1]),
    restoreRegistryBatch: () => restoreRegistryBatch(env, args[0], args[1]),
    getRegistryTrash: () => getRegistryTrash(env, args[0], args[1]),
    saveRegistrySchedule: () => saveRegistrySchedule(env, args[0], args[1]),
    deleteRegistrySchedule: () => deleteRegistrySchedule(env, args[0], args[1]),
    assignRegistrySchedule: () => assignRegistrySchedule(env, args[0], args[1]),
    bulkUpdateParticipantPrelimDate: () => bulkUpdateParticipantPrelimDate(env, args[0], args[1]),
    getRegistrationTemplates: () => getRegistrationTemplates(),
    getParticipantAssignments: () => getParticipantAssignments(env, args[0], args[1]),
    getKcacPanel2027: () => manageKcac27_(env, args[0]),
    saveKcacPanel2027: () => manageKcac27_(env, args[1], args[0]),
    getKcacArtworkList: () => kcacArt27_(env,'list',args[0],args[1]),
    getKcacArtwork: () => kcacArt27_(env,'view',args[0],args[1]),
    saveKcacArtwork: () => kcacArt27_(env,'save',args[0],args[1]),
    checkIkrcFinalJudgeAccess: () => checkIkrcFinalJudgeAccess(env, args[0]),
    getParticipantRoundOrder: () => getParticipantRoundOrder(env, args[0], args[1]),
    saveParticipantRoundOrder: () => saveParticipantRoundOrder(env, args[0], args[1]),
    getStationCupParticipants: () => getStationCupParticipants(env, args[0], args[1], args[2]),
    getIkrcBlindAssignments: () => getIkrcBlindAssignments(env, args[0]),
    saveIkrcStationSettings: () => saveIkrcStationSettings(env, args[0], args[1]),
    saveIkrcBlindAssignments: () => saveIkrcBlindAssignments(env, args[0], args[1]),
    submitScores: () => submitScores(env, args[0], null, request),
    returnFinalEvaluations: () => returnFinalEvaluations(env, args[0], args[1]),
    resubmitFinalEvaluations: () => resubmitFinalEvaluations(env, args[0], args[1]),
    submitWithSignature: () => submitScores(env, args[0], args[1] || (args[0] && (args[0].signatureBase64 || args[0].signatureData || args[0].signature)), request),
    getReviewList: () => getReviewList(env, args[0], args[1]),
    getOfficialClock: () => officialClock_(env,args[0],args[1],false),
    resolveKcrRecheck: () => resolveKcrRecheck_(env,args[0],args[1]),
    getEventDesk: () => eventDesk_(env,args[0],args[1]),
    saveEventTarget: () => eventDesk_(env,args[0],args[1],true),
    setOfficialClock: () => officialClock_(env,args[0],args[1],true),
    deleteCalibrationRecords: () => deleteCalibrationRecords_(env, args[0], args[1], args[2]),
    getActiveReviewPresence: () => getActiveReviewPresence_(env, args[0], args[1]),
    setReviewPresence: () => setReviewPresence_(env, args[0], args[1]),
    getIkrcScoreHistory: () => getIkrcScoreHistory(env, args[0], args[1]),
    selectIkrcOfficialScore: () => selectIkrcOfficialScore(env, args[0], args[1]),
    updateReviewRow: () => updateReviewRow(env, args[0], args[1], args[2], args[3], args[4], args[5]),
    updateReviewStatus: () => updateReviewStatus(env, args[0], [args[1]], args[2], args[3], args[4]),
    updateReviewStatusBatch: () => updateReviewStatus(env, args[0], args[1], args[2], args[3], args[4]),
    deleteReviewRow: () => deleteReviewRow(env, args[0], args[1], args[3] || args[2], args[4]),
    getKbcFinalistPlan: () => getKbcFinalistPlan(env, args[0]),
    assignKbcFinalists: () => assignKbcFinalists(env, args[0], args[1]),
    getKbcFinalistSelection: () => getKbcFinalistSelection(env, args[0]),
    setKbcFinalistSelection: () => setKbcFinalistSelection(env, args[0], args[1]),
    getKbcMainTimetablePlan: () => getKbcMainTimetablePlan(env, args[0]),
    applyKbcMainTimetable: () => applyKbcMainTimetable(env, args[0], args[1]),
    getRanking: () => getRanking(env, args[0], args[1], args[2], args[3]),
    getCompetitionOpsAudit: () => getCompetitionOpsAudit_(env, args[0], args[1]),
    updateMocFinalResult: () => updateMocFinalResult_(env,args[0],args[1]),
    getRankingDetail: () => getRankingDetail(env, args[0], args[1], args[2], args[3], args[4]),
    getAdminDebriefPreviewOptions: () => getAdminDebriefPreviewOptions(env, args[0], args[1]),
    getAdminDebriefPreview: () => getAdminDebriefPreview(env, args[0], args[1], args[2], args[3], args[4]),
    getAdminDebriefPhase: () => getAdminDebriefPhase(env, args[0], args[1], args[2], args[3], args[4]),
    getDebriefPhase: () => getDebriefPhase(env, args[0], args[1]),
    getFinalReport: () => getFinalReport(env, args[0], args[1], args[2], args[3]),
    getScoreBackupReport: () => getScoreBackupReport(env, args[0], args[1]),
    beginAllCompetitionBackup: () => beginAllCompetitionBackup_(env,args[0],request),
    getAllCompetitionBackupPage: () => getAllCompetitionBackupPage_(env,args[0],args[1]),
    finishAllCompetitionBackup: () => finishAllCompetitionBackup_(env,args[0],args[1]),
    cancelAllCompetitionBackup: () => cancelAllCompetitionBackup_(env,args[0],args[1]),
    sendOTP: () => sendOTP(env, args[0], args[1], args[2], request, args[3]),
    verifyOTP: () => verifyOTP(env, args[0], args[1], args[2], args[3], request, args[4]),
    sendTestSMS: () => sendTestSMS(env, args[0], args[1], request),
    refreshAdminActor: () => refreshAdminActor(env, args[0]),
    logoutSession: () => logoutSession(env, args[0]),
    getRegistryLiveState: () => getRegistryLiveState(env, args[0], args[1], args[2]),
    getSystemStatus: () => getSystemStatus(env, args[0]),
    getSmsDiagnostics: () => getSmsDiagnostics_(env, args[0]),
    getSiteAppearance: () => getSiteAppearance_(env,args[0],args[1]),
    getJudgeScreenPreview: () => getJudgeScreenPreview_(env,args[0]),
    saveSiteIcon: () => saveSiteAppearance_(env,'icon',args[0],args[1]),
    saveSiteCopy: () => saveSiteAppearance_(env,'copy',args[0],args[1]),
    generateCuppingComment: () => generateCuppingComment(args[0]),
    generateKbcComment: () => generateKbcComment(args[0]),
    generateKcacComment: () => generateKcacComment(args[0]),
    generateMobComment: () => generateMobComment(args[0]),
    generateIkrcComment: () => generateIkrcComment(args[0]),
    getMobCalibrationParticipantNumbers: () => getMobCalibrationParticipantNumbers(env, args[0], args[1], args[2]),
    getMobCalibrationResultsByParticipant: () => getMobCalibrationResultsByParticipant(env, args[0], args[1], args[2], args[3]),
    markMobCalibrationChecked: () => markMobCalibrationChecked(env, args[0], args[1], args[2], args[3], args[4]),
    getIkrcSeedToCupConsole: () => getIkrcSeedToCupConsole(env, args[0]),
    saveIkrcSeedToCupMatch: () => saveIkrcSeedToCupMatch(env, args[0], args[1]),
    updateIkrcSeedToCupResult: () => updateIkrcSeedToCupResult(env, args[0], args[1], args[2], args[3]),
    deleteIkrcSeedRecord: () => deleteIkrcSeedRecord(env, args[0], args[1]),
    getIkrcCalibrationScopeOptions: () => getIkrcCalibrationScopeOptions(env, args[0]),
    getIkrcCalibrationCupNumbers: () => getIkrcCalibrationCupNumbers(env, args[0], args[1]),
    getIkrcCalibrationResultsByCup: () => getIkrcCalibrationResultsByCup(env, args[0], args[1], args[2]),
    markIkrcCalibrationChecked: () => markIkrcCalibrationChecked(env, args[0], args[1], args[2], args[3], args[4]),
    getIkrcOfficialCalibrationScopeOptions: () => getIkrcOfficialCalibrationScopeOptions(env, args[0]),
    getIkrcOfficialCalibrationCupNumbers: () => getIkrcOfficialCalibrationCupNumbers(env, args[0], args[1]),
    getIkrcOfficialCalibrationResultsByCup: () => getIkrcOfficialCalibrationResultsByCup(env, args[0], args[1], args[2]),
    finalizeIkrcStationEvaluation: () => finalizeIkrcStationEvaluation(env, args[0], args[1]),
    cleanupCompetitionSheetTabs: async () => ({ success: true, message: 'Cloudflare D1 기준으로 관리 중입니다. 별도 정리 작업은 필요하지 않습니다.', hiddenSheets: [] })
  };
  if(!Object.hasOwn(handlers,action))return null;
  return async ()=>{
    const paperActions=['getPaperEntryBootstrap','getConfig','getParticipantAssignments','getKcrStationEvaluationState','checkIkrcFinalJudgeAccess','getKtccFinalTeams','submitScores','submitWithSignature','getKcacSharedPhotos','getKcacArtwork'];
    if(!paperActions.includes(action)&&!/^generate(?:Cupping|Kbc|Kcac|Mob|Ikrc)Comment$/.test(action)&&containsPaperToken_(args))return {success:false,message:'이 권한은 선택한 심사위원의 수기 평가 입력에만 사용할 수 있습니다.'};
    if(['getReviewList','getRanking','getRankingDetail'].includes(action)){
      const code=safeStr(args[0]).toUpperCase();
      const diagnostics=action==='getReviewList'?{compact:!!args[1]?.compactReview,detail:safeStr(args[1]?.detailRowIndex)!==''}:{};
      // Route-only diagnostics: never log actors, tokens, identifiers or scores.
      console.info('KCL_RPC_READ',action,COMPETITION_CODES.includes(code)?code:'',diagnostics);
    }
    const auditAction=REGISTRY_SECURITY_ACTIONS_.get(action);
    if(!auditAction)return handlers[action]();
    const actor=await getActor(env,args[1]),result=await handlers[action]();
    if(result?.success&&actor&&!actor._paperEntry){
      const target=safeStr(args[0]?.target).toLowerCase();
      await auditOperatorAccess(env.DB,request,target==='admins'&&auditAction==='OPERATOR_REGISTRY_CHANGED'?'ADMIN_REGISTRY_CHANGED':auditAction,'SUCCESS',actor.name);
    }
    return result;
  };
}
function containsPaperToken_(args){
  const pending=[args];
  while(pending.length){
    const current=pending.pop();
    if(typeof current==='string'&&current.startsWith('paper-entry-'))return true;
    if(current&&typeof current==='object'){
      for(const key of Object.keys(current))pending.push(current[key]);
    }
  }
  return false;
}

const REGISTRY_SECURITY_ACTIONS_=new Map([
  ['saveKcacPanel2027','OPERATOR_REGISTRY_CHANGED'],
  ...['upsertOperatorAccount','deleteOperatorAccount','importOperators','applyOperatorDateSchedule','bulkApplyOperatorEffectiveDate','bulkUpdateOperatorAssignments','applyRegistryBatch','restoreRegistryBatch'].map(key=>[key,'OPERATOR_REGISTRY_CHANGED']),
  ...['clearOperators','clearParticipants','clearScores','deleteSelectedParticipantData','deleteSelectedScoreData'].map(key=>[key,'REGISTRY_RESET'])
]);

function effectiveCompetition_(row,today){
  if(!row)return row;
  const evaluation=evaluationAt(row.evaluation_plan,row.code,today);
  if(!evaluation)return row;
  return {...row,stored_round:row.current_round,current_round:evaluation.round||row.current_round,is_active:evaluation.open?1:0,evaluation};
}
async function readEvaluationCompetition_(env,code){
  const row=await env.DB.prepare(`SELECT competitions.*, ${evaluationPlanColumn} FROM competitions WHERE code=?`).bind(code).first();
  return effectiveCompetition_(row,row?.evaluation_plan?koreaDateKey_():'');
}
async function getConfig(env, actorArg) {
  if(safeStr(actorArg?.judgeToken).startsWith('paper-entry-')){const actor=await getActor(env,{judgeToken:actorArg.judgeToken});if(!actor?._paperEntry)return {success:false,message:'수기 입력 권한을 다시 확인해주세요.'};const cfg=await readEvaluationCompetition_(env,actor._paperEntry.code);return {success:true,configs:[rowToConfig(paperEntryConfig_(cfg,actor))]};}
  const rows = await env.DB.prepare(`SELECT competitions.*, ${evaluationPlanColumn},
    CASE WHEN code='IKRC' THEN EXISTS(SELECT 1 FROM system_settings WHERE setting_key=?) ELSE 0 END AS ikrc_final_roster_restricted
    FROM competitions ORDER BY id`).bind(IKRC_FINAL_JUDGE_ROSTER_KEY).all();
  const today=koreaDateKey_();
  return { success: true, configs: (rows.results || []).map(row=>rowToConfig(effectiveCompetition_(row,today))) };
}
const PAPER_ENTRY_KIND='FINAL_PAPER_ENTRY'; // Keep existing tickets valid across the all-round expansion.
function paperEntryOperatorFingerprint_(row){return JSON.stringify(['id','account_type','name','phone','access','team_group','role','effective_date'].map(key=>row[key]??null));}
async function paperEntryManager_(env,actorArg,code){
  const token=safeStr(actorArg&&actorArg.judgeToken);
  const session=token&&!token.startsWith('paper-entry-')?await env.DB.prepare('SELECT kind FROM sessions WHERE token=? AND expires_at>?').bind(token,nowIso()).first():null;
  if(!session||!['judge','admin'].includes(session.kind))return {error:{success:false,message:'팀장 계정으로 다시 로그인해주세요.'}};
  const auth=await requireManageActorForCode_(env,{judgeToken:token},code,'해당 대회 팀장 전용 기능입니다.');if(!auth.ok)return {error:auth.res};
  const rows=(await env.DB.prepare('SELECT * FROM operators WHERE phone=? ORDER BY id').bind(normalizePhone(auth.actor.phone)).all()).results||[];
  const authorities=operatorRowsForLogin_(rows,auth.actor.name,auth.actor.phone).filter(row=>operatorIsAdminRow_(row)||(normalizeAccountType_(row.account_type,row.role)==='TEAMLEAD'&&(accessCodes_(row.access).includes(code)||accessCodes_(row.access).includes('ALL'))));
  if(!authorities.length)return {error:{success:false,message:'해당 대회 팀장 권한을 확인해주세요.'}};
  return {actor:auth.actor,token,authorities};
}
function paperEntryTargetAllowed_(row,code){return row&&!/관리자|총괄|팀장|admin|teamlead/i.test(safeStr(row.role))&&['JUDGE','STAFF'].includes(normalizeAccountType_(row.account_type,row.role))&&(accessCodes_(row.access).includes(code)||accessCodes_(row.access).includes('ALL'));}
const PAPER_PARTICIPANT_COLUMNS=['id','competition_code','name','team_name','affiliation','phone','prelim_cup_no','main_cup_no','final_cup_no','extra_json','updated_at'];
function paperUnitKey_(value){const unit=safeStr(value).toUpperCase().replace(/\s+/g,'');return /^\d+$/.test(unit)?String(Number(unit)):unit;}
function paperParticipantFingerprint_(row){return JSON.stringify(PAPER_PARTICIPANT_COLUMNS.map(key=>row[key]??null));}
function paperParticipantUnit_(row,code,round){return code==='IKRC'?ikrcBlindUnitFromRow_(row,round):safeStr(participantRoundNumber_(row,code,round));}
function paperParticipantStation_(cfg,code,round,unit){
  if(!['KCR','IKRC'].includes(code))return null;
  const stations=code==='KCR'?kcrStationsForPurposeServer_(cfg,round,'competition'):ikrcStationsForPurposeServer_(cfg,round,'competition');
  const matches=stations.filter(station=>(code==='KCR'?kcrStationUnitsServer_(station):ikrcUnitsForStationsServer_([station]).map(item=>item.unit)).some(value=>paperUnitKey_(value)===paperUnitKey_(unit)));
  return matches.length===1?matches[0]:null;
}
async function paperParticipantOptions_(env,request,actor){
  const code=safeStr(request.competitionCode),round=safeStr(request.round),day=code==='KBC'&&round==='본선'?kbcMainDay_(request.day):'';
  const eventDate=code==='KBC'&&round==='본선'?normalizeEffectiveDate_(request.eventDate):'';
  if(!COMPETITION_ROUNDS[code]?.includes(round)||(code==='KBC'&&round==='본선'&&!day&&!eventDate))return {error:{success:false,message:'평가 라운드와 본선 날짜를 확인해주세요.'}};
  const cfg=await readEvaluationCompetition_(env,code);
  if(round==='본선'&&plannedFinalFormat(cfg)==='direct')return {error:{success:false,message:'MOC는 예선과 결선만 운영합니다.'}};
  let rows=(await env.DB.prepare('SELECT * FROM participants WHERE competition_code=? ORDER BY id').bind(code).all()).results||[];
  const panel27=code==='KCAC'?parseJson(await kcacPanel27_(env),null):null;
  const live=request.workflow==='kcac-live';
  if(live){
    if(code!=='KCAC'||!cfg?.is_active||round!==cfg.current_round)return {error:{success:false,message:'현재 열린 평가 단계가 아닙니다. 대회 설정을 확인해주세요.'}};
  }
  const teams=panel27||live?kcac27Assignments_(rows,panel27||{direct:true},round,actor):null;
  if((panel27||live)&&!teams)return {error:{success:false,message:'KCAC 컵 번호와 경기 순번을 확인해주세요.'}};
  if(code==='KCAC'&&!panel27)rows=dedupeKcacParticipantRows_(rows,round);
  rows=sortRoundParticipants_(sortParticipantRowsForCompetition_(rows,code),code,round).filter(row=>paperParticipantUnit_(row,code,round)&&!(code==='KCR'&&round==='예선'&&kcrPrelimPending_(row)));
  const counts=new Map();rows.forEach(row=>{const key=paperUnitKey_(paperParticipantUnit_(row,code,round));counts.set(key,(counts.get(key)||0)+1);});
  const policy=participantRoundPolicy_(code,round),hideIdentity=policy.identityHidden&&!actorCanSeeParticipantIdentity_(actor,code),targets=[];
  let excluded=0;
  for(const row of rows){
    if(eventDate?kbcAssignedEvaluationDate_(row,cfg)!==eventDate:day&&participantScheduleForRound_(row,round).day!==day)continue;
    const unit=paperParticipantUnit_(row,code,round),station=paperParticipantStation_(cfg,code,round,unit);
    if(counts.get(paperUnitKey_(unit))!==1||(['KCR','IKRC'].includes(code)&&!station)){excluded++;continue;}
    const name=hideIdentity?'':safeStr(code==='KTCC'?row.team_name||row.name:row.name);
    const affiliation=hideIdentity?'':safeStr(code==='KTCC'?ktccMemberSummaryFromRow_(row,parseJson(row.extra_json,{})):row.affiliation);
    const display=code==='KTCC'&&round!=='예선'?[name,affiliation?'팀원 '+affiliation:''].filter(Boolean).join(' · '):[(policy.numberLabel||'참가자번호')+' '+unit,name,affiliation,station?.label].filter(Boolean).join(' · ')+(hideIdentity?' · 블라인드':'');
    const key=await sha256Hex_(JSON.stringify([code,round,eventDate||day,paperParticipantFingerprint_(row),unit,station]));
    const team=teams?.get(normalizeKcacParticipantUnit_(unit));
    if(teams&&!team){excluded++;continue;}
    targets.push({key:live?await sha256Hex_(JSON.stringify([key,team.team,team.order,team.seats])):key,unit,name,affiliation,display,identityHidden:!!hideIdentity,stationId:station?.id||'',station,row,
      ...(team?{kcacSeats:team.seats,kcacDirect:!panel27}:{})});
  }
  return {targets,cfg,day,excluded};
}
function paperParticipantPublic_(target){if(!target)return null;const {row,station,...publicTarget}=target;return publicTarget;}
async function getPaperEntryParticipants_(env,request,actorArg){
  const checked=strictCompetitionCode_(request?.competitionCode,'수기 입력');if(checked.error)return checked.error;
  const manager=await paperEntryManager_(env,actorArg,checked.code);if(manager.error)return manager.error;
  const result=await paperParticipantOptions_(env,{...request,competitionCode:checked.code},manager.actor);if(result.error)return result.error;
  if(request.workflow==='kcac-live'){
    // Only the authenticated manager gets the panel status. No player names or marks.
    const saved=await env.DB.prepare("SELECT unit,review_status,json_extract(payload_json,'$.kcac27.seat') seat,json_extract(payload_json,'$.kcac27.operator') operator,json_extract(payload_json,'$.kcac27.pending') pending FROM scores WHERE competition_code='KCAC' AND round=?").bind(request.round).all();
    const status=new Map();
    for(const row of saved.results){
      if(!row.seat)continue;
      if(!status.has(row.unit))status.set(row.unit,{});
      status.get(row.unit)[row.seat]=returnedEvaluation_(row)?'반려':row.pending?'판정 대기':'완료';
    }
    return {success:true,round:request.round,participants:result.targets.map(({key,unit,kcacSeats,kcacDirect})=>{
      if(kcacDirect)for(const r of saved.results)if(r.seat&&r.unit===normalizeKcacParticipantUnit_(unit))kcacSeats[r.seat]=r.operator;
      return {key,unit,kcacSeats,kcacDirect,status:status.get(normalizeKcacParticipantUnit_(unit))||{}};
    })};
  }
  return {success:true,competitionCode:checked.code,round:request.round,day:result.day,participants:result.targets.map(paperParticipantPublic_),message:result.excluded?'번호 중복 또는 스테이션 연결이 확인되지 않은 선수는 제외했습니다. 등록·배정을 확인해주세요.':''};
}
function paperEntryConfig_(cfg,actor){
  if(!cfg||!actor?._paperEntry||actor._paperEntry.liveKcac)return cfg;
  const context=actor._paperEntry,options=parseJson(cfg.option_settings,{});
  if(context.code==='KBC'&&context.round==='본선'&&context.day)options.kbcMainDay=context.day;
  if(context.code==='MOB'){options.mobActiveParticipantDate='';options.mobParticipantDate='';}
  // Only the manager's scoped form may amend closed preliminary stations.
  // The live settings and ordinary judges' day locks remain untouched.
  if(context.code==='KCR'&&context.round==='예선'&&options.kcrStations)options.kcrStations={...options.kcrStations,closedPrelimDays:[]};
  if(context.participant?.station){
    const field=context.code==='KCR'?'kcrStations':'ikrcStations',original=options[field]||{},station={...context.participant.station};
    const number=Number(context.code==='IKRC'?context.participant.unit.split('-').at(-1):context.participant.unit);
    station.start=number;station.end=number;station.cupNumbers=[String(number)];
    options[field]={...original,stations:[station],byRound:{...(original.byRound||{}),[context.round]:[station]}};
    if(context.code==='KCR')options.kcrProcesses={...(options.kcrProcesses||{}),[safeStr(station.process).toLowerCase()]:true};
  }
  return {...cfg,current_round:context.round,is_active:1,evaluation:null,paper_event_date:context.eventDate||'',option_settings:JSON.stringify(options)};
}
async function getPaperEntryRoster_(env,request,actorArg){
  const checked=strictCompetitionCode_(request&&request.competitionCode,'수기 입력');if(checked.error)return checked.error;
  const code=checked.code,manager=await paperEntryManager_(env,actorArg,code);if(manager.error)return manager.error;
  const rows=(await env.DB.prepare('SELECT * FROM operators ORDER BY name,id').all()).results||[];
  let mainDates=[];
  const finalFormat=['IKRC','KTCC','MOC'].includes(code)?plannedFinalFormat(await readEvaluationCompetition_(env,code)):'';
  if(code==='KBC'){
    const cfg=await readEvaluationCompetition_(env,code);
    const registered=(await env.DB.prepare("SELECT * FROM participants WHERE competition_code='KBC' AND COALESCE(main_cup_no,'')<>''").all()).results||[];
    mainDates=[...new Set(registered.map(row=>kbcAssignedEvaluationDate_(row,cfg)).filter(Boolean))].sort();
  }
  return {success:true,competitionCode:code,rounds:finalFormat==='seed'?['예선']:finalFormat==='direct'?['예선','결선']:COMPETITION_ROUNDS[code],finalFormat,mainDates,judges:rows.filter(row=>paperEntryTargetAllowed_(row,code)).map(row=>({id:Number(row.id),name:safeStr(row.name),role:safeStr(row.role),team:safeStr(row.team_group),date:safeStr(row.effective_date)}))};
}
async function createPaperEntrySessions_(env,request,actorArg){
  const checked=strictCompetitionCode_(request&&request.competitionCode,'수기 입력');if(checked.error)return checked.error;
  const code=checked.code,manager=await paperEntryManager_(env,actorArg,code);if(manager.error)return manager.error;
  const round=safeStr(request.round),ids=request.operatorIds;
  const format=(round==='결선'&&['KTCC','IKRC'].includes(code)||round==='본선'&&code==='MOC')?plannedFinalFormat(await readEvaluationCompetition_(env,code)):'';
  if(format==='direct')return {success:false,message:'MOC는 예선과 결선만 운영합니다.'};
  if(format==='seed')return {success:false,message:'IKRC 결선은 Seed to Cup 운영에서 입력해주세요.'};
  const liveKcac=request.workflow==='kcac-live';
  if(liveKcac&&(code!=='KCAC'||!request.participantKey||!Array.isArray(ids)||ids.length!==1))return {success:false,message:'컵과 배정 심사위원 한 명을 선택해주세요.'};
  if(!COMPETITION_ROUNDS[code].includes(round)||!Array.isArray(ids)||!ids.length||ids.length>12||new Set(ids.map(Number)).size!==ids.length||(!liveKcac&&request.paperConfirmed!==true))return {success:false,message:'평가 라운드와 심사위원(최대 12명)을 선택하고 종이 평가표 확인에 체크해주세요.'};
  let participant=null;
  if(request.workflow==='participant-first'||request.participantKey){
    const choices=await paperParticipantOptions_(env,{...request,competitionCode:code},manager.actor);if(choices.error)return choices.error;
    participant=choices.targets.find(item=>item.key===request.participantKey);
    if(!participant)return {success:false,stale:true,message:'선수를 먼저 선택해주세요. 선수 등록·배정이 변경되었다면 목록을 새로 확인해주세요.'};
    if(participant.kcacSeats&&!participant.kcacDirect){
      const seats=participant.kcacSeats;
      if(!ids.every(id=>Object.values(seats).includes(Number(id))))return {success:false,message:'담당 심사팀에서만 선택해주세요.'};
      ids.sort((a,b)=>Number(Number(a)===seats.head)-Number(Number(b)===seats.head));
    }
    if(code==='KTCC'&&round==='결선'&&format!=='points'&&!KTCC_MATCH_STAGES.includes(request.ktccStage))return {success:false,message:'KTCC 경기 단계를 선택해주세요.'};
  }
  const targets=[];
  for(const id of ids){const row=await env.DB.prepare('SELECT * FROM operators WHERE id=?').bind(Number(id)).first();if(!paperEntryTargetAllowed_(row,code))return {success:false,message:'선택한 심사위원 명단이 변경되었습니다. 다시 선택해주세요.'};targets.push(row);}
  if(liveKcac&&targets.some(r=>normalizeAccountType_(r.account_type,r.role)!=='JUDGE'))return {success:false,message:'등록된 심사위원을 선택해주세요.'};
  if(new Set(targets.map(row=>operatorIdentityKey_(row.name,row.phone))).size!==targets.length)return {success:false,message:'같은 심사위원의 날짜별 등록이 중복 선택되었습니다. 사용할 등록 한 건만 선택해주세요.'};
  const created=nowIso(),expires=new Date(Date.now()+6*60*60*1000).toISOString(),entries=[],statements=[];
  for(const target of targets){
    const token='paper-entry-'+uuid(),context={code,round,day:code==='KBC'&&round==='본선'?kbcMainDay_(request.day):'',replaceExisting:true,managerToken:manager.token,targetId:Number(target.id),targetFingerprint:paperEntryOperatorFingerprint_(target),managerName:safeStr(manager.actor.name),managerIdentity:operatorIdentityKey_(manager.actor.name,manager.actor.phone),createdAt:created};
    if(liveKcac){context.liveKcac=true;context.replaceExisting=false;}
    if(participant){context.participant=participant;context.ktccStage=code==='KTCC'&&round==='결선'&&format!=='points'?request.ktccStage:'';}
    if(code==='KBC'&&round==='본선'&&participant)context.eventDate=normalizeEffectiveDate_(request.eventDate);
    const draftParts=[code,round,context.eventDate||context.day,context.targetId,context.managerIdentity];if(participant)draftParts.push([participant.row.id,participant.unit,context.ktccStage]);
    context.draftScope=await sha256Hex_(JSON.stringify(draftParts));
    statements.push(env.DB.prepare('INSERT INTO sessions(token,kind,payload_json,expires_at,created_at) VALUES(?,?,?,?,?)').bind(token,PAPER_ENTRY_KIND,JSON.stringify(context),expires,created));
    entries.push({token,operatorId:Number(target.id),name:safeStr(target.name),role:safeStr(target.role)});
  }
  await env.DB.batch(statements);return {success:true,entries,participant:paperParticipantPublic_(participant)};
}
async function paperEntryActor_(env,context,token){
  const manager=await paperEntryManager_(env,{judgeToken:context.managerToken},context.code);if(manager.error)return null;
  const target=await env.DB.prepare('SELECT * FROM operators WHERE id=?').bind(context.targetId).first();
  if(!paperEntryTargetAllowed_(target,context.code)||paperEntryOperatorFingerprint_(target)!==context.targetFingerprint)return null;
  let participantConfigSnapshot='';
  if(context.participant){
    const row=await env.DB.prepare('SELECT * FROM participants WHERE id=? AND competition_code=?').bind(context.participant.row.id,context.code).first();
    if(!row||paperParticipantFingerprint_(row)!==paperParticipantFingerprint_(context.participant.row))return null;
    const cfg=await env.DB.prepare('SELECT * FROM competitions WHERE code=?').bind(context.code).first();
    const station=paperParticipantStation_(cfg,context.code,context.round,context.participant.unit);
    if(JSON.stringify(station)!==JSON.stringify(context.participant.station))return null;
    participantConfigSnapshot=cfg.option_settings;
  }
  const type=normalizeAccountType_(target.account_type,target.role),code=context.code;
  return {name:target.name,judgeName:target.name,phone:normalizePhone(target.phone),role:target.role,type,accountType:type,access:code,teamGroup:target.team_group||'',teamMap:{[code]:target.team_group||''},roleMap:{[code]:target.role},accountTypeMap:{[code]:type},affiliation:target.affiliation||'',judgeToken:token,paperEntry:true,
    operatorRows:[{rowIndex:target.id,accountType:type,access:code,role:target.role,teamGroup:target.team_group||'',effectiveDate:''}],
    _paperEntry:{...context,participantConfigSnapshot,ticketToken:token,target,authorities:manager.authorities}};
}
async function getPaperEntryBootstrap_(env,token){
  const actor=await getActor(env,{judgeToken:token});if(!actor?._paperEntry)return {success:false,message:'수기 입력 권한이 만료되었거나 변경되었습니다. 팀장 화면에서 다시 열어주세요. 작성 내용은 이 기기에 유지됩니다.'};
  const context=actor._paperEntry,cfg=await env.DB.prepare('SELECT * FROM competitions WHERE code=?').bind(context.code).first();
  const { _paperEntry,...profile}=actor;
  const participant=paperParticipantPublic_(context.participant);
  if(context.code==='KCAC'&&participant)Object.assign(participant,{name:'',affiliation:'',display:participant.unit+'번 컵',identityHidden:true});
  return {success:true,actor:profile,config:rowToConfig(paperEntryConfig_(cfg,actor)),draftScope:context.draftScope,participant,ktccStage:context.ktccStage||''};
}
function paperEntryScoreGuard_(context){
  const columns=['id','account_type','name','phone','access','team_group','role','effective_date'];
  const condition=row=>({sql:'EXISTS(SELECT 1 FROM operators WHERE '+columns.map(key=>key+' IS ?').join(' AND ')+')',params:columns.map(key=>row[key]??null)});
  const target=condition(context.target),managers=context.authorities.map(condition);
  const guard={sql:target.sql+' AND ('+managers.map(item=>item.sql).join(' OR ')+') AND EXISTS(SELECT 1 FROM sessions WHERE token=? AND expires_at>?) AND EXISTS(SELECT 1 FROM sessions WHERE token=? AND kind=? AND expires_at>?)',params:[...target.params,...managers.flatMap(item=>item.params),context.managerToken,nowIso(),context.ticketToken,PAPER_ENTRY_KIND,nowIso()]};
  if(context.participant){guard.sql+=' AND EXISTS(SELECT 1 FROM participants WHERE '+PAPER_PARTICIPANT_COLUMNS.map(key=>key+' IS ?').join(' AND ')+')';guard.params.push(...PAPER_PARTICIPANT_COLUMNS.map(key=>context.participant.row[key]??null));
    if(context.participant.station){guard.sql+=' AND EXISTS(SELECT 1 FROM competitions WHERE code=? AND option_settings IS ?)';guard.params.push(context.code,context.participantConfigSnapshot);}}
  return guard;
}
async function getKtccFinalTeams_(env, actorArg) {
  const auth=await requireActorForCode_(env,actorArg,'KTCC','KTCC 팀 목록 조회 권한이 없습니다.');
  if(!auth.ok)return auth.res;
  const rows=(await env.DB.prepare("SELECT * FROM participants WHERE competition_code='KTCC' AND COALESCE(final_cup_no,'')<>'' ORDER BY id").all()).results||[];
  return {success:true,teams:rows.map(row=>({id:Number(row.id),number:safeStr(row.final_cup_no),name:safeStr(row.team_name||row.name),members:ktccMemberSummaryFromRow_(row,parseJson(row.extra_json,{}))}))};
}
async function ktccFinalDecisionContext_(env, request, actorArg, action='진출 판정') {
  const auth=await requireActorForCode_(env,actorArg,'KTCC','KTCC '+action+' 권한이 없습니다.');
  if(!auth.ok)return {error:auth.res};
  if(!hasManageAccess(auth.actor,'KTCC'))return {error:{success:false,message:action+'은 KTCC 팀장·관리자만 변경할 수 있습니다.'}};
  if(plannedFinalFormat(await readEvaluationCompetition_(env,'KTCC'))==='points')return {error:{success:false,message:'점수 순위 결선은 별도 진출 판정과 히든미션을 사용하지 않습니다.'}};
  const ref=parseReviewRowRef_(request&&request.rowIndex),row=ref.id?await env.DB.prepare("SELECT * FROM scores WHERE id=? AND competition_code='KTCC'").bind(ref.id).first():null;
  if(!row||!finalOfficialEvaluation_(row))return {error:{success:false,message:'KTCC 결선 공식 평가를 찾지 못했습니다.'}};
  const payload=parseJson(row.payload_json,{}),index=Number(ref.payloadRowIndex)||0;
  if(!Array.isArray(payload.rows)||!payload.rows[index])return {error:{success:false,message:'판정할 팀의 평가 행을 찾지 못했습니다.'}};
  return {row,payload,index,extra:extractExtraSingleRow_(payload,'KTCC',index),revision:await finalEvaluationRevision_(row),actor:auth.actor};
}
function ktccFinalDecisionResponse_(context) {
  return {success:true,rowIndex:context.payload.rows.length>1?context.row.id+':'+context.index:context.row.id,revision:context.revision,teamName:safeStr(context.extra['팀명']||context.row.participant_name),stage:safeStr(context.extra['토너먼트 단계']),opponent:safeStr(context.extra['상대팀']),result:safeStr(context.extra['진출판정']),total:context.row.total_score,endTime:safeStr(context.extra['종료시간'])};
}
async function getKtccFinalDecision_(env, request, actorArg) {
  const context=await ktccFinalDecisionContext_(env,request,actorArg);
  return context.error||ktccFinalDecisionResponse_(context);
}
async function setKtccFinalDecision_(env, request, actorArg) {
  const context=await ktccFinalDecisionContext_(env,request,actorArg);
  if(context.error)return context.error;
  if(!request||!Object.prototype.hasOwnProperty.call(request,'result'))return {success:false,message:'저장할 진출 판정을 선택해주세요.'};
  const result=safeStr(request.result);
  if(!['','진출','탈락','순위결정'].includes(result))return {success:false,message:'올바른 진출 판정을 선택해주세요.'};
  if(!request.revision||request.revision!==context.revision)return {success:false,stale:true,message:'평가 또는 판정이 변경되었습니다. 다시 열어 최신 기록을 확인해주세요.'};
  const payload=context.payload,row=payload.rows[context.index],old=context.row;
  if(!result&&payload.rows.length>1&&safeStr(payload.extraFields&&payload.extraFields['진출판정'])){
    // Preserve inherited legacy decisions before clearing this row's shared fallback.
    const decisions=payload.rows.map((entry,i)=>safeStr(extractExtraSingleRow_(payload,'KTCC',i)['진출판정']));
    payload.rows.forEach((entry,i)=>{if(i!==context.index)entry.extraFields={...(entry.extraFields||{}),'진출판정':decisions[i]};});
    payload.extraFields={...(payload.extraFields||{}),'진출판정':''};
  }
  row.extraFields={...(row.extraFields||{}),'진출판정':result};
  const col=dataHeadersForCompetition_('KTCC').indexOf('진출판정');
  if(Array.isArray(row.data)&&row.data.length>col&&col>=0)row.data[col]=result;
  if(payload.rows.length===1)payload.extraFields={...(payload.extraFields||{}),'진출판정':result};
  const serialized=JSON.stringify(payload);
  const saved=await env.DB.prepare("UPDATE scores SET payload_json=? WHERE id=? AND competition_code='KTCC' AND payload_json=? AND review_status IS ? AND total_score IS ?")
    .bind(serialized,old.id,old.payload_json,old.review_status,old.total_score).run();
  if(!Number(saved.meta&&saved.meta.changes))return {success:false,stale:true,message:'다른 수정이 먼저 저장되었습니다. 다시 열어 확인해주세요.'};
  context.row={...old,payload_json:serialized};context.extra={...context.extra,'진출판정':result};context.revision=await finalEvaluationRevision_(context.row);
  return {...ktccFinalDecisionResponse_(context),message:'진출 판정을 저장했습니다. 평가 점수·시간은 그대로 유지됩니다.'};
}
// A manager-owned supplement, not a rewrite of signed section scores. Each
// result belongs to one submitted final team/match; no preliminary fallback.
const KTCC_HIDDEN_MISSION_KIND = 'KTCC_HIDDEN_MISSION';
const KTCC_MATCH_STAGES = ['8강','4강','결승','순위결정'];
function ktccMatchStage_(item) {
  const stage=safeStr(item&&item['토너먼트 단계']);
  if(/^(최종|최종결선|결선|final)$/i.test(stage.replace(/\s/g,'')))return '결승';
  // Legacy final sheets omitted the stage. Only a validated manager-owned
  // hidden-mission result identifies those sheets as the final; never infer
  // a stage from team names, scores, timestamps or an untrusted payload flag.
  if(!stage)return item?.ktccHiddenMission?.recorded?'결승':'미지정';
  return KTCC_MATCH_STAGES.includes(stage)?stage:'기타';
}
function ktccStageLevel_(stage){return ({'8강':1,'4강':2,'순위결정':2.5,'결승':3})[stage]||0;}
function ktccLatestOfficialItem_(rows){
  const finalRows=(rows||[]).filter(item=>roundName_(item.round||item['라운드'],'')==='결선');
  if(!finalRows.length)return latestOfficialItem_(rows);
  const level=Math.max(...finalRows.map(item=>ktccStageLevel_(ktccMatchStage_(item))));
  return latestOfficialItem_(finalRows.filter(item=>ktccStageLevel_(ktccMatchStage_(item))===level));
}
function ktccTournamentStageResults_(items){
  const rows=officialScoreItemsForOutput_('KTCC',(items||[]).filter(item=>roundName_(item.round||item['라운드'],'')==='결선'&&shouldCountItemInRanking_('KTCC',item)));
  const stages=new Map();
  for(const row of rows){const stage=ktccMatchStage_(row);if(!stages.has(stage))stages.set(stage,[]);stages.get(stage).push(row);}
  const nextStage={'8강':'4강','4강':'결승'},expected={'4강':4,'결승':2};
  const result=[];
  for(const stage of [...KTCC_MATCH_STAGES,'미지정','기타']){
    const list=(stages.get(stage)||[]).slice().sort((a,b)=>Number(itemOfficialDq_(a))-Number(itemOfficialDq_(b))
      ||(rankingScoreFromItem_(b)??0)-(rankingScoreFromItem_(a)??0)||itemEndTimeSeconds_(a)-itemEndTimeSeconds_(b)||itemNumber_(a).localeCompare(itemNumber_(b),'ko'));
    list.forEach((item,index)=>{
      const unit=itemNumber_(item),next=nextStage[stage],nextRows=stages.get(next)||[];
      const enteredNext=nextRows.some(row=>itemNumber_(row)===unit);
      const decision=safeStr(item['진출판정']),recorded=['진출','탈락','순위결정'].includes(decision)?decision:'';
      const disqualified=itemOfficialDq_(item);
      const advancement=disqualified?'실격':recorded|| (enteredNext?'진출':next&&nextRows.length===expected[next]?'탈락':'');
      result.push({round:'결선',unit,ktccStage:stage,rank:disqualified?'실격':index+1,totalInRound:list.length,
        totalScore:disqualified?0:rankingScoreFromItem_(item)??0,advancement,nextStage:advancement==='진출'?next||'':'',
        finalResult:stage==='결승'&&!disqualified?(index===0?'우승':index===1?'준우승':'경기 종료'):'',disqualified});
    });
  }
  return result;
}
function ktccStageScope_(code, round, value) {
  const stage=safeStr(value);
  if(!stage)return {stage:''};
  if(code!=='KTCC'||round!=='결선'||![...KTCC_MATCH_STAGES,'미지정','기타'].includes(stage))
    return {error:{success:false,message:'KTCC 결선의 경기 단계를 다시 선택해주세요.'}};
  return {stage};
}
function ktccHiddenMissionToken_(id, index=0) { return KTCC_HIDDEN_MISSION_KIND+':'+id+':'+index; }
function ktccHiddenMissionBinding_(id, round, unit, extra, submittedAt) {
  return JSON.stringify([String(id),roundName_(round,''),safeStr(unit),safeStr(extra['토너먼트 단계']),safeStr(extra['매치번호']),safeStr(submittedAt)]);
}
async function ktccHiddenMissionRevision_(ctx, rawJson='') {
  return sha256Hex_(JSON.stringify([await finalEvaluationRevision_(ctx.row),ctx.binding,ctx.row.disqualified,rawJson]));
}
async function ktccHiddenMissionContext_(env, request, actorArg) {
  const ctx=await ktccFinalDecisionContext_(env,request,actorArg,'히든미션');
  if(ctx.error)return ctx;
  if(roundName_(ctx.row.round,'')!=='결선')return {error:{success:false,message:'히든미션은 KTCC 결선에만 기록할 수 있습니다.'}};
  ctx.token=ktccHiddenMissionToken_(ctx.row.id,ctx.index);
  ctx.old=await env.DB.prepare('SELECT payload_json FROM sessions WHERE token=? AND kind=?').bind(ctx.token,KTCC_HIDDEN_MISSION_KIND).first();
  ctx.binding=ktccHiddenMissionBinding_(ctx.row.id,ctx.row.round,ctx.row.unit,ctx.extra,ctx.row.submitted_at);
  ctx.mission=parseJson(ctx.old&&ctx.old.payload_json,{});
  if(ctx.mission.binding!==ctx.binding)ctx.mission={};
  ctx.revision=await ktccHiddenMissionRevision_(ctx,ctx.old?ctx.old.payload_json:'');
  return ctx;
}
function ktccHiddenMissionResponse_(ctx) {
  const result=['correct','incorrect'].includes(ctx.mission.result)?ctx.mission.result:'';
  const points=result==='correct'?4:0;
  const base=canonicalScoreForPayload_('KTCC',ctx.payload,ctx.index)??Number(ctx.row.total_score||0);
  const disqualified=!!ctx.row.disqualified||isDisqualifiedValue_(ctx.extra['실격여부']);
  return {success:true,rowIndex:ctx.payload.rows.length>1?ctx.row.id+':'+ctx.index:ctx.row.id,revision:ctx.revision,
    teamName:safeStr(ctx.extra['팀명']||ctx.row.participant_name),stage:safeStr(ctx.extra['토너먼트 단계']),opponent:safeStr(ctx.extra['상대팀']),
    result,recorded:!!result,points,baseScore:disqualified?0:base,totalScore:disqualified?0:base+points,
    endTime:safeStr(ctx.extra['종료시간']),disqualified,returned:returnedEvaluation_(ctx.row)};
}
async function getKtccHiddenMission_(env, request, actorArg) {
  const ctx=await ktccHiddenMissionContext_(env,request,actorArg);
  return ctx.error||ktccHiddenMissionResponse_(ctx);
}
async function setKtccHiddenMission_(env, request, actorArg) {
  const ctx=await ktccHiddenMissionContext_(env,request,actorArg);
  if(ctx.error)return ctx.error;
  if(!request||!Object.prototype.hasOwnProperty.call(request,'result')||!['','correct','incorrect'].includes(request.result))
    return {success:false,message:'미기록·정답(4점)·오답(0점) 중에서 선택해주세요.'};
  if(!request.revision||request.revision!==ctx.revision)return {success:false,stale:true,message:'평가 또는 히든미션 결과가 변경되었습니다. 다시 불러와 확인해주세요.'};
  const mission={competitionCode:'KTCC',round:'결선',binding:ctx.binding,result:request.result,points:request.result==='correct'?4:0,
    updatedAt:nowIso(),updatedBy:safeStr(ctx.actor.name),version:uuid()};
  const json=JSON.stringify(mission),old=ctx.row;
  // Both source evaluation and supplement are checked atomically. A tombstone
  // for "미기록" prevents stale clients from restoring a result after reset.
  const prior=ctx.old?'EXISTS(SELECT 1 FROM sessions WHERE token=? AND kind=? AND payload_json=?)':'NOT EXISTS(SELECT 1 FROM sessions WHERE token=?)';
  const saved=await env.DB.prepare('INSERT OR REPLACE INTO sessions(token,kind,payload_json,expires_at,created_at) SELECT ?,?,?,?,? WHERE '+prior+
    " AND EXISTS(SELECT 1 FROM scores WHERE id=? AND competition_code='KTCC' AND round='결선' AND payload_json=? AND review_status IS ? AND total_score IS ? AND disqualified IS ? AND unit IS ? AND submitted_at IS ?)")
    .bind(ctx.token,KTCC_HIDDEN_MISSION_KIND,json,'2035-12-31T23:59:59.000Z',nowIso(),ctx.token,...(ctx.old?[KTCC_HIDDEN_MISSION_KIND,ctx.old.payload_json]:[]),
      old.id,old.payload_json,old.review_status,old.total_score,old.disqualified,old.unit,old.submitted_at).run();
  if(!Number(saved.meta&&saved.meta.changes))return {success:false,stale:true,message:'다른 수정이 먼저 저장되었습니다. 다시 불러와 확인해주세요.'};
  ctx.mission=mission;ctx.revision=await ktccHiddenMissionRevision_(ctx,json);
  return {...ktccHiddenMissionResponse_(ctx),message:'히든미션 결과를 저장했습니다.'};
}
async function applyKtccHiddenMissions_(env, items, applyTotal=false) {
  // Never accept client-supplied supplement/derived fields from score payloads.
  for(const item of items||[])for(const key of ['ktccHiddenMission','기존 평가점수','히든미션 결과','히든미션 점수'])delete item[key];
  const eligible=(items||[]).filter(item=>finalOfficialEvaluation_(item)&&roundName_(item.round||item['라운드'],'')==='결선');
  if(!eligible.length)return;
  const records=(await env.DB.prepare('SELECT token,payload_json FROM sessions WHERE kind=?').bind(KTCC_HIDDEN_MISSION_KIND).all()).results||[];
  const map=new Map(records.map(row=>[row.token,parseJson(row.payload_json,{})]));
  for(const item of eligible){
    const record=map.get(ktccHiddenMissionToken_(item.scoreRowId,item.payloadRowIndex));
    if(!record||record.binding!==ktccHiddenMissionBinding_(item.scoreRowId,item.round,item.unit,item,item.submittedAt)||!['correct','incorrect'].includes(record.result))continue;
    const base=Number(item['총점']||0),points=record.result==='correct'?4:0;
    item.ktccHiddenMission={recorded:true,result:record.result,points,baseScore:base,totalScore:itemOfficialDq_(item)?0:base+points};
    if(!applyTotal)continue;
    item['기존 평가점수']=base;item['히든미션 결과']=record.result==='correct'?'정답':'오답';item['히든미션 점수']=points;
    item['총점']=item['최종점수']=item.totalScore=item.ktccHiddenMission.totalScore;
  }
}
async function ktccOpponentError_(env, payload, rowIndex) {
  const extra=extractExtraSingleRow_(payload,'KTCC',rowIndex),id=Number(extra['상대팀ID']),name=safeStr(extra['상대팀']);
  if(!id&&!name)return '';
  const teams=(await env.DB.prepare("SELECT id,name,team_name,final_cup_no FROM participants WHERE competition_code='KTCC' AND COALESCE(final_cup_no,'')<>''").all()).results||[];
  const target=teams.filter(row=>id?Number(row.id)===id:safeStr(row.team_name||row.name)===name);
  if(target.length!==1||safeStr(target[0].team_name||target[0].name)!==name)return '상대팀 목록이 변경되었습니다. 결선팀 목록에서 상대팀을 다시 선택해주세요. 입력 내용은 유지됩니다.';
  if(safeStr(target[0].final_cup_no)===safeStr(extra['팀번호']))return '평가 대상 팀을 상대팀으로 선택할 수 없습니다.';
  return '';
}
async function kcrOwnCompletionRows_(env, actor, round) {
  const identity = operatorIdentityKey_(actor.name || actor.judgeName || actor.operatorName || '', normalizePhone(actor.phone));
  // Fetch modern records for this identity only. Keep legacy fallback ownership
  // checks, without loading every judge's full comment payload on each refresh.
  const result = await env.DB.prepare(`SELECT id, unit, mode, judge_name, submitted_at, payload_json FROM scores
    WHERE competition_code=? AND round=? AND (
      json_extract(payload_json, '$.operatorIdentityKey')=? OR json_extract(payload_json, '$.judgeIdentityKey')=? OR
      json_extract(payload_json, '$.judge.operatorIdentityKey')=? OR json_extract(payload_json, '$.judge.identityKey')=? OR
      (COALESCE(json_extract(payload_json, '$.operatorIdentityKey'), '')='' AND COALESCE(json_extract(payload_json, '$.judgeIdentityKey'), '')=''
       AND COALESCE(json_extract(payload_json, '$.judge.operatorIdentityKey'), '')='' AND COALESCE(json_extract(payload_json, '$.judge.identityKey'), '')='')
    ) ORDER BY id DESC`)
    .bind('KCR', round, identity, identity, identity, identity).all();
  return (result.results || []).filter(row => scoreOwnedByActor_(row, actor));
}
function kcrCompletedUnits_(rows, calibration, station) {
  return new Set((rows || []).filter(row => {
    if (isCalibrationMode_(row.mode) !== !!calibration) return false;
    return !calibration || kcrReviewStationMatches_({payload:station}, {payload:parseJson(row.payload_json, {})});
  }).map(row => safeStr(row.unit)));
}
// Daily practice uses the existing comparison/duplicate namespace, not a
// station in competition settings. ':' cannot occur in a configured station ID.
function kcrPracticeSession_(own,round) {
  const day=koreaDateKey_();
  const id='practice:'+day;
  const done=kcrCompletedUnits_(own,true,{stationId:id});
  const firstCup=1+Math.max(0,...Array.from(done,Number).filter(Number.isSafeInteger));
  return {id,round,firstCup,label:day+' 켈리브레이션',prefix:'',process:'켈리브레이션',practice:true};
}
async function getKcrStationEvaluationState(env, actorArg) {
  const auth = await requireActorForCode_(env, actorArg, 'KCR', 'KCR 평가 목록 조회 로그인이 필요합니다.');
  if (!auth.ok) return auth.res;
  const config = await getConfig(env,{judgeToken:auth.actor.judgeToken});
  const cfg = config.configs.find(item => item.code === 'KCR');
  if(cfg&&auth.actor._paperEntry)cfg.currentRound=auth.actor._paperEntry.round;
  if (!cfg) return {success:false, message:'KCR 대회 설정을 찾지 못했습니다.'};
  const round = normalizeRoundForCompetition_('KCR', cfg.currentRound);
  if(actorArg?.directCalibration===true){
    if(auth.actor._paperEntry)return {success:false,message:'수기 입력에서는 공식 평가만 가능합니다.'};
    const own=await kcrOwnCompletionRows_(env,auth.actor,round);
    return {success:true,calibration:kcrPracticeSession_(own,round)};
  }
  const closed = kcrClosedPrelimStations_(cfg);
  const own = (await kcrOwnCompletionRows_(env, auth.actor, round)).filter(row => hasManageAccess(auth.actor,'KCR') || !kcrClosedScore_(row,closed));
  const stations = kcrStationSettingsServer_(cfg).filter(station => hasManageAccess(auth.actor,'KCR') || round !== '예선' || !closed.some(item=>item.id===station.id)).map(station => ({
    stationId:station.id,
    calibrationUnits:[...kcrCompletedUnits_(own, true, {stationId:station.id, stationLabel:station.label, stationPrefix:station.prefix})]
  }));
  // Only completion identifiers are exposed; never peer scores, names or comments.
  const participants = hasAdmin(auth.actor)
    ? (await env.DB.prepare('SELECT * FROM participants WHERE competition_code=? ORDER BY id').bind('KCR').all()).results
      .map(row => ({number:safeStr(participantRoundNumber_(row, 'KCR', round)), name:row.name || '', affiliation:row.affiliation || ''})).filter(row => row.number)
    : [];
  return {...config, completion:{round, officialUnits:auth.actor._paperEntry?.replaceExisting?[]:[...kcrCompletedUnits_(own, false)], stations, participants}};
}
function rowToConfig(r) {
  return {
    ...(r.code==='KCAC'?{kcacYear:2027}:{}),
    rowIndex: r.id,
    code: r.code,
    name: r.name,
    isActive: !!r.is_active,
    currentRound: r.current_round || '',
    sheetName: r.sheet_name || r.code,
    debriefing: !!r.debriefing,
    debriefingPhases: debriefPublicationPhases_(r),
    smsPrefix: r.sms_prefix || r.code,
    optionSettings: parseJson(r.option_settings, {}),
    ...(plannedFinalFormat(r)?{finalFormat:plannedFinalFormat(r)}:{}),
    ...(r.evaluation ? {evaluationMode:r.evaluation.mode} : {}),
    ...(r.paper_event_date||r.evaluation?.eventDate ? {evaluationDate:r.paper_event_date||r.evaluation.eventDate} : {}),
    ...(r.ikrc_final_roster_restricted ? {ikrcFinalRosterRestricted:true} : {})
  };
}
function debriefPublicationPhases_(cfg) {
  cfg=cfg||{};
  const rounds=plannedFinalFormat(cfg)==='direct'||cfg.finalFormat==='direct'?['예선','결선']:COMPETITION_ROUNDS[safeStr(cfg.code).toUpperCase()]||[];
  const rawOptions=cfg.optionSettings||parseJson(cfg.option_settings,{});
  const options=rawOptions&&typeof rawOptions==='object'&&!Array.isArray(rawOptions)?rawOptions:{};
  // Existing event-wide switches now open post-preliminary reports only.
  // Preliminary records are retained and require an explicit manager release.
  if(!Object.prototype.hasOwnProperty.call(options,'debriefingPhases'))return rounds.filter(round=>round!=='예선');
  return Array.isArray(options.debriefingPhases)?rounds.filter(round=>options.debriefingPhases.includes(round)):[];
}
function debriefPhaseClosed_(phase) {
  return {success:false,code:'DEBRIEF_PHASE_CLOSED',message:phase?`${phase} 디브리핑은 현재 공개되지 않았습니다. 공개된 평가 구분을 선택해주세요.`:'현재 공개된 평가 구분이 없습니다. 운영팀의 공개 이후 다시 확인해주세요.'};
}


function timingSafeEqual_(a, b) {
  const aa = String(a ?? '');
  const bb = String(b ?? '');
  let diff = aa.length ^ bb.length;
  const len = Math.max(aa.length, bb.length);
  for (let i = 0; i < len; i++) {
    diff |= (aa.charCodeAt(i) || 0) ^ (bb.charCodeAt(i) || 0);
  }
  return diff === 0;
}

async function buildActorFromOperatorIdentity_(env, name, phone) {
  name = safeStr(name); phone = normalizePhone(phone);
  if (!name || !phone) return null;
  if (name === '관리자' && phone === '01000000000') return null;
  const rows = await env.DB.prepare('SELECT * FROM operators WHERE phone=? ORDER BY id').bind(phone).all();
  const list = operatorRowsForLogin_(rows.results || [], name, phone);
  if (!list.length || !list.some(row => operatorIsAdminRow_(row))) return null;
  const hydrated = await hydrateActorFromOperators_(env, { name, judgeName: name, phone });
  if (!hydrated || !hasAdmin(hydrated)) return null;
  hydrated.success = true;
  return hydrated;
}

async function adminLogin(env, adminId, password, secretCode, request = null, verificationOnly = false) {
  if(await operatorAccountOnly(env.DB))return operatorPasswordRequired_();
  adminId = safeStr(adminId);
  password = safeStr(password);
  secretCode = safeStr(secretCode);
  if (!adminId) return { success: false, message: '아이디를 입력해주세요.' };
  if (!password) return { success: false, message: '비밀번호를 입력해주세요.' };
  if (!secretCode) return { success: false, message: '시크릿 코드를 입력해주세요.' };

  const idKey = await sha256Hex_(adminId.toLowerCase());
  const idLimit = await authRateLimit_(env, 'admin-login-id:' + idKey, 15, 10 * 60);
  const ipLimit = await authRateLimit_(env, 'admin-login-ip:' + await sha256Hex_(clientIp_(request) || 'unknown'), 60, 10 * 60);
  if (!idLimit.ok || !ipLimit.ok) {
    await auditOperatorAccess(env.DB,request,'OPERATOR_LOGIN_RATE_LIMITED','DENIED','',{sample:true});
    return { success: false, message: '관리자 로그인 시도가 많습니다. 잠시 후 다시 시도해주세요.' };
  }
  const requiredSecretCode = safeStr(env.KCL_ADMIN_SECRET_CODE || env.ADMIN_SECRET_CODE || '5061');
  if (!timingSafeEqual_(secretCode, requiredSecretCode)) {
    await auditOperatorAccess(env.DB,request,'ADMIN_LOGIN_FAILED','DENIED');
    return { success: false, message: '아이디 또는 인증 정보가 올바르지 않습니다.' };
  }

  const configuredPassword = safeStr(env.KCL_ADMIN_PASSWORD || env.KCL_ADMIN_PIN || env.ADMIN_PASSWORD || '');
  const idPhone = normalizePhone(adminId);
  const normId = normalizePersonName_(adminId);
  const q = await env.DB.prepare(`SELECT * FROM operators
    WHERE phone=? OR name=? OR REPLACE(LOWER(name), ' ', '')=?
    ORDER BY id`).bind(idPhone, adminId, normId).all();
  const candidates = q.results || [];
  const adminCandidates = [];
  const seen = new Set();
  for (const row of candidates) {
    if (!row || !row.phone || !row.name) continue;
    const key = normalizePersonName_(row.name) + '|' + normalizePhone(row.phone);
    if (seen.has(key)) continue;
    seen.add(key);
    const rows = await env.DB.prepare('SELECT * FROM operators WHERE phone=? ORDER BY id').bind(normalizePhone(row.phone)).all();
    const list = operatorRowsForLogin_(rows.results || [], row.name, row.phone);
    if (list.some(r => operatorIsAdminRow_(r))) adminCandidates.push({ name: row.name, phone: normalizePhone(row.phone) });
  }
  if (!adminCandidates.length) {
    await auditOperatorAccess(env.DB,request,'ADMIN_LOGIN_FAILED','DENIED');
    return { success: false, message: '아이디 또는 비밀번호가 올바르지 않습니다.' };
  }

  let matched = null;
  for (const c of adminCandidates) {
    if (c.name === '관리자' && c.phone === '01000000000') continue;
    if (configuredPassword) {
      if (timingSafeEqual_(password, configuredPassword)) { matched = c; break; }
    } else {
      // Compatibility mode: 기존 등록 정보만 있는 현장에서는 비밀번호 칸에 기존 연락처를 입력하면 로그인됩니다.
      // 더 강한 보안이 필요하면 Cloudflare Pages Secret에 KCL_ADMIN_PASSWORD를 설정하세요.
      if (normalizePhone(password) === c.phone) { matched = c; break; }
    }
  }
  if (!matched) {
    await auditOperatorAccess(env.DB,request,'ADMIN_LOGIN_FAILED','DENIED');
    return { success: false, message: '아이디 또는 비밀번호가 올바르지 않습니다.' };
  }
  const actor = await buildActorFromOperatorIdentity_(env, matched.name, matched.phone);
  if (!actor) return { success: false, message: '전체 관리자 권한이 확인되지 않았습니다.' };
  if(await linkedOperatorAccount(env.DB,actor.name,actor.phone))return operatorPasswordRequired_();
  actor.authMode = configuredPassword ? 'admin-password+secret' : 'compat-phone-password+secret';
  return verificationOnly ? actor : finishFirstFactorLogin_(env,actor,request);
}

function loginSecurityCodeValid_(code) {
  return /^\d{4,8}$/.test(safeStr(code));
}
function bytesHex_(value) {
  return Array.from(value instanceof Uint8Array ? value : new Uint8Array(value || [])).map(b => b.toString(16).padStart(2, '0')).join('');
}
async function deriveLoginSecurityHash_(env, code, saltHex) {
  const pepper = safeStr(env && env.KCL_LOGIN_SECURITY_PEPPER);
  if (!pepper) throw new Error('LOGIN_SECURITY_PEPPER_NOT_CONFIGURED');
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(pepper),
    { name:'HMAC', hash:'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign('HMAC', key, enc.encode(safeStr(saltHex) + ':' + safeStr(code)));
  return bytesHex_(signature);
}
async function loginSecuritySetting_(env) {
  const row = await env.DB.prepare('SELECT setting_value, updated_at, updated_by FROM system_settings WHERE setting_key=?').bind(LOGIN_SECURITY_SETTING_KEY).first();
  if (!row) return { enabled:false, valid:true, updatedAt:'', updatedBy:'' };
  const record = parseJson(row.setting_value, {});
  const valid = !!(record && record.algorithm === LOGIN_SECURITY_HMAC_ALGORITHM && record.salt && record.hash);
  return { enabled:true, valid, record, updatedAt:safeStr(row.updated_at), updatedBy:safeStr(row.updated_by) };
}
async function verifyLoginSecurityCode_(env, code) {
  const setting = await loginSecuritySetting_(env);
  if (!setting.enabled) return { success:true, required:false };
  if (!setting.valid) return { success:false, required:true, message:'로그인 보안번호 설정을 확인할 수 없습니다. 관리자에게 문의해주세요.' };
  const entered = safeStr(code);
  if (!entered) return { success:false, required:true, message:'보안번호를 입력해주세요.' };
  if (!loginSecurityCodeValid_(entered)) return { success:false, required:true, message:'보안번호가 올바르지 않습니다.' };
  if (!safeStr(env && env.KCL_LOGIN_SECURITY_PEPPER)) return { success:false, required:true, message:'로그인 보안 설정이 준비되지 않았습니다. 관리자에게 문의해주세요.' };
  const derived = await deriveLoginSecurityHash_(env, entered, setting.record.salt);
  if (!timingSafeEqual_(derived, setting.record.hash)) return { success:false, required:true, message:'보안번호가 올바르지 않습니다.' };
  return { success:true, required:true };
}
async function logSecurityEvent_(env, action, actorName, target, status, message) {
  try {
    await env.DB.prepare('INSERT INTO security_events (action, actor_name, target, status, message, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(safeStr(action), safeStr(actorName), safeStr(target), safeStr(status), safeStr(message), nowIso()).run();
  } catch (_) {}
}
async function getLoginSecurityStatus(env, actorArg) {
  const actor = await getActor(env, actorArg);
  if (!hasAdmin(actor)) return { success:false, message:'전체 관리자 권한이 필요합니다.' };
  if(await operatorAccountOnly(env.DB))return {success:true,enabled:false,retired:true};
  const setting = await loginSecuritySetting_(env);
  return {
    success:true,
    enabled:!!setting.enabled,
    updatedAt:setting.updatedAt || '',
    updatedBy:setting.updatedBy || ''
  };
}
async function setLoginSecurityCode(env, payload, actorArg) {
  const actor = await getActor(env, actorArg);
  if (!hasAdmin(actor)) return { success:false, message:'전체 관리자 권한이 필요합니다.' };
  if(await operatorAccountOnly(env.DB))return operatorPasswordRequired_();
  const code = safeStr(payload && payload.code);
  const confirmCode = safeStr(payload && payload.confirmCode);
  if (!loginSecurityCodeValid_(code)) return { success:false, message:'보안번호는 숫자 4~8자리로 입력해주세요.' };
  if (code !== confirmCode) return { success:false, message:'보안번호 확인값이 일치하지 않습니다.' };
  if (!safeStr(env && env.KCL_LOGIN_SECURITY_PEPPER)) return { success:false, message:'로그인 보안 설정이 준비되지 않았습니다. 관리자에게 문의해주세요.' };
  const previous = await loginSecuritySetting_(env);
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const saltHex = bytesHex_(salt);
  const hash = await deriveLoginSecurityHash_(env, code, saltHex);
  const actorName = safeStr(actor.name || actor.judgeName || '관리자');
  const savedAt = nowIso();
  const record = JSON.stringify({ version:2, algorithm:LOGIN_SECURITY_HMAC_ALGORITHM, salt:saltHex, hash });
  const written=await env.DB.prepare(`INSERT OR REPLACE INTO system_settings (setting_key, setting_value, updated_at, updated_by)
    SELECT ?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM system_settings WHERE setting_key=? AND setting_value='1')`)
    .bind(LOGIN_SECURITY_SETTING_KEY, record, savedAt, actorName,OPERATOR_ACCOUNT_ONLY).run();
  if(written.meta?.changes!==1)return operatorPasswordRequired_();
  await logSecurityEvent_(env, previous.enabled ? 'LOGIN_SECURITY_CODE_CHANGED' : 'LOGIN_SECURITY_CODE_CREATED', actorName, 'assessment-login', 'SUCCESS', previous.enabled ? '로그인 보안번호 변경' : '로그인 보안번호 생성');
  return { success:true, enabled:true, updatedAt:savedAt, updatedBy:actorName, message:previous.enabled ? '전체 로그인 보안번호를 변경했습니다.' : '전체 로그인 보안번호를 생성했습니다.' };
}
async function deleteLoginSecurityCode(env, actorArg) {
  const actor = await getActor(env, actorArg);
  if (!hasAdmin(actor)) return { success:false, message:'전체 관리자 권한이 필요합니다.' };
  if(await operatorAccountOnly(env.DB))return operatorPasswordRequired_();
  const actorName = safeStr(actor.name || actor.judgeName || '관리자');
  const previous = await loginSecuritySetting_(env);
  await env.DB.prepare('DELETE FROM system_settings WHERE setting_key=?').bind(LOGIN_SECURITY_SETTING_KEY).run();
  await logSecurityEvent_(env, 'LOGIN_SECURITY_CODE_DELETED', actorName, 'assessment-login', 'SUCCESS', '로그인 보안번호 삭제');
  return { success:true, enabled:false, message:previous.enabled ? '전체 로그인 보안번호를 삭제했습니다.' : '설정된 로그인 보안번호가 없습니다.' };
}

async function judgeLogin(env, name, phone, securityCode = '', request = null, verificationOnly = false) {
  if(await operatorAccountOnly(env.DB))return operatorPasswordRequired_();
  name = safeStr(name); phone = normalizePhone(phone);
  if (!name) return { success: false, message: '이름을 입력해주세요.' };
  if (!phone) return { success: false, message: '연락처를 입력해주세요.' };
  const phoneLimit = await authRateLimit_(env, 'login-phone:' + await sha256Hex_(phone), 20, 10 * 60);
  const ipLimit = await authRateLimit_(env, 'login-ip:' + await sha256Hex_(clientIp_(request) || 'unknown'), 600, 10 * 60);
  if (!phoneLimit.ok || !ipLimit.ok) {
    await auditOperatorAccess(env.DB,request,'OPERATOR_LOGIN_RATE_LIMITED','DENIED','',{sample:true});
    return { success: false, message: '로그인 시도가 많습니다. 잠시 후 다시 시도해주세요.' };
  }
  const securityCheck = await verifyLoginSecurityCode_(env, securityCode);
  if (!securityCheck.success) {
    await auditOperatorAccess(env.DB,request,'ASSESSMENT_LOGIN_SECURITY_FAILED','DENIED');
    return { success:false, message:securityCheck.message, securityCodeRequired:!!securityCheck.required };
  }
  if (name === '관리자' && phone === '01000000000') {
    await auditOperatorAccess(env.DB,request,'OPERATOR_LOGIN_FAILED','DENIED');
    return { success: false, message: '기본 관리자 계정은 비활성화되었습니다. 새로 등록한 관리자 계정으로 로그인해주세요.' };
  }
  const rows = await env.DB.prepare('SELECT * FROM operators WHERE phone=? ORDER BY id').bind(phone).all();
  const list = operatorRowsForLogin_(rows.results || [], name, phone);
  if (!list.length) {
    await auditOperatorAccess(env.DB,request,'OPERATOR_LOGIN_FAILED','DENIED');
    const registered=(rows.results || []).some(row=>normalizePersonName_(row.name)===normalizePersonName_(name));
    if(registered)return {success:false,errorCode:'PERMISSION_DATE_INACTIVE',message:'등록된 계정이지만 현재 심사 적용일이 아닙니다. 관리자에게 적용일을 상시 또는 오늘 날짜로 확인해달라고 요청해주세요.'};
    return { success: false, message: '등록된 정보를 찾을 수 없습니다. 이름과 연락처를 확인해주세요.' };
  }

  const admin = list.find(x => operatorIsAdminRow_(x));
  if(admin){
    await auditOperatorAccess(env.DB,request,'OPERATOR_LOGIN_FAILED','DENIED');
    return {success:false,code:'ADMIN_LOGIN_REQUIRED',message:'관리자 계정은 운영센터의 관리자 아이디·비밀번호·시크릿 코드로 로그인해주세요.'};
  }
  if(await linkedOperatorAccount(env.DB,name,phone))return operatorPasswordRequired_();
  const primary = admin || bestOperatorRow_(list);
  const highest = bestOperatorRow_(list);
  const primaryType = admin ? 'ADMIN' : normalizeAccountType_(highest && highest.account_type, highest && highest.role);
  const primaryRole = admin ? '관리자' : safeStr((highest && highest.role) || primary.role || '센서리 심사위원');

  const accessSet = new Set();
  const teamMap = {}, roleMap = {}, accountTypeMap = {};
  for (const row of list) {
    const rowType = normalizeAccountType_(row.account_type || 'JUDGE', row.role || '');
    const role = safeStr(row.role || '');
    const team = safeStr(row.team_group || '');
    const codes = accessCodes_(row.access || '');
    if (codes.includes('ALL')) {
      accessSet.add('ALL');
      COMPETITION_CODES.forEach(code => {
        if (team) teamMap[code] = team;
        if (role) roleMap[code] = role;
        if (rowType) accountTypeMap[code] = rowType;
      });
      continue;
    }
    for (const code of codes) {
      accessSet.add(code);
      if (team) teamMap[code] = team;
      if (role) roleMap[code] = role;
      if (rowType) accountTypeMap[code] = rowType;
    }
  }
  const access = accessSet.has('ALL') ? 'ALL' : Array.from(accessSet).filter(c => COMPETITION_CODES.includes(c)).sort((a,b) => COMPETITION_CODES.indexOf(a) - COMPETITION_CODES.indexOf(b)).join(',');
  const result = {
    success: true,
    name: primary.name,
    affiliation: primary.affiliation || '',
    phone,
    type: primaryType,
    accountType: primaryType,
    role: primaryRole,
    access,
    accessCodes: access === 'ALL' ? ['ALL'] : access.split(',').filter(Boolean),
    teamGroup: primary.team_group || '',
    teamMap,
    roleMap,
    accountTypeMap,
    permissionDate: koreaDateKey_(),
    securityCodeRequired: !!securityCheck.required,
    operatorRows: list.map(r => ({
      rowIndex: r.id,
      accountType: normalizeAccountType_(r.account_type || '', r.role || ''),
      access: normalizeAccess_(r.access),
      teamGroup: r.team_group || '',
      role: r.role || '',
      effectiveDate: normalizeEffectiveDate_(r.effective_date || r.effectiveDate)
    }))
  };
  result.authMode='judge-registration';
  return verificationOnly ? result : finishFirstFactorLogin_(env,result,request);
}
function operatorPasswordRequired_(){
  return {success:false,code:'OPERATOR_PASSWORD_REQUIRED',message:'이메일 아이디와 비밀번호로 로그인해주세요. 계정이 없다면 회원가입 후 관리자 승인을 받아주세요.'};
}
async function createOperatorCredentialSession_(env,actor,account,request){
  if(env.__kclCookieSession)await env.DB.prepare("DELETE FROM sessions WHERE token=? AND kind IN ('judge','admin')").bind(env.__kclCookieSession).run();
  const payload={...actor,authMode:'operator-password',operatorCredentialId:account.id,operatorCredentialVersion:account.version};
  env.__kclSetSession=await issueSession(env,'judge',payload,21600);
  await auditOperatorAccess(env.DB,request,hasAdmin(actor)?'ADMIN_LOGIN_SUCCESS':'OPERATOR_LOGIN_SUCCESS','SUCCESS',actor.name);
  return {...payload,success:true,judgeToken:env.__kclSetSession};
}
async function issueSession(env, kind, payload, seconds) {
  const token = uuid();
  const expires = new Date(Date.now() + seconds * 1000).toISOString();
  try {
    await env.DB.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(nowIso()).run();
  } catch (e) {
    // 세션 발급 자체는 만료 데이터 정리 실패와 무관하게 계속 진행합니다.
  }
  await env.DB.prepare('INSERT INTO sessions (token, kind, payload_json, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(token, kind, JSON.stringify(payload), expires, nowIso()).run();
  return token;
}

const MFA_SETTING_PREFIX_='security.mfa.v1:';
const MFA_LOGIN_KIND_='MFA_LOGIN_V1';
const MFA_ENROLL_KIND_='MFA_ENROLL_V1';
function readOperationalCookie_(request,name='__Host-kcl_session'){
  const match=String(request?.headers.get('Cookie')||'').match(new RegExp('(?:^|;\\s*)'+name+'=([a-f0-9]{32})(?:;|$)'));
  return match?match[1]:'';
}
function operationalSessionCookie_(token,maxAge=21600,name='__Host-kcl_session'){return name+'='+token+'; Path=/; Max-Age='+maxAge+'; Secure; HttpOnly; SameSite=Strict';}
function mfaMaster_(env){const value=safeStr(env.KCL_SECURITY_MASTER_SECRET||env.KCL_LOGIN_SECURITY_PEPPER);return new TextEncoder().encode(value).length>=32?value:'';}
function mfaEnrollmentOpen_(env){return env.KCL_OPERATOR_MFA_ENROLLMENT==='enabled';}
function mfaEnrollmentClosed_(){return {success:false,code:'MFA_ENROLLMENT_DISABLED',message:'운영 계정의 새 2단계 인증 등록은 종료되었습니다.'};}
async function mfaPrincipal_(actor){return sha256Hex_('KCL operator v1\0'+normalizePersonName_(actor?.name||actor?.judgeName)+'\0'+normalizePhone(actor?.phone));}
async function mfaCredential_(env,actor){
  const ids=[...new Set((actor?.operatorRows||[]).map(row=>Number(row.rowIndex)).filter(id=>Number.isSafeInteger(id)&&id>0))];
  const derived=await mfaPrincipal_(actor),derivedKey=MFA_SETTING_PREFIX_+derived,keys=[derivedKey,...ids.map(id=>'security.mfa.operator.v1:'+id)];
  // One indexed read in the usual case, including accounts not using MFA.
  const settings=(await env.DB.prepare('SELECT setting_key,setting_value FROM system_settings WHERE setting_key IN ('+keys.map(()=>'?').join(',')+')').bind(...keys).all()).results||[];
  const aliases=settings.filter(row=>row.setting_key!==derivedKey);
  const principals=[...new Set(aliases.map(row=>parseJson(row.setting_value,null)?.principal))];
  if(principals.some(value=>!/^[a-f0-9]{64}$/.test(value||''))||principals.length>1)throw new Error('MFA_ACCOUNT_LINK_CONFLICT');
  const principal=principals[0]||derived,key=MFA_SETTING_PREFIX_+principal;
  const row=key===derivedKey?settings.find(row=>row.setting_key===key):await env.DB.prepare('SELECT setting_value FROM system_settings WHERE setting_key=?').bind(key).first();
  const record=row?parseJson(row.setting_value,null):null;
  if(row&&(!record||typeof record.version!=='string'||typeof record.enabled!=='boolean'||(record.enabled&&(!Array.isArray(record.recoveryHashes)||(record.method==='sms'?!/^01\d{8,9}$/.test(record.smsPhone||''):!record.secret)))))throw new Error('INVALID_MFA_CREDENTIAL');
  return {principal,key,raw:row?row.setting_value:null,record,operatorIds:ids};
}
async function mfaFailure_(env,principal,request,message='인증번호 또는 복구 코드를 확인해주세요.'){
  await auditOperatorAccess(env.DB,request,'MFA_VERIFICATION_FAILED','DENIED');
  return {success:false,code:'MFA_VERIFICATION_FAILED',message};
}
async function mfaAttemptAllowed_(env,principal,request){
  const [account,ip]=await Promise.all([authRateLimit_(env,'mfa-account:'+principal,12,300),authRateLimit_(env,'mfa-ip:'+await sha256Hex_(clientIp_(request)),600,300)]);
  return account.ok&&ip.ok;
}
async function authRateLimit_(env,key,limit,windowSeconds){
  const now=nowIso(),resetAt=new Date(Date.now()+windowSeconds*1000).toISOString();
  // Count attempts atomically across isolates. An unavailable limiter must not
  // turn a failed authentication check into an unlimited login path.
  const row=await env.DB.prepare(`INSERT INTO rate_limits(key,count,reset_at,updated_at) VALUES(?,1,?,?)
    ON CONFLICT(key) DO UPDATE SET
      count=CASE WHEN rate_limits.reset_at<=excluded.updated_at THEN 1 ELSE rate_limits.count+1 END,
      reset_at=CASE WHEN rate_limits.reset_at<=excluded.updated_at THEN excluded.reset_at ELSE rate_limits.reset_at END,
      updated_at=excluded.updated_at RETURNING count,reset_at`).bind(key,resetAt,now).first();
  if(!row||!Number.isSafeInteger(Number(row.count)))throw new Error('AUTH_LIMIT_UNAVAILABLE');
  return {ok:Number(row.count)<=limit,resetAt:row.reset_at};
}
async function finishFirstFactorLogin_(env,actor,request){
  const credential=await mfaCredential_(env,actor);
  if(credential.record?.enabled){
    const pending={principal:credential.principal,version:credential.record.version,actor};
    if(credential.record.method==='sms'){
      if(credential.record.smsPhone!==normalizePhone(actor.phone)){pending.smsUnavailable=true;pending.phoneChanged=true;}
      else{
        const sent=await mfaCreateSmsProof_(env,actor,request);
        pending.smsSentAt=nowIso();
        if(!sent.success)pending.smsUnavailable=true;else pending.sms=sent.proof;
      }
    }
    const challenge=await issueSession(env,MFA_LOGIN_KIND_,pending,300);
    return {success:false,mfaRequired:true,mfaMethod:credential.record.method||'totp',maskedPhone:maskPhone_(credential.record.smsPhone||actor.phone),smsUnavailable:!!pending.smsUnavailable,phoneChanged:!!pending.phoneChanged,challengeToken:challenge,expiresIn:300,message:pending.phoneChanged?'연락처가 변경되어 복구 코드로 확인해야 합니다.':pending.smsUnavailable?'문자 발송을 확인하지 못했습니다. 잠시 후 다시 받거나 미사용 복구 코드로 로그인할 수 있습니다.':'6자리 인증번호 또는 일회용 복구 코드로 로그인을 완료해주세요.'};
  }
  if(credential.record){actor={...actor,mfaVersion:credential.record.version};env.__kclSetSession=await issueSession(env,'judge',actor,21600);actor.judgeToken=env.__kclSetSession;}
  else {
    // A successful account switch must not leave another account's MFA cookie
    // as the browser's implicit identity. Never revoke unrelated sessions.
    if(env.__kclCookieSession){
      await env.DB.prepare("DELETE FROM sessions WHERE token=? AND kind IN ('judge','admin')").bind(env.__kclCookieSession).run();
      env.__kclClearSession=true;
    }
    actor.judgeToken=await issueSession(env,'judge',actor,21600);
  }
  await auditOperatorAccess(env.DB,request,hasAdmin(actor)?'ADMIN_LOGIN_SUCCESS':'OPERATOR_LOGIN_SUCCESS','SUCCESS',actor.name);
  return actor;
}
async function getAccountSecurityStatus_(env,actorArg){
  const actor=await getActor(env,actorArg);
  if(!actor||actor._paperEntry)return {success:false,message:'운영 계정으로 다시 로그인해주세요.'};
  if(actor.operatorCredentialId)return {success:true,enrollmentOpen:false,enabled:false,isAdmin:hasAdmin(actor),actor};
  const credential=await mfaCredential_(env,actor);
  const enrollmentOpen=mfaEnrollmentOpen_(env);
  return {success:true,enrollmentOpen,configured:mfaSmsReady_(env),smsReady:mfaSmsReady_(env),method:credential.record?.enabled?(credential.record.method||'totp'):'sms',maskedPhone:maskPhone_(credential.record?.smsPhone||actor.phone),enabled:!!credential.record?.enabled,enabledAt:credential.record?.enabledAt||'',recoveryCodesRemaining:credential.record?.enabled?credential.record.recoveryHashes.length:0,isAdmin:hasAdmin(actor),reauthenticationRequired:enrollmentOpen&&!await mfaRecentFirstFactor_(env,actor),actor};
}
async function mfaRecentFirstFactor_(env,actor){
  const session=await env.DB.prepare("SELECT payload_json,created_at FROM sessions WHERE token=? AND kind IN ('judge','admin') AND expires_at>?").bind(actor.judgeToken,nowIso()).first();
  const age=Date.now()-Date.parse(session?.created_at||''),payload=parseJson(session?.payload_json,null);
  return !!payload&&Number.isFinite(age)&&age>=0&&age<=300000&&(hasAdmin(actor)?/^(?:admin-password|compat-phone-password)\+secret$/.test(safeStr(payload.authMode)):payload.authMode==='judge-registration');
}
async function mfaVerifyFirstFactor_(env,actor,input,request){
  input=input&&typeof input==='object'?input:{};
  if(input.useRecentLogin===true&&await mfaRecentFirstFactor_(env,actor))return true;
  const checked=hasAdmin(actor)
    ? await adminLogin(env,actor.phone,input.password,input.secretCode,request,true)
    : await judgeLogin(env,actor.name,actor.phone,input.securityCode,request,true);
  return checked?.success&&await mfaPrincipal_(checked)===await mfaPrincipal_(actor);
}
async function beginMfaEnrollment_(env,input,actorArg,request){
  if(!mfaEnrollmentOpen_(env))return mfaEnrollmentClosed_();
  if(env.KCL_ENABLE_AUTHENTICATOR_ENROLLMENT!=='true')return {success:false,message:'새 2단계 인증 등록은 휴대폰 문자인증을 사용해주세요.'};
  const actor=await getActor(env,actorArg);
  if(!actor||actor._paperEntry)return {success:false,message:'본인의 운영 계정으로 로그인해주세요.'};
  if(!mfaMaster_(env))return {success:false,code:'MFA_SETUP_REQUIRED',message:'서버의 2단계 인증 암호화 키 설정이 필요합니다. 현재 로그인은 유지됩니다. 운영 책임자에게 문의해주세요.'};
  const credential=await mfaCredential_(env,actor);
  if(credential.record?.enabled)return {success:false,message:'이미 인증 앱이 등록되어 있습니다. 장치 교체는 현재 인증을 확인해 해제한 후 다시 등록해주세요.'};
  if(!await mfaVerifyFirstFactor_(env,actor,input,request))return {success:false,code:'MFA_REAUTH_REQUIRED',message:'로그인한 지 5분이 지났거나 현재 인증 정보를 확인해야 합니다. 비밀번호·시크릿 코드 또는 운영 보안번호를 한 번만 입력해주세요.'};
  const secret=randomBase32(),pending={principal:credential.principal,expected:credential.raw,ownerTokenHash:await sha256Hex_(actor.judgeToken),secret:await encryptTotpSecret(mfaMaster_(env),credential.principal,secret)};
  const challenge=await issueSession(env,MFA_ENROLL_KIND_,pending,300);
  await logSecurityEvent_(env,'MFA_ENROLLMENT_STARTED',actor.name,credential.principal,'PENDING','개인 인증 앱 등록 시작');
  return {success:true,challengeToken:challenge,secret,otpauthUri:'otpauth://totp/'+encodeURIComponent('KCL:'+actor.name)+'?secret='+secret+'&issuer=KCL&algorithm=SHA1&digits=6&period=30',expiresIn:300};
}
function mfaSmsReady_(env){return smsSettings(env).ready;}
async function mfaCreateSmsProof_(env,actor,request){
  if(!mfaSmsReady_(env))return {success:false,message:'문자 발송 연결을 확인해주세요. 기존 미등록 계정 로그인은 유지됩니다.'};
  const principal=await mfaPrincipal_(actor);
  const limits=await Promise.all([authRateLimit_(env,'mfa-sms:'+principal,6,600),authRateLimit_(env,'mfa-sms-ip:'+await sha256Hex_(clientIp_(request)),600,600)]);
  if(limits.some(limit=>!limit.ok))return {success:false,message:'인증 문자 요청이 많습니다. 잠시 후 다시 시도해주세요.'};
  const bytes=new Uint32Array(1);do{crypto.getRandomValues(bytes);}while(bytes[0]>=4294000000);
  const code=String(bytes[0]%1000000).padStart(6,'0'),salt=uuid(),proof={salt,hash:await sha256Hex_(salt+'\0'+code)};
  const sent=await sendSms_(env,actor.phone,'[KCL] 로그인 인증번호 ['+code+']\n요청 안 했다면 무시하세요.',{competition_code:'ALL',recipient_name:actor.name,purpose:'mfa-otp'});
  if(!sent.success||sent.devMode)return {success:false,code:'SMS_DELIVERY_UNAVAILABLE',message:smsUserFailure_(sent)};
  return {success:true,proof};
}
async function beginSmsMfaEnrollment_(env,input,actorArg,request){
  if(!mfaEnrollmentOpen_(env))return mfaEnrollmentClosed_();
  const actor=await getActor(env,actorArg);if(!actor||actor._paperEntry)return {success:false,message:'본인의 운영 계정으로 로그인해주세요.'};
  const credential=await mfaCredential_(env,actor);
  if(credential.record?.enabled)return {success:false,message:'이미 2단계 인증을 사용 중입니다. 변경이 필요하면 현재 인증으로 확인 후 해제해주세요.'};
  if(!await mfaVerifyFirstFactor_(env,actor,input,request))return {success:false,code:'MFA_REAUTH_REQUIRED',message:'현재 로그인 정보를 한 번 확인해주세요.'};
  const sent=await mfaCreateSmsProof_(env,actor,request);if(!sent.success)return sent;
  const pending={principal:credential.principal,expected:credential.raw,ownerTokenHash:await sha256Hex_(actor.judgeToken),smsPhone:normalizePhone(actor.phone),sms:sent.proof};
  const challenge=await issueSession(env,'MFA_SMS_ENROLL_V1',pending,300);
  return {success:true,challengeToken:challenge,maskedPhone:maskPhone_(actor.phone),expiresIn:300,message:'등록된 휴대폰으로 인증번호를 보냈습니다.'};
}
async function completeSmsMfaEnrollment_(env,input,actorArg,request){
  if(!mfaEnrollmentOpen_(env))return mfaEnrollmentClosed_();
  const actor=await getActor(env,actorArg);if(!actor||actor._paperEntry)return {success:false,message:'본인의 운영 계정으로 다시 로그인해주세요.'};
  const credential=await mfaCredential_(env,actor);
  if(!await mfaAttemptAllowed_(env,credential.principal,request))return {success:false,message:'인증 시도가 많습니다. 잠시 후 다시 시도해주세요.'};
  const token=safeStr(input?.challengeToken),row=await env.DB.prepare('SELECT payload_json FROM sessions WHERE token=? AND kind=? AND expires_at>?').bind(token,'MFA_SMS_ENROLL_V1',nowIso()).first(),pending=parseJson(row?.payload_json,null);
  if(!pending||pending.principal!==credential.principal||pending.expected!==credential.raw||pending.ownerTokenHash!==await sha256Hex_(actor.judgeToken)||pending.smsPhone!==normalizePhone(actor.phone)||credential.record?.enabled)return {success:false,message:'등록 요청이 만료되었거나 계정이 변경되었습니다. 처음부터 다시 시작해주세요.'};
  const code=safeStr(input?.code);
  if(!/^\d{6}$/.test(code)||!timingSafeEqual_(await sha256Hex_(pending.sms.salt+'\0'+code),pending.sms.hash))return mfaFailure_(env,credential.principal,request,'문자로 받은 6자리 번호를 확인해주세요.');
  const recovery=await generateRecoveryCodes(credential.principal),record={version:uuid(),method:'sms',enabled:true,smsPhone:pending.smsPhone,recoverySalt:recovery.salt,recoveryHashes:recovery.hashes,enabledAt:nowIso()};
  const result=await mfaCommit_(env,{credential,record,actor,baseToken:actor.judgeToken,pending:{token,kind:'MFA_SMS_ENROLL_V1',raw:row.payload_json}});
  if(!result.success)return result;
  await logSecurityEvent_(env,'MFA_ENABLED',actor.name,credential.principal,'SUCCESS','문자 2단계 인증 사용 설정');
  return {...result,recoveryCodes:recovery.codes,message:'문자 2단계 인증을 설정했습니다. 다음 로그인부터 문자 번호로 확인합니다.'};
}
async function resendMfaLoginSms_(env,input,request){
  const token=safeStr(input?.challengeToken),row=await env.DB.prepare('SELECT payload_json FROM sessions WHERE token=? AND kind=? AND expires_at>?').bind(token,MFA_LOGIN_KIND_,nowIso()).first(),pending=parseJson(row?.payload_json,null);
  if(!pending?.actor)return {success:false,message:'로그인 요청이 만료되었습니다. 다시 로그인해주세요.'};
  const credential=await mfaCredential_(env,pending.actor);
  if(!credential.record?.enabled||credential.record.method!=='sms'||credential.record.version!==pending.version||credential.record.smsPhone!==normalizePhone(pending.actor.phone))return {success:false,message:'등록된 인증 정보를 다시 확인해주세요. 복구 코드를 사용할 수 있습니다.'};
  if(Date.now()-Date.parse(pending.smsSentAt||'')<60000)return {success:false,message:'이전 문자 요청 후 1분이 지나면 다시 받을 수 있습니다.'};
  // Keep the earlier accepted code usable if SOLAPI rejects or times out on
  // the resend. The compare-and-swap still prevents duplicate requests.
  const locked={...pending,smsSentAt:nowIso()};
  const claimed=await env.DB.prepare('UPDATE sessions SET payload_json=? WHERE token=? AND kind=? AND payload_json=?').bind(JSON.stringify(locked),token,MFA_LOGIN_KIND_,row.payload_json).run();
  if(Number(claimed.meta?.changes)!==1)return {success:false,message:'다른 요청에서 문자를 처리 중입니다. 가장 최근에 받은 번호를 사용해주세요.'};
  const sent=await mfaCreateSmsProof_(env,pending.actor,request);if(!sent.success)return {...sent,message:locked.sms?'새 문자의 접수를 확인하지 못했습니다. 이미 받은 번호나 일회용 복구 코드를 사용해주세요.':sent.message};
  const updated={...locked,sms:sent.proof,smsUnavailable:false};
  const result=await env.DB.prepare('UPDATE sessions SET payload_json=? WHERE token=? AND kind=? AND payload_json=?').bind(JSON.stringify(updated),token,MFA_LOGIN_KIND_,JSON.stringify(locked)).run();
  if(Number(result.meta?.changes)!==1)return {success:false,message:'로그인 요청이 변경되었습니다. 다시 로그인해주세요.'};
  return {success:true,message:'인증 문자를 다시 보냈습니다. 가장 최근에 받은 번호를 입력해주세요.'};
}
async function requestMfaManagementSms_(env,actorArg,request){
  const actor=await getActor(env,actorArg);if(!actor||actor._paperEntry)return {success:false,message:'본인의 운영 계정으로 로그인해주세요.'};
  const credential=await mfaCredential_(env,actor);
  if(!credential.record?.enabled||credential.record.method!=='sms'||credential.record.smsPhone!==normalizePhone(actor.phone))return {success:false,message:'등록된 휴대폰 인증을 사용할 수 없습니다. 미사용 복구 코드로 확인해주세요.'};
  const sent=await mfaCreateSmsProof_(env,actor,request);if(!sent.success)return sent;
  const token=await issueSession(env,'MFA_SMS_MANAGE_V1',{principal:credential.principal,version:credential.record.version,ownerTokenHash:await sha256Hex_(actor.judgeToken),sms:sent.proof},300);
  return {success:true,challengeToken:token,message:'등록된 휴대폰으로 확인 번호를 보냈습니다.'};
}
async function cancelMfaEnrollment_(env,input,actorArg){
  const actor=await getActor(env,actorArg);if(!actor||actor._paperEntry)return {success:false,message:'본인의 운영 계정으로 다시 로그인해주세요.'};
  const token=safeStr(input?.challengeToken),row=await env.DB.prepare('SELECT kind,payload_json FROM sessions WHERE token=? AND kind IN (?,?)').bind(token,MFA_ENROLL_KIND_,'MFA_SMS_ENROLL_V1').first(),pending=parseJson(row?.payload_json,null);
  if(pending&&(pending.principal!==(await mfaCredential_(env,actor)).principal||pending.ownerTokenHash!==await sha256Hex_(actor.judgeToken)))return {success:false,message:'본인의 등록 요청만 취소할 수 있습니다.'};
  if(row)await env.DB.prepare('DELETE FROM sessions WHERE token=? AND kind=?').bind(token,row.kind).run();return {success:true};
}
async function mfaFactorResult_(env,credential,input,smsProof=null){
  const code=safeStr(input?.code);
  if(input?.useRecovery===true){
    const hash=await recoveryDigest(credential.principal,credential.record.recoverySalt,code);let index=-1;
    credential.record.recoveryHashes.forEach((value,i)=>{if(timingSafeEqual_(value,hash))index=i;});
    if(index<0)return {ok:false};
    return {ok:true,usedRecovery:true,record:{...credential.record,recoveryHashes:credential.record.recoveryHashes.filter((_,i)=>i!==index)}};
  }
  if(credential.record.method==='sms'){
    if(!smsProof||!/^\d{6}$/.test(code))return {ok:false};
    return timingSafeEqual_(await sha256Hex_(smsProof.salt+'\0'+code),smsProof.hash)?{ok:true,usedRecovery:false,record:{...credential.record}}:{ok:false};
  }
  if(!mfaMaster_(env))return {ok:false,setupRequired:true};
  let secret;try{secret=await decryptTotpSecret(mfaMaster_(env),credential.principal,credential.record.secret);}catch{return {ok:false,setupRequired:true};}
  const counter=await matchTotp(secret,code,{lastCounter:Number(credential.record.lastCounter??-1)});
  return counter===null?{ok:false}:{ok:true,usedRecovery:false,record:{...credential.record,lastCounter:counter}};
}
async function mfaCommit_(env,{credential,record,actor,pending=null,baseToken=''}){
  const created=nowIso(),token=uuid(),guard=uuid(),expires=new Date(Date.now()+21600000).toISOString();
  const payload={...actor,success:true,mfaVersion:record.version,mfaVerifiedAt:record.enabled?created:''};delete payload.judgeToken;delete payload.actorToken;
  const conditions=['(SELECT setting_value FROM system_settings WHERE setting_key=?) IS ?'],params=[credential.key,credential.raw];
  const aliasValue=JSON.stringify({principal:credential.principal});
  if(credential.operatorIds.length){conditions.push('NOT EXISTS(SELECT 1 FROM system_settings WHERE setting_key IN ('+credential.operatorIds.map(()=>'?').join(',')+') AND setting_value<>?)');params.push(...credential.operatorIds.map(id=>'security.mfa.operator.v1:'+id),aliasValue);}
  if(pending){conditions.push('EXISTS(SELECT 1 FROM sessions WHERE token=? AND kind=? AND payload_json=? AND expires_at>?)');params.push(pending.token,pending.kind,pending.raw,created);}
  if(baseToken){conditions.push("EXISTS(SELECT 1 FROM sessions WHERE token=? AND kind IN ('judge','admin') AND expires_at>?)");params.push(baseToken,created);}
  const statements=[
    env.DB.prepare("INSERT INTO sessions(token,kind,payload_json,expires_at,created_at) SELECT ?,CASE WHEN "+conditions.join(' AND ')+" THEN 'MFA_ATOMIC_GUARD' ELSE NULL END,'{}',?,?").bind(guard,...params,expires,created),
    env.DB.prepare('INSERT INTO system_settings(setting_key,setting_value,updated_at,updated_by) VALUES(?,?,?,?) ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,updated_at=excluded.updated_at,updated_by=excluded.updated_by').bind(credential.key,JSON.stringify(record),created,safeStr(actor.name)),
    env.DB.prepare("INSERT INTO sessions(token,kind,payload_json,expires_at,created_at) VALUES(?,'judge',?,?,?)").bind(token,JSON.stringify(payload),expires,created)
  ];
  for(const id of credential.operatorIds)statements.push(env.DB.prepare('INSERT INTO system_settings(setting_key,setting_value,updated_at,updated_by) VALUES(?,?,?,?) ON CONFLICT(setting_key) DO NOTHING').bind('security.mfa.operator.v1:'+id,aliasValue,created,safeStr(actor.name)));
  if(pending)statements.push(env.DB.prepare('DELETE FROM sessions WHERE token=? AND kind=?').bind(pending.token,pending.kind));
  statements.push(env.DB.prepare("DELETE FROM sessions WHERE token=? AND kind='MFA_ATOMIC_GUARD'").bind(guard));
  try{await env.DB.batch(statements);}catch(error){if(/NOT NULL constraint failed: sessions.kind/i.test(String(error?.message||error)))return {success:false,code:'MFA_STATE_CHANGED',message:'인증 정보가 동시에 변경되었거나 요청이 만료되었습니다. 다시 로그인하거나 등록을 시작해주세요.'};throw error;}
  env.__kclSetSession=token;
  return {success:true,actor:{...payload,judgeToken:token}};
}
async function completeMfaEnrollment_(env,input,actorArg,request){
  if(!mfaEnrollmentOpen_(env))return mfaEnrollmentClosed_();
  const actor=await getActor(env,actorArg);
  if(!actor||actor._paperEntry)return {success:false,message:'본인의 운영 계정으로 다시 로그인해주세요.'};
  const credential=await mfaCredential_(env,actor);
  if(!await mfaAttemptAllowed_(env,credential.principal,request))return {success:false,message:'인증 시도가 많습니다. 5분 후 다시 시도해주세요.'};
  const token=safeStr(input?.challengeToken),row=await env.DB.prepare('SELECT payload_json FROM sessions WHERE token=? AND kind=? AND expires_at>?').bind(token,MFA_ENROLL_KIND_,nowIso()).first(),pending=parseJson(row?.payload_json,null);
  if(!pending||pending.principal!==credential.principal||pending.ownerTokenHash!==await sha256Hex_(actor.judgeToken)||pending.expected!==credential.raw||credential.record?.enabled)return {success:false,message:'등록 요청이 만료되었거나 본인의 요청이 아닙니다. 등록을 다시 시작해주세요.'};
  if(!mfaMaster_(env))return {success:false,message:'서버 보안 키를 확인해주세요. 등록을 완료하지 않았습니다.'};
  const secret=await decryptTotpSecret(mfaMaster_(env),credential.principal,pending.secret),counter=await matchTotp(secret,safeStr(input?.code));
  if(counter===null)return mfaFailure_(env,credential.principal,request);
  const recovery=await generateRecoveryCodes(credential.principal),record={version:uuid(),enabled:true,secret:pending.secret,lastCounter:counter,recoverySalt:recovery.salt,recoveryHashes:recovery.hashes,enabledAt:nowIso()};
  const result=await mfaCommit_(env,{credential,record,actor,baseToken:actor.judgeToken,pending:{token,kind:MFA_ENROLL_KIND_,raw:row.payload_json}});
  if(!result.success)return result;
  await logSecurityEvent_(env,'MFA_ENABLED',actor.name,credential.principal,'SUCCESS','개인 인증 앱 등록 완료 · 이전 운영 세션 만료');
  return {...result,recoveryCodes:recovery.codes,message:'2단계 인증을 등록했습니다. 복구 코드 8개는 지금 한 번만 표시됩니다. 이전 운영 세션은 만료됩니다.'};
}
async function verifyMfaLogin_(env,input,request){
  const token=safeStr(input?.challengeToken),row=await env.DB.prepare('SELECT payload_json FROM sessions WHERE token=? AND kind=? AND expires_at>?').bind(token,MFA_LOGIN_KIND_,nowIso()).first(),pending=parseJson(row?.payload_json,null);
  if(!pending?.actor)return {success:false,message:'로그인 요청이 만료되었습니다. 처음부터 다시 로그인해주세요.'};
  const credential=await mfaCredential_(env,pending.actor);
  if(!await mfaAttemptAllowed_(env,credential.principal,request))return {success:false,message:'인증 시도가 많습니다. 5분 후 다시 시도해주세요.'};
  if(!credential.record?.enabled||credential.record.version!==pending.version||credential.principal!==pending.principal)return mfaFailure_(env,credential.principal,request);
  const actor=await hydrateActorFromOperators_(env,pending.actor);
  if(!actor||(hasAdmin(actor)&&!/^admin-|^compat-phone-password/.test(safeStr(pending.actor.authMode))))return {success:false,message:'현재 계정 권한을 다시 확인해주세요. 처음부터 로그인해야 합니다.'};
  const factor=await mfaFactorResult_(env,credential,input,pending.sms);
  if(!factor.ok)return mfaFailure_(env,credential.principal,request,factor.setupRequired?'인증 앱 설정 키 확인이 필요합니다. 복구 코드를 사용하거나 운영 책임자에게 문의해주세요.':undefined);
  const result=await mfaCommit_(env,{credential,record:factor.record,actor,pending:{token,kind:MFA_LOGIN_KIND_,raw:row.payload_json}});
  if(!result.success)return result;
  await auditOperatorAccess(env.DB,request,factor.usedRecovery?'MFA_RECOVERY_LOGIN':'MFA_LOGIN_SUCCESS','SUCCESS',actor.name);
  return result.actor;
}
async function changeMfaSettings_(env,input,actorArg,disable,request){
  const actor=await getActor(env,actorArg);
  if(!actor||actor._paperEntry)return {success:false,message:'본인의 운영 계정으로 다시 로그인해주세요.'};
  const credential=await mfaCredential_(env,actor);
  if(!credential.record?.enabled)return {success:false,message:'등록된 인증 앱이 없습니다.'};
  if(!await mfaAttemptAllowed_(env,credential.principal,request)||!await mfaVerifyFirstFactor_(env,actor,{...input,useRecentLogin:false},request))return {success:false,message:'현재 로그인 정보와 인증번호를 다시 확인해주세요.'};
  let smsPending=null;
  if(credential.record.method==='sms'&&input?.useRecovery!==true){
    const token=safeStr(input?.smsChallengeToken),row=await env.DB.prepare('SELECT payload_json FROM sessions WHERE token=? AND kind=? AND expires_at>?').bind(token,'MFA_SMS_MANAGE_V1',nowIso()).first(),value=parseJson(row?.payload_json,null);
    if(!value||value.principal!==credential.principal||value.version!==credential.record.version||value.ownerTokenHash!==await sha256Hex_(actor.judgeToken))return {success:false,message:'문자 인증번호를 먼저 요청해주세요.'};
    smsPending={token,kind:'MFA_SMS_MANAGE_V1',raw:row.payload_json,value};
  }
  const factor=await mfaFactorResult_(env,credential,input,smsPending?.value.sms);
  if(!factor.ok)return mfaFailure_(env,credential.principal,request);
  const recovery=disable?null:await generateRecoveryCodes(credential.principal);
  const record=disable?{version:uuid(),enabled:false,disabledAt:nowIso()}:{...factor.record,version:uuid(),recoverySalt:recovery.salt,recoveryHashes:recovery.hashes};
  const result=await mfaCommit_(env,{credential,record,actor,baseToken:actor.judgeToken,pending:smsPending});
  if(!result.success)return result;
  await logSecurityEvent_(env,disable?'MFA_DISABLED':'MFA_RECOVERY_ROTATED',actor.name,credential.principal,'SUCCESS',disable?'개인 인증 앱 해제 · 이전 세션 만료':'복구 코드 교체 · 이전 코드와 세션 만료');
  return {...result,...(recovery?{recoveryCodes:recovery.codes}:{}),message:disable?'2단계 인증을 해제했습니다.':'복구 코드를 새로 발급했습니다. 이전 복구 코드는 더 이상 사용할 수 없습니다.'};
}
async function getAccountSecurityEvents_(env,actorArg,request,options){
  const actor=await getActor(env,actorArg);
  if(!hasAdmin(actor)||actor._paperEntry){
    await auditOperatorAccess(env.DB,request,'SECURITY_ACCESS_DENIED','DENIED','',{sample:true});
    return {success:false,message:'보안 기록은 전체관리자만 조회할 수 있습니다.'};
  }
  return readOperatorSecurity(env.DB,request,options,env.SECURITY_MONITOR_STARTED_AT);
}
async function changeOperatorIpBlock_(env,input,actorArg,request,remove){
  const actor=await getActor(env,actorArg);
  if(!hasAdmin(actor)||actor._paperEntry){
    await auditOperatorAccess(env.DB,request,'SECURITY_ACCESS_DENIED','DENIED','',{sample:true});
    return {success:false,message:'접속 차단은 전체관리자만 관리할 수 있습니다.'};
  }
  return changeOperatorIpBlock(env.DB,request,actor,input,remove);
}
async function hydrateActorFromOperators_(env, actor) {
  if (!actor) return null;
  const name = safeStr(actor.name || actor.judgeName || actor.operatorName || '');
  const phone = normalizePhone(actor.phone || '');
  if (!name || !phone) return null;
  try {
    const rows = await env.DB.prepare('SELECT * FROM operators WHERE phone=? ORDER BY id').bind(phone).all();
    const list = operatorRowsForLogin_(rows.results || [], name, phone);
    // 계정이 삭제되었거나 오늘 유효한 날짜 권한이 없으면 세션에 남아 있던 이전 역할을 재사용하지 않습니다.
    if (!list.length) return null;

    const admin = list.find(x => operatorIsAdminRow_(x));
    const highest = bestOperatorRow_(list);
    const primary = admin || highest || {};
    const primaryType = admin ? 'ADMIN' : normalizeAccountType_(highest && highest.account_type, highest && highest.role);
    const primaryRole = admin ? '관리자' : safeStr((highest && highest.role) || primary.role || '');

    const accessSet = new Set();
    const teamMap = {}, roleMap = {}, accountTypeMap = {};
    for (const row of list) {
      const rowType = normalizeAccountType_(row.account_type || 'JUDGE', row.role || '');
      const role = safeStr(row.role || '');
      const team = safeStr(row.team_group || '');
      const codes = accessCodes_(row.access || '');
      if (codes.includes('ALL') || rowType === 'ADMIN') {
        accessSet.add('ALL');
        COMPETITION_CODES.forEach(code => {
          if (team) teamMap[code] = team;
          if (role) roleMap[code] = role;
          if (rowType) accountTypeMap[code] = rowType;
        });
        continue;
      }
      for (const code of codes) {
        accessSet.add(code);
        if (team) teamMap[code] = team;
        if (role) roleMap[code] = role;
        if (rowType) accountTypeMap[code] = rowType;
      }
    }
    const access = accessSet.has('ALL') ? 'ALL' : Array.from(accessSet).filter(c => COMPETITION_CODES.includes(c)).sort((a,b) => COMPETITION_CODES.indexOf(a) - COMPETITION_CODES.indexOf(b)).join(',');
    return {
      ...actor,
      name: primary.name || name,
      judgeName: primary.name || name,
      affiliation: primary.affiliation || '',
      phone,
      type: primaryType,
      accountType: primaryType,
      role: primaryRole,
      systemAdmin:!!admin&&isSiteSystemAdmin_(env,{name:primary.name,phone}),
      // Always recompute from live registrations. The system account also
      // leads KCR and KCAC; neither a regular admin nor a KCR-only lead inherits this.
      managedBlindCodes:['KCR','KCAC'].filter(code=>
        (admin&&isSiteSystemAdmin_(env,{name:primary.name,phone}))||
        list.some(r=>normalizeAccountType_(r.account_type,r.role)==='TEAMLEAD'&&
          accessCodes_(r.access).some(c=>c==='ALL'||c===code))),
      access,
      accessCodes: access === 'ALL' ? ['ALL'] : access.split(',').filter(Boolean),
      teamGroup: primary.team_group || '',
      // 관리자 등록값이 최종 기준입니다. 세션에 남아 있던 삭제 전 역할·팀을 합치면
      // 권한을 수정하거나 제거해도 오래된 메뉴가 계속 보일 수 있으므로 최신 DB 맵으로 교체합니다.
      teamMap,
      roleMap,
      accountTypeMap,
      permissionDate: koreaDateKey_(),
      operatorRows: list.map(r => ({
        rowIndex: r.id,
        accountType: normalizeAccountType_(r.account_type || '', r.role || ''),
        access: normalizeAccess_(r.access),
        teamGroup: r.team_group || '',
        role: r.role || '',
        effectiveDate: normalizeEffectiveDate_(r.effective_date || r.effectiveDate)
      }))
    };
  } catch (e) {
    // A transient database failure must not restore a removed/older role.
    // Propagate the error so the client can retry without clearing its draft.
    throw e;
  }
}

async function actorFromIdentityFallback_(env, actorArg) {
  // Kept as a fail-closed compatibility symbol for old callers. Name and phone
  // are identifiers, not authentication credentials, and must not mint sessions.
  return null;
}
async function getActor(env, actor) {
  if (!actor) return null;
  if (typeof actor === 'string') actor = { judgeToken: actor };

  const rawToken = safeStr(actor.judgeToken || actor.actorToken || '');
  const token = rawToken==='cookie' ? safeStr(env.__kclCookieSession) : rawToken;
  if (token) {
    const row = await env.DB.prepare(`SELECT s.kind,s.payload_json,
      (SELECT setting_value FROM system_settings WHERE setting_key=?) AS password_only,
      (SELECT operator_name FROM operator_accounts WHERE phone=json_extract(s.payload_json,'$.phone') AND state='active') AS linked_name
      FROM sessions s WHERE s.token=? AND s.expires_at>?`).bind(OPERATOR_ACCOUNT_ONLY,token,nowIso()).first();
    const payload = row ? parseJson(row.payload_json, null) : null;
    if (payload) {
      if(row.kind===PAPER_ENTRY_KIND)return paperEntryActor_(env,payload,token);
      if(!['judge','admin'].includes(row.kind))return null;
      let account=null;
      if(payload.operatorCredentialId){
        // Password changes invalidate prior sessions without touching scores or drafts.
        account=await accountSessionRecord(env.DB,payload);
        if(!account)return null;
      }else{
        if(row.password_only==='1'||(row.linked_name&&normalizePersonName_(row.linked_name)===normalizePersonName_(payload.name)))return null;
        const credential=await mfaCredential_(env,payload);
        if((credential.record&&payload.mfaVersion!==credential.record.version)||(!credential.record&&payload.mfaVersion))return null;
      }
      const hydrated = await hydrateActorFromOperators_(env, payload);
      if (hydrated && (!account || hasAdmin(hydrated)===(account.kind==='admin'))) {
        // Keep the still-valid token attached. Older session payloads were saved
        // before judgeToken was added, so returning them without a token made
        // follow-up admin calls lose authorization.
        hydrated.judgeToken = token;
        return hydrated;
      }
    }
  }

  return null;
}
async function requireActorForCode_(env, actorArg, code, message) {
  const actor = await getActor(env, actorArg);
  if (!actor) return { ok: false, res: { success: false, message: message || '로그인이 만료되었습니다. 다시 로그인해주세요.' } };
  if (code && !hasAccess(actor, code)) return { ok: false, res: { success: false, message: code + ' 접근 권한이 없습니다.' } };
  return { ok: true, actor };
}
async function requireManageActorForCode_(env, actorArg, code, message) {
  const actor = await getActor(env, actorArg);
  if (!actor) return { ok: false, res: { success: false, message: message || '로그인이 만료되었습니다. 다시 로그인해주세요.' } };
  if (code && !hasManageAccess(actor, code)) return { ok: false, res: { success: false, message: code + ' 관리 권한이 없습니다.' } };
  return { ok: true, actor };
}

const IKRC_FINAL_JUDGE_ROSTER_KEY = 'ikrc_final_judge_roster';
async function loadIkrcFinalPanel_(env) {
  const setting = await env.DB.prepare('SELECT setting_value FROM system_settings WHERE setting_key=?')
    .bind(IKRC_FINAL_JUDGE_ROSTER_KEY).first();
  const roster = parseJson(setting && setting.setting_value, null);
  const ids = [roster?.headOperatorId, ...(Array.isArray(roster?.sensoryOperatorIds) ? roster.sensoryOperatorIds : [])];
  if (ids.length !== 6 || new Set(ids).size !== 6 || !ids.every(id => Number.isSafeInteger(id) && id > 0)) return null;
  const accounts = await env.DB.prepare('SELECT id, name, phone, role FROM operators WHERE id IN (?,?,?,?,?,?)').bind(...ids).all();
  if ((accounts.results || []).length !== ids.length) return null;
  return ids.map((id, index) => {
    const account = accounts.results.find(row => Number(row.id) === id);
    // Current IKRC account roles take precedence over a stale roster slot.
    const seat = isHeadRole_(account.role) ? 'head' : (ikrcFinalJudgeSeat_(account.role) || (index ? 'sensory' : 'head'));
    return {...account, seat};
  });
}
function ikrcApplyFinalPanel_(rows, panel, fallbackRound='') {
  if (!panel) return rows;
  return (rows || []).map(row => {
    if (roundName_(ikrcScoreRound_(row), fallbackRound) !== '결선' || isCalibrationMode_(ikrcScoreMode_(row))) return row;
    // Resolve historical role labels by the assigned account, never by score order.
    const matches = panel.filter(account => scoreOwnedByActor_(row, account));
    if (matches.length !== 1) return {...row, ikrcRankingExcluded:true};
    const account = matches[0];
    return {...row, role:account.seat === 'head' ? '센서리 헤드 심사위원' : '센서리 심사위원', ikrcPanelOperatorId:Number(account.id), ikrcRankingExcluded:account.seat !== 'sensory'};
  });
}

const IKRC_OFFICIAL_SELECTION_KIND_ = 'IKRC_OFFICIAL_SELECTION';
function ikrcScoreRefKey_(value) {
  const ref = parseReviewRowRef_(value);
  return String(ref.id) + ':' + String(ref.payloadRowIndex || 0);
}
function ikrcSelectionBucket_(item) {
  return JSON.stringify([roundName_(item.round || item['라운드'], ''), safeStr(itemNumber_(item)).toUpperCase(), itemJudgeIdentityKey_(item)]);
}
async function loadIkrcOfficialSelections_(env) {
  const result = await env.DB.prepare("SELECT token, payload_json FROM sessions WHERE kind=? AND expires_at>?")
    .bind(IKRC_OFFICIAL_SELECTION_KIND_, nowIso()).all();
  const map = new Map();
  (result.results || []).forEach(row => {
    const selection = parseJson(row.payload_json, {});
    if (safeStr(selection.bucket) && safeStr(selection.rowIndex)) map.set(selection.bucket, {...selection, token:row.token, storedPayload:row.payload_json});
  });
  return map;
}
async function ikrcSelectionToken_(bucket) {
  return IKRC_OFFICIAL_SELECTION_KIND_ + ':' + await sha256Hex_(bucket);
}
function ikrcApplyOfficialSelections_(items, selections) {
  const groups = new Map(), metadata = new Map();
  (items || []).forEach(item => {
    if (isCalibrationMode_(item.mode || item['모드'])) return;
    const bucket = ikrcSelectionBucket_(item);
    if (!groups.has(bucket)) groups.set(bucket, []);
    groups.get(bucket).push(item);
  });
  groups.forEach((rows, bucket) => {
    const selection = selections && selections.get(bucket);
    let chosen = null, source = selection ? 'manual' : 'latest';
    if (selection) chosen = rows.find(row => ikrcScoreRefKey_(row.rowIndex) === ikrcScoreRefKey_(selection.rowIndex)) || null;
    else rows.forEach(row => { if (scoreItemIsNewer_(row, chosen)) chosen = row; });
    // Older paper saves cleared the operator bucket, but finals use the assigned
    // panel seat. Recover only a later manager-authorized replacement when that
    // stale selection points to a removed row. Valid selections remain binding.
    if (selection && !chosen) {
      const selectedAt = Date.parse(selection.selectedAt);
      let enteredAt = -Infinity;
      rows.forEach(row => {
        const audit = row.payload?.paperEntryAudit, time = Date.parse(audit?.enteredAt);
        if (audit?.source !== 'paper-transcription' || !Number.isFinite(selectedAt) || !Number.isFinite(time) || time < selectedAt) return;
        if (time > enteredAt || (time === enteredAt && scoreItemIsNewer_(row, chosen))) { chosen = row; enteredAt = time; }
      });
      if (chosen) source = 'paper';
    }
    rows.forEach(row => metadata.set(row, {ikrcOfficialSelected:row === chosen, ikrcRankingSuppressed:row !== chosen,
      ikrcHistoryCount:rows.length, ikrcSelectionSource:source, ikrcSelectionMissing:!chosen}));
  });
  return (items || []).map(item => metadata.has(item) ? {...item, ...metadata.get(item)} : item);
}
async function ikrcScoreHistoryContext_(env, request, actorArg) {
  const auth = await requireManageActorForCode_(env, actorArg, 'IKRC', '과거 평가 선택은 IKRC 팀장·관리자 권한이 필요합니다.');
  if (!auth.ok) return auth.res;
  const round = rankingRoundScope_(request && request.round);
  if (!['예선','결선'].includes(round)) return {success:false,message:'과거 평가를 확인할 라운드를 선택해주세요.'};
  const cfg = await env.DB.prepare("SELECT * FROM competitions WHERE code='IKRC'").first();
  const result = await env.DB.prepare("SELECT * FROM scores WHERE competition_code='IKRC' ORDER BY id DESC").all();
  const originals = result.results || [], panel = await loadIkrcFinalPanel_(env);
  const raw = ikrcApplyFinalPanel_(originals, panel, cfg && cfg.current_round);
  const headers = mergeHeaders('IKRC', raw);
  const station = ikrcActorAssignedStationServer_(auth.actor, cfg);
  const scoped = station ? raw.filter(row => ikrcScoreBelongsToStationServer_(row, station)) : raw;
  const items = scoped.flatMap(row => rowToReviewItems_(row, 'IKRC', headers, cfg && cfg.current_round))
    .filter(item => roundName_(item.round, '') === round && !isCalibrationMode_(item.mode));
  const reference = items.find(item => ikrcScoreRefKey_(item.rowIndex) === ikrcScoreRefKey_(request && request.rowIndex));
  if (!reference) return {success:false,message:'확인할 평가를 찾지 못했습니다. 현재 목록에서 다시 선택해주세요.'};
  const bucket = ikrcSelectionBucket_(reference), selections = await loadIkrcOfficialSelections_(env);
  const candidates = ikrcApplyOfficialSelections_(items.filter(item => ikrcSelectionBucket_(item) === bucket), selections);
  const ids = new Set(candidates.map(item => parseReviewRowRef_(item.rowIndex).id));
  const guardedRows = originals.filter(row => ids.has(Number(row.id)));
  const revisions = new Map();
  for (const row of guardedRows) revisions.set(Number(row.id), await finalEvaluationRevision_(row));
  const token = await ikrcSelectionToken_(bucket), storedPayload = selections.get(bucket)?.storedPayload || null;
  const revision = await sha256Hex_(JSON.stringify([bucket, storedPayload, candidates.map(item => [ikrcScoreRefKey_(item.rowIndex), revisions.get(parseReviewRowRef_(item.rowIndex).id)])]));
  return {success:true,actor:auth.actor,cfg,reference,bucket,candidates,guardedRows,revisions,token,storedPayload,revision,round};
}
async function getIkrcScoreHistory(env, request, actorArg) {
  const context = await ikrcScoreHistoryContext_(env, request, actorArg);
  if (!context.success) return context;
  return {success:true,round:context.round,unit:itemNumber_(context.reference),judgeName:context.reference.judgeName,
    historyRevision:context.revision,entries:context.candidates.map(item => ({
      rowIndex:item.rowIndex,revision:context.revisions.get(parseReviewRowRef_(item.rowIndex).id),
      totalScore:ikrcSensoryBaseScoreFromItem_(item),submittedAt:item.submittedAt,status:returnedEvaluation_(item)?'반려':itemOfficialDq_(item)?'실격':'평가완료',
      isSelected:!!item.ikrcOfficialSelected,canSelect:!item.ikrcRankingExcluded && !isHeadRole_(item.role),
      comment:safeStr(item['종합코멘트'] || item.comment),
      scores:{flavor:firstNumberFromKeys_(item,['Flavor(플레이버) ×3','Flavor(플레이버)','Flavor']),
        cleanCup:firstNumberFromKeys_(item,['Clean Cup(클린컵) ×2','Clean Cup(클린컵)','Clean Cup']),
        sweetness:firstNumberFromKeys_(item,['Sweetness(스윗니스) ×2','Sweetness(스윗니스)','Sweetness']),
        acidity:firstNumberFromKeys_(item,['Acidity(산미)','Acidity']),
        mouthfeel:firstNumberFromKeys_(item,['Mouthfeel(마우스필) ×2','Mouthfeel(마우스필)','Mouthfeel'])}
    }))};
}
async function selectIkrcOfficialScore(env, request, actorArg) {
  const context = await ikrcScoreHistoryContext_(env, request, actorArg);
  if (!context.success) return context;
  if (request.historyRevision !== context.revision) return {success:false,stale:true,message:'평가 또는 선택 상태가 변경되었습니다. 과거 평가 목록을 다시 확인해주세요.'};
  const target = context.candidates.find(item => ikrcScoreRefKey_(item.rowIndex) === ikrcScoreRefKey_(request.selectedRowIndex));
  if (!target || target.ikrcRankingExcluded || isHeadRole_(target.role)) return {success:false,message:'같은 심사위원·같은 샘플의 센서리 평가만 선택할 수 있습니다. 헤드는 순위에서 제외됩니다.'};
  const previous = parseJson(context.storedPayload, {}), selectedAt = nowIso();
  const payload = JSON.stringify({competitionCode:'IKRC',round:context.round,unit:itemNumber_(target),bucket:context.bucket,rowIndex:String(target.rowIndex),selectedAt,selectedBy:context.actor.name,
    history:[...(Array.isArray(previous.history)?previous.history:[]),{at:selectedAt,by:context.actor.name,previousRowIndex:previous.rowIndex || null,rowIndex:String(target.rowIndex)}]});
  const guards = context.guardedRows.map(row => ({id:row.id,payload:row.payload_json,status:row.review_status,total:row.total_score}));
  const sql = [
    "WITH guards AS (SELECT value FROM json_each(?)), safe AS MATERIALIZED (SELECT 1 WHERE",
    "NOT EXISTS(SELECT 1 FROM guards g LEFT JOIN scores s ON s.id=json_extract(g.value,'$.id') AND s.competition_code='IKRC'",
    "WHERE s.id IS NULL OR s.payload_json IS NOT json_extract(g.value,'$.payload') OR s.review_status IS NOT json_extract(g.value,'$.status')",
    "OR s.total_score IS NOT json_extract(g.value,'$.total'))",
    "AND (SELECT payload_json FROM sessions WHERE token=?) IS ?)",
    "INSERT INTO sessions(token,kind,payload_json,expires_at,created_at) SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM safe)",
    "ON CONFLICT(token) DO UPDATE SET kind=excluded.kind,payload_json=excluded.payload_json,expires_at=excluded.expires_at,created_at=excluded.created_at"
  ].join('\n');
  const update = env.DB.prepare(sql).bind(JSON.stringify(guards),context.token,context.storedPayload,
    context.token,IKRC_OFFICIAL_SELECTION_KIND_,payload,'2035-12-31T23:59:59.000Z',nowIso());
  const rawTarget = context.guardedRows.find(row => Number(row.id) === parseReviewRowRef_(target.rowIndex).id);
  const finalToken = ikrcStationFinalizationTokenForScore_(rawTarget, context.cfg);
  const result = finalToken ? (await env.DB.batch([update,
    env.DB.prepare("DELETE FROM sessions WHERE kind='IKRC_STATION_FINALIZATION' AND token=? AND changes()=1").bind(finalToken)]))[0] : await update.run();
  if (Number(result.meta?.changes) !== 1) return {success:false,stale:true,message:'동시에 평가가 변경되어 선택하지 않았습니다. 입력 내용은 유지됩니다. 목록을 다시 확인해주세요.'};
  return {success:true,unit:itemNumber_(target),selectedRowIndex:target.rowIndex,
    message:returnedEvaluation_(target)?'이 평가 1건을 선택했습니다. 반려 내용을 수정·재제출하면 순위에 반영됩니다.':'이 평가 1건만 순위에 반영합니다. 다른 기록은 비교용으로 보존됩니다.'};
}

function ikrcFinalJudgeSeat_(role) {
  const value = safeStr(role);
  if (/테크니컬|technical/i.test(value)) return '';
  if (isHeadRole_(value)) return 'head';
  return /센서리|sensory/i.test(value) ? 'sensory' : '';
}
async function ikrcFinalJudgeAccessError_(env, actor, round, category) {
  if (normalizeRoundForCompetition_('IKRC', round) !== '결선' || category !== 'competition') return null;
  const setting = await env.DB.prepare('SELECT setting_value FROM system_settings WHERE setting_key=?')
    .bind(IKRC_FINAL_JUDGE_ROSTER_KEY).first();
  // Roster restrictions are opt-in for this round only; no operator permissions are removed.
  if (!setting) return null;
  const roster = parseJson(setting.setting_value, null);
  const sensory = roster?.sensoryOperatorIds;
  const ids = [roster?.headOperatorId, ...(Array.isArray(sensory) ? sensory : [])];
  if (ids.length !== 6 || new Set(ids).size !== 6 || !ids.every(id => Number.isSafeInteger(id) && id > 0)) {
    return {success:false, errorCode:'IKRC_FINAL_ROSTER_INVALID', message:'IKRC 결선 심사단 설정을 확인해주세요. 입력 내용은 유지됩니다.'};
  }
  const seat = ikrcFinalJudgeSeat_(actor?.roleMap?.IKRC || actor?.role);
  const panel = await loadIkrcFinalPanel_(env);
  const allowedIds = panel ? panel.filter(account => account.seat === seat).map(account => Number(account.id))
    : (seat === 'head' ? [roster.headOperatorId] : (seat === 'sensory' ? sensory : []));
  const rows = Array.isArray(actor?.operatorRows) ? actor.operatorRows : [];
  const allowed = actorAccountTypeForCode_(actor,'IKRC') === 'JUDGE' && rows.some(row =>
    allowedIds.includes(Number(row.rowIndex)) && ikrcFinalJudgeSeat_(row.role) === seat &&
    normalizeAccountType_(row.accountType, row.role) === 'JUDGE' &&
    accessCodes_(row.access).some(code => code === 'IKRC' || code === 'ALL'));
  return allowed ? null : {success:false, errorCode:'IKRC_FINAL_JUDGE_NOT_ASSIGNED',
    message:'IKRC 결선 공식 평가는 지정된 헤드 1명과 센서리 5명만 제출할 수 있습니다. 입력 내용은 유지됩니다.'};
}
async function checkIkrcFinalJudgeAccess(env, actorArg) {
  const auth = await requireActorForCode_(env, {judgeToken:safeStr(actorArg?.judgeToken)}, 'IKRC', 'IKRC 평가 로그인이 만료되었습니다. 다시 로그인해주세요.');
  if (!auth.ok) return auth.res;
  const cfg = paperEntryConfig_(await readEvaluationCompetition_(env,'IKRC'),auth.actor);
  if (!cfg || normalizeRoundForCompetition_('IKRC', cfg.current_round) !== '결선') {
    return {success:false, message:'IKRC 운영 라운드가 변경되었습니다. 평가 화면을 다시 열어주세요.'};
  }
  // Administrators can inspect the form without becoming an official scoring seat.
  if (hasAdmin(auth.actor)) return {success:true, previewOnly:true};
  return (await ikrcFinalJudgeAccessError_(env, auth.actor, cfg.current_round, 'competition')) || {success:true};
}
function payloadIdentityCandidates_(payload) {
  payload = payload && typeof payload === 'object' ? payload : {};
  const judge = payload.judge && typeof payload.judge === 'object' ? payload.judge : {};
  return {
    names: [payload.judgeName, payload.name, payload.operatorName, judge.name],
    phones: [payload.judgePhone, payload.phone, payload.operatorPhone, judge.phone],
    tokens: [payload.judgeToken, payload.actorToken, payload.operatorToken, payload.token, judge.judgeToken, judge.actorToken],
    identityKeys: [payload.operatorIdentityKey, payload.judgeIdentityKey, judge.operatorIdentityKey, judge.identityKey]
  };
}
function scoreOwnedByActor_(scoreRow, actor) {
  if (!scoreRow || !actor) return false;
  const actorName = normalizePersonName_(actor.name || actor.judgeName || actor.operatorName || '');
  const actorPhone = normalizePhone(actor.phone || '');
  const actorIdentityKey = operatorIdentityKey_(actor.name || actor.judgeName || actor.operatorName || '', actorPhone);
  const actorToken = safeStr(actor.judgeToken || actor.actorToken || actor.operatorToken || '');
  const payload = parseJson(scoreRow.payload_json, {});
  const ids = payloadIdentityCandidates_(payload);
  const names = [scoreRow.judge_name].concat(ids.names || []).map(v => normalizePersonName_(v)).filter(Boolean);
  const phones = (ids.phones || []).map(v => normalizePhone(v)).filter(Boolean);
  const tokens = (ids.tokens || []).map(v => safeStr(v)).filter(Boolean);
  const identityKeys = (ids.identityKeys || []).map(v => safeStr(v)).filter(Boolean);
  // Stage107 이후 제출은 인증된 이름+연락처 키를 최우선으로 사용합니다.
  // 같은 연락처를 공유하는 서로 다른 이름의 계정이 상대 기록을 소유한 것으로 오인하지 않게 합니다.
  if (identityKeys.length) return !!actorIdentityKey && identityKeys.some(key => key === actorIdentityKey);
  // 구버전 기록도 저장된 심사위원 이름이 있으면 이름을 먼저 확인합니다.
  // 이름이 명시된 다른 계정의 기록을 같은 연락처라는 이유만으로 소유 처리하지 않습니다.
  if (actorToken && tokens.some(t => t === actorToken)) return true;
  if (actorName && names.length) return names.some(n => n === actorName);
  if (actorPhone && phones.some(p => p === actorPhone)) return true;
  return false;
}
function reviewManageScopeRequested_(actorArg) {
  const scope = safeStr(actorArg && (actorArg.reviewScope || actorArg.scope || '')).toLowerCase();
  return scope === 'manage' || actorArg && actorArg.manageReview === true;
}
function reviewManageAllowed_(actor, code, actorArg) {
  const scope = safeStr(actorArg && (actorArg.reviewScope || actorArg.scope)).toLowerCase();
  const token = safeStr(typeof actorArg==='string'?actorArg:actorArg?.judgeToken||actorArg?.actorToken);
  return hasManageAccess(actor, code) && (reviewManageScopeRequested_(actorArg) ||
    (hasAdmin(actor) && !!token && actor.judgeToken===token && scope !== 'own' && actorArg?.manageReview !== false));
}
function reviewRoleCategoryServer_(roleText) {
  const r = safeStr(roleText).replace(/\s/g, '').toLowerCase();
  const hasTech = /technical|tech|^t\d*$|^tjudge\d*$|^technicaljudge\d*$|\uD14C\uD06C|\uAE30\uC220/.test(r);
  const hasSensory = /sensory|sensor|^s\d*$|^sjudge\d*$|^sensoryjudge\d*$|\uC13C\uC11C|\uAC10\uAC01/.test(r);
  const hasHead = /head|\uD5E4\uB4DC/.test(r);
  if (hasHead) return 'head';
  if (hasTech && !hasSensory) return 'technical';
  if (hasSensory && !hasTech) return 'sensory';
  if (hasTech) return 'technical';
  if (hasSensory) return 'sensory';
  return '';
}
function actorReviewRoleCategory_(actor, code) {
  if (!actor) return '';
  const c = safeStr(code).toUpperCase();
  const roleMap = actor.roleMap && typeof actor.roleMap === 'object' ? actor.roleMap : {};
  return reviewRoleCategoryServer_(roleMap[c] || actor.role || actor.judgeRole || actor.operatorRole || actor.type || actor.accountType || '');
}
function scoreReviewRoleCategory_(scoreRow) {
  if (!scoreRow) return '';
  const payload = parseJson(scoreRow.payload_json, {});
  return reviewRoleCategoryServer_(scoreRow.role || payload.judgeRole || payload.role || payload.operatorRole || payload.actorRole || '');
}
function reviewRoleScopeMatches_(scoreRow, actor, code) {
  const actorCategory = actorReviewRoleCategory_(actor, code);
  if (!actorCategory || actorCategory === 'head') return true;
  const scoreCategory = scoreReviewRoleCategory_(scoreRow);
  if (!scoreCategory || scoreCategory === 'head') return true;
  return actorCategory === scoreCategory;
}
function reviewScoreVisibleToActor_(scoreRow, actor, code, canManage) {
  if (canManage) return true;
  return scoreOwnedByActor_(scoreRow, actor) && reviewRoleScopeMatches_(scoreRow, actor, code);
}
function canReviewScoreRow_(scoreRow, actor, code, canManage) {
  return reviewScoreVisibleToActor_(scoreRow, actor, code, canManage);
}
function hasAdmin(actor) {
  if (!actor) return false;
  if (normalizeAccountType_(actor.type || actor.accountType || '', actor.role || '') === 'ADMIN') return true;
  const rows = Array.isArray(actor.operatorRows) ? actor.operatorRows : [];
  return rows.some(r => normalizeAccountType_(r.accountType || r.account_type || '', r.role || '') === 'ADMIN');
}
function hasAccess(actor, code) {
  if (!actor) return false;
  if (hasAdmin(actor)) return true;
  const access = actorAccessCodes_(actor);
  if (access.includes('ALL')) return true;
  return access.includes(String(code || '').toUpperCase());
}

async function getAdminConsoleData(env, actorArg, competitionCode) {
  const actor = await getActor(env, actorArg);
  if (!actor || (!hasAdmin(actor) && !hasTeamLead(actor))) return { success: false, message: '관리 권한이 없습니다.' };
  const code = competitionCode == null ? null : safeStr(competitionCode).trim().toUpperCase();
  if (code !== null && (!COMPETITION_CODES.includes(code) || !hasManageAccess(actor, code))) {
    return { success: false, message: '해당 대회의 운영팀장 계정으로 로그인해 주세요.' };
  }
  const cfg = await getConfig(env);
  const managed = actorManageCodes_(actor);
  const visibleConfigs = (cfg.configs || []).filter(competition =>
    managed.includes(competition.code) && (code === null || competition.code === code)
  );
  return {
    success: true,
    configs: visibleConfigs
  };
}

function d1UsageUtcDate_() {
  return new Date().toISOString().slice(0, 10);
}
function d1UsageLimit_(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}
function d1UsagePlan_(env) {
  // 현재 계정은 Workers Paid이므로 값이 비어 있어도 유료 플랜 기준을 기본으로 합니다.
  // 향후 무료 플랜으로 전환하면 Pages 변수 D1_USAGE_PLAN=free_daily로 명시할 수 있습니다.
  return safeStr(env && env.D1_USAGE_PLAN).toLowerCase() === 'free_daily' ? 'free_daily' : D1_USAGE_DEFAULT_PLAN;
}
function d1UsageCycleStartDay_(env) {
  return Math.max(1, Math.min(28, d1UsageLimit_(env && env.D1_USAGE_BILLING_CYCLE_START_DAY, D1_USAGE_DEFAULT_CYCLE_START_DAY)));
}
function d1UsagePeriod_(env, referenceDate) {
  const now = referenceDate instanceof Date ? referenceDate : new Date();
  const plan = d1UsagePlan_(env);
  if (plan === 'free_daily') {
    const startDate = now.toISOString().slice(0, 10);
    return {
      plan,
      label:'무료 티어 · 일일 사용량',
      startDate,
      endDate:startDate,
      resetAt:new Date(Date.parse(startDate + 'T00:00:00.000Z') + 24 * 60 * 60 * 1000).toISOString()
    };
  }
  const startDay = d1UsageCycleStartDay_(env);
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), startDay));
  if (now.getTime() < start.getTime()) start.setUTCMonth(start.getUTCMonth() - 1);
  const reset = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, startDay));
  return {
    plan,
    label:'Workers Paid · 청구 주기 누적',
    startDate:start.toISOString().slice(0, 10),
    endDate:now.toISOString().slice(0, 10),
    resetAt:reset.toISOString()
  };
}
function d1UsageLimits_(env, plan) {
  const paid = plan !== 'free_daily';
  const fallbackRead = paid ? D1_PAID_CYCLE_READ_LIMIT : D1_FREE_DAILY_READ_LIMIT;
  const fallbackWrite = paid ? D1_PAID_CYCLE_WRITE_LIMIT : D1_FREE_DAILY_WRITE_LIMIT;
  let readLimit = d1UsageLimit_(env && env.D1_USAGE_READ_LIMIT, fallbackRead);
  let writeLimit = d1UsageLimit_(env && env.D1_USAGE_WRITE_LIMIT, fallbackWrite);
  // 과거 배포에서 남아 있을 수 있는 무료 티어 값은 Workers Paid 표시에 적용하지 않습니다.
  if (paid && readLimit === D1_FREE_DAILY_READ_LIMIT) readLimit = fallbackRead;
  if (paid && writeLimit === D1_FREE_DAILY_WRITE_LIMIT) writeLimit = fallbackWrite;
  return { readLimit, writeLimit };
}
function d1UsageMetric_(used, limit) {
  const safeUsed = Math.max(0, Number(used) || 0);
  const safeLimit = Math.max(1, Number(limit) || 1);
  const remaining = Math.max(0, safeLimit - safeUsed);
  return {
    used: safeUsed,
    limit: safeLimit,
    remaining,
    usedPercent: (safeUsed / safeLimit) * 100,
    remainingPercent: (remaining / safeLimit) * 100
  };
}
function d1UsageSummary_(periodInput, readRows, writeRows, env, updatedAt, storageBytes) {
  const period = typeof periodInput === 'string'
    ? { plan:'free_daily', label:'무료 티어 · 일일 사용량', startDate:periodInput, endDate:periodInput, resetAt:new Date(Date.parse(periodInput + 'T00:00:00.000Z') + 24 * 60 * 60 * 1000).toISOString() }
    : (periodInput || d1UsagePeriod_(env));
  const limits = d1UsageLimits_(env, period.plan);
  return {
    usageScope:'account',
    plan:period.plan,
    periodLabel:period.label,
    periodStart:period.startDate,
    periodEnd:period.endDate,
    utcDate:period.endDate,
    updatedAt: updatedAt || nowIso(),
    resetAt:period.resetAt,
    read: d1UsageMetric_(readRows, limits.readLimit),
    write: d1UsageMetric_(writeRows, limits.writeLimit),
    storage: d1UsageMetric_(storageBytes, d1UsageLimit_(env && env.D1_USAGE_STORAGE_LIMIT_BYTES, D1_INCLUDED_STORAGE_LIMIT_BYTES))
  };
}
function d1UsageDatabaseDefinitions_(env) {
  return [
    {
      key:'kcl',
      databaseId:safeStr(env && env.D1_USAGE_KCL_DATABASE_ID) || D1_USAGE_DEFAULT_KCL_DATABASE_ID,
      label:'KCL 평가'
    },
    {
      key:'thecup',
      databaseId:safeStr(env && env.D1_USAGE_THECUP_DATABASE_ID) || D1_USAGE_DEFAULT_THECUP_DATABASE_ID,
      label:'더컵에듀'
    }
  ];
}
function d1UsageCacheKey_(period) {
  const key = typeof period === 'string' ? period : [period && period.plan, period && period.startDate, period && period.endDate].join(':');
  return 'd1-usage:' + safeStr(key);
}
function d1UsageCacheRequest_(period) {
  return new Request('https://kcl-d1-usage-cache.invalid/' + encodeURIComponent(d1UsageCacheKey_(period)));
}
async function d1UsageReadCache_(period, allowStale = false) {
  const key = d1UsageCacheKey_(period);
  const now = Date.now();
  const memory = __d1UsageMemoryCache.get(key);
  if (memory && memory.payload && (allowStale || Number(memory.expiresAtMs || 0) > now)) return memory;
  try {
    if (typeof caches === 'undefined' || !caches.default) return allowStale ? memory : null;
    const response = await caches.default.match(d1UsageCacheRequest_(period));
    if (!response) return allowStale ? memory : null;
    const stored = await response.json();
    if (!stored || !stored.payload) return allowStale ? memory : null;
    const item = {
      payload: stored.payload,
      cachedAtMs: Number(stored.cachedAtMs || 0),
      expiresAtMs: Number(stored.expiresAtMs || 0)
    };
    __d1UsageMemoryCache.set(key, item);
    if (allowStale || item.expiresAtMs > now) return item;
  } catch (_) {}
  return allowStale ? memory : null;
}
async function d1UsageWriteCache_(period, payload) {
  const now = Date.now();
  const item = { payload, cachedAtMs:now, expiresAtMs:now + D1_USAGE_CACHE_TTL_MS };
  __d1UsageMemoryCache.set(d1UsageCacheKey_(period), item);
  try {
    if (typeof caches !== 'undefined' && caches.default) {
      await caches.default.put(d1UsageCacheRequest_(period), new Response(JSON.stringify(item), {
        headers:{ 'Content-Type':'application/json', 'Cache-Control':'max-age=' + Math.floor(D1_USAGE_CACHE_TTL_MS / 1000) }
      }));
    }
  } catch (_) {}
  return item;
}
async function fetchD1DailyUsageAnalytics_(env, period) {
  const token = safeStr(env && env.D1_USAGE_ANALYTICS_TOKEN);
  const accountTag = safeStr(env && env.D1_USAGE_ACCOUNT_ID) || D1_USAGE_DEFAULT_ACCOUNT_ID;
  if (!token || !accountTag) throw new Error('D1_USAGE_NOT_CONFIGURED');
  const query = `query KclD1UsageByDatabase($accountTag: String!, $start: Date!, $end: Date!) {
    viewer {
      accounts(filter: { accountTag: $accountTag }) {
        d1AnalyticsAdaptiveGroups(limit: 10000, filter: { date_geq: $start, date_leq: $end }) {
          dimensions { databaseId date }
          sum { rowsRead rowsWritten }
        }
      }
    }
  }`;
  let response;
  try {
    response = await fetch('https://api.cloudflare.com/client/v4/graphql', {
      method:'POST',
      headers:{ 'Authorization':'Bearer ' + token, 'Content-Type':'application/json' },
      body:JSON.stringify({ query, variables:{ accountTag, start:period.startDate, end:period.endDate } })
    });
  } catch (_) {
    throw new Error('D1_USAGE_ANALYTICS_UNAVAILABLE');
  }
  let data;
  try { data = await response.json(); } catch (_) { throw new Error('D1_USAGE_ANALYTICS_UNAVAILABLE'); }
  if (!response.ok || !data || data.errors || data.success === false) throw new Error('D1_USAGE_ANALYTICS_UNAVAILABLE');
  const accounts = data && data.data && data.data.viewer && data.data.viewer.accounts;
  const groups = Array.isArray(accounts) && accounts[0] && accounts[0].d1AnalyticsAdaptiveGroups;
  if (!Array.isArray(groups)) throw new Error('D1_USAGE_ANALYTICS_UNAVAILABLE');
  let rowsRead = 0, rowsWritten = 0, todayRowsRead = 0, todayRowsWritten = 0;
  const definitions = d1UsageDatabaseDefinitions_(env);
  const knownIds = new Set(definitions.map(item => item.databaseId));
  const byDatabase = new Map(definitions.map(item => [item.databaseId, {
    key:item.key,
    databaseId:item.databaseId,
    label:item.label,
    periodRead:0,
    periodWrite:0,
    todayRead:0,
    todayWrite:0,
    storageBytes:0
  }]));
  const other = { key:'other', databaseId:'', label:'기타 D1', periodRead:0, periodWrite:0, todayRead:0, todayWrite:0, storageBytes:0 };
  groups.forEach(group => {
    const sum = group && group.sum || {};
    const read = Math.max(0, Number(sum.rowsRead) || 0);
    const write = Math.max(0, Number(sum.rowsWritten) || 0);
    const dimensions = group && group.dimensions || {};
    const databaseId = safeStr(dimensions.databaseId);
    const date = safeStr(dimensions.date).slice(0, 10);
    const target = knownIds.has(databaseId) ? byDatabase.get(databaseId) : other;
    rowsRead += read;
    rowsWritten += write;
    target.periodRead += read;
    target.periodWrite += write;
    if (date === period.endDate) {
      todayRowsRead += read;
      todayRowsWritten += write;
      target.todayRead += read;
      target.todayWrite += write;
    }
  });
  let storageAvailable = false;
  let storageBytes = 0;
  let storageUpdatedDate = '';
  try {
    const storageQuery = `query KclD1StorageByDatabase($accountTag: String!, $start: Date!, $end: Date!) {
      viewer {
        accounts(filter: { accountTag: $accountTag }) {
          d1StorageAdaptiveGroups(limit: 10000, filter: { date_geq: $start, date_leq: $end }, orderBy: [date_DESC]) {
            dimensions { databaseId date }
            max { databaseSizeBytes }
          }
        }
      }
    }`;
    const storageResponse = await fetch('https://api.cloudflare.com/client/v4/graphql', {
      method:'POST',
      headers:{ 'Authorization':'Bearer ' + token, 'Content-Type':'application/json' },
      body:JSON.stringify({ query:storageQuery, variables:{ accountTag, start:period.startDate, end:period.endDate } })
    });
    const storageData = await storageResponse.json();
    const storageAccounts = storageData && storageData.data && storageData.data.viewer && storageData.data.viewer.accounts;
    const storageGroups = Array.isArray(storageAccounts) && storageAccounts[0] && storageAccounts[0].d1StorageAdaptiveGroups;
    if (storageResponse.ok && !storageData.errors && Array.isArray(storageGroups)) {
      const latestByDatabase = new Map();
      storageGroups.forEach(group => {
        const dimensions = group && group.dimensions || {};
        const databaseId = safeStr(dimensions.databaseId);
        const date = safeStr(dimensions.date).slice(0, 10);
        const size = Math.max(0, Number(group && group.max && group.max.databaseSizeBytes) || 0);
        const previous = latestByDatabase.get(databaseId);
        if (databaseId && (!previous || date >= previous.date)) latestByDatabase.set(databaseId, { date, size });
      });
      latestByDatabase.forEach((item, databaseId) => {
        const target = knownIds.has(databaseId) ? byDatabase.get(databaseId) : other;
        target.storageBytes += item.size;
        storageBytes += item.size;
        if (item.date > storageUpdatedDate) storageUpdatedDate = item.date;
      });
      storageAvailable = true;
    }
  } catch (_) {}
  const usage = d1UsageSummary_(period, rowsRead, rowsWritten, env, nowIso(), storageBytes);
  usage.today = { utcDate:period.endDate, read:todayRowsRead, write:todayRowsWritten };
  usage.storageAvailable = storageAvailable;
  usage.storageUpdatedDate = storageUpdatedDate;
  usage.databaseUsage = [...byDatabase.values(), other].filter(item => item.key !== 'other' || item.periodRead > 0 || item.periodWrite > 0 || item.storageBytes > 0);
  return usage;
}
async function getD1DailyUsage(env, options, actorArg) {
  const actor = await getActor(env, actorArg);
  if (!hasAdmin(actor)) return { success:false, message:'D1 사용량은 전체 관리자만 확인할 수 있습니다.' };
  if (!safeStr(env && env.D1_USAGE_ANALYTICS_TOKEN)) {
    return { success:true, configured:false, message:'Cloudflare D1 분석 전용 키가 아직 연결되지 않았습니다.' };
  }
  const period = d1UsagePeriod_(env);
  const force = !!(options && options.force);
  const cached = await d1UsageReadCache_(period, false);
  const ageMs = cached ? Math.max(0, Date.now() - Number(cached.cachedAtMs || 0)) : Infinity;
  if (cached && (!force || ageMs < D1_USAGE_FORCE_REFRESH_MIN_MS)) {
    return { success:true, configured:true, usage:cached.payload, cached:true, cacheAgeSeconds:Math.floor(ageMs / 1000) };
  }
  try {
    const usage = await fetchD1DailyUsageAnalytics_(env, period);
    const saved = await d1UsageWriteCache_(period, usage);
    return { success:true, configured:true, usage, cached:false, cacheAgeSeconds:Math.max(0, Math.floor((Date.now() - saved.cachedAtMs) / 1000)) };
  } catch (_) {
    const stale = await d1UsageReadCache_(period, true);
    if (stale && stale.payload) {
      return { success:true, configured:true, stale:true, usage:stale.payload, cached:true, cacheAgeSeconds:Math.max(0, Math.floor((Date.now() - Number(stale.cachedAtMs || 0)) / 1000)) };
    }
    return { success:false, message:'Cloudflare D1 사용량 집계를 불러오지 못했습니다. 잠시 후 다시 시도해주세요.' };
  }
}

// Read-only Pages analytics. No score queries, telemetry inserts or background polling.
const operationalHealthMemory_ = new Map();
const operationalHealthPending_ = new Map();
async function getOperationalHealth(env, actorArg) {
  const actor = await getActor(env, actorArg);
  if (!hasAdmin(actor)) return {success:false,message:'서버 상태는 관리자만 확인할 수 있습니다.'};
  const token = safeStr(env.D1_USAGE_ANALYTICS_TOKEN);
  const account = safeStr(env.D1_USAGE_ACCOUNT_ID);
  const script = safeStr(env.KCL_HEALTH_SCRIPT_NAME);
  if (!token || !account || !script) return {success:true,available:false,state:'unavailable',message:'서버 분석 연결을 확인해주세요.'};
  const key = account + '/' + script;
  const cacheUrl = 'https://kcl-runtime-health.invalid/v1/' + encodeURIComponent(key);
  let cached = operationalHealthMemory_.get(key);
  try {
    if (!cached && typeof caches !== 'undefined') {
      const response = await caches.default.match(cacheUrl);
      if (response) cached = await response.json();
    }
  } catch (_) {}
  if (cached && Date.now() < cached.nextCheckAt) return cached.result;
  if (operationalHealthPending_.has(key)) return operationalHealthPending_.get(key);
  const pending = (async()=>{
    let result;
    let interval = 60000;
    try {
      const end = new Date(Math.floor(Date.now()/60000)*60000).toISOString();
      const start = new Date(Date.parse(end)-15*60000).toISOString();
      const query = `query KclPagesHealth($accountTag:string,$start:string,$end:string,$script:string){
        viewer{accounts(filter:{accountTag:$accountTag}){
          totals:pagesFunctionsInvocationsAdaptiveGroups(limit:1,filter:{scriptName:$script,datetime_geq:$start,datetime_lt:$end}){
            sum{requests errors}quantiles{cpuTimeP50 cpuTimeP99}
          }
          statuses:pagesFunctionsInvocationsAdaptiveGroups(limit:20,filter:{scriptName:$script,datetime_geq:$start,datetime_lt:$end}){
            dimensions{status}sum{requests}
          }
        }}}`;
      const response = await fetch('https://api.cloudflare.com/client/v4/graphql',{
        method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
        body:JSON.stringify({query,variables:{accountTag:account,start,end,script}}),signal:AbortSignal.timeout(8000)
      });
      const data = await response.json();
      const rows = data?.data?.viewer?.accounts?.[0];
      if (!response.ok || (data.errors && (!Array.isArray(data.errors) || data.errors.length)) || !Array.isArray(rows?.totals) || !Array.isArray(rows?.statuses)) throw new Error('ANALYTICS_UNAVAILABLE');
      const total = rows.totals[0];
      const requests = Number(total?.sum?.requests);
      const errors = Number(total?.sum?.errors);
      const cpu = value => value == null || !Number.isFinite(Number(value)) ? null : Math.max(0,Number(value))/1000;
      const statuses = rows.statuses.map(row=>({status:safeStr(row.dimensions?.status),requests:Math.max(0,Number(row.sum?.requests)||0)}));
      const resourceErrors = statuses.filter(row=>row.status==='exceededResources').reduce((n,row)=>n+row.requests,0);
      const available = Number.isFinite(requests) && requests>0 && Number.isFinite(errors);
      result = {success:true,available,state:available?(errors>0||resourceErrors>0?'warning':'ok'):'no_data',
        updatedAt:nowIso(),windowStart:start,windowEnd:end,
        requests:available?requests:null,errors:available?errors:null,
        errorPercent:available?Math.round(errors/requests*10000)/100:null,
        cpuP50Ms:available?cpu(total.quantiles?.cpuTimeP50):null,cpuP99Ms:available?cpu(total.quantiles?.cpuTimeP99):null,
        resourceErrors:available?resourceErrors:null,statuses,
        message:available?'':'최근 집계가 없습니다. 정상 여부를 아직 판단할 수 없습니다.'};
    } catch (_) {
      interval = 5*60000; // Analytics rate limits must not cause a retry storm.
      result = cached?.result?.available
        ? {...cached.result,state:'stale',stale:true,message:'최신 집계를 조회하지 못했습니다. 마지막 확인 수치입니다.'}
        : {success:true,available:false,state:'unavailable',message:'서버 분석을 조회하지 못했습니다. 5분 후 다시 확인합니다.'};
    }
    result.nextCheckAt = Date.now()+interval;
    const entry = {nextCheckAt:result.nextCheckAt,result};
    if (operationalHealthMemory_.size>4) operationalHealthMemory_.clear();
    operationalHealthMemory_.set(key,entry);
    try {
      if (typeof caches!=='undefined') await caches.default.put(cacheUrl,new Response(JSON.stringify(entry),{
        headers:{'Content-Type':'application/json','Cache-Control':'max-age=900'}
      }));
    } catch (_) {}
    return result;
  })();
  operationalHealthPending_.set(key,pending);
  try { return await pending; } finally { operationalHealthPending_.delete(key); }
}

async function updateCompetitionAdminSettings(env, payload, actorArg) {
  const actor = await getActor(env, actorArg);
  const code = safeStr(payload && payload.code).toUpperCase();
  if (!code) return { success: false, message: '대회코드가 없습니다.' };
  if (!actor || !hasManageAccess(actor, code)) return { success: false, message: '대회 설정 권한이 없습니다.' };
  const current = await env.DB.prepare('SELECT * FROM competitions WHERE code=?').bind(code).first();
  if (!current) return { success: false, message: '대회를 찾을 수 없습니다: ' + code };
  const nextRound = safeStr(payload.currentRound) || current.current_round || '';
  if ((code === 'KBC' || code === 'MOC') && /본.*결선/.test(nextRound)) {
    return {success:false, message:'본·결선의 진행 단계를 본선 또는 결선으로 선택해주세요.'};
  }
  const currentOptions = parseJson(current.option_settings, {});
  const nextOptions = Object.assign({}, currentOptions, payload.optionSettings && typeof payload.optionSettings === 'object' ? payload.optionSettings : {});
  if(payload.optionSettings&&Object.prototype.hasOwnProperty.call(payload.optionSettings,'debriefingPhases')){
    const phases=payload.optionSettings.debriefingPhases;
    if(!Array.isArray(phases)||phases.some(phase=>!(COMPETITION_ROUNDS[code]||[]).includes(phase)))return {success:false,message:'공개할 디브리핑 단계를 올바르게 선택해주세요.'};
    nextOptions.debriefingPhases=COMPETITION_ROUNDS[code].filter(phase=>phases.includes(phase));
    const open=Object.prototype.hasOwnProperty.call(payload,'debriefing')?!!payload.debriefing:!!current.debriefing;
    if(open&&!nextOptions.debriefingPhases.length)return {success:false,message:'공개할 디브리핑 단계를 한 개 이상 선택해주세요.'};
  }
  if (code === 'KBC') {
    if(currentOptions.kbcFinalSelectionMode==='manual')nextOptions.kbcFinalSelectionMode='manual';
    const rawDay = safeStr(nextOptions.kbcMainDay);
    if (rawDay && !kbcMainDay_(rawDay)) return {success:false,message:'본선 1일차 또는 본선 2일차를 선택해주세요.'};
    if (rawDay) nextOptions.kbcMainDay = kbcMainDay_(rawDay);
    // Choosing a round must never choose or overwrite the finalist roster.
    if (nextRound === '결선' && current.current_round === '본선') {
      const assigned = await env.DB.prepare("SELECT COUNT(*) n FROM participants WHERE competition_code='KBC' AND COALESCE(final_cup_no,'')<>''").first();
      const mains = await env.DB.prepare("SELECT COUNT(*) n FROM participants WHERE competition_code='KBC' AND COALESCE(main_cup_no,'')<>''").first();
      if (!Number(assigned && assigned.n) && Number(mains && mains.n)) {
        return {success:false,message:'선수등록의 결선 탭에서 본선 선수 중 결선 진출자를 먼저 선택해주세요.'};
      }
    }
  }
  let ikrcStationChanged = false;
  let preservedIkrcScoreCount = 0;
  let kcrStationChanged = false;
  let preservedKcrScoreCount = 0;
  if (code === 'IKRC') {
    const checked = validateIkrcStationOptionSettings_(nextOptions.ikrcStations, nextRound);
    if (!checked.ok) return { success:false, message:checked.message };
    const currentStations = ikrcStationSettingsServer_(current, nextRound);
    const nextStations = checked.list;
    if (ikrcStationFingerprintServer_(currentStations) !== ikrcStationFingerprintServer_(nextStations)) {
      ikrcStationChanged = true;
      const scoreCount = await env.DB.prepare('SELECT COUNT(*) AS n FROM scores WHERE competition_code=? AND round=?').bind(code, nextRound).first();
      preservedIkrcScoreCount = Number(scoreCount && scoreCount.n || 0);
    }
    nextOptions.ikrcStations = checked.settings;
  }
  if (code === 'KCR') {
    // Older clients omit closure settings: omission must never reopen a day.
    nextOptions.kcrStations = Object.assign({}, currentOptions.kcrStations || {}, nextOptions.kcrStations || {});
    const checked = validateKcrStationOptionSettings_(nextOptions.kcrStations, nextRound);
    if (!checked.ok) return { success:false, message:checked.message };
    const nextClosedDays = checked.settings.closedPrelimDays || [];
    for (const station of kcrClosedPrelimStations_(current)) {
      if (!nextClosedDays.includes(station.prelimDay)) continue;
      const replacement = checked.settings.byRound['예선'].find(item => item.id === station.id);
      if (!replacement || kcrStationFingerprintServer_([replacement]) !== kcrStationFingerprintServer_([station])) {
        return {success:false, message:'마감된 스테이션의 번호·배정·용도는 변경하거나 삭제할 수 없습니다. 먼저 해당 일차 마감을 해제하고 저장해주세요.'};
      }
    }
    const currentStations = kcrStationSettingsServer_(current, nextRound);
    const nextStations = checked.list;
    if (kcrStationFingerprintServer_(currentStations) !== kcrStationFingerprintServer_(nextStations)) {
      kcrStationChanged = true;
      const scoreCount = await env.DB.prepare('SELECT COUNT(*) AS n FROM scores WHERE competition_code=? AND round=?').bind(code, nextRound).first();
      preservedKcrScoreCount = Number(scoreCount && scoreCount.n || 0);
    }
    nextOptions.kcrStations = checked.settings;
  }
  if (code === 'MOB' && Object.prototype.hasOwnProperty.call(nextOptions, 'mobParticipantDate')) {
    const rawMobParticipantDate = safeStr(nextOptions.mobParticipantDate);
    const mobParticipantDate = normalizeEffectiveDate_(rawMobParticipantDate);
    if (rawMobParticipantDate && !mobParticipantDate) return { success:false, message:'MOB 평가 참가자 표시일을 올바른 날짜로 선택해주세요.' };
    nextOptions.mobParticipantDate = mobParticipantDate;
  }
  await env.DB.prepare(`UPDATE competitions SET name=?, current_round=?, is_active=?, debriefing=?, option_settings=?, updated_at=? WHERE code=?`)
    .bind(
      safeStr(payload.name) || current.name,
      nextRound,
      Object.prototype.hasOwnProperty.call(payload, 'isActive') ? boolInt(!!payload.isActive) : current.is_active,
      Object.prototype.hasOwnProperty.call(payload, 'debriefing') ? boolInt(!!payload.debriefing) : current.debriefing,
      JSON.stringify(nextOptions),
      nowIso(), code
    ).run();
  return {
    success: true,
    message: ikrcStationChanged && preservedIkrcScoreCount
      ? `저장 완료. ${nextRound} 기존 IKRC 평가 ${preservedIkrcScoreCount}건은 삭제하지 않고 제출 당시 스테이션 정보와 함께 보존했습니다.`
      : (kcrStationChanged && preservedKcrScoreCount
        ? `저장 완료. ${nextRound} 기존 KCR 평가 ${preservedKcrScoreCount}건은 삭제하지 않고 제출 당시 스테이션 정보와 함께 보존했습니다.`
        : '저장 완료'),
    stationChanged: ikrcStationChanged || kcrStationChanged,
    preservedScoreCount: preservedIkrcScoreCount || preservedKcrScoreCount
  };
}

function actorTeamForCompetition_(actor, code) {
  const map=actor&&actor.teamMap||{};
  if(Object.prototype.hasOwnProperty.call(map,code)||Object.prototype.hasOwnProperty.call(actor&&actor.roleMap||{},code))return safeStr(map[code]);
  return safeStr(actor&&(actor.teamGroup||actor.team));
}
function registryScheduleText_(value, maxLength = 80) {
  return safeStr(value).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLength);
}
function registrySchedulesFromOptions_(options, code) {
  const source = options && Array.isArray(options.registrySchedules) ? options.registrySchedules : [];
  const seen = new Set();
  return source.map((item, index) => {
    const rawId = registryScheduleText_(item && item.id, 80).replace(/[^a-zA-Z0-9_-]/g, '');
    const id = rawId || `schedule-${index + 1}`;
    if (seen.has(id)) return null;
    seen.add(id);
    const round = normalizeRoundForCompetition_(code, item && item.round);
    const date = normalizeEffectiveDate_(item && item.date);
    if (!date) return null;
    return {
      id,
      name: registryScheduleText_(item && item.name, 80) || `${round} ${date}`,
      round,
      date,
      operatingDay: registryScheduleText_(item && item.operatingDay, 30),
      station: registryScheduleText_(item && item.station, 40),
      waitingTime: normalizeParticipantScheduleRange_(item && item.waitingTime),
      preparationTime: normalizeParticipantScheduleRange_(item && item.preparationTime),
      performanceTime: normalizeParticipantScheduleRange_(item && item.performanceTime),
      cleanupTime: normalizeParticipantScheduleRange_(item && item.cleanupTime),
      updatedAt: registryScheduleText_(item && item.updatedAt, 40)
    };
  }).filter(Boolean).slice(0, 100);
}
async function registryScheduleContext_(env, payload, actorArg) {
  const actor = await getActor(env, actorArg);
  const checked = strictCompetitionCode_(payload && payload.competitionCode, '일정 관리');
  if (checked.error) return { error:checked.error };
  const code = checked.code;
  if (!actor || !hasManageAccess(actor, code)) return { error:{ success:false, message:code + ' 일정 관리 권한이 없습니다.' } };
  const competition = await env.DB.prepare('SELECT * FROM competitions WHERE code=?').bind(code).first();
  if (!competition) return { error:{ success:false, message:'대회를 찾을 수 없습니다: ' + code } };
  const options = parseJson(competition.option_settings, {});
  const schedules = registrySchedulesFromOptions_(options, code);
  return { actor, code, competition, options, schedules };
}
async function saveRegistrySchedule(env, payload, actorArg) {
  const context = await registryScheduleContext_(env, payload, actorArg);
  if (context.error) return context.error;
  const rawDate = safeStr(payload && payload.date);
  const date = normalizeEffectiveDate_(rawDate);
  if (!date) return { success:false, message:'일정 날짜를 달력에서 선택해주세요.' };
  const round = normalizeRoundForCompetition_(context.code, payload && payload.round);
  const allowedRounds = COMPETITION_ROUNDS[context.code] || ['예선','결선'];
  if (!allowedRounds.includes(round)) return { success:false, message:'해당 대회에서 사용할 수 없는 라운드입니다.' };
  let id = registryScheduleText_(payload && payload.id, 80).replace(/[^a-zA-Z0-9_-]/g, '');
  if (!id) id = `schedule-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  if (!context.schedules.some(item => item.id === id) && context.schedules.length >= 100) {
    return { success:false, message:'대회별 일정은 최대 100개까지 만들 수 있습니다. 사용하지 않는 일정 정의를 먼저 정리해주세요.' };
  }
  const schedule = registrySchedulesFromOptions_({ registrySchedules:[{
    id,
    name:payload && payload.name,
    round,
    date,
    operatingDay:payload && payload.operatingDay,
    station:payload && payload.station,
    waitingTime:payload && payload.waitingTime,
    preparationTime:payload && payload.preparationTime,
    performanceTime:payload && payload.performanceTime,
    cleanupTime:payload && payload.cleanupTime,
    updatedAt:nowIso()
  }] }, context.code)[0];
  if (!schedule) return { success:false, message:'일정 정보를 확인해주세요.' };
  const next = context.schedules.filter(item => item.id !== id);
  next.push(schedule);
  next.sort((a, b) => a.date.localeCompare(b.date) || (COMPETITION_ROUNDS[context.code] || []).indexOf(a.round) - (COMPETITION_ROUNDS[context.code] || []).indexOf(b.round) || a.name.localeCompare(b.name, 'ko'));
  context.options.registrySchedules = next;
  await env.DB.prepare('UPDATE competitions SET option_settings=?, updated_at=? WHERE code=?')
    .bind(JSON.stringify(context.options), nowIso(), context.code).run();
  return { success:true, message:`${context.code} ${schedule.round} 일정 저장 완료`, schedule, schedules:next };
}
async function deleteRegistrySchedule(env, payload, actorArg) {
  const context = await registryScheduleContext_(env, payload, actorArg);
  if (context.error) return context.error;
  const id = registryScheduleText_(payload && payload.scheduleId, 80).replace(/[^a-zA-Z0-9_-]/g, '');
  const target = context.schedules.find(item => item.id === id);
  if (!target) return { success:false, message:'삭제할 일정을 찾을 수 없습니다. 목록을 새로고침해주세요.' };
  const next = context.schedules.filter(item => item.id !== id);
  context.options.registrySchedules = next;
  await env.DB.prepare('UPDATE competitions SET option_settings=?, updated_at=? WHERE code=?')
    .bind(JSON.stringify(context.options), nowIso(), context.code).run();
  return { success:true, message:'일정 정의를 삭제했습니다. 이미 배정된 선수 정보·심사 권한·점수는 유지됩니다.', schedules:next };
}
async function assignRegistrySchedule(env, payload, actorArg) {
  const context = await registryScheduleContext_(env, payload, actorArg);
  if (context.error) return context.error;
  const scheduleId = registryScheduleText_(payload && payload.scheduleId, 80).replace(/[^a-zA-Z0-9_-]/g, '');
  const schedule = context.schedules.find(item => item.id === scheduleId);
  if (!schedule) return { success:false, message:'배정할 일정을 찾을 수 없습니다. 일정 목록을 새로고침해주세요.' };
  const targetType = safeStr(payload && payload.targetType).toLowerCase();
  const rowIndexes = Array.from(new Set((Array.isArray(payload && payload.rowIndexes) ? payload.rowIndexes : [])
    .map(value => Number(value)).filter(value => Number.isInteger(value) && value > 0))).slice(0, 500);
  if (!rowIndexes.length) return { success:false, message:'일정에 배정할 사람을 한 명 이상 선택해주세요.' };

  if (targetType === 'operators') {
    const result = await bulkApplyOperatorEffectiveDate(env, {
      competitionCode:context.code,
      effectiveDate:schedule.date,
      // IKRC 선수 일정의 위치는 로스팅 운영 정보다. 센서리 심사위원의
      // 담당 스테이션은 운영팀장이 별도로 정하므로 일정 배정으로 덮지 않는다.
      teamGroupOverride:context.code === 'IKRC' ? '' : (schedule.station || ''),
      rowIndexes
    }, actorArg);
    if (!result || !result.success) return result || { success:false, message:'심사위원 일정 배정에 실패했습니다.' };
    return Object.assign({}, result, {
      message:`${schedule.name}에 심사위원 ${Number(result.applied || 0)}명 배정 완료 · 기존 권한 유지`,
      schedule
    });
  }
  if (targetType !== 'participants') return { success:false, message:'일정 배정 대상을 확인해주세요.' };

  const placeholders = rowIndexes.map(() => '?').join(',');
  const rs = await env.DB.prepare(`SELECT * FROM participants WHERE id IN (${placeholders}) ORDER BY id`).bind(...rowIndexes).all();
  const rows = rs.results || [];
  if (rows.length !== rowIndexes.length || rows.some(row => safeStr(row.competition_code).toUpperCase() !== context.code)) {
    return { success:false, message:'선택한 선수 목록이 변경되었거나 다른 대회 선수가 포함되어 있습니다. 목록을 새로고침해주세요.' };
  }
  const updatedAt = nowIso();
  const statements = rows.map(row => {
    const extra = parseJson(row.extra_json, {});
    extra['일정ID'] = schedule.id;
    extra['일정명'] = schedule.name;
    extra['일정구분'] = schedule.round;
    extra['대회일'] = schedule.date;
    if (context.code === 'IKRC') extra['로스팅위치'] = schedule.station || '';
    else extra['스테이션번호'] = schedule.station || '';
    extra['준비시간'] = schedule.preparationTime || '';
    extra['시연시간'] = schedule.performanceTime || '';
    return env.DB.prepare('UPDATE participants SET extra_json=?, updated_at=? WHERE id=? AND competition_code=?')
      .bind(JSON.stringify(extra), updatedAt, row.id, context.code);
  });
  if (statements.length && typeof env.DB.batch === 'function') {
    for (let i = 0; i < statements.length; i += 50) await env.DB.batch(statements.slice(i, i + 50));
  } else {
    for (const statement of statements) await statement.run();
  }
  return { success:true, message:`${schedule.name} 일정으로 선수 ${rows.length}명 변경 완료 · 기존 선수번호와 점수 유지`, schedule, applied:rows.length };
}

async function bulkUpdateParticipantPrelimDate(env, payload, actorArg) {
  const actor = await getActor(env, actorArg);
  const checked = strictCompetitionCode_(payload && payload.competitionCode, '선수 예선 일정');
  if (checked.error) return checked.error;
  const code = checked.code;
  if (!actor || !hasManageAccess(actor, code)) return { success:false, message:code + ' 선수 일정 관리 권한이 없습니다.' };
  const date = normalizeEffectiveDate_(payload && payload.competitionDate);
  if (!date) return { success:false, message:'변경할 예선 일정을 달력에서 선택해주세요.' };
  const rowIndexes = Array.from(new Set((Array.isArray(payload && payload.rowIndexes) ? payload.rowIndexes : [])
    .map(value => Number(value)).filter(value => Number.isInteger(value) && value > 0))).slice(0, 500);
  if (!rowIndexes.length) return { success:false, message:'일정을 바꿀 선수를 한 명 이상 선택해주세요.' };

  const placeholders = rowIndexes.map(() => '?').join(',');
  const rs = await env.DB.prepare(`SELECT id, competition_code, extra_json FROM participants WHERE id IN (${placeholders}) ORDER BY id`).bind(...rowIndexes).all();
  const rows = rs.results || [];
  if (rows.length !== rowIndexes.length || rows.some(row => safeStr(row.competition_code).toUpperCase() !== code)) {
    return { success:false, message:'선택한 선수 목록이 변경되었거나 다른 대회 선수가 포함되어 있습니다. 목록을 새로고침해주세요.' };
  }

  const updatedAt = nowIso();
  const statements = rows.map(row => {
    const extra = parseJson(row.extra_json, {});
    delete extra['일정ID'];
    delete extra['일정명'];
    extra['일정구분'] = '예선';
    extra['대회일'] = date;
    extra['예선일'] = date;
    extra.competitionDate = date;
    return env.DB.prepare('UPDATE participants SET extra_json=?, updated_at=? WHERE id=? AND competition_code=?')
      .bind(JSON.stringify(extra), updatedAt, row.id, code);
  });
  if (statements.length && typeof env.DB.batch === 'function') {
    for (let i = 0; i < statements.length; i += 50) await env.DB.batch(statements.slice(i, i + 50));
  } else {
    for (const statement of statements) await statement.run();
  }
  return { success:true, message:`${code} 선수 ${rows.length}명의 예선 일정을 ${date}로 변경했습니다.`, applied:rows.length, competitionDate:date };
}

async function upsertOperatorAccount(env, payload, actorArg) {
  const actor = await getActor(env, actorArg);
  if (!hasAdmin(actor)) return { success: false, message: '계정 관리 권한이 없습니다.' };
  let id = Number(payload && (payload.rowIndex || payload.row));
  const data = {
    accountType: normalizeAccountType_(payload.accountType || payload.type || 'JUDGE', payload.role || ''),
    name: safeStr(payload.name),
    phone: normalizePhone(payload.phone),
    affiliation: safeStr(payload.affiliation || payload.affil),
    access: safeStr(payload.access || ''),
    teamGroup: safeStr(payload.teamGroup || payload.team || ''),
    role: safeStr(payload.role || '센서리 심사위원'),
    effectiveDate: normalizeEffectiveDate_(payload.effectiveDate || payload.activeDate || payload.permissionDate || '')
  };
  if (!data.name || !data.phone) return { success: false, message: '이름과 연락처를 입력해주세요.' };
  if (safeStr(payload.effectiveDate || payload.activeDate || payload.permissionDate || '') && !data.effectiveDate) return { success:false, message:'적용일은 YYYY-MM-DD 형식의 올바른 날짜로 입력해주세요.' };

  data.access = normalizeAccess_(data.access || '');
  if (data.accountType === 'ADMIN') {
    data.access = 'ALL';
    data.role = '관리자';
    data.teamGroup = '';
    data.effectiveDate = '';
  } else if (!data.access) {
    return { success: false, message: '관리자가 아닌 계정은 담당 대회코드가 필요합니다.' };
  } else if (data.accountType === 'TEAMLEAD' && !data.role) {
    data.role = '팀장';
  } else if (data.accountType === 'STAFF' && !data.role) {
    data.role = '운영진';
  }

  // 같은 엑셀을 다시 업로드해도 중복 계정이 쌓이지 않도록 이름+연락처+권한대회+적용일 기준으로 갱신합니다.
  // 같은 사람이 KCR 팀장과 KCAC 팀장을 병행하는 경우처럼 권한대회가 다르면 별도 행으로 유지해야 로그인 시 두 대회가 모두 노출됩니다.
  if (!id) {
    const existing = await env.DB.prepare(`SELECT id FROM operators WHERE name=? AND phone=? AND COALESCE(access,'')=? AND COALESCE(effective_date,'')=? ORDER BY id LIMIT 1`)
      .bind(data.name, data.phone, data.access, data.effectiveDate).first();
    if (existing && existing.id) id = Number(existing.id);
  }

  if (id) {
    await env.DB.prepare(`UPDATE operators SET account_type=?, name=?, affiliation=?, phone=?, access=?, team_group=?, role=?, effective_date=?, updated_at=? WHERE id=?`)
      .bind(data.accountType, data.name, data.affiliation, data.phone, data.access, data.teamGroup, data.role, data.effectiveDate, nowIso(), id).run();
  } else {
    await env.DB.prepare(`INSERT INTO operators (account_type, name, affiliation, phone, access, team_group, role, effective_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(data.accountType, data.name, data.affiliation, data.phone, data.access, data.teamGroup, data.role, data.effectiveDate, nowIso(), nowIso()).run();
  }
  return { success: true, message: data.effectiveDate ? (data.effectiveDate + ' 날짜 권한 저장 완료') : '상시 권한 저장 완료' };
}
async function deleteOperatorAccount(env, rowIndex, actorArg) {
  const actor = await getActor(env, actorArg);
  if (!hasAdmin(actor)) return { success: false, message: '계정 삭제 권한이 없습니다.' };
  const id = Number(rowIndex);
  if (!id) return { success: false, message: '삭제할 계정을 찾을 수 없습니다.' };
  const target = await env.DB.prepare('SELECT * FROM operators WHERE id=?').bind(id).first();
  if (!target) return { success: false, message: '이미 삭제되었거나 존재하지 않는 계정입니다.' };
  if (operatorIsAdminRow_(target)) {
    const adminCount = await env.DB.prepare(`SELECT COUNT(*) AS n FROM operators WHERE account_type='ADMIN' OR role LIKE '%관리자%' OR role LIKE '%총괄%'`).first();
    if (Number(adminCount && adminCount.n || 0) <= 1) return { success: false, message: '마지막 관리자 계정은 삭제할 수 없습니다.' };
  }
  await env.DB.prepare('DELETE FROM operators WHERE id=?').bind(id).run();
  return { success: true, message: '삭제 완료' };
}
function operatorRowOut_(r) {
  return {
    registryVersion:registryRowVersion_(r),
    rowIndex: r.id,
    accountType: r.account_type,
    type: r.account_type,
    name: r.name || '',
    affiliation: r.affiliation || '',
    phone: r.phone || '',
    access: r.access || '',
    teamGroup: r.team_group || '',
    role: r.role || '',
    effectiveDate: normalizeEffectiveDate_(r.effective_date || '')
  };
}
async function listOperators(env, competitionCode, actorArg) {
  const actor = await getActor(env, actorArg);
  if (!hasAdmin(actor) && !hasTeamLead(actor)) return { success: false, message: '권한 목록 조회 권한이 없습니다.' };
  const code = safeStr(competitionCode).toUpperCase();
  const rs = await env.DB.prepare('SELECT * FROM operators ORDER BY account_type DESC, access, id').all();
  let rows = rs.results || [];
  if (!hasAdmin(actor)) rows = rows.filter(r => operatorRowVisibleToActor_(actor, r));
  if (code && code !== 'ALL') {
    rows = rows.filter(r => {
      if (operatorIsAdminRow_(r)) return true;
      const codes = accessCodes_(r.access || '');
      return codes.includes(code) || codes.includes('ALL');
    });
  }
  return { success: true, operators: rows.map(operatorRowOut_) };
}
async function clearOperators(env, competitionCode, actorArg) {
  const actor = await getActor(env, actorArg);
  if (!hasAdmin(actor)) return { success: false, message: '운영 초기화는 전체 관리자만 가능합니다.' };
  const checked = strictCompetitionCode_(competitionCode, '운영계정 초기화');
  if (checked.error) return checked.error;
  const code = checked.code;
  const rs = await env.DB.prepare('SELECT * FROM operators ORDER BY id').all();
  let deleted = 0, updated = 0, skippedAdmin = 0, skippedOther = 0;
  for (const row of (rs.results || [])) {
    if (operatorIsAdminRow_(row)) { skippedAdmin++; continue; }
    const codes = accessCodes_(row.access || '');
    if (!codes.includes(code)) { skippedOther++; continue; }
    const remaining = codes.filter(c => c !== code && c !== 'ALL');
    if (!remaining.length) {
      await env.DB.prepare('DELETE FROM operators WHERE id=?').bind(row.id).run();
      deleted++;
    } else {
      await env.DB.prepare('UPDATE operators SET access=?, updated_at=? WHERE id=?').bind(normalizeAccess_(remaining.join(',')), nowIso(), row.id).run();
      updated++;
    }
  }
  return { success: true, message: `${code} 운영계정 초기화 완료: 삭제 ${deleted}건, 권한 수정 ${updated}건. 다른 대회 권한과 관리자 계정은 유지했습니다.` };
}


// ══════════════════════════════════════════
// 1.0ver 등록/블라인드 매핑 관리
// ══════════════════════════════════════════
function normalizeHeaderKey_(h) {
  return safeStr(h).replace(/^\ufeff/, '').replace(/[\s_\-\/()\[\].]/g, '').toLowerCase();
}
function pickByAliases_(row, aliases, fallback='') {
  if (!row || typeof row !== 'object') return fallback;
  const norm = {};
  Object.keys(row).forEach(k => { norm[normalizeHeaderKey_(k)] = row[k]; });
  for (const a of aliases || []) {
    const key = normalizeHeaderKey_(a);
    if (Object.prototype.hasOwnProperty.call(norm, key) && safeStr(norm[key]) !== '') return norm[key];
  }
  return fallback;
}
function parseCsvText_(text) {
  text = String(text || '').replace(/^\ufeff/, '');
  const rows = [];
  let row = [], cell = '', inQ = false;
  for (let i=0;i<text.length;i++) {
    const ch = text[i], next = text[i+1];
    if (inQ) {
      if (ch === '"' && next === '"') { cell += '"'; i++; }
      else if (ch === '"') inQ = false;
      else cell += ch;
    } else {
      if (ch === '"') inQ = true;
      else if (ch === ',') { row.push(cell); cell = ''; }
      else if (ch === '\n') { row.push(cell); rows.push(row); row=[]; cell=''; }
      else if (ch !== '\r') cell += ch;
    }
  }
  row.push(cell); rows.push(row);
  const header = (rows.shift() || []).map(x => safeStr(x));
  return rows.filter(r => r.some(c => safeStr(c))).map(r => {
    const obj = {};
    header.forEach((h,i) => { obj[h || ('col' + i)] = r[i] == null ? '' : r[i]; });
    return obj;
  });
}
function rowsFromPayload_(payload) {
  if (!payload) return [];
  if (Array.isArray(payload.rows)) return payload.rows;
  if (safeStr(payload.csv)) return parseCsvText_(payload.csv);
  return [];
}
function participantNumberFromRow_(row, code) {
  code = safeStr(code).toUpperCase();
  if (code === 'KTCC') return firstNonEmpty([pickByAliases_(row, ['팀번호','team_no','teamNo','team number','번호'])]);
  if (code === 'KCR') return firstNonEmpty([pickByAliases_(row, ['컵번호','cup_no','cupNo','출품번호','sample_no','sampleNo','unique_no','고유번호','번호'])]);
  if (code === 'IKRC') return firstNonEmpty([pickByAliases_(row, ['샘플번호','sample_no','sampleNo','참가자번호','participant_no','player_no','unique_no','번호'])]);
  return firstNonEmpty([pickByAliases_(row, ['참가자번호','participant_no','participantNo','player_no','playerNo','unique_no','고유번호','번호'])]);
}
function normalizeParticipantScheduleRange_(value) {
  const raw = safeStr(value).replace(/\s+/g, '').replace(/[–—-]/g, '~');
  if (!raw) return '';
  const match = raw.match(/^(\d{1,2}):(\d{2})~(\d{1,2}):(\d{2})$/);
  if (!match) return safeStr(value);
  const startHour = Number(match[1]), startMinute = Number(match[2]), endHour = Number(match[3]), endMinute = Number(match[4]);
  if (startHour > 23 || endHour > 23 || startMinute > 59 || endMinute > 59) return safeStr(value);
  return `${String(startHour).padStart(2, '0')}:${String(startMinute).padStart(2, '0')}~${String(endHour).padStart(2, '0')}:${String(endMinute).padStart(2, '0')}`;
}
// KTCC는 개인 선수가 아닌 팀이 참가 단위입니다. 팀명은 name/team_name에,
// 팀원 이름은 affiliation에만 보관해 목록·평가·디브리핑의 표기를 일관되게 합니다.
// 원본 엑셀의 "팀장 성명 / 팀원1 성명"과 기존 업로드 양식의 "팀원1명 / 팀원2명"을
// 모두 읽어, 과거 자료를 다시 올려도 팀원 정보가 사라지지 않도록 합니다.
function ktccMemberName_(value) {
  const text = safeStr(value).replace(/\s+/g, ' ').trim();
  if (!text || /^\d+(?:\.\d+)?$/.test(text) || /^\d{4}[./-]\d{1,2}[./-]\d{1,2}$/.test(text)) return '';
  return text;
}
function ktccMemberNames_(extra, fallback='') {
  const source = extra && typeof extra === 'object' ? extra : {};
  const preferred = source['팀원 이름'] || source.teamMembers;
  let names = Array.isArray(preferred)
    ? preferred.map(ktccMemberName_).filter(Boolean)
    : (safeStr(preferred) ? safeStr(preferred).split(/\s*(?:,|·|\/|&|및)\s*/).map(ktccMemberName_).filter(Boolean) : []);
  if (!names.length) {
    const values = [
    source['팀장 성명'], source['팀장명'], source.teamLeaderName,
    source['팀원1 성명'], source['팀원1명'], source['팀원1이름'], source.member1Name,
    source['팀원2 성명'], source['팀원2명'], source['팀원2이름'], source.member2Name,
    source['팀원3 성명'], source['팀원3명'], source['팀원3이름'], source.member3Name,
    source['팀원4 성명'], source['팀원4명'], source['팀원4이름'], source.member4Name
    ];
    names = values.map(ktccMemberName_).filter(Boolean);
  }
  if (!names.length && safeStr(fallback)) names = safeStr(fallback).split(/\s*(?:,|·|\/|&|및)\s*/).map(ktccMemberName_).filter(Boolean);
  return names.filter((name, index, list) => list.findIndex(item => item.replace(/\s+/g, '').toLowerCase() === name.replace(/\s+/g, '').toLowerCase()) === index);
}
function normalizeKtccParticipant_(data) {
  if (safeStr(data && data.competitionCode).toUpperCase() !== 'KTCC') return data;
  const next = data || {};
  const extra = next.extra && typeof next.extra === 'object' ? next.extra : {};
  const teamName = firstNonEmpty([next.teamName, next.name, extra['팀명'], extra.teamName]);
  const members = ktccMemberNames_(extra, next.affiliation);
  next.name = teamName;
  next.teamName = teamName;
  if (members.length) {
    next.affiliation = members.join(', ');
    extra['팀원 이름'] = next.affiliation;
  }
  if (teamName) extra['팀명'] = teamName;
  next.extra = extra;
  return next;
}
function ktccMemberSummaryFromRow_(row, extra) {
  const members = ktccMemberNames_(extra, safeStr(row && row.affiliation));
  return members.length ? members.join(', ') : safeStr(row && row.affiliation);
}
function participantPayloadFromRow_(raw, defaultCode='') {
  raw = raw && typeof raw === 'object' ? raw : {};
  const inheritedExtra = raw.extra && typeof raw.extra === 'object' && !Array.isArray(raw.extra) ? raw.extra : {};
  const source = Object.assign({}, inheritedExtra, raw);
  delete source.extra;
  // 관리자 수정 폼의 명시적인 소속 값은 기존 엑셀 extra 필드보다 우선해야 합니다.
  // 그렇지 않으면 extra['소속']의 과거 값이 raw.affiliation보다 먼저 선택되어
  // 화면에서는 저장 성공으로 보여도 기본 affiliation 컬럼이 되돌아갑니다.
  if (Object.prototype.hasOwnProperty.call(raw, 'affiliation')) {
    ['소속','affiliation','company','업체명'].forEach(alias => { source[alias] = raw.affiliation; });
  }
  const code = safeStr(pickByAliases_(source, ['대회코드','competition_code','competitionCode','code'], defaultCode === 'ALL' ? '' : defaultCode)).toUpperCase();
  // Explicit KCR form edits override stale number aliases retained from Excel.
  if (code === 'KCR') {
    for (const [field, aliases] of [
      ['uniqueNo',['고유번호','unique_no','uniqueNo','참가자번호','선수번호','번호']],
      ['prelimCupNo',['예선컵번호','prelim_cup_no','prelimCupNo','예선번호','예선출품번호','예선샘플번호','예선팀번호','예선블라인드번호']]
    ]) if (Object.prototype.hasOwnProperty.call(raw, field)) aliases.forEach(key => { source[key] = raw[field]; });
  }
  const name = safeStr(pickByAliases_(source, ['선수명','참가자명','이름','name','playerName','participantName']));
  const affiliation = safeStr(pickByAliases_(source, ['소속','affiliation','company','업체명']));
  const phone = normalizePhone(pickByAliases_(source, ['연락처','전화번호','휴대폰','phone','mobile']));
  const teamName = safeStr(pickByAliases_(source, ['팀명','team_name','teamName']));
  const teamNo = safeStr(pickByAliases_(source, ['팀번호','team_no','teamNo','예선팀번호','결선팀번호']));
  const uniqueNo = safeStr(pickByAliases_(source, ['고유번호','unique_no','uniqueNo','참가자번호','선수번호','번호']));
  const prelim = safeStr(pickByAliases_(source, ['예선컵번호','prelim_cup_no','prelimCupNo','예선번호','예선출품번호','예선샘플번호','예선팀번호','예선블라인드번호']));
  const main = safeStr(pickByAliases_(source, ['본선컵번호','main_cup_no','mainCupNo','본선번호','본선출품번호','본선샘플번호','본선팀번호']));
  const final = safeStr(pickByAliases_(source, ['결선컵번호','final_cup_no','finalCupNo','결선번호','결선출품번호','결선샘플번호','결선팀번호','결선참가번호']));
  const cupNo = safeStr(pickByAliases_(source, ['컵번호','cup_no','cupNo','출품번호','예선출품번호','결선출품번호','예선컵번호','결선컵번호']));
  const sampleNo = safeStr(pickByAliases_(source, ['샘플번호','sample_no','sampleNo','예선샘플번호','결선샘플번호']));
  const number = participantNumberFromRow_(source, code);
  const competitionDate = normalizeEffectiveDate_(pickByAliases_(source, ['대회일','대회날짜','경연일','경연날짜','예선일','일자','competition_date','competitionDate','event_date','eventDate','date']));
  const operatingDay = safeStr(pickByAliases_(source, ['운영일차','운영 일차','대회일차','operating_day','operatingDay','schedule_day','scheduleDay']));
  const preparationTime = normalizeParticipantScheduleRange_(pickByAliases_(source, ['준비시간','준비 시간','preparation_time','preparationTime','prep_time','prepTime']));
  const performanceTime = normalizeParticipantScheduleRange_(pickByAliases_(source, ['시연시간','경연시간','로스팅시간','시연 시간','로스팅 시간','performance_time','performanceTime','presentation_time','presentationTime','roasting_time','roastingTime']));
  const cleanupTime = normalizeParticipantScheduleRange_(pickByAliases_(source, ['정리시간','정리 시간','클린업시간','cleanup_time','cleanupTime']));
  const waitingTime = normalizeParticipantScheduleRange_(pickByAliases_(source, ['대기시간','대기 시간','waiting_time','waitingTime']));
  const stationNo = safeStr(pickByAliases_(source, ['로스팅위치','로스팅 위치','로스팅스테이션','로스팅 스테이션','스테이션번호','스테이션 번호','Station No.','station_no','stationNo']));
  const performanceOrder = safeStr(pickByAliases_(source, ['경연순서','경연 순서','시연순서','순서','performance_order','performanceOrder']));
  const extra = {};
  Object.keys(source).forEach(k => { if (safeStr(source[k]) !== '') extra[k] = source[k]; });
  if (competitionDate) extra['대회일'] = competitionDate;
  if (operatingDay) extra['운영일차'] = operatingDay;
  if (preparationTime) extra['준비시간'] = preparationTime;
  if (performanceTime) extra['시연시간'] = performanceTime;
  if (cleanupTime) extra['정리시간'] = cleanupTime;
  if (waitingTime) extra['대기시간'] = waitingTime;
  if (stationNo) extra[code === 'IKRC' ? '로스팅위치' : '스테이션번호'] = stationNo;
  if (performanceOrder) extra['경연순서'] = performanceOrder;
  // 등록 화면에서 팀원 이름을 직접 고친 경우에는 원본 엑셀의 과거 팀원 값보다
  // 해당 입력을 우선합니다. 원본 팀장·팀원 상세 정보는 extra에 그대로 보존됩니다.
  if (code === 'KTCC' && Object.prototype.hasOwnProperty.call(raw, 'affiliation') && affiliation) extra['팀원 이름'] = affiliation;
  return normalizeKtccParticipant_({
    competitionCode: code,
    name: name || teamName,
    affiliation,
    phone,
    uniqueNo: uniqueNo || ((code === 'KCR' || code === 'KCAC') ? '' : number),
    prelimCupNo: prelim,
    mainCupNo: main,
    finalCupNo: final,
    cupNo: (code === 'KCR' || code === 'KCAC') ? '' : cupNo,
    sampleNo: sampleNo || (code === 'IKRC' ? number : ''),
    teamName,
    teamNo: teamNo || (code === 'KTCC' ? number : ''),
    competitionDate,
    operatingDay,
    preparationTime,
    performanceTime,
    cleanupTime,
    waitingTime,
    stationNo,
    performanceOrder,
    extra
  });
}
function operatorPayloadFromRow_(raw, defaultCode='') {
  const access = safeStr(pickByAliases_(raw, ['권한대회','access','대회코드','competition_code','code'], defaultCode === 'ALL' ? '' : defaultCode)).toUpperCase();
  return {
    accountType: normalizeAccountType_(pickByAliases_(raw, ['계정유형','account_type','accountType','type'], 'JUDGE'), pickByAliases_(raw, ['역할','role','judgeRole'], '')), 
    name: safeStr(pickByAliases_(raw, ['심사위원명','이름','name','judgeName'])),
    affiliation: safeStr(pickByAliases_(raw, ['소속','affiliation','company'])),
    phone: normalizePhone(pickByAliases_(raw, ['연락처','전화번호','휴대폰','phone','mobile'])),
    access,
    teamGroup: safeStr(pickByAliases_(raw, ['팀','평가팀','team_group','teamGroup','group'])),
    role: safeStr(pickByAliases_(raw, ['역할','role','judgeRole'], '센서리 심사위원')),
    effectiveDate: normalizeEffectiveDate_(pickByAliases_(raw, ['적용일','권한적용일','심사일','대회일','effective_date','effectiveDate','activeDate','permissionDate'], ''))
  };
}

function normalizeParticipantImportRows_(rows, defaultCode='') {
  const plain = [];
  const teamGroups = new Map();
  (rows || []).forEach((raw, idx) => {
    const code = safeStr(pickByAliases_(raw, ['대회코드','competition_code','competitionCode','code'], defaultCode === 'ALL' ? '' : defaultCode)).toUpperCase();
    if (code !== 'KTCC') { plain.push(raw); return; }
    const teamNo = safeStr(pickByAliases_(raw, ['팀번호','team_no','teamNo','예선팀번호','결선팀번호']));
    const teamName = safeStr(pickByAliases_(raw, ['팀명','team_name','teamName']));
    const fallbackName = safeStr(pickByAliases_(raw, ['선수명','참가자명','이름','name','playerName','participantName']));
    const key = [code, teamNo || 'NO' + idx, teamName || fallbackName || 'TEAM' + idx].join('::');
    if (!teamGroups.has(key)) teamGroups.set(key, []);
    teamGroups.get(key).push(raw);
  });
  teamGroups.forEach(groupRows => {
    const first = groupRows[0] || {};
    const teamNo = safeStr(pickByAliases_(first, ['팀번호','team_no','teamNo','예선팀번호','결선팀번호']));
    const teamName = safeStr(pickByAliases_(first, ['팀명','team_name','teamName'])) || ('KTCC-' + (teamNo || '팀'));
    let members = [];
    groupRows.forEach(r => {
      const leader = {
        name: safeStr(pickByAliases_(r, ['팀장 성명','팀장명','teamLeaderName'])),
        affiliation: safeStr(pickByAliases_(r, ['팀장 소속','teamLeaderAffiliation'])),
        phone: normalizePhone(pickByAliases_(r, ['팀장 휴대전화','팀장 연락처','teamLeaderPhone'])),
        note: ''
      };
      if (leader.name || leader.affiliation || leader.phone) members.push(leader);
      const rowMember = {
        name: safeStr(pickByAliases_(r, ['선수명','참가자명','이름','name','playerName','participantName'])),
        affiliation: safeStr(pickByAliases_(r, ['소속','affiliation','company','업체명'])),
        phone: normalizePhone(pickByAliases_(r, ['연락처','전화번호','휴대폰','phone','mobile'])),
        note: safeStr(pickByAliases_(r, ['비고','메모','note','memo']))
      };
      if (rowMember.name || rowMember.affiliation || rowMember.phone || rowMember.note) members.push(rowMember);
      for (let n=1; n<=4; n++) {
        const m = {
          name: safeStr(pickByAliases_(r, ['팀원' + n + ' 성명','팀원' + n + '명','팀원' + n + '이름','member' + n + 'Name'])),
          affiliation: safeStr(pickByAliases_(r, ['팀원' + n + '소속','member' + n + 'Affiliation'])),
          phone: normalizePhone(pickByAliases_(r, ['팀원' + n + ' 휴대전화','팀원' + n + '연락처','팀원' + n + '전화번호','member' + n + 'Phone'])),
          note: ''
        };
        if (m.name || m.affiliation || m.phone) members.push(m);
      }
    });
    members = members.filter((m, idx, arr) => (m.name || m.affiliation || m.phone || m.note) && arr.findIndex(x => x.name === m.name && x.phone === m.phone) === idx);
    const merged = { ...first };
    merged['대회코드'] = 'KTCC';
    merged['팀번호'] = teamNo;
    merged['팀명'] = teamName;
    merged['선수명'] = teamName;
    merged['소속'] = members.map(m => ktccMemberName_(m.name)).filter(Boolean).join(', ') || safeStr(pickByAliases_(first, ['소속','affiliation','company','업체명']));
    merged['연락처'] = members[0] && members[0].phone || normalizePhone(pickByAliases_(first, ['연락처','전화번호','휴대폰','phone','mobile']));
    merged['예선컵번호'] = safeStr(pickByAliases_(first, ['예선컵번호','예선번호','예선팀번호','컵번호','팀번호'])) || teamNo;
    merged['결선컵번호'] = safeStr(pickByAliases_(first, ['결선컵번호','결선번호','결선팀번호'])) || safeStr(pickByAliases_(first, ['결선참가번호']));
    members.slice(0, 4).forEach((m, i) => {
      const n = i + 1;
      merged['팀원' + n + '명'] = m.name;
      merged['팀원' + n + '소속'] = m.affiliation;
      merged['팀원' + n + '연락처'] = m.phone;
    });
    if (merged['소속']) merged['팀원 이름'] = merged['소속'];
    merged['비고'] = members.map((m, i) => {
      const parts = [m.name, m.affiliation, m.phone].filter(Boolean).join('/');
      return parts ? ('팀원' + (i + 1) + ':' + parts) : '';
    }).filter(Boolean).join(' | ') || safeStr(pickByAliases_(first, ['비고','메모','note','memo']));
    plain.push(merged);
  });
  return plain;
}
async function getRegistryData(env, competitionCode, actorArg) {
  const actor = await getActor(env, actorArg);
  if (!hasAdmin(actor) && !hasTeamLead(actor)) return { success: false, message: '등록 관리 권한이 없습니다.' };
  const code = safeStr(competitionCode).toUpperCase();
  if (code && code !== 'ALL' && !hasManageAccess(actor, code)) return { success: false, message: '해당 대회 등록 관리 권한이 없습니다.' };
  const parts = await listParticipants(env, code || 'ALL', actorArg);
  const cfg = await getConfig(env);
  const ops = await env.DB.prepare('SELECT * FROM operators ORDER BY id').all();
  const manageCodes = actorManageCodes_(actor);
  const visibleConfigs = hasAdmin(actor) ? cfg.configs : (cfg.configs || []).filter(c => manageCodes.includes(safeStr(c && c.code).toUpperCase()));
  const visibleOps = hasAdmin(actor) ? (ops.results || []) : (ops.results || []).filter(r => operatorRowVisibleToActor_(actor, r));
  return { success: true, configs: visibleConfigs, participants: parts.participants || [], operators: visibleOps.map(operatorRowOut_), templates: getRegistrationTemplates().templates };
}
async function listParticipants(env, competitionCode, actorArg) {
  const actor = await getActor(env, actorArg);
  if (!hasAdmin(actor) && !hasTeamLead(actor)) return { success: false, message: '선수 등록 조회 권한이 없습니다.' };
  const code = safeStr(competitionCode).toUpperCase();
  if (code && code !== 'ALL' && !hasManageAccess(actor, code)) return { success: false, message: '해당 대회 선수 등록 조회 권한이 없습니다.' };
  let rs;
  if (code && code !== 'ALL') rs = await env.DB.prepare('SELECT * FROM participants WHERE competition_code=? ORDER BY id').bind(code).all();
  else if (hasAdmin(actor)) rs = await env.DB.prepare('SELECT * FROM participants ORDER BY competition_code, id').all();
  else {
    const codes = actorManageCodes_(actor);
    if (!codes.length) return { success: true, participants: [] };
    const placeholders = codes.map(() => '?').join(',');
    rs = await env.DB.prepare(`SELECT * FROM participants WHERE competition_code IN (${placeholders}) ORDER BY competition_code, id`).bind(...codes).all();
  }
  const rows = sortParticipantRowsForCompetition_((rs.results || []).filter(row=>row.competition_code!=='KCAC'||canLinkKcacArtwork_(actor)), code);
  return { success: true, participants: rows.map(participantRowOut_) };
}
function participantScheduleSortMeta_(row) {
  const extra = parseJson(row && row.extra_json, {});
  const date = normalizeEffectiveDate_(extra['대회일'] || extra.competitionDate || extra.competition_date);
  const operatingDayText = safeStr(extra['운영일차'] || extra.operatingDay || extra.operating_day || extra.scheduleDay);
  const operatingDayMatch = operatingDayText.match(/(\d+)/);
  const operatingDay = operatingDayMatch ? Number(operatingDayMatch[1]) : 999999;
  const orderText = safeStr(extra['경연순서'] || extra.performanceOrder || extra.performance_order);
  const order = Number(orderText);
  return {
    scheduled: !!(date || operatingDayMatch || orderText),
    date: date || '9999-12-31',
    operatingDay: Number.isFinite(operatingDay) ? operatingDay : 999999,
    order: Number.isFinite(order) ? order : 999999,
    waitingTime: safeStr(extra['대기시간'] || extra.waitingTime || extra.waiting_time),
  };
}
function mobActiveParticipantDateFromConfig_(cfg) {
  // 현장 예선의 표시일(예: 8/7)을 결선 선수 필터로 재사용하지 않습니다.
  const round = normalizeRoundForCompetition_('MOB', cfg && (cfg.current_round || cfg.currentRound) || '예선');
  if (round !== '예선'||cfg?.evaluation) return '';
  const options = cfg && cfg.optionSettings && typeof cfg.optionSettings === 'object'
    ? cfg.optionSettings
    : parseJson(cfg && cfg.option_settings, {});
  return normalizeEffectiveDate_(options && (options.mobParticipantDate || options.mobActiveParticipantDate));
}
function mobEvaluationParticipantDate_(cfg,rows){
  if(cfg?.evaluation?.mode!=='schedule')return mobActiveParticipantDateFromConfig_(cfg);
  if(cfg.current_round!=='예선'||!cfg.evaluation.open)return '';
  return rows.some(row=>participantScheduleForRound_(row,'예선').date)?cfg.evaluation.date:'';
}
function mobActiveParticipantUnitsFromRows_(cfg, participantRows, requestedDate = '') {
  const activeDate = normalizeEffectiveDate_(requestedDate) || mobActiveParticipantDateFromConfig_(cfg);
  if (!activeDate) return null;
  const round = normalizeRoundForCompetition_('MOB', cfg && (cfg.current_round || cfg.currentRound) || '예선');
  const units = new Set();
  (participantRows || []).forEach(row => {
    if (participantScheduleSortMeta_(row).date !== activeDate) return;
    const unit = safeStr(participantRoundNumber_(row, 'MOB', round));
    if (unit) units.add(unit);
  });
  return units;
}
function mobParticipantDatesFromRows_(participantRows) {
  return Array.from(new Set((participantRows || []).map(row => participantScheduleSortMeta_(row).date).filter(date => date && date !== '9999-12-31'))).sort();
}
function scopeMobScoreRowsToActiveDate_(code, cfg, participantRows, scoreRows, requestedDate = '') {
  if (safeStr(code).toUpperCase() !== 'MOB') return scoreRows || [];
  const officialRows = (scoreRows || []).filter(row => !isCalibrationMode_(row && row.mode));
  const activeUnits = mobActiveParticipantUnitsFromRows_(cfg, participantRows, requestedDate);
  if (!activeUnits) return officialRows;
  return officialRows.filter(row => activeUnits.has(safeStr(row && row.unit)));
}
function sortParticipantRowsForCompetition_(rows, competitionCode) {
  const requestedCode = safeStr(competitionCode).toUpperCase();
  return (rows || []).slice().sort((a, b) => {
    const aCode = safeStr(a && a.competition_code || requestedCode).toUpperCase();
    const bCode = safeStr(b && b.competition_code || requestedCode).toUpperCase();
    if (aCode !== bCode) return aCode.localeCompare(bCode);
    // 현장 운영 대회는 DB 등록 순서가 아니라 확정 타임테이블 순서로 표시합니다.
    // MOC는 1일차 전체 후 2일차 전체를, 각 일차 안에서는 경연순서대로 보여야 합니다.
    if (aCode === 'MOB' || aCode === 'KBC' || aCode === 'MOC') {
      const am = participantScheduleSortMeta_(a);
      const bm = participantScheduleSortMeta_(b);
      if (am.scheduled !== bm.scheduled) return am.scheduled ? -1 : 1;
      if (am.date !== bm.date) return am.date.localeCompare(bm.date);
      if (am.operatingDay !== bm.operatingDay) return am.operatingDay - bm.operatingDay;
      if (am.order !== bm.order) return am.order - bm.order;
      if (am.waitingTime !== bm.waitingTime) return am.waitingTime.localeCompare(bm.waitingTime);
    }
    if (aCode === 'IKRC') {
      const aNo = safeStr(a && (a.unique_no || a.prelim_cup_no || a.sample_no));
      const bNo = safeStr(b && (b.unique_no || b.prelim_cup_no || b.sample_no));
      if (aNo !== bNo) return aNo.localeCompare(bNo, 'ko', { numeric:true, sensitivity:'base' });
    }
    if (aCode === 'KCR') {
      const aNo = safeStr(participantRoundNumber_(a, 'KCR', '예선'));
      const bNo = safeStr(participantRoundNumber_(b, 'KCR', '예선'));
      if (!!aNo !== !!bNo) return aNo ? -1 : 1;
      if (aNo !== bNo) return aNo.localeCompare(bNo, 'ko', {numeric:true});
    }
    return Number(a && a.id || 0) - Number(b && b.id || 0);
  });
}
function participantRowOut_(r) {
  const ex = parseJson(r.extra_json, {});
  return {
    registryVersion:registryRowVersion_(r),
    rowIndex: r.id,
    competitionCode: r.competition_code,
    name: r.name || '', affiliation: r.competition_code === 'KTCC' ? ktccMemberSummaryFromRow_(r, ex) : (r.affiliation || ''), phone: r.phone || '',
    uniqueNo: r.unique_no || '', prelimCupNo: r.prelim_cup_no || '', mainCupNo: r.main_cup_no || '', finalCupNo: r.final_cup_no || '',
    cupNo: r.cup_no || '', sampleNo: r.sample_no || '', teamName: r.team_name || '', teamNo: r.team_no || '', extra: ex,
    competitionDate: normalizeEffectiveDate_(ex['대회일'] || ex.competitionDate || ex.competition_date),
    operatingDay: safeStr(ex['운영일차'] || ex.operatingDay || ex.operating_day),
    preparationTime: normalizeParticipantScheduleRange_(ex['준비시간'] || ex.preparationTime || ex.preparation_time),
    performanceTime: normalizeParticipantScheduleRange_(ex['시연시간'] || ex['경연시간'] || ex['로스팅시간'] || ex.performanceTime || ex.performance_time || ex.roastingTime || ex.roasting_time),
    cleanupTime: normalizeParticipantScheduleRange_(ex['정리시간'] || ex.cleanupTime || ex.cleanup_time),
    waitingTime: normalizeParticipantScheduleRange_(ex['대기시간'] || ex.waitingTime || ex.waiting_time),
    stationNo: safeStr(r.competition_code === 'IKRC' ? (ex['로스팅위치'] || ex['로스팅스테이션'] || ex['스테이션번호'] || ex.stationNo || ex.station_no) : (ex['스테이션번호'] || ex.stationNo || ex.station_no)),
    performanceOrder: safeStr(ex['경연순서'] || ex.performanceOrder || ex.performance_order),
    displayNo: kcrPrelimPending_(r) ? '' : (r.team_no || r.final_cup_no || r.main_cup_no || r.prelim_cup_no || r.cup_no || r.sample_no || r.unique_no || String(r.id))
  };
}
async function upsertParticipant(env, payload, actorArg) {
  const actor = await getActor(env, actorArg);
  if (!hasAdmin(actor) && !hasTeamLead(actor)) return { success: false, message: '선수 등록 권한이 없습니다.' };
  const data = participantPayloadFromRow_(payload || {}, payload && payload.competitionCode);
  const code = safeStr(data.competitionCode).toUpperCase();
  if (!code) return { success: false, message: '대회코드가 필요합니다.' };
  if (!hasManageAccess(actor, code)) return { success: false, message: code + ' 선수 등록 권한이 없습니다.' };
  const participantDateSource = Object.assign({}, payload && payload.extra && typeof payload.extra === 'object' ? payload.extra : {}, payload || {});
  const rawCompetitionDate = safeStr(pickByAliases_(participantDateSource, ['대회일','대회날짜','경연일','경연날짜','예선일','일자','competition_date','competitionDate','event_date','eventDate','date']));
  if (rawCompetitionDate && !data.competitionDate) return { success:false, message:'대회일은 YYYY-MM-DD 형식의 올바른 날짜로 입력해주세요.' };
  let id = Number(payload && (payload.rowIndex || payload.id)), expectedRosterRow=null;
  const bind = [code, data.name, data.affiliation, data.phone, data.uniqueNo, data.prelimCupNo, data.mainCupNo, data.finalCupNo, data.cupNo, data.sampleNo, data.teamName, data.teamNo, JSON.stringify(data.extra || {}), nowIso()];

  // 편집 중 대회 선택이 바뀌거나 오래된 화면의 행 번호가 전달되어도
  // 다른 대회 참가자를 현재 대회로 이동시키지 않습니다. 참가자 행은
  // 생성된 대회 안에서만 수정할 수 있고 대회 변경은 새 행 등록으로 처리합니다.
  if (id) {
    const current = await env.DB.prepare('SELECT * FROM participants WHERE id=?').bind(id).first();
    if (!current) return { success:false, message:'수정할 선수를 찾을 수 없습니다. 목록을 새로고침해주세요.' };
    const currentCode = safeStr(current.competition_code).toUpperCase();
    if (currentCode !== code) {
      return { success:false, message:`${currentCode} 선수는 ${code} 선수로 변경할 수 없습니다. 각 대회에서 별도로 등록해주세요.` };
    }
    if(['schedule','roster'].includes(payload.entryMode)&&payload.registryVersion!==registryRowVersion_(current))
      return {success:false,message:'다른 화면에서 선수 정보가 변경되었습니다. 명단을 새로고침한 뒤 다시 수정해주세요.'};
    if(payload.entryMode==='roster'){
      data.extra=parseJson(current.extra_json,{});
      expectedRosterRow=current;
    }
    if (code === 'KCR' && kcrPrelimPending_(current)) {
      // Contact-only edits keep the entrant pending. An explicit new number
      // reactivates the same participant ID, rather than creating another row.
      data.extra.kcrPrelimPending = !safeStr(data.prelimCupNo);
    }
    // A name/date form opened before a reorder must not restore the old order.
    const schedules=parseJson(current.extra_json,{}).roundSchedules || {};
    for(const round of ['본선','결선'])if(Number(schedules[round] && schedules[round].order)>0){
      data.extra.roundSchedules={...data.extra.roundSchedules,[round]:{...(data.extra.roundSchedules && data.extra.roundSchedules[round] || {}),order:schedules[round].order}};
    }
    bind[12]=JSON.stringify(data.extra || {});
    if(payload.entryMode==='schedule'){
      const saved=await env.DB.prepare('UPDATE participants SET extra_json=?,updated_at=? WHERE id=? AND competition_code=? AND updated_at IS ? AND extra_json IS ?')
        .bind(bind[12],nowIso(),id,code,current.updated_at,current.extra_json).run();
      return saved.meta?.changes===1?{success:true,message:'선수 일정 저장 완료'}:{success:false,message:'일정이 변경되었습니다. 목록을 새로고침해주세요.'};
    }
  }
  if(payload.entryMode==='schedule')return {success:false,message:'일정을 변경할 선수를 선택해주세요.'};

  // 같은 엑셀을 다시 업로드해도 중복 선수가 쌓이지 않도록 대회+연락처+이름 또는 대회+번호 기준으로 갱신합니다.
  if (!id && data.phone && (data.name || data.teamName)) {
    const existing = await env.DB.prepare(`SELECT id FROM participants WHERE competition_code=? AND phone=? AND COALESCE(name,'')=? ORDER BY id LIMIT 1`)
      .bind(code, data.phone, data.name || data.teamName || '').first();
    if (existing && existing.id) id = Number(existing.id);
  }
  if (!id) {
    const keys = [
      ['unique_no', data.uniqueNo],
      ['prelim_cup_no', data.prelimCupNo],
      ['cup_no', data.cupNo],
      ['sample_no', data.sampleNo],
      ['team_no', data.teamNo]
    ];
    for (const [col, val] of keys) {
      if (!safeStr(val)) continue;
      const existing = await env.DB.prepare(`SELECT id FROM participants WHERE competition_code=? AND ${col}=? ORDER BY id LIMIT 1`)
        .bind(code, safeStr(val)).first();
      if (existing && existing.id) { id = Number(existing.id); break; }
    }
  }
  if(payload.entryMode==='roster'&&id&&!expectedRosterRow)
    return {success:false,message:'같은 선수 또는 참가번호가 이미 있습니다. 명단에서 해당 선수를 선택해 수정해주세요.'};

  const numberChecks = [['main_cup_no',data.mainCupNo,'본선'],['final_cup_no',data.finalCupNo,'결선']];
  if (code === 'KCR') numberChecks.unshift(['prelim_cup_no',data.prelimCupNo,'예선']);
  for (const [column, number, label] of numberChecks) {
    if (!safeStr(number)) continue;
    const duplicate = await env.DB.prepare(`SELECT id FROM participants WHERE competition_code=? AND ${column}=? AND id<>? LIMIT 1`).bind(code,safeStr(number),id || 0).first();
    if (duplicate) return {success:false, message:`${label} 번호 ${number}은(는) 이미 다른 선수에게 배정되어 있습니다. 번호를 확인해주세요.`};
  }
  if (id) {
    const saved=await env.DB.prepare(`UPDATE participants SET competition_code=?, name=?, affiliation=?, phone=?, unique_no=?, prelim_cup_no=?, main_cup_no=?, final_cup_no=?, cup_no=?, sample_no=?, team_name=?, team_no=?, extra_json=?, updated_at=? WHERE id=? AND competition_code=?`+
      (expectedRosterRow?' AND updated_at IS ? AND extra_json IS ?':''))
      .bind(...bind, id, code,...(expectedRosterRow?[expectedRosterRow.updated_at,expectedRosterRow.extra_json]:[])).run();
    if(expectedRosterRow&&saved.meta?.changes!==1)return {success:false,message:'선수 정보가 변경되었습니다. 명단을 새로고침해주세요.'};
  } else {
    await env.DB.prepare(`INSERT INTO participants (competition_code, name, affiliation, phone, unique_no, prelim_cup_no, main_cup_no, final_cup_no, cup_no, sample_no, team_name, team_no, extra_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(code, data.name, data.affiliation, data.phone, data.uniqueNo, data.prelimCupNo, data.mainCupNo, data.finalCupNo, data.cupNo, data.sampleNo, data.teamName, data.teamNo, JSON.stringify(data.extra || {}), nowIso(), nowIso()).run();
  }
  return { success: true, message: '선수 등록 저장 완료' + (data.competitionDate ? ` · 대회일 ${data.competitionDate}` : ''), competitionDate:data.competitionDate || '' };
}
async function deleteParticipant(env, rowIndex, actorArg) {
  const actor = await getActor(env, actorArg);
  if (!hasAdmin(actor) && !hasTeamLead(actor)) return { success: false, message: '선수 삭제 권한이 없습니다.' };
  const row = await env.DB.prepare('SELECT competition_code FROM participants WHERE id=?').bind(Number(rowIndex)).first();
  if (!row) return { success: false, message: '이미 삭제되었거나 존재하지 않는 선수입니다.' };
  if (row && !hasManageAccess(actor, row.competition_code)) return { success: false, message: '해당 대회 선수 삭제 권한이 없습니다.' };
  await env.DB.prepare('DELETE FROM participants WHERE id=? AND competition_code=?').bind(Number(rowIndex), row.competition_code).run();
  return { success: true, message: '선수 삭제 완료' };
}
function selectiveResetScoreCategory_(row) {
  const storedMode = safeStr(row && row.mode);
  if (storedMode) return isCalibrationMode_(storedMode) ? 'calibration' : 'competition';
  const payload = parseJson(row && row.payload_json, {});
  return isCalibrationMode_(firstNonEmpty([payload.mode, payload.evalMode])) ? 'calibration' : 'competition';
}
async function getSelectiveResetOptions(env, competitionCode, actorArg) {
  const actor = await getActor(env, actorArg);
  if (!hasAdmin(actor)) return { success:false, message:'선택 삭제는 전체 관리자만 사용할 수 있습니다.' };
  const checked = strictCompetitionCode_(competitionCode, '선택 삭제 조회');
  if (checked.error) return checked.error;
  const code = checked.code;
  if(code==='KCAC'&&!canLinkKcacArtwork_(actor))return {success:false,message:'KCAC 선수 정보는 담당 팀장 또는 시스템 관리자만 확인할 수 있습니다.'};
  const cfg = await env.DB.prepare('SELECT current_round FROM competitions WHERE code=?').bind(code).first();
  const participantResult = await env.DB.prepare('SELECT * FROM participants WHERE competition_code=? ORDER BY id').bind(code).all();
  const participantRows = participantResult.results || [];
  const participants = sortParticipantRowsForCompetition_(participantRows, code).map(row => {
    const out = participantRowOut_(row);
    return {
      participantId:Number(row.id),
      displayNo:safeStr(out.displayNo),
      name:safeStr(out.name || out.teamName),
      affiliation:safeStr(out.affiliation),
      phone:maskPhone_(out.phone)
    };
  });
  const scoreResult = await env.DB.prepare('SELECT id, round, unit, mode, participant_name, submitted_at FROM scores WHERE competition_code=? ORDER BY id DESC').bind(code).all();
  const participantIdx = indexParticipantIdentities_(participantRows, code);
  const groups = new Map();
  (scoreResult.results || []).forEach(row => {
    const round = roundName_(firstNonEmpty([row.round, cfg && cfg.current_round]), '예선');
    const unit = safeStr(row.unit);
    if (!unit) return;
    const category = selectiveResetScoreCategory_(row);
    const key = [round, unit, category].join('::');
    const identity = lookupParticipantIdentity_(participantIdx, round, unit) || {};
    const current = groups.get(key) || {
      round, unit, category, rowCount:0,
      participantName:safeStr(row.participant_name || identity.name || identity.teamName),
      affiliation:safeStr(identity.affiliation), latestSubmittedAt:''
    };
    current.rowCount += 1;
    const submittedAt = safeStr(row.submitted_at);
    if (submittedAt && (!current.latestSubmittedAt || submittedAt > current.latestSubmittedAt)) current.latestSubmittedAt = submittedAt;
    if (!current.participantName) current.participantName = safeStr(row.participant_name || identity.name || identity.teamName);
    if (!current.affiliation) current.affiliation = safeStr(identity.affiliation);
    groups.set(key, current);
  });
  const scoreTargets = Array.from(groups.values()).sort((a,b) => {
    const roundOrder = {결선:1, 본선:2, 예선:3};
    return (roundOrder[a.round] || 9) - (roundOrder[b.round] || 9)
      || safeStr(a.unit).localeCompare(safeStr(b.unit), 'ko', {numeric:true})
      || safeStr(a.category).localeCompare(safeStr(b.category));
  });
  return { success:true, competitionCode:code, participants, scoreTargets };
}
async function deleteSelectedParticipantData(env, payload, actorArg) {
  const actor = await getActor(env, actorArg);
  if (!hasAdmin(actor)) return { success:false, message:'선수 선택 삭제는 전체 관리자만 사용할 수 있습니다.' };
  const checked = strictCompetitionCode_(payload && payload.competitionCode, '선수 선택 삭제');
  if (checked.error) return checked.error;
  const code = checked.code;
  const participantId = Number(payload && payload.participantId);
  if (!Number.isInteger(participantId) || participantId < 1) return { success:false, message:'삭제할 선수를 선택해주세요.' };
  const row = await env.DB.prepare('SELECT id, name, team_name FROM participants WHERE id=? AND competition_code=?').bind(participantId, code).first();
  if (!row) return { success:false, message:'선택한 대회의 선수를 찾을 수 없습니다. 목록을 새로고침해주세요.' };
  await env.DB.prepare('DELETE FROM participants WHERE id=? AND competition_code=?').bind(participantId, code).run();
  return { success:true, deleted:1, message:`${code} ${safeStr(row.name || row.team_name || '선수')} 등록 1건을 삭제했습니다. 점수와 다른 대회 데이터는 유지했습니다.` };
}
async function deleteSelectiveAuxSessionsForUnit_(env, code, unit) {
  const kinds = code === 'MOB'
    ? ['MOB_CALIBRATION_CHECK']
    : (code === 'IKRC' ? ['IKRC_CALIBRATION_CHECK','IKRC_OFFICIAL_CALIBRATION_CHECK'] : []);
  if (!kinds.length) return 0;
  const placeholders = kinds.map(() => '?').join(',');
  const result = await env.DB.prepare(`SELECT token, payload_json FROM sessions WHERE kind IN (${placeholders})`).bind(...kinds).all();
  let deleted = 0;
  for (const row of (result.results || [])) {
    const data = parseJson(row.payload_json, {});
    const target = safeStr(firstNonEmpty([data.participantNo, data.sampleNo, data.unit, data.cup]));
    if (target !== safeStr(unit)) continue;
    await env.DB.prepare('DELETE FROM sessions WHERE token=?').bind(row.token).run();
    deleted++;
  }
  return deleted;
}
async function deleteSelectedScoreData(env, payload, actorArg) {
  const actor = await getActor(env, actorArg);
  if (!hasAdmin(actor)) return { success:false, message:'점수 선택 삭제는 전체 관리자만 사용할 수 있습니다.' };
  const checked = strictCompetitionCode_(payload && payload.competitionCode, '점수 선택 삭제');
  if (checked.error) return checked.error;
  const code = checked.code;
  const round = roundName_(payload && payload.round, '');
  const unit = safeStr(payload && payload.unit);
  const category = safeStr(payload && payload.category).toLowerCase();
  if (!round || !unit || !['competition','calibration'].includes(category)) return { success:false, message:'삭제할 라운드·참가자코드·평가구분을 다시 선택해주세요.' };
  const result = await env.DB.prepare('SELECT * FROM scores WHERE competition_code=? AND round=? AND unit=? ORDER BY id').bind(code, round, unit).all();
  const rows = (result.results || []).filter(row => selectiveResetScoreCategory_(row) === category);
  if (!rows.length) return { success:false, message:'선택한 점수 데이터가 이미 삭제되었거나 존재하지 않습니다.' };
  if (code === 'KCR') {
    const config = await env.DB.prepare('SELECT option_settings FROM competitions WHERE code=?').bind(code).first();
    const closed = kcrClosedPrelimStations_(config);
    if (rows.some(row=>kcrClosedScore_(row,closed))) return kcrClosedResponse_();
  }
  const receiptTokens = new Set();
  const cfg = code === 'IKRC' ? await env.DB.prepare('SELECT current_round, option_settings FROM competitions WHERE code=?').bind(code).first() : null;
  for (const row of rows) {
    const scorePayload = parseJson(row.payload_json, {});
    const clientSubmissionId = safeStr(scorePayload.clientSubmissionId);
    const identityKey = safeStr(scorePayload.operatorIdentityKey || scorePayload.judgeIdentityKey);
    if (clientSubmissionId && identityKey) {
      const digest = await sha256Hex_([code, clientSubmissionId, identityKey].join('|'));
      receiptTokens.add('SCORE_SUBMISSION_RECEIPT:' + code + ':' + digest);
    }
    if (code === 'IKRC' && category === 'competition') await invalidateIkrcStationFinalizationForScore_(env, row, cfg);
  }
  const ids = rows.map(row => Number(row.id)).filter(Boolean);
  const placeholders = ids.map(() => '?').join(',');
  await env.DB.prepare(`DELETE FROM scores WHERE competition_code=? AND id IN (${placeholders})`).bind(code, ...ids).run();
  for (const token of receiptTokens) await env.DB.prepare("DELETE FROM sessions WHERE token=? AND kind='SCORE_SUBMISSION_RECEIPT'").bind(token).run();
  const auxDeleted = await deleteSelectiveAuxSessionsForUnit_(env, code, unit);
  return {
    success:true, deleted:ids.length, receiptDeleted:receiptTokens.size, auxiliaryDeleted:auxDeleted,
    message:`${code} ${round} ${unit}의 ${category === 'calibration' ? '켈리브레이션' : '대회평가'} 점수 ${ids.length}건을 삭제했습니다. 선수등록과 다른 대회 데이터는 유지했습니다.`
  };
}
async function clearParticipants(env, competitionCode, actorArg) {
  const actor = await getActor(env, actorArg);
  if (!hasAdmin(actor) && !hasTeamLead(actor)) return { success: false, message: '초기화 권한이 없습니다.' };
  const checked = strictCompetitionCode_(competitionCode, '선수 등록 데이터 초기화');
  if (checked.error) return checked.error;
  const code = checked.code;
  if (!hasManageAccess(actor, code)) return { success: false, message: code + ' 초기화 권한이 없습니다.' };
  const before = await env.DB.prepare('SELECT COUNT(*) AS n FROM participants WHERE competition_code=?').bind(code).first();
  await env.DB.prepare('DELETE FROM participants WHERE competition_code=?').bind(code).run();
  return { success: true, message: code + ' 선수 등록 데이터 초기화 완료: ' + Number(before && before.n || 0) + '건 삭제. 다른 대회 선수·점수·운영계정은 유지했습니다.' };
}
async function deleteAuxSessionsForCompetition_(env, code) {
  code = safeStr(code).toUpperCase();
  let sessionDeleted = 0;
  if (code === 'MOB') {
    const rs = await env.DB.prepare("SELECT token FROM sessions WHERE kind='MOB_CALIBRATION_CHECK' AND (payload_json LIKE ? OR token LIKE 'MOB_CAL_CHECK:%')").bind('%"competitionCode":"MOB"%').all();
    for (const row of (rs.results || [])) { await env.DB.prepare('DELETE FROM sessions WHERE token=?').bind(row.token).run(); sessionDeleted++; }
  }
  if (code === 'IKRC') {
    // IKRC 보조 세션 kind는 IKRC 전용입니다. payload에 competitionCode가 없는 구버전 데이터도 IKRC 점수 초기화 때만 함께 삭제합니다.
    const rs = await env.DB.prepare("SELECT token FROM sessions WHERE kind IN ('IKRC_CALIBRATION_CHECK','IKRC_OFFICIAL_CALIBRATION_CHECK','IKRC_STATION_FINALIZATION','IKRC_SEED_MATCH','IKRC_SEED_RESULT','IKRC_OFFICIAL_SELECTION','OFFICIAL_RANKING_OVERRIDE')").all();
    for (const row of (rs.results || [])) { await env.DB.prepare('DELETE FROM sessions WHERE token=?').bind(row.token).run(); sessionDeleted++; }
  }
  const receiptRows = await env.DB.prepare("SELECT token FROM sessions WHERE kind='SCORE_SUBMISSION_RECEIPT' AND token LIKE ?")
    .bind('SCORE_SUBMISSION_RECEIPT:' + code + ':%').all();
  for (const row of (receiptRows.results || [])) { await env.DB.prepare('DELETE FROM sessions WHERE token=?').bind(row.token).run(); sessionDeleted++; }
  return sessionDeleted;
}
async function clearScores(env, competitionCode, actorArg) {
  const actor = await getActor(env, actorArg);
  if (!hasAdmin(actor) && !hasTeamLead(actor)) return { success: false, message: '점수 초기화 권한이 없습니다.' };
  const checked = strictCompetitionCode_(competitionCode, '점수 데이터 초기화');
  if (checked.error) return checked.error;
  const code = checked.code;
  if (!hasManageAccess(actor, code)) return { success: false, message: code + ' 점수 초기화 권한이 없습니다.' };
  if (code === 'KCR') {
    const config = await env.DB.prepare('SELECT option_settings FROM competitions WHERE code=?').bind(code).first();
    if (kcrClosedPrelimStations_(config).length) return kcrClosedResponse_();
  }
  const before = await env.DB.prepare('SELECT COUNT(*) AS n FROM scores WHERE competition_code=?').bind(code).first();
  await env.DB.prepare('DELETE FROM scores WHERE competition_code=?').bind(code).run();
  const sessionDeleted = await deleteAuxSessionsForCompetition_(env, code);
  return { success: true, message: code + ' 점수/검수/순위 데이터 초기화 완료: 점수 ' + Number(before && before.n || 0) + '건 삭제' + (sessionDeleted ? ', 해당 대회 보조 데이터 ' + sessionDeleted + '건 삭제' : '') + '. 선수·운영계정과 다른 대회 데이터는 유지했습니다.' };
}
async function importParticipants(env, payload, actorArg) {
  const actor = await getActor(env, actorArg);
  if (!hasAdmin(actor) && !hasTeamLead(actor)) return { success: false, message: '선수 일괄 등록 권한이 없습니다.' };
  const defaultCode = safeStr(payload && payload.competitionCode).toUpperCase();
  const rows = normalizeParticipantImportRows_(rowsFromPayload_(payload), defaultCode);
  if (!rows.length) return { success: false, message: '업로드할 행이 없습니다.' };
  let ok = 0, skipped = 0, errors = [];
  for (let i=0;i<rows.length;i++) {
    const data = participantPayloadFromRow_(rows[i], defaultCode);
    if (!data.competitionCode) { skipped++; errors.push((i+2) + '행: 대회코드 없음'); continue; }
    if (!hasManageAccess(actor, data.competitionCode)) { skipped++; errors.push((i+2) + '행: ' + data.competitionCode + ' 등록 권한 없음'); continue; }
    if (!data.name && !data.teamName) { skipped++; errors.push((i+2) + '행: 이름/팀명 없음'); continue; }
    try {
      const saved = await upsertParticipant(env, data, actor);
      if (saved && saved.success) ok++;
      else { skipped++; errors.push((i+2) + '행: ' + safeStr(saved && saved.message || '등록 실패')); }
    }
    catch(e) { skipped++; errors.push((i+2) + '행: ' + String(e && e.message || e)); }
  }
  return { success: true, message: `선수 ${ok}건 등록, ${skipped}건 제외`, imported: ok, skipped, errors: errors.slice(0,20) };
}
async function importOperators(env, payload, actorArg) {
  const actor = await getActor(env, actorArg);
  if (!hasAdmin(actor)) return { success: false, message: '심사위원 일괄 등록 권한이 없습니다.' };
  const defaultCode = safeStr(payload && payload.competitionCode).toUpperCase();
  const rows = normalizeParticipantImportRows_(rowsFromPayload_(payload), defaultCode);
  if (!rows.length) return { success: false, message: '업로드할 행이 없습니다.' };
  let ok = 0, skipped = 0, errors = [];
  for (let i=0;i<rows.length;i++) {
    const data = operatorPayloadFromRow_(rows[i], defaultCode);
    if (!data.name || !data.phone) { skipped++; errors.push((i+2) + '행: 이름/연락처 없음'); continue; }
    try {
      const saved = await upsertOperatorAccount(env, data, actor);
      if (saved && saved.success) ok++;
      else { skipped++; errors.push((i+2) + '행: ' + safeStr(saved && saved.message || '등록 실패')); }
    }
    catch(e) { skipped++; errors.push((i+2) + '행: ' + String(e && e.message || e)); }
  }
  return { success: true, message: `심사위원/운영자 ${ok}건 등록, ${skipped}건 제외`, imported: ok, skipped, errors: errors.slice(0,20) };
}
async function applyOperatorDateSchedule(env, payload, actorArg) {
  const actor = await getActor(env, actorArg);
  if (!hasAdmin(actor)) return { success:false, message:'날짜별 권한 일괄 적용은 전체 관리자만 가능합니다.' };
  const code = safeStr(payload && payload.competitionCode).toUpperCase();
  if (!COMPETITION_CODES.includes(code) || code === 'ALL') return { success:false, message:'날짜별 권한을 적용할 대회코드를 확인해주세요.' };
  const entries = Array.isArray(payload && payload.entries) ? payload.entries.slice(0, 100) : [];
  if (!entries.length) return { success:false, message:'적용할 날짜별 권한이 없습니다.' };
  const rs = await env.DB.prepare('SELECT * FROM operators ORDER BY id').all();
  const allRows = rs.results || [];
  let applied = 0;
  const missing = [], errors = [];
  for (const entry of entries) {
    const name = safeStr(entry && entry.name);
    const effectiveDate = normalizeEffectiveDate_(entry && entry.effectiveDate);
    const role = safeStr(entry && entry.role);
    const teamGroup = safeStr(entry && entry.teamGroup);
    if (!name || !effectiveDate || !role || !teamGroup) { errors.push((name || '이름 없음') + ': 날짜·역할·팀 정보 불완전'); continue; }
    const candidates = allRows.filter(row => normalizePersonName_(row.name) === normalizePersonName_(name) && !operatorIsAdminRow_(row) && accessCodes_(row.access || '').some(value => value === 'ALL' || value === code));
    const base = candidates.find(row => !normalizeEffectiveDate_(row.effective_date || '')) || candidates[0];
    if (!base || !normalizePhone(base.phone)) { missing.push(name); continue; }
    const phone = normalizePhone(base.phone);
    const existing = await env.DB.prepare(`SELECT id FROM operators WHERE name=? AND phone=? AND COALESCE(access,'')=? AND COALESCE(effective_date,'')=? ORDER BY id LIMIT 1`)
      .bind(base.name || name, phone, code, effectiveDate).first();
    if (existing && existing.id) {
      await env.DB.prepare(`UPDATE operators SET account_type='JUDGE', affiliation=?, team_group=?, role=?, effective_date=?, updated_at=? WHERE id=?`)
        .bind(base.affiliation || '', teamGroup, role, effectiveDate, nowIso(), existing.id).run();
    } else {
      await env.DB.prepare(`INSERT INTO operators (account_type, name, affiliation, phone, access, team_group, role, effective_date, created_at, updated_at) VALUES ('JUDGE', ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(base.name || name, base.affiliation || '', phone, code, teamGroup, role, effectiveDate, nowIso(), nowIso()).run();
    }
    applied++;
  }
  return {
    success:true,
    message:`${code} 날짜별 권한 ${applied}건 적용 완료` + (missing.length ? ` · 기존 계정을 찾지 못한 심사위원 ${missing.length}명` : '') + (errors.length ? ` · 제외 ${errors.length}건` : ''),
    applied,
    missing:Array.from(new Set(missing)),
    errors:errors.slice(0, 20)
  };
}
async function bulkApplyOperatorEffectiveDate(env, payload, actorArg) {
  const actor = await getActor(env, actorArg);
  if (!actor || (!hasAdmin(actor) && !hasTeamLead(actor))) return { success:false, message:'날짜별 권한 저장 권한이 없습니다.' };
  const code = safeStr(payload && payload.competitionCode).toUpperCase();
  if (!COMPETITION_CODES.includes(code)) return { success:false, message:'심사 적용일을 저장할 대회를 확인해주세요.' };
  if (!hasManageAccess(actor, code)) return { success:false, message:code + ' 심사 적용일 관리 권한이 없습니다.' };
  const effectiveDate = normalizeEffectiveDate_(payload && payload.effectiveDate);
  if (!effectiveDate) return { success:false, message:'심사 적용일을 올바른 날짜로 선택해주세요.' };
  const teamGroupOverride = registryScheduleText_(payload && payload.teamGroupOverride, 40);
  const ids = Array.from(new Set((Array.isArray(payload && payload.rowIndexes) ? payload.rowIndexes : [])
    .map(value => Number(value)).filter(value => Number.isInteger(value) && value > 0))).slice(0, 200);
  if (!ids.length) return { success:false, message:'날짜를 적용할 계정을 한 명 이상 선택해주세요.' };

  const placeholders = ids.map(() => '?').join(',');
  const rs = await env.DB.prepare(`SELECT * FROM operators WHERE id IN (${placeholders}) ORDER BY id`).bind(...ids).all();
  const sourceRows = rs.results || [];
  if (sourceRows.length !== ids.length) return { success:false, message:'선택한 계정 목록이 변경되었습니다. 목록을 새로고침한 뒤 다시 시도해주세요.' };
  const selectedIdentityKeys = new Set();
  for (const row of sourceRows) {
    if (operatorIsAdminRow_(row)) return { success:false, message:'관리자 계정에는 심사 적용일을 지정할 수 없습니다.' };
    const rowCodes = accessCodes_(row.access || '');
    if (!rowCodes.includes(code) && !rowCodes.includes('ALL')) return { success:false, message:'선택한 계정 중 현재 대회와 다른 권한이 포함되어 있습니다.' };
    const identityKey = operatorIdentityKey_(row.name, row.phone);
    if (identityKey && selectedIdentityKeys.has(identityKey)) return { success:false, message:`${row.name || '동일 계정'}의 서로 다른 날짜 역할이 동시에 선택되었습니다. 적용할 역할 한 행만 체크해주세요.` };
    if (identityKey) selectedIdentityKeys.add(identityKey);
  }

  const timestamp = nowIso();
  let created = 0, updated = 0;
  for (const source of sourceRows) {
    const assignedTeamGroup = teamGroupOverride || source.team_group || '';
    const existing = await env.DB.prepare(`SELECT id FROM operators WHERE name=? AND phone=? AND COALESCE(access,'')=? AND COALESCE(effective_date,'')=? ORDER BY id LIMIT 1`)
      .bind(source.name || '', normalizePhone(source.phone), code, effectiveDate).first();
    if (existing && Number(existing.id) === Number(source.id)) {
      await env.DB.prepare('UPDATE operators SET team_group=?, updated_at=? WHERE id=?').bind(assignedTeamGroup, timestamp, source.id).run();
      updated++;
    } else if (existing && existing.id) {
      await env.DB.prepare(`UPDATE operators SET account_type=?, affiliation=?, team_group=?, role=?, updated_at=? WHERE id=?`)
        .bind(source.account_type || 'JUDGE', source.affiliation || '', assignedTeamGroup, source.role || '', timestamp, existing.id).run();
      updated++;
    } else {
      await env.DB.prepare(`INSERT INTO operators (account_type, name, affiliation, phone, access, team_group, role, effective_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(source.account_type || 'JUDGE', source.name || '', source.affiliation || '', normalizePhone(source.phone), code, assignedTeamGroup, source.role || '', effectiveDate, timestamp, timestamp).run();
      created++;
    }
  }
  return {
    success:true,
    message:`${code} ${effectiveDate} 심사 적용일 저장 완료 · 새 날짜 권한 ${created}건 / 갱신 ${updated}건`,
    effectiveDate,
    applied:sourceRows.length,
    created,
    updated
  };
}
async function bulkUpdateOperatorAssignments(env, payload, actorArg) {
  const code=safeStr(payload&&payload.competitionCode).toUpperCase();
  const auth=await requireManageActorForCode_(env,actorArg,code);
  if(!auth.ok)return auth.res;
  if(!COMPETITION_CODES.includes(code))return {success:false,message:'대회를 선택해주세요.'};
  const operation=safeStr(payload&&payload.operation);
  const date=normalizeEffectiveDate_(payload&&payload.effectiveDate);
  if(!['date','clearTeam'].includes(operation)||(operation==='date'&&!date))return {success:false,message:'변경할 심사 날짜 또는 조 배정 해제를 확인해주세요.'};
  const ids=Array.isArray(payload.rowIndexes)?payload.rowIndexes.map(Number):[];
  if(!ids.length||ids.length>200||new Set(ids).size!==ids.length||ids.some(id=>!Number.isInteger(id)||id<=0))return {success:false,message:'변경할 계정을 1~200개 선택해주세요.'};
  const rows=(await env.DB.prepare('SELECT * FROM operators ORDER BY id').all()).results||[];
  const selected=rows.filter(row=>ids.includes(row.id));
  if(selected.length!==ids.length||selected.some(row=>operatorIsAdminRow_(row)||!(accessCodes_(row.access).includes(code)||accessCodes_(row.access).includes('ALL'))))return {success:false,message:'다른 대회 계정 또는 관리자 계정은 변경할 수 없습니다. 목록을 다시 확인해주세요.'};
  const expected=Array.isArray(payload.expected)?payload.expected:[];
  if(selected.some(row=>{const old=expected.find(e=>Number(e.rowIndex)===row.id);return !old||safeStr(old.access)!==safeStr(row.access)||safeStr(old.role)!==safeStr(row.role)||safeStr(old.teamGroup)!==safeStr(row.team_group)||safeStr(old.effectiveDate)!==safeStr(row.effective_date);}))return {success:false,stale:true,message:'선택한 권한이 다른 화면에서 변경됐습니다. 목록을 새로고침한 뒤 다시 선택해주세요.'};
  const targets=new Set(),updates=[],inserts=[],stamp=nowIso();
  for(const row of selected){
    const targetDate=operation==='date'?date:safeStr(row.effective_date);
    const key=operatorIdentityKey_(row.name,row.phone)+'|'+targetDate;
    if(operation==='date'&&targetDate!==safeStr(row.effective_date)&&(targets.has(key)||rows.some(other=>other.id!==row.id&&operatorIdentityKey_(other.name,other.phone)===operatorIdentityKey_(row.name,row.phone)&&safeStr(other.effective_date)===targetDate&&(accessCodes_(other.access).includes(code)||accessCodes_(other.access).includes('ALL')))))return {success:false,message:(row.name||'선택 계정')+'의 해당 날짜 권한이 중복됩니다. 날짜별 역할을 확인하고 한 행씩 선택해주세요.'};
    targets.add(key);
    const team=operation==='clearTeam'?'':safeStr(row.team_group);
    if(targetDate===safeStr(row.effective_date)&&team===safeStr(row.team_group))continue;
    const access=accessCodes_(row.access),remaining=(access.includes('ALL')?COMPETITION_CODES:access).filter(c=>c!==code);
    if(remaining.length){
      // Shared accounts are split only for this competition; other competitions
      // keep their dates, roles and teams, and historical scores are untouched.
      updates.push({id:row.id,access:normalizeAccess_(remaining.join(',')),team:safeStr(row.team_group),date:safeStr(row.effective_date)});
      inserts.push({...row,access:code,team_group:team,effective_date:targetDate});
    }else updates.push({id:row.id,access:code,team,date:targetDate});
  }
  if(!updates.length)return {success:true,message:'이미 선택한 설정으로 저장되어 있습니다.',applied:0};
  const guardToken='BULK_OPERATOR_GUARD:'+crypto.randomUUID();
  const statements=[env.DB.prepare(`WITH snapshot AS (SELECT value FROM json_each(?))
    INSERT INTO sessions(token,kind,payload_json,expires_at,created_at)
    SELECT ?,CASE WHEN (SELECT COUNT(*) FROM operators)=(SELECT COUNT(*) FROM snapshot)
      AND NOT EXISTS(SELECT 1 FROM snapshot s LEFT JOIN operators o ON o.id=json_extract(s.value,'$.id') WHERE o.id IS NULL
      OR o.access IS NOT json_extract(s.value,'$.access') OR o.team_group IS NOT json_extract(s.value,'$.team_group')
      OR o.effective_date IS NOT json_extract(s.value,'$.effective_date') OR o.updated_at IS NOT json_extract(s.value,'$.updated_at')
      OR o.name IS NOT json_extract(s.value,'$.name') OR o.phone IS NOT json_extract(s.value,'$.phone')
      OR o.role IS NOT json_extract(s.value,'$.role') OR o.account_type IS NOT json_extract(s.value,'$.account_type'))
      THEN 'BULK_OPERATOR_GUARD' ELSE NULL END,'{}',?,?`).bind(JSON.stringify(rows),guardToken,stamp,stamp),
    env.DB.prepare(`WITH plan AS(SELECT value FROM json_each(?)) UPDATE operators SET
      access=(SELECT json_extract(value,'$.access') FROM plan WHERE json_extract(value,'$.id')=operators.id),
      team_group=(SELECT json_extract(value,'$.team') FROM plan WHERE json_extract(value,'$.id')=operators.id),
      effective_date=(SELECT json_extract(value,'$.date') FROM plan WHERE json_extract(value,'$.id')=operators.id),updated_at=?
      WHERE id IN(SELECT json_extract(value,'$.id') FROM plan)`).bind(JSON.stringify(updates),stamp)];
  if(inserts.length)statements.push(env.DB.prepare(`INSERT INTO operators(account_type,name,affiliation,phone,access,team_group,role,effective_date,created_at,updated_at)
    SELECT json_extract(value,'$.account_type'),json_extract(value,'$.name'),json_extract(value,'$.affiliation'),json_extract(value,'$.phone'),
    json_extract(value,'$.access'),json_extract(value,'$.team_group'),json_extract(value,'$.role'),json_extract(value,'$.effective_date'),?,? FROM json_each(?)`).bind(stamp,stamp,JSON.stringify(inserts)));
  statements.push(env.DB.prepare('DELETE FROM sessions WHERE token=?').bind(guardToken));
  try{await env.DB.batch(statements);}catch(error){
    if(/NOT NULL constraint failed: sessions.kind/i.test(String(error&&error.message||error)))return {success:false,stale:true,message:'동시에 변경된 권한이 있어 저장하지 않았습니다. 목록을 새로고침해주세요.'};
    throw error;
  }
  return {success:true,applied:updates.length,message:code+' 선택 '+updates.length+'건 '+(operation==='date'?date+' 심사 날짜 변경':'조 배정 해제')+' 완료 · 기존 평가 기록 유지'};
}
function registryRowVersion_(row) {
  return safeStr(row.updated_at)+':'+_commentHash_(JSON.stringify(row));
}
function registryBatchIsSelf_(actor,row) {
  return operatorIdentityKey_(actor.name,actor.phone)===operatorIdentityKey_(row.name,row.phone);
}
function registryParticipantHasScores_(row,scores) {
  return scores.some(score=>{
    if(Number(score.participant_id)===Number(row.id))return true;
    const round=normalizeRoundForCompetition_(row.competition_code,score.round);
    const number=participantRoundNumber_(row,row.competition_code,round);
    return number&&participantEvaluationCompletionUnitKey_(row.competition_code,number)===participantEvaluationCompletionUnitKey_(row.competition_code,score.unit);
  });
}
async function registryBatchContext_(env,payload,actorArg) {
  const actor=await getActor(env,actorArg),target=safeStr(payload&&payload.target),operation=safeStr(payload&&payload.operation);
  const code=target==='admins'?'ALL':safeStr(payload&&payload.competitionCode).toUpperCase();
  if(target==='participants'&&code==='KCAC'&&!canLinkKcacArtwork_(actor))return {success:false,message:'KCAC 선수 관리 권한이 없습니다.'};
  if(!actor||!['participants','operators','admins'].includes(target)||!['edit','delete'].includes(operation))return {success:false,message:'명단 작업과 로그인 상태를 확인해주세요.'};
  if(target==='admins'?!hasAdmin(actor):!COMPETITION_CODES.includes(code)||!hasManageAccess(actor,code))return {success:false,message:'선택한 명단을 관리할 권한이 없습니다.'};
  const entries=Array.isArray(payload.entries)?payload.entries:[],ids=entries.map(e=>Number(e.rowIndex));
  if(!ids.length||ids.length>300||new Set(ids).size!==ids.length||ids.some(id=>!Number.isInteger(id)||id<=0))return {success:false,message:'명단을 1~300건 선택해주세요.'};
  const table=target==='participants'?'participants':'operators';
  const rows=(await env.DB.prepare(table==='participants'?'SELECT * FROM participants WHERE competition_code=? ORDER BY id':'SELECT * FROM operators ORDER BY id').bind(...(table==='participants'?[code]:[])).all()).results||[];
  const selected=rows.filter(row=>ids.includes(Number(row.id)));
  if(selected.length!==ids.length||selected.some(row=>target==='admins'?!operatorIsAdminRow_(row):target==='operators'&&(operatorIsAdminRow_(row)||!accessCodes_(row.access).some(c=>c===code||c==='ALL'))))return {success:false,stale:true,message:'다른 대회 명단이 포함되었거나 삭제된 행이 있습니다. 현재 목록을 새로고침해주세요.'};
  if(selected.some(row=>entries.find(e=>Number(e.rowIndex)===Number(row.id)).version!==registryRowVersion_(row)))return {success:false,stale:true,message:'명단이 다른 화면에서 변경되었습니다. 최신 목록을 불러온 뒤 다시 선택해주세요.'};
  const cfg=target==='participants'?await env.DB.prepare('SELECT current_round FROM competitions WHERE code=?').bind(code).first():null;
  const round=target==='participants'?normalizeRoundForCompetition_(code,payload.round||cfg&&cfg.current_round||'예선'):'';
  if(target==='participants'&&!(COMPETITION_ROUNDS[code]||[]).includes(round))return {success:false,message:'수정할 경기 회차를 확인해주세요.'};
  const scores=target==='participants'?(await env.DB.prepare("SELECT id,unit,round,json_extract(payload_json,'$.participantId') participant_id FROM scores WHERE competition_code=? ORDER BY id").bind(code).all()).results||[]:[];
  const stamp=nowIso(),mutations=[],blocked=[],errors=[],summary=[];
  const numberColumn=round==='예선'?'prelim_cup_no':round==='본선'?'main_cup_no':'final_cup_no';
  for(const row of selected){
    const entry=entries.find(e=>Number(e.rowIndex)===Number(row.id)),updates=entry.updates||{},after={...row,updated_at:stamp};
    if(operation==='delete'){
      let reason='';
      if(target==='participants'&&registryParticipantHasScores_(row,scores))reason='평가 기록 연결 유지';
      if(target==='admins'&&registryBatchIsSelf_(actor,row))reason='현재 로그인한 관리자 보호';
      if(reason){blocked.push({rowIndex:row.id,name:row.name,reason});continue;}
      if(target==='operators'){
        const original=accessCodes_(row.access),remaining=(original.includes('ALL')?COMPETITION_CODES:original).filter(c=>c!==code);
        if(remaining.length){after.access=normalizeAccess_(remaining.join(','));mutations.push({before:row,after});}
        else mutations.push({before:row,after:null});
      }else mutations.push({before:row,after:null});
      summary.push({rowIndex:row.id,name:row.name,description:target==='operators'?code+' 권한만 삭제':'명단에서 삭제'});continue;
    }
    const allowed=target==='participants'?['name','affiliation','phone','number','date','station','team']:target==='operators'?['name','affiliation','phone','role','accountType','team','date']:['name','affiliation','phone'];
    if(Object.keys(updates).some(key=>!allowed.includes(key))){errors.push({name:row.name,message:'지원하지 않는 수정 항목입니다.'});continue;}
    for(const key of ['name','affiliation','phone'])if(Object.prototype.hasOwnProperty.call(updates,key))after[key]=key==='phone'?normalizePhone(updates[key]):registryScheduleText_(updates[key],key==='affiliation'?200:80);
    if(!safeStr(after.name)||target!=='participants'&&!normalizePhone(after.phone))errors.push({name:row.name,message:'이름과 로그인 연락처를 확인해주세요.'});
    if(target==='participants'){
      if(Object.prototype.hasOwnProperty.call(updates,'number')){
        const number=registryScheduleText_(updates.number,60);
        if(number!==safeStr(row[numberColumn])&&registryParticipantHasScores_(row,scores))errors.push({name:row.name,message:'평가 기록이 있는 선수의 번호는 일괄 변경할 수 없습니다.'});
        after[numberColumn]=number;
        if(code==='KTCC'&&round==='예선')after.team_no=number;
      }
      if(code==='KTCC'&&Object.prototype.hasOwnProperty.call(updates,'name'))after.team_name=after.name;
      const extra=parseJson(row.extra_json,{}),schedule={...extra.roundSchedules&&extra.roundSchedules[round]};
      if(code==='KCR'&&round==='예선'&&Object.prototype.hasOwnProperty.call(updates,'number'))extra.kcrPrelimPending=!safeStr(after.prelim_cup_no);
      if(code==='KTCC'&&Object.prototype.hasOwnProperty.call(updates,'affiliation')){
        const members=ktccMemberNames_({},after.affiliation);
        if(!members.length)errors.push({name:row.name,message:'팀원 이름을 입력해주세요.'});
        extra['팀원 이름']=members;after.affiliation=members.join(', ');
      }
      if(Object.prototype.hasOwnProperty.call(updates,'date')){
        const date=normalizeEffectiveDate_(updates.date);if(safeStr(updates.date)&&!date)errors.push({name:row.name,message:'올바른 경기 날짜를 선택해주세요.'});
        schedule.date=date;if(round==='예선'){extra['대회일']=date;extra['예선일']=date;extra.competitionDate=date;}
      }
      if(Object.prototype.hasOwnProperty.call(updates,'station'))schedule.station=registryScheduleText_(updates.station,60);
      if(Object.prototype.hasOwnProperty.call(updates,'team'))schedule.team=registryScheduleText_(updates.team,60);
      if(['date','station','team'].some(key=>Object.prototype.hasOwnProperty.call(updates,key)))extra.roundSchedules={...extra.roundSchedules,[round]:schedule};
      after.extra_json=JSON.stringify(extra);
    }else if(target==='operators'){
      if(Object.prototype.hasOwnProperty.call(updates,'date')){after.effective_date=normalizeEffectiveDate_(updates.date);if(safeStr(updates.date)&&!after.effective_date)errors.push({name:row.name,message:'올바른 심사 날짜를 선택해주세요.'});}
      if(Object.prototype.hasOwnProperty.call(updates,'team'))after.team_group=registryScheduleText_(updates.team,60);
      if(Object.prototype.hasOwnProperty.call(updates,'role'))after.role=registryScheduleText_(updates.role,80);
      if(Object.prototype.hasOwnProperty.call(updates,'accountType'))after.account_type=safeStr(updates.accountType);
      if(after.account_type!==row.account_type){if(after.account_type==='TEAMLEAD')after.role='대회팀장';else if(after.account_type==='STAFF')after.role='운영진';else if(after.account_type==='JUDGE'&&/팀장|운영진/.test(after.role))after.role='센서리 심사위원';}
      if(!['JUDGE','TEAMLEAD','STAFF'].includes(after.account_type)||operatorIsAdminRow_(after)||/관리자|총괄|admin/i.test(after.role))errors.push({name:row.name,message:'관리자 권한은 관리자 탭에서만 변경할 수 있습니다.'});
    }
    const changed=Object.keys(after).filter(key=>key!=='updated_at'&&after[key]!==row[key]);
    if(!changed.length)continue;
    if(target==='operators'){
      const original=accessCodes_(row.access),remaining=(original.includes('ALL')?COMPETITION_CODES:original).filter(c=>c!==code);
      if(remaining.length){mutations.push({before:row,after:{...row,access:normalizeAccess_(remaining.join(',')),updated_at:stamp}});mutations.push({before:null,after:{...after,id:null,access:code,created_at:stamp}});}
      else mutations.push({before:row,after});
    }else mutations.push({before:row,after});
    summary.push({rowIndex:row.id,name:row.name,description:'수정 항목 '+Object.keys(updates).length+'개'});
  }
  const deletedIds=new Set(mutations.filter(m=>m.before&&!m.after).map(m=>m.before.id));
  if(target==='admins'&&rows.filter(operatorIsAdminRow_).every(row=>deletedIds.has(row.id)))errors.push({name:'관리자',message:'최소 한 명의 관리자는 유지해야 합니다.'});
  const proposal=rows.filter(row=>!mutations.some(m=>m.before&&m.before.id===row.id)).concat(mutations.filter(m=>m.after).map(m=>m.after));
  for(const mutation of mutations.filter(m=>m.after)){
    const after=mutation.after,before=mutation.before;
    if(target==='participants'&&before&&after[numberColumn]!==before[numberColumn]&&safeStr(after[numberColumn])&&proposal.some(other=>other!==after&&participantEvaluationCompletionUnitKey_(code,other[numberColumn])===participantEvaluationCompletionUnitKey_(code,after[numberColumn])))errors.push({name:after.name,message:round+' 번호 '+after[numberColumn]+'가 중복됩니다.'});
    if(target!=='participants'){
      const identityChanged=!before||['name','phone','access','effective_date'].some(key=>after[key]!==before[key]);
      if(identityChanged&&proposal.some(other=>other!==after&&operatorIdentityKey_(other.name,other.phone)===operatorIdentityKey_(after.name,after.phone)&&safeStr(other.effective_date)===safeStr(after.effective_date)&&accessCodes_(other.access).some(c=>accessCodes_(after.access).includes(c)||c==='ALL'||after.access==='ALL')))errors.push({name:after.name,message:'동일한 이름·연락처의 해당 날짜 권한이 이미 있습니다. 기존 행을 선택해 수정해주세요.'});
    }
  }
  const revision=await sha256Hex_(JSON.stringify({target,code,operation,round,entries,rows,scores}));
  return {success:true,target,code,operation,round,actor,table,rows,scores,mutations,summary,blocked,errors,revision,ready:!!mutations.length&&!errors.length,
    message:errors.length?'수정이 필요한 항목을 확인해주세요.':mutations.length?summary.length+'건 '+(operation==='delete'?'삭제':'수정')+' 예정'+(blocked.length?' · 보호 '+blocked.length+'건 유지':''):'변경할 내용이 없습니다.'};
}
async function previewRegistryBatch(env,payload,actorArg) {
  const {actor,table,rows,scores,mutations,...result}=await registryBatchContext_(env,payload,actorArg);return result;
}
function registryBatchGuard_(env,context,token) {
  const columns=context.table==='participants'?['id','competition_code','name','affiliation','phone','unique_no','prelim_cup_no','main_cup_no','final_cup_no','cup_no','sample_no','team_name','team_no','extra_json','updated_at']:['id','account_type','name','affiliation','phone','access','team_group','role','effective_date','updated_at'];
  const scope=context.table==='participants'?"competition_code='"+context.code+"'":'1=1';
  const scoreFields=context.scores[0]?['unit','round'].filter(key=>Object.prototype.hasOwnProperty.call(context.scores[0],key)):[];
  const scoreGuard=context.table==='participants'?`AND (SELECT COUNT(*) FROM scores WHERE competition_code='${context.code}')=${context.scores.length} AND NOT EXISTS(SELECT 1 FROM score_original s LEFT JOIN scores r ON r.id=json_extract(s.value,'$.id') WHERE r.id IS NULL ${scoreFields.length?' OR '+scoreFields.map(key=>`r.${key} IS NOT json_extract(s.value,'$.${key}')`).join(' OR '):''})`:'';
  return env.DB.prepare(`WITH original AS(SELECT value FROM json_each(?)),score_original AS(SELECT value FROM json_each(?)) INSERT INTO sessions(token,kind,payload_json,expires_at,created_at)
    SELECT ?,CASE WHEN (SELECT COUNT(*) FROM ${context.table} WHERE ${scope})=(SELECT COUNT(*) FROM original)
    AND NOT EXISTS(SELECT 1 FROM original o LEFT JOIN ${context.table} r ON r.id=json_extract(o.value,'$.id') WHERE r.id IS NULL OR ${columns.map(key=>`r.${key} IS NOT json_extract(o.value,'$.${key}')`).join(' OR ')}) ${scoreGuard}
    THEN 'REGISTRY_BATCH_GUARD' ELSE NULL END,'{}',?,?`).bind(JSON.stringify(context.rows),JSON.stringify(context.scores),token,nowIso(),nowIso());
}
function registryMutationStatements_(env,table,mutations) {
  const columns=table==='participants'?['competition_code','name','affiliation','phone','unique_no','prelim_cup_no','main_cup_no','final_cup_no','cup_no','sample_no','team_name','team_no','extra_json','created_at','updated_at']:['account_type','name','affiliation','phone','access','team_group','role','effective_date','created_at','updated_at'];
  return mutations.map(m=>!m.after?env.DB.prepare(`DELETE FROM ${table} WHERE id=?`).bind(m.before.id):m.before?
    env.DB.prepare(`UPDATE ${table} SET ${columns.map(k=>k+'=?').join(',')} WHERE id=?`).bind(...columns.map(k=>m.after[k]??null),m.before.id):
    env.DB.prepare(`INSERT INTO ${table} (${m.after.id?'id,':''}${columns.join(',')}) VALUES (${[...(m.after.id?[m.after.id]:[]),...columns].map(()=>'?').join(',')})`).bind(...(m.after.id?[m.after.id]:[]),...columns.map(k=>m.after[k]??null)));
}
async function applyRegistryBatch(env,payload,actorArg) {
  const context=await registryBatchContext_(env,payload,actorArg);
  if(!context.success)return context;
  if(!payload.revision||payload.revision!==context.revision)return {success:false,stale:true,message:'미리보기 이후 명단이 변경되었습니다. 다시 확인해주세요. 입력한 수정 내용은 유지됩니다.'};
  if(!context.ready)return {success:false,message:context.message,errors:context.errors,blocked:context.blocked};
  const token='registry-batch:'+crypto.randomUUID(),statements=[registryBatchGuard_(env,context,token),...registryMutationStatements_(env,context.table,context.mutations)];
  const backupKey=context.operation==='delete'?'registry_batch_trash:'+crypto.randomUUID():'';
  if(backupKey)statements.push(env.DB.prepare('INSERT INTO system_settings(setting_key,setting_value,updated_at,updated_by) VALUES(?,?,?,?)').bind(backupKey,JSON.stringify({target:context.target,code:context.code,table:context.table,mutations:context.mutations,actor:operatorIdentityKey_(context.actor.name,context.actor.phone)}),nowIso(),safeStr(context.actor.name)));
  statements.push(env.DB.prepare('DELETE FROM sessions WHERE token=?').bind(token));
  try{await env.DB.batch(statements);}catch(error){if(/NOT NULL constraint failed: sessions.kind/.test(String(error&&error.message||error)))return {success:false,stale:true,message:'동시 변경이 감지되어 전체 작업을 취소했습니다. 목록을 새로고침해주세요.'};throw error;}
  return {success:true,applied:context.summary.length,blocked:context.blocked,backupKey,message:context.summary.length+'건 '+(context.operation==='delete'?'선택 삭제':'일괄 수정')+' 완료'+(context.blocked.length?' · 보호 '+context.blocked.length+'건 유지':'')+' · 평가 점수·코멘트 유지'};
}
async function getRegistryTrash(env,payload,actorArg) {
  const actor=await getActor(env,actorArg),target=safeStr(payload&&payload.target),code=target==='admins'?'ALL':safeStr(payload&&payload.competitionCode).toUpperCase();
  if(target==='participants'&&code==='KCAC'&&!canLinkKcacArtwork_(actor))return {success:false,message:'KCAC 선수 관리 권한이 없습니다.'};
  if(!['participants','operators','admins'].includes(target)||!actor||(target==='admins'?!hasAdmin(actor):!COMPETITION_CODES.includes(code)||!hasManageAccess(actor,code)))return {success:false,message:'삭제 내역 조회 권한이 없습니다.'};
  const rows=(await env.DB.prepare("SELECT setting_key,setting_value,updated_at,updated_by FROM system_settings WHERE setting_key LIKE 'registry_batch_trash:%' ORDER BY updated_at DESC LIMIT 100").all()).results||[];
  return {success:true,items:rows.map(row=>{const backup=parseJson(row.setting_value,{});if(backup.target!==target||backup.code!==code)return null;return {backupKey:row.setting_key,deletedAt:row.updated_at,deletedBy:row.updated_by,count:(backup.mutations||[]).length,names:(backup.mutations||[]).map(m=>m.before&&m.before.name||'')};}).filter(Boolean).slice(0,20)};
}
async function restoreRegistryBatch(env,backupKey,actorArg) {
  const actor=await getActor(env,actorArg);
  if(!actor||!safeStr(backupKey).startsWith('registry_batch_trash:'))return {success:false,message:'복원할 삭제 내역을 확인해주세요.'};
  const stored=await env.DB.prepare('SELECT setting_value FROM system_settings WHERE setting_key=?').bind(backupKey).first(),backup=parseJson(stored&&stored.setting_value,null);
  if(!backup)return {success:false,message:'이미 복원되었거나 삭제 내역을 찾을 수 없습니다.'};
  if(backup.target==='admins'?!hasAdmin(actor):!hasManageAccess(actor,backup.code))return {success:false,message:'해당 삭제 내역을 복원할 권한이 없습니다.'};
  const table=backup.target==='participants'?'participants':'operators',code=backup.code;
  const rows=(await env.DB.prepare(table==='participants'?'SELECT * FROM participants WHERE competition_code=? ORDER BY id':'SELECT * FROM operators ORDER BY id').bind(...(table==='participants'?[code]:[])).all()).results||[];
  const mutations=[];
  for(const m of backup.mutations){const current=rows.find(r=>r.id===m.before.id);
    if(m.after?(!current||registryRowVersion_(current)!==registryRowVersion_(m.after)):!!current)return {success:false,message:'삭제 이후 같은 계정이 변경되었거나 다시 등록되었습니다. 현재 명단을 확인해주세요.'};
    if(rows.some(row=>row.id!==m.before.id&&(table==='participants'?['prelim_cup_no','main_cup_no','final_cup_no'].some(key=>safeStr(m.before[key])&&participantEvaluationCompletionUnitKey_(code,row[key])===participantEvaluationCompletionUnitKey_(code,m.before[key])):operatorIdentityKey_(row.name,row.phone)===operatorIdentityKey_(m.before.name,m.before.phone)&&safeStr(row.effective_date)===safeStr(m.before.effective_date)&&accessCodes_(row.access).some(c=>accessCodes_(m.before.access).includes(c)||c==='ALL'||m.before.access==='ALL'))))return {success:false,message:'복원할 번호 또는 계정이 현재 명단과 중복됩니다. 먼저 현재 등록을 확인해주세요.'};
    mutations.push({before:current||null,after:m.before});
  }
  const scores=table==='participants'?(await env.DB.prepare('SELECT id FROM scores WHERE competition_code=?').bind(code).all()).results||[]:[];
  const token='registry-restore:'+crypto.randomUUID();
  try{await env.DB.batch([registryBatchGuard_(env,{table,code,rows,scores},token),...registryMutationStatements_(env,table,mutations),env.DB.prepare('DELETE FROM system_settings WHERE setting_key=?').bind(backupKey),env.DB.prepare('DELETE FROM sessions WHERE token=?').bind(token)]);}catch(error){if(/NOT NULL constraint failed: sessions.kind/.test(String(error&&error.message||error)))return {success:false,message:'명단이 변경되어 복원하지 않았습니다. 새로고침 후 다시 시도해주세요.'};throw error;}
  return {success:true,message:mutations.length+'건 복원 완료 · 기존 평가 기록 유지'};
}
function getRegistrationTemplates() {
  // 웹 화면의 CSV 예시는 대회별 정리 양식을 기준으로 제공합니다.
  // 구버전 공통 양식도 alias로 계속 읽을 수 있습니다.
  const participantCsv = [
    '[KBC] 대회코드,참가자번호,선수명,소속,연락처,예선번호,본선번호,결선번호,비고',
    'KBC,1,KBC 선수1,카페A,01011112222,,,,현장 평가',
    '',
    '[KCR] 대회코드,예선출품번호,결선출품번호,선수명,소속,연락처,비고',
    'KCR,KCR-P001,KCR-F001,KCR 선수1,로스터리A,01044445555,블라인드 출품번호',
    '',
    '[KTCC] 대회코드,팀번호,팀명,팀원1명,팀원1소속,팀원1연락처,팀원2명,팀원2소속,팀원2연락처,예선팀번호,결선팀번호,비고',
    'KTCC,1,팀커핑A,KTCC 선수1,A카페,01077778888,KTCC 선수2,B카페,01077779999,1,F1,팀 단위 등록'
  ].join('\n');
  const operatorCsv = [
    '대회코드,계정유형,심사위원명,소속,연락처,역할,평가팀,적용일',
    'ALL,ADMIN,총괄관리자,KCL,01012345678,관리자,,',
    'KCR,JUDGE,홍심사,로스터리,01011112222,센서리 심사위원,A,',
    'MOB,JUDGE,김헤드,더컵,01022223333,센서리 헤드 심사위원,A조,2026-08-06',
    'KTCC,STAFF,운영진,KCL,01033334444,운영진,1번 테이블,'
  ].join('\n');
  return { success: true, templates: { participants: participantCsv, operators: operatorCsv } };
}


function kcrPrelimPending_(row) {
  return safeStr(row && row.competition_code).toUpperCase() === 'KCR'
    && parseJson(row && row.extra_json, {}).kcrPrelimPending === true;
}
function participantRoundNumber_(r, code, round) {
  const normalized = normalizeRoundForCompetition_(code, round || '예선');
  if (normalized === '예선' && kcrPrelimPending_(r)) return '';
  if (normalized === '예선') return r.prelim_cup_no || r.cup_no || r.sample_no || r.team_no || r.unique_no || String(r.id);
  // 진출 라운드 번호를 명시한 선수만 연결합니다. 예선 번호를 대체값으로 쓰면
  // 탈락 선수와 진출 선수의 번호가 겹쳐 평가/디브리핑 대상이 달라질 수 있습니다.
  if (normalized === '본선') return r.main_cup_no || '';
  return r.final_cup_no || '';
}

function normalizeKcacParticipantUnit_(value) {
  const raw = safeStr(value);
  if (!raw) return '';
  if (/^\d+$/.test(raw)) return String(Number(raw));
  return raw.replace(/\s+/g, '').toUpperCase();
}

function participantEvaluationCompletionUnitKey_(code, value) {
  code = safeStr(code).toUpperCase();
  if (code !== 'KCAC' && code !== 'KBC') return '';
  return normalizeKcacParticipantUnit_(value);
}

function kcacParticipantSourcePriority_(row) {
  const extra = parseJson(row && row.extra_json, {});
  const source = safeStr(extra['원본시트'] || extra.sourceSheet || extra.source || '');
  const text = [row && row.name, row && row.affiliation, source].map(safeStr).join(' ');
  let priority = 0;
  if (source || extra['원본행']) priority += 100;
  if (normalizePhone(row && row.phone).length >= 10) priority += 20;
  if (/테스트|test/i.test(text)) priority -= 100;
  return priority;
}

function dedupeKcacParticipantRows_(rows, round) {
  const byUnit = new Map();
  (rows || []).forEach(row => {
    const unit = normalizeKcacParticipantUnit_(participantRoundNumber_(row, 'KCAC', round));
    const key = unit || ('row:' + safeStr(row && row.id));
    const existing = byUnit.get(key);
    if (!existing || kcacParticipantSourcePriority_(row) > kcacParticipantSourcePriority_(existing)) byUnit.set(key, row);
  });
  return Array.from(byUnit.values()).sort((a, b) => {
    const av = normalizeKcacParticipantUnit_(participantRoundNumber_(a, 'KCAC', round));
    const bv = normalizeKcacParticipantUnit_(participantRoundNumber_(b, 'KCAC', round));
    return av.localeCompare(bv, 'ko', { numeric:true, sensitivity:'base' });
  });
}
function participantKey_(v) {
  return safeStr(v).trim().replace(/\s+/g, '').toUpperCase();
}
function participantIdentityFromRow_(r, code) {
  code = safeStr(code).toUpperCase();
  const extra = parseJson(r.extra_json, {});
  const teamName = firstNonEmpty([r.team_name, extra['팀명'], extra.teamName]);
  const name = code === 'KTCC'
    ? firstNonEmpty([teamName, r.name, extra['팀명'], extra['팀원1명']])
    : firstNonEmpty([r.name, extra['선수명'], extra['참가자명'], extra.name]);
  const affiliation = code === 'KTCC'
    ? ktccMemberSummaryFromRow_(r, extra)
    : firstNonEmpty([r.affiliation, extra['소속'], extra.affiliation]);
  return {
    id: r.id,
    name,
    affiliation,
    teamName,
    teamNo: r.team_no || extra['팀번호'] || '',
    phone: r.phone || '',
    raw: r
  };
}
function indexParticipantIdentities_(participantRows, code) {
  code = safeStr(code).toUpperCase();
  const idx = new Map();
  const rounds = COMPETITION_ROUNDS[code] || ['예선','결선'];
  function put(round, number, identity) {
    const key = participantKey_(number);
    if (!key) return;
    if (round) idx.set(round + '::' + key, identity);
    if (!idx.has('ANY::' + key)) idx.set('ANY::' + key, identity);
  }
  (participantRows || []).forEach(r => {
    const identity = participantIdentityFromRow_(r, code);
    rounds.forEach(round => put(round, participantRoundNumber_(r, code, round), identity));
    [r.unique_no, r.cup_no, r.sample_no, r.team_no, r.prelim_cup_no, r.main_cup_no, r.final_cup_no, r.name, r.team_name].forEach(v => put('', v, identity));
    const extra = parseJson(r.extra_json, {});
    if (code === 'IKRC') {
      const blindAssignments = extra && extra.ikrcBlindAssignments;
      if (blindAssignments && typeof blindAssignments === 'object' && !Array.isArray(blindAssignments)) {
        Object.keys(blindAssignments).forEach(round => put(normalizeRoundForCompetition_('IKRC', round), blindAssignments[round], identity));
      }
    }
    Object.keys(extra || {}).forEach(k => {
      if (/번호|No|no|팀명|선수명|참가자명/i.test(k)) put('', extra[k], identity);
    });
  });
  return idx;
}
function lookupParticipantIdentity_(idx, round, unit) {
  const key = participantKey_(unit);
  if (!idx || !key) return null;
  const r = roundName_(round, '');
  // A final/main number must never resolve to a different preliminary entrant.
  return r ? (idx.get(r + '::' + key) || null) : (idx.get('ANY::' + key) || null);
}
function enrichReviewItemWithParticipant_(item, identity, code) {
  if (!item || !identity) return item;
  const name = identity.name || '';
  const affiliation = identity.affiliation || '';
  const teamName = identity.teamName || '';
  if (name) {
    if (!item.participantName) item.participantName = name;
    if (!item['선수명']) item['선수명'] = name;
    if (!item['참가자명']) item['참가자명'] = name;
    if (safeStr(code).toUpperCase() === 'KTCC' && !item['팀명']) item['팀명'] = name;
  }
  if (affiliation) {
    item.participantAffiliation = affiliation;
    if (!item['소속']) item['소속'] = affiliation;
  }
  if (teamName) {
    item.participantTeamName = teamName;
    if (!item['팀명']) item['팀명'] = teamName;
  }
  if (identity.teamNo && !item['팀번호']) item['팀번호'] = identity.teamNo;
  return item;
}

function isParticipantIdentityField_(key) {
  const compact = safeStr(key).replace(/[\s_\-]/g, '').toLowerCase();
  return /^(선수명|참가자명|이름|소속|업체명|participantname|playername|participantaffiliation|playeraffiliation|affiliation|namesummary|playernamesummary|playeraffiliationsummary)$/.test(compact);
}
function redactParticipantIdentityPayload_(payload, headers) {
  const out = payload && typeof payload === 'object' ? Object.assign({}, payload) : payload;
  if (!out || typeof out !== 'object') return out;
  Object.keys(out).forEach(key => { if (isParticipantIdentityField_(key)) out[key] = ''; });
  if (Array.isArray(out.rows)) {
    out.rows = out.rows.map(row => {
      const nextRow = row && typeof row === 'object' ? Object.assign({}, row) : row;
      if (!nextRow || typeof nextRow !== 'object') return nextRow;
      if (Array.isArray(nextRow.data)) {
        nextRow.data = nextRow.data.slice();
        (headers || []).forEach((header, idx) => { if (isParticipantIdentityField_(header) && idx < nextRow.data.length) nextRow.data[idx] = ''; });
      }
      if (nextRow.extraFields && typeof nextRow.extraFields === 'object') {
        nextRow.extraFields = Object.assign({}, nextRow.extraFields);
        Object.keys(nextRow.extraFields).forEach(key => { if (isParticipantIdentityField_(key)) nextRow.extraFields[key] = ''; });
      }
      return nextRow;
    });
  }
  return out;
}
function redactParticipantIdentityObject_(value, headers) {
  if (!value || typeof value !== 'object') return value;
  const out = Object.assign({}, value);
  Object.keys(out).forEach(key => { if (isParticipantIdentityField_(key)) out[key] = ''; });
  (headers || []).forEach((header, idx) => {
    if (!isParticipantIdentityField_(header)) return;
    out[header] = '';
    if (Object.prototype.hasOwnProperty.call(out, '_col' + idx)) out['_col' + idx] = '';
    if (Array.isArray(out.values) && idx < out.values.length) {
      if (out.values === value.values) out.values = out.values.slice();
      out.values[idx] = '';
    }
  });
  if (out.payload && typeof out.payload === 'object') out.payload = redactParticipantIdentityPayload_(out.payload, headers);
  return out;
}
function redactKcacIdentityForActor_(actor, code, value, headers) {
  if (safeStr(code).toUpperCase() === 'KCR' && !hasAdmin(actor)) return redactKcrParticipantIdentity_(value, headers);
  return safeStr(code).toUpperCase() === 'KCAC' && !canLinkKcacArtwork_(actor)
    ? redactKcrParticipantIdentity_(value, headers)
    : value;
}
function redactKcrParticipantIdentity_(value, headers) {
  // Redact response copies only, including nested payload/extraFields/comparison
  // objects. Never alter saved scores, judge identities, tags or authored comments.
  function copy(input) {
    if (Array.isArray(input)) return input.map(copy);
    if (!input || typeof input !== 'object') return input;
    const out = {};
    for (const [key, item] of Object.entries(input)) {
      out[key] = isParticipantIdentityField_(key) || /^(name|teamName|participantTeamName)$/.test(key) ? '' : copy(item);
    }
    return out;
  }
  return redactParticipantIdentityObject_(copy(value), headers);
}
function kbcMainDay_(value) {
  const match=/^([12])(?:일차)?$/.exec(safeStr(value).replace(/\s/g,''));
  return match ? match[1] : '';
}
function participantScheduleForRound_(row, round) {
  const extra = parseJson(row && row.extra_json, {});
  const assigned = extra.roundSchedules && extra.roundSchedules[round];
  if (assigned && typeof assigned === 'object') return {
    date:normalizeEffectiveDate_(assigned.date), day:row.competition_code==='KBC' ? (round==='결선'?'1':round==='본선'?kbcMainDay_(assigned.day):safeStr(assigned.day)) : safeStr(assigned.day), team:safeStr(assigned.team)
  };
  if (round !== '예선' && safeStr(extra['일정구분']) !== round) return {date:'',day:row.competition_code==='KBC'&&round==='결선'?'1':'',team:''};
  return {
    date:normalizeEffectiveDate_((round === '예선' && extra['예선일']) || extra['대회일'] || extra.competitionDate || extra.competition_date || extra['날짜']),
    day:row.competition_code==='KBC'&&round==='결선'?'1':row.competition_code==='KBC'&&round==='본선'?kbcMainDay_(extra['운영일차']||extra.operatingDay||extra.scheduleDay):safeStr(extra['운영일차'] || extra.operatingDay || extra.scheduleDay),
    team:safeStr(extra['심사조'] || extra.judgeTeam || extra.teamGroup || extra['평가조'])
  };
}
function kbcAssignedEvaluationDate_(row,cfg){
  const schedule=participantScheduleForRound_(row,'본선');
  if(schedule.date)return schedule.date;
  const dates=parseJson(cfg?.evaluation_plan,{}).dates?.본선;
  return schedule.day==='1'?safeStr(dates?.start):schedule.day==='2'?safeStr(dates?.end):'';
}
function participantRoundOrder_(row, code, round) {
  const extra=parseJson(row && row.extra_json, {});
  const order=Number(extra.roundSchedules && extra.roundSchedules[round] && extra.roundSchedules[round].order);
  if(Number.isInteger(order) && order>0)return order;
  const number=Number(participantRoundNumber_(row,code,round));
  return Number.isFinite(number) && number>0 ? number : Number.MAX_SAFE_INTEGER;
}
function sortRoundParticipants_(rows,code,round) {
  return rows.slice().sort((a,b)=>participantRoundOrder_(a,code,round)-participantRoundOrder_(b,code,round)
    || safeStr(participantRoundNumber_(a,code,round)).localeCompare(safeStr(participantRoundNumber_(b,code,round)),'ko',{numeric:true}) || Number(a.id)-Number(b.id));
}
async function participantRoundOrderContext_(env,payload,actorArg) {
  const actor=await getActor(env,actorArg);
  if(!hasAdmin(actor))return {success:false,message:'경연순서 변경은 관리자만 가능합니다.'};
  const code=safeStr(payload && payload.competitionCode).toUpperCase(),round=safeStr(payload && payload.round);
  if(code==='KCAC'&&!canLinkKcacArtwork_(actor))return {success:false,message:'KCAC 선수 정보는 담당 팀장 또는 시스템 관리자만 확인할 수 있습니다.'};
  if(!Object.prototype.hasOwnProperty.call(COMPETITION_NAMES,code) || !(round==='결선'||round==='본선'&&['MOC','KBC'].includes(code)))return {success:false,message:'대회와 결선 경기 회차를 확인해주세요.'};
  if(code==='MOC'&&round==='본선'&&plannedFinalFormat(await readEvaluationCompetition_(env,code))==='direct')return {success:false,message:'MOC는 예선에서 결선으로 바로 진출합니다.'};
  const rows=((await env.DB.prepare('SELECT * FROM participants WHERE competition_code=? ORDER BY id').bind(code).all()).results||[])
    .filter(row=>safeStr(participantRoundNumber_(row,code,round)));
  const revision=await sha256Hex_(JSON.stringify(rows.map(r=>[r.id,r.updated_at,r.extra_json,participantRoundNumber_(r,code,round),r.name,r.team_name,r.affiliation])));
  return {success:true,code,round,rows,revision};
}
async function getParticipantRoundOrder(env,payload,actorArg) {
  const context=await participantRoundOrderContext_(env,payload,actorArg);
  if(!context.success)return context;
  const {code,round,rows,revision}=context;
  return {success:true,competitionCode:code,round,revision,participants:sortRoundParticipants_(rows,code,round).map((r,i)=>({
    participantId:Number(r.id),order:i+1,number:participantRoundNumber_(r,code,round),
    name:code==='KTCC'?(r.team_name||r.name):r.name,affiliation:code==='KTCC'?ktccMemberSummaryFromRow_(r,parseJson(r.extra_json,{})):r.affiliation,
    date:participantScheduleForRound_(r,round).date
  }))};
}
async function saveParticipantRoundOrder(env,payload,actorArg) {
  const context=await participantRoundOrderContext_(env,payload,actorArg);
  if(!context.success)return context;
  const {code,round,rows,revision}=context;
  if(!payload.revision || payload.revision!==revision)return {success:false,message:'선수 정보가 변경되었습니다. 새로고침 후 순서를 다시 확인해주세요.'};
  const ids=Array.isArray(payload.participantIds)?payload.participantIds.map(Number):[];
  const byId=new Map(rows.map(r=>[Number(r.id),r]));
  if(!ids.length||ids.length!==rows.length||new Set(ids).size!==ids.length||ids.some(id=>!byId.has(id)))return {success:false,message:'현재 회차의 진출자 전체를 중복 없이 지정해주세요.'};
  const changes=ids.map((id,index)=>{
    const row=byId.get(id),extra=parseJson(row.extra_json,{});
    extra.roundSchedules={...extra.roundSchedules,[round]:{...(extra.roundSchedules && extra.roundSchedules[round] || {}),order:index+1}};
    return {id,oldExtra:row.extra_json,oldUpdated:row.updated_at,number:participantRoundNumber_(row,code,round),extra:JSON.stringify(extra)};
  });
  const column=round==='본선'?'main_cup_no':'final_cup_no';
  // Atomic compare-and-swap: concurrent edits never receive a stale extra_json.
  // Cup numbers, scores, comments and dates are deliberately not renumbered.
  const result=await env.DB.prepare(`WITH plan AS (SELECT json_extract(value,'$.id') id,json_extract(value,'$.oldExtra') old_extra,
    json_extract(value,'$.oldUpdated') old_updated,json_extract(value,'$.number') number,json_extract(value,'$.extra') extra FROM json_each(?)),
    safe AS (SELECT 1 WHERE (SELECT COUNT(*) FROM plan p JOIN participants r ON r.id=p.id AND r.competition_code=?
      AND r.extra_json IS p.old_extra AND r.updated_at IS p.old_updated AND r.${column}=p.number)=?
      AND (SELECT COUNT(*) FROM participants WHERE competition_code=? AND COALESCE(${column},'')<>'')=?)
    UPDATE participants SET extra_json=(SELECT extra FROM plan WHERE id=participants.id),updated_at=?
    WHERE id IN(SELECT id FROM plan) AND competition_code=? AND EXISTS(SELECT 1 FROM safe)`)
    .bind(JSON.stringify(changes),code,changes.length,code,changes.length,nowIso(),code).run();
  if(Number(result.meta && result.meta.changes)!==changes.length)return {success:false,message:'동시에 변경된 선수 정보가 있습니다. 새로고침 후 다시 저장해주세요.'};
  return {success:true,message:`${code} ${round==='본선'?'본선 경기':'결선'} 경연순서 ${changes.length}명·팀 저장 완료`};
}
const KCAC_PANEL_27='KCAC_2027_PANEL';
function applyKcac27_(payload,input,context){
  const {info,columns}=mark2027(input,context);
  payload.kcac27=info;
  payload.disqualified=info.decision?.status==='실격';
  payload.disqualificationReason=info.decision?.reason||'';
  payload.rows=[{data:[payload.unit],extraFields:columns}];
  payload.totalScore=payload.computedTotalScore=info.gross;
}
async function kcacPanel27_(env){
  const row=await env.DB.prepare('SELECT setting_value FROM system_settings WHERE setting_key=?').bind(KCAC_PANEL_27).first();
  return row?.setting_value||'';
}
async function manageKcac27_(env,actorArg,input){
  const auth=await requireManageActorForCode_(env,actorArg,'KCAC','KCAC 팀장 또는 관리자만 심사팀을 배정할 수 있습니다.');
  if(!auth.ok)return auth.res;
  const old=await kcacPanel27_(env),panel=parseJson(old,null);
  const judges=(await env.DB.prepare('SELECT * FROM operators ORDER BY name,id').all()).results.filter(row=>
    paperEntryTargetAllowed_(row,'KCAC')&&normalizeAccountType_(row.account_type,row.role)==='JUDGE');
  const revision=await sha256Hex_(old);
  if(!input)return {success:true,revision,panel,judges:judges.map(row=>({id:row.id,name:row.name,head:isHeadRole_(row.role),team:row.team_group}))};
  if(input.revision!==revision)return {success:false,message:'배정이 변경되었습니다. 심사팀을 다시 열어주세요.'};
  let next;
  try{next=panel2027(input,judges,p=>operatorIdentityKey_(p.name,p.phone));}
  catch(e){return {success:false,message:e.message};}
  // Store only operator IDs. Changing seats after a submission would orphan a vote.
  const samePrelim=panel&&['heads','patterns'].every(k=>JSON.stringify(panel[k])===JSON.stringify(next[k]));
  const result=await env.DB.prepare(`INSERT INTO system_settings(setting_key,setting_value,updated_at,updated_by)
    SELECT ?,?,?,? WHERE COALESCE((SELECT setting_value FROM system_settings WHERE setting_key=?),'')=?
    AND NOT EXISTS (SELECT 1 FROM scores WHERE competition_code='KCAC' AND json_extract(payload_json,'$.kcac27') IS NOT NULL
      AND (round='결선' OR ?=0))
    ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,updated_at=excluded.updated_at,updated_by=excluded.updated_by`)
    .bind(KCAC_PANEL_27,JSON.stringify(next),nowIso(),auth.actor.name,KCAC_PANEL_27,old,samePrelim?1:0).run();
  return result.meta.changes?{success:true,message:'KCAC 심사팀 배정을 저장했습니다.'}:{success:false,message:'이미 채점한 단계의 배정은 바꿀 수 없습니다. 최신 배정을 확인해주세요.'};
}
// Unless an explicit panel was saved, a registered judge chooses a blind cup.
// Seats belong to that round and cup only. The authoritative claim is on insert.
function kcacDirectSeat_(actor,round,records){
  const roles=(actor.operatorRows||[]).filter(r=>r.accountType==='JUDGE'&&accessCodes_(r.access).some(c=>c==='ALL'||c==='KCAC'));
  const own=records.find(v=>roles.some(r=>Number(r.rowIndex)===v.operator));
  if(own)return {seat:own.seat,operator:own.operator};
  const role=roles.find(r=>r.role===actor.roleMap?.KCAC)||roles[0];
  if(!role)return {};
  const seats=isHeadRole_(role.role)?['head']:round==='예선'?['pattern1','pattern2']:['sensory1','sensory2'];
  return {seat:seats.find(seat=>!records.some(v=>v.seat===seat)),operator:Number(role.rowIndex)};
}
function kcac27Assignments_(players,panel,round,actor){
  const ids=new Set((actor.operatorRows||[]).filter(r=>accessCodes_(r.access).some(c=>c==='ALL'||c==='KCAC')).map(r=>Number(r.rowIndex||r.id)));
  const list=sortRoundParticipants_(players.filter(p=>safeStr(round==='예선'?p.prelim_cup_no:p.final_cup_no)), 'KCAC',round);
  const seen=new Set(),result=new Map();
  for(const [index,row] of list.entries()){
    const unit=normalizeKcacParticipantUnit_(round==='예선'?row.prelim_cup_no:row.final_cup_no);
    const scheduled=participantScheduleForRound_(row,round);
    const order=round==='예선'||panel.direct?index+1:participantRoundOrder_(row,'KCAC',round);
    const team=panel.direct?{team:'',seats:{}}:seats2027(panel,round,order,scheduled.team);
    if(!team||seen.has(order)||result.has(unit))return null;
    seen.add(order);
    const seat=Object.keys(team.seats).find(k=>ids.has(team.seats[k]));
    result.set(unit,{row,team:team.team,order,seat,operator:team.seats[seat],seats:team.seats});
  }
  return result;
}
async function kcacArt27_(env,action,input,actorArg){
  const auth=await requireActorForCode_(env,actorArg,'KCAC');
  if(!auth.ok)return auth.res;
  const {actor}=auth,manager=canLinkKcacArtwork_(actor),round=input?.round;
  const reject=message=>({success:false,message});
  if(!['예선','결선'].includes(round))return reject('예선 또는 결선을 선택해주세요.');
  if(!manager&&action!=='view')return reject('KCAC 팀장 또는 시스템 관리자만 선수 사진을 관리할 수 있습니다.');
  const unitOf=row=>normalizeKcacParticipantUnit_(round==='예선'?row.prelim_cup_no:row.final_cup_no);
  const players=(await env.DB.prepare("SELECT * FROM participants WHERE competition_code='KCAC' ORDER BY id").all()).results;
  if(action==='list'){
    const index=await artworkIndex(env.DB,round);
    const scores=(await env.DB.prepare("SELECT unit,json_extract(payload_json,'$.kcac27.playerId') AS id FROM scores WHERE competition_code='KCAC' AND round=?").bind(round).all()).results;
    const units=new Set(scores.map(s=>s.unit)),ids=new Set(scores.map(s=>s.id));
    const rows=sortRoundParticipants_(players.filter(unitOf),'KCAC',round);
    const used=new Set();
    const list=await Promise.all(rows.map(async row=>{
      const number=unitOf(row),duplicate=used.has(number);
      used.add(number);
      return {id:row.id,number,name:row.name,affiliation:row.affiliation,duplicate,
        version:registryRowVersion_(row),locked:units.has(number)||ids.has(row.id),
        revision:index.get(await artworkKey(row,round,sha256Hex_))||''};
    }));
    if(list.some(p=>p.duplicate))return reject('중복된 컵번호가 있습니다. 명단·권한에서 먼저 정리해주세요.');
    return {success:true,list};
  }
  const unit=safeStr(input.number);
  const matches=players.filter(row=>unitOf(row)===unit);
  const row=matches[0];
  if(!unit||matches.length!==1||row.id!==input.id)return reject(artChanged);
  const key=await artworkKey(row,round,sha256Hex_);
  if(action==='save'){
    if(input.version!==registryRowVersion_(row))return reject(artChanged);
    return saveArtwork(env.DB,{key,round,row,unit,actor,input,now:nowIso()});
  }
  if(!manager){
    const panel=parseJson(await kcacPanel27_(env),null);
    const match=kcac27Assignments_(players,panel||{direct:true},round,actor)?.get(unit);
    if(match&&!panel){
      const records=await env.DB.prepare("SELECT payload_json FROM scores WHERE competition_code='KCAC' AND round=? AND unit=?").bind(round,unit).all();
      const votes=records.results.map(r=>parseJson(r.payload_json,{}).kcac27).filter(Boolean);
      Object.assign(match,kcacDirectSeat_(actor,round,votes));
    }
    const cfg=paperEntryConfig_(await readEvaluationCompetition_(env,'KCAC'),actor);
    if(!match?.seat||actor._paperEntry&&(actor._paperEntry.round!==round||actor._paperEntry.participant?.row.id!==row.id))return reject('담당 컵만 열 수 있습니다.');
    if(cfg.current_round!==round||!cfg.is_active){
      // A review can outlive the active round. It needs the original submission,
      // not just today's seat or a guessed roster id.
      const own=await env.DB.prepare("SELECT 1 FROM scores WHERE competition_code='KCAC' AND round=? AND unit=? AND json_extract(payload_json,'$.kcac27.playerId')=? AND json_extract(payload_json,'$.kcac27.operator')=?").bind(round,unit,row.id,match.operator).first();
      if(!own||actor._paperEntry)return reject('평가 기간과 배정을 확인해주세요.');
    }
  }
  const photo=await env.DB.prepare('SELECT setting_value,updated_at FROM system_settings WHERE setting_key=?').bind(key).first();
  if(!photo||input.revision!==photo.updated_at)return reject(artChanged);
  return {success:true,image:JSON.parse(photo.setting_value).image};
}
async function kcac27Roster_(env,players,panel,round,actor){
  const assigned=kcac27Assignments_(players,panel,round,actor);
  if(!assigned)return {success:false,message:round==='결선'&&!panel.sensory.length?'결선 센서리 4명을 먼저 배정해주세요.':'중복 번호 또는 결선 경기 순번(1~8)을 확인해주세요.'};
  const saved=await env.DB.prepare("SELECT * FROM scores WHERE competition_code='KCAC' AND round=?").bind(round).all();
  const buckets=new Map();
  for(const row of saved.results){
    const data=parseJson(row.payload_json,{}).kcac27;
    if(!data)continue;
    if(!buckets.has(row.unit))buckets.set(row.unit,[]);
    buckets.get(row.unit).push({row,data});
  }
  const assignments=[];
  const photos=await artworkIndex(env.DB,round);
  for(const [unit,a] of assigned){
    if(panel.direct)Object.assign(a,kcacDirectSeat_(actor,round,(buckets.get(unit)||[]).map(v=>v.data)));
    if(!a.seat||actor._paperEntry?.participant&&a.row.id!==actor._paperEntry.participant.row.id)continue;
    const group=buckets.get(unit)||[];
    const own=group.find(v=>v.data.operator===a.operator);
    const ready=group.length===3&&group.every(v=>!returnedEvaluation_(v.row));
    const entry={number:unit,rowIndex:a.row.id,currentRound:round,competitionCode:'KCAC',seat:a.seat,order:a.order,
      identityHidden:true,name:'',team:a.team,display:unit+'번 컵'+(a.team?' · '+a.team+'팀':''),
      photoRevision:photos.size?photos.get(await artworkKey(a.row,round,sha256Hex_))||'':'',
      evaluationCompleted:!!own&&!actor._paperEntry?.replaceExisting,ready,count:group.length};
    if(own&&a.seat==='head'){
      entry.pending=own.data.pending;
      if(ready)entry.totals=Object.fromEntries(group.map(v=>[v.data.seat,v.data.gross]));
      if(own.data.pending&&ready&&!actor._paperEntry?.replaceExisting)entry.judgment={rowIndex:own.row.id,revision:await finalEvaluationRevision_(own.row),input:own.data};
    }
    assignments.push(entry);
  }
  return {success:true,competitionCode:'KCAC',currentRound:round,assignments,policy:{identityHidden:true},evaluationCompletionScope:'currentJudge'};
}
async function getParticipantAssignments(env, competitionCode, actorArg) {
  const code = safeStr(competitionCode).toUpperCase();
  const actor = await getActor(env, actorArg);
  if (!hasAccess(actor, code)) return { success: false, message: '이 대회 참가자 목록 조회 권한이 없습니다.' };
  const cfg = paperEntryConfig_(await readEvaluationCompetition_(env,code),actor);
  const currentRound = normalizeRoundForCompetition_(code, cfg && cfg.current_round || '예선');
  const rows = await env.DB.prepare('SELECT * FROM participants WHERE competition_code=? ORDER BY id').bind(code).all();
  if(code==='KCAC'){
    if(actor._paperEntry?.liveKcac&&(!cfg?.is_active||actor._paperEntry.round!==currentRound))return {success:false,message:'평가 단계가 바뀌었습니다. 평가를 다시 시작해주세요.'};
    const panel=parseJson(await kcacPanel27_(env),null);
    if(panel)return kcac27Roster_(env,rows.results,panel,currentRound,actor);
    if(actorArg?.kcacYear===2027)return kcac27Roster_(env,rows.results,{direct:true},currentRound,actor);
  }
  const policy = participantRoundPolicy_(code, currentRound);
  const canSeeIdentity = actorCanSeeParticipantIdentity_(actor, code);
  const hideIdentity = !!(policy.identityHidden && !canSeeIdentity);
  let sourceRows = sortParticipantRowsForCompetition_(rows.results || [], code);
  const pendingPrelimAssignments = code === 'KCR' && currentRound === '예선' && sourceRows.some(kcrPrelimPending_);
  if (pendingPrelimAssignments) sourceRows = sourceRows.filter(row => !kcrPrelimPending_(row));
  if (currentRound !== '예선') {
    sourceRows = sortRoundParticipants_(sourceRows.filter(row => safeStr(participantRoundNumber_(row, code, currentRound))),code,currentRound);
  }
  const kbcEventDate=code==='KBC'&&currentRound==='본선'?(actor?._paperEntry?.eventDate||cfg?.evaluation?.eventDate||''):'';
  if(kbcEventDate)sourceRows=sourceRows.filter(row=>kbcAssignedEvaluationDate_(row,cfg)===kbcEventDate);
  if (code === 'KCAC') sourceRows = dedupeKcacParticipantRows_(sourceRows, currentRound);
  if (code === 'KCAC' && currentRound !== '예선') sourceRows = sortRoundParticipants_(sourceRows,code,currentRound);
  const completedOfficialUnits = new Map();
  const completedEvaluationScopes = new Map();
  if (code === 'KCAC' || code === 'KBC') {
    const scoreRows = await env.DB.prepare('SELECT submitted_at, unit, mode, judge_name, payload_json FROM scores WHERE competition_code=? AND round=? ORDER BY id DESC')
      .bind(code, currentRound).all();
    (scoreRows.results || []).forEach(scoreRow => {
      if (scoreEvaluationCategoryKey_(scoreRow.mode) !== 'competition' || !scoreOwnedByActor_(scoreRow, actor)) return;
      const unitKey = participantEvaluationCompletionUnitKey_(code, scoreRow.unit);
      if (unitKey && !completedOfficialUnits.has(unitKey)) completedOfficialUnits.set(unitKey, safeStr(scoreRow.submitted_at));
      if(code==='KCAC' && currentRound==='결선' && unitKey){
        const scopes=completedEvaluationScopes.get(unitKey)||new Set();
        scopes.add(finalSubmissionScope_(code,parseJson(scoreRow.payload_json,{}),''));
        completedEvaluationScopes.set(unitKey,scopes);
      }
    });
  }
  const mobManager = code === 'MOB' && (hasManageAccess(actor, code)||!!actor?._paperEntry?.participant);
  const mobPermissionRows = code === 'MOB' && Array.isArray(actor && actor.operatorRows)
    ? actor.operatorRows.filter(row => accessCodes_(row && row.access).some(value => value === 'ALL' || value === 'MOB'))
    : [];
  const hasCurrentMobSchedule = currentRound === '예선' || sourceRows.some(row => !!participantScheduleForRound_(row, currentRound).date);
  const mobDatedPermission = !mobManager && hasCurrentMobSchedule && mobPermissionRows.some(row => !!normalizeEffectiveDate_(row && (row.effectiveDate || row.effective_date)));
  const mobPermissionDate = normalizeEffectiveDate_(actor && actor.permissionDate) || koreaDateKey_();
  const mobActiveParticipantDate = code === 'MOB' ? mobEvaluationParticipantDate_(cfg,sourceRows) : '';
  const mobParticipantScopeDate = mobActiveParticipantDate || (mobDatedPermission ? mobPermissionDate : '');
  const mobActorTeam = actorTeamForCompetition_(actor,'MOB');
  let scopedRows = code !== 'MOB' || mobManager ? sourceRows : sourceRows.filter(r => {
    const schedule = participantScheduleForRound_(r, currentRound);
    const participantDate = schedule.date;
    const participantTeam = schedule.team;
    if (mobParticipantScopeDate && participantDate !== mobParticipantScopeDate) return false;
    if (mobActorTeam && participantTeam && !mobTeamMatchesServer_(mobActorTeam, participantTeam)) return false;
    return true;
  });
  if(actor?._paperEntry?.participant)scopedRows=scopedRows.filter(row=>Number(row.id)===Number(actor._paperEntry.participant.row.id));
  const assignments = scopedRows.map(r => {
    const extra = parseJson(r.extra_json, {});
    const schedule = participantScheduleForRound_(r, currentRound);
    const competitionDate = kbcEventDate||schedule.date;
    const operatingDay = schedule.day;
    const scheduleTeam = schedule.team;
    const scheduleLabel = code==='KBC' && currentRound==='본선'
      ? kbcEventDate||['본선 '+(operatingDay?operatingDay+'일차':'일차 미지정'),competitionDate].filter(Boolean).join(' · ')
      : code==='KBC' && currentRound==='결선' ? ['결선 1일차',competitionDate].filter(Boolean).join(' · ') : competitionDate || operatingDay;
    const number = actor?._paperEntry?.participant?.unit || participantRoundNumber_(r, code, currentRound);
    const rawName = code === 'KTCC' ? (r.team_name || r.name || '') : (r.name || '');
    const displayName = hideIdentity ? '' : rawName;
    const displayAff = hideIdentity ? '' : (code === 'KTCC' ? ktccMemberSummaryFromRow_(r, extra) : (r.affiliation || ''));
    const prefix = policy.numberLabel || (code === 'KTCC' ? '팀번호' : '참가자번호');
    const completedUnitKey = participantEvaluationCompletionUnitKey_(code, number);
    const evaluationCompleted = !!(completedUnitKey && completedOfficialUnits.has(completedUnitKey));
    const performanceOrder = code==='KBC' && currentRound==='본선'
      ? sourceRows.filter(p=>participantScheduleForRound_(p,'본선').day===operatingDay).findIndex(p=>p.id===r.id)+1
      : participantRoundOrder_(r,code,currentRound);
    const assignment = {
      rowIndex: r.id,
      competitionCode: code,
      currentRound,
      number,
      numberLabel: prefix,
      displayMode: policy.mode,
      identityHidden: hideIdentity,
      directInput: !!policy.directInput,
      name: displayName,
      affiliation: displayAff,
      teamName: hideIdentity ? '' : (r.team_name || ''),
      teamNo: r.team_no || '',
      uniqueNo: r.unique_no || '',
      prelimCupNo: r.prelim_cup_no || '',
      mainCupNo: r.main_cup_no || '',
      finalCupNo: r.final_cup_no || '',
      roundCupNo: number || '',
      sampleNo: r.sample_no || '',
      competitionDate,
      operatingDay,
      scheduleTeam,
      performanceOrder: currentRound === '예선' ? '' : performanceOrder,
      evaluationCompleted,
      completedEvaluationScopes:Array.from(completedEvaluationScopes.get(completedUnitKey)||[]),
      evaluationCompletedAt: evaluationCompleted ? completedOfficialUnits.get(completedUnitKey) : '',
      display: code==='KTCC'&&currentRound!=='예선'
        ? (displayName||'팀명 미입력')+(displayAff?' · 팀원 '+displayAff:'')+(evaluationCompleted?' · ✓ 평가완료':'')
        : (currentRound !== '예선' && !hideIdentity && performanceOrder<Number.MAX_SAFE_INTEGER ? ('경연 '+performanceOrder+' · ') : '') + (scheduleLabel ? (scheduleLabel + ' · ') : '') + (scheduleTeam ? (scheduleTeam + ' · ') : '') + (number ? (prefix + ' ' + number) : (prefix + ' 미지정')) + (displayName ? ' · ' + displayName : '') + (displayAff ? (' · ' + (code === 'KTCC' ? '팀원 ' : '') + displayAff) : '') + (hideIdentity ? ' · 블라인드' : '') + (evaluationCompleted ? ' · ✓ 평가완료' : '')
    };
    if (code === 'IKRC' && hideIdentity) {
      return {
        competitionCode:code,
        currentRound,
        number,
        numberLabel:prefix,
        displayMode:policy.mode,
        identityHidden:true,
        directInput:false,
        display:(number ? (prefix + ' ' + number) : (prefix + ' 미지정')) + ' · 블라인드'
      };
    }
    return assignment;
  });
  if(actor?._paperEntry?.replaceExisting)assignments.forEach(item=>{if(item.evaluationCompleted)item.display=String(item.display||'').replace(/\s*·\s*✓?\s*평가완료/g,'')+' · 기존 평가 있음 · 저장 시 교체';item.evaluationCompleted=false;item.completedEvaluationScopes=[];delete item.evaluationCompletedAt;});
  return {
    success: true,
    competitionCode: code,
    currentRound,
    policy:Object.assign({}, policy, {identityHidden:hideIdentity, pendingPrelimAssignments}),
    assignments,
    evaluationCompletionScope: (code === 'KCAC' || code === 'KBC') ? 'currentJudge' : '',
    scheduleScope: code === 'MOB' && !mobManager ? { competitionDate:mobParticipantScopeDate, team:mobActorTeam } : null
  };
}

function ikrcAssignmentFieldForRound_(round) {
  return ikrcStationRoundKeyServer_(round) === '결선' ? 'final_cup_no' : 'prelim_cup_no';
}
// Saved station/cup identity is an administrator-only view. Exact-round lookup
// intentionally has no preliminary fallback and never changes stored scores.
async function getStationCupParticipants(env, codeArg, roundArg, actorArg) {
  const actor = await getActor(env, actorArg);
  if (!hasAdmin(actor)) return {success:false, message:'컵번호별 선수 확인은 관리자만 사용할 수 있습니다.'};
  const code = safeStr(codeArg).toUpperCase();
  const round = safeStr(roundArg);
  if (!['KCR','IKRC'].includes(code) || !['예선','결선'].includes(round)) return {success:false, message:'대회와 라운드를 확인해주세요.'};
  const cfg = await env.DB.prepare('SELECT * FROM competitions WHERE code=?').bind(code).first();
  if (!cfg) return {success:false, message:'대회 설정을 찾을 수 없습니다.'};
  const rows = (await env.DB.prepare('SELECT * FROM participants WHERE competition_code=? ORDER BY id').bind(code).all()).results || [];
  const stations = code === 'KCR' ? kcrStationsForPurposeServer_(cfg, round, 'competition') : ikrcStationsForPurposeServer_(cfg, round, 'competition');
  const normalize = value => safeStr(value).toUpperCase().replace(/\s+/g,'').replace(/^0+(?=\d+$)/,'');
  const byUnit = new Map();
  rows.forEach(row => {
    const unit = normalize(code === 'IKRC' ? ikrcBlindUnitFromRow_(row, round) : participantRoundNumber_(row, code, round));
    if (!unit) return;
    if (!byUnit.has(unit)) byUnit.set(unit, []);
    byUnit.get(unit).push({participantId:Number(row.id),name:row.name || '',affiliation:row.affiliation || ''});
  });
  return {success:true, competitionCode:code, currentRound:round, stations:stations.map(station => {
    const cups = [];
    const numbers = code === 'KCR' ? kcrStationUnitsServer_(station) : ikrcStationNumbersServer_(station);
    for (const n of numbers) {
      const unit = code === 'IKRC' ? `${station.prefix}-${n}` : String(n);
      const participants = byUnit.get(normalize(unit)) || [];
      cups.push({unit,participants,status:participants.length>1?'duplicate':participants.length?'linked':'unassigned'});
    }
    return {id:station.id,label:station.label,prelimDay:station.prelimDay || '',cups};
  })};
}
function ikrcBlindAssignmentsFromRow_(row) {
  const extra = parseJson(row && row.extra_json, {});
  const stored = extra && extra.ikrcBlindAssignments;
  return stored && typeof stored === 'object' && !Array.isArray(stored) ? Object.assign({}, stored) : {};
}
function ikrcParticipantsForRound_(rows, round) {
  if (round === '예선') return rows;
  return rows.filter(row => safeStr(participantRoundNumber_(row, 'IKRC', round)) || safeStr(ikrcBlindAssignmentsFromRow_(row)[round]));
}
function ikrcBlindUnitFromRow_(row, round, allowed) {
  const normalizedRound = normalizeRoundForCompetition_('IKRC', round || '예선');
  const map = ikrcBlindAssignmentsFromRow_(row);
  const stored = safeStr(map[normalizedRound]).toUpperCase().replace(/\s+/g, '');
  if (Object.prototype.hasOwnProperty.call(map, normalizedRound)) return stored && (!allowed || allowed.has(stored)) ? stored : '';
  const legacyField = ikrcAssignmentFieldForRound_(normalizedRound);
  const legacy = safeStr(row && row[legacyField]).toUpperCase().replace(/\s+/g, '');
  return legacy && (!allowed || allowed.has(legacy)) ? legacy : '';
}
function ikrcStationNumbersServer_(station){
  return Array.isArray(station.cupNumbers)?station.cupNumbers:Array.from({length:station.end-station.start+1},(_,index)=>String(station.start+index));
}
function ikrcUnitsForStationsServer_(stations) {
  const rows = [];
  (stations || []).forEach(station => {
    for (const no of ikrcStationNumbersServer_(station)) {
      rows.push({ stationId:station.id, stationLabel:station.label, prefix:station.prefix, unit:`${station.prefix}-${no}` });
    }
  });
  return rows;
}
async function getIkrcBlindAssignments(env, actorArg) {
  const auth = await requireManageActorForCode_(env, actorArg, 'IKRC', 'IKRC 블라인드 배정은 관리자 또는 IKRC 대회팀장만 확인할 수 있습니다.');
  if (!auth.ok) return auth.res;
  const cfg = await readEvaluationCompetition_(env,'IKRC');
  if (!cfg) return { success:false, message:'IKRC 대회 설정을 찾을 수 없습니다.' };
  const round = normalizeRoundForCompetition_('IKRC', cfg.current_round || '예선');
  const field = ikrcAssignmentFieldForRound_(round);
  const stations = ikrcStationsForPurposeServer_(cfg, round, 'competition');
  const units = ikrcUnitsForStationsServer_(stations);
  const allowed = new Set(units.map(item => item.unit));
  const rows = await env.DB.prepare('SELECT * FROM participants WHERE competition_code=? ORDER BY name, id').bind('IKRC').all();
  const participants = ikrcParticipantsForRound_(rows.results || [], round).map(row => {
    const storedMap = ikrcBlindAssignmentsFromRow_(row);
    const storedUnit = safeStr(storedMap[round]).toUpperCase().replace(/\s+/g, '');
    const legacyUnit = safeStr(row[field]).toUpperCase().replace(/\s+/g, '');
    // A numeric final roster number marks eligibility, not a sensory station code.
    const unit = Object.prototype.hasOwnProperty.call(storedMap, round) ? storedUnit : (round !== '예선' && /^\d+$/.test(legacyUnit) ? '' : legacyUnit);
    return {
      participantId:Number(row.id),
      name:row.name || '',
      affiliation:row.affiliation || '',
      currentUnit:unit,
      validUnit:!unit || allowed.has(unit),
      stationId:(units.find(item => item.unit === unit) || {}).stationId || ''
    };
  });
  return {
    success:true,
    competitionCode:'IKRC',
    currentRound:round,
    stations,
    units,
    participants,
    assignedCount:participants.filter(item => item.currentUnit && item.validUnit).length,
    unassignedCount:participants.filter(item => !item.currentUnit || !item.validUnit).length
  };
}
async function saveIkrcStationSettings(env, payload, actorArg) {
  const auth = await requireManageActorForCode_(env, actorArg, 'IKRC', 'IKRC 스테이션 설정 저장은 관리자 또는 IKRC 대회팀장만 가능합니다.');
  if (!auth.ok) return auth.res;
  const cfg = await readEvaluationCompetition_(env,'IKRC');
  if (!cfg) return { success:false, message:'IKRC 대회 설정을 찾을 수 없습니다.' };
  const activeRound = normalizeRoundForCompetition_('IKRC', cfg.current_round || '예선');
  const editRound = safeStr(payload?.editRound);
  if(editRound&&!['예선','결선'].includes(editRound))return {success:false,message:'설정할 라운드를 선택해주세요.'};
  const round = editRound || activeRound;
  const requestedRound = normalizeRoundForCompetition_('IKRC', payload && payload.currentRound || activeRound);
  if (!editRound&&requestedRound !== activeRound) return { success:false, message:'IKRC 진행 라운드가 변경되었습니다. 스테이션 화면을 새로 열어주세요.' };
  const normalized = normalizeIkrcStationListServer_(payload && payload.stations, true);
  if (!normalized.ok) return { success:false, message:normalized.message };

  const currentOptions = parseJson(cfg.option_settings, {});
  const currentRaw = currentOptions.ikrcStations && typeof currentOptions.ikrcStations === 'object' ? currentOptions.ikrcStations : {};
  const roundKey = ikrcStationRoundKeyServer_(round);
  const byRound = Object.assign({}, currentRaw.byRound && typeof currentRaw.byRound === 'object' ? currentRaw.byRound : {});
  byRound[roundKey] = normalized.list;
  const other=roundKey==='예선'?'결선':'예선';
  if(!Array.isArray(byRound[other])||!byRound[other].length)byRound[other]=ikrcStationSettingsServer_(cfg,other);
  const activeStations=byRound[ikrcStationRoundKeyServer_(activeRound)];
  const candidate = Object.assign({}, currentRaw, {
    byRound,
    stations:activeStations,
    station1Prefix:activeStations[0] ? activeStations[0].prefix : 'A',
    station2Prefix:activeStations[1] ? activeStations[1].prefix : 'B'
  });
  const checked = validateIkrcStationOptionSettings_(candidate, activeRound);
  if (!checked.ok) return { success:false, message:checked.message };

  const before = ikrcStationSettingsServer_(cfg, round);
  const savedStations=checked.settings.byRound[roundKey];
  const stationChanged = ikrcStationFingerprintServer_(before) !== ikrcStationFingerprintServer_(savedStations);
  if(editRound&&stationChanged&&(!Array.isArray(payload.previousStations)||
    ikrcStationFingerprintServer_(before)!==ikrcStationFingerprintServer_(payload.previousStations)))
    return {success:false,message:'다른 운영자가 스테이션을 변경했습니다. 운영 정보를 다시 불러와주세요.'};
  const scoreCountRow = await env.DB.prepare('SELECT COUNT(*) AS n FROM scores WHERE competition_code=? AND round=?').bind('IKRC', round).first();
  const preservedScoreCount = Number(scoreCountRow && scoreCountRow.n || 0);
  const field = ikrcAssignmentFieldForRound_(round);
  const participantRows = await env.DB.prepare(`SELECT ${field} AS unit FROM participants WHERE competition_code=?`).bind('IKRC').all();
  const allowedUnits = new Set(ikrcUnitsForStationsServer_(savedStations).map(item => item.unit));
  const invalidAssignmentCount = (participantRows.results || []).filter(row => safeStr(row.unit) && !allowedUnits.has(safeStr(row.unit).toUpperCase().replace(/\s+/g, ''))).length;

  const nextOptions=stationChanged?Object.assign({},currentOptions,{ikrcStations:checked.settings}):currentOptions;
  if (stationChanged) {
    const saved=await env.DB.prepare("UPDATE competitions SET option_settings=?, updated_at=? WHERE code=? AND option_settings IS ? AND current_round IS ? AND (SELECT setting_value FROM system_settings WHERE setting_key='competition_planning_v1:IKRC') IS ?")
      .bind(JSON.stringify(nextOptions), nowIso(), 'IKRC',cfg.option_settings,cfg.stored_round??cfg.current_round,cfg.evaluation_plan??null).run();
    if(saved.meta?.changes!==1)return {success:false,message:'운영 설정이 변경되었습니다. 운영 정보를 다시 불러와주세요.'};
    // 스테이션 범위가 달라지면 이전 범위의 최종확정 기록은 더 이상 유효하지 않다.
    if(round===activeRound)await env.DB.prepare("DELETE FROM sessions WHERE kind='IKRC_STATION_FINALIZATION'").run();
  }
  let message = stationChanged ? `IKRC ${round} 스테이션 설정 저장 완료` : '변경된 IKRC 스테이션 설정이 없습니다.';
  if (stationChanged && preservedScoreCount) message += `. 기존 평가 ${preservedScoreCount}건은 삭제하지 않고 보존했습니다`;
  if (invalidAssignmentCount) message += `. 현재 범위를 벗어난 선수 배정 ${invalidAssignmentCount}명은 미배정으로 표시됩니다`;
  return {
    success:true,
    message,
    currentRound:round,
    stations:savedStations,
    optionSettings:nextOptions,
    stationChanged,
    preservedScoreCount,
    invalidAssignmentCount
  };
}
async function saveIkrcBlindAssignments(env, payload, actorArg) {
  const auth = await requireManageActorForCode_(env, actorArg, 'IKRC', 'IKRC 블라인드 배정 저장은 관리자 또는 IKRC 대회팀장만 가능합니다.');
  if (!auth.ok) return auth.res;
  const cfg = await readEvaluationCompetition_(env,'IKRC');
  if (!cfg) return { success:false, message:'IKRC 대회 설정을 찾을 수 없습니다.' };
  const round = normalizeRoundForCompetition_('IKRC', cfg.current_round || '예선');
  const requestedRound = normalizeRoundForCompetition_('IKRC', payload && payload.currentRound || round);
  if (requestedRound !== round) return { success:false, message:'IKRC 진행 라운드가 변경되었습니다. 블라인드 배정 화면을 새로 열어주세요.' };
  const field = ikrcAssignmentFieldForRound_(round);
  const stations = ikrcStationsForPurposeServer_(cfg, round, 'competition');
  const allowed = new Set(ikrcUnitsForStationsServer_(stations).map(item => item.unit));
  const participantRows = await env.DB.prepare('SELECT * FROM participants WHERE competition_code=? ORDER BY id').bind('IKRC').all();
  const existing = ikrcParticipantsForRound_(participantRows.results || [], round);
  if (!existing.length) return { success:false, message:'등록된 IKRC 선수가 없습니다. 선수 등록 후 블라인드 코드를 배정해주세요.' };
  const incoming = Array.isArray(payload && payload.assignments) ? payload.assignments : [];
  const byId = new Map();
  for (const item of incoming) {
    const participantId = Number(item && item.participantId);
    const unit = safeStr(item && item.unit).toUpperCase().replace(/\s+/g, '');
    if (!participantId || byId.has(participantId)) return { success:false, message:'블라인드 배정에 중복된 선수 정보가 있습니다. 화면을 새로고침해주세요.' };
    if (unit && !allowed.has(unit)) return { success:false, message:`현재 스테이션 범위에 없는 코드입니다: ${unit}` };
    byId.set(participantId, unit);
  }
  const existingIds = new Set(existing.map(row => Number(row.id)));
  if (byId.size !== existing.length || Array.from(byId.keys()).some(id => !existingIds.has(id))) {
    return { success:false, message:'선수 등록 목록이 변경되었습니다. 블라인드 배정 화면을 새로 열어 다시 저장해주세요.' };
  }
  const usedUnits = new Set();
  for (const unit of byId.values()) {
    if (!unit) continue;
    if (usedUnits.has(unit)) return { success:false, message:`동일한 블라인드 코드가 두 선수에게 배정되었습니다: ${unit}` };
    usedUnits.add(unit);
  }
  const changed = existing.filter(row => ikrcBlindUnitFromRow_(row, round, allowed) !== safeStr(byId.get(Number(row.id))).toUpperCase());
  if (changed.length) {
    const scoreCount = await env.DB.prepare('SELECT COUNT(*) AS n FROM scores WHERE competition_code=? AND round=?').bind('IKRC', round).first();
    if (Number(scoreCount && scoreCount.n || 0) > 0) {
      const remapped = changed.filter(row => {
        const oldUnit = ikrcBlindUnitFromRow_(row, round, allowed);
        const newUnit = safeStr(byId.get(Number(row.id))).toUpperCase();
        return oldUnit && oldUnit !== newUnit;
      });
      if (remapped.length) {
        return { success:false, message:`${round} IKRC 평가 기록과 이미 연결된 블라인드코드는 다른 선수로 변경할 수 없습니다. 처음 연결되지 않은 코드만 추가로 연결할 수 있습니다.` };
      }
    }
  }
  const updatedAt = nowIso();
  const statements = changed.map(row => {
    const extra = parseJson(row.extra_json, {});
    const map = ikrcBlindAssignmentsFromRow_(row);
    const nextUnit = byId.get(Number(row.id)) || '';
    map[round] = nextUnit;
    extra.ikrcBlindAssignments = map;
    return env.DB.prepare("UPDATE participants SET extra_json=?, updated_at=? WHERE id=? AND competition_code='IKRC'")
      .bind(JSON.stringify(extra), updatedAt, Number(row.id));
  });
  if (statements.length) await env.DB.batch(statements);
  return {
    success:true,
    message:`IKRC ${round} 블라인드 배정 저장 완료: ${usedUnits.size}명 배정 / ${existing.length - usedUnits.size}명 미배정`,
    assignedCount:usedUnits.size,
    unassignedCount:existing.length - usedUnits.size,
    currentRound:round
  };
}


function expectedHeadersForCompetition(code) {
  const meta = ['제출시간','대회코드','라운드','심사위원명','팀','역할','모드'];
  code = safeStr(code).toUpperCase();
  let data = [];
  if (code === 'KCR') data = [
    '컵번호','프로세스',
    'Flavor(플레이버)','Flavor 강도','Flavor 코멘트','Flavor 자동생성상태','Flavor 스마트태그',
    'Aftertaste(에프터테이스트)','Aftertaste 지속성','Aftertaste 코멘트','Aftertaste 자동생성상태','Aftertaste 스마트태그','Aftertaste 플레이버참조 스마트태그',
    'Acidity(산미)','Acidity 강도','Acidity 코멘트','Acidity 자동생성상태','Acidity 스마트태그',
    'Sweetness(단맛) ×2','Sweetness 강도','Sweetness 코멘트','Sweetness 자동생성상태','Sweetness 스마트태그',
    'Mouthfeel(마우스필)','Mouthfeel 강도','Mouthfeel 코멘트','Mouthfeel 자동생성상태','Mouthfeel 스마트태그',
    'Overall(오버롤)','종합코멘트','총점','실격여부','실격사유','검수상태',
    '정규화점수','공식점수','순위반영점수','정규화메모','종합코멘트 사용여부'
  ];
  else if (code === 'KCAC') data = ['참가자번호','선수명','우유종류','잔용도','우유명','예선 Pattern Completion(패턴 완성도)','예선 Pattern Symmetry & Balance(대칭과 균형)','예선 Surface Quality(표면 품질)','예선 Position & Proportion(위치와 비율)','예선 Pattern Definition(패턴 선명도)','결선 Theme Expression(주제 표현력)','결선 Technical Execution(작업 수행 완성도)','결선 Cleanliness(청결)','결선 Taste Balance(맛의 균형)','결선 Mouthfeel(질감)','결선 Presentation(프레젠테이션)','결선 Surface Quality(표면 품질)','결선 Position & Symmetry(위치와 대칭)','결선 Design Completion(디자인 완성도)','소계','감점','최종점수','가이드URL','종합코멘트','실격여부','실격사유','검수상태','패턴종류','리프수','리프수감점','시간감점','예선 Pattern Completion 스마트태그','예선 Pattern Symmetry & Balance 스마트태그','예선 Surface Quality 스마트태그','예선 Position & Proportion 스마트태그','예선 Pattern Definition 스마트태그','결선 Theme Expression 스마트태그','결선 Technical Execution 스마트태그','결선 Cleanliness 스마트태그','결선 Taste Balance 스마트태그','결선 Mouthfeel 스마트태그','결선 Presentation 스마트태그','결선 Surface Quality 스마트태그','결선 Position & Symmetry 스마트태그','결선 Design Completion 스마트태그','예선영상URL','제출영상URL','영상제출확인','패턴스크린샷개수','미디어불러오기방식','미디어파일명'];
  else if (code === 'KBC') data = ['참가자번호','Service Professionalism(서비스의 전문성)','Espresso Taste & Design(맛과 설계) ×2','Espresso Clean Cup(클린컵)','Espresso Mouthfeel(마우스필)','Espresso Flavor(플레이버)','Espresso Total','Signature Taste & Design(맛과 설계) ×2','Signature Clean Cup(클린컵)','Signature Mouthfeel(마우스필)','Signature Flavor(플레이버)','Signature Total','Machine & Equipment Professionalism(머신 및 기물 운용 전문성)','시간감점','총점','종합코멘트','실격여부','실격사유','검수상태','선수명','경기시간','Service Professionalism 코멘트','Espresso Taste & Design 코멘트','Espresso Clean Cup 코멘트','Espresso Mouthfeel 코멘트','Espresso Flavor 코멘트','Signature Taste & Design 코멘트','Signature Clean Cup 코멘트','Signature Mouthfeel 코멘트','Signature Flavor 코멘트','Machine & Equipment Professionalism 코멘트','Service Professionalism 스마트태그','Espresso Taste & Design 스마트태그','Espresso Clean Cup 스마트태그','Espresso Mouthfeel 스마트태그','Espresso Flavor 스마트태그','Signature Taste & Design 스마트태그','Signature Clean Cup 스마트태그','Signature Mouthfeel 스마트태그','Signature Flavor 스마트태그','Machine & Equipment Professionalism 스마트태그'];
  else if (code === 'MOB') data = ['참가자번호','메뉴','Pre-Service Station(시연 전 작업대)','Service Station(시연 중 작업대)','Post-Service Station(시연 후 작업대)','Sweetness(스윗니스)','Flavor(플레이버)','Balance(균형)','Clean Cup(클린컵)','Mouthfeel(질감)','Professionalism(시연 전문성)','Creative Form & Usability(형태와 용이성)','Creative Flavor(창작 향미)','Creative Balance(균형)','Creative Mouthfeel(질감)','Creative Professionalism(전문성과 독창성)','총점','종합코멘트','실격여부','실격사유','검수상태','Pre-Service Station 코멘트','Service Station 코멘트','Post-Service Station 코멘트','Sweetness 코멘트','Flavor 코멘트','Balance 코멘트','Clean Cup 코멘트','Mouthfeel 코멘트','Professionalism 코멘트','Creative Form & Usability 코멘트','Creative Flavor 코멘트','Creative Balance 코멘트','Creative Mouthfeel 코멘트','Creative Professionalism 코멘트','시간감점','경기시간','선수명','Pre-Service Station 스마트태그','Service Station 스마트태그','Post-Service Station 스마트태그','Sweetness 스마트태그','Flavor 스마트태그','Balance 스마트태그','Clean Cup 스마트태그','Mouthfeel 스마트태그','Professionalism 스마트태그','Creative Form & Usability 스마트태그','Creative Flavor 스마트태그','Creative Balance 스마트태그','Creative Mouthfeel 스마트태그','Creative Professionalism 스마트태그','Signature Technical Pre-Service Station(창작음료 시연 전 작업대)','Signature Technical Service Station(창작음료 시연 중 작업대)','Signature Technical Ingredient Use(부재료 사용의 적절함)','Signature Technical Post-Service Station(창작음료 시연 후 작업대)','Signature Technical Pre-Service Station 코멘트','Signature Technical Service Station 코멘트','Signature Technical Ingredient Use 코멘트','Signature Technical Post-Service Station 코멘트','Signature Technical Pre-Service Station 스마트태그','Signature Technical Service Station 스마트태그','Signature Technical Ingredient Use 스마트태그','Signature Technical Post-Service Station 스마트태그','테크니컬 총점','센서리 총점','창작메뉴 총점','감점 전 합산','감점 적용 후 점수','순위 반영점수','총평가 반영점수'];
  else if (code === 'IKRC') data = ['샘플번호','Flavor(플레이버) ×3','Flavor 강도','Clean Cup(클린컵) ×2','Clean Cup 강도','Sweetness(스윗니스) ×2','Sweetness 강도','Acidity(산미)','Acidity 강도','Mouthfeel(마우스필) ×2','Mouthfeel 강도','종합코멘트','총점','실격여부','검수상태','참가자 번호','선수명','Seed to Cup 가산점','Seed to Cup 메모','최종점수','Flavor 스마트태그','Clean Cup 스마트태그','Sweetness 스마트태그','Acidity 스마트태그','Mouthfeel 스마트태그','실격사유','스테이션ID','스테이션','스테이션코드'];
  else if (code === 'MOC') data = ['참가자번호','평가구분','정답수','가산점','총점','종료시간','서명','실격여부','실격사유','검수상태','Section1 지정국가','Section2 지정국가','Section1 농장','Section1 발효방식','Section2 농장','Section2 발효방식','선수명'];
  else if (code === 'KTCC') data = ['팀번호','팀명','Section1 주제','Section1 선택컵','Section1 정답수','Section2 주제','Section2 선택컵','Section2 정답수','Section3 주제','Section3 선택컵','Section3 정답수','Section3 가산점','총점','종료시간','서명','실격여부','실격사유','검수상태','토너먼트 단계','매치번호','상대팀','진출판정','Section1 전체오답(Y/N)','Section1 전체오답사유','Section1 원기록 정답수','Section2 전체오답(Y/N)','Section2 전체오답사유','Section2 원기록 정답수','Section3 전체오답(Y/N)','Section3 전체오답사유','Section3 원기록 정답수'];
  if (code === 'KCAC' && data.indexOf('점수잠금') < 0) {
    // 기존 KCAC row.data의 위치 매핑을 바꾸지 않도록 새 메타데이터는 반드시 마지막에 추가한다.
    data.push('점수잠금');
  }
  return meta.concat(data);
}
function firstNonEmpty(list) { for (const v of list || []) { const s = safeStr(v); if (s) return s; } return ''; }
function toNumber(v) { if (v === null || v === undefined || v === '') return null; const n = Number(String(v).replace(/[^0-9.\-]/g, '')); return Number.isFinite(n) ? n : null; }
function numberFromKeys(obj, keys) { if (!obj || typeof obj !== 'object') return null; for (const k of keys || []) { if (Object.prototype.hasOwnProperty.call(obj, k)) { const n = toNumber(obj[k]); if (n !== null) return n; } } return null; }

function numberListFromValue_(v) {
  if (v === null || v === undefined || v === '') return [];
  if (Array.isArray(v)) return v.flatMap(numberListFromValue_);
  const raw = String(v);
  const parts = raw.indexOf('\n') >= 0 ? raw.split(/\n+/) : [raw];
  const nums = [];
  parts.forEach(part => {
    const n = toNumber(part);
    if (n !== null) nums.push(n);
  });
  return nums;
}
function numbersFromKeys_(obj, keys) {
  const nums = [];
  if (!obj || typeof obj !== 'object') return nums;
  for (const k of keys || []) {
    if (Object.prototype.hasOwnProperty.call(obj, k)) nums.push(...numberListFromValue_(obj[k]));
  }
  return nums;
}
function sumFromKeys_(obj, keys) {
  const nums = numbersFromKeys_(obj, keys);
  return nums.length ? Math.round(nums.reduce((a,b)=>a+b,0) * 1000) / 1000 : null;
}
function firstNumberFromKeys_(obj, keys) {
  const nums = numbersFromKeys_(obj, keys);
  return nums.length ? nums[0] : null;
}
function maxFromKeys_(obj, keys) {
  const nums = numbersFromKeys_(obj, keys);
  return nums.length ? Math.max(...nums) : null;
}
function roundScoreValue_(v, decimals=3) {
  const n = toNumber(v);
  if (n === null) return null;
  const m = Math.pow(10, decimals);
  return Math.round(n * m) / m;
}
function positivePenaltyValue_(v) {
  const n = toNumber(v);
  if (n === null || !Number.isFinite(n)) return 0;
  return Math.max(0, Math.abs(n));
}
function ikrcSeedBonusFromValue_(v) {
  const n = toNumber(v);
  if (n === null || !Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(3, Math.round(n)));
}
function ikrcSeedBonusFromExtra_(extra) {
  return ikrcSeedBonusFromValue_(firstNumberFromKeys_(extra, ['Seed to Cup 가산점','SeedToCup Bonus','시드투컵 가산점']));
}
function isDisqualifiedValue_(v) {
  const s = safeStr(v).replace(/\s/g, '');
  return v === true || /^(Y|YES|TRUE|1|실격)$/i.test(s);
}

function isExplicitNonDisqualifiedValue_(v) {
  const s = safeStr(v).replace(/\s/g, '');
  return v === false || /^(N|NO|FALSE|0|정상|해제|비실격|없음|공란|-|)$/i.test(s);
}
// Optional original verdicts. Count-only sheets from paper transcription and
// earlier seasons remain valid. Corrections never rewrite the signed O/X record.
function placardError_(code,extra,round){
  const marks=extra['제출 당시 O/X'];
  const error='O/X 판정과 정답수 또는 가산점이 다릅니다. 각 문제를 확인해주세요.';
  const countries=extra['제출 당시 국가 O/X'];
  if(marks==null)return countries==null?'':error; // Older count-only sheets.
  if(typeof marks!=='string')return error;
  const count=text=>text.split('O').length-1;
  if(code==='MOC'){
    if(!/^[OX]{4}$/.test(marks))return error;
    const correct=count(marks),all=correct===4?1:0;
    if(round==='예선'?countries!=null:typeof countries!=='string'||!/^[OX]{2}$/.test(countries))return error;
    const bonus=all+count(countries||'');
    if(correct!==Number(extra['정답수'])||bonus!==Number(extra['가산점'])||correct+bonus!==Number(extra['총점']))return error;
  }else{
    if(countries!=null||!/^[OX-]{6}$/.test(marks))return error;
    for(let s=1;s<=3;s++){
      const pair=marks.slice(2*s-2,2*s),wrong=ktccSectionMarkedWrong_(extra,s);
      if((wrong?pair!=='--':pair.includes('-'))||count(pair)!==Number(extra['Section'+s+' 정답수']))return error;
    }
    // A time disqualification leaves both score columns blank.
    const bonus=marks.endsWith('OO')?2:0;
    if(extra['Section3 가산점']!=null||extra['총점']!=null){
      if(Number(extra['Section3 가산점'])!==bonus||Number(extra['총점'])!==count(marks)+bonus)return error;
    }
  }
  return '';
}
function ktccSectionMarkedWrong_(extra, n) {
  const raw = firstNonEmpty([
    extra && extra['Section' + n + ' 전체오답(Y/N)'],
    extra && extra['Section' + n + ' 전체오답'],
    extra && extra['Section' + n + ' 무효'],
    extra && extra['Section' + n + ' 판정'],
    extra && extra['Section' + n + ' 전체오답사유']
  ]);
  if (!raw || isExplicitNonDisqualifiedValue_(raw)) return false;
  const s = safeStr(raw).replace(/\s/g, '');
  return /^(Y|YES|TRUE|1|O|전체오답|세션전체오답|무효|오답)$/i.test(s) || /전체오답|세션오답|제출개수|구획|이탈|쏟|spill|wrong/i.test(s);
}
function parseExplicitDisqualificationValue_(v) {
  if (isDisqualifiedValue_(v)) return true;
  if (isExplicitNonDisqualifiedValue_(v)) return false;
  return null;
}
function isDisqualificationHeader_(h) {
  const s = safeStr(h).replace(/\s/g, '').toLowerCase();
  return s === '실격여부' || s === 'dq' || s === 'disqualified' || s === '실격';
}
function normalizedReviewStatus_(v) {
  return safeStr(v).replace(/\s/g, '');
}
function finalOfficialEvaluation_(item) {
  if (!item) return false;
  const round=roundName_(item.round || item['라운드'],'');
  return ['본선','결선'].includes(round) && !isCalibrationMode_(item.mode || item['모드']) && !isCalibrationMode_(item.review_status || item.status || item['검수상태']);
}
function returnedEvaluation_(item) {
  return normalizedReviewStatus_(item && (item.review_status || item.status || item['검수상태']))==='반려';
}
async function finalEvaluationRevision_(row) {
  return sha256Hex_(JSON.stringify([row.id,row.review_status,row.payload_json,row.total_score]));
}
function finalSubmissionScope_(code,payload,role) {
  if(code==='KCAC'&&payload?.kcac27)return 'kcac27:'+payload.kcac27.seat;
  const rows=Array.isArray(payload?.rows)?payload.rows:[];
  if(code==='KCAC'){
    const items=rows.map((row,i)=>extractExtraSingleRow_(payload,code,i));
    const sensoryItems=items.filter(kcacIsSensoryItem_);
    const sensoryTypes=[...new Set(sensoryItems.map(kcacFinalItemScope_))];
    const sensoryScope=sensoryTypes.length===1&&/^sensory-/.test(sensoryTypes[0])?sensoryTypes[0]:'sensory';
    const areas=[items.some(kcacIsPatternItem_)?'pattern':'',sensoryItems.length?sensoryScope:''].filter(Boolean);
    if(areas.length)return areas.join('+');
  }
  if(code==='KTCC'){
    const extra=extractExtraSingleRow_(payload,code,0);
    // Hidden legacy match numbers must not allow the same team/stage to be resubmitted.
    return JSON.stringify([safeStr(extra['토너먼트 단계'])]);
  }
  return reviewRoleCategoryServer_(role);
}
function rankingExcludedByReviewStatus_(v) {
  const s = normalizedReviewStatus_(v);
  if (!s) return false;
  return s === '미검수' || s === '반려' || isCalibrationMode_(s);
}
function reviewCompletedStatus_(v) {
  const s = normalizedReviewStatus_(v);
  return s === '검수완료' || s === '수정완료';
}
function ikrcOfficialHeadItem_(code, item) {
  return safeStr(code).toUpperCase() === 'IKRC'
    && item
    && !isCalibrationMode_(item['모드'] || item.mode)
    && isHeadRole_(item['역할'] || item.role || item.judgeRole);
}
function officialReviewCompleted_(code, item) {
  if (returnedEvaluation_(item)) return false;
  if (finalOfficialEvaluation_(item)) return true;
  if (isRegisteredEvaluation_(item)) return !isCalibrationMode_(item.mode || item['모드'] || item.status);
  const normalizedCode = safeStr(code).toUpperCase();
  if (normalizedCode === 'KCR') return !!item && shouldCountItemInRanking_(normalizedCode, item);
  if (normalizedCode === 'IKRC' && item && !isCalibrationMode_(item['모드'] || item.mode)) return true;
  return ikrcOfficialHeadItem_(code, item) || reviewCompletedStatus_(item && (item['검수상태'] || item.status));
}
function isRegisteredEvaluation_(item){
  return !!item&&(item.registeredEvaluation===true||normalizedReviewStatus_(item.review_status||item.status||item['검수상태'])==='평가완료');
}

function valueFromKeysAny_(obj, keys) {
  const n = firstNumberFromKeys_(obj, keys);
  return n === null ? null : n;
}
function valueOrZero_(obj, keys) {
  const n = valueFromKeysAny_(obj, keys);
  return n === null ? 0 : n;
}
function weightedSubtotalFromSpec_(obj, spec) {
  let total = 0, found = false;
  (spec || []).forEach(it => {
    const n = valueFromKeysAny_(obj, it.keys || []);
    if (n !== null) { total += n * (it.weight || 1); found = true; }
  });
  return found ? roundScoreValue_(total) : null;
}
const KBC_ESPRESSO_TOTAL_SPEC_ = [
  { keys:['Espresso Taste & Design(맛과 설계) ×2','Espresso Taste & Design(맛과 설계)','Espresso Taste & Design'], weight:2 },
  { keys:['Espresso Clean Cup(클린컵)','Espresso Clean Cup'], weight:1 },
  { keys:['Espresso Mouthfeel(마우스필)','Espresso Mouthfeel'], weight:1 },
  { keys:['Espresso Flavor(플레이버)','Espresso Flavor'], weight:1 }
];
const KBC_SIGNATURE_TOTAL_SPEC_ = [
  { keys:['Signature Taste & Design(맛과 설계) ×2','Signature Taste & Design(맛과 설계)','Signature Taste & Design'], weight:2 },
  { keys:['Signature Clean Cup(클린컵)','Signature Clean Cup'], weight:1 },
  { keys:['Signature Mouthfeel(마우스필)','Signature Mouthfeel'], weight:1 },
  { keys:['Signature Flavor(플레이버)','Signature Flavor'], weight:1 }
];
const KBC_RATING_SPEC_=[
  {keys:['Service Professionalism(서비스의 전문성)','Presentation & Service(프레젠테이션과 서비스 전문성)','Presentation & Service','프레젠테이션과 서비스 전문성'],weight:1},
  ...[...KBC_ESPRESSO_TOTAL_SPEC_,...KBC_SIGNATURE_TOTAL_SPEC_].map(({keys,weight})=>({keys:[keys[0]],weight})),
  {keys:['Machine & Equipment Professionalism(머신 및 기물 운용 전문성)'],weight:1}
];
function kbcEspressoTotalFromItem_(item) {
  const direct = valueFromKeysAny_(item, ['Espresso Total','에스프레소 합산','에스프레소 총점']);
  if (direct !== null) return roundScoreValue_(direct);
  return weightedSubtotalFromSpec_(item, KBC_ESPRESSO_TOTAL_SPEC_) || 0;
}
function kbcSignatureTotalFromItem_(item) {
  const direct = valueFromKeysAny_(item, ['Signature Total','창작메뉴 합산','창작메뉴 총점']);
  if (direct !== null) return roundScoreValue_(direct);
  return weightedSubtotalFromSpec_(item, KBC_SIGNATURE_TOTAL_SPEC_) || 0;
}
function mobPenaltyValue_(v) {
  return positivePenaltyValue_(v);
}
function mobPenaltyFromExtra_(extra) {
  return mobPenaltyValue_(valueFromKeysAny_(extra, ['시간감점','Time Penalty']));
}
function mobExtraComponents_(extra) {
  extra = extra || {};
  const dqRaw = extra['실격여부'] || extra['DQ'] || extra.disqualified;
  const isDq = isDisqualifiedValue_(dqRaw);
  const rawTech = sumFromKeys_(extra, ['Pre-Service Station(시연 전 작업대)','Service Station(시연 중 작업대)','Signature Technical Ingredient Use(부재료 사용의 적절함)','Post-Service Station(시연 후 작업대)']);
  const rawSensory = sumFromKeys_(extra, ['Sweetness(스윗니스)','Flavor(플레이버)','Balance(균형)','Clean Cup(클린컵)','Mouthfeel(질감)','Professionalism(시연 전문성)']);
  const rawCreative = sumFromKeys_(extra, ['Creative Form & Usability(형태와 용이성)','Creative Flavor(창작 향미)','Creative Balance(균형)','Creative Mouthfeel(질감)','Creative Professionalism(전문성과 독창성)']);
  const tech = rawTech !== null ? rawTech : valueOrZero_(extra, ['테크니컬 총점','테크니컬총점','Technical Total','TechnicalTotal']);
  const sensory = rawSensory !== null ? rawSensory : valueOrZero_(extra, ['센서리 총점','센서리총점','Sensory Total','SensoryTotal']);
  const creative = rawCreative !== null ? rawCreative : valueOrZero_(extra, ['창작메뉴 총점','창작메뉴총점','Creative Total','CreativeTotal']);
  const penalty = mobPenaltyFromExtra_(extra);
  const hasRaw = rawTech !== null || rawSensory !== null || rawCreative !== null || valueFromKeysAny_(extra, ['테크니컬 총점','테크니컬총점','센서리 총점','센서리총점','창작메뉴 총점','창작메뉴총점','시간감점','Time Penalty']) !== null;
  const gross = roundScoreValue_(tech + sensory + creative);
  const penaltyApplied = roundScoreValue_(gross - penalty);
  const official = isDq ? 0 : roundScoreValue_(Math.max(0, penaltyApplied));
  return { hasRaw, isDq, tech:roundScoreValue_(tech), sensory:roundScoreValue_(sensory), creative:roundScoreValue_(creative), penalty, gross, penaltyApplied, official };
}
function writeMobDerivedFields_(target, comp) {
  if (!target || !comp || !comp.hasRaw) return;
  target['테크니컬 총점'] = comp.tech;
  target['센서리 총점'] = comp.sensory;
  target['창작메뉴 총점'] = comp.creative;
  target['감점 전 합산'] = comp.gross;
  target['감점 적용 후 점수'] = comp.penaltyApplied;
  target['순위 반영점수'] = comp.official;
  target['총평가 반영점수'] = comp.official;
}
function mobOfficialTotalFromExtra_(extra) {
  const direct = valueFromKeysAny_(extra, ['총평가 반영점수','총평가반영점수','Official Total']);
  const comp = mobExtraComponents_(extra);
  if (comp.isDq) return 0;
  if (comp.hasRaw) return comp.official;
  return direct === null ? null : roundScoreValue_(Math.max(0, direct));
}
const KCAC_QUAL_TOTAL_SPEC_ = [
  { keys:['예선 Pattern Completion(패턴 완성도)','Pattern Completion(패턴 완성도)'], weight:4 },
  { keys:['예선 Pattern Symmetry & Balance(대칭과 균형)','Pattern Symmetry & Balance(대칭과 균형)','예선 Pattern Balance(패턴 균형)','Pattern Balance(패턴 균형)'], weight:2 },
  { keys:['예선 Surface Quality(표면 품질)','Surface Quality(표면 품질)'], weight:1 },
  { keys:['예선 Position & Proportion(위치와 비율)','Position & Proportion(위치와 비율)'], weight:1 },
  { keys:['예선 Pattern Definition(패턴 선명도)','Pattern Definition(패턴 선명도)'], weight:2 }
];
const KCAC_FINAL_PATTERN_SPEC_ = [
  { keys:['결선 Theme Expression(주제 표현력)','Theme Expression(주제 표현력)'], weight:2 },
  { keys:['결선 Design Completion(디자인 완성도)','Design Completion(디자인 완성도)'], weight:4 },
  { keys:['결선 Surface Quality(표면 품질)','Surface Quality(표면 품질)'], weight:1 },
  { keys:['결선 Position & Symmetry(위치와 대칭)','Position & Symmetry(위치와 대칭)'], weight:1 },
  { keys:['결선 Technical Execution(작업 수행 완성도)','Technical Execution(작업 수행 완성도)'], weight:2 },
  { keys:['결선 Cleanliness(청결)','Cleanliness(청결)'], weight:2 }
];
const KCAC_FINAL_SENSORY_SPEC_ = [
  { keys:['결선 Taste Balance(맛의 균형)','Taste Balance(맛의 균형)'], weight:2 },
  { keys:['결선 Mouthfeel(질감)','Mouthfeel(질감)','Mouthfeel(질감과 촉감)'], weight:1 },
  { keys:['결선 Presentation(프레젠테이션)','Presentation(프레젠테이션)'], weight:1 }
];
const KCAC_QUAL_COMPLETION_TIE_SPEC_ = KCAC_QUAL_TOTAL_SPEC_.slice(0, 1);
const KCAC_QUAL_BALANCE_TIE_SPEC_ = KCAC_QUAL_TOTAL_SPEC_.slice(1, 2);
const KCAC_FINAL_PATTERN_COMPLETION_TIE_SPEC_ = KCAC_FINAL_PATTERN_SPEC_.slice(1, 2);
const KCAC_FINAL_SENSORY_TIE_SPEC_ = KCAC_FINAL_SENSORY_SPEC_.slice(0, 2);
const KCAC_FINAL_PRESENTATION_TIE_SPEC_ = KCAC_FINAL_SENSORY_SPEC_.slice(2, 3);
function kcacSubtotalFromRaw_(extra) {
  const purpose = safeStr(extra && (extra['잔용도'] || extra['컵용도'] || extra['평가용도'] || extra['우유종류'] || extra['우유명'] || extra.purpose || ''));
  const hasFinalPattern = itemHasAnyScore_(extra, ['결선 Theme Expression(주제 표현력)','결선 Design Completion(디자인 완성도)','결선 Technical Execution(작업 수행 완성도)','결선 Cleanliness(청결)']);
  const hasFinalSensory = itemHasAnyScore_(extra, ['결선 Taste Balance(맛의 균형)','결선 Mouthfeel(질감)','결선 Presentation(프레젠테이션)']);
  if (itemHasAnyScore_(extra, ['예선 Pattern Completion(패턴 완성도)','예선 Pattern Symmetry & Balance(대칭과 균형)','예선 Pattern Definition(패턴 선명도)'])) return weightedSubtotalFromSpec_(extra, KCAC_QUAL_TOTAL_SPEC_);
  if (hasFinalPattern || (!/예선|qual|prelim/i.test(purpose) && /창작패턴|패턴평가|pattern/i.test(purpose))) return weightedSubtotalFromSpec_(extra, KCAC_FINAL_PATTERN_SPEC_);
  if (hasFinalSensory || /센서리|sensory/i.test(purpose)) return weightedSubtotalFromSpec_(extra, KCAC_FINAL_SENSORY_SPEC_);
  return weightedSubtotalFromSpec_(extra, KCAC_QUAL_TOTAL_SPEC_);
}
function singleRowExtra_(payload, code, rowIndex=0) {
  const rows = Array.isArray(payload && payload.rows) ? payload.rows : [];
  const row = rows[rowIndex] || rows[0] || {};
  // A legacy IKRC submission may contain several cups. Per-cup values must
  // outrank a stale submission-wide snapshot during correction and ranking.
  if (safeStr(code).toUpperCase() === 'IKRC' && rows.length > 1) return extractExtraSingleRow_(payload, code, rowIndex);
  return extractExtra(Object.assign({}, payload || {}, { rows: [row] }), code, 0);
}
function canonicalScoreForPayload_(code, payload, rowIndex=0, preparedExtra=null) {
  code = safeStr(code || (payload && (payload.competitionCode || payload.code || payload.compCode || payload.competition))).toUpperCase();
  payload = payload || {};
  const rows = Array.isArray(payload.rows) ? payload.rows : [];
  const extra = preparedExtra || singleRowExtra_(payload, code, rowIndex);
  const payloadDq = isDisqualifiedValue_(payload.disqualified) || isDisqualifiedValue_(payload.dq) || isDisqualifiedValue_(payload.disqualifiedYn) || isDisqualifiedValue_(extra['실격여부']) || isDisqualifiedValue_(extra['DQ']) || isDisqualifiedValue_(extra.disqualified);
  if (payloadDq) return 0;
  const fallback = () => {
    const direct = toNumber(payload.totalScore ?? payload.total ?? payload.finalScore ?? payload.subtotalScore ?? payload.subtotal);
    if (direct !== null) return roundScoreValue_(direct);
    const n = firstNumberFromKeys_(extra, ['최종점수','총점','Total Score','Total','totalScore','finalScore','subtotalScore','subtotal']);
    return n === null ? null : roundScoreValue_(n);
  };

  if (code === 'KCR') {
    const flavor = firstNumberFromKeys_(extra, ['Flavor(플레이버)','Flavor']);
    const after = firstNumberFromKeys_(extra, ['Aftertaste(에프터테이스트)','Aftertaste(애프터테이스트)','Aftertaste']);
    const acidity = firstNumberFromKeys_(extra, ['Acidity(산미)','Acidity']);
    const sweet = firstNumberFromKeys_(extra, ['Sweetness(단맛) ×2','Sweetness(스윗니스) ×2','Sweetness(스윗니스)','Sweetness']);
    const mouthfeel = firstNumberFromKeys_(extra, ['Mouthfeel(마우스필)','Mouthfeel']);
    const overall = firstNumberFromKeys_(extra, ['Overall(오버롤)','Overall(주관적 종합평가)','Overall']);
    if ([flavor, after, acidity, sweet, mouthfeel, overall].every(v => v !== null)) return roundScoreValue_(flavor + after + acidity + (sweet * 2) + mouthfeel + overall);
    return fallback();
  }
  if (code === 'IKRC') {
    const ikrcRound = roundName_(firstNonEmpty([payload.round, payload.currentRound, payload.roundName, extra['라운드']]), '');
    const isFinalRound = ikrcRound === '결선';
    const flavor = firstNumberFromKeys_(extra, ['Flavor(플레이버) ×3','Flavor(플레이버)','Flavor']);
    const clean = firstNumberFromKeys_(extra, ['Clean Cup(클린컵) ×2','Clean Cup(클린컵)','Clean Cup']);
    const sweet = firstNumberFromKeys_(extra, ['Sweetness(스윗니스) ×2','Sweetness(스윗니스)','Sweetness']);
    const acidity = firstNumberFromKeys_(extra, ['Acidity(산미)','Acidity']);
    const mouth = firstNumberFromKeys_(extra, ['Mouthfeel(마우스필) ×2','Mouthfeel(마우스필)','Mouthfeel']);
    if ([flavor, clean, sweet, acidity, mouth].every(v => v !== null)) {
      const seed = isFinalRound ? ikrcSeedBonusFromExtra_(extra) : 0;
      return roundScoreValue_((flavor * 3) + (clean * 2) + (sweet * 2) + acidity + (mouth * 2) + seed);
    }
    const final = firstNumberFromKeys_(extra, ['최종점수','Final Score']);
    if (final !== null) return roundScoreValue_(isFinalRound ? final : Math.min(final, 100));
    return fallback();
  }
  if (code === 'KBC') {
    // All zero ratings are different from a legacy sheet containing only a total.
    let scored=false,gross=0;
    for(const {keys,weight} of KBC_RATING_SPEC_){
      const n=firstNumberFromKeys_(extra,keys);
      if(n===null)continue;
      scored=true;
      gross+=n*weight;
    }
    if (scored || firstNumberFromKeys_(extra,['시간감점'])!==null) {
      const penalty = positivePenaltyValue_(firstNumberFromKeys_(extra, ['시간감점','Time Penalty']));
      return roundScoreValue_(Math.max(0,gross-penalty));
    }
    return fallback();
  }
  if (code === 'MOB') {
    const mobComp = mobExtraComponents_(extra);
    // 개별 MOB 심사행의 총점은 역할별 평가항목 합계입니다.
    // 시간감점은 순위 집계에서 센서리·테크니컬 합산 후 참가자당 한 번만 적용합니다.
    if (mobComp.hasRaw) return mobComp.isDq ? 0 : mobComp.gross;
    const mob = mobOfficialTotalFromExtra_(extra);
    return mob === null ? fallback() : mob;
  }
  if (code === 'KCAC') {
    const payloadRows = rows.length ? rows : [{}];
    let total = 0, found = false;
    payloadRows.forEach((row, idx) => {
      const e = singleRowExtra_(Object.assign({}, payload, { rows: [row] }), code, 0);
      const fin = kcacRowTotalFromExtra_(e);
      if (fin !== null && fin !== undefined) { total += fin; found = true; }
    });
    return found ? roundScoreValue_(total) : fallback();
  }
  if (code === 'MOC') {
    const correct = firstNumberFromKeys_(extra, ['정답수','Correct Count']);
    const bonus = firstNumberFromKeys_(extra, ['가산점','Bonus']) || 0;
    if (correct !== null) return roundScoreValue_(correct + bonus);
    return fallback();
  }
  if (code === 'KTCC') {
    const rawS1 = firstNumberFromKeys_(extra, ['Section1 정답수']) || 0;
    const rawS2 = firstNumberFromKeys_(extra, ['Section2 정답수']) || 0;
    const rawS3 = firstNumberFromKeys_(extra, ['Section3 정답수']) || 0;
    const s1Wrong = ktccSectionMarkedWrong_(extra, 1);
    const s2Wrong = ktccSectionMarkedWrong_(extra, 2);
    const s3Wrong = ktccSectionMarkedWrong_(extra, 3);
    const s1 = s1Wrong ? 0 : rawS1;
    const s2 = s2Wrong ? 0 : rawS2;
    const s3 = s3Wrong ? 0 : rawS3;
    const bonus = (!s3Wrong && Number(s3) === 2) ? 2 : 0;
    const hasKtcc = [rawS1,rawS2,rawS3,bonus].some(v => v > 0) || s1Wrong || s2Wrong || s3Wrong || firstNumberFromKeys_(extra, ['총점']) !== null;
    if (hasKtcc) return roundScoreValue_(s1 + s2 + s3 + bonus);
    return fallback();
  }
  return fallback();
}
function dataHeadersForCompetition_(code) { return expectedHeadersForCompetition(code).slice(7); }
function mergePublicValue_(oldVal, newVal) {
  const oldS = safeStr(oldVal), newS = safeStr(newVal);
  if (!newS) return oldVal;
  if (!oldS) return newVal;
  if (oldS === newS) return oldVal;
  return oldS + '\n' + newS;
}
function mapRowDataToHeaders_(payload, code, row) {
  const out = {};
  const data = Array.isArray(row && row.data) ? row.data : [];
  const headers = dataHeadersForCompetition_(code || (payload && (payload.competitionCode || payload.code || payload.compCode)) || '');
  data.forEach((v, i) => {
    const h = headers[i];
    if (!h || v === undefined || v === null || safeStr(v) === '') return;
    out[h] = v;
  });
  return out;
}
function extractExtra(payload, code='', rowIndex=0) {
  payload = payload || {};
  code = safeStr(code || payload.competitionCode || payload.code || payload.compCode || payload.competition).toUpperCase();
  const payloadRows = Array.isArray(payload.rows) ? payload.rows : [];
  const rowsToUse = (code === 'KCAC' && payloadRows.length > 1 && rowIndex === 0)
    ? payloadRows
    : [payloadRows[rowIndex] || payloadRows[0] || {}];
  const out = {};
  const putMerged = (k, v) => { if (safeStr(v) !== '') out[k] = mergePublicValue_(out[k], v); };
  const putOverride = (k, v) => { if (safeStr(v) !== '') out[k] = v; };
  rowsToUse.forEach(row => {
    const mapped = mapRowDataToHeaders_(payload, code, row);
    Object.keys(mapped).forEach(k => { putMerged(k, mapped[k]); });
    const rowExtra = row && row.extraFields && typeof row.extraFields === 'object' ? row.extraFields : {};
    // 검수/수정 화면에서 저장된 extraFields는 원본 data보다 최신값이다.
    // 같은 헤더를 원본값과 합쳐서 `기존\n수정` 형태로 만들면 총점 재계산이 기존값을 읽는 치명적 문제가 생기므로 최신값으로 덮어쓴다.
    Object.keys(rowExtra).forEach(k => { Object.prototype.hasOwnProperty.call(mapped, k) ? putOverride(k, rowExtra[k]) : putMerged(k, rowExtra[k]); });
  });
  const globalExtra = payload.extraFields && typeof payload.extraFields === 'object' ? payload.extraFields : {};
  // 전역 extraFields 역시 검수 수정값일 수 있으므로 기존값보다 우선한다.
  Object.keys(globalExtra).forEach(k => { putOverride(k, globalExtra[k]); });
  return out;
}

function parseReviewRowRef_(rowIndex) {
  const s = safeStr(rowIndex);
  const m = s.match(/^(\d+)(?::|#|\.)(\d+)$/);
  if (m) return { id: Number(m[1]), payloadRowIndex: Number(m[2]) || 0, isVirtual: true };
  return { id: Number(rowIndex), payloadRowIndex: 0, isVirtual: false };
}

function extractExtraSingleRow_(payload, code='', rowIndex=0) {
  payload = payload || {};
  code = safeStr(code || payload.competitionCode || payload.code || payload.compCode || payload.competition).toUpperCase();
  const payloadRows = Array.isArray(payload.rows) ? payload.rows : [];
  const row = payloadRows[rowIndex] || payloadRows[0] || {};
  const out = {};
  const put = (k, v) => { if (safeStr(v) !== '') out[k] = v; };
  const mapped = mapRowDataToHeaders_(payload, code, row);
  Object.keys(mapped).forEach(k => put(k, mapped[k]));
  const rowExtra = row && row.extraFields && typeof row.extraFields === 'object' ? row.extraFields : {};
  Object.keys(rowExtra).forEach(k => put(k, rowExtra[k]));
  const globalExtra = payload.extraFields && typeof payload.extraFields === 'object' ? payload.extraFields : {};
  // 기존 버전에서 전역 extraFields에 저장된 값은 호환 목적으로만 보충합니다.
  // KCAC처럼 여러 잔이 하나의 제출 payload에 들어간 경우, 전역값이 각 잔 값을 덮어쓰면
  // 검수 화면에서 한 잔의 평가값이 다른 잔에 섞이는 문제가 생기므로 비어 있을 때만 채웁니다.
  Object.keys(globalExtra).forEach(k => { if (!Object.prototype.hasOwnProperty.call(out, k) || safeStr(out[k]) === '') put(k, globalExtra[k]); });
  return out;
}

function kcacRowTotalFromExtra_(extra) {
  extra = extra || {};
  if(extra['심사기준']==='KCAC 2027')return toNumber(extra['소계']);
  const subDirect = firstNumberFromKeys_(extra, ['소계','Subtotal']);
  const subRaw = subDirect !== null ? subDirect : kcacSubtotalFromRaw_(extra);
  const leaf = positivePenaltyValue_(firstNumberFromKeys_(extra, ['리프수감점','리프 수 감점','Leaf Penalty']));
  const rawTimePenalty = firstNumberFromKeys_(extra, ['시간감점','시간 초과 감점','Time Penalty']);
  const time = rawTimePenalty !== null && Math.abs(Number(rawTimePenalty)) >= 999 ? 999 : positivePenaltyValue_(rawTimePenalty);
  const genericPenaltyRaw = firstNumberFromKeys_(extra, ['감점','Penalty']);
  const genericPenalty = genericPenaltyRaw !== null && Math.abs(Number(genericPenaltyRaw)) >= 999 ? 999 : positivePenaltyValue_(genericPenaltyRaw);
  const hasSplitPenalty = firstNumberFromKeys_(extra, ['리프수감점','리프 수 감점','Leaf Penalty']) !== null || firstNumberFromKeys_(extra, ['시간감점','시간 초과 감점','Time Penalty']) !== null;
  const penalty = hasSplitPenalty ? (time >= 999 ? 999 : leaf + time) : (genericPenalty || 0);
  if (subRaw !== null && subRaw !== undefined) return penalty >= 999 ? 0 : roundScoreValue_(Math.max(0, subRaw - penalty));
  const fin = firstNumberFromKeys_(extra, ['최종점수','총점','Total Score','Total']);
  return fin === null ? null : roundScoreValue_(fin);
}

function mergeHeaders(code, rows, preparedRows=null) {
  const seen = new Set(); const out = [];
  function add(h){ h = safeStr(h); if (h && !seen.has(h)) { seen.add(h); out.push(h); } }
  expectedHeadersForCompetition(code).forEach(add);
  (rows || []).forEach(r => {
    const prepared = preparedRows && preparedRows.get(r.id);
    const p = prepared ? prepared.payload : parseJson(r.payload_json, {});
    const payloadRows = Array.isArray(p.rows) ? p.rows : [{}];
    payloadRows.forEach((_, idx) => Object.keys(prepared && idx === 0 ? prepared.extra : extractExtra(p, code, idx)).forEach(add));
  });
  return out;
}
function rowToReviewItem(r, code, headers, fallbackRound, payloadRowIndex=0, prepared=null) {
  const payload = prepared ? prepared.payload : parseJson(r.payload_json, {});
  const payloadRows = Array.isArray(payload.rows) ? payload.rows : [];
  const targetRow = payloadRows[payloadRowIndex] || payloadRows[0] || {};
  const data = Array.isArray(targetRow.data) ? targetRow.data : [];
  const normalizedCode = safeStr(code).toUpperCase();
  // IKRC review edits are saved on the individual row. Older payloads may also
  // retain a stale top-level extraFields snapshot, which some debrief clients
  // read from item.payload. Always expose the row-level values as authoritative.
  if (normalizedCode === 'IKRC' && targetRow.extraFields && typeof targetRow.extraFields === 'object') {
    payload.extraFields = Object.assign({},
      payload.extraFields && typeof payload.extraFields === 'object' ? payload.extraFields : {},
      targetRow.extraFields
    );
  }
  const isVirtualMulti = (normalizedCode === 'KCAC' || normalizedCode === 'IKRC') && payloadRows.length > 1;
  const isKcacMulti = normalizedCode === 'KCAC' && payloadRows.length > 1;
  const extra = prepared ? prepared.extra : (isVirtualMulti ? extractExtraSingleRow_(payload, code, payloadRowIndex) : extractExtra(payload, code, 0));
  const payloadUnit = firstNonEmpty([extra['참가자번호'], extra['참가자 번호'], extra['선수번호'], extra['선수 번호'], extra['컵번호'], extra['Cup No'], extra['샘플번호'], extra['팀번호'], extra['팀 번호'], data[0], payload.unit, payload.cupNo, payload.participantNo, payload.teamNo]);
  const unit = normalizedCode === 'IKRC' && isVirtualMulti ? firstNonEmpty([payloadUnit, r.unit]) : firstNonEmpty([r.unit, payloadUnit]);
  const round = firstNonEmpty([r.round, payload.round, payload.currentRound, extra['라운드'], fallbackRound]);
  const participantName = firstNonEmpty([r.participant_name, extra['선수명'], extra['참가자명'], extra['이름'], extra['팀명'], payload.participantName, payload.playerName, payload.teamName]);
  const computedTotal = isKcacMulti ? kcacRowTotalFromExtra_(extra) : canonicalScoreForPayload_(code, payload, isVirtualMulti ? payloadRowIndex : 0, prepared ? extra : null);
  let totalScore = computedTotal !== null && computedTotal !== undefined ? computedTotal : (r.total_score === null || r.total_score === undefined ? firstNonEmpty([extra['총점'], extra['최종점수'], extra['Total'], extra['Total Score']]) : Number(r.total_score));
  if (r.disqualified || isDisqualifiedValue_(extra['실격여부']) || isDisqualifiedValue_(extra['DQ']) || isDisqualifiedValue_(extra.disqualified)) totalScore = 0;
  const item = Object.assign({}, extra);
  if(payload.officialRegistration===1)item.registeredEvaluation=true;
  if (normalizedCode === 'KCAC' && payload.overallCommentMode === 'combined' && safeStr(payload.overallComment)) {
    item['종합코멘트'] = safeStr(payload.overallComment);
  }
  item.rowIndex = isVirtualMulti ? (String(r.id) + ':' + String(payloadRowIndex)) : r.id;
  if(payload.paperEntryAudit)item.managerPaperFinal=true;
  item.scoreRowId = r.id;
  if (normalizedCode === 'IKRC') {
    if (r.ikrcPanelOperatorId) item.ikrcPanelOperatorId = r.ikrcPanelOperatorId;
    if (r.ikrcRankingExcluded) item.ikrcRankingExcluded = true;
  }
  item.payloadRowIndex = payloadRowIndex;
  item._scoreId = r.id;
  item._payloadRowIndex = payloadRowIndex;
  item['제출시간'] = r.submitted_at || ''; item['대회코드'] = r.competition_code || code; item['라운드'] = round; item['심사위원명'] = r.judge_name || payload.judgeName || ''; item['팀'] = r.team || payload.team || payload.teamGroup || ''; item['역할'] = r.role || payload.judgeRole || payload.role || ''; item['모드'] = r.mode || payload.mode || '';
  if (normalizedCode === 'IKRC' || normalizedCode === 'KCR') {
    if (!item['스테이션ID']) item['스테이션ID'] = payload.stationId || '';
    if (!item['스테이션']) item['스테이션'] = payload.stationLabel || '';
    if (!item['스테이션코드']) item['스테이션코드'] = payload.stationPrefix || '';
    if (normalizedCode === 'KCR' && !item['프로세스']) item['프로세스'] = payload.stationProcess || '';
  }
  if (!item['참가자번호']) item['참가자번호'] = unit; if (!item['참가자 번호']) item['참가자 번호'] = unit; if (!item['컵번호']) item['컵번호'] = unit; if (!item['샘플번호']) item['샘플번호'] = unit; if (!item['팀번호']) item['팀번호'] = unit;
  if (!item['선수명']) item['선수명'] = participantName; if (!item['참가자명']) item['참가자명'] = participantName; if (!item['팀명'] && code === 'KTCC') item['팀명'] = participantName;
  item['총점'] = totalScore; item['최종점수'] = totalScore; item['실격여부'] = r.disqualified ? 'Y' : (item['실격여부'] || ''); item['실격사유'] = r.disqualification_reason || item['실격사유'] || ''; item['검수상태'] = r.review_status || item['검수상태'] || '미검수';
  // MOB 과거/검수 수정 데이터 호환: 시간감점은 화면·검수·최종디브리핑에서 항상 양수 감점값으로 표시한다.
  // 예전 데이터에 -6처럼 저장된 경우에도 점수가 가산되는 것처럼 보이지 않게 6으로 정규화한다.
  if (safeStr(code).toUpperCase() === 'MOB' && item['시간감점'] !== undefined && item['시간감점'] !== null && safeStr(item['시간감점']) !== '') {
    item['시간감점'] = positivePenaltyValue_(item['시간감점']);
  }
  if (safeStr(code).toUpperCase() === 'MOB') {
    const mobComp = mobExtraComponents_(item);
    if (mobComp.hasRaw) {
      writeMobDerivedFields_(item, mobComp);
    }
  }
  item.status = item['검수상태']; item.submittedAt = item['제출시간']; item.timestamp = item['제출시간']; item.competitionCode = item['대회코드']; item.round = item['라운드']; item.judgeName = item['심사위원명']; item.team = item['팀']; item.role = item['역할']; item.mode = item['모드']; item.unit = unit; item.participantName = participantName; item.totalScore = totalScore; item.disqualified = !!r.disqualified; item.disqualificationReason = item['실격사유']; item.payload = payload;
  const categoryInfo = scoreBackupCategoryForItem_(code, item);
  item['검수구분'] = categoryInfo.category;
  item.evaluationCategory = categoryInfo.category;
  item.evaluationCategoryReason = categoryInfo.reason || '';
  const sigData = r.signature_data || payload.signatureBase64 || payload.signatureData || payload.signature || '';
  item.signatureData = sigData; item['서명저장'] = sigData ? 'Y' : '';
  const mediaSummary = mediaSummaryForPayload_(payload);
  item.mediaCount = mediaSummary.count; item['이미지저장'] = mediaSummary.count ? 'Y' : ''; item['이미지개수'] = mediaSummary.count || '';
  item.values = (headers || []).map((h, idx) => { const v = item[h] === undefined || item[h] === null ? '' : item[h]; item['_col' + idx] = v; return v; }); return item;
}

function rowToReviewItems_(r, code, headers, fallbackRound) {
  // KCR stores one cup per score row; do not parse its full payload twice.
  if (safeStr(code).toUpperCase() === 'KCR') return [rowToReviewItem(r, code, headers, fallbackRound, 0)];
  const payload = parseJson(r.payload_json, {});
  const payloadRows = Array.isArray(payload.rows) ? payload.rows : [];
  if ((safeStr(code).toUpperCase() === 'KCAC' || safeStr(code).toUpperCase() === 'IKRC') && payloadRows.length > 1) {
    return payloadRows.map((_, idx) => rowToReviewItem(r, code, headers, fallbackRound, idx));
  }
  return [rowToReviewItem(r, code, headers, fallbackRound, 0)];
}

function latestIkrcReviewItems_(items) {
  const seen = new Set();
  const list = [];
  let supersededCount = 0;
  (items || []).forEach(item => {
    const category = safeStr(item.evaluationCategory || item['평가구분'] || (isCalibrationMode_(item.mode || item['모드']) ? '켈리브레이션' : '실제평가'));
    const key = [
      safeStr(item.round || item['라운드']).toLowerCase(),
      itemJudgeIdentityKey_(item),
      safeStr(item.role || item['역할']).replace(/\s+/g, '').toLowerCase(),
      safeStr(item.unit || item['샘플번호'] || item['컵번호']).replace(/\s+/g, '').toUpperCase(),
      ikrcItemStationEvidenceTokens_(item).sort().join(','),
      category.replace(/\s+/g, '').toLowerCase()
    ].join('|');
    if (seen.has(key)) {
      supersededCount++;
      return;
    }
    seen.add(key);
    list.push(item);
  });
  return { list, supersededCount };
}

function ikrcReviewTeamMatches_(targetTeam, candidateTeam) {
  const target = safeStr(targetTeam);
  const candidate = safeStr(candidateTeam);
  if (!target || !candidate) return !target && !candidate;
  return mobTeamMatchesServer_(target, candidate);
}
function reviewPopulationStats_(values) {
  const nums = (values || []).map(Number).filter(Number.isFinite);
  if (!nums.length) return { avg:0, stddev:0, count:0 };
  const avg = nums.reduce((sum, value) => sum + value, 0) / nums.length;
  const variance = nums.reduce((sum, value) => sum + Math.pow(value - avg, 2), 0) / nums.length;
  return {
    avg: Math.round(avg * 10000) / 10000,
    stddev: Math.round(Math.sqrt(variance) * 10000) / 10000,
    count: nums.length
  };
}
function ikrcOfficialReviewComparison_(targetItem, officialItems) {
  if (!targetItem) return null;
  const targetRound = safeStr(targetItem.round || targetItem['라운드']).replace(/\s+/g, '').toLowerCase();
  const targetUnit = ikrcSampleNoFromItem_(targetItem).replace(/\s+/g, '').toUpperCase();
  const targetStation = ikrcReviewStationLabel_(targetItem);
  if (!targetUnit) return null;
  const peers = latestOfficialJudgeRows_((officialItems || []).filter(item => {
    if (!item || isCalibrationMode_(item.mode || item['모드'])) return false;
    const itemRound = safeStr(item.round || item['라운드']).replace(/\s+/g, '').toLowerCase();
    const itemUnit = ikrcSampleNoFromItem_(item).replace(/\s+/g, '').toUpperCase();
    return itemUnit === targetUnit && itemRound === targetRound && ikrcReviewStationMatches_(targetItem, item);
  }));
  if (!peers.length) return null;
  const targetJudgeKey = itemJudgeIdentityKey_(targetItem);
  const targetRole = safeStr(targetItem.role || targetItem['역할']).replace(/\s+/g, '').toLowerCase();
  const scoreRows = peers.map(item => {
    const score = ikrcScoreObjectFromItem_(item);
    return {
      judgeName: score.judgeName || '심사위원',
      role: score.role || '',
      team: score.team || '',
      total: score.total,
      flavor: score.flavor,
      cleanCup: score.cleanCup,
      sweetness: score.sweetness,
      acidity: score.acidity,
      mouthfeel: score.mouthfeel,
      comment: score.comment || '',
      isCurrentJudge: itemJudgeIdentityKey_(item) === targetJudgeKey && safeStr(item.role || item['역할']).replace(/\s+/g, '').toLowerCase() === targetRole,
      isHead: isHeadRole_(score.role)
    };
  });
  const totalStats = reviewPopulationStats_(scoreRows.map(row => row.total));
  const metricSpecs = [
    ['flavor', 'Flavor(플레이버)'],
    ['cleanCup', 'Clean Cup(클린컵)'],
    ['sweetness', 'Sweetness(스윗니스)'],
    ['acidity', 'Acidity(산미)'],
    ['mouthfeel', 'Mouthfeel(마우스필)']
  ];
  const metrics = metricSpecs.map(([key, label]) => {
    const stat = reviewPopulationStats_(scoreRows.map(row => row[key]));
    return { key, label, avg:stat.avg, stddev:stat.stddev, count:stat.count };
  });
  return {
    competitionCode:'IKRC',
    purpose:'official-review',
    scope:'station',
    station:targetStation,
    team:targetStation,
    round:safeStr(targetItem.round || targetItem['라운드']),
    sampleNo:ikrcSampleNoFromItem_(targetItem),
    judgeCount:scoreRows.length,
    headCount:scoreRows.filter(row => row.isHead).length,
    totalAvg:totalStats.avg,
    totalStddev:totalStats.stddev,
    metrics,
    judges:scoreRows
  };
}

function kcrCalibrationReviewComparison_(targetItem, calibrationItems) {
  return kcrStationReviewComparison_(targetItem, calibrationItems, true);
}
function kcrComparisonBucketKey_(item) {
  return JSON.stringify([
    safeStr(item.round || item['라운드']).replace(/\s+/g, '').toLowerCase(),
    safeStr(item.unit || item['컵번호'] || item['참가자번호']).replace(/\s+/g, '').toUpperCase()
  ]);
}
function indexKcrComparisonItems_(items) {
  // Request-local only: never cache scores across edits, actors or competitions.
  // Keep station/process/role checks in the existing comparison function.
  const index = new Map();
  for (const item of items || []) {
    if (!item) continue;
    const key = kcrComparisonBucketKey_(item);
    if (!index.has(key)) index.set(key, []);
    index.get(key).push(item);
  }
  return index;
}
function kcrStationReviewComparison_(targetItem, items, calibration) {
  if (!targetItem) return null;
  const targetRound = safeStr(targetItem.round || targetItem['라운드']).replace(/\s+/g, '').toLowerCase();
  const targetUnit = safeStr(targetItem.unit || targetItem['컵번호'] || targetItem['참가자번호']).replace(/\s+/g, '').toUpperCase();
  if (!targetUnit) return null;
  const peers = latestOfficialJudgeRows_((items || []).filter(item => {
    if (!item || isCalibrationMode_(item.mode || item['모드']) !== calibration) return false;
    const itemRound = safeStr(item.round || item['라운드']).replace(/\s+/g, '').toLowerCase();
    const itemUnit = safeStr(item.unit || item['컵번호'] || item['참가자번호']).replace(/\s+/g, '').toUpperCase();
    return itemRound === targetRound && itemUnit === targetUnit && kcrReviewStationMatches_(targetItem, item)
      && (calibration || kcrProcessKeyFromPayload_(targetItem.payload || targetItem) === kcrProcessKeyFromPayload_(item.payload || item));
  }));
  if (!peers.length) return null;
  const specs = [
    ['flavor', ['Flavor(플레이버)','Flavor','플레이버']],
    ['aftertaste', ['Aftertaste(에프터테이스트)','Aftertaste(애프터테이스트)','Aftertaste','애프터테이스트']],
    ['acidity', ['Acidity(산미)','Acidity','산미']],
    ['sweetness', ['Sweetness(단맛) ×2','Sweetness(스윗니스) ×2','Sweetness(스윗니스)','Sweetness','스윗니스','단맛']],
    ['mouthfeel', ['Mouthfeel(마우스필)','Mouthfeel','마우스필','질감']],
    ['overall', ['Overall(오버롤)','Overall','오버롤']]
  ];
  const scoreRows = peers.map(item => {
    const row = {
      judgeName:safeStr(item.judgeName || item['심사위원명']) || '심사위원',
      role:safeStr(item.role || item['역할']),
      total:kcrOfficialScoreFromItem_(item),
      isHead:isHeadRole_(item.role || item['역할']),
      isCurrentJudge:itemJudgeIdentityKey_(item) === itemJudgeIdentityKey_(targetItem),
      comment:safeStr(item['종합코멘트'] || item['Overall Comment(종합 코멘트)'] || item['Overall Comment'] || item['코멘트'])
    };
    row.attributeComments = specs.map(([key, labels]) => ({label:labels[0],text:safeStr(item[key.charAt(0).toUpperCase() + key.slice(1) + ' 코멘트'])})).filter(note => note.text);
    specs.forEach(([key, labels]) => { row[key] = firstNumberFromKeys_(item, labels); });
    return row;
  });
  const heads = scoreRows.filter(row => row.isHead);
  const summarize = (rows, key) => {
    const values = rows.map(row => row[key]).filter(value => value !== null && value !== undefined && Number.isFinite(Number(value)));
    return values.length ? reviewPopulationStats_(values) : {avg:null, stddev:null, count:0};
  };
  const totalStats = summarize(scoreRows, 'total');
  const headTotalStats = summarize(heads, 'total');
  const metrics = specs.map(([key, labels]) => {
    const stat = summarize(scoreRows, key), head = summarize(heads, key);
    return { key, label:labels[0], avg:stat.avg, stddev:stat.stddev, count:stat.count, headAvg:head.avg, headStddev:head.stddev, headCount:head.count };
  });
  const difference = (score, average) => score == null || average == null ? null : Math.round((score - average) * 10000) / 10000;
  scoreRows.forEach(row => {
    row.deviations = {total:difference(row.total, totalStats.avg)};
    row.headDeviations = row.isHead ? {total:difference(row.total, headTotalStats.avg)} : null;
    metrics.forEach(metric => {
      row.deviations[metric.key] = difference(row[metric.key], metric.avg);
      if (row.isHead) row.headDeviations[metric.key] = difference(row[metric.key], metric.headAvg);
    });
  });
  return {
    competitionCode:'KCR', purpose:calibration ? 'calibration-review' : 'official-review', scope:'station',
    stationId:safeStr(targetItem.stationId || (targetItem.payload && targetItem.payload.stationId) || targetItem['스테이션ID']),
    station:ikrcReviewStationLabel_(targetItem), team:ikrcReviewStationLabel_(targetItem),
    round:safeStr(targetItem.round || targetItem['라운드']), participantNo:targetUnit,
    judgeCount:scoreRows.length, totalAvg:totalStats.avg, totalStddev:totalStats.stddev,
    headCount:heads.length, headTotalAvg:headTotalStats.avg, headTotalStddev:headTotalStats.stddev,
    metrics, judges:scoreRows
  };
}

function kcrHeadParticipatedRows_(rawRows, actor, calibration) {
  const purposeRows = rawRows.filter(row => isCalibrationMode_(row.mode) === calibration)
    .map(row => ({row, item:{payload:parseJson(row.payload_json,{})}}));
  const ownRows = purposeRows.filter(({row}) => scoreOwnedByActor_(row, actor));
  return purposeRows.filter(candidate => ownRows.some(own => own.row.round === candidate.row.round &&
    kcrReviewStationMatches_(own.item, candidate.item))).map(({row}) => row);
}

function mediaSummaryForPayload_(payload) {
  const rows = Array.isArray(payload && payload.rows) ? payload.rows : [];
  let count = 0;
  rows.forEach(row => {
    const media = row && (row.media || row.kcacMedia || row.mediaSnapshots);
    const snaps = media && Array.isArray(media.snapshots) ? media.snapshots : (Array.isArray(media) ? media : []);
    count += snaps.length;
  });
  return { count };
}
function stripPayloadForReport_(payload) {
  const p = parseJson(JSON.stringify(payload || {}), {});
  const scrubSecrets = (value, parentKey = '') => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) { value.forEach(item => scrubSecrets(item, parentKey)); return; }
    Object.keys(value).forEach(key => {
      if (/^(judgeToken|actorToken|operatorToken|adminToken|sessionToken|token|password|secret|secretCode)$/i.test(key)) {
        delete value[key];
        return;
      }
      if (/^(judgePhone|operatorPhone)$/i.test(key) || (parentKey === 'judge' && /^phone$/i.test(key))) {
        delete value[key];
        return;
      }
      scrubSecrets(value[key], key);
    });
  };
  scrubSecrets(p);
  if (Array.isArray(p.rows)) {
    p.rows.forEach(row => {
      if (row && row.media) {
        const snaps = Array.isArray(row.media.snapshots) ? row.media.snapshots : [];
        row.media = {
          type: row.media.type || '',
          jarLabel: row.media.jarLabel || '',
          count: snaps.length,
          labels: snaps.map(x => x && x.label || '').filter(Boolean)
        };
      }
      if (row && row.kcacMedia) delete row.kcacMedia;
      if (row && row.mediaSnapshots) delete row.mediaSnapshots;
    });
  }
  if (p.signatureBase64) p.signatureBase64 = '[서명 저장됨]';
  if (p.signatureData) p.signatureData = '[서명 저장됨]';
  if (p.signature) p.signature = '[서명 저장됨]';
  return p;
}
function reportRowOut_(item, headers) {
  const out = {
    '제출ID': item.rowIndex,
    '제출시간': item['제출시간'] || '',
    '라운드': item['라운드'] || item.round || '',
    '식별번호': item.unit || item['참가자번호'] || item['팀번호'] || item['컵번호'] || item['샘플번호'] || '',
    '선수/팀명': item.participantName || item['선수명'] || item['팀명'] || '',
    '소속/팀': item.participantAffiliation || item['소속'] || item.participantTeamName || item['팀명'] || '',
    '심사위원명': item['심사위원명'] || item.judgeName || '',
    '팀/테이블': item['팀'] || item.team || '',
    '역할': item['역할'] || item.role || '',
    '모드': item['모드'] || item.mode || '',
    '총점': item['총점'] ?? item.totalScore ?? '',
    '검수상태': item['검수상태'] || item.status || '',
    '실격여부': item['실격여부'] || (item.disqualified ? 'Y' : ''),
    '실격사유': item['실격사유'] || item.disqualificationReason || '',
    '서명저장': item.signatureData ? 'Y' : '',
    '이미지저장': item.mediaCount ? 'Y' : '',
    '이미지개수': item.mediaCount || ''
  };
  (headers || []).forEach(h => {
    if (!h || Object.prototype.hasOwnProperty.call(out, h)) return;
    const v = item[h];
    if (v !== undefined && v !== null && typeof v !== 'object') out[h] = v;
  });
  return out;
}
function scoreBackupCategoryForItem_(code, item) {
  code = safeStr(code).toUpperCase();
  const mode = firstNonEmpty([item && item['모드'], item && item.mode, item && item.evalMode]);
  const status = firstNonEmpty([item && item['검수상태'], item && item.status, item && item.reviewStatus]);
  if (isCalibrationMode_(mode)) return { category: '켈리브레이션', reason: '켈리브레이션 모드' };
  if (isCalibrationMode_(status)) return { category: '켈리브레이션', reason: '켈리브레이션 검수상태' };
  return { category: '실제평가', reason: '' };
}
function scoreBackupExclusionReason_(code, item, categoryInfo) {
  if (categoryInfo && categoryInfo.category === '켈리브레이션') return categoryInfo.reason || '켈리브레이션';
  if (!shouldCountItemInRanking_(code,item)) return returnedEvaluation_(item)?'반려 · 재제출 대기':'이전 검수 대기 또는 순위 제외';
  return '';
}
function scoreBackupRowOut_(code, item, headers) {
  const categoryInfo = scoreBackupCategoryForItem_(code, item);
  const countable = shouldCountItemInRanking_(code, item);
  const base = reportRowOut_(item, headers);
  const roundGroup = roundName_(base['라운드'] || (item && item.round) || '', base['라운드'] || '');
  return Object.assign({
    '백업구분': categoryInfo.category,
    '라운드구분': roundGroup || base['라운드'] || '',
    '순위반영여부': countable ? 'Y' : 'N',
    '순위반영제외사유': countable ? '' : scoreBackupExclusionReason_(code, item, categoryInfo)
  }, base);
}
const ALL_BACKUP_KIND_='ADMIN_ALL_BACKUP_V1';
const BACKUP_AUX_KINDS_=['KTCC_HIDDEN_MISSION','KTCC_FINAL_DECISION','MOB_CALIBRATION_CHECK','IKRC_CALIBRATION_CHECK','IKRC_OFFICIAL_CALIBRATION_CHECK','IKRC_STATION_FINALIZATION','IKRC_SEED_MATCH','IKRC_SEED_RESULT','IKRC_OFFICIAL_SELECTION','OFFICIAL_RANKING_OVERRIDE','PAPER_ENTRY_ARCHIVE','IKRC_SEED_MATCH_ARCHIVE','KCR_CLASS_CANDIDATE_V1','KCR_CLASS_EXAM_V1','KCR_CLASS_ASSESSMENT_V1','KCR_CLASS_NOTICE_V1'];
function allBackupDatasets_(){
  const codes=COMPETITION_CODES.map(code=>"'"+code+"'").join(',');
  return [
    {key:'competitions',table:'competitions',where:'code IN ('+codes+')',limit:50},
    {key:'operators',table:'operators',where:'1=1',limit:100},
    {key:'participants',table:'participants',where:'competition_code IN ('+codes+')',limit:100},
    {key:'scores',table:'scores',where:'competition_code IN ('+codes+')',limit:10},
    {key:'operating_records',table:'sessions',where:'kind IN ('+BACKUP_AUX_KINDS_.map(kind=>"'"+kind+"'").join(',')+')',limit:10},
    {key:'operating_settings',table:'system_settings',where:"setting_key IN ('ikrc_final_judge_roster','moc_final_official_ranks_20261114_v1','teamlead_debrief_preview_enabled','KCAC_2027_PANEL') OR setting_key GLOB 'KCAC_2027_PHOTO:*' OR setting_key LIKE 'registry_batch_trash:%' OR setting_key LIKE 'kcr.class.v1:%'",limit:3}
  ];
}
async function requireAllBackupAdmin_(env,actorArg){
  const actor=await getActor(env,actorArg);
  return hasAdmin(actor)&&canLinkKcacArtwork_(actor)?{actor}:{error:{success:false,message:'블라인드 선수 정보가 포함된 전체 백업은 시스템 관리자만 다운로드할 수 있습니다.'}};
}
function sanitizeOperationalBackupValue_(value,key=''){
  const compact=String(key).replace(/[\s_-]/g,'');
  if(/^(?:.*password(?:hash)?|.*secret(?:code|key)?|securityCode|otp|apiKey|authorization|(?:judge|actor|operator|admin|session|manager|ticket|access|refresh)?token|recoveryCodes|recoveryHashes)$/i.test(compact))return undefined;
  if(typeof value==='string'&&/^(?:payload_json|option_settings|extra_json|setting_value)$/.test(key)){
    if(!value.trim())return value;
    let parsed;try{parsed=JSON.parse(value);}catch{throw new Error('BACKUP_INVALID_JSON');}
    return JSON.stringify(sanitizeOperationalBackupValue_(parsed));
  }
  if(Array.isArray(value))return value.map(item=>sanitizeOperationalBackupValue_(item));
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([name,item])=>[name,sanitizeOperationalBackupValue_(item,name)]).filter(([,item])=>item!==undefined));
  return value;
}
async function beginAllCompetitionBackup_(env,actorArg,request){
  const auth=await requireAllBackupAdmin_(env,actorArg);if(auth.error)return auth.error;
  const principal=await mfaPrincipal_(auth.actor),limit=await rateLimit_(env,'all-backup:'+principal,5,3600);
  if(!limit.ok)return {success:false,message:'전체 백업 요청이 많습니다. 잠시 후 다시 시도해주세요. 기존 자료는 변경되지 않았습니다.'};
  const specs=allBackupDatasets_(),createdAt=nowIso(),results=await env.DB.batch(specs.map(spec=>env.DB.prepare('SELECT COUNT(*) AS count,COALESCE(MAX(rowid),0) AS maxId FROM '+spec.table+' WHERE ('+spec.where+')')));
  const datasets=[];
  for(let i=0;i<specs.length;i++){
    const bounds=results[i].results?.[0]||{},schema=await env.DB.prepare('PRAGMA table_info('+specs[i].table+')').all();
    datasets.push({key:specs[i].key,table:specs[i].table,count:Number(bounds.count||0),maxId:Number(bounds.maxId||0),columns:(schema.results||[]).map(col=>({name:col.name,type:col.type,pk:col.pk}))});
  }
  const pending={version:1,principal,ownerTokenHash:await sha256Hex_(auth.actor.judgeToken),createdAt,datasets};
  const backupId=await issueSession(env,ALL_BACKUP_KIND_,pending,1200);
  await logSecurityEvent_(env,'ADMIN_ALL_BACKUP_STARTED',auth.actor.name,principal,'STARTED','전체 대회 운영자료 백업 요청');
  return {success:true,backupId,schemaVersion:1,createdAt,expiresIn:1200,competitionCodes:COMPETITION_CODES,datasets,snapshotPolicy:'bounded-live-read-not-point-in-time',excluded:['로그인 세션·인증번호·MFA 키·복구 코드·서버 시크릿','DB 밖의 원격 파일 원본'],attachments:'DB에 저장된 인라인 사진·서명은 JSON 원본에 포함됩니다. 외부 URL은 참조만 포함합니다.'};
}
async function allBackupContext_(env,input,actorArg){
  const auth=await requireAllBackupAdmin_(env,actorArg);if(auth.error)return auth;
  const backupId=safeStr(input?.backupId),row=await env.DB.prepare('SELECT payload_json FROM sessions WHERE token=? AND kind=? AND expires_at>?').bind(backupId,ALL_BACKUP_KIND_,nowIso()).first(),pending=parseJson(row?.payload_json,null);
  if(!pending||pending.principal!==await mfaPrincipal_(auth.actor)||pending.ownerTokenHash!==await sha256Hex_(auth.actor.judgeToken))return {error:{success:false,message:'백업 요청이 만료되었거나 본인의 요청이 아닙니다. 전체 백업을 다시 시작해주세요.'}};
  return {...auth,backupId,pending};
}
async function getAllCompetitionBackupPage_(env,input,actorArg){
  const context=await allBackupContext_(env,input,actorArg);if(context.error)return context.error;
  const spec=allBackupDatasets_().find(item=>item.key===input?.dataset),bounds=context.pending.datasets.find(item=>item.key===input?.dataset),after=Number(input?.after??0);
  if(!spec||!bounds||!Number.isSafeInteger(after)||after<0||after>bounds.maxId)return {success:false,message:'백업 범위와 페이지를 확인해주세요.'};
  const result=await env.DB.prepare('SELECT rowid AS _backupRowId,* FROM '+spec.table+' WHERE ('+spec.where+') AND rowid>? AND rowid<=? ORDER BY rowid LIMIT ?').bind(after,bounds.maxId,spec.limit).all();
  const rows=[];let bytes=0,cursor=after;
  try{
    for(const original of result.results||[]){
      const {_backupRowId,...data}=original;
      // These whitelisted auxiliary keys identify tournament/calibration records,
      // not authentication sessions. Preserve their primary key for recovery.
      const row=sanitizeOperationalBackupValue_(data);
      if(spec.key==='operating_records')row.token=data.token;
      const size=new TextEncoder().encode(JSON.stringify(row)).length;
      if(size>12*1024*1024)return {success:false,code:'BACKUP_LARGE_RECORD',message:'단일 첨부 기록이 커서 웹 일괄 백업을 완료하지 못했습니다. Cloudflare D1 원본 내보내기를 이용해주세요. 평가 기록은 변경하지 않았습니다.'};
      if(rows.length&&bytes+size>1536*1024)break;
      rows.push(row);bytes+=size;cursor=Number(_backupRowId);
    }
  }catch(error){if(error.message==='BACKUP_INVALID_JSON')return {success:false,code:'BACKUP_INVALID_JSON',message:'원본 JSON 형식을 확인하지 못한 기록이 있어 백업을 중단했습니다. 일부만 완료된 백업을 정상 파일로 저장하지 않습니다. 원본 DB는 그대로 유지됩니다.'};throw error;}
  const done=!(result.results||[]).length||cursor>=bounds.maxId||((result.results||[]).length<spec.limit&&rows.length===(result.results||[]).length);
  return {success:true,dataset:spec.key,table:spec.table,rows,nextCursor:cursor,done,readAt:nowIso()};
}
async function finishAllCompetitionBackup_(env,input,actorArg){
  const context=await allBackupContext_(env,input,actorArg);if(context.error)return context.error;
  const supplied=input?.counts;
  if(!supplied||context.pending.datasets.some(item=>!Number.isSafeInteger(supplied[item.key])||supplied[item.key]!==item.count))return {success:false,code:'BACKUP_INCOMPLETE',message:'수집하지 못한 자료가 있어 백업을 완료하지 않았습니다. 다시 시작해주세요.'};
  for(const spec of allBackupDatasets_()){
    const bounds=context.pending.datasets.find(item=>item.key===spec.key),current=await env.DB.prepare('SELECT COUNT(*) AS count FROM '+spec.table+' WHERE ('+spec.where+') AND rowid<=?').bind(bounds.maxId).first();
    if(Number(current?.count||0)!==bounds.count)return {success:false,code:'BACKUP_CHANGED',message:'백업 도중 자료가 추가·삭제되어 수집 범위를 확인하지 못했습니다. 수정 작업이 끝난 후 다시 백업해주세요.'};
  }
  await env.DB.prepare('DELETE FROM sessions WHERE token=? AND kind=?').bind(context.backupId,ALL_BACKUP_KIND_).run();
  await logSecurityEvent_(env,'ADMIN_ALL_BACKUP_COMPLETED',context.actor.name,context.pending.principal,'SUCCESS','전체 대회 운영자료 수집 완료');
  return {success:true,completedAt:nowIso(),message:'전체 대회 운영자료 수집이 완료되었습니다. 조회 시점이 서로 다를 수 있으므로 DB 시점 복구는 별도 복구 지점을 사용해주세요.'};
}
async function cancelAllCompetitionBackup_(env,input,actorArg){
  const context=await allBackupContext_(env,input,actorArg);if(context.error)return context.error;
  await env.DB.prepare('DELETE FROM sessions WHERE token=? AND kind=?').bind(context.backupId,ALL_BACKUP_KIND_).run();
  return {success:true};
}
async function getScoreBackupReport(env, competitionCode, actorArg) {
  const code = safeStr(competitionCode).toUpperCase();
  const auth = await requireManageActorForCode_(env, actorArg, code, '점수 백업 엑셀 다운로드 권한이 없습니다. 관리자 또는 대회팀장 권한으로 로그인해주세요.');
  if (!auth.ok) return auth.res;
  const data = await buildRankingData_(env, code);
  const rows = data.rows.map(item => redactKcacIdentityForActor_(auth.actor, code, scoreBackupRowOut_(code, item, data.headers), data.headers));
  const competitionRows = rows.filter(row => row['백업구분'] === '실제평가');
  const calibrationRows = rows.filter(row => row['백업구분'] === '켈리브레이션');
  const rounds = Array.from(new Set((data.ranking || []).map(r => r.round).concat(rows.map(r => r['라운드구분'] || r['라운드'])).filter(Boolean)));
  const statusCounts = rows.reduce((acc, row) => {
    const status = safeStr(row['검수상태'] || '미검수') || '미검수';
    acc[status] = (acc[status] || 0) + 1;
    return acc;
  }, {});
  const categoryCounts = rows.reduce((acc, row) => {
    const category = safeStr(row['백업구분'] || '실제평가') || '실제평가';
    acc[category] = (acc[category] || 0) + 1;
    return acc;
  }, {});
  return {
    success: true,
    compCode: code,
    compName: data.cfg ? data.cfg.name : (COMPETITION_NAMES[code] || code),
    currentRound: data.cfg ? data.cfg.current_round : '',
    generatedAt: nowIso(),
    headers: data.headers,
    rounds,
    statusCounts,
    categoryCounts,
    rows,
    scoreRows: rows,
    competitionRows,
    calibrationRows
  };
}
async function getFinalReport(env, competitionCode, actorArg, requestedRound, requestedKtccStage='') {
  const code = safeStr(competitionCode).toUpperCase();
  const auth = await requireManageActorForCode_(env, actorArg, code, '최종디브리핑 파일 다운로드 권한이 없습니다. 관리자 또는 대회팀장 권한으로 로그인해주세요.');
  if (!auth.ok) return auth.res;
  const selectedRound = rankingRoundScope_(requestedRound);
  if (selectedRound === null) return { success:false, message:'예선, 본선 또는 결선을 선택해주세요.' };
  const scope=ktccStageScope_(code,selectedRound,requestedKtccStage);if(scope.error)return scope.error;
  const data = await buildRankingData_(env, code, selectedRound,false,scope.stage);
  // 최종디브리핑 파일은 순위에 반영된 공식 제출과 검수 수정본을 사용합니다.
  const finalItems = officialScoreItemsForOutput_(code, data.rows.filter(item => officialReviewCompleted_(code, item) && shouldCountItemInRanking_(code, item)));
  const approvedRows = finalItems.map(item => redactKcacIdentityForActor_(auth.actor, code, reportRowOut_(item, data.headers), data.headers));
  const rows = approvedRows.slice();
  const rawRows = finalItems.map(item => redactKcacIdentityForActor_(auth.actor, code, {
    id: item.rowIndex,
    submittedAt: item['제출시간'] || '',
    round: item['라운드'] || item.round || '',
    unit: item.unit || '',
    judgeName: item.judgeName || '',
    role: item.role || '',
    totalScore: item.totalScore ?? '',
    reviewStatus: item.status || '',
    disqualified: item.disqualified ? 'Y' : '',
    signatureSaved: item.signatureData ? 'Y' : '',
    mediaCount: item.mediaCount || 0,
    payload: stripPayloadForReport_(item.payload)
  }, data.headers));
  const rounds = selectedRound ? [selectedRound] : Array.from(new Set((data.ranking || []).map(r => r.round).concat(rows.map(r => r['라운드'])).filter(Boolean)));
  return {
    success: true,
    compCode: code,
    compName: data.cfg ? data.cfg.name : (COMPETITION_NAMES[code] || code),
    currentRound: data.cfg ? data.cfg.current_round : '',
    selectedRound,
    ...(code==='KTCC'?{selectedKtccStage:scope.stage}:{}),
    unitLabel: code === 'KTCC' ? '팀번호' : '참가자번호',
    generatedAt: nowIso(),
    tieBreakRule: tieRuleLabel_(code, rounds[0] || (data.cfg && data.cfg.current_round) || ''),
    headers: data.headers,
    rounds,
    ranking: data.ranking.map(item => redactKcacIdentityForActor_(auth.actor, code, item, data.headers)),
    rows,
    approvedRows,
    rawRows
  };
}

function inferScorePayload(payload) {
  const p = payload || {}; const rows = Array.isArray(p.rows) ? p.rows : []; const firstRow = rows[0] || {}; const data = Array.isArray(firstRow.data) ? firstRow.data : (Array.isArray(p.data) ? p.data : []);
  const code = safeStr(p.competitionCode || p.code || p.compCode || p.competition || '').toUpperCase();
  const extra = extractExtra(p, code, 0);
  const round = safeStr(p.round || p.currentRound || p.roundName || '');
  const judgeName = firstNonEmpty([p.judgeName, p.name, p.judge && p.judge.name]);
  const role = firstNonEmpty([p.judgeRole, p.role, p.judge && p.judge.role]);
  const team = firstNonEmpty([p.team, p.teamGroup, p.judge && p.judge.teamGroup]);
  const mode = safeStr(p.mode || p.evalMode || '');
  const unit = firstNonEmpty([p.unit, p.cupNo, p.cupNumber, p.participantNo, p.participantNumber, p.teamNo, p.targetNo, p.number, extra['참가자번호'], extra['참가자 번호'], extra['Cup No'], extra['컵번호'], extra['샘플번호'], extra['팀번호'], data[0]]);
  const participantName = firstNonEmpty([p.participantName, p.playerName, p.teamName, extra['선수명'], extra['참가자명'], extra['팀명'], extra['이름']]);
  let total = canonicalScoreForPayload_(code, p, 0);
  if (total === null) total = toNumber(p.totalScore ?? p.total ?? p.finalScore ?? p.subtotalScore ?? p.subtotal);
  if (total === null) total = numberFromKeys(extra, ['총점','최종점수','Total','Total Score','total','totalScore','finalScore','subtotalScore','subtotal']);
  if (total === null && rows.length) { const nums = []; rows.forEach(row => { if (row && row.extraFields) { const n = numberFromKeys(row.extraFields, ['총점','최종점수','Total','Total Score','total','totalScore','finalScore','subtotalScore','subtotal']); if (n !== null) nums.push(n); } }); if (nums.length) total = Math.max(...nums); }
  if (total === null) { const nums = []; JSON.stringify(p).replace(/"(?:총점|최종점수|Total|Total Score|totalScore|finalScore|subtotalScore|subtotal|score)"\s*:\s*"?(-?[0-9]+(?:\.[0-9]+)?)/gi, (_, n) => { nums.push(Number(n)); return _; }); if (nums.length) total = Math.max(...nums); }
  const dqValue = firstNonEmpty([p.disqualified, p.dq, extra['실격여부']]);
  const disqualified = dqValue === true || dqValue === 'true' || dqValue === 'Y' || dqValue === 'y' || dqValue === '1' || dqValue === '실격';
  const dqReason = firstNonEmpty([p.disqualificationReason, p.dqReason, extra['실격사유']]);
  return { code, round, judgeName, role, team, mode, unit, participantName, total, disqualified, dqReason };
}

function ikrcStationRoundKeyServer_(round) {
  return /결선|final/i.test(safeStr(round)) ? '결선' : '예선';
}
function ikrcDefaultStationPrefixServer_(index) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  index = Math.max(0, Number(index) || 0);
  return index < alphabet.length ? alphabet.charAt(index) : `S${index + 1}`;
}
function normalizeIkrcStationListServer_(source, strict=false, competitionCode='IKRC') {
  const code = String(competitionCode || '').trim().toUpperCase() || 'IKRC';
  const maxPerStation = code === 'KCR' ? 20 : 50;
  const maxRangeNumber = code === 'KCR' ? 999 : 99;
  const purposeFlag = (value, fallback=true) => {
    if (value === undefined || value === null || value === '') return !!fallback;
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value !== 0;
    return !/^(?:0|false|no|n|off|미사용)$/i.test(safeStr(value));
  };
  if (!Array.isArray(source) || !source.length) return { ok:false, message:`${code} 스테이션을 1개 이상 등록해주세요.`, list:[] };
  const maxStations = code === 'KCR' ? 100 : 12;
  if (source.length > maxStations) return { ok:false, message:`${code} 스테이션은 최대 ${maxStations}개까지 등록할 수 있습니다.`, list:[] };
  const used = new Set();
  const usedIds = new Set();
  const list = [];
  for (let index=0; index<source.length; index++) {
    const item = source[index] && typeof source[index] === 'object' ? source[index] : {};
    const fallback = ikrcDefaultStationPrefixServer_(index);
    let id = safeStr(item.id).toLowerCase().replace(/[^0-9a-z_-]/g, '').slice(0, 48) || `station${index + 1}`;
    if (usedIds.has(id)) {
      const baseId = `station${index + 1}`;
      id = baseId;
      let idSuffix = 2;
      while (usedIds.has(id)) id = `${baseId}-${idSuffix++}`.slice(0, 48);
    }
    usedIds.add(id);
    const label = safeStr(item.label).slice(0, 40) || `스테이션 ${index + 1}`;
    let prefix = safeStr(item.prefix).toUpperCase().replace(/[^0-9A-Z가-힣]/g, '').slice(0, 8) || fallback;
    let cupNumbers=null;
    if(code==='IKRC'&&Array.isArray(item.cupNumbers)){
      cupNumbers=item.cupNumbers.map(raw=>{
        const text=safeStr(raw).toUpperCase(),num=text.startsWith(prefix+'-')?text.slice(prefix.length+1):text;
        return /^\d+$/.test(num)&&Number(num)>=1&&Number(num)<=maxRangeNumber?String(Number(num)):'';
      });
      if(!cupNumbers.length||cupNumbers.length>maxPerStation||cupNumbers.includes('')||new Set(cupNumbers).size!==cupNumbers.length){
        if(strict)return {ok:false,message:`${label}: 중복 없이 1~${maxRangeNumber} 사이의 번호를 ${maxPerStation}개 이내로 지정해주세요.`,list:[]};
        cupNumbers=null;
      }
    }
    let start = Math.floor(Number(item.start));
    let end = Math.floor(Number(item.end));
    if (!Number.isFinite(start) || start < 1 || start > maxRangeNumber) start = 1;
    if (!Number.isFinite(end) || end < 1 || end > maxRangeNumber) end = 10;
    if (strict && used.has(prefix)) return { ok:false, message:`${code} 스테이션 코드는 서로 달라야 합니다: ${prefix}`, list:[] };
    if (strict && !cupNumbers && end < start) return { ok:false, message:`스테이션 ${index + 1}의 끝 번호는 시작 번호보다 작을 수 없습니다.`, list:[] };
    if (strict && !cupNumbers && end - start + 1 > maxPerStation) return { ok:false, message:`${code} 스테이션 ${index + 1}은 최대 ${maxPerStation}개 ${code === 'KCR' ? '컵' : '샘플'}까지 지정할 수 있습니다.`, list:[] };
    if (used.has(prefix)) {
      prefix = fallback;
      let suffix = 2;
      while (used.has(prefix)) prefix = `${fallback}${suffix++}`.slice(0, 8);
    }
    if (end < start) end = start;
    if (end - start + 1 > maxPerStation) end = start + maxPerStation - 1;
    if(cupNumbers){start=Math.min(...cupNumbers.map(Number));end=Math.max(...cupNumbers.map(Number));}
    used.add(prefix);
    const stationPurposeEnabled = code === 'IKRC' || code === 'KCR';
    const useForCalibration = stationPurposeEnabled ? purposeFlag(item.useForCalibration, true) : true;
    const useForCompetition = stationPurposeEnabled ? purposeFlag(item.useForCompetition, true) : true;
    if (strict && stationPurposeEnabled && !useForCalibration && !useForCompetition) {
      return { ok:false, message:`${label}은 켈리브레이션용 또는 대회용 중 하나 이상을 선택해야 합니다.`, list:[] };
    }
    list.push(stationPurposeEnabled
      ? { id, label:code === 'KCR' ? `스테이션 ${index + 1}` : label, prefix, start, end, useForCalibration, useForCompetition, ...(code === 'KCR' ? {numberMode:'participant'} : {}), ...(cupNumbers?{cupNumbers}:{}) }
      : { id, label, prefix, start, end });
  }
  return { ok:true, list };
}
function validateIkrcStationOptionSettings_(rawSettings, currentRound) {
  const raw = rawSettings && typeof rawSettings === 'object' ? rawSettings : {};
  const byRoundSource = raw.byRound && typeof raw.byRound === 'object' ? raw.byRound : {};
  const legacy = Array.isArray(raw.stations) && raw.stations.length ? raw.stations : [
    {prefix:raw.station1Prefix || 'A', start:1, end:10},
    {prefix:raw.station2Prefix || 'B', start:1, end:10}
  ];
  const byRound = {};
  for (const key of ['예선','결선']) {
    const source = Array.isArray(byRoundSource[key]) && byRoundSource[key].length ? byRoundSource[key] : legacy;
    const checked = normalizeIkrcStationListServer_(source, true);
    if (!checked.ok) return checked;
    byRound[key] = checked.list;
  }
  const roundKey = ikrcStationRoundKeyServer_(currentRound);
  const active = byRound[roundKey];
  return {
    ok:true,
    list:active,
    settings:Object.assign({}, raw, {
      byRound,
      stations:active,
      station1Prefix:active[0] ? active[0].prefix : 'A',
      station2Prefix:active[1] ? active[1].prefix : 'B'
    })
  };
}
function ikrcStationSettingsServer_(cfg, roundOverride) {
  let optionSettings = {};
  if (cfg && typeof cfg.option_settings === 'string') optionSettings = parseJson(cfg.option_settings, {});
  else if (cfg && cfg.optionSettings && typeof cfg.optionSettings === 'object') optionSettings = cfg.optionSettings;
  else if (cfg && typeof cfg === 'object') optionSettings = cfg;
  const source = optionSettings.ikrcStations && typeof optionSettings.ikrcStations === 'object' ? optionSettings.ikrcStations : {};
  const roundKey = ikrcStationRoundKeyServer_(roundOverride || (cfg && cfg.current_round) || (cfg && cfg.currentRound));
  const byRound = source.byRound && typeof source.byRound === 'object' ? source.byRound : {};
  const rawList = Array.isArray(byRound[roundKey]) && byRound[roundKey].length ? byRound[roundKey]
    : (Array.isArray(source.stations) && source.stations.length ? source.stations : [
      {prefix:source.station1Prefix || 'A', start:1, end:10},
      {prefix:source.station2Prefix || 'B', start:1, end:10}
    ]);
  const normalized = normalizeIkrcStationListServer_(rawList, false);
  return normalized.ok ? normalized.list : normalizeIkrcStationListServer_([{prefix:'A',start:1,end:10},{prefix:'B',start:1,end:10}], false).list;
}
function ikrcStationFingerprintServer_(stations) {
  return (stations || []).map(station => [station.id, station.label, station.prefix, station.start, station.end, station.useForCalibration !== false ? 1 : 0, station.useForCompetition !== false ? 1 : 0, (station.cupNumbers||[]).join(',')].join(':')).join('|');
}
function ikrcStationsForPurposeServer_(cfg, roundOverride, purpose='competition') {
  const calibration = safeStr(purpose).toLowerCase() === 'calibration';
  return ikrcStationSettingsServer_(cfg, roundOverride).filter(station => calibration ? station.useForCalibration !== false : station.useForCompetition !== false);
}

function ikrcStationScopeTokenServer_(value) {
  return safeStr(value)
    .replace(/IKRC|스테이션|station|헤드|심사위원|심사|센서리|팀|조|team|group|judge|head|sensory|sensor/ig, '')
    .replace(/[^0-9a-zA-Z가-힣]/g, '')
    .toLowerCase();
}
function ikrcStationScopeTokensServer_(station) {
  station = station || {};
  return Array.from(new Set([
    ikrcStationScopeTokenServer_(station.id),
    ikrcStationScopeTokenServer_(station.label),
    ikrcStationScopeTokenServer_(station.prefix)
  ].filter(Boolean)));
}
function ikrcFindStationByAssignmentServer_(assignment, stations) {
  const token = ikrcStationScopeTokenServer_(assignment);
  if (!token || /^(all|전체|공통|운영|관리)$/.test(token)) return null;
  return (stations || []).find(station => ikrcStationScopeTokensServer_(station).includes(token)) || null;
}
function ikrcActorTeamServer_(actor) {
  actor = actor || {};
  const teamMap = actor.teamMap && typeof actor.teamMap === 'object' ? actor.teamMap : {};
  return safeStr(teamMap.IKRC || actor.teamGroup || actor.team || actor.judgeTeam);
}
function ikrcActorAssignedStationServer_(actor, cfg) {
  if (!actor || hasAdmin(actor)) return null;
  return ikrcFindStationByAssignmentServer_(ikrcActorTeamServer_(actor), ikrcStationsForPurposeServer_(cfg, cfg && (cfg.current_round || cfg.currentRound), 'competition'));
}
function ikrcReviewScopeForRounds_(actor,cfg){
  const stages=Object.fromEntries(['예선','결선'].map(round=>[round,ikrcActorAssignedStationServer_(actor,{...cfg,current_round:round})]));
  const scoped=Object.values(stages).some(Boolean);
  const forRound=round=>stages[ikrcStationRoundKeyServer_(round||cfg?.current_round)];
  return {forRound,allows:row=>!scoped||ikrcScoreBelongsToStationServer_(row,forRound(row?.round))};
}
function ikrcUnitBelongsToStationServer_(unit, station) {
  const normalized = safeStr(unit).toUpperCase().replace(/\s+/g, '');
  const prefix = safeStr(station && station.prefix).toUpperCase().replace(/\s+/g, '');
  if (!normalized || !prefix) return false;
  const match = normalized.match(/^(.+?)-(\d+)$/);
  if (!match || match[1] !== prefix) return false;
  const number = Number(match[2]);
  return Array.isArray(station.cupNumbers)?station.cupNumbers.includes(String(number)):Number.isFinite(number) && number >= Number(station.start) && number <= Number(station.end);
}
function ikrcPayloadStationEvidenceTokensServer_(payload, fallbackUnit='') {
  payload = payload && typeof payload === 'object' ? payload : {};
  const rows = Array.isArray(payload.rows) ? payload.rows : [];
  const row = rows[0] && typeof rows[0] === 'object' ? rows[0] : {};
  const extra = row.extraFields && typeof row.extraFields === 'object' ? row.extraFields : {};
  const unit = firstNonEmpty([
    fallbackUnit,
    payload.unit,
    payload.sampleNo,
    payload.cupNo,
    Array.isArray(row.data) ? row.data[0] : '',
    extra['샘플번호'],
    extra['컵번호']
  ]);
  const unitMatch = safeStr(unit).toUpperCase().replace(/\s+/g, '').match(/^(.+?)-\d+$/);
  return Array.from(new Set([
    ikrcStationScopeTokenServer_(payload.stationId || extra['스테이션ID']),
    ikrcStationScopeTokenServer_(payload.stationLabel || extra['스테이션']),
    ikrcStationScopeTokenServer_(payload.stationPrefix || extra['스테이션코드']),
    ikrcStationScopeTokenServer_(unitMatch ? unitMatch[1] : '')
  ].filter(Boolean)));
}
function ikrcPayloadBelongsToStationServer_(payload, station, fallbackUnit='') {
  const evidence = ikrcPayloadStationEvidenceTokensServer_(payload, fallbackUnit);
  const stationTokens = ikrcStationScopeTokensServer_(station);
  if (evidence.some(token => stationTokens.includes(token))) return true;
  return ikrcUnitBelongsToStationServer_(fallbackUnit, station);
}
function ikrcScoreBelongsToStationServer_(scoreRow, station) {
  if (!scoreRow || !station) return false;
  return ikrcPayloadBelongsToStationServer_(parseJson(scoreRow.payload_json, {}), station, scoreRow.unit);
}
function ikrcItemStationEvidenceTokens_(item) {
  item = item || {};
  const payload = item.payload && typeof item.payload === 'object' ? item.payload : {};
  const payloadEvidence = ikrcPayloadStationEvidenceTokensServer_(payload, item.unit || item['샘플번호'] || item['컵번호']);
  const directEvidence = [
    ikrcStationScopeTokenServer_(item['스테이션ID'] || item.stationId),
    ikrcStationScopeTokenServer_(item['스테이션'] || item.stationLabel),
    ikrcStationScopeTokenServer_(item['스테이션코드'] || item.stationPrefix)
  ].filter(Boolean);
  const evidence = Array.from(new Set(payloadEvidence.concat(directEvidence)));
  if (evidence.length) return evidence;
  return [ikrcStationScopeTokenServer_(item.team || item['팀'] || item['평가팀'])].filter(Boolean);
}
function ikrcReviewStationMatches_(targetItem, candidateItem) {
  const target = ikrcItemStationEvidenceTokens_(targetItem);
  const candidate = ikrcItemStationEvidenceTokens_(candidateItem);
  if (!target.length || !candidate.length) return false;
  return target.some(token => candidate.includes(token));
}
function ikrcReviewStationLabel_(item) {
  item = item || {};
  const payload = item.payload && typeof item.payload === 'object' ? item.payload : {};
  return safeStr(item['스테이션'] || item.stationLabel || payload.stationLabel || item.team || item['팀']);
}

function kcrReviewStationMatches_(target, candidate) {
  const targetId = safeStr(target && (target.stationId || (target.payload && target.payload.stationId)));
  const candidateId = safeStr(candidate && (candidate.stationId || (candidate.payload && candidate.payload.stationId)));
  // Labels may be reused after removing/reordering stations; stable IDs take precedence.
  if (targetId && candidateId) return targetId === candidateId;
  return ikrcReviewStationMatches_(target, candidate);
}

function kcrStationProcessServer_(value, index=0) {
  const text = safeStr(value).replace(/\s+/g, '').toLowerCase();
  if (/kenyaanaerobic|케냐.*(?:에너로빅|무산소)/.test(text)) return 'KenyaAnaerobic';
  if (/kenyahoney|케냐.*허니/.test(text)) return 'KenyaHoney';
  if (/washed|wash|워시|워쉬/.test(text)) return 'Washed';
  if (/natural|내추|네추|네츄|나추/.test(text)) return 'Natural';
  if (/blending|blend|블렌|블랜/.test(text)) return 'Blending';
  return ['Washed','Natural','Blending'][Math.max(0, Number(index) || 0) % 3];
}
function normalizeKcrStationListServer_(source, strict=false) {
  const explicit = new Map();
  if (Array.isArray(source)) for (const [index,item] of source.entries()) {
    if (!item || !Object.prototype.hasOwnProperty.call(item,'cupNumbers')) continue;
    const values = Array.isArray(item.cupNumbers) ? item.cupNumbers.map(safeStr) : [];
    const valid = values.length > 0 && values.length <= 20 && values.every(n=>/^\d+$/.test(n) && Number(n)>=1 && Number(n)<=999);
    const numbers = values.map(n=>String(Number(n)));
    if (!valid || new Set(numbers).size !== numbers.length) {
      return {ok:false,message:`스테이션 ${index+1}의 컵번호는 1~999 사이에서 중복 없이 1~20개를 지정해주세요.`,list:[]};
    }
    explicit.set(index,numbers);
  }
  // The range validator still handles legacy clients; sparse cups are never
  // expanded into an interval or truncated to the first twenty numbers.
  const checked = normalizeIkrcStationListServer_(Array.isArray(source) ? source.map((item,index)=>
    explicit.has(index) ? {...item,start:1,end:explicit.get(index).length} : item) : source, strict, 'KCR');
  if (!checked.ok) return checked;
  checked.list = checked.list.map((station, index) => Object.assign({}, station, {
    label:`스테이션 ${index + 1}`,
    process:kcrStationProcessServer_(source && source[index] && source[index].process, index),
    // Management-only day metadata: both days retain the same preliminary round.
    prelimDay:[1,2].includes(Number(source[index]?.prelimDay)) ? Number(source[index].prelimDay) : null,
    useForCalibration:station.useForCalibration !== false,
    useForCompetition:station.useForCompetition !== false,
    numberMode:'participant'
  }));
  for (const [index,numbers] of explicit) Object.assign(checked.list[index],{
    cupNumbers:numbers,start:Math.min(...numbers.map(Number)),end:Math.max(...numbers.map(Number))
  });
  if (strict && explicit.size) {
    const seen = new Map();
    for (const station of checked.list.filter(s=>s.useForCompetition)) for (const unit of kcrStationUnitsServer_(station)) {
      const key = station.process+':'+unit;
      if (seen.has(key)) return {ok:false,message:`${unit}번 컵이 ${seen.get(key)}과 ${station.label}의 같은 프로세스에 중복 배정되었습니다.`,list:[]};
      seen.set(key,station.label);
    }
  }
  return checked;
}
function kcrStationUnitsServer_(station) {
  if (Array.isArray(station?.cupNumbers)) return station.cupNumbers.map(String);
  return Array.from({length:station.end-station.start+1},(_,index)=>String(station.start+index));
}
// Editing a final station must not open finals or rewrite preliminary settings.
async function saveKcrStationSettings(env, payload, actorArg) {
  const auth = await requireActorForCode_(env,actorArg,'KCR','KCR 스테이션 설정 로그인이 필요합니다.');
  if (!auth.ok) return auth.res;
  if (!hasManageAccess(auth.actor,'KCR')) return {success:false,message:'스테이션 설정 권한이 없습니다.'};
  const round = safeStr(payload?.round);
  if (!['예선','결선'].includes(round)) return {success:false,message:'설정할 라운드를 선택해주세요.'};
  const cfg = await env.DB.prepare('SELECT * FROM competitions WHERE code=?').bind('KCR').first();
  if(!cfg)return {success:false,message:'KCR 대회 설정을 찾을 수 없습니다.'};
  const options = parseJson(cfg.option_settings,{});
  const previous = kcrStationSettingsServer_(cfg,round);
  const clearing=payload.clearRound===true && Array.isArray(payload.stations) && !payload.stations.length;
  const checked = clearing ? {ok:true,list:[]} : normalizeKcrStationListServer_(payload.stations,true);
  if (!checked.ok) return {success:false,message:checked.message};
  const raw=options.kcrStations||{};
  const stationChanged=kcrStationFingerprintServer_(previous)!==kcrStationFingerprintServer_(checked.list);
  const dayList=values=>[1,2].filter(day=>Array.isArray(values)&&values.map(Number).includes(day));
  const beforeDays=dayList(raw.closedPrelimDays);
  const editDays=round==='예선'&&Array.isArray(payload.closedPrelimDays);
  const nextDays=editDays?dayList(payload.closedPrelimDays):beforeDays;
  const dayChanged=beforeDays.join()!==nextDays.join();
  const processKeys=['washed','natural','blending','kenyaanaerobic','kenyahoney'];
  const processFlags=value=>Object.fromEntries(processKeys.map(key=>[key,key.startsWith('kenya')?value?.[key]===true:value?.[key]!==false]));
  const beforeProcesses=processFlags(options.kcrProcesses);
  const nextProcesses=payload.processes?processFlags(payload.processes):beforeProcesses;
  const processChanged=processKeys.some(key=>beforeProcesses[key]!==nextProcesses[key]);
  if (stationChanged&&(!Array.isArray(payload.previousStations) || kcrStationFingerprintServer_(previous) !== kcrStationFingerprintServer_(payload.previousStations))) {
    return {success:false,message:'다른 운영자가 스테이션을 변경했습니다. 최신 설정을 다시 불러온 뒤 저장해주세요.'};
  }
  if((dayChanged&&beforeDays.join()!==dayList(payload.previousClosedDays).join())||
     (processChanged&&processKeys.some(key=>beforeProcesses[key]!==processFlags(payload.previousProcesses)[key])))
    return {success:false,message:'다른 운영자가 마감 또는 프로세스 설정을 변경했습니다. 운영 정보를 다시 불러와주세요.'};
  if(!stationChanged&&!dayChanged&&!processChanged)
    return {success:true,message:`${round} 스테이션 저장 완료 · 운영 라운드는 변경하지 않았습니다.`,optionSettings:options,currentRound:cfg.current_round};
  if (round === '예선') for (const closed of kcrClosedPrelimStations_(cfg)) {
    if(!nextDays.includes(closed.prelimDay))continue;
    const replacement=checked.list.find(s=>s.id===closed.id);
    if (!replacement || kcrStationFingerprintServer_([replacement]) !== kcrStationFingerprintServer_([closed]))
      return {success:false,message:'마감된 예선 스테이션은 변경할 수 없습니다.'};
  }
  const byRound = {...raw.byRound,[round]:checked.list};
  const other = round === '예선' ? '결선' : '예선';
  if (!Array.isArray(byRound[other])) byRound[other] = kcrStationSettingsServer_(cfg,other);
  const clearedRounds=['예선','결선'].filter(key=>key===round?clearing:raw.clearedRounds?.includes(key));
  options.kcrStations = {...raw,byRound,closedPrelimDays:nextDays,clearedRounds};
  if(processChanged)options.kcrProcesses={...options.kcrProcesses,...nextProcesses};
  if (ikrcStationRoundKeyServer_(cfg.current_round) === round) options.kcrStations.stations = checked.list;
  const saved = await env.DB.prepare('UPDATE competitions SET option_settings=?,updated_at=? WHERE code=? AND option_settings=? AND current_round=?')
    .bind(JSON.stringify(options),nowIso(),'KCR',cfg.option_settings,cfg.current_round).run();
  if (Number(saved.meta?.changes)!==1) return {success:false,message:'운영 설정이 변경되었습니다. 최신 설정을 다시 불러온 뒤 저장해주세요.'};
  return {success:true,message:`${round} 스테이션 저장 완료 · 운영 라운드는 변경하지 않았습니다.`,optionSettings:options,currentRound:cfg.current_round};
}
function validateKcrStationOptionSettings_(rawSettings, currentRound) {
  const raw = rawSettings && typeof rawSettings === 'object' ? rawSettings : {};
  const byRoundSource = raw.byRound && typeof raw.byRound === 'object' ? raw.byRound : {};
  const legacy = Array.isArray(raw.stations) && raw.stations.length ? raw.stations : [
    {prefix:'A', start:1, end:10, process:'Washed'},
    {prefix:'B', start:1, end:10, process:'Natural'},
    {prefix:'C', start:1, end:10, process:'Blending'}
  ];
  const byRound = {};
  for (const key of ['예선','결선']) {
    if (raw.clearedRounds?.includes(key) && Array.isArray(byRoundSource[key]) && !byRoundSource[key].length) {
      byRound[key]=[];
      continue;
    }
    const source = Array.isArray(byRoundSource[key]) && byRoundSource[key].length ? byRoundSource[key] : legacy;
    const checked = normalizeKcrStationListServer_(source, true);
    if (!checked.ok) return checked;
    byRound[key] = checked.list;
  }
  const roundKey = ikrcStationRoundKeyServer_(currentRound);
  const active = byRound[roundKey];
  const closedPrelimDays = [1,2].filter(day => Array.isArray(raw.closedPrelimDays) && raw.closedPrelimDays.map(Number).includes(day));
  return { ok:true, list:active, settings:Object.assign({}, raw, {byRound, stations:active, closedPrelimDays}) };
}
function kcrClosedPrelimStations_(cfg) {
  const options = typeof cfg?.option_settings === 'string' ? parseJson(cfg.option_settings,{}) : (cfg?.optionSettings || cfg || {});
  const days = options.kcrStations?.closedPrelimDays;
  if (!Array.isArray(days) || !days.length) return [];
  return kcrStationSettingsServer_(cfg, '예선').filter(station => days.map(Number).includes(station.prelimDay));
}
function kcrClosedScore_(row, stations) {
  if (!row || !stations.length) return false;
  const payload = row.payload || parseJson(row.payload_json,{});
  if (roundName_(row.round || payload.round || payload.currentRound, '예선') !== '예선') return false;
  const stationId = safeStr(payload.stationId).toLowerCase();
  const unit = Number(row.unit);
  return stations.some(station => stationId === safeStr(station.id).toLowerCase() ||
    (!isCalibrationMode_(row.mode || payload.mode) && Number.isInteger(unit) &&
      (Array.isArray(station.cupNumbers) ? station.cupNumbers.includes(String(unit)) : unit >= station.start && unit <= station.end)) ||
    (!stationId && kcrReviewStationMatches_({payload}, {payload:{stationId:station.id, stationLabel:station.label, stationPrefix:station.prefix}})));
}
function kcrClosedResponse_() {
  return {success:false, message:'마감된 KCR 예선 일차입니다. 기록은 보존되며 추가 제출·수정·삭제할 수 없습니다. 운영 관리자에게 확인해주세요.'};
}
function kcrStationSettingsServer_(cfg, roundOverride) {
  let optionSettings = {};
  if (cfg && typeof cfg.option_settings === 'string') optionSettings = parseJson(cfg.option_settings, {});
  else if (cfg && cfg.optionSettings && typeof cfg.optionSettings === 'object') optionSettings = cfg.optionSettings;
  else if (cfg && typeof cfg === 'object') optionSettings = cfg;
  const source = optionSettings.kcrStations && typeof optionSettings.kcrStations === 'object' ? optionSettings.kcrStations : {};
  const roundKey = ikrcStationRoundKeyServer_(roundOverride || (cfg && cfg.current_round) || (cfg && cfg.currentRound));
  const byRound = source.byRound && typeof source.byRound === 'object' ? source.byRound : {};
  if (source.clearedRounds?.includes(roundKey) && Array.isArray(byRound[roundKey]) && !byRound[roundKey].length) return [];
  const defaults = [
    {prefix:'A', start:1, end:10, process:'Washed'},
    {prefix:'B', start:1, end:10, process:'Natural'},
    {prefix:'C', start:1, end:10, process:'Blending'}
  ];
  const rawList = Array.isArray(byRound[roundKey]) && byRound[roundKey].length ? byRound[roundKey]
    : (Array.isArray(source.stations) && source.stations.length ? source.stations : defaults);
  const normalized = normalizeKcrStationListServer_(rawList, false);
  return normalized.ok ? normalized.list : normalizeKcrStationListServer_(defaults, false).list;
}
function kcrStationFingerprintServer_(stations) {
  return (stations || []).map(station => [station.id, station.label, station.prefix, station.start, station.end, station.process, station.useForCalibration !== false, station.useForCompetition !== false, station.numberMode || 'participant', station.prelimDay || '', (station.cupNumbers || []).join(',')].join(':')).join('|');
}

function kcrStationsForPurposeServer_(cfg, roundOverride, purpose) {
  const calibration = safeStr(purpose).toLowerCase() === 'calibration';
  return kcrStationSettingsServer_(cfg, roundOverride).filter(station => calibration ? station.useForCalibration !== false : station.useForCompetition !== false);
}

function validateKcrStationSubmission_(payload, cfg, completedUnits = new Set(), assignedUnits = null) {
  const rows = Array.isArray(payload && payload.rows) ? payload.rows : [];
  const purpose = isCalibrationMode_(payload && payload.mode) ? 'calibration' : 'competition';
  const settings = kcrStationsForPurposeServer_(cfg, payload && payload.round, purpose);
  const stationId = safeStr(payload && payload.stationId).toLowerCase();
  const station = settings.find(item => safeStr(item.id).toLowerCase() === stationId);
  if (!station) return { ok:false, message:`현재 ${purpose === 'calibration' ? '켈리브레이션' : '대회평가'}용으로 열린 KCR 스테이션을 다시 선택해주세요.` };
  const closed = kcrClosedPrelimStations_(cfg);
  if (kcrClosedScore_({round:payload.round, payload}, closed) || rows.some(row =>
    kcrClosedScore_({round:payload.round, mode:payload.mode, payload, unit:inferScorePayload({...payload,rows:[row]}).unit}, closed))) {
    return {ok:false, message:kcrClosedResponse_().message};
  }
  const stationUnits = kcrStationUnitsServer_(station)
    .filter(unit => !assignedUnits || assignedUnits.has(unit));
  if (!stationUnits.length) return {ok:false, message:'해당 라운드 선수가 배정되지 않은 스테이션입니다.'};
  const expectedUnits = stationUnits.filter(unit => !completedUnits.has(unit));
  if (!expectedUnits.length) return {ok:false, duplicate:true, message:'이미 평가완료된 스테이션입니다. 내평가 검수에서 확인·수정해주세요.'};
  if (rows.length !== expectedUnits.length) {
    return { ok:false, duplicate:completedUnits.size > 0, message:`${station.label}의 미제출 참가자 ${expectedUnits.join(', ')} (${expectedUnits.length}명)을 함께 제출해주세요. 이미 제출한 평가는 내평가 검수에서 수정할 수 있습니다.` };
  }
  const actualUnits = rows.map(row => {
    const inferred = inferScorePayload(Object.assign({}, payload, {rows:[row]}));
    return safeStr(inferred.unit).toUpperCase().replace(/\s+/g, '');
  });
  const duplicates = actualUnits.filter((unit, idx) => actualUnits.indexOf(unit) !== idx);
  const missing = expectedUnits.filter(unit => !actualUnits.includes(unit));
  const unexpected = actualUnits.filter(unit => !expectedUnits.includes(unit));
  if (actualUnits.some(unit => !unit) || duplicates.length || missing.length || unexpected.length) {
    return {ok:false, message:`${station.label} 참가자번호가 올바르지 않습니다. ${expectedUnits.join(', ')}를 빠짐없이 확인해주세요.`};
  }
  const payloadPrefix = safeStr(payload && payload.stationPrefix).toUpperCase().replace(/\s+/g, '');
  if (payloadPrefix && payloadPrefix !== station.prefix) return {ok:false, message:'KCR 스테이션 설정이 변경되었습니다. 평가 화면을 새로 열어 다시 선택해주세요.'};
  if (!isCalibrationMode_(payload && payload.mode)) {
    const expectedProcess = kcrStationProcessServer_(station.process);
    const invalidProcess = rows.some(row => kcrStationProcessServer_(kcrProcessKeyFromPayload_(Object.assign({}, payload, {rows:[row]}))) !== expectedProcess);
    if (invalidProcess) return {ok:false, message:`${station.label}의 프로세스 설정이 변경되었습니다. 평가 화면을 새로 열어 다시 선택해주세요.`};
    const optionSettings = cfg && typeof cfg.option_settings === 'string' ? parseJson(cfg.option_settings, {}) : {};
    const processSettings = optionSettings.kcrProcesses && typeof optionSettings.kcrProcesses === 'object' ? optionSettings.kcrProcesses : {};
    const processKey = expectedProcess.toLowerCase();
    if (processSettings[processKey] === false || (processKey.startsWith('kenya') && processSettings[processKey]!==true)) return {ok:false, message:`${station.label}의 ${expectedProcess} 프로세스가 현재 닫혀 있습니다. 대회팀장에게 확인해주세요.`};
  }
  return {ok:true, station, expectedUnits};
}

function validateIkrcStationSubmission_(payload, cfg) {
  const rows = Array.isArray(payload && payload.rows) ? payload.rows : [];
  const purpose = isCalibrationMode_(payload && payload.mode) ? 'calibration' : 'competition';
  const settings = ikrcStationsForPurposeServer_(cfg, payload && payload.round, purpose);
  const stationId = safeStr(payload && payload.stationId).toLowerCase();
  const station = settings.find(item => safeStr(item.id).toLowerCase() === stationId);
  if (!station) return { ok:false, message:`현재 ${purpose === 'calibration' ? '켈리브레이션' : '대회평가'}용으로 열린 IKRC 스테이션을 다시 선택해주세요.` };
  const expectedUnits = ikrcStationNumbersServer_(station).map(number=>`${station.prefix}-${number}`);
  if (rows.length !== expectedUnits.length) {
    return { ok:false, message:`${station.label} 평가는 ${expectedUnits.length}개 샘플(${expectedUnits.join(', ')})이 모두 있어야 저장됩니다.` };
  }
  const actualUnits = rows.map(row => {
    const inferred = inferScorePayload(Object.assign({}, payload, { rows:[row] }));
    return safeStr(inferred.unit).toUpperCase().replace(/\s+/g, '');
  });
  const duplicates = actualUnits.filter((unit, idx) => actualUnits.indexOf(unit) !== idx);
  const missing = expectedUnits.filter(unit => !actualUnits.includes(unit));
  const unexpected = actualUnits.filter(unit => !expectedUnits.includes(unit));
  if (actualUnits.some(unit => !unit) || duplicates.length || missing.length || unexpected.length) {
    return {
      ok:false,
      message:`${station.label} 샘플 번호가 올바르지 않습니다. ${expectedUnits.join(', ')}를 빠짐없이 확인해주세요.`
    };
  }
  const payloadPrefix = safeStr(payload && payload.stationPrefix).toUpperCase().replace(/\s+/g, '');
  if (payloadPrefix && payloadPrefix !== station.prefix) {
    return { ok:false, message:'스테이션 설정이 변경되었습니다. 평가 화면을 새로 열어 다시 선택해주세요.' };
  }
  return { ok:true, station, expectedUnits };
}

function utf8ByteLength_(value) {
  return new TextEncoder().encode(String(value == null ? '' : value)).length;
}
function kcrProcessKeyFromPayload_(payload) {
  payload = payload && typeof payload === 'object' ? payload : {};
  const row = Array.isArray(payload.rows) && payload.rows[0] && typeof payload.rows[0] === 'object' ? payload.rows[0] : {};
  const extra = row.extraFields && typeof row.extraFields === 'object' ? row.extraFields : {};
  const data = Array.isArray(row.data) ? row.data : [];
  return safeStr(firstNonEmpty([
    payload.process,
    payload.processName,
    row.process,
    extra['프로세스'],
    extra.Process,
    data[1]
  ])).replace(/\s+/g, '').toLowerCase();
}

async function scoreSubmissionReceipt_(env, code, clientSubmissionId, actorIdentityKey) {
  const clientId = safeStr(clientSubmissionId);
  if (!clientId || !COMPETITION_CODES.includes(safeStr(code).toUpperCase())) return { token:'', receipt:null };
  const digest = await sha256Hex_([safeStr(code).toUpperCase(), clientId, safeStr(actorIdentityKey)].join('|'));
  const token = 'SCORE_SUBMISSION_RECEIPT:' + safeStr(code).toUpperCase() + ':' + digest;
  const row = await env.DB.prepare('SELECT payload_json FROM sessions WHERE token=? AND kind=?')
    .bind(token, 'SCORE_SUBMISSION_RECEIPT').first();
  return { token, receipt:row ? parseJson(row.payload_json, {}) : null };
}

// Validate individual ratings, never totals, counts, penalties or blank fields
// belonging to another role. A zero is an exception, not part of the slider.
const KCR_RATING_KEYS_=['Flavor(플레이버)','Flavor','Aftertaste(에프터테이스트)','Aftertaste(애프터테이스트)','Aftertaste','Acidity(산미)','Acidity','Sweetness(단맛) ×2','Sweetness(스윗니스) ×2','Sweetness(스윗니스)','Sweetness','Mouthfeel(마우스필)','Mouthfeel','Overall(오버롤)','Overall(주관적 종합평가)','Overall'];
function canRuleScore_(actor,code) {
  if (hasManageAccess(actor,code) || actor?._paperEntry?.code===code) return true;
  return hasAccess(actor,code) && isHeadRole_(actor.roleMap?.[code] || actor.role || actor.judgeRole);
}
const RULING_DENIED_='실격과 시간 감점은 해당 대회 헤드 심사위원·팀장 또는 관리자만 변경할 수 있습니다.';
function rulingField_(code,key) {
  const k=safeStr(key).replace(/[\s_-]/g,'').toLowerCase();
  if (/^(실격|실격여부|dq|disqualified|disqualifiedyn|disqualification)$/.test(k)) return 'dq';
  if (/^(실격사유|실격이유|dqreason|disqualificationreason|disqualifiedreason)$/.test(k)) return 'reason';
  if (/^(시간(초과)?감점|timepenalty|penalty)$/.test(k)) return 'penalty';
  if (['KBC','MOB','KCAC'].includes(code) && /^(경기시간|시연시간|종료시간|소요시간|time|elapsedtime|endtime)$/.test(k)) return 'clock';
  return '';
}
function rulingValue_(kind,value) {
  if (kind==='dq') return isDisqualifiedValue_(value);
  if (kind==='penalty') return Number(value||0);
  return safeStr(value);
}
function hasManualRuling_(p,code,round) {
  const rows=p.rows?.length?p.rows:[{}];
  return rows.some((row,i)=>{
    const seconds=['MOC','KTCC'].includes(code)?itemEndTimeSeconds_(extractExtraSingleRow_(p,code,i)):999999;
    const automatic=seconds!==999999 && seconds>(code==='KTCC'?480:mocTimeLimitSecondsForRound_(round));
    return [p,p.extraFields,row,row.extraFields,mapRowDataToHeaders_(p,code,row)].some(source=>
      Object.entries(source||{}).some(([key,value])=>{
        const kind=rulingField_(code,key);
        if (!kind || !rulingValue_(kind,value)) return false;
        return !(automatic && (kind==='dq'||(kind==='reason' && safeStr(value)==='시간 초과')));
      }));
  });
}
// An official clock belongs to one score for an event/round/entrant, not to every judge.
// Conditional writes re-check ownership inside SQLite, including simultaneous first claims.
const CLOCK_FREE_="NOT EXISTS(SELECT 1 FROM scores WHERE competition_code=? AND round=? AND unit=? AND id<>? AND json_extract(payload_json,'$.officialClock')=1)";
const CLOCK_CONFLICT_='이미 판정이 등록됐거나 평가가 변경되었습니다. 선수별 판정을 다시 확인해주세요.';
function clockFields_(row) {
  const p=parseJson(row.payload_json,{});
  const fields=extractExtraSingleRow_(p,row.competition_code,0);
  return {owner:p.officialClock===1,time:safeStr(fields['경기시간']),penalty:positivePenaltyValue_(fields['시간감점']),dq:!!row.disqualified,reason:safeStr(row.disqualification_reason)};
}
function clockResult_(code,round,seconds) {
  const lateRound=/본선|결선/.test(round);
  const over=seconds-(code==='KBC'?(lateRound?600:420):(lateRound?900:600));
  const dq=code==='KBC'?over>=60:over>60;
  const penalty=dq||over<1?0:code==='KBC'?Math.ceil(over/5):over<=15?6:over<=30?24:40;
  return {dq,penalty};
}
const preclockKey_=(code,round,unit)=>'KCL_PRECLOCK:'+code+':'+round+':'+unit;
function assignedNumber_(row,code,round){
  if(round==='예선'&&!firstNonEmpty([row.prelim_cup_no,row.cup_no,row.sample_no,row.team_no,row.unique_no]))return '';
  return safeStr(participantRoundNumber_(row,code,round));
}
async function clockRoster_(env,code,round){
  const rows=(await env.DB.prepare('SELECT * FROM participants WHERE competition_code=?').bind(code).all()).results||[];
  const map=new Map();
  for(const row of rows){
    const unit=assignedNumber_(row,code,round);
    if(unit)map.set(unit,map.has(unit)?null:row);
  }
  return map;
}
async function clockBinding_(player,code,round,unit){
  return sha256Hex_(JSON.stringify([code,round,unit,player.id,player.name,player.phone,player.unique_no]));
}
async function pendingClock_(env,code,round,unit){
  const key=preclockKey_(code,round,unit);
  const raw=(await env.DB.prepare('SELECT setting_value FROM system_settings WHERE setting_key=?').bind(key).first())?.setting_value;
  if(!raw)return {key,raw:null};
  const player=(await clockRoster_(env,code,round)).get(unit);
  const info=parseJson(raw,{});
  if(!player||info.binding!==await clockBinding_(player,code,round,unit))return {key,raw,stale:true};
  return {key,raw,info,player};
}
async function officialClock_(env,request,actorArg,save) {
  const code=safeStr(request?.code).toUpperCase(),round=safeStr(request?.round);
  if(!['KBC','MOB'].includes(code)||!['예선','본선','결선'].includes(round))return {success:false,message:'대회와 라운드를 확인해주세요.'};
  const auth=await requireActorForCode_(env,actorArg,code,RULING_DENIED_);
  if(!auth.ok)return auth.res;
  if(!canRuleScore_(auth.actor,code)||auth.actor._paperEntry)return {success:false,message:RULING_DENIED_};
  const entries=(await env.DB.prepare('SELECT id,competition_code,round,unit,mode,role,review_status,disqualified,disqualification_reason,total_score,payload_json FROM scores WHERE competition_code=? AND round=? ORDER BY id').bind(code,round).all()).results||[];
  const groups=new Map();
  for(const row of entries){
    if(isCalibrationMode_(row.mode)||returnedEvaluation_(row)||!row.unit)continue;
    const info=clockFields_(row),key=safeStr(row.unit);
    const priority=info.owner?4:info.dq?3:info.penalty?2:info.time?1:0;
    if(!groups.has(key)||groups.get(key).priority<priority)groups.set(key,{row,info,priority});
  }
  const roster=await clockRoster_(env,code,round);
  const prefix=preclockKey_(code,round,'');
  const pending=new Map(((await env.DB.prepare('SELECT setting_key,setting_value FROM system_settings WHERE setting_key GLOB ?').bind(prefix+'*').all()).results||[])
    .map(r=>[r.setting_key.slice(prefix.length),r.setting_value]));
  const occupied=new Set(entries.filter(r=>!isCalibrationMode_(r.mode)).map(r=>safeStr(r.unit)));
  await Promise.all([...roster].map(async ([unit,player])=>{
    if(!player||occupied.has(unit)||(save&&unit!==safeStr(request.unit)))return;
    const binding=await clockBinding_(player,code,round,unit);
    const raw=pending.get(unit)??null,saved=parseJson(raw,{});
    const stale=!!raw&&saved.binding!==binding;
    const info=raw&&!stale?saved:{time:'',penalty:0,dq:false,reason:''};
    groups.set(unit,{info,player,binding,raw,stale,revision:await sha256Hex_(JSON.stringify([binding,raw]))});
  }));
  if(!save){
    const list=await Promise.all([...groups].map(async ([unit,{row,info,stale,revision}])=>({
      unit,time:info.time,penalty:info.penalty,dq:info.dq,reason:info.reason,preliminary:!row,stale:!!stale,revision:revision||await finalEvaluationRevision_(row)
    })));
    return {success:true,list:list.sort((a,b)=>a.unit.localeCompare(b.unit,'ko',{numeric:true}))};
  }
  const group=groups.get(safeStr(request.unit));
  if(!group||request.revision!==(group.revision||await finalEvaluationRevision_(group.row)))return {success:false,message:CLOCK_CONFLICT_};
  const time=safeStr(request.time),seconds=itemEndTimeSeconds_({'경기시간':time});
  if(time&&(!/^\d{1,2}분\s*[0-5]\d(?:\.\d{1,2})?초$/.test(time)||seconds===999999))return {success:false,message:'경기시간을 확인해주세요.'};
  if(!time&&group.info.time)return {success:false,message:'이미 저장된 경기시간을 입력해주세요.'};
  const result=clockResult_(code,round,time?seconds:0);
  const dq=result.dq||request.dq===true,reason=result.dq?'시간 초과':dq?safeStr(request.reason).slice(0,160)||'실격':'';
  if(!group.row){
    if(!dq&&!time)return {success:false,message:'경기시간을 입력하거나 실격 여부를 확인해주세요.'};
    const unit=safeStr(request.unit),key=preclockKey_(code,round,unit);
    const data=JSON.stringify({binding:group.binding,time,penalty:result.penalty,dq,reason,version:uuid()});
    const change=await env.DB.prepare(`INSERT INTO system_settings(setting_key,setting_value,updated_at,updated_by)
      SELECT ?,?,?,? WHERE (SELECT setting_value FROM system_settings WHERE setting_key=?) IS ?
      AND EXISTS(SELECT 1 FROM participants WHERE competition_code=? AND id=? AND updated_at IS ?)
      AND NOT EXISTS(SELECT 1 FROM scores WHERE competition_code=? AND round=? AND unit=? AND COALESCE(json_extract(payload_json,'$.officialRegistration'),1)=1)
      ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,updated_at=excluded.updated_at,updated_by=excluded.updated_by`)
      .bind(key,data,nowIso(),auth.actor.name,key,group.raw,code,group.player.id,group.player.updated_at,code,round,unit).run();
    if(!change.meta.changes)return {success:false,message:CLOCK_CONFLICT_};
    await logSecurityEvent_(env,'OFFICIAL_RULING',auth.actor.name,code+':'+round+':'+unit,'success','평가 전 판정 저장');
    return {success:true,message:'선기록 완료 · 첫 공식 평가에 한 번만 반영됩니다.'};
  }
  const row=group.row,p=parseJson(row.payload_json,{});
  if(!p.rows?.[0]||p.rows.length!==1)return {success:false,message:'개별 평가표를 찾을 수 없습니다.'};
  const original=extractExtraSingleRow_(p,code);
  if(code==='KBC'?!KBC_RATING_SPEC_.some(spec=>firstNumberFromKeys_(original,spec.keys)!==null):!mobExtraComponents_(original).hasRaw){
    return {success:false,message:'세부 점수가 없는 이전 평가입니다. 원본 평가표를 확인해주세요.'};
  }
  const total=writeOfficialClock_(p,code,{time,penalty:result.penalty,dq,reason});
  if(!Number.isFinite(total))return {success:false,message:'개별 점수를 확인해주세요.'};
  const change=await env.DB.prepare('UPDATE scores SET payload_json=?,disqualified=?,disqualification_reason=?,total_score=? WHERE id=? AND competition_code=? AND round=? AND unit=? AND payload_json IS ? AND review_status IS ? AND '+CLOCK_FREE_)
    .bind(JSON.stringify(p),boolInt(dq),reason,total,row.id,code,round,row.unit,row.payload_json,row.review_status,code,round,row.unit,row.id).run();
  if(!change.meta.changes)return {success:false,message:CLOCK_CONFLICT_};
  await logSecurityEvent_(env,'OFFICIAL_RULING',auth.actor.name,code+':'+row.id,'success','선수별 시간·실격 판정 저장');
  return {success:true,message:dq?'실격으로 반영했습니다.':result.penalty?'시간 감점 '+result.penalty+'점을 한 번 반영했습니다.':'정상으로 반영했습니다.'};
}
function scoreFieldWriter_(p,code,index=0){
  const sheet=p.rows[index],headers=dataHeadersForCompetition_(code);
  return (key,value)=>{
    (p.extraFields||={})[key]=value;
    (sheet.extraFields||={})[key]=value;
    const col=headers.indexOf(key);
    if(col>=0&&Array.isArray(sheet.data))sheet.data[col]=value;
  };
}
function writeOfficialClock_(p,code,{time,penalty,dq,reason}){
  const set=scoreFieldWriter_(p,code);
  set('경기시간',time);
  set('시간감점',penalty);
  set('실격여부',dq?'Y':'N');set('실격사유',reason);
  p.disqualified=dq;p.disqualifiedYn=p.dq=dq?'Y':'N';p.dqReason=p.disqualificationReason=reason;
  p.officialClock=1;
  const total=canonicalScoreForPayload_(code,p,0);
  if(!Number.isFinite(total))return null;
  p.totalScore=p.computedTotalScore=total;set('총점',total);
  if(code==='MOB'){
    set('감점 적용 후 점수',dq?0:roundScoreValue_(total-penalty));
    for(const h of ['순위 반영점수','총평가 반영점수'])set(h,dq?0:Math.max(0,roundScoreValue_(total-penalty)));
  }
  return total;
}
function ratingError_(code,fields,previous={}){
  const keys=code==='KCR'?KCR_RATING_KEYS_:code==='KBC'
    ? KBC_RATING_SPEC_.map(s=>s.keys[0])
    : [...MOB_TECH_KEYS_,...MOB_SENS_KEYS_,...MOB_CREATIVE_KEYS_];
  for(const key of keys){
    const raw=fields[key];
    if(raw==null||raw==='')continue;
    const value=Number(raw);
    if(typeof raw!=='number'&&(typeof raw!=='string'||!/^\d+(?:\.\d+)?$/.test(raw.trim())))return key+' 점수를 확인해주세요.';
    if(previous[key]!=null&&previous[key]!==''&&Number(previous[key])===value)continue;
    if(value===0&&(code==='KBC'||key==='Professionalism(시연 전문성)'))continue;
    if(!(value>=1&&value<=5&&Number.isInteger(value*5)))return key+' 점수는 1~5점 사이에서 0.2점 단위로 입력해주세요.';
  }
  return '';
}
async function submitScores(env, payload, signature, request = null, clockRetry=false) {
  const originalClockRequest=!clockRetry&&(['KBC','MOB'].includes(payload?.competitionCode)||payload?.kcac27)?JSON.stringify(payload):null;
  const basePayload = payload || {};
  const initial = inferScorePayload(basePayload);
  if (!initial.code) return { success: false, message: '대회코드를 찾지 못했습니다.' };
  const auth = await requireActorForCode_(env, { judgeToken: basePayload.judgeToken || basePayload.actorToken || '' }, initial.code, '평가 제출 로그인이 만료되었습니다. 다시 로그인 후 제출해주세요.');
  if (!auth.ok) return auth.res;
  const paperContext=auth.actor._paperEntry;
  const paperReplacing=!!paperContext?.replaceExisting;
  if(paperContext&&(initial.code!==paperContext.code||initial.round!==paperContext.round))return {success:false,message:'선택한 평가 라운드에서만 수기 평가를 저장할 수 있습니다.'};
  if(paperContext?.participant){
    const selected=paperContext.participant,rows=Array.isArray(basePayload.rows)?basePayload.rows:[];
    const wrong=rows.some(row=>{const one={...basePayload,rows:[row]};['unit','cupNo','cupNumber','participantNo','participantNumber','teamNo','targetNo','number'].forEach(key=>delete one[key]);return paperUnitKey_(inferScorePayload(one).unit)!==paperUnitKey_(selected.unit);});
    if(!rows.length||wrong||paperUnitKey_(initial.unit)!==paperUnitKey_(selected.unit)||(initial.code!=='KCAC'&&rows.length!==1)||(basePayload.participantId&&Number(basePayload.participantId)!==Number(selected.row.id)))return {success:false,message:'처음 선택한 선수의 평가만 저장할 수 있습니다. 입력 내용은 유지됩니다. 다른 선수는 팀장 화면에서 선택해주세요.'};
    if(paperContext.ktccStage&&rows.some((row,i)=>safeStr(extractExtraSingleRow_(basePayload,'KTCC',i)['토너먼트 단계'])!==paperContext.ktccStage))return {success:false,message:'처음 선택한 KTCC 경기 단계의 평가만 저장할 수 있습니다.'};
    basePayload.participantId=Number(selected.row.id);
  }
  if(paperContext&&isCalibrationMode_(initial.mode)&&!(initial.code==='MOB'&&isHeadRole_(auth.actor.role)))return {success:false,message:'수기 입력은 공식 대회평가에만 사용할 수 있습니다.'};
  if(paperContext)signature='';
  if(['KBC','MOB','KCR'].includes(initial.code)){
    for(let i=0;i<(basePayload.rows?.length||1);i++){
      const message=ratingError_(initial.code,extractExtraSingleRow_(basePayload,initial.code,i));
      if(message)return {success:false,message};
    }
  }
  const actorName = safeStr(auth.actor && (auth.actor.name || auth.actor.judgeName || auth.actor.operatorName));
  const actorPhone = normalizePhone(auth.actor && auth.actor.phone);
  const actorIdentityKey = operatorIdentityKey_(actorName, actorPhone);
  const actorRoleMap = auth.actor && auth.actor.roleMap && typeof auth.actor.roleMap === 'object' ? auth.actor.roleMap : {};
  const actorTeamMap = auth.actor && auth.actor.teamMap && typeof auth.actor.teamMap === 'object' ? auth.actor.teamMap : {};
  const actorRole = safeStr(actorRoleMap[initial.code] || (auth.actor && (auth.actor.role || auth.actor.judgeRole || auth.actor.operatorRole)));
  const actorTeam = Object.prototype.hasOwnProperty.call(actorRoleMap,initial.code) ? safeStr(actorTeamMap[initial.code]) : actorTeamForCompetition_(auth.actor,initial.code);
  if(paperContext&&initial.code==='MOB'&&isHeadRole_(actorRole)){
    basePayload.mode='MOB 헤드 켈리브레이션';basePayload.evalMode=basePayload.mode;
  }
  if(initial.code==='KTCC'&&!hasManageAccess(auth.actor,'KTCC')&&(Array.isArray(basePayload.rows)?basePayload.rows:[]).some((row,i)=>safeStr(extractExtraSingleRow_(basePayload,'KTCC',i)['진출판정']))) {
    return {success:false,message:'진출 판정은 KTCC 팀장·관리자만 변경할 수 있습니다. 평가 내용은 유지됩니다.'};
  }
  const requestedEvaluationCategory = scoreEvaluationCategoryKey_(basePayload.mode || basePayload.evalMode || initial.mode);
  if (initial.code === 'KBC' && requestedEvaluationCategory !== 'competition') {
    return { success:false, message:'KBC는 별도 켈리브레이션 없이 공식 대회평가만 저장합니다. 대회평가 화면에서 다시 제출해주세요.' };
  }
  if (initial.code === 'KCAC' && requestedEvaluationCategory !== 'competition') {
    return { success:false, message:'KCAC는 별도 켈리브레이션 없이 공식 대회평가만 저장합니다.' };
  }
  const panelRaw=initial.code==='KCAC'?await kcacPanel27_(env):'';
  const panel27=parseJson(panelRaw,null)||(initial.code==='KCAC'&&basePayload.kcac27?{direct:true}:null);
  let kcContext=null,kcPlayer=null,kcPhotoKey='';
  if(initial.code==='KCAC'&&!!basePayload.kcac27!==!!panel27)return {success:false,message:'KCAC 2027 심사팀 배정과 최신 평가표를 확인해주세요.'};
  if (initial.code === 'KCAC' && !panel27 && !hasManageAccess(auth.actor, 'KCAC') && !/헤드|head/i.test(actorRole)) {
    return { success:false, message:'KCAC 예선·결선 공식 평가는 등록된 헤드 심사위원이 진행합니다.' };
  }
  const receiptInfo = await scoreSubmissionReceipt_(env, initial.code, basePayload.clientSubmissionId, actorIdentityKey);
  if (receiptInfo.receipt && Number(receiptInfo.receipt.inserted || 0) > 0) {
    return {
      success:true,
      message:'이미 안전하게 저장된 동일 전체제출입니다.',
      inserted:Number(receiptInfo.receipt.inserted || 0),
      skipped:0,
      idempotent:true,
      completedAt:safeStr(receiptInfo.receipt.completedAt)
    };
  }
  const submitKey = 'submit:' + initial.code + ':' + await sha256Hex_((auth.actor.phone || '') + ':' + (basePayload.judgeToken || '') + ':' + (clientIp_(request) || ''));
  const lim = await rateLimit_(env, submitKey, 60, 60);
  if (!lim.ok) return { success: false, message: '제출 요청이 너무 많습니다. 잠시 후 다시 시도해주세요.' };
  const rows = Array.isArray(basePayload.rows) ? basePayload.rows : [];
  if (initial.code === 'KCR' && rows.length > 20) {
    return { success:false, message:'KCR은 기록 안전을 위해 한 번에 최대 20개 컵까지 제출할 수 있습니다. 범위를 나누어 진행해주세요.' };
  }
  const cfg = paperEntryConfig_(await readEvaluationCompetition_(env,initial.code),auth.actor);
  if(paperContext?.liveKcac&&!cfg?.is_active)return {success:false,message:'대회가 닫혀 있습니다. 입력은 유지됩니다.'};
  if (cfg && Number(cfg.is_active) === 0 && requestedEvaluationCategory === 'competition' && !paperContext && (cfg.evaluation||!hasManageAccess(auth.actor, initial.code))) {
    return { success:false, message:'현재 대회가 닫혀 있어 새 평가를 제출할 수 없습니다. 입력 내용은 유지됩니다. 운영팀장에게 대회 오픈 상태를 확인해주세요.' };
  }
  const requestedRound = safeStr(initial.round);
  if(!requestedRound&&cfg?.evaluation&&!paperContext&&requestedEvaluationCategory==='competition')return {success:false,message:'평가 라운드를 확인할 수 없습니다. 입력은 유지되며 평가 화면을 다시 열어주세요.'};
  if (requestedRound && cfg && normalizeRoundForCompetition_(initial.code, requestedRound) !== normalizeRoundForCompetition_(initial.code, cfg.current_round)) {
    return { success:false, message:'평가를 시작한 라운드와 현재 운영 라운드가 다릅니다. 입력 내용은 유지됩니다. 운영팀장에게 라운드를 확인한 뒤 다시 제출해주세요.' };
  }
  const submitRound = initial.code === 'KCR'
    ? normalizeRoundForCompetition_('KCR', initial.round || (cfg && cfg.current_round) || '예선')
    : safeStr(initial.round || (cfg && cfg.current_round) || '예선');
  if (initial.code === 'KCR') basePayload.round = submitRound;
  if(['MOC','KTCC'].includes(initial.code))for(let i=0;i<rows.length;i++){
    const error=placardError_(initial.code,extractExtraSingleRow_(basePayload,initial.code,i),submitRound);
    if(error)return {success:false,message:error};
  }
  if(submitRound==='본선'&&plannedFinalFormat(cfg)==='direct')return {success:false,message:'MOC는 예선과 결선만 운영합니다.'};
  if(submitRound==='결선'&&plannedFinalFormat(cfg)==='seed'){
    return {success:false,message:'IKRC 결선은 로스팅 평가 대신 Seed to Cup 운영에서 입력해주세요.'};
  }
  if(initial.code==='KTCC'&&submitRound==='결선'){
    const points=plannedFinalFormat(cfg)==='points';
    for(const [index,row] of rows.entries()){
      const data=extractExtraSingleRow_(basePayload,'KTCC',index);
      if(points!== (data['결선 방식']==='점수 순위')||points&&['토너먼트 단계','상대팀','상대팀ID','매치번호','진출판정'].some(key=>safeStr(data[key])))
        return {success:false,message:'KTCC 결선 방식이 다릅니다. 평가표를 다시 열어주세요.'};
    }
  }
  if(initial.code==='KTCC'&&submitRound!=='예선')for(let i=0;i<rows.length;i++){const error=await ktccOpponentError_(env,basePayload,i);if(error)return {success:false,message:error};}
  if(initial.code==='KBC'&&submitRound==='결선'&&cfg?.evaluation&&!paperContext){
    const finalist=Number(basePayload.participantId)>0&&await env.DB.prepare("SELECT id FROM participants WHERE competition_code='KBC' AND id=? AND final_cup_no=?").bind(Number(basePayload.participantId),initial.unit).first();
    if(!finalist)return {success:false,message:'결선 진출 명단에 배정된 선수만 평가할 수 있습니다. 입력한 점수와 코멘트는 유지됩니다.'};
  }
  if (initial.code === 'KBC' && submitRound === '본선') {
    const registered = (await env.DB.prepare("SELECT * FROM participants WHERE competition_code='KBC' AND COALESCE(main_cup_no,'')<>''").all()).results || [];
    const eventDate=paperContext?.eventDate||(!paperContext?cfg?.evaluation?.eventDate:'');
    if(eventDate){
      if(!paperContext&&normalizeEffectiveDate_(basePayload.evaluationDate)!==eventDate)return {success:false,message:'운영 중인 본선 날짜가 바뀌었습니다. 입력 내용은 유지됩니다.'};
      for(let index=0;index<rows.length;index++){
        const item=extractExtraSingleRow_(basePayload,'KBC',index),unit=participantEvaluationCompletionUnitKey_('KBC',itemNumber_(item)||(index===0?initial.unit:''));
        const matches=registered.filter(p=>participantEvaluationCompletionUnitKey_('KBC',p.main_cup_no)===unit);
        if(matches.length!==1||kbcAssignedEvaluationDate_(matches[0],cfg)!==eventDate)return {success:false,message:'선택한 본선 날짜에 배정된 선수만 제출할 수 있습니다. 점수와 코멘트는 유지됩니다.'};
      }
      basePayload.evaluationDate=eventDate;
    }else if (registered.length && (safeStr(basePayload.operatingDay) || kbcMainDay_(parseJson(cfg && cfg.option_settings, {}).kbcMainDay) || registered.some(p=>participantScheduleForRound_(p,'본선').day))) {
      const configuredDay = kbcMainDay_(parseJson(cfg && cfg.option_settings, {}).kbcMainDay);
      const declaredDay = kbcMainDay_(basePayload.operatingDay);
      const selectedDay = declaredDay || configuredDay;
      if (!selectedDay) return {success:false,message:'본선 일차를 선택해주세요. 입력 내용은 유지됩니다.'};
      if (!paperContext && (cfg?.evaluation||!hasManageAccess(auth.actor, 'KBC')) && configuredDay && selectedDay !== configuredDay) return {success:false,message:'현재 운영 중인 본선 일차가 변경되었습니다. 입력 내용은 유지되며 운영팀장에게 확인해주세요.'};
      for (let index=0; index<rows.length; index++) {
        const item = extractExtraSingleRow_(basePayload, 'KBC', index);
        const unit = participantEvaluationCompletionUnitKey_('KBC', itemNumber_(item) || (index===0 ? initial.unit : ''));
        const matches = registered.filter(p => participantEvaluationCompletionUnitKey_('KBC',p.main_cup_no)===unit);
        if (matches.length!==1 || participantScheduleForRound_(matches[0],'본선').day!==selectedDay) return {success:false,message:'선택한 본선 일차에 배정된 선수만 제출할 수 있습니다. 점수와 코멘트는 유지됩니다.'};
        rows[index].extraFields = {...(rows[index].extraFields || {}),'본선일차':selectedDay};
      }
      basePayload.operatingDay = selectedDay;
    }
  }
  let kcacSplitFinal = false;
  if(panel27){
    const players=(await env.DB.prepare("SELECT * FROM participants WHERE competition_code='KCAC' ORDER BY id").all()).results;
    const unit=normalizeKcacParticipantUnit_(initial.unit);
    const match=kcac27Assignments_(players,panel27,submitRound,auth.actor)?.get(unit);
    const input=basePayload.kcac27;
    if(match&&panel27.direct){
      const rows=await env.DB.prepare("SELECT payload_json FROM scores WHERE competition_code='KCAC' AND round=? AND unit=?").bind(submitRound,unit).all();
      const votes=rows.results.map(r=>parseJson(r.payload_json,{}).kcac27).filter(Boolean);
      Object.assign(match,kcacDirectSeat_(auth.actor,submitRound,votes));
      if(!match.seat)return {success:false,message:'이 컵은 해당 역할의 평가가 완료됐습니다. 다른 컵을 선택해주세요.'};
      if(/^(pattern|sensory)[12]$/.test(input.seat)&&match.seat.slice(0,-1)===input.seat.slice(0,-1))input.seat=match.seat;
    }
    if(!match?.seat||match.seat!==input.seat||match.team!==input.team||match.order!==input.order||
       match.row.id!==basePayload.participantId||!requestedRound||rows.length!==1)
      return {success:false,message:'본인의 담당과 선수 배정을 다시 확인해주세요. 입력은 유지됩니다.'};
    kcPlayer=match.row;
    kcPhotoKey=await artworkKey(kcPlayer,submitRound,sha256Hex_);
    const photo=await env.DB.prepare('SELECT updated_at FROM system_settings WHERE setting_key=?').bind(kcPhotoKey).first();
    const photoRevision=photo?.updated_at||'';
    if((basePayload.photoRevision??'')!==photoRevision)return {success:false,stale:true,message:artChanged};
    kcContext={seat:match.seat,team:match.team,operator:match.operator,round:submitRound,order:match.order,playerId:kcPlayer.id,photoRevision};
    // Never trust browser totals, deductions, role, hidden columns or other competitors' data.
    const safe={competitionCode:'KCAC',mode:'judge',round:submitRound,unit,participantId:kcPlayer.id,clientSubmissionId:safeStr(basePayload.clientSubmissionId),officialRegistration:1};
    try{applyKcac27_(safe,input,kcContext);}catch(e){return {success:false,message:e.message};}
    if(submitRound==='예선'&&input.decision&&!paperReplacing)return {success:false,message:'세 명 모두 채점을 마친 뒤 헤드 판정을 진행해주세요.'};
    Object.keys(basePayload).forEach(k=>delete basePayload[k]);
    Object.assign(basePayload,safe);
    rows[0]=safe.rows[0];
  }
  if (!panel27 && initial.code === 'KCAC' && roundName_(submitRound) === '결선') {
    const panelMode=parseJson(cfg && cfg.option_settings,{}).kcacFinalPanelMode;
    const assigned=kcacFinalRoleScope_(actorRole);
    if (panelMode==='split-four-heads-160' || assigned) {
      kcacSplitFinal = true;
      const allowed=hasManageAccess(auth.actor,'KCAC');
      if (!allowed && !assigned) return {success:false,message:'관리자에게 KCAC 결선 담당 평가 배정을 요청해주세요. 입력 내용은 유지됩니다.'};
      if (rows.length!==1) return {success:false,message:'KCAC 결선은 배정된 한 잔만 제출합니다. 기존 입력은 유지되며 담당 평가 화면에서 확인해주세요.'};
      const item=extractExtraSingleRow_(basePayload,'KCAC',0),scope=kcacFinalItemScope_(item);
      if (!scope || (kcacIsPatternItem_(item)&&kcacIsSensoryItem_(item)) || (!allowed && scope!==assigned)) return {success:false,message:'본인에게 배정된 KCAC 결선 평가만 제출할 수 있습니다. 입력 내용은 유지됩니다.'};
      rows[0].extraFields={...(rows[0].extraFields||{}),'결선 심사방식':'4인 합산 160점','창작주제':'동물'};
    }
  }
  if (initial.code === 'MOB' && !paperContext && !hasManageAccess(auth.actor, 'MOB')) {
    const automatic=cfg?.evaluation?.mode==='schedule'&&submitRound==='예선';
    const participantRows=automatic?(await env.DB.prepare('SELECT * FROM participants WHERE competition_code=? ORDER BY id').bind('MOB').all()).results||[]:null;
    const mobParticipantDate = mobEvaluationParticipantDate_(cfg,participantRows||[]);
    if (mobParticipantDate) {
      const candidates=participantRows||(await env.DB.prepare('SELECT * FROM participants WHERE competition_code=? ORDER BY id').bind('MOB').all()).results||[];
      const validParticipant = candidates.some(row => {
        if (safeStr(participantRoundNumber_(row, 'MOB', submitRound)) !== safeStr(initial.unit)) return false;
        return participantScheduleForRound_(row,'예선').date === mobParticipantDate;
      });
      if (!validParticipant) {
        return { success:false, message:`현재 MOB 평가 참가자 표시일은 ${mobParticipantDate}입니다. 평가 화면을 새로고침하고 오늘 참가자를 다시 선택해주세요.` };
      }
    }
  }
  if (initial.code === 'IKRC') {
    const rosterError = await ikrcFinalJudgeAccessError_(env, auth.actor, submitRound, requestedEvaluationCategory);
    if (rosterError) return rosterError;
    const stationValidation = validateIkrcStationSubmission_(basePayload, cfg);
    if (!stationValidation.ok) return { success:false, message:stationValidation.message };
    // 현장에서는 같은 심사위원이 운영팀장의 안내에 따라 여러 스테이션을 순차 평가할 수 있습니다.
    // 제출 기록은 아래 stationId/label/prefix와 샘플 번호로 분리되며, 동일 스테이션의 중복 제출만 차단합니다.
    basePayload.stationId = stationValidation.station.id;
    basePayload.stationLabel = stationValidation.station.label;
    basePayload.stationPrefix = stationValidation.station.prefix;
    basePayload.stationScopeKey = stationValidation.station.id;
    basePayload.stationSampleCount = stationValidation.expectedUnits.length;
    rows.forEach(row => {
      if (!row || typeof row !== 'object') return;
      if (!row.extraFields || typeof row.extraFields !== 'object') row.extraFields = {};
      row.extraFields['스테이션'] = stationValidation.station.label;
      row.extraFields['스테이션코드'] = stationValidation.station.prefix;
    });
  }
  if (initial.code === 'KCR') {
    const own = await kcrOwnCompletionRows_(env, auth.actor, submitRound);
    let stationValidation;
    if(basePayload.directCalibration===true){
      const station=kcrPracticeSession_(own,submitRound);
      if(paperContext||initial.mode!=='KCR 켈리브레이션'||!requestedRound||basePayload.stationId!==station.id)
        return {success:false,message:'켈리브레이션 날짜와 라운드를 확인한 뒤 다시 열어주세요.'};
      const expectedUnits=rows.map((_,i)=>String(station.firstCup+i));
      if(!rows.length||rows.some((row,i)=>!Array.isArray(row?.data)||safeStr(row.data[0])!==expectedUnits[i]||
        inferScorePayload({...basePayload,rows:[row]}).unit!==expectedUnits[i]))
        return {success:false,message:'이미 제출했거나 순서가 다른 컵입니다. 켈리브레이션을 다시 열어주세요.'};
      stationValidation={station,expectedUnits};
    }else{
      const completedUnits = paperReplacing?new Set():kcrCompletedUnits_(own, isCalibrationMode_(basePayload.mode || basePayload.evalMode), basePayload);
      const participantRows = await env.DB.prepare('SELECT * FROM participants WHERE competition_code=? ORDER BY id').bind('KCR').all();
      const registeredNumbers = new Set((participantRows.results || [])
        .map(row => safeStr(participantRoundNumber_(row, 'KCR', submitRound)))
        .filter(Boolean));
      const pendingPrelimAssignments = submitRound === '예선' && (participantRows.results || []).some(kcrPrelimPending_);
      stationValidation = validateKcrStationSubmission_(basePayload, cfg, completedUnits, pendingPrelimAssignments ? registeredNumbers : null);
      if (!stationValidation.ok) return {success:false, duplicate:!!stationValidation.duplicate, message:stationValidation.message};
      const missingParticipantNumbers = stationValidation.expectedUnits.filter(unit => !registeredNumbers.has(safeStr(unit)));
      if (missingParticipantNumbers.length) {
        return {
          success:false,
          message:`${stationValidation.station.label}에 선수등록과 일치하지 않는 참가자번호가 있습니다: ${missingParticipantNumbers.join(', ')}. 참가자번호 범위를 다시 저장해주세요.`
        };
      }
    }
    basePayload.stationId = stationValidation.station.id;
    basePayload.stationLabel = stationValidation.station.label;
    basePayload.stationPrefix = stationValidation.station.prefix;
    basePayload.stationProcess = stationValidation.station.process;
    if (isCalibrationMode_(basePayload.mode || basePayload.evalMode)) {
      basePayload.mode = stationValidation.station.practice ? 'KCR 켈리브레이션' : 'KCR 스테이션 켈리브레이션';
      basePayload.evalMode = basePayload.mode;
    }
    basePayload.stationSampleCount = stationValidation.expectedUnits.length;
    rows.forEach(row => {
      if (!row || typeof row !== 'object') return;
      if (!row.extraFields || typeof row.extraFields !== 'object') row.extraFields = {};
      row.extraFields['스테이션'] = stationValidation.station.label;
      row.extraFields['스테이션코드'] = stationValidation.station.prefix;
      if(stationValidation.station.practice)row.extraFields['켈리브레이션범위']='공통';
      if (!isCalibrationMode_(basePayload.mode)) row.extraFields['프로세스'] = stationValidation.station.process;
    });
  }
  // KCR/IKRC는 한 번에 여러 컵/샘플을 제출하므로, 디브리핑·순위 매칭을 위해 컵/샘플별로 분리 저장합니다.
  // KCAC는 여러 잔이 한 선수의 한 세트 점수라서 한 제출로 유지합니다.
  const shouldSplit = ['KCR','IKRC'].includes(initial.code) && rows.length > 1;
  const payloads = shouldSplit
    ? rows.map((row, idx) => {
        const one = Object.assign({}, basePayload, {
          rows: [row],
          originalRowCount: rows.length,
          originalRowIndex: idx + 1
        });
        // 여러 컵/샘플을 분리할 때 제출 전체의 대표값이 개별 행 값을 덮어쓰면 안 됩니다.
        // 컵 번호·참가자명·총점은 각 row에서 다시 추론하고 계산합니다.
        [
          'unit','cupNo','cupNumber','participantNo','participantNumber','teamNo','targetNo','number',
          'participantName','playerName','teamName',
          'totalScore','total','finalScore','subtotalScore','subtotal','computedTotalScore'
        ].forEach(key => { delete one[key]; });
        return one;
      })
    : [basePayload];
  let inserted = 0, skipped = 0;
  const atomicInsertStatements = [];
  let hasClockClaim=false;
  let preclock=null;
  const paperSnapshots=new Map(),paperUnitSnapshots=new Map(),paperParticipantGuards=new Map(),paperDeletes=[],paperSelectionDeletes=[],paperSelectionGuards=[],paperSeen=new Set();
  const duplicateCutoff = new Date(Date.now() - 20 * 1000).toISOString();
  for (const rawPayload of payloads) {
    const onePayload = Object.assign({}, rawPayload || {});
    delete onePayload.officialClock;
    delete onePayload._paperReplaceId;
    delete onePayload._paperReplaceTime;
    delete onePayload.paperEntryAudit;
    if(paperContext){
      onePayload.paperEntryAudit={source:paperContext.liveKcac?'kcac-live':'paper-transcription',enteredBy:paperContext.managerName,enteredByIdentity:paperContext.managerIdentity,enteredAt:nowIso(),judgeOperatorId:paperContext.targetId};
      for(const field of ['signature','signatureBase64','signatureData'])delete onePayload[field];
      for(const row of onePayload.rows||[]){for(const field of ['서명','signature','signatureBase64','signatureData'])if(row.extraFields)delete row.extraFields[field];const index=dataHeadersForCompetition_(initial.code).indexOf('서명');if(index>=0&&row.data?.length>index)row.data[index]='';}
    }
    // 제출자 식별값과 역할은 로그인 세션의 최신 운영계정 정보를 기준으로 고정합니다.
    // 오래 열린 화면이나 변조된 요청이 다른 심사위원 이름/역할로 저장되는 것을 방지합니다.
    if (actorName) {
      onePayload.judgeName = actorName;
      onePayload.operatorName = actorName;
    }
    if (actorPhone) {
      onePayload.judgePhone = actorPhone;
      onePayload.operatorPhone = actorPhone;
    }
    if (actorIdentityKey) {
      onePayload.operatorIdentityKey = actorIdentityKey;
      onePayload.judgeIdentityKey = actorIdentityKey;
    }
    if (actorRole) {
      onePayload.judgeRole = actorRole;
      onePayload.role = actorRole;
    }
    const evaluationCategory = scoreEvaluationCategoryKey_(onePayload.mode || onePayload.evalMode || initial.mode);
    if (safeStr(initial.code).toUpperCase() === 'IKRC' && evaluationCategory === 'calibration:all') {
      return { success:false, message:'IKRC 전체 켈리브레이션은 운영하지 않습니다. 켈리브레이션용 스테이션을 선택해주세요.' };
    }
    const stationTeam = ['KCR','IKRC'].includes(initial.code) ? safeStr(onePayload.stationLabel || basePayload.stationLabel) : '';
    const securedTeam = kcContext?.team || (evaluationCategory === 'calibration:all' ? '전체 켈리브레이션팀' : (stationTeam || actorTeam));
    if(kcContext)onePayload.judgeRole=onePayload.role=onePayload.rows[0].extraFields['담당']+' 심사위원';
    if (securedTeam) {
      onePayload.team = securedTeam;
      onePayload.teamGroup = securedTeam;
    }
    onePayload.actorType = auth.actor && (auth.actor.type || auth.actor.accountType) || '';
    if (onePayload.judge && typeof onePayload.judge === 'object') {
      onePayload.judge = Object.assign({}, onePayload.judge, { name: actorName, phone: actorPhone, role: actorRole, teamGroup: securedTeam || actorTeam, operatorIdentityKey: actorIdentityKey });
      delete onePayload.judge.judgeToken;
      delete onePayload.judge.actorToken;
      delete onePayload.judge.operatorToken;
      delete onePayload.judge.token;
    }
    // 인증 토큰은 평가 데이터가 아니므로 세션 검증 후 DB payload에 보관하지 않습니다.
    delete onePayload.judgeToken;
    delete onePayload.actorToken;
    delete onePayload.operatorToken;
    delete onePayload.adminToken;
    delete onePayload.sessionToken;
    delete onePayload.token;
    if (!onePayload.round && !onePayload.currentRound && submitRound) onePayload.round = submitRound;
    if (!kcContext && !canRuleScore_(auth.actor,initial.code) && hasManualRuling_(onePayload,initial.code,onePayload.round||onePayload.currentRound||submitRound)) {
      return {success:false,message:RULING_DENIED_};
    }
    applyMocTimeDisqualificationToPayload_(onePayload, onePayload.round || onePayload.currentRound || submitRound);
    const x0 = inferScorePayload(onePayload);
    if (!x0.code) continue;
    const total = canonicalScoreForPayload_(x0.code, onePayload, 0);
    const x = Object.assign({}, x0, { round: safeStr(x0.round || submitRound || '예선'), total: total !== null && total !== undefined ? total : x0.total });
    if (x.code === 'KCAC') {
      x.unit = normalizeKcacParticipantUnit_(x.unit);
      onePayload.unit = x.unit;
    }
    onePayload.totalScore = x.total;
    onePayload.computedTotalScore = x.total;
    onePayload.currentRound = x.round;
    if (!x.unit) return { success: false, message: '참가자번호/컵번호/샘플번호/팀번호를 찾지 못했습니다. 번호 입력을 확인해주세요.' };
    delete onePayload.finalReview;
    delete onePayload.finalEvaluationKey;
    if (finalOfficialEvaluation_(x)||paperReplacing||!isCalibrationMode_(x.mode)) {
      if (x.code === 'KBC' && x.round === '결선') {
        const finalists=(await env.DB.prepare("SELECT id,final_cup_no FROM participants WHERE competition_code='KBC' AND COALESCE(final_cup_no,'')<>''").all()).results||[];
        const manualSelection=parseJson(cfg&&cfg.option_settings,{}).kbcFinalSelectionMode==='manual';
        const owner=finalists.find(row=>participantEvaluationCompletionUnitKey_('KBC',row.final_cup_no)===participantEvaluationCompletionUnitKey_('KBC',x.unit));
        if((finalists.length||manualSelection)&&!owner) {
          return {success:false,message:'결선에 배정된 참가자 번호만 평가할 수 있습니다. 선수 선택 목록을 확인해주세요.'};
        }
        if(manualSelection&&(!owner||Number(basePayload.participantId)!==Number(owner.id)))return {success:false,message:'결선 선수 배정이 변경되었습니다. 작성 내용은 유지됩니다. 선수 목록을 새로고침해 본인 평가 대상을 확인해주세요.'};
      }
      const existing=(await env.DB.prepare('SELECT * FROM scores WHERE competition_code=? AND round=? AND unit=?').bind(x.code,x.round,x.unit).all()).results || [];
      if(kcContext){
        const versions=existing.map(row=>parseJson(row.payload_json,{}).kcac27);
      if(versions.some(k=>!k||k.playerId!==kcContext.playerId||k.team!==kcContext.team||k.order!==kcContext.order||
        (k.photoRevision||'')!==kcContext.photoRevision))
          return {success:false,message:'기존 경기와 선수·심사팀 정보가 다릅니다. 배정을 확인해주세요.'};
      if(panel27.direct&&originalClockRequest&&kcContext.seat!=='head'&&versions.some(k=>k.seat===kcContext.seat&&k.operator!==kcContext.operator))
        return submitScores(env,JSON.parse(originalClockRequest),signature,request,true);
      if(versions.some(k=>k.seat===kcContext.seat&&(!paperReplacing||k.operator!==kcContext.operator)))
          return {success:false,duplicate:true,message:'이미 제출한 담당입니다. 평가 내역에서 수정해주세요.'};
        if(x.round==='예선'&&onePayload.kcac27.decision&&versions.filter(v=>v.seat!=='head').length!==2)
          return {success:false,message:'패턴 심사위원 두 명의 채점을 먼저 완료해주세요.'};
      }
      const finalScope=finalSubmissionScope_(x.code,onePayload,x.role);
      const owned=existing.filter(row=>scoreOwnedByActor_(row,auth.actor)&&scoreEvaluationCategoryKey_(row.mode)===scoreEvaluationCategoryKey_(x.mode)&&(['IKRC','KCR'].includes(x.code)||kcacSplitFinal||finalSubmissionScope_(x.code,parseJson(row.payload_json,{}),row.role)===finalScope));
      if(!paperContext&&owned.some(row=>!!parseJson(row.payload_json,{}).paperEntryAudit))return {success:false,message:'팀장·관리자가 최종 반영한 평가입니다. 변경이 필요하면 팀장에게 요청해주세요.'};
      if(paperReplacing){
        const scopeKey=x.unit+'::'+finalScope;if(paperSeen.has(scopeKey))return {success:false,message:'동일한 평가가 중복 입력되었습니다. 참가자와 경기 단계를 확인해주세요.'};paperSeen.add(scopeKey);
        paperUnitSnapshots.set(x.unit,{unit:x.unit,ids:existing.map(row=>Number(row.id))});
        owned.forEach(row=>paperSnapshots.set(Number(row.id),row));
        if(owned.length){const keep=owned.slice().sort((a,b)=>Number(b.id)-Number(a.id))[0];onePayload._paperReplaceId=Number(keep.id);onePayload._paperReplaceTime=keep.submitted_at;owned.filter(row=>Number(row.id)!==Number(keep.id)).forEach(row=>paperDeletes.push(env.DB.prepare('DELETE FROM scores WHERE id=? AND competition_code=?').bind(row.id,x.code)));}
      }
      if (!paperReplacing&&finalOfficialEvaluation_(x)&&owned.length) {
        return {success:false,duplicate:true,message:'이미 평가완료된 기록입니다. 수정이 필요하면 팀장·관리자에게 반려를 요청한 뒤 반려된 평가 수정에서 재제출해주세요.'};
      }
      if (kcacSplitFinal) {
        const panelLimit=finalScope==='pattern'?2:1;
        const samePanel=existing.filter(row=>!isCalibrationMode_(row.mode) && finalSubmissionScope_(x.code,parseJson(row.payload_json,{}),row.role)===finalScope);
        const replacedIds=new Set(paperReplacing?owned.map(row=>Number(row.id)):[]);
        if (samePanel.filter(row=>!replacedIds.has(Number(row.id))).length>=panelLimit) return {success:false,message:'해당 KCAC 결선 평가 영역은 모두 제출되었습니다. 기존 평가를 확인·반려하여 수정해주세요.'};
      }
      if(finalOfficialEvaluation_(x))onePayload.finalEvaluationKey=await sha256Hex_(JSON.stringify([x.code,x.round,x.unit,actorIdentityKey,scoreEvaluationCategoryKey_(x.mode),kcacSplitFinal?'four-head':finalScope]));
    }
    if (x.code === 'KCR') {
      // A judge has one official evaluation per entrant/round. Role, day, process
      // and display label changes cannot create a second vote. Calibration is station-scoped.
      onePayload.kcrEvaluationKey = await sha256Hex_(JSON.stringify([
        'KCR', x.round, actorIdentityKey, x.unit,
        isCalibrationMode_(x.mode) ? ['calibration', safeStr(basePayload.stationId)] : ['competition']
      ]));
    }
    const paperReplaceId=onePayload._paperReplaceId,paperReplaceTime=onePayload._paperReplaceTime;delete onePayload._paperReplaceId;delete onePayload._paperReplaceTime;
    onePayload.officialRegistration=isCalibrationMode_(x.mode)?0:1;
    if(['KBC','MOB'].includes(x.code)&&onePayload.officialRegistration) {
      preclock=await pendingClock_(env,x.code,x.round,x.unit);
      const fields=extractExtraSingleRow_(onePayload,x.code);
      const claim=!!(safeStr(fields['경기시간'])||positivePenaltyValue_(fields['시간감점'])||x.disqualified);
      const old=paperReplaceId&&paperSnapshots.get(paperReplaceId);
      if(old&&parseJson(old.payload_json,{}).officialClock===1){
        // Replacing one judge's sheet must not erase or silently supersede the event ruling.
        const prior=clockFields_(old);
        if(claim && (prior.time!==safeStr(fields['경기시간'])||prior.dq!==!!x.disqualified||prior.reason!==safeStr(x.dqReason)))return {success:false,message:CLOCK_CONFLICT_};
        x.total=writeOfficialClock_(onePayload,x.code,prior);
        if(x.total===null)return {success:false,message:'개별 점수를 확인해주세요.'};
        x.disqualified=prior.dq;x.dqReason=prior.reason;
        hasClockClaim=true;
      }else if(preclock.info){
        const prior=preclock.info;
        if(claim&&(prior.time!==safeStr(fields['경기시간'])||prior.dq!==!!x.disqualified||prior.reason!==safeStr(x.dqReason)))return {success:false,clockConflict:true,message:'선기록한 판정이 있습니다. 판정 없이 점수만 제출한 뒤 선수별 판정에서 확인해주세요.'};
        x.total=writeOfficialClock_(onePayload,x.code,prior);
        if(!Number.isFinite(x.total))return {success:false,message:'개별 점수를 확인해주세요.'};
        x.disqualified=prior.dq;x.dqReason=prior.reason;
        hasClockClaim=true;
      }else if(claim){
        if(!canRuleScore_(auth.actor,x.code))return {success:false,message:RULING_DENIED_};
        const seconds=itemEndTimeSeconds_({'경기시간':fields['경기시간']});
        const rule=clockResult_(x.code,x.round,seconds===999999?0:seconds);
        if ((fields['경기시간']&&seconds===999999)||rule.penalty!==positivePenaltyValue_(fields['시간감점'])||(rule.dq&&!x.disqualified)){
          return {success:false,message:'경기시간과 시간 감점이 일치하지 않습니다. 시간을 다시 확인해주세요.'};
        }
        hasClockClaim=true;
        onePayload.officialClock=1;
      }
    }
    const payloadJson = JSON.stringify(onePayload || {});
    if(paperReplacing&&x.code==='IKRC'){
      const raw={id:paperReplaceId||0,competition_code:x.code,round:x.round,judge_name:x.judgeName,role:x.role,team:x.team,unit:x.unit,payload_json:payloadJson,total_score:x.total};
      const item=rowToReviewItem(raw,x.code,[],x.round);
      const [panelRow]=ikrcApplyFinalPanel_([raw],await loadIkrcFinalPanel_(env),x.round);
      const panelItem=rowToReviewItem(panelRow,x.code,[],x.round);
      // Match the final-panel identity used by ranking/history and also retire any legacy
      // operator selection. Both checks and deletions share the score transaction.
      for(const bucket of new Set([ikrcSelectionBucket_(item),ikrcSelectionBucket_(panelItem)])){
        const token=await ikrcSelectionToken_(bucket),prior=await env.DB.prepare('SELECT payload_json FROM sessions WHERE token=?').bind(token).first();
        paperSelectionGuards.push({token,payload:prior?prior.payload_json:null});paperSelectionDeletes.push(env.DB.prepare('DELETE FROM sessions WHERE token=? AND kind=?').bind(token,IKRC_OFFICIAL_SELECTION_KIND_));
      }
    }
    const payloadBytes = utf8ByteLength_(payloadJson);
    if (payloadBytes > 1750000) {
      return {
        success:false,
        message:'평가 데이터가 안전 저장 용량을 초과했습니다. KCAC 사진은 각 잔의 최신 스냅샷 1개만 남긴 뒤 다시 제출해주세요.',
        payloadTooLarge:true,
        payloadBytes
      };
    }
    if (x.code === 'IKRC'&&!paperReplacing) {
      // 운영 중 역할 표기가 수정되더라도 동일 인물의 동일 샘플 공식평가가 두 표로 저장되면 안 됩니다.
      // 로그인 계정 식별값으로 소유자를 확인하므로 역할 문자열은 중복 조회 조건에서 제외합니다.
      const existingRows = await env.DB.prepare(`SELECT id, mode, role, judge_name, payload_json FROM scores WHERE competition_code=? AND round=? AND unit=? ORDER BY id DESC`)
        .bind(x.code, x.round, x.unit).all();
      const submittedCategory = scoreEvaluationCategoryKey_(x.mode);
      const existingSameCategory = (existingRows.results || []).find(existing =>
        scoreOwnedByActor_(existing, auth.actor) &&
        scoreEvaluationCategoryKey_(existing.mode) === submittedCategory
      );
      if (existingSameCategory) {
        return {
          success:false,
          message:`이미 제출된 IKRC ${x.unit} 평가입니다. 중복 제출하지 말고 검수 화면에서 수정해주세요.`,
          duplicateId:existingSameCategory.id
        };
      }
    }
    if (x.code === 'KCR'&&!paperReplacing) {
      const existingRows = await env.DB.prepare(`SELECT id, mode, role, judge_name, payload_json FROM scores WHERE competition_code=? AND round=? AND unit=? ORDER BY id DESC`)
        .bind(x.code, x.round, x.unit).all();
      const existingSameCategory = (existingRows.results || []).find(existing => {
        const existingPayload = parseJson(existing.payload_json, {});
        return scoreOwnedByActor_(existing, auth.actor)
          && isCalibrationMode_(existing.mode) === isCalibrationMode_(x.mode)
          && (!isCalibrationMode_(x.mode) || kcrReviewStationMatches_({payload:onePayload}, {payload:existingPayload}));
      });
      if (existingSameCategory) {
        return {
          success:false,
          message:`이미 제출된 KCR ${x.unit} 평가입니다. 중복 제출하지 말고 검수 화면에서 수정해주세요.`,
          duplicate:true,
          duplicateId:existingSameCategory.id
        };
      }
    }
    if (x.code === 'MOB' && !isCalibrationMode_(x.mode)&&!paperReplacing) {
      const existingMobRows = await env.DB.prepare(`SELECT id, mode, role, judge_name, payload_json FROM scores WHERE competition_code=? AND round=? AND role=? AND unit=? ORDER BY id DESC`)
        .bind(x.code, x.round, x.role, x.unit).all();
      const submittedCategory = scoreEvaluationCategoryKey_(x.mode);
      const existingMob = (existingMobRows.results || []).find(row =>
        scoreOwnedByActor_(row, auth.actor) &&
        scoreEvaluationCategoryKey_(row.mode) === submittedCategory
      );
      if (existingMob && existingMob.id) {
        return {
          success:false,
          message:'이미 제출된 MOB 평가입니다. 새로 제출하지 말고 내평가검수에서 확인·수정해주세요.',
          duplicateId:existingMob.id
        };
      }
    }
    if (x.code === 'KBC'&&!paperReplacing) {
      const existingKbcRows = await env.DB.prepare(`SELECT id, mode, role, judge_name, payload_json FROM scores WHERE competition_code=? AND round=? AND role=? AND unit=?`)
        .bind(x.code, x.round, x.role, x.unit).all();
      const submittedCategory = scoreEvaluationCategoryKey_(x.mode);
      const existingKbc = (existingKbcRows.results || []).find(row => scoreOwnedByActor_(row, auth.actor) && scoreEvaluationCategoryKey_(row.mode) === submittedCategory);
      if (existingKbc && existingKbc.id) {
        return { success: false, message: '이미 제출된 KBC 평가입니다. 같은 심사위원의 같은 참가자 평가는 검수 화면에서 수정해주세요.', duplicateId: existingKbc.id };
      }
    }
    if (x.code === 'KCAC'&&!paperReplacing) {
      const existingKcacRows = await env.DB.prepare('SELECT id, unit, mode, role, judge_name, payload_json FROM scores WHERE competition_code=? AND round=? ORDER BY id DESC')
        .bind(x.code, x.round).all();
      const submittedCategory = scoreEvaluationCategoryKey_(x.mode);
      const existingKcac = (existingKcacRows.results || []).find(row =>
        normalizeKcacParticipantUnit_(row.unit) === x.unit &&
        scoreOwnedByActor_(row, auth.actor) &&
        (!finalOfficialEvaluation_(x) || finalSubmissionScope_('KCAC',parseJson(row.payload_json,{}),row.role)===finalSubmissionScope_('KCAC',onePayload,x.role)) &&
        scoreEvaluationCategoryKey_(row.mode) === submittedCategory
      );
      if (existingKcac && existingKcac.id) {
        return {
          success:false,
          message:'이미 평가완료된 KCAC 참가자입니다. 중복 제출하지 말고 검수 화면에서 확인·수정해주세요.',
          duplicateId:existingKcac.id
        };
      }
    }
    if (x.code !== 'KCR' && x.code !== 'IKRC') {
      const dup = await env.DB.prepare(`SELECT id FROM scores WHERE competition_code=? AND round=? AND judge_name=? AND unit=? AND payload_json=? AND submitted_at>? LIMIT 1`)
        .bind(x.code, x.round, x.judgeName, x.unit, payloadJson, duplicateCutoff).first();
      if (dup && dup.id) { skipped++; continue; }
    }
    // IKRC 헤드 점수는 비교용으로 보관하고, 순위는 센서리 제출만 반영합니다.
    // 제출 인원은 현장 구성에 따라 달라질 수 있으므로 스테이션 확정과 집계에서 고정 인원수를 강제하지 않습니다.
    const ikrcOfficialHead = x.code === 'IKRC' && !isCalibrationMode_(x.mode) && isHeadRole_(x.role);
    const initialReviewStatus = isCalibrationMode_(x.mode) ? '켈리브레이션' : (paperContext || finalOfficialEvaluation_(x) || ikrcOfficialHead ? '검수완료' : '평가완료');
    const insertVerb = !kcContext && !preclock && !onePayload.officialClock && !finalOfficialEvaluation_(x) && x.code !== 'KCR' && safeStr(onePayload.clientSubmissionId) ? 'INSERT OR IGNORE' : 'INSERT';
    // Validate the selected entrant again inside the atomic insert. A roster
    // change while this request is in flight must never reuse another player's number.
    const guardKbcFinal = x.code === 'KBC' && x.round === '결선' && finalOfficialEvaluation_(x) && Number(basePayload.participantId)>0;
    if(paperReplacing&&guardKbcFinal)paperParticipantGuards.set(Number(basePayload.participantId),{id:Number(basePayload.participantId),number:safeStr(x.unit)});
    const paperGuard=paperContext?paperEntryScoreGuard_(paperContext):null;
    const guardParts=[],guardParams=[];
    if(preclock){
      guardParts.push('(SELECT setting_value FROM system_settings WHERE setting_key=?) IS ?');
      guardParams.push(preclock.key,preclock.raw);
      if(preclock.player){
        guardParts.push('EXISTS(SELECT 1 FROM participants WHERE competition_code=? AND id=? AND updated_at IS ?)');
        guardParams.push(x.code,preclock.player.id,preclock.player.updated_at);
      }
    }
    if(onePayload.officialClock===1){
      guardParts.push(CLOCK_FREE_);
      guardParams.push(x.code,x.round,x.unit,paperReplaceId||0);
    }
    if(kcContext){
      guardParts.push("COALESCE((SELECT setting_value FROM system_settings WHERE setting_key=?),'')=?",
        "EXISTS(SELECT 1 FROM participants WHERE competition_code='KCAC' AND id=? AND updated_at IS ?)",
        "NOT EXISTS(SELECT 1 FROM scores WHERE competition_code='KCAC' AND round=? AND unit=? AND json_extract(payload_json,'$.kcac27.seat')=?)");
      guardParams.push(KCAC_PANEL_27,panelRaw,kcPlayer.id,kcPlayer.updated_at,x.round,x.unit,kcContext.seat);
      if(panel27.direct){
        guardParts.push("NOT EXISTS(SELECT 1 FROM scores WHERE competition_code='KCAC' AND round=? AND unit=? AND json_extract(payload_json,'$.kcac27.operator')=?)");
        guardParams.push(x.round,x.unit,kcContext.operator);
      }
      guardParts.push("COALESCE((SELECT updated_at FROM system_settings WHERE setting_key=?),'')=?");
      guardParams.push(kcPhotoKey,kcContext.photoRevision);
    }
    if(guardKbcFinal){guardParts.push("EXISTS(SELECT 1 FROM participants WHERE competition_code='KBC' AND id=? AND final_cup_no=?)");guardParams.push(Number(basePayload.participantId),safeStr(x.unit));}
    if(paperGuard){guardParts.push('('+paperGuard.sql+')');guardParams.push(...paperGuard.params);}
    const codeValue=guardParts.length?'CASE WHEN '+guardParts.join(' AND ')+' THEN ? ELSE NULL END':'?';
    const insertStatement = paperReplaceId?env.DB.prepare('UPDATE scores SET submitted_at=?,competition_code='+(onePayload.officialClock?codeValue:'?')+',judge_name=?,team=?,role=?,mode=?,unit=?,participant_name=?,total_score=?,disqualified=?,disqualification_reason=?,review_status=?,payload_json=?,signature_data=? WHERE id=? AND competition_code=?')
      .bind(paperReplaceTime,...(onePayload.officialClock?guardParams:[]),x.code,x.judgeName,x.team,x.role,x.mode,x.unit,x.participantName,x.total,boolInt(x.disqualified),x.dqReason,initialReviewStatus,payloadJson,'',paperReplaceId,x.code):env.DB.prepare(`${insertVerb} INTO scores (submitted_at, competition_code, round, judge_name, team, role, mode, unit, participant_name, total_score, disqualified, disqualification_reason, review_status, payload_json, signature_data)
      VALUES (?, ${codeValue}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(nowIso(),...guardParams,x.code, x.round, x.judgeName, x.team, x.role, x.mode, x.unit, x.participantName, x.total, boolInt(x.disqualified), x.dqReason, initialReviewStatus, payloadJson, signature || '');
    if (onePayload.officialClock || paperContext || finalOfficialEvaluation_(x) || x.code === 'IKRC' || x.code === 'KCR' || receiptInfo.token) atomicInsertStatements.push(insertStatement);
    else {
      await insertStatement.run();
      inserted++;
    }
  }
  if (atomicInsertStatements.length) {
    const scoreInsertCount = atomicInsertStatements.length;
    const batchStatements = atomicInsertStatements.slice();
    if(preclock?.info)batchStatements.push(env.DB.prepare('DELETE FROM system_settings WHERE setting_key=? AND setting_value=?').bind(preclock.key,preclock.raw));
    let paperGuardToken='';
    if(paperReplacing){
      paperGuardToken='PAPER_GUARD:'+uuid();const authority=paperEntryScoreGuard_(paperContext),snapshot=[...paperSnapshots.values()].map(row=>({id:row.id,payload:row.payload_json,status:row.review_status,total:row.total_score}));
      const units=[...paperUnitSnapshots.values()];
      const guard=env.DB.prepare(`INSERT INTO sessions(token,kind,payload_json,expires_at,created_at)
        SELECT ?,CASE WHEN (${authority.sql}) AND NOT EXISTS(SELECT 1 FROM json_each(?) p WHERE NOT EXISTS(SELECT 1 FROM scores s WHERE s.id=json_extract(p.value,'$.id') AND s.payload_json IS json_extract(p.value,'$.payload') AND s.review_status IS json_extract(p.value,'$.status') AND s.total_score IS json_extract(p.value,'$.total')))
        AND NOT EXISTS(SELECT 1 FROM json_each(?) u WHERE (SELECT COUNT(*) FROM scores s WHERE s.competition_code=? AND s.round=? AND s.unit=json_extract(u.value,'$.unit'))<>json_array_length(json_extract(u.value,'$.ids')) OR EXISTS(SELECT 1 FROM json_each(u.value,'$.ids') i WHERE NOT EXISTS(SELECT 1 FROM scores s WHERE s.id=i.value AND s.competition_code=? AND s.round=?)))
        AND NOT EXISTS(SELECT 1 FROM json_each(?) g WHERE (SELECT payload_json FROM sessions WHERE token=json_extract(g.value,'$.token')) IS NOT json_extract(g.value,'$.payload'))
        AND NOT EXISTS(SELECT 1 FROM json_each(?) p WHERE NOT EXISTS(SELECT 1 FROM participants WHERE competition_code='KBC' AND id=json_extract(p.value,'$.id') AND final_cup_no=json_extract(p.value,'$.number'))) THEN 'PAPER_ENTRY_GUARD' ELSE NULL END,'{}',?,?`)
        .bind(paperGuardToken,...authority.params,JSON.stringify(snapshot),JSON.stringify(units),initial.code,submitRound,initial.code,submitRound,JSON.stringify(paperSelectionGuards),JSON.stringify([...paperParticipantGuards.values()]),'2035-12-31T23:59:59.000Z',nowIso());
      const before=[guard];
      if(paperSnapshots.size||paperSelectionGuards.some(g=>g.payload))before.push(env.DB.prepare('INSERT INTO sessions(token,kind,payload_json,expires_at,created_at) VALUES(?,?,?,?,?)').bind('PAPER_ARCHIVE:'+uuid(),'PAPER_ENTRY_ARCHIVE',JSON.stringify({competitionCode:initial.code,round:submitRound,enteredBy:paperContext.managerName,enteredAt:nowIso(),previousRows:[...paperSnapshots.values()],previousSelections:paperSelectionGuards}),'2035-12-31T23:59:59.000Z',nowIso()));
      batchStatements.unshift(...before,...paperDeletes,...paperSelectionDeletes);
    }
    if (receiptInfo.token) {
      const receiptPayload = {
        competitionCode:initial.code,
        clientSubmissionId:safeStr(basePayload.clientSubmissionId),
        actorIdentityKey,
        inserted:scoreInsertCount,
        completedAt:nowIso()
      };
      batchStatements.push(env.DB.prepare('INSERT OR REPLACE INTO sessions (token, kind, payload_json, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind(receiptInfo.token, 'SCORE_SUBMISSION_RECEIPT', JSON.stringify(receiptPayload), '2035-12-31T23:59:59.000Z', receiptPayload.completedAt));
    }
    if(paperGuardToken)batchStatements.push(env.DB.prepare('DELETE FROM sessions WHERE token=?').bind(paperGuardToken));
    try {
      await env.DB.batch(batchStatements);
    } catch (error) {
      if(preclock && originalClockRequest && /NOT NULL constraint failed: scores.competition_code|idx_scores_client_submission_unit/i.test(String(error?.message))){
        const latest=await env.DB.prepare('SELECT setting_value FROM system_settings WHERE setting_key=?').bind(preclock.key).first();
        if((latest?.setting_value??null)!==preclock.raw||/idx_scores_client_submission_unit/i.test(String(error?.message)))
          return submitScores(env,JSON.parse(originalClockRequest),signature,request,true);
      }
      if(hasClockClaim&&/NOT NULL constraint failed: scores.competition_code/i.test(String(error?.message)))return {success:false,clockConflict:true,message:'다른 평가에 공식 판정이 있거나 배정이 바뀌었습니다. 판정 없이 점수만 제출하거나 선수별 판정에서 확인해주세요.'};
      if(kcContext&&panel27.direct&&originalClockRequest&&/NOT NULL constraint failed: scores.competition_code/i.test(String(error?.message)))return submitScores(env,JSON.parse(originalClockRequest),signature,request,true);
      if(kcContext&&/NOT NULL constraint failed: scores.competition_code/i.test(String(error?.message)))return {success:false,stale:true,message:artChanged};
      if(paperContext&&/NOT NULL constraint failed: (?:scores.competition_code|sessions.kind)/i.test(String(error&&error.message||error)))return {success:false,stale:true,message:'입력 중 권한·선수 배정 또는 기존 평가가 변경되어 저장하지 않았습니다. 작성 내용은 유지됩니다. 팀장 화면에서 다시 확인해주세요.'};
      if (initial.code === 'KBC' && /NOT NULL constraint failed: scores.competition_code/i.test(String(error && error.message || error))) {
        return {success:false,stale:true,message:'결선 선수 배정이 변경되어 저장하지 않았습니다. 작성 내용은 유지됩니다. 선수 목록을 새로고침해 확인해주세요.'};
      }
      if (finalOfficialEvaluation_({round:submitRound,mode:initial.mode}) && /UNIQUE constraint|idx_scores_final_evaluation_key/i.test(String(error && error.message || error))) {
        return {success:false,duplicate:true,message:'이미 저장된 본·결선 평가입니다. 중복 저장하지 않았습니다. 수정이 필요하면 반려를 요청해주세요.'};
      }
      if (initial.code !== 'KCR' || !/UNIQUE constraint|idx_scores_kcr_evaluation_key|idx_scores_client_submission_unit/i.test(String(error && error.message || error))) throw error;
      // Another tab/device may win between the read check and this atomic batch.
      // The unique index rolls back this entire batch, including its receipt.
      const saved = await scoreSubmissionReceipt_(env, 'KCR', basePayload.clientSubmissionId, actorIdentityKey);
      if (saved.receipt && Number(saved.receipt.inserted || 0) > 0) return {success:true, idempotent:true, inserted:Number(saved.receipt.inserted), skipped:0, message:'이미 안전하게 저장된 동일 전체제출입니다.'};
      return {success:false, duplicate:true, message:'이미 제출된 KCR 평가입니다. 중복 저장하지 않았습니다. 내평가 검수에서 확인·수정해주세요.'};
    }
    inserted += scoreInsertCount;
  }
  if (inserted && initial.code === 'IKRC' && !isCalibrationMode_(initial.mode)) {
    const submittedStationId = safeStr(basePayload.stationId);
    if (submittedStationId) {
      await env.DB.prepare("DELETE FROM sessions WHERE token=? AND kind='IKRC_STATION_FINALIZATION'")
        .bind(ikrcStationFinalizationToken_(submitRound, submittedStationId)).run();
    }
  }
  if (!inserted && skipped) return { success: true, message: '이미 저장된 동일 제출입니다.', inserted: 0, skipped };
  if (!inserted) return { success: false, message: '저장할 평가 데이터가 없습니다.' };
  return { success: true, message: inserted > 1 ? `${inserted}건 저장 완료` : '저장 완료', inserted, skipped };
}

// A review presence is a disposable session, not a change to review status or
// the score. A closed marker prevents an in-flight open/renew from reviving it.
const REVIEW_PRESENCE_MS_ = 55000;
const REVIEW_PRESENCE_ENDED_ = 'REVIEW_PRESENCE_ENDED_V1';
function reviewPresenceScope_(request) {
  const code=safeStr(request?.competitionCode).toUpperCase(),round=safeStr(request?.round);
  return COMPETITION_ROUNDS[code]?.includes(round)?{code,round,kind:`REVIEW_PRESENCE_V1:${code}:${round}`} : null;
}
async function setReviewPresence_(env,request,actorArg) {
  const scope=reviewPresenceScope_(request),lease=safeStr(request?.lease),action=safeStr(request?.action);
  const invalid={success:false,message:'검수 중 표시 요청을 확인해주세요.'};
  if(!scope||!/^[a-f0-9-]{36}$/i.test(lease)||!['open','renew','close'].includes(action))return invalid;
  const {code,round,kind}=scope;
  const auth=await requireActorForCode_(env,actorArg,code);
  if(!auth.ok)return auth.res;
  const actor=auth.actor;
  if(!actor.judgeToken||actor._paperEntry)return invalid;
  const key='REVIEW_PRESENCE:'+await sha256Hex_(JSON.stringify([actor.judgeToken,kind,lease]));
  const stamp=nowIso(),expires=new Date(Date.now()+REVIEW_PRESENCE_MS_).toISOString();
  if(action==='close') {
    await env.DB.prepare(`INSERT INTO sessions(token,kind,payload_json,expires_at,created_at) VALUES(?,?,'{}',?,?)
      ON CONFLICT(token) DO UPDATE SET kind=excluded.kind,payload_json='{}',expires_at=excluded.expires_at`)
      .bind(key,REVIEW_PRESENCE_ENDED_,expires,stamp).run();
    return {success:true};
  }
  if(action==='renew') {
    const result=await env.DB.prepare('UPDATE sessions SET expires_at=? WHERE token=? AND kind=? AND expires_at>?')
      .bind(expires,key,kind,stamp).run();
    return {success:true,active:Number(result.meta?.changes)===1};
  }
  if(!Array.isArray(request.rows)||!request.rows.length||request.rows.length>40)return invalid;
  const ids=[...new Set(request.rows.map(ref=>parseReviewRowRef_(ref).id))];
  if(ids.some(id=>!Number.isSafeInteger(id)||id<=0))return invalid;
  const manager=reviewManageAllowed_(actor,code,actorArg);
  const cfg=await env.DB.prepare('SELECT current_round,option_settings FROM competitions WHERE code=?').bind(code).first();
  const stationScope=code==='IKRC'&&manager?ikrcReviewScopeForRounds_(actor,cfg):null;
  const closedStations=code==='KCR'?kcrClosedPrelimStations_(cfg):[];
  const {results=[]}=await env.DB.prepare('SELECT * FROM scores WHERE competition_code=? AND id IN (SELECT value FROM json_each(?))')
    .bind(code,JSON.stringify(ids)).all();
  const canOpen=row=>{
    const payload=parseJson(row.payload_json,{}),effectiveRound=firstNonEmpty([row.round,payload.round,payload.currentRound,cfg?.current_round]);
    if(effectiveRound!==round||isCalibrationMode_(row.mode||payload.mode)|| !canReviewScoreRow_(row,actor,code,manager))return false;
    if(stationScope&&!stationScope.allows(row)||closedStations.length&&kcrClosedScore_(row,closedStations))return false;
    if(manager)return true;
    const returned=returnedEvaluation_(row),final=finalOfficialEvaluation_(row);
    return final ? (returned||code==='KCR'&&!payload.paperEntryAudit) : !payload.paperEntryAudit;
  };
  if(results.length!==ids.length||!results.every(canOpen))return invalid;
  const result=await env.DB.prepare('INSERT INTO sessions(token,kind,payload_json,expires_at,created_at) VALUES(?,?,?,?,?) ON CONFLICT(token) DO NOTHING')
    .bind(key,kind,JSON.stringify(ids),expires,stamp).run();
  return {success:true,active:Number(result.meta?.changes)===1};
}
async function getActiveReviewPresence_(env,request,actorArg) {
  const scope=reviewPresenceScope_(request);
  if(!scope)return {success:false,message:'대회·라운드를 확인해주세요.'};
  const {code,round,kind}=scope;
  const auth=await requireManageActorForCode_(env,actorArg,code);
  if(!auth.ok)return auth.res;
  if(auth.actor._paperEntry)return {success:false,message:'대회 관리 권한이 필요합니다.'};
  const now=Date.now(),stamp=new Date(now).toISOString();
  const {results=[]}=await env.DB.prepare(`WITH active AS (
      SELECT target.value AS id, MAX(p.expires_at) AS until FROM sessions p, json_each(p.payload_json) target
      WHERE p.kind=? AND p.expires_at>? GROUP BY target.value)
    SELECT s.id,s.round,s.unit,s.mode,${code==='IKRC'?'s.payload_json,':''}active.until
    FROM active JOIN scores s ON s.id=active.id
    WHERE s.competition_code=? AND (s.round=? OR COALESCE(s.round,'')='')`)
    .bind(kind,stamp,code,round).all();
  const stationScope=code==='IKRC'&&results.length?ikrcReviewScopeForRounds_(auth.actor,
    await env.DB.prepare('SELECT current_round,option_settings FROM competitions WHERE code=?').bind(code).first()):null;
  const active=results.filter(row=>!stationScope||stationScope.allows(row)).map(row=>({id:row.id,remainingMs:Date.parse(row.until)-now}));
  return {success:true,active};
}

function kcrReviewSummaryItem_(item, comparisonAvailable) {
  const out = {};
  const keys = ['rowIndex','scoreRowId','payloadRowIndex','_scoreId','_payloadRowIndex',
    'status','submittedAt','timestamp','competitionCode','round','judgeName','team','role','mode','unit',
    'participantName','participantAffiliation','participantTeamName','totalScore','disqualified','disqualificationReason',
    'evaluationCategory','evaluationCategoryReason','stationClosed','finalWorkflow','finalRevision','returnReason','managerPaperFinal',
    '제출시간','대회코드','라운드','심사위원명','팀','역할','모드','스테이션ID','스테이션','스테이션코드','프로세스',
    '참가자번호','참가자 번호','컵번호','샘플번호','팀번호','선수명','참가자명','소속','팀명',
    '총점','최종점수','실격여부','실격사유','검수상태','검수구분'];
  keys.forEach(key => { if (Object.prototype.hasOwnProperty.call(item,key)) out[key]=item[key]; });
  const payload = item.payload || {};
  out.payload = {stationId:payload.stationId || '',stationLabel:payload.stationLabel || '',stationPrefix:payload.stationPrefix || '',stationProcess:payload.stationProcess || ''};
  out.stationId = item.stationId || item['스테이션ID'] || out.payload.stationId;
  out.stationLabel = item.stationLabel || item['스테이션'] || out.payload.stationLabel;
  out.detailRequired = true;
  out.comparisonAvailable = !!comparisonAvailable;
  return out;
}
function kcrReviewPeerRowsForItem_(rows, item) {
  if (!item) return [];
  const targetRound = safeStr(item.round || item['라운드']).replace(/\s+/g,'').toLowerCase();
  const targetUnit = safeStr(item.unit || item['컵번호'] || item['참가자번호']).replace(/\s+/g,'').toUpperCase();
  // Blank legacy columns still need the original payload fallback conversion.
  return rows.filter(row => (!safeStr(row.round) || safeStr(row.round).replace(/\s+/g,'').toLowerCase() === targetRound)
    && (!safeStr(row.unit) || safeStr(row.unit).replace(/\s+/g,'').toUpperCase() === targetUnit));
}
// Only explicit practice submissions belong in this list. In particular the
// ordinary scores displayed as references on MOB's comparison screen never do.
function practiceRecord_(row) {
  if (!isCalibrationMode_(row.mode)) return false;
  const payload = parseJson(row.payload_json, null);
  return !!payload && !payload.paperEntryAudit && (!payload.mode || isCalibrationMode_(payload.mode));
}
function practiceSnapshot_(row) {
  const {id,competition_code,round,mode,unit,submitted_at,judge_name,role,team,total_score,review_status,payload_json}=row;
  return {id,competition_code,round,mode,unit,submitted_at,judge_name,role,team,total_score,review_status,payload_json};
}
async function practiceHistory_(rows, closed) {
  return Promise.all(rows.filter(practiceRecord_).map(async row=>{
    const payload=parseJson(row.payload_json,{});
    const locked=kcrClosedScore_(row,closed);
    return {
      id:row.id, round:row.round, unit:row.unit, submittedAt:row.submitted_at,
      judge:row.judge_name, role:row.role, total:row.total_score,
      station:payload.stationLabel || row.team || '', stationId:payload.stationId || '',
      count:Math.max(1,payload.rows?.length||0), locked,
      revision:locked?'':await sha256Hex_(JSON.stringify(practiceSnapshot_(row)))
    };
  }));
}

async function deleteCalibrationRecords_(env, competitionCode, selection, actorArg) {
  const code=safeStr(competitionCode).toUpperCase();
  const auth=await requireActorForCode_(env,actorArg,code,'로그인을 확인해주세요.');
  if(!auth.ok)return auth.res;
  if(!['KCR','MOB'].includes(code)||auth.actor._paperEntry||!reviewManageAllowed_(auth.actor,code,actorArg))
    return {success:false,message:'담당 팀장과 관리자만 켈리브레이션 기록을 삭제할 수 있습니다.'};
  if(!Array.isArray(selection)||!selection.length||selection.length>100||
    selection.some(item=>!Number.isSafeInteger(item?.id)||item.id<=0||!item.revision)||
    new Set(selection.map(item=>item.id)).size!==selection.length)
    return {success:false,message:'삭제할 기록을 1~100건 선택해주세요.'};
  const stale={success:false,stale:true,message:'기록 또는 마감 설정이 바뀌었습니다. 삭제하지 않았습니다. 새로고침 후 다시 선택해주세요.'};
  const cfg=await env.DB.prepare('SELECT current_round, option_settings FROM competitions WHERE code=?').bind(code).first();
  if(!cfg)return stale;
  const closed=code==='KCR'?kcrClosedPrelimStations_(cfg):[];
  const ids=JSON.stringify(selection.map(item=>item.id));
  const {results:rows}=await env.DB.prepare('SELECT * FROM scores WHERE competition_code=? AND id IN (SELECT value FROM json_each(?))').bind(code,ids).all();
  const history=await practiceHistory_(rows,closed);
  if(history.length!==selection.length||history.some(r=>r.locked||!selection.some(s=>s.id===r.id&&s.revision===r.revision)))return stale;
  // One guarded statement: a changed/deleted row or a newly closed day cancels
  // the whole request. Never delete by cup, date or judge name.
  const snapshot=JSON.stringify(rows.map(practiceSnapshot_));
  const result=await env.DB.prepare(`DELETE FROM scores WHERE competition_code=?
    AND id IN (SELECT value FROM json_each(?))
    AND (SELECT count(*) FROM scores AS s JOIN json_each(?) AS selected ON s.id=selected.value->>'id'
      WHERE s.competition_code=? AND s.mode IS selected.value->>'mode' AND s.round IS selected.value->>'round'
      AND s.unit IS selected.value->>'unit' AND s.submitted_at IS selected.value->>'submitted_at'
      AND s.judge_name IS selected.value->>'judge_name' AND s.team IS selected.value->>'team'
      AND s.role IS selected.value->>'role' AND s.total_score IS selected.value->>'total_score'
      AND s.review_status IS selected.value->>'review_status' AND s.payload_json IS selected.value->>'payload_json')=?
    AND EXISTS(SELECT 1 FROM competitions WHERE code=? AND option_settings IS ?)`)
    .bind(code,ids,snapshot,code,rows.length,code,cfg.option_settings).run();
  if(Number(result.meta?.changes)!==rows.length)return stale;
  return {success:true,deleted:rows.length,message:'켈리브레이션 '+rows.length+'건을 삭제했습니다.'};
}

function hideRulingsFromReview_(code,list,headers) {
  const hidden=key=>rulingField_(code,key)||/^(감점 적용 후 점수|총평가 반영점수|순위 반영점수|officialClock|timeDq|timeOver)$/.test(key);
  const cols=headers.flatMap((h,i)=>hidden(h)?[i]:[]);
  const dataCols=dataHeadersForCompetition_(code).flatMap((h,i)=>hidden(h)?[i]:[]);
  function strip(obj) {
    if (!obj) return;
    for(const key of Object.keys(obj))if(hidden(key))delete obj[key];
  }
  for(const item of list) {
    // Only change the response. A judge should see their own ratings, even when
    // this particular sheet also holds the official's once-per-entrant ruling.
    if(code==='KBC'&&(kbcTimePenaltyFromItem_(item)>0||item.disqualified)){
      const gross=weightedSubtotalFromSpec_(item,KBC_RATING_SPEC_);
      if(gross!==null){
        item.totalScore=gross;
        for(const key of ['총점','최종점수']){
          if(key in item)item[key]=gross;
          const i=headers.indexOf(key);
          if(i>=0){
            item['_col'+i]=gross;
            if(item.values)item.values[i]=gross;
          }
        }
        if(item.payload?.rows?.length===1){
          item.payload.totalScore=item.payload.computedTotalScore=gross;
          scoreFieldWriter_(item.payload,code)('총점',gross);
        }
      }
    }
    strip(item);
    for(const col of cols){delete item['_col'+col];if(item.values)item.values[col]='';}
    const payload=item.payload;
    if(!payload)continue;
    strip(payload);strip(payload.extraFields);
    for(const row of payload.rows||[]){
      strip(row);strip(row.extraFields);
      if(Array.isArray(row.data))for(const i of dataCols)if(i<row.data.length)row.data[i]='';
    }
    if(payload.kcac27)delete payload.kcac27.decision;
  }
  // Keep column numbers stable for saved review drafts and indexed patch requests.
  for(const i of cols)headers[i]='';
}
async function getReviewList(env, competitionCode, actorArg) {
  const code = safeStr(competitionCode).toUpperCase();
  const auth = await requireActorForCode_(env, actorArg, code, '검수 조회 권한이 없습니다. 다시 로그인해주세요.');
  if (!auth.ok) return auth.res;
  const cfg = await readEvaluationCompetition_(env,code);
  const historicalRound=cfg?.stored_round??cfg?.current_round;
  const scopedParticipantRowsRaw = code === 'MOB'
    ? await env.DB.prepare('SELECT * FROM participants WHERE competition_code=? ORDER BY id ASC').bind(code).all()
    : null;
  const scopedParticipantRows = scopedParticipantRowsRaw ? (scopedParticipantRowsRaw.results || []) : [];
  const mobReviewDate = code === 'MOB'
    ? (normalizeEffectiveDate_(actorArg && actorArg.mobReviewDate) || mobActiveParticipantDateFromConfig_(cfg))
    : '';
  const rowsRaw = await env.DB.prepare('SELECT * FROM scores WHERE competition_code=? ORDER BY id DESC').bind(code).all();
  if (code === 'IKRC') rowsRaw.results = ikrcApplyFinalPanel_(rowsRaw.results || [], await loadIkrcFinalPanel_(env), historicalRound);
  const rawAll = scopeMobScoreRowsToActiveDate_(code, cfg, scopedParticipantRows, rowsRaw.results || [], mobReviewDate);
  const manager = reviewManageAllowed_(auth.actor, code, actorArg);
  const closedStations = code === 'KCR' ? kcrClosedPrelimStations_(cfg) : [];
  const closedIds = new Set(closedStations.length ? rawAll.filter(row => kcrClosedScore_(row, closedStations)).map(row => Number(row.id)) : []);
  const calibrationOnly = code === 'KCR' && !!(actorArg && actorArg.calibrationOnly);
  const historyRequest = actorArg?.manageCalibration===true;
  if(historyRequest&&(!manager||!(calibrationOnly||code==='MOB')))
    return {success:false,message:'해당 대회 켈리브레이션 관리 권한이 없습니다.'};
  const practiceHistory=historyRequest?await practiceHistory_(rowsRaw.results,closedStations):null;
  if(historyRequest&&code==='MOB')
    return {success:true,calibrationOnly:true,readOnlyHeadMonitor:true,list:[],headers:[],practiceHistory};
  const actorRoleForCode = safeStr(auth.actor && auth.actor.roleMap && auth.actor.roleMap[code] || auth.actor && (auth.actor.role || auth.actor.judgeRole));
  const kcrCanCompare = code === 'KCR' && (hasManageAccess(auth.actor, code) || isHeadRole_(actorRoleForCode));
  if (calibrationOnly && !kcrCanCompare) {
    return { success:false, message:'KCR 켈리브레이션 결과는 헤드 심사위원 또는 대회팀장·관리자만 확인할 수 있습니다.' };
  }
  const requestedRound=safeStr(actorArg && actorArg.round);
  const managerScope = code === 'IKRC' && manager ? ikrcReviewScopeForRounds_(auth.actor,cfg) : null;
  const managerStation = managerScope?.forRound(requestedRound);
  const managerRows = managerScope ? rawAll.filter(managerScope.allows) : rawAll;
  const kcrPeerRows = kcrCanCompare ? (hasManageAccess(auth.actor, code)
    ? rawAll.filter(row => isCalibrationMode_(row.mode) === calibrationOnly)
    : kcrHeadParticipatedRows_(rawAll.filter(row => !closedIds.has(Number(row.id))), auth.actor, calibrationOnly)) : [];
  const raw = calibrationOnly ? kcrPeerRows : (manager ? managerRows : rawAll.filter(r => reviewScoreVisibleToActor_(r, auth.actor, code, false)));
  const detailRequested = code === 'KCR' && safeStr(actorArg && actorArg.detailRowIndex) !== '';
  const compactReview = code === 'KCR' && !!(actorArg && actorArg.compactReview) && !detailRequested;
  const preparedRows = code === 'KCR' && (compactReview || detailRequested) ? new Map(raw.map(row => {
    const payload = parseJson(row.payload_json, {});
    return [row.id,{payload,extra:extractExtra(payload,code,0)}];
  })) : null;
  // Numeric edit columns must always use the complete authorized scope, not
  // just a selected row. Old clients retain the original full response path.
  const headers = mergeHeaders(code, raw, preparedRows);
  let conversionRows = raw;
  if (detailRequested) {
    const ref = parseReviewRowRef_(actorArg.detailRowIndex);
    const target = Number.isInteger(ref.id) && ref.id > 0 && !ref.payloadRowIndex ? raw.find(row => Number(row.id) === ref.id) : null;
    const requestedRound = safeStr(actorArg && actorArg.round);
    if (!target || (!hasManageAccess(auth.actor,code) && closedIds.has(Number(target.id)))
      || isCalibrationMode_(target.mode) !== calibrationOnly
      || (['본선','결선'].includes(requestedRound) && safeStr(target.round) !== requestedRound)) {
      return {success:false,message:'이 평가 내용을 조회할 수 없습니다. 목록을 새로고침해주세요.'};
    }
    conversionRows = [target];
  }
  let list = conversionRows.flatMap(r => preparedRows
    ? [rowToReviewItem(r,code,compactReview && !finalOfficialEvaluation_(r) ? [] : headers,historicalRound,0,preparedRows.get(r.id))]
    : rowToReviewItems_(r, code, headers, historicalRound));
  if(code==='KTCC')await applyKtccHiddenMissions_(env,list);
  if (closedIds.size) list = list.filter(item => hasManageAccess(auth.actor, code) || !closedIds.has(Number(item.scoreRowId)))
    .map(item => closedIds.has(Number(item.scoreRowId)) ? {...item,stationClosed:true} : item);
  if ((manager || (code === 'KCR' && hasAdmin(auth.actor))) && list.length) {
    const pRows = scopedParticipantRowsRaw || await env.DB.prepare('SELECT * FROM participants WHERE competition_code=? ORDER BY id ASC').bind(code).all();
    const pIdx = indexParticipantIdentities_(pRows.results || [], code);
    list = list.map(item => code==='KCR' && item.payload?.directCalibration===true ? item :
      enrichReviewItemWithParticipant_(item, lookupParticipantIdentity_(pIdx, item.round || item['라운드'] || historicalRound, itemNumber_(item) || item.unit), code));
  }
  // 명시적인 켈리브레이션 데이터는 공식 검수에서 분리한다. KCR 결과 확인 화면에서만 읽기 전용으로 노출한다.
  if (calibrationOnly) list = list.filter(item => isCalibrationMode_(item['모드'] || item.mode));
  else if (['KCR','KCAC','KBC','MOB','IKRC'].includes(code)) list = list.filter(item => !isCalibrationMode_(item['모드'] || item.mode));
  let supersededCount = 0;
  if (calibrationOnly) {
    const latest = latestIkrcReviewItems_(list);
    list = latest.list;
    supersededCount = latest.supersededCount;
    if (!compactReview) {
      const comparisons = detailRequested ? latestIkrcReviewItems_(kcrReviewPeerRowsForItem_(kcrPeerRows,list[0])
        .flatMap(row => rowToReviewItems_(row,code,[],historicalRound))).list : list;
      const comparisonIndex = indexKcrComparisonItems_(comparisons);
      list = list.map(item => {
        item._stddev = kcrCalibrationReviewComparison_(item, comparisonIndex.get(kcrComparisonBucketKey_(item)) || []);
        return item;
      });
    }
  }
  if (code === 'KCR' && !calibrationOnly && kcrCanCompare && (!compactReview || list.some(finalOfficialEvaluation_))) {
    // Reuse this request's converted cups. Comparison reads named fields only,
    // so additional peers do not need duplicate report columns or values arrays.
    const convertedPeers = new Map(list.map(item => [Number(item.scoreRowId),item]));
    const comparisonTargets = compactReview ? list.filter(finalOfficialEvaluation_) : list;
    const peerRows = detailRequested || compactReview
      ? [...new Map(comparisonTargets.flatMap(item=>kcrReviewPeerRowsForItem_(kcrPeerRows,item)).map(row=>[row.id,row])).values()]
      : kcrPeerRows;
    const peers = peerRows.flatMap(row => convertedPeers.has(Number(row.id)) ? [convertedPeers.get(Number(row.id))] : rowToReviewItems_(row, code, [], historicalRound));
    const comparisonIndex = indexKcrComparisonItems_(peers);
    list = list.map(item => compactReview && !finalOfficialEvaluation_(item) ? item : ({...item, _stddev:kcrStationReviewComparison_(item, comparisonIndex.get(kcrComparisonBucketKey_(item)) || [], false)}));
  }
  if (code === 'IKRC') {
    const officialSelections = await loadIkrcOfficialSelections_(env);
    const resolved = ikrcApplyOfficialSelections_(list, officialSelections);
    const hiddenHistoryCount = resolved.filter(item => item.ikrcRankingSuppressed).length;
    const latest = latestIkrcReviewItems_(resolved.filter(item => !item.ikrcRankingSuppressed || item.ikrcSelectionMissing));
    list = latest.list.map(item => {
      if (ikrcOfficialHeadItem_(code, item) && !returnedEvaluation_(item)) {
        item.status = '검수완료';
        item['검수상태'] = '검수완료';
      }
      return item;
    });
    supersededCount = hiddenHistoryCount + latest.supersededCount;
    const canCompareOfficialScores = manager;
    if (canCompareOfficialScores && list.length) {
      const allHeaders = mergeHeaders(code, rawAll);
      const allOfficialItems = ikrcApplyOfficialSelections_(rawAll
        .flatMap(r => rowToReviewItems_(r, code, allHeaders, historicalRound))
        .filter(item => !isCalibrationMode_(item.mode || item['모드'])), officialSelections)
        .filter(item => shouldCountItemInRanking_('IKRC', item));
      list = list.map(item => {
        item._stddev = ikrcOfficialReviewComparison_(item, allOfficialItems);
        return item;
      });
    }
  }
  // Historical finals retain their full correction payload/draft contract even
  // when a preliminary list opts into compact summaries.
  if (compactReview) list = list.map(item => finalOfficialEvaluation_(item) ? item : kcrReviewSummaryItem_(item,kcrCanCompare));
  if (code === 'KCAC' && !canLinkKcacArtwork_(auth.actor)) {
    list = list.map(item => redactKcrParticipantIdentity_(item, headers));
  }
  if (code === 'KCR' && !hasAdmin(auth.actor)) list = list.map(item => redactKcrParticipantIdentity_(item, headers));
  if(code==='KCAC'){
    const versions=new Map();
    for(const row of raw)if(parseJson(row.payload_json,{}).kcac27)versions.set(row.id,await finalEvaluationRevision_(row));
    list.forEach(item=>{if(versions.has(item.scoreRowId))item.kcacRevision=versions.get(item.scoreRowId);});
  }
  const finalMeta=new Map();
  for(const row of raw.filter(finalOfficialEvaluation_)) finalMeta.set(Number(row.id),{finalWorkflow:true,finalRevision:await finalEvaluationRevision_(row),returnReason:safeStr(parseJson(row.payload_json,{}).finalReview?.reason)});
  list=list.map(item=>{
    const meta=finalMeta.get(parseReviewRowRef_(item.rowIndex).id);
    return meta?{...item,...meta,status:returnedEvaluation_(item)?'반려':'평가완료','검수상태':returnedEvaluation_(item)?'반려':'평가완료'}:item;
  });
  if(requestedRound==='예선' && manager && !calibrationOnly){
    list=list.filter(item=>item.round==='예선');
  }else if(['본선','결선'].includes(requestedRound) && !calibrationOnly){
    list=list.filter(item=>item.round===requestedRound && !isCalibrationMode_(item.mode || item['모드']));
    // KCR judges may correct their own final submissions without a manager return.
    // Keep this compatible with already-open clients still sending returnedOnly.
    if(actorArg.returnedOnly && !manager && code!=='KCR')list=list.filter(returnedEvaluation_);
  }
  if(!canRuleScore_(auth.actor,code))hideRulingsFromReview_(code,list,headers);
  return {
    success: true,
    list,
    headers,
    ownOnly: !manager,
    readOnlyHeadMonitor:calibrationOnly,
    calibrationOnly,
    ...(historyRequest?{practiceHistory}:{}),
    supersededCount,
    mobReviewDate,
    mobReviewDates:code === 'MOB' && !['본선','결선'].includes(requestedRound) ? mobParticipantDatesFromRows_(scopedParticipantRows) : [],
    stationScope:managerStation ? {id:managerStation.id, label:managerStation.label, prefix:managerStation.prefix} : null,
    stationScopes:(managerStation ? [managerStation] : []).map(station => ({id:station.id, label:station.label, prefix:station.prefix}))
  };
}

async function finalCorrectionContext_(env, request, actorArg, returning) {
  const code=safeStr(request?.competitionCode).toUpperCase();
  const auth=await requireActorForCode_(env,actorArg,code,'해당 대회 평가 권한이 없습니다.');
  if(!auth.ok)return auth.res;
  const manager=hasManageAccess(auth.actor,code);
  const suppliedToken=safeStr(typeof actorArg==='string'?actorArg:actorArg?.judgeToken||actorArg?.actorToken);
  const adminDirect=hasAdmin(auth.actor) && !!suppliedToken && auth.actor.judgeToken===suppliedToken;
  const managerDirect=adminDirect||manager&&!!suppliedToken&&auth.actor.judgeToken===suppliedToken&&reviewManageScopeRequested_(actorArg);
  if(hasAdmin(auth.actor) && !adminDirect)return {success:false,message:'관리자 로그인을 다시 한 뒤 평가를 관리해주세요.'};
  if(returning && !manager)return {success:false,message:'반려는 해당 대회팀장 또는 관리자만 가능합니다.'};
  const entries=request?.entries;
  if(!Array.isArray(entries)||!entries.length||entries.length>40)return {success:false,message:'변경할 평가를 선택해주세요.'};
  const originals=new Map();
  const cfg=code==='IKRC'?await env.DB.prepare('SELECT current_round, option_settings FROM competitions WHERE code=?').bind(code).first():null;
  // Managers retain their existing ability to correct a saved evaluation, not to add their own vote.
  if (code==='IKRC' && !returning && !manager) {
    const rosterError=await ikrcFinalJudgeAccessError_(env,auth.actor,request.round,'competition');
    if (rosterError) return rosterError;
  }
  const stationScope=manager && cfg?ikrcReviewScopeForRounds_(auth.actor,cfg):null;
  for(const entry of entries){
    const ref=parseReviewRowRef_(entry.rowIndex),id=ref.id;
    if(!Number.isInteger(id)||id<=0)return {success:false,message:'평가 식별번호를 확인해주세요.'};
    const row=originals.get(id)||await env.DB.prepare('SELECT * FROM scores WHERE id=? AND competition_code=?').bind(id,code).first();
    if(!row||!finalOfficialEvaluation_(row)||row.round!==request.round)return {success:false,message:'같은 대회·경기 회차의 본·결선 평가만 처리할 수 있습니다.'};
    const payloadRows=parseJson(row.payload_json,{}).rows;
    if(parseJson(row.payload_json,{}).paperEntryAudit&&!manager&&!auth.actor._paperEntry&&!returnedEvaluation_(row))return {success:false,message:'팀장·관리자가 최종 반영한 평가입니다. 변경이 필요하면 팀장에게 요청해주세요.'};
    if(ref.payloadRowIndex >= Math.max(1,Array.isArray(payloadRows)?payloadRows.length:0))return {success:false,message:'해당 컵 평가를 찾지 못했습니다. 목록을 새로고침해주세요.'};
    if(!manager && !canReviewScoreRow_(row,auth.actor,code,false))return {success:false,message:'본인이 제출한 평가만 수정할 수 있습니다.'};
    if(stationScope&&!stationScope.allows(row))return {success:false,message:'담당 스테이션 평가만 처리할 수 있습니다.'};
    if(entry.revision!==await finalEvaluationRevision_(row))return {success:false,message:'평가가 변경되었습니다. 목록을 새로고침한 뒤 다시 확인해주세요.'};
    if(returning?returnedEvaluation_(row):(code!=='KCR'&&!managerDirect&&!returnedEvaluation_(row)))return {success:false,message:returning?'이미 반려된 평가입니다.':'반려된 평가만 재제출할 수 있습니다.'};
    originals.set(id,row);
  }
  if (code === 'IKRC') {
    const saved = await env.DB.prepare("SELECT * FROM scores WHERE competition_code='IKRC' ORDER BY id ASC").all();
    const roleRows = ikrcApplyFinalPanel_(saved.results || [], await loadIkrcFinalPanel_(env), cfg && cfg.current_round);
    const items = roleRows.flatMap(row => rowToReviewItems_(row, code, [], cfg && cfg.current_round));
    const selections = await loadIkrcOfficialSelections_(env);
    const resolved = ikrcApplyOfficialSelections_(items, selections);
    const guards = new Map();
    for (const entry of entries) {
      const item = resolved.find(candidate => ikrcScoreRefKey_(candidate.rowIndex) === ikrcScoreRefKey_(entry.rowIndex));
      if (!item || item.ikrcRankingSuppressed) return {success:false,stale:true,message:'현재 반영할 평가가 변경되었습니다. 입력 내용을 유지하고 과거 평가 선택 상태를 확인해주세요.'};
      const bucket = ikrcSelectionBucket_(item), token = await ikrcSelectionToken_(bucket);
      guards.set(token, {token,payload:selections.get(bucket)?.storedPayload || null});
    }
    originals.ikrcSelectionGuards = [...guards.values()];
  }
  return {success:true,code,actor:auth.actor,originals,entries,cfg,adminDirect,managerDirect};
}
async function commitFinalCorrection_(env,code,originals,changed,status,cfg){
  const plan=[...changed.values()].map(row=>({id:row.id,oldPayload:originals.get(row.id).payload_json,oldStatus:originals.get(row.id).review_status,
    payload:row.payload_json,total:row.total_score,dq:row.disqualified,reason:row.disqualification_reason}));
  // One guarded statement: a concurrent return/resubmit cannot partially save a group.
  const update=env.DB.prepare(`WITH plan AS (SELECT json_extract(value,'$.id') id,json_extract(value,'$.oldPayload') old_payload,
    json_extract(value,'$.oldStatus') old_status,json_extract(value,'$.payload') payload,json_extract(value,'$.total') total,
    json_extract(value,'$.dq') dq,json_extract(value,'$.reason') reason FROM json_each(?)),
    safe AS MATERIALIZED (SELECT 1 WHERE (SELECT COUNT(*) FROM plan p JOIN scores s ON s.id=p.id AND s.competition_code=?
      AND s.payload_json IS p.old_payload AND s.review_status IS p.old_status)=?
      AND NOT EXISTS(SELECT 1 FROM json_each(?) g WHERE (SELECT payload_json FROM sessions WHERE token=json_extract(g.value,'$.token')) IS NOT json_extract(g.value,'$.payload')))
    UPDATE scores SET payload_json=(SELECT payload FROM plan WHERE id=scores.id),total_score=(SELECT total FROM plan WHERE id=scores.id),
      disqualified=(SELECT dq FROM plan WHERE id=scores.id),disqualification_reason=(SELECT reason FROM plan WHERE id=scores.id),review_status=?
    WHERE competition_code=? AND id IN(SELECT id FROM plan) AND EXISTS(SELECT 1 FROM safe)`)
    .bind(JSON.stringify(plan),code,plan.length,JSON.stringify(originals.ikrcSelectionGuards || []),status,code);
  const tokens=code==='IKRC'?[...new Set([...originals.values()].map(row=>ikrcStationFinalizationTokenForScore_(row,cfg)).filter(Boolean))]:[];
  // Keep the score transition and its station confirmation in the same transaction.
  // A failed compare-and-swap must not clear an otherwise valid confirmation.
  const result=tokens.length?(await env.DB.batch([
    update,
    env.DB.prepare("DELETE FROM sessions WHERE kind='IKRC_STATION_FINALIZATION' AND token IN (SELECT value FROM json_each(?)) AND changes()=?")
      .bind(JSON.stringify(tokens),plan.length)
  ]))[0]:await update.run();
  return Number(result.meta?.changes)===plan.length;
}
async function returnFinalEvaluations(env,request,actorArg){
  const context=await finalCorrectionContext_(env,request,actorArg,true);if(!context.success)return context;
  const reason=safeStr(request.reason).slice(0,1000);if(!reason)return {success:false,message:'수정할 내용을 반려 사유에 적어주세요.'};
  const changed=new Map(),at=nowIso();
  for(const row of context.originals.values()){
    const payload=parseJson(row.payload_json,{}),previous=payload.finalReview||{};
    payload.finalReview={...previous,reason,returnedAt:at,returnedBy:context.actor.name,
      history:[...(previous.history||[]),{action:'return',at,by:context.actor.name,reason,total:row.total_score}]};
    changed.set(row.id,{...row,payload_json:JSON.stringify(payload)});
  }
  if(!await commitFinalCorrection_(env,context.code,context.originals,changed,'반려',context.cfg))return {success:false,message:'동시에 변경된 평가가 있어 반려하지 않았습니다. 새로고침해주세요.'};
  return {success:true,message:'반려되었습니다. 수정 후 재제출하면 즉시 순위에 반영됩니다.',count:changed.size};
}
async function resubmitFinalEvaluations(env,request,actorArg){
  const context=await finalCorrectionContext_(env,request,actorArg,false);if(!context.success)return context;
  const changed=new Map(context.originals),seen=new Set();
  const editActor=context.adminDirect?{judgeToken:context.actor.judgeToken,reviewScope:'manage'}:actorArg;
  for(const entry of context.entries){
    const ref=parseReviewRowRef_(entry.rowIndex),key=ref.id+':'+(ref.payloadRowIndex||0);
    if(seen.has(key))return {success:false,message:'같은 평가 내용이 중복되었습니다.'};seen.add(key);
    if(!entry.updates||typeof entry.updates!=='object'||Array.isArray(entry.updates))return {success:false,message:'수정할 평가 내용을 확인해주세요.'};
    const prepared=await updateReviewRow(env,context.code,entry.rowIndex,entry.updates,'검수완료','',editActor,{current:changed.get(ref.id)});
    if(!prepared.success)return prepared;changed.set(ref.id,prepared.row);
  }
  const at=nowIso();
  let directEdit=false;
  for(const [id,row] of changed){
    const payload=parseJson(row.payload_json,{}),previous=payload.finalReview||{};
    const managerEdit=context.managerDirect&&!returnedEvaluation_(context.originals.get(id));
    directEdit=directEdit||managerEdit;
    const stamp=managerEdit?{editedAt:at,editedBy:context.actor.name}:{resubmittedAt:at,resubmittedBy:context.actor.name};
    payload.finalReview={...previous,...stamp,
      history:[...(previous.history||[]),{action:managerEdit?(context.adminDirect?'admin-edit':'team-edit'):'resubmit',at,by:context.actor.name,previousTotal:context.originals.get(id).total_score,total:row.total_score}]};
    changed.set(id,{...row,payload_json:JSON.stringify(payload)});
  }
  if(!await commitFinalCorrection_(env,context.code,context.originals,changed,'검수완료',context.cfg))return {success:false,message:'동시에 변경된 평가가 있어 저장하지 않았습니다. 입력 내용은 유지하고 최신 평가를 확인해주세요.'};
  return {success:true,message:context.code==='KCR'||directEdit?'수정 완료 · 순위에 반영되었습니다.':'재제출 완료 · 순위에 반영되었습니다.',status:'평가완료',count:changed.size};
}
async function updateReviewRow(env, competitionCode, rowIndex, updates, newStatus, roleText, actorArg, finalPreparation = null) {
  const code = safeStr(competitionCode).toUpperCase();
  const auth = await requireActorForCode_(env, actorArg, code, '검수 수정 권한이 없습니다. 다시 로그인해주세요.');
  if (!auth.ok) return auth.res;
  const actor = auth.actor;
  const manager = reviewManageAllowed_(actor, code, actorArg);
  const ref = parseReviewRowRef_(rowIndex);
  const id = ref.id; if (!id) return { success: false, message: '수정할 행 번호가 없습니다.' };
  const payloadRowIndex = Math.max(0, Number(ref.payloadRowIndex) || 0);
  const current = finalPreparation?.current || await env.DB.prepare('SELECT * FROM scores WHERE id=? AND competition_code=?').bind(id, code).first();
  if (!current) return { success: false, message: '수정할 데이터를 찾지 못했습니다.' };
  if (finalOfficialEvaluation_(current) && !finalPreparation) return {success:false,message:code==='KCR'?'최신 내평가검수 화면에서 해당 평가를 다시 열어 수정완료를 눌러주세요. 입력 중인 화면은 그대로 두고 새 탭을 이용해주세요.':'본·결선 평가 수정은 팀장·관리자의 반려 후 반려된 평가 수정에서 재제출해주세요.'};
  const cfg = ['IKRC','KCR'].includes(code) ? await env.DB.prepare('SELECT current_round, option_settings FROM competitions WHERE code=?').bind(code).first() : null;
  if (code === 'KCR' && kcrClosedScore_(current, kcrClosedPrelimStations_(cfg))) return kcrClosedResponse_();
  const managerScope = code === 'IKRC' && manager ? ikrcReviewScopeForRounds_(actor,cfg) : null;
  if (managerScope && !managerScope.allows(current)) {
    return { success:false, message:'다른 스테이션 평가는 검수할 수 없습니다.' };
  }
  if (!canReviewScoreRow_(current, actor, code, manager)) return { success: false, message: '본인이 제출한 평가만 직접 검수할 수 있습니다. 전체 검수는 관리자 또는 대회팀장 권한이 필요합니다.' };
  const priorPayload=parseJson(current.payload_json,{});
  const pendingHead=code==='KCAC'&&priorPayload.paperEntryAudit?.source==='kcac-live'&&priorPayload.kcac27?.pending&&priorPayload.kcac27?.seat==='head';
  if(priorPayload.paperEntryAudit&&!pendingHead&&!manager&&!finalPreparation)return {success:false,message:'팀장·관리자가 최종 반영한 평가입니다. 변경이 필요하면 팀장에게 요청해주세요.'};
  const requestedStatus=safeStr(newStatus);
  const previous27=code==='KCAC'?priorPayload:null;
  if(previous27?.kcac27){
    if(!updates?.kcac27||updates.revision!==await finalEvaluationRevision_(current))
      return {success:false,message:'평가가 바뀌었습니다. 최신 평가표에서 다시 확인해주세요.'};
    const {seat,round,team,order,operator,playerId,photoRevision=''}=previous27.kcac27;
    if(round==='예선'&&seat==='head'&&updates.kcac27.decision){
      const peers=await env.DB.prepare("SELECT * FROM scores WHERE competition_code='KCAC' AND round=? AND unit=?").bind(round,current.unit).all();
      if(!['pattern1','pattern2'].every(key=>peers.results.some(r=>!returnedEvaluation_(r)&&parseJson(r.payload_json,{}).kcac27?.seat===key)))
        return {success:false,message:'패턴 심사위원 두 명의 채점이 완료된 후 판정해주세요.'};
    }
    if(previous27.kcac27.decision&&!updates.kcac27.decision)return {success:false,message:'기존 헤드 판정을 확인해주세요.'};
    try{applyKcac27_(previous27,updates.kcac27,{seat,round,team,order,operator,playerId,photoRevision});}
    catch(e){return {success:false,message:e.message};}
    if(current.disqualified&&!previous27.disqualified&&!manager)return {success:false,message:'실격 해제는 팀장 또는 관리자만 가능합니다.'};
    const next={...current,payload_json:JSON.stringify(previous27),total_score:previous27.totalScore,
      disqualified:boolInt(previous27.disqualified),disqualification_reason:previous27.disqualificationReason};
    if(finalPreparation)return {success:true,row:next};
    const result=await env.DB.prepare("UPDATE scores SET total_score=?,disqualified=?,disqualification_reason=?,payload_json=?,review_status='수정완료' WHERE id=? AND competition_code='KCAC' AND payload_json=? AND review_status=?")
      .bind(next.total_score,next.disqualified,next.disqualification_reason,next.payload_json,id,current.payload_json,current.review_status).run();
    return result.meta.changes?{success:true,status:'수정완료',message:'수정 완료'}:{success:false,message:'다른 수정이 먼저 저장되었습니다. 새로고침해주세요.'};
  }
  const statusRequested = !isCalibrationMode_(current.mode)&&(code==='KCR'||isRegisteredEvaluation_(current)||parseJson(current.payload_json,{}).officialRegistration===1)
    ? (code!=='KCR'&&requestedStatus==='검수완료'?'검수완료':'수정완료') : (requestedStatus || current.review_status || '미검수');
  if (safeStr(current.review_status) === '검수완료' && statusRequested === '미검수' && !manager) {
    return { success: false, message: '검수완료 항목을 미검수로 되돌리는 권한은 관리자 또는 대회팀장에게만 있습니다.' };
  }
  const rowsRaw = await env.DB.prepare('SELECT * FROM scores WHERE competition_code=? ORDER BY id DESC').bind(code).all();
  const rawAll = rowsRaw.results || [];
  // 검수 수정 컬럼은 getReviewList와 동일한 행 집합 기준으로 계산한다.
  // 심사위원별 payload 필드 차이로 전체 행 기준 헤더를 쓰면 열 번호가 밀릴 수 있다.
  const rawForHeaders = manager
    ? (managerScope ? rawAll.filter(managerScope.allows) : rawAll)
    : rawAll.filter(r => reviewScoreVisibleToActor_(r, actor, code, false));
  const headers = mergeHeaders(code, rawForHeaders.length ? rawForHeaders : [current]); const updateObj = {...updates};
  if(code==='KTCC'&&!hasManageAccess(actor,'KTCC')){
    const existing=extractExtraSingleRow_(parseJson(current.payload_json,{}),code,payloadRowIndex);
    if(Object.keys(updateObj).some(col=>safeStr(headers[Number(col)]).replace(/\s/g,'')==='진출판정'&&safeStr(updateObj[col])!==safeStr(existing['진출판정'])))return {success:false,message:'진출 판정은 KTCC 팀장·관리자만 변경할 수 있습니다.'};
  }
  const payload = parseJson(current.payload_json, {});
  if (!Array.isArray(payload.rows)) payload.rows = [{}];
  if (!payload.rows.length) payload.rows.push({});
  const targetRowIndex = Math.min(payloadRowIndex, Math.max(0, payload.rows.length - 1));
  const row0 = payload.rows[targetRowIndex] || (payload.rows[targetRowIndex] = {});
  if (!Array.isArray(row0.data)) row0.data = [];
  if (!row0.extraFields || typeof row0.extraFields !== 'object') row0.extraFields = {};
  if (!payload.extraFields || typeof payload.extraFields !== 'object') payload.extraFields = {};
  const dataHeaders = dataHeadersForCompetition_(code);
  let explicitDq = null;
  const previousFields=extractExtraSingleRow_(payload,code,targetRowIndex);
  for (const [col,value] of Object.entries(updateObj)) {
    const header=headers[Number(col)],kind=rulingField_(code,header);
    if(!kind) continue;
    const previous=kind==='dq'?!!current.disqualified:kind==='reason'?current.disqualification_reason:previousFields[header];
    // Older clients send read-only fields as well. Never rewrite these echoes.
    if(rulingValue_(kind,value)===rulingValue_(kind,previous)){delete updateObj[col];continue;}
    if(!canRuleScore_(actor,code))return {success:false,message:RULING_DENIED_};
    if(['KBC','MOB'].includes(code)&&!isCalibrationMode_(current.mode)){
      return {success:false,message:'경기시간·실격은 평가 목록의 선수별 판정에서 한 번만 수정해주세요.'};
    }
  }
  if(['KBC','MOB','KCR'].includes(code)){
    const changes=Object.fromEntries(Object.entries(updateObj).map(([col,v])=>[headers[Number(col)],v]));
    const message=ratingError_(code,changes,extractExtraSingleRow_(payload,code,targetRowIndex));
    if(message)return {success:false,message};
  }
  let explicitDqTouched = false;
  let kcacCombinedCommentValue = null;
  Object.keys(updateObj).forEach(col => {
    const idx = Number(col); const header = headers[idx]; if (!header) return; const value = updateObj[col];
    if (code === 'KCAC' && payload.overallCommentMode === 'combined' && /종합\s*코멘트|Overall\s*Comment|General\s*Comment/i.test(header)) {
      kcacCombinedCommentValue = safeStr(value);
    }
    if (isDisqualificationHeader_(header)) {
      explicitDqTouched = true;
      const parsedDq = parseExplicitDisqualificationValue_(value);
      if (parsedDq !== null) explicitDq = parsedDq;
    }
    // 1) 원본 row.data를 직접 갱신한다. 이 값이 총점 재계산의 기준이므로 반드시 바뀌어야 한다.
    const dataIdx = dataHeaders.indexOf(header);
    if (dataIdx >= 0) {
      while (row0.data.length <= dataIdx) row0.data.push('');
      row0.data[dataIdx] = value;
    }
    // 2) 동적/추가 컬럼 호환을 위해 extraFields에도 최신값을 남긴다.
    // KCAC는 한 제출 안에 여러 잔이 들어 있으므로 반드시 해당 잔(row)의 extraFields만 갱신한다.
    if(['MOC','KTCC'].includes(code)&&['제출 당시 O/X','제출 당시 국가 O/X','결선 방식'].includes(header))return;
    row0.extraFields[header] = value;
    if ((code !== 'KCAC' && code !== 'IKRC') || payload.rows.length <= 1) payload.extraFields[header] = value;
  });
  if(code==='KTCC'&&current.round!=='예선'&&Object.keys(updateObj).some(col=>/^(상대팀|상대팀ID)$/.test(headers[Number(col)]||''))){const error=await ktccOpponentError_(env,payload,targetRowIndex);if(error)return {success:false,message:error};}
  if (kcacCombinedCommentValue !== null) {
    payload.overallComment = kcacCombinedCommentValue;
    const commentIdx = dataHeaders.indexOf('종합코멘트');
    payload.rows.forEach(row => {
      if (!Array.isArray(row.data)) row.data = [];
      if (!row.extraFields || typeof row.extraFields !== 'object') row.extraFields = {};
      if (commentIdx >= 0) {
        while (row.data.length <= commentIdx) row.data.push('');
        row.data[commentIdx] = kcacCombinedCommentValue;
      }
      row.extraFields['종합코멘트'] = kcacCombinedCommentValue;
    });
  }
  if (explicitDqTouched && explicitDq === null) explicitDq = false;
  if (explicitDq !== null) {
    if (explicitDq === false && !!current.disqualified && !canRuleScore_(actor,code)) {
      return { success:false, message:'실격 해제는 관리자 또는 대회팀장만 가능합니다.' };
    }
    const dqText = explicitDq ? 'Y' : 'N';
    payload.disqualified = !!explicitDq;
    payload.dq = dqText;
    payload.disqualifiedYn = dqText;
    row0.extraFields['실격여부'] = dqText;
    payload.extraFields['실격여부'] = dqText;
    if (!explicitDq) {
      payload.disqualificationReason = '';
      payload.dqReason = '';
      row0.extraFields['실격사유'] = '';
      payload.extraFields['실격사유'] = '';
    }
  }
  const mocTimeDq = applyMocTimeDisqualificationToPayload_(payload, firstNonEmpty([payload.round, payload.currentRound, current.round]));
  if (mocTimeDq.disqualified) explicitDq = true;
  if (code === 'MOB') {
    const mobComp = mobExtraComponents_(singleRowExtra_(payload, code, targetRowIndex));
    if (mobComp.hasRaw) {
      writeMobDerivedFields_(row0.extraFields, mobComp);
      if (payload.rows.length <= 1) writeMobDerivedFields_(payload.extraFields, mobComp);
    }
  }
  const tmpHeaders = mergeHeaders(code, [{...current, payload_json: JSON.stringify(payload)}]);
  const item = rowToReviewItem({...current, disqualified: explicitDq === null ? current.disqualified : boolInt(explicitDq), disqualification_reason: explicitDq === false ? '' : current.disqualification_reason, payload_json: JSON.stringify(payload)}, code, tmpHeaders, '', targetRowIndex); const inferred = inferScorePayload(payload);
  const unit = firstNonEmpty([item.unit, current.unit, inferred.unit]); const participantName = firstNonEmpty([item.participantName, current.participant_name, inferred.participantName]);
  const canonicalTotal = canonicalScoreForPayload_(code, payload, targetRowIndex);
  const total = canonicalTotal !== null && canonicalTotal !== undefined ? canonicalTotal : (inferred.total !== null && inferred.total !== undefined ? inferred.total : current.total_score);
  payload.totalScore = total;
  payload.computedTotalScore = total;
  if(code==='KBC' && Number.isFinite(canonicalTotal)){
    // Rankings and tie breaks read drink subtotals, not the net score on an individual sheet.
    const changed=new Set(Object.keys(updateObj).map(col=>headers[Number(col)]));
    const fields=singleRowExtra_(payload,code,targetRowIndex);
    const set=scoreFieldWriter_(payload,code,targetRowIndex);
    for(const [label,spec] of [['Espresso Total',KBC_ESPRESSO_TOTAL_SPEC_],['Signature Total',KBC_SIGNATURE_TOTAL_SPEC_]]){
      if(!changed.has(label)&&!spec.some(s=>s.keys.some(key=>changed.has(key))))continue;
      const subtotal=weightedSubtotalFromSpec_(fields,spec);
      if(subtotal!==null)set(label,subtotal);
    }
    set('총점',total);
  }
  const dq = explicitDq !== null ? explicitDq : (isDisqualifiedValue_(item['실격여부']) || inferred.disqualified || !!current.disqualified);
  const dqReason = dq ? firstNonEmpty([item['실격사유'], inferred.dqReason, current.disqualification_reason]) : '';
  const status = statusRequested;
  if (finalPreparation) {
    const originalUnit = code === 'IKRC' && payload.rows.length > 1
      ? rowToReviewItem(current, code, headers, current.round, targetRowIndex).unit : current.unit;
    if(unit!==originalUnit) return {success:false,message:'반려 수정에서는 참가자번호를 바꿀 수 없습니다.'};
    if(finalSubmissionScope_(code,payload,current.role)!==finalSubmissionScope_(code,parseJson(current.payload_json,{}),current.role))return {success:false,message:'반려 수정에서는 평가 영역이나 경기 매치를 바꿀 수 없습니다. 운영자에게 확인해주세요.'};
    return {success:true,row:{...current,total_score:total,disqualified:boolInt(dq),disqualification_reason:dqReason,payload_json:JSON.stringify(payload)}};
  }
  const saved = await env.DB.prepare(`UPDATE scores SET unit=?, participant_name=?, total_score=?, disqualified=?, disqualification_reason=?, review_status=?, payload_json=? WHERE id=? AND competition_code=? AND payload_json IS ? AND review_status IS ? AND total_score IS ?`)
    .bind(unit, participantName, total === null || total === undefined || Number.isNaN(Number(total)) ? null : Number(total), boolInt(dq), dqReason, status, JSON.stringify(payload), id, code,current.payload_json,current.review_status,current.total_score).run();
  if(saved.meta&&Number(saved.meta.changes)===0)return {success:false,stale:true,message:'팀장·관리자 또는 다른 화면에서 변경된 평가입니다. 작성 내용은 유지되며 최신 기록을 다시 확인해주세요.'};
  if (code === 'IKRC') await invalidateIkrcStationFinalizationForScore_(env, current, cfg);
  return { success: true, message: isCalibrationMode_(current.mode)?'켈리브레이션 수정 저장 완료':'수정 저장 완료 · 순위에 반영되었습니다.', rowIndex: id, status };
}
async function updateReviewStatus(env, competitionCode, rowIndexes, newStatus, roleText, actorArg) {
  const code = safeStr(competitionCode).toUpperCase();
  const auth = await requireActorForCode_(env, actorArg, code, '검수 상태 변경 권한이 없습니다. 다시 로그인해주세요.');
  if (!auth.ok) return auth.res;
  const manager = reviewManageAllowed_(auth.actor, code, actorArg);
  if (code === 'IKRC' && !manager && actorReviewRoleCategory_(auth.actor, code) === 'head') {
    return { success:false, message:'IKRC 헤드 심사위원 화면은 스테이션 통계 확인 전용입니다. 검수 상태는 변경되지 않습니다.' };
  }
  const cfg = code === 'IKRC' ? await env.DB.prepare('SELECT current_round, option_settings FROM competitions WHERE code=?').bind(code).first() : null;
  const managerScope = code === 'IKRC' && manager ? ikrcReviewScopeForRounds_(auth.actor,cfg) : null;
  const ids = Array.isArray(rowIndexes) ? rowIndexes : [rowIndexes];
  if (code === 'KCR') {
    const config = await env.DB.prepare('SELECT option_settings FROM competitions WHERE code=?').bind(code).first();
    const closed = kcrClosedPrelimStations_(config);
    // Check the entire batch before any status write, including old open clients.
    if (closed.length) for (const rawId of ids) {
      const row = await env.DB.prepare('SELECT * FROM scores WHERE id=? AND competition_code=?').bind(parseReviewRowRef_(rawId).id,code).first();
      if (kcrClosedScore_(row,closed)) return kcrClosedResponse_();
    }
  }
  const status = safeStr(newStatus) || '미검수';
  const seenIds = new Set();
  for (const rawId of ids) {
    const ref = parseReviewRowRef_(rawId);
    const id = ref.id;
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);
    const cur = await env.DB.prepare('SELECT * FROM scores WHERE id=? AND competition_code=?').bind(id, code).first();
    if (!cur) continue;
    if(parseJson(cur.payload_json,{}).paperEntryAudit&&!manager)return {success:false,message:'팀장·관리자가 최종 반영한 평가입니다. 변경이 필요하면 팀장에게 요청해주세요.'};
    if (finalOfficialEvaluation_(cur)) {
      if (returnedEvaluation_(cur) || !reviewCompletedStatus_(status)) return {success:false,message:'본·결선은 제출 즉시 반영됩니다. 상태 변경 대신 반려 기능을 사용해주세요.'};
      continue;
    }
    if (code === 'IKRC' && !isCalibrationMode_(ikrcScoreMode_(cur)) && isHeadRole_(cur.role)) {
      if (status !== '검수완료') return { success:false, message:'IKRC 헤드 대회평가는 제출 즉시 확정되므로 검수 상태를 변경하지 않습니다.' };
      if (!reviewCompletedStatus_(cur.review_status)) {
        await env.DB.prepare("UPDATE scores SET review_status='검수완료' WHERE id=? AND competition_code='IKRC'").bind(id).run();
      }
      continue;
    }
    if (managerScope && !managerScope.allows(cur)) {
      return { success:false, message:'다른 스테이션 평가 상태는 변경할 수 없습니다.' };
    }
    if (!canReviewScoreRow_(cur, auth.actor, code, manager)) {
      return { success: false, message: '본인이 제출한 평가만 직접 검수할 수 있습니다. 전체 검수는 관리자 또는 대회팀장 권한이 필요합니다.' };
    }
    if (safeStr(cur.review_status) === '검수완료' && status !== '검수완료' && !manager) {
      return { success: false, message: '검수완료 항목을 되돌리는 권한은 관리자 또는 대회팀장에게만 있습니다.' };
    }
    const saved=await env.DB.prepare('UPDATE scores SET review_status=? WHERE id=? AND competition_code=? AND payload_json IS ? AND review_status IS ?').bind(status,id,code,cur.payload_json,cur.review_status).run();
    if(saved.meta&&Number(saved.meta.changes)===0)return {success:false,stale:true,message:'동시에 변경된 평가가 있어 상태를 바꾸지 않았습니다. 최신 기록을 다시 확인해주세요.'};
    if (code === 'IKRC') await invalidateIkrcStationFinalizationForScore_(env, cur, cfg);
  }
  return { success: true, message: '상태 변경 완료' };
}
async function deleteReviewRow(env, competitionCode, rowIndex, actorArg, expectedRevision) {
  const code = safeStr(competitionCode).toUpperCase();
  const token = safeStr(typeof actorArg==='string'?actorArg:actorArg?.judgeToken||actorArg?.actorToken);
  const actor = await getActor(env, {judgeToken:token});
  if (!hasAdmin(actor)) return { success: false, message: '삭제는 전체 관리자만 가능합니다.' };
  const ref = parseReviewRowRef_(rowIndex);
  const current = await env.DB.prepare('SELECT * FROM scores WHERE id=? AND competition_code=?').bind(ref.id, code).first();
  if (!current) return {success:false,message:'삭제할 제출 기록을 찾을 수 없습니다. 평가 목록을 새로고침해주세요.'};
  if (ref.isVirtual && ref.payloadRowIndex >= (parseJson(current.payload_json,{}).rows || []).length) {
    return {success:false,message:'삭제할 평가 항목이 변경되었습니다. 목록을 새로고침해주세요.'};
  }
  const cfg = ['IKRC','KCR'].includes(code) ? await env.DB.prepare('SELECT current_round, option_settings FROM competitions WHERE code=?').bind(code).first() : null;
  if (code === 'KCR' && kcrClosedScore_(current,kcrClosedPrelimStations_(cfg))) return kcrClosedResponse_();
  const stale = {success:false,stale:true,message:'평가가 변경되어 삭제하지 않았습니다. 목록을 새로고침한 뒤 다시 확인해주세요.'};
  if (expectedRevision && expectedRevision !== await finalEvaluationRevision_(current)) return stale;
  const remove=env.DB.prepare('DELETE FROM scores WHERE id=? AND competition_code=? AND payload_json IS ? AND review_status IS ? AND total_score IS ?')
    .bind(ref.id,code,current.payload_json,current.review_status,current.total_score);
  const stationToken=code==='IKRC'?ikrcStationFinalizationTokenForScore_(current,cfg):'';
  const result=stationToken?(await env.DB.batch([remove,env.DB.prepare("DELETE FROM sessions WHERE token=? AND kind='IKRC_STATION_FINALIZATION' AND changes()=1").bind(stationToken)]))[0]:await remove.run();
  if (Number(result.meta?.changes)!==1) return stale;
  return { success: true, message: '삭제 완료' };
}



function mobRoleCategoryServer_(roleText) {
  const r = safeStr(roleText).replace(/\s/g, '').toLowerCase();
  const hasTech = /테크|기술|technical|tech|^t\d*$|^tjudge\d*$|^technicaljudge\d*$/.test(r);
  const hasSens = /센서|감각|sensory|sensor|^s\d*$|^sjudge\d*$|^sensoryjudge\d*$/.test(r);
  if (hasTech && !hasSens) return 'technical';
  if (hasSens && !hasTech) return 'sensory';
  if (hasTech) return 'technical';
  if (hasSens) return 'sensory';
  return '';
}
function mobCategoryLabelServer_(category) {
  return category === 'technical' ? '테크니컬 헤드 심사위원 켈리브레이션' : (category === 'sensory' ? '센서리 헤드 심사위원 켈리브레이션' : 'MOB 켈리브레이션');
}
function mobCalCheckToken_(team, category, participantNo, round='') {
  return ['mobcal', safeStr(team).replace(/\s+/g,'_') || 'ALL', safeStr(category) || 'all', safeStr(round).replace(/\s+/g,'_') || 'round', safeStr(participantNo).replace(/\s+/g,'_')].join(':').slice(0, 180);
}
function mobTeamMatchesServer_(requestedTeam, rowTeam) {
  const req = safeStr(requestedTeam), row = safeStr(rowTeam);
  if (!req || !row) return true;
  if (req === row) return true;
  const reqNums = req.match(/\d+/g) || [];
  const rowNums = row.match(/\d+/g) || [];
  if (reqNums.length && rowNums.length && reqNums.some(n => rowNums.includes(n))) return true;
  // 헤드1팀 / 센서리1팀 / Head A / Team A처럼 접두어가 달라도 같은 역할 그룹이면 운영 중 비교 가능해야 한다.
  const normalize = v => safeStr(v)
    .replace(/헤드|심사위원|심사|센서리|테크니컬|기술|팀|조|MOB|IKRC|head|judge|sensory|sensor|technical|tech|team|group|station/ig,'')
    .replace(/[^0-9a-zA-Z가-힣]/g,'')
    .toLowerCase();
  const reqCore = normalize(req);
  const rowCore = normalize(row);
  return !!reqCore && !!rowCore && (reqCore === rowCore || reqCore.indexOf(rowCore) > -1 || rowCore.indexOf(reqCore) > -1);
}
function calibrationSortValue_(item) {
  const t = safeStr(item && (item.submittedAt || item['제출시간'] || item.createdAt || item['생성시간']));
  const id = Number(item && (item.rowIndex || item.id || 0)) || 0;
  return [t, String(id).padStart(12, '0')].join('|');
}
function calibrationJudgeIdentityKey_(item) {
  item = item || {};
  const judge = itemJudgeIdentityKey_(item);
  const round = safeStr(item.round || item['라운드']).replace(/\s+/g,'').toLowerCase();
  const subject = safeStr(
    item.unit || item['샘플번호'] || item['컵번호'] || item['참가자번호'] ||
    item['참가자 번호'] || item.participantNo || item.sampleNo || item.teamNo
  ).replace(/\s+/g,'').toUpperCase();
  const role = safeStr(item.role || item['역할'] || item.judgeRole || item['심사위원역할']).replace(/\s+/g,'').toLowerCase();
  const team = safeStr(item.team || item['팀'] || item.teamGroup || item['평가팀']).replace(/\s+/g,'').toLowerCase();
  const mode = safeStr(item.mode || item['모드']).replace(/\s+/g,'').toLowerCase();
  return [judge || ('row' + safeStr(item.rowIndex || item.id || '')), round, subject, role, team, mode].join('|');
}
function latestCalibrationRowsByJudge_(rows) {
  const map = new Map();
  (rows || []).forEach(item => {
    const key = calibrationJudgeIdentityKey_(item);
    const prev = map.get(key);
    if (!prev || calibrationSortValue_(item) >= calibrationSortValue_(prev)) map.set(key, item);
  });
  return Array.from(map.values()).sort((a,b) => {
    const aj = safeStr(a.judgeName || a['심사위원명']).localeCompare(safeStr(b.judgeName || b['심사위원명']), 'ko');
    if (aj) return aj;
    return calibrationSortValue_(a).localeCompare(calibrationSortValue_(b));
  });
}
function canonicalCalibrationScopeTeam_(team) {
  const t = safeStr(team);
  return t ? ('TEAM:' + t.replace(/\s+/g, '_').slice(0, 64)) : 'ALL';
}
function mobCalNumberFromItem_(item) {
  return safeStr(item.unit || item['참가자번호'] || item['참가자 번호'] || item['선수번호'] || item['번호'] || item['컵번호']);
}
function mobScoreObjectFromItem_(item) {
  function n(keys){ const v = firstNumberFromKeys_(item, keys); return v === null ? 0 : v; }
  const pre = n(['Pre-Service Station(시연 전 작업대)','Pre-Service Station']);
  const service = n(['Service Station(시연 중 작업대)','Service Station']);
  const post = n(['Post-Service Station(시연 후 작업대)','Post-Service Station']);
  const signatureTechPre = n(['Signature Technical Pre-Service Station(창작음료 시연 전 작업대)','Signature Technical Pre-Service Station']);
  const signatureTechService = n(['Signature Technical Service Station(창작음료 시연 중 작업대)','Signature Technical Service Station']);
  const signatureIngredientUse = n(['Signature Technical Ingredient Use(부재료 사용의 적절함)','Signature Technical Ingredient Use']);
  const signatureTechPost = n(['Signature Technical Post-Service Station(창작음료 시연 후 작업대)','Signature Technical Post-Service Station']);
  const sweetness = n(['Sweetness(스윗니스)','Sweetness']);
  const flavor = n(['Flavor(플레이버)','Flavor']);
  const balance = n(['Balance(균형)','Balance']);
  const cleanCup = n(['Clean Cup(클린컵)','Clean Cup']);
  const mouthfeel = n(['Mouthfeel(질감)','Mouthfeel']);
  const professionalism = n(['Professionalism(시연 전문성)','Professionalism']);
  const creativeForm = n(['Creative Form & Usability(형태와 용이성)','Form & Usability(형태와 용이성)','Creative Form']);
  const creativeFlavor = n(['Creative Flavor(창작 향미)','Creative Flavor']);
  const creativeBalance = n(['Creative Balance(균형)','Creative Balance']);
  const creativeMouthfeel = n(['Creative Mouthfeel(질감)','Creative Mouthfeel']);
  const creativeProfessionalism = n(['Creative Professionalism(전문성과 독창성)','Professionalism & Originality(전문성과 독창성)','Creative Professionalism']);
  const computedTechnicalTotal = Math.round((pre + service + signatureIngredientUse + post) * 10) / 10;
  const computedSensoryTotal = Math.round((sweetness + flavor + balance + cleanCup + mouthfeel + professionalism) * 10) / 10;
  const computedCreativeTotal = Math.round((creativeForm + creativeFlavor + creativeBalance + creativeMouthfeel + creativeProfessionalism) * 10) / 10;
  const total = Number(item.totalScore ?? item['총점'] ?? item['최종점수'] ?? item['총평가 반영점수'] ?? 0) || 0;
  const technicalTotal = n(['테크니컬 총점','Technical Total','technicalTotal']) || computedTechnicalTotal;
  const sensoryTotal = n(['센서리 총점','Sensory Total','sensoryTotal']) || computedSensoryTotal;
  const creativeTotal = n(['창작메뉴 총점','창작 메뉴 총점','Signature Total','creativeTotal']) || computedCreativeTotal;
  const timePenalty = n(['시간감점','시간 감점','Time Penalty','timePenalty']);
  const grossTotal = n(['감점 전 합산','감점전 합산','Gross Total','grossTotal']) || Math.round((technicalTotal + sensoryTotal + creativeTotal) * 10) / 10;
  const officialTotal = n(['총평가 반영점수','총 평가 반영점수','Official Total','officialTotal']) || total;
  return {
    id: item.rowIndex || '',
    participantNo: mobCalNumberFromItem_(item),
    judgeName: item.judgeName || item['심사위원명'] || '',
    team: item.team || item['팀'] || '',
    role: item.role || item['역할'] || '',
    mode: item.mode || item['모드'] || '',
    menu: item['메뉴'] || item.menu || '브루잉',
    total,
    technicalTotal,
    sensoryTotal,
    creativeTotal,
    grossTotal,
    officialTotal,
    timePenalty,
    timeText: firstNonEmpty([item['경기시간'], item['경기 시간'], item.timeText, item['Time']]),
    comment: firstNonEmpty([item['종합코멘트'], item['전체 코멘트'], item['평가메모'], item['평가의견'], item['심사평'], item.comment, item['Comment']]),
    submittedAt: item.submittedAt || item['제출시간'] || '',
    reviewStatus: item.status || item['검수상태'] || '',
    isHeadCalibration: isHeadRole_(item['역할'] || item.role),
    pre,
    service,
    post,
    signatureTechPre,
    signatureTechService,
    signatureIngredientUse,
    signatureTechPost,
    sweetness,
    flavor,
    balance,
    cleanCup,
    mouthfeel,
    professionalism,
    creativeForm,
    creativeFlavor,
    creativeBalance,
    creativeMouthfeel,
    creativeProfessionalism
  };
}
async function mobCalibrationRows_(env, requestedTeam, roleText, actorArg) {
  const auth = await requireActorForCode_(env, actorArg, 'MOB', 'MOB 심사 켈리브레이션 확인 권한이 없습니다. 다시 로그인해주세요.');
  if (!auth.ok) return { error: auth.res };
  const roleMap = auth.actor && auth.actor.roleMap && typeof auth.actor.roleMap === 'object' ? auth.actor.roleMap : {};
  const actorRole = safeStr(roleMap.MOB || (auth.actor && auth.actor.role));
  if (!hasManageAccess(auth.actor, 'MOB') && !isHeadRole_(actorRole)) {
    return { error: { success:false, message:'MOB 켈리브레이션은 헤드 심사위원 또는 대회팀장/관리자만 확인할 수 있습니다.' } };
  }
  const category = mobRoleCategoryServer_(roleText || actorRole);
  if (!category) return { error: { success:false, message:'센서리/테크니컬 헤드 역할을 확인할 수 없습니다. 운영계정 역할명을 확인해주세요.' } };
  const cfg = await readEvaluationCompetition_(env,'MOB');
  const currentRound = safeStr(cfg && cfg.current_round);
  const rawRows = await env.DB.prepare('SELECT * FROM scores WHERE competition_code=? ORDER BY id ASC').bind('MOB').all();
  const headers = mergeHeaders('MOB', rawRows.results || []);
  let rows = (rawRows.results || []).map(r => rowToReviewItem(r, 'MOB', headers, currentRound));
  rows = rows.filter(item => {
    const num = mobCalNumberFromItem_(item);
    if (!num) return false;
    if (currentRound && safeStr(item.round || item['라운드']) && safeStr(item.round || item['라운드']) !== currentRound) return false;
    const roleCat = mobRoleCategoryServer_(item['역할'] || item.role);
    if (roleCat !== category) return false;
    // MOB는 IKRC식 스테이션/팀 켈리브레이션이 아니다. 동일 참가자·라운드·역할
    // 카테고리의 일반 대회평가와 헤드 기준점수를 함께 비교한다.
    return true;
  });
  return { auth, category, currentRound, rows, label: mobCategoryLabelServer_(category) };
}
async function getMobCalibrationParticipantNumbers(env, requestedTeam, roleText, actorArg) {
  const data = await mobCalibrationRows_(env, requestedTeam, roleText, actorArg);
  if (data.error) return data.error;
  const normal = latestCalibrationRowsByJudge_(data.rows.filter(item => !isCalibrationMode_(item['모드'] || item.mode) && !isHeadRole_(item['역할'] || item.role)));
  if (!normal.length) return { success:true, numbers:[] };
  const checksRaw = await env.DB.prepare('SELECT token, payload_json FROM sessions WHERE kind=?').bind('MOB_CALIBRATION_CHECK').all();
  const checks = new Map();
  (checksRaw.results || []).forEach(r => checks.set(r.token, parseJson(r.payload_json, {})));
  const by = new Map();
  normal.forEach(item => {
    const no = mobCalNumberFromItem_(item);
    const token = mobCalCheckToken_(canonicalCalibrationScopeTeam_(), data.category, no, data.currentRound);
    const legacyToken = mobCalCheckToken_(requestedTeam, data.category, no, data.currentRound);
    const cur = by.get(no) || { participantNo:no, checked:false, judgeCount:0, headCount:0, latestSubmittedAt:'', checkedAt:'', checkerName:'', categoryLabel:data.label };
    cur.judgeCount += 1;
    const submittedAt = safeStr(item.submittedAt || item['제출시간']);
    if (submittedAt && (!cur.latestSubmittedAt || submittedAt > cur.latestSubmittedAt)) cur.latestSubmittedAt = submittedAt;
    const check = checks.get(token) || checks.get(legacyToken);
    if (check && check.checkedAt) { cur.checked = true; cur.checkedAt = check.checkedAt; cur.checkerName = check.checkerName || ''; }
    by.set(no, cur);
  });
  // 확인완료 뒤에도 헤드가 점수·코멘트를 다시 열어볼 수 있도록 목록에 유지한다.
  // The strict API transport requires an explicit success envelope, including empty lists.
  return { success:true, numbers:Array.from(by.values()).sort((a,b) => safeStr(a.participantNo).localeCompare(safeStr(b.participantNo), 'ko', {numeric:true})) };
}
async function getMobCalibrationResultsByParticipant(env, participantNo, requestedTeam, roleText, actorArg) {
  const data = await mobCalibrationRows_(env, requestedTeam, roleText, actorArg);
  if (data.error) return data.error;
  const no = safeStr(participantNo);
  if (!no) return { success:true, rows:[] };
  const targetRows = data.rows.filter(item => mobCalNumberFromItem_(item) === no);
  const normal = latestCalibrationRowsByJudge_(targetRows.filter(item => !isCalibrationMode_(item['모드'] || item.mode) && !isHeadRole_(item['역할'] || item.role)));
  const heads = latestCalibrationRowsByJudge_(targetRows.filter(item => isCalibrationMode_(item['모드'] || item.mode) && isHeadRole_(item['역할'] || item.role)));
  return { success:true, rows:normal.concat(heads).map(mobScoreObjectFromItem_).sort((a,b) => Number(a.isHeadCalibration) - Number(b.isHeadCalibration) || safeStr(a.judgeName).localeCompare(safeStr(b.judgeName), 'ko')) };
}
async function markMobCalibrationChecked(env, participantNo, requestedTeam, checkerName, roleText, actorArg) {
  const data = await mobCalibrationRows_(env, requestedTeam, roleText, actorArg);
  if (data.error) return data.error;
  const no = safeStr(participantNo);
  if (!no) return { success:false, message:'참가자 번호가 없습니다.' };
  const scopeTeam = canonicalCalibrationScopeTeam_();
  const token = mobCalCheckToken_(scopeTeam, data.category, no, data.currentRound);
  const payload = { competitionCode:'MOB', participantNo:no, team:safeStr(requestedTeam), scopeTeam, category:data.category, role:safeStr(roleText), checkerName:safeStr(checkerName), checkedAt:nowIso(), round:data.currentRound };
  await env.DB.prepare('INSERT OR REPLACE INTO sessions (token, kind, payload_json, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(token, 'MOB_CALIBRATION_CHECK', JSON.stringify(payload), '2035-12-31T23:59:59.000Z', nowIso()).run();
  return { success:true, message:'검수완료 처리되었습니다.', participantNo:no, checkedAt:payload.checkedAt };
}


function ikrcCalCheckToken_(scopeKey, sampleNo, round, checkerKey) {
  return 'IKRC_CAL_CHECK_V2:' + [safeStr(scopeKey) || 'ALL', safeStr(round) || '-', safeStr(sampleNo), safeStr(checkerKey) || '-'].map(encodeURIComponent).join(':');
}
function ikrcCalibrationCheckerKey_(actor) {
  actor = actor || {};
  return operatorIdentityKey_(actor.name || actor.judgeName || actor.operatorName || '', actor.phone || '') || normalizePersonName_(actor.name || actor.judgeName || actor.operatorName || '') || 'manager';
}
function ikrcCalibrationScope_(requestedScope, actor, stations=[]) {
  const raw = requestedScope && typeof requestedScope === 'object' ? requestedScope : { scope:'station', team:requestedScope };
  let team = safeStr(raw.team || raw.requestedTeam);
  let scope = safeStr(raw.scope || raw.mode).toLowerCase() === 'all' ? 'all' : 'station';
  const requestedStationId = safeStr(raw.stationId || raw.stationID);
  const station = scope === 'station' ? ((stations || []).find(item => safeStr(item.id) === requestedStationId) || ikrcFindStationByAssignmentServer_(team, stations)) : null;
  if (scope === 'station' && !station) team = '';
  if (station) team = station.label;
  const key = scope === 'station' ? ('STATION:' + safeStr((station && station.id) || team).replace(/\s+/g, '_').slice(0, 64)) : 'ALL';
  return {
    scope,
    team,
    station:station ? {id:station.id, label:station.label, prefix:station.prefix} : null,
    key,
    label:scope === 'station' ? ('스테이션 · ' + (station ? station.label : team)) : '전체 심사위원'
  };
}
function ikrcStationCalibrationMode_(mode) {
  return isCalibrationMode_(mode) && /팀별|스테이션|station/i.test(safeStr(mode));
}
function ikrcScoreMode_(scoreRow) {
  const payload = parseJson(scoreRow && scoreRow.payload_json, {});
  return safeStr((scoreRow && scoreRow.mode) || payload.mode || payload.evalMode);
}
function ikrcScoreRound_(scoreRow) {
  const payload = parseJson(scoreRow && scoreRow.payload_json, {});
  return safeStr((scoreRow && scoreRow.round) || payload.round || payload.currentRound || payload.roundName);
}
function ikrcHeadCalibrationStations_(scoreRows, actor, stations, currentRound) {
  const allowed = (stations || []).filter(station => (scoreRows || []).some(scoreRow => {
    if (!scoreOwnedByActor_(scoreRow, actor)) return false;
    if (!ikrcStationCalibrationMode_(ikrcScoreMode_(scoreRow))) return false;
    const scoreRound = ikrcScoreRound_(scoreRow);
    if (currentRound && scoreRound && scoreRound !== currentRound) return false;
    return ikrcScoreBelongsToStationServer_(scoreRow, station);
  }));
  const teamMap = actor && actor.teamMap && typeof actor.teamMap === 'object' ? actor.teamMap : {};
  const assignments = [teamMap.IKRC, actor && actor.teamGroup, actor && actor.team, actor && actor.requestedTeam].map(safeStr).filter(Boolean);
  assignments.forEach(assignment => {
    const assigned = ikrcFindStationByAssignmentServer_(assignment, stations || []);
    if (assigned && !allowed.some(station => safeStr(station.id) === safeStr(assigned.id))) allowed.push(assigned);
  });
  return allowed;
}
function ikrcHeadOfficialStations_(scoreRows, actor, stations, currentRound) {
  const assigned = ikrcFindStationByAssignmentServer_(ikrcActorTeamServer_(actor), stations || []);
  if (assigned && roundName_(currentRound,'')!=='결선') return [assigned];
  const allowed = (stations || []).filter(station => (scoreRows || []).some(scoreRow => {
    if (!scoreOwnedByActor_(scoreRow, actor)) return false;
    if (isCalibrationMode_(ikrcScoreMode_(scoreRow))) return false;
    const scoreRound = ikrcScoreRound_(scoreRow);
    if (currentRound && scoreRound && scoreRound !== currentRound) return false;
    return ikrcScoreBelongsToStationServer_(scoreRow, station);
  }));
  if(assigned&&!allowed.some(station=>station.id===assigned.id))allowed.unshift(assigned);
  return allowed;
}
async function getIkrcCalibrationScopeOptions(env, actorArg) {
  const auth = await requireActorForCode_(env, actorArg, 'IKRC', 'IKRC 심사 켈리브레이션 확인 권한이 없습니다. 다시 로그인해주세요.');
  if (!auth.ok) return auth.res;
  const roleMap = auth.actor && auth.actor.roleMap && typeof auth.actor.roleMap === 'object' ? auth.actor.roleMap : {};
  const actorRole = safeStr(roleMap.IKRC || (auth.actor && (auth.actor.role || auth.actor.judgeRole || auth.actor.operatorRole)));
  const canManageAll = hasManageAccess(auth.actor, 'IKRC');
  if (!isHeadRole_(actorRole) && !canManageAll) return { success:false, message:'심사 켈리브레이션 확인 권한이 없습니다.' };
  const cfg = await readEvaluationCompetition_(env,'IKRC');
  const currentRound = safeStr(cfg && cfg.current_round);
  const stations = ikrcStationsForPurposeServer_(cfg, currentRound, 'calibration');
  const rawRows = await env.DB.prepare('SELECT * FROM scores WHERE competition_code=? ORDER BY id ASC').bind('IKRC').all();
  const allowed = canManageAll ? stations : ikrcHeadCalibrationStations_(rawRows.results || [], auth.actor, stations, currentRound);
  return {
    success:true,
    currentRound,
    canViewOverall:false,
    canManageAll,
    stations:allowed.map(station => ({ id:station.id, label:station.label, prefix:station.prefix, start:station.start, end:station.end, ...(Array.isArray(station.cupNumbers)?{cupNumbers:station.cupNumbers}:{}) }))
  };
}
function ikrcSeedMatchToken_(matchNo) { return 'IKRC_SEED_MATCH:' + encodeURIComponent(safeStr(matchNo)); }
function ikrcSeedResultToken_(targetType, targetValue) { return 'IKRC_SEED_RESULT:' + encodeURIComponent(safeStr(targetType) || 'participant') + ':' + encodeURIComponent(safeStr(targetValue)); }
function ikrcSeedSavedAt_(old) { return new Date(Math.max(Date.now(),(Date.parse(old && old.savedAt)||0)+1)).toISOString(); }
function ikrcSampleNoFromItem_(item) { return safeStr(item && (item['샘플번호'] || item.sampleNo || item.unit || item['컵번호'] || item['Cup No'])); }
function ikrcParticipantNoFromItem_(item) { return safeStr(item && (item['참가자 번호'] || item['참가자번호'] || item.participantNo || item.uniqueNo || item['선수번호'])); }
function ikrcScoreObjectFromItem_(item) {
  item = item || {};
  const extraComment = firstNonEmpty([item['종합코멘트'], item['전체 코멘트'], item['평가메모'], item['평가의견'], item['심사평'], item.comment, item.memo]);
  return {
    sampleNo: ikrcSampleNoFromItem_(item),
    participantNo: ikrcParticipantNoFromItem_(item),
    judgeName: item['심사위원명'] || item.judgeName || '',
    team: item['팀'] || item.team || '',
    role: item['역할'] || item.role || '',
    mode: item['모드'] || item.mode || '',
    total: toNumber(item['총점'] ?? item.totalScore) || 0,
    flavor: itemScore_(item, ['Flavor(플레이버) ×3','Flavor(플레이버)','Flavor']),
    cleanCup: itemScore_(item, ['Clean Cup(클린컵) ×2','Clean Cup(클린컵)','Clean Cup']),
    sweetness: itemScore_(item, ['Sweetness(스윗니스) ×2','Sweetness(스윗니스)','Sweetness']),
    acidity: itemScore_(item, ['Acidity(산미)','Acidity']),
    mouthfeel: itemScore_(item, ['Mouthfeel(마우스필) ×2','Mouthfeel(마우스필)','Mouthfeel']),
    comment: extraComment,
    submittedAt: item.submittedAt || item['제출시간'] || '',
    isHeadCalibration: isHeadRole_(item['역할'] || item.role)
  };
}
function ikrcSensoryBaseScoreFromItem_(item) {
  item = item || {};
  if (toNumber(item.ikrcRoastingScore) !== null) return toNumber(item.ikrcRoastingScore);
  const flavor = firstNumberFromKeys_(item, ['Flavor(플레이버) ×3','Flavor(플레이버)','Flavor']);
  const clean = firstNumberFromKeys_(item, ['Clean Cup(클린컵) ×2','Clean Cup(클린컵)','Clean Cup']);
  const sweet = firstNumberFromKeys_(item, ['Sweetness(스윗니스) ×2','Sweetness(스윗니스)','Sweetness']);
  const acidity = firstNumberFromKeys_(item, ['Acidity(산미)','Acidity']);
  const mouth = firstNumberFromKeys_(item, ['Mouthfeel(마우스필) ×2','Mouthfeel(마우스필)','Mouthfeel']);
  if ([flavor, clean, sweet, acidity, mouth].every(v => v !== null)) return roundScoreValue_((flavor * 3) + (clean * 2) + (sweet * 2) + acidity + (mouth * 2));
  const direct = toNumber(item['총점'] ?? item.totalScore);
  if (direct === null) return null;
  const seed = roundName_(item.round || item['라운드'], '') === '결선' ? ikrcSeedBonusFromExtra_(item) : 0;
  return roundScoreValue_(Math.max(0, direct - seed));
}
async function ikrcCalibrationRows_(env, requestedScope, actorArg) {
  const auth = await requireActorForCode_(env, actorArg, 'IKRC', 'IKRC 심사 켈리브레이션 확인 권한이 없습니다. 다시 로그인해주세요.');
  if (!auth.ok) return { error: auth.res };
  const roleMap = auth.actor && auth.actor.roleMap && typeof auth.actor.roleMap === 'object' ? auth.actor.roleMap : {};
  const actorRole = safeStr(roleMap.IKRC || (auth.actor && (auth.actor.role || auth.actor.judgeRole || auth.actor.operatorRole)));
  const canManageAll = hasManageAccess(auth.actor, 'IKRC');
  if (!isHeadRole_(actorRole) && !canManageAll) return { error: { success:false, message:'심사 켈리브레이션 확인 권한이 없습니다.' } };
  const checkerKey = ikrcCalibrationCheckerKey_(auth.actor);
  const cfg = await readEvaluationCompetition_(env,'IKRC');
  const currentRound = safeStr(cfg && cfg.current_round);
  const stations = ikrcStationsForPurposeServer_(cfg, currentRound, 'calibration');
  const rawRows = await env.DB.prepare('SELECT * FROM scores WHERE competition_code=? ORDER BY id ASC').bind('IKRC').all();
  let scope = ikrcCalibrationScope_(requestedScope, auth.actor, stations);
  const allowedStations = canManageAll ? stations : ikrcHeadCalibrationStations_(rawRows.results || [], auth.actor, stations, currentRound);
  if (scope.scope !== 'station') scope = ikrcCalibrationScope_({scope:'station', stationId:allowedStations[0] && allowedStations[0].id}, auth.actor, stations);
  if (scope.scope === 'station') {
    const requestedStation = scope.station || (!safeStr(requestedScope && requestedScope.stationId) ? allowedStations[0] : null);
    if (!requestedStation || !allowedStations.some(station => safeStr(station.id) === safeStr(requestedStation.id))) {
      return { error: { success:false, message:'확인할 수 있는 스테이션 결과가 아직 없습니다.' } };
    }
    scope = ikrcCalibrationScope_({scope:'station', stationId:requestedStation.id, team:requestedStation.label}, auth.actor, stations);
  }
  const headers = mergeHeaders('IKRC', rawRows.results || []);
  let rows = (rawRows.results || []).map(r => rowToReviewItem(r, 'IKRC', headers, currentRound));
  rows = rows.filter(item => {
    const no = ikrcSampleNoFromItem_(item);
    if (!no) return false;
    if (currentRound && safeStr(item.round || item['라운드']) && safeStr(item.round || item['라운드']) !== currentRound) return false;
    const mode = safeStr(item['모드'] || item.mode);
    if (!isCalibrationMode_(mode)) return false;
    if (scope.scope === 'station') {
      if (!/팀별|스테이션/.test(mode)) return false;
      if (scope.station) return ikrcPayloadBelongsToStationServer_(item.payload, scope.station, ikrcSampleNoFromItem_(item));
      const rowTeam = safeStr(item['팀'] || item.team || item['평가팀']);
      if (!rowTeam || !mobTeamMatchesServer_(scope.team, rowTeam)) return false;
    } else if (/팀별|스테이션/.test(mode)) return false;
    return true;
  });
  return { auth, currentRound, rows, scope, checkerKey };
}
async function getIkrcCalibrationCupNumbers(env, requestedScope, actorArg) {
  const data = await ikrcCalibrationRows_(env, requestedScope, actorArg);
  if (data.error) return data.error;
  const normal = latestCalibrationRowsByJudge_(data.rows.filter(item => !isHeadRole_(item['역할'] || item.role)));
  const heads = latestCalibrationRowsByJudge_(data.rows.filter(item => isHeadRole_(item['역할'] || item.role)));
  const visibleRows = normal.concat(heads);
  if (!visibleRows.length) return [];
  const checksRaw = await env.DB.prepare('SELECT token, payload_json FROM sessions WHERE kind=?').bind('IKRC_CALIBRATION_CHECK').all();
  const checks = new Map();
  (checksRaw.results || []).forEach(r => checks.set(r.token, parseJson(r.payload_json, {})));
  const by = new Map();
  visibleRows.forEach(item => {
    const sampleNo = ikrcSampleNoFromItem_(item);
    const token = ikrcCalCheckToken_(data.scope.key, sampleNo, data.currentRound, data.checkerKey);
    const cur = by.get(sampleNo) || { sampleNo, checked:false, judgeCount:0, headCount:0, latestSubmittedAt:'', checkedAt:'', checkerName:'' };
    if (isHeadRole_(item['역할'] || item.role)) cur.headCount += 1;
    else cur.judgeCount += 1;
    const submittedAt = safeStr(item.submittedAt || item['제출시간']);
    if (submittedAt && (!cur.latestSubmittedAt || submittedAt > cur.latestSubmittedAt)) cur.latestSubmittedAt = submittedAt;
    const check = checks.get(token);
    if (check && check.checkedAt) { cur.checkedAt = check.checkedAt; cur.checkerName = check.checkerName || ''; }
    by.set(sampleNo, cur);
  });
  return Array.from(by.values()).map(item => {
    item.checked = !!item.checkedAt && (!item.latestSubmittedAt || item.latestSubmittedAt <= item.checkedAt);
    return item;
  }).sort((a,b) => Number(a.checked) - Number(b.checked) || safeStr(a.sampleNo).localeCompare(safeStr(b.sampleNo), 'ko', {numeric:true}));
}
async function getIkrcCalibrationResultsByCup(env, sampleNo, requestedScope, actorArg) {
  const data = await ikrcCalibrationRows_(env, requestedScope, actorArg);
  if (data.error) return data.error;
  const no = safeStr(sampleNo);
  if (!no) return [];
  const targetRows = data.rows.filter(item => ikrcSampleNoFromItem_(item) === no);
  const normal = latestCalibrationRowsByJudge_(targetRows.filter(item => !isHeadRole_(item['역할'] || item.role)));
  const heads = latestCalibrationRowsByJudge_(targetRows.filter(item => isHeadRole_(item['역할'] || item.role)));
  return normal.concat(heads).map(ikrcScoreObjectFromItem_).sort((a,b) => Number(a.isHeadCalibration) - Number(b.isHeadCalibration) || safeStr(a.judgeName).localeCompare(safeStr(b.judgeName), 'ko'));
}
async function markIkrcCalibrationChecked(env, sampleNo, requestedScope, checkerName, roleText, actorArg) {
  const data = await ikrcCalibrationRows_(env, requestedScope, actorArg);
  if (data.error) return data.error;
  const no = safeStr(sampleNo);
  if (!no) return { success:false, message:'컵/샘플 번호가 없습니다.' };
  const token = ikrcCalCheckToken_(data.scope.key, no, data.currentRound, data.checkerKey);
  const payload = { competitionCode:'IKRC', sampleNo:no, team:data.scope.team, scope:data.scope.scope, scopeKey:data.scope.key, checkerKey:data.checkerKey, role:safeStr(roleText), checkerName:safeStr(checkerName), checkedAt:nowIso(), round:data.currentRound };
  await env.DB.prepare('INSERT OR REPLACE INTO sessions (token, kind, payload_json, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(token, 'IKRC_CALIBRATION_CHECK', JSON.stringify(payload), '2035-12-31T23:59:59.000Z', nowIso()).run();
  return { success:true, message:'현재 범위와 내 계정에 확인 처리되었습니다.', sampleNo:no, checkedAt:payload.checkedAt, scope:data.scope };
}

function latestOfficialJudgeRowsByUnit_(rows) {
  const byUnit = new Map();
  (rows || []).forEach(item => {
    const unit = ikrcSampleNoFromItem_(item) || itemNumber_(item) || safeStr(item && item.rowIndex);
    if (!unit) return;
    if (!byUnit.has(unit)) byUnit.set(unit, []);
    byUnit.get(unit).push(item);
  });
  return Array.from(byUnit.values()).flatMap(latestOfficialJudgeRows_);
}
function ikrcStationFinalizationToken_(round, stationId) {
  return 'IKRC_STATION_FINAL:' + [safeStr(round) || '-', safeStr(stationId) || '-'].map(encodeURIComponent).join(':');
}
async function getIkrcStationFinalization_(env, round, station) {
  if (!station) return null;
  const token = ikrcStationFinalizationToken_(round, station.id);
  const row = await env.DB.prepare("SELECT payload_json FROM sessions WHERE token=? AND kind='IKRC_STATION_FINALIZATION'").bind(token).first();
  return row ? parseJson(row.payload_json, null) : null;
}
function ikrcStationFinalizationTokenForScore_(scoreRow, cfg) {
  if (!scoreRow || isCalibrationMode_(ikrcScoreMode_(scoreRow))) return '';
  const round = ikrcScoreRound_(scoreRow) || safeStr(cfg && cfg.current_round);
  const station = ikrcStationsForPurposeServer_(cfg, round, 'competition').find(item => ikrcScoreBelongsToStationServer_(scoreRow, item));
  return station ? ikrcStationFinalizationToken_(round, station.id) : '';
}
async function invalidateIkrcStationFinalizationForScore_(env, scoreRow, cfg) {
  const token = ikrcStationFinalizationTokenForScore_(scoreRow, cfg);
  if (!token) return;
  await env.DB.prepare("DELETE FROM sessions WHERE token=? AND kind='IKRC_STATION_FINALIZATION'")
    .bind(token).run();
}
async function ikrcOfficialCalibrationRows_(env, requestedScope, actorArg) {
  const auth = await requireActorForCode_(env, actorArg, 'IKRC', 'IKRC 대회평가 스테이션 확인 권한이 없습니다. 다시 로그인해주세요.');
  if (!auth.ok) return { error:auth.res };
  const roleMap = auth.actor && auth.actor.roleMap && typeof auth.actor.roleMap === 'object' ? auth.actor.roleMap : {};
  const actorRole = safeStr(roleMap.IKRC || (auth.actor && (auth.actor.role || auth.actor.judgeRole || auth.actor.operatorRole)));
  const canManageAll = hasManageAccess(auth.actor, 'IKRC');
  if (!isHeadRole_(actorRole) && !canManageAll) {
    return { error:{ success:false, message:'대회평가 결과 확인 권한이 없습니다.' } };
  }
  const cfg = await readEvaluationCompetition_(env,'IKRC');
  const currentRound = safeStr(cfg && cfg.current_round);
  const stations = ikrcStationsForPurposeServer_(cfg, currentRound, 'competition');
  const rawRows = await env.DB.prepare('SELECT * FROM scores WHERE competition_code=? ORDER BY id ASC').bind('IKRC').all();
  const allowedStations = canManageAll ? stations : ikrcHeadOfficialStations_(rawRows.results || [], auth.actor, stations, currentRound);
  let scope = ikrcCalibrationScope_(requestedScope, auth.actor, stations);
  // 전체 켈리브레이션은 사용하지 않는다. 헤드·대회팀장·관리자 모두 선택한 스테이션 단위로 확인한다.
  if (scope.scope !== 'station') scope = ikrcCalibrationScope_({scope:'station', stationId:allowedStations[0] && allowedStations[0].id}, auth.actor, stations);
  if (scope.scope === 'station') {
    const requestedStation = scope.station || (!safeStr(requestedScope && requestedScope.stationId) ? allowedStations[0] : null);
    if (!requestedStation || !allowedStations.some(station => safeStr(station.id) === safeStr(requestedStation.id))) {
      return { error:{ success:false, message:'확인할 수 있는 스테이션 결과가 아직 없습니다.' } };
    }
    scope = ikrcCalibrationScope_({scope:'station', stationId:requestedStation.id, team:requestedStation.label}, auth.actor, stations);
  }
  const allRaw = ikrcApplyFinalPanel_(rawRows.results || [], await loadIkrcFinalPanel_(env), currentRound);
  const headers = mergeHeaders('IKRC', allRaw);
  let rows = allRaw.filter(scoreRow => {
    if (isCalibrationMode_(ikrcScoreMode_(scoreRow))) return false;
    const scoreRound = ikrcScoreRound_(scoreRow);
    if (currentRound && scoreRound && scoreRound !== currentRound) return false;
    if (scope.scope === 'station' && scope.station && !ikrcScoreBelongsToStationServer_(scoreRow, scope.station)) return false;
    return true;
  }).flatMap(row => rowToReviewItems_(row, 'IKRC', headers, currentRound));
  rows = ikrcApplyOfficialSelections_(rows, await loadIkrcOfficialSelections_(env));
  rows = latestOfficialJudgeRowsByUnit_(rows.filter(item => shouldCountItemInRanking_('IKRC', item)));
  return { auth, actorRole, canManageAll, cfg, currentRound, stations, allowedStations, scope, rows };
}
async function getIkrcOfficialCalibrationScopeOptions(env, actorArg) {
  const data = await ikrcOfficialCalibrationRows_(env, {scope:'station'}, actorArg);
  if (data.error) return data.error;
  return {
    success:true,
    currentRound:data.currentRound,
    canViewOverall:false,
    canManageAll:!!data.canManageAll,
    stations:data.allowedStations.map(station => ({ id:station.id, label:station.label, prefix:station.prefix, start:station.start, end:station.end, ...(Array.isArray(station.cupNumbers)?{cupNumbers:station.cupNumbers}:{}) }))
  };
}
async function getIkrcOfficialCalibrationCupNumbers(env, requestedScope, actorArg) {
  const data = await ikrcOfficialCalibrationRows_(env, requestedScope, actorArg);
  if (data.error) return data.error;
  const bySample = new Map();
  data.rows.forEach(item => {
    const sampleNo = ikrcSampleNoFromItem_(item);
    if (!sampleNo) return;
    const cur = bySample.get(sampleNo) || { sampleNo, judgeCount:0, headCount:0, sensoryReviewCount:0, panelComplete:false, reviewComplete:false, latestSubmittedAt:'' };
    if (isHeadRole_(item['역할'] || item.role)) cur.headCount += 1;
    else {
      cur.judgeCount += 1;
      if (reviewCompletedStatus_(item['검수상태'] || item.status)) cur.sensoryReviewCount += 1;
    }
    const submittedAt = safeStr(item.submittedAt || item['제출시간']);
    if (submittedAt && (!cur.latestSubmittedAt || submittedAt > cur.latestSubmittedAt)) cur.latestSubmittedAt = submittedAt;
    bySample.set(sampleNo, cur);
  });
  const items = Array.from(bySample.values()).map(item => {
    item.panelComplete = item.headCount + item.judgeCount > 0;
    item.reviewComplete = item.judgeCount > 0 && item.sensoryReviewCount === item.judgeCount;
    return item;
  }).sort((a,b) => Number(a.reviewComplete) - Number(b.reviewComplete) || safeStr(a.sampleNo).localeCompare(safeStr(b.sampleNo), 'ko', {numeric:true}));
  const finalization = data.scope.scope === 'station' ? await getIkrcStationFinalization_(env, data.currentRound, data.scope.station) : null;
  return { success:true, items, finalization };
}
async function getIkrcOfficialCalibrationResultsByCup(env, sampleNo, requestedScope, actorArg) {
  const data = await ikrcOfficialCalibrationRows_(env, requestedScope, actorArg);
  if (data.error) return data.error;
  const no = safeStr(sampleNo);
  if (!no) return { success:false, message:'샘플 번호가 없습니다.' };
  const target = latestOfficialJudgeRows_(data.rows.filter(item => ikrcSampleNoFromItem_(item) === no));
  const sensory = target.filter(item => !item.ikrcRankingExcluded && !isHeadRole_(item['역할'] || item.role));
  const heads = target.filter(item => isHeadRole_(item['역할'] || item.role));
  const submittedRows = heads.concat(sensory);
  const panelComplete = submittedRows.length > 0;
  const averagingRows = sensory.filter(item=>!itemOfficialDq_(item));
  const finalAverage = averagingRows.length ? reviewPopulationStats_(averagingRows.map(item => ikrcScoreObjectFromItem_(item).total)).avg : null;
  return {
    success:true,
    sampleNo:no,
    scope:data.scope,
    rows:submittedRows.map(ikrcScoreObjectFromItem_).sort((a,b) => Number(b.isHeadCalibration) - Number(a.isHeadCalibration) || safeStr(a.judgeName).localeCompare(safeStr(b.judgeName), 'ko')),
    judgeCount:sensory.length,
    headCount:heads.length,
    sensoryReviewCount:sensory.filter(item => reviewCompletedStatus_(item['검수상태'] || item.status)).length,
    reviewComplete:sensory.length > 0 && sensory.every(item => reviewCompletedStatus_(item['검수상태'] || item.status)),
    panelComplete,
    finalAverage,
    round:data.currentRound,
    headScoreIncluded:false,
    headScoreHidden:false,
    message:panelComplete ? `현재 제출된 헤드 ${heads.length}명과 센서리 ${sensory.length}명의 공식 평가를 함께 표시합니다.` : '아직 제출된 공식 평가가 없습니다.'
  };
}
async function finalizeIkrcStationEvaluation(env, requestedScope, actorArg) {
  const data = await ikrcOfficialCalibrationRows_(env, requestedScope, actorArg);
  if (data.error) return data.error;
  if (data.scope.scope !== 'station' || !data.scope.station) return { success:false, message:'최종확정할 스테이션을 먼저 선택해주세요.' };
  const targetStation = data.stations.find(item => safeStr(item.id) === safeStr(data.scope.station.id)) || data.scope.station;
  const units = ikrcUnitsForStationsServer_([targetStation]).map(item => item.unit);
  const stationRows = data.rows.filter(item => units.includes(ikrcSampleNoFromItem_(item)));
  if (!stationRows.length) return { success:false, message:'이 스테이션에 제출된 공식 평가가 없습니다. 평가 제출 후 다시 확인해주세요.' };
  const panels = units.map(unit => {
    const panel = ikrcOfficialPanelRows_(stationRows.filter(item => ikrcSampleNoFromItem_(item) === unit));
    return { unit, headCount:panel.headCount, sensoryCount:panel.sensoryCount, submittedCount:panel.headCount + panel.sensoryCount };
  });
  const payload = {
    competitionCode:'IKRC', round:data.currentRound, stationId:targetStation.id,
    stationLabel:targetStation.label, stationPrefix:targetStation.prefix,
    units, panels, submittedCount:stationRows.length,
    confirmedBy:safeStr(data.auth.actor && data.auth.actor.name), confirmedRole:data.actorRole,
    confirmedAt:nowIso()
  };
  const token = ikrcStationFinalizationToken_(data.currentRound, targetStation.id);
  await env.DB.prepare('INSERT OR REPLACE INTO sessions (token, kind, payload_json, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(token, 'IKRC_STATION_FINALIZATION', JSON.stringify(payload), '2035-12-31T23:59:59.000Z', payload.confirmedAt).run();
  return { success:true, message:`${targetStation.label}의 현재 제출 점수를 최종확정했습니다. 심사 인원수는 강제하지 않으며, 이후 제출이나 수정이 생기면 확정은 자동 해제됩니다.`, finalization:payload };
}
function ikrcSeedTargetKeysForItem_(item) {
  const keys = [];
  if (item.ikrcSeedParticipantId) keys.push(ikrcSeedResultToken_('participantId', item.ikrcSeedParticipantId));
  const participantNo = ikrcParticipantNoFromItem_(item);
  const sampleNo = ikrcSampleNoFromItem_(item) || itemNumber_(item) || item.unit;
  if (participantNo) keys.push(ikrcSeedResultToken_('participant', participantNo));
  if (sampleNo) keys.push(ikrcSeedResultToken_('sample', sampleNo));
  return keys;
}
function ikrcSeedResolveParticipant_(participants, target) {
  const type = safeStr(target && target.targetType), value = safeStr(target && target.targetValue);
  const matches = (participants || []).filter(row => type === 'participantId'
    ? String(row.id) === value
    : (type === 'sample' || /-/.test(value)
      ? participantKey_(ikrcBlindUnitFromRow_(row, '결선')) === participantKey_(value)
      : safeStr(participantRoundNumber_(row, 'IKRC', '결선')) === value));
  return value && matches.length === 1 ? matches[0] : null;
}
async function ikrcSeedParticipants_(env) {
  const raw = await env.DB.prepare('SELECT * FROM participants WHERE competition_code=? ORDER BY id').bind('IKRC').all();
  return ikrcParticipantsForRound_(raw.results || [], '결선');
}
async function loadIkrcSeedResultMap_(env, participants=null) {
  participants = participants || await ikrcSeedParticipants_(env);
  const raw = await env.DB.prepare('SELECT token, payload_json FROM sessions WHERE kind=?').bind('IKRC_SEED_RESULT').all();
  const map = new Map();
  // Stable roster IDs decouple Seed to Cup from the roasting blind code. Read old
  // code-based results without rewriting them; an explicit new result wins.
  const records = (raw.results || []).map(r => ({...parseJson(r.payload_json, {}),token:r.token,rawJson:r.payload_json}));
  records.sort((a,b) => Number(a.targetType === 'participantId') - Number(b.targetType === 'participantId') || safeStr(a.savedAt).localeCompare(safeStr(b.savedAt)));
  records.forEach(record => {
    const row = ikrcSeedResolveParticipant_(participants, record);
    if (row) map.set(ikrcSeedResultToken_('participantId', row.id), record);
  });
  return map;
}
function applyIkrcSeedBonusToItem_(item, seedMap) {
  if (!item || !seedMap || !seedMap.size) return item;
  if (roundName_(item.round || item['라운드'], '') !== '결선') return item;
  let best = null;
  for (const key of ikrcSeedTargetKeysForItem_(item)) {
    const p = seedMap.get(key);
    if (p && p.bonus !== undefined) { best = p; break; }
  }
  if (!best) return item;
  const bonus = ikrcSeedBonusFromValue_(best.bonus);
  const base = ikrcSensoryBaseScoreFromItem_(item) || 0;
  item.ikrcRoastingScore = base;
  item['Seed to Cup 가산점'] = bonus;
  item['Seed to Cup 메모'] = safeStr(best.memo || '');
  // The bonus belongs to the entrant, never to each judge's score sheet.
  item['총점'] = base;
  item['최종점수'] = base;
  item.totalScore = base;
  return item;
}
function ikrcFinalTimetableForRow_(row) {
  const schedule=parseJson(row && row.extra_json,{}).roundSchedules?.결선||{};
  const clean=value=>{
    const out={};value=value||{};
    for(const key of ['date','group','station','waitingTime','preparationTime','performanceTime','cleanupTime','judgingTime','rehearsalTime','location'])out[key]=safeStr(value[key]);
    out.order=Number.isInteger(Number(value.order))&&Number(value.order)>0?Number(value.order):0;
    return out;
  };
  return {roastingSchedule:clean(schedule),seedSchedule:clean(schedule.seedToCup)};
}
function canManageIkrcSeedToCup_(actor) {
  return hasManageAccess(actor, 'IKRC') || isStaffActorForCode_(actor, 'IKRC');
}
// A Seed-only result belongs to the registered finalist, never to a roasting
// station or a blind code. Do not manufacture a judge sheet for this event.
function ikrcSeedUnit_(row){return 'SEED-'+row.id;}
function seedFinalRanking_(participants,results){
  const ranks=[];
  for(const row of ikrcParticipantsForRound_(participants,'결선')){
    const result=results.get(ikrcSeedResultToken_('participantId',row.id));
    if(!result||result.deleted||result.bonus==null)continue;
    const score=ikrcSeedBonusFromValue_(result.bonus);
    ranks.push({competitionCode:'IKRC',round:'결선',unit:ikrcSeedUnit_(row),unitDisplay:'Seed to Cup',
      playerNameSummary:row.name,playerAffiliationSummary:participantIdentityFromRow_(row,'IKRC').affiliation,
      seedOnly:true,rankingScore:score,totalScore:score,scoreBasis:'Seed to Cup',tieBreakRule:'동점 공동 순위',
      headScoreIncluded:false,totalCount:1,reviewedCount:1,judgeCount:0});
  }
  ranks.sort((a,b)=>b.totalScore-a.totalScore);
  ranks.forEach((item,i)=>{
    item.rank=i&&ranks[i-1].totalScore===item.totalScore?ranks[i-1].rank:i+1;
    item.sharedRank=ranks[i-1]?.totalScore===item.totalScore||ranks[i+1]?.totalScore===item.totalScore;
    item.totalInRound=ranks.length;
  });
  return ranks;
}
function seedPublicResult_(rank){
  return {round:'결선','라운드':'결선',unit:rank.unit,'샘플번호':rank.unit,seedOnly:true,
    'Seed to Cup 점수':rank.totalScore,totalScore:rank.totalScore,'총점':rank.totalScore};
}
async function getIkrcSeedToCupConsole(env, actorArg) {
  const auth = await requireActorForCode_(env, actorArg, 'IKRC', 'IKRC Seed to Cup 조회 권한이 없습니다. 다시 로그인해주세요.');
  if (!auth.ok) return auth.res;
  if (!canManageIkrcSeedToCup_(auth.actor)) {
    return { success:false, message:'IKRC Seed to Cup은 관리자, 대회팀장 또는 운영진만 사용할 수 있습니다.' };
  }
  const cfg = await readEvaluationCompetition_(env,'IKRC');
  const seedOnly = plannedFinalFormat(cfg)==='seed';
  const participants = await ikrcSeedParticipants_(env);
  const rawRows = await env.DB.prepare('SELECT * FROM scores WHERE competition_code=? AND round=? ORDER BY id ASC').bind('IKRC', '결선').all();
  const headers = mergeHeaders('IKRC', rawRows.results || []);
  const roleRows = ikrcApplyFinalPanel_(rawRows.results || [], await loadIkrcFinalPanel_(env), cfg && cfg.current_round);
  let rows = roleRows.flatMap(r => rowToReviewItems_(r, 'IKRC', headers, cfg && cfg.current_round));
  rows = ikrcApplyOfficialSelections_(rows, await loadIkrcOfficialSelections_(env));
  rows = rows.filter(item => shouldCountItemInRanking_('IKRC', item));
  rows = rows.filter(item => roundName_(item.round || item['라운드']) === '결선');
  const resultMap = await loadIkrcSeedResultMap_(env, participants);
  const finalists = sortRoundParticipants_(participants, 'IKRC', '결선').map(row => {
    const unit = ikrcBlindUnitFromRow_(row, '결선');
    const panel = ikrcOfficialPanelRows_(rows.filter(item => participantKey_(itemNumber_(item)) === participantKey_(unit)));
    const direct = resultMap.get(ikrcSeedResultToken_('participantId', row.id));
    return {targetType:'participantId',targetValue:String(row.id),participantNo:participantRoundNumber_(row,'IKRC','결선'),playerName:row.name,affiliation:participantIdentityFromRow_(row,'IKRC').affiliation,
      ...(!seedOnly?{sensoryRowCount:panel.sensoryCount,...ikrcFinalTimetableForRow_(row)}:{}),seedBonus:direct&&!direct.deleted ? ikrcSeedBonusFromValue_(direct.bonus) : 0,seedMemo:direct && !direct.deleted ? safeStr(direct.memo) : '',seedSaved:!!direct && !direct.deleted,seedSavedAt:direct ? safeStr(direct.savedAt) : ''};
  }).sort((a,b)=>(a.seedSchedule?.order||Number.MAX_SAFE_INTEGER)-(b.seedSchedule?.order||Number.MAX_SAFE_INTEGER));
  const matchRows = await env.DB.prepare('SELECT token, payload_json FROM sessions WHERE kind=?').bind('IKRC_SEED_MATCH').all();
  const matches = (matchRows.results || []).map(r => parseJson(r.payload_json, {})).filter(Boolean).map(match => {
    const out = {...match};
    for (const field of ['participantA','participantB']) {
      const row = ikrcSeedResolveParticipant_(participants, match[field]);
      out[field] = row ? {targetType:'participantId',targetValue:String(row.id),label:row.name+' · '+participantIdentityFromRow_(row,'IKRC').affiliation} : {...match[field],label:'선수 연결 확인 필요'};
    }
    return out;
  }).sort((a,b) => safeStr(a.matchNo).localeCompare(safeStr(b.matchNo), 'ko', {numeric:true}));
  const results = finalists.filter(item=>item.seedSaved).map(item=>({targetType:item.targetType,targetValue:item.targetValue,bonus:item.seedBonus,memo:item.seedMemo,savedAt:item.seedSavedAt}));
  return { success:true, isManager:true, currentRound:safeStr(cfg && cfg.current_round), finalists, matches, results, seedOnly, panel:seedOnly?null:{headCount:1,sensoryCount:5,sharedAcrossStations:true,headScoreIncluded:false} };
}
async function saveIkrcSeedToCupMatch(env, match, actorArg) {
  const auth = await requireActorForCode_(env, actorArg, 'IKRC', 'IKRC Seed to Cup 매치 저장 권한이 없습니다.');
  if (!auth.ok) return auth.res;
  if (!canManageIkrcSeedToCup_(auth.actor)) return { success:false, message:'IKRC Seed to Cup 매치 저장은 관리자, 대회팀장 또는 운영진만 가능합니다.' };
  const m = match || {};
  const matchNo = safeStr(m.matchNo);
  if (!matchNo || matchNo.length>80) return { success:false, message:'매치번호를 80자 이내로 입력해주세요.' };
  const participants = await ikrcSeedParticipants_(env);
  const a=ikrcSeedResolveParticipant_(participants,m.participantA), b=ikrcSeedResolveParticipant_(participants,m.participantB);
  if (!a || !b || a.id===b.id) return {success:false,message:'결선 진출자 중 서로 다른 선수 2명을 선택해주세요.'};
  const old=await env.DB.prepare('SELECT payload_json FROM sessions WHERE token=? AND kind=?').bind(ikrcSeedMatchToken_(matchNo),'IKRC_SEED_MATCH').first();
  if (old && (safeStr(m.originalMatchNo)!==matchNo || safeStr(m.expectedSavedAt)!==safeStr(parseJson(old.payload_json,{}).savedAt))) return {success:false,message:'이미 있거나 변경된 매치입니다. 목록을 새로고침한 뒤 수정해주세요.'};
  if (!old && m.originalMatchNo) return {success:false,message:'삭제된 매치입니다. 목록을 새로고침해주세요.'};
  const ref=row=>({targetType:'participantId',targetValue:String(row.id),label:row.name+' · '+participantIdentityFromRow_(row,'IKRC').affiliation});
  const payload = { competitionCode:'IKRC', round:'결선', matchNo, participantA:ref(a), participantB:ref(b), memo:safeStr(m.memo), status:m.status==='마감'?'마감':'오픈', savedAt:ikrcSeedSavedAt_(old && parseJson(old.payload_json,{})), savedBy:safeStr(auth.actor && auth.actor.name) };
  const write=await env.DB.prepare('INSERT OR REPLACE INTO sessions (token, kind, payload_json, expires_at, created_at) SELECT ?, ?, ?, ?, ? WHERE '+(old?'EXISTS(SELECT 1 FROM sessions WHERE token=? AND payload_json=?)':'NOT EXISTS(SELECT 1 FROM sessions WHERE token=?)'))
    .bind(ikrcSeedMatchToken_(matchNo),'IKRC_SEED_MATCH',JSON.stringify(payload),'2035-12-31T23:59:59.000Z',nowIso(),ikrcSeedMatchToken_(matchNo),...(old?[old.payload_json]:[])).run();
  if (!write.meta.changes) return {success:false,message:'다른 운영자가 매치를 변경했습니다. 새로고침해주세요.'};
  return { success:true, message:'Seed to Cup 매치를 저장했습니다.', match:payload };
}
async function updateIkrcSeedToCupResult(env, target, bonus, memo, actorArg) {
  const auth = await requireActorForCode_(env, actorArg, 'IKRC', 'IKRC Seed to Cup 결과 저장 권한이 없습니다.');
  if (!auth.ok) return auth.res;
  if (!canManageIkrcSeedToCup_(auth.actor)) return { success:false, message:'IKRC Seed to Cup 결과 저장은 관리자, 대회팀장 또는 운영진만 가능합니다.' };
  const participants=await ikrcSeedParticipants_(env), row=ikrcSeedResolveParticipant_(participants,target);
  if (!row || !/^[0-3]$/.test(safeStr(bonus))) return {success:false,message:'결선 선수와 +0·+1·+2·+3점 중 하나를 선택해주세요.'};
  const resultMap=await loadIkrcSeedResultMap_(env,participants), old=resultMap.get(ikrcSeedResultToken_('participantId',row.id));
  if (target.expectedSavedAt!==undefined && safeStr(target.expectedSavedAt)!==safeStr(old && old.savedAt)) return {success:false,message:'다른 운영자가 결과를 변경했습니다. 새로고침한 뒤 확인해주세요.'};
  const targetType='participantId',targetValue=String(row.id);
  const payload = { competitionCode:'IKRC', round:'결선', targetType, targetValue, bonus:Number(bonus), memo:safeStr(memo), savedAt:ikrcSeedSavedAt_(old), savedBy:safeStr(auth.actor && auth.actor.name) };
  const saved=await writeIkrcSeedResult_(env,row.id,payload,old);
  if (!saved) return {success:false,message:'결과가 변경되었습니다. 새로고침해주세요.'};
  return { success:true, message:'Seed to Cup 결과를 저장했습니다.', result:payload };
}
async function writeIkrcSeedResult_(env, id, payload, old) {
  const token=ikrcSeedResultToken_('participantId',id), priorToken=old ? old.token : token;
  const conditions=old?'EXISTS(SELECT 1 FROM sessions WHERE token=? AND payload_json=?)':'NOT EXISTS(SELECT 1 FROM sessions WHERE token=?)';
  const result=await env.DB.prepare('INSERT OR REPLACE INTO sessions(token,kind,payload_json,expires_at,created_at) SELECT ?,?,?,?,? WHERE '+conditions+(old&&priorToken!==token?' AND NOT EXISTS(SELECT 1 FROM sessions WHERE token=?)':''))
    .bind(token,'IKRC_SEED_RESULT',JSON.stringify(payload),'2035-12-31T23:59:59.000Z',nowIso(),priorToken,...(old?[old.rawJson]:[]),...(old&&priorToken!==token?[token]:[])).run();
  return !!result.meta.changes;
}
async function deleteIkrcSeedRecord(env, request, actorArg) {
  const auth=await requireActorForCode_(env,actorArg,'IKRC','Seed to Cup 관리 권한이 없습니다.');
  if(!auth.ok)return auth.res;
  if(!canManageIkrcSeedToCup_(auth.actor))return {success:false,message:'Seed to Cup 삭제 권한이 없습니다.'};
  const input=request||{};
  if(input.kind==='result') {
    const participants=await ikrcSeedParticipants_(env),row=ikrcSeedResolveParticipant_(participants,input);
    const map=await loadIkrcSeedResultMap_(env,participants),old=row&&map.get(ikrcSeedResultToken_('participantId',row.id));
    if(!old||old.deleted||safeStr(input.expectedSavedAt)!==safeStr(old.savedAt))return {success:false,message:'삭제할 결과가 없거나 변경되었습니다. 새로고침해주세요.'};
    const payload={competitionCode:'IKRC',round:'결선',targetType:'participantId',targetValue:String(row.id),bonus:0,memo:'',deleted:true,previousResult:parseJson(old.rawJson,{}),savedAt:ikrcSeedSavedAt_(old),savedBy:safeStr(auth.actor.name)};
    if(!await writeIkrcSeedResult_(env,row.id,payload,old))return {success:false,message:'결과가 변경되었습니다. 새로고침해주세요.'};
    return {success:true,message:'Seed to Cup 결과를 삭제했습니다. 로스팅 점수는 유지됩니다.'};
  }
  if(input.kind!=='match')return {success:false,message:'삭제 대상을 확인해주세요.'};
  const token=ikrcSeedMatchToken_(input.matchNo),old=await env.DB.prepare('SELECT payload_json FROM sessions WHERE token=? AND kind=?').bind(token,'IKRC_SEED_MATCH').first();
  if(!old||safeStr(parseJson(old.payload_json,{}).savedAt)!==safeStr(input.expectedSavedAt))return {success:false,message:'매치가 없거나 변경되었습니다. 새로고침해주세요.'};
  const archive='IKRC_SEED_MATCH_ARCHIVE:'+crypto.randomUUID();
  const results=await env.DB.batch([
    env.DB.prepare('INSERT INTO sessions(token,kind,payload_json,expires_at,created_at) SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM sessions WHERE token=? AND payload_json=?)').bind(archive,'IKRC_SEED_MATCH_ARCHIVE',JSON.stringify({previousMatch:parseJson(old.payload_json,{}),deletedAt:nowIso(),deletedBy:safeStr(auth.actor.name)}),'2035-12-31T23:59:59.000Z',nowIso(),token,old.payload_json),
    env.DB.prepare('DELETE FROM sessions WHERE token=? AND kind=? AND payload_json=?').bind(token,'IKRC_SEED_MATCH',old.payload_json)
  ]);
  return results[1].meta.changes ? {success:true,message:'매치를 삭제했습니다. 참가자별 가산점은 유지됩니다.'} : {success:false,message:'매치가 변경되었습니다. 새로고침해주세요.'};
}

function isCalibrationMode_(v) { return /켈리브레이션|캘리브레이션|calibration|calib/i.test(safeStr(v)); }
function scoreEvaluationCategoryKey_(v) {
  const mode = safeStr(v);
  if (!isCalibrationMode_(mode)) return 'competition';
  if (/스테이션|station/i.test(mode)) return 'calibration:station';
  if (/팀별/.test(mode)) return 'calibration:team';
  if (/전체/.test(mode)) return 'calibration:all';
  return 'calibration:legacy';
}
function isHeadRole_(v) { return /헤드|head/i.test(safeStr(v)); }
function itemNumber_(item) { return safeStr(item.unit || item['참가자번호'] || item['참가자 번호'] || item['팀번호'] || item['컵번호'] || item['샘플번호']); }
function itemScore_(item, keys) { const n = firstNumberFromKeys_(item, keys || []); return n === null ? 0 : n; }
function itemScoreSum_(item, keys) {
  const n = sumFromKeys_(item, keys || []);
  return n === null ? 0 : n;
}
function itemBestScore_(item, keys) {
  const n = maxFromKeys_(item, keys || []);
  return n === null ? 0 : n;
}
function itemHasAnyScore_(item, keys) {
  return numbersFromKeys_(item, keys || []).length > 0;
}
function itemEndTimeSeconds_(item) {
  let s = safeStr(item['종료시간'] || item['경기시간'] || item['Time'] || item.endTime || '');
  if (!s) return 999999;
  s = s.replace(/[：]/g, ':').replace(/,/g, '.').trim();
  const korean = s.match(/(?:(\d+(?:\.\d+)?)\s*분)?\s*(\d+(?:\.\d+)?)?\s*초/);
  if (korean && (korean[1] != null || korean[2] != null)) {
    const sec = (Number(korean[1] || 0) * 60) + Number(korean[2] || 0);
    return Number.isFinite(sec) && sec > 0 ? sec : 999999;
  }
  const dotted = s.replace(/\s/g, '').match(/^(\d{1,3})\.(\d{1,2})(?:\.(\d{1,2}))?$/);
  if (dotted) {
    const minutes = Number(dotted[1] || 0);
    const seconds = Number(dotted[2] || 0);
    const centiseconds = Number(dotted[3] || 0);
    if (Number.isFinite(minutes) && Number.isFinite(seconds) && Number.isFinite(centiseconds) && seconds < 60) {
      const sec = minutes * 60 + seconds + centiseconds / 100;
      return sec > 0 ? sec : 999999;
    }
  }
  const compact = s.replace(/\s/g,'').match(/^\d{3,6}$/);
  if (compact) {
    const raw = compact[0];
    let minutes = 0, seconds = 0, centiseconds = 0;
    if (raw.length >= 5) {
      minutes = Number(raw.slice(0, -4)); seconds = Number(raw.slice(-4, -2)); centiseconds = Number(raw.slice(-2));
    } else {
      minutes = Number(raw.slice(0, -2)); seconds = Number(raw.slice(-2));
    }
    if (Number.isFinite(minutes) && Number.isFinite(seconds) && Number.isFinite(centiseconds) && seconds < 60) {
      const sec = minutes * 60 + seconds + centiseconds / 100;
      return sec > 0 ? sec : 999999;
    }
  }
  const hms = s.match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:\.(\d+))?$/);
  if (hms) return (Number(hms[1]||0)*3600) + Number(hms[2])*60 + Number(hms[3]) + Number('0.'+(hms[4]||0));
  const mmss = s.match(/^(\d+(?:\.\d+)?)\s*(?:min|m)\s*(\d+(?:\.\d+)?)?\s*(?:sec|s)?$/i);
  if (mmss) {
    const sec = (Number(mmss[1] || 0) * 60) + Number(mmss[2] || 0);
    return Number.isFinite(sec) && sec > 0 ? sec : 999999;
  }
  const n = Number(s.replace(/[^0-9.]/g,''));
  return Number.isFinite(n) && n > 0 ? n : 999999;
}
function formatKtccEndTime_(seconds) {
  const totalCentiseconds = Math.max(0, Math.round(Number(seconds || 0) * 100));
  const minute = Math.floor(totalCentiseconds / 6000);
  const second = Math.floor((totalCentiseconds % 6000) / 100);
  const centisecond = totalCentiseconds % 100;
  return String(minute).padStart(2, '0') + '분 ' + String(second).padStart(2, '0') + '.' + String(centisecond).padStart(2, '0') + '초';
}
function mocTimeLimitSecondsForRound_(round) {
  return roundName_(round, '예선') === '예선' ? 5 * 60 : 6 * 60;
}
function applyMocTimeDisqualificationToPayload_(payload, round) {
  payload = payload || {};
  const code = safeStr(payload.competitionCode || payload.code || payload.compCode || payload.competition).toUpperCase();
  if (code !== 'MOC') return { disqualified:false, reason:'' };
  if (!Array.isArray(payload.rows)) payload.rows = [{}];
  if (!payload.rows.length) payload.rows.push({});
  const row0 = payload.rows[0] || (payload.rows[0] = {});
  if (!row0.extraFields || typeof row0.extraFields !== 'object') row0.extraFields = {};
  if (!payload.extraFields || typeof payload.extraFields !== 'object') payload.extraFields = {};
  const extra = extractExtra(payload, 'MOC', 0);
  const sec = itemEndTimeSeconds_(extra);
  if (sec === 999999 || sec <= mocTimeLimitSecondsForRound_(round || payload.round || payload.currentRound)) {
    return { disqualified:false, reason:'' };
  }
  payload.disqualified = true;
  payload.dq = 'Y';
  payload.disqualifiedYn = 'Y';
  payload.disqualificationReason = firstNonEmpty([payload.disqualificationReason, payload.dqReason, extra['실격사유'], '시간 초과']);
  payload.dqReason = payload.disqualificationReason;
  row0.extraFields['실격여부'] = 'Y';
  row0.extraFields['실격사유'] = payload.disqualificationReason;
  payload.extraFields['실격여부'] = 'Y';
  payload.extraFields['실격사유'] = payload.disqualificationReason;
  return { disqualified:true, reason:payload.disqualificationReason };
}
function roundName_(v, fallback='예선') { const s=safeStr(v); if (/final|결선/i.test(s)) return '결선'; if (/main|본선/i.test(s)) return '본선'; if (/qual|prelim|예선/i.test(s)) return '예선'; return s || fallback; }
function shouldCountItemInRanking_(code, item) {
  if (!item) return false;
  if (returnedEvaluation_(item)) return false;
  if (safeStr(code).toUpperCase() === 'IKRC' && item.ikrcRankingSuppressed) return false;
  if (isCalibrationMode_(item['모드'] || item.mode || item.status)) return false;
  if (finalOfficialEvaluation_(item)) return true;
  if (isRegisteredEvaluation_(item)) return true;
  if (safeStr(code).toUpperCase() === 'KCR') return !isCalibrationMode_(item['검수상태'] || item.status);
  if (safeStr(code).toUpperCase() === 'IKRC') return true;
  // 기존 OT 데이터의 헤드 점수가 '미검수'로 저장되어 있어도 새 운영규칙상 별도 검수 없이 공식점수로 인정한다.
  if (ikrcOfficialHeadItem_(code, item)) return true;
  if (rankingExcludedByReviewStatus_(item['검수상태'] || item.status)) return false;
  return true;
}
function tieInfoForItem_(code, item, round) {
  code = safeStr(code).toUpperCase();
  const r = roundName_(round, '');
  if (code === 'KCR') {
    return {
      sweetness: itemBestScore_(item, ['Sweetness(스윗니스) ×2','Sweetness(단맛) ×2','스윗니스','Sweetness','Sweetness(스윗니스)']),
      overall: itemBestScore_(item, ['Overall(오버롤)','Overall(주관적 종합평가)','Overall','오버롤'])
    };
  }
  if (code === 'IKRC') {
    return {
      flavor: itemBestScore_(item, ['Flavor(플레이버) ×3','Flavor(플레이버)','Flavor']),
      sweetness: itemBestScore_(item, ['Sweetness(스윗니스) ×2','Sweetness(스윗니스)','Sweetness']),
      mouthfeel: itemBestScore_(item, ['Mouthfeel(마우스필) ×2','Mouthfeel(마우스필)','Mouthfeel'])
    };
  }
  if (code === 'MOC' || code === 'KTCC') return { time:itemEndTimeSeconds_(item) };
  if (code === 'MOB') {
    const c = mobComponentsFromItem_(item);
    return { sensory: c.sensory, technical: c.tech, creative: c.creative, time: c.time };
  }
  if (code === 'KCAC') {
    if (r === '결선') {
      return {
        sensory:weightedSubtotalFromSpec_(item, KCAC_FINAL_SENSORY_TIE_SPEC_) || 0,
        presentation:weightedSubtotalFromSpec_(item, KCAC_FINAL_PRESENTATION_TIE_SPEC_) || 0,
        patternCompletion:weightedSubtotalFromSpec_(item, KCAC_FINAL_PATTERN_COMPLETION_TIE_SPEC_) || 0,
        time:itemEndTimeSeconds_(item)
      };
    }
    return {
      completion:weightedSubtotalFromSpec_(item, KCAC_QUAL_COMPLETION_TIE_SPEC_) || 0,
      balance:weightedSubtotalFromSpec_(item, KCAC_QUAL_BALANCE_TIE_SPEC_) || 0,
      time:itemEndTimeSeconds_(item)
    };
  }
  if (code === 'KBC') {
    return {
      espresso:kbcEspressoTotalFromItem_(item),
      signature:kbcSignatureTotalFromItem_(item),
      presentation:itemBestScore_(item, ['Service Professionalism(서비스의 전문성)','Presentation & Service(프레젠테이션과 서비스 전문성)','Presentation & Service','프레젠테이션과 서비스 전문성']),
      machine:itemBestScore_(item, ['Machine & Equipment Professionalism(머신 및 기물 운용 전문성)'])
    };
  }
  return { time:itemEndTimeSeconds_(item) };
}
function compareTie_(code, a, b, round) {
  code = safeStr(code).toUpperCase();
  const r = roundName_(round);
  if(code==='KCAC'&&a.kcac27&&b.kcac27)return compare2027(a,b,r);
  const order = {
    KCR:[['sweetness','desc'],['overall','desc']],
    IKRC:[['flavor','desc'],['sweetness','desc'],['mouthfeel','desc']],
    MOC:[['time','asc']], KTCC:[['time','asc']],
    MOB: r === '예선' ? [['sensory','desc'],['technical','desc'],['time','asc']] : [['sensory','desc'],['technical','desc'],['creative','desc'],['time','asc']],
    KCAC: r === '결선' ? [['sensory','desc'],['presentation','desc'],['patternCompletion','desc'],['time','asc']] : [['completion','desc'],['balance','desc'],['time','asc']],
    KBC:[['espresso','desc']]
  }[code] || [['time','asc']];
  for (const [key, dir] of order) {
    const av = Number(a.tie && a.tie[key] || 0), bv = Number(b.tie && b.tie[key] || 0);
    if (av === bv) continue;
    return dir === 'asc' ? av - bv : bv - av;
  }
  return 0;
}
function tieRuleLabel_(code, round) {
  code = safeStr(code).toUpperCase();
  const r = roundName_(round);
  if (code === 'KCR') return '총점 → Sweetness → Overall → 재심사';
  if (code === 'IKRC') return '총점 → Flavor → Sweetness → Mouthfeel';
  if (code === 'MOC' || code === 'KTCC') return '총점 → 종료시간 짧은 순';
  if (code === 'MOB') return r === '예선' ? '총점 → 센서리 → 테크니컬 → 경기시간' : '총점 → 센서리 → 테크니컬 → 창작메뉴 → 경기시간';
  if (code === 'KCAC') return r === '결선' ? '총점 → 센서리 합산 → 프레젠테이션 → 패턴 완성도 → 경기시간' : '총점 → 패턴 완성도 합산 → 패턴 균형 합산 → 경기시간';
  if (code === 'KBC') return '총점 → 에스프레소 합산';
  return '총점';
}
function officialRankingBasisLabel_(code, basis) {
  code = safeStr(code).toUpperCase();
  const text = safeStr(basis);
  if (code === 'KCR') return /정규화|Normalized|공식/i.test(text) ? '정규화 총점 합산' : '심사위원 총점 합산';
  if (code === 'IKRC') {
    if (/센서리 평균/.test(text)) return text;
    if (/실시간|확인|대기|현재 제출/.test(text)) return text;
    return /Seed to Cup/i.test(text) ? '최종 총점 + Seed to Cup' : '최종 총점';
  }
  if (code === 'KBC') return /시간감점|Penalty/i.test(text) ? '최종 총점 - 시간감점' : '최종 총점';
  if (code === 'KCAC') return '최종 총점';
  if (code === 'MOB') return text || '총점 합산';
  if (text && !/평균|average/i.test(text)) return text;
  return '최종 총점';
}

async function loadOfficialRankingOverrideMap_(env, competitionCode, witness) {
  const code = safeStr(competitionCode).toUpperCase();
  const map = new Map();
  if (!code) return map;
  const raw = await env.DB.prepare("SELECT token, payload_json, created_at FROM sessions WHERE kind='OFFICIAL_RANKING_OVERRIDE' AND expires_at > ? ORDER BY created_at ASC")
    .bind(nowIso()).all();
  (raw.results || []).forEach(row => {
    if(witness)witness.push([row.token,row.payload_json]);
    const payload = parseJson(row.payload_json, {});
    if (safeStr(payload.competitionCode || payload.code).toUpperCase() !== code) return;
    const defaultRound = roundName_(payload.round, '예선');
    (Array.isArray(payload.entries) ? payload.entries : []).forEach(entry => {
      const unit = safeStr(entry && (entry.unit || entry.sampleNo || entry.participantNo)).toUpperCase();
      if (!unit) return;
      const round = roundName_(entry.round || defaultRound, defaultRound);
      const rankValue = Number(entry.officialRank ?? entry.rank);
      const scoreValue = toNumber(entry.officialScore ?? entry.score);
      map.set(round + '::' + unit, {
        unit,
        round,
        officialRank:Number.isInteger(rankValue) && rankValue > 0 ? rankValue : null,
        officialScore:scoreValue === null ? null : roundScoreValue_(scoreValue),
        participantName:safeStr(entry.participantName || entry.name),
        reason:safeStr(entry.reason || payload.reason),
        source:safeStr(entry.source || payload.source),
        effectiveAt:safeStr(entry.effectiveAt || payload.effectiveAt || row.created_at)
      });
    });
  });
  return map;
}
function rankingTieBreakSummary_(code, tie) {
  code = safeStr(code).toUpperCase();
  tie = tie || {};
  if (code === 'KCR') {
    const parts = [];
    const sweetness = Number(tie.sweetness);
    const overall = Number(tie.overall);
    if (Number.isFinite(sweetness)) parts.push('Sweetness ' + roundScoreValue_(sweetness).toFixed(1));
    if (Number.isFinite(overall)) parts.push('Overall ' + roundScoreValue_(overall).toFixed(1));
    return parts.join(' / ');
  }
  if (code === 'IKRC') {
    const parts = [];
    const flavor = Number(tie.flavor);
    const sweetness = Number(tie.sweetness);
    const mouthfeel = Number(tie.mouthfeel);
    if (Number.isFinite(flavor)) parts.push('Flavor ' + roundScoreValue_(flavor).toFixed(1));
    if (Number.isFinite(sweetness)) parts.push('Sweetness ' + roundScoreValue_(sweetness).toFixed(1));
    if (Number.isFinite(mouthfeel)) parts.push('Mouthfeel ' + roundScoreValue_(mouthfeel).toFixed(1));
    return parts.join(' / ');
  }
  if (code === 'KTCC' && Number.isFinite(Number(tie.time)) && Number(tie.time) !== 999999) {
    return '종료시간 ' + formatKtccEndTime_(tie.time);
  }
  if (code === 'MOC' && Number.isFinite(Number(tie.time)) && Number(tie.time) !== 999999) {
    return '종료시간 ' + tie.time + '초';
  }
  if (code === 'KCAC') {
    const parts = [];
    const sensory = Number(tie.sensory);
    const presentation = Number(tie.presentation);
    const patternCompletion = Number(tie.patternCompletion);
    const completion = Number(tie.completion);
    const balance = Number(tie.balance);
    const time = Number(tie.time);
    if (Number.isFinite(sensory) && sensory) parts.push('센서리 ' + roundScoreValue_(sensory).toFixed(1));
    if (Number.isFinite(presentation) && presentation) parts.push('프레젠테이션 ' + roundScoreValue_(presentation).toFixed(1));
    if (Number.isFinite(patternCompletion) && patternCompletion) parts.push('패턴 완성도 ' + roundScoreValue_(patternCompletion).toFixed(1));
    if (Number.isFinite(completion) && completion) parts.push('패턴 완성도 ' + roundScoreValue_(completion).toFixed(1));
    if (Number.isFinite(balance) && balance) parts.push('패턴 균형 ' + roundScoreValue_(balance).toFixed(1));
    if (Number.isFinite(time) && time !== 999999) parts.push('경기시간 ' + time + '초');
    return parts.join(' / ');
  }
  return '';
}

function avgList_(list) {
  const nums = (list || []).map(Number).filter(Number.isFinite);
  return nums.length ? nums.reduce((a,b)=>a+b,0) / nums.length : 0;
}
function sumList_(list) {
  const nums = (list || []).map(Number).filter(Number.isFinite);
  return nums.length ? nums.reduce((a,b)=>a+b,0) : 0;
}
function itemJudgeIdentityKey_(item) {
  item = item || {};
  if (safeStr(item.competitionCode || item['대회코드']).toUpperCase() === 'IKRC' && Number(item.ikrcPanelOperatorId) > 0) return 'ikrc-seat:' + Number(item.ikrcPanelOperatorId);
  const payload = item.payload && typeof item.payload === 'object' ? item.payload : {};
  const nested = payload.judge && typeof payload.judge === 'object' ? payload.judge : {};
  const operatorIdentityKey = safeStr(firstNonEmpty([
    payload.operatorIdentityKey,
    payload.judgeIdentityKey,
    nested.operatorIdentityKey,
    nested.identityKey,
    item.operatorIdentityKey
  ]));
  if (operatorIdentityKey) return 'operator:' + operatorIdentityKey;
  const phone = normalizePhone(firstNonEmpty([payload.judgePhone, payload.operatorPhone, nested.phone, item.judgePhone, item.operatorPhone]));
  if (phone && safeStr(item.competitionCode || item['대회코드']).toUpperCase() === 'IKRC') {
    const identity = operatorIdentityKey_(item['심사위원명'] || item.judgeName || nested.name, phone);
    if (identity) return 'operator:' + identity;
  }
  if (phone) return 'phone:' + phone;
  const name = safeStr(item['심사위원명'] || item.judgeName || item.judge || item.operatorName || item['운영자명']).replace(/\s+/g, '').toLowerCase();
  return name ? ('name:' + name) : ('row:' + safeStr(item.scoreRowId || item._scoreId || item.rowIndex || ''));
}
function officialJudgeRoleKey_(item) {
  item = item || {};
  const judge = itemJudgeIdentityKey_(item);
  const role = safeStr(item['역할'] || item.role || item.judgeRole || '').replace(/\s+/g, '').toLowerCase();
  const competitionCode = safeStr(item.competitionCode || item['대회코드'] || '').toUpperCase();
  // IKRC 최종평균은 한 심사위원당 한 표입니다. 현장 권한 변경으로 역할명이 달라져도
  // 같은 계정의 최신 제출만 남겨 헤드/센서리 수와 평균이 중복되지 않게 합니다.
  if (competitionCode === 'IKRC' && judge) return judge;
  if (judge || role) return judge + ':' + role;
  return 'row:' + safeStr(item.scoreRowId || item._scoreId || item.rowIndex || Math.random());
}
function scoreItemIsNewer_(next, current) {
  if (!current) return true;
  const nextId = Number(next && (next.scoreRowId || next._scoreId || next.rowIndex) || 0);
  const currentId = Number(current && (current.scoreRowId || current._scoreId || current.rowIndex) || 0);
  const nextTime = Date.parse(next && (next.submittedAt || next.timestamp || next['제출시간']) || '') || 0;
  const currentTime = Date.parse(current && (current.submittedAt || current.timestamp || current['제출시간']) || '') || 0;
  return nextTime > currentTime || (nextTime === currentTime && nextId >= currentId);
}
function latestOfficialJudgeRows_(rows) {
  const map = new Map();
  (rows || []).forEach(item => {
    const key = officialJudgeRoleKey_(item);
    if (scoreItemIsNewer_(item, map.get(key))) map.set(key, item);
  });
  return Array.from(map.values());
}
function ikrcOfficialPanelRows_(rows) {
  const latest = latestOfficialJudgeRows_(rows || []);
  const heads = latest.filter(item => isHeadRole_(item && (item['역할'] || item.role || item.judgeRole)));
  const sensory = latest.filter(item => !item.ikrcRankingExcluded && !isHeadRole_(item && (item['역할'] || item.role || item.judgeRole)));
  const complete = heads.length + sensory.length > 0;
  const reviewedSensory = sensory.filter(item => reviewCompletedStatus_(item && (item['검수상태'] || item.status)));
  const liveRows = heads.concat(sensory);
  return {
    complete,
    reviewComplete:sensory.length > 0 && reviewedSensory.length === sensory.length,
    headCount:heads.length,
    sensoryCount:sensory.length,
    confirmedHeadCount:heads.length,
    confirmedSensoryCount:reviewedSensory.length,
    confirmedJudgeCount:liveRows.length,
    expectedHeadCount:heads.length,
    expectedSensoryCount:sensory.length,
    expectedJudgeCount:liveRows.length,
    liveRows,
    rows:latest
  };
}
function officialScoreItemsForOutput_(code, items) {
  code = safeStr(code).toUpperCase();
  const source = Array.isArray(items) ? items : [];
  if (!['KCR','IKRC','KCAC','MOB','MOC','KTCC'].includes(code)) return source.slice();
  const groups = new Map();
  source.forEach(item => {
    const round = roundName_(item && (item.round || item['라운드']), '예선');
    const unit = itemNumber_(item) || safeStr(item && item.rowIndex);
    const key = round + '::' + unit + (code==='KTCC'&&round==='결선'?'::'+ktccMatchStage_(item):'');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  });
  const keep = new Set();
  groups.forEach(rows => {
    let selected = rows;
    if (code === 'KCR') selected = latestOfficialJudgeRows_(rows);
    else if (code === 'IKRC') selected = ikrcOfficialPanelRows_(rows).rows;
    else if (code === 'KCAC') selected = kcacSubmissionGroups_(rows).flat();
    else if (code === 'MOB') selected = mobDedupOfficialRows_(rows);
    else {
      const latest = latestOfficialItem_(rows);
      selected = latest ? [latest] : [];
    }
    selected.forEach(item => keep.add(item));
  });
  return source.filter(item => keep.has(item));
}
function mobRoleCategoryForItem_(item) {
  const role = safeStr(item && (item['역할'] || item['Role'] || item['JudgeRole'] || item['심사역할'] || item['심사위원역할'] || item.role || item.judgeRole || item._col5));
  if (/헤드|head/i.test(role)) return 'head';
  const techRole = /테크|기술|technical|tech\b|\btech|technical\s*judge|t\s*judge|\bT[0-9]?\b/i.test(role) && !/센서|감각|sensory|sensor|sens\b|\bsens|s\s*judge|\bS[0-9]?\b/i.test(role);
  const sensoryRole = /센서|감각|sensory|sensor|sens\b|\bsens|s\s*judge|\bS[0-9]?\b/i.test(role) && !/테크|기술|technical|tech\b|\btech|technical\s*judge|t\s*judge|\bT[0-9]?\b/i.test(role);
  if (techRole) return 'technical';
  if (sensoryRole) return 'sensory';
  return 'mixed';
}
function mobOfficialJudgeKey_(item) {
  item = item || {};
  const role = safeStr(item['역할'] || item.role || item['심사위원역할'] || item.judgeRole || '');
  const judge = safeStr(item['심사위원명'] || item.judgeName || item.judge || '');
  const category = mobRoleCategoryForItem_(item);
  // 같은 심사위원이 같은 참가자에게 중복 제출한 경우 최신 행만 공식 집계한다.
  // 심사위원명이 비어 있고 역할도 범용명뿐이면 임의로 합치지 않고 행 단위로 둔다.
  const normalizedRole = role.replace(/\s+/g, '').toLowerCase();
  const normalizedJudge = judge.replace(/\s+/g, '').toLowerCase();
  if (normalizedJudge || normalizedRole) return category + ':' + normalizedJudge + ':' + normalizedRole;
  return 'row:' + safeStr(item.scoreRowId || item._scoreId || item.rowIndex || Math.random());
}
function mobDedupOfficialRows_(rows) {
  const map = new Map();
  (rows || []).forEach(item => {
    const key = mobOfficialJudgeKey_(item);
    const old = map.get(key);
    if (!old) { map.set(key, item); return; }
    const oldId = Number(old.scoreRowId || old._scoreId || old.rowIndex || 0);
    const newId = Number(item.scoreRowId || item._scoreId || item.rowIndex || 0);
    const oldTime = Date.parse(old.submittedAt || old.timestamp || old['제출시간'] || '') || 0;
    const newTime = Date.parse(item.submittedAt || item.timestamp || item['제출시간'] || '') || 0;
    if (newTime > oldTime || (newTime === oldTime && newId >= oldId)) map.set(key, item);
  });
  return Array.from(map.values());
}

function kcacFinalRoleScope_(role) {
  const r=safeStr(role).replace(/\s/g,'');
  if (/패턴디자인/.test(r)) return 'pattern';
  if (/일반우유센서리/.test(r)) return 'sensory-regular';
  if (/오트센서리/.test(r)) return 'sensory-oat';
  return '';
}
function kcacFinalItemScope_(item) {
  if (kcacIsPatternItem_(item)) return 'pattern';
  const type=safeStr(item && (item['패턴종류'] || item.patternType));
  if (kcacIsSensoryItem_(item) && ['sensory-regular','sensory-oat'].includes(type)) return type;
  if (kcacIsSensoryItem_(item) && /대체우유|오트|oat/i.test(type)) return 'sensory-oat';
  if (kcacIsSensoryItem_(item) && /일반우유|regular/i.test(type)) return 'sensory-regular';
  return '';
}
function kcacItemPurposeText_(item) {
  return safeStr((item && (item['잔용도'] || item['컵용도'] || item['평가용도'] || item.purpose || item['우유종류'] || item['우유명'] || '')) || '');
}
function kcacIsPatternItem_(item) {
  const t = kcacItemPurposeText_(item) + ' ' + safeStr(item && (item['패턴종류'] || item.patternType || ''));
  if (/창작패턴|패턴평가|final-pattern|pattern/i.test(t)) return true;
  return itemHasAnyScore_(item, ['결선 Theme Expression(주제 표현력)','결선 Design Completion(디자인 완성도)','결선 Technical Execution(작업 수행 완성도)','결선 Cleanliness(청결)']);
}
function kcacIsSensoryItem_(item) {
  const t = kcacItemPurposeText_(item);
  if (/센서리|sensory/i.test(t)) return true;
  return itemHasAnyScore_(item, ['결선 Taste Balance(맛의 균형)','결선 Mouthfeel(질감)','결선 Presentation(프레젠테이션)']);
}
function kcacSubmissionGroups_(rows) {
  const map = new Map();
  (rows || []).forEach(item => {
    const key = safeStr(item && (item.scoreRowId || item._scoreId || item.rowIndex)) || Math.random().toString(36).slice(2);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(item);
  });
  const latestByJudge = new Map();
  Array.from(map.values()).forEach(items => {
    const first = items[0] || {};
    const key = officialJudgeRoleKey_(first);
    const current = latestByJudge.get(key);
    if (!current || scoreItemIsNewer_(first, current[0])) latestByJudge.set(key, items);
  });
  return Array.from(latestByJudge.values());
}
function kcacAggregateSubmission_(items, round) {
  const r = roundName_(round);
  let total = 0, patternTotal = 0, sensoryTotal = 0;
  let completion = 0, balance = 0, sensory = 0, presentation = 0, patternCompletion = 0;
  let hasPattern = false, hasSensory = false, timePenalty = 0;
  const times = [];
  (items || []).forEach(item => {
    const n = toNumber(item && (item['총점'] ?? item['최종점수'] ?? item.totalScore));
    if (n !== null) total += n;
    const t = itemEndTimeSeconds_(item); if (t !== 999999) times.push(t);
    if (r === '결선') {
      const isPattern = kcacIsPatternItem_(item);
      const isSensory = kcacIsSensoryItem_(item);
      // 역할별 제출에 기록된 시간감점은 참가자의 최종 합산에서 한 번만 차감합니다.
      const penalty = positivePenaltyValue_(firstNumberFromKeys_(item, ['시간감점','Time Penalty','감점','Penalty']));
      timePenalty = Math.max(timePenalty, penalty);
      const raw = firstNumberFromKeys_(item, ['소계','Subtotal']);
      const subtotal = raw !== null ? raw : kcacSubtotalFromRaw_(item);
      const gross = subtotal !== null ? subtotal : (n !== null ? n + penalty : 0);
      if (isPattern) {
        hasPattern = true;
        patternTotal += gross;
        patternCompletion += weightedSubtotalFromSpec_(item, KCAC_FINAL_PATTERN_COMPLETION_TIE_SPEC_) || 0;
      }
      if (isSensory) {
        hasSensory = true;
        sensoryTotal += gross;
        sensory += weightedSubtotalFromSpec_(item, KCAC_FINAL_SENSORY_TIE_SPEC_) || 0;
        presentation += weightedSubtotalFromSpec_(item, KCAC_FINAL_PRESENTATION_TIE_SPEC_) || 0;
      }
    } else {
      completion += weightedSubtotalFromSpec_(item, KCAC_QUAL_COMPLETION_TIE_SPEC_) || 0;
      balance += weightedSubtotalFromSpec_(item, KCAC_QUAL_BALANCE_TIE_SPEC_) || 0;
    }
  });
  return { total:roundScoreValue_(total), patternTotal:roundScoreValue_(patternTotal), sensoryTotal:roundScoreValue_(sensoryTotal), timePenalty, completion, balance, sensory, presentation, patternCompletion, hasPattern, hasSensory, time:times.length ? Math.min(...times) : 999999 };
}
function avgFinite_(values) {
  const nums = (values || []).map(Number).filter(Number.isFinite);
  return nums.length ? nums.reduce((a,b)=>a+b,0) / nums.length : 0;
}

function rankingRowId_(item) {
  const n = Number(item && (item.scoreRowId || item._scoreId || item.rowIndex || item.id || 0));
  return Number.isFinite(n) ? n : 0;
}
function rankingSubmittedMs_(item) {
  const t = Date.parse(safeStr(item && (item.submittedAt || item.timestamp || item['제출시간'] || item.createdAt || item.updatedAt || '')));
  return Number.isFinite(t) ? t : 0;
}
function latestOfficialItem_(rows) {
  const list = (rows || []).filter(Boolean);
  if (!list.length) return null;
  return list.slice().sort((a,b) => {
    const ta = rankingSubmittedMs_(a), tb = rankingSubmittedMs_(b);
    if (ta !== tb) return tb - ta;
    return rankingRowId_(b) - rankingRowId_(a);
  })[0];
}
function rankingScoreFromItem_(item) {
  const n = toNumber(item && (item['정규화점수'] ?? item['Normalized Score'] ?? item['공식점수'] ?? item['순위반영점수'] ?? item['총평가 반영점수'] ?? item['최종점수'] ?? item['총점'] ?? item.totalScore ?? item.finalScore ?? item.score));
  return n === null ? null : roundScoreValue_(n);
}
function avgRowsBy_(rows, fn) {
  const nums = (rows || []).map(fn).filter(v => v !== null && Number.isFinite(Number(v))).map(Number);
  return nums.length ? roundScoreValue_(nums.reduce((a,b)=>a+b,0) / nums.length) : null;
}
function maxRowsBy_(rows, fn) {
  const nums = (rows || []).map(fn).filter(v => v !== null && Number.isFinite(Number(v))).map(Number);
  return nums.length ? Math.max(...nums) : 0;
}
function minRowsBy_(rows, fn) {
  const nums = (rows || []).map(fn).filter(v => v !== null && Number.isFinite(Number(v))).map(Number);
  return nums.length ? Math.min(...nums) : 999999;
}
function itemOfficialDq_(item) {
  return !!(item && (item.disqualified || isDisqualifiedValue_(item['실격여부']) || isDisqualifiedValue_(item.DQ) || isDisqualifiedValue_(item.disqualifiedYn)));
}
function kcrOfficialScoreFromItem_(item) {
  const official = firstNumberFromKeys_(item, ['정규화점수','Normalized Score','공식점수','순위반영점수']);
  if (official !== null) return roundScoreValue_(official);
  return rankingScoreFromItem_(item);
}
function kbcTimePenaltyFromItem_(item) {
  return positivePenaltyValue_(firstNumberFromKeys_(item, ['시간감점','Time Penalty','Penalty']));
}
function kbcRawSubtotalFromItem_(item) {
  item = item || {};
  const directGross = firstNumberFromKeys_(item, ['감점 전 합산','감점전합산','Gross Total','Subtotal Before Penalty']);
  if (directGross !== null) return roundScoreValue_(directGross);
  const presentation = firstNumberFromKeys_(item, [
    'Service Professionalism(서비스의 전문성)',
    'Presentation & Service(프레젠테이션과 서비스 전문성)',
    'Presentation & Service',
    '프레젠테이션과 서비스 전문성',
    'Presentation Total',
    '프레젠테이션 총점',
    '프레젠테이션 합산'
  ]) || 0;
  const espresso = kbcEspressoTotalFromItem_(item) || 0;
  const signature = kbcSignatureTotalFromItem_(item) || 0;
  const machine = firstNumberFromKeys_(item, [
    'Machine & Equipment Professionalism(머신 및 기물 운용 전문성)',
    'Machine & Equipment Professionalism',
    'Machine & Equipment',
    'Machine Total',
    '기계사용 총점',
    '기계운용 총점'
  ]) || 0;
  const hasRaw = itemHasAnyScore_(item, [
    'Service Professionalism(서비스의 전문성)','Presentation & Service(프레젠테이션과 서비스 전문성)','Presentation & Service','프레젠테이션과 서비스 전문성','Presentation Total','프레젠테이션 총점','프레젠테이션 합산',
    'Espresso Total','에스프레소 합산','에스프레소 총점',
    'Espresso Taste & Design(맛과 설계) ×2','Espresso Taste & Design(맛과 설계)','Espresso Clean Cup(클린컵)','Espresso Mouthfeel(마우스필)','Espresso Flavor(플레이버)',
    'Signature Total','창작메뉴 합산','창작메뉴 총점',
    'Signature Taste & Design(맛과 설계) ×2','Signature Taste & Design(맛과 설계)','Signature Clean Cup(클린컵)','Signature Mouthfeel(마우스필)','Signature Flavor(플레이버)',
    'Machine & Equipment Professionalism(머신 및 기물 운용 전문성)','Machine & Equipment Professionalism','Machine & Equipment','Machine Total','기계사용 총점','기계운용 총점'
  ]);
  if (!hasRaw) return null;
  return roundScoreValue_(presentation + espresso + signature + machine);
}
function officialTimePenalty_(rows,fallback){
  const owner=rows.find(item=>item.payload?.officialClock===1);
  return owner?positivePenaltyValue_(owner['시간감점']):fallback;
}
function kbcOfficialScoreFromRows_(rows) {
  const rawAvg = avgRowsBy_(rows, kbcRawSubtotalFromItem_);
  if (rawAvg !== null) {
    const penalty = officialTimePenalty_(rows,maxRowsBy_(rows, kbcTimePenaltyFromItem_));
    return roundScoreValue_(Math.max(0, rawAvg - penalty));
  }
  const avg = avgRowsBy_(rows, rankingScoreFromItem_);
  return avg === null ? 0 : avg;
}
function aggregateSimpleAverageCompetition_(code, rows, basis) {
  const score = avgRowsBy_(rows, rankingScoreFromItem_);
  return { score: score === null ? 0 : score, total: score === null ? 0 : score, basis, tie: {} };
}

const MOB_TECH_KEYS_ = ['Pre-Service Station(시연 전 작업대)','Service Station(시연 중 작업대)','Signature Technical Ingredient Use(부재료 사용의 적절함)','Post-Service Station(시연 후 작업대)'];
const MOB_SENS_KEYS_ = ['Sweetness(스윗니스)','Flavor(플레이버)','Balance(균형)','Clean Cup(클린컵)','Mouthfeel(질감)','Professionalism(시연 전문성)'];
const MOB_CREATIVE_KEYS_ = ['Creative Form & Usability(형태와 용이성)','Creative Flavor(창작 향미)','Creative Balance(균형)','Creative Mouthfeel(질감)','Creative Professionalism(전문성과 독창성)'];
function mobComponentsFromItem_(item) {
  const disqualified = !!(item && (item.disqualified || item['실격여부'] === 'Y'));
  const techDirect = firstNumberFromKeys_(item, ['테크니컬 총점','테크니컬총점','Technical Total','TechnicalTotal']);
  const sensoryDirect = firstNumberFromKeys_(item, ['센서리 총점','센서리총점','Sensory Total','SensoryTotal']);
  const creativeDirect = firstNumberFromKeys_(item, ['창작메뉴 총점','창작메뉴총점','Creative Total','CreativeTotal']);
  const tech = disqualified ? 0 : (techDirect === null ? itemScoreSum_(item, MOB_TECH_KEYS_) : techDirect);
  const sensory = disqualified ? 0 : (sensoryDirect === null ? itemScoreSum_(item, MOB_SENS_KEYS_) : sensoryDirect);
  const creative = disqualified ? 0 : (creativeDirect === null ? itemScoreSum_(item, MOB_CREATIVE_KEYS_) : creativeDirect);
  const penalty = disqualified ? 0 : mobPenaltyValue_(itemScore_(item, ['시간감점','Time Penalty']));
  const role = safeStr(item && (item['역할'] || item['Role'] || item['JudgeRole'] || item['심사역할'] || item['심사위원역할'] || item.role || item.judgeRole || item._col5));
  const techRole = /테크|기술|technical|tech\b|\btech|technical\s*judge|t\s*judge|\bT[0-9]?\b/i.test(role) && !/센서|감각|sensory|sensor|sens\b|\bsens|s\s*judge|\bS[0-9]?\b/i.test(role);
  const sensoryRole = /센서|감각|sensory|sensor|sens\b|\bsens|s\s*judge|\bS[0-9]?\b/i.test(role) && !/테크|기술|technical|tech\b|\btech|technical\s*judge|t\s*judge|\bT[0-9]?\b/i.test(role);
  const hasTech = disqualified ? false : (techRole ? true : (sensoryRole ? false : tech > 0));
  const hasSensory = disqualified ? false : (sensoryRole ? true : (techRole ? false : sensory > 0));
  const hasCreative = disqualified ? false : (sensoryRole ? creative > 0 : (techRole ? false : creative > 0));
  return { tech, sensory, creative, penalty, hasTech, hasSensory, hasCreative, time: itemEndTimeSeconds_(item), disqualified };
}
function aggregateRankingGroup_(code, g, round, options) {
  options = options || {};
  code = safeStr(code).toUpperCase();
  const rows = g.rows || [];
  const activeRows = rows.filter(item => !itemOfficialDq_(item));

  if (code === 'KCR') {
    const officialRows = latestOfficialJudgeRows_(activeRows);
    // KCR uses the sum of the latest official score from each judge, including heads.
    const score = roundScoreValue_(sumList_(officialRows.map(kcrOfficialScoreFromItem_)));
    return {
      score, total: score, basis: officialRows.some(item => firstNumberFromKeys_(item, ['정규화점수','Normalized Score','공식점수','순위반영점수']) !== null) ? '정규화 총점' : '항목 총점',
      tie: {
        sweetness: roundScoreValue_(sumList_(officialRows.map(item => firstNumberFromKeys_(item, ['Sweetness(스윗니스) ×2','Sweetness(단맛) ×2','Sweetness(스윗니스)','Sweetness','스위트니스','스윗니스'])))),
        overall: roundScoreValue_(sumList_(officialRows.map(item => firstNumberFromKeys_(item, ['Overall(오버롤)','Overall(주관적 종합평가)','Overall','오버롤']))))
      }
    };
  }

  if (code === 'IKRC') {
    const panel = ikrcOfficialPanelRows_(activeRows);
    // IKRC heads are comparison records in every round. Only sensory scores
    // determine ranking averages, judge counts and tie-break values.
    const officialRows = panel.liveRows.filter(item=>!isHeadRole_(item['역할']||item.role||item.judgeRole));
    if (!officialRows.length) {
      return {
        score:0,
        total:0,
        sensoryAvg:0,
        basis:'확인된 공식점수 대기',
        tie:{ flavor:0, sweetness:0, mouthfeel:0 },
        panelComplete:panel.complete,
        reviewComplete:panel.reviewComplete,
        headCount:panel.headCount,
        sensoryCount:panel.sensoryCount,
        confirmedHeadCount:panel.confirmedHeadCount,
        confirmedSensoryCount:panel.confirmedSensoryCount,
        confirmedJudgeCount:0,
        expectedJudgeCount:panel.sensoryCount
      };
    }
    const sensoryAvg = avgRowsBy_(officialRows, ikrcSensoryBaseScoreFromItem_) || 0;
    const seedBonus = roundName_(round,'')==='결선' ? Math.max(0,...officialRows.map(item=>ikrcSeedBonusFromExtra_(item))) : 0;
    const score = roundName_(round,'')==='결선' ? roundScoreValue_(sensoryAvg + seedBonus) : (avgRowsBy_(officialRows, rankingScoreFromItem_) || 0);
    const liveBasis = '센서리 평균';
    return {
      score, total: score, sensoryAvg, seedBonus, basis: liveBasis + (roundName_(round, '') === '결선' ? ' + Seed to Cup' : ''),
      panelComplete:panel.complete,
      reviewComplete:panel.reviewComplete,
      headCount:panel.headCount,
      sensoryCount:panel.sensoryCount,
      confirmedHeadCount:panel.confirmedHeadCount,
      confirmedSensoryCount:panel.confirmedSensoryCount,
      confirmedJudgeCount:officialRows.length,
      expectedJudgeCount:panel.sensoryCount,
      tie: {
        flavor: avgRowsBy_(officialRows, item => firstNumberFromKeys_(item, ['Flavor(플레이버) ×3','Flavor(플레이버)','Flavor','플레이버','향미'])) || 0,
        sweetness: avgRowsBy_(officialRows, item => firstNumberFromKeys_(item, ['Sweetness(스윗니스) ×2','Sweetness(단맛)','Sweetness(스윗니스)','Sweetness','스위트니스','스윗니스','단맛'])) || 0,
        mouthfeel: avgRowsBy_(officialRows, item => firstNumberFromKeys_(item, ['Mouthfeel(마우스필) ×2','Mouthfeel(질감)','Mouthfeel(마우스필)','Mouthfeel','마우스필','촉감','질감'])) || 0
      }
    };
  }

  if (code === 'KBC') {
    const score = kbcOfficialScoreFromRows_(activeRows);
    return {
      score, total: score, basis: '최종 총점 - 시간감점',
      tie: {
        espresso: avgRowsBy_(activeRows, item => kbcEspressoTotalFromItem_(item)) || 0,
        timePenalty: officialTimePenalty_(activeRows,maxRowsBy_(activeRows, kbcTimePenaltyFromItem_)),
        time: minRowsBy_(activeRows, itemEndTimeSeconds_)
      }
    };
  }

  if (code === 'MOC' || code === 'KTCC') {
    const latest = code==='KTCC'?ktccLatestOfficialItem_(rows):latestOfficialItem_(rows);
    const dq = latest ? itemOfficialDq_(latest) : !!g.dq;
    const score = dq ? 0 : (latest ? (rankingScoreFromItem_(latest) ?? 0) : 0);
    return {
      score, total: score, basis: code==='KTCC'&&latest&&latest.ktccHiddenMission?'기존 평가점수 + 히든미션':'최신 공식 제출 총점', disqualified: dq,
      tie: { time: latest ? itemEndTimeSeconds_(latest) : 999999 }
    };
  }

  if (code === 'KCAC') {
    const r = roundName_(round);
    const submissionAggs = kcacSubmissionGroups_(activeRows).map(items => kcacAggregateSubmission_(items, r));
    if (r === '결선') {
      const patternAggs = submissionAggs.filter(x => x.hasPattern);
      const sensoryAggs = submissionAggs.filter(x => x.hasSensory);
      const fourHead = options.kcacFinalPanelMode==='split-four-heads-160' || activeRows.some(item=>item['결선 심사방식']==='4인 합산 160점');
      const combine = values => fourHead ? values.reduce((a,b)=>a+b,0) : avgFinite_(values);
      const patternTotal = combine(patternAggs.map(x => x.patternTotal));
      const sensoryTotal = combine(sensoryAggs.map(x => x.sensoryTotal));
      const timePenalty = Math.max(0, ...submissionAggs.map(x => x.timePenalty || 0));
      const score = Math.max(0, roundScoreValue_(patternTotal + sensoryTotal - timePenalty)) || 0;
      return {
        score, total:score, basis:fourHead?'패턴디자인 2명 + 센서리 2명 합산 · 160점 만점':'패턴 평균 + 센서리 평균 - 시간감점',
        tie:{
          timePenalty,
          sensory: roundScoreValue_(combine(sensoryAggs.map(x => x.sensory))) || 0,
          presentation: roundScoreValue_(combine(sensoryAggs.map(x => x.presentation))) || 0,
          patternCompletion: roundScoreValue_(combine(patternAggs.map(x => x.patternCompletion))) || 0,
          time: submissionAggs.reduce((m,x)=>Math.min(m, x.time || 999999), 999999)
        }
      };
    }
    const score = roundScoreValue_(avgFinite_(submissionAggs.map(x => x.total))) || 0;
    return {
      score, total:score, basis: submissionAggs.length > 1 ? '예선 최종 총점' : '2잔 합산점수',
      tie:{
        completion: roundScoreValue_(avgFinite_(submissionAggs.map(x => x.completion))) || 0,
        balance: roundScoreValue_(avgFinite_(submissionAggs.map(x => x.balance))) || 0,
        time: submissionAggs.reduce((m,x)=>Math.min(m, x.time || 999999), 999999)
      }
    };
  }

  if (code === 'MOB') {
    const tech = [], sensory = [], creative = [], penalties = [], times = [];
    const officialRows = mobDedupOfficialRows_(activeRows);
    officialRows.forEach(item => {
      const c = mobComponentsFromItem_(item);
      if (c.time !== 999999) times.push(c.time);
      if (c.disqualified) return;
      if (c.hasTech) tech.push(c.tech);
      if (c.hasSensory) sensory.push(c.sensory);
      if (c.hasCreative) creative.push(c.creative);
      if (c.penalty) penalties.push(c.penalty);
    });
    const sensorySum = Math.round(sumList_(sensory) * 1000) / 1000;
    const technicalSum = Math.round(sumList_(tech) * 1000) / 1000;
    const creativeSum = Math.round(sumList_(creative) * 1000) / 1000;
    if (g.dq && !activeRows.length) {
      return {
        score: 0,
        total: 0,
        basis: '실격',
        tie: { sensory: sensorySum, technical: technicalSum, creative: creativeSum, time: times.length ? Math.min(...times) : 999999 },
        disqualified: true
      };
    }
    if (tech.length || sensory.length || creative.length) {
      const timePenalty = officialTimePenalty_(activeRows,penalties.length ? Math.max(...penalties) : 0);
      const gross = Math.round((sensorySum + technicalSum + creativeSum) * 1000) / 1000;
      const penaltyApplied = Math.round((gross - timePenalty) * 1000) / 1000;
      const score = Math.max(0, penaltyApplied);
      return {
        score: Math.round(score * 1000) / 1000,
        total: Math.round(score * 1000) / 1000,
        basis: timePenalty ? '총점 합산 - 시간감점' : '총점 합산',
        tie: { sensory: sensorySum, technical: technicalSum, creative: creativeSum, timePenalty, gross, penaltyApplied, countedRows: officialRows.length, rawRows: rows.length, time: times.length ? Math.min(...times) : 999999 }
      };
    }
  }

  const avg = avgRowsBy_(activeRows, rankingScoreFromItem_) || 0;
  Object.keys(g.tieCounts || {}).forEach(k => {
    if (k !== 'time' && g.tieCounts[k]) g.tie[k] = Math.round((g.tie[k] / g.tieCounts[k]) * 1000) / 1000;
  });
  return { score: avg, total: avg, basis: '최종 총점', tie: g.tie };
}
// Omitted scope retains the legacy all-round report contract. New ranking clients
// always send an exact stage; the display label "본·결선" is never a data scope.
function rankingRoundScope_(value) {
  if (!safeStr(value)) return '';
  if (/본.*결선/.test(safeStr(value))) return null;
  const round = roundName_(value, '');
  return ['예선','본선','결선'].includes(round) ? round : null;
}
async function updateMocFinalResult_(env,input,actorArg){
  const auth=await requireManageActorForCode_(env,actorArg,'MOC','MOC 팀장 또는 관리자만 결선 점수와 시간을 입력할 수 있습니다.');if(!auth.ok)return auth.res;
  input=input||{};const id=Number(input.participantId),expected=Number(input.revision);
  const raw=input.score,score=raw===null||raw===undefined||safeStr(raw)===''?null:Number(raw);
  if(!Number.isSafeInteger(id)||id<=0||!Number.isSafeInteger(expected)||expected<0||(score!==null&&(!Number.isFinite(score)||score<0)))return {success:false,message:'선수와 점수를 확인해주세요.'};
  let time=safeStr(input.elapsedTime).replace(/^(\d+)\s*분\s*(\d+(?:\.\d+)?)\s*초$/,'$1:$2');
  if(time){const m=/^(\d{1,3}):([0-5]?\d)(?:\.(\d{1,3}))?$/.exec(time);if(!m)return {success:false,message:'경기시간을 분:초 형식으로 입력해주세요. 예: 04:30.25'};time=m[1].padStart(2,'0')+':'+m[2].padStart(2,'0')+(m[3]?'.'+m[3]:'');}
  const key='moc_final_official_ranks_20261114_v1';
  for(let attempt=0;attempt<3;attempt++){
    const saved=await env.DB.prepare('SELECT setting_value FROM system_settings WHERE setting_key=?').bind(key).first(),data=parseJson(saved&&saved.setting_value,{});
    if(data.status!=='applied'||!Array.isArray(data.entries))return {success:false,message:'결선 확정 순위가 아직 등록되지 않았습니다.'};
    const entry=data.entries.find(e=>e.participantId===id);if(!entry)return {success:false,message:'결선 참가자를 확인해주세요.'};
    if(Number(entry.revision||0)!==expected)return {success:false,code:'MOC_FINAL_EDIT_CONFLICT',message:'다른 화면에서 먼저 수정했습니다. 새로고침 후 다시 입력해주세요.'};
    const stamp=nowIso();data.history=data.history||[];data.history.push({participantId:id,score:entry.officialScore??null,elapsedTime:entry.elapsedTime||'',changedAt:stamp,changedBy:auth.actor.name||auth.actor.judgeName||'MOC 관리자'});
    entry.officialScore=score;entry.elapsedTime=time;entry.revision=expected+1;entry.updatedAt=stamp;
    const updated=await env.DB.prepare('UPDATE system_settings SET setting_value=?,updated_at=? WHERE setting_key=? AND setting_value=?').bind(JSON.stringify(data),stamp,key,saved.setting_value).run();
    if(Number(updated.meta&&updated.meta.changes)===1)return {success:true,revision:entry.revision,rank:entry.rank,score,elapsedTime:time};
  }
  return {success:false,code:'MOC_FINAL_EDIT_CONFLICT',message:'동시 수정 중입니다. 잠시 후 다시 저장해주세요.'};
}

async function applyMocManualFinalRanking_(env,ranking,participants,selectedRound) {
  if(selectedRound && selectedRound!=='결선')return;
  const saved=await env.DB.prepare("SELECT setting_value FROM system_settings WHERE setting_key='moc_final_official_ranks_20261114_v1'").first();
  const result=parseJson(saved && saved.setting_value,{}),entries=result.entries;
  if(result.status!=='applied'||!Array.isArray(entries)||entries.length!==10)return;
  if(entries.some((e,i)=>e.rank!==i+1)||new Set(entries.map(e=>e.participantId)).size!==10)return;
  const finals=[];
  for(const entry of entries){
    const p=participants.find(p=>p.id===entry.participantId);if(!p)return;
    const unit=safeStr(p.final_cup_no)||safeStr(entry.unit);if(!unit||finals.some(r=>r.unit===unit))return;
    const old=ranking.find(r=>r.round==='결선'&&r.unit===unit),manualScore=toNumber(entry.officialScore);
    finals.push({rank:entry.rank,officialRank:entry.rank,totalInRound:10,unit,unitDisplay:unit,round:'결선',playerNameSummary:p.name,nameSummary:p.name,
      playerAffiliationSummary:p.affiliation||'',totalScore:manualScore,avgScore:manualScore,score:manualScore,rankingScore:manualScore,calculatedScore:old?old.rankingScore:null,
      participantId:p.id,manualRevision:Number(entry.revision||0),manualFinalResult:true,manualRankingOnly:manualScore===null,endTimeDisplay:safeStr(entry.elapsedTime),officialResultOverride:true,officialResultSource:result.source,officialResultEffectiveAt:result.appliedAt,
      scoreBasis:manualScore===null?'수기 결선 최종 순위':'수기 결선 확정점수',reviewedCount:old?old.reviewedCount:0,totalCount:old?old.totalCount:0,judgeCount:old?old.judgeCount:0,
      disqualified:false,disqualificationReason:'',tieBreakRule:'주최측 수기 최종 순위',tieBreakSummary:''});
  }
  for(let i=ranking.length-1;i>=0;i--)if(ranking[i].round==='결선')ranking.splice(i,1);
  ranking.push(...finals);
}

const RECHECK_PREFIX_='KCL_KCR_RECHECK:';
async function kcrRechecks_(env,ranking,raw,players){
  // The fallback number sort is only for a stable list. It must never decide a place.
  const groups=[];
  for(let i=0;i<ranking.length;){
    const a=ranking[i];let end=i+1;
    if(!a.disqualified&&!a.officialRank){
      while(end<ranking.length){
        const b=ranking[end];
        if(b.round!==a.round||b.disqualified||b.officialRank||b.score!==a.score||compareTie_('KCR',a,b,a.round))break;
        end++;
      }
    }
    if(end>i+1)groups.push({index:i,entries:ranking.slice(i,end)});
    i=end;
  }
  if(!groups.length)return;
  const decisions=new Map(((await env.DB.prepare('SELECT setting_key,setting_value FROM system_settings WHERE setting_key GLOB ?').bind(RECHECK_PREFIX_+'*').all()).results||[]).map(r=>[r.setting_key,r.setting_value]));
  const assignments=new Map(),ids=new Map();
  for(const p of players)for(const r of ['예선','결선'])assignments.set(r+':'+assignedNumber_(p,'KCR',r),p.id);
  for(const row of raw){
    if(isCalibrationMode_(row.mode)||returnedEvaluation_(row))continue;
    const k=row.round+':'+row.unit;
    if(!ids.has(k))ids.set(k,[]);
    ids.get(k).push([row.id,row.total_score,row.submitted_at]);
  }
  await Promise.all(groups.map(async ({index,entries})=>{
    const {rank:start,round}=entries[0];
    const signature=await sha256Hex_(JSON.stringify(entries.map(r=>{
      const k=r.round+':'+r.unit;
      return [k,assignments.get(k),ids.get(k),r.score,r.tie.sweetness,r.tie.overall,r.totalCount];
    })));
    const key=RECHECK_PREFIX_+round+':'+signature;
    const saved=parseJson(decisions.get(key),{}),order=saved.order;
    const resolved=Array.isArray(order)&&order.length===entries.length&&new Set(order).size===order.length&&entries.every(r=>order.includes(r.unit));
    if(resolved)entries.sort((a,b)=>order.indexOf(a.unit)-order.indexOf(b.unit));
    entries.forEach((row,j)=>{
      row.recheck={signature,start,count:entries.length,revision:saved.revision||'',pending:!resolved};
      row.rank=resolved?start+j:'재심사 대기';
      if(resolved)row.officialRank=start+j;
      ranking[index+j]=row;
    });
  }));
}
const DESK_CODES=['KBC','KTCC','MOC','MOB','KCR','KCAC'];
function deskTargetKey_(code,round){return 'KCL_SUBMISSION_TARGET:'+code+':'+round;}
async function eventDesk_(env,input,actorArg,save=false){
  const {code='',round=''}=input||{};
  const auth=await requireManageActorForCode_(env,actorArg,code);
  if(!auth.ok)return auth.res;
  if(auth.actor._paperEntry||(!code&&(!hasAdmin(auth.actor)||round||save))||
    code&&(!DESK_CODES.includes(code)||round&&!COMPETITION_ROUNDS[code].includes(round)))return {success:false,message:'대회와 관리 권한을 확인해주세요.'};
  const rows=await env.DB.prepare(`SELECT competitions.*, ${evaluationPlanColumn} FROM competitions WHERE code IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(code?[code]:DESK_CODES)).all();
  if(code&&rows.results.length!==1)return {success:false,message:'대회를 확인해주세요.'};
  const today=koreaDateKey_();
  const configs=rows.results.map(r=>effectiveCompetition_(r,today));
  const events=[];
  for(const cfg of configs){
    const c=cfg.code,r=round||cfg.current_round||'예선',key=deskTargetKey_(c,r);
    const stations=c==='KCR'?kcrStationsForPurposeServer_(cfg,r,'competition'):[];
    const fixed=({KCAC:3,MOC:1,KTCC:1})[c]||0;
    const old=(await env.DB.prepare('SELECT setting_value FROM system_settings WHERE setting_key=?').bind(key).first())?.setting_value??null;
    const target=parseJson(old||'{}',{}),revision=target.revision||'';
    if(save){
      const {count,byStation={}}=input;
      const valid=n=>Number.isInteger(n)&&n>=0&&n<=100;
      if(fixed||!round||!valid(count)||!byStation||typeof byStation!=='object'||Array.isArray(byStation)||
          Object.entries(byStation).some(([k,n])=>!stations.some(s=>s.id===k)||!valid(n)))return {success:false,message:'필요 인원은 1~100명으로 설정해주세요. 비우면 미설정입니다.'};
      if(input.revision!==revision)return {success:false,message:'인원이 변경됐습니다. 다시 확인해주세요.'};
      const value=JSON.stringify({count,byStation,revision:uuid()});
      const write=await env.DB.prepare(`INSERT INTO system_settings(setting_key,setting_value,updated_at,updated_by)
        SELECT ?,?,?,? WHERE (SELECT setting_value FROM system_settings WHERE setting_key=?) IS ?
        ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,updated_at=excluded.updated_at,updated_by=excluded.updated_by`)
        .bind(key,value,nowIso(),auth.actor.name,key,old).run();
      return write.meta.changes?{success:true}:{success:false,message:'설정이 바뀌었습니다. 다시 확인해주세요.'};
    }
    const [roster,scores,clocks]=await env.DB.batch([
      env.DB.prepare('SELECT * FROM participants WHERE competition_code=?').bind(c),
      env.DB.prepare(`SELECT unit,role,mode,review_status,
        COALESCE(NULLIF(json_extract(payload_json,'$.operatorIdentityKey'),''),NULLIF(json_extract(payload_json,'$.judgeIdentityKey'),''),judge_name) judge_key,
        json_extract(payload_json,'$.stationId') station,
        json_extract(payload_json,'$.kcac27.seat') seat,json_extract(payload_json,'$.kcac27.pending') pending
        FROM scores WHERE competition_code=? AND round=? AND json_valid(payload_json)`).bind(c,r),
      env.DB.prepare('SELECT count(*) n FROM system_settings WHERE setting_key GLOB ?').bind('KCL_PRECLOCK:'+c+':'+r+':*')
    ]);
    const groups=new Map(),index=new Map();
    function add(unit,sid=''){
      const key=JSON.stringify([unit,sid]);
      if(!groups.has(key))groups.set(key,{unit,station:sid,votes:new Set(),pending:false});
      return groups.get(key);
    }
    for(const s of stations)for(const unit of kcrStationUnitsServer_(s)){
      if(!index.has(unit))index.set(unit,[]);
      index.get(unit).push(s.id);
    }
    for(const player of roster.results){
      if(c==='KCR'&&r==='예선'&&kcrPrelimPending_(player))continue;
      const unit=assignedNumber_(player,c,r);
      if(unit)for(const sid of index.get(unit)||[''])add(unit,sid);
    }
    for(const score of scores.results){
      if(isCalibrationMode_(score.mode)||returnedEvaluation_(score)||!score.unit||c==='KCAC'&&!score.seat)continue;
      const ids=index.get(score.unit)||[];
      const sid=ids.includes(score.station)?score.station:ids.length===1?ids[0]:'';
      const group=add(score.unit,sid);
      group.votes.add(fixed===1?'official':score.seat||JSON.stringify([score.judge_key,c==='MOB'?score.role:'']));
      if(score.pending)group.pending=true;
    }
    const units=Array.from(groups.values(),({unit,station,votes,pending})=>{
      const expected=fixed||target.byStation?.[station]||target.count||0;
      return {unit,station,submitted:votes.size,expected,pending,missing:Math.max(0,expected-votes.size)};
    });
    const gaps=units.filter(u=>!u.expected||u.pending||u.expected!==u.submitted);
    events.push({code:c,round:r,active:!!cfg.is_active&&r===cfg.current_round,published:!!cfg.debriefing&&debriefPublicationPhases_(cfg).includes(r),
      total:units.length,complete:units.length-gaps.length,unstarted:units.filter(u=>!u.submitted).length,
      missing:gaps.reduce((n,u)=>n+u.missing,0),unknown:gaps.filter(u=>!u.expected).length,waiting:gaps.filter(u=>u.pending).length,
      pendingClock:clocks.results[0].n,excess:gaps.filter(u=>u.expected&&u.submitted>u.expected).length,
      ...(code?{units,fixed,count:target.count||0,revision,rounds:COMPETITION_ROUNDS[c],
        stations:stations.map(s=>({id:s.id,label:s.label,day:s.prelimDay,count:target.byStation?.[s.id]||0}))}:{})});
  }
  return {success:true,events:events.sort((a,b)=>DESK_CODES.indexOf(a.code)-DESK_CODES.indexOf(b.code))};
}
async function resolveKcrRecheck_(env,input,actorArg){
  const auth=await requireManageActorForCode_(env,actorArg,'KCR','KCR 팀장 또는 관리자만 재심사를 확정할 수 있습니다.');
  if(!auth.ok)return auth.res;
  const {code,round,signature,revision,order}=input||{};
  if(code!=='KCR'||!['예선','결선'].includes(round)||!Array.isArray(order)||order.length<2||new Set(order).size!==order.length)
    return {success:false,message:'재심사 대상과 순서를 확인해주세요.'};
  const key=RECHECK_PREFIX_+round+':'+signature;
  const old=(await env.DB.prepare('SELECT setting_value FROM system_settings WHERE setting_key=?').bind(key).first())?.setting_value??null;
  const data=await buildRankingData_(env,'KCR',round,true);
  const group=data.ranking.filter(r=>r.recheck&&r.recheck.signature===signature&&r.round===round);
  const stale={success:false,message:'순위 또는 판정이 변경됐습니다. 새로고침 후 대상과 순서를 확인해주세요.'};
  if(group.length!==order.length||!group.every(r=>order.includes(r.unit)&&revision===r.recheck.revision))return stale;
  const stamp=nowIso();
  const res=await env.DB.prepare(`INSERT INTO system_settings(setting_key,setting_value,updated_at,updated_by)
    SELECT ?,?,?,? WHERE (SELECT setting_value FROM system_settings WHERE setting_key=?) IS ?
    ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,updated_at=excluded.updated_at,updated_by=excluded.updated_by`)
    .bind(key,JSON.stringify({order,revision:uuid()}),stamp,auth.actor.name,key,old).run();
  if(!res.meta.changes)return stale;
  await logSecurityEvent_(env,'KCR_RECHECK',auth.actor.name,'KCR:'+round,'success','재심사 순서 확정: '+order.join(','));
  return {success:true,message:'재심사 순서를 반영했습니다.'};
}
async function buildRankingData_(env, competitionCode, selectedRound='', summaryOnly=false, ktccStage='', forAdvancement=false) {
  const code = safeStr(competitionCode).toUpperCase();
  const cfg = await readEvaluationCompetition_(env,code);
  const historicalRound=cfg?.stored_round??cfg?.current_round;
  const participantRowsRaw = await env.DB.prepare('SELECT * FROM participants WHERE competition_code=? ORDER BY id ASC').bind(code).all();
  const participantRows = participantRowsRaw.results || [];
  const rowsRaw = await env.DB.prepare('SELECT * FROM scores WHERE competition_code=? ORDER BY id ASC').bind(code).all();
  // MOB 순위는 양일 기록을 모두 유지합니다. 켈리브레이션만 제외하고
  // 실제 평가 참가자 선택 화면의 활성 날짜 제한과 분리합니다.
  const ikrcFinalPanel = code === 'IKRC' ? await loadIkrcFinalPanel_(env) : null;
  const raw = code === 'MOB'
    ? (rowsRaw.results || []).filter(row => !isCalibrationMode_(row && row.mode))
    : (code === 'IKRC' ? ikrcApplyFinalPanel_(rowsRaw.results || [], ikrcFinalPanel, historicalRound) : (rowsRaw.results || []));
  // Ranking summaries do not use report-column arrays. Keep the full header
  // union for identity redaction, but parse each KCR payload/extra only once.
  // This map exists only during this request; edits are never cached across calls.
  const preparedKcrRows = code === 'KCR' && summaryOnly ? new Map(raw.map(row => {
    const payload = parseJson(row.payload_json, {});
    return [row.id, {payload, extra:extractExtra(payload, code, 0)}];
  })) : null;
  const headers = mergeHeaders(code, raw, preparedKcrRows);
  const participantIdx = indexParticipantIdentities_(participantRows, code);
  const ikrcSeedMap = code === 'IKRC' ? await loadIkrcSeedResultMap_(env, ikrcParticipantsForRound_(participantRows,'결선')) : null;
  const overrideWitness=forAdvancement?[]:null;
  const officialRankingOverrides = await loadOfficialRankingOverrideMap_(env, code,overrideWitness);
  const ikrcFinalizedUnits = new Set();
  if (code === 'IKRC') {
    const finalRows = await env.DB.prepare("SELECT payload_json FROM sessions WHERE kind='IKRC_STATION_FINALIZATION'").all();
    (finalRows.results || []).forEach(row => {
      const payload = parseJson(row.payload_json, {});
      const round = roundName_(payload.round, '예선');
      (Array.isArray(payload.units) ? payload.units : []).forEach(unit => ikrcFinalizedUnits.add(round + '::' + safeStr(unit)));
    });
  }
  // A populated score-row round takes precedence over every payload fallback.
  // Skip other KCR rounds before expensive conversion; retain legacy blank-round
  // fallback and the original full header list for report/edit compatibility.
  const rankingRows = code === 'KCR' && selectedRound
    ? raw.filter(row => !safeStr(row.round) || roundName_(row.round, '') === selectedRound)
    : raw;
  let converted = rankingRows.flatMap(r => (preparedKcrRows
    ? [rowToReviewItem(r, code, [], historicalRound, 0, preparedKcrRows.get(r.id))]
    : rowToReviewItems_(r, code, headers, historicalRound)).map(item => {
    const round = roundName_(item.round || item['라운드'] || (cfg && cfg.current_round));
    const identity = lookupParticipantIdentity_(participantIdx, round, itemNumber_(item) || item.unit);
    item = enrichReviewItemWithParticipant_(item, identity, code);
    if (code === 'IKRC') {
      if (identity) item.ikrcSeedParticipantId=String(identity.id);
      item = applyIkrcSeedBonusToItem_(item, ikrcSeedMap);
    }
    return item;
  })).filter(item => !selectedRound || roundName_(item.round || item['라운드'], '') === selectedRound);
  const ktccStageCounts={};
  const seedOnly=plannedFinalFormat(cfg)==='seed';
  if(seedOnly)converted=converted.filter(item=>roundName_(item.round||item['라운드'],'')!=='결선');
  let ktccStageResults=[];
  const pointsFinal=plannedFinalFormat(cfg)==='points';
  if(code==='KTCC'&&!pointsFinal){
    await applyKtccHiddenMissions_(env,converted,true);
    for(const item of converted)if(roundName_(item.round||item['라운드'],'')==='결선')item.ktccStage=ktccMatchStage_(item);
    ktccStageResults=ktccTournamentStageResults_(converted);
    // Stage filtering is read-only and happens before the legacy "latest per
    // team" aggregation. An 8강 lookup must never select a record from 4강.
    for(const item of ktccStageResults) {
      const stage=item.ktccStage;ktccStageCounts[stage]=(ktccStageCounts[stage]||0)+1;
    }
    if(ktccStage)converted=converted.filter(item=>item.round==='결선'&&ktccMatchStage_(item)===ktccStage);
    if(converted.some(item=>item.ktccHiddenMission)){
      for(const name of ['기존 평가점수','히든미션 결과','히든미션 점수'])if(!headers.includes(name))headers.push(name);
      // Reports and details use the same derived totals; edit-column indices in
      // getReviewList remain unchanged and cannot edit the supplement.
      for(const item of converted)item.values=headers.map((h,i)=>(item['_col'+i]=item[h]??''));
    }
  }
  const ikrcSelections=code==='IKRC'?await loadIkrcOfficialSelections_(env):null;
  if (ikrcSelections) converted = ikrcApplyOfficialSelections_(converted,ikrcSelections);
  const newRounds=new Set(code==='KCAC'?converted.filter(i=>i.payload?.kcac27).map(i=>i.round):[]);
  if(code==='KCAC'&&(newRounds.size||await kcacPanel27_(env))){
    for(const round of ['예선','결선'])if(!selectedRound||selectedRound===round)newRounds.add(round);
  }
  // Historical rows stay available to the audit and backup routes. Never
  // combine an earlier score sheet with a 2027 panel for the same round.
  if(newRounds.size)converted=converted.filter(i=>!newRounds.has(i.round)||i.payload?.kcac27);
  const groups = new Map();
  converted.forEach(item => {
    if(newRounds.has(item.round))return;
    if (!shouldCountItemInRanking_(code, item)) return;
    const round = roundName_(item.round || item['라운드'] || (cfg && cfg.current_round));
    const unit = itemNumber_(item) || String(item.rowIndex);
    const key = round + '::' + unit;
    if (!groups.has(key)) groups.set(key, { round, unit, rows:[], totalSum:0, totalCount:0, reviewed:0, dq:false, reasons:[], tie:{}, tieCounts:{} });
    const g = groups.get(key);
    g.rows.push(item);
    const total = toNumber(item['총점'] ?? item['최종점수'] ?? item.totalScore);
    if (total !== null) { g.totalSum += total; g.totalCount++; }
    if (officialReviewCompleted_(code, item)) g.reviewed++;
    if (item.disqualified || item['실격여부'] === 'Y') { g.dq = true; if (item['실격사유']) g.reasons.push(item['실격사유']); }
    const tie = tieInfoForItem_(code, item, round);
    Object.keys(tie).forEach(k => {
      const tv = Number(tie[k]);
      if (k === 'time') g.tie[k] = Math.min(g.tie[k] == null ? 999999 : g.tie[k], tv || 999999);
      else if (Number.isFinite(tv)) { g.tie[k] = (g.tie[k] || 0) + tv; g.tieCounts[k] = (g.tieCounts[k] || 0) + 1; }
    });
    if (!g.name) g.name = item.participantName || item['선수명'] || item['참가자명'] || item['팀명'] || '';
    if (!g.affiliation) g.affiliation = item.participantAffiliation || item['소속'] || '';
    if (!g.teamName) g.teamName = item.participantTeamName || item['팀명'] || '';
    if (!g.team) g.team = item.team || item['팀'] || '';
  });
  const byRound = {};
  Array.from(groups.values()).forEach(g => {
    if (code === 'MOC') {
      const latest = latestOfficialItem_(g.rows || []) || {};
      g.checkerSummary = latest['심사위원명'] || latest.judgeName || '';
      g.endTimeDisplay = latest['종료시간'] || latest['경기시간'] || '';
    }
    if (code === 'KTCC') {
      const latest = ktccLatestOfficialItem_(g.rows || []) || {};
      g.ktccHiddenMission=latest.ktccHiddenMission;
      g.ktccStage=pointsFinal&&g.round==='결선'?'점수 순위':ktccMatchStage_(latest);
      g.checkerSummary = latest['심사위원명'] || latest.judgeName || '';
      g.endTimeDisplay = latest['종료시간'] || latest['경기시간'] || '';
      g.tournamentSummary = [
        g.round==='결선'?g.ktccStage:'',
        latest['상대팀'] ? ('상대 ' + latest['상대팀']) : '',
        latest['진출판정'] || ''
      ].filter(Boolean).join(' · ');
    }
    const agg = aggregateRankingGroup_(code, g, g.round, code==='KCAC'?parseJson(cfg && cfg.option_settings,{}):{});
    // IKRC is live as sensory scores arrive in every round. Head records remain
    // available for comparison and never create a ranked head-only entry.
    if (code === 'IKRC' && (!agg || Number(agg.confirmedJudgeCount || 0) < 1)) return;
    const aggregateScore = toNumber(agg && agg.score);
    const aggregateTotal = toNumber(agg && agg.total);
    const calculatedRankingScore = aggregateScore !== null ? roundScoreValue_(aggregateScore) : (aggregateTotal !== null ? roundScoreValue_(aggregateTotal) : 0);
    const savedOverride = officialRankingOverrides.get(roundName_(g.round, '예선') + '::' + safeStr(g.unit).toUpperCase()) || null;
    // Live IKRC finals must follow current sensory scores, never an old frozen total/rank.
    // The saved override remains untouched for audit and other rounds/competitions.
    const override = (code === 'IKRC' && g.round === '결선') || (code==='KTCC'&&(ktccStage||pointsFinal&&g.round==='결선')) ? null : savedOverride;
    g.ignoredOfficialResultOverride = !!savedOverride && !override;
    g.calculatedRankingScore = calculatedRankingScore;
    g.rankingScore = override && override.officialScore !== null ? override.officialScore : calculatedRankingScore;
    g.totalScore = override && override.officialScore !== null
      ? override.officialScore
      : (aggregateTotal !== null ? roundScoreValue_(aggregateTotal) : g.rankingScore);
    if (override) {
      g.officialRankOverride = override.officialRank;
      g.officialResultOverride = true;
      g.officialResultReason = override.reason;
      g.officialResultSource = override.source;
      g.officialResultEffectiveAt = override.effectiveAt;
    }
    if (code === 'IKRC' && agg && Object.prototype.hasOwnProperty.call(agg, 'sensoryAvg')) g.ikrcSensoryAvg = roundScoreValue_(agg.sensoryAvg);
    if (code === 'IKRC' && agg) {
      g.ikrcPanelComplete = !!agg.panelComplete;
      g.ikrcSeedBonus = Number(agg.seedBonus || 0);
      g.ikrcReviewComplete = !!agg.reviewComplete;
      g.ikrcHeadCount = Number(agg.headCount || 0);
      g.ikrcSensoryCount = Number(agg.sensoryCount || 0);
      g.ikrcConfirmedHeadCount = Number(agg.confirmedHeadCount || 0);
      g.ikrcConfirmedSensoryCount = Number(agg.confirmedSensoryCount || 0);
      g.ikrcConfirmedJudgeCount = Number(agg.confirmedJudgeCount || 0);
      const sensoryRows = ikrcOfficialPanelRows_(g.rows.filter(item => !itemOfficialDq_(item))).liveRows.filter(item => !isHeadRole_(item['역할'] || item.role));
      g.ikrcSensoryJudgeNames = sensoryRows.map(item => item['심사위원명'] || item.judgeName || '');
      const assignedSensory = g.round === '결선' && ikrcFinalPanel ? ikrcFinalPanel.filter(account => account.seat === 'sensory') : null;
      g.ikrcMissingSensoryJudgeNames = assignedSensory ? assignedSensory.filter(account => !sensoryRows.some(item => item.ikrcPanelOperatorId === Number(account.id))).map(account => account.name) : [];
      g.ikrcExpectedJudgeCount = assignedSensory ? assignedSensory.length : Number(agg.expectedJudgeCount || agg.confirmedJudgeCount || 0);
      if (assignedSensory) g.ikrcPanelComplete = g.ikrcMissingSensoryJudgeNames.length === 0;
      g.ikrcFinalized = ikrcFinalizedUnits.has(roundName_(g.round, '예선') + '::' + safeStr(g.unit));
    }
    g.scoreBasis = override ? '공식 확정점수' : officialRankingBasisLabel_(code, agg && agg.basis);
    g.tie = agg.tie || g.tie;
    if (agg && Object.prototype.hasOwnProperty.call(agg, 'disqualified')) g.dq = !!agg.disqualified;
    if (!byRound[g.round]) byRound[g.round] = [];
    byRound[g.round].push(g);
  });
  const ranking = [];
  Object.keys(byRound).forEach(round => {
    const list = byRound[round];
    list.sort((a,b) => {
      if (a.dq !== b.dq) return a.dq ? 1 : -1;
      const officialRankA = Number(a.officialRankOverride);
      const officialRankB = Number(b.officialRankOverride);
      const hasOfficialRankA = Number.isInteger(officialRankA) && officialRankA > 0;
      const hasOfficialRankB = Number.isInteger(officialRankB) && officialRankB > 0;
      if (hasOfficialRankA || hasOfficialRankB) {
        if (hasOfficialRankA && hasOfficialRankB && officialRankA !== officialRankB) return officialRankA - officialRankB;
        if (hasOfficialRankA !== hasOfficialRankB) return hasOfficialRankA ? -1 : 1;
      }
      if(code==='KTCC'&&round==='결선'&&!ktccStage&&!pointsFinal){
        const progress=ktccStageLevel_(b.ktccStage)-ktccStageLevel_(a.ktccStage);
        if(progress)return progress;
      }
      const scoreA = a.rankingScore, scoreB = b.rankingScore;
      if (scoreA !== scoreB) return scoreB - scoreA;
      const t = compareTie_(code, a, b, round); if (t !== 0) return t;
      return String(a.unit).localeCompare(String(b.unit), 'ko');
    });
    list.forEach((g, idx) => ranking.push({
      rank: g.dq ? '실격' : idx + 1,
      totalInRound: list.length,
      unit: g.unit, unitDisplay: g.unit, round,
      playerNameSummary: g.name || '', nameSummary: g.name || '', playerAffiliationSummary: g.affiliation || '', teamNameSummary: g.teamName || '', teamSummary: g.team || '',
      totalScore: g.rankingScore, avgScore: code === 'IKRC' && g.ikrcSensoryAvg !== undefined ? g.ikrcSensoryAvg : g.rankingScore, score: g.rankingScore, rankingScore: g.rankingScore,
      calculatedScore:g.calculatedRankingScore,
      ktccHiddenMission:code==='KTCC'?g.ktccHiddenMission:undefined,
      ...(code==='KTCC'?{ktccStage:g.ktccStage}:{}),
      roastingScore:code === 'IKRC' ? g.ikrcSensoryAvg : undefined,
      seedBonus:code === 'IKRC' ? g.ikrcSeedBonus : undefined,
      officialResultOverride:!!g.officialResultOverride,
      ignoredOfficialResultOverride:!!g.ignoredOfficialResultOverride,
      officialRank:g.officialRankOverride || null,
      officialResultReason:g.officialResultReason || '',
      officialResultSource:g.officialResultSource || '',
      officialResultEffectiveAt:g.officialResultEffectiveAt || '',
      panelComplete:code === 'IKRC' ? !!g.ikrcPanelComplete : undefined,
      reviewComplete:code === 'IKRC' ? !!g.ikrcReviewComplete : undefined,
      finalized:code === 'IKRC' ? !!g.ikrcFinalized : undefined,
      headCount:code === 'IKRC' ? g.ikrcHeadCount : undefined,
      headScoreIncluded:code === 'IKRC' ? false : undefined,
      sensoryCount:code === 'IKRC' ? g.ikrcSensoryCount : undefined,
      confirmedHeadCount:code === 'IKRC' ? g.ikrcConfirmedHeadCount : undefined,
      confirmedSensoryCount:code === 'IKRC' ? g.ikrcConfirmedSensoryCount : undefined,
      confirmedJudgeCount:code === 'IKRC' ? g.ikrcConfirmedJudgeCount : undefined,
      expectedJudgeCount:code === 'IKRC' ? g.ikrcExpectedJudgeCount : undefined,
      sensoryJudgeNames:code === 'IKRC' ? g.ikrcSensoryJudgeNames : undefined,
      missingSensoryJudgeNames:code === 'IKRC' ? g.ikrcMissingSensoryJudgeNames : undefined,
      scoreBasis: g.scoreBasis || '최종 총점',
      reviewedCount: g.reviewed, totalCount: g.rows.length,
      disqualified: !!g.dq, disqualificationReason: Array.from(new Set(g.reasons)).join(' / '),
      tieBreakRule: tieRuleLabel_(code, round), tie: g.tie,
      checkerSummary: g.checkerSummary || '', endTimeDisplay: g.endTimeDisplay || '', tournamentSummary: g.tournamentSummary || '',
      tieBreakSummary: rankingTieBreakSummary_(code, g.tie),
      judgeCount: code === 'IKRC' ? g.ikrcConfirmedJudgeCount : g.rows.length
    }));
  });
  if(code==='KCR')await kcrRechecks_(env,ranking,raw,participantRows);
  if(code==='MOC'&&plannedFinalFormat(cfg)!=='direct')await applyMocManualFinalRanking_(env,ranking,participantRows,selectedRound);
  if(seedOnly&&(!selectedRound||selectedRound==='결선'))ranking.push(...seedFinalRanking_(participantRows,ikrcSeedMap));
  const result={cfg,headers,rows:converted,ranking,participantRows,ktccStageCounts,ktccStageResults};
  if(newRounds.size){
    result.kcacPending=[];
    for(const round of ['예선','결선'].filter(r=>newRounds.has(r))){
      const sheet=ranking2027(converted.filter(i=>i.round===round).map(i=>({...i,eligible:shouldCountItemInRanking_(code,i)})),round);
      ranking.push(...sheet.ranked);
      result.kcacPending.push(...sheet.pending);
    }
  }
  if(forAdvancement){
    result.pending=converted.some(item=>!item.ikrcRankingSuppressed&&!isCalibrationMode_(item.mode||item['모드'])&&!shouldCountItemInRanking_(code,item));
    result.disqualifiedUnits=converted.filter(item=>shouldCountItemInRanking_(code,item)&&itemOfficialDq_(item)).map(itemNumber_);
    for(const item of result.kcacPending||[]){
      if(['실격','무효'].includes(item.reason))result.disqualifiedUnits.push(item.unit);
      else result.pending=true;
    }
    result.occupiedRounds=new Set((rowsRaw.results||[]).map(row=>{
      if(safeStr(row.round))return roundName_(row.round,'');
      const payload=parseJson(row.payload_json,{});
      return roundName_(firstNonEmpty([payload.round,payload.currentRound,extractExtra(payload,code,0)['라운드']]),'');
    }).map(round=>COMPETITION_ROUNDS[code].includes(round)?round:''));
    const sessionGroups=[{kind:'OFFICIAL_RANKING_OVERRIDE',entries:overrideWitness}];
    if(ikrcSelections)sessionGroups.push({kind:IKRC_OFFICIAL_SELECTION_KIND_,entries:[...ikrcSelections.values()].map(item=>[item.token,item.storedPayload])});
    result.snapshot={scores:rowsRaw.results||[],sessionGroups};
  }
  return result;
}

async function getRanking(env, competitionCode, actorArg, requestedRound, requestedKtccStage='') {
  const code = safeStr(competitionCode).toUpperCase();
  const auth = await requireManageActorForCode_(env, actorArg, code, '순위 조회 권한이 없습니다. 관리자 또는 대회팀장 권한으로 로그인해주세요.');
  if (!auth.ok) return auth.res;
  const selectedRound = rankingRoundScope_(requestedRound);
  if (selectedRound === null) return { success:false, message:'예선, 본선 또는 결선을 선택해주세요.' };
  const scope=ktccStageScope_(code,selectedRound,requestedKtccStage);if(scope.error)return scope.error;
  const data = await buildRankingData_(env, code, selectedRound, code === 'KCR',scope.stage);
  if(scope.stage&&plannedFinalFormat(data.cfg)==='points')return {success:false,message:'점수 순위 결선은 경기 단계 없이 조회해주세요.'};
  const ranking = data.ranking.map(item => {
    if(code==='KBC' && item.round==='본선'){
      const participant=data.participantRows.find(row=>participantEvaluationCompletionUnitKey_('KBC',row.main_cup_no)===participantEvaluationCompletionUnitKey_('KBC',item.unit));
      item={...item,operatingDay:participant?participantScheduleForRound_(participant,'본선').day:''};
    }
    return redactKcacIdentityForActor_(auth.actor, code, item, data.headers);
  });
  return { success: true, compCode: code, compName: data.cfg ? data.cfg.name : code, currentRound: data.cfg ? data.cfg.current_round : '', selectedRound, ...(code==='KTCC'?{selectedKtccStage:scope.stage,ktccStageCounts:data.ktccStageCounts,finalFormat:plannedFinalFormat(data.cfg)}:{}), unitLabel: code === 'KTCC' ? '팀번호' : '참가자번호', ranking, ...(data.kcacPending?{kcacPending:data.kcacPending}:{}), tieBreakRule: data.kcacPending?rule2027(selectedRound||data.cfg.current_round):selectedRound==='결선'&&plannedFinalFormat(data.cfg)==='seed'?'Seed to Cup 점수 · 동점 공동 순위':tieRuleLabel_(code, selectedRound || (data.cfg ? data.cfg.current_round : '')) };
}

// Read-only diagnostics: use the same fresh source records as the ranking API.
// Return aggregate counts only; no participant/judge names, contacts, comments,
// sample numbers, individual scores or SQL are exposed to automation logs.
export async function runCompetitionAudit(env, competitionCode) {
  const code=safeStr(competitionCode).toUpperCase();
  if(!COMPETITION_CODES.includes(code))throw new Error('invalid competition');
  const data=await buildRankingData_(env,code,'',code==='KCR');
  const issues=[], add=(severity,key,count)=>{if(count>0)issues.push({severity,code:key,count});};
  const raw=(await env.DB.prepare('SELECT id,payload_json FROM scores WHERE competition_code=?').bind(code).all()).results||[];
  let malformed=0;for(const row of raw){try{const p=JSON.parse(row.payload_json);if(!p||typeof p!=='object')malformed++;}catch{malformed++;}}
  add('error','INVALID_SCORE_PAYLOAD',malformed);
  add('error','MISSING_COMPETITION_CONFIG',data.cfg?0:1);
  const rows=data.rows,active=officialScoreItemsForOutput_(code,rows.filter(item=>shouldCountItemInRanking_(code,item)));
  add('warning','MISSING_SELECTED_HISTORY',new Set(rows.filter(r=>r.ikrcSelectionMissing).map(ikrcSelectionBucket_)).size);
  const keys=new Set();let duplicateRank=0,invalidRank=0,headIncluded=0,sensoryMismatch=0;
  for(const row of data.ranking){
    const key=row.round+'::'+row.unit;if(keys.has(key))duplicateRank++;keys.add(key);
    if(!row.manualRankingOnly&&(!Number.isFinite(row.rankingScore)||!Number.isFinite(row.totalScore)))invalidRank++;
    if(code==='IKRC'&&!row.seedOnly){
      if(row.headScoreIncluded!==false)headIncluded++;
      const group=rows.filter(r=>shouldCountItemInRanking_(code,r)&&roundName_(r.round||r['라운드'],'')===row.round&&itemNumber_(r)===row.unit&&!itemOfficialDq_(r));
      const sensory=ikrcOfficialPanelRows_(group).liveRows.filter(r=>!r.ikrcRankingExcluded&&!isHeadRole_(r['역할']||r.role));
      if(sensory.length!==row.confirmedJudgeCount)sensoryMismatch++;
    }
  }
  if(code==='MOC'&&plannedFinalFormat(data.cfg)!=='direct'){const manual=await env.DB.prepare("SELECT setting_value FROM system_settings WHERE setting_key='moc_final_official_ranks_20261114_v1'").first();if(manual)add('error','MOC_MANUAL_FINAL_RESULT_INVALID',data.ranking.filter(r=>r.manualFinalResult).length===10?0:1);}
  add('error','DUPLICATE_RANKED_UNIT',duplicateRank);add('error','NONFINITE_RANKING',invalidRank);
  add('error','IKRC_HEAD_INCLUDED',headIncluded);add('error','IKRC_SENSORY_COUNT_MISMATCH',sensoryMismatch);
  add('info','OFFICIAL_OVERRIDE_PRESERVED',data.ranking.filter(r=>r.officialResultOverride).length);
  add('info','IKRC_LEGACY_FINAL_OVERRIDE_IGNORED',data.ranking.filter(r=>r.ignoredOfficialResultOverride).length);
  const rounds=(plannedFinalFormat(data.cfg)==='direct'?['예선','결선']:COMPETITION_ROUNDS[code]).map(round=>{
    const list=rows.filter(r=>roundName_(r.round||r['라운드'],'')===round),ranking=data.ranking.filter(r=>r.round===round);
    return {round,state:list.length?'recorded':'not_started',records:list.length,rankedUnits:ranking.length,returned:list.filter(returnedEvaluation_).length,
      awaitingReview:list.filter(r=>!returnedEvaluation_(r)&&!officialReviewCompleted_(code,r)).length,
      incompletePanels:code==='IKRC'?ranking.filter(r=>!r.panelComplete).length:0};
  });
  return {schemaVersion:1,competition:code,checkedAt:nowIso(),currentRound:data.cfg?.current_round||'',active:!!data.cfg?.is_active,
    records:raw.length,virtualRecords:rows.length,activeOfficialRecords:active.length,historyRecords:rows.filter(r=>r.ikrcRankingSuppressed).length,
    rounds,issues,status:issues.some(i=>i.severity==='error')?'error':issues.some(i=>i.severity==='warning')?'warning':'ok',readOnly:true};
}
async function getCompetitionOpsAudit_(env,code,actorArg){
  code=safeStr(code).toUpperCase();if(!COMPETITION_CODES.includes(code))return {success:false,message:'대회를 선택해주세요.'};
  const auth=await requireManageActorForCode_(env,actorArg,code);if(!auth.ok)return auth.res;
  return {success:true,audit:await runCompetitionAudit(env,code)};
}
const KBC_MAIN_TIMETABLE_2026_ = {
  days:[
    {day:'1',date:'2026-11-12',names:['김다정','여재혁','우희영','김시율','윤여원','주위림','한소영','권순우','박재성','한윤호']},
    {day:'2',date:'2026-11-13',names:['최준호','고경민','임찬호','조세윤','최수빈','박수민','조민준','이주용','여상원','이영찬']}
  ],
  arrivals:['10:30','10:43','10:56','11:09','11:22','13:45','13:58','14:11','14:24','14:37'],
  finalDate:'2026-11-14'
};
function kbcTimeOffset_(time, minutes) {
  const parts=String(time).split(':').map(Number), total=parts[0]*60+parts[1]+minutes;
  return String(Math.floor(total/60)).padStart(2,'0')+':'+String(total%60).padStart(2,'0');
}
function kbcTimetableSlot_(arrival, day, date, order, station='') {
  return {day,date,order,dayOrder:order,station,backroomTime:arrival,
    preparationTime:kbcTimeOffset_(arrival,30)+'~'+kbcTimeOffset_(arrival,45),
    performanceTime:kbcTimeOffset_(arrival,45)+'~'+kbcTimeOffset_(arrival,55),
    interviewTime:kbcTimeOffset_(arrival,55)+'~'+kbcTimeOffset_(arrival,58),
    cleanupTime:kbcTimeOffset_(arrival,58)+'~'+kbcTimeOffset_(arrival,63),
    reentryTime:kbcTimeOffset_(arrival,63)+'~'+kbcTimeOffset_(arrival,73),
    endTime:kbcTimeOffset_(arrival,73)};
}
async function kbcMainTimetableContext_(env, actorArg) {
  const auth=await requireManageActorForCode_(env,actorArg,'KBC');
  if(!auth.ok)return auth.res;
  const participants=(await env.DB.prepare("SELECT * FROM participants WHERE competition_code='KBC' ORDER BY id").all()).results||[];
  const scores=(await env.DB.prepare("SELECT id,unit FROM scores WHERE competition_code='KBC' AND round='본선' ORDER BY id").all()).results||[];
  const entries=[], errors=[], seen=new Set();
  KBC_MAIN_TIMETABLE_2026_.days.forEach((day,d)=>day.names.forEach((name,i)=>{
    const number=String(d*10+i+1), matches=participants.filter(p=>normalizePersonName_(p.name)===normalizePersonName_(name));
    if(matches.length!==1){errors.push(name+': 등록 선수가 없거나 이름이 중복됩니다.');return;}
    const p=matches[0];
    if(seen.has(p.id)){errors.push(name+': 같은 선수의 중복 배정입니다.');return;}seen.add(p.id);
    if(scores.length && safeStr(p.main_cup_no)!==number){errors.push(name+': 본선 평가가 있어 번호를 자동 변경할 수 없습니다.');return;}
    if(participants.some(other=>other.id!==p.id&&safeStr(other.main_cup_no)===number)){errors.push(name+': 본선 번호 '+number+'번이 다른 선수와 중복됩니다.');return;}
    const schedule=kbcTimetableSlot_(KBC_MAIN_TIMETABLE_2026_.arrivals[i],day.day,day.date,i+1,i%2?'B':'A');
    schedule.order=d*10+i+1;
    entries.push({participantId:p.id,name:p.name,affiliation:p.affiliation,number,schedule});
  }));
  if(participants.some(p=>safeStr(p.main_cup_no)&&!seen.has(p.id)))errors.push('시간표에 없는 본선 배정 선수가 있습니다. 명단을 확인해주세요.');
  return {success:true,ready:entries.length===20&&!errors.length,entries,errors,
    revision:await sha256Hex_(JSON.stringify({participants,scores})),participants,scores,
    message:errors.length?errors.join('\n'):'본선 1일차 11/12 10명 · 2일차 11/13 10명. 기존 연락처·예선·점수는 유지합니다.'};
}
async function getKbcMainTimetablePlan(env, actorArg) {
  const {participants,scores,...result}=await kbcMainTimetableContext_(env,actorArg);return result;
}
async function applyKbcMainTimetable(env, payload, actorArg) {
  const context=await kbcMainTimetableContext_(env,actorArg);
  if(!context.success||!context.ready)return {success:false,message:context.message};
  if(!payload||context.revision!==payload.revision)return {success:false,message:'선수 정보가 변경됐습니다. 시간표 확인을 다시 눌러주세요.'};
  const stamp=nowIso();
  const changes=context.entries.map(entry=>{
    const p=context.participants.find(row=>row.id===entry.participantId),extra=parseJson(p.extra_json,{});
    // Keep the complete previous schedule in the same participant record. No
    // preliminary fields, identity, contacts, scores or comments are rewritten.
    if(extra.kbcMainTimetableSource!=='2026-11-02-confirmed')extra.kbcMainTimetablePrevious={mainCupNo:p.main_cup_no||'',schedule:extra.roundSchedules&&extra.roundSchedules.본선||null};
    extra.roundSchedules={...extra.roundSchedules,본선:{...(extra.roundSchedules&&extra.roundSchedules.본선||{}),...entry.schedule}};
    extra.kbcMainTimetableSource='2026-11-02-confirmed';
    return {id:p.id,number:entry.number,extra:JSON.stringify(extra)};
  });
  const result=await env.DB.prepare(`WITH original AS (SELECT value FROM json_each(?)),
    plan AS (SELECT json_extract(value,'$.id') id,json_extract(value,'$.number') number,json_extract(value,'$.extra') extra FROM json_each(?)),
    safe AS (SELECT 1 WHERE (SELECT COUNT(*) FROM participants WHERE competition_code='KBC')=(SELECT COUNT(*) FROM original)
      AND NOT EXISTS(SELECT 1 FROM original o LEFT JOIN participants r ON r.id=json_extract(o.value,'$.id')
        WHERE r.id IS NULL OR r.competition_code<>'KBC' OR r.updated_at IS NOT json_extract(o.value,'$.updated_at')
        OR r.extra_json IS NOT json_extract(o.value,'$.extra_json') OR r.main_cup_no IS NOT json_extract(o.value,'$.main_cup_no'))
      AND (SELECT COUNT(*) FROM scores WHERE competition_code='KBC' AND round='본선')=?)
    UPDATE participants SET main_cup_no=(SELECT number FROM plan WHERE id=participants.id),extra_json=(SELECT extra FROM plan WHERE id=participants.id),updated_at=?
    WHERE competition_code='KBC' AND id IN(SELECT id FROM plan) AND EXISTS(SELECT 1 FROM safe)`)
    .bind(JSON.stringify(context.participants),JSON.stringify(changes),context.scores.length,stamp).run();
  if(Number(result.meta&&result.meta.changes)!==20)return {success:false,message:'동시에 변경된 선수 정보가 있습니다. 시간표 확인을 다시 눌러주세요.'};
  return {success:true,message:'본선 1·2일차 20명의 날짜·순서·무대·시간을 반영했습니다. 예선과 평가 기록은 유지했습니다.'};
}
async function kbcFinalistContext_(env, actorArg) {
  const auth=await requireManageActorForCode_(env,actorArg,'KBC','결선 배정은 관리자 또는 KBC 대회팀장만 가능합니다.');
  if(!auth.ok)return auth.res;
  const participants=(await env.DB.prepare("SELECT * FROM participants WHERE competition_code='KBC' ORDER BY id").all()).results||[];
  const scores=(await env.DB.prepare("SELECT * FROM scores WHERE competition_code='KBC' AND round IN ('본선','결선') ORDER BY id").all()).results||[];
  const data=await buildRankingData_(env,'KBC','본선',false);
  const ranking=data.ranking.filter(row=>row.round==='본선');
  const eligible=ranking.filter(row=>!row.disqualified);
  const mains=participants.filter(row=>safeStr(row.main_cup_no));
  const key=value=>participantEvaluationCompletionUnitKey_('KBC',value);
  const candidates=eligible.slice(0,6).map((row,index)=>{
    const matches=mains.filter(p=>key(p.main_cup_no)===key(row.unit));
    const participant=matches.length===1?matches[0]:null;
    return {participantId:participant?participant.id:null,name:participant?participant.name:row.playerNameSummary,affiliation:participant?participant.affiliation:'',mainNumber:row.unit,finalNumber:String(6-index),rank:index+1,score:row.score,day:participant?participantScheduleForRound_(participant,'본선').day:''};
  });
  let message='본선 통합 순위 상위 6명입니다. 명단과 결선 번호를 확인한 뒤 배정하세요.';
  let ready=true;
  if(eligible.length<6){ready=false;message='결선 진출 가능한 본선 평가가 6명 이상 필요합니다.';}
  else if(mains.some(p=>!ranking.some(row=>key(row.unit)===key(p.main_cup_no)))){ready=false;message='아직 평가가 없는 본선 선수가 있습니다. 1·2일차 평가를 모두 마친 뒤 배정하세요.';}
  else if(scores.some(row=>row.round==='본선'&&returnedEvaluation_(row))){ready=false;message='반려된 본선 평가가 있습니다. 수정 제출 후 결선을 배정해주세요.';}
  else if(candidates.some(row=>!row.participantId)||new Set(candidates.map(row=>row.participantId)).size!==6){ready=false;message='본선 번호와 선수등록 연결이 중복되거나 누락되었습니다. 선수등록을 확인하세요.';}
  else if(eligible[6]&&eligible[5].score===eligible[6].score&&compareTie_('KBC',eligible[5],eligible[6],'본선')===0){ready=false;message='6위 경계에서 총점과 에스프레소 점수가 같습니다. 동점 판정을 완료한 뒤 배정하세요.';}
  else if(scores.some(row=>row.round==='결선')){ready=false;message='결선 평가가 이미 시작되었습니다. 기존 결선 배정과 점수를 유지합니다.';}
  else if(participants.some(row=>safeStr(row.final_cup_no))){ready=false;message='기존 결선 배정이 있습니다. 선수등록에서 배정된 명단을 확인하세요.';}
  const revision=await sha256Hex_(JSON.stringify({participants,scores}));
  return {success:true,ready,message,candidates,revision,participants,scores,mainParticipantCount:mains.length,evaluatedParticipantCount:ranking.length,assignedFinalists:participants.filter(p=>safeStr(p.final_cup_no)).map(p=>({name:p.name,affiliation:p.affiliation,number:p.final_cup_no,schedule:parseJson(p.extra_json,{}).roundSchedules?.결선||{}})).sort((a,b)=>Number(a.number)-Number(b.number))};
}
async function kbcFinalistSelectionContext_(env, actorArg) {
  const auth=await requireManageActorForCode_(env,actorArg,'KBC');
  if(!auth.ok)return auth.res;
  const participants=(await env.DB.prepare("SELECT * FROM participants WHERE competition_code='KBC' ORDER BY id").all()).results||[];
  const scores=(await env.DB.prepare("SELECT id,unit,mode FROM scores WHERE competition_code='KBC' AND round='결선' ORDER BY id").all()).results||[];
  const config=await env.DB.prepare("SELECT option_settings FROM competitions WHERE code='KBC'").first();
  const assigned=participants.filter(p=>safeStr(p.final_cup_no));
  const protectedUnits=new Set(scores.filter(s=>scoreEvaluationCategoryKey_(s.mode)==='competition').map(s=>participantEvaluationCompletionUnitKey_('KBC',s.unit)));
  const mains=sortRoundParticipants_(participants.filter(p=>safeStr(p.main_cup_no)),'KBC','본선');
  const malformed=assigned.some(p=>!safeStr(p.main_cup_no)||!/^([1-6])$/.test(safeStr(p.final_cup_no)))||new Set(assigned.map(p=>p.final_cup_no)).size!==assigned.length;
  return {success:true,revision:await sha256Hex_(JSON.stringify({participants,scores,config})),participants,scores,config,
    ready:!malformed,message:malformed?'기존 결선 번호가 중복되거나 본선 명단과 연결되지 않습니다. 등록 정보를 먼저 확인해주세요.':'본선 명단에서 체크하면 결선에 바로 저장됩니다. 최대 6명이며 결선 평가 기록이 있는 선수는 유지됩니다.',
    selectedCount:assigned.length,choices:mains.map(p=>({participantId:p.id,name:p.name,affiliation:p.affiliation,
      mainNumber:p.main_cup_no,day:participantScheduleForRound_(p,'본선').day,
      finalNumber:safeStr(p.final_cup_no),locked:!!safeStr(p.final_cup_no)&&protectedUnits.has(participantEvaluationCompletionUnitKey_('KBC',p.final_cup_no))}))};
}
async function getKbcFinalistSelection(env, actorArg) {
  const {participants,scores,config,...result}=await kbcFinalistSelectionContext_(env,actorArg);return result;
}
async function setKbcFinalistSelection(env, payload, actorArg) {
  const context=await kbcFinalistSelectionContext_(env,actorArg);
  if(!context.success)return context;
  if(!context.ready)return {success:false,message:context.message};
  if(!payload||context.revision!==payload.revision)return {success:false,stale:true,message:'다른 화면에서 명단 또는 평가가 변경됐습니다. 최신 명단을 불러온 뒤 다시 선택해주세요.'};
  const ids=Array.isArray(payload.participantIds)?payload.participantIds.map(Number):null;
  if(!ids||ids.length>6||new Set(ids).size!==ids.length||ids.some(id=>!Number.isInteger(id)||!context.choices.some(p=>p.participantId===id)))return {success:false,message:'본선 선수 중 최대 6명을 중복 없이 선택해주세요.'};
  if(context.choices.some(p=>p.locked&&!ids.includes(p.participantId)))return {success:false,message:'결선 평가 기록이 있는 선수는 제외하거나 다른 선수로 교체할 수 없습니다. 기존 기록은 유지됩니다.'};
  const used=new Set(context.choices.filter(p=>ids.includes(p.participantId)&&p.finalNumber).map(p=>p.finalNumber));
  const numbers=new Map();
  ids.forEach(id=>{const previous=context.choices.find(p=>p.participantId===id).finalNumber;let number=previous;if(!number){number=['1','2','3','4','5','6'].find(n=>!used.has(n));used.add(number);}numbers.set(id,number);});
  const stamp=nowIso(), changes=[];
  for(const p of context.participants){
    const number=numbers.get(p.id)||'';
    if(safeStr(p.final_cup_no)===number)continue;
    const extra=parseJson(p.extra_json,{});
    extra.kbcFinalSelectionPrevious={number:p.final_cup_no||'',changedAt:stamp};
    if(number){
      const order=Number(number),slot=kbcTimetableSlot_(kbcTimeOffset_('10:00',(order-1)*13),'1',KBC_MAIN_TIMETABLE_2026_.finalDate,order);
      extra.roundSchedules={...extra.roundSchedules,결선:{...(extra.roundSchedules&&extra.roundSchedules.결선||{}),...slot}};
      extra.kbcFinalQualification={sourceRound:'본선',method:'manual',selectedAt:stamp};
    }
    changes.push({id:p.id,number,extra:JSON.stringify(extra)});
  }
  if(!changes.length)return {success:true,message:'선택한 명단이 이미 반영되어 있습니다.',...(await getKbcFinalistSelection(env,actorArg))};
  const update=env.DB.prepare(`WITH p AS (SELECT value FROM json_each(?)), s AS (SELECT value FROM json_each(?)),
    plan AS (SELECT json_extract(value,'$.id') id,json_extract(value,'$.number') number,json_extract(value,'$.extra') extra FROM json_each(?)),
    safe AS (SELECT 1 WHERE
      (SELECT COUNT(*) FROM participants WHERE competition_code='KBC')=(SELECT COUNT(*) FROM p)
      AND NOT EXISTS(SELECT 1 FROM p LEFT JOIN participants r ON r.id=json_extract(p.value,'$.id') WHERE r.id IS NULL
        OR r.competition_code<>'KBC' OR r.updated_at IS NOT json_extract(p.value,'$.updated_at') OR r.extra_json IS NOT json_extract(p.value,'$.extra_json')
        OR r.main_cup_no IS NOT json_extract(p.value,'$.main_cup_no') OR r.final_cup_no IS NOT json_extract(p.value,'$.final_cup_no'))
      AND (SELECT COUNT(*) FROM scores WHERE competition_code='KBC' AND round='결선')=(SELECT COUNT(*) FROM s)
      AND NOT EXISTS(SELECT 1 FROM s LEFT JOIN scores r ON r.id=json_extract(s.value,'$.id') WHERE r.id IS NULL OR r.competition_code<>'KBC'
        OR r.round<>'결선' OR r.unit IS NOT json_extract(s.value,'$.unit') OR r.mode IS NOT json_extract(s.value,'$.mode')))
    UPDATE participants SET final_cup_no=(SELECT number FROM plan WHERE id=participants.id),extra_json=(SELECT extra FROM plan WHERE id=participants.id),updated_at=?
    WHERE competition_code='KBC' AND id IN(SELECT id FROM plan) AND EXISTS(SELECT 1 FROM safe)`)
    .bind(JSON.stringify(context.participants),JSON.stringify(context.scores),JSON.stringify(changes),stamp);
  // The marker and assignment are committed together. Even a stale selection
  // may only tighten identity checks, never relax them or modify saved scores.
  const results=await env.DB.batch([
    env.DB.prepare("UPDATE competitions SET option_settings=json_set(COALESCE(option_settings,'{}'),'$.kbcFinalSelectionMode','manual'),updated_at=? WHERE code='KBC'").bind(stamp),update
  ]);
  const result=results[1];
  if(Number(result.meta&&result.meta.changes)!==changes.length)return {success:false,stale:true,message:'동시에 변경된 명단 또는 평가가 있습니다. 새로고침 후 다시 선택해주세요.'};
  const fresh=await getKbcFinalistSelection(env,actorArg);
  return {...fresh,message:'결선 '+ids.length+'명 즉시 반영 완료'};
}
async function getKbcFinalistPlan(env, actorArg) {
  const result=await kbcFinalistContext_(env,actorArg);
  const {participants,scores,...publicResult}=result;
  return publicResult;
}
async function assignKbcFinalists(env, payload, actorArg) {
  const context=await kbcFinalistContext_(env,actorArg);
  if(!context.success)return context;
  if(!payload||payload.revision!==context.revision)return {success:false,message:'본선 평가 또는 선수 정보가 변경됐습니다. 진출자 명단을 다시 확인하세요.'};
  if(!context.ready)return {success:false,message:context.message};
  const changes=context.candidates.map(candidate=>{
    const participant=context.participants.find(row=>row.id===candidate.participantId),extra=parseJson(participant.extra_json,{});
    const order=Number(candidate.finalNumber);
    const slot=kbcTimetableSlot_(kbcTimeOffset_('10:00',(order-1)*13),'1',KBC_MAIN_TIMETABLE_2026_.finalDate,order);
    extra.roundSchedules={...extra.roundSchedules,결선:{...(extra.roundSchedules&&extra.roundSchedules.결선||{}),...slot}};
    extra.kbcFinalQualification={sourceRound:'본선',rank:candidate.rank,score:candidate.score,assignedAt:nowIso()};
    return {id:candidate.participantId,number:candidate.finalNumber,extra:JSON.stringify(extra)};
  });
  // One guarded statement: a concurrent score, review or registry edit invalidates
  // the entire assignment. Only final numbers and final schedule metadata change.
  const result=await env.DB.prepare(`WITH p AS (SELECT value FROM json_each(?)), s AS (SELECT value FROM json_each(?)),
    plan AS (SELECT json_extract(value,'$.id') id,json_extract(value,'$.number') number,json_extract(value,'$.extra') extra FROM json_each(?)),
    safe AS (SELECT 1 WHERE
      (SELECT COUNT(*) FROM participants WHERE competition_code='KBC')=(SELECT COUNT(*) FROM p)
      AND NOT EXISTS(SELECT 1 FROM p LEFT JOIN participants r ON r.id=json_extract(p.value,'$.id')
        WHERE r.id IS NULL OR r.updated_at IS NOT json_extract(p.value,'$.updated_at') OR r.extra_json IS NOT json_extract(p.value,'$.extra_json')
        OR r.main_cup_no IS NOT json_extract(p.value,'$.main_cup_no') OR r.final_cup_no IS NOT json_extract(p.value,'$.final_cup_no'))
      AND (SELECT COUNT(*) FROM scores WHERE competition_code='KBC' AND round IN ('본선','결선'))=(SELECT COUNT(*) FROM s)
      AND NOT EXISTS(SELECT 1 FROM s LEFT JOIN scores r ON r.id=json_extract(s.value,'$.id')
        WHERE r.id IS NULL OR r.competition_code<>'KBC' OR r.round IS NOT json_extract(s.value,'$.round') OR r.unit IS NOT json_extract(s.value,'$.unit')
        OR r.payload_json IS NOT json_extract(s.value,'$.payload_json') OR r.total_score IS NOT json_extract(s.value,'$.total_score')
        OR r.review_status IS NOT json_extract(s.value,'$.review_status') OR r.disqualified IS NOT json_extract(s.value,'$.disqualified')))
    UPDATE participants SET final_cup_no=(SELECT number FROM plan WHERE id=participants.id),extra_json=(SELECT extra FROM plan WHERE id=participants.id),updated_at=?
    WHERE competition_code='KBC' AND id IN(SELECT id FROM plan) AND EXISTS(SELECT 1 FROM safe)`)
    .bind(JSON.stringify(context.participants),JSON.stringify(context.scores),JSON.stringify(changes),nowIso()).run();
  if(Number(result.meta&&result.meta.changes)!==6)return {success:false,message:'동시에 변경된 기록이 있습니다. 진출자 명단을 다시 확인하세요.'};
  return {success:true,message:'상위 6명을 6위부터 역순으로 11/14 결선에 배정했습니다. 본선 점수는 이월하지 않습니다.'};
}
async function getRankingDetail(env, competitionCode, unit, round, actorArg, requestedKtccStage='') {
  const code = safeStr(competitionCode).toUpperCase(); const targetUnit = safeStr(unit); const targetRound = rankingRoundScope_(round);
  if (!code || !targetUnit) return { success: false, message: '상세 조회할 대회코드 또는 참가자번호가 없습니다.' };
  if (!targetRound) return { success:false, message:'상세 조회할 예선, 본선 또는 결선을 선택해주세요.' };
  const auth = await requireManageActorForCode_(env, actorArg, code, '순위 상세 조회 권한이 없습니다. 관리자 또는 대회팀장 권한으로 로그인해주세요.');
  if (!auth.ok) return auth.res;
  const scope=ktccStageScope_(code,targetRound,requestedKtccStage);if(scope.error)return scope.error;
  const data = await buildRankingData_(env, code, targetRound,false,scope.stage);
  if(scope.stage&&plannedFinalFormat(data.cfg)==='points')return {success:false,message:'점수 순위 결선은 경기 단계 없이 조회해주세요.'};
  const countableRows = officialScoreItemsForOutput_(code, data.rows.filter(item => shouldCountItemInRanking_(code, item)));
  const rawRows = countableRows.filter(item => itemNumber_(item) === targetUnit && roundName_(item.round || item['라운드'], '') === targetRound);
  const rawRankInfo = data.ranking.find(r => safeStr(r.unit) === targetUnit && (!targetRound || roundName_(r.round) === targetRound)) || null;
  const comparisonRows = code === 'IKRC' ? rawRows.filter(item => item.ikrcRankingExcluded || isHeadRole_(item['역할'] || item.role || item.judgeRole)) : [];
  const rankingRows = code === 'IKRC' ? rawRows.filter(item => !comparisonRows.includes(item)) : rawRows;
  const rows = rankingRows.map(item => redactKcacIdentityForActor_(auth.actor, code, item, data.headers));
  const rankInfo = redactKcacIdentityForActor_(auth.actor, code, rawRankInfo, data.headers);
  if(rankInfo?.seedOnly){
    const results=[seedPublicResult_(rankInfo)];
    return {success:true,compCode:code,compName:data.cfg.name,round:targetRound,unit:targetUnit,unitDisplay:rankInfo.unitDisplay,
      playerNameSummary:rankInfo.playerNameSummary,playerAffiliationSummary:rankInfo.playerAffiliationSummary,
      rows:results,scores:results,rankInfo,rankInfos:[rankInfo],headers:[],comparisonRows:[],totalScore:rankInfo.totalScore,reviewedCount:1,totalCount:1};
  }
  const ikrcSensoryOnly = code === 'IKRC';
  let totalScore = 0, count = 0, reviewedCount = 0, disqualified = false; const reasons = [];
  rows.forEach(item => {
    if (officialReviewCompleted_(code,item)) reviewedCount++;
    const dq = ikrcSensoryOnly ? itemOfficialDq_(item) : !!(item.disqualified || item['실격여부'] === 'Y');
    if (dq) { disqualified = true; if (item['실격사유']) reasons.push(item['실격사유']); }
    if (ikrcSensoryOnly && isHeadRole_(item['역할'] || item.role || item.judgeRole)) return;
    const n = ikrcSensoryOnly ? ikrcSensoryBaseScoreFromItem_(item) : toNumber(item['총점'] ?? item['최종점수'] ?? item.totalScore);
    if (n !== null && !(ikrcSensoryOnly && dq)) { totalScore += n; count++; }
  });
  totalScore = Math.round(totalScore * 100) / 100;
  const rankingTotal = rankInfo && rankInfo.totalScore !== undefined && rankInfo.totalScore !== null ? Number(rankInfo.totalScore) : null;
  const fallbackAverage = count ? Math.round((totalScore / count) * 100) / 100 : 0;
  const displayTotal = Number.isFinite(rankingTotal) ? rankingTotal : (ikrcSensoryOnly ? fallbackAverage : totalScore);
  const displayAvg = ikrcSensoryOnly && rankInfo ? Number(rankInfo.avgScore || 0) : (Number.isFinite(rankingTotal) ? rankingTotal : fallbackAverage);
  return { success: true, compCode: code, compName: data.cfg ? data.cfg.name : (COMPETITION_NAMES[code] || code), ...(code==='KTCC'?{selectedKtccStage:scope.stage}:{}), unitLabel: code === 'KTCC' ? '팀번호' : '참가자번호', unit: targetUnit, unitDisplay: targetUnit, round: targetRound, headers: data.headers, rows, scores: rows, comparisonRows, totalScore: rankInfo && rankInfo.manualRankingOnly ? null : displayTotal, avgScore: rankInfo && rankInfo.manualRankingOnly ? null : displayAvg, rankInfo, rankInfos: rankInfo ? [rankInfo] : [], disqualified: disqualified || (rankInfo && rankInfo.disqualified) || false, disqualificationReason: reasons.join(' / ') || (rankInfo && rankInfo.disqualificationReason) || '', reviewedCount, totalCount: rows.length, playerNameSummary: (rankInfo && (rankInfo.playerNameSummary || rankInfo.nameSummary)) || (rows[0] && rows[0].participantName) || '', playerAffiliationSummary: (rankInfo && rankInfo.playerAffiliationSummary) || (rows[0] && rows[0].participantAffiliation) || '' };
}

async function teamLeadPreviewEnabled_(env){const row=await env.DB.prepare('SELECT setting_value FROM system_settings WHERE setting_key=?').bind('teamlead_debrief_preview_enabled').first();return row?row.setting_value==='true':true;}
async function getTeamLeadPreviewPolicy_(env,actorArg){const actor=await getActor(env,{judgeToken:safeStr(actorArg?.judgeToken)});if(!actor||(!hasAdmin(actor)&&!hasTeamLead(actor)))return {success:false,message:'팀장 또는 관리자 로그인이 필요합니다.'};return {success:true,enabled:await teamLeadPreviewEnabled_(env),canChange:hasAdmin(actor)};}
async function setTeamLeadPreviewPolicy_(env,request,actorArg){
  const actor=await getActor(env,{judgeToken:safeStr(actorArg?.judgeToken)});if(!hasAdmin(actor)||actor?._paperEntry)return {success:false,message:'총관리자만 미리보기 권한을 변경할 수 있습니다.'};
  if(typeof request?.enabled!=='boolean')return {success:false,message:'허용 상태를 다시 선택해주세요.'};
  await env.DB.prepare('INSERT INTO system_settings(setting_key,setting_value,updated_at,updated_by) VALUES(?,?,?,?) ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,updated_at=excluded.updated_at,updated_by=excluded.updated_by').bind('teamlead_debrief_preview_enabled',String(request.enabled),nowIso(),safeStr(actor.name)).run();
  return {success:true,enabled:request.enabled};
}
async function getDebriefPreviewAccess_(env,actorArg){
  const token=safeStr(actorArg&&actorArg.judgeToken);if(!token)return {success:false,message:'팀장 또는 관리자 계정으로 로그인해주세요.'};
  const actor=await getActor(env,{judgeToken:token});
  const codes=actor&&!actor._paperEntry?(hasAdmin(actor)?COMPETITION_CODES:await teamLeadPreviewEnabled_(env)?COMPETITION_CODES.filter(code=>hasManageAccess(actor,code)):[]):[];
  return codes.length?{success:true,actor,codes:codes.filter(c=>c!=='KCAC'||canLinkKcacArtwork_(actor))}:{success:false,message:'미리보기 권한이 닫혀 있거나 담당 대회가 없습니다.'};
}
async function requireAdminPreviewActor_(env, actorArg, code) {
  const actor = await getActor(env, {judgeToken:safeStr(actorArg?.judgeToken)});
  if(code==='KCAC'&&!canLinkKcacArtwork_(actor))return {ok:false,res:{success:false,message:'KCAC 디브리핑은 담당 팀장 또는 시스템 관리자만 미리볼 수 있습니다.'}};
  if (!actor || actor._paperEntry || !(hasAdmin(actor)||(code&&hasManageAccess(actor,code)&&await teamLeadPreviewEnabled_(env)))) {
    return { ok:false, res:{ success:false, message:'해당 대회의 디브리핑 미리보기 권한을 확인해주세요.' } };
  }
  return { ok:true, actor };
}
async function getAdminDebriefPreviewOptions(env, competitionCode, actorArg) {
  const code = safeStr(competitionCode).toUpperCase();
  const auth = await requireAdminPreviewActor_(env, actorArg, code);
  if (!auth.ok) return auth.res;
  if (!code || !COMPETITION_CODES.includes(code)) return { success:false, message:'대회를 선택해주세요.' };
  const data = await buildRankingData_(env, code);
  const publicCountByUnit = new Map();
  for(const item of data.ranking)if(item.seedOnly)publicCountByUnit.set(item.round+'::'+item.unit,1);
  if(code==='MOC')for(const rank of data.ranking)if(rank.manualFinalResult)publicCountByUnit.set(rank.round+'::'+safeStr(rank.unit),1);
  officialScoreItemsForOutput_(code, (data.rows || []).filter(item =>
    shouldCountItemInRanking_(code, item) && (code === 'IKRC' || officialReviewCompleted_(code, item))
  )).forEach(item => {
    const key = roundName_(item.round || item['라운드'], data.cfg && data.cfg.current_round) + '::' + itemNumber_(item);
    publicCountByUnit.set(key, (publicCountByUnit.get(key) || 0) + 1);
  });
  const options = (data.ranking || []).map(item => {
    const key = roundName_(item.round, data.cfg && data.cfg.current_round) + '::' + safeStr(item.unit);
    return Object.assign({}, item, { publicReviewedCount:Number(publicCountByUnit.get(key) || 0) });
  }).filter(item => item.publicReviewedCount > 0).map(item => ({
    unit:safeStr(item.unit),
    unitDisplay:safeStr(item.unitDisplay || item.unit),
    round:roundName_(item.round, data.cfg && data.cfg.current_round),
    name:safeStr(item.playerNameSummary || item.nameSummary),
    affiliation:safeStr(item.playerAffiliationSummary),
    reviewedCount:item.publicReviewedCount,
    totalCount:Number(item.totalCount || 0),
    rank:item.rank,
    totalInRound:Number(item.totalInRound || 0)
  }));
  return {
    success:true,
    compCode:code,
    compName:data.cfg ? data.cfg.name : (COMPETITION_NAMES[code] || code),
    currentRound:data.cfg ? data.cfg.current_round : '',
    options
  };
}
async function getAdminDebriefPreview(env, competitionCode, unit, round, actorArg, phase='') {
  const code = safeStr(competitionCode).toUpperCase();
  const auth = await requireAdminPreviewActor_(env, actorArg, code);
  if (!auth.ok) return auth.res;
  if (!code || !COMPETITION_CODES.includes(code)) return { success:false, message:'대회를 선택해주세요.' };
  const selectedRound = rankingRoundScope_(round);
  if (!debriefTargetKey_(code, selectedRound, unit)) return { success:false, message:'참가자번호와 해당 대회의 라운드를 선택해주세요.' };
  const participants = await findDebriefPreviewOwner_(env, code, selectedRound, unit);
  // Preview and player tabs use exact stored rounds. Main-round evaluations
  // must never be combined with the final just because both are post-prelim.
  const targets = phase
    ? (participants.length ? debriefPhaseTargets_(participants.flatMap(p => participantDebriefTargets_(p, code)), phase)
      : selectedRound === phase ? [{round:selectedRound, unit:safeStr(unit)}] : [])
    : [{round:selectedRound, unit:safeStr(unit)}];
  if (phase && (!COMPETITION_ROUNDS[code].includes(phase) || !targets.length)) return {success:false, message:'선택한 평가 구분의 선수 배정을 확인해주세요.'};
  const bundle = await buildPublicDebriefBundle_(env, code, targets);
  if (bundle.assignmentConflict) return debriefAssignmentConflict_();
  const rankInfo = bundle.rankInfo;
  return {
    success:true,
    isAdminPreview:true,
    competition:code,
    competitionCode:code,
    ...(phase ? {requestedPhase:phase} : {}),
    compName:COMPETITION_NAMES[code] || code,
    playerInfo:{
      name:safeStr((rankInfo && (rankInfo.playerNameSummary || rankInfo.nameSummary)) || unit),
      affiliation:safeStr(rankInfo && rankInfo.playerAffiliationSummary),
      teamName:safeStr(rankInfo && rankInfo.teamNameSummary),
      teamNo:code === 'KTCC' ? safeStr(unit) : '',
      maskedPhone:''
    },
    scores:bundle.scores,
    headers:bundle.headers,
    rankInfos:bundle.rankInfos,
    rankInfo,
    ...(code==='KTCC'?{ktccStageResults:bundle.ktccStageResults||[]}:{}),
    previewUnit:safeStr(unit),
    previewRound:selectedRound,
    availablePhases:debriefAvailablePhases_(participants.flatMap(p => participantDebriefTargets_(p, code))),
    previewContext:{competition:code, round:selectedRound, unit:safeStr(unit)},
    previewDataBasis:bundle.dataBasis,
    dataBasis:bundle.dataBasis
  };
}

async function findDebriefPreviewOwner_(env, code, round, unit) {
  const key = debriefTargetKey_(code, round, unit);
  if (!key) return [];
  const rows = (await env.DB.prepare('SELECT * FROM participants WHERE competition_code=?').bind(code).all()).results || [];
  await setDebriefFormat_(env,code,rows);
  const owners = rows.filter(p => participantDebriefTargets_(p, code).some(t => debriefTargetKey_(code, t.round, t.unit) === key));
  const identities = new Set(owners.map(p => safeStr(p.name) + '::' + normalizePhone(p.phone)));
  // Never join people by their name alone, or infer final numbers from prelims.
  if (identities.size !== 1) return [];
  return rows.filter(p => identities.has(safeStr(p.name) + '::' + normalizePhone(p.phone)));
}
async function getAdminDebriefPhase(env, competitionCode, unit, round, phase, actorArg) {
  const auth = await requireAdminPreviewActor_(env, actorArg, safeStr(competitionCode).toUpperCase());
  if (!auth.ok) return auth.res;
  const code = safeStr(competitionCode).toUpperCase();
  if (!COMPETITION_CODES.includes(code)) return {success:false, message:'대회를 선택해주세요.'};
  const participants = await findDebriefPreviewOwner_(env, code, round, unit);
  if (!participants.length) return {success:false, message:'선수의 라운드별 번호 배정을 확인해주세요.'};
  const result = await buildDebriefPhaseResult_(env, code, participants, phase);
  if (!result.success) return result;
  result.playerInfo.maskedPhone = '';
  return {...result, isAdminPreview:true, previewContext:{competition:code, round:rankingRoundScope_(round), unit:safeStr(unit)}};
}

async function sendOTP(env, name, phone, competitionCode, request = null, requestedPhase = '') {
  name = safeStr(name); phone = normalizePhone(phone); const code = safeStr(competitionCode).toUpperCase();
  if (!name || !phone || !code) return { success: false, message: '대회, 이름, 연락처를 입력해주세요.' };
  const cfg = await env.DB.prepare('SELECT * FROM competitions WHERE code=?').bind(code).first();
  if (!cfg) return { success: false, message: '선택한 대회를 찾을 수 없습니다.' };
  if (!cfg.debriefing && safeStr(env.KCL_BYPASS_DEBRIEF_LOCK).toLowerCase() !== 'true') {
    return { success: false, message: '아직 디브리핑 공개 전입니다. 운영팀의 공개 이후 다시 확인해주세요.' };
  }
  requestedPhase=safeStr(requestedPhase);
  const publishedPhases=debriefPublicationPhases_(cfg);
  if(!publishedPhases.length||(requestedPhase&&!publishedPhases.includes(requestedPhase)))return debriefPhaseClosed_(requestedPhase);
  const phoneLimit = await rateLimit_(env, 'otp-send:' + code + ':' + await sha256Hex_(phone), 5, 10 * 60);
  if (!phoneLimit.ok) return { success: false, message: '인증 요청이 많습니다. 10분 후 다시 시도해주세요.' };
  const ipLimit = await rateLimit_(env, 'otp-send-ip:' + await sha256Hex_(clientIp_(request) || 'unknown'), 30, 10 * 60);
  if (!ipLimit.ok) return { success: false, message: '인증 요청이 많습니다. 잠시 후 다시 시도해주세요.' };
  const pRows = await findDebriefParticipants_(env, code, name, phone);
  if (!pRows.length) return { success: false, message: '등록된 선수 정보를 찾지 못했습니다. 이름과 연락처, 선택한 대회를 확인해주세요.' };
  if(!pRows.some(p=>participantDebriefTargets_(p,code).some(target=>publishedPhases.includes(target.round)&&(!requestedPhase||target.round===requestedPhase))))return {success:false,code:'DEBRIEF_PHASE_UNAVAILABLE',message:'현재 공개된 평가 구분에 배정된 기록이 없습니다. 공개 단계와 참가 정보를 확인해주세요.'};

  // 최근 60초 내 과도한 재요청 방지
  const latest = await env.DB.prepare(`SELECT created_at FROM otps WHERE competition_code=? AND name=? AND phone=? ORDER BY id DESC LIMIT 1`)
    .bind(code, name, phone).first();
  if (latest && Date.now() - Date.parse(latest.created_at) < 60 * 1000 && safeStr(env.KCL_ALLOW_FAST_OTP).toLowerCase() !== 'true') {
    return { success: false, message: '인증번호는 1분 후 다시 요청할 수 있습니다.' };
  }

  const otp = String(Math.floor(100000 + Math.random() * 900000));
  const expires = new Date(Date.now() + 5 * 60 * 1000).toISOString();
  const saved = await env.DB.prepare('INSERT INTO otps (competition_code, name, phone, otp, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(code, name, phone, otp, expires, nowIso()).run();

  const text = smsTemplate_(env, code, otp);
  const smsRes = await sendSms_(env, phone, text, { competition_code: code, recipient_name: name, purpose: 'otp' });
  if (!smsRes.success && !smsRes.devMode) {
    // A definite rejection must not supersede a previously delivered code or
    // trigger its own resend cooldown. Keep uncertain sends: they may arrive.
    const id=saved.meta?.last_row_id;
    if(smsRes.state!=='UNKNOWN'&&Number.isSafeInteger(id))await env.DB.prepare('DELETE FROM otps WHERE id=?').bind(id).run();
    return { success: false, message: smsUserFailure_(smsRes) };
  }

  return {
    success: true,
    message: smsRes.devMode ? '개발 모드 인증번호: ' + otp : '인증번호를 발송했습니다.',
    maskedPhone: maskPhone_(phone),
    provider: smsRes.provider || 'dev',
    devOtp: smsRes.devMode ? otp : undefined
  };
}

function smsTemplate_(env, code, otp) {
  const tpl = safeStr(env.KCL_OTP_SMS_TEMPLATE);
  if (tpl) return tpl.replace(/\{code\}/g, code).replace(/\{otp\}/g, otp);
  return `[KCL] ${code} 디브리핑 인증번호는 ${otp}입니다. 5분 안에 입력해주세요.`;
}
async function sendTestSMS(env, phone, actorArg, request = null) {
  const actor = await getActor(env, actorArg);
  if (!hasAdmin(actor)) return { success: false, message: 'SMS 테스트는 전체 관리자 권한이 필요합니다.' };
  phone = normalizeSmsNumber(phone);
  if (!phone) return { success: false, message: '테스트 받을 휴대폰 번호를 입력해주세요.' };
  const lim = await rateLimit_(env, 'sms-test:' + await sha256Hex_((actor.phone || '') + ':' + phone + ':' + clientIp_(request)), 10, 10 * 60);
  if (!lim.ok) return { success: false, message: 'SMS 테스트 요청이 많습니다. 10분 후 다시 시도해주세요.' };
  const text = `[KCL] SMS 연동 테스트입니다. ${new Date().toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })}`;
  const res = await sendSms_(env, phone, text, { competition_code: 'ALL', recipient_name: actor.name || actor.judgeName || '관리자', purpose: 'test' });
  if (!res.success||res.devMode) return {success:false,message:res.devMode?SMS_DIAGNOSTIC_MESSAGES.CONFIG:('테스트 문자: '+(res.message||SMS_DIAGNOSTIC_MESSAGES.UNCONFIRMED)),reason:res.reason||'CONFIG'};
  return {success:true,message:'SOLAPI가 테스트 문자 요청을 접수했습니다. 실제 휴대폰 수신을 확인해주세요.',provider:res.provider};
}

async function logoutSession(env, actorArg) {
  const rawToken = safeStr(actorArg && actorArg.judgeToken);
  const token=rawToken==='cookie'?safeStr(env.__kclCookieSession):rawToken;
  if (token) await env.DB.prepare("DELETE FROM sessions WHERE token=? AND kind IN ('judge','admin')").bind(token).run();
  if(rawToken==='cookie'||(token&&token===env.__kclCookieSession))env.__kclClearSession=true;
  return {success:true};
}

async function refreshAdminActor(env, actorArg) {
  let actor = await getActor(env, actorArg);
  if (!actor) actor = await actorFromIdentityFallback_(env, actorArg);
  if (!actor) return { success: false, message: '로그인 정보가 없습니다. 다시 로그인해주세요.' };
  // Always return a usable token to the browser after refresh. This prevents
  // /admin/ -> /assessment/?admin=1 transitions from losing admin authority
  // when the stored browser object was hydrated from an older session payload.
  if (!safeStr(actor.judgeToken || '')) {
    actor.judgeToken = await issueSession(env, 'judge', actor, 21600);
  }
  return { success: true, actor };
}

async function getRegistryLiveState(env, competitionCode, actorArg, knownRevision) {
  const actor = await getActor(env, actorArg);
  if (!actor) return { success:false, message:'관리자가 등록한 최신 로그인 정보가 확인되지 않습니다. 다시 로그인해주세요.' };
  const revisionRow = await env.DB.prepare('SELECT setting_value, updated_at FROM system_settings WHERE setting_key=?')
    .bind(REGISTRY_REVISION_SETTING_KEY).first();
  const revision = safeStr(revisionRow && revisionRow.setting_value || '0');
  const code = safeStr(competitionCode).toUpperCase();
  const response = {
    success:true,
    actor,
    revision,
    updatedAt:safeStr(revisionRow && revisionRow.updated_at),
    participantChanged:false
  };
  if (!code || !COMPETITION_CODES.includes(code) || !hasAccess(actor, code)) return response;
  if (safeStr(knownRevision) === revision) return response;
  const assignments = await getParticipantAssignments(env, code, actor);
  if (!assignments || !assignments.success) return Object.assign(response, assignments || {});
  return Object.assign(response, assignments, { actor, revision, participantChanged:true });
}

function isSiteSystemAdmin_(env,actor){
  return !!actor&&!!env.KCL_ADMIN_NAME&&!!env.KCL_ADMIN_PHONE&&
    operatorIdentityKey_(actor.name,actor.phone)===operatorIdentityKey_(env.KCL_ADMIN_NAME,env.KCL_ADMIN_PHONE);
}
async function getJudgeScreenPreview_(env,actorArg){
  const actor=await getActor(env,actorArg);
  if(!hasAdmin(actor)||actor._paperEntry||!isSiteSystemAdmin_(env,actor))
    return {success:false,message:'시스템 관리자만 심사 화면을 미리볼 수 있습니다.'};
  const sensory=['sensory','센서리 심사위원'],technical=['technical','테크니컬 심사위원'];
  const head=['head','헤드 심사위원'],staff=['staff','운영진'];
  const roles=(code,round)=>{
    if(code==='MOB')return [sensory,technical,['sensory-head','센서리 헤드 심사위원'],['technical-head','테크니컬 헤드 심사위원']];
    if(code==='KBC')return [sensory,technical,head];
    if(code==='KCR'||code==='IKRC')return [sensory,head];
    if(code==='KCAC')return round==='결선'?[head,sensory]:[head,['pattern','패턴 심사위원']];
    return [staff];
  };
  const direct=plannedFinalFormat(await readEvaluationCompetition_(env,'MOC'))==='direct';
  return {success:true,competitions:COMPETITION_CODES.map(code=>({code,
    rounds:(code==='MOC'&&direct?['예선','결선']:COMPETITION_ROUNDS[code]).map(round=>({round,roles:roles(code,round).map(([key,label])=>({key,label}))}))
  }))};
}
async function getSiteAppearance_(env,input,actorArg){
  const actor=await getActor(env,actorArg);
  if(!hasAdmin(actor)||actor._paperEntry)return {success:false,message:'전체 관리자 권한이 필요합니다.'};
  const scope=siteCopyScope(input?.target)||'home';
  const canEditCopy=isSiteSystemAdmin_(env,actor)||(input?.target==='home'&&input.inline===true);
  const [icon,copy]=await Promise.all([siteIconSettings(env.DB),canEditCopy?readSiteCopy(env.DB,scope):null]);
  return {success:true,icon,copy,canEditCopy};
}
async function saveSiteAppearance_(env,kind,input,actorArg){
  const actor=await getActor(env,actorArg);
  if(!hasAdmin(actor)||actor._paperEntry)return {success:false,message:'전체 관리자 권한이 필요합니다.'};
  const inlineHome=input?.target==='home'&&input.inline===true;
  if(kind==='copy'&&!inlineHome&&!isSiteSystemAdmin_(env,actor))return {success:false,message:'안내 문구는 시스템 관리자만 수정할 수 있습니다.'};
  const name=safeStr(actor.name);
  const result=await (kind==='copy'?changeSiteCopy:changeSiteIcon)(env.DB,input,name);
  if(result.success)await logSecurityEvent_(env,kind==='copy'?'SITE_COPY_CHANGED':'SITE_ICON_CHANGED',name,kind==='copy'?siteCopyScope(input.target):'favicon','SUCCESS',kind==='copy'?'공개 안내 문구 변경':input.remove?'사용자 지정 아이콘 삭제':'탭 아이콘 변경');
  return result;
}

async function getSystemStatus(env, actorArg) {
  let actor = await getActor(env, actorArg);
  if (!actor) actor = await actorFromIdentityFallback_(env, actorArg);
  if (!hasManageAccess(actor, 'KBC') && !hasAdmin(actor)) return { success: false, message: '관리 권한이 필요합니다.' };
  const settings=smsSettings(env);
  return {
    success: true,
    version: '1.0ver-security-stage29-option-a-report-final',
    pdfMode: 'browser-print',
    smsProvider: settings.provider||'dev',
    smsReady: settings.ready,
    smsFromMasked: settings.from ? maskPhone_(settings.from) : '',
    canCheckSms:hasAdmin(actor),
    note:settings.ready?'설정이 저장되어 있습니다. SOLAPI 연결과 실제 수신 여부는 별도로 확인합니다.':SMS_DIAGNOSTIC_MESSAGES.CONFIG
  };
}
const SMS_DIAGNOSTIC_CHANNELS_=Object.freeze({'operator-account-otp':'아이디·비밀번호 찾기','otp':'선수 디브리핑','class-login-otp':'KCR 이론시험','mfa-otp':'운영 로그인 2단계 인증','test':'운영센터 테스트'});
function smsDiagnosticLog_(row){
  const accepted=row.status==='SENT',reason=accepted?'':row.status==='DEV'?'DEV':Object.hasOwn(SMS_DIAGNOSTIC_MESSAGES,safeStr(row.reason))?row.reason:'LEGACY';
  return {accepted,at:row.created_at,reason,message:accepted?'SOLAPI 접수 확인 · 실제 수신은 별도 확인':SMS_DIAGNOSTIC_MESSAGES[reason],httpStatus:Number.isInteger(row.http_status)&&row.http_status>=100&&row.http_status<=599?row.http_status:null};
}
async function getSmsDiagnostics_(env,actorArg){
  const actor=await getActor(env,actorArg);
  if(!hasAdmin(actor)||actor._paperEntry)return {success:false,message:'전체 관리자만 문자 연결을 점검할 수 있습니다.'};
  if(!memoryRateLimit_('sms-diagnostics:'+await mfaPrincipal_(actor),4,60).ok)return {success:false,message:'연결을 너무 자주 점검했습니다. 1분 후 다시 시도해주세요.'};
  const [checks,log]=await Promise.all([
    inspectSolapiConnection(env),
    env.DB.prepare(`WITH recent AS (
      SELECT id,status,purpose,created_at,CASE WHEN json_valid(response_json) THEN json_extract(response_json,'$.reason') END AS reason,
        CASE WHEN json_valid(response_json) THEN json_extract(response_json,'$.httpStatus') END AS http_status,
        ROW_NUMBER() OVER (PARTITION BY purpose ORDER BY id DESC) AS latest
      FROM sms_logs WHERE id>(SELECT coalesce(max(id),0)-256 FROM sms_logs) AND created_at>=?
        AND purpose IN (SELECT value FROM json_each(?))
    ) SELECT status,purpose,created_at,reason,http_status FROM recent WHERE latest=1 ORDER BY id DESC`)
      .bind(new Date(Date.now()-86400000).toISOString(),JSON.stringify(Object.keys(SMS_DIAGNOSTIC_CHANNELS_))).all()
  ]);
  const rows=log.results||[],byPurpose=new Map(rows.map(row=>[row.purpose,smsDiagnosticLog_(row)]));
  return {success:true,checks:{sender:checks.sender,balance:checks.balance},responses:checks.responses,senderMessage:checks.sender==='ACTIVE'?'등록한 발신번호가 SOLAPI에서 활성 상태입니다.':SMS_DIAGNOSTIC_MESSAGES[checks.sender],balanceMessage:checks.balance==='BALANCE_PRESENT'?'잔액이 확인됩니다. 발송 한도와 실제 수신은 별도입니다.':SMS_DIAGNOSTIC_MESSAGES[checks.balance],last:rows.length?smsDiagnosticLog_(rows[0]):null,
    channels:Object.entries(SMS_DIAGNOSTIC_CHANNELS_).map(([purpose,label])=>({purpose,label,last:byPurpose.get(purpose)||null}))};
}
function smsUserFailure_(sent){
  if(sent?.reason==='RECIPIENT')return '문자를 받을 등록 휴대폰 번호를 확인해주세요.';
  if(sent?.state==='UNKNOWN')return '문자 접수 여부를 확인하지 못했습니다. 잠시 후 다시 시도하거나 운영팀에 문의해주세요.';
  return '인증 문자가 접수되지 않았습니다. 잠시 후 다시 시도하거나 운영팀에 문의해주세요.';
}
async function sendSms_(env, to, text, meta = {}) {
  const provider = smsSettings(env).provider;
  const phone = normalizeSmsNumber(to);
  if (!provider) {
    await logSms_(env, { provider: 'dev', phone, text, status: 'DEV', response: { devMode: true }, ...meta });
    return { success: true, devMode: true, provider: 'dev' };
  }
  if (provider !== 'solapi') {
    await logSms_(env, { provider, phone, text, status: 'UNSUPPORTED', reason: 'CONFIG', ...meta });
    return {success:false,provider,state:'NOT_SENT',reason:'CONFIG',message:SMS_DIAGNOSTIC_MESSAGES.CONFIG};
  }
  const res=await submitSolapiMessage(env,phone,text);
  await logSms_(env,{provider,phone,text,status:res.success?'SENT':res.state==='UNKNOWN'?'UNKNOWN':res.state==='NOT_SENT'?'NOT_SENT':'FAILED',reason:res.reason,httpStatus:res.httpStatus,...meta});
  return res;
}
async function logSms_(env, data) {
  try {
    const isOtp=/otp/i.test(safeStr(data.purpose||'otp'));
    const message=isOtp?'[인증번호 내용 비공개]':safeStr(data.text);
    const response={redacted:true,status:safeStr(data.status),reason:Object.hasOwn(SMS_DIAGNOSTIC_MESSAGES,data.reason)?data.reason:null,httpStatus:Number.isInteger(data.httpStatus)?data.httpStatus:null};
    await env.DB.prepare(`INSERT INTO sms_logs (provider, competition_code, recipient_name, phone, purpose, status, message, response_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(
        safeStr(data.provider), safeStr(data.competition_code), safeStr(data.recipient_name), normalizePhone(data.phone), safeStr(data.purpose || 'otp'),
        safeStr(data.status), message, JSON.stringify(response), nowIso()
      ).run();
  } catch (e) {}
}
async function sha256Hex_(text) {
  const enc = new TextEncoder();
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(String(text || '')));
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
}
async function rateLimit_(env, key, limit, windowSeconds) {
  try {
    const now = Date.now();
    const nowText = new Date(now).toISOString();
    const resetAt = new Date(now + windowSeconds * 1000).toISOString();
    const row = await env.DB.prepare('SELECT key, count, reset_at FROM rate_limits WHERE key=?').bind(key).first();
    if (!row || Date.parse(row.reset_at) <= now) {
      await env.DB.prepare('INSERT OR REPLACE INTO rate_limits (key, count, reset_at, updated_at) VALUES (?, 1, ?, ?)').bind(key, resetAt, nowText).run();
      return { ok: true, remaining: Math.max(0, limit - 1) };
    }
    const count = Number(row.count || 0);
    if (count >= limit) return { ok: false, remaining: 0, resetAt: row.reset_at };
    await env.DB.prepare('UPDATE rate_limits SET count=?, updated_at=? WHERE key=?').bind(count + 1, nowText, key).run();
    return { ok: true, remaining: Math.max(0, limit - count - 1) };
  } catch (_) {
    return { ok: true, remaining: limit };
  }
}
function maskPhone_(phone) { phone = normalizePhone(phone); return phone.length >= 7 ? phone.slice(0,3) + '-****-' + phone.slice(-4) : phone; }
async function setDebriefFormat_(env,code,rows,cfg=null){
  if(code!=='IKRC'||plannedFinalFormat(cfg||await readEvaluationCompetition_(env,code))!=='seed')return;
  for(const p of rows)p.seedOnly=true;
}
async function findDebriefParticipants_(env, code, name, phone) {
  const result = await env.DB.prepare('SELECT * FROM participants WHERE competition_code=? AND phone=? ORDER BY id').bind(code, phone).all();
  await setDebriefFormat_(env,code,result.results||[]);
  return (result.results || []).filter(p => {
    if (safeStr(p.name) === name) return true;
    if (code !== 'KTCC') return false;
    // Team members may use the registered team contact, but arbitrary metadata
    // and partial names are not proof that somebody belongs to this team.
    return safeStr(p.team_name) === name || ktccMemberNames_(parseJson(p.extra_json, {}), p.affiliation).includes(name);
  });
}
function participantDebriefTargets_(p, code) {
  if(code==='IKRC'&&p.seedOnly){
    const targets=ikrcParticipantBlindTargets_(p).filter(t=>t.round!=='결선');
    if(ikrcParticipantsForRound_([p],'결선').length)targets.push({round:'결선',unit:ikrcSeedUnit_(p)});
    return targets;
  }
  if (code === 'IKRC') return ikrcParticipantBlindTargets_(p);
  return (COMPETITION_ROUNDS[code] || []).map(round => ({
    round,
    unit:round === '예선' ? firstNonEmpty([p.prelim_cup_no, p.cup_no, p.sample_no, code === 'KTCC' ? p.team_no : '', p.unique_no])
      : safeStr(round === '본선' ? p.main_cup_no : p.final_cup_no)
  })).filter(target => target.unit);
}
function debriefAvailablePhases_(targets) {
  return ['예선','본선','결선'].filter(phase => debriefPhaseTargets_(targets, phase).length > 0);
}
function debriefPhaseTargets_(targets, phase) {
  return targets.filter(t => ['예선','본선','결선'].includes(phase) && t.round === phase);
}
async function buildDebriefPhaseResult_(env, code, participants, phase, publicationConfig=null) {
  phase = safeStr(phase);
  const published=publicationConfig?debriefPublicationPhases_(publicationConfig):null;
  if(published&&!published.includes(phase))return debriefPhaseClosed_(phase);
  const targets = participants.flatMap(p => participantDebriefTargets_(p, code)).filter(target=>!published||published.includes(target.round));
  const availablePhases = debriefAvailablePhases_(targets);
  if (!COMPETITION_ROUNDS[code].includes(phase) || !availablePhases.includes(phase)) {
    return {success:false, code:'DEBRIEF_PHASE_UNAVAILABLE', message:'이 선수에게 배정된 평가 구분이 아닙니다.'};
  }
  const selectedTargets = debriefPhaseTargets_(targets, phase);
  const bundle = await buildPublicDebriefBundle_(env, code, selectedTargets);
  if (bundle.assignmentConflict) return debriefAssignmentConflict_();
  const p = participants[0];
  return {
    success:true, competition:code, competitionCode:code, requestedPhase:phase, availablePhases,
    playerInfo:{name:p.name, affiliation:p.affiliation || '', teamName:p.team_name || '', teamNo:p.team_no || '',
      maskedPhone:maskPhone_(p.phone), identifiers:[...new Set(selectedTargets.map(t => t.unit))]},
    ...bundle
  };
}
async function getDebriefPhase(env, token, phase) {
  token = safeStr(token);
  if (!token) return {success:false, message:'선수 인증이 필요합니다.'};
  const session = await env.DB.prepare("SELECT payload_json FROM sessions WHERE token=? AND kind='debrief' AND expires_at > ?")
    .bind(token, nowIso()).first();
  if (!session) return {success:false, message:'인증 시간이 만료되었습니다. 다시 인증해주세요.'};
  const identity = parseJson(session.payload_json, {});
  const code = safeStr(identity.competition).toUpperCase();
  if (!COMPETITION_CODES.includes(code) || !safeStr(identity.name) || !normalizePhone(identity.phone)) return {success:false, message:'선수 인증을 다시 진행해주세요.'};
  const cfg = await env.DB.prepare('SELECT * FROM competitions WHERE code=?').bind(code).first();
  if (!cfg || (!cfg.debriefing && safeStr(env.KCL_BYPASS_DEBRIEF_LOCK).toLowerCase() !== 'true')) {
    return {success:false, message:'아직 디브리핑 공개 전입니다. 운영팀의 공개 이후 다시 확인해주세요.'};
  }
  // Resolve assignments again on each deliberate switch. A saved token is not
  // permission to read a number that has since been assigned to another person.
  const participants = await findDebriefParticipants_(env, code, safeStr(identity.name), normalizePhone(identity.phone));
  if (!participants.length) return {success:false, message:'등록된 선수 정보를 찾지 못했습니다.'};
  const result = await buildDebriefPhaseResult_(env, code, participants, phase, cfg);
  return result.success ? {...result, debriefToken:token} : result;
}
function debriefTargetKey_(code, round, unit) {
  const selectedRound = rankingRoundScope_(round);
  const number = code === 'IKRC' ? participantKey_(unit) : (['KBC','KCAC'].includes(code) ? normalizeKcacParticipantUnit_(unit) : safeStr(unit));
  return selectedRound && (COMPETITION_ROUNDS[code] || []).includes(selectedRound) && number ? code + '::' + selectedRound + '::' + number : '';
}
function debriefAssignmentConflict_() {
  return {success:false, code:'DEBRIEF_ASSIGNMENT_CONFLICT', message:'동일 라운드의 참가번호가 여러 선수에게 연결되어 있습니다. 운영팀에 번호 배정 확인을 요청해주세요.'};
}
function privateDebriefMetadata_(key){
  const compact=String(key||'').replace(/[\s_-]/g,'');
  // Comment controls are stored for judging/review, not as entrant feedback.
  // Remove by field name, never by words in an authored evaluation comment.
  return /^(?:payload|paperEntryAudit|managerPaperFinal|_paperEntry|submittedAt|submitted_at|timestamp|created_?at|updated_?at|enteredBy|enteredByIdentity|enteredAt|operatorIdentityKey|judgeIdentityKey|judgePhone|operatorPhone|officialResultEffectiveAt|officialResultSource|officialResultReason)$/i.test(key)
    || /제출(?:시간|일시|일자|일)|평가(?:날짜|일자|일시|일$)|입력(?:자|일시|일자)|대리입력|대신입력/.test(key)
    || /자동생성상태|(?:코멘트|comment)(?:자동생성|자동|AI)?(?:사용여부|사용상태|생성여부|생성방식|작성방식|생성상태|설정|state|enabled|edited|touched|mode|source|method|meta(?:data)?)$/i.test(compact);
}
function publicDebriefScore_(item, headers=[]) {
  // The rendered row already contains its scores, tags, comments and media.
  // Raw batch payloads may also contain other entrants and are not public data.
  const clean=input=>Array.isArray(input)?input.map(clean):input&&typeof input==='object'?Object.fromEntries(Object.entries(input).filter(([key])=>!privateDebriefMetadata_(key)).map(([key,value])=>[key,clean(value)])):input;
  const publicItem=clean(item);
  if(item.competitionCode==='KCAC'&&item.payload?.kcac27){
    const {seat,scores,groups,gross,team,tags,comment}=item.payload.kcac27;
    return {competitionCode:'KCAC',round:item.round,unit:item.unit,scoreRowId:item.scoreRowId,
      '라운드':item.round,'참가자번호':item.unit,'총점':gross,totalScore:gross,'종합코멘트':comment,
      kcac27:{seat,scores,groups,gross,team,tags,comment}};
  }
  if(Array.isArray(headers))headers.forEach((header,index)=>{if(privateDebriefMetadata_(header)){delete publicItem['_col'+index];if(Array.isArray(publicItem.values))publicItem.values[index]='';}});
  if(safeStr(item.competitionCode||item['대회코드']).toUpperCase()==='KCAC'&&roundName_(item.round||item['라운드'],'')==='결선'){
    // Expose the same gross component used by ranking, without changing the
    // submitted total or subtracting the event-wide time penalty per judge.
    delete publicItem.kcacGrossScore;
    const direct=firstNumberFromKeys_(item,['소계','Subtotal']);
    const gross=direct!==null?direct:kcacSubtotalFromRaw_(item);
    if(gross!==null&&Number.isFinite(Number(gross))&&Number(gross)>=0)publicItem.kcacGrossScore=Number(gross);
  }
  return publicItem;
}
async function buildPublicDebriefBundle_(env, code, targets) {
  const targetKeys = new Set((targets || []).map(target => debriefTargetKey_(code, target.round, target.unit)).filter(Boolean));
  const empty = { scores:[], headers:[], rankInfos:[], rankInfo:null, dataBasis:'제출된 공식평가 및 검수 수정본' };
  if (!targetKeys.size) return empty;
  const data = await buildRankingData_(env, code);
  const owners = new Map();
  await setDebriefFormat_(env,code,data.participantRows||[],data.cfg);
  for (const p of data.participantRows || []) for (const t of participantDebriefTargets_(p, code)) {
    const key = debriefTargetKey_(code, t.round, t.unit);
    if (!targetKeys.has(key)) continue;
    if (!owners.has(key)) owners.set(key, new Set());
    owners.get(key).add(safeStr(p.name) + '::' + normalizePhone(p.phone));
  }
  if ([...owners.values()].some(values => values.size > 1)) return {...empty, assignmentConflict:true};
  // Keep the IKRC panel/seed/average rules with the same exact target guard.
  if (code === 'IKRC') {
    const bundle = await buildIkrcPublicDebriefBundle_(env, targets, data);
    const rankInfos=bundle.rankInfos.map(item=>publicDebriefScore_(item));
    return {...bundle,headers:bundle.headers.map(h=>privateDebriefMetadata_(h)?'':h),scores:bundle.scores.map(item=>publicDebriefScore_(item,bundle.headers)),rankInfos,rankInfo:rankInfos[0]||null};
  }
  const matches = item => targetKeys.has(debriefTargetKey_(code, item.round || item['라운드'], itemNumber_(item)));
  const scores = officialScoreItemsForOutput_(code, data.rows.filter(item =>
    !(code==='KCAC'&&item.payload?.kcac27&&!data.ranking.some(r=>r.round===item.round&&r.unit===item.unit&&r.kcac27))&&
    matches(item) && shouldCountItemInRanking_(code, item) && officialReviewCompleted_(code, item)
  ));
  const publicKeys = new Set(scores.map(item => debriefTargetKey_(code, item.round || item['라운드'], itemNumber_(item))));
  if(code==='MOC')for(const rank of data.ranking)if(rank.manualFinalResult&&targetKeys.has(debriefTargetKey_(code,rank.round,rank.unit)))publicKeys.add(debriefTargetKey_(code,rank.round,rank.unit));
  const rankInfos = data.ranking.filter(rank => publicKeys.has(debriefTargetKey_(code, rank.round, rank.unit))).map(item=>publicDebriefScore_(item));
  return { ...empty, scores:scores.map(item=>publicDebriefScore_(item,data.headers)), headers:data.headers.map(h=>privateDebriefMetadata_(h)?'':h), rankInfos, rankInfo:rankInfos[0] || null,
    ...(code==='KTCC'?{ktccStageResults:data.ktccStageResults.filter(item=>publicKeys.has(debriefTargetKey_(code,item.round,item.unit))).map(item=>publicDebriefScore_(item))}:{}) };
}
function ikrcParticipantBlindTargets_(participant) {
  const p = participant || {};
  const extra = parseJson(p.extra_json, {});
  const targets = [];
  const seen = new Set();
  const add = (round, unit) => {
    const normalizedRound = roundName_(round, '');
    const normalizedUnit = safeStr(unit).replace(/\s+/g, '').toUpperCase();
    if (!normalizedRound || !normalizedUnit) return;
    const key = normalizedRound + '::' + normalizedUnit;
    if (seen.has(key)) return;
    seen.add(key);
    targets.push({ round:normalizedRound, unit:normalizedUnit, key });
  };
  [extra.ikrcBlindAssignments, extra.IKRCBlindAssignments, extra.ikrc_blind_assignments].forEach(map => {
    if (!map || typeof map !== 'object' || Array.isArray(map)) return;
    Object.keys(map).forEach(round => add(round, map[round]));
  });
  [
    ['예선', extra['예선블라인드코드'] || extra['예선 블라인드코드']],
    ['본선', extra['본선블라인드코드'] || extra['본선 블라인드코드']],
    ['결선', extra['결선블라인드코드'] || extra['결선 블라인드코드']]
  ].forEach(entry => add(entry[0], entry[1]));
  return targets;
}
function ikrcDebriefTargetKey_(round, unit, fallbackRound='예선') {
  const normalizedRound = roundName_(round, fallbackRound);
  const normalizedUnit = safeStr(unit).replace(/\s+/g, '').toUpperCase();
  return normalizedRound && normalizedUnit ? (normalizedRound + '::' + normalizedUnit) : '';
}
async function buildIkrcPublicDebriefBundle_(env, blindTargets, rankingData=null) {
  const targets = Array.isArray(blindTargets) ? blindTargets : [];
  const data = rankingData || await buildRankingData_(env, 'IKRC');
  const fallbackRound = data.cfg && data.cfg.current_round || '예선';
  const targetKeys = new Set(targets.map(target => ikrcDebriefTargetKey_(target && target.round, target && target.unit, fallbackRound)).filter(Boolean));
  const matchesTarget = item => targetKeys.has(ikrcDebriefTargetKey_(item && (item.round || item['라운드']), itemNumber_(item), fallbackRound));
  const scores = officialScoreItemsForOutput_('IKRC', (data.rows || []).filter(item => shouldCountItemInRanking_('IKRC', item) && matchesTarget(item)));
  const rankInfos = (data.ranking || []).filter(matchesTarget).map(rank => {
    if(rank.seedOnly){scores.push(seedPublicResult_(rank));return rank;}
    const key = ikrcDebriefTargetKey_(rank.round, rank.unit, fallbackRound);
    const roundScores = scores.filter(item => ikrcDebriefTargetKey_(item.round || item['라운드'], itemNumber_(item), fallbackRound) === key);
    const averageRows=roundScores.filter(item=>!item.ikrcRankingExcluded&&!isHeadRole_(item['역할']||item.role||item.judgeRole)&&!itemOfficialDq_(item));
    const totals = averageRows.map(item => toNumber(item['총점'] ?? item['최종점수'] ?? item.totalScore)).filter(value => value !== null && Number.isFinite(Number(value))).map(Number);
    const totalSum = roundScoreValue_(totals.reduce((sum, value) => sum + value, 0), 2);
    const exactAverage = totals.length ? Math.round((totalSum / totals.length) * 100 + 1e-8) / 100 : 0;
    const headCount = roundScores.filter(item => isHeadRole_(item['역할'] || item.role || item.judgeRole)).length;
    return Object.assign({}, rank, {
      avgScore:roundName_(rank.round,'')==='결선'?rank.avgScore:exactAverage,
      judgeCount:roundScores.length,
      headCount,
      sensoryCount:averageRows.length,
      displayedScoreSum:totalSum,
      displayedScoreCount:totals.length,
      averageFormula:totalSum + ' / ' + totals.length,
      publicDataBasis:'센서리 평가표 총점 합계 ÷ 센서리 수 · 헤드 비교용'
    });
  });
  return {
    scores,
    headers:data.headers || [],
    rankInfos,
    rankInfo:rankInfos[0] || null,
    dataBasis:rankInfos.some(item=>item.seedOnly)?'결선 · Seed to Cup 점수':'IKRC 라운드별 블라인드코드 공식 제출 · 화면 표시 평가표 기준 평균',
    targetKeys:Array.from(targetKeys)
  };
}
async function verifyOTP(env, name, phone, competitionCode, otp, request = null, requestedPhase = '') {
  name = safeStr(name); phone = normalizePhone(phone); const code = safeStr(competitionCode).toUpperCase();
  requestedPhase = safeStr(requestedPhase);
  if (requestedPhase && !(COMPETITION_ROUNDS[code] || []).includes(requestedPhase)) return {success:false, message:'해당 대회의 평가 구분을 선택해주세요.'};
  const verifyLimit = await rateLimit_(env, 'otp-verify:' + code + ':' + await sha256Hex_(phone), 10, 10 * 60);
  if (!verifyLimit.ok) return { success: false, message: '인증번호 확인 시도가 많습니다. 10분 후 다시 시도해주세요.' };
  const cfg = await env.DB.prepare('SELECT * FROM competitions WHERE code=?').bind(code).first();
  if (!cfg) return { success: false, message: '선택한 대회를 찾을 수 없습니다.' };
  if (!cfg.debriefing && safeStr(env.KCL_BYPASS_DEBRIEF_LOCK).toLowerCase() !== 'true') {
    return { success: false, message: '아직 디브리핑 공개 전입니다. 운영팀의 공개 이후 다시 확인해주세요.' };
  }
  const publishedPhases=debriefPublicationPhases_(cfg);
  if(!publishedPhases.length||(requestedPhase&&!publishedPhases.includes(requestedPhase)))return debriefPhaseClosed_(requestedPhase);
  const row=await env.DB.prepare('SELECT id,otp,used_at,expires_at FROM otps WHERE competition_code=? AND name=? AND phone=? ORDER BY id DESC LIMIT 1')
    .bind(code,name,phone).first();
  if(!row||row.used_at||row.expires_at<=nowIso())return {success:false,message:'유효한 인증번호가 없습니다.'};
  if(!timingSafeEqual_(safeStr(row.otp),safeStr(otp)))return {success:false,message:'인증번호가 일치하지 않습니다.'};
  const participants = await findDebriefParticipants_(env, code, name, phone);
  if (!participants.length) return { success: false, message: '등록된 선수 정보를 찾지 못했습니다.' };
  // Keep each original round and participant number together. Selecting final
  // must not fetch main-round cards, even for the same registered participant.
  const allTargets = participants.flatMap(p => participantDebriefTargets_(p, code)).filter(target=>publishedPhases.includes(target.round));
  const confirmedAt=nowIso();
  const consumed=await env.DB.prepare('UPDATE otps SET used_at=? WHERE id=? AND used_at IS NULL AND expires_at>? AND NOT EXISTS (SELECT 1 FROM otps newer WHERE newer.competition_code=? AND newer.name=? AND newer.phone=? AND newer.id>?)')
    .bind(confirmedAt,row.id,confirmedAt,code,name,phone,row.id).run();
  if(!Number(consumed.meta?.changes))return {success:false,message:'이미 사용됐거나 만료된 인증번호입니다. 새 인증번호를 요청해주세요.'};
  const availablePhases = debriefAvailablePhases_(allTargets);
  const targets = requestedPhase ? debriefPhaseTargets_(allTargets, requestedPhase) : allTargets;
  const ids = [...new Set(targets.map(target => target.unit))];
  const publicBundle = await buildPublicDebriefBundle_(env, code, targets);
  if (publicBundle.assignmentConflict) return debriefAssignmentConflict_();
  const {headers, scores:scoreItems, rankInfos} = publicBundle;
  const p0 = participants[0];
  const info = {
    name: p0.name || name,
    teamName: p0.team_name || '',
    teamNo: p0.team_no || '',
    affiliation: p0.affiliation || '',
    phone, maskedPhone: maskPhone_(phone),
    identifiers: ids
  };
  const token = await issueSession(env, 'debrief', { competition: code, name, phone, identifiers: ids }, 3600);
  return { success: true, requestedPhase, availablePhases, competition: code, competitionCode: code, playerInfo: info, name, phone, maskedPhone: maskPhone_(phone), scores: scoreItems, headers, rankInfos, rankInfo: rankInfos[0] || null, ...(code==='KTCC'?{ktccStageResults:publicBundle.ktccStageResults||[]}:{}), debriefToken: token, dataBasis:code === 'IKRC' ? 'IKRC 라운드별 블라인드코드 공식 제출 · 화면 표시 평가표 기준 평균' : '제출된 공식평가 및 검수 수정본' };
}

function _num(v) {
  const n = Number(String(v ?? '').replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) ? n : 0;
}
function _avg(list) {
  const nums = (list || []).map(_num).filter(n => n > 0);
  return nums.length ? nums.reduce((a,b)=>a+b,0) / nums.length : 0;
}
function _fmt(n) {
  n = _num(n);
  return n ? (Math.round(n * 10) / 10).toFixed(1).replace(/\.0$/,'') : '-';
}
function _intensityText_(value) {
  const labels = { 1:'매우 약함', 2:'약함', 3:'약간 약함', 4:'중간', 5:'약간 강함', 6:'강함', 7:'매우 강함' };
  return labels[parseInt(value, 10)] || '-';
}
function _tags(arr) {
  return Array.isArray(arr) ? arr.map(safeStr).filter(Boolean) : [];
}
function _joinTags(arr, fallback='') {
  const t = _tags(arr, 4);
  return t.length ? t.join(', ') : fallback;
}
function _tone5(v) {
  v=_num(v);
  if (v>=4.6) return '매우 선명하고 완성도 높은';
  if (v>=4.1) return '뚜렷하고 안정적인';
  if (v>=3.5) return '안정적인';
  if (v>=3.0) return '기준을 충족하는';
  if (v>=2.0) return '보완 여지가 있는';
  return '개선이 필요한';
}
function _tone7(v) {
  v=_num(v);
  if (v>=5.8) return '매우 완성도 높은';
  if (v>=5.0) return '완성도 높은';
  if (v>=4.0) return '안정적인';
  if (v>=3.0) return '기준을 충족하는';
  if (v>=2.0) return '보완 여지가 있는';
  return '개선이 필요한';
}

function _result(comments) {
  return { success: true, comments: (comments || []).filter(Boolean).slice(0,2) };
}
function _commentVariationKey_(payload, code) {
  payload = payload || {};
  return [
    code || '', payload.variationSeed || '', payload.judgeName || '', payload.sampleNo || payload.cupNo || payload.participantNo || payload.label || '',
    payload.totalScore || payload.subtotal || '', JSON.stringify(payload.scores || payload.tags || {})
  ].map(safeStr).join('|');
}
function _commentHash_(value) {
  const text = safeStr(value);
  let hash = 2166136261;
  for (let i=0;i<text.length;i++) { hash ^= text.charCodeAt(i); hash = Math.imul(hash, 16777619); }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return hash >>> 0;
}
function _scoreItems(list) {
  return (list || []).filter(x => x && _num(x.score) > 0);
}
function _lowHighScore(items) {
  const valid = _scoreItems(items).slice().sort((a,b) => _num(b.score) - _num(a.score));
  return { high: valid[0] || null, low: valid[valid.length - 1] || null };
}
function _joinWithComma(list, fallback='') {
  const arr = (list || []).map(v => safeStr(v)).filter(Boolean);
  return arr.length ? arr.join(', ') : fallback;
}
function _cleanTagText_(v) {
  let s = safeStr(v);
  if (!s) return '';
  if (s.includes('>')) s = s.split('>').pop().trim();
  return s
    .replace(/채소같은/g, '채소 같은')
    .replace(/과일같은/g, '과일 같은')
    .replace(/꽃같은/g, '꽃 같은')
    .replace(/발효된/g, '발효 계열')
    .replace(/\bfermented\b/ig, '발효 계열')
    .replace(/\bvegetal\b/ig, '채소 같은')
    .replace(/\bfloral\b/ig, '플로럴')
    .replace(/\bcitrus\b/ig, '시트러스')
    .replace(/\bsyrupy\b/ig, '시러피한')
    .replace(/\bclean\b/ig, '클린')
    .replace(/\bbright\b/ig, '밝은')
    .replace(/\bheavy\b/ig, '무게감 있는')
    .replace(/\blight\b/ig, '가벼운')
    .replace(/\s+/g, ' ')
    .trim();
}
function _tagList_(tags, key) {
  const raw = tags && tags[key];
  const arr = Array.isArray(raw) ? raw : (raw ? String(raw).split(/[,;\n]/) : []);
  return arr.map(_cleanTagText_).filter(Boolean);
}
function _tagPhrase_(tags, key, fallback) {
  return _joinWithComma(_tagList_(tags, key, 3), fallback);
}
function _flatTagList_(obj) {
  const out = [];
  function add(v) {
    const s = _cleanTagText_(v);
    if (s && !out.includes(s)) out.push(s);
  }
  function walk(x) {
    if (!x) return;
    if (Array.isArray(x)) return x.forEach(add);
    if (typeof x === 'object') return Object.keys(x).forEach(k => walk(x[k]));
    String(x).split(/[,;\n]/).forEach(add);
  }
  walk(obj);
  return out;
}
function _tagSummary_(tags, fallback) {
  return _joinWithComma(_flatTagList_(tags, 5), fallback);
}
function _toneByScore_(v, max=5) {
  v = _num(v);
  const ratio = max ? v / max : 0;
  if (ratio >= .88) return '매우 선명하고 완성도 높은';
  if (ratio >= .76) return '뚜렷하고 안정적인';
  if (ratio >= .64) return '안정적인';
  if (ratio >= .52) return '기준을 충족하는';
  if (ratio >= .38) return '보완 여지가 있는';
  return '개선이 필요한';
}
function _briefComments(text) {
  return safeStr(text).split(/\s*\/\s*/).map(safeStr).filter(Boolean);
}
function _areaKorean_(name) {
  const s = safeStr(name);
  if (/Aftertaste/i.test(s)) return '애프터테이스트';
  if (/Acidity/i.test(s)) return '산미';
  if (/Body|Mouthfeel/i.test(s)) return /Mouthfeel/i.test(s) ? '마우스필' : '바디';
  if (/Sweetness/i.test(s)) return '단맛';
  if (/Clean/i.test(s)) return '클린컵';
  if (/Overall/i.test(s)) return '오버롤';
  if (/Flavor/i.test(s)) return '플레이버';
  return s || '평가 항목';
}
function _subjectParticle_(word) {
  const s = safeStr(word);
  if (!s) return '은';
  const ch = s.charCodeAt(s.length - 1);
  if (ch < 0xAC00 || ch > 0xD7A3) return '는';
  return ((ch - 0xAC00) % 28) ? '이' : '가';
}
function _topicParticle_(word) {
  const s = safeStr(word);
  if (!s) return '은';
  const ch = s.charCodeAt(s.length - 1);
  if (ch < 0xAC00 || ch > 0xD7A3) return '는';
  return ((ch - 0xAC00) % 28) ? '은' : '는';
}
function _strengthSentence_(items, highWord='가장 안정적으로 드러났고', lowWord='추가 보완 여지가 있습니다') {
  const hl = _lowHighScore(items);
  if (!hl.high) return '';
  const high = _areaKorean_(hl.high.name);
  const low = hl.low && hl.low !== hl.high ? _areaKorean_(hl.low.name) : '';
  if (!low) return `${high}${_subjectParticle_(high)} ${highWord}.`;
  return `${high}${_subjectParticle_(high)} ${highWord}, ${low}${_topicParticle_(low)} ${lowWord}.`;
}
function _optionSet(lines, variationKey='') {
  const uniq = [];
  (lines || []).forEach(s => {
    const line = safeStr(s).replace(/\s+/g,' ').replace(/\.\./g,'.').replace(/\s+([,.])/g,'$1').trim();
    if (line && !uniq.includes(line)) uniq.push(line);
  });
  if (!uniq.length || !variationKey) return _result(uniq);
  const hash = _commentHash_(variationKey);
  const ordered = uniq.slice(hash % uniq.length).concat(uniq.slice(0, hash % uniq.length));
  if (((hash >>> 3) & 1) && ordered.length > 1) ordered.reverse();
  const intros = [
    '',
    '점수와 관찰 기록을 함께 보면, ',
    '항목별 평가 흐름을 기준으로, ',
    '이번 심사 기록을 종합하면, ',
    '선택된 감각 단서와 점수를 연결하면, ',
    '전체 평가 맥락에서 살펴보면, ',
    '세부 항목의 강약을 반영하면, ',
    '기록된 스마트태그를 점수와 함께 해석하면, ',
    '평가 시점의 기록을 기준으로, ',
    '제출된 점수 분포를 바탕으로, ',
    '선택된 특성의 연결 관계를 보면, ',
    '세부 관찰 결과를 정리하면, ',
    '컵과 수행의 전체 흐름을 확인하면, ',
    '동일 기준으로 점수와 표현을 대조하면, ',
    '심사 근거를 중심으로 살펴보면, ',
    '평가 항목 사이의 관계를 보면, '
  ];
  return _result(ordered.map((line, index) => {
    const intro = intros[(hash + index * 7) % intros.length];
    return intro + line;
  }));
}

function _sensoryOptionSet_(lines, variationKey='') {
  const uniq = [];
  (lines || []).forEach(line => {
    const text = safeStr(line).replace(/\s+/g, ' ').replace(/\.\./g, '.').replace(/\s+([,.])/g, '$1').trim();
    if (text && !uniq.includes(text)) uniq.push(text);
  });
  if (uniq.length < 2 || !variationKey) return _result(uniq);
  const hash = _commentHash_(variationKey);
  const firstIndex = hash % uniq.length;
  const step = 1 + ((hash >>> 5) % (uniq.length - 1));
  const secondIndex = (firstIndex + step) % uniq.length;
  return _result([uniq[firstIndex], uniq[secondIndex]]);
}

function _conciseCommentOptions_(lines) {
  const clean = lines.map(line=>safeStr(line).replace(/[ \t]+/g,' ').trim()).filter(Boolean);
  // Keep explicit paragraph boundaries. No score, tag or saved comment is changed.
  const alternate = clean.length>1 ? [clean.at(-1),...clean.slice(0,-1)] : clean;
  return _result([clean.join('\n'),alternate.join('\n')]);
}
function _shortObservation_(text) {
  return safeStr(text).replace(/\s+/g,' ').trim();
}
function _compactQuality_(score,max=5) {
  const ratio=_num(score)/max;
  return ratio>=.88?'매우 선명한':ratio>=.76?'선명한':ratio>=.64?'안정적인':ratio>=.52?'기본적인':ratio>=.38?'다소 제한적인':'제한적인';
}
// Coffee narratives use only supplied observations. A quality score does not
// establish an aroma, clarity, balance, finish length or sensory intensity.
function _coffeeQuality_(score, max) {
  if (score == null || safeStr(score).trim() === '' || !Number.isFinite(Number(score))) return '';
  const ratio = Number(score) / max;
  return ratio >= .88 ? '매우 높은' : ratio >= .76 ? '높은' : ratio >= .64 ? '양호한' :
    ratio >= .52 ? '기준을 충족하는' : ratio >= .38 ? '다소 제한적인' : '제한적인';
}
function _coffeeIntensity_(value) {
  const numeric = Number(value);
  if (!Number.isInteger(numeric)) return '';
  return {
    1:'매우 약하게', 2:'약하게', 3:'약간 약하게', 4:'중간 강도로',
    5:'약간 강하게', 6:'강하게', 7:'매우 강하게'
  }[numeric] || '';
}
function _coffeeEvidence_(tags, key) {
  return Array.from(new Set(_tags(tags && tags[key], 8).map(_cleanTagText_).filter(Boolean))).join('·');
}
function _coffeeNotes_(value) {
  const aliases = [
    ['flavor', /^(?:플레이버|flavor)$/i],
    ['aftertaste', /^(?:여운|애프터테이스트|에프터테이스트|aftertaste)$/i],
    ['acidity', /^(?:산미|acidity)$/i],
    ['sweetness', /^(?:단맛|스윗니스|스위트니스|sweetness)$/i],
    ['mouthfeel', /^(?:마우스필|질감|mouthfeel)$/i],
    ['cleanCup', /^(?:클린컵|clean\s*cup)$/i]
  ];
  const notes = {};
  const entries = Array.isArray(value) ? value : safeStr(value).split(/\s+\/\s+|\n+/);
  entries.map(safeStr).filter(Boolean).forEach(text => {
    const match = text.match(/^([^:：]+)[:：]\s*(.+)$/);
    const alias = match && aliases.find(entry => entry[1].test(match[1].trim()));
    const key = alias ? alias[0] : 'other';
    const note = _shortObservation_(alias ? match[2] : text, 65);
    if (note) notes[key] = notes[key] ? notes[key] + ' / ' + note : note;
  });
  return notes;
}
function _coffeeWithNotes_(line, notes, keys) {
  const parts = keys.map(key => notes[key]).filter(Boolean);
  return line + (parts.length ? ' “' + parts.join(' / ') + '”' : '');
}
function _coffeeAttributeClause_(key, label, score, max, tags, intensity) {
  const evidence = _coffeeEvidence_(tags, key);
  const strength = _coffeeIntensity_(intensity);
  if (evidence) {
    const lead = key === 'flavor' ? '플레이버에서는 ' :
      key === 'mouthfeel' ? '입안의 마우스필에서는 ' :
      key === 'aftertaste' ? '마신 뒤 여운에서는 ' :
      key === 'cleanCup' ? '클린컵에서는 ' : label + '에서는 ';
    const ending = key === 'flavor' ? '드러났습니다.' : key === 'cleanCup' ? '관찰됐습니다.' : '느껴졌습니다.';
    return lead + evidence + (key === 'mouthfeel' ? ' 촉감이' : ' 특성이') + (strength ? ' ' + strength : '') + ' ' + ending;
  }
  if (strength) return label + _topicParticle_(label) + ' ' + strength + ' 느껴졌습니다.';
  const quality = _coffeeQuality_(score, max);
  return quality ? label + _topicParticle_(label) + ' 평가 기준에서 ' + quality + ' 수준이었습니다.' : '';
}
function _coffeeStructure_(scores, max, tags, intensities) {
  const acidTags = _coffeeEvidence_(tags, 'acidity'), sweetTags = _coffeeEvidence_(tags, 'sweetness');
  const acidStrength = _coffeeIntensity_(intensities.acidity), sweetStrength = _coffeeIntensity_(intensities.sweetness);
  if (acidTags && sweetTags && acidStrength && sweetStrength) {
    const difference = Number(intensities.acidity) - Number(intensities.sweetness);
    const strength = difference === 0
      ? '두 항목 모두 ' + acidStrength + ' 느껴졌습니다.'
      : (difference > 0 ? '산미가 단맛보다' : '단맛이 산미보다') + ' 더 강하게 느껴졌습니다.';
    return '산미에서는 ' + acidTags + ' 특성을, 단맛에서는 ' + sweetTags + ' 특성을 보였습니다. ' + strength;
  }
  const acid = _coffeeAttributeClause_('acidity', '산미', scores.acidity, max, tags, intensities.acidity);
  const sweet = _coffeeAttributeClause_('sweetness', '단맛', scores.sweetness, max, tags, intensities.sweetness);
  // Joining two measured observations is not a claim that they are balanced.
  return acid && sweet ? acid.replace(/느껴졌습니다\.$/, '느껴졌고,').replace(/수준이었습니다\.$/, '수준이었고,') + ' ' + sweet : acid || sweet;
}
function _coffeeConclusion_(scores, max, overall) {
  const labels = {flavor:'플레이버', cleanCup:'클린컵', acidity:'산미', sweetness:'단맛', mouthfeel:'마우스필', aftertaste:'여운'};
  const items = Object.keys(labels).filter(key => _coffeeQuality_(scores[key], max)).map(key => ({label:labels[key], score:Number(scores[key])}));
  const quality = _coffeeQuality_(overall, max);
  let text = quality ? '전체적인 완성도는 ' + quality + ' 수준으로 평가했습니다.' : '';
  if (!items.length) return text;
  const sorted = items.slice().sort((a, b) => b.score - a.score);
  const high = sorted[0], low = sorted.at(-1);
  if (high.score - low.score >= max * .1) {
    text += (text ? ' ' : '') + high.label + _topicParticle_(high.label) + ' 상대적으로 높게, ' + low.label + _topicParticle_(low.label) + ' 상대적으로 낮게 평가됐습니다.';
  } else if (!text) {
    text = '항목별 평가는 큰 차이 없이 ' + _coffeeQuality_(items.reduce((sum, item) => sum + item.score, 0) / items.length, max) + ' 수준이었습니다.';
  }
  return text;
}
function generateCuppingComment(payload) {
  payload = payload || {};
  const tags = payload.tags || {}, notes = _coffeeNotes_(payload.attributeComments);
  const intensities = {acidity:payload.acidityIntensity, sweetness:payload.sweetnessIntensity};
  const after = _coffeeEvidence_(tags, 'aftertaste');
  const persistence = {
    1:'매우 짧은 편이었습니다', 2:'짧은 편이었습니다', 3:'약간 짧은 편이었습니다', 4:'중간 정도였습니다',
    5:'약간 긴 편이었습니다', 6:'긴 편이었습니다', 7:'매우 긴 편이었습니다'
  }[Number(payload.aftertastePersistence)] || '';
  const finish = after
    ? '마신 뒤 여운에서는 ' + after + ' 특성이 남았습니다.' + (persistence ? ' 지속감은 ' + persistence + '.' : '')
    : persistence ? '여운의 지속감은 ' + persistence + '.'
    : _coffeeAttributeClause_('aftertaste', '여운', payload.aftertaste, 5, tags);
  return _conciseCommentOptions_([
    _coffeeWithNotes_(_coffeeAttributeClause_('flavor', '플레이버', payload.flavor, 5, tags, payload.flavorIntensity), notes, ['flavor']),
    _coffeeWithNotes_(_coffeeStructure_(payload, 5, tags, intensities), notes, ['acidity', 'sweetness']),
    _coffeeWithNotes_(_coffeeAttributeClause_('mouthfeel', '마우스필', payload.mouthfeel, 5, tags, payload.mouthfeelIntensity), notes, ['mouthfeel']),
    _coffeeWithNotes_(finish, notes, ['aftertaste']),
    _coffeeWithNotes_(_coffeeConclusion_(payload, 5, payload.overall), notes, ['other'])
  ]);
}

function generateKbcCommentLegacy_(payload) {
  payload = payload || {};
  const presentation = _num(payload.presentationVal);
  const espressoVals = Array.isArray(payload.espressoVals) ? payload.espressoVals.map(_num) : [];
  const sigVals = Array.isArray(payload.sigVals) ? payload.sigVals.map(_num) : [];
  const machine = _num(payload.machineVal);
  const isMain = !!payload.isMain;
  const legacy = [
    {id:'kbc-presentation', label:'서비스 전문성', section:'서비스', score:presentation, weight:1},
    {id:'kbc-espresso-taste', label:'에스프레소 맛과 설계', section:'에스프레소', score:espressoVals[0], weight:2},
    {id:'kbc-espresso-clean', label:'에스프레소 클린컵', section:'에스프레소', score:espressoVals[1], weight:1},
    {id:'kbc-espresso-mouth', label:'에스프레소 마우스필', section:'에스프레소', score:espressoVals[2], weight:1},
    {id:'kbc-espresso-flavor', label:'에스프레소 플레이버', section:'에스프레소', score:espressoVals[3], weight:1},
    {id:'kbc-signature-taste', label:'창작음료 맛과 설계', section:'창작음료', score:sigVals[0], weight:2},
    {id:'kbc-signature-clean', label:'창작음료 클린컵', section:'창작음료', score:sigVals[1], weight:1},
    {id:'kbc-signature-mouth', label:'창작음료 마우스필', section:'창작음료', score:sigVals[2], weight:1},
    {id:'kbc-signature-flavor', label:'창작음료 플레이버', section:'창작음료', score:sigVals[3], weight:1},
    {id:'kbc-machine', label:'머신 및 기물 운용 전문성', section:'운영', score:machine, weight:1}
  ].filter(item => isMain || item.section !== '창작음료');
  const sourceItems = Array.isArray(payload.evaluatedItems) && payload.evaluatedItems.length ? payload.evaluatedItems : legacy;
  const items = sourceItems.map((item, index) => {
    item = item || {};
    const fallback = legacy[index] || {};
    const score = _num(item.score !== undefined ? item.score : fallback.score);
    const weight = Math.max(1, _num(item.weight || fallback.weight || 1));
    const rawTags = Array.isArray(item.tags) ? item.tags : (item.tags ? String(item.tags).split(/[,;\n]/) : []);
    const tags = Array.from(new Set(rawTags.map(_cleanTagText_).filter(Boolean)));
    return {
      id:safeStr(item.id || fallback.id),
      label:safeStr(item.label || fallback.label || `평가 항목 ${index + 1}`),
      section:safeStr(item.section || fallback.section || '평가'),
      score,
      rating:safeStr(item.rating || _toneByScore_(score, 5)),
      weight,
      weightedScore:_num(item.weightedScore !== undefined ? item.weightedScore : score * weight),
      tags,
      comment:safeStr(item.comment).replace(/\s+/g, ' ').trim()
    };
  });
  function ratingLevel(item) {
    const rating = safeStr(item.rating);
    if (/매우\s*우수/.test(rating)) return 7;
    if (/우수/.test(rating)) return 6;
    if (/양호/.test(rating)) return 5;
    if (/안정/.test(rating)) return 4;
    if (/기준/.test(rating)) return 3;
    if (/보완/.test(rating)) return 2;
    if (/매우\s*미흡/.test(rating)) return 0;
    if (/미흡/.test(rating)) return 1;
    const ratio = _num(item.score) / 5;
    if (ratio >= .88) return 7;
    if (ratio >= .76) return 6;
    if (ratio >= .64) return 5;
    if (ratio >= .52) return 3;
    if (ratio >= .38) return 2;
    return ratio >= .24 ? 1 : 0;
  }
  function focusText(item) {
    const id = safeStr(item.id);
    if (/presentation/.test(id)) return '설명의 명확성, 전달 태도와 서비스 흐름';
    if (/taste/.test(id)) return '맛의 구조, 균형과 설계 의도';
    if (/clean/.test(id)) return '컵의 정돈감, 선명도와 마무리';
    if (/mouth/.test(id)) return '질감의 밀도, 균일성과 촉감';
    if (/flavor/.test(id)) return '향미의 구분, 선명도와 연결성';
    if (/machine/.test(id)) return '장비 사용, 작업 동선과 기물 관리';
    return '평가 요소의 완성도와 일관성';
  }
  function qualityText(item) {
    const focus = focusText(item);
    const subject = focus + _subjectParticle_(focus);
    const topic = focus + _topicParticle_(focus);
    const phrases = [
      `${subject} 충분히 구현되지 않아 전반적인 재정비가 필요합니다`,
      `${subject} 제한적으로 나타나 우선적인 개선이 필요합니다`,
      `${topic} 부분적으로 확인되지만 완성도와 일관성을 보완해야 합니다`,
      `${topic} 기본 기준을 충족했지만 요소 간 연결과 표현의 선명도는 더 다듬을 여지가 있습니다`,
      `${subject} 안정적으로 구현되어 수행의 기본 완성도를 뒷받침했습니다`,
      `${subject} 고르게 드러나 전체 수행의 강점으로 작용했습니다`,
      `${subject} 분명하고 일관되게 구현되어 높은 완성도를 보였습니다`,
      `${subject} 매우 선명하고 정교하게 구현되어 탁월한 완성도를 보였습니다`
    ];
    return phrases[ratingLevel(item)];
  }
  function tagFeedback(item) {
    if (!item.tags.length) return '';
    const tags = item.tags.join(', ');
    const id = safeStr(item.id);
    if (/presentation/.test(id)) return `서비스 관찰의 핵심은 ${tags}입니다. 이러한 요소는 안정된 설명 태도와 전달력을 뒷받침했습니다.`;
    if (/taste/.test(id)) return `맛의 설계에서 확인된 특성은 ${tags}입니다. 이는 음료 구성과 균형을 판단하는 근거가 되었습니다.`;
    if (/clean/.test(id)) return `클린컵에서 확인된 특성은 ${tags}입니다. 이는 컵의 정돈감과 마무리에 반영되었습니다.`;
    if (/mouth/.test(id)) return `마우스필에서 확인된 특성은 ${tags}입니다. 이는 질감의 밀도와 촉감에 반영되었습니다.`;
    if (/flavor/.test(id)) return `향미 관찰은 ${tags} 중심으로 정리되어 플레이버의 구체적인 인상을 뒷받침합니다.`;
    if (/machine/.test(id)) return `장비 운용에서 확인된 특성은 ${tags}입니다. 이는 동선과 작업대 관리의 완성도에 반영되었습니다.`;
    return `해당 항목에서 확인된 특성은 ${tags}입니다. 이는 구체적인 관찰 내용으로 반영되었습니다.`;
  }
  function directFeedback(item) {
    if (!item.comment) return '';
    const text = item.comment.replace(/[.!?]+$/, '');
    return `심사위원의 직접 기록에는 “${text}”라고 남아 있습니다.`;
  }
  function feedbackSentence(item) {
    return `${item.label} 평가에서는 ${qualityText(item)}. ${tagFeedback(item)} ${directFeedback(item)}`.replace(/\s+/g, ' ').trim();
  }
  const sectionOrder = ['서비스','에스프레소','창작음료','운영'];
  const sectionParagraphs = sectionOrder.map(section => {
    const detail = items.filter(item => item.section === section).map(feedbackSentence);
    if (!detail.length) return '';
    const lead = section === '서비스' ? '먼저' : section === '운영' ? '마지막으로' : section === '에스프레소' ? '이어서' : '다음으로';
    return `${lead} ${detail.join(' ')}`;
  }).filter(Boolean);
  const sectionText = sectionParagraphs.join(' ');
  const scoreItems = items.map(item => ({name:item.label, score:item.score}));
  const spread = _lowHighScore(scoreItems);
  const high = spread.high ? spread.high.name : '';
  const low = spread.low && spread.low !== spread.high ? spread.low.name : '';
  const scoreGap = spread.high && spread.low ? _num(spread.high.score) - _num(spread.low.score) : 0;
  const comparison = high && low && scoreGap >= .4
    ? `${high}${_topicParticle_(high)} 이번 수행의 상대적인 강점으로 확인됩니다. 반면 ${low}${_topicParticle_(low)} 전체 완성도를 제한한 핵심 보완 지점입니다.`
    : '항목별 완성도 차이는 크지 않았으며, 각 요소를 하나의 흐름으로 연결하는 일관성이 종합 인상을 좌우했습니다.';
  const timePenalty = Math.max(0, _num(payload.timePenalty));
  const timeText = timePenalty ? '제한시간 운영에서는 시간 감점이 발생했으므로, 시연 흐름과 마무리 동작을 정해진 시간 안에 안정적으로 완결하는 연습이 필요합니다.' : '';
  const lowItem = items.filter(item => item.label === low)[0] || null;
  const recommendationMap = {
    'kbc-presentation':'설명의 핵심을 더 명확하게 구조화하고 서비스 동선을 안정화하면 음료에 대한 설득력이 높아질 수 있습니다.',
    'kbc-espresso-taste':'에스프레소의 중심 향미와 설계 의도를 더 선명하게 연결하면 맛의 완성도가 높아질 수 있습니다.',
    'kbc-espresso-clean':'추출 후반부의 정돈감과 마무리를 안정화하면 향미의 선명도를 더 잘 유지할 수 있습니다.',
    'kbc-espresso-mouth':'질감의 밀도와 균일성을 보완하면 향미와 촉감의 연결성이 더 자연스러워질 수 있습니다.',
    'kbc-espresso-flavor':'핵심 향미를 더 명확히 구분하고 설명과 실제 인상을 일치시키는 보완이 필요합니다.',
    'kbc-signature-taste':'창작음료의 재료 역할과 설계 의도를 더 분명히 연결하면 전체 균형이 개선될 수 있습니다.',
    'kbc-signature-clean':'창작음료의 후반부 정돈감과 재료 간 충돌을 줄이면 클린한 인상을 강화할 수 있습니다.',
    'kbc-signature-mouth':'창작음료의 질감 밀도와 재료 간 촉감 연결을 다듬으면 완성도가 높아질 수 있습니다.',
    'kbc-signature-flavor':'창작음료의 핵심 향미를 선명하게 설정하고 각 재료가 그 방향을 뒷받침하도록 조정할 필요가 있습니다.',
    'kbc-machine':'장비 운용 순서, 작업 동선과 기물 정리를 안정화하면 서비스와 음료 평가가 더 일관되게 연결될 수 있습니다.'
  };
  const recommendation = (lowItem && recommendationMap[lowItem.id]) || '강점은 유지하면서 보완 항목의 일관성을 높이면 전체 수행이 더 설득력 있게 연결될 수 있습니다.';
  const conclusion = `${comparison} ${timeText} ${recommendation}`.replace(/\s+/g, ' ').trim();
  return _sensoryOptionSet_([
    `KBC 수행을 종합하면 서비스 전달, 음료의 감각적 완성도${isMain ? ', 창작음료 설계' : ''}와 장비 운용 사이의 연결성이 전체 인상을 결정했습니다. ${sectionText} ${conclusion}`,
    `이번 평가는 각 항목을 따로 나열하기보다 실제 시연에서 어떻게 이어졌는지를 중심으로 정리했습니다. ${sectionText} ${conclusion}`,
    `심사 기록을 종합하면 다음과 같습니다. ${sectionText} ${conclusion}`
  ], _commentVariationKey_(payload, 'KBC'));
}

function generateKbcComment(payload) {
  payload = payload || {};
  const presentation = _num(payload.presentationVal);
  const espressoVals = Array.isArray(payload.espressoVals) ? payload.espressoVals.map(_num) : [];
  const sigVals = Array.isArray(payload.sigVals) ? payload.sigVals.map(_num) : [];
  const machine = _num(payload.machineVal);
  const isMain = !!payload.isMain;
  const legacy = [
    {id:'kbc-presentation', label:'서비스 전문성', section:'서비스', score:presentation},
    {id:'kbc-espresso-taste', label:'에스프레소 맛과 설계', section:'에스프레소', score:espressoVals[0]},
    {id:'kbc-espresso-clean', label:'에스프레소 클린컵', section:'에스프레소', score:espressoVals[1]},
    {id:'kbc-espresso-mouth', label:'에스프레소 마우스필', section:'에스프레소', score:espressoVals[2]},
    {id:'kbc-espresso-flavor', label:'에스프레소 플레이버', section:'에스프레소', score:espressoVals[3]},
    {id:'kbc-signature-taste', label:'창작음료 맛과 설계', section:'창작음료', score:sigVals[0]},
    {id:'kbc-signature-clean', label:'창작음료 클린컵', section:'창작음료', score:sigVals[1]},
    {id:'kbc-signature-mouth', label:'창작음료 마우스필', section:'창작음료', score:sigVals[2]},
    {id:'kbc-signature-flavor', label:'창작음료 플레이버', section:'창작음료', score:sigVals[3]},
    {id:'kbc-machine', label:'머신 및 기물 운용 전문성', section:'운영', score:machine}
  ].filter(item => isMain || item.section !== '창작음료');
  const sourceItems = Array.isArray(payload.evaluatedItems) && payload.evaluatedItems.length
    ? payload.evaluatedItems
    : legacy;
  const items = sourceItems.map((item, index) => {
    item = item || {};
    const fallback = legacy[index] || {};
    const score = _num(item.score !== undefined ? item.score : fallback.score);
    const rawTags = Array.isArray(item.tags) ? item.tags : (item.tags ? String(item.tags).split(/[,;\n]/) : []);
    return {
      id:safeStr(item.id || fallback.id),
      label:safeStr(item.label || fallback.label || `평가 항목 ${index + 1}`),
      section:safeStr(item.section || fallback.section || '평가'),
      score,
      rating:safeStr(item.rating || _toneByScore_(score, 5)),
      tags:Array.from(new Set(rawTags.map(_cleanTagText_).filter(Boolean))),
      comment:safeStr(item.comment).replace(/\s+/g, ' ').trim()
    };
  });

  function ratingLevel(item) {
    const rating = safeStr(item.rating);
    if (/매우\s*우수/.test(rating)) return 7;
    if (/우수/.test(rating)) return 6;
    if (/양호/.test(rating)) return 5;
    if (/안정/.test(rating)) return 4;
    if (/기준/.test(rating)) return 3;
    if (/보완/.test(rating)) return 2;
    if (/매우\s*미흡/.test(rating)) return 0;
    if (/미흡/.test(rating)) return 1;
    const ratio = _num(item.score) / 5;
    if (ratio >= .88) return 7;
    if (ratio >= .76) return 6;
    if (ratio >= .64) return 5;
    if (ratio >= .52) return 3;
    if (ratio >= .38) return 2;
    return ratio >= .24 ? 1 : 0;
  }

  function impressionText(item) {
    return [
      '매우 제한적인 인상',
      '다소 불안정한 인상',
      '선명도가 낮은 인상',
      '기본적인 인상',
      '안정적인 인상',
      '양호한 인상',
      '선명한 인상',
      '매우 선명한 인상'
    ][ratingLevel(item)];
  }

  function displayLabel(item, section) {
    let label = safeStr(item.label);
    if (section && label.indexOf(section) === 0) label = label.slice(section.length).trim();
    return label.replace(/\s*전문성$/, '') || safeStr(item.label);
  }


  function tagContext(item) {
    const prefix = item.section === '창작음료' ? '창작음료 ' : item.section === '에스프레소' ? '에스프레소 ' : '';
    if (/presentation/.test(item.id)) return '서비스';
    if (/machine/.test(item.id)) return '머신 및 기물 운용';
    if (/taste/.test(item.id)) return `${prefix}맛의 설계`;
    if (/clean/.test(item.id)) return `${prefix}클린컵`;
    if (/mouth/.test(item.id)) return `${prefix}질감`;
    if (/flavor/.test(item.id)) return `${prefix}향미`;
    return displayLabel(item, item.section);
  }

  const sectionOrder = ['서비스', '에스프레소', '창작음료', '운영'];
  const lines = sectionOrder.map(section=>{
    const sectionItems=items.filter(item=>item.section===section);
    if (!sectionItems.length) return '';
    const observations=sectionItems.map(item=>{
      const label=displayLabel(item,section)||section;
      const tags=item.tags.join('·');
      return label+_topicParticle_(label)+' '+(tags?tags+' 특성의 ':'')+impressionText(item);
    });
    return section+'에서 '+observations.join(', ')+'이었습니다.';
  }).filter(Boolean);
  const directText = items.filter(item=>item.comment).map(item=>tagContext(item)+': “'+_shortObservation_(item.comment,50)+'”').join(' / ');
  const timeText = Math.max(0, _num(payload.timePenalty)) ? '시간 감점이 함께 반영되었습니다.' : '';
  if(directText||timeText) lines.push([directText,timeText].filter(Boolean).join(' '));
  if(lines.length<4) lines.push('서비스와 음료, 기물 운용에서 기록된 인상을 종합한 평가입니다.');
  return _conciseCommentOptions_(lines);
}

function _kcacTagEvidence_(payload) {
  payload = payload || {};
  const explicit = payload.smartTagPolarity || {};
  let positive = _tags(explicit.positive, 8).map(_cleanTagText_).filter(Boolean);
  let refinement = _tags(explicit.refinement, 8).map(_cleanTagText_).filter(Boolean);
  const custom = _tags(explicit.custom, 8).map(_cleanTagText_).filter(Boolean);

  if (!positive.length && !refinement.length) {
    _flatTagList_(payload.smartTags || {}, 20).forEach(tag => {
      if (/보완|부족|불균형|비대칭|이탈|흐림|탁함|거침|낮음|끊김|번짐|불명확|과도|과대|과소|지연|미흡|미구현|불안정|결함|충돌|떫|탄\s*맛|쓴맛|드라이|수렴|오염|누락|실패|약함/i.test(tag)) {
        refinement.push(tag);
      } else if (/긍정|우수|안정|조화|선명|명확|깔끔|유지|균일|완성|크리미|실키|부드러|정돈|깨끗|충족/i.test(tag)) {
        positive.push(tag);
      }
    });
  }

  positive = Array.from(new Set(positive));
  refinement = Array.from(new Set(refinement));
  return { positive, refinement, custom };
}
function _kcacTone_(average, evidence) {
  const avg = _num(average);
  const positiveCount = (evidence.positive || []).length;
  const refinementCount = (evidence.refinement || []).length;
  if (avg < 1.8) return '개선이 필요한';
  if (avg < 2.6) return '보완이 필요한';
  if (refinementCount > 0 && refinementCount >= positiveCount) return '보완 여지가 있는';
  if (avg < 3.4 || refinementCount > positiveCount) return '강점과 보완점이 함께 확인되는';
  if (avg < 4.0) return '안정적인';
  if (avg < 4.6) return '뚜렷하고 완성도 높은';
  return '매우 선명하고 완성도 높은';
}
function _kcacEvidenceSentence_(evidence) {
  const positive = _joinWithComma((evidence.positive || []));
  const refinement = _joinWithComma((evidence.refinement || []));
  const custom = _joinWithComma((evidence.custom || []));
  if (positive && refinement) return `강점 관찰로 ${positive}, 보완 관찰로 ${refinement}${_subjectParticle_(refinement)} 기록되었습니다.`;
  if (refinement) return `보완 관찰로 ${refinement}${_subjectParticle_(refinement)} 기록되어 긍정적으로만 해석하지 않았습니다.`;
  if (positive) return `강점 관찰로 ${positive}${_subjectParticle_(positive)} 기록되었습니다.`;
  if (custom) return `추가 관찰로 ${custom}${_subjectParticle_(custom)} 기록되었습니다.`;
  return '선택된 스마트태그가 없어 점수 흐름을 중심으로 해석했습니다.';
}

function _kcacCanonicalAreaKey_(name) {
  const value = safeStr(name).replace(/\s+/g, '');
  if (/맛.*균형|TasteBalance/i.test(value)) return '맛균형';
  if (/주제.*표현|ThemeExpression/i.test(value)) return '주제표현';
  if (/작업.*수행|TechnicalExecution/i.test(value)) return '작업수행';
  if (/프레젠|Presentation/i.test(value)) return '프레젠';
  if (/선명도|Definition/i.test(value)) return '선명도';
  if (/완성도|Completion/i.test(value)) return '완성도';
  if (/균형|Symmetry|Balance/i.test(value)) return '균형';
  if (/표면|Surface/i.test(value)) return '표면';
  if (/위치|Position|Proportion/i.test(value)) return '위치';
  if (/청결|Cleanliness/i.test(value)) return '청결';
  if (/질감|Mouthfeel/i.test(value)) return '질감';
  return value;
}

function _kcacAreaLabel_(key) {
  return ({
    완성도:'패턴 완성도', 균형:'대칭과 균형', 표면:'표면 품질', 위치:'위치와 비율', 선명도:'패턴 선명도',
    주제표현:'주제 표현력', 작업수행:'작업 수행 완성도', 청결:'청결', 맛균형:'맛의 균형', 질감:'질감과 촉감', 프레젠:'프레젠테이션'
  })[_kcacCanonicalAreaKey_(key)] || safeStr(key) || '평가 항목';
}

function _kcacTagsByArea_(smartTags) {
  const result = {};
  Object.keys(smartTags || {}).forEach(name => {
    const key = _kcacCanonicalAreaKey_(name);
    const values = _tags(smartTags[name], 12).map(_cleanTagText_).filter(Boolean);
    if (!result[key]) result[key] = [];
    values.forEach(tag => { if (!result[key].includes(tag)) result[key].push(tag); });
  });
  return result;
}

function _kcacPolarityLeafSet_(values) {
  return new Set(_tags(values, 30).map(value => _cleanTagText_(safeStr(value).replace(/^[^:：]{1,40}[:：]\s*/, ''))).filter(Boolean));
}

function _kcacAreaObservation_(item, tagsByArea, polarity) {
  const key = _kcacCanonicalAreaKey_(item.name);
  const label = _kcacAreaLabel_(key);
  const tags = (tagsByArea[key] || []);
  const positive = tags.filter(tag => polarity.positive.has(tag));
  const refinement = tags.filter(tag => polarity.refinement.has(tag));
  const custom = tags.filter(tag => !polarity.positive.has(tag) && !polarity.refinement.has(tag));
  const level = _toneByScore_(item.score, 5);
  const parts = [];
  if (positive.length) parts.push(`강점 관찰은 ${_joinWithComma(positive)}`);
  if (refinement.length) parts.push(`보완 관찰은 ${_joinWithComma(refinement)}`);
  if (custom.length) parts.push(`추가 기록은 ${_joinWithComma(custom)}`);
  const subject = `${label}${_topicParticle_(label)}`;
  return parts.length
    ? `${subject} ${level} 수준으로 기록되었으며, ${parts.join(', ')}입니다.`
    : `${subject} ${level} 수준으로 기록되었습니다.`;
}

function _kcacCombinedCupObservation_(cup) {
  cup = cup || {};
  const pattern = safeStr(cup.patternType || cup.pattern || '패턴');
  // 우유 배정은 심사 운영용 정보입니다. 선수용 종합코멘트에는 FAST/SLOW 패턴만 언급합니다.
  const subject = pattern;
  const evidence = _kcacTagEvidence_({ smartTags:cup.smartTags, smartTagPolarity:cup.smartTagPolarity });
  const clean = values => Array.from(new Set((values || []).map(value => _cleanTagText_(safeStr(value).replace(/^[^:：]{1,40}[:：]\s*/, ''))).filter(Boolean)));
  const positive = clean(evidence.positive);
  const refinement = clean(evidence.refinement);
  const scoreItems = Object.keys(cup.scores || {}).map(key => ({ name:key, score:cup.scores[key] }));
  const hl = _lowHighScore(scoreItems);
  const high = hl.high ? _kcacAreaLabel_(hl.high.name) : '';
  const low = hl.low && hl.low !== hl.high ? _kcacAreaLabel_(hl.low.name) : '';
  let observation = '';
  if (positive.length && refinement.length) observation = `${_joinWithComma(positive)}가 강점이었고, ${_joinWithComma(refinement)}는 보완 관찰로 확인됐습니다.`;
  else if (positive.length) observation = `${_joinWithComma(positive)}가 주요 강점으로 확인됐습니다.`;
  else if (refinement.length) observation = `${_joinWithComma(refinement)}가 주요 보완 관찰로 확인됐습니다.`;
  else if (high && low) observation = `${high}${_subjectParticle_(high)} 상대적으로 두드러졌고, ${low}${_topicParticle_(low)} 편차가 확인됐습니다.`;
  else observation = '패턴 구조와 시각적 균형을 중심으로 확인했습니다.';
  const leaf = safeStr(cup.leafCount);
  const leafText = leaf ? ` 리프 ${leaf}개가 기록되었습니다.` : '';
  const custom=_flatTagList_(cup.smartTags||{}).filter(tag=>!positive.includes(tag)&&!refinement.includes(tag));
  const customText=custom.length?` 추가 관찰로 ${_joinWithComma(custom)}가 기록됐습니다.`:'';
  return `${subject}는 ${observation}${leafText}${customText}`;
}

function _generateKcacCombinedComment_(payload) {
  const cups = Array.isArray(payload.cups) ? payload.cups.slice(0, 2) : [];
  const observations = cups.map(_kcacCombinedCupObservation_).filter(Boolean);
  const allScores = [];
  const allPositive = [];
  const allRefinement = [];
  cups.forEach(cup => {
    Object.keys((cup && cup.scores) || {}).forEach(key => allScores.push(cup.scores[key]));
    const evidence = _kcacTagEvidence_({ smartTags:cup && cup.smartTags, smartTagPolarity:cup && cup.smartTagPolarity });
    allPositive.push(...(evidence.positive || []));
    allRefinement.push(...(evidence.refinement || []));
  });
  const areaScores = {};
  cups.forEach(cup => {
    Object.keys((cup && cup.scores) || {}).forEach(key => {
      const area = _kcacCanonicalAreaKey_(key);
      if (!areaScores[area]) areaScores[area] = [];
      areaScores[area].push(cup.scores[key]);
    });
  });
  const areaItems = Object.keys(areaScores).map(key => ({ name:key, score:_avg(areaScores[key]) }));
  const areaFlow = _lowHighScore(areaItems);
  const highArea = areaFlow.high ? _kcacAreaLabel_(areaFlow.high.name) : '';
  const lowArea = areaFlow.low && areaFlow.low !== areaFlow.high ? _kcacAreaLabel_(areaFlow.low.name) : '';
  const comparison = highArea && lowArea
    ? `전체 항목 흐름에서는 ${highArea}${_subjectParticle_(highArea)} 상대적으로 안정적이었고, ${lowArea}${_topicParticle_(lowArea)} 두 잔의 차이가 함께 확인됐습니다.`
    : '두 잔의 형태, 대칭, 표면, 위치와 선명도를 같은 기준으로 연결해 확인했습니다.';
  const tone = _kcacTone_(_avg(allScores), { positive:allPositive, refinement:allRefinement });
  const closing = `두 잔의 패턴 연결성과 시각적 균형을 종합한 완성도는 ${tone} 수준입니다.`;
  return _conciseCommentOptions_([...observations,comparison,closing]);
}

function generateKcacComment(payload) {
  payload = payload || {};
  if (Array.isArray(payload.cups) && payload.cups.length) return _generateKcacCombinedComment_(payload);
  const scores = payload.scores || {};
  const smartTags = payload.smartTags || {};
  const type = safeStr(payload.type || '');
  const pattern = safeStr(payload.patternType || payload.pattern || '패턴');
  const scoreItems = Object.keys(scores).map(k => ({name:k, score:scores[k]}));
  const avg = _avg(scoreItems.map(x=>x.score));
  const isSensory = /sensory|맛|질감/i.test(type);
  const hl = _lowHighScore(scoreItems);
  const high = hl.high ? _areaKorean_(hl.high.name) : '';
  const low = hl.low && hl.low !== hl.high ? _areaKorean_(hl.low.name) : '';
  const balance = high && low ? `${high}${_subjectParticle_(high)} 가장 두드러졌고, ${low}${_topicParticle_(low)} 상대적으로 낮게 평가되었습니다.` : '항목 간 편차는 크지 않게 기록되었습니다.';
  const evidence = _kcacTagEvidence_({ smartTags, smartTagPolarity:payload.smartTagPolarity });
  const tone = _kcacTone_(avg, evidence);
  const tagsByArea = _kcacTagsByArea_(smartTags);
  const polarity = {
    positive:_kcacPolarityLeafSet_((payload.smartTagPolarity || {}).positive),
    refinement:_kcacPolarityLeafSet_((payload.smartTagPolarity || {}).refinement)
  };

  function conciseEvidence(kind) {
    const set = polarity[kind];
    const found = [];
    let used = 0;
    Object.keys(tagsByArea).forEach(key => {
      const selected = (tagsByArea[key] || []).filter(tag => set && set.has(tag));
      if (!selected.length) return;
      found.push(`${_kcacAreaLabel_(key)}의 ${_joinWithComma(selected)}`);
      used += selected.length;
    });
    if (found.length) return found.join(', ');
    const fallback = (evidence[kind] || []).map(value => _cleanTagText_(safeStr(value).replace(/^[^:：]{1,40}[:：]\s*/, ''))).filter(Boolean);
    return _joinWithComma(fallback);
  }

  const positiveText = conciseEvidence('positive', 3);
  const refinementText = conciseEvidence('refinement', 3);
  const leafValue = safeStr(payload.leafCount);
  const leafText = leafValue !== '' && /qual/i.test(type)
    ? `리프 ${leafValue}개가 기록되었${_num(payload.leafPenalty) > 0 ? '고 기준 차이는 감점에 반영되었습니다' : '습니다'}.`
    : '';
  const contextText = pattern;
  let evidenceText = '';
  if (positiveText && refinementText) evidenceText = `${positiveText}${_subjectParticle_(positiveText)} 강점으로, ${refinementText}${_subjectParticle_(refinementText)} 보완 관찰로 확인됐습니다.`;
  else if (positiveText) evidenceText = `${positiveText}${_subjectParticle_(positiveText)} 주요 강점으로 확인됐습니다.`;
  else if (refinementText) evidenceText = `${refinementText}${_subjectParticle_(refinementText)} 주요 보완 관찰로 확인됐습니다.`;
  else evidenceText = isSensory
    ? '맛의 균형과 질감의 연결성을 중심으로 확인했습니다.'
    : '형태, 대칭, 표면과 선명도의 연결성을 중심으로 확인했습니다.';

  const customNotes=Array.from(new Set([
    ...Object.values(tagsByArea).flat().filter(tag=>!polarity.positive.has(tag)&&!polarity.refinement.has(tag)),
    ...(evidence.custom||[])
  ]));
  if(customNotes.length)evidenceText+=` 추가 관찰로 ${_joinWithComma(customNotes)}가 기록됐습니다.`;
  const scoreFlowText = high && low
    ? `${high}${_subjectParticle_(high)} 상대적으로 두드러졌고, ${low}${_topicParticle_(low)} 편차가 확인됐습니다.`
    : balance;
  const visualClose = `전체 시각 완성도는 ${tone} 수준입니다.`;
  const sensoryClose = `맛과 질감의 종합 인상은 ${tone} 수준입니다.`;
  const visualConnection = '형태와 대칭, 표면 상태가 위치와 선명도로 이어지는 흐름을 함께 반영했습니다.';
  const sensoryConnection = '맛의 균형과 질감, 프레젠테이션이 하나의 인상으로 이어지는 흐름을 함께 반영했습니다.';
  if (isSensory) {
    return _conciseCommentOptions_([`${contextText}에서 ${evidenceText}`,scoreFlowText,sensoryConnection,sensoryClose]);
  }
  return _conciseCommentOptions_([`${contextText}에서 ${evidenceText}`,scoreFlowText,leafText||visualConnection,visualClose]);
}

function generateMobComment(payload) {
  payload = payload || {};
  const menu = safeStr(payload.menu || '브루잉');
  const techAvg = _avg(payload.techVals || []);
  const sensAvg = _avg(payload.sensVals || []);
  const sigAvg = _avg(payload.sigVals || []);
  const overallAvg = _avg([techAvg, sensAvg, sigAvg].filter(v => v > 0));
  const comments = _briefComments(payload.attributeComments, 2);
  const tagSummary = _tagSummary_(payload.tags, '추출과 향미 특성');
  const isCreative = /창작|creative|signature/i.test(menu) || sigAvg > 0;
  const techText = techAvg ? `기술 수행은 ${_toneByScore_(techAvg, 5)} 수준으로 기록되었고, 준비 과정과 서비스 동선이 추출 결과에 반영되었습니다` : '기술 수행보다 센서리와 메뉴 설계 항목이 중심으로 평가되었습니다';
  const sensText = sensAvg ? `센서리 항목은 ${_toneByScore_(sensAvg, 5)} 흐름을 보이며, 단맛·플레이버·균형·클린컵·질감의 연결성이 평가에 반영되었습니다` : '센서리 항목은 제출 데이터 기준으로 별도 점수 흐름이 확인되지 않았습니다';
  const sigText = isCreative ? (sigAvg ? `창작 요소는 ${_toneByScore_(sigAvg, 5)} 완성도로 기록되며, 형태와 용이성, 향미, 균형, 전문성의 연결성이 함께 평가되었습니다` : '창작 메뉴는 설계 의도와 실제 향미의 연결성이 평가 기준으로 작용했습니다') : '기본 브루잉 메뉴에서는 추출 설계와 서비스 설명의 일관성이 평가 기준으로 작용했습니다';
  return _optionSet([
    `${menu} 평가는 추출 설계, 서비스 흐름, 향미 표현의 연결성을 중심으로 진행되었습니다. ${techText}. ${sensText}.`,
    `스마트태그 기준으로는 ${tagSummary}이 확인됩니다. ${sigText}. ${comments.length ? '세부 코멘트에서는 ' + comments.join(' / ') + '가 함께 기록되었습니다.' : '컵의 의도와 실제 인상이 종합 평가에 반영되었습니다.'}`,
    `유효 항목 평균 ${_fmt(overallAvg)}점의 흐름에서 추출 일관성, 향미 균형, 설명의 명확성을 함께 확인했습니다. 전체 수행은 ${_toneByScore_(overallAvg, 5)} 수준으로 평가됩니다.`
  ], _commentVariationKey_(payload, 'MOB'));
}

function generateIkrcComment(payload) {
  payload = payload || {};
  const scores = payload.scores || {};
  const intensities = payload.intensities || {};
  const tags = payload.tags || {};
  const notes = _coffeeNotes_(payload.attributeComments);
  return _conciseCommentOptions_([
    _coffeeWithNotes_(_coffeeAttributeClause_('flavor', '플레이버', scores.flavor, 10, tags, intensities.flavor), notes, ['flavor']),
    _coffeeWithNotes_(_coffeeStructure_(scores, 10, tags, intensities), notes, ['acidity', 'sweetness']),
    _coffeeWithNotes_(_coffeeAttributeClause_('mouthfeel', '마우스필', scores.mouthfeel, 10, tags, intensities.mouthfeel), notes, ['mouthfeel']),
    _coffeeWithNotes_(_coffeeAttributeClause_('cleanCup', '클린컵', scores.cleanCup, 10, tags, intensities.cleanCup), notes, ['cleanCup']),
    _coffeeWithNotes_(_coffeeConclusion_(scores, 10), notes, ['other'])
  ]);
}
