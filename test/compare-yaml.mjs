// Developer test: compare lib/yaml.mjs with a reference YAML parser on real `dsh --dump-config` output.
// Usage: node test/compare-yaml.mjs <path to a dsh checkout> <dump files...>
// The reference is the `yaml` package that dsh itself uses (resolved from the checkout).
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { parseYaml } from '../lib/yaml.mjs'

const [checkout, ...files] = process.argv.slice(2)
const require = createRequire(join(checkout, 'packages/boot/config-editor/package.json'))
const YAML = require('yaml')
const jsTag = { tag: 'tag:yaml.org,2002:js', resolve: (value) => ({ tag: '!!js', value }) }
let bad = 0
for (const file of files) {
  const text = readFileSync(file, 'utf8')
  let ours
  try { ours = parseYaml(text) } catch (e) { console.log(`${file}: OURS FAILED ${e.message}`); bad++; continue }
  const ref = YAML.parse(text, { customTags: [jsTag] })
  // Long text values (prompts, tool descriptions) use YAML folding rules this parser only approximates; the tool never
  // reads them, so strings are compared with whitespace collapsed. Structure, keys, numbers, booleans and tags must match exactly.
  const norm = v => JSON.parse(JSON.stringify(v, (_k, x) => typeof x === 'string' ? x.replace(/\s+/g, ' ').trim() : x))
  if (!isDeepStrictEqual(norm(ours), norm(ref))) {
    bad++
    const a = JSON.stringify(norm(ours)); const b = JSON.stringify(norm(ref))
    let i = 0; while (a[i] === b[i]) i++
    console.log(`${file}: DIFFERENT near …${a.slice(Math.max(0, i - 80), i + 80)}… vs …${b.slice(Math.max(0, i - 80), i + 80)}…`)
  } else console.log(`${file.split('/').pop()}: identical (${Array.isArray(ref) ? ref.length : '?'} top-level rows)`)
}
console.log(bad === 0 ? 'ALL IDENTICAL' : `${bad} files differ`)
process.exit(bad === 0 ? 0 : 1)
