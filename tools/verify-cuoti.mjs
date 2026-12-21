// node tools/verify-cuoti.mjs — no server or live credentials. With jsdom on
// NODE_PATH this also exercises the real page controllers and pointer events.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const read = file => readFileSync(new URL('../public/' + file, import.meta.url), 'utf8');
const json = file => JSON.parse(read(file));
const delay = () => new Promise(resolve => setImmediate(resolve));
const plain = x => JSON.parse(JSON.stringify(x));
const publicIds = ['zhengzhi', 'gongji', 'zhishiku', 'moni', 'chongci', 'cuoti'];
const allIds = [...publicIds.slice(0,-1), 'xingce', 'cuoti'];
const modules = allIds.map(id => json('modules/' + id + '/module.json'));
const meta = modules.find(m => m.id === 'cuoti');
assert.equal(meta.visibility, 'public');
assert.equal(meta.route, '/cuoti');
assert.equal(meta.card.type, 'quiz');
assert.doesNotMatch(JSON.stringify(meta), /xingce|dataUrl/i);

const pool = new Map(json('data/moni/pool-zhengzhi.json').questions.map(q => [q.id, q]));
const original = json('data/zhengzhi/zhengzhi.json').parts.flatMap(p =>
  p.chapters.flatMap(c => c.units.flatMap(u => u.mcqs || [])));
assert.equal(pool.size, original.length);
for (const q of original) {
  const match = pool.get('pool-' + q.id);
  assert.equal(match.stem, [q.stem, ...(q.statements || [])].join('\n'));
  assert.deepEqual(match.options, Object.values(q.options));
  assert.equal(match.answer, q.answer);
  assert.equal(match.explain, q.explanation);
}

const bad = { n: 1, cleared: false, f: 1, l: 3 };
const again = { ...bad, n: 2, twice: true };
const done = { ...again, cleared: true };
function fixture() {
  return plain({
    zhishiku: { bookmarks: { 'k-4-1-06-02': { on: true, t: 123 } } },
    zhengzhi: { mcqs: { 'mcq-1-1': { pick: 'D', ok: false }, b: { ok: true }, c: { ok: false, fixed: true } } },
    gongji: { mcqs: { 'gj-q-bs-004': { picked: 'B', ok: false, t: 1 }, d: { ok: false, deprecated: true }, e: { fixed: true } } },
    moni: { wrong: { 'moni.BS01.49': bad, 'pool-mcq-1-1': bad, 'xc-l-001': again, f: done } },
    chongci: { wrong: { 'cc-p01-q01': again, g: done } },
    xingce: { wrong: { 'xc-w-110': again, h: done } },
    cuoti: { wrong: { 'gongji:gj-q-bs-004': again, 'gongji:d': again } }
  });
}

const state = fixture(), log = [], cache = new Map();
const browser = vm.createContext({
  setTimeout, clearTimeout, AbortController, location: { protocol: 'https:' },
  localStorage: {
    getItem(k) { log.push(k); return cache.get(k) ?? null; },
    setItem(k, v) { cache.set(k, v); },
    removeItem(k) { cache.delete(k); }
  },
  ZZApi: {
    async getModuleState(id) {
      log.push('get:' + id);
      return { ok: true, data: { state: plain(state[id]) } };
    },
    async putModuleState(id, value) {
      log.push('put:' + id);
      state[id] = plain(value);
      return { ok: true };
    }
  },
  async fetch(path) {
    log.push(path);
    return { ok: true, json: async () => json(path.slice(1)) };
  }
});
browser.window = browser;
for (const f of ['mcq-format', 'quiz-cats', 'quiz-state', 'quiz-data']) vm.runInContext(read('assets/js/core/' + f + '.js'), browser);
vm.runInContext(read('modules/cuoti/wrong-agg.js'), browser);
const agg = browser.ZZWrongAgg;
const store = browser.ZZQuizState.createStore;
browser.ZZQuizState.createStore = (src, opts) => { log.push('store:' + src); return store(src, opts); };
const guarded = new Proxy(state, {
  get(obj, name) {
    assert.notEqual(name, 'xingce', 'read restricted state');
    assert.notEqual(name, 'zhishiku', 'read a reference book as a wrong-answer source');
    return obj[name];
  }
});
const guestKey = id => (id === 'zhengzhi' ? 'zhengzhi_lilun' : id) + '_study_guest';
cache.set(guestKey('xingce'), JSON.stringify(state.xingce));
assert.deepEqual(plain(agg.count(guarded, [...publicIds, 'moni'])),
  { total: 5, twice: 2, bySrc: { zhengzhi: 1, gongji: 1, moni: 2, chongci: 1 } });
