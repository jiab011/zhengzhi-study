// Run from repository root with the extraction batches present in staging/.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import '../public/assets/js/core/quiz-cats.js';
import './build-pool-zhengzhi.mjs';
const read = (f) => JSON.parse(fs.readFileSync(f));
function write(f, data) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(data, null, /manifest|module.json|index.json/.test(f) ? 2 : 0) + '\n');
}
// Ordered by the requested quantity, before incidental terms in the method.
const rules = {
  ziliao: {
    jiqi: /^综合分析|^简单|^基期量|^基期和差|基期差额|隔年基期|分期基期量|分月基期|等差数列|递推现期|还原日均|下降率与基期/,
    lv: /反推部分增长率|增长率直接比较/,
    pingjun: /倍数|平均|月均|人均国内/,
    bili: /比重|比值|普及率/,
    liang: /增长量|增量/,
  },
  shuliang: {
    gongcheng: /工程|效率|牛吃草/,
    xingcheng: /行程|相遇|追及|地铁/,
    pailie: /排列|概率|组合/,
    zuiyou: /^最值|最大值|容斥|^二次函数|统筹/,
    jingji: /利润|折扣|计价|计费|复利|浓度|收支|促销/,
    jihe: /几何|三角形|多边形/,

    fangcheng: /方程|平均数|盈亏|年龄|数列|余数|周期|整除|递推/,
  },
};
function sub({ cat, rawTopic: t, sub }) {
  if (!rules[cat]) return sub ? (sub.includes('.') ? sub : cat + '.' + sub) : null;
  for (const [key, re] of Object.entries(rules[cat])) if (re.test(t)) return cat + '.' + key;
  if (cat === 'ziliao' && /增长率|增速|同比|环比/.test(t)) return 'ziliao.lv';
  throw Error(t);
}
const notes = {
  'BS07.42': '原卷选 A，条件不足，详见反例。',
  'QM03.43': '原卷选 D，A 也无法必然推出。',
  'JS02.48': '原答案行误标 A，按解析及复算取 B。',
  'JS06.14': '③原文缺“中国”二字，原解析按完整名称判定。',
};
const ids = (a) => a.map((q) => q.id);
for (const [moduleId, expected] of Object.entries({ moni: 1700, chongci: 300, xingce: 834 })) {
  const out = 'public/data/' + moduleId + '/',
    save = (f, x) => write(out + f, x);
  const batches = fs
    .globSync('staging/' + moduleId + (moduleId === 'xingce' ? '/*-part*.json' : '/**/p*.json'))
    .sort()
    .map(read);
  const materials = batches
    .flatMap((b) => b.materials || [])
    .map(({ paragraphs, ...m }) => ({ ...m, text: m.text || paragraphs?.join('\n') || '' }));
  const papers = [],
    questions = [];
  for (const { paperCode, paperId, title, durationMin, scoring, questions: raw } of batches) {
    const rows = raw.map(({ explanation, ...q }, i) => {
      q.id ??= 'moni.' + paperCode + '.' + q.paperNo;
      if (paperCode || paperId) {
        assert.equal(q.paperNo ?? q.origNo, i + 1);
        q.paperId = paperCode || paperId;
        q.origNo = i + 1;
      }
      q.sub = sub(q);
      q.explain ??= explanation;
      q.tags ??= [];
      const note = notes[paperCode + '.' + q.paperNo];
      if (note) Object.assign(q, { needsVerify: true, verifyNote: note });
      if (q.verifyNote) q.explain += '\n**复核提示** ' + q.verifyNote;
      return q;
    });
    questions.push(...rows);
    if (paperId) {
      const file = 'papers/' + paperId.slice(3) + '.json';
      const meta = { id: paperId, title, durationMin, scoring, count: rows.length, file };
      papers.push(meta);
      save(file, {
        ...meta,
        questions: rows,
        materials: materials.filter((m) => rows.some((q) => q.materialId === m.id)),
      });
    }
  }
  assert.equal(questions.length, expected);
  const categories = ZZQuizCats.list().filter((c) => moduleId !== 'xingce' || c.group === 'xingce');
  for (const c of categories) {
    const rows = questions.filter((q) => q.cat === c.id);
    c.count = rows.length;
    for (const s of c.subs) s.count = rows.filter((q) => q.sub === s.id).length;
    if (!papers.length) {
      c.file = c.id + '.json';
      const grouped = [...Map.groupBy(rows, (q) => q.materialId || q.id).values()].flat();
      save(c.file, {
        questions: grouped,
        materials: materials.filter((m) => rows.some((q) => q.materialId === m.id)),
      });
    }
  }
  const manifest = { moduleId, total: questions.length, categories };
  if (papers.length) {
    manifest.papersIndex = 'papers/index.json';
    save(manifest.papersIndex, papers);
    manifest.shards = papers;
  }
  if (moduleId === 'moni') {
    manifest.paperCount = batches.length;
    manifest.pools = { zhengzhi: { count: 200, file: 'pool-zhengzhi.json' } };
    const seen = new Map(),
      aliases = {};
    for (const q of questions) {
      const key = JSON.stringify([q.stem, ...q.options, q.answer, q.materialId])
        .normalize('NFKC')
        .replace(/[\s，。、“”‘’：,.:]/gu, '');
      const prev = seen.get(key);
      if (prev && prev.paperId.slice(0, 2) !== q.paperId.slice(0, 2)) aliases[q.id] = prev.id;
      else seen.set(key, q);
    }
    save('aliases.json', aliases);
    console.log({ aliases });
  }
  if (moduleId === 'xingce') {
    manifest.books = ['wen', 'li'].map((id) => {
      const rows = questions.filter((q) => q.book === id).sort((a, b) => a.bookOrder - b.bookOrder);
      return {
        id,
        title: id === 'wen' ? '行测文' : '行测理',
        count: rows.length,
        chapters: Object.values(Object.groupBy(rows, (q) => q.chapterId)).map((g) => ({
          id: g[0].chapterId,
          title: g[0].chapterTitle,
          ids: ids(g),
        })),
      };
    });
  }
  save('manifest.json', manifest);
  const dir = 'public/modules/' + moduleId + '/',
    mod = read(dir + 'module.json');
  mod.totals.questions = questions.length;
  if (papers.length || manifest.paperCount) mod.totals.papers = papers.length || manifest.paperCount;
  for (const s of mod.stats) s.total = mod.totals[s.key];
  write(dir + 'module.json', mod);
  const f = dir + 'progress.js';
  if (moduleId === 'moni')
    fs.writeFileSync(
      f,
      fs
        .readFileSync(f, 'utf8')
        .replace(
          /const aliases = .*; \/\/ generated by merge-quiz-banks/,
          'const aliases = ' +
            JSON.stringify(read(out + 'aliases.json')) +
            '; // generated by merge-quiz-banks',
        ),
    );
  fs.writeFileSync(
    f,
    fs
      .readFileSync(f, 'utf8')
      .replace(/(key === '(questions|papers)'.*?\?\? )\d+/g, (_, prefix, k) => prefix + mod.totals[k]),
  );
}
