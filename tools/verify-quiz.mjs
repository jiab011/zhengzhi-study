import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { crc32, inflateSync } from 'node:zlib';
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

// Mixed-version drawing records must survive the same renderer and sanitizer used by the app.
function checkMediaAnnotations() {
  const window = {}, document = { readyState: 'loading', addEventListener() {} };
  for (const name of ['quiz-highlight', 'quiz-engine', 'shell-draw']) {
    vm.runInNewContext(text('public/assets/js/core/' + name + '.js'), { window, document });
  }
  const { materialHtml, questionHtml } = window.ZZQuizEngine;
  const image = { src: '/data/moni/media/bs06-m01-02.png', alt: '图二' };
  const mat = { id: 'm', images: [image, image] };
  const state = { hl: { m: { tbl: [{ s: 0, e: 3, q: '<b>' }, [5, 9]] } } };
  const env = { cfg: { getState: () => state }, slots: {} };
  const html = materialHtml(mat, {}, env);
  assert.match(html, /历史表格划线（2）/);
  assert.match(html, /&lt;b&gt;/);
  assert.match(html, /第 6–9 字/);
  assert.doesNotMatch(materialHtml({ ...mat, id: 'other' }, {}, env), /qz-table-history/);
  assert.doesNotMatch(materialHtml({ ...mat, table: { rows: [['123']] } }, {}, env), /qz-table-history/);
  const question = questionHtml({
    id: 'q', options: ['A', 'B'], optionImages: [null, image], answer: 'A', explain: '解析', explainImages: [image],
  }, { revealed: true }, env);
  const anchors = [...(html + question).matchAll(/data-draw-image="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(anchors, ['img:images:0', 'img:images:1', 'img:optionImages:1', 'img:explainImages:0']);
  const records = [
    { id: 'legacy', pts: [[0.25, 0.5]] },
    ...['R', 'mat', 'stem', 'exp', ...'ABCDEFGH'].map(anchor => ({ v: 2, id: anchor, anchor, pts: [[0.2, 43]] })),
    ...anchors.map(anchor => ({ v: 3, id: anchor, anchor, pts: [[0.2153155, 0.3995581], [1.01, -0.1]] })),
  ];
  const clean = window.ZZShell.draw.sanitizeStrokes([...records, { v: 3, anchor: 'mat', pts: [[0, 0]] }]);
  const coords = ({ id, v, anchor, pts }) => ({ id, v, anchor, pts });
  assert.deepEqual(structuredClone(clean).map(coords), records.map(coords));
}
checkMediaAnnotations();

// Keep the source order of paired figures and A–D formulas independent of the data under test.
const mediaOwners = {
  moni: {
    single: [
      'BS01.M01', 'BS02.M01', 'BS03.M01', 'BS04.M01', 'moni.BS04.48', 'BS07.M01', 'BS08.M01',
      'BS08.M02', 'JS02.M01', 'JS03.M01', 'JS04.M01', 'JS04.M02', 'JS05.M01', 'OC06.M1', 'OC09.M1',
    ],
    paired: ['BS06.M01', 'BS09.M01', 'JS01.M01'],
    formulas: ['moni.BS05.48', 'moni.BS08.48', 'moni.BS09.48', 'moni.OC07.39'],
  },
  chongci: {
    single: ['cc-p02-m1', 'cc-p03-m1', 'cc-p04-q48', 'cc-p04-m1', 'cc-p04-m2', 'cc-p05-m1', 'cc-p05-m2'],
    paired: ['cc-p01-m2'],
    formulas: [],
  },
};

// Validate the actual PNG stream, including CRCs, compressed pixels and Adam7 scanline lengths.
function checkPng(bytes, src) {
  assert(bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')), src);
  assert.equal(bytes.readUInt32BE(8), 13, src);
  assert.equal(bytes.toString('latin1', 12, 16), 'IHDR', src);
  const w = bytes.readUInt32BE(16), h = bytes.readUInt32BE(20);
  const depth = bytes[24], color = bytes[25], interlaced = bytes[28];
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[color];
  assert(w && h && channels && !bytes[26] && !bytes[27] && interlaced <= 1, src);
  assert(([0, 3].includes(color) ? [1, 2, 4, 8, 16] : [8, 16]).includes(depth), src);
  const data = [];
  let end = false, palette = false, previous = '';
  for (let offset = 8; offset < bytes.length;) {
    const size = bytes.readUInt32BE(offset), next = offset + 12 + size;
    assert(next <= bytes.length && !end, src);
    const type = bytes.toString('latin1', offset + 4, offset + 8);
    assert.equal(crc32(bytes.subarray(offset + 4, next - 4)), bytes.readUInt32BE(next - 4), src + ' ' + type);
    if (type === 'IDAT') {
      assert(!data.length || previous === 'IDAT', src);
      data.push(bytes.subarray(offset + 8, next - 4));
    } else if (type === 'IEND') {
      assert(size === 0 && next === bytes.length, src);
      end = true;
    } else if (type === 'PLTE') {
      assert(!palette && !data.length && size > 0 && size <= 768 && size % 3 === 0, src);
      palette = true;
    } else assert(offset === 8 || /^[a-z]/.test(type), src + ' ' + type);
    previous = type;
    offset = next;
  }
  assert(end && data.length && (color !== 3 || (palette && depth <= 8)), src);
  const pixels = inflateSync(Buffer.concat(data), { maxOutputLength: 128 * 1024 * 1024 });
  const passes = interlaced
    ? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]]
    : [[0, 0, 1, 1]];
  let pos = 0;
  for (const [x, y, dx, dy] of passes) {
    if (x >= w) continue;
    const stride = 1 + Math.ceil(Math.ceil((w - x) / dx) * channels * depth / 8);
    for (let row = y; row < h; row += dy, pos += stride) assert(pixels[pos] <= 4, src + ' row filter');
  }
  assert.equal(pos, pixels.length, src + ' pixel data');
  return { w, h };
}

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
  const svgIds = [], tableIds = [];
  let images = 0;
  const mediaPrefix = '/data/' + id + '/media/';
  const mediaRoot = path.resolve('public/data', id, 'media');
  const referencedMedia = new Map(), hashes = new Map();
  const planned = new Map();
  if (mediaOwners[id]) {
    for (const [group, owners] of Object.entries(mediaOwners[id])) {
      const options = group === 'formulas';
      const slots = options ? ['opt-a', 'opt-b', 'opt-c', 'opt-d'] : group === 'paired' ? ['01', '02'] : ['01'];
      for (const owner of owners) {
        const name = owner.replace(/^moni\./, '').toLowerCase().replaceAll('.', '-');
        const field = options ? 'optionImages' : 'images';
        slots.forEach((slot, i) => planned.set(owner + '.' + field + '[' + i + ']', mediaPrefix + name + '-' + slot + '.png'));
      }
    }
  }
  function checkImage(im, ctx) {
    assert(im && typeof im === 'object' && !Array.isArray(im), ctx);
    assert(typeof im.src === 'string' && im.src.startsWith(mediaPrefix), ctx + ': ' + im?.src);
    const rel = im.src.slice(mediaPrefix.length);
    assert(/^(?:[\w-]+\/)*[\w-]+\.png$/.test(rel), ctx + ': ' + im.src);
    assert(typeof im.alt === 'string' && im.alt.trim(), ctx + '.alt');
    assert(Number.isInteger(im.w) && im.w > 0, ctx + '.w');
    assert(Number.isInteger(im.h) && im.h > 0, ctx + '.h');
    if (mediaOwners[id]) {
      assert.equal(im.src, planned.get(ctx), ctx);
      planned.delete(ctx);
    }
    if (!referencedMedia.has(im.src)) {
      const file = path.join(mediaRoot, rel);
      assert(fs.existsSync(file) && fs.lstatSync(file).isFile(), ctx + ' missing file: ' + file);
      const bytes = fs.readFileSync(file);
      const hash = createHash('sha256').update(bytes).digest('hex');
      assert(!hashes.has(hash), im.src + ' duplicates ' + hashes.get(hash));
      hashes.set(hash, im.src);
      referencedMedia.set(im.src, checkPng(bytes, im.src));
    }
    assert.deepEqual({ w: im.w, h: im.h }, referencedMedia.get(im.src), ctx + ' IHDR');
    images++;
  }
  function check({ questions, materials = [] }) {
    const local = new Set();
    const mathIds = new Set(questions.filter((q) => ['shuliang', 'ziliao'].includes(q.cat))
      .flatMap((q) => [q.id, q.materialId]));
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
      if (mat.images !== undefined) {
        assert(Array.isArray(mat.images) && mat.images.length, mat.id + '.images');
        if (mediaOwners[id]) assert.equal(mat.type, mat.text?.trim() ? 'mixed' : 'image', mat.id);
        mat.images.forEach((im, idx) => checkImage(im, mat.id + '.images[' + idx + ']'));
      }
    }
    for (const obj of [...materials, ...questions]) {
      if ('table' in obj || 'tables' in obj) tableIds.push(obj.id);
      if (mathIds.has(obj.id)) assert(!('svg' in obj), obj.id + ' legacy svg');
      if (obj.svg) {
        assert(/^<svg\b[^>]*>[\s\S]*<\/svg>$/.test(obj.svg.trim()), obj.id);
        assert(
          !/<(?!\/?(?:svg|g|path|polyline|circle|rect|text|polygon|ellipse|title|line)\b)|\b(?:on[\w:-]+|href|src)\s*=|url\s*\(|javascript:|&#|\\|@import/i.test(
            obj.svg,
          ),
          obj.id,
        );
        svgIds.push(obj.id);
        svgs.push(obj.svg);
      }
    }
    for (const q of questions) {
      assert(q.id && !seen.has(q.id) && q.stem.trim(), q.id);
      seen.add(q.id);
      assert.equal(q.options.length, 4, q.id);
      if (q.images !== undefined) {
        assert(Array.isArray(q.images), q.id + '.images');
        q.images.forEach((im, idx) => checkImage(im, q.id + '.images[' + idx + ']'));
      }
      if (q.explainImages !== undefined) {
        assert(Array.isArray(q.explainImages), q.id + '.explainImages');
        q.explainImages.forEach((im, idx) => checkImage(im, q.id + '.explainImages[' + idx + ']'));
      }
      if (q.optionImages != null) {
        assert(Array.isArray(q.optionImages) && q.optionImages.length === 4, q.id + '.optionImages');
        if (mediaOwners[id]) {
          assert(q.options.every((o) => o.trim()), q.id + ' missing formula text');
          q.optionImages.forEach((im, i) => assert.equal(im?.alt, '选项' + 'ABCD'[i] + '公式图，' + q.options[i], q.id));
        }
        let optImgCount = 0;
        q.optionImages.forEach((im, idx) => {
          if (im !== null) {
            checkImage(im, q.id + '.optionImages[' + idx + ']');
            optImgCount++;
          }
        });
        assert(optImgCount > 0, q.id + '.optionImages');
        assert(
          q.options.every((o, idx) => o.trim() || q.optionImages[idx] !== null) &&
            new Set(q.options.map((o, idx) => o.trim() + '\0' + (q.optionImages[idx]?.src || ''))).size === 4,
          q.id,
        );
      } else {
        assert(q.options.every((o) => o.trim()) && new Set(q.options.map((o) => o.trim())).size === 4, q.id);
      }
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
  assert.deepEqual([...planned.keys()], [], id + ' missing media slots');
  assert.deepEqual(tableIds, [], id + ' legacy tables');
  assert.deepEqual(svgIds.sort(), id === 'moni' ? ['QM08.M01', 'QM09.M01', 'moni.BS04.45'] : [], id);
  assert.deepEqual([images, referencedMedia.size], { moni: [37, 37], chongci: [9, 9], xingce: [199, 157] }[id], id);
  for (const file of fs.readdirSync(mediaRoot, { recursive: true, withFileTypes: true })) {
    if (file.isDirectory()) continue;
    const rel = path.relative(mediaRoot, path.join(file.parentPath, file.name));
    const url = mediaPrefix + rel.replaceAll('\\', '/');
    assert(file.isFile() && referencedMedia.has(url), 'unreferenced media file: ' + url);
  }
  console.log(id, {
    questions: rows.length,
    tables: tableIds.length,
    svg: svgIds.length,
    images,
    uniqueMedia: referencedMedia.size,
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