assert.deepEqual(plain(agg.count(state, allIds)),
  { total: 7, twice: 4, bySrc: { zhengzhi: 1, gongji: 1, moni: 3, chongci: 1, xingce: 1 } });
const aliases = json('data/moni/aliases.json');
for (const [alias, id] of Object.entries(aliases)) {
  assert.equal(agg.count({ moni: { wrong: { [alias]: bad, [id]: again } } }, ['moni']).total, 1);
}
assert.equal(agg.normMcqAnswer(' d, B、b '), 'BD');
const errors = [];
const book = await agg.open(publicIds, { id: 1 }, msg => errors.push(msg));
assert.deepEqual(errors, []);
assert.equal(book.rows.length, 5);
assert(!book.rows.some(r => r.src === 'zhishiku'));
assert(!log.some(s => s.includes('zhishiku')));
assert.equal(log.some(s => s.includes('xingce')), false, log.join(' '));
assert.deepEqual(log.filter(s => s.startsWith('/data/gongji/')).sort(), ['/data/gongji/falv.json', '/data/gongji/manifest.json']);
assert(book.rows.find(r => r.qid === 'moni.BS01.49').material);
assert.equal(book.rows.find(r => r.src === 'gongji').q.type, 'multi');
const politics = json('modules/zhengzhi/explanations/zhengzhi.json').rows;
const pooled = browser.ZZQuizData.allQuestions('moni').filter(q => q.id.startsWith('pool-'));
assert.equal(pooled.length, 200);
const official = new Map(politics.map(q => ['pool-' + q.id, q.body]));
for (const q of pooled) {
  assert.equal(q.explain, official.get(q.id));
  assert.equal(q.legacyExplanation, pool.get(q.id).explain);
}
assert.equal(book.rows.find(r => r.qid === 'mcq-1-1').q.explain, official.get('pool-mcq-1-1'));
for (const src of ['zhengzhi', 'gongji']) {
  const row = book.rows.find(r => r.src === src);
  const cfg = book.practice(row);
  state[src].unrelated = 'latest';
  const old = plain(state[src].mcqs[row.qid]);
  const result = cfg.record(row.qid, row.q.answer, true);
  assert(result.clearedInWrongBook);
  await book.flush();
  const answer = state[src].mcqs[row.qid];
  assert(answer.fixed && answer.fixedAt > 0);
  assert.equal(state[src].unrelated, 'latest');
  assert(state.cuoti.wrong[row.key].cleared);
  cfg.restore(row.qid, result.prevWrong);
  cfg.record(row.qid, row.q.answer, true);
  cfg.record(row.qid, 'C', false);
  await book.flush();
  assert.deepEqual(state[src].mcqs[row.qid], old);
  assert.equal(state.cuoti.wrong[row.key].n, src === 'gongji' ? 3 : 2);
  assert.equal(state.cuoti.wrong[row.key].twice, true);
  assert.equal(state.cuoti.wrong[row.key].cleared, false);
}
for (const row of book.rows.filter(r => r.ids)) {
  const cfg = book.practice(row);
  cfg.record(row.qid, 'A', false);
  assert(row.twice);
  cfg.record(row.qid, row.q.answer, true);
  await book.flush();
  assert(state[row.src].wrong[row.qid].cleared);
  assert.equal(!!state[row.src].ans[row.qid].extra, row.qid.startsWith('pool-'));
}
assert.deepEqual(errors, []);
book.destroy();
browser.ZZQuizData.setControlledAccess(true);
const authorized = await agg.open(allIds, { id: 1 });
assert(authorized.rows.some(r => r.src === 'xingce'));
assert(log.includes('/data/xingce/manifest.json'));
assert.equal(log.filter(url => url.startsWith('/modules/xingce/explanations/')).length, 4);
authorized.destroy();
browser.ZZQuizData.setControlledAccess(false);
assert.equal(browser.ZZQuizData.allQuestions('xingce').length, 0);
log.length = 0;
const revoked = await agg.open(publicIds, { id: 1 });
assert.equal(log.some(s => s.includes('xingce')), false);
assert(!revoked.rows.some(r => r.bank === 'xingce'));
revoked.destroy();

