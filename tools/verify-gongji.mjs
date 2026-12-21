// The production gate reads the installed shards, never staging or Git history.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import lib from '../public/assets/js/core/gongji-v2-migrate.js';
import { buildManifest, data, mod, moduleStats, read, root } from './gongji-manifest.mjs';
import {
  loadBaseline, checkBaseline, lectureSlots, projectSection, parse, verifyPair, context,
} from './verify-gongji-pdf-staging.mjs';

const base = loadBaseline();
const originals = checkBaseline(base); // Reconstructs all seven v1 SHA-256 values, including original MCQs.
const bytes = file => fs.readFileSync(path.join(root, file));
const hash = value => createHash('sha256').update(value).digest('hex');
const migrationPath = data + 'migration-v1-v2.json';
const rawMigration = bytes(migrationPath);
const migration = parse(rawMigration, migrationPath).data;
assert.equal(migration.schemaVersion, 2);
assert.equal(migration.contentVersion, 2);
assert.equal(migration.from, 1);
assert.equal(migration.pdfSha256, base.pdf.sha256);
assert.deepEqual(Object.keys(migration.sections), Object.keys(base.sections));
let points = 0, oldSlots = 0;

// Expand the exact tuples used by the browser, against independently derived old and new slots.
function expand(id, original) {
  const spec = base.sections[id];
  const saved = migration.sections[id];
  assert.equal(saved.v1Sha256, spec.v1Sha256, id);
  const old = lectureSlots(original);
  const blocks = projectSection(base, id);
  const next = lectureSlots({ schemaVersion: 2, units: spec.units.map(u => ({ id: u.id, blocks: blocks[u.id] })) });
  const mappings = Object.entries(saved.slots).map(([oldSlotKey, [text, ...targets]]) => {
    const slot = old.get(oldSlotKey);
    assert(slot && text === slot.text, '旧槽原文失配 ' + oldSlotKey);
    return {
      unitId: slot.unitId, oldBlockId: slot.blockId, oldRowId: slot.rowId, oldSlotKey,
      targets: targets.map(([newSlotKey, sourceKey, mode, ...coords]) => {
        const dest = next.get(newSlotKey);
        assert(dest, '迁移目标丢失 ' + newSlotKey);
        assert.equal(coords.length, mode === 'range' ? 4 : 0, oldSlotKey);
        const t = { newBlockId: dest.blockId, newRowId: dest.rowId, newSlotKey, sourceKey, mode };
        if (mode === 'range') Object.assign(t, { oldRange: coords.slice(0, 2), newRange: coords.slice(2) });
        return t;
      }),
    };
  });
  return Buffer.from(JSON.stringify({ ...base.release.sections[id].review, mappings }));
}

const ids = new Set();
const questions = new Set();
const multi = new Set(['004', '005', '006', '312']);
let pending = 0;

function json(file) {
  const value = parse(bytes(file), file).data;
  assert.equal(value.placeholder, false, file);
  assert.doesNotMatch(JSON.stringify(value), /bs202407|biguo368|书中无答案|待补充答案|\uFFFD|u-\d+-b-\d+|[\u202A-\u202E]/i, file);
  return value;
}

function text(value, context) {
  assert(typeof value === 'string' && value.trim(), context + ': expected nonempty text');
}
function list(value, context, min = 1) {
  assert(Array.isArray(value) && value.length >= min, context + ': invalid array');
  return value;
}
function strings(value, context, min) {
  for (const s of list(value, context, min)) text(s, context);
}
// Original booklet numbering stays fixed even for questions filed under another subject.
function sectionFor(n) {
  if (n <= 50 || n === 249 || n === 339) return 'falv';
  if (n <= 100) return 'makesi';
  if (n <= 150 || n === 266 || n === 317) return 'zhengzhi';
  if (n === 242 || n === 246 || n >= 365) return 'shengqing';
  if (n <= 250) return 'wenshi';
  if (n <= 310) return 'shengqing';
  return n <= 340 ? 'jingji' : 'gongwen';
}

