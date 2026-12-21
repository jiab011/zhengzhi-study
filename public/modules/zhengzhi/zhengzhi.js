(function() {
  'use strict';

  const GUEST_KEY = 'zhengzhi_lilun_study_guest';
  const LEGACY_KEYS = ['zhengzhi_lilun_study_v2', 'zhengzhi_lilun_study_v1'];
  const LOCAL_USERS_KEY = 'zhengzhi_lilun_local_users_v1';
  const LOCAL_CUR_USER_KEY = 'zhengzhi_lilun_local_cur_user_v1';
  const SHARED_OVERRIDES_CACHE_KEY = 'zz_shared_blank_overrides_v1';
  const IS_ONLINE = location.protocol === 'http:' || location.protocol === 'https:';
  let DATA = null;

  function emptyBlankOverrides() {
    return { disabled: {}, added: {} };
  }

  function normalizeBlankOverridesObj(raw) {
    const clean = emptyBlankOverrides();
    if (!raw || typeof raw !== 'object') return clean;
    if (raw.disabled && typeof raw.disabled === 'object' && !Array.isArray(raw.disabled)) {
      for (const [k, v] of Object.entries(raw.disabled)) {
        if (v === true && /^b-\d+$/.test(k)) clean.disabled[k] = true;
      }
    }
    if (raw.added && typeof raw.added === 'object' && !Array.isArray(raw.added)) {
      for (const [blockKey, list] of Object.entries(raw.added)) {
        if (!/^u-\d+-b-\d+$/.test(blockKey) || !Array.isArray(list)) continue;
        const seen = new Set();
        const items = [];
        for (const item of list) {
          if (!item || typeof item !== 'object') continue;
          const start = Number(item.start);
          const end = Number(item.end);
          if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end - start > 80) continue;
          const id = 'cb-' + blockKey + '-' + start + '-' + end;
          if (seen.has(id)) continue;
          seen.add(id);
          const answer = typeof item.answer === 'string' ? item.answer.slice(0, 80) : '';
          items.push({ id, start, end, answer });
        }
        items.sort((a, b) => a.start - b.start);
        const nonOverlap = [];
        let lastEnd = -1;
        for (const it of items) {
          if (it.start < lastEnd) continue;
          nonOverlap.push(it);
          lastEnd = it.end;
        }
        if (nonOverlap.length > 0) clean.added[blockKey] = nonOverlap;
      }
    }
    return clean;
  }

  function loadOverridesLocalCache() {
    try {
      const raw = localStorage.getItem(SHARED_OVERRIDES_CACHE_KEY);
      if (raw) return normalizeBlankOverridesObj(JSON.parse(raw));
    } catch (e) {}
    return emptyBlankOverrides();
  }

  function saveOverridesLocalCache(ov) {
    try { localStorage.setItem(SHARED_OVERRIDES_CACHE_KEY, JSON.stringify(ov)); } catch (e) {}
  }

  let blankOverrides = loadOverridesLocalCache();
  let overridesSyncStatus = IS_ONLINE ? 'ok' : 'local'; // 'ok' | 'saving' | 'err' | 'local'
  let overridesSaveTimer = null;
  let overridesDirty = false;
  let overridesSaving = false;

  async function loadBlankOverridesInitial() {
    if (!IS_ONLINE) return loadOverridesLocalCache();
    try {
      const resp = window.__ZZ_OVERRIDES_PROMISE__
        ? await window.__ZZ_OVERRIDES_PROMISE__
        : await fetch('/api/modules/zhengzhi/blank-overrides', { credentials: 'same-origin', cache: 'no-store' });
      window.__ZZ_OVERRIDES_PROMISE__ = null;
      if (resp && resp.ok) {
        const json = await resp.json();
        if (json && json.overrides) {
          const clean = normalizeBlankOverridesObj(json.overrides);
          if (!ZZReturnAnchor.reader) saveOverridesLocalCache(clean);
          return clean;
        }
      }
    } catch (e) {}
    return loadOverridesLocalCache();
  }

  async function loadData() {
    if (location.protocol === 'file:') {
      if (!window.__ZZ_DATA__) {
        throw new Error('离线题库脚本未加载（缺少 window.__ZZ_DATA__）');
      }
      return window.__ZZ_DATA__;
    }
    const resp = window.__ZZ_DATA_PROMISE__
      ? await window.__ZZ_DATA_PROMISE__
      : await fetch('/data/zhengzhi/zhengzhi.json', { credentials: 'same-origin', redirect:'error' });
    window.__ZZ_DATA_PROMISE__ = null;
    if (!resp.ok) {
      throw new Error('题库加载失败：HTTP ' + resp.status);
    }
    const data = await resp.json();
    if (!data || !Array.isArray(data.parts)) {
      throw new Error('题库数据格式异常');
    }
    return data;
  }

  let currentUser = null; // { id, username } | null
  let syncTimer = null;
  let syncDirty = false;
  let syncStatus = 'ok'; // 'ok' | 'syncing' | 'err'

  const tri = window.ZZTriMarks;
  let triJournal, inFlight, fullPending = false;
  function emptyState() {
    return { optMarks: {}, pkMarks: {}, blanks: {}, pk: {}, mcqs: {}, mcqEdits: {}, mcqMarks: {}, notes: {}, marginNotes: [], xhHighlights: {} };
  }
  function normalizeStateObj(parsed) {
    if (!parsed || typeof parsed !== 'object') return emptyState();
    const { optMarks, pkMarks } = tri.snapshot(parsed, 'zhengzhi');
    return {
      optMarks, pkMarks,
      blanks: parsed.blanks && typeof parsed.blanks === 'object' ? parsed.blanks : {},
      pk: parsed.pk && typeof parsed.pk === 'object' ? parsed.pk : {},
      mcqEdits: ZZQuizState.cleanEdits(parsed.mcqEdits),
      mcqs: parsed.mcqs && typeof parsed.mcqs === 'object' ? parsed.mcqs : {},
      mcqMarks: parsed.mcqMarks && typeof parsed.mcqMarks === 'object' ? parsed.mcqMarks : {},
      notes: parsed.notes && typeof parsed.notes === 'object' ? parsed.notes : {},
      marginNotes: ZZQuizState.cleanMargins(parsed.marginNotes),
      xhHighlights: parsed.xhHighlights && typeof parsed.xhHighlights === 'object' ? parsed.xhHighlights : {},
    };
  }
  function getActiveStorageKey() {
    if (currentUser) return 'zhengzhi_lilun_study_user_' + currentUser.id;
    return GUEST_KEY;
  }
  function loadStateFromStorage(key) {
    try {
      let raw = localStorage.getItem(key);
      if (!raw && key === GUEST_KEY) {
        for (const lk of LEGACY_KEYS) {
          const old = localStorage.getItem(lk);
          if (old) { raw = old; break; }
        }
      }
      if (raw) return normalizeStateObj(JSON.parse(raw));
    } catch (e) {}
    return emptyState();
  }
  function cacheText() { return JSON.stringify(triJournal ? triJournal.cache(state) : state); }
  function saveLocalOnly() {
    if (ZZReturnAnchor.reader) return;
    try { localStorage.setItem(getActiveStorageKey(), cacheText()); } catch (e) { return false; }
  }

  let state = ZZReturnAnchor.reader ? emptyState() : loadStateFromStorage(GUEST_KEY);

  function setSyncDot(st) {
    syncStatus = st;
    const dot = document.getElementById('syncDot');
    if (!dot) return;
    dot.className = 'sync-dot' + (st === 'syncing' ? ' syncing' : (st === 'err' ? ' err' : ''));
    dot.title = st === 'syncing' ? '正在同步到云端...' : (st === 'err' ? '云端同步失败（已本地缓存）' : '已自动同步到账号');
  }

  function flushCloudSync(keepalive) {
    if (inFlight) return inFlight;
    if (!IS_ONLINE || !currentUser || !syncDirty) return;
    syncDirty = false;
    setSyncDot('syncing');
    const owner = currentUser;
    const full = fullPending;
    const packet = triJournal.send(state, !full);
    saveLocalOnly();
    const body = { state: packet.body, ...packet.extra };
    if (tri.size(body) > 2 * 1024 * 1024) {
      syncDirty = true;
      setSyncDot('err');
      showToast('待同步记录超出容量限制，本机已保留草稿');
      return false;
    }
    fullPending = false;
    inFlight = fetch('/api/modules/zhengzhi/state', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      keepalive: !!keepalive,
      body: JSON.stringify(body),
    }).then(async r => {
      await r.json();
      if (owner !== currentUser) return false;
      if (!r.ok) throw Error();
      triJournal.ack();
      saveLocalOnly();
      setSyncDot(syncDirty ? 'syncing' : 'ok');
      return true;
    }).catch(() => {
      if (owner === currentUser) {
        if (full) fullPending = true;
        syncDirty = true;
        setSyncDot('err');
        showToast('本机已保留草稿，云端同步失败，请联网后刷新核对');
      }
      return false;
    }).then(ok => {
      if (owner !== currentUser) return false;
      inFlight = null;
      return ok && syncDirty ? flushCloudSync(keepalive) : ok;
    });
    return inFlight;
  }

  function saveState(requireLocal = false, markOnly = false) {
    if (ZZReturnAnchor.reader) return false;
    if (saveLocalOnly() === false && requireLocal) return false;
    if (IS_ONLINE && currentUser) {
      if (!markOnly) fullPending = true;
      syncDirty = true;
      setSyncDot('syncing');
      clearTimeout(syncTimer);
      syncTimer = setTimeout(() => flushCloudSync(false), 450);
    }
  }

  let toastTimer = null;
  function showToast(msg, durationMs) {
    const el = document.getElementById('zzToast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), durationMs || 2200);
  }

  function updateEditRibbonSyncBadges() {
    const label = overridesSyncStatus === 'saving'
      ? '同步中…'
      : (overridesSyncStatus === 'err'
          ? '同步失败'
          : (overridesSyncStatus === 'local' ? '本地离线缓存' : '已同步至全局'));
    const cls = 'be-ribbon-sync' + (overridesSyncStatus !== 'ok' ? (' is-' + overridesSyncStatus) : '');
    document.querySelectorAll('.be-ribbon-sync').forEach(el => {
      el.className = cls;
      el.textContent = label;
    });
  }

  function flushBlankOverridesSync(keepalive, onAuthExpired) {
    if (!IS_ONLINE || !overridesDirty) return;
    if (overridesSaving && !keepalive) return;
    overridesDirty = false;
    overridesSaving = true;
    overridesSyncStatus = 'saving';
    updateEditRibbonSyncBadges();
    const payload = JSON.stringify({ overrides: blankOverrides });
    fetch('/api/modules/zhengzhi/blank-overrides', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      keepalive: !!keepalive,
      body: payload,
    }).then(async (r) => {
      overridesSaving = false;
      if (r.ok) {
        overridesSyncStatus = 'ok';
        updateEditRibbonSyncBadges();
        if (overridesDirty) flushBlankOverridesSync(false, onAuthExpired);
      } else if (r.status === 401) {
        overridesSyncStatus = 'err';
        updateEditRibbonSyncBadges();
        showToast('登录状态已失效，请重新登录后保存全局挖空', 3000);
        if (typeof onAuthExpired === 'function') onAuthExpired();
      } else {
        overridesSyncStatus = 'err';
        updateEditRibbonSyncBadges();
        showToast('全局挖空同步失败，请稍后重试', 2600);
      }
    }).catch(() => {
      overridesSaving = false;
      overridesSyncStatus = 'err';
      updateEditRibbonSyncBadges();
      showToast('网络异常，全局挖空暂未同步', 2600);
    });
  }

  window.addEventListener('online', () => flushCloudSync(false));
  window.addEventListener('pagehide', () => {
    flushCloudSync(true);
    flushBlankOverridesSync(true);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushCloudSync(true);
      flushBlankOverridesSync(true);
    }
  });

  async function boot(data, initialOverrides) {
    DATA = data;
    blankOverrides = normalizeBlankOverridesObj(initialOverrides);
    const origBlankMap = new Map();
    const blankMap = new Map(); // active blanks only (enabled originals + added custom blanks)
    const pkMap = new Map();
    const mcqMap = new Map();
    const unitMap = new Map();
    const blockMetaMap = new Map(); // blockKey -> { blockKey, unitId, kind, label, fullText, parts }
    const unitBlockKeysMap = new Map(); // unitId -> [blockKey, ...]
    const unitOrigBlanksMap = new Map(); // unitId -> [origBlankId, ...]
    const unitActiveBlanksMap = new Map(); // unitId -> [activeBlankId, ...]
    const xhSegTextMap = new Map(); // segKey -> original plain text
    const editingBlankUnits = new Set();

    // Strictly audited parallel blank groups (both syntactically symmetric AND semantically commutative).
    // Ordered / directional / distinct-role blanks (e.g. 制度 vs 治理, 物质决定意识, 做大做好 vs 切好分好, 享乐主义 vs 奢靡之风) are strictly excluded.
    const UNORDERED_BLANK_GROUPS = [
      ['b-11', 'b-12'],                         // 同中国具体实际相结合、同中华优秀传统文化相结合
      ['b-35', 'b-36'],                         // 实现社会主义现代化和中华民族伟大复兴
      ['b-38', 'b-39', 'b-40', 'b-41', 'b-42'], // 经济/政治/文化/社会/生态文明建设（五位一体）
      ['b-43', 'b-44', 'b-45'],                 // 全面深化改革/全面依法治国/全面从严治党（四个全面）
      ['b-59', 'b-60'],                         // 世界观、方法论
      ['b-85', 'b-86', 'b-87', 'b-88', 'b-89'], // 教育/科技/人才/文化/体育强国（不含健康中国）
      ['b-101', 'b-102'],                       // 物质文明和精神文明相协调
      ['b-120', 'b-121'],                       // 发展的出发点和落脚点
      ['b-153', 'b-154'],                       // 巩固和发展公有制经济
      ['b-155', 'b-156', 'b-157'],              // 鼓励、支持、引导非公有制经济发展
      ['b-165', 'b-166'],                       // 处理好政府和市场的关系
      ['b-198', 'b-199'],                       // 村民委员会、居民委员会
      ['b-200', 'b-201', 'b-202', 'b-203', 'b-204', 'b-205'], // 过程/成果/程序/实质/直接/间接民主
      ['b-306', 'b-307'],                       // 形式主义、官僚主义
      ['b-365', 'b-366'],                       // 联系和发展的观点
      ['b-373', 'b-374'],                       // 事物发展的源泉和动力
      ['b-376', 'b-377'],                       // 矛盾的同一性和斗争性
      ['b-399', 'b-400'],                       // 事物发展的形式和状态
      ['b-407', 'b-408'],                       // 事物发展的方向和道路
      ['b-413', 'b-414'],                       // 前进性和曲折性的统一
      ['b-431', 'b-432'],                       // 政治法律思想、道德、艺术、宗教、哲学
      ['b-435', 'b-436'],                       // 生产力和生产关系的矛盾
      ['b-437', 'b-438'],                       // 经济基础和上层建筑的矛盾
      ['b-443', 'b-444'],                       // 投资于物和投资于人紧密结合
      ['b-450', 'b-451'],                       // 科技创新和产业创新深度融合
      ['b-465', 'b-466'],                       // 逆周期和跨周期调节力度
      ['b-537', 'b-538'],                       // 持续整治形式主义、官僚主义
      ['b-575', 'b-576'],                       // 底线思维、极限思维
      ['b-615', 'b-616'],                       // 全球发展倡议、...、全球治理倡议
      ['b-637', 'b-638'],                       // 辩证唯物主义和历史唯物主义
      ['b-655', 'b-656'],                       // 以人为本、向上向善理念
      ['b-664', 'b-665'],                       // 互信、互利、平等、协商...
      ['b-714', 'b-715'],                       // 立党为公、为民造福、科学决策、真抓实干
      ['b-765', 'b-766'],                       // 以常见病、慢性病为重点
      ['b-783', 'b-784'],                       // 习近平生态文明思想和习近平法治思想
      ['b-828', 'b-829'],                       // 所有权、承包权、经营权分置
    ];
    const blankGroupMap = new Map();
    for (const grp of UNORDERED_BLANK_GROUPS) {
      for (const bid of grp) blankGroupMap.set(bid, grp);
    }

    for (const part of DATA.parts) {
      for (const ch of part.chapters) {
        for (const u of ch.units) {
          unitMap.set(u.id, u);
          const uBlockKeys = [];
          const uOrigBlanks = [];
          u.blocks.forEach((b, bi) => {
            const blockKey = u.id + '-b-' + bi;
            uBlockKeys.push(blockKey);
            let fullText = '';
            const parts = [];
            if (b.kind === 'callout') {
              const txt = b.text || '';
              const segKey = blockKey + '|c';
              xhSegTextMap.set(segKey, txt);
              fullText = txt;
              parts.push({ type: 'text', segKey, start: 0, end: txt.length, text: txt });
            } else if (b.segments) {
              let pos = 0;
              b.segments.forEach((seg, si) => {
                if (seg.type === 'blank') {
                  const ans = seg.answer || '';
                  const segKey = blockKey + '|o-' + seg.id;
                  const start = pos;
                  const end = pos + ans.length;
                  xhSegTextMap.set(segKey, ans);
                  origBlankMap.set(seg.id, {
                    id: seg.id,
                    answer: ans,
                    unitId: u.id,
                    blockKey,
                    start,
                    end,
                    underscores: seg.underscores,
                  });
                  uOrigBlanks.push(seg.id);
                  parts.push({
                    type: 'blank',
                    id: seg.id,
                    segKey,
                    start,
                    end,
                    text: ans,
                    answer: ans,
                    underscores: seg.underscores,
                  });
                  fullText += ans;
                  pos = end;
                } else if (seg.type === 'text') {
                  const txt = seg.text || '';
                  const segKey = blockKey + '|' + si;
                  const start = pos;
                  const end = pos + txt.length;
                  xhSegTextMap.set(segKey, txt);
                  parts.push({ type: 'text', segKey, start, end, text: txt });
                  fullText += txt;
                  pos = end;
                }
              });
            }
            blockMetaMap.set(blockKey, {
              blockKey,
              unitId: u.id,
              kind: b.kind,
              label: b.label || '',
              fullText,
              parts,
            });
          });
          unitBlockKeysMap.set(u.id, uBlockKeys);
          unitOrigBlanksMap.set(u.id, uOrigBlanks);
          u.paikengGroups.forEach((g, gi) => {
            g.items.forEach((it, ii) => {
              const key = u.id + '-pk-' + gi + '-' + ii;
              pkMap.set(key, { item: it, unitId: u.id, groupIdx: gi, itemIdx: ii });
            });
          });
          for (const m of u.mcqs) {
            mcqMap.set(m.id, { mcq: m, unitId: u.id });
          }
        }
      }
    }

    function isOrigBlankDisabled(id) {
      return !!(blankOverrides.disabled && blankOverrides.disabled[id]);
    }

    function getBlockActiveBlanks(blockKey) {
      const meta = blockMetaMap.get(blockKey);
      if (!meta) return [];
      const activeOrig = [];
      for (const p of meta.parts) {
        if (p.type === 'blank' && !isOrigBlankDisabled(p.id)) {
          activeOrig.push({
            id: p.id,
            start: p.start,
            end: p.end,
            answer: p.answer,
            unitId: meta.unitId,
            blockKey,
            isCustom: false,
          });
        }
      }
      const addedList = blankOverrides.added?.[blockKey] || [];
      const activeCustom = [];
      for (const item of addedList) {
        if (item.start < 0 || item.end <= item.start || item.end > meta.fullText.length) continue;
        const overlapsOrig = activeOrig.some(ob => ob.start < item.end && ob.end > item.start);
        if (overlapsOrig) continue;
        const overlapsCustom = activeCustom.some(cb => cb.start < item.end && cb.end > item.start);
        if (overlapsCustom) continue;
        activeCustom.push({
          id: item.id,
          start: item.start,
          end: item.end,
          answer: meta.fullText.slice(item.start, item.end),
          unitId: meta.unitId,
          blockKey,
          isCustom: true,
        });
      }
      return activeOrig.concat(activeCustom).sort((a, b) => a.start - b.start);
    }

    function rebuildActiveBlanks() {
      blankMap.clear();
      unitActiveBlanksMap.clear();
      for (const part of DATA.parts) {
        for (const ch of part.chapters) {
          for (const u of ch.units) {
            const uActive = [];
            for (const blockKey of (unitBlockKeysMap.get(u.id) || [])) {
              const actives = getBlockActiveBlanks(blockKey);
              for (const ab of actives) {
                blankMap.set(ab.id, ab);
                uActive.push(ab.id);
              }
            }
            unitActiveBlanksMap.set(u.id, uActive);
          }
        }
      }
    }

    function unitHasBlankOverrides(uid) {
      for (const bid of (unitOrigBlanksMap.get(uid) || [])) {
        if (isOrigBlankDisabled(bid)) return true;
      }
      for (const bk of (unitBlockKeysMap.get(uid) || [])) {
        if (blankOverrides.added?.[bk]?.length > 0) return true;
      }
      return false;
    }

    rebuildActiveBlanks();

    function esc(s) {
      return String(s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    // ===== Normalization & Numeric Equivalence =====
    function normAnswer(s) {
      return String(s || '')
        .trim()
        .replace(/s+/g, '')
        .replace(/[（]/g, '(')
        .replace(/[）]/g, ')')
        .replace(/[“”]/g, '"')
        .replace(/[‘’]/g, "'");
    }

    const NUM_EQUIV = {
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
      '十三': '13', '13': '13',
      '十四': '14', '14': '14',
      '半': '0.5', '0.5': '0.5',
    };

    function isAnswerEqual(userVal, targetVal) {
      const u = normAnswer(userVal);
      const t = normAnswer(targetVal);
      if (u === t) return true;
      if (NUM_EQUIV[t] && NUM_EQUIV[u] && NUM_EQUIV[t] === NUM_EQUIV[u]) return true;
      return false;
    }

    // Natural Chinese semantic normalization for 排坑手册 (so 无变化/没变化/不变 == 没有变, 第一部 == 首部, etc.)
    function pkSemNorm(s) {
      let x = normAnswer(s).replace(/[、，,；;。]/g, '');
      // Synonym families (ordered longest-first so compound phrases normalize cleanly)
      x = x
        .replace(/没有发生变化|没有发生改变|并未发生变化|并未发生改变|没有改变|没有变化|并未改变|并未变化|未发生变化|未发生改变|未改变|未变化|没改变|没变化|无变化|无改变|没有变|没变|未变|不变/g, '没有变')
        .replace(/第一部|第1部|首个|首部/g, '首部')
        .replace(/世界贸易组织|世贸组织/g, '世贸组织')
        .replace(/不划分|无需划分|不分/g, '不分')
        .replace(/不包括|不包含|不含/g, '不包括')
        .replace(/原则上不得|原则上不能|严禁|禁止|不得|不可|不可以|不能/g, '不得')
        .replace(/压减|缩减|削减/g, '压减')
        .replace(/严格控制|严控/g, '严控')
        .replace(/一致|一样|相同/g, '相同');
      return x;
    }

    function isPkEqual(userVal, targetVal) {
      if (isAnswerEqual(userVal, targetVal)) return true;
      return pkSemNorm(userVal) === pkSemNorm(targetVal);
    }

    // Strip shared prefix/suffix between original span & official correction to get the minimal core expected text
    function getMinimalCoreCorrection(origSpan, corr) {
      let pre = 0;
      while (pre < origSpan.length && pre < corr.length && origSpan[pre] === corr[pre]) pre++;
      let suf = 0;
      while (suf < origSpan.length - pre && suf < corr.length - pre &&
        origSpan[origSpan.length - 1 - suf] === corr[corr.length - 1 - suf]) suf++;
      return {
        pre,
        suf,
        minOrig: origSpan.slice(pre, origSpan.length - suf),
        minCorr: corr.slice(pre, corr.length - suf),
      };
    }

    // Character-level LCS diff for blanks & partial edits
    function buildInlineDiffHtml(userRaw, targetRaw) {
      const uStr = String(userRaw || '').trim();
      const tStr = String(targetRaw || '').trim();
      const u = Array.from(uStr);
      const t = Array.from(tStr);

      if (u.length === 0) return '<span class="d-miss">' + esc(tStr) + '</span>';

      const m = u.length, n = t.length;
      const dp = Array.from({ length: m + 1 }, () => new Int16Array(n + 1));
      for (let i = m - 1; i >= 0; i--) {
        for (let j = n - 1; j >= 0; j--) {
          if (normAnswer(u[i]) === normAnswer(t[j])) {
            dp[i][j] = dp[i + 1][j + 1] + 1;
          } else {
            dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
          }
        }
      }

      const ops = [];
      let i = 0, j = 0;
      while (i < m && j < n) {
        if (normAnswer(u[i]) === normAnswer(t[j])) {
          ops.push({ type: 'eq', ch: t[j] });
          i++; j++;
        } else if (dp[i + 1][j] >= dp[i][j + 1]) {
          ops.push({ type: 'del', ch: u[i++] });
        } else {
          ops.push({ type: 'ins', ch: t[j++] });
        }
      }
      while (i < m) ops.push({ type: 'del', ch: u[i++] });
      while (j < n) ops.push({ type: 'ins', ch: t[j++] });

      let html = '';
      let idx = 0;
      while (idx < ops.length) {
        if (ops[idx].type === 'eq') {
          let chunk = '';
          while (idx < ops.length && ops[idx].type === 'eq') chunk += ops[idx++].ch;
          html += '<span class="d-ok">' + esc(chunk) + '</span>';
        } else {
          let dels = '', inss = '';
          while (idx < ops.length && ops[idx].type !== 'eq') {
            if (ops[idx].type === 'del') dels += ops[idx].ch;
            else inss += ops[idx].ch;
            idx++;
          }
          if (dels) html += '<span class="d-wrong">' + esc(dels) + '</span>';
          if (inss) html += '<span class="d-miss">' + esc(inss) + '</span>';
        }
      }
      return html;
    }

    // ===== Render Blank HTML =====
    function blankWidthEm(answer, userVal) {
      const base = Math.max(Array.from(answer).length + 1.4, 4.4);
      const typed = userVal ? Array.from(userVal).length + 1.6 : 0;
      return Math.min(26, Math.max(base, typed)).toFixed(1) + 'em';
    }

    // ===== Unordered Parallel Blank Group Helpers =====
    function getUnclaimedGroupAnswers(id) {
      const grp = blankGroupMap.get(id);
      const info = blankMap.get(id);
      if (!grp || !info) return info ? [info.answer] : [];
      const activeGrp = grp.filter(bid => blankMap.has(bid));
      if (activeGrp.length <= 1) return [info.answer];
      const pool = activeGrp.map(bid => blankMap.get(bid)?.answer).filter(Boolean);
      for (const sib of activeGrp) {
        if (sib === id) continue;
        const sst = state.blanks[sib];
        if (!sst) continue;
        if ((sst.graded && sst.ok) || sst.revealed) {
          const claimed = sst.matchedAnswer || blankMap.get(sib)?.answer;
          const idx = pool.findIndex(a => isAnswerEqual(a, claimed));
          if (idx >= 0) pool.splice(idx, 1);
        }
      }
      return pool.length > 0 ? pool : [info.answer];
    }

    function lcsSimilarity(aRaw, bRaw) {
      const a = Array.from(normAnswer(aRaw));
      const b = Array.from(normAnswer(bRaw));
      if (!a.length || !b.length) return 0;
      const m = a.length, n = b.length;
      const dp = Array.from({ length: m + 1 }, () => new Int16Array(n + 1));
      for (let i = m - 1; i >= 0; i--) {
        for (let j = n - 1; j >= 0; j--) {
          dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
      }
      return dp[0][0] / Math.max(m, n);
    }

    function evaluateSingleBlank(id, val) {
      const info = blankMap.get(id);
      if (!info) return { ok: false, matchedAnswer: '' };
      if (!blankGroupMap.has(id)) {
        return { ok: isAnswerEqual(val, info.answer), matchedAnswer: info.answer };
      }
      const pool = getUnclaimedGroupAnswers(id);
      if (pool.some(a => isAnswerEqual(a, info.answer)) && isAnswerEqual(val, info.answer)) {
        return { ok: true, matchedAnswer: info.answer };
      }
      const exactHit = pool.find(a => isAnswerEqual(val, a));
      if (exactHit) {
        return { ok: true, matchedAnswer: exactHit };
      }
      let bestTarget = pool.includes(info.answer) ? info.answer : pool[0];
      if (val && val.trim().length > 0) {
        let bestScore = 0;
        for (const cand of pool) {
          const score = lcsSimilarity(val, cand);
          if (score > bestScore) {
            bestScore = score;
            bestTarget = cand;
          }
        }
      }
      return { ok: false, matchedAnswer: bestTarget };
    }

    function renderBlankInner(id) {
      const info = blankMap.get(id);
      const st = state.blanks[id];
      const displayAns = st?.matchedAnswer || info.answer;
      if (st && st.revealed) {
        return '<span class="blank-graded is-revealed" data-blank-reedit="' + id + '" title="点击重新作答">' +
          '<span class="blank-diff-line">' + esc(displayAns) + '</span>' +
          '</span>';
      }
      if (st && st.graded) {
        if (st.ok) {
          return '<span class="blank-graded is-ok" data-blank-reedit="' + id + '" title="点击重新作答">' +
            '<span class="blank-diff-line">' + esc(displayAns) + '<span class="d-check-ok">✓</span></span>' +
            '</span>';
        } else {
          const diffHtml = buildInlineDiffHtml(st.val, displayAns);
          const hasTyped = (st.val || '').trim().length > 0;
          return '<span class="blank-graded is-err" data-blank-reedit="' + id + '" title="点击重新作答">' +
            '<span class="blank-diff-line">' + diffHtml + '</span>' +
            (hasTyped ? '<span class="blank-ans-pill">✓ ' + esc(displayAns) + '</span>' : '') +
            '</span>';
        }
      }
      const val = st ? (st.val || '') : '';
      const w = blankWidthEm(info.answer, val);
      return '<input class="blank-input" type="text" data-blank-id="' + id + '" value="' + esc(val) + '" style="width:' + w + '" autocomplete="off" spellcheck="false" aria-label="填空" />';
    }

    // ===== Render 排坑手册 Item HTML =====
    function applyEditsToText(text, edits, item, isGraded) {
      if (!edits || edits.length === 0) {
        if (isGraded && !item.isCorrect && item.spans && item.spans.length > 0) {
          const sortedSpans = [...item.spans].sort((a, b) => a.start - b.start);
          let out = '';
          let pos = 0;
          sortedSpans.forEach((sp, idx) => {
            if (sp.start > pos) out += esc(text.slice(pos, sp.start));
            out += '<span class="pk-trap-mark">' + esc(text.slice(sp.start, sp.end)) + '</span>';
            if (!item.isConceptual && item.corrections[idx]) {
              out += '<span class="pk-trap-fix" data-mn-skip>' + esc(item.corrections[idx]) + '</span>';
            }
            pos = sp.end;
          });
          if (pos < text.length) out += esc(text.slice(pos));
          return out;
        }
        return esc(text);
      }

      const sorted = [...edits].sort((a, b) => a.start - b.start);
      let out = '';
      let pos = 0;
      for (const ed of sorted) {
        if (ed.start < pos) continue;
        if (ed.start > pos) out += esc(text.slice(pos, ed.start));
        const insCls = ed.matched === true ? 'pk-edit-ins is-ok' : (ed.matched === false ? 'pk-edit-ins is-err' : 'pk-edit-ins');
        out += '<span class="pk-edit-del">' + esc(text.slice(ed.start, ed.end)) + '</span>';
        if (ed.matched === false && ed.expected) {
          out += '<span class="' + insCls + '" data-mn-skip>' + buildInlineDiffHtml(ed.val, ed.expected) + '</span>';
        } else {
          out += '<span class="' + insCls + '" data-mn-skip>' + esc(ed.val) + '</span>';
        }
        pos = ed.end;
      }
      if (pos < text.length) out += esc(text.slice(pos));
      return out;
    }

    function renderPkItemHtml(pkKey) {
      const { item } = pkMap.get(pkKey);
      const st = state.pk[pkKey] || { mode: 'idle', edits: [] };

      let stateClass = '';
      if (st.mode === 'graded') {
        stateClass = st.status === 'ok' ? ' pk-state-ok' : ' pk-state-err';
      } else if (st.status === 'partial') {
        stateClass = ' pk-state-partial';
      }

      const sentenceHtml = applyEditsToText(item.text, st.edits, item, st.mode === 'graded');

      let btnsHtml = '';
      if (st.mode === 'graded') {
        if (st.judged === 'wrong') {
          btnsHtml += '<button class="pk-btn btn-wrong ' + (st.status === 'ok' ? 'chosen-ok' : 'chosen-err') + '" disabled>✗ 错误</button>';
        } else if (st.userJudge === 'ok') {
          btnsHtml += '<button class="pk-btn btn-right ' + (st.status === 'ok' ? 'chosen-ok' : 'chosen-err') + '" disabled>✓ 正确</button>';
        }
        if (st.status === 'err' && !item.isCorrect && !st.revealed && st.edits && st.edits.length > 0 && st.hitTrap) {
          btnsHtml += '<button class="pk-btn btn-right" data-pk-force-ok="' + pkKey + '" title="表达不同但意思一致，手动标为通过">算我对</button>';
        }
        btnsHtml += '<button class="pk-btn" data-pk-reset="' + pkKey + '">重做</button>';
      } else {
        if (st.edits && st.edits.length > 0) {
          btnsHtml += '<button class="pk-btn btn-check" data-pk-submit="' + pkKey + '">核对</button>';
          btnsHtml += '<button class="pk-btn" data-pk-reset="' + pkKey + '">撤销</button>';
        } else {
          btnsHtml += '<button class="pk-btn btn-wrong" data-pk-judge-err="' + pkKey + '">✗ 错误</button>';
          btnsHtml += '<button class="pk-btn btn-right" data-pk-judge-ok="' + pkKey + '">✓ 正确</button>';
        }
        btnsHtml += '<button class="pk-btn" data-pk-reveal="' + pkKey + '">看答案</button>';
      }

      let fbHtml = '';
      if (st.status === 'partial' && st.mode !== 'graded') {
        fbHtml = '<div class="pk-feedback partial">' +
          '<span>✓ 已修正 ' + st.edits.length + '/' + item.spans.length + ' 处坑点，请继续划选句中另一处错误关键词替换（或点「核对」查看答案）。</span>' +
          '</div>';
      } else if (st.mode === 'graded') {
        if (st.status === 'ok') {
          const msg = item.isCorrect
            ? '✓ 判断正确！该表述无误。'
            : (st.judged === 'wrong'
              ? '✓ 判断正确！该表述有误。'
              : (item.isConceptual ? '✓ 抓住关键坑点！官方说明：' : '✓ 排坑成功！'));
          fbHtml = '<div class="pk-feedback ok"><span>' + msg + '</span>' +
            '<span class="pk-official-ans">【' + esc(item.isCorrect ? '√' : item.ansRaw) + '】</span></div>';
        } else {
          let reason = '';
          if (st.revealed) {
            reason = item.isCorrect ? '该句表述正确，无陷阱：' : '官方标出坑点（见句中红线处）→ 正确应为：';
          } else if (st.judged === 'wrong' && item.isCorrect) {
            reason = '✗ 判断有误，该表述其实正确无误。';
          } else if (item.isCorrect) {
            reason = '✗ 该句其实表述完全正确，无需修改！';
          } else if (st.userJudge === 'ok') {
            reason = '✗ 踩坑啦！该句有误，注意红线标出的关键词 → 正确应为：';
          } else {
            reason = '✗ 修改有出入。官方标出坑点：' + item.spans.map(s => '「' + esc(s.text) + '」').join('、') + ' → 正确应为：';
          }
          fbHtml = '<div class="pk-feedback err"><span>' + reason + '</span>' +
            '<span class="pk-official-ans">【' + esc(item.isCorrect ? '√' : item.ansRaw) + '】</span></div>';
        }
      }

      return '<div class="pk-item' + stateClass + '" data-pk-key="' + pkKey + '">' +
        '<div class="pk-row tri-pit">' +
          '<div class="pk-sentence-wrap">' +
            '<span class="pk-num">' + item.num + '.</span>' +
            '<span class="pk-text" data-pk-text="' + pkKey + '">' + sentenceHtml + '</span>' +
          '</div>' +
        tri.self(state, pkKey) +
        '<div class="pk-btns"><span class="tri-answer">作答</span>' + btnsHtml + '</div>' +
        '</div>' +
        fbHtml +
      '</div>';
    }

    // ===== Render Personal Marked Text for MCQ =====
    const ta = window.ZZTextAnnotator;
    function renderMarkedText(text, marks) {
      return ta.render(text, marks, false, '', true);
    }

    // Compute which options A/B/C/D are auto-eliminated based on user's personal ✓/✗ flags on ①②③④ statements
    function getEliminatedOptions(m, flags) {
      const elim = new Set();
      if (!m.statements || m.statements.length === 0 || !flags) return elim;
      const isNegStem = /不正确|错误|不符合|有误|不属于/.test(m.stem);
      const optValues = Object.values(m.options);
      const isComboOpts = optValues.some(v => /[①②③④⑤⑥⑦⑧⑨⑩]/.test(v));

      if (isComboOpts) {
        // Positive stem: marking statement ② as ✗ eliminates any option containing ②
        // Negative stem: marking statement ① as ✓ eliminates any option containing ①
        const elimFlag = isNegStem ? 'v' : 'x';
        const excludedSyms = [];
        m.statements.forEach((s, si) => {
          if (tri.flag(flags[si]) === elimFlag) {
            const sym = (s.match(/^([①②③④⑤⑥⑦⑧⑨⑩])/) || [])[1];
            if (sym) excludedSyms.push(sym);
          }
        });
        if (excludedSyms.length > 0) {
          for (const k of ['A', 'B', 'C', 'D']) {
            if (excludedSyms.some(sym => m.options[k].includes(sym))) {
              elim.add(k);
            }
          }
        }
        return elim;
      }

      // Count-type options (e.g. "1项", "2项", "3项", "4项")
      const isCountOpts = optValues.every(v => /^\d+\s*项$/.test(v.trim()));
      if (isCountOpts) {
        const total = m.statements.length;
        let okCnt = 0, errCnt = 0;
        for (let si = 0; si < total; si++) {
          if (tri.flag(flags[si]) === 'v') okCnt++;
          else if (tri.flag(flags[si]) === 'x') errCnt++;
        }
        if (okCnt > 0 || errCnt > 0) {
          const minPossible = isNegStem ? errCnt : okCnt;
          const maxPossible = isNegStem ? (total - okCnt) : (total - errCnt);
          for (const k of ['A', 'B', 'C', 'D']) {
            const n = parseInt(m.options[k], 10);
            if (n < minPossible || n > maxPossible) elim.add(k);
          }
        }
      }
      return elim;
    }

    // ===== Render MCQ Card HTML =====
    function renderMcqHtml(original) {
      const m = ZZQuizState.effective(original, state.mcqEdits[original.id]);
      const st = state.mcqs[m.id];
      const mk = state.mcqMarks[m.id] || {};
      const flags = mk.flags || {};
      const spans = mk.spans || {};
      const resolved = st && (st.ok || st.fixed === true);
      const cardCls = st ? (resolved ? ' mcq-ok' : ' mcq-err') : '';
      const isLocked = !!st;
      const eliminatedOpts = isLocked ? new Set() : getEliminatedOptions(m, flags);

      const hasAnyMarks = Object.values(spans).some(arr => arr && arr.length > 0);

      let stmtHtml = '';
      if (m.statements && m.statements.length > 0) {
        stmtHtml = '<div class="mcq-statements">' + m.statements.map((s, si) => {
          const slotKey = 's' + si;
          return '<div class="mcq-stmt-row">' +
            '<div class="mcq-markable" data-mcq-mark-target="' + m.id + '|' + slotKey + '">' +
              renderMarkedText(s, spans[slotKey], m.id, slotKey) +
            '</div>' +
          tri.statement(state, m.id, si) +
          '</div>';
        }).join('') + '</div>';
      }

      const optsHtml = ['A', 'B', 'C', 'D'].map(k => {
        const slotKey = 'o' + k;
        let cls = 'mcq-opt';
        if (isLocked) cls += ' is-locked';
        if (st) {
          if (k === m.answer) cls += ' opt-correct';
          else if (k === st.pick && !st.ok) cls += ' opt-wrong';
        }
        return tri.row(state, m.id, k, '<div role="button" tabindex="' + (isLocked ? -1 : 0) + '" aria-disabled="' + isLocked +
          '" aria-pressed="' + (st?.pick === k) + '" class="' + cls + '" data-mcq-id="' + m.id + '" data-opt="' + k + '">' +
          '<span class="mcq-opt-key">' + k + '</span>' +
          '<span class="mcq-markable" data-mcq-mark-target="' + m.id + '|' + slotKey + '">' +
            renderMarkedText(m.options[k], spans[slotKey], m.id, slotKey) +
          '</span>' +
        '</div>', eliminatedOpts.has(k));
      }).join('');

      const showExp = (!!st || !!mk.showExp) && !!m.explanation;

      let footHtml = '';
      if (st || hasAnyMarks || mk.showExp) {
        footHtml = '<div class="mcq-foot">' +
          (st
            ? (st.fixed === true ? '<span class="mcq-res-ok">✓ 已在错题本订正（答案：' + m.answer + '）</span>'
                : st.ok ? '<span class="mcq-res-ok">✓ 回答正确（答案：' + m.answer + '）</span>'
                : '<span class="mcq-res-err">✗ 你选了 ' + st.pick + '<span class="ans">正确答案：' + m.answer + '</span></span>')
            : '<span></span>') +
          '<div class="mcq-foot-right">' +
            (st || showExp ? ZZMcqEditor.button(original, state.mcqEdits[m.id]) : '') +
            (hasAnyMarks ? '<button type="button" class="mini-btn" data-mcq-clear-marks="' + m.id + '">清批注</button>' : '') +
            (!st && m.explanation ? '<button type="button" class="mini-btn" data-mcq-toggle-exp="' + m.id + '">' + (mk.showExp ? '收起解析' : '看解析') + '</button>' : '') +
            (st ? '<button type="button" class="mini-btn" data-mcq-reset="' + m.id + '">重做</button>' : '') +
          '</div>' +
        '</div>';
      } else if (m.explanation) {
        // Subtle unobtrusive footer with 看解析 only? Better keep clean until answered or let user peek via subtle button
        footHtml = '<div class="mcq-foot">' +
          '<span></span>' +
          '<div class="mcq-foot-right">' +
            '<button type="button" class="mini-btn" data-mcq-toggle-exp="' + m.id + '">看解析</button>' +
          '</div>' +
        '</div>';
      }

      const view = showExp && ZZMcqFormat.project(m, spans.exp, [], original);
      const expHtml = view
        ? ZZMcqFormat.answerNote(original, state.mcqEdits[m.id]) + '<div class="mcq-exp">' + ZZMcqFormat.title +
          '<span data-mcq-mark-target="' + m.id + '|exp">' +
          ta.render(m.explanation, spans.exp, true, '', true, view) + '</span></div>' + ZZMcqFormat.history(view)
        : '';

      return '<div class="mcq-card' + cardCls + '" data-mcq-card="' + m.id + '">' +
        '<div class="mcq-stem"><span class="mcq-num-tag">' + m.qType + ' ' + m.num + '</span>' +
          '<span class="mcq-markable" data-mcq-mark-target="' + m.id + '|stem">' + renderMarkedText(m.stem, spans.stem, m.id, 'stem') + '</span>' +
        '</div>' +
        stmtHtml +
        '<div class="mcq-options">' + optsHtml + '</div>' +
        footHtml +
        expHtml +
      '</div>';
    }

    // ===== Render 消化清单 Highlighted Text Segment =====
    function mergeHighlightRanges(ranges) {
      if (!ranges || ranges.length <= 1) return ranges ? [...ranges] : [];
      const sorted = [...ranges].sort((a, b) => a.start - b.start || a.end - b.end);
      const merged = [{ ...sorted[0] }];
      for (let i = 1; i < sorted.length; i++) {
        const last = merged[merged.length - 1];
        if (sorted[i].start <= last.end && sorted[i].c === last.c) {
          last.end = Math.max(last.end, sorted[i].end);
        } else {
          merged.push({ ...sorted[i] });
        }
      }
      return merged;
    }

    function renderXhSliceWithHl(segKey, fullSegText, sliceStart, sliceEnd) {
      const ranges = state.xhHighlights?.[segKey];
      if (!ranges || ranges.length === 0) return esc(fullSegText.slice(sliceStart, sliceEnd));
      const sorted = mergeHighlightRanges(ranges);
      let out = '', pos = sliceStart;
      sorted.forEach((r, idx) => {
        const hs = Math.max(pos, Math.min(sliceEnd, r.start));
        const he = Math.max(hs, Math.min(sliceEnd, r.end));
        if (hs > pos) out += esc(fullSegText.slice(pos, hs));
        if (he > hs) {
          out += '<span class="xh-hl" data-hl="' + (Number(r.c) || 0) + '" data-rm-xh-hl="' + esc(segKey) + '|' + idx + '" title="点击取消重点高亮">' + esc(fullSegText.slice(hs, he)) + '</span>';
        }
        pos = he;
      });
      if (pos < sliceEnd) out += esc(fullSegText.slice(pos, sliceEnd));
      return out;
    }

    function renderPlainGap(meta, gapStart, gapEnd) {
      let out = '';
      for (const p of meta.parts) {
        const s = Math.max(gapStart, p.start);
        const e = Math.min(gapEnd, p.end);
        if (e <= s) continue;
        const localS = s - p.start;
        const localE = e - p.start;
        out += '<span class="xh-txt" data-xh-seg="' + esc(p.segKey) + '" data-seg-base="' + localS + '">' +
          renderXhSliceWithHl(p.segKey, p.text, localS, localE) +
        '</span>';
      }
      return out;
    }

    function renderXhBlockMainHtml(blockKey, isEditMode) {
      const meta = blockMetaMap.get(blockKey);
      if (!meta) return '';
      let contentInner = '';
      if (isEditMode) {
        const active = getBlockActiveBlanks(blockKey);
        const chips = active.map(ab => ({
          kind: ab.isCustom ? 'custom' : 'orig',
          id: ab.id,
          start: ab.start,
          end: ab.end,
          text: ab.answer,
        }));
        for (const p of meta.parts) {
          if (p.type === 'blank' && isOrigBlankDisabled(p.id)) {
            const covered = active.some(ab => ab.start < p.end && ab.end > p.start);
            if (!covered) {
              chips.push({ kind: 'disabled', id: p.id, start: p.start, end: p.end, text: p.answer });
            }
          }
        }
        chips.sort((a, b) => a.start - b.start);
        let pos = 0;
        for (const ch of chips) {
          if (ch.start > pos) contentInner += esc(meta.fullText.slice(pos, ch.start));
          if (ch.kind === 'orig') {
            contentInner += '<span class="be-chip be-orig"><span class="be-text">' + esc(ch.text) + '</span>' +
              '<button type="button" class="be-btn be-del" data-be-disable="' + esc(ch.id) + '" title="取消此挖空（恢复正文）" aria-label="取消此挖空"></button></span>';
          } else if (ch.kind === 'custom') {
            contentInner += '<span class="be-chip be-custom"><span class="be-text">' + esc(ch.text) + '</span>' +
              '<button type="button" class="be-btn be-del" data-be-remove="' + esc(blockKey) + '|' + esc(ch.id) + '" title="删除此自定义挖空" aria-label="删除自定义挖空"></button></span>';
          } else {
            contentInner += '<span class="be-chip be-disabled"><span class="be-text">' + esc(ch.text) + '</span>' +
              '<button type="button" class="be-btn be-add" data-be-restore="' + esc(ch.id) + '" title="恢复为原挖空" aria-label="恢复原挖空"></button></span>';
          }
          pos = ch.end;
        }
        if (pos < meta.fullText.length) contentInner += esc(meta.fullText.slice(pos));
      } else {
        const active = getBlockActiveBlanks(blockKey);
        let pos = 0;
        for (const ab of active) {
          if (ab.start > pos) contentInner += renderPlainGap(meta, pos, ab.start);
          contentInner += '<span class="blank-wrap" data-blank-wrap="' + esc(ab.id) + '">' + renderBlankInner(ab.id) + '</span>';
          pos = ab.end;
        }
        if (pos < meta.fullText.length) contentInner += renderPlainGap(meta, pos, meta.fullText.length);
      }

      const wrappedContent = '<span class="xh-block-content" data-xh-content="' + esc(blockKey) + '">' + contentInner + '</span>';
      const mainAttr = ' data-xh-block-main="' + esc(blockKey) + '"';
      if (meta.kind === 'callout') {
        return '<div class="xh-callout"' + mainAttr + '><span class="xh-callout-badge">【' + esc(meta.label) + '】</span>' + wrappedContent + '</div>';
      }
      if (meta.kind === 'h3') return '<div class="xh-h3"' + mainAttr + '>' + wrappedContent + '</div>';
      if (meta.kind === 'h4') return '<div class="xh-h4"' + mainAttr + '>' + wrappedContent + '</div>';
      if (meta.kind === 'h5') return '<div class="xh-h5"' + mainAttr + '>' + wrappedContent + '</div>';
      return '<p' + mainAttr + '>' + wrappedContent + '</p>';
    }

    function renderXhBlockWrapHtml(blockKey, isEditMode) {
      return '<div class="xh-block-wrap" data-xh-block="' + esc(blockKey) + '">' +
        renderXhBlockMainHtml(blockKey, isEditMode) +
      '</div>';
    }

    function renderUnitXhHeaderActionsHtml(uid) {
      const isEditing = editingBlankUnits.has(uid);
      const hasOv = unitHasBlankOverrides(uid);
      if (isEditing) {
        return (hasOv ? '<button type="button" class="mini-btn be-reset-btn" data-unit-reset-overrides="' + esc(uid) + '">恢复本节默认</button>' : '') +
          '<button type="button" class="mini-btn be-done-btn" data-unit-edit-blanks="' + esc(uid) + '">完成调整</button>';
      }
      return '<button type="button" class="mini-btn primary" data-unit-check-xh="' + esc(uid) + '">核对已填</button>' +
        '<button type="button" class="mini-btn" data-unit-reveal-xh="' + esc(uid) + '">显示全部答案</button>' +
        '<button type="button" class="mini-btn" data-unit-reset-xh="' + esc(uid) + '">清空本节</button>' +
        '<button type="button" class="mini-btn be-toggle-btn' + (hasOv ? ' has-overrides' : '') + '" data-unit-edit-blanks="' + esc(uid) + '" title="自定义增删本节挖空（全局共享）">调挖空</button>';
    }

    function renderUnitXhSectionInnerHtml(uid) {
      const isEditing = editingBlankUnits.has(uid);
      const blockKeys = unitBlockKeysMap.get(uid) || [];
      let ribbonHtml = '';
      if (isEditing) {
        const syncLabel = overridesSyncStatus === 'saving'
          ? '同步中…'
          : (overridesSyncStatus === 'err'
              ? '同步失败'
              : (overridesSyncStatus === 'local' ? '本地离线缓存' : '已同步至全局'));
        const syncCls = 'be-ribbon-sync' + (overridesSyncStatus !== 'ok' ? (' is-' + overridesSyncStatus) : '');
        ribbonHtml = '<div class="be-ribbon">' +
          '<span>调挖空模式：点 <b>×</b> 取消/删除挖空 · 点 <b>+</b> 恢复原挖空 · 拖选正文立即设为新挖空</span>' +
          '<span class="' + syncCls + '">' + syncLabel + '</span>' +
        '</div>';
      }
      return ribbonHtml + '<div class="xh-body">' +
        blockKeys.map(bk => renderXhBlockWrapHtml(bk, isEditing)).join('') +
      '</div>';
    }

    function rerenderXhBlock(blockKey) {
      const meta = blockMetaMap.get(blockKey);
      if (!meta) return;
      const el = document.querySelector('[data-xh-block-main="' + blockKey + '"]');
      if (el) {
        el.outerHTML = renderXhBlockMainHtml(blockKey, editingBlankUnits.has(meta.unitId));
      }
    }

    function rerenderUnitXh(uid) {
      const card = document.querySelector('.unit-card[data-unit-id="' + uid + '"]');
      if (!card) return;
      card.classList.toggle('is-editing-blanks', editingBlankUnits.has(uid));
      const actionsEl = card.querySelector('.xh-header-actions');
      if (actionsEl) actionsEl.innerHTML = renderUnitXhHeaderActionsHtml(uid);
      const secEl = card.querySelector('.xh-section');
      if (secEl) secEl.innerHTML = renderUnitXhSectionInnerHtml(uid);
    }

    let margins;
    function saveProjected() {
      if (new Blob([JSON.stringify({ state })]).size > 2 * 1024 * 1024) return false;
      return saveState(true);
    }

    function lectureProjection(blockKey, el, n) {
      const meta = blockMetaMap.get(blockKey);
      const item = {
        scopeKey: 'block:' + blockKey,
        quote: typeof n.quote === 'string' ? n.quote : '', body: n.content || n.text, color: n.color, headerEl: el,
        change: ZZMarginNotes.journalChange(() => state, saveProjected, blockKey, n),
      };
      if (pkMap.has(blockKey)) {
        const target = n.targets?.[0];
        return { ...item, scopeKey: 'paikeng:' + blockKey, slotEl: el, start: target?.start, end: target?.end };
      }
      if (!meta || !el) return item;
      if (editingBlankUnits.has(meta.unitId)) return { ...item, collapsed: true };
      const spans = [];
      if (Array.isArray(n.targets) && n.targets.length) {
        for (const target of n.targets) {
          const p = meta.parts.find(part => part.segKey === target?.segKey);
          if (!p || !Number.isInteger(target.start) || !Number.isInteger(target.end) ||
              target.start < 0 || target.end <= target.start || target.end > p.end - p.start) return item;
          spans.push([p.start + target.start, p.start + target.end]);
        }
        const clean = text => text.replace(/\s+/g, ' ').trim();
        const selected = spans.map(([a,b]) => meta.fullText.slice(a,b)).join('');
        const full = meta.fullText.slice(spans[0][0], spans.at(-1)[1]);
        if (item.quote && ![clean(selected), clean(full)].includes(clean(item.quote))) return item;
      } else if (item.quote) {
        const start = meta.fullText.indexOf(item.quote);
        if (start < 0 || start !== meta.fullText.lastIndexOf(item.quote)) return item;
        spans.push([start, start + item.quote.length]);
      }
      const ranges = [];
      for (const [a, b] of spans) {
        const found = ZZMarginNotes.fragments(el, a, b, node => {
          const blank = blankMap.get(node.dataset.blankWrap);
          if (blank) return { length: blank.end - blank.start, masked: !!node.querySelector('input') };
        });
        if (found.masked) return { ...item, collapsed: true };
        if (!found.ranges.length) return item;
        ranges.push(...found.ranges);
      }
      return { ...item, ranges, verified: true };
    }

    function studyAnchors() {
      const quoteNotes = [], marginSlots = [], marginNotes = [];
      const blocks = new Map(), questions = new Map();
      function slot(el, blockId, part, label, scopeKey) {
        if (el) marginSlots.push({ el, blockId, part, label, scopeKey });
      }
      for (const card of contentRoot.querySelectorAll('[data-unit-id]')) {
        const id = card.dataset.unitId;
        slot(card.querySelector('.unit-header'), id, 'header', '单元', 'unit:' + id);
      }
      for (const el of contentRoot.querySelectorAll('[data-xh-content]')) {
        const key = el.dataset.xhContent;
        blocks.set(key, el);
        if (!editingBlankUnits.has(blockMetaMap.get(key)?.unitId)) slot(el.parentElement, key, 'paragraph', '段落', 'block:' + key);
      }
      for (const el of contentRoot.querySelectorAll('[data-pk-key]')) {
        const key = el.dataset.pkKey;
        blocks.set(key, el.querySelector('[data-pk-text]'));
        slot(el, key, 'paikeng', '排坑条目', 'paikeng:' + key);
      }
      for (const [key, notes] of Object.entries(state.notes)) {
        if (!Array.isArray(notes)) continue;
        for (const n of notes) {
          if (n && !n.deleted && (n.content || n.text)) quoteNotes.push(lectureProjection(key, blocks.get(key), n));
        }
      }
      for (const card of contentRoot.querySelectorAll('[data-mcq-card]')) {
        const id = card.dataset.mcqCard;
        questions.set(id, card);
        const stem = card.querySelector('.mcq-stem'), exp = card.querySelector('.mcq-exp');
        const scopeKey = 'mcq:' + id;
        slot(stem, id, 'stem', '题干', scopeKey);
        slot(exp, id, 'exp', '解析', scopeKey);
        const spans = state.mcqMarks[id]?.spans;
        if (!spans) continue;
        for (const el of card.querySelectorAll('[data-mcq-mark-target]')) {
          quoteNotes.push(...ZZMarginNotes.markNotes(el, mcqData, 'mcq', scopeKey));
        }
        if (!exp && Array.isArray(spans.exp)) for (const m of spans.exp) {
          if (m?.kind === 'note' && !m.deleted && m.note) quoteNotes.push({ scopeKey, collapsed: true, headerEl: stem });
        }
      }
      for (const n of state.marginNotes) {
        const { blockId, part } = n.target;
        const card = questions.get(blockId);
        const folded = part === 'exp' && card && !card.querySelector('.mcq-exp');
        const editing = editingBlankUnits.has(blockMetaMap.get(blockId)?.unitId);
        marginNotes.push(folded || editing ? { ...n, collapsed: true, headerEl: card || blocks.get(blockId) } : n);
      }
      return { quoteNotes, marginNotes, marginSlots };
    }

    function mountMargins() {
      if (ZZReturnAnchor.reader) return;
      margins = ZZMarginNotes.mountStudy({
        moduleId: 'zhengzhi', paperEl: contentRoot.closest('main'), contentEl: contentRoot, getAnchors: studyAnchors,
        getObstructions: () => ({ directory: document.getElementById('tocSidebar'),
          topbar: document.querySelector('.topbar'), drawing: window.ZZShell?.draw?.isOn() }),
        getState: () => state, save: saveProjected, saveLocal: saveLocalOnly,
        sync: () => IS_ONLINE && currentUser ? flushCloudSync(false) : true,
      });
    }

    // ===== Initial Full Render (All 60 Units Top-to-Bottom) =====
    function renderAll() {
      const tocParts = [];
      const contentChunks = [];

      for (const part of DATA.parts) {
        tocParts.push('<div class="toc-part"><div class="toc-part-title">' + esc(part.title) + '</div>');
        contentChunks.push(
          '<div class="part-banner" id="' + part.id + '">' +
            '<div class="part-kicker">POLITICAL THEORY · PART ' + part.num + '</div>' +
            '<h2>' + esc(part.title) + '</h2>' +
          '</div>'
        );

        for (const ch of part.chapters) {
          if (ch.title) {
            tocParts.push('<div class="toc-chapter-title">' + esc(ch.title) + '</div>');
            contentChunks.push('<div class="chapter-banner" id="' + ch.id + '">' + esc(ch.title) + '</div>');
          }

          for (const u of ch.units) {
            const uMcqCount = u.mcqs.length;

            tocParts.push(
              '<a class="toc-link" href="#' + u.id + '" data-toc-unit="' + u.id + '">' +
                '<span class="toc-title">' + esc(u.title) + '</span>' +
                '<span class="toc-dot" id="toc-dot-' + u.id + '"></span>' +
              '</a>'
            );

            const xhSectionInner = renderUnitXhSectionInnerHtml(u.id);
            const xhHeaderActions = renderUnitXhHeaderActionsHtml(u.id);
            const editCardCls = editingBlankUnits.has(u.id) ? ' is-editing-blanks' : '';

            const pkHtml = u.paikengGroups.map((g, gi) => {
              const gTitle = u.paikengGroups.length > 1 ? '<div class="pk-group-title">' + esc(g.title) + '</div>' : '';
              const itemsHtml = g.items.map((it, ii) => renderPkItemHtml(u.id + '-pk-' + gi + '-' + ii)).join('');
              return gTitle + itemsHtml;
            }).join('');

            const mcqHtml = u.mcqs.map(m => renderMcqHtml(m)).join('');

            const searchBlob = (u.title + ' ' + u.chapterTitle + ' ' + u.badge + ' ' +
              u.blocks.map(b => b.text || (b.segments || []).map(s => s.type === 'blank' ? s.answer : s.text).join('')).join(' ')).toLowerCase();

            contentChunks.push(
              '<article class="unit-card' + editCardCls + '" id="' + u.id + '" data-unit-id="' + u.id + '" data-search="' + esc(searchBlob) + '">' +
                '<header class="unit-header">' +
                  '<div class="unit-title-wrap">' +
                    (u.badge ? '<span class="unit-badge">' + esc(u.badge) + '</span>' : '') +
                    '<h3 class="unit-title">' + esc(u.title) + '</h3>' +
                  '</div>' +
                  '<div class="sub-actions xh-header-actions">' +
                    xhHeaderActions +
                  '</div>' +
                '</header>' +

                '<section class="sub-section xh-section">' +
                  xhSectionInner +
                '</section>' +

                '<section class="sub-section pk-section">' +
                  '<div class="sub-bar">' +
                    '<div class="sub-actions">' +
                      '<button type="button" class="mini-btn" data-unit-reveal-pk="' + u.id + '">本节看答案</button>' +
                      '<button type="button" class="mini-btn" data-unit-reset-pk="' + u.id + '">重练本节</button>' +
                    '</div>' +
                  '</div>' +
                  '<div class="pk-list">' + pkHtml + '</div>' +
                '</section>' +

                (uMcqCount > 0 ? (
                  '<section class="sub-section mcq-section">' +
                    '<div class="sub-bar">' +
                      '<div class="sub-actions">' +
                        '<button type="button" class="mini-btn" data-unit-reset-mcq="' + u.id + '">重做本节</button>' +
                      '</div>' +
                    '</div>' +
                    '<div class="mcq-list">' + mcqHtml + '</div>' +
                  '</section>'
                ) : '') +
              '</article>'
            );
          }
        }
        tocParts.push('</div>');
      }

      document.getElementById('tocTree').innerHTML = tocParts.join('');
      document.getElementById('contentRoot').innerHTML = contentChunks.join('');
      updateAllStats();
    }

    // ===== Stats Updating =====
    function updateUnitStats(unitId) {
      const u = unitMap.get(unitId);
      if (!u) return;
      const activeBlanks = unitActiveBlanksMap.get(unitId) || [];
      let bTotal = activeBlanks.length, bOk = 0, pkTotal = 0, pkOk = 0, mTotal = u.mcqs.length, mOk = 0;
      for (const bid of activeBlanks) {
        if (state.blanks[bid]?.graded && state.blanks[bid]?.ok) bOk++;
      }
      u.paikengGroups.forEach((g, gi) => {
        g.items.forEach((_, ii) => {
          pkTotal++;
          const st = state.pk[u.id + '-pk-' + gi + '-' + ii];
          if (st?.mode === 'graded' && st?.status === 'ok') pkOk++;
        });
      });
      for (const m of u.mcqs) {
        if (state.mcqs[m.id]?.ok || state.mcqs[m.id]?.fixed === true) mOk++;
      }

      const dotEl = document.getElementById('toc-dot-' + unitId);
      const tocLink = document.querySelector('[data-toc-unit="' + unitId + '"]');
      if (dotEl && tocLink) {
        const doneAll = (bOk === bTotal) && (pkOk === pkTotal) && (mOk === mTotal);
        if (doneAll && (bTotal + pkTotal + mTotal > 0)) {
          dotEl.textContent = '✓';
          tocLink.classList.add('done');
        } else {
          const doneSum = bOk + pkOk + mOk;
          const totSum = bTotal + pkTotal + mTotal;
          dotEl.textContent = doneSum > 0 ? Math.round((doneSum / totSum) * 100) + '%' : '';
          tocLink.classList.remove('done');
        }
      }
    }

    function updateGlobalStats() {
      let bOk = 0, pkOk = 0, mOk = 0;
      for (const id of blankMap.keys()) {
        if (state.blanks[id]?.graded && state.blanks[id]?.ok) bOk++;
      }
      for (const k of pkMap.keys()) {
        if (state.pk[k]?.mode === 'graded' && state.pk[k]?.status === 'ok') pkOk++;
      }
      for (const id of mcqMap.keys()) {
        if (state.mcqs[id]?.ok || state.mcqs[id]?.fixed === true) mOk++;
      }
      document.getElementById('statBlankOk').textContent = bOk;
      document.getElementById('statBlankTotal').textContent = blankMap.size;
      document.getElementById('statPkOk').textContent = pkOk;
      document.getElementById('statPkTotal').textContent = pkMap.size;
      document.getElementById('statMcqOk').textContent = mOk;
      document.getElementById('statMcqTotal').textContent = mcqMap.size;
    }

    function updateAllStats() {
      for (const uid of unitMap.keys()) updateUnitStats(uid);
      updateGlobalStats();
    }

    // ===== Interaction 1: Blanks =====
    function rerenderBlank(id) {
      const wrap = document.querySelector('[data-blank-wrap="' + id + '"]');
      if (wrap) wrap.innerHTML = renderBlankInner(id);
    }

    function gradeBlank(id, currentVal) {
      const info = blankMap.get(id);
      if (!info) return;
      const val = (currentVal !== undefined ? currentVal : (state.blanks[id]?.val || '')).trim();
      const { ok, matchedAnswer } = evaluateSingleBlank(id, val);
      state.blanks[id] = matchedAnswer && matchedAnswer !== info.answer
        ? { val, graded: true, ok, matchedAnswer }
        : { val, graded: true, ok };
      saveState();
      rerenderBlank(id);
      updateUnitStats(info.unitId);
      updateGlobalStats();
    }

    function focusNextBlank(currentId) {
      const ids = unitActiveBlanksMap.get(blankMap.get(currentId)?.unitId) || [];
      const idx = ids.indexOf(currentId);
      if (idx < 0) return;
      for (let i = idx + 1; i < ids.length; i++) {
        const inp = document.querySelector('input[data-blank-id="' + ids[i] + '"]:enabled');
        if (!inp || inp.value.trim() || !inp.getClientRects().length) continue;
        inp.focus();
        return;
      }
    }

    let isComposingInput = false;
    document.addEventListener('compositionstart', () => { isComposingInput = true; });
    document.addEventListener('compositionend', () => { isComposingInput = false; });

    const contentRoot = document.getElementById('contentRoot');
  if (!ZZReturnAnchor.reader) tri.bind(contentRoot, {
    bank: 'zhengzhi', getState: () => state, save: () => saveState(true, true), notice: showToast,
    infer(id, key) {
      const m = mcqMap.get(id)?.mcq;
      return !!m && !state.mcqs[id] && getEliminatedOptions(m, state.mcqMarks[id]?.flags).has(key);
    }
  });

    contentRoot.addEventListener('input', (e) => {
      const inp = e.target.closest('input.blank-input');
      if (!inp) return;
      const id = inp.dataset.blankId;
      const info = blankMap.get(id);
      if (!info) return;
      state.blanks[id] = { val: inp.value, graded: false, ok: false };
      inp.style.width = blankWidthEm(info.answer, inp.value);
      saveState();
    });

    contentRoot.addEventListener('keydown', (e) => {
      const option = e.target.closest('.mcq-opt:not(.is-locked)');
      if (option && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        option.click();
        return;
      }
      const inp = e.target.closest('input.blank-input');
      if (!inp) return;
      if (e.key === 'Enter' && !e.isComposing && !isComposingInput && e.keyCode !== 229) {
        e.preventDefault();
        const id = inp.dataset.blankId;
        gradeBlank(id, inp.value);
        if (state.blanks[id]?.ok) focusNextBlank(id);
      }
    });

    // ===== Interaction 2: 排坑手册 Drag-Select & Unified unionRange Matcher =====
    const pkPopover = document.getElementById('pkPopover');
    const pkPopTarget = document.getElementById('pkPopTarget');
    const pkPopInput = document.getElementById('pkPopInput');
    const pkPopSubmit = document.getElementById('pkPopSubmit');
    const pkPopClose = document.getElementById('pkPopClose');
    let activePkSel = null;

    let activeXhNote = null; // { blockKey, quote, editId?: string, hlTargets?: [{segKey, start, end}] }

    function getOffsetWithinElement(el, container, offset) {
      const tmp = document.createRange();
      tmp.setStart(el, 0);
      tmp.setEnd(container, offset);
      return ta.plain(tmp).length;
    }

    function collectXhHighlightTargets(xhBlockEl, range) {
      const targets = [];
      xhBlockEl.querySelectorAll('.xh-txt[data-xh-seg]').forEach(segEl => {
        if (!range.intersectsNode(segEl)) return;
        const segKey = segEl.dataset.xhSeg;
        const base = parseInt(segEl.dataset.segBase || '0', 10);
        const sliceLen = getOffsetWithinElement(segEl, segEl, segEl.childNodes.length);
        if (sliceLen === 0) return;
        const start = segEl.contains(range.startContainer)
          ? getOffsetWithinElement(segEl, range.startContainer, range.startOffset)
          : 0;
        const end = segEl.contains(range.endContainer)
          ? getOffsetWithinElement(segEl, range.endContainer, range.endOffset)
          : sliceLen;
        const localS = Math.max(0, Math.min(sliceLen, start));
        const localE = Math.max(localS, Math.min(sliceLen, end));
        if (localE > localS) targets.push({ segKey, start: base + localS, end: base + localE });
      });
      return targets;
    }

    function saveBlankOverrides(immediate) {
      if (ZZReturnAnchor.reader) return;
      knowledge?.invalidate();
      saveOverridesLocalCache(blankOverrides);
      if (!IS_ONLINE) {
        overridesSyncStatus = 'local';
        updateEditRibbonSyncBadges();
        return;
      }
      overridesDirty = true;
      overridesSyncStatus = 'saving';
      updateEditRibbonSyncBadges();
      clearTimeout(overridesSaveTimer);
      if (immediate) {
        flushBlankOverridesSync(false, () => openAuthModal('login'));
      } else {
        overridesSaveTimer = setTimeout(() => flushBlankOverridesSync(false, () => openAuthModal('login')), 180);
      }
    }

    async function refreshBlankOverridesFromServer() {
      if (!IS_ONLINE || overridesDirty || overridesSaving) return false;
      try {
        const resp = await fetch('/api/modules/zhengzhi/blank-overrides', { credentials: 'same-origin', cache: 'no-store' });
        if (!resp.ok) return false;
        const json = await resp.json();
        if (!json || !json.overrides) return false;
        const fresh = normalizeBlankOverridesObj(json.overrides);
        const changed = JSON.stringify(fresh) !== JSON.stringify(blankOverrides);
        if (changed) {
          blankOverrides = fresh;
          saveOverridesLocalCache(blankOverrides);
          rebuildActiveBlanks();
        }
        return changed;
      } catch (e) {
        return false;
      }
    }

    function onBlankOverridesMutated(uid, blockKey) {
      rebuildActiveBlanks();
      if (blockKey) {
        rerenderXhBlock(blockKey);
        const card = document.querySelector('.unit-card[data-unit-id="' + uid + '"]');
        const actionsEl = card && card.querySelector('.xh-header-actions');
        if (actionsEl) actionsEl.innerHTML = renderUnitXhHeaderActionsHtml(uid);
      } else {
        rerenderUnitXh(uid);
      }
      updateUnitStats(uid);
      updateGlobalStats();
      saveBlankOverrides(false);
    }

    function closeAllPopovers() {
      pkPopover.classList.remove('show');
      ta.close();
      activePkSel = null;
      activeXhNote = null;
    }

    const positionPopover = window.ZZPositionPopover;

    function rerenderPkItem(pkKey) {
      const el = document.querySelector('[data-pk-key="' + pkKey + '"]');
      if (el) el.outerHTML = renderPkItemHtml(pkKey);
      const meta = pkMap.get(pkKey);
      if (meta) { updateUnitStats(meta.unitId); updateGlobalStats(); }
    }

    function rerenderMcqCard(mid) {
      const meta = mcqMap.get(mid);
      if (!meta) return;
      const card = document.querySelector('[data-mcq-card="' + mid + '"]');
      if (card) card.outerHTML = renderMcqHtml(meta.mcq);
      updateUnitStats(meta.unitId);
      updateGlobalStats();
    }

    // Generic helper to map DOM selection range inside container with existing inline spans back to original plain-text offsets
    function getOriginalOffsets(containerEl, range, existingSpans, skipClass) {
      if (!containerEl.contains(range.startContainer) || !containerEl.contains(range.endContainer)) return null;
      if (range.startContainer.nodeType !== Node.TEXT_NODE || range.endContainer.nodeType !== Node.TEXT_NODE) return null;
      if (range.startContainer.parentElement !== containerEl || range.endContainer.parentElement !== containerEl) return null;

      const sorted = [...(existingSpans || [])].sort((a, b) => a.start - b.start);
      let origPos = 0, idx = 0, startOffset = -1, endOffset = -1;

      for (const node of containerEl.childNodes) {
        if (node.nodeType === Node.TEXT_NODE) {
          const len = node.nodeValue.length;
          if (node === range.startContainer) startOffset = origPos + range.startOffset;
          if (node === range.endContainer) endOffset = origPos + range.endOffset;
          origPos += len;
        } else if (node.nodeType === Node.ELEMENT_NODE && skipClass.some(c => node.classList.contains(c))) {
          if (idx < sorted.length) {
            origPos = sorted[idx].end;
            idx++;
          }
        }
      }
      if (startOffset < 0 || endOffset <= startOffset) return null;
      for (const sp of sorted) {
        if (Math.max(startOffset, sp.start) < Math.min(endOffset, sp.end)) return null;
      }
      return { start: startOffset, end: endOffset };
    }

    function buildExpectedSentence(item) {
      if (item.isCorrect || !item.spans || item.spans.length === 0) return item.text;
      const sorted = item.spans.map((sp, i) => ({ ...sp, corr: item.corrections[i] ?? item.ansRaw })).sort((a, b) => a.start - b.start);
      let out = '', pos = 0;
      for (const sp of sorted) {
        if (sp.start > pos) out += item.text.slice(pos, sp.start);
        out += sp.corr;
        pos = sp.end;
      }
      if (pos < item.text.length) out += item.text.slice(pos);
      return out;
    }

    function buildUserSentence(text, edits) {
      const sorted = [...edits].sort((a, b) => a.start - b.start);
      let out = '', pos = 0;
      for (const ed of sorted) {
        if (ed.start > pos) out += text.slice(pos, ed.start);
        out += ed.val;
        pos = ed.end;
      }
      if (pos < text.length) out += text.slice(pos);
      return out;
    }

    // Unified unionRange matcher: handles narrower selections (e.g. 新变化->没有变 inside 国际地位和基本国情新变化->国际地位和基本国情没有变),
    // exact selections (十九大->十八大), AND wider selections (党的十九大->党的十八大)!
    function doesSingleEditMatchSpan(item, edit, spanIdx) {
      const sp = item.spans[spanIdx];
      const corr = item.corrections[spanIdx] ?? item.ansRaw;
      if (!sp) return false;

      const overlap = Math.min(edit.end, sp.end) - Math.max(edit.start, sp.start);
      if (overlap <= 0) return false;

      const uStart = Math.min(edit.start, sp.start);
      const uEnd = Math.max(edit.end, sp.end);
      const userWindow = item.text.slice(uStart, edit.start) + edit.val + item.text.slice(edit.end, uEnd);
      const expWindow = item.text.slice(uStart, sp.start) + corr + item.text.slice(sp.end, uEnd);

      if (isPkEqual(userWindow, expWindow) || isPkEqual(edit.val, corr)) {
        return true;
      }

      // Also compare directly against the minimal core correction when user selected a narrower sub-phrase!
      const { minCorr } = getMinimalCoreCorrection(sp.text, corr);
      if (minCorr && isPkEqual(edit.val, minCorr)) {
        return true;
      }

      // For the 3 explanatory/conceptual items (e.g. 不可完全放开 / 没有谁更重要 / 高等教育尚未超过90%)
      if (item.isConceptual && normAnswer(edit.val).length >= 1) {
        // User accurately spotted the trap phrase and offered a meaningful correction/deletion
        const uNorm = normAnswer(edit.val);
        const tNorm = normAnswer(corr);
        if (uNorm !== normAnswer(item.text.slice(edit.start, edit.end))) {
          let hits = 0;
          for (const ch of Array.from(new Set(Array.from(uNorm)))) {
            if (tNorm.includes(ch)) hits++;
          }
          if (hits >= 2 || /删|去|无|不|未|60%|并非|辩证|压减|缩减|放宽/.test(uNorm)) return true;
        }
      }
      return false;
    }

    function evaluatePkEdits(pkKey, forceFinal) {
      const { item } = pkMap.get(pkKey);
      const st = state.pk[pkKey];
      if (!st) return;

      if (item.isCorrect) {
        st.edits.forEach(ed => { ed.matched = false; });
        st.mode = 'graded';
        st.status = 'err';
        saveState();
        rerenderPkItem(pkKey);
        return;
      }

      // Always check full resulting sentence first (with semantic synonym equivalence!)
      const userSent = buildUserSentence(item.text, st.edits);
      const expSent = buildExpectedSentence(item);
      if (isPkEqual(userSent, expSent)) {
        st.edits.forEach(ed => { ed.matched = true; });
        st.mode = 'graded';
        st.status = 'ok';
        saveState();
        rerenderPkItem(pkKey);
        return;
      }

      const usedSpan = new Set();
      let matchedCount = 0;
      let hitTrap = false;
      for (const ed of st.edits) {
        let hitIdx = -1;
        for (let si = 0; si < item.spans.length; si++) {
          if (usedSpan.has(si)) continue;
          if (doesSingleEditMatchSpan(item, ed, si)) { hitIdx = si; break; }
        }
        if (hitIdx >= 0) {
          usedSpan.add(hitIdx);
          ed.matched = true;
          matchedCount++;
          hitTrap = true;
        } else {
          let nearIdx = -1;
          for (let si = 0; si < item.spans.length; si++) {
            const sp = item.spans[si];
            if (Math.min(ed.end, sp.end) - Math.max(ed.start, sp.start) > 0) { nearIdx = si; break; }
          }
          ed.matched = false;
          if (nearIdx >= 0) {
            hitTrap = true;
            if (!item.isConceptual) {
              const sp = item.spans[nearIdx];
              const corr = item.corrections[nearIdx] ?? item.ansRaw;
              const { pre, suf, minCorr } = getMinimalCoreCorrection(sp.text, corr);
              const coreStart = sp.start + pre;
              const coreEnd = sp.end - suf;
              if (ed.start <= coreStart && ed.end >= coreEnd) {
                // Build exact expected replacement for user's exact selection bounds!
                ed.expected = item.text.slice(ed.start, coreStart) + minCorr + item.text.slice(coreEnd, ed.end);
              } else {
                ed.expected = minCorr || corr;
              }
            }
          }
        }
      }
      st.hitTrap = hitTrap;

      const totalNeeded = Math.max(1, item.spans.length);
      if (matchedCount === totalNeeded && st.edits.length === totalNeeded) {
        st.mode = 'graded';
        st.status = 'ok';
      } else if (!forceFinal && totalNeeded > 1 && st.edits.length < totalNeeded && matchedCount === st.edits.length) {
        st.mode = 'editing';
        st.status = 'partial';
      } else {
        st.mode = 'graded';
        st.status = 'err';
      }
      saveState();
      rerenderPkItem(pkKey);
    }

    function applyPkPopoverEdit() {
      if (!activePkSel) return;
      const val = pkPopInput.value.trim();
      if (!val) { pkPopInput.focus(); return; }
      const { pkKey, start, end, orig } = activePkSel;
      const st = state.pk[pkKey] || { mode: 'editing', edits: [] };
      st.edits = (st.edits || []).concat([{ start, end, orig, val }]);
      st.mode = 'editing';
      state.pk[pkKey] = st;
      closeAllPopovers();
      evaluatePkEdits(pkKey, false);
    }

    function mcqData(slot) {
      const [mid, key] = slot.dataset.mcqMarkTarget.split('|');
      const list = state.mcqMarks[mid]?.spans?.[key] || [];
      const original = key === 'exp' && mcqMap.get(mid)?.mcq;
      return {
        list,
        view: original ? ZZMcqFormat.project(ZZQuizState.effective(original, state.mcqEdits[mid]), list, [], original) : null,
        set(list) {
          const prior = state.mcqMarks[mid];
          const mark = { flags: {}, ...prior, spans: { ...prior?.spans } };
          if (list.length) mark.spans[key] = list;
          else delete mark.spans[key];
          state.mcqMarks[mid] = mark;
          if (saveProjected() === false) {
            if (prior) state.mcqMarks[mid] = prior;
            else delete state.mcqMarks[mid];
            return false;
          }
          rerenderMcqCard(mid);
        }
      };
    }
    ta.bind(contentRoot, '[data-mcq-mark-target]', mcqData);

    // 与消化清单共用手账编辑器及 targets 格式。每条排坑原句只有一个文本段。
    function openPkNote(pkKey, selection) {
      if (!selection || ZZReturnAnchor.reader) return;
      const { quote, start, end, rect } = selection;
      closeAllPopovers();
      activeXhNote = { blockKey: pkKey, quote, hlTargets: [{ segKey: pkKey + '|0', start, end }] };
      ta.open({ variant: 'lecture', rect, save: saveXhNote });
    }
    if (!ZZReturnAnchor.reader) ZZMarginNotes.addNoteChoice(pkPopClose, () => {
      if (activePkSel) openPkNote(activePkSel.pkKey, { ...activePkSel, quote: activePkSel.orig });
    });

    // Unified mouseup handler for BOTH 排坑手册 AND 选择题 personal markup!
    contentRoot.addEventListener('mouseup', (e) => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
      const selectedStr = sel.toString().trim();
      if (!selectedStr) return;

      const range = sel.getRangeAt(0);

      // 1. Check 排坑手册 text
      const pkTextEl = e.target.closest('.pk-text');
      if (pkTextEl) {
        const pkKey = pkTextEl.dataset.pkText;
        const st = state.pk[pkKey];
        if (st && st.mode === 'graded') return openPkNote(pkKey, ZZMarginNotes.originalSelection(pkTextEl, range));
        const offsets = getOriginalOffsets(pkTextEl, range, st?.edits, ['pk-edit-del']);
        if (!offsets) return;
        const { item } = pkMap.get(pkKey);
        const orig = item.text.slice(offsets.start, offsets.end);
        if (!orig.trim()) return;

        closeAllPopovers();
        activePkSel = { pkKey, start: offsets.start, end: offsets.end, orig, rect: range.getBoundingClientRect() };
        pkPopTarget.textContent = orig;
        pkPopInput.value = '';
        positionPopover(pkPopover, activePkSel.rect);
        setTimeout(() => { if (activePkSel) pkPopInput.focus({ preventScroll: true }); }, 10);
        return;
      }

      // 3. Check 消化清单 block text
      const xhBlockEl = e.target.closest('[data-xh-block]');
      if (xhBlockEl && !e.target.closest('input.blank-input')) {
        if (!xhBlockEl.contains(range.startContainer) || !xhBlockEl.contains(range.endContainer)) return;

        const blockKey = xhBlockEl.dataset.xhBlock;
        const meta = blockMetaMap.get(blockKey);
        if (!meta) return;

        // 3a. Pure Blank Edit Mode (调挖空): drag-select text directly turns it into a custom blank (no popover conflict!)
        if (editingBlankUnits.has(meta.unitId)) {
          if (e.target.closest('.be-btn')) return;
          const contentEl = xhBlockEl.querySelector('[data-xh-content]');
          if (!contentEl || !contentEl.contains(range.startContainer) || !contentEl.contains(range.endContainer)) return;

          const rawStart = getOffsetWithinElement(contentEl, range.startContainer, range.startOffset);
          const rawEnd = getOffsetWithinElement(contentEl, range.endContainer, range.endOffset);
          try { window.getSelection().removeAllRanges(); } catch (err) {}

          if (rawEnd <= rawStart) return;
          let start = rawStart;
          let end = Math.min(meta.fullText.length, rawEnd);
          while (start < end && /\s/.test(meta.fullText[start])) start++;
          while (end > start && /\s/.test(meta.fullText[end - 1])) end--;
          if (end <= start) return;

          const phrase = meta.fullText.slice(start, end);
          if (phrase.length > 60) {
            showToast('单次挖空建议不超过 60 个字');
            return;
          }
          if (/^[\s，。、；：！？“”‘’"'（）()【】《》—·…\-.,;:!?]+$/.test(phrase)) {
            showToast('不能只把标点符号设为挖空');
            return;
          }

          const activeBlanks = getBlockActiveBlanks(blockKey);
          if (activeBlanks.some(ab => ab.start < end && ab.end > start)) {
            showToast('所选范围与现有挖空重叠，请先点 × 取消原挖空');
            return;
          }

          // Smart restore: if selection exactly matches a disabled original blank, restore it cleanly
          const exactDisabledOrig = meta.parts.find(
            p => p.type === 'blank' && isOrigBlankDisabled(p.id) && p.start === start && p.end === end
          );
          if (exactDisabledOrig) {
            delete blankOverrides.disabled[exactDisabledOrig.id];
            onBlankOverridesMutated(meta.unitId, blockKey);
            return;
          }

          if (!blankOverrides.added) blankOverrides.added = {};
          const list = (blankOverrides.added[blockKey] || []).slice();
          const id = 'cb-' + blockKey + '-' + start + '-' + end;
          list.push({ id, start, end, answer: phrase });
          list.sort((a, b) => a.start - b.start);
          blankOverrides.added[blockKey] = list;
          onBlankOverridesMutated(meta.unitId, blockKey);
          return;
        }

        // 3b. Normal Study Mode: drag-select opens expansion note / highlight popover (100% unchanged!)
        const quote = ta.plain(range).replace(/✓/g, '').replace(/\s+/g, ' ').trim();
        if (!quote) return;

        const hlTargets = collectXhHighlightTargets(xhBlockEl, range);

        closeAllPopovers();
        activeXhNote = { blockKey, quote, editId: null, hlTargets };
        ta.open({ variant: 'lecture', rect: range.getBoundingClientRect(),
          highlight: hlTargets.length ? applyXhHighlight : null, save: saveXhNote });
      }
    });

    pkPopSubmit.addEventListener('click', applyPkPopoverEdit);
    pkPopClose.addEventListener('click', closeAllPopovers);
    pkPopInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing && !isComposingInput && e.keyCode !== 229) {
        e.preventDefault();
        applyPkPopoverEdit();
      } else if (e.key === 'Escape') {
        closeAllPopovers();
      }
    });

    function saveXhNote(content, color) {
      if (!activeXhNote) return false;
      const { blockKey, quote } = activeXhNote;
      if (!state.notes) state.notes = {};
      const prior = state.notes[blockKey];
      state.notes[blockKey] = (prior || []).slice();
      state.notes[blockKey].push({
        id: 'n-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
        quote, color, targets: activeXhNote.hlTargets,
        content,
        updatedAt: Date.now(),
      });
      if (saveProjected() === false) {
        if (prior) state.notes[blockKey] = prior;
        else delete state.notes[blockKey];
        return false;
      }
      closeAllPopovers();
      try { window.getSelection().removeAllRanges(); } catch (e) {}
      margins?.refresh();
    }

    function applyXhHighlight(c) {
      if (!activeXhNote || !activeXhNote.hlTargets || activeXhNote.hlTargets.length === 0) return;
      if (!state.xhHighlights) state.xhHighlights = {};
      const blockKey = activeXhNote.blockKey;
      for (const t of activeXhNote.hlTargets) {
        const existing = state.xhHighlights[t.segKey] || [];
        state.xhHighlights[t.segKey] = mergeHighlightRanges(existing.concat([{ start: t.start, end: t.end, c }]));
      }
      saveState();
      closeAllPopovers();
      try { window.getSelection().removeAllRanges(); } catch (e) {}
      rerenderXhBlock(blockKey);
    }

    document.addEventListener('mousedown', (e) => {
      if (pkPopover.classList.contains('show') && !pkPopover.contains(e.target) && !e.target.closest('.pk-text')) {
        closeAllPopovers();
      }
    });

    // ===== Delegated Click Handler =====
    contentRoot.addEventListener('click', (e) => {
      // -3. Blank Edit Mode controls (调挖空 / 恢复默认 / 取消原空 / 恢复原空 / 删除自定义空)
      const editBlanksBtn = e.target.closest('[data-unit-edit-blanks]');
      if (editBlanksBtn) {
        const uid = editBlanksBtn.dataset.unitEditBlanks;
        if (editingBlankUnits.has(uid)) {
          editingBlankUnits.delete(uid);
          rerenderUnitXh(uid);
          if (overridesDirty) saveBlankOverrides(true);
        } else {
          if (IS_ONLINE && !currentUser) {
            showToast('请先登录账号后再调整全局挖空', 2600);
            openAuthModal('login');
            return;
          }
          closeAllPopovers();
          refreshBlankOverridesFromServer().then((changed) => {
            editingBlankUnits.add(uid);
            if (changed) {
              renderAll();
            } else {
              rerenderUnitXh(uid);
            }
          });
        }
        return;
      }

      const resetOverridesBtn = e.target.closest('[data-unit-reset-overrides]');
      if (resetOverridesBtn) {
        const uid = resetOverridesBtn.dataset.unitResetOverrides;
        if (!confirm('确定恢复本节的默认挖空设置吗？（将还原为题库原始挖空，并同步至全局）')) return;
        for (const bid of (unitOrigBlanksMap.get(uid) || [])) {
          if (blankOverrides.disabled) delete blankOverrides.disabled[bid];
        }
        for (const bk of (unitBlockKeysMap.get(uid) || [])) {
          if (blankOverrides.added) delete blankOverrides.added[bk];
        }
        onBlankOverridesMutated(uid, null);
        return;
      }

      const beDisableBtn = e.target.closest('[data-be-disable]');
      if (beDisableBtn) {
        const bid = beDisableBtn.dataset.beDisable;
        const origInfo = origBlankMap.get(bid);
        if (origInfo) {
          if (!blankOverrides.disabled) blankOverrides.disabled = {};
          blankOverrides.disabled[bid] = true;
          onBlankOverridesMutated(origInfo.unitId, origInfo.blockKey);
        }
        return;
      }

      const beRestoreBtn = e.target.closest('[data-be-restore]');
      if (beRestoreBtn) {
        const bid = beRestoreBtn.dataset.beRestore;
        const origInfo = origBlankMap.get(bid);
        if (origInfo) {
          if (blankOverrides.disabled) delete blankOverrides.disabled[bid];
          const addedList = blankOverrides.added?.[origInfo.blockKey];
          if (addedList && addedList.length > 0) {
            const kept = addedList.filter(it => !(it.start < origInfo.end && it.end > origInfo.start));
            if (kept.length > 0) blankOverrides.added[origInfo.blockKey] = kept;
            else delete blankOverrides.added[origInfo.blockKey];
          }
          onBlankOverridesMutated(origInfo.unitId, origInfo.blockKey);
        }
        return;
      }

      const beRemoveBtn = e.target.closest('[data-be-remove]');
      if (beRemoveBtn) {
        const [blockKey, cbid] = beRemoveBtn.dataset.beRemove.split('|');
        const meta = blockMetaMap.get(blockKey);
        const addedList = blankOverrides.added?.[blockKey];
        if (meta && addedList) {
          const kept = addedList.filter(it => it.id !== cbid);
          if (kept.length > 0) blankOverrides.added[blockKey] = kept;
          else delete blankOverrides.added[blockKey];
          onBlankOverridesMutated(meta.unitId, blockKey);
        }
        return;
      }

      // -2. Click on a 消化清单 yellow highlight -> remove it (ignore if drag-selecting!)
      const rmXhHl = e.target.closest('[data-rm-xh-hl]');
      if (rmXhHl && !e.target.closest('.ta-note')) {
        if (window.getSelection && window.getSelection().toString().trim().length > 0) return;
        if (ta.isOpen()) return;
        const blockEl = rmXhHl.closest('[data-xh-block]');
        const parts = rmXhHl.dataset.rmXhHl.split('|');
        const idx = parseInt(parts.pop(), 10);
        const segKey = parts.join('|');
        const list = state.xhHighlights?.[segKey];
        if (list) {
          const merged = mergeHighlightRanges(list);
          merged.splice(idx, 1);
          if (merged.length === 0) delete state.xhHighlights[segKey];
          else state.xhHighlights[segKey] = merged;
          saveState();
          if (blockEl) rerenderXhBlock(blockEl.dataset.xhBlock);
        }
        return;
      }

      // 1. Click on graded/revealed blank -> re-edit in black text (ignore if user was drag-selecting for notes!)
      const reedit = e.target.closest('[data-blank-reedit]');
      if (reedit) {
        if (window.getSelection && window.getSelection().toString().trim().length > 0) return;
        if (ta.isOpen()) return;
        const id = reedit.dataset.blankReedit;
        const curVal = state.blanks[id]?.val || '';
        state.blanks[id] = { val: curVal, graded: false, ok: false };
        saveState();
        rerenderBlank(id);
        const inp = document.querySelector('input[data-blank-id="' + id + '"]');
        if (inp) { inp.focus({ preventScroll: true }); inp.select(); }
        const info = blankMap.get(id);
        if (info) { updateUnitStats(info.unitId); updateGlobalStats(); }
        return;
      }

      // 2. Unit-level 消化清单 buttons
      const checkXh = e.target.closest('[data-unit-check-xh]');
      if (checkXh) {
        const uid = checkXh.dataset.unitCheckXh;
        const activeIds = unitActiveBlanksMap.get(uid) || [];
        const pendingIds = [];
        for (const bid of activeIds) {
          const st = state.blanks[bid];
          if (st && (st.val || '').trim().length > 0 && !st.graded && !st.revealed) {
            pendingIds.push(bid);
          }
        }
        // Pass 1: claim exact matches first (ensures unordered groups resolve cleanly regardless of fill order)
        const remaining = [];
        for (const bid of pendingIds) {
          const val = (state.blanks[bid]?.val || '').trim();
          const res = evaluateSingleBlank(bid, val);
          if (res.ok) {
            const info = blankMap.get(bid);
            state.blanks[bid] = res.matchedAnswer !== info.answer
              ? { val, graded: true, ok: true, matchedAnswer: res.matchedAnswer }
              : { val, graded: true, ok: true };
            rerenderBlank(bid);
          } else {
            remaining.push(bid);
          }
        }
        // Pass 2: grade remaining non-exact blanks against remaining unclaimed answers
        for (const bid of remaining) {
          const val = (state.blanks[bid]?.val || '').trim();
          const res = evaluateSingleBlank(bid, val);
          const info = blankMap.get(bid);
          state.blanks[bid] = res.matchedAnswer && res.matchedAnswer !== info.answer
            ? { val, graded: true, ok: res.ok, matchedAnswer: res.matchedAnswer }
            : { val, graded: true, ok: res.ok };
          rerenderBlank(bid);
        }
        saveState(); updateUnitStats(uid); updateGlobalStats();
        return;
      }

      const revealXh = e.target.closest('[data-unit-reveal-xh]');
      if (revealXh) {
        const uid = revealXh.dataset.unitRevealXh;
        const activeIds = unitActiveBlanksMap.get(uid) || [];
        for (const bid of activeIds) {
          const info = blankMap.get(bid);
          if (!info) continue;
          const cur = state.blanks[bid];
          if (cur && cur.graded && cur.ok) continue;
          const pool = getUnclaimedGroupAnswers(bid);
          const ans = pool.includes(info.answer) ? info.answer : (pool[0] || info.answer);
          state.blanks[bid] = ans !== info.answer
            ? { val: cur?.val || '', graded: false, ok: false, revealed: true, matchedAnswer: ans }
            : { val: cur?.val || '', graded: false, ok: false, revealed: true };
          rerenderBlank(bid);
        }
        saveState(); updateUnitStats(uid); updateGlobalStats();
        return;
      }

      const resetXh = e.target.closest('[data-unit-reset-xh]');
      if (resetXh) {
        const uid = resetXh.dataset.unitResetXh;
        const activeIds = unitActiveBlanksMap.get(uid) || [];
        for (const bid of activeIds) {
          delete state.blanks[bid];
          rerenderBlank(bid);
        }
        saveState(); updateUnitStats(uid); updateGlobalStats();
        return;
      }

      // 3. 排坑手册 item buttons
      const pkErrBtn = e.target.closest('[data-pk-judge-err]');
      if (pkErrBtn) {
        const pkKey = pkErrBtn.dataset.pkJudgeErr;
        const { item } = pkMap.get(pkKey);
        closeAllPopovers();
        state.pk[pkKey] = {
          mode: 'graded',
          status: item.isCorrect ? 'err' : 'ok',
          judged: 'wrong',
        };
        saveState();
        rerenderPkItem(pkKey);
        return;
      }

      const pkOkBtn = e.target.closest('[data-pk-judge-ok]');
      if (pkOkBtn) {
        const pkKey = pkOkBtn.dataset.pkJudgeOk;
        const { item } = pkMap.get(pkKey);
        state.pk[pkKey] = {
          mode: 'graded',
          userJudge: 'ok',
          edits: [],
          status: item.isCorrect ? 'ok' : 'err',
        };
        saveState();
        rerenderPkItem(pkKey);
        return;
      }

      const pkRevealBtn = e.target.closest('[data-pk-reveal]');
      if (pkRevealBtn) {
        const pkKey = pkRevealBtn.dataset.pkReveal;
        state.pk[pkKey] = { mode: 'graded', edits: [], revealed: true, status: 'err' };
        saveState();
        rerenderPkItem(pkKey);
        return;
      }

      const pkSubmitBtn = e.target.closest('[data-pk-submit]');
      if (pkSubmitBtn) {
        evaluatePkEdits(pkSubmitBtn.dataset.pkSubmit, true);
        return;
      }

      const pkResetBtn = e.target.closest('[data-pk-reset]');
      if (pkResetBtn) {
        const pkKey = pkResetBtn.dataset.pkReset;
        delete state.pk[pkKey];
        saveState();
        rerenderPkItem(pkKey);
        return;
      }

      const pkForceOkBtn = e.target.closest('[data-pk-force-ok]');
      if (pkForceOkBtn) {
        const pkKey = pkForceOkBtn.dataset.pkForceOk;
        const st = state.pk[pkKey];
        if (st) {
          st.status = 'ok';
          st.mode = 'graded';
          if (st.edits) st.edits.forEach(ed => { ed.matched = true; });
          saveState();
          rerenderPkItem(pkKey);
        }
        return;
      }

      const uRevealPk = e.target.closest('[data-unit-reveal-pk]');
      if (uRevealPk) {
        const uid = uRevealPk.dataset.unitRevealPk;
        const u = unitMap.get(uid);
        u.paikengGroups.forEach((g, gi) => {
          g.items.forEach((_, ii) => {
            const k = uid + '-pk-' + gi + '-' + ii;
            if (!state.pk[k] || state.pk[k].mode !== 'graded') {
              state.pk[k] = { mode: 'graded', edits: [], revealed: true, status: 'err' };
              rerenderPkItem(k);
            }
          });
        });
        saveState();
        return;
      }

      const uResetPk = e.target.closest('[data-unit-reset-pk]');
      if (uResetPk) {
        const uid = uResetPk.dataset.unitResetPk;
        const u = unitMap.get(uid);
        u.paikengGroups.forEach((g, gi) => {
          g.items.forEach((_, ii) => {
            const k = uid + '-pk-' + gi + '-' + ii;
            delete state.pk[k];
            rerenderPkItem(k);
          });
        });
        saveState();
        return;
      }

      // 4. MCQ statement quick personal ✓/✗ flag

      // 5. MCQ clear personal marks / toggle explanation / reset
      const clearMarksBtn = e.target.closest('[data-mcq-clear-marks]');
      if (clearMarksBtn) {
        const mid = clearMarksBtn.dataset.mcqClearMarks;
        if (state.mcqMarks[mid]) {
          const notes = Object.values(state.mcqMarks[mid].spans || {}).flat().some(m => m.kind === 'note');
          if (notes && !ta.confirmClear(clearMarksBtn)) return;
          state.mcqMarks[mid].spans = {};
        }
        saveState();
        rerenderMcqCard(mid);
        return;
      }

      const toggleExpBtn = e.target.closest('[data-mcq-toggle-exp]');
      if (toggleExpBtn) {
        const mid = toggleExpBtn.dataset.mcqToggleExp;
        if (!state.mcqMarks[mid]) state.mcqMarks[mid] = { flags: {}, spans: {} };
        state.mcqMarks[mid].showExp = !state.mcqMarks[mid].showExp;
        saveState();
        rerenderMcqCard(mid);
        return;
      }

      const editBtn = e.target.closest('[data-mcq-edit]');
      if (editBtn) {
        const id = editBtn.closest('[data-mcq-card]').dataset.mcqCard;
        const question = mcqMap.get(id).mcq;
        ZZMcqEditor.open(editBtn, question, state.mcqEdits[id], draft => {
          ZZQuizState.commitEdit(state, question, draft);
          saveState();
          flushCloudSync(false);
          rerenderMcqCard(id);
        });
        return;
      }
      const mcqReset = e.target.closest('[data-mcq-reset]');
      if (mcqReset) {
        const mid = mcqReset.dataset.mcqReset;
        delete state.mcqs[mid];
        if (state.mcqMarks[mid]) state.mcqMarks[mid].showExp = false;
        saveState();
        rerenderMcqCard(mid);
        return;
      }

      const uResetMcq = e.target.closest('[data-unit-reset-mcq]');
      if (uResetMcq) {
        const uid = uResetMcq.dataset.unitResetMcq;
        const u = unitMap.get(uid);
        for (const m of u.mcqs) {
          delete state.mcqs[m.id];
          if (state.mcqMarks[m.id]) state.mcqMarks[m.id].showExp = false;
          rerenderMcqCard(m.id);
        }
        saveState();
        return;
      }

      // 6. MCQ option click (LOCKED once answered! Ignore if user was drag-selecting text!)
      const optBtn = e.target.closest('[data-mcq-id][data-opt]');
      if (optBtn) {
        const selStr = window.getSelection ? window.getSelection().toString().trim() : '';
        if (selStr.length > 0) return;

        const mid = optBtn.dataset.mcqId;
        // Lock after first answer until user clicks 重做!
        if (state.mcqs[mid]) return;

        const pick = optBtn.dataset.opt;
        const meta = mcqMap.get(mid);
        if (!meta) return;
        state.mcqs[mid] = { pick, ok: pick === ZZQuizState.effective(meta.mcq, state.mcqEdits[mid]).answer };
        saveState();
        rerenderMcqCard(mid);
        return;
      }
    });

    // ===== Topbar Controls =====
    document.getElementById('btnToggleToc').addEventListener('click', () => {
      document.body.classList.toggle('sidebar-collapsed');
    });

    ['xh', 'pk', 'mcq'].forEach(key => {
      const chip = document.querySelector('[data-toggle="' + key + '"]');
      chip.addEventListener('click', () => {
        chip.classList.toggle('active');
        document.body.classList.toggle('hide-' + key, !chip.classList.contains('active'));
      });
    });

    const chipWrong = document.getElementById('chipWrong');
    chipWrong.addEventListener('click', () => {
      chipWrong.classList.toggle('active-wrong');
      document.body.classList.toggle('wrong-only', chipWrong.classList.contains('active-wrong'));
    });

    const searchInput = document.getElementById('searchInput');
    const searchClear = document.getElementById('searchClear');
    let knowledge, committed = '', confirmed = !IS_ONLINE;
    function applySearch(term) {
      committed = term;
      searchInput.value = term;
      const q = term.trim().toLowerCase();
      searchClear.classList.toggle('show',!!q);
      for (const card of document.querySelectorAll('.unit-card')) {
        card.classList.toggle('hidden-by-search',!!q && !card.dataset.search.includes(q));
      }
    }
    function filters(hidden,wrong) {
      for (const key of ['xh','pk','mcq']) {
        document.body.classList.toggle('hide-' + key,hidden.includes(key));
        document.querySelector('[data-toggle="' + key + '"]').classList.toggle('active',!hidden.includes(key));
      }
      document.body.classList.toggle('wrong-only',wrong);
      chipWrong.classList.toggle('active-wrong',wrong);
    }
    function connectKnowledge() {
      searchInput.disabled = ZZReturnAnchor.reader;
      knowledge = ZZKnowledge.mount({
        moduleId:'zhengzhi',input:searchInput,clear:searchClear,zhengzhi:DATA,
        owner:confirmed ? ZZKnowledge.ownerOf(currentUser) : null,
        card:'[data-mcq-card]',committed:() => committed,
        live:() => !!(committed || editingBlankUnits.size || document.querySelector('.mcq-editor')),
        blanks:f => blockMetaMap.has(f.slot) ? getBlockActiveBlanks(f.slot) : f.blanks,
        suggestLocal(term) {
          return [...document.querySelectorAll('.unit-card')].filter(n => n.dataset.search.includes(term.toLowerCase()))
            .map(n => ({key:n.id,title:unitMap.get(n.id).title,badge:'单元',snippet:unitMap.get(n.id).chapterTitle}));
        },
        all:n => '筛选本页 ' + n + ' 个单元',
        commitLocal(item,term) {
          applySearch(term);
          if (item.key) document.getElementById(item.key)?.scrollIntoView({block:'start'});
        },
        capture:() => ({
          hidden:['xh','pk','mcq'].filter(k => document.body.classList.contains('hide-'+k)),
          wrong:chipWrong.classList.contains('active-wrong'),collapsed:document.body.classList.contains('sidebar-collapsed'),
          toc:document.getElementById('tocSidebar').scrollTop
        }),
        restore(s) {
          filters(s.hidden,!!s.wrong);
          applySearch('');
          document.body.classList.toggle('sidebar-collapsed',!!s.collapsed);
          document.getElementById('tocSidebar').scrollTop = s.toc;
        },
        locate(t,f) {
          filters(['xh','pk','mcq'].filter(k => document.body.classList.contains('hide-'+k) &&
            k !== (t.pk ? 'pk' : 'xh')),false);
          applySearch('');
          const unit = document.getElementById(t.unit);
          if (!unit) return;
          if (t.pk) {
            const node = unit.querySelector('[data-pk-key="' + CSS.escape(t.pk) + '"]');
            return f?.role === '原句' ? node?.querySelector('.pk-text') : node;
          }
          if (!t.block) return unit.querySelector('.unit-title');
          const block = unit.querySelector('[data-xh-block="' + CSS.escape(t.block) + '"]');
          return block?.querySelector(t.slot?.endsWith(':label') ? '.xh-callout-badge' : '[data-xh-content]');
        }
      });
    }

    document.getElementById('btnResetAll').addEventListener('click', () => {
      const who = currentUser ? ('账号「' + currentUser.username + '」') : '当前游客';
      if (!confirm('确定要清空' + who + '的所有挖空、排坑与选择题作答记录及辅助标记吗？（个人拓展笔记与重点高亮会自动保留）')) return;
      const preservedNotes = state.notes || {};
      const preservedHl = state.xhHighlights || {};
      state = Object.assign(emptyState(), { mcqEdits: state.mcqEdits, marginNotes: state.marginNotes, mcqMarks: state.mcqMarks });
    for (const item of Object.values(state.mcqMarks)) if (item?.flags) item.flags = {};
      state.notes = preservedNotes;
      state.xhHighlights = preservedHl;
      if (!currentUser) {
        for (const lk of LEGACY_KEYS) { try { localStorage.removeItem(lk); } catch (e) {} }
      }
      saveState();
      flushCloudSync(false);
      renderAll();
    });

    // ===== Auth UI & Per-User Account Switching =====
    const authArea = document.getElementById('authArea');
    const authModal = document.getElementById('authModal');
    const authForm = document.getElementById('authForm');
    const authUsername = document.getElementById('authUsername');
    const authUsernameHint = document.getElementById('authUsernameHint');
    const authPassword = document.getElementById('authPassword');
    const authConfirmWrap = document.getElementById('authConfirmWrap');
    const authConfirm = document.getElementById('authConfirm');
    const authAdminWrap = document.getElementById('authAdminWrap');
    const authAdminUsername = document.getElementById('authAdminUsername');
    const authAdminPassword = document.getElementById('authAdminPassword');
    const authErr = document.getElementById('authErr');
    const authSubmitBtn = document.getElementById('authSubmitBtn');
    let authMode = 'login';
    let regCheckTimer = null;
    let regCheckSeq = 0;
    let lastCheckedLower = '';
    let adminApprovalRequired = false;

    function setUsernameHint(msg) {
      if (!authUsernameHint) return;
      authUsernameHint.textContent = msg || '';
      authUsernameHint.classList.toggle('show', !!msg);
    }

    function setAdminWrapVisible(visible, clearInputs) {
      adminApprovalRequired = !!visible;
      if (authAdminWrap) authAdminWrap.style.display = adminApprovalRequired ? '' : 'none';
      if (authAdminUsername) {
        authAdminUsername.required = adminApprovalRequired;
        if (clearInputs) authAdminUsername.value = '';
      }
      if (authAdminPassword) {
        authAdminPassword.required = adminApprovalRequired;
        if (clearInputs) authAdminPassword.value = '';
      }
    }

    function resetAdminCheckState() {
      if (regCheckTimer) {
        clearTimeout(regCheckTimer);
        regCheckTimer = null;
      }
      regCheckSeq++;
      lastCheckedLower = '';
      setUsernameHint('');
      setAdminWrapVisible(false, true);
    }

    async function runRegisterCheck(rawName, force) {
      if (authMode !== 'register' || !IS_ONLINE) return;
      const clean = String(rawName || '').trim();
      const lower = clean.toLowerCase();
      if (clean.length < 2) {
        lastCheckedLower = '';
        setUsernameHint('');
        setAdminWrapVisible(false, false);
        return;
      }
      if (!force && lower === lastCheckedLower) return;
      lastCheckedLower = lower;
      const seq = ++regCheckSeq;
      try {
        const resp = await fetch('/api/auth/register-check', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          cache: 'no-store',
          body: JSON.stringify({ username: clean }),
        });
        const data = await resp.json().catch(() => null);
        if (seq !== regCheckSeq || authMode !== 'register' || !resp.ok || !data) return;
        if (data.exists) {
          setAdminWrapVisible(false, false);
          setUsernameHint('该账号已被注册，请直接切换到「登录」');
        } else {
          setUsernameHint('');
          setAdminWrapVisible(!!data.requiresAdmin, false);
        }
      } catch (err) {
        // Ignore transient network errors; submit still validates authoritatively.
      }
    }

    function formatAdminTime(ts) {
      if (!ts) return '—';
      const d = new Date(ts);
      if (Number.isNaN(d.getTime())) return '—';
      const pad = n => (n < 10 ? '0' + n : String(n));
      return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
        ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
    }

    function ensureAdminUsersModal() {
      let el = document.getElementById('adminUsersModal');
      if (el) return el;
      el = document.createElement('div');
      el.className = 'modal-backdrop';
      el.id = 'adminUsersModal';
      el.setAttribute('role', 'dialog');
      el.setAttribute('aria-modal', 'true');
      el.setAttribute('aria-label', '账号总览');
      el.innerHTML =
        '<div class="admin-modal">' +
          '<div class="admin-modal-head">' +
            '<div>' +
              '<div class="admin-modal-title-row">' +
                '<h3 class="admin-modal-title">账号总览</h3>' +
                '<span class="admin-role-tag admin">管理员</span>' +
              '</div>' +
              '<p class="admin-modal-sub" id="adminUsersSub">正在加载全站成员与受邀账号状态…</p>' +
            '</div>' +
            '<div class="admin-modal-actions">' +
              '<button class="mini-btn" id="btnRefreshAdminUsers" type="button">刷新</button>' +
              '<button class="mini-btn" id="btnCloseAdminUsers" type="button">✕</button>' +
            '</div>' +
          '</div>' +
          '<div class="admin-modal-body" id="adminUsersBody">' +
            '<div class="admin-modal-state">正在加载…</div>' +
          '</div>' +
          '<div class="admin-modal-foot">只读面板 · 仅展示账号名、角色与注册时间，不包含任何密码信息。</div>' +
        '</div>';
      document.body.appendChild(el);
      el.querySelector('#btnCloseAdminUsers').addEventListener('click', () => el.classList.remove('show'));
      el.querySelector('#btnRefreshAdminUsers').addEventListener('click', () => loadAdminUsersModal(el));
      el.addEventListener('mousedown', (e) => {
        if (e.target === el) el.classList.remove('show');
      });
      return el;
    }

    async function loadAdminUsersModal(modalEl) {
      const subEl = modalEl.querySelector('#adminUsersSub');
      const bodyEl = modalEl.querySelector('#adminUsersBody');
      const refreshBtn = modalEl.querySelector('#btnRefreshAdminUsers');
      if (refreshBtn) refreshBtn.disabled = true;
      bodyEl.innerHTML = '<div class="admin-modal-state">正在加载账号数据…</div>';
      try {
        const resp = await fetch('/api/admin/users', { credentials: 'same-origin', cache: 'no-store' });
        const data = await resp.json().catch(() => null);
        if (!resp.ok || !data) {
          if (subEl) subEl.textContent = '加载失败';
          bodyEl.innerHTML = '<div class="admin-modal-state err">' + esc((data && data.error) || '无法加载账号列表') + '</div>';
          return;
        }
        const users = Array.isArray(data.users) ? data.users : [];
        const invited = Array.isArray(data.invited) ? data.invited : [];
        const invitedDone = invited.filter(i => i.registered).length;
        if (subEl) {
          subEl.textContent = '共 ' + users.length + ' 个已注册账号 · 受邀免审批已完成 ' + invitedDone + '/' + invited.length;
        }
        const invitedHtml = invited.map(item =>
          '<div class="admin-invited-card">' +
            '<span class="admin-invited-name">' + esc(item.username) + '</span>' +
            '<span class="admin-status-tag ' + (item.registered ? 'done' : 'pending') + '">' +
              (item.registered ? '已注册' : '待注册') +
            '</span>' +
          '</div>'
        ).join('');
        const usersHtml = users.length
          ? users.map(u => {
              const isAdm = u.role === 'admin';
              return (
                '<div class="admin-user-row">' +
                  '<div class="admin-user-left">' +
                    '<span class="admin-user-name">' + esc(u.username) + '</span>' +
                    '<span class="admin-role-tag ' + (isAdm ? 'admin' : 'user') + '">' +
                      (isAdm ? '管理员' : '成员') +
                    '</span>' +
                  '</div>' +
                  '<span class="admin-user-time">' + esc(formatAdminTime(u.createdAt)) + '</span>' +
                '</div>'
              );
            }).join('')
          : '<div class="admin-modal-state">暂无已注册账号</div>';
        bodyEl.innerHTML =
          '<div>' +
            '<h4 class="admin-section-title">受邀免审批账号</h4>' +
            '<div class="admin-invited-grid">' + invitedHtml + '</div>' +
          '</div>' +
          '<div>' +
            '<h4 class="admin-section-title">全部已注册账号（' + users.length + '）</h4>' +
            '<div class="admin-user-list">' + usersHtml + '</div>' +
          '</div>';
      } catch (err) {
        if (subEl) subEl.textContent = '加载失败';
        bodyEl.innerHTML = '<div class="admin-modal-state err">网络连接失败，请稍后重试</div>';
      } finally {
        if (refreshBtn) refreshBtn.disabled = false;
      }
    }

    function openAdminUsersModal() {
      if (!IS_ONLINE || !currentUser || !currentUser.isAdmin) return;
      const el = ensureAdminUsersModal();
      el.classList.add('show');
      loadAdminUsersModal(el);
    }

    function renderAuthArea() {
      if (currentUser) {
        const isAdminOnline = !!(currentUser.isAdmin && IS_ONLINE);
        authArea.innerHTML =
          '<span class="user-pill' + (isAdminOnline ? ' is-admin' : '') + '" title="当前已登录账号：' + esc(currentUser.username) + '">' +
            '<span class="sync-dot" id="syncDot" title="已自动同步到账号"></span>' +
            '<span class="user-pill-name">' + esc(currentUser.username) + '</span>' +
            (isAdminOnline ? '<button class="admin-badge-btn" id="btnAdminUsers" type="button" title="查看全站账号与受邀状态">管理员</button>' : '') +
          '</span>' +
          '<button class="chip" id="btnLogout" type="button">退出</button>';
        setSyncDot(syncStatus);
      } else {
        authArea.innerHTML = '<button class="btn-auth" id="btnOpenAuth" type="button">登录 / 注册</button>';
      }
    }

    function setAuthTab(mode) {
      authMode = mode;
      authErr.classList.remove('show');
      authErr.textContent = '';
      document.querySelectorAll('[data-auth-tab]').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.authTab === mode);
      });
      const isReg = mode === 'register';
      authConfirmWrap.style.display = isReg ? '' : 'none';
      authConfirm.required = isReg;
      authPassword.autocomplete = isReg ? 'new-password' : 'current-password';
      authSubmitBtn.textContent = isReg ? '注册并登录' : '登录';
      resetAdminCheckState();
      if (isReg && authUsername && authUsername.value.trim().length >= 2) {
        runRegisterCheck(authUsername.value, true);
      }
    }

    function openAuthModal(mode) {
      authForm.reset();
      setAuthTab(mode || 'login');
      authModal.classList.add('show');
      setTimeout(() => authUsername.focus(), 20);
    }
    function closeAuthModal() {
      resetAdminCheckState();
      authModal.classList.remove('show');
    }
    function showAuthError(msg) {
      authErr.textContent = msg;
      authErr.classList.add('show');
    }

    function localSimpleHash(s) {
      let h = 2166136261;
      for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
      return (h >>> 0).toString(16);
    }
    function handleOfflineAuth(mode, username, password, confirmPassword) {
      const clean = username.trim();
      if (clean.length < 2 || clean.length > 24) return { error: '账号长度需在 2~24 个字符之间' };
      if (password.length < 6) return { error: '密码长度至少 6 位' };
      let users = {};
      try { users = JSON.parse(localStorage.getItem(LOCAL_USERS_KEY) || '{}'); } catch (e) {}
      const lower = clean.toLowerCase();
      if (mode === 'register') {
        if (password !== confirmPassword) return { error: '两次输入的密码不一致' };
        if (users[lower]) return { error: '该账号已被注册，请直接登录' };
        const u = { id: 'local_' + lower, username: clean, pw: localSimpleHash(lower + ':' + password) };
        users[lower] = u;
        localStorage.setItem(LOCAL_USERS_KEY, JSON.stringify(users));
        localStorage.setItem(LOCAL_CUR_USER_KEY, JSON.stringify({ id: u.id, username: u.username }));
        return { user: { id: u.id, username: u.username }, state: emptyState() };
      } else {
        const u = users[lower];
        if (!u || u.pw !== localSimpleHash(lower + ':' + password)) return { error: '账号或密码错误' };
        localStorage.setItem(LOCAL_CUR_USER_KEY, JSON.stringify({ id: u.id, username: u.username }));
        return { user: { id: u.id, username: u.username }, state: loadStateFromStorage('zhengzhi_lilun_study_user_' + u.id) };
      }
    }

    function applyLoggedInUser(user, serverState) {
      closeAllPopovers();
      margins?.destroy();
      currentUser = user;
      confirmed = true;
      window.ZZShell?.draw?.setUser?.(user);
      syncStatus = 'ok';
      fullPending = syncDirty = false;
    clearTimeout(syncTimer);
    inFlight = null;
      state = normalizeStateObj(serverState);
      const guest = loadStateFromStorage(GUEST_KEY);
      let merged = ZZQuizState.mergeEdits(state, guest.mcqEdits);
      const local = loadStateFromStorage(getActiveStorageKey());
    let cache;
    try { cache = JSON.parse(localStorage.getItem(getActiveStorageKey())); } catch {}
    triJournal = IS_ONLINE ? tri.journal('zhengzhi', user.id, state, cache, true) : null;
    if (triJournal?.conflict) showToast('另一页已更改同一标记，已保留云端版本');
      if (ZZQuizState.mergeMargins(state, local.marginNotes)) merged = true;
      if (ZZQuizState.mergeMargins(state, guest.marginNotes)) merged = true;
      // Imports are a union. Keep the account's existing flags and every distinct guest note.
      function combine(dst, src) {
        for (const [key, items] of Object.entries(src || {})) {
          if (!Array.isArray(items) || key in Object.prototype) continue;
          const list = Array.isArray(dst[key]) ? dst[key] : (dst[key] = []);
          const existing = list.slice();
          for (const it of items) {
            if (!it || existing.some(old => old && (it.id ? it.id === old.id : JSON.stringify(old) === JSON.stringify(it)))) continue;
            list.push(it);
            merged = true;
          }
        }
      }
      combine(state.notes, guest.notes);
      combine(state.xhHighlights, guest.xhHighlights);
      for (const [mid, mark] of Object.entries(guest.mcqMarks)) {
        if (!mark || mid in Object.prototype) continue;
        const own = state.mcqMarks[mid];
        if (!own) {
          state.mcqMarks[mid] = mark;
          merged = true;
        } else {
          combine(own.spans ||= {}, mark.spans);
        }
      }
    if (tri.mergeGuest(state, guest, 'zhengzhi') || triJournal?.changed) merged = true;
      const editedIds = Object.keys(guest.mcqEdits);
      for (const id of editedIds) {
        const original = mcqMap.get(id)?.mcq;
        if (!original || !guest.mcqs[id]) continue;
        if (!state.mcqs[id]) {
          state.mcqs[id] = { ...guest.mcqs[id] };
          ZZQuizState.regrade(state, id, ZZQuizState.effective(original, state.mcqEdits[id]).answer);
          merged = true;
        }
        if (guest.mcqEdits[id].answer) ZZQuizState.regrade(guest, id, original.answer);
      }
      if (merged) {
        saveState();
        flushCloudSync(false);
      } else saveLocalOnly();
      if (editedIds.length || merged || guest.marginNotes.length) {
        guest.mcqEdits = {};
        guest.notes = {};
        guest.marginNotes = ZZQuizState.unmergedMargins(state, guest);
        if (guest.marginNotes.length) showToast('未合并的页边笔记已保留在游客记录中');
        guest.xhHighlights = {};
      Object.assign(guest, tri.remainder(state, guest, 'zhengzhi'));
        try {
          if (localStorage.getItem(getActiveStorageKey()) === cacheText()) {
            localStorage.setItem(GUEST_KEY, JSON.stringify(guest));
          }
        } catch {}
      }
      renderAuthArea();
      renderAll();
      mountMargins();
      if (knowledge) {
        knowledge.dispose(true);
        ZZKnowledge.accessChanged();
        applySearch('');
        connectKnowledge();
      }
    }

    authArea.addEventListener('click', async (e) => {
      if (e.target.closest('#btnAdminUsers')) {
        openAdminUsersModal();
        return;
      }
      if (e.target.closest('#btnOpenAuth')) {
        openAuthModal('login');
        return;
      }
      if (e.target.closest('#btnLogout')) {
        flushCloudSync(true);
        flushBlankOverridesSync(true);
        editingBlankUnits.clear();
        if (IS_ONLINE) {
          try { await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' }); } catch (err) {}
        } else {
          try { localStorage.removeItem(LOCAL_CUR_USER_KEY); } catch (err) {}
        }
        closeAllPopovers();
        margins?.destroy();
        currentUser = null;
      triJournal = inFlight = null;
      clearTimeout(syncTimer);
        knowledge?.dispose(true);
        ZZKnowledge.accessChanged();
        applySearch('');
        connectKnowledge();
        window.ZZShell?.draw?.setUser?.(null);
        fullPending = syncDirty = false;
        const adminModal = document.getElementById('adminUsersModal');
        if (adminModal) adminModal.classList.remove('show');
        state = loadStateFromStorage(GUEST_KEY);
        renderAuthArea();
        renderAll();
        mountMargins();
      }
    });

    authUsername.addEventListener('input', () => {
      if (authMode !== 'register' || !IS_ONLINE) return;
      if (regCheckTimer) clearTimeout(regCheckTimer);
      const val = authUsername.value.trim();
      if (val.length < 2) {
        lastCheckedLower = '';
        setUsernameHint('');
        setAdminWrapVisible(false, false);
        return;
      }
      regCheckTimer = setTimeout(() => runRegisterCheck(authUsername.value, false), 250);
    });
    authUsername.addEventListener('blur', () => {
      if (authMode !== 'register' || !IS_ONLINE) return;
      if (regCheckTimer) {
        clearTimeout(regCheckTimer);
        regCheckTimer = null;
      }
      runRegisterCheck(authUsername.value, false);
    });

    document.querySelectorAll('[data-auth-tab]').forEach(btn => {
      btn.addEventListener('click', () => setAuthTab(btn.dataset.authTab));
    });
    document.getElementById('btnCloseAuth').addEventListener('click', closeAuthModal);
    authModal.addEventListener('mousedown', (e) => {
      if (e.target === authModal) closeAuthModal();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const adminModal = document.getElementById('adminUsersModal');
        if (adminModal && adminModal.classList.contains('show')) {
          adminModal.classList.remove('show');
          return;
        }
        if (authModal.classList.contains('show')) closeAuthModal();
      }
    });

    authForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      authErr.classList.remove('show');
      const username = authUsername.value.trim();
      const password = authPassword.value;
      const confirmPassword = authConfirm.value;

      if (!username || !password) return showAuthError('请填写账号和密码');
      if (authMode === 'register' && password !== confirmPassword) {
        return showAuthError('两次输入的密码不一致');
      }

      if (!IS_ONLINE) {
        const res = handleOfflineAuth(authMode, username, password, confirmPassword);
        if (res.error) return showAuthError(res.error);
        closeAuthModal();
        applyLoggedInUser(res.user, res.state);
        return;
      }

      const adminUsername = authAdminUsername ? authAdminUsername.value.trim() : '';
      const adminPassword = authAdminPassword ? authAdminPassword.value : '';
      if (authMode === 'register' && adminApprovalRequired && (!adminUsername || !adminPassword)) {
        showAuthError('该账号注册需由管理员审批，请输入管理员账号和密码');
        if (!adminUsername && authAdminUsername) authAdminUsername.focus();
        else if (authAdminPassword) authAdminPassword.focus();
        return;
      }

      authSubmitBtn.disabled = true;
      try {
        const endpoint = authMode === 'register' ? '/api/register' : '/api/login';
        const payload = authMode === 'register'
          ? { username, password, confirmPassword, adminUsername, adminPassword }
          : { username, password };
        const resp = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify(payload),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
          if (authMode === 'register' && data.code === 'ADMIN_APPROVAL_REQUIRED') {
            setAdminWrapVisible(true, false);
            showAuthError(data.error || '该账号注册需由管理员审批，请输入管理员账号和密码');
            if (authAdminUsername && !authAdminUsername.value.trim()) {
              authAdminUsername.focus();
            } else if (authAdminPassword) {
              authAdminPassword.focus();
            }
            return;
          }
          if (authMode === 'register' && data.code === 'ADMIN_APPROVAL_FAILED') {
            setAdminWrapVisible(true, false);
            showAuthError(data.error || '管理员账号或密码错误，无法完成注册');
            if (authAdminPassword) {
              authAdminPassword.focus();
              authAdminPassword.select();
            }
            return;
          }
          return showAuthError(data.error || '操作失败，请重试');
        }
        closeAuthModal();
        applyLoggedInUser(data.user, data.state);
      } catch (err) {
        showAuthError('网络连接失败，请稍后重试');
      } finally {
        authSubmitBtn.disabled = false;
      }
    });

    async function initSession() {
      renderAuthArea();
      if (IS_ONLINE) {
        try {
          const resp = await fetch('/api/me', { credentials: 'same-origin', cache: 'no-store' });
          if (resp.ok) {
            const data = await resp.json();
            confirmed = true;
            if (data && data.user) {
              applyLoggedInUser(data.user, data.state);
              return;
            }
          }
        } catch (e) {}
      } else {
        try {
          const saved = JSON.parse(localStorage.getItem(LOCAL_CUR_USER_KEY) || 'null');
          if (saved && saved.id) {
            applyLoggedInUser(saved, loadStateFromStorage('zhengzhi_lilun_study_user_' + saved.id));
            return;
          }
        } catch (e) {}
      }
    }

    const fabTop = document.getElementById('fabTop');
    fabTop.addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));
    window.addEventListener('scroll', () => {
      fabTop.classList.toggle('show', window.scrollY > 500);
    }, { passive: true });

    searchInput.disabled = true;
    renderAll();
    if (!ZZReturnAnchor.reader) await initSession();
    if (!margins) mountMargins();

    if ('IntersectionObserver' in window) {
      let activeToc = null;
      const io = new IntersectionObserver((entries) => {
        for (const ent of entries) {
          if (ent.isIntersecting) {
            const uid = ent.target.dataset.unitId;
            const link = document.querySelector('[data-toc-unit="' + uid + '"]');
            if (link && link !== activeToc) {
              if (activeToc) activeToc.classList.remove('active');
              link.classList.add('active');
              activeToc = link;
            }
            break;
          }
        }
      }, { rootMargin: '-80px 0px -75% 0px', threshold: 0 });
      document.querySelectorAll('.unit-card').forEach(el => io.observe(el));
    }

    const compact = window.matchMedia('(max-width: 1080px)');
    compact.addEventListener('change', () => document.body.classList.toggle('sidebar-collapsed', compact.matches));
    if (compact.matches) document.body.classList.add('sidebar-collapsed');
    connectKnowledge();
    document.addEventListener('zz:draw-mode', e => {
      if (e.detail.on && compact.matches) document.body.classList.add('sidebar-collapsed');
    });
  }

  function showLoading() {
    const root = document.getElementById('contentRoot');
    if (!root) return;
    root.innerHTML =
      '<div class="zz-state-card" role="status" aria-live="polite">' +
        '<div class="zz-state-title">正在加载政治理论题库…</div>' +
        '<div class="zz-state-desc">60 单元消化清单 · 519 道排坑题 · 200 道讲义选择题</div>' +
        '<div class="zz-skeleton-bar"></div>' +
        '<div class="zz-skeleton-bar short"></div>' +
      '</div>';
  }

  function showFatal(err) {
    console.error('[zhengzhi] boot failed:', err);
    const root = document.getElementById('contentRoot');
    if (!root) return;
    const msg = (err && err.message) ? err.message : '题库加载失败，请检查网络后重试';
    root.innerHTML =
      '<div class="zz-state-card is-error" role="alert">' +
        '<div class="zz-state-title">题库加载失败</div>' +
        '<div class="zz-state-desc">' + String(msg).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</div>' +
        '<button class="zz-retry-btn" id="zzRetryLoadBtn" type="button">重新加载</button>' +
      '</div>';
    const retryBtn = document.getElementById('zzRetryLoadBtn');
    if (retryBtn) {
      retryBtn.addEventListener('click', () => {
        window.__ZZ_DATA_PROMISE__ = null;
        showLoading();
        start();
      });
    }
  }

  function start() {
    Promise.all([loadData(), loadBlankOverridesInitial(), ZZMcqFormat.read('zhengzhi', 'zhengzhi.json')])
      .then(([data, ov, overlay]) => boot(ZZMcqFormat.politics(data, overlay), ov))
      .catch(showFatal);
  }

  start();
})();
