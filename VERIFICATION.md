# 验证记录

## 2026-12-28 跟进验证（`0.4.0-alpha.2`、`0.4.0-alpha.3`、`0.4.0-rc.1`）

macOS，Node `26.15.1`；安装 / 检查 / 卸载和 `probe` 另由 CI 在 Linux、Node 24 上运行。被测版本均来自 npm：`0.4.0-rc.1`（`latest` / `next`，commit `a27af8b272`）、`0.4.0-alpha.3`（`alpha`，commit `aea4633933`）、`0.4.0-alpha.2`（commit `22f5e5ba5f`）。

### 1. 上游变更

对照 `dsh-v0.4.0-alpha.1..dsh-v0.4.0-rc.1`：

- 目标包里，`plugin-manager` 和 `ui-plugin-manager` 各改了一行插件引用解析，`llm-deepseek` 只改了图片 token 与计价，其余没有源码改动。
- 内置模板新增 `session-search-sqlite`（本地会话搜索索引）、`input-trigger`、`client-commands`，均不联网。
- 源码里的外部域名清单没有变化。`remote-config` 仍只在桌面端的 `apps/desktop-host` 里。

### 2. `dsh-privacy probe` 与安装流程

- 3 个版本 × 2 档 × `headless`、`web` 共 12 组，全部 `probe OK`，输出与 `0.4.0-alpha.1` 相同。
- 3 个版本 × 7 个模板的 `install` → `check` → 严格档 `install` → `check` → `uninstall`（`test/cycle.mjs`）全部通过，patch 文件逐字节还原。
- 3 个版本 × 7 个模板的 `--dump-default-config` 与 dsh 自带的 `yaml` 包比对，全部一致。

### 3. 更严格的抓包（只做了 `0.4.0-rc.1`）

`probe` 的假模型只返回 400，也看不到绕过代理的连接。这次让假模型正常返回，触发子代理、`web_search`、`web_fetch` 和 `read_image`，在每个 Node 进程的 socket 与 DNS 层记录并拦截非本机连接，并用无头 Chrome 自动点击 Web 界面：

| | 请求里的 `dsh_*` 字段和子代理请求头 | OTel 上传 | 非本机连接 |
|---|---|---|---|
| 不打 patch | 有 | Web 2 次 | `api.deepseek.com`（搜索）、被抓取的网站 |
| 核心档 | 无 | 0 | 同上；另外在插件页浏览、添加插件时连接 `registry.npmjs.org` 和 `registry.npmmirror.com` |
| 严格档 | 无 | 0 | 无 |

- 浏览器没有向任何外部地址发请求。
- `web_search` 在 `DEEPSEEK_BASE_URL` 指向本机时仍连接 `api.deepseek.com`。
- 模型请求的首条消息包含工作目录和 dsh 安装目录的完整路径。
- 图片通过 `POST /v1/files` 单独上传，默认过期时间 7 天（`DEFAULT_FILE_EXPIRY_SECONDS`，`0.2.2-rc.5` 起就是如此）。

### 4. 全局配置文件

`$DSH_HOME/cordis.patch.yml` 在 profile 自己的 patch 之后、`--patch` 之前应用。把 `patches/core.patch.yml` 或 `strict.patch.yml` 直接放在这里：

- `versions.json` 里全部 8 个版本 × 2 档 × 各自的内置模板，最终配置里目标行全部关闭；放好之后再新建的 profile 同样生效（`0.4.0-rc.1`）。
- `0.4.0-rc.1` 上两档 × `headless`、`web` 按第 3 节的方法抓包，结果与逐个 profile 安装相同。
- 桌面版只离线验证：用 dsh 自己的 `composeEntries` 合成 `base` + `web-app` + `desktop-host` 三层再叠加这个文件，核心档 6 行全部关闭。没有运行过桌面 App。

---

## 2026-12-23 跟进验证（`0.3.0-rc.4`、`0.3.0-rc.5`、`0.4.0-alpha.1`）

macOS，Node `24.22.3`（另在 Node `22.13.0` 上跑了本工具单元测试）。

