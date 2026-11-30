# Git Desktop Runner

一个常驻 Windows 桌面的 Electron Git 项目启动面板：

- **添加本地 Git 目录**：支持点击选择或直接将文件夹拖入窗口，自动识别 Git 分支、未提交状态及 `package.json` 脚本。
- **一键常用操作**：
  - **更新源码**：执行 `git pull` 并自动刷新分支与脚本信息
  - **安装依赖**：执行 `pnpm i`
  - **启动 / 重启**：下拉选择 `pnpm run <script>`，也支持配置自定义启动命令
  - **停止**：通过 Windows 进程树 (`taskkill /T /F`) 彻底停止子进程，不残留端口占用
  - **辅助功能**：实时日志面板、打开目录、打开 PowerShell 终端
- **永久固定在桌面**：
  - 不出现在任务栏 (`skipTaskbar` + Win32 `WS_EX_TOOLWINDOW`)，不占用 `Alt+Tab`
  - 禁止最小化 (`minimizable: false` + `WM_SYSCOMMAND` 防护 + 桌面宿主挂载 `GWLP_HWNDPARENT`，按 `Win + D` 显示桌面时依然固定显示在桌面)
  - 支持锁定位置与大小、调节透明度、切换「贴在桌面 / 置顶悬浮」、开机自启，并通过右下角系统托盘管理与退出

## 运行方式

```bash
# 安装依赖
pnpm install

# 开发模式（热更新）
pnpm dev

# 构建并直接启动
pnpm start

# 运行类型检查与测试
pnpm typecheck
pnpm test

# 打包为 Windows 可执行文件 / 安装包
pnpm package
```
