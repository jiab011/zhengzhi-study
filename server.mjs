import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = parseInt(process.env.PORT || '3004', 10);
const HOST = process.env.HOST || '127.0.0.1';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const PUBLIC_HTML = path.join(__dirname, 'public', 'index.html');
const COOKIE_NAME = 'zz_sid';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const MAX_STATE_BYTES = 2 * 1024 * 1024; // 2 MB per user state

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
    created_at INTEGER NOT NULL
  );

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
`);

// Prepared statements
const stmtFindUserByLower = db.prepare('SELECT id, username, password_hash FROM users WHERE username_lower = ?');
const stmtInsertUser = db.prepare('INSERT INTO users (username, username_lower, password_hash, created_at) VALUES (?, ?, ?, ?)');
const stmtInsertSession = db.prepare('INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)');
const stmtFindSession = db.prepare(`
  SELECT s.token, s.expires_at, u.id AS user_id, u.username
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

// Preload & pre-gzip index.html into memory for ultra-fast serving
let htmlRawBuf = Buffer.alloc(0);
let htmlGzipBuf = Buffer.alloc(0);
let htmlEtag = '';

function loadHtmlBundle() {
  if (!fs.existsSync(PUBLIC_HTML)) {
    throw new Error(`Missing frontend bundle: ${PUBLIC_HTML}`);
  }
  htmlRawBuf = fs.readFileSync(PUBLIC_HTML);
  htmlGzipBuf = zlib.gzipSync(htmlRawBuf, { level: 6 });
  htmlEtag = '"' + crypto.createHash('sha1').update(htmlRawBuf).digest('hex').slice(0, 16) + '"';
}
loadHtmlBundle();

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
  return { id: row.user_id, username: row.username, token: row.token };
}

function emptyStudyState() {
  return { blanks: {}, pk: {}, mcqs: {}, mcqMarks: {}, notes: {}, xhHighlights: {} };
}

function loadUserStudyState(userId) {
  const row = stmtGetState.get(userId);
  if (!row) return { state: emptyStudyState(), updatedAt: 0 };
  try {
    const parsed = JSON.parse(row.state_json);
    return {
      state: {
        blanks: parsed.blanks && typeof parsed.blanks === 'object' ? parsed.blanks : {},
        pk: parsed.pk && typeof parsed.pk === 'object' ? parsed.pk : {},
        mcqs: parsed.mcqs && typeof parsed.mcqs === 'object' ? parsed.mcqs : {},
        mcqMarks: parsed.mcqMarks && typeof parsed.mcqMarks === 'object' ? parsed.mcqMarks : {},
        notes: parsed.notes && typeof parsed.notes === 'object' ? parsed.notes : {},
        xhHighlights: parsed.xhHighlights && typeof parsed.xhHighlights === 'object' ? parsed.xhHighlights : {},
      },
      updatedAt: row.updated_at || 0,
    };
  } catch {
    return { state: emptyStudyState(), updatedAt: 0 };
  }
}

function sendJson(res, status, obj, extraHeaders = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error('Payload too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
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
    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = url.pathname;

    // Health check
    if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/healthz') {
      if (req.method === 'HEAD') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end();
      }
      return sendJson(res, 200, { ok: true });
    }

    // Serve main HTML page
    if ((req.method === 'GET' || req.method === 'HEAD') && (pathname === '/' || pathname === '/index.html')) {
      if (req.headers['if-none-match'] === htmlEtag) {
        res.writeHead(304, { ETag: htmlEtag, 'Cache-Control': 'no-cache' });
        return res.end();
      }
      const acceptGzip = /\bgzip\b/i.test(req.headers['accept-encoding'] || '');
      const headers = {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache',
        'ETag': htmlEtag,
        'Vary': 'Accept-Encoding',
      };
      if (acceptGzip) {
        headers['Content-Encoding'] = 'gzip';
        headers['Content-Length'] = htmlGzipBuf.length;
        res.writeHead(200, headers);
        return res.end(req.method === 'HEAD' ? undefined : htmlGzipBuf);
      }
      headers['Content-Length'] = htmlRawBuf.length;
      res.writeHead(200, headers);
      return res.end(req.method === 'HEAD' ? undefined : htmlRawBuf);
    }

    // GET /api/me
    if (req.method === 'GET' && pathname === '/api/me') {
      const user = getAuthUser(req);
      if (!user) return sendJson(res, 200, { user: null });
      const { state, updatedAt } = loadUserStudyState(user.id);
      return sendJson(res, 200, {
        user: { id: user.id, username: user.username },
        state,
        updatedAt,
      });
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
        return sendJson(res, 409, { error: '该账号已被注册，请换一个账号或直接登录' });
      }

      const now = Date.now();
      const pwHash = hashPassword(password);
      const result = stmtInsertUser.run(uCheck.value, lower, pwHash, now);
      const userId = Number(result.lastInsertRowid);
      const token = createSessionForUser(userId);
      const initState = emptyStudyState();
      stmtUpsertState.run(userId, JSON.stringify(initState), now);

      return sendJson(res, 201, {
        user: { id: userId, username: uCheck.value },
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
        user: { id: row.id, username: row.username },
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

    // PUT /api/state
    if (req.method === 'PUT' && pathname === '/api/state') {
      const user = getAuthUser(req);
      if (!user) return sendJson(res, 401, { error: '请先登录' });

      const body = await readJsonBody(req, MAX_STATE_BYTES);
      const st = body.state && typeof body.state === 'object' ? body.state : body;
      const clean = {
        blanks: st.blanks && typeof st.blanks === 'object' ? st.blanks : {},
        pk: st.pk && typeof st.pk === 'object' ? st.pk : {},
        mcqs: st.mcqs && typeof st.mcqs === 'object' ? st.mcqs : {},
        mcqMarks: st.mcqMarks && typeof st.mcqMarks === 'object' ? st.mcqMarks : {},
        notes: st.notes && typeof st.notes === 'object' ? st.notes : {},
        xhHighlights: st.xhHighlights && typeof st.xhHighlights === 'object' ? st.xhHighlights : {},
      };
      const serialized = JSON.stringify(clean);
      if (Buffer.byteLength(serialized, 'utf8') > MAX_STATE_BYTES) {
        return sendJson(res, 413, { error: '学习数据超出容量限制' });
      }
      const now = Date.now();
      stmtUpsertState.run(user.id, serialized, now);
      return sendJson(res, 200, { ok: true, updatedAt: now });
    }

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
  console.log(`[zhengzhi-study] listening on http://${HOST}:${PORT} (db: ${DB_PATH})`);
});
