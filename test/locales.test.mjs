import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DICT } from '../src/client/locales.ts'
import { METRIC_BASE_ORDER, NS } from '../src/config.ts'

const zhKeys = Object.keys(DICT.zh).sort()
const enKeys = Object.keys(DICT.en).sort()

test('en 与 zh 键集完全一致（zh 为真源，双向对齐）', () => {
  assert.deepEqual(enKeys, zhKeys)
})

test('词表值全部为非空字符串', () => {
  for (const [locale, dict] of Object.entries(DICT)) {
    for (const [key, value] of Object.entries(dict)) {
      assert.equal(typeof value, 'string', `${locale}.${key} 必须是字符串`)
      assert.ok(value.length > 0, `${locale}.${key} 不能是空串（空串会渲染成空白文案）`)
    }
  }
})

test('全部指标 ID 都有 zh/en 文案（layouts 按 metricOrder 动态 t(id)）', () => {
  for (const id of METRIC_BASE_ORDER) {
    assert.equal(typeof DICT.zh[id], 'string', `zh 缺指标文案: ${id}`)
    assert.equal(typeof DICT.en[id], 'string', `en 缺指标文案: ${id}`)
  }
})

test('locale 词表注册在 settings 同名命名空间下', () => {
  // 词表命名空间与 settings 命名空间保持同串：客户端只注册一个 ns，
  // 与宿主「一插件一自述命名空间」的惯例一致（settings.locale / dsh-auto-mode.permission 同理）。
  assert.equal(NS, 'mini-dashboard')
})
