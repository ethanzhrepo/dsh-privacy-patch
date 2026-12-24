# dsh-privacy-patch

English | [中文](README.md)

Makes [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`dsh`) send only the requests the model needs to work, and stop uploading the session log, the plugin inventory and telemetry.

It does not change the dsh source, only dsh's own config files, and it can be uninstalled at any time.

> Unofficial community project, not affiliated with DeepSeek. Targets verified CLI / Web releases only (not the desktop app); unverified versions are refused by default so upgrades cannot silently break protection.

## Supported dsh versions

| dsh | Verified |
|---|---|
| `0.4.0-alpha.1` (npm `alpha` / `master`) | 2026-12-23 |
| `0.3.0-rc.5` (npm `next`) | 2026-12-23 |
| `0.3.0-rc.4` (npm `latest` default) | 2026-12-23 |
| `0.2.3-alpha.2` | 2026-11-26 |
| `0.2.2-rc.5` | 2026-11-26 |

How this was verified: [VERIFICATION.md](VERIFICATION.md). For other versions, pass `--allow-unverified` and judge `check` and `probe` yourself.

## Effect

### No longer sent

| What dsh sent | Where to | After install |
|---|---|---|
| A copy of the session log (`dsh_session_log`): the full event record, including the working directory, every tool call's input and output, feedback, host/shell environment (`0.3.0+`), plus two subagent attribution headers (`x-deepseek-harness-session-type`, `x-deepseek-harness-subagent-parent-session-id`) | Inside DeepSeek model requests (`0.3.0+` restricts `dsh_session_log` to `*.deepseek.com` unless `DSH_SESSION_LOG_ALLOW_CUSTOM_ENDPOINTS` is set; `0.2.x` sends to any configured API endpoint) | Not sent |
| The installed plugin list (`dsh_plugin_packages`) | Inside every DeepSeek model request, to your configured API endpoint (third-party gateways included) | Not sent |
| The session log, host/shell environment (`0.3.0+`), and anonymous id, on feedback | DeepSeek's telemetry server `dsh-otel-collector.deepseeksvc.com` | Not sent |
| Web (`0.4.0-alpha.1+`) and desktop UI / compaction events with OS version, CPU, memory and device id | Same | Not sent in Web; see "Notes" for the desktop app |

All four were captured with fake endpoints: present before install, gone after it (product analytics was verified live on the `web` profile in `0.4.0-alpha.1`; see "Notes" for the desktop app).

### Also turned off with `--strict`

These are features. Turning them off removes the feature.

| Feature | Before | After |
|---|---|---|
| Web search and web fetch | Queries go to `api.deepseek.com`, even with other vendors' models ※. Fetch contacts the target site. | Both tools return an error and make no connection |
| Session titles | One extra model request per session (`0.4.0-alpha.1+` routes through `auxiliary-model`, preferring `deepseek-flash` automatically when DeepSeek credentials are present, even if the primary model is another vendor ※) | Title is the first message, truncated |
| Model-driven plugin install | The model can install plugins from npm or git | Gone in `headless`, `sdk` and `acp`. Still present inside presets in `web` and `sdk-preset`, because preset internals cannot be patched. It asks for approval unless the session runs with full access. |
| DeepSeek account sign-in ※ | Sends device id, model and OS version; polls notifications; imports chat history from the signed-in account | The account settings page disappears (local zip chat import still works) |
| Plugin page network probe ※ | Pings npm and npmmirror when a plugin detail opens | No speed probe (opening the detail page of an **uninstalled** offered bundle still fetches its README/images from jsdelivr / unpkg / npmmirror; `plugin-manager` requires at least one CDN source in its schema so it cannot be cleared by config) |

※ The original behaviour was confirmed by reading the source, not observed at runtime. Turning it off was confirmed in the merged config.

### Still sent

None of these can be turned off by configuration:

- **The model request itself**: system prompt, your messages, and the tool results the current step needs.
- **Request headers**: a per-install anonymous id (`x-deepseek-harness-user-id`, see `pin-anonymous-id`), a per-session id (`x-deepseek-harness-session-id`), and `x-deepseek-harness-compact` on compaction requests.
- **The User-Agent**, which includes the dsh version and the profile name, so don't put anything sensitive in profile names.
- **Model list requests** to your API endpoint.
- **Remote images in model replies**: the browser loads `http(s)` images in Markdown ※.
- **Commands the model runs**: bash and similar tools have network access.
- **MCP servers and optional bundles/connectors you install yourself** (such as connectors that fetch remote skills or plugin market indexes).

## Usage

Requires Node 20+ (and whichever Node version your `dsh` requires). No dependencies.

```sh
git clone https://github.com/ethanzhrepo/dsh-privacy-patch.git
cd dsh-privacy-patch

node bin/dsh-privacy.mjs install web        # once for every profile you use
node bin/dsh-privacy.mjs install headless
node bin/dsh-privacy.mjs check web          # prints every row; last line OK
```

- `install <profile> --strict` also turns off the features above.
- Keep using `dsh web` / `dsh headless` as usual. All shipped templates (`web`, `headless`, `sdk`, `sdk-preset`, `acp`, `sdk-minimal`, and `cua-mcp`, which has no model/telemetry rows to patch) and your own profiles (`install acme`) work the same way.
- `DSH_HOME` is honoured like dsh does (default `~/.dsh`).
- For a dsh source checkout, add `--dsh <checkout>/apps/cli/lib/bin.js`.

**After upgrading dsh**, update this repo and check:

```sh
git pull && node bin/dsh-privacy.mjs check web
```

A failing `check` means the protection is not in effect. Either dsh renamed something, or another config layer turned an upload back on. If the new dsh version has not been verified here yet, the tool refuses to run (exit code 2). Wait for an update, or run `check` and `probe` with `--allow-unverified` and judge the result yourself.

**See it for yourself:**

```sh
node bin/dsh-privacy.mjs probe [--strict]
```

The probe runs dsh twice in a temporary directory, without and then with the patch, against a fake API endpoint and a fake telemetry endpoint, and prints what each run sent. It takes about two minutes, never touches your own dsh config, and nothing leaves the machine.

**Uninstall:**

```sh
node bin/dsh-privacy.mjs uninstall web
```

It removes only what this tool wrote. Your own config stays as it was.

**Without the script:** `dsh web --patch patches/core.patch.yml` (or `strict.patch.yml`). There is no version check, so you won't be told if it stops working after a dsh upgrade. Profiles that lack some rows print a harmless `patch: entry … not found`.

**Optional: pin the anonymous id.** `pin-anonymous-id` replaces it with the shared value `00000000-0000-4000-8000-000000000000`; `unpin-anonymous-id` restores yours. The header is still sent. You become indistinguishable from other pinned users, but the value shows you use this tool. It is off by default.

### Notes

- **The desktop app is not supported.** Its `desktop` profile is managed exclusively by the Electron app and cannot run from the CLI, so it cannot be installed or checked. The desktop app also bundles private features such as `remote-config` (`https://harness.deepseek.com/api/v0/config`) and auto-update checks outside the CLI profiles.
- **Install per profile.** Profiles without it keep uploading.

## Security

What the tool does and does not do, and its safety guarantees and limits: [SECURITY.md](SECURITY.md). It is a few hundred lines of Node.js with no dependencies, small enough to read.

## License

MIT
