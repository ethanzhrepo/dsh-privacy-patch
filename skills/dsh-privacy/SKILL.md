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

## Turn off

1. Run `dsh --version`. If the version is not in `versions.json`, continue, but tell the user that nobody has checked whether this version added new uploads.
2. Download the patch file to a temporary place and read it. It must contain only `- id:` entries with `disabled: true`, plus one `registryProbeEnabled: false` in strict. If it contains anything else, stop and show the user.
3. Look at the user's file:
   - **Missing, or only comments and `[]`**: write the downloaded file there.
   - **Has entries**: copy it to `cordis.patch.yml.bak` first (pick another name if that exists). Append the downloaded block at the end and leave every existing line as it is. If an id is already in the user's file, do not add it twice: show the user the existing entry and ask.
   - **Flow style** (`[ { id: … } ]`): block entries cannot follow it. Show the user the block-style equivalent and ask before rewriting.
4. Verify as below. If verification fails, put the previous file back and report what failed.
5. Tell the user to restart any running dsh.

## Verify

Do this after turning off, and after every dsh upgrade. Use the profiles that exist in `$DSH_HOME/profiles` (or `web` if there are none); naming another shipped profile would create it.

```sh
dsh --profile web --dump-config
```

This prints the final merged config and exits. For each id in the patch file, find its `- id: <id>` row:

| Row | Meaning |
|---|---|
| `disabled: true` | off |
| `registryProbeEnabled: false` under `config` (only `ui-plugin-manager`) | off |
| no such row | this profile does not have it |
| anything else, including `disabled: !!js …` | **still on** |

At least `session-log-deepseek`, `plugin-package-inventory-deepseek` and `deepseek-llm-api-extensions` must be present and off in every profile except `cua-mcp`. If they are missing, dsh probably renamed them: report "cannot confirm", not success. In strict, copies of `tool-web` and `tool-plugin-manager` nested inside presets stay on and cannot be patched; that is expected.

Lines like `patch: entry "product-analytics" not found` on stderr are harmless: that profile lacks the row.

## Undo

Remove the entries marked `# dsh-privacy-patch` and the comment lines around them. If nothing else is left, delete the file. Keep all other entries. Then restart dsh.

## What stays

Tell the user once that this does not make dsh send nothing. Model requests still go out, with the messages, tool results, the working directory path, a per-install id and a per-session id, and images are uploaded to the API's `/v1/files`. The full list is under "Still sent" in the [README](https://github.com/ethanzhrepo/dsh-privacy-patch/blob/main/README.en.md).
