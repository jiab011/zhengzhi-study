ZZQuizPage('papers', ({ index, questions, rows, store, user, session, clear, el, content, subbarMain }) => {
  let position;
  const papers = index.length ? index : [...new Set(questions.map(q => q.paperId).filter(Boolean))]
    .map((id, i) => ({ id, title: '全真冲刺模拟卷 ' + (i + 1), raw: {} }));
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

  function actionBtn(parent, label, cls, onClick, disabled = false) {
    const b = el(parent, 'button', label, 'qz-btn ' + cls);
    b.type = 'button';
    b.disabled = disabled;
    b.onclick = onClick;
    return b;
  }

  function showReport(report, reviewWrong, reviewAll, restart) {
    const dialog = el(content, 'dialog', '', 'score-dialog qz-session');
    const box = el(dialog, 'div');
    box.innerHTML = ZZQuizEngine.reportHtml(report);
    const innerActions = box.querySelector('.qz-report-actions');
    if (innerActions) innerActions.remove();
    el(dialog, 'small', '评分规则：公基每题 0.88 分 · 行测每题 0.93 分', 'score-dialog-note');
    const actions = el(dialog, 'div', '', 'score-dialog-actions');
    if (reviewAll) actionBtn(actions, '查看全部解析', 'qz-btn-ghost', () => { dialog.close(); reviewAll(); });
    actionBtn(actions, '只看错题', 'qz-btn-primary', () => { dialog.close(); reviewWrong(); });
    actionBtn(actions, '重新模考', 'qz-btn-ghost', () => { dialog.close(); restart(); });
    actionBtn(actions, '返回试卷列表', 'qz-btn-ghost', () => { dialog.close(); open(); });
    dialog.onclose = () => dialog.remove();
    dialog.showModal();
  }

  function open() {
    clear('special');
    position = {phase:'list'};
    if (subbarMain) {
      const label = el(subbarMain, 'span', '', 'qz-subbar-label');
      el(label, 'b', papers.length + ' 套全真冲刺模拟卷');
      label.append(document.createTextNode(' · 每卷 50 题 · 公基 0.88 分 / 行测 0.93 分'));
    }
    const grid = el(content, 'div', '', 'paper-grid');
    if (!papers.length) el(grid, 'p', '套卷目录正在准备中。', 'empty');
    papers.forEach((p, idx) => {
      const listed = rows(p.raw);
      const list = (listed.length ? listed : questions.filter(q => q.paperId === p.id))
        .sort((a, b) => a.origNo - b.origNo);
      const minutes = Number(p.raw.durationMin) || 60;
      const history = store.get().sessions.filter(s => s.paperId === p.id);
      const latest = history[0], prior = draft(p);
      const bestKey = 'best:' + p.id;
      const hasBest = Object.hasOwn(store.get().ui, bestKey);
      const best = Math.max(store.get().ui[bestKey] || 0, ...history.map(s => s.score));
      const priorAnswered = prior && prior.picks ? Object.keys(prior.picks).length : 0;

      const card = el(grid, 'article', '', 'cc-paper-card');
      card.dataset.paper = p.id;
      const top = el(card, 'div', '', 'cc-paper-top');
      el(top, 'span', String(idx + 1).padStart(2, '0'), 'cc-paper-no');
      if (prior) {
        el(top, 'span', '进行中 · 已答 ' + priorAnswered + '/' + list.length, 'cc-paper-status is-draft');
      } else if (latest || hasBest) {
        el(top, 'span', '最高 ' + best + ' 分', 'cc-paper-status is-done');
      } else {
        el(top, 'span', '未考', 'cc-paper-status is-new');
      }

      el(card, 'h2', p.title, 'cc-paper-title');

      const meta = el(card, 'div', '', 'cc-paper-meta');
      el(meta, 'div', list.length + ' 题 · 建议时长 ' + minutes + ' 分钟');
      const scoreLine = el(meta, 'div', '', 'cc-paper-score-line');
      if (latest) {
        scoreLine.append(
          document.createTextNode('最高 '),
          Object.assign(document.createElement('b'), { textContent: String(best) }),
          document.createTextNode(' 分 · 最近 '),
          Object.assign(document.createElement('b'), { textContent: String(latest.score) }),
          document.createTextNode(' 分')
        );
      } else if (hasBest) {
        scoreLine.append(
          document.createTextNode('历史最高 '),
          Object.assign(document.createElement('b'), { textContent: String(best) }),
          document.createTextNode(' 分')
        );
      } else {
        scoreLine.textContent = '支持自定义倒计时 · 交卷出分与大类诊断';
      }

      const actions = el(card, 'div', '', 'cc-paper-actions');

      function start(resume) {
        clear('exam', { hideSubbar: true });
        position = {paperId:p.id,phase:'exam'};
        let answers = {};
        session(list, {
          mode: 'exam',
          title: p.title,
          paperId: p.id,
          timeLimitMs: minutes * 60000,
          backLabel: '← 返回试卷列表',
          onBack: () => open(),
          score,
          resume,
          onDraft(value) { answers = value.picks; draft(p, value); },
          addSession(result) {
            position = {paperId:p.id,phase:'submitted',sessionId:result.id};
            result.answers = list.map(q => answers[q.id] || '-').join('');
            const state = store.get();
            state.ui[bestKey] = Math.max(best, result.score);
            state.sessions = [result, ...state.sessions].slice(0, ZZQuizState.MAX_SESSIONS);
            store.save();
            draft(p, null);
          },
          onSubmit(report) {
            const reviewWrong = () => {
              const btnWrong = content.querySelector('[data-qz-act="only-wrong"]');
              if (btnWrong && btnWrong.getAttribute('aria-pressed') !== 'true') btnWrong.click();
              content.querySelector('.qz-q, .qz-empty')?.scrollIntoView({ block: 'center' });
            };
            const reviewAll = () => {
              content.querySelector('.qz-report, .qz-q')?.scrollIntoView({ block: 'start' });
            };
            showReport(report, reviewWrong, reviewAll, () => start());
          },
          onRestart: () => start()
        });
      }

      if (prior) {
        actionBtn(actions, '继续模考', 'qz-btn-primary', () => start(prior), !list.length);
        actionBtn(actions, '重考', 'qz-btn-ghost', () => start(), !list.length);
      } else {
        actionBtn(actions, '开始模考', 'qz-btn-primary', () => start(), !list.length);
      }

      if (latest) {
        actionBtn(actions, '成绩单', 'qz-btn-ghost', () => {
          const picks = new Map(list.map((q, i) => [q.id, latest.answers?.[i]]));
          const report = ZZQuizEngine.buildReport(list, q => {
            const pick = picks.get(q.id);
            return { answered: !!pick && pick !== '-', ok: pick === ZZQuizState.effective(q, store.get().mcqEdits[q.id]).answer };
          }, latest.dur, p.title);
          if (!latest.answers) {
            report.correct = latest.correct;
            report.byCat = Object.entries(latest.byCat).map(([id, v]) => ({ title: ZZQuizCats.getLabel(id), ...v }));
            report.groups = [];
          }
          Object.assign(report, latest.answers ? score(report) : { score: latest.score, maxScore: latest.maxScore });
          const openReview = (onlyWrongFlag) => {
            clear('exam', { hideSubbar: true });
            position = {paperId:p.id,phase:'review',sessionId:latest.id,onlyWrong:onlyWrongFlag};
            const bar = el(content, 'div', '', 'cc-review-bar');
            const back = el(bar, 'button', '← 返回试卷列表', 'qz-exam-back');
            back.type = 'button';
            back.onclick = () => open();
            el(bar, 'span', p.title + (onlyWrongFlag ? ' · 错题复盘' : ' · 全卷解析'), 'cc-review-title');
            const ans = Object.create(null);
            for (const q of list) {
              const c = picks.get(q.id);
              if (c && c !== '-') ans[q.id] = { c, ok: +(c === ZZQuizState.effective(q, store.get().mcqEdits[q.id]).answer) };
            }
            const targetList = onlyWrongFlag
              ? list.filter(q => (latest.answers ? ans : store.get().ans)[q.id]?.ok === 0)
              : list;
            session(targetList, { getState: () => ({ ...store.get(), ans: { ...store.get().ans, ...ans } }) });
          };
          showReport(report, () => openReview(true), () => openReview(false), () => start());
        });
      }
    });
  }
  return { label: '全真模考', open, position:() => ({...position,
    onlyWrong:position?.onlyWrong || !!content.querySelector('[data-qz-act="only-wrong"][aria-pressed="true"]')}) };
});
