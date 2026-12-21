/**
 * 共享刷题核心 · 极简划过即高亮（零弹窗、零工具栏）
 * 依赖：window.ZZQuizState（可选，仅用于区间合并）。挂载到 window.ZZQuizHighlight。
 *
 * 交互（docs/EXPANSION-PLAN.md §4.1）：
 *   1. 在带 [data-qz-hl-slot][data-qz-hl-part] 的区域内划选文字 → mouseup 立即高亮（触屏为防抖 selectionchange）；
 *   2. 点击 <mark class="qz-hl"> → 立即移除该段高亮；
 *   3. 永不弹出任何浮层 / 工具条。
 *
 * 存储：state.hl[slotKey][part] = [ { s, e, q, rev } ]
 *   s/e   纯文本偏移（跳过 [data-qz-hl-skip] / <button> 等无关标签，<br> 计 1 个字符）
 *   q     原文片段（≤24 字），指纹漂移时用于 indexOf 回退
 *   rev   文本指纹（FNV-1a 前 8 位），渲染前校验，不符即回退，仍找不到则静默丢弃（宁丢不错位）
 *
 * 本文件同时提供渲染原语（esc / parseBold / locate / renderRichText），
 * 引擎用它在「**关键词**」加粗之上叠加划过高亮，二者按端点切分共存。
 */
