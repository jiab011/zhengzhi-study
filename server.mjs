import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import gongjiV2 from './public/assets/js/core/gongji-v2-migrate.js';
import Tri from './public/assets/js/core/tri-marks.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = parseInt(process.env.PORT || '3004', 10);
const HOST = process.env.HOST || '127.0.0.1';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const PUBLIC_ROOT = fs.realpathSync.native(path.join(__dirname, 'public'));
const COOKIE_NAME = 'zz_sid';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const MAX_STATE_BYTES = 2 * 1024 * 1024; // 2 MB per user state
const MAX_OVERRIDES_BYTES = 512 * 1024; // 512 KB per blank configuration
const SUPER_ADMIN_LOWER = 'jiabao';
const INVITED_USERNAMES = ['hansongyao', 'donghanxi'];
const INVITED_LOWER_SET = new Set(INVITED_USERNAMES);

fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_PATH = path.join(DATA_DIR, 'study.db');
const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL,
    username_lower TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user',
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS module_grants (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    module_id TEXT NOT NULL,
    granted_by TEXT NOT NULL,
    granted_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, module_id)
  );
  CREATE INDEX IF NOT EXISTS idx_module_grants_module ON module_grants(module_id);

  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_exp ON sessions(expires_at);

  CREATE TABLE IF NOT EXISTS user_states (
    user_id INTEGER PRIMARY KEY,
    state_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS user_prefs (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    prefs_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS module_states (
    user_id INTEGER NOT NULL,
    module_id TEXT NOT NULL,
    state_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, module_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS module_blank_overrides (
    module_id TEXT PRIMARY KEY,
    overrides_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    updated_by TEXT
  );

  CREATE TABLE IF NOT EXISTS module_user_blanks (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    module_id TEXT NOT NULL CHECK (module_id = 'gongji'),
    content_version INTEGER NOT NULL CHECK (content_version = 2),
    revision INTEGER NOT NULL CHECK (revision > 0),
    added_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, module_id)
  );

  CREATE TABLE IF NOT EXISTS gongji_v1_archive (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    state_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
`);

// Smooth backward-compatible migration for existing production study.db
const userColumns = db.prepare('PRAGMA table_info(users)').all();
if (!userColumns.some(col => col.name === 'role')) {
  db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user'");
}
db.prepare("UPDATE users SET role = 'admin' WHERE username_lower = ?").run(SUPER_ADMIN_LOWER);

// Prepared statements
const stmtFindUserByLower = db.prepare('SELECT id, username, username_lower, password_hash, role, created_at FROM users WHERE username_lower = ?');
const stmtInsertUser = db.prepare('INSERT INTO users (username, username_lower, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)');
const stmtListUsers = db.prepare('SELECT id, username, username_lower, role, created_at FROM users ORDER BY id ASC');
const grantQuery = 'SELECT user_id, module_id FROM module_grants';
const stmtHasGrant = db.prepare(grantQuery + ' WHERE user_id=? AND module_id=?');
const stmtListGrantsForUser = db.prepare(grantQuery + ' WHERE user_id=? ORDER BY module_id');
const stmtListAllGrants = db.prepare(grantQuery + ' ORDER BY module_id');
const stmtSetGrant = db.prepare('INSERT INTO module_grants (user_id,module_id,granted_by,granted_at) VALUES (?,?,?,?)');
const stmtRevokeGrant = db.prepare('DELETE FROM module_grants WHERE user_id=? AND module_id=?');
const stmtGrantTarget = db.prepare('SELECT username_lower FROM users WHERE id=?');
const stmtInsertSession = db.prepare('INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)');
const stmtFindSession = db.prepare(`
  SELECT s.token, s.expires_at, u.id AS user_id, u.username, u.username_lower, u.role
  FROM sessions s
  JOIN users u ON u.id = s.user_id
  WHERE s.token = ?
`);
const stmtDeleteSession = db.prepare('DELETE FROM sessions WHERE token = ?');
const stmtCleanupSessions = db.prepare('DELETE FROM sessions WHERE expires_at < ?');
const stmtGetState = db.prepare('SELECT state_json, updated_at FROM user_states WHERE user_id = ?');
const stmtUpsertState = db.prepare(`
  INSERT INTO user_states (user_id, state_json, updated_at)
  VALUES (?, ?, ?)
  ON CONFLICT(user_id) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at
`);

const stmtPrefs = db.prepare('SELECT prefs_json, updated_at FROM user_prefs WHERE user_id = ?');
const stmtSavePrefs = db.prepare(
  'INSERT INTO user_prefs (user_id, prefs_json, updated_at) VALUES (?, ?, ?) ' +
  'ON CONFLICT(user_id) DO UPDATE SET prefs_json = excluded.prefs_json, updated_at = excluded.updated_at'
);

const stmtModule = db.prepare('SELECT state_json, updated_at FROM module_states WHERE user_id = ? AND module_id = ?');
const stmtBackfill = db.prepare(
  "INSERT INTO module_states SELECT user_id, 'zhengzhi', state_json, updated_at FROM user_states WHERE user_id = ? ON CONFLICT DO NOTHING"
);
const stmtSaveModule = db.prepare(
  'INSERT INTO module_states (user_id, module_id, state_json, updated_at) VALUES (?, ?, ?, ?) ' +
  'ON CONFLICT(user_id, module_id) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at'
);
const stmtGetBlankOverrides = db.prepare(
  'SELECT overrides_json, updated_at, updated_by FROM module_blank_overrides WHERE module_id = ?'
);
const stmtSaveBlankOverrides = db.prepare(
  'INSERT INTO module_blank_overrides (module_id, overrides_json, updated_at, updated_by) VALUES (?, ?, ?, ?) ' +
  'ON CONFLICT(module_id) DO UPDATE SET overrides_json = excluded.overrides_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by'
);

const getPrivateBlanks = db.prepare("SELECT revision, added_json, updated_at FROM module_user_blanks WHERE user_id = ? AND module_id = 'gongji'");
const setPrivateBlanks = db.prepare(`
  INSERT INTO module_user_blanks(user_id, module_id, content_version, revision, added_json, updated_at)
  VALUES (?, 'gongji', 2, 1, ?, ?)
  ON CONFLICT(user_id, module_id) DO UPDATE SET
    revision = module_user_blanks.revision + 1, added_json = excluded.added_json, updated_at = excluded.updated_at
`);
const getGongjiArchive = db.prepare('SELECT state_json, updated_at FROM gongji_v1_archive WHERE user_id = ?');
const archiveGongji = db.prepare(`
  INSERT OR IGNORE INTO gongji_v1_archive(user_id, state_json, updated_at)
  SELECT user_id, state_json, updated_at FROM module_states WHERE user_id = ? AND module_id = 'gongji'
`);

function saveState(userId, id, json, now, guard) {
  db.exec('BEGIN IMMEDIATE');
  try {
    if (guard) {
      const current = stmtModule.get(userId, id);
      if ((current?.updated_at ?? 0) !== guard.revision) {
        db.exec('ROLLBACK');
        return false;
      }
      // Preserve the actual v1 database bytes, before any normalization or eviction.
      if (guard.archive) archiveGongji.run(userId);
    }
    stmtSaveModule.run(userId, id, json, now);
    if (id === 'zhengzhi') stmtUpsertState.run(userId, json, now);
    db.exec('COMMIT');
    return true;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

const types = new Map(Object.entries({
  html: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript',
  json: 'application/json', txt: 'text/plain', svg: 'image/svg+xml', png: 'image/png',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', ico: 'image/x-icon', woff2: 'font/woff2',
}));

// Reject aliases (including junctions, short names and symlinks) before opening a file.
function publicFile(rel) {
  if (/[\\:%\x00-\x1f]/.test(rel) || rel.split('/').some(s => !s || s.startsWith('.') || /[. ]$/.test(s))) return;
  const file = path.resolve(PUBLIC_ROOT, rel);
  if (!file.startsWith(PUBLIC_ROOT + path.sep)) return;
  try {
    if (fs.realpathSync.native(file) !== file) return;
    const stat = fs.statSync(file);
    if (stat.isFile()) return { file, stat };
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR', 'ENAMETOOLONG', 'ELOOP', 'EINVAL', 'EACCES', 'EPERM'].includes(error.code)) throw error;
  }
}

const modules = [];
const controlledIds = new Set();
const entries = new Map([['/', 'index.html']]);
for (const dir of fs.readdirSync(path.join(PUBLIC_ROOT, 'modules'), { withFileTypes: true })) {
  if (!dir.isDirectory()) continue;
  const manifest = publicFile('modules/' + dir.name + '/module.json');
  if (!manifest) {
    console.warn('Skipping directory without module.json:', dir.name);
    continue;
  }
  const { id, enabled, route, title, subtitle, icon, order, stats, entry, visibility = 'public', card } =
    JSON.parse(fs.readFileSync(manifest.file, 'utf8'));
  if (!enabled) continue;
  const rel = 'modules/' + id + '/' + entry;
  if (!['public', 'authorized'].includes(visibility) || id !== dir.name || !/^[a-z0-9_-]+$/.test(id) || !/^\/[a-z0-9_-]+$/.test(route) ||
      ['/assets', '/modules', '/data', '/api', '/healthz'].includes(route) || entries.has(route) ||
      !entry?.endsWith('.html') || !publicFile(rel)) {
    throw new Error('Invalid module: ' + dir.name);
  }
  if (visibility === 'authorized') controlledIds.add(id);
  const meta = { id, route, title, subtitle, icon, order, stats };
  if (['default', 'quiz'].includes(card?.type)) meta.card = { type: card.type };
  modules.push(meta);
  for (const suffix of ['', '/', '/index.html']) entries.set(route + suffix, rel);
}
modules.sort((a, b) => a.order - b.order);
const moduleIds = new Set(modules.map(m => m.id));

const controlledModules = modules.filter(m => controlledIds.has(m.id)).map(({ id, title }) => ({ id, title }));

function canAccessModule(user, id) {
  return !controlledIds.has(id) || !!(user && (user.isAdmin || stmtHasGrant.get(user.id, id)));
}

function grantsFor(user) {
  return user.isAdmin ? [...controlledIds] :
    stmtListGrantsForUser.all(user.id).map(r => r.module_id).filter(id => controlledIds.has(id));
}

function replaceGrants(userId, modules, admin) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const previous = new Set(stmtListGrantsForUser.all(userId).map(r => r.module_id));
    for (const id of previous) {
      if (controlledIds.has(id) && !modules.has(id)) stmtRevokeGrant.run(userId, id);
    }
    for (const id of modules) {
      if (!previous.has(id)) stmtSetGrant.run(userId, id, admin.username, Date.now());
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

class StaticStore {
  cache = new Map();

  load(rel) {
    const type = types.get(path.extname(rel).slice(1).toLowerCase());
    if (!type || path.basename(rel).toLowerCase() === 'module.json') return;
    const source = publicFile(rel);
    if (!source) return;
    const { file, stat } = source;
    const cached = this.cache.get(file);
    if (cached?.mtime === stat.mtimeMs && cached.raw.length === stat.size) return cached;
    const raw = fs.readFileSync(file);
    const gzip = zlib.gzipSync(raw, { level: 6 });
    const etag = 'W/"' + crypto.createHash('sha256').update(raw).digest('hex') + '"';
    const asset = { raw, gzip, etag, type, mtime: stat.mtimeMs };
    this.cache.set(file, asset);
    return asset;
  }

  serve(req, res, pathname, user) {
    const entry = entries.get(pathname);
    const [group, id] = (entry ?? pathname.slice(1)).split('/');
    const controlled = ['modules', 'data'].includes(group) && controlledIds.has(id);
    if (controlled && !canAccessModule(user, id)) return sendJson(res, 404, { error: 'Not found' });
    if (!['GET', 'HEAD'].includes(req.method)) {
      return sendJson(res, 405, { error: 'Method not allowed' }, { Allow: 'GET, HEAD' });
    }
    if (pathname === '/index.html') {
      res.writeHead(302, { Location: '/zhengzhi', 'Cache-Control': 'no-cache' });
      return res.end();
    }
    const allowed = group === 'assets' || (['modules', 'data'].includes(group) && moduleIds.has(id));
    const rel = entry ?? (allowed && pathname.slice(1));
    const asset = rel && this.load(rel);
    if (!asset) return sendJson(res, 404, { error: 'Not found' });
    const headers = { ETag: asset.etag, Vary: controlled ? 'Cookie, Accept-Encoding' : 'Accept-Encoding',
      'Cache-Control': controlled ? 'no-store' : 'no-cache' };
    const tags = (req.headers['if-none-match'] || '').split(/\s*,\s*/);
    if (tags.includes('*') || tags.includes(asset.etag) || tags.includes(asset.etag.slice(2))) {
      res.writeHead(304, headers);
      return res.end();
    }
    const gzip = (req.headers['accept-encoding'] || '').split(',').some(item => {
      const match = /^\s*gzip\s*(?:;\s*q=([\d.]+))?\s*$/i.exec(item);
      return match && Number(match[1] ?? 1) > 0;
    });
    const bytes = gzip ? asset.gzip : asset.raw;
    if (gzip) headers['Content-Encoding'] = 'gzip';
    headers['Content-Type'] = asset.type + (/^(text\/|application\/json)/.test(asset.type) ? '; charset=utf-8' : '');
    headers['Content-Length'] = bytes.length;
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : bytes);
  }
}

const store = new StaticStore();
for (const rel of new Set(entries.values())) store.load(rel);

// Simple in-memory rate limiter for auth endpoints (per IP, 10-minute window)
const authRateMap = new Map();
function checkRateLimit(ip, limit = 30, windowMs = 10 * 60 * 1000) {
  const now = Date.now();
  let rec = authRateMap.get(ip);
  if (!rec || now > rec.resetAt) {
    rec = { count: 0, resetAt: now + windowMs };
    authRateMap.set(ip, rec);
  }
  rec.count++;
  if (authRateMap.size > 2000) {
    for (const [k, v] of authRateMap) {
      if (now > v.resetAt) authRateMap.delete(k);
    }
  }
  return rec.count <= limit;
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  const parts = String(storedHash || '').split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie;
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
  }
  return out;
}

function isSecureRequest(req) {
  return req.headers['x-forwarded-proto'] === 'https' || !!req.socket.encrypted;
}

function makeSessionCookie(token, maxAgeSec, secure) {
  const attrs = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSec}`,
  ];
  if (secure) attrs.push('Secure');
  return attrs.join('; ');
}

function toPublicUser(row, includeGrants = true) {
  const lower = String(row.username_lower ?? row.username ?? '').toLowerCase();
  const isAdmin = lower === SUPER_ADMIN_LOWER;
  return {
    id: row.id,
    username: row.username,
    role: isAdmin ? 'admin' : 'user',
    isAdmin,
    ...(includeGrants ? { grants: grantsFor({ id: row.id, isAdmin }) } : {}),
  };
}

function getAuthUser(req) {
  const cookies = parseCookies(req);
  const token = cookies[COOKIE_NAME];
  if (!token || token.length < 20) return null;
  const row = stmtFindSession.get(token);
  if (!row) return null;
  if (row.expires_at < Date.now()) {
    stmtDeleteSession.run(token);
    return null;
  }
  const pub = toPublicUser({ id: row.user_id, username: row.username, username_lower: row.username_lower, role: row.role }, false);
  return { ...pub, token: row.token };
}

function isRegistrationExemptFromAdmin(lower, adminRow) {
  if (INVITED_LOWER_SET.has(lower)) return true;
  if (lower === SUPER_ADMIN_LOWER && !adminRow) return true;
  return false;
}

// 题库中的单选均为 A–D，公基多选按题目实际选项校验。只在首次修订公基时加载。
let gongjiChoices;
function gongjiChoice(id) {
  if (!gongjiChoices) {
    const dir = path.join(PUBLIC_ROOT, 'data/gongji');
    const { sections } = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    gongjiChoices = new Map();
    for (const section of sections) {
      const { mcqs } = JSON.parse(fs.readFileSync(path.join(dir, section.file), 'utf8'));
      for (const q of mcqs) gongjiChoices.set(q.id, { multi: q.qType === '多选', keys: q.options.map(o => o.key) });
    }
  }
  return gongjiChoices.get(id);
}

// 混刷的题目、材料及错题复练键（来源:题号）都可能引用受控内容。
const restrictedEdit = id => /(?:^|:)(?:xc-|xingce)/i.test(id);
const mixedBanks = new Set(['moni', 'cuoti', 'chongci']);
const mixedRecords = ['mcqEdits', 'expMarks', 'hl', 'ans', 'wrong', 'drawings', 'optMarks'];

// GET 只投影可见部分。PUT 永远从当前库恢复受控项，即使客户端整组省略或尝试覆盖。
function protectMixedRecords(state, prior) {
  for (const field of mixedRecords) {
    const rows = state[field];
    if (rows && typeof rows === 'object' && !Array.isArray(rows)) {
      for (const key of Object.keys(rows)) if (restrictedEdit(key)) delete rows[key];
    } else if (Object.hasOwn(state, field)) delete state[field];
    for (const [key, value] of Object.entries(prior?.[field] || {})) {
      if (restrictedEdit(key)) (state[field] ??= {})[key] = value;
    }
  }
}
// Fixed catalogues only. Reject cross-bank and invented IDs even for well-formed keys.
const triBanks = new Set([...mixedBanks, 'xingce', 'gongji', 'zhengzhi']);
const triCatalogues = new Map();
function triCatalogue(bank) {
  if (triCatalogues.has(bank)) return triCatalogues.get(bank);
  const questions = new Map(), pits = new Set();
  const read = file => JSON.parse(fs.readFileSync(path.join(PUBLIC_ROOT, 'data', bank, file), 'utf8'));
  const add = q => questions.set(q.id, { letters: Array.isArray(q.options) ?
    'ABCD'.slice(0, q.options.length) : Object.keys(q.options).join(''), count: q.statements?.length || 0 });
  if (bank === 'gongji') {
    for (const section of read('manifest.json').sections) {
      const data = read(section.file);
      data.mcqs.forEach(add);
      for (const u of data.units) for (const g of u.paikengGroups) for (const it of g.items) pits.add(it.id);
    }
  } else if (bank === 'zhengzhi') {
    for (const p of read('zhengzhi.json').parts) for (const c of p.chapters) for (const u of c.units) {
      u.mcqs.forEach(add);
      u.paikengGroups.forEach((g, gi) => g.items.forEach((_, i) => pits.add(u.id + '-pk-' + gi + '-' + i)));
    }
  } else if (bank === 'cuoti') {
    for (const src of ['gongji', 'zhengzhi']) {
      for (const [id, spec] of triCatalogue(src).questions) questions.set(src + ':' + id, spec);
    }
  } else {
    const manifest = read('manifest.json');
    for (const f of manifest.shards || manifest.categories) read(f.file).questions.forEach(add);
    if (bank === 'moni') read('pool-zhengzhi.json').questions.forEach(add);
  }
  const aliases = bank === 'moni' ? read('aliases.json') : {};
  for (const [old, id] of Object.entries(aliases)) if (questions.has(id)) questions.set(old, questions.get(id));
  const result = { questions, pits, aliases };
  triCatalogues.set(bank, result);
  return result;
}

function triAllowed(bank, hide = false) {
  return (id, field, key) => {
    if (!triBanks.has(bank)) return false;
    if (field === 'pkMarks') return triCatalogue(bank).pits.has(id);
    const mixed = mixedBanks.has(bank) && restrictedEdit(id);
    if (mixed && hide) return false;
    const q = triCatalogue(mixed ? 'xingce' : bank).questions.get(id);
    return !!q && (field === 'stmtFlags' ? Number(key) < q.count : q.letters.includes(key));
  };
}

function cleanTriState(st, bank) {
  delete st.triPatch;
  delete st._triPatch;
  delete st._triFlight;
  delete st._triAfter;
  delete st._triOnly;
  if (!triBanks.has(bank)) {
    delete st.optMarks;
    delete st.pkMarks;
    return st;
  }
  const marks = Tri.snapshot(st, bank, triAllowed(bank));
  if (bank === 'moni' && Object.keys(marks.optMarks).length) {
    Tri.canonicalize(marks.optMarks, triCatalogue('moni').aliases);
  }
  if (Object.hasOwn(st, 'optMarks')) st.optMarks = marks.optMarks;
  if (!marks.pkMarks) delete st.pkMarks;
  else if (Object.hasOwn(st, 'pkMarks')) st.pkMarks = marks.pkMarks;
  if (bank === 'cuoti' && Object.hasOwn(st, 'stmtFlags')) st.stmtFlags = marks.stmtFlags;
  if ((mixedBanks.has(bank) && bank !== 'cuoti') || bank === 'xingce') delete st.stmtFlags;
  return st;
}

// Gongji has its own revision guard. Other clients send only changed leaves. A legacy
// full save can seed a field once, but must not resurrect a subsequently cancelled mark.
function mergeTriState(clean, prior, bank, body, hide) {
  cleanTriState(clean, bank);
  if (!triBanks.has(bank)) return true;
  const protocol = body?.triVersion === 1 || !!body?.triPatch;
  const keys = ['optMarks', 'pkMarks'];
  if (bank === 'cuoti') keys.push('stmtFlags');
  for (const k of keys) {
    if (k === 'pkMarks' && !['gongji','zhengzhi'].includes(bank)) continue;
    if (prior[k] && (bank !== 'gongji' || !(k in clean))) clean[k] = { ...prior[k] };
    else if (protocol && bank !== 'gongji') delete clean[k];
  }
  if (bank === 'zhengzhi' && protocol) {
    // flags share their parent with spans/showExp. Never replace those siblings.
    for (const rec of Object.values(clean.mcqMarks)) {
      if (rec && typeof rec === 'object' && rec.flags) rec.flags = {};
    }
    for (const [id, rec] of Object.entries(prior.mcqMarks || {})) {
      if (rec?.flags && !(id in Object.prototype) && id !== 'prototype') {
        clean.mcqMarks[id] = { ...clean.mcqMarks[id], flags: rec.flags };
      }
    }
  }
  const patch = body?.triPatch;
  if (bank === 'moni' && patch?.optMarks && typeof patch.optMarks === 'object') {
    Tri.canonicalize(patch.optMarks, triCatalogue('moni').aliases);
  }
  return bank === 'gongji' || Tri.apply(clean, patch, bank, triAllowed(bank, hide));
}


function cleanMcqEdits(raw, moduleId) {
  const clean = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return clean;
  for (const [id, item] of Object.entries(raw)) {
    if (!/^[a-zA-Z0-9_.:-]{1,128}$/.test(id) || id in Object.prototype || !item || typeof item !== 'object' || Array.isArray(item)) continue;
    const entry = {};
    if (typeof item.answer === 'string') {
      const value = item.answer.toUpperCase().replace(/[\s,，、]/g, '');
      const spec = moduleId === 'gongji' ? gongjiChoice(id) : { keys: 'ABCD' };
      const letters = [...new Set(value)].sort();
      if (spec && letters.length && (spec.multi || value.length === 1) && letters.every(k => spec.keys.includes(k))) {
        entry.answer = letters.join('');
      }
    }
    if (typeof item.explanation === 'string') {
      const text = item.explanation.replace(/\r\n?/g, '\n').replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, '').slice(0, 4000);
      if (text.trim()) entry.explanation = text;
    }
    if (!entry.answer && !entry.explanation) continue;
    if (Number.isSafeInteger(item.updatedAt) && item.updatedAt > 0) entry.updatedAt = item.updatedAt;
    clean[id] = entry;
  }
  return clean;
}

