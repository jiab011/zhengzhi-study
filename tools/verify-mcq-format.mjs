// node tools/verify-mcq-format.mjs [--allow-missing | --shard gongji/makesi --shard chongci/papers/p01]
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { parse as parseStrict } from './verify-gongji-pdf-staging.mjs';
import { buildManifest } from './gongji-manifest.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { checkOffline, offline, readJson, readShard, zhengzhiQuestions } from './build-mcq-explanations-offline.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const absolute = file => path.join(root, file);
const exists = file => fs.existsSync(absolute(file));
const bytes = file => fs.readFileSync(absolute(file));
const sha = buffer => createHash('sha256').update(buffer).digest('hex');
const hashJson = obj => sha(JSON.stringify(obj));
const sourceFile = key => 'public/data/' + key + '.json';
const shardFile = key => 'public/modules/' + key.replace('/', '/explanations/') + '.json';

// Appendix A. Insertion order below is part of the contract, independent of disk traversal.
const answers = {
  gongji: '7f33480e447a32aabdd2237e2d3543f4d179b995d1aa8a65f4870533b60c06a3',
  zhengzhi: '615b2e40fb184fbc49c81598be25adc9f99a040a123005ad5e380d017f66e52d',
  moni: 'c5e2267056879872487545edb76cab41fc18ac867de7d9953cc3d9e6da2f88a5',
  chongci: 'a4bc938a4cea76e0a8b78c3eaaddfa5f506bbaedb64d496ba895d479981fd54a',
  xingce: 'acdae329d445b6f6b37b3dd0854ef39fc1bd9eee261c39fb26fe29f36393004b',
  all: 'fc1d33d0299c033fc7df1e734fbc4b7e4d06ab45279819de6451da20d32cb025',
};
const full = '6ec38701acd6c97f22a8f09ea935afd31ae995c87fc5fe3abb3ad19bd85083a9';
const stripped = '01594bc7eac5fd9fd88b363ba4615af0d16bb30f7735cf5a5b01eda6668b8292';

