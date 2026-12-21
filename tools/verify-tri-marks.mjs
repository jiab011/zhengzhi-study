#!/usr/bin/env node
// Real module UIs, actual SQLite/Cookie permissions and the stock drawing layer. No live hosts.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import Tri from '../public/assets/js/core/tri-marks.js';
import { withStudyChrome } from './verify-margin-notes.mjs';

const data = path => JSON.parse(readFileSync(resolve(import.meta.dirname, '../public/data', path + '.json'), 'utf8'));
const lecture = data('gongji/manifest').sections.map(s => data('gongji/' + s.id));
const chapters = data('zhengzhi/zhengzhi').parts.flatMap(p => p.chapters).flatMap(c => c.units);
for (const [book, units, questions, pits, count] of [
  ['gongji', lecture.flatMap(d => d.units), lecture.flatMap(d => d.mcqs), 829, 15],
  ['zhengzhi', chapters, chapters.flatMap(u => u.mcqs), 519, 140]
]) {
  const groups = units.flatMap(u => u.paikengGroups);
  assert.equal(groups.flatMap(g => g.items).length, pits);
  assert.equal(questions.filter(q => q.statements?.length).length, count);
  assert(questions.every(q => Tri.row({}, q.id, 'A', 'answer').includes('data-tri-tools')));
  for (const u of units) u.paikengGroups.forEach((g, gi) => g.items.forEach((it, i) => {
    assert(Tri.self({}, book === 'gongji' ? it.id : u.id + '-pk-' + gi + '-' + i).includes('自评'));
  }));
}

const example = 'moni.BS01.25';
const one = value => ({ optMarks: { [example]: { A: value } } });
const empty = { optMarks: {} };
const before = one('x');
const patch = Tri.diff(before, empty);
const otherTab = one('x');
otherTab.optMarks[example].B = 'v';
assert(Tri.apply(otherTab, patch, 'moni'));
assert.deepEqual(otherTab.optMarks[example], { B: 'v' });
assert(Tri.apply(otherTab, patch, 'moni'));
const conflict = one('?');
assert(!Tri.apply(conflict, patch, 'moni'));
assert.deepEqual(conflict, one('?'));
assert.deepEqual([false, true, 'ok', 'no', 'err', '?'].map(Tri.flag), ['x','v','v','x','x','?']);
const poison = JSON.parse('{"optMarks":{"constructor":{"B":"?"},"__proto__":{"A":"v"},"a:prototype":{"C":"v"},"ok":{"A":"x","E":"?","B":"×"}}}');
assert.deepEqual(Tri.snapshot(poison, 'moni'), { optMarks: { ok: { A: 'x' } } });
const many = (n, prefix, v) => Object.fromEntries(Array.from({ length: n }, (_, i) => [prefix + i, v]));
assert(!Tri.within({ optMarks: many(4097, 'q', { A: '?' }) }));
assert(!Tri.within({ optMarks: {}, pkMarks: many(2049, 'p', 'v') }));
assert(!Tri.within({ optMarks: many(2600, 'a'.repeat(100), { A: '?' }) }));
// If the first send was interrupted, a subsequent cancellation survives either outcome.
for (const delivered of [true, false]) {
  const account = Tri.journal('moni', 1, empty, null, true);
  account.send(before);
  const disk = account.cache(empty);
  const remote = structuredClone(delivered ? before : empty);
  const reopened = Tri.journal('moni', 1, remote, disk, true);
  assert.deepEqual(remote, empty);
  assert.equal(reopened.changed, delivered);
}
console.log('PASS 1348 self-evaluations, 155 statement questions, sparse marks, old flags, limits and interrupted saves');

const option = (id, key = 'A', mark = '?') => '[data-tri-id="' + id + '"][data-tri-key="' + key + '"] [data-tri="' + mark + '"]';
const article = id => 'article[data-qz-qid="' + id + '"]';
const gj = 'gj-q-bs-056', pit = 'gj-mk-pk01', politics = 'mcq-1-1', multi = 'gj-q-bs-312';

