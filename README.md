# flux-image-workflow

一个围绕蒸馏版 FLUX.2 Klein 4B Q4 image-edit 模型和 MFLUX 的本地、固定、可复现 Bun CLI。它记录每次生成使用的完整参数、提示词、输入哈希、原始日志、MFLUX 元数据与输出哈希，并支持严格重放和人工批准。

本仓库不下载模型权重、不自动训练 LoRA，也不包含 Web UI。所有模型文件、个人照片和生成结果都应保留在本地，并被 Git 忽略。

## 固定模型与默认参数

| 项目 | 值 |
| --- | --- |
| 模型 preset | `flux2-klein-4b-q4` |
| 默认本地模型目录 | `models/flux2-klein-4b-q4/` |
| MFLUX base model | `flux2-klein-4b` |
| MFLUX 可执行文件 | `mflux-generate-flux2-edit` |
| steps | `4` |
| guidance | `1.0` |
| low RAM | `--low-ram`，启用 |
| confirmation output | `--make-conf`，启用 |
| 默认尺寸 | `1024 x 1344` |
| 默认 seed | `42` |
| 默认输出文件名 | `output.png` |
| preset 环境变量 | `HF_ENDPOINT=https://hf-mirror.com` |

CLI 会把本地模型目录解析成绝对路径后传给 MFLUX 的 `--model`。默认情况下目录相对于仓库根目录；也可用 `FLUX_WORKFLOW_MODEL_DIR` 覆盖。`--dry-run` 不需要模型目录真实存在，会显示预期绝对路径；`doctor` 和真实生成会在目录缺失时明确失败。

`HF_ENDPOINT` 的优先级是：当前进程环境 > 模型 preset 默认值。设置 `FLUX_WORKFLOW_DISABLE_PRESET_ENV=1` 可禁用 preset 的默认环境变量；进程中显式提供的 `HF_ENDPOINT` 仍会保留。

## 安装

要求 Bun。安装依赖：

```bash
bun install
```

把蒸馏版 Q4 模型文件放到被忽略的本地目录：

```text
models/flux2-klein-4b-q4/
```

模型目录只保留在本地，不会提交到 Git。

## 指向本地 MFLUX

MFLUX 可能安装在独立 Python 虚拟环境中，不在 `PATH` 里。使用环境变量指定可执行文件：

```bash
export FLUX_WORKFLOW_MFLUX_BIN=/absolute/path/to/python-venv/bin/mflux-generate-flux2-edit
```

如果该命令已经在 `PATH` 中，则不必设置覆盖变量。CLI 通过参数数组直接启动 MFLUX，不经过 shell。

先运行只读诊断：

```bash
bun run cli doctor
```

`doctor` 会打印 Bun 版本、解析后的 MFLUX 可执行文件及可运行状态、模型 preset、本地模型目录、可用磁盘空间和系统总内存。它不会下载或加载模型权重。模型或 MFLUX 缺失时会返回非零退出码并给出修复提示。

## 可用风格

主工作流使用两个稳定 ID：

- `cartoon`：粗描边、平涂色块、简化背景的经典赛璐璐卡通风格。
- `ghibli`：明亮蓝天积云、鲜绿草地、手绘水粉背景与干净赛璐璐人物。

保留 `cel-shaded` 作为旧的兼容 ID。查看全部风格和完整提示词：

```bash
bun run cli style list
bun run cli style show cartoon
bun run cli style show ghibli
```

## 生成前先使用 dry-run

`--dry-run` 会校验风格和输入路径、解析本地模型与默认值、计算确定性提示词并打印精确 argv，但不会创建 run 目录，也不会执行 MFLUX：

```bash
bun run cli generate \
  --style cartoon \
  --input tests/fixtures/sample-input.svg \
  --name cartoon-dry-run \
  --dry-run
```

输出中的 `Argv: [...]` 是实际传给 MFLUX 的 JSON 数组，每个元素对应一个独立参数，不依赖 shell 转义。

## 本地素材约定

私有素材放在：

