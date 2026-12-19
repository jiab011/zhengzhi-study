import vm from 'node:vm';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const root = path.resolve(import.meta.dirname, '..');
const host = '127.0.0.1';
const statePath = '/api/modules/zhengzhi/state';
const credentials = { username: '测试用户', password: 'sample-123' };
const empty = { blanks: {}, pk: {}, mcqs: {}, mcqMarks: {}, notes: {}, xhHighlights: {} };
let port;
let cookie = '';

async function withServer(cwd, dataDir, run) {
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, PORT: '0', HOST: host, DATA_DIR: dataDir },
  });
  const closed = once(child, 'close');
  let timer;
  try {
    port = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Startup timeout')), 10000);
      closed.then(([code]) => reject(new Error('Server exited: ' + code)), reject);
      let log = '';
      child.stdout.on('data', chunk => {
        log += chunk;
        const match = /listening on http:\/\/127\.0\.0\.1:(\d+) /.exec(log);
        if (match) resolve(Number(match[1]));
      });
    });
    await run();
  } finally {
    clearTimeout(timer);
    child.kill();
    await closed;
  }
}

// Preserve raw dot segments and compressed bytes, both normalized by fetch.
function request(target, status = 200, method = 'GET', headers = {}, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host, port, path: target, method, headers, agent: false }, res => {
      const parts = [];
      res.on('error', reject);
      res.on('data', chunk => parts.push(chunk));
      res.on('end', () => {
        if (res.statusCode !== status) {
          reject(new Error(method + ' ' + target.slice(0, 90) + ': expected ' + status + ', got ' + res.statusCode));
        } else {
          resolve({ headers: res.headers, bytes: Buffer.concat(parts) });
        }
      });
    });
    req.setTimeout(10000, () => req.destroy(new Error('HTTP timeout')));
    req.on('error', reject);
    req.end(body);
  });
}

async function api(target, method = 'GET', body, status = 200) {
  const result = await request(target, status, method,
    { cookie, 'Content-Type': 'application/json' }, JSON.stringify(body));
  const session = result.headers['set-cookie']?.[0];
  if (session) {
    assert.match(session, /^zz_sid=.*; Path=\/; HttpOnly; SameSite=Lax/);
    cookie = session.split(';')[0];
  }
  return JSON.parse(result.bytes);
}

const gongjiPath = '/api/modules/gongji/state';
let savedGongji;

const gjOverrides = '/api/modules/gongji/blank-overrides';
const zzOverrides = '/api/modules/zhengzhi/blank-overrides';
let savedOverrides, savedPoliticalOverrides;

async function gongjiRoutes() {
  const { modules } = await api('/api/modules');
  const meta = modules.find(m => m.id === 'gongji');
  const expected = JSON.parse(fs.readFileSync(path.join(root, 'public/modules/gongji/module.json')));
  const { subtitle, icon, stats } = expected;
  assert.deepEqual(meta, { id: 'gongji', route: '/gongji', title: '公共基础知识', order: 20, subtitle, icon, stats });
  const previous = modules.findIndex(m => m.id === 'zhengzhi');
  assert(previous >= 0 && previous < modules.indexOf(meta));
  assert.match((await request('/gongji')).bytes.toString(), /gjSectionTabs/);
  await request('/modules/gongji/module.json', 404);
  const manifest = await api('/data/gongji/manifest.json');
  assert.deepEqual(manifest.sections.map(s => s.id),
    ['falv', 'makesi', 'zhengzhi', 'wenshi', 'shengqing', 'jingji', 'gongwen']);
  for (const { id, file, stats } of manifest.sections) {
    const section = await api('/data/gongji/' + file);
    assert.equal(section.sectionId, id);
    assert.equal(section.mcqs.length, stats.mcqs);
  }
  await api(gjOverrides, 'PUT', { overrides: {} }, 401);
  assert.equal((await api(gjOverrides)).updatedAt, 0);
  for (const method of ['GET', 'PUT']) await api(gongjiPath, method, { state: {} }, 401);
  console.log('[PASS] Gongji routes, seven sections, public metadata and authorization');
}

