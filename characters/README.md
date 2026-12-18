# 角色（Characters）

在 `characters/<id>/character.json` 保存可复用的角色身份、默认画风、参考图、默认生成参数与可选 LoRA。角色目录中的配置和图片属于私有本地状态，除本 README 外均被 Git 忽略。

最小配置字段：

```json
{
  "id": "alice",
  "name": "Alice",
  "identityPrompt": "A silver-haired adult with round glasses and a teal coat.",
  "defaultStyle": "ghibli",
  "references": ["alice-reference.png"],
  "defaults": { "size": "portrait", "seed": 17 },
  "lora": ["alice-style.safetensors:0.6"]
}
```

参考图路径相对 `characters/<id>/` 解析。运行 `bun run cli character new <id>` 可创建不编造身份描述的最小骨架，再使用 `character list`、`character show <id>` 和 `character validate <id>` 管理。

不要提交个人图片、角色配置或 LoRA 文件。
