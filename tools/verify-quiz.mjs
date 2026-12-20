import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import '../public/assets/js/core/quiz-cats.js';
const seen = new Set(),
  svgs = [],
  totals = {};
function text(f) {
  const bytes = fs.readFileSync(f);
  assert(!bytes.includes(13) && !bytes.subarray(0, 3).equals(Buffer.from([239, 187, 191])), f);
  return new TextDecoder('utf8', { fatal: true }).decode(bytes);
}
const read = (f) => JSON.parse(text(f));
for (const f of fs.globSync('public/modules/*/module.json')) {
  const m = read(f);
  assert.equal(m.visibility ?? 'public', m.id === 'xingce' ? 'authorized' : 'public');
}
for (const [id, expected] of Object.entries({ moni: 1700, chongci: 300, xingce: 834 })) {
  const dir = 'public/data/' + id + '/',
    base = 'public/modules/' + id + '/',
    files = new Set();
  function load(name) {
    files.add(name);
    const data = read(dir + name);
    if (id !== 'xingce')
      assert(
        !/启民|欧创|津仕|夸克|微信|二维码|北宋(?:教育|行测|公考|模拟|培训|选调)/.test(JSON.stringify(data)),
        name,
      );
    return data;
  }
  const m = load('manifest.json'),
    mod = read(base + 'module.json');
  assert.equal(m.moduleId, id);
  assert.equal(mod.id, id);
  assert.equal(mod.visibility, id === 'xingce' ? 'authorized' : 'public');
  const window = {};
  vm.runInNewContext(text(base + 'progress.js'), { window });
  const stats = window.ZZModuleProgress[id]();
  const rows = [],
    materialIds = new Set();
  let tables = 0,
    svg = 0;
  function check({ questions, materials = [] }) {
    const local = new Set();
    for (const mat of materials) {
      assert(mat.id && !materialIds.has(mat.id), mat.id);
      materialIds.add(mat.id);
      local.add(mat.id);
      const group = questions.map((q) => q.materialId).filter((x) => x === mat.id);
      const start = questions.findIndex((q) => q.materialId === mat.id);
      assert(
        start >= 0 && questions.slice(start, start + group.length).every((q) => q.materialId === mat.id),
        mat.id,
      );
      if (mat.table) {
        tables++;
        assert(mat.table.headers.length && mat.table.rows.length, mat.id);
      }
    }
    for (const obj of [...materials, ...questions]) {
      if (obj.svg) {
        assert(/^<svg\b[^>]*>[\s\S]*<\/svg>$/.test(obj.svg.trim()), obj.id);
        assert(
          !/<(?!\/?(?:svg|g|path|polyline|circle|rect|text|polygon|ellipse|title|line)\b)|\b(?:on[\w:-]+|href|src)\s*=|url\s*\(|javascript:|&#|\\|@import/i.test(
            obj.svg,
          ),
          obj.id,
        );
        svg++;
        svgs.push(obj.svg);
      }
    }
    for (const q of questions) {
      assert(q.id && !seen.has(q.id) && q.stem.trim(), q.id);
      seen.add(q.id);
      assert.equal(q.options.length, 4, q.id);
      assert(q.options.every((o) => o.trim()) && new Set(q.options.map((o) => o.trim())).size === 4, q.id);
      assert(/^[ABCD]$/.test(q.answer), q.id);
      const c = ZZQuizCats.getCat(q.cat);
      assert(c && (c.subs.length ? c.subs.some((s) => s.id === q.sub) : !q.sub), q.id);
      assert(q.explain.trim().length >= 40, q.id);
      const pieces = q.explain.split('**');
      assert(pieces.length % 2 && pieces.every((s, i) => !(i % 2) || s.trim()), q.id);
      assert(!q.materialId || local.has(q.materialId), q.id);
    }
  }
  if (id === 'chongci') {
    const papers = load(m.papersIndex);
    assert.deepEqual(papers, m.shards);
    assert.equal(papers.length, 6);
    assert.equal(stats.parts.find((s) => s.key === 'papers').total, 6);
    for (const p of papers) {
      const data = load(p.file);
      assert.equal(p.count, 50);
      assert.equal(data.questions.length, 50);
      assert.deepEqual(p.scoring, { gongji: 0.88, yanyu: 0.93, luoji: 0.93, shuzi: 0.93 });
      assert.deepEqual(data.scoring, p.scoring);
      assert(data.questions.every((q, i) => q.paperId === p.id && q.origNo === i + 1));
      check(data);
      rows.push(...data.questions);
    }
  } else
    for (const c of m.categories) {
      const data = load(c.file);
      check(data);
      assert(data.questions.every((q) => q.cat === c.id));
      rows.push(...data.questions);
    }
  const dict = ZZQuizCats.list().filter((c) => id !== 'xingce' || c.group === 'xingce');
  assert.deepEqual(
    m.categories.map((c) => c.id),
    dict.map((c) => c.id),
  );
  for (const c of m.categories) {
    const def = ZZQuizCats.getCat(c.id);
    assert.equal(c.title, def.title);
    assert.equal(c.count, rows.filter((q) => q.cat === c.id).length);
    assert.deepEqual(
      c.subs,
      def.subs.map((s) => ({ ...s, count: rows.filter((q) => q.sub === s.id).length })),
    );
    for (const s of c.subs) {
      assert(s.count > 0, s.id);
      totals[s.title] = (totals[s.title] || 0) + s.count;
    }
  }
  if (id === 'xingce') {
    assert.deepEqual(
      m.books.map((b) => b.count),
      [594, 240],
    );
    for (const b of m.books) {
      const ordered = rows.filter((q) => q.book === b.id).sort((a, b) => a.bookOrder - b.bookOrder);
      assert.equal(ordered.length, b.count);
      assert(ordered.every((q, i) => q.bookOrder === i + 1));
      assert.deepEqual(
        b.chapters.flatMap((c) => c.ids.map((k) => [k, c.id, c.title])),
        ordered.map((q) => [q.id, q.chapterId, q.chapterTitle]),
      );
    }
  }
  if (id === 'moni') {
    assert.equal(m.paperCount, 34);
    const groups = Object.values(Object.groupBy(rows, (q) => q.paperId));
    assert.equal(groups.length, 34);
    assert(groups.every((g) => g.length === 50 && new Set(g.map((q) => q.paperNo)).size === 50));
    const pool = load(m.pools.zhengzhi.file);
    assert.equal(m.pools.zhengzhi.count, 200);
    assert.equal(pool.questions.length, 200);
    check(pool);
    const aliases = load('aliases.json');
    const ans = Object.fromEntries(rows.filter((q) => !aliases[q.id]).map((q) => [q.id, {}]));
    assert.equal(window.ZZModuleProgress.moni({ ans }).done, expected);
    for (const [a, b] of Object.entries(aliases))
      assert(a !== b && rows.some((q) => q.id === a) && rows.some((q) => q.id === b));
    console.log('aliases', Object.keys(aliases).length);
  }
  for (const n of [rows.length, m.total, mod.totals.questions, stats.total]) assert.equal(n, expected);
  if (id !== 'xingce') assert.equal(mod.totals.papers, id === 'moni' ? 34 : 6);
  for (const s of mod.stats) assert.equal(s.total, mod.totals[s.key]);
  for (const f of fs.globSync('**/*.json', { cwd: dir })) assert(files.has(f.replaceAll('\\', '/')), f);
  console.log(id, {
    questions: rows.length,
    tables,
    svg,
    needsVerify: rows.filter((q) => q.needsVerify).length,
  });
}
// Parse the complete vector set with the platform XML parser. No DTD or processing instructions allowed above.
const input = '<root>' + svgs.join('') + '</root>';
if (process.platform === 'win32')
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      "$ErrorActionPreference='Stop'; [Console]::InputEncoding=[Text.Encoding]::UTF8; [xml]$doc=[Console]::In.ReadToEnd()",
    ],
    { input, windowsHide: true },
  );
else
  execFileSync('python3', ['-c', 'import sys,xml.etree.ElementTree as ET; ET.parse(sys.stdin.buffer)'], {
    input,
  });
console.log('PASS', seen.size, svgs.length, totals);
