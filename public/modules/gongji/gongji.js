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
  var globalEditBtn = document.getElementById('gjGlobalEditBtn');
  var drawToggleBtn = document.getElementById('gjDrawToggleBtn');
  var drawToolbarEl = document.getElementById('gjDrawToolbar');
  var drawUndoBtn = document.getElementById('gjDrawUndoBtn');
  var drawClearUnitBtn = document.getElementById('gjDrawClearUnitBtn');
  var drawDoneBtn = document.getElementById('gjDrawDoneBtn');
  var viewSwitchEl = document.getElementById('gjViewSwitch');
  var sectionBarEl = document.getElementById('gjSectionBar');
  var contentRoot = document.getElementById('gjContentRoot');
  var searchInput = document.getElementById('gjSearchInput');
  var searchClear = document.getElementById('gjSearchClear');
  var searchBox = searchInput && searchInput.closest ? searchInput.closest('.gj-search-box') : null;
  var searchDropdown = document.getElementById('gjSearchDropdown');
  if (!searchDropdown && document.body) {
    searchDropdown = document.createElement('div');
    searchDropdown.id = 'gjSearchDropdown';
    searchDropdown.className = 'gj-search-dropdown';
    searchDropdown.setAttribute('role', 'listbox');
    searchDropdown.setAttribute('aria-label', '全局搜索结果');
    document.body.appendChild(searchDropdown);
  }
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
  var globalEditMode = false;         // global 调挖空 & 文字编辑 toggle
  var drawMode = false;               // global 画笔涂鸦 & 橡皮擦 toggle
  var drawTool = 'pen';               // 'pen' | 'eraser'
  var drawColorId = 'red';            // 'red' | 'blue' | 'green' | 'amber'
  var drawWidthId = 'medium';         // 'thin' | 'medium' | 'thick'
  var lastDrawnUnitId = '';
  var drawUndoStack = [];             // [{ type, unitId, ... }]
  var drawClearConfirmArmed = false;
  var drawClearConfirmTimer = null;
  var drawSession = null;
  var drawResizeObserver = null;
  var drawObservedBodies = new Set();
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
  var editingTextSlots = new Set();   // slotKeys currently in inline text edit mode
  var editingTipBlocks = new Set();   // blockIds currently in private tip edit mode
  var multiDrafts = new Map();        // mcqId -> Set<string>
  var mcqPeekExp = new Set();         // mcqId -> user clicked "看解析" before answering
  var stmtFlags = new Map();          // `${mcqId}|${idx}` -> 'ok' | 'err'
  var quizFilter = 'all';             // 'all' | 'todo' | 'wrong' | 'multi'
  var showDuplicates = false;
  var searchQuery = '';
  var allSectionsLoading = false;
  var allSectionsLoaded = false;
  var allSectionsPromise = null;
  var sectionSearchDocs = new Map();  // sectionId -> Array<SearchDoc>
  var globalUnitMeta = new Map();     // unitId -> { sectionId, sectionTitle, sectionOrder, unitId, unitTitle }
  var globalBlockMeta = new Map();    // blockId -> { sectionId, sectionTitle, sectionOrder, unitId, unitTitle }
  var searchCategory = 'all';         // 'all' | 'mcq' | 'knowledge' | 'paikeng'
  var searchResults = [];
  var searchFilteredResults = [];
  var searchActiveIdx = 0;
  var searchDropdownOpen = false;
  var searchComposing = false;
  var searchDebounceTimer = null;
  var pendingAutoJumpQuery = '';
  var lastAutoJumpedKey = '';
  var jumpSeq = 0;
  var lastJumpFlashEl = null;
  var jumpFlashTimer = null;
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
      tipEdits: {},
      textEdits: {},
      drawings: {},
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
    var tipEditsClean = {};
    if (raw.tipEdits && typeof raw.tipEdits === 'object' && !Array.isArray(raw.tipEdits)) {
      Object.keys(raw.tipEdits).forEach(function (bid) {
        if (typeof bid !== 'string' || !bid.trim()) return;
        var item = raw.tipEdits[bid];
        if (!item || typeof item !== 'object') return;
        var title = typeof item.title === 'string' ? item.title.slice(0, 200) : '';
        var text = typeof item.text === 'string' ? item.text.slice(0, 4000) : '';
        if (!title.trim() && !text.trim()) return;
        var updatedAt = typeof item.updatedAt === 'number' && isFinite(item.updatedAt) ? item.updatedAt : 0;
        tipEditsClean[bid] = { title: title, text: text, updatedAt: updatedAt };
      });
    }
    var textEditsClean = {};
    if (raw.textEdits && typeof raw.textEdits === 'object' && !Array.isArray(raw.textEdits)) {
      Object.keys(raw.textEdits).forEach(function (sk) {
        if (typeof sk !== 'string' || !sk.trim() || sk.length > 160) return;
        var item = raw.textEdits[sk];
        var txt = typeof item === 'string' ? item : (item && typeof item.text === 'string' ? item.text : null);
        if (txt == null || !txt.trim()) return;
        var updatedAt = item && typeof item.updatedAt === 'number' && isFinite(item.updatedAt) ? item.updatedAt : 0;
        textEditsClean[sk] = { text: txt.slice(0, 8000), updatedAt: updatedAt };
      });
    }
    var drawingsClean = {};
    if (raw.drawings && typeof raw.drawings === 'object' && !Array.isArray(raw.drawings)) {
      Object.keys(raw.drawings).forEach(function (uid) {
        if (typeof uid !== 'string' || !uid.trim() || uid.length > 120) return;
        var arr = raw.drawings[uid];
        if (!Array.isArray(arr)) return;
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
        if (cleanList.length > 0) drawingsClean[uid] = cleanList;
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
      tipEdits: tipEditsClean,
      textEdits: textEditsClean,
      drawings: drawingsClean,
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
      Object.keys(st.mcqMarks || {}).length > 0 ||
      Object.keys(st.tipEdits || {}).length > 0 ||
      Object.keys(st.textEdits || {}).length > 0 ||
      Object.keys(st.drawings || {}).length > 0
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

    Object.keys(guestSt.tipEdits).forEach(function (bid) {
      var gTip = guestSt.tipEdits[bid];
      if (!gTip) return;
      var uTip = merged.tipEdits[bid];
      if (!uTip || (gTip.updatedAt || 0) > (uTip.updatedAt || 0)) {
        merged.tipEdits[bid] = Object.assign({}, gTip);
        changed = true;
      }
    });

    Object.keys(guestSt.textEdits).forEach(function (sk) {
      var gTxt = guestSt.textEdits[sk];
      if (!gTxt) return;
      var uTxt = merged.textEdits[sk];
      if (!uTxt || (gTxt.updatedAt || 0) > (uTxt.updatedAt || 0)) {
        merged.textEdits[sk] = Object.assign({}, gTxt);
        changed = true;
      }
    });

    Object.keys(guestSt.drawings).forEach(function (uid) {
      var gStrokes = guestSt.drawings[uid];
      if (!Array.isArray(gStrokes) || gStrokes.length === 0) return;
      var uStrokes = Array.isArray(merged.drawings[uid]) ? merged.drawings[uid].slice() : [];
      var seen = new Set(uStrokes.map(function (st) { return st.id; }));
      var addedAny = false;
      for (var di = 0; di < gStrokes.length && uStrokes.length < 400; di++) {
        var gs = gStrokes[di];
        if (!gs || seen.has(gs.id)) continue;
        seen.add(gs.id);
        uStrokes.push({
          id: gs.id,
          color: gs.color,
          width: gs.width,
          alpha: gs.alpha,
          pts: gs.pts.map(function (p) { return [p[0], p[1]]; }),
          t: gs.t || 0,
        });
        addedAny = true;
      }
      if (addedAny) {
        merged.drawings[uid] = uStrokes;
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
  function parseBoldMarkup(raw) {
    var src = String(raw == null ? '' : raw).replace(/\r\n?/g, '\n');
    if (src.indexOf('**') === -1) {
      return { plainText: src, boldRanges: [], indexMap: null };
    }
    var re = /\*\*((?:(?!\*\*)[^\n])+?)\*\*/g;
    var out = [];
    var boldRanges = [];
    var indexMap = new Array(src.length + 1);
    var last = 0;
    var pos = 0;
    var m;

    while ((m = re.exec(src)) !== null) {
      for (var i = last; i < m.index; i++) {
        indexMap[i] = pos;
        pos++;
      }
      if (m.index > last) out.push(src.slice(last, m.index));
      indexMap[m.index] = pos;
      indexMap[m.index + 1] = pos;
      var inner = m[1];
      var bStart = pos;
      var innerStart = m.index + 2;
      for (var j = 0; j < inner.length; j++) {
        indexMap[innerStart + j] = pos;
        pos++;
      }
      out.push(inner);
      var bEnd = pos;
      if (bEnd > bStart) boldRanges.push({ start: bStart, end: bEnd });
      indexMap[innerStart + inner.length] = pos;
      indexMap[innerStart + inner.length + 1] = pos;
      last = re.lastIndex;
    }

    for (var k = last; k < src.length; k++) {
      indexMap[k] = pos;
      pos++;
    }
    indexMap[src.length] = pos;
    if (last < src.length) out.push(src.slice(last));
    return { plainText: out.join(''), boldRanges: boldRanges, indexMap: indexMap };
  }

  function parseSlotText(text, blanksArr, cursorRef, blockId, slotKey, unitId) {
    var src = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
    var origBlanks = [];
    var rawParts = [];
    var re = /\{\{([^{}]+)\}\}/g;
    var last = 0;
    var pos = 0;
    var m;

    while ((m = re.exec(src)) !== null) {
      if (m.index > last) {
        var seg = src.slice(last, m.index);
        rawParts.push(seg);
        pos += seg.length;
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
      rawParts.push(inner);
      pos += inner.length;
      last = re.lastIndex;
    }

    if (last < src.length) {
      rawParts.push(src.slice(last));
    }

    var rawWithBold = rawParts.join('');
    var boldParsed = parseBoldMarkup(rawWithBold);
    if (boldParsed.indexMap) {
      for (var bi = 0; bi < origBlanks.length; bi++) {
        origBlanks[bi].start = boldParsed.indexMap[origBlanks[bi].start];
        origBlanks[bi].end = boldParsed.indexMap[origBlanks[bi].end];
      }
    }

    return {
      plainText: boldParsed.plainText,
      origMarkupText: rawWithBold,
      boldRanges: boldParsed.boldRanges,
      origBlanks: origBlanks,
    };
  }

  function getSlotEditedText(slotKey) {
    if (!state || !state.textEdits || !Object.prototype.hasOwnProperty.call(state.textEdits, slotKey)) return null;
    var entry = state.textEdits[slotKey];
    if (typeof entry === 'string') return entry;
    if (entry && typeof entry.text === 'string') return entry.text;
    return null;
  }

  function syncSlotPlainText(slotKey) {
    var meta = slotMap.get(slotKey);
    if (!meta) return;
    var edited = getSlotEditedText(slotKey);
    if (edited !== null) {
      var parsedEdited = parseBoldMarkup(edited);
      meta.plainText = parsedEdited.plainText;
      meta.boldRanges = parsedEdited.boldRanges;
    } else {
      meta.plainText = meta.origPlainText;
      meta.boldRanges = Array.isArray(meta.origBoldRanges) ? meta.origBoldRanges : [];
    }
  }

  function syncBlockRestoredText(blockId) {
    var entry = blockMap.get(blockId);
    if (!entry || !entry.parsed) return;
    if (entry.parsed.type === 'para' || entry.parsed.type === 'heading') {
      var m = slotMap.get(entry.parsed.slotKey);
      entry.parsed.restoredText = m ? m.plainText : '';
    } else if (entry.parsed.type === 'table') {
      var parts = [];
      var offset = 0;
      entry.parsed.rows.forEach(function (row) {
        row.cellSlotKeys.forEach(function (ck) {
          var cm = slotMap.get(ck);
          if (!cm) return;
          cm.blockOffset = offset;
          parts.push(cm.plainText);
          parts.push('\n');
          offset += cm.plainText.length + 1;
        });
      });
      entry.parsed.restoredText = parts.join('');
    }
  }

  function syncAllSlotPlainTexts() {
    slotMap.forEach(function (_, slotKey) {
      syncSlotPlainText(slotKey);
    });
    blockMap.forEach(function (_, blockId) {
      syncBlockRestoredText(blockId);
    });
  }

  function registerSlot(slotMeta) {
    slotMeta.origPlainText = String(slotMeta.plainText || '');
    slotMeta.origMarkupText = typeof slotMeta.origMarkupText === 'string' ? slotMeta.origMarkupText : slotMeta.origPlainText;
    slotMeta.origBoldRanges = Array.isArray(slotMeta.boldRanges) ? slotMeta.boldRanges : [];
    var edited = getSlotEditedText(slotMeta.slotKey);
    if (edited !== null) {
      var parsedEdited = parseBoldMarkup(edited);
      slotMeta.plainText = parsedEdited.plainText;
      slotMeta.boldRanges = parsedEdited.boldRanges;
    } else {
      slotMeta.plainText = slotMeta.origPlainText;
      slotMeta.boldRanges = slotMeta.origBoldRanges;
    }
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

  // These slots support annotations without joining the unit's blank editor.
  function registerAnnotationSlot(blockId, unitId, suffix, text) {
    var key = blockId + ':' + suffix;
    var origRaw = String(text || '').replace(/\r\n?/g, '\n');
    var parsedOrig = parseBoldMarkup(origRaw);
    var edited = getSlotEditedText(key);
    var parsedEdited = edited !== null ? parseBoldMarkup(edited) : null;
    slotMap.set(key, {
      slotKey: key, blockId: blockId, unitId: unitId,
      origMarkupText: origRaw,
      origPlainText: parsedOrig.plainText,
      origBoldRanges: parsedOrig.boldRanges,
      plainText: parsedEdited ? parsedEdited.plainText : parsedOrig.plainText,
      boldRanges: parsedEdited ? parsedEdited.boldRanges : parsedOrig.boldRanges,
      origBlanks: [], annotationOnly: true,
    });
    return key;
  }

  function parseBlock(block, unitId) {
    var cursorRef = { idx: 0 };

    if (block.type === 'heading') {
      var hSlotKey = registerAnnotationSlot(block.id, unitId, 'heading', block.text);
      var hMeta = slotMap.get(hSlotKey);
      var lvl = Number(block.level);
      if (!Number.isInteger(lvl) || lvl < 1 || lvl > 4) lvl = 3;
      return {
        type: 'heading',
        level: lvl,
        slotKey: hSlotKey,
        restoredText: hMeta ? hMeta.plainText : String(block.text || ''),
      };
    }

    if (block.type === 'para') {
      var slotKey = block.id;
      var parsedSlot = parseSlotText(block.text, block.blanks, cursorRef, block.id, slotKey, unitId);
      registerSlot({
        slotKey: slotKey,
        blockId: block.id,
        unitId: unitId,
        blockOffset: 0,
        plainText: parsedSlot.plainText,
        origMarkupText: parsedSlot.origMarkupText,
        boldRanges: parsedSlot.boldRanges,
        origBlanks: parsedSlot.origBlanks,
      });
      var pMeta = slotMap.get(slotKey);
      return { type: 'para', slotKey: slotKey, restoredText: pMeta ? pMeta.plainText : parsedSlot.plainText };
    }

    if (block.type === 'table') {
      var titleKey = block.caption ? registerAnnotationSlot(block.id, unitId, 'title', block.caption) : '';
      var headerKeys = (Array.isArray(block.columns) ? block.columns : []).map(function (label, col) {
        return registerAnnotationSlot(block.id, unitId, 'h:' + col, label);
      });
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
            origMarkupText: parsedCell.origMarkupText,
            boldRanges: parsedCell.boldRanges,
            origBlanks: parsedCell.origBlanks,
          });
          var cMeta = slotMap.get(cellSlotKey);
          var cPlain = cMeta ? cMeta.plainText : parsedCell.plainText;
          restoredParts.push(cPlain);
          restoredParts.push('\n');
          blockOffset += cPlain.length + 1;
          return cellSlotKey;
        });
        return { id: rowId, cellSlotKeys: cellSlotKeys };
      });
      return { type: 'table', titleKey: titleKey, headerKeys: headerKeys, rows: rowsParsed, restoredText: restoredParts.join('') };
    }

    return { type: block.type || 'tip', restoredText: String(block.text || '') };
  }

  function isOrigBlankDisabled(id) {
    return !!(blankOverrides.disabled && blankOverrides.disabled[id]);
  }

  function resolveBlankRangeInText(plainText, targetText, prefStart, prefEnd, occupied) {
    var plain = String(plainText || '');
    var target = String(targetText || '');
    if (!plain || !target) return null;
    function overlapsAny(s, e) {
      if (!Array.isArray(occupied)) return false;
      for (var i = 0; i < occupied.length; i++) {
        if (occupied[i].start < e && occupied[i].end > s) return true;
      }
      return false;
    }
    if (
      Number.isInteger(prefStart) &&
      Number.isInteger(prefEnd) &&
      prefStart >= 0 &&
      prefEnd <= plain.length &&
      prefEnd - prefStart === target.length &&
      plain.slice(prefStart, prefEnd) === target &&
      !overlapsAny(prefStart, prefEnd)
    ) {
      return { start: prefStart, end: prefEnd };
    }
    var bestPos = -1;
    var bestDist = Infinity;
    var from = 0;
    var anchor = Number.isInteger(prefStart) && prefStart >= 0 ? prefStart : 0;
    while (from <= plain.length - target.length) {
      var pos = plain.indexOf(target, from);
      if (pos === -1) break;
      var endPos = pos + target.length;
      if (!overlapsAny(pos, endPos)) {
        var dist = Math.abs(pos - anchor);
        if (dist < bestDist) {
          bestDist = dist;
          bestPos = pos;
        }
      }
      from = pos + 1;
    }
    if (bestPos === -1) return null;
    return { start: bestPos, end: bestPos + target.length };
  }

  function getSlotActiveBlanks(slotKey) {
    var meta = slotMap.get(slotKey);
    if (!meta || meta.annotationOnly) return [];
    var plain = meta.plainText || '';
    var activeOrig = [];
    for (var i = 0; i < meta.origBlanks.length; i++) {
      var ob = meta.origBlanks[i];
      if (!isOrigBlankDisabled(ob.id)) {
        var oRange = resolveBlankRangeInText(plain, ob.rawText || ob.answer, ob.start, ob.end, activeOrig);
        if (!oRange) continue;
        activeOrig.push({
          id: ob.id,
          start: oRange.start,
          end: oRange.end,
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
      var occupied = activeOrig.concat(activeCustom);
      var cStart = -1;
      var cEnd = -1;
      if (item.answer) {
        var cRange = resolveBlankRangeInText(plain, item.answer, item.start, item.end, occupied);
        if (!cRange) continue;
        cStart = cRange.start;
        cEnd = cRange.end;
      } else {
        if (item.start < 0 || item.end <= item.start || item.end > plain.length) continue;
        if (occupied.some(function (occ) { return occ.start < item.end && occ.end > item.start; })) continue;
        cStart = item.start;
        cEnd = item.end;
      }
      activeCustom.push({
        id: item.id,
        start: cStart,
        end: cEnd,
        answer: plain.slice(cStart, cEnd),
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
        if (!meta.annotationOnly && entry && entry.parsed && entry.parsed.restoredText) {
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

  // Resolve each note once per render. Keep its storage key for edits/deletes.
  function groupBlockNotes(blockId, keys) {
    var groups = new Map();
    var seen = new Set();
    function resolveSlot(key, quote) {
      if (!quote) return '';
      if (/^h:\d+$/.test(key)) key = blockId + ':' + key;
      // A valid explicit selection wins even when several cells repeat the quote.
      if (keys.includes(key) && slotMap.get(key).plainText.includes(quote)) return key;
      var partial = '';
      for (var i = 0; i < keys.length; i++) {
        var plain = slotMap.get(keys[i]).plainText;
        if (plain === quote) return keys[i];
        if (!partial && plain.includes(quote)) partial = keys[i];
      }
      return partial;
    }
    [blockId].concat(keys).forEach(function (noteKey) {
      var notes = state.notes && state.notes[noteKey];
      if (!Array.isArray(notes)) return;
      notes.forEach(function (note) {
        if (!note || !note.id || seen.has(note.id)) return;
        seen.add(note.id);
        var key = resolveSlot(note.slotKey || noteKey, (note.anchorText || note.quote || '').trim());
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push({ noteKey: noteKey, note: note });
      });
    });
    return groups;
  }

  function collectSlotNoteEntries(blockId, slotKey, groupedNotes) {
    var meta = slotMap.get(slotKey);
    if (!state.notes) return [];
    var rawPairs = groupedNotes ? (groupedNotes.get(slotKey) || []) : (state.notes[blockId] || []).map(function (note) {
      return { noteKey: blockId, note: note };
    });

    var out = [];
    var plain = meta ? meta.plainText : '';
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
        inMultiSlotBlock: !!groupedNotes && !!slotKey,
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
    var isLong = isLongNoteText(text) || (noteEntry.inMultiSlotBlock && text.length > 16);
    var isExpanded = isLong && expandedNotes.has(noteEntry.id);
    var cls = 'gj-nt' + (isLong && !isExpanded ? ' is-long' : '') + (isStack ? ' is-stack' : '');
    if (hotNoteId && hotNoteId === noteEntry.id) cls += ' is-hot';
    var attrs = ' data-c="' + esc(color) + '" data-gj-note-id="' + esc(noteEntry.id) + '" data-gj-note-key="' + esc(noteEntry.noteKey) + '" data-gj-ignore-offset="1"';
    var prefix = (showQuotePrefix && noteEntry.anchorText)
      ? '<span class="gj-nt-tag">' + esc(noteEntry.anchorText) + '</span>'
      : '';
    var html = '<span class="' + cls + '"' + attrs + '>' + prefix + (noteEntry.inMultiSlotBlock ? esc(text).replace(/\r?\n/g, '<br>') : esc(text)) + '</span>';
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

  // Safely slice a single text token against slot-local highlight, flash, inline note marks & bold ranges without overlapping tags
  function renderTextTokenWithSpans(token, slotKey, spans, anchoredNotes, emittedSet, boldRanges) {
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
    var relevantBold = [];
    if (boldRanges && boldRanges.length > 0) {
      for (var b = 0; b < boldRanges.length; b++) {
        var br = boldRanges[b];
        if (br.end > slotStart && br.start < slotEnd) {
          relevantBold.push(br);
        }
      }
    }
    if (relevantSpans.length === 0 && relevantNotes.length === 0 && relevantBold.length === 0) return esc(token.text);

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
    for (var bi = 0; bi < relevantBold.length; bi++) {
      var bs = Math.max(slotStart, relevantBold[bi].start);
      var be = Math.min(slotEnd, relevantBold[bi].end);
      if (pts.indexOf(bs) === -1) pts.push(bs);
      if (pts.indexOf(be) === -1) pts.push(be);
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

      var isBold = false;
      for (var bj = 0; bj < relevantBold.length; bj++) {
        if (relevantBold[bj].start <= segS && relevantBold[bj].end >= segE) {
          isBold = true;
          break;
        }
      }

      var inner = esc(slice);
      if (isBold) {
        inner = '<strong class="gj-term-bold">' + inner + '</strong>';
      }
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

  function getSlotLineRanges(plainText) {
    var txt = String(plainText || '');
    if (txt.indexOf('\n') === -1) return null;
    var ranges = [];
    var start = 0;
    var idx = txt.indexOf('\n', start);
    while (idx !== -1) {
      ranges.push({ start: start, end: idx });
      start = idx + 1;
      idx = txt.indexOf('\n', start);
    }
    ranges.push({ start: start, end: txt.length });
    return ranges;
  }

  function renderSlotNormalRangeHtml(plainText, rangeStart, rangeEnd, active, slotKey, spans, anchoredNotes, emittedSet, boldRanges) {
    var html = '';
    var pos = rangeStart;
    for (var i = 0; i < active.length; i++) {
      var ab = active[i];
      if (ab.end <= rangeStart || ab.start >= rangeEnd) continue;
      var abStart = Math.max(rangeStart, ab.start);
      var abEnd = Math.min(rangeEnd, ab.end);
      if (abStart > pos) {
        var gapTok = {
          type: 'text',
          text: plainText.slice(pos, abStart),
          start: pos,
          end: abStart,
        };
        html += renderTextTokenWithSpans(gapTok, slotKey, spans, anchoredNotes, emittedSet, boldRanges);
      }
      var flashed = false;
      for (var j = 0; j < spans.length; j++) {
        if (spans[j].isFlash && spans[j].end > abStart && spans[j].start < abEnd) {
          flashed = true;
          break;
        }
      }
      html += renderBlankHtml(ab, flashed);
      html += emitCapsulesEndingInRange(anchoredNotes, abStart, abEnd, emittedSet);
      pos = abEnd;
    }
    if (pos < rangeEnd) {
      var tailTok = {
        type: 'text',
        text: plainText.slice(pos, rangeEnd),
        start: pos,
        end: rangeEnd,
      };
      html += renderTextTokenWithSpans(tailTok, slotKey, spans, anchoredNotes, emittedSet, boldRanges);
    }
    html += emitCapsulesEndingInRange(anchoredNotes, rangeEnd, rangeEnd + 1, emittedSet);
    return html;
  }

  function renderSlotNormalHtml(slotKey, blockId, groupedNotes) {
    var meta = slotMap.get(slotKey);
    if (!meta) return '';
    var active = getSlotActiveBlanks(slotKey);
    var spans = buildSlotHighlightSpans(slotKey, blockId);
    var slotNotes = collectSlotNoteEntries(blockId, slotKey, groupedNotes);
    var anchoredNotes = slotNotes.filter(function (ne) { return ne.anchored; });
    var unanchoredNotes = slotNotes.filter(function (ne) { return !ne.anchored; });
    var emittedSet = new Set();
    var boldRanges = meta.boldRanges || [];
    var lineRanges = getSlotLineRanges(meta.plainText);
    var html = '';

    if (lineRanges) {
      for (var li = 0; li < lineRanges.length; li++) {
        var lr = lineRanges[li];
        var lineInner = renderSlotNormalRangeHtml(meta.plainText, lr.start, lr.end, active, slotKey, spans, anchoredNotes, emittedSet, boldRanges);
        var lineCls = 'gj-para-line' + (lr.end === lr.start ? ' is-empty' : '');
        html += '<span class="' + lineCls + '"' + (li > 0 ? ' data-gj-nl-before="1"' : '') + '>' + lineInner + '</span>';
      }
    } else {
      html = renderSlotNormalRangeHtml(meta.plainText, 0, meta.plainText.length, active, slotKey, spans, anchoredNotes, emittedSet, boldRanges);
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

  function renderSlotEditRangeHtml(plainText, rangeStart, rangeEnd, chips, slotKey, anchoredNotes, emittedSet, boldRanges) {
    var inner = '';
    var pos = rangeStart;
    for (var j = 0; j < chips.length; j++) {
      var ch = chips[j];
      if (ch.end <= rangeStart || ch.start >= rangeEnd) continue;
      var chStart = Math.max(rangeStart, ch.start);
      var chEnd = Math.min(rangeEnd, ch.end);
      if (chStart > pos) {
        var editGapTok = {
          type: 'text',
          text: plainText.slice(pos, chStart),
          start: pos,
          end: chStart,
        };
        inner += renderTextTokenWithSpans(editGapTok, slotKey, [], anchoredNotes, emittedSet, boldRanges);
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
      inner += emitCapsulesEndingInRange(anchoredNotes, chStart, chEnd, emittedSet);
      pos = chEnd;
    }
    if (pos < rangeEnd) {
      var editTailTok = {
        type: 'text',
        text: plainText.slice(pos, rangeEnd),
        start: pos,
        end: rangeEnd,
      };
      inner += renderTextTokenWithSpans(editTailTok, slotKey, [], anchoredNotes, emittedSet, boldRanges);
    }
    inner += emitCapsulesEndingInRange(anchoredNotes, rangeEnd, rangeEnd + 1, emittedSet);
    return inner;
  }

  function renderSlotEditHtml(slotKey, groupedNotes) {
    var meta = slotMap.get(slotKey);
    if (!meta) return '';
    var active = getSlotActiveBlanks(slotKey);
    var slotNotes = collectSlotNoteEntries(meta.blockId, slotKey, groupedNotes);
    var anchoredNotes = slotNotes.filter(function (ne) { return ne.anchored; });
    var unanchoredNotes = slotNotes.filter(function (ne) { return !ne.anchored; });
    var emittedSet = new Set();
    var boldRanges = meta.boldRanges || [];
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
        var dRange = resolveBlankRangeInText(meta.plainText, ob.rawText || ob.answer, ob.start, ob.end, chips);
        if (dRange) {
          chips.push({ kind: 'disabled', id: ob.id, start: dRange.start, end: dRange.end, text: meta.plainText.slice(dRange.start, dRange.end) });
        }
      }
    }
    chips.sort(function (a, b) { return a.start - b.start; });

    var lineRanges = getSlotLineRanges(meta.plainText);
    var inner = '';
    if (lineRanges) {
      for (var li = 0; li < lineRanges.length; li++) {
        var lr = lineRanges[li];
        var editLineHtml = renderSlotEditRangeHtml(meta.plainText, lr.start, lr.end, chips, slotKey, anchoredNotes, emittedSet, boldRanges);
        var lineCls = 'gj-para-line' + (lr.end === lr.start ? ' is-empty' : '');
        inner += '<span class="' + lineCls + '"' + (li > 0 ? ' data-gj-nl-before="1"' : '') + '>' + editLineHtml + '</span>';
      }
    } else {
      inner = renderSlotEditRangeHtml(meta.plainText, 0, meta.plainText.length, chips, slotKey, anchoredNotes, emittedSet, boldRanges);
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

  function renderUnmatchedNotes(blockId, groupedNotes) {
    return collectSlotNoteEntries(blockId, '', groupedNotes).map(function (note) {
      return renderNoteCapsuleHtml(note, true, true);
    }).join('');
  }

  function renderSlotEditTriggerBtnHtml(slotKey, compact, title) {
    var isEdited = getSlotEditedText(slotKey) !== null;
    return (
      '<button type="button" class="gj-slot-edit-btn' +
      (compact ? ' is-compact' : '') +
      (isEdited ? ' is-edited' : '') +
      '" data-gj-text-edit="' + esc(slotKey) + '" data-gj-ignore-offset="1" title="' + esc(title || '编辑此处文字') + '">' +
        '✎ 改字' +
      '</button>'
    );
  }

  function renderSlotTextEditorHtml(slotKey, compact, rows) {
    var meta = slotMap.get(slotKey);
    var edited = getSlotEditedText(slotKey);
    var curVal = edited !== null
      ? edited
      : (meta ? (typeof meta.origMarkupText === 'string' ? meta.origMarkupText : (meta.plainText || '')) : '');
    return (
      '<div class="gj-text-editor' + (compact ? ' is-compact' : '') + '" data-gj-text-editor="' + esc(slotKey) + '" data-gj-ignore-offset="1">' +
        '<textarea class="gj-text-editor-input" rows="' + (rows || (compact ? 2 : 3)) + '" maxlength="8000" data-gj-text-editor-input="' + esc(slotKey) + '" placeholder="编辑文字（已还原全部挖空词，保存后可继续划词设挖空）...">' + esc(curVal) + '</textarea>' +
        '<div class="gj-text-editor-foot">' +
          '<button class="gj-tip-btn is-restore" type="button" data-gj-text-restore="' + esc(slotKey) + '">恢复原文</button>' +
          '<div class="gj-tip-editor-right">' +
            '<button class="gj-tip-btn" type="button" data-gj-text-cancel="' + esc(slotKey) + '">取消</button>' +
            '<button class="gj-tip-btn is-save" type="button" data-gj-text-save="' + esc(slotKey) + '">保存 (Ctrl+Enter)</button>' +
          '</div>' +
        '</div>' +
      '</div>'
    );
  }

  function renderBlockHtml(blockId) {
    var entry = blockMap.get(blockId);
    if (!entry) return '';
    var block = entry.block;
    var parsed = entry.parsed;
    var isEditMode = globalEditMode;
    var isBlockFlashed = !isEditMode && flashTarget && flashTarget.blockId === blockId;
    var flashCls = isBlockFlashed ? ' gj-block-flash' : '';

    if (block.type === 'heading') {
      var lvl = parsed.level || 3;
      var tag = lvl === 1 ? 'h1' : (lvl === 2 ? 'h2' : (lvl === 4 ? 'h4' : 'h3'));
      var hNotes = groupBlockNotes(blockId, [parsed.slotKey]);
      var isHeadingTextEditing = isEditMode && editingTextSlots.has(parsed.slotKey);
      var hInner = isHeadingTextEditing
        ? renderSlotTextEditorHtml(parsed.slotKey, true, 2)
        : renderSlotNormalHtml(parsed.slotKey, blockId, hNotes) +
          (isEditMode ? renderSlotEditTriggerBtnHtml(parsed.slotKey, true, '编辑标题文字') : '');
      return (
        '<div class="gj-block gj-heading-block gj-heading-block-l' + lvl + (isHeadingTextEditing ? ' is-text-editing' : '') + flashCls + '" data-block-id="' + esc(blockId) + '" data-gj-block="' + esc(blockId) + '" data-gj-hl-block="' + esc(blockId) + '">' +
          '<' + tag + ' class="gj-heading gj-heading-l' + lvl + '" data-gj-slot="' + esc(parsed.slotKey) + '">' + hInner + '</' + tag + '>' +
          renderUnmatchedNotes(blockId, hNotes) +
        '</div>'
      );
    }

    if (block.type === 'para') {
      var isParaTextEditing = isEditMode && editingTextSlots.has(parsed.slotKey);
      var paraInner = isParaTextEditing
        ? renderSlotTextEditorHtml(parsed.slotKey, false, 3)
        : (isEditMode
            ? renderSlotEditHtml(parsed.slotKey) + renderSlotEditTriggerBtnHtml(parsed.slotKey, false, '编辑此段文字')
            : renderSlotNormalHtml(parsed.slotKey, blockId));
      return (
        '<div class="gj-block' + flashCls + '" data-block-id="' + esc(blockId) + '" data-gj-block="' + esc(blockId) + '" data-gj-hl-block="' + esc(blockId) + '">' +
          '<p class="gj-para" data-gj-slot="' + esc(parsed.slotKey) + '">' + paraInner + '</p>' +
        '</div>'
      );
    }

    if (block.type === 'table') {
      var keys = parsed.headerKeys.slice();
      if (parsed.titleKey) keys.push(parsed.titleKey);
      parsed.rows.forEach(function (row) { keys.push.apply(keys, row.cellSlotKeys); });
      var groupedNotes = groupBlockNotes(blockId, keys);
      var cols = parsed.headerKeys;
      var colCount = cols.length > 0 ? cols.length : (parsed.rows.length > 0 ? parsed.rows[0].cellSlotKeys.length : 0);
      var thead = cols.length > 0
        ? '<thead><tr>' + cols.map(function (key) {
          var thInner = (isEditMode && editingTextSlots.has(key))
            ? renderSlotTextEditorHtml(key, true, 2)
            : renderSlotNormalHtml(key, blockId, groupedNotes) +
              (isEditMode ? renderSlotEditTriggerBtnHtml(key, true, '编辑表头文字') : '');
          return '<th scope="col" data-gj-slot="' + esc(key) + '">' + thInner + '</th>';
        }).join('') + '</tr></thead>'
        : '';
      var tbody = '<tbody>' + parsed.rows.map(function (row) {
        return '<tr data-row-id="' + esc(row.id || '') + '" data-gj-row="' + esc(row.id || '') + '">' +
          row.cellSlotKeys.map(function (cSlotKey) {
            var tdInner = (isEditMode && editingTextSlots.has(cSlotKey))
              ? renderSlotTextEditorHtml(cSlotKey, true, 3)
              : (isEditMode
                  ? renderSlotEditHtml(cSlotKey, groupedNotes) + renderSlotEditTriggerBtnHtml(cSlotKey, true, '编辑单元格文字')
                  : renderSlotNormalHtml(cSlotKey, blockId, groupedNotes));
            return '<td data-gj-slot="' + esc(cSlotKey) + '">' + tdInner + '</td>';
          }).join('') +
        '</tr>';
      }).join('') + '</tbody>';
      var captionHtml = '';
      if (parsed.titleKey) {
        var capInner = (isEditMode && editingTextSlots.has(parsed.titleKey))
          ? renderSlotTextEditorHtml(parsed.titleKey, true, 2)
          : renderSlotNormalHtml(parsed.titleKey, blockId, groupedNotes) +
            (isEditMode ? renderSlotEditTriggerBtnHtml(parsed.titleKey, true, '编辑表格标题') : '');
        captionHtml = '<div class="gj-table-caption gj-table-title" data-gj-slot="' + esc(parsed.titleKey) + '">' + capInner + '</div>';
      }

      return (
        '<div class="gj-block gj-table-block' + flashCls + '" data-block-id="' + esc(blockId) + '" data-gj-block="' + esc(blockId) + '" data-gj-hl-block="' + esc(blockId) + '">' +
          captionHtml +
          '<div class="gj-table-scroll"><table class="gj-table" data-cols="' + colCount + '">' + thead + tbody + '</table></div>' + renderUnmatchedNotes(blockId, groupedNotes) +
        '</div>'
      );
    }

    // tip block (no blanks; supports private per-user inline editing)
    var kind = block.tipKind || '易错点';
    var tipEdit = state && state.tipEdits ? state.tipEdits[blockId] : null;
    var hasTipEdit = !!(tipEdit && (typeof tipEdit.title === 'string' || typeof tipEdit.text === 'string'));
    var tipTitle = hasTipEdit && typeof tipEdit.title === 'string' ? tipEdit.title : (block.title || '');
    var tipText = hasTipEdit && typeof tipEdit.text === 'string' ? tipEdit.text : (block.text || '');
    var isTipEditing = editingTipBlocks.has(blockId);

    if (isTipEditing) {
      return (
        '<div class="gj-block gj-tip' + tipKindClass(kind) + ' is-editing" data-block-id="' + esc(blockId) + '">' +
          '<div class="gj-tip-head">' +
            '<span class="gj-tip-kind">' + esc(kind) + '</span>' +
            '<span class="gj-tip-edit-badge">仅保存在个人账号，不共享</span>' +
          '</div>' +
          '<div class="gj-tip-editor" data-gj-tip-editor="' + esc(blockId) + '">' +
            '<input class="gj-tip-title-input" type="text" maxlength="200" data-gj-tip-title-input="' + esc(blockId) + '" value="' + esc(tipTitle) + '" placeholder="卡片标题（可选）..." autocomplete="off" />' +
            '<textarea class="gj-tip-text-input" rows="4" maxlength="4000" data-gj-tip-text-input="' + esc(blockId) + '" placeholder="写下你的专属记忆要点、口诀或易错提醒...">' + esc(tipText) + '</textarea>' +
            '<div class="gj-tip-editor-foot">' +
              '<button class="gj-tip-btn is-restore" type="button" data-gj-tip-restore="' + esc(blockId) + '">恢复原文</button>' +
              '<div class="gj-tip-editor-right">' +
                '<button class="gj-tip-btn" type="button" data-gj-tip-cancel="' + esc(blockId) + '">取消</button>' +
                '<button class="gj-tip-btn is-save" type="button" data-gj-tip-save="' + esc(blockId) + '">保存 (Ctrl+Enter)</button>' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>'
      );
    }

    // Refresh the slot text on every render, including private edits and restores.
    var kindKey = registerAnnotationSlot(blockId, entry.unitId, 'kind', kind);
    var tipTitleKey = registerAnnotationSlot(blockId, entry.unitId, 'title', tipTitle);
    var textKey = registerAnnotationSlot(blockId, entry.unitId, 'text', tipText);
    var tipNotes = groupBlockNotes(blockId, [kindKey, tipTitleKey, textKey]);
    var tipEditBtnHtml = isEditMode
      ? '<button class="gj-tip-edit-btn is-visible' + (hasTipEdit ? ' is-edited' : '') + '" type="button" data-gj-tip-edit="' + esc(blockId) + '" data-gj-ignore-offset="1" title="编辑提示卡文字">✎ 改字</button>'
      : '<button class="gj-tip-edit-btn" type="button" data-gj-tip-edit="' + esc(blockId) + '" data-gj-ignore-offset="1" title="编辑个人卡片">编辑</button>';

    return (
      '<div class="gj-block gj-tip' + tipKindClass(kind) + (hasTipEdit ? ' is-customized' : '') + flashCls + '" data-block-id="' + esc(blockId) + '" data-gj-block="' + esc(blockId) + '">' +
        '<div class="gj-tip-head">' +
          '<span class="gj-tip-kind" data-gj-slot="' + esc(kindKey) + '">' + renderSlotNormalHtml(kindKey, blockId, tipNotes) + '</span>' +
          (tipTitle ? '<span class="gj-tip-title" data-gj-slot="' + esc(tipTitleKey) + '">' + renderSlotNormalHtml(tipTitleKey, blockId, tipNotes) + '</span>' : '') +
          tipEditBtnHtml +
        '</div>' +
        '<div class="gj-tip-text" data-gj-slot="' + esc(textKey) + '">' + renderSlotNormalHtml(textKey, blockId, tipNotes) + '</div>' +
        renderUnmatchedNotes(blockId, tipNotes) +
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
      '<div class="' + cardCls + '" data-gj-pk-card="' + esc(pkId) + '" data-gj-pk-id="' + esc(pkId) + '">' +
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
      '<article class="' + cardCls + '" data-gj-mcq-card="' + esc(q.id) + '" data-gj-mcq="' + esc(q.id) + '">' +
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

  // ===== Global Cross-7-Section Search Engine & Spotlight Jump =====
  var SEARCH_PUNCT_RE = /[\s\u3000.,;:!?'"`~@#$%^&*()\-_=+\[\]{}\\|/<>，。、；：！？“”‘’（）【】《》〈〉「」『』〔〕—–·…～￥]/g;
  var SEARCH_PUNCT_CHAR_RE = /^[\s\u3000.,;:!?'"`~@#$%^&*()\-_=+\[\]{}\\|/<>，。、；：！？“”‘’（）【】《》〈〉「」『』〔〕—–·…～￥]$/;
  var SEARCH_PARTICLE_RE = /[的之了在是与和及中里省]/g;
  var SEARCH_PARTICLE_CHAR_RE = /^[的之了在是与和及中里省]$/;
  var SEARCH_MAX_DISPLAY = 50;

  function stripBlanksSyntax(raw) {
    return String(raw == null ? '' : raw)
      .replace(/\{\{([^{}]+)\}\}/g, '$1')
      .replace(/\*\*((?:(?!\*\*)[^\r\n])+?)\*\*/g, '$1');
  }

  function normBasicRaw(s) {
    return toHalfWidth(String(s == null ? '' : s)).toLowerCase();
  }

  function normBasic(s) {
    return normBasicRaw(s).trim();
  }

  function normCompact(s) {
    return normBasicRaw(s).replace(SEARCH_PUNCT_RE, '');
  }

  function normLoose(s) {
    return normCompact(s).replace(SEARCH_PARTICLE_RE, '');
  }

  function parseMcqNum(id) {
    var m = /(\d+)$/.exec(String(id || ''));
    return m ? parseInt(m[1], 10) : null;
  }

  function parseQueryMcqNum(qBasic) {
    var m = /^(?:t|题|第)?0*(\d{1,3})(?:题)?$/.exec(qBasic);
    if (!m) return null;
    var n = parseInt(m[1], 10);
    return n > 0 ? n : null;
  }

  function makeSearchField(kind, text, weight, label) {
    var clean = String(text == null ? '' : text);
    if (!clean.trim()) return null;
    return {
      kind: kind,
      label: label || '',
      text: clean,
      weight: weight,
      nb: normBasicRaw(clean),
      nc: normCompact(clean),
      nl: normLoose(clean),
    };
  }

  function getSectionMetaInfo(secId) {
    if (!manifest || !Array.isArray(manifest.sections)) {
      return { id: secId, title: secId, order: 99 };
    }
    for (var i = 0; i < manifest.sections.length; i++) {
      if (manifest.sections[i].id === secId) {
        return { id: secId, title: manifest.sections[i].title || secId, order: i };
      }
    }
    return { id: secId, title: secId, order: 99 };
  }

  function ensureSectionSearchDocs(secId, secData) {
    if (!secData || typeof secData !== 'object') return [];
    if (sectionSearchDocs.has(secId)) return sectionSearchDocs.get(secId);

    var secMeta = getSectionMetaInfo(secId);
    var docs = [];
    var docSeq = 0;
    var units = Array.isArray(secData.units) ? secData.units : [];
    var mcqs = Array.isArray(secData.mcqs) ? secData.mcqs : [];
    var localUnitTitleMap = new Map();
    var prevPartTitle = '';

    for (var ui = 0; ui < units.length; ui++) {
      var u = units[ui];
      if (!u || !u.id || u.deprecated) continue;
      var uTitle = String(u.title || '');
      var uPartTitle = typeof u.partTitle === 'string' ? u.partTitle.trim() : '';
      localUnitTitleMap.set(u.id, uTitle);
      globalUnitMeta.set(u.id, {
        sectionId: secId,
        sectionTitle: secMeta.title,
        sectionOrder: secMeta.order,
        unitId: u.id,
        unitTitle: uTitle,
        partTitle: uPartTitle,
      });

      // Unit title doc (+ first occurrence of partTitle banner)
      var uFields = [];
      if (uPartTitle && uPartTitle !== prevPartTitle) {
        var ptf = makeSearchField('partTitle', uPartTitle, 620, '编：');
        if (ptf) uFields.push(ptf);
        prevPartTitle = uPartTitle;
      }
      var uf = makeSearchField('unitTitle', uTitle, 600, '');
      if (uf) uFields.push(uf);
      if (uFields.length > 0) {
        docs.push({
          key: 'unit:' + u.id,
          category: 'knowledge',
          targetType: 'unit',
          typeBadge: '单元',
          typeClass: 'is-knowledge',
          sectionId: secId,
          sectionTitle: secMeta.title,
          sectionOrder: secMeta.order,
          docOrder: docSeq++,
          unitId: u.id,
          unitTitle: uTitle,
          fields: uFields,
        });
      }

      // Knowledge blocks (heading / para / table / tip)
      var blocks = Array.isArray(u.blocks) ? u.blocks : [];
      for (var bi = 0; bi < blocks.length; bi++) {
        var b = blocks[bi];
        if (!b || !b.id) continue;
        globalBlockMeta.set(b.id, {
          sectionId: secId,
          sectionTitle: secMeta.title,
          sectionOrder: secMeta.order,
          unitId: u.id,
          unitTitle: uTitle,
        });

        if (b.type === 'heading') {
          var hLvl = Number(b.level);
          if (!Number.isInteger(hLvl) || hLvl < 1 || hLvl > 4) hLvl = 3;
          var hf = makeSearchField('heading', b.text || '', 580, '');
          if (hf) {
            docs.push({
              key: 'block:' + b.id,
              category: 'knowledge',
              targetType: 'block',
              typeBadge: hLvl <= 3 ? '小节标题' : '知识点',
              typeClass: 'is-knowledge',
              isHeadingBlock: true,
              slotKey: b.id + ':heading',
              sectionId: secId,
              sectionTitle: secMeta.title,
              sectionOrder: secMeta.order,
              docOrder: docSeq++,
              unitId: u.id,
              unitTitle: uTitle,
              blockId: b.id,
              fields: [hf],
            });
          }
        } else if (b.type === 'para') {
          var pText = stripBlanksSyntax(b.text);
          var pf = makeSearchField('para', pText, 450, '');
          if (pf) {
            docs.push({
              key: 'block:' + b.id,
              category: 'knowledge',
              targetType: 'block',
              typeBadge: '知识点',
              typeClass: 'is-knowledge',
              isParaBlock: true,
              slotKey: b.id,
              sectionId: secId,
              sectionTitle: secMeta.title,
              sectionOrder: secMeta.order,
              docOrder: docSeq++,
              unitId: u.id,
              unitTitle: uTitle,
              blockId: b.id,
              fields: [pf],
            });
          }
        } else if (b.type === 'tip') {
          var tipFields = [];
          var tHead = (b.tipKind ? b.tipKind + ' · ' : '') + (b.title || '');
          var tf1 = makeSearchField('tipTitle', tHead, 600, '');
          var tf2 = makeSearchField('tipText', b.text || '', 450, '');
          if (tf1) tipFields.push(tf1);
          if (tf2) tipFields.push(tf2);
          if (tipFields.length > 0) {
            docs.push({
              key: 'block:' + b.id,
              category: 'knowledge',
              targetType: 'block',
              typeBadge: b.tipKind || '知识点',
              typeClass: 'is-knowledge',
              isTipBlock: true,
              tipKind: b.tipKind || '',
              sectionId: secId,
              sectionTitle: secMeta.title,
              sectionOrder: secMeta.order,
              docOrder: docSeq++,
              unitId: u.id,
              unitTitle: uTitle,
              blockId: b.id,
              fields: tipFields,
            });
          }
        } else if (b.type === 'table') {
          var cols = Array.isArray(b.columns) ? b.columns : [];
          var capFields = [];
          if (b.caption) {
            var cf = makeSearchField('tableCaption', b.caption, 600, '表格：');
            if (cf) capFields.push(cf);
          }
          if (cols.length > 0) {
            var colsf = makeSearchField('tableCols', cols.join(' / '), 450, '表头：');
            if (colsf) capFields.push(colsf);
          }
          if (capFields.length > 0) {
            docs.push({
              key: 'block:' + b.id,
              category: 'knowledge',
              targetType: 'block',
              typeBadge: '知识点 · 表格',
              typeClass: 'is-knowledge',
              tableMeta: {
                titleKey: b.caption ? (b.id + ':title') : '',
                origCaption: b.caption || '',
                cols: cols.map(function (c, idx) { return { key: b.id + ':h:' + idx, orig: c }; }),
              },
              sectionId: secId,
              sectionTitle: secMeta.title,
              sectionOrder: secMeta.order,
              docOrder: docSeq++,
              unitId: u.id,
              unitTitle: uTitle,
              blockId: b.id,
              fields: capFields,
            });
          }

          var rows = Array.isArray(b.rows) ? b.rows : [];
          for (var ri = 0; ri < rows.length; ri++) {
            var row = rows[ri];
            if (!row || !row.id) continue;
            var cells = Array.isArray(row.cells) ? row.cells : [];
            var rowFields = [];
            var cleanCells = [];
            var rowCellsMeta = [];
            for (var ci = 0; ci < cells.length; ci++) {
              var cText = stripBlanksSyntax(cells[ci]);
              cleanCells.push(cText);
              rowCellsMeta.push({
                slotKey: row.id + ':c' + ci,
                origText: cText,
                colKey: b.id + ':h:' + ci,
                origCol: cols[ci] || '',
              });
              var cLabel = ci === 0 ? '' : (cols[ci] ? cols[ci] + '：' : '');
              var rcf = makeSearchField(ci === 0 ? 'rowTitle' : 'rowCell', cText, ci === 0 ? 600 : 450, cLabel);
              if (rcf) rowFields.push(rcf);
            }
            if (cleanCells.length > 1) {
              var combinedRow = makeSearchField('rowAll', cleanCells.join(' · '), 420, '');
              if (combinedRow) rowFields.push(combinedRow);
            }
            if (rowFields.length > 0) {
              docs.push({
                key: 'row:' + row.id,
                category: 'knowledge',
                targetType: 'row',
                typeBadge: '知识点 · 表格',
                typeClass: 'is-knowledge',
                rowCellsMeta: rowCellsMeta,
                sectionId: secId,
                sectionTitle: secMeta.title,
                sectionOrder: secMeta.order,
                docOrder: docSeq++,
                unitId: u.id,
                unitTitle: uTitle,
                blockId: b.id,
                rowId: row.id,
                fields: rowFields,
              });
            }
          }
        }
      }

      // Paikeng items
      var groups = Array.isArray(u.paikengGroups) ? u.paikengGroups : [];
      for (var gi = 0; gi < groups.length; gi++) {
        var g = groups[gi];
        if (!g) continue;
        var items = Array.isArray(g.items) ? g.items : [];
        var seqNum = 0;
        for (var pi = 0; pi < items.length; pi++) {
          var item = items[pi];
          if (!item || !item.id || item.deprecated) continue;
          seqNum++;
          var pFields = [];
          var pkTextStr = getPkText(item);
          var pkf1 = makeSearchField('pkText', pkTextStr, 450, '');
          if (pkf1) pFields.push(pkf1);
          if (!item.isCorrect && item.right) {
            var pkf2 = makeSearchField('pkRight', item.right, 430, '正确：');
            if (pkf2) pFields.push(pkf2);
          }
          if (item.note) {
            var pkf3 = makeSearchField('pkNote', item.note, 200, '简析：');
            if (pkf3) pFields.push(pkf3);
          }
          if (pFields.length > 0) {
            docs.push({
              key: 'pk:' + item.id,
              category: 'paikeng',
              targetType: 'paikeng',
              typeBadge: '排坑 #' + (typeof item.num === 'number' && item.num > 0 ? item.num : seqNum),
              typeClass: 'is-paikeng',
              sectionId: secId,
              sectionTitle: secMeta.title,
              sectionOrder: secMeta.order,
              docOrder: docSeq++,
              unitId: u.id,
              unitTitle: uTitle,
              pkId: item.id,
              fields: pFields,
            });
          }
        }
      }
    }

    // MCQs (never index q.sourceNotes!)
    for (var mi = 0; mi < mcqs.length; mi++) {
      var q = mcqs[mi];
      if (!q || !q.id || q.deprecated) continue;
      var qFields = [];
      var sf = makeSearchField('stem', q.stem || '', 600, '');
      if (sf) qFields.push(sf);
      if (Array.isArray(q.statements)) {
        for (var si = 0; si < q.statements.length; si++) {
          var stf = makeSearchField('stmt', q.statements[si], 450, '');
          if (stf) qFields.push(stf);
        }
      }
      var opts = getMcqOptionsList(q);
      for (var oi = 0; oi < opts.length; oi++) {
        var of = makeSearchField('opt', opts[oi].text, 380, opts[oi].key + '. ');
        if (of) qFields.push(of);
      }
      if (q.explanation) {
        var expPlain = parseExplanationBold(q.explanation).plainText;
        var ef = makeSearchField('exp', expPlain, 200, '解析：');
        if (ef) qFields.push(ef);
      }
      var dispNum = formatMcqDisplayNum(q.id);
      docs.push({
        key: 'mcq:' + q.id,
        category: 'mcq',
        targetType: 'mcq',
        typeBadge: '选择题 ' + dispNum,
        typeClass: 'is-mcq',
        sectionId: secId,
        sectionTitle: secMeta.title,
        sectionOrder: secMeta.order,
        docOrder: docSeq++,
        unitId: q.unitId || null,
        unitTitle: q.unitId ? (localUnitTitleMap.get(q.unitId) || '') : '本板块拓展 / 通用题组',
        mcqId: q.id,
        mcqNum: parseMcqNum(q.id),
        displayNum: dispNum,
        dupOf: q.dupOf || null,
        stemPreview: String(q.stem || ''),
        fields: qFields,
      });
    }

    sectionSearchDocs.set(secId, docs);
    return docs;
  }

  function ensureAllSectionsLoaded() {
    if (!manifest || !Array.isArray(manifest.sections) || manifest.sections.length === 0) {
      return Promise.resolve();
    }
    var missing = [];
    for (var i = 0; i < manifest.sections.length; i++) {
      var sec = manifest.sections[i];
      if (sectionCache.has(sec.id)) {
        ensureSectionSearchDocs(sec.id, sectionCache.get(sec.id));
      } else {
        missing.push(sec);
      }
    }
    if (missing.length === 0) {
      allSectionsLoaded = true;
      allSectionsLoading = false;
      return Promise.resolve();
    }
    if (allSectionsPromise) return allSectionsPromise;

    allSectionsLoading = true;
    if (searchDropdownOpen && searchQuery.trim()) {
      renderSearchDropdown();
    }

    var p = Promise.all(missing.map(function (sec) {
      var url = '/data/gongji/' + encodeURIComponent(sec.file);
      return fetch(url, { credentials: 'same-origin' })
        .then(function (resp) {
          if (!resp.ok) return null;
          return resp.json();
        })
        .then(function (data) {
          if (data && typeof data === 'object') {
            sectionCache.set(sec.id, data);
            ensureSectionSearchDocs(sec.id, data);
          }
        })
        .catch(function () { return null; });
    })).then(function () {
      allSectionsLoading = false;
      allSectionsLoaded = manifest.sections.every(function (s) { return sectionCache.has(s.id); });
      if (!allSectionsLoaded) allSectionsPromise = null;

      var curTrim = searchQuery.trim();
      if (curTrim) {
        runGlobalSearch(curTrim);
        if (searchDropdownOpen) renderSearchDropdown();
        if (pendingAutoJumpQuery && pendingAutoJumpQuery === curTrim && !searchComposing) {
          pendingAutoJumpQuery = '';
          triggerAutoJumpIfReady(curTrim);
        }
      }
    });

    allSectionsPromise = p;
    return p;
  }

  function buildQuerySpec(rawQuery) {
    var raw = String(rawQuery == null ? '' : rawQuery).trim();
    var basic = normBasic(raw);
    var compact = normCompact(raw);
    var looseRaw = normLoose(raw);
    var loose = looseRaw.length > 0 ? looseRaw : '';
    var mcqNum = parseQueryMcqNum(basic);
    var rawTokens = basic.split(/\s+/).filter(Boolean);
    var tokens = [];
    for (var i = 0; i < rawTokens.length; i++) {
      var tc = normCompact(rawTokens[i]);
      if (!tc) continue;
      var tl = normLoose(rawTokens[i]);
      tokens.push({ raw: rawTokens[i], compact: tc, loose: tl });
    }
    var seed = '';
    var seedMode = 'loose';
    if (loose.length >= 4 && /[\u4e00-\u9fff]/.test(loose)) {
      seed = loose;
      seedMode = 'loose';
    } else if (compact.length >= 4 && /[\u4e00-\u9fff]/.test(compact)) {
      seed = compact;
      seedMode = 'compact';
    }
    var bigrams = [];
    if (seed.length >= 4) {
      for (var j = 0; j < seed.length - 1; j++) {
        bigrams.push(seed.slice(j, j + 2));
      }
    }
    return {
      raw: raw,
      basic: basic,
      compact: compact,
      loose: loose,
      mcqNum: mcqNum,
      tokens: tokens,
      seed: seed,
      seedMode: seedMode,
      bigrams: bigrams,
    };
  }

  function matchOrderedBigrams(hay, bigrams, seedLen) {
    var m = bigrams.length;
    if (m < 3 || !hay || hay.length < 4) return null;
    var maxSpan = Math.max(seedLen * 3, seedLen + 18);
    var minRequired = Math.ceil(m * 0.8);

    // Collect up to 6 candidate start anchors from the first two bigrams
    var starts = [];
    for (var probe = 0; probe < 2 && starts.length < 6; probe++) {
      var from = 0;
      while (starts.length < 6) {
        var found = hay.indexOf(bigrams[probe], from);
        if (found === -1) break;
        starts.push({ startPos: found, firstBigramIdx: probe });
        from = found + 1;
      }
    }
    if (starts.length === 0) return null;

    var best = null;
    for (var s = 0; s < starts.length; s++) {
      var anchor = starts[s];
      var cursor = anchor.startPos;
      var firstPos = -1;
      var lastPos = -1;
      var matched = [];
      for (var i = anchor.firstBigramIdx; i < m; i++) {
        var pos = hay.indexOf(bigrams[i], cursor);
        if (pos === -1) continue;
        if (firstPos !== -1 && (pos - firstPos) > maxSpan) continue;
        if (firstPos === -1) firstPos = pos;
        lastPos = pos + 2;
        matched.push(pos);
        cursor = pos + 1;
      }
      if (matched.length >= minRequired) {
        var span = lastPos - firstPos;
        if (!best || matched.length > best.matched.length || (matched.length === best.matched.length && span < best.span)) {
          best = { matched: matched, firstPos: firstPos, lastPos: lastPos, span: span, ratio: matched.length / m };
        }
      }
    }
    return best;
  }

  function matchField(field, qSpec) {
    // Tier 1a: normBasic direct match
    if (qSpec.basic && field.nb.indexOf(qSpec.basic) !== -1) {
      var exactBasic = field.nb.trim() === qSpec.basic ? 140 : 0;
      return {
        tier: 1,
        mode: 'basic',
        score: 3000 + field.weight + 80 + exactBasic,
        field: field,
      };
    }
    // Tier 1b: normCompact direct match
    if (qSpec.compact && field.nc.indexOf(qSpec.compact) !== -1) {
      var exactCompact = field.nc === qSpec.compact ? 140 : 0;
      return {
        tier: 1,
        mode: 'compact',
        score: 3000 + field.weight + exactCompact,
        field: field,
      };
    }
    // Tier 2: normLoose (particle-stripped) match
    if (qSpec.loose && field.nl.indexOf(qSpec.loose) !== -1) {
      var exactLoose = field.nl === qSpec.loose ? 100 : 0;
      return {
        tier: 2,
        mode: 'loose',
        score: 2200 + field.weight + exactLoose,
        field: field,
      };
    }
    // Tier 3a: Multi-token whitespace query (all tokens hit)
    if (qSpec.tokens.length >= 2) {
      var minPos = Infinity;
      var maxPos = -1;
      var prevPos = -1;
      var ordered = true;
      for (var ti = 0; ti < qSpec.tokens.length; ti++) {
        var tok = qSpec.tokens[ti];
        var p = field.nc.indexOf(tok.compact);
        var pLen = tok.compact.length;
        if (p === -1 && tok.loose) {
          p = field.nl.indexOf(tok.loose);
          pLen = tok.loose.length;
        }
        if (p === -1) return null;
        if (p < minPos) minPos = p;
        if (p + pLen > maxPos) maxPos = p + pLen;
        if (p < prevPos) ordered = false;
        prevPos = p;
      }
      var tSpan = Math.max(0, maxPos - minPos);
      var tCompactBonus = Math.max(0, 160 - Math.min(160, tSpan * 2));
      var tOrderBonus = ordered ? 80 : 0;
      return {
        tier: 3,
        mode: 'tokens',
        score: 1500 + field.weight + tCompactBonus + tOrderBonus,
        field: field,
      };
    }
    // Tier 3b: Continuous Chinese >= 4 chars ordered 2-gram >= 80% + compact span
    if (qSpec.bigrams.length >= 3) {
      var hay = qSpec.seedMode === 'loose' ? field.nl : field.nc;
      var bgRes = matchOrderedBigrams(hay, qSpec.bigrams, qSpec.seed.length);
      if (bgRes) {
        var ratioBonus = Math.round(bgRes.ratio * 120);
        var bgCompactBonus = Math.max(0, 100 - Math.min(100, Math.max(0, bgRes.span - qSpec.seed.length) * 4));
        return {
          tier: 3,
          mode: 'bigrams',
          score: 1100 + field.weight + ratioBonus + bgCompactBonus,
          field: field,
          bgRes: bgRes,
        };
      }
    }
    return null;
  }

  function mergeHighlightRanges(ranges) {
    if (!ranges || ranges.length === 0) return [];
    ranges.sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
    var out = [ranges[0].slice()];
    for (var i = 1; i < ranges.length; i++) {
      var cur = ranges[i];
      var last = out[out.length - 1];
      if (cur[0] <= last[1]) {
        if (cur[1] > last[1]) last[1] = cur[1];
      } else {
        out.push(cur.slice());
      }
    }
    return out;
  }

  function buildCharMaps(orig) {
    var nbChars = [];
    var nbMap = [];
    var ncChars = [];
    var ncMap = [];
    var nlChars = [];
    var nlMap = [];
    for (var i = 0; i < orig.length; i++) {
      var ch = toHalfWidth(orig.charAt(i)).toLowerCase();
      nbChars.push(ch);
      nbMap.push(i);
      if (!SEARCH_PUNCT_CHAR_RE.test(ch)) {
        ncChars.push(ch);
        ncMap.push(i);
        if (!SEARCH_PARTICLE_CHAR_RE.test(ch)) {
          nlChars.push(ch);
          nlMap.push(i);
        }
      }
    }
    return {
      nbStr: nbChars.join(''),
      nbMap: nbMap,
      ncStr: ncChars.join(''),
      ncMap: ncMap,
      nlStr: nlChars.join(''),
      nlMap: nlMap,
    };
  }

  function buildSnippetHtml(hit, qSpec) {
    if (hit.matchMode === 'mcqNum') {
      var preview = hit.stemPreview || '';
      var cut = preview.length > 76 ? (preview.slice(0, 76) + '…') : preview;
      return '<mark class="gj-search-mark">' + esc(hit.displayNum) + '</mark> ' + esc(cut);
    }

    var field = hit.matchedField;
    if (!field || !field.text) return '';
    var orig = field.text;
    var maps = buildCharMaps(orig);
    var ranges = [];
    var idx, i, sIdx, eIdx;

    if (hit.matchMode === 'basic') {
      idx = maps.nbStr.indexOf(qSpec.basic);
      if (idx !== -1) {
        sIdx = maps.nbMap[idx];
        eIdx = maps.nbMap[Math.min(maps.nbMap.length - 1, idx + qSpec.basic.length - 1)] + 1;
        ranges.push([sIdx, eIdx]);
      }
    } else if (hit.matchMode === 'compact') {
      idx = maps.ncStr.indexOf(qSpec.compact);
      if (idx !== -1) {
        sIdx = maps.ncMap[idx];
        eIdx = maps.ncMap[Math.min(maps.ncMap.length - 1, idx + qSpec.compact.length - 1)] + 1;
        ranges.push([sIdx, eIdx]);
      }
    } else if (hit.matchMode === 'loose') {
      idx = maps.nlStr.indexOf(qSpec.loose);
      if (idx !== -1 && qSpec.loose.length > 0) {
        var matchedOrig = new Set();
        var firstOrig = maps.nlMap[idx];
        var lastOrig = maps.nlMap[Math.min(maps.nlMap.length - 1, idx + qSpec.loose.length - 1)];
        for (i = idx; i < idx + qSpec.loose.length && i < maps.nlMap.length; i++) {
          matchedOrig.add(maps.nlMap[i]);
        }
        // Also highlight query particles (e.g. '省' in '河北省气候类型') inside the matched window
        for (var k = firstOrig; k <= lastOrig; k++) {
          if (matchedOrig.has(k)) continue;
          var ck = normCompact(orig.charAt(k));
          if (ck && qSpec.compact.indexOf(ck) !== -1) {
            matchedOrig.add(k);
          }
        }
        matchedOrig.forEach(function (pos) { ranges.push([pos, pos + 1]); });
      }
    } else if (hit.matchMode === 'tokens') {
      for (i = 0; i < qSpec.tokens.length; i++) {
        var tok = qSpec.tokens[i];
        idx = maps.ncStr.indexOf(tok.compact);
        if (idx !== -1 && tok.compact.length > 0) {
          sIdx = maps.ncMap[idx];
          eIdx = maps.ncMap[Math.min(maps.ncMap.length - 1, idx + tok.compact.length - 1)] + 1;
          ranges.push([sIdx, eIdx]);
        } else if (tok.loose) {
          idx = maps.nlStr.indexOf(tok.loose);
          if (idx !== -1) {
            for (var j = idx; j < idx + tok.loose.length && j < maps.nlMap.length; j++) {
              ranges.push([maps.nlMap[j], maps.nlMap[j] + 1]);
            }
          }
        }
      }
    } else if (hit.matchMode === 'bigrams' && hit.bgRes && Array.isArray(hit.bgRes.matched)) {
      var useMap = qSpec.seedMode === 'loose' ? maps.nlMap : maps.ncMap;
      for (i = 0; i < hit.bgRes.matched.length; i++) {
        var bp = hit.bgRes.matched[i];
        if (bp < useMap.length) ranges.push([useMap[bp], useMap[bp] + 1]);
        if (bp + 1 < useMap.length) ranges.push([useMap[bp + 1], useMap[bp + 1] + 1]);
      }
    }

    ranges = mergeHighlightRanges(ranges);
    var prefixHtml = field.label ? '<span class="gj-sd-field-label">' + esc(field.label) + '</span>' : '';
    if (ranges.length === 0) {
      var fallback = orig.length > 84 ? (orig.slice(0, 84) + '…') : orig;
      return prefixHtml + esc(fallback);
    }

    var firstStart = ranges[0][0];
    var firstEnd = ranges[0][1];
    var winStart = Math.max(0, firstStart - 22);
    var winEnd = Math.min(orig.length, Math.max(winStart + 84, firstEnd + 32));
    if (winEnd - winStart < 84 && winStart > 0) {
      winStart = Math.max(0, winEnd - 84);
    }

    var out = prefixHtml + (winStart > 0 ? '…' : '');
    var cursor = winStart;
    for (i = 0; i < ranges.length; i++) {
      var rs = Math.max(winStart, ranges[i][0]);
      var re = Math.min(winEnd, ranges[i][1]);
      if (re <= cursor || rs >= winEnd) continue;
      if (rs > cursor) out += esc(orig.slice(cursor, rs));
      out += '<mark class="gj-search-mark">' + esc(orig.slice(rs, re)) + '</mark>';
      cursor = re;
    }
    if (cursor < winEnd) out += esc(orig.slice(cursor, winEnd));
    if (winEnd < orig.length) out += '…';
    return out;
  }

  function evaluateDocMatch(doc, qSpec) {
    // 1. Exact MCQ ID or display number match (highest priority)
    if (doc.targetType === 'mcq') {
      if (
        (qSpec.mcqNum !== null && doc.mcqNum === qSpec.mcqNum) ||
        (qSpec.basic && qSpec.basic === String(doc.mcqId || '').toLowerCase())
      ) {
        return {
          score: 10000 - (doc.dupOf ? 30 : 0),
          matchMode: 'mcqNum',
          matchKind: 'num',
          matchedField: doc.fields[0] || null,
          bgRes: null,
        };
      }
    }

    var fieldsToSearch = doc.fields;
    if (doc.isTipBlock && doc.blockId && state && state.tipEdits && state.tipEdits[doc.blockId]) {
      var uTipEdit = state.tipEdits[doc.blockId];
      var liveTipFields = [];
      var liveHead = (doc.tipKind ? doc.tipKind + ' · ' : '') + (uTipEdit.title || '');
      var ltf1 = makeSearchField('tipTitle', liveHead, 600, '');
      var ltf2 = makeSearchField('tipText', uTipEdit.text || '', 450, '');
      if (ltf1) liveTipFields.push(ltf1);
      if (ltf2) liveTipFields.push(ltf2);
      if (liveTipFields.length > 0) fieldsToSearch = liveTipFields;
    } else if (state && state.textEdits) {
      if ((doc.isParaBlock || doc.isHeadingBlock) && doc.slotKey) {
        var editedText = getSlotEditedText(doc.slotKey);
        if (editedText !== null) {
          var lf = makeSearchField(doc.isHeadingBlock ? 'heading' : 'para', editedText, doc.isHeadingBlock ? 580 : 450, '');
          if (lf) fieldsToSearch = [lf];
        }
      } else if (doc.tableMeta) {
        var tm = doc.tableMeta;
        var capEdited = tm.titleKey ? getSlotEditedText(tm.titleKey) : null;
        var anyColEdited = false;
        var liveCols = tm.cols.map(function (c) {
          var ce = getSlotEditedText(c.key);
          if (ce !== null) anyColEdited = true;
          return ce !== null ? ce : c.orig;
        });
        if (capEdited !== null || anyColEdited) {
          var liveCapFields = [];
          var effCap = capEdited !== null ? capEdited : tm.origCaption;
          if (effCap) {
            var lcf = makeSearchField('tableCaption', effCap, 600, '表格：');
            if (lcf) liveCapFields.push(lcf);
          }
          if (liveCols.length > 0) {
            var lcolf = makeSearchField('tableCols', liveCols.join(' / '), 450, '表头：');
            if (lcolf) liveCapFields.push(lcolf);
          }
          if (liveCapFields.length > 0) fieldsToSearch = liveCapFields;
        }
      } else if (Array.isArray(doc.rowCellsMeta) && doc.rowCellsMeta.length > 0) {
        var anyCellEdited = false;
        for (var rci = 0; rci < doc.rowCellsMeta.length; rci++) {
          var rcm = doc.rowCellsMeta[rci];
          if (getSlotEditedText(rcm.slotKey) !== null || getSlotEditedText(rcm.colKey) !== null) {
            anyCellEdited = true;
            break;
          }
        }
        if (anyCellEdited) {
          var liveRowFields = [];
          var liveCleanCells = [];
          for (var rci2 = 0; rci2 < doc.rowCellsMeta.length; rci2++) {
            var rcm2 = doc.rowCellsMeta[rci2];
            var ceText = getSlotEditedText(rcm2.slotKey);
            var effCell = ceText !== null ? ceText : rcm2.origText;
            var ceCol = getSlotEditedText(rcm2.colKey);
            var effCol = ceCol !== null ? ceCol : rcm2.origCol;
            liveCleanCells.push(effCell);
            var rcLabel = rci2 === 0 ? '' : (effCol ? effCol + '：' : '');
            var lrcf = makeSearchField(rci2 === 0 ? 'rowTitle' : 'rowCell', effCell, rci2 === 0 ? 600 : 450, rcLabel);
            if (lrcf) liveRowFields.push(lrcf);
          }
          if (liveCleanCells.length > 1) {
            var lcomb = makeSearchField('rowAll', liveCleanCells.join(' · '), 420, '');
            if (lcomb) liveRowFields.push(lcomb);
          }
          if (liveRowFields.length > 0) fieldsToSearch = liveRowFields;
        }
      }
    }

    var best = null;
    for (var i = 0; i < fieldsToSearch.length; i++) {
      var res = matchField(fieldsToSearch[i], qSpec);
      if (res && (!best || res.score > best.score)) {
        best = res;
      }
    }
    if (!best) return null;
    return {
      score: best.score - (doc.dupOf ? 30 : 0),
      matchMode: best.mode,
      matchKind: best.field.kind,
      matchedField: best.field,
      bgRes: best.bgRes || null,
    };
  }

  function collectUserNoteHits(qSpec) {
    var out = [];
    if (!state || !state.notes || typeof state.notes !== 'object') return out;
    var keys = Object.keys(state.notes);
    for (var i = 0; i < keys.length; i++) {
      var targetKey = keys[i];
      var list = state.notes[targetKey];
      if (!Array.isArray(list) || list.length === 0) continue;
      var meta = globalBlockMeta.get(targetKey) || globalUnitMeta.get(targetKey);
      if (!meta) continue;
      var isBlock = globalBlockMeta.has(targetKey);
      for (var j = 0; j < list.length; j++) {
        var n = list[j];
        if (!n) continue;
        var nFields = [];
        var qTxt = n.anchorText || n.quote || '';
        var cTxt = n.text || n.content || '';
        var nf1 = makeSearchField('noteTitle', qTxt, 440, '笔记「引文」：');
        var nf2 = makeSearchField('noteText', cTxt, 380, '手账：');
        if (nf1) nFields.push(nf1);
        if (nf2) nFields.push(nf2);
        var best = null;
        for (var f = 0; f < nFields.length; f++) {
          var res = matchField(nFields[f], qSpec);
          if (res && (!best || res.score > best.score)) best = res;
        }
        if (best) {
          out.push({
            key: 'note:' + targetKey + ':' + (n.id || j),
            category: 'knowledge',
            targetType: isBlock ? 'block' : 'unit',
            typeBadge: '手账笔记',
            typeClass: 'is-note',
            sectionId: meta.sectionId,
            sectionTitle: meta.sectionTitle,
            sectionOrder: meta.sectionOrder,
            docOrder: 90000 + j,
            unitId: meta.unitId,
            unitTitle: meta.unitTitle,
            blockId: isBlock ? targetKey : null,
            score: best.score,
            matchMode: best.mode,
            matchKind: best.field.kind,
            matchedField: best.field,
            bgRes: best.bgRes || null,
          });
        }
      }
    }
    return out;
  }

  function runGlobalSearch(rawQuery) {
    var qSpec = buildQuerySpec(rawQuery);
    if (!qSpec.raw) {
      searchResults = [];
      searchFilteredResults = [];
      searchActiveIdx = 0;
      return [];
    }

    var hits = [];
    var sectionsOrder = (manifest && Array.isArray(manifest.sections)) ? manifest.sections : [];
    for (var s = 0; s < sectionsOrder.length; s++) {
      var secId = sectionsOrder[s].id;
      if (!sectionCache.has(secId)) continue;
      var docs = ensureSectionSearchDocs(secId, sectionCache.get(secId));
      for (var d = 0; d < docs.length; d++) {
        var doc = docs[d];
        var m = evaluateDocMatch(doc, qSpec);
        if (!m) continue;
        hits.push({
          key: doc.key,
          category: doc.category,
          targetType: doc.targetType,
          typeBadge: doc.typeBadge,
          typeClass: doc.typeClass,
          sectionId: doc.sectionId,
          sectionTitle: doc.sectionTitle,
          sectionOrder: doc.sectionOrder,
          docOrder: doc.docOrder,
          unitId: doc.unitId,
          unitTitle: doc.unitTitle,
          blockId: doc.blockId || null,
          rowId: doc.rowId || null,
          pkId: doc.pkId || null,
          mcqId: doc.mcqId || null,
          displayNum: doc.displayNum || '',
          stemPreview: doc.stemPreview || '',
          score: m.score,
          matchMode: m.matchMode,
          matchKind: m.matchKind,
          matchedField: m.matchedField,
          bgRes: m.bgRes,
        });
      }
    }

    var noteHits = collectUserNoteHits(qSpec);
    for (var ni = 0; ni < noteHits.length; ni++) hits.push(noteHits[ni]);

    hits.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      if (a.sectionOrder !== b.sectionOrder) return a.sectionOrder - b.sectionOrder;
      return a.docOrder - b.docOrder;
    });

    // Pre-build snippet HTML for top displayed candidates (plus any category-specific top hits)
    var snippetBuilt = 0;
    for (var hi = 0; hi < hits.length; hi++) {
      if (snippetBuilt < 120) {
        hits[hi].snippetHtml = buildSnippetHtml(hits[hi], qSpec);
        snippetBuilt++;
      } else {
        hits[hi]._qSpec = qSpec;
      }
    }

    searchResults = hits;
    applySearchCategoryFilter();
    return hits;
  }

  function applySearchCategoryFilter() {
    if (searchCategory === 'all') {
      searchFilteredResults = searchResults.slice();
    } else {
      searchFilteredResults = searchResults.filter(function (h) {
        return h.category === searchCategory;
      });
    }
    if (searchActiveIdx >= searchFilteredResults.length) {
      searchActiveIdx = 0;
    }
  }

  function positionSearchDropdown() {
    if (!searchDropdown || !searchInput) return;
    var rect = searchInput.getBoundingClientRect ? searchInput.getBoundingClientRect() : { bottom: 52, right: 480 };
    var topPx = Math.max(8, Math.round((rect.bottom || 52) + 6));
    searchDropdown.style.top = topPx + 'px';
    var vw = window.innerWidth || 1024;
    if (vw <= 720) {
      searchDropdown.style.left = '12px';
      searchDropdown.style.right = '12px';
      searchDropdown.style.width = 'auto';
    } else {
      var rightPx = Math.max(12, Math.round(vw - (rect.right || vw - 16)));
      searchDropdown.style.left = 'auto';
      searchDropdown.style.right = rightPx + 'px';
      searchDropdown.style.width = '';
    }
  }

  function openSearchDropdown() {
    if (!searchDropdown) return;
    searchDropdownOpen = true;
    positionSearchDropdown();
    searchDropdown.classList.add('show');
    renderSearchDropdown();
  }

  function closeSearchDropdown() {
    searchDropdownOpen = false;
    if (searchDropdown) {
      searchDropdown.classList.remove('show');
    }
  }

  function renderSearchDropdown() {
    if (!searchDropdown) return;
    var trimmed = searchQuery.trim();
    if (!trimmed) {
      closeSearchDropdown();
      return;
    }

    var counts = { all: searchResults.length, mcq: 0, knowledge: 0, paikeng: 0 };
    for (var i = 0; i < searchResults.length; i++) {
      var cat = searchResults[i].category;
      if (cat === 'mcq') counts.mcq++;
      else if (cat === 'paikeng') counts.paikeng++;
      else counts.knowledge++;
    }

    var cats = [
      { key: 'all', label: '全部', n: counts.all },
      { key: 'mcq', label: '选择题', n: counts.mcq },
      { key: 'knowledge', label: '知识点', n: counts.knowledge },
      { key: 'paikeng', label: '排坑', n: counts.paikeng },
    ];

    var catsHtml = cats.map(function (c) {
      var act = searchCategory === c.key ? ' active' : '';
      return (
        '<button type="button" class="gj-sd-cat' + act + '" data-gj-scat="' + c.key + '">' +
          '<span>' + c.label + '</span>' +
          '<span class="gj-sd-cat-n">' + c.n + '</span>' +
        '</button>'
      );
    }).join('');

    var loadingBadge = allSectionsLoading
      ? '<span class="gj-sd-loading">正在加载全部 7 板块检索…</span>'
      : '';

    var listHtml = '';
    if (allSectionsLoading && searchFilteredResults.length === 0) {
      listHtml =
        '<div class="gj-sd-empty">' +
          '<div>正在加载全部 7 板块检索…</div>' +
          '<div class="gj-sd-empty-sub">首次检索会并发缓存全部板块，后续毫秒级响应</div>' +
        '</div>';
    } else if (searchFilteredResults.length === 0) {
      listHtml =
        '<div class="gj-sd-empty">' +
          '<div>未找到与「' + esc(trimmed) + '」相关的内容</div>' +
          '<div class="gj-sd-empty-sub">可尝试缩短关键词、输入题号（如 T050）或切换上方分类</div>' +
        '</div>';
    } else {
      var limit = Math.min(SEARCH_MAX_DISPLAY, searchFilteredResults.length);
      var rowsHtml = [];
      for (var r = 0; r < limit; r++) {
        var hit = searchFilteredResults[r];
        if (!hit.snippetHtml && hit._qSpec) {
          hit.snippetHtml = buildSnippetHtml(hit, hit._qSpec);
        }
        var isAct = r === searchActiveIdx;
        rowsHtml.push(
          '<button type="button" class="gj-sd-item' + (isAct ? ' is-active' : '') + '" role="option" aria-selected="' + (isAct ? 'true' : 'false') + '" data-gj-sidx="' + r + '">' +
            '<div class="gj-sd-meta">' +
              '<span class="gj-sd-sec">' + esc(hit.sectionTitle) + '</span>' +
              '<span class="gj-sd-type ' + esc(hit.typeClass) + '">' + esc(hit.typeBadge) + '</span>' +
              (hit.unitTitle ? '<span class="gj-sd-unit">' + esc(hit.unitTitle) + '</span>' : '') +
            '</div>' +
            '<div class="gj-sd-snippet">' + (hit.snippetHtml || '') + '</div>' +
          '</button>'
        );
      }
      listHtml = rowsHtml.join('');
      if (searchFilteredResults.length > limit) {
        listHtml += '<div class="gj-sd-more">已显示前 ' + limit + ' 条最相关结果（共 ' + searchFilteredResults.length + ' 条）</div>';
      }
    }

    searchDropdown.innerHTML =
      '<div class="gj-sd-head">' +
        '<div class="gj-sd-summary">' +
          '<span>共找到 <b>' + counts.all + '</b> 条</span>' +
          loadingBadge +
        '</div>' +
        '<div class="gj-sd-cats">' + catsHtml + '</div>' +
      '</div>' +
      '<div class="gj-sd-list" id="gjSearchList">' + listHtml + '</div>' +
      '<div class="gj-sd-foot"><span>↑↓ 切换 · Enter 直达 · Esc 关闭</span><span>跨 7 板块全局检索</span></div>';
  }

  function updateSearchActiveItemUI() {
    if (!searchDropdown) return;
    var items = searchDropdown.querySelectorAll('.gj-sd-item');
    for (var i = 0; i < items.length; i++) {
      var active = i === searchActiveIdx;
      items[i].classList.toggle('is-active', active);
      items[i].setAttribute('aria-selected', active ? 'true' : 'false');
      if (active && typeof items[i].scrollIntoView === 'function') {
        items[i].scrollIntoView({ block: 'nearest' });
      }
    }
  }

  function applyJumpFlash(targetEl) {
    clearTimeout(jumpFlashTimer);
    if (lastJumpFlashEl && lastJumpFlashEl !== targetEl) {
      lastJumpFlashEl.classList.remove('gj-jump-flash');
    }
    if (!targetEl) {
      lastJumpFlashEl = null;
      return;
    }
    targetEl.classList.remove('gj-jump-flash');
    try { void targetEl.offsetWidth; } catch (e) {}
    targetEl.classList.add('gj-jump-flash');
    lastJumpFlashEl = targetEl;
    if (typeof targetEl.scrollIntoView === 'function') {
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    jumpFlashTimer = setTimeout(function () {
      if (targetEl) targetEl.classList.remove('gj-jump-flash');
      if (lastJumpFlashEl === targetEl) lastJumpFlashEl = null;
    }, 1800);
  }

  async function jumpToSearchResult(hit) {
    if (!hit || !hit.sectionId) return false;
    var myJump = ++jumpSeq;
    closeAllPopovers();

    var desiredView = hit.targetType === 'mcq' ? activeView : 'unit';
    var viewChanged = desiredView !== activeView;
    if (viewChanged) {
      activeView = desiredView;
      state.ui.view = activeView;
      saveState(true);
    }

    var sectionSwitched = hit.sectionId !== activeSectionId || !activeSectionData;
    if (sectionSwitched) {
      await selectSection(hit.sectionId, false, { skipInitialRender: true });
      if (myJump !== jumpSeq) return false;
      if (activeSectionId !== hit.sectionId || !activeSectionData) return false;
    }

    var needRender = sectionSwitched || viewChanged;

    if (hit.targetType === 'mcq') {
      var q = mcqMap.get(hit.mcqId);
      if (q && hit.matchKind === 'exp' && !state.mcqs[q.id] && !mcqPeekExp.has(q.id)) {
        mcqPeekExp.add(q.id);
        needRender = true;
      }
      if (activeView === 'quiz') {
        if (q && q.dupOf && !showDuplicates) {
          showDuplicates = true;
          needRender = true;
        }
        if (q && quizFilter !== 'all') {
          var qSt = state.mcqs[q.id];
          var hiddenByFilter =
            (quizFilter === 'todo' && !!qSt) ||
            (quizFilter === 'wrong' && !(qSt && !qSt.ok)) ||
            (quizFilter === 'multi' && q.qType !== '多选');
          if (hiddenByFilter) {
            quizFilter = 'all';
            needRender = true;
          }
        }
      } else {
        var mcqUnitId = (hit.unitId && unitMap.has(hit.unitId)) ? hit.unitId : '__orphan__';
        if (!openUnits.has(mcqUnitId)) {
          openUnits.add(mcqUnitId);
          if (mcqUnitId !== '__orphan__') {
            state.ui.unitId = mcqUnitId;
            saveState(true);
          }
          needRender = true;
        }
      }
    } else {
      if (hit.unitId && unitMap.has(hit.unitId)) {
        if (!openUnits.has(hit.unitId)) {
          openUnits.add(hit.unitId);
          state.ui.unitId = hit.unitId;
          saveState(true);
          needRender = true;
        }
        if (globalEditMode) {
          setGlobalEditMode(false, { silent: true });
          needRender = true;
        }
      }
    }

    if (needRender) {
      renderMain();
    }

    var targetEl = null;
    if (hit.targetType === 'mcq') {
      targetEl = contentRoot.querySelector('[data-gj-mcq="' + cssEsc(hit.mcqId) + '"]');
    } else if (hit.targetType === 'row') {
      targetEl = contentRoot.querySelector('tr[data-gj-row="' + cssEsc(hit.rowId) + '"]');
      if (!targetEl && hit.blockId) {
        targetEl = contentRoot.querySelector('[data-gj-block="' + cssEsc(hit.blockId) + '"]');
      }
    } else if (hit.targetType === 'block') {
      targetEl = contentRoot.querySelector('[data-gj-block="' + cssEsc(hit.blockId) + '"]');
    } else if (hit.targetType === 'paikeng') {
      targetEl = contentRoot.querySelector('[data-gj-pk-id="' + cssEsc(hit.pkId) + '"]');
    } else if (hit.targetType === 'unit') {
      targetEl = contentRoot.querySelector('[data-gj-unit="' + cssEsc(hit.unitId) + '"]');
    }

    if (!targetEl && !needRender) {
      renderMain();
      if (hit.targetType === 'mcq') targetEl = contentRoot.querySelector('[data-gj-mcq="' + cssEsc(hit.mcqId) + '"]');
      else if (hit.targetType === 'row') targetEl = contentRoot.querySelector('tr[data-gj-row="' + cssEsc(hit.rowId) + '"]');
      else if (hit.targetType === 'block') targetEl = contentRoot.querySelector('[data-gj-block="' + cssEsc(hit.blockId) + '"]');
      else if (hit.targetType === 'paikeng') targetEl = contentRoot.querySelector('[data-gj-pk-id="' + cssEsc(hit.pkId) + '"]');
      else if (hit.targetType === 'unit') targetEl = contentRoot.querySelector('[data-gj-unit="' + cssEsc(hit.unitId) + '"]');
    }

    applyJumpFlash(targetEl);
    return !!targetEl;
  }

  function triggerAutoJumpIfReady(trimmed) {
    if (!trimmed || searchComposing || searchQuery.trim() !== trimmed) return;
    if (allSectionsLoading && !allSectionsLoaded) {
      pendingAutoJumpQuery = trimmed;
      return;
    }
    if (searchResults.length === 0) return;
    var topHit = searchResults[0];
    var autoKey = trimmed + '|' + topHit.key;
    if (autoKey === lastAutoJumpedKey) return;
    lastAutoJumpedKey = autoKey;
    jumpToSearchResult(topHit);
    if (searchResults.length === 1) {
      closeSearchDropdown();
    }
  }

  function handleGlobalSearchInput() {
    searchQuery = searchInput ? searchInput.value : '';
    if (searchClear) searchClear.classList.toggle('show', searchQuery.length > 0);
    if (searchComposing) return;

    var trimmed = searchQuery.trim();
    clearTimeout(searchDebounceTimer);
    pendingAutoJumpQuery = '';

    if (!trimmed) {
      searchResults = [];
      searchFilteredResults = [];
      searchActiveIdx = 0;
      searchCategory = 'all';
      lastAutoJumpedKey = '';
      closeSearchDropdown();
      return;
    }

    searchCategory = 'all';
    searchActiveIdx = 0;
    ensureAllSectionsLoaded();
    runGlobalSearch(trimmed);
    openSearchDropdown();

    searchDebounceTimer = setTimeout(function () {
      triggerAutoJumpIfReady(trimmed);
    }, 340);
  }

  function updateGlobalEditButtonUI() {
    if (!globalEditBtn) return;
    globalEditBtn.classList.toggle('is-active', globalEditMode);
    globalEditBtn.setAttribute('aria-pressed', globalEditMode ? 'true' : 'false');
    globalEditBtn.textContent = globalEditMode ? '✓ 完成编辑' : '✎ 调挖空';
    globalEditBtn.title = globalEditMode
      ? '退出调挖空与改字模式，恢复正常学习'
      : '全局开关调挖空与改字编辑模式';
  }

  function setGlobalEditMode(nextOn, opts) {
    var target = !!nextOn;
    var silent = !!(opts && opts.silent);
    var switchedFromQuiz = false;

    if (target) {
      closeAllPopovers();
      if (drawMode) setDrawMode(false, { silent: true });
      if (activeView === 'quiz') {
        activeView = 'unit';
        state.ui.view = 'unit';
        saveState(true);
        switchedFromQuiz = true;
      }
      globalEditMode = true;
    } else {
      globalEditMode = false;
      editingTextSlots.clear();
      editingTipBlocks.clear();
      if (overridesDirty) saveBlankOverrides(true);
    }

    updateGlobalEditButtonUI();
    if (!silent) {
      if (switchedFromQuiz) {
        renderMain();
      } else if (activeSectionData && activeView === 'unit') {
        renderUnitView();
        updateSectionBar();
        updateGlobalStats();
      }
    }
  }

  // ===== Per-Unit Freehand Drawing Brush & Eraser Engine =====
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
    path.setAttribute('class', 'gj-draw-path' + (alpha < 0.99 ? ' is-hl-stroke' : ''));
    path.setAttribute('data-gj-stroke-id', stroke.id);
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
    var targetSvg = svgEl || (contentRoot ? contentRoot.querySelector('.gj-draw-layer[data-gj-draw-unit="' + cssEsc(unitId) + '"]') : null);
    if (!targetSvg) return;
    var dims = getLayerDimensions(targetSvg);
    targetSvg.setAttribute('viewBox', '0 0 ' + r1(dims.w) + ' ' + r1(dims.h));
    while (targetSvg.firstChild) targetSvg.removeChild(targetSvg.firstChild);
    var strokes = (state && state.drawings && Array.isArray(state.drawings[unitId])) ? state.drawings[unitId] : [];
    for (var i = 0; i < strokes.length; i++) {
      targetSvg.appendChild(createStrokePathEl(strokes[i], dims.w, dims.h));
    }
  }

  function ensureDrawResizeObserver() {
    if (drawResizeObserver || typeof ResizeObserver === 'undefined') return drawResizeObserver;
    drawResizeObserver = new ResizeObserver(function (entries) {
      for (var i = 0; i < entries.length; i++) {
        var bodyEl = entries[i].target;
        var svgEl = bodyEl ? bodyEl.querySelector('.gj-draw-layer[data-gj-draw-unit]') : null;
        if (svgEl && svgEl.dataset && svgEl.dataset.gjDrawUnit) {
          if (drawSession && drawSession.svgEl === svgEl) continue;
          renderUnitDrawLayer(svgEl.dataset.gjDrawUnit, svgEl);
        }
      }
    });
    return drawResizeObserver;
  }

  function syncAllDrawLayers() {
    if (drawResizeObserver) {
      drawObservedBodies.forEach(function (el) {
        try { drawResizeObserver.unobserve(el); } catch (e) {}
      });
      drawObservedBodies.clear();
    }
    if (!contentRoot) return;
    var layers = contentRoot.querySelectorAll('.gj-draw-layer[data-gj-draw-unit]');
    var obs = layers.length > 0 ? ensureDrawResizeObserver() : null;
    for (var i = 0; i < layers.length; i++) {
      var svgEl = layers[i];
      var uid = svgEl.dataset.gjDrawUnit;
      if (!uid) continue;
      renderUnitDrawLayer(uid, svgEl);
      if (obs && svgEl.parentElement) {
        try {
          obs.observe(svgEl.parentElement);
          drawObservedBodies.add(svgEl.parentElement);
        } catch (e) {}
      }
    }
    updateDrawToolbarUI();
  }

  function hasUnitDrawings(uid) {
    return !!(uid && state && state.drawings && Array.isArray(state.drawings[uid]) && state.drawings[uid].length > 0);
  }

  function resolveTargetDrawUnitId() {
    if (lastDrawnUnitId && openUnits.has(lastDrawnUnitId) && hasUnitDrawings(lastDrawnUnitId)) {
      return lastDrawnUnitId;
    }
    if (contentRoot) {
      var layers = contentRoot.querySelectorAll('.gj-draw-layer[data-gj-draw-unit]');
      var bestUid = '';
      var bestDist = Infinity;
      var midY = (window.innerHeight || 800) * 0.4;
      for (var i = 0; i < layers.length; i++) {
        var uid = layers[i].dataset.gjDrawUnit;
        if (!uid || !hasUnitDrawings(uid)) continue;
        var rect = layers[i].getBoundingClientRect ? layers[i].getBoundingClientRect() : null;
        var dist = rect ? Math.abs((rect.top + rect.bottom) * 0.5 - midY) : i;
        if (dist < bestDist) {
          bestDist = dist;
          bestUid = uid;
        }
      }
      if (bestUid) return bestUid;
    }
    if (lastDrawnUnitId && openUnits.has(lastDrawnUnitId)) return lastDrawnUnitId;
    var firstOpen = openUnits.values().next();
    return firstOpen.done ? '' : firstOpen.value;
  }

  function disarmDrawClearConfirm() {
    drawClearConfirmArmed = false;
    clearTimeout(drawClearConfirmTimer);
    drawClearConfirmTimer = null;
    if (drawClearUnitBtn) {
      drawClearUnitBtn.classList.remove('is-confirming');
      drawClearUnitBtn.textContent = '清空本单元';
    }
  }

  function pushDrawUndo(action) {
    drawUndoStack.push(action);
    if (drawUndoStack.length > 80) drawUndoStack.shift();
  }

  function updateDrawToolbarUI() {
    if (drawToggleBtn) {
      drawToggleBtn.classList.toggle('is-active', drawMode);
      drawToggleBtn.setAttribute('aria-pressed', drawMode ? 'true' : 'false');
      drawToggleBtn.title = drawMode
        ? '退出画笔模式，恢复正常阅读与填词'
        : '开启画笔涂鸦与橡皮擦，在讲义上圈画重点';
    }
    if (drawToolbarEl) {
      drawToolbarEl.hidden = !drawMode;
    }
    if (document.body) {
      document.body.classList.toggle('gj-draw-active', drawMode);
      document.body.classList.toggle('gj-draw-tool-pen', drawMode && drawTool === 'pen');
      document.body.classList.toggle('gj-draw-tool-eraser', drawMode && drawTool === 'eraser');
    }
    if (drawToolbarEl) {
      var toolBtns = drawToolbarEl.querySelectorAll('[data-gj-draw-tool]');
      for (var i = 0; i < toolBtns.length; i++) {
        var tActive = toolBtns[i].dataset.gjDrawTool === drawTool;
        toolBtns[i].classList.toggle('is-active', tActive);
        toolBtns[i].setAttribute('aria-pressed', tActive ? 'true' : 'false');
      }
      var colorBtns = drawToolbarEl.querySelectorAll('[data-gj-draw-color]');
      for (var j = 0; j < colorBtns.length; j++) {
        var cActive = colorBtns[j].dataset.gjDrawColor === drawColorId;
        colorBtns[j].classList.toggle('is-active', cActive);
        colorBtns[j].setAttribute('aria-pressed', cActive ? 'true' : 'false');
      }
      var widthBtns = drawToolbarEl.querySelectorAll('[data-gj-draw-width]');
      for (var k = 0; k < widthBtns.length; k++) {
        var wActive = widthBtns[k].dataset.gjDrawWidth === drawWidthId;
        widthBtns[k].classList.toggle('is-active', wActive);
        widthBtns[k].setAttribute('aria-pressed', wActive ? 'true' : 'false');
      }
    }
    var targetUid = resolveTargetDrawUnitId();
    var targetHasStrokes = hasUnitDrawings(targetUid);
    if (drawUndoBtn) {
      drawUndoBtn.disabled = drawUndoStack.length === 0 && !targetHasStrokes;
    }
    if (drawClearUnitBtn) {
      drawClearUnitBtn.disabled = !targetHasStrokes;
      if (!targetHasStrokes && drawClearConfirmArmed) disarmDrawClearConfirm();
    }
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

  function setDrawMode(nextOn, opts) {
    var target = !!nextOn;
    var silent = !!(opts && opts.silent);
    var switchedFromQuiz = false;
    var exitedGlobalEdit = false;

    if (target) {
      closeSearchDropdown();
      closeAllPopovers();
      if (globalEditMode) {
        setGlobalEditMode(false, { silent: true });
        exitedGlobalEdit = true;
      }
      if (activeView === 'quiz') {
        activeView = 'unit';
        state.ui.view = 'unit';
        saveState(true);
        switchedFromQuiz = true;
      }
      drawMode = true;
    } else {
      cancelActiveDrawSession();
      disarmDrawClearConfirm();
      drawMode = false;
    }

    updateDrawToolbarUI();
    if (!silent) {
      if (switchedFromQuiz) {
        renderMain();
      } else if (exitedGlobalEdit && activeSectionData && activeView === 'unit') {
        renderUnitView();
        updateSectionBar();
        updateGlobalStats();
      } else if (target) {
        syncAllDrawLayers();
      }
    }
  }

  function eraseAtSegment(sess, ax, ay, bx, by) {
    var uid = sess.unitId;
    var list = (state.drawings && Array.isArray(state.drawings[uid])) ? state.drawings[uid] : null;
    if (!list || list.length === 0) return;
    for (var i = list.length - 1; i >= 0; i--) {
      if (strokeHitsEraser(list[i], ax, ay, bx, by, sess.w, sess.h)) {
        var removed = list.splice(i, 1)[0];
        sess.erasedEntries.push({ index: i, stroke: removed });
        var pEl = sess.svgEl.querySelector('[data-gj-stroke-id="' + cssEsc(removed.id) + '"]');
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
    var svgEl = e.target && e.target.closest ? e.target.closest('.gj-draw-layer[data-gj-draw-unit]') : null;
    if (!svgEl) return;
    var unitId = svgEl.dataset.gjDrawUnit;
    if (!unitId) return;

    e.preventDefault();
    disarmDrawClearConfirm();
    cancelActiveDrawSession();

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
        if (state.drawings && Array.isArray(state.drawings[sess.unitId]) && state.drawings[sess.unitId].length === 0) {
          delete state.drawings[sess.unitId];
        }
        pushDrawUndo({ type: 'erase', unitId: sess.unitId, entries: sess.erasedEntries });
        lastDrawnUnitId = sess.unitId;
        saveState();
        updateDrawToolbarUI();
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
    if (!state.drawings || typeof state.drawings !== 'object') state.drawings = {};
    if (!Array.isArray(state.drawings[sess.unitId])) state.drawings[sess.unitId] = [];
    if (state.drawings[sess.unitId].length >= 400) {
      state.drawings[sess.unitId].shift();
    }
    state.drawings[sess.unitId].push(sess.stroke);
    pushDrawUndo({ type: 'add', unitId: sess.unitId, stroke: sess.stroke });
    lastDrawnUnitId = sess.unitId;
    renderUnitDrawLayer(sess.unitId, sess.svgEl);
    saveState();
    updateDrawToolbarUI();
  }

  function undoDrawAction() {
    disarmDrawClearConfirm();
    if (!state.drawings || typeof state.drawings !== 'object') state.drawings = {};

    if (drawUndoStack.length > 0) {
      var act = drawUndoStack.pop();
      var uid = act.unitId;
      if (act.type === 'add') {
        var listA = Array.isArray(state.drawings[uid]) ? state.drawings[uid] : [];
        var idx = -1;
        for (var i = listA.length - 1; i >= 0; i--) {
          if (listA[i].id === act.stroke.id) { idx = i; break; }
        }
        if (idx !== -1) listA.splice(idx, 1);
        if (listA.length === 0) delete state.drawings[uid];
        else state.drawings[uid] = listA;
      } else if (act.type === 'erase') {
        var listE = Array.isArray(state.drawings[uid]) ? state.drawings[uid].slice() : [];
        var entries = (act.entries || []).slice().sort(function (a, b) { return a.index - b.index; });
        for (var j = 0; j < entries.length; j++) {
          var insIdx = Math.max(0, Math.min(listE.length, entries[j].index));
          listE.splice(insIdx, 0, entries[j].stroke);
        }
        if (listE.length > 0) state.drawings[uid] = listE;
      } else if (act.type === 'clear') {
        if (Array.isArray(act.strokes) && act.strokes.length > 0) {
          state.drawings[uid] = act.strokes.slice();
        }
      }
      renderUnitDrawLayer(uid);
      saveState();
      updateDrawToolbarUI();
      return;
    }

    var fallbackUid = resolveTargetDrawUnitId();
    if (fallbackUid && hasUnitDrawings(fallbackUid)) {
      state.drawings[fallbackUid].pop();
      if (state.drawings[fallbackUid].length === 0) delete state.drawings[fallbackUid];
      renderUnitDrawLayer(fallbackUid);
      saveState();
      updateDrawToolbarUI();
    }
  }

  function clearCurrentUnitDrawings() {
    var uid = resolveTargetDrawUnitId();
    if (!uid || !hasUnitDrawings(uid)) {
      disarmDrawClearConfirm();
      showToast('当前单元暂无涂鸦');
      return;
    }
    if (!drawClearConfirmArmed) {
      drawClearConfirmArmed = true;
      if (drawClearUnitBtn) {
        drawClearUnitBtn.classList.add('is-confirming');
        drawClearUnitBtn.textContent = '确认清空？';
      }
      clearTimeout(drawClearConfirmTimer);
      drawClearConfirmTimer = setTimeout(disarmDrawClearConfirm, 4000);
      showToast('再次点击确认清空本单元涂鸦（Ctrl+Z 可撤销）', 2600);
      return;
    }
    disarmDrawClearConfirm();
    var oldStrokes = state.drawings[uid].slice();
    delete state.drawings[uid];
    pushDrawUndo({ type: 'clear', unitId: uid, strokes: oldStrokes });
    renderUnitDrawLayer(uid);
    saveState();
    updateDrawToolbarUI();
    showToast('已清空本单元涂鸦（Ctrl+Z 可撤销）');
  }

  function renderUnitXhHeaderActionsHtml(uid, hasBlanks) {
    if (globalEditMode) {
      return '';
    }
    var html = '';
    if (hasBlanks) {
      html +=
        '<button class="mini-btn primary" type="button" data-gj-unit-grade-blanks="' + esc(uid) + '">核对本单元填空</button>' +
        '<button class="mini-btn" type="button" data-gj-unit-reveal-blanks="' + esc(uid) + '">全部看答案</button>' +
        '<button class="mini-btn" type="button" data-gj-unit-clear-blanks="' + esc(uid) + '">隐藏重练</button>';
    }
    html += '<button class="mini-btn gj-note-add-btn" type="button" data-gj-unit-add-note="' + esc(uid) + '" title="给本单元写一条手账总结笔记">+ 记笔记</button>';
    return html;
  }

  function renderUnitXhRibbonHtml(uid) {
    if (!globalEditMode) return '';
    var hasOv = unitHasBlankOverrides(uid);
    var syncInfo = getOverridesSyncBadgeInfo();
    return (
      '<div class="gj-be-ribbon" data-gj-be-ribbon="' + esc(uid) + '">' +
        '<span>调挖空 / 改字模式：点 <b>×</b> 取消挖空 · 点 <b>+</b> 恢复原挖空 · 拖选正文或表格文字设为新挖空 · 点 <b>✎ 改字</b> 修改文本</span>' +
        '<span class="gj-be-ribbon-actions">' +
          '<span class="gj-be-sync' + (syncInfo.cls ? (' ' + syncInfo.cls) : '') + '">' + esc(syncInfo.text) + '</span>' +
          '<button class="mini-btn gj-be-reset-btn" type="button" data-gj-unit-reset-overrides="' + esc(uid) + '"' + (hasOv ? '' : ' disabled') + '>恢复本单元默认</button>' +
          '<button class="mini-btn gj-be-done-btn" type="button" data-gj-exit-global-edit="1">✓ 完成编辑</button>' +
        '</span>' +
      '</div>'
    );
  }

  function renderUnitXhSectionHtml(u, stats) {
    var blocks = Array.isArray(u.blocks) ? u.blocks : [];
    if (blocks.length === 0) return '';
    var hasBlanks = stats.blanksTotal > 0;
    var actionsHtml = renderUnitXhHeaderActionsHtml(u.id, hasBlanks);
    var blocksHtml = blocks.map(function (b) {
      return '<div class="gj-block-wrap">' + renderBlockHtml(b.id) + '</div>';
    }).join('');
    return (
      '<section class="gj-sub gj-sub-xh" data-gj-unit-xh="' + esc(u.id) + '">' +
        '<div class="gj-sub-head">' +
          '<div class="gj-sub-title"><span class="gj-sub-dot"></span><span>消化清单</span></div>' +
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
    var isEditing = globalEditMode;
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
              '<div class="gj-sub-title"><span class="gj-sub-dot"></span><span>排坑手册</span></div>' +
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
      '<section class="gj-unit-card' + (isOpen ? ' is-open' : '') + (isEditing ? ' is-editing-blanks gj-mode-blank' : '') + '" data-gj-unit-card="' + esc(u.id) + '" data-gj-unit="' + esc(u.id) + '">' +
        '<button type="button" class="gj-unit-head" data-gj-unit-toggle="' + esc(u.id) + '" aria-expanded="' + (isOpen ? 'true' : 'false') + '">' +
          '<div class="gj-unit-head-left">' +
            '<h2 class="gj-unit-title">' + esc(u.title || '') + '</h2>' +
          '</div>' +
          '<div class="gj-unit-head-right">' +
            '<div class="gj-unit-mini-stats" data-gj-unit-stats="' + esc(u.id) + '">' + miniStats + '</div>' +
            '<span class="gj-unit-chevron" aria-hidden="true">▼</span>' +
          '</div>' +
        '</button>' +
        '<div class="gj-unit-body" data-gj-unit-body="' + esc(u.id) + '">' + bodyHtml +
          (isOpen ? '<svg class="gj-draw-layer" data-gj-draw-unit="' + esc(u.id) + '" aria-hidden="true"></svg>' : '') +
        '</div>' +
      '</section>'
    );
  }

  function renderUnitView() {
    var units = [];
    unitMap.forEach(function (u) { units.push(u); });

    var orphans = getOrphanMcqs();

    if (units.length === 0 && orphans.length === 0) {
      contentRoot.innerHTML =
        '<div class="gj-state-card">' +
          '<div class="gj-state-title">本板块暂无学习单元</div>' +
          '<div class="gj-state-desc">当前板块尚未收录单元数据。</div>' +
        '</div>';
      return;
    }

    var lastPartTitle = '';
    var html = units.map(function (u) {
      var prefix = '';
      var pt = typeof u.partTitle === 'string' ? u.partTitle.trim() : '';
      if (pt && pt !== lastPartTitle) {
        prefix = '<div class="gj-part-banner" data-gj-part-unit="' + esc(u.id) + '"><h1 class="gj-part-title">' + esc(pt) + '</h1></div>';
        lastPartTitle = pt;
      }
      return prefix + renderUnitCardHtml(u);
    }).join('');

    if (orphans.length > 0) {
      var orphanId = '__orphan__';
      var isOrphanOpen = openUnits.has(orphanId) || units.length === 0;
      var orphanDone = orphans.filter(function (q) { return state.mcqs[q.id] && state.mcqs[q.id].ok; }).length;
      html +=
        '<section class="gj-unit-card' + (isOrphanOpen ? ' is-open' : '') + '" data-gj-unit-card="' + orphanId + '" data-gj-unit="' + orphanId + '">' +
          '<button type="button" class="gj-unit-head" data-gj-unit-toggle="' + orphanId + '" aria-expanded="' + (isOrphanOpen ? 'true' : 'false') + '">' +
            '<div class="gj-unit-head-left">' +
              '<h2 class="gj-unit-title">本板块拓展 / 通用题组</h2>' +
            '</div>' +
            '<div class="gj-unit-head-right">' +
              '<div class="gj-unit-mini-stats" data-gj-unit-stats="__orphan__"><span class="gj-mini-pill' + (orphanDone >= orphans.length ? ' is-done' : '') + '">选择 ' + orphanDone + '/' + orphans.length + '</span></div>' +
              '<span class="gj-unit-chevron" aria-hidden="true">▼</span>' +
            '</div>' +
          '</button>' +
          '<div class="gj-unit-body" data-gj-unit-body="' + orphanId + '">' +
            (isOrphanOpen
              ? '<section class="gj-sub gj-sub-mcq">' +
                  '<div class="gj-sub-head"><div class="gj-sub-title"><span class="gj-sub-dot"></span><span>讲义未单独分节的专项真题（' + orphans.length + ' 题）</span></div></div>' +
                  orphans.map(renderMcqCardHtml).join('') +
                '</section>' +
                '<svg class="gj-draw-layer" data-gj-draw-unit="' + orphanId + '" aria-hidden="true"></svg>'
              : '') +
          '</div>' +
        '</section>';
    }

    contentRoot.innerHTML = html;
    syncAllDrawLayers();
  }

  function renderQuizView() {
    var allList = [];
    mcqMap.forEach(function (q) { allList.push(q); });
    allList.sort(function (a, b) { return String(a.id).localeCompare(String(b.id)); });

    var dupCount = 0;
    allList.forEach(function (q) { if (q.dupOf) dupCount++; });

    var baseList = allList.filter(function (q) {
      if (!showDuplicates && q.dupOf) return false;
      return true;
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
    var isEditing = globalEditMode;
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
    var counts = { all: 0, todo: 0, wrong: 0, multi: 0 };
    mcqMap.forEach(function (q) {
      if (!showDuplicates && q.dupOf) return;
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

  async function selectSection(sectionId, forceReload, opts) {
    if (!manifest || !Array.isArray(manifest.sections)) return;
    var secMeta = manifest.sections.find(function (s) { return s.id === sectionId; }) || manifest.sections[0];
    if (!secMeta) return;

    activeSectionId = secMeta.id;
    state.ui.section = activeSectionId;
    saveState(true); // UI navigation saved locally without hammering cloud PUT
    renderTabs();
    closeAllPopovers();
    editingTextSlots.clear();
    editingTipBlocks.clear();
    if (overridesDirty) saveBlankOverrides(true);

    var mySeq = ++loadSeq;
    if (!forceReload && sectionCache.has(secMeta.id)) {
      activateLoadedSection(sectionCache.get(secMeta.id), opts);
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
      ensureSectionSearchDocs(secMeta.id, data);
      activateLoadedSection(data, opts);
    } catch (err) {
      if (mySeq !== loadSeq) return;
      showSectionError(secMeta, '网络连接失败，请稍后重试。');
    }
  }

  function activateLoadedSection(data, opts) {
    activeSectionData = data;
    indexSectionData(data);
    openUnits.clear();
    editingTextSlots.clear();
    editingTipBlocks.clear();
    if (state.ui.unitId && unitMap.has(state.ui.unitId)) {
      openUnits.add(state.ui.unitId);
    } else {
      var firstUnit = unitMap.keys().next();
      if (!firstUnit.done) openUnits.add(firstUnit.value);
    }
    if (!(opts && opts.skipInitialRender)) {
      renderMain();
    }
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
        if (node !== root && node.getAttribute && node.getAttribute('data-gj-nl-before') === '1') {
          count += 1;
        }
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
        if (node !== slotEl && node.getAttribute && node.getAttribute('data-gj-nl-before') === '1') {
          count += 1;
        }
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
          var nlNodes = frag.querySelectorAll('[data-gj-nl-before="1"]');
          for (var n = 0; n < nlNodes.length; n++) {
            if (nlNodes[n].previousSibling && nlNodes[n].parentNode) {
              nlNodes[n].parentNode.insertBefore(document.createTextNode('\n'), nlNodes[n]);
            }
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
    if (!meta || !globalEditMode) return;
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
      if (!isOrigBlankDisabled(ob.id)) return false;
      var r = resolveBlankRangeInText(meta.plainText, ob.rawText || ob.answer, ob.start, ob.end, activeBlanks);
      return r && r.start === start && r.end === end;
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
    if (drawMode) return;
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
    var guardSel = 'input, textarea, button, .gj-hl-popover, .gj-pk-popover, .gj-mcq-popover, .gj-be-btn, .gj-nt, .gj-nt-more, .gj-text-editor, .gj-slot-edit-btn';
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
    if (globalEditMode) return;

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
    if (!slotKey || !slotMap.has(slotKey)) return;
    var anchorScope = entry.block.type === 'table' ? (slotKey === entry.parsed.titleKey ? 'table' : 'cell') : 'para';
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

    var noteQuote = (hlQuote || matchedSlotQuote || cleanSelStr).slice(0, 120);
    if (crossesSlots && !slotMeta.plainText.includes(noteQuote)) {
      showToast('请在同一段文字或单元格内划词');
      return;
    }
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
      if (globalEditMode) setGlobalEditMode(false, { silent: true });
      renderUnitView();
    } else if (globalEditMode) {
      setGlobalEditMode(false);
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

  if (globalEditBtn) {
    globalEditBtn.addEventListener('click', function () {
      setGlobalEditMode(!globalEditMode);
    });
  }

  if (drawToggleBtn) {
    drawToggleBtn.addEventListener('click', function () {
      setDrawMode(!drawMode);
    });
  }

  if (drawToolbarEl) {
    drawToolbarEl.addEventListener('click', function (e) {
      var toolBtn = e.target.closest('[data-gj-draw-tool]');
      if (toolBtn) {
        var nextTool = toolBtn.dataset.gjDrawTool === 'eraser' ? 'eraser' : 'pen';
        drawTool = nextTool;
        disarmDrawClearConfirm();
        updateDrawToolbarUI();
        return;
      }
      var colorBtn = e.target.closest('[data-gj-draw-color]');
      if (colorBtn) {
        var cid = colorBtn.dataset.gjDrawColor;
        if (cid && DRAW_COLORS[cid]) {
          drawColorId = cid;
          if (drawTool === 'eraser') drawTool = 'pen';
          disarmDrawClearConfirm();
          updateDrawToolbarUI();
        }
        return;
      }
      var widthBtn = e.target.closest('[data-gj-draw-width]');
      if (widthBtn) {
        var wid = widthBtn.dataset.gjDrawWidth;
        if (wid && DRAW_WIDTHS[wid]) {
          drawWidthId = wid;
          if (drawTool === 'eraser') drawTool = 'pen';
          disarmDrawClearConfirm();
          updateDrawToolbarUI();
        }
        return;
      }
    });
  }
  if (drawUndoBtn) {
    drawUndoBtn.addEventListener('click', function () { undoDrawAction(); });
  }
  if (drawClearUnitBtn) {
    drawClearUnitBtn.addEventListener('click', function () { clearCurrentUnitDrawings(); });
  }
  if (drawDoneBtn) {
    drawDoneBtn.addEventListener('click', function () { setDrawMode(false); });
  }
  if (contentRoot) {
    contentRoot.addEventListener('pointerdown', onDrawPointerDown);
  }
  window.addEventListener('pointermove', onDrawPointerMove);
  window.addEventListener('pointerup', onDrawPointerUp);
  window.addEventListener('pointercancel', onDrawPointerUp);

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
      if (v === 'quiz' && globalEditMode) {
        setGlobalEditMode(false, { silent: true });
      } else {
        editingTextSlots.clear();
        editingTipBlocks.clear();
        if (overridesDirty) saveBlankOverrides(true);
      }
      if (v === 'quiz' && drawMode) {
        setDrawMode(false, { silent: true });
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
        editingTextSlots.clear();
        editingTipBlocks.clear();
        if (overridesDirty) saveBlankOverrides(true);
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

  // Global Search Box & Spotlight Dropdown
  if (searchInput) {
    searchInput.addEventListener('focus', function () {
      ensureAllSectionsLoaded();
      var trimmed = searchInput.value.trim();
      if (trimmed) {
        searchQuery = searchInput.value;
        if (searchClear) searchClear.classList.toggle('show', searchQuery.length > 0);
        runGlobalSearch(trimmed);
        openSearchDropdown();
      }
    });
    searchInput.addEventListener('compositionstart', function () {
      searchComposing = true;
    });
    searchInput.addEventListener('compositionend', function () {
      searchComposing = false;
      handleGlobalSearchInput();
    });
    searchInput.addEventListener('input', handleGlobalSearchInput);
    searchInput.addEventListener('keydown', function (e) {
      if (searchComposing) return;
      var trimmed = searchInput.value.trim();
      if (e.key === 'ArrowDown') {
        if (!trimmed) return;
        e.preventDefault();
        if (!searchDropdownOpen) {
          runGlobalSearch(trimmed);
          openSearchDropdown();
          return;
        }
        var lenDown = Math.min(SEARCH_MAX_DISPLAY, searchFilteredResults.length);
        if (lenDown > 0) {
          searchActiveIdx = (searchActiveIdx + 1) % lenDown;
          updateSearchActiveItemUI();
        }
      } else if (e.key === 'ArrowUp') {
        if (!trimmed || !searchDropdownOpen) return;
        e.preventDefault();
        var lenUp = Math.min(SEARCH_MAX_DISPLAY, searchFilteredResults.length);
        if (lenUp > 0) {
          searchActiveIdx = (searchActiveIdx - 1 + lenUp) % lenUp;
          updateSearchActiveItemUI();
        }
      } else if (e.key === 'Enter') {
        if (!trimmed) return;
        e.preventDefault();
        clearTimeout(searchDebounceTimer);
        pendingAutoJumpQuery = '';
        ensureAllSectionsLoaded().then(function () {
          if (searchInput.value.trim() !== trimmed) return;
          runGlobalSearch(trimmed);
          var chosen = searchFilteredResults[searchActiveIdx] || searchFilteredResults[0] || searchResults[0];
          if (chosen) {
            lastAutoJumpedKey = trimmed + '|' + chosen.key;
            closeSearchDropdown();
            jumpToSearchResult(chosen);
          } else {
            openSearchDropdown();
          }
        });
      } else if (e.key === 'Escape') {
        if (searchDropdownOpen) {
          e.preventDefault();
          closeSearchDropdown();
        }
      }
    });
  }
  if (searchClear) {
    searchClear.addEventListener('click', function () {
      clearTimeout(searchDebounceTimer);
      pendingAutoJumpQuery = '';
      searchQuery = '';
      searchCategory = 'all';
      searchResults = [];
      searchFilteredResults = [];
      searchActiveIdx = 0;
      lastAutoJumpedKey = '';
      if (searchInput) {
        searchInput.value = '';
        searchInput.focus();
      }
      searchClear.classList.remove('show');
      closeSearchDropdown();
    });
  }
  if (searchDropdown) {
    searchDropdown.addEventListener('mousedown', function (e) {
      e.stopPropagation();
      if (e.target && e.target.closest && e.target.closest('button')) {
        e.preventDefault();
      }
    });
    searchDropdown.addEventListener('click', function (e) {
      var catBtn = e.target && e.target.closest ? e.target.closest('[data-gj-scat]') : null;
      if (catBtn) {
        var nextCat = catBtn.dataset.gjScat;
        if (nextCat && nextCat !== searchCategory) {
          searchCategory = nextCat;
          searchActiveIdx = 0;
          applySearchCategoryFilter();
          renderSearchDropdown();
        }
        return;
      }
      var itemBtn = e.target && e.target.closest ? e.target.closest('[data-gj-sidx]') : null;
      if (itemBtn) {
        var idx = Number(itemBtn.dataset.gjSidx);
        var hit = searchFilteredResults[idx];
        if (hit) {
          clearTimeout(searchDebounceTimer);
          pendingAutoJumpQuery = '';
          lastAutoJumpedKey = searchQuery.trim() + '|' + hit.key;
          closeSearchDropdown();
          jumpToSearchResult(hit);
        }
      }
    });
  }
  window.addEventListener('resize', function () {
    if (searchDropdownOpen) positionSearchDropdown();
    if (activeView === 'unit') syncAllDrawLayers();
  });

  // Reset progress
  if (btnReset) {
    btnReset.addEventListener('click', function () {
      if (!confirm('确定清空「公共基础知识」的全部作答记录吗？（重点高亮、手账笔记、涂鸦与个人批注将保留）')) return;
      var preservedHl = state.hl || {};
      var preservedNotes = state.notes || {};
      var preservedMcqMarks = state.mcqMarks || {};
      var preservedTipEdits = state.tipEdits || {};
      var preservedTextEdits = state.textEdits || {};
      var preservedDrawings = state.drawings || {};
      var preservedUi = state.ui || { section: activeSectionId, view: activeView, unitId: '' };
      state = emptyState();
      state.hl = preservedHl;
      state.notes = preservedNotes;
      state.mcqMarks = preservedMcqMarks;
      state.tipEdits = preservedTipEdits;
      state.textEdits = preservedTextEdits;
      state.drawings = preservedDrawings;
      state.ui = preservedUi;
      multiDrafts.clear();
      mcqPeekExp.clear();
      closeAllPopovers();
      saveState();
      renderMain();
      showToast('已重置作答进度（已保留重点高亮、手账笔记、涂鸦与批注）');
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
    if (searchDropdownOpen && searchDropdown) {
      var inSearchBox = searchBox ? searchBox.contains(e.target) : (e.target === searchInput || e.target === searchClear);
      if (!searchDropdown.contains(e.target) && !inSearchBox) {
        closeSearchDropdown();
      }
    }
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
    if (drawMode && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === 'z' || e.key === 'Z')) {
      var ae = document.activeElement;
      var tag = ae && ae.tagName ? ae.tagName.toUpperCase() : '';
      if (tag !== 'INPUT' && tag !== 'TEXTAREA' && !(ae && ae.isContentEditable)) {
        e.preventDefault();
        undoDrawAction();
        return;
      }
    }
    if (e.key === 'Escape') {
      var hadPopup = searchDropdownOpen ||
        (hlPopover && hlPopover.classList.contains('show')) ||
        (pkPopover && pkPopover.classList.contains('show')) ||
        (mcqPopover && mcqPopover.classList.contains('show'));
      closeSearchDropdown();
      closeAllPopovers();
      if (!hadPopup && drawMode) {
        setDrawMode(false);
      }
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
    if (e.target && e.target.closest && e.target.closest('button, input, textarea, .gj-nt, .gj-nt-more, .gj-hl-popover, .gj-pk-popover, .gj-mcq-popover, .gj-search-dropdown, .gj-text-editor, .gj-slot-edit-btn')) return;
    handleContentSelection();
  });
  contentRoot.addEventListener('touchend', function (e) {
    if (e.target && e.target.closest && e.target.closest('button, input, textarea, .gj-nt, .gj-nt-more, .gj-text-editor, .gj-slot-edit-btn')) return;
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

  function saveTipEdit(blockId) {
    var entry = blockMap.get(blockId);
    if (!entry || !entry.block || entry.block.type !== 'tip') return;
    var editorEl = contentRoot.querySelector('[data-gj-tip-editor="' + cssEsc(blockId) + '"]');
    if (!editorEl) return;
    var titleInp = editorEl.querySelector('[data-gj-tip-title-input]');
    var textInp = editorEl.querySelector('[data-gj-tip-text-input]');
    var newTitle = titleInp ? String(titleInp.value || '').trim().slice(0, 200) : '';
    var newText = textInp ? String(textInp.value || '').slice(0, 4000) : '';
    if (!newTitle && !newText.trim()) {
      showToast('卡片内容不能为空');
      if (textInp) textInp.focus();
      return;
    }
    var origTitle = String(entry.block.title || '').trim();
    var origText = String(entry.block.text || '');
    if (!state.tipEdits || typeof state.tipEdits !== 'object') state.tipEdits = {};
    if (newTitle === origTitle && newText === origText) {
      delete state.tipEdits[blockId];
    } else {
      state.tipEdits[blockId] = {
        title: newTitle,
        text: newText,
        updatedAt: Date.now(),
      };
    }
    editingTipBlocks.delete(blockId);
    saveState();
    rerenderBlock(blockId);
    if (searchQuery.trim()) {
      runGlobalSearch(searchQuery.trim());
      if (searchDropdownOpen) renderSearchDropdown();
    }
    showToast('已保存个人卡片');
  }

  function cancelTipEdit(blockId) {
    editingTipBlocks.delete(blockId);
    rerenderBlock(blockId);
  }

  function restoreTipEdit(blockId) {
    if (state.tipEdits && Object.prototype.hasOwnProperty.call(state.tipEdits, blockId)) {
      delete state.tipEdits[blockId];
    }
    editingTipBlocks.delete(blockId);
    saveState();
    rerenderBlock(blockId);
    if (searchQuery.trim()) {
      runGlobalSearch(searchQuery.trim());
      if (searchDropdownOpen) renderSearchDropdown();
    }
    showToast('已恢复讲义原版内容');
  }

  function saveTextEdit(slotKey) {
    var meta = slotMap.get(slotKey);
    if (!meta) return;
    var editorEl = contentRoot.querySelector('[data-gj-text-editor="' + cssEsc(slotKey) + '"]');
    if (!editorEl) return;
    var inp = editorEl.querySelector('[data-gj-text-editor-input]');
    var newText = inp ? String(inp.value || '').replace(/\r\n?/g, '\n').trim().slice(0, 8000) : '';
    if (!newText) {
      showToast('文字内容不能为空');
      if (inp) inp.focus();
      return;
    }
    if (!state.textEdits || typeof state.textEdits !== 'object') state.textEdits = {};
    if (newText === meta.origPlainText || newText === meta.origMarkupText) {
      delete state.textEdits[slotKey];
    } else {
      state.textEdits[slotKey] = {
        text: newText,
        updatedAt: Date.now(),
      };
    }
    editingTextSlots.delete(slotKey);
    syncSlotPlainText(slotKey);
    syncBlockRestoredText(meta.blockId);
    rebuildActiveBlanks();
    saveState();
    rerenderBlock(meta.blockId);
    refreshUnitMiniStats(meta.unitId);
    updateSectionBar();
    updateGlobalStats();
    if (searchQuery.trim()) {
      runGlobalSearch(searchQuery.trim());
      if (searchDropdownOpen) renderSearchDropdown();
    }
    showToast('已保存文字修改');
  }

  function cancelTextEdit(slotKey) {
    var meta = slotMap.get(slotKey);
    editingTextSlots.delete(slotKey);
    if (meta) rerenderBlock(meta.blockId);
  }

  function restoreTextEdit(slotKey) {
    var meta = slotMap.get(slotKey);
    if (!meta) return;
    if (state.textEdits && Object.prototype.hasOwnProperty.call(state.textEdits, slotKey)) {
      delete state.textEdits[slotKey];
    }
    editingTextSlots.delete(slotKey);
    syncSlotPlainText(slotKey);
    syncBlockRestoredText(meta.blockId);
    rebuildActiveBlanks();
    saveState();
    rerenderBlock(meta.blockId);
    refreshUnitMiniStats(meta.unitId);
    updateSectionBar();
    updateGlobalStats();
    if (searchQuery.trim()) {
      runGlobalSearch(searchQuery.trim());
      if (searchDropdownOpen) renderSearchDropdown();
    }
    showToast('已恢复原文');
  }

  contentRoot.addEventListener('keydown', function (e) {
    var textEditorEl = e.target && e.target.closest ? e.target.closest('[data-gj-text-editor]') : null;
    if (textEditorEl) {
      var tSlotKey = textEditorEl.dataset.gjTextEditor;
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.isComposing && !isComposing && e.keyCode !== 229) {
        e.preventDefault();
        saveTextEdit(tSlotKey);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cancelTextEdit(tSlotKey);
        return;
      }
      return;
    }
    var tipEditorEl = e.target && e.target.closest ? e.target.closest('[data-gj-tip-editor]') : null;
    if (tipEditorEl) {
      var tipBid = tipEditorEl.dataset.gjTipEditor;
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.isComposing && !isComposing && e.keyCode !== 229) {
        e.preventDefault();
        saveTipEdit(tipBid);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        cancelTipEdit(tipBid);
        return;
      }
      return;
    }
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

    // Private Tip Card inline editing controls
    var tipEditBtn = e.target.closest('[data-gj-tip-edit]');
    if (tipEditBtn) {
      var tipBid = tipEditBtn.dataset.gjTipEdit;
      if (tipBid && blockMap.has(tipBid)) {
        closeAllPopovers();
        editingTipBlocks.add(tipBid);
        rerenderBlock(tipBid);
        var ta = contentRoot.querySelector('[data-gj-tip-text-input="' + cssEsc(tipBid) + '"]');
        if (ta && typeof ta.focus === 'function') ta.focus();
      }
      return;
    }
    var tipSaveBtn = e.target.closest('[data-gj-tip-save]');
    if (tipSaveBtn) {
      saveTipEdit(tipSaveBtn.dataset.gjTipSave);
      return;
    }
    var tipCancelBtn = e.target.closest('[data-gj-tip-cancel]');
    if (tipCancelBtn) {
      cancelTipEdit(tipCancelBtn.dataset.gjTipCancel);
      return;
    }
    var tipRestoreBtn = e.target.closest('[data-gj-tip-restore]');
    if (tipRestoreBtn) {
      restoreTipEdit(tipRestoreBtn.dataset.gjTipRestore);
      return;
    }

    // Inline Slot Text Editing controls (✎ 改字 / 保存 / 取消 / 恢复原文)
    var textEditBtn = e.target.closest('[data-gj-text-edit]');
    if (textEditBtn) {
      var tSlotKey = textEditBtn.dataset.gjTextEdit;
      var tMeta = tSlotKey ? slotMap.get(tSlotKey) : null;
      if (tMeta) {
        closeAllPopovers();
        editingTextSlots.add(tSlotKey);
        rerenderBlock(tMeta.blockId);
        var tArea = contentRoot.querySelector('[data-gj-text-editor-input="' + cssEsc(tSlotKey) + '"]');
        if (tArea && typeof tArea.focus === 'function') tArea.focus();
      }
      return;
    }
    var textSaveBtn = e.target.closest('[data-gj-text-save]');
    if (textSaveBtn) {
      saveTextEdit(textSaveBtn.dataset.gjTextSave);
      return;
    }
    var textCancelBtn = e.target.closest('[data-gj-text-cancel]');
    if (textCancelBtn) {
      cancelTextEdit(textCancelBtn.dataset.gjTextCancel);
      return;
    }
    var textRestoreBtn = e.target.closest('[data-gj-text-restore]');
    if (textRestoreBtn) {
      restoreTextEdit(textRestoreBtn.dataset.gjTextRestore);
      return;
    }

    // Exit global edit mode button inside unit ribbon
    var exitGlobalEditBtn = e.target.closest('[data-gj-exit-global-edit]');
    if (exitGlobalEditBtn) {
      setGlobalEditMode(false);
      return;
    }

    // Blank Edit Mode controls (恢复默认 / 取消原空 / 恢复原空 / 删除自定义空)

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
        var resMeta = slotMap.get(origInfoRes.slotKey);
        var resPlain = resMeta ? (resMeta.plainText || '') : '';
        var resRange = resolveBlankRangeInText(resPlain, origInfoRes.rawText || origInfoRes.answer, origInfoRes.start, origInfoRes.end, []);
        var rStart = resRange ? resRange.start : origInfoRes.start;
        var rEnd = resRange ? resRange.end : origInfoRes.end;
        var addedForSlot = blankOverrides.added && blankOverrides.added[origInfoRes.slotKey];
        if (Array.isArray(addedForSlot) && addedForSlot.length > 0) {
          var keptRes = addedForSlot.filter(function (it) {
            var overlap = it.start < rEnd && it.end > rStart;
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
      if (hlEntry && globalEditMode) return;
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
        editingTextSlots.forEach(function (sk) {
          var sm = slotMap.get(sk);
          if (sm && sm.unitId === uid) editingTextSlots.delete(sk);
        });
        editingTipBlocks.forEach(function (bid) {
          var be = blockMap.get(bid);
          if (be && be.unitId === uid) editingTipBlocks.delete(bid);
        });
        if (overridesDirty) saveBlankOverrides(true);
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
    drawUndoStack = [];
    lastDrawnUnitId = '';
    setGlobalEditMode(false, { silent: true });
    setDrawMode(false, { silent: true });
    closeAllPopovers();
    syncDirty = false;
    clearTimeout(syncTimer);

    if (!user) {
      state = loadLocalState(GUEST_KEY);
      activeView = state.ui.view === 'quiz' ? 'quiz' : 'unit';
      syncAllSlotPlainTexts();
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
    syncAllSlotPlainTexts();
    rebuildActiveBlanks();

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
      updateGlobalEditButtonUI();
      updateDrawToolbarUI();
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
