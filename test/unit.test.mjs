// Unit tests for lib/{yaml,config,rows,dsh,files}.mjs (zero dependencies, runs via `node --test`).
import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseYaml, YamlSubsetError } from '../lib/yaml.mjs'
import { countMarked, countOurs, entryMatcher, entryYaml, hasOurMarkers, loadVersions, managedBlock, mergeBlock, removeOurs, unmergeBlock } from '../lib/config.mjs'
import { collectRows, judge } from '../lib/rows.mjs'
import { dshHome, validProfileName } from '../lib/dsh.mjs'
import { backup, writeAtomic } from '../lib/files.mjs'

const versions = loadVersions()
const matcher = entryMatcher(versions)

test('yaml: block mappings, sequences, !!js, CRLF, and flow collections', () => {
  const doc = parseYaml([
    '- id: a',
    '  disabled: !!js "!ctx.get(\'profileContext\')"',
    '  config:',
    '    nested: [1, true, null, "x:y", \'a\'\'b\']',
    '    flowMap: { "a:b": 2, plain: !!js "process.platform === \'win32\'" }',
  ].join('\r\n') + '\r\n')
  assert.deepEqual(doc, [{
    id: 'a',
    disabled: { tag: '!!js', value: "!ctx.get('profileContext')" },
    config: {
      nested: [1, true, null, 'x:y', "a'b"],
      flowMap: { 'a:b': 2, plain: { tag: '!!js', value: "process.platform === 'win32'" } },
    },
  }])
})

test('yaml: rejects anchors, tabs, document markers, and malformed double-quoted keys', () => {
  assert.throws(() => parseYaml('- &a 1\n'), YamlSubsetError)
  assert.throws(() => parseYaml('-\tid: a\n'), YamlSubsetError)
  assert.throws(() => parseYaml('---\n- id: a\n'), YamlSubsetError)
  assert.throws(() => parseYaml('"bad\\q": 1\n'), YamlSubsetError)
  assert.throws(() => parseYaml('[!!js {a: 1}]\n'), YamlSubsetError)
})

test('config: merge and unmerge on empty, [], flat flow (with !!js), and block files', () => {
  const block = managedBlock([
    { id: 'session-log-deepseek', action: 'disable' },
    { id: 'ui-plugin-manager', action: 'config', config: { registryProbeEnabled: false } },
  ], { strict: true, version: '0.4.0-alpha.1' })

  // Empty `[]`
  const m1 = mergeBlock('# header\n[]\n', block, matcher)
  assert.equal(countMarked(m1.text), 2)
  const u1 = unmergeBlock(m1.text, matcher)
  assert.deepEqual(u1.removed, ['session-log-deepseek', 'ui-plugin-manager'])
  assert.equal(u1.text, '# header\n[]\n')

  // Flat flow with !!js scalar
  const m2 = mergeBlock('[ { id: custom, disabled: !!js "false" } ]\n', block, matcher)
  assert.match(m2.text, /^- id: "custom"\n  disabled: !!js "false"\n/m)
  const u2 = unmergeBlock(m2.text, matcher)
  assert.equal(u2.text, '- id: "custom"\n  disabled: !!js "false"\n')

  // Nested flow is refused rather than guessed
  assert.throws(() => mergeBlock('[ { id: custom, config: { a: 1 } } ]\n', block, matcher), /nested flow-style/)
})

test('config: edited marked entries and disable vs config mismatch are preserved', () => {
  const editedDisable = '- id: session-log-deepseek # dsh-privacy-patch\n  disabled: false\n'
  const mismatchedConfig = '- id: session-log-deepseek # dsh-privacy-patch\n  config:\n    registryProbeEnabled: false\n'
  const editedConfig = '- id: ui-plugin-manager # dsh-privacy-patch\n  config:\n    registryProbeEnabled: true\n'
  const unedited = entryYaml('session-telemetry-otel', 'disable')
  const res = removeOurs(editedDisable + mismatchedConfig + editedConfig + unedited, matcher)
  assert.deepEqual(res.removed, ['session-telemetry-otel'])
  assert.deepEqual(res.edited, ['session-log-deepseek', 'session-log-deepseek', 'ui-plugin-manager'])
  assert.match(res.text, /disabled: false/)
  assert.match(res.text, /registryProbeEnabled: false/)
  assert.match(res.text, /registryProbeEnabled: true/)
})

