// Read-only staging gate. Dependencies are the pinned PDF ledger and the seven original shards.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual as same } from 'node:util';

const root = fileURLToPath(new URL('../', import.meta.url));
const stage = resolve(root, 'staging/gongji-pdf-v2');
const sections = ['falv', 'makesi', 'zhengzhi', 'wenshi', 'shengqing', 'jingji', 'gongwen'];
// The release appends the seven unedited v1 lecture snapshots (excluding the frozen
// mcqs arrays), signed-off coverage ledgers and digest of the compact public aliases.
const baselineSHA = 'cf468c4aa08cad66c0c2f5adcbedea66359ab0565a71650a5412f0c79602f331';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const jsonHash = data => hash(JSON.stringify(data));
const dense = text => text.replace(/\s/gu, '');
const unstyle = text => text.replaceAll('**', '');
const cleanV1 = text => unstyle(text.replace(/\r\n?/g, '\n').replace(/\{\{|\}\}/g, ''));
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const string = v => typeof v === 'string' && !!v.trim();
const distinct = list => [...new Set(list)];
const parent = key => key.split(':')[0];
const full = cell => unstyle(cell.text) + (cell.originalMarginNote ?? '');
const rowsOf = block => [...block.headers, ...block.rows];
const num = '(?:0[1-9]|[1-9][0-9]{1,2})';

function check(ok, reason) {
  if (!ok) throw new Error(reason);
}

function fields(v, names, label) {
  check(object(v), label + ' 应为对象');
  for (const key of names) check(Object.hasOwn(v, key), label + ' 缺少字段 ' + key);
  for (const key of Object.keys(v)) check(names.includes(key), label + ' 多余字段 ' + key);
}

function list(v, label, min = 0) {
  check(Array.isArray(v) && v.length >= min, label + ' 应为数组，至少 ' + min + ' 项');
  return v;
}

function strings(v, label, min = 1) {
  list(v, label, min);
  check(v.every(string) && new Set(v).size === v.length, label + ' 含空值、非字符串或重复项');
  return v;
}

function equalSet(left, right, label) {
  check(left.length === right.length && same(new Set(left), new Set(right)),
    label + ' 不一致，缺少 ' + right.filter(x => !left.includes(x)).join(',') +
    '，多出 ' + left.filter(x => !right.includes(x)).join(','));
}

function decode(bytes, name) {
  check(!bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), name + ' 含 BOM');
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new Error(name + ' 非法 UTF-8'); }
  check(!text.includes('\r'), name + ' 只允许 LF');
  return text;
}

// JSON.parse handles syntax. Walk the original tokens as well, since parsing alone loses
// duplicate keys, escaped key aliases and the exact bytes inside the outer mcqs array.
export function parse(bytes, name) {
  const text = decode(bytes, name);
  let data;
  try { data = JSON.parse(text); }
  catch (e) { throw new Error(name + ' JSON 语法错误 ' + e.message); }
  const token = /"(?:\\.|[^"\\])*"(\s*:)?|[{}[\],:]|[^\s{}[\],:"]+/gu;
  const stack = [];
  let mcqsRaw, start, pending;
  for (const m of text.matchAll(token)) {
    const t = m[0];
    if (t[0] === '"') {
      const s = JSON.parse(m[1] ? t.slice(0, -m[1].length) : t);
      check(!/[\uD800-\uDFFF]/u.test(s), name + ' 含孤立 UTF-16 代理项');
      if (m[1]) {
        const keys = stack.at(-1);
        check(!keys.has(s), name + ' 重复键 ' + s + '，偏移 ' + m.index);
        keys.add(s);
        if (stack.length === 1) pending = s;
      }
    } else if (t === '[' || t === '{') {
      if (stack.length === 1 && t === '[' && pending === 'mcqs') start = m.index;
      stack.push(t === '{' ? new Set() : null);
    } else if (t === ']' || t === '}') {
      stack.pop();
      if (stack.length === 1 && t === ']' && start !== undefined) {
        mcqsRaw = text.slice(start, m.index + 1);
        start = undefined;
      }
    }
  }
  return { data, mcqsRaw };
}

export function loadBaseline() {
  const bytes = readFileSync(resolve(root, 'tools/gongji-pdf-baseline.json'));
  check(hash(bytes) === baselineSHA, 'gongji-pdf-baseline.json 冻结字节 SHA-256 不符');
  return parse(bytes, 'gongji-pdf-baseline.json').data;
}

export function readOriginal(sectionId, baseline = loadBaseline()) {
  check(sections.includes(sectionId), '未知板块 ' + sectionId);
  const bytes = readFileSync(resolve(root, 'public/data/gongji', sectionId + '.json'));
  const spec = baseline.sections[sectionId];
  const { data, mcqsRaw } = parse(bytes, sectionId + '.json');
  checkMcqs(spec, data, mcqsRaw);
  const section = { ...structuredClone(baseline.release.sections[sectionId].v1), mcqs: data.mcqs };
  check(hash(JSON.stringify(section, null, 2) + '\n') === spec.v1Sha256, 'v1 原件重建 SHA-256 不符');
  return { section, mcqsRaw };
}

