import type { CommandContext } from "./config.ts";

export function printTopHelp(context: CommandContext): void {
  context.stdout(`${topHelpText()}\n`);
}

export function topHelpText(): string {
  return [
    "flux-image-workflow：本地、可复现的 FLUX.2 Klein 图像生成与编辑 CLI",
    "",
    "用法:",
    "  bun run cli <命令> [选项]",
    "",
    "核心命令:",
    "  bun run cli gen (别名 generate)  自动选择文生图或图生图/多参考编辑",
    "  bun run cli doctor               检查模型、两个 MFLUX 命令、磁盘和内存",
    "  bun run cli style                列出或查看纯画风预设",
    "  bun run cli character            管理可复用角色配置与参考图",
    "  bun run cli batch <jobs.json>    顺序执行多个生成任务，支持 defaults 与矩阵",
    "  bun run cli run                  查看、筛选、比较、清理运行记录",
    "  bun run cli replay <run-id>      按保存的精确 argv 重放历史运行",
    "  bun run cli approve <run-id>     校验并批准成功输出",
    "  bun run cli gallery              生成引用本地图片的静态 HTML 联系表",
    "",
    "通用规则:",
    "  - 顶层和各子命令均可用 -h/--help；也可运行 bun run cli help <命令>。",
    "  - 支持唯一长前缀缩写，例如 --sty 等价于 --style；有歧义时会列出候选。",
    "  - 不支持子命令缩写（gen/generate 别名除外），也不支持 -si 这类合并短参数。",
    "  - gen 不传 -i/--input 时为文生图；传一个或多个 -i/--input 时为图生图/多参考编辑。",
    "",
    "常用示例:",
    "  bun run cli gen -p \"a quiet coastal town at sunrise\" --dry-run",
    "  bun run cli gen -i materials/source/photo.png -s ghibli",
    "  bun run cli gen -c alice --scene \"a sunlit park\" --action \"walking\"",
    "  bun run cli run list --fail --limit 10",
    "  bun run cli gallery --out outputs/gallery/latest",
    "",
    "运行 bun run cli help <命令> 查看详细中文帮助。",
  ].join("\n");
}

export function printGenHelp(context: CommandContext): void {
  context.stdout(`${genHelpText()}\n`);
}

