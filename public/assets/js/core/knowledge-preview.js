// The preview owns only its dialog and transient Range highlights. Never edit
// the page's annotated DOM or put an answer into a real blank input.
(() => {
  'use strict';
  const { el, button } = ZZKnowledge;
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  let close = () => {}, clear = () => {};

  function render(container, hit, hidden, active) {
    const { field, range } = hit;
    function write(parent, f) {
      parent.dataset.ksSlot = f.slot;
      const spans = active?.(f) || f.blanks;
      const mark = f === field ? range : null;
      const points = [0, f.plain.length];
      for (const s of [...spans,...f.bold,mark]) if (s) points.push(s.start,s.end);
      const sorted = [...new Set(points)].sort((a,b) => a - b);
      let word, answer, previous;
      for (let j = 1; j < sorted.length; j++) {
        const start = sorted[j-1], end = sorted[j];
        const inside = s => s && s.start <= start && s.end >= end;
        const blank = spans.find(inside);
        if (inside(mark)) word ||= el(parent,'mark','', 'ks-mark');
        else word = null;
        if (blank && hidden && previous === blank) continue;
        let node = word || parent;
        if (blank) {
          if (previous !== blank || answer.parentElement !== node) {
            answer = el(node,'span','',hidden ? 'ks-blank' : 'ks-answer');
          }
          node = answer;
        }
        previous = blank;
        if (f.bold.some(inside)) node = el(node,'strong');
        node.append(document.createTextNode(hidden && blank ? '　?　' : f.plain.slice(start,end)));
      }
      if (word || parent.querySelector('mark')) parent.closest('tr')?.classList.add('ks-match');
    }
    function block(b, nested) {
      if (b.rows) {
        const table = el(container,'table','','ks-table');
        table.style.minWidth = Math.min(b.headers.length * 135, 1300) + 'px';
        write(el(table,'caption'),b.caption);
        const head = el(el(table,'thead'),'tr');
        for (const f of b.headers) {
          const th = el(head,'th');
          th.scope = 'col';
          write(th,f);
        }
        const body = el(table,'tbody');
        for (const row of b.rows) {
          const tr = el(body,'tr');
          tr.dataset.ksRow = row.id;
          row.cells.forEach((f,i) => {
            const cell = el(tr,i ? 'td' : 'th');
            if (!i) cell.scope = 'row';
            write(cell,f);
          });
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
    if (hit.block.type === '单元' && field) write(el(container,'h3'),field);
    block(hit.block,false);
  }
  function open(hit, index, jump) {
    close();
    const trigger = document.activeElement;
    const modal = el(document.body,'dialog','','ks-dialog');
    modal.dataset.ksUi = '';
    modal.setAttribute('aria-labelledby','ks-title');
    const head = el(modal,'div','','ks-head'), actions = el(head,'div','','ks-line');
    el(actions,'b',hit.source.title + ' · ' + hit.block.type);
    if (jump) button(actions,'跳转原文',() => jump(hit),'ks-primary');
    const exit = button(actions,'关闭 Esc',() => close(),'ks-exit');
    exit.autofocus = true;
    el(head,'h2',hit.title).id = 'ks-title';
    el(head,'small',hit.breadcrumb.slice(1).join('  /  '));
    const tools = el(modal,'div','','ks-tools'), label = el(tools,'span','原文 · 挖空已展开');
    const paper = el(modal,'div','','ks-paper');
    paper.tabIndex = 0;
    let hidden = false, active, fallback = false;
    const toggle = button(tools,'隐藏挖空',async () => {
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
    function paint() {
      paper.replaceChildren();
      render(paper,hit,hidden,active);
      requestAnimationFrame(() => {
        const mark = paper.querySelector('mark');
        if (!mark) return;
        const r = mark.getBoundingClientRect(), box = paper.getBoundingClientRect();
        const top = mark.closest('table')?.tHead.offsetHeight || 0;
        paper.scrollTop += r.top - box.top - (paper.clientHeight + top - r.height) / 2;
        paper.scrollLeft += r.left - box.left - (paper.clientWidth - r.width) / 2;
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
    paint();
    document.documentElement.classList.add('ks-lock');
    modal.showModal();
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
    const blanks = hit?.field && (host.blanks?.(hit.field) || hit.field.blanks);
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
