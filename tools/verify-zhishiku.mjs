// Offline round trip. With --source, also compare each chapter, the editorial
// plan, the report and the rendered e-book. No Markdown parser is used here.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const nn = n => String(n).padStart(2,'0');
const sha = buffers => createHash('sha256').update(Buffer.concat(buffers)).digest('hex');
const bookHash = '3e8ff3fe10afccfe0e73887e902e20c883dfd8a8bb8136b275fe1c8c75de0e30';
const figureHash = '16063e4c3530b385c3c555bfc7b7a4e723ae47ab07b3d4a95ef167b428da57c9';
const fence = '\x60\x60\x60';
export const volumes = [
  // title, parts, chapters, units, Han, tables, rows, figures, internal, external
  ['政治理论',4,29,191,57684,116,471,0,34,38],
  ['时事政治',6,26,158,46737,53,347,0,253,217],
  ['河北省省情',5,19,110,35839,78,389,0,109,223],
  ['常识',6,42,282,111916,210,829,0,61,317],
  ['公文',4,11,72,26531,47,189,19,10,116],
  ['全书高频速查总表',0,4,19,8391,19,223,0,230,0]
].map(([title,...counts],i) => ({
  title,counts,id:'vol'+nn(i+1),filename:nn(i+1)+'_'+title+'.md'
}));

// Closed field sets also rule out private state, question/answer data and
// silently ignored fields that wouldn't affect the reconstructed hash.
function shape(obj,required,optional = '') {
  assert(obj && typeof obj === 'object' && !Array.isArray(obj));
  const keys = required.split(' ').filter(Boolean);
  for (const k of keys) assert(Object.hasOwn(obj,k),'缺字段 ' + k);
  const allowed = new Set([...keys,...optional.split(' ').filter(Boolean)]);
  for (const k of Object.keys(obj)) assert(allowed.has(k),'未知字段 ' + k);
}
function list(v,min = 0) {
  assert(Array.isArray(v) && v.length >= min,'列表缺失或长度不足');
  return v;
}
function visible(v,empty = false) {
  assert(typeof v === 'string' && (empty || v.trim()),'空字段');
  assert(!/[\r\n\uFEFF]|\{\{|\}\}|[_＿]{2,}|(?:选择|单选|多选|判断|填空)题|(?:习题|参考答案|正确答案|题干)[：:]/.test(v),'非正文内容');
  return v;
}
const anchor = id => '<a id="' + id + '"></a>';
const numbered = id => id.slice(2).replaceAll('-','.').toUpperCase();
function directory(manifest) {
  shape(manifest,'schemaVersion id title sections');
  assert.equal(manifest.schemaVersion,1);
  assert.equal(manifest.id,'zhishiku');
  assert.equal(manifest.title,'公基知识大全');
  assert.equal(list(manifest.sections).length,6);
  const index = new Map();
  for (const [i,s] of manifest.sections.entries()) {
    const {id,title,filename} = volumes[i], appendix = i === 5;
    shape(s,'id title file aliases toc');
    assert.equal(s.id,id);
    assert.equal(s.title,title);
    assert.equal(s.file,id+'.json');
    assert.deepEqual(s.aliases,appendix ? {'k-a-1':'k-a'} : {});
    const stack = [], serial = [0,0,0,0,0];
    let previous = 0;
    for (const item of list(s.toc,1)) {
      shape(item,'id level title parent');
      const {level,id} = item;
      visible(item.title);
      assert([1,2,3,4].includes(level) && !(appendix && level === 2));
      assert(!previous || previous === 4 || level > previous,'空篇或章 ' + id);
      const parent = level === 1 ? null : stack[appendix && level === 3 ? 1 : level-1];
      assert(level === 1 || parent,'无上级标题 ' + id);
      assert.equal(item.parent,parent);
      serial[level]++;
      serial.fill(0,level+1);
      const prefix = appendix && level === 3 ? 'k-a-1' : parent;
      const expected = level === 1 ? 'k-' + (appendix ? 'a' : i+1)
        : prefix + '-' + (level === 2 ? serial[level] : nn(serial[level]));
      assert.equal(id,expected);
      assert(!index.has(id),'重复锚点 ' + id);
      if (level >= 3) assert(item.title.startsWith(numbered(id) + (level === 3 ? '　' : ' ')));
      stack.length = level;
      stack[level] = id;
      index.set(id,{filename,level});
      previous = level;
    }
    assert.equal(previous,4);
    for (const [alias,to] of Object.entries(s.aliases)) {
      assert(index.has(to) && !index.has(alias));
      index.set(alias,index.get(to));
    }
  }
  assert.equal(index.size,995);
  return index;
}