// Edits belong to the source, even for the composite IDs used by the review UI.
{
  const S = browser.ZZQuizState;
  const id = 'gj-q-bs-006';
  state.gongji = {
    mcqs: { [id]: { picked: 'ACD', ok: false } },
    mcqEdits: { [id]: { answer: 'AD', explanation: '**私享**\n原样', updatedAt: 42 } }
  };
  state.moni = { ans: { 'moni.BS01.25': { c: 'B', n: 2, t: 4, ok: 0 } }, wrong: { 'moni.BS01.25': bad } };
  const review = await agg.open(publicIds, { id: 1 });
  const row = review.rows.find(r => r.qid === id);
  assert.equal(row.q.answer, 'AD');
  assert.equal(row.q.explain, '**私享**\n原样');
  assert.equal(row.original.answer, 'AC');
  const edit = review.practice(row);
  const count = review.summary().total;
  state.gongji.notes = { latest: true };
  await edit.saveEdit({ answer: 'daca', explanation: '修订\x00\n**重点**' });
  assert.deepEqual(state.gongji.notes, { latest: true });
  assert.equal(state.gongji.mcqEdits[id].answer, 'ACD');
  assert.equal(row.q.explain, '修订\n**重点**');
  assert.equal(state.gongji.mcqs[id].ok, true);
  assert.equal(review.summary().total, count - 1);
  assert(!state.cuoti.mcqEdits?.[row.key]);
  await edit.saveEdit(null);
  assert.equal(row.q.answer, 'AC');
  assert.equal(row.q.explain, json('modules/gongji/explanations/falv.json').rows.find(q => q.id === id).body);
  assert.equal(state.gongji.mcqs[id].ok, false);
  assert(!state.gongji.mcqEdits[id]);
  assert.equal(review.summary().total, count);
  const native = review.rows.find(r => r.src === 'moni');
  const cfg = review.practice(native);
  await cfg.saveEdit({ answer: 'B', explanation: '修订解析' });
  assert.equal(state.moni.ans[native.qid].n, 2);
  assert.equal(state.moni.ans[native.qid].ok, 1);
  assert(state.moni.wrong[native.qid].cleared);
  assert.equal(state.moni.mcqEdits[native.qid].explanation, '修订解析');
  await cfg.saveEdit(null);
  assert(!state.moni.wrong[native.qid].cleared);
  assert.equal(state.moni.ans[native.qid].ok, 0);
  assert.equal(S.cleanEdit({ answer: 'AX' }, row.original), null);
  assert.equal(S.cleanEdit({ answer: 'AB' }, native.original), null);
  assert.equal(S.cleanEdit({ explanation: '字'.repeat(5000) }).explanation.length, 4000);
  const booklet = { mcqs: { [id]: { picked: 'AC', ok: false, fixed: true, fixedAt: 1 } } };
  S.commitEdit(booklet, row.original, { explanation: '只改解析' });
  assert.equal(booklet.mcqs[id].fixedAt, 1);
  S.commitEdit(booklet, row.original, { answer: 'B' });
  assert(!booklet.mcqs[id].fixed && !booklet.mcqs[id].fixedAt);
  S.commitEdit(booklet, row.original, { answer: 'AC', explanation: row.original.explain });
  assert(booklet.mcqs[id].ok && !booklet.mcqEdits[id]);
  const full = S.emptyState();
  full.ui.big = 'a'.repeat(S.SOFT_LIMIT);
  assert.throws(() => S.commitEdit(full, native.original, { explanation: '不可丢失已有作答' }), /容量/);
  assert(!full.mcqEdits[native.qid]);
  const { merged, changed } = S.mergeStates(state.moni, { mcqEdits: {
    [native.qid]: { answer: 'B', updatedAt: 55 }
  } }, 'guest');
  assert(changed && merged.ans[native.qid].ok && merged.wrong[native.qid].cleared);
  const note = { kind: 'note', q: '解析', start: 1, end: 3, note: '旧注', noteColor: 'wis', id: 'note-1', t: 1 };
  const hl = { kind: 'hl', q: '解析', start: 1, end: 3, c: 2, id: 'hl-1', t: 1 };
  const marks = S.mergeStates({ expMarks: { [native.qid]: [note] } }, { expMarks: {
    [native.qid]: [hl, { ...note, note: '修改', t: 2 }, { ...hl, kind: 'err' }, { ...note, start: -1 }]
  } }, 'guest');
  assert(marks.changed);
  const savedMarks = marks.merged.expMarks[native.qid];
  assert.equal(savedMarks.length, 2);
  assert.equal(savedMarks[0].note, '修改');
  assert.equal(savedMarks[0].noteColor, 'wis');
  assert.equal(savedMarks[1].c, 2);
  assert(!S.mergeStates(marks.merged, { mix: marks.merged.mix, expMarks: { [native.qid]: [hl] } }, 'guest').changed);
  review.destroy();
  console.log('OK: source edits, regrading, guest merge, counts and restore without extra attempts');
}