// Byte fingerprints also protect per-shard checks, materials, aliases, manifests,
// the political theory mirror and PNGs (sorted [relative filename, SHA-256] pairs).
// Gongji hashes cover the raw top-level mcqs token span. Other banks are whole files.
const sources = {
  'gongji/falv': '7570500c89af8c5a4999726c14bf08803d04440abe2047483d08527a198f6a7f',
  'gongji/makesi': '216a3eda7651663c1a4fbf7f10b21edd042b7f1f5759d9aed94959acf558deec',
  'gongji/zhengzhi': 'd39d449d5867e1040ab5045db4225458da7cd46ace2524fe40712d944500318e',
  'gongji/wenshi': '75cb1b3b0f42ada20ee37df536dae19865e4819a7939a13270bd04586fd2a8c4',
  'gongji/shengqing': '64156f2fe5530ebc8a1e545eec254af9c9d338d6aa22f784aa9cf417e3702c6b',
  'gongji/jingji': 'af1e03e9fa7de2440d7584ce31b68ab0f97bb2c27dbb8b367a212b9ed339a080',
  'gongji/gongwen': '2353f84c10250a9ee236a4d94cc34aef90bb4c50cb2283bf8e6d9d603ace4383',
  'zhengzhi/zhengzhi': '11ce74a39e68b89e5c0532ea80191b35d30a3658c4ac57d8ea1973e7be06579e',
  'moni/falv': 'fa81d2e64ea1655ba8cdf22326500359fb4a4cb2ff595c540af1e0ec30a4ee4a',
  'moni/makesi': '65df27277a6528a1ae94e55db734c5201025f5192f82befe34089500449163f0',
  'moni/zhengzhi': '4df3d816328172372e2dfd825a75bb344615d9fdd9abd18ae1583ba9e895c48d',
  'moni/wenshi': 'e8d8d3b512ee017a1c6f30f9ee32f400b074d08b77c667b4765d78b56fea840e',
  'moni/shengqing': 'ec62763fe309f0c9395d2b6870289a518b63f3cc5e2367c21ab4ba2e9580f887',
  'moni/jingji': '48cd4157716f55a3a6995f5ec97071604478aee0e2856dac0e51a31b1b215e8c',
  'moni/gongwen': 'bacc7b4f9da3967737df4578e2423e29e71552543b8acff89992615fc526484c',
  'moni/yanyu': '54ae1d64ce6c8ab79f3653db2a8dea6712dd9c0ad37ebf396999c7306d26cd9c',
  'moni/luoji': '37a6f74efc5973c86501d235704548eb6b24b5c6d64b2a8745b220eec13acf25',
  'moni/ziliao': '848ed8fb0ce6070352ef1824f701d5e1920cb6528b18c62f452786d4380f7c1d',
  'moni/shuliang': 'fe4a66d76c6224cfbfd221d86dbdc5e6368e90a9b064ca98a5057371a224a979',
  'chongci/papers/p01': '5b362f2e8486bb24181d4f2f6d96dc3586d1a06cd363ae9cd79ba1b169e68bf3',
  'chongci/papers/p02': 'a806ca15f77ff064fb3e4ee45651ffc5f8174881efd345e70137458bab04d89c',
  'chongci/papers/p03': '3f3984a90adc7a775e14a24272e71c348c2b3b5ecdbfa2ffbc5173de4f0d9477',
  'chongci/papers/p04': '9c6e831cc13af5f9cdfcea32945147db85c0ac31bcb8cc5fee87857535e3d6fa',
  'chongci/papers/p05': '8e7cd2a9ec9a781a594a99bfee2ad32089bb6c3aea1defbb7d5bc0b299a061af',
  'chongci/papers/p06': '80b2897eaaef68f9c19a4baea856156bff4ee2eb81bc6788f9bf7786ba765dc4',
  'xingce/yanyu': 'ff932a7eadea3a43736939f0fbe69657b0134383c1618a795d83490a0f75c660',
  'xingce/luoji': '547ee6422569f8e58577ad9302b2ade167ef42482cfb34d328b34b95a38edbe3',
  'xingce/ziliao': '1505d223b503ebcd169402c5abba2f607d24fa435e25bc73c0adad5b7695afee',
  'xingce/shuliang': 'a81b4b0f32b710c030414f340b78350750b1245ae96d5391021b2eecaca888dc',
};
const support = {
  'moni/manifest.json': '9339e08a0081252cbe16711eab13feedc5f45d13f038395d2ecaee75a19a74b6',
  'moni/aliases.json': 'd1f342393e993e56cd6015e51f93f4f938b1ce9567b66169e2fae69f253ce4e3',
  'moni/pool-zhengzhi.json': 'ec59ad0bb2f431afbf3d3844e5e52dced73bd57df2f34de219df993ce360d68d',
  'chongci/manifest.json': '67d6dfca81ffdb9a8d1f3a8206bd0d3287bae0c0c3688a84a84dd775effe41dd',
  'chongci/papers/index.json': 'df6cb86cc09f87f8a07a46590ded3d3892e04337f5642b41b1ad7b0f2380ea20',
  'xingce/manifest.json': '7db1c29536bda7dcba1ebb3f84dca26fd5fca765f3f693b6b1735ce2a63c4776',
  'zhengzhi/zhengzhi.data.js': '15b46d8573577e37989e23bb61ac3a01124ed84355b6934600d3a29ce8a548be',
  'zhengzhi/CHECKSUMS.txt': 'e15d1a330b53485bf093ba3aa98091d78af027757f79737d4f109493058b9ae4',
};
const media = {
  moni: 'c048916639f746150c6c2e7987acabafe8e4a94b0fb7374ff1c15219f8422766',
  chongci: '5f3cc82a45fcca231e6fa12706f54c864a323e9bd78525e3c03c5d4031d224d8',
  xingce: 'b068e994d202e2ba5769a1a744729af297d74968a07862fa07c9b08056926a5f',
};

