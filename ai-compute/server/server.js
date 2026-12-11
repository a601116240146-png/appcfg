'use strict';
/**
 * AI 算力 - 后端服务（零第三方依赖）
 * 运行要求：Node.js >= 22.13（自带 node:sqlite）
 * 启动：node --disable-warning=ExperimentalWarning server.js
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

// ---------------- 配置 ----------------
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
// 部署在 Nginx 等反向代理后面时设为 1，才能拿到用户真实 IP
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const PUBLIC_DIR = path.join(__dirname, 'public');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const DOWNLOAD_DIR = path.join(DATA_DIR, 'download');   // 后台上传的 APK 安装包
const APK_FILE = path.join(DOWNLOAD_DIR, 'app.apk');
const MAX_APK = 200 * 1024 * 1024;

const HOUR = 3600 * 1000;
const MAX_INVITES = 10;               // 每人最多邀请 10 人
const LANGS = ['es', 'pt', 'ru', 'en'];
const ADMIN_TOKEN_TTL = 7 * 24 * HOUR;

fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });

// ---------------- 数据库 ----------------
const db = new DatabaseSync(path.join(DATA_DIR, 'app.db'));
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  pass_hash TEXT NOT NULL,
  invite_code TEXT NOT NULL UNIQUE,
  display_id TEXT,
  inviter_id INTEGER REFERENCES users(id),
  reg_ip TEXT NOT NULL,
  last_ip TEXT,
  lang TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  balance REAL NOT NULL DEFAULT 0,
  total_mined REAL NOT NULL DEFAULT 0,
  total_withdrawn REAL NOT NULL DEFAULT 0,
  mining_start INTEGER,
  mining_end INTEGER,
  last_settle INTEGER NOT NULL DEFAULT 0,
  kyc_status TEXT NOT NULL DEFAULT 'none',
  kyc_name TEXT, kyc_number TEXT, kyc_front TEXT, kyc_back TEXT, kyc_note TEXT, kyc_at INTEGER,
  created_at INTEGER NOT NULL,
  last_login INTEGER
);
CREATE INDEX IF NOT EXISTS idx_users_ip ON users(reg_ip);
CREATE INDEX IF NOT EXISTS idx_users_inviter ON users(inviter_id);
CREATE INDEX IF NOT EXISTS idx_users_kycnum ON users(kyc_number);
CREATE TABLE IF NOT EXISTS sessions(
  token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS admin_sessions(token TEXT PRIMARY KEY, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS withdrawals(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  seq INTEGER NOT NULL,
  amount REAL NOT NULL, money REAL NOT NULL, currency TEXT NOT NULL,
  bank_name TEXT NOT NULL, account_name TEXT NOT NULL, account_no TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  note TEXT, created_at INTEGER NOT NULL, handled_at INTEGER);
CREATE INDEX IF NOT EXISTS idx_wd_user ON withdrawals(user_id);
CREATE INDEX IF NOT EXISTS idx_wd_status ON withdrawals(status);
CREATE TABLE IF NOT EXISTS balance_logs(
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, delta REAL NOT NULL,
  reason TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS currencies(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE COLLATE NOCASE,   -- 货币代码，如 MXN
  symbol TEXT NOT NULL,                       -- 货币符号，如 $
  rate REAL NOT NULL,                         -- 1 点算力 = 多少该货币
  enabled INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0);
`);
// 旧版本数据库升级：提现记录保存当时的货币符号和比例
{
  const cols = db.prepare('PRAGMA table_info(withdrawals)').all().map((c) => c.name);
  if (!cols.includes('symbol')) db.exec("ALTER TABLE withdrawals ADD COLUMN symbol TEXT NOT NULL DEFAULT ''");
  if (!cols.includes('rate')) db.exec('ALTER TABLE withdrawals ADD COLUMN rate REAL NOT NULL DEFAULT 0');
}
// 用户展示 ID：随机 8 位数字（内部自增 id 不变，仅用于展示和客服查询）
{
  const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!cols.includes('display_id')) db.exec('ALTER TABLE users ADD COLUMN display_id TEXT');
  for (const u of db.prepare("SELECT id FROM users WHERE display_id IS NULL OR display_id=''").all()) {
    db.prepare('UPDATE users SET display_id=? WHERE id=?').run(newDisplayId(), u.id);
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_display ON users(display_id)');
}

const DEFAULT_SETTINGS = {
  site_name: 'vast.ai',
  default_lang: 'es',
  telegram: '',            // 客服 Telegram，例如 @mysupport 或 https://t.me/mysupport
  min_withdraw: '1',        // 最低提现算力
  session_hours: '24',      // 每次点击“开始”运行多少小时；0 = 一直运行
  max_per_ip: '3',          // 同 IP 最多注册账户数
  apk_url: '',              // APP 下载外部链接（留空则使用后台上传的安装包）
  require_app: '0',         // 开启后：只有 APP 内才能运行算力，网页会提示下载 APP
  popup_enabled: '0',       // 登录/注册后是否弹窗
  popup_title: '',          // 弹窗标题
  popup_content: '',        // 弹窗内容（后台可编辑）
  about_title: '',          // 公司背书 / 项目说明 标题
  about_content: '',        // 公司背书 / 项目说明 内容（后台可编辑）
};
for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
  db.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)').run(k, v);
}
function getSetting(k) {
  const r = db.prepare('SELECT value FROM settings WHERE key=?').get(k);
  return r ? r.value : DEFAULT_SETTINGS[k];
}
function setSetting(k, v) {
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v));
}
function num(k) { return Number(getSetting(k)) || 0; }

// 首次运行：建立默认货币（若旧版本设置过货币，沿用旧设置）
if (!db.prepare('SELECT 1 FROM currencies').get()) {
  const old = (k) => (db.prepare('SELECT value FROM settings WHERE key=?').get(k) || {}).value;
  db.prepare('INSERT INTO currencies(code,symbol,rate,enabled,sort) VALUES(?,?,?,1,0)').run(old('currency') || 'USD', '$', Number(old('rate_per_point')) || 0.01);
}
const enabledCurrencies = () => db.prepare('SELECT id,code,symbol,rate FROM currencies WHERE enabled=1 ORDER BY sort, id').all();

// ---------------- 工具函数 ----------------
class ApiError extends Error {
  constructor(status, code, params) { super(code); this.status = status; this.code = code; this.params = params || null; }
}
const fail = (status, code, params) => { throw new ApiError(status, code, params); };
const round2 = (x) => Math.floor(x * 100 + 1e-7) / 100;
const round4 = (x) => Math.floor(x * 10000 + 1e-7) / 10000;
const token = () => crypto.randomBytes(32).toString('hex');

function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const h = crypto.scryptSync(pw, salt, 32).toString('hex');
  return `${salt}:${h}`;
}
function verifyPassword(pw, stored) {
  const [salt, h] = String(stored).split(':');
  if (!salt || !h) return false;
  const a = Buffer.from(h, 'hex');
  const b = crypto.scryptSync(pw, salt, 32);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newInviteCode() {
  for (;;) {
    let c = '';
    const bytes = crypto.randomBytes(8);
    for (let i = 0; i < 8; i++) c += CODE_CHARS[bytes[i] % CODE_CHARS.length];
    if (!db.prepare('SELECT 1 FROM users WHERE invite_code=?').get(c)) return c;
  }
}

// 随机 8 位数字展示 ID（10000000–99999999，不重复）
function newDisplayId() {
  for (;;) {
    const c = String(crypto.randomInt(10000000, 100000000));
    if (!db.prepare('SELECT 1 FROM users WHERE display_id=?').get(c)) return c;
  }
}

function clientIp(req) {
  let ip = '';
  if (TRUST_PROXY) {
    ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || String(req.headers['x-real-ip'] || '').trim();
  }
  if (!ip) ip = req.socket.remoteAddress || '';
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  return ip || 'unknown';
}

function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}

// ---------------- 算力核心逻辑 ----------------
// 有效邀请人数 = 邀请的、且未被封禁的用户数
function activeInvites(uid) {
  return db.prepare("SELECT COUNT(*) c FROM users WHERE inviter_id=? AND status='active'").get(uid).c;
}
// 每小时算力 = 基础 1 + 有效邀请人数（最多 10）
function hourlyRate(u) {
  if (u.status !== 'active') return 0;
  return 1 + Math.min(activeInvites(u.id), MAX_INVITES);
}
function miningActive(u, now) {
  return !!u.mining_start && (u.mining_end == null || now < u.mining_end) && u.status === 'active';
}
// 从上次结算到 now 之间新产生的算力（不写库）
function accrued(u, now, rate) {
  if (!u.mining_start || u.status !== 'active') return 0;
  const from = Math.max(u.last_settle, u.mining_start);
  const to = u.mining_end == null ? now : Math.min(now, u.mining_end);
  if (to <= from) return 0;
  return ((to - from) / HOUR) * (rate ?? hourlyRate(u));
}
const getUser = (id) => db.prepare('SELECT * FROM users WHERE id=?').get(id);

// 结算：把已产生的算力写入余额。任何会改变“每小时算力”的操作前都必须先结算。
function settle(uid, now = Date.now()) {
  const u = getUser(uid);
  if (!u) return null;
  const add = accrued(u, now);
  db.prepare('UPDATE users SET balance=balance+?, total_mined=total_mined+?, last_settle=? WHERE id=?').run(add, add, now, uid);
  return getUser(uid);
}

// 第 N 次提现规则
function withdrawRule(u, invites, rate) {
  const used = db.prepare("SELECT COUNT(*) c FROM withdrawals WHERE user_id=? AND status IN ('approved','pending')").get(u.id).c;
  const seq = used + 1;
  const unlimited = invites >= MAX_INVITES;
  const required = unlimited ? 0 : seq === 1 ? 0 : seq === 2 ? 2 : seq === 3 ? 5 : 10;
  const cap = !unlimited && seq === 1 ? round2(24 * rate) : null; // 第一次最多 1 天的算力
  return { seq, unlimited, required_invites: required, invites, invites_ok: invites >= required, cap };
}

// ---------------- 登录失败限速 ----------------
const attempts = new Map();
function checkAttempts(key) {
  const a = attempts.get(key);
  if (a && a.count >= 10 && Date.now() - a.first < 15 * 60 * 1000) fail(429, 'TOO_MANY_ATTEMPTS');
}
function addAttempt(key) {
  const a = attempts.get(key);
  if (!a || Date.now() - a.first > 15 * 60 * 1000) attempts.set(key, { count: 1, first: Date.now() });
  else a.count++;
}
setInterval(() => { const t = Date.now(); for (const [k, a] of attempts) if (t - a.first > 15 * 60 * 1000) attempts.delete(k); }, 60 * 1000).unref();

// ---------------- 鉴权 ----------------
function bearer(req) {
  const h = String(req.headers.authorization || '');
  return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
}
function authUser(req) {
  const t = bearer(req);
  if (!t) fail(401, 'UNAUTHORIZED');
  const s = db.prepare('SELECT user_id FROM sessions WHERE token=?').get(t);
  if (!s) fail(401, 'UNAUTHORIZED');
  const u = getUser(s.user_id);
  if (!u) fail(401, 'UNAUTHORIZED');
  if (u.status !== 'active') { db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id); fail(403, 'BANNED'); }
  return u;
}
function authAdmin(req) {
  const t = bearer(req);
  const s = t && db.prepare('SELECT created_at FROM admin_sessions WHERE token=?').get(t);
  if (!s || Date.now() - s.created_at > ADMIN_TOKEN_TTL) fail(401, 'UNAUTHORIZED');
}

// 首次启动生成管理员密码
(function initAdmin() {
  if (db.prepare("SELECT 1 FROM settings WHERE key='admin_pass'").get()) return;
  const pw = process.env.ADMIN_PASSWORD || crypto.randomBytes(6).toString('base64url');
  setSetting('admin_pass', hashPassword(pw));
  const f = path.join(DATA_DIR, 'admin-initial-password.txt');
  fs.writeFileSync(f, `后台初始密码: ${pw}\n登录后请在“系统设置”中修改，并删除本文件。\n`);
  console.log(`\n==== 后台初始密码: ${pw} （已写入 ${f}）====\n`);
})();

// ---------------- 用户端接口 ----------------
function publicConfig() {
  return {
    site_name: getSetting('site_name'),
    default_lang: getSetting('default_lang'),
    telegram: telegramUrl(getSetting('telegram')),
    currencies: enabledCurrencies(),
    min_withdraw: num('min_withdraw'),
    session_hours: num('session_hours'),
    max_invites: MAX_INVITES,
    apk_url: apkUrl(),
    require_app: getSetting('require_app') === '1',
    popup: {
      enabled: getSetting('popup_enabled') === '1' && !!getSetting('popup_content').trim(),
      title: getSetting('popup_title'),
      content: getSetting('popup_content'),
    },
    about: { title: getSetting('about_title'), content: getSetting('about_content') },
  };
}
function apkInfo() {
  try { const st = fs.statSync(APK_FILE); return { exists: true, size: st.size, mtime: Math.floor(st.mtimeMs) }; }
  catch { return { exists: false }; }
}
// 优先使用后台填写的外部下载链接，否则使用上传到服务器的安装包（带版本号防止缓存旧包）
function apkUrl() {
  const ext = String(getSetting('apk_url') || '').trim();
  if (ext) return ext;
  const a = apkInfo();
  return a.exists ? '/download/app.apk?v=' + a.mtime : '';
}
function telegramUrl(v) {
  v = String(v || '').trim();
  if (!v) return '';
  if (/^(https?:\/\/|tg:\/\/)/i.test(v)) return v;
  return 'https://t.me/' + v.replace(/^@/, '');
}

function meData(uid) {
  const now = Date.now();
  const u = getUser(uid);
  const invites = activeInvites(u.id);
  const rate = hourlyRate(u);
  const active = miningActive(u, now);
  const pending = db.prepare("SELECT id, amount, created_at FROM withdrawals WHERE user_id=? AND status='pending'").get(u.id) || null;
  return {
    server_now: now,
    user: { id: u.id, display_id: u.display_id, username: u.username, invite_code: u.invite_code, lang: u.lang, created_at: u.created_at },
    balance: round4(u.balance + accrued(u, now, rate)),
    rate, invites, max_invites: MAX_INVITES,
    mining: { active, start: u.mining_start, end: u.mining_end },
    kyc: { status: u.kyc_status, note: u.kyc_note || '', name: u.kyc_name || '' },
    withdraw: { ...withdrawRule(u, invites, rate), pending },
    totals: { mined: round4(u.total_mined + accrued(u, now, rate)), withdrawn: round2(u.total_withdrawn) },
  };
}

const USERNAME_RE = /^[A-Za-z0-9_]{4,20}$/;

const routes = [];
const route = (method, pattern, handler, opts = {}) => routes.push({ method, pattern, handler, opts });

route('GET', '/api/config', () => publicConfig());

route('POST', '/api/register', (req, body) => {
  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  const code = String(body.invite_code || '').trim().toUpperCase();
  const lang = LANGS.includes(body.lang) ? body.lang : null; // 为空表示跟随后台默认语言
  if (!USERNAME_RE.test(username)) fail(400, 'USERNAME_INVALID');
  if (password.length < 6 || password.length > 32) fail(400, 'PASSWORD_INVALID');
  const ip = clientIp(req);

  return tx(() => {
    if (db.prepare('SELECT 1 FROM users WHERE username=?').get(username)) fail(400, 'USERNAME_TAKEN');
    const ipCount = db.prepare('SELECT COUNT(*) c FROM users WHERE reg_ip=?').get(ip).c;
    if (ipCount >= num('max_per_ip')) fail(400, 'IP_LIMIT');
    let inviter = null;
    if (code) {
      inviter = db.prepare('SELECT * FROM users WHERE invite_code=?').get(code);
      if (!inviter || inviter.status !== 'active') fail(400, 'INVITE_INVALID');
      if (activeInvites(inviter.id) >= MAX_INVITES) fail(400, 'INVITE_FULL');
      settle(inviter.id); // 邀请人算力即将 +1/小时，先结算旧速率
    }
    const now = Date.now();
    const r = db.prepare(`INSERT INTO users(username,pass_hash,invite_code,display_id,inviter_id,reg_ip,last_ip,lang,created_at,last_login,last_settle)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(username, hashPassword(password), newInviteCode(), newDisplayId(), inviter ? inviter.id : null, ip, ip, lang, now, now, now);
    const t = token();
    db.prepare('INSERT INTO sessions(token,user_id,created_at) VALUES(?,?,?)').run(t, Number(r.lastInsertRowid), now);
    return { token: t };
  });
});

route('POST', '/api/login', (req, body) => {
  const ip = clientIp(req);
  checkAttempts('u:' + ip);
  const username = String(body.username || '').trim();
  const u = db.prepare('SELECT * FROM users WHERE username=?').get(username);
  if (!u || !verifyPassword(String(body.password || ''), u.pass_hash)) { addAttempt('u:' + ip); fail(400, 'LOGIN_FAILED'); }
  if (u.status !== 'active') fail(403, 'BANNED');
  const t = token();
  db.prepare('INSERT INTO sessions(token,user_id,created_at) VALUES(?,?,?)').run(t, u.id, Date.now());
  db.prepare('UPDATE users SET last_login=?, last_ip=? WHERE id=?').run(Date.now(), ip, u.id);
  return { token: t };
});

route('POST', '/api/logout', (req) => {
  db.prepare('DELETE FROM sessions WHERE token=?').run(bearer(req));
  return { ok: true };
});

route('GET', '/api/me', (req) => meData(authUser(req).id));

route('POST', '/api/lang', (req, body) => {
  const u = authUser(req);
  if (!LANGS.includes(body.lang)) fail(400, 'BAD_REQUEST');
  db.prepare('UPDATE users SET lang=? WHERE id=?').run(body.lang, u.id);
  return { ok: true };
});

route('POST', '/api/mining/start', (req) => {
  const u0 = authUser(req);
  // 开启“必须用 APP”时，只有 APP 内（UA 带 AIComputeApp 标识）才能运行算力
  if (getSetting('require_app') === '1' && !/AIComputeApp/i.test(String(req.headers['user-agent'] || ''))) fail(403, 'APP_REQUIRED');
  return tx(() => {
    const now = Date.now();
    const u = settle(u0.id, now); // 把上一轮的收益先结算掉
    if (miningActive(u, now)) fail(400, 'MINING_ACTIVE');
    const hours = num('session_hours');
    const end = hours > 0 ? now + hours * HOUR : null;
    db.prepare('UPDATE users SET mining_start=?, mining_end=?, last_settle=? WHERE id=?').run(now, end, now, u.id);
    return meData(u.id);
  });
});

route('GET', '/api/invites', (req) => {
  const u = authUser(req);
  const rows = db.prepare('SELECT username, status, created_at FROM users WHERE inviter_id=? ORDER BY id DESC').all(u.id);
  return rows.map((r) => ({
    username: r.username.length <= 3 ? r.username[0] + '**' : r.username.slice(0, 2) + '***' + r.username.slice(-1),
    active: r.status === 'active', created_at: r.created_at,
  }));
});

function saveImage(dataUrl) {
  const m = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) fail(400, 'IMAGE_INVALID');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length < 1000 || buf.length > 5 * 1024 * 1024) fail(400, 'IMAGE_INVALID');
  const isJpg = buf[0] === 0xff && buf[1] === 0xd8;
  const isPng = buf[0] === 0x89 && buf[1] === 0x50;
  const isWebp = buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP';
  if (!isJpg && !isPng && !isWebp) fail(400, 'IMAGE_INVALID');
  const name = crypto.randomBytes(16).toString('hex') + (isJpg ? '.jpg' : isPng ? '.png' : '.webp');
  fs.writeFileSync(path.join(UPLOAD_DIR, name), buf);
  return name;
}
function removeImage(name) {
  if (name && /^[a-f0-9]{32}\.(jpg|png|webp)$/.test(name)) fs.rm(path.join(UPLOAD_DIR, name), { force: true }, () => {});
}

route('POST', '/api/kyc', (req, body) => {
  const u = authUser(req);
  if (u.kyc_status === 'pending') fail(400, 'KYC_PENDING');
  if (u.kyc_status === 'approved') fail(400, 'KYC_DONE');
  const name = String(body.real_name || '').trim();
  const number = String(body.id_number || '').trim().toUpperCase().replace(/\s+/g, '');
  if (name.length < 2 || name.length > 80 || number.length < 4 || number.length > 40) fail(400, 'KYC_INVALID');
  // 同一个证件号只能用于一个账户（防一人多号）
  const dup = db.prepare("SELECT 1 FROM users WHERE kyc_number=? AND id<>? AND kyc_status IN ('pending','approved')").get(number, u.id);
  if (dup) fail(400, 'KYC_ID_USED');
  const front = saveImage(body.front);
  let back;
  try { back = saveImage(body.back); } catch (e) { removeImage(front); throw e; }
  removeImage(u.kyc_front); removeImage(u.kyc_back);
  db.prepare("UPDATE users SET kyc_status='pending', kyc_name=?, kyc_number=?, kyc_front=?, kyc_back=?, kyc_note=NULL, kyc_at=? WHERE id=?")
    .run(name, number, front, back, Date.now(), u.id);
  return meData(u.id);
}, { maxBody: 14 * 1024 * 1024 });

route('POST', '/api/withdraw', (req, body) => {
  const u0 = authUser(req);
  const amount = round2(Number(body.amount));
  const bank = String(body.bank_name || '').trim();
  const accName = String(body.account_name || '').trim();
  const accNo = String(body.account_no || '').trim();
  if (!Number.isFinite(amount) || amount <= 0) fail(400, 'AMOUNT_INVALID');
  if (!bank || !accName || !accNo || bank.length > 100 || accName.length > 100 || accNo.length > 60) fail(400, 'BANK_INVALID');

  return tx(() => {
    const now = Date.now();
    const u = settle(u0.id, now);
    if (u.kyc_status !== 'approved') fail(400, 'KYC_REQUIRED');
    if (db.prepare("SELECT 1 FROM withdrawals WHERE user_id=? AND status='pending'").get(u.id)) fail(400, 'WITHDRAW_PENDING');
    const invites = activeInvites(u.id);
    const rule = withdrawRule(u, invites, hourlyRate(u));
    if (!rule.invites_ok) fail(400, 'WITHDRAW_INVITES', { need: rule.required_invites, have: invites, seq: rule.seq });
    const min = num('min_withdraw');
    if (amount < min) fail(400, 'WITHDRAW_MIN', { min });
    if (rule.cap != null && amount > rule.cap + 1e-9) fail(400, 'WITHDRAW_CAP', { cap: rule.cap });
    if (amount > u.balance + 1e-9) fail(400, 'BALANCE_LOW');
    const cur = db.prepare('SELECT * FROM currencies WHERE id=? AND enabled=1').get(Number(body.currency_id) || 0);
    if (!cur) fail(400, 'CURRENCY_INVALID');
    const money = round2(amount * cur.rate);
    db.prepare('UPDATE users SET balance=balance-? WHERE id=?').run(amount, u.id);
    db.prepare(`INSERT INTO withdrawals(user_id,seq,amount,money,currency,symbol,rate,bank_name,account_name,account_no,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(u.id, rule.seq, amount, money, cur.code, cur.symbol, cur.rate, bank, accName, accNo, now);
    db.prepare('INSERT INTO balance_logs(user_id,delta,reason,created_at) VALUES(?,?,?,?)').run(u.id, -amount, 'withdraw', now);
    return meData(u.id);
  });
});

route('GET', '/api/withdrawals', (req) => {
  const u = authUser(req);
  return db.prepare('SELECT id,seq,amount,money,currency,symbol,rate,bank_name,account_no,status,note,created_at,handled_at FROM withdrawals WHERE user_id=? ORDER BY id DESC LIMIT 100')
    .all(u.id).map((w) => ({ ...w, account_no: maskAcc(w.account_no) }));
});
const maskAcc = (s) => (s.length <= 4 ? s : '****' + s.slice(-4));

// ---------------- 后台接口 ----------------
route('POST', '/admin/api/login', (req, body) => {
  const key = 'a:' + clientIp(req);
  checkAttempts(key);
  if (!verifyPassword(String(body.password || ''), getSetting('admin_pass'))) { addAttempt(key); fail(400, 'LOGIN_FAILED'); }
  const t = token();
  db.prepare('DELETE FROM admin_sessions WHERE created_at<?').run(Date.now() - ADMIN_TOKEN_TTL);
  db.prepare('INSERT INTO admin_sessions(token,created_at) VALUES(?,?)').run(t, Date.now());
  return { token: t };
}, { public: true });

route('POST', '/admin/api/logout', (req) => { db.prepare('DELETE FROM admin_sessions WHERE token=?').run(bearer(req)); return { ok: true }; });

route('POST', '/admin/api/password', (req, body) => {
  if (!verifyPassword(String(body.old || ''), getSetting('admin_pass'))) fail(400, 'OLD_PASSWORD_WRONG');
  const pw = String(body.new || '');
  if (pw.length < 8) fail(400, 'PASSWORD_TOO_SHORT');
  setSetting('admin_pass', hashPassword(pw));
  db.prepare('DELETE FROM admin_sessions WHERE token<>?').run(bearer(req));
  fs.rm(path.join(DATA_DIR, 'admin-initial-password.txt'), { force: true }, () => {});
  return { ok: true };
});

route('GET', '/admin/api/poll', () => {
  const w = db.prepare("SELECT COUNT(*) c, MAX(id) m FROM withdrawals WHERE status='pending'").get();
  const k = db.prepare("SELECT COUNT(*) c, MAX(kyc_at) m FROM users WHERE kyc_status='pending'").get();
  return { pending_withdrawals: w.c, latest_withdraw_id: w.m || 0, pending_kyc: k.c, latest_kyc_at: k.m || 0 };
});

route('GET', '/admin/api/stats', () => {
  const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
  const g = (sql, ...a) => db.prepare(sql).get(...a);
  return {
    users: g('SELECT COUNT(*) c FROM users').c,
    today: g('SELECT COUNT(*) c FROM users WHERE created_at>=?', dayStart.getTime()).c,
    banned: g("SELECT COUNT(*) c FROM users WHERE status='banned'").c,
    sameip_groups: g('SELECT COUNT(*) c FROM (SELECT reg_ip FROM users GROUP BY reg_ip HAVING COUNT(*)>1)').c,
    sameip_users: g('SELECT COUNT(*) c FROM users WHERE reg_ip IN (SELECT reg_ip FROM users GROUP BY reg_ip HAVING COUNT(*)>1)').c,
    pending_kyc: g("SELECT COUNT(*) c FROM users WHERE kyc_status='pending'").c,
    pending_withdrawals: g("SELECT COUNT(*) c FROM withdrawals WHERE status='pending'").c,
    approved_money: db.prepare("SELECT currency, MAX(symbol) symbol, ROUND(SUM(money),2) total FROM withdrawals WHERE status='approved' GROUP BY currency ORDER BY total DESC").all(),
  };
});

const USER_COLS = `u.id,u.display_id,u.username,u.invite_code,u.reg_ip,u.last_ip,u.status,u.balance,u.mining_start,u.mining_end,u.last_settle,
  u.kyc_status,u.created_at,u.last_login,u.total_withdrawn,u.lang,
  (SELECT username FROM users i WHERE i.id=u.inviter_id) inviter,
  (SELECT COUNT(*) FROM users i WHERE i.inviter_id=u.id AND i.status='active') invites,
  (SELECT COUNT(*) FROM users s WHERE s.reg_ip=u.reg_ip) ip_count,
  (SELECT COUNT(*) FROM withdrawals w WHERE w.user_id=u.id AND w.status='approved') wd_count`;

function decorateUser(r, now) {
  const rate = r.status === 'active' ? 1 + Math.min(r.invites, MAX_INVITES) : 0;
  return { ...r, rate, balance: round4(r.balance + accrued(r, now, rate)), mining: miningActive(r, now), same_ip: r.ip_count > 1 };
}

route('GET', '/admin/api/users', (req, body, q) => {
  const where = [];
  const args = [];
  if (q.q) { where.push('(u.username LIKE ? OR u.invite_code=? OR u.display_id=? OR u.reg_ip=? OR u.last_ip=?)'); args.push(`%${q.q}%`, q.q.toUpperCase(), q.q.replace(/\D/g, ''), q.q, q.q); }
  if (q.filter === 'sameip') where.push('u.reg_ip IN (SELECT reg_ip FROM users GROUP BY reg_ip HAVING COUNT(*)>1)');
  if (q.filter === 'banned') where.push("u.status='banned'");
  if (q.filter === 'kyc') where.push("u.kyc_status='approved'");
  if (q.ip) { where.push('u.reg_ip=?'); args.push(q.ip); }
  const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const page = Math.max(1, parseInt(q.page) || 1);
  const size = 50;
  const order = q.filter === 'sameip' ? 'ORDER BY u.reg_ip, u.id' : 'ORDER BY u.id DESC';
  const total = db.prepare(`SELECT COUNT(*) c FROM users u ${w}`).get(...args).c;
  const now = Date.now();
  const rows = db.prepare(`SELECT ${USER_COLS} FROM users u ${w} ${order} LIMIT ? OFFSET ?`).all(...args, size, (page - 1) * size).map((r) => decorateUser(r, now));
  return { total, page, size, rows };
});

route('GET', /^\/admin\/api\/users\/(\d+)$/, (req, body, q, m) => {
  const id = Number(m[1]);
  const now = Date.now();
  const r = db.prepare(`SELECT ${USER_COLS}, u.kyc_name, u.kyc_number, u.kyc_note FROM users u WHERE u.id=?`).get(id);
  if (!r) fail(404, 'NOT_FOUND');
  return {
    user: decorateUser(r, now),
    same_ip_users: db.prepare(`SELECT ${USER_COLS} FROM users u WHERE u.reg_ip=? AND u.id<>? ORDER BY u.id`).all(r.reg_ip, id).map((x) => decorateUser(x, now)),
    invitees: db.prepare(`SELECT ${USER_COLS} FROM users u WHERE u.inviter_id=? ORDER BY u.id`).all(id).map((x) => decorateUser(x, now)),
    withdrawals: db.prepare('SELECT * FROM withdrawals WHERE user_id=? ORDER BY id DESC').all(id),
    logs: db.prepare('SELECT * FROM balance_logs WHERE user_id=? ORDER BY id DESC LIMIT 50').all(id),
  };
});

// 封禁 / 解封（封禁 = 取消所有资格：停止算力、驳回待审核提现、强制下线）
function setBanned(id, banned) {
  const u = getUser(id);
  if (!u) fail(404, 'NOT_FOUND');
  const now = Date.now();
  if (banned && u.status === 'active') {
    if (u.inviter_id) settle(u.inviter_id, now); // 邀请人的有效邀请数会 -1
    settle(id, now);
    const end = miningActive(u, now) ? now : u.mining_end;
    db.prepare("UPDATE users SET status='banned', mining_end=? WHERE id=?").run(end, id);
    for (const w of db.prepare("SELECT * FROM withdrawals WHERE user_id=? AND status='pending'").all(id)) {
      db.prepare("UPDATE withdrawals SET status='rejected', note=?, handled_at=? WHERE id=?").run('账户已封禁 / Account banned', now, w.id);
      db.prepare('UPDATE users SET balance=balance+? WHERE id=?').run(w.amount, id);
      db.prepare('INSERT INTO balance_logs(user_id,delta,reason,created_at) VALUES(?,?,?,?)').run(id, w.amount, 'withdraw_rejected', now);
    }
    // 会话保留：用户下次请求时收到 BANNED 提示并被强制下线
  } else if (!banned && u.status === 'banned') {
    if (u.inviter_id) {
      const inv = getUser(u.inviter_id);
      // 解封时若邀请人已满 10 人，不再增加其算力（activeInvites 上限计算会自动封顶）
      if (inv) settle(inv.id, now);
    }
    db.prepare("UPDATE users SET status='active', last_settle=? WHERE id=?").run(now, id);
  }
}
route('POST', /^\/admin\/api\/users\/(\d+)\/ban$/, (req, body, q, m) => tx(() => { setBanned(Number(m[1]), !!body.banned); return { ok: true }; }));

route('POST', '/admin/api/ipban', (req, body) => tx(() => {
  const ip = String(body.ip || '');
  const ids = db.prepare('SELECT id FROM users WHERE reg_ip=?').all(ip).map((r) => r.id);
  for (const id of ids) setBanned(id, !!body.banned);
  return { ok: true, count: ids.length };
}));

route('POST', /^\/admin\/api\/users\/(\d+)\/password$/, (req, body, q, m) => {
  const pw = String(body.password || '');
  if (pw.length < 6 || pw.length > 32) fail(400, 'PASSWORD_INVALID');
  const id = Number(m[1]);
  if (!getUser(id)) fail(404, 'NOT_FOUND');
  db.prepare('UPDATE users SET pass_hash=? WHERE id=?').run(hashPassword(pw), id);
  db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
  return { ok: true };
});

route('POST', /^\/admin\/api\/users\/(\d+)\/adjust$/, (req, body, q, m) => tx(() => {
  const id = Number(m[1]);
  const delta = round2(Number(body.delta));
  if (!Number.isFinite(delta) || delta === 0) fail(400, 'AMOUNT_INVALID');
  const u = settle(id);
  if (!u) fail(404, 'NOT_FOUND');
  if (u.balance + delta < -1e-9) fail(400, 'BALANCE_LOW');
  db.prepare('UPDATE users SET balance=MAX(0,balance+?) WHERE id=?').run(delta, id);
  db.prepare('INSERT INTO balance_logs(user_id,delta,reason,created_at) VALUES(?,?,?,?)').run(id, delta, 'admin: ' + String(body.note || '').slice(0, 100), Date.now());
  return { ok: true };
}));

route('GET', '/admin/api/ipgroups', () => {
  const groups = db.prepare(`SELECT reg_ip ip, COUNT(*) c, SUM(status='banned') banned, MAX(created_at) last
    FROM users GROUP BY reg_ip HAVING COUNT(*)>1 ORDER BY c DESC, last DESC LIMIT 500`).all();
  const now = Date.now();
  return groups.map((g) => ({
    ...g, users: db.prepare(`SELECT ${USER_COLS} FROM users u WHERE u.reg_ip=? ORDER BY u.id`).all(g.ip).map((r) => decorateUser(r, now)),
  }));
});

route('GET', '/admin/api/kyc', (req, body, q) => {
  const status = ['pending', 'approved', 'rejected'].includes(q.status) ? q.status : 'pending';
  return db.prepare(`SELECT u.id,u.username,u.reg_ip,u.kyc_name,u.kyc_number,u.kyc_note,u.kyc_at,u.status,
      (SELECT COUNT(*) FROM users s WHERE s.reg_ip=u.reg_ip) ip_count,
      (SELECT COUNT(*) FROM users d WHERE d.kyc_number=u.kyc_number AND d.id<>u.id) dup_count
    FROM users u WHERE u.kyc_status=? ORDER BY u.kyc_at ${status === 'pending' ? 'ASC' : 'DESC'} LIMIT 200`).all(status);
});

route('POST', /^\/admin\/api\/kyc\/(\d+)$/, (req, body, q, m) => {
  const u = getUser(Number(m[1]));
  if (!u) fail(404, 'NOT_FOUND');
  if (u.kyc_status !== 'pending') fail(400, 'NOT_PENDING');
  if (body.action === 'approve') {
    if (db.prepare("SELECT 1 FROM users WHERE kyc_number=? AND id<>? AND kyc_status='approved'").get(u.kyc_number, u.id)) fail(400, 'KYC_ID_USED');
    db.prepare("UPDATE users SET kyc_status='approved', kyc_note=NULL WHERE id=?").run(u.id);
  } else if (body.action === 'reject') {
    db.prepare("UPDATE users SET kyc_status='rejected', kyc_note=? WHERE id=?").run(String(body.note || '').slice(0, 200), u.id);
  } else fail(400, 'BAD_REQUEST');
  return { ok: true };
});

route('GET', /^\/admin\/api\/kyc-image\/(\d+)\/(front|back)$/, (req, body, q, m, res) => {
  const u = getUser(Number(m[1]));
  const name = u && (m[2] === 'front' ? u.kyc_front : u.kyc_back);
  if (!name || !/^[a-f0-9]{32}\.(jpg|png|webp)$/.test(name)) fail(404, 'NOT_FOUND');
  const file = path.join(UPLOAD_DIR, name);
  if (!fs.existsSync(file)) fail(404, 'NOT_FOUND');
  const type = name.endsWith('.png') ? 'image/png' : name.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'private, no-store' });
  fs.createReadStream(file).pipe(res);
  return undefined; // 已自行响应
}, { raw: true });

route('GET', '/admin/api/withdrawals', (req, body, q) => {
  const st = ['pending', 'approved', 'rejected'].includes(q.status) ? q.status : null;
  const rows = db.prepare(`SELECT w.*, u.username, u.reg_ip, u.kyc_name, u.status user_status,
      (SELECT COUNT(*) FROM users s WHERE s.reg_ip=u.reg_ip) ip_count,
      (SELECT COUNT(*) FROM users i WHERE i.inviter_id=u.id AND i.status='active') invites
    FROM withdrawals w JOIN users u ON u.id=w.user_id ${st ? 'WHERE w.status=?' : ''}
    ORDER BY w.id ${st === 'pending' ? 'ASC' : 'DESC'} LIMIT 300`).all(...(st ? [st] : []));
  return rows;
});

route('POST', /^\/admin\/api\/withdrawals\/(\d+)$/, (req, body, q, m) => tx(() => {
  const w = db.prepare('SELECT * FROM withdrawals WHERE id=?').get(Number(m[1]));
  if (!w) fail(404, 'NOT_FOUND');
  if (w.status !== 'pending') fail(400, 'NOT_PENDING');
  const now = Date.now();
  const note = String(body.note || '').slice(0, 200);
  if (body.action === 'approve') {
    db.prepare("UPDATE withdrawals SET status='approved', note=?, handled_at=? WHERE id=?").run(note || null, now, w.id);
    db.prepare('UPDATE users SET total_withdrawn=total_withdrawn+? WHERE id=?').run(w.amount, w.user_id);
  } else if (body.action === 'reject') {
    db.prepare("UPDATE withdrawals SET status='rejected', note=?, handled_at=? WHERE id=?").run(note || null, now, w.id);
    db.prepare('UPDATE users SET balance=balance+? WHERE id=?').run(w.amount, w.user_id); // 驳回退回算力
    db.prepare('INSERT INTO balance_logs(user_id,delta,reason,created_at) VALUES(?,?,?,?)').run(w.user_id, w.amount, 'withdraw_rejected', now);
  } else fail(400, 'BAD_REQUEST');
  return { ok: true };
}));

route('GET', '/admin/api/currencies', () => db.prepare('SELECT * FROM currencies ORDER BY sort, id').all());

// 新增或修改货币（修改比例立即生效；已提交的提现按提交时的比例，不受影响）
route('POST', '/admin/api/currencies', (req, body) => {
  const code = String(body.code || '').trim().toUpperCase();
  const symbol = String(body.symbol || '').trim();
  const rate = Number(body.rate);
  const enabled = body.enabled === false || body.enabled === 0 || body.enabled === '0' ? 0 : 1;
  const sort = Number(body.sort) || 0;
  if (!/^[A-Z0-9]{2,10}$/.test(code)) fail(400, 'BAD_CODE');
  if (!symbol || symbol.length > 6) fail(400, 'BAD_SYMBOL');
  if (!Number.isFinite(rate) || rate <= 0) fail(400, 'BAD_RATE');
  const dup = db.prepare('SELECT id FROM currencies WHERE code=?').get(code);
  const id = Number(body.id) || 0;
  if (dup && dup.id !== id) fail(400, 'CODE_EXISTS');
  if (id) {
    if (!db.prepare('SELECT 1 FROM currencies WHERE id=?').get(id)) fail(404, 'NOT_FOUND');
    if (!enabled && !db.prepare('SELECT 1 FROM currencies WHERE enabled=1 AND id<>?').get(id)) fail(400, 'LAST_CURRENCY');
    db.prepare('UPDATE currencies SET code=?, symbol=?, rate=?, enabled=?, sort=? WHERE id=?').run(code, symbol, rate, enabled, sort, id);
  } else {
    db.prepare('INSERT INTO currencies(code,symbol,rate,enabled,sort) VALUES(?,?,?,?,?)').run(code, symbol, rate, enabled, sort);
  }
  return db.prepare('SELECT * FROM currencies ORDER BY sort, id').all();
});

route('POST', /^\/admin\/api\/currencies\/(\d+)\/delete$/, (req, body, q, m) => {
  const id = Number(m[1]);
  if (!db.prepare('SELECT 1 FROM currencies WHERE enabled=1 AND id<>?').get(id)) fail(400, 'LAST_CURRENCY');
  db.prepare('DELETE FROM currencies WHERE id=?').run(id); // 历史提现记录已保存货币代码和符号，删除不影响
  return db.prepare('SELECT * FROM currencies ORDER BY sort, id').all();
});

route('GET', '/admin/api/apk', () => ({ ...apkInfo(), url: apkUrl() }));

// 上传 APK：请求体直接是文件二进制内容
route('POST', '/admin/api/apk', (req, buf) => {
  if (!Buffer.isBuffer(buf) || buf.length < 1024) fail(400, 'APK_INVALID');
  if (buf[0] !== 0x50 || buf[1] !== 0x4b) fail(400, 'APK_INVALID'); // APK 本质是 zip，以 PK 开头
  if (!buf.includes(Buffer.from('AndroidManifest.xml'))) fail(400, 'APK_INVALID');
  const tmp = APK_FILE + '.tmp';
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, APK_FILE);
  return { ...apkInfo(), url: apkUrl() };
}, { rawBody: true, maxBody: MAX_APK });

route('POST', '/admin/api/apk/delete', () => {
  fs.rmSync(APK_FILE, { force: true });
  return { ...apkInfo(), url: apkUrl() };
});

route('GET', '/admin/api/settings', () => {
  const o = {};
  for (const k of Object.keys(DEFAULT_SETTINGS)) o[k] = getSetting(k);
  return o;
});

route('POST', '/admin/api/settings', (req, body) => {
  const s = {};
  for (const k of Object.keys(DEFAULT_SETTINGS)) if (body[k] !== undefined) s[k] = String(body[k]).trim();
  if (s.default_lang !== undefined && !LANGS.includes(s.default_lang)) fail(400, 'BAD_LANG');
  for (const k of ['min_withdraw', 'session_hours', 'max_per_ip']) {
    if (s[k] !== undefined && !(Number.isFinite(Number(s[k])) && Number(s[k]) >= 0)) fail(400, 'BAD_NUMBER');
  }
  if (s.max_per_ip !== undefined && Number(s.max_per_ip) < 1) fail(400, 'BAD_NUMBER');
  if (s.site_name !== undefined && (!s.site_name || s.site_name.length > 40)) fail(400, 'BAD_NAME');
  if (s.apk_url && !/^https?:\/\/\S+$/i.test(s.apk_url)) fail(400, 'BAD_URL');
  if (s.popup_enabled !== undefined && !['0', '1'].includes(s.popup_enabled)) fail(400, 'BAD_NUMBER');
  if (s.require_app !== undefined && !['0', '1'].includes(s.require_app)) fail(400, 'BAD_NUMBER');
  for (const k of ['popup_title', 'about_title']) if (s[k] !== undefined && s[k].length > 120) fail(400, 'TOO_LONG');
  for (const k of ['popup_content', 'about_content']) if (s[k] !== undefined && s[k].length > 8000) fail(400, 'TOO_LONG');
  // 修改“每次运行小时数”前，不影响已经在运行的用户（他们按开始时的结束时间计算）
  for (const [k, v] of Object.entries(s)) setSetting(k, v);
  return { ok: true };
});

// ---------------- HTTP 服务 ----------------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };

function sendJson(res, status, obj) {
  const b = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(b);
}

function readRaw(req, max) {
  return new Promise((resolve, reject) => {
    const len = Number(req.headers['content-length'] || 0);
    if (len > max) { reject(new ApiError(413, 'TOO_LARGE')); req.resume(); return; }
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > max) { reject(new ApiError(413, 'TOO_LARGE')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendApk(req, res, versioned) {
  const a = apkInfo();
  if (!a.exists) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('APK not uploaded'); }
  const name = (String(getSetting('site_name')).replace(/[^A-Za-z0-9_.-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '') || 'app') + '.apk';
  res.writeHead(200, {
    'Content-Type': 'application/vnd.android.package-archive',
    'Content-Length': a.size,
    'Content-Disposition': `attachment; filename="${name}"`,
    // 带版本号的地址内容永远不变，允许 Cloudflare/浏览器长期缓存，节省服务器带宽
    'Cache-Control': versioned ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(APK_FILE).pipe(res);
}

function readBody(req, max) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > max) { reject(new ApiError(413, 'TOO_LARGE')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { const o = JSON.parse(Buffer.concat(chunks).toString('utf8')); resolve(o && typeof o === 'object' ? o : {}); }
      catch { reject(new ApiError(400, 'BAD_JSON')); }
    });
    req.on('error', reject);
  });
}

// 每次重启（即每次部署更新）都变化，用于给网页引用的 js/css/图标自动加版本号，
// 这样更新后浏览器和 Cloudflare 会自动拉取新文件，不需要手动清缓存。
const BUILD_VERSION = String(Date.now());

// 读取 HTML，给本地静态资源链接追加 ?v=版本号；HTML 本身禁止缓存，始终最新
function sendHtml(res, file) {
  fs.readFile(file, 'utf8', (err, html) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    html = html.replace(/(src|href)="(\/[^"?]+\.(?:js|css|svg|webmanifest))"/g, `$1="$2?v=${BUILD_VERSION}"`);
    res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store', 'X-Build': BUILD_VERSION });
    res.end(html);
  });
}

function serveStatic(req, res, pathname) {
  if (pathname === '/admin') { res.writeHead(301, { Location: '/admin/' }); return res.end(); }
  let rel = decodeURIComponent(pathname);
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end(); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      // 用户端单页应用：未知路径回到首页
      const fallback = rel.startsWith('/admin/') ? path.join(PUBLIC_DIR, 'admin/index.html') : path.join(PUBLIC_DIR, 'index.html');
      if (path.extname(rel)) { res.writeHead(404); return res.end('Not found'); }
      return sendHtml(res, fallback);
    }
    const ext = path.extname(file);
    if (ext === '.html') return sendHtml(res, file);
    // 带 ?v= 版本号的资源可长期缓存；没有版本号的按 5 分钟
    const versioned = /[?&]v=/.test(req.url || '');
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': versioned ? 'public, max-age=31536000, immutable' : 'public, max-age=300' });
    fs.createReadStream(file).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  if (!p.startsWith('/api/') && !p.startsWith('/admin/api/')) {
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    if (p === '/download/app.apk') return sendApk(req, res, url.searchParams.has('v'));
    return serveStatic(req, res, p);
  }
  try {
    let found = null, match = null;
    for (const r of routes) {
      if (r.method !== req.method) continue;
      if (typeof r.pattern === 'string' ? r.pattern === p : (match = r.pattern.exec(p))) { found = r; break; }
    }
    if (!found) fail(404, 'NOT_FOUND');
    if (p.startsWith('/admin/api/') && !found.opts.public) authAdmin(req);
    const body = req.method !== 'POST' ? {} : found.opts.rawBody ? await readRaw(req, found.opts.maxBody) : await readBody(req, found.opts.maxBody || 64 * 1024);
    const q = Object.fromEntries(url.searchParams);
    const out = found.handler(req, body, q, match, res);
    if (!found.opts.raw) sendJson(res, 200, out);
  } catch (e) {
    if (e instanceof ApiError) return sendJson(res, e.status, { error: e.code, params: e.params });
    console.error(new Date().toISOString(), req.method, p, e);
    if (!res.headersSent) sendJson(res, 500, { error: 'SERVER_ERROR' });
  }
});

server.listen(PORT, HOST, () => console.log(`服务已启动: http://${HOST}:${PORT}   后台: /admin/   数据目录: ${DATA_DIR}`));

function shutdown() { server.close(); try { db.close(); } catch {} process.exit(0); }
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
