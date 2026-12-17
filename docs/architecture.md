# 架构与数据边界

## 组件

- `src/app/` 实现 Codex MCP App 侧栏页面，包括连接表单、列表和交互终端。
- `src/server/` 实现 MCP 服务、SSH 会话、命令执行、主机密钥校验和本机数据存储。
- `src/shared/` 保存前后端共用的数据结构和输入校验。
- `skills/` 提供 Agent 使用 SSH 工具时的工作指引。
- `scripts/build-runtime.mjs` 把生产依赖和编译文件复制到自包含运行目录。

运行时由 Codex 按 `.mcp.json` 启动。`launch-mcp.ps1` 先查找 Codex 管理的 Node.js，之后才查找用户安装的 Node.js。SSH 协议由 `ssh2` 处理。

## SSH 凭据

连接资料保存在 `%LOCALAPPDATA%\CodexSshManager\profiles.json`。密码、私钥和私钥口令通过 Windows DPAPI 的当前用户范围加密保存。MCP 面向 Agent 的连接资料和工具结果不返回这些登录凭据。

服务器主机指纹单独保存在 `%LOCALAPPDATA%\CodexSshManager\known-hosts.json`。新指纹或变化后的指纹需要用户在侧栏确认。

## 命令与输出

Agent 工具只针对用户已保存的连接执行命令。连接凭据不会暴露给 Agent，但 Agent 获得的命令输出或文件内容可能包含服务器上的其他敏感信息。调用方应遵守用户授权范围，并避免重复执行结果不确定的写操作。

交互式终端和 Agent 命令复用本机 MCP 服务管理的 SSH 连接。不同命令的安全边界仍由连接到的远程账号权限和用户授权决定。

## 敏感字段安全卡片

用户要求展示远程文件中的敏感字段时，Agent 调用 `ssh.secret.request` 创建一个短时、待确认请求。卡片由用户点击后才使用 SSH2 SFTP 读取受限大小的远程文件；仅支持从 JSON 点分路径或 `.env` 变量名选择单个字符串/标量字段。真实值只由 `ssh.secret.reveal` 的 App-only 调用放入 UI 私有 `_meta`，不放入模型可见的 `content` 或 `structuredContent`。请求两分钟过期且只能使用一次，卡片显示值 60 秒后自动隐藏。

此设计只隔离安全卡片这条返回通道，不是远程账号的权限隔离。`ssh.run_command` 仍允许 Agent 执行任意命令，因此 Agent 仍可能绕过卡片直接读取有权限访问的文件。需要强制保密时，必须另行限制 Agent 命令能力或使用服务器端受限 SSH 账号/文件权限。

## 构建产物

`dist/` 和 `runtime/` 都由 `pnpm build` 生成，已列入 `.gitignore`。发布安装包前应从干净源码构建，并对生成的插件包进行校验。
