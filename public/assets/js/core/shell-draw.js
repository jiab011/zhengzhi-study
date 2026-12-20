/* Shared freehand drawing. Strokes retain the original gongji wire format. */
(function (global) {
  'use strict';
  const shell = global.ZZShell ||= {};
  const storageKey = 'zz.shell.draw.v1';
  const layers = new Map();
  let drawToggleBtn, drawToolbarEl, drawClearUnitBtn, drawUndoBtn;
  let lastDrawnUnitId = '';
  var drawMode = false;
  var drawTool = 'pen';               // 'pen' | 'eraser'
  var drawColorId = 'red';            // 'red' | 'blue' | 'green' | 'amber'
  var drawWidthId = 'medium';         // 'thin' | 'medium' | 'thick'
  var drawUndoStack = [];             // [{ type, unitId, ... }]
  var drawClearConfirmArmed = false;
  var drawClearConfirmTimer = null;
  var drawSession = null;
  var SVG_NS = 'http://www.w3.org/2000/svg';
  var DRAW_COLORS = {
    red:   { id: 'red',   label: '朱砂红',   color: '#C24D3C', alpha: 1,    highlighter: false },
    blue:  { id: 'blue',  label: '墨蓝',     color: '#2563EB', alpha: 1,    highlighter: false },
    green: { id: 'green', label: '翡翠绿',   color: '#15803D', alpha: 1,    highlighter: false },
    amber: { id: 'amber', label: '暖金荧光', color: '#F59E0B', alpha: 0.36, highlighter: true  },
  };
  var DRAW_WIDTHS = {
    thin:   { normal: 2,   highlighter: 8  },
    medium: { normal: 3.5, highlighter: 12 },
    thick:  { normal: 6,   highlighter: 18 },
  };

  function sanitizeStrokes(arr) {
    if (!Array.isArray(arr)) return [];
    var seenIds = new Set();
    var cleanList = [];
    for (var di = 0; di < arr.length && cleanList.length < 400; di++) {
      var stItem = arr[di];
      if (!stItem || typeof stItem !== 'object' || !Array.isArray(stItem.pts) || stItem.pts.length === 0) continue;
      var sid = (typeof stItem.id === 'string' && stItem.id.trim()) ? stItem.id.trim().slice(0, 80) : ('gj-d-' + di);
      if (seenIds.has(sid)) continue;
      var ptsClean = [];
      for (var pi = 0; pi < stItem.pts.length && ptsClean.length < 600; pi++) {
        var pt = stItem.pts[pi];
        if (!Array.isArray(pt) || pt.length < 2) continue;
        var px = Number(pt[0]);
        var py = Number(pt[1]);
        if (!isFinite(px) || !isFinite(py)) continue;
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

  function writePage(uid, strokes) {
    const pages = readPages();
    if (strokes.length) pages[uid] = strokes;
    else delete pages[uid];
    try { localStorage.setItem(storageKey, JSON.stringify(pages)); } catch {}
  }

  // On long political theory pages keep coordinates relative to the individual unit.
  // Quiz sessions expose a stable page identifier even when the URL stays unchanged.
  const defaultHost = {
    id: 'default',
    anchor: () => document.querySelector('[data-shell-page]:not(.qz-session)') ||
      document.querySelector('.qz-session .qz-list') ||
      document.querySelector('#content, #contentRoot') || document.querySelector('main'),
    key: () => {
      const page = document.querySelector('[data-shell-page]')?.dataset.shellPage;
      return location.pathname + location.search + (page ? '#' + page : location.hash);
    },
    anchors() {
      const units = document.querySelectorAll('#contentRoot .unit-card[data-unit-id]');
      if (units.length) return Array.from(units, el => [location.pathname + '#' + el.dataset.unitId, el]);
      return [[this.key(), this.anchor()]];
    },
    load: uid => readPages()[uid],
    save: writePage,
    clear: uid => writePage(uid, [])
  };
  let host = defaultHost;
  const resizeObserver = global.ResizeObserver && new ResizeObserver(entries => {
    for (const { target } of entries) {
      const svg = target.querySelector(':scope > .shell-draw-layer');
      if (svg && svg !== drawSession?.svgEl) renderUnitDrawLayer(svg.dataset.drawKey, svg);
    }
  });

  function strokesFor(uid) {
    return layers.get(uid)?.strokes || [];
  }

  function commit(uid, strokes) {
    if (host === defaultHost) {
      // Keep newest strokes, accounting for UTF-8 bytes including array separators.
      let bytes = 2;
      let start = strokes.length;
      const encoder = new TextEncoder();
      while (start && strokes.length - start < 300) {
        bytes += encoder.encode(JSON.stringify(strokes[start - 1])).length + 1;
        if (bytes > 200 * 1024) break;
        start--;
      }
      strokes = strokes.slice(start);
    }
    if (strokes.length) host.save(uid, strokes);
    else host.clear(uid);
    const layer = layers.get(uid);
    if (layer) {
      layer.strokes = strokes;
      renderUnitDrawLayer(uid);
    }
    lastDrawnUnitId = uid;
    updateDrawToolbarUI();
  }

  function detach(uid, layer) {
    if (layer.svg === drawSession?.svgEl) cancelActiveDrawSession();
    resizeObserver?.unobserve(layer.el);
    layer.el.classList.remove('shell-draw-host');
    layer.svg.remove();
    layers.delete(uid);
  }

  // Custom hosts may expose several simultaneous anchors, e.g. expanded lecture units.
  function refresh() {
    const anchors = new Map(host.anchors ? host.anchors() : [[host.key(), host.anchor()]]);
    for (const [uid, layer] of layers) {
      if (anchors.get(uid) !== layer.el || layer.svg.parentNode !== layer.el) detach(uid, layer);
    }
    // Never undo or confirm a clear on a hidden sheet after changing views.
    drawUndoStack = drawUndoStack.filter(a => anchors.get(a.unitId));
    if (drawClearConfirmArmed && !anchors.get(drawClearConfirmArmed)) disarmDrawClearConfirm();
    let pages;
    for (const [uid, el] of anchors) {
      if (!uid || !el || layers.has(uid)) continue;
      const svg = document.createElementNS(SVG_NS, 'svg');
      svg.setAttribute('class', 'shell-draw-layer');
      svg.setAttribute('aria-hidden', 'true');
      svg.dataset.drawKey = uid;
      svg.addEventListener('pointerdown', onDrawPointerDown);
      el.classList.add('shell-draw-host');
      el.appendChild(svg);
      const raw = host === defaultHost ? (pages ||= readPages())[uid] : host.load(uid);
      layers.set(uid, { el, svg, strokes: sanitizeStrokes(raw) });
      renderUnitDrawLayer(uid, svg);
      resizeObserver?.observe(el);
    }
    updateDrawToolbarUI();
  }

  function registerHost(next) {
    setOn(false);
    layers.forEach((layer, uid) => detach(uid, layer));
    drawUndoStack = [];
    lastDrawnUnitId = '';
    host = next;
    refresh();
  }

  function resolveTargetDrawUnitId() {
    if (host !== defaultHost) return host.key();
    if (layers.size === 1) return layers.keys().next().value;
    let target = '';
    let best = Infinity;
    for (const [uid, layer] of layers) {
      if (!layer.strokes.length) continue;
      const rect = layer.el.getBoundingClientRect();
      if (rect.bottom <= 0 || rect.top >= innerHeight) continue;
      if (uid === lastDrawnUnitId) return uid;
      const distance = Math.abs((rect.top + rect.bottom) / 2 - innerHeight * 0.4);
      if (distance < best) { best = distance; target = uid; }
    }
    return target;
  }

  function round4(n) {
    return Math.round(n * 10000) / 10000;
  }

  function r1(n) {
    return Math.round(n * 10) / 10;
  }

  function clamp01(n) {
    return n < 0 ? 0 : (n > 1 ? 1 : n);
  }

  function getActiveDrawStyle() {
    var preset = DRAW_COLORS[drawColorId] || DRAW_COLORS.red;
    var wPreset = DRAW_WIDTHS[drawWidthId] || DRAW_WIDTHS.medium;
    return {
      color: preset.color,
      width: preset.highlighter ? wPreset.highlighter : wPreset.normal,
      alpha: preset.alpha,
      highlighter: !!preset.highlighter,
    };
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

  function simplifyPointsPx(pts, epsilon) {
    if (!Array.isArray(pts) || pts.length <= 2) return pts ? pts.slice() : [];
    var epsSq = epsilon * epsilon;
    function rdp(list, startIdx, endIdx, out) {
      var maxDistSq = -1;
      var maxIdx = -1;
      var ax = list[startIdx][0];
      var ay = list[startIdx][1];
      var bx = list[endIdx][0];
      var by = list[endIdx][1];
      for (var i = startIdx + 1; i < endIdx; i++) {
        var dSq = pointToSegDistSq(list[i][0], list[i][1], ax, ay, bx, by);
        if (dSq > maxDistSq) {
          maxDistSq = dSq;
          maxIdx = i;
        }
      }
      if (maxDistSq > epsSq && maxIdx !== -1) {
        rdp(list, startIdx, maxIdx, out);
        rdp(list, maxIdx, endIdx, out);
      } else {
        out.push(list[endIdx]);
      }
    }
    var simplified = [pts[0]];
    rdp(pts, 0, pts.length - 1, simplified);
    if (simplified.length > 500) {
      var resampled = [];
      var step = (simplified.length - 1) / 499;
      for (var k = 0; k < 499; k++) resampled.push(simplified[Math.round(k * step)]);
      resampled.push(simplified[simplified.length - 1]);
      return resampled;
    }
    return simplified;
  }

  function buildSmoothSvgPath(normPts, w, h) {
    if (!Array.isArray(normPts) || normPts.length === 0) return '';
    var len = normPts.length;
    var p0x = normPts[0][0] * w;
    var p0y = normPts[0][1] * h;
    if (len === 1) {
      return 'M' + r1(p0x) + ' ' + r1(p0y) + ' L' + r1(p0x + 0.1) + ' ' + r1(p0y);
    }
    if (len === 2) {
      return 'M' + r1(p0x) + ' ' + r1(p0y) + ' L' + r1(normPts[1][0] * w) + ' ' + r1(normPts[1][1] * h);
    }
    var parts = ['M' + r1(p0x) + ' ' + r1(p0y)];
    for (var i = 1; i < len - 1; i++) {
      var cx = normPts[i][0] * w;
      var cy = normPts[i][1] * h;
      var nx = normPts[i + 1][0] * w;
      var ny = normPts[i + 1][1] * h;
      var mx = (cx + nx) * 0.5;
      var my = (cy + ny) * 0.5;
      parts.push('Q' + r1(cx) + ' ' + r1(cy) + ' ' + r1(mx) + ' ' + r1(my));
    }
    var last = normPts[len - 1];
    parts.push('L' + r1(last[0] * w) + ' ' + r1(last[1] * h));
    return parts.join(' ');
  }

  function strokeHitsEraser(stroke, ax, ay, bx, by, w, h) {
    if (!stroke || !Array.isArray(stroke.pts) || stroke.pts.length === 0) return false;
    var hitRadius = Math.max(12, (Number(stroke.width) || 3.5) * 0.5 + 8);
    var rSq = hitRadius * hitRadius;
    var pts = stroke.pts;
    if (pts.length === 1) {
      return pointToSegDistSq(pts[0][0] * w, pts[0][1] * h, ax, ay, bx, by) <= rSq;
    }
    for (var i = 0; i < pts.length - 1; i++) {
      var p0x = pts[i][0] * w;
      var p0y = pts[i][1] * h;
      var p1x = pts[i + 1][0] * w;
      var p1y = pts[i + 1][1] * h;
      if (segToSegDistSq(p0x, p0y, p1x, p1y, ax, ay, bx, by) <= rSq) {
        return true;
      }
    }
    return false;
  }

  function getLayerDimensions(svgEl) {
    var rect = svgEl && svgEl.getBoundingClientRect ? svgEl.getBoundingClientRect() : null;
    var parent = svgEl ? svgEl.parentElement : null;
    var w = (rect && rect.width > 0) ? rect.width : (parent && parent.clientWidth > 0 ? parent.clientWidth : 800);
    var h = (rect && rect.height > 0) ? rect.height : (parent && parent.clientHeight > 0 ? parent.clientHeight : 600);
    return { w: Math.max(1, w), h: Math.max(1, h), left: rect ? rect.left : 0, top: rect ? rect.top : 0 };
  }

  function createStrokePathEl(stroke, w, h) {
    var path = document.createElementNS(SVG_NS, 'path');
    var alpha = typeof stroke.alpha === 'number' ? stroke.alpha : 1;
    path.setAttribute('class', 'shell-draw-path' + (alpha < 0.99 ? ' is-hl-stroke' : ''));
    path.setAttribute('data-stroke-id', stroke.id);
    path.setAttribute('d', buildSmoothSvgPath(stroke.pts, w, h));
    path.setAttribute('stroke', stroke.color || '#C24D3C');
    path.setAttribute('stroke-width', String(stroke.width || 3.5));
    path.setAttribute('stroke-opacity', String(alpha));
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    return path;
  }

  function renderUnitDrawLayer(unitId, svgEl) {
    var targetSvg = svgEl || layers.get(unitId)?.svg;
    if (!targetSvg) return;
    var dims = getLayerDimensions(targetSvg);
    targetSvg.setAttribute('viewBox', '0 0 ' + r1(dims.w) + ' ' + r1(dims.h));
    while (targetSvg.firstChild) targetSvg.removeChild(targetSvg.firstChild);
    var strokes = strokesFor(unitId);
    for (var i = 0; i < strokes.length; i++) {
      targetSvg.appendChild(createStrokePathEl(strokes[i], dims.w, dims.h));
    }
  }

  function disarmDrawClearConfirm() {
    drawClearConfirmArmed = false;
    clearTimeout(drawClearConfirmTimer);
    drawClearConfirmTimer = null;
    if (drawClearUnitBtn) {
      drawClearUnitBtn.classList.remove('is-confirming');
      drawClearUnitBtn.textContent = '清空当前涂鸦';
    }
  }

  function pushDrawUndo(action) {
    drawUndoStack.push(action);
    if (drawUndoStack.length > 80) drawUndoStack.shift();
  }

  function cancelActiveDrawSession() {
    if (!drawSession) return;
    var s = drawSession;
    drawSession = null;
    if (s.svgEl) {
      s.svgEl.removeEventListener('pointermove', onDrawPointerMove);
      s.svgEl.removeEventListener('pointerup', onDrawPointerUp);
      s.svgEl.removeEventListener('pointercancel', onDrawPointerUp);
      if (s.pointerId != null && s.svgEl.releasePointerCapture) {
        try { s.svgEl.releasePointerCapture(s.pointerId); } catch (e) {}
      }
    }
    if (s.pathEl && s.pathEl.parentNode) s.pathEl.parentNode.removeChild(s.pathEl);
  }

  function eraseAtSegment(sess, ax, ay, bx, by) {
    var list = sess.remaining;
    if (!list || list.length === 0) return;
    for (var i = list.length - 1; i >= 0; i--) {
      if (strokeHitsEraser(list[i], ax, ay, bx, by, sess.w, sess.h)) {
        var removed = list.splice(i, 1)[0];
        sess.erasedEntries.push({ index: i, stroke: removed });
        var pEl = sess.svgEl.querySelector('[data-stroke-id="' + CSS.escape(removed.id) + '"]');
        if (pEl && pEl.parentNode) pEl.parentNode.removeChild(pEl);
      }
    }
  }

  function getLocalDrawCoords(e, sess) {
    var rect = sess.svgEl && sess.svgEl.getBoundingClientRect ? sess.svgEl.getBoundingClientRect() : null;
    var left = rect ? rect.left : sess.left;
    var top = rect ? rect.top : sess.top;
    var px = Math.max(0, Math.min(sess.w, (e.clientX || 0) - left));
    var py = Math.max(0, Math.min(sess.h, (e.clientY || 0) - top));
    return [px, py];
  }

  function onDrawPointerDown(e) {
    if (!drawMode) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    var svgEl = e.currentTarget;
    if (!svgEl) return;
    var unitId = svgEl.dataset.drawKey;
    if (!unitId) return;

    e.preventDefault();
    disarmDrawClearConfirm();
    if (drawSession) return;

    var dims = getLayerDimensions(svgEl);
    svgEl.setAttribute('viewBox', '0 0 ' + r1(dims.w) + ' ' + r1(dims.h));
    var px = Math.max(0, Math.min(dims.w, (e.clientX || 0) - dims.left));
    var py = Math.max(0, Math.min(dims.h, (e.clientY || 0) - dims.top));
    var pointerId = typeof e.pointerId === 'number' ? e.pointerId : null;

    if (pointerId != null && svgEl.setPointerCapture) {
      try { svgEl.setPointerCapture(pointerId); } catch (err) {}
    }

    if (drawTool === 'eraser') {
      drawSession = {
        mode: 'eraser',
        pointerId: pointerId,
        unitId: unitId,
        svgEl: svgEl,
        w: dims.w,
        h: dims.h,
        left: dims.left,
        top: dims.top,
        lastPx: [px, py],
        remaining: strokesFor(unitId).slice(),
        erasedEntries: [],
      };
      eraseAtSegment(drawSession, px, py, px, py);
    } else {
      var style = getActiveDrawStyle();
      var nx = round4(clamp01(px / dims.w));
      var ny = round4(clamp01(py / dims.h));
      var stroke = {
        id: 'gj-d-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
        color: style.color,
        width: style.width,
        alpha: style.alpha,
        pts: [[nx, ny]],
        t: Date.now(),
      };
      var pathEl = createStrokePathEl(stroke, dims.w, dims.h);
      svgEl.appendChild(pathEl);
      drawSession = {
        mode: 'pen',
        pointerId: pointerId,
        unitId: unitId,
        svgEl: svgEl,
        w: dims.w,
        h: dims.h,
        left: dims.left,
        top: dims.top,
        stroke: stroke,
        rawPxPts: [[px, py]],
        pathEl: pathEl,
      };
    }

    svgEl.addEventListener('pointermove', onDrawPointerMove);
    svgEl.addEventListener('pointerup', onDrawPointerUp);
    svgEl.addEventListener('pointercancel', onDrawPointerUp);
  }

  function onDrawPointerMove(e) {
    if (!drawSession) return;
    if (e.currentTarget === window && drawSession.svgEl && e.target && drawSession.svgEl.contains(e.target)) return;
    if (drawSession.pointerId != null && typeof e.pointerId === 'number' && e.pointerId !== drawSession.pointerId) return;
    e.preventDefault();
    var pt = getLocalDrawCoords(e, drawSession);
    var px = pt[0];
    var py = pt[1];

    if (drawSession.mode === 'eraser') {
      eraseAtSegment(drawSession, drawSession.lastPx[0], drawSession.lastPx[1], px, py);
      drawSession.lastPx = [px, py];
      return;
    }

    var rawPts = drawSession.rawPxPts;
    var prev = rawPts[rawPts.length - 1];
    var dx = px - prev[0];
    var dy = py - prev[1];
    if (dx * dx + dy * dy < 3.24) return; // < 1.8px jitter filter
    rawPts.push([px, py]);
    drawSession.stroke.pts.push([
      round4(clamp01(px / drawSession.w)),
      round4(clamp01(py / drawSession.h)),
    ]);
    if (drawSession.pathEl) {
      drawSession.pathEl.setAttribute('d', buildSmoothSvgPath(drawSession.stroke.pts, drawSession.w, drawSession.h));
    }
  }

  function onDrawPointerUp(e) {
    if (!drawSession) return;
    if (drawSession.pointerId != null && typeof e.pointerId === 'number' && e.pointerId !== drawSession.pointerId) return;
    var sess = drawSession;
    drawSession = null;

    if (sess.svgEl) {
      sess.svgEl.removeEventListener('pointermove', onDrawPointerMove);
      sess.svgEl.removeEventListener('pointerup', onDrawPointerUp);
      sess.svgEl.removeEventListener('pointercancel', onDrawPointerUp);
      if (sess.pointerId != null && sess.svgEl.releasePointerCapture) {
        try { sess.svgEl.releasePointerCapture(sess.pointerId); } catch (err) {}
      }
    }

    if (sess.mode === 'eraser') {
      if (sess.erasedEntries.length > 0) {
        pushDrawUndo({ type: 'erase', unitId: sess.unitId, entries: sess.erasedEntries });
        commit(sess.unitId, sess.remaining);
      }
      return;
    }

    var simplifiedPx = simplifyPointsPx(sess.rawPxPts, 1.5);
    var normPts = simplifiedPx.map(function (p) {
      return [round4(clamp01(p[0] / sess.w)), round4(clamp01(p[1] / sess.h))];
    });
    if (normPts.length === 0) {
      if (sess.pathEl && sess.pathEl.parentNode) sess.pathEl.parentNode.removeChild(sess.pathEl);
      return;
    }
    sess.stroke.pts = normPts;
    const strokes = strokesFor(sess.unitId).slice(-399);
    strokes.push(sess.stroke);
    pushDrawUndo({ type: 'add', unitId: sess.unitId, stroke: sess.stroke });
    commit(sess.unitId, strokes);
  }

  function undoDrawAction() {
    disarmDrawClearConfirm();
    const act = drawUndoStack.pop();
    const uid = act ? act.unitId : resolveTargetDrawUnitId();
    if (!uid) return;
    const strokes = layers.has(uid) ? strokesFor(uid).slice() : sanitizeStrokes(host.load(uid));
    if (!act) {
      if (!strokes.length) return;
      strokes.pop();
    } else if (act.type === 'add') {
      const index = strokes.findIndex(s => s.id === act.stroke.id);
      if (index !== -1) strokes.splice(index, 1);
    } else if (act.type === 'erase') {
      for (const entry of act.entries.slice().sort((a, b) => a.index - b.index)) {
        strokes.splice(entry.index, 0, entry.stroke);
      }
    } else if (act.type === 'clear') {
      strokes.push(...act.strokes);
    }
    commit(uid, strokes);
  }

  function clearPage() {
    const uid = resolveTargetDrawUnitId();
    const strokes = strokesFor(uid);
    if (!strokes.length) return disarmDrawClearConfirm();
    if (drawClearConfirmArmed !== uid) {
      disarmDrawClearConfirm();
      drawClearConfirmArmed = uid;
      drawClearUnitBtn.classList.add('is-confirming');
      drawClearUnitBtn.textContent = '确认清空？';
      drawClearConfirmTimer = setTimeout(disarmDrawClearConfirm, 4000);
      return;
    }
    disarmDrawClearConfirm();
    pushDrawUndo({ type: 'clear', unitId: uid, strokes: strokes.slice() });
    commit(uid, []);
  }

  function updateDrawToolbarUI() {
    if (!drawToolbarEl) return;
    drawToggleBtn.setAttribute('aria-pressed', String(drawMode));
    drawToolbarEl.hidden = !drawMode;
    document.body.classList.toggle('shell-drawing', drawMode);
    document.body.classList.toggle('shell-erasing', drawMode && drawTool === 'eraser');
    if (!drawMode) return;
    const active = { tool: drawTool, color: drawColorId, width: drawWidthId };
    for (const el of drawToolbarEl.querySelectorAll('[data-draw]')) {
      el.setAttribute('aria-pressed', String(active[el.dataset.draw] === el.value));
    }
    const hasInk = !!strokesFor(resolveTargetDrawUnitId()).length;
    drawUndoBtn.disabled = !drawUndoStack.length && !hasInk;
    drawClearUnitBtn.disabled = !hasInk;
  }

  function onKeyDown(e) {
    if (e.key === 'Escape') return setOn(false);
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'z') return;
    if (e.target.isContentEditable || e.target.matches?.('input, textarea')) return;
    e.preventDefault();
    undoDrawAction();
  }

  function setOn(on) {
    if (drawMode === !!on) return;
    drawMode = !!on;
    disarmDrawClearConfirm();
    if (drawMode) {
      document.addEventListener('keydown', onKeyDown);
      global.addEventListener('scroll', updateDrawToolbarUI, { passive: true });
    } else {
      document.removeEventListener('keydown', onKeyDown);
      global.removeEventListener('scroll', updateDrawToolbarUI);
      if (drawSession) {
        const uid = drawSession.unitId;
        cancelActiveDrawSession();
        renderUnitDrawLayer(uid);
      }
    }
    host.onModeChange?.(drawMode);
    document.dispatchEvent(new CustomEvent('zz:draw-mode', { detail: { on: drawMode, hostId: host.id } }));
    refresh();
  }

  function select(kind, value) {
    if (kind === 'tool' && ['pen', 'eraser'].includes(value)) drawTool = value;
    else if (kind === 'color' && Object.hasOwn(DRAW_COLORS, value)) {
      drawColorId = value;
      drawTool = 'pen';
    } else if (kind === 'width' && Object.hasOwn(DRAW_WIDTHS, value)) {
      drawWidthId = value;
      drawTool = 'pen';
    }
    disarmDrawClearConfirm();
    updateDrawToolbarUI();
  }

  function mount(topbar = document.querySelector('header.topbar')) {
    if (!topbar || drawToggleBtn) return;
    shell.timer?.mount(topbar);
    let tools = topbar.querySelector('.topbar-tools');
    if (!tools) {
      tools = document.createElement('div');
      tools.className = 'topbar-tools';
      topbar.insertBefore(tools, topbar.querySelector('.topbar-controls'));
    }
    drawToggleBtn = document.createElement('button');
    drawToggleBtn.type = 'button';
    drawToggleBtn.className = 'shell-draw-toggle';
    drawToggleBtn.innerHTML = '✎<span> 画笔</span>';
    drawToggleBtn.setAttribute('aria-label', '画笔');
    drawToggleBtn.onclick = draw.toggle;
    tools.appendChild(drawToggleBtn);
    drawToolbarEl = document.createElement('div');
    drawToolbarEl.className = 'shell-draw-bar';
    drawToolbarEl.setAttribute('role', 'toolbar');
    drawToolbarEl.setAttribute('aria-label', '画笔涂鸦');
    drawToolbarEl.innerHTML = `
      <button type="button" data-draw="tool" value="pen">✎ 画笔</button>
      <button type="button" data-draw="tool" value="eraser">⌫ 橡皮擦</button>
      ${Object.values(DRAW_COLORS).map(c => `<button type="button" data-draw="color" value="${c.id}"
        title="${c.label}" aria-label="${c.label}" style="--ink-color:${c.color}"></button>`).join('')}
      <button type="button" data-draw="width" value="thin">细</button>
      <button type="button" data-draw="width" value="medium">中</button>
      <button type="button" data-draw="width" value="thick">粗</button>
      <button type="button" data-undo title="撤销上一笔 (Ctrl+Z)">↶ 撤销</button>
      <button type="button" data-clear>清空当前涂鸦</button>
      <button type="button" data-done>✓ 完成涂鸦</button>`;
    topbar.after(drawToolbarEl);
    drawUndoBtn = drawToolbarEl.querySelector('[data-undo]');
    drawClearUnitBtn = drawToolbarEl.querySelector('[data-clear]');
    drawToolbarEl.addEventListener('click', e => {
      if (e.target.dataset.draw) select(e.target.dataset.draw, e.target.value);
    });
    drawToolbarEl.querySelector('[data-done]').onclick = () => setOn(false);
    drawUndoBtn.onclick = undoDrawAction;
    drawClearUnitBtn.onclick = clearPage;
    global.addEventListener('pointermove', onDrawPointerMove);
    global.addEventListener('pointerup', onDrawPointerUp);
    global.addEventListener('pointercancel', onDrawPointerUp);
    global.addEventListener('hashchange', refresh);
    global.addEventListener('popstate', refresh);

    // Modules replace their study views in place. Ignore mutations within our own SVGs.
    const root = document.querySelector('main') || document.querySelector('#content');
    if (root && global.MutationObserver) {
      // Also follow page keys when only the active question changes.
      new MutationObserver(records => {
        if (host === defaultHost && records.some(r => !r.target.closest('.shell-draw-layer'))) refresh();
      }).observe(root, { childList: true, subtree: true, attributeFilter: ['data-shell-page'] });
    }
    refresh();
  }

  const draw = shell.draw = {
    mount, registerHost, unregisterHost(id) { if (host.id === id) registerHost(defaultHost); },
    isOn: () => drawMode, setOn, toggle: () => setOn(!drawMode),
    setTool: t => select('tool', t), setColor: c => select('color', c), setWidth: w => select('width', w),
    undo: undoDrawAction, clearPage, sanitizeStrokes, refresh,
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => mount());
  else mount();
})(window);
