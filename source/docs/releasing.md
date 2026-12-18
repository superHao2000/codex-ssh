# 发布指南

主分支保存源码，普通用户从 `plugin-dist` 分支或 GitHub Release ZIP 安装。不要在主分支提交 `runtime/` 和 `dist/`。

## 测试构建

手动运行时默认使用当前清单版本。可选填写 `release_version` 输入，在不发布的情况下验证指定版本的注入、构建和打包。

在 Actions 中手动运行 `Build and publish installable plugin`，可以只构建当前分支并下载测试产物。工作流完成构建、包校验及测试后会上传 `codex-ssh-plugin-zip`、`codex-ssh-marketplace-zip` 和 `codex-ssh-marketplace` 三个产物。插件 ZIP 可在插件页面上传，市场目录可用于检查 GitHub 市场分发结构。手动运行不会创建 Release，也不会更新 `plugin-dist`。

下载 Actions 产物需要登录 GitHub，普通用户应优先使用正式 Release。

## 正式发布

每个版本使用一个独立的说明文件，文件名就是版本标签。只需新建 `releases/vMAJOR.MINOR.PATCH.md`，将本版说明写入后提交并推送到仓库默认分支。预发布版本可使用 `releases/vMAJOR.MINOR.PATCH-beta.1.md` 这样的文件名。无需手动修改版本清单、源码版本或测试。

```powershell
git add releases/v1.0.0.md
git commit -m "docs: prepare release v1.0.0"
git push origin main
```

推送后，`Build and publish installable plugin` 会自动识别唯一变更的版本说明文件，并从文件名读取版本。Windows 构建任务会在 runner 工作区临时同步三个版本清单和 MCP 服务、界面的版本标识，再运行完整构建、测试和打包。发布任务会在 runner 上生成一个只供版本标签使用的版本同步提交，不会推送到默认分支。标签源码和发布包中的清单、运行时及源码都对应同一版本。

说明标题应以对应标签结尾，例如 `# Codex SSH v1.0.0`。版本说明文件在对应版本发布后视为不可修改，修改已发布的说明会被工作流拒绝，因为同名标签已经存在。要发布后续版本，请新建下一个版本说明文件。一次推送只能变更一个版本说明文件。

PR 使用 `feature`、`feat` 或 `enhancement` 标签时会归入“新增功能”，使用 `fix`、`bug` 或 `bugfix` 时会归入“问题修复”，其他 PR 会进入“其他改动”。无需出现在说明中的 PR 可标记为 `skip-changelog`。分类配置在 `.github/release.yml`，可自行调整分类名称和匹配标签。分类依据 PR 标签，提交消息里的 `feat:` 或 `fix:` 前缀不会自动创建 PR 标签。

GitHub 自动分组以合并的 PR 及其标签为依据。直接推送到分支的提交不会按这些 PR 标签分类，但会出现在 Full Changelog 比较链接中。版本标签由 GitHub Actions 自动创建，不需要在本地执行 `git tag`。

发布工作流会核对版本说明文件，然后安装锁定的开发依赖、运行类型检查、构建、测试和插件包校验。全部成功后创建版本标签、更新 `plugin-dist` 分支，并把 `codex-ssh-plugin-windows-x64.zip` 和 `codex-ssh-marketplace-windows-x64.zip` 附加到对应 GitHub Release。普通用户选择插件 ZIP，市场 ZIP 用于本地市场备用安装或检查分发结构。

含 `-` 的预发布标签，如 `v1.1.0-beta.1`，会自动使用预发布版本号。预发布构建只生成标为预发布的 Release，不更新普通用户跟踪的 `plugin-dist`。

测试构建任务只有读取权限。发布任务使用仓库提供的 `GITHUB_TOKEN`，需要 `contents: write`。无需设置个人访问令牌，也无需启用 GitHub Pages。仓库或组织规则如果限制 Actions 写入分支或创建 Release，需要由仓库管理员调整对应规则。不要并行发布多个稳定版本，避免较旧版本最后完成并覆盖安装分支。

## 发布包内容

- 源码仓库根目录的 `.agents/plugins/marketplace.json` 指向 `.`。发布市场包会将它调整为 `plugins/ssh-manager/`。
- `codex-ssh-plugin-windows-x64.zip` 只有一个插件根目录，包含 Codex 清单、技能、界面、自包含生产依赖、GPL 许可证及相应源码，可从插件页面直接上传。
- 市场目录和插件 ZIP 都附带普通用户指南。构建时会自动填入当前 GitHub 仓库路径。
- 开发依赖缓存、测试输出、连接资料和私钥不在打包清单中。
- 发布包中的运行时省略类型声明及调试映射，保留执行代码和第三方许可证。测试同时检查插件文件数不超过上传限制。

打包会把当前源码复制进各自的 `source/`，从而使 ZIP 与安装分支都能提供对应版本的源码及构建脚本。发布前仍应检查引入的第三方代码和依赖许可。

## 首次发布后检查

确认 `plugin-dist` 中保留了 `.agents`、`.codex-plugin`、`.mcp.json` 等隐藏路径。检查插件 ZIP 顶层仅有 `ssh-manager/`，并确认该目录含 `.codex-plugin/plugin.json`、`.mcp.json`、`runtime/`、`LICENSE` 和 `source/`。通过 Codex 插件页面上传 ZIP，验证 MCP 能启动、侧栏能打开，并用测试服务器验证连接。不要将真实账号或密钥放进仓库或 Action 日志。

本地可以先执行下面的命令检查打包结构，输出目录必须尚不存在，且应位于源码仓库外。

```powershell
pnpm build
node scripts/package-release.mjs "$env:TEMP\codex-ssh-marketplace-check" "$env:TEMP\codex-ssh-plugin-check"
```

也可以在推送前检查版本说明文件路径、标题和元数据。

```powershell
node scripts/validate-release-note.mjs releases/v1.0.0.md
```

构建包不携带 Node.js 可执行程序。发布构建目前在 Windows x64 上验证，其他系统或架构的支持需单独测试。
