# 提示词改写器（opencode-prompt-enhance）

一个用于 [OpenCode](https://opencode.ai) Desktop 的 GUI 插件。它在输入框右上角提供「增强提示词」按钮（同时支持快捷键 `Cmd/Ctrl+Shift+E` 和 `/enhance` 斜杠命令），把用户输入的草稿提示词改写成更清晰、更具体、结构更完整的版本，并回填到输入框供确认后发送。

## 功能

- 在输入框右上角显示「增强提示词」；增强中可点击取消
- **新建对话（草稿页）的第一条输入同样可用**，不必先发送一次
- 成功后显示「恢复原文」（同样在右上角），可一键还原
- 支持中文、英文及混合语言，保持输入语言一致
- 保留代码块、命令、文件路径、报错信息等内容原文
- 默认使用 OpenCode 免费模型，失败时按顺序自动回退到下一个免费模型
- 临时会话调用，不污染会话历史、不自动发送
- 所有改动都在插件内部，不依赖也不修改 OpenCode 自身的配置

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

> **关于回退**：`models` 一旦配置就完全覆盖内置列表，只有列表里的模型会按顺序尝试。若只配了一个模型，它失败后不会再回退到其他模型；想启用回退，请把多个模型都写进 `models`。同理，不配置 `models` 时才会使用内置的免费模型列表。

## 源码结构

- `src/gui.tsx`：GUI 插件入口，负责命令、Pill、草稿页按钮、状态与输入回填
  - 草稿页（新建对话）宿主不渲染插件 Pill 行，因此由插件自行注入一个等价按钮
  - 该按钮使用纯 DOM + `MutationObserver` 实现，不依赖 Solid 的 effect 调度
  - Pill 与草稿按钮的位置由插件自带的 CSS 控制
- `src/提示词改写器.ts`：元提示词模板与结果清理逻辑
- `src/index.ts`：Server 端最小入口，提供稳定插件 id
- `src/icons/sparkle.svg`：Pill 图标
- `vite.config.ts`：使用 `@opencode/plugin/gui/vite` 预设打包 GUI 插件

## 已知限制

- Pill 位置靠 CSS 匹配 pill 的 `aria-label`（即各状态的 `title` 文案）来定位本插件自己的 Pill。**如果修改了 `src/gui.tsx` 里 `pill.*.title` 的文案，或新增了语言，需要同步更新 `styles` 中对应的选择器**，否则该状态的 Pill 会回到默认位置。
- 草稿页按钮只读取和改写输入框里的纯文本；输入框中已附加的文件/图片等不会参与改写。

## 许可证

未指定许可证，使用前请自行评估。