async function gongjiState(db) {
  savedPoliticalOverrides = await api(zzOverrides);
  assert.equal((await api(gjOverrides)).updatedAt, 0);
  await api(gjOverrides, 'PUT', { overrides: [] }, 400);
  await api(gjOverrides, 'PUT', { overrides: { data: '界'.repeat(175000) } }, 413);
  const overrides = { v: 1, disabled: { 'gj-fl-u01-b01-k01': true },
    added: { 'gj-fl-u01-b01': [{ id: 'gj-cb-gj-fl-u01-b01-0-3', start: 0, end: 3, answer: '自然人' }] } };
  const result = await api(gjOverrides, 'PUT', { overrides });
  assert(result.ok && result.updatedAt > 0 && result.updatedBy);
  savedOverrides = await api(gjOverrides);
  assert.deepEqual(savedOverrides, { overrides, updatedAt: result.updatedAt, updatedBy: result.updatedBy });
  assert.deepEqual(await api(zzOverrides), savedPoliticalOverrides);
  const before = await api(statePath);
  // Legacy /api/state accepts only PUT. Inspect its backing row and /api/me.
  const readLegacy = db.prepare('SELECT * FROM user_states ORDER BY user_id');
  const legacy = readLegacy.all();
  const me = await api('/api/me');
  assert.deepEqual(me.state, before.state);
  assert.deepEqual(await api(gongjiPath), { state: {}, updatedAt: 0 });
  const state = {
    v: 1,
    blanks: { 'gj-fl-u01-b01-k01': { graded: true, ok: true, val: '出生时' },
      'gj-fl-u01-b01-k02': { revealed: true } },
    pk: { 'gj-fl-pk01': { mode: 'graded', status: 'ok' }, 'gj-fl-pk02': { mode: 'graded', status: 'bad' } },
    mcqs: { 'gj-q-bs-001': { picked: 'A', ok: true }, 'gj-q-bs-004': { picked: 'A', ok: false } },
    hl: { 'gj-fl-u01-b01': [{ q: '自然人', c: 1, t: 123 }] },
    ui: { section: 'falv', view: 'unit', unitId: 'gj-fl-u01' },
  };
  const { ok, updatedAt } = await api(gongjiPath, 'PUT', { state });
  assert(ok && updatedAt > 0);
  savedGongji = await api(gongjiPath);
  assert.deepEqual(savedGongji, { state, updatedAt });
  assert.deepEqual(await api(statePath), before);
  assert.deepEqual(await api('/api/me'), me);
  assert.deepEqual(readLegacy.all(), legacy);
  const window = {};
  vm.runInNewContext((await request('/modules/gongji/progress.js')).bytes.toString(), { window });
  const meta = (await api('/api/modules')).modules.find(m => m.id === 'gongji');
  const { blanks, paikeng, mcqs } = (await api('/data/gongji/manifest.json')).totals;
  for (const metadata of [undefined, meta]) {
    assert.deepEqual(structuredClone(window.ZZModuleProgress.gongji(savedGongji.state, metadata)), {
      done: 3, total: blanks + paikeng + mcqs,
      parts: [
        { key: 'blanks', label: '挖空', done: 1, total: blanks },
        { key: 'pk', label: '排坑', done: 1, total: paikeng },
        { key: 'mcqs', label: '选择题', done: 1, total: mcqs },
      ],
    });
  }
  console.log('[PASS] Gongji state isolation and three progress dimensions');
}

