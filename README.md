# dsh-privacy-patch

[English](README.en.md) | 中文

关掉 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`dsh`）在模型请求之外往外发的数据：会话日志、插件清单、OpenTelemetry 反馈遥测、桌面版产品分析；可选再关掉联网搜索、网页抓取、会话标题请求、账号登录等会联网的功能。

不改 dsh 源码，只用 dsh 自己的配置机制（profile 的 `cordis.patch.yml`）关掉对应的行。每个规则都绑定到具体的 dsh 版本，并附带检查和端到端探测工具，防止 dsh 升级后 patch 悄悄失效。

> 这是一个非官方的社区项目，与 DeepSeek 无关。

## dsh 默认会发出什么

以下是 dsh 在模型请求本身之外发出的数据，以及本项目的处理方式。会话日志、插件清单、OTel 反馈这三项上传都在运行中实测观察到；标 ※ 的只读过 `0.2.3-alpha.2` 源码，没有实际触发，它们的关闭只在配置层面确认。方法见 [VERIFICATION.md](VERIFICATION.md)。

| 行 id | 默认行为 | 处理 |
|---|---|---|
| `session-log-deepseek` | 每个 DeepSeek 模型请求附带会话日志增量（`dsh_session_log`），包括工具输入输出、工作目录。`DEEPSEEK_BASE_URL` 指向哪里就发到哪里，第三方网关也一样 | 核心档：关 |
| `plugin-package-inventory-deepseek` | 每个请求附带已装插件包的名称和版本（`dsh_plugin_packages`） | 核心档：关 |
| `deepseek-llm-api-extensions` | 上面两个字段的注册表 | 核心档：关（以后新增的附加字段也一并挡住） |
| `session-telemetry-otel` | 提交反馈时，把会话日志和匿名 id 上传到 `dsh-otel-collector.deepseeksvc.com` | 核心档：关 |
| `desktop-product-telemetry`、`product-analytics` ※ | 桌面版界面操作事件，附带系统版本、CPU 型号和核数、内存大小、设备 id（只在名为 `desktop` 的 profile 里生效） | 核心档：关（见下文"桌面版"） |
| `web-search-deepseek`、`web-deepseek-api`、`web-fetch-http`、`tool-web` | 联网搜索和网页抓取；用非 DeepSeek 模型时，搜索默认仍发给 `api.deepseek.com`（※） | 严格档：关 |
| `session-title-llm` | 每个会话额外发一次模型请求，用首条提示词生成标题 | 严格档：关（标题改为截取首条提示词） |
| `tool-plugin-manager` | 让模型从 npm 或 git 安装插件的工具 | 严格档：关 |
| `deepseek-account` ※ | DeepSeek 账号登录（发送设备 id、机型、系统版本），登录后轮询通知 | 严格档：关（设置里的账号页消失） |
| `ui-plugin-manager` ※ | 打开插件详情页时 ping npm 和 npmmirror | 严格档：关掉探测，这一行本身保留 |

核心档只关"功能用不到、只是往外报数据"的点，dsh 的功能不受影响。严格档会少掉功能，按需选用。

## 关不掉的

下面这些靠配置关不掉，要改 dsh 源码，本项目不做：

- **模型请求本身**，包括图片附件。
- **请求头 `x-deepseek-harness-user-id`**：值来自 `$DSH_HOME/.anonymous-user-id`，每份安装一个随机 id，会随每个模型请求发出。可以用 `pin-anonymous-id` 换成公共值，见下文。
- **请求头 `x-deepseek-harness-session-id`**：每个会话一个随机 id。
- **User-Agent**：含 dsh 版本和 profile 名（`dsh-profile/<名字>`）。profile 名里不要放敏感信息。
- **`/models` 模型列表请求**：发往你配置的模型端点。
- **Web 界面里 Markdown 的远程图片**（※）：模型回复里写了 `http(s)` 图片地址，浏览器就会去加载。
- **模型通过 bash 等工具执行的命令**：dsh 的沙箱只管文件写入，不管网络。
- **你自己配置的 MCP server**。
- **Web preset 内部的 `web_search` / `web_fetch` / `plugin_manager` 工具**：preset 里的行没法按 id 打 patch。严格档关掉了它们背后的提供方，调用时会直接报错，不会联网（已实测）。
- **桌面 App 的自动更新检查**：不在 profile 配置里。

## 桌面版

**目前不支持。** 名为 `desktop` 的 profile 只能由桌面 App（Electron）管理，命令行运行 `dsh desktop` 会直接报错。所以 `install`、`check` 都没法对它做验证；`install desktop` 写完核对时会失败，然后还原文件。

桌面版产品分析只在这个 profile 里生效，所以命令行和 Web 的 profile 里，那两行本来就不起作用。核心档仍然把它们关掉，只是多一层保险。

## 支持的 dsh 版本

| dsh 版本 | 验证日期 | 说明 |
|---|---|---|
| `0.2.3-alpha.2` | 2026-11-26 | 完整验证 |
| `0.2.2-rc.5`（npm `latest`） | 2026-11-26 | 目标行与 alpha.2 相同，`probe` 两档通过 |

