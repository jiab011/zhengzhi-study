import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

export const root = path.resolve(import.meta.dirname, '../public');
export const data = 'data/gongji/';
export const mod = 'modules/gongji/';
export const sections = [
  ['falv', 'fl', 52, '1-19'], ['makesi', 'mk', 50, '20-26'],
  ['zhengzhi', 'zz', 52, '27-35'], ['wenshi', 'ws', 97, '36-61'],
  ['shengqing', 'sq', 67, '62-69'], ['jingji', 'jj', 28, '70-73'],
  ['gongwen', 'gw', 24, '74-76'],
];

export function read(file) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(path.join(root, file)));
  assert(!text.includes('\r'), file + ': expected LF');
  return text;
}

export function buildManifest(load) {
  const totals = { units: 0, blocks: 0, blanks: 0, paikeng: 0, primaryPaikeng: 0, mcqs: 0 };
  const list = sections.map(([id, code, count, pages]) => {
    const file = id + '.json';
    const section = load(data + file, id, code, count);
    assert.equal(section.sectionId, id);
    assert.equal(section.schemaVersion, 2);
    const { units, mcqs, title } = section;
    const blocks = units.flatMap(u => u.blocks);
    const items = units.flatMap(u => u.paikengGroups.flatMap(g => g.items));
    assert.equal(mcqs.length, count);
    const stats = {
      units: units.length, blocks: blocks.length,
      blanks: blocks.flatMap(b => [b, ...(b.headers || []), ...(b.rows || [])])
        .reduce((n, b) => n + b.blanks.length, 0),
      paikeng: items.length, primaryPaikeng: items.filter(p => !p.isExtended).length,
      mcqs: mcqs.length,
    };
    for (const key in totals) totals[key] += stats[key];
    return { id, title, file, bookRef: '讲义 P' + pages, stats };
  });
  return { schemaVersion: 2, moduleId: 'gongji', placeholder: false, sections: list, totals };
}

export function moduleStats({ blanks, paikeng, mcqs }) {
  return [
    { key: 'blanks', label: '挖空', total: blanks },
    { key: 'pk', label: '排坑', total: paikeng },
    { key: 'mcqs', label: '选择题', total: mcqs },
  ];
}

if (import.meta.main) {
  const manifest = buildManifest(file => JSON.parse(read(file)));
  const meta = JSON.parse(read(mod + 'module.json'));
  meta.placeholder = false;
  meta.stats = moduleStats(manifest.totals);
  const js = read(mod + 'progress.js');
  const pattern = /var DEFAULT_TOTALS = \{[^}]*\};/;
  assert.match(js, pattern);
  const fields = meta.stats.map(s => '    ' + s.key + ': ' + s.total + ',');
  const limits = Object.fromEntries(sections.map(([, code], i) => [code, manifest.sections[i].stats.paikeng]));
  const progress = js.replace(pattern, ['var DEFAULT_TOTALS = {', ...fields, '  };'].join('\n'))
    .replace(/var PK_LIMITS = \{[^}]*\};/, 'var PK_LIMITS = ' + JSON.stringify(limits) + ';');
  const save = (file, value) => fs.writeFileSync(path.join(root, file), JSON.stringify(value, null, 2) + '\n');
  save(data + 'manifest.json', manifest);
  save(mod + 'module.json', meta);
  fs.writeFileSync(path.join(root, mod + 'progress.js'), progress);
  console.log('[gongji] Generated manifest and progress totals', manifest.totals);
}