async function routes() {
  assert.deepEqual(await api('/healthz'), { ok: true });
  assert.equal((await request('/healthz', 200, 'HEAD')).bytes.length, 0);
  assert.equal((await request('/index.html', 302)).headers.location, '/zhengzhi');
  const hub = await request('/');
  assert.match(hub.headers['content-type'], /^text\/html/);
  const page = await request('/zhengzhi');
  assert.notEqual(page.headers.etag, hub.headers.etag);
  for (const url of ['/zhengzhi/', '/zhengzhi/index.html', '/modules/zhengzhi/index.html']) {
    assert.deepEqual((await request(url)).bytes, page.bytes);
  }
  for (const url of ['/assets/css/tokens.css', '/assets/js/core/api.js', '/modules/zhengzhi/progress.js']) {
    assert.ok((await request(url)).bytes.length);
  }
  const url = '/data/zhengzhi/zhengzhi.json';
  const { bytes, headers } = await request(url, 200, 'GET', { 'Accept-Encoding': 'gzip' });
  assert.match(headers['content-type'], /^application\/json/);
  assert.equal(headers['content-encoding'], 'gzip');
  assert.equal(headers.vary, 'Accept-Encoding');
  assert.equal(headers['cache-control'], 'no-cache');
  assert.ok(headers.etag);
  assert.ok(bytes.length > 0 && bytes.length < 140 * 1024);
  assert.equal(bytes.readUInt16BE(), 0x1f8b);
  await request(url, 304, 'GET', { 'If-None-Match': headers.etag });
  const head = await request(url, 200, 'HEAD', { 'Accept-Encoding': 'gzip;q=0' });
  assert.equal(head.bytes.length, 0);
  assert.equal(head.headers['content-encoding'], undefined);
  console.log('[PASS] Routes, health, gzip (' + bytes.length + ' bytes), HEAD, ETag and 304');

  for (const target of ['/../server.mjs', '/%2e%2e/server.mjs', '/data/../server.mjs',
    '/assets/../zhengzhi', '/assets/%2E%2e%2fzhengzhi', '/assets/%252e%252e/zhengzhi',
    '/assets/..%5cindex.html', '/modules/zhengzhi/module.json', '/modules/zhengzhi/%6dodule.json',
    '/modules/zhengzhi/MODULE.JSON', '/.gitignore', '/assets/%00.js', '/assets/%XX',
    '/assets/' + 'x'.repeat(4096) + '.css']) {
    await request(target, 404);
  }
  await request('/assets/x.css', 405, 'POST');
  const { modules } = await api('/api/modules');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'public/modules/zhengzhi/module.json')));
  const { id, route, title, subtitle, icon, order, stats } = manifest;
  assert.deepEqual(modules.find(m => m.id === id), { id, route, title, subtitle, icon, order, stats });
  console.log('[PASS] Static boundaries and public module metadata');
}

