# Security

This document describes what `dsh-privacy-patch` does, what it does not do, the safety invariants enforced by its code, and the limits of its threat model.

The tool has **zero external dependencies** and consists of a few hundred lines of Node.js ESM (`bin/dsh-privacy.mjs` and `lib/*.mjs`), small enough to audit directly.

## Reporting a vulnerability

Please report security problems privately through [GitHub's private vulnerability reporting](https://github.com/ethanzhrepo/dsh-privacy-patch/security/advisories/new), not in a public issue. Include the dsh version, the profile, and the output of `dsh-privacy check <profile>`.

Data that dsh still sends on a verified version with the patch in place, and that the README does not list under "Still sent", counts as a security problem here. A new dsh version that is not verified yet does not: open a normal issue for that. Only the latest commit on `main` is supported.

Remove API keys and session contents before you send logs.

## What this tool does

- **Reads and writes only inside `$DSH_HOME`** (default `~/.dsh`):
  - `<DSH_HOME>/profiles/<profile>/cordis.patch.yml` (adds/removes only its own managed entries)
  - `<DSH_HOME>/profiles/<profile>/.dsh-privacy.json` (records installed tier, dsh version, and pre-disabled row ids for safe uninstall)
  - `<DSH_HOME>/profiles/<profile>/cordis.patch.yml.bak-dsh-privacy-*` (keeps at most the newest 3 backups)
  - `<DSH_HOME>/.anonymous-user-id` and `.anonymous-user-id.dsh-privacy-original` (only if you explicitly run `pin-anonymous-id` / `unpin-anonymous-id`)
- **Invokes `dsh` directly without a shell** (`spawnSync` / `spawn` with an argv array) to run `--version`, `--dump-config`, `--dump-default-config`, and (during `probe`) `headless` / `web` in a temporary directory.
- **Makes no external network requests.** During `probe`, it binds temporary HTTP servers on `127.0.0.1` only.

## What this tool does not do

- Does not modify `dsh` source code, binaries, or `node_modules`, and does not install third-party bundles or plugins.
- Does not read, log, or transmit your API keys, credentials, or session contents.
- Does not touch unmarked user entries or user-edited entries in `cordis.patch.yml`.

## Safety invariants

1. **Version gating (fail closed)**: `install`, `check`, and `probe` refuse to run on `dsh` versions not listed in `versions.json` (exit code `2`) unless you explicitly pass `--allow-unverified`.
2. **Verification against `dsh`'s own composed config**: every `install` and `check` parses `dsh --profile <name> --dump-config` with a strict YAML subset parser (`lib/yaml.mjs`) that refuses constructs it cannot evaluate safely (anchors, aliases, tabs, unknown tags, document markers) and cross-checks parsed row counts against raw `name:` lines (`lib/rows.mjs`). Any `!!js` expression on `disabled` is treated as `UNKNOWN` and fails verification rather than assuming it evaluates to `true`.
3. **Atomic writes and automatic rollback**: file updates write to a unique exclusive temp file (`flag: 'wx'`) next to the real target (following symlinks without replacing the symlink itself), preserve existing file permissions (or `0600` for new files), and rename atomically (`lib/files.mjs`). If post-install verification fails for any reason, `cordis.patch.yml` is immediately restored to its previous contents.
4. **Strict ownership boundary**: every managed entry carries an inline `# dsh-privacy-patch` comment on its `- id:` line and is only removed if its body still matches what this tool writes (legacy `v0.1.0` blocks are recognised only inside their original managed fence for known target ids with unedited bodies). Before `uninstall` succeeds, it verifies that non-managed entries are unchanged and that rows the user had disabled before installing are not turned back on; otherwise it rolls back.
5. **Isolated `probe` environment**: `probe` creates a throw-away temp directory for `HOME` and `DSH_HOME`, passes an allowlisted environment (no inherited API keys) with a dummy key, points model and OTel endpoints at local `127.0.0.1` fakes, and routes all proxy variables (`HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, upper and lower case) to a local proxy that records and rejects (`403`) every connection. Temp directories and child processes are cleaned up on exit and on `SIGINT`/`SIGTERM`/`SIGHUP`.

## Known limits

- **Already-running `dsh` processes** keep their old config until restarted.
- **The global patch file on its own has no version gate.** When `patches/*.patch.yml` is used directly as `$DSH_HOME/cordis.patch.yml` (or through the skill), nothing refuses an unverified dsh version. Run `dsh-privacy check <profile>` after an upgrade.
- **Launch-time `--patch` overlays** passed when starting `dsh` are not visible to `dsh-privacy check`.
- **Desktop app (`desktop` profile)** is managed exclusively by the Electron app and cannot be booted or dumped from the CLI, so this tool cannot install into it or check it. In addition, the Desktop app includes private features such as `remote-config` (`https://harness.deepseek.com/api/v0/config`) and auto-update checks that are outside CLI compositions.
- **Connections that ignore proxy variables** cannot be caught by `probe`'s local recording proxy; treat `probe` as an empirical lower bound complemented by source audit (see [VERIFICATION.md](VERIFICATION.md)).
- **Hardcoded headers and tool execution**: request headers hardcoded in the DeepSeek adapter (`x-deepseek-harness-user-id`, `x-deepseek-harness-session-id`, `x-deepseek-harness-compact`, `user-agent`), commands executed by the model (e.g. bash), configured MCP servers, and remote images in Markdown cannot be disabled via `cordis.patch.yml`.
