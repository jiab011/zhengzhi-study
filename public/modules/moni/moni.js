// Shared page controller. Public entry point also used by the paper and book adapters.
(() => {
  'use strict';
  const bank = document.body.dataset.bank;
  const D = ZZQuizData, C = ZZQuizCats, E = ZZQuizEngine;
  const $ = id => document.getElementById(id);
  const content = $('content'), modes = $('modes'), filters = $('filters'), search = $('search');
  const params = new URLSearchParams(location.search);
  const store = ZZQuizState.createStore(bank, { onNotice: msg => $('notice').textContent = msg });
  const auth = ZZAuth.mountAuthUI({
    authArea: $('authArea'), modal: $('authModal'), onAuthChange: () => location.reload()
  });
  let current, questions, user, cat, sub, special, allowed;
  const pools = {}, material = mid => D.getMaterial(bank, mid) || (allowed && D.getMaterial('xingce', mid));
  const cfg = {
    moduleId: bank, getState: store.get, save: store.save,
    record(id, pick, ok, ctx) {
      const q = D.getQuestion(bank, id);
      const extra = bank === 'moni' && (!q || !!q.pool);
      const r = store.record(id, pick, ok, { ...ctx, extra });
      progress();
      return r;
    },
    restore(...args) { const r = store.restore(...args); progress(); return r; },
    getMaterial: material,
    getQuestion: id => D.getQuestion(bank, id) || (allowed && D.getQuestion('xingce', id)),
    getGroupQuestions: q => q.materialId ? Object.values(pools).flat().filter(x => x.materialId === q.materialId) : []
  };

  function progress() {
    const state = store.get();
    const done = questions.filter(q => Object.hasOwn(state.ans, D.canonical(bank, q.id))).length;
    $('progress').textContent = '已刷 ' + done + ' / ' + questions.length;
    const wrong = $('wrong');
    if (wrong) wrong.textContent = '错题本 · ' + ZZQuizState.getActiveWrongIds(state).length;
  }

  function el(parent, tag, text, cls) {
    const node = document.createElement(tag);
    node.className = cls || '';
    node.textContent = text || '';
    parent.append(node);
    return node;
  }

  function btn(parent, text, click, active = false) {
    const b = el(parent, 'button', text, 'choice');
    b.type = 'button';
    b.setAttribute('aria-pressed', active);
    b.onclick = click;
    return b;
  }

  function clear(mode) {
    current?.destroy();
    current = null;
    for (const node of [content, modes, filters]) node.replaceChildren();
    if (mode !== 'search') search.value = '';
    const url = new URL(location.href);
    url.search = mode === 'wrong' ? '?view=wrongbook' : mode === 'mix' ? '?view=brush&from=mix' : '';
    history.replaceState(null, '', url);
    btn(modes, '错题本', wrongBook, mode === 'wrong').id = 'wrong';
    const segment = el(modes, 'div', '', 'segment');
    if (bank === 'chongci') btn(segment, special.label, special.open, mode === 'special');
    btn(segment, bank === 'chongci' ? '按分类精刷' : '按分类刷', () => category(), mode === 'cat');
    if (bank !== 'chongci') btn(segment, special.label, special.open, mode === 'special' || mode === 'mix');
    progress();
  }

  function session(list, options = {}) {
    if (!list.length) return el(content, 'p', '暂无匹配题目，请换个分类或关键词。', 'empty');
    current = E.createSession(content, { ...cfg, ...options });
    current.setQuestions(list);
    return current;
  }

  function grouped(matches) {
    const mids = new Set(matches.map(q => q.materialId).filter(Boolean));
    const found = new Set(matches);
    return questions.filter(q => found.has(q) || mids.has(q.materialId));
  }

  function category(next = cat, leaf = sub) {
    clear('cat');
    const cats = bank === 'xingce' ? C.listByGroup('xingce') : C.list();
    cat = next || cats.find(c => questions.some(q => q.cat === c.id))?.id;
    sub = leaf || '';
    const tabs = el(filters, 'div', '', 'tabs');
    for (const c of cats) btn(tabs, c.title, () => category(c.id, ''), c.id === cat);
    const subs = C.listSubs(cat);
    if (subs.length) {
      const row = el(filters, 'div', '', 'tabs subs');
      btn(row, '全部', () => category(cat, ''), !sub);
      for (const s of subs) btn(row, s.title, () => category(cat, s.id), sub === s.id);
    }
    session(grouped(questions.filter(q => q.cat === cat && (!sub || q.sub === sub))));
  }

  function wrongBook() {
    clear('wrong');
    current = E.renderWrongBook(content, cfg);
  }

  function find() {
    const term = search.value.trim().toLowerCase();
    if (!term) return category();
    clear('search');
    const hits = questions.filter(q => {
      const m = q.materialId && material(q.materialId);
      return [q.stem, ...q.options, q.explain, ...q.tags, m?.title, m?.text, JSON.stringify(m?.table || '')]
        .join(' ').toLowerCase().includes(term);
    });
    el(filters, 'small', '找到 ' + hits.length + ' 道题 · 同组材料完整展示');
    const matches = grouped(hits);
    session(matches);
    if (hits.length) {
      let index = 0;
      const nav = el(filters, 'div', '', 'tabs');
      const counter = el(nav, 'small', '1 / ' + hits.length);
      function jump(delta) {
        index = (index + delta + hits.length) % hits.length;
        counter.textContent = (index + 1) + ' / ' + hits.length;
        const id = D.canonical(bank, hits[index].id);
        const target = [...content.querySelectorAll('article[data-qz-qid]')].find(a => a.dataset.qzQid === id);
        target?.scrollIntoView({ block: 'center' });
        target?.focus({ preventScroll: true });
      }
      btn(nav, '上一题', () => jump(-1));
      btn(nav, '下一题', () => jump(1));
      btn(nav, '定位本题', () => jump(0));
    }
  }

  async function load(id, manifest, index) {
    const files = new Set(D.shardEntries(manifest).map(x => x.file));
    for (const entry of index) {
      if (entry.file) files.add(entry.file);
      for (const c of entry.raw.chapters || []) if (c.file) files.add(c.file);
    }
    if (!files.size) for (const c of manifest.categories || []) files.add(c.id + '.json');
    const shards = await Promise.all([...files].map(file => D.loadShard(id, file)));
    const byFile = new Map(shards.map(s => [s.entry.file, s.ids]));
    const ids = new Set(shards.flatMap(s => s.ids));
    return { byFile, rows: [...ids].map(qid => D.getQuestion(id, qid)).filter(Boolean) };
  }

  window.ZZQuizPage = async (kind, adapter) => {
    try {
      user = (await ZZAuth.me()).user;
      auth.setUser(user);
      allowed = bank === 'moni' && (user?.isAdmin || user?.grants?.includes('xingce'));
      if (bank === 'xingce' && !user?.isAdmin && !user?.grants?.includes('xingce')) {
        content.textContent = '请登录有访问权限的账号。';
        return;
      }
      const [manifest] = await Promise.all([D.loadManifest(bank), store.hydrate(user)]);
      const index = kind ? await D.loadList(bank, kind) : [];
      const [data] = await Promise.all([load(bank, manifest, index), D.loadAliases(bank)]);
      questions = pools.main = data.rows;
      if (!questions.length) throw Error('empty');
      if (bank === 'moni') {
        const mix = store.get().mix;
        const hasExtras = ZZQuizState.getActiveWrongIds(store.get()).some(id => !D.getQuestion(bank, id));
        if (mix.include.zhengzhi || hasExtras) {
          await D.loadPool(bank, 'zhengzhi');
          pools.zhengzhi = D.allQuestions(bank).filter(q => q.pool === 'zhengzhi');
        }
        if (allowed && (mix.include.xingce || hasExtras)) {
          try {
            const extra = await D.loadManifest('xingce');
            pools.xingce = (await load('xingce', extra, await D.loadList('xingce', 'books'))).rows;
          } catch { $('notice').textContent = '行测附加题库暂不可用，已保留主库。'; }
          finally { C.reset(); C.applyManifestCategories(manifest); }
        }
      }
      const rows = item => {
        const ids = item.questionIds || item.qids || item.ids || (Array.isArray(item.questions) && item.questions) || data.byFile.get(item.file) || [];
        return ids.map(x => D.getQuestion(bank, x.id || x)).filter(Boolean);
      };
      special = adapter({ index, manifest, questions, rows, store, user, session, clear, el, btn, content, filters, grouped });
      search.disabled = false;
      search.oninput = find;
      if (params.get('view') === 'wrongbook') wrongBook();
      else if (bank === 'chongci') special.open();
      else if (bank === 'moni' && params.get('from') === 'mix') {
        clear('mix');
        const draw = ZZQuizMix.build(pools, store.get().mix.plan, store.get(), { moduleId: bank });
        el(filters, 'p', '调配组卷 · 实际 ' + draw.actualTotal + ' / 请求 ' + draw.requestedTotal + ' 题' +
          (draw.shortfalls.length ? ' · 部分分类题量不足或材料组无法拆分，可重新调配。' : ''));
        session(draw.questions, { startUnanswered: true });
      } else category();
    } catch (err) {
      console.warn('题库加载失败', err);
      content.replaceChildren();
      el(content, 'p', '题库正在准备中或网络暂不可用，请稍后重试。', 'empty');
      btn(content, '重新加载', () => location.reload());
    }
  };

  if (bank === 'moni') window.ZZQuizPage('', ({ store, user }) => ({
    label: '调配组卷',
    async open() {
      await store.flush();
      await ZZHubMix.open({ id: bank }, store.get(), user);
      const label = document.querySelector('.hub-mix input[name="xingce"]')?.parentElement;
      if (label) label.lastChild.textContent = ' 纳入行测专项题库';
      const mix = store.get().mix;
      for (const key of ['zhengzhi', 'xingce', 'prefer']) {
        const input = document.querySelector('.hub-mix input[name="' + key + '"]');
        if (input) input.checked = key === 'prefer' ? mix.onlyUnfinished : mix.include[key];
      }
      document.querySelector('.mix-pools')?.dispatchEvent(new Event('change'));
    }
  }));
})();