function emptyStudyState() {
  return { blanks: {}, pk: {}, mcqs: {}, mcqMarks: {}, notes: {}, xhHighlights: {}, mcqEdits: {} };
}

function cleanStudyState(st) {
  const clean = emptyStudyState();
  for (const key of Object.keys(clean)) {
    if (st[key] && typeof st[key] === 'object') clean[key] = st[key];
  }
  clean.mcqEdits = cleanMcqEdits(st.mcqEdits, 'zhengzhi');

  const notes = cleanMarginNotes(st.marginNotes);
  if (notes) clean.marginNotes = notes;
  for (const k of ['optMarks', 'pkMarks']) if (Object.hasOwn(st, k)) clean[k] = st[k];
  if (clean.optMarks || clean.pkMarks) cleanTriState(clean, 'zhengzhi');
  return clean;
}

// v1 自由笔记与各站原有状态分开校验，保留列表或 ID 映射的提交形状。
function cleanMarginNotes(raw, moduleId) {
  if (!raw || typeof raw !== 'object') return;
  const list = Array.isArray(raw);
  const records = new Map();
  const safeId = s => typeof s === 'string' && /^[\w.:-]{1,160}$/.test(s) &&
    s !== 'prototype' && !(s in Object.prototype);
  const time = n => Number.isSafeInteger(n) && n >= 0;
  const object = v => v && typeof v === 'object' && !Array.isArray(v);
  for (const [key, item] of Object.entries(raw)) {
    if (!object(item) || item.v !== 1 || !safeId(item.id) || (!list && key !== item.id)) continue;
    const { id, target, body, color, createdAt, updatedAt, deleted } = item;
    if (!time(createdAt) || !time(updatedAt) || updatedAt < createdAt ||
        (deleted !== undefined && typeof deleted !== 'boolean') ||
        (color !== undefined && color !== 'amber' && color !== 'clay')) continue;
    if (!object(target) || target.kind !== 'margin' || !safeId(target.blockId) ||
        !safeId(target.part) || (target.rowId !== undefined && !safeId(target.rowId)) ||
        !Number.isFinite(target.fraction) || target.fraction < 0 || target.fraction > 1) continue;
    if (moduleId === 'moni' && restrictedEdit(target.blockId)) continue;
    if (typeof body !== 'string' || body.length > 4000 || (!deleted && !body.trim()) ||
        /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(body)) continue;

    // 同一 ID 以新版本为准，时间相同时删除标记优先，避免旧副本使笔记复活。
    const prior = records.get(id);
    if (!prior && records.size >= 2000) continue;
    if (prior && (prior.updatedAt > updatedAt || (prior.updatedAt === updatedAt && prior.deleted))) continue;
    const place = { kind: 'margin', blockId: target.blockId, part: target.part, fraction: target.fraction };
    if (target.rowId !== undefined) place.rowId = target.rowId;
    // Keep a proven text anchor when a v1 row was split. Free margins still use
    // the existing fraction-only format. Nothing from this account enters a shared row.
    if (moduleId === 'gongji' && safeId(target.slotKey) && typeof target.quote === 'string' &&
        target.quote.trim() && target.quote.length <= 4000 && Number.isSafeInteger(target.start) &&
        target.start >= 0 && target.end === target.start + target.quote.length && target.end <= 16000) {
      const slot = installedGongjiSlots().get(target.slotKey);
      if (slot && slot.blockId === place.blockId && slot.rowId === (place.rowId ?? null) && slot.part === place.part) {
        Object.assign(place, { slotKey: slot.key, start: target.start, end: target.end, quote: target.quote });
      }
    }
    const record = { v: 1, id, target: place, body, createdAt, updatedAt };
    if (color !== undefined) record.color = color;
    if (deleted !== undefined) record.deleted = deleted;
    records.set(id, record);
  }
  return list ? [...records.values()] : Object.fromEntries(records);
}

