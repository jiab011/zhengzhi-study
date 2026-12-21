// node tools/build-mcq-explanations-offline.mjs [--check]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const online = 'public/modules/zhengzhi/explanations/zhengzhi.json';
export const offline = 'public/modules/zhengzhi/explanations.offline.js';

export function zhengzhiQuestions(data) {
  return data.parts.flatMap(p => p.chapters.flatMap(c => c.units.flatMap(u => u.mcqs)));
}

// The builder and the verifier must see exactly the same rows. JSON.parse handles
// grammar, then a token walk checks keys before accepting its last-value-wins result.
export function readJson(file, questions = []) {
  const bytes = fs.readFileSync(file);
  if (bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))) throw Error('禁止 UTF-8 BOM');
  if (bytes.includes(13)) throw Error('发现 CR，文件必须使用 LF');
  let text, data;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw Error('无效 UTF-8');
  }
  try {
    data = JSON.parse(text);
  } catch (error) {
    // Do not log a JSON excerpt (it may contain a controlled question).
    const pos = error.message.match(/position \d+(?: \(line \d+ column \d+\))?/);
    throw Error('JSON 语法错误 ' + (pos?.[0] ?? ''));
  }
  const stack = [];
  let row = -1;
  for (const [token, colon] of text.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?|[{}]/g)) {
    if (token === '{') {
      if (stack.length === 1) row++;
      stack.push(new Set());
    } else if (token === '}') {
      stack.pop();
    } else if (colon) {
      const key = JSON.parse(token.slice(0, -colon.length));
      const keys = stack.at(-1);
      if (keys.has(key)) {
        const id = stack.length === 2 && questions[row]?.id;
        const name = ['id', 'body', 'rows', 'version'].includes(key) ? key : '（非标准字段）';
        throw Object.assign(Error('重复 JSON 键 ' + name), { id: id || '-' });
      }
      keys.add(key);
    }
  }
  return data;
}

function exactFields(obj, a, b) {
  return obj && typeof obj === 'object' && !Array.isArray(obj) &&
    Object.keys(obj).length === 2 && Object.hasOwn(obj, a) && Object.hasOwn(obj, b);
}

export function readShard(file, questions) {
  const data = readJson(file, questions);
  if (!exactFields(data, 'version', 'rows') || data.version !== 1 || !Array.isArray(data.rows)) {
    throw Error('顶层仅允许 version: 1 和 rows 数组');
  }
  const ids = new Set();
  for (const [i, row] of data.rows.entries()) {
    const expected = questions[i]?.id;
    const id = expected ?? (typeof row?.id === 'string' && /^[\w.-]{1,60}$/.test(row.id) ? row.id : '-');
    function fail(reason) {
      throw Object.assign(Error('rows[' + i + '] ' + reason), { id });
    }
    if (!exactFields(row, 'id', 'body') || typeof row.id !== 'string' || typeof row.body !== 'string') {
      fail('只允许字符串 id 和 body');
    }
    if (ids.has(row.id)) fail('重复 id');
    if (!expected) fail('越界，源题仅有 ' + questions.length + ' 行');
    if (row.id !== expected) fail('id 与源题或原序不符，应为 ' + expected);
    if (!row.body.trim()) fail('body 不能为空');
    ids.add(row.id);
  }
  if (!data.rows.length || data.rows.length !== questions.length) {
    throw Object.assign(Error('rows 缺失，实际 ' + data.rows.length + '，预期 ' + questions.length),
      { id: questions[data.rows.length]?.id ?? '-' });
  }
  return data;
}

export function offlineBytes(data) {
  // Canonical field order, no raw HTML delimiters, script terminators or JS line separators.
  const rows = data.rows.map(({ id, body }) => ({ id, body }));
  const json = JSON.stringify({ version: data.version, rows }).replace(/[<>&\u2028\u2029]/g,
    ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
  return Buffer.from('window.ZZ_ZHENGZHI_EXPLANATIONS_V1 = ' + json + ';\n', 'utf8');
}

export function checkOffline(data) {
  const file = path.join(root, offline);
  if (!fs.existsSync(file) || !fs.readFileSync(file).equals(offlineBytes(data))) {
    throw Object.assign(Error('离线脚本缺失或与在线 JSON 不一致，请运行 node tools/build-mcq-explanations-offline.mjs'),
      { file: offline });
  }
}

function main(args) {
  if (args.length && (args.length !== 1 || args[0] !== '--check')) {
    throw Error('用法 node tools/build-mcq-explanations-offline.mjs [--check]');
  }
  const input = path.join(root, online);
  if (!fs.existsSync(input)) throw Error('小黑解析分片尚未交付，未生成离线脚本');
  const questions = zhengzhiQuestions(readJson(path.join(root, 'public/data/zhengzhi/zhengzhi.json')));
  if (questions.length !== 200) throw Error('小黑原库应包含 200 题');
  const data = readShard(input, questions);
  if (!args.length) {
    const output = path.join(root, offline);
    const target = fs.lstatSync(output, { throwIfNoEntry: false });
    if (target && (!target.isFile() || target.nlink > 1)) {
      throw Object.assign(Error('离线输出必须是独立的普通文件'), { file: offline });
    }
    fs.writeFileSync(output, offlineBytes(data));
  }
  checkOffline(data);
  console.log(offline + ' / ' + data.rows.length + ' 题 / 在线与离线逐字节一致');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error((error.file ?? error.path ?? online) + ' / ' + (error.id ?? '-') + ' / ' + error.message);
    process.exitCode = 1;
  }
}
