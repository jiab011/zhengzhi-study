// Run from the repo root. Exercise the shipped registry with a closed local transport.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import '../public/assets/js/core/knowledge-index.js';

const K = globalThis.ZZKnowledgeIndex;
const read = path => JSON.parse(readFileSync('public' + path,'utf8'));
const manifest = read('/data/gongji/manifest.json'), z = read('/data/zhengzhi/zhengzhi.json');
const shards = manifest.sections.map(s => read('/data/gongji/' + s.file));
const counts = {};
for (const [name,sections] of [['gongji',shards],['zhengzhi',z.parts]]) {
  const all = [], units = sections.flatMap(s => s.units || s.chapters.flatMap(c => c.units));
  for (const s of sections) for (const u of s.units || s.chapters.flatMap(c => c.units)) {
    all.push(...K.project(K.source(name),{ ...s,id:s.sectionId || s.id },u));
  }
  const count = kind => all.filter(e => e.target.kind === kind).length;
  const blanks = all.flatMap(e => e.fields.flatMap(f => f.blanks));
  assert.equal(new Set(blanks.map(b => b.id)).size,blanks.length);
  assert.equal(new Set(all.map(e => e.key)).size,all.length);
  assert.ok(all.every(e => !e.target.mcq && !e.block.mcqs && !e.fields.some(f => f.role === '题干')));
  counts[name] = [units.length,count('block'),count('row'),blanks.length,count('pk')];
}
assert.deepEqual(counts,{ gongji:[57,462,709,1060,372], zhengzhi:[60,729,0,836,519] });
assert.equal(K.source('xingce'),undefined);
for (const file of ['../falv.json','%2ffalv.json','falv.json?','/data/xingce/a.json','__proto__']) {
  assert.ok(!K.validSection({id:'falv',file}));
}
const cfg = {id:'classics',title:'典籍速查',priority:100,route:'/zhishiku',data:'/data/zhishiku/classics.json'};
for (const patch of [{id:'__proto__'},{id:'xingce'},{route:'/xingce'},{data:'/data/xingce/books.json'},
  {data:'/data/zhishiku/../a.json'},{data:'/data/zhishiku/%2f.json'},{data:'//invalid.example'}]) {
  assert.throws(() => K.register({...cfg,...patch}));
}
const requests = [];
const virtual = { schemaVersion:1,id:cfg.id,sections:[{id:'dictionary',title:'辞书',units:[
  {id:'ancient',title:'古代辞书',blocks:[{type:'para',id:'erya',title:'《尔雅》',text:'**《尔雅》** 中有《释丘》一篇。',aliases:['古辞书']},
    {type:'table',id:'table',title:'表名',columns:['甲','乙'],rows:[{id:'abc',cells:['不能跨','格命中']}]},
    {type:'tip',id:'tip',text:'<img onerror=bad()>'},{type:'paikeng',id:'pit',text:'原句',right:'纠正',isCorrect:false}]}
]}]};
globalThis.fetch = async (path,opts) => {
  assert.equal(opts.redirect,'error');
  requests.push(path);
  assert.match(path,/^\/data\/(gongji|zhengzhi|zhishiku)\/[\w-]+\.json$/);
  return {ok:true,json:async () => path === cfg.data ? virtual : read(path)};
};
const idx = K.create({});
assert.deepEqual(await idx.query('《》…'),{hits:[],failures:0});
assert.equal(requests.length,0);
const query = async term => {
  const {hits,failures} = await idx.query(term);
  assert.equal(failures,0);
  return hits;
};
const [erya,quoted] = await Promise.all([query('尔雅'),query('《尔雅》')]);
assert.deepEqual(quoted.map(h => h.key),erya.map(h => h.key));
assert.equal(erya.length,2);
const [table,pit] = erya;
assert.equal(table.target.slot,'gj-sq-u01-b01-r01:c1');
assert.equal(table.block.rows.length,5);
assert.equal(table.block.rows.flatMap(r => r.cells.flatMap(c => c.blanks)).length,5);
assert.deepEqual(table.range,{start:0,end:4});
assert.equal(pit.target.pk,'gj-sq-pk31');
assert.equal((await idx.resolve(table.target,table.match)).field.plain,table.field.plain);
assert.equal((await idx.resolve({...table.target,row:'missing'},table.match)).target.kind,'block');
for (const [term,row] of [['泥河湾','02'],['１９６８ 年','05']]) {
  assert.ok((await query(term)).some(h => h.target.row === 'gj-sq-u01-b01-r' + row));
}
const politics = await query('中央经济工作会议');
for (const i of [0,1]) assert.ok(politics.some(h => h.target.block === 'u-23-b-' + i));
const p = politics.find(h => h.target.block === 'u-23-b-0');
assert.equal((await idx.resolve({...p.target,block:'u-23-b-9'},p.match)).target.block,p.target.block);
assert.ok((await query('民事权利能力')).some(h => h.tier === 100));
assert.equal(requests.length,9);
assert.equal(new Set(requests).size,9);
const f = K.markup('正文','test','Ａ**{{甲}}**《乙》C',{},{i:0});
assert.equal(f.plain,'Ａ甲《乙》C');
assert.deepEqual(f.bold,[{start:1,end:2}]);
assert.equal(f.blanks[0].start,1);
assert.equal(K.normalize(f.plain).compact,'a甲乙c');
assert.deepEqual(K.normalize('😀①㍿').offsetMap.at(-1),{start:3,end:4});
const edits = { textEdits:{ [table.target.slot]:{ text:'**新私改词**',updatedAt:3 } } };
const edited = K.create({ owner:'guest',overlay:() => edits });
assert.equal((await edited.query('新私改词')).hits.length,1);
assert.equal((await edited.query('尔雅')).hits.length,1);
delete edits.textEdits[table.target.slot];
edited.invalidate();
assert.equal((await edited.query('新私改词')).hits.length,0);
assert.deepEqual(Object.keys(K.mergeEdits({textEdits:{old:'私改'}},null,false).textEdits),[]);
assert.equal(K.mergeEdits({textEdits:{a:{text:'新',updatedAt:2}}},{textEdits:{a:{text:'旧',updatedAt:1}}},true).textEdits.a.text,'新');
const timings = [];
for (let i=0;i<30;i++) {
  const t = performance.now();
  await query(['尔雅','河北','中央经济工作会议','法律','经济','权利','国家','政治','会议','民事'][i%10]);
  timings.push(+(performance.now()-t).toFixed(2));
}
K.register(K.publicBook(cfg));
const book = K.create({});
const more = await book.query('尔雅');
assert.equal((await idx.query('尔雅')).hits[0].target.source,'classics');
assert.equal(more.hits[0].target.source,'classics');
assert.equal((await book.query('不能跨格命中')).hits.length,0);
assert.equal((await book.query('古辞书')).hits[0].field.plain,'《尔雅》');
assert.equal((await book.query('onerror')).hits[0].field.plain,'<img onerror=bad()>');
assert.equal((await book.resolve(more.hits[0].target,more.hits[0].match)).block.type,'正文');
console.log('OK knowledge', counts, 'warm ms', timings, 'p95', timings.toSorted((a,b)=>a-b)[28]);