// 旧版整站进度没有 marginNotes，不能借一次进度写回清除新版笔记。
// 显式提交仍沿用模块的整体替换语义，但同一 ID 不允许版本倒退或同版复活。
function protectMargins(clean, input, saved, id) {
  const previous = cleanMarginNotes(saved?.marginNotes, id);
  if (!Object.hasOwn(input ?? {}, 'marginNotes')) {
    if (previous) clean.marginNotes = previous;
    return;
  }
  const next = id === 'zhengzhi' ? clean.marginNotes : cleanMarginNotes(input.marginNotes, id);
  if (!next) {
    delete clean.marginNotes;
    return;
  }
  if (previous) {
    const versions = new Map(Object.values(previous).map(n => [n.id, n]));
    for (const [key, note] of Object.entries(next)) {
      const old = versions.get(note.id);
      if (old && (old.updatedAt > note.updatedAt || (old.updatedAt === note.updatedAt && old.deleted))) {
        next[key] = old;
      }
    }
  }
  clean.marginNotes = next;
}

function emptyBlankOverrides() {
  return { disabled: {}, added: {} };
}

function cleanBlankOverrides(raw) {
  const clean = emptyBlankOverrides();
  if (!raw || typeof raw !== 'object') return clean;
  if (raw.disabled && typeof raw.disabled === 'object' && !Array.isArray(raw.disabled)) {
    for (const [k, v] of Object.entries(raw.disabled)) {
      if (v === true && /^b-\d+$/.test(k)) clean.disabled[k] = true;
    }
  }
  if (raw.added && typeof raw.added === 'object' && !Array.isArray(raw.added)) {
    for (const [blockKey, list] of Object.entries(raw.added)) {
      if (!/^u-\d+-b-\d+$/.test(blockKey) || !Array.isArray(list)) continue;
      const seen = new Set();
      const items = [];
      for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const start = Number(item.start);
        const end = Number(item.end);
        if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end - start > 80) continue;
        const id = `cb-${blockKey}-${start}-${end}`;
        if (seen.has(id)) continue;
        seen.add(id);
        const answer = typeof item.answer === 'string' ? item.answer.slice(0, 80) : '';
        items.push({ id, start, end, answer });
      }
      items.sort((a, b) => a.start - b.start);
      const nonOverlap = [];
      let lastEnd = -1;
      for (const it of items) {
        if (it.start < lastEnd) continue;
        nonOverlap.push(it);
        lastEnd = it.end;
      }
      if (nonOverlap.length > 0) clean.added[blockKey] = nonOverlap;
    }
  }
  return clean;
}