test('config: legacy v0.1.0 managed block upgrades and uninstalls cleanly without touching user entries', () => {
  const legacy = [
    '- id: agent-default-model',
    '  config:',
    '    model: deepseek-chat',
    '# >>> dsh-privacy-patch (managed entries: change them through `dsh-privacy`, not by hand)',
    '# tier: core+strict; verified for dsh 0.2.3-alpha.2; https://github.com/ethanzhrepo/dsh-privacy-patch',
    '- id: session-log-deepseek',
    '  disabled: true',
    '- id: user-inserted-between-markers',
    '  disabled: true',
    '- id: ui-plugin-manager',
    '  config:',
    '    registryProbeEnabled: false',
    '- id: deepseek-account',
    '  disabled: false',
    '# <<< dsh-privacy-patch',
    '- id: session-telemetry-otel',
    '  disabled: true',
    '',
  ].join('\n')

  assert.equal(countOurs(legacy, matcher), 3)
  assert.equal(hasOurMarkers(legacy), true)
  const u = unmergeBlock(legacy, matcher)
  assert.deepEqual(u.removed, ['session-log-deepseek', 'ui-plugin-manager'])
  assert.deepEqual(u.edited, ['deepseek-account'])
  assert.match(u.text, /agent-default-model/)
  assert.match(u.text, /user-inserted-between-markers/)
  // Unmarked entry outside the legacy fence must never be touched
  assert.match(u.text, /session-telemetry-otel/)
  assert.doesNotMatch(u.text, /dsh-privacy-patch/)
  assert.doesNotMatch(u.text, /session-log-deepseek/)
})

test('rows: collectRows and judge handle groups, presets, !!js, and rawCount mismatch', () => {
  const text = [
    '- id: session-log-deepseek',
    '  name: "@deepseek-ai/dsh-session-log-deepseek"',
    '  disabled: true',
    '- id: g',
    '  name: cordis:group',
    '  group: true',
    '  disabled: true',
    '  config:',
    '    - id: desktop-product-telemetry',
    '      name: "@deepseek-ai/dsh-host-product-telemetry-otel"',
    '- id: preset-chat',
    '  name: "@deepseek-ai/dsh-agent-preset"',
    '  config:',
    '    id: chat',
    '    plugins:',
    '      - id: tool-web',
    '        name: "@deepseek-ai/dsh-tool-web"',
    '- id: product-analytics',
    '  name: "@deepseek-ai/dsh-client-product-analytics"',
    '  disabled: !!js "false"',
    '',
  ].join('\n')
  const rows = collectRows(parseYaml(text))
  const targets = [
    versions.rows.core.find(r => r.id === 'session-log-deepseek'),
    versions.rows.core.find(r => r.id === 'desktop-product-telemetry'),
    versions.rows.core.find(r => r.id === 'product-analytics'),
    versions.rows.strict.find(r => r.id === 'tool-web'),
  ].map(r => ({ ...r, tier: 'core' }))
  const res = judge(text, rows, targets, new Set())
  assert.equal(res.ok, false) // product-analytics is !!js UNKNOWN
  assert.ok(res.lines.some(l => l.includes('off') && l.includes('session-log-deepseek')))
  assert.ok(res.lines.some(l => l.includes('off') && l.includes('desktop-product-telemetry')))
  assert.ok(res.lines.some(l => l.includes('preset copy') && l.includes('preset chat')))
  assert.ok(res.lines.some(l => l.includes('UNKNOWN') && l.includes('product-analytics')))
})

test('dsh: dshHome and validProfileName match dsh rules', () => {
  assert.equal(dshHome({}), join(homedir(), '.dsh'))
  assert.equal(dshHome({ DSH_HOME: '   ' }), join(homedir(), '.dsh'))
  assert.equal(dshHome({ DSH_HOME: '~' }), homedir())
  assert.equal(dshHome({ DSH_HOME: '~/custom-dsh' }), join(homedir(), 'custom-dsh'))
  assert.equal(dshHome({ DSH_HOME: '~\\custom-dsh' }), join(homedir(), 'custom-dsh'))
  assert.equal(validProfileName('web'), true)
  assert.equal(validProfileName('sdk-preset'), true)
  assert.equal(validProfileName('..'), false)
  assert.equal(validProfileName('a/b'), false)
  assert.equal(validProfileName('-x'), false)
  assert.equal(validProfileName('node_modules'), false)
})

test('files: writeAtomic preserves mode and symlinks, backup keeps newest 3', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-privacy-test-'))
  try {
    const real = join(dir, 'real.yml')
    const link = join(dir, 'link.yml')
    writeFileSync(real, '[]\n', { mode: 0o640 })
    chmodSync(real, 0o640)
    symlinkSync(real, link)
    writeAtomic(link, '- id: a\n')
    assert.equal(readFileSync(real, 'utf8'), '- id: a\n')
    assert.equal(statSync(real).mode & 0o777, 0o640)
    assert.equal(existsSync(link), true)
    for (let i = 0; i < 5; i++) {
      writeFileSync(join(dir, `real.yml.bak-dsh-privacy-2026-01-0${i + 1}`), String(i))
    }
    backup(link)
    const backups = readdirSync(dir).filter(n => n.startsWith('real.yml.bak-dsh-privacy-'))
    assert.equal(backups.length, 3)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('patches: the checked-in files are exactly what `print` writes', () => {
  const file = name => fileURLToPath(new URL(`../${name}`, import.meta.url))
  for (const [name, args] of [['core', []], ['strict', ['--strict']]]) {
    const r = spawnSync(process.execPath, [file('bin/dsh-privacy.mjs'), 'print', ...args], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(readFileSync(file(`patches/${name}.patch.yml`), 'utf8'), r.stdout, `regenerate patches/${name}.patch.yml with \`dsh-privacy print\``)
  }
})