```text
materials/
  source/       # 原始照片，例如 original-photo.png
  references/   # 风格或角色参考图
  results/      # 之前的本地生成图
  images/       # 可选的历史素材目录
```

`materials/` 下的图片、`inputs/` 下的输入、`characters/` 下的角色素材、模型文件、run 产物和批准文件都被 `.gitignore` 忽略。不要强制提交个人图片或模型权重。

## 正常生成

使用本地素材直接运行：

```bash
bun run cli generate --style cartoon --input materials/source/original-photo.png --name cartoon-test
bun run cli generate --style ghibli --input materials/source/original-photo.png --name ghibli-test
```

常用覆盖参数：

```bash
bun run cli generate \
  --style ghibli \
  --input materials/source/original-photo.png \
  --name ghibli-custom \
  --seed 42 \
  --width 1024 \
  --height 1344 \
  --steps 4 \
  --guidance 1.0
```

还可使用 `--model <preset-id>` 选择其他模型 preset，或用 `--instruction <text>` 在风格基础提示词之后追加确定性的补充说明。默认提示词不会被修改。

每次真实运行都会创建唯一的 `runs/<utc-timestamp>-<slug>/`，并在启动 MFLUX 前写入：

- `request.json`：解析后的输入、风格、模型和生成选项。
- `command.json`：可执行文件、精确 argv、过滤后的环境变量、cwd 和输出参数。
- `prompt.txt`：最终执行提示词。
- `hashes.json`：输入图片与提示词的 SHA-256。

执行后还会写入：

- `run.log`：MFLUX stdout/stderr 与启动错误。
- `output.png`：成功生成的输出。
- `mflux.metadata.json`：从 MFLUX 生成的侧车文件（例如 `output.metadata.json`）移动而来。
- `artifact.json`：状态、退出码、起止时间、耗时、输出大小与 SHA-256、MFLUX 版本、模型/风格 preset 身份、输入/提示词哈希、错误与警告。

失败时不会删除 run 目录，已有的清单、日志和部分输出都会保留，CLI 返回非零退出码。

## 查看、重放与批准

查看保存的 run（即使原始输入图片已经删除）：

```bash
bun run cli run show <run-id>
```

先 dry-run 重放，再真实重放：

```bash
bun run cli replay <run-id> --dry-run
bun run cli replay <run-id>
```

重放只读取原 run 的 `command.json` 和 `request.json`，不会读取当前 preset，因此后续修改 preset 不会改变旧 run 的命令。新 run 会创建独立目录并记录 `replayedFrom`。保存的 `--output` 是相对 run cwd 的 `output.png`，所以重放会执行完全相同的 argv，但输出到新目录，不会覆盖原 run。

批准成功且输出存在的 run：

```bash
bun run cli approve <run-id> --note "approved for local collection"
```

批准会校验输出大小和 SHA-256，把输出、`artifact.json` 快照和带备注的 `approval.json` 写入 `outputs/approved/<run-id>/`。已有批准不会被覆盖。

## 批量生成

示例任务文件位于 `jobs/example.json`。运行：

```bash
bun run cli batch jobs/example.json
```

批量文件可以是任务数组，也可以是 `{ "jobs": [...] }`。CLI 会先解析并预检整个文件，再按顺序执行；单个任务失败后仍继续后续任务，并把每个任务的 run ID、状态和错误写入 `runs/<timestamp>-batch-<suffix>.json`。任一任务失败时退出码非零。

## 开发验证

```bash
bun test
bun run typecheck
bun run cli --help
bun run cli generate --style cartoon --input tests/fixtures/sample-input.svg --name cartoon-dry-run --dry-run
bun run cli generate --style ghibli --input tests/fixtures/sample-input.svg --name ghibli-dry-run --dry-run
```

测试使用 fake MFLUX 可执行文件，不下载模型，也不执行真实推理。更完整的流程说明见 [docs/workflow.md](docs/workflow.md)，目录职责见 [docs/project-structure.md](docs/project-structure.md)。
