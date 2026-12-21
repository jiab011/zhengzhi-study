// Shared page controller for modules 3/4/5 (moni / chongci / xingce).
(() => {
  'use strict';
  const bank = document.body.dataset.bank;
  const D = ZZQuizData, C = ZZQuizCats, E = ZZQuizEngine;
  const $ = id => document.getElementById(id);
  const content = $('content'), modes = $('modes'), filters = $('filters');
  const subbar = $('subbar'), subbarMain = $('subbarMain');
  const search = $('search'), searchClear = $('searchClear');
  const params = new URLSearchParams(location.search);
  const store = ZZQuizState.createStore(bank, { hasAccess: () => canReadControlled, onNotice: msg => $('notice').textContent = msg });
  const auth = ZZAuth.mountAuthUI({
    authArea: $('authArea'), modal: $('authModal'), onAuthChange: invalidateAccess
  });
  let current, questions, user, cat, sub, special, allowed, canReadControlled;
  let disposed = false, accessSeq = 0, knowledge, view, committed = '', cursor = 0, checking;
  const restricted = () => bank === 'xingce' || !!allowed;
  function dispose() {
    if (disposed) return;
    disposed = true;
    accessSeq++;
    knowledge?.dispose();
    current?.destroy();
    store.destroy();
    D.reset();
    questions = [];
    current = special = null;
    allowed = false;
    search.oninput = null;
    for (const key of Object.keys(pools)) delete pools[key];
    for (const node of [content, subbarMain, modes, filters, $('progress')]) node?.replaceChildren();
    search.value = '';
    search.disabled = true;
    document.querySelector('.hub-mix')?.close();
    window.ZZShell?.draw?.setOn(false);
    window.ZZShell?.draw?.refresh();
  }

  function invalidateAccess() {
    knowledge?.dispose(true);
    ZZKnowledge.accessChanged();
    store.purge();
    dispose();
    if (bank === 'xingce') location.replace('/');
    else location.reload();
  }

  async function recheck() {
    if (disposed) return false;
    if (checking) return checking;
    const seq = ++accessSeq;
    if (restricted()) content.inert = true;
    checking = Promise.all([ZZApi.getModules(), ZZAuth.me()]).then(([modules,me]) => {
      const granted = !!(me.ok && me.user && modules.ok && modules.data.some(m => m.id === 'xingce'));
      return modules.ok && me.ok && me.user?.id === user?.id &&
        (bank !== 'moni' || granted === allowed) && (bank !== 'xingce' || granted);
    }).catch(() => false);
    const ok = await checking;
    checking = null;
    if (seq !== accessSeq || disposed) return false;
    if (!ok) {
      knowledge?.dispose(true);
      store.purge();
      dispose();
      if (bank === 'xingce') location.replace('/');
      else location.reload();
      return false;
    }
    content.inert = false;
    return true;
  }
  window.addEventListener('pagehide', e => { if (e.persisted) dispose(); });
  window.addEventListener('pageshow', e => { if (e.persisted) disposed ? location.reload() : recheck(); });

  const pools = {}, material = mid => D.getMaterial(bank, mid) || (allowed && D.getMaterial('xingce', mid));
  const cfg = {
    drawSource(item) {
      return item.pool || (allowed && /^xc-/.test(item.id) ? 'xingce' : bank);
    },
    enableExpAnnotator: bank === 'moni',
    marginScopeKey: id => 'q:' + id,
    syncMargins: () => store.getUser() && store.isCloudReady() ? store.flush() : true,
    marks: store.marks,
    moduleId: bank, getState: store.get, sourceState: store.get, save: store.save,
    onEdited() { progress(); store.flush(); },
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

  const BACK_LABELS = {
    moni: '← 返回开刷模拟题',
    chongci: '← 返回全真模考',
    xingce: '← 返回北宋行测文理'
  };

  function progress() {
    const state = store.get();
    const done = questions.filter(q => Object.hasOwn(state.ans, D.canonical(bank, q.id))).length;
    const node = $('progress');
    if (!node) return;
    node.replaceChildren(
      document.createTextNode('已刷 '),
      Object.assign(document.createElement('span'), { className: 'qz-ok', textContent: String(done) }),
      document.createTextNode(' / '),
      Object.assign(document.createElement('b'), { textContent: String(questions.length) })
    );
  }

  function el(parent, tag, text, cls) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    parent.append(node);
    return node;
  }

  function btn(parent, text, click, active = false, cls = 'choice') {
    const b = el(parent, 'button', text, cls);
    b.type = 'button';
    b.setAttribute('aria-pressed', active ? 'true' : 'false');
    b.onclick = click;
    return b;
  }

  function tabBtn(parent, title, count, click, active = false) {
    const b = el(parent, 'button', '', 'qz-tab' + (active ? ' is-active' : ''));
    b.type = 'button';
    b.setAttribute('aria-pressed', active ? 'true' : 'false');
    b.append(document.createTextNode(title));
    if (count != null) el(b, 'span', String(count), 'qz-tab-count');
    b.onclick = click;
    return b;
  }

  function subBtn(parent, title, count, click, active = false) {
    const b = el(parent, 'button', '', 'qz-sub-pill' + (active ? ' is-active' : ''));
    b.type = 'button';
    b.setAttribute('aria-pressed', active ? 'true' : 'false');
    b.append(document.createTextNode(title));
    if (count != null) el(b, 'span', String(count), 'qz-sub-pill-n');
    b.onclick = click;
    return b;
  }

  function clear(mode, opts = {}) {
    view = mode;
    if (mode !== 'search') committed = '';
    knowledge?.reset();
    current?.destroy();
    current = null;
    for (const node of [content, subbarMain, modes, filters]) {
      if (node) node.replaceChildren();
    }
    if (mode !== 'search') {
      search.value = '';
      if (searchClear) searchClear.classList.remove('show');
    }
    const url = new URL(location.href);
    url.search = mode === 'wrong' ? '?view=wrongbook' : mode === 'mix' ? '?view=brush&from=mix' : '';
    history.replaceState(history.state, '', url);

    const hideSubbar = !!opts.hideSubbar;
    if (subbar) subbar.hidden = hideSubbar;

    if (!hideSubbar && mode !== 'wrong' && mode !== 'search') {
      if (bank === 'moni') {
        const trigger = el(modes, 'button', special.label, 'qz-mix-trigger');
        trigger.type = 'button';
        trigger.onclick = special.open;
      } else if (bank === 'chongci') {
        const seg = el(modes, 'div', '', 'qz-seg');
        seg.setAttribute('role', 'group');
        seg.setAttribute('aria-label', '学习视图');
        btn(seg, special.label, special.open, mode === 'special', 'qz-seg-btn' + (mode === 'special' ? ' is-active' : ''));
        btn(seg, '按分类精刷', () => category(), mode === 'cat', 'qz-seg-btn' + (mode === 'cat' ? ' is-active' : ''));
      } else {
        const seg = el(modes, 'div', '', 'qz-seg');
        seg.setAttribute('role', 'group');
        seg.setAttribute('aria-label', '学习视图');
        btn(seg, '按分类刷', () => category(), mode === 'cat', 'qz-seg-btn' + (mode === 'cat' ? ' is-active' : ''));
        btn(seg, special.label, special.open, mode === 'special', 'qz-seg-btn' + (mode === 'special' ? ' is-active' : ''));
      }
    }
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
    const catCounts = new Map();
    const subCounts = new Map();
    for (const q of questions) {
      catCounts.set(q.cat, (catCounts.get(q.cat) || 0) + 1);
      if (q.sub) subCounts.set(q.sub, (subCounts.get(q.sub) || 0) + 1);
    }
    cat = next || cats.find(c => (catCounts.get(c.id) || 0) > 0)?.id;
    sub = leaf || '';
    const tabs = el(subbarMain, 'div', '', 'qz-tabs');
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', '题目分类');
    for (const c of cats) {
      tabBtn(tabs, c.title, catCounts.get(c.id) || 0, () => category(c.id, ''), c.id === cat);
    }
    const subs = C.listSubs(cat);
    if (subs.length) {
      const row = el(filters, 'div', '', 'qz-sub-tabs');
      subBtn(row, '全部', catCounts.get(cat) || 0, () => category(cat, ''), !sub);
      for (const s of subs) {
        const cnt = subCounts.get(s.id) || 0;
        if (cnt > 0) subBtn(row, s.title, cnt, () => category(cat, s.id), sub === s.id);
      }
    }
    session(grouped(questions.filter(q => q.cat === cat && (!sub || q.sub === sub))));
  }

  function wrongBook() {
    clear('wrong');
    const backBtn = el(subbarMain, 'button', BACK_LABELS[bank] || '← 返回', 'qz-subbar-back');
    backBtn.type = 'button';
    backBtn.onclick = () => (bank === 'chongci' ? special.open() : category());
    el(subbarMain, 'span', '错题本 · 自动收录答错题，重做答对即移出', 'qz-subbar-label');
    current = E.renderWrongBook(content, cfg);
  }

  function openMixSession() {
    clear('mix', { hideSubbar: true });
    const draw = ZZQuizMix.build(pools, store.get().mix.plan, store.get(), { moduleId: bank });
    if (!draw.questions.length) {
      const box = el(content, 'div', '', 'empty');
      el(box, 'p', '当前还没有调配好题目，请先在调配组卷中选择各分类题数。');
      const actions = el(box, 'div', '', 'qz-empty-actions');
      const back = el(actions, 'button', '← 返回分类刷题', 'qz-btn qz-btn-ghost');
      back.type = 'button';
      back.onclick = () => category();
      const mixBtn = el(actions, 'button', '调配组卷', 'qz-btn qz-btn-primary');
      mixBtn.type = 'button';
      mixBtn.onclick = () => special.open();
      return;
    }
    const note = draw.shortfalls.length
      ? ('实际抽题 ' + draw.actualTotal + ' / 请求 ' + draw.requestedTotal + ' 题 · 部分分类题量不足或材料组无法拆分，可返回重新调配。')
      : '';
    session(draw.questions, {
      mode: 'exam',
      title: '调配组卷',
      paperId: 'mix',
      timeLimitMs: 60 * 60 * 1000,
      backLabel: '← 返回分类刷题',
      onBack: () => category(),
      subtitleNote: note,
      onRestart: () => openMixSession()
    });
  }

  function findHits(raw) {
    const term = raw.trim().toLowerCase();
    return questions.filter(q => {
      const m = q.materialId && material(q.materialId);
      const effective = ZZQuizState.effective(q, store.get().mcqEdits[q.id]);
      const explanation = current?.mode === 'exam' && !current.isSubmitted() ? '' : ZZMcqFormat.parse(effective.explain).plain;
      return [q.stem, ...q.options, explanation, ...q.tags, m?.title, m?.text, JSON.stringify(m?.table || '')]
        .join(' ').toLowerCase().includes(term);
    });
  }
  function showHits(raw,id) {
    if (!raw) return bank === 'chongci' ? special.open() : category();
    committed = raw;
    const hits = findHits(raw);
    clear('search');
    const backBtn = el(subbarMain, 'button', BACK_LABELS[bank] || '← 返回', 'qz-subbar-back');
    backBtn.type = 'button';
    backBtn.onclick = () => (bank === 'chongci' ? special.open() : category());
    el(subbarMain, 'span', '找到 ' + hits.length + ' 道题 · 同组材料完整展示', 'qz-subbar-label');
    const matches = grouped(hits);
    session(matches);
    if (hits.length) {
      cursor = Math.max(0,hits.findIndex(q => q.id === id));
      const nav = el(filters, 'div', '', 'qz-search-nav');
      const counter = el(nav, 'span', (cursor+1) + ' / ' + hits.length, 'qz-search-counter');
      function jump(delta) {
        cursor = (cursor + delta + hits.length) % hits.length;
        counter.textContent = (cursor + 1) + ' / ' + hits.length;
        const id = D.canonical(bank, hits[cursor].id);
        const target = [...content.querySelectorAll('article[data-qz-qid]')].find(a => a.dataset.qzQid === id);
        target?.scrollIntoView({ block: 'center' });
        target?.focus({ preventScroll: true });
      }
      btn(nav, '上一题', () => jump(-1), false, 'qz-sub-pill');
      btn(nav, '下一题', () => jump(1), false, 'qz-sub-pill');
      btn(nav, '定位本题', () => jump(0), false, 'qz-sub-pill');
      if (id) jump(0);
    }
  }

  function connectKnowledge() {
    knowledge = ZZKnowledge.mount({
      moduleId:bank,input:search,clear:searchClear,owner:ZZKnowledge.ownerOf(user),recheck,protected:restricted,
      card:'article[data-qz-qid],article[data-paper]',
      clock:() => current?.getClockSnapshot?.(),committed:() => committed,
      suggestLocal:term => findHits(term).map(q => ({
        key:q.id,title:q.stem.slice(0,52),badge:C.getLabel(q.cat),snippet:C.labelOf(q.cat,q.sub)
      })),
      all:n => '显示全部 ' + n + ' 道题',
      commitLocal(item,term) {
        if (current?.mode === 'exam' && !current.isSubmitted()) {
          ZZKnowledge.notice('请先交卷或退出模考，再切换到搜题结果');
          return false;
        }
        showHits(term,item.key);
      },
      // These sessions own non-serializable order, corrections or protected rows.
      live:() => restricted() || ['mix','exam','search','wrong'].includes(view) ||
        !!content.querySelector('.mcq-editor,[data-qz-act="undo-clear"],.qz-mat-toggle[aria-expanded="false"]') ||
        [...content.querySelectorAll('.qz-mat-body')].some(n => n.scrollTop || n.scrollLeft),
      capture:() => ({ view,cat,sub,cursor,selection:special.position?.() }),
      label:(id,card) => card?.dataset.qzQid ? '第 ' + ([...content.querySelectorAll('article[data-qz-qid]')].indexOf(card)+1) + ' 题'
        : bank === 'chongci' ? '试卷列表' : '筛选列表',
      restore(s,id) {
        if (s.view === 'special' && bank === 'chongci') special.open();
        else category(s.cat,s.sub);
        const key = id && D.canonical(bank,id);
        return [...content.querySelectorAll('article[data-qz-qid]')].find(n => n.dataset.qzQid === key);
      }
    });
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
      const [profile, modules] = await Promise.all([ZZAuth.me(), ZZApi.getModules()]);
      if (disposed) return;
      if (!profile.ok || !modules.ok) throw Error('来源暂不可用');
      user = profile.user;
      window.ZZShell?.draw?.setUser?.(user);
      const granted = !!user && modules.data.some(m => m.id === 'xingce');
      canReadControlled = granted;
      auth.setUser(user);
      allowed = bank === 'moni' && granted;
      D.setControlledAccess(allowed || (bank === 'xingce' && granted));
      if (bank === 'xingce' && !granted) {
        store.purge(user);
        if (subbar) subbar.hidden = true;
        content.textContent = '请登录有访问权限的账号。';
        return;
      }
      const [manifest] = await Promise.all([D.loadManifest(bank), store.hydrate(user)]);
      if (disposed) return;
      const index = kind ? await D.loadList(bank, kind) : [];
      if (disposed) return;
      // Only the merged mock bank has an external aliases.json.
      const [data] = await Promise.all([load(bank, manifest, index), bank === 'moni' && D.loadAliases(bank)]);
      if (disposed) return;
      questions = pools.main = data.rows;
      if (!questions.length) throw Error('empty');
      if (bank === 'moni') {
        const mix = store.get().mix;
        const wrong = ZZQuizState.getActiveWrongIds(store.get());
        if (mix.include.zhengzhi || wrong.some(id => id.startsWith('pool-mcq-'))) {
          await D.loadPool(bank, 'zhengzhi');
          if (disposed) return;
          pools.zhengzhi = D.allQuestions(bank).filter(q => q.pool === 'zhengzhi');
        }
        if (disposed) return;
        const needsExtra = params.get('view') === 'wrongbook'
          ? wrong.some(id => /^(?:xc-|xingce)/i.test(id))
          : params.get('from') === 'mix' && mix.include.xingce;
        if (allowed && needsExtra) {
          try {
            const extra = await D.loadManifest('xingce');
            if (disposed) return;
            const books = await D.loadList('xingce', 'books');
            if (disposed) return;
            const extraData = await load('xingce', extra, books);
            if (!disposed) pools.xingce = extraData.rows;
          } catch { if (!disposed) $('notice').textContent = '行测附加题库暂不可用，已保留主库。'; }
          finally { C.reset(); C.applyManifestCategories(manifest); }
        }
      }
      if (disposed) return;
      const rows = item => {
        const ids = item.questionIds || item.qids || item.ids || (Array.isArray(item.questions) && item.questions) || data.byFile.get(item.file) || [];
        return ids.map(x => D.getQuestion(bank, x.id || x)).filter(Boolean);
      };
      special = adapter({
        index, manifest, questions, rows, store, user,
        session, clear, el, btn, tabBtn, subBtn,
        content, filters, subbarMain, modes, grouped, category
      });
      search.disabled = false;

      if (params.get('view') === 'wrongbook') wrongBook();
      else if (bank === 'chongci') special.open();
      else if (bank === 'moni' && params.get('from') === 'mix') openMixSession();
      else category();
      connectKnowledge();
    } catch (err) {
      if (disposed) return;
      console.warn('题库加载失败', err);
      if (subbar) subbar.hidden = true;
      content.replaceChildren();
      const box = el(content, 'div', '', 'empty');
      el(box, 'p', '题库正在准备中或网络暂不可用，请稍后重试。');
      const reload = el(box, 'button', '重新加载', 'qz-btn qz-btn-primary');
      reload.type = 'button';
      reload.onclick = () => location.reload();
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