function checkMcqs(spec, data, raw) {
  check(raw && hash(raw) === spec.mcqsRawSHA && Buffer.byteLength(raw) === spec.mcqsBytes,
    'mcqs 数组原始字节 SHA-256 不符，空白和转义也必须保留');
  list(data.units, 'units', 1);
  check(same(data.mcqs.map(({ id, unitId }) => ({ id, unitId })), spec.mcqLinks) &&
    data.mcqs.every(q => q.sectionId === spec.sectionId), 'mcqs 题号、归属或顺序变动');
  check(same(data.mcqs.filter(q => q.unitId === null).map(q => q.id), spec.orphanMcqIds),
    '通用选择题清单变动');
  check(same(data.units.map(u => [u.id, u.mcqIds]), spec.units.map(u => [u.id, u.mcqIds])),
    'unitId 或 mcqIds 顺序、归属变动');
}

function tipParts(block) {
  const lines = unstyle(block.text).split('\n');
  const firstHasBody = lines.length === block.sourceKeys.length;
  check(firstHasBody || lines.length === block.sourceKeys.length - 1, '提示块段落数或硬换行错误');
  return lines.map((text, i) => ({ text, sourceKey: block.sourceKeys[i + (firstHasBody ? 0 : 1)] }));
}

// A single, deterministic projection for all seven writers. New anchors start at 100.
// Never alias a split old row to just its first successor.
export function projectSection(base, sectionId) {
  const spec = base.sections[sectionId];
  const blocks = Object.fromEntries(spec.units.map(u => [u.id, []]));
  const tables = new Map(base.tables.map(t => [t.sourceKeys[0], t]));
  const units = new Map(spec.units.map(u => [u.id, u]));
  const taken = new Set();
  const take = (prefix, matches) => {
    let id = matches.length === 1 && matches[0].id;
    if (!id || taken.has(id)) {
      let n = 100;
      while (taken.has(prefix + n)) n++;
      id = prefix + n;
    }
    taken.add(id);
    return id;
  };
  for (const key of spec.canonicalOrder) {
    const s = base.source[key];
    const { unitId, pdfPage } = s;
    const table = tables.get(key);
    if (s.kind === 'row' && !table) continue;
    if (s.kind === 'callout' && s.tipStart !== key) continue;
    const type = table ? 'table' : s.tipStart ? 'tip' : s.level ? 'heading' : 'para';
    const keys = table ? table.sourceKeys.slice() : s.tipStart ?
      spec.canonicalOrder.filter(k => base.source[k].tipStart === key) : [key];
    const pdfPages = distinct(keys.flatMap(k => base.source[k].pdfPages));
    const candidates = units.get(unitId).v1Blocks.filter(b =>
      b.type === type && !/-b9\d$/.test(b.id) && b.candidateKeys.includes(key) &&
      b.candidateKeys.every(k => keys.includes(k)));
    const id = take(unitId + (type === 'heading' ? '-h' : '-b'), candidates);
    const block = { id, type, sourceKeys: keys, pdfPage, pdfPages, blanks: [] };
    if (table) {
      const oldRows = candidates.find(b => b.id === id)?.rows ?? [];
      const rows = keys.map(k => {
        const row = base.source[k];
        const cells = row.cells.map(c => ({ ...c }));
        return {
          id: take(id + '-r', oldRows.filter(r => same(r.candidateKeys, [k]))),
          unitId: row.unitId, sourceKeys: cells.map(c => c.sourceKey),
          pdfPage: row.pdfPage, pdfPages: row.pdfPages.slice(), gridAfter: row.gridAfter,
          blanks: [], cells
        };
      });
      Object.assign(block, {
        sourceTableId: table.sourceTableId, hasHeader: table.hasHeader, colWidths: table.colWidths.slice(),
        headers: table.hasHeader ? [rows.shift()] : [], rows
      });
    } else if (type === 'tip') {
      const title = '【' + s.kindLabel + '】';
      const text = keys.map((k, i) => i ? base.source[k].text : s.text.slice(title.length)).filter(Boolean).join('\n');
      Object.assign(block, { kind: s.kindLabel, tipKind: s.kindLabel, title, text });
    } else {
      if (type === 'heading') block.level = s.level;
      block.text = s.text;
    }
    blocks[unitId].push(block);
  }
  return blocks;
}

// The slot map is also the migration and citation address space. Ranges are UTF-16 [start,end).
export function lectureSlots(section) {
  const slots = new Map();
  const v1 = section.schemaVersion === 1;
  for (const unit of section.units) for (const b of unit.blocks) {
    const add = (slotKey, raw, row = null, key = b.sourceKeys?.[0], parts) => {
      const text = v1 ? cleanV1(raw) : unstyle(raw);
      const ranges = v1 ? [] : parts ?? [{ sourceKey: key, start: 0, end: text.length }];
      check(!slots.has(slotKey), '重复槽 ' + slotKey);
      slots.set(slotKey, { unitId: row?.unitId ?? unit.id, blockId: b.id, rowId: row?.id ?? null, slotKey, text, ranges });
    };
    if (b.type === 'para') add(b.id, b.text);
    if (b.type === 'heading') add(b.id + ':heading', b.text);
    if (b.type === 'tip') {
      if (v1) add(b.id + ':kind', b.tipKind);
      add(b.id + ':title', b.title);
      let offset = 0;
      const parts = v1 ? [] : tipParts(b).map(({ sourceKey, text }) => {
        const start = offset;
        offset += text.length + 1;
        return { sourceKey, start, end: offset - 1 };
      });
      add(b.id + ':text', b.text, null, null, parts);
    }
    if (b.type !== 'table') continue;
    if (v1) {
      add(b.id + ':title', b.caption);
      b.columns.forEach((text, i) => add(b.id + ':h:' + i, text));
    }
    for (const row of v1 ? b.rows : rowsOf(b)) {
      row.cells.forEach((cell, i) => {
        if (v1 || !cell.vContinue) add(row.id + ':c' + i, v1 ? cell : cell.text, row, cell.sourceKey);
      });
    }
  }
  return slots;
}

