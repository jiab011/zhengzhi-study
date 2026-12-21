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
const bookHash = '94e83f840e91e3f4c3ac4bc4062f4e8983b07a77205abf27722cf7537e40fb83';
// The V2 diagram text (including the blank line in 5-16) matches V1 exactly.
const figureHash = '16063e4c3530b385c3c555bfc7b7a4e723ae47ab07b3d4a95ef167b428da57c9';
const legacyHash = '3314b704c7ad8d0d81ca61164ab7244fcf8bddeba9d038db0ac092539f08e12f';
const fence = '\x60\x60\x60';
export const volumes = [
  // title, parts, chapters, units, visible Han, tables, rows, lists, items, figures, links
  ['政治理论',4,29,194,53904,67,269,114,521,0,34],
  ['时事政治',6,26,163,50987,40,264,134,677,0,253],
  ['河北省省情',5,19,110,33408,37,207,63,391,0,109],
  ['常识',6,42,286,111456,122,655,195,1034,0,61],
  ['公文',4,11,72,23490,31,120,31,142,19,25],
  ['全书高频速查总表',0,4,19,7793,19,227,0,0,0,234]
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
function visible(v,diagramLine = false) {
  assert(typeof v === 'string' && (diagramLine || /\S/.test(v)),'空字段');
  assert(!/[\r\n\uFEFF]|\*\*|\]\(|https?:\/\/|<a |^来源|出处码|[0-9]稿|(?:津|补|知|欧)\d+|[（(]河[一二三四五六][）)]/.test(v),'残留标记或底稿');
  assert(!/(?:[A-Z]|\d+)(?:\.\d+){2,}/.test(v),'点分编码');
  assert(!/\{\{|\}\}|[_＿]{2,}|（\s*）|(?:选择|单选|多选|判断|填空)题|(?:习题|参考答案|正确答案|题干)[：:]|^[A-DＡ-Ｄ][.．、]/.test(v),'挖空或习题');
  return v;
}
const anchor = id => '<a id="' + id + '"></a>';
function directory(manifest) {
  shape(manifest,'schemaVersion id title sections');
  assert.equal(manifest.schemaVersion,2);
  assert.equal(manifest.id,'zhishiku');
  assert.equal(manifest.title,'公基知识大全');
  assert.equal(list(manifest.sections).length,6);
  const index = new Map();
  for (const [i,s] of manifest.sections.entries()) {
    const {id,title,filename} = volumes[i], appendix = i === 5;
    shape(s,'id title file aliases figures toc');
    assert.equal(s.id,id);
    assert.equal(s.title,title);
    assert.equal(s.file,id+'.json');
    assert.deepEqual(s.aliases,appendix ? {'k-a-1':'k-a'} : {});
    const stack = [];
    let previous, serial = 0;
    for (const item of list(s.toc,1)) {
      shape(item,'id level kind title parent');
      const {level,id,kind} = item;
      visible(item.title);
      assert([1,2,3,4,5].includes(level) && !(appendix && (level === 2 || level === 5)));
      assert(!previous || previous.kind === 'unit' || level > previous.level,'空篇、章或节 ' + id);
      const parent = level === 1 ? null : stack[appendix && level === 3 ? 1 : level-1];
      assert(level === 1 || parent && parent.kind !== 'unit','无上级标题 ' + id);
      assert.equal(item.parent,parent?.id ?? null);
      assert(/^k-[a-z0-9-]+$/.test(id));
      if (level === 1) {
        assert.equal(id,'k-' + (appendix ? 'a' : i+1));
        assert.equal(item.title,(appendix ? '附录' : '第'+'一二三四五'[i]+'部分')+'　'+title);
      } else assert(id.startsWith((level === 5 ? stack[3] : parent).id + '-'));
      if (level <= 3) {
        assert.equal(kind,['','volume','part','chapter'][level]);
        if (level === 2) assert.match(item.title,/^第[一二三四五六七八九十]+篇《.+》$/);
        if (level === 3) {
          assert.match(item.title,/^第[一二三四五六七八九十百]+章　.+$/);
          serial = 0;
        }
      } else if (kind === 'section') {
        assert(level === 4 && !appendix);
        assert.match(item.title,/^第[一二三四五六七八九十百]+节　.+$/);
      } else {
        assert.equal(kind,'unit');
        assert(item.title.startsWith((appendix ? '速查' : '知识点') + (++serial) + '　'));
      }
      assert(!index.has(id),'重复锚点 ' + id);
      stack.length = level;
      stack[level] = item;
      index.set(id,{filename,level});
      previous = item;
    }
    assert.equal(previous.kind,'unit');
    for (const [alias,to] of Object.entries(s.aliases)) {
      assert(index.has(to) && !index.has(alias));
      index.set(alias,index.get(to));
    }
  }
  const legacy = [...index.keys()].filter(id => !/-p\d+$/.test(id)).sort();
  assert.equal(index.size,1007);
  assert.equal(legacy.length,995);
  assert.equal(sha([Buffer.from(legacy.join('\n'))]),legacyHash,'旧锚点集合发生变化');
  return index;
}

export function verify(manifest,shards) {
  const index = directory(manifest), figures = [], appendixTargets = new Set();
  const slots = new Set(), blockIds = new Set(), rowIds = new Set(), illustrated = new Set();
  const counts = {body:0,analysis:0,minor:0,notes:0,paragraphs:0,bold:0,nested:0,left:0,right:0,headers:0,cells:0,
    same:0,cross:0,tableLinks:0,single:0,double:0,leads:0,maxRows:0};
  const widths = [0,0,0,0], levels = [0,0,0,0,0,0];
  function register(set,id) {
    assert(!set.has(id),'重复键 ' + id);
    set.add(id);
  }
  assert.equal(list(shards).length,6);
  const buffers = shards.map((shard,i) => {
    const {id,filename,counts:expected} = volumes[i];
    const {toc,aliases} = manifest.sections[i];
    const appendix = i === 5, md = [], figureMap = {};
    const stats = {parts:0,chapters:0,units:0,han:0,tables:0,rows:0,lists:0,items:0,figures:0,internal:0};
    shape(shard,'schemaVersion id sectionId units');
    assert.equal(shard.schemaVersion,2);
    assert.equal(shard.id,'zhishiku');
    assert.equal(shard.sectionId,id);

    function link(span) {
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
      function text(slot,value) {
        visible(value);
        stats.han += value.match(/[\u4e00-\u9fff]/g)?.length || 0;
        register(slots,slot);
        own.add(slot);
        if (!b.deco || !Object.hasOwn(b.deco,slot)) return value;
        const deco = b.deco[slot];
        shape(deco,'','bold links');
        const edits = [];
        for (const name of ['links','bold']) {
          if (!Object.hasOwn(deco,name)) continue;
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
              const nested = edits.find(e => e.to && e.start === span.start && e.end === span.end);
              if (nested) {
                counts.nested++;
                nested.markup = '**' + nested.markup + '**';
                continue;
              }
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
        const raw = text(key,b.text);
        assert.equal(b.style,raw === '**【考点精析】**' ? 'analysis'
          : /^\*\*(?:[一二三四五六七八九十]+、|（[一二三四五六七八九十]+）)[^*]+\*\*$/.test(raw) ? 'minor' : 'body');
        counts[b.style]++;
        md.push(raw);
      } else if (b.type === 'note') {
        shape(b,'id type tag items','deco');
        assert(['【知识延伸】','【知识链接】'].includes(b.tag));
        counts.notes++;
        const paragraphs = list(b.items,1).map((v,j) => text(key+':i'+j,v));
        counts.paragraphs += paragraphs.length;
        md.push('> ' + [text(key+':title',b.tag),...paragraphs].join('\n>\n> '));
      } else if (b.type === 'list') {
        shape(b,'id type ordered items','deco');
        assert.equal(b.ordered,true);
        stats.lists++;
        md.push(list(b.items,1).map((v,j) => {
          stats.items++;
          return (j+1)+'. ' + text(key+':i'+j,v);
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
            return text(row.id+':c'+c,v);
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
        shape(b,'id type anchor caption text','deco');
        stats.figures++;
        assert.equal(b.anchor,'fig-5-'+nn(figures.length+1));
        assert(b.caption.startsWith('图5-'+nn(figures.length+1)+'　'));
        assert(typeof b.text === 'string' && b.text.endsWith('\n') && !/[\r\uFEFF]|\{\{|\}\}|[_＿]{2,}/.test(b.text));
        for (const line of b.text.split('\n')) visible(line,true);
        stats.han += b.text.match(/[\u4e00-\u9fff]/g)?.length || 0;
        register(slots,key);
        figures.push(b.text);
        md.push(anchor(b.anchor),text(key+':title',b.caption),fence+'text\n'+b.text+fence);
      }
      for (const slot of Object.keys(b.deco || {})) assert(own.has(slot),'孤立装饰 ' + slot);
    }

    let at = 0, part, chapter, section;
    function restore(node,unit) {
      const h = toc[at++];
      assert(h && h.id === node.id && h.title === node.title,'目录与内容不符 ' + node.id);
      assert.equal(h.kind === 'unit',unit);
      if (unit) {
        assert.equal(node.partTitle,part);
        assert.equal(node.chapterTitle,chapter);
        assert.equal(node.sectionTitle,section);
        list(node.blocks,1);
        stats.units++;
      } else {
        shape(node,'id level kind title parent blocks');
        assert.equal(h.kind,node.kind);
        assert.equal(h.level,node.level);
        assert.equal(h.parent,node.parent);
        if (h.level === 2) { part = h.title; stats.parts++; }
        if (h.level === 3) { chapter = h.title; section = undefined; stats.chapters++; }
        if (h.level === 4) section = h.title;
        counts.leads += list(node.blocks).length;
      }
      register(slots,h.id);
      stats.han += h.title.match(/[\u4e00-\u9fff]/g).length;
      md.push(anchor(h.id),'#'.repeat(h.level)+' '+h.title);
      for (const [j,b] of node.blocks.entries()) {
        if (b.type === 'figure') {
          assert(unit && i === 4);
          illustrated.add(h.id);
          figureMap[b.anchor] = h.id;
        }
        restoreBlock(b,h.id+'-b'+nn(j+1));
      }
      for (const [alias,to] of Object.entries(aliases)) if (to === h.id) md.push(anchor(alias));
    }
    for (const unit of list(shard.units,1)) {
      shape(unit,'id title chapterTitle lead blocks'+(appendix ? '' : ' partTitle'),'sectionTitle');
      for (const head of list(unit.lead)) restore(head,false);
      restore(unit,true);
    }
    assert.deepEqual(manifest.sections[i].figures,figureMap);
    assert.equal(at,toc.length,'未入库标题');
    const raw = md.join('\n\n') + '\n';
    assert(!/(?:下列|以下|题干|[？?])[^\n]{0,200}\s*[AＡ][.．、][\s\S]{1,350}[BＢ][.．、]/.test(raw),'疑似习题');
    assert.deepEqual(Object.values(stats),expected,filename);
    return Buffer.from(raw);
  });
  assert.deepEqual(counts,{body:2746,analysis:10,minor:277,notes:182,paragraphs:185,bold:5054,nested:15,left:895,right:41,
    headers:936,cells:5145,same:396,cross:320,tableLinks:469,single:220,double:7,leads:15,maxRows:34});
  assert.deepEqual(widths,[43,243,29,1]);
  assert.deepEqual(levels,[0,0,1,9,706,0]);
  assert.deepEqual([appendixTargets.size,illustrated.size,figures.join('').split('\n').length-1],[119,15,190]);
  assert.deepEqual([slots.size,blockIds.size,rowIds.size],[13290,4087,1742]);
  assert.equal(sha(buffers),bookHash);
  assert.equal(sha(figures.map(s => Buffer.from(s))),figureHash);
  return buffers;
}

function checkSource(source,buffers,manifest,shards) {
  // Never open paths supplied by the release list. Its Windows paths identify
  // the originals by suffix, even when the source directory has been moved.
  const release = JSON.parse(readFileSync(join(source,'_staging/build/v2release.json'),'utf8'));
  const read = name => {
    const entries = release.filter(r => r.file.replaceAll('\\','/').endsWith('/'+name));
    assert.equal(entries.length,1,name+' 发稿记录缺失或重复');
    const bytes = readFileSync(join(source,name));
    assert.equal(bytes.length,entries[0].bytes,name+' 字节数与发稿记录不符');
    assert.equal(sha([bytes]),entries[0].sha256,name+' SHA-256 与发稿记录不符');
    return bytes;
  };
  for (const [i,{filename}] of volumes.entries()) {
    assert(buffers[i].equals(read('chapters/'+filename)),filename+' 字节不一致');
  }
  const plan = read('00_全书总目录与排版规划.md').toString('utf8');
  const entries = [...plan.matchAll(/^ *- \[([^\]]+)\]\(chapters\/([^#]+)#(k-[\w-]+)\)$/gm)];
  const headings = manifest.sections.flatMap((s,i) => s.toc.map(h => [h.title,volumes[i].filename,h.id]));
  assert.deepEqual(entries.map(m => m.slice(1)),headings);
  const units = shards.flatMap(s => s.units);
  const report = read('《公基知识大全》编纂与验收总报告.md').toString('utf8');
  assert(report.includes('|合计|1,082,305|25|131|844|281,038|316|537|2,765|19|'));
  for (const [i,{filename,counts:[parts,chapters,n,han,tables,,groups,items,figures]}] of volumes.entries()) {
    const row = [buffers[i].length.toLocaleString('en-US'),parts || '—',chapters,n,han.toLocaleString('en-US'),tables,groups,items,figures];
    assert(report.includes('](chapters/'+filename+')|'+row.join('|')+'|'),filename);
  }
  const html = read('《公基知识大全》电子书.html').toString('utf8');
  assert.deepEqual([...html.matchAll(/<h[1-5] id="(k-[\w-]+)"/g)].map(m => m[1]),headings.map(h => h[2]));
  const lists = html.match(/<ol class="dense">[\s\S]*?<\/ol>/g);
  assert.deepEqual([html.match(/<table>/g).length,lists.length,lists.join('').match(/<li>/g).length],[316,537,2765]);
  const code = [...html.matchAll(/<figure id="(fig-5-\d\d)"[^>]*>[\s\S]*?<pre[^>]*>([\s\S]*?)<\/pre>/g)]
    .map(m => [m[1],m[2].replace(/<\/?span[^>]*>/g,'')+'\n']);
  // The reference HTML omits one internal blank line in 5-16. Only its
  // comparison is adjusted. The Markdown bytes and the JSON stay untouched.
  const figures = units.flatMap(u => u.blocks.filter(b => b.type === 'figure'));
  assert.deepEqual(code,figures.map(b => [b.anchor,b.anchor === 'fig-5-16'
    ? b.text.replace('纸张下边缘\n\n末面','纸张下边缘\n末面') : b.text]));
  console.log('OK v2release.json · 六卷逐字节、规划 1,006 个标题、验收报告、电子书 316 表 / 537 组 / 19 图');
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
  if (source !== undefined) checkSource(source,buffers,manifest,shards);
  console.log('OK V2 · 6 卷 / 25 篇 / 131 章 / 825 知识点 + 19 速查 = 844 条 / 281,038 可见汉字 / 316 表 / 1,742 行 / 537 组 2,765 项 / 19 图 / 716 书内链接（附录 234）/ 995 旧锚点 + 12 新词条 + 19 图锚');
  console.log('SHA-256',bookHash,'\nFigures',figureHash);
}