// Reviewed against the frozen questions. Negation inside a quote or a count of
// false statements (e.g. gj-q-bs-343, mcq-1-26) does not reverse the option labels.
const reverseIds = new Set();
function reverse(prefix, suffixes) {
  for (const suffix of suffixes.split(/\s+/)) reverseIds.add(prefix + suffix);
}
reverse('gj-q-bs-', '007 022 024 027 029 040 041 062 064 071 079 091 109 129 130 137 141 147 151 159');
reverse('gj-q-bs-', '163 164 169 172 173 175 176 178 183 187 192 195 199 204 208 220 224 228 230');
reverse('gj-q-bs-', '233 235 236 241 262 269 275 280 281 284 293 294 302 304 308 319 322 327 334');
reverse('gj-q-bs-', '340 353 356 360 363 366 367 368');
reverse('mcq-1-', '12');
reverse('mcq-2-', '20');
reverse('mcq-3-', '24 34 46 51 56 57 58 59 64 70 72 91 108 114 117 134');
reverse('moni.BS01.', '2 4 5 8 18 21 22 41 42 43 45');
reverse('moni.BS02.', '2 3 7 8 25 26 27 40 45 46');
reverse('moni.BS03.', '7 17 22 26 27 28 32 40 44');
reverse('moni.BS04.', '3 5 6 7 8 9 28 30 44');
reverse('moni.BS05.', '3 7 9 12 24 25 29 39');
reverse('moni.BS06.', '5 6 16 26 28 29');
reverse('moni.BS07.', '3 11 13 25 26 27 34 39 40 44 45 46');
reverse('moni.BS08.', '3 4 5 9 10 29 34 40');
reverse('moni.BS09.', '3 4 10 15 16 23 25 27 28 39 40 44 45');
reverse('moni.JS01.', '12 13 14 15 16 17 19 24 26 28 34 40');
reverse('moni.JS02.', '18 19 27 39 41');
reverse('moni.JS03.', '3 11 15 16 25 26 28 29 30');
reverse('moni.JS04.', '14 15 16 18 19 21 22 25 27 46');
reverse('moni.JS05.', '1 7 12 13 17 21 22 30 35 44 45 46');
reverse('moni.JS06.', '19 25 26 36 45');
reverse('moni.OC01.', '4 5 6 10 13 23 24 34');
reverse('moni.OC02.', '1 4 5 10 17 20 22 27 32 45');
reverse('moni.OC03.', '9 11 17 25 30 36 42');
reverse('moni.OC04.', '1 4 6 11 12 15 16 17 19 23 24 25 27 28 47 48');
reverse('moni.OC05.', '2 4 12 16 33 42 46');
reverse('moni.OC06.', '9 12 16 46');
reverse('moni.OC07.', '1 2 7 8 11 13 27 28 29 31 45');
reverse('moni.OC08.', '10 11 13 14 17 19 20');
reverse('moni.OC09.', '10 15 30 33');
reverse('moni.QM01.', '5 12 13 15 27 30 36 38');
reverse('moni.QM02.', '13 15 24');
reverse('moni.QM03.', '9 10 19 36 40 43');
reverse('moni.QM04.', '12 14');
reverse('moni.QM05.', '2 12 13 15 36 41 42');
reverse('moni.QM06.', '1 4 15 24 25 26 41 42 46');
reverse('moni.QM07.', '1 11 13 14 35 39');
reverse('moni.QM08.', '1 16 23 32 36');
reverse('moni.QM09.', '2 20 27 36 40');
reverse('moni.QM10.', '25 33 38');
reverse('cc-p01-q', '06 13 15 19 20 21 24 27 28 29 45 46');
reverse('cc-p02-q', '05 08 11 12 14 25 35 44');
reverse('cc-p03-q', '07 12 13 19 21 23 25 28 44');
reverse('cc-p04-q', '04 14 18 19 20 21 27 44 45');
reverse('cc-p05-q', '04 08 11 14 16 19 20 24 26 27 28 35 42 44 46');
reverse('cc-p06-q', '06 07 15 20 23 26 28 29 30 37 43');
reverse('xc-w-', '032 036 040 041 043 044 045 046 049 052 055 056 057 059 062 067 075 086 141');
reverse('xc-w-', '146 173 233 276 281 305 309 327 332 333 334 343 344 350 357 359 383 384 391');
reverse('xc-w-', '392 393 405 406 407 429 430 431 432 433 444 454 469 475 481 490 492 501 517');
reverse('xc-w-', '519 531 532 543 553 556 558 567 576 582 583 584 593');

let errors = 0;
let warnings = 0;
function fail(file, id, reason) {
  errors++;
  console.error('ERROR ' + file + ' / ' + id + ' / ' + reason);
}
function warn(file, id, reason) {
  warnings++;
  console.warn('WARN  ' + file + ' / ' + id + ' / ' + reason);
}
function attempt(file, fn) {
  try {
    return fn();
  } catch (error) {
    fail(file, error.id ?? '-', error.code === 'ENOENT' ? '文件缺失' : error.message);
  }
}

