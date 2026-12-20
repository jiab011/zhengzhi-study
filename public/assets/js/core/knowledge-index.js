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
  // Future books only need a reviewed, fixed registration here.
  // register(publicBook({id:'classics', title:'典籍速查', priority:100, route:'/zhishiku', data:'/data/zhishiku/classics.json'}));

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
      unit.title, unit.bookRef].filter(Boolean))];
    requireData(safe(unit.id) && safe(section.id) && Array.isArray(unit.blocks));
    function add(coords, block, fields) {
      const target = { ...root, ...coords };
      const key = JSON.stringify([source.id, section.id, unit.id, target.kind, target.pk || target.row || target.block || '']);
      if (black && target.kind !== 'unit') target.fingerprint = fingerprint(fields.map(f => f.plain).join('\n'));
      result.push({ key, target, source, breadcrumb:path, title:block.title, block, fields });
    }
    const unitFields = [field('标题',unit.id,unit.title || '')];
    for (const name of [section.title, unit.partTitle, unit.chapterTitle]) {
      if (name && !seen.has(name)) { seen.add(name); unitFields.push(field('标题',unit.id + ':' + unitFields.length,name)); }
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
      } else if (b.type === 'table') {
        block.type = '表格';
        block.caption = slot('标题', id + ':title', b.caption || b.title);
        block.headers = b.columns.map((v,j) => slot('列名',id + ':h:' + j,v));
        fields.push(block.caption,...block.headers);
        block.rows = b.rows.map(r => {
          requireData(safe(r.id) && r.cells.length === block.headers.length);
          return { id:r.id, cells:r.cells.map((v,j) => slot(j ? '表格' : '首列',r.id + ':c' + j,v,true)) };
        });
      } else if (b.type === 'tip') {
        const edit = overlay.tipEdits?.[id];
        block.type = '提示';
        fields.push(slot('类别',id + ':kind',b.tipKind || '易错点'),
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
      for (const row of block.rows || []) add({kind:'row',block:id,row:row.id},block,row.cells);
    }
    for (const [i, block] of blocks.entries()) if (block.level) {
      let end = i + 1;
      while (end < blocks.length && !(blocks[end].level <= block.level)) end++;
      block.children = blocks.slice(i + 1,end);
    }
    for (const [g, group] of (unit.paikengGroups || []).entries()) {
      group.items.forEach((item,i) => pit(item, black ? unit.id + '-pk-' + g + '-' + i : item.id, group.title));
    }
    return result;
  }

  function match(f, term) {
    if (!term || !f.compact.includes(term)) return [];
    const map = f.offsetMap ||= normalize(f.plain).offsetMap;
    const ranges = [];
    for (let i = f.compact.indexOf(term); i >= 0; i = f.compact.indexOf(term,i + term.length)) {
      let start = map[i].start, end = map[i + term.length - 1].end;
      if (f.plain[start - 1] === '《' && f.plain[end] === '》') { start--; end++; }
      ranges.push({ start, end });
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
  const compare = (a,b) => b.tier - a.tier || b.exact - a.exact || b.priority - a.priority ||
    a.start - b.start || a.ordinal - b.ordinal || a.key.localeCompare(b.key);
  function find(entries, raw) {
    const term = normalize(raw,false).compact, hits = [];
    if (!term) return hits;
    for (const [ordinal,e] of entries.entries()) {
      const matches = [];
      for (const f of e.fields) {
        const ranges = match(f,term);
        if (!ranges.length) continue;
        const tier = e.target.pk ? 40 : rank(f,term,ranges[0]);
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
    return hits.sort(compare);
  }
  function direct(hits) {
    const unique = new Map();
    for (const h of hits) {
      const t = h.target, key = JSON.stringify([t.source,t.section,t.unit,t.block || t.pk]);
      if (!unique.has(key)) unique.set(key, { ...h, rows:0 });
      if (t.row) unique.get(key).rows++;
    }
    return [...unique.values()].slice(0,3);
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
      try { cloud = (await json('/api/modules/gongji/state',signal)).state || null; } catch {}
      if (!await host.verify()) return {};
    }
    return mergeEdits(local,cloud,pending);
  }

  const sections = new Set(['falv','makesi','zhengzhi','wenshi','shengqing','jingji','gongwen']);
  function validSection(s) {
    return sections.has(s?.id) && s.file === s.id + '.json';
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
    const waiting = [];
    let running = 0;
    async function fetchBook(path) {
      const {signal} = controller;
      if (running >= 3) await new Promise(resolve => waiting.push(resolve));
      running++;
      try {
        signal.throwIfAborted();
        const value = await json(path,signal);
        if (path === '/data/zhengzhi/zhengzhi.json') {
          // Retain no embedded unit.mcqs, even in this short-lived memory cache.
          return {parts:value.parts.map(({id,title,chapters}) => ({id,title,chapters:chapters.map(c => ({
            units:c.units.map(({mcqs,...unit}) => unit)
          }))}))};
        }
        if (path.startsWith('/data/gongji/') && !path.endsWith('/manifest.json')) {
          const {schemaVersion,sectionId,units} = value;
          requireData(path === '/data/gongji/' + sectionId + '.json' && schemaVersion === 1 && Array.isArray(units));
          return {schemaVersion,sectionId,units};
        }
        return value;
      } finally { running--; waiting.shift()?.(); }
    }
    function data(path) { return once(resources,path,() => fetchBook(path)); }
    async function plans(source, target) {
      if (source.id === 'gongji') {
        const manifest = host.manifest || await data('/data/gongji/manifest.json');
        requireData(manifest.schemaVersion === 1 && Array.isArray(manifest.sections));
        return manifest.sections.filter(s => !target || target.section === s.id).map(s => ({
          section:s, load:async () => {
            requireData(validSection(s));
            const shard = await (host.gongji?.(s.id) || data('/data/gongji/' + s.file));
            requireData(shard.sectionId === s.id && shard.schemaVersion === 1);
            return shard.units;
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
    async function build(source, plan, signal) {
      return once(built,source.id + '/' + plan.section.id, async () => {
        const [units, edits] = await Promise.all([plan.load(), source.id === 'gongji' ?
          (overlay ||= readOverlay(host,signal)) : {}]);
        const entries = [], seen = new Set();
        for (const u of units) {
          if (performance.now() - lastYield > 6) {
            await new Promise(r => setTimeout(r,0));
            lastYield = performance.now();
          }
          signal.throwIfAborted();
          entries.push(...project(source,plan.section,u,edits,seen));
        }
        requireData(new Set(entries.map(e => e.key)).size === entries.length);
        return entries;
      });
    }
    async function query(raw, onPartial) {
      if (!normalize(raw,false).compact) return {hits:[], failures:0};
      const cacheKey = sources.size + ':' + raw;
      if (hot.has(cacheKey)) return hot.get(cacheKey);
      const {signal} = controller;
      const books = [...sources.values()].filter(s => !host.offline || s.id === 'zhengzhi');
      books.sort((a,b) => +(b.id === host.moduleId) - +(a.id === host.moduleId));
      const chunks = [];
      let failures = 0, last = 0;
      const ordered = () => chunks.slice().sort((a,b) => a.order - b.order).flatMap(c => c.entries);
      const results = await Promise.allSettled(books.map(async (source,i) => {
        const tasks = await plans(source);
        signal.throwIfAborted();
        const settled = await Promise.allSettled(tasks.map(async (plan,j) => {
          const entries = await build(source,plan,signal);
          signal.throwIfAborted();
          chunks.push({order:i*1000+j,entries});
          if (onPartial && performance.now() - last > 55) {
            last = performance.now();
            onPartial(find(ordered(),raw));
          }
        }));
        failures += settled.filter(r => r.status === 'rejected').length;
      }));
      signal.throwIfAborted();
      failures += results.filter(r => r.status === 'rejected').length;
      const result = { hits:find(ordered(),raw), failures };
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
        const entries = (await build(source,plan,signal)).filter(e => e.target.unit === t.unit);
        if (!entries.length) continue;
        let e = entries.find(({target:x}) => x.block === t.block && x.pk === t.pk && x.row === t.row);
        if (t.fingerprint && e?.target.fingerprint !== t.fingerprint) {
          const moved = entries.filter(x => x.target.fingerprint === t.fingerprint);
          e = moved.length === 1 ? moved[0] : null;
        }
        let stale = !e;
        e ||= (t.row && entries.find(x => x.target.block === t.block && !x.target.row)) || entries[0];
        const slot = t.slot?.replace(t.block || t.pk,e.target.block || e.target.pk);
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
      for (const plan of await plans(book)) {
        const entries = await build(book,plan,controller.signal);
        const found = entries.filter(e => e.target.unit === unitId);
        if (found.length) return found;
      }
      return [];
    }
    return { query, resolve, unit, blanks, invalidate, dispose(){ invalidate(); resources.clear(); } };
  }
  globalThis.ZZKnowledgeIndex = Object.freeze({ create, register, publicBook, source:id => sources.get(id),
    normalize, markup, project, find, direct, fingerprint, validSection, mergeEdits, activeBlanks });
})();