for (const [src, value] of Object.entries(fixture())) cache.set(guestKey(src), JSON.stringify(value));
const guest = await agg.open(publicIds, null);
for (const row of guest.rows.filter(r => !r.ids)) {
  guest.practice(row).record(row.qid, row.q.answer, true);
  await guest.flush();
  assert(JSON.parse(cache.get(guestKey(row.src))).mcqs[row.qid].fixed);
}
guest.destroy();
assert(!log.some(s => s.includes('xingce')));

// Run the actual merge and shape functions without a DOM dependency.
const context = { window: {} };
vm.runInNewContext(read('assets/js/hub.js'), context);
const hub = context.window.ZZHub;
for (const [id, style] of Object.entries({ moni: 'paper', chongci: 'paper', cuoti: 'notebook',
  zhengzhi: 'book', gongji: 'book', zhishiku: 'book', xingce: 'book' })) assert.equal(hub.shape(id), 'is-' + style);
const saved = ['cuoti', 'moni', 'moni', 'gone', 'zhengzhi', 'gongji', 'chongci'];
const sorted = plain(hub.orderedModules(modules, saved)).map(m => m.id);
assert.deepEqual(sorted, ['cuoti', 'moni', 'zhengzhi', 'gongji', 'chongci', 'zhishiku', 'xingce']);
const visibleOrder = sorted.filter(id => publicIds.includes(id));
assert.deepEqual(plain(hub.orderedModules(modules.filter(m => publicIds.includes(m.id)), sorted)).map(m => m.id), visibleOrder);

console.log('OK: metadata, 200 political questions, aggregation, permission isolation, writes, aliases and order');
const require = createRequire(import.meta.url);
let JSDOM;
try { ({ JSDOM } = require('jsdom')); }
catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND' || process.env.REQUIRE_JSDOM) throw error;
  console.log('DOM tests require jsdom on NODE_PATH. Use REQUIRE_JSDOM=1 to enforce.');
}

