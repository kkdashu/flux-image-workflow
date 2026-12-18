# 工作流说明

本文按实际使用顺序说明 `flux-image-workflow` 的第二阶段 CLI。所有 MFLUX 调用均使用参数数组且 `shell: false`，不会把用户路径、提示词或参数拼进 shell。

## 1. 检查本地模型与两个 MFLUX 命令

默认资源：

```text
模型 preset：flux2-klein-4b-q4
模型目录：models/flux2-klein-4b-q4/
文生图命令：mflux-generate-flux2
编辑命令：mflux-generate-flux2-edit
```

如果模型位于别处：

```bash
export FLUX_WORKFLOW_MODEL_DIR=/absolute/path/to/flux2-klein-4b-q4
```

如果 MFLUX 位于独立虚拟环境：

```bash
export FLUX_WORKFLOW_MFLUX_TEXT_BIN=/absolute/path/to/venv/bin/mflux-generate-flux2
export FLUX_WORKFLOW_MFLUX_EDIT_BIN=/absolute/path/to/venv/bin/mflux-generate-flux2-edit
```

旧变量 `FLUX_WORKFLOW_MFLUX_BIN` 仍可同时覆盖两个命令，但两个专用变量优先。

运行只读诊断：

```bash
bun run cli doctor
bun run cli doctor --json
```

`doctor` 分别报告两个可执行文件、模型 preset 与目录、项目磁盘可用空间和系统总内存。它不会下载模型权重。缺哪个命令就给出对应的 `FLUX_WORKFLOW_MFLUX_TEXT_BIN` 或 `FLUX_WORKFLOW_MFLUX_EDIT_BIN` 修复建议；模型缺失时给出 `FLUX_WORKFLOW_MODEL_DIR` 或默认目录建议。

## 2. 查看帮助与风格

```bash
bun run cli --help
bun run cli gen -h
bun run cli help gen
bun run cli style list
bun run cli style show ghibli
```

顶层与所有子命令帮助均为中文。`--help` 与 `-h` 在所有命令可用；`help <命令> [子命令]` 是等价入口。子命令名不支持缩写，仅 `generate` 作为 `gen` 的兼容别名保留。

长参数支持唯一前缀：

```text
--sty -> --style
--char -> --character
--st  -> 歧义，候选 --steps、--style
```

有歧义时不会猜测。短参数必须单独写，`-si` 这样的合并形式会被拒绝；`-h` 永远表示帮助，`-H` 表示 `--height`。

画风 preset 只保存纯视觉风格：

- `cartoon`：粗描边、平涂、硬边阴影。
- `cel-shaded`：兼容 ID，经典赛璐璐平涂。
- `ghibli`：明亮手绘水粉背景与干净赛璐璐主体。

画风不再绑定原照片中的人物或物体。编辑模式会统一附加“保留原主体、姿势、构图和关键物体”的约束。

## 3. 准备角色与配方（可选）

角色配置：

```text
characters/alice/character.json
characters/alice/alice-reference.png
characters/alice/alice-style.safetensors
```

```json
{
  "id": "alice",
  "name": "Alice",
  "identityPrompt": "A silver-haired adult with round glasses and a teal coat.",
  "defaultStyle": "ghibli",
  "references": ["alice-reference.png"],
  "defaults": {
    "seed": 17,
    "width": 768,
    "height": 1024,
    "steps": 3,
    "guidance": 0.5
  },
  "lora": ["alice-style.safetensors:0.6"]
}
```

管理命令：

```bash
bun run cli character new new-character
bun run cli character list
bun run cli character show alice
bun run cli character validate alice
```

`character new` 只创建带空 `identityPrompt` 的骨架，不覆盖已有文件，也不编造内容。`validate` 检查身份描述、默认画风、参考图、默认参数和 LoRA。角色目录中的私有文件被 Git 忽略。

配方位于 `presets/recipes/<name>.json`，例如：

```json
{
  "id": "night-walk",
  "name": "Night Walk",
  "style": "ghibli",
  "prompt": "A detective walking home",
  "scene": "a wet neon street",
  "action": "walking slowly",
  "emotion": "alert and thoughtful",
  "camera": "wide shot",
  "defaults": {
    "size": "portrait",
    "seed": 5
  }
}
```

```bash
bun run cli gen --recipe night-walk
```

显式命令行字段覆盖配方与角色默认值。角色 `references` 在没有显式 `--input` 时作为编辑输入；显式 `--input` 覆盖这些参考图。显式 `--lora` 同样覆盖角色/配方中的默认 LoRA。

## 4. Dry-run 精确检查

文生图不需要 `-i`：

```bash
bun run cli gen -p "a quiet coastal town at sunrise" --dry-run
bun run cli gen -p "a quiet coastal town at sunrise" --dry-run --json
```

图生图/多参考编辑传一个或多个 `-i`：

```bash
bun run cli gen -i materials/source/photo.png -s ghibli --dry-run
bun run cli gen -i materials/source/photo.png -i materials/references/ref.png -s cartoon --dry-run
```

dry-run 会：

1. 加载 defaults、模型、画风、角色与配方。
2. 解析全部输入并校验文件可读。
3. 决定 `text` 或 `edit` 模式。
4. 组装最终提示词。
5. 构造确定性 MFLUX argv 与过滤后环境。
6. 打印人类摘要或 JSON；不创建 run 目录，也不执行 MFLUX。

默认参数：

```text
--model <absolute-model-directory>
--base-model flux2-klein-4b
--prompt <final-prompt>
--width 1024 --height 1344
--steps 4 --guidance 1.0 --seed 42
--low-ram --make-conf
--output output.png
```

编辑模式在 `--base-model` 后追加：

```text
--image-paths <p1> <p2> ...
```

