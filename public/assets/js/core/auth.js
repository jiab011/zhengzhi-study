/**
 * Shared authentication client & reusable Auth Modal controller.
 * Exposes window.ZZAuth.
 *
 * Online: uses /api/me, /api/login, /api/register, /api/logout (Cookie zz_sid, Path=/).
 * Offline (file://): shares the exact localStorage user keys with the zhengzhi module.
 */
(function (global) {
  'use strict';

  var LOCAL_USERS_KEY = 'zhengzhi_lilun_local_users_v1';
  var LOCAL_CUR_USER_KEY = 'zhengzhi_lilun_local_cur_user_v1';

  function isOnline() {
    if (global.ZZApi && typeof global.ZZApi.isOnline === 'function') {
      return global.ZZApi.isOnline();
    }
    return global.location && (global.location.protocol === 'http:' || global.location.protocol === 'https:');
  }

  function esc(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function localSimpleHash(s) {
    var h = 2166136261;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16);
  }

  function handleOfflineAuth(mode, username, password, confirmPassword) {
    var clean = String(username || '').trim();
    if (clean.length < 2 || clean.length > 24) {
      return { ok: false, error: '账号长度需在 2~24 个字符之间' };
    }
    if (!password || password.length < 6) {
      return { ok: false, error: '密码长度至少 6 位' };
    }
    var users = {};
    try { users = JSON.parse(localStorage.getItem(LOCAL_USERS_KEY) || '{}'); } catch (e) {}
    var lower = clean.toLowerCase();

    if (mode === 'register') {
      if (password !== confirmPassword) {
        return { ok: false, error: '两次输入的密码不一致' };
      }
      if (users[lower]) {
        return { ok: false, error: '该账号已被注册，请直接登录' };
      }
      var u = { id: 'local_' + lower, username: clean, pw: localSimpleHash(lower + ':' + password) };
      users[lower] = u;
      try {
        localStorage.setItem(LOCAL_USERS_KEY, JSON.stringify(users));
        localStorage.setItem(LOCAL_CUR_USER_KEY, JSON.stringify({ id: u.id, username: u.username }));
      } catch (e) {}
      return { ok: true, user: { id: u.id, username: u.username }, state: null };
    }

    var found = users[lower];
    if (!found || found.pw !== localSimpleHash(lower + ':' + password)) {
      return { ok: false, error: '账号或密码错误' };
    }
    try {
      localStorage.setItem(LOCAL_CUR_USER_KEY, JSON.stringify({ id: found.id, username: found.username }));
    } catch (e) {}
    return { ok: true, user: { id: found.id, username: found.username }, state: null };
  }

  async function me() {
    if (!isOnline()) {
      try {
        var saved = JSON.parse(localStorage.getItem(LOCAL_CUR_USER_KEY) || 'null');
        if (saved && saved.id) {
          return { ok: true, user: { id: saved.id, username: saved.username }, state: null, updatedAt: 0 };
        }
      } catch (e) {}
      return { ok: true, user: null, state: null, updatedAt: 0 };
    }

    var res = await global.ZZApi.requestJson('/api/me');
    if (!res.ok || !res.data) {
      return { ok: false, user: null, state: null, updatedAt: 0, error: res.error };
    }
    return {
      ok: true,
      user: res.data.user || null,
      state: res.data.state || null,
      updatedAt: res.data.updatedAt || 0,
    };
  }

  async function login(username, password) {
    if (!isOnline()) {
      return handleOfflineAuth('login', username, password, '');
    }
    var res = await global.ZZApi.requestJson('/api/login', {
      method: 'POST',
      body: { username: username, password: password },
    });
    if (!res.ok) return { ok: false, error: res.error || '登录失败，请重试' };
    return {
      ok: true,
      user: res.data.user,
      state: res.data.state || null,
      updatedAt: res.data.updatedAt || 0,
    };
  }

  async function registerCheck(username) {
    if (!isOnline()) {
      return { ok: true, exists: false, requiresAdmin: false };
    }
    var res = await global.ZZApi.requestJson('/api/auth/register-check', {
      method: 'POST',
      body: { username: username },
    });
    if (!res.ok || !res.data) {
      return { ok: false, exists: false, requiresAdmin: false, error: res.error || '校验失败' };
    }
    return {
      ok: true,
      exists: !!res.data.exists,
      requiresAdmin: !!res.data.requiresAdmin,
    };
  }

  async function register(username, password, confirmPassword, adminCreds) {
    if (!isOnline()) {
      return handleOfflineAuth('register', username, password, confirmPassword);
    }
    var payload = {
      username: username,
      password: password,
      confirmPassword: confirmPassword,
    };
    if (adminCreds && typeof adminCreds === 'object') {
      if (adminCreds.adminUsername) payload.adminUsername = adminCreds.adminUsername;
      if (adminCreds.adminPassword) payload.adminPassword = adminCreds.adminPassword;
    }
    var res = await global.ZZApi.requestJson('/api/register', {
      method: 'POST',
      body: payload,
    });
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        code: res.data && res.data.code ? res.data.code : null,
        error: res.error || '注册失败，请重试',
      };
    }
    return {
      ok: true,
      user: res.data.user,
      state: res.data.state || null,
      updatedAt: res.data.updatedAt || 0,
    };
  }

  async function getAdminUsers() {
    if (!isOnline()) {
      return { ok: false, error: '离线模式暂不支持查看全站账号' };
    }
    var res = await global.ZZApi.requestJson('/api/admin/users');
    if (!res.ok || !res.data) {
      return { ok: false, error: res.error || '获取账号列表失败' };
    }
    return {
      ok: true,
      controlledModules: Array.isArray(res.data.controlledModules) ? res.data.controlledModules : [],
      users: Array.isArray(res.data.users) ? res.data.users : [],
      invited: Array.isArray(res.data.invited) ? res.data.invited : [],
    };
  }

  function formatDateTime(ts) {
    if (!ts) return '—';
    var d = new Date(ts);
    if (isNaN(d.getTime())) return '—';
    function pad(n) { return n < 10 ? '0' + n : String(n); }
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function ensureAdminUsersModal() {
    var existing = document.getElementById('adminUsersModal');
    if (existing) return existing;
    var wrap = document.createElement('div');
    wrap.className = 'modal-backdrop';
    wrap.id = 'adminUsersModal';
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.setAttribute('aria-label', '账号总览');
    wrap.innerHTML =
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
        '<div class="admin-modal-foot">勾选后立即保存权限，成员刷新主页即可查看。</div>' +
      '</div>';
    document.body.appendChild(wrap);
    return wrap;
  }

  async function renderAdminUsersContent(modalEl) {
    var subEl = modalEl.querySelector('#adminUsersSub');
    var bodyEl = modalEl.querySelector('#adminUsersBody');
    var refreshBtn = modalEl.querySelector('#btnRefreshAdminUsers');
    if (refreshBtn) refreshBtn.disabled = true;
    bodyEl.innerHTML = '<div class="admin-modal-state">正在加载账号数据…</div>';

    try {
      var res = await getAdminUsers();
      if (!res.ok) {
        if (subEl) subEl.textContent = '加载失败';
        bodyEl.innerHTML = '<div class="admin-modal-state err">' + esc(res.error || '无法加载账号列表') + '</div>';
        return;
      }
      var users = res.users;
      var invited = res.invited;
      var invitedDone = invited.filter(function (i) { return i.registered; }).length;
      if (subEl) {
        subEl.textContent = '共 ' + users.length + ' 个已注册账号 · 受邀免审批已完成 ' + invitedDone + '/' + invited.length;
      }

      var invitedHtml = invited.map(function (item) {
        return (
          '<div class="admin-invited-card">' +
            '<span class="admin-invited-name">' + esc(item.username) + '</span>' +
            '<span class="admin-status-tag ' + (item.registered ? 'done' : 'pending') + '">' +
              (item.registered ? '已注册' : '待注册') +
            '</span>' +
          '</div>'
        );
      }).join('');

      var usersHtml = users.length
        ? users.map(function (u) {
            var isAdm = u.role === 'admin';
            var grants = isAdm ? '超级管理员 · 全部可见' : res.controlledModules.map(function (m) {
              return '<label><input type="checkbox" value="' + esc(m.id) + '"' +
                ((u.grants || []).includes(m.id) ? ' checked' : '') + '> ' + esc(m.title) + '</label>';
            }).join('');
            return (
              '<div class="admin-user-row">' +
                '<div class="admin-user-left">' +
                  '<span class="admin-user-name">' + esc(u.username) + '</span>' +
                  '<span class="admin-role-tag ' + (isAdm ? 'admin' : 'user') + '">' +
                    (isAdm ? '管理员' : '成员') +
                  '</span>' +
                '</div>' +
                '<span class="admin-user-time">' + esc(formatDateTime(u.createdAt)) + '</span>' +
                (grants ? '<div class="admin-grants">' + grants + '<span role="status"></span></div>' : '') +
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

      bodyEl.querySelectorAll('.admin-user-row').forEach(function (row, index) {
        var user = users[index];
        var boxes = Array.from(row.querySelectorAll('input[type="checkbox"]'));
        var notice = row.querySelector('[role="status"]');
        var timer;
        row.addEventListener('change', async function () {
          clearTimeout(timer);
          boxes.forEach(function (box) { box.disabled = true; });
          notice.textContent = '保存中…';
          try {
            var next = boxes.filter(box => box.checked).map(box => box.value);
            var result = await global.ZZApi.putUserGrants(user.id, next);
            if (!result.ok || !Array.isArray(result.data?.grants)) throw new Error(result.error || '保存失败');
            user.grants = result.data.grants;
            notice.textContent = '权限已更新';
            timer = setTimeout(function () { notice.textContent = ''; }, 2000);
          } catch (error) {
            notice.textContent = error.message;
          } finally {
            boxes.forEach(function (box) {
              box.checked = (user.grants || []).includes(box.value);
              box.disabled = false;
            });
          }
        });
      });
    } finally {
      if (refreshBtn) refreshBtn.disabled = false;
    }
  }

  async function logout() {
    if (!isOnline()) {
      try { localStorage.removeItem(LOCAL_CUR_USER_KEY); } catch (e) {}
      return { ok: true };
    }
    await global.ZZApi.requestJson('/api/logout', { method: 'POST' });
    return { ok: true };
  }

  function mountAuthUI(opts) {
    var authArea = opts.authArea;
    var modal = opts.modal;
    var onAuthChange = typeof opts.onAuthChange === 'function' ? opts.onAuthChange : function () {};

    var form = modal.querySelector('#authForm');
    var usernameInput = modal.querySelector('#authUsername');
    var passwordInput = modal.querySelector('#authPassword');
    var confirmWrap = modal.querySelector('#authConfirmWrap');
    var confirmInput = modal.querySelector('#authConfirm');
    var errBox = modal.querySelector('#authErr');
    var submitBtn = modal.querySelector('#authSubmitBtn');
    var closeBtn = modal.querySelector('#btnCloseAuth');
    var tabs = modal.querySelectorAll('[data-auth-tab]');

    // Dynamically inject username inline hint & warm-paper admin approval section
    var usernameHint = modal.querySelector('#authUsernameHint');
    if (!usernameHint && usernameInput && usernameInput.parentElement) {
      usernameHint = document.createElement('div');
      usernameHint.className = 'auth-hint';
      usernameHint.id = 'authUsernameHint';
      usernameInput.parentElement.appendChild(usernameHint);
    }

    var adminWrap = modal.querySelector('#authAdminWrap');
    if (!adminWrap && confirmWrap) {
      adminWrap = document.createElement('div');
      adminWrap.className = 'auth-admin-wrap';
      adminWrap.id = 'authAdminWrap';
      adminWrap.style.display = 'none';
      adminWrap.innerHTML =
        '<div class="auth-admin-head">' +
          '<span class="auth-admin-badge">管理员授权</span>' +
          '<span class="auth-admin-note">非受邀账号注册需管理员授权</span>' +
        '</div>' +
        '<div class="auth-field">' +
          '<label class="auth-label" for="authAdminUsername">管理员账号</label>' +
          '<input class="auth-input" id="authAdminUsername" name="adminUsername" type="text" autocomplete="off" placeholder="请输入管理员账号" />' +
        '</div>' +
        '<div class="auth-field">' +
          '<label class="auth-label" for="authAdminPassword">管理员密码</label>' +
          '<input class="auth-input" id="authAdminPassword" name="adminPassword" type="password" autocomplete="off" placeholder="请输入管理员密码" />' +
        '</div>';
      confirmWrap.insertAdjacentElement('afterend', adminWrap);
    }
    var adminUsernameInput = modal.querySelector('#authAdminUsername');
    var adminPasswordInput = modal.querySelector('#authAdminPassword');

    var currentUser = null;
    var authMode = 'login';
    var checkTimer = null;
    var checkSeq = 0;
    var lastCheckedLower = '';
    var adminRequired = false;

    function setUsernameHint(msg) {
      if (!usernameHint) return;
      usernameHint.textContent = msg || '';
      usernameHint.classList.toggle('show', !!msg);
    }

    function setAdminWrapVisible(visible, clearInputs) {
      adminRequired = !!visible;
      if (adminWrap) {
        adminWrap.style.display = adminRequired ? '' : 'none';
      }
      if (adminUsernameInput) {
        adminUsernameInput.required = adminRequired;
        if (clearInputs) adminUsernameInput.value = '';
      }
      if (adminPasswordInput) {
        adminPasswordInput.required = adminRequired;
        if (clearInputs) adminPasswordInput.value = '';
      }
    }

    function resetAdminCheckState() {
      if (checkTimer) {
        clearTimeout(checkTimer);
        checkTimer = null;
      }
      checkSeq++;
      lastCheckedLower = '';
      setUsernameHint('');
      setAdminWrapVisible(false, true);
    }

    async function runRegisterCheck(rawName, force) {
      if (authMode !== 'register' || !isOnline()) return;
      var clean = String(rawName || '').trim();
      var lower = clean.toLowerCase();
      if (clean.length < 2) {
        lastCheckedLower = '';
        setUsernameHint('');
        setAdminWrapVisible(false, false);
        return;
      }
      if (!force && lower === lastCheckedLower) return;
      lastCheckedLower = lower;
      var seq = ++checkSeq;
      var res = await registerCheck(clean);
      if (seq !== checkSeq || authMode !== 'register') return;
      if (!res.ok) return;
      if (res.exists) {
        setAdminWrapVisible(false, false);
        setUsernameHint('该账号已被注册，请直接切换到「登录」');
      } else {
        setUsernameHint('');
        setAdminWrapVisible(!!res.requiresAdmin, false);
      }
    }

    function openAdminUsersModal() {
      if (!currentUser || !currentUser.isAdmin || !isOnline()) return;
      var adminModal = ensureAdminUsersModal();
      if (!adminModal.dataset.bound) {
        adminModal.dataset.bound = '1';
        var closeAdminBtn = adminModal.querySelector('#btnCloseAdminUsers');
        var refreshAdminBtn = adminModal.querySelector('#btnRefreshAdminUsers');
        if (closeAdminBtn) {
          closeAdminBtn.addEventListener('click', function () { adminModal.classList.remove('show'); });
        }
        if (refreshAdminBtn) {
          refreshAdminBtn.addEventListener('click', function () { renderAdminUsersContent(adminModal); });
        }
        adminModal.addEventListener('mousedown', function (e) {
          if (e.target === adminModal) adminModal.classList.remove('show');
        });
      }
      adminModal.classList.add('show');
      renderAdminUsersContent(adminModal);
    }

    function render() {
      if (!authArea) return;
      if (currentUser) {
        var isAdminOnline = !!(currentUser.isAdmin && isOnline());
        authArea.innerHTML =
          '<span class="user-pill' + (isAdminOnline ? ' is-admin' : '') + '" title="当前已登录账号：' + esc(currentUser.username) + '">' +
            '<span class="sync-dot" title="已自动同步到账号"></span>' +
            '<span class="user-pill-name">' + esc(currentUser.username) + '</span>' +
            (isAdminOnline ? '<button class="admin-badge-btn" id="btnAdminUsers" type="button" title="查看全站账号与受邀状态">管理员</button>' : '') +
          '</span>' +
          '<button class="chip" id="btnLogout" type="button">退出</button>';
      } else {
        authArea.innerHTML = '<button class="btn-auth" id="btnOpenAuth" type="button">登录 / 注册</button>';
      }
    }

    function setTab(mode) {
      authMode = mode;
      errBox.classList.remove('show');
      errBox.textContent = '';
      tabs.forEach(function (btn) {
        btn.classList.toggle('active', btn.dataset.authTab === mode);
      });
      var isReg = mode === 'register';
      confirmWrap.style.display = isReg ? '' : 'none';
      confirmInput.required = isReg;
      passwordInput.autocomplete = isReg ? 'new-password' : 'current-password';
      submitBtn.textContent = isReg ? '注册并登录' : '登录';
      resetAdminCheckState();
      if (isReg && usernameInput && usernameInput.value.trim().length >= 2) {
        runRegisterCheck(usernameInput.value, true);
      }
    }

    function openModal(mode) {
      form.reset();
      setTab(mode || 'login');
      modal.classList.add('show');
      setTimeout(function () { usernameInput.focus(); }, 20);
    }

    function closeModal() {
      resetAdminCheckState();
      modal.classList.remove('show');
    }

    function showError(msg) {
      errBox.textContent = msg;
      errBox.classList.add('show');
    }

    if (authArea) {
      authArea.addEventListener('click', async function (e) {
        if (e.target.closest('#btnAdminUsers')) {
          openAdminUsersModal();
          return;
        }
        if (e.target.closest('#btnOpenAuth')) {
          openModal('login');
          return;
        }
        if (e.target.closest('#btnLogout')) {
          await logout();
          currentUser = null;
          var adminModal = document.getElementById('adminUsersModal');
          if (adminModal) adminModal.classList.remove('show');
          render();
          onAuthChange(null, null);
        }
      });
    }

    if (usernameInput) {
      usernameInput.addEventListener('input', function () {
        if (authMode !== 'register' || !isOnline()) return;
        if (checkTimer) clearTimeout(checkTimer);
        var val = usernameInput.value.trim();
        if (val.length < 2) {
          lastCheckedLower = '';
          setUsernameHint('');
          setAdminWrapVisible(false, false);
          return;
        }
        checkTimer = setTimeout(function () {
          runRegisterCheck(usernameInput.value, false);
        }, 250);
      });
      usernameInput.addEventListener('blur', function () {
        if (authMode !== 'register' || !isOnline()) return;
        if (checkTimer) {
          clearTimeout(checkTimer);
          checkTimer = null;
        }
        runRegisterCheck(usernameInput.value, false);
      });
    }

    tabs.forEach(function (btn) {
      btn.addEventListener('click', function () { setTab(btn.dataset.authTab); });
    });
    if (closeBtn) closeBtn.addEventListener('click', closeModal);
    modal.addEventListener('mousedown', function (e) {
      if (e.target === modal) closeModal();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        var adminModal = document.getElementById('adminUsersModal');
        if (adminModal && adminModal.classList.contains('show')) {
          adminModal.classList.remove('show');
          return;
        }
        if (modal.classList.contains('show')) closeModal();
      }
    });

    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      errBox.classList.remove('show');
      var username = usernameInput.value.trim();
      var password = passwordInput.value;
      var confirmPassword = confirmInput.value;

      if (!username || !password) return showError('请填写账号和密码');
      if (authMode === 'register' && password !== confirmPassword) {
        return showError('两次输入的密码不一致');
      }

      var adminCreds = null;
      if (authMode === 'register' && isOnline()) {
        var adminUsername = adminUsernameInput ? adminUsernameInput.value.trim() : '';
        var adminPassword = adminPasswordInput ? adminPasswordInput.value : '';
        if (adminRequired && (!adminUsername || !adminPassword)) {
          showError('该账号注册需由管理员审批，请输入管理员账号和密码');
          if (!adminUsername && adminUsernameInput) adminUsernameInput.focus();
          else if (adminPasswordInput) adminPasswordInput.focus();
          return;
        }
        if (adminUsername || adminPassword) {
          adminCreds = { adminUsername: adminUsername, adminPassword: adminPassword };
        }
      }

      submitBtn.disabled = true;
      try {
        var res = authMode === 'register'
          ? await register(username, password, confirmPassword, adminCreds)
          : await login(username, password);
        if (!res.ok) {
          if (authMode === 'register' && res.code === 'ADMIN_APPROVAL_REQUIRED') {
            setAdminWrapVisible(true, false);
            showError(res.error || '该账号注册需由管理员审批，请输入管理员账号和密码');
            if (adminUsernameInput && !adminUsernameInput.value.trim()) {
              adminUsernameInput.focus();
            } else if (adminPasswordInput) {
              adminPasswordInput.focus();
            }
            return;
          }
          if (authMode === 'register' && res.code === 'ADMIN_APPROVAL_FAILED') {
            setAdminWrapVisible(true, false);
            showError(res.error || '管理员账号或密码错误，无法完成注册');
            if (adminPasswordInput) {
              adminPasswordInput.focus();
              adminPasswordInput.select();
            }
            return;
          }
          return showError(res.error || '操作失败，请重试');
        }
        currentUser = res.user;
        closeModal();
        render();
        onAuthChange(res.user, res.state || null);
      } finally {
        submitBtn.disabled = false;
      }
    });

    render();

    return {
      openModal: openModal,
      closeModal: closeModal,
      render: render,
      getUser: function () { return currentUser; },
      setUser: function (u) {
        currentUser = u || null;
        render();
      },
    };
  }

  global.ZZAuth = {
    isOnline: isOnline,
    me: me,
    login: login,
    register: register,
    registerCheck: registerCheck,
    getAdminUsers: getAdminUsers,
    logout: logout,
    mountAuthUI: mountAuthUI,
  };
})(typeof window !== 'undefined' ? window : globalThis);