async function page(isHub, grant = false, signedIn = false, cloudOrder) {
  const data = fixture(), calls = [], uploads = [];
  const dom = new JSDOM(read(isHub ? 'index.html' : 'modules/cuoti/index.html'), {
    url: 'https://study.test/' + (isHub ? '' : 'cuoti?src=xingce&mode=list'),
    runScripts: 'outside-only', pretendToBeVisual: true
  });
  const w = dom.window, doc = w.document;
  const errors = [];
  w.addEventListener('error', e => errors.push(e.error));
  const run = file => w.eval(read(file));
  const visible = modules.filter(m => grant || m.id !== 'xingce');
  for (const id of allIds) w.localStorage.setItem(guestKey(id), JSON.stringify(data[id]));
  w.localStorage.setItem('zz.hub.homeOrder', JSON.stringify(saved));
  const getItem = w.Storage.prototype.getItem;
  w.Storage.prototype.getItem = function (key) { calls.push(key); return getItem.call(this, key); };
  w.fetch = async path => {
    calls.push(path);
    if (path === '/api/modules/gongji/user-blanks?progress=1') {
      assert(signedIn);
      return { ok: true, json: async () => ({ ownerId: 1, revision: 0, contentVersion: 2, activeIds: [] }) };
    }
    return { ok: true, json: async () => json(path.slice(1)) };
  };
  w.ZZAuth = {
    me: async () => ({ ok: true, user: signedIn ? { id: 1, username: 'test' } : null }),
    mountAuthUI: () => ({ setUser() {} })
  };
  w.ZZApi = {
    isOnline: () => true, getModules: async () => ({ ok: true, data: visible }),
    getModuleState: async id => { calls.push('state:' + id); return { ok: true, data: { ownerId: 1, revision: 0, state: data[id] } }; },
    getPrefs: async () => ({ ok: true, data: { prefs: { homeOrder: cloudOrder } } }),
    putPrefs: async prefs => uploads.push(plain(prefs.homeOrder))
  };
  if (!isHub) {
    run('assets/js/core/tri-marks.js');
    run('assets/js/core/mcq-format.js');
    run('assets/js/core/shell-timer.js');
    run('assets/js/core/shell-draw.js');
  }
  for (const name of ['quiz-cats', 'quiz-state', 'mcq-editor', 'quiz-highlight', 'quiz-data', 'quiz-engine']) run('assets/js/core/' + name + '.js');
  run('modules/cuoti/wrong-agg.js');
  if (isHub) {
    w.HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
    w.HTMLDialogElement.prototype.close ??= function () { this.open = false; this.dispatchEvent(new w.Event('close')); };
    run('assets/js/hub-mix.js');
    w.ZZApi.requestJson = async path => ({ ok: true, data: await (await w.fetch(path)).json() });
  }
  if (isHub) for (const m of visible) if (m.id !== 'zhishiku') run('modules/' + m.id + '/progress.js');
  run(isHub ? 'assets/js/hub.js' : 'modules/cuoti/cuoti.js');
  await delay();
  assert(!calls.some(s => s.includes('zhishiku')), calls.join(' '));
  if (!grant) {
    assert.doesNotMatch(doc.documentElement.outerHTML + w.location.href, /xingce|北宋行测文理|xc-l-001/i);
    assert(!calls.some(s => s.includes('xingce')), calls.join(' '));
  }
  assert.deepEqual(errors, []);
  return { w, doc, uploads, errors, calls };
}

