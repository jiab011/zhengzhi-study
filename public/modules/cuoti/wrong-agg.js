// Shared by the desk (counts only) and the review page. Visibility always comes
// from the server module list, never from a URL, saved order or cached state.
(() => {
  'use strict';
  const S = window.ZZQuizState;
  const sources = ['zhengzhi', 'gongji', 'moni', 'chongci', 'xingce'];
  const visibleSources = ids => sources.filter(src => ids.includes(src));
  const legacy = src => src === 'zhengzhi' || src === 'gongji';
  const restricted = id => /^(?:xc-|xingce)/i.test(id);
  const repeated = w => !!w.twice || w.n >= 2;
  // Keep the synchronous desk count independent of network/manifest loading.
  const aliases = S.aliases;

  function active(stateMap, visibleIds) {
    const rows = new Map();
    const granted = visibleIds.includes('xingce');
    for (const src of visibleSources(visibleIds)) {
      const state = stateMap[src] || {};
      if (legacy(src)) {
        for (const [qid, a] of Object.entries(state.mcqs || {})) {
          if (!a || typeof a !== 'object' || a.ok || a.fixed || a.deprecated || (!granted && restricted(qid))) continue;
          const key = src + ':' + qid;
          const prior = stateMap.cuoti?.wrong?.[key];
          const t = a.t || 0;
          const w = prior && !prior.cleared ? prior : { n: 1, twice: false, cleared: false, f: t, l: t };
          rows.set(key, { src, qid, key, w, twice: repeated(w) });
        }
      } else {
        // The desk can receive raw, pre-normalization local snapshots.
        const wrong = Object.fromEntries(Object.entries(state.wrong || {}).filter(([, w]) => w && typeof w === 'object'));
        for (const { qid: id, w } of S.getActiveWrongEntries({ wrong })) {
          // A revoked user's public mixed paper may still contain private pool IDs.
          if (!granted && restricted(id)) continue;
          const qid = src === 'moni' && Object.hasOwn(aliases, id) ? aliases[id] : id;
          const key = src + ':' + qid;
          const item = rows.get(key);
          if (item) {
            item.ids.push(id);
            if (w.n > item.w.n || (repeated(w) && !item.twice)) {
              item.w = w;
              item.twice = repeated(w);
            }
          } else rows.set(key, { src, qid, key, ids: [id], w, twice: repeated(w) });
        }
      }
    }
    return [...rows.values()];
  }

  function summarize(rows, visibleIds) {
    const bySrc = Object.fromEntries(visibleSources(visibleIds).map(id => [id, 0]));
    let total = 0, twice = 0;
    for (const row of rows) {
      if (!Object.hasOwn(bySrc, row.src) || row.w.cleared) continue;
      bySrc[row.src]++;
      total++;
      if (row.twice) twice++;
    }
    return { total, twice, bySrc };
  }

  function count(stateMap, visibleIds) {
    return summarize(active(stateMap, visibleIds), visibleIds);
  }

  async function json(path) {
    const result = await fetch('/data/' + path, { credentials: 'same-origin',redirect:'error' });
    if (!result.ok) throw Error('无法读取题库');
    return result.json();
  }

  function normMcqAnswer(value) {
    return [...new Set(String(value ?? '').toUpperCase().replace(/[^A-Z]/g, ''))].sort().join('');
  }

  // Original booklet numbers are interleaved. Hints only select initial shards;
  // a missing ID is looked up in the remaining sections before giving up.
  function sectionHint(id) {
    const n = Number(id.split('-').at(-1));
    if (n <= 50 || n === 249 || n === 339) return 'falv';
    if (n <= 100) return 'makesi';
    if (n <= 150 || n === 266 || n === 317) return 'zhengzhi';
    if (n <= 250 && n !== 242 && n !== 246) return 'wenshi';
    if (n <= 310 || n >= 365) return 'shengqing';
    return n <= 340 ? 'jingji' : 'gongwen';
  }

  async function gongjiQuestions(ids, projection) {
    const manifest = await json('gongji/manifest.json');
    const { sections } = manifest;
    if (projection) projection.manifest = { schemaVersion:manifest.schemaVersion,sections };
    const hints = new Set(ids.map(sectionHint));
    const out = new Map();
    async function load(section) {
      if (!/^[a-z]+$/.test(section.id) || section.file !== section.id + '.json') throw Error('板块无效');
      const [data, overlay] = await Promise.all([
        json('gongji/' + section.file), window.ZZMcqFormat?.read('gongji', section.file)
      ]);
      if (projection && data.sectionId === section.id) {
        const {schemaVersion,sectionId,units} = data;
        projection.shards.set(sectionId,{schemaVersion,sectionId,units});
      }
      for (const q of window.ZZMcqFormat?.merge(data.mcqs, overlay) || data.mcqs) {
        out.set(q.id, q.deprecated ? null : {
          id: q.id, cat: section.id, sub: null, qType: q.qType,
          type: q.qType === '多选' ? 'multi' : 'single',
          stem: [q.stem, ...(q.statements || [])].join('\n'), statements: q.statements,
          options: q.options.map(o => o.text), answer: normMcqAnswer(q.answer),
          explain: q.explanation || '', legacyExplanation: q.legacyExplanation
        });
      }
    }
    await Promise.all(sections.filter(s => hints.has(s.id)).map(load));
    if (ids.some(id => !out.has(id))) await Promise.all(sections.filter(s => !hints.has(s.id)).map(load));
    return out;
  }

  async function aggregate(stateMap, visibleIds, onNotice = () => {}, projection) {
    const D = window.ZZQuizData;
    const rows = active(stateMap, visibleIds);
    const granted = visibleIds.includes('xingce');
    const bankOf = row => row.src === 'moni' && restricted(row.qid) ? 'xingce' : row.src;
    const banks = new Set(rows.map(bankOf));
    let politics, basics;
    await Promise.all([...banks].map(async bank => {
      const ids = rows.filter(row => bankOf(row) === bank).map(row => row.qid);
      try {
        if (bank === 'zhengzhi') {
          const [data, overlay] = await Promise.all([
            json('moni/pool-zhengzhi.json'), window.ZZMcqFormat?.read('zhengzhi', 'zhengzhi.json')
          ]);
          const questions = window.ZZMcqFormat?.merge(data.questions, overlay, true) || data.questions;
          politics = new Map(questions.map(q => [q.id, q]));
        } else if (bank === 'gongji') {
          basics = await gongjiQuestions(ids,projection);
        } else {
          if (bank === 'xingce' && !granted) throw Error('来源不可用');
          const manifest = await D.loadManifest(bank);
          const requests = D.shardEntries(manifest)
            .filter(s => bank !== 'chongci' || ids.some(id => id.startsWith(s.key + '-')))
            .map(s => D.loadShard(bank, s.key));
          if (bank === 'moni' && ids.some(id => id.startsWith('pool-'))) requests.push(D.loadPool(bank, 'zhengzhi'));
          await Promise.all(requests);
        }
      } catch {
        onNotice('部分题库暂时无法加载，请刷新重试。');
      }
    }));
    // Loading a subject-only manifest can replace the shared category dictionary.
    window.ZZQuizCats?.reset();
    const result = [];
    for (const row of rows) {
      const { src, qid } = row;
      const bank = bankOf(row);
      if (bank === 'xingce' && !granted) throw Error('来源不可用');
      let q;
      if (src === 'zhengzhi') {
        const pooled = politics?.get('pool-' + qid);
        if (pooled) {
          const tail = pooled.stem.split('\n').slice(1);
          q = { ...pooled, id: qid, statements: tail.every(line => /^[①-⑩]/.test(line)) ? tail : [] };
        }
      } else if (src === 'gongji') {
        q = basics?.get(qid);
        if (q === null) continue;
      } else q = D.getQuestion(bank, qid);
      if (!q) {
        onNotice('部分题目暂未找到，原记录已保留。');
        continue;
      }
      const material = q.materialId ? D.getMaterial(bank, q.materialId) : null;
      result.push({ ...row, original: q, q: S.effective(q, stateMap[src].mcqEdits?.[qid]), bank, cat: q.cat, sub: q.sub, material });
    }
    return result;
  }

  function guestState(src) {
    const keys = src === 'zhengzhi'
      ? ['zhengzhi_lilun_study_guest', 'zhengzhi_lilun_study_v2', 'zhengzhi_lilun_study_v1']
      : ['gongji_study_guest'];
    for (const key of keys) {
      const raw = localStorage.getItem(key);
      if (raw) return JSON.parse(raw);
    }
    return {};
  }

  async function open(visibleIds, user, onNotice = () => {}, onChange = () => {}) {
    const ids = visibleSources(visibleIds);
    const stores = {}, states = {}, pending = {};
    const api = window.ZZApi;
    async function latest(src) {
      if (!user) return guestState(src);
      const res = await api.getModuleState(src);
      if (!res.ok || !res.data?.state) throw Error('读取进度失败');
      return res.data.state;
    }
    await Promise.all([...ids, 'cuoti'].map(async src => {
      if (legacy(src)) {
        try { states[src] = await latest(src); }
        catch { onNotice('部分学习进度暂时无法读取，请刷新重试。'); }
      } else {
        stores[src] = S.createStore(src, { onNotice, hasAccess: () => ids.includes('xingce') });
        states[src] = await stores[src].hydrate(user);
      }
    }));
    const projection = {shards:new Map()};
    const rows = await aggregate(states, ids, onNotice,projection);
    const allowed = new Set(rows);

    // Serialize read-modify-write per booklet so rapid answers never overwrite
    // one another. The displayed counts and feedback update synchronously.
    function updateBooklet(src, mutate) {
      const operation = (pending[src] || Promise.resolve()).then(async () => {
        const state = await latest(src);
        mutate(state);
        if (user) {
          const res = await api.putModuleState(src, state);
          if (!res.ok) throw Error('同步失败');
        } else {
          const key = src === 'zhengzhi' ? 'zhengzhi_lilun_study_guest' : 'gongji_study_guest';
          localStorage.setItem(key, JSON.stringify(state));
        }
        states[src] = state;
      });
      pending[src] = operation.catch(() => onNotice('本次订正未能写回讲义，请刷新后再试。'));
      return operation;
    }

    function writeFixed({ src, qid }, fixed) {
      const stamp = Date.now();
      updateBooklet(src, state => {
        const answer = state.mcqs?.[qid];
        if (!answer || answer.ok) return;
        if (fixed) {
          answer.fixed = true;
          answer.fixedAt = stamp;
        } else {
          delete answer.fixed;
          delete answer.fixedAt;
        }
      });
    }

    function practice(row) {
      if (!allowed.has(row)) throw Error('来源不可用');
      const { src, qid, key, q, material } = row;
      const booklet = legacy(src);
      const store = stores[booklet ? 'cuoti' : src];
      const id = booklet ? key : qid;
      const state = store.get();
      // A first wrong answer in a booklet predates its sidecar. Seed n=1
      // before recording so the very first retry can earn the second badge.
      state.wrong[id] = row.w;
      for (const alias of row.ids || []) if (alias !== id) delete state.wrong[alias];
      function changed() {
        row.w = state.wrong[id];
        row.twice = repeated(row.w);
        if (booklet) writeFixed(row, row.w.cleared);
        onChange(row);
      }
      return {
        mode: 'practice', inWrongBook: true, startUnanswered: true, canonical: x => x,
      marks: store.marks,
        getState: store.get, save: store.save,
        originalQuestion: row.original,
        lastPick() {
          const m = states[src].mcqs?.[qid];
          return booklet ? (m?.pick || m?.picked) : state.ans[id]?.c;
        },
        getEdit: () => states[src].mcqEdits?.[qid],
        async saveEdit(draft) {
          if (booklet) {
            await updateBooklet(src, latest => {
              const current = S.commitEdit(latest, row.original, draft);
              const m = latest.mcqs?.[qid];
              if (current.answer !== row.q.answer && m && !m.ok && state.ans[id]?.c === current.answer) {
                m.fixed = true;
                m.fixedAt = Date.now();
              }
            });
            const latest = states[src];
            const current = S.effective(row.original, latest.mcqEdits[qid]);
            if (current.answer !== row.q.answer) {
              S.regrade(state, id, current.answer);
              const m = latest.mcqs?.[qid];
              state.wrong[id].cleared = !!(m?.ok || m?.fixed);
            }
          } else {
            S.commitEdit(state, row.original, draft);
          }
          row.q = S.effective(row.original, states[src].mcqEdits?.[qid]);
          row.w = state.wrong[id];
          store.save();
          onChange(row);
          await store.flush();
        },
        getQuestion: () => row.q, getMaterial: () => material,
        getGroupQuestions: () => rows.filter(r => r.bank === row.bank && material && r.material === material).map(r => r.q),
        record(_, pick, ok) {
          const extra = src === 'moni' && (!!q.pool || row.bank !== src || !!state.ans[qid]?.extra);
          const result = store.record(id, pick, ok, { inWrongBook: true, extra });
          changed();
          return result;
        },
        restore(_, snapshot) {
          const restored = store.restore(id, snapshot);
          if (restored) changed();
          return restored;
        }
      };
    }
    return {
      rows, practice,
      knowledge:{manifest:projection.manifest,gongji:id => projection.shards.get(id)},
      summary: () => summarize(rows, ids),
      flush: () => Promise.all([...Object.values(pending), ...Object.values(stores).map(s => s.flush())]),
    purge: () => Object.values(stores).forEach(s => s.purge()),
      destroy: () => Object.values(stores).forEach(s => s.destroy())
    };
  }

  window.ZZWrongAgg = { count, aggregate, open, normMcqAnswer, visibleSources };
})();
