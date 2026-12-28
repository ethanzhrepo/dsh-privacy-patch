// Print, as a JSON array, the dsh versions behind npm's public dist-tags that versions.json does not list and that
// have no issue yet. Existing issue titles come on stdin, one per line.
import { readFileSync } from 'node:fs'

const TAGS = ['latest', 'next', 'alpha']
export const title = version => `dsh ${version} 尚未验证`

const known = JSON.parse(readFileSync(new URL('../../versions.json', import.meta.url), 'utf8')).versions
const reported = new Set(readFileSync(0, 'utf8').split('\n').map(l => l.trim()))
const response = await fetch('https://registry.npmjs.org/-/package/@deepseek-ai%2Fdsh/dist-tags')
if (!response.ok) throw new Error(`npm registry answered ${response.status}`)
const tags = await response.json()
const versions = [...new Set(TAGS.map(t => tags[t]).filter(v => v !== undefined))]
// The version ends up in shell commands and an issue title: accept plain semver only.
for (const v of versions) if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(v)) throw new Error(`unexpected version ${JSON.stringify(v)}`)
console.log(JSON.stringify(versions.filter(v => known[v] === undefined && !reported.has(title(v)))))
