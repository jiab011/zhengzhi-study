import vm from 'node:vm';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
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
const adminCredentials = { username: 'jiabao', password: 'admin-sample-123' };
const credentials = { username: '测试用户', password: 'sample-123' };
const empty = { blanks: {}, pk: {}, mcqs: {}, mcqMarks: {}, notes: {}, xhHighlights: {}, mcqEdits: {} };
let port;
let cookie = '';

function hashLegacyPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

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
const gjPrivate = '/api/modules/gongji/user-blanks';
let otherCookie, savedPrivate;

async function gongjiRoutes() {
  const { modules } = await api('/api/modules');
  const meta = modules.find(m => m.id === 'gongji');
  const expected = JSON.parse(fs.readFileSync(path.join(root, 'public/modules/gongji/module.json')));
  const { subtitle, icon, stats } = expected;
  assert.deepEqual(meta, { id: 'gongji', route: '/gongji', title: '公基串讲讲义', order: 20, subtitle, icon, stats });
  const previous = modules.findIndex(m => m.id === 'zhengzhi');
  assert(previous >= 0 && previous < modules.indexOf(meta));
  assert.match((await request('/gongji')).bytes.toString(), /gjSectionTabs/);
  await request('/modules/gongji/module.json', 404);
  const manifest = await api('/data/gongji/manifest.json');
  assert.equal(manifest.schemaVersion, 2);
  assert.deepEqual(manifest.totals, { units:57, blocks:425, blanks:0, paikeng:829, primaryPaikeng:795, mcqs:370 });
  for (const method of ['GET','PUT']) await api(gjPrivate,method,{},401);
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
  const legacyOverride = { disabled: { 'gj-fl-u01-b01-k01': true }, added: {} };
  await api(gjOverrides, 'PUT', { overrides: legacyOverride }, 409);
  savedOverrides = await api(gjOverrides);
  assert.equal(savedOverrides.readOnly,true);
  assert.deepEqual(savedOverrides.overrides, { disabled: {}, added: {} });
  assert.deepEqual(await api(zzOverrides), savedPoliticalOverrides);
  const before = await api(statePath);
  // Legacy /api/state accepts only PUT. Inspect its backing row and /api/me.
  const readLegacy = db.prepare('SELECT * FROM user_states ORDER BY user_id');
  const legacy = readLegacy.all();
  const me = await api('/api/me');
  assert.deepEqual(me.state, before.state);
  const ownerId = me.user.id;
  assert.deepEqual(await api(gongjiPath), { ownerId, state: {}, updatedAt: 0, revision: 0 });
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
  assert.deepEqual(savedGongji, { ownerId, state, updatedAt, revision: updatedAt });
  assert.deepEqual(await api(statePath), before);
  assert.deepEqual(await api('/api/me'), me);
  assert.deepEqual(readLegacy.all(), legacy);
  const window = {};
  vm.runInNewContext((await request('/modules/gongji/progress.js')).bytes.toString(), { window });
  const meta = (await api('/api/modules')).modules.find(m => m.id === 'gongji');
  const { blanks, paikeng, mcqs } = (await api('/data/gongji/manifest.json')).totals;
  for (const metadata of [undefined, meta]) {
    const corrected = structuredClone(savedGongji.state);
    corrected.mcqs['gj-q-bs-004'].fixed = true;
    assert.equal(window.ZZModuleProgress.gongji(corrected, metadata).done, 3);
    assert.deepEqual(structuredClone(window.ZZModuleProgress.gongji(savedGongji.state, metadata)), {
      done: 2, total: blanks + paikeng + mcqs,
      parts: [
        { key: 'blanks', label: '挖空', done: 0, total: blanks },
        { key: 'pk', label: '排坑', done: 1, total: paikeng },
        { key: 'mcqs', label: '选择题', done: 1, total: mcqs },
      ],
    });
  }
  const initial = await api(gjPrivate);
  assert.equal(initial.ownerId, ownerId);
  assert.equal(initial.revision,0);
  const v2 = { ...state, contentVersion: 2, lectureView: 'official' };
  const progress = { ownerId, revision: updatedAt, state: v2 };
  await api(gongjiPath,'PUT',{...progress, ownerId:0},409);
  const saved = await api(gongjiPath,'PUT',progress);
  await api(gongjiPath,'PUT',progress,409);
  await api(gongjiPath,'PUT',{state},409);
  const archived = await api(gongjiPath+'?version=1');
  assert(archived.archived && archived.readOnly);
  assert.deepEqual(archived.state,state);
  const id = 'gj-cb-896e3af8-569a-4cbf-99cb-4dd84a16306a';
  const item = { id,start:0,end:6,answer:'民事权利能力' };
  const body = { ownerId, revision:0, contentVersion:2, added:{'gj-fl-u01-b01':[item]} };
  for (const added of [{bad:[item]}, {'gj-fl-u01-b01':[item,item]}, {'gj-fl-u01-b01':[{...item,answer:'六个无效的字'}]}]) {
    await api(gjPrivate,'PUT',{...body,added},400);
  }
  await api(gjPrivate,'PUT',{...body,added:{'gj-zz-u01-b02-r03:c2':[
    {id,start:27,end:32,answer:'）；\n《论'}
  ]}},400);
  await api(gjPrivate,'PUT',{...body, ownerId:0},409);
  savedPrivate = await api(gjPrivate,'PUT',body);
  delete savedPrivate.ok;
  assert.deepEqual(savedPrivate.activeIds,[id]);
  assert.deepEqual(savedPrivate.added,body.added);
  await api(gjPrivate,'PUT',body,409);
  savedGongji = await api(gongjiPath);
  assert.equal(savedGongji.revision,saved.revision);
  assert.deepEqual(savedGongji.state, v2);
  const progressOnly = await api(gjPrivate+'?progress=1');
  assert(!('added' in progressOnly));
  assert.equal(window.ZZModuleProgress.gongji({...v2, blanks:{[id]:{graded:true,ok:true}}},meta,progressOnly).done,3);
  const active = cookie;
  cookie = otherCookie;
  assert.deepEqual((await api(gjPrivate)).added,{});
  assert.equal((await api(gongjiPath+'?version=1')).state,null);
  await api(gjPrivate,'PUT',{...body,revision:savedPrivate.revision},409);
  cookie = active;
  assert.deepEqual(await api(gjPrivate),savedPrivate);
  console.log('[PASS] Gongji v2, private blank isolation, stale revisions, immutable v1 archive, progress');
}