function checkQuestion(q, section, links) {
  const { id, answer } = q;
  text(id, section);
  assert.match(id, /^gj-q-bs-\d{3}$/);
  assert(!ids.has(id), 'Duplicate ' + id);
  ids.add(id);
  questions.add(id);
  assert.equal(q.sectionId, section, id);
  assert.equal(sectionFor(Number(id.slice(-3))), section, id);
  assert.equal(q.unitId, links.get(id) ?? null, id);
  links.delete(id);
  strings(q.sources, id);
  if ('sourceNotes' in q) text(q.sourceNotes, id);
  text(q.stem, id);
  if ('statements' in q) strings(q.statements, id);
  const options = list(q.options, id, 4);
  assert.deepEqual(options.map(o => o.key).sort(), [...'ABCD'], id);
  strings(options.map(o => o.text), id);
  assert.equal(new Set(options.map(o => o.text.trim())).size, 4, id);
  const many = multi.has(id.slice(-3));
  assert.equal(q.qType, many ? '多选' : '单选', id);
  assert.match(answer, many ? /^(?=.{2,4}$)A?B?C?D?$/ : /^[A-D]$/, id);
  text(q.explanation, id);
  assert.doesNotMatch(q.explanation, /其余选项均?不符合题意|其他选项均?错误|其余选项均?排除|待核对课上答案|核对备注/, id);
  assert.equal(typeof q.needsVerify, 'boolean', id);
  if (q.needsVerify) {
    text(q.verifyNote, id);
    assert(Array.from(q.verifyNote).length <= 20, id);
    pending++;
  }
  assert.equal(q.dupOf ?? null, id === 'gj-q-bs-270' ? 'gj-q-bs-258' : null, id);
}