function location(label, page, key, blockId) {
  return [label, page ? 'P' + page : '-', key || '-', blockId || '-'].join(' / ');
}

export function context(base, sectionId) {
  let where = location(sectionId);
  return {
    at(key, blockId, page) {
      const source = typeof key === 'string' && base.source[parent(key)];
      where = location(sectionId, page ?? source?.pdfPage, key, blockId);
    },
    atText(key, blockId, expected, offset) {
      const pages = base.source[parent(key)].pdfPages;
      const pos = dense(expected.slice(0, offset)).length;
      const page = pages.find(n => base.pages[n - 1].pieces.some(p => !p.repeat &&
        p.slots.some(s => s.sourceKey === key && s.range[0] <= pos && pos < s.range[1])));
      this.at(key, blockId, page ?? pages.at(-1));
    },
    report(e) { return where + ' / ' + e.message; }
  };
}

function verifyPages(base, spec, values, ctx) {
  for (const pageNo of spec.pdfPages) {
    const page = base.pages[pageNo - 1];
    ctx.at(null, null, pageNo);
    const ledger = [], parts = [];
    for (const piece of page.pieces) {
      if (!piece.repeat) ledger.push(base.source[piece.key].sourceHash);
      for (const { sourceKey, range: [from, to] } of piece.slots) {
        const value = values.get(sourceKey);
        ctx.at(sourceKey, value?.id, pageNo);
        check(value && to <= value.text.length, '逐页投影缺少原文或页末续行');
        parts.push(value.text.slice(from, to));
      }
    }
    const text = parts.join('');
    check(jsonHash(ledger) === page.ledgerHash && hash(text) === page.sha256 &&
      [...text].length === page.visibleChars, '页面来源顺序、字数或 SHA-256 不符');
  }
}

// Fold the actual, de-styled paragraphs and cells back through both independent ledgers.
// Repeated page headers contribute to the page hash only, never to the logical hash.
function verifyLedger(base, spec, records, ctx) {
  const values = new Map();
  const keys = [...records.keys()];
  for (const [i, key] of spec.canonicalOrder.entries()) {
    const s = base.source[key];
    const entry = records.get(key);
    ctx.at(key, entry?.id);
    check(keys[i] === key && entry, '来源键缺失或顺序错误，实际为 ' + (keys[i] ?? '末尾'));
    const { id, text, cells } = entry;
    const raw = cells ? cells.map(full) : text;
    const widths = cells?.map(c => c.colspan) ?? null;
    const continues = cells?.flatMap((c, j) => c.vContinue ? [j] : []) ?? null;
    check(jsonHash([key, raw, widths, continues]) === s.sourceHash, '原段或原行 sourceHash 不符');
    check(hash(dense(cells ? raw.join('') : text)) === s.visibleSha256, '去空白 SHA-256 不符');
    if (!cells) values.set(key, { id, text: dense(text) });
    else cells.forEach((c, j) => {
      ctx.at(c.sourceKey, id);
      check(hash(raw[j]) === s.cellSha256[j], '原格 SHA-256 不符');
      values.set(c.sourceKey, { id, text: dense(raw[j]) });
    });
  }
  check(keys.length === spec.canonicalOrder.length, '出现额外来源键');
  const logical = [...values.values()].map(v => v.text).join('');
  check(hash(logical) === spec.visibleSha256 && [...logical].length === spec.counts.visibleChars,
    '板块去空白 SHA-256 或字数不符');
  verifyPages(base, spec, values, ctx);
  return logical;
}

export function checkBaseline(base) {
  const all = [], texts = [], old = new Map();
  check(same(Object.keys(base.sections), sections) && base.pages.length === 76 &&
    base.tables.length === 104 && base.sourceNotes.length === 2, '基准规模错误');
  check(same(sections.flatMap(s => base.sections[s].canonicalOrder), base.canonicalOrder),
    '分片接排与整本顺序不一致');
  for (const s of sections) {
    const ctx = context(base, s);
    try {
      const spec = base.sections[s];
      const records = new Map(spec.canonicalOrder.map(k => [k, base.source[k]]));
      texts.push(verifyLedger(base, spec, records, ctx));
      ctx.at();
      const { section } = readOriginal(s, base);
      old.set(s, section);
      all.push(...section.mcqs);
      const ids = section.units.flatMap(u => u.paikengGroups.flatMap(g => g.items.map(q => q.id)));
      check(same(ids, spec.paikengIds), '旧排坑清单变动');
      const original = lectureSlots(section);
      const expected = spec.units.flatMap(u => u.v1Blocks.flatMap(b =>
        [...b.slots, ...(b.rows ?? []).flatMap(r => r.slots)]));
      check(same([...original.keys()], expected), '旧块、行、槽清单与基准不符');
    } catch (e) { throw new Error(ctx.report(e)); }
  }
  check(hash(texts.join('')) === base.visibleSha256, '全书字面 SHA-256 不符');
  check(jsonHash(all) === base.mcqsObjectSha256 &&
    jsonHash(all.map(q => ['gongji', q.id, q.answer])) === base.answerSha256,
  '选择题对象或答案序列 SHA-256 不符');
  return old;
}

