# 开发指南

本指南介绍从源码开始开发的常用步骤。所有命令都从仓库根目录运行。

## 环境

- Windows 10 或更新版本。凭据保护使用 Windows DPAPI。
- Node.js 22.12.0 或更新版本。
- pnpm 11.25.0。
- 运行侧栏界面需要 Codex 桌面客户端。单元测试和本地 SSH 测试服务器不需要真实服务器账号。

```powershell
pnpm install --frozen-lockfile
pnpm test
```

## 代码位置

| 想修改的部分 | 主要位置 |
| --- | --- |
| 侧栏页面、连接表单和终端 | `src/app/` |
| 页面与 MCP 服务之间的数据调用 | `src/app/api.ts` 和 `src/server/mcp/` |
| SSH 会话、连接池和远程命令 | `src/server/ssh/` |
| 连接资料、加密凭据和主机指纹 | `src/server/storage/` |
| 前后端共用的数据结构和输入校验 | `src/shared/schemas.ts` |
| Agent 使用 SSH 工具的说明 | `skills/ssh-manager/SKILL.md` |
| 插件清单、运行时启动配置和图标 | 根目录、`.codex-plugin/` 和 `assets/` |

新增或调整远程工具时，同时检查 `src/server/mcp/register-agent-tools.ts`、共享输入结构、技能说明和对应测试。凭据只在插件本机存储和 SSH 认证过程中使用，不要加入 Agent 可见的工具输入、输出或日志。

## 常用验证

```powershell
pnpm lint
pnpm test
pnpm validate-package
pnpm e2e
```

`pnpm test` 会先构建插件，再运行单元和集成测试。集成测试使用本机测试 SSH 服务器。端到端测试使用 Playwright，首次运行时如提示缺少 Chromium，执行以下命令安装浏览器：

```powershell
pnpm exec playwright install chromium
```

GitHub Actions 在 Windows 环境执行类型检查、构建、包校验和测试。依赖、测试结果和编译文件都由锁文件及构建命令管理，无需把生成文件提交到仓库。

## 在 Codex 中验证侧栏

先执行 `pnpm build`，再从仓库根目录将本地市场添加到 Codex 并安装插件：

```powershell
codex plugin marketplace add .
codex plugin add ssh-manager@codex-ssh-local
```

开发者更新源码后重新执行 `pnpm build`，然后让 Codex 重新加载已安装的插件，检查新的运行包。插件不包含热重载开发服务器，页面的本机验证需要使用构建产物。

## 构建产物

构建会生成 `dist/` 和 `runtime/`。运行时目录包含插件启动所需的生产依赖，便于 Codex 启动独立的 MCP 服务。它们不纳入版本控制。提交前运行 `git status --short`，确认没有将本机数据、生成目录或凭据加入提交。
