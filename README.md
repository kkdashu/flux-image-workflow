# flux-image-workflow

一个本地、可复现的 Bun CLI，统一封装 FLUX.2 Klein 4B Q4 的文生图与图生图/多参考编辑工作流。CLI 通过参数数组直接启动 MFLUX，不经过 shell；每次运行都会保存完整提示词、输入哈希、精确 argv、过滤后环境、MFLUX 元数据、输出哈希和执行日志，并支持严格重放、差异比较、清理、批准与静态图库。

仓库不下载模型权重、不自动训练 LoRA，也不包含 Web UI。模型、个人照片、角色素材、运行产物与批准文件均保留在本地并被 Git 忽略。

## 核心变化

- 主入口为 `gen`，同时保留 `generate` 作为兼容别名。
- 不传 `-i/--input` 时为文生图，调用 `mflux-generate-flux2`；传一个或多个 `-i/--input` 时为图生图/多参考编辑，调用 `mflux-generate-flux2-edit`。
- 内置默认值：模型 `flux2-klein-4b-q4`、画风 `cartoon`、尺寸 `1024x1344`、seed `42`、steps `4`、guidance `1.0`。
- 画风 preset 只描述视觉风格；角色身份在 `characters/<id>/character.json`，场景/动作/情绪/镜头等由内容字段或 `presets/recipes/<name>.json` 提供。
- 新运行使用 schema v2 清单；旧 v1 run 仍可被 `run show`、`run diff`、`run clean`、`run replay`、`approve` 和 `gallery` 读取。
- 顶层、命令组和全部子命令都提供中文帮助；支持唯一长前缀缩写与明确规定的短参数。

## 安装与本地前置条件

要求 Bun。安装依赖：

```bash
bun install
```

默认模型目录：

```text
models/flux2-klein-4b-q4/
```

可将模型放在别处并设置：

```bash
export FLUX_WORKFLOW_MODEL_DIR=/absolute/path/to/flux2-klein-4b-q4
```

MFLUX 需要两个可执行文件：

- 文生图：`mflux-generate-flux2`
- 图生图/多参考编辑：`mflux-generate-flux2-edit`

若它们位于未加入 `PATH` 的 Python 虚拟环境，可分别设置：

```bash
export FLUX_WORKFLOW_MFLUX_TEXT_BIN=/path/to/venv/bin/mflux-generate-flux2
export FLUX_WORKFLOW_MFLUX_EDIT_BIN=/path/to/venv/bin/mflux-generate-flux2-edit
```

旧的 `FLUX_WORKFLOW_MFLUX_BIN` 仍可作为两种模式的共同覆盖；模式专用变量优先。

运行只读诊断：

```bash
bun run cli doctor
bun run cli doctor --json
```

`doctor` 检查两个 MFLUX 命令是否可运行、模型目录是否存在、可用磁盘空间与系统总内存。任一必需项缺失时退出码为 1，并给出对应修复建议；它不会下载模型或执行推理。

## 中文帮助

```bash
bun run cli --help
bun run cli gen -h
bun run cli doctor -h
bun run cli style -h
bun run cli style list -h
bun run cli character -h
bun run cli batch -h
bun run cli run -h
bun run cli run show -h
bun run cli replay -h
bun run cli approve -h
bun run cli gallery -h
bun run cli help gen
bun run cli help run show
```

无参数或未知命令也会输出中文用法与可用命令。子命令名不支持缩写（仅 `gen` / `generate` 为兼容别名）。长参数支持唯一前缀，例如 `--sty` 等价于 `--style`；`--st` 会因同时匹配 `--style`、`--steps` 而报歧义并列出候选。短参数不能合并，`-si` 会被拒绝。

## 生成：`gen` / `generate`

### 自动分流

```bash
# 文生图
bun run cli gen -p "a quiet lighthouse at dawn"

# 单图编辑
bun run cli gen -i materials/source/photo.png -s ghibli

# 多参考编辑
bun run cli gen -i materials/source/photo.png -i materials/refs/character.png -s cartoon
```

文生图最终调用：

```text
mflux-generate-flux2
  --model <absolute-local-model-dir>
  --base-model flux2-klein-4b
  --prompt <final-prompt>
  --width 1024 --height 1344
  --steps 4 --guidance 1.0 --seed 42
  --low-ram --make-conf
  --output output.png
```

编辑模式使用 `mflux-generate-flux2-edit`，并在 `--base-model` 后传入：

```text
--image-paths <p1> <p2> ...
```

所有 MFLUX 参数都以独立数组元素传给 `spawn(..., { shell: false })`。

### 常用选项

