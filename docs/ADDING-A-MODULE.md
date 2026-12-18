# 新增学科模块指南（Adding a Study Module）

本平台采用**声明式模块注册**架构：新增一个学科模块（如公共基础知识 `gongji`、申论 `shenlun`、行测 `xingce`）只需添加目录、`module.json` 和静态资源，**无需修改服务端代码，也无需修改总主页代码**。

---

## 1. 目录结构规范

假设新增模块 ID 为 `<id>`（必须匹配正则 `^[a-z][a-z0-9-]{1,31}$`，且与目录名完全一致）：

```text
public/
  modules/
    <id>/
      module.json       # 模块注册清单（服务端启动时自动扫描，不对外公开访问）
      index.html        # 模块页面骨架（建议 < 10 KB，不得内联超过 50 KB 数据）
      <id>.css          # 模块专有样式（类名加 <id>- 前缀，避免冲突）
      <id>.js           # 模块交互逻辑
      progress.js       # 纯函数进度摘要（供总主页渲染进度条）
  data/
    <id>/
      <id>.json         # 题库主数据（推荐可 diff 的格式化 JSON）
      <id>.data.js      # 可选：file:// 离线兜底脚本（window.__<ID>_DATA__=...;）
```

> `.gitignore` 已通过 `!/public/data/` 与 `!/public/data/**` 放行静态题库目录，新模块数据可直接纳入 Git 管理；请勿手工编辑由构建/拆分脚本生成的 `.data.js` 文件。

---

## 2. 编写 `module.json`

在 `public/modules/<id>/module.json` 中声明模块元信息：

```json
{
  "id": "gongji",
  "route": "/gongji",
  "title": "公共基础知识",
  "subtitle": "法律常识 · 时政要点 · 刷题笔记",
  "icon": "公",
  "order": 20,
  "enabled": true,
  "entry": "index.html",
  "data": {
    "url": "/data/gongji/gongji.json",
    "fallback": "/data/gongji/gongji.data.js",
    "global": "__GONGJI_DATA__",
    "sha256Minified": "<可选：压缩态 JSON 的 SHA-256>"
  },
  "stats": [
    { "key": "cards", "label": "知识点", "total": 120 },
    { "key": "mcqs", "label": "选择题", "total": 300 }
  ]
}
```

字段约束：
- `id`：必填，与目录名一致，`^[a-z][a-z0-9-]{1,31}$`。
- `route`：必填，固定为 `"/" + id`。
- `order`：主页卡片排序权重，越小越靠前（`zhengzhi` 为 `10`）。
- `enabled`：`true` 时由 `GET /api/modules` 返回并在总主页展示。
- `entry`：入口 HTML 文件名（通常为 `"index.html"`）。
- `stats`：总主页模块卡片上的进度条维度定义；服务端只会向前端暴露 `id/route/title/subtitle/icon/stats`，不会泄露 `data.sha256Minified` 等内部字段。

---

## 3. 编写 `progress.js`（纯函数进度摘要）

总主页会在获取用户的模块进度后，调用 `window.ZZModuleProgress['<id>'](state, moduleMeta)` 计算进度条：

```js
(function (global) {
  'use strict';

  global.ZZModuleProgress = global.ZZModuleProgress || {};
  global.ZZModuleProgress.gongji = function (state, moduleMeta) {
    var st = state && typeof state === 'object' ? state : {};
    var cardsDone = Object.values(st.cards || {}).filter(function (v) { return v && v.ok; }).length;
    var mcqsDone = Object.values(st.mcqs || {}).filter(function (v) { return v && v.ok; }).length;
    var cardsTotal = 120;
    var mcqsTotal = 300;
    return {
      done: Math.min(cardsDone, cardsTotal) + Math.min(mcqsDone, mcqsTotal),
      total: cardsTotal + mcqsTotal,
      parts: [
        { key: 'cards', label: '知识点', done: Math.min(cardsDone, cardsTotal), total: cardsTotal },
        { key: 'mcqs', label: '选择题', done: Math.min(mcqsDone, mcqsTotal), total: mcqsTotal },
      ],
    };
  };
})(typeof window !== 'undefined' ? window : globalThis);
```

要求：**纯函数、无 DOM 操作、无副作用、兼容 `state` 为 `null`/`{}`**。

---

## 4. 复用共享样式、壳层与账号系统

1. **样式复用**：在模块 HTML `<head>` 中引入共享样式，再引入模块专有样式：
   - `/assets/css/tokens.css`（暖纸手账色板与字体变量）
   - `/assets/css/shell.css`（顶栏、返回主页按钮、芯片按钮、账号区与登录弹窗）
   - `/modules/<id>/<id>.css`（所有新类名使用 `<id>-` 前缀）
2. **返回总主页入口**：在顶栏左侧保留统一返回链接：
   ```html
   <a class="topbar-back" id="hubBackLink" href="/">← 全部模块</a>
   ```
3. **统一账号客户端**：不要在模块内重复实现登录弹窗逻辑，直接引入：
   - `/assets/js/core/api.js`（`window.ZZApi`）
   - `/assets/js/core/auth.js`（`window.ZZAuth`）

---

## 5. 状态存储与 API 约定

- **在线云同步**：统一读写 `GET /api/modules/<id>/state` 与 `PUT /api/modules/<id>/state`（请求体 `{ state }`，上限 2 MB，JSON 对象格式自描述；不要写入仅面向 `zhengzhi` 的旧接口 `/api/state`）。
- **本地存储 Key**：使用模块前缀避免串键：
  - 游客态：`<id>_study_guest`
  - 登录态：`<id>_study_user_<userId>`
- **离线双击兼容（可选）**：可在 HTML 中检测 `location.protocol === 'file:'`，将样式、脚本与 `#hubBackLink` 切换为相对路径（如 `../../assets/...` 与 `../../index.html`），并从 `../../data/<id>/<id>.data.js` 读取预挂载全局变量。

---

## 6. 最小验收清单

1. 启动服务后访问 `GET /api/modules`，确认新模块出现在列表中且排序正确。
2. 打开 `/` 总主页，确认自动出现新模块卡片、徽标、副标题与进度条，点击可正常进入 `/<id>`。
3. 在 `/<id>` 中完成一条练习并刷新页面，确认进度已通过 `/api/modules/<id>/state` 持久化，返回 `/` 后卡片进度条同步更新。
4. 确认 `GET /modules/<id>/module.json` 返回 `404`（内部配置不对外暴露）。