被测版本：
- **0.4.0-alpha.1**：npm `@deepseek-ai/dsh@0.4.0-alpha.1`（`alpha` 通道，对应上游 `master` tag `dsh-v0.4.0-alpha.1`，commit `e018ed8b99`）；
- **0.3.0-rc.5**：npm `@deepseek-ai/dsh@0.3.0-rc.5`（`next` 通道，tag `dsh-v0.3.0-rc.5`，commit `42235f1263`）；
- **0.3.0-rc.4**：npm `@deepseek-ai/dsh@0.3.0-rc.4`（`latest` 默认版本，tag `dsh-v0.3.0-rc.4`，commit `22a53e17f6`）。

所有运行时测试都在临时的 `DSH_HOME` 里进行，模型端点与 OTel 端点指向本机假服务，代理指向记录并拒绝连接的本机代理，没有数据发出本机。

### 1. 上游变更与外联点复核

对照 `dsh-v0.2.3-alpha.2..dsh-v0.4.0-alpha.1` 的全部 bundle 补丁、`apps/cli`、`packages/boot`、遥测/账号/网络/LLM 包源码，以及 `0.4.0-alpha.1` 全部 7 个内置模板激活的约 240 个包源码做全量网络调用扫描（`fetch`、`http(s).request`、`WebSocket`、OTLP exporter、硬编码外部地址）。结论：

- **14 个目标行的 id 与包名全部保持不变**，且没有新的默认外发遥测或模型请求扩展插件进入内置 CLI/Web 模板。
  - `deepseek-llm-api-extensions` 的注册方仍只有 `session-log-deepseek` 和 `plugin-package-inventory-deepseek`。
  - 新增的 `@deepseek-ai/dsh-remote-config`（拉取 `https://harness.deepseek.com/api/v0/config`）只包含在桌面端私有的 `apps/desktop-host` 组合中，不在 npm CLI / Web 内置模板里。
  - 新增的 `@deepseek-ai/dsh-upstream-skills` 虽位于 `base`，但仅在安装并注册了依赖它的外部连接器插件（如 `tencent-meeting`、`wecom`）时才会向 `codeload.github.com` 下载 skill；内置模板无调用方。
  - `@deepseek-ai/dsh-plugin-market` 仅通过可选 bundle `@deepseek-ai/dsh-experimental-plugin-market-bundle` 挂载；未开启该可选 bundle 时 preset 内的 `tool-plugin-market` 不注册任何工具。
  - 新增的 `@deepseek-ai/dsh-deepseek-chat-import` 对 `deepseekAccount` 是可选注入；`--strict` 禁用 `deepseek-account` 后仅隐藏账号导入路由，本地 zip 导入正常且不报错。