(function (global) {
  'use strict';

  var HL_CLASS = 'qz-hl';
  var SLOT_ATTR = 'data-qz-hl-slot';
  var PART_ATTR = 'data-qz-hl-part';
  var SKIP_ATTR = 'data-qz-hl-skip';
  var DRAG_PX = 5;          // 指针位移超过此值视为拖选
  var DRAG_GUARD_MS = 200;  // 拖选松手后多久内的 click 不算「点一下」（click 紧跟 mouseup，留出余量即可）
  var TOUCH_GUARD_MS = 900; // 触屏后的模拟鼠标事件忽略窗口
  var TOUCH_SEL_GUARD_MS = 700; // 触屏选区建立后，合成 click 的忽略窗口（防止松手即作答）
  var SEL_DEBOUNCE_MS = 600; // 触屏：选区稳定这么久才高亮（留出用选择手柄微调的时间）

  function isObj(v) {
    return !!v && typeof v === 'object' && !Array.isArray(v);
  }

  // ---------- 纯函数：文本安全与区间 ----------

  /** HTML 转义（文本与双引号属性通用）。 */
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /** 文本指纹：FNV-1a 32 位，8 位十六进制。 */
  function fingerprint(text) {
    if (global.ZZMcqFormat) return global.ZZMcqFormat.revision(text || '');
    var s = typeof text === 'string' ? text : '';
    var h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return ('0000000' + (h >>> 0).toString(16)).slice(-8);
  }

  /**
   * 分离 `**关键词**`：返回 { text: 去掉标记后的纯文本, bold: [[s, e], …] }。
   * 未成对的 ** 原样保留为字面文本。
   */
  function parseBold(src) {
    const parsed = global.ZZMcqFormat?.parse(src);
    return parsed ? { text: parsed.plain, bold: mergeIntervals(parsed.boldRanges) } :
      { text: String(src || ''), bold: [] };
  }

  function normalizeRange(raw) {
    var s, e, q, rev;
    if (Array.isArray(raw)) { s = raw[0]; e = raw[1]; q = ''; rev = ''; }
    else if (isObj(raw)) { s = raw.s; e = raw.e; q = raw.q; rev = raw.rev; }
    else return null;
    if (typeof s !== 'number' || typeof e !== 'number' || !isFinite(s) || !isFinite(e)) return null;
    s = Math.floor(s); e = Math.floor(e);
    if (s < 0 || e <= s) return null;
    return { s: s, e: e, q: typeof q === 'string' ? q.slice(0, 24) : '', rev: typeof rev === 'string' ? rev.slice(0, 16) : '' };
  }

  /** 排序并合并相交区间（相邻不重叠的保持独立）；保留首个区间的 q/rev。 */
  function mergeIntervals(ranges) {
    var list = [];
    (Array.isArray(ranges) ? ranges : []).forEach(function (r) {
      var n = Array.isArray(r) ? { s: r[0], e: r[1], q: '', rev: '' } : normalizeRange(r);
      if (n && n.e > n.s) list.push(n);
    });
    if (list.length < 2) return list;
    list.sort(function (a, b) { return a.s - b.s || b.e - a.e; });
    var out = [list[0]];
    for (var i = 1; i < list.length; i++) {
      var cur = out[out.length - 1];
      var nx = list[i];
      if (nx.s < cur.e) {
        if (nx.e > cur.e) cur.e = nx.e;
      } else {
        out.push(nx);
      }
    }
    return out;
  }

  function nearestIndexOf(text, needle, hint) {
    if (!needle) return -1;
    var best = -1;
    var bestDist = Infinity;
    var from = 0;
    while (from <= text.length - needle.length) {
      var idx = text.indexOf(needle, from);
      if (idx < 0) break;
      var dist = Math.abs(idx - hint);
      if (dist < bestDist) { bestDist = dist; best = idx; }
      from = idx + 1;
    }
    return best;
  }

  /**
   * 把存储的区间校验/回退到当前文本上。
   * 指纹一致 → 直接使用；不一致 → 用 q 在原偏移附近 indexOf 回退；仍找不到 → 静默丢弃。
   * @returns {Array<{s:number,e:number}>} 已合并的有效区间
   */
  function locate(text, ranges) {
    var src = typeof text === 'string' ? text : '';
    var out = [];
    var fp = null;
    (Array.isArray(ranges) ? ranges : []).forEach(function (r) {
      var n = normalizeRange(r);
      if (!n) return;
      var s = n.s;
      var e = n.e;
      if (n.rev) {
        if (fp === null) fp = fingerprint(src);
        if (n.rev !== fp) {
          var idx = nearestIndexOf(src, n.q, n.s);
          if (idx < 0) return;
          s = idx;
          e = idx + n.q.length;
        }
      } else if (n.q && e > src.length) {
        var idx2 = nearestIndexOf(src, n.q, n.s);
        if (idx2 < 0) return;
        s = idx2;
        e = idx2 + n.q.length;
      }
      if (s < 0 || e > src.length || e <= s) return;
      out.push({ s: s, e: e, q: src.slice(s, e).slice(0, 24), rev: '' });
    });
    return mergeIntervals(out);
  }

  /**
   * 渲染富文本：先整体转义，再按端点切分叠加 <mark class="qz-hl"> 与 <strong class="qz-exp-kw">。
   * 任何输入都不会产生未转义的 HTML（无 XSS）。
   * @param {string} text  纯文本（** 标记已剥离）
   * @param {object} [opts] { ranges: 存储的区间（内部会 locate 校验）, bold: [[s,e],…], base: 偏移基数（data-qz-s/e = base + 段内偏移） }
   */
  function renderRichText(text, opts) {
    var src = typeof text === 'string' ? text : '';
    var o = opts || {};
    if (!src) return '';
    var base = typeof o.base === 'number' ? o.base : 0;
    var bold = mergeIntervals(o.bold || []).filter(function (b) { return b.s >= 0 && b.e <= src.length && b.e > b.s; });
    const hl = o.view ? mergeIntervals(o.view.highlights) : o.ranges ? locate(src, o.ranges) : [];
    var marks = hl.map(function (r) { return [r.s, r.e]; });
    const prefix = o.view ? global.ZZMcqFormat.titleLength(src) : 0;
    var cuts = [0, prefix, src.length];
    bold.forEach(function (b) { cuts.push(b.s, b.e); });
    marks.forEach(function (m) { cuts.push(m[0], m[1]); });
    cuts.sort(function (a, b) { return a - b; });

    var out = '';
    for (var i = 0; i < cuts.length - 1; i++) {
      var s = cuts[i];
      var e = cuts[i + 1];
      if (e <= s) continue;
      var seg = esc(src.slice(s, e)).replace(/\n/g, '<br>');
      var inHl = false;
      for (var h = 0; h < marks.length; h++) {
        if (marks[h][0] <= s && marks[h][1] >= e) { inHl = true; break; }
      }
      var inBold = false;
      for (var b2 = 0; b2 < bold.length; b2++) {
        if (bold[b2].s <= s && bold[b2].e >= e) { inBold = true; break; }
      }
      if (inHl) seg = '<mark class="' + HL_CLASS + '" data-qz-s="' + (s + base) + '" data-qz-e="' + (e + base) + '">' + seg + '</mark>';
      if (inBold) seg = '<strong class="qz-exp-kw">' + seg + '</strong>';
      out += e <= prefix ? '<span class="mcq-verbatim-title">' + seg + '</span>' : seg;
    }
    return out;
  }

  // ---------- 纯函数：state.hl 读写 ----------

  function readRanges(state, slotKey, part) {
    if (!isObj(state) || !isObj(state.hl)) return [];
    var slot = state.hl[slotKey];
    if (!isObj(slot) || !Array.isArray(slot[part])) return [];
    return slot[part];
  }

  function writeRanges(state, slotKey, part, list) {
    if (!isObj(state) || !isObj(state.hl) || slotKey === '__proto__' || part === '__proto__') return false;
    if (!list.length) {
      if (!isObj(state.hl[slotKey])) return false;
      delete state.hl[slotKey][part];
      if (!Object.keys(state.hl[slotKey]).length) delete state.hl[slotKey];
      return true;
    }
    if (!isObj(state.hl[slotKey])) state.hl[slotKey] = {};
    state.hl[slotKey][part] = list;
    return true;
  }

  /**
   * 合并一段新高亮 [s, e) 到 state.hl[slotKey][part]（相交自动合并）。
   * @returns {boolean} 是否写入（纯空白选区返回 false）
   */
  function addRange(state, slotKey, part, text, s, e) {
    var src = typeof text === 'string' ? text : '';
    if (!isObj(state) || !isObj(state.hl)) return false;
    if (typeof s !== 'number' || typeof e !== 'number' || !isFinite(s) || !isFinite(e)) return false;
    s = Math.max(0, Math.floor(s));
    e = Math.min(src.length, Math.floor(e));
    if (e <= s) return false;
    if (!src.slice(s, e).trim()) return false;
    var fp = fingerprint(src);
    const ranges = readRanges(state, slotKey, part);
    // Never combine offsets from an older edition with the current selection.
    const preserve = part === 'exp' || part === 'explain';
    const belongs = r => r?.rev === fp && r.s >= 0 && r.e > r.s && r.e <= src.length &&
      (!r.q || r.q === src.slice(r.s, r.e).slice(0, 24));
    const keep = preserve ? ranges.filter(r => !belongs(r)) : [];
    const current = preserve ? ranges.filter(belongs) : ranges;
    var merged = mergeIntervals(current.concat([{ s: s, e: e, q: '', rev: fp }]));
    merged.forEach(function (r) {
      r.q = src.slice(r.s, r.e).slice(0, 24);
      r.rev = fp;
    });
    return writeRanges(state, slotKey, part, keep.concat(merged));
  }

  /**
   * 移除包含 [s, e) 的那一整段连续高亮（点击高亮即消失）。
   * 一段高亮可能由多次划选合并、又被 **加粗** 切成多个 <mark>，按存储区间整体移除。
   */
  function removeRangeAt(state, slotKey, part, text, s, e, view) {
    var src = typeof text === 'string' ? text : '';
    if (!isObj(state) || !isObj(state.hl)) return false;
    if (typeof s !== 'number' || typeof e !== 'number' || e <= s) return false;
    var raw = readRanges(state, slotKey, part);
    if (view) {
      const hit = new Set(view.highlights.filter(r => r.s < e && r.e > s).map(r => r.record));
      return hit.size > 0 && writeRanges(state, slotKey, part, raw.filter(r => !hit.has(r)));
    }

    var target = null;
    locate(src, raw).forEach(function (r) {
      if (!target && r.s < e && r.e > s) target = r;
    });
    if (!target) return false;

    var next = raw.filter(function (r) {
      var n = locate(src, [r])[0];
      return !(n && n.s < target.e && n.e > target.s);
    });
    if (next.length === raw.length) return false;

    var fp = fingerprint(src);
    var merged = mergeIntervals(next);
    merged.forEach(function (r) {
      r.q = src.slice(r.s, r.e).slice(0, 24);
      r.rev = fp;
    });
    return writeRanges(state, slotKey, part, merged);
  }

  /** 丢弃 state 中已无法在 text 上定位的区间（题库修订后清理用）。返回是否改动。 */
  function pruneSlot(state, slotKey, part, text) {
    var cur = readRanges(state, slotKey, part);
    if (!cur.length) return false;
    var ok = locate(text, cur);
    if (ok.length === cur.length) return false;
    var src = typeof text === 'string' ? text : '';
    var fp = fingerprint(src);
    ok.forEach(function (r) { r.q = src.slice(r.s, r.e).slice(0, 24); r.rev = fp; });
    return writeRanges(state, slotKey, part, ok);
  }

  // ---------- DOM：偏移计算 ----------

  function isSkipped(el) {
    if (!el || el.nodeType !== 1) return false;
    var tag = el.nodeName;
    return tag === 'BUTTON' || tag === 'SCRIPT' || tag === 'STYLE' || tag === 'TEXTAREA' || tag === 'INPUT' || el.hasAttribute(SKIP_ATTR);
  }

  function slotOf(node) {
    var el = node && node.nodeType === 1 ? node : (node ? node.parentNode : null);
    while (el && el.nodeType === 1) {
      if (el.hasAttribute(SLOT_ATTR)) return el;
      el = el.parentNode;
    }
    return null;
  }

  function insideSkipped(node, slotEl) {
    var el = node && node.nodeType === 1 ? node : (node ? node.parentNode : null);
    while (el && el !== slotEl) {
      if (isSkipped(el)) return true;
      el = el.parentNode;
    }
    return false;
  }

  function walk(node, fn) {
    for (var c = node.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 3) {
        if (fn(c) === false) return false;
      } else if (c.nodeType === 1) {
        if (isSkipped(c)) continue;
        if (c.nodeName === 'BR') {
          if (fn(c) === false) return false;
          continue;
        }
        if (walk(c, fn) === false) return false;
      }
    }
    return true;
  }

  /** slot 的纯文本（与偏移空间严格一致）。 */
  function slotText(slotEl) {
    var out = '';
    if (!slotEl) return out;
    walk(slotEl, function (n) {
      out += n.nodeType === 3 ? n.nodeValue : '\n';
      return true;
    });
    return out;
  }

  function slotLength(slotEl) {
    var n = 0;
    walk(slotEl, function (node) {
      n += node.nodeType === 3 ? node.nodeValue.length : 1;
      return true;
    });
    return n;
  }

  /**
   * (node, offset) 在 slot 纯文本中的偏移。
   * 只依赖 Range.comparePoint 的文档序语义：端点是元素节点（跨标签选区、三击选中）或文本节点都准确；
   * 端点落在 slot 之外、或 slot 内不计入文本的标签（<button>、[data-qz-hl-skip]）里时，
   * 自然收敛为 slot 起点 / 终点 / 该标签起点处的偏移。
   */
  function offsetIn(slotEl, node, offset) {
    if (!slotEl || !node || typeof offset !== 'number') return -1;
    var doc = slotEl.ownerDocument;
    try {
      var end = doc.createRange();
      end.setStart(node, offset);
      end.collapse(true);
      var total = 0;
      walk(slotEl, function (n) {
        if (end.comparePoint(n, 0) >= 0) return false;   // 终点在该节点起点处或之前：之后的都不计
        if (n.nodeType === 3 && end.comparePoint(n, n.nodeValue.length) > 0) {
          // 终点落在这个文本节点内部：只计入终点之前的部分
          var part = doc.createRange();
          part.setStart(n, 0);
          part.setEnd(node, offset);
          total += part.toString().length;
          return false;
        }
        total += n.nodeType === 3 ? n.nodeValue.length : 1;
        return true;
      });
      return total;
    } catch (err) {
      return -1;
    }
  }

  // ---------- DOM：事件绑定 ----------

  var lastDragAt = 0;
  var lastTouchSelAt = 0;

  /** 最近一次指针交互是否为拖选 / 选区操作（引擎据此忽略「拖选松手」误触发的选项点击）。 */
  function wasDrag(withinMs) {
    var win = typeof withinMs === 'number' ? withinMs : DRAG_GUARD_MS;
    var now = Date.now();
    return now - lastDragAt < win || now - lastTouchSelAt < TOUCH_SEL_GUARD_MS;
  }

  /** 事件目标是否落在高亮 <mark> 内。 */
  function isMarkTarget(target) {
    return !!(target && target.closest && target.closest('mark.' + HL_CLASS));
  }

  /**
   * 在容器上启用划过即高亮 / 点击移除。
   * @param {Element} container
   * @param {object} opts
   *   getState () => state            当前 state（读写 state.hl）
   *   persist  () => void             state 改动后调用（保存 / 节流同步）
   *   rerender (slotEl, slotKey, part) => void  重渲染该 slot（引擎提供，保留 **加粗** 等富文本）
   */
  function attach(container, opts) {
    if (!container || container.__qzHl) return;
    var o = opts || {};
    var doc = container.ownerDocument || global.document;
    var downX = 0, downY = 0, moved = false, pointerDown = false;
    var lastTouchAt = 0, selTimer = null;

    function usingTouch() {
      return Date.now() - lastTouchAt < TOUCH_GUARD_MS;
    }

    function getState() {
      return typeof o.getState === 'function' ? o.getState() : o.state;
    }

    function persist() {
      if (typeof o.persist === 'function') o.persist();
    }

    function rerender(slotEl, key, part) {
      if (typeof o.rerender === 'function') {
        o.rerender(slotEl, key, part);
        return;
      }
      // 兜底：直接用 DOM 纯文本重绘（会丢失 **加粗** 等富文本，引擎正常情况下总会提供 rerender）
      var st = getState();
      slotEl.innerHTML = renderRichText(slotText(slotEl), { ranges: readRanges(st, key, part) });
    }

    function applySelection() {
      var sel = global.getSelection ? global.getSelection() : null;
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return false;
      var text = sel.toString();
      if (!text || !text.trim()) return false;
      var range = sel.getRangeAt(0);
      var aSlot = slotOf(range.startContainer);
      var bSlot = slotOf(range.endContainer);
      var slot = aSlot || bSlot;
      if (!slot) return false;

      // 只认「起点落在 slot 内」的选区：跨 slot 时截断到起始 slot；从 slot 外起拖一律忽略，
      // 否则从题号/选项字母拖进正文会把整段起点都高亮。
      if (!aSlot) return false;
      var start, end;
      if (bSlot === aSlot) {
        start = offsetIn(slot, range.startContainer, range.startOffset);
        end = offsetIn(slot, range.endContainer, range.endOffset);
      } else {
        start = offsetIn(slot, range.startContainer, range.startOffset);
        end = slotLength(slot);
      }
      if (start < 0 || end < 0) return false;
      if (end <= start) return false;

      var key = slot.getAttribute(SLOT_ATTR);
      var part = slot.getAttribute(PART_ATTR);
      if (!key || !part) return false;
      var st = getState();
      if (!addRange(st, key, part, slotText(slot), start, end)) return false;

      // 立即生效：清掉原生选区，重绘该 slot；不弹任何浮层
      try { sel.removeAllRanges(); } catch (err) { /* ignore */ }
      persist();
      rerender(slot, key, part);
      return true;
    }

    function selectionTouchesSlot() {
      var sel = global.getSelection ? global.getSelection() : null;
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return false;
      var range = sel.getRangeAt(0);
      return !!(slotOf(range.startContainer) || slotOf(range.endContainer));
    }

    function onMouseDown(e) {
      if (usingTouch() || e.button !== 0) return;
      pointerDown = true;
      moved = false;
      downX = e.clientX;
      downY = e.clientY;
    }

    function onMouseMove(e) {
      if (!pointerDown || usingTouch() || (e.buttons & 1) !== 1) return;
      var dx = e.clientX - downX;
      var dy = e.clientY - downY;
      if (dx * dx + dy * dy > DRAG_PX * DRAG_PX) moved = true;
    }

    // 捕获阶段先记「这是拖选」，再做高亮处理（处理时会清空选区）
    function onMouseUpCapture() {
      if (usingTouch()) return;
      pointerDown = false;
      if (moved || selectionTouchesSlot()) lastDragAt = Date.now();
    }

    function onMouseUp() {
      if (usingTouch()) return;
      applySelection();
    }

    function onClick(e) {
      if (wasDrag()) return;
      var t = e.target;
      if (!isMarkTarget(t)) return;
      var mark = t.closest('mark.' + HL_CLASS);
      var slot = slotOf(mark);
      if (!slot || !container.contains(slot)) return;
      var s = parseInt(mark.getAttribute('data-qz-s'), 10);
      var en = parseInt(mark.getAttribute('data-qz-e'), 10);
      if (isNaN(s) || isNaN(en) || en <= s) return;
      var key = slot.getAttribute(SLOT_ATTR);
      var part = slot.getAttribute(PART_ATTR);
      if (!removeRangeAt(getState(), key, part, slotText(slot), s, en, o.projection?.(key, part))) return;
      persist();
      rerender(slot, key, part);
    }

    // 触屏：选区在拖动过程中不断变化，等手指抬起后再收敛一次
    function scheduleApply() {
      if (!usingTouch()) return;
      if (selTimer) clearTimeout(selTimer);
      selTimer = setTimeout(function () {
        selTimer = null;
        if (pointerDown) return;
        applySelection();
      }, SEL_DEBOUNCE_MS);
    }

    function onTouchStart() {
      lastTouchAt = Date.now();
      pointerDown = true;
      if (selTimer) { clearTimeout(selTimer); selTimer = null; }
    }

    function onTouchEnd() {
      lastTouchAt = Date.now();
      pointerDown = false;
      if (selectionTouchesSlot()) lastTouchSelAt = lastTouchAt;
      scheduleApply();
    }

    function onSelectionChange() {
      scheduleApply();
    }

    container.addEventListener('mousedown', onMouseDown, true);
    container.addEventListener('mousemove', onMouseMove, true);
    container.addEventListener('mouseup', onMouseUpCapture, true);
    container.addEventListener('mouseup', onMouseUp, false);
    container.addEventListener('click', onClick, false);
    container.addEventListener('touchstart', onTouchStart, { passive: true });
    container.addEventListener('touchend', onTouchEnd, { passive: true });
    container.addEventListener('touchcancel', onTouchEnd, { passive: true });
    doc.addEventListener('selectionchange', onSelectionChange);

    container.__qzHl = {
      opts: o,
      detach: function () {
        if (selTimer) clearTimeout(selTimer);
        container.removeEventListener('mousedown', onMouseDown, true);
        container.removeEventListener('mousemove', onMouseMove, true);
        container.removeEventListener('mouseup', onMouseUpCapture, true);
        container.removeEventListener('mouseup', onMouseUp, false);
        container.removeEventListener('click', onClick, false);
        container.removeEventListener('touchstart', onTouchStart);
        container.removeEventListener('touchend', onTouchEnd);
        container.removeEventListener('touchcancel', onTouchEnd);
        doc.removeEventListener('selectionchange', onSelectionChange);
        delete container.__qzHl;
      }
    };
  }

  function detach(container) {
    if (container && container.__qzHl) container.__qzHl.detach();
  }

  /** 给 slot 元素打标记（引擎渲染时使用）。 */
  function slotAttrs(slotKey, part) {
    return ' data-qz-hl-slot="' + esc(slotKey) + '" data-qz-hl-part="' + esc(part) + '"';
  }

  global.ZZQuizHighlight = {
    HL_CLASS: HL_CLASS,
    SLOT_ATTR: SLOT_ATTR,
    PART_ATTR: PART_ATTR,
    SKIP_ATTR: SKIP_ATTR,
    esc: esc,
    fingerprint: fingerprint,
    parseBold: parseBold,
    mergeIntervals: mergeIntervals,
    locate: locate,
    renderRichText: renderRichText,
    readRanges: readRanges,
    writeRanges: writeRanges,
    addRange: addRange,
    removeRangeAt: removeRangeAt,
    pruneSlot: pruneSlot,
    slotAttrs: slotAttrs,
    slotText: slotText,
    slotLength: slotLength,
    offsetIn: offsetIn,
    wasDrag: wasDrag,
    isMarkTarget: isMarkTarget,
    attach: attach,
    detach: detach
  };
})(typeof window !== 'undefined' ? window : globalThis);
