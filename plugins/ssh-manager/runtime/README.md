# Codex SSH 管理器

在 Codex 桌面客户端侧栏管理 SSH 连接，并让 Agent 使用已保存的连接执行用户授权的远程命令。

## 普通用户安装

正式发布后，Windows x64 用户可以直接从 Codex 插件页面安装，无需编译或安装 pnpm、OpenSSH。

**从 GitHub 插件市场安装**

在 Codex 插件页面选择“添加市场”或“从 GitHub 添加”，填写本项目仓库地址，选择 `plugin-dist` 分支，再安装 SSH 管理器。团队工作区也可以由管理员从 ChatGPT 工作区管理控制台导入 GitHub 市场。

**上传 ZIP 安装**

在 GitHub Releases 下载 `codex-ssh-plugin-windows-x64.zip`，然后在插件页面选择“添加 ZIP 文件”或“上传插件”。不要下载 GitHub 自动生成的 `Source code` 源码包。ZIP 包含一个 Codex 插件目录、预构建运行时、GPL-3.0 许可证和对应源码。ZIP 导入的副本不会自动更新。

如当前 Codex 账户或版本没有显示 GitHub 市场入口，可使用[普通用户指南](docs/user-guide.md)中的 Codex CLI 备用安装方式。安装后首次连接时，请核对服务器主机密钥指纹。

添加连接、首次连接、Agent 用法、更新和卸载说明见[普通用户指南](docs/user-guide.md)。当前项目未发布到 OpenAI 官方公共插件目录，用户可以从 GitHub 市场或 ZIP 安装。

## 功能

- 侧栏内添加、编辑和管理 SSH 连接，支持密码和私钥认证。
- 使用 `ssh2` 建立 SSH 连接并提供交互式终端。
- 首次连接或服务器主机密钥变化时，在界面中要求确认。
- 通过 MCP 提供连接列表、单条和顺序批量命令、有界并发查询、脚本标准输入及指定服务器间的批量查询。
- 远程执行工具带有 MCP 风险提示。并发和跨服务器工具限制并发数与批量规模，但命令是否只读仍由调用方按用户授权判断。
- SSH 登录凭据使用 Windows DPAPI 按当前 Windows 用户加密保存。Agent 工具不会返回密码、私钥或私钥口令。
- 页面跟随 Codex 的主题和语言设置。

## 系统要求

- Windows 10 或更新版本。
- Codex 桌面客户端。
- Codex 自带 Node.js 22.12.0 或更新版本。启动器会优先查找 Codex 管理的运行环境，找不到时再查找用户安装的 Node.js。

开发和构建需要 Node.js 22.12.0 或更新版本，以及 pnpm 11.25.0。

## 从源码构建

以下命令在仓库根目录执行。

```powershell
pnpm install --frozen-lockfile
pnpm lint
pnpm test
pnpm validate-package
pnpm e2e
```

也可以按以下步骤开始参与开发：

```powershell
git clone <仓库地址>
cd codex-ssh
pnpm install --frozen-lockfile
pnpm test
```

开发目录说明、常见修改位置和验证流程见[开发指南](docs/development.md)。提交前请阅读[贡献指南](CONTRIBUTING.md)。

需要在 Codex 侧栏验证界面时，运行 `pnpm build` 生成运行包后，再注册仓库根目录的本地市场并安装 `ssh-manager`。改完插件后重新加载 Codex，确保新构建被使用。

`pnpm test` 会先构建再运行单元和集成测试。构建会生成 `dist/` 和自包含的 `runtime/`。这些是本地产物，不提交到 Git。首次运行端到端测试前，如缺少 Chromium，可执行 `pnpm exec playwright install chromium`。

## 在 Codex 中本机安装

完成构建后，可在仓库根目录注册并安装插件。

```powershell
codex plugin marketplace add .
codex plugin add ssh-manager@codex-ssh-local
```

更新后，Codex 需要重新加载插件才能启动新版本。新版本运行时由插件启动器自动选择兼容的 Node.js，不需要用户手动运行后台服务。

## 安全说明

SSH 协议连接由本机发起。安装、更新、Codex 登录和宿主页面加载仍可能需要网络，预构建包不会改变 Codex 的页面沙箱加载机制。

SSH 密码和私钥由本机插件接收，并使用 Windows DPAPI 加密后保存在当前 Windows 用户的数据目录。插件接口不会向 Agent 返回登录凭据。同一 Windows 账户下的其他本地工具属于不同的信任边界。Agent 可执行用户授权的远程命令，并读取命令或文件返回的内容。因此，服务器输出中可能包含服务器上保存的其他信息。首次连接时请核对服务器主机密钥指纹。

## 自动构建与发布

- 代码提交和拉取请求由 CI 执行构建与测试。
- 在 GitHub Actions 中手动运行 `Build and publish installable plugin` 可下载测试用的插件 ZIP、市场 ZIP 和市场目录，不会发布正式版本。
- 只需新增 `releases/vMAJOR.MINOR.PATCH.md` 版本说明并推送到默认分支。工作流会从文件名读取版本，在 GitHub runner 上同步清单和运行时代码，再自动测试、打包并创建对应标签和 GitHub Release。稳定版同时更新 `plugin-dist` 市场分支，预发布版只生成 Release。
- GitHub Release 附带供插件页面上传的 `codex-ssh-plugin-windows-x64.zip`，以及备用的市场 ZIP。两个包都包含运行所需的生产依赖、GPL 许可证和对应源码。维护者操作说明见[发布指南](docs/releasing.md)。

## 项目结构

```text
.
├── .agents/plugins/             根目录本机安装市场清单
├── .codex-plugin/               Codex 插件清单
├── .github/workflows/           CI 检查及发布构建
├── assets/                      插件图标
├── docs/                         用户、开发和架构文档
├── releases/                     自动发布使用的版本说明
├── scripts/                      构建、校验和打包脚本
├── skills/                       Agent 使用指南
├── src/                          侧栏界面和 MCP 服务源码
├── tests/                        单元、集成和端到端测试
├── package.json                  ssh-manager 项目依赖和命令
└── pnpm-lock.yaml                锁定依赖版本
```

## 许可证

Copyright (c) 2026 Codex SSH contributors.

本仓库中的项目代码按 [GNU GPL 第 3 版](LICENSE)（`GPL-3.0-only`）完全开源，包含源码、构建脚本、测试和文档。本项目不提供任何担保，具体条款以许可证全文为准。

分发基于本项目修改的衍生作品时，必须按 GPL-3.0 向接收者提供相应的完整源码，并保留版权、许可证和修改声明。分发编译版本时，源码也应包含构建和安装所需的脚本。仅供自己使用的修改通常无需公开，也不要求所有源码都发布到 GitHub。

第三方依赖仍按各自许可证发布，应保留它们的版权和许可声明。运行插件需要另行安装 Codex 桌面客户端，Codex 本身不属于本仓库。