function loadBlankOverrides(id) {
  const row = stmtGetBlankOverrides.get(id);
  if (row) {
    try {
      const parsed = JSON.parse(row.overrides_json);
      return {
        overrides: id === 'zhengzhi' ? cleanBlankOverrides(parsed) : parsed,
        updatedAt: row.updated_at || 0,
        updatedBy: row.updated_by || null,
      };
    } catch { /* fallback to empty */ }
  }
  return { overrides: emptyBlankOverrides(), updatedAt: 0, updatedBy: null };
}

// Gongji v2 private blanks. The only source of authority is the signed-in user.
// PUT replaces one account's list atomically. An empty list is still a new revision.
let gongjiSlots;
function installedGongjiSlots() {
  if (!gongjiSlots) {
    const root = path.join(PUBLIC_ROOT, 'data/gongji');
    const read = name => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
    gongjiSlots = gongjiV2.collectSlots(read('manifest.json').sections.map(s => read(s.file)));
  }
  return gongjiSlots;
}

const record = v => v && typeof v === 'object' && !Array.isArray(v);
function onlyFields(obj, allowed) {
  return record(obj) && Object.keys(obj).every(key => allowed.includes(key));
}

function checkedGongjiBlanks(raw, state, previous) {
  const fail = () => { throw Object.assign(new Error('Invalid blank'), { status: 400 }); };
  if (!record(raw)) fail();
  const slots = installedGongjiSlots();
  const added = Object.create(null);
  const occupied = new Map(), used = new Set();
  const old = new Map(Object.entries(previous).flatMap(([key, list]) =>
    list.map(item => [item.id, { key, ...item }])));
  for (const [key, entries] of Object.entries(raw)) {
    const slot = slots.get(key);
    if (!slot || !Array.isArray(entries) || !entries.length) fail();
    const text = gongjiV2.visibleText(slot, state);
    const list = added[key] = [];
    if (!occupied.has(slot.canonical)) occupied.set(slot.canonical, []);
    for (const entry of entries) {
      if (!onlyFields(entry, ['id', 'start', 'end', 'answer'])) fail();
      const { start, end, answer } = entry;
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 ||
          end <= start || end > 16000 || end - start > 80 || typeof answer !== 'string' ||
          !answer.trim() || answer.length !== end - start ||
          /[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(answer)) fail();
      // A stable ID follows its answer through edits. A changed answer is a new
      // exercise: reusing the old ID would also revive its old grade.
      const id = entry.id === undefined ? 'gj-cb-' + crypto.randomUUID() : entry.id;
      const prior = old.get(id);
      if (used.has(id) || (prior && (prior.key !== key || prior.answer !== answer)) ||
          (!prior && !gongjiV2.isPrivateId(id) && id !== gongjiV2.blankId(key, start, end))) fail();
      used.add(id);
      // Carry an inactive anchor through an unrelated save only at its original offsets.
      if (text.slice(start, end) !== answer && !(prior?.start === start && prior.end === end)) fail();
      const item = { id, start, end, answer };
      occupied.get(slot.canonical).push(item);
      list.push(item);
    }
    list.sort((a, b) => a.start - b.start);
  }
  for (const list of occupied.values()) {
    list.sort((a, b) => a.start - b.start);
    if (list.some((x, i) => i && x.start < list[i - 1].end)) fail();
  }
  return added;
}

