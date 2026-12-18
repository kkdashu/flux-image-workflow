# 项目结构

```text
flux-image-workflow/
  package.json
  bun.lock
  tsconfig.json
  README.md
  AGENTS.md
  .gitignore
  src/
    cli.ts
    commands/
      approve.ts
      batch.ts
      character.ts
      doctor.ts
      gallery.ts
      generate.ts
      replay.ts
      run-show.ts
      run.ts
      style.ts
    lib/
      args.ts
      assets.ts
      config.ts
      hash.ts
      help.ts
      manifest.ts
      mflux.ts
      prompt.ts
      run-store.ts
  presets/
    defaults.json
    models/
      flux2-klein-4b-q4.json
    recipes/
      README.md
      portrait-park.json
    styles/
      cartoon.json
      cel-shaded.json
      ghibli.json
  characters/
    README.md
  inputs/
    README.md
  materials/
    README.md
    source/
    references/
    results/
  models/
    flux2-klein-4b-q4/
  runs/
    .gitkeep
  jobs/
    example.json
  outputs/
    approved/
      .gitkeep
    gallery/
  tests/
    fixtures/
      fake-mflux.ts
      sample-input.svg
    cli.test.ts
    helpers.ts
    manifest.test.ts
    prompt.test.ts
    run-commands.test.ts
  docs/
    project-structure.md
    workflow.md
```

## 运行时与私有目录

- `models/`：本地模型目录，整体被 Git 忽略。默认解析 `models/flux2-klein-4b-q4/`，可用 `FLUX_WORKFLOW_MODEL_DIR` 覆盖。
- `materials/source/`：私有原图。
- `materials/references/`：私有参考图。
- `materials/results/`：本地结果素材。
- `inputs/`：旧版输入目录，除 README 外忽略。
- `characters/`：私有角色配置与参考图，除 README 外忽略。
- `runs/`：每次生成的 run 目录与批次摘要 JSON，除 `.gitkeep` 外忽略。
- `outputs/approved/`：经哈希校验的批准快照，除 `.gitkeep` 外忽略。
- `outputs/gallery/`：默认静态联系表输出目录，被 Git 忽略。

## 命令职责

- `src/cli.ts`：顶层中文帮助、命令分发、`help <command> [subcommand]` 映射与统一错误退出码。
- `src/commands/generate.ts`：`gen` / `generate` 参数解析、角色/配方默认值合并、文生图/编辑分流、多种子展开、preflight、MFLUX 执行与 v2 run 写入。
- `src/commands/doctor.ts`：只读检查两个 MFLUX 命令、模型、磁盘、内存及 JSON 输出。
- `src/commands/style.ts`：`style list` 与 `style show`。
- `src/commands/character.ts`：角色列表、查看、校验与最小骨架创建。
- `src/commands/batch.ts`：旧/新批次格式、`defaults`、笛卡尔 `matrix`、全量预检、顺序执行与批次摘要。
- `src/commands/run.ts`：`run show/list/diff/clean` 及 v1/v2 统一展示。
- `src/commands/run-show.ts`：保留的兼容导出，指向 `run.ts` 的 `runShowCommand`。
- `src/commands/replay.ts`：仅依赖保存的 `request.json` + `command.json` 重放，支持 v1/v2 来源。
- `src/commands/approve.ts`：输出大小/SHA-256 完整性校验与不可覆盖批准。
- `src/commands/gallery.ts`：静态 HTML 联系表，图片使用相对路径引用原始 run 输出。

## 库职责

- `src/lib/args.ts`：统一参数解析器；唯一长前缀解析、歧义候选、短参数精确匹配、重复值/数组与位置参数规则。
- `src/lib/help.ts`：全部中文帮助文本，与参数解析器保持字段一致。
- `src/lib/config.ts`：项目根解析、defaults/style/model 加载、角色与配方解析及校验、本地模型路径解析。
- `src/lib/mflux.ts`：按模式解析可执行文件、构造文生图/编辑 argv、过滤环境变量、无 shell 进程执行与版本探测。
- `src/lib/prompt.ts`：画风、主体、角色身份、内容字段、附加指令与编辑一致性约束的确定性模板。
- `src/lib/manifest.ts`：v1/v2 request、command、hashes、artifact 与 approval 类型及 JSON 读写。
- `src/lib/run-store.ts`：读取 `runs/`、归一化 v1/v2 记录、列表摘要与安全输出路径解析。
- `src/lib/assets.ts`：slug/run ID 校验、自动 slug 化、唯一 run 目录分配、输入文件解析与元数据侧车捕获。
- `src/lib/hash.ts`：流式文件 SHA-256 与文本 SHA-256。

## 预设格式

- `presets/defaults.json`：全局宽度、高度、seed 与默认输出文件名。
- `presets/models/<id>.json`：模型 ID、本地目录、`command`（编辑命令）、`textCommand`（文生图命令）、base model、steps、guidance、low RAM、make-conf 与预设环境变量。
- `presets/styles/<id>.json`：纯画风提示词，不包含绑定原照片的具体人物或物体。
- `presets/recipes/<id>.json`：可复用内容字段、画风、可选角色、输入、defaults 与 LoRA 组合。
- `characters/<id>/character.json`：私有的角色身份、默认风格、参考图、默认参数与 LoRA。

## Run 产物

每次真实运行至少包含：

- `request.json`：schema v2 完整请求快照。
- `command.json`：可执行文件、精确 argv、过滤后环境、cwd 与输出参数。
- `prompt.txt`：最终完整提示词。
- `hashes.json`：`inputSha256`、`inputSha256s` 与 `promptSha256`。
- `run.log`：MFLUX stdout、stderr 与启动错误。
- `artifact.json`：状态、退出码、耗时、输出大小/SHA-256、MFLUX 版本、错误与警告。
- 输出图片；成功时通常还有 `mflux.metadata.json`。

旧 v1 run 保持原样即可读取。重放 v1 来源时，新 run 写 schema v2 并记录 `legacySourceSchemaVersion: 1`。当前预设文件可以继续修改；已保存 run 的重放不会读取它们。