function metadata(actual, expected, skip = [], ctx, blockId) {
  fields(actual, Object.keys(expected), expected.id ?? '顶层');
  for (const key of Object.keys(expected)) {
    if (skip.includes(key)) continue;
    if (key === 'blanks') check(same(actual.blanks, []), 'blanks 必须为 []，禁止预设挖空');
    if (key === 'sourceKeys') {
      const keys = list(actual[key], key);
      const i = expected[key].findIndex((k, i) => k !== keys[i]);
      if (i >= 0) ctx.at(expected[key][i], blockId);
      check(i < 0 && keys.length === expected[key].length, 'sourceKeys 顺序或数量改变，预期 ' +
        (expected[key][i] ?? '末尾') + '，实际 ' + (keys[i < 0 ? expected[key].length : i] ?? '末尾'));
    }
    check(same(actual[key], expected[key]), key + ' 不符，预期 ' + JSON.stringify(expected[key]).slice(0, 120));
  }
}

function plain(text) {
  check(typeof text === 'string', 'text 必须为字符串');
  check(!/\{\{|\}\}/.test(text), '禁止 {{ 或 }} 预设挖空');
  const stripped = text.replace(/\*\*([^*\r\n]+)\*\*/gu, (_, body) => {
    check(body.trim(), '空白加粗');
    return body;
  });
  check(!stripped.includes('*'), '加粗标记为空、嵌套、未配对或跨行');
  return stripped;
}

function compareText(got, expected, ctx, key, id) {
  if (got === expected) return;
  let n = 0;
  while (got[n] === expected[n]) n++;
  ctx.atText(key, id, expected, n);
  const excerpt = s => JSON.stringify(s.slice(Math.max(0, n - 5), n + 12));
  const reason = got[n] === '\n' || expected[n] === '\n' ? '硬换行 LF 不符' : '字面不符';
  throw new Error(reason + '，UTF-16 偏移 ' + n + '，预期 ' + excerpt(expected) + '，实际 ' + excerpt(got));
}

function checkBlock(actual, expected, records, safeNotes, ctx) {
  const { id, sourceKeys: keys, type } = expected;
  ctx.at(keys[0], id);
  check(actual && actual.id === id, '缺少原块或块次序错误，实际 ' + (actual?.id ?? '末尾'));
  metadata(actual, expected, ['text', 'headers', 'rows'], ctx, id);
  if (type === 'table') {
    for (const part of ['headers', 'rows']) {
      const rows = list(actual[part], part);
      for (const [n, row] of expected[part].entries()) {
        const k = parent(row.sourceKeys[0]);
        ctx.at(k, id);
        const r = rows[n];
        check(r && r.id === row.id, '缺少、合并或错序的原行 ' + row.id + '，实际 ' + (r?.id ?? '末尾'));
        metadata(r, row, ['cells'], ctx, id);
        list(r.cells, 'cells');
        row.cells.forEach((cell, j) => {
          ctx.at(cell.sourceKey, id);
          const c = r.cells[j];
          check(c?.sourceKey === cell.sourceKey, '原格缺失或错序 ' + row.id + ':c' + j);
          metadata(c, cell, ['text']);
          compareText(plain(c.text), cell.text, ctx, cell.sourceKey, id);
          // Only the precise two cells already matched against the pinned PDF can be exempt.
          if (Object.hasOwn(cell, 'originalMarginNote')) safeNotes.add(c);
        });
        check(r.cells.length === row.cells.length, '行末多余格位 ' + r.id);
        records.set(k, { id, cells: r.cells });
      }
      check(rows.length === expected[part].length, part + ' 多余行 ' + rows[expected[part].length]?.id);
    }
    return;
  }
  const text = plain(actual.text);
  if (type === 'tip') {
    const segments = new Map(tipParts(actual).map(p => [p.sourceKey, p.text]));
    const wanted = new Map(tipParts(expected).map(p => [p.sourceKey, p.text]));
    for (const [i, k] of keys.entries()) {
      ctx.at(k, id);
      const prefix = i ? '' : actual.title;
      const value = prefix + (segments.get(k) ?? '');
      compareText(value, prefix + (wanted.get(k) ?? ''), ctx, k, id);
      records.set(k, { id, text: value });
    }
  } else {
    compareText(text, expected.text, ctx, keys[0], id);
    records.set(keys[0], { id, text });
  }
}

