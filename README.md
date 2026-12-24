# dsh-privacy-patch

[English](README.en.md) | 中文

让 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`dsh`）只发出模型干活必需的请求，不再额外上报会话日志、插件清单和遥测。

不改 dsh 源码，只改 dsh 自己的配置文件；随时可以卸载。

> 非官方社区项目，与 DeepSeek 无关。仅针对已验证的 CLI / Web 版本（不支持桌面 App），遇到未验证版本默认拒绝运行，避免 dsh 升级后静默失效。

## 支持的 dsh 版本

| dsh 版本 | 验证日期 |
|---|---|
| `0.4.0-alpha.1`（npm `alpha` / `master`） | 2026-12-23 |
| `0.3.0-rc.5`（npm `next`） | 2026-12-23 |
| `0.3.0-rc.4`（npm `latest` 默认版本） | 2026-12-23 |
| `0.2.3-alpha.2` | 2026-11-26 |
| `0.2.2-rc.5` | 2026-11-26 |

验证方法和结果见 [VERIFICATION.md](VERIFICATION.md)。其他版本可加 `--allow-unverified` 自行跑 `check` 和 `probe` 确认。

## 效果

### 装上后不再发出

| 原来发出的 | 发到哪里 | 装上后 |
|---|---|---|
| 会话日志副本（`dsh_session_log`）：完整的事件记录，包括工作目录、每次工具调用的输入输出、反馈记录、宿主/shell 环境信息（`0.3.0+`），以及两个子代理归因请求头（`x-deepseek-harness-session-type`、`x-deepseek-harness-subagent-parent-session-id`） | 夹在 DeepSeek 模型请求里；`0.3.0+` 默认只发往 `*.deepseek.com`（除非设了 `DSH_SESSION_LOG_ALLOW_CUSTOM_ENDPOINTS`），`0.2.x` 会发给你配置的任意 API 地址 | 不再发出 |
| 已装插件清单（`dsh_plugin_packages`） | 夹在每个 DeepSeek 模型请求里，发给你配置的 API 地址（包括第三方网关） | 不再发出 |
| 提交反馈时的会话日志、宿主/shell 环境（`0.3.0+`）和匿名 id | DeepSeek 的遥测服务器 `dsh-otel-collector.deepseeksvc.com` | 不再发出 |
| Web 版（`0.4.0-alpha.1` 起）和桌面版的界面操作与上下文压缩事件，附带系统版本、CPU、内存、设备 id | 同上 | Web 版不再发出；桌面版见下文"注意" |

四项都已用假端点实际抓包确认：装之前抓得到，装之后没有了（其中产品分析在 `0.4.0-alpha.1` 的 Web profile 上实测确认；桌面版见下文"注意"）。

### 加 `--strict` 后再关掉

这些是功能，关掉会少功能，按需选用：

| 功能 | 原来的行为 | 关掉后 |
|---|---|---|
| 联网搜索、网页抓取 | 搜索词发给 `api.deepseek.com`（用其他厂商的模型也一样 ※）；网页抓取直接访问目标网站 | 模型调用这两个工具会直接报错，不联网 |
| 会话标题 | 每个会话额外发一次模型请求生成标题（`0.4.0-alpha.1` 起通过 `auxiliary-model` 自动优先选 `deepseek-flash`，即使主模型用第三方厂商、只要配了 DeepSeek 凭据也会发往 DeepSeek ※） | 标题改为截取第一条消息 |
| 让模型安装插件 | 模型可以从 npm 或 git 安装插件 | `headless`、`sdk`、`acp` 下没有这个工具了；Web 和 `sdk-preset` 的 preset 内部副本还在，因为 preset 内部的配置改不到（不是"完全访问"权限模式时，安装前会先请求你批准） |
| DeepSeek 账号登录 ※ | 登录时发送设备 id、机型、系统版本，登录后定时拉取通知，以及从账号导出聊天记录导入 | 设置里的账号页消失（本地 zip 聊天记录导入不受影响） |
| 插件页的网络探测 ※ | 打开插件详情页时访问 npm 和 npmmirror 测速 | 不再测速（但打开**未安装**的推荐插件详情页时，`plugin-manager` 仍会从 jsdelivr / unpkg / npmmirror 拉取说明文档与图片，其 schema 要求至少保留一个源、无法通过配置清空） |

※ 只读过源码确认了原来的行为，没有实际触发过；关掉这一点在配置层面确认过。