async function routes() {
  assert.deepEqual(await api('/healthz'), { ok: true });
  assert.equal((await request('/healthz', 200, 'HEAD')).bytes.length, 0);
  assert.equal((await request('/index.html', 302)).headers.location, '/zhengzhi');
  await request('/favicon.ico', 204);
  const hub = await request('/');
  assert.match(hub.headers['content-type'], /^text\/html/);
  const page = await request('/zhengzhi');
  assert.notEqual(page.headers.etag, hub.headers.etag);
  assert.match(page.bytes.toString(), /<title>小黑政治理论/);
  const notebook = await request('/cuoti');
  assert.match(notebook.headers['content-type'], /^text\/html/);
  assert.match(notebook.bytes.toString(), /<title>错题本<\/title>/);
  assert.doesNotMatch(hub.bytes.toString() + notebook.bytes.toString(), /xingce|北宋行测文理/i);
  await request('/modules/cuoti/wrong-agg.js');
  await request('/modules/cuoti/cuoti.js');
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
  assert.equal(title, '小黑政治理论');
  const window = {};
  vm.runInNewContext((await request('/modules/zhengzhi/progress.js')).bytes.toString(), { window });
  const corrected = { mcqs: { 'mcq-1-1': { ok: false, fixed: true } } };
  assert.equal(window.ZZModuleProgress.zhengzhi(corrected, manifest).done, 1);
  assert.equal(modules.find(m => m.id === 'cuoti')?.title, '错题本');
  assert.deepEqual(modules.find(m => m.id === id), { id, route, title, subtitle, icon, order, stats });
  console.log('[PASS] Static boundaries and public module metadata');
}