function parseArgs(args) {
  const requested = new Set();
  let allowMissing = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--allow-missing') allowMissing = true;
    else if (args[i] === '--shard') {
      const key = args[++i];
      if (!Object.hasOwn(sources, key)) throw Error('未登记的分片 ' + (key ?? '(未指定)'));
      requested.add(key);
    } else throw Error('未知参数 ' + args[i]);
  }
  if (requested.size && allowMissing) throw Error('--shard 要求指定分片存在，不能同时使用 --allow-missing');
  return { allowMissing, requested };
}

const lectures = new Map();
function loadSources(keys) {
  const byKey = new Map();
  for (const key of keys) {
    const file = sourceFile(key);
    attempt(file, () => {
      const buffer = bytes(file);
      const gongji = key.startsWith('gongji/');
      let source;
      if (gongji) {
        const { data, mcqsRaw } = parseStrict(buffer, file);
        const id = key.split('/')[1];
        if (!mcqsRaw || sha(mcqsRaw) !== sources[key]) throw Error('顶层 mcqs 原始数组字节 SHA-256 不符');
        const { units, stats, mcqs, ...header } = data;
        const titles = { falv: '法律', makesi: '马哲', zhengzhi: '政治理论', wenshi: '文史',
          shengqing: '省情地理', jingji: '经济', gongwen: '公文' };
        assert.deepEqual(header, { schemaVersion: 2, sectionId: id, title: titles[id], placeholder: false, sources: ['北宋'] });
        lectures.set(id, data);
        source = data;
      } else {
        if (sha(buffer) !== sources[key]) fail(file, '-', '源文件 SHA-256 与冻结值不一致（含材料和原解析）');
        try { source = JSON.parse(buffer); } catch { throw Error('源 JSON 语法错误'); }
      }
      const rows = gongji ? source.mcqs :
        key === 'zhengzhi/zhengzhi' ? zhengzhiQuestions(source) : source.questions;
      if (!Array.isArray(rows) || !rows.length) throw Error('源题数组缺失');
      byKey.set(key, rows);
    });
  }
  return byKey;
}

function verifyBaseline(byKey) {
  const all = [], questions = [], ids = new Set();
  const perBank = new Map();
  for (const [key, rows] of byKey) {
    const bank = key.split('/')[0];
    if (!perBank.has(bank)) perBank.set(bank, []);
    for (const q of rows) {
      if (ids.has(q.id)) fail(sourceFile(key), q.id, '原题 id 重复');
      ids.add(q.id);
      const tuple = [bank, q.id, q.answer];
      perBank.get(bank).push(tuple);
      all.push(tuple);
      questions.push(q);
    }
  }
  for (const id of reverseIds) if (!ids.has(id)) fail('public/data', id, '反选清单指向未知原题');
  if (byKey.size !== 29 || questions.length !== 3404 || ids.size !== 3404) {
    fail('public/data', '-', '应为 29 个源文件、3404 道唯一原题');
  }
  for (const [bank, expected] of Object.entries(answers)) {
    const actual = hashJson(bank === 'all' ? all : perBank.get(bank) ?? []);
    if (actual !== expected) fail(bank === 'all' ? 'public/data' : 'public/data/' + bank, '-', '答案序列 SHA-256 不符 ' + actual);
  }
  const gongji = [...lectures.values()].flatMap(s => s.mcqs);
  if (gongji.length !== 370 || hashJson(gongji) !== '3d70400d714fcc615c16779d1f840236b2efec3127f6d12f612859c7e772b760') {
    fail('public/data/gongji', '-', '公基 370 题完整对象序列 SHA-256 不符');
  }
  const manifest = 'public/data/gongji/manifest.json';
  attempt(manifest, () => {
    const expected = buildManifest((_, id) => lectures.get(id));
    for (const { id, stats: { primaryPaikeng, ...stats } } of expected.sections) {
      assert.deepEqual(lectures.get(id).stats, stats, id + ' 统计与正文不一致');
    }
    assert.deepEqual(parseStrict(bytes(manifest), manifest).data, expected, '公基目录题数、路径、页码、板块顺序或统计不符');
  });
  if (hashJson(questions) !== full) fail('public/data', '-', '原题对象序列（含原解析）SHA-256 不符');
  const plain = questions.map(({ explain, explanation, ...rest }) => rest);
  if (hashJson(plain) !== stripped) fail('public/data', '-', '原题对象序列（剔除解析）SHA-256 不符');
  for (const [rel, expected] of Object.entries(support)) {
    const file = 'public/data/' + rel;
    attempt(file, () => {
      if (sha(bytes(file)) !== expected) throw Error('原库配套文件 SHA-256 与冻结值不一致');
    });
  }
  for (const [bank, expected] of Object.entries(media)) {
    const dir = 'public/data/' + bank + '/media';
    attempt(dir, () => {
      const names = fs.readdirSync(absolute(dir)).sort();
      const pairs = names.map(name => [name, sha(bytes(dir + '/' + name))]);
      if (hashJson(pairs) !== expected) throw Error('原图文件名或 SHA-256 与冻结值不一致');
    });
  }
  if (!errors) {
    const counts = Array.from(perBank, ([bank, arr]) => bank + ' ' + arr.length);
    console.log('原库冻结通过 29 文件 / 3404 题 / ' + counts.join(' / '));
    console.log('SHA-256 通过 5 库及 all 答案序列、含原解析与剔除解析的原题对象序列、公基 mcqs 原始字节与其余原文件及图像');
  }
}