function privateBlankResult(ownerId, state, progressOnly) {
  const saved = getPrivateBlanks.get(ownerId);
  const added = saved ? JSON.parse(saved.added_json) : {};
  const activeIds = gongjiV2.activeIds(installedGongjiSlots(), state, added);
  const result = { ownerId, contentVersion: 2, revision: saved?.revision ?? 0, updatedAt: saved?.updated_at ?? 0, activeIds };
  if (!progressOnly) result.added = added;
  return result;
}

async function privateBlankRequest(req, res) {
  const user = getAuthUser(req);
  if (!user) return sendJson(res, 401, { error: '请先登录' });
  if (!canAccessModule(user, 'gongji')) return sendJson(res, 404, { error: 'Not found' });
  if (req.method === 'GET') {
    const progress = new URLSearchParams(req.url.split('?')[1]).get('progress') === '1';
    return sendJson(res, 200, privateBlankResult(user.id, loadUserStudyState(user.id, 'gongji').state, progress));
  }
  const body = await readJsonBody(req, MAX_OVERRIDES_BYTES);
  const live = getAuthUser(req);
  if (!live || live.id !== user.id) return sendJson(res, 401, { error: '请重新登录' });
  if (!canAccessModule(live, 'gongji')) return sendJson(res, 404, { error: 'Not found' });
  if (!onlyFields(body, ['ownerId', 'contentVersion', 'revision', 'added']) ||
      !Number.isSafeInteger(body.revision) || body.revision < 0 || !record(body.added)) {
    return sendJson(res, 400, { error: '请求格式错误' });
  }
  if (body.ownerId !== user.id || body.contentVersion !== 2) {
    return sendJson(res, 409, { error: '账号或讲义版本已变化，请重新加载' });
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    const previous = getPrivateBlanks.get(user.id);
    const revision = previous?.revision ?? 0;
    if (body.revision !== revision) {
      db.exec('ROLLBACK');
      return sendJson(res, 409, { error: '自建空版本已更新，请重新加载并核对差异', revision });
    }
    const state = loadUserStudyState(user.id, 'gongji').state;
    const added = checkedGongjiBlanks(body.added, state, previous ? JSON.parse(previous.added_json) : {});
    const json = JSON.stringify(added);
    if (Buffer.byteLength(json) > MAX_OVERRIDES_BYTES) throw Object.assign(new Error('Too large'), { status: 413 });
    setPrivateBlanks.run(user.id, json, Date.now());
    const result = privateBlankResult(user.id, state, false);
    db.exec('COMMIT');
    return sendJson(res, 200, { ok: true, ...result });
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

function loadUserStudyState(userId, id) {
  let row = id ? stmtModule.get(userId, id) : stmtGetState.get(userId);
  if (!row && id === 'zhengzhi') {
    stmtBackfill.run(userId);
    row = stmtModule.get(userId, id);
  }
  const politics = !id || id === 'zhengzhi';
  if (row) {
    let parsed;
    try { parsed = JSON.parse(row.state_json); } catch { /* A malformed legacy row should not prevent login. */ }
    if (parsed && typeof parsed === 'object') {
      return { state: politics ? cleanStudyState(parsed) : cleanTriState(parsed, id), updatedAt: row.updated_at || 0 };
    }
  }
  return { state: politics ? emptyStudyState() : {}, updatedAt: 0 };
}

function sendJson(res, status, obj, extraHeaders = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    Vary: 'Cookie',
    ...extraHeaders,
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      if (total > maxBytes) return;
      total += chunk.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error('Payload too large'), { status: 413 }));
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (total > maxBytes) return;
      try {
        const str = Buffer.concat(chunks).toString('utf8');
        resolve(str ? JSON.parse(str) : {});
      } catch {
        reject(Object.assign(new Error('Invalid JSON'), { status: 400 }));
      }
    });
    req.on('error', (err) => reject(err));
  });
}