const installed = [];
const source = new Map();
const expected = buildManifest((file, id, code, count) => {
  const raw = bytes(file), old = originals.get(id), ctx = context(base, id);
  try {
    const checked = verifyPair(base, base.sections[id], old, raw, expand(id, old), ctx);
    points += checked.points;
    oldSlots += checked.slots;
  } catch (e) {
    throw new Error(ctx.report(e), { cause: e });
  }
  const s = JSON.parse(raw);
  const links = new Map();
  const register = key => {
    assert(!ids.has(key), 'Duplicate ' + key);
    ids.add(key);
  };
  const practice = [];
  for (const u of s.units) {
    register(u.id);
    for (const b of u.blocks) {
      register(b.id);
      for (const r of [...(b.headers || []), ...(b.rows || [])]) register(r.id);
    }
    for (const g of u.paikengGroups) {
      register(g.id);
      for (const p of g.items) {
        register(p.id);
        practice.push(+p.id.split('-pk')[1]);
      }
    }
    for (const q of u.mcqIds) {
      assert(!links.has(q), 'Duplicate unit link ' + q);
      links.set(q, u.id);
    }
  }
  // progress.js uses a bounded, contiguous set for each code.
  assert.deepEqual(practice.sort((a, b) => a - b), Array.from({ length: practice.length }, (_, i) => i + 1), code);
  assert.equal(list(s.mcqs, id).length, count, id);
  for (const q of s.mcqs) checkQuestion(q, id, links);
  assert.equal(links.size, 0, id + ': unmatched links ' + [...links.keys()]);
  installed.push(s);
  source.set(id, s.stats);
  return s;
});
assert.equal(hash(rawMigration), base.release.migrationSha256, '迁移映射冻结指纹变动');
assert.equal(oldSlots, base.counts.v1Slots);
assert.equal(points, 1066);
assert.deepEqual(expected.totals, { units: 57, blocks: 425, blanks: 0, paikeng: 829, primaryPaikeng: 795, mcqs: 370 });
for (const n of base.sourceNotes) {
  const [key, index] = n.sourceKey.split(':');
  const c = base.source[key].cells[index];
  assert.equal(hash(c.originalMarginNote), n.sha256);
  assert.equal(hash(c.text + c.originalMarginNote), n.cellSha256);
  assert.equal(base.source[key].pdfPage, n.pdfPage);
}
assert.deepEqual(base.sourceNotes.map(n => [n.pdfPage, n.sourceKey]), [[49, '62.4:2'], [59, '78.9:1']]);
for (let n = 1; n <= 370; n++) {
  const id = 'gj-q-bs-' + String(n).padStart(3, '0');
  assert(questions.has(id), 'Missing ' + id);
}
assert.equal(questions.size, 370);
assert.equal(expected.totals.units, 57);
for (const file of ['index.html', 'gongji.css', 'gongji.js']) read(mod + file);
for (const { id, stats: { primaryPaikeng, ...stats } } of expected.sections) assert.deepEqual(source.get(id), stats, id);
assert.deepEqual(json(data + 'manifest.json'), expected);
const meta = json(mod + 'module.json');
assert.equal(meta.id, 'gongji');
assert.equal(meta.route, '/gongji');
assert.equal(meta.title, '公基串讲讲义');
text(meta.subtitle, meta.id);
text(meta.icon, meta.id);
assert.equal(meta.order, 20);
assert.equal(meta.enabled, true);
assert.equal(meta.entry, 'index.html');
assert.equal(meta.data.manifest, '/data/gongji/manifest.json');
const stats = moduleStats(expected.totals);
assert.deepEqual(meta.stats, stats);
const window = {};
vm.runInNewContext(read(mod + 'progress.js'), { window });
assert.deepEqual(structuredClone(window.ZZModuleProgress.gongji(null)), {
  done: 0, total: stats.reduce((sum, s) => sum + s.total, 0),
  parts: stats.map(s => ({ ...s, done: 0 })),
});
const summarize = window.ZZModuleProgress.gongji;
const key = 'gj-cb-gj-zz-u01-b02-r03:c2-0-5';
const correct = { graded: true, ok: true };
const sample = {
  contentVersion: 2, blanks: { [key]: correct, 'gj-fl-u01-b01-k01': correct, 'gj-invalid': correct },
  pk: Object.fromEntries(['gj-fl-pk01', 'gj-ws-pk247', 'gj-zz-pk116', 'gj-zz-pk117', 'gj-gw-pk00',
    'gj-jj-pk001', 'gj-sq-pk1000'].map(id => [id, { mode: 'graded', status: 'ok' }])),
  mcqs: { other: correct, 'gj-q-bs-001': correct, 'gj-q-bs-371': correct },
};
const values = (st, config) => Array.from(summarize(st, meta, config).parts, p => [p.done, p.total]);
const active = { contentVersion: 2, activeIds: [key, key, 'gj-invalid', 'gj-fl-u01-b01-k01'] };
assert.deepEqual(values(sample, active), [[1, 1], [3, 829], [1, 370]]);
assert.deepEqual(values(sample)[0], [0, 0]);
assert.deepEqual(values(sample, { ...active, contentVersion: 1 })[0], [0, 0]);
assert.deepEqual(values({ ...sample, contentVersion: 1 }, active)[0], [0, 1]);
assert.deepEqual(values(sample, { ...active, activeIds: [] })[0], [0, 0]);
// Use actual v1–v2 text, not hand-built aliases. The inserted surrogate pair is
// intentional: offsets after it must be UTF-16 offsets in the selected version.
function checkMigration(index) {
  const mature = 'gj-zz-u01-b02-r03:c2', poems = 'gj-zz-u01-b05-r01:c0';
  const n = index.next.get(mature).text;
  const edited = n.replace('人民战争思想', '人民战争思想（📌课堂补记）');
  const oldPoems = index.old.get(poems).text;
  const select = (text, q) => {
    const start = text.indexOf(q);
    assert(start >= 0, q);
    return { start, end: start + q.length, q };
  };
  const note = (slotKey, id, text, q) => {
    const { start, end } = select(text, q);
    return { id, slotKey, text: id + ' 手账', quote: q, anchorText: q, anchorStart: start,
      anchorScope: 'cell', start, end, color: 'amber', createdAt: 61, updatedAt: 62 };
  };
  const preset = 'gj-zz-u01-b02-k01', poem1 = 'gj-zz-u01-b05-r101:c0', poem2 = 'gj-zz-u01-b05-r102:c0';
  const q6 = '科学解释实事求是', q12 = '埋骨何须桑梓地', frog = '独坐池塘如虎踞';
  const { start, end } = select(oldPoems, frog);
  const id = lib.blankId(poems, start, end);
  const highlights = [q6, '论持久战', '三大法宝', '新民主主义论'].map((q, c) => ({ ...select(edited, q), c, t: 90 + c }));
  const prior = {
    textEdits: { [mature]: { text: edited, updatedAt: 59 } },
    hl: { [mature]: highlights },
    notes: { 'gj-zz-u01-b02': [note(mature, 'n6', edited, q6)],
      'gj-zz-u01-b05': [note(poems, 'n12', oldPoems, q12)] },
    marginNotes: [{ v: 1, id: 'm12', body: '原行旁批', createdAt: 61, updatedAt: 62,
      target: { kind: 'margin', blockId: 'gj-zz-u01-b05', rowId: 'gj-zz-u01-b05-r01', part: 'row', fraction: 0.6 } }],
    drawings: { 'b:gj-zz-u01-b02': [{ points: [[1, 2], [4, 8]], color: '#f80' }] },
    blanks: { [preset]: { graded: true, ok: true }, [id]: { graded: true, ok: true, value: frog } },
    pk: { 'gj-zz-pk01': { mode: 'graded', status: 'ok' } },
  };
  const overrides = { disabled: { [preset]: true }, added: { [poems]: [{ id, answer: frog, start, end }] } };
  const snapshot = lib.snapshot({ state: JSON.stringify(prior), overrides, ownerId: 13, revision: 700 });
  const session = lib.begin(index, snapshot, { ownedBlankIds: [id] });
  const result = lib.project(index, session);
  assert.equal(n.split('\n').length, 8);
  assert.equal(index.old.size, oldSlots);
  assert.equal(result.ownerId, 13);
  assert.equal(result.state.lectureView, 'official');
  assert.deepEqual(result.state.textEdits, {});
  assert.deepEqual(result.state.personalEdits[mature], prior.textEdits[mature]);
  const comparison = lib.compare(index, session, mature);
  assert.equal(comparison.official, n);
  assert.equal(comparison.personal, edited);
  const origin = comparison.origins.find(o => o.oldSlotKey === mature);
  assert.equal(origin.original, index.old.get(mature).text);
  assert.equal(origin.edited, edited);
  assert.equal(snapshot.rawState, JSON.stringify(prior));
  assert.deepEqual(JSON.parse(snapshot.rawOverrides), overrides);
  assert(Object.isFrozen(snapshot));
  assert.deepEqual(result.counts, { total: 14, automatic: 8, equivalent: 1, pending: 3, history: 2 });
  assert.throws(() => lib.assertConservation(result.records.slice(1), result.counts, 14), /守恒/);
  assert.throws(() => lib.begin(index, lib.snapshot({ state: result.state })), /已经是 v2/);

  const { state: s } = result;
  assert.equal(s.hl[mature].length, 4);
  for (const [i, h] of s.hl[mature].entries()) {
    assert.equal(n.slice(h.start, h.end), highlights[i].q);
    assert.equal(h.c, i);
    assert.equal(h.t, highlights[i].t);
  }
  const six = s.notes['gj-zz-u01-b02'][0], twelve = s.notes['gj-zz-u01-b05'][0];
  assert.equal(six.id, 'n6');
  assert.equal(six.start, n.indexOf(q6));
  assert.notEqual(six.start, edited.indexOf(q6));
  assert.equal(twelve.id, 'n12');
  assert.equal(twelve.slotKey, poem1);
  assert.equal(index.next.get(poem1).text.slice(twelve.start, twelve.end), q12);
  assert.deepEqual([...new Set(lib.aliases(index, 'gj-zz-u01-b05-r01').map(a => a.rowId))],
    ['gj-zz-u01-b05-r101', 'gj-zz-u01-b05-r102']);
  assert.equal(result.added[poem2][0].answer, frog);
  const destination = result.blankAliases[id];
  assert.deepEqual(result.activeIds, [destination]);
  assert.deepEqual(s.blanks[destination], prior.blanks[id]);
  assert(!Object.hasOwn(s.blanks, preset));
  assert.deepEqual(values(s, { contentVersion: 2, activeIds: result.activeIds })[0], [1, 1]);
  assert.deepEqual(s.marginNotes, []);
  assert.equal(Object.keys(s.drawings).length, 0);
  assert.deepEqual(result.records.filter(r => r.status === 'pending').map(r => r.reason),
    ['compare-versions', 'ambiguous-margin', 'geometry-not-proven']);
  assert.deepEqual(lib.project(index, session), result);

  const personal = lib.setView(session, 'personal');
  const mine = lib.project(index, personal);
  assert.equal(mine.state.textEdits[mature].text, edited);
  assert.deepEqual(mine.state.hl[mature], highlights);
  const restored = lib.setSlot(index, personal, mature, 'official');
  assert.equal(lib.compare(index, restored, mature).personal, n);
  assert.deepEqual(lib.project(index, lib.undo(restored)), mine);
  const reapply = lib.setSlot(index, restored, mature, { oldSlotKey: mature });
  assert.equal(lib.compare(index, reapply, mature).personal, edited);
  assert.equal(lib.project(index, lib.setView(reapply, 'official')).state.lectureView, 'official');

  const ambiguous = { hl: { [mature]: [{ q: '论' }], [poems]: [{ q: '青山” / “独坐' }] } };
  const blocked = lib.project(index, lib.begin(index, lib.snapshot({ state: ambiguous, overrides })));
  assert.equal(blocked.counts.pending, 3);
  assert.equal(blocked.counts.history, 1);
  assert.deepEqual(blocked.activeIds, []);
  assert.equal(blocked.records.find(r => r.id === id).reason, 'confirm-owner');
  const drawn = lib.begin(index, snapshot, { geometry: { 'b:gj-zz-u01-b02': ['layout', 'layout'] } });
  assert.deepEqual(lib.project(index, drawn).state.drawings['b:gj-zz-u01-b02'], prior.drawings['b:gj-zz-u01-b02']);

  const heading = 'gj-zz-u01-h01:heading';
  const tip = 'gj-fl-u01-b05';
  const withTip = lib.begin(index, lib.snapshot({ state: {
    tipEdits: { [tip]: { text: '完整保留旧提示。', updatedAt: 18 } },
    textEdits: { [heading]: { text: '📌**活的灵魂**' } },
    hl: { [heading]: Array.from({ length: 3001 }, (_, t) => ({ q: '活的灵魂', start: 2, end: 6, t })) },
  } }));
  const dense = lib.project(index, lib.setView(withTip, 'personal'));
  assert.equal(dense.counts.total, 3003);
  assert.equal(dense.state.hl[heading].length, 3001);
  assert.equal(dense.state.hl[heading].at(-1).t, 3000);
  assert.equal(dense.state.hl[heading].at(-1).start, 2);
  assert.equal(lib.visibleText(index.next.get(heading), dense.state), '📌活的灵魂');
  const tipTarget = index.old.get(tip + ':text').targets[0].to;
  assert.equal(lib.visibleText(index.next.get(tipTarget), dense.state), '完整保留旧提示。');
  // Reopen the account after new v2 work. Even a full switch/undo roundtrip may
  // not replay the old ledger or remove new answers, highlights or notes.
  const live = { ownerId: 13, state: { ...s, mcqs: { 'gj-q-bs-001': correct } } };
  const resumed = lib.resume(index, live, snapshot);
  const personalView = lib.setView(resumed, 'personal');
  const viewed = lib.applyView(index, personalView, live);
  assert.deepEqual(viewed.mcqs, live.state.mcqs);
  assert.deepEqual(viewed.notes, s.notes);
  assert.equal(lib.visibleText(index.next.get(mature), viewed), edited);
  const anchor = lib.alignAnchor(index.next.get(mature), s, viewed, six);
  assert.equal(anchor.start, edited.indexOf(q6));
  assert.equal(lib.alignAnchor(index.next.get(mature), s, viewed, { q: '论' }), null);
  const edit = lib.setSlot(index, personalView, poem1, { text: '课堂笔记' });
  const updated = lib.applyView(index, edit, { ...live, state: viewed });
  assert.equal(updated.textEdits[poem1].text, '课堂笔记');
  assert.deepEqual(lib.applyView(index, lib.undo(edit), { ...live, state: updated }), viewed);
  assert.throws(() => lib.applyView(index, resumed, { ...live, ownerId: 14 }), /账号/);
  assert.throws(() => lib.project(index, resumed), /禁止重放/);
  const uuid = 'gj-cb-22b65d06-072d-4c91-a502-cdafaf11d78b';
  const active = { contentVersion: 2, activeIds: [uuid, uuid] };
  assert.deepEqual(values({ ...viewed, blanks: { [uuid]: correct } }, active)[0], [1, 1]);
  assert.deepEqual(lib.activeIds(index.next, s, { [mature]: [{ id: uuid, ...anchor, answer: q6 }] }), []);
  assert.deepEqual(lib.activeIds(index.next, viewed, { [mature]: [{ id: uuid, ...anchor, answer: q6 }] }), [uuid]);
  return result.counts;
}
const migrationCounts = checkMigration(lib.createIndex(migration, installed));
const { bodyPages, visibleChars, paragraphs, tables, rows, cells, hardBreaks } = base.counts;
console.log('[PASS] gongji PDF, P27–32 screenshots and v1 → v2', {
  bodyPages, visibleChars, paragraphs, tables, rows, cells, hardBreaks, oldSlots, points,
  ...expected.totals, single: 370 - multi.size, multi: multi.size, needsVerify: pending, migrationCounts,
});
