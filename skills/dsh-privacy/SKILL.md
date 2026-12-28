---
name: dsh-privacy
description: Protect the user's privacy in DeepSeek Harness (dsh) on this machine by turning off what it uploads beyond the model request itself (session-log copies, the installed-plugin list, feedback telemetry, product analytics). Edits one dsh config file and verifies the result. Use when the user wants dsh telemetry or uploads off, wants to check they are still off after a dsh upgrade, or wants to undo it. 帮用户关掉、检查或恢复本机 dsh（DeepSeek Harness）的遥测、会话日志上传和插件清单上报。
---

# Turn off dsh uploads

You are helping a user protect their privacy in dsh, a separate program installed on their machine. Work from outside dsh. If you are yourself running inside dsh, stop and point the user to the one-line command in the README instead: this session is already being uploaded.

Everything happens in one file, dsh's global user config: `$DSH_HOME/cordis.patch.yml`, by default `~/.dsh/cordis.patch.yml`. dsh applies it on top of every profile. Do not change dsh itself, its `node_modules`, or files under `profiles/`. Answer in the user's language.

Source of the entries (public, no login):

- core: `https://raw.githubusercontent.com/ethanzhrepo/dsh-privacy-patch/main/patches/core.patch.yml`
- strict: `https://raw.githubusercontent.com/ethanzhrepo/dsh-privacy-patch/main/patches/strict.patch.yml`
- verified dsh versions: the keys of `versions` in `https://raw.githubusercontent.com/ethanzhrepo/dsh-privacy-patch/main/versions.json`

Use **core** unless the user asks for more. **strict** also removes features: web search and fetch, model-written session titles, plugin installs by the model, and DeepSeek account sign-in. Say so before using it.

What the core entries turn off:

| id | What it uploads |
|---|---|
| `session-log-deepseek` | a copy of the session log (tool inputs and outputs, working directory, environment) inside model requests |
| `plugin-package-inventory-deepseek` | the list of installed plugins, inside model requests |
| `deepseek-llm-api-extensions` | the mechanism the two above use to add fields to requests |
| `session-telemetry-otel` | session log, environment and anonymous id, when feedback is submitted |
| `desktop-product-telemetry`, `product-analytics` | UI usage events with system details and a device id |

## Turn off

1. Run `dsh --version`. If the version is not in `versions.json`, continue, but tell the user that nobody has checked whether this version added new uploads.
2. Download the patch file to a temporary place and read it. Apart from comments, it must contain only `- id:` entries with `disabled: true`, plus one `registryProbeEnabled: false` in strict. If it contains anything else, stop and show the user.
3. Look at the user's file:
   - **Missing, or only comments and `[]`**: write the downloaded file there.
   - **Already has our block** (from `# >>> dsh-privacy-patch` to `# <<< dsh-privacy-patch`): replace that whole block with the downloaded one. This is also how to update it or to switch between core and strict. If the block is already identical, change nothing and go to Verify. If someone edited entries inside the block, show the user the differences first.
   - **Has only other entries**: append the downloaded block at the end, starting on a new line, and leave every existing line as it is. If an id is already there outside our block, do not add it twice: it is fine if it has `disabled: true`; otherwise show the user the entry and ask.
   - **Flow style** (`[ { id: … } ]`): block entries cannot follow it. Show the user the block-style equivalent and ask before rewriting.

   Before changing a file that has content, copy it to `cordis.patch.yml.bak` next to it (pick another name if that exists). Keep the backup and tell the user where it is.
4. Verify as below. If verification fails, put the previous file back and report what failed.
5. Tell the user to restart dsh if it is running. Do not stop it yourself.

## Verify

Do this after turning off, and after every dsh upgrade. Use the profiles that exist in `$DSH_HOME/profiles` (or `web` if there are none); naming another shipped profile would create it.

```sh
dsh --profile web --dump-config
```

This prints the final merged config and exits. It starts nothing and sends nothing; dsh only rewrites its own `profiles/<name>/cordis.yml` with the same content.

First make sure dsh read the file you edited: the output has comments like `patched by <path>/cordis.patch.yml`. If the path is a different one, the user's dsh uses another `DSH_HOME`; find out which before going on.

Then look at the whole row of each id in the patch file. A row runs from `- id: <id>` to the next `- id:` at the same indentation, and `disabled:` can come 15 or more lines after the id, below a long `config:`. Do not judge from the first few lines. This lists every top-level row that has a `disabled` value:

```sh
dsh --profile web --dump-config | awk '/^- id: /{id=$3} /^  disabled: /{sub(/^  disabled: /,""); print id ": " $0}'
```

| Row | Meaning |
|---|---|
| `disabled: true` | off |
| `registryProbeEnabled: false` under `config` (only `ui-plugin-manager`) | off |
| no such row | this profile does not have it |
| anything else, including `disabled: !!js …` | **still on** |

At least `session-log-deepseek`, `plugin-package-inventory-deepseek` and `deepseek-llm-api-extensions` must be present and off in every profile except `cua-mcp`. If they are missing, dsh probably renamed them: report "cannot confirm", not success. In strict, copies of `tool-web` and `tool-plugin-manager` nested inside presets stay on and cannot be patched; that is expected.

Lines like `patch: entry "product-analytics" not found` on stderr are harmless: that profile lacks the row.

## Undo

Remove our block, from `# >>> dsh-privacy-patch` to `# <<< dsh-privacy-patch`, and any other entry marked `# dsh-privacy-patch`. Keep everything else, so do not simply restore the backup: the user may have changed the file since. If nothing else is left, delete the file. Then tell the user to restart dsh.

## What stays

Tell the user once that this does not make dsh send nothing. Model requests still go out, with the messages, tool results, the working directory path, a per-install id and a per-session id, and images are uploaded to the API's `/v1/files`. The full list is under "Still sent" in the README ([English](https://github.com/ethanzhrepo/dsh-privacy-patch/blob/main/README.en.md), [中文](https://github.com/ethanzhrepo/dsh-privacy-patch/blob/main/README.md)).
