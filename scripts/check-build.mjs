import { readFileSync } from 'node:fs'

const client = readFileSync('lib/client.js', 'utf8')
const host = readFileSync('lib/index.js', 'utf8')

const checks = [
  [client.startsWith('window.__ModuleLoader__.load({'), 'client 必须以 ModuleLoader 包装开头'],
  [client.includes('return module.exports;'), 'client 必须返回 module.exports'],
  [client.includes('"dsh-plugin-mini-dashboard"'), 'client 必须携带插件 id'],
  [host.includes('apply'), 'host 必须导出 apply'],
]
for (const [ok, msg] of checks) {
  if (!ok) {
    console.error('check-build FAIL:', msg)
    process.exit(1)
  }
}
console.log('check-build ok')