export function genHelpText(): string {
  return [
    "用法: bun run cli gen [选项]",
    "别名: bun run cli generate [选项]",
    "",
    "模式:",
    "  无 -i/--input：文生图，调用 mflux-generate-flux2。",
    "  有一个或多个 -i/--input：图生图/多参考编辑，调用 mflux-generate-flux2-edit，",
    "    并以 --image-paths <p1> <p2> ... 传入全部输入。",
    "  角色配置中的 references 在没有显式 --input 时作为输入图片；显式 --input 会覆盖它们。",
    "  文生图必须有内容描述（prompt/prompt-file/内容字段/character/recipe）；图生图允许纯画风，"
      + "但会记录提示。",
    "",
    "常用示例:",
    "  bun run cli gen -p \"an orange cat sleeping in a sunny window\" --dry-run",
    "  bun run cli gen -i photo.png -s cartoon",
    "  bun run cli gen -i photo.png -i reference.png -s ghibli -n two-refs",
    "  bun run cli gen -c alice --scene \"rainy night street\" --action \"walking\"",
    "  bun run cli gen --recipe portrait-park --seed 7 --count 2",
    "  bun run cli gen -p \"a lantern by the sea\" --seeds 1,2,3",
    "",
    "内容与配置选项:",
    "  -s, --style <id>           画风 ID，默认 cartoon；优先级高于角色/配方默认画风",
    "  -i, --input <path>         输入图片路径，可重复；有一个或多个时进入编辑模式",
    "  -c, --character <id>       读取 characters/<id>/character.json 并注入身份、画风、参考图、默认值与 LoRA",
    "  --recipe <name>            读取 presets/recipes/<name>.json，组合内容字段、画风与默认参数",
    "  -p, --prompt <text>        主体描述；逐字写入最终提示词",
    "  --prompt-file <path>       从 UTF-8 文件读取主体描述；不能与 --prompt 同时使用",
    "  --scene <text>             场景描述",
    "  --action <text>            动作描述",
    "  --emotion <text>           情绪描述",
    "  --camera <text>            镜头/构图描述",
    "  --instruction <text>       附加编辑指令",
    "  -n, --name <slug>          运行名称，1-64 位小写字母、数字和单连字符；省略时自动生成",
    "",
    "模型与生成选项:",
    "  --model <preset-id>        模型 preset ID，默认 flux2-klein-4b-q4",
    "  --quantize <3|4|5|6|8>     向 MFLUX 传递 --quantize",
    "  --seed <n>                 单个非负整数种子，默认 42",
    "  --seeds <a,b,c>            多个逗号分隔种子；不能与 --seed 或 --count 同时使用",
    "  --count <n>                生成 1-100 个连续种子变体（seed, seed+1, ...）",
    "  -w, --width <px>           输出宽度，默认 1024",
    "  -H, --height <px>          输出高度，默认 1344",
    "  --size <mode>              portrait=1024x1344（默认）、landscape=1344x1024、square=1024x1024",
    "  --steps <n>                推理步数，默认 4",
    "  --guidance <n>             引导系数，默认 1.0",
    "  --lora <path:scale>        可选 LoRA 与缩放系数，可重复；本地路径会解析为绝对路径",
    "  -o, --output <file>        输出相对文件名，默认 output.png",
    "",
    "输出与帮助选项:",
    "  -d, --dry-run              只打印人类可读摘要和精确 JSON argv，不写文件、不执行 MFLUX",
    "  -q, --quiet                实际执行时抑制普通进度与摘要输出（错误仍写 stderr）",
    "  -j, --json                 dry-run 输出结构化 JSON；实际执行输出 results JSON 数组",
    "  -h, --help                 显示本帮助",
    "",
    "参数简写:",
    "  支持 --sty 这类唯一长前缀；例如 --st 同时匹配 --style 与 --steps，会报歧义并列出候选。",
    "  短参数只能单独使用，不支持 -si 合并；-h 保留给帮助，-H 表示 --height。",
    "",
    "默认值与优先级:",
    "  内置默认：模型 flux2-klein-4b-q4、画风 cartoon、1024x1344、seed 42、steps 4、guidance 1.0。",
    "  优先级（从低到高）：项目 defaults/模型 preset、角色 defaults/defaultStyle、配方、显式命令行参数。",
    "  --name 省略时依次从角色 ID、主体描述、配方 ID、画风 ID 生成合法 slug；run 目录另加 UTC 时间戳。",
    "",
    "环境变量:",
    "  FLUX_WORKFLOW_MFLUX_TEXT_BIN  覆盖文生图 MFLUX 可执行文件",
    "  FLUX_WORKFLOW_MFLUX_EDIT_BIN  覆盖图生图 MFLUX 可执行文件",
    "  FLUX_WORKFLOW_MFLUX_BIN       同时覆盖两种模式（兼容旧配置；专用变量优先）",
    "  FLUX_WORKFLOW_MODEL_DIR        覆盖本地模型目录",
    "  FLUX_WORKFLOW_ROOT             覆盖项目根目录",
    "  FLUX_WORKFLOW_DISABLE_PRESET_ENV=1  禁用模型 preset 的默认环境变量",
    "",
    "退出码:",
    "  0  成功（包括 dry-run、帮助和全部变体成功）",
    "  1  参数校验、文件检查、模型/命令检查或任一 MFLUX 运行失败",
  ].join("\n");
}

export function printDoctorHelp(context: CommandContext): void {
  context.stdout(`${[
    "用法: bun run cli doctor [选项]",
    "",
    "只读检查文生图与图生图 MFLUX 可执行文件、模型 preset、本地模型目录、",
    "项目所在磁盘可用空间和系统总内存；不会下载模型或运行推理。",
    "",
    "选项:",
    "  -j, --json  输出结构化诊断结果",
    "  -h, --help  显示本帮助",
    "",
    "退出码: 0 表示两个 MFLUX 命令和模型目录均可用；1 表示至少一项必需条件缺失。",
  ].join("\n")}\n`);
}

