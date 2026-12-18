# Codex SSH 管理器使用指南

在 Codex 侧栏保存服务器连接、打开 SSH 终端，并让 Agent 使用你授权的连接执行远程命令。服务器无需安装 Codex CLI 或插件服务。

## 使用条件

- Windows 10 或更新版本。目前发布构建在 Windows x64 上验证。
- 已登录支持插件的 Codex 桌面客户端。
- 服务器的 SSH 服务可从你的电脑访问，已有用户名及密码或 SSH 私钥。

预构建插件无需自行编译，也不需要 pnpm 或 OpenSSH。启动器优先使用 Codex 管理的 Node.js，找不到兼容运行环境时，才需要安装 Node.js 22.12.0 或更新版本。发布包不包含 Node.js 可执行程序。

## 从 GitHub 插件市场安装

这是便于持续更新的方式。正式发布后，GitHub 仓库的 `plugin-dist` 分支包含预构建插件和 `.agents/plugins/marketplace.json` 市场清单。

1. 在 Codex 桌面客户端打开“插件”页面或插件目录。
2. 选择“添加市场”或“从 GitHub 添加”，填写本项目的 GitHub 仓库地址，并选择 `plugin-dist` 分支。仓库填写 `superHao2000/codex-ssh`。若页面允许选择目录，选择仓库根目录，也就是包含 `.agents/plugins/marketplace.json` 的目录。
3. 添加成功后，在该市场中找到 SSH 管理器并选择安装。
4. 开始新的 Codex 对话，然后从插件入口打开 SSH 页面。

如果插件市场由团队工作区管理，管理员也可以在 ChatGPT 工作区的“管理控制台 → 插件 → 市场”中导入 GitHub 仓库，再将 SSH 管理器提供给工作区成员。此操作需要相应的管理员权限。不同 Codex 版本和账户类型显示的入口名称可能略有不同。

## 上传插件 ZIP

适合希望直接安装一个固定版本的用户。

1. 打开 GitHub Releases，下载对应版本的 `codex-ssh-plugin-windows-x64.zip`。不要下载 GitHub 自动生成的 `Source code` 源码包。
2. 在插件页面选择“添加 ZIP 文件”或“上传插件”，再选择下载的 ZIP。
3. 安装完成后，在 Codex 插件列表中启用 SSH 管理器，并开始新的对话。

这个 ZIP 只包含一个名为 `ssh-manager` 的插件目录，内含 `.codex-plugin/plugin.json`、运行文件、GPL-3.0 许可证及对应源码。通过 ZIP 导入的是一个独立副本，不会自动接收 GitHub 新版本。更新时下载并重新导入新版 ZIP。OpenAI 当前帮助文档记录的个人 ZIP 导入入口位于 ChatGPT 网页版插件页面；若你的 Codex 插件页提供直接上传入口，也可在那里选择同一个文件。这个插件的本机 SSH 功能需要在 Codex 桌面客户端中运行。

## 命令行备用安装方式

如果当前客户端没有显示 GitHub 市场入口，可以在 PowerShell 中使用 Codex CLI 添加市场并安装插件。将 `superHao2000/codex-ssh` 替换为 GitHub 仓库路径。

```powershell
codex plugin marketplace add superHao2000/codex-ssh --ref plugin-dist
codex plugin add ssh-manager@codex-ssh-local
```

