import { mkdir, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { CliError, type CommandContext } from "../lib/config.ts";
import {
  hasHelp,
  helpOption,
  parseOptions,
  rejectUnexpectedPositionals,
} from "../lib/args.ts";
import {
  formatUtcTimestamp,
  isPathInside,
  pathExists,
} from "../lib/assets.ts";
import { printGalleryHelp } from "../lib/help.ts";
import { listRuns } from "../lib/run-store.ts";

export async function galleryCommand(
  args: string[],
  context: CommandContext,
): Promise<number> {
  const parsed = parseOptions(
    args,
    [{ name: "out", kind: "value", valueName: "dir" }, helpOption()],
    "gallery ",
  );
  if (hasHelp(parsed)) {
    printGalleryHelp(context);
    return 0;
  }
  rejectUnexpectedPositionals(parsed, "gallery ");

  const outDirectory = parsed.values.out
    ? resolve(context.cwd, parsed.values.out)
    : join(context.projectRoot, "outputs", "gallery", formatUtcTimestamp(new Date()));
  const runsRoot = resolve(context.projectRoot, "runs");
  const approvedRoot = resolve(context.projectRoot, "outputs", "approved");
  if (
    outDirectory === runsRoot ||
    outDirectory === approvedRoot ||
    isPathInside(runsRoot, outDirectory) ||
    isPathInside(approvedRoot, outDirectory)
  ) {
    throw new CliError(`--out 不能指向 runs/ 或 outputs/approved/ 内部：${outDirectory}`);
  }

  const indexFile = join(outDirectory, "index.html");
  if (await pathExists(indexFile)) {
    throw new CliError(`Gallery 已存在，拒绝覆盖：${indexFile}`);
  }

  const runs: Awaited<ReturnType<typeof listRuns>> = [];
  for (const run of await listRuns(context)) {
    if (
      run.summary.status === "succeeded" &&
      run.summary.outputPath !== null &&
      run.summary.outputSha256 !== null &&
      (await pathExists(run.summary.outputPath))
    ) {
      runs.push(run);
    }
  }
  runs.sort((a, b) => b.summary.runId.localeCompare(a.summary.runId));
  const cards = runs
    .map((run) => galleryCard(run, outDirectory))
    .join("\n");
  const html = renderGallery(htmlTitle(outDirectory), cards);

  await mkdir(outDirectory, { recursive: true });
  await writeFile(indexFile, html, { encoding: "utf8", flag: "wx" });
  context.stdout(`Gallery 已生成：${indexFile}\n`);
  context.stdout(`收录运行：${runs.length}\n`);
  return 0;
}

function galleryCard(
  run: Awaited<ReturnType<typeof listRuns>>[number],
  outDirectory: string,
): string {
  const item = run.summary;
  const outputPath = item.outputPath!;
  const relativeImage = relative(outDirectory, outputPath)
    .split(/[\\/]/)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  const prompt = item.prompt ?? "";
  const promptPreview = prompt.length > 260 ? `${prompt.slice(0, 257)}...` : prompt;
  return [
    '<article class="card">',
    `  <a class="image-link" href="${escapeHtml(relativeImage)}"><img src="${escapeHtml(relativeImage)}" alt="${escapeHtml(item.runId)}" loading="lazy"></a>`,
    '  <div class="meta">',
    `    <h2>${escapeHtml(item.runId)}</h2>`,
    `    <p class="spec">${escapeHtml(item.mode ?? "-")} · ${escapeHtml(item.styleId ?? "-")} · ${item.width ?? "?"}×${item.height ?? "?"} · seed ${item.seed ?? "?"}</p>`,
    `    <p class="spec">角色: ${escapeHtml(item.characterId ?? "(none)")} · 模型: ${escapeHtml(item.modelId ?? "-")}</p>`,
    `    <p class="prompt">${escapeHtml(promptPreview)}</p>`,
    `    <p class="hash">SHA-256: ${escapeHtml(item.outputSha256 ?? "-")}</p>`,
    '  </div>',
    '</article>',
  ].join("\n");
}

function renderGallery(title: string, cards: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <style>
    :root { color-scheme: light; --ink: #18201d; --muted: #5d7168; --paper: #f3f0e8; --line: #c9c4b8; --accent: #245b4a; }
    * { box-sizing: border-box; }
    body { margin: 0; background: var(--paper); color: var(--ink); font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; }
    header { padding: 28px clamp(18px, 4vw, 56px) 18px; border-bottom: 1px solid var(--line); background: #e8e4d9; }
    h1 { margin: 0 0 6px; font-size: 24px; letter-spacing: 0; }
    header p { margin: 0; color: var(--muted); font-size: 14px; }
    main { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 18px; padding: 22px clamp(18px, 4vw, 56px) 48px; }
    .card { border: 1px solid var(--line); border-radius: 6px; overflow: hidden; background: #faf8f2; }
    .image-link { display: block; aspect-ratio: 4 / 3; background: #d9d5ca; overflow: hidden; }
    img { width: 100%; height: 100%; object-fit: contain; display: block; }
    .meta { padding: 12px 14px 14px; }
    h2 { margin: 0 0 8px; font-size: 13px; line-height: 1.35; overflow-wrap: anywhere; }
    p { margin: 0 0 7px; }
    .spec { color: var(--muted); font-size: 12px; line-height: 1.4; }
    .prompt { font-size: 13px; line-height: 1.5; display: -webkit-box; -webkit-line-clamp: 5; -webkit-box-orient: vertical; overflow: hidden; }
    .hash { margin-top: 10px; padding-top: 9px; border-top: 1px solid var(--line); color: var(--accent); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 10px; overflow-wrap: anywhere; }
    .empty { grid-column: 1 / -1; padding: 36px 0; color: var(--muted); }
  </style>
</head>
<body>
  <header>
    <h1>${escapeHtml(title)}</h1>
    <p>静态本地联系表；图片通过相对路径引用，不复制也不修改原始 run 输出。</p>
  </header>
  <main>
${cards || '    <p class="empty">没有带成功输出的 run。</p>'}
  </main>
</body>
</html>
`;
}

function htmlTitle(outDirectory: string): string {
  const parts = outDirectory.split(/[\\/]/).filter(Boolean);
  return `FLUX Contact Sheet · ${parts.at(-1) ?? "gallery"}`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