function screenshots(section, records, ctx) {
  const lines = (k, j) => {
    const r = records.get(k);
    ctx.at(k + ':' + j, r?.id);
    return full(r.cells[j]).split('\n');
  };
  const ordered = [...records.keys()];
  const run = (start, n, prefix = 'p') => Array.from({ length: n }, (_, i) => prefix + (start + i));
  const anchor = ordered.indexOf('p251');
  ctx.at('p262', records.get('p262')?.id);
  check(same(ordered.slice(anchor, anchor + 24), [...run(251, 12), ...run(0, 11, '46.'), 'p263']) &&
    section.units[3].continuousWithPrev && records.get('p262').text === '（二）关键表述' &&
    !section.units.some(u => u.blocks.some(b => b.id === 'gj-zz-u03-b91')),
  'P31 十个明确、关键表述、整表 46、p263 必须原位接排，禁插旧补块');
  for (const k of ['46.4', '46.9']) check(lines(k, 1).length === 2, '应有两个原段');
  const four = lines('46.10', 1);
  check(four.length === 4 && ['安全', '发展', '文明', '治理'].every((v, i) =>
    four[i].includes('全球' + v + '倡议')) &&
    four[3].includes('2025年9月1日，习近平在“上海合作组织+”会议的讲话中提出') &&
    four[3].includes('五个方面'), 'P31–32 四大倡议四段及跨页原句不完整');
  const tables = section.units.flatMap(u => u.blocks.filter(b => b.type === 'table'));
  const poetry = tables.find(b => b.sourceTableId === 43);
  ctx.at('43.0', poetry.id);
  check(poetry.rows.length === 22 && poetry.rows.every((r, i) =>
    r.pdfPage === (i < 18 ? 28 : 29) && !r.cells.some(c => c.text.includes('/'))),
  'P28–29 必须有 18 + 4 个独立诗词行');
  [3, 4, 8, 6].forEach((n, i) => {
    check(lines('42.' + (i + 1), 2).length === n, '毛泽东思想著作栏应有 ' + n + ' 个硬分段');
  });
}

function verifyLecture(base, spec, old, data, ctx) {
  metadata(data, { ...old, schemaVersion: 2 }, ['stats', 'units', 'mcqs']);
  const drafts = projectSection(base, spec.sectionId);
  const records = new Map(), safeNotes = new WeakSet();
  for (const [i, ref] of spec.units.entries()) {
    const unit = data.units[i];
    ctx.at(ref.firstSourceKey, ref.id);
    metadata(unit, { ...old.units[i], pdfPages: ref.pdfPages, continuousWithPrev: ref.continuousWithPrev },
      ['blocks', 'paikengGroups']);
    const blocks = list(unit.blocks, 'blocks');
    const expected = drafts[ref.id];
    expected.forEach((b, j) => checkBlock(blocks[j], b, records, safeNotes, ctx));
    if (blocks.length > expected.length) {
      const extra = blocks[expected.length];
      ctx.at(extra?.sourceKeys?.[0], extra?.id);
      throw new Error('单元多余块，禁止插入网站标题、重复补段或练习');
    }
  }
  verifyLedger(base, spec, records, ctx);
  if (spec.sectionId === 'zhengzhi') screenshots(data, records, ctx);
  ctx.at();
  return safeNotes;
}

function scan(value, safeNotes, path = '') {
  if (typeof value === 'string') {
    const dirty = /bs202407|biguo368|书中无答案|待补充答案|\uFFFD|u-\d+-b-\d+|[\u202A-\u202E\u2066-\u2069\u0000-\u0009\u000B-\u001F\u007F\uFEFF]/iu;
    check(!dirty.test(value) && !dirty.test(dense(unstyle(value))), path + ' 包含脏数据或控制字符');
  } else if (value && typeof value === 'object') {
    for (const [key, v] of Object.entries(value)) {
      if (key === 'originalMarginNote' && safeNotes.has(value)) continue;
      scan(v, safeNotes, path + '/' + key);
    }
  }
}

function resolveSlot(slots, slotKey, blockId, sourceKey, ctx) {
  ctx.at(sourceKey, blockId);
  const slot = slots.get(slotKey);
  check(slot && slot.blockId === blockId, '无此正文槽或块归属错误 ' + slotKey);
  const range = slot.ranges.find(r => r.sourceKey === sourceKey);
  check(range && range.end > range.start, '来源不属于有效正文槽 ' + slotKey);
  return { slot, range };
}

function evidenceIndex(data, slots) {
  const scope = new Map();
  for (const u of data.units) for (const b of u.blocks) {
    scope.set(b.id, new Set(b.type === 'table' ? rowsOf(b).map(r => r.unitId) : [u.id]));
  }
  const sources = new Map();
  for (const slot of slots.values()) for (const r of slot.ranges) {
    if (r.end > r.start) sources.set(r.sourceKey, { blockId: slot.blockId, units: scope.get(slot.blockId) });
  }
  return sources;
}

function checkSources(item, index, ctx) {
  for (const k of strings(item.sourceKeys, item.id + ' sourceKeys', item.isExtended ? 0 : 1)) {
    const source = index.get(k);
    ctx.at(k, source?.blockId);
    check(source?.units.has(item.unitId), item.id + ' 证据不在本单元或共享表');
  }
}

function unique(text, quote) {
  const start = text.indexOf(quote);
  return start >= 0 && start === text.lastIndexOf(quote);
}