- **行为变化**：
  - **Web 产品分析默认启用（`0.4.0-alpha.1` 起）**：`web-app/cordis.patch.yml` 将 `desktop-product-telemetry` 和 `product-analytics` 的启用条件从仅限 `desktop` 扩展为 `desktop` 以及带有 `runtimeVersion` 的 `web` profile，客户端也移除 `'dshDesktop' in globalThis` 限制，并在 Host 侧额外上报 `context_compression` 事件。核心档已禁用这两行。
  - **`session-log-deepseek` 主机名限制与新请求头（`0.3.0+`）**：`dsh_session_log` 现在默认只发往 `*.deepseek.com`（除非设置了 `DSH_SESSION_LOG_ALLOW_CUSTOM_ENDPOINTS`），载荷新增宿主/shell 环境信息；同时通过 `deepseek-llm-api-extensions` 额外注册了 `x-deepseek-harness-session-type` 与 `x-deepseek-harness-subagent-parent-session-id` 请求头（不受 `config.enabled` 控制，但禁用 `session-log-deepseek` 与 `deepseek-llm-api-extensions` 后均会关闭）。`plugin-package-inventory-deepseek`（`dsh_plugin_packages`）仍无主机名限制，会发往任意 `DEEPSEEK_BASE_URL`。
  - **`session-telemetry-otel` 与 `DSH_TELEMETRY_DISABLED`（`0.3.0+` / `0.4.0-alpha.1`）**：反馈上报新增宿主与 shell/沙箱环境信息及分批冲刷。`DSH_TELEMETRY_DISABLED`（与 `DSH_TELEMETRY_MODE=DISABLED`）现在同时作用于 `session-telemetry-otel`、`desktop-product-telemetry` 和 `product-analytics`，但仍不覆盖 `session-log-deepseek` 与 `plugin-package-inventory-deepseek`。
  - **`llm-deepseek` 硬编码请求头**：上下文压缩请求新增 `x-deepseek-harness-compact: 1`。
  - **新增内置模板**：新增 `sdk-preset`（目标包同 `sdk`，另在 `standard`/`chat`/`ptc`/`cordis` preset 中含 `tool-web` 与 `tool-plugin-manager` 副本）与 `cua-mcp`（纯本地 Computer Use MCP 服务，无模型适配器与遥测行，目标包为 0）。`web` 和 `sdk-preset` 还新增了 `chat` preset（内含 `tool-web`）。
  - **其余需说明的边界**：
    - `0.4.0-alpha.1` 新增的 `@deepseek-ai/dsh-auxiliary-model` 在启动时不发请求；未启用 `--strict` 时，`session-title-llm` 会经由它自动优先选用 `deepseek-account/deepseek-flash` 或 `deepseek-official/deepseek-flash`（若配置了 DeepSeek 凭据，即使用第三方主模型，首条消息也会发给 DeepSeek 生成标题）；启用 `--strict` 会直接关闭 `session-title-llm`，无其他默认启用插件调用 `auxiliaryModel`。
    - `packages/util/plugin-detail`（`plugin-manager` 的传递依赖，`0.2.3-alpha.2` 起已有）在用户手动打开**未安装**的推荐插件详情页时会从 `cdn.jsdelivr.net`、`unpkg.com`、`registry.npmmirror.com` 拉取 README 与图片；`plugin-manager` 的 `detailNpmFileSources` 校验为 `.min(1)`，无法通过配置清空。
    - `ui-settings-account` 的反馈问卷链接（`contactFormUrl`，飞书表单）仅在用户主动点击时打开外部页面并预填 `uid`/`harness_version`/`device_info`/`screen_resolution`，不会自动请求；Web 插件页的 `listVersions` 仅在用户主动点击刷新时对已安装的第三方 npm 插件查询更新。

### 2. YAML 解析器一致性验证

使用 dsh 自带的 `yaml` 包对 3 个版本 × 7 个模板共 21 份 `--dump-default-config` 输出与 `lib/yaml.mjs` 逐一比对，全部 `ALL IDENTICAL`（无差异）。

### 3. `dsh-privacy probe`（3 个版本 × 2 档 × `headless`、`web`）

`probe` 设置 `DSH_SESSION_LOG_ALLOW_CUSTOM_ENDPOINTS=127.0.0.1` 以在本地假端点触发 `dsh_session_log`，并在临时 `DSH_HOME` 中直接使用模板同名 profile（`headless`/`web`）并在 Web 端额外触发一次 `productAnalytics/report` RPC。全部 6 组均输出 `probe OK`，且无任何 `broken` preset、无代理捕获外联：

```
0.4.0-alpha.1：
  核心档：
    headless: without patch: 2 model requests, extra fields [dsh_session_log, dsh_plugin_packages], OTel uploads 0, other egress []
              with patch:    2 model requests, extra fields [], OTel uploads 0, other egress []
    web:      without patch: 2 model requests, extra fields [dsh_session_log, dsh_plugin_packages], OTel uploads 2 (feedback 1, product analytics 1), other egress []
              with patch:    2 model requests, extra fields [], OTel uploads 0 (feedback 0, product analytics 0), other egress []
  严格档：同上，但打上 patch 后 headless 与 web 均只有 1 个模型请求（会话标题请求消失）。

0.3.0-rc.4 与 0.3.0-rc.5（两版输出相同）：
  核心档：
    headless: without patch: 2 model requests, extra fields [dsh_session_log, dsh_plugin_packages], OTel uploads 0, other egress []
              with patch:    2 model requests, extra fields [], OTel uploads 0, other egress []
    web:      without patch: 2 model requests, extra fields [dsh_session_log, dsh_plugin_packages], OTel uploads 1, other egress []
              with patch:    2 model requests, extra fields [], OTel uploads 0, other egress []
  严格档：同上，但打上 patch 后均只有 1 个模型请求。

headers still sent: user-agent, x-deepseek-harness-user-id, x-deepseek-harness-session-id
```

### 4. `install` / `check` / `uninstall` 与边界测试

