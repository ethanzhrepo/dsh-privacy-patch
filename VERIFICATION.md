# 验证记录

2026-11-26，macOS，Node 24.22.3。

被测版本：
- **α**：dsh `0.2.3-alpha.2`，源码构建，commit `4b399c39a6`；
- **rc5**：dsh `0.2.2-rc.5`，npm 包 `@deepseek-ai/dsh@0.2.2-rc.5`。

所有测试都在临时的 `DSH_HOME` 里进行。模型端点和 OTel 端点都指向本地假服务；其余出站连接走本地代理，只记录、不放行。整个过程没有数据发出本机。下文每项都标明在哪个版本上跑过。

## 1. 找出外联点

**源码排查**（只做了 α）：从 `packages/bundle/{base,headless,web-app,sdk-app,sdk-minimal,acp-app}` 的 `cordis.patch.yml` 出发，逐行查对应包源码里的 `fetch`、`http(s).request`、WebSocket、硬编码地址、OTLP exporter，以及 `apps/cli/src` 启动器。结论：

- 只有两个插件往 DeepSeek 模型请求里加附加字段：`session-log-deepseek` 和 `plugin-package-inventory-deepseek`。它们都通过 `deepseek-llm-api-extensions` 注册。
- `DSH_TELEMETRY_DISABLED` 只作用于 `session-telemetry-otel`。
- 启动器不做更新检查。
- 请求头 `x-deepseek-harness-user-id` / `-session-id` 在 `packages/llm/llm-deepseek/src/adapter.ts` 里写死，没有配置项；用户 id 来自 `$DSH_HOME/.anonymous-user-id`。

README 里标 ※ 的几条，我对照源码逐条核对过：
- 账号登录：`account/deepseek-account/src/index.ts` 的 `auth_exchange` 请求带 `device_id`、`device_model`、`os_version`。
- 非 DeepSeek 模型的搜索默认值：`web/web/src/index.ts` 的 `OTHER_ROUTE_SEARCH_PROVIDER`，即 `deepseek-search-api`；对应 `web-deepseek-api/src/search.ts` 里的 `https://api.deepseek.com/v1/tools`。
- 插件页探测：`client/ui-plugin-manager/src/index.ts` 会 ping `registry.npmjs.org` 和 `registry.npmmirror.com`。
- Markdown 远程图片：`client/ui-primitives/src/markdown/render.tsx` 放行 `http:` / `https:` 图片地址。
- 产品分析：`client/product-analytics/src/environment.ts` 和 `index.ts` 会附带系统版本、CPU 型号和核数、内存大小、`device_id`、`user_id`。

**运行时**（只做了 α，默认配置）：headless 跑一次任务、web 常驻 45 秒，期间设 `HTTPS_PROXY` / `HTTP_PROXY` 指向记录代理。结果：

- 代理没有记录到任何连接。
- 发往模型端点的请求体，除了模型字段，还有 `dsh_session_log` 和 `dsh_plugin_packages`。
- 首次运行会生成 `$DSH_HOME/.anonymous-user-id`。

**浏览器**（只做了 α，默认配置）：无头 Chromium 打开 dsh Web 界面，拦下所有非本机请求。首页加载的过程中没有任何外部请求；没有逐个页面点过。

## 2. 关闭方式

| 检查 | 版本 | 结果 |
|---|---|---|
| 目标行在各模板默认配置里的位置和包名 | α、rc5 | 14 行都是顶层行，两版完全一致。preset 内的 `tool-web`、`tool-plugin-manager` 是嵌套副本，按 id 打不到 |
| 核心档在 headless、web、sdk、sdk-minimal 上 | α：四个模板；rc5：sdk、sdk-minimal（headless、web 见第 3 节） | 请求里不再有 `dsh_*` 字段；模型请求照常发出；stderr 没有警告；α 的 Web 四个 preset 都没有 `broken` |
| Web 下记一条反馈（`sessionFeedback/record`） | α、rc5 | 不打 patch：OTel 假端点收到 1 次上传；打上 patch：0 次 |
| 严格档关掉 `web` 服务行（早期方案） | α | standard、ptc、cordis 三个 preset 变成 `broken: tool-web … waiting for web`，stderr 为空。所以严格档保留 `web` 行，只关它背后的提供方 |
| 严格档（最终方案）下，Web preset 里调用 `web_search` / `web_fetch` | α、rc5 | 分别报 `no usable web provider is registered` 和 `configured web provider "http" is not registered`；代理记录 0 次连接 |
| 版本对不上的 bundle（`engines.dsh` 写成别的版本） | α | 安装时被拒绝。已装的 bundle 在版本对不上后被整个跳过，stderr 一行 `skipping profile bundle`，附加字段重新出现。所以不用 bundle 交付 |
| patch 里写一个不存在的行 id | α | dsh 只在 stderr 打 `patch: entry "…" not found`，退出码 0 |