async function accounts(db) {
  assert.deepEqual(await api('/api/me'), { user: null });
  await api(statePath, 'GET', undefined, 401);
  for (const url of [statePath, '/api/state']) await api(url, 'PUT', {}, 401);
  const signup = { ...credentials, confirmPassword: credentials.password };
  const registered = await api('/api/register', 'POST', signup, 201);
  const { user } = registered;
  assert.match(cookie, /^zz_sid=[a-f0-9]{64}$/);
  assert.deepEqual(registered.state, empty);
  assert.deepEqual(await api('/api/me'), registered);
  await api('/api/register', 'POST', signup, 409);
  const oldCookie = cookie;
  assert.deepEqual(await api('/api/logout', 'POST'), { ok: true });
  assert.equal(cookie, 'zz_sid=');
  cookie = oldCookie;
  assert.deepEqual(await api('/api/me'), { user: null });
  await api('/api/login', 'POST', { ...credentials, password: 'wrong' }, 401);
  assert.deepEqual(await api('/api/login', 'POST', credentials), registered);
  assert.notEqual(cookie, oldCookie);
  for (const method of ['GET', 'PUT']) await api('/api/modules/unknown/state', method, undefined, 404);
  await api(statePath, 'PUT', { state: null }, 400);
  await api(statePath, 'PUT', { notes: { big: 'x'.repeat(2 ** 21) } }, 413);
  console.log('[PASS] Registration, login, logout, sessions, authorization and state limits');

  const legacy = db.prepare('SELECT state_json, updated_at FROM user_states WHERE user_id = ?');
  const current = db.prepare("SELECT state_json, updated_at FROM module_states WHERE user_id = ? AND module_id = 'zhengzhi'");
  assert.equal(current.get(user.id), undefined);
  const original = { blanks: { b: true }, pk: { p: 1 }, mcqs: { m: 'A' }, mcqMarks: { m: true }, notes: { n: '老进度' } };
  db.prepare('UPDATE user_states SET state_json = ?, updated_at = 122 WHERE user_id = ?').run(JSON.stringify(original), user.id);
  assert.deepEqual(await api(statePath), { state: { ...original, xhHighlights: {} }, updatedAt: 122 });
  assert.deepEqual(current.get(user.id), legacy.get(user.id));

  // Simulate an account saved by the pre-split highlight release.
  db.prepare("DELETE FROM module_states WHERE user_id = ? AND module_id = 'zhengzhi'").run(user.id);
  const initial = { ...original, xhHighlights: { 'u1-b-0|0': [{ start: 1, end: 4 }] } };
  const raw = JSON.stringify(initial, null, 2);
  db.prepare('UPDATE user_states SET state_json = ?, updated_at = 123 WHERE user_id = ?').run(raw, user.id);
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await api(statePath), { state: initial, updatedAt: 123 });
    assert.equal(current.get(user.id).state_json, raw);
    assert.deepEqual(current.get(user.id), legacy.get(user.id));
  }
  for (const target of [statePath, '/api/state']) {
    const xhHighlights = { ...initial.xhHighlights, 'u1-b-1|c': [{ start: 0, end: target === statePath ? 3 : 7 }] };
    const state = { ...initial, notes: { n: target }, xhHighlights };
    const result = await api(target, 'PUT', { state: { ...state, unknown: 1 } });
    const { updatedAt } = result;
    assert.ok(updatedAt > 123);
    assert.deepEqual(result, { ok: true, updatedAt });
    assert.deepEqual(current.get(user.id), legacy.get(user.id));
    assert.equal(legacy.get(user.id).state_json, JSON.stringify(state));
    assert.deepEqual(await api('/api/me'), { user, state, updatedAt });
    assert.deepEqual(await api(statePath), { state, updatedAt });
  }
  console.log('[PASS] Byte-identical migration with and without xhHighlights, bidirectional writes and field filtering');

  // Shared global blank overrides API (public read, authenticated write, cross-account sharing, sanitization)
  const overridesPath = '/api/modules/zhengzhi/blank-overrides';
  const savedCookie = cookie;
  cookie = '';
  assert.deepEqual(await api(overridesPath), { overrides: { disabled: {}, added: {} }, updatedAt: 0, updatedBy: null });
  await api(overridesPath, 'PUT', { overrides: { disabled: { 'b-58': true }, added: {} } }, 401);
  cookie = savedCookie;
  for (const method of ['GET', 'PUT']) await api('/api/modules/unknown/blank-overrides', method, undefined, 404);
  await api(overridesPath, 'PUT', { overrides: [] }, 400);
  const putOv = await api(overridesPath, 'PUT', {
    overrides: {
      disabled: { 'b-58': true, badKey: true, 'b-1': false },
      added: {
        'u-3-b-12': [
          { start: 94, end: 98, answer: '社会革命' },
          { start: 96, end: 99, answer: '重叠丢弃' },
        ],
        'invalid-key': [{ start: 0, end: 2, answer: '忽略' }],
      },
    },
  });
  const expectedOv = {
    disabled: { 'b-58': true },
    added: { 'u-3-b-12': [{ id: 'cb-u-3-b-12-94-98', start: 94, end: 98, answer: '社会革命' }] },
  };
  assert.equal(putOv.ok, true);
  assert.deepEqual(putOv.overrides, expectedOv);
  assert.equal(putOv.updatedBy, credentials.username);
  assert.ok(putOv.updatedAt > 0);
  // Guest (unauthenticated) and a second account both read the shared global overrides
  cookie = '';
  assert.deepEqual(await api(overridesPath), { overrides: expectedOv, updatedAt: putOv.updatedAt, updatedBy: credentials.username });
  await api('/api/register', 'POST', { username: '第二个用户', password: 'sample-456', confirmPassword: 'sample-456' }, 201);
  assert.deepEqual(await api(overridesPath), { overrides: expectedOv, updatedAt: putOv.updatedAt, updatedBy: credentials.username });
  cookie = savedCookie;
  console.log('[PASS] Global shared blank overrides API (public read, auth write, sanitization & cross-account sharing)');
}