export function printStyleHelp(context: CommandContext): void {
  context.stdout(`${[
    "用法: bun run cli style <list|show> [参数]",
    "",
    "子命令:",
    "  style list               列出全部纯画风 preset",
    "  style show <style-id>    以 JSON 显示完整画风 preset",
    "",
    "选项:",
    "  -h, --help  显示本帮助",
    "",
    "子命令名不支持缩写。",
  ].join("\n")}\n`);
}

export function printStyleListHelp(context: CommandContext): void {
  context.stdout(`${[
    "用法: bun run cli style list [选项]",
    "",
    "列出 presets/styles/*.json 中的画风 ID、名称与说明。",
    "  -j, --json  输出 JSON 数组",
    "  -h, --help  显示本帮助",
  ].join("\n")}\n`);
}

export function printStyleShowHelp(context: CommandContext): void {
  context.stdout(`${[
    "用法: bun run cli style show <style-id> [选项]",
    "",
    "以 JSON 显示指定画风 preset 的完整字段。",
    "  -h, --help  显示本帮助",
  ].join("\n")}\n`);
}

export function printCharacterHelp(context: CommandContext): void {
  context.stdout(`${[
    "用法: bun run cli character <list|show|validate|new> [参数]",
    "",
    "角色配置位于 characters/<id>/character.json，参考图相对该目录解析。",
    "角色配置和图片属于私有本地状态，除 characters/README.md 外均被 Git 忽略。",
    "",
    "子命令:",
    "  character list                 列出已配置角色",
    "  character show <id>            显示角色 JSON",
    "  character validate <id>        检查身份描述、默认画风、参考图和 LoRA",
    "  character new <id>             创建不覆盖已有文件的最小骨架",
    "",
    "选项:",
    "  -h, --help  显示本帮助",
    "",
    "每个子命令都支持帮助；子命令名不支持缩写。",
  ].join("\n")}\n`);
}

export function printCharacterListHelp(context: CommandContext): void {
  context.stdout(`${[
    "用法: bun run cli character list [选项]",
    "  -j, --json  输出 JSON 数组",
    "  -h, --help  显示本帮助",
  ].join("\n")}\n`);
}

export function printCharacterShowHelp(context: CommandContext): void {
  context.stdout(`${[
    "用法: bun run cli character show <character-id>",
    "  -h, --help  显示本帮助",
  ].join("\n")}\n`);
}

export function printCharacterValidateHelp(context: CommandContext): void {
  context.stdout(`${[
    "用法: bun run cli character validate <character-id>",
    "校验字段、默认画风 preset、参考图文件、defaults 与 LoRA 路径。",
    "  -h, --help  显示本帮助",
  ].join("\n")}\n`);
}

export function printCharacterNewHelp(context: CommandContext): void {
  context.stdout(`${[
    "用法: bun run cli character new <character-id>",
    "创建 characters/<character-id>/character.json 最小骨架；不覆盖已有文件，",
    "也不会自动编造角色身份描述。",
    "  -h, --help  显示本帮助",
  ].join("\n")}\n`);
}

export function printBatchHelp(context: CommandContext): void {
  context.stdout(`${[
    "用法: bun run cli batch <jobs.json> [选项]",
    "",
    "任务文件支持旧格式纯数组、{ \"jobs\": [...] }，以及带顶层 defaults/matrix 的对象：",
    "  defaults  先与每个 job 合并，job 字段覆盖 defaults",
    "  matrix    可为 scene/action/emotion/camera/seed/style/width/height 等生成笛卡尔组合",
    "  每个 job 也可含自己的 matrix；矩阵组合覆盖该 job 的对应字段",
    "可同时包含无 input 的文生图 job 和带 input/inputs 的图生图 job。",
    "先预检全部组合；单项失败不会中止后续任务。批次摘要写入 runs/<timestamp>-batch-*.json。",
    "",
    "选项:",
    "  -d, --dry-run  预检并打印每个组合，不执行 MFLUX",
    "  -q, --quiet    抑制逐项进度输出",
    "  -j, --json     输出结构化批次结果",
    "  -h, --help     显示本帮助",
    "",
    "退出码: 0 表示全部成功；1 表示输入错误或至少一个组合失败。",
  ].join("\n")}\n`);
}