function getClientIp(req) {
  return (req.headers['x-real-ip'] || req.headers['x-forwarded-for']?.split(',')[0] || req.socket.remoteAddress || 'unknown').trim();
}

function validateUsername(raw) {
  const name = String(raw || '').trim();
  if (name.length < 2 || name.length > 24) {
    return { ok: false, error: '账号长度需在 2~24 个字符之间' };
  }
  if (!/^[\u4e00-\u9fffa-zA-Z0-9_.-]+$/.test(name)) {
    return { ok: false, error: '账号仅支持中文、字母、数字及下划线/点/短横线' };
  }
  return { ok: true, value: name };
}

function createSessionForUser(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  stmtInsertSession.run(token, userId, now + SESSION_TTL_MS, now);
  return token;
}

const server = http.createServer(async (req, res) => {
  try {
    // Check the raw target before any URL parser can collapse dot segments.
    let pathname;
    try { pathname = decodeURIComponent(req.url.split('?', 1)[0]); } catch { pathname = ''; }
    if (!pathname.startsWith('/') || pathname.length > 2048 || /[\\%\0]|\/\./.test(pathname)) {
      return sendJson(res, 404, { error: 'Not found' });
    }

    // There is no site icon yet. Avoid a spurious 404 on browsers' automatic request.
    if (pathname === '/favicon.ico' && (req.method === 'GET' || req.method === 'HEAD')) {
      res.writeHead(204);
      return res.end();
    }

    // Health check
    if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/healthz') {
      if (req.method === 'HEAD') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end();
      }
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'GET' && pathname === '/api/modules') {
      const user = getAuthUser(req);
      return sendJson(res, 200, { modules: modules.filter(m => canAccessModule(user, m.id)) });
    }

    if (pathname === '/api/prefs' && ['GET', 'PUT'].includes(req.method)) {
      const user = getAuthUser(req);
      if (!user) return sendJson(res, 401, { error: '请先登录' });
      if (req.method === 'GET') {
        const row = stmtPrefs.get(user.id);
        return sendJson(res, 200, {
          prefs: row ? JSON.parse(row.prefs_json) : {},
          updatedAt: row ? Number(row.updated_at) : 0,
        });
      }
      const body = await readJsonBody(req, 2048);
      const order = body?.prefs?.homeOrder;
      if (!Array.isArray(order)) return sendJson(res, 400, { error: '排序必须为数组' });
      // Order is a preference only. Unknown or temporarily unavailable modules keep their place.
      const valid = order.filter(id => typeof id === 'string' && /^[a-z0-9_-]{1,32}$/.test(id));
      const prefs = { homeOrder: [...new Set(valid)].slice(0, 32) };
      const updatedAt = Date.now();
      stmtSavePrefs.run(user.id, JSON.stringify(prefs), String(updatedAt));
      return sendJson(res, 200, { ok: true, prefs, updatedAt });
    }

    // GET /api/me
    if (req.method === 'GET' && pathname === '/api/me') {
      const user = getAuthUser(req);
      if (!user) return sendJson(res, 200, { user: null });
      const { state, updatedAt } = loadUserStudyState(user.id);
      return sendJson(res, 200, {
        user: { id: user.id, username: user.username, role: user.role, isAdmin: user.isAdmin, grants: grantsFor(user) },
        state,
        updatedAt,
      });
    }

    // POST /api/auth/register-check
    if (req.method === 'POST' && pathname === '/api/auth/register-check') {
      const ip = getClientIp(req);
      if (!checkRateLimit(`reg-chk:${ip}`, 60, 15 * 60 * 1000)) {
        return sendJson(res, 429, { error: '检查过于频繁，请稍后再试' });
      }
      const body = await readJsonBody(req, 4 * 1024);
      const raw = String(body.username || '').trim();
      if (!raw) {
        return sendJson(res, 200, { exists: false, requiresAdmin: false });
      }
      const lower = raw.toLowerCase();
      if (stmtFindUserByLower.get(lower)) {
        return sendJson(res, 200, { exists: true, requiresAdmin: false });
      }
      const adminRow = stmtFindUserByLower.get(SUPER_ADMIN_LOWER);
      const requiresAdmin = !isRegistrationExemptFromAdmin(lower, adminRow);
      return sendJson(res, 200, { exists: false, requiresAdmin });
    }

    // GET /api/admin/users (super admin only, read-only, never returns password_hash)
    if (req.method === 'GET' && pathname === '/api/admin/users') {
      const user = getAuthUser(req);
      if (!user) return sendJson(res, 401, { error: '请先登录' });
      if (!user.isAdmin) return sendJson(res, 403, { error: '仅管理员可访问账号总览' });
      const rows = stmtListUsers.all();
      const registeredLowers = new Set(rows.map(r => r.username_lower));
      const byUser = new Map();
      for (const { user_id, module_id } of stmtListAllGrants.all()) {
        if (!controlledIds.has(module_id)) continue;
        if (!byUser.has(user_id)) byUser.set(user_id, []);
        byUser.get(user_id).push(module_id);
      }
      const users = rows.map(r => ({
        id: r.id,
        username: r.username,
        role: r.username_lower === SUPER_ADMIN_LOWER ? 'admin' : 'user',
        createdAt: r.created_at,
        grants: r.username_lower === SUPER_ADMIN_LOWER ? [...controlledIds] : byUser.get(r.id) ?? [],
      }));
      const invited = INVITED_USERNAMES.map(name => ({
        username: name,
        registered: registeredLowers.has(name),
      }));
      return sendJson(res, 200, { users, invited, controlledModules });
    }

    const grantMatch = /^\/api\/admin\/users\/(\d+)\/grants$/.exec(pathname);
    if (req.method === 'PUT' && grantMatch) {
      const admin = getAuthUser(req);
      if (!admin?.isAdmin) return sendJson(res, 403, { error: '仅管理员可修改权限' });
      const origin = req.headers.origin;
      if (origin !== undefined && origin !== (isSecureRequest(req) ? 'https://' : 'http://') + req.headers.host) {
        return sendJson(res, 403, { error: '请求来源无效' });
      }
      if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
        return sendJson(res, 415, { error: '请提交 JSON 数据' });
      }
      const userId = Number(grantMatch[1]);
      const target = Number.isSafeInteger(userId) && stmtGrantTarget.get(userId);
      if (!target) return sendJson(res, 404, { error: 'Not found' });
      if (target.username_lower === SUPER_ADMIN_LOWER) return sendJson(res, 400, { error: '超级管理员始终拥有全部权限' });
      const body = await readJsonBody(req);
      if (!Array.isArray(body?.modules) || !body.modules.every(id => controlledIds.has(id))) {
        return sendJson(res, 400, { error: '模块列表无效' });
      }
      replaceGrants(userId, new Set(body.modules), admin);
      return sendJson(res, 200, { ok: true, userId, grants: grantsFor({ id: userId }) });
    }

    // POST /api/register
    if (req.method === 'POST' && pathname === '/api/register') {
      const ip = getClientIp(req);
      if (!checkRateLimit(`reg:${ip}`, 20)) {
        return sendJson(res, 429, { error: '操作过于频繁，请稍后再试' });
      }
      const body = await readJsonBody(req, 16 * 1024);
      const uCheck = validateUsername(body.username);
      if (!uCheck.ok) return sendJson(res, 400, { error: uCheck.error });

      const password = String(body.password || '');
      const confirmPassword = String(body.confirmPassword || '');
      if (password.length < 6 || password.length > 72) {
        return sendJson(res, 400, { error: '密码长度需在 6~72 位之间' });
      }
      if (password !== confirmPassword) {
        return sendJson(res, 400, { error: '两次输入的密码不一致' });
      }

      const lower = uCheck.value.toLowerCase();
      if (stmtFindUserByLower.get(lower)) {
        return sendJson(res, 409, { error: '该账号已被注册，请直接登录' });
      }

      const adminRow = stmtFindUserByLower.get(SUPER_ADMIN_LOWER);
      const exempt = isRegistrationExemptFromAdmin(lower, adminRow);
      if (!exempt) {
        if (!adminRow) {
          return sendJson(res, 403, { error: '当前仅开放受邀账号注册，管理员账号尚未初始化' });
        }
        const adminUsername = String(body.adminUsername || '').trim();
        const adminPassword = String(body.adminPassword || '');
        if (!adminUsername || !adminPassword) {
          return sendJson(res, 403, {
            error: '该账号注册需由管理员审批，请输入管理员账号和密码',
            code: 'ADMIN_APPROVAL_REQUIRED',
          });
        }
        if (!checkRateLimit(`reg-admin:${ip}`, 10, 15 * 60 * 1000)) {
          return sendJson(res, 429, { error: '管理员授权尝试过多，请稍后再试' });
        }
        if (adminUsername.toLowerCase() !== SUPER_ADMIN_LOWER || !verifyPassword(adminPassword, adminRow.password_hash)) {
          return sendJson(res, 403, {
            error: '管理员账号或密码错误，无法完成注册',
            code: 'ADMIN_APPROVAL_FAILED',
          });
        }
      }

      const now = Date.now();
      const pwHash = hashPassword(password);
      const role = lower === SUPER_ADMIN_LOWER ? 'admin' : 'user';
      let result;
      try {
        result = stmtInsertUser.run(uCheck.value, lower, pwHash, role, now);
      } catch (insertErr) {
        if (String(insertErr?.message || '').includes('UNIQUE')) {
          return sendJson(res, 409, { error: '该账号已被注册，请直接登录' });
        }
        throw insertErr;
      }
      const userId = Number(result.lastInsertRowid);
      const token = createSessionForUser(userId);
      const initState = emptyStudyState();
      stmtUpsertState.run(userId, JSON.stringify(initState), now);

      return sendJson(res, 201, {
        user: toPublicUser({ id: userId, username: uCheck.value, username_lower: lower, role }),
        state: initState,
        updatedAt: now,
      }, {
        'Set-Cookie': makeSessionCookie(token, Math.floor(SESSION_TTL_MS / 1000), isSecureRequest(req)),
      });
    }

    // POST /api/login
    if (req.method === 'POST' && pathname === '/api/login') {
      const ip = getClientIp(req);
      if (!checkRateLimit(`login:${ip}`, 30)) {
        return sendJson(res, 429, { error: '尝试次数过多，请稍后再试' });
      }
      const body = await readJsonBody(req, 16 * 1024);
      const username = String(body.username || '').trim();
      const password = String(body.password || '');
      if (!username || !password) {
        return sendJson(res, 400, { error: '请输入账号和密码' });
      }

      const row = stmtFindUserByLower.get(username.toLowerCase());
      if (!row || !verifyPassword(password, row.password_hash)) {
        return sendJson(res, 401, { error: '账号或密码错误' });
      }

      const token = createSessionForUser(row.id);
      const { state, updatedAt } = loadUserStudyState(row.id);
      return sendJson(res, 200, {
        user: toPublicUser(row),
        state,
        updatedAt,
      }, {
        'Set-Cookie': makeSessionCookie(token, Math.floor(SESSION_TTL_MS / 1000), isSecureRequest(req)),
      });
    }

    // POST /api/logout
    if (req.method === 'POST' && pathname === '/api/logout') {
      const user = getAuthUser(req);
      if (user) stmtDeleteSession.run(user.token);
      return sendJson(res, 200, { ok: true }, {
        'Set-Cookie': makeSessionCookie('', 0, isSecureRequest(req)),
      });
    }

    if (pathname === '/api/modules/gongji/user-blanks' && ['GET', 'PUT'].includes(req.method)) {
      return await privateBlankRequest(req, res);
    }
    const match = /^\/api\/modules\/([^/]+)\/state$/.exec(pathname);
    const legacy = pathname === '/api/state' && req.method === 'PUT';
    if (legacy || (match && ['GET', 'PUT'].includes(req.method))) {
      const id = legacy ? 'zhengzhi' : match[1];
      if (!legacy && !moduleIds.has(id)) return sendJson(res, 404, { error: 'Not found' });
      const user = getAuthUser(req);
      if (!canAccessModule(user, id)) return sendJson(res, 404, { error: 'Not found' });
      if (!user) return sendJson(res, 401, { error: '请先登录' });
      if (req.method === 'GET') {
        const data = loadUserStudyState(user.id, id);
        if (id === 'gongji') {
          if (new URLSearchParams(req.url.split('?')[1]).get('version') === '1') {
            const row = getGongjiArchive.get(user.id);
            return sendJson(res, 200, { ownerId: user.id, readOnly: true, archived: !!row,
              state: row ? JSON.parse(row.state_json) : null, revision: row?.updated_at ?? 0 });
          }
          data.ownerId = user.id;
          data.revision = data.updatedAt;
        }
        if (mixedBanks.has(id) && !canAccessModule(user, 'xingce')) protectMixedRecords(data.state);
        return sendJson(res, 200, data);
      }

      const body = await readJsonBody(req, MAX_STATE_BYTES);
      if (!canAccessModule(user, id)) return sendJson(res, 404, { error: 'Not found' });
      const wrapped = legacy ? body?.state && typeof body.state === 'object' : Object.hasOwn(body ?? {}, 'state');
      const st = wrapped ? body.state : body;
      // JSON arrays discard named properties when serialized, including restored private records.
      if ((!legacy && (!st || typeof st !== 'object')) || (triBanks.has(id) && Array.isArray(st))) {
        return sendJson(res, 400, { error: '请求格式错误' });
      }
      if (getAuthUser(req)?.id !== user.id) return sendJson(res, 401, { error: '请重新登录' });
      if (wrapped && body.ownerId != null && body.ownerId !== user.id) {
        return sendJson(res, 409, { error: '账号已变化，请刷新' });
      }
      let clean = id === 'zhengzhi' ? cleanStudyState(st ?? {}) : st;
      if (id !== 'zhengzhi' && Object.hasOwn(clean, 'mcqEdits')) clean.mcqEdits = cleanMcqEdits(clean.mcqEdits, id);
      const supportsMargins = ['gongji', 'zhengzhi', 'zhishiku', 'moni'].includes(id);
      const filterMixed = mixedBanks.has(id) && !canAccessModule(user, 'xingce');
      if (triBanks.has(id) && (st?.optMarks || st?.pkMarks)) {
        const visible = Tri.snapshot(st, id, key => !filterMixed || !restrictedEdit(key));
        if (!Tri.within(visible)) return sendJson(res, 413, { error: '辅助标记超出容量限制' });
      }
      const saved = supportsMargins || triBanks.has(id) ? loadUserStudyState(user.id, id) : null;
      const prior = saved?.state;
      let guard;
      if (id === 'gongji') {
        const v2 = st.contentVersion === 2;
        // Legacy clients can still edit a legacy account, but never replace a v2 state.
        if ((v2 && (!wrapped || body.ownerId !== user.id || body.revision !== saved.updatedAt)) ||
            (!v2 && (prior.contentVersion === 2 || (st.contentVersion != null && st.contentVersion !== 1)))) {
          return sendJson(res, 409, { error: '账号、讲义或学习进度版本已变化', revision: saved.updatedAt });
        }
        if (v2 && (st.userBlanks !== undefined || st.blankOverrides !== undefined ||
            (st.lectureView != null && !['official', 'personal'].includes(st.lectureView)))) {
          return sendJson(res, 400, { error: '自建空请通过个人接口保存' });
        }
        guard = { revision: saved.updatedAt, archive: v2 && prior.contentVersion !== 2 };
      }
      // An auxiliary click must not overwrite a newer answer or note from another tab.
      if (wrapped && body.triOnly === true && triBanks.has(id) && !guard) clean = structuredClone(prior);
      else if (supportsMargins && !Array.isArray(clean)) protectMargins(clean, st, prior, id);
      if (!mergeTriState(clean, prior || {}, id, wrapped ? body : null, filterMixed)) {
        return sendJson(res, 409, { error: '辅助标记已在另一页面修改，请刷新核对' });
      }
      if (filterMixed) protectMixedRecords(clean, prior);
      if (!Tri.within(Tri.snapshot(clean, id))) return sendJson(res, 413, { error: '辅助标记超出容量限制' });
      const serialized = JSON.stringify(clean);
      if (Buffer.byteLength(serialized, 'utf8') > MAX_STATE_BYTES) {
        return sendJson(res, 413, { error: '学习数据超出容量限制' });
      }
      const now = guard ? Math.max(Date.now(), guard.revision + 1) : Date.now();
      if (!saveState(user.id, id, serialized, now, guard)) {
        return sendJson(res, 409, { error: '学习进度已更新，请重新加载' });
      }
      return sendJson(res, 200, { ok: true, updatedAt: now, ...(guard && { revision: now }) });
    }

    const blankMatch = /^\/api\/modules\/([^/]+)\/blank-overrides$/.exec(pathname) ||
      (pathname === '/api/modules/zhengzhi/blanks' && [pathname, 'zhengzhi']);
    if (blankMatch && ['GET', 'PUT'].includes(req.method)) {
      const id = blankMatch[1];
      if (!moduleIds.has(id)) return sendJson(res, 404, { error: 'Not found' });
      const user = getAuthUser(req);
      if (!canAccessModule(user, id)) return sendJson(res, 404, { error: 'Not found' });
      if (id === 'gongji') {
        if (req.method === 'GET') {
          // Only the owner can inspect the old shared row for attribution. Guests and
          // other accounts get an empty legacy-compatible response, never its answers.
          const legacy = user?.isAdmin ? loadBlankOverrides(id) : { overrides: emptyBlankOverrides(), updatedAt: 0, updatedBy: null };
          return sendJson(res, 200, { ...legacy, readOnly: true });
        }
        return sendJson(res, user ? 409 : 401, { readOnly: true, error: '公基共享挖空已封存，请使用个人自建空接口' });
      }
      if (req.method === 'GET') return sendJson(res, 200, loadBlankOverrides(id));
      if (!user) return sendJson(res, 401, { error: '请先登录后再修改全局挖空' });
      const body = await readJsonBody(req, MAX_OVERRIDES_BYTES);
      if (!canAccessModule(user, id)) return sendJson(res, 404, { error: 'Not found' });
      const wrapped = Object.hasOwn(body ?? {}, 'overrides');
      const raw = wrapped ? body.overrides : body;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return sendJson(res, 400, { error: '请求格式错误' });
      }
      const clean = id === 'zhengzhi' ? cleanBlankOverrides(raw) : raw;
      const serialized = JSON.stringify(clean);
      if (Buffer.byteLength(serialized, 'utf8') > MAX_OVERRIDES_BYTES) {
        return sendJson(res, 413, { error: '挖空配置超出容量限制' });
      }
      const now = Date.now();
      stmtSaveBlankOverrides.run(id, serialized, now, user.username);
      return sendJson(res, 200, { ok: true, overrides: clean, updatedAt: now, updatedBy: user.username });
    }

    if (!pathname.startsWith('/api/')) return store.serve(req, res, pathname, getAuthUser(req));
    return sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    const status = err?.status || 500;
    if (status >= 500) console.error('[server error]', err);
    return sendJson(res, status, { error: status === 413 ? '请求体过大' : (status === 400 ? '请求格式错误' : '服务器内部错误') });
  }
});

// Periodically purge expired sessions
setInterval(() => {
  try { stmtCleanupSessions.run(Date.now()); } catch {}
}, 6 * 60 * 60 * 1000).unref();

server.listen(PORT, HOST, () => {
  console.log(`[zhengzhi-study] listening on http://${HOST}:${server.address().port} (db: ${DB_PATH})`);
});
