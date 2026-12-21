// Read-only knowledge projections. Neither questions nor study records are indexed.
(() => {
  'use strict';
  const sources = new Map();
  const safe = id => typeof id === 'string' && /^[a-zA-Z0-9][\w-]{0,95}$/.test(id) && !(id in Object.prototype);
  function requireData(ok) { if (!ok) throw Error('讲义格式无效'); }
  function publicBook({ id, title, priority, route, data }) {
    requireData(safe(id) && !['gongji','zhengzhi','moni','cuoti','xingce','chongci'].includes(id.toLowerCase()) &&
      route === '/zhishiku' && /^\/data\/zhishiku\/[a-zA-Z0-9][\w-]*\.json$/.test(data) &&
      typeof title === 'string' && title && Number.isFinite(priority));
    return Object.freeze({ id, title, priority, route, data, visibility: 'public', format: 'book-v1' });
  }
  function register(cfg) {
    const book = publicBook(cfg);
    requireData(!sources.has(book.id));
    sources.set(book.id, book);
    return book;
  }
  for (const [id, title, priority] of [['gongji','公基串讲讲义',60], ['zhengzhi','小黑政治理论',50]]) {
    sources.set(id, Object.freeze({ id, title, priority, route: '/' + id, visibility: 'public', format: id }));
  }
  const daquan = register({ id:'zhishiku', title:'公基知识大全', priority:100, route:'/zhishiku',
    data:'/data/zhishiku/manifest.json' });

  function fingerprint(value) {
    let hash = 2166136261;
    for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
    return (hash >>> 0).toString(36);
  }
  const segmenter = globalThis.Intl?.Segmenter && new Intl.Segmenter('zh', { granularity:'grapheme' });
  const strip = s => s.replace(/[\s\p{P}\p{S}]/gu, '');
  // Ordinary Chinese prose has a one-to-one NFKC mapping. Allocate offset maps
  // only for matching fields, and use graphemes for compatibility expansions.
  function normalize(text, mapped = true) {
    const simple = !/[^\u0000-\u007f\u3000-\u303f\u3400-\u9fff\uff01-\uff5e]/.test(text);
    const offsetMap = [];
    if (simple && !mapped) return { compact:strip(text.normalize('NFKC').toLowerCase()) };
    let compact = '', start = 0;
    for (const part of !simple && segmenter ? segmenter.segment(text) : text) {
      const ch = part.segment || part, end = start + ch.length;
      const out = strip(ch.normalize('NFKC').toLowerCase());
      compact += out;
      if (mapped) for (let i = 0; i < out.length; i++) offsetMap.push({ start, end });
      start = end;
    }
    return { compact, offsetMap };
  }
  function field(role, slot, plain, bold = [], blanks = []) {
    return { role, slot, plain, bold, blanks, compact:normalize(plain, false).compact };
  }
  function activeBlanks(plain, candidates, overrides, slot) {
    const out = [];
    if (overrides?.contentVersion === 2) {
      return (overrides.added?.[slot] || []).filter(b => b?.answer && !b.answer.includes('\n') &&
        b.start >= 0 && b.end === b.start + b.answer.length && plain.slice(b.start, b.end) === b.answer);
    }
    for (const b of [...candidates, ...(overrides?.added?.[slot] || [])]) {
      if (!b || overrides?.disabled?.[b.id]) continue;
      const answer = b.answer || plain.slice(b.start,b.end);
      if (typeof answer !== 'string' || !answer) continue;
      let best = -1;
      for (let i = plain.indexOf(answer); i >= 0; i = plain.indexOf(answer, i + 1)) {
        if (out.some(x => x.start < i + answer.length && i < x.end)) continue;
        if (best < 0 || Math.abs(i - b.start) < Math.abs(best - b.start)) best = i;
        if (best === b.start) break;
      }
      if (best >= 0) out.push({ id:b.id, start:best, end:best + answer.length, answer });
    }
    return out.sort((a,b) => a.start - b.start);
  }
  function markup(role, slot, raw, overlay = {}, cursor) {
    const candidates = [], bold = [];
    let removed = 0;
    const src = String(raw ?? '').replace(/\r\n?/g, '\n');
    // Consume the original block cursor exactly once, including edited cells.
    let text = cursor ? src.replace(/\{\{([^{}]+)\}\}/g, (_, answer, at) => {
      const id = cursor.list?.[cursor.i++]?.id || slot + '-' + at;
      candidates.push({ id, answer, start:at - removed });
      removed += 4;
      return answer;
    }) : src;
    const edit = overlay.textEdits?.[slot];
    const edited = typeof edit === 'string' ? edit : edit?.text;
    if (typeof edited === 'string') text = edited.replace(/\r\n?/g, '\n');
    removed = 0;
    const plain = text.replace(/\*\*((?:(?!\*\*)[^\n])+?)\*\*/g, (_, inner, at) => {
      const start = at - removed;
      bold.push({ start, end:start + inner.length });
      if (edited == null) for (const b of candidates) {
        if (b.start > start) b.start -= b.start >= start + inner.length + 4 ? 4 : 2;
      }
      removed += 4;
      return inner;
    });
    return field(role, slot, plain, bold, activeBlanks(plain, candidates, null, slot));
  }

  function project(source, section, unit, overlay = {}, seen = new Set()) {
    const result = [], blocks = [], black = source.id === 'zhengzhi';
    const root = { source:source.id, section:section.id, unit:unit.id };
    const path = [...new Set([source.title, section.title, unit.partTitle, unit.chapterTitle,
      unit.sectionTitle, unit.title, unit.bookRef].filter(Boolean))];
    requireData(safe(unit.id) && safe(section.id) && Array.isArray(unit.blocks));
    function add(coords, block, fields) {
      const target = { ...root, ...coords };
      const key = JSON.stringify([source.id, section.id, unit.id, target.kind, target.pk || target.row || target.block || '']);
      if (black && target.kind !== 'unit') target.fingerprint = fingerprint(fields.map(f => f.plain).join('\n'));
      result.push({ key, target, source, breadcrumb:path, title:block.title, block, fields });
    }
    if (source.id === daquan.id) {
      // One shared article per unit. Lead headings are searchable by their
      // original anchors, including a section when points are at level 5.
      const titles = [], article = {type:'单元',title:unit.title,fields:titles,children:blocks};
      add({kind:'unit'},article,titles);
      for (const node of [...unit.lead,unit]) {
        const name = field('标题',node.id,node.title);
        titles.push(name);
        blocks.push({type:'标题',level:node.level || (unit.sectionTitle ? 5 : 4),fields:[name]});
        for (const b of node.blocks) {
          const id = b.id, fields = [];
          const slot = (role,key,text) => {
            const d = b.deco?.[key];
            const f = field(role,key,text,d?.bold);
            if (d?.links) f.links = d.links;
            return f;
          };
          const block = {id,fields,title:unit.title};
          if (b.type === 'table') {
            block.type = '表格';
            block.align = b.align;
            block.headers = b.columns.map((v,j) => slot('列名',id+':h:'+j,v));
            fields.push(...block.headers);
            block.rows = b.rows.map(r => ({id:r.id,
              cells:r.cells.map((v,j) => slot(j ? '表格' : '首列',r.id+':c'+j,v))}));
          } else if (b.type === 'list' || b.type === 'note') {
            block.type = b.type === 'list' ? '列表' : '引用';
            if (b.tag) fields.push(slot('提示',id+':title',b.tag));
            fields.push(...b.items.map((v,j) => slot('正文',id+':i'+j,v)));
          } else if (b.type === 'figure') {
            block.type = '图示';
            fields.push(slot('标题',id+':title',b.caption),field('图体',id,b.text));
          } else {
            requireData(b.type === 'para');
            block.type = '正文';
            block.style = b.style;
            fields.push(slot(block.type,id,b.text));
          }
          blocks.push(block);
          add({kind:'block',block:id},block,fields);
          for (const row of block.rows || []) add({kind:'row',block:id,row:row.id},block,row.cells);
        }
      }
      for (const entry of result) entry.article = article;
      return result;
    }
    const unitFields = [black ? field('标题',unit.id,unit.title || '') : markup('标题',unit.id + ':title',unit.title,overlay)];
    for (const name of [section.title, unit.partTitle, unit.chapterTitle]) {
      if (name && !seen.has(name)) {
        seen.add(name);
        unitFields.push(!black && name === unit.partTitle ? markup('标题',unit.id + ':partTitle',name,overlay) :
          field('标题',unit.id + ':' + unitFields.length,name));
      }
    }
    add({kind:'unit'}, { type:'单元', title:unit.title, children:blocks }, unitFields);
    let heading = '';
    function pit(item, pk, title) {
      requireData(safe(pk));
      const fields = [], texts = new Set();
      for (const [role, name, text] of [
        ['原句','text',item.text], ['错误说法','wrong',item.wrong], ['正确说法','right',item.right],
        ['答案','ansRaw',item.ansRaw], ['纠正','corrections',item.corrections?.join('、')], ['简析','note',item.note]
      ]) {
        if (!text || texts.has(text)) continue;
        texts.add(text);
        fields.push(field(role, pk + ':' + name, text));
      }
      add({kind:'pk', pk}, {type:'排坑', title:title || '判断与纠正', correct:item.isCorrect,
        quotes:(item.spans || []).map(s => s.quote).filter(Boolean), fields}, fields);
    }
    for (const [i, b] of unit.blocks.entries()) {
      const id = black ? unit.id + '-b-' + i : b.id;
      requireData(safe(id));
      if (b.type === 'paikeng') { pit(b, id, b.title); continue; }
      const cursor = { list:b.blanks, i:0 };
      const fields = [], block = { fields, type:'正文' };
      const slot = (role, key, text, blanks) => markup(role, key, text, overlay, blanks ? cursor : null);
      if (black) {
        if (b.kind === 'callout') {
          block.type = '提示';
          fields.push(field('标题',id + ':label',b.label || ''), field('正文',id,b.text || ''));
        } else {
          let plain = '';
          const blanks = [];
          for (const s of b.segments) {
            if (s.type === 'blank') {
              blanks.push({ id:s.id, start:plain.length, end:plain.length + s.answer.length, answer:s.answer });
              plain += s.answer;
            } else plain += s.text;
          }
          if (/^h[345]$/.test(b.kind)) block.level = Number(b.kind[1]);
          fields.push(field(block.level ? '标题' : '正文', id, plain, [], blanks));
        }
      } else if (b.type === 'table' && source.id !== 'gongji') {
        block.type = '表格';
        block.caption = slot('标题', id + ':title', b.caption || b.title);
        block.headers = b.columns.map((v,j) => slot('列名',id + ':h:' + j,v));
        fields.push(block.caption,...block.headers);
        block.rows = b.rows.map(r => {
          requireData(safe(r.id) && r.cells.length === block.headers.length);
          return { id:r.id, cells:r.cells.map((v,j) => slot(j ? '表格' : '首列',r.id + ':c' + j,v,true)) };
        });
      } else if (b.type === 'table') {
        block.type = '表格';
        block.colWidths = b.colWidths;
        requireData(Array.isArray(b.colWidths) && b.colWidths.length && b.colWidths.every(w => w > 0 && w <= 100));
        block.caption = slot('标题', id + ':title', b.caption || '');
        const row = (r, head) => {
          requireData(safe(r.id) && Array.isArray(r.cells));
          const cells = r.cells.flatMap((c,j) => {
            if (c.vContinue) return [];
            const f = slot(head ? '列名' : c.col ? '表格' : '首列',r.id + ':c' + j,c.text,true);
            return [{ ...f, col:c.col, colspan:c.colspan, rowspan:c.rowspan, note:c.originalMarginNote }];
          });
          return { id:r.id, unit:r.unitId || unit.id, cells, gridAfter:r.gridAfter };
        };
        block.headRows = b.hasHeader ? b.headers.map(r => row(r,true)) : [];
        block.headers = block.headRows.flatMap(r => r.cells);
        fields.push(block.caption,...block.headers);
        block.rows = b.rows.map(r => row(r,false));
      } else if (b.type === 'tip') {
        const edit = overlay.tipEdits?.[id];
        block.type = '提示';
        fields.push(slot('类别',id + ':kind',b.kind),
          slot('标题',id + ':title',edit?.title ?? b.title), slot('正文',id + ':text',edit?.text ?? b.text));
      } else if (b.type === 'heading') {
        block.level = b.level || 3;
        fields.push(slot('标题',id + ':heading',b.text || b.title));
      } else {
        requireData(b.type === 'para');
        if (b.title) fields.push(slot('标题',id + ':title',b.title));
        fields.push(slot('正文',id,b.text,true));
      }
      if (block.level) { block.type = '标题'; heading = fields[0].plain; }
      const p = fields.find(f => f.role === '正文'), first = p?.bold[0];
      block.title = fields.find(f => f.role === '标题')?.plain ||
        (first && first.start < 12 && p.plain.slice(first.start,first.end)) || heading || unit.title;
      blocks.push(block);
      const extra = [];
      for (const [name,role] of [['aliases','别名'],['tags','标签'],['keywords','关键词']]) {
        for (const text of b[name] || []) extra.push(field(role,id + ':meta:' + extra.length,text));
      }
      add({kind:'block',block:id}, block, fields.concat(extra));
      for (const row of block.rows || []) add({kind:'row',unit:row.unit || unit.id,block:id,row:row.id},block,row.cells);
    }
    for (const [i, block] of blocks.entries()) if (block.level) {
      let end = i + 1;
      while (end < blocks.length && !(blocks[end].level <= block.level)) end++;
      block.children = blocks.slice(i + 1,end);
    }
    for (const [g, group] of (unit.paikengGroups || []).entries()) {
      group.items.forEach((item,i) => pit(item, black ? unit.id + '-pk-' + g + '-' + i : item.id, group.title));
    }
    // Only public question stems are cross-searchable. No keys, answers, choices or private corrections enter this index.
    for (const { id, stem } of unit.practiceStems || []) {
      requireData(/^gj-q-bs-\d{3}$/.test(id));
      const fields = [field('题干',id + ':stem',stem)];
      add({ kind:'block', block:id }, {type:'选择题',title:'T' + id.slice(-3),fields},fields);
    }
    return result;
  }

  const literal = s => s.normalize('NFKC').toLowerCase().replace(/\s/g,'');
  const titleText = s => literal(s.replace(/^(?:(?:知识点|速查)\d+|第[一二三四五六七八九十百]+(?:部分|章|节))　/,''));
  function searchTerm(raw) {
    const text = literal(raw).replace(/^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu,'');
    return {raw,text,compact:normalize(raw,false).compact};
  }
  function match(f, term, query) {
    if (!term || !f.compact.includes(term)) return [];
    const map = f.offsetMap ||= normalize(f.plain).offsetMap;
    const ranges = [];
    for (let i = f.compact.indexOf(term); i >= 0;) {
      let start = map[i].start, end = map[i + term.length - 1].end;
      // Compact matching is a cheap candidate test. In the reference book
      // punctuation between words still matters (拉斐尔（《雅典学院》).
      if (query && (end-start !== term.length || query.text !== term) &&
          literal(f.plain.slice(start,end)) !== query.text) {
        i = f.compact.indexOf(term,i+1);
        continue;
      }
      if (f.plain[start - 1] === '《' && f.plain[end] === '》') { start--; end++; }
      ranges.push({ start, end });
      i = f.compact.indexOf(term,i + term.length);
    }
    return ranges;
  }
  function rank(f, term, point) {
    const exact = f.compact === term;
    if (['标题','列名','别名'].includes(f.role)) return exact ? 100 : 90;
    if (f.role === '首列') return exact ? 80 : 75;
    if (['标签','关键词'].includes(f.role)) return 50;
    const bold = f.bold.find(b => point.start >= b.start && point.end <= b.end);
    return bold ? (normalize(f.plain.slice(bold.start,bold.end),false).compact === term ? 100 : 90) : 60;
  }
  const preferred = s => s.priority >= 100 ? s.priority : 0;
  const compare = (a,b) => preferred(b) - preferred(a) || b.tier - a.tier || b.exact - a.exact || b.priority - a.priority ||
    a.start - b.start || a.ordinal - b.ordinal || a.key.localeCompare(b.key);
  function find(entries, raw) {
    const hits = [];
    scan(entries,0,entries.length,searchTerm(raw),hits,0);
    return hits.sort(compare);
  }
  function scan(entries,fromIndex,toIndex,query,hits,base) {
    const {raw,compact:term} = query;
    if (!term) return;
    for (let i = fromIndex; i < toIndex; i++) {
      const e = entries[i], ordinal = base+i, reference = e.source.id === daquan.id;
      const matches = [];
      for (const f of e.fields) {
        const ranges = match(f,term,reference && query);
        if (!ranges.length) continue;
        let tier = e.block.type === '选择题' ? 30 : e.target.pk ? 40 : rank(f,term,ranges[0]);
        if (reference && f.role === '标题' && titleText(f.plain) === query.text) tier = 110;
        // A complete work title 《尔雅》 beats a mention inside 《尔雅·释地》.
        if (reference && f.plain[ranges[0].start] === '《') tier = Math.max(tier,85);
        matches.push({ f, ranges, tier, exact:+f.plain.includes(raw), start:ranges[0].start });
      }
      if (!matches.length) continue;
      matches.sort((a,b) => b.tier-a.tier || b.exact-a.exact || a.start-b.start);
      const { f, ranges, tier, exact, start } = matches[0];
      const meta = ['别名','标签','关键词'].includes(f.role);
      const dest = meta ? e.block.fields[0] : f;
      const range = meta ? { start:0, end:dest.plain.length } : ranges[0];
      const target = { ...e.target, slot:dest.slot };
      const from = Math.max(0,start-14), to = Math.min(f.plain.length,ranges[0].end+26);
      hits.push({ ...e, target, key:e.key, ordinal, priority:e.source.priority, tier, exact, start, matches,
        field:dest, range, match:{ ...range, fingerprint:fingerprint(dest.plain) },
        snippet:(meta ? f.role + '命中 · ' : '') + (from ? '…' : '') + f.plain.slice(from,to) + (to < f.plain.length ? '…' : '') });
    }
  }
  function direct(hits) {
    const seen = new Set(), units = new Set(), first = [], rest = [];
    for (const h of hits) {
      const t = h.target, unit = [t.source,t.section,t.unit].join('/'), key = unit + '/' + (t.block || t.pk || '');
      if (seen.has(key)) continue;
      seen.add(key);
      if (!units.has(unit)) first.push(h);
      else if (rest.length < 2) rest.push(h);
      units.add(unit);
      if (first.length === 3) break;
    }
    // Row hits share their table projection. Count only the three displayed
    // blocks, without cloning thousands of hits for a common character.
    return first.concat(rest).sort((a,b) => preferred(b)-preferred(a)).slice(0,3).map(h => ({
      ...h,rows:h.block?.rows ? hits.reduce((n,e) => n + (e.block === h.block && e.target.row ? 1 : 0),0) : 0
    }));
  }

  async function json(path, signal) {
    const r = await fetch(path, { credentials:'same-origin', redirect:'error', signal,
      cache:path.startsWith('/api/') ? 'no-store' : 'default' });
    if (!r.ok || r.redirected) throw Error('讲义暂不可用');
    return r.json();
  }
  function mergeEdits(local, cloud, pending) {
    const out = {};
    for (const name of ['textEdits','tipEdits']) {
      const values = out[name] = Object.create(null);
      const add = (records, merge) => {
        for (const [k,v] of Object.entries(records || {})) {
          if (!/^[\w-]+(?::[\w-]+)*$/.test(k) || k in Object.prototype) continue;
          if (!merge || !Object.hasOwn(values,k) || +v?.updatedAt > (+values[k]?.updatedAt || 0)) values[k] = v;
        }
      };
      add((cloud === undefined ? local : cloud)?.[name],false);
      if (pending && cloud !== undefined) add(local?.[name],true);
    }
    return out;
  }
  async function readOverlay(host, signal) {
    if (host.owner == null) return {};
    if (host.overlay) return host.overlay();
    const guest = host.owner === 'guest';
    const key = guest ? 'gongji_study_guest' : 'gongji_study_user_' + host.owner;
    let local, pending, cloud;
    try {
      local = JSON.parse(localStorage.getItem(key));
      pending = localStorage.getItem(key + '_pending');
    } catch {}
    if (!guest) {
      try {
        const result = await json('/api/modules/gongji/state',signal);
        if (String(result.ownerId) !== host.owner) return {};
        cloud = result.state || null;
      } catch {}
      if (!await host.verify()) return {};
    }
    const visible = st => st?.contentVersion === 2 && st.lectureView === 'personal' ? st : {};
    return mergeEdits(visible(local),cloud === undefined ? undefined : visible(cloud),pending);
  }

  const sections = new Set(['falv','makesi','zhengzhi','wenshi','shengqing','jingji','gongwen']);
  function validSection(s) {
    return sections.has(s?.id) && s.file === s.id + '.json';
  }
  const nn = n => String(n).padStart(2,'0');
  const directories = new WeakMap();
  const validVolume = id => typeof id === 'string' && /^vol0[1-6]$/.test(id);
  function checkManifest(book) {
    requireData(book.schemaVersion === 2 && book.id === daquan.id && book.title === daquan.title &&
      Array.isArray(book.sections) && book.sections.length === 6);
    const directory = new Map();
    for (const [i,section] of book.sections.entries()) {
      const {id,file,title,toc,aliases,figures} = section, appendix = i === 5;
      requireData(validVolume(id) && id === 'vol'+nn(i+1) && file === id+'.json' &&
        typeof title === 'string' && title && Array.isArray(toc) && toc.length &&
        figures && typeof figures === 'object' && !Array.isArray(figures) &&
        aliases && !Array.isArray(aliases) && typeof aliases === 'object' &&
        Object.keys(aliases).length === +appendix && (!appendix || aliases['k-a-1'] === 'k-a'));
      const stack = [], pending = [];
      let previous;
      for (const h of toc) {
        const {level,kind,id,title} = h;
        const parent = level === 1 ? null : stack[appendix && level === 3 ? 1 : level-1];
        requireData([1,2,3,4,5].includes(level) && !(appendix && (level === 2 || level === 5)) &&
          (!previous || previous.kind === 'unit' || level > previous.level) &&
          safe(id) && !directory.has(id) && !pending.some(p => p.id === id) && typeof title === 'string' &&
          title && !/(?:[A-Z]|\d+)(?:\.\d+){2,}/.test(title) && h.parent === (parent?.id ?? null) &&
          (level === 1 ? id === 'k-'+(appendix ? 'a' : i+1) : parent && parent.kind !== 'unit' &&
            id.startsWith((level === 5 ? stack[3] : parent).id+'-')));
        if (level === 1) requireData(kind === 'volume' && /^(?:第[一二三四五]部分|附录)　.+/.test(title));
        else if (level === 2) requireData(kind === 'part' && /^第.+篇《.+》$/.test(title));
        else if (level === 3) requireData(kind === 'chapter' && /^第.+章　.+/.test(title));
        else if (kind === 'section') requireData(level === 4 && !appendix && /^第.+节　.+/.test(title));
        else requireData(kind === 'unit' && (appendix ? /^速查\d+　.+/ : /^知识点\d+　.+/).test(title));
        previous = h;
        stack.length = level;
        stack[level] = h;
        pending.push(h);
        if (kind === 'unit') {
          for (const item of pending) directory.set(item.id,{section,unit:id,slot:item.id});
          pending.length = 0;
        }
      }
      requireData(!pending.length);
      if (appendix) directory.set('k-a-1',directory.get('k-a'));
      for (const [anchor,unit] of Object.entries(figures)) {
        const dest = directory.get(unit);
        requireData(i === 4 && /^fig-5-(?:0[1-9]|1\d)$/.test(anchor) && dest?.section === section && dest.unit === unit);
      }
    }
    directories.set(book,directory);
    return book;
  }
  function checkVolume(shard,section,directory) {
    requireData(shard.schemaVersion === 2 && shard.id === daquan.id &&
      shard.sectionId === section.id && Array.isArray(shard.units));
    let cursor = 0, part, chapter, sectionTitle, figures = 0;
    function content(node,heading) {
      requireData(node.id === heading.id && node.title === heading.title && Array.isArray(node.blocks) &&
        !node.mcqs && !node.paikengGroups);
      for (const [i,b] of node.blocks.entries()) {
        const id = node.id+'-b'+nn(i+1);
        requireData(b.id === id && !b.blanks && !b.mcqs &&
          (!('deco' in b) || b.deco && typeof b.deco === 'object' && !Array.isArray(b.deco)));
        let seen = 0;
        function slot(key,value) {
          requireData(typeof value === 'string' && value && !/\{\{|\}\}|^来源|(?:[A-Z]|\d+)(?:\.\d+){2,}/.test(value));
          const d = b.deco?.[key];
          if (!d) return;
          seen++;
          requireData((d.bold || d.links) && (!('bold' in d) || Array.isArray(d.bold)) &&
            (!('links' in d) || Array.isArray(d.links)));
          let end = 0, previous;
          for (const span of [...(d.bold || []),...(d.links || [])].sort((a,b) => a.start-b.start)) {
            const nested = previous && !previous.to && span.to && previous.start === span.start && previous.end === span.end;
            requireData(Number.isInteger(span.start) && Number.isInteger(span.end) &&
              (nested || end <= span.start) && span.start < span.end && span.end <= value.length);
            previous = span;
            end = span.end;
          }
          for (const link of d.links || []) requireData(!('url' in link) && directory.has(link.to));
        }
        if (b.type === 'para') {
          requireData(['body','minor','analysis'].includes(b.style));
          slot(id,b.text);
        } else if (b.type === 'list' || b.type === 'note') {
          requireData(Array.isArray(b.items) && b.items.length);
          if (b.type === 'note') {
            requireData(['【知识链接】','【知识延伸】'].includes(b.tag));
            slot(id+':title',b.tag);
          } else requireData(b.ordered === true && !b.tag);
          b.items.forEach((v,j) => slot(id+':i'+j,v));
        } else if (b.type === 'figure') {
          requireData(b.anchor === 'fig-5-'+nn(++figures) && section.figures[b.anchor] === node.id);
          slot(id+':title',b.caption);
          slot(id,b.text);
          requireData(b.text.endsWith('\n'));
        } else {
          requireData(b.type === 'table' && Array.isArray(b.columns) && b.columns.length >= 2 && b.columns.length <= 5 &&
            Array.isArray(b.align) && b.align.length === b.columns.length && b.align.every(a => a === 'left' || a === 'right') &&
            Array.isArray(b.rows) && b.rows.length);
          b.columns.forEach((v,j) => slot(id+':h:'+j,v));
          b.rows.forEach((r,j) => {
            requireData(r.id === id+'-r'+nn(j+1) && Array.isArray(r.cells) && r.cells.length === b.columns.length);
            r.cells.forEach((v,k) => slot(r.id+':c'+k,v));
          });
        }
        if (b.deco) requireData(Object.keys(b.deco).length === seen);
      }
    }
    for (const u of shard.units) {
      requireData(Array.isArray(u.lead));
      for (const lead of u.lead) {
        const h = section.toc[cursor++];
        requireData(h && h.kind !== 'unit' && lead.kind === h.kind && lead.level === h.level && lead.parent === h.parent);
        content(lead,h);
        if (h.level === 2) part = h.title;
        if (h.level === 3) { chapter = h.title; sectionTitle = undefined; }
        if (h.level === 4) sectionTitle = h.title;
      }
      const h = section.toc[cursor++];
      requireData(h?.kind === 'unit' && u.partTitle === part && u.chapterTitle === chapter &&
        u.sectionTitle === sectionTitle && h.level === (sectionTitle ? 5 : 4) && u.blocks?.length);
      content(u,h);
    }
    requireData(cursor === section.toc.length && figures === Object.keys(section.figures).length);
    return shard;
  }
  function create(host) {
    const resources = new Map(), built = new Map(), hot = new Map();
    let controller = new AbortController(), overlay;
    function once(cache,key,load) {
      if (cache.has(key)) return cache.get(key);
      const task = Promise.resolve().then(load).catch(err => {
        if (cache.get(key) === task) cache.delete(key);
        throw err;
      });
      cache.set(key,task);
      return task;
    }
    // Bound concurrent transfers even when two terms arrive during a cold load.
    const waiting = [], priority = [];
    let running = 0;
    async function transfer(load,high = false) {
      const {signal} = controller;
      if (running >= 3) {
        const queue = high ? priority : waiting;
        await new Promise(resolve => queue.push(resolve));
      } else running++;
      try {
        signal.throwIfAborted();
        return await load(signal);
      } finally {
        const next = priority.shift() || waiting.shift();
        if (next) next();
        else running--;
      }
    }
    function fetchBook(path) {
      return transfer(async signal => {
        const value = await json(path,signal);
        if (path === '/data/zhengzhi/zhengzhi.json') {
          // Retain no embedded unit.mcqs, even in this short-lived memory cache.
          return {parts:value.parts.map(({id,title,chapters}) => ({id,title,chapters:chapters.map(c => ({
            units:c.units.map(({mcqs,...unit}) => unit)
          }))}))};
        }
        if (path.startsWith('/data/gongji/') && !path.endsWith('/manifest.json')) {
          const {schemaVersion,sectionId,units} = value;
          requireData(path === '/data/gongji/' + sectionId + '.json' && schemaVersion === 2 && Array.isArray(units));
        return {schemaVersion,sectionId,units,stems:(value.mcqs || []).filter(q => !q.deprecated)
          .map(({id,stem,unitId}) => ({id,stem,unitId}))};
        }
        return value;
      },path.startsWith('/data/zhishiku/'));
    }
    // Validate inside once so even successful HTTP responses with bad data
    // are evicted. Only the identifier below can select a sharded resource.
    function data(path,validate) {
      return once(resources,path,async () => {
        const book = await fetchBook(path);
        return validate ? validate(book) : book;
      });
    }
    function readManifest() { return data(daquan.data,checkManifest); }
    async function readVolume(sectionId) {
      requireData(validVolume(sectionId));
      const book = await readManifest();
      const section = book.sections.find(s => s.id === sectionId);
      requireData(section && section.file === sectionId+'.json');
      return data('/data/zhishiku/'+sectionId+'.json',shard => checkVolume(shard,section,directories.get(book)));
    }
    async function plans(source, target, term) {
      if (source.id === daquan.id) {
        const book = await readManifest(), directory = directories.get(book);
        const dest = target && directory.get(target.unit);
        if (target && (!dest || target.section != null && dest.section.id !== target.section)) return [];
        // Chinese titles and their unnumbered names both prioritize a volume.
        function priority(section) {
          if (!term) return 0;
          let match = 0;
          for (const h of section.toc) {
            const title = literal(h.title);
            if (title === term.text || titleText(h.title) === term.text) return 2;
            if (title.includes(term.text)) match = 1;
          }
          return match;
        }
        return book.sections.filter(s => !dest || s === dest.section).map(section => ({
          section,dest,order:book.sections.indexOf(section),
          priority:priority(section),
          load:async () => (await readVolume(section.id)).units
        })).sort((a,b) => b.priority-a.priority);
      }
      if (source.id === 'gongji') {
        const manifest = host.manifest || await data('/data/gongji/manifest.json');
        requireData(manifest.schemaVersion === 2 && Array.isArray(manifest.sections));
        return manifest.sections.filter(s => !target || target.section === s.id).map(s => ({
          section:s, load:async () => {
            requireData(validSection(s));
            const local = host.gongji && await transfer(() => host.gongji(s.id));
            const shard = local || await data('/data/gongji/' + s.file);
              requireData(shard.sectionId === s.id && shard.schemaVersion === 2);
              if ((!host.moduleId || host.moduleId === 'gongji') && !target?.block?.startsWith('gj-q-bs-')) return shard.units;
              const stems = shard.stems || shard.mcqs || [];
              const grouped = new Map();
              for (const { id, stem, unitId } of stems) {
                const uid = unitId || '__orphan__';
                if (!grouped.has(uid)) grouped.set(uid, []);
                grouped.get(uid).push({ id, stem });
              }
              const units = shard.units.map(u => ({...u, practiceStems:grouped.get(u.id)}));
              if (grouped.has('__orphan__')) units.push({id:'gj-extra-' + s.id, title:'本板块拓展', blocks:[],
                practiceStems:grouped.get('__orphan__')});
              return units;
          }
        }));
      }
      if (source.id === 'zhengzhi') {
        const book = host.zhengzhi || await data('/data/zhengzhi/zhengzhi.json');
        return book.parts.map(p => ({ section:p, load:() => p.chapters.flatMap(c => c.units) }));
      }
      const book = await data(source.data);
      requireData(book.schemaVersion === 1 && book.id === source.id);
      return book.sections.map(s => ({ section:s, load:() => s.units }));
    }
    let lastYield = 0;
    async function pause() {
      if (globalThis.scheduler?.yield) await globalThis.scheduler.yield();
      else await new Promise(r => setTimeout(r,0));
      lastYield = performance.now();
    }
    async function build(source, plan, signal, batch) {
      return once(built,source.id + '/' + plan.section.id, async () => {
        const [units, edits] = await Promise.all([plan.load(), source.id === 'gongji' ?
          (overlay ||= transfer(signal => readOverlay(host,signal))) : {}]);
        const entries = [], seen = new Set(), keys = new Set();
        let start = 0;
        for (const u of units) {
          if (performance.now() - lastYield > 6) await pause();
          signal.throwIfAborted();
          for (const entry of project(source,plan.section,u,edits,seen)) {
            requireData(!keys.has(entry.key));
            keys.add(entry.key);
            entries.push(entry);
          }
          if (batch && (entries.length-start >= 64 || performance.now()-lastYield > 6)) {
            await batch(entries);
            start = entries.length;
          }
        }
        return entries;
      });
    }
    async function query(raw, onPartial, current = () => true) {
      const term = searchTerm(raw);
      if (!term.compact) return {hits:[], failures:0};
      const cacheKey = sources.size + ':' + raw;
      if (hot.has(cacheKey)) return hot.get(cacheKey);
      const {signal} = controller;
      const books = [...sources.values()].filter(s => !host.offline || s.id === 'zhengzhi');
      books.sort((a,b) => preferred(b)-preferred(a) || +(b.id === host.moduleId) - +(a.id === host.moduleId));
      const chunks = [];
      let failures = 0, last = -Infinity, timer;
      const ordered = () => chunks.flat().sort(compare);
      function flush() {
        timer = null;
        if (!signal.aborted && current()) {
          last = performance.now();
          onPartial(ordered());
        }
      }
      function changed() {
        if (!onPartial || timer != null) return;
        const delay = 55 - (performance.now()-last);
        if (delay > 0) timer = setTimeout(flush,delay);
        else flush();
      }
      const results = await Promise.allSettled(books.map(async (source,i) => {
        const tasks = await plans(source,null,term);
        signal.throwIfAborted();
        const settled = await Promise.allSettled(tasks.map(async (plan,j) => {
          // The display ordinal is independent of both download and build
          // order. A second query reuses the build and scans from its own 0.
          const base = (i*1000+(plan.order ?? j))*1000000, hits = [];
          chunks.push(hits);
          let cursor = 0;
          async function consume(entries) {
            while (cursor < entries.length && current()) {
              if (performance.now()-lastYield > 6) await pause();
              signal.throwIfAborted();
              if (!current()) return;
              const end = Math.min(entries.length,cursor+64), before = hits.length;
              scan(entries,cursor,end,term,hits,base);
              cursor = end;
              if (hits.length > before) changed();
            }
          }
          try {
            const entries = await build(source,plan,signal,consume);
            await consume(entries);
          } catch (error) {
            hits.length = 0;
            throw error;
          }
        }));
        failures += settled.filter(r => r.status === 'rejected').length;
      }));
      clearTimeout(timer);
      signal.throwIfAborted();
      failures += results.filter(r => r.status === 'rejected').length;
      if (!current()) return {hits:[],failures:0};
      const result = {hits:ordered(), failures};
      if (!failures) {
        if (hot.size >= 8) hot.delete(hot.keys().next().value);
        hot.set(cacheKey,result);
      }
      return result;
    }
    async function resolve(t, match) {
      const source = sources.get(t.source);
      if (!source || !safe(t.unit)) return null;
      const {signal} = controller;
      for (const plan of await plans(source,t)) {
        if (t.section && plan.section.id !== t.section) continue;
        const entries = (await build(source,plan,signal)).filter(e => e.target.unit === (plan.dest?.unit || t.unit));
        if (!entries.length) continue;
        let e = entries.find(({target:x}) => x.block === t.block && x.pk === t.pk && x.row === t.row);
        if (t.fingerprint && e?.target.fingerprint !== t.fingerprint) {
          const moved = entries.filter(x => x.target.fingerprint === t.fingerprint);
          e = moved.length === 1 ? moved[0] : null;
        }
        let stale = !e;
        e ||= (t.row && entries.find(x => x.target.block === t.block && !x.target.row)) || entries[0];
        const slot = t.slot?.replace(t.block || t.pk,e.target.block || e.target.pk) ||
          (e.target.kind === 'unit' ? plan.dest?.slot : undefined);
        const f = e.fields.find(f => f.slot === slot);
        if (slot && !f) stale = true;
        const valid = f && match && !stale && fingerprint(f.plain) === match.fingerprint &&
          Number.isInteger(match.start) && Number.isInteger(match.end) &&
          match.start >= 0 && match.end <= f.plain.length && match.end > match.start;
        return { ...e, target:{...e.target, slot:f?.slot}, stale:stale || !!(match && !valid),
          field:f, range:valid ? match : null };
      }
      return null;
    }
    async function blanks(id) {
      if (host.moduleId === id && host.blanks) return host.blanks;
      if (id !== 'gongji' && id !== 'zhengzhi') return f => f.blanks;
      if (id === 'gongji') {
        if (host.owner == null) return () => [];
        const guest = host.owner === 'guest';
        const key = guest ? 'gongji_study_guest' : 'gongji_study_user_' + host.owner;
        let saved;
        if (!guest) {
          saved = await transfer(signal => json('/api/modules/gongji/user-blanks',signal));
          if (!await host.verify()) return () => [];
        }
        try {
          if (guest || JSON.parse(localStorage.getItem(key + '_pending'))?.overridesDirty) {
            saved = JSON.parse(localStorage.getItem(key + '_blanks_v2'));
          }
        } catch {}
        if (String(saved?.ownerId) !== host.owner || saved?.contentVersion !== 2) return () => [];
        return f => activeBlanks(f.plain,[],saved,f.slot);
      }
      const {overrides} = await data('/api/modules/' + id + '/blank-overrides');
      return f => activeBlanks(f.plain,f.blanks,overrides,f.slot);
    }
    function invalidate() {
      controller.abort();
      controller = new AbortController();
      overlay = null;
      hot.clear();
      built.clear();
      for (const key of resources.keys()) if (key.startsWith('/api/')) resources.delete(key);
    }
    async function unit(source,unitId) {
      const book = sources.get(source);
      if (book?.format !== 'book-v1') return [];
      for (const plan of await plans(book,{unit:unitId})) {
        const entries = await build(book,plan,controller.signal);
        const found = entries.filter(e => e.target.unit === (plan.dest?.unit || unitId));
        if (found.length) return found;
      }
      return [];
    }
    return { query, resolve, unit, readManifest, readVolume, blanks, invalidate, dispose(){ invalidate(); resources.clear(); } };
  }
  globalThis.ZZKnowledgeIndex = Object.freeze({ create, register, publicBook, source:id => sources.get(id),
    normalize, markup, project, find, direct, fingerprint, validSection, mergeEdits, activeBlanks });
})();