export function printRunHelp(context: CommandContext): void {
  context.stdout(`${[
    "用法: bun run cli run <show|list|diff|clean> [参数]",
    "",
    "子命令:",
    "  run show <run-id>             显示单次运行详情，兼容 v1 与 v2 清单",
    "  run list                      以简洁表格列出运行，可按状态/画风/角色筛选",
    "  run diff <run-a> <run-b>      比较 prompt、参数、模型、角色与输出哈希",
    "  run clean                     默认只预览；支持清理失败运行与按时间清理",
    "",
    "选项:",
    "  -h, --help  显示本帮助",
    "",
    "每个子命令都支持帮助；子命令名不支持缩写。",
  ].join("\n")}\n`);
}

export function printRunShowHelp(context: CommandContext): void {
  context.stdout(`${[
    "用法: bun run cli run show <run-id> [选项]",
    "  -j, --json  输出原始 request.json（存在 artifact 时一并输出）",
    "  -h, --help  显示本帮助",
  ].join("\n")}\n`);
}

export function printRunListHelp(context: CommandContext): void {
  context.stdout(`${[
    "用法: bun run cli run list [选项]",
    "  --status <status>        筛选 succeeded|failed|incomplete|invalid",
    "  --style <id>             按画风 ID 筛选",
    "  --character <id>         按角色 ID 筛选；none 表示无角色",
    "  --fail                   只显示 failed 运行",
    "  --limit <n>              最多显示最近 n 条",
    "  -j, --json               输出 JSON 数组",
    "  -q, --quiet              抑制空结果提示",
    "  -h, --help               显示本帮助",
  ].join("\n")}\n`);
}

export function printRunDiffHelp(context: CommandContext): void {
  context.stdout(`${[
    "用法: bun run cli run diff <run-a> <run-b> [选项]",
    "比较 prompt、生成参数、模型、画风、角色、输入与输出 SHA-256；兼容 v1/v2。",
    "  -j, --json  输出结构化差异",
    "  -h, --help  显示本帮助",
  ].join("\n")}\n`);
}

export function printRunCleanHelp(context: CommandContext): void {
  context.stdout(`${[
    "用法: bun run cli run clean [选项]",
    "默认始终为 dry-run，只列出将删除的 run 目录；只有同时传 --yes 才真正删除。",
    "",
    "  --failed             只选择 status=failed 的运行",
    "  --older-than <时长>  只选择早于该时长的运行，例如 30m、12h、7d、2w",
    "  --yes                确认执行删除（与 --dry-run 同时出现时仍只预览）",
    "  -d, --dry-run        强制预览",
    "  -j, --json           输出结构化清理计划",
    "  -q, --quiet          抑制空结果提示",
    "  -h, --help           显示本帮助",
    "",
    "未传 --failed 或 --older-than 时，目标是全部 run 目录。",
  ].join("\n")}\n`);
}

export function printReplayHelp(context: CommandContext): void {
  context.stdout(`${[
    "用法: bun run cli replay <run-id> [选项]",
    "读取历史 run 的 request.json 与 command.json，在全新目录中保留原始 argv、",
    "可执行文件和过滤后环境；不读取当前 preset，支持 v1 与 v2 来源。",
    "",
    "  -d, --dry-run  只打印计划与精确 argv",
    "  -q, --quiet    抑制成功摘要",
    "  -j, --json     输出结构化结果",
    "  -h, --help     显示本帮助",
  ].join("\n")}\n`);
}

export function printApproveHelp(context: CommandContext): void {
  context.stdout(`${[
    "用法: bun run cli approve <run-id> [选项]",
    "校验成功 artifact 的大小与 SHA-256 后，复制到 outputs/approved/<run-id>/；",
    "已有批准目录绝不覆盖。兼容 v1 与 v2 run。",
    "",
    "  --note <text>  可选批准备注",
    "  -h, --help     显示本帮助",
  ].join("\n")}\n`);
}

export function printGalleryHelp(context: CommandContext): void {
  context.stdout(`${[
    "用法: bun run cli gallery [选项]",
    "为 runs/ 中带输出的运行生成一个简单静态 HTML 联系表，图片使用相对路径本地引用。",
    "默认输出到 outputs/gallery/<timestamp>/index.html；已存在的 index.html 不会覆盖。",
    "",
    "  --out <dir>  指定输出目录（相对当前目录解析）",
    "  -h, --help   显示本帮助",
  ].join("\n")}\n`);
}