async function fixtures(tmp) {
  fs.copyFileSync(path.join(root, 'server.mjs'), path.join(tmp, 'server.mjs'));
  const dir = path.join(tmp, 'public/modules');
  for (const [id, order] of [['alpha', 20], ['beta', 5], ['disabled', 1]]) {
    const folder = path.join(dir, id);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'module.json'), JSON.stringify({
      id, route: '/' + id, order, enabled: id !== 'disabled', entry: 'start.html', stats: [],
    }));
    fs.writeFileSync(path.join(folder, 'start.html'), id);
  }
  const outside = path.join(tmp, 'private');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'hidden.txt'), 'secret');
  fs.symlinkSync(outside, path.join(dir, 'alpha/link'), process.platform === 'win32' ? 'junction' : 'dir');
  await withServer(tmp, tmp, async () => {
    assert.deepEqual((await api('/api/modules')).modules.map(m => m.id), ['beta', 'alpha']);
    assert.equal((await request('/alpha')).bytes.toString(), 'alpha');
    await request('/modules/alpha/link/hidden.txt', 404);
    await request('/disabled', 404);
    await api('/api/modules/disabled/state', 'GET', undefined, 404);
    const before = await api('/api/me');
    assert.ok(before.user);
    const state = { custom: [1, 2, 3] };
    await api('/api/modules/alpha/state', 'PUT', { state });
    assert.deepEqual((await api('/api/modules/alpha/state')).state, state);
    assert.deepEqual(await api('/api/modules/beta/state'), { state: {}, updatedAt: 0 });
    assert.deepEqual(await api('/api/me'), before);
    console.log('[PASS] Restart, module discovery, order, disabled modules, independent state and symlink rejection');
  });
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'study-e2e-'));
try {
  execFileSync(process.execPath, ['tools/verify-data.mjs'], { cwd: root, stdio: 'inherit' });
  await withServer(root, tmp, async () => {
    await routes();
    await gongjiRoutes();
    const db = new DatabaseSync(path.join(tmp, 'study.db'));
    try { await accounts(db); } finally { db.close(); }
    const snapshot = new DatabaseSync(path.join(tmp, 'study.db'), { readOnly: true });
    try { await gongjiState(snapshot); } finally { snapshot.close(); }
  });
  await withServer(root, tmp, async () => {
    assert.deepEqual(await api(gongjiPath), savedGongji);
    assert.deepEqual(await api(gjOverrides), savedOverrides);
    assert.deepEqual(await api(zzOverrides), savedPoliticalOverrides);
    console.log('[PASS] Isolated Gongji and Zhengzhi blank overrides survive restart');
    console.log('[PASS] Gongji state survives server restart');
  });
  await fixtures(tmp);
  console.log('[e2e] ALL CHECKS PASSED');
} catch (error) {
  console.error('[FAIL]', error);
  process.exitCode = 1;
} finally {
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