命令行方式不是日常必需步骤，图形界面可用时优先使用上面的安装入口。更多 Codex 插件安装信息见[官方插件说明](https://learn.chatgpt.com/docs/plugins?surface=app)和[GitHub 市场导入说明](https://help.openai.com/en/articles/20001504-importing-and-syncing-plugin-marketplaces-from-github)。

## 添加服务器并连接

1. 在 SSH 管理器中点击左侧的加号或“新增 SSH 连接”。
2. 填写连接名称、主机地址、端口和用户名。SSH 默认端口为 `22`，可按服务器配置修改。
3. 选择“密码”或“SSH 私钥”。私钥方式需要粘贴完整私钥内容，有私钥口令时一并填写。
4. 点击“保存连接”，再在连接列表中点击“连接”。
5. 首次连接时，通过服务器控制台或管理员等可信渠道核对主机密钥指纹。确认一致后再点击“确认指纹并连接”。

连接成功后，右侧显示交互式终端。编辑连接时，同一认证方式下将凭据留空即可保留原凭据。删除连接会同时删除插件内保存的连接及对应凭据。

如果主机指纹变化，请先排除服务器重装、密钥更换或连接到错误主机等情况。不要为了连通而直接接受未知指纹。

## 让 Agent 使用连接

保存连接并完成首次指纹确认后，可直接在 Codex 对话中说明服务器名称和任务，无需先手动打开终端。例如可以这样说。

- “使用 SSH 插件连接 staging，查询 Docker 版本、运行容器和内存用量。”
- “使用 SSH 插件检查测试服务器的磁盘使用情况，只读查询，不做修改。”

连接名称不唯一时，Agent 需要确认目标服务器。Agent 可复用已保存连接，并将同一服务器上的多项查询合并执行。任务中的读取、删除、更新或重启等操作仍以你授权的范围为准。

不要将登录密码、私钥或私钥口令发到对话中。Agent 工具不会返回这些 SSH 登录凭据，但能读取获授权的命令输出，其中可能包含服务器上的其他敏感信息。

### 在聊天卡片中查看远程敏感字段

如果你要求 Agent 查看远程 `.env` 或 JSON 文件中的 token、密码等字段，Agent 可以创建聊天内安全卡片。卡片会显示服务器、文件路径和字段名；只有点击“确认并显示实际值”后，插件才会通过 SFTP 读取单个字段，并在卡片中短时显示。当前支持 `.env` 变量名和 JSON 点分路径，例如 `API_TOKEN` 或 `auth.token`。

真实值不会放进该卡片工具的模型可见结果，但这**不会限制其他 SSH 命令**。如果 Agent 对该服务器仍有任意命令权限，它可能通过其他命令读取同一文件；需要服务器端账号/文件权限隔离才能强制阻止。

## 更新

GitHub 市场安装的版本通过市场刷新或同步更新。若你的 Codex 版本提供“刷新市场”操作，先刷新 `plugin-dist` 市场，再更新 SSH 管理器。团队工作区管理员可在管理控制台同步 GitHub 市场。

ZIP 安装的版本不会自动更新。下载新版 `codex-ssh-plugin-windows-x64.zip` 并再次导入。更新后若插件页面没有变化，完全退出并重新打开 Codex。

连接资料保存在插件目录以外，正常更新不会主动清除。当前版本不支持热重载。

## 卸载与本地数据

在 Codex 插件页面卸载即可，也可以使用以下命令卸载。

```powershell
codex plugin remove ssh-manager@codex-ssh-local
codex plugin marketplace remove codex-ssh-local
```

卸载不会自动清除 `%LOCALAPPDATA%\CodexSshManager` 中的连接资料和已信任主机指纹。密码、私钥和私钥口令使用当前 Windows 用户的 DPAPI 加密保存，换用 Windows 账户后通常无法直接解密。

如果还要清除所有本地数据，在退出 Codex 后删除该目录。这会永久删除已保存连接、凭据和主机信任记录，请先确认不再需要。

## 常见问题

| 遇到的问题 | 建议检查 |
| --- | --- |
| GitHub 市场入口不可见 | 确认客户端版本和账户是否提供该入口；团队工作区可请管理员导入市场，个人安装可用上面的 Codex CLI 备用方式 |
| 找不到 `plugin-dist` 分支 | 维护者是否已经成功发布第一个稳定版本 |
| 已安装但没有 SSH 入口 | 插件是否已启用，是否开始了新的 Codex 对话，重开客户端后是否出现 |
| 提示找不到 Node.js | 更新或运行 Codex 以准备其运行环境，或安装 Node.js 22.12.0 及以上版本 |
| SSH 认证失败 | 检查用户名、密码、私钥格式、私钥口令和服务器认证配置 |
| 连接超时 | 检查地址、端口、网络、防火墙及服务器 SSH 服务 |
| 页面显示未能加载或初始化超时 | 检查 Codex 客户端和网络，再重试页面。插件打包不会改变 Codex 宿主页面的加载机制 |
| Agent 找不到服务器 | 确认插件已启用、连接已保存，并使用准确的连接名称 |

SSH 协议连接由本机发起。安装、更新、Codex 登录和宿主页面加载仍可能需要网络，因此预构建包不代表 Codex 整体可以离线使用。

## 许可证与源码

本项目按 GPL-3.0-only 开源，不提供任何担保。安装包内含 `LICENSE`、`SOURCE.md` 和 `source/`，用于提供对应版本的许可证和源码。第三方依赖保留各自的许可证。Codex 桌面客户端不属于本项目。
