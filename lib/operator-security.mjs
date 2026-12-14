const BLOCKS_KEY = 'security.operator-ip-blocks.v1';
const DAY_MS = 86_400_000;
const WINDOW_MS = 900_000;
const DURATIONS = new Set([1, 24, 168]);
const MAX_BLOCKS = 100;
const BLOCK_CACHE_MS = 5_000;
const blockCache = new WeakMap();
const sampledEvents = new WeakMap();
const REASONS = {
  repeated_failures: '인증 실패 반복',
  unrecognized_activity: '확인되지 않은 접속',
  incident_response: '보안 사고 대응'
};
const BLOCKABLE = [
  'ADMIN_LOGIN_FAILED', 'OPERATOR_LOGIN_FAILED', 'ASSESSMENT_LOGIN_SECURITY_FAILED',
  'MFA_VERIFICATION_FAILED', 'OPERATOR_LOGIN_RATE_LIMITED', 'SECURITY_ACCESS_DENIED',
  'OPERATOR_ACCOUNT_LOGIN_FAILED','OPERATOR_ACCOUNT_SMS_FAILED','OPERATOR_ACCOUNT_EMAIL_FAILED'
];
const AUDITED = [
  ...BLOCKABLE, 'ADMIN_LOGIN_SUCCESS', 'OPERATOR_LOGIN_SUCCESS', 'ACCESS_IP_BLOCKED',
  'ACCESS_IP_BLOCK_ADDED', 'ACCESS_IP_BLOCK_REMOVED', 'LOGIN_SECURITY_CODE_CREATED',
  'LOGIN_SECURITY_CODE_CHANGED', 'LOGIN_SECURITY_CODE_DELETED', 'ADMIN_ALL_BACKUP_STARTED',
  'ADMIN_ALL_BACKUP_COMPLETED', 'MFA_ENROLLMENT_STARTED', 'MFA_ENABLED', 'MFA_DISABLED',
  'MFA_LOGIN_SUCCESS', 'MFA_RECOVERY_LOGIN', 'MFA_RECOVERY_ROTATED', 'OPERATOR_REGISTRY_CHANGED',
  'ADMIN_REGISTRY_CHANGED', 'REGISTRY_RESET', 'OPERATOR_SIGNUP_REQUESTED', 'OPERATOR_SIGNUP_APPROVED',
  'OPERATOR_ACCOUNT_ENROLLED', 'OPERATOR_PASSWORD_RECOVERED', 'OPERATOR_PASSWORD_CHANGED',
  'OPERATOR_ID_RECOVERED', 'OPERATOR_RECOVERY_EMAIL_VERIFIED',
  'OPERATOR_PASSWORD_RESET_BY_SYSTEM', 'OPERATOR_PASSWORD_ONLY_ACTIVATED', 'SITE_ICON_CHANGED', 'SITE_COPY_CHANGED'
];
const sqlList = list => list.map(() => '?').join(',');
const denial = message => ({success:false,message});
const iso = time => new Date(time).toISOString();
const clean = value => String(value ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 100);

function canonicalIp(value) {
  const address = String(value || '').trim();
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(address)) {
    const octets = address.split('.').map(Number);
    if (octets.some(n => n > 255) || octets[0] === 0 || octets[0] === 127 || octets[0] >= 224) return '';
    return octets.join('.');
  }
  if (!address.includes(':') || address.length > 45 || !/^[\da-f:.]+$/i.test(address)) return '';
  try {
    const ip = new URL('https://[' + address + ']/').hostname.slice(1,-1);
    const mapped = /^::ffff:([a-f\d]+):([a-f\d]+)$/.exec(ip);
    if (mapped) {
      const a = parseInt(mapped[1],16), b = parseInt(mapped[2],16);
      return canonicalIp([a >> 8,a & 255,b >> 8,b & 255].join('.'));
    }
    // The cross-zone Workers placeholder is shared, not an individual visitor.
    return /^(?:::|::1|ff.*|2a06:98c0:3600::103)$/.test(ip) ? '' : ip;
  } catch { return ''; }
}

