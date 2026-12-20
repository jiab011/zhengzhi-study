import fs from 'node:fs';
import assert from 'node:assert/strict';
const { parts } = JSON.parse(fs.readFileSync('public/data/zhengzhi/zhengzhi.json'));
const questions = parts.flatMap((p) =>
  p.chapters.flatMap((c) =>
    c.units.flatMap((u) =>
      u.mcqs.map((q) => ({
        id: 'pool-' + q.id,
        cat: 'zhengzhi',
        sub: null,
        type: 'single',
        pool: 'zhengzhi',
        tags: [u.title],
        stem: [q.stem, ...(q.statements || [])].join('\n'),
        options: [...'ABCD'].map((k) => q.options[k]),
        answer: q.answer,
        explain: q.explanation,
      })),
    ),
  ),
);
assert.equal(questions.length, 200);
fs.mkdirSync('public/data/moni', { recursive: true });
fs.writeFileSync('public/data/moni/pool-zhengzhi.json', JSON.stringify({ questions }) + '\n');