async function legacyDbMigrationAndAuthPolicies(tmpRoot) {
  const legacyDir = path.join(tmpRoot, 'legacy-prod-db');
  fs.mkdirSync(legacyDir, { recursive: true });
  const dbPath = path.join(legacyDir, 'study.db');
  const seedDb = new DatabaseSync(dbPath);
  const hashes = {
    jiabao: hashLegacyPassword('jiabao-old-pw'),
    wangrui: hashLegacyPassword('wangrui-old-pw'),
    litianyu: hashLegacyPassword('litianyu-old-pw'),
  };
  try {
    seedDb.exec(`
      CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL,
        username_lower TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE module_states (
        user_id INTEGER, module_id TEXT, state_json TEXT, updated_at INTEGER,
        PRIMARY KEY (user_id, module_id)
      );
      INSERT INTO module_states VALUES (2, 'gongji', '{"v":1}', 123);
      CREATE TABLE user_states (
        user_id INTEGER PRIMARY KEY,
        state_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
    const ins = seedDb.prepare('INSERT INTO users (username, username_lower, password_hash, created_at) VALUES (?, ?, ?, ?)');
    ins.run('jiabao', 'jiabao', hashes.jiabao, 1700000001000);
    ins.run('wangrui', 'wangrui', hashes.wangrui, 1700000002000);
    ins.run('litianyu', 'litianyu', hashes.litianyu, 1700000003000);
    seedDb.prepare('INSERT INTO user_states (user_id, state_json, updated_at) VALUES (?, ?, ?)').run(
      2,
      JSON.stringify({ ...empty, notes: { 'u-1': '老数据保留' } }),
      1700000005000
    );
  } finally {
    seedDb.close();
  }

  const prevCookie = cookie;
  cookie = '';
  try {
    await withServer(root, legacyDir, async () => {
      // 1. Verify schema migration added `role` column and preserved existing password hashes
      const ro = new DatabaseSync(dbPath, { readOnly: true });
      try {
        assert.equal(ro.prepare('SELECT COUNT(*) AS n FROM module_grants').get().n, 0);
        assert.deepEqual({ ...ro.prepare('SELECT * FROM module_states').get() },
          { user_id: 2, module_id: 'gongji', state_json: '{"v":1}', updated_at: 123 });
        const cols = ro.prepare('PRAGMA table_info(users)').all().map(c => c.name);
        assert.ok(cols.includes('role'), 'users table must gain role column');
        const rows = ro.prepare('SELECT username_lower, password_hash, role FROM users ORDER BY id').all().map(r => ({ ...r }));
        assert.deepEqual(rows, [
          { username_lower: 'jiabao', password_hash: hashes.jiabao, role: 'admin' },
          { username_lower: 'wangrui', password_hash: hashes.wangrui, role: 'user' },
          { username_lower: 'litianyu', password_hash: hashes.litianyu, role: 'user' },
        ]);
      } finally {
        ro.close();
      }

      // 2. Existing accounts log in with unchanged passwords & expected roles
      const adminLogin = await api('/api/login', 'POST', { username: 'jiabao', password: 'jiabao-old-pw' });
      assert.equal(adminLogin.user.username, 'jiabao');
      assert.equal(adminLogin.user.role, 'admin');
      assert.equal(adminLogin.user.isAdmin, true);
      const adminCookie = cookie;
      assert.deepEqual((await api('/api/me')).user, adminLogin.user);

      // Re-registering jiabao must return 409
      cookie = '';
      await api('/api/register', 'POST', {
        username: 'jiabao', password: 'another-password', confirmPassword: 'another-password',
      }, 409);

      const wangruiLogin = await api('/api/login', 'POST', { username: 'wangrui', password: 'wangrui-old-pw' });
      assert.equal(wangruiLogin.user.role, 'user');
      assert.equal(wangruiLogin.user.isAdmin, false);
      assert.deepEqual(wangruiLogin.state.notes, { 'u-1': '老数据保留' });
      const wangruiCookie = cookie;
      for (const id of ['moni', 'chongci']) {
        const url = '/api/modules/' + id + '/state';
        assert.deepEqual((await api(url)).state, {});
        const state = { v: 1, ans: { legacy: { answer: 'A' } } };
        await api(url, 'PUT', { state });
        assert.deepEqual((await api(url)).state, state);
      }
      assert.deepEqual((await api('/api/me')).state.notes, wangruiLogin.state.notes);

      cookie = '';
      const litianyuLogin = await api('/api/login', 'POST', { username: 'litianyu', password: 'litianyu-old-pw' });
      assert.equal(litianyuLogin.user.role, 'user');
      assert.equal(litianyuLogin.user.isAdmin, false);

      // 3. register-check behavior
      cookie = '';
      assert.deepEqual(await api('/api/auth/register-check', 'POST', { username: 'hansongyao' }), { exists: false, requiresAdmin: false });
      assert.deepEqual(await api('/api/auth/register-check', 'POST', { username: 'DongHanXi' }), { exists: false, requiresAdmin: false });
      assert.deepEqual(await api('/api/auth/register-check', 'POST', { username: 'newuser' }), { exists: false, requiresAdmin: true });
      assert.deepEqual(await api('/api/auth/register-check', 'POST', { username: 'jiabao' }), { exists: true, requiresAdmin: false });
      assert.deepEqual(await api('/api/auth/register-check', 'POST', { username: 'wangrui' }), { exists: true, requiresAdmin: false });

      // 4. Invited whitelist self-registration & duplicate rejection (409)
      const hsyReg = await api('/api/register', 'POST', {
        username: 'hansongyao', password: 'hsy-password-1', confirmPassword: 'hsy-password-1',
      }, 201);
      assert.equal(hsyReg.user.username, 'hansongyao');
      assert.equal(hsyReg.user.role, 'user');
      assert.equal(hsyReg.user.isAdmin, false);
      assert.deepEqual(await api('/api/auth/register-check', 'POST', { username: 'hansongyao' }), { exists: true, requiresAdmin: false });
      const hsyDup = await api('/api/register', 'POST', {
        username: 'HanSongYao', password: 'hsy-password-2', confirmPassword: 'hsy-password-2',
      }, 409);
      assert.equal(hsyDup.error, '该账号已被注册，请直接登录');

      cookie = '';
      const dhxReg = await api('/api/register', 'POST', {
        username: 'donghanxi', password: 'dhx-password-1', confirmPassword: 'dhx-password-1',
      }, 201);
      assert.equal(dhxReg.user.username, 'donghanxi');
      assert.equal(dhxReg.user.role, 'user');
      assert.equal(dhxReg.user.isAdmin, false);
      await api('/api/register', 'POST', {
        username: 'donghanxi', password: 'dhx-password-2', confirmPassword: 'dhx-password-2',
      }, 409);

      // 5. Third-party account (outsider) requires jiabao approval
      cookie = '';
      const noAdmin = await api('/api/register', 'POST', {
        username: 'outsider', password: 'out-password-1', confirmPassword: 'out-password-1',
      }, 403);
      assert.equal(noAdmin.code, 'ADMIN_APPROVAL_REQUIRED');

      const nonAdminAttempt = await api('/api/register', 'POST', {
        username: 'outsider', password: 'out-password-1', confirmPassword: 'out-password-1',
        adminUsername: 'hansongyao', adminPassword: 'hsy-password-1',
      }, 403);
      assert.equal(nonAdminAttempt.code, 'ADMIN_APPROVAL_FAILED');

      const badAdminPw = await api('/api/register', 'POST', {
        username: 'outsider', password: 'out-password-1', confirmPassword: 'out-password-1',
        adminUsername: 'jiabao', adminPassword: 'wrong-admin-password',
      }, 403);
      assert.equal(badAdminPw.code, 'ADMIN_APPROVAL_FAILED');

      const approved = await api('/api/register', 'POST', {
        username: 'outsider', password: 'out-password-1', confirmPassword: 'out-password-1',
        adminUsername: 'jiabao', adminPassword: 'jiabao-old-pw',
      }, 201);
      assert.equal(approved.user.username, 'outsider');
      assert.equal(approved.user.role, 'user');
      assert.equal(approved.user.isAdmin, false);
      const outsiderCookie = cookie;
      // Outsider can read/write own state and re-login
      const putOut = await api(statePath, 'PUT', { state: { ...empty, notes: { 'u-2': '外部审批账号笔记' } } });
      assert.equal(putOut.ok, true);
      assert.deepEqual((await api(statePath)).state.notes, { 'u-2': '外部审批账号笔记' });
      cookie = '';
      const outLogin = await api('/api/login', 'POST', { username: 'outsider', password: 'out-password-1' });
      assert.equal(outLogin.user.username, 'outsider');
      assert.equal(outLogin.user.isAdmin, false);

      // 6. GET /api/admin/users access control & zero password leakage
      cookie = '';
      await api('/api/admin/users', 'GET', undefined, 401);
      cookie = wangruiCookie;
      await api('/api/admin/users', 'GET', undefined, 403);
      cookie = outsiderCookie;
      await api('/api/admin/users', 'GET', undefined, 403);

      cookie = adminCookie;
      const rawAdminResp = await request('/api/admin/users', 200, 'GET', { cookie });
      const rawText = rawAdminResp.bytes.toString('utf8');
      assert.doesNotMatch(rawText, /password/i);
      assert.ok(!rawText.includes(hashes.jiabao.split(':')[0]), 'must not leak salt');
      const adminData = JSON.parse(rawText);
      assert.deepEqual(
        adminData.users.map(u => ({ username: u.username, role: u.role })),
        [
          { username: 'jiabao', role: 'admin' },
          { username: 'wangrui', role: 'user' },
          { username: 'litianyu', role: 'user' },
          { username: 'hansongyao', role: 'user' },
          { username: 'donghanxi', role: 'user' },
          { username: 'outsider', role: 'user' },
        ]
      );
      for (const u of adminData.users) {
        assert.deepEqual(Object.keys(u).sort(), ['createdAt', 'grants', 'id', 'role', 'username']);
      }
      assert.deepEqual(adminData.invited, [
        { username: 'hansongyao', registered: true },
        { username: 'donghanxi', registered: true },
      ]);
      console.log('[PASS] Legacy DB migration, admin approval, invited whitelist & /api/admin/users');
    });
  } finally {
    cookie = prevCookie;
  }
}

let savedPrefs;
async function preferences() {
  assert.deepEqual(await api('/api/prefs'), { prefs: {}, updatedAt: 0 });
  const homeOrder = ['cuoti', 'future-module_1', 'moni', ...Array.from({ length: 35 }, (_, i) => 'test' + i)];
  const dirty = [null, 'BAD', '中文', 'a/b', 1, '', 'x'.repeat(33), 'cuoti', ...homeOrder];
  const { ok, prefs, updatedAt } = await api('/api/prefs', 'PUT', { prefs: { homeOrder: dirty, extra: true } });
  assert(ok && updatedAt > 0);
  assert.deepEqual(prefs, { homeOrder: homeOrder.slice(0, 32) });
  savedPrefs = { prefs, updatedAt };
  await api('/api/prefs', 'PUT', { prefs: { homeOrder: 'bad' } }, 400);
  await api('/api/prefs', 'PUT', { prefs: { homeOrder: ['x'.repeat(2048)] } }, 413);
  assert.deepEqual(await api('/api/prefs'), savedPrefs);
  console.log('[PASS] Preferences require login, sanitize and deduplicate IDs, retain unknown IDs and limit size');
}

async function checkQuizPng(url, session, controlled = false) {
  const file = fs.readFileSync(path.join(root, 'public', url));
  assert(file.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')), url);
  const headers = { cookie: session };
  let etag;
  for (const method of ['GET', 'HEAD']) {
    const result = await request(url, 200, method, headers);
    assert.equal(result.headers['content-type'], 'image/png', url);
    assert.equal(Number(result.headers['content-length']), file.length, url);
    if (method === 'GET') {
      assert(result.bytes.equals(file), url);
      etag = result.headers.etag;
      assert.ok(etag, url);
    } else assert.equal(result.bytes.length, 0, url);
    const cached = await request(url, 304, method, { ...headers, 'If-None-Match': etag });
    assert.equal(cached.bytes.length, 0, url);
    for (const response of [result, cached]) {
      assert.equal(response.headers.etag, etag, url);
      assert.equal(response.headers['cache-control'], controlled ? 'no-store' : 'no-cache', url);
      if (controlled) assert.match(response.headers.vary, /\bCookie\b/i, url);
    }
  }
  return etag;
}

async function publicQuizMedia(session) {
  for (const [bank, count] of [['moni', 37], ['chongci', 9]]) {
    const prefix = '/data/' + bank + '/media/';
    const files = fs.readdirSync(path.join(root, 'public', prefix));
    assert.equal(files.length, count, bank);
    for (const file of files) await checkQuizPng(prefix + file, session);
    for (const method of ['GET', 'HEAD']) {
      await request(prefix + 'missing.png', 404, method, { cookie: session });
    }
  }
}

const referenceState = '/api/modules/zhishiku/state';
const savedReference = { v: 1, bookmarks: { 'k-4-1-06-02': { on: true, t: 123 } } };
async function referenceBook(admin, regular) {
  cookie = '';
  const page = (await request('/zhishiku')).bytes;
  assert.match(page.toString(), /zskContent/);
  for (const url of ['/zhishiku/', '/zhishiku/index.html', '/modules/zhishiku/index.html']) {
    assert.deepEqual((await request(url)).bytes, page);
  }
  for (const method of ['GET', 'HEAD']) await request('/modules/zhishiku/module.json', 404, method);
  const manifest = await api('/data/zhishiku/manifest.json');
  assert.equal(manifest.schemaVersion, 2);
  assert.equal(manifest.sections.flatMap(s => s.toc).filter(h => h.kind === 'unit').length, 844);
  assert.equal((await api('/api/modules')).modules.find(m => m.id === 'zhishiku').subtitle, '6 卷 · 844 词条');
  assert.deepEqual(manifest.sections.map(s => s.file), Array.from({ length: 6 }, (_, i) => 'vol0' + (i + 1) + '.json'));
  for (const file of ['manifest.json', ...manifest.sections.map(s => s.file)]) {
    const url = '/data/zhishiku/' + file;
    const { bytes, headers } = await request(url);
    assert.deepEqual(bytes, fs.readFileSync(path.join(root, 'public', url)));
    assert.match(headers['content-type'], /^application\/json/);
    assert(headers.etag);
    await request(url, 304, 'GET', { 'If-None-Match': headers.etag });
    const gzip = await request(url, 200, 'GET', { 'Accept-Encoding': 'gzip' });
    assert.equal(gzip.headers['content-encoding'], 'gzip');
    assert(gzip.bytes.length < bytes.length);
    assert.equal((await request(url, 200, 'HEAD')).bytes.length, 0);
  }
  const window = {};
  vm.runInNewContext((await request('/modules/zhishiku/progress.js')).bytes.toString(), { window });
  assert.deepEqual(JSON.parse(JSON.stringify(window.ZZModuleProgress.zhishiku(savedReference))),
    { done: 0, total: 0, parts: [] });
  for (const method of ['GET', 'PUT']) await api(referenceState, method, { state: {} }, 401);
  cookie = regular;
  assert.deepEqual((await api(referenceState)).state, {});
  const max = 2 ** 21 - Buffer.byteLength(JSON.stringify({ state: { text: '' } }));
  await api(referenceState, 'PUT', { state: { text: 'x'.repeat(max) } });
  await api(referenceState, 'PUT', { state: savedReference });
  await api(referenceState, 'PUT', { state: { text: 'x'.repeat(max + 1) } }, 413);
  cookie = admin;
  assert.deepEqual((await api(referenceState)).state, {});
  const other = { v: 1, position: { section: 'vol06', unit: 'k-a-1-04-05' } };
  await api(referenceState, 'PUT', { state: other });
  assert.deepEqual((await api(referenceState)).state, other);
  cookie = regular;
  assert.deepEqual((await api(referenceState)).state, savedReference);
  console.log('[PASS] Zhishiku public pages, seven JSON files, guest 401, two accounts and exact 2 MiB limit');
}

async function quizAccess(admin, member) {
  const regular = cookie;
  await referenceBook(admin, regular);
  const endpoint = '/api/admin/users/' + member.id + '/grants';
  const protectedMedia = '/data/xingce/media/li-img-002.png';
  // Use the actual authorized tag to exercise denied conditional requests even with a warm cache.
  const mediaTag = await checkQuizPng(protectedMedia, admin, true);
  const publicIds = ['zhengzhi', 'gongji', 'zhishiku', 'moni', 'chongci', 'cuoti'];
  const grantedIds = [...publicIds.slice(0, -1), 'xingce', 'cuoti'];
  async function check(allowed) {
    const list = await request('/api/modules', 200, 'GET', { cookie });
    assert.equal(list.headers['cache-control'], 'no-store');
    assert.match(list.headers.vary, /\bCookie\b/i);
    const ids = JSON.parse(list.bytes).modules.map(m => m.id);
    assert.deepEqual(ids, allowed ? grantedIds : publicIds);
    if (!allowed) {
      assert.doesNotMatch(list.bytes.toString(), /xingce|北宋行测文理/i);
      const denied = await request('/api/modules/xingce/state', 404, 'PUT', { cookie }, '{}');
      assert.equal(denied.headers['cache-control'], 'no-store');
      assert.match(denied.headers.vary, /\bCookie\b/i);
      assert.deepEqual(JSON.parse(denied.bytes), { error: 'Not found' });
    }
    for (const url of ['/xingce', '/modules/xingce/module.json', '/modules/xingce/index.html',
      '/modules/xingce/xingce.js', '/modules/xingce/progress.js', '/data/xingce/manifest.json',
      '/data/xingce/ziliao.json', '/api/modules/xingce/state']) {
      const status = allowed && !url.endsWith('/module.json') ? 200 : 404;
      const { headers, bytes } = await request(url, status, 'GET', { cookie });
      if (!allowed) assert.deepEqual(JSON.parse(bytes), { error: 'Not found' });
      assert.equal(headers['cache-control'], 'no-store');
      assert.match(headers.vary, /\bCookie\b/i);
    }
    for (const cat of ['yanyu', 'luoji', 'ziliao', 'shuliang']) {
      const url = '/modules/xingce/explanations/' + cat + '.json';
      for (const method of ['GET', 'HEAD']) {
        const { headers, bytes } = await request(url, allowed ? 200 : 404, method, { cookie });
        assert.equal(headers['cache-control'], 'no-store');
        assert.match(headers.vary, /\bCookie\b/i);
        if (method === 'HEAD') assert.equal(bytes.length, 0);
        else if (allowed) assert(bytes.equals(fs.readFileSync(path.join(root, 'public', url))), url);
        else assert.deepEqual(JSON.parse(bytes), { error: 'Not found' });
      }
    }
    if (allowed) return checkQuizPng(protectedMedia, cookie, true);
    for (const method of ['GET', 'HEAD']) {
      for (const extra of [{}, { 'If-None-Match': mediaTag }]) {
        const { headers, bytes } = await request(protectedMedia, 404, method, { cookie, ...extra });
        assert.equal(headers['cache-control'], 'no-store');
        assert.match(headers.vary, /\bCookie\b/i);
        assert.equal(headers.etag, undefined);
        if (method === 'GET') assert.deepEqual(JSON.parse(bytes), { error: 'Not found' });
        else assert.equal(bytes.length, 0);
      }
    }
  }
  async function exercise(id, owner) {
    await request('/' + id, 200, 'GET', { cookie });
    for (const file of fs.globSync('**/*.json', { cwd: path.join(root, 'public/data', id) })) {
      await api('/data/' + id + '/' + file.replaceAll('\\', '/'));
    }
    if (!owner) return;
    const url = '/api/modules/' + id + '/state';
    const state = { owner, ans: { example: { answer: 'B' } } };
    await api(url, 'PUT', { state });
    assert.deepEqual((await api(url)).state, state);
  }
  cookie = '';
  await check(false);
  for (const session of ['', regular, admin]) await publicQuizMedia(session);
  console.log('[PASS] 46 quiz PNGs for guests, members and admins, GET/HEAD, bytes, ETag, 304 and missing files');
  for (const id of ['moni', 'chongci']) await exercise(id);
  cookie = regular;
  await check(false);
  for (const id of ['moni', 'chongci']) await exercise(id, member.id);
  cookie = admin;
  await check(true);
  await exercise('xingce', 'jiabao');
  await api(endpoint, 'PUT', { modules: ['xingce'] });
  cookie = regular;
  await check(true);
  await exercise('xingce', member.id);
  // The same source ID may be stored directly or inside a material, review or drawing key.
  const hidden = {
    optMarks: { 'xc-l-016': { A: '?', C: 'v' } },
    mcqEdits: { 'xc-l-001': { answer: 'D', explanation: '不可见' } },
    expMarks: { 'xc-l-001': [{ kind: 'note', note: '授权前不可见' }] },
    hl: {
      'moni:xc-l-001': { exp: [{ s: 0, e: 2, q: '旧注', rev: 'edcba123' }] },
      'xc-l-m002': { mat: [[2, 4]] }
    },
    ans: { 'xc-l-001': { c: 'A', ok: 0, n: 1 } },
    wrong: { 'xingce:xc-l-001': { n: 1, cleared: false } },
    drawings: { 'moni:xingce:practice:q:xc-l-001': [{ v: 2, anchor: 'B', pts: [[0.1, 10]] }] }
  };
  const visible = {
    optMarks: {},
    mcqEdits: { 'moni.BS01.25': { answer: 'B' } },
    expMarks: { 'moni.BS01.25': [{ kind: 'hl', c: 2, start: 0, end: 1, q: '甲' }] },
    hl: { 'moni.BS01.25': { exp: [[0, 1]] } }, ans: {}, wrong: {}, drawings: {}
  };
  const urls = ['moni', 'cuoti', 'chongci'].map(id => '/api/modules/' + id + '/state');
  const previous = new Map();
  const withHidden = state => Object.fromEntries(Object.keys(hidden).map(k => [k, { ...state[k], ...hidden[k] }]));
  for (const url of urls) {
    previous.set(url, (await api(url)).state);
    await api(url, 'PUT', { state: withHidden(visible) });
    assert.deepEqual((await api(url)).state, withHidden(visible));
  }
  cookie = admin;
  await api(endpoint, 'PUT', { modules: [] });
  cookie = regular;
  await check(false);
  const edited = { ...visible, mcqEdits: { 'moni.BS01.25': { answer: 'C' } } };
  for (const url of urls) {
    assert.deepEqual((await api(url)).state, visible);
    await api(url, 'PUT', { state: [] }, 400);
    const forged = structuredClone(edited);
    for (const [field, rows] of Object.entries(hidden)) {
      forged[field][Object.keys(rows)[0]] = { answer: 'A' };
      forged[field]['xc-w-002'] = { answer: 'B' };
    }
    forged.optMarks['xc-l-016'] = { A: 'x' };
    forged.pkMarks = { 'gj-mk-pk01': '?' };
    await api(url, 'PUT', { state: forged });
    assert.deepEqual((await api(url)).state, edited);
    // A subsequent partial or old-client save must not drop the invisible fields either.
    await api(url, 'PUT', { state: { ...edited, drawings: [], wrong: undefined } });
    await api(url, 'PUT', { state: edited, triPatch: { optMarks: { 'xc-l-016': { A: ['?', null] } } } });
    assert.deepEqual((await api(url)).state, edited);
  }
  cookie = admin;
  await api(endpoint, 'PUT', { modules: ['xingce'] });
  cookie = regular;
  for (const url of urls) {
    assert.deepEqual((await api(url)).state, withHidden(edited));
    await api(url, 'PUT', { state: previous.get(url), triPatch: { optMarks: { 'xc-l-016': { A: ['?', null], C: ['v', null] } } } });
  }
  console.log('[PASS] Four controlled explanation shards and seven private state maps across revoke, edit and regrant');
  cookie = admin;
  await api(endpoint, 'PUT', { modules: [] });
  cookie = regular;
  console.log('[PASS] Real quiz routes, shards, grants, privacy, revocation and progress');
}

// Run on the second user's fresh account, without modifying the restart fixtures.
async function marginStates() {
  const valid = { v: 1, id: 'mn-valid', body: '页边随记\n第二行', color: 'clay', createdAt: 1, updatedAt: 2,
    target: { kind: 'margin', blockId: 'k-4-1-06-04-b02', part: 'row', rowId: 'r01', fraction: .25 } };
  const tomb = { ...valid, id: 'mn-removed', body: '', deleted: true };
  const old = { ...valid, id: tomb.id };
  for (const url of [gongjiPath, statePath, referenceState, '/api/modules/moni/state', '/api/state']) {
    const read = async () => (await api(url === '/api/state' ? '/api/me' : url)).state;
    const write = async marginNotes => {
      const notes = { keep: [{ content: '旧注', color: 'moss', extension: { keep: 1 } }] };
      assert((await api(url, 'PUT', { state: { v: 1, notes, marginNotes } })).ok);
      const result = await read();
      assert.deepEqual(result.notes, notes, url);
      if (url === '/api/state') assert.deepEqual(result, (await api(statePath)).state);
      return result.marginNotes;
    };
    const malformed = [
      ...[null, 'text', 42, {}, []],
      ...[{ id: '__proto__' }, { id: 'constructor' }, { body: '字'.repeat(4001) }, { color: 'red' },
        { body: '\x00' }, { createdAt: 3 }, { deleted: 1 }, { target: { ...valid.target, fraction: -1 } },
        { target: { ...valid.target, rowId: 'prototype' } }].map((v,i) => ({ ...valid, id: 'bad-' + i, ...v }))
    ];
    if (url.includes('/moni/')) malformed.push({ ...valid, id: 'bad-mix', target: { ...valid.target, blockId: 'xc-demo' } });
    const extra = JSON.parse('{"__proto__":{"polluted":true},"future":1}');
    assert.deepEqual(await write([{ ...valid, ...extra, target: { ...valid.target, ...extra } },
      ...malformed, old, tomb, old, { ...old, updatedAt: 1 }]), [valid, tomb], url);
    assert.deepEqual(await write({ [valid.id]: valid, [tomb.id]: tomb, bad: valid, ...extra }),
      { [valid.id]: valid, [tomb.id]: tomb }, url);
    // A second client can upload an old list after the first client's deletion.
    assert.deepEqual(await write([old, { ...valid, updatedAt: 1, body: '旧版本' }]), [tomb, valid], url);
    assert((await api(url, 'PUT', { state: { v: 1, notes: { legacy: true } } })).ok);
    const fromOldClient = await read();
    assert.deepEqual(fromOldClient.marginNotes, [tomb, valid], url);
    assert.deepEqual(fromOldClient.notes, { legacy: true });
    assert.equal(await write('wrong'), undefined);
    const many = Array.from({ length: 2002 }, (_, i) => ({ ...valid, id: 'mn-' + i }));
    const limited = await write([...many, { ...tomb, id: many[0].id }]);
    assert.equal(limited.length, 2000, url);
    assert(limited[0].deleted && limited[1999].id === 'mn-1999');
    assert.deepEqual(await write([valid]), [valid]);
  }
  console.log('[PASS] Four module states + legacy politics, marginNotes lists/maps, invalid fields, 4000/2000 caps, deletion ties');
}

async function accounts(db) {
  assert.deepEqual(await api('/api/me'), { user: null });
  const publicList = await request('/api/modules');
  assert.deepEqual(JSON.parse(publicList.bytes).modules.map(m => m.id),
    ['zhengzhi', 'gongji', 'zhishiku', 'moni', 'chongci', 'cuoti']);
  assert.doesNotMatch(publicList.bytes.toString(), /xingce|北宋行测文理/i);
  const denied = await request('/xingce', 404);
  assert.equal(denied.headers['cache-control'], 'no-store');
  assert.match(denied.headers.vary, /\bCookie\b/i);
  await api(statePath, 'GET', undefined, 401);
  await api('/api/prefs', 'GET', undefined, 401);
  await api('/api/prefs', 'PUT', { prefs: { homeOrder: ['cuoti'] } }, 401);
  for (const url of [statePath, '/api/state']) await api(url, 'PUT', {}, 401);

  // Cold-start empty DB: non-invited blocked before jiabao init; jiabao initializes as super admin
  assert.deepEqual(await api('/api/auth/register-check', 'POST', { username: 'jiabao' }), { exists: false, requiresAdmin: false });
  assert.deepEqual(await api('/api/auth/register-check', 'POST', { username: credentials.username }), { exists: false, requiresAdmin: true });
  await api('/api/register', 'POST', { ...credentials, confirmPassword: credentials.password }, 403);

  const adminInit = await api('/api/register', 'POST', {
    ...adminCredentials,
    confirmPassword: adminCredentials.password,
  }, 201);
  const quizAdmin = cookie;
  assert.equal(adminInit.user.role, 'admin');
  assert.equal(adminInit.user.isAdmin, true);
  assert.deepEqual((await api('/api/admin/users')).invited, [
    { username: 'hansongyao', registered: false },
    { username: 'donghanxi', registered: false },
  ]);
  cookie = '';

  const signup = {
    ...credentials,
    confirmPassword: credentials.password,
    adminUsername: adminCredentials.username,
    adminPassword: adminCredentials.password,
  };
  const registered = await api('/api/register', 'POST', signup, 201);
  const { user } = registered;
  await quizAccess(quizAdmin, user);
  assert.equal(user.role, 'user');
  assert.equal(user.isAdmin, false);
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
  await preferences();
  for (const method of ['GET', 'PUT']) await api('/api/modules/unknown/state', method, undefined, 404);
  await api(statePath, 'PUT', { state: null }, 400);
  await api(statePath, 'PUT', { notes: { big: 'x'.repeat(2 ** 21) } }, 413);
  console.log('[PASS] Registration, login, logout, sessions, authorization and state limits');

  const legacy = db.prepare('SELECT state_json, updated_at FROM user_states WHERE user_id = ?');
  const current = db.prepare("SELECT state_json, updated_at FROM module_states WHERE user_id = ? AND module_id = 'zhengzhi'");
  assert.equal(current.get(user.id), undefined);
  const original = { blanks: { b: true }, pk: { p: 1 }, mcqs: { m: 'A' }, mcqMarks: { m: true }, notes: { n: '老进度' } };
  db.prepare('UPDATE user_states SET state_json = ?, updated_at = 122 WHERE user_id = ?').run(JSON.stringify(original), user.id);
  assert.deepEqual(await api(statePath), { state: { ...original, xhHighlights: {}, mcqEdits: {} }, updatedAt: 122 });
  assert.deepEqual(current.get(user.id), legacy.get(user.id));

  // Simulate an account saved by the pre-split highlight release.
  db.prepare("DELETE FROM module_states WHERE user_id = ? AND module_id = 'zhengzhi'").run(user.id);
  const initial = { ...original, xhHighlights: { 'u1-b-0|0': [{ start: 1, end: 4 }] } };
  const raw = JSON.stringify(initial, null, 2);
  db.prepare('UPDATE user_states SET state_json = ?, updated_at = 123 WHERE user_id = ?').run(raw, user.id);
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await api(statePath), { state: { ...initial, mcqEdits: {} }, updatedAt: 123 });
    assert.equal(current.get(user.id).state_json, raw);
    assert.deepEqual(current.get(user.id), legacy.get(user.id));
  }
  for (const target of [statePath, '/api/state']) {
    const xhHighlights = { ...initial.xhHighlights, 'u1-b-1|c': [{ start: 0, end: target === statePath ? 3 : 7 }] };
    const state = { ...initial, mcqs: { m: { pick: 'A', ok: false, fixed: true, fixedAt: 345 } }, notes: { n: target }, xhHighlights,
      mcqEdits: { 'mcq-1-1': { answer: 'B', explanation: '**修订**\n第二行', updatedAt: 1234 } } };
    const result = await api(target, 'PUT', { state: { ...state, unknown: 1 } });
    const { updatedAt } = result;
    assert.ok(updatedAt > 123);
    assert.deepEqual(result, { ok: true, updatedAt });
    assert.deepEqual(current.get(user.id), legacy.get(user.id));
    assert.equal(legacy.get(user.id).state_json, JSON.stringify(state));
    assert.deepEqual(await api('/api/me'), { user, state, updatedAt });
    assert.deepEqual(await api(statePath), { state, updatedAt });
  }
  await api('/api/state', 'PUT', { state: { mcqEdits: {
    'mcq-1-1': { answer: 'b', explanation: 'a\x00' + '文'.repeat(4500), extra: true },
    'mcq-1-2': { answer: 'AB' }, 'mcq-1-3': { answer: 'E' }, 'bad id': { answer: 'A' }
  } } });
  assert.deepEqual((await api(statePath)).state.mcqEdits, { 'mcq-1-1': { answer: 'B', explanation: 'a' + '文'.repeat(3999) } });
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
  await api('/api/register', 'POST', {
    username: '第二个用户',
    password: 'sample-456',
    confirmPassword: 'sample-456',
    adminUsername: adminCredentials.username,
    adminPassword: adminCredentials.password,
  }, 201);
  assert.deepEqual(await api(overridesPath), { overrides: expectedOv, updatedAt: putOv.updatedAt, updatedBy: credentials.username });
  assert.deepEqual(await api('/api/prefs'), { prefs: {}, updatedAt: 0 });
  await marginStates();
  otherCookie = cookie;
  cookie = savedCookie;
  console.log('[PASS] Global shared blank overrides API (public read, auth write, sanitization & cross-account sharing)');
}

async function controlledAccess(member) {
  const memberCookie = cookie;
  const endpoint = '/api/admin/users/' + member.id + '/grants';
  const grant = { modules: ['restricted'] };
  const state = '/api/modules/restricted/state';
  const overrides = '/api/modules/restricted/blank-overrides';
  function checkPrivacy({ headers }) {
    assert.equal(headers['cache-control'], 'no-store');
    assert.match(headers.vary, /\bCookie\b/i);
  }
  async function checkAccess(allowed) {
    const list = await request('/api/modules', 200, 'GET', { cookie });
    checkPrivacy(list);
    const item = JSON.parse(list.bytes).modules.find(m => m.id === 'restricted');
    assert.equal(!!item, allowed);
    if (allowed) {
      assert.deepEqual(item.card, { type: 'quiz' });
      assert(!('visibility' in item || 'entry' in item));
    }
    for (const url of ['/restricted', '/restricted/', '/restricted/index.html',
      '/modules/restricted/index.html', '/data/%72estricted/manifest.json', state, overrides]) {
      const result = await request(url, allowed ? 200 : 404, 'GET', { cookie });
      checkPrivacy(result);
      if (!allowed) assert.deepEqual(JSON.parse(result.bytes), { error: 'Not found' });
    }
    if (!allowed) {
      for (const url of [state, overrides]) checkPrivacy(await request(url, 404, 'PUT', { cookie }, '{}'));
    }
    checkPrivacy(await request('/restricted', allowed ? 304 : 404, 'HEAD', { cookie, 'If-None-Match': '*' }));
  }
  cookie = '';
  await checkAccess(false);
  cookie = memberCookie;
  await checkAccess(false);
  await api(endpoint, 'PUT', grant, 403);
  const admin = await api('/api/login', 'POST', adminCredentials);
  const adminCookie = cookie;
  assert.deepEqual(admin.user.grants, grant.modules);
  await checkAccess(true);
  assert.deepEqual((await api('/api/admin/users')).controlledModules, [{ id: 'restricted', title: '受控' }]);
  await request(endpoint, 403, 'PUT', { cookie, Origin: 'https://other.invalid', 'Content-Type': 'application/json' }, JSON.stringify(grant));
  await request(endpoint, 415, 'PUT', { cookie }, '{}');
  await api('/api/admin/users/' + admin.user.id + '/grants', 'PUT', grant, 400);
  await api('/api/admin/users/999999/grants', 'PUT', grant, 404);
  for (const modules of [null, 'restricted', ['restricted', 'alpha']]) await api(endpoint, 'PUT', { modules }, 400);
  const allowed = await request(endpoint, 200, 'PUT', { cookie, Origin: 'http://' + host + ':' + port,
    'Content-Type': 'application/json; charset=utf-8' }, JSON.stringify(grant));
  assert.deepEqual(JSON.parse(allowed.bytes), { ok: true, userId: member.id, grants: grant.modules });
  assert.deepEqual((await api('/api/admin/users')).users.find(u => u.id === member.id).grants, grant.modules);
  cookie = memberCookie;
  assert.deepEqual((await api('/api/me')).user.grants, grant.modules);
  await checkAccess(true);
  for (const [url, key] of [[state, 'state'], [overrides, 'overrides']]) {
    await api(url, 'PUT', { [key]: { n: 1 } });
    assert.deepEqual((await api(url))[key], { n: 1 });
  }
  cookie = adminCookie;
  assert.deepEqual((await api(endpoint, 'PUT', { modules: [] })).grants, []);
  cookie = memberCookie;
  assert.deepEqual((await api('/api/me')).user.grants, []);
  await checkAccess(false);
  console.log('[PASS] Controlled routes, cache isolation, grant validation, immediate authorization and revocation');
}

async function fixtures(tmp) {
  fs.copyFileSync(path.join(root, 'server.mjs'), path.join(tmp, 'server.mjs'));
  const migration = 'public/assets/js/core/gongji-v2-migrate.js';
  fs.mkdirSync(path.dirname(path.join(tmp,migration)),{recursive:true});
  fs.copyFileSync(path.join(root,migration),path.join(tmp,migration));
  const marks = 'public/assets/js/core/tri-marks.js';
  fs.copyFileSync(path.join(root, marks), path.join(tmp, marks));
  const dir = path.join(tmp, 'public/modules');
  for (const [id, order] of [['alpha', 20], ['beta', 5], ['disabled', 1]]) {
    const folder = path.join(dir, id);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'module.json'), JSON.stringify({
      id, route: '/' + id, order, enabled: id !== 'disabled', entry: 'start.html', stats: [],
    }));
    fs.writeFileSync(path.join(folder, 'start.html'), id);
  }
  const restricted = path.join(dir, 'restricted');
  const data = path.join(tmp, 'public/data/restricted');
  fs.mkdirSync(restricted);
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(restricted, 'module.json'), JSON.stringify({
    id: 'restricted', title: '受控', route: '/restricted', order: 30, enabled: true,
    entry: 'index.html', visibility: 'authorized', card: { type: 'quiz', private: true },
  }));
  fs.writeFileSync(path.join(restricted, 'index.html'), 'restricted');
  fs.writeFileSync(path.join(data, 'manifest.json'), '{}');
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
    await controlledAccess(before.user);
    console.log('[PASS] Restart, module discovery, order, disabled modules, independent state and symlink rejection');
  });
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'study-e2e-'));
try {
  execFileSync(process.execPath, ['tools/verify-data.mjs'], { cwd: root, stdio: 'inherit' });
  await legacyDbMigrationAndAuthPolicies(tmp);
  await withServer(root, tmp, async () => {
    await routes();
    await gongjiRoutes();
    const db = new DatabaseSync(path.join(tmp, 'study.db'));
    try { await accounts(db); } finally { db.close(); }
    const snapshot = new DatabaseSync(path.join(tmp, 'study.db'), { readOnly: true });
    try { await gongjiState(snapshot); } finally { snapshot.close(); }
  });
  await withServer(root, tmp, async () => {
    for (const id of ['moni', 'chongci']) {
      const { state } = await api('/api/modules/' + id + '/state');
      assert.deepEqual(state.ans, { example: { answer: 'B' } });
    }
    assert.deepEqual(await api('/api/prefs'), savedPrefs);
    assert.deepEqual((await api(referenceState)).state, savedReference);
    assert.deepEqual(await api(gongjiPath), savedGongji);
    assert.deepEqual(await api(gjOverrides), savedOverrides);
    assert.deepEqual(await api(gjPrivate),savedPrivate);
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
