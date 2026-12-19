/**
 * 公共基础知识（/gongji）模块前端主逻辑
 * - 7 大板块吸顶 Tab 懒加载 + 内存 Map 缓存
 * - 双视图（按单元学 / 本板块刷题）进度完全互通
 * - 消化清单（para / table 挖空 + 调挖空自定义增删 + tip 卡片 + 划词三色重点高亮 + 暖纸手账拓展笔记）
 * - 排坑手册（真/假混合判断 + ✓ 正确 + 划词替换即时判分 + 算我对 + spans 定位闪亮跳转）
 * - 选择题（单选 / 多选集合判分 / statements 分行 / 重复题折叠 / 划词批注划线高亮）
 * - 本地存储 + 云端 /api/modules/gongji/state & blank-overrides 节流同步 + 游客→登录合并 + 体积保护
 */
(function () {
  'use strict';

  var MODULE_ID = 'gongji';
  var GUEST_KEY = 'gongji_study_guest';
  var NOTE_COLOR_KEY = 'gongji_note_color';
  var DEFAULT_NOTE_COLOR = 'clay';
  var VALID_NOTE_COLORS = { clay: true, ink: true, moss: true, wis: true };
  var BLANK_OVERRIDES_CACHE_KEY = 'gongji_blank_overrides_cache';
  var overridesReady = false;
  var BLANK_BASE_KEY = 'gongji_blank_overrides_base';
  var BLANK_OVERRIDES_PENDING_KEY = 'gongji_blank_overrides_pending';
  var MANIFEST_URL = '/data/gongji/manifest.json';
  var MAX_HL_COUNT = 3000;
  var MAX_STATE_BYTES = 1572864; // 1.5 MB soft cap (server limit 2 MB)
  var MAX_OVERRIDES_BYTES = 524288; // 512 KB blank-overrides cap

  var IS_ONLINE = location.protocol === 'http:' || location.protocol === 'https:';

  if (!IS_ONLINE) {
    var rootOffline = document.getElementById('gjContentRoot');
    if (rootOffline) {
      rootOffline.innerHTML =
        '<div class="gj-state-card is-warn" role="alert">' +
          '<div class="gj-state-title">请通过 HTTP 服务访问本模块</div>' +
          '<div class="gj-state-desc">公共基础知识按板块懒加载 JSON，请通过本地或线上 HTTP 服务打开 <code>/gongji</code>。</div>' +
        '</div>';
    }
    return;
  }

  // ===== DOM References =====
  var tabsEl = document.getElementById('gjSectionTabs');
  var viewSwitchEl = document.getElementById('gjViewSwitch');
  var sectionBarEl = document.getElementById('gjSectionBar');
  var contentRoot = document.getElementById('gjContentRoot');
  var searchInput = document.getElementById('gjSearchInput');
  var searchClear = document.getElementById('gjSearchClear');
  var btnReset = document.getElementById('gjBtnReset');
  var authArea = document.getElementById('authArea');
  var authModal = document.getElementById('authModal');
  var hlPopover = document.getElementById('gjHlPopover');
  var hlBarSep = document.getElementById('gjHlBarSep');
  var hlPopQuote = document.getElementById('gjHlPopQuote');
  var hlPopSwatches = document.getElementById('gjHlPopSwatches');
  var noteOpenBtn = document.getElementById('gjNoteOpenBtn');
  var noteBarDots = document.getElementById('gjNoteBarDots');
  var noteEditorDots = document.getElementById('gjNoteEditorDots');
  if (noteBarDots && noteEditorDots && !noteEditorDots.innerHTML.trim()) {
    noteEditorDots.innerHTML = noteBarDots.innerHTML;
  }
  var noteQuoteInput = document.getElementById('gjNoteQuoteInput');
  var noteInput = document.getElementById('gjNoteInput');
  var noteDelBtn = document.getElementById('gjNoteDelBtn');
  var noteSaveBtn = document.getElementById('gjNoteSaveBtn');
  var hlPopClose = document.getElementById('gjHlPopClose');
  var pkPopover = document.getElementById('gjPkPopover');
  var pkPopTarget = document.getElementById('gjPkPopTarget');
  var pkPopInput = document.getElementById('gjPkPopInput');
  var pkPopSubmit = document.getElementById('gjPkPopSubmit');
  var pkPopClose = document.getElementById('gjPkPopClose');
  var mcqPopover = document.getElementById('gjMcqPopover');
  var mcqMarkErrBtn = document.getElementById('gjMcqMarkErrBtn');
  var mcqMarkHlBtn = document.getElementById('gjMcqMarkHlBtn');
  var mcqPopInput = document.getElementById('gjMcqPopInput');
  var mcqPopSubmit = document.getElementById('gjMcqPopSubmit');
  var mcqPopClose = document.getElementById('gjMcqPopClose');
  var fabTop = document.getElementById('gjFabTop');
  var toastEl = document.getElementById('gjToast');

  var statBlanksOk = document.getElementById('gjStatBlanksOk');
  var statBlanksTotal = document.getElementById('gjStatBlanksTotal');
  var statPkOk = document.getElementById('gjStatPkOk');
  var statPkTotal = document.getElementById('gjStatPkTotal');
  var statMcqsOk = document.getElementById('gjStatMcqsOk');
  var statMcqsTotal = document.getElementById('gjStatMcqsTotal');

  // ===== Runtime State =====
  var manifest = null;
  var sectionCache = new Map();       // sectionId -> parsed JSON
  var activeSectionId = 'falv';
  var activeView = 'unit';            // 'unit' | 'quiz'
  var activeSectionData = null;
  var loadSeq = 0;

  // Per-section indexes rebuilt when section changes
  var unitMap = new Map();            // unitId -> unit
  var blockMap = new Map();           // blockId -> { block, unitId, parsed }
  var slotMap = new Map();            // slotKey -> { slotKey, blockId, unitId, blockOffset, plainText, origBlanks }
  var unitSlotKeysMap = new Map();    // unitId -> [slotKey, ...]
  var unitOrigBlanksMap = new Map();  // unitId -> [origBlankId, ...]
  var origBlankMap = new Map();       // origBlankId -> { id, answer, alts, slotKey, blockId, unitId, start, end }
  var blankMap = new Map();           // active blankId -> { id, answer, alts, slotKey, blockId, unitId, start, end, isCustom }
  var pkMap = new Map();              // pkId -> { item, unitId, groupId, num }
  var mcqMap = new Map();             // mcqId -> mcq

  // Transient UI state (not persisted)
  var openUnits = new Set();          // expanded unitIds in current section
  var editingBlankUnits = new Set();  // unitIds currently in 调挖空 mode
  var multiDrafts = new Map();        // mcqId -> Set<string>
  var mcqPeekExp = new Set();         // mcqId -> user clicked "看解析" before answering
  var stmtFlags = new Map();          // `${mcqId}|${idx}` -> 'ok' | 'err'
  var quizFilter = 'all';             // 'all' | 'todo' | 'wrong' | 'multi'
  var showDuplicates = false;
  var searchQuery = '';
  var flashTarget = null;             // { blockId, quote }
  var flashTimer = null;
  var activeNote = null;              // { mode, targetKey, slotKey, blockId, anchorScope, anchorStart, anchorEnd, quote, hlQuote, hlStart, hlEnd, editId, color, rect, isEditing }
  var expandedNotes = new Set();      // noteId -> expanded long note capsules
  var hotNoteId = null;               // hovered noteId for bidirectional .is-hot sync
  var lastNoteColor = DEFAULT_NOTE_COLOR;
  try {
    var savedColor = localStorage.getItem(NOTE_COLOR_KEY);
    if (savedColor && VALID_NOTE_COLORS[savedColor]) lastNoteColor = savedColor;
  } catch (e) {}
  var activePkSel = null;             // { pkId, start, end, orig }
  var activeMcqSel = null;            // { mcqId, markKey, start, end, orig }
  var justFinishedDragSelect = false;
  var dragSelectTimer = null;

  // Blank overrides state & sync
  var blankOverrides = { v: 1, disabled: {}, added: {} };
  var overridesSyncStatus = 'local';  // 'ok' | 'saving' | 'err' | 'local'
  var overridesSaveTimer = null;
  var overridesDirty = false;
  var overridesSaving = false;

  // Auth & Sync state
  var currentUser = null;
  var authUI = null;
  var syncDirty = false;
  var cloudReady = false;
  var authSeq = 0;
  var syncTimer = null;
  var syncStatus = 'ok';              // 'ok' | 'syncing' | 'err'
  var isComposing = false;
  var toastTimer = null;

  // ===== Utilities =====
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function cssEsc(s) {
    if (typeof window !== 'undefined' && window.CSS && typeof window.CSS.escape === 'function') {
      return window.CSS.escape(String(s));
    }
    return String(s).replace(/["\\]/g, '\\$&');
  }

  function showToast(msg, durationMs) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.classList.remove('show');
    }, durationMs || 2400);
  }

  function utf8ByteLength(str) {
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(str).length;
    }
    return unescape(encodeURIComponent(str)).length;
  }

  function toHalfWidth(str) {
    var out = '';
    for (var i = 0; i < str.length; i++) {
      var code = str.charCodeAt(i);
      if (code === 0x3000) {
        out += ' ';
      } else if (code >= 0xFF01 && code <= 0xFF5E) {
        out += String.fromCharCode(code - 0xFEE0);
      } else {
        out += str[i];
      }
    }
    return out;
  }

  var NUM_EQUIV = {
    '零': '0', '〇': '0', '0': '0',
    '一': '1', '1': '1',
    '二': '2', '两': '2', '2': '2',
    '三': '3', '3': '3',
    '四': '4', '4': '4',
    '五': '5', '5': '5',
    '六': '6', '6': '6',
    '七': '7', '7': '7',
    '八': '8', '8': '8',
    '九': '9', '9': '9',
    '十': '10', '10': '10',
    '半': '0.5', '0.5': '0.5',
  };

  function normAnswer(raw) {
    return toHalfWidth(String(raw == null ? '' : raw))
      .trim()
      .replace(/\s+/g, '')
      .replace(/[“”]/g, '"')
      .replace(/[‘’]/g, "'")
      .replace(/[—–－]/g, '-')
      .replace(/[、，,]/g, ',')
      .toLowerCase();
  }

  function isSingleAnswerMatch(userVal, targetVal) {
    var u = normAnswer(userVal);
    var t = normAnswer(targetVal);
    if (!u || !t) return false;
    if (u === t) return true;
    if (NUM_EQUIV[u] && NUM_EQUIV[t] && NUM_EQUIV[u] === NUM_EQUIV[t]) return true;
    if (normChineseNumsInPhrase(u) === normChineseNumsInPhrase(t)) return true;
    return false;
  }

  function normChineseNumsInPhrase(str) {
    var map = {
      '零': 0, '〇': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4,
      '五': 5, '六': 6, '七': 7, '八': 8, '九': 9,
    };
    function parseCnNum(cn) {
      if (cn === '半') return '0.5';
      if (cn === '十') return '10';
      if (cn.length === 1 && map[cn] != null) return String(map[cn]);
      var idx = cn.indexOf('十');
      if (idx !== -1) {
        var tens = idx === 0 ? 1 : (map[cn.slice(0, idx)] || 0);
        var ones = idx === cn.length - 1 ? 0 : (map[cn.slice(idx + 1)] || 0);
        return String(tens * 10 + ones);
      }
      return cn;
    }
    return String(str || '').replace(/([一二两三四五六七八九]?十[一二三四五六七八九]?|[零〇一二两三四五六七八九半])(?=(周岁|岁|周年|年|个月|月|日|天|小时|时|分钟|分|秒|次|倍|项|条|款|级|档|届|大|人|名|元|万元|亿元|%|％))/g, function (_, num) {
      return parseCnNum(num);
    });
  }

  function pkSemNorm(raw) {
    var x = normChineseNumsInPhrase(normAnswer(raw))
      .replace(/[，。、；：！？“”‘’"'（）()【】《》—·…\-.,;:!?]/g, '');
    x = x
      .replace(/没有发生变化|没有发生改变|并未发生变化|并未发生改变|没有改变|没有变化|并未改变|并未变化|未发生变化|未发生改变|未改变|未变化|没改变|没变化|无变化|无改变|没有变|没变|未变|不变/g, '没有变')
      .replace(/第一部|第1部|首个|首部/g, '首部')
      .replace(/世界贸易组织|世贸组织/g, '世贸组织')
      .replace(/不划分|无需划分|不分/g, '不分')
      .replace(/不包括|不包含|不含/g, '不包括')
      .replace(/原则上不得|原则上不能|严禁|禁止|不得|不可以|不可|不能/g, '不得')
      .replace(/一致|一样|相同/g, '相同')
      .replace(/人民政府/g, '政府')
      .replace(/人民法院/g, '法院')
      .replace(/人民检察院/g, '检察院')
      .replace(/(夏|商|周|秦|汉|晋|隋|唐|宋|元|明|清)朝/g, '$1代');
    return x;
  }

  function normStandaloneCnNum(str) {
    if (!/^[零〇一二两三四五六七八九十半]+$/.test(str)) return str;
    if (NUM_EQUIV[str]) return NUM_EQUIV[str];
    var map = {
      '零': 0, '〇': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4,
      '五': 5, '六': 6, '七': 7, '八': 8, '九': 9,
    };
    var idx = str.indexOf('十');
    if (idx !== -1) {
      var tens = idx === 0 ? 1 : map[str.slice(0, idx)];
      var ones = idx === str.length - 1 ? 0 : map[str.slice(idx + 1)];
      if (tens != null && ones != null) return String(tens * 10 + ones);
    }
    return str;
  }

  function stripPkLeadWords(str) {
    return String(str || '')
      .trim()
      .replace(/^(?:应改为|改为|改成|应为|应该是|应当是|须为|应是|必须|应当|应该|须|为|是)/, '')
      .replace(/[的了呢吧啊]+$/, '')
      .trim();
  }

  function stripPkBoundaryParticles(str) {
    return String(str || '')
      .trim()
      .replace(/^(?:应改为|改为|改成|应为|应是|须为|属于)/, '')
      .replace(/^[于为是的在自了着过指称属即]+/, '')
      .replace(/[于为是的在自了着过指称属即呢吧啊]+$/, '')
      .trim();
  }

  function pkLooseNorm(raw) {
    var base = normStandaloneCnNum(pkSemNorm(raw));
    if (!base) return '';
    var stripped = pkSemNorm(stripPkBoundaryParticles(raw))
      .replace(/^[于为是的在自了着过指称属即]+/, '')
      .replace(/[于为是的在自了着过指称属即]+$/, '');
    stripped = normStandaloneCnNum(stripped);
    return stripped || base;
  }

  var PK_SINGLE_CORE_RE = /^[0-9零〇一二两三四五六七八九十半夏商周秦汉晋隋唐宋元明清民国东西南北中上下左右前后内外高低大小多寡增减升降正负公私单双无非未不否禁免减轻重甲乙丙丁子丑寅卯辰巳午未申酉戌亥]$/;
  var PK_COMPOUND_SUFFIX_RE = /^[代朝国省市区县山河江海权罪法论观制型性度率期方人者点面线层级季岸都年日月天岁]/;

  function computeCharLcsDiff(a, b) {
    var s1 = String(a || '');
    var s2 = String(b || '');
    var n = s1.length;
    var m = s2.length;
    if (!n || !m || n * m > 20000) {
      return {
        aDiffs: s1 ? [{ start: 0, end: n, text: s1 }] : [],
        bDiffs: s2 ? [{ start: 0, end: m, text: s2 }] : [],
      };
    }
    var dp = new Array(n + 1);
    for (var i = 0; i <= n; i++) dp[i] = new Uint16Array(m + 1);
    for (var i2 = n - 1; i2 >= 0; i2--) {
      for (var j2 = m - 1; j2 >= 0; j2--) {
        if (s1[i2] === s2[j2]) {
          dp[i2][j2] = dp[i2 + 1][j2 + 1] + 1;
        } else {
          dp[i2][j2] = dp[i2 + 1][j2] >= dp[i2][j2 + 1] ? dp[i2 + 1][j2] : dp[i2][j2 + 1];
        }
      }
    }
    var inA = new Uint8Array(n);
    var inB = new Uint8Array(m);
    var ia = 0, ib = 0;
    while (ia < n && ib < m) {
      if (s1[ia] === s2[ib]) {
        inA[ia] = 1;
        inB[ib] = 1;
        ia++;
        ib++;
      } else if (dp[ia + 1][ib] >= dp[ia][ib + 1]) {
        ia++;
      } else {
        ib++;
      }
    }
    function collect(str, matched) {
      var spans = [];
      var idx = 0;
      while (idx < str.length) {
        if (matched[idx]) { idx++; continue; }
        var st = idx;
        while (idx < str.length && !matched[idx]) idx++;
        spans.push({ start: st, end: idx, text: str.slice(st, idx) });
      }
      return spans;
    }
    return { aDiffs: collect(s1, inA), bDiffs: collect(s2, inB) };
  }

  function expandDiffSpanKeywords(str, span) {
    var out = [];
    var raw = str.slice(span.start, span.end);
    if (raw) out.push(raw);
    if (/\d/.test(raw)) {
      var ns = span.start;
      var ne = span.end;
      while (ns > 0 && /[0-9.]/.test(str[ns - 1])) ns--;
      while (ne < str.length && /[0-9.]/.test(str[ne])) ne++;
      var numStr = str.slice(ns, ne);
      if (numStr) out.push(numStr);
      var tail = str.slice(ne).match(/^(?:周岁|岁|周年|年|个月|月|日|天|小时|时|分钟|分|秒|次|倍|项|条|款|级|档|届|大|人|名|元|万元|亿元|%|％|米|千米|公里|万|亿)/);
      if (tail) out.push(numStr + tail[0]);
    }
    if (raw.length === 1) {
      if (span.end < str.length && PK_COMPOUND_SUFFIX_RE.test(str[span.end])) {
        out.push(str.slice(span.start, span.end + 1));
      }
      if (span.start > 0 && /[一-龥]/.test(str[span.start - 1]) && !/[于为是的在自了着过指称属即，。、；：]/.test(str[span.start - 1])) {
        out.push(str.slice(span.start - 1, span.end));
      }
    }
    return out;
  }

  function isValidPkKeyword(kw, allowExplicitSingle) {
    if (!kw) return false;
    if (kw.length >= 2) return true;
    return !!allowExplicitSingle || PK_SINGLE_CORE_RE.test(kw);
  }

  function isPkValueMatch(userVal, targetVal) {
    if (isSingleAnswerMatch(userVal, targetVal)) return true;
    var uSem = pkSemNorm(userVal);
    var tSem = pkSemNorm(targetVal);
    if (!uSem || !tSem) return false;
    if (uSem === tSem) return true;
    var uLoose = pkLooseNorm(userVal);
    var tLoose = pkLooseNorm(targetVal);
    if (uLoose && tLoose && uLoose === tLoose) return true;
    var uCore = pkSemNorm(stripPkLeadWords(userVal));
    var tCore = pkSemNorm(stripPkLeadWords(targetVal));
    if (uCore && tCore && uCore === tCore) return true;
    return false;
  }

  function getMinimalCoreCorrection(origSpan, corr) {
    var a = String(origSpan || '');
    var b = String(corr || '');
    var pre = 0;
    while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
    var suf = 0;
    while (suf < a.length - pre && suf < b.length - pre &&
      a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
    return {
      pre: pre,
      suf: suf,
      minOrig: a.slice(pre, a.length - suf),
      minCorr: b.slice(pre, b.length - suf),
    };
  }

  function gradeBlankValue(blankInfo, userVal) {
    var candidates = [blankInfo.answer].concat(Array.isArray(blankInfo.alts) ? blankInfo.alts : []);
    for (var i = 0; i < candidates.length; i++) {
      if (isSingleAnswerMatch(userVal, candidates[i])) {
        return { ok: true, matched: candidates[i] };
      }
    }
    return { ok: false, matched: blankInfo.answer };
  }

  function normMcqAnswer(ans) {
    var letters = String(ans == null ? '' : ans)
      .toUpperCase()
      .replace(/[^A-Z]/g, '')
      .split('');
    var uniq = [];
    for (var i = 0; i < letters.length; i++) {
      if (uniq.indexOf(letters[i]) === -1) uniq.push(letters[i]);
    }
    uniq.sort();
    return uniq.join('');
  }

  function getMcqOptionsList(q) {
    if (Array.isArray(q.options)) {
      return q.options.map(function (o) {
        return { key: String(o.key || '').toUpperCase(), text: String(o.text == null ? '' : o.text) };
      });
    }
    if (q.options && typeof q.options === 'object') {
      return ['A', 'B', 'C', 'D', 'E', 'F'].filter(function (k) {
        return q.options[k] != null;
      }).map(function (k) {
        return { key: k, text: String(q.options[k]) };
      });
    }
    return [];
  }

  // Character-level LCS diff for wrong blank feedback
  function buildInlineDiffHtml(userRaw, targetRaw) {
    var uStr = String(userRaw || '').trim();
    var tStr = String(targetRaw || '').trim();
    var u = Array.from(uStr);
    var t = Array.from(tStr);
    if (u.length === 0) return '<span class="gj-d-miss">' + esc(tStr) + '</span>';

    var m = u.length;
    var n = t.length;
    var dp = [];
    for (var r = 0; r <= m; r++) dp.push(new Int16Array(n + 1));
    for (var i = m - 1; i >= 0; i--) {
      for (var j = n - 1; j >= 0; j--) {
        if (normAnswer(u[i]) === normAnswer(t[j])) {
          dp[i][j] = dp[i + 1][j + 1] + 1;
        } else {
          dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
      }
    }

    var ops = [];
    var pi = 0, pj = 0;
    while (pi < m && pj < n) {
      if (normAnswer(u[pi]) === normAnswer(t[pj])) {
        ops.push({ type: 'eq', ch: t[pj] });
        pi++; pj++;
      } else if (dp[pi + 1][pj] >= dp[pi][pj + 1]) {
        ops.push({ type: 'del', ch: u[pi++] });
      } else {
        ops.push({ type: 'ins', ch: t[pj++] });
      }
    }
    while (pi < m) ops.push({ type: 'del', ch: u[pi++] });
    while (pj < n) ops.push({ type: 'ins', ch: t[pj++] });

    var html = '';
    var idx = 0;
    while (idx < ops.length) {
      if (ops[idx].type === 'eq') {
        var eqBuf = '';
        while (idx < ops.length && ops[idx].type === 'eq') eqBuf += ops[idx++].ch;
        html += '<span class="gj-d-ok">' + esc(eqBuf) + '</span>';
      } else {
        var delBuf = '', insBuf = '';
        while (idx < ops.length && ops[idx].type !== 'eq') {
          if (ops[idx].type === 'del') delBuf += ops[idx].ch;
          else insBuf += ops[idx].ch;
          idx++;
        }
        if (delBuf) html += '<span class="gj-d-wrong">' + esc(delBuf) + '</span>';
        if (insBuf) html += '<span class="gj-d-miss">' + esc(insBuf) + '</span>';
      }
    }
    return html;
  }

  function blankWidthEm(answer, userVal) {
    var base = Math.max(Array.from(String(answer || '')).length + 1.4, 4.0);
    var typed = userVal ? Array.from(String(userVal)).length + 1.5 : 0;
    return Math.min(22, Math.max(base, typed)).toFixed(1) + 'em';
  }

  // ===== State Normalization, Merge & Persistence =====
  function normNoteColor(c) {
    return (typeof c === 'string' && VALID_NOTE_COLORS[c]) ? c : DEFAULT_NOTE_COLOR;
  }

  function setLastNoteColor(c) {
    lastNoteColor = normNoteColor(c);
    try { localStorage.setItem(NOTE_COLOR_KEY, lastNoteColor); } catch (e) {}
  }

  function isLongNoteText(txt) {
    var s = String(txt == null ? '' : txt);
    return s.length > 60 || s.indexOf('\n') !== -1;
  }

  function emptyState() {
    return {
      v: 1,
      blanks: {},
      pk: {},
      mcqs: {},
      hl: {},
      notes: {},
      mcqMarks: {},
      ui: { section: 'falv', view: 'unit', unitId: '' },
    };
  }

  function normalizeState(raw) {
    if (!raw || typeof raw !== 'object') return emptyState();
    var ui = raw.ui && typeof raw.ui === 'object' ? raw.ui : {};
    var hlClean = {};
    if (raw.hl && typeof raw.hl === 'object' && !Array.isArray(raw.hl)) {
      Object.keys(raw.hl).forEach(function (bid) {
        var arr = raw.hl[bid];
        if (!Array.isArray(arr)) return;
        var filtered = arr.filter(function (item) {
          return item && typeof item.q === 'string' && item.q.trim().length > 0;
        }).map(function (item) {
          var c = Number(item.c);
          var cleanHl = {
            q: item.q,
            c: (c === 1 || c === 2) ? c : 0,
            t: typeof item.t === 'number' && isFinite(item.t) ? item.t : 0,
          };
          var s = typeof item.start === 'number' ? item.start : NaN;
          var e = typeof item.end === 'number' ? item.end : NaN;
          if (Number.isInteger(s) && Number.isInteger(e) && s >= 0 && e > s && (e - s) === item.q.length) {
            cleanHl.start = s;
            cleanHl.end = e;
          }
          return cleanHl;
        });
        if (filtered.length > 0) hlClean[bid] = filtered;
      });
    }
    var notesClean = {};
    if (raw.notes && typeof raw.notes === 'object' && !Array.isArray(raw.notes)) {
      Object.keys(raw.notes).forEach(function (nk) {
        var arr = raw.notes[nk];
        if (!Array.isArray(arr)) return;
        var byId = new Map();
        var list = [];
        for (var i = 0; i < arr.length; i++) {
          var item = arr[i];
          if (!item || typeof item !== 'object') continue;
          var rawText = (typeof item.text === 'string' && item.text.trim())
            ? item.text
            : (typeof item.content === 'string' ? item.content : '');
          if (!rawText.trim()) continue;
          var nid = (typeof item.id === 'string' && item.id.trim()) ? item.id.trim() : ('n-' + i);
          var rawAnchor = (typeof item.anchorText === 'string' && item.anchorText.trim())
            ? item.anchorText
            : (typeof item.quote === 'string' ? item.quote : '');
          var anchorText = rawAnchor.trim().slice(0, 160);
          var slotKey = typeof item.slotKey === 'string' ? item.slotKey.trim().slice(0, 160) : '';
          var scope = (item.anchorScope === 'para' || item.anchorScope === 'cell' || item.anchorScope === 'table' || item.anchorScope === 'unit')
            ? item.anchorScope
            : '';
          var noteStart = (typeof item.start === 'number' && Number.isInteger(item.start) && item.start >= 0)
            ? item.start
            : -1;
          var noteEnd = (typeof item.end === 'number' && Number.isInteger(item.end) && noteStart >= 0 && item.end > noteStart)
            ? item.end
            : -1;
          var anchorStart = (typeof item.anchorStart === 'number' && Number.isInteger(item.anchorStart) && item.anchorStart >= 0)
            ? item.anchorStart
            : noteStart;
          if (noteStart < 0 && anchorStart >= 0 && anchorText) {
            noteStart = anchorStart;
            noteEnd = anchorStart + anchorText.length;
          }
          var color = normNoteColor(item.color);
          var updatedAt = typeof item.updatedAt === 'number' && isFinite(item.updatedAt) ? item.updatedAt : 0;
          var createdAt = (typeof item.createdAt === 'number' && isFinite(item.createdAt) && item.createdAt > 0)
            ? item.createdAt
            : updatedAt;
          var cleanItem = {
            id: nid,
            slotKey: slotKey,
            anchorText: anchorText,
            anchorScope: scope,
            quote: anchorText,
            color: color,
            text: rawText,
            content: rawText,
            createdAt: createdAt,
            updatedAt: updatedAt,
          };
          if (anchorStart >= 0) cleanItem.anchorStart = anchorStart;
          if (noteStart >= 0 && noteEnd > noteStart) {
            cleanItem.start = noteStart;
            cleanItem.end = noteEnd;
          }
          if (byId.has(nid)) {
            var prevIdx = byId.get(nid);
            if (updatedAt >= (list[prevIdx].updatedAt || 0)) list[prevIdx] = cleanItem;
          } else {
            byId.set(nid, list.length);
            list.push(cleanItem);
          }
        }
        if (list.length > 0) notesClean[nk] = list;
      });
    }
    var mcqMarksClean = {};
    if (raw.mcqMarks && typeof raw.mcqMarks === 'object' && !Array.isArray(raw.mcqMarks)) {
      Object.keys(raw.mcqMarks).forEach(function (mkKey) {
        if (typeof mkKey !== 'string' || mkKey.indexOf(':') === -1) return;
        var arr = raw.mcqMarks[mkKey];
        if (!Array.isArray(arr)) return;
        var parsed = [];
        for (var j = 0; j < arr.length; j++) {
          var mk = arr[j];
          if (!mk || typeof mk !== 'object') continue;
          var s = Number(mk.start);
          var e = Number(mk.end);
          if (!Number.isInteger(s) || !Number.isInteger(e) || s < 0 || e <= s) continue;
          var kind = mk.kind === 'hl' ? 'hl' : (mk.kind === 'note' ? 'note' : 'err');
          var noteTxt = typeof mk.note === 'string' ? mk.note.trim().slice(0, 300) : '';
          if (kind === 'note' && !noteTxt) kind = 'err';
          parsed.push({ start: s, end: e, kind: kind, note: kind === 'note' ? noteTxt : '' });
        }
        parsed.sort(function (a, b) { return a.start - b.start || a.end - b.end; });
        var nonOverlap = [];
        var lastEnd = -1;
        for (var k = 0; k < parsed.length; k++) {
          if (parsed[k].start < lastEnd) continue;
          nonOverlap.push(parsed[k]);
          lastEnd = parsed[k].end;
        }
        if (nonOverlap.length > 0) mcqMarksClean[mkKey] = nonOverlap;
      });
    }
    return {
      v: 1,
      blanks: raw.blanks && typeof raw.blanks === 'object' && !Array.isArray(raw.blanks) ? Object.assign({}, raw.blanks) : {},
      pk: raw.pk && typeof raw.pk === 'object' && !Array.isArray(raw.pk) ? Object.assign({}, raw.pk) : {},
      mcqs: raw.mcqs && typeof raw.mcqs === 'object' && !Array.isArray(raw.mcqs) ? Object.assign({}, raw.mcqs) : {},
      hl: hlClean,
      notes: notesClean,
      mcqMarks: mcqMarksClean,
      ui: {
        section: typeof ui.section === 'string' && ui.section ? ui.section : 'falv',
        view: ui.view === 'quiz' ? 'quiz' : 'unit',
        unitId: typeof ui.unitId === 'string' ? ui.unitId : '',
      },
    };
  }

  function getActiveStorageKey() {
    return currentUser ? ('gongji_study_user_' + currentUser.id) : GUEST_KEY;
  }

  function loadLocalState(key, optional) {
    try {
      var raw = localStorage.getItem(key);
      if (raw) return normalizeState(JSON.parse(raw));
    } catch (e) {}
    return optional ? null : emptyState();
  }

  function hasProgressEntries(st) {
    if (!st || typeof st !== 'object') return false;
    return (
      Object.keys(st.blanks || {}).length > 0 ||
      Object.keys(st.pk || {}).length > 0 ||
      Object.keys(st.mcqs || {}).length > 0 ||
      Object.keys(st.hl || {}).length > 0 ||
      Object.keys(st.notes || {}).length > 0 ||
      Object.keys(st.mcqMarks || {}).length > 0
    );
  }

  // Merge guest state into server user state (user state wins on key conflicts; notes merge by id keeping newer updatedAt)
  function mergeGuestIntoUser(userStateRaw, guestStateRaw) {
    var userSt = normalizeState(userStateRaw);
    var guestSt = normalizeState(guestStateRaw);
    var merged = normalizeState(userSt);
    var changed = false;

    ['blanks', 'pk', 'mcqs'].forEach(function (bucket) {
      var gMap = guestSt[bucket];
      var uMap = merged[bucket];
      Object.keys(gMap).forEach(function (k) {
        if (!Object.prototype.hasOwnProperty.call(uMap, k)) {
          uMap[k] = gMap[k];
          changed = true;
        }
      });
    });

    Object.keys(guestSt.hl).forEach(function (sk) {
      var gList = guestSt.hl[sk];
      if (!Array.isArray(gList) || gList.length === 0) return;
      if (!Object.prototype.hasOwnProperty.call(merged.hl, sk) || merged.hl[sk].length === 0) {
        merged.hl[sk] = gList.map(function (it) { return Object.assign({}, it); });
        changed = true;
      } else {
        var uList = merged.hl[sk].slice();
        var addedAny = false;
        for (var i = 0; i < gList.length; i++) {
          var gh = gList[i];
          var dup = uList.some(function (uh) {
            if (Number.isInteger(uh.start) && Number.isInteger(uh.end) && Number.isInteger(gh.start) && Number.isInteger(gh.end)) {
              return uh.start === gh.start && uh.end === gh.end;
            }
            return uh.q === gh.q && !Number.isInteger(uh.start) && !Number.isInteger(gh.start);
          });
          if (!dup) {
            uList.push(Object.assign({}, gh));
            addedAny = true;
          }
        }
        if (addedAny) {
          merged.hl[sk] = uList;
          changed = true;
        }
      }
    });

    Object.keys(guestSt.notes).forEach(function (nk) {
      var gList = guestSt.notes[nk];
      if (!Array.isArray(gList) || gList.length === 0) return;
      var uList = Array.isArray(merged.notes[nk]) ? merged.notes[nk].slice() : [];
      var byId = new Map();
      for (var i = 0; i < uList.length; i++) byId.set(uList[i].id, i);
      for (var j = 0; j < gList.length; j++) {
        var gn = gList[j];
        if (byId.has(gn.id)) {
          var existIdx = byId.get(gn.id);
          if ((gn.updatedAt || 0) > (uList[existIdx].updatedAt || 0)) {
            uList[existIdx] = Object.assign({}, gn);
            changed = true;
          }
        } else {
          byId.set(gn.id, uList.length);
          uList.push(Object.assign({}, gn));
          changed = true;
        }
      }
      if (uList.length > 0) merged.notes[nk] = uList;
    });

    Object.keys(guestSt.mcqMarks).forEach(function (mkKey) {
      var gMarks = guestSt.mcqMarks[mkKey];
      if (!Array.isArray(gMarks) || gMarks.length === 0) return;
      var uMarks = Array.isArray(merged.mcqMarks[mkKey]) ? merged.mcqMarks[mkKey].slice() : [];
      var addedAny = false;
      for (var i = 0; i < gMarks.length; i++) {
        var gm = gMarks[i];
        var overlaps = uMarks.some(function (um) { return um.start < gm.end && um.end > gm.start; });
        if (!overlaps) {
          uMarks.push(Object.assign({}, gm));
          addedAny = true;
        }
      }
      if (addedAny) {
        uMarks.sort(function (a, b) { return a.start - b.start || a.end - b.end; });
        merged.mcqMarks[mkKey] = uMarks;
        changed = true;
      }
    });

    if (!userStateRaw || !userStateRaw.ui || !userStateRaw.ui.section) {
      merged.ui = Object.assign({}, guestSt.ui);
    }

    return { merged: merged, changed: changed };
  }

  var state = loadLocalState(GUEST_KEY);

  function enforceStateBudget() {
    var allHl = [];
    Object.keys(state.hl).forEach(function (bid) {
      var list = state.hl[bid];
      if (!Array.isArray(list)) return;
      for (var i = 0; i < list.length; i++) {
        allHl.push({ bid: bid, idx: i, t: list[i].t || 0, item: list[i] });
      }
    });

    var serialized = JSON.stringify(state);
    var byteLen = utf8ByteLength(serialized);
    if (allHl.length <= MAX_HL_COUNT && byteLen <= MAX_STATE_BYTES) {
      return serialized;
    }

    // Sort oldest first and evict highlights first until under both count & 1.5 MB byte limit (never silently drop handwritten notes)
    allHl.sort(function (a, b) { return a.t - b.t; });
    var evicted = 0;
    var removedSet = new Set();

    for (var k = 0; k < allHl.length; k++) {
      if (allHl.length - evicted <= MAX_HL_COUNT && byteLen <= MAX_STATE_BYTES) break;
      var target = allHl[k];
      removedSet.add(target.item);
      evicted++;
      // Each removal frees at least the JSON of the item and one separator.
      byteLen -= utf8ByteLength(JSON.stringify(target.item)) + 1;
    }

    if (evicted > 0) {
      rebuildHlExcluding(removedSet);
      serialized = JSON.stringify(state);
      byteLen = utf8ByteLength(serialized);
      if (byteLen > MAX_STATE_BYTES) {
        showToast('已自动清理 ' + evicted + ' 条较早高亮，但总记录仍超 1.5 MB，请适当精简部分笔记以确保同步', 3600);
      } else {
        showToast('学习记录体积接近上限，已自动清理较早的 ' + evicted + ' 条重点高亮（手账笔记已完整保留）', 3200);
      }
    } else if (byteLen > MAX_STATE_BYTES) {
      showToast('学习记录体积已超过 1.5 MB 上限，手账笔记已本地保留，请适当精简较长笔记以确保云端同步', 3600);
    }
    return serialized;
  }

  function rebuildHlExcluding(removedSet) {
    Object.keys(state.hl).forEach(function (bid) {
      var next = state.hl[bid].filter(function (it) { return !removedSet.has(it); });
      if (next.length === 0) delete state.hl[bid];
      else state.hl[bid] = next;
    });
  }

  function setSyncDot(st) {
    syncStatus = st;
    if (!authArea) return;
    var dot = authArea.querySelector('.sync-dot');
    if (!dot) return;
    dot.className = 'sync-dot' + (st === 'syncing' ? ' syncing' : (st === 'err' ? ' err' : ''));
    dot.title = st === 'syncing'
      ? '正在同步到云端…'
      : (st === 'err' ? '云端同步失败（已保存在本地）' : '已自动同步到账号');
  }

  function flushCloudSync(keepalive) {
    if (!IS_ONLINE || !cloudReady || !currentUser || !syncDirty || !window.ZZApi) return;
    var seq = authSeq;
    var pendingKey = getActiveStorageKey() + '_pending';
    syncDirty = false;
    setSyncDot('syncing');
    window.ZZApi.putModuleState(MODULE_ID, state, !!keepalive).then(function (res) {
      if (seq !== authSeq) return;
      if (res && res.ok) {
        if (!syncDirty) {
          try { localStorage.removeItem(pendingKey); } catch (e) {}
        }
        setSyncDot('ok');
      }
      else { syncDirty = true; setSyncDot('err'); }
    }).catch(function () {
      if (seq !== authSeq) return;
      syncDirty = true;
      setSyncDot('err');
    });
  }

  function saveState(skipCloud) {
    var serialized = enforceStateBudget();
    try {
      localStorage.setItem(getActiveStorageKey(), serialized);
      if (currentUser && !skipCloud) localStorage.setItem(getActiveStorageKey() + '_pending', '1');
    } catch (e) {}
    updateGlobalStats();
    updateSectionBar();
    if (!skipCloud && IS_ONLINE && currentUser && cloudReady) {
      syncDirty = true;
      setSyncDot('syncing');
      clearTimeout(syncTimer);
      syncTimer = setTimeout(function () { flushCloudSync(false); }, 450);
    }
  }

  // ===== Blank Overrides Normalization, Cache & Sync =====
  function emptyBlankOverrides() {
    return { v: 1, disabled: {}, added: {} };
  }

  function normalizeBlankOverridesObj(raw) {
    var clean = emptyBlankOverrides();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return clean;

    if (raw.disabled && typeof raw.disabled === 'object' && !Array.isArray(raw.disabled)) {
      Object.keys(raw.disabled).forEach(function (k) {
        if (raw.disabled[k] === true && typeof k === 'string' && /^gj-[a-z]{2}-u\d+-b\d+-k\d+$/.test(k)) {
          clean.disabled[k] = true;
        }
      });
    }

    if (raw.added && typeof raw.added === 'object' && !Array.isArray(raw.added)) {
      Object.keys(raw.added).forEach(function (slotKey) {
        var list = raw.added[slotKey];
        if (typeof slotKey !== 'string' || !/^gj-[a-z]{2}-u\d+-b\d+(?:-r\d+:c\d+)?$/.test(slotKey) || !Array.isArray(list)) return;
        var seen = new Set();
        var items = [];
        for (var i = 0; i < list.length; i++) {
          var it = list[i];
          if (!it || typeof it !== 'object') continue;
          var start = Number(it.start);
          var end = Number(it.end);
          if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end - start > 24) continue;
          var id = 'gj-cb-' + slotKey + '-' + start + '-' + end;
          if (seen.has(id)) continue;
          seen.add(id);
          var answer = typeof it.answer === 'string' ? it.answer.slice(0, 60) : '';
          items.push({ id: id, start: start, end: end, answer: answer });
        }
        items.sort(function (a, b) { return a.start - b.start; });
        var nonOverlap = [];
        var lastEnd = -1;
        for (var j = 0; j < items.length; j++) {
          if (items[j].start < lastEnd) continue;
          nonOverlap.push(items[j]);
          lastEnd = items[j].end;
        }
        if (nonOverlap.length > 0) clean.added[slotKey] = nonOverlap;
      });
    }
    return clean;
  }

  function loadOverridesLocalCache() {
    try {
      var raw = localStorage.getItem(BLANK_OVERRIDES_CACHE_KEY);
      if (raw) return normalizeBlankOverridesObj(JSON.parse(raw));
    } catch (e) {}
    return emptyBlankOverrides();
  }

  function saveOverridesLocalCache(ov) {
    try {
      localStorage.setItem(BLANK_OVERRIDES_CACHE_KEY, JSON.stringify(ov));
    } catch (e) {}
  }

  // Apply only edits made since the last successful read/write. A guest
  // restoring an original blank or deleting a custom blank is an edit too.
  function reconcileOverrides(server, local, base) {
    var result = normalizeBlankOverridesObj(server);
    Object.keys(base.disabled).forEach(function (id) {
      if (!local.disabled[id]) delete result.disabled[id];
    });
    Object.keys(local.disabled).forEach(function (id) {
      if (!base.disabled[id]) result.disabled[id] = true;
    });
    new Set(Object.keys(base.added).concat(Object.keys(local.added))).forEach(function (key) {
      var before = base.added[key] || [];
      var after = local.added[key] || [];
      var items = (result.added[key] || []).filter(function (it) {
        return !before.some(function (b) { return b.id === it.id; }) ||
          after.some(function (a) { return a.id === it.id; });
      });
      after.forEach(function (it) {
        if (before.some(function (b) { return b.id === it.id; })) return;
        if (!items.some(function (b) { return b.start < it.end && b.end > it.start; })) items.push(it);
      });
      if (items.length) result.added[key] = items.sort(function (a, b) { return a.start - b.start; });
      else delete result.added[key];
    });
    return result;
  }

  blankOverrides = loadOverridesLocalCache();

  function getOverridesSyncBadgeInfo() {
    if (!currentUser) {
      return { text: '本地生效（登录后同步云端）', cls: 'is-local' };
    }
    if (overridesSyncStatus === 'saving') return { text: '同步中…', cls: 'is-saving' };
    if (overridesSyncStatus === 'err') return { text: '同步失败（已存本地）', cls: 'is-err' };
    if (overridesSyncStatus === 'local') return { text: '已存本地', cls: 'is-local' };
    return { text: '已同步云端', cls: '' };
  }

  function updateEditRibbonSyncBadges() {
    var info = getOverridesSyncBadgeInfo();
    contentRoot.querySelectorAll('.gj-be-sync').forEach(function (el) {
      el.className = 'gj-be-sync' + (info.cls ? (' ' + info.cls) : '');
      el.textContent = info.text;
    });
  }

  async function fetchBlankOverridesFromServer() {
    if (!IS_ONLINE) return null;
    try {
      if (window.ZZApi && typeof window.ZZApi.getModuleBlankOverrides === 'function') {
        var res = await window.ZZApi.getModuleBlankOverrides(MODULE_ID);
        if (res && res.ok && res.data && res.data.overrides) {
          return normalizeBlankOverridesObj(res.data.overrides);
        }
        return null;
      }
      var resp = await fetch('/api/modules/' + MODULE_ID + '/blank-overrides', {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!resp.ok) return null;
      var json = await resp.json();
      if (json && json.overrides) return normalizeBlankOverridesObj(json.overrides);
    } catch (e) {}
    return null;
  }

  function flushBlankOverridesSync(keepalive) {
    if (!IS_ONLINE || !currentUser || !overridesReady || !overridesDirty) return;
    if (overridesSaving) return;
    var requestSeq = authSeq;

    var payloadObj = { overrides: blankOverrides };
    var serialized = JSON.stringify(payloadObj);
    if (utf8ByteLength(serialized) > MAX_OVERRIDES_BYTES) {
      overridesDirty = false;
      overridesSyncStatus = 'err';
      updateEditRibbonSyncBadges();
      showToast('挖空配置超过 512 KB 体积上限，未同步到云端', 3200);
      return;
    }

    overridesDirty = false;
    overridesSaving = true;
    overridesSyncStatus = 'saving';
    updateEditRibbonSyncBadges();

    var reqPromise = (window.ZZApi && typeof window.ZZApi.putModuleBlankOverrides === 'function')
      ? window.ZZApi.putModuleBlankOverrides(MODULE_ID, blankOverrides, !!keepalive)
      : fetch('/api/modules/' + MODULE_ID + '/blank-overrides', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          keepalive: !!keepalive,
          body: serialized,
        }).then(function (r) { return { ok: r.ok, status: r.status }; });

    reqPromise.then(function (res) {
      if (requestSeq !== authSeq) return;
      overridesSaving = false;
      if (res && res.ok) {
        overridesSyncStatus = 'ok';
        try {
          localStorage.setItem(BLANK_BASE_KEY, JSON.stringify(JSON.parse(serialized).overrides));
          if (!overridesDirty) localStorage.removeItem(BLANK_OVERRIDES_PENDING_KEY);
        } catch (e) {}
        updateEditRibbonSyncBadges();
        if (overridesDirty) flushBlankOverridesSync(false);
      } else if (res && res.status === 401) {
        overridesSyncStatus = 'err';
        updateEditRibbonSyncBadges();
        showToast('登录已失效，本地已保存，重新登录后可同步挖空配置', 3000);
      } else if (res && res.status === 413) {
        overridesSyncStatus = 'err';
        updateEditRibbonSyncBadges();
        showToast('挖空配置超出 512 KB 上限', 3000);
      } else {
        overridesSyncStatus = 'err';
        updateEditRibbonSyncBadges();
      }
    }).catch(function () {
      if (requestSeq !== authSeq) return;
      overridesSaving = false;
      overridesSyncStatus = 'err';
      updateEditRibbonSyncBadges();
    });
  }

  function saveBlankOverrides(immediate) {
    var payloadStr = JSON.stringify({ overrides: blankOverrides });
    if (utf8ByteLength(payloadStr) > MAX_OVERRIDES_BYTES) {
      showToast('挖空配置超过 512 KB 上限，请先精简自定义挖空', 3200);
      return false;
    }
    saveOverridesLocalCache(blankOverrides);
    try { localStorage.setItem(BLANK_OVERRIDES_PENDING_KEY, '1'); } catch (e) {}
    if (!IS_ONLINE || !currentUser || !overridesReady) {
      overridesSyncStatus = 'local';
      updateEditRibbonSyncBadges();
      return true;
    }
    overridesDirty = true;
    overridesSyncStatus = 'saving';
    updateEditRibbonSyncBadges();
    clearTimeout(overridesSaveTimer);
    if (immediate) {
      flushBlankOverridesSync(false);
    } else {
      overridesSaveTimer = setTimeout(function () { flushBlankOverridesSync(false); }, 180);
    }
    return true;
  }

  window.addEventListener('pagehide', function () {
    flushCloudSync(true);
    flushBlankOverridesSync(true);
  });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') {
      flushCloudSync(true);
      flushBlankOverridesSync(true);
    }
  });

  // ===== Global Stats (via progress.js) =====
  function getBlankOverrideCounts() {
    var disabledObj = blankOverrides.disabled || {};
    var addedObj = blankOverrides.added || {};
    var disabledCount = 0;
    Object.keys(disabledObj).forEach(function (k) {
      if (disabledObj[k] === true) disabledCount++;
    });
    var addedCount = 0;
    var activeCustomIds = new Set();
    Object.keys(addedObj).forEach(function (sk) {
      var arr = addedObj[sk];
      if (!Array.isArray(arr)) return;
      for (var i = 0; i < arr.length; i++) {
        if (arr[i] && arr[i].id && (!slotMap.has(sk) || blankMap.has(arr[i].id))) {
          addedCount++;
          activeCustomIds.add(arr[i].id);
        }
      }
    });
    return { disabledCount: disabledCount, addedCount: addedCount, activeCustomIds: activeCustomIds };
  }

  function getManifestModuleMeta(overrideCounts) {
    if (!manifest || !manifest.totals) return null;
    var baseBlanks = typeof manifest.totals.blanks === 'number' ? manifest.totals.blanks : 0;
    var effBlanks = Math.max(0, baseBlanks - overrideCounts.disabledCount + overrideCounts.addedCount);
    return {
      stats: [
        { key: 'blanks', label: '挖空', total: effBlanks },
        { key: 'pk', label: '排坑', total: manifest.totals.paikeng },
        { key: 'mcqs', label: '选择题', total: manifest.totals.mcqs },
      ],
    };
  }

  function updateGlobalStats() {
    var fn = window.ZZModuleProgress && window.ZZModuleProgress.gongji;
    if (typeof fn !== 'function') return;
    var ovCounts = getBlankOverrideCounts();
    var disabledObj = blankOverrides.disabled || {};
    var filteredBlanks = {};
    Object.keys(state.blanks || {}).forEach(function (bk) {
      if (disabledObj[bk]) return;
      if (bk.indexOf('gj-cb-') === 0 && !ovCounts.activeCustomIds.has(bk)) return;
      filteredBlanks[bk] = state.blanks[bk];
    });
    var effectiveState = {
      blanks: filteredBlanks,
      pk: state.pk,
      mcqs: state.mcqs,
    };
    var summary = fn(effectiveState, getManifestModuleMeta(ovCounts));
    if (!summary || !Array.isArray(summary.parts)) return;
    summary.parts.forEach(function (p) {
      if (p.key === 'blanks') {
        if (statBlanksOk) statBlanksOk.textContent = String(p.done);
        if (statBlanksTotal) statBlanksTotal.textContent = String(p.total);
      } else if (p.key === 'pk') {
        if (statPkOk) statPkOk.textContent = String(p.done);
        if (statPkTotal) statPkTotal.textContent = String(p.total);
      } else if (p.key === 'mcqs') {
        if (statMcqsOk) statMcqsOk.textContent = String(p.done);
        if (statMcqsTotal) statMcqsTotal.textContent = String(p.total);
      }
    });
  }

  // ===== Slot & Block Parsing, Blank Overrides Resolution & Highlight Slicing =====
  function parseSlotText(text, blanksArr, cursorRef, blockId, slotKey, unitId) {
    var src = String(text == null ? '' : text);
    var origBlanks = [];
    var plainParts = [];
    var re = /\{\{([^{}]+)\}\}/g;
    var last = 0;
    var pos = 0;
    var m;

    while ((m = re.exec(src)) !== null) {
      if (m.index > last) {
        var plain = src.slice(last, m.index);
        plainParts.push(plain);
        pos += plain.length;
      }
      var inner = m[1];
      var bIdx = cursorRef.idx++;
      var defined = Array.isArray(blanksArr) ? blanksArr[bIdx] : null;
      if (!defined || !defined.id) throw new Error('缺少挖空 ID ' + blockId);
      var origObj = {
        id: defined.id,
        answer: String(defined.answer != null ? defined.answer : inner),
        alts: Array.isArray(defined.alts) ? defined.alts : [],
        rawText: inner,
        start: pos,
        end: pos + inner.length,
        slotKey: slotKey,
        blockId: blockId,
        unitId: unitId,
      };
      origBlanks.push(origObj);
      origBlankMap.set(origObj.id, origObj);
      plainParts.push(inner);
      pos += inner.length;
      last = re.lastIndex;
    }

    if (last < src.length) {
      plainParts.push(src.slice(last));
    }

    return { plainText: plainParts.join(''), origBlanks: origBlanks };
  }

  function registerSlot(slotMeta) {
    slotMap.set(slotMeta.slotKey, slotMeta);
    var uSlots = unitSlotKeysMap.get(slotMeta.unitId);
    if (!uSlots) {
      uSlots = [];
      unitSlotKeysMap.set(slotMeta.unitId, uSlots);
    }
    uSlots.push(slotMeta.slotKey);

    var uOrig = unitOrigBlanksMap.get(slotMeta.unitId);
    if (!uOrig) {
      uOrig = [];
      unitOrigBlanksMap.set(slotMeta.unitId, uOrig);
    }
    for (var i = 0; i < slotMeta.origBlanks.length; i++) {
      uOrig.push(slotMeta.origBlanks[i].id);
    }
  }

  function parseBlock(block, unitId) {
    var cursorRef = { idx: 0 };

    if (block.type === 'para') {
      var slotKey = block.id;
      var parsedSlot = parseSlotText(block.text, block.blanks, cursorRef, block.id, slotKey, unitId);
      registerSlot({
        slotKey: slotKey,
        blockId: block.id,
        unitId: unitId,
        blockOffset: 0,
        plainText: parsedSlot.plainText,
        origBlanks: parsedSlot.origBlanks,
      });
      return { type: 'para', slotKey: slotKey, restoredText: parsedSlot.plainText };
    }

    if (block.type === 'table') {
      var restoredParts = [];
      var blockOffset = 0;
      var rowsParsed = (Array.isArray(block.rows) ? block.rows : []).map(function (row, rIdx) {
        var rowId = row.id || (block.id + '-r' + rIdx);
        var cellSlotKeys = (Array.isArray(row.cells) ? row.cells : []).map(function (cell, cIdx) {
          var cellSlotKey = rowId + ':c' + cIdx;
          var parsedCell = parseSlotText(cell, block.blanks, cursorRef, block.id, cellSlotKey, unitId);
          registerSlot({
            slotKey: cellSlotKey,
            blockId: block.id,
            unitId: unitId,
            blockOffset: blockOffset,
            plainText: parsedCell.plainText,
            origBlanks: parsedCell.origBlanks,
          });
          restoredParts.push(parsedCell.plainText);
          restoredParts.push('\n');
          blockOffset += parsedCell.plainText.length + 1;
          return cellSlotKey;
        });
        return { id: rowId, cellSlotKeys: cellSlotKeys };
      });
      return { type: 'table', rows: rowsParsed, restoredText: restoredParts.join('') };
    }

    return { type: block.type || 'tip', restoredText: String(block.text || '') };
  }

  function isOrigBlankDisabled(id) {
    return !!(blankOverrides.disabled && blankOverrides.disabled[id]);
  }

  function getSlotActiveBlanks(slotKey) {
    var meta = slotMap.get(slotKey);
    if (!meta) return [];
    var activeOrig = [];
    for (var i = 0; i < meta.origBlanks.length; i++) {
      var ob = meta.origBlanks[i];
      if (!isOrigBlankDisabled(ob.id)) {
        activeOrig.push({
          id: ob.id,
          start: ob.start,
          end: ob.end,
          answer: ob.answer,
          alts: ob.alts,
          slotKey: slotKey,
          blockId: meta.blockId,
          unitId: meta.unitId,
          isCustom: false,
        });
      }
    }
    var addedList = (blankOverrides.added && blankOverrides.added[slotKey]) || [];
    var activeCustom = [];
    for (var j = 0; j < addedList.length; j++) {
      var item = addedList[j];
      if (item.start < 0 || item.end <= item.start || item.end > meta.plainText.length) continue;
      if (item.answer && item.answer !== meta.plainText.slice(item.start, item.end)) continue;
      var overlapsOrig = activeOrig.some(function (ob) { return ob.start < item.end && ob.end > item.start; });
      if (overlapsOrig) continue;
      var overlapsCustom = activeCustom.some(function (cb) { return cb.start < item.end && cb.end > item.start; });
      if (overlapsCustom) continue;
      activeCustom.push({
        id: item.id,
        start: item.start,
        end: item.end,
        answer: meta.plainText.slice(item.start, item.end),
        alts: [],
        slotKey: slotKey,
        blockId: meta.blockId,
        unitId: meta.unitId,
        isCustom: true,
      });
    }
    return activeOrig.concat(activeCustom).sort(function (a, b) { return a.start - b.start; });
  }

  function rebuildActiveBlanks() {
    blankMap.clear();
    slotMap.forEach(function (meta, slotKey) {
      var actives = getSlotActiveBlanks(slotKey);
      for (var i = 0; i < actives.length; i++) {
        blankMap.set(actives[i].id, actives[i]);
      }
    });
  }

  function unitHasBlankOverrides(unitId) {
    var origIds = unitOrigBlanksMap.get(unitId) || [];
    for (var i = 0; i < origIds.length; i++) {
      if (isOrigBlankDisabled(origIds[i])) return true;
    }
    var slots = unitSlotKeysMap.get(unitId) || [];
    for (var j = 0; j < slots.length; j++) {
      if (blankOverrides.added && blankOverrides.added[slots[j]] && blankOverrides.added[slots[j]].length > 0) {
        return true;
      }
    }
    return false;
  }

  function unitHasEditableSlots(unitId) {
    var slots = unitSlotKeysMap.get(unitId);
    return !!(slots && slots.length > 0);
  }

  function buildSlotHighlightSpans(slotKey, blockId) {
    var meta = slotMap.get(slotKey);
    if (!meta) return [];
    var plainText = meta.plainText || '';
    var spans = [];
    var hlList = state.hl && state.hl[slotKey];
    if (Array.isArray(hlList)) {
      for (var i = 0; i < hlList.length; i++) {
        var item = hlList[i];
        if (!item || !item.q) continue;
        var start = -1;
        var end = -1;
        if (
          Number.isInteger(item.start) &&
          Number.isInteger(item.end) &&
          item.start >= 0 &&
          item.end > item.start &&
          item.end <= plainText.length &&
          plainText.slice(item.start, item.end) === item.q
        ) {
          start = item.start;
          end = item.end;
        } else {
          var pos = plainText.indexOf(item.q);
          if (pos !== -1) {
            start = pos;
            end = pos + item.q.length;
          }
        }
        if (start === -1 || end <= start) continue;
        spans.push({
          start: start,
          end: end,
          c: item.c || 0,
          hlKey: slotKey,
          hlIdx: i,
          isFlash: false,
        });
      }
    }
    if (flashTarget && flashTarget.blockId === blockId && flashTarget.quote) {
      var fPos = plainText.indexOf(flashTarget.quote);
      if (fPos !== -1) {
        spans.push({ start: fPos, end: fPos + flashTarget.quote.length, isFlash: true });
      } else {
        var entry = blockMap.get(blockId);
        if (entry && entry.parsed && entry.parsed.restoredText) {
          var bPos = entry.parsed.restoredText.indexOf(flashTarget.quote);
          if (bPos !== -1) {
            var relS = bPos - (meta.blockOffset || 0);
            var relE = bPos + flashTarget.quote.length - (meta.blockOffset || 0);
            if (relE > 0 && relS < plainText.length) {
              spans.push({
                start: Math.max(0, relS),
                end: Math.min(plainText.length, relE),
                isFlash: true,
              });
            }
          }
        }
      }
    }
    return spans;
  }

  function findLegacyNoteSlotForTable(blockId, anchorText) {
    var entry = blockMap.get(blockId);
    if (!entry || !entry.parsed || entry.parsed.type !== 'table') return '';
    var rows = entry.parsed.rows || [];
    var firstKey = '';
    for (var r = 0; r < rows.length; r++) {
      var keys = rows[r].cellSlotKeys || [];
      for (var c = 0; c < keys.length; c++) {
        var sk = keys[c];
        if (!firstKey) firstKey = sk;
        if (anchorText) {
          var sm = slotMap.get(sk);
          if (sm && sm.plainText.indexOf(anchorText) !== -1) return sk;
        }
      }
    }
    return firstKey;
  }

  function collectSlotNoteEntries(blockId, slotKey) {
    var meta = slotMap.get(slotKey);
    if (!meta || !state.notes) return [];
    var rawPairs = [];
    var seenIds = new Set();

    var blockNotes = state.notes[blockId];
    if (Array.isArray(blockNotes)) {
      for (var i = 0; i < blockNotes.length; i++) {
        var bn = blockNotes[i];
        if (!bn || !bn.id || seenIds.has(bn.id)) continue;
        var bnSlot = bn.slotKey || '';
        if (bnSlot) {
          if (bnSlot !== slotKey) continue;
        } else if (slotKey !== blockId) {
          var matchedSlot = findLegacyNoteSlotForTable(blockId, (bn.anchorText || bn.quote || '').trim());
          if (matchedSlot !== slotKey) continue;
        }
        seenIds.add(bn.id);
        rawPairs.push({ noteKey: blockId, note: bn });
      }
    }

    if (slotKey && slotKey !== blockId) {
      var cellNotes = state.notes[slotKey];
      if (Array.isArray(cellNotes)) {
        for (var j = 0; j < cellNotes.length; j++) {
          var cn = cellNotes[j];
          if (!cn || !cn.id || seenIds.has(cn.id)) continue;
          seenIds.add(cn.id);
          rawPairs.push({ noteKey: slotKey, note: cn });
        }
      }
    }

    var out = [];
    var plain = meta.plainText || '';
    for (var k = 0; k < rawPairs.length; k++) {
      var n = rawPairs[k].note;
      var nk = rawPairs[k].noteKey;
      var anchorText = (n.anchorText || n.quote || '').trim();
      var text = (typeof n.text === 'string' && n.text.length > 0) ? n.text : (n.content || '');
      if (!text.trim()) continue;
      var color = normNoteColor(n.color);
      var pos = -1;
      if (anchorText) {
        if (
          Number.isInteger(n.start) &&
          Number.isInteger(n.end) &&
          n.start >= 0 &&
          n.end > n.start &&
          n.end <= plain.length &&
          plain.slice(n.start, n.end) === anchorText
        ) {
          pos = n.start;
        } else if (
          Number.isInteger(n.anchorStart) &&
          n.anchorStart >= 0 &&
          plain.slice(n.anchorStart, n.anchorStart + anchorText.length) === anchorText
        ) {
          pos = n.anchorStart;
        } else {
          pos = plain.indexOf(anchorText);
        }
      }
      out.push({
        id: n.id,
        noteKey: nk,
        note: n,
        color: color,
        anchorText: anchorText,
        text: text,
        start: pos,
        end: pos !== -1 ? (pos + anchorText.length) : -1,
        anchored: pos !== -1,
      });
    }
    return out;
  }

  function renderNoteCapsuleHtml(noteEntry, isStack, showQuotePrefix) {
    var color = normNoteColor(noteEntry.color);
    var text = String(noteEntry.text || '');
    var isLong = isLongNoteText(text);
    var isExpanded = isLong && expandedNotes.has(noteEntry.id);
    var cls = 'gj-nt' + (isLong && !isExpanded ? ' is-long' : '') + (isStack ? ' is-stack' : '');
    if (hotNoteId && hotNoteId === noteEntry.id) cls += ' is-hot';
    var attrs = ' data-c="' + esc(color) + '" data-gj-note-id="' + esc(noteEntry.id) + '" data-gj-note-key="' + esc(noteEntry.noteKey) + '" data-gj-ignore-offset="1"';
    var prefix = (showQuotePrefix && noteEntry.anchorText)
      ? '<span class="gj-nt-tag">' + esc(noteEntry.anchorText) + '</span>'
      : '';
    var html = '<span class="' + cls + '"' + attrs + '>' + prefix + esc(text) + '</span>';
    if (isLong) {
      html += '<button type="button" class="gj-nt-more" data-c="' + esc(color) + '" data-gj-note-toggle="' + esc(noteEntry.id) + '" data-gj-ignore-offset="1">' + (isExpanded ? '收起 ▴' : '展开 ▾') + '</button>';
    }
    return html;
  }

  function emitCapsulesEndingInRange(anchoredNotes, rangeStart, rangeEnd, emittedSet) {
    if (!anchoredNotes || anchoredNotes.length === 0) return '';
    var ending = [];
    for (var i = 0; i < anchoredNotes.length; i++) {
      var ne = anchoredNotes[i];
      if (!emittedSet.has(ne.id) && ne.end > rangeStart && ne.end <= rangeEnd) {
        ending.push(ne);
      }
    }
    if (ending.length === 0) return '';
    var html = '';
    for (var j = 0; j < ending.length; j++) {
      emittedSet.add(ending[j].id);
      html += renderNoteCapsuleHtml(ending[j], j > 0, false);
    }
    return html;
  }

  // Safely slice a single text token against slot-local highlight, flash & inline note marks without overlapping tags
  function renderTextTokenWithSpans(token, slotKey, spans, anchoredNotes, emittedSet) {
    var slotStart = token.start;
    var slotEnd = token.end;
    var relevantSpans = [];
    if (spans && spans.length > 0) {
      for (var i = 0; i < spans.length; i++) {
        var sp = spans[i];
        if (sp.end > slotStart && sp.start < slotEnd) {
          relevantSpans.push(sp);
        }
      }
    }
    var relevantNotes = [];
    if (anchoredNotes && anchoredNotes.length > 0) {
      for (var n = 0; n < anchoredNotes.length; n++) {
        var ne = anchoredNotes[n];
        if (ne.end > slotStart && ne.start < slotEnd) {
          relevantNotes.push(ne);
        }
      }
    }
    if (relevantSpans.length === 0 && relevantNotes.length === 0) return esc(token.text);

    var pts = [slotStart, slotEnd];
    for (var j = 0; j < relevantSpans.length; j++) {
      var s = Math.max(slotStart, relevantSpans[j].start);
      var e = Math.min(slotEnd, relevantSpans[j].end);
      if (pts.indexOf(s) === -1) pts.push(s);
      if (pts.indexOf(e) === -1) pts.push(e);
    }
    for (var m = 0; m < relevantNotes.length; m++) {
      var ns = Math.max(slotStart, relevantNotes[m].start);
      var nePos = Math.min(slotEnd, relevantNotes[m].end);
      if (pts.indexOf(ns) === -1) pts.push(ns);
      if (pts.indexOf(nePos) === -1) pts.push(nePos);
    }
    pts.sort(function (a, b) { return a - b; });

    var out = '';
    for (var k = 0; k < pts.length - 1; k++) {
      var segS = pts[k];
      var segE = pts[k + 1];
      if (segE <= segS) continue;
      var slice = token.text.slice(segS - slotStart, segE - slotStart);

      var flashMatch = null;
      var hlMatch = null;
      for (var r = 0; r < relevantSpans.length; r++) {
        var cand = relevantSpans[r];
        if (cand.start <= segS && cand.end >= segE) {
          if (cand.isFlash) flashMatch = cand;
          else hlMatch = cand;
        }
      }

      var noteMatch = null;
      for (var q = 0; q < relevantNotes.length; q++) {
        var nCand = relevantNotes[q];
        if (nCand.start <= segS && nCand.end >= segE) {
          if (!noteMatch || nCand.end === segE) noteMatch = nCand;
        }
      }

      var inner = esc(slice);
      if (noteMatch) {
        var isFinalSeg = segE === noteMatch.end;
        var nmCls = 'gj-nm' + (isFinalSeg ? '' : ' is-cont') + (hotNoteId && hotNoteId === noteMatch.id ? ' is-hot' : '');
        inner = '<span class="' + nmCls + '" data-c="' + esc(noteMatch.color) + '" data-gj-note-id="' + esc(noteMatch.id) + '" data-gj-note-key="' + esc(noteMatch.noteKey) + '">' + inner + '</span>';
      }

      if (flashMatch) {
        out += '<mark class="gj-span-flash">' + inner + '</mark>';
      } else if (hlMatch) {
        var rmKey = hlMatch.hlKey || slotKey;
        out += '<mark class="gj-hl gj-hl-c' + hlMatch.c + '" data-gj-rm-hl="' + esc(rmKey) + '|' + hlMatch.hlIdx + '" title="点击取消重点高亮">' + inner + '</mark>';
      } else {
        out += inner;
      }

      if (emittedSet && relevantNotes.length > 0) {
        var endingHere = [];
        for (var u = 0; u < relevantNotes.length; u++) {
          var endCand = relevantNotes[u];
          if (endCand.end === segE && !emittedSet.has(endCand.id)) {
            endingHere.push(endCand);
          }
        }
        for (var v = 0; v < endingHere.length; v++) {
          emittedSet.add(endingHere[v].id);
          out += renderNoteCapsuleHtml(endingHere[v], v > 0, false);
        }
      }
    }
    return out;
  }

  function renderBlankHtml(blankObj, isFlashed) {
    var id = blankObj.id;
    var st = state.blanks[id];
    var flashCls = isFlashed ? ' gj-blank-flash' : '';
    var inner = '';

    if (st && st.revealed) {
      inner =
        '<span class="gj-blank-graded is-revealed" data-gj-blank-reedit="' + esc(id) + '" title="点击重新作答">' +
          '<span class="gj-blank-diff">' + esc(blankObj.answer) + '</span>' +
        '</span>';
    } else if (st && st.graded) {
      if (st.ok) {
        inner =
          '<span class="gj-blank-graded is-ok" data-gj-blank-reedit="' + esc(id) + '" title="点击重新作答">' +
            '<span class="gj-blank-diff">' + esc(st.matched || blankObj.answer) + '<span class="gj-d-check" data-gj-ignore-offset="1">✓</span></span>' +
          '</span>';
      } else {
        var diffHtml = buildInlineDiffHtml(st.val, blankObj.answer);
        var hasTyped = String(st.val || '').trim().length > 0;
        inner =
          '<span class="gj-blank-graded is-err" data-gj-blank-reedit="' + esc(id) + '" title="点击重新作答">' +
            '<span class="gj-blank-diff">' + diffHtml + '</span>' +
            (hasTyped ? '<span class="gj-blank-ans-pill" data-gj-ignore-offset="1">✓ ' + esc(blankObj.answer) + '</span>' : '') +
          '</span>';
      }
    } else {
      var val = st && typeof st.val === 'string' ? st.val : '';
      var w = blankWidthEm(blankObj.answer, val);
      inner =
        '<input class="gj-blank-input" type="text" maxlength="120" data-gj-blank-input="' + esc(id) + '" value="' + esc(val) + '" style="width:' + w + '" autocomplete="off" spellcheck="false" aria-label="填空作答" />' +
        '<button class="gj-blank-peek" type="button" data-gj-blank-peek="' + esc(id) + '" data-gj-ignore-offset="1" title="查看本空答案">看</button>';
    }

    return '<span class="gj-blank-wrap' + flashCls + '" data-gj-blank-wrap="' + esc(id) + '">' + inner + '</span>';
  }

  function renderSlotNormalHtml(slotKey, blockId) {
    var meta = slotMap.get(slotKey);
    if (!meta) return '';
    var active = getSlotActiveBlanks(slotKey);
    var spans = buildSlotHighlightSpans(slotKey, blockId);
    var slotNotes = collectSlotNoteEntries(blockId, slotKey);
    var anchoredNotes = slotNotes.filter(function (ne) { return ne.anchored; });
    var unanchoredNotes = slotNotes.filter(function (ne) { return !ne.anchored; });
    var emittedSet = new Set();
    var html = '';
    var pos = 0;
    for (var i = 0; i < active.length; i++) {
      var ab = active[i];
      if (ab.start > pos) {
        var gapTok = {
          type: 'text',
          text: meta.plainText.slice(pos, ab.start),
          start: pos,
          end: ab.start,
        };
        html += renderTextTokenWithSpans(gapTok, slotKey, spans, anchoredNotes, emittedSet);
      }
      var flashed = false;
      for (var j = 0; j < spans.length; j++) {
        if (spans[j].isFlash && spans[j].end > ab.start && spans[j].start < ab.end) {
          flashed = true;
          break;
        }
      }
      html += renderBlankHtml(ab, flashed);
      html += emitCapsulesEndingInRange(anchoredNotes, ab.start, ab.end, emittedSet);
      pos = ab.end;
    }
    if (pos < meta.plainText.length) {
      var tailTok = {
        type: 'text',
        text: meta.plainText.slice(pos),
        start: pos,
        end: meta.plainText.length,
      };
      html += renderTextTokenWithSpans(tailTok, slotKey, spans, anchoredNotes, emittedSet);
    }
    for (var k = 0; k < anchoredNotes.length; k++) {
      if (!emittedSet.has(anchoredNotes[k].id)) {
        emittedSet.add(anchoredNotes[k].id);
        html += renderNoteCapsuleHtml(anchoredNotes[k], true, false);
      }
    }
    for (var u = 0; u < unanchoredNotes.length; u++) {
      html += renderNoteCapsuleHtml(unanchoredNotes[u], true, true);
    }
    return html;
  }

  function renderSlotEditHtml(slotKey) {
    var meta = slotMap.get(slotKey);
    if (!meta) return '';
    var active = getSlotActiveBlanks(slotKey);
    var slotNotes = collectSlotNoteEntries(meta.blockId, slotKey);
    var anchoredNotes = slotNotes.filter(function (ne) { return ne.anchored; });
    var unanchoredNotes = slotNotes.filter(function (ne) { return !ne.anchored; });
    var emittedSet = new Set();
    var chips = active.map(function (ab) {
      return {
        kind: ab.isCustom ? 'custom' : 'orig',
        id: ab.id,
        start: ab.start,
        end: ab.end,
        text: ab.answer,
      };
    });
    for (var i = 0; i < meta.origBlanks.length; i++) {
      var ob = meta.origBlanks[i];
      if (isOrigBlankDisabled(ob.id)) {
        var covered = active.some(function (ab) { return ab.start < ob.end && ab.end > ob.start; });
        if (!covered) {
          chips.push({ kind: 'disabled', id: ob.id, start: ob.start, end: ob.end, text: ob.rawText });
        }
      }
    }
    chips.sort(function (a, b) { return a.start - b.start; });

    var inner = '';
    var pos = 0;
    for (var j = 0; j < chips.length; j++) {
      var ch = chips[j];
      if (ch.start > pos) {
        var editGapTok = {
          type: 'text',
          text: meta.plainText.slice(pos, ch.start),
          start: pos,
          end: ch.start,
        };
        inner += renderTextTokenWithSpans(editGapTok, slotKey, [], anchoredNotes, emittedSet);
      }
      if (ch.kind === 'orig') {
        inner += '<span class="gj-be-chip is-orig"><span class="gj-be-text">' + esc(ch.text) + '</span>' +
          '<button type="button" class="gj-be-btn is-del" data-gj-be-disable="' + esc(ch.id) + '" data-gj-ignore-offset="1" title="取消此挖空（恢复正文）" aria-label="取消此挖空"></button></span>';
      } else if (ch.kind === 'custom') {
        inner += '<span class="gj-be-chip is-custom"><span class="gj-be-text">' + esc(ch.text) + '</span>' +
          '<button type="button" class="gj-be-btn is-del" data-gj-be-remove="' + esc(slotKey) + '|' + esc(ch.id) + '" data-gj-ignore-offset="1" title="删除此自定义挖空" aria-label="删除自定义挖空"></button></span>';
      } else {
        inner += '<span class="gj-be-chip is-disabled"><span class="gj-be-text">' + esc(ch.text) + '</span>' +
          '<button type="button" class="gj-be-btn is-add" data-gj-be-restore="' + esc(ch.id) + '" data-gj-ignore-offset="1" title="恢复为原挖空" aria-label="恢复原挖空"></button></span>';
      }
      inner += emitCapsulesEndingInRange(anchoredNotes, ch.start, ch.end, emittedSet);
      pos = ch.end;
    }
    if (pos < meta.plainText.length) {
      var editTailTok = {
        type: 'text',
        text: meta.plainText.slice(pos),
        start: pos,
        end: meta.plainText.length,
      };
      inner += renderTextTokenWithSpans(editTailTok, slotKey, [], anchoredNotes, emittedSet);
    }
    for (var k = 0; k < anchoredNotes.length; k++) {
      if (!emittedSet.has(anchoredNotes[k].id)) {
        emittedSet.add(anchoredNotes[k].id);
        inner += renderNoteCapsuleHtml(anchoredNotes[k], true, false);
      }
    }
    for (var u = 0; u < unanchoredNotes.length; u++) {
      inner += renderNoteCapsuleHtml(unanchoredNotes[u], true, true);
    }
    return '<span class="gj-be-slot" data-gj-be-slot="' + esc(slotKey) + '">' + inner + '</span>';
  }

  function tipKindClass(kind) {
    if (kind === '口诀') return ' is-koujue';
    if (kind === '做题方法') return ' is-fangfa';
    if (kind === '公式') return ' is-gongshi';
    return '';
  }

  function renderBlockHtml(blockId) {
    var entry = blockMap.get(blockId);
    if (!entry) return '';
    var block = entry.block;
    var parsed = entry.parsed;
    var isEditMode = editingBlankUnits.has(entry.unitId);
    var isBlockFlashed = !isEditMode && flashTarget && flashTarget.blockId === blockId;
    var flashCls = isBlockFlashed ? ' gj-block-flash' : '';

    if (block.type === 'para') {
      var paraInner = isEditMode
        ? renderSlotEditHtml(parsed.slotKey)
        : renderSlotNormalHtml(parsed.slotKey, blockId);
      return (
        '<div class="gj-block' + flashCls + '" data-block-id="' + esc(blockId) + '" data-gj-block="' + esc(blockId) + '" data-gj-hl-block="' + esc(blockId) + '">' +
          '<p class="gj-para" data-gj-slot="' + esc(parsed.slotKey) + '">' + paraInner + '</p>' +
        '</div>'
      );
    }

    if (block.type === 'table') {
      var cols = Array.isArray(block.columns) ? block.columns : [];
      var colCount = cols.length > 0 ? cols.length : (parsed.rows.length > 0 ? parsed.rows[0].cellSlotKeys.length : 0);
      var thead = cols.length > 0
        ? '<thead><tr>' + cols.map(function (c) { return '<th>' + esc(c) + '</th>'; }).join('') + '</tr></thead>'
        : '';
      var tbody = '<tbody>' + parsed.rows.map(function (row) {
        return '<tr data-row-id="' + esc(row.id || '') + '">' +
          row.cellSlotKeys.map(function (cSlotKey) {
            return '<td data-gj-slot="' + esc(cSlotKey) + '">' + (isEditMode ? renderSlotEditHtml(cSlotKey) : renderSlotNormalHtml(cSlotKey, blockId)) + '</td>';
          }).join('') +
        '</tr>';
      }).join('') + '</tbody>';

      return (
        '<div class="gj-block gj-table-block' + flashCls + '" data-block-id="' + esc(blockId) + '" data-gj-block="' + esc(blockId) + '" data-gj-hl-block="' + esc(blockId) + '">' +
          (block.caption ? '<div class="gj-table-caption">' + esc(block.caption) + '</div>' : '') +
          '<div class="gj-table-scroll"><table class="gj-table" data-cols="' + colCount + '">' + thead + tbody + '</table></div>' +
        '</div>'
      );
    }

    // tip block (no blanks)
    var kind = block.tipKind || '易错点';
    return (
      '<div class="gj-block gj-tip' + tipKindClass(kind) + flashCls + '" data-block-id="' + esc(blockId) + '">' +
        '<div class="gj-tip-head">' +
          '<span class="gj-tip-kind">' + esc(kind) + '</span>' +
          (block.title ? '<span class="gj-tip-title">' + esc(block.title) + '</span>' : '') +
        '</div>' +
        '<div class="gj-tip-text">' + esc(block.text || '') + '</div>' +
      '</div>'
    );
  }

  // ===== Render Unit-Level Compact Journal Note Capsules =====
  function renderUnitNotesHtml(unitId) {
    var list = state.notes && state.notes[unitId];
    if (!Array.isArray(list) || list.length === 0) return '';
    var u = unitMap.get(unitId);
    var uTitle = u && u.title ? u.title : '';
    return list.map(function (n) {
      var anchorText = (n.anchorText || n.quote || '').trim();
      var text = (typeof n.text === 'string' && n.text.length > 0) ? n.text : (n.content || '');
      if (!text.trim()) return '';
      var showTag = !!(anchorText && anchorText !== uTitle && anchorText !== '单元手账笔记' && anchorText !== '手账笔记');
      var entry = {
        id: n.id,
        noteKey: unitId,
        note: n,
        color: normNoteColor(n.color),
        anchorText: anchorText,
        text: text,
      };
      return '<span class="gj-nt-unit-item">' + renderNoteCapsuleHtml(entry, false, showTag) + '</span>';
    }).join('');
  }

  function rerenderUnitNotes(unitId) {
    var el = contentRoot.querySelector('[data-gj-unit-notes="' + cssEsc(unitId) + '"]');
    if (el) el.innerHTML = renderUnitNotesHtml(unitId);
  }

  // ===== Render & Grade 排坑手册 Item =====
  function getPkText(item) {
    if (!item) return '';
    return String(item.text != null ? item.text : (item.wrong != null ? item.wrong : ''));
  }

  function isPkItemCorrect(item) {
    return !!(item && item.isCorrect === true);
  }

  function getPkWrongSpan(item, text) {
    if (!item || isPkItemCorrect(item)) return null;
    var wp = typeof item.wrongPhrase === 'string' ? item.wrongPhrase : '';
    if (wp) {
      var idx = text.indexOf(wp);
      if (idx !== -1) {
        return { start: idx, end: idx + wp.length, text: wp };
      }
    }
    if (typeof item.right === 'string' && item.right && item.right !== text) {
      var core = getMinimalCoreCorrection(text, item.right);
      if (core.minOrig) {
        return { start: core.pre, end: text.length - core.suf, text: core.minOrig };
      }
    }
    return null;
  }

  function getPkCandidateCorrections(item, text, wrongSpan) {
    var list = [];
    if (Array.isArray(item.corrections)) {
      item.corrections.forEach(function (c) {
        if (typeof c === 'string' && c.trim()) list.push(c.trim());
      });
    }
    if (list.length) return list;
    if (typeof item.right === 'string' && item.right.trim()) {
      var rightTrim = item.right.trim();
      var core = getMinimalCoreCorrection(text, rightTrim);
      if (core.minCorr && list.indexOf(core.minCorr) === -1) {
        list.push(core.minCorr);
      }
      if (wrongSpan && rightTrim.indexOf(text.slice(0, wrongSpan.start)) === 0) {
        var tail = text.slice(wrongSpan.end);
        if (!tail || rightTrim.slice(rightTrim.length - tail.length) === tail) {
          var mid = rightTrim.slice(wrongSpan.start, rightTrim.length - tail.length).trim();
          if (mid && list.indexOf(mid) === -1) list.push(mid);
        }
      }
      if (list.indexOf(rightTrim) === -1) list.push(rightTrim);
    }
    return list;
  }

  function extractPkCoreKeywords(item, text, wrongSpan, candidates) {
    var diffKws = new Set();
    var fullKws = new Set();
    var textSem = pkSemNorm(text);

    function addTo(targetSet, raw, allowSingle) {
      var k = pkLooseNorm(raw);
      if (isValidPkKeyword(k, allowSingle)) targetSet.add(k);
      var base = normStandaloneCnNum(pkSemNorm(raw));
      if (isValidPkKeyword(base, allowSingle)) targetSet.add(base);
    }

    function addSplitPhrases(targetSet, raw, allowSingle) {
      var segs = String(raw || '').split(/[，。、；：！？（）()【】《》“”‘’"'—·…\s,.;:!?]+/).filter(Boolean);
      for (var s = 0; s < segs.length; s++) {
        addTo(targetSet, segs[s], allowSingle);
      }
    }

    // A. From item.corrections[]
    for (var i = 0; i < candidates.length; i++) {
      var corr = candidates[i];
      var corrLoose = pkLooseNorm(corr);
      if (corrLoose) addTo(fullKws, corr, true);

      // Concise explicit corrections go into diffKws unless mostly identical to wrongSpan (e.g. only adding "不")
      var isShortCand = corrLoose && corrLoose.length <= 8;
      if (isShortCand) {
        var sharesMostOfWrong = false;
        if (wrongSpan) {
          var wSem = pkSemNorm(wrongSpan.text);
          var cSem = pkSemNorm(corr);
          var mcShort = getMinimalCoreCorrection(wSem, cSem);
          if (cSem && mcShort.minCorr && mcShort.minCorr.length <= cSem.length * 0.45) {
            sharesMostOfWrong = true;
          }
        }
        if (!sharesMostOfWrong && (!textSem || textSem.indexOf(corrLoose) === -1 || (wrongSpan && pkSemNorm(wrongSpan.text).indexOf(corrLoose) !== -1))) {
          addTo(diffKws, corr, true);
        }
      }

      if (wrongSpan) {
        // Clause-aligned diff handles multi-error and swapped-clause statements cleanly
        var wClauses = wrongSpan.text.split(/[，。、；：！？,.;:!?]+/).filter(Boolean);
        var cClauses = corr.split(/[，。、；：！？,.;:!?]+/).filter(Boolean);
        if (wClauses.length > 1 && wClauses.length === cClauses.length) {
          for (var ci = 0; ci < cClauses.length; ci++) {
            var cDiff = computeCharLcsDiff(wClauses[ci], cClauses[ci]);
            for (var bi = 0; bi < cDiff.bDiffs.length; bi++) {
              var cExp = expandDiffSpanKeywords(cClauses[ci], cDiff.bDiffs[bi]);
              for (var ei = 0; ei < cExp.length; ei++) addSplitPhrases(diffKws, cExp[ei], false);
            }
            if (pkLooseNorm(wClauses[ci]) !== pkLooseNorm(cClauses[ci])) {
              addTo(fullKws, cClauses[ci], false);
            }
          }
        }
        // Whole-span LCS diff between wrongSpan and candidate correction
        var spanDiff = computeCharLcsDiff(wrongSpan.text, corr);
        for (var sbi = 0; sbi < spanDiff.bDiffs.length; sbi++) {
          var sExp = expandDiffSpanKeywords(corr, spanDiff.bDiffs[sbi]);
          for (var sei = 0; sei < sExp.length; sei++) addSplitPhrases(diffKws, sExp[sei], false);
        }
        // Minimal prefix/suffix core diff
        var mc = getMinimalCoreCorrection(wrongSpan.text, corr);
        if (mc.minCorr) {
          addTo(diffKws, mc.minCorr, true);
          addSplitPhrases(diffKws, mc.minCorr, false);
        }
      } else {
        addSplitPhrases(diffKws, corr, false);
      }
    }

    // B. From item.right relative to text (newly added / replaced words)
    if (typeof item.right === 'string' && item.right && item.right !== text) {
      var rDiff = computeCharLcsDiff(text, item.right);
      for (var ri = 0; ri < rDiff.bDiffs.length; ri++) {
        var rExp = expandDiffSpanKeywords(item.right, rDiff.bDiffs[ri]);
        for (var rei = 0; rei < rExp.length; rei++) {
          addSplitPhrases(diffKws, rExp[rei], false);
        }
      }
    }

    return {
      diffKws: Array.from(diffKws),
      fullKws: Array.from(fullKws),
    };
  }

  function evaluatePkSelectionEdit(item, selStart, selEnd, replaceVal) {
    var text = getPkText(item);
    var wrongSpan = getPkWrongSpan(item, text);
    var candidates = getPkCandidateCorrections(item, text, wrongSpan);

    // 1. Full resulting sentence check against item.right
    var userSent = text.slice(0, selStart) + replaceVal + text.slice(selEnd);
    if (pkSemNorm(userSent) === pkSemNorm(text) || !pkSemNorm(replaceVal)) return { ok: false, hitWrong: false };
    if (item.right && isPkValueMatch(userSent, item.right)) {
      return { ok: true, hitWrong: true };
    }

    // 2. Relaxed selection check: overlaps any valid core char of wrongSpan OR any actual diff span between text and right
    var hitWrong = !wrongSpan;
    if (wrongSpan) {
      var ovStart = Math.max(selStart, wrongSpan.start);
      var ovEnd = Math.min(selEnd, wrongSpan.end);
      if (ovEnd > ovStart) {
        var ovText = text.slice(ovStart, ovEnd);
        if (pkLooseNorm(ovText).length >= 1 || pkSemNorm(ovText).length >= 1) {
          hitWrong = true;
        }
      }
    }
    if (!hitWrong && typeof item.right === 'string' && item.right && item.right !== text) {
      var rightDiff = computeCharLcsDiff(text, item.right);
      for (var d = 0; d < rightDiff.aDiffs.length; d++) {
        var ds = rightDiff.aDiffs[d];
        var dovS = Math.max(selStart, ds.start);
        var dovE = Math.min(selEnd, ds.end);
        if (dovE > dovS && (pkLooseNorm(text.slice(dovS, dovE)).length >= 1 || pkSemNorm(text.slice(dovS, dovE)).length >= 1)) {
          hitWrong = true;
          break;
        }
      }
    }

    if (!hitWrong) {
      return { ok: false, hitWrong: false };
    }

    // 3. Direct / window / minimal-core match against candidates
    for (var i = 0; i < candidates.length; i++) {
      var corr = candidates[i];
      if (isPkValueMatch(replaceVal, corr)) {
        return { ok: true, hitWrong: true };
      }
      if (wrongSpan) {
        var uStart = Math.min(selStart, wrongSpan.start);
        var uEnd = Math.max(selEnd, wrongSpan.end);
        var userWin = text.slice(uStart, selStart) + replaceVal + text.slice(selEnd, uEnd);
        var expWin = text.slice(uStart, wrongSpan.start) + corr + text.slice(wrongSpan.end, uEnd);
        if (isPkValueMatch(userWin, expWin)) {
          return { ok: true, hitWrong: true };
        }
        var minCore = getMinimalCoreCorrection(wrongSpan.text, corr);
        if (minCore.minCorr && selStart <= wrongSpan.start + minCore.pre && selEnd >= wrongSpan.end - minCore.suf && isPkValueMatch(replaceVal, minCore.minCorr)) {
          return { ok: true, hitWrong: true };
        }
      }
    }

    // 4. Loose keyword match: userCore contains any core keyword OR is contained by any core keyword
    var userCore = pkLooseNorm(replaceVal);
    var selCore = pkLooseNorm(text.slice(selStart, selEnd));
    if (userCore && userCore !== selCore) {
      var extracted = extractPkCoreKeywords(item, text, wrongSpan, candidates);
      var diffKws = extracted.diffKws;
      var fullKws = extracted.fullKws;
      var userIsValidSub = userCore.length >= 2 || PK_SINGLE_CORE_RE.test(userCore);
      var userInSelOrig = !!(selCore && selCore.indexOf(userCore) !== -1);
      var textSem = pkSemNorm(text);
      var userInOriginalText = !!(textSem && textSem.indexOf(userCore) !== -1);

      for (var ki = 0; ki < diffKws.length; ki++) {
        var dk = diffKws[ki];
        if (!dk) continue;
        if (userCore === dk) return { ok: true, hitWrong: true };
        if (dk.length >= 2 && userCore.indexOf(dk) !== -1) {
          return { ok: true, hitWrong: true };
        }
        if (userIsValidSub && !userInSelOrig && dk.indexOf(userCore) !== -1) {
          return { ok: true, hitWrong: true };
        }
      }

      for (var fi = 0; fi < fullKws.length; fi++) {
        var fk = fullKws[fi];
        if (!fk) continue;
        if (userCore === fk) return { ok: true, hitWrong: true };
        if (fk.length >= 2 && userCore.indexOf(fk) !== -1) {
          return { ok: true, hitWrong: true };
        }
        if (userIsValidSub && !userInSelOrig && !userInOriginalText && fk.indexOf(userCore) !== -1) {
          return { ok: true, hitWrong: true };
        }
      }
    }

    return { ok: false, hitWrong: true };
  }

  function renderPkSentenceHtml(item, st) {
    var text = getPkText(item);
    var isCorr = isPkItemCorrect(item);
    var isLegacyBad = !!(st && st.mode === 'graded' && st.status === 'bad' && !st.userJudge && !st.judged && !st.edit && !st.revealed);
    var showOfficial = !!(st && (st.revealed || isLegacyBad || (st.judged === 'wrong' && !isCorr)));

    if (showOfficial && !isCorr) {
      var wrongSpan = getPkWrongSpan(item, text);
      if (wrongSpan) {
        var corr0 = Array.isArray(item.corrections) && item.corrections[0] ? item.corrections[0] : '';
        return (
          esc(text.slice(0, wrongSpan.start)) +
          '<span class="gj-pk-wrong-strike">' + esc(text.slice(wrongSpan.start, wrongSpan.end)) + '</span>' +
          (corr0 ? '<span class="gj-pk-trap-fix">' + esc(corr0) + '</span>' : '') +
          esc(text.slice(wrongSpan.end))
        );
      }
      return esc(text);
    }

    if (st && st.edit && typeof st.edit.start === 'number' && typeof st.edit.end === 'number') {
      var s = Math.max(0, Math.min(text.length, st.edit.start));
      var e = Math.max(s, Math.min(text.length, st.edit.end));
      var insCls = isCorr ? 'gj-pk-edit-ins is-err' : (st.status === 'ok' ? 'gj-pk-edit-ins is-ok' : 'gj-pk-edit-ins is-user');
      return (
        esc(text.slice(0, s)) +
        '<span class="gj-pk-edit-del">' + esc(text.slice(s, e)) + '</span>' +
        '<span class="' + insCls + '">' + esc(st.edit.replace || '') + '</span>' +
        esc(text.slice(e))
      );
    }

    return esc(text);
  }

  function renderPkItemHtml(pkId) {
    var meta = pkMap.get(pkId);
    if (!meta) return '';
    var item = meta.item;
    var isCorr = isPkItemCorrect(item);
    var st = state.pk[pkId] || null;
    var isGraded = !!(st && st.mode === 'graded');
    var isLegacyBad = !!(isGraded && st.status === 'bad' && !st.userJudge && !st.judged && !st.edit && !st.revealed);
    var isRevealed = !!(st && (st.revealed || isLegacyBad));
    var isCalmEditReview = !!(isGraded && st.status !== 'ok' && !isCorr && st.edit);

    var cardCls = 'gj-pk-card';
    if (isGraded) {
      if (st.status === 'ok') cardCls += ' is-ok';
      else if (isCalmEditReview) cardCls += ' is-info';
      else cardCls += ' is-bad';
    }

    var actionsHtml = '';
    if (!isGraded) {
      actionsHtml =
        '<button class="gj-pk-btn is-wrong" type="button" data-gj-pk-judge-wrong="' + esc(pkId) + '">✗ 错误</button>' +
        '<button class="gj-pk-btn is-right" type="button" data-gj-pk-judge-ok="' + esc(pkId) + '">✓ 正确</button>' +
        '<button class="gj-pk-btn is-primary" type="button" data-gj-pk-reveal="' + esc(pkId) + '">查看纠错</button>';
    } else if (st.status === 'ok') {
      if (st.judged === 'wrong') {
        actionsHtml += '<button class="gj-pk-btn is-wrong chosen-ok" type="button" disabled>✗ 错误</button>';
      } else if (st.userJudge === 'ok') {
        actionsHtml += '<button class="gj-pk-btn is-right chosen-ok" type="button" disabled>✓ 正确</button>';
      }
      actionsHtml += '<button class="gj-pk-btn" type="button" data-gj-pk-reset="' + esc(pkId) + '">重做</button>';
    } else if (st.judged === 'wrong') {
      actionsHtml =
        '<button class="gj-pk-btn is-wrong chosen-err" type="button" disabled>✗ 错误</button>' +
        '<button class="gj-pk-btn" type="button" data-gj-pk-reset="' + esc(pkId) + '">重做</button>';
    } else if (isCorr && st.edit) {
      actionsHtml =
        '<button class="gj-pk-btn is-right" type="button" data-gj-pk-judge-ok="' + esc(pkId) + '">✓ 正确</button>' +
        '<button class="gj-pk-btn" type="button" data-gj-pk-reset="' + esc(pkId) + '">重做</button>';
    } else if (isCalmEditReview) {
      actionsHtml =
        '<button class="gj-pk-btn is-ok" type="button" data-gj-pk-force-ok="' + esc(pkId) + '" title="表达不同但意思一致，标为通过">算我对</button>' +
        '<button class="gj-pk-btn" type="button" data-gj-pk-reset="' + esc(pkId) + '">重做</button>';
    } else if (isRevealed) {
      actionsHtml = '<button class="gj-pk-btn" type="button" data-gj-pk-reset="' + esc(pkId) + '">重做</button>';
    } else if (st.userJudge === 'ok') {
      actionsHtml =
        '<button class="gj-pk-btn is-primary" type="button" data-gj-pk-reveal="' + esc(pkId) + '">查看纠错</button>' +
        '<button class="gj-pk-btn" type="button" data-gj-pk-reset="' + esc(pkId) + '">重做</button>';
    } else {
      actionsHtml =
        '<button class="gj-pk-btn is-primary" type="button" data-gj-pk-reveal="' + esc(pkId) + '">查看纠错</button>' +
        '<button class="gj-pk-btn" type="button" data-gj-pk-reset="' + esc(pkId) + '">重做</button>';
    }

    var spansHtml = '';
    if (Array.isArray(item.spans) && item.spans.length > 0) {
      spansHtml = '<div class="gj-pk-spans">' + item.spans.map(function (sp) {
        if (!sp || !sp.blockId || !sp.quote) return '';
        return '<button class="gj-pk-span-btn" type="button" data-gj-jump-block="' + esc(sp.blockId) + '" data-gj-jump-quote="' + esc(sp.quote) + '" title="点击定位并闪亮原文">📍 定位「' + esc(sp.quote) + '」</button>';
      }).join('') + '</div>';
    }

    var revealHtml = '';
    if (isGraded) {
      var parts = [];
      var showNoteAndSpans = false;
      var rightDisplay = item.right || (Array.isArray(item.corrections) && item.corrections[0]) || '';

      if (st.status === 'ok') {
        var okMsg = isCorr
          ? '✓ 判断正确！该表述无误。'
          : (st.judged === 'wrong' ? '✓ 判断正确！该表述有误。' : '✓ 排坑通过');
        parts.push('<div class="gj-pk-fb is-ok">' + okMsg + '</div>');
        if (!isCorr && rightDisplay) {
          parts.push('<div class="gj-pk-right">✓ 正确表述：' + esc(rightDisplay) + '</div>');
        }
        showNoteAndSpans = true;
      } else if (st.judged === 'wrong') {
        parts.push('<div class="gj-pk-fb is-bad">✗ 判断有误，该表述其实正确无误。</div>');
        showNoteAndSpans = true;
      } else if (isCorr && st.edit) {
        parts.push('<div class="gj-pk-fb is-bad">✗ 该句本身正确无误，无需修改！</div>');
        showNoteAndSpans = true;
      } else if (isCalmEditReview) {
        parts.push('<div class="gj-pk-user-recap">你的修改：「' + esc(st.edit.orig || '') + '」→「' + esc(st.edit.replace || '') + '」</div>');
        if (rightDisplay) {
          parts.push('<div class="gj-pk-right">✓ 正确表述：' + esc(rightDisplay) + '</div>');
        }
        showNoteAndSpans = true;
      } else if (isRevealed) {
        if (isCorr) {
          parts.push('<div class="gj-pk-fb is-ok">✓ 该句表述正确，无陷阱。</div>');
        } else if (rightDisplay) {
          parts.push('<div class="gj-pk-right">✓ 正确表述：' + esc(rightDisplay) + '</div>');
        }
        showNoteAndSpans = true;
      } else if (st.userJudge === 'ok') {
        parts.push('<div class="gj-pk-fb is-bad">✗ 该表述有坑！请拖选句中错误词并输入修改，或点查看纠错</div>');
      }

      if (showNoteAndSpans) {
        if (item.note) {
          parts.push('<div class="gj-pk-note">解析：' + esc(item.note) + '</div>');
        }
        if (spansHtml) {
          parts.push('<div class="gj-pk-reveal-foot">' + spansHtml + '</div>');
        }
      }

      if (parts.length > 0) {
        revealHtml = '<div class="gj-pk-reveal">' + parts.join('') + '</div>';
      }
    }

    return (
      '<div class="' + cardCls + '" data-gj-pk-card="' + esc(pkId) + '">' +
        '<div class="gj-pk-top">' +
          '<div class="gj-pk-wrong-wrap">' +
            '<span class="gj-pk-num">' + esc(meta.num) + '.</span>' +
            '<span class="gj-pk-text" data-gj-pk-text="' + esc(pkId) + '">' + renderPkSentenceHtml(item, st) + '</span>' +
          '</div>' +
          '<div class="gj-pk-actions">' + actionsHtml + '</div>' +
        '</div>' +
        revealHtml +
      '</div>'
    );
  }

  // ===== Render MCQ Card (Single & Multi, shared by Unit & Quiz Views) =====
  // NOTE: Never render q.sourceNotes!
  function formatMcqDisplayNum(id) {
    var m = /(\d+)$/.exec(String(id || ''));
    return m ? ('T' + m[1]) : String(id || '');
  }

  function getRenderedMcqMarks(marks, textLen) {
    if (!Array.isArray(marks) || marks.length === 0) return [];
    var sorted = marks.slice().sort(function (a, b) { return a.start - b.start || a.end - b.end; });
    var out = [];
    var pos = 0;
    for (var i = 0; i < sorted.length; i++) {
      var mk = sorted[i];
      if (!mk) continue;
      var s = Math.max(0, Math.min(textLen, mk.start));
      var e = Math.max(0, Math.min(textLen, mk.end));
      if (e <= s || s < pos) continue;
      out.push({ start: s, end: e, kind: mk.kind, note: mk.note || '' });
      pos = e;
    }
    return out;
  }

  function parseExplanationBold(raw) {
    var src = String(raw == null ? '' : raw);
    var re = /\*\*((?:(?!\*\*|\n).)+?)\*\*/g;
    var plainParts = [];
    var boldRanges = [];
    var last = 0;
    var pos = 0;
    var m;
    while ((m = re.exec(src)) !== null) {
      if (m.index > last) {
        var before = src.slice(last, m.index);
        plainParts.push(before);
        pos += before.length;
      }
      var kw = m[1];
      if (!kw.trim()) {
        plainParts.push(m[0]);
        pos += m[0].length;
      } else {
        boldRanges.push({ start: pos, end: pos + kw.length });
        plainParts.push(kw);
        pos += kw.length;
      }
      last = re.lastIndex;
    }
    if (last < src.length) {
      plainParts.push(src.slice(last));
    }
    return { plainText: plainParts.join(''), boldRanges: boldRanges };
  }

  function renderExpSliceWithBold(plainText, boldRanges, segStart, segEnd) {
    if (segEnd <= segStart) return '';
    if (!boldRanges || boldRanges.length === 0) return esc(plainText.slice(segStart, segEnd));
    var out = '';
    var pos = segStart;
    for (var i = 0; i < boldRanges.length; i++) {
      var br = boldRanges[i];
      if (br.end <= pos) continue;
      if (br.start >= segEnd) break;
      var s = Math.max(pos, br.start);
      var e = Math.min(segEnd, br.end);
      if (s > pos) out += esc(plainText.slice(pos, s));
      if (e > s) out += '<strong class="gj-exp-kw">' + esc(plainText.slice(s, e)) + '</strong>';
      pos = e;
    }
    if (pos < segEnd) out += esc(plainText.slice(pos, segEnd));
    return out;
  }

  function renderMcqExplanationText(rawExp, markKey) {
    var parsed = parseExplanationBold(rawExp);
    var str = parsed.plainText;
    var boldRanges = parsed.boldRanges;
    var rawMarks = state.mcqMarks && state.mcqMarks[markKey];
    var rendered = getRenderedMcqMarks(rawMarks, str.length);
    if (rendered.length === 0) return renderExpSliceWithBold(str, boldRanges, 0, str.length);
    var out = '';
    var pos = 0;
    for (var i = 0; i < rendered.length; i++) {
      var mk = rendered[i];
      if (mk.start > pos) out += renderExpSliceWithBold(str, boldRanges, pos, mk.start);
      var sliceHtml = renderExpSliceWithBold(str, boldRanges, mk.start, mk.end);
      var rmAttr = ' data-gj-rm-mcq-mark="' + esc(markKey) + '|' + i + '" title="点击移除该个人标记"';
      if (mk.kind === 'hl') {
        out += '<span class="gj-u-mark-hl"' + rmAttr + '>' + sliceHtml + '</span>';
      } else if (mk.kind === 'note') {
        out += '<span class="gj-u-mark-hl"' + rmAttr + '>' + sliceHtml + '</span>' +
          '<span class="gj-u-mark-note" data-gj-ignore-offset="1"' + rmAttr + '>' + esc(mk.note) + '</span>';
      } else {
        out += '<span class="gj-u-mark-err"' + rmAttr + '>' + sliceHtml + '</span>';
      }
      pos = mk.end;
    }
    if (pos < str.length) out += renderExpSliceWithBold(str, boldRanges, pos, str.length);
    return out;
  }

  function renderMcqMarkedText(text, markKey) {
    var str = String(text == null ? '' : text);
    var rawMarks = state.mcqMarks && state.mcqMarks[markKey];
    var rendered = getRenderedMcqMarks(rawMarks, str.length);
    if (rendered.length === 0) return esc(str);
    var out = '';
    var pos = 0;
    for (var i = 0; i < rendered.length; i++) {
      var mk = rendered[i];
      if (mk.start > pos) out += esc(str.slice(pos, mk.start));
      var slice = esc(str.slice(mk.start, mk.end));
      var rmAttr = ' data-gj-rm-mcq-mark="' + esc(markKey) + '|' + i + '" title="点击移除该个人标记"';
      if (mk.kind === 'hl') {
        out += '<span class="gj-u-mark-hl"' + rmAttr + '>' + slice + '</span>';
      } else if (mk.kind === 'note') {
        out += '<span class="gj-u-mark-hl"' + rmAttr + '>' + slice + '</span>' +
          '<span class="gj-u-mark-note" data-gj-ignore-offset="1"' + rmAttr + '>' + esc(mk.note) + '</span>';
      } else {
        out += '<span class="gj-u-mark-err"' + rmAttr + '>' + slice + '</span>';
      }
      pos = mk.end;
    }
    if (pos < str.length) out += esc(str.slice(pos));
    return out;
  }

  function mcqHasAnyMarks(mcqId) {
    if (!state.mcqMarks) return false;
    var prefix = mcqId + ':';
    var keys = Object.keys(state.mcqMarks);
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].indexOf(prefix) === 0 && Array.isArray(state.mcqMarks[keys[i]]) && state.mcqMarks[keys[i]].length > 0) {
        return true;
      }
    }
    return false;
  }

  function getMcqMarkSlotText(markKey) {
    var colonIdx = String(markKey || '').indexOf(':');
    if (colonIdx === -1) return '';
    var mcqId = markKey.slice(0, colonIdx);
    var slot = markKey.slice(colonIdx + 1);
    var q = mcqMap.get(mcqId);
    if (!q) return '';
    if (slot === 'stem') return String(q.stem || '');
    if (slot === 'exp') return parseExplanationBold(q.explanation || '').plainText;
    if (slot.indexOf('stmt:') === 0) {
      var idx = parseInt(slot.slice(5), 10);
      return (Array.isArray(q.statements) && q.statements[idx] != null) ? String(q.statements[idx]) : '';
    }
    if (slot.indexOf('opt:') === 0) {
      var optKey = slot.slice(4);
      var opts = getMcqOptionsList(q);
      for (var i = 0; i < opts.length; i++) {
        if (opts[i].key === optKey) return opts[i].text;
      }
    }
    return '';
  }

  function renderMcqCardHtml(q) {
    if (!q || q.deprecated) return '';
    var st = state.mcqs[q.id];
    var isMulti = q.qType === '多选';
    var isLocked = !!st;
    var expected = normMcqAnswer(q.answer);
    var picked = st ? normMcqAnswer(st.picked) : '';
    var draftSet = multiDrafts.get(q.id) || new Set();

    var cardCls = 'gj-mcq-card';
    if (st) cardCls += st.ok ? ' is-ok' : ' is-err';

    var options = getMcqOptionsList(q);
    var maxOptLen = 0;
    options.forEach(function (o) {
      if (o.text.length > maxOptLen) maxOptLen = o.text.length;
    });
    var gridCls = maxOptLen <= 10 ? ' is-compact' : (maxOptLen <= 22 ? ' is-two-col' : '');

    var statementsHtml = '';
    if (Array.isArray(q.statements) && q.statements.length > 0) {
      statementsHtml = '<div class="gj-mcq-statements">' + q.statements.map(function (line, idx) {
        var fKey = q.id + '|' + idx;
        var stmtMarkKey = q.id + ':stmt:' + idx;
        var fl = stmtFlags.get(fKey);
        var fCls = fl === 'ok' ? ' is-ok' : (fl === 'err' ? ' is-err' : '');
        var fTxt = fl === 'ok' ? '✓' : (fl === 'err' ? '✗' : '标');
        return (
          '<div class="gj-mcq-stmt-row">' +
            '<div class="gj-stmt-text gj-mcq-markable" data-gj-mcq-mark="' + esc(stmtMarkKey) + '">' + renderMcqMarkedText(line, stmtMarkKey) + '</div>' +
            '<button class="gj-stmt-flag' + fCls + '" type="button" data-gj-stmt-flag="' + esc(fKey) + '" title="个人临时标记（✓/✗）">' + fTxt + '</button>' +
          '</div>'
        );
      }).join('') + '</div>';
    }

    var optsHtml = options.map(function (opt) {
      var k = opt.key;
      var optMarkKey = q.id + ':opt:' + k;
      var cls = 'gj-mcq-opt';
      var tagHtml = '';
      if (isLocked) {
        cls += ' is-locked';
        var inAns = expected.indexOf(k) !== -1;
        var inPick = picked.indexOf(k) !== -1;
        if (inAns && inPick) {
          cls += ' is-correct';
        } else if (!inAns && inPick) {
          cls += ' is-wrong';
        } else if (inAns && !inPick) {
          cls += isMulti ? ' is-missed' : ' is-correct';
          if (isMulti) tagHtml = '<span class="gj-opt-tag">漏选</span>';
        }
      } else if (isMulti && draftSet.has(k)) {
        cls += ' is-selected';
      }

      var keyCls = 'gj-opt-key' + (isMulti ? ' is-box' : '');
      var roleAttrs = isMulti
        ? ' role="checkbox" aria-checked="' + (isLocked ? picked.indexOf(k) !== -1 : draftSet.has(k)) + '"'
        : ' role="button"';
      var lockAttrs = isLocked ? ' aria-disabled="true" tabindex="-1"' : ' tabindex="0"';
      var keyLabel = isMulti && !isLocked && draftSet.has(k) ? '✓' : k;

      return (
        '<div class="' + cls + '" data-gj-mcq-opt="' + esc(q.id) + '|' + esc(k) + '"' + roleAttrs + lockAttrs + '>' +
          '<span class="' + keyCls + '">' + esc(keyLabel) + '</span>' +
          '<span class="gj-opt-text gj-mcq-markable" data-gj-mcq-mark="' + esc(optMarkKey) + '">' + renderMcqMarkedText(opt.text, optMarkKey) + '</span>' +
          tagHtml +
        '</div>'
      );
    }).join('');

    var multiBarHtml = '';
    if (isMulti && !isLocked) {
      var pickedArr = Array.from(draftSet).sort();
      multiBarHtml =
        '<div class="gj-mcq-multi-bar">' +
          '<span class="gj-multi-hint">' + (pickedArr.length > 0 ? ('已勾选：' + esc(pickedArr.join('、'))) : '多选题：请勾选 2 个及以上选项后提交') + '</span>' +
          '<button type="button" class="gj-mcq-submit" data-gj-mcq-submit="' + esc(q.id) + '"' + (pickedArr.length < 2 ? ' disabled' : '') + '>提交答案</button>' +
        '</div>';
    }

    var showExp = (isLocked || mcqPeekExp.has(q.id)) && !!q.explanation;
    var hasMarks = mcqHasAnyMarks(q.id);
    var resultHtml = '<span></span>';
    if (st) {
      resultHtml = st.ok
        ? '<span class="gj-mcq-res-ok">✓ 回答正确（答案：' + esc(expected) + '）</span>'
        : '<span class="gj-mcq-res-err">✗ 你选了 ' + esc(picked || '无') + '<span class="gj-ans">正确答案：' + esc(expected) + '</span></span>';
    }

    var footHtml =
      '<div class="gj-mcq-foot">' +
        resultHtml +
        '<div class="gj-mcq-foot-right">' +
          (hasMarks ? '<button type="button" class="mini-btn" data-gj-mcq-clear-marks="' + esc(q.id) + '" title="清除本题全部划词批注">清批注</button>' : '') +
          (!isLocked && q.explanation
            ? '<button type="button" class="mini-btn" data-gj-mcq-peek="' + esc(q.id) + '">' + (mcqPeekExp.has(q.id) ? '收起解析' : '看解析') + '</button>'
            : '') +
          (isLocked ? '<button type="button" class="mini-btn" data-gj-mcq-reset="' + esc(q.id) + '">重做</button>' : '') +
        '</div>' +
      '</div>';

    var expMarkKey = q.id + ':exp';
    var expHtml = showExp
      ? '<div class="gj-mcq-exp"><b>解析：</b><span class="gj-mcq-markable" data-gj-mcq-mark="' + esc(expMarkKey) + '">' + renderMcqExplanationText(q.explanation, expMarkKey) + '</span></div>'
      : '';

    var dupBadge = q.dupOf
      ? '<span class="gj-dup-badge" title="与 ' + esc(formatMcqDisplayNum(q.dupOf)) + ' 考点重复，进度独立记账">重复题 · 同 ' + esc(formatMcqDisplayNum(q.dupOf)) + '</span>'
      : '';

    var stemMarkKey = q.id + ':stem';
    return (
      '<article class="' + cardCls + '" data-gj-mcq-card="' + esc(q.id) + '">' +
        '<div class="gj-mcq-meta">' +
          '<span class="gj-mcq-type' + (isMulti ? ' is-multi' : '') + '">' + esc(isMulti ? '多选' : '单选') + '</span>' +
          '<span class="gj-mcq-id">' + esc(formatMcqDisplayNum(q.id)) + '</span>' +
          dupBadge +
        '</div>' +
        '<div class="gj-mcq-stem gj-mcq-markable" data-gj-mcq-mark="' + esc(stemMarkKey) + '">' + renderMcqMarkedText(q.stem || '', stemMarkKey) + '</div>' +
        statementsHtml +
        '<div class="gj-mcq-options' + gridCls + '">' + optsHtml + '</div>' +
        multiBarHtml +
        footHtml +
        expHtml +
      '</article>'
    );
  }

  // ===== Section Indexing =====
  function indexSectionData(secData) {
    unitMap.clear();
    blockMap.clear();
    slotMap.clear();
    unitSlotKeysMap.clear();
    unitOrigBlanksMap.clear();
    origBlankMap.clear();
    blankMap.clear();
    pkMap.clear();
    mcqMap.clear();

    var units = Array.isArray(secData.units) ? secData.units : [];
    var mcqs = Array.isArray(secData.mcqs) ? secData.mcqs : [];

    mcqs.forEach(function (q) {
      if (q && q.id && !q.deprecated) {
        mcqMap.set(q.id, q);
      }
    });

    units.forEach(function (u) {
      if (!u || !u.id || u.deprecated) return;
      unitMap.set(u.id, u);
      (Array.isArray(u.blocks) ? u.blocks : []).forEach(function (b) {
        if (!b || !b.id) return;
        var parsed = parseBlock(b, u.id);
        blockMap.set(b.id, { block: b, unitId: u.id, parsed: parsed });
      });
      (Array.isArray(u.paikengGroups) ? u.paikengGroups : []).forEach(function (g) {
        if (!g) return;
        var seqNum = 0;
        (Array.isArray(g.items) ? g.items : []).forEach(function (it) {
          if (!it || !it.id || it.deprecated) return;
          seqNum++;
          var displayNum = typeof it.num === 'number' && it.num > 0 ? it.num : seqNum;
          pkMap.set(it.id, { item: it, unitId: u.id, groupId: g.id, num: displayNum });
        });
      });
    });

    rebuildActiveBlanks();
  }

  function getUnitStats(u) {
    var blanksTotal = 0, blanksDone = 0;
    var pkTotal = 0, pkDone = 0;
    var mcqsTotal = 0, mcqsDone = 0;

    blankMap.forEach(function (b) {
      if (b.unitId !== u.id) return;
      blanksTotal++;
      var st = state.blanks[b.id];
      if (st && st.graded && st.ok) blanksDone++;
    });

    pkMap.forEach(function (p) {
      if (p.unitId !== u.id) return;
      pkTotal++;
      var st = state.pk[p.item.id];
      if (st && st.mode === 'graded' && st.status === 'ok') pkDone++;
    });

    var ids = Array.isArray(u.mcqIds) ? u.mcqIds : [];
    ids.forEach(function (mid) {
      if (!mcqMap.has(mid)) return;
      mcqsTotal++;
      var st = state.mcqs[mid];
      if (st && st.ok) mcqsDone++;
    });

    return {
      blanksDone: blanksDone, blanksTotal: blanksTotal,
      pkDone: pkDone, pkTotal: pkTotal,
      mcqsDone: mcqsDone, mcqsTotal: mcqsTotal,
    };
  }

  function getOrphanMcqs() {
    if (!activeSectionData) return [];
    var linked = new Set();
    unitMap.forEach(function (u) {
      (Array.isArray(u.mcqIds) ? u.mcqIds : []).forEach(function (mid) { linked.add(mid); });
    });
    var orphans = [];
    mcqMap.forEach(function (q) {
      if (q.unitId == null || !linked.has(q.id)) {
        orphans.push(q);
      }
    });
    orphans.sort(function (a, b) { return String(a.id).localeCompare(String(b.id)); });
    return orphans;
  }

  // ===== Render Tabs, Section Bar, Unit View & Quiz View =====
  function renderTabs() {
    if (!tabsEl || !manifest || !Array.isArray(manifest.sections)) return;
    tabsEl.innerHTML = manifest.sections.map(function (sec) {
      var isAct = sec.id === activeSectionId;
      var mcqCnt = sec.stats && typeof sec.stats.mcqs === 'number' ? sec.stats.mcqs : 0;
      return (
        '<button type="button" role="tab" class="gj-tab' + (isAct ? ' active' : '') + '" aria-selected="' + (isAct ? 'true' : 'false') + '" data-gj-section="' + esc(sec.id) + '">' +
          '<span>' + esc(sec.title) + '</span>' +
          (mcqCnt > 0 ? '<span class="gj-tab-count">' + mcqCnt + '</span>' : '') +
        '</button>'
      );
    }).join('');
  }

  function updateViewButtons() {
    if (!viewSwitchEl) return;
    viewSwitchEl.querySelectorAll('[data-gj-view]').forEach(function (btn) {
      btn.classList.toggle('active', btn.dataset.gjView === activeView);
    });
  }

  function updateSectionBar() {
    if (!sectionBarEl || !manifest) return;
    var secMeta = manifest.sections.find(function (s) { return s.id === activeSectionId; });
    if (!secMeta || !activeSectionData) {
      sectionBarEl.style.display = 'none';
      return;
    }

    var blanksDone = 0, blanksTotal = blankMap.size;
    blankMap.forEach(function (b) {
      if (state.blanks[b.id] && state.blanks[b.id].graded && state.blanks[b.id].ok) blanksDone++;
    });
    var pkDone = 0, pkTotal = pkMap.size;
    pkMap.forEach(function (p) {
      if (state.pk[p.item.id] && state.pk[p.item.id].mode === 'graded' && state.pk[p.item.id].status === 'ok') pkDone++;
    });
    var mcqDone = 0, mcqTotal = mcqMap.size;
    mcqMap.forEach(function (q) {
      if (state.mcqs[q.id] && state.mcqs[q.id].ok) mcqDone++;
    });

    var actionsHtml = activeView === 'unit'
      ? '<button class="mini-btn" type="button" id="gjExpandAllUnits">全部展开</button>' +
        '<button class="mini-btn" type="button" id="gjCollapseAllUnits">全部收起</button>'
      : '<button class="mini-btn" type="button" data-gj-view-jump="unit">返回单元学习</button>';

    sectionBarEl.style.display = '';
    sectionBarEl.innerHTML =
      '<div class="gj-sec-info">' +
        '<h1 class="gj-sec-title">' + esc(secMeta.title) + '</h1>' +
        '<span class="gj-sec-progress">本板块：挖空 <b>' + blanksDone + '</b>/' + blanksTotal + ' · 排坑 <b>' + pkDone + '</b>/' + pkTotal + ' · 选择题 <b>' + mcqDone + '</b>/' + mcqTotal + '</span>' +
      '</div>' +
      '<div class="gj-sec-actions">' + actionsHtml + '</div>';
  }

  function matchesSearchText(haystack, needle) {
    if (!needle) return true;
    return String(haystack || '').toLowerCase().indexOf(needle) !== -1;
  }

  function unitMatchesSearch(u, needle) {
    if (!needle) return true;
    if (matchesSearchText(u.title, needle)) return true;
    var uNotes = state.notes && state.notes[u.id];
    if (Array.isArray(uNotes)) {
      for (var un = 0; un < uNotes.length; un++) {
        if (matchesSearchText(uNotes[un].anchorText || uNotes[un].quote, needle) || matchesSearchText(uNotes[un].text || uNotes[un].content, needle)) return true;
      }
    }
    var blocks = Array.isArray(u.blocks) ? u.blocks : [];
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i];
      if (matchesSearchText(b.title, needle) || matchesSearchText(b.text, needle) || matchesSearchText(b.caption, needle)) return true;
      var entry = blockMap.get(b.id);
      if (entry && matchesSearchText(entry.parsed.restoredText, needle)) return true;
      var bNotes = state.notes && state.notes[b.id];
      if (Array.isArray(bNotes)) {
        for (var bn = 0; bn < bNotes.length; bn++) {
          if (matchesSearchText(bNotes[bn].anchorText || bNotes[bn].quote, needle) || matchesSearchText(bNotes[bn].text || bNotes[bn].content, needle)) return true;
        }
      }
    }
    var groups = Array.isArray(u.paikengGroups) ? u.paikengGroups : [];
    for (var g = 0; g < groups.length; g++) {
      var items = Array.isArray(groups[g].items) ? groups[g].items : [];
      for (var it = 0; it < items.length; it++) {
        if (matchesSearchText(getPkText(items[it]), needle) || matchesSearchText(items[it].right, needle) || matchesSearchText(items[it].note, needle)) return true;
      }
    }
    var mids = Array.isArray(u.mcqIds) ? u.mcqIds : [];
    for (var m = 0; m < mids.length; m++) {
      var q = mcqMap.get(mids[m]);
      if (q && mcqMatchesSearch(q, needle)) return true;
    }
    return false;
  }

  function mcqMatchesSearch(q, needle) {
    if (!needle) return true;
    if (matchesSearchText(q.stem, needle) || matchesSearchText(q.explanation, needle) || matchesSearchText(parseExplanationBold(q.explanation || '').plainText, needle) || matchesSearchText(q.id, needle)) return true;
    if (Array.isArray(q.statements)) {
      for (var i = 0; i < q.statements.length; i++) {
        if (matchesSearchText(q.statements[i], needle)) return true;
      }
    }
    var opts = getMcqOptionsList(q);
    for (var j = 0; j < opts.length; j++) {
      if (matchesSearchText(opts[j].text, needle)) return true;
    }
    return false;
  }

  function renderUnitXhHeaderActionsHtml(uid, hasBlanks) {
    var isEditing = editingBlankUnits.has(uid);
    var hasOv = unitHasBlankOverrides(uid);
    if (isEditing) {
      return '<button class="mini-btn gj-be-done-btn" type="button" data-gj-unit-edit-blanks="' + esc(uid) + '">完成</button>';
    }
    var html = '';
    if (hasBlanks) {
      html +=
        '<button class="mini-btn primary" type="button" data-gj-unit-grade-blanks="' + esc(uid) + '">核对本单元填空</button>' +
        '<button class="mini-btn" type="button" data-gj-unit-reveal-blanks="' + esc(uid) + '">全部看答案</button>' +
        '<button class="mini-btn" type="button" data-gj-unit-clear-blanks="' + esc(uid) + '">隐藏重练</button>';
    }
    if (unitHasEditableSlots(uid)) {
      html += '<button class="mini-btn gj-be-toggle-btn' + (hasOv ? ' has-overrides' : '') + '" type="button" data-gj-unit-edit-blanks="' + esc(uid) + '" title="自定义增删本单元挖空">调挖空</button>';
    }
    html += '<button class="mini-btn gj-note-add-btn" type="button" data-gj-unit-add-note="' + esc(uid) + '" title="给本单元写一条手账总结笔记">+ 记笔记</button>';
    return html;
  }

  function renderUnitXhRibbonHtml(uid) {
    if (!editingBlankUnits.has(uid)) return '';
    var hasOv = unitHasBlankOverrides(uid);
    var syncInfo = getOverridesSyncBadgeInfo();
    return (
      '<div class="gj-be-ribbon" data-gj-be-ribbon="' + esc(uid) + '">' +
        '<span>调挖空模式：点 <b>×</b> 取消/删除挖空 · 点 <b>+</b> 恢复原挖空 · 拖选正文或表格文字立即设为新挖空</span>' +
        '<span class="gj-be-ribbon-actions">' +
          '<span class="gj-be-sync' + (syncInfo.cls ? (' ' + syncInfo.cls) : '') + '">' + esc(syncInfo.text) + '</span>' +
          '<button class="mini-btn gj-be-reset-btn" type="button" data-gj-unit-reset-overrides="' + esc(uid) + '"' + (hasOv ? '' : ' disabled') + '>恢复本单元默认</button>' +
          '<button class="mini-btn gj-be-done-btn" type="button" data-gj-unit-edit-blanks="' + esc(uid) + '">完成</button>' +
        '</span>' +
      '</div>'
    );
  }

  function renderUnitXhSectionHtml(u, stats) {
    var blocks = Array.isArray(u.blocks) ? u.blocks : [];
    if (blocks.length === 0) return '';
    var hasBlanks = stats.blanksTotal > 0;
    var isEditing = editingBlankUnits.has(u.id);
    var actionsHtml = renderUnitXhHeaderActionsHtml(u.id, hasBlanks);
    var blocksHtml = blocks.map(function (b) {
      return '<div class="gj-block-wrap">' + renderBlockHtml(b.id) + '</div>';
    }).join('');
    return (
      '<section class="gj-sub gj-sub-xh" data-gj-unit-xh="' + esc(u.id) + '">' +
        '<div class="gj-sub-head">' +
          '<div class="gj-sub-title"><span class="gj-sub-dot"></span><span>消化清单</span><span class="gj-sub-hint">' + (isEditing ? '正在调整本单元挖空' : '划选正文可标重点或记手账笔记') + '</span></div>' +
          (actionsHtml ? '<div class="gj-sub-actions" data-gj-xh-actions="' + esc(u.id) + '">' + actionsHtml + '</div>' : '') +
        '</div>' +
        renderUnitXhRibbonHtml(u.id) +
        '<div class="gj-unit-notes" data-gj-unit-notes="' + esc(u.id) + '">' + renderUnitNotesHtml(u.id) + '</div>' +
        '<div class="gj-blocks">' + blocksHtml + '</div>' +
      '</section>'
    );
  }

  function renderUnitCardHtml(u) {
    var isOpen = openUnits.has(u.id);
    var isEditing = editingBlankUnits.has(u.id);
    var stats = getUnitStats(u);

    var miniStats = '';
    if (stats.blanksTotal > 0) {
      miniStats += '<span class="gj-mini-pill' + (stats.blanksDone >= stats.blanksTotal ? ' is-done' : '') + '">挖空 ' + stats.blanksDone + '/' + stats.blanksTotal + '</span>';
    }
    if (stats.pkTotal > 0) {
      miniStats += '<span class="gj-mini-pill' + (stats.pkDone >= stats.pkTotal ? ' is-done' : '') + '">排坑 ' + stats.pkDone + '/' + stats.pkTotal + '</span>';
    }
    if (stats.mcqsTotal > 0) {
      miniStats += '<span class="gj-mini-pill' + (stats.mcqsDone >= stats.mcqsTotal ? ' is-done' : '') + '">选择 ' + stats.mcqsDone + '/' + stats.mcqsTotal + '</span>';
    }

    var bodyHtml = '';
    if (isOpen) {
      // 1. 消化清单
      bodyHtml += renderUnitXhSectionHtml(u, stats);

      // 2. 排坑手册
      var groups = Array.isArray(u.paikengGroups) ? u.paikengGroups : [];
      var pkGroupsHtml = groups.map(function (g) {
        var validItems = (Array.isArray(g.items) ? g.items : []).filter(function (it) { return it && it.id && !it.deprecated; });
        if (validItems.length === 0) return '';
        return (
          '<div class="gj-pk-group">' +
            (g.title ? '<h3 class="gj-pk-group-title">' + esc(g.title) + '</h3>' : '') +
            validItems.map(function (it) { return renderPkItemHtml(it.id); }).join('') +
          '</div>'
        );
      }).join('');

      if (pkGroupsHtml) {
        bodyHtml +=
          '<section class="gj-sub gj-sub-pk">' +
            '<div class="gj-sub-head">' +
              '<div class="gj-sub-title"><span class="gj-sub-dot"></span><span>排坑手册</span><span class="gj-sub-hint">正确点「✓ 正确」，有误点「✗ 错误」或直接划选错词输入修改</span></div>' +
            '</div>' +
            pkGroupsHtml +
          '</section>';
      }

      // 3. 配套选择题
      var unitMcqs = (Array.isArray(u.mcqIds) ? u.mcqIds : []).map(function (mid) { return mcqMap.get(mid); }).filter(Boolean);
      if (unitMcqs.length > 0) {
        bodyHtml +=
          '<section class="gj-sub gj-sub-mcq">' +
            '<div class="gj-sub-head">' +
              '<div class="gj-sub-title"><span class="gj-sub-dot"></span><span>配套选择题（' + unitMcqs.length + ' 题）</span></div>' +
            '</div>' +
            unitMcqs.map(renderMcqCardHtml).join('') +
          '</section>';
      }
    }

    return (
      '<section class="gj-unit-card' + (isOpen ? ' is-open' : '') + (isEditing ? ' is-editing-blanks gj-mode-blank' : '') + '" data-gj-unit-card="' + esc(u.id) + '">' +
        '<button type="button" class="gj-unit-head" data-gj-unit-toggle="' + esc(u.id) + '" aria-expanded="' + (isOpen ? 'true' : 'false') + '">' +
          '<div class="gj-unit-head-left">' +
            '<h2 class="gj-unit-title">' + esc(u.title || '') + '</h2>' +
          '</div>' +
          '<div class="gj-unit-head-right">' +
            '<div class="gj-unit-mini-stats" data-gj-unit-stats="' + esc(u.id) + '">' + miniStats + '</div>' +
            '<span class="gj-unit-chevron" aria-hidden="true">▼</span>' +
          '</div>' +
        '</button>' +
        '<div class="gj-unit-body">' + bodyHtml + '</div>' +
      '</section>'
    );
  }

  function renderUnitView() {
    var needle = searchQuery.trim().toLowerCase();
    var units = [];
    unitMap.forEach(function (u) { units.push(u); });

    var filteredUnits = units.filter(function (u) { return unitMatchesSearch(u, needle); });
    var orphans = getOrphanMcqs().filter(function (q) { return mcqMatchesSearch(q, needle); });

    if (filteredUnits.length === 0 && orphans.length === 0) {
      contentRoot.innerHTML =
        '<div class="gj-state-card">' +
          '<div class="gj-state-title">' + (needle ? '没有找到匹配内容' : '本板块暂无学习单元') + '</div>' +
          '<div class="gj-state-desc">' + (needle ? '请尝试换个关键词，或清除搜索框。' : '当前板块尚未收录单元数据。') + '</div>' +
        '</div>';
      return;
    }

    var html = filteredUnits.map(function (u) {
      return renderUnitCardHtml(u);
    }).join('');

    if (orphans.length > 0) {
      var orphanId = '__orphan__';
      var isOrphanOpen = openUnits.has(orphanId) || filteredUnits.length === 0;
      var orphanDone = orphans.filter(function (q) { return state.mcqs[q.id] && state.mcqs[q.id].ok; }).length;
      html +=
        '<section class="gj-unit-card' + (isOrphanOpen ? ' is-open' : '') + '" data-gj-unit-card="' + orphanId + '">' +
          '<button type="button" class="gj-unit-head" data-gj-unit-toggle="' + orphanId + '" aria-expanded="' + (isOrphanOpen ? 'true' : 'false') + '">' +
            '<div class="gj-unit-head-left">' +
              '<h2 class="gj-unit-title">本板块拓展 / 通用题组</h2>' +
            '</div>' +
            '<div class="gj-unit-head-right">' +
              '<div class="gj-unit-mini-stats" data-gj-unit-stats="__orphan__"><span class="gj-mini-pill' + (orphanDone >= orphans.length ? ' is-done' : '') + '">选择 ' + orphanDone + '/' + orphans.length + '</span></div>' +
              '<span class="gj-unit-chevron" aria-hidden="true">▼</span>' +
            '</div>' +
          '</button>' +
          '<div class="gj-unit-body">' +
            (isOrphanOpen
              ? '<section class="gj-sub gj-sub-mcq">' +
                  '<div class="gj-sub-head"><div class="gj-sub-title"><span class="gj-sub-dot"></span><span>讲义未单独分节的专项真题（' + orphans.length + ' 题）</span></div></div>' +
                  orphans.map(renderMcqCardHtml).join('') +
                '</section>'
              : '') +
          '</div>' +
        '</section>';
    }

    contentRoot.innerHTML = html;
  }

  function renderQuizView() {
    var needle = searchQuery.trim().toLowerCase();
    var allList = [];
    mcqMap.forEach(function (q) { allList.push(q); });
    allList.sort(function (a, b) { return String(a.id).localeCompare(String(b.id)); });

    var dupCount = 0;
    allList.forEach(function (q) { if (q.dupOf) dupCount++; });

    var baseList = allList.filter(function (q) {
      if (!showDuplicates && q.dupOf) return false;
      return mcqMatchesSearch(q, needle);
    });

    var counts = { all: baseList.length, todo: 0, wrong: 0, multi: 0 };
    baseList.forEach(function (q) {
      var st = state.mcqs[q.id];
      if (!st) counts.todo++;
      else if (!st.ok) counts.wrong++;
      if (q.qType === '多选') counts.multi++;
    });

    var visible = baseList.filter(function (q) {
      var st = state.mcqs[q.id];
      if (quizFilter === 'todo') return !st;
      if (quizFilter === 'wrong') return !!(st && !st.ok);
      if (quizFilter === 'multi') return q.qType === '多选';
      return true;
    });

    var filterBar =
      '<div class="gj-quiz-bar">' +
        '<div class="gj-filter-chips">' +
          '<button type="button" class="gj-filter-chip' + (quizFilter === 'all' ? ' active' : '') + '" data-gj-filter="all">全部 <span data-gj-fcount="all">' + counts.all + '</span></button>' +
          '<button type="button" class="gj-filter-chip' + (quizFilter === 'todo' ? ' active' : '') + '" data-gj-filter="todo">未做 <span data-gj-fcount="todo">' + counts.todo + '</span></button>' +
          '<button type="button" class="gj-filter-chip' + (quizFilter === 'wrong' ? ' active-err' : '') + '" data-gj-filter="wrong">错题 <span data-gj-fcount="wrong">' + counts.wrong + '</span></button>' +
          '<button type="button" class="gj-filter-chip' + (quizFilter === 'multi' ? ' active' : '') + '" data-gj-filter="multi">多选 <span data-gj-fcount="multi">' + counts.multi + '</span></button>' +
        '</div>' +
        (dupCount > 0
          ? '<label class="gj-dup-toggle"><input type="checkbox" id="gjToggleDup"' + (showDuplicates ? ' checked' : '') + ' /> 显示重复题（' + dupCount + '）</label>'
          : '') +
      '</div>';

    var cardsHtml = visible.length > 0
      ? visible.map(renderMcqCardHtml).join('')
      : '<div class="gj-state-card"><div class="gj-state-title">当前筛选条件下没有题目</div><div class="gj-state-desc">切换上方筛选项或清除搜索条件即可查看其他题目。</div></div>';

    contentRoot.innerHTML = filterBar + cardsHtml;
  }

  function renderMain() {
    updateViewButtons();
    updateSectionBar();
    if (!activeSectionData) return;
    if (activeView === 'quiz') renderQuizView();
    else renderUnitView();
  }

  function rerenderBlock(blockId) {
    var el = contentRoot.querySelector('[data-block-id="' + cssEsc(blockId) + '"]');
    if (el) el.outerHTML = renderBlockHtml(blockId);
  }

  function rerenderUnitXh(uid) {
    var u = unitMap.get(uid);
    if (!u) return;
    var isEditing = editingBlankUnits.has(uid);
    var card = contentRoot.querySelector('[data-gj-unit-card="' + cssEsc(uid) + '"]');
    if (card) {
      card.classList.toggle('is-editing-blanks', isEditing);
      card.classList.toggle('gj-mode-blank', isEditing);
    }
    var secEl = contentRoot.querySelector('[data-gj-unit-xh="' + cssEsc(uid) + '"]');
    if (secEl) secEl.outerHTML = renderUnitXhSectionHtml(u, getUnitStats(u));
    refreshUnitMiniStats(uid);
    updateSectionBar();
    updateGlobalStats();
  }

  function onBlankOverridesMutated(uid, blockId) {
    if (utf8ByteLength(JSON.stringify({ overrides: blankOverrides })) > MAX_OVERRIDES_BYTES) {
      blankOverrides = loadOverridesLocalCache();
      showToast('挖空配置超过 512 KB，本次修改未保存', 3200);
      return;
    }
    rebuildActiveBlanks();
    if (blockId) {
      rerenderBlock(blockId);
      var hasOv = unitHasBlankOverrides(uid);
      var ribbon = contentRoot.querySelector('[data-gj-be-ribbon="' + cssEsc(uid) + '"]');
      if (ribbon) {
        var resetBtn = ribbon.querySelector('[data-gj-unit-reset-overrides]');
        if (resetBtn) resetBtn.disabled = !hasOv;
      }
      var actionsEl = contentRoot.querySelector('[data-gj-xh-actions="' + cssEsc(uid) + '"]');
      var u = unitMap.get(uid);
      if (actionsEl && u) {
        actionsEl.innerHTML = renderUnitXhHeaderActionsHtml(uid, getUnitStats(u).blanksTotal > 0);
      }
      refreshUnitMiniStats(uid);
      updateSectionBar();
      updateGlobalStats();
    } else {
      rerenderUnitXh(uid);
    }
    saveBlankOverrides(false);
  }

  function rerenderBlank(blankId) {
    var info = blankMap.get(blankId);
    if (!info) return;
    var wrap = contentRoot.querySelector('[data-gj-blank-wrap="' + cssEsc(blankId) + '"]');
    if (wrap) wrap.outerHTML = renderBlankHtml(info, false);
    refreshUnitMiniStats(info.unitId);
  }

  function rerenderPk(pkId) {
    var meta = pkMap.get(pkId);
    if (!meta) return;
    var card = contentRoot.querySelector('[data-gj-pk-card="' + cssEsc(pkId) + '"]');
    if (card) card.outerHTML = renderPkItemHtml(pkId);
    refreshUnitMiniStats(meta.unitId);
  }

  function updateQuizFilterCounts() {
    var needle = searchQuery.trim().toLowerCase();
    var counts = { all: 0, todo: 0, wrong: 0, multi: 0 };
    mcqMap.forEach(function (q) {
      if (!showDuplicates && q.dupOf) return;
      if (!mcqMatchesSearch(q, needle)) return;
      counts.all++;
      var st = state.mcqs[q.id];
      if (!st) counts.todo++;
      else if (!st.ok) counts.wrong++;
      if (q.qType === '多选') counts.multi++;
    });
    ['all', 'todo', 'wrong', 'multi'].forEach(function (k) {
      var el = contentRoot.querySelector('[data-gj-fcount="' + k + '"]');
      if (el) el.textContent = String(counts[k]);
    });
  }

  function rerenderMcq(mcqId) {
    var q = mcqMap.get(mcqId);
    if (!q) return;
    var card = contentRoot.querySelector('[data-gj-mcq-card="' + cssEsc(mcqId) + '"]');
    if (card) card.outerHTML = renderMcqCardHtml(q);
    if (activeView === 'quiz') {
      updateQuizFilterCounts();
      return;
    }
    if (q.unitId && unitMap.has(q.unitId)) refreshUnitMiniStats(q.unitId);
    else refreshUnitMiniStats('__orphan__');
  }

  function refreshUnitMiniStats(unitId) {
    var slot = contentRoot.querySelector('[data-gj-unit-stats="' + cssEsc(unitId) + '"]');
    if (!slot) return;
    if (unitId === '__orphan__') {
      var orphans = getOrphanMcqs();
      var orphanDone = orphans.filter(function (q) { return state.mcqs[q.id] && state.mcqs[q.id].ok; }).length;
      slot.innerHTML = '<span class="gj-mini-pill' + (orphanDone >= orphans.length ? ' is-done' : '') + '">选择 ' + orphanDone + '/' + orphans.length + '</span>';
      return;
    }
    var u = unitMap.get(unitId);
    if (!u) return;
    var stats = getUnitStats(u);
    var html = '';
    if (stats.blanksTotal > 0) {
      html += '<span class="gj-mini-pill' + (stats.blanksDone >= stats.blanksTotal ? ' is-done' : '') + '">挖空 ' + stats.blanksDone + '/' + stats.blanksTotal + '</span>';
    }
    if (stats.pkTotal > 0) {
      html += '<span class="gj-mini-pill' + (stats.pkDone >= stats.pkTotal ? ' is-done' : '') + '">排坑 ' + stats.pkDone + '/' + stats.pkTotal + '</span>';
    }
    if (stats.mcqsTotal > 0) {
      html += '<span class="gj-mini-pill' + (stats.mcqsDone >= stats.mcqsTotal ? ' is-done' : '') + '">选择 ' + stats.mcqsDone + '/' + stats.mcqsTotal + '</span>';
    }
    slot.innerHTML = html;
  }

  // ===== Lazy Section Loader =====
  function showSectionLoading(secTitle) {
    sectionBarEl.style.display = 'none';
    contentRoot.innerHTML =
      '<div class="gj-state-card" role="status" aria-live="polite">' +
        '<div class="gj-state-title">正在加载「' + esc(secTitle) + '」板块…</div>' +
        '<div class="gj-state-desc">按需拉取本板块消化清单、排坑手册与配套选择题</div>' +
        '<div class="gj-skeleton-bar"></div>' +
        '<div class="gj-skeleton-bar short"></div>' +
      '</div>';
  }

  function showSectionError(secMeta, msg) {
    sectionBarEl.style.display = 'none';
    contentRoot.innerHTML =
      '<div class="gj-state-card is-error" role="alert">' +
        '<div class="gj-state-title">「' + esc(secMeta.title) + '」板块暂未就绪或加载失败</div>' +
        '<div class="gj-state-desc">' + esc(msg || '网络异常或该板块数据文件尚未生成，可稍后点击重试或切换到其他板块。') + '</div>' +
        '<button class="gj-retry-btn" type="button" data-gj-retry-section="' + esc(secMeta.id) + '">重新加载</button>' +
      '</div>';
  }

  async function selectSection(sectionId, forceReload) {
    if (!manifest || !Array.isArray(manifest.sections)) return;
    var secMeta = manifest.sections.find(function (s) { return s.id === sectionId; }) || manifest.sections[0];
    if (!secMeta) return;

    activeSectionId = secMeta.id;
    state.ui.section = activeSectionId;
    saveState(true); // UI navigation saved locally without hammering cloud PUT
    renderTabs();
    closeAllPopovers();
    if (editingBlankUnits.size > 0) {
      editingBlankUnits.clear();
      if (overridesDirty) saveBlankOverrides(true);
    }

    var mySeq = ++loadSeq;
    if (!forceReload && sectionCache.has(secMeta.id)) {
      activateLoadedSection(sectionCache.get(secMeta.id));
      return;
    }

    activeSectionData = null;
    showSectionLoading(secMeta.title);

    try {
      var url = '/data/gongji/' + encodeURIComponent(secMeta.file);
      var resp = await fetch(url, { credentials: 'same-origin' });
      if (mySeq !== loadSeq) return;
      if (!resp.ok) {
        var errText = resp.status === 404
          ? '数据文件 ' + secMeta.file + ' 尚未生成（HTTP 404），请等待数据同步完成后重试。'
          : '加载失败（HTTP ' + resp.status + '），请检查服务状态后重试。';
        showSectionError(secMeta, errText);
        return;
      }
      var data = await resp.json();
      if (mySeq !== loadSeq) return;
      if (!data || typeof data !== 'object') {
        showSectionError(secMeta, '板块数据格式异常。');
        return;
      }
      sectionCache.set(secMeta.id, data);
      activateLoadedSection(data);
    } catch (err) {
      if (mySeq !== loadSeq) return;
      showSectionError(secMeta, '网络连接失败，请稍后重试。');
    }
  }

  function activateLoadedSection(data) {
    activeSectionData = data;
    indexSectionData(data);
    openUnits.clear();
    editingBlankUnits.clear();
    if (state.ui.unitId && unitMap.has(state.ui.unitId)) {
      openUnits.add(state.ui.unitId);
    } else {
      var firstUnit = unitMap.keys().next();
      if (!firstUnit.done) openUnits.add(firstUnit.value);
    }
    renderMain();
  }

  // ===== Popovers & Unified Selection Handling =====
  function syncPopoverColorUI(color) {
    var c = normNoteColor(color);
    if (!hlPopover) return;
    hlPopover.setAttribute('data-c', c);
    var dots = hlPopover.querySelectorAll('[data-gj-note-color]');
    for (var i = 0; i < dots.length; i++) {
      dots[i].classList.toggle('active', dots[i].dataset.gjNoteColor === c);
    }
  }

  function autoResizeNoteTextarea() {
    if (!noteInput) return;
    noteInput.style.height = 'auto';
    var minH = 74;
    var maxH = 148;
    var sh = noteInput.scrollHeight || minH;
    var next = Math.max(minH, Math.min(maxH, sh));
    noteInput.style.height = next + 'px';
    noteInput.style.overflowY = sh > maxH ? 'auto' : 'hidden';
  }

  function closeHlPopover() {
    if (hlPopover) {
      hlPopover.classList.remove('show');
      hlPopover.classList.remove('is-editing');
    }
    activeNote = null;
  }

  function closePkPopover() {
    if (pkPopover) pkPopover.classList.remove('show');
    activePkSel = null;
  }

  function closeMcqPopover() {
    if (mcqPopover) mcqPopover.classList.remove('show');
    activeMcqSel = null;
  }

  function closeAllPopovers() {
    closeHlPopover();
    closePkPopover();
    closeMcqPopover();
  }

  function markJustFinishedDragSelect() {
    justFinishedDragSelect = true;
    clearTimeout(dragSelectTimer);
    dragSelectTimer = setTimeout(function () {
      justFinishedDragSelect = false;
    }, 240);
  }

  function openNotePopover(opts) {
    if (!hlPopover) return;
    closePkPopover();
    closeMcqPopover();
    var color = normNoteColor(opts.color || lastNoteColor);
    var startEditing = !!opts.startEditing || !!opts.editId || opts.mode === 'unit' || opts.mode === 'edit';
    activeNote = {
      mode: opts.mode || 'selection',
      targetKey: opts.targetKey,
      slotKey: opts.slotKey || '',
      blockId: opts.blockId || null,
      anchorScope: opts.anchorScope || (opts.mode === 'unit' ? 'unit' : 'para'),
      anchorStart: typeof opts.anchorStart === 'number' ? opts.anchorStart : -1,
      anchorEnd: typeof opts.anchorEnd === 'number' ? opts.anchorEnd : -1,
      quote: opts.quote || '',
      hlQuote: opts.hlQuote || '',
      hlStart: typeof opts.hlStart === 'number' ? opts.hlStart : -1,
      hlEnd: typeof opts.hlEnd === 'number' ? opts.hlEnd : -1,
      editId: opts.editId || null,
      editableQuote: !!opts.editableQuote,
      color: color,
      rect: opts.rect || { left: 16, top: 80, bottom: 100, width: 40, height: 20 },
      isEditing: startEditing,
    };
    var useEditableQuote = !!activeNote.editableQuote;
    if (hlPopQuote) {
      hlPopQuote.style.display = useEditableQuote ? 'none' : '';
      hlPopQuote.textContent = '✎ ' + (activeNote.quote || '手账笔记');
      hlPopQuote.title = activeNote.quote || '';
    }
    if (noteQuoteInput) {
      noteQuoteInput.style.display = useEditableQuote ? '' : 'none';
      noteQuoteInput.value = useEditableQuote ? activeNote.quote : '';
    }
    var showHl = activeNote.mode === 'selection' && !!activeNote.hlQuote && !!(activeNote.slotKey || activeNote.blockId);
    if (hlPopSwatches) hlPopSwatches.style.display = showHl ? '' : 'none';
    if (hlBarSep) hlBarSep.style.display = showHl ? '' : 'none';
    if (noteDelBtn) {
      noteDelBtn.style.display = activeNote.editId ? '' : 'none';
    }
    if (noteInput) {
      noteInput.value = opts.content || '';
    }
    if (noteSaveBtn) {
      noteSaveBtn.textContent = '保存';
    }
    syncPopoverColorUI(color);
    hlPopover.classList.toggle('is-editing', startEditing);
    positionPopover(hlPopover, activeNote.rect);
    if (startEditing && noteInput) {
      autoResizeNoteTextarea();
      setTimeout(function () {
        if (noteInput && activeNote && activeNote.isEditing) noteInput.focus();
      }, 15);
    }
  }

  function enterNoteEditMode(optionalColor) {
    if (!activeNote || !hlPopover) return;
    if (optionalColor) {
      activeNote.color = normNoteColor(optionalColor);
      setLastNoteColor(activeNote.color);
      syncPopoverColorUI(activeNote.color);
    }
    activeNote.isEditing = true;
    hlPopover.classList.add('is-editing');
    autoResizeNoteTextarea();
    positionPopover(hlPopover, activeNote.rect);
    if (noteInput) {
      setTimeout(function () {
        if (noteInput && activeNote && activeNote.isEditing) noteInput.focus();
      }, 15);
    }
  }

  function saveJournalNote() {
    if (!activeNote) return;
    var content = noteInput ? noteInput.value.trim() : '';
    if (!content) {
      showToast('请先输入笔记内容');
      if (noteInput) noteInput.focus();
      return;
    }
    var targetKey = activeNote.targetKey;
    var blockId = activeNote.blockId;
    var slotKey = activeNote.slotKey || '';
    var anchorScope = activeNote.anchorScope || (unitMap.has(targetKey) ? 'unit' : 'para');
    var anchorStart = typeof activeNote.anchorStart === 'number' ? activeNote.anchorStart : -1;
    var anchorEnd = typeof activeNote.anchorEnd === 'number' ? activeNote.anchorEnd : -1;
    var anchorText = activeNote.editableQuote && noteQuoteInput
      ? (noteQuoteInput.value.trim() || activeNote.quote || '单元手账笔记').slice(0, 160)
      : (activeNote.quote || '').slice(0, 160);
    if (anchorStart >= 0 && anchorEnd <= anchorStart && anchorText) {
      anchorEnd = anchorStart + anchorText.length;
    }
    var editId = activeNote.editId;
    var color = normNoteColor(activeNote.color);
    setLastNoteColor(color);
    var now = Date.now();

    if (!state.notes || typeof state.notes !== 'object') state.notes = {};
    if (!Array.isArray(state.notes[targetKey])) state.notes[targetKey] = [];

    if (editId) {
      var existing = state.notes[targetKey].find(function (n) { return n.id === editId; });
      if (existing) {
        existing.anchorText = anchorText;
        existing.quote = anchorText;
        existing.color = color;
        existing.text = content;
        existing.content = content;
        if (slotKey && !existing.slotKey) existing.slotKey = slotKey;
        if (anchorScope && !existing.anchorScope) existing.anchorScope = anchorScope;
        if (!Number.isInteger(existing.start) && anchorStart >= 0 && anchorEnd > anchorStart) {
          existing.anchorStart = anchorStart;
          existing.start = anchorStart;
          existing.end = anchorEnd;
        }
        if (!existing.createdAt) existing.createdAt = existing.updatedAt || now;
        existing.updatedAt = now;
      }
    } else {
      var newItem = {
        id: 'n-' + now.toString(36) + '-' + Math.random().toString(36).slice(2, 6),
        slotKey: slotKey,
        anchorText: anchorText,
        anchorScope: anchorScope,
        quote: anchorText,
        color: color,
        text: content,
        content: content,
        createdAt: now,
        updatedAt: now,
      };
      if (anchorStart >= 0) newItem.anchorStart = anchorStart;
      if (anchorStart >= 0 && anchorEnd > anchorStart) {
        newItem.start = anchorStart;
        newItem.end = anchorEnd;
      }
      state.notes[targetKey].push(newItem);
    }

    closeHlPopover();
    try { window.getSelection().removeAllRanges(); } catch (e) {}
    saveState();
    if (blockId && blockMap.has(blockId)) {
      rerenderBlock(blockId);
    } else if (unitMap.has(targetKey)) {
      rerenderUnitNotes(targetKey);
    } else if (slotKey && slotMap.has(slotKey)) {
      rerenderBlock(slotMap.get(slotKey).blockId);
    }
    showToast(editId ? '已更新手账笔记' : '已保存手账笔记');
  }

  function deleteActiveJournalNote() {
    if (!activeNote || !activeNote.editId) return;
    var targetKey = activeNote.targetKey;
    var blockId = activeNote.blockId;
    var slotKey = activeNote.slotKey;
    var editId = activeNote.editId;

    var removed = false;
    var list = state.notes && state.notes[targetKey];
    if (Array.isArray(list)) {
      var nextList = list.filter(function (n) { return n.id !== editId; });
      if (nextList.length !== list.length) {
        removed = true;
        if (nextList.length === 0) delete state.notes[targetKey];
        else state.notes[targetKey] = nextList;
      }
    }
    if (!removed && slotKey && slotKey !== targetKey && state.notes && Array.isArray(state.notes[slotKey])) {
      var sList = state.notes[slotKey];
      var nextS = sList.filter(function (n) { return n.id !== editId; });
      if (nextS.length !== sList.length) {
        removed = true;
        if (nextS.length === 0) delete state.notes[slotKey];
        else state.notes[slotKey] = nextS;
      }
    }

    expandedNotes.delete(editId);
    if (hotNoteId === editId) hotNoteId = null;
    closeHlPopover();
    if (!removed) return;
    saveState();
    if (blockId && blockMap.has(blockId)) {
      rerenderBlock(blockId);
    } else if (unitMap.has(targetKey)) {
      rerenderUnitNotes(targetKey);
    } else if (slotKey && slotMap.has(slotKey)) {
      rerenderBlock(slotMap.get(slotKey).blockId);
    }
    showToast('已删除手账笔记');
  }

  function findNoteByKeyAndId(noteKey, noteId) {
    if (!state.notes || !noteId) return null;
    if (noteKey && Array.isArray(state.notes[noteKey])) {
      var direct = state.notes[noteKey].find(function (n) { return n.id === noteId; });
      if (direct) return { noteKey: noteKey, note: direct };
    }
    var keys = Object.keys(state.notes);
    for (var i = 0; i < keys.length; i++) {
      var arr = state.notes[keys[i]];
      if (!Array.isArray(arr)) continue;
      var hit = arr.find(function (n) { return n.id === noteId; });
      if (hit) return { noteKey: keys[i], note: hit };
    }
    return null;
  }

  function openExistingNoteEditor(noteKey, noteId, anchorRect) {
    var found = findNoteByKeyAndId(noteKey, noteId);
    if (!found) return false;
    var nk = found.noteKey;
    var n = found.note;
    var bId = blockMap.has(nk) ? nk : (n.slotKey && slotMap.has(n.slotKey) ? slotMap.get(n.slotKey).blockId : null);
    openNotePopover({
      mode: 'edit',
      targetKey: nk,
      slotKey: n.slotKey || (slotMap.has(nk) ? nk : ''),
      blockId: bId,
      anchorScope: n.anchorScope || (unitMap.has(nk) ? 'unit' : 'para'),
      anchorStart: typeof n.start === 'number' ? n.start : (typeof n.anchorStart === 'number' ? n.anchorStart : -1),
      anchorEnd: typeof n.end === 'number' ? n.end : -1,
      quote: n.anchorText || n.quote || '',
      hlQuote: '',
      editId: n.id,
      editableQuote: unitMap.has(nk),
      color: normNoteColor(n.color),
      content: (typeof n.text === 'string' && n.text.length > 0) ? n.text : (n.content || ''),
      rect: anchorRect,
      startEditing: true,
    });
    return true;
  }

  function isOffsetIgnoredNode(node) {
    if (!node || node.nodeType !== 1) return false;
    if (node.getAttribute && node.getAttribute('data-gj-ignore-offset') === '1') return true;
    if (node.classList && (node.classList.contains('gj-nt') || node.classList.contains('gj-nt-more') || node.classList.contains('gj-u-mark-note'))) return true;
    return false;
  }

  function getOffsetWithinElement(root, targetContainer, targetOffset) {
    if (!root || !targetContainer) return 0;
    var count = 0;
    var found = false;

    function walk(node) {
      if (found || !node) return;
      if (node !== root && isOffsetIgnoredNode(node)) {
        if (node === targetContainer || (node.contains && node.contains(targetContainer))) {
          found = true;
        }
        return;
      }
      if (node.nodeType === 3) {
        var txt = node.nodeValue || '';
        if (node === targetContainer) {
          count += Math.max(0, Math.min(targetOffset, txt.length));
          found = true;
        } else {
          count += txt.length;
        }
        return;
      }
      if (node.nodeType === 1) {
        var children = node.childNodes || [];
        for (var i = 0; i < children.length; i++) {
          if (node === targetContainer && i === targetOffset) {
            found = true;
            return;
          }
          walk(children[i]);
          if (found) return;
        }
        if (node === targetContainer && targetOffset >= children.length) {
          found = true;
        }
      }
    }

    walk(root);
    return count;
  }

  function getSlotPlainOffset(slotEl, targetContainer, targetOffset) {
    if (!slotEl || !targetContainer) return 0;
    var count = 0;
    var found = false;

    function walk(node) {
      if (found || !node) return;
      if (node !== slotEl && isOffsetIgnoredNode(node)) {
        if (node === targetContainer || (node.contains && node.contains(targetContainer))) {
          found = true;
        }
        return;
      }
      if (node.nodeType === 1 && node.dataset && node.dataset.gjBlankWrap) {
        var bInfo = blankMap.get(node.dataset.gjBlankWrap);
        if (node === targetContainer || (node.contains && node.contains(targetContainer))) {
          found = true;
          return;
        }
        count += bInfo ? Math.max(0, bInfo.end - bInfo.start) : 0;
        return;
      }
      if (node.nodeType === 3) {
        var txt = node.nodeValue || '';
        if (node === targetContainer) {
          count += Math.max(0, Math.min(targetOffset, txt.length));
          found = true;
        } else {
          count += txt.length;
        }
        return;
      }
      if (node.nodeType === 1) {
        var children = node.childNodes || [];
        for (var i = 0; i < children.length; i++) {
          if (node === targetContainer && i === targetOffset) {
            found = true;
            return;
          }
          walk(children[i]);
          if (found) return;
        }
        if (node === targetContainer && targetOffset >= children.length) {
          found = true;
        }
      }
    }

    walk(slotEl);
    return count;
  }

  function getCleanRangeText(range, fallbackStr) {
    if (range && typeof range.cloneContents === 'function') {
      try {
        var frag = range.cloneContents();
        if (frag && typeof frag.querySelectorAll === 'function') {
          var ignored = frag.querySelectorAll('[data-gj-ignore-offset="1"], .gj-nt, .gj-nt-more, .gj-blank-peek, .gj-blank-ans-pill, .gj-d-check');
          for (var i = 0; i < ignored.length; i++) {
            if (ignored[i].parentNode) ignored[i].parentNode.removeChild(ignored[i]);
          }
        }
        if (frag && typeof frag.textContent === 'string') return frag.textContent;
      } catch (e) {}
    }
    return String(fallbackStr || '');
  }

  function getMcqOriginalOffsets(containerEl, range, existingMarks, fullText) {
    if (!containerEl.contains(range.startContainer) || !containerEl.contains(range.endContainer)) return null;
    var startEl = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    var endEl = range.endContainer.nodeType === 1 ? range.endContainer : range.endContainer.parentElement;
    var markSel = '.gj-u-mark-err, .gj-u-mark-hl, .gj-u-mark-note';
    if ((startEl && startEl.closest && startEl.closest(markSel)) || (endEl && endEl.closest && endEl.closest(markSel))) return null;

    var rendered = getRenderedMcqMarks(existingMarks, fullText.length);
    var startOffset = getOffsetWithinElement(containerEl, range.startContainer, range.startOffset);
    var endOffset = getOffsetWithinElement(containerEl, range.endContainer, range.endOffset);

    if (startOffset < 0 || endOffset <= startOffset) return null;
    var s = Math.max(0, Math.min(fullText.length, startOffset));
    var e = Math.max(s, Math.min(fullText.length, endOffset));
    while (s < e && /\s/.test(fullText[s])) s++;
    while (e > s && /\s/.test(fullText[e - 1])) e--;
    if (e <= s) return null;

    for (var j = 0; j < rendered.length; j++) {
      if (Math.max(s, rendered[j].start) < Math.min(e, rendered[j].end)) return null;
    }
    return { start: s, end: e };
  }

  function handleMcqDragSelection(mcqMarkEl, range) {
    var markKey = mcqMarkEl.dataset.gjMcqMark;
    if (!markKey) return;
    var colonIdx = markKey.indexOf(':');
    if (colonIdx === -1) return;
    var mcqId = markKey.slice(0, colonIdx);
    if (!mcqMap.has(mcqId)) return;

    var fullText = getMcqMarkSlotText(markKey);
    if (!fullText) return;
    var existing = (state.mcqMarks && state.mcqMarks[markKey]) || [];
    var offsets = getMcqOriginalOffsets(mcqMarkEl, range, existing, fullText);
    if (!offsets) return;
    var orig = fullText.slice(offsets.start, offsets.end);
    if (!orig.trim()) return;

    markJustFinishedDragSelect();
    closeAllPopovers();
    activeMcqSel = { mcqId: mcqId, markKey: markKey, start: offsets.start, end: offsets.end, orig: orig };
    if (mcqPopInput) mcqPopInput.value = '';
    if (mcqPopover) positionPopover(mcqPopover, range.getBoundingClientRect());
    if (mcqPopInput) setTimeout(function () { mcqPopInput.focus(); }, 15);
  }

  function applyMcqMark(kind, noteText) {
    if (!activeMcqSel) return;
    var mcqId = activeMcqSel.mcqId;
    var markKey = activeMcqSel.markKey;
    var start = activeMcqSel.start;
    var end = activeMcqSel.end;
    var cleanNote = String(noteText || '').trim().slice(0, 300);
    var finalKind = kind === 'hl' ? 'hl' : (kind === 'note' && cleanNote ? 'note' : 'err');

    if (!state.mcqMarks || typeof state.mcqMarks !== 'object') state.mcqMarks = {};
    var list = Array.isArray(state.mcqMarks[markKey]) ? state.mcqMarks[markKey].slice() : [];
    var overlaps = list.some(function (mk) { return mk.start < end && mk.end > start; });
    if (!overlaps) {
      list.push({ start: start, end: end, kind: finalKind, note: finalKind === 'note' ? cleanNote : '' });
      list.sort(function (a, b) { return a.start - b.start || a.end - b.end; });
      state.mcqMarks[markKey] = list;
    }

    closeMcqPopover();
    try { window.getSelection().removeAllRanges(); } catch (e) {}
    saveState();
    rerenderMcq(mcqId);
  }

  function positionPopover(popEl, rect) {
    popEl.classList.add('show');
    var popW = popEl.offsetWidth || 292;
    var popH = popEl.offsetHeight || 42;
    var left = rect.left + rect.width / 2 - popW / 2;
    left = Math.max(12, Math.min(window.innerWidth - popW - 12, left));
    var top = rect.top - popH - 10;
    if (top < 64) top = rect.bottom + 10;
    popEl.style.left = left + 'px';
    popEl.style.top = top + 'px';
  }

  function handlePkDragSelection(pkTextEl, range) {
    var pkId = pkTextEl.dataset.gjPkText;
    var meta = pkMap.get(pkId);
    if (!meta) return;
    var st = state.pk[pkId];
    // Allow drag-select on ungraded items OR after clicking "✓ 正确" on a false sentence (unrevealed)
    var canSelect = !st || (st.mode === 'graded' && st.status !== 'ok' && st.userJudge === 'ok' && !st.revealed);
    if (!canSelect) return;
    if (!pkTextEl.contains(range.startContainer) || !pkTextEl.contains(range.endContainer)) return;

    var text = getPkText(meta.item);
    var rawStart = getOffsetWithinElement(pkTextEl, range.startContainer, range.startOffset);
    var rawEnd = getOffsetWithinElement(pkTextEl, range.endContainer, range.endOffset);
    var start = Math.max(0, rawStart);
    var end = Math.min(text.length, rawEnd);
    while (start < end && /\s/.test(text[start])) start++;
    while (end > start && /\s/.test(text[end - 1])) end--;
    if (end <= start) return;

    var orig = text.slice(start, end);
    if (!orig.trim()) return;

    closeAllPopovers();
    activePkSel = { pkId: pkId, start: start, end: end, orig: orig };
    if (pkPopTarget) pkPopTarget.textContent = orig;
    if (pkPopInput) pkPopInput.value = '';
    if (pkPopover) positionPopover(pkPopover, range.getBoundingClientRect());
    if (pkPopInput) setTimeout(function () { pkPopInput.focus(); }, 15);
  }

  function applyPkPopoverEdit() {
    if (!activePkSel) return;
    var replaceVal = pkPopInput ? pkPopInput.value.trim() : '';
    if (!replaceVal) {
      if (pkPopInput) pkPopInput.focus();
      return;
    }
    var pkId = activePkSel.pkId;
    var selStart = activePkSel.start;
    var selEnd = activePkSel.end;
    var orig = activePkSel.orig;
    var meta = pkMap.get(pkId);
    closePkPopover();
    try { window.getSelection().removeAllRanges(); } catch (e) {}
    if (!meta) return;

    var item = meta.item;
    if (isPkItemCorrect(item)) {
      state.pk[pkId] = {
        mode: 'graded',
        status: 'bad',
        edit: { start: selStart, end: selEnd, orig: orig, replace: replaceVal },
      };
      saveState();
      rerenderPk(pkId);
      return;
    }

    var evalRes = evaluatePkSelectionEdit(item, selStart, selEnd, replaceVal);
    state.pk[pkId] = {
      mode: 'graded',
      status: evalRes.ok ? 'ok' : 'bad',
      edit: { start: selStart, end: selEnd, orig: orig, replace: replaceVal },
      hitWrong: evalRes.hitWrong,
    };
    saveState();
    rerenderPk(pkId);
  }

  function handleBlankEditDragSelection(slotEl, range) {
    var slotKey = slotEl.dataset.gjBeSlot;
    var meta = slotMap.get(slotKey);
    if (!meta || !editingBlankUnits.has(meta.unitId)) return;
    if (!slotEl.contains(range.startContainer) || !slotEl.contains(range.endContainer)) {
      showToast('自定义挖空不能跨越多个段落或表格单元格');
      try { window.getSelection().removeAllRanges(); } catch (e) {}
      return;
    }

    var rawStart = getOffsetWithinElement(slotEl, range.startContainer, range.startOffset);
    var rawEnd = getOffsetWithinElement(slotEl, range.endContainer, range.endOffset);
    try { window.getSelection().removeAllRanges(); } catch (e) {}

    if (rawEnd <= rawStart) return;
    var start = Math.max(0, rawStart);
    var end = Math.min(meta.plainText.length, rawEnd);
    while (start < end && /\s/.test(meta.plainText[start])) start++;
    while (end > start && /\s/.test(meta.plainText[end - 1])) end--;
    if (end <= start) return;

    var phrase = meta.plainText.slice(start, end);
    if (phrase.length > 24) {
      showToast('单次自定义挖空限制 1–24 字');
      return;
    }
    if (/^[\s，。、；：！？“”‘’"'（）()【】《》—·…\-.,;:!?]+$/.test(phrase)) {
      showToast('不能只把标点符号设为挖空');
      return;
    }

    var activeBlanks = getSlotActiveBlanks(slotKey);
    if (activeBlanks.some(function (ab) { return ab.start < end && ab.end > start; })) {
      showToast('所选范围与现有挖空重叠，请先点 × 取消原挖空');
      return;
    }

    // Smart restore: if selection exactly matches a disabled original blank, restore it cleanly
    var exactDisabledOrig = meta.origBlanks.find(function (ob) {
      return isOrigBlankDisabled(ob.id) && ob.start === start && ob.end === end;
    });
    if (exactDisabledOrig) {
      delete blankOverrides.disabled[exactDisabledOrig.id];
      onBlankOverridesMutated(meta.unitId, meta.blockId);
      return;
    }

    if (!blankOverrides.added) blankOverrides.added = {};
    var list = (blankOverrides.added[slotKey] || []).slice();
    var id = 'gj-cb-' + slotKey + '-' + start + '-' + end;
    list.push({ id: id, start: start, end: end, answer: phrase });
    list.sort(function (a, b) { return a.start - b.start; });
    blankOverrides.added[slotKey] = list;
    onBlankOverridesMutated(meta.unitId, meta.blockId);
  }

  function handleContentSelection() {
    var sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
    var selectedStr = sel.toString().trim();
    if (!selectedStr) return;
    var range = sel.getRangeAt(0);
    var anchorEl = range.commonAncestorContainer.nodeType === 1
      ? range.commonAncestorContainer
      : range.commonAncestorContainer.parentElement;
    var startEl = range.startContainer.nodeType === 1
      ? range.startContainer
      : range.startContainer.parentElement;
    if (!anchorEl || !startEl) return;
    if (!contentRoot.contains(startEl)) return;
    var guardSel = 'input, textarea, button, .gj-hl-popover, .gj-pk-popover, .gj-mcq-popover, .gj-be-btn, .gj-nt, .gj-nt-more';
    if (anchorEl.closest(guardSel) || startEl.closest(guardSel)) return;

    // 1. 排坑手册 drag-select replacement (strictly isolated from notes & MCQ popovers!)
    var pkTextEl = anchorEl.closest('.gj-pk-text[data-gj-pk-text]') || startEl.closest('.gj-pk-text[data-gj-pk-text]');
    if (pkTextEl) {
      handlePkDragSelection(pkTextEl, range);
      return;
    }
    if (anchorEl.closest('.gj-pk-card, .gj-sub-pk') || startEl.closest('.gj-pk-card, .gj-sub-pk')) return;

    // 2. 调挖空 mode drag-select to add custom blank (strictly isolated from notes/highlight popover!)
    var beSlotEl = anchorEl.closest('.gj-be-slot[data-gj-be-slot]') || startEl.closest('.gj-be-slot[data-gj-be-slot]');
    if (beSlotEl) {
      handleBlankEditDragSelection(beSlotEl, range);
      return;
    }

    // 3. 选择题 personal markup popover (stem, statements, options, explanation)
    var mcqMarkEl = anchorEl.closest('[data-gj-mcq-mark]') || startEl.closest('[data-gj-mcq-mark]');
    if (mcqMarkEl) {
      handleMcqDragSelection(mcqMarkEl, range);
      return;
    }
    if (anchorEl.closest('.gj-mcq-card, .gj-sub-mcq') || startEl.closest('.gj-mcq-card, .gj-sub-mcq')) return;

    // 4. 消化清单 highlight + inline journal note popover (paused when unit is in 调挖空 mode)
    var blockEl = anchorEl.closest('[data-gj-hl-block], [data-gj-block]') || startEl.closest('[data-gj-hl-block], [data-gj-block]');
    if (!blockEl) return;
    if (!blockEl.contains(range.startContainer)) return;
    var blockId = blockEl.dataset.gjBlock || blockEl.dataset.gjHlBlock || blockEl.dataset.blockId;
    var entry = blockMap.get(blockId);
    if (!entry) return;
    if (editingBlankUnits.has(entry.unitId)) return;

    var cleanSelStr = getCleanRangeText(range, selectedStr).trim();
    var rawText = cleanSelStr.replace(/✓/g, '').replace(/\s+/g, ' ').trim();
    if (!rawText) return;

    var endEl = range.endContainer.nodeType === 1
      ? range.endContainer
      : range.endContainer.parentElement;
    var startSlotEl = startEl.closest('[data-gj-slot]');
    var endSlotEl = endEl ? endEl.closest('[data-gj-slot]') : null;
    var slotEl = startSlotEl || anchorEl.closest('[data-gj-slot]');
    var slotKey = slotEl ? (slotEl.dataset.gjSlot || '') : (entry.parsed && entry.parsed.slotKey ? entry.parsed.slotKey : '');
    var anchorScope = entry.block.type === 'table' ? (slotKey ? 'cell' : 'table') : 'para';
    var crossesSlots = !!(startSlotEl && endSlotEl && startSlotEl !== endSlotEl);

    // If selection is on an existing .gj-nm note mark, open directly in edit mode!
    var existingNmEl = anchorEl.closest('.gj-nm[data-gj-note-id]') || startEl.closest('.gj-nm[data-gj-note-id]');
    if (existingNmEl && existingNmEl.contains(range.startContainer) && existingNmEl.contains(range.endContainer)) {
      markJustFinishedDragSelect();
      if (openExistingNoteEditor(existingNmEl.dataset.gjNoteKey, existingNmEl.dataset.gjNoteId, range.getBoundingClientRect())) {
        return;
      }
    }

    var slotMeta = slotKey ? slotMap.get(slotKey) : null;
    var selStart = -1;
    var selEnd = -1;
    var matchedSlotQuote = '';
    if (!crossesSlots && slotEl && slotMeta && slotEl.contains(range.startContainer)) {
      var plain = slotMeta.plainText || '';
      var rawStart = getSlotPlainOffset(slotEl, range.startContainer, range.startOffset);
      var rawEnd = slotEl.contains(range.endContainer)
        ? getSlotPlainOffset(slotEl, range.endContainer, range.endOffset)
        : -1;
      if (rawEnd > rawStart) {
        var s = Math.max(0, Math.min(plain.length, rawStart));
        var e = Math.max(s, Math.min(plain.length, rawEnd));
        while (s < e && /\s/.test(plain[s])) s++;
        while (e > s && /\s/.test(plain[e - 1])) e--;
        if (e > s) {
          var exactSlice = plain.slice(s, e);
          if (exactSlice === cleanSelStr || exactSlice === rawText) {
            selStart = s;
            selEnd = e;
            matchedSlotQuote = exactSlice;
          }
        }
      }
      if (selStart === -1) {
        if (plain.slice(rawStart, rawStart + rawText.length) === rawText) {
          selStart = rawStart;
          selEnd = rawStart + rawText.length;
          matchedSlotQuote = rawText;
        } else if (plain.slice(rawStart, rawStart + cleanSelStr.length) === cleanSelStr) {
          selStart = rawStart;
          selEnd = rawStart + cleanSelStr.length;
          matchedSlotQuote = cleanSelStr;
        } else {
          var nearIdx = plain.indexOf(rawText, Math.max(0, rawStart - 4));
          if (nearIdx !== -1 && nearIdx <= rawStart + 4) {
            selStart = nearIdx;
            selEnd = nearIdx + rawText.length;
            matchedSlotQuote = rawText;
          }
        }
      }
    }

    // Verify if selected text belongs to this exact slot for 3-color highlight
    var hlQuote = '';
    var hlStart = -1;
    var hlEnd = -1;
    if (!crossesSlots && slotMeta) {
      if (matchedSlotQuote && matchedSlotQuote.length <= 120 && selStart >= 0 && selEnd > selStart) {
        hlQuote = matchedSlotQuote;
        hlStart = selStart;
        hlEnd = selEnd;
      } else if (rawText.length <= 120 && slotMeta.plainText.indexOf(rawText) !== -1) {
        hlQuote = rawText;
      } else if (cleanSelStr.length <= 120 && slotMeta.plainText.indexOf(cleanSelStr) !== -1) {
        hlQuote = cleanSelStr;
      }
    }

    var noteQuote = (hlQuote || rawText).slice(0, 120);
    markJustFinishedDragSelect();
    openNotePopover({
      mode: 'selection',
      targetKey: blockId,
      slotKey: slotKey,
      blockId: blockId,
      anchorScope: anchorScope,
      anchorStart: selStart,
      anchorEnd: selEnd,
      quote: noteQuote,
      hlQuote: hlQuote,
      hlStart: hlStart,
      hlEnd: hlEnd,
      editId: null,
      editableQuote: false,
      color: lastNoteColor,
      content: '',
      rect: range.getBoundingClientRect(),
      startEditing: false,
    });
  }

  function applyHighlightColor(colorIdx) {
    if (!activeNote || !activeNote.hlQuote) return;
    var hlKey = activeNote.slotKey || activeNote.blockId;
    var blockId = activeNote.blockId || (slotMap.has(hlKey) ? slotMap.get(hlKey).blockId : null);
    if (!hlKey || !blockId) return;
    var quote = activeNote.hlQuote;
    var start = activeNote.hlStart;
    var end = activeNote.hlEnd;
    var hasExactRange = Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end > start;
    var slotMeta = slotMap.get(hlKey);
    var slotPlain = slotMeta ? (slotMeta.plainText || '') : '';
    if (hasExactRange && slotPlain && slotPlain.slice(start, end) !== quote) {
      hasExactRange = false;
    }

    if (!Array.isArray(state.hl[hlKey])) state.hl[hlKey] = [];
    var existing = state.hl[hlKey].find(function (it) {
      if (hasExactRange) {
        if (Number.isInteger(it.start) && Number.isInteger(it.end)) {
          return it.start === start && it.end === end;
        }
        return it.q === quote && slotPlain && slotPlain.indexOf(it.q) === start;
      }
      return it.q === quote && !Number.isInteger(it.start);
    });
    if (existing) {
      existing.c = colorIdx;
      existing.t = Date.now();
      if (hasExactRange) {
        existing.q = quote;
        existing.start = start;
        existing.end = end;
      }
    } else {
      var newItem = { q: quote, c: colorIdx, t: Date.now() };
      if (hasExactRange) {
        newItem.start = start;
        newItem.end = end;
      }
      state.hl[hlKey].push(newItem);
    }
    closeHlPopover();
    try { window.getSelection().removeAllRanges(); } catch (e) {}
    saveState();
    rerenderBlock(blockId);
  }

  // ===== Span Jump & Flash =====
  function jumpToBlockQuote(blockId, quote) {
    var entry = blockMap.get(blockId);
    if (!entry) {
      showToast('未在当前板块找到对应讲义段落');
      return;
    }
    if (!openUnits.has(entry.unitId)) {
      openUnits.add(entry.unitId);
      renderUnitView();
    } else if (editingBlankUnits.has(entry.unitId)) {
      editingBlankUnits.delete(entry.unitId);
      if (overridesDirty) saveBlankOverrides(true);
      rerenderUnitXh(entry.unitId);
    }

    var prevBlockId = flashTarget ? flashTarget.blockId : null;
    flashTarget = { blockId: blockId, quote: quote };
    if (prevBlockId && prevBlockId !== blockId) rerenderBlock(prevBlockId);
    rerenderBlock(blockId);

    var targetEl = contentRoot.querySelector('[data-block-id="' + cssEsc(blockId) + '"]');
    if (targetEl) {
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }

    clearTimeout(flashTimer);
    flashTimer = setTimeout(function () {
      var oldId = flashTarget ? flashTarget.blockId : null;
      flashTarget = null;
      if (oldId) rerenderBlock(oldId);
    }, 2800);
  }

  // ===== Event Delegation =====
  if (tabsEl) {
    tabsEl.addEventListener('click', function (e) {
      var tab = e.target.closest('[data-gj-section]');
      if (!tab) return;
      var secId = tab.dataset.gjSection;
      if (secId && secId !== activeSectionId) {
        selectSection(secId, false);
      }
    });
  }

  if (viewSwitchEl) {
    viewSwitchEl.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-gj-view]');
      if (!btn) return;
      var v = btn.dataset.gjView;
      if (v !== 'unit' && v !== 'quiz') return;
      if (v === activeView) return;
      activeView = v;
      state.ui.view = v;
      saveState(true);
      closeAllPopovers();
      if (editingBlankUnits.size > 0) {
        editingBlankUnits.clear();
        if (overridesDirty) saveBlankOverrides(true);
      }
      renderMain();
    });
  }

  if (sectionBarEl) {
    sectionBarEl.addEventListener('click', function (e) {
      if (e.target.closest('#gjExpandAllUnits')) {
        unitMap.forEach(function (u) { openUnits.add(u.id); });
        if (getOrphanMcqs().length > 0) openUnits.add('__orphan__');
        renderUnitView();
        return;
      }
      if (e.target.closest('#gjCollapseAllUnits')) {
        openUnits.clear();
        if (editingBlankUnits.size > 0) {
          editingBlankUnits.clear();
          if (overridesDirty) saveBlankOverrides(true);
        }
        renderUnitView();
        return;
      }
      var jumpBtn = e.target.closest('[data-gj-view-jump]');
      if (jumpBtn) {
        activeView = jumpBtn.dataset.gjViewJump === 'quiz' ? 'quiz' : 'unit';
        state.ui.view = activeView;
        saveState(true);
        renderMain();
      }
    });
  }

  // Search box
  if (searchInput) {
    searchInput.addEventListener('input', function () {
      searchQuery = searchInput.value;
      if (searchClear) searchClear.classList.toggle('show', searchQuery.length > 0);
      renderMain();
    });
  }
  if (searchClear) {
    searchClear.addEventListener('click', function () {
      searchQuery = '';
      if (searchInput) {
        searchInput.value = '';
        searchInput.focus();
      }
      searchClear.classList.remove('show');
      renderMain();
    });
  }

  // Reset progress
  if (btnReset) {
    btnReset.addEventListener('click', function () {
      if (!confirm('确定清空「公共基础知识」的全部作答记录吗？（重点高亮、手账笔记与个人批注将保留）')) return;
      var preservedHl = state.hl || {};
      var preservedNotes = state.notes || {};
      var preservedMcqMarks = state.mcqMarks || {};
      var preservedUi = state.ui || { section: activeSectionId, view: activeView, unitId: '' };
      state = emptyState();
      state.hl = preservedHl;
      state.notes = preservedNotes;
      state.mcqMarks = preservedMcqMarks;
      state.ui = preservedUi;
      multiDrafts.clear();
      mcqPeekExp.clear();
      closeAllPopovers();
      saveState();
      renderMain();
      showToast('已重置作答进度（已保留重点高亮、手账笔记与批注）');
    });
  }

  // Highlight & Journal Note popover events (stop mousedown propagation so document closer never clears activeNote!)
  if (hlPopover) {
    hlPopover.addEventListener('mousedown', function (e) { e.stopPropagation(); });
    hlPopover.addEventListener('click', function (e) {
      var sw = e.target.closest('[data-gj-hl-color]');
      if (sw) {
        applyHighlightColor(Number(sw.dataset.gjHlColor) || 0);
        return;
      }
      var openBtn = e.target.closest('#gjNoteOpenBtn');
      if (openBtn) {
        enterNoteEditMode();
        return;
      }
      var colorDot = e.target.closest('[data-gj-note-color]');
      if (colorDot && activeNote) {
        var nextColor = normNoteColor(colorDot.dataset.gjNoteColor);
        if (!activeNote.isEditing) {
          enterNoteEditMode(nextColor);
        } else {
          activeNote.color = nextColor;
          setLastNoteColor(nextColor);
          syncPopoverColorUI(nextColor);
        }
      }
    });
  }
  if (pkPopover) {
    pkPopover.addEventListener('mousedown', function (e) { e.stopPropagation(); });
  }
  if (mcqPopover) {
    mcqPopover.addEventListener('mousedown', function (e) { e.stopPropagation(); });
  }
  if (noteSaveBtn) noteSaveBtn.addEventListener('click', saveJournalNote);
  if (hlPopClose) hlPopClose.addEventListener('click', closeHlPopover);
  if (noteDelBtn) {
    noteDelBtn.addEventListener('click', function () {
      if (!activeNote || !activeNote.editId) return;
      deleteActiveJournalNote();
    });
  }
  if (noteInput) {
    noteInput.addEventListener('input', autoResizeNoteTextarea);
    noteInput.addEventListener('compositionstart', function () { isComposing = true; });
    noteInput.addEventListener('compositionend', function () { isComposing = false; });
    noteInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing && !isComposing && e.keyCode !== 229) {
        e.preventDefault();
        saveJournalNote();
      } else if (e.key === 'Escape') {
        closeHlPopover();
      }
    });
  }
  if (noteQuoteInput) {
    noteQuoteInput.addEventListener('compositionstart', function () { isComposing = true; });
    noteQuoteInput.addEventListener('compositionend', function () { isComposing = false; });
    noteQuoteInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.isComposing && !isComposing && e.keyCode !== 229) {
        e.preventDefault();
        if (noteInput) noteInput.focus();
      } else if (e.key === 'Escape') {
        closeHlPopover();
      }
    });
  }

  // Paikeng replacement popover events
  if (pkPopSubmit) pkPopSubmit.addEventListener('click', applyPkPopoverEdit);
  if (pkPopClose) pkPopClose.addEventListener('click', closePkPopover);
  if (pkPopInput) {
    pkPopInput.addEventListener('compositionstart', function () { isComposing = true; });
    pkPopInput.addEventListener('compositionend', function () { isComposing = false; });
    pkPopInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.isComposing && !isComposing && e.keyCode !== 229) {
        e.preventDefault();
        applyPkPopoverEdit();
      } else if (e.key === 'Escape') {
        closePkPopover();
      }
    });
  }

  // MCQ personal markup popover events
  if (mcqMarkErrBtn) mcqMarkErrBtn.addEventListener('click', function () { applyMcqMark('err', ''); });
  if (mcqMarkHlBtn) mcqMarkHlBtn.addEventListener('click', function () { applyMcqMark('hl', ''); });
  if (mcqPopSubmit) {
    mcqPopSubmit.addEventListener('click', function () {
      var txt = mcqPopInput ? mcqPopInput.value.trim() : '';
      applyMcqMark(txt ? 'note' : 'err', txt);
    });
  }
  if (mcqPopClose) mcqPopClose.addEventListener('click', closeMcqPopover);
  if (mcqPopInput) {
    mcqPopInput.addEventListener('compositionstart', function () { isComposing = true; });
    mcqPopInput.addEventListener('compositionend', function () { isComposing = false; });
    mcqPopInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.isComposing && !isComposing && e.keyCode !== 229) {
        e.preventDefault();
        var txt = mcqPopInput.value.trim();
        applyMcqMark(txt ? 'note' : 'err', txt);
      } else if (e.key === 'Escape') {
        closeMcqPopover();
      }
    });
  }

  document.addEventListener('mousedown', function (e) {
    if (hlPopover && hlPopover.classList.contains('show')) {
      if (!hlPopover.contains(e.target)) closeHlPopover();
    }
    if (pkPopover && pkPopover.classList.contains('show')) {
      if (!pkPopover.contains(e.target) && !e.target.closest('.gj-pk-text')) closePkPopover();
    }
    if (mcqPopover && mcqPopover.classList.contains('show')) {
      if (!mcqPopover.contains(e.target) && !e.target.closest('[data-gj-mcq-mark]')) closeMcqPopover();
    }
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      closeAllPopovers();
    }
  });
  window.addEventListener('scroll', function (e) {
    if (hlPopover && hlPopover.classList.contains('show')) {
      if (e.target && hlPopover.contains(e.target)) return;
      closeHlPopover();
    }
  }, { passive: true, capture: true });

  // Bidirectional hover sync between .gj-nm and .gj-nt
  function setHotNote(noteId) {
    if (hotNoteId === noteId) return;
    if (hotNoteId) {
      var prevEls = contentRoot.querySelectorAll('[data-gj-note-id="' + cssEsc(hotNoteId) + '"]');
      for (var i = 0; i < prevEls.length; i++) prevEls[i].classList.remove('is-hot');
    }
    hotNoteId = noteId || null;
    if (hotNoteId) {
      var nextEls = contentRoot.querySelectorAll('[data-gj-note-id="' + cssEsc(hotNoteId) + '"]');
      for (var j = 0; j < nextEls.length; j++) nextEls[j].classList.add('is-hot');
    }
  }

  contentRoot.addEventListener('mouseover', function (e) {
    var hit = e.target && e.target.closest ? e.target.closest('.gj-nm[data-gj-note-id], .gj-nt[data-gj-note-id]') : null;
    if (hit && hit.closest && hit.closest('.gj-mode-blank')) {
      setHotNote(null);
      return;
    }
    setHotNote(hit ? hit.dataset.gjNoteId : null);
  });
  contentRoot.addEventListener('mouseleave', function () {
    setHotNote(null);
  });

  // Content Root Interactions
  contentRoot.addEventListener('compositionstart', function () { isComposing = true; });
  contentRoot.addEventListener('compositionend', function () { isComposing = false; });

  document.addEventListener('mouseup', function (e) {
    if (e.target && e.target.closest && e.target.closest('button, input, textarea, .gj-nt, .gj-nt-more, .gj-hl-popover, .gj-pk-popover, .gj-mcq-popover')) return;
    handleContentSelection();
  });
  contentRoot.addEventListener('touchend', function (e) {
    if (e.target && e.target.closest && e.target.closest('button, input, textarea, .gj-nt, .gj-nt-more')) return;
    setTimeout(handleContentSelection, 120);
  });

  contentRoot.addEventListener('input', function (e) {
    var inp = e.target.closest('[data-gj-blank-input]');
    if (!inp) return;
    var bid = inp.dataset.gjBlankInput;
    var info = blankMap.get(bid);
    if (!info) return;
    inp.style.width = blankWidthEm(info.answer, inp.value);
    state.blanks[bid] = { val: inp.value, graded: false, ok: false };
    saveState(true);
  });

  contentRoot.addEventListener('keydown', function (e) {
    var optKeyEl = e.target.closest('[data-gj-mcq-opt]');
    if (optKeyEl && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      optKeyEl.click();
      return;
    }
    var inp = e.target.closest('[data-gj-blank-input]');
    if (!inp) return;
    if (e.key === 'Enter' && !e.isComposing && !isComposing && e.keyCode !== 229) {
      e.preventDefault();
      var bid = inp.dataset.gjBlankInput;
      var info = blankMap.get(bid);
      if (!info) return;
      var val = inp.value;
      if (!val.trim()) {
        // Empty enter reveals answer gently or focuses next
        return;
      }
      var res = gradeBlankValue(info, val);
      state.blanks[bid] = { val: val, graded: true, ok: res.ok, matched: res.matched };
      saveState();
      var unitCard = inp.closest('[data-gj-unit-card]');
      rerenderBlank(bid);
      if (unitCard) {
        var nextInp = unitCard.querySelector('[data-gj-blank-input]');
        if (nextInp) nextInp.focus();
      }
    }
  });

  contentRoot.addEventListener('change', function (e) {
    if (e.target && e.target.id === 'gjToggleDup') {
      showDuplicates = !!e.target.checked;
      renderQuizView();
    }
  });

  contentRoot.addEventListener('click', function (e) {
    // Retry failed section load
    var retryBtn = e.target.closest('[data-gj-retry-section]');
    if (retryBtn) {
      selectSection(retryBtn.dataset.gjRetrySection, true);
      return;
    }

    // Blank Edit Mode controls (调挖空 / 恢复默认 / 取消原空 / 恢复原空 / 删除自定义空)
    var editBlanksBtn = e.target.closest('[data-gj-unit-edit-blanks]');
    if (editBlanksBtn) {
      var editUid = editBlanksBtn.dataset.gjUnitEditBlanks;
      closeAllPopovers();
      if (editingBlankUnits.has(editUid)) {
        editingBlankUnits.delete(editUid);
        rerenderUnitXh(editUid);
        if (overridesDirty) saveBlankOverrides(true);
      } else {
        editingBlankUnits.add(editUid);
        rerenderUnitXh(editUid);
      }
      return;
    }

    var resetOverridesBtn = e.target.closest('[data-gj-unit-reset-overrides]');
    if (resetOverridesBtn) {
      var resetUid = resetOverridesBtn.dataset.gjUnitResetOverrides;
      if (!unitHasBlankOverrides(resetUid)) return;
      if (!confirm('确定恢复本单元的默认挖空设置吗？')) return;
      var origIds = unitOrigBlanksMap.get(resetUid) || [];
      for (var oi = 0; oi < origIds.length; oi++) {
        if (blankOverrides.disabled) delete blankOverrides.disabled[origIds[oi]];
      }
      var slotKeys = unitSlotKeysMap.get(resetUid) || [];
      var removedState = false;
      for (var si = 0; si < slotKeys.length; si++) {
        var sk = slotKeys[si];
        var oldAdded = blankOverrides.added && blankOverrides.added[sk];
        if (Array.isArray(oldAdded)) {
          for (var ai = 0; ai < oldAdded.length; ai++) {
            if (oldAdded[ai] && state.blanks[oldAdded[ai].id]) {
              delete state.blanks[oldAdded[ai].id];
              removedState = true;
            }
          }
          delete blankOverrides.added[sk];
        }
      }
      if (removedState) saveState();
      onBlankOverridesMutated(resetUid, null);
      showToast('已恢复本单元默认挖空');
      return;
    }

    var beDisableBtn = e.target.closest('[data-gj-be-disable]');
    if (beDisableBtn) {
      var disBid = beDisableBtn.dataset.gjBeDisable;
      var origInfoDis = origBlankMap.get(disBid);
      if (origInfoDis) {
        if (!blankOverrides.disabled) blankOverrides.disabled = {};
        blankOverrides.disabled[disBid] = true;
        onBlankOverridesMutated(origInfoDis.unitId, origInfoDis.blockId);
      }
      return;
    }

    var beRestoreBtn = e.target.closest('[data-gj-be-restore]');
    if (beRestoreBtn) {
      var resBid = beRestoreBtn.dataset.gjBeRestore;
      var origInfoRes = origBlankMap.get(resBid);
      if (origInfoRes) {
        if (blankOverrides.disabled) delete blankOverrides.disabled[resBid];
        var addedForSlot = blankOverrides.added && blankOverrides.added[origInfoRes.slotKey];
        if (Array.isArray(addedForSlot) && addedForSlot.length > 0) {
          var keptRes = addedForSlot.filter(function (it) {
            var overlap = it.start < origInfoRes.end && it.end > origInfoRes.start;
            if (overlap && state.blanks[it.id]) delete state.blanks[it.id];
            return !overlap;
          });
          if (keptRes.length > 0) blankOverrides.added[origInfoRes.slotKey] = keptRes;
          else delete blankOverrides.added[origInfoRes.slotKey];
        }
        onBlankOverridesMutated(origInfoRes.unitId, origInfoRes.blockId);
      }
      return;
    }

    var beRemoveBtn = e.target.closest('[data-gj-be-remove]');
    if (beRemoveBtn) {
      var rmParts = beRemoveBtn.dataset.gjBeRemove.split('|');
      var rmSlotKey = rmParts[0];
      var rmCbid = rmParts[1];
      var rmMeta = slotMap.get(rmSlotKey);
      var rmList = blankOverrides.added && blankOverrides.added[rmSlotKey];
      if (rmMeta && Array.isArray(rmList)) {
        var keptRm = rmList.filter(function (it) { return it.id !== rmCbid; });
        if (keptRm.length > 0) blankOverrides.added[rmSlotKey] = keptRm;
        else delete blankOverrides.added[rmSlotKey];
        if (state.blanks[rmCbid]) {
          delete state.blanks[rmCbid];
          saveState();
        }
        onBlankOverridesMutated(rmMeta.unitId, rmMeta.blockId);
      }
      return;
    }

    // Add unit-level journal note (+ 记笔记)
    var addUnitNoteBtn = e.target.closest('[data-gj-unit-add-note]');
    if (addUnitNoteBtn) {
      var noteUid = addUnitNoteBtn.dataset.gjUnitAddNote;
      var noteUnit = unitMap.get(noteUid);
      if (noteUnit) {
        openNotePopover({
          mode: 'unit',
          targetKey: noteUid,
          slotKey: '',
          blockId: null,
          anchorScope: 'unit',
          quote: noteUnit.title || '单元手账笔记',
          hlQuote: '',
          editId: null,
          editableQuote: true,
          color: lastNoteColor,
          content: '',
          rect: addUnitNoteBtn.getBoundingClientRect(),
          startEditing: true,
        });
      }
      return;
    }

    // Expand / collapse long note capsule
    var noteToggleBtn = e.target.closest('[data-gj-note-toggle]');
    if (noteToggleBtn) {
      if (noteToggleBtn.closest('.gj-mode-blank')) return;
      var toggleId = noteToggleBtn.dataset.gjNoteToggle;
      var capsuleEl = noteToggleBtn.previousElementSibling;
      if (expandedNotes.has(toggleId)) {
        expandedNotes.delete(toggleId);
        if (capsuleEl && capsuleEl.classList.contains('gj-nt')) capsuleEl.classList.add('is-long');
        noteToggleBtn.textContent = '展开 ▾';
      } else {
        expandedNotes.add(toggleId);
        if (capsuleEl && capsuleEl.classList.contains('gj-nt')) capsuleEl.classList.remove('is-long');
        noteToggleBtn.textContent = '收起 ▴';
      }
      return;
    }

    // Click .gj-nm or .gj-nt to edit existing inline journal note (checked BEFORE highlight removal!)
    var noteTargetEl = e.target.closest('.gj-nm[data-gj-note-id], .gj-nt[data-gj-note-id]');
    if (noteTargetEl) {
      if (noteTargetEl.closest('.gj-mode-blank')) return;
      if (justFinishedDragSelect) return;
      var selNote = window.getSelection && window.getSelection();
      if (selNote && !selNote.isCollapsed && selNote.toString().trim().length > 0) return;
      e.stopPropagation();
      var nid = noteTargetEl.dataset.gjNoteId;
      var nkey = noteTargetEl.dataset.gjNoteKey;
      var anchorEl = noteTargetEl;
      if (noteTargetEl.classList.contains('gj-nt')) {
        var linkedNm = contentRoot.querySelector('.gj-nm[data-gj-note-id="' + cssEsc(nid) + '"]');
        if (linkedNm) anchorEl = linkedNm;
      }
      openExistingNoteEditor(nkey, nid, anchorEl.getBoundingClientRect());
      return;
    }

    // Remove MCQ personal mark on click (ignore drag-select!)
    var rmMcqMark = e.target.closest('[data-gj-rm-mcq-mark]');
    if (rmMcqMark) {
      if (justFinishedDragSelect) return;
      var selMk = window.getSelection && window.getSelection();
      if (selMk && !selMk.isCollapsed && selMk.toString().trim().length > 0) return;
      e.stopPropagation();
      var rmMkVal = rmMcqMark.dataset.gjRmMcqMark;
      var pipeIdx = rmMkVal.lastIndexOf('|');
      if (pipeIdx === -1) return;
      var rmMkKey = rmMkVal.slice(0, pipeIdx);
      var rmMkIdx = parseInt(rmMkVal.slice(pipeIdx + 1), 10);
      var rmMkList = state.mcqMarks && state.mcqMarks[rmMkKey];
      if (Array.isArray(rmMkList)) {
        var sortedMk = rmMkList.slice().sort(function (a, b) { return a.start - b.start || a.end - b.end; });
        if (rmMkIdx >= 0 && rmMkIdx < sortedMk.length) {
          sortedMk.splice(rmMkIdx, 1);
          if (sortedMk.length === 0) delete state.mcqMarks[rmMkKey];
          else state.mcqMarks[rmMkKey] = sortedMk;
          saveState();
          var mkMcqId = rmMkKey.slice(0, rmMkKey.indexOf(':'));
          if (mkMcqId) rerenderMcq(mkMcqId);
        }
      }
      return;
    }

    // Remove highlight on click
    var rmHl = e.target.closest('[data-gj-rm-hl]');
    if (rmHl) {
      if (justFinishedDragSelect) return;
      var sel = window.getSelection();
      if (sel && !sel.isCollapsed) return;
      var rmVal = rmHl.dataset.gjRmHl || '';
      var pipeIdx = rmVal.lastIndexOf('|');
      if (pipeIdx === -1) return;
      var hlKey = rmVal.slice(0, pipeIdx);
      var idx = parseInt(rmVal.slice(pipeIdx + 1), 10);
      var hlSlotMeta = slotMap.get(hlKey);
      var bid = hlSlotMeta ? hlSlotMeta.blockId : hlKey;
      var hlEntry = blockMap.get(bid);
      if (hlEntry && editingBlankUnits.has(hlEntry.unitId)) return;
      if (Array.isArray(state.hl[hlKey]) && idx >= 0 && idx < state.hl[hlKey].length) {
        state.hl[hlKey].splice(idx, 1);
        if (state.hl[hlKey].length === 0) delete state.hl[hlKey];
        saveState();
        rerenderBlock(bid);
      }
      return;
    }

    // Toggle unit accordion
    var unitToggle = e.target.closest('[data-gj-unit-toggle]');
    if (unitToggle) {
      var uid = unitToggle.dataset.gjUnitToggle;
      if (openUnits.has(uid)) {
        openUnits.delete(uid);
        if (editingBlankUnits.has(uid)) {
          editingBlankUnits.delete(uid);
          if (overridesDirty) saveBlankOverrides(true);
        }
      } else {
        openUnits.add(uid);
        if (uid !== '__orphan__') {
          state.ui.unitId = uid;
          saveState(true);
        }
      }
      renderUnitView();
      return;
    }

    // Blank peek single answer
    var peekBtn = e.target.closest('[data-gj-blank-peek]');
    if (peekBtn) {
      var pBid = peekBtn.dataset.gjBlankPeek;
      state.blanks[pBid] = { revealed: true, graded: false, ok: false };
      saveState();
      rerenderBlank(pBid);
      return;
    }

    // Blank click to re-edit (ignore when drag-selecting for notes/highlights!)
    var reeditEl = e.target.closest('[data-gj-blank-reedit]');
    if (reeditEl) {
      if (justFinishedDragSelect || (hlPopover && hlPopover.classList.contains('show'))) return;
      var selBlank = window.getSelection && window.getSelection();
      if (selBlank && selBlank.toString().trim().length > 0) return;
      var rBid = reeditEl.dataset.gjBlankReedit;
      var prev = state.blanks[rBid];
      var keepVal = (prev && prev.graded && !prev.ok && prev.val) ? prev.val : '';
      if (keepVal) state.blanks[rBid] = { val: keepVal, graded: false, ok: false };
      else delete state.blanks[rBid];
      saveState();
      rerenderBlank(rBid);
      var newInp = contentRoot.querySelector('[data-gj-blank-input="' + cssEsc(rBid) + '"]');
      if (newInp) {
        newInp.focus();
        newInp.select();
      }
      return;
    }

    // Unit-wide blank actions
    var gradeUnitBtn = e.target.closest('[data-gj-unit-grade-blanks]');
    if (gradeUnitBtn) {
      var gUid = gradeUnitBtn.dataset.gjUnitGradeBlanks;
      var gradedCnt = 0;
      blankMap.forEach(function (info) {
        if (info.unitId !== gUid) return;
        var st = state.blanks[info.id];
        if (st && (st.graded || st.revealed)) return;
        var val = st && typeof st.val === 'string' ? st.val : '';
        if (!val.trim()) return;
        var res = gradeBlankValue(info, val);
        state.blanks[info.id] = { val: val, graded: true, ok: res.ok, matched: res.matched };
        gradedCnt++;
      });
      if (gradedCnt === 0) {
        showToast('请先在本单元填空槽中输入答案，或点「全部看答案」');
        return;
      }
      saveState();
      renderUnitView();
      return;
    }

    var revealUnitBtn = e.target.closest('[data-gj-unit-reveal-blanks]');
    if (revealUnitBtn) {
      var rvUid = revealUnitBtn.dataset.gjUnitRevealBlanks;
      blankMap.forEach(function (info) {
        if (info.unitId !== rvUid) return;
        if (state.blanks[info.id] && state.blanks[info.id].graded && state.blanks[info.id].ok) return;
        state.blanks[info.id] = { revealed: true, graded: false, ok: false };
      });
      saveState();
      renderUnitView();
      return;
    }

    var clearUnitBtn = e.target.closest('[data-gj-unit-clear-blanks]');
    if (clearUnitBtn) {
      var clUid = clearUnitBtn.dataset.gjUnitClearBlanks;
      blankMap.forEach(function (info) {
        if (info.unitId === clUid) delete state.blanks[info.id];
      });
      saveState();
      renderUnitView();
      return;
    }

    // Paikeng interactions (✗ 错误 / ✓ 正确 / 查看纠错 / 算我对 / 重做)
    var pkJudgeWrongBtn = e.target.closest('[data-gj-pk-judge-wrong]');
    if (pkJudgeWrongBtn) {
      var pkIdWrong = pkJudgeWrongBtn.dataset.gjPkJudgeWrong;
      var pkMetaWrong = pkMap.get(pkIdWrong);
      if (!pkMetaWrong) return;
      closePkPopover();
      var isCorrWrong = isPkItemCorrect(pkMetaWrong.item);
      state.pk[pkIdWrong] = {
        mode: 'graded',
        status: isCorrWrong ? 'err' : 'ok',
        judged: 'wrong',
      };
      saveState();
      rerenderPk(pkIdWrong);
      return;
    }

    var pkJudgeOkBtn = e.target.closest('[data-gj-pk-judge-ok]');
    if (pkJudgeOkBtn) {
      var pkIdOk = pkJudgeOkBtn.dataset.gjPkJudgeOk;
      var pkMetaOk = pkMap.get(pkIdOk);
      if (!pkMetaOk) return;
      closePkPopover();
      var isCorrOk = isPkItemCorrect(pkMetaOk.item);
      state.pk[pkIdOk] = {
        mode: 'graded',
        status: isCorrOk ? 'ok' : 'bad',
        userJudge: 'ok',
        revealed: false,
      };
      saveState();
      rerenderPk(pkIdOk);
      return;
    }

    var pkRevealBtn = e.target.closest('[data-gj-pk-reveal]');
    if (pkRevealBtn) {
      var pkIdRev = pkRevealBtn.dataset.gjPkReveal;
      closePkPopover();
      var prevPk = state.pk[pkIdRev];
      state.pk[pkIdRev] = Object.assign({}, prevPk || {}, {
        mode: 'graded',
        status: 'bad',
        revealed: true,
      });
      saveState();
      rerenderPk(pkIdRev);
      return;
    }

    var pkForceOkBtn = e.target.closest('[data-gj-pk-force-ok]');
    if (pkForceOkBtn) {
      var pkIdForce = pkForceOkBtn.dataset.gjPkForceOk;
      var prevForce = state.pk[pkIdForce];
      if (prevForce) {
        prevForce.mode = 'graded';
        prevForce.status = 'ok';
        prevForce.forcedOk = true;
        saveState();
        rerenderPk(pkIdForce);
      }
      return;
    }

    var pkResetBtn = e.target.closest('[data-gj-pk-reset]');
    if (pkResetBtn) {
      var pkIdReset = pkResetBtn.dataset.gjPkReset;
      closePkPopover();
      delete state.pk[pkIdReset];
      saveState();
      rerenderPk(pkIdReset);
      return;
    }

    // Jump to block & quote from paikeng span
    var jumpSpanBtn = e.target.closest('[data-gj-jump-block]');
    if (jumpSpanBtn) {
      jumpToBlockQuote(jumpSpanBtn.dataset.gjJumpBlock, jumpSpanBtn.dataset.gjJumpQuote);
      return;
    }

    // Quiz filter chip
    var filterChip = e.target.closest('[data-gj-filter]');
    if (filterChip) {
      quizFilter = filterChip.dataset.gjFilter || 'all';
      renderQuizView();
      return;
    }

    // Statement personal ✓/✗ flag
    var stmtBtn = e.target.closest('[data-gj-stmt-flag]');
    if (stmtBtn) {
      var fKey = stmtBtn.dataset.gjStmtFlag;
      var cur = stmtFlags.get(fKey);
      if (!cur) stmtFlags.set(fKey, 'ok');
      else if (cur === 'ok') stmtFlags.set(fKey, 'err');
      else stmtFlags.delete(fKey);
      var midStmt = fKey.split('|')[0];
      rerenderMcq(midStmt);
      return;
    }

    // Clear all personal marks on an MCQ card
    var clearMcqMarksBtn = e.target.closest('[data-gj-mcq-clear-marks]');
    if (clearMcqMarksBtn) {
      var cmMid = clearMcqMarksBtn.dataset.gjMcqClearMarks;
      if (cmMid && state.mcqMarks) {
        var cmPrefix = cmMid + ':';
        Object.keys(state.mcqMarks).forEach(function (k) {
          if (k.indexOf(cmPrefix) === 0) delete state.mcqMarks[k];
        });
        saveState();
        rerenderMcq(cmMid);
      }
      return;
    }

    // MCQ option click (ignore if user was drag-selecting text for personal annotation!)
    var optBtn = e.target.closest('[data-gj-mcq-opt]');
    if (optBtn) {
      if (justFinishedDragSelect) return;
      var selOpt = window.getSelection && window.getSelection();
      if (selOpt && selOpt.toString().trim().length > 0) return;
      var op = optBtn.dataset.gjMcqOpt.split('|');
      var mid = op[0];
      var key = op[1];
      var q = mcqMap.get(mid);
      if (!q || state.mcqs[mid]) return;

      if (q.qType === '多选') {
        var set = multiDrafts.get(mid);
        if (!set) {
          set = new Set();
          multiDrafts.set(mid, set);
        }
        if (set.has(key)) set.delete(key);
        else set.add(key);
        rerenderMcq(mid);
      } else {
        var expectedSingle = normMcqAnswer(q.answer);
        var okSingle = normMcqAnswer(key) === expectedSingle;
        state.mcqs[mid] = { ok: okSingle, picked: key, t: Date.now() };
        mcqPeekExp.delete(mid);
        saveState();
        rerenderMcq(mid);
      }
      return;
    }

    // Multi-choice submit
    var submitMultiBtn = e.target.closest('[data-gj-mcq-submit]');
    if (submitMultiBtn) {
      var mMid = submitMultiBtn.dataset.gjMcqSubmit;
      var mQ = mcqMap.get(mMid);
      if (!mQ || state.mcqs[mMid]) return;
      var draft = multiDrafts.get(mMid);
      if (!draft || draft.size < 2) return;
      var pickedMulti = Array.from(draft).sort().join('');
      var expectedMulti = normMcqAnswer(mQ.answer);
      var okMulti = pickedMulti === expectedMulti;
      state.mcqs[mMid] = { ok: okMulti, picked: pickedMulti, t: Date.now() };
      multiDrafts.delete(mMid);
      mcqPeekExp.delete(mMid);
      saveState();
      rerenderMcq(mMid);
      return;
    }

    // MCQ peek explanation
    var peekExpBtn = e.target.closest('[data-gj-mcq-peek]');
    if (peekExpBtn) {
      var pMid = peekExpBtn.dataset.gjMcqPeek;
      if (mcqPeekExp.has(pMid)) mcqPeekExp.delete(pMid);
      else mcqPeekExp.add(pMid);
      rerenderMcq(pMid);
      return;
    }

    // MCQ redo
    var resetMcqBtn = e.target.closest('[data-gj-mcq-reset]');
    if (resetMcqBtn) {
      var rMid = resetMcqBtn.dataset.gjMcqReset;
      delete state.mcqs[rMid];
      multiDrafts.delete(rMid);
      mcqPeekExp.delete(rMid);
      saveState();
      rerenderMcq(rMid);
      return;
    }
  });

  // Scroll-to-top FAB
  if (fabTop) {
    fabTop.addEventListener('click', function () {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    window.addEventListener('scroll', function () {
      fabTop.classList.toggle('show', window.scrollY > 420);
    }, { passive: true });
  }

  // ===== Auth Integration & Cloud State Hydration =====
  // Flush pending sync before ZZAuth's logout button triggers /api/logout
  if (authArea) {
    authArea.addEventListener('click', function (e) {
      if (e.target.closest('#btnLogout')) {
        flushCloudSync(true);
        flushBlankOverridesSync(true);
      }
    }, true);
  }

  async function syncBlankOverridesAfterAuth(user, preloadedServerOverrides) {
    var seq = authSeq;
    var server = preloadedServerOverrides !== undefined
      ? preloadedServerOverrides : await fetchBlankOverridesFromServer();
    if (seq !== authSeq) return;
    var local = loadOverridesLocalCache();
    blankOverrides = local;
    overridesReady = !!server;
    overridesSyncStatus = 'local';
    if (server) {
      var pending = false;
      var base = emptyBlankOverrides();
      try {
        pending = !!localStorage.getItem(BLANK_OVERRIDES_PENDING_KEY);
        base = normalizeBlankOverridesObj(JSON.parse(localStorage.getItem(BLANK_BASE_KEY)));
      } catch (e) {}
      blankOverrides = pending ? reconcileOverrides(server, local, base) : server;
      try { localStorage.setItem(BLANK_BASE_KEY, JSON.stringify(server)); } catch (e) {}
      saveOverridesLocalCache(blankOverrides);
      if (JSON.stringify(blankOverrides) !== JSON.stringify(server)) {
        if (user) saveBlankOverrides(true);
      } else {
        try { localStorage.removeItem(BLANK_OVERRIDES_PENDING_KEY); } catch (e) {}
        if (user) overridesSyncStatus = 'ok';
      }
    }
    rebuildActiveBlanks();
  }

  async function hydrateUserState(user, skipSectionSwitch, preloadedServerOverrides) {
    var seq = ++authSeq;
    overridesReady = overridesDirty = overridesSaving = false;
    clearTimeout(overridesSaveTimer);
    currentUser = user;
    cloudReady = false;
    multiDrafts.clear();
    mcqPeekExp.clear();
    stmtFlags.clear();
    editingBlankUnits.clear();
    closeAllPopovers();
    syncDirty = false;
    clearTimeout(syncTimer);

    if (!user) {
      state = loadLocalState(GUEST_KEY);
      activeView = state.ui.view === 'quiz' ? 'quiz' : 'unit';
      await syncBlankOverridesAfterAuth(null, preloadedServerOverrides);
      if (seq !== authSeq) return;
      updateGlobalStats();
      await selectSection(state.ui.section, false);
      return;
    }

    var guestState = loadLocalState(GUEST_KEY);
    var localUserState = loadLocalState(getActiveStorageKey(), true);
    var serverState = null;

    var statePromise = window.ZZApi ? window.ZZApi.getModuleState(MODULE_ID) : Promise.resolve(null);
    var ovPromise = preloadedServerOverrides !== undefined
      ? Promise.resolve(preloadedServerOverrides)
      : fetchBlankOverridesFromServer();

    var fetched = await Promise.all([statePromise, ovPromise]);
    if (seq !== authSeq) return;

    var res = fetched[0];
    var serverOv = fetched[1];
    if (res && res.ok && res.data && res.data.state && typeof res.data.state === 'object') {
      serverState = res.data.state;
    }

    await syncBlankOverridesAfterAuth(user, serverOv);
    if (seq !== authSeq) return;

    var baseUserState = serverState || localUserState;
    // Recover unsent local records without replacing conflicting account keys.
    var recovered = false;
    if (serverState && localUserState) {
      try {
        if (localStorage.getItem(getActiveStorageKey() + '_pending')) {
          var recovery = mergeGuestIntoUser(serverState, localUserState);
          baseUserState = recovery.merged;
          recovered = recovery.changed;
        }
      } catch (e) {}
    }
    var mergeRes = hasProgressEntries(guestState)
      ? mergeGuestIntoUser(baseUserState, guestState)
      : { merged: normalizeState(baseUserState), changed: false };

    cloudReady = !!serverState;
    state = mergeRes.merged;
    // Navigation is saved locally without a cloud write on every tab switch.
    if (localUserState) state.ui = localUserState.ui;
    activeView = state.ui.view === 'quiz' ? 'quiz' : 'unit';

    var shouldSync = recovered || mergeRes.changed;
    saveState(!shouldSync);
    if (cloudReady && hasProgressEntries(guestState)) {
      try {
        if (localStorage.getItem(getActiveStorageKey()) === JSON.stringify(state)) {
          localStorage.removeItem(GUEST_KEY);
        }
      } catch (e) {}
    }
    setSyncDot(!cloudReady ? 'err' : (shouldSync ? 'syncing' : 'ok'));
    if (!cloudReady) showToast('云端进度读取失败，本次仅保存在本机，请联网后刷新', 4000);

    if (!skipSectionSwitch && manifest && state.ui.section && state.ui.section !== activeSectionId) {
      await selectSection(state.ui.section, false);
    } else {
      updateGlobalStats();
      if (!skipSectionSwitch) renderMain();
    }
  }

  // ===== Boot =====
  async function boot() {
    if (!authUI && window.ZZAuth && authArea && authModal) {
      authUI = window.ZZAuth.mountAuthUI({
        authArea: authArea,
        modal: authModal,
        onAuthChange: function (user) {
          hydrateUserState(user, false);
        },
      });
    }

    // Fetch manifest + check session + blank-overrides in parallel
    var manifestPromise = fetch(MANIFEST_URL, { credentials: 'same-origin' })
      .then(function (r) {
        if (!r.ok) throw new Error('清单加载失败（HTTP ' + r.status + '）');
        return r.json();
      });
    var mePromise = window.ZZAuth ? window.ZZAuth.me().catch(function () { return { user: null }; }) : Promise.resolve({ user: null });
    var overridesPromise = fetchBlankOverridesFromServer().catch(function () { return null; });

    try {
      var results = await Promise.all([manifestPromise, mePromise, overridesPromise]);
      manifest = results[0];
      var meRes = results[1];
      var initialServerOv = results[2];

      if (!manifest || !Array.isArray(manifest.sections) || manifest.sections.length === 0) {
        throw new Error('manifest.json 缺少有效的 sections 列表');
      }

      if (meRes && meRes.user) {
        if (authUI) authUI.setUser(meRes.user);
        await hydrateUserState(meRes.user, true, initialServerOv);
      } else {
        await syncBlankOverridesAfterAuth(null, initialServerOv);
        updateGlobalStats();
      }

      // Resolve initial section: query param > state.ui.section > first section
      var params = new URLSearchParams(location.search);
      var qSec = params.get('section');
      var initialSec = manifest.sections[0].id;
      if (qSec && manifest.sections.some(function (s) { return s.id === qSec; })) {
        initialSec = qSec;
      } else if (state.ui.section && manifest.sections.some(function (s) { return s.id === state.ui.section; })) {
        initialSec = state.ui.section;
      }

      activeView = state.ui.view === 'quiz' ? 'quiz' : 'unit';
      renderTabs();
      updateViewButtons();
      await selectSection(initialSec, false);
    } catch (err) {
      contentRoot.innerHTML =
        '<div class="gj-state-card is-error" role="alert">' +
          '<div class="gj-state-title">公共基础知识模块初始化失败</div>' +
          '<div class="gj-state-desc">' + esc(err && err.message ? err.message : '无法加载板块清单') + '</div>' +
          '<button class="gj-retry-btn" type="button" id="gjRetryBoot">重新加载</button>' +
        '</div>';
      var rb = document.getElementById('gjRetryBoot');
      if (rb) rb.addEventListener('click', function () { boot(); });
    }
  }

  boot();
})();