| 选项 | 说明 |
| --- | --- |
| `-s, --style <id>` | 画风 ID，默认 `cartoon` |
| `-i, --input <path>` | 输入图片，可重复；有输入即进入编辑模式 |
| `-c, --character <id>` | 加载角色身份、默认画风、参考图、默认参数与 LoRA |
| `--recipe <name>` | 加载 `presets/recipes/<name>.json` 组合 |
| `-p, --prompt <text>` | 主体描述 |
| `--prompt-file <path>` | 从 UTF-8 文件读取主体描述，不能与 `--prompt` 同用 |
| `--scene/--action/--emotion/--camera` | 场景、动作、情绪、镜头字段 |
| `--instruction <text>` | 附加指令 |
| `-n, --name <slug>` | 运行名称；省略时自动生成合法 slug |
| `--model <preset-id>` | 模型 preset ID，默认 `flux2-klein-4b-q4` |
| `--quantize <3|4|5|6|8>` | 向 MFLUX 传递 `--quantize` |
| `--seed <n>` | 单个种子，默认 `42` |
| `--seeds <a,b,c>` | 多个种子；与 `--seed`、`--count` 互斥 |
| `--count <n>` | 连续生成 `n` 个种子变体（`seed`, `seed+1`, ...） |
| `-w, --width <px>` / `-H, --height <px>` | 显式宽度与高度 |
| `--size portrait|landscape|square` | `1024x1344` / `1344x1024` / `1024x1024` |
| `--steps <n>` / `--guidance <n>` | 推理步数与引导系数 |
| `--lora <path:scale>` | 可重复；本地路径解析为绝对路径，命令行值覆盖默认 LoRA |
| `-o, --output <file>` | 运行内安全相对输出路径，默认 `output.png` |
| `-d, --dry-run` | 打印摘要与精确 JSON argv，不写文件、不执行 |
| `-q, --quiet` | 实际执行时抑制普通摘要（错误仍写 stderr） |
| `-j, --json` | dry-run 或执行结果以 JSON 输出 |
| `-h, --help` | 详细中文帮助 |

### 默认值与优先级

优先级从低到高为：

1. `presets/defaults.json` 与模型 preset。
2. 角色的 `defaultStyle`、`defaults`、`references`、`lora`。
3. 配方中的内容字段、画风、输入、默认参数与 LoRA。
4. 显式命令行参数。

`--name` 省略时，依次尝试从角色 ID、主体描述、配方 ID、画风 ID 生成 slug；run 目录再附加 UTC 时间戳。中文主体描述无法生成 ASCII slug 时会回退到配方或画风 ID。

文生图必须有内容描述（`--prompt`、`--prompt-file`、内容字段、角色或配方）。图生图允许仅传画风以保持旧用法兼容，但会在 dry-run 与 `artifact.json` 中记录“纯画风图生图”的提示。

## 提示词组合

画风 preset（`cartoon`、`ghibli`、`cel-shaded`）只包含纯视觉风格，不再绑定儿童、藤架、冬装等原照片内容。最终提示词按固定模板组合：

- `Subject: ...`
- `Character identity: ...`
- `Scene/Action/Emotion/Camera: ...`
- `Additional instruction: ...`
- `Visual style: ...`
- 编辑模式附加通用一致性约束：保留原主体、姿势、构图和关键物体。

完整最终提示词同时写入 `prompt.txt`、`request.json` 和 MFLUX 的 `--prompt` 参数。

## 风格、角色与配方

查看画风：

```bash
bun run cli style list
bun run cli style show ghibli
```

角色配置位于 `characters/<id>/character.json`，参考图相对角色目录解析：

```json
{
  "id": "alice",
  "name": "Alice",
  "identityPrompt": "A silver-haired adult with round glasses and a teal coat.",
  "defaultStyle": "ghibli",
  "references": ["alice-reference.png"],
  "defaults": {
    "size": "portrait",
    "seed": 17,
    "steps": 3,
    "guidance": 0.5
  },
  "lora": ["alice-style.safetensors:0.6"]
}
```

管理命令：

```bash
bun run cli character list
bun run cli character show alice
bun run cli character validate alice
bun run cli character new new-character
```

`character new` 只生成最小骨架，不编造身份描述，也不覆盖已有文件。`characters/` 除 `README.md` 外均被 Git 忽略。

配方位于 `presets/recipes/<name>.json`，可组合内容字段、画风、角色和默认参数，示例见 `presets/recipes/portrait-park.json`：

```bash
bun run cli gen --recipe portrait-park
bun run cli gen --recipe portrait-park --scene "a quiet rooftop" --seed 8
```

命令行显式字段覆盖配方值。

## Dry-run、run 清单与 schema v2

```bash
bun run cli gen -p "a lantern by the sea" --dry-run
bun run cli gen -i tests/fixtures/sample-input.svg -s cartoon --dry-run
```

dry-run 不创建 run 目录、不执行 MFLUX，但会解析输入路径、模型 preset、默认值、角色/配方、最终提示词、过滤后环境与精确 argv。输出中的 `Argv: [...]` 是实际传给 MFLUX 的 JSON 数组。

每次真实生成都创建唯一的 `runs/<utc-timestamp>-<slug>/`，并写入 schema v2 清单：

