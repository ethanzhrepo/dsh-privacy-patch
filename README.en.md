# dsh-privacy-patch

English | [中文](README.md)

Protects your privacy when you use dsh: makes [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`dsh`) send only the requests the model needs to work, and stop uploading the session log, the plugin inventory and telemetry.

It does not change the dsh source and needs no installation: [add one config file](#add-one-config-file-recommended) to turn the uploads off, delete it to undo.

> Unofficial community project, not affiliated with DeepSeek. Targets the verified CLI / Web releases below; the desktop app has not been tested. Check again after every dsh upgrade.

## Supported dsh versions

| dsh | Verified |
|---|---|
| `0.4.0-rc.1` (npm `latest`, the default) | 2026-12-28 |
| `0.4.0-alpha.3` (npm `alpha`) | 2026-12-28 |
| `0.4.0-alpha.2` | 2026-12-28 |
| `0.4.0-alpha.1` | 2026-12-23 |
| `0.3.0-rc.5` | 2026-12-23 |
| `0.3.0-rc.4` | 2026-12-23 |
| `0.2.3-alpha.2` | 2026-11-26 |
| `0.2.2-rc.5` | 2026-11-26 |

How this was verified: [VERIFICATION.md](VERIFICATION.md). For other versions, use the [check and probe tool](#check-and-probe-tool-optional) with `--allow-unverified` and judge the results yourself.

## Effect

### No longer sent

| What dsh sent | Where to | After install |
|---|---|---|
| A copy of the session log (`dsh_session_log`): the full event record, including the working directory, every tool call's input and output, feedback, host/shell environment (`0.3.0+`), plus two subagent attribution headers (`x-deepseek-harness-session-type`, `x-deepseek-harness-subagent-parent-session-id`) | Inside DeepSeek model requests (`0.3.0+` restricts `dsh_session_log` to `*.deepseek.com` unless `DSH_SESSION_LOG_ALLOW_CUSTOM_ENDPOINTS` is set; `0.2.x` sends to any configured API endpoint) | Not sent |
| The installed plugin list (`dsh_plugin_packages`) | Inside every DeepSeek model request, to your configured API endpoint (third-party gateways included) | Not sent |
| The session log, host/shell environment (`0.3.0+`), and anonymous id, on feedback | DeepSeek's telemetry server `dsh-otel-collector.deepseeksvc.com` | Not sent |
| Web (`0.4.0-alpha.1+`) and desktop UI / compaction events with OS version, CPU, memory and device id | Same | Not sent in Web; see "Notes" for the desktop app |

All four were captured with fake endpoints: present before install, gone after it (product analytics was verified live on the `web` profile of every `0.4.0` version; see "Notes" for the desktop app).

### Also turned off by the strict tier

These are features. Turning them off removes the feature. Use `strict.patch.yml`, or `--strict` with the script.

| Feature | Before | After |
|---|---|---|
| Web search and web fetch | Queries go to `api.deepseek.com`, even if you set another API endpoint (and with other vendors' models ※). Fetch contacts the target site. | Both tools return an error and make no connection |
| Session titles | One extra model request per session (`0.4.0-alpha.1+` routes through `auxiliary-model`, preferring `deepseek-flash` automatically when DeepSeek credentials are present, even if the primary model is another vendor ※) | Title is the first message, truncated |
| Model-driven plugin install | The model can install plugins from npm or git | Gone in `sdk` (`headless` and `acp` never had it). Still present inside presets in `web` and `sdk-preset`, because preset internals cannot be patched. It asks for approval unless the session runs with full access. |
| DeepSeek account sign-in ※ | Sends device id, model and OS version; polls notifications; imports chat history from the signed-in account | The account settings page disappears (local zip chat import still works) |
| Plugin page network probe | Pings npm and npmmirror when you browse or add plugins | No speed probe (opening the detail page of an **uninstalled** offered bundle still fetches its README/images from jsdelivr / unpkg / npmmirror; `plugin-manager` requires at least one CDN source in its schema so it cannot be cleared by config) |

※ The original behaviour was confirmed by reading the source, not observed at runtime. Turning it off was confirmed in the merged config.

### Still sent

None of these can be turned off by configuration:

- **The model request itself**: system prompt, your messages, and the tool results the current step needs. This includes the full paths of the working directory and the dsh installation, which usually contain your system user name.
- **Images**: images you send and images the model reads are uploaded separately to `/v1/files` on your API endpoint, with a requested lifetime of 7 days by default (with DeepSeek models).
- **Request headers**: a per-install anonymous id (`x-deepseek-harness-user-id`, see `pin-anonymous-id`), a per-session id (`x-deepseek-harness-session-id`), and `x-deepseek-harness-compact` on compaction requests.
- **The User-Agent**, which includes the dsh version and the profile name, so don't put anything sensitive in profile names.
- **Model list requests** to your API endpoint.
- **Remote images in model replies**: the browser loads `http(s)` images in Markdown ※.
- **Commands the model runs**: bash and similar tools have network access.
- **MCP servers and optional bundles/connectors you install yourself** (such as connectors that fetch remote skills or plugin market indexes).

## Usage

### Add one config file (recommended)

```sh
f="${DSH_HOME:-$HOME/.dsh}/cordis.patch.yml"
[ -e "$f" ] && echo "$f already exists, merge by hand" || curl -fsSL --create-dirs -o "$f" \
  https://raw.githubusercontent.com/ethanzhrepo/dsh-privacy-patch/main/patches/core.patch.yml
```

This is dsh's own global user config. It applies to every profile, including ones you create later. Restart dsh and use it as usual.

- **Strict tier**: use `strict.patch.yml` instead of `core.patch.yml`.
- **The file already exists**: append the entries of the [patch](patches/core.patch.yml) to it, or replace the file if it only contains `[]`. Claude can do this for you, see below.
- **Undo**: delete the file, or only the entries marked `# dsh-privacy-patch` if you merged them. Restart dsh.
- **No version check**: nothing warns you if a dsh upgrade breaks it. After an upgrade, run `check` below or ask Claude to verify.
- Profiles such as `headless` lack some of the rows and print a few harmless `patch: entry … not found` lines at startup.

### Let Claude do it

If you would rather not do it by hand, or already have a config to merge into, ask Claude Code. Nothing to install, just tell it:

> Download https://raw.githubusercontent.com/ethanzhrepo/dsh-privacy-patch/main/skills/dsh-privacy/SKILL.md and follow it to turn off my dsh telemetry

It merges the entries into your existing config, verifies the config dsh ends up with, and can undo the change. To have it check again after every dsh upgrade, save it as a skill:

```sh
curl -fsSL --create-dirs -o ~/.claude/skills/dsh-privacy/SKILL.md \
  https://raw.githubusercontent.com/ethanzhrepo/dsh-privacy-patch/main/skills/dsh-privacy/SKILL.md
```

Then ask "is dsh telemetry still off?". Other AI assistants that can read files and run commands can follow it too, but don't ask dsh itself: until the uploads are off, its sessions are still uploaded.

### For a single launch

```sh
dsh web --patch patches/core.patch.yml
```

Writes no config, but you have to pass it every time; a launch without it uploads as usual. `--patch` must come right after the profile name.

### Check and probe tool (optional)

Requires Node 20+ (and whichever Node version your `dsh` requires). No dependencies.

```sh
git clone https://github.com/ethanzhrepo/dsh-privacy-patch.git
cd dsh-privacy-patch
```

**Check that it works**, after every dsh upgrade. This covers every method above except `--patch`. Add `--strict` if you use the strict tier:

```sh
git pull && node bin/dsh-privacy.mjs check web    # prints every row; last line OK
```

A failing `check` means the protection is not in effect. Either dsh renamed something, or another config layer turned an upload back on. If the new dsh version has not been verified here yet, the tool refuses to run (exit code 2). Wait for an update, or run `check` and `probe` with `--allow-unverified` and judge the result yourself.

**Install into one profile** instead of all of them:

```sh
node bin/dsh-privacy.mjs install web
```

- It checks the dsh version first, verifies the final config afterwards, and restores the old file if that fails. Profiles without it keep uploading.
- `install <profile> --strict` also turns off the features above.
- All shipped templates (`web`, `headless`, `sdk`, `sdk-preset`, `acp`, `sdk-minimal`, and `cua-mcp`, which has no model/telemetry rows to patch) and your own profiles (`install acme`) work the same way.
- `DSH_HOME` is honoured like dsh does (default `~/.dsh`).
- For a dsh source checkout, add `--dsh <checkout>/apps/cli/lib/bin.js`.
- `uninstall web` removes only what this tool wrote. Your own config stays as it was.

**See it for yourself:**

```sh
node bin/dsh-privacy.mjs probe [--strict]
```

The probe runs dsh twice in a temporary directory, without and then with the patch, against a fake API endpoint and a fake telemetry endpoint, and prints what each run sent. It takes about two minutes, never touches your own dsh config, and nothing leaves the machine.

**Optional: pin the anonymous id.** `pin-anonymous-id` replaces it with the shared value `00000000-0000-4000-8000-000000000000`; `unpin-anonymous-id` restores yours. The header is still sent. You become indistinguishable from other pinned users, but the value shows you use this tool. It is off by default.

### Notes

- **The desktop app has not been tested.** According to the source and a config composed offline, it reads the same global config file, so the four uploads under "No longer sent" should be off there too. It was never actually run that way, and the script cannot check it. The desktop-only `remote-config` (`https://harness.deepseek.com/api/v0/config`) and auto-update checks are not affected and still connect.

## Security

What the tool does and does not do, and its safety guarantees and limits: [SECURITY.md](SECURITY.md). It is a few hundred lines of Node.js with no dependencies, small enough to read.

## License

MIT
