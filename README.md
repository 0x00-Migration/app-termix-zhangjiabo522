# Termix for Dopame OS

## 原项目

- 地址：https://github.com/Termix-SSH/Termix
- 版本：`release-2.8.0-tag`（commit `fef8a5f2`）
- 许可证：Apache-2.0（完整许可证见根目录 `LICENSE`）

## 改了什么

所有对原项目的改动都保留在 `patches/` 中，构建时自动复制到 `.work/upstream/` 并按顺序打补丁，保持 `upstream/` 子模块干净：

1. `patches/0001-bun-sqlite-driver.patch`
   - 新增 `src/backend/database/db/bun-sqlite-compat.ts`，将 `better-sqlite3` 替换为 Bun 内置 `bun:sqlite`（兼容 `Database.deserialize`、`Buffer.from(serialize())`、`pragma()` 与 `readonly` 选项）。
   - 将 Drizzle 驱动从 `drizzle-orm/better-sqlite3` 切换为 `drizzle-orm/bun-sqlite`。
   - 修复 `addColumnIfNotExists` 与 `hadRegisteredAtColumn`：改用 `PRAGMA table_info(...)` 检查列是否存在，避免 Bun SQLite 启用 DQS（Double-Quoted String）导致 `SELECT "col" FROM table LIMIT 1` 不抛错而跳过表结构迁移的问题。

2. `patches/0002-dopame-backend-compat.patch`
   - 在 `src/backend/starter.ts` 导出 `backendReady` Promise，供 Dopame 后端代理入口精确等待初始化完成。
   - 跳过 `serial.js`（避免依赖 V8 原生模块 `serialport`）、跳过启动时外网下载 `opkssh` 二进制以及匿名遥测心跳。

3. `patches/0003-frontend-dopame-adapt.patch`
   - 新增 `src/ui/lib/dopame-dialogs.ts`，用可访问的页面内模态对话框（`dopameConfirm` / `dopamePrompt`）替换文件管理与主机编辑中的 `window.confirm()` / `window.prompt()`。
   - 新增 `src/ui/lib/dopame-actions.ts`，在应用启动时通过 `acde:actions` 注册总管可调用的功能处理函数。
   - 修正 `src/main.tsx` 和 `src/ui/auth/Auth.tsx` 中的嵌套 `position: fixed` 容器，避免在 `libacde` 渲染器中外层 `fixed` 遮挡登录/注册页按钮的点击命中测试。
   - 修正 `src/ui/features/terminal/Terminal.tsx` 在生产同源模式下的 WebSocket 地址为完整 `ws(s)://<host>/ssh/websocket/`。
   - 调整 `src/ui/i18n/i18n.ts` 预置简体中文资源并将默认界面语言设为 `zh-CN`（仍可随时手动切换其他语言）。

4. 适配层（根目录 `src/`、`scripts/`、`vendor/`、`acde.config.jsonc`）
   - `src/server.ts`：设置 `DATA_DIR = ACDE_APP_DATA`、引入 `reflect-metadata`、启动 Termix 后端并在端口 `3000` 提供同源 HTTP + WebSocket 反向代理，按 Termix 原 Nginx 路由表通过 `$ACDE_APP_SOCKETS/<port>.sock` 转发到 `30001`–`30012`，保证同源 Cookie 与 WebSocket 正常工作；同时提供受登录态保护的 `/api/dopame/ssh-exec` 与 `/api/dopame/sftp-list` 供总管动作调用。
   - `vendor/no-cpu-features/`：通过 `package.json` `overrides` 将 `ssh2` 的可选原生依赖 `cpu-features` 替换为纯 JS 空实现，避免 Bun 加载 V8 原生模块失败。
   - `scripts/prepare-upstream.mjs` / `scripts/build.mjs`：在 `postinstall` 与 `build` 时自动准备打好补丁的源码并用 Vite 构建前端产物到 `dist/`。
   - 移除 Electron 相关依赖与打包配置；保留 N-API 模块 `sharp`（仅 Linux 预编译件）。

## 服务

