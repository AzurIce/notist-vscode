# Notist for Visual Studio Code

[Notist](https://github.com/AzurIce/notist) 的 VS Code 扩展，提供语法高亮、`notist lsp` 语言服务与基于 `notist/evaluateDocument` + `@notist/html-wasm` 的实时侧边预览。扩展不捆绑 Notist CLI。

## 功能

- **语法高亮**：支持 `.not`（Notist Code）和 `.nmd` / `.notmd`（Notist Markdown，复用内置 Markdown 语法并注入 Notist 语法高亮，不干扰普通 Markdown 与代码块）。
- **LSP 语言服务**：接入 `notist lsp`，支持全库增量诊断、悬停、定义跳转、引用查找、跨文件重命名、补全、签名提示、语义高亮、Quick Fix 与文档/工作区符号。
- **实时侧边预览**：
  - 命令 **Notist: Open Preview**（`Ctrl+Shift+V` / `Cmd+Shift+V`）与 **Notist: Open Preview to the Side**（`Ctrl+K V` / `Cmd+K V`），编辑器右上角提供预览按钮（含 `Notist.toml` 的工作区也会对 `.md` 显示）。
  - 实时渲染未保存内容；出错时顶部提示并保留上一次有效渲染结果。
  - 编辑关联的 `.not` 模块时，预览保持锁定在当前文档并自动刷新。
  - 支持双向滚动同步、点击预览跳源码、工作区相对图片加载、锚点/本地链接跳转与自定义 Web Components 动态加载。

## 属性注解

文档注解以行首的 `@!` 开始，元素注解使用 `@`。两者都支持 Unit、Tuple 和具名结构体，以及显式 `Data` 字典和 `{ ... }` 简写。

```nmd
@!meta.Agent { human: true }
@!{ title: "Guide" }
@Data { id: "intro" }
# Introduction

@Wide@Tag("rust")@{ class: "hi" }**示例** 和 [文档](https://example.org)。
```

裸类型名需要独立成行或紧接行内目标。邮箱、`联系 @Alice`、`中文@Tag(1)` 和转义的 `\@Tag(1)` 保留正文样式。扩展使用 TextMate 语法，离线时也能高亮注解和 `.not` 内容字面量中的 Markdown。

## 安装与使用

1. 安装启用了 `lsp` feature（默认启用）的 `notist` CLI，并确保它在 PATH 中（或在设置里指定 `notist.server.path`）。
2. 从 [GitHub Releases](https://github.com/AzurIce/notist-vscode/releases) 下载 `dev-build` 或正式版的 `.vsix` 安装，或在本地执行 `bun run package` 打包。

- 打开 `.not` / `.nmd` / `.notmd` 会自动启动 LSP。
- 普通 `.md` / `.markdown` 默认保留内置 Markdown 关联：可在语言模式中切换为 **Notist Markdown** 以启用完整 LSP，或在含 `Notist.toml` 的项目中直接点击右上角预览按钮打开 Notist 预览。
- 未受信任的工作区仅提供语法高亮，不启动 CLI；Remote SSH / WSL / Dev Container 中需将扩展与 CLI 均安装在远端。
- 日志与通信追踪可在 **输出 → Notist** 中查看，必要时执行 **Notist: Restart Language Server**。

## 常用设置

| 设置 | 默认值 | 说明 |
| --- | --- | --- |
| `notist.server.path` | `"notist"` | `notist` 可执行文件路径（非 shell 命令） |
| `notist.server.args` | `["lsp"]` | 传给 CLI 的参数，例如 `["lsp", "--config", "/path/to/Notist.toml"]` |
| `notist.trace.server` | `"off"` | LSP 通信日志级别（`off` / `messages` / `verbose`） |
| `notist.preview.debounceMs` | `150` | 编辑后重渲预览的防抖毫秒数 |
| `notist.preview.scrollPreviewWithEditor` | `true` | 编辑器滚动同步预览 |
| `notist.preview.scrollEditorWithPreview` | `true` | 预览滚动同步编辑器 |
| `notist.preview.clickToSource` | `true` | 点击预览块跳转到对应源码位置 |
| `notist.preview.mathMode` | `"raw"` | 预览数学输出模式（`raw` / `html`） |

## 开发与发布

使用 Nix（`nix develop` / `direnv allow`）或 [Bun](https://bun.sh/)：

```sh
bun install
bun run build
bun test
bun run package
```

- 同步上游 `@notist/html-wasm` 产物：`bun run sync:wasm`（默认读取 `../notist/bindings/wasm/dist`）。
- 将 `VSCODE_MARKDOWN_GRAMMAR` 设为 VS Code 自带的 `extensions/markdown-basics/syntaxes/markdown.tmLanguage.json` 的完整路径后运行 `bun test`，可同时检查 Markdown 注入、链接和代码块。
- 调试：在 VS Code 中打开本仓库按 `F5`，配合 `bun run watch`。
- 真实编辑器测试：`VSCODE_EXECUTABLE=/path/to/code-electron NOTIST_BIN=/path/to/notist bun run test:editor`。
- **CI / VSIX 发布**：
  - 推送到 `main`（或手动触发 **Actions → Release**）会自动构建并更新滚动预发布版 [`dev-build`](https://github.com/AzurIce/notist-vscode/releases/tag/dev-build)（`notist-vscode-dev.vsix`）。
  - 推送与 `package.json` 版本一致的 `v*` tag（如 `v0.1.0`）会发布正式 GitHub Release。
  - 所有 PR 与 push 均由 CI 执行检查、测试并打包 VSIX。
