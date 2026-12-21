/* Shared explanation text, source overlays and read-only range projection.
 * Coordinates are UTF-16 units in plain (including LF), never HTML offsets.
 */
(function (global) {
  'use strict';

  const general = ['falv', 'makesi', 'zhengzhi', 'wenshi', 'shengqing', 'jingji', 'gongwen'];
  const subjects = ['yanyu', 'luoji', 'shuliang', 'ziliao'];
  const sources = new Map([
    ['gongji', general],
    ['zhengzhi', ['zhengzhi']],
    ['moni', general.concat(subjects)],
    ['chongci', ['papers/p01', 'papers/p02', 'papers/p03', 'papers/p04', 'papers/p05', 'papers/p06']],
    ['xingce', subjects],
  ]);

  // No persistent dictionary or shared fetch cache. Only quiz-data supplies the
  // lifetime signal of an authorized session, and reset aborts pending reads.
  async function read(source, file, signal) {
    const shard = sources.get(source)?.find(name => name + '.json' === file);
    if (!shard || (source === 'xingce' && (!signal || signal.aborted))) return null;
    if (global.location?.protocol === 'file:') {
      return source === 'zhengzhi' ? global.ZZ_ZHENGZHI_EXPLANATIONS_V1 : null;
    }
    try {
      const timeout = global.AbortSignal?.timeout?.(12000);
      if (!signal) signal = timeout;
      else if (timeout && global.AbortSignal.any) signal = global.AbortSignal.any([signal, timeout]);
      const response = await global.fetch('/modules/' + source + '/explanations/' + shard + '.json', {
        credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal
      });
      return response.ok ? await response.json() : null;
    } catch { return null; } // An optional shard must never prevent studying.
  }

  // Reject the entire overlay on any version, shape or membership mismatch.
  // Only a body crosses this boundary. Pool IDs remain untouched in state.
  function merge(questions, data, pool = false) {
    const rows = data?.rows;
    if (data?.version !== 1 || Object.keys(data).length !== 2 || !Array.isArray(rows) ||
        !Array.isArray(questions) || rows.length !== questions.length) return questions;
    const dict = new Map();
    for (const row of rows) {
      if (typeof row?.id !== 'string' || Object.keys(row).length !== 2 || dict.has(row.id) ||
          typeof row.body !== 'string' || !row.body.trim() || row.body.length > 4000) return questions;
      dict.set(row.id, row.body.replace(/\r\n?/g, '\n'));
    }
    const result = [];
    for (const q of questions) {
      const key = pool ? q.id.replace(/^pool-(?=mcq-)/, '') : q.id;
      if (!dict.has(key)) return questions;
      const field = Object.hasOwn(q, 'explanation') ? 'explanation' : 'explain';
      result.push({ ...q, legacyExplanation: q[field], [field]: dict.get(key) });
      dict.delete(key);
    }
    return result;
  }

  function politics(data, overlay) {
    const original = data.parts.flatMap(p => p.chapters.flatMap(c => c.units.flatMap(u => u.mcqs || [])));
    const merged = merge(original, overlay);
    if (merged === original) return data;
    const index = new Map(merged.map(q => [q.id, q]));
    return { ...data, parts: data.parts.map(p => ({ ...p, chapters: p.chapters.map(c => ({
      ...c, units: c.units.map(u => u.mcqs ? { ...u, mcqs: u.mcqs.map(q => index.get(q.id)) } : u)
    })) })) };
  }

  function parse(raw) {
    const src = String(raw ?? '').replace(/\r\n?/g, '\n');
    const boldRanges = [];
    let plain = '', last = 0;
    for (const m of src.matchAll(/\*\*([^\n]*?)\*\*/g)) {
      if (!m[1].trim()) continue;
      plain += src.slice(last, m.index);
      boldRanges.push([plain.length, plain.length + m[1].length]);
      plain += m[1];
      last = m.index + m[0].length;
    }
    return { plain: plain + src.slice(last), boldRanges };
  }

  const escape = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const title = '<b class="mcq-exp-title">解析：</b>';
  // Preserve a personal prefix as text in the slot so every stored offset and
  // selection is still measured from character zero. The visible title is external.
  const titleLength = text => /^[^\S\n]*解析[：:][^\S\n]*\n?/.exec(text)?.[0].length || 0;

  function answerNote(original, entry) {
    const edit = global.ZZQuizState?.cleanEdit(entry, original);
    return edit?.answer && !edit.explanation ? '<div class="mcq-answer-note">题库解析按原答案 ' +
      escape(global.ZZQuizState.normAnswer(original.answer)) + ' 讲解</div>' : '';
  }

  // Same text revision as quiz-highlight, including surrogate pairs.
  function revision(text) {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  function optionAt(text, at) {
    let letter = '';
    for (const m of text.matchAll(/(?:^|[。！？；\n])\s*([A-D])(?=项|正确|错误|错|对|不|符合|[：:，,])/g)) {
      if (m.index + m[0].length - 1 > at) break;
      letter = m[1];
    }
    return letter;
  }

  // Only LF placement changed: map both ends through non-LF positions. Otherwise
  // require a unique, complete quotation in the same option, never a nearest hit.
  function relocate(before, plain, start, end, quote) {
    if (before && before.replace(/\n/g, '') === plain.replace(/\n/g, '')) {
      let left = before.slice(0, start).replace(/\n/g, '').length;
      let size = before.slice(start, end).replace(/\n/g, '').length;
      let s = 0;
      while (left && s < plain.length) if (plain[s++] !== '\n') left--;
      while (plain[s] === '\n') s++;
      let e = s;
      while (size && e < plain.length) if (plain[e++] !== '\n') size--;
      return size || e <= s ? null : [s, e];
    }
    const at = plain.indexOf(quote);
    if (at < 0 || at !== plain.lastIndexOf(quote)) return null;
    if (before) {
      const source = optionAt(before, start), target = optionAt(plain, at);
      if (source && target && source !== target) return null;
      if (quote.length < 2 || /^(?:[A-D]项?)?(?:正确|错误|不符合|符合|对|错)[：:，,]?$/.test(quote)) {
        if (!source || source !== target ||
            before.slice(Math.max(0, start - 2), end + 2) !== plain.slice(Math.max(0, at - 2), at + quote.length + 2)) return null;
      }
    }
    return [at, at + quote.length];
  }

  // list is intentionally never filtered or reordered: click/delete indexes and
  // margin-note callbacks still address the original record, including unknown keys.
  function project(q, list = [], ranges = [], original = q) {
    if (!Array.isArray(list)) list = [];
    if (!Array.isArray(ranges)) ranges = [];
    const raw = q.explanation ?? q.explain ?? '';
    const { plain, boldRanges } = parse(raw);
    const rev = revision(plain);
    const sources = [original.explanation ?? original.explain, original.legacyExplanation]
      .filter(s => typeof s === 'string' && s !== raw).map(s => parse(s).plain).filter(s => s !== plain);
    const missing = [];
    function locate(m, hl) {
      const s = hl ? m.s ?? m[0] : m.start, e = hl ? m.e ?? m[1] : m.end;
      const hint = typeof m.q === 'string' ? m.q : '';
      const stamp = hl ? m.rev : m.expRev;
      const valid = Number.isInteger(s) && Number.isInteger(e) && s >= 0 && e > s;
      const matches = t => valid && e <= t.length && (hl
        ? (!hint || t.slice(s, e).slice(0, 24) === hint)
        : !!hint && t.slice(s, e) === hint);
      if (stamp === rev && matches(plain)) return [s, e];
      // A 24-unit HL prefix alone cannot identify a longer selection or a revision.
      const complete = valid && hint && hint.length === e - s;
      const before = sources.find(t => (stamp ? revision(t) === stamp : complete) && matches(t));
      if (!stamp && complete && matches(plain) &&
          (!before || (before.slice(Math.max(0, s - 3), e + 3) === plain.slice(Math.max(0, s - 3), e + 3) &&
            optionAt(before, s) === optionAt(plain, s)))) return [s, e];
      const quote = before ? before.slice(s, e) : complete ? hint : '';
      const mapped = quote && (before || (quote.length >= 3 && !/^[A-D]?(?:正确|错误)[：:]?$/.test(quote))) &&
        relocate(before, plain, s, e, quote);
      if (mapped) return mapped;
      missing.push({ quote: quote || hint, note: m.kind === 'note' ? m.note : '', before, s, e });
      return null;
    }
    const projected = list.map(m => {
      if (!m || m.deleted) return null;
      const pair = locate(m, false);
      return pair && { ...m, start: pair[0], end: pair[1], q: plain.slice(...pair) };
    });
    const highlights = [];
    for (const record of ranges) {
      if (!record) continue;
      const pair = locate(record, true);
      if (pair) highlights.push({ s: pair[0], e: pair[1], record });
    }
    return { raw, plain, boldRanges, rev, projected, highlights, missing, legacy: sources.at(-1) };
  }

  function history(view) {
    if (!view?.missing.length) return '';
    const items = view.missing.map(({ quote, note, before, s, e }) => {
      const position = Number.isSafeInteger(s) && Number.isSafeInteger(e) && s >= 0 && e > s
        ? '旧版第 ' + (s + 1) + ' 至 ' + e + ' 字' : '无法确认原文位置';
      const snippet = before ? escape(before.slice(Math.max(0, s - 18), s)) + '<mark>' +
        escape(before.slice(s, e)) + '</mark>' + escape(before.slice(e, e + 18)) :
        escape(quote || position) + '（待定位）';
      return '<div>' + snippet + (note ? ' · ' + escape(note) : '') + '</div>';
    });
    if (view.legacy && view.missing.some(m => !m.before)) items.push('<div>' + escape(view.legacy) + '</div>');
    return '<details class="mcq-exp-history" data-qz-hl-skip data-gj-ignore-offset>' +
      '<summary>旧版原句与批注（' + view.missing.length + '）</summary>' + items.join('') + '</details>';
  }

  global.ZZMcqFormat = Object.freeze({
    read, merge, politics, parse, revision, title, titleLength, answerNote, project, history
  });
})(typeof window !== 'undefined' ? window : globalThis);
