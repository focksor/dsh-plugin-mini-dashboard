# dsh-mini-dashboard 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 构建树外 DSH 插件包 `dsh-mini-dashboard`：在侧边栏「设置」上方渲染会话/token 迷你仪表盘，三套布局，配置持久化到 settings 命名空间。

**Architecture:** 纯客户端聚合——数据来自 `ctx.get('sessions').list` 快照的行级投影值；宿主半区仅注册 `mini-dashboard` 配置命名空间；浏览器半区注册进 `sidebar.footer.action` 插槽。

**Tech Stack:** TypeScript + esbuild 双入口构建、React 18（createElement）、@deepseek-ai/dsh-settings + @deepseek-ai/schemastery（宿主）、node:test + jsdom。

## Global Constraints

- Node ≥ 22.15，包管理用 pnpm。包名 `dsh-mini-dashboard`，settings 命名空间 `'mini-dashboard'`。
- 插槽注册：`sidebar.footer.action`，id `mini-dashboard`，order `10`。
- **配置字段全部扁平**（对 spec §4 嵌套 `show.*` 的安全化偏差，语义不变）：`enabled / layout / refreshMs / speedScope / includeSubSessions / cacheSplit / activeVisible / todaySessionsVisible / speedInVisible / speedOutVisible / todayInVisible / todayOutVisible / todayCacheVisible`。
- 样式全部内联 style 对象（不依赖 `ctx.styles`、不改全局主题、不碰产品 DOM 选择器）。
- 禁止 `document`/`window`/原生定时器出现在源码中；唯一例外是构建产物自动生成的 `window.__ModuleLoader__.load(...)` 包装层。
- 禁止对 sessions 快照等内部活对象做整体 `JSON.stringify`/深拷贝；只提取标量字段。
- lib/client.js 必须以 `window.__ModuleLoader__.load({` 开头、含 `return module.exports;` 结尾标记；react / react/jsx-runtime 为 external；lib/index.js 的 external 仅 `@deepseek-ai/dsh-settings`、`@deepseek-ai/schemastery`。
- 测试约定：纯 TS 模块用 `node --test --experimental-strip-types` 直测；含 JSX/依赖的客户端模块经 `.testout/` 无包装 bundle 用 jsdom 冒烟。
- 每个 Task 结束必须 commit。

---
```json
{
  "name": "dsh-mini-dashboard",
  "description": "侧边栏「设置」上方的会话/token 迷你仪表盘 DSH 插件",
  "version": "0.1.0",
  "type": "module",
  "main": "./lib/index.js",
  "exports": {
    ".": "./lib/index.js",
    "./client": "./lib/client.js",
    "./cordis.patch.yml": "./cordis.patch.yml",
    "./package.json": "./package.json"
  },
  "dsh": {
    "bundle": { "patch": "./cordis.patch.yml" },
    "client": { "platform": "web", "inject": [] }
  },
  "scripts": {
    "build": "node scripts/build.mjs && node scripts/check-build.mjs",
    "pretest": "node scripts/build.mjs",
    "test": "node --test --experimental-strip-types test/"
  },
  "dependencies": {
    "@deepseek-ai/dsh-settings": "^0.1.1-rc.2",
    "@deepseek-ai/schemastery": "^3.18.0"
  },
  "devDependencies": {
    "@types/react": "^18.3.12",
    "esbuild": "^0.25.0",
    "jsdom": "^29.1.1",
    "react": "^18.3.1",
    "react-dom": "^18.3.1",
    "typescript": "^5.7.0"
  }
}
```

- [ ] **Step 2: 写 tsconfig.json**

```json
{
  "compilerOptions": {
    "strict": true,
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "jsx": "react-jsx",
    "allowImportingTsExtensions": true,
    "noEmit": true,
    "skipLibCheck": true,
    "types": ["node"]
  },
  "include": ["src"]
}
```

同时 `.gitignore`：`node_modules/
lib/
.testout/`

- [ ] **Step 3: 写 cordis.patch.yml**