版本不在表里时，`install` / `check` / `probe` 会拒绝运行，退出码 2。不确定时，可以加 `--allow-unverified` 运行，然后自己跑 `check` 和 `probe` 确认。

## 用法

需要 Node 20 以上（dsh 本身要求 `^24.22.3` 或 `>=26.13.1`），不需要安装依赖。

```sh
git clone https://github.com/ethanzhrepo/dsh-privacy-patch.git
cd dsh-privacy-patch

node bin/dsh-privacy.mjs install web            # 核心档，装进 web 这个 profile
node bin/dsh-privacy.mjs install web --strict   # 核心档 + 严格档
node bin/dsh-privacy.mjs check web              # 检查每一行在实际配置里都已关闭
node bin/dsh-privacy.mjs probe                  # 端到端探测（见下）
node bin/dsh-privacy.mjs uninstall web
```

- **对每个要用的 profile 各装一次**：`web`、`headless`、`sdk`、`acp`、`sdk-minimal`，以及你自己建的 profile。
- `DSH_HOME` 的处理和 dsh 一致，默认是 `~/.dsh`。
- 从源码运行 dsh 时，加 `--dsh <路径>/apps/cli/lib/bin.js`。
- `install` 往 `$DSH_HOME/profiles/<名字>/cordis.patch.yml` 写入一组条目，原有内容保留。
  - 写之前会备份原文件。
  - 卸载和重装都按内容认出本工具写入的条目，不靠注释标记圈范围。因为 Web 设置页保存时会重写这个文件，新增的设置行可能落在标记中间；这些用户条目始终保留。被别人改过的本工具条目也会保留，并给出提示。
  - 写完立刻用 `dsh <profile> --dump-config` 核对；没生效就还原原文件，并以失败退出。
  - 只写这个 profile 里实际存在的行，所以不会产生 `patch: entry … not found` 警告。
- 不想跑脚本的话，可以用 `node bin/dsh-privacy.mjs print [--strict] > privacy.patch.yml` 生成 patch 文件，再 `dsh <profile> --patch privacy.patch.yml`；也可以直接用 `patches/` 下的文件。不过这样就没有版本检查了。

### 每次升级 dsh 之后

```sh
node bin/dsh-privacy.mjs check <profile>
```

为什么必须检查：dsh 遇到 patch 里不存在的行 id，只在 stderr 打一行 `patch: entry "…" not found`，照常启动。行 id 一改，patch 就会悄悄失效，数据照常发出。`check` 会把这种情况、行被别的配置层重新打开、包名被上游换掉都报出来，并以失败退出。

### 端到端探测

```sh
node bin/dsh-privacy.mjs probe [--strict] [--template headless,web]
```

`probe` 不碰你的 `DSH_HOME`。它在临时目录里各建一个 headless 和 web profile，先不打 patch、再打上 patch，分别：

- 把模型端点和 OTel 端点指向本地假服务，记录请求体里的字段和请求头；
- 把其余所有出站连接通过一个本地代理，只记录目标并拒绝连接；
- Web 下建会话、发消息、记一条反馈（触发 OTel 上传），并检查四个 preset 都没有 `broken`。

判定标准：

- 不打 patch 时，必须能观察到附加字段；web 下还必须观察到 OTel 上传。观察不到，就说明探测没能触发，结果按"不确定"处理，不算通过。
- 打上 patch 后，必须没有附加字段、没有 OTel 上传、没有其他出站连接、没有 preset 坏掉，并且模型请求照常发出。

探测时不会有任何数据离开本机。代理只能看到遵守代理设置的连接，所以探测结果是下限，不能证明"没有别的外联"。源码层面的排查见 [VERIFICATION.md](VERIFICATION.md)。

### 可选：固定匿名 id

```sh
node bin/dsh-privacy.mjs pin-anonymous-id     # $DSH_HOME/.anonymous-user-id 改成公共值 00000000-0000-4000-8000-000000000000
node bin/dsh-privacy.mjs unpin-anonymous-id   # 恢复原来的 id
```

这不是"关闭"：请求头照样发送，只是值换成所有固定过的用户共用的公共值。服务端无法再按 id 区分你，但这个值本身表明"装了本 patch"。默认不做，自己权衡。

## 为什么不做成 bundle

dsh 支持把 patch 打成 bundle，并在 `package.json` 里写 `engines.dsh` 绑定版本。但实测发现：

- 版本对不上时，dsh 会**整个跳过这个 bundle**，只在 stderr 打一行，照常启动，数据照常发出。
- 也就是说，dsh 一升级，隐私保护就无声地没了。

所以本项目把行写进 profile 自己的 patch 文件，再靠 `check` 和版本表来发现失效。

## 环境变量 `DSH_TELEMETRY_DISABLED`

dsh 自带这个开关，但它**只关 `session-telemetry-otel` 这一行**。会话日志、插件清单、桌面版产品分析它都管不到。本项目不依赖它；想多一层保险，可以同时设置。

## 许可证

MIT
