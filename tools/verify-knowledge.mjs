// Run from the repo root. Exercise the shipped registry with a closed local transport.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import '../public/assets/js/core/knowledge-index.js';

const K = globalThis.ZZKnowledgeIndex;
const read = path => JSON.parse(readFileSync('public' + path,'utf8'));
const manifest = read('/data/gongji/manifest.json'), z = read('/data/zhengzhi/zhengzhi.json');
const shards = manifest.sections.map(s => read('/data/gongji/' + s.file));
const reference = K.source('zhishiku');
assert.deepEqual(reference,{id:'zhishiku',title:'公基知识大全',priority:100,route:'/zhishiku',
  data:'/data/zhishiku/manifest.json',visibility:'public',format:'book-v1'});
const directory = read(reference.data);
const volumes = directory.sections.map(s => ({...s,units:read('/data/zhishiku/'+s.file).units}));
const counts = {};
for (const [name,sections] of [['gongji',shards],['zhengzhi',z.parts],['zhishiku',volumes]]) {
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
  if (name === 'gongji') {
    const tables = all.filter(e => e.target.kind === 'block' && e.block.rows).map(e => e.block);
    assert.equal(tables.length,104);
    assert.equal(tables.reduce((n,t) => n + t.rows.length + t.headRows.length,0),952);
    for (const b of tables) {
      assert.ok(Math.abs(b.colWidths.reduce((a,v) => a+v,0)-100)<0.1);
      assert.ok([...b.headRows,...b.rows].every(r => r.cells.every(c => c.rowspan>=1 && c.colspan>=1)));
    }
  }
  if (name === 'zhishiku') {
    assert.equal(all.length,6673);
    const fields = all.flatMap(e => e.fields);
    assert.equal(fields.length,13290);
    assert.equal(new Set(fields.map(f => f.slot)).size,13290);
    assert.equal(fields.flatMap(f => f.links || []).length,716);
    assert(!fields.some(f => /^来源|(?:[A-Z]|\d+)(?:\.\d+){2,}|\{\{|\]\(/.test(f.plain)));
    assert(all.every(e => e.source === reference && e.article && e.breadcrumb[0] === reference.title));
    assert.equal(K.find(all,'https://www.gov.cn/').length,0);
  }
}
assert.deepEqual(counts,{ gongji:[57,425,877,0,829], zhengzhi:[60,729,0,836,519], zhishiku:[844,4087,1742,0,0] });
assert.equal(K.source('xingce'),undefined);
for (const file of ['../falv.json','%2ffalv.json','falv.json?','/data/xingce/a.json','__proto__']) {
  assert.ok(!K.validSection({id:'falv',file}));
}
const cfg = {id:'classics',title:'典籍速查',priority:101,route:'/zhishiku',data:'/data/zhishiku/classics.json'};
for (const patch of [{id:'__proto__'},{id:'xingce'},{route:'/xingce'},{data:'/data/xingce/books.json'},
  {data:'/data/zhishiku/../a.json'},{data:'/data/zhishiku/%2f.json'},{data:'//invalid.example'}]) {
  assert.throws(() => K.register({...cfg,...patch}));
}
const requests = [];
let concurrent = 0, peak = 0, corrupt;
const virtual = { schemaVersion:1,id:cfg.id,sections:[{id:'dictionary',title:'辞书',units:[
  {id:'ancient',title:'古代辞书',blocks:[{type:'para',id:'erya',title:'《尔雅》',text:'**《尔雅》** 中有《释丘》一篇。',aliases:['古辞书']},
    {type:'table',id:'table',title:'表名',columns:['甲','乙'],rows:[{id:'abc',cells:['不能跨','格命中']}]},
    {type:'tip',id:'tip',text:'<img onerror=bad()>'},{type:'paikeng',id:'pit',text:'原句',right:'纠正',isCorrect:false}]}
]}]};
globalThis.fetch = async (path,opts) => {
  assert.equal(opts.redirect,'error');
  requests.push(path);
  assert.match(path,/^\/data\/(gongji|zhengzhi|zhishiku)\/[\w-]+\.json$/);
  peak = Math.max(peak,++concurrent);
  await new Promise(r => setImmediate(r));
  concurrent--;
  return {ok:true,json:async () => {
    const data = path === cfg.data ? virtual : read(path);
    corrupt?.(data,path);
    return data;
  }};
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
assert.deepEqual(erya.map(h => h.source.id),['zhishiku','zhishiku','gongji','gongji']);
assert.deepEqual(erya.slice(0,2).map(h => h.target.slot),['k-4-1-06-02-b02:i7','k-3-1-01-01-b02']);
assert(!erya.some(h => h.field.plain.includes('拉斐尔')));
assert.equal(K.direct(erya)[0].target.block,'k-4-1-06-02-b02');
const [table,pit] = erya.filter(h => h.source.id === 'gongji');
assert.equal(table.target.slot,'gj-sq-u01-b100-r101:c1');
assert.equal(table.block.rows.length,13);
assert.equal(table.block.rows.flatMap(r => r.cells.flatMap(c => c.blanks)).length,0);
assert.deepEqual(table.range,{start:0,end:4});
assert.equal(pit.target.pk,'gj-sq-pk31');
assert.equal((await idx.resolve(table.target,table.match)).field.plain,table.field.plain);
assert.equal((await idx.resolve({...table.target,row:'missing'},table.match)).target.kind,'block');
for (const [term,row] of [['泥河湾','102'],['１９６８ 年','106']]) {
  assert.ok((await query(term)).some(h => h.target.row === 'gj-sq-u01-b100-r' + row));
}
const politics = await query('中央经济工作会议');
for (const i of [0,1]) assert.ok(politics.some(h => h.target.block === 'u-23-b-' + i));
const p = politics.find(h => h.target.block === 'u-23-b-0');
assert.equal((await idx.resolve({...p.target,block:'u-23-b-9'},p.match)).target.block,p.target.block);
assert.ok((await query('民事权利能力')).some(h => h.tier === 90 && h.target.block === 'gj-fl-u01-h01'));
assert.ok((await query('民事行为能力类型')).some(h => h.tier === 100));
for (const [q,slot] of [['年内施行日','k-2-6-02-01'],['知识点１　年内施行日','k-2-6-02-01'],
  ['民主集中制的含义与运用','k-1-1-03-p01'],['形势判断与执政考验','k-2-1-01-02'],
  ['十五则','k-2-3-02-01-b01'],['图5-16','k-5-2-03-03-b03:title'],['治安计时','k-a-1-04-05-b01-r07:c0']]) {
  const [hit] = await query(q);
  assert.equal(hit.target.slot,slot);
  assert.equal((await idx.resolve(hit.target,hit.match)).field,hit.field);
}
const oldRequests = requests.filter(p => /^\/data\/(gongji|zhengzhi)\//.test(p));
assert.equal(oldRequests.length,9);
assert.equal(new Set(oldRequests).size,9);
assert.equal(requests.length,16);
assert.equal(peak,3);
assert.deepEqual(requests.filter(p => p.startsWith('/data/zhishiku/')).sort(),
  [reference.data,...volumes.map(v => '/data/zhishiku/'+v.file)]);

const target = K.create({}), start = requests.length;
for (const invalid of ['vol07','../vol01','vol01.json','vol06?']) await assert.rejects(target.readVolume(invalid));
assert.equal(requests.length,start);
assert.equal((await target.resolve({source:'zhishiku',unit:'k-a-1-04-05'})).target.section,'vol06');
assert.equal((await target.unit('zhishiku','k-a-1'))[0].target.unit,'k-a-1-01-01');
assert.equal(await target.resolve({source:'zhishiku',unit:'k-5-4',section:'vol01'}),null);
assert.deepEqual(requests.slice(start),[reference.data,'/data/zhishiku/vol06.json']);
const retry = K.create({});
corrupt = book => { book.sections[0].file = '../xingce/manifest.json'; };
await assert.rejects(retry.readManifest());
corrupt = (shard,path) => { if (path.endsWith('/vol04.json')) shard.units.reverse(); };
const partial = [], first = requests.length;
const incomplete = await retry.query('年内施行日',hits => partial.push(hits[0]));
assert.equal(requests.slice(first).find(p => p.includes('/vol')),'/data/zhishiku/vol02.json');
assert.equal(incomplete.failures,1);
assert(partial.length && incomplete.hits[0].target.slot === 'k-2-6-02-01');
corrupt = null;
const beforeRetry = requests.length;
assert.equal((await retry.query('年内施行日')).failures,0);
assert.deepEqual(requests.slice(beforeRetry),['/data/zhishiku/vol04.json']);
const f = K.markup('正文','test','Ａ**{{甲}}**《乙》C',{},{i:0});
assert.equal(f.plain,'Ａ甲《乙》C');
assert.deepEqual(f.bold,[{start:1,end:2}]);
assert.equal(f.blanks[0].start,1);
assert.equal(K.normalize(f.plain).compact,'a甲乙c');
assert.deepEqual(K.normalize('😀①㍿').offsetMap.at(-1),{start:3,end:4});
const edits = { textEdits:{ [table.target.slot]:{ text:'**新私改词**',updatedAt:3 } } };
const edited = K.create({ owner:'guest',overlay:() => edits });
assert.equal((await edited.query('新私改词')).hits.length,1);
assert.deepEqual((await edited.query('尔雅')).hits.map(h => h.source.id),['zhishiku','zhishiku','gongji']);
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
const p95 = timings.toSorted((a,b)=>a-b)[28];
assert(p95 <= 100,'热搜 p95 超过 100ms');
console.log('OK knowledge', counts, 'warm ms', timings, 'p95', p95);