## 3. `dsh-privacy probe`

两个版本 × 两档 × headless、web 两个模板，全部 `probe OK`：

```
核心档（α 与 rc5 输出相同）：
  headless: without patch: 2 model requests, extra fields [dsh_session_log, dsh_plugin_packages], OTel uploads 0
            with patch:    2 model requests, extra fields [], OTel uploads 0, other egress []
  web:      without patch: 2 model requests, extra fields [dsh_session_log, dsh_plugin_packages], OTel uploads 1
            with patch:    2 model requests, extra fields [], OTel uploads 0, other egress []
严格档：同上，但打上 patch 后只有 1 个模型请求（会话标题请求没有了）。
headers still sent: user-agent, x-deepseek-harness-user-id, x-deepseek-harness-session-id
```

## 4. `install` / `check` / `uninstall`

α 和 rc5 各自在 web、headless、sdk、acp、sdk-minimal 五个随附 profile 上依次跑：核心档 `install` → `check` → 严格档 `install` → `check`。全部退出码 0，每个文件里只有一组本工具的条目。

| 模板 | 核心档写入行数 | 严格档写入行数 |
|---|---|---|
| web | 6 | 14 |
| headless / sdk / acp | 4 | 11 |
| sdk-minimal | 3 | 3 |

其他情况：

| 场景 | 版本 | 结果 |
|---|---|---|
| 随附 profile 第一次用、还没有目录 | α、rc5 | `install` 先让 dsh 生成目录，再写入 |
| 已有用户条目（`agent-default-model`） | α、rc5 | 本工具的条目追加在后面，用户条目照常生效；`uninstall` 后用户条目原样保留 |
| 只有 `[]` 的新文件 | α、rc5 | 替换成本工具的条目；`uninstall` 后恢复 `[]` |
| flow 风格的非空列表 | α、rc5 | 拒绝写入，给出说明，退出码 1，文件不变 |
| 未验证的 dsh 版本（假 `--version` 输出 `9.9.9`） | α | 拒绝运行，退出码 2 |
| 用 dsh 自带的 `yaml` 库（2.9.0）重放 Web 设置页的写法：新增一条设置，再把 `ui-plugin-manager` 改成 `registryProbeEnabled: true` | α | 新增的设置行落在两个标记注释之间。`check` 报 `NOT CONFIGURED ui-plugin-manager`，退出码 1。`uninstall` 删掉本工具的 13 条，被改过的那条和用户的设置都保留并给出提示。重新 `install` 后 `check` 通过 |
| `dsh plugin --profile web add <bundle>` | α | 不改动 profile 的 patch 文件，`check` 仍然通过 |
| 在 `$DSH_HOME/cordis.patch.yml` 里把 `session-log-deepseek` 重新打开 | α | `check` 报 `STILL ON`，退出码 1 |
| `pin-anonymous-id` / `unpin-anonymous-id` | α | 固定后请求头 `x-deepseek-harness-user-id` 变成公共值；取消后恢复成原来的 id |

## 没有验证的

- **桌面 App**：名为 `desktop` 的 profile 只能由 Electron 应用管理，命令行起不来，本工具不支持。`desktop-product-telemetry`、`product-analytics` 在 web profile 里只在配置层面确认已关闭，没有实际触发上传。
- **账号登录和通知轮询**：没有真实账号，只在配置层面确认 `deepseek-account` 已关闭。
- **`ui-plugin-manager` 的 npm 探测**：只确认了配置值 `registryProbeEnabled: false` 已生效，没有打开插件详情页去触发探测。
- **Web 设置页真实的保存流程**：上面用 dsh 自带的同一个 `yaml` 库重放了它的写法，没有在浏览器里点过。
- **不遵守代理设置的连接**：运行时测试看不到，只靠源码排查。
- **rc5 的源码**：没有逐行排查，靠的是目标行、包名与 α 一致，加上 `probe` 的结果。
- **Linux 和 Windows**。