function checkItem(q, u, previous, slots, index, ctx) {
  const label = q.id;
  const names = ['id', 'unitId', 'isCorrect', 'text', 'right', 'note', 'sources', 'spans', 'sourceKeys', 'kpIds'];
  if (!q.isCorrect) names.push('wrong', 'wrongPhrase', 'corrections');
  if (q.isExtended) names.push('isExtended', 'extensionNote');
  fields(q, names, label);
  check(q.unitId === u.id && typeof q.isCorrect === 'boolean', label + ' 单元归属或正误类型错误');
  check([q.text, q.right, q.note].every(string), label + ' 题面、正解、说明均须非空');
  strings(q.sources, label + ' sources');
  if (previous) {
    check(u.paikengIds.includes(label) && q.isCorrect === previous.isCorrect && q.text === previous.text,
      label + ' 不得将旧题 ID 复用于其他单元、命题或正误');
  }
  if (q.isCorrect) check(q.right === q.text, label + ' 对题 right 必须等于 text');
  else {
    check(q.wrong === q.text && q.right !== q.text && [...q.wrong].length <= 40,
      label + ' 错题须 wrong=text、right 不同、题面至多 40 码点');
    check(string(q.wrongPhrase) && [...q.wrongPhrase].length <= 40 && unique(q.text, q.wrongPhrase),
      label + ' wrongPhrase 须唯一且不超过 40 码点');
    strings(q.corrections, label + ' corrections');
    check(q.corrections.every(c => dense(c) !== dense(q.wrongPhrase)), label + ' 纠正不能等于错项自身');
    check(previous || q.corrections.some(c => q.text.replace(q.wrongPhrase, () => c) === q.right),
      label + ' 需有纠正可逐字替换为 right');
  }
  checkSources(q, index, ctx);
  if (q.isExtended) {
    check(q.isExtended === true && previous && string(q.extensionNote) &&
      q.extensionNote.includes('讲义外') && string(q.extensionNote.replace(/讲义外|[，。；、：\s]/gu, '')) &&
      same(q.kpIds, []) && same(q.spans, []), label + ' 仅可将已核实旧题作为讲义外拓展，须注明依据且不占覆盖');
    return;
  }
  strings(q.kpIds, label + ' kpIds');
  const quotes = new Set();
  for (const span of list(q.spans, label + ' spans', 1)) {
    fields(span, ['blockId', 'slotKey', 'sourceKey', 'quote'], label + ' span');
    const { sourceKey, blockId, slotKey, quote } = span;
    const { slot, range } = resolveSlot(slots, slotKey, blockId, sourceKey, ctx);
    check(string(quote), label + ' 引文为空');
    const at = slot.text.indexOf(quote);
    check(at >= 0, label + ' 引文失配 ' + slotKey);
    check(at === slot.text.lastIndexOf(quote), label + ' 引文重复命中 ' + slotKey);
    check(at >= range.start && at + quote.length <= range.end, label + ' 引文不在指定来源范围 ' + slotKey);
    const identity = JSON.stringify([slotKey, quote]);
    check(!quotes.has(identity), label + ' 重复引文');
    quotes.add(identity);
  }
  equalSet(q.sourceKeys, distinct(q.spans.map(s => s.sourceKey)), label + ' 引文与来源');
}

function verifyPractice(base, spec, old, data, slots, ctx) {
  const index = evidenceIndex(data, slots);
  const prior = new Map(old.units.flatMap(u => u.paikengGroups.flatMap(g => g.items.map(q => [q.id, q]))));
  const items = new Map(), groups = new Set(), claims = new Set();
  for (const [i, u] of spec.units.entries()) {
    ctx.at(u.firstSourceKey, u.id);
    const idPattern = new RegExp('^' + u.id.split('-u')[0] + '-pk' + num + '$');
    const groupPattern = new RegExp('^' + u.id + '-g' + num + '$');
    const pool = [];
    for (const group of list(data.units[i].paikengGroups, 'paikengGroups', 1)) {
      fields(group, ['id', 'title', 'items'], '排坑组');
      check(string(group.title) && string(group.id) && groupPattern.test(group.id) && !groups.has(group.id),
        '排坑组 ID 或标题无效 ' + group.id);
      groups.add(group.id);
      for (const q of list(group.items, group.id + ' items', 1)) {
        ctx.at(u.firstSourceKey, u.id);
        check(string(q?.id) && idPattern.test(q.id) && !items.has(q.id), '排坑 ID 非法或重复 ' + q?.id);
        checkItem(q, u, prior.get(q.id), slots, index, ctx);
        const claim = dense(unstyle(q.text)).replace(/[。！？.!?]+$/u, '');
        check(claim && !claims.has(claim), q.id + ' 重复或空命题');
        items.set(q.id, q);
        claims.add(claim);
        pool.push(q);
      }
    }
    ctx.at(u.firstSourceKey, u.id);
    for (const id of u.paikengIds) check(items.has(id), '缺失旧排坑 ' + id);
    check(pool.length >= u.goal, '排坑配额不足 ' + pool.length + '/' + u.goal);
    check(new Set(pool.map(q => q.isCorrect)).size === 2, '每单元须同时有正误题');
    check(pool.some(q => !q.isExtended), '本单元缺少正本题');
  }
  const stats = { units: spec.units.length, blocks: data.units.reduce((n, u) => n + u.blocks.length, 0),
    blanks: 0, paikeng: items.size, mcqs: spec.counts.mcqs };
  ctx.at();
  check(same(data.stats, stats), 'stats 错误，预期 ' + JSON.stringify(stats));
  if (spec.sectionId === 'zhengzhi') practiceScreenshots(base, items, index, ctx);
  return { items, index };
}

