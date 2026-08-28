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
  // react-dom（createPortal）由宿主模块注册表提供（web 前端模块注册处）
  external: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'],
}

// 浏览器半区产物：ModuleLoader 包装（官方外置插件约定）
await build({
  ...clientCommon,
  outfile: 'lib/client.js',
  banner: {
    js: `window.__ModuleLoader__.load({\n  id: "dsh-plugin-mini-dashboard",\n  factory: (require) => {\n    var module = { exports: {} };\n    var exports = module.exports;\n`,
  },
  footer: {
    js: `\n    return module.exports;\n  }\n});`,
  },
})

// 无包装副本，供测试 import（ESM 格式，react 走本地 node_modules）
await build({ ...clientCommon, outfile: '.testout/client-lib.mjs', format: 'esm' })
// OverlayRoot 独立副本：Tab+悬浮窗冒烟
await build({
  entryPoints: ['src/client/OverlayRoot.tsx'],
  outfile: '.testout/overlay-root.mjs',
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'chrome120',
  jsx: 'automatic',
  external: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'],
})
// SettingsPage 独立副本
await build({
  entryPoints: ['src/client/SettingsPage.tsx'],
  outfile: '.testout/settings-page.mjs',
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'chrome120',
  jsx: 'automatic',
  external: ['react', 'react/jsx-runtime', 'react-dom/client'],
})
// GearPopover 独立副本
await build({
  entryPoints: ['src/client/GearPopover.tsx'],
  outfile: '.testout/gear-popover.mjs',
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'chrome120',
  jsx: 'automatic',
  external: ['react', 'react/jsx-runtime', 'react-dom/client'],
})
// Layouts 独立副本：sparkline 渲染冒烟
await build({
  entryPoints: ['src/client/layouts.tsx'],
  outfile: '.testout/layouts.mjs',
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'chrome120',
  jsx: 'automatic',
  external: ['react', 'react/jsx-runtime', 'react-dom/client'],
})

console.log('build ok')