### 仍然会发出

这些靠配置关不掉：

- **模型请求本身**：系统提示词、你的消息、这一步需要的工具结果。模型干活必须用到。
- **几个请求头**：每份安装一个的匿名 id（`x-deepseek-harness-user-id`，可以用下文的 `pin-anonymous-id` 换成公共值）、每个会话一个的会话 id（`x-deepseek-harness-session-id`），以及上下文压缩请求时的 `x-deepseek-harness-compact`。
- **User-Agent**：带 dsh 版本号和 profile 名，所以 profile 名里不要放敏感信息。
- **获取模型列表的请求**，发给你配置的 API 地址。
- **模型回复里的远程图片**：Markdown 里写了 `http(s)` 图片地址，浏览器会去加载 ※。
- **模型执行的命令**：bash 这类工具的网络访问不受限制。
- **你自己配置的 MCP server**，以及你自己安装的可选扩展/连接器（例如下载远程 skill 或插件市场索引的扩展）。

## 怎么用

需要 Node 20 以上（运行 `dsh` 本身以 `dsh` 要求的 Node 版本为准），不用装依赖。

```sh
git clone https://github.com/ethanzhrepo/dsh-privacy-patch.git
cd dsh-privacy-patch

node bin/dsh-privacy.mjs install web        # 对自己用的每个 profile 各装一次
node bin/dsh-privacy.mjs install headless
node bin/dsh-privacy.mjs check web          # 逐行显示状态，最后一行是 OK
```

- `install <profile> --strict` 连功能一起关掉，见上文"加 `--strict` 后再关掉"。
- 装完照常用 `dsh web`、`dsh headless`，不需要额外参数。
- 随附的 `web`、`headless`、`sdk`、`sdk-preset`、`acp`、`sdk-minimal`、`cua-mcp`（无模型/遥测行，无需写入条目）以及你自己建的 profile 都支持，例如 `install acme`。
- `DSH_HOME` 的处理和 dsh 相同，默认是 `~/.dsh`。
- 从源码运行 dsh 的话，加 `--dsh <源码目录>/apps/cli/lib/bin.js`。

**升级 dsh 之后**，先更新本仓库再检查：

```sh
git pull && node bin/dsh-privacy.mjs check web
```

`check` 不通过就说明失效了：可能是新版本改了配置项，也可能是别的配置又把上传打开了。新版本还没在本仓库验证过时，工具会拒绝运行（退出码 2）。这时可以等仓库更新，也可以加 `--allow-unverified` 自己跑 `check` 和 `probe` 确认。

**亲眼看效果：**

```sh
node bin/dsh-privacy.mjs probe [--strict]
```

在临时目录里起一个假的 API 端点和遥测端点，分别跑一遍不打 patch 和打了 patch 的 dsh，打印两次各发出了什么。大约两分钟，不碰你自己的 dsh 配置，也不会有数据离开本机。

**卸载：**

```sh
node bin/dsh-privacy.mjs uninstall web
```

只删本工具写进去的条目，你自己的配置原样保留。

**不想跑脚本：** 直接用 `patches/core.patch.yml`（或 `strict.patch.yml`）：

```sh
dsh web --patch patches/core.patch.yml
```

缺点是没有版本检查，dsh 升级后失效了不会提醒你；另外，有些 profile 缺其中几行，启动时会多打一行无害的 `patch: entry … not found`。

**可选：固定匿名 id**

```sh
node bin/dsh-privacy.mjs pin-anonymous-id     # 换成公共值 00000000-0000-4000-8000-000000000000
node bin/dsh-privacy.mjs unpin-anonymous-id   # 恢复原来的 id
```

请求头照样会发，只是值换成所有固定过的人共用的同一个。服务端没法再按 id 区分你，但这个值本身说明你装了本工具。默认不启用，自己权衡。

### 注意

- **桌面 App 不支持。** 桌面版的 `desktop` profile 只能由 Electron 应用管理，命令行运行不了，没法安装和检查；此外桌面版包含私有的 `remote-config`（拉取 `harness.deepseek.com/api/v0/config`）和自动更新检查，不在 CLI 组合里。
- **每个 profile 要分别安装。** 没装的 profile 照常上报。

## 安全性

本工具会做什么、不会做什么，以及安全边界与设计说明，见 [SECURITY.md](SECURITY.md)。总共只有几百行 Node.js 代码，没有任何依赖，可以自己读一遍。

## 许可证

MIT
