# GitHub Actions 自动验证与发布 — 设计

日期：2026-08-28　状态：已确认（用户批准）

## 背景

- 仓库尚无任何 CI。本地验证链路已实测打通且很快：
  `pnpm install --frozen-lockfile`（~8s）→ `tsc --noEmit` → `pnpm build`（esbuild 双端产物 + `check-build.mjs` 产物断言）→ `pnpm test`（node:test，12 个文件 ~2.3s）。
- pnpm 11.7.0，`pnpm-workspace.yaml` 配置了仓库内 store（`storeDir: .pnpm-store`）。原文件里 esbuild 的 `allowBuilds` 是占位符字符串，`pnpm install --frozen-lockfile` 会直接报 `ERR_PNPM_IGNORED_BUILDS` 失败（已本地复现并修复为 `true`）。
- 分发方式：`dsh plugin --profile web add dsh-plugin-mini-dashboard`，包从 npm 安装；GitHub 仓库为 `focksor/dsh-plugin-mini-dashboard`。

## 决策（用户确认）

1. **发布目标**：npm publish + GitHub Release（附 tgz 产物）。
2. **发布触发**：推送 `v*` tag。版本号由本地 `pnpm version` 控制，CI 校验 tag 与 `package.json` 版本一致后才发布。
3. **workflow 结构**：方案 A —— 双 workflow 分离（`ci.yml` 验证 / `release.yml` 发布），备选「单 workflow 混合」因权限面大被否决，「composite action 抽取」属过度设计。

## 设计

### `.github/workflows/ci.yml`（自动验证）

- 触发：push 到 `main` + 全部 pull_request；`permissions: contents: read`（最小权限）；`concurrency` 按分支取消旧 run。
- 步骤：`checkout` → `pnpm/action-setup@v4`（版本读自 package.json 的 `packageManager` 字段，故先于 setup-node）→ `setup-node@v4`（Node 22，与 esbuild `node22` 目标一致；`cache: pnpm` 自动按 lockfile 哈希缓存 `.pnpm-store`）→ `pnpm install --frozen-lockfile` → `tsc --noEmit` → `pnpm build` → `pnpm test`。

### `.github/workflows/release.yml`（发布）

- 触发：push `v*` tag；单 job 顺序执行（验证链总耗时 <30s，不值得拆 job 二次安装）。
- 步骤：与 ci 相同的验证链 → **tag↔package.json 版本一致性校验**（不一致 fail-fast）→ `pnpm pack` → `pnpm publish --access public --provenance --no-git-checks`（`NODE_AUTH_TOKEN` 取自 Secret `NPM_TOKEN`；`id-token: write` 供 provenance）→ `softprops/action-gh-release@v2`：自动生成 release notes、上传 tgz（`contents: write`）。
- 一次性人工配置：仓库 Secrets 添加 `NPM_TOKEN`（npm automation token）。
- 若仓库为 private，provenance 不可用，届时去掉 `--provenance` 参数。

### `package.json` 变更

- 新增 `repository`（`git+https://github.com/focksor/dsh-plugin-mini-dashboard.git`）：npm provenance 的必需字段。
- 新增 `packageManager: pnpm@11.7.0`：`pnpm/action-setup` 与 CI 两侧统一 pnpm 版本。

## 测试

- 两个 workflow 的 YAML 做本地解析校验；条件、权限、步骤与设计逐项核对。
- 验证链命令在本地全量跑通作为等价验证（GitHub runner 无法本地执行）。
- 真实发布链路由用户推送首个 tag 后在 Actions 页面确认；操作清单写入交付说明。

## 不做的事

- 不清理 `.pnpm-store/` 的 git 跟踪（用户另行开 agent 处理）。
- 不创建 git remote、不推送、不配置 Secrets。
- 不做手动 dispatch 自动升版、不做 main 版本变更自动发布。