await withStudyChrome(async ({ send, run, go, until, size, click, center, signIn, point, key, openGongji, cloud, settle, base }) => {
  const exists = s => until(sel => !!$(sel), s);
  const pressed = (s, expected = true) => run(s => $(s)?.getAttribute('aria-pressed'), s)
    .then(v => assert.equal(v, String(expected), s));
  const saved = (bank, id, k, val) => until(async (bank,id,k,v) =>
    ((await state(bank)).optMarks?.[id]?.[k] || null) === v, bank, id, k, val);
  const tab = text => run(t => $$('.qz-tab').find(el => el.textContent.includes(t)).click(), text);
  const dimensions = async (id, width) => {
    await size(width, 850);
    await settle();
    const metrics = await run(id => {
      const row = $('[data-tri-id="' + id + '"][data-tri-key="A"]').closest('[data-tri-row]');
      const rows = [...row.parentElement.querySelectorAll('[data-tri-row]')];
      return [rows.map(r => r.dataset.triRow).join(''), rows.every((r,i) => {
        const t = r.querySelector('[data-tri-tools]');
        return rect(r).width === rect(row).width && rect(r).x === rect(row).x && t.children.length === 3 &&
          (!i || rect(rows[i-1]).bottom <= rect(r).top) && r.scrollWidth <= r.clientWidth + 1 &&
          (rect(t).left >= rect(r.firstElementChild).right || rect(t).top >= rect(r.firstElementChild).bottom);
      }), document.documentElement.scrollWidth <= innerWidth, !!$('button [data-tri],label [data-tri],[role=button] [data-tri]')];
    }, id);
    assert.deepEqual(metrics, ['ABCD', true, true, false], id + ' @' + width);
  };
  const layout = async id => {
    for (const width of [320, 360, 640, 720, 960, 1100, 1280, 1440]) await dimensions(id, width);
  };
  // All three controls work twice. A cancelled click may never reach the enclosing card,
  // change selection or trigger a geometry update. Check identity, not only innerHTML.
  const cycle = async (selector, end = '?') => {
    await center(selector);
    const result = await run(async (s, end) => {
      const group = $(s).parentElement;
      const parent = group.parentElement;
      const r = rect(parent);
      const y = scrollY;
      let escaped = 0;
      const count = () => escaped++;
      parent.addEventListener('click', count);
      const answer = () => [...parent.querySelectorAll('input,[data-qz-opt],[data-mcq-id],[data-gj-mcq-opt]')]
        .map(el => [el.checked, el.className, el.ariaPressed, el.ariaChecked]);
      const initial = JSON.stringify(answer());
      for (const button of group.children) {
        button.click();
        if (group.querySelectorAll('[aria-pressed=true]').length !== 1 || button.ariaPressed !== 'true') return 'toggle';
      }
      group.lastElementChild.click();
      if (group.querySelector('[aria-pressed=true]')) return 'cancel';
      group.querySelector('[data-tri="' + end + '"]').click();
      await frames();
      parent.removeEventListener('click', count);
      return [escaped, JSON.stringify(answer()) === initial, group.isConnected, $(s).parentElement === group,
        scrollY - y, rect(parent).y - r.y, rect(parent).height - r.height, rect(parent).width - r.width];
    }, selector, end);
    assert.deepEqual(result, [0, true, true, true, 0, 0, 0, 0], selector);
  };
  const stroke = async (s, length) => {
    await center(s);
    await delay(150);
    const [x, y, sy, count] = await run(s => {
      const r = rect(s);
      return [Math.floor(r.x + r.width / 2), Math.floor(r.y + r.height / 2), scrollY, $$('.shell-draw-path').length];
    }, s);
    for (const type of ['mousePressed', 'mouseMoved', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, x: type === 'mousePressed' ? x : x + length,
        y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    }
    await settle();
    assert.deepEqual(await run(() => [scrollY, $$('.shell-draw-path').length]), [sy, count + Number(length >= 5)], s + ' ' + length);
  };

  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await openGongji();
  await cycle(option(gj));
  await cycle(option(pit, ''), 'v');
  for (const type of ['mcq', 'pk']) assert(await run(type => $('[data-gj-practice-reset="gj-mk-u01:' + type + '"]').disabled, type));
  await signIn();
  await openGongji();
  await saved('gongji', gj, 'A', '?');
  assert.equal((await cloud('gongji')).pkMarks[pit], 'v');
  await layout(gj);
  // Another tab adds C while this page removes the last locally visible letter A.
  const external = async (bank, id) => run(async (bank, id) => {
    const path = '/api/modules/' + bank + '/state';
    const payload = await (await fetch(path)).json();
    const state = payload.state;
    if (bank === 'gongji') state.optMarks[id].C = 'v';
    else state.hl.external = { stem: [[0,2]] };
    return (await fetch(path, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, state }) })).status;
  }, bank, id);
  const remembered = option(gj);
  await run(s => { window.keptBtn = $(s); }, remembered);
  assert.equal(await external('gongji', gj), 200);
  await click(remembered);
  await saved('gongji', gj, 'A', null);
  await pressed(option(gj,'C','v'));
  assert(await run(s => keptBtn === $(s), remembered), 'mark-only 409 replaces the card');
  await click(remembered);
  await click('[data-gj-mcq-opt="' + gj + '|C"]');
  await cycle(option(gj,'B'), 'x');
  await click('[data-gj-mcq-reset="' + gj + '"]');
  await pressed(option(gj,'B','x'));
  await click('[data-gj-mcq-opt="' + gj + '|C"]');
  await click('[data-gj-pk-judge-ok="' + pit + '"]');
  await click('[data-gj-pk-reset="' + pit + '"]');
  await pressed(option(pit,'','v'));
  await click('[data-gj-pk-judge-ok="' + pit + '"]');
  for (const type of ['mcq','pk']) await click('[data-gj-practice-reset="gj-mk-u01:' + type + '"]');
  await pressed(option(gj));
  await pressed(option(pit,'','v'));
  await click('[data-gj-section="jingji"]');
  await exists('[data-gj-practice-toggle="gj-jj-u01:mcq"]');
  await click('[data-gj-practice-toggle="gj-jj-u01:mcq"]');
  await cycle(option(multi));
  await click('[data-gj-mcq-opt="' + multi + '|A"]');
  await click('[data-gj-mcq-submit="' + multi + '"]');
  await pressed(option(multi));
  await click('[data-gj-section="zhengzhi"]');
  await exists('[data-gj-unit-toggle="gj-zz-u03"]');
  await run(() => $('[data-gj-unit-toggle="gj-zz-u03"][aria-expanded=false]')?.click());
  await exists('[data-gj-practice-toggle="gj-zz-u06:mcq"]');
  await click('[data-gj-practice-toggle="gj-zz-u06:mcq"]');
  const gStmt = option('gj-q-bs-117', '0');
  await cycle(gStmt);
  await click('[data-gj-mcq-opt="gj-q-bs-117|A"]');
  await click('[data-gj-practice-reset="gj-zz-u06:mcq"]');
  await pressed(gStmt);
  await until(async () => (await state('gongji')).stmtFlags?.['gj-q-bs-117']?.[0] === '?');
  console.log('PASS gongji guest-only import, marks alone leave reset disabled, both unit resets, single/multi/statement and self-evaluation');

  await go('/zhengzhi','.mcq-card');
  await click('#btnToggleToc');
  await layout(politics);
  const p = 'u-1-pk-0-0';
  await cycle(option(p, ''), 'x');
  await click('[data-pk-judge-ok="' + p + '"]');
  await click('[data-pk-reset="' + p + '"]');
  await pressed(option(p, '', 'x'));
  await click('[data-pk-judge-ok="' + p + '"]');
  await click('[data-unit-reset-pk="u-1"]');
  await pressed(option(p, '', 'x'));
  assert.deepEqual(await run(() => [$$('.mcq-statements').length, $$('.stmt-flag-btn').length, $$('.tri-pit').length]), [140, 0, 519]);
  await cycle(option(politics, '0'), 'x');
  const elim = () => run(() => $$('[data-mcq-card="mcq-1-1"] [data-auto]').map(el => el.dataset.triRow));
  const struck = () => run(() => getComputedStyle($('[data-mcq-id="mcq-1-1"][data-opt="A"] .mcq-markable')).textDecorationLine);
  assert.deepEqual(await elim(), ['A','B']);
  assert.equal(await struck(), 'line-through');
  for (const mark of ['?', 'v']) {
    await click(option(politics, 'A', mark));
    assert.equal(await struck(), 'none');
    await click(option(politics, 'A', mark));
    assert.equal(await struck(), 'line-through');
  }
  await click(option(politics, '0'));
  assert.deepEqual(await elim(), []);
  await click(option(politics, '1', 'v'));
  await cycle(option(politics), 'x');
  await click('[data-mcq-id="mcq-1-1"][data-opt="B"]');
  assert.equal(await struck(), 'none');
  await cycle(option(politics, 'C'), 'v');
  await click('[data-mcq-reset="mcq-1-1"]');
  await pressed(option(politics,'0'));
  await click('[data-mcq-id="mcq-1-1"][data-opt="B"]');
  await click('[data-unit-reset-mcq="u-1"]');
  await saved('zhengzhi', politics, 'C', 'v');
  await until(async () => !(await state('zhengzhi')).mcqs['mcq-1-1']);
  const savedZZ = await cloud('zhengzhi');
  assert.equal(savedZZ.pkMarks[p], 'x');
  assert.deepEqual(savedZZ.mcqMarks[politics].flags, { 0: '?', 1: 'ok' });
  await go('/zhengzhi','.auth-area .user-pill');
  await pressed(option(politics,'0'));
  await pressed(option(politics,'A','x'));
  await pressed(option(p,'','x'));
  console.log('PASS politics 140 combinations, auto-exclusion, manual overrides, both lesson resets and cloud flags');

  await go('/moni','.qz-q');
  await layout(example);
  // A native keyboard activation stays in its group and never selects an answer.
  await run(s => $(s).focus({ preventScroll: true }), option(example,'C'));
  await key('ArrowRight');
  await key('Enter');
  await pressed(option(example,'C','x'));
  await key('Enter');
  await pressed(option(example,'C','x'),false);
  // Quota failure must roll back only this change; no status or answer side effects.
  assert(await run(s => {
    const write = Storage.prototype.setItem;
    try {
      Storage.prototype.setItem = () => { throw new DOMException('quota','QuotaExceededError'); };
      $(s).click();
      return $(s).ariaPressed === 'false' && !$('.qz-opt.is-selected');
    } finally { Storage.prototype.setItem = write; }
  }, option(example)));
  await cycle(option(example));
  await click('.shell-draw-toggle');
  await stroke(option(example, 'B', 'v'), 4.9);
  await pressed(option(example,'B','v'));
  await stroke(option(example, 'B', 'x'), 5);
  await stroke(option(example, 'B', 'x'), 5.1);
  await pressed(option(example,'B','v'));
  assert(!await run(() => !!$('.qz-opt.is-selected')));
  await click('.shell-draw-toggle');
  const ink = await run(() => JSON.parse(localStorage.getItem('zz.shell.draw.v1')));
  assert.match(JSON.stringify(ink), /"anchor":"B"/);
  await click(article(example) + ' [data-qz-opt="C"]');
  await cycle(option(example, 'D'), 'x');
  await click(article(example) + ' [data-qz-act="redo"]');
  await pressed(option(example, 'D','x'));
  await saved('moni', example, 'D','x');
  await tab('数量关系');
  for (const q of data('moni/shuliang').questions.filter(q => q.optionImages)) {
    await exists(article(q.id));
    assert.deepEqual(await run(s => [$$(s + ' .qz-opt-text').map(n => n.innerText),
      $$(s + ' .qz-opt-img,' + s + ' [data-qz-opt-zoom]').length], article(q.id)), [q.options,0]);
  }
  await go('/moni','.qz-q');
  await pressed(option(example, 'D', 'x'));
  assert.equal(await external('moni'), 200);
  await click(option(example,'D','x'));
  await saved('moni', example, 'D', null);
  assert.deepEqual((await cloud('moni')).hl.external, { stem: [[0,2]] }, 'another tab lost its highlighter');
  // Simulate a connection failure until reload. No data from the guest or an earlier
  // full snapshot may resurrect the removed B.
  await run(() => {
    const request = window.fetch;
    window.fetch = (url, init) => init?.method === 'PUT' && String(url).includes('/moni/state')
      ? Promise.reject(Error('test offline')) : request(url, init);
  });
  await click(option(example,'B','v'));
  await delay(650);
  assert.equal((await cloud('moni')).optMarks[example].B, 'v');
  await go('/moni','.qz-q');
  await pressed(option(example, 'B', 'v'), false);
  await saved('moni', example, 'B', null);
  console.log('PASS moni 16 formula texts, no zoom, 4.9/5.0/5.1 px pen threshold, redo and cloud cancellation');

  await go('/chongci','.cc-paper-actions');
  await click('.cc-paper-actions button');
  const paper = 'cc-p01-q01';
  await exists(option(paper));
  await layout(paper);
  await cycle(option(paper));
  await click(article(paper) + ' [data-qz-opt="A"]');
  for (let i = 0; i < 2; i++) await click('[data-qz-act="submit"]');
  await exists('.score-dialog-actions');
  await run(() => $$('.score-dialog-actions button').find(n => n.textContent.includes('重新模考')).click());
  await settle();
  await pressed(option(paper));
  await saved('chongci',paper,'A','?');
  console.log('PASS exam submission and retake preserve marks');

  await go('/xingce','.qz-q');
  await tab('资料分析');
  const chart = 'xc-l-016';
  await exists(option(chart));
  await layout(chart);
  await cycle(option(chart));
  for (const id of [chart, 'xc-l-079']) {
    const media = article(id) + ' [data-qz-opt-zoom] img';
    assert.equal(await run(s => $$(s).length, media), 4);
    await center(media);
    await until(s => $$(s).every(el => el.naturalWidth > 0), media);
    assert(await run(s => $$(s).every(n => Math.abs(rect(n).width - rect(n).height * n.naturalWidth/n.naturalHeight) < 1 &&
      n.dataset.drawImage && !n.closest('[data-qz-opt]') && !n.parentElement.textContent.trim()), media));
    await point(media,true);
    await exists('.qz-lightbox-img');
    await key('Escape');
    await click('.shell-draw-toggle');
    await stroke(media,4.9);
    await exists('.qz-lightbox-img');
    await key('Escape');
    await click('.shell-draw-toggle');
    assert(!await run(() => !!$('.qz-opt.is-selected')));
  }
  assert.equal(await run(() => $$('[data-qz-qid="xc-l-152"] [data-qz-opt-zoom]').length), 0);
  await saved('xingce',chart,'A','?');
  console.log('PASS 8 chart images retain ratio, click and pen zoom never answer, 4 complete formula texts');

  // The review book has its own keys for the two lecture banks, even for checkbox items.
  await go('/zhengzhi','.auth-area .user-pill');
  await click('[data-mcq-id="mcq-1-1"][data-opt="B"]');
  await until(async () => (await state('zhengzhi')).mcqs['mcq-1-1']?.ok === false);
  await go('/cuoti?src=gongji','[data-ct-submit]');
  const multiple = 'gongji:' + multi;
  await layout(multiple);
  await cycle(option(multiple));
  assert(await run(() => !$('input:checked.qz-opt,.qz-opts input:checked') && $('[data-ct-submit]').disabled));
  await click('.qz-opts input');
  await click('[data-ct-submit]');
  await cycle(option(multiple,'B'), 'v');
  await click('[data-ct-submit]');
  await pressed(option(multiple));
  await pressed(option(multiple,'B','v'));
  await saved('cuoti',multiple,'B','v');
  await click('#sources [data-value="zhengzhi"]');
  const single = 'zhengzhi:' + politics;
  await exists(option(single));
  await cycle(option(single,'0'));
  await cycle(option(single));
  assert(await run(() => ZZQuizHighlight.slotText($('.qz-q-stem')).includes('\n①')));
  await click('.qz-opt');
  await cycle(option(single,'B'), 'x');
  await click('[data-qz-act="redo"]');
  await pressed(option(single,'0'));
  await pressed(option(single,'B','x'));
  await saved('cuoti',single,'B','x');
  await go('/cuoti?src=gongji','[data-ct-submit]');
  await pressed(option(multiple,'B','v'));
  console.log('PASS review single, composite, native checkbox, submit target and redo with source-qualified persistence');

  // Concurrent and stale clients, invalid data and grant changes on the real server.
  const login = async (name, path) => {
    const password = 'isolated-test-account';
    const res = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: name, password, confirmPassword: password }) });
    assert(res.ok);
    return { cookie: res.headers.get('set-cookie').split(';')[0], id: (await res.json()).user.id };
  };
  const admin = await login('jiabao', '/api/login');
  const member = await login('hansongyao', '/api/register');
  const request = async (account, path, body, status = 200) => {
    const res = await fetch(base + path, { method: body ? 'PUT' : 'GET',
      headers: { cookie: account.cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(res.status, status, path);
    return res.json();
  };
  const path = '/api/modules/moni/state';
  const get = async who => (await request(who, path)).state;
  const grant = set => request(admin, '/api/admin/users/' + member.id + '/grants', { modules: set ? ['xingce'] : [] });
  const patchOne = (key, before, after, status) => request(member, path, {
    state: {}, ownerId: member.id, triPatch: { optMarks: { [example]: { [key]: [before, after] } } }
  }, status);
  const bad = JSON.parse('{"__proto__":{"A":"?"},"constructor":{"A":"v"},"q":"v","moni.bad":{"B":"x"}}');
  await request(member, path, { state: { optMarks: { ...bad, [example]: { A: 'v', B: 'no', E: '?', C: 1 } }, pkMarks: { bad: '?' } } });
  assert.deepEqual(await get(member), one('v'));
  await patchOne('A','v',null);
  await patchOne('B',null,'x');
  await patchOne('A','v','?',409);
  await request(member, path, { state: one('v') });
  assert.deepEqual((await get(member)).optMarks, { [example]: { B: 'x' } });
  await request(member, path, { state: {}, ownerId: admin.id }, 409);
  await request(member, path, { state: { optMarks: many(4097, 'q', { A: 'v' }) } }, 413);
  assert.deepEqual((await get(member)).optMarks, { [example]: { B: 'x' } });
  await request(member, path, { state: {}, triPatch: { optMarks: { 'moni.OC02.4': { C: [null,'v'] } } } });
  assert.deepEqual((await get(member)).optMarks['moni.JS06.26'], { C: 'v' });
  assert(!Object.hasOwn((await get(member)).optMarks, 'moni.OC02.4'));
  await grant(true);
  const sensitive = 'xc-l-016';
  await request(member, path, { state: {}, triPatch: { optMarks: { [sensitive]: { D: [null,'v'] } } } });
  assert.equal((await get(member)).optMarks[sensitive].D,'v');
  await send('Network.setCookie', { url: base, name: member.cookie.split('=')[0], value: member.cookie.slice(member.cookie.indexOf('=') + 1) });
  await go('/moni','.qz-q');
  await pressed(option(example,'A'),false);
  await pressed(option(example,'B','x'));
  const cached = id => run(id => localStorage.getItem('moni_study_user_' + id) || '', id);
  assert((await cached(member.id)).includes(sensitive));
  await grant(false);
  await run(() => window.dispatchEvent(new Event('focus')));
  await until(id => !localStorage.getItem('moni_study_user_' + id)?.includes('xc-l-016') &&
    !!document.querySelector('.qz-q'), member.id);
  assert(!JSON.stringify(await get(member)).includes(sensitive));
  await request(member, path, { state: {} });
  await request(member, path, { state: {}, triPatch: { optMarks: { [sensitive]: { D: ['v',null] } } } });
  assert(!JSON.stringify(await get(member)).includes(sensitive));
  await grant(true);
  assert.deepEqual((await get(member)).optMarks[sensitive], { D: 'v' });
  assert.equal((await get(admin)).optMarks[example].A,'?');
  console.log('PASS two accounts, stale and concurrent edits, storage purge, grant → revoke → empty/forged PUT → regrant');
  console.log('PASS six modules, zero answer leakage, layout and scroll deltas 0px, browser errors 0');
});
