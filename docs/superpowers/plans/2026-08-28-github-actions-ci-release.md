# GitHub Actions 自动验证与发布 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为 `dsh-plugin-mini-dashboard` 建立 GitHub Actions：PR/push 自动验证链（install → typecheck → build → test），`v*` tag 触发发布（npm publish + provenance + GitHub Release 附 tgz）。

**Architecture:** 双 workflow 分离——`ci.yml` 只读权限管验证，`release.yml` 以 `contents: write` + `id-token: write` 管发布；发布前强制校验 tag 与 package.json 版本一致。pnpm 版本由 package.json 的 `packageManager` 字段统一。

**Tech Stack:** GitHub Actions（checkout@v4、pnpm/action-setup@v4、setup-node@v4、softprops/action-gh-release@v2）、pnpm 11.7.0、Node 22。

**Spec:** `docs/superpowers/specs/2026-08-28-github-actions-ci-release-design.md`

## Global Constraints

- pnpm 版本：`pnpm@11.7.0`（写入 package.json `packageManager`，两个 workflow 均经 `pnpm/action-setup@v4` 读取，不硬编码版本）
- Node：`22`（与 `scripts/build.mjs` 的 esbuild `target: node22` 一致）
- 触发：ci = `push` 到 `main` + 全部 `pull_request`；release = push `tags: ['v*']`
- 权限：ci 仅 `contents: read`；release 为 `contents: write` + `id-token: write`，不得更多
- 发布命令固定为 `pnpm publish --access public --provenance --no-git-checks`，token 取 Secret `NPM_TOKEN`
- tag↔版本校验必须在任何发布动作之前，不一致 exit 1
- 不做：不动 `.pnpm-store/` 的 git 跟踪、不建 remote、不推送、不配置 Secrets、不做自动升版
- 提交信息沿用仓库惯例（conventional 前缀 + 中文说明）

## File Structure

| 文件 | 动作 | 职责 |
| --- | --- | --- |
| `package.json` | 修改 | 补 `repository`（provenance 必需）与 `packageManager`（CI 统一 pnpm 版本） |
| `.github/workflows/ci.yml` | 新建 | push/PR 自动验证：install --frozen-lockfile → tsc --noEmit → build → test |
| `.github/workflows/release.yml` | 新建 | tag 触发：同验证链 → tag 校验 → pack → npm publish → GitHub Release |

---

### Task 1: package.json 元数据（repository + packageManager）

**Files:**
- Modify: `package.json`（`"version": "0.1.0",` 一行之后插入）

**Interfaces:**
- Produces: `repository.url` = `git+https://github.com/focksor/dsh-plugin-mini-dashboard.git`（Task 3 的 `--provenance` 依赖）；`packageManager` = `pnpm@11.7.0`（Task 2/3 的 `pnpm/action-setup@v4` 依赖）

- [ ] **Step 1: 编辑 package.json**

`"version": "0.1.0",` 之后插入（保持两空格缩进）：

```json
  "repository": {
    "type": "git",
    "url": "git+https://github.com/focksor/dsh-plugin-mini-dashboard.git"
  },
  "packageManager": "pnpm@11.7.0",
```

- [ ] **Step 2: 验证字段可读且 install 不受影响**

```bash
node -e "const p=require('./package.json'); console.log(p.repository.url, p.packageManager)"
```
Expected: `git+https://github.com/focksor/dsh-plugin-mini-dashboard.git pnpm@11.7.0`

```bash
pnpm install --frozen-lockfile
```
Expected: exit 0，`Done` / `Already up to date`（新增字段不影响 lockfile）

- [ ] **Step 3: Commit**

```bash
git add package.json
git commit -m "chore: 补充 repository 与 packageManager 字段（CI 与 npm provenance 必需）"
```

---

### Task 2: `.github/workflows/ci.yml`（自动验证）

**Files:**
- Create: `.github/workflows/ci.yml`

**Interfaces:**
- Consumes: package.json 的 `packageManager`（Task 1）
- Produces: 验证链命令序列 `pnpm install --frozen-lockfile` → `pnpm exec tsc --noEmit` → `pnpm build` → `pnpm test`（Task 3 复用同一序列）

- [ ] **Step 1: 创建 workflow 文件**

