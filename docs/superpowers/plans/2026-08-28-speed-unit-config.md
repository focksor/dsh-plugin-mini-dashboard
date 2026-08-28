# 速度单位可配置（num/s → num+unit/s，默认 t） Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 速度指标显示从 `num/s` 改为 `num+unit/s`；新增可配置项 `speedUnit`（默认 `'t'`，允许为空回退 `num/s`），⚙ 弹层与设置页各加一行输入框。

**Architecture:** `speedUnit` 作为扁平配置字段走既有 settings 流（zod schema + defaults 合并，旧落盘配置自动获得默认值）；`formatRate()` 增加可选 `unit` 参数做纯函数拼接，布局层从 `cfg` 传入；新 `TextRow` 组件复用既有行样式与 `setConfig` 写通道。

**Tech Stack:** TypeScript + React 18（esbuild 打包）、@deepseek-ai/schemastery（z 风格 schema）、node:test（`--experimental-strip-types` 直跑 src、`.testout/*.mjs` 跑打包产物）。

**Spec:** `docs/superpowers/specs/2026-08-28-speed-unit-config-design.md`

## Global Constraints

- 速度数字部分格式不变：`0 → "0"`、`≥100` 取整、`<100` 保留 1 位小数；只改后缀。
- 空单位语义：空串 / 纯空白 / 非字符串 → 回退 `num/s` 旧行为。
- speedIn 与 speedOut **共用**一个 `speedUnit` 字段，不拆分。
- 配置字段全部扁平；写路径 `setConfig(field, value)` 只接受顶层标量/整体数组。
- zh 是词表键集唯一真源，en 键集必须与 zh 完全一致（`test/locales.test.mjs` 守护），且值非空字符串。
- 单文件测试：`node --test --experimental-strip-types test/<file>.mjs`；导入 `.testout/*.mjs` 的测试（layouts/gear-popover/float/settings-page）需先 `node scripts/build.mjs`。
- 全量验证 = `pnpm exec tsc --noEmit`（CI 同款）+ `pnpm test`（pretest 先构建）+ `pnpm build`。
- 提交信息：`feat:` / `docs:` / `test:` 前缀 + 中文一句话。

---

### Task 1: formatRate 单位后缀参数

**Files:**
- Modify: `src/core/format.ts:9-14`
- Test: `test/stats.test.mjs:182-189`

**Interfaces:**
- Consumes: 现有 `formatRate(perSec: number): string`（唯一导出，无其他调用方改动）。
- Produces: `formatRate(perSec: number, unit?: string): string` —— `unit` 为有效字符串（trim 后非空）时后缀 `${unit}/s`，否则后缀 `/s`。Task 3 的布局层依赖此签名。

- [ ] **Step 1: Write the failing test**

替换 `test/stats.test.mjs` 中现有 `test('formatTokens 与 formatRate', …)` 整块（182-189 行）为：

```js
test('formatTokens 与 formatRate', () => {
  assert.equal(formatTokens(0), '0')
  assert.equal(formatTokens(517), '517')
  assert.equal(formatTokens(12_234), '12.2K')
  assert.equal(formatTokens(1_234_567), '1.2M')
  // 无单位入参：旧行为回退（spec §2）
  assert.equal(formatRate(0), '0/s')
  assert.equal(formatRate(12.34), '12.3/s')
  // 空串 / 纯空白 / 非字符串 → 同样回退 num/s
  assert.equal(formatRate(0, ''), '0/s')
  assert.equal(formatRate(12.34, '  '), '12.3/s')
  assert.equal(formatRate(12.34, undefined), '12.3/s')
  assert.equal(formatRate(12.34, null), '12.3/s')
  // 有单位：num+unit/s
  assert.equal(formatRate(0, 't'), '0t/s')
  assert.equal(formatRate(12.34, 't'), '12.3t/s')
  assert.equal(formatRate(123.4, 't'), '123t/s')
  // 单位带首尾空白：trim 后拼接
  assert.equal(formatRate(12.34, ' tok '), '12.3tok/s')
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test --experimental-strip-types test/stats.test.mjs`
Expected: FAIL —— `formatRate(0, 't')` 返回 `'0/s'`（旧签名忽略第二参数），断言 `'0t/s'` 不符。

