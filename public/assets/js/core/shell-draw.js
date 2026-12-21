/* Shared freehand drawing. Strokes retain the original gongji wire format. */
(function (global) {
  'use strict';
  const shell = global.ZZShell ||= {};
  const storageKey = 'zz.shell.draw.v1';
  const colors = { black: ['墨黑', '#1C1917'], blue: ['墨蓝', '#2563EB'], red: ['朱红', '#C24D3C'] };
  const widths = { thin: 2, medium: 3.5, thick: 6 };
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const layers = new Map(), undo = [], pending = new Map();
  let drawMode = false, tool = 'pen', color = 'black', width = 'medium';
  let toggle, bar, session, lastKey, armed, clearTimer, frame, blockedClick;
  let playback;
  const option = '.qz-opt,.mcq-opt,.gj-mcq-opt';
  // v1 uses the whole layer, v2 a named region with a pixel y. Only v3 is image-relative.
  const imageAnchor = /^img:(?:(?:images|explainImages):(?:0|[1-9]\d{0,2})|optionImages:[0-7])$/;
  const slots = {
    stem: '.qz-q-stem,.mcq-stem,.gj-mcq-stem',
    exp: '.qz-exp,.mcq-exp,.gj-mcq-exp,.ct-feedback',
    mat: '.qz-mat-body'
  };
  function optionKey(el) {
    return el.dataset.qzOpt || el.dataset.opt || el.dataset.gjMcqOpt?.split('|').pop() || el.querySelector('input')?.value;
  }

  function sanitizeStrokes(arr) {
    if (!Array.isArray(arr)) return [];
    var seenIds = new Set();
    var cleanList = [];
    for (var di = 0; di < arr.length && cleanList.length < 400; di++) {
      var stItem = arr[di];
      if (!stItem || typeof stItem !== 'object' || !Array.isArray(stItem.pts) || stItem.pts.length === 0) continue;
      var sid = (typeof stItem.id === 'string' && stItem.id.trim()) ? stItem.id.trim().slice(0, 80) : ('gj-d-' + di);
      if (seenIds.has(sid)) continue;
      const v2 = stItem.v === 2;
      const v3 = stItem.v === 3;
      if (stItem.v != null && !v2 && !v3 && stItem.v !== 1) continue;
      if (v2 && !/^(R|stem|exp|mat|[A-H])$/.test(stItem.anchor || 'R')) continue;
      if (v3 && (typeof stItem.anchor !== 'string' || !imageAnchor.test(stItem.anchor))) continue;
      var ptsClean = [];
      for (var pi = 0; pi < stItem.pts.length && ptsClean.length < 600; pi++) {
        var pt = stItem.pts[pi];
        if (!Array.isArray(pt) || pt.length < 2) continue;
        var px = Number(pt[0]);
        var py = Number(pt[1]);
        if (!isFinite(px) || !isFinite(py)) continue;
        if (v2 || v3) {
          // A line can extend beyond the image where it started. Do not crop its ends.
          if (Math.abs(px) <= 1000 && Math.abs(py) <= (v3 ? 1000 : 1e6)) ptsClean.push([px, py]);
          continue;
        }
        px = Math.round(Math.max(0, Math.min(1, px)) * 10000) / 10000;
        py = Math.round(Math.max(0, Math.min(1, py)) * 10000) / 10000;
        ptsClean.push([px, py]);
      }
      if (ptsClean.length === 0) continue;
      var colorStr = (typeof stItem.color === 'string' && /^(#[0-9a-fA-F]{3,8}|rgba?\([0-9.,\s]+\))$/.test(stItem.color.trim()))
        ? stItem.color.trim()
        : '#C24D3C';
      var wNum = Number(stItem.width);
      if (!isFinite(wNum)) wNum = 3.5;
      wNum = Math.round(Math.max(1, Math.min(32, wNum)) * 10) / 10;
      var aNum = Number(stItem.alpha);
      if (!isFinite(aNum)) aNum = 1;
      aNum = Math.round(Math.max(0.05, Math.min(1, aNum)) * 100) / 100;
      seenIds.add(sid);
      var cleanStroke = { id: sid, color: colorStr, width: wNum, alpha: aNum, pts: ptsClean };
      if (typeof stItem.t === 'number' && isFinite(stItem.t) && stItem.t > 0) cleanStroke.t = stItem.t;
      if (v2 || v3) {
        cleanStroke.v = stItem.v;
        cleanStroke.anchor = stItem.anchor || 'R';
        if (typeof stItem.group === 'string' && stItem.group.length <= 80) cleanStroke.group = stItem.group;
      }
      cleanList.push(cleanStroke);
    }
    return cleanList;
  }

  function readPages() {
    try {
      const pages = JSON.parse(localStorage.getItem(storageKey));
      if (pages && typeof pages === 'object' && !Array.isArray(pages)) return pages;
    } catch {}
    return {};
  }

  let owner = '';
  function pageKey(key) {
    return owner && !key.startsWith('/') ? owner + ':' + key : key;
  }

  function writePage(key, strokes) {
    const uid = pageKey(key);
    const pages = readPages();
    if (strokes.length) pages[uid] = strokes;
    else delete pages[uid];
    localStorage.setItem(storageKey, JSON.stringify(pages));
  }

  // Legacy keys are only mounted when they contain ink. A historical page
  // coordinate cannot safely be assigned to any one of its questions.
  const defaultHost = {
    id: 'default', save: writePage, clear: key => writePage(key, []),
    anchors(pages) {
      const result = [];
      const bank = document.body.dataset.bank;
      const root = document.querySelector('main');
      if (!root) return result;
      const legacy = (key, el) => {
        if (el && pages[key]?.length) result.push([key, el, true]);
      };
      if (!bank) {
        for (const el of root.querySelectorAll('.unit-card[data-unit-id]')) legacy(location.pathname + '#' + el.dataset.unitId, el);
        for (const el of root.querySelectorAll('[data-xh-block],[data-pk-key],[data-mcq-card]')) {
          result.push(['zhengzhi:' + (el.dataset.xhBlock || el.dataset.pkKey || el.dataset.mcqCard), el]);
        }
      } else {
        const page = root.querySelector('[data-shell-page]');
        const legacyKey = location.pathname + location.search +
          (page?.dataset.shellPage ? '#' + page.dataset.shellPage : location.hash);
        const legacyHost = root.querySelector('[data-shell-page]:not(.qz-session),.qz-session .qz-list') ||
          root.querySelector('#content,#contentRoot') || root;
        legacy(legacyKey, legacyHost);
        for (const el of root.querySelectorAll('article.qz-card[data-qz-qid],section.qz-mat[data-qz-mat],.qz-card[data-edit-card]')) {
          const row = el.closest('[data-review-key]')?.dataset.reviewKey;
          if (bank === 'cuoti' && !row) continue;
          const ctx = el.closest('[data-draw-context]')?.dataset.drawContext || 'practice';
          const source = el.dataset.drawSource || bank;
          const prefix = row ? bank + ':' + row : [bank, source, ctx].join(':');
          const id = el.dataset.qzMat ? 'mat:' + el.dataset.qzMat : row ? 'q' : 'q:' + el.dataset.qzQid;
          result.push([prefix + ':' + id, el]);
        }
      }
      return result;
    }
  };
  let host = defaultHost;

  function refresh() {
    const pages = host === defaultHost ? readPages() : null;
    const anchors = host.anchors(pages);
    // The last erasure removes a legacy key from storage. Its SVG must
    // remain reachable for Undo until the page is replaced.
    for (const l of layers.values()) {
      if (l.legacy && l.el.isConnected && l.svg.parentNode === l.el && !anchors.some(([k]) => k === l.key) &&
          (pending.has(l.key) || undo.some(a => a.key === l.key))) anchors.push([l.key, l.el, true]);
    }
    const next = new Map(anchors.map(([key, el]) => [key, el]));
    for (const [key, layer] of layers) {
      if (next.get(key) === layer.el && layer.svg.parentNode === layer.el) continue;
      if (playback?.layer === layer) playback.close();
      if (session?.layer === layer) cancel();
      observer?.unobserve(layer.el);
      layer.el.classList.remove('shell-draw-host', 'draw-legacy');
      layer.svg.remove();
      layers.delete(key);
    }
    for (const [key, el, legacy] of anchors) {
      if (!key || !el || layers.has(key)) continue;
      const svg = document.createElementNS(SVG_NS, 'svg');
      svg.classList.add('shell-draw-layer');
      svg.setAttribute('aria-hidden', 'true');
      svg.dataset.drawKey = key;
      el.classList.add('shell-draw-host');
      if (legacy) el.classList.add('draw-legacy');
      el.appendChild(svg);
      const strokes = pending.get(key) || sanitizeStrokes(pages ? pages[pageKey(key)] : host.load(key));
      const layer = { key, el, svg, strokes, legacy };
      layers.set(key, layer);
      observer?.observe(el);
      render(layer);
    }
    if (armed && !layers.has(armed)) disarm();
    for (let i = undo.length - 1; i >= 0; i--) if (!layers.has(undo[i].key)) undo.splice(i, 1);
    layout();
    update();
  }

  function registerHost(next) {
    setOn(false);
    cancel();
    undo.length = 0;
    pending.clear();
    lastKey = '';
    host = next;
    for (const layer of layers.values()) layer.svg.remove();
    refresh();
  }

  function targetLayer() {
    let best, min = Infinity;
    for (const layer of layers.values()) {
      if (!layer.strokes.length) continue;
      const r = layer.el.getBoundingClientRect();
      if (r.bottom < 56 || r.top >= innerHeight) continue;
      if (layer.key === lastKey) return layer;
      const dist = Math.abs((r.top + r.bottom) / 2 - innerHeight * .4);
      if (dist < min) { best = layer; min = dist; }
    }
    return best;
  }

  function save(key, strokes) {
    try {
      if (strokes.length > 400 ||
          (host === defaultHost && (strokes.length > 300 || new Blob([JSON.stringify(strokes)]).size > 200 * 1024))) throw Error('笔迹超限');
      if (strokes.length) host.save(key, strokes);
      else host.clear(key);
      pending.delete(key);
    } catch {
      pending.set(key, strokes);
    }
  }

  function commit(layer, strokes, remember = true) {
    if (remember) {
      undo.push({ key: layer.key, strokes: layer.strokes });
      if (undo.length > 80) undo.shift();
    }
    lastKey = layer.key;
    layer.strokes = strokes;
    save(layer.key, strokes);
    render(layer);
    update();
  }

  function pointToSegDistSq(px, py, ax, ay, bx, by) {
    var dx = bx - ax;
    var dy = by - ay;
    var lenSq = dx * dx + dy * dy;
    if (lenSq <= 1e-6) {
      var ex = px - ax;
      var ey = py - ay;
      return ex * ex + ey * ey;
    }
    var t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    var projX = ax + t * dx;
    var projY = ay + t * dy;
    var ddx = px - projX;
    var ddy = py - projY;
    return ddx * ddx + ddy * ddy;
  }

  function segmentsIntersect(a1x, a1y, a2x, a2y, b1x, b1y, b2x, b2y) {
    function orient(px, py, qx, qy, rx, ry) {
      return (qx - px) * (ry - py) - (qy - py) * (rx - px);
    }
    var o1 = orient(a1x, a1y, a2x, a2y, b1x, b1y);
    var o2 = orient(a1x, a1y, a2x, a2y, b2x, b2y);
    var o3 = orient(b1x, b1y, b2x, b2y, a1x, a1y);
    var o4 = orient(b1x, b1y, b2x, b2y, a2x, a2y);
    return ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0));
  }

  function segToSegDistSq(a1x, a1y, a2x, a2y, b1x, b1y, b2x, b2y) {
    if (segmentsIntersect(a1x, a1y, a2x, a2y, b1x, b1y, b2x, b2y)) return 0;
    var d1 = pointToSegDistSq(a1x, a1y, b1x, b1y, b2x, b2y);
    var d2 = pointToSegDistSq(a2x, a2y, b1x, b1y, b2x, b2y);
    var d3 = pointToSegDistSq(b1x, b1y, a1x, a1y, a2x, a2y);
    var d4 = pointToSegDistSq(b2x, b2y, a1x, a1y, a2x, a2y);
    return Math.min(d1, d2, d3, d4);
  }

  // Centered object-fit:contain may leave space inside the element, notably for options.
  function imageRect(img) {
    if (!img?.naturalWidth || !img.naturalHeight) return null;
    const r = img.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    const css = getComputedStyle(img);
    const left = parseFloat(css.borderLeftWidth) + parseFloat(css.paddingLeft);
    const top = parseFloat(css.borderTopWidth) + parseFloat(css.paddingTop);
    const w = r.width - left - parseFloat(css.borderRightWidth) - parseFloat(css.paddingRight);
    const h = r.height - top - parseFloat(css.borderBottomWidth) - parseFloat(css.paddingBottom);
    if (!(w > 0 && h > 0)) return null;
    const scale = Math.min(w / img.naturalWidth, h / img.naturalHeight);
    const width = css.objectFit === 'contain' ? img.naturalWidth * scale : w;
    const height = css.objectFit === 'contain' ? img.naturalHeight * scale : h;
    return { left: r.left + left + (w - width) / 2, top: r.top + top + (h - height) / 2, width, height };
  }

  function anchorRect(layer, anchor) {
    if (imageAnchor.test(anchor)) {
      // The owning question/material (including the review key) is already encoded by layer.key.
      return imageRect(layer.el.querySelector('img[data-draw-image="' + anchor + '"]'));
    }
    if (!anchor || anchor === 'R') return layer.svg.getBoundingClientRect();
    const el = slots[anchor] ? layer.el.querySelector(slots[anchor])
      : [...layer.el.querySelectorAll(option)].find(o => optionKey(o) === anchor);
    const r = (el?.closest('[data-tri-row]') || el)?.getBoundingClientRect();
    return r?.width && r.height ? r : null;
  }

  // Live and stored points both go through this path, including chunk boundaries.
  const round = n => Math.round(n * 1000) / 1000;
  const pair = (x, y) => round(x) + ' ' + round(y);
  // Allow for subpixel rounding of both vectors at the 55° boundary.
  const corner = Math.cos(55 * Math.PI / 180) + 1e-4;
  function curve(points, legacy) {
    const [x, y] = points[0];
    let d = 'M' + pair(x, y);
    for (let i = 1; i < points.length - 1; i++) {
      const [a, b] = points[i - 1], [cx, cy] = points[i], [nx, ny] = points[i + 1];
      const dot = (cx - a) * (nx - cx) + (cy - b) * (ny - cy);
      const lengths = Math.hypot(cx - a, cy - b) * Math.hypot(nx - cx, ny - cy);
      d += !legacy && dot <= corner * lengths + 1e-6
        ? ' L' + pair(cx, cy)
        : ' Q' + pair(cx, cy) + ' ' + pair((cx + nx) / 2, (cy + ny) / 2);
    }
    return d + ' L' + (points.length === 1 ? pair(x + .1, y) : pair(...points.at(-1)));
  }

  function pathFor(layer, st, base) {
    const r = anchorRect(layer, st.anchor);
    if (!r || !base.width) return;
    const pts = st.pts.map(([u, y]) => [r.left - base.left + u * r.width, r.top - base.top + (st.v === 2 ? y : y * r.height)]);
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('class', 'shell-draw-path' + (st.alpha < .99 ? ' is-hl-stroke' : ''));
    path.dataset.strokeId = st.group || st.id;
    path.setAttribute('d', curve(pts, st.v !== 2 && st.v !== 3));
    path.setAttribute('stroke', st.color);
    path.setAttribute('stroke-width', st.width);
    path.setAttribute('stroke-opacity', st.alpha);
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    path.setAttribute('fill', 'none');
    return path;
  }

  function render(layer) {
    if (!layer.strokes.length && !layer.svg.firstChild) return;
    const base = layer.svg.getBoundingClientRect();
    const groups = new Map();
    for (const st of layer.strokes) {
      const key = st.group || st.id;
      if (!groups.has(key)) groups.set(key, { ...st, pts: [] });
      groups.get(key).pts.push(...st.pts);
    }
    layer.svg.replaceChildren(...Array.from(groups.values(), st => pathFor(layer, st, base)).filter(Boolean));
  }

  // v1/v2 did not record the old column count or viewport. Replay the same
  // points in an inert copy. Never move a live answer, edit a stroke or save.
  function canReplay(layer) {
    return global.ZZMcqFormat && layer?.strokes.some(st => st.v !== 3) && layer.el.querySelector(option);
  }

  function replay() {
    const layer = targetLayer();
    if (playback || !canReplay(layer) || layer.el.closest('[inert]')) return;
    const dialog = document.createElement('dialog');
    dialog.className = 'mcq-ink-preview';
    dialog.setAttribute('aria-label', '笔迹回看');
    dialog.innerHTML = '<header><b>笔迹回看</b><label>原排布 <select>' +
      '<option value="2">两列</option><option value="4">四列</option><option value="1">单列</option>' +
      '</select></label><button type="button">关闭</button></header>' +
      '<p>选择书写时的排布。原屏宽和换行可能不同，回看不会改动笔迹。</p><div></div>';
    // Keep duplicate IDs and question selectors out of search, grading, TA and the drawing host.
    const root = dialog.lastElementChild.attachShadow({ mode: 'open' });
    const el = layer.el.cloneNode(true);
    el.inert = true;
    el.querySelectorAll('.shell-draw-layer').forEach(node => node.remove());
    const svg = layer.svg.cloneNode(false);
    svg.removeAttribute('data-draw-key');
    el.append(svg);
    el.style.width = layer.el.getBoundingClientRect().width + 'px';
    const copy = { el, svg, strokes: layer.strokes };
    const redraw = () => { if (dialog.open) render(copy); };
    const resize = global.ResizeObserver && new ResizeObserver(redraw);
    root.addEventListener('load', redraw, true);
    root.append(...Array.from(document.querySelectorAll('link[rel=stylesheet]'), link => link.cloneNode()), el);
    const columns = dialog.querySelector('select');
    columns.onchange = () => {
      for (const group of el.querySelectorAll('.gj-mcq-options,.mcq-options,.qz-opts')) {
        group.style.gridTemplateColumns = 'repeat(' + columns.value + ',minmax(0,1fr))';
      }
      redraw();
    };
    const close = () => {
      if (playback?.layer !== layer) return;
      playback = null;
      resize?.disconnect();
      dialog.close();
      dialog.remove();
    };
    playback = { layer, close };
    dialog.oncancel = dialog.querySelector('button').onclick = close;
    document.body.append(dialog);
    dialog.showModal();
    columns.onchange();
    resize?.observe(el);
  }

  function hit(path, a, b) {
    const r = 8 + Number(path.getAttribute('stroke-width')) / 2;
    const box = path.getBoundingClientRect();
    if (Math.max(a.x,b.x) < box.left-r || Math.min(a.x,b.x) > box.right+r ||
        Math.max(a.y,b.y) < box.top-r || Math.min(a.y,b.y) > box.bottom+r) return false;
    const svg = path.ownerSVGElement.getBoundingClientRect();
    const len = path.getTotalLength();
    let p = path.getPointAtLength(0);
    for (let i = 0; i < len; i += 2) {
      const q = path.getPointAtLength(Math.min(i + 2, len));
      if (segToSegDistSq(a.x, a.y, b.x, b.y, svg.x+p.x, svg.y+p.y, svg.x+q.x, svg.y+q.y) <= r*r) return true;
      p = q;
    }
    return false;
  }

  function erase(s, a, b) {
    for (const layer of s.eraseLayers) {
      for (const path of layer.svg.children) {
        if (!path.style.visibility && hit(path, a, b)) {
          path.style.visibility = 'hidden';
          if (!s.removed.has(layer)) s.removed.set(layer, new Set());
          s.removed.get(layer).add(path.dataset.strokeId);
        }
      }
    }
  }

  function clickable(el) {
    const target = el?.closest('label,button,a,[role=button],[role=checkbox],[data-gj-mcq-opt],.qz-hl,[data-qz-zoom]');
    return target?.matches(':disabled,[aria-disabled=true]') ? null : target;
  }

  function down(e) {
    blockedClick = null;
    if (!drawMode || session || e.button !== 0 || (e.isTrusted && !e.isPrimary) || e.target.closest('input:not([type=checkbox]),textarea,select,[contenteditable=true],.mcq-editor,.ta-note,.ta-pop,.qz-table-history')) return;
    const el = e.target.closest('.shell-draw-host');
    const key = el?.querySelector(':scope > .shell-draw-layer')?.dataset.drawKey;
    const layer = layers.get(key);
    if (!layer || (layer.legacy && tool !== 'eraser')) return;
    const img = e.target.closest('img[data-draw-image]');
    const box = imageRect(img);
    const onImage = box && imageAnchor.test(img.dataset.drawImage) &&
      e.clientX >= box.left && e.clientX <= box.left + box.width &&
      e.clientY >= box.top && e.clientY <= box.top + box.height;
    const opt = e.target.closest(option) || e.target.closest('[data-tri-row]')?.querySelector(option);
    const anchor = onImage ? img.dataset.drawImage
      : (opt && optionKey(opt)) || Object.keys(slots).find(k => e.target.closest(slots[k])) || 'R';
    const rect = onImage ? box : anchorRect(layer, anchor);
    if (!rect?.width) return;
    e.preventDefault();
    e.stopPropagation();
    disarm();
    const id = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
    const st = { v: onImage ? 3 : 2, id, anchor, color: colors[color][1], width: widths[width], alpha: 1, t: Date.now(), pts: [] };
    session = {
      pointer: e.pointerId, layer, rect, st, distance: 0, target: clickable(e.target),
      eraser: tool === 'eraser', removed: new Map(), eraseLayers: [layer]
    };
    for (const old of layers.values()) if (old.legacy && old !== layer && old.el.contains(el)) session.eraseLayers.push(old);
    if (e.isTrusted) el.setPointerCapture?.(e.pointerId);
    sample(session, e);
  }

  function sample(s, e) {
    const p = { x: e.clientX, y: e.clientY };
    const prev = s.last || p;
    const delta = Math.hypot(p.x - prev.x, p.y - prev.y);
    if (s.last && !delta) return;
    s.last = p;
    s.distance += delta;
    if (s.eraser) return erase(s, prev, p);
    const pts = s.st.pts;
    const u = Math.round((p.x - s.rect.left) / s.rect.width * 1e7) / 1e7;
    const y = p.y - s.rect.top;
    const pt = [u, s.st.v === 3 ? Math.round(y / s.rect.height * 1e7) / 1e7 : round(y)];
    if (pts.length > 1 && delta < .08) pts[pts.length - 1] = pt;
    else pts.push(pt);
  }

  function move(e) {
    const s = session;
    if (!s || e.pointerId !== s.pointer) return;
    for (const point of e.getCoalescedEvents?.() || []) sample(s, point);
    sample(s, e);
    if (s.eraser || s.distance < 5) return;
    const path = pathFor(s.layer, s.st, s.layer.svg.getBoundingClientRect());
    s.preview?.remove();
    if (path) s.layer.svg.append(path);
    s.preview = path;
  }

  function release() {
    const s = session;
    if (!s) return;
    session = null;
    blockedClick = { pointer: s.pointer, time: performance.now() };
    if (s.layer.el.hasPointerCapture?.(s.pointer)) s.layer.el.releasePointerCapture(s.pointer);
    s.preview?.remove();
    return s;
  }

  function cancel(e) {
    if (!session || (e && e.pointerId !== session.pointer)) return;
    const s = release();
    for (const layer of s.removed.keys()) render(layer);
  }

  function up(e) {
    if (!session || e.pointerId !== session.pointer) return;
    move(e);
    const s = release();
    if (s.eraser) {
      for (const [layer, ids] of s.removed) commit(layer, layer.strokes.filter(st => !ids.has(st.group || st.id)));
      return;
    }
    if (s.distance < 5) {
      const target = clickable(document.elementFromPoint(e.clientX, e.clientY));
      if (target && target === s.target && target.isConnected) target.click();
      return;
    }
    const strokes = s.layer.strokes.slice(), { pts, id } = s.st;
    for (let i = 0; i < pts.length; i += 600) {
      const chunk = { ...s.st, pts: pts.slice(i, i + 600) };
      if (pts.length > 600) { chunk.group = id; chunk.id = id + '-' + i; }
      strokes.push(chunk);
    }
    commit(s.layer, strokes);
  }

  function undoDrawAction() {
    disarm();
    const act = undo.pop();
    const layer = act ? layers.get(act.key) : targetLayer();
    if (!layer) return;
    const last = layer.strokes.at(-1);
    commit(layer, act ? act.strokes : layer.strokes.filter(st => (st.group || st.id) !== (last.group || last.id)), false);
  }

  function disarm() {
    armed = null;
    clearTimeout(clearTimer);
    const btn = bar?.querySelector('[data-clear]');
    if (btn) { btn.classList.remove('is-confirming'); btn.textContent = '清空'; }
  }

  function clearPage() {
    const layer = targetLayer();
    if (!layer) return disarm();
    if (armed === layer.key) {
      disarm();
      commit(layer, []);
      return;
    }
    const btn = bar.querySelector('[data-clear]');
    armed = layer.key;
    btn.classList.add('is-confirming');
    const label = layer.el.closest('[data-review-key]')?.dataset.reviewKey || layer.key;
    btn.textContent = '确认清空 ' + (layer.legacy ? '旧页' : label.split(':').pop()) + '？';
    clearTimeout(clearTimer);
    clearTimer = setTimeout(disarm, 5000);
  }

  function update() {
    if (!bar) return;
    toggle.setAttribute('aria-pressed', drawMode);
    bar.hidden = !drawMode;
    document.body.classList.toggle('shell-drawing', drawMode);
    document.body.classList.toggle('shell-erasing', drawMode && tool === 'eraser');
    if (!drawMode) return;
    const active = { tool, color: tool === 'pen' ? color : '', width };
    for (const el of bar.querySelectorAll('[data-draw]')) el.setAttribute('aria-pressed', active[el.dataset.draw] === el.value);
    const layer = targetLayer();
    bar.querySelector('[data-undo]').disabled = !undo.length && !layer;
    bar.querySelector('[data-clear]').disabled = !layer;
    bar.querySelector('[data-retry]').hidden = !pending.size;
    bar.querySelector('[data-replay]').hidden = !canReplay(layer);
    if (armed && layer?.key !== armed) disarm();
  }

  function layout() {
    if (!drawMode || !bar) return;
    let top = 56;
    for (const el of document.querySelectorAll('.gj-subbar,.qz-subbar,.qz-exam-bar')) {
      if (getComputedStyle(el).position === 'sticky') top += el.offsetHeight;
    }
    bar.style.setProperty('--pen-top', top + 12 + 'px');
  }

  function remeasure() {
    if (frame) return;
    frame = global.requestAnimationFrame?.(() => {
      frame = 0;
      layout();
      for (const layer of layers.values()) if (layer.strokes.length && session?.layer !== layer) render(layer);
    });
  }
  const observer = global.ResizeObserver && new ResizeObserver(remeasure);

  function setOn(on) {
    if (!on) playback?.close();
    if (!!on === drawMode) return;
    const view = document.querySelector('body > :is(main,.shell,.gj-shell)');
    const anchor = document.elementFromPoint?.(innerWidth * .55, innerHeight * .45)?.closest('.shell-draw-host,.gj-unit-card,.unit-card');
    const before = anchor?.getBoundingClientRect().top;
    if (on && view) view.style.setProperty('--draw-view-width', getComputedStyle(view).maxWidth);
    cancel();
    drawMode = !!on;
    disarm();
    host.onModeChange?.(drawMode);
    document.dispatchEvent(new CustomEvent('zz:draw-mode', { detail: { on: drawMode, hostId: host.id } }));
    refresh();
    if (anchor?.isConnected) global.scrollBy({ top: anchor.getBoundingClientRect().top - before, behavior: 'instant' });
    remeasure();
  }

  function select(kind, value) {
    if (kind === 'tool') tool = value === 'eraser' ? 'eraser' : 'pen';
    if (kind === 'color' && Object.hasOwn(colors, value)) { color = value; tool = 'pen'; }
    if (kind === 'width' && Object.hasOwn(widths, value)) { width = value; tool = 'pen'; }
    disarm();
    update();
  }

  function mount(topbar = document.querySelector('header.topbar')) {
    if (!topbar || toggle) return;
    shell.timer?.mount(topbar);
    const tools = topbar.querySelector('.topbar-tools') || topbar.appendChild(document.createElement('div'));
    tools.className = 'topbar-tools';
    toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'shell-draw-toggle';
    toggle.setAttribute('aria-label', '画笔');
    toggle.innerHTML = '<svg aria-hidden="true" viewBox="0 0 20 20"><path d="M3 13l10-10q2-2 4 0t0 4L7 17l-5 1zM12 5l3 3M3 13l4 4"/></svg><span>画笔</span>';
    toggle.onclick = draw.toggle;
    tools.append(toggle);
    bar = document.createElement('div');
    bar.className = 'shell-draw-bar';
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', '画笔涂鸦');
    bar.innerHTML = `
      ${Object.entries(colors).map(([key,[label,ink]]) => `<button type="button" data-draw="color" value="${key}"
        title="${label}" aria-label="${label}" style="--ink-color:${ink}"></button>`).join('')}
      ${Object.entries(widths).map(([key,size],i) => `<button type="button" data-draw="width" value="${key}" style="--size:${size}px">${'细中粗'[i]}</button>`).join('')}
      <button type="button" data-draw="tool" value="eraser">橡皮</button>
      <button type="button" data-undo title="撤销上一笔 (Ctrl+Z)">撤销</button>
      <button type="button" data-clear>清空</button>
      <button type="button" data-replay hidden title="按旧排布回看本题笔迹">回看</button>
      <button type="button" data-retry hidden title="超限或存储失败，撤销或精简后重试">未保存 重试</button>
      <button type="button" data-done>完成</button>`;
    topbar.after(bar);
    bar.onclick = e => { if (e.target.dataset.draw) select(e.target.dataset.draw, e.target.value); };
    bar.querySelector('[data-done]').onclick = () => setOn(false);
    bar.querySelector('[data-undo]').onclick = undoDrawAction;
    bar.querySelector('[data-clear]').onclick = clearPage;
    bar.querySelector('[data-replay]').onclick = replay;
    bar.querySelector('[data-retry]').onclick = () => {
      pending.forEach((strokes, key) => save(key, strokes));
      update();
    };
    document.addEventListener('keydown', e => {
      if (!drawMode || playback || e.target.closest?.('input,textarea,[contenteditable=true]')) return;
      if (e.key === 'Escape' && !document.body.classList.contains('clock-open')) setOn(false);
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        undoDrawAction();
      }
    });
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('pointermove', move, true);
    document.addEventListener('pointerup', up, true);
    document.addEventListener('pointercancel', cancel, true);
    document.addEventListener('lostpointercapture', cancel, true);
    document.addEventListener('click', e => {
      if (!e.isTrusted || !blockedClick || e.pointerId !== blockedClick.pointer || performance.now() - blockedClick.time > 500) return;
      blockedClick = null;
      e.preventDefault();
      e.stopImmediatePropagation();
    }, true);
    global.addEventListener('scroll', () => { if (drawMode) update(); }, { passive: true });
    global.addEventListener('resize', remeasure);
    global.addEventListener('pagehide', () => playback?.close());
    global.addEventListener('beforeunload', e => {
      if (pending.size) { e.preventDefault(); e.returnValue = true; }
    });
    document.fonts?.ready.then(remeasure);
    document.addEventListener('load', e => { if (e.target.tagName === 'IMG') remeasure(); }, true);
    const root = document.querySelector('main');
    if (root && global.MutationObserver) {
      new MutationObserver(records => {
        const changed = records.filter(r => !r.target.closest('.shell-draw-layer') &&
          [ ...r.addedNodes, ...r.removedNodes ].some(n => !n.classList?.contains('shell-draw-layer')));
        if (changed.length) refresh();
        if (changed.length || records.some(r => r.type === 'attributes' && !r.target.closest('.shell-draw-layer'))) remeasure();
      }).observe(root, { childList: true, subtree: true, attributeFilter: ['class','hidden','open'] });
    }
    for (const el of document.querySelectorAll('.gj-subbar,.qz-subbar')) observer?.observe(el);
    refresh();
  }
  const draw = shell.draw = {
    setUser(user) {
      const id = user?.id ? 'user:' + user.id : '';
      if (id === owner || host !== defaultHost) return;
      owner = id;
      registerHost(defaultHost);
    },
    mount, registerHost, unregisterHost(id) { if (host.id === id) registerHost(defaultHost); },
    isOn: () => drawMode, setOn, toggle: () => setOn(!drawMode),
    setTool: t => select('tool', t), setColor: c => select('color', c), setWidth: w => select('width', w),
    undo: undoDrawAction, clearPage, sanitizeStrokes, refresh, remeasure,
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => mount());
  else mount();
})(window);
