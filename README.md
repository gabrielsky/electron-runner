# Git Desktop Runner

一个面向 **Windows / macOS** 的常驻 Electron Git 项目启动面板：

- **添加本地 Git 目录（支持扫描下一级前端目录）**：支持点击选择、直接将文件夹拖入窗口（macOS 还支持直接拖到顶部菜单栏图标上），自动识别 Git 分支、未提交状态，并同时扫描仓库根目录与直接下一级子目录（如 `frontend/`、`web/`、`admin/`）中的 `package.json` 脚本；命中多个前端目录时可在卡片内直接切换工作目录，配置自动持久化保存。
- **一键常用操作**：
  - **更新源码**：在仓库根目录执行 `git pull` 并自动刷新分支与子目录脚本信息
  - **安装依赖**：在选中的前端工作目录执行 `pnpm i`
  - **启动 / 重启**：在选中的前端工作目录执行 `pnpm run <script>`，也支持配置自定义启动命令
  - **停止**：彻底终止整个子进程树（Windows 使用 `taskkill /T /F`，macOS/Linux 使用独立进程组 `SIGTERM/SIGKILL`），不残留端口占用
  - **辅助功能**：实时日志面板（子目录任务自动带目录前缀）、打开当前工作目录、在当前工作目录打开终端（Windows PowerShell / macOS Terminal）
- **分平台最佳常驻体验（不占任务栏 / Dock）**：
  - **macOS（默认菜单栏弹窗 + 全局快捷键）**：`app.dock.hide()` + `LSUIElement: true` 隐藏 Dock 与 `Cmd+Tab`；左键点击顶部菜单栏图标或按全局快捷键（默认 `⌘⌥G`，支持自定义）即可在当前空间及全屏 App 上方弹出面板，点击外部或按 `Esc` 自动收起；支持一键「钉住」为置顶悬浮查看实时日志，菜单栏图标旁实时显示运行中项目数，右键打开管理菜单；自动解析登录 Shell `PATH`（兼容 Homebrew / pnpm / nvm / volta）。
  - **Windows（默认永久固定在桌面）**：`skipTaskbar` + Win32 `WS_EX_TOOLWINDOW` 隐藏任务栏与 `Alt+Tab`；`GWLP_HWNDPARENT` 绑定桌面宿主（`Progman`/`WorkerW`）+ `WM_SYSCOMMAND` 防护，按 `Win + D` 显示桌面依然固定在桌面。
  - 双端均支持在「菜单栏/托盘弹窗」「置顶悬浮」「贴在桌面」三种模式间自由切换，并支持锁定位置与大小、调节透明度、自定义全局快捷键与开机自启。

## 窗口模式与快捷键

| 能力 | macOS | Windows |
| --- | --- | --- |
| 默认模式 | 菜单栏弹窗（点击外部 / `Esc` 自动收起） | 贴在桌面（`Win+D` 不最小化） |
| 呼出 / 隐藏快捷键 | 默认 `⌘⌥G`（设置面板支持自定义或禁用） | 默认 `Ctrl+Alt+G`（设置面板支持自定义或禁用） |
| 菜单栏 / 托盘交互 | 左键开关面板、右键管理菜单、支持拖入文件夹 | 左键切换/前置窗口、右键管理菜单 |
| 一键钉住 | 标题栏图钉按钮在「菜单栏弹窗 / 置顶悬浮」间无缝切换 | 标题栏图标在「贴在桌面 / 置顶悬浮」间切换 |

## 运行与打包

```bash
# 安装依赖
pnpm install

# 开发模式（自动选择空闲端口并热更新）
pnpm dev

# 构建并直接启动
pnpm start

# 运行类型检查与测试
pnpm typecheck
pnpm test

# 打包当前平台安装包
pnpm package

# 分别打包 Windows / macOS
pnpm package:win
pnpm package:mac
```