```yaml
# dsh-mini-dashboard：侧边栏「设置」上方的会话/token 迷你仪表盘。
- insert:
    - id: ui-mini-dashboard
      name: dsh-mini-dashboard
```

- [ ] **Step 4: 写 scripts/build.mjs**

```js
import { build } from 'esbuild'
import { mkdirSync } from 'node:fs'

mkdirSync('lib', { recursive: true })
mkdirSync('.testout', { recursive: true })

// 宿主半区：Node ESM，settings/schemastery 保持 external（运行时来自 profile 的 node_modules）
await build({
  entryPoints: ['src/index.ts'],
  outfile: 'lib/index.js',
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  external: ['@deepseek-ai/dsh-settings', '@deepseek-ai/schemastery'],
})

const clientCommon = {
  entryPoints: ['src/client/index.tsx'],
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: 'chrome120',
  jsx: 'automatic',
  external: ['react', 'react/jsx-runtime', 'react-dom/client'],
}

// 浏览器半区产物：ModuleLoader 包装（官方外置插件约定）
await build({
  ...clientCommon,
  outfile: 'lib/client.js',
  banner: `window.__ModuleLoader__.load({\n  id: "dsh-mini-dashboard",\n  factory: (require) => {\n    var module = { exports: {} };\n    var exports = module.exports;\n`,
  footer: `\n    return module.exports;\n  }\n});`,
})

// 无包装副本，仅供 jsdom 冒烟测试 import
await build({ ...clientCommon, outfile: '.testout/client-lib.mjs' })

console.log('build ok')
```

---

### Task 2: 配置 schema 模块（src/config.ts）

**Files:**
- Create: `src/config.ts`
- Test: `test/config.test.mjs`

**Interfaces:**
- Produces: `NS = 'mini-dashboard'`；`interface MiniDashboardConfig`（13 个扁平字段）；`CONFIG_DEFAULTS: MiniDashboardConfig`；`Config`（schemastery schema，`Config(partial)` 返回补全默认值的完整对象）。Task 4/5/7 消费。

- [ ] **Step 1: 写失败测试 test/config.test.mjs**

```js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NS, Config, CONFIG_DEFAULTS } from '../src/config.ts'

test('命名空间常量', () => { assert.equal(NS, 'mini-dashboard') })

test('空对象解析出全部默认值', () => {
  const resolved = Config({})
  for (const [k, v] of Object.entries(CONFIG_DEFAULTS)) assert.equal(resolved[k], v)
})

test('部分覆盖时其余字段取默认', () => {
  const resolved = Config({ layout: 'detail', todayInVisible: false })
  assert.equal(resolved.layout, 'detail')
  assert.equal(resolved.todayInVisible, false)
  assert.equal(resolved.refreshMs, CONFIG_DEFAULTS.refreshMs)
})

test('非法值被拒绝', () => {
  assert.throws(() => Config({ layout: 'banana' }))
  assert.throws(() => Config({ refreshMs: 300 }))
})
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm test`
Expected: FAIL — 找不到 `../src/config.ts`

- [ ] **Step 3: 写 src/config.ts**

```ts
import z from '@deepseek-ai/schemastery'

export const NS = 'mini-dashboard'

export interface MiniDashboardConfig {
  enabled: boolean
  layout: 'compact' | 'grid' | 'detail'
  refreshMs: 1000 | 2000 | 5000 | 10000 | 30000
  speedScope: 'all' | 'current'
  includeSubSessions: boolean
  cacheSplit: boolean
  activeVisible: boolean
  todaySessionsVisible: boolean
  speedInVisible: boolean
  speedOutVisible: boolean
  todayInVisible: boolean
  todayOutVisible: boolean
  todayCacheVisible: boolean
}

export const CONFIG_DEFAULTS: MiniDashboardConfig = {
  enabled: true,
  layout: 'grid',
  refreshMs: 2000,
  speedScope: 'current',
  includeSubSessions: false,
  cacheSplit: false,
  activeVisible: true,
  todaySessionsVisible: true,
  speedInVisible: true,
  speedOutVisible: true,
  todayInVisible: true,
  todayOutVisible: true,
  todayCacheVisible: true,
}