export function verifiedVisitorIp(request) {
  // This app is reachable through Cloudflare Pages. Never trust forwarded IPs
  // from the caller, or build a block from a missing/shared proxy identity.
  return canonicalIp(request?.headers.get('CF-Connecting-IP'));
}

function ipFromTarget(target) {
  if (typeof target !== 'string' || !target.startsWith('ip:')) return '';
  return canonicalIp(target.slice(3));
}
function insertEvent(db, event) {
  return db.prepare('INSERT INTO security_events(action,actor_name,target,status,message,created_at) VALUES(?,?,?,?,?,?)')
    .bind(event.action, clean(event.actorName), event.ip ? 'ip:'+event.ip : '', event.status, event.message || '', event.at);
}

export async function auditOperatorAccess(db, request, action, status, actorName = '', {sample = false, message = ''} = {}) {
  const at = Date.now(), ip = verifiedVisitorIp(request);
  if (sample) {
    let recent = sampledEvents.get(db);
    if (!recent) { recent = new Map(); sampledEvents.set(db,recent); }
    const key = action+':'+ip;
    if ((recent.get(key) || 0) > at) return;
    if (recent.size >= 512) {
      for (const [entry, until] of recent) if (until <= at) recent.delete(entry);
      if (recent.size >= 512) return;
    }
    recent.set(key,at+WINDOW_MS);
  }
  try { await insertEvent(db,{action,status,actorName,ip,at:iso(at),message}).run(); }
  catch { console.error('KCL_SECURITY_AUDIT_UNAVAILABLE'); }
}

async function readBlocks(db) {
  const row = await db.prepare('SELECT setting_value FROM system_settings WHERE setting_key=?').bind(BLOCKS_KEY).first();
  const raw = row?.setting_value ?? null;
  const blocks = raw === null ? [] : JSON.parse(raw).blocks;
  if (!Array.isArray(blocks) || blocks.length > MAX_BLOCKS) throw new Error('INVALID_OPERATOR_IP_BLOCKS');
  return {raw,blocks};
}
function activeBlocks(blocks, now = Date.now()) {
  return blocks.filter(block => block?.ip && canonicalIp(block.ip) === block.ip && Date.parse(block.expiresAt) > now);
}

export async function operatorIpBlocked(db, request) {
  const ip = verifiedVisitorIp(request);
  if (!ip) return false;
  const now = Date.now();
  let entry = blockCache.get(db);
  if (!entry || entry.until <= now) {
    const stale = entry?.entries || [];
    entry = {until: now+BLOCK_CACHE_MS,entries:stale};
    const current = entry;
    entry.pending = readBlocks(db).then(result => {
      current.entries = result.blocks;
    }).catch(() => {
      // An audit lookup outage must not interrupt ongoing score submission.
      console.error('KCL_SECURITY_BLOCK_LOOKUP_UNAVAILABLE');
    }).finally(() => { current.pending = null; });
    blockCache.set(db,entry);
  }
  if (entry.pending) await entry.pending;
  return entry.entries.some(block => block?.ip === ip && Date.parse(block.expiresAt) > Date.now());
}

export async function readOperatorSecurity(db, request) {
  const [events, config] = await Promise.all([
    db.prepare(`SELECT action,status,target,CASE WHEN status='DENIED' THEN '' ELSE COALESCE(actor_name,'') END AS actorName,
      COUNT(*) AS count,MIN(created_at) AS firstAt,MAX(created_at) AS lastAt,MAX(id) AS eventId
      FROM security_events WHERE action IN (${sqlList(AUDITED)}) AND created_at>?
      GROUP BY action,status,target,actorName,CAST(strftime('%s',created_at) AS INTEGER)/900
      ORDER BY lastAt DESC,eventId DESC LIMIT 100`)
      .bind(...AUDITED,iso(Date.now()-7*DAY_MS)).all(),
    readBlocks(db)
  ]);
  const ownIp = verifiedVisitorIp(request);
  const blocks = activeBlocks(config.blocks);
  const blocked = new Set(blocks.map(block => block.ip));
  return {
    success:true, ipAvailable:!!ownIp, activeBlocks:blocks,
    events:(events.results || []).map(({target,...item}) => {
      const ip = ipFromTarget(target);
      return {...item,ip,isOwnIp:!!ip&&ip===ownIp,blocked:blocked.has(ip),
        canBlock:!!ownIp&&!!ip&&ip!==ownIp&&!blocked.has(ip)&&item.status==='DENIED'&&BLOCKABLE.includes(item.action)};
    })
  };
}

