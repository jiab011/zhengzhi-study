// Shared selection menu and attached notes. Hosts own the records and persistence.
((global) => {
  'use strict';
  const esc = s => String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
  const tint = c => c === 'clay' ? 'clay' : 'amber';
  const id = () => Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
  const pop = document.createElement('div');
  pop.className = 'ta-pop';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', '重点与个人批注');
  let current, composing = false;
  pop.addEventListener('compositionstart', () => { composing = true; });
  pop.addEventListener('compositionend', () => { composing = false; });

  function close(restore = false) {
    if (!current) return;
    const focus = current.focus;
    current = null;
    pop.classList.remove('show');
    pop.replaceChildren();
    if (restore) focus?.focus?.({ preventScroll: true });
  }

  function open(opts) {
    const variant = opts.variant || 'lecture';
    close();
    if (!pop.isConnected) document.body.append(pop);
    current = { ...opts, focus: opts.focus || document.activeElement };
    composing = false;
    pop.dataset.variant = variant;
    const swatch = (type, value, label) => `<button type="button" class="ta-dot" data-${type}="${value}" title="${label}" aria-label="${label}"></button>`;
    pop.innerHTML = `<div class="ta-tools">
      ${opts.highlight ? '<span>重点</span>' + ['明黄','明红','明蓝'].map((n,i) => swatch('hl', i, n)).join('') : ''}
      ${variant === 'mcq' && opts.error ? '<button type="button" data-err>✕ 标错</button>' : ''}
      <span>笔记</span>${swatch('color','amber','暖杏')}${swatch('color','clay','暖朱红')}
      ${opts.remove ? '<button type="button" data-delete>删除</button>' : ''}
      <button type="button" data-close aria-label="取消" title="取消 (Esc)">×</button></div>
      ${opts.editableQuote ? '<input maxlength="160" aria-label="笔记标题" placeholder="标题 / 引文（可选）">' : ''}
      <div class="ta-entry"><textarea rows="1" maxlength="2000" aria-label="个人批注" placeholder="输入个人批注"></textarea>
      <button type="button" data-save>保存</button></div><div role="alert"></div>`;
    const input = pop.querySelector('textarea'), title = pop.querySelector('input');
    if (title) title.value = opts.quote || '';
    input.value = opts.value || '';
    input.maxLength = Math.max(input.maxLength, input.value.length);
    function grow() {
      input.style.height = 'auto';
      input.style.height = input.scrollHeight + 2 + 'px';
    }
    let color = opts.color || 'amber';
    function paint() {
      for (const btn of pop.querySelectorAll('[data-color]')) btn.setAttribute('aria-pressed', String(tint(color) === btn.dataset.color));
    }
    function act(fn) {
      try {
        if (fn() === false) throw Error();
        close();
        global.getSelection()?.removeAllRanges();
      } catch {
        pop.querySelector('[role=alert]').textContent = '未保存，请重试';
      }
    }
    function save() {
      if (composing || !input.value.trim()) return input.focus();
      act(() => opts.save(input.value.trim(), color, title?.value.trim()));
    }
    pop.onclick = e => {
      const d = e.target.dataset;
      if ('close' in d) close(true);
      if ('hl' in d) act(() => opts.highlight(Number(d.hl)));
      if ('err' in d) act(opts.error);
      if ('color' in d) { color = d.color; paint(); input.focus(); }
      if ('save' in d) save();
      if ('delete' in d) {
        if (d.delete === 'confirm') act(opts.remove);
        else { d.delete = 'confirm'; e.target.textContent = '确认删除'; }
      }
    };
    input.oninput = () => {
      grow();
      global.ZZPositionPopover(pop, opts.rect);
    };
    pop.onkeydown = e => {
      if (e.key !== 'Enter' || composing || e.isComposing || e.keyCode === 229 || e.shiftKey || e.target.tagName === 'BUTTON') return;
      e.preventDefault();
      if (e.target === title) input.focus();
      else save();
    };
    paint();
    global.ZZPositionPopover(pop, opts.rect);
    grow();
    global.ZZPositionPopover(pop, opts.rect);
    if (opts.value || opts.editableQuote) input.focus({ preventScroll: true });
  }

  document.addEventListener('keydown', e => {
    if (current && e.key === 'Escape' && !composing && !e.isComposing) {
      e.stopImmediatePropagation();
      close(true);
    }
  }, true);
  document.addEventListener('pointerdown', e => { if (!pop.contains(e.target)) close(); }, true);
  document.addEventListener('zz:draw-mode', close);

  // Bulk clearing a question may remove notes from a folded explanation.
  function confirmClear(button) {
    if (button.dataset.confirmClear) return true;
    const title = button.textContent;
    button.dataset.confirmClear = 'true';
    button.textContent = '确认删除本题批注？';
    setTimeout(() => {
      delete button.dataset.confirmClear;
      button.textContent = title;
    }, 5000);
    return false;
  }

  function note(text, color, attrs = '', cls = '', quote = '') {
    return `<span class="ta-note ${cls}" role="button" tabindex="0" data-tint="${tint(color)}"
      data-gj-ignore-offset="1" data-qz-hl-skip title="${esc(quote || '点击编辑批注')}" ${attrs}><span class="ta-text">${esc(text)}</span><span class="ta-more" role="button" tabindex="0" hidden>展开</span></span>`;
  }

  // A changed explanation may still contain the selected quote. Ambiguous or
  // missing quotes stay in storage, with unmatched notes editable below the slot.
  function locate(text, m) {
    if (!m.q || text.slice(m.start, m.end) === m.q) return m;
    const start = text.indexOf(m.q);
    return start < 0 || start !== text.lastIndexOf(m.q) ? null : { ...m, start, end: start + m.q.length };
  }

  function render(raw, marks, bold = false, strong = '') {
    let text = String(raw || ''), ranges = [];
    if (bold) {
      let removed = 0;
      text = text.replace(/\*\*([\s\S]+?)\*\*/g, (_, word, pos) => {
        ranges.push([pos - removed, pos - removed + word.length]);
        removed += 4;
        return word;
      });
    }
    const points = new Set([0, text.length, ...ranges.flat()]);
    const parts = [];
    let notes = '', html = '';
    if (Array.isArray(marks)) marks.forEach((m, i) => {
      if (!m || !Number.isInteger(m.start) || !Number.isInteger(m.end)) return;
      const r = locate(text, m);
      if (r && r.start >= 0 && r.end <= text.length && r.end > r.start) {
        points.add(r.start);
        points.add(r.end);
        parts.push({ ...r, i });
      }
      if (m.kind === 'note') notes += note(m.note, m.noteColor, 'data-ta-index="' + i + '"', '', m.q);
    });
    let start = 0;
    for (const end of [...points].sort((a,b) => a-b)) {
      if (!end) continue;
      let part = esc(text.slice(start,end));
      if (ranges.some(([a,b]) => a <= start && b >= end)) part = '<strong class="' + strong + '">' + part + '</strong>';
      for (const m of parts) {
        if (m.start > start || m.end < end) continue;
        const kind = m.kind === 'note' ? 'line' : m.kind === 'err' ? 'err' : 'hl';
        part = `<span class="ta-${kind}" data-hl="${Number(m.c) || 0}" data-ta-index="${m.i}">${part}</span>`;
      }
      html += part;
      start = end;
    }
    return html + notes;
  }

  function plain(range) {
    const frag = range.cloneContents();
    for (const el of frag.querySelectorAll('[data-gj-ignore-offset],button,input,textarea')) el.remove();
    return frag.textContent;
  }

  // Delegation survives replacing a card after answering or changing an explanation.
  function bind(root, selector, adapter, variant = 'mcq') {
    let dragUntil = 0;
    function select() {
      const sel = global.getSelection();
      if (global.ZZShell?.draw?.isOn() || !sel?.rangeCount || sel.isCollapsed) return;
      const range = sel.getRangeAt(0);
      const startEl = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
      const endEl = range.endContainer.nodeType === 1 ? range.endContainer : range.endContainer.parentElement;
      const slot = startEl?.closest(selector);
      if (!slot || !root.contains(slot) || startEl.closest('.ta-note')) return;
      dragUntil = performance.now() + 220;
      if (!slot.contains(endEl) || endEl.closest('.ta-note')) return;
      const before = range.cloneRange();
      before.selectNodeContents(slot);
      before.setEnd(range.startContainer, range.startOffset);
      const raw = plain(range), q = raw.trim();
      if (!q) return;
      const start = plain(before).length + raw.indexOf(q);
      const data = adapter(slot);
      function add(kind, extras) {
        return data.set([...data.list, { start, end: start + q.length, q, kind, id: id(), t: Date.now(), ...extras }]);
      }
      open({ variant, rect: range.getBoundingClientRect(), focus: slot.closest('[tabindex],button'),
        highlight: c => add('hl', { c }), error: () => add('err'),
        save: (note,noteColor) => add('note', { note,noteColor }) });
    }
    function click(e) {
      const slot = e.target.closest(selector);
      const el = e.target.closest('[data-ta-index]');
      if (!slot || (!el && performance.now() > dragUntil)) return;
      e.stopImmediatePropagation();
      e.preventDefault();
      if (performance.now() <= dragUntil || !el) return;
      const data = adapter(slot), i = Number(el.dataset.taIndex), m = data.list[i];
      if (!m) return;
      const remove = () => data.set(data.list.filter((_,idx) => idx !== i));
      if (m.kind !== 'note') return remove();
      open({ variant, rect: el.getBoundingClientRect(), value: m.note, color: m.noteColor, focus: el, remove,
        save: (note,noteColor) => data.set(data.list.map((n,idx) => idx === i ? { ...m, note, noteColor, t: Date.now() } : n)) });
    }
    let timer;
    const touch = () => { clearTimeout(timer); timer = setTimeout(select, 120); };
    root.addEventListener('mouseup', select);
    root.addEventListener('touchend', touch);
    root.addEventListener('click', click, true);
    return () => {
      close();
      clearTimeout(timer);
      root.removeEventListener('mouseup', select);
      root.removeEventListener('touchend', touch);
      root.removeEventListener('click', click, true);
    };
  }

  // Keep the original source even when a table note moves outside its cell.
  const source = '.gj-para-line,[data-gj-slot],[data-mcq-mark-target],[data-gj-mcq-mark],[data-ta-exp],[data-xh-block]';
  const origins = new WeakMap();
  const measured = new WeakMap();
  let frame, observer;

  function sourceSlot(el) {
    const slot = el.closest(source);
    return slot?.closest('td[data-gj-slot],th[data-gj-slot]') || slot;
  }

  function sourceNodes(root) {
    return document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
      acceptNode(n) {
        if (n.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
        if (n.matches('[data-gj-ignore-offset],button,svg,[data-ks-ui]')) return NodeFilter.FILTER_REJECT;
        return n.matches('a,.blank-wrap,.gj-blank-wrap,.be-chip,.gj-be-chip')
          ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      }
    });
  }

  // A highlight can split the selected quote across several inline elements.
  // Political lecture notes instead store the original segment and UTF-16 end.
  function selectedRect(slot, el) {
    const { taSeg, taEnd, gjNoteId, markId, taIndex } = el.dataset;
    if (taSeg) {
      for (const seg of slot.querySelectorAll('[data-xh-seg]')) {
        if (seg.dataset.xhSeg !== taSeg) continue;
        let end = Number(taEnd) - Number(seg.dataset.segBase);
        const walk = sourceNodes(seg);
        for (let n; end > 0 && (n = walk.nextNode());) {
          if (n.nodeType !== Node.TEXT_NODE) continue;
          if (end > n.length) { end -= n.length; continue; }
          const range = new Range();
          range.setStart(n, end - 1);
          range.setEnd(n, end);
          return range.getBoundingClientRect();
        }
      }
    }
    const mark = [...slot.querySelectorAll('.gj-nm,.ta-line')].findLast(n =>
      gjNoteId ? n.dataset.gjNoteId === gjNoteId :
      markId ? n.dataset.markId === markId : taIndex != null && n.dataset.taIndex === taIndex);
    return mark && [...mark.getClientRects()].at(-1);
  }

  // Find the break after the selected visual line, including soft wraps in a
  // single text node. Never split a blank, a link or a control to insert a note.
  function insertBelow(slot, y, el) {
    const walk = sourceNodes(slot), range = new Range();
    for (let n; (n = walk.nextNode());) {
      if (n.nodeType === Node.TEXT_NODE) range.selectNodeContents(n);
      else range.selectNode(n);
      const rects = range.getClientRects();
      if (!rects.length || rects[rects.length - 1].top <= y) continue;
      if (n.nodeType !== Node.TEXT_NODE) {
        if (rects[0].top > y) n.before(el);
        else n.after(el);
        return;
      }
      let lo = 0, hi = n.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        range.setEnd(n, mid + 1);
        const lines = range.getClientRects();
        if (lines.length && lines[lines.length - 1].top > y) hi = mid;
        else lo = mid + 1;
      }
      if (lo) n = n.splitText(lo);
      while (n.parentNode !== slot && !n.previousSibling) n = n.parentNode;
      n.before(el);
      return;
    }
    slot.append(el);
  }

  function showBlock(el) {
    el.style.display = '';
    el.classList.add('is-block');
    const text = el.querySelector('.ta-text');
    el.querySelector('.ta-more').hidden = !el.classList.contains('expanded') && text.scrollHeight <= text.clientHeight + 1;
  }

  function layoutSlot(slot, notes) {
    const cell = slot.closest('td,th');
    const body = (cell && slot.querySelector('.gj-para-line:last-child')) || slot.querySelector('[data-xh-block-main]') || slot;
    const box = cell || body.closest('.mcq-opt,.gj-mcq-opt,.mcq-stem,.gj-mcq-stem,.mcq-exp,.gj-mcq-exp,.gj-block') || body;
    const bounds = box.getBoundingClientRect();
    // Removing earlier block notes to measure them collapses the page. Chrome
    // then scroll-anchors every reinserted note above the question being answered.
    const width = slot.getClientRects().length ? bounds.width : 0;
    if (measured.get(slot) === width) return;
    measured.set(slot, width);
    if (!width) return;
    for (const el of notes) {
      el.classList.remove('is-block','is-inline');
      el.style.left = el.style.top = '';
      el.querySelector('.ta-more').hidden = true;
    }
    const widths = notes.map(el => el.offsetWidth);
    for (const el of notes) el.style.display = 'none';
    const range = new Range();
    range.selectNodeContents(body);
    const lines = [...range.getClientRects()].filter(r => r.width && r.height);
    const right = bounds.right - parseFloat(getComputedStyle(box).paddingRight) - 4;
    const rows = new Map();
    for (const [i, el] of notes.entries()) {
      const anchor = !cell && !slot.matches('.gj-para-line') && selectedRect(body, el);
      const rect = anchor || lines.at(-1);
      const y = rect ? rect.top + rect.height / 2 : Infinity;
      const line = lines.filter(r => r.top <= y && r.bottom >= y);
      const last = line.at(-1);
      if (!rows.has(last)) rows.set(last, { y, x: Math.max(...line.map(r => r.right)) + 6, inline: [], below: [] });
      const row = rows.get(last);
      if (last && widths[i] <= 175 && row.x + widths[i] <= right && !el.querySelector('.ta-text').textContent.includes('\n')) {
        row.inline.push([el, row.x]);
        row.x += widths[i] + 6;
      } else row.below.push(el);
    }
    // Earlier insertions move subsequent lines. Track the bottom in viewport
    // coordinates, since Chrome may also anchor the viewport during a resize.
    const bottom = body.getBoundingClientRect().bottom;
    for (const [last, row] of [...rows].sort((a,b) => a[1].y - b[1].y)) {
      const y = row.y + body.getBoundingClientRect().bottom - bottom;
      for (const [el, x] of row.inline) {
        if (!slot.contains(el)) slot.append(el);
        el.classList.add('is-inline');
        el.style.display = '';
        const parent = el.offsetParent, r = parent.getBoundingClientRect();
        el.style.left = x - r.left - parent.clientLeft + 'px';
        el.style.top = y - 10 - r.top - parent.clientTop + 'px';
      }
      let previous;
      for (const el of row.below) {
        if (cell) slot.closest('.gj-table-block').append(el);
        else if (previous) previous.after(el);
        else if (last && last !== lines.at(-1)) insertBelow(body, y, el);
        else body.append(el);
        showBlock(el);
        previous = el;
      }
    }
  }

  function layout() {
    frame = 0;
    const groups = new Map();
    for (const el of document.querySelectorAll('main .ta-note')) {
      const slot = origins.get(el) || sourceSlot(el);
      if (!slot) { showBlock(el); continue; }
      if (!origins.has(el)) measured.delete(slot);
      origins.set(el, slot);
      const cell = slot.closest('td,th');
      if (cell && !el.dataset.cell) {
        const label = '第' + (cell.parentElement.rowIndex + 1) + '行 · 第' + (cell.cellIndex + 1) + '列';
        el.dataset.cell = label;
        el.title = label + ' · ' + el.title;
      }
      if (!groups.has(slot)) groups.set(slot, []);
      groups.get(slot).push(el);
    }
    for (const [slot, notes] of groups) layoutSlot(slot, notes);
    observer?.takeRecords(); // do not invalidate our own moves and text splits
  }
  function schedule() { if (!frame) frame = requestAnimationFrame(layout); }
  const main = document.querySelector('main');
  if (main) {
    observer = new MutationObserver(records => {
      for (const r of records) {
        if (r.target.closest('.shell-draw-layer,.ta-pop,.ta-note') ||
            (r.type === 'childList' && [...r.addedNodes,...r.removedNodes].every(n => n.classList?.contains('shell-draw-layer')))) continue;
        measured.delete(sourceSlot(r.target));
        schedule();
      }
    });
    observer.observe(main, { childList: true, subtree: true, attributeFilter: ['hidden','open'] });
    main.addEventListener('input', e => {
      if (!e.target.matches('input.blank-input,input[data-gj-blank-input]')) return;
      if (measured.delete(sourceSlot(e.target))) schedule();
    });
    if (global.ResizeObserver) new ResizeObserver(schedule).observe(main);
  }
  document.addEventListener('click', e => {
    if (!e.target.closest('.ta-more')) return;
    e.stopImmediatePropagation();
    const note = e.target.closest('.ta-note');
    const expanded = note.classList.toggle('expanded');
    e.target.textContent = expanded ? '收起' : '展开';
    if (!note.dataset.cell) measured.delete(origins.get(note));
    schedule();
  }, true);
  document.addEventListener('keydown', e => {
    if (e.target.closest?.('.ta-note') && ['Enter',' '].includes(e.key)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      e.target.click();
    }
  }, true);
  global.addEventListener('resize', schedule);
  document.fonts?.ready.then(schedule);
  global.ZZTextAnnotator = { open, close, bind, confirmClear, note, render, plain, schedule, isOpen: () => !!current };
})(window);
