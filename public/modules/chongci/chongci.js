ZZQuizPage('papers', ({ index, questions, rows, store, user, session, clear, el, btn, content }) => {
  const papers = index.length ? index : [...new Set(questions.map(q => q.paperId).filter(Boolean))]
    .map((id, i) => ({ id, title: '模拟卷 ' + (i + 1), raw: {} }));
  const draftKey = p => 'chongci:draft:' + (user?.id ?? 'guest') + ':' + p.id;
  function draft(p, value) {
    try {
      if (value === null) localStorage.removeItem(draftKey(p));
      else if (value) localStorage.setItem(draftKey(p), JSON.stringify(value));
      else return JSON.parse(localStorage.getItem(draftKey(p)));
    } catch { document.getElementById('notice').textContent = '浏览器存储不可用，无法保存续考记录。'; }
  }

  function score(report) {
    function points(field) {
      return Number(report.byCat.reduce((n, c) => n + c[field] * (c.group === 'xingce' ? 0.93 : 0.88), 0).toFixed(2));
    }
    return { score: points('correct'), maxScore: points('total') };
  }

  function showReport(report, review, restart) {
    const dialog = el(content, 'dialog', '', 'score-dialog qz-session');
    const box = el(dialog, 'div');
    box.innerHTML = ZZQuizEngine.reportHtml(report);
    box.querySelector('.qz-report-actions').remove();
    el(dialog, 'small', '公基每题 0.88 分 · 行测每题 0.93 分');
    const actions = el(dialog, 'div', '', 'tabs');
    btn(actions, '查看错题解析', () => { dialog.close(); review(); });
    btn(actions, '重新模考', () => { dialog.close(); restart(); });
    btn(actions, '关闭', () => dialog.close());
    dialog.onclose = () => dialog.remove();
    dialog.showModal();
  }

  function open() {
    clear('special');
    const grid = el(content, 'div', '', 'paper-grid');
    if (!papers.length) el(grid, 'p', '套卷目录正在准备中。');
    for (const p of papers) {
      const listed = rows(p.raw);
      const list = (listed.length ? listed : questions.filter(q => q.paperId === p.id))
        .sort((a, b) => a.origNo - b.origNo);
      const minutes = Number(p.raw.durationMin) || 60;
      const history = store.get().sessions.filter(s => s.paperId === p.id);
      const latest = history[0], prior = draft(p);
      const bestKey = 'best:' + p.id;
      const best = Math.max(store.get().ui[bestKey] || 0, ...history.map(s => s.score));
      const card = el(grid, 'article', '', 'qz-card');
      el(card, 'h2', p.title);
      el(card, 'div', list.length + ' 题 · 推荐 ' + minutes + ' 分钟');
      el(card, 'p', latest ? '最高 ' + best + ' 分 · 最近 ' + latest.score + ' 分' :
        Object.hasOwn(store.get().ui, bestKey) ? '最高 ' + best + ' 分' : '尚未交卷');
      const actions = el(card, 'div', '', 'tabs');

      function start(resume) {
        clear('special');
        let answers;
        session(list, {
          mode: 'exam', title: p.title, paperId: p.id, timeLimitMs: minutes * 60000, score, resume,
          onDraft(value) { answers = value.picks; draft(p, value); },
          addSession(result) {
            result.answers = list.map(q => answers[q.id] || '-').join('');
            const state = store.get();
            state.ui[bestKey] = Math.max(best, result.score);
            state.sessions = [result, ...state.sessions].slice(0, ZZQuizState.MAX_SESSIONS);
            store.save();
            draft(p, null);
          },
          onSubmit(report) {
            const review = () => {
              content.querySelector('[data-qz-act="only-wrong"]').click();
              content.querySelector('.qz-q, .qz-empty')?.scrollIntoView({ block: 'center' });
            };
            showReport(report, review, () => start());
          },
          onRestart: () => start()
        });
      }

      if (prior) btn(actions, '继续', () => start(prior), true);
      btn(actions, latest || prior || Object.hasOwn(store.get().ui, bestKey) ? '重考' : '开始模考', () => start(), !prior).disabled = !list.length;
      if (latest) btn(actions, '查看成绩单', () => {
        const picks = new Map(list.map((q, i) => [q.id, latest.answers?.[i]]));
        const report = ZZQuizEngine.buildReport(list, q => {
          const pick = picks.get(q.id);
          return { answered: !!pick && pick !== '-', ok: pick === q.answer };
        }, latest.dur, p.title);
        if (!latest.answers) {
          report.correct = latest.correct;
          report.byCat = Object.entries(latest.byCat).map(([id, v]) => ({ title: ZZQuizCats.getLabel(id), ...v }));
          report.groups = [];
        }
        Object.assign(report, { score: latest.score, maxScore: latest.maxScore });
        showReport(report, () => {
          clear('special');
          const ans = Object.create(null);
          for (const q of list) {
            const c = picks.get(q.id);
            if (c && c !== '-') ans[q.id] = { c, ok: +(c === q.answer) };
          }
          const wrong = list.filter(q => (latest.answers ? ans : store.get().ans)[q.id]?.ok === 0);
          session(wrong, { getState: () => ({ ...store.get(), ans: { ...store.get().ans, ...ans } }) });
        }, () => start());
      });
    }
  }
  return { label: '全真模考', open };
});
