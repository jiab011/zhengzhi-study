// The preview owns only its dialog and transient Range highlights. Never edit
// the page's annotated DOM or put an answer into a real blank input.
(() => {
  'use strict';
  const { el, button } = ZZKnowledge;
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  let close = () => {}, clear = () => {};

  function render(container, hit, hidden, active, follow) {
    const { field, range } = hit;
    const reference = hit.source.id === 'zhishiku';
    function link(parent,span) {
      // No interactive links in the read-only exam fallback.
      if (!follow) return el(parent,'span','','ks-reference');
      if (span.to && /^k-[a0-9-]+$/.test(span.to)) {
        const a = el(parent,'a','','ks-link');
        a.href = '#' + span.to;
        a.dataset.ksTo = span.to;
        a.onauxclick = e => e.preventDefault();
        a.onclick = e => { e.preventDefault(); follow(span.to,a); };
        return a;
      }
      return parent;
    }
    function write(parent, f) {
      parent.dataset.ksSlot = f.slot;
      const spans = reference ? [] : active?.(f) || f.blanks;
      const links = reference && f.links || [];
      const mark = f === field ? range : null;
      const points = [0, f.plain.length];
      for (const s of [...spans,...f.bold,...links,mark]) if (s) points.push(s.start,s.end);
      const sorted = [...new Set(points)].sort((a,b) => a - b);
      let word, answer, previous, linked, root = parent;
      for (let j = 1; j < sorted.length; j++) {
        const start = sorted[j-1], end = sorted[j];
        const inside = s => s && s.start <= start && s.end >= end;
        const blank = spans.find(inside);
        const target = links.find(inside);
        if (target !== linked) {
          linked = target;
          root = target ? link(parent,target) : parent;
          word = null;
        }
        if (inside(mark)) word ||= el(root,'mark','', 'ks-mark');
        else word = null;
        if (blank && hidden && previous === blank) continue;
        let node = word || root;
        if (blank) {
          if (previous !== blank || answer.parentElement !== node) {
            answer = el(node,'span','',hidden ? 'ks-blank' : 'ks-answer');
          }
          node = answer;
        }
        previous = blank;
        if (f.bold.some(inside)) node = el(node,'strong');
        const text = hidden && blank ? '　?　' : f.plain.slice(start,end);
        if (reference && f.role === '图体') ZZKnowledge.diagramText(node,text);
        else node.append(document.createTextNode(text));
      }
      if (word || parent.querySelector('mark')) parent.closest('tr')?.classList.add('ks-match');
    }
    function scrollBox(parent,tag,label) {
      const box = el(parent,tag,'','ks-scroll');
      box.tabIndex = 0;
      box.setAttribute('role','region');
      box.setAttribute('aria-label',label);
      return box;
    }
    function block(b, nested) {
      if (b.rows) {
        const box = reference ? scrollBox(container,'div','表格 · 可横向滚动') : container;
        const table = el(box,'table','','ks-table');
        if (b.colWidths) {
          table.classList.add('ks-lecture');
          if (b.caption.plain) write(el(table,'caption'),b.caption);
          const cols = el(table,'colgroup');
          for (const w of b.colWidths) el(cols,'col').style.width = w + '%';
          const rows = (name, list) => {
            if (!list.length) return;
            const group = el(table,name);
            for (const row of list) {
              const tr = el(group,'tr');
              tr.dataset.ksRow = row.id;
              for (const f of row.cells) {
                const cell = el(tr,name === 'thead' ? 'th' : 'td');
                if (name === 'thead') cell.scope = 'col';
                cell.colSpan = f.colspan;
                cell.rowSpan = f.rowspan;
                write(cell,f);
                if (f.note) el(cell,'small',f.note,'ks-original-note');
              }
              if (row.gridAfter) el(tr,'td').colSpan = row.gridAfter;
            }
          };
          rows('thead',b.headRows);
          rows('tbody',b.rows);
          return;
        }
        table.style.minWidth = Math.min(b.headers.length * (reference ? 108 : 135), 1300) + 'px';
        if (b.caption) write(el(table,'caption'),b.caption);
        const head = el(el(table,'thead'),'tr');
        for (const [i,f] of b.headers.entries()) {
          const th = el(head,'th');
          th.scope = 'col';
          if (b.align?.[i] === 'right') th.style.textAlign = 'right';
          write(th,f);
        }
        const body = el(table,'tbody');
        for (const row of b.rows) {
          const tr = el(body,'tr');
          tr.dataset.ksRow = row.id;
          row.cells.forEach((f,i) => {
            const cell = el(tr,i ? 'td' : 'th');
            if (!i) cell.scope = 'row';
            if (b.align?.[i] === 'right') cell.style.textAlign = 'right';
            write(cell,f);
          });
        }
      } else if (reference) {
        if (b.type === '图示') {
          const figure = el(container,'figure','','ks-figure');
          write(el(figure,'figcaption'),b.fields[0]);
          write(el(scrollBox(figure,'pre','图示 · 可横向滚动'),'code'),b.fields[1]);
        } else if (b.type === '列表') {
          const list = el(container,'ol','','ks-items');
          for (const f of b.fields) write(el(list,'li'),f);
        } else if (b.type === '引用') {
          const note = el(container,'aside','','ks-callout');
          write(el(note,'div'),b.fields[0]);
          for (const f of b.fields.slice(1)) write(el(note,'p'),f);
        } else if (b.level) {
          const title = el(container,'h3','','ks-heading ks-level-'+b.level);
          title.setAttribute('aria-level',b.level);
          write(title,b.fields[0]);
        } else {
          const n = el(container,'p','','ks-'+b.style);
          write(n,b.fields[0]);
        }
      } else if (b.type === '排坑') {
        el(container,'strong',b.correct ? '判断正确' : '判断错误','ks-tag');
        for (const f of b.fields) {
          const box = el(container,'div','','ks-note');
          el(box,'b',f.role);
          write(el(box,'p'),f);
        }
        for (const q of b.quotes) el(container,'small','原文引句 · ' + q);
      } else {
        for (const f of b.fields || []) {
          if (f.plain) write(el(container,f.role === '正文' ? 'p' : 'h3'),f);
        }
      }
      if (!nested && b.children) for (const child of b.children) block(child,true);
    }
    container.classList.toggle('ks-book',reference);
    if (reference) {
      for (const child of hit.article.children) block(child,true);
    } else {
      if (hit.block.type === '单元' && field) write(el(container,'h3'),field);
      block(hit.block,false);
    }
  }
  function open(hit, index, jump) {
    close();
    const trigger = document.activeElement;
    const modal = el(document.body,'dialog','','ks-dialog');
    modal.dataset.ksUi = '';
    modal.setAttribute('aria-labelledby','ks-title');
    const head = el(modal,'div','','ks-head'), actions = el(head,'div','','ks-line');
    const reference = hit.source.id === 'zhishiku';
    const badge = el(actions,'b');
    const trail = [];
    let version = 0;
    const back = reference && button(actions,'← 返回出处',() => {
      if (!trail.length) return;
      version++;
      const saved = trail.pop();
      hit = saved.hit;
      paint(saved);
    },'ks-origin');
    if (jump) button(actions,'跳转原文',() => jump(hit),'ks-primary');
    const exit = button(actions,'关闭 Esc',() => close(),'ks-exit');
    exit.autofocus = true;
    const title = el(head,'h2'), path = el(head,'small');
    title.id = 'ks-title';
    const status = reference && el(head,'small','','ks-status');
    if (status) status.setAttribute('role','status');
    const tools = !reference && el(modal,'div','','ks-tools');
    const lecture = hit.source.id === 'gongji';
    if (lecture) tools.hidden = true;
    const label = tools && el(tools,'span','原文 · 挖空已展开');
    const paper = el(modal,'div','','ks-paper');
    paper.tabIndex = 0;
    let hidden = false, active, fallback = false;
    const toggle = tools && button(tools,'隐藏挖空',async () => {
      toggle.disabled = true;
      try { active ||= await index.blanks(hit.target.source); }
      catch { fallback = true; }
      toggle.disabled = false;
      if (!modal.open) return;
      hidden = !hidden;
      label.textContent = (fallback ? '按原书挖空' : '原文') + (hidden ? ' · 自测' : ' · 挖空已展开');
      toggle.textContent = hidden ? '显示挖空' : '隐藏挖空';
      paint();
    });
    async function follow(unit,anchor) {
      const token = ++version;
      status.textContent = '正在打开原文…';
      try {
        const next = await index.resolve({source:'zhishiku',unit});
        if (!modal.open || token !== version) return;
        if (!next) throw Error('无效书内链接');
        trail.push({hit,top:paper.scrollTop,link:[...paper.querySelectorAll('.ks-link')].indexOf(anchor),
          left:[...paper.querySelectorAll('.ks-scroll')].map(n => n.scrollLeft)});
        hit = next;
        paint();
        back.focus({preventScroll:true});
      } catch {
        if (modal.open && token === version) status.textContent = '原文暂不可用，请重新点击链接';
      }
    }
    function paint(saved) {
      const token = version;
      badge.textContent = hit.source.title + ' · ' + hit.block.type;
      title.textContent = hit.title;
      path.textContent = hit.breadcrumb.slice(1,reference ? -1 : undefined).join('  /  ');
      if (reference) {
        back.hidden = !trail.length;
        status.textContent = '';
        paper.scrollTop = 0;
      }
      paper.replaceChildren();
      render(paper,hit,hidden,active,reference ? follow : null);
      requestAnimationFrame(() => {
        if (!modal.open || token !== version) return;
        if (saved) {
          paper.scrollTop = saved.top;
          paper.querySelectorAll('.ks-scroll').forEach((n,i) => { n.scrollLeft = saved.left[i]; });
          paper.querySelectorAll('.ks-link')[saved.link]?.focus({preventScroll:true});
          return;
        }
        const mark = paper.querySelector('mark') || (reference && hit.field &&
          paper.querySelector('[data-ks-slot="' + CSS.escape(hit.field.slot) + '"]'));
        if (!mark) return;
        const r = mark.getBoundingClientRect(), box = paper.getBoundingClientRect();
        const top = mark.closest('table')?.tHead?.offsetHeight || 0;
        paper.scrollTop += r.top - box.top - (paper.clientHeight + top - r.height) / 2;
        const scroll = mark.closest('.ks-scroll') || paper;
        scroll.scrollLeft += r.left - scroll.getBoundingClientRect().left - (scroll.clientWidth - r.width) / 2;
      });
    }
    close = (focus = true) => {
      close = () => {};
      modal.close();
      modal.remove();
      document.documentElement.classList.remove('ks-lock');
      if (focus && trigger?.isConnected) trigger.focus({preventScroll:true});
    };
    modal.oncancel = e => { e.preventDefault(); close(); };
    modal.onclick = e => {
      e.stopPropagation();
      if (e.target !== modal) return;
      const r = modal.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close();
    };
    const shown = [];
    if (lecture) active = f => { shown.push(f); return []; };
    paint();
    document.documentElement.classList.add('ks-lock');
    modal.showModal();
    if (lecture) {
      const token = version;
      index.blanks('gongji').then(resolve => {
        if (!modal.open || token !== version) return;
        active = resolve;
        if (!shown.some(f => resolve(f)?.length)) return;
        tools.hidden = false;
        paint();
      }).catch(() => { /* Keep the original text visible if private data cannot be verified. */ });
    }
  }

  // Project visible nodes onto the effective UTF-16 text. A blank wrapper is
  // one virtual source span, regardless of current answer, diff or peek state.
  function fragments(root, hit, blanks) {
    const ranges = [], wraps = [];
    if (!hit?.range) return {ranges,wraps};
    const {start,end} = hit.range;
    const text = hit.field.plain;
    let pos = 0;
    const wrap = '[data-gj-blank-wrap],[data-blank-wrap]';
    const walker = document.createTreeWalker(root,NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,{
      acceptNode(n) {
        if (n.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
        if (n.matches(wrap)) return NodeFilter.FILTER_ACCEPT;
        if (n.matches('button,textarea,input,[hidden],[data-gj-ignore-offset],.gj-nt,.xh-notes-slot,[data-ks-ui]') ||
            n.parentElement.closest(wrap)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_SKIP;
      }
    });
    for (let n; (n = walker.nextNode()) && pos < end;) {
      if (n.nodeType !== Node.TEXT_NODE) {
        const id = n.dataset.gjBlankWrap || n.dataset.blankWrap;
        const blank = blanks.find(s => s.id === id);
        if (blank) {
          if (blank.start < end && blank.end > start) wraps.push(n);
          pos = blank.end;
        }
        continue;
      }
      if (n.parentElement.closest(wrap)) continue;
      const at = text.indexOf(n.data,pos);
      if (at < 0) continue;
      pos = at + n.length;
      if (pos <= start || at >= end || !n.length) continue;
      const r = new Range();
      r.setStart(n,Math.max(0,start-at));
      r.setEnd(n,Math.min(n.length,end-at));
      if (r.getClientRects().length) ranges.push(r);
    }
    return {ranges,wraps};
  }
  async function spotlight(root,hit,host) {
    clear();
    if (!root) return;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const cancel = new AbortController(), { signal } = cancel;
    let timeout, interval, observer;
    const labels = [];
    clear = () => {
      cancel.abort();
      clearTimeout(timeout);
      clearInterval(interval);
      observer?.disconnect();
      CSS.highlights?.delete('ks-word');
      CSS.highlights?.delete('ks-glow');
      labels.forEach(node => node.remove());
    };
    const off = clear;
    for (const type of ['pointerdown','wheel','touchstart','keydown','pagehide']) {
      window.addEventListener(type,off,{capture:true,passive:true,signal});
    }
    await document.fonts?.ready;
    await frame(); await frame();
    if (signal.aborted || !root.isConnected) return;
    const blanks = hit?.source?.id === 'zhishiku' ? [] : hit?.field && (host.blanks?.(hit.field) || hit.field.blanks);
    const {ranges,wraps} = fragments(root,hit,blanks);
    const anchor = wraps[0] || ranges[0] || root;
    const rect = () => anchor.getBoundingClientRect();
    for (let p = root.parentElement; p && p !== document.body; p = p.parentElement) {
      if (p.scrollWidth <= p.clientWidth || !/auto|scroll/.test(getComputedStyle(p).overflowX)) continue;
      const box = p.getBoundingClientRect(), r = rect();
      if (r.left < box.left || r.right > box.right) p.scrollLeft += r.left - box.left - (p.clientWidth-r.width)/2;
    }
    const sticky = host.sticky() + (root.closest('table')?.tHead?.offsetHeight || 0);
    const top = scrollY + rect().top - sticky - Math.max(16,(innerHeight - sticky)/3);
    scrollTo({top, behavior:reduced ? 'instant' : 'smooth'});
    let last = -1, stable = 0;
    for (let i = 0; !reduced && i < 66 && stable < 4 && !signal.aborted; i++) {
      await frame();
      stable = scrollY === last ? stable + 1 : 0;
      last = scrollY;
    }
    if (signal.aborted || !root.isConnected || !hit?.range) return;
    function label(getRect, text, below) {
      const node = el(document.body,'span',text,'ks-word');
      node.dataset.ksUi = '';
      labels.push(node);
      function place() {
        const r = getRect();
        if (wraps.length && ranges.length && !below) {
          const edges = ranges.map(range => range.getBoundingClientRect());
          const left = Math.min(r.left,...edges.map(e => e.left)), right = Math.max(r.right,...edges.map(e => e.right));
          if (right - left < 220 && edges.every(e => e.top < r.bottom && e.bottom > r.top)) {
            node.style.minWidth = right-left+2+'px';
            node.style.textAlign = 'center';
            node.style.left = scrollX + left - 1 + 'px';
            node.style.top = scrollY + r.top + (r.height - node.offsetHeight)/2 + 'px';
            return;
          }
        }
        node.style.left = scrollX + Math.max(4,Math.min(innerWidth - node.offsetWidth - 5,
          r.left + (r.width - node.offsetWidth)/2)) + 'px';
        node.style.top = scrollY + (below ? r.bottom + 2 : r.top + (r.height-node.offsetHeight)/2) + 'px';
      }
      place();
      window.addEventListener('resize',place,{signal});
      document.addEventListener('scroll',place,{capture:true,signal});
    }
    if (wraps.length || !ranges.length) {
      label(rect, hit.field.plain.slice(hit.range.start,hit.range.end), !wraps.length);
    }
    if (ranges.length && CSS.highlights && window.Highlight) {
      const highlight = new Highlight(...ranges);
      CSS.highlights.set('ks-word',highlight);
      if (!reduced) interval = setInterval(() => {
        if (!CSS.highlights.delete('ks-glow')) CSS.highlights.set('ks-glow',highlight);
      },400);
    } else if (!wraps.length) {
      for (const r of ranges) label(() => r.getBoundingClientRect(),r.toString(),false);
    }
    observer = new MutationObserver(() => { if (!root.isConnected || !root.contains(wraps[0] || ranges[0]?.startContainer || root)) off(); });
    observer.observe(document.body,{childList:true,subtree:true});
    timeout = setTimeout(off,2400);
  }
  window.ZZKnowledgePreview = {open, render, close:focus => close(focus), spotlight, clearSpotlight:() => clear()};
})();