const optionLine = /^([A-D])(正确|错误|符合|不符合|不能推出|无法推出)(?:（([^（）]+)）)?：(.+)$/u;
const introLine = /^(?:白话译文|句意)：(.+)$/u;
const continuation = /^(?:列式|核验|推导)：(.+)$/u;
const reverseNote = /^(?:本题|题干)?(?:要求|应)?选(?:错|非|有误|例外|除外|最弱|并非|支持力度最弱|(?:最为?)?(?:不|未|没|无)[\p{Script=Han}])/u;
const conclusion = /(?:故(?:本题)?(?:应|当)?选(?:择)?(?=[。.!！]?$|[:：]?[(（【“]?[A-DX])|(?:因此|所以|本题)(?:应)?选(?:择)?[A-D]|(?:正确)?答案(?:为|是|应为|应是|选|[:：])[:：]?[(（【“]?[A-DX])/mu;
const emptyReason = /^(?:其余均错|其余均错误|不合题意|明显错误|与题意不符|不符合题意|该项错误|表述错误|说法错误|排除该项|故不选)+$/u;
const trivialBold = /^(?:[A-Za-z]|(?:选项)?[A-D]+(?:项|选项)?|(?:选项)?[A-D]?项?(?:正确|不正确|错误|对|错|符合|不符合|不能推出|无法推出|不选|排除))$/u;
const withoutMarks = s => s.replaceAll('**', '');
const compact = s => s.replace(/[\s\p{P}]/gu, '');
const requireRule = (ok, why) => { if (!ok) throw Error(why); };

function parseBold(line, location) {
  const parts = line.split('**');
  requireRule(parts.length % 2 === 1, location + ' ** 未闭合或跨行');
  requireRule(!/\*{3,}/.test(line), location + ' 连续或嵌套的星号');
  const bold = parts.filter((_, i) => i % 2);
  for (const span of bold) {
    requireRule(span.trim(), location + ' 加粗为空或纯空白');
    requireRule(span === span.trim(), location + ' 加粗边界含空白或嵌套标记');
  }
  // A single star may multiply operands (2*3, n * (n−1)), never mark emphasis.
  const plain = parts.join('');
  for (const match of plain.matchAll(/\*/g)) {
    requireRule(/[\dA-Za-zπ%）)]\s*$/.test(plain.slice(0, match.index)) &&
      /^\s*[\dA-Za-zπ（(]/.test(plain.slice(match.index + 1)), location + ' 孤立单星号');
  }
  return bold;
}

function checkReason(text, bold, file, id, key) {
  const plain = withoutMarks(text);
  const terms = compact(plain);
  requireRule(terms.length >= 8 && !emptyReason.test(terms), key + ' 项说明少于 8 字或只有套话');
  requireRule(bold.some(span => {
    const word = compact(span);
    return /[\p{L}\p{N}]/u.test(word) && !trivialBold.test(word) && !emptyReason.test(word);
  }), key + ' 项须有实义 **加粗**，不能只加粗字母或判断词');
  const length = s => s.replace(/\s/g, '').length;
  const coverage = length(bold.join('')) / length(plain);
  requireRule(coverage <= 0.65, key + ' 项加粗超过正文可见文字的 65%');
  if (coverage > 0.5) warn(file, id, key + ' 项加粗超过正文的 50%，请复核');
  if (bold.length > 4) warn(file, id, key + ' 项有 ' + bold.length + ' 处加粗，建议最多 4 处');
  if ((plain.match(/[。！？!?]+/g) ?? []).length > 2) warn(file, id, key + ' 项超过两句，请复核');
  return plain;
}

function checkPolarity(q, key, label, note) {
  const selected = q.answer.includes(key);
  const inverse = reverseIds.has(q.id);
  const positive = label === '正确' || label === '符合';
  if (inverse && selected) {
    requireRule(!positive && reverseNote.test(note ?? ''), key + ' 项为反选，须用否定标签并括注本题选错、选不符合等');
    if (label.endsWith('推出')) {
      requireRule(/(?:不|无|未).*(?:推|得出)|选非/.test(note), key + ' 项的推断标签与括注不符');
    }
  } else {
    requireRule(!reverseNote.test(note ?? ''), key + ' 项不能使用反选括注');
    if (selected || inverse) requireRule(positive, key + ' 项应标为正确或符合');
    else requireRule(label === '错误' || label === '不符合', key + ' 项应标为错误或不符合');
  }
}

function checkGolden(q, intro, lines, plain) {
  const { A, B, C, D } = lines;
  switch (q.id) {
    case 'gj-q-bs-070':
      requireRule(B.includes('实践观点') && B.includes('人民至上') && B.includes('立场'),
        'T070 B 须辨析实践观点与人民至上的立场');
      requireRule(A.includes('伦敦') && A.includes('1848'), 'T070 A 缺少伦敦或 1848');
      requireRule(/三大|政治经济学/.test(D), 'T070 D 缺少三大组成部分或政治经济学');
      break;
    case 'gj-q-bs-081':
      requireRule(intro, 'T081 缺少首行白话译文或句意');
      for (const [pattern, term] of [[/风/, '风'], [/江河/, '江河'], [/尘埃|游气/, '尘埃或游气'],
        [/太阳|日月/, '太阳或日月'], [/[？?]|何必|何须|难道|有什么.*(?:怪|奇)|哪里.*(?:怪|奇)/, '反问']]) {
        requireRule(pattern.test(intro), 'T081 白话译文缺少' + term);
      }
      requireRule(!/奔马|[奔跑驰腾]+着?的[野骏]?马|马群|[野骏]马.{0,6}[奔跑驰]/.test(
        intro.replace(/(?:不是|并非|而非|不指)奔马/g, '')), 'T081 不得将野马译为奔马');
      break;
    case 'gj-q-bs-064':
      requireRule(plain.startsWith('C错误（本题选错）：'), 'T064 必须以 C错误（本题选错）： 开头');
      break;
    case 'gj-q-bs-312':
      requireRule(/^A正确：.*\nB正确：.*\nC正确：.*\nD错误：/u.test(plain), 'T312 必须依次为 A、B、C 正确，D 错误');
      break;
    case 'gj-q-bs-263':
      requireRule(plain.includes('尔雅'), 'T263 去除标记后必须可检索到“尔雅”');
      break;
    case 'mcq-1-1':
      for (const [key, combination] of Object.entries(q.options)) {
        requireRule([...combination].every(n => lines[key].includes(n)), key + ' 项必须逐一映射陈述 ' + combination);
      }
      break;
    case 'mcq-2-20': {
      // Check both halves of each quotation. A theory label alone is not a translation.
      const meanings = [
        ['题干', intro, /谈|说|讲|嘴|口|纸上|空论/, /用|做|行|实践|落实|解决|实干/],
        ['A', A, /橘|桔|果树/, /地方|环境|水土|变|枳|南北|两地/],
        ['B', B, /漏|屋|房/, /百姓|民众|人民|群众|平民|民间|普通人|政策|政事/],
        ['C', C, /路|再近|走/, /小事|事再小|事情|不做|不干|不办|动手/],
        ['D', D, /懂|明白|理解|知道|了解|清楚|领会|越|更深/, /行动|做|实践|践行|实干|去干|干得/],
      ];
      for (const [part, text, first, second] of meanings) {
        const translation = text.replace(q.options[part] ?? '道不可坐论，理不能空谈', '');
        requireRule(first.test(translation) && second.test(translation),
          part + ' 缺少完整白话释义，请对照原句逐意翻译');
      }
      break;
    }
  }
}

function verifyBody(q, body, file) {
  requireRule(body.length <= 3800, 'body 超过 3800 个 UTF-16 单位');
  requireRule(body === body.trim(), '正文首尾有空白');
  requireRule(!body.includes('\r') && !body.includes('\\n'), '正文含 CR 或字面 \\n');
  requireRule(!/\n\s*\n/.test(body), '正文含连续空行');
  requireRule(!/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(body.replaceAll('\n', '')), '正文含控制字符或非法 Unicode');
  const plain = withoutMarks(body);
  requireRule(!/<\/?[a-zA-Z][^>]*>|<\/?(?:script|div|span|br|strong|iframe|img|style)\b|(?<!\w)<\/?b\b/i.test(plain), '正文含 HTML 标签');
  requireRule(!/解析\s*[:：]/.test(plain.split('\n', 1)[0]), '首行重复解析标题');
  requireRule(!conclusion.test(plain.replace(/[ \t　]/g, '')), '含“故选”或“答案为”等冗余结语');

  const keys = Array.isArray(q.options) ? q.options.map((o, i) => o.key ?? 'ABCD'[i]) : Object.keys(q.options);
  const expected = [...keys.filter(k => q.answer.includes(k)), ...keys.filter(k => !q.answer.includes(k))];
  const allowStep = ['shuliang', 'ziliao'].includes(q.cat) || q.svg || q.images?.length || q.optionImages?.some(Boolean) ||
    ['moni.QM08.31', 'moni.QM09.31'].includes(q.id);
  const lines = body.split('\n');
  const highlights = lines.map((line, i) => parseBold(line, '第 ' + (i + 1) + ' 行'));
  const intro = withoutMarks(introLine.exec(lines[0])?.[1] ?? '');
  if (intro) requireRule(intro.trim(), '白话导语为空');
  const reasons = {};
  let pos = intro ? 1 : 0;
  for (const key of expected) {
    const match = optionLine.exec(lines[pos] ?? '');
    const where = '第 ' + (pos + 1) + ' 行';
    requireRule(match, where + ' 缺少 ' + key + ' 项或行首标签不合法，预期顺序 ' + expected.join('→'));
    const [, actual, label, note, text] = match;
    requireRule(actual === key, where + ' 应为 ' + key + '，实际为 ' + actual + '，预期顺序 ' + expected.join('→'));
    requireRule(note === undefined || (note.trim() && !note.includes('*')), key + ' 项括注为空或含星号');
    checkPolarity(q, key, label, note);
    reasons[key] = checkReason(text, highlights[pos], file, q.id, key);
    pos++;
    const step = continuation.exec(lines[pos] ?? '');
    if (step) {
      requireRule(allowStep && key === expected[0] && step[1].trim(), '仅计算或图形题首个目标项后允许一条非空列式、核验或推导');
      pos++;
    }
  }
  requireRule(pos === lines.length, '第 ' + (pos + 1) + ' 行多余，禁止重复选项或额外段落');
  checkGolden(q, intro, reasons, plain);
}

function walk(dir, visit) {
  if (!exists(dir)) return;
  for (const entry of fs.readdirSync(absolute(dir), { withFileTypes: true })) {
    const file = dir + '/' + entry.name;
    if (entry.isSymbolicLink()) fail(file, '-', '目录边界内禁止链接');
    else if (entry.isDirectory()) walk(file, visit);
    else if (entry.isFile()) visit(file);
  }
}

function verifyPublic(controlled) {
  const catalog = 'public/modules/xingce/module.json';
  attempt(catalog, () => {
    const mod = readJson(absolute(catalog));
    if (mod.id !== 'xingce' || mod.visibility !== 'authorized') throw Error('行测模块必须保持授权可见');
  });
  const allowedData = new Set([...Object.keys(sources).map(sourceFile), ...Object.keys(support).map(s => 'public/data/' + s)]);
  const allowedShards = new Set(Object.keys(sources).map(shardFile));
  // Catch copies with a changed filename or stripped ids, including in offline JS.
  const snippets = new Map();
  for (const { id, body } of controlled) {
    const prefix = withoutMarks(body).replace(/\s/g, '').slice(0, 48);
    if (prefix.length === 48) snippets.set(prefix, id);
  }
  walk('public', file => {
    if (/^public\/data\/(?:moni|chongci|xingce)\/.*\.json$/i.test(file) && !allowedData.has(file)) {
      fail(file, '-', '原库出现未登记 JSON');
    }
    if (/\/explanations\//i.test(file) && !allowedShards.has(file)) {
      fail(file, '-', '解析文件路径或名称未登记');
    }
    if (allowedData.has(file) && file.startsWith('public/data/xingce/')) return;
    attempt(file, () => {
      const raw = bytes(file).toString('utf8');
      if (/\.json$/i.test(file) && !allowedShards.has(file) && !allowedData.has(file) && /"rows"\s*:/.test(raw)) {
        const other = readJson(absolute(file));
        if (Array.isArray(other?.rows) && other.rows.some(row => row?.id && typeof row.body === 'string')) {
          fail(file, '-', '解析副本位于未登记路径');
        }
      }
      if (file.startsWith('public/modules/xingce/')) return;
      const text = raw.replace(/\\u([0-9a-f]{4})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
      const found = /xc-[wl]-\d{3}/i.exec(file) ?? /xc-[wl]-\d{3}/i.exec(text);
      if (found) return fail(file, found[0], '受控行测题号或解析出现在公开资源或原库中');
      if (!snippets.size || !/(?:白话译文|句意|[A-D](?:正确|错误|符合|不符合|不能推出|无法推出))/.test(text)) return;
      const flat = withoutMarks(text).replace(/\\[rnt]|\s/g, '').replace(/\\(["/])/g, '$1');
      for (const m of flat.matchAll(/白话译文：|句意：|[A-D](?:正确|错误|符合|不符合|不能推出|无法推出)/g)) {
        const id = snippets.get(flat.slice(m.index, m.index + 48));
        if (id) return fail(file, id, '发现受控行测解析副本');
      }
    });
  });
}

function verifyQa(byKey) {
  if (!exists('qa/mcq')) return;
  // A 40-character excerpt is enough to identify a long controlled stem even
  // when the QA file omits the id, uses JSON escapes, or only quotes the middle.
  const stems = new Map();
  const normalize = text => withoutMarks(text).replace(/\s/g, '');
  for (const [key, questions] of byKey) {
    if (!key.startsWith('xingce/')) continue;
    for (const q of questions) {
      const text = normalize(q.stem);
      for (let i = 0; i + 40 <= text.length; i++) stems.set(text.slice(i, i + 40), q.id);
    }
  }
  walk('qa/mcq', file => {
    if (!/\.json$/i.test(file)) return;
    attempt(file, () => {
      const data = readJson(absolute(file));
      const text = normalize(JSON.stringify(data).replace(/\\[rnt]/g, '').replace(/\\"/g, '"'));
      for (let i = 0; i + 40 <= text.length; i++) {
        const id = stems.get(text.slice(i, i + 40));
        if (id) return fail(file, id, 'QA 含至少 40 个连续受控题干字符，请只保留题号与审核结论');
      }
    });
  });
}

function main(args) {
  const { requested, allowMissing } = parseArgs(args);
  const global = !requested.size;
  const keys = global ? Object.keys(sources) : [...requested];
  const byKey = loadSources(keys);
  if (global) verifyBaseline(byKey);

  let present = 0, valid = 0, passed = 0, total = 0;
  const controlled = [];
  for (const [key, questions] of byKey) {
    const file = shardFile(key);
    total += questions.length;
    if (!exists(file)) {
      if (!allowMissing) fail(file, '-', '解析分片缺失');
      continue;
    }
    present++;
    const data = attempt(file, () => readShard(absolute(file), questions));
    if (!data) continue;
    if (key.startsWith('xingce/')) controlled.push(...data.rows);
    const before = errors;
    for (const [i, row] of data.rows.entries()) {
      try {
        verifyBody(questions[i], row.body, file);
        passed++;
      } catch (error) {
        fail(file, row.id, error.message);
      }
    }
    if (errors === before) valid++;
    if (global && key === 'zhengzhi/zhengzhi' && (!allowMissing || exists(offline))) {
      attempt(offline, () => checkOffline(data));
    }
  }
  if (global) {
    if (exists(offline) && !exists(shardFile('zhengzhi/zhengzhi'))) fail(offline, '-', '离线脚本缺少对应在线分片');
    verifyPublic(controlled);
    verifyQa(byKey);
  }
  console.log('分片 ' + present + '/' + keys.length + ' 已存在，' + valid + ' 通过 / 解析 ' + passed + '/' + total +
    ' 题通过 / ' + errors + ' 错误 / ' + warnings + ' 警告');
}

try {
  main(process.argv.slice(2));
} catch (error) {
  fail(error.path ?? 'tools/verify-mcq-format.mjs', '-', error.message);
}
if (errors) process.exitCode = 1;