- [ ] **Step 3: Write minimal implementation**

替换 `src/core/format.ts` 中 `formatRate`（9-14 行，含原注释行）为：

```ts
/** 速率：12.34 → "12.3t/s"（unit 有效时拼 num+unit/s；空/纯空白/非字符串回退 "12.3/s"），0 → "0t/s"。 */
export function formatRate(perSec: number, unit?: string): string {
  const u = typeof unit === 'string' ? unit.trim() : ''
  const suffix = `${u}/s`
  if (!Number.isFinite(perSec) || perSec <= 0) return `0${suffix}`
  if (perSec >= 100) return `${Math.round(perSec)}${suffix}`
  return `${perSec.toFixed(1)}${suffix}`
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test --experimental-strip-types test/stats.test.mjs`
Expected: PASS（该文件全部用例绿；其余测试不受影响——布局层尚未传 unit，仍得旧行为）。

- [ ] **Step 5: Commit**

```bash
git add src/core/format.ts test/stats.test.mjs
git commit -m "feat: formatRate 支持单位后缀参数（空值回退 num/s）"
```

---

### Task 2: speedUnit 配置字段

**Files:**
- Modify: `src/config.ts`（接口 ~60 行、`CONFIG_DEFAULTS` ~99 行、schema ~179 行，均插在 `speedScope` 之后）
- Test: `test/config.test.mjs`（追加在 `test('非法值被拒绝', …)` 之后，~28 行）

**Interfaces:**
- Consumes: 既有 `MiniDashboardConfig` 接口 / `CONFIG_DEFAULTS` / `Config` schema 三位一体模式（每个扁平字段三处同步）。
- Produces: `MiniDashboardConfig.speedUnit: string`；`CONFIG_DEFAULTS.speedUnit === 't'`；schema `z.string().default('t')`（空串合法）。Task 3/4 依赖 `cfg.speedUnit` 与 `setConfig('speedUnit', v)` 字段名。

- [ ] **Step 1: Write the failing test**

在 `test/config.test.mjs` 的 `test('非法值被拒绝', …)` 块之后追加：

```js
// ===== speedUnit 速度单位（spec 2026-08-28）=====

test('speedUnit 默认 t；空串与自定义值合法', () => {
  assert.equal(CONFIG_DEFAULTS.speedUnit, 't')
  assert.equal(Config({}).speedUnit, 't')
  assert.equal(Config({ speedUnit: '' }).speedUnit, '', '空串合法（回退 num/s）')
  assert.equal(Config({ speedUnit: 'tok' }).speedUnit, 'tok')
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test --experimental-strip-types test/config.test.mjs`
Expected: FAIL —— `CONFIG_DEFAULTS.speedUnit` 为 `undefined`。

- [ ] **Step 3: Write minimal implementation**

`src/config.ts` 三处，均紧跟 `speedScope` 之后：

① 接口（`speedScope: 'all' | 'current'` 行后）：

```ts
  /** 速度单位后缀（speedIn/speedOut 共用）；空串回退 num/s */
  speedUnit: string
```

② `CONFIG_DEFAULTS`（`speedScope: 'current',` 行后）：

```ts
  speedUnit: 't',
```

③ schema（`speedScope: z.union(['all', 'current']).default('current'),` 行后）：

```ts
  speedUnit: z.string().default('t'),
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test --experimental-strip-types test/config.test.mjs`
Expected: PASS —— 含既有的 `空对象解析出全部默认值` 深等断言（`Config({})` 与 `CONFIG_DEFAULTS` 双侧同步带上 `speedUnit: 't'`）。