function practiceScreenshots(base, items, index, ctx) {
  const covered = new Map();
  for (const q of items.values()) for (const s of q.spans) {
    const k = parent(s.sourceKey);
    if (!covered.has(k)) covered.set(k, new Set());
    covered.get(k).add(q.id);
  }
  const poems = new Set();
  for (const [table, n] of [[43, 22], [46, 10]]) for (let i = 1; i <= n; i++) {
    const k = table + '.' + i;
    ctx.at(k, index.get(k + ':0')?.blockId);
    check(covered.has(k), '原行缺少排坑引证');
    if (table === 43) {
      const individual = [...covered.get(k)].find(id => items.get(id).sourceKeys.every(key =>
        !key.startsWith('43.') || parent(key) === k));
      check(individual, '每首诗词需有独立判断');
      poems.add(individual);
    }
  }
  check(poems.size === 22, '诗词逐首判断不足 22 道');
  const key = '46.10:1';
  ctx.at(key, index.get(key).blockId);
  const lines = base.source['46.10'].cells[1].text.split('\n');
  const quotes = [...items.values()].flatMap(q => q.spans.filter(s => s.sourceKey === key).map(s => s.quote));
  for (const [i, line] of lines.entries()) {
    check(quotes.some(q => line.includes(q) || q.includes(line)), '四大倡议第 ' + (i + 1) + ' 段缺少排坑引证');
  }
}

function verifyPoints(map, practice, ctx) {
  const { index, items } = practice;
  const points = new Map(), labels = new Set();
  for (const p of list(map.corePoints, 'corePoints', 1)) {
    fields(p, ['id', 'unitId', 'label', 'sourceKeys', 'paikengIds'], '核心知识点');
    checkSources(p, index, ctx);
    check(string(p.id) && new RegExp('^' + p.unitId + '-kp' + num + '$').test(p.id) &&
      !points.has(p.id), '知识点 ID 不合法或重复 ' + p.id);
    check(string(p.label) && !labels.has(p.unitId + dense(p.label)), p.id + ' 知识点名称为空或单元内重复');
    labels.add(p.unitId + dense(p.label));
    points.set(p.id, p);
    const witnessed = new Set();
    for (const id of strings(p.paikengIds, p.id + ' paikengIds')) {
      const q = items.get(id);
      check(q && q.unitId === p.unitId && !q.isExtended && q.kpIds.includes(p.id),
        p.id + ' 缺失对应普通题或反向关联 ' + id);
      check(q.sourceKeys.some(k => p.sourceKeys.includes(k)), p.id + ' 与 ' + id + ' 无共同来源');
      q.sourceKeys.forEach(k => witnessed.add(k));
    }
    for (const k of p.sourceKeys) {
      ctx.at(k, index.get(k).blockId);
      check(witnessed.has(k), p.id + ' 核心点证据未覆盖');
    }
  }
  for (const q of items.values()) for (const id of q.kpIds) {
    ctx.at(q.sourceKeys[0], q.spans[0].blockId);
    check(points.get(id)?.paikengIds.includes(q.id), q.id + ' 缺少反向知识点 ' + id);
  }
}

function sliceRange(value, text, label) {
  check(Array.isArray(value) && value.length === 2 && value.every(Number.isSafeInteger) &&
    value[0] >= 0 && value[0] < value[1] && value[1] <= text.length, label + ' UTF-16 区间无效');
  const part = text.slice(...value);
  check(string(part) && !/[\uD800-\uDFFF]/u.test(part) && unique(text, part),
    label + ' 区间为空、切断代理对或引文不唯一，请延长上下文或用 review');
  return part;
}

function checkTarget(t, before, slots, ctx) {
  const names = ['newBlockId', 'newRowId', 'newSlotKey', 'sourceKey', 'mode'];
  if (t?.mode === 'range') names.push('oldRange', 'newRange');
  fields(t, names, before.slotKey + ' 去向');
  const { slot, range } = resolveSlot(slots, t.newSlotKey, t.newBlockId, t.sourceKey, ctx);
  check(slot.rowId === t.newRowId, before.slotKey + ' 目标行不属于该槽');
  if (t.mode === 'exact') {
    check(before.text === slot.text && range.start === 0 && range.end === slot.text.length,
      before.slotKey + ' 整槽引文不相等或跨来源，请按实际情况使用 range 或 review');
  } else if (t.mode === 'range') {
    const left = sliceRange(t.oldRange, before.text, before.slotKey);
    const right = sliceRange(t.newRange, slot.text, t.newSlotKey);
    check(left === right && t.newRange[0] >= range.start && t.newRange[1] <= range.end,
      before.slotKey + ' 区间引文不相等或超出目标来源');
  } else check(t.mode === 'review', before.slotKey + ' 未知迁移模式');
}

