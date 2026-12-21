// node tools/verify-margin-notes.mjs (Node 22+ and a local Chrome, or CHROME_PATH).
// Use the real state cleaner in isolation, then an in-memory fixture and a
// loopback study server with a disposable DATA_DIR and browser profile.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import vm from 'node:vm';

const root = resolve(import.meta.dirname, '..');
const read = path => readFileSync(join(root, path), 'utf8');
const code = read('public/assets/js/core/margin-notes.js');
const css = read('public/assets/css/margin-notes.css');
const server = read('server.mjs');
for (const src of [code, css, server, read('tools/verify-margin-notes.mjs')]) {
  assert(!src.startsWith('\ufeff') && !src.includes('\r') && !src.includes('\ufffd'), 'UTF-8, no BOM, LF');
}
const cleanSource = server.slice(server.indexOf('function cleanMcqEdits('), server.indexOf('function emptyBlankOverrides('));
const clean = vm.runInNewContext(cleanSource + '\ncleanStudyState');
const clone = x => JSON.parse(JSON.stringify(x));
const legacy = {
  blanks: { b: { custom: 1 } }, pk: { u: [0] }, mcqs: { a: { choice: 1 } },
  mcqMarks: { q: { spans: { stem: [{ t: 4, q: '词', noteColor: 'old' }] }, flags: [1], showExp: false } },
  notes: { u: [{ id: '', content: '旧注', anchorText: '句子', color: 7, future: { v: 8 }, targets: [{ start: 0 }] }] },
  xhHighlights: { b: [[1, 2, 3]] }, mcqEdits: { q1: { answer: 'B', explanation: '解析', updatedAt: 9 } },
};
const record = {
  v: 1, id: 'm-1', target: { kind: 'margin', blockId: 'b.2', part: 'row', rowId: 'b.2:r1', fraction: .42 },
  body: '自由笔记\n第二行', color: 'clay', createdAt: 100, updatedAt: 200,
};
const tomb = { ...record, id: 'm-2', body: '', deleted: true };
const cleanNotes = marginNotes => clone(clean({ ...legacy, marginNotes })).marginNotes;
assert.deepEqual(clone(clean(legacy)), legacy);
assert.deepEqual(clone(clean({ ...legacy, marginNotes: [record, tomb] })), { ...legacy, marginNotes: [record, tomb] });
const valid = { 'm-1': record, 'm-2': tomb };
assert.deepEqual(cleanNotes(valid), valid);
const extra = JSON.parse('{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}');
assert.deepEqual(cleanNotes([{ ...record, ...extra, extra: 1, target: { ...record.target, ...extra } }]), [record]);
assert.deepEqual(cleanNotes(JSON.parse('{"__proto__":{},"prototype":{},"constructor":{}}')), {});
assert.deepEqual(cleanNotes({ wrong: record }), {});
assert.equal({}.polluted, undefined);
assert.equal(cleanNotes('x'), undefined);
const invalid = [
  { v: '1' }, { id: 'constructor' }, { id: 'prototype' }, { id: '__proto__' }, { id: '' }, { id: 'x'.repeat(161) },
  { createdAt: -1 }, { updatedAt: 1.2 }, { updatedAt: 5 }, { deleted: 'false' }, { updatedAt: Infinity },
  { body: {} }, { body: ' ' }, { body: '\x00' }, { body: 'x'.repeat(4001) }, { color: 'blue' }, { target: null },
  ...[{ kind: 'quote' }, { rowId: '__proto__' }, { blockId: 1 }, { part: 'prototype' }, { part: '' },
    { fraction: NaN }, { fraction: -1 }, { fraction: 1.1 }, { fraction: '.3' }].map(t => ({ target: { ...record.target, ...t } })),
];
assert.deepEqual(cleanNotes([null, true, [], ...invalid.map(change => ({ ...record, ...change }))]), []);
assert.deepEqual(cleanNotes([tomb, { ...tomb, body: '旧副本', deleted: false }]), [tomb]);
assert.deepEqual(cleanNotes([record, { ...record, body: '旧副本', updatedAt: 199 }]), [record]);
assert.equal(cleanNotes(Array.from({ length: 2001 }, (_, i) => ({ ...record, id: 'm' + i }))).length, 2000);
assert.equal(cleanNotes([{ ...record, body: '字'.repeat(4000) }])[0].body.length, 4000);
console.log('Node: old state unchanged, v1 arrays/maps, tombstones, malformed fields, prototype keys and limits passed.');