```yaml
name: CI

on:
  push:
    branches: [main]
  pull_request:

permissions:
  contents: read

concurrency:
  group: ci-${{ github.ref }}
  cancel-in-progress: true

jobs:
  verify:
    name: 验证（install → typecheck → build → test）
    runs-on: ubuntu-latest
    steps:
      - name: 检出代码
        uses: actions/checkout@v4

      - name: 安装 pnpm（版本读自 package.json 的 packageManager 字段）
        uses: pnpm/action-setup@v4

      - name: 安装 Node 22（含 pnpm store 缓存）
        uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: pnpm

      - name: 安装依赖
        run: pnpm install --frozen-lockfile

      - name: 类型检查
        run: pnpm exec tsc --noEmit

      - name: 构建（含 check-build 产物校验）
        run: pnpm build

      - name: 测试
        run: pnpm test
```

要点：`pnpm/action-setup` 必须在 `setup-node` 之前（后者要以 pnpm 执行 `pnpm store path` 来定位缓存目录，仓库 `storeDir: .pnpm-store` 会被自动识别）；`cache: pnpm` 按 `pnpm-lock.yaml` 哈希做 key。

- [ ] **Step 2: YAML 语法校验**

```bash
python3 -c "import yaml; yaml.safe_load(open('.github/workflows/ci.yml')); print('ci.yml YAML ok')"
```
Expected: `ci.yml YAML ok`（注：PyYAML 1.1 会把顶层 `on` 键读成布尔 True，属已知怪癖，不影响语法校验结论）

- [ ] **Step 3: 结构断言**

```bash
grep -q 'branches: \[main\]' .github/workflows/ci.yml \
  && grep -q 'pull_request:' .github/workflows/ci.yml \
  && grep -q 'contents: read' .github/workflows/ci.yml \
  && grep -q 'pnpm/action-setup@v4' .github/workflows/ci.yml \
  && grep -q 'cache: pnpm' .github/workflows/ci.yml \
  && grep -q 'frozen-lockfile' .github/workflows/ci.yml \
  && echo 'ci.yml structure ok'
```
Expected: `ci.yml structure ok`

- [ ] **Step 4: 本地等价命令跑通**

```bash
pnpm install --frozen-lockfile && pnpm exec tsc --noEmit && pnpm build && pnpm test
```
Expected: exit 0（`build ok` / `check-build ok`，测试 `# fail 0`）

- [ ] **Step 5: Commit**

```bash
git add .github/workflows/ci.yml
git commit -m "ci: 新增验证 workflow（install→typecheck→build→test）"
```

---

### Task 3: `.github/workflows/release.yml`（发布）

**Files:**
- Create: `.github/workflows/release.yml`

**Interfaces:**
- Consumes: Task 2 的验证链序列；Task 1 的 `repository`（provenance）与 `packageManager`
- Produces: 发布产物 `dsh-plugin-mini-dashboard-<version>.tgz`（npm 与 GitHub Release 两侧）

- [ ] **Step 1: 创建 workflow 文件**

```yaml
name: Release

on:
  push:
    tags: ['v*']

permissions:
  contents: write
  id-token: write

jobs:
  release:
    name: 验证并发布（npm + GitHub Release）
    runs-on: ubuntu-latest
    steps:
      - name: 检出代码
        uses: actions/checkout@v4

      - name: 安装 pnpm（版本读自 package.json 的 packageManager 字段）
        uses: pnpm/action-setup@v4

      - name: 安装 Node 22（含 pnpm store 缓存与 npm registry 配置）
        uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: pnpm
          registry-url: https://registry.npmjs.org

      - name: 安装依赖
        run: pnpm install --frozen-lockfile

      - name: 类型检查
        run: pnpm exec tsc --noEmit

      - name: 构建（含 check-build 产物校验）
        run: pnpm build

      - name: 测试
        run: pnpm test

      - name: 校验 tag 与 package.json 版本一致
        run: |
          node -e '
            const version = require("./package.json").version;
            const tag = process.env.GITHUB_REF_NAME;
            if (tag !== "v" + version) {
              console.error("tag " + tag + " 与 package.json 版本 v" + version + " 不一致");
              process.exit(1);
            }
            console.log("tag 校验通过: " + tag);
          '

      - name: 打包（产物供 GitHub Release 上传）
        run: pnpm pack

      - name: 发布到 npm
        run: pnpm publish --access public --provenance --no-git-checks
        env:
          NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}

      - name: 创建 GitHub Release（自动 release notes + 附 tgz）
        uses: softprops/action-gh-release@v2
        with:
          generate_release_notes: true
          files: dsh-plugin-mini-dashboard-*.tgz
```