- **随包带的**：无额外外部守护进程。数据库使用 Bun 内置 `bun:sqlite` 加密内存库，持久化文件保存在 `$ACDE_APP_DATA`；Termix 内部多端口服务（`30001`–`30012`）由 `acde-listen.js` 自动映射为 `$ACDE_APP_SOCKETS/<port>.sock` 私有 AF_UNIX 套接字，前端统一通过同源 `http://acde.local`（代理端口 `3000`）访问。
- **现场安装的**：验收 SSH 终端与文件管理功能需要一台可访问的 SSH 服务器（连接本机 `127.0.0.1` 的 `sshd` 即可）。

## 核心功能怎么验

1. **创建管理员并登录**：启动应用进入首次设置页面（Create Account）→ 输入用户名、密码与确认密码并点击 `Sign Up` → 显示 `Registration successful`，自动登录进入主工作区（Dashboard 显示 `Database: Healthy`，左侧栏显示 `Admin` 管理员入口）；刷新或退出后可用该管理员账号重新登录。
2. **添加一台主机（本机 sshd）**：点击左侧栏 `Add Host` → 在 General 填入 IP `127.0.0.1` 与名称（如 `Local SSH`）→ 切到 `SSH` 标签填端口（如 `22`）、用户名与密码，在 `Files` 子标签开启 `Enable File Manager` → 点击 `Add Host` 保存 → 左侧主机列表出现该主机。
3. **打开终端执行命令**：点击主机卡片上的 `Terminal` 按钮 → 首次连接弹出 `Verify SSH Host Key` 时点击 `Accept & Continue` → 终端连接成功出现 shell 提示符 → 输入命令（如 `echo hello && ls -la`）并回车 → 终端正常回显命令输出。
4. **在文件管理里上传、下载一个文件**：点击主机卡片上的 `Files` 按钮打开远程文件管理器 → 点击 `Upload` 选择本机文件上传，刷新/列表立即出现该文件且远端内容一致 → 右键远程文件点击 `Download` → 文件成功下载（`/ssh/file_manager/ssh/downloadFileStream` 返回 200 及完整文件内容）。

## 新功能

- **多服务同源聚合代理**：在 Dopame OS 无 Nginx 环境下，由 `src/server.ts` 将 Termix 原 12 个后端微服务的 HTTP 与 WebSocket 路由聚合到单一应用后端入口，零跨域且完全支持同源 HttpOnly Cookie 鉴权。
- **总管 AI 动作接口（`acde:actions`）**：内置 4 个可供 Dopame OS 总管直接调用的结构化动作，支持主机查询、添加、远程命令执行与 SFTP 目录浏览。

## 总管

- **总管能操作**：
  - 登录/注册表单、侧边栏导航、主机列表、主机编辑表单、终端输入区、文件管理器操作栏及自定义确认/输入模态框均使用标准原生按钮/输入框/对话框语义（`role="dialog"`、`aria-modal`、清晰的文字与 `aria-label`），状态变化通过可读文本与通知区域呈现。
- **总管能调用**：在 `acde.config.jsonc` 的 `actions` 中声明了 4 个功能，并在 `src/ui/lib/dopame-actions.ts` 中通过 `acde:actions` 注册处理函数（可用 `acdev action termix <name> '<json>'` 本地调试）：
  - `list_hosts`：列出当前登录用户保存的所有 SSH 主机。
  - `add_host`：添加一台新的 SSH 主机配置（IP、端口、用户名、密码等）。
  - `run_ssh_command`：在指定 `hostId` 的 SSH 主机上执行命令并返回 `stdout`、`stderr` 与 `exitCode`（标注 `toolRisk: "risky"`）。
  - `file_manager_list`：通过 SFTP 列出指定 `hostId` 主机远程目录下的文件与子目录。

## AI 工具

- 使用 Google Antigravity（Gemini）辅助分析源码、编写补丁与适配层，并通过 `acdev dev` / `acdev inspect` / `acdev act` / `acdev shot` / `acdev action` 完成端到端自动化验证。
