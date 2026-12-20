import assert from 'node:assert/strict';
import vm from 'node:vm';
import { buildManifest, data, mod, moduleStats, read } from './gongji-manifest.mjs';

const ids = new Set();
const questions = new Set();
const multi = new Set(['004', '005', '006', '312']);
let pending = 0;

function json(file) {
  const value = JSON.parse(read(file));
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
function register(id, prefix) {
  text(id, prefix);
  assert.match(id, new RegExp('^' + prefix + '(?!00)[0-9]{2}$'));
  assert(!ids.has(id), 'Duplicate ' + id);
  ids.add(id);
}
function plain(value, id) {
  text(value, id);
  assert.doesNotMatch(value, /[{}]/, id);
}
function stripBold(value, id) {
  const stripped = value.replace(/\*\*((?:(?!\*\*)[^\r\n])+?)\*\*/g, '$1');
  assert(!stripped.includes('**'), id + ': unmatched or empty ** bold marker');
  return stripped;
}

function blockText(b, unitId) {
  const { id, type } = b;
  if (type === 'heading') {
    text(id, unitId + '-h');
    assert.match(id, new RegExp('^' + unitId + '-(?:h|b)(?!00+$)[0-9]{2,3}$'), id);
    assert(!ids.has(id), 'Duplicate ' + id);
    ids.add(id);
    assert(Number.isInteger(b.level) && b.level >= 1 && b.level <= 4, id + ': invalid heading level');
    plain(b.text, id);
    if ('blanks' in b) assert.deepEqual(b.blanks, [], id);
    return b.text;
  }
  register(id, unitId + '-b');
  if (type === 'tip') {
    for (const s of [b.tipKind, b.title, b.text]) plain(s, id);
    if ('blanks' in b) assert.deepEqual(b.blanks, [], id);
    return b.text;
  }
  let parts;
  if (type === 'table') {
    plain(b.caption, id);
    for (const col of list(b.columns, id, 2)) plain(col, id);
    parts = list(b.rows, id).flatMap(row => {
      register(row.id, id + '-r');
      strings(row.cells, row.id);
      assert.equal(row.cells.length, b.columns.length, row.id);
      plain(row.cells[0], row.id);
      return row.cells;
    });
    assert(parts.filter(s => s.includes('{{')).length <= parts.length * 0.4, id + ': >40% blank cells');
  } else {
    assert.equal(type, 'para', id);
    text(b.text, id);
    parts = [b.text];
  }
  const blanks = list(b.blanks, id, 0);
  let index = 0;
  const restored = parts.map(s => {
    const result = s.replace(/\{\{([^{}]+)\}\}/g, (_, answer) => {
      const blank = blanks[index++];
      assert(blank, id + ': missing blank ' + index);
      register(blank.id, id + '-k');
      text(answer, blank.id);
      assert(!answer.includes('**'), blank.id + ': blank answer must not contain **');
      assert(Array.from(answer).length <= 12, blank.id);
      assert.equal(blank.answer, answer, blank.id);
      strings(blank.alts, blank.id, 0);
      return answer;
    });
    plain(result, id);
    return type === 'para' ? stripBold(result, id) : result;
  });
  assert.equal(index, blanks.length, id);
  return restored.join('\n');
}

function checkUnit(u, section, prefix, links) {
  register(u.id, prefix + '-u');
  assert.equal(u.sectionId, section);
  if ('partTitle' in u && u.partTitle != null) text(u.partTitle, u.id);
  text(u.title, u.id);
  text(u.bookRef, u.id);
  strings(u.sources, u.id);
  if ('sourceNotes' in u) text(u.sourceNotes, u.id);
  const blocks = new Map(list(u.blocks, u.id).map(b => [b.id, blockText(b, u.id)]));
  const kinds = new Set();
  for (const group of list(u.paikengGroups, u.id, 0)) {
    register(group.id, u.id + '-g');
    text(group.title, group.id);
    for (const p of list(group.items, group.id)) {
      register(p.id, prefix + '-pk');
      strings(p.sources, p.id);
      assert.equal(typeof p.isCorrect, 'boolean', p.id);
      kinds.add(p.isCorrect);
      for (const s of [p.text, p.right, p.note]) text(s, p.id);
      if (p.isCorrect) {
        assert.equal(p.text, p.right, p.id);
      } else {
        assert.equal(p.wrong, p.text, p.id);
        assert(Array.from(p.text).length <= 40, p.id);
        text(p.wrongPhrase, p.id);
        const start = p.text.indexOf(p.wrongPhrase);
        assert(start >= 0 && start === p.text.lastIndexOf(p.wrongPhrase), p.id);
        strings(p.corrections, p.id);
        for (const c of p.corrections) assert.notEqual(c.trim(), p.wrongPhrase.trim(), p.id);
      }
      for (const { blockId, quote } of list(p.spans, p.id)) {
        const target = blocks.get(blockId);
        text(quote, p.id);
        assert(target && target.indexOf(quote) >= 0 && target.indexOf(quote) === target.lastIndexOf(quote),
          p.id + ': expected one match in ' + blockId + ' for ' + quote);
      }
    }
  }
  assert.equal(kinds.size, 2, u.id);
  for (const id of list(u.mcqIds, u.id, 0)) {
    assert(!links.has(id), 'Duplicate unit link ' + id);
    links.set(id, u.id);
  }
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

const source = new Map();
const expected = buildManifest((file, id, code, count) => {
  const s = json(file);
  assert.equal(s.schemaVersion, 1, id);
  text(s.title, id);
  strings(s.sources, id);
  const links = new Map();
  for (const u of list(s.units, id)) checkUnit(u, id, 'gj-' + code, links);
  assert.equal(list(s.mcqs, id).length, count, id);
  for (const q of s.mcqs) checkQuestion(q, id, links);
  assert.equal(links.size, 0, id + ': unmatched links ' + [...links.keys()]);
  source.set(id, s.stats);
  return s;
});
for (let n = 1; n <= 370; n++) {
  const id = 'gj-q-bs-' + String(n).padStart(3, '0');
  assert(questions.has(id), 'Missing ' + id);
}
assert.equal(questions.size, 370);
assert.equal(expected.totals.units, 57);
for (const file of ['index.html', 'gongji.css', 'gongji.js']) read(mod + file);
for (const { id, stats } of expected.sections) assert.deepEqual(source.get(id), stats, id);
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
const correct = { graded: true, ok: true };
const sample = {
  blanks: { 'gj-cb-gj-fl-u01-b02-r01:c1-0-2': correct, 'gj-cb-gj-fl-u02-b02-4-5': correct, 'gj-invalid': correct },
  pk: { 'gj-fl-pk54': { mode: 'graded', status: 'ok' }, other: { mode: 'graded', status: 'ok' } },
  mcqs: { other: correct },
};
const summarize = window.ZZModuleProgress.gongji;
assert.deepEqual(Array.from(summarize(sample).parts, p => p.done), [2, 1, 0]);
assert.equal(summarize(sample, { stats: stats.map(s => ({ ...s, total: 1 })) }).done, 2);
assert.equal(summarize(sample, { stats: stats.map(s => ({ ...s, total: 0 })) }).done, 0);
console.log('[PASS] gongji', { ...expected.totals, single: 370 - multi.size, multi: multi.size, needsVerify: pending });