- [ ] **Step 5: Commit**

```bash
git add src/config.ts test/config.test.mjs
git commit -m "feat: 新增 speedUnit 配置字段（默认 t，空串合法）"
```

---

### Task 3: 布局接线 + float 断言随动

**Files:**
- Modify: `src/client/layouts.tsx:41-53`（`cellValues`）与 `:67-76`（`metricCells`）
- Modify: `test/float.test.mjs:316-319`、`:326`、`:339`（默认单位下 `'0/s'` → `'0t/s'`）
- Test: `test/layouts.test.mjs`（追加在 `test('Grid：未配置趋势的卡片无轨道列…')` 之后，~94 行）

**Interfaces:**
- Consumes: Task 1 的 `formatRate(perSec, unit?)`、Task 2 的 `cfg.speedUnit`。
- Produces: 渲染契约——speedIn/speedOut 数值 = `formatRate(view.speedX, cfg.speedUnit)`；测试夹具里缺 `speedUnit` 的部分配置得到 `undefined` → formatRate 回退 `num/s`（不抛错）。

- [ ] **Step 1: Write the failing test**

在 `test/layouts.test.mjs` 追加（`t` 常量、`renderComp`、`CONFIG_DEFAULTS` 均为该文件既有物）：

```js
test('速度卡片按 speedUnit 渲染 num+unit/s；空单位回退 num/s', async () => {
  const view = { activeCount: 0, todayCount: 0, todayIn: 0, todayOut: 0, todayCacheRead: 0, todayCacheWrite: 0, speedIn: 12, speedOut: 5 }
  const render = (cfg) => renderComp(React.createElement(GridLayout, { view, cfg, t }))
  const def = await render({ ...CONFIG_DEFAULTS, metricTrends: [] })
  try {
    assert.ok(def.container.textContent.includes('12t/s'), `默认单位 t：${def.container.textContent}`)
    assert.ok(def.container.textContent.includes('5t/s'), '输出速度共用同一单位')
  } finally { await def.unmount() }
  const custom = await render({ ...CONFIG_DEFAULTS, metricTrends: [], speedUnit: 'tok' })
  try {
    assert.ok(custom.container.textContent.includes('12tok/s'))
    assert.ok(custom.container.textContent.includes('5tok/s'))
  } finally { await custom.unmount() }
  const empty = await render({ ...CONFIG_DEFAULTS, metricTrends: [], speedUnit: '' })
  try {
    assert.ok(empty.container.textContent.includes('12/s'), '空单位回退 num/s')
    assert.equal(empty.container.textContent.includes('12t/s'), false)
  } finally { await empty.unmount() }
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node scripts/build.mjs && node --test --experimental-strip-types test/layouts.test.mjs`
Expected: FAIL —— 当前渲染为 `12/s`，断言 `12t/s` 不符（该文件其余用例仍绿）。

- [ ] **Step 3: Write minimal implementation**

`src/client/layouts.tsx` 两处：

① `cellValues` 加 `unit` 参数，两个速度分支传入：

```tsx
function cellValues(view: DashView, key: MetricId, unit: string): Array<{ labelKey: string; value: string }> {
  switch (key) {
    case 'active': return [{ labelKey: 'active', value: String(view.activeCount) }]
    case 'todaySessions': return [{ labelKey: 'todaySessions', value: String(view.todayCount) }]
    case 'speedIn': return [{ labelKey: 'speedIn', value: formatRate(view.speedIn, unit) }]
    case 'speedOut': return [{ labelKey: 'speedOut', value: formatRate(view.speedOut, unit) }]
    case 'todayIn': return [{ labelKey: 'todayIn', value: formatTokens(view.todayIn) }]
    case 'todayOut': return [{ labelKey: 'todayOut', value: formatTokens(view.todayOut) }]
    case 'cacheRead': return [{ labelKey: 'cacheRead', value: formatTokens(view.todayCacheRead) }]
    case 'cacheWrite': return [{ labelKey: 'cacheWrite', value: formatTokens(view.todayCacheWrite) }]
    default: return []
  }
}
```