export function verify(manifest,shards) {
  const index = directory(manifest), figures = [], urls = new Set(), appendixTargets = new Set();
  const slots = new Set(), blockIds = new Set(), rowIds = new Set(), illustrated = new Set();
  const counts = {body:0,source:0,quote:0,ol:0,ul:0,items:0,bold:0,left:0,right:0,headers:0,cells:0,empty:0,
    same:0,cross:0,tableLinks:0,single:0,double:0,leads:0,maxRows:0};
  const widths = [0,0,0,0], levels = [0,0,0,0,0];
  function register(set,id) {
    assert(!set.has(id),'重复键 ' + id);
    set.add(id);
  }
  assert.equal(list(shards).length,6);
  const buffers = shards.map((shard,i) => {
    const {id,filename,counts:expected} = volumes[i];
    const {toc,aliases} = manifest.sections[i];
    const appendix = i === 5, md = [];
    const stats = {parts:0,chapters:0,units:0,han:0,tables:0,rows:0,figures:0,internal:0,external:0};
    shape(shard,'schemaVersion id sectionId units');
    assert.equal(shard.schemaVersion,1);
    assert.equal(shard.id,'zhishiku');
    assert.equal(shard.sectionId,id);

    function link(span) {
      if (Object.hasOwn(span,'url')) {
        shape(span,'start end url');
        assert.equal(typeof span.url,'string');
        const url = new URL(span.url);
        assert(/^https:\/\/[^\s)]+$/.test(span.url) && url.protocol === 'https:' && url.hostname &&
          !url.username && !url.password,'无效 HTTPS 引文');
        urls.add(span.url);
        stats.external++;
        return span.url;
      }
      shape(span,'start end to');
      const target = index.get(span.to);
      assert(target,'失效书内链接 ' + span.to);
      const local = target.filename === filename;
      counts[local ? 'same' : 'cross']++;
      levels[target.level]++;
      stats.internal++;
      if (appendix) appendixTargets.add(span.to);
      return (local ? '' : target.filename) + '#' + span.to;
    }

    function restoreBlock(b,key) {
      assert.equal(b.id,key);
      register(blockIds,key);
      const own = new Set();
      if ('deco' in b) assert(b.deco && typeof b.deco === 'object' && !Array.isArray(b.deco) && Object.keys(b.deco).length);
      function text(slot,value,empty) {
        visible(value,empty);
        register(slots,slot);
        own.add(slot);
        if (!b.deco || !Object.hasOwn(b.deco,slot)) return value;
        const deco = b.deco[slot];
        shape(deco,'','bold links');
        const edits = [];
        for (const name of Object.keys(deco)) {
          let end = 0;
          for (const span of list(deco[name],1)) {
            assert(Number.isInteger(span.start) && Number.isInteger(span.end) && end <= span.start &&
              span.start < span.end && span.end <= value.length,'区间越界 ' + slot);
            end = span.end;
            const s = value.slice(span.start,end);
            let markup;
            if (name === 'bold') {
              shape(span,'start end');
              counts.bold++;
              markup = '**' + s + '**';
            } else markup = '[' + s + '](' + link(span) + ')';
            edits.push({...span,markup});
          }
        }
        assert(edits.length,'空装饰 ' + slot);
        let right = value.length;
        for (const {start,end,markup} of edits.sort((a,b) => b.start-a.start)) {
          assert(end <= right,'重叠区间 ' + slot);
          value = value.slice(0,start) + markup + value.slice(end);
          right = start;
        }
        return value;
      }
      if (b.type === 'para') {
        shape(b,'id type style text','deco');
        assert(['body','quote','source'].includes(b.style));
        assert.equal(b.style === 'source',b.text.startsWith('来源　'));
        counts[b.style]++;
        md.push((b.style === 'quote' ? '> ' : '') + text(key,b.text));
      } else if (b.type === 'list') {
        shape(b,'id type ordered items','deco');
        assert.equal(typeof b.ordered,'boolean');
        counts[b.ordered ? 'ol' : 'ul']++;
        md.push(list(b.items,1).map((v,j) => {
          counts.items++;
          return (b.ordered ? (j+1)+'. ' : '- ') + text(key+':i'+j,v);
        }).join('\n'));
      } else if (b.type === 'table') {
        shape(b,'id type columns align rows','deco');
        const width = list(b.columns,2).length, before = stats.internal;
        assert(width <= 5);
        widths[width-2]++;
        stats.tables++;
        counts.headers += width;
        const line = cells => {
          assert.equal(list(cells).length,width,'坏列数 ' + key);
          return '|' + cells.join('|') + '|';
        };
        const table = [line(b.columns.map((v,j) => text(key+':h:'+j,v))),line(list(b.align).map(a => {
          assert(['left','right'].includes(a));
          counts[a]++;
          return a === 'left' ? '---' : '---:';
        }))];
        for (const [j,row] of list(b.rows,1).entries()) {
          shape(row,'id cells');
          assert.equal(row.id,key+'-r'+nn(j+1));
          register(rowIds,row.id);
          stats.rows++;
          const start = stats.internal;
          table.push(line(list(row.cells).map((v,c) => {
            counts.cells++;
            if (v === '') { assert.equal(key,'k-3-5-02-04-b05'); counts.empty++; }
            return text(row.id+':c'+c,v,true);
          })));
          if (appendix) {
            assert([1,2].includes(stats.internal-start));
            counts[stats.internal-start === 1 ? 'single' : 'double']++;
          }
        }
        counts.tableLinks += stats.internal-before;
        counts.maxRows = Math.max(counts.maxRows,b.rows.length);
        md.push(table.join('\n'));
      } else {
        assert.equal(b.type,'figure','未知块类型 ' + key);
        shape(b,'id type caption text','deco');
        stats.figures++;
        assert(b.caption.startsWith('图5-'+nn(figures.length+1)+'　'));
        assert(typeof b.text === 'string' && b.text.endsWith('\n') && !/[\r\uFEFF]|\{\{|\}\}|[_＿]{2,}/.test(b.text));
        register(slots,key);
        figures.push(b.text);
        md.push(text(key+':title',b.caption),fence+'text\n'+b.text+fence);
      }
      for (const slot of Object.keys(b.deco || {})) assert(own.has(slot),'孤立装饰 ' + slot);
    }

    let at = 0, part, chapter;
    function restore(node) {
      const h = toc[at++];
      assert(h && h.id === node.id && h.title === node.title,'目录与内容不符 ' + node.id);
      if (h.level === 4) {
        assert.equal(node.partTitle,part);
        assert.equal(node.chapterTitle,chapter);
        assert.equal(list(node.blocks,1).filter(b => b.style === 'source').length,appendix ? 0 : 1);
        stats.units++;
      } else {
        shape(node,'id level title parent blocks');
        assert.equal(h.level,node.level);
        assert.equal(h.parent,node.parent);
        if (h.level === 2) { part = h.title; stats.parts++; }
        if (h.level === 3) { chapter = h.title; stats.chapters++; }
        counts.leads += list(node.blocks).length;
      }
      register(slots,h.id);
      md.push(anchor(h.id),'#'.repeat(h.level)+' '+h.title);
      for (const [j,b] of node.blocks.entries()) {
        if (b.type === 'figure') illustrated.add(h.id);
        restoreBlock(b,h.id+'-b'+nn(j+1));
      }
      for (const [alias,to] of Object.entries(aliases)) if (to === h.id) md.push(anchor(alias));
    }
    for (const unit of list(shard.units,1)) {
      shape(unit,'id title chapterTitle lead blocks'+(appendix ? '' : ' partTitle'));
      for (const head of list(unit.lead)) restore(head);
      assert.equal(toc[at]?.level,4);
      restore(unit);
    }
    assert.equal(at,toc.length,'未入库标题');
    const raw = md.join('\n\n') + '\n';
    assert(!/(?:下列|以下|题干|[？?])[^\n]{0,200}\s*[AＡ][.．、][\s\S]{1,350}[BＢ][.．、]/.test(raw),'疑似习题');
    stats.han = raw.match(/[\u4e00-\u9fff]/g).length;
    assert.deepEqual(Object.values(stats),expected,filename);
    return Buffer.from(raw);
  });
  assert.deepEqual(counts,{body:2101,source:813,quote:157,ol:4,ul:25,items:69,bold:1984,left:1329,right:27,
    headers:1356,cells:6666,empty:9,same:381,cross:316,tableLinks:552,single:216,double:7,leads:15,maxRows:21});
  assert.deepEqual(widths,[262,225,23,13]);
  assert.deepEqual(levels,[0,0,1,9,687]);
  assert.deepEqual([urls.size,appendixTargets.size,illustrated.size,figures.join('').split('\n').length-1],[577,115,15,190]);
  assert.deepEqual([slots.size,blockIds.size,rowIds.size],[12194,3642,2448]);
  assert.equal(sha(buffers),bookHash);
  assert.equal(sha(figures.map(s => Buffer.from(s))),figureHash);
  return buffers;
}

