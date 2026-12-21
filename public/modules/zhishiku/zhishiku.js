// The shared knowledge index owns the manifest, volume cache and search. Personal
// records only decorate the current chapter and never enter that index.
(() => {
  'use strict';
  const reader = window.ZZReturnAnchor.reader;
  const readOnly = reader || new URLSearchParams(location.search).has('readonly');
  const ta = window.ZZTextAnnotator, draw = window.ZZShell?.draw;
  const $ = id => document.getElementById(id);
  const main = $('zskMain'), content = $('zskContent'), message = $('zskMessage');
  const sidebar = $('zskSidebar'), tree = $('zskTree'), toggle = $('zskToggleToc');
  const stars = $('zskStars'), back = $('zskBack'), input = $('zskSearch'), sync = $('zskSync');
  const narrow = matchMedia('(max-width: 960px)');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const sticky = () => reader ? 0 : document.querySelector('header.topbar').getBoundingClientRect().bottom;
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const finite = n => Number.isFinite(n) ? n : 0;
  const lookup = (root, attr, id) => id && root.querySelector('[' + attr + '="' + CSS.escape(id) + '"]');
  const slotNode = id => lookup(content, 'data-ks-slot', id);
  const article = id => lookup(content, 'data-zsk-unit', id);
  const list = value => Array.isArray(value) ? value : [];
  const entries = value => Object.entries(value || {});
  const byTime = (a, b) => a.t - b.t;
  const uid = id => typeof id === 'string' && /^[\w-]{1,80}$/.test(id) && !(id in Object.prototype);
  const ignored = '.ta-note, [data-gj-ignore-offset], [data-ks-ui], button, svg';
  let session, auth;

  function el(root, tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    root.append(n);
    return n;
  }

  function action(root, label, fn, cls) {
    const b = el(root, 'button', cls, label);
    b.type = 'button';
    if (fn) b.onclick = fn;
    return b;
  }

  function report(root, text, retry) {
    root.replaceChildren(text);
    if (retry && !reader) action(root, '重试', retry);
  }

  // Keep IDs as the only join keys, including the appendix without a part.
  function catalog(manifest) {
    const nodes = new Map(), aliases = new Map(), figures = new Map(), roots = [], chapters = [];
    for (const { id: section, toc, aliases: names, figures: charts } of manifest.sections) {
      for (const [from, to] of entries(names)) aliases.set(from, to);
      let chapter;
      for (const item of toc) {
        const parent = nodes.get(item.parent);
        const n = { ...item, section, children: [] };
        nodes.set(n.id, n);
        (parent ? parent.children : roots).push(n);
        if (n.kind === 'chapter') {
          n.index = chapters.length;
          n.units = 0;
          chapters.push(n);
          chapter = n;
        }
        if (n.kind === 'unit') {
          chapter.units++;
          for (let p = n; p && !p.first; p = nodes.get(p.parent)) {
            p.first = n.id;
            p.chapter = chapter.id;
          }
        }
      }
      for (const [id, owner] of entries(charts)) figures.set(id, { ...nodes.get(owner), id });
    }
    const resolve = id => nodes.get(aliases.get(id) || id) || figures.get(id);
    const unit = id => nodes.get(id)?.kind === 'unit' && nodes.get(id);
    function slotOwner(slot) {
      if (typeof slot !== 'string') return;
      const id = slot.split('-b')[0];
      if (slot === id || /^-b\d+(?::(?:i\d+|title|h:\d+)|-r\d+:c\d+)?$/.test(slot.slice(id.length))) {
        return nodes.get(id);
      }
    }
    return { nodes, roots, chapters, resolve, unit, slotOwner };
  }

  function cleanPosition(book, p) {
    const n = book.unit(p?.unit);
    if (!n || p.section !== n.section || p.chapter !== n.chapter) return null;
    return { section: n.section, chapter: n.chapter, unit: n.id,
      slot: book.slotOwner(p.slot)?.first === n.id ? p.slot : n.id,
      offset: finite(p.offset), t: finite(p.t) };
  }

  function cleanUI(book, ui) {
    return { collapsed: !!ui?.collapsed, tocTop: finite(ui?.tocTop),
      expanded: [...new Set(list(ui?.expanded).filter(id => book.nodes.get(id)?.children.length))] };
  }

  function cleanMark(m) {
    if (!uid(m?.id) || !Number.isInteger(m.start) || m.start < 0 || !Number.isInteger(m.end) ||
        typeof m.q !== 'string' || !m.q || m.q.length !== m.end - m.start) return;
    const base = { id: m.id, start: m.start, end: m.end, q: m.q, kind: m.kind, t: finite(m.t) };
    if (m.kind === 'hl' && [0,1,2].includes(m.c)) return { ...base, c: m.c };
    if (m.kind === 'note' && typeof m.note === 'string' && m.note.trim()) {
      return { ...m, ...base };
    }
  }

  // A deletion wins a tie. Keep off-screen chapters without fetching their shards.
  function mergeStudy(book, ...versions) {
    const data = { v: 1, position: null, bookmarks: {}, marks: {}, drawings: {}, inkAnchors: {},
      deleted: {}, marginNotes: [], ui: cleanUI(book) };
    const latest = new Map();
    function keep(key, item, ink) {
      if (!item || !uid(item.id)) return;
      if ((latest.get(item.id)?.item.t ?? -1) <= (item.t || 0)) latest.set(item.id, { key, item, ink });
    }
    for (const state of versions) {
      if (state?.v !== 1) continue;
      if (state.marginNotes) ZZQuizState.mergeMargins(data, ZZQuizState.cleanMargins(state.marginNotes));
      const p = cleanPosition(book, state.position);
      if ((p?.t ?? 0) >= (data.position?.t ?? 0)) {
        data.position = p || data.position;
        data.ui = cleanUI(book, state.ui);
      }
      for (const [id, t] of entries(state.deleted)) {
        if (uid(id)) data.deleted[id] = Math.max(data.deleted[id] || 0, finite(t));
      }
      for (const [id, b] of entries(state.bookmarks)) {
        if (book.unit(id) && typeof b?.on === 'boolean' && (data.bookmarks[id]?.t ?? 0) <= finite(b.t)) {
          data.bookmarks[id] = { on: b.on, t: finite(b.t) };
        }
      }
      for (const [slot, marks] of entries(state.marks)) {
        if (book.slotOwner(slot)) for (const m of list(marks)) keep(slot, cleanMark(m));
      }
      for (const [key, strokes] of entries(state.drawings)) {
        const match = /^zhishiku:([^:]+):(.+)$/.exec(key);
        if (!match || book.slotOwner(match[2])?.chapter !== match[1]) continue;
        for (const stroke of draw.sanitizeStrokes(strokes)) {
          if (stroke.v !== 2 || stroke.anchor !== 'R') continue;
          const a = state.inkAnchors?.[stroke.id];
          const ink = a?.slot === match[2] && Number.isInteger(a.at) && a.at >= 0 &&
            [a.width, a.height, a.x, a.y, a.w, a.h].every(Number.isFinite) && a.width > 0 && a.w > 0 && a.h > 0
            ? { slot: a.slot, at: a.at, width: a.width, height: a.height, x: a.x, y: a.y, w: a.w, h: a.h } : null;
          keep(key, stroke, ink);
        }
      }
    }
    for (const { key, item, ink } of latest.values()) {
      if ((data.deleted[item.id] ?? -1) >= (item.t || 0)) continue;
      const group = item.kind ? data.marks : data.drawings;
      (group[key] ||= []).push(item);
      if (ink) data.inkAnchors[item.id] = ink;
    }
    for (const strokes of Object.values(data.drawings)) strokes.sort(byTime);
    return data;
  }

  function localRead(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
  }

  function localStudy(s) {
    const key = s.key;
    const pending = key + '_pending';
    let revision = 0, timer, busy = false, cloudReady = false;
    let dirty = !!localRead(pending);
    s.data = mergeStudy(s.book, localRead(key));

    function cache(data, changed) {
      try {
        const json = JSON.stringify(data);
        // Check the complete UTF-8 request, including the API wrapper.
        if (new Blob(['{"state":', json, '}']).size > 2 * 1024 * 1024 ||
            Object.values(data.drawings).some(group => group.length > 400)) {
          report(sync, '批注或笔迹超出容量，请精简后重试。');
          return false;
        }
        if (s.user && changed) localStorage.setItem(pending, '1');
        localStorage.setItem(key, json);
        return true;
      } catch {
        report(sync, '本机存储空间不足，修改未保存。');
        return false;
      }
    }

    function commit(next, localOnly = false) {
      if (s !== session || !cache(next, !localOnly)) return false;
      s.data = next;
      if (localOnly) return true;
      revision++;
      if (s.user) {
        dirty = true;
        queue();
      } else sync.replaceChildren();
      return true;
    }

    function queue() {
      clearTimeout(timer);
      if (cloudReady && dirty && !busy) timer = setTimeout(upload, 700);
    }

    function offline() {
      cloudReady = false;
      report(sync, '云端暂不可用，修改仅保存在本机。', () => load(true));
    }

    // 自由笔记需要得到本次 PUT 的结果。与星标、进度和画笔共用同一队列，
    // 上一版还在发送时先等待它，不能用上一版的响应确认新草稿。
    let active;
    function upload(immediate = false) {
      if (s !== session || !dirty || !cloudReady || busy) return;
      clearTimeout(timer);
      busy = true;
      active = send(immediate);
      return active;
    }
    async function send(immediate) {
      let ok = false;
      try {
        if (!await verify(s) || session !== s) throw Error();
        const sent = revision;
        const result = await ZZApi.putModuleState('zhishiku', s.data);
        if (session !== s || !result.ok) throw Error();
        if (sent === revision) {
          dirty = false;
          localStorage.removeItem(pending);
          sync.replaceChildren();
        }
        ok = true;
        return true;
      } catch {
        // 直接保存的草稿由编辑器提示、回滚和重试。后台同步仍走原有的重新加载流程。
        if (session === s && !immediate) offline();
        return false;
      } finally {
        busy = false;
        active = null;
        if (ok) queue();
      }
    }
    async function flushMargin() {
      if (!s.user) return true;
      if (active) await active;
      if (s !== session || !cloudReady || busy) return false;
      return !dirty || upload(true);
    }

    async function load(retry = false) {
      if (!s.user || busy || s !== session) return;
      busy = true;
      try {
        if (retry && !await verify(s)) throw Error();
        const res = await ZZApi.getModuleState('zhishiku');
        if (s !== session) return;
        const cloud = res?.data?.state;
        if (!res?.ok || !cloud || typeof cloud !== 'object' || Array.isArray(cloud) ||
            (cloud.v !== 1 && Object.keys(cloud).length) || !await verify(s)) throw Error();
        const next = mergeStudy(s.book, cloud, s.data);
        // 保留 V2 的访客星标、选区和笔迹隔离约定，仅导入独立自由笔记。
        const guestKey = 'zhishiku_study_guest', guest = localRead(guestKey);
        const incoming = ZZQuizState.cleanMargins(guest?.marginNotes);
        const imported = ZZQuizState.mergeMargins(next, incoming);
        cloudReady = cache(next, imported);
        if (cloudReady) {
          sync.replaceChildren();
          if (imported) { revision++; dirty = true; }
          if (incoming.length) {
            guest.marginNotes = ZZQuizState.unmergedMargins(next, { marginNotes: incoming });
            try { localStorage.setItem(guestKey, JSON.stringify(guest)); } catch { /* 保留游客副本 */ }
            if (guest.marginNotes.length) report(sync, '超限的页边笔记已保留在游客记录中。');
          }
        }
        if (cloudReady || !dirty) s.data = next;
        if (retry && s.chapter) redraw(s);
      } catch {
        if (session === s) offline();
      } finally {
        busy = false;
        queue();
      }
    }

    return { commit, load, flushMargin, stop: () => clearTimeout(timer) };
  }

  // Mark offsets are UTF-16 offsets in a single source slot. A quote that moved
  // is safe to reattach only if it now occurs exactly once.
  function atQuote(text, m) {
    if (text.slice(m.start, m.end) === m.q) return m;
    const start = text.indexOf(m.q);
    if (start < 0 || text.lastIndexOf(m.q) !== start) return null;
    return { ...m, start, end: start + m.q.length };
  }

  // V2 sometimes turns a table row into a list item. Keep the original
  // record if there is any ambiguity, even if another unit contains the quote.
  function recoverMarks(s) {
    const { marks, drawings, inkAnchors } = s.data;
    for (const [from, records] of entries(marks)) {
      const owner = s.book.slotOwner(from);
      if (!s.slots.has(owner.id)) continue;
      const prior = s.slots.get(from);
      for (const m of records) {
        if (prior?.text.includes(m.q)) continue;
        const matches = [...s.slots].filter(([id, slot]) =>
          slot.text.includes(m.q) && s.book.slotOwner(id) === owner);
        if (matches.length !== 1) continue;
        const [to, slot] = matches[0], start = slot.text.indexOf(m.q);
        if (slot.text.lastIndexOf(m.q) !== start) continue;
        (marks[to] ||= []).push({ ...m, start, end: start + m.q.length });
        marks[from] = marks[from].filter(item => item !== m);
        if (!marks[from].length) delete marks[from];

        // Only a stroke anchored inside the matched quote has a known
        // destination. Do not infer a new position from block order.
        const prefix = 'zhishiku:' + owner.chapter + ':';
        const key = prefix + from;
        for (const stroke of drawings[key] || []) {
          const a = inkAnchors[stroke.id];
          if (!a || a.at < m.start || a.at >= m.end || drawings[prefix + to]?.length >= 400) continue;
          inkAnchors[stroke.id] = { ...a, slot: to, at: start + a.at - m.start };
          (drawings[prefix + to] ||= []).push(stroke);
          drawings[key] = drawings[key].filter(item => item !== stroke);
          if (!drawings[key].length) delete drawings[key];
        }
      }
    }
  }

  function linkNode(s, root, link) {
    if (reader) return el(root, 'span', 'zsk-reference');
    const dest = s.book.resolve(link.to);
    if (dest) {
      const a = el(root, 'a', 'zsk-link');
      a.href = '#' + link.to;
      a.dataset.zskTo = link.to;
      a.title = dest.title;
      return a;
    }
    return root;
  }

  function paint(s, id) {
    const { node, text, deco } = s.slots.get(id);
    const records = s.data.marks[id] || [];
    const marks = records.filter(m => m.kind === 'hl').map(m => atQuote(text, m)).filter(Boolean);
    const bold = deco?.bold || [], links = deco?.links || [];
    const bounds = new Set([0, text.length]);
    for (const r of [...bold, ...links, ...marks]) {
      bounds.add(r.start);
      bounds.add(r.end);
    }
    const parts = document.createDocumentFragment();
    let start = 0, prev, parent = parts;
    for (const end of [...bounds].sort((a,b) => a-b)) {
      if (end <= start || end > text.length) continue;
      const covers = r => r.start <= start && end <= r.end;
      const link = links.find(covers);
      // Keep a single focus target even when a highlight cuts across a link.
      if (link !== prev) {
        parent = link ? linkNode(s, parts, link) : parts;
        prev = link;
      }
      let n = bold.some(covers) ? el(parent, 'strong') : parent;
      for (const m of marks.filter(covers)) {
        n = el(n, 'span', 'ta-hl');
        n.dataset.hl = m.c;
        n.dataset.markId = m.id;
      }
      if (node.tagName === 'CODE') ZZKnowledge.diagramText(n, text.slice(start, end));
      else n.append(text.slice(start, end));
      start = end;
    }
    node.replaceChildren(parts);
  }

  function slot(s, host, id, text, block, node = el(host, 'span', 'zsk-text')) {
    host.dataset.zskInk = id;
    node.dataset.ksSlot = node.dataset.gjSlot = id;
    s.slots.set(id, { node, host, text, deco: block?.deco?.[id] });
  }

  function scrollArea(root, label, id) {
    const box = el(root, 'div', 'zsk-scroll');
    box.tabIndex = 0;
    box.dataset.zskScroll = id;
    box.setAttribute('role', 'region');
    box.setAttribute('aria-label', label);
    return box;
  }

  const widths = {
    2: [30,70], 3: [22,37,41], 4: [19,25,28,28], 5: [20,20,20,20,20],
    'k-a-1-01': [24,25,51], 'k-a-1-02': [22,22,26,30],
    'k-a-1-03': [18,44,38], 'k-a-1-04': [19,40,41]
  };

  function renderTable(s, root, b) {
    const wrap = el(root, 'div', 'gj-table-block');
    const box = scrollArea(wrap, '对照表 · ' + b.columns.join('、'), b.id);
    const table = el(box, 'table', 'gj-table');
    const proportions = widths[s.chapter.id] || widths[b.columns.length];
    table.style.minWidth = Math.max(b.columns.length * 104,Math.ceil(7200 / Math.min(...proportions))) + 'px';
    const cols = el(table, 'colgroup');
    for (const width of proportions) el(cols, 'col').style.width = width + '%';
    function row(group, cells, id) {
      const tr = el(group, 'tr');
      if (id) tr.dataset.zskRow = id;
      cells.forEach((text, j) => {
        const c = el(tr, id ? 'td' : 'th');
        if (!id) c.scope = 'col';
        if (b.align[j] === 'right') c.style.textAlign = 'right';
        slot(s, el(c, 'div', 'zsk-cell'), id ? id + ':c' + j : b.id + ':h:' + j, text, b);
      });
    }
    row(el(table, 'thead'), b.columns);
    const body = el(table, 'tbody');
    for (const r of b.rows) row(body, r.cells, r.id);
    return wrap;
  }

  function renderBlock(s, root, b) {
    let n;
    switch (b.type) {
      case 'para':
        n = el(root, 'p', 'gj-block zsk-' + b.style);
        slot(s, n, b.id, b.text, b);
        break;
      case 'list':
        n = el(root, 'ol', 'zsk-dense');
        b.items.forEach((item, j) => slot(s, el(n, 'li', 'gj-block'), b.id + ':i' + j, item, b));
        break;
      case 'note': {
        n = el(root, 'aside', 'zsk-note');
        slot(s, el(n, 'div', 'gj-block zsk-tag'), b.id + ':title', b.tag, b);
        const body = el(n, 'div', 'zsk-note-body');
        b.items.forEach((item, j) => slot(s, el(body, 'p', 'gj-block'), b.id + ':i' + j, item, b));
        break;
      }
      case 'table':
        n = renderTable(s, root, b);
        break;
      case 'figure': {
        n = el(root, 'figure');
        n.id = b.anchor;
        slot(s, el(n, 'figcaption', 'gj-block'), b.id + ':title', b.caption, b);
        const box = scrollArea(n, b.caption, b.id);
        const host = el(box, 'div', 'zsk-chart');
        slot(s, host, b.id, b.text, b, el(el(host, 'pre'), 'code'));
        break;
      }
      default: throw Error('未识别的正文格式');
    }
    n.dataset.zskBlock = b.id;
  }

  function starLabel(s, button) {
    const on = !!s.data.bookmarks[button.dataset.zskStar]?.on;
    button.textContent = on ? '★' : '☆';
    button.setAttribute('aria-pressed', String(on));
    button.title = on ? '取消星标收藏' : '星标收藏';
    button.setAttribute('aria-label', button.title);
  }

  function chapterLink(root, n, next) {
    if (!n) return;
    const a = el(root, 'a', next ? 'zsk-next' : '', next ? '下一章 →' : '← 上一章');
    a.href = '#' + n.id;
    a.dataset.zskGo = n.id;
    a.title = n.title;
    el(a, 'small', '', n.title);
  }

  function renderChapter(s) {
    ta?.close();
    s.slots.clear();
    const { chapter, units, book } = s;
    const page = document.createDocumentFragment();
    const first = units[0], parent = book.nodes.get(chapter.parent);
    const volume = parent.level === 1 ? parent : book.nodes.get(parent.parent);
    if (!first.lead.some(n => n.level === 1)) {
      el(page, 'div', 'zsk-volume', volume.title);
    }
    if (first.partTitle && !first.lead.some(n => n.level === 2)) {
      el(page, 'div', 'zsk-part', first.partTitle);
    }
    for (const unit of units) {
      for (const lead of unit.lead) {
        const h = el(page, 'h' + lead.level, 'zsk-' + lead.kind + ' gj-block');
        h.id = lead.id;
        slot(s, h, lead.id, lead.title);
        for (const b of lead.blocks) renderBlock(s, page, b);
      }
      const card = el(page, 'article');
      card.id = card.dataset.zskUnit = unit.id;
      const title = el(card, 'div', 'zsk-entry-head');
      slot(s, el(title, 'h' + book.unit(unit.id).level, 'gj-block'), unit.id, unit.title);
      if (s.study) {
        const star = action(title, '', () => bookmark(s, unit.id), 'zsk-star');
        star.dataset.zskStar = unit.id;
        starLabel(s, star);
      }
      for (const b of unit.blocks) renderBlock(s, card, b);
    }
    recoverMarks(s);
    for (const id of s.slots.keys()) paint(s, id);
    if (!reader) {
      const nav = el(page, 'nav', 'zsk-pager');
      nav.setAttribute('aria-label', '章节导航');
      chapterLink(nav, book.chapters[chapter.index - 1], false);
      chapterLink(nav, book.chapters[chapter.index + 1], true);
    }
    content.replaceChildren(page);
    content.dataset.zskChapter = chapter.id;
    message.replaceChildren();
    mountMargins(s);
    draw?.refresh();
    draw?.remeasure();
  }

  // 同一个知识点可能同时含表格、列表和公文图。保持原槽号与 UTF-16 偏移，
  // 只读出本章的 DOM 范围，切换显示不做锚点迁移或写入。
  function anchors(s) {
    const quoteNotes = [], marginSlots = [];
    const inChapter = id => s.book.slotOwner(id)?.chapter === s.chapter.id;
    // 同一知识点或速查条目内的标题、行、分项和图共享编号，章节引言按所属标题单列。
    const scopeKey = id => 'entry:' + s.book.slotOwner(id).id;
    function slot(el, blockId, part, label, rowId) {
      if (el) marginSlots.push({ el, blockId, part, label, rowId, scopeKey: scopeKey(blockId) });
    }
    for (const [id, { host }] of s.slots) {
      if (host.classList.contains('zsk-cell')) continue;
      if (host.matches('.zsk-chart')) slot(host.closest('figure'), id, 'diagram', '公文图');
      else if (host.matches('figcaption')) continue;
      else if (host.matches('li,.zsk-note-body p')) slot(host, id, 'item', '分项');
      else if (host.matches('p')) slot(host, id, 'paragraph', '段落');
      else slot(host, id, 'header', '标题');
    }
    for (const table of content.querySelectorAll('.gj-table-block')) {
      const block = table.dataset.zskBlock;
      slot(table.querySelector('thead'), block, 'thead', '表头');
      for (const row of table.querySelectorAll('[data-zsk-row]')) {
        slot(row, block, 'row', '表格行', row.dataset.zskRow);
      }
    }
    for (const [id, list] of entries(s.data.marks)) {
      if (!inChapter(id)) continue;
      const source = s.slots.get(id);
      for (const m of list) {
        if (m.kind !== 'note') continue;
        const found = source && atQuote(source.text, m);
        quoteNotes.push({
          scopeKey: scopeKey(id), quote: m.q, body: m.note, color: m.noteColor,
          ranges: found ? ZZMarginNotes.fragments(source.node, found.start, found.end).ranges : [],
          change(update) {
            if (session !== s || !inChapter(id)) return false;
            const prior = s.data.marks[id], i = prior?.indexOf(m) ?? -1;
            if (i < 0) return false;
            const next = prior.slice(), marks = { ...s.data.marks }, deleted = { ...s.data.deleted };
            const t = Math.max(Date.now(), finite(m.t) + 1);
            if (update) {
              next[i] = { ...m, t, note: update.body };
              if (update.colorChanged) next[i].noteColor = update.color;
            } else {
              next.splice(i, 1);
              deleted[m.id] = t;
            }
            if (next.length) marks[id] = next;
            else delete marks[id];
            return s.study.commit({ ...s.data, marks, deleted });
          },
        });
      }
    }
    const marginNotes = s.data.marginNotes.filter(n => inChapter(n.target.blockId));
    return { quoteNotes, marginNotes, marginSlots };
  }

  function mountMargins(s) {
    if (!s.study) return;
    if (s.margins) return s.margins.refresh();
    s.margins = ZZMarginNotes.mountStudy({
      moduleId: 'zhishiku', paperEl: main, contentEl: content,
      getObstructions: () => ({ directory: sidebar, top: sticky(), drawing: draw.isOn() }),
      getState: () => s.data, getAnchors: () => anchors(s),
      save: () => s.study.commit(s.data), saveLocal: () => s.study.commit(s.data, true),
      sync: s.study.flushMargin,
    });
  }

  function plain(range) {
    const fragment = range.cloneContents();
    for (const n of fragment.querySelectorAll(ignored)) n.remove();
    return fragment.textContent;
  }

  function annotation(s, id, range, rect, focus, original) {
    const change = (kind, extras) => {
      if (session !== s || !s.slots.has(id)) return false;
      const marks = { ...s.data.marks }, deleted = { ...s.data.deleted };
      const t = Math.max(Date.now(), (original?.t || 0) + 1);
      const replace = original && (!kind || original.kind === kind);
      const kept = (marks[id] || []).filter(m => !replace || m.id !== original.id);
      if (kind) {
        const markId = replace ? original.id : t.toString(36) + '-' + Math.random().toString(36).slice(2);
        kept.push({ id: markId, t, kind, ...range, ...extras });
      } else deleted[original.id] = t;
      if (kept.length) marks[id] = kept;
      else delete marks[id];
      if (!s.study.commit({ ...s.data, marks, deleted })) return false;
      if (kind === 'hl' || original?.kind === 'hl') {
        paint(s, id);
        draw.remeasure();
      }
      s.margins.refresh();
      return true;
    };
    ta.open({
      variant: 'lecture', rect, focus, value: original?.note, color: original?.noteColor,
      highlight: c => change('hl', { c }),
      save: (note, noteColor) => change('note', { note, noteColor }),
      remove: original ? () => change(null) : undefined
    });
  }

  function selectText() {
    const s = session, selection = getSelection();
    if (!s?.study || draw.isOn() || !selection?.rangeCount || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    const startNode = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    const node = startNode?.closest('[data-ks-slot]');
    if (!node || !content.contains(node) || startNode.closest(ignored) || !node.contains(range.endContainer)) return;
    const before = range.cloneRange();
    before.selectNodeContents(node);
    before.setEnd(range.startContainer, range.startOffset);
    const raw = plain(range), q = raw.trim();
    if (!q) return;
    const start = plain(before).length + raw.indexOf(q), end = start + q.length;
    const id = node.dataset.ksSlot;
    if (s.slots.get(id)?.text.slice(start, end) !== q) return;
    // Links keep their normal click behavior, so an existing highlight can
    // also be edited or removed by selecting its text again.
    const prior = s.data.marks[id]?.find(m => m.kind === 'hl' && m.q === q &&
      atQuote(s.slots.get(id).text, m)?.start === start);
    annotation(s, id, { start, end, q }, range.getBoundingClientRect(), node, prior);
  }

  function editMark(s, n) {
    const id = n.closest('[data-ks-slot]')?.dataset.ksSlot;
    const m = s.data.marks[id]?.find(item => item.kind === 'hl' && item.id === n.dataset.markId);
    if (!m) return;
    const { start, end, q } = atQuote(s.slots.get(id).text, m) || m;
    annotation(s, id, { start, end, q }, n.getBoundingClientRect(), n, m);
  }

  // Measure only drawn text. The saved glyph offset stays in the same UTF-16
  // coordinate space as the source, independent of decoration and note layout.
  function glyph(node, box, at, x, y) {
    const walk = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let pos = 0, best, distance = Infinity;
    for (let text; (text = walk.nextNode());) {
      if (text.parentElement.closest(ignored)) continue;
      const base = pos;
      for (const char of text.data) {
        const start = pos;
        pos += char.length;
        if (at != null && at !== start) continue;
        if (!char.trim()) continue;
        const offset = start - base;
        range.setStart(text, offset);
        range.setEnd(text, offset + char.length);
        const r = range.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        const cx = r.left - box.left + r.width / 2, cy = r.top - box.top + r.height / 2;
        const d = at == null ? Math.hypot(x - cx, y - cy) : 0;
        if (d < distance) {
          distance = d;
          best = { at: start, x: cx, y: cy, w: r.width, h: r.height };
          if (!d) return best;
        }
      }
    }
    return best;
  }

  function anchorInk(s, id, stroke) {
    const item = s.slots.get(id);
    if (!item || item.node.closest('pre')) return;
    const box = item.host.querySelector('.shell-draw-layer').getBoundingClientRect();
    const [u, y] = stroke.pts[Math.floor(stroke.pts.length / 2)];
    const origin = glyph(item.node, box, null, u * box.width, y);
    if (origin) return { slot: id, width: box.width, height: box.height, ...origin };
  }

  function project(s, stroke) {
    const a = s.data.inkAnchors[stroke.id];
    const item = a && s.slots.get(a.slot);
    if (!item) return stroke;
    const box = item.host.querySelector('.shell-draw-layer').getBoundingClientRect();
    const now = glyph(item.node, box, a.at);
    if (!now || !box.width) return stroke;
    return { ...stroke, pts: stroke.pts.map(([u,y]) => [
      (now.x + (u * a.width - a.x) * now.w / a.w) / box.width,
      now.y + (y - a.y) * now.h / a.h
    ]) };
  }

  function registerDraw(s) {
    const keyOf = id => 'zhishiku:' + s.chapter.id + ':' + id;
    const removed = new Map();
    function save(key, incoming) {
      if (session !== s || !s.study) throw Error('阅读状态已变化');
      const strokes = draw.sanitizeStrokes(incoming);
      if (strokes.length !== incoming.length) throw Error('笔迹超限');
      const drawings = { ...s.data.drawings }, inkAnchors = { ...s.data.inkAnchors }, deleted = { ...s.data.deleted };
      const prior = new Map((drawings[key] || []).map(st => [st.id, st]));
      const slot = key.split(':').slice(2).join(':');
      let restored = false;
      const stored = strokes.map(st => {
        if (prior.has(st.id)) {
          const raw = prior.get(st.id);
          prior.delete(st.id);
          return raw; // never overwrite the original points with a projection
        }
        const undo = removed.get(st.id);
        if (undo) restored = true;
        const ink = undo?.ink || anchorInk(s, slot, st);
        if (ink) inkAnchors[st.id] = ink;
        const t = Math.max(st.t || Date.now(), (deleted[st.id] || 0) + 1);
        delete deleted[st.id];
        return { ...(undo?.stroke || st), t };
      });
      for (const [id, stroke] of prior) {
        removed.set(id, { stroke, ink: inkAnchors[id] });
        if (removed.size > 400) removed.delete(removed.keys().next().value);
        delete inkAnchors[id];
        deleted[id] = Math.max(Date.now(), stroke.t || 0);
      }
      if (stored.length) drawings[key] = stored;
      else delete drawings[key];
      if (!s.study.commit({ ...s.data, drawings, inkAnchors, deleted })) throw Error('笔迹未保存');
      // Undo may bring back a snapshot taken before a reflow. Reload this
      // layer after the shell finishes its synchronous commit.
      if (stored.length && (restored || prior.size)) queueMicrotask(() => {
        if (s !== session) return;
        s.slots.get(slot)?.host.querySelector('.shell-draw-layer')?.remove();
        draw.refresh();
      });
    }

    draw.registerHost({
      id: 'zhishiku',
      anchors: () => session === s && s.study ? [...s.slots].map(([id, item]) => [keyOf(id), item.host]) : [],
      load: key => draw.sanitizeStrokes(s.data.drawings[key]).map(st => project(s, st)),
      save, clear: key => save(key, [])
    });
    // refresh() reuses mounted layers. Only remount inked, reflowable slots so
    // the shell calls load() again, retaining its selected tool and undo history.
    s.reflow = () => {
      if (s.pendingFrame || !s.chapter || !Object.keys(s.data.inkAnchors).length) return;
      s.pendingFrame = requestAnimationFrame(() => {
        s.pendingFrame = 0;
        if (session !== s) return;
        for (const [id, { host }] of s.slots) {
          if (s.data.drawings[keyOf(id)]?.some(st => s.data.inkAnchors[st.id])) {
            host.querySelector('.shell-draw-layer')?.remove();
          }
        }
        draw.refresh();
        draw.remeasure();
      });
    };
  }

  function bookmark(s, id) {
    if (!s.study) return;
    const prior = s.data.bookmarks[id];
    const bookmarks = { ...s.data.bookmarks,
      [id]: { on: !prior?.on, t: Math.max(Date.now(), (prior?.t || 0) + 1) } };
    if (!s.study.commit({ ...s.data, bookmarks })) return;
    starLabel(s, lookup(content, 'data-zsk-star', id));
    renderStars(s);
  }

  function tocLink(root, n, label = n.title) {
    const a = el(root, 'a', '', label);
    a.href = '#' + n.id;
    a.dataset.zskGo = n.id;
    a.title = n.title;
    return a;
  }

  function renderStars(s) {
    stars.replaceChildren();
    const marked = entries(s.data.bookmarks).filter(([,m]) => m.on).sort((a,b) => byTime(b[1],a[1]));
    $('zskCount').textContent = marked.length;
    for (const [id] of marked) tocLink(stars, s.book.unit(id));
    if (!marked.length) el(stars, 'p', '', '点击词条旁的 ☆，可在这里找到它。');
  }

  function expand(s, details, n) {
    if (details.childElementCount > 1) return;
    const children = el(details, 'div');
    for (const child of n.children) branch(s, children, child);
  }

  function branch(s, root, n) {
    if (n.kind === 'unit') {
      tocLink(root, n);
      return;
    }
    const details = el(root, 'details', 'zsk-level-' + n.level);
    details.dataset.zskBranch = n.id;
    const row = el(details, 'summary');
    el(row, 'span', '', n.title);
    const link = tocLink(row, n, '↗');
    link.setAttribute('aria-label', '阅读' + n.title);
    details.ontoggle = () => {
      if (!details.isConnected) return;
      if (details.open) {
        expand(s, details, n);
        s.expanded.add(n.id);
      } else s.expanded.delete(n.id);
      rememberSoon(s, true);
    };
    if (s.expanded.has(n.id)) {
      details.open = true;
      expand(s, details, n);
    }
  }

  function showSidebar(s, open) {
    s.drawer = narrow.matches && open;
    const visible = !reader && (narrow.matches ? s.drawer : !s.collapsed);
    sidebar.hidden = !visible;
    $('zskShade').hidden = !s.drawer;
    toggle.setAttribute('aria-expanded', String(visible));
    if (visible) {
      sidebar.scrollTop = s.tocTop;
      reveal(s);
    }
    ta?.schedule();
    s.reflow?.();
    s.margins?.refresh();
    layoutChanged(s);
  }

  function renderTree(s, ui) {
    if (reader) return;
    tree.replaceChildren();
    s.expanded = new Set(ui.expanded);
    s.collapsed = ui.collapsed;
    s.tocTop = ui.tocTop;
    for (const root of s.book.roots) branch(s, tree, root);
    renderStars(s);
    showSidebar(s, false);
  }

  function reveal(s) {
    const n = tree.querySelector('[aria-current]');
    if (sidebar.hidden || !n || !n.getClientRects().length) return;
    const rect = n.getBoundingClientRect(), box = sidebar.getBoundingClientRect();
    if (rect.top < box.top + 48 || rect.bottom > box.bottom - 8) {
      sidebar.scrollTop += rect.top - box.top - sidebar.clientHeight / 3;
    }
    s.tocTop = sidebar.scrollTop;
  }

  function current(s, id, force = false) {
    if (reader || !id || (!force && s.current === id)) return;
    s.current = id;
    const parents = [];
    for (let n = s.book.unit(id); n?.parent; n = s.book.nodes.get(n.parent)) parents.unshift(n.parent);
    for (const parent of parents) {
      const d = lookup(tree, 'data-zsk-branch', parent);
      s.expanded.add(parent);
      if (!d.open) d.open = true;
      // Native toggle events are deferred. Build the active path synchronously.
      expand(s, d, s.book.nodes.get(parent));
    }
    tree.querySelector('[aria-current]')?.removeAttribute('aria-current');
    lookup(tree, 'data-zsk-go', id)?.setAttribute('aria-current', 'true');
    reveal(s);
  }

  function viewState(s) {
    return { collapsed: s.collapsed, expanded: [...s.expanded], tocTop: s.tocTop };
  }

  function horizontal() {
    const left = {};
    for (const n of content.querySelectorAll('[data-zsk-scroll]')) {
      if (n.scrollLeft) left[n.dataset.zskScroll] = n.scrollLeft;
    }
    return left;
  }

  function restoreHorizontal(left) {
    for (const n of content.querySelectorAll('[data-zsk-scroll]')) {
      n.scrollLeft = finite(left?.[n.dataset.zskScroll]);
    }
  }

  // The first slot still visible below the toolbar is a more durable reference
  // than the chapter's page Y, especially for tables and changing line wraps.
  function position(s, clicked) {
    const line = sticky();
    let node = clicked?.closest('[data-ks-slot]');
    if (!node) {
      const cards = content.querySelectorAll('article');
      const last = cards[cards.length - 1];
      const atEnd = scrollY > 0 && scrollY + innerHeight >= document.documentElement.scrollHeight - 2;
      const unit = atEnd ? last : [...cards].find(n => n.getBoundingClientRect().bottom > line + 24) || last;
      const root = unit === cards[0] && unit.getBoundingClientRect().top > line + 24 ? content : unit;
      node = [...root.querySelectorAll('[data-ks-slot]')].find(n => n.getBoundingClientRect().bottom > line + 12)
        || unit.querySelector('[data-ks-slot]');
    }
    const slot = node.dataset.ksSlot, unit = s.book.slotOwner(slot).first;
    return { section: s.chapter.section, chapter: s.chapter.id, unit, slot,
      offset: node.getBoundingClientRect().top - line, t: Date.now() };
  }

  function remember(s, localOnly = false) {
    clearTimeout(s.rememberTimer);
    if (session !== s || !s.chapter || s.navigating || reader) return;
    const p = position(s);
    // A deep link wins on first open. Once the reader scrolls away, leave
    // reload free to resume the newly saved slot instead of the old fragment.
    if (location.hash && s.aligned != null && Math.abs(scrollY - s.aligned) > 3) replaceAnchor('');
    current(s, p.unit);
    if (s.study) {
      const ui = viewState(s);
      const prior = s.data.position;
      if (prior?.slot === p.slot && prior.offset === p.offset && JSON.stringify(s.data.ui) === JSON.stringify(ui)) return;
      const samePosition = prior?.slot === p.slot && prior.offset === p.offset;
      s.study.commit({ ...s.data, position: samePosition ? prior : p, ui }, localOnly || samePosition);
    }
  }

  // The pen restores its visual anchor with scrollBy just after zz:draw-mode.
  // Keep that synthetic scroll and layout-driven sidebar/resize events local.
  function layoutChanged(s) {
    if (!s?.chapter) return;
    cancelAnimationFrame(s.layoutFrame);
    s.layoutFrame = requestAnimationFrame(() => {
      s.layoutFrame = requestAnimationFrame(() => { s.layoutFrame = 0; });
    });
    rememberSoon(s, true);
  }

  function rememberSoon(s, localOnly = false) {
    if (s !== session || !s?.chapter || reader) return;
    clearTimeout(s.rememberTimer);
    s.rememberTimer = setTimeout(() => remember(s, localOnly), 240);
  }

  function replaceAnchor(id) {
    if (location.hash.slice(1) === id) return;
    const url = new URL(location.href);
    url.hash = id || '';
    history.replaceState({ ...history.state, zskAnchor: id || null }, '', url);
  }

  function align(target, offset = 14, smooth = false) {
    const top = target.getBoundingClientRect().top + scrollY - sticky() - offset;
    window.scrollTo({ top, behavior: smooth && !reduced.matches ? 'smooth' : 'instant' });
    return Math.max(0, Math.min(top, document.documentElement.scrollHeight - innerHeight));
  }

  async function stable(s) {
    await document.fonts?.ready;
    if (s !== session) return;
    ta?.schedule();
    s.reflow?.();
    await frame();
    await frame();
  }

  async function prepare(s, api) {
    if (s.preparing) return s.preparing;
    if (s.book) return;
    // locate() is itself part of api.ready. Its index argument reads the same
    // validated data without awaiting that promise recursively.
    s.preparing = (async () => {
      const manifest = await api.readManifest();
      if (s !== session) return;
      s.book = catalog(manifest);
      s.data = mergeStudy(s.book);
      if (s.key) {
        s.study = localStudy(s);
        await s.study.load();
      }
      if (s === session) renderTree(s, s.data.ui);
    })();
    try { await s.preparing; } finally { s.preparing = null; }
  }

  // All explicit in-book navigations use the same chapter loader. The shared
  // search/return controller owns vertical scrolling when it requests a node.
  async function navigate(s, id, opts = {}, api = s.api) {
    const seq = ++s.seq;
    const active = () => session === s && seq === s.seq;
    s.navigating = true;
    try {
      await prepare(s, api);
      if (!active()) return;
      const hash = location.hash.slice(1);
      const saved = opts.initial && !s.book.resolve(hash) ? s.data.position : null;
      const dest = s.book.resolve(opts.initial ? saved?.unit || hash : id) || (opts.initial && s.book.roots[0]);
      if (!dest) throw Error('目录中没有这个位置');
      const chapter = s.book.nodes.get(dest.chapter);
      if (s.chapter !== chapter) {
        const vol = await api.readVolume(chapter.section);
        if (!active()) return;
        const units = vol.units.filter(unit => s.book.unit(unit.id)?.chapter === chapter.id);
        if (!units.length || units.length !== chapter.units) throw Error('本章暂不可用');
        s.chapter = chapter;
        s.units = units;
        renderChapter(s);
      }
      if (opts.ui) renderTree(s, cleanUI(s.book, opts.ui));
      if (s.drawer) showSidebar(s, false);
      current(s, dest.first, true);
      await stable(s);
      if (!active()) return;
      const pos = saved || opts.origin;
      const target = slotNode(opts.slot || pos?.slot) || lookup(content, 'data-zsk-row', opts.row) ||
        lookup(content, 'data-zsk-block', opts.block) || document.getElementById(dest.id);
      if (pos || opts.ui) {
        restoreHorizontal(pos?.scrollLeft || opts.scrollLeft);
        s.tocTop = finite(pos?.tocTop ?? opts.ui?.tocTop ?? s.data.ui.tocTop);
        sidebar.scrollTop = s.tocTop;
      }
      // A newer fragment may already be in the URL while its hashchange is
      // still queued. A fragment-driven navigation never rewrites it.
      if (!reader && !opts.initial && !opts.ui && !opts.fragment) replaceAnchor(opts.shared ? '' : dest.id);
      if (opts.from) {
        s.stack.push(opts.from);
        if (s.stack.length > 40) s.stack.shift();
      }
      if (opts.origin) s.stack.pop();
      back.hidden = !s.stack.length || reader;
      if (opts.shared) s.aligned = null;
      else if (pos) s.aligned = align(target, pos.offset);
      else if (opts.page || (opts.initial && !s.book.resolve(hash))) s.aligned = align(main, 0);
      else s.aligned = align(target, 14, !opts.initial);
      message.replaceChildren();
      rememberSoon(s);
      return target;
    } catch {
      if (active()) report(message, '本章暂时无法打开。', () => navigate(s, id, opts));
      return null;
    } finally {
      if (active()) s.navigating = false;
    }
  }

  async function redraw(s) {
    const p = position(s), left = horizontal();
    renderChapter(s);
    renderStars(s);
    await stable(s);
    if (s !== session || p.chapter !== s.chapter.id) return;
    restoreHorizontal(left);
    align(slotNode(p.slot), p.offset);
  }

  function capture(s) {
    if (!s.chapter) return;
    return { position: position(s), ui: viewState(s), scrollLeft: horizontal() };
  }

  async function restore(s, state, id) {
    await prepare(s, s.api);
    if (session !== s) return;
    const unit = s.book.unit(id) || s.book.unit(state?.position?.unit);
    if (!unit) return;
    const node = await navigate(s, unit.id, { shared: true, ui: state?.ui, scrollLeft: state?.scrollLeft });
    if (node) return article(id);
  }

  async function verify(s) {
    if (session !== s) return false;
    if (reader) return true;
    if (!s.checking) {
      s.checking = ZZAuth.me().then(result => {
        if (!result.ok || session !== s) return false;
        if (s.owner === ZZKnowledge.ownerOf(result.user)) return true;
        start(result.user, true, true);
        return false;
      }).catch(() => false).finally(() => { s.checking = null; });
    }
    return s.checking;
  }

  async function connect(s) {
    const api = s.api = ZZKnowledge.mount({
      moduleId: 'zhishiku', owner: s.owner, input, clear: $('zskClear'),
      suggestLocal: () => [], card: 'article[data-zsk-unit]', cardId: n => n?.dataset.zskUnit,
      label: () => '原位置', sticky,
      recheck: () => verify(s),
      capture: () => capture(s),
      restore: (state, id) => restore(s, state, id),
      locate(t, f, idx, preview) {
        return navigate(s, t.unit, { shared: true, slot: f?.slot || t.slot, row: t.row, block: t.block }, idx);
      }
    });
    const handled = await api.ready;
    if (s !== session || s.api !== api) return;
    if (!handled && !reader) await navigate(s, '', { initial: true });
    else if (!s.chapter) {
      // resolve() can fail before locate() is called. Retry the same incoming
      // navigation, never substitute a request for the first volume.
      report(message, '原文暂时无法打开。', () => connect(s));
    }
    if (s === session) input.disabled = reader;
  }

  function start(user, confirmed, switching = false) {
    if (session) {
      remember(session);
      session.study?.stop();
      session.margins?.destroy();
      session.api?.dispose(true);
      ta?.close();
      getSelection()?.removeAllRanges();
      if (switching) {
        replaceAnchor('');
        ZZKnowledge.accessChanged();
      }
    }
    const s = session = {
      owner: !reader && confirmed ? ZZKnowledge.ownerOf(user) : null,
      key: !readOnly && confirmed ? 'zhishiku_study_' + (user ? 'user_' + user.id : 'guest') : null,
      user, seq: 0, slots: new Map(), stack: []
    };
    delete content.dataset.zskChapter;
    content.replaceChildren();
    tree.replaceChildren();
    stars.replaceChildren();
    $('zskBookmarks').open = false;
    $('zskCount').textContent = '';
    sidebar.hidden = back.hidden = $('zskShade').hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    input.value = '';
    input.disabled = true;
    sync.replaceChildren();
    report(message, '正在打开《公基知识大全》…');
    if (!reader) {
      auth.setUser(user);
      registerDraw(s);
      if (!confirmed) report(sync, '暂时无法确认账号，个人记录未启用。', () => verify(s));
    }
    connect(s);
  }

  function follow(e) {
    const s = session;
    const a = e.target.closest('a');
    if (!s?.chapter || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    if (!getSelection()?.isCollapsed && ta.isOpen()) {
      e.preventDefault();
      return;
    }
    if (a?.dataset.zskGo) {
      e.preventDefault();
      navigate(s, a.dataset.zskGo, { page: !!a.closest('.zsk-pager') });
      return;
    }
    if (a?.dataset.zskTo) {
      e.preventDefault();
      const p = position(s, a);
      navigate(s, a.dataset.zskTo, {
        from: { anchor: p.unit, slot: p.slot, offset: p.offset, tocTop: s.tocTop, scrollLeft: horizontal() }
      });
      return;
    }
    const mark = e.target.closest('[data-mark-id]');
    if (mark && !a && !draw.isOn()) editMark(s, mark);
  }

  function bind() {
    let touch;
    content.addEventListener('mouseup', selectText);
    content.addEventListener('touchend', () => {
      clearTimeout(touch);
      touch = setTimeout(selectText, 120);
    }, { passive: true });
    content.addEventListener('click', follow);
    sidebar.addEventListener('click', follow);
    document.addEventListener('zz:draw-mode', e => {
      if (e.detail.on) {
        getSelection()?.removeAllRanges();
        ta.close();
      }
      session?.reflow?.();
      layoutChanged(session);
    });
    back.onclick = () => {
      const origin = session.stack.at(-1);
      if (origin) navigate(session, origin.anchor, { origin });
    };
    toggle.onclick = () => {
      const s = session;
      if (!s?.chapter) return;
      if (!narrow.matches) s.collapsed = !s.collapsed;
      showSidebar(s, !s.drawer);
      rememberSoon(s, true);
    };
    $('zskShade').onclick = () => showSidebar(session, false);
    $('zskCurrent').onclick = () => current(session, position(session).unit, true);
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && session?.drawer) {
        showSidebar(session, false);
        toggle.focus();
      }
    });
    sidebar.addEventListener('scroll', () => {
      if (!sidebar.hidden) {
        session.tocTop = sidebar.scrollTop;
        rememberSoon(session, true);
      }
    }, { passive: true });
    narrow.addEventListener('change', () => { if (session?.book) showSidebar(session, false); });
    window.addEventListener('scroll', () => rememberSoon(session, !!session?.layoutFrame), { passive: true });
    window.addEventListener('hashchange', () => {
      const id = location.hash.slice(1);
      if (session?.book?.resolve(id)) navigate(session, id, { fragment: true });
    });
    window.addEventListener('pagehide', () => { if (session) remember(session); });
    window.addEventListener('online', () => sync.querySelector('button')?.click());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && session) remember(session);
    });
    window.addEventListener('resize', () => {
      session?.reflow?.();
      layoutChanged(session);
    });
    document.fonts?.addEventListener('loadingdone', () => session?.reflow?.());
    if (window.ResizeObserver) new ResizeObserver(() => session?.reflow?.()).observe(content);
  }

  if (reader) {
    document.documentElement.classList.add('ks-reader');
    start(null, false);
    return;
  }
  bind();
  auth = ZZAuth.mountAuthUI({
    authArea: $('authArea'), modal: $('authModal'),
    onAuthChange: user => start(user, true, true)
  });
  ZZAuth.me().then(res => {
    if (!session) start(res.user, res.ok);
  }).catch(() => { if (!session) start(null, false); });
})();