文生图必须有内容描述之一：`--prompt`、`--prompt-file`、`--scene/--action/--emotion/--camera`、`--instruction`、`--character` 或 `--recipe`。仅传画风会得到明确中文错误。图生图允许纯画风以兼容旧用法，但 dry-run 和 `artifact.json` 会记录提示。

## 5. 真实生成

```bash
bun run cli gen -p "a lighthouse at dawn"
bun run cli gen -i materials/source/photo.png -s cartoon
bun run cli gen -c alice --scene "a quiet park" --action "walking"
```

运行前解析出的名称若未显式给出，会依次尝试角色 ID、主体描述、配方 ID、画风 ID，生成 1-64 位合法 slug。真实 run 目录总是另加 UTC 时间戳，例如 `runs/20261218T100000000Z-alice/`。

真实运行在启动 MFLUX 前写入：

- `request.json`（schema v2）
- `command.json`（schema v2）
- `prompt.txt`
- `hashes.json`（schema v2）

执行后写入：

- `run.log`
- 输出图片（默认 `output.png`）
- `mflux.metadata.json`（若 MFLUX 写出侧车）
- `artifact.json`（schema v2）

`request.json` 记录：

- `mode`: `text` 或 `edit`
- `inputs`: 每个输入的绝对路径与 SHA-256
- `character`: 角色身份、参考图哈希、默认值与 LoRA 快照，或 `null`
- `recipe`: 配方 ID 与路径快照，或 `null`
- `style`: ID、preset 路径、名称与完整 prompt 快照
- `fields`: `prompt/scene/action/emotion/camera/instruction`
- `prompt`: 最终完整提示词
- `model`: 模型身份、`commands.text`、`commands.edit` 和本次解析的 `resolvedExecutable`
- `lora` 与 `options`（包含尺寸、seed、steps、guidance、quantize 等）

`hashes.json` 同时保留旧字段 `inputSha256` 与新数组 `inputSha256s`，方便旧工具读取。

失败不会删除 run 目录。启动错误、非零退出码、信号中止或成功退出但未生成输出，都会写入 `artifact.json` 并返回退出码 1；已有清单、日志与部分输出保留。

## 6. 批量与变量矩阵

```bash
bun run cli batch jobs/example.json
bun run cli batch jobs/example.json --dry-run
bun run cli batch jobs/example.json --json
```

兼容格式：

```json
[
  { "prompt": "text job", "style": "cartoon" },
  { "input": "materials/source/photo.png", "style": "ghibli" }
]
```

新格式：

```json
{
  "defaults": { "style": "cartoon", "seed": 42 },
  "matrix": {
    "scene": ["a studio", "a park"],
    "seed": [1, 2]
  },
  "jobs": [
    { "prompt": "A portrait", "name": "portrait" },
    {
      "input": "materials/source/photo.png",
      "name": "edit",
      "style": "ghibli",
      "matrix": { "camera": ["wide shot", "close up"] }
    }
  ]
}
```

合并顺序是 defaults、job、matrix 组合。顶层矩阵应用于 jobs；job 自己的矩阵可覆盖对应维度。所有组合先解析和预检，再开始执行。任一组合失败不会阻止后面的组合，最终摘要写入 `runs/<timestamp>-batch-<suffix>.json`；任一失败则批次退出码为 1。

## 7. 查看、筛选、比较与清理

```bash
bun run cli run show <run-id>
bun run cli run list
bun run cli run list --fail --limit 10
bun run cli run list --status succeeded --style ghibli --character alice
bun run cli run diff <run-a> <run-b>
```

`run show` 只读取保存的清单，不要求原输入文件仍存在。v1 与 v2 都会被归一化显示；`--json` 输出原始 `request.json` 与 `artifact.json`。

`run diff` 比较：

- prompt 与模式
- 模型、模型 base 与本地模型路径
- 画风与角色
- 宽高、seed、steps、guidance
- 输入 SHA-256 数组
- 输出 SHA-256

清理安全规则：

```bash
bun run cli run clean                         # 只预览
bun run cli run clean --failed                # 只预览失败 run
bun run cli run clean --failed --yes          # 真正删除
bun run cli run clean --older-than 7d --yes   # 真正删除 7 天前 run
```

不传 `--yes` 永远不会删除；同时传 `--dry-run` 与 `--yes` 时仍只预览。未传 `--failed` 或 `--older-than` 时目标为全部 run 目录。

## 8. 重放、批准与图库

```bash
bun run cli replay <run-id> --dry-run
bun run cli replay <run-id>
bun run cli approve <run-id> --note "keep"
bun run cli gallery --out outputs/gallery/latest
```

重放只读取来源 run 的 `command.json` 与 `request.json`，不读取当前 preset。新 run 使用新目录，但保持原可执行文件、原 argv、原过滤后环境与原输出相对路径。旧 v1 run 重放后写 schema v2 清单，记录 `replayedFrom` 与 `legacySourceSchemaVersion: 1`。

批准前重新检查输出大小与 SHA-256；不一致、失败 run 或已有批准目录都会拒绝。图库只引用本地 run 输出，不复制图片，也不覆盖已有 `index.html`。

## 可复现性边界

- CLI 不下载模型权重、不训练或修改 LoRA。
- 模型权重、私有素材、角色配置、run 产物、批准与图库均被 Git 忽略。
- `command.json` 只保留 preset 过滤后的环境变量，不写完整进程环境。
- 当前 preset 或模型配置的后续修改不会影响已保存 run 的重放。
- MFLUX 版本探测是带 5 秒超时的尽力探测；探测失败不会丢弃成功输出。
- 测试使用 fake MFLUX，不下载模型；真实端到端推理需要本机模型与两个 MFLUX 命令。
