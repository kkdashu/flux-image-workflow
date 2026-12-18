# 配方（Recipes）

配方把可复用的内容字段、风格、角色和默认参数组合到一个 JSON 文件中。文件名即配方 ID，例如 `presets/recipes/portrait-park.json` 对应 `--recipe portrait-park`。

命令行显式参数始终覆盖配方值。配方中引用的私有图片仍只保留在本地，不应提交到 Git。

最小示例：

```json
{
  "id": "portrait-park",
  "name": "公园人像",
  "style": "ghibli",
  "prompt": "一位自然站立的成年人",
  "scene": "午后安静的公园",
  "action": "轻松散步",
  "emotion": "平静愉悦",
  "camera": "中景，平视",
  "defaults": {
    "size": "portrait",
    "seed": 42
  }
}
```
