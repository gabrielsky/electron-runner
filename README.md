# Git Desktop Runner

一个常驻 **Windows / macOS** 桌面的 Electron Git 项目启动面板：

- **添加本地 Git 目录**：支持点击选择或直接将文件夹拖入窗口，自动识别 Git 分支、未提交状态及 `package.json` 脚本，配置自动持久化保存。
- **一键常用操作**：
  - **更新源码**：执行 `git pull` 并自动刷新分支与脚本信息
  - **安装依赖**：执行 `pnpm i`
  - **启动 / 重启**：下拉选择 `pnpm run <script>`，也支持配置自定义启动命令
  - **停止**：彻底终止整个子进程树（Windows 使用 `taskkill /T /F`，macOS/Linux 使用独立进程组 `SIGTERM/SIGKILL`），不残留端口占用
  - **辅助功能**：实时日志面板、打开项目目录、打开终端（Windows PowerShell / macOS Terminal）
- **永久固定在桌面（不最小化、不出现在任务栏 / Dock）**：
  - **Windows**：`skipTaskbar` + Win32 `WS_EX_TOOLWINDOW` 隐藏任务栏与 `Alt+Tab`；`GWLP_HWNDPARENT` 绑定桌面宿主（`Progman`/`WorkerW`）+ `WM_SYSCOMMAND` 防护，按 `Win + D` 显示桌面依然固定在桌面。
  - **macOS**：`app.dock.hide()` + `LSUIElement: true` 隐藏 Dock 与 `Cmd+Tab`；原生 `type: 'desktop'` 固定在桌面底层并跨全部桌面空间常驻，菜单栏自适应深浅色模板图标；自动解析登录 Shell `PATH`（兼容 Homebrew / pnpm / nvm / volta）。
  - 支持锁定位置与大小、调节透明度、切换「贴在桌面 / 置顶悬浮」、开机自启，并通过托盘 / 菜单栏图标管理与退出。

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
