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
    for (const el of frag.querySelectorAll('.ta-note,button,input,textarea')) el.remove();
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
      const slot = startEl?.closest(selector);
      if (!slot || !root.contains(slot) || startEl.closest('.ta-note')) return;
      dragUntil = performance.now() + 220;
      if (!slot.contains(range.endContainer) || range.cloneContents().querySelector('.ta-note')) return;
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

  // Measure the unannotated last line. Notes take no intrinsic width in a table.
  const origins = new WeakMap();
  let frame;
  function layout() {
    frame = 0;
    const notes = document.querySelectorAll('main .ta-note');
    if (!notes.length) return;
    const tails = new Map(), widths = new Map();
    for (const el of notes) {
      const slot = origins.get(el) || el.closest('[data-gj-slot],[data-mcq-mark-target],[data-gj-mcq-mark],[data-ta-exp],[data-xh-block]');
      if (slot) origins.set(el, slot);
      const cell = slot?.closest('td,th');
      if (cell && !el.dataset.cell) {
        const label = '第' + (cell.parentElement.rowIndex + 1) + '行 · 第' + (cell.cellIndex + 1) + '列';
        el.dataset.cell = label;
        el.title = label + ' · ' + el.title;
      } else if (!cell && slot?.hasAttribute('data-gj-slot') && slot.contains(el) && el.parentElement !== slot.parentElement) {
        slot.parentElement.append(el);
      }
      el.classList.remove('is-block','is-inline');
      el.querySelector('.ta-more').hidden = true;
    }
    for (const el of notes) widths.set(el, el.offsetWidth);
    for (const el of notes) el.style.display = 'none';
    for (const el of notes) {
      const slot = origins.get(el);
      const more = el.querySelector('.ta-more'), body = el.querySelector('.ta-text');
      const width = widths.get(el);
      if (slot?.getClientRects().length && !body.textContent.includes('\n') && width <= 175) {
        if (!tails.has(slot)) {
          const range = document.createRange();
          range.selectNodeContents(slot.querySelector('[data-xh-block-main]') || slot);
          const lines = [...range.getClientRects()].filter(r => r.width && r.height);
          const last = lines.at(-1);
          if (last) {
            const row = lines.filter(r => r.top < last.bottom && r.bottom > last.top && r.height <= 45);
            tails.set(slot, { x: Math.max(last.right, ...row.map(r => r.right)) + 6, y: last.top + last.height/2 - 10 });
          }
        }
        const tail = tails.get(slot);
        const box = slot.closest('td,th,.mcq-opt,.gj-mcq-opt,.mcq-stem,.gj-mcq-stem,.mcq-exp,.gj-mcq-exp,.gj-block,.xh-block-wrap,.qz-exp-body') || slot;
        const right = box.getBoundingClientRect().right - parseFloat(getComputedStyle(box).paddingRight);
        if (tail && tail.x + width <= right - 4) {
          if (el.dataset.cell && !slot.contains(el)) slot.append(el);
          el.classList.add('is-inline');
          el.style.display = '';
          const parent = el.offsetParent, r = parent.getBoundingClientRect();
          el.style.left = tail.x - r.left - parent.clientLeft + 'px';
          el.style.top = tail.y - r.top - parent.clientTop + 'px';
          tail.x += el.offsetWidth + 6;
          continue;
        }
      }
      el.style.display = '';
      if (el.dataset.cell && slot.contains(el)) slot.closest('.gj-table-block').append(el);
      el.classList.add('is-block');
      el.style.left = el.style.top = '';
      more.hidden = !el.classList.contains('expanded') && body.scrollHeight <= body.clientHeight + 1;
    }
  }
  function schedule() { if (!frame) frame = requestAnimationFrame(layout); }
  const main = document.querySelector('main');
  if (main) {
    new MutationObserver(records => {
      if (records.some(r => !r.target.closest('.shell-draw-layer,.ta-pop,.ta-note') &&
          (r.type === 'attributes' || [...r.addedNodes,...r.removedNodes].some(n => !n.classList?.contains('shell-draw-layer'))))) schedule();
    }).observe(main, { childList: true, subtree: true, attributeFilter: ['hidden','open'] });
    if (global.ResizeObserver) new ResizeObserver(schedule).observe(main);
  }
  document.addEventListener('click', e => {
    if (!e.target.closest('.ta-more')) return;
    e.stopImmediatePropagation();
    const expanded = e.target.closest('.ta-note').classList.toggle('expanded');
    e.target.textContent = expanded ? '收起' : '展开';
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
  global.ZZTextAnnotator = { open, close, bind, confirmClear, note, render, schedule, isOpen: () => !!current };
})(window);