const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<link rel="stylesheet" href="/margin-notes.css">
<style>
  * { box-sizing: border-box }
  html { scrollbar-width: none }
  body { margin: 0; background: #efefea; font: 16px/2 "Microsoft YaHei",sans-serif }
  #bar { position: fixed; inset: 0 0 auto; height: 50px; background: #eff5eb; z-index: 90 }
  #dir { position: fixed; left: 0; top: 50px; width: 288px; bottom: 0; background: #eee; z-index: 90 }
  #pen { position: fixed; top: 90px; right: 12px; width: 60px; height: 390px; background: #fff; z-index: 90 }
  #wrap { padding-top: 64px }
  #paper { background: #fffef9; width: 100%; max-width: 980px; margin: auto; padding: 32px }
  #cap { height: 48px } #overflow { overflow-x: auto }
  table { table-layout: fixed; border-collapse: collapse; width: 100%; min-width: 680px }
  td { border: 1px solid #ccc; padding: 18px 12px; vertical-align: top }
  #para { line-height: 32px; margin: 60px 0; }
  #quiz { margin: 30px 0; padding: 22px; background: #eff2ee }
  #far { margin: 1100px 0 900px; }
  #repeat { margin-top: 60px }
</style>
<body><div id="bar"></div><div id="dir" hidden></div><div id="pen" hidden></div>
<div id="wrap"><main id="paper"><header id="cap">二、哲学基本问题与派别</header>
<div id="overflow"><table><tbody>
<tr id="a"><td>第一方面</td><td>思维与存在、意识与物质<span id="word">何者是本原</span>（第一性）</td>
<td><button id="blank">· · ·</button></td><td>物质第一性 / 意识第一性</td></tr>
<tr id="b"><td>第二方面</td><td>思维与存在<span id="same">有无同一性</span>（思维能否正确认识存在）</td>
<td>同一性问题</td><td><span id="wide">可知论与不可知论</span></td></tr>
</tbody></table></div>
<p id="para"><strong id="p1">哲学基本问题</strong>是思维与存在的关系。区分唯物主义与唯心主义的<span id="p2">唯一标准</span>是何者为本原。<br>
马克思主义哲学是科学的<span id="p3">分水岭</span>。<br>所有唯物主义者都是可知论者。</p>
<section id="quiz">随堂判断 <button id="answer">正确</button> <button>错误</button></section>
<div id="exp" hidden>尚未展开的解析</div>
<p id="repeat">重复引文，重复引文。</p>
<p id="far">远处原文</p>
</main></div>
<script src="/margin-notes.js"></script></body></html>`;

function fixture() {
  const $ = s => document.querySelector(s);
  const $$ = s => [...document.querySelectorAll(s)];
  const rect = e => (typeof e === 'string' ? $(e) : e).getBoundingClientRect();
  const dim = () => ['#paper', '#para', '#overflow', 'table', '#quiz', '#blank', ...$$('td')].map(s => {
    const r = rect(s);
    return [r.width, r.height, r.top - rect('#paper').top, r.left - rect('#paper').left];
  });
  const frames = async (count = 5) => {
    for (let i = 0; i < count; i++) await new Promise(resolve => requestAnimationFrame(resolve));
  };
  const resize = (dir, pen) => {
    $('#dir').hidden = !dir;
    $('#pen').hidden = !pen;
    $('#wrap').style.paddingLeft = (dir ? 288 : 0) + 'px';
    $('#wrap').style.paddingRight = (pen ? 84 : 0) + 'px';
    return dim();
  };
  const range = s => {
    const r = document.createRange();
    r.selectNodeContents($(s));
    return r;
  };
  const long = '先看谁决定谁。' + '“第一性”强调根本依据，不能简单理解成时间先后。'.repeat(4);
  const quotes = [
    { id: '', anchorText: '何者是本原', text: long, range: range('#word'), color: 'legacy', version: 6 },
    { id: 'repeat', quote: '有无同一性', content: long, el: $('#same'), color: 'clay', future: { x: 1 } },
    { id: 'repeat', q: '哲学基本问题', note: long, el: $('#p1'), kind: 'note' },
    { quote: '唯一标准', body: long, el: $('#p2') },
    { quote: '分水岭', body: 'https://example.invalid/' + 'abc'.repeat(86), el: $('#p3') },
    { id: 'far', quote: '远处原文', body: '远处笔记', slotEl: $('#far'), start: 0, end: 4 },
    { id: 'missing', quote: '已修订', body: '保留原文', el: $('#p3') },
    { id: 'ambiguous', quote: '重复引文', slotEl: $('#repeat'), body: '不可错绑' },
    { id: 'hidden', quote: '秘密引文', body: '不能泄露答案', collapsed: true, el: $('#exp'), headerEl: $('#quiz') },
    { id: 'dead', quote: '有无同一性', body: '已删除', el: $('#same'), deleted: true },
  ];
  for (const [i, n] of quotes.entries()) n.scopeKey = i < 2 ? 'table' : 'para';
  const target = { kind: 'margin', blockId: 'table', rowId: 'r1', part: 'row', fraction: .65 };
  const free = [{ v: 1, id: 'm0', body: '表格口诀', target, createdAt: 1, updatedAt: 1 }];
  const slots = [
    { el: $('#cap'), blockId: 'unit', part: 'header', label: '单元' },
    { el: $('#a'), blockId: 'table', rowId: 'r1', part: 'row', label: '第一行' },
    { el: $('#b'), blockId: 'table', rowId: 'r2', part: 'row', label: '第二行' },
    { el: $('#para'), blockId: 'para', part: 'paragraph', label: '段落' },
    { el: $('#quiz'), blockId: 'q', part: 'stem', label: '题干' },
  ];
  const log = [];
  const before = JSON.stringify([quotes, free]);
  const paper = $('#paper'), content = paper.innerHTML;
  const host = {
    moduleId: 'fixture', paperEl: paper, getScrollRoot: () => window, allowShift: true,
    getObstructions: () => ({ directory: $('#dir'), pen: $('#pen'), topbar: $('#bar') }),
    getAnchors: () => ({ quoteNotes: quotes, marginNotes: free, marginSlots: slots }),
    onEdit(n) { log.push(['edit', quotes.indexOf(n), free.indexOf(n)]); },
    onRelocate(n) { log.push(['move', quotes.indexOf(n)]); },
    onDelete(n) { log.push(['delete', quotes.indexOf(n)]); },
    async onCreateMargin(t, body, color) {
      log.push(['new', t, body, color]);
      if (window.fail) return false;
      free.push({ v: 1, id: 'new', target: t, color, body, createdAt: 2, updatedAt: 2 });
    },
  };
  const click = s => (typeof s === 'string' ? $(s) : s).click();
  const badge = i => $('.mn-badge[data-mn="' + i + '"]');
  const card = i => $('.mn-card[data-mn="' + i + '"]');
  const shown = s => $$(s).filter(el => el.getClientRects().length);
  const popup = () => !!$('.mn-pop:not([hidden])');
  Object.assign(window, { $, $$, rect, frames, dim, resize, quotes, free, slots, log, before, paper, content, host,
    click, badge, card, shown, popup, api: ZZMarginNotes.mount(host) });
  $('#blank').onclick = () => { window.hits = (window.hits || 0) + 1; };
  $('#answer').onclick = $('#blank').onclick;
}

const executable = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(n => n && existsSync(n));
assert(executable, 'Set CHROME_PATH to a local Chrome executable');
let temp;
const app = createServer((req, res) => {
  const file = req.url === '/' ? ['text/html', html] : req.url === '/margin-notes.js' ?
    ['text/javascript', code] : req.url === '/margin-notes.css' ? ['text/css', css] : null;
  if (!file) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': file[0] + ';charset=utf-8' }).end(file[1]);
});
const errors = [], pending = new Map();
let chrome, ws, seq = 0;
async function start() {
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  chrome = spawn(executable, ['--headless=new', '--remote-debugging-port=0', '--disable-background-networking',
    '--disable-extensions', '--disable-gpu', '--disable-sync', '--no-first-run', '--no-default-browser-check',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--user-data-dir=' + join(temp, 'chrome'), 'about:blank'],
  { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Chrome startup timeout')), 15000);
    chrome.once('error', reject);
    chrome.stderr.on('data', chunk => {
      const match = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(String(chunk));
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
  });
  const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  ws = new WebSocket(pages.find(p => p.type === 'page').webSocketDebuggerUrl);
  await once(ws, 'open');
  ws.onmessage = e => {
    const { id, error, result, method, params } = JSON.parse(e.data);
    if (method === 'Runtime.exceptionThrown') errors.push(params.exceptionDetails.exception?.description || params.exceptionDetails.text);
    if (method === 'Runtime.consoleAPICalled' && params.type === 'error') errors.push(params.args.map(a => a.value || a.description));
    if (method === 'Network.requestWillBeSent' && params.request.method === 'PUT') writes.push(new URL(params.request.url).pathname);
    pending.get(id)?.(error, result);
  };
  await send('Runtime.enable');
  await size(1440);
  await send('Page.navigate', { url: 'http://127.0.0.1:' + app.address().port });
  for (let i = 0; i < 100 && !await run(() => !!window.ZZMarginNotes); i++) await delay(30);
  await run(fixture);
  await settle();
}
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => reject(Error('CDP timeout ' + method)), 15000);
    pending.set(id, (err, result) => {
      pending.delete(id);
      clearTimeout(timer);
      if (err) reject(Error(err.message));
      else resolve(result);
    });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function run(fn, ...args) {
  const result = await send('Runtime.evaluate', {
    expression: '(' + fn + ')(...' + JSON.stringify(args) + ')', returnByValue: true, awaitPromise: true, userGesture: true,
  });
  if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result.value;
}
const size = (width, height = 880) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
const settle = () => run(() => frames());
const mouse = (x, y, type = 'mouseMoved') => send('Input.dispatchMouseEvent', {
  type, x, y, ...(type === 'mouseMoved' ? {} : { button: 'left', clickCount: 1 }),
});
async function point(selector, click = false) {
  const [x, y] = await run(s => { const r = rect(s); return [r.x + r.width / 2, r.y + r.height / 2]; }, selector);
  await mouse(x, y);
  if (click) { await mouse(x, y, 'mousePressed'); await mouse(x, y, 'mouseReleased'); }
}
const key = async key => {
  for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', {
    type, key, code: key, text: key === 'Enter' && type === 'keyDown' ? '\r' : '', windowsVirtualKeyCode: { Escape: 27, Tab: 9, Enter: 13 }[key],
  });
};

async function widths() {
  assert.equal(await run(() => api.mode), 'auto');
  const focusKept = await run(async () => {
    const c = shown('.mn-card')[0];
    c.focus();
    resize(true, false);
    await frames();
    const ok = document.activeElement === badge(c.dataset.mn);
    resize(false, false);
    await frames();
    return ok;
  });
  assert(focusKept, 'focused card should transfer focus to its badge on collapse');
  await key('Escape');
  let cases = 0;
  for (const width of [790, 900, 920, 960, 1024, 1196, 1279, 1280, 1281, 1364, 1440, 1568, 1652, 1920]) {
    await size(width);
    for (const dir of [false, true]) for (const pen of [false, true]) {
      const info = await run(async (d, p) => {
        const base = resize(d, p);
        await frames(4);
        const r = rect(paper);
        const limit = p ? innerWidth - 84 : innerWidth;
        return {
          layout: api.layout, noReflow: JSON.stringify(base) === JSON.stringify(dim()),
          text: paper.innerHTML === content, left: r.left, right: r.right, limit,
          rail: !$('.mn-rail').hidden, inBounds: shown('.mn-card').every(c =>
            rect(c).left >= r.right + 24 && rect(c).right <= limit - 12),
          plus: shown('.mn-plus').length, stored: localStorage.getItem('zz.mn.mode'),
        };
      }, dir, pen);
      const expected = width - (dir ? 288 : 0) - (pen ? 84 : 0) >= 1280;
      assert.equal(info.layout, expected ? 'margin' : 'badge', JSON.stringify({ width, dir, pen, info }));
      assert.equal(info.rail, expected);
      assert(info.noReflow && info.text && info.inBounds && info.left >= (dir ? 288 : 0), JSON.stringify(info));
      if (pen) assert.equal(info.plus, 0);
      assert.equal(info.stored, null);
      cases++;
    }
  }
  assert.equal(cases, 56);
  await size(1440);
  await run(async () => { resize(false, false); host.allowShift = false; api.refresh(); await frames(); });
  assert.equal(await run(() => api.layout), 'badge', 'centered paper may not shift without permission');
  const hysteresis = await run(async () => {
    const result = [];
    host.allowShift = true;
    for (const on of [false, true, false, true, true]) {
      host.allowShift = on;
      api.refresh();
      await frames(1);
      result.push(api.layout);
    }
    return result;
  });
  assert.deepEqual(hysteresis, ['badge', 'badge', 'badge', 'badge', 'margin']);
  await settle();
  const prefs = await run(async () => {
    const base = dim(), out = [];
    api.openDrawer();
    for (const mode of ['badge', 'margin', 'auto']) {
      click('.mn-mode[data-mode="' + mode + '"]');
      await frames();
      out.push([api.mode, api.layout, localStorage.getItem('zz.mn.mode'), JSON.stringify(dim()) === JSON.stringify(base)]);
    }
    click('.mn-drawer .mn-icon');
    return [out, log, before === JSON.stringify([quotes, free]), Object.keys(localStorage)];
  });
  assert.deepEqual(prefs, [[['badge', 'badge', 'badge', true], ['margin', 'margin', 'margin', true],
    ['auto', 'margin', 'auto', true]], [], true, ['zz.mn.mode']]);
  console.log('Chrome: 56 geometries, 2-frame recovery, mode preferences, 0 host writes and 0px reflow passed.');
}

async function cards() {
  assert.deepEqual(await run(() => shown('.mn-badge').map(b => [b.textContent,
    card(b.dataset.mn).querySelector('.mn-number').textContent])), [['1','1'], ['2','2'], ['1','1'], ['2','2'], ['3','3']]);
  const check = async () => {
    const result = await run(() => {
      const cards = shown('.mn-card').sort((a, b) => rect(a).top - rect(b).top);
      return cards.map((c, i) => ({
        text: c.querySelector('.mn-snippet').textContent, dense: c.classList.contains('mn-dense'),
        hot: c.classList.contains('mn-hot'), h: rect(c.querySelector('.mn-body')).height,
        gap: i ? rect(c).top - rect(cards[i - 1]).bottom : 10,
      }));
    });
    assert(result.length >= 6 && result.every(r => r.gap >= 9), JSON.stringify(result));
    return result;
  };
  const info = await check();
  assert(info.some(r => !r.dense && r.h === 42), JSON.stringify(info));
  assert(info.some(r => r.dense && r.h === 21), JSON.stringify(info));
  assert.equal(await run(() => $('.mn-links path').hasAttribute('d')), false);
  await point('.mn-card.mn-dense');
  await settle();
  const active = await check();
  assert(active.some(r => r.hot && r.h > 42), JSON.stringify(active));
  assert.equal(await run(() => !!$('.mn-links path').getAttribute('d') && !!$('.mn-line.mn-hot') &&
    getComputedStyle($('.mn-links')).pointerEvents === 'none'), true);
  await mouse(5, 60);
  await delay(350);
  await point('#p1');
  await settle();
  assert.equal(await run(() => $('.mn-card.mn-hot .mn-snippet')?.textContent), '哲学基本问题');
  await mouse(5, 60);
  await delay(350);
  await point('#blank', true);
  await point('#answer', true);
  assert.equal(await run(() => window.hits), 2);
  assert.equal(await run(() => $('.mn-layer').parentNode === document.body && !paper.querySelector('[class^=mn-]')), true);
  console.log('Chrome: line clamps, dense expansion, ≥9px card gaps, linked focus and original controls passed.');
}

async function preview() {
  await size(900);
  await settle();
  assert.equal(await run(() => api.layout), 'badge');
  await point('#p1');
  await delay(55);
  assert.equal(await run(() => popup()), false, 'preview opened early');
  await delay(110);
  assert.equal(await run(() => popup()), true, 'preview did not open after 120ms');
  assert.equal(await run(() => $('.mn-pop .mn-number').textContent), '1');
  const clear = await run(() => {
    const p = rect('.mn-pop'), a = rect('#p1');
    return p.top >= 50 && p.right <= innerWidth && p.left >= 0 && p.bottom <= innerHeight &&
      (p.bottom < a.top || p.top > a.bottom || p.left > a.right || p.right < a.left);
  });
  assert(clear, 'popup obscures quote or controls');
  assert(await run(() => {
    const p = rect('.mn-pop'), a = rect('#answer');
    return p.bottom <= a.top || p.top >= a.bottom || p.left >= a.right || p.right <= a.left;
  }), 'preview should prefer a position clear of the adjacent question controls');
  await point('.mn-preview');
  await delay(330);
  assert(await run(() => popup()));
  await mouse(10, 60);
  await delay(160);
  assert(await run(() => popup()), 'premature dismissal');
  await delay(190);
  assert.equal(await run(() => popup()), false, 'hover did not close');
  await point('.mn-badge');
  await delay(170);
  assert(await run(() => popup()));
  await point('.mn-pin', true);
  await mouse(10, 60);
  await delay(345);
  assert(await run(() => popup() && $('.mn-pin').getAttribute('aria-pressed') === 'true'));
  await key('Escape');
  await delay(150);
  assert(await run(() => !popup() && document.activeElement === $('.mn-badge')), 'Esc must restore focus without reopening');
  await run(() => { $('.mn-badge').blur(); $('.mn-badge').focus(); });
  await settle();
  assert(await run(() => popup()), 'keyboard preview');
  await key('Tab');
  assert(await run(() => document.activeElement === $('.mn-pin')));
  await point('.mn-preview', true);
  assert.deepEqual(await run(() => log), [['edit', 0, -1]]);
  await run(() => {
    const range = new Range();
    range.selectNodeContents($('#p1'));
    getSelection().addRange(range);
  });
  await point('#p1');
  await delay(155);
  assert(await run(() => !popup() && !getSelection().isCollapsed));
  await run(() => getSelection().removeAllRanges());
  await mouse(10, 60);
  console.log('Chrome: 120/300ms preview, safe placement, pin, Esc, Tab, edit routing and text selection passed.');
}

async function drawer() {
  await run(() => click('.mn-recovery'));
  assert.deepEqual(await run(() => [$('.mn-recovery').title, $$('.mn-row').map(n => n.dataset.state)]),
    ['待定位旧笔记 (2)', ['unresolved', 'unresolved']]);
  await key('Escape');
  const info = await run(() => {
    api.openDrawer();
    return {
      labels: $$('.mn-row .mn-snippet').map(n => n.textContent),
      unresolved: $$('.mn-row[data-state=unresolved]').length,
      folded: $$('.mn-row[data-state=collapsed]').length,
      missing: $('.mn-rows').innerText.includes('待重新定位'),
      leak: /秘密引文|不能泄露答案|已删除/.test($('.mn-layer').textContent),
      statuses: $$('.mn-row').length,
    };
  });
  assert.equal(info.unresolved, 2);
  assert.equal(info.folded, 1);
  assert(info.missing && !info.leak);
  assert.equal(info.statuses, 10);
  assert(info.labels.indexOf('哲学基本问题') < info.labels.indexOf('分水岭'));
  assert(info.labels.indexOf('第一行') < info.labels.indexOf('远处原文'));
  await run(() => click('.mn-relocate'));
  assert.deepEqual(await run(() => log.at(-1)), ['move', 6]);
  await run(async () => {
    api.openDrawer();
    click($$('.mn-row').find(row => row.textContent.includes('远处笔记')).querySelector('.mn-locate'));
    await frames(8);
  });
  assert(await run(() => $('.mn-drawer').hidden && rect('#far').top > 50 && rect('#far').bottom < innerHeight &&
    !!$('.mn-badge.mn-hot:not([hidden])')), 'drawer locate');
  await run(async () => {
    scrollTo(0, 0);
    api.openDrawer();
    click($('.mn-row[data-state=unresolved] .mn-delete'));
    await frames();
  });
  assert.deepEqual(await run(() => log.at(-1)), ['delete', 6]);
  await key('Escape');
  console.log('Chrome: ordered drawer, scroll to a distant anchor, hidden answers, relocation and deletion passed.');
}

async function createNote() {
  await mouse(5, 55);
  await run(async () => { resize(false, true); api.refresh(); await frames(); });
  assert.equal(await run(() => shown('.mn-plus').length), 0);
  await run(async () => { resize(false, false); api.refresh(); await frames(); });
  const [x, y] = await run(() => [rect(paper).right - 12, rect('#b').top + .42 * rect('#b').height]);
  await mouse(x, y);
  await settle();
  assert.equal(await run(() => $('.mn-ready')?.title), '在第二行旁写笔记');
  await point('.mn-plus.mn-ready', true);
  assert(await run(() => !!$('.mn-input') && document.activeElement === $('.mn-input')));
  await run(() => {
    const input = $('.mn-input');
    input.value = '草稿保留';
    input.dispatchEvent(new Event('input'));
    click('.mn-swatch[data-tone=clay]');
    input.dispatchEvent(new CompositionEvent('compositionstart'));
    click('.mn-save');
  });
  await size(1440);
  await settle();
  assert(await run(() => api.layout === 'margin' && $('.mn-input').value === '草稿保留' &&
    document.activeElement === $('.mn-input') && !log.some(v => v[0] === 'new')));
  await run(async () => {
    $('.mn-input').dispatchEvent(new CompositionEvent('compositionend'));
    window.fail = true;
    click('.mn-save');
    await frames(2);
  });
  assert(await run(() => $('.mn-error').textContent.includes('草稿') && $('.mn-input').value === '草稿保留'));
  const saved = await run(async () => {
    window.fail = false;
    const base = dim();
    click('.mn-save');
    await frames(7);
    return { entry: log.at(-1), ok: !popup() && JSON.stringify(base) === JSON.stringify(dim()),
      marks: shown('.mn-bookmark').length, cards: shown('.mn-card[data-tone=free]').length };
  });
  assert(saved.ok);
  assert.equal(saved.marks, 2);
  assert.equal(saved.cards, 2);
  assert(Math.abs(saved.entry[1].fraction - .42) < .03);
  assert.deepEqual(saved.entry, ['new', { kind: 'margin', blockId: 'table', rowId: 'r2', part: 'row',
    fraction: saved.entry[1].fraction }, '草稿保留', 'clay']);
  await size(900);
  await settle();
  await run(() => click(shown('.mn-bookmark').at(-1)));
  await settle();
  assert(await run(() => popup() && $('.mn-preview').textContent === '草稿保留'));
  await key('Escape');
  const group = await run(async () => {
    free.push({ ...free[1], id: 'near', target: { ...free[1].target, fraction: .46 }, body: '第二条随记' });
    free.push({ ...free[1], id: 'lost', target: { ...free[1].target, rowId: 'absent' }, body: '已移走的行' });
    api.refresh();
    await frames();
    click('.mn-bookmark[data-count="2"]');
    return [shown('.mn-bookmark').length, $$('.mn-row').length, $('.mn-rows').textContent];
  });
  assert.deepEqual(group.slice(0, 2), [2, 2]);
  assert(group[2].includes('草稿保留') && group[2].includes('第二条随记'));
  await run(() => click('.mn-back'));
  assert(await run(() => $$('.mn-row[data-state=unresolved]').some(row => row.textContent.includes('已移走的行'))));
  await key('Escape');
  // Coincident anchors in different units must not become one combined counter.
  const separate = await run(async () => {
    slots.push({ el: $('#b'), blockId: 'other', part: 'stem', scopeKey: 'mcq:other' });
    free.push({ ...free[1], id: 'other', target: { kind: 'margin', blockId: 'other', part: 'stem', fraction: .51 } });
    api.refresh();
    await frames();
    const pins = shown('.mn-bookmark').sort((a, b) => rect(a).top - rect(b).top);
    const result = [pins.map(n => n.dataset.count), pins.every((n, i) => !i || rect(n).top >= rect(pins[i-1]).bottom)];
    slots.pop();
    free.pop();
    api.refresh();
    await frames();
    return result;
  });
  assert.deepEqual(separate, [['', '2', ''], true]);
  console.log('Chrome: drawing pause, semantic row creation, IME, failed-save draft, bookmarks, grouping and missing row passed.');
}

async function dynamicContent() {
  await size(1440);
  const info = await run(async () => {
    scrollTo(0, 0);
    const parts = ['#p1', '#p3'].map(s => {
      const r = new Range();
      r.selectNodeContents($(s));
      return r;
    });
    quotes.push({ quote: parts.join(''), ranges: parts, body: '跨片段记录' });
    quotes.push({ quote: '重复引文', slotEl: $('#repeat'), start: 1, end: 5, anchorStart: 5, body: '有第二个偏移' });
    api.refresh();
    await frames();
    const multi = shown('.mn-card').find(c => c.textContent.includes('跨片段记录'));
    multi.focus();
    await frames();
    const lines = shown('.mn-line.mn-hot').length;
    $('#p3').setAttribute('style', 'display:none');
    await frames();
    api.openDrawer();
    const hidden = !$('.mn-layer').textContent.includes('跨片段记录');
    const located = !!$$('.mn-row[data-state=located]').find(row => row.textContent.includes('有第二个偏移'));
    $('#p3').removeAttribute('style');
    await frames();
    const restored = $('.mn-layer').textContent.includes('跨片段记录');
    return { lines, hidden, restored, located };
  });
  assert.deepEqual(info, { lines: 2, hidden: true, restored: true, located: true });
  await key('Escape');
  const inner = await run(async () => {
    const wrap = $('#wrap');
    Object.assign(wrap.style, { marginTop: '56px', paddingTop: '4px', height: '540px', overflow: 'auto' });
    host.getScrollRoot = () => wrap;
    api.refresh();
    await frames();
    api.openDrawer();
    click($$('.mn-row').find(row => row.textContent.includes('远处笔记')).querySelector('.mn-locate'));
    await frames(8);
    const far = rect('#far'), box = rect(wrap);
    const ok = wrap.scrollTop > 800 && far.top > box.top && far.bottom < box.bottom &&
      shown('.mn-badge').some(b => b.title.includes('远处原文'));
    wrap.scrollTop = 0;
    wrap.removeAttribute('style');
    host.getScrollRoot = () => window;
    api.refresh();
    await frames();
    return ok;
  });
  assert(inner, 'nested scroll root must locate the distant record');
  await run(async () => {
    dispatchEvent(new Event('beforeprint'));
    if (paper.style.translate) throw Error('paper shifted during print');
    dispatchEvent(new Event('afterprint'));
    await frames();
    const plus = shown('.mn-plus')[0];
    plus.focus();
    if (getComputedStyle(plus).pointerEvents !== 'auto') throw Error('unreachable plus');
    plus.click();
    $('.mn-input').value = '字'.repeat(4001);
    $('.mn-input').dispatchEvent(new Event('input'));
    if (!$('.mn-error').textContent || !$('.mn-save').disabled) throw Error('overlong draft');
    click('.mn-cancel');
  });
  console.log('Chrome: cross-fragment focus, folded text, alternate offset, inner scroll, print and keyboard creation passed.');
}

async function clippingAndTeardown() {
  await size(390, 760);
  await run(async () => {
    quotes.push({ el: $('#wide'), body: '末列', quote: '可知论与不可知论' });
    api.refresh();
    await frames();
  });
  const last = () => shown('.mn-badge').some(b => b.title.includes('可知论与不可知论'));
  assert.equal(await run(last), false);
  await run(async () => { $('#overflow').scrollLeft = 600; await frames(); });
  assert.equal(await run(last), true);
  await run(async () => {
    $('#overflow').scrollLeft = 0;
    api.openDrawer();
    click($$('.mn-row').find(row => row.textContent.includes('末列')).querySelector('.mn-locate'));
    await frames();
  });
  assert.equal(await run(last), true, 'locate scrolls clipped column into view');
  await size(1440);
  await run(async () => {
    api.setMode('margin');
    await frames();
    api.destroy();
    api.destroy();
    window.api = ZZMarginNotes.mount(host);
    await frames();
  });
  assert(await run(() => api.mode === 'margin' && api.layout === 'margin' && $$('.mn-layer').length === 1));
  await run(async () => { api.destroy(); await frames(); });
  assert.deepEqual(await run(() => [$('.mn-layer') === null, paper.getAttribute('style'), paper.innerHTML === content]),
    [true, null, true]);
  assert.deepEqual(errors, []);
  console.log('Chrome: horizontal clipping, locate, preference restore, clean teardown and no browser errors passed.');
}

// Real hosts run only on loopback with an isolated, disposable database and Chrome profile.
let appServer, base;
const writes = [];
async function startStudy() {
  appServer = spawn(process.execPath, ['server.mjs'], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0', DATA_DIR: join(temp, 'db') },
  });
  base = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('study server startup timeout')), 15000);
    appServer.once('error', reject);
    appServer.stdout.on('data', chunk => {
      const match = /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(String(chunk));
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
  });
  await send('Network.enable');
}
async function until(fn, ...args) {
  const end = Date.now() + 12000;
  while (Date.now() < end) {
    try {
      const value = await run(fn, ...args);
      if (value) return value;
    } catch (err) {
      if (!/context|navigation|Inspected target navigated|destroyed/i.test(err.message)) throw err;
    }
    await delay(40);
  }
  throw Error('Timed out ' + fn + ' ' + args + ' ' + errors.join('\n'));
}
function studyPage() {
  const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
  const rect = el => (typeof el === 'string' ? $(el) : el).getBoundingClientRect();
  const frames = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise(resolve => requestAnimationFrame(resolve)); };
  const click = s => (typeof s === 'string' ? $(s) : s).click();
  const center = s => (typeof s === 'string' ? $(s) : s).scrollIntoView({ block: 'center', behavior: 'instant' });
  const geometry = s => {
    const el = $(s), r = rect(el);
    return [r.height, r.width, ...[...el.querySelectorAll('th,td')].map(cell => rect(cell).width)];
  };
  const state = async module => (await (await fetch('/api/modules/' + module + '/state')).json()).state;
  const row = text => $$('.mn-row').find(el => el.textContent.includes(text));
  const visible = s => $$(s).filter(el => el.getClientRects().length);
  Object.assign(window, { $, $$, rect, frames, click, center, geometry, state, row, visible });
}
async function go(path, ready, margin = true) {
  await mouse(2, 1);
  await send('Page.navigate', { url: base + path });
  await until((path, sel, margin) => location.href === path && document.readyState === 'complete' &&
    (!margin || window.ZZMarginNotes) && !!document.querySelector(sel), base + path, ready, margin);
  await run(studyPage);
  await settle();
  assert.deepEqual(errors, []);
}
const click = async s => { await run(s => click(s), s); await settle(); };
async function openNotes() {
  for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', {
    type, key: 'n', code: 'KeyN', windowsVirtualKeyCode: 78, modifiers: 1,
  });
  await until(() => !!$('.mn-drawer:not([hidden])'));
}
async function checkEntries(expected) {
  await openNotes();
  const actual = await run(names => names.map(name => {
    const entry = row(name)?.querySelector('.mn-entry');
    return entry?.dataset.tone === 'free' ? 'book' : entry?.querySelector('.mn-number')?.textContent;
  }), Object.keys(expected));
  assert.deepEqual(actual, Object.values(expected).map(String), JSON.stringify(expected));
  await click('.mn-drawer .mn-icon');
}

// Assert against the rendered badges, cards and preview, not just the adapter's keys.
async function checkNumber(selector, text, number) {
  await center(selector);
  await mouse(2, 1);
  const y = await run(() => scrollY);
  const badge = await run((text, value) => {
    const card = visible('.mn-card').find(el => el.querySelector('.mn-body').textContent.startsWith(text));
    if (!card) throw Error('No visible card for ' + text);
    const selector = '.mn-badge[data-mn="' + card.dataset.mn + '"]';
    if (card.querySelector('.mn-number').textContent !== value || visible(selector)[0]?.textContent !== value) {
      throw Error('Card/badge mismatch for ' + text + ' expected ' + value + ' got ' + card.innerText.slice(0, 70));
    }
    card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    if ($('.mn-drawer').hidden) throw Error('Card context menu');
    click('.mn-mode[data-mode=badge]');
    click('.mn-drawer .mn-icon');
    return selector;
  }, text, String(number));
  await settle();
  await run(s => { $(s).blur(); $(s).focus({ preventScroll: true }); }, badge);
  await until(() => !!$('.mn-pop:not([hidden]) .mn-number'));
  assert.deepEqual(await run(t => [$('.mn-preview').textContent.startsWith(t),
    $('.mn-pop .mn-number').textContent, $('.mn-display').value], text), [true, String(number), 'badge'], text);
  await run(() => {
    const menu = $('.mn-display');
    menu.value = 'auto';
    menu.dispatchEvent(new Event('change'));
  });
  await key('Escape');
  await settle();
  assert.deepEqual(await run(() => [$('.mn-layer').dataset.layout, scrollY]), ['margin', y]);
}

async function cleanMargin(bank) {
  const before = await localState(bank);
  for (const width of [1440, 1280, 900, 390, 320, 1440]) {
    await size(width, 940);
    await settle();
    assert(await run(() => !!$('.mn-layer') && !$('.mn-all,.mn-recovery') &&
      !visible('.mn-layer button').some(b => /全部笔记/.test(b.textContent + b.title + b.ariaLabel)) &&
      !visible('.mn-layer > button').length), bank + ' unexpected notes launcher @' + width);
  }
  const data = await localState(bank);
  for (const field of ['notes', 'mcqMarks', 'expMarks', 'marks', 'marginNotes']) assert.deepEqual(data[field], before[field]);
  assert(!JSON.stringify(data).includes('"scopeKey"'), 'display keys persisted in ' + bank);
  console.log('Chrome ' + bank + ': no floating notes launcher at 1440/1280/900/390/320, stored notes unchanged.');
}
const center = async s => { await run(s => center(s), s); await settle(); };
async function signIn() {
  const ok = await run(async () => {
    const password = 'isolated-test-account';
    const r = await fetch('/api/register', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'jiabao', password, confirmPassword: password }),
    });
    return r.status;
  });
  assert.equal(ok, 201);
}

const gjPath = '/gongji?section=makesi';
const gjBlock = '[data-gj-block="gj-mk-u02-b01"]';
const gjTable = gjBlock + ' table', gjPara = '[data-gj-slot="gj-mk-u03-b101"]';
const motion = '[data-gj-slot="gj-mk-u03-b100"]';
const zzPara = '[data-xh-content="u-1-b-0"]';
const answer = '.qz-q .qz-opt';
const longText = '第一性指决定关系，区分先后和本原。'.repeat(7);
const localKey = bank => (bank === 'zhengzhi' ? 'zhengzhi_lilun' : bank) + '_study_guest';
const localState = bank => run(k => JSON.parse(localStorage.getItem(k)), localKey(bank));
const cloud = bank => run(b => state(b), bank);
const noInline = () => run(() => !document.querySelector('main :is(.ta-note,.gj-nt,.gj-nm,.ta-line)'));
const geometry = (...selectors) => run(ss => ss.map(geometry), selectors);
const position = s => run(s => [scrollY, rect(s).top], s);
async function selectWords(selector, quote = '', last = false) {
  await center(selector);
  return run((selector, q, last) => {
    const el = $(selector), walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node; (node = walk.nextNode());) {
      const word = q || node.data.trim().slice(0, 4);
      const i = last ? node.data.lastIndexOf(word) : node.data.indexOf(word);
      if (i < 0 || !word || node.parentElement.closest('button:not(.qz-opt),[data-gj-ignore-offset]')) continue;
      const range = document.createRange();
      range.setStart(node, i);
      range.setEnd(node, i + word.length);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      node.parentElement.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      return word;
    }
    throw Error('selection missing: ' + q + ' in ' + el.innerText.slice(0, 100));
  }, selector, quote, last);
}
async function saveText(text, color) {
  await until(() => !!document.querySelector('.ta-pop.show'));
  const old = await run((text, color) => {
    const y = scrollY;
    if (color) click('.ta-pop [data-color="' + color + '"]');
    const field = $('.ta-pop textarea');
    field.value = text;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    click('.ta-pop [data-save]');
    return y;
  }, text, color);
  await until(() => !document.querySelector('.ta-pop.show'));
  await settle();
  assert.equal(await run(() => scrollY), old, 'note save scrolled');
  assert(await noInline());
}
async function annotate(s, q, text, color = 'amber') {
  const word = await selectWords(s, q);
  assert.deepEqual(await run(() => [$$('.ta-pop [data-hl]').length, $$('.ta-pop [data-color]').length]), [3, 2]);
  await saveText(text, color);
  return word;
}
async function freeNote(s, text, retryBank) {
  await center(s);
  const [x, y] = await run(s => {
    const paper = $('#gjContentRoot,#contentRoot,#zskContent,.qz-list');
    return [rect(paper).right - 5, rect(s).top + rect(s).height * .42];
  }, s);
  await mouse(x, y);
  await until(() => !!document.querySelector('.mn-plus.mn-ready'));
  await point('.mn-plus.mn-ready', true);
  await until(() => !!document.querySelector('.mn-input'));
  assert.deepEqual(await run(() => $$('.mn-form .mn-display option').map(n => n.value)), ['auto', 'margin', 'badge']);
  if (retryBank) await run(() => {
    const put = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.includes('_study_user_')) {
        Storage.prototype.setItem = put;
        throw new DOMException('quota', 'QuotaExceededError');
      }
      return put.call(this, key, value);
    };
  });
  await run(text => {
    const el = $('.mn-input');
    el.value = text;
    el.dispatchEvent(new Event('input'));
    click('.mn-swatch[data-tone=clay]');
    click('.mn-save');
  }, text);
  if (retryBank) {
    const draft = () => until(() => $('.mn-error')?.textContent.includes('重试') && !$('.mn-save').disabled);
    await draft();
    assert.equal(await run(() => $('.mn-input').value), text);
    await run(() => {
      const send = window.fetch;
      window.fetch = (url, opts) => {
        if (opts?.method === 'PUT' && String(url).endsWith('/state')) {
          window.fetch = send;
          return Promise.resolve(new Response('{}', { status: 503 }));
        }
        return send(url, opts);
      };
      click('.mn-save');
    });
    await draft();
    assert.equal(await run(() => $('.mn-input').value), text);
    assert(!(await cloud(retryBank)).marginNotes.some(n => n.body === text));
    await click('.mn-save');
  }
  await until(() => !document.querySelector('.mn-input'));
  if (retryBank) assert.equal((await cloud(retryBank)).marginNotes.filter(n => n.body === text).length, 1);
  await settle();
  assert(await run(() => !!visible('.mn-bookmark').length));
}
async function openGongji() {
  await go(gjPath, '.mn-layer[data-layout]');
  await run(() => {
    for (const uid of ['gj-mk-u01', 'gj-mk-u02', 'gj-mk-u03', 'gj-mk-u04']) {
      $('[data-gj-unit-toggle="' + uid + '"][aria-expanded=false]')?.click();
    }
    for (const type of ['pk', 'mcq']) click('[data-gj-practice-toggle="gj-mk-u01:' + type + '"]');
    if (!$('#gjSidebar').hidden) click('#gjToggleToc');
  });
  await settle();
}
async function modesOnPage(bank, s, toc) {
  await size(1440, 940);
  await settle();
  if (toc) await run(toc => {
    const sidebar = document.querySelector('#gjSidebar,#tocSidebar,#zskSidebar');
    if (rect(sidebar).width > 0) click(toc);
  }, toc);
  await center(s);
  await delay(1050);
  const prior = writes.length;
  await openNotes();
  const result = await run(async () => {
    const y = scrollY, modes = [];
    for (const mode of ['badge', 'margin', 'auto']) {
      click('[data-mode="' + mode + '"].mn-mode');
      await frames();
      modes.push($('.mn-layer').dataset.layout);
      if (y !== scrollY) throw Error('preference changed scrollY');
    }
    click('.mn-drawer .mn-icon');
    return modes;
  });
  assert.deepEqual(result, ['badge', 'margin', 'margin'], bank);
  const layout = () => run(() => $('.mn-layer').dataset.layout);
  const probe = bank === 'gongji' ? [gjTable, gjPara, motion] : bank === 'zhishiku' ? [bookPara, bookTable, bookItem] : [s];
  async function checkPen(expect) {
    const before = await geometry(...probe);
    const y = await run(() => scrollY);
    await click('.shell-draw-toggle');
    if (expect) assert.equal(await layout(), expect, bank + ' drawing');
    assert(await run(() => !visible('.mn-plus').length && visible('.mn-card').every(el => rect(el).right <= innerWidth - 84)));
    // The existing drawing shell reserves 84px. Compare with and without
    // annotation paint at the SAME paper width, then verify full restoration.
    assert(await run(ss => {
      const layer = $('.mn-layer'), painted = ss.map(geometry);
      layer.hidden = true;
      const plain = ss.map(geometry);
      layer.hidden = false;
      return JSON.stringify(painted) === JSON.stringify(plain);
    }, probe));
    await click('.shell-draw-toggle');
    assert.equal(await run(() => scrollY), y, bank + ' pen toggled');
    assert.deepEqual(await geometry(...probe), before);
  }
  await checkPen();
  if (toc) {
    await click(toc);
    assert.equal(await layout(), 'badge', bank + ' directory');
    await checkPen('badge');
    await click(toc);
    assert.equal(await layout(), 'margin');
  }
  await size(1280, 940);
  await settle();
  assert.equal(await layout(), 'margin', bank + ' 1280');
  await checkPen('badge');
  assert.equal(await layout(), 'margin');
  await size(900, 940);
  await settle();
  await checkPen('badge');
  // A deliberate scroll on the reference reader saves progress independently of annotations.
  if (bank !== 'zhishiku') await center(s);
  assert.equal(await layout(), 'badge', bank + ' 900');
  const tag = await run(() => {
    const el = visible('.mn-badge')[0];
    return el && [rect(el).x + 6, rect(el).y + 5];
  });
  assert(tag, 'no visible badge for ' + bank);
  await mouse(...tag);
  await delay(180);
  assert(await run(() => !$('.mn-pop').hidden), 'missing floating preview ' + bank);
  await click('.mn-pin');
  await mouse(2, 1);
  await delay(350);
  assert(await run(() => !$('.mn-pop').hidden));
  await key('Escape');
  assert(await run(() => $('.mn-pop').hidden && document.activeElement.matches('.mn-badge')));
  await size(1440, 940);
  await settle();
  if (bank === 'zhishiku') await delay(1050);
  assert.equal(writes.length - prior, 0, bank + ' unexpected PUT');
  console.log('Chrome host ' + bank + ': 1440/1280/900, directory (where present), drawing, pin, Esc and 0 mode PUTs.');
}
async function pitNote(s, word, note) {
  await selectWords(s, word);
  await until(() => !!$('.show .mn-pk-note'));
  await click('.show .mn-pk-note');
  await saveText(note);
}

async function gongjiNumbers() {
  const first = '[data-gj-pk-text="gj-mk-pk01"]', next = '[data-gj-pk-text="gj-mk-pk37"]';
  const heading = '[data-gj-block="gj-mk-u01-h01"] .gj-heading';
  const tip = '[data-gj-block="gj-mk-u02-b04"] .gj-tip-text';
  const second = '[data-gj-mcq-mark="gj-q-bs-059:stem"]';
  const before = await geometry(first, next, heading, tip, second);
  await annotate(heading, '总览', '公基小标题');
  await annotate(tip, '未经实证', '公基提示卡');
  await pitNote(first, '形成的标志', '排坑后半');
  await pitNote(first, '共产党宣言', '排坑前半');
  await pitNote(next, '反杜林论', '另一条排坑');
  await annotate(second, '', '单元第二题');
  assert.deepEqual(await geometry(first, next, heading, tip, second), before);
  await checkEntries({
    '本原长注': 1, '同一长注': 2, '公基页边口诀': 'book', '不是“辩证关系问题”': 1, '标准第一性': 2, '重要途径': 3,
    '运动长注': 1, '公基小标题': 1, '公基提示卡': 1, '单元手账测试': 1,
    '公基题干': 1, '公基选项': 2, '公基解析': 3, '单元第二题': 1,
    '排坑前半': 1, '排坑后半': 2, '另一条排坑': 1,
  });
  await checkNumber(next, '另一条排坑', 1);
  await freeNote('[data-gj-pk-card="gj-mk-pk37"]', '排坑随记');
  await click('[data-gj-pk-reveal="gj-mk-pk01"]');
  await checkNumber(first, '排坑后半', 2);
  await selectWords(first, '标志');
  await saveText('纠错后原文');
  await click('[data-gj-pk-reset="gj-mk-pk01"]');
  await checkEntries({ '排坑前半': 1, '排坑后半': 2, '纠错后原文': 3, '另一条排坑': 1 });

  await click('[data-gj-view="quiz"]');
  const a = '[data-gj-mcq-mark="gj-q-bs-091:stem"]', b = '[data-gj-mcq-mark="gj-q-bs-092:stem"]';
  await until(s => !!$(s), b);
  if (await run(() => rect('#gjSidebar').width > 0)) await click('#gjToggleToc');
  const dims = await geometry(a, b);
  // Reproduce the report with two earlier annotations, inserted in reverse order.
  await annotate(a, '生产资料归谁所有', 'T091末');
  await annotate(a, '斯大林', 'T091首');
  await freeNote(a, 'T091随记');
  await selectWords(b, '杀鸡取卵、竭泽而渔', true);
  await saveText('T092唯一');
  await checkEntries({ 'T091首': 1, 'T091末': 2, 'T091随记': 'book', 'T092唯一': 1 });
  const st = await localState('gongji');
  assert.deepEqual(st.marginNotes.slice(-2).map(n => n.target.blockId), ['gj-mk-pk37', 'gj-q-bs-091']);
  assert.equal(st.mcqMarks['gj-q-bs-092:stem'][0].start,
    await run(s => $(s).textContent.lastIndexOf('杀鸡取卵、竭泽而渔'), b));
  await checkNumber(a, 'T091末', 2);
  await checkNumber(b, 'T092唯一', 1);
  assert.deepEqual(await geometry(a, b), dims);
  await cleanMargin('gongji');
  await click('[data-gj-view="unit"]');
  console.log('Chrome gongji: independent block, table, tip, heading, pit and quiz numbers, T091 1/2 → T092 1.');
}

async function guestBooks() {
  await openGongji();
  const before = await geometry(gjTable, gjPara, motion);
  await annotate('[data-gj-slot="gj-mk-u02-b01-r01:c1"]', '何者是本原', '本原长注' + longText);
  await annotate('[data-gj-slot="gj-mk-u02-b01-r02:c1"]', '有无同一性', '同一长注' + longText, 'clay');
  for (const [q, note] of [['时间', '不是“辩证关系问题”' + longText], ['不可逆', '标准' + longText], ['具有三维性', '重要途径']]) {
    await annotate(gjPara, q, note);
  }
  await annotate(motion, '运动', '运动长注' + longText);
  await freeNote('[data-gj-row="gj-mk-u02-b01-r02"]', '公基页边口诀');
  assert.deepEqual(await geometry(gjTable, gjPara, motion), before);
  const guest = await localState('gongji');
  assert.equal(guest.marginNotes[0].target.rowId, 'gj-mk-u02-b01-r02');
  assert.equal(guest.notes['gj-mk-u02-b01'][0].slotKey, 'gj-mk-u02-b01-r01:c1');
  await center(gjPara);
  assert(await run(() => visible('.mn-card.mn-dense').length >= 2));
  await point('.mn-card.mn-dense:not([hidden])');
  await settle();
  assert(await run(() => !!$('.mn-links path').getAttribute('d') && !!$('.mn-line.mn-hot')));
  await mouse(5, 5);
  await delay(330);
  await annotate('[data-gj-mcq-mark$=":stem"]', '', '公基题干');
  await annotate('[data-gj-mcq-mark$=":opt:A"]', '', '公基选项');
  await click('[data-gj-mcq-peek="gj-q-bs-056"]');
  await annotate('[data-gj-mcq-mark$=":exp"]', '', '公基解析');
  await center('[data-gj-unit-add-note="gj-mk-u02"]');
  await click('[data-gj-unit-add-note="gj-mk-u02"]');
  await saveText('单元手账测试');
  await openNotes();
  for (const word of ['公基题干', '公基选项', '公基解析', '单元手账测试']) {
    assert.equal(await run(word => row(word)?.dataset.state, word), 'located', word);
  }
  const count = await run(() => $$('.mn-row').length);
  await click('.mn-drawer .mn-icon');
  await click('[data-gj-unit-toggle="gj-mk-u01"]');
  await openNotes();
  assert.deepEqual(await run(() => [$$('.mn-row').length, $$('.mn-row[data-state=collapsed]').length,
    $('.mn-rows').textContent.includes('公基解析')]), [count - 3, 0, false]);
  await click('.mn-drawer .mn-icon');
  await click('[data-gj-unit-toggle="gj-mk-u01"]');
  await gongjiNumbers();
  await go('/zhengzhi', '.mn-layer[data-layout]');
  await click('#btnToggleToc');
  const zzBase = await geometry(zzPara, '[data-xh-block="u-1-b-0"]');
  for (const word of ['改革开放', '鲜明主题', '核心要义']) await annotate(zzPara, word, '政治' + word + longText);
  await freeNote(zzPara, '政治页边口诀');
  assert.deepEqual(await geometry(zzPara, '[data-xh-block="u-1-b-0"]'), zzBase);
  const zz = await localState('zhengzhi');
  assert(zz.notes['u-1-b-0'][0].targets.length);
  assert.equal(zz.marginNotes[0].target.blockId, 'u-1-b-0');
  await annotate('[data-mcq-mark-target="mcq-1-1|stem"]', '', '政治题干');
  await annotate('[data-mcq-mark-target="mcq-1-1|s0"]', '', '政治题肢');
  await annotate('[data-mcq-mark-target="mcq-1-1|oA"]', '', '政治选项');
  await click('[data-mcq-toggle-exp="mcq-1-1"]');
  await annotate('[data-mcq-mark-target="mcq-1-1|exp"]', '', '政治解析');
  await openNotes();
  for (const word of ['政治题干', '政治题肢', '政治选项', '政治解析']) {
    assert.equal(await run(word => row(word)?.dataset.state, word), 'located', word);
  }
  await click('.mn-drawer .mn-icon');
  const second = await run(() => '[data-mcq-mark-target="' + $$('[data-mcq-mark-target$="|stem"]')[1].dataset.mcqMarkTarget + '"]');
  await annotate(second, '', '政治第二题');
  await annotate('[data-xh-content="u-1-b-1"]', '', '政治第二块');
  await pitNote('[data-pk-text="u-1-pk-0-0"]', '', '政治排坑一');
  await pitNote('[data-pk-text="u-1-pk-0-1"]', '', '政治排坑二');
  await checkEntries({
    '政治改革开放': 1, '政治鲜明主题': 2, '政治核心要义': 3, '政治页边口诀': 'book', '政治第二块': 1,
    '政治题干': 1, '政治题肢': 2, '政治选项': 3, '政治解析': 4, '政治第二题': 1, '政治排坑一': 1, '政治排坑二': 1,
  });
  await checkNumber(second, '政治第二题', 1);
  await cleanMargin('zhengzhi');
  console.log('Chrome lectures: 4-column table, paragraphs, 运动, MCQ notes and two guest bookmarks, height and column deltas 0px.');
}

const exp = '.qz-exp [data-ta-exp]';
async function guestSimulation() {
  await go('/moni', '.qz-q');
  assert(await run(() => !$('.mn-layer')));
  await run(() => $$('.qz-tab').find(n => n.textContent.includes('资料分析')).click());
  await until(() => !!$('.qz-mat-text'));
  const selected = await selectWords('.qz-mat-text');
  await settle();
  assert.deepEqual(await run(() => [$('.qz-mat-text .qz-hl')?.textContent, !!$('.ta-pop.show'), !!$('.mn-layer')]),
    [selected, false, false]);
  await click('.qz-tab');
  await until(() => $$('.qz-q').length === 79 && !$('.qz-mat-text'));
  for (const part of ['.qz-q-stem', '.qz-opt-text']) {
    const word = await selectWords(part);
    await settle();
    assert.deepEqual(await run(s => [$(s + ' .qz-hl')?.textContent, !!$('.ta-pop.show'), !!$('.mn-layer')], part),
      [word, false, false]);
  }
  // The option guard ignores clicks immediately following a selection.
  await delay(400);
  await click(answer);
  await until(() => !!$('.qz-exp [data-ta-exp]') && !!$('.mn-layer[data-layout]'));
  const id = await run(s => $(s).dataset.taExp, exp);
  const official = JSON.parse(read('public/modules/moni/explanations/falv.json')).rows.find(row => row.id === id);
  const plain = official.body.replaceAll('**', '');
  assert.equal(await run(s => $(s).textContent, exp), plain);
  assert(await run(s => $(s).previousElementSibling.textContent === '解析：' &&
    !$(s).matches('[data-qz-hl-slot]') && !$(s).querySelector('br') && !!$(s).querySelector('strong'), exp));
  const before = await geometry('.qz-q', '.qz-exp', '.qz-q-stem', '.qz-opt');
  await annotate(exp, '依据', '模拟解析' + longText);
  await freeNote('.qz-exp', '模拟页边口诀');
  assert.deepEqual(await geometry('.qz-q', '.qz-exp', '.qz-q-stem', '.qz-opt'), before);
  assert.equal(await run(() => $$('.qz-q:first-child .qz-hl').length), 2);
  const guest = await localState('moni');
  const mark = guest.expMarks[id][0];
  assert.equal(plain.slice(mark.start, mark.end), '依据');
  assert.equal(mark.expRev, await run(s => ZZMcqFormat.revision($(s).textContent), exp));
  assert.equal(guest.marginNotes[0].target.part, 'exp');
  assert.equal(guest.marginNotes[0].target.blockId, Object.keys(guest.expMarks)[0]);
  await run(() => $$('.qz-q')[1].querySelector('.qz-opt').click());
  await until(() => $$('.qz-exp [data-ta-exp]').length === 2);
  const second = await run(() => '[data-ta-exp="' + $$('.qz-exp [data-ta-exp]')[1].dataset.taExp + '"]');
  await annotate(second, '', '模拟第二题解析');
  await checkEntries({ '模拟解析': 1, '模拟页边口诀': 'book', '模拟第二题解析': 1 });
  await checkNumber(second, '模拟第二题解析', 1);
  await cleanMargin('moni');
  console.log('Chrome moni: stem, material and option yellow marks, only revealed explanations annotated, geometry delta 0px.');
}

async function simulateAnswers() {
  const ids = await run(() => $$('article[data-qz-qid]').map(el => el.dataset.qzQid));
  for (const index of [45, 46, 47]) {
    const card = 'article[data-qz-qid="' + ids[index] + '"]';
    const opt = card + ' [data-qz-opt="B"]';
    await center(opt);
    const before = await position(card);
    await point(opt, true);
    await until(s => !!$(s + ' .qz-exp'), card);
    await delay(180);
    assert.deepEqual(await position(card), before, 'unexpected scroll at question ' + (index + 1));
  }
  console.log('Chrome moni: questions 46/47/48, scroll and question top deltas 0px.');
}

// Seed real, native records with older/optional fields before signing in.
// The account import, UI-only actions and a subsequent edit must preserve them.
async function seedLegacy(bank) {
  return run((bank, key) => {
    const st = JSON.parse(localStorage.getItem(key));
    const gj = bank === 'gongji', zz = bank === 'zhengzhi';
    if (gj || zz) {
      const list = st.notes[gj ? 'gj-mk-u02-b01' : 'u-1-b-0'];
      const n = list[0];
      n.extra = { keep: 'legacy' };
      n.color = 'moss';
      const same = { ...n, id: '', content: '同文无编号' };
      if (gj) same.text = same.content;
      list.push(same, { ...same });
      if (gj) {
        delete n.text;
        list.push({ ...n, id: 'orphan', anchorText: '旧版引文已改', quote: '旧版引文已改', content: '公基原文已改' });
      } else {
        const target = n.targets[0];
        n.targets = [{ ...target, end: target.start + 1 }, { ...target, start: target.start + 1 }];
        const mk = st.mcqMarks['mcq-1-1'];
        mk.flags = { 0: 'ok' };
        mk.showExp = true;
        mk.unknown = '保留';
      }
    }
    const m = (gj ? Object.values(st.mcqMarks)[0] : zz ? st.mcqMarks['mcq-1-1'].spans.stem : Object.values(st.expMarks)[0])[0];
    m.extra = ['旧版', 9];
    m.noteColor = 'ink';
    if (!gj && !zz) delete m.id;
    const copy = { ...st.marginNotes[0], id: 'gone' };
    st.marginNotes.push({ ...copy, deleted: true, body: '' }, copy);
    localStorage.setItem(key, JSON.stringify(st));
    return st;
  }, bank, localKey(bank));
}
async function editEntry(needle, next) {
  const y = await run(() => scrollY);
  await openNotes();
  const state = await run(needle => {
    const item = row(needle);
    if (!item) throw Error('missing entry ' + needle + ' in ' + $('.mn-rows').innerText.slice(0, 380));
    click(item.querySelector('.mn-entry'));
    return item.dataset.state;
  }, needle);
  assert.equal(state, 'located', needle);
  await saveText(next);
  assert.equal(await run(() => scrollY), y);
}
async function deleteEntry(needle) {
  const start = writes.length;
  await openNotes();
  const del = () => run(s => click(row(s).querySelector('.mn-delete')), needle);
  await del();
  await settle();
  assert(await run(() => !!$('.mn-delete[data-confirm]')));
  assert.equal(writes.length, start);
  await del();
  await until(s => !row(s), needle);
  await click('.mn-drawer .mn-icon');
}
async function cloudNotes(bank, guest) {
  const gj = bank === 'gongji', zz = bank === 'zhengzhi';
  const para = gj ? gjPara : zz ? zzPara : exp;
  const text = gj ? '公基' : zz ? '政治' : '模拟';
  const load = () => gj ? openGongji() : go(zz ? '/zhengzhi' : '/moni', '.mn-layer[data-layout]');
  await load();
  await until(async (bank, length) => (await state(bank)).marginNotes?.length === length, bank, guest.marginNotes.length - 1);
  const prior = await cloud(bank);
  const free = prior.marginNotes[0];
  assert.deepEqual(free, guest.marginNotes[0]);
  assert.deepEqual(prior.marginNotes, guest.marginNotes.slice(0, -1), 'guest lost or older copy resurrected');
  const key = gj ? 'gj-mk-u02-b01' : 'u-1-b-0';
  const marks = st => gj ? st.mcqMarks['gj-q-bs-056:stem'] : zz ? st.mcqMarks['mcq-1-1'].spans.stem : st.expMarks[free.target.blockId];
  if (gj || zz) {
    assert.deepEqual(prior.notes[key], guest.notes[key]);
    assert.deepEqual(prior.mcqMarks, guest.mcqMarks);
  } else assert.deepEqual(prior.expMarks, guest.expMarks);
  if (gj) {
    await click('.mn-recovery');
    assert(await run(() => $$('.mn-row').length === 1 && row('公基原文已改')?.textContent.includes('待重新定位')));
    await click('.mn-drawer .mn-icon');
  }
  await modesOnPage(bank, para, gj ? '#gjToggleToc' : zz ? '#btnToggleToc' : null);
  if (gj || zz) await editEntry(gj ? '本原长注' : '政治改革开放', text + '改后正文');
  await editEntry(gj || zz ? text + '题干' : text + '解析', text + '改后题注');
  await editEntry(free.body, text + '改后书签');
  const updated = await cloud(bank);
  assert.deepEqual(updated.marginNotes[0], { ...free, updatedAt: updated.marginNotes[0].updatedAt, body: text + '改后书签' });
  if (gj || zz) {
    const expected = structuredClone(prior.notes);
    Object.assign(expected[key][0], { updatedAt: updated.notes[key][0].updatedAt, content: text + '改后正文' });
    assert.deepEqual(updated.notes, expected);
  }
  const oldMark = marks(prior)[0];
  Object.assign(oldMark, { t: marks(updated)[0].t, note: text + '改后题注' });
  assert.deepEqual(updated.mcqMarks || updated.expMarks, prior.mcqMarks || prior.expMarks);
  await load();
  await center(gj ? '[data-gj-row="gj-mk-u02-b01-r02"]' : para);
  assert(await run(() => !!visible('.mn-bookmark').length));
  await deleteEntry(text + '改后书签');
  const tombstone = (await cloud(bank)).marginNotes[0];
  assert(tombstone.deleted && tombstone.body === '' && tombstone.id === free.id);
  await deleteEntry(text + '改后题注');
  await delay(750);
  const after = await cloud(bank);
  assert.equal((marks(after) || []).length, 0);
  if (zz) {
    const mk = after.mcqMarks['mcq-1-1'];
    assert.deepEqual(mk.flags, { 0: 'ok' });
    assert(mk.showExp && mk.unknown === '保留');
  }
  if (gj) {
    await size(390, 840);
    await settle();
    await click('.mn-recovery');
    assert.equal(await run(() => $('.mn-recovery').dataset.count), '1');
    await click('.mn-row[data-state=unresolved] .mn-delete');
    assert(await run(() => !!$('.mn-delete[data-confirm]')));
    await click('.mn-delete[data-confirm]');
    await until(() => !$('.mn-recovery') && $('.mn-drawer').hidden);
    await until(async () => !(await state('gongji')).notes['gj-mk-u02-b01'].some(n => n.id === 'orphan'));
    assert.deepEqual((await cloud(bank)).notes[key], after.notes[key].filter(n => n.id !== 'orphan'));
    await size(1440, 940);
    await settle();
    console.log('Chrome recovery: only unresolved notes listed, confirmed delete removed last launcher and preserved siblings.');
  }
  assert.deepEqual(errors, []);
  await freeNote(zz ? zzPara : gj ? gjPara : '.qz-exp', text + '重试草稿', bank);
  console.log('Chrome cloud ' + bank + ': guest merge, targeted legacy edits, reload, two-step deletes, tombstones, quota + HTTP retry.');
}

async function gradeBlank(input, answer, next) {
  await center(input);
  await run(s => $(s).focus({ preventScroll: true }), input);
  await send('Input.insertText', { text: answer });
  const y = await run(() => scrollY);
  await key('Enter');
  await delay(170);
  assert.deepEqual(await run(s => [scrollY, document.activeElement.matches(s)], next), [y, true], 'Enter ' + input);
}
async function drawSix(cell) {
  await click('.shell-draw-toggle');
  await center(cell);
  await delay(180);
  const [x, y, sy, paths] = await run(s => {
    const r = rect(s);
    return [r.x + 12, r.y + 6, scrollY, $$('.shell-draw-path').length];
  }, cell);
  for (let i = 0; i < 6; i++) {
    await mouse(x + 7 * i, y, 'mousePressed');
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + 7 * i + 2, y: y + 16, button: 'left', buttons: 1 });
    await mouse(x + 7 * i + 3, y + 18, 'mouseReleased');
    await delay(85);
    assert.deepEqual(await run(() => [scrollY, $$('.shell-draw-path').length]), [sy, paths + i + 1], 'pen stroke ' + (i + 1));
  }
  await click('.shell-draw-toggle');
}
async function stableBlanks() {
  await openGongji();
  const cell = '[data-gj-slot="gj-mk-u04-b03-r02:c1"]';
  await click('#gjGlobalEditBtn');
  await selectWords(cell + ' .gj-be-slot', '形式和状态');
  await until(() => !!$('.gj-be-chip'));
  const third = '[data-gj-slot="gj-mk-u04-b03-r03:c1"]';
  await selectWords(third + ' .gj-be-slot', '方向和道路');
  await until(() => $$('.gj-be-chip').length === 2);
  await click('#gjGlobalEditBtn');
  for (const w of [1440, 900]) {
    await size(w, 940);
    await center(cell);
    const pos = await position(cell);
    for (const btn of [cell + ' [data-gj-blank-peek]', cell + ' [data-gj-blank-reedit]',
      '#gjGlobalEditBtn', '#gjGlobalEditBtn']) {
      await click(btn);
      await delay(120);
      assert.deepEqual(await position(cell), pos, 'scroll ' + btn);
    }
    await drawSix('[data-gj-slot="gj-mk-u04-b03-r03:c0"]');
  }
  await gradeBlank(cell + ' [data-gj-blank-input]', '形式和状态', third + ' [data-gj-blank-input]');
  await go('/zhengzhi', '.mn-layer[data-layout]');
  await gradeBlank('input[data-blank-id="b-3"]', '十九大', 'input[data-blank-id="b-4"]');
  await size(1440, 940);
  console.log('Chrome blanks: 看, re-edit, edit mode, 6 strokes at each width, two Enter advances, scroll deltas 0px.');
}

async function headerAlignment() {
  const baseline = new Map();
  for (const id of ['gongji', 'zhengzhi', 'zhishiku', 'moni', 'chongci', 'cuoti', 'xingce']) {
    await size(1440, 900);
    await send('Page.navigate', { url: base + '/' + id });
    // Search mounts asynchronously, sometimes a few frames after the drawing toolbar.
    await until(id => location.pathname === '/' + id && document.readyState === 'complete' &&
      ['.auth-area .user-pill', '.shell-draw-toggle', '.shell-clock', '.bar-more', '[role=combobox]']
        .every(s => document.querySelector('header.module-bar ' + s)), id);
    for (const width of [1440, 1280, 1024, 860, 768, 390, 320]) {
      await size(width, 840);
      const [height, overflow, x] = await run(async () => {
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const header = document.querySelector('header.module-bar');
        const tools = ['.shell-clock', '.shell-draw-toggle', '.auth-area', innerWidth < 768 ? '.bar-more' : '[role=combobox]'];
        return [header.getBoundingClientRect().height, document.documentElement.scrollWidth > innerWidth ||
          header.scrollWidth > header.clientWidth, tools.map(s => header.querySelector(s).getBoundingClientRect().x)];
      });
      if (!baseline.has(width)) baseline.set(width, x);
      assert.deepEqual([height, overflow, x], [56, false, baseline.get(width)], id + ' @' + width);
    }
  }
  await size(1440, 940);
  console.log('Chrome headers: 7 modules × 7 widths, 56px high, 0px tool alignment delta, no overflow.');
}

async function offlinePolitics() {
  const url = pathToFileURL(join(root, 'public/modules/zhengzhi/index.html')).href;
  await send('Page.navigate', { url });
  await until(url => location.href === url && document.readyState === 'complete' &&
    !!document.querySelector('.mn-layer[data-layout]'), url);
  await run(studyPage);
  await settle();
  assert(await run(() => !!window.ZZMarginNotes &&
    getComputedStyle($('.mn-layer')).position === 'fixed' &&
    !![...document.scripts].find(s => s.src.endsWith('/margin-notes.js') && s.src.startsWith('file:'))));
  const online = JSON.parse(read('public/modules/zhengzhi/explanations/zhengzhi.json'));
  assert.deepEqual(await run(() => window.ZZ_ZHENGZHI_EXPLANATIONS_V1), online);
  await click('[data-mcq-toggle-exp="mcq-2-20"]');
  assert.equal(await run(() => $('[data-mcq-mark-target="mcq-2-20|exp"]').textContent),
    online.rows.find(row => row.id === 'mcq-2-20').body.replaceAll('**', ''));
  await annotate(zzPara, '改革开放', '离线政治');
  assert.equal((await localState('zhengzhi')).notes['u-1-b-0'][0].content, '离线政治');
  assert.deepEqual(errors, []);
  console.log('Chrome politics offline: 200 official explanations, file-relative scripts, CSS and guest persistence passed.');
}

const bookPage = '/zhishiku#k-4-1-06-02';
const bookSlot = 'k-4-1-06-02-b01';
const bookPara = '[data-ks-slot="' + bookSlot + '"]';
const bookRow = '[data-zsk-row="k-4-1-06-04-b02-r01"]';
const bookCell = '[data-ks-slot="k-4-1-06-04-b02-r01:c1"]';
const bookTable = '[data-zsk-block="k-4-1-06-04-b02"] table';
const bookItem = '[data-ks-slot="k-4-1-06-02-b02:i7"]';
const figure = '#fig-5-01';
async function openBook(path = bookPage) {
  await go(path, '.mn-layer[data-layout]');
  if (await run(() => !$('#zskSidebar').hidden)) await click('#zskToggleToc');
}
async function guestReference() {
  await openBook();
  const base = await geometry(bookPara, bookTable, bookItem);
  await annotate(bookPara, '按时', '游客专属词句');
  await annotate(bookCell, '《短歌行》', '表内长注' + longText);
  await annotate(bookItem, '《尔雅》', '分项长注' + longText);
  await freeNote(bookRow, '知识表格旁');
  await freeNote(bookItem, '知识分项旁');
  await freeNote(bookPara, '知识段落旁');
  assert.deepEqual(await geometry(bookPara, bookTable, bookItem), base);
  await checkEntries({ '游客专属词句': 1, '分项长注': 2, '表内长注': 1, '知识段落旁': 'book' });
  await checkNumber(bookItem, '分项长注', 2);
  await checkNumber(bookCell, '表内长注', 1);
  await cleanMargin('zhishiku');
  await openBook('/zhishiku?figure#fig-5-01');
  await center(figure);
  const before = await geometry(figure, figure + ' pre', figure + ' .zsk-chart');
  // Diagram characters are individually typeset in half/full-width spans.
  await run(() => {
    const code = $('#fig-5-01 code'), at = code.textContent.indexOf('天头');
    const range = new Range();
    range.setStart(code.childNodes[at].firstChild, 0);
    range.setEnd(code.childNodes[at+1].firstChild, 1);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    if (getSelection().toString() !== '天头') throw Error('diagram selection');
    code.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  await saveText('图内批注' + longText, 'clay');
  await freeNote(figure, '知识图旁');
  assert.deepEqual(await geometry(figure, figure + ' pre', figure + ' .zsk-chart'), before);
  assert(await run(() => visible('.mn-badge').some(b => b.title.endsWith('天头'))));
  const guest = await localState('zhishiku');
  assert.deepEqual(guest.marginNotes.map(n => n.target.part), ['row', 'item', 'paragraph', 'diagram']);
  await go('/zhishiku?readonly=1#k-4-1-06-02', bookPara);
  await selectWords(bookPara, '编年');
  await settle();
  assert(await run(() => !$('.mn-layer,.mn-plus,.ta-pop.show,.zsk-star')));
  console.log('Chrome reference: paragraph, compact table, item, diagram, no reflow, all bookmark targets + read-only.');
  return guest;
}


async function referenceAccount(guest) {
  const bank = 'zhishiku';
  // The reading account keeps its own quote annotations and ink. Only the
  // independent guest bookmarks travel across this boundary.
  const original = { id: 'edition1', t: 123, kind: 'note', start: 0, end: 2, q: '编年',
    note: '旧版批注', noteColor: 'ink', custom: { keep: true } };
  const missing = { ...original, id: 'orphan', q: '旧版', note: '待核对记录' };
  const state = { v: 1, marks: { [bookSlot]: [original, missing] } };
  assert(await run(async obj => (await fetch('/api/modules/zhishiku/state', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ state: obj })
  })).ok, state));
  await openBook();
  await until(async () => (await state('zhishiku')).marginNotes?.length === 4);
  const prior = await cloud(bank);
  assert.deepEqual(prior.marks, state.marks);
  assert.deepEqual(prior.marginNotes, guest.marginNotes);
  const local = await localState(bank);
  assert.deepEqual(local.marks, guest.marks);
  assert.deepEqual(local.marginNotes, []);
  const origin = await run(() => [scrollX, scrollY]);
  await openNotes();
  assert(await run(() => !!row('待核对记录')?.textContent.includes('待重新定位') && !row('游客专属词句')));
  await run(() => click(row('知识表格旁').querySelector('.mn-locate')));
  await settle();
  assert(await run(s => rect(s).top > 56 && rect(s).bottom < innerHeight, bookRow));
  assert.equal(await run(() => $('.ks-local-back').textContent), '← 返回原位');
  await click('.ks-local-back');
  assert.deepEqual(await run(() => [scrollX, scrollY]), origin);
  assert(await run(() => !$('.ks-local-return')));
  await annotate(bookPara, '按时', '知识长注' + longText);
  await annotate(bookPara, '按国', '知识朱红' + longText, 'clay');
  await center(bookPara);
  assert(await run(() => visible('.mn-card.mn-dense').length >= 2));
  await modesOnPage(bank, bookPara, '#zskToggleToc');
  const before = await geometry(bookPara, bookTable);
  await editEntry('旧版批注', '知识修改');
  await editEntry('知识段落旁', '知识修改书签');
  const changed = await cloud(bank);
  const [updated, orphan] = changed.marks[bookSlot];
  assert.deepEqual(updated, { ...original, t: updated.t, note: '知识修改' });
  assert(updated.t > original.t);
  assert.deepEqual(orphan, missing);
  const edited = changed.marginNotes.find(n => n.body === '知识修改书签');
  assert.deepEqual(edited, { ...guest.marginNotes[2], body: '知识修改书签', updatedAt: edited.updatedAt });
  assert.deepEqual(await geometry(bookPara, bookTable), before);
  await openBook('/zhishiku?reload#k-4-1-06-02');
  await center(bookPara);
  assert(await run(() => visible('.mn-bookmark').length > 0));
  await deleteEntry('知识修改书签');
  await deleteEntry('知识修改');
  await until(async () => !!(await state('zhishiku')).deleted?.edition1);
  const after = await cloud(bank);
  assert(after.marginNotes.some(n => n.id === edited.id && n.deleted && !n.body));
  assert.deepEqual(after.marks[bookSlot], changed.marks[bookSlot].slice(1));
  await freeNote(bookPara, '知识保稿重试', bank);
  await openBook('/zhishiku?chart#fig-5-01');
  await center(figure);
  assert(await run(() => !!visible('.mn-bookmark').length));
  await editEntry('知识图旁', '知识云端公文图');
  assert((await cloud(bank)).marginNotes.some(n => n.target.part === 'diagram' && n.body === '知识云端公文图'));
  assert.deepEqual(errors, []);
  console.log('Chrome reference cloud: guest bookmarks, private quote isolation, edit/delete, reload, quota and HTTP retry.');
}


// Independent browser accounts. All requests below go to the process with the disposable DATA_DIR.
async function lectureV2() {
  const page = '/gongji?section=zhengzhi', ready = '.mn-layer[data-layout]';
  const member = async username => {
    await send('Network.clearBrowserCookies');
    const status = await run(async username => {
      const password = 'isolated-test-account';
      const res = await fetch('/api/register', { method: 'POST', headers: {'Content-Type':'application/json'},
        body: JSON.stringify({username, password, confirmPassword:password, adminUsername:'jiabao', adminPassword:password}) });
      return res.status;
    }, username);
    assert.equal(status,201);
  };
  const uri = '/api/modules/gongji/';
  const readApi = path => run(async url => (await fetch(url)).json(), uri + path);
  const put = (path, data) => run(async (url, data) => {
    const res = await fetch(url,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    if (!res.ok) throw Error(url + ' ' + res.status);
    return res.json();
  },uri+path,data);
  await size(1440,940);
  await go(page,ready);
  // Seed a real legacy shared override directly in the disposable pre-v2 table.
  const oldPoemKey = 'gj-zz-u01-b05-r01:c0', word = '独坐池塘如虎踞';
  const legacyText = JSON.parse(read('public/data/gongji/migration-v1-v2.json')).sections.zhengzhi.slots[oldPoemKey][0];
  const from = legacyText.indexOf(word), to = from + word.length;
  const legacy = { disabled:{}, added:{ [oldPoemKey]:[{
    id:'gj-cb-' + oldPoemKey + '-' + from + '-' + to,start:from,end:to,answer:word,
  }] } };
  const {DatabaseSync} = await import('node:sqlite');
  const db = new DatabaseSync(join(temp,'db','study.db'));
  try {
    db.prepare('INSERT INTO module_blank_overrides(module_id,overrides_json,updated_at) VALUES(?,?,?)')
      .run('gongji',JSON.stringify(legacy),Date.now());
  } finally { db.close(); }
  const previous = await readApi('user-blanks');
  await click('[data-gj-version]');
  await click('[data-gj-legacy]');
  await until(() => $('.gj-version-dialog article button')?.textContent === '导入到我的自建空');
  assert.deepEqual(await readApi('user-blanks'), previous);
  await click('.gj-version-dialog article button');
  await until(async n => (await (await fetch('/api/modules/gongji/user-blanks')).json()).activeIds.length === n + 1,previous.activeIds.length);
  assert.deepEqual((await readApi('blank-overrides')).overrides,legacy);
  await click('.gj-version-dialog form button');
  console.log('Chrome owner-only legacy blanks, explicit private import, shared snapshot unchanged.');
  await run(() => { localStorage.removeItem('gongji_study_guest'); localStorage.removeItem('gongji_study_guest_blanks_v2'); });
  await member('原书验收甲');
  await go(page,ready);
  assert.deepEqual((await readApi('blank-overrides')).overrides.added,{});
  await click('[data-gj-version]');
  assert(!await run(() => !!$('[data-gj-legacy]')));
  await click('.gj-version-dialog form button');
  const mk = 'gj-zz-u01-b02-r03:c2';
  const mkEl = '[data-gj-slot="' + mk + '"]';
  const poem = 'gj-zz-u01-b05';
  const geometry = await run((mkEl,poem) => {
    const poetry = $('[data-gj-block="'+poem+'"] table');
    const lines = s => $$(s+' .gj-para-line').length;
    const parts = $(mkEl).querySelectorAll('.gj-para-line');
    const gap = rect(parts[1]).top - rect(parts[0]).bottom;
    const selector = '[data-gj-practice="gj-zz-u01:mcq"]';
    return { lines: [lines(mkEl),lines(mkEl.replace('r03','r04'))], gap,
      poems: poetry.tBodies[0].rows.length, ratio:rect(poetry.rows[0].cells[0]).width / rect(poetry).width,
      noPreset: !visible('.gj-stat-pill').some(el => el.textContent.includes('挖空')) &&
        !/0\s*\/\s*0\b|NaN/.test(document.body.innerText) && !$('[data-gj-unit-grade-blanks],[data-gj-blank-input]'),
      folded: !$('.gj-pk-card,.gj-mcq-card') && $$('.gj-practice [aria-expanded=false]').length === 2 &&
        $(selector+' .gj-redo').disabled && $(selector+' .gj-sub-title').disabled,
    };
  },mkEl,poem);
  assert.deepEqual(geometry.lines,[8,6]);
  assert(geometry.gap >= 5 && geometry.gap <= 7 && geometry.noPreset && geometry.folded,JSON.stringify(geometry));
  assert.equal(geometry.poems,22);
  assert(Math.abs(geometry.ratio-.617767)<.002);
  await click('[data-gj-unit-toggle="gj-zz-u03"]');
  assert(await run(() => {
    const ten = $('[data-gj-block="gj-zz-u03-b100"]');
    const flow = ten.closest('.gj-blocks').nextElementSibling;
    const row = flow.querySelector('tbody tr:last-child');
    return flow.querySelector('.gj-heading').textContent === '（二）关键表述' &&
      flow.querySelectorAll('tbody tr').length === 10 && row.querySelectorAll('.gj-para-line').length === 4 &&
      row.textContent.includes('全球治理倡议:2025年9月1日') && !$('[data-gj-block$="-b91"]');
  }));
  console.log('Chrome PDF rows: P27–28 8 + 6, gap',geometry.gap,'P28–29 22 rows, left',geometry.ratio,'P31 10 rows and four initiatives.');

  // The same 14 records as the pure migration proof, written through the v1 HTTP contract.
  const raw = JSON.parse(read('public/data/gongji/zhengzhi.json'));
  const original = raw.units[0].blocks.find(b => b.id === 'gj-zz-u01-b02').rows[2].cells[2].text;
  const edited = original.replace('人民战争思想','人民战争思想（📌课堂补记）');
  const oldPoem = poem + '-r01:c0';
  const oldText = JSON.parse(read('public/data/gongji/migration-v1-v2.json')).sections.zhengzhi.slots[oldPoem][0];
  const pick = (s,q) => ({ q, start:s.indexOf(q), end:s.indexOf(q)+q.length });
  const note = (slotKey,id,s,q) => ({id,slotKey,text:id+' 手账',quote:q,anchorText:q,anchorScope:'cell',...pick(s,q)});
  const preset = 'gj-zz-u01-b02-k01';
  const frog = '独坐池塘如虎踞', {start,end} = pick(oldText,frog);
  const id = 'gj-cb-' + oldPoem + '-' + start + '-' + end;
  const prior = { textEdits:{[mk]:{text:edited, updatedAt:59}},
    hl:{[mk]:['科学解释实事求是','论持久战','三大法宝','新民主主义论'].map((q,c)=>({...pick(edited,q),c,t:90+c}))},
    notes:{'gj-zz-u01-b02':[note(mk,'n6',edited,'科学解释实事求是')],[poem]:[note(oldPoem,'n12',oldText,'埋骨何须桑梓地')]},
    marginNotes:[{v:1,id:'m12',body:'原行旁批',createdAt:61,updatedAt:62,
      target:{kind:'margin',blockId:poem,rowId:poem+'-r01',part:'row',fraction:.6}}],
    drawings:{'b:gj-zz-u01-b02':[{points:[[1,2],[4,8]],color:'#f80'}]},
    blanks:{[preset]:{graded:true,ok:true},[id]:{graded:true,ok:true,value:frog}},
    pk:{'gj-zz-pk01':{mode:'graded',status:'ok'}},
    userBlanks:{disabled:{[preset]:true},added:{[oldPoem]:[{id,answer:frog,start,end}]}},
  };
  await put('state',{state:prior});
  await go(page,ready);
  const ensureOpen = async () => {
    await run(() => $('[data-gj-unit-toggle="gj-zz-u01"][aria-expanded=false]')?.click());
    await settle();
  };
  await ensureOpen();
  assert(await run(s => !$(s).textContent.includes('课堂补记') && $('[data-gj-version]').innerText.includes('跟课正本'),mkEl));
  await click('[data-gj-history]');
  assert(await run(() => {
    const d = $('.gj-version-dialog');
    return d.querySelectorAll('details details').length === 14 && ['n6','n12','画笔快照','旧空作答'].every(s=>d.textContent.includes(s));
  }));
  await click('.gj-version-dialog form button');
  await click('[data-gj-version]');
  assert(await run(() => $('.gj-version-dialog').textContent.includes('课堂补记')));
  await click('[data-gj-view=personal]');
  assert(await run(s => $(s).textContent.includes('课堂补记'),mkEl));
  await click('[data-gj-version]');
  await click('.gj-version-dialog details summary');
  await click('[data-gj-adopt]:not([data-old])');
  assert(!await run(s => $(s).textContent.includes('课堂补记'),mkEl));
  await click('[data-gj-version-undo]');
  assert(await run(s => $(s).textContent.includes('课堂补记'),mkEl));
  await click('[data-gj-view=official]');
  await until(async () => (await state('gongji')).lectureView === 'official' &&
    (await (await fetch('/api/modules/gongji/user-blanks')).json()).activeIds.length === 1);
  const migrated = await cloud('gongji');
  assert.deepEqual((await readApi('state?version=1')).state,prior);
  assert.equal(migrated.hl[mk].length,4);
  assert.equal(migrated.notes[poem][0].id,'n12');
  assert.equal(migrated.notes['gj-zz-u01-b02'][0].id,'n6');
  assert.equal(migrated.personalEdits[mk].text,edited);
  assert(!migrated.blanks[preset]);
  console.log('Chrome v1 archive identical, 14/14 accounted for, four highlights, two quotes, official/personal/adopt/undo passed.');

  await click('#gjGlobalEditBtn');
  const make = async (slot,text) => {
    const s = '[data-gj-be-slot="' + slot + '"]';
    await selectWords(s,text);
    await until(s => !!$(s+' .gj-be-chip'),s);
  };
  // Advance each independent revision from a competing client before the next browser write.
  const config = await readApi('user-blanks');
  const foreign = 'gj-zz-u01-b101';
  const extra = {id:'gj-cb-07337493-c168-44eb-9294-7c857a260fea',start:0,end:4,answer:'群众路线'};
  await put('user-blanks',{ownerId:config.ownerId,revision:config.revision,contentVersion:2,added:{...config.added,[foreign]:[extra]}});
  await make('gj-zz-u01-b100','实事求是');
  await until(async () => (await (await fetch('/api/modules/gongji/user-blanks')).json()).activeIds.length === 3);
  await make('gj-zz-u01-b02-r100:c0','阶段');
  await make('gj-zz-u01-h02:heading','形成阶段');
  await make('gj-zz-u01-b103:kind','口诀');
  await make('gj-zz-u01-b103:title','口诀');
  await make('gj-zz-u01-b103:text','三大法宝');
  await make('gj-zz-u01:title','毛泽东');
  await make('gj-zz-u01:partTitle','政治理论');
  const cross = () => run(s => {
    const lines = $$(s+' .gj-para-line');
    const a = lines[0].firstChild, b = lines[1].firstChild, r = new Range();
    r.setStart(a,a.length-6); r.setEnd(b,6);
    getSelection().removeAllRanges();
    getSelection().addRange(r);
    a.parentElement.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
  },mkEl);
  await cross();
  await until(s => $$(s+' .gj-be-chip').length === 2,mkEl);
  await click('[data-gj-undo-blanks]');
  assert.equal(await run(s => $$(s+' .gj-be-chip').length,mkEl),0);
  await cross();
  await until(s => $$(s+' .gj-be-chip').length === 2,mkEl);
  const chip = '[data-gj-slot="gj-zz-u01-b103:kind"] .gj-be-chip';
  await run(s => $(s).focus(),chip);
  await key('Enter');
  await until(s => !$(s),chip);
  await click('[data-gj-undo-blanks]');
  await click('#gjGlobalEditBtn');
  assert(await run(() => !$('button input') && !!$('[data-gj-unit-grade-blanks]')));
  await until(async () => (await (await fetch('/api/modules/gongji/user-blanks')).json()).activeIds.length === 12);
  const stored = await readApi('user-blanks');
  assert.equal(stored.added[mk].length,2);
  assert.deepEqual(stored.added[foreign],[extra]);
  assert.equal(new Set(stored.activeIds).size,12);
  await go(page,ready);
  await ensureOpen();
  assert.equal(await run(() => $$('[data-gj-blank-wrap]').length),12);
  await click('#gjGlobalEditBtn');
  await run(() => {
    const before = window.confirm;
    try {
      window.confirm = message => message.includes('12 个自建空');
      click('[data-gj-unit-reset-overrides="gj-zz-u01"]');
    } finally { window.confirm = before; }
  });
  await until(async () => !(await (await fetch('/api/modules/gongji/user-blanks')).json()).activeIds.length);
  assert(await run(() => !$('.gj-be-chip,[data-gj-unit-grade-blanks],[data-gj-unit-reset-overrides]')));
  const afterClear = await cloud('gongji');
  await click('[data-gj-undo-blanks]');
  assert(await run(() => !!$('[data-gj-unit-grade-blanks]') && $$('.gj-be-chip').length === 12));
  await click('#gjGlobalEditBtn');
  await until(async () => (await (await fetch('/api/modules/gongji/user-blanks')).json()).activeIds.length === 12);
  assert.deepEqual(await cloud('gongji'),afterClear);
  assert.deepEqual((await readApi('user-blanks')).added,stored.added);
  const base = await readApi('state');
  await put('state',{ownerId:base.ownerId,revision:base.revision,state:{...base.state,pk:{...base.state.pk,
    'gj-fl-pk101':{mode:'graded',status:'ok'}}}});
  await click(mkEl+' [data-gj-blank-peek]');
  await until(async id => (await state('gongji')).blanks[id]?.revealed,stored.added[mk][0].id);
  assert.equal((await cloud('gongji')).pk['gj-fl-pk101'].status,'ok');
  assert.deepEqual((await readApi('user-blanks')).added,stored.added);
  await lecturePractice();
  await member('原书验收乙');
  await go(page,ready);
  assert.deepEqual((await readApi('user-blanks')).added,{});
  assert(await run(() => !$('[data-gj-blank-wrap],[data-gj-history],[data-gj-unit-grade-blanks]') && !document.body.innerText.includes('0/0')));
  await lectureCounts();
  console.log('Chrome 12 private blanks, LF atomic split/undo, title/header/tip/paragraph, reload, two real 409 retries and two accounts passed.');
}

async function lecturePractice() {
  const pk = 'gj-mk-pk01', q = 'gj-q-bs-056';
  const toggle = (kind, action = 'toggle', unit = 'gj-mk-u01') =>
    '[data-gj-practice-' + action + '="' + unit + ':' + kind + '"]';
  const user = '/api/modules/gongji/user-blanks';
  const beforeBlanks = await run(async u => (await fetch(u)).json(), user);
  const count = () => writes.filter(url => url === '/api/modules/gongji/state').length;
  await go(gjPath, toggle('pk'));
  await click(toggle('pk'));
  await click('[data-gj-pk-judge-ok="' + pk + '"]');
  await click(toggle('pk'));
  await click(toggle('mcq'));
  await click('[data-gj-mcq-opt="' + q + '|C"]');
  await until(async (pk,q) => {
    const a = await state('gongji');
    return a.pk[pk]?.mode === 'graded' && a.mcqs[q]?.picked === 'C';
  },pk,q);
  await run(async q => {
    const url = '/api/modules/gongji/state';
    const {ownerId,revision,state:s} = await (await fetch(url)).json();
    s.mcqEdits[q] = { answer:'C', explanation:'我的解析', updatedAt:77 };
    s.mcqMarks[q + ':stem'] = [{start:0,end:2,color:'red'}];
    s.stmtFlags = {[q]:{a:true}};
    s.marginNotes.push({v:1,id:'redo-1',body:'保留我的批注',createdAt:90,updatedAt:91,
      target:{kind:'margin',blockId:q,part:'card',fraction:.5}});
    s.drawings['b:gj-zz-u01-b02'] = [{points:[[1,2],[4,8]],color:'#f80'}];
    s.mcqs['gj-q-bs-079'] = {picked:'A',ok:false};
    const res = await fetch(url,{method:'PUT',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({ownerId,revision,state:s})});
    if (!res.ok) throw Error(res.status);
  },q);
  await go(gjPath,toggle('pk'));
  const prior = await cloud('gongji');
  for (const field of ['blanks','pk','mcqs','mcqEdits','mcqMarks','stmtFlags','notes','hl','marginNotes','drawings','personalEdits']) {
    assert(Object.keys(prior[field]).length,field);
  }
  const peek = '[data-gj-mcq-peek="gj-q-bs-059"]';
  assert(await run((reset,pk) => {
    const save = Storage.prototype.setItem;
    const key = Object.keys(localStorage).find(k => /^gongji_study_user_\d+$/.test(k) && JSON.parse(localStorage[k]).pk?.[pk]);
    const before = localStorage[key];
    try {
      Storage.prototype.setItem = function (name,value) {
        if (name === key + '_pending') throw new DOMException('quota','QuotaExceededError');
        save.call(this,name,value);
      };
      click(reset);
      return !!before && before === localStorage[key] && !$(reset).disabled && !$('.gj-practice [aria-expanded=true]');
    } finally { Storage.prototype.setItem = save; }
  },toggle('pk','reset'),pk));
  assert.deepEqual(await cloud('gongji'),prior);
  for (const [kind,field,id] of [['pk','pk',pk],['mcq','mcqs',q]]) {
    if (kind === 'mcq') {
      await click(toggle(kind));
      await click(peek);
      await click(toggle(kind));
    }
    await center(toggle(kind));
    const [y] = await position(toggle(kind)), n = count();
    await click(toggle(kind,'reset'));
    await until(async (field,id) => !(await state('gongji'))[field][id],field,id);
    const expected = structuredClone(prior);
    delete expected[field][id];
    assert.deepEqual(await cloud('gongji'),expected);
    assert.equal(count()-n,1);
    assert.equal((await position(toggle(kind)))[0],y);
    assert(await run(s => $(s).ariaExpanded === 'true',toggle(kind)));
    assert(await run(s => $(s).disabled,toggle(kind,'reset')));
    if (kind === 'mcq') {
      assert.equal(await run(s => $(s).textContent,peek),'看解析');
      await click('[data-gj-view="quiz"]');
      assert(await run(q => !$('[data-gj-mcq-opt="' + q + '|C"].is-locked'),q));
      await click('[data-gj-view="unit"]');
    }
    await click(toggle(kind,'undo'));
    await until(async (field,id) => !!(await state('gongji'))[field][id],field,id);
    assert.deepEqual(await cloud('gongji'),prior);
    if (kind === 'mcq') assert.equal(await run(s => $(s).textContent,peek),'收起解析');
    await click(toggle(kind));
  }
  assert.deepEqual(await run(async u => (await fetch(u)).json(),user),beforeBlanks);
  await click('[data-gj-section="jingji"]');
  const jj = action => toggle('mcq',action,'gj-jj-u01');
  await click(jj());
  const draft = '[data-gj-mcq-opt="gj-q-bs-312|A"]';
  await click(draft);
  await click(jj('reset'));
  assert.equal(await run(s => $(s).ariaChecked,draft),'false');
  await click(jj('undo'));
  assert.equal(await run(s => $(s).ariaChecked,draft),'true');
  console.log('Chrome folded redo, one PUT per score reset, exact protected state and user-blanks preserved, 0px drift, peek, quiz view, draft and undo passed.');
}

async function lectureCounts() {
  const totals = [0,0,0,0,0,0,0,0,0];
  for (const sec of JSON.parse(read('public/data/gongji/manifest.json')).sections) {
    await click('[data-gj-section="' + sec.id + '"]');
    await click('#gjExpandAllUnits');
    const counts = await run(() => {
      const locked = $$('.gj-sub-mcq .gj-sub-title:disabled');
      if (locked.some(el=>!el.closest('.gj-sub-head').querySelector('.gj-redo').disabled) ||
          $('.gj-practice [aria-expanded=true],.gj-practice-content:not([hidden]),.gj-original-note a,button input')) {
        throw Error('practice panels or notes');
      }
      const n = s => $$(s).length;
      const snapshot = [n('.gj-practice'),locked.length,n('table.gj-table'),n('.gj-table thead'),
        n('.gj-table tr'),n('.gj-table [data-gj-nl-before]'),n('.gj-original-note')];
      for (const btn of $$('.gj-sub-pk [data-gj-practice-toggle]')) btn.click();
      return [...snapshot,n('[data-gj-pk-card]'),n('.gj-extension')];
    });
    counts.forEach((v,i) => totals[i] += v);
  }
  assert.deepEqual(totals,[114,6,104,75,952,237,2,829,34]);
  console.log('Chrome 57 units, 114 folded panels, six empty sets, 104 tables (29 headerless), 952 rows, 237 LF, two marginalia and 829 pits (34 extended).');
}

// Reuse the isolated browser and SQLite harness for the marks integration suite.
export async function withStudyChrome(check) {
  temp = mkdtempSync(join(tmpdir(), 'mn-check-'));
  try {
    await start();
    if (check) {
      await startStudy();
      await check({ send, run, go: (p,s) => go(p,s,false), size, until, settle, click, center, signIn, point, key, openGongji, cloud, writes, base });
      assert.deepEqual(errors, []);
      return;
    }
    await widths();
    await cards();
    await preview();
    await drawer();
    await createNote();
    await dynamicContent();
    await clippingAndTeardown();
    await startStudy();
    await size(1440, 940);
    await guestBooks();
    await guestSimulation();
    const reference = await guestReference();
    const guests = {};
    for (const bank of ['gongji', 'zhengzhi', 'moni']) guests[bank] = await seedLegacy(bank);
    await signIn();
    await referenceAccount(reference);
    for (const bank of Object.keys(guests)) await cloudNotes(bank, guests[bank]);
    await simulateAnswers();
    await stableBlanks();
    await headerAlignment();
    await lectureV2();
    await offlinePolitics();
    assert.deepEqual(errors, []);
    console.log('Chrome hosts: 0 console errors, 0 page exceptions.');
  } finally {
    ws?.close();
    if (chrome?.exitCode === null) {
      const exited = once(chrome, 'exit');
      chrome.kill();
      await exited;
    }
    if (appServer?.exitCode === null) {
      const exited = once(appServer, 'exit');
      appServer.kill();
      await exited;
    }
    app.close();
    rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 });
  }
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await withStudyChrome();