export async function changeOperatorIpBlock(db, request, actor, input, remove = false) {
  const now = Date.now(), at = iso(now), actorName = clean(actor.name);
  const ownIp = verifiedVisitorIp(request);
  let ip, eventId, hours, reason;
  if (remove) {
    ip = canonicalIp(input?.ip);
    if (!ip) return denial('해제할 주소를 다시 선택해주세요.');
  } else {
    if (!ownIp) return denial('현재 접속 IP를 확인할 수 없어 차단할 수 없습니다.');
    eventId = Number(input?.eventId);
    hours = Number(input?.hours);
    reason = Object.hasOwn(REASONS,input?.reason) ? REASONS[input.reason] : '';
    if (!Number.isSafeInteger(eventId)||eventId<1||!DURATIONS.has(hours)||!reason) return denial('접속 기록, 차단 시간, 사유를 확인해주세요.');
    const row = await db.prepare(`SELECT target FROM security_events WHERE id=? AND status='DENIED' AND created_at>?
      AND action IN (${sqlList(BLOCKABLE)})`).bind(eventId,iso(now-7*DAY_MS),...BLOCKABLE).first();
    ip = ipFromTarget(row?.target);
    if (!ip) return denial('최근 실패 기록에서 확인된 접속 IP만 차단할 수 있습니다.');
    if (ip === ownIp) return denial('현재 접속 중인 관리자의 IP는 차단할 수 없습니다.');
  }
  for (let attempt=0; attempt<3; attempt++) {
    const config = await readBlocks(db);
    const blocks = activeBlocks(config.blocks,now), existing = blocks.find(block=>block.ip===ip);
    if (remove && !existing) return denial('이미 해제되었거나 만료된 차단입니다. 목록을 새로고침해주세요.');
    if (!remove && existing) return denial('이미 차단된 IP입니다. 차단 목록을 확인해주세요.');
    if (!remove && blocks.length>=MAX_BLOCKS) return denial('활성 차단은 최대 100건입니다. 오래된 차단을 확인해주세요.');
    const next = remove ? blocks.filter(block => block.ip!==ip) :
      [...blocks,{ip,reason,actorName,eventId,createdAt:at,expiresAt:iso(now+hours*3_600_000)}];
    const encoded = JSON.stringify({revision:crypto.randomUUID(),blocks:next});
    // Update the rules and write the audit trail together. The comparison
    // prevents two administrators' concurrent changes from overwriting one another.
    const [update] = await db.batch([
      db.prepare(`INSERT INTO system_settings(setting_key,setting_value,updated_at,updated_by) VALUES(?,?,?,?)
        ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,updated_at=excluded.updated_at,updated_by=excluded.updated_by
        WHERE system_settings.setting_value IS ?`).bind(BLOCKS_KEY,encoded,at,actorName,config.raw),
      db.prepare(`INSERT INTO security_events(action,actor_name,target,status,message,created_at)
        SELECT ?,?,?,'SUCCESS',?,? WHERE EXISTS(SELECT 1 FROM system_settings WHERE setting_key=? AND setting_value=?)`)
        .bind(remove?'ACCESS_IP_BLOCK_REMOVED':'ACCESS_IP_BLOCK_ADDED',actorName,'ip:'+ip,remove?'수동 해제':reason,at,BLOCKS_KEY,encoded)
    ]);
    if (!Number(update?.meta?.changes)) continue;
    blockCache.delete(db);
    return {success:true,message:remove?'접속 차단을 해제했습니다.':'접속을 일시 차단했습니다. 다른 서버에는 최대 몇 초 뒤 반영됩니다.'};
  }
  return denial('다른 관리자가 동시에 변경했습니다. 새로고침 후 다시 시도해주세요.');
}
