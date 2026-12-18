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

  async function register(username, password, confirmPassword) {
    if (!isOnline()) {
      return handleOfflineAuth('register', username, password, confirmPassword);
    }
    var res = await global.ZZApi.requestJson('/api/register', {
      method: 'POST',
      body: { username: username, password: password, confirmPassword: confirmPassword },
    });
    if (!res.ok) return { ok: false, error: res.error || '注册失败，请重试' };
    return {
      ok: true,
      user: res.data.user,
      state: res.data.state || null,
      updatedAt: res.data.updatedAt || 0,
    };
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

    var currentUser = null;
    var authMode = 'login';

    function render() {
      if (!authArea) return;
      if (currentUser) {
        authArea.innerHTML =
          '<span class="user-pill" title="当前已登录账号：' + esc(currentUser.username) + '">' +
            '<span class="sync-dot" title="已自动同步到账号"></span>' +
            '<span class="user-pill-name">' + esc(currentUser.username) + '</span>' +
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
    }

    function openModal(mode) {
      setTab(mode || 'login');
      form.reset();
      modal.classList.add('show');
      setTimeout(function () { usernameInput.focus(); }, 20);
    }

    function closeModal() {
      modal.classList.remove('show');
    }

    function showError(msg) {
      errBox.textContent = msg;
      errBox.classList.add('show');
    }

    if (authArea) {
      authArea.addEventListener('click', async function (e) {
        if (e.target.closest('#btnOpenAuth')) {
          openModal('login');
          return;
        }
        if (e.target.closest('#btnLogout')) {
          await logout();
          currentUser = null;
          render();
          onAuthChange(null, null);
        }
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
      if (e.key === 'Escape' && modal.classList.contains('show')) closeModal();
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

      submitBtn.disabled = true;
      try {
        var res = authMode === 'register'
          ? await register(username, password, confirmPassword)
          : await login(username, password);
        if (!res.ok) return showError(res.error || '操作失败，请重试');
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
    logout: logout,
    mountAuthUI: mountAuthUI,
  };
})(typeof window !== 'undefined' ? window : globalThis);
