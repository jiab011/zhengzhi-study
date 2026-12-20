(function (global) {
  'use strict';
  const ST = global.ZZQuizState;

  function button(q, entry) {
    const edit = ST.cleanEdit(entry, q);
    const tags = [];
    if (edit?.answer) tags.push('已改答案（原 ' + ST.normAnswer(q.answer) + '）');
    if (edit?.explanation) tags.push('已改解析');
    return '<span class="mcq-edit-actions">' +
      (tags.length ? '<small>' + tags.join(' · ') + '</small>' : '') +
      '<button type="button" data-mcq-edit aria-expanded="false">调答案/解析</button></span>';
  }

  function open(trigger, q, entry, save) {
    const card = trigger.closest('[data-gj-mcq-card], [data-mcq-card], article.qz-q, [data-edit-card]');
    const existing = card.querySelector('.mcq-editor');
    if (existing) {
      existing.remove();
      trigger.setAttribute('aria-expanded', 'false');
      return;
    }
    const effective = ST.effective(q, entry);
    const multi = ST.multiple(q);
    const original = ST.normAnswer(q.answer);
    const explanation = q.explanation || q.explain || '';
    const panel = document.createElement('form');
    panel.className = 'mcq-editor';
    panel.innerHTML = '<div><strong>调整答案</strong><span>原答案：' + original + '</span>' +
      '<button type="button" data-restore-answer>恢复原答案</button></div>' +
      '<div class="mcq-edit-choices">' + ST.optionKeys(q).map(key =>
        '<label><input type="' + (multi ? 'checkbox' : 'radio') + '" name="choice" value="' + key + '"><span>' + key + '</span></label>'
      ).join('') + '<output></output></div>' +
      '<div><strong>编辑解析</strong><button type="button" data-restore-explanation>恢复原解析</button></div>' +
      '<textarea aria-label="编辑解析" rows="3" maxlength="4000" placeholder="支持 **加粗** 和换行"></textarea>' +
      '<div><button type="submit">保存</button><button type="button" data-cancel>取消</button>' +
      '<button type="button" data-restore-all>全部恢复默认</button><span role="alert"></span></div>';
    const find = selector => panel.querySelector(selector);
    const choices = [...panel.querySelectorAll('input')];
    const text = find('textarea');
    const pick = answer => choices.forEach(input => { input.checked = answer.includes(input.value); });
    const answer = () => choices.filter(input => input.checked).map(input => input.value).sort().join('');
    function refresh() {
      const value = answer();
      find('output').textContent = value ? '当前 ' + value : '至少选择一项';
      find('[type=submit]').disabled = !value;
      find('[data-restore-answer]').disabled = value === original;
      find('[data-restore-explanation]').disabled = text.value === explanation;
      find('[data-restore-all]').hidden = !entry && value === original && text.value === explanation;
      text.style.height = 'auto';
      text.style.height = Math.min(text.scrollHeight + 4, 320) + 'px';
    }
    function close() {
      panel.remove();
      trigger.setAttribute('aria-expanded', 'false');
      trigger.focus({ preventScroll: true });
    }
    async function persist(draft) {
      if (panel.inert) return;
      panel.inert = true;
      try {
        await save(draft);
        close();
      } catch (err) {
        panel.inert = false;
        find('[role=alert]').textContent = err.message || '未保存，请重试';
      }
    }
    panel.oninput = refresh;
    panel.onsubmit = event => {
      event.preventDefault();
      if (answer()) persist({ answer: answer(), explanation: text.value });
    };
    find('[data-restore-answer]').onclick = () => { pick(original); refresh(); };
    find('[data-restore-explanation]').onclick = () => { text.value = explanation; refresh(); };
    find('[data-restore-all]').onclick = () => persist(null);
    find('[data-cancel]').onclick = close;
    pick(ST.normAnswer(effective.answer));
    text.value = effective.explanation || effective.explain || '';
    trigger.setAttribute('aria-expanded', 'true');
    // Keep the form out of the compact flex group that owns the action buttons.
    const footer = trigger.closest('.gj-mcq-foot, .mcq-foot, .qz-q-foot');
    if (footer) footer.after(panel);
    else card.append(panel);
    refresh();
  }

  global.ZZMcqEditor = { button, open };
})(window);
