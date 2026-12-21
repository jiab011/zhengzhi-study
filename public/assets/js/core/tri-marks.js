/* 答题辅助标记。这里只保存用户手动设置的叶子，推断、成绩与交卷记录均不在此处。 */
(function (root, create) {
  const api = create();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ZZTriMarks = api;
})(typeof window === 'undefined' ? globalThis : window, function () {
  'use strict';

  const values = ['?', 'x', 'v'];
  const fields = ['optMarks', 'pkMarks', 'stmtFlags'];
  const dict = v => v && typeof v === 'object' && !Array.isArray(v);
  const entries = v => dict(v) ? Object.entries(v) : [];
  const safe = id => typeof id === 'string' && /^[\w.:-]{1,128}$/.test(id) &&
    !id.split(/[.:]/).some(k => !k || k === 'prototype' || k in Object.prototype);
  const controlled = id => /(?:^|:)(?:xc-|xingce)/i.test(id);
  const size = value => {
    const json = JSON.stringify(value);
    return typeof TextEncoder === 'function' ? new TextEncoder().encode(json).length : new Blob([json]).size;
  };
  const flag = v => v === true || v === 'ok' ? 'v' : v === false || v === 'err' || v === 'no' ? 'x' :
    values.includes(v) ? v : null;
  const validKey = (field, key) => field === 'optMarks' ? /^[A-D]$/.test(key) : /^(0|[1-9]\d?)$/.test(key);

  function get(st, field, id, key) {
    if (field === 'stmtFlags') return flag(st.mcqMarks?.[id]?.flags?.[key] ?? st.stmtFlags?.[id]?.[key]);
    const v = field === 'pkMarks' ? st.pkMarks?.[id] : st.optMarks?.[id]?.[key];
    return values.includes(v) ? v : null;
  }

  // Copy just the modified branches so a quota failure can restore the original objects.
  function put(st, field, id, key, value, politics, original) {
    const flags = politics && field === 'stmtFlags';
    const name = flags ? 'mcqMarks' : field;
    if (!original || st[name] === original[name]) st[name] = { ...st[name] };
    const bucket = st[name];
    if (field === 'pkMarks') {
      if (value) bucket[id] = value;
      else delete bucket[id];
      return;
    }
    const row = { ...(flags ? bucket[id]?.flags : bucket[id]) };
    if (value) row[key] = flags ? ({ v: 'ok', x: 'err', '?': '?' })[value] : value;
    else delete row[key];
    if (flags) bucket[id] = { ...bucket[id], flags: row };
    else if (Object.keys(row).length) bucket[id] = row;
    else delete bucket[id];
  }

  // Existing canonical letters win; an alias may only fill an absent letter.
  function canonicalize(rows, aliases) {
    for (const [old, id] of entries(aliases)) {
      if (!safe(old) || !safe(id) || !Object.hasOwn(rows, old)) continue;
      rows[id] = { ...rows[old], ...rows[id] };
      delete rows[old];
    }
  }

  // Canonical sparse snapshot. The server also passes a predicate backed by actual question IDs.
  function snapshot(st, bank, allow = () => true) {
    const out = { optMarks: {} };
    const study = bank === 'gongji' || bank === 'zhengzhi';
    if (study) out.pkMarks = {};
    if (study || bank === 'cuoti') out.stmtFlags = {};
    for (const field of Object.keys(out)) {
      const legacy = bank === 'zhengzhi' && field === 'stmtFlags';
      for (const [id, raw] of entries(legacy ? st.mcqMarks : st[field])) {
        if (!safe(id)) continue;
        if (field === 'pkMarks') {
          if (values.includes(raw) && allow(id, field)) out[field][id] = raw;
          continue;
        }
        const row = legacy ? raw?.flags : raw;
        for (const [key, v] of legacy && Array.isArray(row) ? Object.entries(row) : entries(row)) {
          const value = field === 'stmtFlags' ? flag(v) : v;
          if (validKey(field, key) && values.includes(value) && allow(id, field, key)) (out[field][id] ??= {})[key] = value;
        }
      }
    }
    return out;
  }

  function within(marks) {
    return Object.keys(marks.optMarks).length <= 4096 && Object.keys(marks.pkMarks || {}).length <= 2048 &&
      size(marks) <= 256 * 1024;
  }

  function diff(before, after) {
    const changes = {};
    for (const field of fields) {
      const a = before?.[field] || {}, b = after[field] || {};
      for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
        if (field === 'pkMarks') {
          if (a[id] !== b[id]) (changes[field] ??= {})[id] = [a[id] ?? null, b[id] ?? null];
        } else {
          const prev = a[id] || {}, next = b[id] || {};
          for (const key of new Set([...Object.keys(prev), ...Object.keys(next)])) {
            if (prev[key] !== next[key]) ((changes[field] ??= {})[id] ??= {})[key] = [prev[key] ?? null, next[key] ?? null];
          }
        }
      }
    }
    return Object.keys(changes).length ? changes : undefined;
  }

  // A patch may only replace the observed value. Apply to a temporary snapshot before committing.
  function apply(st, patch, bank, allow = () => true, fillOnly = false) {
    const trial = { ...st };
    for (const field of fields) {
      if (field === 'pkMarks' && !['gongji', 'zhengzhi'].includes(bank)) continue;
      if (field === 'stmtFlags' && !['gongji', 'zhengzhi', 'cuoti'].includes(bank)) continue;
      for (const [id, row] of entries(patch?.[field])) {
        if (!safe(id)) continue;
        for (const [key, pair] of field === 'pkMarks' ? [['', row]] : entries(row)) {
          if ((field !== 'pkMarks' && !validKey(field, key)) || !allow(id, field, key)) continue;
          if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(v => v === null || values.includes(v))) continue;
          const old = get(trial, field, id, key);
          if (old === pair[1] || (fillOnly && old)) continue;
          if (old !== pair[0]) return false;
          put(trial, field, id, key, pair[1], bank === 'zhengzhi', st);
        }
      }
    }
    for (const field of ['optMarks', 'pkMarks', 'stmtFlags', 'mcqMarks']) {
      if (trial[field] !== st[field]) st[field] = trial[field];
    }
    return true;
  }

  function mergeGuest(st, guest, bank) {
    const before = snapshot(st, bank);
    const trial = { ...st };
    apply(trial, diff({}, snapshot(guest || {}, bank, id => !controlled(id))), bank, undefined, true);
    const after = snapshot(trial, bank);
    if (!diff(before, after) || !within(after) || size(trial) > 2 * 1024 * 1024 - 1024) return false;
    Object.assign(st, trial);
    return true;
  }

  function remainder(st, guest, bank) {
    const marks = snapshot(guest, bank, id => !controlled(id));
    for (const field of Object.keys(marks)) {
      for (const [id, row] of entries(marks[field])) {
        if (field === 'pkMarks') {
          if (st.pkMarks?.[id] === row) delete marks[field][id];
        } else {
          for (const [key, v] of entries(row)) if (get(st, field, id, key) === v) delete row[key];
          if (!Object.keys(row).length) delete marks[field][id];
        }
      }
    }
    if (bank === 'zhengzhi') {
      marks.mcqMarks = Object.fromEntries(entries(marks.stmtFlags).map(([id, flags]) => [id, { flags }]));
      delete marks.stmtFlags;
    }
    return marks;
  }

  // Keep unacknowledged changes in the *same* local write as the visible state. Never send
  // these local fields or overwrite another tab's marks with an unrelated full-state save.
  function packet(state, bank, base, ownerId, only) {
    const now = snapshot(state, bank);
    const triPatch = diff(base, now);
    const body = only ? {} : { ...state };
    for (const key of fields) delete body[key];
    return { now, body, extra: { ownerId, triVersion: 1, ...(only && { triOnly: true }), ...(triPatch && { triPatch }) } };
  }

  // Keep both versions during an in-flight write. After an interrupted request the server
  // may contain either one. A cancellation made meanwhile must survive in both cases.
  function journal(bank, ownerId, st, local, online, allow = () => true) {
    let base = snapshot(st, bank, allow), flight;
    const pending = local?._triPatch, sent = local?._triFlight;
    let conflict = false;
    if (pending || sent) {
      if (online) {
        const trial = { ...st };
        if (sent && apply(trial, sent, bank, allow) && apply(trial, local._triAfter, bank, allow)) {
          Object.assign(st, trial);
        } else if (!apply(st, pending, bank, allow)) {
          conflict = true;
        }
      } else {
        const reverse = {};
        for (const field of fields) {
          for (const [id, row] of entries(pending?.[field])) {
            if (!safe(id) || !allow(id)) continue;
            if (field === 'pkMarks' && Array.isArray(row)) (reverse[field] ??= {})[id] = row.slice().reverse();
            else for (const [k, pair] of entries(row)) {
              if (validKey(field, k) && Array.isArray(pair)) ((reverse[field] ??= {})[id] ??= {})[k] = pair.slice().reverse();
            }
          }
        }
        const trial = { ...st };
        if (apply(trial, reverse, bank, allow)) base = snapshot(trial, bank, allow);
      }
    }
    return {
      changed: !!diff(base, snapshot(st, bank, allow)),
      conflict,
      cache(state) {
        const now = snapshot(state, bank, allow);
        const draft = { ...state, _triPatch: diff(base, now) };
        if (flight) {
          draft._triFlight = diff(base, flight);
          draft._triAfter = diff(flight, now);
        }
        return draft;
      },
      send(state, only) {
        const p = packet(state, bank, base, ownerId, only);
        flight = p.now;
        return p;
      },
      ack() { base = flight; flight = null; }
    };
  }

  const labels = {
    optMarks: ['存疑', '排除', '倾向'],
    stmtFlags: ['存疑', '错误', '成立'],
    pkMarks: ['存疑', '易错', '已掌握']
  };
  const paths = ['M4 5a4 4 0 1 1 6 3.46Q8 9.5 8 11M8 14v.15', 'M3 3l10 10M3 13L13 3', 'M2 8l4 5 8-11'];
  const prefix = (field, key) => field === 'pkMarks' ? '自评' : field === 'stmtFlags' ? '陈述 ' + (Number(key) + 1) : '选项 ' + key;
  const status = v => labels.pkMarks[values.indexOf(v)] || '未标记';

  function tools(field, id, key, value) {
    const name = prefix(field, key);
    return '<span data-tri-tools="' + field + '" data-tri-id="' + id + '" data-tri-key="' + key +
      '" role="group" aria-label="' + name + '辅助标记" data-qz-hl-skip data-gj-ignore-offset data-mn-skip>' +
      values.map((v, i) => '<button type="button" data-tri="' + v + '" tabindex="' + ((value || '?') === v ? 0 : -1) +
        '" aria-pressed="' + (v === value) + '" aria-label="' + name + '，' + labels[field][i] +
        (field === 'pkMarks' ? '，不提交' : '，不选答') + '"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="' +
        paths[i] + '"/></svg></button>').join('') + '</span>';
  }

  function row(st, id, key, answer, auto = false, image = '') {
    if (!st || !safe(id) || !validKey('optMarks', key)) return answer + image;
    const v = get(st, 'optMarks', id, key);
    return '<div data-tri-row="' + key + '" data-manual="' + (v || '') + '"' + (auto ? ' data-auto' : '') + '>' +
      answer + image + tools('optMarks', id, key, v) + '</div>';
  }
  function statement(st, id, i) {
    return safe(id) ? tools('stmtFlags', id, i, get(st, 'stmtFlags', id, i)) : '';
  }
  function self(st, id) {
    if (!safe(id)) return '';
    const v = get(st, 'pkMarks', id);
    return '<div class="tri-self"><span>自评</span>' + tools('pkMarks', id, '', v) +
      '<span class="tri-status" aria-live="polite">' + status(v) + '</span></div>';
  }

  function paint(group, st, infer) {
    const { triTools: field, triId: id, triKey: key } = group.dataset;
    const v = get(st, field, id, key);
    if (field === 'optMarks') {
      const row = group.closest('[data-tri-row]');
      row.dataset.manual = v || '';
      if (infer) row.toggleAttribute('data-auto', infer(id, key));
    }
    if (field === 'pkMarks') group.nextElementSibling.firstChild.data = status(v);
    for (const b of group.children) {
      b.setAttribute('aria-pressed', String(b.dataset.tri === v));
      b.tabIndex = b.dataset.tri === (v || '?') ? 0 : -1;
    }
  }
  function refresh(root, st, infer, only) {
    for (const group of root.querySelectorAll('[data-tri-tools]')) {
      if (!only || group.dataset.triId === only) paint(group, st, infer);
    }
  }

  function bind(root, { bank, getState, save, enabled, notice, infer, limit }) {
    let tip, timer;
    const hide = () => { clearTimeout(timer); tip?.remove(); tip = null; };
    function hint(e) {
      const b = e.target.closest('[data-tri]');
      if (!b || b.contains(e.relatedTarget)) return;
      hide();
      timer = setTimeout(() => {
        if (!b.isConnected || !b.getClientRects().length) return;
        const group = b.parentElement;
        const btn = group.dataset.triTools;
        const box = b.getBoundingClientRect();
        tip = document.createElement('span');
        tip.className = 'tri-tooltip';
        tip.setAttribute('aria-hidden', 'true');
        tip.textContent = labels[btn][values.indexOf(b.dataset.tri)] +
          (b.getAttribute('aria-pressed') === 'true' ? ' · 再点取消' : btn === 'pkMarks' ? ' · 不提交' : ' · 不选答') +
          (group.parentElement.hasAttribute('data-auto') ? '（陈述推断排除）' : '');
        document.body.append(tip);
        tip.style.left = Math.max(4, Math.min(innerWidth - tip.offsetWidth - 4, box.left + (box.width - tip.offsetWidth) / 2)) + 'px';
        tip.style.top = (box.top < 38 ? box.bottom + 3 : box.top - tip.offsetHeight - 3) + 'px';
      }, e.type === 'focusin' ? 0 : 280);
    }
    function keydown(e) {
      if (e.key === 'Escape') hide();
      const b = e.target.closest('[data-tri]');
      if (!b) return;
      const arrows = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 };
      if (Object.hasOwn(arrows, e.key)) {
        e.preventDefault();
        const buttons = [...b.parentElement.children];
        const dest = buttons[(buttons.indexOf(b) + arrows[e.key] + 3) % 3];
        b.tabIndex = -1;
        dest.tabIndex = 0;
        dest.focus({ preventScroll: true });
      }
      if (e.key !== 'Tab') e.stopPropagation();
    }
    function click(e) {
      const group = e.target.closest('[data-tri-tools]');
      if (!group) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      hide();
      const b = e.target.closest('[data-tri]');
      if (!b || !values.includes(b.dataset.tri) || root.closest('[inert]') || (enabled && !enabled())) return;
      const { triTools: field, triId: id, triKey: key } = group.dataset;
      if (!safe(id) || !fields.includes(field) || (field !== 'pkMarks' && !validKey(field, key))) return;
      const st = getState();
      const prior = get(st, field, id, key);
      const next = b.dataset.tri === prior ? null : b.dataset.tri;
      const trial = { ...st };
      put(trial, field, id, key, next, bank === 'zhengzhi');
      const ceiling = limit || 2 * 1024 * 1024 - 1024;
      if (next && (!within(snapshot(trial, bank)) || (size(trial) > ceiling && size(trial) > size(st)))) {
        notice?.('存储已达上限，本次标记未保存。请先取消部分标记。');
        return;
      }
      const name = bank === 'zhengzhi' && field === 'stmtFlags' ? 'mcqMarks' : field;
      const old = st[name];
      st[name] = trial[name];
      try {
        if (save() === false) throw Error();
      } catch {
        if (old) st[name] = old;
        else delete st[name];
        notice?.('标记未保存，请检查本机空间后重试');
        return;
      }
      if (field === 'stmtFlags' && infer) refresh(root, st, infer, id);
      else paint(group, st, infer);
    }
    const events = { click, keydown, pointerover: hint, focusin: hint, pointerout: hide, focusout: hide };
    for (const [type, fn] of Object.entries(events)) root.addEventListener(type, fn, true);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('pagehide', hide);
    return () => {
      hide();
      for (const [type, fn] of Object.entries(events)) root.removeEventListener(type, fn, true);
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('pagehide', hide);
    };
  }

  return { canonicalize, snapshot, within, flag, controlled, diff, apply, mergeGuest, remainder, packet, journal, size,
    row, statement, self, refresh, bind };
});
