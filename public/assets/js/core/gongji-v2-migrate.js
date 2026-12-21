/**
 * 公基 v1 → v2。无 DOM、网络、存储和账号副作用。浏览器用 window.ZZGongjiV2。
 *
 * 1. 先 snapshot({ state, overrides, ownerId, revision })，state 可直接传旧 JSON 串。
 *    此时尚未 normalize、合并游客或执行容量裁剪。快照按账号单独只读备份，
 *    严禁把快照、索引、迁移账本或未确认的共享空塞入日常学习状态。
 * 2. createIndex(migration, sections) 接收 migration-v1-v2.json 和已加载的分片数组。
 *    aliases(index, oldId) 返回槽、行或块的所有候选。局部索引可用于深链。
 *    整户迁移须加载全部七片。begin(index, backup, options) 创建纯内存会话。
 *    options.ownedBlankIds 是本人已确认归属的旧 added ID，缺省不认领共享空。
 *    options.geometry[画笔宿主] = [旧布局签名, 新布局签名]，仅完全相等才复放。
 * 3. compare(index, session, newSlotKey) 展示 N、P 和逐个来源的 O、E、冲突。
 *    setView(session, 'official' | 'personal') 默认正本，返回新会话。
 *    setSlot(index, session, key, 'official' | 'personal' | {text} | {oldSlotKey})
 *    逐槽采用正本、恢复初始个人稿、写入新稿或明确采用旧稿。undo(session) 撤销。
 * 4. project(index, session) 返回当前视图的 state、独立 added、记录账本和守恒计数。
 *    state.textEdits/tipEdits 仅是当前可见覆盖，state.personalEdits 保存另一视图。
 *    迁移只运行于旧稿，切勿用旧快照重复覆盖已保存的 v2 进度。
 * 5. 已有 v2 数据时用 resume(index, {ownerId,state}, v1快照可选) → 会话，再用
 *    setView/setSlot/undo；applyView(index, 会话, {ownerId,state}) 只替换当前稿件字段。
 *    切换时其他记录保留原坐标，渲染用 alignAnchor(slot,原视图state,新视图state,item)
 *    取 {start,end}；null 留待定位。切换本身不修改已保存的自建空或答题记录。
 *    所有偏移均为 JS UTF-16 [start,end)，不折叠空格或真实 LF。未定位项按 record.path
 *    回看快照。path[0] 是 added/disabled 时从 rawOverrides 读取，其余从 rawState 读取。
 *    用 visibleText(index.next.get(key), state) 和 activeIds(index.next, state, added)
 *    对齐可见稿；表头旧别名 :h:N 以 slot.canonical 对应的 rowId:cN 保存。
 *
 * Phase 2 HTTP（均相对 /api/modules/gongji/，登录后先 GET，核对当前 ownerId）：
 *   state → {ownerId, revision, state}；PUT {ownerId,revision,state:project(...).state}。
 *   先存 state，再存自建空。首次 v2 写入同一事务内封存 v1，GET state?version=1
 *   返回 {archived,readOnly,ownerId,revision,state}。原共享 blank-overrides 只读且仅
 *   主人可查看旧值。未确认所有权的候选不要上传。游客与登录账号不得混用快照。
 *   user-blanks → {ownerId,contentVersion:2,revision,added,activeIds,updatedAt}；
 *   PUT 仅 {ownerId,contentVersion:2,revision,added}，added 为全量 {槽键:[{id,start,end,answer}]}。
 *   新空 ID 可省略（使用响应中的 ID）或传 'gj-cb-'+crypto.randomUUID()。迁移用
 *   blankId(key,start,end) 转接旧号。改位置保留 ID，改答案另开新号，旧成绩只读。
 *   答案 1–80 个 UTF-16 单位，end ≤ 16000，无重叠。
 *   编辑或切换后失效的既有空留在 added，仅 activeIds 计进度。?progress=1 不含答案。
 *   两处 revision 独立，首次 0。PUT 请用带完整请求体的 fetch；旧 ZZApi.putModuleState
 *   会丢弃 ownerId、revision。409 重取并对比，413 保留原稿提示处理，勿裁剪或盲重试。
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ZZGongjiV2 = api;
})(globalThis, function () {
  'use strict';
  const VERSION = 2;
  const dict = () => Object.create(null);
  const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
  const entries = x => Object.entries(x || {});
  const copy = x => JSON.parse(JSON.stringify(x));
  const unique = values => [...new Set(values)];
  const plain = text => String(text ?? '').replace(/\r\n?/g, '\n')
    .replace(/\*\*((?:(?!\*\*)[^\n])+?)\*\*/g, '$1').replace(/\{\{([^{}]+)\}\}/g, '$1');
  const editText = e => typeof e === 'string' ? e : typeof e?.text === 'string' ? e.text : null;
  const sole = (text, q) => q && text.indexOf(q) === text.lastIndexOf(q) ? text.indexOf(q) : -1;
  const validCut = (s, i) => Number.isInteger(i) && i >= 0 && i <= s.length &&
    !(i && /[\ud800-\udbff]/.test(s[i - 1]) && /[\udc00-\udfff]/.test(s[i]));
  const matches = (s, q, i) => !!q && validCut(s, i) && validCut(s, i + q.length) &&
    s.slice(i, i + q.length) === q;
  function requireThat(ok, message) { if (!ok) throw new Error(message); }
  function append(map, key, value) {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(value);
  }

  // The server builds the very same whitelist from trusted installed sections.
  function collectSlots(sections) {
    const slots = new Map();
    for (const section of sections) for (const u of section.units) {
      function add(key, text, b, row, part, sourceKeys = [], canonical = key) {
        const blockId = b?.id ?? u.id;
        requireThat(!slots.has(key), '重复槽 ' + key);
        slots.set(key, { key, canonical, text: plain(text), markup: text, blockId, rowId: row?.id ?? null,
          unitId: row?.unitId ?? u.id, part, sourceKeys });
      }
      add(u.id + ':title', u.title, null, null, 'header');
      if (u.partTitle) add(u.id + ':partTitle', u.partTitle, null, null, 'header');
      for (const b of u.blocks) {
        if (b.type === 'para') add(b.id, b.text, b, null, 'paragraph', b.sourceKeys);
        if (b.type === 'heading') add(b.id + ':heading', b.text, b, null, 'paragraph', b.sourceKeys);
        if (b.type === 'tip') {
          add(b.id + ':kind', b.kind, b, null, 'paragraph', b.sourceKeys.slice(0, 1));
          add(b.id + ':title', b.title, b, null, 'paragraph', b.sourceKeys.slice(0, 1));
          const count = b.text.split('\n').length;
          add(b.id + ':text', b.text, b, null, 'paragraph', b.sourceKeys.slice(-count));
        }
        if (b.type === 'table') {
          // There are no invented captions in the PDF. Only an explicit private edit can supply one.
          add(b.id + ':title', b.caption ?? '', b, null, 'caption');
          for (const r of [...b.headers, ...b.rows]) r.cells.forEach((c, i) => {
            if (c.vContinue) return;
            const key = r.id + ':c' + i;
            const header = b.headers.includes(r);
            add(key, c.text, b, r, header ? 'thead' : 'row', [c.sourceKey]);
            if (header) add(b.id + ':h:' + i, c.text, b, r, 'thead', [c.sourceKey], key);
          });
        }
      }
    }
    return slots;
  }

  function visibleText(slot, state) {
    if (state?.contentVersion !== VERSION || state.lectureView !== 'personal') return slot.text;
    const edits = state.textEdits || {};
    let edited = editText(edits[slot.canonical]) ?? editText(edits[slot.key]) ??
      editText(state.personalEdits?.[slot.canonical]) ?? editText(state.personalEdits?.[slot.key]);
    const tip = state.tipEdits?.[slot.blockId];
    if (edited == null && tip && /:(text|title)$/.test(slot.key)) edited = tip[slot.key.split(':').at(-1)];
    return typeof edited === 'string' ? plain(edited) : slot.text;
  }
  const blankId = (key, start, end) => 'gj-cb-' + key + '-' + start + '-' + end;
  const isPrivateId = id => typeof id === 'string' &&
    /^gj-cb-[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(id);
  function activeIds(slots, state, added) {
    const active = [];
    for (const [key, list] of entries(added)) {
      const slot = slots.get(key);
      if (!slot || !Array.isArray(list)) continue;
      const text = visibleText(slot, state);
      for (const a of list) {
        const prefix = 'gj-cb-' + key + '-';
        const accepted = isPrivateId(a?.id) || (typeof a?.id === 'string' && a.id.startsWith(prefix) &&
          /^\d{1,5}-\d{1,5}$/.test(a.id.slice(prefix.length)));
        if (accepted && typeof a.answer === 'string' && a.answer.trim() && !/[\r\n]/.test(a.answer) && a.answer.length <= 80 &&
            a.end === a.start + a.answer.length && matches(text, a.answer, a.start)) active.push(a.id);
      }
    }
    return unique(active);
  }

  function snapshot({ state = {}, overrides, ownerId, revision = 0 }) {
    const rawState = typeof state === 'string' ? state : JSON.stringify(state);
    const parsed = JSON.parse(rawState);
    const config = overrides ?? parsed?.blankOverrides ?? parsed?.userBlanks ?? {};
    const rawOverrides = typeof config === 'string' ? config : JSON.stringify(config);
    requireThat(object(parsed) && object(JSON.parse(rawOverrides)), '快照必须保留完整 JSON 对象');
    return Object.freeze({ ownerId, revision, rawState, rawOverrides });
  }

  // Compact tuple: [newSlotKey, sourceKey, mode, oldStart?, oldEnd?, newStart?, newEnd?].
  function createIndex(migration, sections) {
    requireThat(migration?.from === 1 && migration.contentVersion === VERSION, '迁移表版本不符');
    const next = collectSlots(sections), old = new Map(), byId = new Map(), incoming = new Map();
    const stable = new Set(), practice = new Map(), sectionIds = new Set();
    for (const s of sections) {
      requireThat(s.schemaVersion === VERSION && migration.sections[s.sectionId], '讲义版本或板块不符');
      sectionIds.add(s.sectionId);
      for (const u of s.units) {
        stable.add(u.id);
        for (const g of u.paikengGroups) for (const p of g.items) {
          stable.add(p.id);
          practice.set(p.id, p.text);
        }
      }
      for (const q of s.mcqs) stable.add(q.id);
      for (const [key, [text, ...tuples]] of entries(migration.sections[s.sectionId].slots)) {
        const host = key.split(':')[0];
        const rowId = /-r\d+$/.test(host) ? host : null;
        const blockId = host.replace(/-r\d+$/, '');
        const targets = tuples.map(([to, sourceKey, mode, a, b, c, d]) => {
          const slot = next.get(to);
          requireThat(slot?.sourceKeys.includes(sourceKey), '找不到目标来源 ' + to + ' / ' + sourceKey);
          append(incoming, to, key);
          return { to, sourceKey, mode, a, b, c, d };
        });
        old.set(key, { key, text, rowId, blockId, targets });
        for (const id of unique([key, blockId, rowId].filter(Boolean))) append(byId, id, key);
      }
    }
    return { next, old, byId, stable, practice, incoming,
      complete: Object.keys(migration.sections).every(k => sectionIds.has(k)) };
  }

  function aliases(index, oldId) {
    const out = new Map();
    for (const key of index.byId.get(oldId) || []) for (const t of index.old.get(key).targets) {
      const s = index.next.get(t.to), id = JSON.stringify([t.to, t.sourceKey]);
      if (out.has(id) && !out.get(id).review) continue;
      out.set(id, { slotKey: t.to, sourceKey: t.sourceKey, unitId: s.unitId, blockId: s.blockId,
        rowId: s.rowId, review: t.mode === 'review' });
    }
    return [...out.values()];
  }

  function legacyText(state, old) {
    const direct = editText(state.textEdits?.[old.key]);
    if (direct != null) return direct;
    const tip = state.tipEdits?.[old.blockId];
    const field = old.key.split(':').at(-1);
    return tip && (field === 'title' || field === 'text') && typeof tip[field] === 'string' ? tip[field] : old.text;
  }

  // V1 text edits are whole-slot replacements. Diff code points, but return UTF-16 offsets.
  // Bound the matrix; oversized divergent edits are retained for review, never truncated.
  function changes(o, e) {
    if (o === e) return [];
    const a = Array.from(o), b = Array.from(e);
    if ((a.length + 1) * (b.length + 1) > 1500000) return null;
    const w = b.length + 1, lcs = new Uint32Array((a.length + 1) * w);
    for (let i = a.length - 1; i >= 0; --i) for (let j = b.length - 1; j >= 0; --j) {
      const pos = i * w + j;
      lcs[pos] = a[i] === b[j] ? 1 + lcs[pos + w + 1] : Math.max(lcs[pos + w], lcs[pos + 1]);
    }
    const out = [];
    let i = 0, j = 0, pos = 0;
    while (i < a.length || j < b.length) {
      if (a[i] === b[j]) { pos += a[i++].length; j++; continue; }
      const start = pos, begin = j;
      while ((i < a.length || j < b.length) && a[i] !== b[j]) {
        if (i < a.length && (j === b.length || lcs[(i + 1) * w + j] >= lcs[i * w + j + 1])) pos += a[i++].length;
        else j++;
      }
      out.push({ start, end: pos, text: b.slice(begin, j).join('') });
    }
    return out;
  }

  function patchFor(old, delta, index) {
    const hits = [];
    for (const t of old.targets) {
      if (t.mode === 'review') continue;
      const lo = t.a ?? 0, hi = t.b ?? old.text.length;
      if (delta.start < lo || delta.end > hi) continue;
      // Insertions along a split or a rewritten edge cannot be assigned by proximity.
      if (delta.start === delta.end && t.mode === 'range' &&
          (delta.start === lo && (lo || t.c) || delta.end === hi &&
           (hi !== old.text.length || t.d !== index.next.get(t.to).text.length))) continue;
      const shift = (t.c ?? 0) - lo, start = delta.start + shift, end = delta.end + shift;
      const n = index.next.get(t.to).text;
      if (n.slice(start, end) !== old.text.slice(delta.start, delta.end)) continue;
      hits.push({ key: t.to, start, end, text: delta.text, origin: old.key });
    }
    return hits.length === 1 ? hits[0] : null;
  }

  function begin(index, backup, { ownedBlankIds = [], geometry = {} } = {}) {
    requireThat(index.complete, '整户迁移需加载全部分片');
    const st = JSON.parse(backup.rawState);
    requireThat(st.contentVersion !== VERSION, '已经是 v2，不得覆盖新版记录');
    const drafts = dict(), edits = dict(), patches = new Map();
    const touched = new Set(Object.keys(st.textEdits || {}));
    for (const [id, edit] of entries(st.tipEdits)) for (const part of ['title', 'text']) {
      if (typeof edit?.[part] === 'string') touched.add(id + ':' + part);
    }
    for (const key of touched) {
      const old = index.old.get(key);
      const entry = edits[key] = { status: 'pending', keys: [] };
      if (!old || (Object.hasOwn(st.textEdits ?? {}, key) && editText(st.textEdits[key]) === null)) continue;
      const raw = legacyText(st, old), e = plain(raw), o = old.text;
      const tos = unique(old.targets.filter(t => t.mode !== 'review').map(t => t.to));
      const only = tos.length === 1 && index.next.get(tos[0]);
      entry.keys = tos;
      if (only && (e === only.text || o === only.text)) {
        entry.status = raw === only.text ? 'equivalent' : 'automatic';
        if (raw !== only.text) append(patches, only.key, {
          key: only.key, origin: key, start: 0, end: only.text.length, text: raw,
        });
        continue;
      }
      if (raw === o) { entry.status = 'equivalent'; continue; }
      const diff = raw === e && changes(o, e);
      const mapped = diff && diff.map(h => patchFor(old, h, index));
      if (mapped?.length && mapped.every(Boolean)) {
        for (const p of mapped) append(patches, p.key, p);
        entry.status = 'automatic';
      } else if (only && only.key === key) {
        // A conflicting whole-slot edit is still viewable verbatim on its original stable slot.
        // Never put that replacement into the official view or an unrelated split successor.
        drafts[key] = raw;
      }
    }
    for (const [key, group] of patches) {
      group.sort((a, b) => a.start - b.start);
      for (let i = 0; i < group.length; i++) {
        const p = group[i];
        if (Object.hasOwn(drafts, key)) edits[p.origin].status = 'pending';
        for (let j = i + 1; j < group.length && group[j].start <= p.end; j++) {
          const q = group[j];
          if (q.start < p.end || q.start === p.start || q.start === q.end || p.start === p.end) {
            edits[p.origin].status = edits[q.origin].status = 'pending';
          }
        }
      }
    }
    for (const [key, group] of patches) {
      let text = index.next.get(key).text;
      for (const p of group.slice().reverse()) if (edits[p.origin].status === 'automatic') {
        text = text.slice(0, p.start) + p.text + text.slice(p.end);
      }
      if (text !== index.next.get(key).text) drafts[key] = text;
    }
    return { backup, edits, drafts, choices: dict(), history: [], view: 'official',
      ownedBlankIds: [...ownedBlankIds], geometry: copy(geometry) };
  }

  function personal(index, session, key) {
    return session.choices[key] ?? session.drafts[key] ?? index.next.get(key).text;
  }

  function compare(index, session, key) {
    const slot = index.next.get(key);
    requireThat(slot, '未知 v2 槽 ' + key);
    const st = JSON.parse(session.backup.rawState);
    const origins = unique(index.incoming.get(key) || []).map(id => {
      const old = index.old.get(id);
      return { oldSlotKey: id, original: old.text, edited: legacyText(st, old),
        status: session.edits[id]?.status ?? 'unchanged' };
    });
    return { slotKey: key, official: slot.text, personal: personal(index, session, key), origins };
  }

  function setView(session, view) {
    requireThat(view === 'official' || view === 'personal', '未知讲义视图');
    return { ...session, view };
  }

  function setSlot(index, session, key, choice) {
    const comparison = compare(index, session, key);
    const choices = { ...session.choices };
    const previous = { key, before: choices[key] ?? null };
    if (choice === 'personal') delete choices[key];
    else if (choice === 'official') choices[key] = comparison.official;
    else if (typeof choice?.text === 'string') choices[key] = choice.text;
    else {
      const selected = comparison.origins.find(x => x.oldSlotKey === choice?.oldSlotKey);
      requireThat(selected, '未登记的旧稿来源');
      choices[key] = selected.edited;
    }
    const updated = { ...session, choices, history: [...session.history, previous] };
    if (session.resumed) updated.touched = unique([...session.touched, key]);
    return updated;
  }

  function undo(session) {
    if (!session.history.length) return session;
    const { key, before } = session.history.at(-1);
    const choices = { ...session.choices };
    if (before === null) delete choices[key];
    else choices[key] = before;
    return { ...session, choices, history: session.history.slice(0, -1) };
  }

  // Reopening an existing account is deliberately separate from first-time migration.
  // A new note or answer saved since migration must not be overwritten by a v1 projection.
  function resume(index, { ownerId, state }, backup = snapshot({ ownerId })) {
    requireThat(backup.ownerId === ownerId && state?.contentVersion === VERSION, '账号或内容版本不符');
    const session = begin(index, backup);
    const drafts = dict();
    const initial = copy(state.personalEdits ?? state.textEdits ?? {});
    for (const [key, value] of entries(initial)) {
      if (index.next.has(key) && editText(value) !== null) drafts[key] = editText(value);
    }
    const view = state.lectureView ?? 'official';
    return setView({ ...session, drafts, initial, touched: [], resumed: true }, view);
  }

  function applyView(index, session, { ownerId, state }) {
    requireThat(session.resumed && session.backup.ownerId === ownerId &&
      state?.contentVersion === VERSION, '账号或内容版本不符');
    const personalEdits = copy(state.personalEdits ?? state.textEdits ?? {});
    for (const key of session.touched) {
      const text = personal(index, session, key);
      if (text === index.next.get(key).text) delete personalEdits[key];
      else if (text === session.drafts[key]) personalEdits[key] = copy(session.initial[key]);
      else if (text !== editText(personalEdits[key])) personalEdits[key] = { text };
    }
    return { ...state, lectureView: session.view, personalEdits,
      textEdits: session.view === 'personal' ? copy(personalEdits) : {} };
  }

  // A repeated q requires an exact old offset and a unique unchanged neighbourhood.
  // Never fall back to the nearest occurrence or slice an answer from an unchecked offset.
  function locate(from, to, q, start) {
    const pos = matches(from, q, start) ? start : sole(from, q);
    if (pos < 0) return -1;
    if (from === to) return pos;
    const unambiguous = sole(to, q);
    if (unambiguous >= 0 && sole(from, q) >= 0) return unambiguous;
    const hits = new Set();
    for (const size of [4, 8, 16, 32]) {
      for (const [l, r] of [[size, size], [size, 0], [0, size]]) {
        const left = Math.max(0, pos - l), right = Math.min(from.length, pos + q.length + r);
        const slice = from.slice(left, right), dst = sole(to, slice);
        if (slice.length > q.length && dst >= 0 && sole(from, slice) === left) hits.add(dst + pos - left);
      }
    }
    return hits.size === 1 ? [...hits][0] : -1;
  }

  function alignAnchor(slot, before, after, item) {
    const q = item?.q || item?.anchorText || item?.quote || item?.answer;
    if (!slot || typeof q !== 'string' || !q.trim()) return null;
    const from = visibleText(slot, before), to = visibleText(slot, after);
    const origin = [item.start, item.anchorStart].find((i, j) => {
      const end = j ? item.anchorEnd : item.end;
      return (end == null || end === i + q.length) && matches(from, q, i);
    });
    const start = locate(from, to, q, origin);
    return matches(to, q, start) ? { start, end: start + q.length } : null;
  }

  function projectAnchor(index, st, output, host, item) {
    const q = item?.q || item?.anchorText || item?.quote || item?.answer;
    if (typeof q !== 'string' || !q.trim()) return null;
    let key = item.slotKey || item.rowId || host;
    if (/^h:\d+$/.test(key)) key = (item.blockId || host) + ':' + key;
    const found = [];
    for (const id of index.byId.get(key) || []) {
      const old = index.old.get(id);
      if (item.blockId && item.blockId !== old.blockId && item.blockId !== id && item.blockId !== old.rowId) continue;
      if (item.rowId && item.rowId !== old.rowId) continue;
      const e = plain(legacyText(st, old));
      if (host && index.byId.has(host) && !index.byId.get(host).includes(id)) continue;
      const start = [item.start, item.anchorStart].find((i, j) => {
        const end = j ? item.anchorEnd : item.end;
        return (end == null || end === i + q.length) && matches(e, q, i);
      });
      const origin = start ?? sole(e, q);
      // A second source slot containing an ambiguous copy also rules out a
      // block-only match, even if some other cell contains just one copy.
      if (origin < 0 && e.includes(q)) return null;
      if (origin < 0 || !validCut(e, origin) || !validCut(e, origin + q.length)) continue;
      found.push({ old, origin, e });
    }
    if (found.length !== 1) return null;
    const { old, origin, e } = found[0];
    const o = locate(e, old.text, q, origin);
    const approved = old.targets.filter(t => t.mode !== 'review');
    const matched = approved.filter(t => t.mode === 'exact' ||
      (o >= t.a && o + q.length <= t.b));
    const keys = unique(approved.map(t => t.to));
    // A revised quote can be missing from O yet present in E and N. Only a single
    // stable, non-split destination can then be used (e.g. manually restored 42.3).
    if (!matched.length && !(keys.length === 1 && keys[0] === old.key && e !== old.text)) return null;
    const hits = new Map();
    for (const t of matched.length ? matched : [approved[0]]) {
      const slot = index.next.get(t.to), text = visibleText(slot, output);
      let start = -1;
      if (matched.length && text === slot.text && o >= 0) {
        start = o + (t.c ?? 0) - (t.a ?? 0);
      } else start = locate(e, text, q, origin);
      if (!matches(text, q, start)) continue;
      const hit = { slotKey: t.to, blockId: slot.blockId, rowId: slot.rowId, unitId: slot.unitId,
        oldSlotKey: old.key, start, end: start + q.length, quote: q };
      hits.set(JSON.stringify([t.to, start]), hit);
    }
    return hits.size === 1 ? [...hits.values()][0] : null;
  }

  function freeAnchor(index, target) {
    if (!object(target)) return null;
    if (index.stable.has(target.blockId)) return { ...target };
    let keys = index.byId.get(target.rowId || target.blockId) || [];
    if (target.part === 'caption') keys = keys.filter(k => k.endsWith(':title'));
    if (target.part === 'thead') keys = keys.filter(k => k.includes(':h:'));
    const dests = new Map();
    for (const key of keys) {
      const src = index.old.get(key);
      if (src.blockId !== target.blockId || src.targets.some(t => t.mode === 'review')) return null;
      for (const t of src.targets) {
        const to = index.next.get(t.to);
        if (target.part !== to.part) return null;
        const rowId = to.part === 'row' ? to.rowId : null;
        const place = { ...target, blockId: to.blockId };
        if (rowId) place.rowId = rowId;
        else delete place.rowId;
        dests.set(JSON.stringify([to.blockId, rowId]), place);
      }
    }
    if (dests.size !== 1) return null;
    const only = [...dests.values()][0];
    // Several source paragraphs/rows folded into one would change a fractional anchor.
    const linked = [...index.next.values()].filter(s => s.blockId === only.blockId &&
      s.part === target.part && (!only.rowId || s.rowId === only.rowId));
    const parents = new Set(linked.flatMap(s => (index.incoming.get(s.key) || []).map(k => {
      const old = index.old.get(k);
      return old.rowId || old.blockId;
    })));
    return parents.size === 1 ? only : null;
  }

  // A layout signature is required in addition to an unambiguous host. Geometry
  // cannot establish which successor should receive strokes from a split block.
  function drawingHost(index, key) {
    if (key.startsWith('b:')) {
      const destinations = unique(aliases(index, key.slice(2)).filter(x => !x.review).map(x => x.blockId));
      return destinations.length === 1 ? 'b:' + destinations[0] : null;
    }
    if (index.stable.has(key.split(':').at(-1)) || /^quiz:[a-z]+$/.test(key)) return key;
    return null;
  }

  function recordsFor(st, config) {
    const records = [];
    const add = (field, key, value, i) => records.push({
      path: i == null ? [field, key] : [field, key, i], field, key, value,
    });
    for (const field of ['textEdits', 'tipEdits', 'blanks', 'pk', 'mcqs', 'optMarks', 'pkMarks', 'stmtFlags', 'mcqEdits', 'mcqMarks',
      'hl', 'notes', 'marginNotes', 'drawings', 'disabled', 'added']) {
      const rows = (field === 'added' || field === 'disabled' ? config : st)[field];
      for (const [key, value] of entries(rows)) {
        if (Array.isArray(value)) value.forEach((v, i) => add(field, key, v, i));
        else add(field, key, value);
      }
    }
    return records;
  }

  function assertConservation(records, counts, expected) {
    const paths = new Set(records.map(r => JSON.stringify(r.path)));
    const keys = ['automatic', 'equivalent', 'pending', 'history'];
    requireThat(counts.total === expected && records.length === expected && paths.size === expected &&
      keys.every(key => counts[key] === records.filter(r => r.status === key).length) &&
      keys.reduce((sum, key) => sum + counts[key], 0) === expected, '旧记录守恒校验失败');
    return true;
  }

  function project(index, session) {
    requireThat(!session.resumed, '已保存的 v2 进度请使用 applyView，禁止重放 v1 快照');
    const st = JSON.parse(session.backup.rawState);
    const config = JSON.parse(session.backup.rawOverrides);
    const records = recordsFor(st, config);
    const privateIds = new Set(session.ownedBlankIds);
    const personalEdits = dict();
    for (const key of unique([...Object.keys(session.drafts), ...Object.keys(session.choices)])) {
      const text = personal(index, session, key);
      if (text === index.next.get(key).text) continue;
      const edit = personalEdits[key] = { text };
      for (const id of index.incoming.get(key) || []) {
        const original = st.textEdits?.[id] ?? st.tipEdits?.[index.old.get(id).blockId];
        if (Number.isSafeInteger(original?.updatedAt) && original.updatedAt > (edit.updatedAt ?? 0)) {
          edit.updatedAt = original.updatedAt;
        }
      }
    }
    // First project into an independent object; never pass the snapshot through the UI budget.
    const state = { ...st, contentVersion: VERSION, lectureView: session.view,
      personalEdits, textEdits: session.view === 'personal' ? copy(personalEdits) : {},
      tipEdits: {}, hl: dict(), notes: dict(), marginNotes: Array.isArray(st.marginNotes) ? [] : dict(),
      drawings: dict(), blanks: dict() };
    delete state.userBlanks;
    delete state.blankOverrides;
    const added = dict(), aliases = dict(), candidates = [], ledger = [];
    const counts = { total: records.length, automatic: 0, equivalent: 0, pending: 0, history: 0 };
    const settle = (rec, status, target, reason) => {
      counts[status]++;
      const result = { path: rec.path, status };
      if (typeof rec.value?.id === 'string') result.id = rec.value.id;
      if (target) result.target = target;
      if (reason) result.reason = reason;
      ledger.push(result);
    };
    const pending = (rec, reason) => settle(rec, 'pending', null, reason);
    const emit = (field, key, value) => (state[field][key] ??= []).push(value);

    for (const rec of records) {
      const { field, key, value: v } = rec;
      if (field === 'blanks') continue;
      if (field === 'disabled') {
        settle(rec, 'history', null, 'v1-disabled');
      } else if (field === 'textEdits' || field === 'tipEdits') {
        const keys = field === 'textEdits' ? [key] : ['title', 'text'].filter(p =>
          typeof v?.[p] === 'string').map(p => key + ':' + p);
        const results = keys.map(k => session.edits[k]);
        if (!results.length || results.some(r => !r || r.status === 'pending')) pending(rec, 'compare-versions');
        else settle(rec, results.every(r => r.status === 'equivalent') ? 'equivalent' : 'automatic',
          unique(results.flatMap(r => r.keys)));
      } else if (field === 'added') {
        if (!v?.id || !privateIds.has(v.id)) { pending(rec, 'confirm-owner'); continue; }
        const hit = projectAnchor(index, st, state, key, v);
        if (!hit || hit.quote !== v.answer || !v.answer.trim() || /[\r\n]/.test(v.answer) || v.answer.length > 80) {
          pending(rec, 'answer-not-unique'); continue;
        }
        candidates.push({ rec, hit });
      } else if (field === 'hl' || field === 'notes') {
        const prompt = index.practice.get(key);
        const quote = v?.q || v?.anchorText || v?.quote;
        if (prompt && typeof quote === 'string' && quote) {
          // An old exercise may keep its ID but have a corrected sentence in v2.
          const pos = [v.start, v.anchorStart].find(i => matches(prompt, quote, i)) ?? sole(prompt, quote);
          if (!matches(prompt, quote, pos)) { pending(rec, 'practice-quote-not-unique'); continue; }
          const updated = { ...v, start: pos, end: pos + quote.length };
          if (v.anchorStart != null) updated.anchorStart = pos;
          if (v.anchorEnd != null) updated.anchorEnd = updated.end;
          emit(field, key, updated);
          settle(rec, v.start === pos && v.end === updated.end ? 'equivalent' : 'automatic', key);
          continue;
        }
        if (index.stable.has(key)) { emit(field, key, v); settle(rec, 'equivalent', key); continue; }
        if (!object(v)) { pending(rec, 'invalid-anchor'); continue; }
        const hit = projectAnchor(index, st, state, key, v);
        if (!hit) { pending(rec, 'quote-not-unique'); continue; }
        const dest = field === 'hl' || index.old.has(key) ? hit.slotKey : hit.blockId;
        const moved = { ...v, start: hit.start, end: hit.end };
        if (field === 'notes' || v.slotKey) moved.slotKey = hit.slotKey;
        if (field === 'notes' || v.blockId) moved.blockId = hit.blockId;
        if (v.unitId) moved.unitId = hit.unitId;
        if (v.targetKey) moved.targetKey = dest;
        if (v.scopeKey) moved.scopeKey = 'block:' + hit.blockId;
        if (v.rowId || field === 'notes') {
          if (hit.rowId) moved.rowId = hit.rowId;
          else delete moved.rowId;
        }
        if (field === 'notes' || v.anchorStart != null) moved.anchorStart = hit.start;
        if (v.anchorEnd != null) moved.anchorEnd = hit.end;
        emit(field, dest, moved);
        settle(rec, 'automatic', hit);
      } else if (field === 'marginNotes') {
        const t = v?.target;
        let target;
        if (t?.quote || v?.quote || v?.anchorText) {
          const hit = projectAnchor(index, st, state, t?.rowId || t?.blockId, { ...v, ...t });
          if (hit) {
            const slot = index.next.get(hit.slotKey);
            target = { ...t, blockId: hit.blockId, part: slot.part, slotKey: hit.slotKey,
              quote: hit.quote, start: hit.start, end: hit.end };
            if (hit.rowId) target.rowId = hit.rowId;
            else delete target.rowId;
          }
        } else target = freeAnchor(index, t);
        if (!target) { pending(rec, 'ambiguous-margin'); continue; }
        const moved = { ...v, target };
        if (Array.isArray(state.marginNotes)) state.marginNotes.push(moved);
        else state.marginNotes[key] = moved;
        settle(rec, JSON.stringify(t) === JSON.stringify(target) ? 'equivalent' : 'automatic', target);
      } else if (field === 'drawings') {
        const sig = session.geometry[key];
        const to = drawingHost(index, key);
        if (to && Array.isArray(sig) && typeof sig[0] === 'string' && sig[0] && sig[0] === sig[1]) {
          emit(field, to, v);
          settle(rec, to === key ? 'equivalent' : 'automatic', to);
        } else pending(rec, 'geometry-not-proven');
      } else {
        // PK + MCQ IDs, answers, marks, timestamps and tombstones stay on the same account.
        settle(rec, 'equivalent', key);
      }
    }
    const collided = new Set(), bySlot = new Map(), byId = new Map();
    for (const c of candidates) {
      const { rec, hit } = c;
      for (const other of bySlot.get(hit.slotKey) || []) {
        if (hit.start < other.hit.end && other.hit.start < hit.end) {
          collided.add(other); collided.add(c);
        }
      }
      append(bySlot, hit.slotKey, c);
      if (byId.has(rec.value.id)) { collided.add(c); collided.add(byId.get(rec.value.id)); }
      byId.set(rec.value.id, c);
    }
    for (const c of candidates) {
      const { rec, hit } = c;
      if (collided.has(c)) { pending(rec, 'overlapping-blanks'); continue; }
      const { slotKey, start, end, quote: answer } = hit;
      const id = blankId(slotKey, start, end);
      (added[slotKey] ??= []).push({ id, start, end, answer });
      aliases[rec.value.id] = id;
      settle(rec, id === rec.value.id ? 'equivalent' : 'automatic', id);
    }
    for (const list of Object.values(added)) list.sort((a, b) => a.start - b.start);
    for (const rec of records) if (rec.field === 'blanks') {
      const to = aliases[rec.key];
      if (/^gj-.*-k\d+$/.test(rec.key)) settle(rec, 'history', null, 'v1-preset');
      else if (to) {
        state.blanks[to] = rec.value;
        settle(rec, to === rec.key ? 'equivalent' : 'automatic', to);
      } else pending(rec, 'inactive-score');
    }
    assertConservation(ledger, counts, records.length);
    return { state, added, blankAliases: aliases, activeIds: activeIds(index.next, state, added),
      records: ledger, counts, ownerId: session.backup.ownerId };
  }

  return Object.freeze({ collectSlots, visibleText, activeIds, blankId, snapshot, createIndex, aliases,
    begin, compare, setView, setSlot, undo, project, resume, applyView, alignAnchor, isPrivateId,
    drawingHost, assertConservation });
});