function verifyMappings(spec, old, slots, map, ctx) {
  const before = lectureSlots(old), seen = new Set(), destinations = new Map();
  const legacy = new Map(spec.units.flatMap(u => u.v1Blocks.map(b => [b.id, b])));
  const anchor = block => block?.candidateKeys[0] ?? block?.rows?.[0]?.candidateKeys[0];
  for (const m of list(map.mappings, 'mappings', 1)) {
    const block = legacy.get(m?.oldBlockId);
    ctx.at(anchor(block), m?.oldBlockId);
    fields(m, ['unitId', 'oldBlockId', 'oldRowId', 'oldSlotKey', 'targets'], '旧槽映射');
    const slot = before.get(m.oldSlotKey);
    check(slot && !seen.has(m.oldSlotKey) && slot.blockId === m.oldBlockId &&
      slot.rowId === m.oldRowId && slot.unitId === m.unitId, '重复、缺失或错误的旧槽归属 ' + m.oldSlotKey);
    seen.add(slot.slotKey);
    if (!destinations.has(slot.blockId)) destinations.set(slot.blockId, new Set());
    const targets = new Set(), automatic = [];
    for (const t of list(m.targets, m.oldSlotKey + ' targets', 1)) {
      checkTarget(t, slot, slots, ctx);
      if (t.mode !== 'review') {
        const [a, b] = t.oldRange ?? [0, slot.text.length];
        check(automatic.every(([x, y]) => b <= x || y <= a),
          slot.slotKey + ' 自动迁移旧区间重叠，须先消歧或标记 review');
        automatic.push([a, b]);
      }
      const key = JSON.stringify([t.newSlotKey, t.sourceKey, t.oldRange, t.newRange]);
      check(!targets.has(key), slot.slotKey + ' 重复去向');
      targets.add(key);
      destinations.get(slot.blockId).add(parent(t.sourceKey));
    }
    if (m.oldBlockId === 'gj-zz-u01-b05' && slot.rowId) {
      const row = block.rows.find(r => r.id === slot.rowId);
      const idx = row.slots.indexOf(slot.slotKey);
      for (const k of row.candidateKeys) {
        ctx.at(k + ':' + idx, slot.blockId);
        check(m.targets.some(t => t.sourceKey === k + ':' + idx), '旧诗词两列需分别拆行 ' + slot.slotKey);
      }
    }
  }
  for (const slot of before.values()) {
    const b = legacy.get(slot.blockId);
    ctx.at(b.rows?.find(r => r.id === slot.rowId)?.candidateKeys[0] ?? anchor(b), slot.blockId);
    check(seen.has(slot.slotKey), '遗漏旧块、行或槽映射 ' + slot.slotKey);
  }
  for (const b of legacy.values()) if (/-b9\d$/.test(b.id)) {
    for (const k of b.candidateKeys) {
      ctx.at(k, b.id);
      check(destinations.get(b.id)?.has(k), '旧 b9x 补块缺少拆解去向 ' + k);
    }
  }
}

export function verifyPair(base, spec, old, raw, mapping, ctx) {
  const id = spec.sectionId;
  const { data, mcqsRaw } = parse(raw, id + '.json');
  check(object(data), '分片顶层须为对象');
  checkMcqs(spec, data, mcqsRaw);
  const safeNotes = verifyLecture(base, spec, old, data, ctx);
  scan(data, safeNotes);
  const slots = lectureSlots(data);
  const practice = verifyPractice(base, spec, old, data, slots, ctx);
  ctx.at();
  const { data: map } = parse(mapping, 'map-' + id + '.json');
  fields(map, ['schemaVersion', 'sectionId', 'v1Sha256', 'mappings', 'corePoints', 'reviewedBy', 'selfAuditPassed'], '映射');
  check(map.schemaVersion === 2 && map.sectionId === id && map.v1Sha256 === spec.v1Sha256,
    '映射版本、板块或 v1 指纹不符');
  check(string(map.reviewedBy) && map.selfAuditPassed === true, '缺少内容组署名或自审未通过');
  scan(map, safeNotes);
  verifyMappings(spec, old, slots, map, ctx);
  verifyPoints(map, practice, ctx);
  return { ...data.stats, points: map.corePoints.length, slots: map.mappings.length };
}

function options(args) {
  const selected = new Set();
  let partial = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--allow-missing') partial = true;
    else if (args[i] === '--section') {
      const id = args[++i];
      check(sections.includes(id), '未知或缺少板块，须为 ' + sections.join(', '));
      selected.add(id);
    } else throw new Error('未知参数 ' + args[i]);
  }
  return { selected: selected.size ? [...selected] : sections, partial: partial && !selected.size };
}

function main(args) {
  const { selected, partial } = options(args);
  const base = loadBaseline();
  decode(readFileSync(resolve(stage, 'SCHEMA.md')), 'SCHEMA.md');
  const old = checkBaseline(base);
  const c = base.counts;
  console.log('PDF 基准通过', c.bodyPages, '页', c.paragraphs, '段', c.tables, '表', c.rows, '行',
    c.cells, '格位', c.hardBreaks, '处格内 LF，v1', c.units, '单元', c.paikeng, '排坑',
    c.mcqs, '选择题原始字节、挂接及答案冻结通过');
  let failed = 0, passed = 0, goals = 0, practice = 0, points = 0;
  const missing = [];
  for (const id of selected) {
    const ctx = context(base, id);
    const spec = base.sections[id];
    goals += spec.counts.goal;
    try {
      const source = resolve(stage, id + '.json');
      const map = resolve(stage, 'map-' + id + '.json');
      if (partial && !existsSync(source) && !existsSync(map)) {
        missing.push(id);
        continue;
      }
      check(existsSync(source), '缺少 ' + id + '.json');
      check(existsSync(map), '缺少 map-' + id + '.json');
      const stats = verifyPair(base, spec, old.get(id), readFileSync(source), readFileSync(map), ctx);
      console.log('PASS', id, stats.blocks, '块', stats.slots, '旧槽', stats.paikeng, '排坑',
        stats.points, '核心点，未覆盖 0，预设空 0');
      passed++;
      practice += stats.paikeng;
      points += stats.points;
    } catch (e) {
      failed++;
      console.error('ERROR ' + ctx.report(e));
    }
  }
  if (missing.length) console.log('待交付', missing.join(', '));
  console.log('通过 ' + passed + '/' + selected.length + '，排坑 ' + practice + '/' + goals +
    '，已核核心点 ' + points + '，错误 ' + failed);
  if (failed) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)); }
  catch (e) {
    console.error('ERROR ' + (e.message.includes(' / ') ? '' : location('baseline') + ' / ') + e.message);
    process.exitCode = 1;
  }
}