要点：`registry-url` 令 setup-node 写入带 `${NODE_AUTH_TOKEN}` 占位的 `~/.npmrc`；若仓库为 private，provenance 不可用，删除 `--provenance` 参数即可。

- [ ] **Step 2: YAML 语法校验**

```bash
python3 -c "import yaml; yaml.safe_load(open('.github/workflows/release.yml')); print('release.yml YAML ok')"
```
Expected: `release.yml YAML ok`

- [ ] **Step 3: 版本校验脚本通过/失败两路实测**

```bash
GITHUB_REF_NAME=v0.1.0 node -e '
  const version = require("./package.json").version;
  const tag = process.env.GITHUB_REF_NAME;
  if (tag !== "v" + version) { console.error("mismatch"); process.exit(1); }
  console.log("tag 校验通过: " + tag);
'
```
Expected: stdout `tag 校验通过: v0.1.0`，exit 0

```bash
GITHUB_REF_NAME=v9.9.9 node -e '
  const version = require("./package.json").version;
  const tag = process.env.GITHUB_REF_NAME;
  if (tag !== "v" + version) { console.error("mismatch: " + tag + " vs v" + version); process.exit(1); }
  console.log("tag 校验通过: " + tag);
' ; echo "exit=$?"
```
Expected: stderr mismatch 信息，`exit=1`

- [ ] **Step 4: pnpm pack 冒烟（模拟 CI 打包步）**

```bash
pnpm build && pnpm pack && tar -tf dsh-plugin-mini-dashboard-*.tgz && rm dsh-plugin-mini-dashboard-*.tgz
```
Expected: tar 列表包含 `package.json`、`lib/index.js`、`lib/client.js`、`cordis.patch.yml`、`image.png`（`README.md` 会被 npm 自动包含）；结束本地不留 tgz

- [ ] **Step 5: 结构断言**

```bash
grep -q "tags: \['v\*'\]" .github/workflows/release.yml \
  && grep -q 'id-token: write' .github/workflows/release.yml \
  && grep -q 'contents: write' .github/workflows/release.yml \
  && grep -q 'secrets.NPM_TOKEN' .github/workflows/release.yml \
  && grep -q -- '--provenance' .github/workflows/release.yml \
  && grep -q 'generate_release_notes: true' .github/workflows/release.yml \
  && grep -q 'action-gh-release@v2' .github/workflows/release.yml \
  && echo 'release.yml structure ok'
```
Expected: `release.yml structure ok`

- [ ] **Step 6: Commit**

```bash
git add .github/workflows/release.yml
git commit -m "ci: 新增发布 workflow（tag 触发 npm publish + GitHub Release）"
```

---

### Task 4: 终检与交付说明

**Files:**
- 无新文件；核对工作区状态并输出人工操作清单

- [ ] **Step 1: 两个 workflow 全部校验重跑**

```bash
python3 -c "import yaml; [yaml.safe_load(open(f)) for f in ['.github/workflows/ci.yml', '.github/workflows/release.yml']]; print('both YAML ok')"
```
Expected: `both YAML ok`

- [ ] **Step 2: 工作区状态核对**

```bash
git status --short
```
Expected: 仅剩既有未提交噪音（`README.md`、`src/` 等本会话之前的改动与 `.pnpm-store` 噪音），不得出现本计划文件的未提交项；`.pnpm-store/` 的清理由用户另行处理，**不得触碰**

- [ ] **Step 3: 交付说明（最终回复中给出，不写入 README）**

人工配置清单：
1. GitHub 仓库 Secrets 添加 `NPM_TOKEN`（npm Access Tokens → Generate New Token → Automation 类型）
2. 确认仓库为 public（private 需去掉 release.yml 的 `--provenance`）
3. `git remote add origin git@github.com:focksor/dsh-plugin-mini-dashboard.git && git push -u origin main`
4. 发布流程：`pnpm version patch|minor|major` → `git push --follow-tags` → Actions 页确认 Release run；tag 必须与 package.json 版本一致，否则 fail-fast