if (JSDOM) {
  for (const grant of [false, true, false]) {
    const { w, doc, errors } = await page(false, grant, grant);
    assert(doc.querySelector('.topbar-tools .shell-draw-toggle'));
    assert(!doc.querySelector('#reviewPage > .shell-draw-layer'));
    const strokes = w.ZZShell.draw.sanitizeStrokes([
      { id: 'v1', color: '#15803D', alpha: .36, pts: [[.1, .35]] },
      { id: 'v2', v: 2, anchor: 'B', color: '#1C1917', pts: [[.3, 23.125]] },
      { id: 'invalid', v: 2, anchor: 'missing', pts: [[0, 0]] }
    ]);
    assert.equal(strokes.length, 2);
    assert.equal(strokes[0].color, '#15803D');
    assert.equal(strokes[0].alpha, .36);
    assert.equal(strokes[0].pts[0][1], .35);
    assert.equal(strokes[1].anchor, 'B');
    assert.equal(strokes[1].pts[0][1], 23.125);
    function drawKeys() {
      const cards = [...doc.querySelectorAll('#reviewPage .qz-card, #reviewPage .qz-mat')];
      assert(cards.length);
      const keys = cards.map(card => {
        const layer = card.querySelector(':scope > .shell-draw-layer');
        assert(layer && layer.dataset.drawKey.includes(card.closest('[data-review-key]').dataset.reviewKey));
        return layer.dataset.drawKey;
      });
      assert.equal(keys.length, new Set(keys).size);
      return keys;
    }
    const originalKeys = drawKeys();
    if (grant) {
      assert(originalKeys.some(k => k.includes('xingce')));
    } else {
      assert(originalKeys.some(k => k.includes(':mat:')));
      assert(doc.querySelector('[data-edit-card] > .shell-draw-layer'));
      assert(!originalKeys.some(k => k.includes('xingce')));
      doc.getElementById('single').click();
      const firstPage = drawKeys();
      doc.querySelector('#pager button:last-child').click();
      assert(!drawKeys().some(k => firstPage.includes(k)), 'next page must not reuse a different row’s strokes');
      doc.getElementById('list').click();
      assert.deepEqual(drawKeys(), originalKeys);
    }
    assert.equal(!!doc.querySelector('[data-value="xingce"]'), grant);
    assert(!doc.querySelector('[data-value="zhishiku"], [data-review-key^="zhishiku"]'));
    assert.equal(doc.querySelector('#sources button b')?.textContent, grant ? '7' : '5', doc.body.textContent);
    if (grant) {
      const layers = [...doc.querySelectorAll('#reviewPage .shell-draw-layer')];
      w.ZZShell.draw.setOn(true);
      w.dispatchEvent(new w.PageTransitionEvent('pagehide', { persisted: true }));
      assert(!w.ZZShell.draw.isOn());
      assert(layers.every(layer => !layer.isConnected));
      assert(!doc.querySelector('[data-value="xingce"], [data-draw-key*="xingce"]'));
    }
    if (!grant) {
      assert(doc.querySelector('.qz-mat'));
      assert(doc.querySelector('.qz-q-stem').textContent.includes('①') || doc.querySelector('#content').textContent.includes('①'));
      doc.querySelector('[data-value="gongji"]').click();
      doc.querySelector('#content [data-mcq-edit]').click();
      const panel = doc.querySelector('.mcq-editor');
      assert(panel.matches('.qz-card > .qz-q-foot + .mcq-editor'));
      assert(panel.nextElementSibling.matches('.ct-feedback'));
      assert.equal(panel.querySelector('output').textContent, '当前 BD');
      panel.querySelector('input[value="A"]').click();
      assert.equal(panel.querySelector('output').textContent, '当前 ABD');
      panel.querySelector('[data-cancel]').click();
      assert(!doc.querySelector('.mcq-editor'));
      for (const k of ['D', 'B']) doc.querySelector(`#content input[value="${k}"]`).click();
      doc.querySelector('#content .qz-btn-primary').click();
      assert.match(doc.querySelector('.ct-feedback').textContent, /回答正确/);
      const explanation = doc.querySelector('.ct-feedback .qz-exp');
      const body = explanation.querySelector('[data-qz-hl-part="explain"]');
      assert.equal(explanation.firstElementChild.textContent, '解析：');
      assert(body.querySelector('strong') && body.querySelector('br'));
      const expected = json('modules/gongji/explanations/falv.json').rows.find(q => q.id === 'gj-q-bs-004');
      assert.equal(w.ZZQuizHighlight.slotText(body), expected.body.replaceAll('**', ''));
      await delay();
      assert(JSON.parse(w.localStorage.getItem('gongji_study_guest')).mcqs['gj-q-bs-004'].fixed);
      doc.querySelector('#sources [data-value="zhengzhi"]').click();
      doc.querySelector('#content [data-mcq-edit]').click();
      assert(doc.querySelector('.qz-q > .qz-q-foot + .mcq-editor'));
      doc.querySelector('.mcq-editor [data-cancel]').click();
      doc.querySelector('[data-qz-opt="A"]').click();
      await delay();
      assert(JSON.parse(w.localStorage.getItem('zhengzhi_lilun_study_guest')).mcqs['mcq-1-1'].fixed);
      doc.querySelector('[data-qz-act="undo-clear"]').click();
      await delay();
      assert(!JSON.parse(w.localStorage.getItem('zhengzhi_lilun_study_guest')).mcqs['mcq-1-1'].fixed);
      doc.querySelector('#twice').click();
      assert.match(w.location.search, /twice=1/);
      assert(doc.querySelector('.ct-empty'));
    }
    assert.deepEqual(errors, []);
    w.close();
  }
  for (const signedIn of [false, true]) {
    const { w, doc, uploads, errors, calls } = await page(true, false, signedIn);
    const grid = doc.querySelector('#hubGrid');
    // jsdom does not register synthetic MouseEvents as active hardware pointers.
    let capture;
    grid.setPointerCapture = id => { capture = id; };
    grid.hasPointerCapture = id => capture === id;
    grid.releasePointerCapture = () => { capture = null; };
    const order = () => [...grid.querySelectorAll('.hub-card')].map(c => c.dataset.moduleId);
    const cached = () => JSON.parse(w.localStorage.getItem(signedIn ? 'zz.hub.homeOrder.1' : 'zz.hub.homeOrder'));
    assert.deepEqual(order(), visibleOrder);
    const reference = grid.querySelector('.hub-card.is-book[data-module-id="zhishiku"]');
    assert.equal(reference.querySelector('.hub-reading').textContent, '6 卷 · 844 词条');
    assert(!reference.querySelector('.hub-retry, progress, [role="progressbar"]'));
    assert.equal(uploads.length, Number(signedIn));
    assert.equal(grid.querySelector('.hub-label strong').textContent, '5');
    assert.equal(calls.includes('/api/modules/gongji/user-blanks?progress=1'),signedIn);
    assert(!grid.querySelector('[data-module-id="gongji"]').textContent.includes('挖空'));
    assert(grid.querySelector('[data-hub-action="mix"]') && grid.querySelector('a[href="/moni"]'));
    grid.querySelector('[data-hub-action="mix"]').click();
    await delay();
    const dialog = doc.querySelector('.hub-mix');
    assert(dialog.open && dialog.querySelector('.mix-list .mix-row'));
    assert.doesNotMatch(dialog.outerHTML, /xingce|北宋行测文理|zhishiku|公基知识大全/);
    dialog.querySelector('[data-size="30"]').click();
    assert.match(dialog.querySelector('footer strong').textContent, /30/);
    dialog.querySelector('header button').click();
    const first = grid.firstElementChild, second = first.nextElementSibling;
    const point = (el, name, x, type = 'mouse') => {
      const e = new w.MouseEvent(name, { bubbles: true, clientX: x, clientY: 100 });
      Object.defineProperties(e, { pointerId: { value: 5 }, pointerType: { value: type } });
      el.dispatchEvent(e);
    };
    doc.elementFromPoint = () => second;
    for (const [el, type] of [
      [first, 'touch'], [first.querySelector('.face'), 'touch'],
      [second.querySelector('button.hub-secondary'), 'mouse'], [second.querySelector('.hub-enter-btn'), 'mouse']
    ]) {
      point(el, 'pointerdown', 0, type);
      point(grid, 'pointermove', 50, type);
      assert(!grid.querySelector('.hub-slot'));
      point(grid, 'pointerup', 50, type);
    }
    for (const action of ['pointercancel', 'Escape', 'pointerup']) {
      point(action === 'Escape' ? first.querySelector('.face') : first, 'pointerdown', 0);
      point(grid, 'pointermove', 6);
      assert(!grid.querySelector('.hub-slot'));
      point(grid, 'pointermove', 20);
      assert(grid.querySelector('.hub-slot') && first.classList.contains('is-dragging'));
      if (action === 'Escape') doc.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape' }));
      else point(grid, action, 20);
      if (action !== 'pointerup') assert.deepEqual(order(), visibleOrder);
    }
    assert.equal(order()[0], 'moni');
    assert.deepEqual(cached(), order());
    first.querySelector('.hub-card-grip').dispatchEvent(new w.KeyboardEvent('keydown',
      { bubbles: true, altKey: true, key: 'ArrowLeft' }));
    assert.equal(order()[0], 'cuoti');
    assert.deepEqual(cached(), order());
    point(first.querySelector('.hub-card-grip'), 'pointerdown', 0, 'touch');
    point(grid, 'pointermove', 20, 'touch');
    point(grid, 'pointerup', 20, 'touch');
    assert.equal(order()[0], 'moni');
    assert.deepEqual(cached(), order());
    await delay();
    if (signedIn) assert.deepEqual(uploads.at(-1), order());
    else assert.equal(uploads.length, 0);
    assert.deepEqual(errors, []);
    w.close();
  }
  const cloud = await page(true, false, true, ['gongji', 'zhengzhi', 'xingce']);
  assert.equal(cloud.doc.querySelector('#hubGrid').firstElementChild.dataset.moduleId, 'gongji');
  assert.equal(cloud.uploads.length, 0);
  cloud.w.close();
  const { w, doc } = await page(true, true);
  assert.equal(doc.querySelector('#hubGrid').lastElementChild.dataset.moduleId, 'xingce');
  w.close();
  console.log('OK: jsdom review, grant/revoke, multi-select, undo, drag, cancellation, keyboard, cloud and guest order');
}
