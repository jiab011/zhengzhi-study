// 页边批注是只读投影。宿主保管原对象、旧字段、权限、逻辑文本映射及持久化。
// ZZMarginNotes.mount({moduleId, paperEl, getScrollRoot, getObstructions, getAnchors,
//   onEdit(note), onDelete(note), onRelocate?(note), onCreateMargin(target, body, color)})
//   -> {refresh(), setMode(mode), openDrawer(), destroy(), mode, layout}。
// getObstructions() 返回 {directory, pen, topbar, drawing, allowShift}。前三项为元素、
// 视口矩形或从边缘量起的像素数。仅整体纸张与笔迹可以一起移动时开启 allowShift。
// getAnchors() 返回当前阅读单元内的三个集合，宿主改数据或更换非 DOM 锚点后调用 refresh()。
//   quoteNotes: [{scopeKey, body, quote, color?, range|ranges|el|els, order?, ...原记录或来源信息}]
//     也接受纯文本 slotEl + start/end。挖空、跨槽、粗体等由宿主按逻辑偏移校验后传入
//     精确片段及 verified:true。不能验证时传 unresolved:true，折叠时传 collapsed:true
//     和可选的 headerEl，闭卷时不得投影答案。回调始终收到原输入对象，ID 允许重复或缺失。
//   marginSlots: [{scopeKey, el, blockId, rowId?, part, label?, collapsed?, headerEl?}]
//     scopeKey 标识一道题、一条排坑、一块讲义或一条知识点。仅供显示，不进入保存的 target。
//   marginNotes: v1 数组或 ID 映射，target 精确匹配槽，fraction 只相对于该槽。
// onCreateMargin 负责分配 ID、时间戳及保存。返回 false 或 Promise 拒绝时保留草稿。
((global) => {
  'use strict';

  const modes = { auto: '自动', margin: '页边', badge: '仅微标' };
  const pref = 'zz.mn.mode';
  const mounts = new WeakMap();
  const controls = 'button,input,textarea,select,a[href],[role=button],[role=radio],[contenteditable=true],label';
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const mid = r => (r.top + r.bottom) / 2;
  const px = n => n + 'px';
  const list = data => Array.isArray(data) ? data : Object.values(data || {});
  const element = source => source?.nodeType === 1 ? source :
    source?.startContainer?.nodeType === 1 ? source.startContainer : source?.startContainer?.parentElement;
  const tone = n => n.free ? 'free' : (n.note.noteColor ?? n.note.color) === 'clay' ? 'clay' : 'amber';
  const slotKey = t => JSON.stringify([t.blockId, t.rowId ?? null, t.part]);
  const partOf = t => ({ kind: 'margin', blockId: t.blockId, part: t.part,
    ...(t.rowId == null ? {} : { rowId: t.rowId }) });

  function add(parent, tag, cls, text) {
    const el = document.createElement(tag);
    el.className = 'mn-' + cls;
    if (text != null) el.textContent = text;
    parent.append(el);
    return el;
  }
  function button(parent, cls, label, click, text) {
    const el = add(parent, 'button', cls, text);
    el.type = 'button';
    el.title = label;
    el.setAttribute('aria-label', label);
    el.onclick = click;
    return el;
  }
  function icon(parent, name) {
    const paths = {
      book: 'M5 21V5q0-2 2-2h10q2 0 2 2v16l-7-5Z',
      list: 'M9 6h12M9 12h12M9 18h12M3 6h1M3 12h1M3 18h1',
      pin: 'm14 3 7 7-3 1-5 5-1 5-9-9 5-1 5-5zM7 17l-5 5',
      locate: 'M2 12h5m10 0h5M12 2v5m0 10v5M4 12a8 8 0 1 1 16 0 8 8 0 1 1-16 0',
      delete: 'M4 6h16m-11 0V3h6v3m-9 0 1 15h10l1-15M10 10v7m4-7v7',
      close: 'M6 6l12 12M18 6 6 18',
      add: 'M5 12h14M12 5v14',
    };
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', paths[name]);
    svg.append(path);
    parent.append(svg);
  }
  function position(el, x, y) {
    el.style.left = px(x);
    el.style.top = px(y);
  }
  function intersect(a, b) {
    const left = Math.max(a.left, b.left), right = Math.min(a.right, b.right);
    const top = Math.max(a.top, b.top), bottom = Math.min(a.bottom, b.bottom);
    return left < right && top < bottom ? { left, right, top, bottom } : null;
  }
  function bounds(rects) {
    return {
      left: Math.min(...rects.map(r => r.left)), right: Math.max(...rects.map(r => r.right)),
      top: Math.min(...rects.map(r => r.top)), bottom: Math.max(...rects.map(r => r.bottom)),
    };
  }

  // 排坑判题后会在原句中穿插改正词。只对原句计偏移，重做后仍能定位同一段。
  function originalText(fragment) {
    for (const el of fragment.querySelectorAll('[data-mn-skip]')) el.remove();
    return fragment.textContent;
  }
  function originalSelection(el, range) {
    if (![range.startContainer, range.endContainer].every(node =>
      el.contains(node) && !(node.nodeType === 1 ? node : node.parentElement).closest('[data-mn-skip]'))) return;
    const text = originalText(range.cloneContents());
    const quote = text.trim();
    if (!quote) return;
    const prefix = range.cloneRange();
    prefix.selectNodeContents(el);
    prefix.setEnd(range.startContainer, range.startOffset);
    const start = originalText(prefix.cloneContents()).length + text.indexOf(quote);
    return { quote, start, end: start + quote.length, rect: range.getBoundingClientRect() };
  }
  function addNoteChoice(cancel, open) {
    const choice = button(cancel.parentElement, 'pk-note mini-btn', '为原句写笔记', open, '写笔记');
    cancel.before(choice);
    return choice;
  }

  // 纯文本回退仅在宿主明确指定的原槽内使用。混合控件、重复引文或跨片段歧义交给宿主。
  function textRanges(el, note, quote) {
    if (!quote || el.querySelector(controls + ',[hidden],[aria-hidden=true],canvas,[data-qz-hl-skip],[data-gj-ignore-offset]')) return [];
    const text = el.querySelector('[data-mn-skip]') ? originalText(el.cloneNode(true)) : el.textContent;
    let start = [note.start, note.anchorStart].find((at, i) => Number.isInteger(at) && at >= 0 &&
      text.slice(at, !i && note.end != null ? note.end : at + quote.length) === quote);
    if (start == null) {
      start = text.indexOf(quote);
      if (start < 0 || start !== text.lastIndexOf(quote)) return [];
    }
    return fragments(el, start, start + quote.length).ranges;
  }
  function quoteSources(note, quote, paper) {
    if (note.unresolved || note.unlocated || note.resolved === false) return [];
    let sources = note.ranges ?? note.els ?? [note.range ?? note.el ?? note.anchorEl];
    if (note.slotEl && !sources[0]) sources = textRanges(note.slotEl, note, quote);
    if (!sources.length || !sources.every(s => element(s) && paper.contains(element(s)) &&
      (!s.endContainer || (paper.contains(s.endContainer) && !s.collapsed)))) return [];
    if (!note.verified && quote) {
      const actual = sources.map(s => s.nodeType === 1 ? s.textContent : s.toString()).join('');
      if (actual !== quote) return [];
    }
    return sources;
  }

  function project(paper, data) {
    const slots = new Map(), items = [];
    for (const raw of list(data.marginSlots)) {
      const t = raw.target || raw;
      if (!t.blockId || !t.part) continue;
      const key = slotKey(t);
      // 同一语义键不能同时指向两个不同位置。
      slots.set(key, slots.has(key) ? null : { ...raw, target: partOf(t), key });
    }
    function collect(note, free) {
      if (!note || note.deleted || (!free && ['hl', 'err'].includes(note.kind))) return;
      const t = note.target;
      const slot = free && t?.kind === 'margin' && Number.isFinite(t.fraction) &&
        t.fraction >= 0 && t.fraction <= 1 && slots.get(slotKey(t));
      const quote = free ? '' : String(note.quote ?? note.anchorText ?? note.q ?? '');
      const sources = free ? (slot?.el && paper.contains(slot.el) ? [slot.el] : []) : quoteSources(note, quote, paper);
      const first = element(sources[0]);
      const collapsed = note.collapsed || slot?.collapsed || sources.some(s => {
        const el = element(s);
        return el.closest('[hidden],[aria-hidden=true],[inert]') ||
          el.checkVisibility?.({ visibilityProperty: true }) === false;
      });
      const state = collapsed ? 'collapsed' : first ? 'located' : 'unresolved';
      const el = collapsed ? note.headerEl || slot?.headerEl : first;
      const label = free ? slot?.label || '页边随记' : quote || note.label || '词句批注';
      const scopeKey = slot?.scopeKey ?? note.scopeKey ?? note.blockId ?? t?.blockId ?? note.slotEl ?? first;
      items.push({ note, free, sources, state, el, label, scopeKey,
        body: String(note.body ?? note.text ?? note.content ?? note.note ?? '') });
    }
    for (const note of list(data.quoteNotes)) collect(note, false);
    for (const note of list(data.marginNotes)) collect(note, true);
    // 文档顺序不依赖视口、滚动位置或数据库 ID。等位记录保留输入次序。
    items.sort((a, b) => {
      if (Number.isFinite(a.note.order) && Number.isFinite(b.note.order)) return a.note.order - b.note.order;
      if (!a.el || !b.el) return Number(!a.el) - Number(!b.el);
      // 粗体或荧光可能把同一段切成嵌套节点，按选区起点比较，不能只比较父元素。
      const ra = a.state === 'located' ? a.sources[0] : a.el;
      const rb = b.state === 'located' ? b.sources[0] : b.el;
      const left = ra.startContainer || ra, right = rb.startContainer || rb;
      if (left !== right) return left.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
      if (ra.compareBoundaryPoints && rb.compareBoundaryPoints) return ra.compareBoundaryPoints(Range.START_TO_START, rb);
      return a.free && b.free ? a.note.target.fraction - b.note.target.fraction : 0;
    });
    // index 负责事件路由。局部序号在整份文档投影上计算，滚出视口不会重新编号。
    const counters = new Map();
    items.forEach((n, i) => {
      n.index = i;
      if (n.free || n.state !== 'located') return;
      n.number = (counters.get(n.scopeKey) || 0) + 1;
      counters.set(n.scopeKey, n.number);
    });
    return { items, slots: [...slots.values()].filter(s => s?.el && paper.contains(s.el) && !s.collapsed) };
  }

  // 以视觉视口的绝对边界计算净空，已缩过的纸和滚动容器不重复扣目录或画笔。
  function viewport(o, scroll) {
    const v = global.visualViewport;
    const x = v?.offsetLeft || 0, y = v?.offsetTop || 0;
    const w = Math.min(document.documentElement.clientWidth, v?.width || innerWidth);
    const h = v?.height || innerHeight;
    const measure = obj => obj?.getBoundingClientRect?.() ?? obj;
    const dir = measure(o.directory ?? o.toc ?? o.directoryWidth ?? o.left ?? o.D);
    const bar = measure(o.topbar ?? o.topBar ?? o.top);
    const pen = measure(o.pen ?? o.penWidth ?? o.P);
    const drawing = !!(o.drawing || o.penActive || pen === true || pen > 0 || pen?.width ||
      document.body.classList.contains('shell-drawing'));
    const left = Math.max(x, dir?.right ?? (Number(dir) || 0));
    const right = Math.min(x + w - Math.max(o.right || 0, drawing ? 84 : 0, Number(pen) || 0),
      pen?.width ? pen.left : Infinity);
    let top = Math.max(y, bar?.bottom ?? (Number(bar) || 0)), bottom = y + h - (o.bottom || 0);
    if (scroll?.nodeType === 1 && scroll !== document.scrollingElement) {
      const r = scroll.getBoundingClientRect();
      top = Math.max(top, r.top + scroll.clientTop);
      bottom = Math.min(bottom, r.top + scroll.clientTop + scroll.clientHeight);
    }
    return { left, right, top, bottom, drawing };
  }

  // 对每个滚动祖先只读一次，水平滚出表格时不能把标号留在其它列上。
  function clipping(paper, view) {
    const cache = new Map();
    function clip(el) {
      if (!el || el === document.body) return view;
      if (cache.has(el)) return cache.get(el);
      const box = { ...clip(el.parentElement) }, css = getComputedStyle(el);
      if (css.overflowX !== 'visible' || css.overflowY !== 'visible' || el === paper) {
        const r = el.getBoundingClientRect();
        if (css.overflowX !== 'visible' || el === paper) {
          box.left = Math.max(box.left, r.left + el.clientLeft);
          box.right = Math.min(box.right, r.left + el.clientLeft + el.clientWidth);
        }
        if (css.overflowY !== 'visible') {
          box.top = Math.max(box.top, r.top + el.clientTop);
          box.bottom = Math.min(box.bottom, r.top + el.clientTop + el.clientHeight);
        }
      }
      cache.set(el, box);
      return box;
    }
    return clip;
  }

  // 浮卡只使用当前引文包围框四周的空白。极窄窗口允许缩短卡高并在卡内滚动。
  function placePopup(pop, view, paper, anchor, block, editing, slots) {
    const l = view.left + 9, r = view.right - 9, t = view.top + 9, b = view.bottom - 9;
    const w = Math.min(320, r - l);
    pop.style.width = px(Math.max(0, w));
    const h = Math.min(410, b - t, pop.scrollHeight);
    const a = anchor || { left: r - 30, right: r, top: t, bottom: t };
    const cx = clamp((a.left + a.right - w) / 2, l, r - w);
    const choices = [];
    function offer(x, y) {
      if (x < l || x + w > r || y < t || y + h > b) return;
      choices.push({ left: x, right: x + w, top: y, bottom: y + h });
    }
    const side = clamp(a.top - 14, t, b - h);
    offer(Math.max(paper.right, a.right) + 9, side);
    offer(Math.min(paper.left, a.left) - w - 9, side);
    if (block && block.bottom >= a.bottom && block.bottom - a.bottom < 100) offer(cx, block.bottom + 9);
    if (block && block.top <= a.top && a.top - block.top < 100) offer(cx, block.top - h - 9);
    offer(cx, a.bottom + 9);
    offer(cx, a.top - h - 9);
    offer(a.right + 9, side);
    offer(a.left - w - 9, side);

    let height = h, x = cx, y = a.bottom + 9;
    if (choices.length) {
      // 同样可以避开引文时，优先保留相邻挖空和答题按钮的可用性。
      const buttons = new Set();
      for (const { slot, shown } of slots) {
        if (!choices.some(c => intersect(c, shown))) continue;
        if (slot.el.matches(controls)) buttons.add(slot.el);
        for (const el of slot.el.querySelectorAll(controls)) buttons.add(el);
      }
      const avoid = [...buttons].map(el => el.getBoundingClientRect());
      const best = choices.find(c => !avoid.some(box => intersect(c, box))) || choices[0];
      x = best.left;
      y = best.top;
    } else {
      const above = a.top - t, below = b - a.bottom;
      height = Math.min(h, Math.max(above, below) - 9);
      if (above > below) y = a.top - height - 9;
      if (editing && height < 100) height = h;
    }
    // 引文占满整个视口时宁可暂隐，也不盖住引文。
    pop.style.visibility = height < 34 || w < 80 ? 'hidden' : '';
    pop.style.maxHeight = px(Math.max(0, height));
    position(pop, x, clamp(y, t, b - height));
  }

  function mount(host) {
    const paper = host.paperEl;
    if (!paper?.isConnected || !host.moduleId || typeof host.getAnchors !== 'function') {
      throw new TypeError('需要 moduleId、已挂载的 paperEl 和 getAnchors()');
    }
    mounts.get(paper)?.destroy();
    const abort = new AbortController();
    const listen = (el, type, fn, options) => el?.addEventListener(type, fn, { ...options, signal: abort.signal });
    let mode = 'auto';
    try {
      const saved = localStorage.getItem(pref);
      if (Object.hasOwn(modes, saved)) mode = saved;
    } catch { /* 本地存储不可用时使用本次偏好。 */ }
    const layer = add(document.body, 'div', 'layer');
    layer.dataset.module = host.moduleId;
    layer.tabIndex = -1;
    const stage = add(layer, 'div', 'stage');
    const ink = add(stage, 'div', 'ink');
    ink.setAttribute('aria-hidden', 'true');
    const links = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    links.setAttribute('class', 'mn-links');
    links.setAttribute('aria-hidden', 'true');
    const line = document.createElementNS(links.namespaceURI, 'path');
    links.append(line);
    stage.append(links);
    const marks = add(stage, 'div', 'marks');
    const rail = add(stage, 'aside', 'rail');
    rail.setAttribute('aria-label', '页边批注');
    let recovery;
    const drawer = add(layer, 'aside', 'drawer');
    drawer.hidden = true;
    drawer.setAttribute('aria-label', '笔记与显示');
    drawer.setAttribute('aria-keyshortcuts', 'Alt+N');
    const top = add(drawer, 'div', 'head');
    const title = add(top, 'strong', 'title');
    const exit = button(top, 'icon', '关闭笔记列表', () => closeDrawer(true));
    icon(exit, 'close');
    const switcher = add(drawer, 'div', 'modes');
    switcher.setAttribute('role', 'group');
    switcher.setAttribute('aria-label', '笔记显示方式');
    for (const [key, label] of Object.entries(modes)) {
      button(switcher, 'mode', label, () => setMode(key), label).dataset.mode = key;
    }
    const rows = add(drawer, 'div', 'rows');
    const pop = add(layer, 'section', 'pop');
    pop.hidden = true;
    pop.setAttribute('role', 'dialog');
    const notice = add(layer, 'div', 'notice');
    notice.setAttribute('role', 'status');

    let items = [], slots = [], visible = [], slotRects = [], source, group, hot, preview, draft;
    let view, sheet, margin = false, candidate, shift = 0, frame = 0, dirty = true, disposed = false;
    let showTimer, hideTimer, noticeTimer, pinned = false, restoring = false, dragging = false;
    let over = null, plus, pendingFocus, drawerSource, recovering = false, locationReturn;
    const hadStyle = paper.hasAttribute('style');
    const originalTranslate = paper.style.translate;
    let printing = false;
    function movePaper(value) {
      if (value === shift) return;
      shift = value;
      paper.style.translate = shift ? px(-shift) : originalTranslate;
      // 读取属性使浏览器同步 CSSOM，避免原先无 style 的纸张残留空属性。
      if (!shift && !hadStyle && !paper.style.length && paper.hasAttribute('style')) paper.removeAttribute('style');
    }
    const canTranslate = !originalTranslate && ['none', ''].includes(getComputedStyle(paper).translate);
    const near = new Set();
    const observer = global.IntersectionObserver && new IntersectionObserver(entries => {
      for (const e of entries) e.isIntersecting ? near.add(e.target) : near.delete(e.target);
      schedule();
    }, { rootMargin: '320px' });
    const sizes = global.ResizeObserver && new ResizeObserver(schedule);
    sizes?.observe(paper);
    const mutations = new MutationObserver(changes => {
      if (changes.every(c => c.target.closest?.('.shell-draw-layer'))) return;
      if (changes.every(c => c.target === paper && c.attributeName === 'style')) schedule();
      else refresh();
    });
    mutations.observe(paper, { childList: true, subtree: true, characterData: true,
      attributes: true, attributeFilter: ['hidden', 'inert', 'open', 'style', 'class', 'aria-hidden', 'aria-expanded'] });
    const shell = new MutationObserver(schedule);
    for (let p = paper.parentElement; p; p = p.parentElement) {
      shell.observe(p, { attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
    }

    function schedule() {
      if (!disposed && !frame) frame = requestAnimationFrame(render);
    }
    function refresh() {
      dirty = true;
      schedule();
    }
    function setMode(next) {
      if (!Object.hasOwn(modes, next) || disposed || mode === next) return;
      mode = next;
      const select = pop.querySelector('.mn-display');
      if (select) select.value = mode;
      try { localStorage.setItem(pref, mode); } catch { /* 私密窗口 */ }
      schedule();
    }
    // 触屏也可在预览或“+”编辑器里直接切换，不另设常驻工具按钮。
    function displayMenu(head) {
      const select = add(head, 'select', 'display');
      select.title = '笔记显示方式 · Alt+N 打开笔记列表';
      select.setAttribute('aria-label', '笔记显示方式');
      for (const [key, label] of Object.entries(modes)) select.add(new Option(label, key));
      select.value = mode;
      select.onchange = () => setMode(select.value);
    }
    function tell(text) {
      clearTimeout(noticeTimer);
      notice.textContent = text;
      noticeTimer = setTimeout(() => { notice.textContent = ''; }, 3000);
    }
    function restore(el) {
      restoring = true;
      (el?.isConnected && el.getClientRects().length ? el : recovery || layer).focus({ preventScroll: true });
      restoring = false;
    }
    function clearTimers() {
      clearTimeout(showTimer);
      clearTimeout(hideTimer);
    }
    function resetProjection() {
      dirty = false;
      if (locationReturn && !paper.contains(locationReturn.target)) {
        locationReturn.dismiss();
        locationReturn = null;
      }
      const next = project(paper, host.getAnchors() || {});
      if (!draft) hidePop();
      for (const n of items) if (n.card) sizes?.unobserve(n.card);
      observer?.disconnect();
      const nodes = new Set();
      items = next.items;
      slots = next.slots;
      for (const n of items) {
        if (n.el) nodes.add(n.el);
        if (n.state === 'located') for (const s of n.sources) nodes.add(element(s));
      }
      for (const s of slots) nodes.add(s.el);
      for (const el of near) if (!nodes.has(el)) near.delete(el);
      for (const el of nodes) observer?.observe(el);
      ink.replaceChildren();
      marks.replaceChildren();
      rail.replaceChildren();
      visible = [];
      plus = over = null;
      const missing = items.filter(n => n.state === 'unresolved').length;
      if (missing) {
        if (!recovery) {
          recovery = button(layer, 'recovery', '', () => openDrawer(null, recovery, true));
          icon(recovery, 'list');
          add(recovery, 'span', 'count');
          recovery.setAttribute('aria-expanded', 'false');
        }
        recovery.title = '待定位旧笔记 (' + missing + ')';
        recovery.lastElementChild.textContent = recovery.title;
        recovery.dataset.count = missing;
        recovery.setAttribute('aria-label', recovery.title);
      } else if (recovery) {
        if (recovering) closeDrawer();
        recovery.remove();
        recovery = null;
      }
      if (!drawer.hidden) renderList();
    }

    function layout(o, scroll) {
      view = viewport(o, scroll);
      // 讲义外框带有左右内边距。测真实卡片边界，平移时连同标题栏和笔迹一起移动。
      const surface = host.contentEl || paper;
      const r = surface.getBoundingClientRect();
      const left = r.left + shift, right = r.right + shift;
      const need = Math.max(0, right + 24 + 252 + 12 - view.right);
      let room = left - view.left - 12;
      // 若祖先会裁掉平移后的纸，留在微标模式。
      if (need && room >= need) {
        for (let p = paper.parentElement; p && p !== document.body; p = p.parentElement) {
          if (getComputedStyle(p).overflowX !== 'visible') room = Math.min(room, left - p.getBoundingClientRect().left - p.clientLeft);
        }
      }
      const fits = !printing && mode !== 'badge' && r.width > 0 && left >= view.left &&
        (!need || ((o.allowShift ?? host.allowShift) && canTranslate && room >= need));
      const key = fits ? [left, right, view.left, view.right].join('/') : '';
      // 不足立即退回。恢复时连续两个动画帧的边界须相同。
      margin = !!fits && (margin || candidate === key);
      candidate = key;
      if (fits && !margin) schedule();
      movePaper(margin ? need : 0);
      sheet = surface.getBoundingClientRect();
      if (view.drawing) {
        plus = null;
        if (!draft && (hot || !pop.hidden)) hidePop();
      }
      layer.dataset.layout = margin ? 'margin' : 'badge';
      layer.classList.toggle('mn-drawing', view.drawing);
      const width = Math.max(0, view.right - view.left - 16);
      const height = Math.max(0, view.bottom - view.top - 16);
      if (recovery) {
        const compact = view.right - sheet.right < 156;
        recovery.classList.toggle('mn-compact', compact);
        const x = view.right - (compact ? 36 : 144) - 8;
        const y = view.top + 8;
        const clear = compact && [y, y + 40, view.bottom - 46].find(t =>
          t >= view.top && t + 34 <= view.bottom && ![4, 18, 32].some(dx =>
            [3, 17, 31].some(dy => takesHit(x + dx, t + dy))));
        position(recovery, x, clear || y);
      }
      const dw = Math.min(width, 376);
      position(drawer, view.right - dw - 8, view.top + 8);
      drawer.style.width = px(dw);
      drawer.style.maxHeight = px(height);
      const root = document.documentElement;
      stage.style.clipPath = 'inset(' + [view.top, root.clientWidth - view.right,
        root.clientHeight - view.bottom, view.left].map(px).join(' ') + ')';
      rail.hidden = !margin;
      rail.style.left = px(sheet.right + 24);
      for (const b of switcher.children) b.setAttribute('aria-pressed', String(mode === b.dataset.mode));
    }

    function measure() {
      const clip = clipping(paper, view);
      const inRange = el => !observer || near.has(el);
      const placements = [];
      slotRects = [];
      for (const slot of slots) {
        if (!inRange(slot.el)) continue;
        const box = slot.el.getBoundingClientRect();
        const shown = intersect(box, clip(slot.el));
        if (shown) slotRects.push({ slot, box, shown });
      }
      for (const n of items) {
        n.rects = [];
        n.badge = null;
        if (!n.el || n.state === 'unresolved') continue;
        if (n.free || n.state === 'collapsed') {
          if (!inRange(n.el)) continue;
          const r = n.el.getBoundingClientRect();
          const y = r.top + r.height * (n.state === 'collapsed' ? .5 : n.note.target.fraction);
          const box = clip(n.el);
          if (!r.height || y < box.top || y > box.bottom || !intersect(r, box)) continue;
          n.y = y;
        } else {
          for (const s of n.sources) {
            const el = element(s);
            if (!inRange(el)) continue;
            const box = clip(el);
            for (const rect of s.getClientRects()) {
              const part = intersect(rect, box);
              if (part) n.rects.push(part);
            }
          }
          if (!n.rects.length) continue;
          n.y = mid(n.rects[0]);
        }
        placements.push(n);
      }
      return placements.sort((a, b) => a.y - b.y || a.index - b.index);
    }

    function heading(parent, n) {
      const head = add(parent, 'span', 'heading');
      if (n.free) icon(head, 'book');
      else if (n.state === 'unresolved') icon(head, 'locate');
      else add(head, 'span', 'number', n.number);
      add(head, 'span', 'snippet', n.label);
      return head;
    }
    function noteButton(parent, cls, n) {
      const el = button(parent, cls, '编辑笔记', () => action(n, 'onEdit'));
      if (cls === 'card') el.title = '编辑笔记 · 右键或 Alt+N 设置显示方式';
      el.removeAttribute('aria-label');
      el.dataset.mn = n.index;
      el.dataset.tone = tone(n);
      heading(el, n);
      add(el, 'span', 'body', n.body);
      return el;
    }

    function paintCards() {
      const notes = margin ? visible.filter(n => n.state === 'located') : [];
      let last = -Infinity;
      // 先按间距压缩，再把预计顺延超过三行的连续组压缩。
      for (let i = 0; i < notes.length; i++) {
        const n = notes[i];
        if (!n.card) {
          n.card = noteButton(rail, 'card', n);
          sizes?.observe(n.card);
        }
        const tight = n.y - notes[i - 1]?.y < 58 || notes[i + 1]?.y - n.y < 58;
        const dense = tight || (mode === 'auto' && last - n.y > 60);
        n.card.hidden = false;
        n.card.classList.toggle('mn-dense', dense);
        n.card.classList.toggle('mn-hot', hot === n);
        last = Math.max(last, n.y) + (dense ? 46 : 84);
      }
      const heights = notes.map(n => n.card.getBoundingClientRect().height);
      let end = view.top + (recovery ? 50 : 8);
      line.removeAttribute('d');
      notes.forEach((n, i) => {
        const top = Math.max(n.y - 18, end);
        n.card.style.top = px(top);
        end = top + heights[i] + 9;
        n.cardVisible = top + 26 < view.bottom;
        if (n !== hot || !n.cardVisible) return;
        // 只跨越纸与卡片之间的留白，避开表格、挖空和选项。
        const x = sheet.right, y = n.y, to = top + 18;
        line.setAttribute('d', 'M' + x + ' ' + y + ' C' + (x + 13) + ' ' + y + ' ' + (x + 11) + ' ' + to + ' ' + (x + 24) + ' ' + to);
        links.dataset.tone = tone(n);
      });
    }

    // 保留真实的原文命中区。落在挖空、按钮或可编辑控件上的角标仅作视觉提示。
    function takesHit(x, y) {
      const el = document.elementsFromPoint(x, y).find(el => !layer.contains(el));
      return !!el?.closest(controls);
    }
    function edgeX(size) {
      return clamp(sheet.right - (view.right - sheet.right >= size ? 0 : size + 2), view.left, view.right - size);
    }
    function markFor(n, kind, label) {
      if (!n.mark) {
        n.mark = button(marks, kind, label, () => {
          if (view.drawing || draft) return;
          if (n.group?.length > 1 || n.state === 'collapsed') return openDrawer(n.group, n.mark);
          if (n.free) openPreview(n, n.mark, true);
          else action(n, 'onEdit');
        });
        if (kind === 'badge') n.mark.textContent = n.number;
        else if (kind === 'bookmark') icon(n.mark, 'book');
        n.mark.dataset.mn = n.index;
        n.mark.dataset.tone = tone(n);
      }
      n.mark.hidden = false;
      n.mark.title = label;
      n.mark.setAttribute('aria-label', label);
      n.mark.tabIndex = view.drawing ? -1 : 0;
      return n.mark;
    }
    function paintMarks() {
      const used = [], groups = [], hits = [];
      for (const n of visible) {
        if (!n.rects.length) {
          let g = groups.at(-1);
          if (!g || n.y - g[0].y >= 27 || g[0].state !== n.state ||
              (n.state === 'collapsed' ? g[0].el !== n.el : g[0].scopeKey !== n.scopeKey)) groups.push(g = []);
          g.push(n);
          continue;
        }
        n.lines ||= [];
        if (!n.note.markerOnly) n.rects.forEach((r, i) => {
          const el = n.lines[i] ||= add(ink, 'span', 'line');
          el.dataset.tone = tone(n);
          el.hidden = false;
          position(el, r.left, r.top);
          el.style.width = px(r.right - r.left);
          el.style.height = px(r.bottom - r.top);
          el.classList.toggle('mn-hot', n === hot);
        });
        const r = n.rects.at(-1), width = 8 + String(n.number).length * 6;
        const y = clamp(r.top - 8, view.top, view.bottom - 13);
        let x = clamp(r.right - 2, view.left, Math.min(sheet.right, view.right) - width);
        for (const other of used) {
          if (Math.abs(other.y - y) < 13 && x < other.x + other.width && x + width > other.x) x = other.x - width - 1;
        }
        x = Math.max(view.left, x);
        used.push({ x, y, width });
        const tag = n.badge = markFor(n, 'badge', '笔记 ' + n.number + '，' + n.label);
        tag.style.width = px(width);
        position(tag, x, y);
        tag.classList.toggle('mn-hot', n === hot);
        hits.push({ el: tag, x, y, w: width, h: 13, pass: !!n.el.closest(controls) });
      }
      const taken = [];
      for (const [i, g] of groups.entries()) {
        const n = g[0], fold = n.state === 'collapsed';
        const label = (fold ? '待展开' : '页边随记') + '，' + g.length + ' 条';
        const b = markFor(n, fold ? 'fold' : 'bookmark', label);
        n.group = g;
        if (fold) b.textContent = g.length;
        else b.dataset.count = g.length > 1 ? g.length : '';
        // 相邻两题即使书签贴在同一条边上，也分开命中，给后面的书签留出空间。
        const bottom = view.bottom - 22 - (groups.length - i - 1) * 23;
        const y = clamp(n.y - 11, (taken.at(-1) ?? (view.top - 12)) + 12, bottom);
        const x = edgeX(22);
        position(b, x, y);
        b.classList.toggle('mn-hot', g.includes(hot));
        hits.push({ el: b, x, y, w: 22, h: 22 });
        for (const item of g) item.badge = b;
        taken.push(y + 11);
      }
      const writable = host.onCreateMargin && !view.drawing;
      for (const { slot, box, shown } of writable ? slotRects : []) {
        if (!slot.add) {
          slot.add = button(marks, 'plus', '在' + (slot.label || '此处') + '旁写笔记', () => startDraft(slot));
          icon(slot.add, 'add');
        }
        const b = slot.add;
        const y = plus === slot ? clamp(slot.pointerY, shown.top, shown.bottom) : mid(shown);
        slot.fraction = clamp((y - box.top) / box.height, 0, 1);
        const crowded = taken.some(t => Math.abs(y - t) < 24);
        const x = edgeX(22);
        let top = clamp(y - 11, view.top, view.bottom - 22);
        if (crowded) {
          const alternatives = taken.flatMap(t => [t - 25, t + 25]).filter(t =>
            t >= view.top + 11 && t <= view.bottom - 11 && taken.every(other => Math.abs(t - other) >= 24));
          const closest = alternatives.sort((a, b) => Math.abs(a - y) - Math.abs(b - y))[0];
          if (closest != null) top = closest - 11;
        }
        position(b, x, top);
        b.hidden = false;
        b.classList.toggle('mn-ready', plus === slot && !draft);
        if (plus === slot) hits.push({ el: b, x, y: top, w: 22, h: 22 });
      }
      // 集中读取命中区域，再成批更新按钮，避免逐条读写触发强制布局。
      for (const hit of hits) {
        const { x, y, w, h } = hit;
        hit.pass ||= takesHit(x + w / 2, y + h / 2) || takesHit(x + 1, y + 1) ||
          takesHit(x + w - 1, y + 1) || takesHit(x + 1, y + h - 1) || takesHit(x + w - 1, y + h - 1);
      }
      for (const { el, pass } of hits) el.classList.toggle('mn-pass', pass);
    }

    function render() {
      frame = 0;
      if (disposed) return;
      if (!paper.isConnected) return destroy();
      if (dirty) resetProjection();
      const scroll = host.getScrollRoot?.() || global;
      const o = host.getObstructions?.() || {};
      for (const el of [scroll, o.directory, o.toc, o.pen, o.topbar, o.topBar]) {
        if (el?.nodeType === 1) sizes?.observe(el);
      }
      const focused = document.activeElement;
      const focusedCard = focused?.classList.contains('mn-card') && rail.contains(focused) && items[focused.dataset.mn];
      layout(o, scroll);
      const previous = visible, oldSlots = slotRects;
      visible = measure();
      const current = new Set(visible);
      for (const n of previous) {
        if (n.card && !current.has(n)) n.card.hidden = true;
        if (n.mark && !current.has(n)) n.mark.hidden = true;
        n.lines?.forEach((el, i) => { if (!n.rects[i]) el.hidden = true; });
      }
      const activeSlots = new Set(slotRects.map(r => r.slot));
      for (const { slot } of oldSlots) if (slot.add && (view.drawing || !activeSlots.has(slot))) slot.add.hidden = true;
      paintMarks();
      for (const n of visible) if (n.mark && n.mark !== n.badge) n.mark.hidden = true;
      paintCards();
      if (!margin && focusedCard?.badge) restore(focusedCard.badge);
      if (!pop.hidden) {
        const rects = preview?.rects.slice() || [];
        const from = draft ? slots.find(s => s.key === draft.key)?.add : preview?.badge;
        if (from?.isConnected && !from.hidden) rects.push(from.getBoundingClientRect());
        const anchor = rects.length ? bounds(rects) : null;
        const block = preview?.el?.closest('tr,p,li,section,article');
        placePopup(pop, view, sheet, anchor, block?.getBoundingClientRect(), !!draft, slotRects);
      }
      if (pendingFocus?.badge) {
        restore(pendingFocus.badge);
        pendingFocus = null;
      }
    }

    function hidePop(returnFocus = false) {
      clearTimers();
      if (draft?.busy) return;
      const previous = source;
      hot = preview = draft = source = over = null;
      pinned = false;
      pop.hidden = true;
      pop.replaceChildren();
      if (returnFocus) restore(previous);
      schedule();
    }
    function openPreview(n, el, fixed = false) {
      if (draft || view.drawing || n.state !== 'located' || !n.badge) return;
      clearTimers();
      hot = preview = n;
      source = el || n.badge;
      pinned = fixed;
      pop.replaceChildren();
      pop.hidden = false;
      pop.setAttribute('aria-label', '笔记预览');
      pop.dataset.tone = tone(n);
      const head = add(pop, 'div', 'head');
      heading(head, n);
      displayMenu(head);
      const pin = button(head, 'icon mn-pin', '钉住预览', () => {
        pinned = !pinned;
        updatePin();
        if (!pinned) leave();
      });
      function updatePin() {
        pin.setAttribute('aria-pressed', String(pinned));
        pin.title = pinned ? '取消钉住' : '钉住预览';
        pin.setAttribute('aria-label', pin.title);
      }
      icon(pin, 'pin');
      updatePin();
      icon(button(head, 'icon', '关闭预览', () => hidePop(true)), 'close');
      button(pop, 'preview', '编辑笔记', () => action(n, 'onEdit'), n.body).removeAttribute('aria-label');
      schedule();
    }

    function startDraft(slot) {
      if (view.drawing || !host.onCreateMargin) return;
      if (draft) return draft.input.focus();
      hidePop();
      source = slot.add;
      const target = { ...slot.target, fraction: slot.fraction };
      pop.dataset.tone = 'amber';
      pop.setAttribute('aria-label', '新建页边随记');
      pop.hidden = false;
      const form = add(pop, 'form', 'form');
      const head = add(form, 'div', 'head');
      add(head, 'strong', 'title', slot.label || '页边随记');
      displayMenu(head);
      const swatches = ['amber', 'clay'].map((color, i) => {
        const dot = button(head, 'swatch', i ? '暖朱红' : '暖杏', () => {
          pop.dataset.tone = color;
          for (const s of swatches) s.setAttribute('aria-pressed', String(s === dot));
          input.focus({ preventScroll: true });
        });
        dot.dataset.tone = color;
        dot.setAttribute('aria-pressed', String(!i));
        return dot;
      });
      const input = add(form, 'textarea', 'input');
      input.setAttribute('aria-label', '页边笔记内容');
      input.placeholder = '写下此处的想法…';
      const error = add(form, 'div', 'error');
      error.setAttribute('role', 'alert');
      const foot = add(form, 'div', 'foot');
      add(foot, 'small', 'hint', 'Ctrl / ⌘ + Enter 保存');
      const cancel = button(foot, 'cancel', '取消', () => hidePop(true), '取消');
      const save = add(foot, 'button', 'save', '保存');
      save.type = 'submit';
      const state = draft = { key: slot.key, input, busy: false, composing: false };
      input.addEventListener('compositionstart', () => { state.composing = true; });
      input.addEventListener('compositionend', () => { state.composing = false; });
      function validate() {
        const text = input.value;
        error.textContent = text.length > 4000 ? '最多 4000 个字符，请缩短后再保存。' :
          /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(text) ? '请移除不可见的控制字符。' : '';
        save.disabled = !text.trim() || !!error.textContent || state.busy;
        return !save.disabled;
      }
      input.oninput = () => { validate(); schedule(); };
      form.onsubmit = async e => {
        e.preventDefault();
        if (state.composing || !validate()) return;
        if (!slots.some(s => s.key === state.key && s.el.isConnected)) {
          error.textContent = '原位置已不可用，草稿已保留。';
          return;
        }
        state.busy = save.disabled = cancel.disabled = input.readOnly = true;
        try {
          if (await host.onCreateMargin(target, input.value, pop.dataset.tone) === false) throw Error();
          state.busy = false;
          if (!disposed) {
            hidePop(true);
            refresh();
          }
        } catch {
          state.busy = save.disabled = cancel.disabled = input.readOnly = false;
          error.textContent = '未保存，草稿已保留，请重试。';
          schedule();
        }
      };
      validate();
      input.focus({ preventScroll: true });
      schedule();
    }

    async function action(n, name) {
      if (draft || n.busy || !host[name]) return;
      n.busy = true;
      const focus = n.badge || recovery || drawerSource || layer;
      const rect = (preview === n ? pop : !drawer.hidden ? drawer :
        n.card && margin && n.cardVisible ? n.card : focus).getBoundingClientRect();
      if (name !== 'onDelete') {
        closeDrawer();
        hidePop();
      }
      try {
        if (await host[name](n.note, { focus, rect }) === false) throw Error();
        if (name === 'onDelete') refresh();
      } catch {
        if (!disposed) tell('操作未完成，请重试。');
      } finally {
        n.busy = false;
      }
    }
    function locate(n) {
      closeDrawer();
      hidePop();
      if (!n.el?.isConnected) return refresh();
      // 抽屉定位也会横向滚动宽表。只恢复原滚动容器，切换章节后不套用旧坐标。
      const offsets = [];
      for (let el = n.el.parentElement; el && el !== document.body; el = el.parentElement) {
        if (el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight) {
          offsets.push([el, el.scrollLeft, el.scrollTop]);
        }
      }
      const left = global.scrollX, top = global.scrollY;
      const dismiss = global.ZZReturnAnchor?.showLocal?.('原位', () => {
        if (disposed || !paper.contains(n.el)) return;
        pendingFocus = hot = null;
        for (const [el, x, y] of offsets) el.scrollTo({ left: x, top: y, behavior: 'instant' });
        global.scrollTo({ left, top, behavior: 'instant' });
        schedule();
      });
      if (dismiss) locationReturn = { target: n.el, dismiss };
      const folded = n.state === 'collapsed';
      n.el.scrollIntoView({ behavior: 'instant', block: 'center', inline: folded ? 'nearest' : 'center' });
      if (folded) return;
      const r = n.sources[0].getBoundingClientRect();
      const y = n.free ? r.top + r.height * n.note.target.fraction : mid(r);
      const scroll = host.getScrollRoot?.() || global;
      const root = scroll === document ? global : scroll;
      root.scrollBy?.({ top: y - mid(view), behavior: 'instant' });
      hot = pendingFocus = n;
      hideTimer = setTimeout(() => {
        pendingFocus = null;
        if (hot === n && !preview) { hot = null; schedule(); }
      }, 1900);
      schedule();
    }
    function renderList() {
      // 块内的自由笔记与词句批注按可见落点交错；离屏记录保持宿主的阅读顺序。
      const shown = new Set(visible);
      let index = 0;
      const ordered = items.map(n => shown.has(n) ? visible[index++] : n);
      const selected = recovering ? ordered.filter(n => n.state === 'unresolved') :
        group ? ordered.filter(n => group.has(n.note)) : ordered;
      title.textContent = (recovering ? '待定位旧笔记' : group ? '此处笔记' : '笔记与显示') + ' (' + selected.length + ')';
      rows.replaceChildren();
      if (group) button(rows, 'back', '返回笔记列表', () => { group = null; renderList(); }, '返回笔记列表');
      if (!selected.length) add(rows, 'p', 'empty', '暂无笔记');
      for (const n of selected) {
        const row = add(rows, 'div', 'row');
        row.dataset.state = n.state;
        if (n.state === 'collapsed') {
          add(row, 'span', 'pending', '待展开');
          if (n.el?.isConnected) {
            icon(button(row, 'icon mn-locate', '定位到所在章节', () => locate(n)), 'locate');
          }
          continue;
        }
        const entry = noteButton(row, 'entry', n);
        if (n.state === 'unresolved') {
          add(entry, 'span', 'pending', '待重新定位');
          if (host.onRelocate) icon(button(row, 'icon mn-relocate', '重新定位', () => action(n, 'onRelocate')), 'locate');
        } else {
          icon(button(row, 'icon mn-locate', '定位到原文', () => locate(n)), 'locate');
        }
        if (host.onDelete) {
          const del = button(row, 'icon mn-delete', '删除笔记', () => {
            if (!host.confirmDelete || del.dataset.confirm) return action(n, 'onDelete');
            del.dataset.confirm = '1';
            del.setAttribute('aria-label', '确认删除笔记');
            del.textContent = '确认删除';
            setTimeout(() => {
              if (!del.isConnected) return;
              delete del.dataset.confirm;
              del.setAttribute('aria-label', '删除笔记');
              del.replaceChildren();
              icon(del, 'delete');
            }, 5000);
          });
          icon(del, 'delete');
        }
      }
    }
    function openDrawer(notes, from = document.activeElement, missingOnly = false) {
      if (disposed) return;
      if (draft) return draft.input.focus({ preventScroll: true });
      hidePop();
      group = notes ? new Set(notes.map(n => n.note)) : null;
      drawerSource = from;
      recovering = missingOnly;
      drawer.hidden = false;
      recovery?.setAttribute('aria-expanded', String(recovering));
      renderList();
      exit.focus({ preventScroll: true });
      schedule();
    }
    function closeDrawer(returnFocus = false) {
      if (drawer.hidden) return;
      drawer.hidden = true;
      rows.replaceChildren();
      recovery?.setAttribute('aria-expanded', 'false');
      recovering = false;
      group = null;
      if (returnFocus) restore(drawerSource);
      drawerSource = null;
    }

    // 通过原文矩形命中悬浮，不在原文挂任何事件拦截层。
    const selected = () => {
      const s = global.getSelection();
      return s && !s.isCollapsed && (paper.contains(s.anchorNode) || paper.contains(s.focusNode));
    };
    function enter(n, el, keyboard) {
      if (restoring || draft || pinned || !drawer.hidden || !n || n.state !== 'located') return;
      clearTimeout(hideTimer);
      if (over === n && !keyboard) return;
      clearTimeout(showTimer);
      if (preview && preview !== n) hidePop();
      over = hot = n;
      schedule();
      if (el === n.card || (n.badge === el && n.group?.length > 1) || (margin && n.cardVisible)) return;
      showTimer = setTimeout(() => {
        if (hot === n && over === n && !dragging && !selected() && !draft && !pinned &&
            !view.drawing && n.badge?.isConnected) openPreview(n, el);
      }, keyboard ? 0 : 120);
    }
    function leave() {
      clearTimeout(showTimer);
      over = null;
      if (!hot || pinned || draft) return;
      clearTimeout(hideTimer);
      hideTimer = setTimeout(() => {
        if (!pinned && !draft && !pop.matches(':hover,:focus-within')) hidePop();
      }, 300);
    }
    function fromNode(el) {
      const node = el?.closest?.('[data-mn]');
      return node && stage.contains(node) ? node : null;
    }
    function point(e) {
      if (!view || !e.target.closest || e.pointerType === 'touch' || e.buttons || dragging || draft || !drawer.hidden) return;
      if (pop.contains(e.target)) { clearTimers(); return; }
      if (selected()) return;
      const x = e.clientX, y = e.clientY;
      const node = fromNode(e.target);
      const inPaper = paper.contains(e.target) && (!e.target.closest(controls) ||
        e.target.closest('[data-mcq-mark-target],[data-gj-mcq-mark]'));
      if (!view.drawing && host.onCreateMargin && !e.target.closest('.mn-plus')) {
        const edge = x >= sheet.right - 48 && x <= sheet.right + 24;
        const slot = edge && (inPaper || x >= sheet.right && !node && !e.target.closest(controls)) &&
          slotRects.filter(r => y >= r.shown.top && y <= r.shown.bottom)
            .sort((a, b) => a.box.height - b.box.height)[0]?.slot;
        const next = slot || null;
        if (plus !== next || next && next.pointerY !== y) {
          plus = next;
          if (plus) plus.pointerY = y;
          schedule();
        }
      }
      if (pinned || view.drawing) return;
      const n = node ? items[node.dataset.mn] : inPaper && visible.find(n =>
        n.rects.some(r => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom + 2));
      if (n) enter(n, node || n.badge, false);
      else if (over) leave();
    }
    listen(document, 'pointermove', point, { passive: true });
    listen(document, 'pointerover', point, { passive: true });
    listen(document, 'pointerout', e => {
      if (pop.contains(e.relatedTarget)) return clearTimers();
      if (fromNode(e.target) !== fromNode(e.relatedTarget) ||
          pop.contains(e.target) || (paper.contains(e.target) && !paper.contains(e.relatedTarget))) leave();
    });
    listen(document, 'focusin', e => {
      if (pop.contains(e.target)) return clearTimers();
      if (restoring || !view || view.drawing) return;
      const node = fromNode(e.target);
      const n = node ? items[node.dataset.mn] : visible.find(n => n.el === e.target);
      if (n) enter(n, node || e.target, true);
    });
    listen(document, 'focusout', e => {
      if ((fromNode(e.target) || pop.contains(e.target) || paper.contains(e.target)) &&
          !pop.contains(e.relatedTarget)) leave();
    });
    function pause() {
      if (plus) { plus = null; schedule(); }
      if (!draft && !pinned && hot) hidePop();
    }
    listen(document, 'pointerdown', e => {
      if (layer.contains(e.target)) return;
      if (!drawer.hidden) closeDrawer();
      dragging = paper.contains(e.target);
      if (dragging || !pinned) pause();
    }, { capture: true });
    for (const type of ['pointerup', 'pointercancel']) listen(document, type, () => { dragging = false; }, { capture: true });
    listen(document, 'selectionchange', () => { if (selected()) pause(); });
    listen(stage, 'contextmenu', e => {
      const anchor = e.target.closest('button');
      if (!anchor || view.drawing || draft) return;
      e.preventDefault();
      openDrawer(null, anchor);
    });
    listen(document, 'keydown', e => {
      if (e.isComposing || draft?.composing || e.defaultPrevented) return;
      if (e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey && e.code === 'KeyN' &&
          !e.repeat && !draft && !view?.drawing && !e.target.closest?.('input,textarea,select,[contenteditable=true]') &&
          !document.querySelector('dialog[open],.ta-pop.show')) {
        e.preventDefault();
        if (drawer.hidden) openDrawer();
        else closeDrawer(true);
      } else if (e.key === 'Escape') {
        if (!pop.hidden) hidePop(true);
        else if (!drawer.hidden) closeDrawer(true);
        else if (hot) hidePop();
        else return;
        e.preventDefault();
        e.stopPropagation();
      } else if (draft && e.target === draft.input && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        draft.input.form.requestSubmit();
      } else if (preview && e.key === 'Tab' && !e.shiftKey && e.target === source) {
        e.preventDefault();
        pop.querySelector('.mn-pin').focus();
      }
    }, { capture: true });
    listen(document, 'zz:draw-mode', () => { pause(); schedule(); });
    listen(global, 'beforeprint', () => { printing = true; movePaper(0); });
    listen(global, 'afterprint', () => { printing = false; schedule(); });
    listen(global, 'resize', schedule, { passive: true });
    listen(global, 'scroll', e => {
      if (e.target === global || !layer.contains(e.target)) schedule();
    }, { capture: true, passive: true });
    listen(global.visualViewport, 'scroll', schedule, { passive: true });
    listen(global.visualViewport, 'resize', schedule, { passive: true });
    listen(document.fonts, 'loadingdone', schedule);
    document.fonts?.ready.then(schedule);

    function destroy() {
      if (disposed) return;
      disposed = true;
      locationReturn?.dismiss();
      abort.abort();
      clearTimers();
      clearTimeout(noticeTimer);
      cancelAnimationFrame(frame);
      sizes?.disconnect();
      mutations.disconnect();
      shell.disconnect();
      observer?.disconnect();
      movePaper(0);
      layer.remove();
      mounts.delete(paper);
    }
    const api = Object.freeze({
      refresh, destroy, setMode, openDrawer: () => openDrawer(),
      get mode() { return mode; },
      get layout() { return margin ? 'margin' : 'badge'; },
    });
    mounts.set(paper, api);
    schedule();
    return api;
  }

  // UTF-16 槽内偏移由宿主校验。逐段创建 Range，绝不 splitText 或包裹原文。
  // 遇到闭卷挖空只返回折叠状态，提示、读屏标签和抽屉均不能带出答案。
  function fragments(root, start, end, blank) {
    const ranges = [];
    let pos = 0, masked = false;
    function visit(node) {
      if (pos >= end) return;
      if (node.nodeType === Node.TEXT_NODE) {
        const a = Math.max(0, start - pos), b = Math.min(node.length, end - pos);
        if (a < b) {
          const range = document.createRange();
          range.setStart(node, a);
          range.setEnd(node, b);
          ranges.push(range);
        }
        pos += node.length;
        return;
      }
      if (node.nodeType !== 1 || node.matches('[data-gj-ignore-offset],[data-mn-skip],button,input,textarea,svg,[data-ks-ui]')) return;
      if (node.hasAttribute('data-gj-nl-before')) pos++;
      const part = blank?.(node);
      if (part) {
        if (pos < end && pos + part.length > start) {
          if (part.masked) masked = true;
          else ranges.push(node);
        }
        pos += part.length;
        return;
      }
      for (const child of node.childNodes) visit(child);
    }
    if (root && Number.isInteger(start) && start >= 0 && end > start) visit(root);
    return { ranges: pos >= end && !masked ? ranges : [], masked };
  }

  // 各答题区沿用划词工具的同一 list/set 适配器。每次提交前重取列表、核对对象引用。
  function markNotes(slot, adapter, variant = 'mcq', scopeKey) {
    const notes = [];
    const { list, view } = adapter(slot);
    for (const [index, m] of list.entries()) {
      if (m?.kind !== 'note' || m.deleted || !m.note) continue;
      // 无引文的旧批注只能待定位，不能把修订后的同偏移文字伪装成原选区。
      const location = view ? view.projected[index] : m;
      const quote = location?.q || (typeof m.q === 'string' ? m.q : '');
      notes.push({
        body: m.note, color: m.noteColor, quote, slotEl: slot, variant, scopeKey,
        unresolved: !location, start: location?.start, end: location?.end,
        change(update) {
          if (!slot.isConnected) return false;
          const data = adapter(slot);
          const i = data.list.indexOf(m);
          if (i < 0) return false;
          const list = data.list.slice();
          if (!update) list.splice(i, 1);
          else {
            list[i] = { ...m, note: update.body, t: Date.now() };
            if (update.colorChanged) list[i].noteColor = update.color;
          }
          return data.set(list);
        },
      });
    }
    return notes;
  }

  // 保留旧表里的 ID、颜色、别名和未知字段。写入时只替换原数组中被选中的那个对象。
  function journalChange(getState, save, key, original, unitTitle = false) {
    return update => {
      const state = getState(), list = state.notes[key];
      const i = list?.indexOf(original) ?? -1;
      if (i < 0) return false;
      const next = list.slice();
      if (!update) next.splice(i, 1);
      else {
        const item = { ...original, updatedAt: Date.now() };
        if (Object.hasOwn(item, 'text')) item.text = update.body;
        if (Object.hasOwn(item, 'content') || !Object.hasOwn(item, 'text')) item.content = update.body;
        if (update.colorChanged) item.color = update.color;
        if (unitTitle && update.title && update.title !== (item.anchorText || item.quote)) {
          if (Object.hasOwn(item, 'anchorText')) item.anchorText = update.title;
          if (Object.hasOwn(item, 'quote') || !Object.hasOwn(item, 'anchorText')) item.quote = update.title;
        }
        next[i] = item;
      }
      if (next.length) state.notes[key] = next;
      else delete state.notes[key];
      if (save() === false) { state.notes[key] = list; return false; }
    };
  }

  // 模块保存本机副本后可选择立即上云。拒绝或超限时回滚本次修改，编辑器保留草稿。
  function mountStudy(host) {
    const { getState, save, sync, saveLocal } = host;
    const limit = host.maxBytes || 2 * 1024 * 1024 - 256;
    let api;
    async function changeMargin(original, update, target) {
      const st = getState(), old = st.marginNotes;
      const next = (old || []).slice();
      const i = original ? next.indexOf(original) : next.length;
      if (i < 0 || i >= ZZQuizState.MAX_MARGIN_NOTES) return false;
      const now = Math.max(Date.now(), (original?.updatedAt || 0) + 1);
      const record = original ? { ...original } : {
        v: 1, id: 'mn-' + (global.crypto.randomUUID?.() || now.toString(36) + '-' + Math.random().toString(36).slice(2)),
        target, createdAt: now,
      };
      record.updatedAt = now;
      if (!update) { record.deleted = true; record.body = ''; }
      else {
        record.body = update.body;
        if (!original || update.colorChanged) record.color = update.color;
      }
      if (!ZZQuizState.cleanMargins([record]).length) return false;
      next[i] = record;
      if (new Blob([JSON.stringify({ ...st, marginNotes: next })]).size > limit) return false;
      st.marginNotes = next;
      try {
        const result = save();
        if (result === false || result?.localError || result?.overHard) throw Error();
        if (sync && await sync() === false) throw Error();
      } catch {
        // 阅读进度可能在上传期间生成新的外层状态，按实际提交数组判断是否仍能回滚。
        const current = getState();
        if (current?.marginNotes === next) {
          if (old) current.marginNotes = old;
          else delete current.marginNotes;
          saveLocal?.();
          api.refresh();
        }
        return false;
      }
      api.refresh();
      return true;
    }
    function change(n, update) {
      if (!n.change) return changeMargin(n, update);
      const result = n.change(update);
      if (result !== false) api.refresh();
      return result;
    }
    api = mount({
      ...host, allowShift: true, confirmDelete: true,
      getScrollRoot: () => global,
      onCreateMargin: (target, body, color) => changeMargin(null, { body, color }, target),
      onDelete: n => change(n, null),
      onEdit(n, origin) {
        const free = !n.change;
        global.ZZTextAnnotator.open({
          variant: n.variant || 'lecture', value: n.body, color: n.color, limit: free ? 4000 : 2000,
          editableQuote: !!n.editableQuote, quote: n.quote, rect: origin.rect, focus: origin.focus,
          remove: () => change(n, null),
          save: (body, color, title, colorChanged) => change(n, { body, color, title, colorChanged }),
        });
      },
    });
    return api;
  }

  global.ZZMarginNotes = Object.freeze({ mount, mountStudy, fragments, markNotes, journalChange, originalSelection, addNoteChoice });
})(window);
