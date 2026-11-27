# dsh-privacy-patch

English | [中文](README.md)

Turns off the data that [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`dsh`) sends beyond the model request itself: the session-log copy, the plugin inventory, OpenTelemetry feedback telemetry and desktop product analytics. Optionally it also turns off networked features: web search, web fetch, session-title requests and account sign-in.

dsh source is not modified. The patch disables rows through dsh's own configuration layer (the profile's `cordis.patch.yml`). Every rule is tied to verified dsh versions, and the repo ships a checker and an end-to-end probe so the patch cannot silently stop working after a dsh upgrade.

> Unofficial community project, not affiliated with DeepSeek.

## What dsh sends by default

| Row id | Default behaviour | Tier |
|---|---|---|
| `session-log-deepseek` | Adds an incremental session log (`dsh_session_log`) to every DeepSeek model request: tool input/output, working directory. It goes wherever `DEEPSEEK_BASE_URL` points, third-party gateways included. | core |
| `plugin-package-inventory-deepseek` | Adds installed plugin names and versions (`dsh_plugin_packages`) to every request. | core |
| `deepseek-llm-api-extensions` | Registry for the two fields above; disabling it also blocks fields added later. | core |
| `session-telemetry-otel` | On feedback, uploads the session log and the anonymous id to `dsh-otel-collector.deepseeksvc.com`. | core |
| `desktop-product-telemetry`, `product-analytics` | Desktop UI events, OS/CPU details, device id. | core |
| `web-search-deepseek`, `web-deepseek-api`, `web-fetch-http`, `tool-web` | Web search and fetch. With non-DeepSeek models, search still goes to `api.deepseek.com` by default. | strict |
| `session-title-llm` | One extra model request per session to title it. | strict |
| `tool-plugin-manager` | Lets the model install plugins from npm or git. | strict |
| `deepseek-account` | DeepSeek sign-in (device id, model, OS version) and notification polling. | strict |
| `ui-plugin-manager` | Pings npm registries when a plugin detail opens (probe off; row kept). | strict |

**Core** leaves dsh's features intact. **Strict** removes features.

Rows marked ※ were confirmed by reading the `0.2.3-alpha.2` source, not observed at runtime: `desktop-product-telemetry`, `product-analytics`, `deepseek-account`, `ui-plugin-manager`, the search default for non-DeepSeek models, and remote Markdown images. Turning them off was confirmed in the merged config only. The session log, the inventory and the OTel feedback upload were observed at runtime.

**Desktop app: not supported.** The `desktop` profile is managed exclusively by the Electron app, so `dsh desktop` cannot run from the CLI. `install desktop` therefore cannot verify its result and rolls back. Desktop analytics only run in that profile.

## What cannot be turned off by configuration

- The model request itself, including image attachments.
- Header `x-deepseek-harness-user-id`, a per-install random id. See `pin-anonymous-id` below.
- Header `x-deepseek-harness-session-id`, random per session.
- The User-Agent, which includes the dsh version and `dsh-profile/<name>`.
- `/models` listing requests to your model endpoint.
- Remote images in Markdown, which the Web UI loads in the browser.
- Commands the model runs (bash has network access).
- MCP servers you configure.
- The `web_search` / `web_fetch` / `plugin_manager` copies inside Web presets. Preset rows cannot be patched by id. In strict mode their providers are off, so calls fail without network access (tested).
- The desktop app's update check. It is not part of the profile config, and the desktop app is not verified here.

## Supported dsh versions

| dsh | Verified | Notes |
|---|---|---|
| `0.2.3-alpha.2` | 2026-11-26 | Full verification |
| `0.2.2-rc.5` (npm `latest`) | 2026-11-26 | Same rows as alpha.2; `probe` passes for both tiers |

On any other version, `install`, `check` and `probe` refuse to run and exit with code 2. Use `--allow-unverified` to run them anyway.

## Usage

Requires Node 20+. No dependencies.

```sh
node bin/dsh-privacy.mjs install web [--strict]   # once per profile you use
node bin/dsh-privacy.mjs check web                # after every dsh upgrade
node bin/dsh-privacy.mjs probe [--strict]         # end-to-end test against local fakes
node bin/dsh-privacy.mjs uninstall web
```

- `install` writes a marked block into `$DSH_HOME/profiles/<name>/cordis.patch.yml`.
  - It keeps existing content and makes a backup first.
  - Uninstall and reinstall find this tool's entries by content, not by the marker comments, because the Web settings writer rewrites the file and may place new rows between the markers. User rows are always kept. If someone edits one of this tool's entries, it is left in place and reported.
  - It verifies the result with `dsh <profile> --dump-config` and rolls back on failure.
  - It writes only the rows that profile has, so dsh never prints `patch: entry … not found`.
- For a dsh source checkout, add `--dsh <checkout>/apps/cli/lib/bin.js`.
- `print [--strict]` and `patches/*.patch.yml` give a plain file for `dsh <profile> --patch`, without the version gate.

**Why `check` matters.** For an unknown row id, dsh only prints one stderr line and boots normally. A renamed row would therefore silently re-enable the upload. `check` fails in that case. It also fails when another config layer re-enables a row, or when upstream swaps a row's package.

**What `probe` does.** It runs a throw-away headless profile and a web profile, without and then with the patch.
- The model and OTel endpoints point at local fakes.
- All other connections go through a local recording proxy that refuses them.
- On web, it creates a session, sends a prompt and records feedback.

It passes only if:
- the unpatched run shows the leaks (otherwise the result is inconclusive);
- the patched run shows none;
- no preset is broken;
- model requests still go out.

Nothing leaves the machine. The proxy only sees proxy-aware connections, so treat the result as a lower bound.

**Optional: `pin-anonymous-id` / `unpin-anonymous-id`.** These replace `$DSH_HOME/.anonymous-user-id` with the shared value `00000000-0000-4000-8000-000000000000`. The header is still sent: you become indistinguishable from other pinned users, but the value shows you use this patch.

**Why not a bundle?** When a bundle's `engines.dsh` no longer matches, dsh skips the whole bundle with one stderr line and keeps uploading. A dsh upgrade would silently undo the protection.

**`DSH_TELEMETRY_DISABLED`** only disables `session-telemetry-otel`. It does not cover the session log, the inventory or desktop analytics.

## License

MIT
