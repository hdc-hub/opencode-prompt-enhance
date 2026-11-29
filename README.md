# 提示词改写器（opencode-prompt-enhance）

一个用于 [OpenCode](https://opencode.ai) Desktop 的 GUI 插件。它在输入框上方提供「增强提示词」按钮（同时支持快捷键 `Cmd/Ctrl+Shift+E` 和 `/enhance` 斜杠命令），把用户输入的草稿提示词改写成更清晰、更具体、结构更完整的版本，并回填到输入框供确认后发送。

## 功能

- 在 Composer 上方显示「增强提示词」Pill；增强中可点击取消
- 成功后显示「恢复原文」，可一键还原
- 支持中文、英文及混合语言，保持输入语言一致
- 保留代码块、命令、文件路径、报错信息等内容原文
- 使用 OpenCode 免费模型，失败时按顺序自动回退到下一个免费模型
- 临时会话调用，不污染会话历史、不自动发送

## 安装与构建

```bash
npm install
npm run build
```

构建产物为 `dist/gui-experimental.cjs`。

在 OpenCode 的全局配置 `~/.config/opencode/opencode.json` 中添加：

```jsonc
{
  "plugins": [
    {
      "package": "/path/to/opencode-prompt-enhance",
      "options": {
        "models": ["opencode/hy4-flash-free"],
        "maxInputChars": 8000,
        "targetChars": 800
      }
    }
  ]
}
```

配置变更后重启 OpenCode Desktop（或等待插件自动重载）即可。

## 配置选项

| 选项 | 说明 | 默认值 |
|---|---|---|
| `models` | 增强用模型列表，按顺序尝试，失败自动切换下一个 | 内置 OpenCode 免费模型列表 |
| `maxInputChars` | 允许输入的最大字符数 | 8000 |
| `targetChars` | 期望的改写后长度；设为 0 时按输入长度自动计算 | 800 |

## 源码结构

- `src/gui.tsx`：GUI 插件入口，负责命令、Pill、状态与输入回填
- `src/提示词改写器.ts`：元提示词模板与结果清理逻辑
- `src/index.ts`：Server 端最小入口，提供稳定插件 id
- `src/icons/sparkle.svg`：Pill 图标
- `vite.config.ts`：使用 `@opencode/plugin/gui/vite` 预设打包 GUI 插件

## 许可证

未指定许可证，使用前请自行评估。
