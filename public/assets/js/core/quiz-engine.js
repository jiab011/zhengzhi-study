/**
 * 共享刷题核心 · 统一刷题引擎（渲染 / 判分 / 材料表格与 SVG 图表 / 错题本 / 套卷成绩单）
 * 依赖（按序加载）：quiz-cats.js、quiz-data.js（可选）、quiz-state.js、quiz-highlight.js。挂载到 window.ZZQuizEngine。
 *
 * 安全红线：
 *   - 全部文本经 esc() 转义后再拼装，绝不直出 innerHTML；
 *   - 解析 `**关键词**`：先剥离标记得到纯文本 + boldRanges，再与划过高亮按端点切分叠加（<strong class="qz-exp-kw"> 与 <mark class="qz-hl"> 共存）；
 *   - SVG 经白名单清洗器（见 sanitizeSvg），彻底剥离 script / foreignObject / on* 事件 / javascript: 链接 / 外链 url()；
 *   - 图片仅允许站内相对路径与 http(s)；
 *   - 题目对象不保留 src（试卷 / 机构溯源），任何界面都不可能渲染来源。
 *
 * 两种模式：
 *   practice  即时刷题 / 调配卷 / 错题重做：点选项立即判分并展开解析，自动驱动错题本状态机；
 *             错题本内答对显示「已掌握，已移出错题本」（可撤回）；再次答错在题头亮出红色「二次错误 / 多次错误 ×N」。
 *   exam      全真模考：点选项只记录、不剧透；答题卡实时标出已答 / 未答 / 标记；右上角计时；交卷后统一批改并生成成绩单，
 *             本次错题自动同步进错题本。
 */