3 个版本分别在全部 7 个内置模板上跑通：核心档 `install` → `check` → 严格档 `install` → `check` → `uninstall`，全部退出码 0：

| 模板 | 核心档写入行数 | 严格档写入行数 |
|---|---|---|
| `web` | 6 | 14 |
| `headless` / `sdk` / `sdk-preset` / `acp` | 4 | 11 |
| `sdk-minimal` | 3 | 3 |
| `cua-mcp` | 0（无目标行） | 0（无目标行） |

此外还验证了：
- 单元测试（`node --test test/unit.test.mjs`）：Node `22.13.0` 与 `24.22.3` 均 8/8 通过，覆盖 YAML 解析器（含流式 `!!js`、含冒号引号键、CRLF、非法语法拒绝）、合并/卸载、编辑条目保留、`v0.1.0` 旧版无行内标记块升级与卸载、行判定、`dshHome`（含 Windows `~\`）、原子写入与备份轮转。
- 在 `0.4.0-alpha.1` 上实测 `v0.1.0` 旧版 `cordis.patch.yml` 升级与卸载（无重复条目、用户条目保留）、`$DSH_HOME/cordis.patch.yml` 重新打开 `session-log-deepseek` 时 `check` 报 `STILL ON` 退出码 1、未验证版本（`9.9.9`）退出码 2、`DSH_HOME` 尚未存在时执行 `pin-anonymous-id` 自动创建目录并写入。

---

## 2026-11-26 初版验证（`0.2.3-alpha.2`、`0.2.2-rc.5`）

2026-11-26，macOS，Node 24.22.3。

被测版本：
- **α**：dsh `0.2.3-alpha.2`，源码构建，commit `4b399c39a6`；
- **rc5**：dsh `0.2.2-rc.5`，npm 包 `@deepseek-ai/dsh@0.2.2-rc.5`。

所有测试都在临时的 `DSH_HOME` 里进行。模型端点和 OTel 端点都指向本地假服务；其余出站连接走本地代理，只记录、不放行。整个过程没有数据发出本机。下文每项都标明在哪个版本上跑过。

### 1. 找出外联点

**源码排查**（只做了 α）：从 `packages/bundle/{base,headless,web-app,sdk-app,sdk-minimal,acp-app}` 的 `cordis.patch.yml` 出发，逐行查对应包源码里的 `fetch`、`http(s).request`、WebSocket、硬编码地址、OTLP exporter，以及 `apps/cli/src` 启动器。结论：

- 只有两个插件往 DeepSeek 模型请求里加附加字段：`session-log-deepseek` 和 `plugin-package-inventory-deepseek`。它们都通过 `deepseek-llm-api-extensions` 注册。
- 当时（`0.2.3-alpha.2`）`DSH_TELEMETRY_DISABLED` 只作用于 `session-telemetry-otel`。
- 启动器不做更新检查。
- 请求头 `x-deepseek-harness-user-id` / `-session-id` 在 `packages/llm/llm-deepseek/src/adapter.ts` 里写死，没有配置项；用户 id 来自 `$DSH_HOME/.anonymous-user-id`。

README 里标 ※ 的几条，对照源码逐条核对过：
- 账号登录：`account/deepseek-account/src/index.ts` 的 `auth_exchange` 请求带 `device_id`、`device_model`、`os_version`。
- 非 DeepSeek 模型的搜索默认值：`web/web/src/index.ts` 的 `OTHER_ROUTE_SEARCH_PROVIDER`，即 `deepseek-search-api`；对应 `web-deepseek-api/src/search.ts` 里的 `https://api.deepseek.com/v1/tools`。
- 插件页探测：`client/ui-plugin-manager/src/index.ts` 会 ping `registry.npmjs.org` 和 `registry.npmmirror.com`。
- Markdown 远程图片：`client/ui-primitives/src/client/markdown/render.tsx` 放行 `http:` / `https:` 图片地址。
- 产品分析：`client/product-analytics/src/index.ts` 与 `telemetry/host-environment/src/environment.ts`（旧版在 `client/product-analytics/src/environment.ts`）会附带系统版本、CPU 型号和核数、内存大小、`device_id`、`user_id`。

**运行时**（只做了 α，默认配置）：headless 跑一次任务、web 常驻 45 秒，期间设 `HTTPS_PROXY` / `HTTP_PROXY` 指向记录代理。结果：