② `metricCells` 循环内调用改为：

```tsx
    for (const item of cellValues(view, key, cfg.speedUnit)) {
```

- [ ] **Step 4: Update float.test.mjs assertions（默认单位随动）**

`test/float.test.mjs` 三处：

① 316-319 行（test '#9 思考中…' 静止阶段）：

```js
    // 静止阶段：无 partial、累计不变 → 速度为 0t/s（默认单位 t）
    await act(async () => m.tick())
    const idle = speedOutValue(document.body)
    assert.equal(idle, '0t/s', `静止时应为 0t/s，实际 ${idle}`)
```

② 326 行（思考中非零估算——前缀随单位收紧）：

```js
    assert.ok(during !== null && !during.startsWith('0t/'), `思考中应显示非零估算速度，实际 ${during}`)
```

③ 339 行（test '#9 关闭"包含思考"…'）：

```js
    assert.equal(during, '0t/s', `纯 reasoning 增长且开关关闭时应为 0t/s，实际 ${during}`)
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `node scripts/build.mjs && node --test --experimental-strip-types test/layouts.test.mjs test/float.test.mjs`
Expected: PASS（两文件全绿；float 的 OverlayRoot 走 `makeServices` 的 `{ ...CONFIG_DEFAULTS, …overrides }`，默认带 `speedUnit: 't'`）。

- [ ] **Step 6: Commit**

```bash
git add src/client/layouts.tsx test/layouts.test.mjs test/float.test.mjs
git commit -m "feat: 速度卡片按 speedUnit 渲染 num+unit/s（float 断言随动）"
```

---

### Task 4: TextRow 设置行 + 词条

**Files:**
- Modify: `src/client/fields.tsx`（`ToggleRow` 之后、`SliderRow` 之前新增 `TextRow`）
- Modify: `src/client/configForm.tsx`（import 列表 + `speedIncludeThinking` 开关之后插入一行）
- Modify: `src/client/locales.ts`（zh ~49 行 / en ~96 行各加一键）
- Test: `test/gear-popover.test.mjs`（追加在 `test('改布局经 setConfig 写扁平字段')` 之后，~78 行）

**Interfaces:**
- Consumes: Task 2 的字段名 `speedUnit`；既有 `setConfig(field, value)` 写通道（本地覆盖即时生效 + 防抖持久化）与 `rowStyle`/`selectStyle`。
- Produces: `export function TextRow(props: { label: string; value: string; disabled?: boolean; onChange: (value: string) => void }): React.ReactElement`（fields.tsx 导出，settings 页/⚙ 弹层共用 ConfigForm 自动获得）；词条键 `speedUnit`（zh `'速度单位'` / en `'Speed unit'`）。

- [ ] **Step 1: Write the failing test**

在 `test/gear-popover.test.mjs` 追加（`makeServices` 的 cfg 夹具无 `speedUnit` → TextRow 需容忍 `undefined`）：

```js
test('速度单位行：文本输入逐键 setConfig、只读禁用', async () => {
  const { services, sets } = makeServices()
  const p = await renderPopover(services)
  try {
    assert.ok(p.container.textContent.includes('#speedUnit'), '应有速度单位标签')
    const input = p.container.querySelector('input[type=text]')
    assert.ok(input, '应有速度单位文本输入行')
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(input, 'tok')
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
    assert.deepEqual(sets.at(-1), ['speedUnit', 'tok'])
  } finally { await p.unmount() }

  const ro = makeServices(false)
  const q = await renderPopover(ro.services)
  try {
    const input = q.container.querySelector('input[type=text]')
    assert.equal(input.disabled, true, '只读模式禁用输入')
  } finally { await q.unmount() }
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node scripts/build.mjs && node --test --experimental-strip-types test/gear-popover.test.mjs`
Expected: FAIL —— 找不到 `input[type=text]`（该文件既有用例仍绿；select/checkbox 计数不受影响）。

- [ ] **Step 3: Write minimal implementation**

① `src/client/fields.tsx` —— 在 `ToggleRow` 之后、`/** 数值滑杆行。 */ SliderRow` 之前插入：

```tsx
/** 文本输入行：速度单位等自由文本字段。受控，逐键写回（与滑杆同走本地覆盖 + 防抖持久化通道）。 */
export function TextRow(props: {
  label: string
  value: string
  disabled?: boolean
  onChange: (value: string) => void
}): React.ReactElement {
  return (
    <label style={rowStyle}>
      <span style={{ whiteSpace: 'nowrap' }}>{props.label}</span>
      <input
        type="text"
        value={props.value ?? ''}
        disabled={props.disabled === true}
        onChange={(e) => props.onChange(e.target.value)}
        style={{ ...selectStyle, flex: 1, minWidth: 60 }}
      />
    </label>
  )
}
```

② `src/client/configForm.tsx` —— import 列表（3-12 行）的 `ToggleRow,` 后加 `TextRow,`；并在 `speedIncludeThinking` 的 `<ToggleRow …/>`（71-76 行）之后、`usageIncludeSubagents` 的 `<ToggleRow …/>` 之前插入：

```tsx
      <TextRow
        label={services.t('speedUnit')}
        value={cfg.speedUnit ?? ''}
        disabled={!writable}
        onChange={(v) => services.setConfig('speedUnit', v)}
      />
```

③ `src/client/locales.ts` —— zh 在 `speedIncludeThinking: '输出速度包含思考过程',` 后加：

```ts
  speedUnit: '速度单位',
```

en 在 `speedIncludeThinking: 'Output speed includes reasoning',` 后加：

```ts
  speedUnit: 'Speed unit',
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `node scripts/build.mjs && node --test --experimental-strip-types test/gear-popover.test.mjs test/locales.test.mjs test/settings-page.test.mjs`
Expected: PASS —— gear-popover 新用例绿且既有计数断言不变；locales 键集双向一致 + 非空校验过；settings-page（共享 ConfigForm）全绿。

- [ ] **Step 5: Commit**

```bash
git add src/client/fields.tsx src/client/configForm.tsx src/client/locales.ts test/gear-popover.test.mjs
git commit -m "feat: ⚙ 弹层/设置页新增速度单位输入行（speedUnit）"
```

---

### Task 5: 全量验证 + CHANGELOG

**Files:**
- Modify: `CHANGELOG.md`（`## [Unreleased]` 下新增「变更」小节）

**Interfaces:**
- Consumes: Task 1-4 全部落地后的工作区。
- Produces: 发布面文档同步；CI 三件套（typecheck/test/build）本地全绿。

- [ ] **Step 1: 更新 CHANGELOG**

`CHANGELOG.md` 的 `## [Unreleased]` 标题下插入：

```markdown
### 变更

- 速度指标单位改为可配置：`num/s` → `num+unit/s`；新配置 `speedUnit` 默认 `t`，置空回退 `num/s`；⚙ 弹层与设置页新增「速度单位」输入行。
```

- [ ] **Step 2: Typecheck（CI 同款）**

Run: `pnpm exec tsc --noEmit`
Expected: 退出码 0，无输出。

- [ ] **Step 3: 全量测试（pretest 先构建）**

Run: `pnpm test`
Expected: 全部测试文件 PASS，0 fail。

- [ ] **Step 4: 构建产物校验**

Run: `pnpm build`
Expected: `node scripts/build.mjs && node scripts/check-build.mjs` 退出码 0（lib/ 与 .testout/ 产物 + 导出面校验通过）。

- [ ] **Step 5: Commit**

```bash
git add CHANGELOG.md
git commit -m "docs: CHANGELOG 收录速度单位可配置条目"
```