(function (global) {
  'use strict';

  var HL = global.ZZQuizHighlight || null;
  const format = global.ZZMcqFormat;
  var ST = global.ZZQuizState || null;
  var CATS = global.ZZQuizCats || null;
  var DATA = global.ZZQuizData || null;

  var WRONGBOOK_FILTER_THRESHOLD = 12;
  var DEFAULT_TIME_LIMIT_MS = 120 * 60 * 1000;
  var LETTERS = 'ABCDEFGH';

  function isObj(v) {
    return !!v && typeof v === 'object' && !Array.isArray(v);
  }

  function str(v) {
    return typeof v === 'string' ? v.trim() : '';
  }

  /** 统一换行：CRLF/CR → LF，保证渲染后的 DOM 文本偏移与源字符串严格一致（否则高亮会错位）。 */
  /** 自有属性判断（键是题目 ID）。 */
  function hasOwn(o, k) {
    return !!o && Object.prototype.hasOwnProperty.call(o, k);
  }

  function normText(s) {
    return (typeof s === 'string' ? s : '').replace(/\r\n?/g, '\n');
  }

  function esc(s) {
    if (HL) return HL.esc(s);
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function slotAttrs(slotKey, part) {
    if (HL) return HL.slotAttrs(slotKey, part);
    return ' data-qz-hl-slot="' + esc(slotKey) + '" data-qz-hl-part="' + esc(part) + '"';
  }

  // ---------- 富文本 ----------

  /**
   * 渲染可高亮文本。ranges 为 state.hl 中存的原始区间（渲染时校验 rev 指纹，漂移则回退，失败即丢弃）。
   */
  function rich(text, ranges, base) {
    var src = normText(text);
    if (HL) return HL.renderRichText(src, { ranges: ranges || [], base: base || 0 });
    return esc(src).replace(/\n/g, '<br>');
  }

  /** 解析文本：`**关键词**` → <strong class="qz-exp-kw">，与划过高亮共存。 */
  function explainHtml(explain, ranges, view) {
    const src = normText(explain);
    if (!src) return '';
    if (HL) {
      const parsed = view ? { text: view.plain, bold: view.boldRanges } : HL.parseBold(src);
      return HL.renderRichText(parsed.text, { ranges, bold: parsed.bold, view });
    }
    const { plain, boldRanges } = format?.parse(src) || { plain: src, boldRanges: [] };
    let pos = 0, html = '';
    for (const [start, end] of boldRanges) {
      html += esc(plain.slice(pos, start)) + '<strong class="qz-exp-kw">' + esc(plain.slice(start, end)) + '</strong>';
      pos = end;
    }
    return (html + esc(plain.slice(pos))).replace(/\n/g, '<br>');
  }

  // One body slot per question. The heading, answer notice, media and archived
  // quotations never take part in the selectable text or its offsets.
  function explanationCard(q, original, entry, body, view) {
    return (format?.answerNote(original, entry) || '') + '<div class="qz-exp">' +
      (format?.title || '<b>解析：</b>') + body +
      imagesHtml(q.explainImages, 'qz-img qz-img-sm', null, 'explainImages') + '</div>' +
      (format?.history(view) || '');
  }

  function rangesOf(env, slotKey, part) {
    if (!HL || !env || !env.cfg || typeof env.cfg.getState !== 'function') return [];
    return HL.readRanges(env.cfg.getState(), slotKey, part);
  }

  // ---------- SVG 安全清洗（纯字符串解析，无 DOM 依赖，可在 Node 中单测） ----------

  /** 把白名单复制成无原型对象：属性名来自输入，查找时不得落到 Object.prototype 上。 */
  function dict(o) {
    var d = Object.create(null);
    Object.keys(o).forEach(function (k) { d[k] = o[k]; });
    return d;
  }

  var SVG_TAGS = {
    svg: 1, g: 1, path: 1, rect: 1, circle: 1, ellipse: 1, line: 1,
    polyline: 1, polygon: 1, text: 1, tspan: 1, defs: 1, marker: 1, title: 1
  };

  var SVG_ATTRS = {
    viewbox: 'viewBox', preserveaspectratio: 'preserveAspectRatio',
    x: 'x', y: 'y', x1: 'x1', y1: 'y1', x2: 'x2', y2: 'y2',
    cx: 'cx', cy: 'cy', r: 'r', rx: 'rx', ry: 'ry', width: 'width', height: 'height',
    d: 'd', points: 'points', transform: 'transform',
    dx: 'dx', dy: 'dy', rotate: 'rotate', textlength: 'textLength', lengthadjust: 'lengthAdjust',
    'text-anchor': 'text-anchor', 'dominant-baseline': 'dominant-baseline',
    'alignment-baseline': 'alignment-baseline', 'baseline-shift': 'baseline-shift',
    'font-family': 'font-family', 'font-size': 'font-size', 'font-weight': 'font-weight',
    'font-style': 'font-style', 'letter-spacing': 'letter-spacing',
    fill: 'fill', 'fill-opacity': 'fill-opacity', 'fill-rule': 'fill-rule',
    stroke: 'stroke', 'stroke-width': 'stroke-width', 'stroke-opacity': 'stroke-opacity',
    'stroke-linecap': 'stroke-linecap', 'stroke-linejoin': 'stroke-linejoin',
    'stroke-dasharray': 'stroke-dasharray', 'stroke-dashoffset': 'stroke-dashoffset',
    'stroke-miterlimit': 'stroke-miterlimit',
    opacity: 'opacity', offset: 'offset',
    'marker-start': 'marker-start', 'marker-mid': 'marker-mid', 'marker-end': 'marker-end',
    refx: 'refX', refy: 'refY', markerwidth: 'markerWidth', markerheight: 'markerHeight',
    markerunits: 'markerUnits', orient: 'orient',
    'clip-path': 'clip-path', 'clip-rule': 'clip-rule', mask: 'mask',
    'vector-effect': 'vector-effect', 'shape-rendering': 'shape-rendering', 'paint-order': 'paint-order',
    id: 'id', class: 'class', style: 'style', role: 'role', 'aria-label': 'aria-label', 'aria-hidden': 'aria-hidden',
    'xml:space': 'xml:space', xmlns: 'xmlns'
  };

  var SVG_URL_ATTRS = {
    fill: 1, stroke: 1, 'clip-path': 1, mask: 1,
    'marker-start': 1, 'marker-mid': 1, 'marker-end': 1
  };

  var SVG_CSS_PROPS = {
    fill: 1, 'fill-opacity': 1, 'fill-rule': 1, stroke: 1, 'stroke-width': 1, 'stroke-opacity': 1,
    'stroke-linecap': 1, 'stroke-linejoin': 1, 'stroke-dasharray': 1, 'stroke-dashoffset': 1,
    'stroke-miterlimit': 1, opacity: 1, color: 1, 'font-family': 1, 'font-size': 1,
    'font-weight': 1, 'font-style': 1, 'text-anchor': 1, 'dominant-baseline': 1,
    'letter-spacing': 1, 'paint-order': 1, 'vector-effect': 1, 'shape-rendering': 1
  };

  var INTERNAL_URL_RE = /^url\(\s*#[-A-Za-z0-9_.:]+\s*\)$/;
  var BANNED_VALUE_RE = /javascript\s*:|vbscript\s*:|data\s*:|expression\s*\(|-moz-binding|behaviou?r\s*:|@import|<\s*\//i;
  var CTRL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
  var ID_RE = /^[-A-Za-z0-9_.:]+$/;
  var NUM_RE = /^[-+]?(\d+\.?\d*|\.\d+)$/;
  SVG_TAGS = dict(SVG_TAGS);
  SVG_ATTRS = dict(SVG_ATTRS);
  SVG_URL_ATTRS = dict(SVG_URL_ATTRS);
  SVG_CSS_PROPS = dict(SVG_CSS_PROPS);
  var TAG_NAME_RE = /^[A-Za-z][-A-Za-z0-9:._]*/;
  var ATTR_NAME_RE = /^[A-Za-z_:][-A-Za-z0-9_:.]*/;
  var RAW_TEXT_TAGS = dict({ script: 1, style: 1 });
  var MAX_SVG_CHARS = 400 * 1024;

  var svgSeq = 0;

  function decodeEntities(s) {
    return String(s).replace(/&(#x[0-9a-fA-F]+|#[0-9]+|lt|gt|amp|quot|apos);/g, function (m, body) {
      if (body.charAt(0) === '#') {
        var hex = body.charAt(1) === 'x' || body.charAt(1) === 'X';
        var code = hex ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
        if (!isFinite(code) || code < 0 || code > 0x10FFFF) return '';
        if (code >= 0xD800 && code <= 0xDFFF) return '';
        try { return String.fromCodePoint(code); } catch (e) { return ''; }
      }
      if (body === 'lt') return '<';
      if (body === 'gt') return '>';
      if (body === 'amp') return '&';
      if (body === 'quot') return '"';
      return "'";
    });
  }

  function safeAttrValue(name, raw) {
    var v = decodeEntities(raw).replace(/[\t\r\n]/g, ' ');
    if (CTRL_RE.test(v)) return null;
    if (BANNED_VALUE_RE.test(v)) return null;
    if (/url\s*\(/i.test(v) && !(SVG_URL_ATTRS[name] && INTERNAL_URL_RE.test(v.trim()))) return null;
    return v;
  }

  function safeStyle(raw) {
    var out = [];
    decodeEntities(raw).split(';').forEach(function (decl) {
      var i = decl.indexOf(':');
      if (i < 0) return;
      var prop = decl.slice(0, i).trim().toLowerCase();
      var val = decl.slice(i + 1).trim();
      if (!SVG_CSS_PROPS[prop] || !val) return;
      if (CTRL_RE.test(val) || BANNED_VALUE_RE.test(val)) return;
      if (/url\s*\(/i.test(val) && !INTERNAL_URL_RE.test(val)) return;
      out.push(prop + ':' + val);
    });
    return out.join(';');
  }

  /**
   * 清洗 SVG 源码，只保留白名单标签与属性。
   * 任何不在白名单内的元素连同其子树一并丢弃（script / style / foreignObject / a / use / image / animate… 均如此）；
   * on* 事件属性、href / xlink:href / src、javascript: 与 data: 链接、外链 url() 一律剥离；
   * id 加实例前缀并同步改写内部 url(#id) 引用，避免与页面 id 冲突或同图多次渲染时引用串图。
   * @returns {{ok: boolean, svg: string, viewBox: string, width: number|null, height: number|null, removed: {elements: number, attributes: number}}}
   */
  function sanitizeSvg(src) {
    var info = { ok: false, svg: '', viewBox: '', width: null, height: null, removed: { elements: 0, attributes: 0 } };
    var s = typeof src === 'string' ? src : '';
    if (!s || s.length > MAX_SVG_CHARS) return info;

    var lower = s.toLowerCase();
    var pos = 0;
    var len = s.length;
    var out = '';
    var stack = [];       // { name, dropped }
    var dropDepth = 0;
    var started = false;  // 已进入根 <svg>
    var done = false;     // 根 </svg> 已结束
    var idMap = Object.create(null);
    var seenAttr = Object.create(null);
    var prefix = 'qzs' + (++svgSeq) + '-';

    function emit(text) {
      if (dropDepth === 0 && started && !done) out += text;
    }

    function skipTo(str, from) {
      var i = s.indexOf(str, from);
      return i < 0 ? len : i + str.length;
    }

    function closeFrame() {
      var f = stack.pop();
      if (!f) return;
      if (f.dropped) dropDepth--;
      else if (dropDepth === 0 && started && !done) out += '</' + f.name + '>';
      if (f.root && stack.length === 0) done = true;
    }

    while (pos < len && !done) {
      var lt = s.indexOf('<', pos);
      if (lt < 0) {
        emit(esc(decodeEntities(s.slice(pos))));
        pos = len;
        break;
      }
      if (lt > pos) emit(esc(decodeEntities(s.slice(pos, lt))));

      var next = s.charAt(lt + 1);
      if (next === '!') {
        if (s.substr(lt, 9) === '<![CDATA[') {
          var ce = s.indexOf(']]>', lt + 9);
          var cend = ce < 0 ? len : ce;
          emit(esc(s.slice(lt + 9, cend)));
          pos = ce < 0 ? len : ce + 3;
        } else if (s.substr(lt, 4) === '<!--') {
          pos = skipTo('-->', lt + 4);
        } else {
          // DOCTYPE（含内部子集 / 实体声明）整段丢弃
          var dp = lt + 2;
          var bracket = 0;
          while (dp < len) {
            var dc = s.charAt(dp);
            if (dc === '[') bracket++;
            else if (dc === ']') bracket--;
            else if (dc === '>' && bracket <= 0) break;
            dp++;
          }
          pos = dp < len ? dp + 1 : len;
        }
        continue;
      }
      if (next === '?') {
        pos = skipTo('?>', lt + 2);
        continue;
      }

      if (next === '/') {
        var cm = TAG_NAME_RE.exec(s.slice(lt + 2));
        var gt = s.indexOf('>', lt + 2);
        pos = gt < 0 ? len : gt + 1;
        if (!cm) continue;
        var cname = cm[0].toLowerCase();
        for (var si = stack.length - 1; si >= 0; si--) {
          if (stack[si].name === cname) {
            while (stack.length > si) closeFrame();
            break;
          }
        }
        continue;
      }

      var tm = TAG_NAME_RE.exec(s.slice(lt + 1));
      if (!tm) {
        // 文本里的裸 '<'：当作文本输出
        emit('&lt;');
        pos = lt + 1;
        continue;
      }

      // ---- 解析开始标签 ----
      var p = lt + 1 + tm[0].length;
      var tagName = tm[0].toLowerCase();
      var attrs = [];
      var selfClose = false;
      var terminated = false;
      while (p < len) {
        while (p < len && /\s/.test(s.charAt(p))) p++;
        if (p >= len) break;
        var ch = s.charAt(p);
        if (ch === '>') { p++; terminated = true; break; }
        if (ch === '/') {
          if (s.charAt(p + 1) === '>') { selfClose = true; p += 2; terminated = true; break; }
          p++;
          continue;
        }
        var am = ATTR_NAME_RE.exec(s.slice(p));
        if (!am) { p++; continue; }
        p += am[0].length;
        var q = p;
        while (q < len && /\s/.test(s.charAt(q))) q++;
        var aName = am[0];
        var aVal = '';
        var hasVal = false;
        if (s.charAt(q) === '=') {
          q++;
          while (q < len && /\s/.test(s.charAt(q))) q++;
          var quote = s.charAt(q);
          if (quote === '"' || quote === "'") {
            var endq = s.indexOf(quote, q + 1);
            if (endq < 0) { p = len; break; }
            aVal = s.slice(q + 1, endq);
            q = endq + 1;
          } else {
            var um = /^[^\s>]*/.exec(s.slice(q));
            aVal = um ? um[0] : '';
            q += aVal.length;
          }
          hasVal = true;
          p = q;
        }
        attrs.push({ name: aName, value: aVal, hasVal: hasVal });
      }
      if (!terminated) { pos = len; break; }
      pos = p;

      var allowed = !!SVG_TAGS[tagName] && tagName.indexOf(':') < 0;
      if (!allowed) {
        info.removed.elements++;
        if (RAW_TEXT_TAGS[tagName]) {
          var closeIdx = lower.indexOf('</' + tagName, pos);
          pos = closeIdx < 0 ? len : skipTo('>', closeIdx);
        } else if (!selfClose) {
          stack.push({ name: tagName, dropped: true });
          dropDepth++;
        }
        continue;
      }

      var isRoot = tagName === 'svg' && !started;
      if (tagName === 'svg' && started) {
        // 嵌套 svg：保留为普通白名单元素
      }
      if (isRoot) started = true;

      var attrOut = '';
      var rootViewBox = '';
      var rootW = null;
      var rootH = null;
      for (var ai = 0; ai < attrs.length; ai++) {
        var a = attrs[ai];
        var lowerName = a.name.toLowerCase();
        var canon = SVG_ATTRS[lowerName];
        if (!canon || seenAttr[canon] || lowerName.indexOf('on') === 0) {
          info.removed.attributes++;
          continue;
        }
        seenAttr[canon] = true;
        // style 单独走 safeStyle（逐条声明过滤，保留合法的内部 url(#id)）；其余属性整体校验
        var val = canon === 'style' ? '' : (a.hasVal ? safeAttrValue(canon, a.value) : '');
        if (val === null) { info.removed.attributes++; continue; }
        if (canon === 'style') {
          val = safeStyle(a.value);
          if (!val) { info.removed.attributes++; continue; }
        } else if (canon === 'id') {
          if (!ID_RE.test(val)) { info.removed.attributes++; continue; }
          idMap[val] = prefix + val;
          val = prefix + val;
        } else if (canon === 'class') {
          // 只保留与页面样式无关的类名：.qz-* 是本模块自己的样式命名空间，SVG 内元素不得使用
          val = val.split(/\s+/).filter(function (t) { return t && !/^qz-/i.test(t) && /^[A-Za-z0-9_-]+$/.test(t); }).join(' ');
          if (!val) { info.removed.attributes++; continue; }
        } else if (canon === 'xmlns') {
          if (val !== 'http://www.w3.org/2000/svg') { info.removed.attributes++; continue; }
        }
        if (isRoot && canon === 'viewBox') rootViewBox = val;
        if (isRoot && canon === 'width' && NUM_RE.test(val)) rootW = parseFloat(val);
        if (isRoot && canon === 'height' && NUM_RE.test(val)) rootH = parseFloat(val);
        // 根 svg 的 width/height 保留：常态由 CSS 设为 100% 自适应，放大态需要固有尺寸
        attrOut += ' ' + canon + '="' + esc(val) + '"';
      }
      if (isRoot) {
        if (!rootViewBox && rootW > 0 && rootH > 0) {
          rootViewBox = '0 0 ' + rootW + ' ' + rootH;
          attrOut += ' viewBox="' + esc(rootViewBox) + '"';
        }
        info.viewBox = rootViewBox;
        info.width = rootW;
        info.height = rootH;
      }

      // 自闭合标签必须保留 '/>'：否则在 HTML 解析器里它会吞掉后面的兄弟节点，transform 等属性串到别的元素上
      emit('<' + tagName + attrOut + (selfClose ? ' />' : '>'));
      if (!selfClose) stack.push({ name: tagName, dropped: false, root: isRoot });
      else if (isRoot) done = true;
    }

    while (stack.length) closeFrame();

    if (!started || !/<svg[\s>]/i.test(out)) return info;
    // 内部引用 url(#id)：id 被保留 → 改写到加前缀的新 id；指向已丢弃元素（渐变 / 滤镜 / clipPath / mask
    // 等不在白名单内）的引用 → 整条属性 / 声明移除，否则浏览器按「无引用」处理，图形变黑或不显示
    out = out.replace(/\s([A-Za-z_:][-A-Za-z0-9_:.]*)="url\(#([^)"\s]+)\)"/g, function (m, name, id) {
      return idMap[id] ? ' ' + name + '="url(#' + idMap[id] + ')"' : '';
    });
    out = out.replace(/\sstyle="([^"]*)"/g, function (m, css) {
      var kept = css.split(';').map(function (decl) {
        var ref = /url\(\s*#([^)\s]+)\s*\)/.exec(decl);
        if (!ref) return decl;
        return idMap[ref[1]] ? decl.replace(ref[0], 'url(#' + idMap[ref[1]] + ')') : null;
      }).filter(function (decl) { return !!decl; }).join(';');
      return kept ? ' style="' + kept + '"' : '';
    });
    info.svg = out;
    info.ok = true;
    return info;
  }

  // ---------- 材料 ----------

  function safeImgSrc(src) {
    var s = str(src);
    if (!s || /[\x00-\x1f]/.test(s)) return '';
    if (/^https?:\/\//i.test(s)) return s;
    if (s.charAt(0) === '/' && s.charAt(1) !== '/') return s;
    return '';
  }

  function normalizeImage(im) {
    if (!isObj(im)) return null;
    var src = safeImgSrc(im.src);
    if (!src) return null;
    var w = Number(im.w);
    var h = Number(im.h);
    return {
      src: src,
      alt: str(im.alt),
      w: isFinite(w) && w > 0 ? Math.round(w) : 0,
      h: isFinite(h) && h > 0 ? Math.round(h) : 0
    };
  }


  function imagesHtml(images, cls, figures, field = 'images') {
    var list = Array.isArray(images) ? images : [];
    var imgCls = cls || 'qz-img';
    var figCls = 'qz-fig qz-fig-img' + (imgCls.indexOf('qz-img-sm') >= 0 ? ' qz-fig-sm' : '');
    var out = '';
    list.forEach(function (raw, index) {
      var im = normalizeImage(raw);
      if (!im) return;
      var ar = im.w > 0 && im.h > 0 ? Math.round((im.w / im.h) * 10000) / 10000 : 0;
      var label = im.alt ? (im.alt + '，点击放大查看') : '图片，点击放大查看';
      var figure = '<figure class="' + figCls + '" data-qz-zoom data-qz-zoom-src="' + esc(im.src) + '" data-qz-zoom-alt="' + esc(im.alt) + '"' +
        ' tabindex="0" role="button" aria-label="' + esc(label) + '"' +
        (ar > 0 ? ' style="--qz-ar:' + ar + '"' : '') + '>' +
        '<img class="' + esc(imgCls) + '" data-draw-image="img:' + esc(field) + ':' + index + '" loading="lazy" decoding="async" src="' + esc(im.src) + '" alt="' + esc(im.alt) + '"' +
        (im.w > 0 ? ' width="' + im.w + '"' : '') + (im.h > 0 ? ' height="' + im.h + '"' : '') + '>' +
        '<figcaption class="qz-fig-hint"><span class="qz-fig-hint-in">点击放大</span><span class="qz-fig-hint-out">点击任意处关闭</span></figcaption>' +
        '</figure>';
      if (figures) figures.push(figure);
      else out += figure;
    });
    return out ? '<div class="qz-imgs">' + out + '</div>' : '';
  }

  /** 图表宽高比（只取数值，自行格式化后写入 --qz-ar，不透传原始字符串）。 */
  function viewBoxRatio(info) {
    var m = /^\s*[-+\d.]+[\s,]+[-+\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)\s*$/.exec(info.viewBox || '');
    var w = m ? parseFloat(m[1]) : info.width;
    var h = m ? parseFloat(m[2]) : info.height;
    if (!(w > 0) || !(h > 0) || !isFinite(w / h)) return 0;
    return Math.round((w / h) * 10000) / 10000;
  }

  function figureHtml(svg) {
    var info = sanitizeSvg(svg);
    if (!info.ok) return '<p class="qz-note qz-fig-fail">该题的矢量图表未能通过安全校验，已跳过显示。</p>';
    var ar = viewBoxRatio(info);
    return '<figure class="qz-fig" data-qz-zoom tabindex="0" role="button" aria-label="图表，点击放大查看"' +
      (ar > 0 ? ' style="--qz-ar:' + ar + '"' : '') + '>' +
      info.svg +
      '<figcaption class="qz-fig-hint"><span class="qz-fig-hint-in">点击放大查看</span><span class="qz-fig-hint-out">点击任意处关闭</span></figcaption>' +
      '</figure>';
  }

  function isNumericCell(v) {
    return /^[-+]?[\d,]*\.?\d+\s*%?$/.test(str(v));
  }

  function tableText(table) {
    var out = '';
    if (!isObj(table)) return out;
    (Array.isArray(table.headers) ? table.headers : []).forEach(function (h) { out += normText(h == null ? '' : String(h)); });
    (Array.isArray(table.rows) ? table.rows : []).forEach(function (row) {
      (Array.isArray(row) ? row : []).forEach(function (c) { out += normText(c == null ? '' : String(c)); });
    });
    return out;
  }

  /** 表格内部 HTML（表头 + 行列）。ranges 为已定位的纯文本区间，按单元格窗口切片叠加高亮。 */
  function tableInnerHtml(table, ranges) {
    var list = Array.isArray(ranges) ? ranges : [];
    var pos = 0;
    function cell(text, tag, cls) {
      var t = normText(text == null ? '' : String(text));
      var segs = [];
      for (var i = 0; i < list.length; i++) {
        var s = Math.max(list[i].s, pos);
        var e = Math.min(list[i].e, pos + t.length);
        // 单元格窗口内的片段不带 q/rev：已在外层按整表校验过，避免内层再次触发回退定位
        if (e > s) segs.push({ s: s - pos, e: e - pos, q: '', rev: '' });
      }
      var cellStart = pos;
      pos += t.length;
      // data-qz-s/e 用整表偏移，点击高亮时才能定位到正确的存储区间
      return '<' + tag + (cls ? ' class="' + cls + '"' : '') + '>' + rich(t, segs, cellStart) + '</' + tag + '>';
    }
    var html = '';
    var headers = Array.isArray(table.headers) ? table.headers : null;
    if (headers && headers.length) {
      html += '<thead><tr>';
      for (var h = 0; h < headers.length; h++) html += cell(headers[h], 'th', isNumericCell(headers[h]) ? 'qz-num' : '');
      html += '</tr></thead>';
    }
    html += '<tbody>';
    (Array.isArray(table.rows) ? table.rows : []).forEach(function (row) {
      html += '<tr>';
      (Array.isArray(row) ? row : []).forEach(function (c) { html += cell(c, 'td', isNumericCell(c) ? 'qz-num' : ''); });
      html += '</tr>';
    });
    html += '</tbody>';
    return html;
  }

  function tableHtml(table, slotKey, ranges) {
    if (!isObj(table) || !Array.isArray(table.rows) || !table.rows.length) return '';
    var located = HL ? HL.locate(tableText(table), ranges || []) : [];
    return '<div class="qz-table-wrap">' +
      '<table class="qz-table"' + slotAttrs(slotKey, 'tbl') + '>' + tableInnerHtml(table, located) + '</table>' +
      (str(table.note) ? '<p class="qz-table-note">' + esc(table.note) + '</p>' : '') +
      '</div>';
  }

  // 旧表格只有摘录与字符偏移。切换到原图后仍允许查看，不把旧偏移投射到图片上。
  function tableHistoryHtml(ranges) {
    const items = ranges.map((range, i) => {
      const start = range?.s ?? range?.[0], end = range?.e ?? range?.[1];
      const quote = normText(range?.q);
      const position = Number.isInteger(start) && Number.isInteger(end) ? '（第 ' + (start + 1) + '–' + end + ' 字）' : '';
      const label = quote.trim() ? esc(quote) + (end - start > quote.length ? '…' : '') : '未保存摘录' + position;
      return '<li><span>' + label + '</span>' +
        '<button type="button" data-qz-remove-tbl="' + i + '" aria-label="移除第 ' + (i + 1) + ' 条历史划线">移除</button></li>';
    });
    return '<summary>历史表格划线（' + ranges.length + '）</summary><ol>' + items.join('') + '</ol>' +
      '<button type="button" data-qz-remove-tbl="all">清空本表划线</button><span role="status"></span>';
  }

  function removeTableHistory(button, env) {
    const history = button.closest('.qz-table-history');
    const mat = history?.closest('.qz-mat');
    if (!mat || !env.cfg.save) return;
    const id = mat.dataset.qzMat, state = stateOf(env.cfg);
    const slot = state.hl?.[id], previous = slot?.tbl;
    if (!Array.isArray(previous) || !previous.length) return;
    const index = button.dataset.qzRemoveTbl;
    if (index === 'all' && !global.confirm('确定清空本表的 ' + previous.length + ' 条历史划线？')) return;
    const next = index === 'all' ? [] : previous.filter((_, i) => String(i) !== index);
    if (next.length === previous.length) return;
    if (next.length) slot.tbl = next;
    else {
      delete slot.tbl;
      if (!Object.keys(slot).length) delete state.hl[id];
    }
    try {
      const result = env.cfg.save();
      if (result?.localError) throw Error('local storage');
    } catch {
      state.hl[id] = slot;
      slot.tbl = previous;
      history.querySelector('[role=status]').textContent = '未能保存，划线已保留。';
      return;
    }
    // 错题本可能同时展示同一材料的多道题。只同步同一来源状态下的副本。
    for (const view of button.ownerDocument.querySelectorAll('.qz-table-history')) {
      if (view.closest('.qz-mat')?.dataset.qzMat !== id) continue;
      const peer = findAncestorEnv(view);
      if (!peer || stateOf(peer.cfg).hl !== state.hl) continue;
      if (next.length) view.innerHTML = tableHistoryHtml(next);
      else view.remove();
    }
    const focus = next.length ? history.querySelector('summary') : mat.querySelector('.qz-mat-toggle');
    focus?.focus({ preventScroll: true });
  }

  function materialHtml(m, opts, env) {
    if (!isObj(m)) return '';
    var o = opts || {};
    var id = str(m.id);
    var body = '';
    if (m.text) {
      body += '<div class="qz-mat-text"' + slotAttrs(id, 'mat') + '>' + rich(m.text, rangesOf(env, id, 'mat')) + '</div>';
    }
    if (isObj(m.table)) body += tableHtml(m.table, id, rangesOf(env, id, 'tbl'));
    var figures = [];
    if (m.svg) figures.push(figureHtml(m.svg));
    imagesHtml(m.images, null, figures);
    body += figures.length > 1
      ? '<div class="qz-figs-grid">' + figures.join('') + '</div>'
      : figures.join('');
    if (!m.table && m.images?.length) {
      const ranges = rangesOf(env, id, 'tbl');
      if (ranges.length) body += '<details class="qz-table-history" data-qz-hl-skip>' + tableHistoryHtml(ranges) + '</details>';
    }
    if (!body) return '';
    if (env) {
      env.slots[id + '|mat'] = function () { return rich(m.text, rangesOf(env, id, 'mat')); };
      if (isObj(m.table)) {
        env.slots[id + '|tbl'] = function () {
          var located = HL ? HL.locate(tableText(m.table), rangesOf(env, id, 'tbl')) : [];
          return tableInnerHtml(m.table, located);
        };
      }
    }
    var count = o.count > 1 ? '<span class="qz-mat-count">本材料共 ' + o.count + ' 问</span>' : '';
    return '<section class="qz-mat" data-qz-mat="' + esc(id) + '" data-draw-source="' + esc(env?.cfg?.drawSource?.(m) || env?.cfg?.moduleId || '') + '">' +
      '<header class="qz-mat-head">' +
      '<span class="qz-mat-tag">材料</span>' +
      (str(m.title) ? '<h4 class="qz-mat-title">' + esc(m.title) + '</h4>' : '') +
      count +
      '<button type="button" class="qz-mat-toggle" data-qz-act="mat-toggle" aria-expanded="true">收起</button>' +
      '</header>' +
      '<div class="qz-mat-body">' + body + '</div>' +
      '</section>';
  }

  // ---------- 题目 ----------

  function grade(q, picked) {
    return str(picked).toUpperCase() === str(q && q.answer).toUpperCase();
  }

  function badgeFor(state, qid) {
    if (!ST) return null;
    var w = ST.getWrong(state, qid);
    if (!w || w.cleared) return null;
    var text = ST.getWrongBadge(w);
    if (w.n >= 3) return { text: text, kind: 'twice' };
    if (w.twice || w.n >= 2) return { text: text, kind: 'twice' };
    return { text: text, kind: 'once' };
  }

  function badgeHtml(badge) {
    if (!badge) return '';
    return '<span class="qz-badge qz-badge-' + (badge.kind === 'twice' ? 'twice' : 'once') + '">' + esc(badge.text) + '</span>';
  }

  // Wrong-book lecture questions historically keep all statements in the stem slot.
  // Preserve that exact string (including each LF) and its single highlight coordinate space.
  function stemHtml(q, env) {
    const ranges = rangesOf(env, q.id, 'stem');
    const adapter = env?.cfg.marks;
    if (!adapter || !q.statements?.length) return rich(q.stem, ranges);
    const suffix = '\n' + q.statements.join('\n');
    if (!q.stem.endsWith(suffix)) return rich(q.stem, ranges);
    const source = q.stem.slice(0, -suffix.length);
    const highlights = HL?.locate(q.stem, ranges) || [];
    let base = 0;
    function line(text) {
      const part = highlights.filter(r => r.s < base + text.length && r.e > base)
        .map(r => ({ s: Math.max(r.s - base, 0), e: Math.min(r.e - base, text.length) }));
      const html = HL ? HL.renderRichText(text, { base, view: { highlights: part } }) : esc(text);
      base += text.length + 1;
      return html;
    }
    return line(source) + q.statements.map((s, i) =>
      '<br hidden><span class="tri-statement"><span>' + line(s) + '</span>' +
      global.ZZTriMarks.statement(adapter.getState(), q.id, i) + '</span>').join('');
  }

  function registerQuestionSlots(env, q) {
    if (!env) return;
    env.slots[q.id + '|stem'] = function () { return stemHtml(q, env); };
    for (var i = 0; i < q.options.length; i++) {
      (function (part, text) {
        env.slots[q.id + '|' + part] = function () { return rich(text, rangesOf(env, q.id, part)); };
      })(String.fromCharCode(65 + i), q.options[i]);
    }
  }

  function entryFor(cfg, id) {
    return cfg.getEdit ? cfg.getEdit(id) : stateOf(cfg).mcqEdits?.[id];
  }

  function effectiveQuestion(q, cfg) {
    if (!ST) return q;
    const original = cfg.originalQuestion || q;
    const current = ST.effective(original, entryFor(cfg, q.id));
    return q.id === original.id ? current : { ...current, id: q.id };
  }

  function editQuestion(button, q, cfg, refresh) {
    if (!q) return;
    global.ZZMcqEditor.open(button, cfg.originalQuestion || q, entryFor(cfg, q.id), async draft => {
      if (cfg.saveEdit) await cfg.saveEdit(draft);
      else ST.commitEdit((cfg.sourceState || cfg.getState)(), q, draft);
      refresh(effectiveQuestion(q, cfg));
      if (!cfg.saveEdit) {
        cfg.save?.();
        cfg.onEdited?.();
      }
    });
  }

  /**
   * 渲染一道题。v（视图状态）：
   *   no, catLabel, revealed, picked, ok, unanswered, badge, flagged, examPending, canRedo, tip('mastered'|'undone')
   */
  function questionHtml(q, v, env) {
    const cfg = env?.cfg || {};
    const original = cfg.originalQuestion || q;
    const editButton = !v.examPending && (v.revealed || cfg.inWrongBook) && global.ZZMcqEditor
      ? global.ZZMcqEditor.button(cfg.originalQuestion || q, entryFor(cfg, q.id)) : '';
    if (!v.examPending) q = effectiveQuestion(q, cfg);
    registerQuestionSlots(env, q);
    var id = str(q.id);
    var answer = str(q.answer).toUpperCase();
    var picked = str(v.picked).toUpperCase();
    var noNum = Number(v.no);
    var noText = isFinite(noNum) && noNum > 0 ? (noNum < 10 ? '0' + noNum : String(noNum)) : String(v.no || '');

    var head = '<header class="qz-q-head">' +
      '<span class="qz-q-type">单选</span>' +
      '<span class="qz-q-no">' + esc(noText) + '</span>' +
      (v.catLabel ? '<span class="qz-q-cat">' + esc(v.catLabel) + '</span>' : '') +
      badgeHtml(v.badge) +
      (v.flagged ? '<span class="qz-flag-tag">已标记</span>' : '') +
      (v.examPending
        ? '<button type="button" class="qz-flag-btn' + (v.flagged ? ' is-on' : '') + '" data-qz-act="flag" data-qz-qid="' + esc(id) + '" aria-pressed="' + (v.flagged ? 'true' : 'false') + '">标记</button>'
        : '') +
      '</header>';

    var stem = '<div class="qz-q-stem"' + slotAttrs(id, 'stem') + '>' + stemHtml(q, env) + '</div>';
    var figs = (q.svg ? figureHtml(q.svg) : '') + imagesHtml(q.images);

    var rawOptImgs = Array.isArray(q.optionImages) ? q.optionImages : null;
    var optImgs = [];
    var hasOptImgs = false;
    if (rawOptImgs) {
      for (var oi = 0; oi < q.options.length; oi++) {
        var normOptImg = normalizeImage(rawOptImgs[oi]);
        // A literal formula transcription is redundant only if the entire labelled
        // expression matches. Graphs and unknown images always retain direct zoom.
        const formula = '选项' + LETTERS[oi] + '公式图';
        const alt = normOptImg?.alt || '';
        if (alt.startsWith(formula) && /^[，：]/.test(alt.slice(formula.length)) &&
            alt.slice(formula.length + 1) === q.options[oi] && q.options[oi].trim()) normOptImg = null;
        optImgs.push(normOptImg);
        if (normOptImg) hasOptImgs = true;
      }
    }
    var opts = '<div class="qz-opts' + (hasOptImgs ? ' has-opt-imgs' : '') + '" role="group" aria-label="选项">';
    for (var i = 0; i < q.options.length; i++) {
      var letter = LETTERS.charAt(i);
      var part = 'opt' + letter;
      var cls = 'qz-opt';
      var isPicked = picked === letter;
      if (isPicked) cls += ' is-selected';
      if (v.revealed) {
        cls += ' is-locked';
        if (letter === answer) cls += ' is-correct';
        else if (isPicked) cls += ' is-wrong';
      }
      var tag = '';
      if (v.revealed) {
        if (letter === answer) tag = '<span class="qz-opt-tag" data-qz-hl-skip>正确答案</span>';
        else if (isPicked) tag = '<span class="qz-opt-tag is-err" data-qz-hl-skip>你的选择</span>';
      }
      var optImg = hasOptImgs ? optImgs[i] : null;
      var optText = normText(q.options[i]).trim();
      var media = '';
      if (optImg) {
        var zoomAlt = optImg.alt || ('选项 ' + letter);
        media = '<button type="button" class="qz-opt-media" data-qz-hl-skip data-qz-opt-zoom data-qz-zoom-src="' +
          esc(optImg.src) + '" data-qz-zoom-alt="' + esc(zoomAlt) + '" aria-label="放大查看选项 ' + letter + ' 配图">' +
          '<img class="qz-opt-img" data-draw-image="img:optionImages:' + i + '" loading="lazy" decoding="async" src="' +
          esc(optImg.src) + '" alt="' + esc(optImg.alt) + '"' + (optImg.w > 0 ? ' width="' + optImg.w + '"' : '') +
          (optImg.h > 0 ? ' height="' + optImg.h + '"' : '') + '></button>';
      }
      const control = '<button type="button" class="' + cls + '" data-qz-opt="' + letter + '" aria-pressed="' +
        (isPicked ? 'true' : 'false') + '"' + (v.revealed ? ' aria-disabled="true"' : '') + '>' +
        '<span class="qz-opt-key" data-qz-hl-skip>' + letter + '</span>' +
        (optText ? '<span class="qz-opt-text"' + slotAttrs(id, part) + '>' +
          rich(q.options[i], rangesOf(env, id, part)) + '</span>' : '') + tag + '</button>';
      opts += cfg.marks ? global.ZZTriMarks.row(cfg.marks.getState(), id, letter, control, false, media) : control + media;
    }
    opts += '</div>';

    var tip = '';
    if (v.tip === 'mastered') {
      tip = '<div class="qz-tip qz-tip-ok" role="status"><span>已掌握，已移出错题本</span>' +
        '<button type="button" class="qz-link" data-qz-act="undo-clear" data-qz-qid="' + esc(id) + '">撤回</button>' +
        '<button type="button" class="qz-link" data-qz-act="tip-dismiss" data-qz-qid="' + esc(id) + '">继续</button></div>';
    } else if (v.tip === 'undone') {
      tip = '<div class="qz-tip qz-tip-warn" role="status"><span>已撤回，仍保留在错题本</span></div>';
    }

    var foot = editButton ? '<div class="qz-q-foot">' + editButton + '</div>' : '';
    var exp = '';
    if (v.revealed) {
      var res = v.unanswered
        ? '<span class="qz-res qz-res-err">未作答<span class="qz-res-ans">正确答案 ' + esc(answer) + '</span></span>'
        : (v.ok
          ? '<span class="qz-res qz-res-ok">回答正确</span>'
          : '<span class="qz-res qz-res-err">回答错误<span class="qz-res-ans">正确答案 ' + esc(answer) + '</span></span>');
      foot = '<div class="qz-q-foot" role="status">' + res + editButton +
        (v.canRedo ? '<button type="button" class="qz-link" data-qz-act="redo" data-qz-qid="' + esc(id) + '">重做本题</button>' : '') +
        '</div>';
      if (str(q.explain)) exp = explanationSlot(q, original, env);
    }

    var stateCls = v.revealed ? (v.ok ? ' is-ok' : ' is-err') : (picked ? ' is-picked' : '');
    return '<article class="qz-card qz-q' + stateCls + '" data-qz-qid="' + esc(id) + '" data-draw-source="' + esc(env?.cfg?.drawSource?.(q) || q.pool || env?.cfg?.moduleId || '') + '" tabindex="-1">' +
      head + stem + figs + opts + tip + foot + exp + '</article>';
  }

  function explanationSlot(q, original, env) {
    const id = q.id, entry = entryFor(env?.cfg || {}, id);
    if (!env?.cfg?.enableExpAnnotator || !global.ZZTextAnnotator) {
      const project = () => format?.project(q, [], rangesOf(env, id, 'exp'), original);
      const view = project();
      const render = current => explainHtml(q.explain, rangesOf(env, id, 'exp'), current);
      if (env) env.slots[id + '|exp'] = Object.assign(() => render(project()), { project });
      const body = '<div class="qz-exp-body"' + slotAttrs(id, 'exp') + '>' + render(view) + '</div>';
      return explanationCard(q, original, entry, body, view);
    }
    // Only a revealed simulation explanation uses TA. No HL slot on this body.
    env.explanations.set(id, { q, original });
    const data = expData(env, id);
    const body = '<div class="qz-exp-body" data-ta-exp="' + esc(id) + '">' + data.html() + '</div>';
    return explanationCard(q, original, entry, body, data.view);
  }

  function expData(env, id, slot) {
    const source = env.explanations.get(id), st = stateOf(env.cfg);
    const own = st.expMarks?.[id] || [];
    const view = format.project(source.q, own, rangesOf(env, id, 'exp'), source.original);
    const legacy = view.highlights.map(({s, e, record}) =>
      ({ start: s, end: e, kind: 'hl', record, q: view.plain.slice(s,e) }));
    const list = [...own, ...legacy];
    view.projected.push(...legacy);
    return {
      list, view,
      html: () => global.ZZTextAnnotator.render(view.raw, list, true, 'qz-exp-kw', usesMargins(env, id), view),
      set(next) {
        if (!slot?.isConnected || env.explanations.get(id) !== source) return false;
        const marks = st.expMarks ||= Object.create(null);
        const prior = marks[id], priorHl = st.hl?.[id]?.exp;
        const removed = new Set(legacy.filter(m => !next.includes(m)).map(m => m.record));
        if (removed.size) HL.writeRanges(st, id, 'exp', priorHl.filter(m => !removed.has(m)));
        marks[id] = next.filter(m => !legacy.includes(m));
        if (!marks[id].length) delete marks[id];
        // Avoid writing a rejected draft into local storage before rolling back.
        const tooLarge = new Blob([JSON.stringify(st)]).size > global.ZZQuizState.HARD_LIMIT;
        const result = tooLarge ? { overHard: true } : env.cfg.save();
        if (result?.overHard || result?.localError) {
          if (prior) marks[id] = prior;
          else delete marks[id];
          if (priorHl) (st.hl[id] ||= {}).exp = priorHl;
          return false;
        }
        const updated = expData(env, id);
        slot.innerHTML = updated.html();
        const history = slot.closest('.qz-exp').nextElementSibling;
        if (history?.matches('.mcq-exp-history')) history.outerHTML = format.history(updated.view);
      }
    };
  }

  // 仅开刷模拟题已揭示的解析参与投影。混合卷内的受控题不生成自由笔记。
  function usesMargins(env, id) {
    return env.cfg.moduleId === 'moni' && global.ZZMarginNotes && !/^(?:xc-|xingce)/i.test(id);
  }

  function attachExplanationMargins(container, env) {
    let paper, instance;
    const selector = '.qz-exp [data-ta-exp]';
    const eligible = el => usesMargins(env, el.dataset.taExp) &&
      el.closest('[data-draw-source]')?.dataset.drawSource !== 'xingce';
    const data = el => expData(env, el.dataset.taExp, el);
    function anchors() {
      const quoteNotes = [], marginSlots = [], ids = new Set();
      for (const slot of paper.querySelectorAll(selector)) {
        if (!eligible(slot)) continue;
        const blockId = slot.dataset.taExp;
        if (ids.has(blockId)) continue;
        ids.add(blockId);
        const scopeKey = env.cfg.marginScopeKey?.(blockId) ?? blockId;
        marginSlots.push({ el: slot.closest('.qz-exp'), blockId, part: 'exp', label: '解析', scopeKey });
        quoteNotes.push(...global.ZZMarginNotes.markNotes(slot, data, 'lecture', scopeKey));
      }
      const marginNotes = (stateOf(env.cfg).marginNotes || []).filter(n =>
        n.target.part === 'exp' && ids.has(n.target.blockId));
      return { quoteNotes, marginNotes, marginSlots };
    }
    function update() {
      const first = [...container.querySelectorAll(selector)].find(eligible);
      const next = first && (first.closest('.qz-list,.qz-wb') || container);
      if (next === paper) return;
      instance?.destroy();
      paper = next;
      if (!paper) return;
      instance = global.ZZMarginNotes.mountStudy({
        moduleId: 'moni', paperEl: paper, getAnchors: anchors, getState: env.cfg.getState,
        save: () => env.cfg.save(), saveLocal: () => env.cfg.save(true), sync: env.cfg.syncMargins,
        getObstructions() {
          const sheet = container.querySelector('.qz-sheet')?.getBoundingClientRect();
          const bars = document.querySelectorAll('.topbar,.qz-subbar,.qz-exam-bar');
          const top = Math.max(0, ...[...bars].map(el => el.getBoundingClientRect().bottom));
          return { top, right: sheet?.width && sheet.left < innerWidth ? innerWidth - sheet.left : 0,
            drawing: global.ZZShell?.draw?.isOn() };
        },
      });
    }
    const observer = new MutationObserver(records => {
      if (records.some(r => !r.target.closest?.('.shell-draw-layer'))) update();
    });
    observer.observe(container, { childList: true, subtree: true });
    update();
    return () => { observer.disconnect(); instance?.destroy(); };
  }

  // ---------- 成绩单 ----------

  function fmtDuration(ms) {
    var total = Math.max(0, Math.floor((ms || 0) / 1000));
    var h = Math.floor(total / 3600);
    var m = Math.floor((total % 3600) / 60);
    var s = total % 60;
    var mm = (m < 10 ? '0' : '') + m;
    var ss = (s < 10 ? '0' : '') + s;
    return h > 0 ? h + ':' + mm + ':' + ss : mm + ':' + ss;
  }

  function pct(correct, total) {
    return total > 0 ? Math.round((correct / total) * 1000) / 10 : 0;
  }

  function groupTitle(id) {
    if (CATS) {
      for (var i = 0; i < CATS.GROUPS.length; i++) if (CATS.GROUPS[i].id === id) return CATS.GROUPS[i].short;
    }
    return id === 'xingce' ? '行测' : '公基';
  }

  function orderOf(id) {
    return CATS && typeof CATS.orderOf === 'function' ? CATS.orderOf(id) : 9999;
  }

  /**
   * 统计成绩单。resultOf(q) → { answered, ok }。
   * @returns {{title, total, answered, unanswered, correct, score, durMs, byCat: Array, groups: Array}}
   */
  function buildReport(questions, resultOf, durMs, title) {
    var total = questions.length;
    var correct = 0;
    var answeredCount = 0;
    var byCat = Object.create(null);
    var byGroup = Object.create(null);
    questions.forEach(function (q) {
      var res = resultOf(q) || { answered: false, ok: false };
      var cat = str(q.cat) || 'other';
      var group = CATS && typeof CATS.getGroup === 'function' ? (CATS.getGroup(cat) || 'gongji') : 'gongji';
      if (!byCat[cat]) byCat[cat] = { id: cat, title: CATS ? CATS.getLabel(cat) : cat, group: group, total: 0, answered: 0, correct: 0 };
      if (!byGroup[group]) byGroup[group] = { id: group, title: groupTitle(group), total: 0, correct: 0 };
      byCat[cat].total++;
      byGroup[group].total++;
      if (res.answered) {
        answeredCount++;
        byCat[cat].answered++;
        if (res.ok) {
          correct++;
          byCat[cat].correct++;
          byGroup[group].correct++;
        }
      }
    });
    var cats = Object.keys(byCat).map(function (k) { return byCat[k]; })
      .sort(function (a, b) { return orderOf(a.id) - orderOf(b.id); });
    var groups = Object.keys(byGroup).map(function (k) { return byGroup[k]; })
      .sort(function (a, b) { return (a.id === 'gongji' ? 0 : 1) - (b.id === 'gongji' ? 0 : 1); });
    return {
      title: str(title),
      total: total,
      answered: answeredCount,
      unanswered: total - answeredCount,
      correct: correct,
      score: pct(correct, total),
      durMs: durMs || 0,
      byCat: cats,
      groups: groups
    };
  }

  function meterRowHtml(row) {
    var p = pct(row.correct, row.total);
    return '<div class="qz-meter" role="meter" aria-label="' + esc(row.title + ' 正确率 ' + p + '%，答对 ' + row.correct + ' / ' + row.total + ' 题') + '"' +
      ' aria-valuenow="' + p + '" aria-valuemin="0" aria-valuemax="100">' +
      '<span class="qz-meter-name"><span class="qz-meter-name-t">' + esc(row.title) + '</span>' +
      '<span class="qz-meter-sub">' + row.correct + '/' + row.total + '</span></span>' +
      '<span class="qz-meter-track"><span class="qz-meter-fill" style="width:' + p + '%"></span></span>' +
      '<span class="qz-meter-val">' + p + '%</span>' +
      '</div>';
  }

  function reportHtml(report, opts) {
    if (!isObj(report)) return '';
    var o = opts || {};
    var unanswered = report.unanswered || 0;
    var html = '<section class="qz-report" aria-label="模考成绩单">' +
      '<header class="qz-report-head"><h3 class="qz-report-title">模考成绩单</h3>' +
      (report.title ? '<p class="qz-report-sub">' + esc(report.title) + '</p>' : '') + '</header>' +
      '<div class="qz-kpis">' +
      '<div class="qz-kpi qz-kpi-hero"><span class="qz-kpi-label">总分</span><span class="qz-kpi-value">' + esc(String(report.score)) + '<small>/' + esc(String(report.maxScore || 100)) + '</small></span></div>' +
      '<div class="qz-kpi"><span class="qz-kpi-label">答对</span><span class="qz-kpi-value">' + report.correct + '<small>/' + report.total + ' 题</small></span></div>' +
      '<div class="qz-kpi"><span class="qz-kpi-label">用时</span><span class="qz-kpi-value">' + fmtDuration(report.durMs) + '</span></div>' +
      '<div class="qz-kpi"><span class="qz-kpi-label">未作答</span><span class="qz-kpi-value">' + unanswered + '<small>题</small></span></div>' +
      '</div>';
    if (report.groups && report.groups.length) {
      html += '<div class="qz-report-sec"><h4 class="qz-report-h">板块正确率</h4><div class="qz-meters qz-meters-lg">';
      report.groups.forEach(function (g) { html += meterRowHtml(g); });
      html += '</div></div>';
    }
    if (report.byCat && report.byCat.length) {
      html += '<div class="qz-report-sec"><h4 class="qz-report-h">各大类正确率</h4><div class="qz-meters">';
      report.byCat.forEach(function (c) { html += meterRowHtml(c); });
      html += '</div></div>';
    }
    if (unanswered > 0) {
      html += '<p class="qz-report-note">有 ' + unanswered + ' 题未作答，已计入总分与正确率；未作答的题不会自动进入错题本。</p>';
    }
    html += '<footer class="qz-report-actions">' +
      '<button type="button" class="qz-btn qz-btn-ghost' + (o.onlyWrong ? ' is-on' : '') + '" data-qz-act="only-wrong" aria-pressed="' + (o.onlyWrong ? 'true' : 'false') + '">' + (o.onlyWrong ? '显示全部题目' : '只看错题') + '</button>' +
      '<button type="button" class="qz-btn qz-btn-ghost" data-qz-act="restart">重新模考</button>' +
      (unanswered > 0 && !o.unansweredAdded
        ? '<button type="button" class="qz-btn qz-btn-ghost" data-qz-act="add-unanswered">未作答的 ' + unanswered + ' 题也加入错题本</button>'
        : '') +
      '</footer></section>';
    return html;
  }

  // ---------- 容器环境（高亮 + slot 重绘注册表 + 图表放大） ----------

  function toggleMaterial(el) {
    var mat = el.closest('.qz-mat');
    if (!mat) return;
    var collapsed = mat.classList.toggle('is-collapsed');
    el.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    el.textContent = collapsed ? '展开' : '收起';
  }

  function findAncestorEnv(el) {
    var p = el && el.parentNode;
    while (p && p.nodeType === 1) {
      if (p.__qzEnv) return p.__qzEnv;
      p = p.parentNode;
    }
    return null;
  }

  function getEnv(container, cfg) {
    if (container.__qzEnv) {
      container.__qzEnv.cfg = cfg;
      return container.__qzEnv;
    }
    // 容器位于另一个已启用环境的元素之内（如错题本里的重做会话）：事件由外层统一处理，不重复绑定
    var shared = findAncestorEnv(container);
    if (shared) return shared;
    var doc = container.ownerDocument || global.document;
    var env = { cfg: cfg, slots: {}, owner: container };
    if (cfg.marks) env.detachMarks = global.ZZTriMarks.bind(container, {
      ...cfg.marks, enabled: () => cfg.marks.enabled() && !env.paused?.()
    });

    if (HL) {
      HL.attach(container, {
        getState: function () {
          var st = env.cfg && typeof env.cfg.getState === 'function' ? env.cfg.getState() : null;
          return isObj(st) ? st : {};
        },
        persist: function () {
          if (env.cfg && typeof env.cfg.save === 'function') env.cfg.save();
        },
        projection: (key, part) => env.slots[key + '|' + part]?.project?.(),
        rerender: function (slotEl, key, part) {
          var fn = env.slots[key + '|' + part];
          if (fn) slotEl.innerHTML = fn();
          else slotEl.innerHTML = rich(HL.slotText(slotEl), HL.readRanges(env.cfg.getState(), key, part));
        }
      });
    }

    if (cfg.enableExpAnnotator && global.ZZTextAnnotator) {
      env.explanations = new Map();
      env.detachAnnotations = global.ZZTextAnnotator.bind(container, '.qz-exp [data-ta-exp]',
        slot => expData(env, slot.dataset.taExp, slot), 'lecture');
      if (cfg.moduleId === 'moni' && global.ZZMarginNotes) {
        env.detachMargins = attachExplanationMargins(container, env);
      }
    }

    var lightboxEl = null;
    var lightboxTrigger = null;

    function syncZoomBodyClass() {
      if (!doc.body) return;
      var hasZoom = !!lightboxEl || !!container.querySelector('.qz-fig.is-zoomed');
      doc.body.classList.toggle('qz-zoom-open', hasZoom);
      global.ZZShell?.draw?.remeasure?.();
    }

    function closeLightbox() {
      if (!lightboxEl) return false;
      var el = lightboxEl;
      var trigger = lightboxTrigger;
      lightboxEl = null;
      lightboxTrigger = null;
      if (el.parentNode) el.parentNode.removeChild(el);
      if (trigger && trigger.removeAttribute) trigger.removeAttribute('aria-expanded');
      syncZoomBodyClass();
      if (trigger && trigger.isConnected && typeof trigger.focus === 'function') {
        try { trigger.focus({ preventScroll: true }); } catch (_) { try { trigger.focus(); } catch (__) {} }
      }
      return true;
    }

    function closeZoom() {
      var closed = closeLightbox();
      var open = container.querySelectorAll('.qz-fig.is-zoomed');
      for (var i = 0; i < open.length; i++) {
        open[i].classList.remove('is-zoomed');
        closed = true;
      }
      syncZoomBodyClass();
      return closed;
    }

    function openImageLightbox(src, alt, trigger) {
      var cleanSrc = safeImgSrc(src);
      if (!cleanSrc) return;
      closeZoom();
      var lb = doc.createElement('div');
      lb.className = 'qz-lightbox';
      lb.setAttribute('role', 'dialog');
      lb.setAttribute('aria-modal', 'true');
      lb.setAttribute('aria-label', alt ? (alt + ' 放大预览') : '图片放大预览');
      lb.innerHTML =
        '<button type="button" class="qz-lightbox-close" data-qz-lb-close aria-label="关闭大图">×</button>' +
        '<div class="qz-lightbox-stage">' +
          '<img class="qz-lightbox-img" src="' + esc(cleanSrc) + '" alt="' + esc(alt || '') + '">' +
          '<div class="qz-lightbox-bar">' +
            (alt ? '<span class="qz-lightbox-cap">' + esc(alt) + '</span>' : '') +
            '<span class="qz-lightbox-tip">点击遮罩或按 Esc 关闭</span>' +
          '</div>' +
        '</div>';
      const preview = lb.querySelector('.qz-lightbox-img');
      const option = trigger?.hasAttribute('data-qz-opt-zoom');
      function fitPreview() {
        const w = preview.naturalWidth, h = preview.naturalHeight;
        if (!w || !h) return;
        // 低分辨率公式最多放大三倍，宽表保留更多横向阅读空间。
        const target = option ? 420 : w < 420 ? 640 : 1120;
        preview.style.setProperty('--qz-preview-w', Math.max(w, Math.min(target, 3 * w)) + 'px');
        preview.style.setProperty('--qz-ar', w / h);
      }
      if (preview.complete) fitPreview();
      else preview.addEventListener('load', fitPreview, { once: true });
      lb.addEventListener('click', function (ev) {
        var t = ev.target;
        if (t === lb || t === preview || t.closest?.('[data-qz-lb-close], .qz-lightbox-stage')) {
          ev.preventDefault();
          ev.stopPropagation();
          closeLightbox();
        }
      });
      var host = doc.body || container;
      host.appendChild(lb);
      lightboxEl = lb;
      lightboxTrigger = trigger || null;
      if (lightboxTrigger && lightboxTrigger.setAttribute) lightboxTrigger.setAttribute('aria-expanded', 'true');
      syncZoomBodyClass();
      var closeBtn = lb.querySelector('.qz-lightbox-close');
      if (closeBtn && typeof closeBtn.focus === 'function') {
        try { closeBtn.focus({ preventScroll: true }); } catch (_) { try { closeBtn.focus(); } catch (__) {} }
      }
    }

    function triggerFigZoom(fig) {
      if (!fig || !container.contains(fig)) return;
      var imgSrc = fig.getAttribute('data-qz-zoom-src');
      if (imgSrc) {
        openImageLightbox(imgSrc, fig.getAttribute('data-qz-zoom-alt') || '', fig);
        return;
      }
      fig.classList.toggle('is-zoomed');
      syncZoomBodyClass();
    }

    function onClickCapture(e) {
      var optZoom = e.target && e.target.closest ? e.target.closest('[data-qz-opt-zoom]') : null;
      if (!optZoom || !container.contains(optZoom)) return;
      e.preventDefault();
      e.stopPropagation();
      openImageLightbox(optZoom.getAttribute('data-qz-zoom-src'), optZoom.getAttribute('data-qz-zoom-alt') || '', optZoom);
    }

    function onClick(e) {
      const remove = e.target.closest?.('[data-qz-remove-tbl]');
      if (remove && container.contains(remove)) {
        removeTableHistory(remove, env);
        return;
      }
      var fig = e.target && e.target.closest ? e.target.closest('[data-qz-zoom]') : null;
      if (!fig || !container.contains(fig)) return;
      triggerFigZoom(fig);
    }

    function onKey(e) {
      if (e.key === 'Escape') {
        if (closeZoom()) {
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }
      if (e.key === 'Enter' || e.key === ' ') {
        var target = e.target;
        if (!target || !target.closest) return;
        var optZoom = target.closest('[data-qz-opt-zoom]');
        if (optZoom && container.contains(optZoom)) {
          e.preventDefault();
          e.stopPropagation();
          openImageLightbox(optZoom.getAttribute('data-qz-zoom-src'), optZoom.getAttribute('data-qz-zoom-alt') || '', optZoom);
          return;
        }
        if (target.matches && target.matches('[data-qz-zoom]') && container.contains(target)) {
          e.preventDefault();
          triggerFigZoom(target);
        }
      }
    }

    container.addEventListener('click', onClickCapture, true);
    container.addEventListener('click', onClick);
    doc.addEventListener('keydown', onKey, true);
    env.closeZoom = closeZoom;
    env.destroy = function () {
      env.detachMarks?.();
      closeZoom();
      container.removeEventListener('click', onClickCapture, true);
      container.removeEventListener('click', onClick);
      doc.removeEventListener('keydown', onKey, true);
      env.detachAnnotations?.();
      env.detachMargins?.();
      env.explanations?.clear();
      env.slots = {};
      if (HL) HL.detach(container);
      delete container.__qzEnv;
    };
    container.__qzEnv = env;
    return env;
  }

  function groupQuestions(questions, getMaterial) {
    if (DATA && typeof DATA.groupByMaterial === 'function') {
      return DATA.groupByMaterial(questions, typeof getMaterial === 'function' ? getMaterial : function () { return null; });
    }
    var byMat = Object.create(null);
    var out = [];
    questions.forEach(function (q) {
      var mid = str(q.materialId) || null;
      if (!mid) { out.push({ key: q.id, materialId: null, material: null, questions: [q] }); return; }
      if (!byMat[mid]) {
        byMat[mid] = { key: mid, materialId: mid, material: typeof getMaterial === 'function' ? getMaterial(mid) : null, questions: [] };
        out.push(byMat[mid]);
      }
      byMat[mid].questions.push(q);
    });
    return out;
  }

  function stateOf(cfg) {
    var st = cfg && typeof cfg.getState === 'function' ? cfg.getState() : null;
    return isObj(st) ? st : {};
  }

  function restoreWrong(cfg, qid, snapshot) {
    if (typeof cfg.restore === 'function') return cfg.restore(qid, snapshot);
    if (!ST) return false;
    var ok = ST.restoreWrong(stateOf(cfg), qid, snapshot);
    if (ok && typeof cfg.save === 'function') cfg.save();
    return ok;
  }

  // ---------- 会话（practice / exam） ----------

  /**
   * @param {Element} container
   * @param {object} config
   *   mode            'practice' | 'exam'
   *   getState ()     当前 state
   *   record (qid, picked, ok, ctx) → recordAnswer 结果（内部已保存）
   *   restore (qid, snapshot)       可选，撤回「已掌握」用
   *   save ()                       高亮等改动后保存
   *   getMaterial (materialId)      可选
   *   inWrongBook                   错题本内重做
   *   startUnanswered               不回显历史作答
   *   title / paperId / timeLimitMs / now ()  模考用
   *   addSession (session)          可选，默认直接写入 state.sessions
   *   onAnswered (info) / onSubmit (report, session) / onRestart ()
   */
  function createSession(container, config) {
    var cfg = config || {};
    var mode = cfg.mode === 'exam' ? 'exam' : 'practice';
    var env = getEnv(container, cfg);
    var canon = typeof cfg.canonical === 'function'
      ? cfg.canonical
      : function (id) { return DATA && cfg.moduleId ? DATA.canonical(cfg.moduleId, id) : str(id); };
    var doc = container.ownerDocument || global.document;

    var questions = [];
    var byId = {};
    var noOf = {};
    var groups = [];
    // 以下映射的键是题目 ID，用无原型对象，避免 constructor / toString 之类的 ID 命中 Object.prototype
    var answered = Object.create(null);   // qid -> { picked, ok, r, tip }
    var picks = Object.create(null);
    var flags = Object.create(null);
    var submitted = false;
    var confirmSubmit = false;
    var unansweredAdded = false;
    var onlyWrong = false;
    var orderMode = cfg.orderMode === 'cat' ? 'cat' : 'seq';
    var sheetCollapsed = false;
    var durMenuOpen = false;
    var report = null;
    var timeLimitMs = typeof cfg.timeLimitMs === 'number' && cfg.timeLimitMs > 0 ? cfg.timeLimitMs : DEFAULT_TIME_LIMIT_MS;
    var elapsedMs = 0;
    var runningSince = null;
    var paused = false;
    env.paused = () => paused;
    var countUp = false;
    var endedAt = 0;
    var finalDurMs = 0;
    var timer = null;
    var shellTimer = mode === 'exam' && global.ZZShell?.timer;
    var examAdapter = {
      get: function () {
        return { elapsedMs: currentElapsedMs(), limitMs: timeLimitMs, countUp: countUp, paused: paused,
          submitted: submitted, running: !paused && !submitted, allowDurationAdjust: cfg.allowDurationAdjust };
      },
      togglePause: togglePause,
      setCountUp: function (up) {
        if (submitted) return;
        countUp = !!up;
        durMenuOpen = false;
        draft();
        refreshBar();
      },
      setMinutes: setDurationMinutes,
      expire: submit
    };
    var materialObserver = mode === 'exam' && global.ResizeObserver
      ? new global.ResizeObserver(function (entries) {
          entries.forEach(function (entry) { measureMaterial(entry.target); });
        }) : null;

    function measureMaterial(mat) {
      mat.classList.toggle('is-sticky', mat.scrollHeight <= global.innerHeight * 0.38);
    }

    function measureMaterials() {
      if (mode !== 'exam' || !root.querySelectorAll) return;
      root.querySelectorAll('.qz-mat').forEach(function (mat) {
        measureMaterial(mat);
        if (materialObserver) materialObserver.observe(mat);
      });
    }
    if (mode === 'exam') global.addEventListener?.('resize', measureMaterials);
    // 练习模式默认回显历史作答（「重做本题」可清掉）；错题本重做与调配卷从空白开始
    var startUnanswered = cfg.startUnanswered === true || !!cfg.inWrongBook;

    if (mode === 'exam' && doc.body) doc.body.classList.add('qz-exam-active');

    var root = doc.createElement('div');
    root.className = 'qz-session qz-mode-' + mode;
    container.appendChild(root);

    function now() {
      return typeof cfg.now === 'function' ? cfg.now() : Date.now();
    }

    function getMat(mid) {
      return typeof cfg.getMaterial === 'function' ? cfg.getMaterial(mid) : null;
    }

    function visibleQuestions() {
      if (!onlyWrong) return questions;
      return questions.filter(function (q) {
        var a = answered[q.id];
        return !!a && !a.ok;   // 只看错题：未作答的题不算错题
      });
    }

    function viewOf(q) {
      var a = answered[q.id];
      var pending = mode === 'exam' && !submitted;
      var v = {
        no: noOf[q.id],
        catLabel: CATS ? CATS.labelOf(q.cat, q.sub) : str(q.cat),
        revealed: false,
        picked: '',
        ok: false,
        unanswered: false,
        badge: null,
        flagged: !!flags[q.id],
        examPending: pending,
        canRedo: mode === 'practice',
        tip: null
      };
      if (a) {
        v.revealed = true;
        v.picked = a.picked;
        v.ok = a.ok;
        v.unanswered = !a.picked;
        v.tip = a.tip || null;
      } else if (pending) {
        v.picked = picks[q.id] || '';
      } else if (mode === 'exam') {
        v.revealed = true;
        v.unanswered = true;
      }
      if (v.revealed || mode === 'practice') v.badge = badgeFor(stateOf(cfg), q.id);
      return v;
    }

    function renderGroupBlock(list) {
      var html = '';
      groupQuestions(list, getMat).forEach(function (g) {
        // 每个材料组独立成块：sticky 材料只在组内吸顶，被下一组的材料自然顶走
        html += '<section class="qz-group">';
        if (g.material) html += materialHtml(g.material, { count: g.questions.length }, env);
        g.questions.forEach(function (q) { html += questionHtml(q, viewOf(q), env); });
        html += '</section>';
      });
      return html;
    }

    function listHtml() {
      env.slots = {};
      var vis = visibleQuestions();
      if (!vis.length) return '<div class="qz-empty">没有符合条件的题目</div>';
      if (mode === 'exam' && orderMode === 'cat') {
        var byCat = Object.create(null);
        vis.forEach(function (q) {
          var k = str(q.cat) || 'other';
          if (!byCat[k]) byCat[k] = [];
          byCat[k].push(q);
        });
        var catIds = Object.keys(byCat).sort(function (a, b) { return orderOf(a) - orderOf(b); });
        var html = '';
        catIds.forEach(function (cid) {
          var list = byCat[cid];
          var label = CATS ? CATS.getLabel(cid) : cid;
          html += '<section class="qz-cat-section" data-qz-cat-sec="' + esc(cid) + '">' +
            '<header class="qz-cat-section-head">' +
            '<span class="qz-cat-section-title">' + esc(label) + '</span>' +
            '<span class="qz-cat-section-count">' + list.length + ' 题</span>' +
            '</header>' +
            renderGroupBlock(list) +
            '</section>';
        });
        return html;
      }
      return renderGroupBlock(vis);
    }

    function counts() {
      var answeredCount = 0;
      var flaggedCount = 0;
      if (mode === 'exam' && !submitted) {
        answeredCount = questions.filter(function (q) { return !!picks[q.id]; }).length;
        flaggedCount = questions.filter(function (q) { return !!flags[q.id]; }).length;
      } else {
        answeredCount = questions.filter(function (q) { return !!answered[q.id]; }).length;
      }
      return { answered: answeredCount, flagged: flaggedCount, total: questions.length };
    }

    function sheetHtml() {
      var c = counts();
      var cells = '';
      questions.forEach(function (q, i) {
        var isAnswered = submitted ? !!answered[q.id] : !!picks[q.id];
        var cls = 'qz-sheet-cell' + (isAnswered ? ' is-answered' : ' is-blank') + (flags[q.id] ? ' is-flagged' : '');
        var res = '';
        if (submitted && answered[q.id]) {
          cls += answered[q.id].ok ? ' is-ok' : ' is-err';
          res = answered[q.id].ok ? '✓' : '✕';
        }
        cells += '<button type="button" class="' + cls + '" data-qz-jump="' + esc(q.id) + '" aria-label="第 ' + (i + 1) + ' 题' + (isAnswered ? '，已答' : '，未答') + (flags[q.id] ? '，已标记' : '') + (res ? (res === '✓' ? '，回答正确' : '，回答错误') : '') + '">' + (i + 1) + '<span class="qz-sheet-mark" aria-hidden="true">' + res + '</span></button>';
      });
      return '<div class="qz-sheet-head"><span class="qz-sheet-title">答题卡</span><span class="qz-sheet-stat">已答 <b>' + c.answered + '</b> / ' + c.total + '</span>' +
        '<button type="button" class="qz-sheet-close" data-qz-act="sheet-close" aria-label="关闭答题卡">关闭</button></div>' +
        '<div class="qz-sheet-grid">' + cells + '</div>' +
        '<div class="qz-sheet-legend"><span class="qz-legend is-answered">已答</span><span class="qz-legend is-blank">未答</span><span class="qz-legend is-flagged">标记</span>' +
        (submitted ? '<span class="qz-legend is-ok">正确</span><span class="qz-legend is-err">错误</span>' : '') + '</div>';
    }

    function currentElapsedMs() {
      if (submitted) return finalDurMs;
      return elapsedMs + (!paused && runningSince !== null ? Math.max(0, now() - runningSince) : 0);
    }

    function remainingMs() {
      return timeLimitMs - currentElapsedMs();
    }

    function durationMinutes() {
      return Math.max(1, Math.min(180, Math.round(timeLimitMs / 60000)));
    }

    function draft() {
      if (cfg.onDraft) {
        var elap = currentElapsedMs();
        cfg.onDraft({
          picks: picks,
          flags: flags,
          startedAt: now() - elap,
          elapsedMs: elap,
          timeLimitMs: timeLimitMs,
          countUp: countUp,
          paused: paused
        });
      }
    }

    function clockText() {
      if (submitted) return fmtDuration(finalDurMs);
      if (countUp) return fmtDuration(currentElapsedMs());
      return fmtDuration(Math.max(0, remainingMs()));
    }

    function barHtml() {
      var c = counts();
      var totalN = c.total;
      var statusHtml = submitted
        ? '<span class="qz-exam-state">已交卷</span>'
        : '<span class="qz-exam-progress">已答 <b>' + c.answered + '</b> / ' + totalN + (c.flagged ? ' · 标记 ' + c.flagged : '') + '</span>';

      var backHtml = typeof cfg.onBack === 'function'
        ? '<button type="button" class="qz-exam-back" data-qz-act="exam-back">' + esc(cfg.backLabel || '← 返回') + '</button>'
        : '';

      var orderSwitchHtml = cfg.allowOrderSwitch === false ? '' : (
        '<div class="qz-seg" role="group" aria-label="当前试卷题目排序">' +
        '<button type="button" class="qz-seg-btn' + (orderMode === 'seq' ? ' is-active' : '') + '" data-qz-act="order-seq" aria-pressed="' + (orderMode === 'seq' ? 'true' : 'false') + '">按 1-' + totalN + ' 题序</button>' +
        '<button type="button" class="qz-seg-btn' + (orderMode === 'cat' ? ' is-active' : '') + '" data-qz-act="order-cat" aria-pressed="' + (orderMode === 'cat' ? 'true' : 'false') + '">按分类查看</button>' +
        '</div>'
      );

      var mins = durationMinutes();
      var durCtrlHtml = (!shellTimer && !submitted && !countUp && cfg.allowDurationAdjust !== false) ? (
        '<div class="qz-dur-ctrl">' +
        '<label class="qz-dur-input-wrap" title="可自定义倒计时分钟数（1-180分钟）">' +
        '<input type="number" class="qz-dur-input" data-qz-dur-input min="1" max="180" step="1" value="' + mins + '" aria-label="倒计时分钟数">' +
        '<span class="qz-dur-unit">分</span>' +
        '</label>' +
        '<button type="button" class="qz-dur-preset-btn" data-qz-act="dur-toggle" aria-expanded="' + (durMenuOpen ? 'true' : 'false') + '" aria-label="快捷选择时长">▾</button>' +
        (durMenuOpen ? (
          '<div class="qz-dur-menu" role="menu" aria-label="快捷倒计时">' +
          [30, 45, 60, 90, 120].map(function (m) {
            return '<button type="button" class="qz-dur-opt' + (m === mins ? ' is-active' : '') + '" data-qz-act="dur-preset" data-qz-mins="' + m + '">' + m + ' 分钟</button>';
          }).join('') +
          '</div>'
        ) : '') +
        '</div>'
      ) : '';

      var timerHtml = shellTimer ? '' : '<div class="qz-timer-cluster">' +
        '<div class="qz-exam-timer' + (!submitted && !countUp && remainingMs() < 5 * 60 * 1000 ? ' is-low' : '') + (paused ? ' is-paused' : '') + '" data-qz-timer role="timer" aria-label="' + (countUp ? '已用时间' : '剩余时间') + '">' + clockText() + '</div>' +
        (submitted ? '' : (
          '<button type="button" class="qz-mini-pill' + (paused ? ' is-on' : '') + '" data-qz-act="pause" aria-pressed="' + (paused ? 'true' : 'false') + '">' + (paused ? '继续' : '暂停') + '</button>' +
          '<button type="button" class="qz-mini-pill" data-qz-act="clock">' + (countUp ? '倒计时' : '正计时') + '</button>' +
          durCtrlHtml
        )) +
        '</div>';

      var sheetToggleHtml = '<button type="button" class="qz-btn qz-btn-ghost qz-sheet-desktop-toggle" data-qz-act="sheet-collapse" aria-pressed="' + (sheetCollapsed ? 'true' : 'false') + '">' +
        (sheetCollapsed ? '展开答题卡' : '收起答题卡') + '</button>';

      var submitHtml = submitted ? '' : (
        '<button type="button" class="qz-btn qz-btn-primary" data-qz-act="submit">' +
        (confirmSubmit ? '还有 ' + (totalN - c.answered) + ' 题未答，确认交卷' : '交卷') + '</button>'
      );

      var subNote = cfg.subtitleNote ? '<div class="qz-exam-subnote">' + esc(cfg.subtitleNote) + '</div>' : '';

      return '<div class="qz-exam-bar">' +
        '<div class="qz-exam-bar-left">' +
          backHtml +
          '<div class="qz-exam-title-group">' +
            '<div class="qz-exam-title">' + esc(cfg.title || '全真模考') + '</div>' +
            statusHtml +
          '</div>' +
        '</div>' +
        '<div class="qz-exam-bar-right">' +
          orderSwitchHtml +
          timerHtml +
          sheetToggleHtml +
          submitHtml +
        '</div>' +
        subNote +
        '</div>';
    }

    function render() {
      var html;
      if (mode === 'exam') {
        html = barHtml() +
          '<div class="qz-exam-body' + (sheetCollapsed ? ' is-sheet-collapsed' : '') + '"><div class="qz-list">' +
          (submitted && report ? reportHtml(report, { onlyWrong: onlyWrong, unansweredAdded: unansweredAdded }) : '') +
          listHtml() + '</div>' +
          '<aside class="qz-sheet" aria-label="答题卡">' + sheetHtml() + '</aside></div>' +
          '<div class="qz-sheet-bar"><span class="qz-sheet-bar-stat" data-qz-bar-stat>已答 ' + counts().answered + ' / ' + counts().total + '</span>' +
          '<button type="button" class="qz-btn qz-btn-ghost" data-qz-act="sheet-toggle" aria-expanded="false">答题卡</button></div>';
      } else {
        html = '<div class="qz-list">' + listHtml() + '</div>';
      }
      materialObserver?.disconnect();
      root.innerHTML = html;
      measureMaterials();
    }

    function findCard(qid) {
      var cards = root.querySelectorAll('[data-qz-qid]');
      for (var i = 0; i < cards.length; i++) {
        if (cards[i].getAttribute('data-qz-qid') === qid) return cards[i];
      }
      return null;
    }

    function refreshCard(qid) {
      var q = byId[qid];
      var old = findCard(qid);
      if (!q || !old) return;
      var active = doc.activeElement;
      var hadFocus = !!active && old.contains(active);
      var focusOpt = hadFocus && active.getAttribute ? active.getAttribute('data-qz-opt') : null;
      var tmp = doc.createElement('div');
      tmp.innerHTML = questionHtml(q, viewOf(q), env);
      var next = tmp.firstChild;
      old.parentNode.replaceChild(next, old);
      if (!hadFocus || !next.focus) return;
      // 焦点留在刚点的那个选项上（键盘用户不必重新 Tab 一遍），否则落在卡片上
      var target = focusOpt ? next.querySelector('[data-qz-opt="' + focusOpt + '"]') : null;
      (target || next).focus({ preventScroll: true });
    }

    function refreshBar() {
      if (mode !== 'exam') return;
      var bar = root.querySelector('.qz-exam-bar');
      if (bar) {
        var fresh = doc.createElement('div');
        fresh.innerHTML = barHtml();
        bar.parentNode.replaceChild(fresh.firstChild, bar);
      }
      var stat = root.querySelector('[data-qz-bar-stat]');
      if (stat) stat.textContent = '已答 ' + counts().answered + ' / ' + counts().total;
    }

    function refreshSheet() {
      if (mode !== 'exam') return;
      var sheet = root.querySelector('.qz-sheet');
      if (sheet) sheet.innerHTML = sheetHtml();
      refreshBar();
    }

    function answer(qid, letter) {
      var q = byId[qid];
      if (!q) return;
      if (mode === 'exam') {
        if (submitted) return;
        if (!countUp && !paused && remainingMs() <= 0) { submit(); return; }
        picks[qid] = letter;
        draft();
        confirmSubmit = false;
        refreshCard(qid);
        refreshSheet();
        return;
      }
      if (answered[qid]) return;
      var ok = grade(effectiveQuestion(q, cfg), letter);
      var r = typeof cfg.record === 'function' ? cfg.record(qid, letter, ok, { inWrongBook: !!cfg.inWrongBook }) : null;
      answered[qid] = { picked: letter, ok: ok, r: r, tip: r && r.clearedInWrongBook ? 'mastered' : null };
      refreshCard(qid);
      if (typeof cfg.onAnswered === 'function') cfg.onAnswered({ qid: qid, picked: letter, ok: ok, result: r });
    }

    var submittedId;
    function calculateReport() {
      report = buildReport(questions, function (q) {
        var a = answered[q.id];
        return a ? { answered: true, ok: a.ok } : { answered: false, ok: false };
      }, finalDurMs, cfg.title);

      if (typeof cfg.score === 'function') {
        var weighted = cfg.score(report);
        report.score = weighted.score;
        report.maxScore = weighted.maxScore;
      }
      var groupsOut = Object.create(null);
      report.groups.forEach(function (g) { groupsOut[g.id] = { total: g.total, correct: g.correct }; });
      var byCatOut = Object.create(null);
      report.byCat.forEach(function (c) { byCatOut[c.id] = { total: c.total, correct: c.correct }; });
      return { groupsOut, byCatOut };
    }

    function submit() {
      if (submitted || mode !== 'exam') return null;
      global.ZZKnowledge?.beforeSubmit();
      var elap = currentElapsedMs();
      finalDurMs = countUp ? elap : Math.min(elap, timeLimitMs);
      submitted = true;
      paused = false;
      durMenuOpen = false;
      endedAt = now();
      stopTimer();
      questions.forEach(function (q) {
        var p = picks[q.id];
        if (!p) return;
        var ok = grade(effectiveQuestion(q, cfg), p);
        answered[q.id] = { picked: p, ok: ok, r: typeof cfg.record === 'function' ? cfg.record(q.id, p, ok, { inWrongBook: false }) : null, tip: null };
      });
      var { groupsOut, byCatOut } = calculateReport();
      var session = {
        id: 's' + endedAt + '-' + Math.floor(Math.random() * 1e6).toString(36),
        paperId: str(cfg.paperId),
        title: str(cfg.title),
        t: endedAt,
        dur: finalDurMs,
        total: report.total,
        correct: report.correct,
        score: report.score,
        maxScore: report.maxScore || 100,
        groups: groupsOut,
        byCat: byCatOut
      };
      submittedId = session.id;
      if (typeof cfg.addSession === 'function') cfg.addSession(session);
      else {
        var st = stateOf(cfg);
        if (ST && Array.isArray(st.sessions)) st.sessions = ST.normalizeState({ sessions: [session].concat(st.sessions) }).sessions;
        else if (Array.isArray(st.sessions)) st.sessions = [session].concat(st.sessions).slice(0, 20);
        if (typeof cfg.save === 'function') cfg.save();
      }
      render();
      if (typeof cfg.onSubmit === 'function') cfg.onSubmit(report, session);
      return report;
    }

    function tick() {
      var el = root.querySelector('[data-qz-timer]');
      if (!el || submitted || paused) return;
      el.textContent = clockText();
      if (!countUp) {
        var left = remainingMs();
        el.classList.toggle('is-low', left < 5 * 60 * 1000);
        if (left <= 0) submit();
      } else {
        el.classList.remove('is-low');
      }
    }

    function startTimer() {
      stopTimer();
      if (shellTimer || mode !== 'exam' || paused || submitted || typeof global.setInterval !== 'function') return;
      timer = global.setInterval(tick, 1000);
    }

    function stopTimer() {
      if (timer) { global.clearInterval(timer); timer = null; }
    }

    function togglePause() {
      if (submitted || mode !== 'exam') return;
      if (paused) {
        paused = false;
        runningSince = now();
        startTimer();
      } else {
        elapsedMs = currentElapsedMs();
        runningSince = null;
        paused = true;
        stopTimer();
      }
      draft();
      refreshBar();
    }

    function setDurationMinutes(mins) {
      if (submitted || mode !== 'exam') return;
      var m = Math.round(Number(mins));
      if (!isFinite(m) || m < 1) m = 1;
      if (m > 180) m = 180;
      timeLimitMs = m * 60 * 1000;
      if (currentElapsedMs() >= timeLimitMs) {
        elapsedMs = 0;
        runningSince = paused ? null : now();
      }
      countUp = false;
      durMenuOpen = false;
      draft();
      refreshBar();
    }

    function setOrderMode(nextMode) {
      var next = nextMode === 'cat' ? 'cat' : 'seq';
      if (orderMode === next) return;
      orderMode = next;
      render();
    }

    function restart() {
      if (typeof cfg.onRestart === 'function') {
        cfg.onRestart();
        return;
      }
      resetState();
      render();
      if (root.scrollIntoView) root.scrollIntoView({ block: 'start' });
    }

    function prefill() {
      if (startUnanswered) return;
      var ans = stateOf(cfg).ans || {};
      questions.forEach(function (q) {
        var a = hasOwn(ans, q.id) ? ans[q.id] : null;
        if (!a || !a.c) return;
        answered[q.id] = { picked: a.c, ok: !!a.ok, r: null, tip: null };
      });
    }

    function resetState() {
      answered = Object.create(null);
      picks = Object.create(null);
      flags = Object.create(null);
      submitted = false;
      confirmSubmit = false;
      unansweredAdded = false;
      onlyWrong = false;
      durMenuOpen = false;
      report = null;
      timeLimitMs = typeof cfg.timeLimitMs === 'number' && cfg.timeLimitMs > 0 ? cfg.timeLimitMs : DEFAULT_TIME_LIMIT_MS;
      elapsedMs = 0;
      paused = false;
      countUp = false;
      runningSince = now();
      if (mode === 'exam' && cfg.resume) {
        var prior = cfg.resume;
        cfg.resume = null;
        if (typeof prior.timeLimitMs === 'number' && prior.timeLimitMs >= 60000) timeLimitMs = prior.timeLimitMs;
        if (typeof prior.elapsedMs === 'number' && isFinite(prior.elapsedMs) && prior.elapsedMs >= 0) {
          elapsedMs = prior.elapsedMs;
        } else if (Number(prior.startedAt) > 0) {
          elapsedMs = Math.max(0, now() - Number(prior.startedAt));
        }
        countUp = !!prior.countUp;
        paused = !!prior.paused;
        runningSince = paused ? null : now();
        questions.forEach(function (q) {
          if (prior.picks && hasOwn(prior.picks, q.id) && /^[A-D]$/.test(prior.picks[q.id])) picks[q.id] = prior.picks[q.id];
          if (prior.flags && prior.flags[q.id] === true) flags[q.id] = true;
        });
      }
      if (mode === 'exam') draft();
      endedAt = 0;
      finalDurMs = 0;
      if (mode === 'practice') prefill();   // 模考必须从空白开始，绝不回填历史作答（会泄题）
      if (shellTimer) shellTimer.bindExam(examAdapter, { title: cfg.title });
      else startTimer();
    }

    function jumpTo(qid) {
      var card = findCard(qid);
      if (!card) return;
      if (card.scrollIntoView) card.scrollIntoView({ block: 'center', behavior: 'smooth' });
      card.classList.add('is-flash');
      global.setTimeout(function () { card.classList.remove('is-flash'); }, 1200);
    }

    function doAct(name, el) {
      var qid = el.getAttribute('data-qz-qid');
      switch (name) {
        case 'redo':
          if (mode !== 'practice' || !qid) return;
          delete answered[qid];
          refreshCard(qid);
          return;
        case 'undo-clear': {
          var a = answered[qid];
          if (!a || !a.r || !a.r.prevWrong) return;
          restoreWrong(cfg, qid, a.r.prevWrong);
          a.tip = 'undone';
          refreshCard(qid);
          return;
        }
        case 'tip-dismiss':
          if (answered[qid]) { answered[qid].tip = null; refreshCard(qid); }
          return;
        case 'clock':
          examAdapter.setCountUp(!countUp);
          return;
        case 'pause':
          examAdapter.togglePause();
          return;
        case 'dur-toggle':
          durMenuOpen = !durMenuOpen;
          refreshBar();
          return;
        case 'dur-preset':
          examAdapter.setMinutes(el.getAttribute('data-qz-mins'));
          return;
        case 'order-seq':
          setOrderMode('seq');
          return;
        case 'order-cat':
          setOrderMode('cat');
          return;
        case 'exam-back':
          if (typeof cfg.onBack === 'function') cfg.onBack();
          return;
        case 'sheet-collapse': {
          sheetCollapsed = !sheetCollapsed;
          var exBody = root.querySelector('.qz-exam-body');
          if (exBody) exBody.classList.toggle('is-sheet-collapsed', sheetCollapsed);
          refreshBar();
          return;
        }
        case 'flag':
          if (mode !== 'exam' || submitted || !qid) return;
          flags[qid] = !flags[qid];
          draft();
          refreshCard(qid);
          refreshSheet();
          return;
        case 'submit':
          if (submitted) return;
          if (!confirmSubmit && counts().answered < counts().total) {
            confirmSubmit = true;
            refreshSheet();
            return;
          }
          submit();
          return;
        case 'only-wrong':
          onlyWrong = !onlyWrong;
          render();
          return;
        case 'restart':
          restart();
          return;
        case 'add-unanswered':
          if (!submitted || unansweredAdded) return;
          unansweredAdded = true;
          questions.forEach(function (q) {
            if (answered[q.id]) return;
            var r = typeof cfg.record === 'function' ? cfg.record(q.id, '', false, { inWrongBook: false }) : null;
            answered[q.id] = { picked: '', ok: false, r: r, tip: null };
          });
          render();
          return;
        case 'mat-toggle':
          toggleMaterial(el);
          return;
        case 'sheet-toggle': {
          var exam = root.querySelector('.qz-exam-body');
          var open = exam ? exam.classList.toggle('is-sheet-open') : false;
          el.setAttribute('aria-expanded', open ? 'true' : 'false');
          return;
        }
        case 'sheet-close': {
          var ex = root.querySelector('.qz-exam-body');
          if (ex) ex.classList.remove('is-sheet-open');
          return;
        }
        default:
          return;
      }
    }

    function onClick(e) {
      var t = e.target;
      if (!t || !t.closest) return;
      if (HL && HL.isMarkTarget(t)) return;           // 点高亮 = 移除高亮，不作答
      if (t.closest('[data-qz-opt-zoom]') || t.closest('[data-qz-zoom]')) return;
      var edit = t.closest('[data-mcq-edit]');
      if (edit && (mode !== 'exam' || submitted)) {
        const id = edit.closest('article[data-qz-qid]').dataset.qzQid;
        editQuestion(edit, byId[id], cfg, current => {
          if (!answered[id] && cfg.lastPick?.()) answered[id] = { picked: cfg.lastPick() };
          const a = answered[id];
          if (a) {
            a.ok = grade(current, a.picked);
            a.tip = a.r = null;
          }
          if (mode !== 'exam') return refreshCard(id);
          const { groupsOut, byCatOut } = calculateReport();
          const saved = stateOf(cfg).sessions?.find(s => s.id === submittedId);
          if (saved) Object.assign(saved, { correct: report.correct, score: report.score, groups: groupsOut, byCat: byCatOut });
          render();
        });
        return;
      }
      var opt = t.closest('[data-qz-opt]');
      if (opt) {
        if (HL && HL.wasDrag()) return;                // 拖选文字后的松手不算作答
        var card = opt.closest('[data-qz-qid]');
        if (card) answer(card.getAttribute('data-qz-qid'), opt.getAttribute('data-qz-opt'));
        return;
      }
      var act = t.closest('[data-qz-act]');
      if (act && root.contains(act)) {
        doAct(act.getAttribute('data-qz-act'), act);
        return;
      }
      if (durMenuOpen && !t.closest('.qz-dur-ctrl')) {
        durMenuOpen = false;
        refreshBar();
      }
      var jump = t.closest('[data-qz-jump]');
      if (jump && root.contains(jump)) {
        jumpTo(jump.getAttribute('data-qz-jump'));
        var exam = root.querySelector('.qz-exam-body');
        if (exam) exam.classList.remove('is-sheet-open');
      }
    }

    function onChange(e) {
      var t = e.target;
      if (!t || !t.matches || !t.matches('[data-qz-dur-input]')) return;
      setDurationMinutes(t.value);
    }

    function onKeyDown(e) {
      var t = e.target;
      if (e.key === 'Enter' && t && t.matches && t.matches('[data-qz-dur-input]')) {
        e.preventDefault();
        setDurationMinutes(t.value);
      }
    }

    root.addEventListener('click', onClick);
    root.addEventListener('change', onChange);
    root.addEventListener('keydown', onKeyDown);

    function setQuestions(list, opts) {
      var o = opts || {};
      questions = [];
      byId = Object.create(null);
      noOf = Object.create(null);
      // 题目按主 ID 归一（历史 / 重复题 ID → canonicalId），同一主 ID 只出现一次
      (Array.isArray(list) ? list : []).forEach(function (q) {
        if (!isObj(q) || !str(q.id)) return;
        var id = canon(q.id);
        if (!id || byId[id]) return;
        // 以主 ID 为准（别名题在此改名）：卡片、高亮槽位、作答记录与 state 键保持一致
        var cq = q.id === id ? q : Object.assign({}, q, { id: id });
        byId[id] = cq;
        noOf[id] = questions.length + 1;
        questions.push(cq);
      });
      groups = groupQuestions(questions, getMat);
      if (o.title) cfg.title = o.title;
      if (root.dataset) {
        var first = questions[0] || {};
        root.dataset.drawContext = cfg.paperId || mode;
        root.dataset.shellPage = [mode, cfg.paperId, first.cat, first.id, questions.length].join(':');
      }
      resetState();
      render();
      return session;
    }

    function destroy() {
      stopTimer();
      materialObserver?.disconnect();
      if (mode === 'exam') global.removeEventListener?.('resize', measureMaterials);
      if (shellTimer) shellTimer.unbindExam(examAdapter);
      root.removeEventListener('click', onClick);
      root.removeEventListener('change', onChange);
      root.removeEventListener('keydown', onKeyDown);
      if (mode === 'exam' && doc.body) doc.body.classList.remove('qz-exam-active');
      if (root.parentNode) root.parentNode.removeChild(root);
      if (env.owner === container) env.destroy();
    }

    var session = {
      mode: mode,
      root: root,
      setQuestions: setQuestions,
      render: render,
      submit: submit,
      restart: restart,
      destroy: destroy,
      getReport: function () { return report; },
      getClockSnapshot: function () { return mode === 'exam' ? examAdapter.get() : null; },
      isSubmitted: function () { return submitted; },
      remainingMs: function () { return submitted ? 0 : remainingMs(); },
      setOrderMode: setOrderMode,
      getOrderMode: function () { return orderMode; },
      setDurationMinutes: setDurationMinutes,
      getDurationMinutes: durationMinutes,
      togglePause: togglePause,
      isPaused: function () { return paused; },
      getProgress: function () {
        var c = counts();
        var correct = questions.filter(function (q) { return answered[q.id] && answered[q.id].ok; }).length;
        return { answered: c.answered, total: c.total, correct: correct };
      },
      getGroups: function () { return groups; }
    };
    return session;
  }

  // ---------- 自适应错题本 ----------

  /**
   * @param {Element} container
   * @param {object} config
   *   getState (), record (…), restore (…), save (), getQuestion (qid), getMaterial (mid)
   *   getGroupQuestions (q) → 同材料全部题（可选，用于整组重做）
   *   title（可选）
   * @returns {{render: function, destroy: function, startRedo: function(ids)}}
   */
  function renderWrongBook(container, config) {
    var cfg = config || {};
    var env = getEnv(container, cfg);
    var doc = container.ownerDocument || global.document;
    var view = 'list';
    var filterCat = '';
    var filterSub = '';
    var sort = 'twice';
    var expanded = Object.create(null);
    var session = null;
    var canon = typeof cfg.canonical === 'function'
      ? cfg.canonical
      : function (id) { return DATA && cfg.moduleId ? DATA.canonical(cfg.moduleId, id) : str(id); };

    container.innerHTML = '';
    var root = doc.createElement('div');
    root.className = 'qz-wb';
    container.appendChild(root);

    function entries() {
      var st = stateOf(cfg);
      var raw = ST
        ? ST.getActiveWrongEntries(st)
        : Object.keys(st.wrong || {}).filter(function (k) { return !st.wrong[k].cleared; }).map(function (k) { return { qid: k, w: st.wrong[k] }; });
      var out = Object.create(null);
      raw.forEach(function (e) {
        var id = canon(e.qid);
        var q = typeof cfg.getQuestion === 'function' ? cfg.getQuestion(id) : null;
        var prev = out[id];
        // 同一主 ID 只留一条（别名与主条目同时在错题本里时，保留错误次数更多的那条）
        if (prev && !(e.w.n > prev.w.n || (e.w.n === prev.w.n && e.w.l > prev.w.l))) return;
        out[id] = { qid: id, w: e.w, q: q || null, cat: q ? str(q.cat) : '', sub: q && q.sub ? str(q.sub) : '' };
      });
      return Object.keys(out).map(function (k) { return out[k]; });
    }

    function weight(w) {
      return (w.twice || w.n >= 2) ? 1 : 0;
    }

    function cmp(a, b) {
      if (sort === 'recent') return (b.w.l - a.w.l) || (b.w.n - a.w.n);
      if (sort === 'cat') {
        return (orderOf(a.cat) - orderOf(b.cat)) || (b.w.n - a.w.n) || (b.w.l - a.w.l);
      }
      return (weight(b.w) - weight(a.w)) || (b.w.n - a.w.n) || (b.w.l - a.w.l);
    }

    function countBy(list, key) {
      var out = Object.create(null);
      list.forEach(function (e) {
        var k = e[key];
        if (k) out[k] = (out[k] || 0) + 1;
      });
      return out;
    }

    function chipsHtml(items, current, attr) {
      var html = '';
      items.forEach(function (it) {
        html += '<button type="button" class="qz-wb-chip' + (it.id === current ? ' is-active' : '') + '" data-qz-wb-' + attr + '="' + esc(it.id) + '" aria-pressed="' + (it.id === current ? 'true' : 'false') + '">' +
          esc(it.title) + '<span class="qz-wb-chip-n">' + it.count + '</span></button>';
      });
      return html;
    }

    function itemHtml(e, index) {
      var w = e.w;
      var badge = ST ? ST.getWrongBadge(w) : '错题';
      var kind = (w.twice || w.n >= 2) ? 'twice' : 'once';
      var catLabel = CATS ? CATS.labelOf(e.cat, e.sub) : e.cat;
      var open = !!expanded[e.qid];
      var stem = e.q ? e.q.stem : '题目数据未加载（进入对应分类加载题库后即可查看）';
      var html = '<div class="qz-wb-item' + (kind === 'twice' ? ' is-twice' : '') + '" data-qz-wb-item="' + esc(e.qid) + '">' +
        '<button type="button" class="qz-wb-row" data-qz-act="wb-toggle" data-qz-qid="' + esc(e.qid) + '" aria-expanded="' + (open ? 'true' : 'false') + '">' +
        '<span class="qz-wb-no">' + index + '</span>' +
        (catLabel ? '<span class="qz-wb-cat">' + esc(catLabel) + '</span>' : '') +
        badgeHtml({ text: badge, kind: kind }) +
        '<span class="qz-wb-stem">' + esc(stem) + '</span>' +
        '<span class="qz-wb-meta">错 ' + w.n + ' 次</span>' +
        '</button>';
      if (open) {
        html += '<div class="qz-wb-detail">';
        if (e.q) {
          var ansMap = stateOf(cfg).ans || {};
          var a = hasOwn(ansMap, e.qid) ? ansMap[e.qid] : null;
          html += questionHtml(e.q, {
            no: index,
            catLabel: catLabel,
            revealed: true,
            picked: a ? a.c : '',
            ok: a ? !!a.ok : false,
            unanswered: !a,
            badge: { text: badge, kind: kind },
            flagged: false,
            examPending: false,
            canRedo: false,
            tip: null
          }, env);
          if (!e.q.materialId) {
            html += '<div class="qz-wb-detail-actions">' +
              '<button type="button" class="qz-btn qz-btn-primary qz-btn-sm" data-qz-act="wb-redo" data-qz-ids="' + esc(e.qid) + '">重做本题</button></div>';
          }
        }
        html += '</div>';
      }
      return html + '</div>';
    }

    /** 同材料的错题成组连续呈现：整组落在组内排名最高那题的位置，组内保持当前排序。 */
    function clusterByMaterial(sorted) {
      var out = [];
      var byMat = Object.create(null);
      sorted.forEach(function (e) {
        var mid = e.q && e.q.materialId ? str(e.q.materialId) : null;
        if (!mid) { out.push({ materialId: null, items: [e] }); return; }
        if (!byMat[mid]) { byMat[mid] = { materialId: mid, items: [] }; out.push(byMat[mid]); }
        byMat[mid].items.push(e);
      });
      return out;
    }

    function groupHtml(g, counter) {
      var html = '';
      if (!g.materialId) {
        g.items.forEach(function (e) { html += itemHtml(e, ++counter.n); });
        return html;
      }
      var first = g.items[0].q;
      var mat = typeof cfg.getMaterial === 'function' ? cfg.getMaterial(g.materialId) : null;
      var all = typeof cfg.getGroupQuestions === 'function' && first ? (cfg.getGroupQuestions(first) || []) : [];
      var members = all.length ? all : g.items.map(function (e) { return e.q; }).filter(Boolean);
      var groupTotal = members.length || g.items.length;
      // 只有拿到整组题目时才敢说「本材料共 N 问」，否则只报本组题数
      var totalLabel = all.length ? '本材料共 ' + groupTotal + ' 问' : '本组共 ' + groupTotal + ' 问';
      var matOpen = !!expanded['mat:' + g.materialId];
      var loaded = g.items.some(function (e) { return !!e.q; });
      html += '<section class="qz-wb-group" data-qz-wb-mat="' + esc(g.materialId) + '">' +
        '<header class="qz-wb-group-head">' +
        '<span class="qz-mat-tag">材料</span>' +
        '<span class="qz-wb-group-title">' + esc(mat && mat.title ? mat.title : '一材料多问') + '</span>' +
        '<span class="qz-wb-group-meta">' + g.items.length + ' 题错题 / ' + totalLabel + '</span>' +
        '<span class="qz-wb-group-actions">' +
        '<button type="button" class="qz-link" data-qz-act="wb-mat-toggle" data-qz-mat="' + esc(g.materialId) + '" aria-expanded="' + (matOpen ? 'true' : 'false') + '">' + (matOpen ? '收起材料' : '查看材料') + '</button>' +
        '<button type="button" class="qz-btn qz-btn-primary qz-btn-sm" data-qz-act="wb-redo" data-qz-ids="' + esc(members.map(function (q) { return q.id; }).join(',')) + '"' + (loaded ? '' : ' disabled') + '>重做本组（' + groupTotal + ' 问）</button>' +
        '</span></header>' +
        (matOpen ? (mat ? materialHtml(mat, { count: all.length ? groupTotal : 0 }, env) : '<p class="qz-note qz-wb-group-note">材料数据尚未加载，先进入对应分类刷一次即可显示。</p>') : '') +
        '<div class="qz-wb-group-items">';
      g.items.forEach(function (e) { html += itemHtml(e, ++counter.n); });
      return html + '</div></section>';
    }

    function listHtml() {
      env.slots = {};
      var all = entries();
      var total = all.length;
      if (total === 0) {
        return '<div class="qz-empty qz-wb-empty"><p class="qz-empty-title">目前没有待攻克错题，继续保持！</p>' +
          '<p class="qz-empty-sub">刷题时答错的题目会自动进入错题本；重做答对后自动移出。</p></div>';
      }
      var missing = all.filter(function (e) { return !e.q; }).length;
      var showFilters = total > WRONGBOOK_FILTER_THRESHOLD;
      var visible = all.filter(function (e) {
        if (filterCat && e.cat !== filterCat) return false;
        if (filterSub && e.sub !== filterSub) return false;
        return true;
      }).sort(cmp);

      var twiceCount = all.filter(function (e) { return weight(e.w) === 1; }).length;
      var html = '<header class="qz-wb-head">' +
        '<div class="qz-wb-head-main"><h3 class="qz-wb-title">' + esc(cfg.title || '错题本') + '</h3>' +
        '<span class="qz-wb-count">共 ' + total + ' 题' + (twiceCount ? '，其中 ' + twiceCount + ' 题为二次/多次错误' : '') + '</span></div>' +
        '<button type="button" class="qz-btn qz-btn-primary" data-qz-act="wb-redo-all"' + (missing === total ? ' disabled' : '') + '>全部重做</button>' +
        '</header>';

      if (showFilters) {
        var catCounts = countBy(all, 'cat');
        var cats = Object.keys(catCounts).sort(function (a, b) { return orderOf(a) - orderOf(b); });
        var catItems = [{ id: '', title: '全部', count: total }].concat(cats.map(function (c) {
          return { id: c, title: CATS ? CATS.getLabel(c) : c, count: catCounts[c] };
        }));
        html += '<div class="qz-wb-filters"><div class="qz-wb-chips" role="group" aria-label="按大类筛选">' + chipsHtml(catItems, filterCat, 'cat') + '</div>';
        if (filterCat) {
          var subCounts = countBy(all.filter(function (e) { return e.cat === filterCat; }), 'sub');
          var subs = Object.keys(subCounts).sort(function (a, b) { return orderOf(a) - orderOf(b); });
          if (subs.length) {
            var subItems = [{ id: '', title: '全部细分类', count: catCounts[filterCat] }].concat(subs.map(function (s) {
              return { id: s, title: CATS ? CATS.getLabel(s) : s, count: subCounts[s] };
            }));
            html += '<div class="qz-wb-chips qz-wb-chips-sub" role="group" aria-label="按细分类筛选">' + chipsHtml(subItems, filterSub, 'sub') + '</div>';
          }
        }
        var sorts = [
          { id: 'twice', title: '二次错误优先' },
          { id: 'recent', title: '最近出错' },
          { id: 'cat', title: '按分类' }
        ];
        html += '<div class="qz-wb-sort" role="group" aria-label="排序">';
        sorts.forEach(function (s) {
          html += '<button type="button" class="qz-wb-sort-btn' + (s.id === sort ? ' is-active' : '') + '" data-qz-wb-sort="' + s.id + '" aria-pressed="' + (s.id === sort ? 'true' : 'false') + '">' + s.title + '</button>';
        });
        html += '</div></div>';
      }

      if (missing > 0) html += '<p class="qz-note">有 ' + missing + ' 题的题目数据尚未加载，先进入对应分类刷一次即可显示。</p>';
      if (!visible.length) {
        html += '<div class="qz-empty"><p class="qz-empty-title">该筛选条件下没有错题</p></div>';
      } else {
        var counter = { n: 0 };
        html += '<div class="qz-wb-list">';
        clusterByMaterial(visible).forEach(function (g) { html += groupHtml(g, counter); });
        html += '</div>';
      }
      return html;
    }

    function render() {
      if (view === 'redo') return;
      root.innerHTML = listHtml();
    }

    function startRedo(ids) {
      var list = [];
      var seen = Object.create(null);
      (ids || []).forEach(function (id) {
        var c = canon(id);
        if (!c || seen[c]) return;
        var q = typeof cfg.getQuestion === 'function' ? cfg.getQuestion(c) : null;
        if (!q) return;
        seen[c] = true;
        list.push(q);
      });
      if (!list.length) return false;
      if (session) session.destroy();
      view = 'redo';
      root.innerHTML = '<div class="qz-wb-redo">' +
        '<div class="qz-wb-redo-bar"><button type="button" class="qz-btn qz-btn-ghost" data-qz-act="wb-back">← 返回错题本</button>' +
        '<span class="qz-wb-redo-title">错题重做 · ' + list.length + ' 题</span>' +
        '<span class="qz-wb-redo-hint">答对即移出错题本，答错将标记为二次错误</span></div>' +
        '<div class="qz-wb-redo-body"></div></div>';
      var body = root.querySelector('.qz-wb-redo-body');
      session = createSession(body, Object.assign({}, cfg, {
        mode: 'practice',
        inWrongBook: true,
        startUnanswered: true,
        onAnswered: cfg.onAnswered
      }));
      session.setQuestions(list);
      return true;
    }

    function backToList() {
      if (session) { session.destroy(); session = null; }
      view = 'list';
      render();
    }

    function onClick(e) {
      var t = e.target;
      if (!t || !t.closest) return;
      if (HL && HL.isMarkTarget(t)) return;
      if (view === 'redo') {
        var back = t.closest('[data-qz-act="wb-back"]');
        if (back && root.contains(back)) backToList();
        return;
      }
      const edit = t.closest('[data-mcq-edit]');
      if (edit) {
        const id = edit.closest('article[data-qz-qid]').dataset.qzQid;
        editQuestion(edit, cfg.getQuestion(id), cfg, render);
        return;
      }
      var act = t.closest('[data-qz-act]');
      if (act && root.contains(act)) {
        var name = act.getAttribute('data-qz-act');
        var qid = act.getAttribute('data-qz-qid');
        if (name === 'wb-toggle') {
          expanded[qid] = !expanded[qid];
          render();
        } else if (name === 'wb-mat-toggle') {
          var mk = 'mat:' + act.getAttribute('data-qz-mat');
          expanded[mk] = !expanded[mk];
          render();
        } else if (name === 'wb-redo') {
          startRedo(act.getAttribute('data-qz-ids').split(',').filter(Boolean));
        } else if (name === 'wb-redo-all') {
          // 资料分析「一材料多问」：任一题错，整组一起重做
          var allIds = [];
          entries().filter(function (e) { return !!e.q; }).forEach(function (e) {
            var group = e.q.materialId && typeof cfg.getGroupQuestions === 'function' ? (cfg.getGroupQuestions(e.q) || []) : [];
            if (group.length) group.forEach(function (q) { allIds.push(q.id); });
            else allIds.push(e.qid);
          });
          startRedo(allIds);
        } else if (name === 'mat-toggle') {
          toggleMaterial(act);
        }
        return;
      }
      var chip = t.closest('[data-qz-wb-cat]');
      if (chip && root.contains(chip)) {
        filterCat = chip.getAttribute('data-qz-wb-cat');
        filterSub = '';
        render();
        return;
      }
      var subChip = t.closest('[data-qz-wb-sub]');
      if (subChip && root.contains(subChip)) {
        filterSub = subChip.getAttribute('data-qz-wb-sub');
        render();
        return;
      }
      var sortBtn = t.closest('[data-qz-wb-sort]');
      if (sortBtn && root.contains(sortBtn)) {
        sort = sortBtn.getAttribute('data-qz-wb-sort');
        render();
      }
    }

    root.addEventListener('click', onClick);

    render();

    return {
      render: render,
      startRedo: startRedo,
      backToList: backToList,
      destroy: function () {
        if (session) session.destroy();
        root.removeEventListener('click', onClick);
        if (root.parentNode) root.parentNode.removeChild(root);
        if (env.owner === container) env.destroy();
      }
    };
  }

  global.ZZQuizEngine = {
    WRONGBOOK_FILTER_THRESHOLD: WRONGBOOK_FILTER_THRESHOLD,
    esc: esc,
    rich: rich,
    explainHtml: explainHtml,
    explanationCard: explanationCard,
    sanitizeSvg: sanitizeSvg,
    figureHtml: figureHtml,
    imagesHtml: imagesHtml,
    tableInnerHtml: tableInnerHtml,
    tableHtml: tableHtml,
    materialHtml: materialHtml,
    questionHtml: questionHtml,
    grade: grade,
    buildReport: buildReport,
    reportHtml: reportHtml,
    fmtDuration: fmtDuration,
    createSession: createSession,
    renderWrongBook: renderWrongBook
  };
})(typeof window !== 'undefined' ? window : globalThis);
