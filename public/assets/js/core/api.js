/**
 * Shared HTTP API client for Hub & all study modules.
 * Exposes window.ZZApi.
 */
(function (global) {
  'use strict';

  function isOnline() {
    return global.location && (global.location.protocol === 'http:' || global.location.protocol === 'https:');
  }

  function friendlyStatusError(status) {
    if (status === 400) return '请求参数有误，请检查后重试';
    if (status === 401) return '登录状态已失效，请重新登录';
    if (status === 404) return '请求的资源或模块不存在';
    if (status === 409) return '数据或账号已存在';
    if (status === 413) return '数据体积超出限制';
    if (status === 429) return '操作过于频繁，请稍后再试';
    if (status >= 500) return '服务器暂时开小差了，请稍后重试';
    return '请求失败（HTTP ' + status + '）';
  }

  async function requestJson(url, options) {
    var opts = Object.assign(
      {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
      },
      options || {}
    );

    if (opts.body && typeof opts.body === 'object' && !(opts.body instanceof FormData)) {
      opts.headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
      opts.body = JSON.stringify(opts.body);
    }

    try {
      var resp = await fetch(url, opts);
      var data = await resp.json().catch(function () { return null; });
      if (!resp.ok) {
        return {
          ok: false,
          status: resp.status,
          data: data,
          error: (data && data.error) ? data.error : friendlyStatusError(resp.status),
        };
      }
      return { ok: true, status: resp.status, data: data, error: null };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        data: null,
        error: '网络连接失败，请稍后重试',
      };
    }
  }

  async function getModules() {
    var res = await requestJson('/api/modules');
    if (!res.ok) return res;
    var list = Array.isArray(res.data)
      ? res.data
      : (res.data && Array.isArray(res.data.modules) ? res.data.modules : null);
    if (!list) {
      return { ok: false, status: res.status, data: null, error: '模块清单格式异常' };
    }
    return { ok: true, status: res.status, data: list, error: null };
  }

  // The wrong-book client mutates the returned object in place. Keep the guard
  // attached to that exact read, never to a global "last account" or the JSON.
  const lectureGuards = new WeakMap();
  async function getModuleState(moduleId) {
    const res = await requestJson('/api/modules/' + encodeURIComponent(moduleId) + '/state');
    if (moduleId === 'gongji' && res.data?.state?.contentVersion === 2) {
      const { state, ownerId, revision } = res.data;
      lectureGuards.set(state, { ownerId, revision });
    }
    return res;
  }

  async function putModuleState(moduleId, state, keepalive, extra) {
    const guard = moduleId === 'gongji' && lectureGuards.get(state);
    const res = await requestJson('/api/modules/' + encodeURIComponent(moduleId) + '/state', {
      method: 'PUT',
      keepalive: !!keepalive,
      body: { ...extra, ...guard, state },
    });
    if (guard && res.ok) guard.revision = res.data.revision;
    return res;
  }

  async function getModuleBlankOverrides(moduleId) {
    return requestJson('/api/modules/' + encodeURIComponent(moduleId) + '/blank-overrides');
  }

  async function putModuleBlankOverrides(moduleId, overrides, keepalive) {
    return requestJson('/api/modules/' + encodeURIComponent(moduleId) + '/blank-overrides', {
      method: 'PUT',
      keepalive: !!keepalive,
      body: { overrides: overrides },
    });
  }

  function putUserGrants(userId, modules) {
    return requestJson('/api/admin/users/' + encodeURIComponent(userId) + '/grants', {
      method: 'PUT',
      body: { modules: modules },
    });
  }

  function getPrefs() {
    return requestJson('/api/prefs');
  }

  function putPrefs(prefs) {
    return requestJson('/api/prefs', { method: 'PUT', body: { prefs: prefs } });
  }

  global.ZZApi = {
    getPrefs: getPrefs,
    putPrefs: putPrefs,
    putUserGrants: putUserGrants,
    isOnline: isOnline,
    requestJson: requestJson,
    getModules: getModules,
    getModuleState: getModuleState,
    putModuleState: putModuleState,
    getModuleBlankOverrides: getModuleBlankOverrides,
    putModuleBlankOverrides: putModuleBlankOverrides,
  };
})(typeof window !== 'undefined' ? window : globalThis);