- 代理没有记录到任何连接。
- 发往模型端点的请求体，除了模型字段，还有 `dsh_session_log` 和 `dsh_plugin_packages`。
- 首次运行会生成 `$DSH_HOME/.anonymous-user-id`。

**浏览器**（只做了 α，默认配置）：无头 Chromium 打开 dsh Web 界面，拦下所有非本机请求。首页加载的过程中没有任何外部请求；没有逐个页面点过。

### 2. 关闭方式

| 检查 | 版本 | 结果 |
|---|---|---|
| 目标行在各模板默认配置里的位置和包名 | α、rc5 | 14 行都是顶层行，两版完全一致。preset 内的 `tool-web`、`tool-plugin-manager` 是嵌套副本，按 id 打不到 |
| 核心档在 headless、web、sdk、sdk-minimal 上 | α：四个模板；rc5：sdk、sdk-minimal（headless、web 见第 3 节） | 请求里不再有 `dsh_*` 字段；模型请求照常发出；stderr 没有警告；α 的 Web 四个 preset 都没有 `broken` |
| Web 下记一条反馈（`sessionFeedback/record`） | α、rc5 | 不打 patch：OTel 假端点收到 1 次上传；打上 patch：0 次 |
| 严格档关掉 `web` 服务行（早期方案） | α | standard、ptc、cordis 三个 preset 变成 `broken: tool-web … waiting for web`，stderr 为空。所以严格档保留 `web` 行，只关它背后的提供方 |
| 严格档（最终方案）下，Web preset 里调用 `web_search` / `web_fetch` | α、rc5 | 分别报 `no usable web provider is registered` 和 `configured web provider "http" is not registered`；代理记录 0 次连接 |
| 版本对不上的 bundle（`engines.dsh` 写成别的版本） | α | 安装时被拒绝。已装的 bundle 在版本对不上后被整个跳过，stderr 一行 `skipping profile bundle`，附加字段重新出现。所以不用 bundle 交付 |
| patch 里写一个不存在的行 id | α | dsh 只在 stderr 打 `patch: entry "…" not found`，退出码 0 |

### 3. `dsh-privacy probe`（初版）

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

### 4. `install` / `check` / `uninstall`（初版）

α 和 rc5 各自在 web、headless、sdk、acp、sdk-minimal 五个随附 profile 上依次跑：核心档 `install` → `check` → 严格档 `install` → `check`。全部退出码 0，每个文件里只有一组本工具的条目。

其他场景（均在 α，标注 rc5 的两版都跑过）：
- 随附 profile 第一次用、还没有目录（α、rc5）：`install` 先让 dsh 生成目录，再写入。
- 已有用户条目（`agent-default-model`）（α、rc5）：本工具条目追加在后面，卸载后原样保留。
- 只有 `[]` 的新文件（α、rc5）：替换成本工具条目，卸载后恢复 `[]`。
- 嵌套 flow 风格的非空列表（α、rc5）：拒绝写入，给出说明，退出码 1，文件不变。
- 用 dsh 自带的 `yaml` 库（2.9.0）重放 Web 设置页的写法：新增一条设置，再把 `ui-plugin-manager` 改成 `registryProbeEnabled: true`（α）：`check` 失败；`uninstall` 保留被改过的那条和用户设置并给出提示；重新 `install` 后 `check` 通过。
- `dsh plugin --profile web add <bundle>`（α）：不改动 profile 的 patch 文件，`check` 仍然通过。
- `pin-anonymous-id` / `unpin-anonymous-id`（α）：固定后请求头变成公共值，取消后恢复原 id。

## 没有验证的

- **桌面 App**：没有运行过，只离线验证了配置合成（见 2026-12-28 第 4 节）。桌面版的 `remote-config` 和自动更新不在覆盖范围。
- **账号登录和通知轮询**：没有真实账号，只在配置层面确认 `deepseek-account` 已关闭。
- **Web 设置页真实的保存流程**：仅用 dsh 自带的同一个 `yaml` 库重放过写法，没有在浏览器里点击保存。
- **不遵守代理设置的连接**：`0.4.0-rc.1` 已在 socket 层抓过；更早的版本只靠源码排查。
- **Windows**。