- `request.json`：`mode`（`text`/`edit`）、`inputs`（路径+SHA-256）、角色快照、配方快照、画风快照、全部内容字段、最终 prompt、模型身份（含 text/edit 命令和本次解析的可执行文件）、LoRA、输出与有效选项。
- `command.json`：可执行文件、精确 argv、过滤后环境、cwd、输出参数。
- `prompt.txt`：完整最终提示词。
- `hashes.json`：`inputSha256` 兼容字段、`inputSha256s` 数组与 `promptSha256`。
- `run.log`：stdout、stderr 与启动错误。
- `mflux.metadata.json`：捕获到的 MFLUX 元数据侧车。
- `artifact.json`：状态、退出码、耗时、输出大小与 SHA-256、MFLUX 版本、错误与警告。

失败不会删除 run 目录，已有清单、日志和部分输出会保留。run 目录与批准目录均不会覆盖已有内容。

## 批量任务

```bash
bun run cli batch jobs/example.json
bun run cli batch jobs/matrix.json --dry-run --json
```

任务文件兼容旧格式（纯数组或 `{ "jobs": [...] }`），并新增：

```json
{
  "defaults": {
    "style": "cartoon",
    "seed": 42
  },
  "matrix": {
    "scene": ["a quiet park", "a rainy street"],
    "seed": [1, 2]
  },
  "jobs": [
    { "prompt": "A portrait of an adult", "name": "portrait" },
    { "input": "materials/source/photo.png", "name": "edit", "style": "ghibli" }
  ]
}
```

`defaults` 先与每个 job 合并，job 覆盖 defaults；`matrix` 生成笛卡尔组合并覆盖对应字段。每个 job 也可含自己的 `matrix`。全部组合先预检再依次执行，单项失败不会中止后续任务。摘要写入 `runs/<timestamp>-batch-<suffix>.json`，任一失败时批次退出码为 1。

## 运行管理

### 查看与筛选

```bash
bun run cli run show <run-id>
bun run cli run show <run-id> --json
bun run cli run list
bun run cli run list --fail --limit 10
bun run cli run list --status succeeded --style ghibli --character alice
```

`run list` 默认输出简洁表格，支持 `--status`、`--style`、`--character`（`none` 表示无角色）、`--fail`、`--limit` 与 `--json`。v1/v2 run 都可读取，不要求原输入图片仍存在。

### 比较

```bash
bun run cli run diff <run-a> <run-b>
bun run cli run diff <run-a> <run-b> --json
```

比较 prompt、模式、模型、画风、角色、参数、输入哈希与输出 SHA-256。

### 安全清理

```bash
bun run cli run clean                    # 默认只预览全部 run
bun run cli run clean --failed           # 预览失败 run
bun run cli run clean --failed --yes     # 真正删除失败 run
bun run cli run clean --older-than 7d --yes
```

默认永远是 dry-run，只有显式传 `--yes` 且未传 `--dry-run` 才删除目录。`--older-than` 支持 `30m`、`12h`、`7d`、`2w`。

### 重放

```bash
bun run cli replay <run-id> --dry-run
bun run cli replay <run-id>
```

重放只读取原 run 的 `command.json` 与 `request.json`，不重新加载当前 preset。新 run 使用全新目录并记录 `replayedFrom`；原始 argv、可执行文件和过滤后环境保持不变，cwd 改为新 run 目录。旧 v1 run 重放后写入新的 v2 清单，并标记 `legacySourceSchemaVersion: 1`。

### 批准

```bash
bun run cli approve <run-id> --note "keep for comparison"
```

仅成功且输出大小/SHA-256 与 `artifact.json` 一致的 run 可批准。输出、artifact 快照和 `approval.json` 写入 `outputs/approved/<run-id>/`；已有批准不会被覆盖。

### 静态图库

```bash
bun run cli gallery
bun run cli gallery --out outputs/gallery/latest
```

`gallery` 为所有成功 run 生成简单静态 HTML 联系表。图片用相对路径直接引用 `runs/<run-id>/...`，不复制或修改输出；已存在的 `index.html` 不会被覆盖，输出目录也不能位于 `runs/` 或 `outputs/approved/` 内。

## 环境变量

| 变量 | 说明 |
| --- | --- |
| `FLUX_WORKFLOW_MFLUX_TEXT_BIN` | 文生图 MFLUX 可执行文件 |
| `FLUX_WORKFLOW_MFLUX_EDIT_BIN` | 图生图 MFLUX 可执行文件 |
| `FLUX_WORKFLOW_MFLUX_BIN` | 兼容旧配置，同时覆盖两种模式 |
| `FLUX_WORKFLOW_MODEL_DIR` | 覆盖本地模型目录 |
| `FLUX_WORKFLOW_ROOT` | 覆盖项目根目录 |
| `FLUX_WORKFLOW_DISABLE_PRESET_ENV=1` | 禁用模型 preset 的默认环境变量 |

`command.json` 只记录模型 preset 相关的过滤后环境变量，不保存完整进程环境或凭据。

## 验证

```bash
bun test
bun run typecheck
bun run cli --help
bun run cli gen -h
bun run cli gen -p "a lighthouse at dawn" --dry-run
bun run cli gen -i tests/fixtures/sample-input.svg -s cartoon --dry-run
```

更完整的流程说明见 [docs/workflow.md](docs/workflow.md)，目录职责见 [docs/project-structure.md](docs/project-structure.md)。
