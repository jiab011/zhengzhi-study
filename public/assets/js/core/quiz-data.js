/**
 * 共享刷题核心 · 数据层（manifest / 分片懒加载 / 别名归一 / 可选题池 / 一材料多问组装）
 * 依赖：window.ZZQuizCats（可选，用于把 manifest.categories 写入字典）。
 * 挂载到 window.ZZQuizData。
 *
 * 分片 JSON 形态（docs/EXPANSION-PLAN.md §3.2）：
 *   { "questions": [ … ], "materials": [ … ] }   （也接受裸数组 = questions）
 * manifest 形态尽量宽容：
 *   shards[] / sections[] / categories[].file / files{} / file（单文件）/ pools[] / aliases
 */
(function (global) {
  'use strict';

  var store = Object.create(null);      // moduleId -> { manifest, manifestP, shards, lists, pools, aliases, aliasesP, byId, matById }
  var inflight = Object.create(null);   // url -> Promise

  var access = null;
  function setControlledAccess(granted) {
    if (!granted) return reset('xingce');
    if (!access) access = new AbortController();
  }

  function isObj(v) {
    return !!v && typeof v === 'object' && !Array.isArray(v);
  }

  function str(v) {
    return typeof v === 'string' ? v.trim() : '';
  }

  function baseUrl(moduleId) {
    return '/data/' + encodeURIComponent(moduleId) + '/';
  }

  function fetchJson(url) {
    if (inflight[url]) return inflight[url];
    if (typeof global.fetch !== 'function') {
      return Promise.reject(new Error('当前环境不支持 fetch（需通过 HTTP 访问）'));
    }
    const guarded = url.startsWith('/data/xingce/') && global.ZZMcqFormat;
    if (guarded && !access) return Promise.reject(new Error('来源不可用'));
    var p = global.fetch(url, { credentials: 'same-origin', redirect: 'error', signal: guarded ? access.signal : undefined })
      .then(function (r) {
        if (!r.ok) {
          var err = new Error('加载失败（HTTP ' + r.status + '）：' + url);
          err.status = r.status;
          throw err;
        }
        return r.json();
      })
      .then(function (data) {
        if (inflight[url] === p) delete inflight[url];
        return data;
      }, function (err) {
        if (inflight[url] === p) delete inflight[url];
        throw err;
      });
    inflight[url] = p;
    return p;
  }

  function fetchJsonOptional(url) {
    return fetchJson(url).catch(function (err) {
      if (err && err.status === 404) return null;
      throw err;
    });
  }

  function slot(moduleId) {
    var id = str(moduleId);
    if (!store[id]) {
      store[id] = {
        manifest: null, manifestP: null,
        shards: Object.create(null), lists: Object.create(null), pools: Object.create(null),
        aliases: null, aliasesP: null,
        byId: Object.create(null), matById: Object.create(null)
      };
    }
    return store[id];
  }

  // ---------- 归一化 ----------

  function normalizeMaterial(raw, moduleId) {
    if (!isObj(raw)) return null;
    var id = str(raw.id);
    if (!id) return null;
    var images = Array.isArray(raw.images) ? raw.images.map(function (im) {
      if (typeof im === 'string') im = { src: im };
      if (!isObj(im)) return null;
      var src = resolveImage(moduleId, im.src);
      return src ? {
        src: src,
        w: typeof im.w === 'number' ? im.w : null,
        h: typeof im.h === 'number' ? im.h : null,
        alt: str(im.alt)
      } : null;
    }).filter(Boolean) : [];
    var table = isObj(raw.table) ? raw.table : null;
    if (table) {
      table = {
        headers: Array.isArray(table.headers) ? table.headers.map(function (h) { return h == null ? '' : String(h); }) : null,
        rows: Array.isArray(table.rows) ? table.rows.map(function (row) {
          return Array.isArray(row) ? row.map(function (c) { return c == null ? '' : String(c); }) : [];
        }) : [],
        note: str(table.note)
      };
    }
    return {
      id: id,
      type: str(raw.type) || (table ? 'table' : (images.length ? 'image' : 'text')),
      title: str(raw.title) || str(raw.table && raw.table.caption),
      text: typeof raw.text === 'string' ? raw.text : (Array.isArray(raw.paragraphs) ? raw.paragraphs.join('\n') : ''),
      table: table,
      svg: typeof raw.svg === 'string' ? raw.svg : '',
      images: images
    };
  }

  function normalizeQuestion(raw, moduleId, pool) {
    if (!isObj(raw)) return null;
    var id = str(raw.id);
    if (!id) return null;
    var options = Array.isArray(raw.options)
      ? raw.options.map(function (o) { return o == null ? '' : String(o); })
      : [];
    var images = Array.isArray(raw.images) ? raw.images.map(function (im) {
      if (typeof im === 'string') im = { src: im };
      if (!isObj(im)) return null;
      var src = resolveImage(moduleId, im.src);
      return src ? { src: src, w: typeof im.w === 'number' ? im.w : null, h: typeof im.h === 'number' ? im.h : null, alt: str(im.alt) } : null;
    }).filter(Boolean) : [];
    var optionImages = Array.isArray(raw.optionImages) ? raw.optionImages.map(function (im) {
      if (!im) return null;
      if (typeof im === 'string') im = { src: im };
      if (!isObj(im)) return null;
      var src = resolveImage(moduleId, im.src);
      return src ? { src: src, w: typeof im.w === 'number' ? im.w : null, h: typeof im.h === 'number' ? im.h : null, alt: str(im.alt) } : null;
    }) : null;
    if (optionImages && !optionImages.some(Boolean)) optionImages = null;
    return {
      id: id,
      book: str(raw.book) || str(raw.bookId),
      chapterId: str(raw.chapterId),
      chapterTitle: str(raw.chapterTitle),
      bookOrder: Number(raw.bookOrder) || 0,
      paperId: str(raw.paperId),
      origNo: Number(raw.origNo) || 0,
      bank: str(raw.bank) || str(pool) || moduleId,
      pool: str(pool),
      cat: str(raw.cat),
      sub: str(raw.sub) || null,
      type: str(raw.type) || 'single',
      stem: typeof raw.stem === 'string' ? raw.stem : '',
      options: options,
      optionImages: optionImages,
      answer: str(raw.answer).toUpperCase(),
      explain: typeof raw.explain === 'string' ? raw.explain : str(raw.explanation),
      explainSrc: str(raw.explainSrc),
      materialId: str(raw.materialId) || null,
      tags: Array.isArray(raw.tags) ? raw.tags.map(str).filter(Boolean) : [],
      images: images,
      svg: typeof raw.svg === 'string' ? raw.svg : '',
      explainImages: Array.isArray(raw.explainImages) ? raw.explainImages.map(function (im) {
        if (typeof im === 'string') im = { src: im };
        if (!isObj(im)) return null;
        var src = resolveImage(moduleId, im.src);
        return src ? { src: src, w: typeof im.w === 'number' ? im.w : null, h: typeof im.h === 'number' ? im.h : null, alt: str(im.alt) } : null;
      }).filter(Boolean) : []
      // src（试卷/机构溯源）故意不保留：任何界面都不得展示来源。
    };
  }

  /** 只允许站内相对路径与 http(s)；其余（javascript: / data: 等）一律丢弃。 */
  function resolveImage(moduleId, src) {
    var s = str(src);
    if (!s) return '';
    if (/^https?:\/\//i.test(s)) return s;
    if (/^\/\//.test(s)) return '';
    if (s.charAt(0) === '/') return s;
    if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return '';
    return baseUrl(moduleId) + s.replace(/^\.?\//, '');
  }

  function absorb(st, data, moduleId, pool, overlay) {
    var questions = [];
    var materials = [];
    if (Array.isArray(data)) questions = data;
    else if (isObj(data)) {
      if (Array.isArray(data.questions)) questions = data.questions;
      if (Array.isArray(data.materials)) materials = data.materials;
    }
    var added = 0;
    materials.forEach(function (m) {
      var nm = normalizeMaterial(m, moduleId);
      if (nm && !st.matById[nm.id]) st.matById[nm.id] = nm;
    });
    if (overlay) questions = global.ZZMcqFormat.merge(questions, overlay, pool === 'zhengzhi');
    questions.forEach(function (q) {
      var nq = normalizeQuestion(q, moduleId, pool);
      if (!nq) return;
      if (typeof q.legacyExplanation === 'string') nq.legacyExplanation = q.legacyExplanation;
      // 先到先得：主库先于题池加载，重复 ID 以主库为准
      if (st.byId[nq.id]) return;
      st.byId[nq.id] = nq;
      added++;
    });
    return added;
  }

  // ---------- manifest ----------

  function loadManifest(moduleId) {
    var st = slot(moduleId);
    if (st.manifest) return Promise.resolve(st.manifest);
    if (st.manifestP) return st.manifestP;
    st.manifestP = fetchJson(baseUrl(moduleId) + 'manifest.json').then(function (m) {
      if (st !== store[moduleId]) throw new Error('来源已切换');
      if (!isObj(m)) throw new Error('manifest.json 格式异常');
      st.manifest = m;
      st.manifestP = null;
      if (global.ZZQuizCats && typeof global.ZZQuizCats.applyManifestCategories === 'function' && Array.isArray(m.categories)) {
        global.ZZQuizCats.applyManifestCategories(m);
      }
      if (isObj(m.aliases)) st.aliases = mergeAliases(st.aliases, m.aliases);
      return m;
    }, function (err) {
      st.manifestP = null;
      throw err;
    });
    return st.manifestP;
  }

  function getManifest(moduleId) {
    return slot(moduleId).manifest;
  }

  /** 归一化分片清单：[{ key, title, file, count, materials }] */
  function shardEntries(manifest) {
    var out = [];
    var seen = Object.create(null);
    function push(key, title, file, count, materials) {
      key = str(key);
      file = str(file);
      if (!key || !file || seen[key]) return;
      seen[key] = true;
      out.push({
        key: key,
        title: str(title) || key,
        file: file,
        count: typeof count === 'number' ? count : null,
        materials: typeof materials === 'number' ? materials : null
      });
    }
    if (!isObj(manifest)) return out;
    [manifest.shards, manifest.sections].forEach(function (list) {
      if (!Array.isArray(list)) return;
      list.forEach(function (e) {
        if (!isObj(e)) return;
        var count = e.count != null ? e.count : (isObj(e.stats) ? e.stats.questions : null);
        push(e.id || e.key, e.title, e.file, count, e.materials);
      });
    });
    if (Array.isArray(manifest.categories)) {
      manifest.categories.forEach(function (c) {
        if (isObj(c) && c.file) push(c.id, c.title, c.file, c.count, c.materials);
      });
    }
    if (isObj(manifest.files)) {
      Object.keys(manifest.files).forEach(function (k) { push(k, k, manifest.files[k], null, null); });
    }
    if (!out.length && str(manifest.file)) push('__all__', '全部题目', manifest.file, manifest.count, null);
    return out;
  }

  function resolveShard(moduleId, key) {
    var st = slot(moduleId);
    var entries = shardEntries(st.manifest);
    var k = str(key);
    for (var i = 0; i < entries.length; i++) {
      if (entries[i].key === k || entries[i].file === k) return entries[i];
    }
    if (entries.length === 1 && (k === '' || k === '*')) return entries[0];
    // 允许直接给出文件名（如 'falv.json' / 'papers/P01.json'）
    if (/\.json$/i.test(k)) return { key: k, title: k, file: k, count: null, materials: null };
    return null;
  }

  /** 懒加载一个分片（大类 / 套卷 / 章节），结果按题目 ID 记入内存索引。 */
  function loadShard(moduleId, key) {
    var st = slot(moduleId);
    var ready = st.manifest ? Promise.resolve() : loadManifest(moduleId);
    return ready.then(function () {
      var entry = resolveShard(moduleId, key);
      if (!entry) return Promise.reject(new Error('未找到分片：' + key));
      if (st.shards[entry.key]) return st.shards[entry.key].promise;
      var p = Promise.all([
        fetchJson(baseUrl(moduleId) + entry.file),
        global.ZZMcqFormat?.read(moduleId, entry.file, moduleId === 'xingce' ? access?.signal : undefined)
      ]).then(function ([data, overlay]) {
        if (st !== store[moduleId]) throw new Error('来源已切换');
        var added = absorb(st, data, moduleId, null, overlay);
        st.shards[entry.key] = { promise: p, entry: entry, loaded: true, added: added };
        var rows = Array.isArray(data) ? data : data.questions || [];
        return { entry: entry, added: added, ids: rows.map(function (q) { return q && q.id; }).filter(Boolean) };
      }, function (err) {
        delete st.shards[entry.key];
        throw err;
      });
      st.shards[entry.key] = { promise: p, entry: entry, loaded: false, added: 0 };
      return p;
    });
  }

  /** 清单里声明的热插拔列表（papers / books）：读 <kind>/index.json 或 manifest[kind]。 */
  function loadList(moduleId, kind) {
    var st = slot(moduleId);
    var k = str(kind);
    if (st.lists[k]) return st.lists[k];
    var ready = st.manifest ? Promise.resolve() : loadManifest(moduleId);
    var p = ready.then(function () {
      var m = st.manifest || {};
      var inline = Array.isArray(m[k]) ? m[k] : null;
      var indexFile = str(m[k + 'Index']) || (inline ? '' : k + '/index.json');
      if (inline) return inline;
      if (!indexFile) return [];
      return fetchJsonOptional(baseUrl(moduleId) + indexFile).then(function (data) {
        if (!data) return [];
        return Array.isArray(data) ? data : (Array.isArray(data.items) ? data.items : (Array.isArray(data[k]) ? data[k] : []));
      });
    }).then(function (items) {
      var out = items.filter(isObj).map(function (it, i) {
        return {
          id: str(it.id) || str(it.key) || String(i + 1),
          title: str(it.title) || str(it.name) || str(it.id),
          file: str(it.file),
          count: typeof it.count === 'number' ? it.count : (isObj(it.stats) ? it.stats.questions : null),
          raw: it
        };
      });
      st.lists[k] = Promise.resolve(out);
      return out;
    }, function (err) {
      delete st.lists[k];
      throw err;
    });
    st.lists[k] = p;
    return p;
  }

  // ---------- 可选题池 ----------

  function manifestPools(moduleId) {
    var m = slot(moduleId).manifest;
    if (!isObj(m)) return [];
    if (isObj(m.pools)) return Object.keys(m.pools).map(function (id) { return Object.assign({ id: id }, m.pools[id]); });
    if (!Array.isArray(m.pools)) return [];
    return m.pools.filter(isObj).map(function (p) {
      return { id: str(p.id), title: str(p.title) || str(p.id), file: str(p.file), count: typeof p.count === 'number' ? p.count : null };
    }).filter(function (p) { return p.id && p.file; });
  }

  /**
   * 加载可选题池（如 'zhengzhi' → /data/moni/pool-zhengzhi.json，或 manifest.pools 声明的 id）。
   * 不存在（404）时返回 null，不抛错。
   */
  function loadPool(moduleId, name) {
    var st = slot(moduleId);
    var n = str(name);
    if (!n) return Promise.resolve(null);
    if (st.pools[n]) return st.pools[n];
    var ready = st.manifest ? Promise.resolve() : loadManifest(moduleId).catch(function () { return null; });
    var p = ready.then(function () {
      var declared = manifestPools(moduleId).filter(function (x) { return x.id === n; })[0];
      var url = declared ? baseUrl(moduleId) + declared.file : baseUrl(moduleId) + 'pool-' + n + '.json';
      return Promise.all([
        fetchJsonOptional(url),
        n === 'zhengzhi' && global.ZZMcqFormat?.read('zhengzhi', 'zhengzhi.json')
      ]).then(function ([data, overlay]) {
        if (!data || st !== store[moduleId]) return null;
        var added = absorb(st, data, moduleId, n, overlay);
        return { pool: n, url: url, added: added };
      });
    }).catch(function () {
      return null;
    });
    st.pools[n] = p;
    return p;
  }

  /** 直接按 URL 加载一个题池（用于已授权用户的 /data/xingce/*.json 等）。 */
  function loadPoolUrl(url, opts) {
    var u = str(url);
    var o = opts || {};
    var key = 'url:' + u;
    var st = slot(o.moduleId || '__url__');
    if (st.pools[key]) return st.pools[key];
    var p = fetchJsonOptional(u).then(function (data) {
      if (!data) return null;
      var added = absorb(st, data, o.moduleId || '', o.pool || key);
      return { pool: o.pool || key, url: u, added: added };
    }).catch(function () { return null; });
    st.pools[key] = p;
    return p;
  }

  // ---------- 别名（重复题归并） ----------

  function mergeAliases(base, add) {
    var out = Object.assign(Object.create(null), base || {});
    if (!isObj(add)) return out;
    if (isObj(add.aliases)) add = add.aliases;
    Object.keys(add).forEach(function (k) {
      var v = str(add[k]);
      if (v && v !== k) out[k] = v;
    });
    return out;
  }

  function loadAliases(moduleId) {
    var st = slot(moduleId);
    if (st.aliasesP) return st.aliasesP;
    var ready = st.manifest ? Promise.resolve() : loadManifest(moduleId);
    st.aliasesP = ready.then(function () {
      return fetchJsonOptional(baseUrl(moduleId) + 'aliases.json');
    }).then(function (data) {
      if (data) st.aliases = mergeAliases(st.aliases, data);
      st.aliasesP = null;
      return st.aliases || {};
    }, function () {
      st.aliasesP = null;
      return st.aliases || {};
    });
    return st.aliasesP;
  }

  /** 历史/重复题 ID → 主 ID（循环保护）。 */
  function canonical(moduleId, qid) {
    var st = slot(moduleId);
    var map = st.aliases;
    var id = str(qid);
    if (!map || !id || !Object.prototype.hasOwnProperty.call(map, id)) return id;
    var seen = Object.create(null);
    var cur = id;
    while (Object.prototype.hasOwnProperty.call(map, cur) && !seen[cur]) {
      seen[cur] = true;
      cur = map[cur];
    }
    return cur;
  }

  // ---------- 查询 ----------

  /** 按主 ID 取题；传入历史 / 重复题 ID 时自动归一。 */
  function getQuestion(moduleId, qid) {
    var byId = slot(moduleId).byId;
    var id = str(qid);
    if (byId[id]) return byId[id];
    var cid = canonical(moduleId, id);
    return (cid !== id && byId[cid]) || null;
  }

  function getMaterial(moduleId, materialId) {
    var m = slot(moduleId).matById[str(materialId)];
    return m || null;
  }

  function allQuestions(moduleId) {
    var byId = slot(moduleId).byId;
    return Object.keys(byId).map(function (k) { return byId[k]; });
  }

  function loadedShards(moduleId) {
    var st = slot(moduleId);
    return Object.keys(st.shards).filter(function (k) { return st.shards[k].loaded; });
  }

  /**
   * 「一材料多问」组装：把引用同一 materialId 的题按原题序归组、连续排列，绝不拆散材料组。
   * 返回组列表：[{ key, materialId, material, questions }]；无材料题各自成组（materialId 为 null）。
   * @param {Array} questions 任意顺序的题目列表（输入顺序即「原题序」）
   * @param {function(string):(object|null)} [getMat] 材料查询（缺省用 moduleId 对应的内存索引）
   */
  function groupByMaterial(questions, getMat, moduleId) {
    var list = Array.isArray(questions) ? questions.filter(Boolean) : [];
    var lookup = typeof getMat === 'function'
      ? getMat
      : function (mid) { return moduleId ? getMaterial(moduleId, mid) : null; };

    var byMat = Object.create(null);
    list.forEach(function (q) {
      var mid = q.materialId || null;
      if (!mid) return;
      if (!byMat[mid]) byMat[mid] = [];
      byMat[mid].push(q);
    });

    var out = [];
    var emitted = Object.create(null);
    list.forEach(function (q) {
      var mid = q.materialId || null;
      if (!mid) {
        out.push({ key: q.id, materialId: null, material: null, questions: [q] });
        return;
      }
      if (emitted[mid]) return;
      emitted[mid] = true;
      out.push({
        key: mid,
        materialId: mid,
        material: lookup(mid) || null,
        questions: byMat[mid].slice()
      });
    });
    return out;
  }

  function flattenGroups(groups) {
    var out = [];
    (groups || []).forEach(function (g) {
      (g.questions || []).forEach(function (q) { out.push(q); });
    });
    return out;
  }

  /** 把组列表拆成「材料组」与「独立题」，供渲染与抽题使用。 */
  function splitGroups(groups) {
    var mat = [];
    var solo = [];
    (groups || []).forEach(function (g) {
      if (g.materialId && g.questions.length) mat.push(g);
      else g.questions.forEach(function (q) { solo.push(q); });
    });
    return { materialGroups: mat, singles: solo };
  }

  /** 测试/切换模块时清空缓存。 */
  function reset(moduleId) {
    if (!moduleId || moduleId === 'xingce') {
      access?.abort();
      access = null;
      for (const url of Object.keys(inflight)) if (url.startsWith('/data/xingce/')) delete inflight[url];
    }
    if (moduleId) delete store[str(moduleId)];
    else store = Object.create(null);
  }

  global.ZZQuizData = {
    setControlledAccess,
    loadManifest: loadManifest,
    getManifest: getManifest,
    shardEntries: shardEntries,
    loadShard: loadShard,
    loadList: loadList,
    manifestPools: manifestPools,
    loadPool: loadPool,
    loadPoolUrl: loadPoolUrl,
    loadAliases: loadAliases,
    canonical: canonical,
    getQuestion: getQuestion,
    getMaterial: getMaterial,
    allQuestions: allQuestions,
    loadedShards: loadedShards,
    groupByMaterial: groupByMaterial,
    flattenGroups: flattenGroups,
    splitGroups: splitGroups,
    resolveImage: resolveImage,
    reset: reset
  };
})(typeof window !== 'undefined' ? window : globalThis);