function checkSource(source,buffers,shards) {
  const read = name => readFileSync(join(source,name),'utf8');
  for (const [i,{filename}] of volumes.entries()) {
    assert(buffers[i].equals(readFileSync(join(source,'chapters',filename))),filename+' 字节不一致');
  }
  const plan = read('00_全书总目录与排版规划.md');
  const entries = [...plan.matchAll(/^- \x60([A1-5]\.\d\.\d\d\.\d\d)\x60　(.+)$/gm)].map(m => m[1]+' '+m[2]);
  const units = shards.flatMap(s => s.units);
  assert.deepEqual(entries,units.map(u => u.title));
  const report = read('《公基知识大全》编纂与验收总报告.md');
  assert(report.includes('|合计|25|131|832|287,098|523|19|'));
  for (const {filename,counts:[parts,chapters,n,han,tables,,figures]} of volumes) {
    const row = [parts || '—',chapters,n,han.toLocaleString('en-US'),tables,figures];
    assert(report.includes('](chapters/'+filename+')|'+row.join('|')+'|'),filename);
  }
  const html = read('《公基知识大全》电子书.html');
  assert.deepEqual(['article','table','pre'].map(tag => html.match(new RegExp('<'+tag+'\\b','g')).length),[832,523,19]);
  assert.deepEqual([...html.matchAll(/<article id="([^"]+)">/g)].map(m => m[1]),units.map(u => u.id));
  const code = [...html.matchAll(/<pre><code class="language-text">([\s\S]*?)<\/code><\/pre>/g)]
    .map(m => m[1].replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&amp;','&'));
  assert.deepEqual(code,units.flatMap(u => u.blocks.filter(b => b.type === 'figure').map(b => b.text)));
  console.log('OK 六卷 Buffer、规划 832 条、验收报告、电子书 832 article / 523 table / 19 pre');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {values:{source}} = parseArgs({options:{source:{type:'string'}}});
  const read = name => {
    const bytes = readFileSync(new URL('../public/data/zhishiku/'+name+'.json',import.meta.url));
    const obj = JSON.parse(bytes.toString('utf8'));
    assert(bytes.equals(Buffer.from(JSON.stringify(obj)+'\n')),name+' 重复键或非规范 JSON');
    return obj;
  };
  const manifest = read('manifest'), shards = volumes.map(v => read(v.id));
  const buffers = verify(manifest,shards);
  if (source !== undefined) checkSource(source,buffers,shards);
  console.log('OK 6 卷 / 25 篇 / 131 章 / 832 条 / 287,098 汉字 / 523 表 / 2,448 行 / 19 图 / 697 书内链接（附录 230）/ 911 HTTPS 引文');
  console.log('SHA-256',bookHash,'\nFigures',figureHash);
}
