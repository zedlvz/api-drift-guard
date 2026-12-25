# api-drift-guard

前后端接口契约漂移巡检技能 / Deterministic API contract drift inspection skill for AI agents.

本仓库遵循开放 [Agent Skills 规范](https://agentskills.io/specification)，目录入口为 `skills/api-drift-guard/SKILL.md`，并附带零外部 npm 依赖的确定性扫描脚本。
This repository follows the open [Agent Skills specification](https://agentskills.io/specification). The skill entry point is `skills/api-drift-guard/SKILL.md`, backed by a zero-dependency deterministic scanner.

- [中文文档](#中文文档)
- [English Documentation](#english-documentation)

---

## 中文文档

### 1. 项目定位与核心能力

`api-drift-guard` 用于定位前后端接口契约的“漂移”：字段增删、类型不一致、可选/必填变化、枚举差异、可空性变化以及接口或状态码变更。它先由确定性脚本产出分级报告，再由 Agent 解释结果；只有在用户明确确认后，Agent 才会给出同步修改建议或最小补丁草案。

- **模式 A — OpenAPI 版本对比**：`--baseline` + `--current`，对比两个 OpenAPI/Swagger 契约版本。
- **模式 B — OpenAPI 对 TypeScript**：`--openapi` + `--ts`（可选 `--map`），对比 OpenAPI 命名 Schema 与前端本地 TS `interface` / `type` / `enum`。
- **防幻觉设计**：脚本只报告实际解析出的差异；不支持的类型或外部引用标记为 `UNVERIFIED_*`（Warning），输入无法可靠解析时以退出码 `2` 失败，绝不伪装成“无漂移”。
- **类型对齐规则**：详见 [`skills/api-drift-guard/references/type-alignment.md`](skills/api-drift-guard/references/type-alignment.md)。

### 2. MVP 范围与安全红线

- **不做**：Web 面板、云端同步、自动发 PR、自动提交代码，也不直接解析 Pydantic/Python 源文件（请使用 FastAPI/Pydantic 导出的 OpenAPI 文件）。
- **不碰业务文件**：巡检过程只读扫描契约文件；不修改业务源码、`package.json`、任何 lockfile 或依赖配置，不执行 `npm install`、`git commit`、`git push`。
- **先报告、后确认**：默认只生成报告。必须经用户明确确认，才会输出补丁建议；应用补丁还需要再次明确确认。

### 3. 安装方式

#### 3.0 直接下载打包好的安装包（无需 CLI）

GitHub Release 提供打包好的完整安装包，由 GitHub Actions 自动跑完测试后从仓库源码生成：

- **Release 下载页（最新版）**：<https://github.com/zedlvz/api-drift-guard/releases/latest>
- **直接下载 `.zip`**：<https://github.com/zedlvz/api-drift-guard/releases/download/v0.1.0/api-drift-guard.zip>
- **直接下载 `.skill`**：<https://github.com/zedlvz/api-drift-guard/releases/download/v0.1.0/api-drift-guard.skill>
- **SHA-256 校验值**：<https://github.com/zedlvz/api-drift-guard/releases/download/v0.1.0/SHA256SUMS.txt>

`.zip` 与 `.skill` 内容完全相同（解压后顶层为 `api-drift-guard/` 目录，内含 `SKILL.md`、`scripts/`、`references/` 和 `LICENSE`）。下载解压后，把整个 `api-drift-guard/` 文件夹放进目标 Agent 的技能目录即可（目录对照见 3.2）。

#### 3.1 通过 `npx skills add` 安装（已针对公开 GitHub 仓库实测通过）

以下命令中的仓库简写与 `--skill` / `--agent` 参数**已在本公开仓库 `zedlvz/api-drift-guard` 上用 Node.js v22.23.2 实测通过**：安装器成功克隆仓库，将完整技能目录（含 `scripts/` 和 `references/`）复制到目标项目的 `.agents/skills/api-drift-guard/`，并生成 `skills-lock.json`。其他客户端参数与目录落点以你本地安装版本的支持情况为准：

```bash
# 直接指向已发布的公开仓库（公开 CLI 安装器要求自身 Node.js >= 22.20）
npx skills add zedlvz/api-drift-guard --skill api-drift-guard --agent claude-code

# 用户级（全局）安装并跳过交互确认
npx skills add zedlvz/api-drift-guard --skill api-drift-guard --agent codex --global -y

# 也可指向仓库内具体技能目录 URL（标准 tree URL 示例形式，未单独实测）
npx skills add https://github.com/zedlvz/api-drift-guard/tree/main/skills/api-drift-guard
```

注意事项：

1. `skills` 安装器自身的 Node.js 要求（文档为 `>=22.20`）与 `api-drift-guard` 扫描脚本的要求（`>=18`）不同。
2. 安装器会写入目标项目的技能目录，并可能维护 `skills-lock.json`。如果对业务仓库有“禁止写入任何文件”的严格限制，请先在隔离目录安装，或改用手动拷贝。
3. `npx` 会下载并执行第三方 npm 包；在受控环境中请先审查该 CLI 的来源与版本，或改用下面的纯手动方式。

#### 3.2 手动拷贝（零安装器写入、最可控）

复制**整个 `skills/api-drift-guard/` 目录**（必须保留 `scripts/` 和 `references/`，不能只拷 `SKILL.md`）到目标 Agent 的技能目录，并确保最终路径形如 `<skills-dir>/api-drift-guard/SKILL.md`。

常见目标目录（若所用客户端版本另有约定，以其官方文档为准）：

| Agent / 客户端 | 项目级目录（`<project>` 内） | 用户级目录（主目录内） | 手动拷贝建议 |
|---|---|---|---|
| Claude Code | `.claude/skills/api-drift-guard/` | `~/.claude/skills/api-drift-guard/` | 完整复制到该目录 |
| Codex / Cursor 等采用通用约定的客户端 | `.agents/skills/api-drift-guard/` | `~/.agents/skills/api-drift-guard/` | 完整复制到该目录 |
| CodeBuddy | `.codebuddy/skills/api-drift-guard/` | `~/.codebuddy/skills/api-drift-guard/` | 完整复制到该目录 |
| WorkBuddy | `.workbuddy/skills/api-drift-guard/` | `~/.workbuddy/skills/api-drift-guard/` | 建议手动复制（不要假定 `skills` CLI 有对应 `--agent` ID） |

示例（macOS / Linux / Git Bash）：

```bash
# 在目标项目根目录执行；SOURCE_DIR 指向本仓库路径
SOURCE_DIR=/path/to/api-drift-guard-repo
mkdir -p .claude/skills
cp -R "$SOURCE_DIR/skills/api-drift-guard" .claude/skills/
```

PowerShell 示例：

```powershell
$SourceDir = "C:\path\to\api-drift-guard-repo"
New-Item -ItemType Directory -Force .workbuddy\skills | Out-Null
Copy-Item -Recurse "$SourceDir\skills\api-drift-guard" .workbuddy\skills\
```

### 4. 使用方式

#### 4.1 在 Agent 中触发（示例）

本技能 `description` 覆盖中英文触发词（如“联调报错”“接口不一致”“OpenAPI drift”“API contract check”）。可直接这样向 Agent 描述任务：

- “联调报错，怀疑是接口不一致。请用 `api-drift-guard` 对比 `openapi.yaml` 和 `src/api/types.ts`，先只出报告，别改源码。”
- “帮我检查一下 OpenAPI drift：对比 `api/old.yaml` 和 `api/current.yaml`，重点看新增必填字段和响应字段类型变化。”
- “Run an API contract check between `openapi.yaml` and `src/api/types.ts`. Report only — do not modify business source files, `package.json`, or lockfiles.”

#### 4.2 直接运行确定性脚本（CLI）

要求：Node.js **18+**，无第三方 npm 依赖。以下命令从**本仓库根目录**执行；若技能已安装到 Agent 目录，将脚本前缀替换为 `<skill-dir>/scripts/scan.mjs` 即可。

**模式 A：OpenAPI 基线 vs 当前版本（支持 OpenAPI 3.x 与 Swagger 2.x 的 JSON/YAML）**

```bash
node skills/api-drift-guard/scripts/scan.mjs \
  --baseline path/to/old-openapi.yaml \
  --current path/to/new-openapi.json
```

**模式 B：OpenAPI Schema vs 前端 TypeScript 接口**

```bash
# 默认按同名匹配 OpenAPI schema 与本地 interface/type/enum
node skills/api-drift-guard/scripts/scan.mjs \
  --openapi path/to/openapi.yaml \
  --ts path/to/types.ts

# 名称不一致时用 --map 显式指定映射（键 = OpenAPI schema 名，值 = TS 声明名）
node skills/api-drift-guard/scripts/scan.mjs \
  --openapi tests/fixtures/openapi-ts-drift/openapi.yaml \
  --ts tests/fixtures/openapi-ts-drift/types.ts \
  --map tests/fixtures/openapi-ts-drift/map.json
```

`map.json` 格式示例（仅映射你明确确认过的对应关系）：

```json
{
  "OrderResponse": "OrderDto"
}
```

参数与输出约定：

| 参数 | 说明 |
|---|---|
| `--baseline <file>` / `--current <file>` | 模式 A 必填：基线与当前 OpenAPI/Swagger 文件；不能与模式 B 参数混用 |
| `--openapi <file>` / `--ts <file>` | 模式 B 必填：OpenAPI/Swagger 文件与前端 TS 文件；不能与模式 A 混用 |
| `--map <file.json>` | 可选，仅模式 B：OpenAPI schema 名 → TS 类型名的 JSON 映射 |
| `--fail-on <threshold>` | 退出码 1 的阈值：`breaking`（默认）\| `warning` \| `info` \| `never` |
| `--json-out <file>` | 额外把 JSON 报告写入指定路径（父目录需已存在） |
| `--summary-out <file>` | 额外把文本摘要写入指定路径（父目录需已存在） |
| `--help` / `-h` | 打印帮助并以退出码 0 结束 |

- **stdout**：纯结构化 JSON（包含 `summary`、`coverage`、`findings`），适合管道与程序消费。
- **stderr**：人类可读摘要；出错时输出错误原因。
- **退出码**：

| 退出码 | 含义 |
|---|---|
| `0` | 扫描完成，且没有命中 `--fail-on` 阈值的 findings（例如默认 `breaking` 下，仅有 Warning 也是退出码 0） |
| `1` | 扫描完成，且存在达到或超过 `--fail-on` 阈值的 findings |
| `2` | 参数错误、文件不可读、JSON/YAML 解析失败或遇到明确拒绝的语法；**stdout 为空，不输出半成品 JSON** |

> 提示：若希望任何 `UNVERIFIED_*`（Warning）都导致非零退出码，请显式加 `--fail-on warning`；若只想要报告而不阻断流程，使用 `--fail-on never`（仍有退出码 0）。

### 5. 真实运行输出与验收测试

以下两段均来自本仓库正式样例的实际运行结果，未做手工改写；两次命令的预期退出码均为 **1**。

#### 5.1 样例一：OpenAPI 版本漂移（`tests/fixtures/openapi-drift/`）

覆盖：删除接口 `GET /legacy`、响应字段 `id` 从 `integer` 变为 `string`、`POST /users` 新增必填请求字段 `email`，以及响应新增可选字段 `displayName`。

```bash
node skills/api-drift-guard/scripts/scan.mjs --baseline tests/fixtures/openapi-drift/baseline.yaml --current tests/fixtures/openapi-drift/current.yaml
```

实际退出码：`1`；stderr 原文：

```text
API Drift Guard | overall risk: Breaking
Mode: openapi-to-openapi
Counts: Breaking=3, Warning=0, Info=1 (total 4)
Coverage: operationsInBaseline=3, operationsInCurrent=2, sharedOperations=2
[Breaking] GET /legacy | OPERATION_REMOVED | Endpoint operation was removed.
[Breaking] GET /users/{id} response 200 (application/json).id | TYPE_CHANGED | Type changed from 'integer' to 'string'.
[Breaking] POST /users body (application/json).email | REQUEST_REQUIRED_FIELD_ADDED | New required request field added.
[Info] GET /users/{id} response 200 (application/json).displayName | RESPONSE_OPTIONAL_FIELD_ADDED | New response field added.
```

#### 5.2 样例二：OpenAPI vs TypeScript（`tests/fixtures/openapi-ts-drift/`）

覆盖：显式 `map.json` 映射、字段类型不匹配（`age`）、可选/必填不一致（`name`）、枚举集合差异（`status`），以及**顺序不同但集合相同不误报**（`role`，不出现在 findings 中）。

```bash
node skills/api-drift-guard/scripts/scan.mjs --openapi tests/fixtures/openapi-ts-drift/openapi.yaml --ts tests/fixtures/openapi-ts-drift/types.ts --map tests/fixtures/openapi-ts-drift/map.json
```

实际退出码：`1`；stderr 原文：

```text
API Drift Guard | overall risk: Breaking
Mode: openapi-to-ts
Counts: Breaking=1, Warning=2, Info=0 (total 3)
Coverage: openapiSchemas=1, matchedTypeScriptTypes=1, missingTypeScriptTypes=0, totalTypeScriptDeclarations=1
[Breaking] OrderResponse (OrderDto).age | TYPE_CHANGED | Type changed from 'integer' to 'string'.
[Warning] OrderResponse (OrderDto).name | REQUIREDNESS_MISMATCH | Requiredness differs: OpenAPI required, TypeScript optional.
[Warning] OrderResponse (OrderDto).status | ENUM_VALUES_MISMATCH | OpenAPI enum and TypeScript literal/enum values differ.
```

#### 5.3 一键验收测试

零依赖验收脚本位于 [`tests/run-tests.mjs`](tests/run-tests.mjs)，使用 Node 内置 `node:test` 与 `assert/strict`：

```bash
node --test tests/run-tests.mjs
# 也可以直接运行：node tests/run-tests.mjs
```

阶段 3 实测结果：退出码 `0`，TAP 汇总为 `# tests 6`、`# pass 6`、`# fail 0`（断言覆盖精确 findings 数、`overallRisk`、规则 code、退出码 0/1/2、连续两次运行 stdout/stderr 字节级一致、递归 `$ref` 以及 `UNVERIFIED_*` 兜底）。

### 6. 类型与分级速查

- `integer`（OpenAPI）与 `number`（TS）：在模型对比模式下兼容（TS 无整数原语）；在 OpenAPI 版本对比中按请求/响应收窄或放宽处理。
- `nullable`（`null` 可取值）≠ 字段可省略：Python `Optional[T]` 不保证在 OpenAPI 中变成非必填（取决于 Pydantic 版本与默认值），详见 [`type-alignment.md`](skills/api-drift-guard/references/type-alignment.md)。
- 请求侧与响应侧极性相反：请求新增必填字段/可选变必填/接受枚举值减少倾向 Breaking；响应删字段/必填变可选/类型变化倾向 Breaking，而响应枚举新增值属于 Warning（前端 switch/联合类型可能未覆盖）。
- 独立 Schema 对 TS 模型模式不知道该模型用于请求还是响应，因此 `?` 与 `required` 差异统一报 `REQUIREDNESS_MISMATCH`（Warning），需结合接口方向人工判断。

### 7. 局限性与人工复核清单

以下内容不能仅凭脚本结论自动下最终判断，建议在合并或同步代码前逐项确认：

1. **受限 YAML 子集**：内置零依赖解析器支持常见的块级映射/序列、单行 flow 数组/对象、引号/普通标量与块描述字符串；不支持 YAML 锚点（`&`）、别名（`*`）、合并键（`<<`）、自定义标签、多文档流或 Tab 缩进（会拒绝并报退出码 2）。包含这些语法的 OpenAPI 请先用已有工具导出为 JSON，或改用官方解析器转换后再扫描。
2. **`UNVERIFIED_*` 不是“通过”**：`UNVERIFIED_TYPE` / `UNVERIFIED_CONSTRUCT` 表示类型无法完整比对（已能确认的同级字段仍会列出）。默认 `--fail-on breaking` 不会因此报错，必须人工查看或改用 `--fail-on warning`。
3. **外部 `$ref` 未解析**：仅支持文档内部 `#/...` 指针。引用其他本地/远程 YAML 文件的 `$ref` 会被标记为 `UNVERIFIED_TYPE`；请先 bundle 成单文件 OpenAPI。
4. **OpenAPI 组合与非单类型**：非空对象组合的 `allOf` 之外，一般性的 `oneOf` / `anyOf`（除简化的 `T | null` 结构外）、多类型 `type` 数组均属于未验证或受限场景，需人工核对分支结构。
5. **TypeScript 高级类型**：泛型声明或 `Partial<T>`、`Pick<T, K>`、`Record<K, V>` 复杂嵌套、`keyof`、`typeof`、映射类型、元组、`Date`、跨文件导入未本地声明的类型、类/方法签名不在确定性完整覆盖范围内；外部类型会落入 `UNVERIFIED_TYPE`。同理，TS 属性上的方法签名会触发 `UNVERIFIED_CONSTRUCT`。
6. **映射遗漏与多余 TS 类型**：模式 B 从 OpenAPI schemas 出发匹配 TS，未映射或 TS 端额外定义的模型不会作为接口差异报错（`coverage` 会显示声明总数，需结合业务确认哪些类型属于对外契约）。
7. **鉴权、Header、Cookie、校验规则细节**：当前重点比对参数存在性、必填性、请求/响应 Schema、枚举、格式和可空性；复杂 `securitySchemes` 鉴权流程、`readOnly`/`writeOnly` 业务语义、`minLength`/`pattern`/`minimum` 数值约束变化等需另行人工复核。
8. **微服务/多环境契约来源**：确认你选中的 baseline 确实代表线上/服务端真实契约，避免拿前端 mock 文件互相比较得出“假一致”。
9. **GitHub 发布卫生**：推送公开仓库前，确认工作区日志 `.workbuddy/memory/2026-12-25.md` **未被纳入 Git 提交**。本仓库 `.gitignore` 已忽略整个 `.workbuddy/` 目录，但若曾被 `git add -f` 或提前追踪，仍需执行 `git rm --cached .workbuddy/memory/2026-12-25.md` 清除索引，并用 `git ls-files` 复核。

---

## English Documentation

### 1. Purpose and Capabilities

`api-drift-guard` detects frontend-backend API contract drift: field additions/removals, type mismatches, optional/required changes, enum differences, nullability changes, and endpoint/status-code changes. A deterministic script produces a graded report first; an agent explains it and only drafts synchronization patches after explicit user confirmation.

- **Mode A — OpenAPI version diff**: `--baseline` + `--current` compares two OpenAPI/Swagger versions.
- **Mode B — OpenAPI vs TypeScript**: `--openapi` + `--ts` (optional `--map`) compares named OpenAPI schemas against local TypeScript `interface`, `type`, or `enum` declarations.
- **Hallucination guardrails**: findings come only from parsed inputs. Unsupported constructs become `UNVERIFIED_*` warnings; unparseable or rejected inputs exit with code `2` and never masquerade as a clean report.
- Full rules: [`skills/api-drift-guard/references/type-alignment.md`](skills/api-drift-guard/references/type-alignment.md).

### 2. MVP Boundaries and Safety Red Lines

- **Out of scope**: web dashboard, cloud sync, automated pull requests, automated git commits, and direct Pydantic/Python source parsing (export OpenAPI from Pydantic/FastAPI first).
- **Read-only inspection**: never modify business source code, `package.json`, or lockfiles during inspection; never run `npm install`, `git commit`, or `git push` on the user's behalf.
- **Report before patch**: patches are drafted only after explicit confirmation, and applying any patch requires a separate explicit confirmation.

### 3. Installation

#### 3.0 Download prebuilt packages (no CLI required)

GitHub Releases hosts prebuilt packages generated by GitHub Actions from the repository source after passing the acceptance suite:

- **Latest release page**: <https://github.com/zedlvz/api-drift-guard/releases/latest>
- **Direct `.zip` download**: <https://github.com/zedlvz/api-drift-guard/releases/download/v0.1.0/api-drift-guard.zip>
- **Direct `.skill` download**: <https://github.com/zedlvz/api-drift-guard/releases/download/v0.1.0/api-drift-guard.skill>
- **SHA-256 checksums**: <https://github.com/zedlvz/api-drift-guard/releases/download/v0.1.0/SHA256SUMS.txt>

The `.zip` and `.skill` files have identical contents (extracting yields `api-drift-guard/` containing `SKILL.md`, `scripts/`, `references/`, and `LICENSE`). After extracting, copy the whole `api-drift-guard/` folder into your agent's skills directory (see 3.2 for common targets).

#### 3.1 `npx skills add` (verified end-to-end against the published public repo)

The repository shorthand and `--skill` / `--agent` flags below **were verified end-to-end against the public `zedlvz/api-drift-guard` repository on Node.js v22.23.2**: the CLI cloned the repo, copied the full skill directory (including `scripts/` and `references/`) into `.agents/skills/api-drift-guard/`, and generated `skills-lock.json`. Flags and target paths for other agents still depend on your installed CLI version.

```bash
# Requires Node.js >= 22.20 for the public `skills` installer itself; repo is already published.
npx skills add zedlvz/api-drift-guard --skill api-drift-guard --agent claude-code

# User-level (global) install, non-interactive
npx skills add zedlvz/api-drift-guard --skill api-drift-guard --agent codex --global -y

# Direct tree URL form (standard example; not separately tested here)
npx skills add https://github.com/zedlvz/api-drift-guard/tree/main/skills/api-drift-guard
```

Notes:

1. The external `skills` installer documents a Node.js `>=22.20` requirement; the bundled `api-drift-guard` scanner itself only needs Node.js `>=18` and zero npm packages.
2. The installer writes skill directories in the target project and may maintain `skills-lock.json`. If your business repository forbids any tool-managed writes, install in an isolated directory first or copy manually.
3. `npx` downloads and executes an external npm package. Pin/review the CLI version in controlled environments, or use manual installation below.

#### 3.2 Manual Copy (no installer, fully predictable)

Copy the **entire `skills/api-drift-guard/` directory** — including `scripts/` and `references/`, never just `SKILL.md` — so that the final path is `<skills-dir>/api-drift-guard/SKILL.md`.

| Agent / Client | Project-level target | User-level target | Recommendation |
|---|---|---|---|
| Claude Code | `.claude/skills/api-drift-guard/` | `~/.claude/skills/api-drift-guard/` | Copy whole folder |
| Codex / Cursor and clients using the shared convention | `.agents/skills/api-drift-guard/` | `~/.agents/skills/api-drift-guard/` | Copy whole folder |
| CodeBuddy | `.codebuddy/skills/api-drift-guard/` | `~/.codebuddy/skills/api-drift-guard/` | Copy whole folder |
| WorkBuddy | `.workbuddy/skills/api-drift-guard/` | `~/.workbuddy/skills/api-drift-guard/` | Prefer manual copy (do not assume a `workbuddy` `--agent` ID in `skills` CLI) |

Check your client version's official docs if it uses a custom skills directory.

macOS / Linux / Git Bash:

```bash
SOURCE_DIR=/path/to/api-drift-guard-repo
mkdir -p .claude/skills
cp -R "$SOURCE_DIR/skills/api-drift-guard" .claude/skills/
```

PowerShell:

```powershell
$SourceDir = "C:\path\to\api-drift-guard-repo"
New-Item -ItemType Directory -Force .workbuddy\skills | Out-Null
Copy-Item -Recurse "$SourceDir\skills\api-drift-guard" .workbuddy\skills\
```

### 4. Usage

#### 4.1 Triggering the Skill in an Agent

Example prompts (metadata covers Chinese and English trigger terms such as `联调报错`, `接口不一致`, `OpenAPI drift`, and `API contract check`):

- "联调报错，帮我对比 openapi.yaml 和 src/api/types.ts 看看是不是接口不一致，只出报告不改代码。"
- "Run an OpenAPI drift / API contract check on api/old.yaml vs api/current.yaml. Report Breaking/Warning/Info findings first; do not edit source files or package.json."

#### 4.2 Running the Deterministic Scanner Directly

Requires Node.js **18+** and no npm dependencies. From this repository root:

**Mode A — Baseline vs current OpenAPI/Swagger (JSON or YAML):**

```bash
node skills/api-drift-guard/scripts/scan.mjs \
  --baseline path/to/old-openapi.yaml \
  --current path/to/new-openapi.json
```

**Mode B — OpenAPI schemas vs frontend TypeScript:**

```bash
# Match by identical schema/type names
node skills/api-drift-guard/scripts/scan.mjs \
  --openapi path/to/openapi.yaml \
  --ts path/to/types.ts

# Explicit name mapping: OpenAPI schema name -> TypeScript declaration name
node skills/api-drift-guard/scripts/scan.mjs \
  --openapi tests/fixtures/openapi-ts-drift/openapi.yaml \
  --ts tests/fixtures/openapi-ts-drift/types.ts \
  --map tests/fixtures/openapi-ts-drift/map.json
```

When the skill is installed under an agent directory, replace `skills/api-drift-guard/scripts/scan.mjs` with `<skill-dir>/scripts/scan.mjs`.

| Flag | Description |
|---|---|
| `--baseline <file>` / `--current <file>` | Mode A required pair; do not mix with Mode B flags |
| `--openapi <file>` / `--ts <file>` | Mode B required pair; do not mix with Mode A flags |
| `--map <file.json>` | Optional JSON object mapping OpenAPI schema names to TypeScript names (Mode B only) |
| `--fail-on <threshold>` | Exit-1 threshold: `breaking` (default) \| `warning` \| `info` \| `never` |
| `--json-out <file>` | Also write JSON report to a path whose parent directory already exists |
| `--summary-out <file>` | Also write text summary to a path whose parent directory already exists |
| `--help` / `-h` | Print help and exit `0` |

Output streams and exit codes:

- **stdout**: machine-readable JSON only (`summary`, `coverage`, `findings`).
- **stderr**: human-readable summary (or fatal error details on exit `2`).

| Exit code | Meaning |
|---|---|
| `0` | Scan succeeded with no findings at or above `--fail-on` (Warning-only results exit `0` under the default `breaking` threshold) |
| `1` | Scan succeeded and findings met or exceeded `--fail-on` |
| `2` | Bad arguments, unreadable input, invalid JSON/YAML, or explicitly rejected syntax; **stdout is empty** |

Use `--fail-on warning` to fail CI on `UNVERIFIED_*` warnings as well, or `--fail-on never` to generate non-blocking reports.

### 5. Verified Demo Output and Acceptance Tests

Both outputs below are verbatim from running the committed fixtures; both commands exit with code **1** as expected.

#### 5.1 OpenAPI-to-OpenAPI Drift (`tests/fixtures/openapi-drift/`)

```bash
node skills/api-drift-guard/scripts/scan.mjs --baseline tests/fixtures/openapi-drift/baseline.yaml --current tests/fixtures/openapi-drift/current.yaml
```

Actual exit code: `1`; stderr:

```text
API Drift Guard | overall risk: Breaking
Mode: openapi-to-openapi
Counts: Breaking=3, Warning=0, Info=1 (total 4)
Coverage: operationsInBaseline=3, operationsInCurrent=2, sharedOperations=2
[Breaking] GET /legacy | OPERATION_REMOVED | Endpoint operation was removed.
[Breaking] GET /users/{id} response 200 (application/json).id | TYPE_CHANGED | Type changed from 'integer' to 'string'.
[Breaking] POST /users body (application/json).email | REQUEST_REQUIRED_FIELD_ADDED | New required request field added.
[Info] GET /users/{id} response 200 (application/json).displayName | RESPONSE_OPTIONAL_FIELD_ADDED | New response field added.
```

#### 5.2 OpenAPI-to-TypeScript Drift (`tests/fixtures/openapi-ts-drift/`)

`role` has the same enum set in a different order and intentionally produces **zero** findings; the three real mismatches are reported.

```bash
node skills/api-drift-guard/scripts/scan.mjs --openapi tests/fixtures/openapi-ts-drift/openapi.yaml --ts tests/fixtures/openapi-ts-drift/types.ts --map tests/fixtures/openapi-ts-drift/map.json
```

Actual exit code: `1`; stderr:

```text
API Drift Guard | overall risk: Breaking
Mode: openapi-to-ts
Counts: Breaking=1, Warning=2, Info=0 (total 3)
Coverage: openapiSchemas=1, matchedTypeScriptTypes=1, missingTypeScriptTypes=0, totalTypeScriptDeclarations=1
[Breaking] OrderResponse (OrderDto).age | TYPE_CHANGED | Type changed from 'integer' to 'string'.
[Warning] OrderResponse (OrderDto).name | REQUIREDNESS_MISMATCH | Requiredness differs: OpenAPI required, TypeScript optional.
[Warning] OrderResponse (OrderDto).status | ENUM_VALUES_MISMATCH | OpenAPI enum and TypeScript literal/enum values differ.
```

#### 5.3 Run the Acceptance Suite

[`tests/run-tests.mjs`](tests/run-tests.mjs) uses only Node built-ins (`node:test` and `node:assert/strict`):

```bash
node --test tests/run-tests.mjs
# Equivalent direct invocation: node tests/run-tests.mjs
```

Verified result in stage 3: exit code `0` with TAP summary `# tests 6`, `# pass 6`, `# fail 0`.

### 6. Manual Review Checklist and Limitations

Review these items manually before treating a report as merge-ready:

1. **Restricted YAML subset**: zero-dependency YAML support covers standard block maps/sequences, single-line flow arrays/objects, quoted/plain scalars, and block description strings. Anchors (`&`), aliases (`*`), merge keys (`<<`), custom tags, multi-document YAML, and tab indentation are rejected with exit `2`. Pre-convert such specs to JSON with a full YAML parser first.
2. **`UNVERIFIED_*` semantics**: `UNVERIFIED_TYPE` and `UNVERIFIED_CONSTRUCT` are explicit Warnings, not passes. Default `--fail-on breaking` returns exit `0` for Warning-only runs; use `--fail-on warning` to gate on them.
3. **External `$ref`**: only local `#/...` pointers are resolved. External file/URL `$ref` values become `UNVERIFIED_TYPE`. Bundle specs into one file before scanning.
4. **OpenAPI unions/composition**: general `oneOf`/`anyOf` (beyond simplified nullable forms), non-object `allOf` members, and multi-type `type` arrays are not fully modeled; inspect branches manually.
5. **Advanced TypeScript**: generic declarations/instantiations (`Partial<T>`, `Pick<...>`), `keyof`, `typeof`, mapped types, tuples, `Date`, method signatures, and external types not declared in the same file are unsupported or unverified. `integer` maps to TS `number` in model mode, while TS `Date` requires string wire formats to be reviewed separately.
6. **Standalone model polarity**: OpenAPI-vs-TS compares named schemas without endpoint request/response context, so optionality mismatches are graded Warning (`REQUIREDNESS_MISMATCH`). Also check `coverage` — extra TS-only models are not reported as endpoint drift.
7. **Pydantic `Optional` nuance**: `Optional[T]` permits `None` but does not always mean an omitted key in OpenAPI unless a default exists. Check `required` vs `nullable` separately.
8. **Validation constraints and auth semantics**: numeric/string constraints (`minimum`, `pattern`, `minLength`), `readOnly`/`writeOnly` intent, and complex `securitySchemes` flows are outside the core deterministic checks and need review.
9. **Authoritative source**: verify that your baseline represents the real backend contract rather than comparing two mocks or stale exports.

---

## GitHub 发布前检查 / Pre-publish Checklist

1. **仓库初始化与远程地址（已完成）**：仓库已初始化 Git、绑定 `origin` 并发布到 [github.com/zedlvz/api-drift-guard](https://github.com/zedlvz/api-drift-guard)；README 中的真实仓库地址已填写，`npx skills add` 已实测通过。后续若更换仓库名或技能目录结构，需同步更新 README 并重测安装命令。
   Done: git is initialized, `origin` is set to https://github.com/zedlvz/api-drift-guard, README points to the real repository, and `npx skills add zedlvz/api-drift-guard` has passed an end-to-end install test. Re-test if the repo name or skill path ever changes.
2. **日志不纳入提交（关键项）**：`.gitignore` 已忽略整个 `.workbuddy/` 目录，但发布前仍须运行以下命令确认它未被追踪或暂存：
   Verify the local daily log is neither tracked nor staged:

   ```bash
   git status --short --ignored
   git check-ignore -v .workbuddy/memory/2026-12-25.md
   git ls-files -- .workbuddy/memory/2026-12-25.md   # 必须无输出 / must print nothing
   ```

   若发现已被追踪，先执行 `git rm --cached .workbuddy/memory/2026-12-25.md`（保留本地文件，只移出索引）。If tracked, remove it from the Git index only with `git rm --cached`.
3. **提交内容最小且完整**：提交中应只包含 `README.md`、`LICENSE`、`.gitignore`、`.github/workflows/**`、`skills/api-drift-guard/**`、`tests/**`，不包含本地测试报告、私有 OpenAPI 契约或密钥。
4. **依赖与锁文件红线**：确认仓库没有因安装/测试意外生成或修改 `package.json`、`package-lock.json`、`yarn.lock`、`pnpm-lock.yaml`（若你主动使用 `skills` CLI 产生了 `skills-lock.json`，决定是否作为示例提交而非混入无关业务仓库）。
5. **复跑测试与可选规范校验**：运行 `node --test tests/run-tests.mjs`（预期退出码 `0`）。如本地可安装官方工具，再运行 `skills-ref validate ./skills/api-drift-guard`（本工作区未安装该工具，本次未运行它）。
6. **许可证与署名**：`LICENSE` 当前版权行为 `Copyright (c) 2026 api-drift-guard contributors`，发布前可按需改为你的组织/个人署名。

## License

[MIT](LICENSE)
