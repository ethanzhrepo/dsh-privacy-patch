// End-to-end probe: run dsh in a throw-away directory against local fake endpoints and record what leaves.
// Nothing here touches the user's own DSH_HOME and nothing is sent off the machine:
// - the model endpoint and the OTel collectors are local fakes;
// - the child gets an allowlisted environment (no inherited API keys) with HOME in the temp directory;
// - every proxy variable dsh honours (upper and lower case, ALL_PROXY) points at a local proxy that records the
//   target and refuses the connection.
// Connections that ignore proxy settings are not visible here; treat the result as a lower bound.
import http from 'node:http'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { runDsh, startDsh } from './dsh.mjs'
import { Failure, gate, install } from './ops.mjs'

const FAKE_KEY = 'sk-00000000000000000000000000000000'
const ENV_ALLOW = ['PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TMPDIR', 'TEMP', 'TMP', 'TERM', 'SYSTEMROOT', 'COMSPEC', 'PATHEXT', 'WINDIR']
const PROBE_TEMPLATES = new Set(['headless', 'web'])

// Everything started here is cleaned up on Ctrl-C / SIGTERM / SIGHUP as well as on normal exit.
const children = new Set()
const dirs = new Set()
function cleanup() {
  for (const child of children) { try { child.kill('SIGKILL') } catch { /* already gone */ } }
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
}
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => { cleanup(); process.exit(s === 'SIGINT' ? 130 : s === 'SIGHUP' ? 129 : 143) })

/** Start an HTTP server on a free loopback port. */
async function listen(onRequest, onConnect) {
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', c => chunks.push(c)).on('end', () => {
      const [status, json] = onRequest(req, Buffer.concat(chunks))
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(json))
    })
  })
  if (onConnect) server.on('connect', onConnect)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return { server, port: server.address().port }
}

/** The local fakes and their records. */
async function startFakes() {
  const record = { model: [], otel: [], egress: [] }
  const model = await listen((req, body) => {
    let keys = []
    try { keys = Object.keys(JSON.parse(body.toString('utf8'))) } catch { /* non-JSON body: keep keys empty */ }
    const headers = Object.keys(req.headers).filter(k => k.startsWith('x-deepseek-harness-') || k === 'user-agent')
    record.model.push({ path: req.url, keys, headers })
    return [400, { error: { message: 'dsh-privacy probe: fake endpoint', type: 'invalid_request_error' } }]
  })
  const otel = await listen((req, body) => {
    let size = body.length
    try { if (req.headers['content-encoding'] === 'gzip') size = gunzipSync(body).length } catch { /* keep raw size */ }
    record.otel.push({ path: req.url, bytes: size })
    return [200, {}]
  })
  const proxy = await listen((req) => { record.egress.push(req.url); return [403, {}] }, (req, socket) => {
    record.egress.push(`CONNECT ${req.url}`)
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
  })
  const proxyUrl = `http://127.0.0.1:${proxy.port}`
  return {
    record,
    env: {
      DEEPSEEK_BASE_URL: `http://127.0.0.1:${model.port}`,
      DEEPSEEK_API_KEY: FAKE_KEY,
      // dsh 0.3.0+ gates dsh_session_log to *.deepseek.com unless explicitly allowed for a custom host.
      DSH_SESSION_LOG_ALLOW_CUSTOM_ENDPOINTS: '127.0.0.1',
      DSH_TELEMETRY_OTLP_URL: `http://127.0.0.1:${otel.port}/v1/logs`,
      DSH_PRODUCT_ANALYTICS_OTLP_URL: `http://127.0.0.1:${otel.port}/v1/analytics`,
      HTTPS_PROXY: proxyUrl, HTTP_PROXY: proxyUrl, ALL_PROXY: proxyUrl,
      https_proxy: proxyUrl, http_proxy: proxyUrl, all_proxy: proxyUrl,
      NO_PROXY: '', no_proxy: '',
    },
    close: () => Promise.all([model, otel, proxy].map(({ server }) => new Promise(r => server.close(r)))),
  }
}

const sleep = ms => new Promise(r => setTimeout(r, ms))

/** A request to the local Web server, on a private agent so no proxy setting of this process applies. */
function local(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers, agent: new http.Agent() }, (res) => {
      const chunks = []
      res.on('data', c => chunks.push(c)).on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', reject)
    if (body !== undefined) req.write(body)
    req.end()
  })
}

/** One Web RPC call, the same envelope the Web UI uses. */
async function rpc(base, cookie, method, args) {
  const r = await local(`${base}/api/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ type: 'client-request', rpcId: `probe-${Math.random().toString(36).slice(2)}`, method, payload: { args } }),
  })
  try { return JSON.parse(r.text) } catch { return { raw: r.text.slice(0, 200) } }
}

/** Run a child dsh to completion (async, so the fakes in this process keep answering). */
async function runChild(cmd, args, env, cwd, timeoutMs) {
  const child = startDsh(cmd, args, { env, cwd })
  children.add(child)
  let stderr = ''
  child.stderr.on('data', c => { stderr += c })
  child.stdout.resume()
  const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs)
  await new Promise(r => child.once('exit', r))
  clearTimeout(timer)
  children.delete(child)
  return stderr
}

/** Exercise a web-template profile: create a session, send a prompt, record feedback, and emit one product-analytics event. */
async function exerciseWeb(cmd, profile, env, cwd, record) {
  const free = await listen(() => [200, {}])
  const port = free.port
  await new Promise(r => free.server.close(r))
  const child = startDsh(cmd, ['--profile', profile, '--no-open', '--port', String(port)], { env, cwd })
  children.add(child)
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', c => { stdout += c })
  child.stderr.on('data', c => { stderr += c })
  const notes = []
  let analyticsAccepted = false
  try {
    let url
    for (let i = 0; i < 120 && url === undefined; i++) {
      url = /^dsh web: (\S+)$/m.exec(stdout)?.[1]
      if (url === undefined) await sleep(500)
    }
    if (url === undefined) throw new Error(`web server did not start: ${stderr.trim().split('\n').slice(-3).join(' | ')}`)
    const parsed = new URL(url)
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname) || parsed.port !== String(port)) throw new Error('dsh printed a Web address that is not the local probe server; aborting')
    const base = `${parsed.protocol}//${parsed.host}`
    const login = await local(url)
    const cookie = [].concat(login.headers['set-cookie'] ?? []).map(c => c.split(';')[0]).join('; ')
    const created = await rpc(base, cookie, 'session/create', { request: { cwd, agentPreset: 'standard' } })
    const sessionId = created?.result?.ok ? created.result.value.sessionId : undefined
    if (sessionId === undefined) throw new Error(`session/create failed: ${JSON.stringify(created).slice(0, 300)}`)
    const before = record.model.length
    await rpc(base, cookie, 'session/prompt', { request: { requestId: `probe-${Date.now()}`, sessionId, mode: 'queue', content: [{ type: 'text', text: 'hi' }] } })
    for (let i = 0; i < 60 && record.model.length === before; i++) await sleep(500)
    const presets = await rpc(base, cookie, 'agentPresets/list', {})
    for (const preset of presets?.result?.value?.presets ?? []) if (preset.broken) notes.push(`preset ${preset.id} is broken: ${preset.broken}`)
    const feedback = await rpc(base, cookie, 'sessionFeedback/record', { request: { sessionId, text: 'dsh-privacy probe' } })
    if (!feedback?.result?.ok) notes.push(`feedback could not be recorded: ${JSON.stringify(feedback).slice(0, 200)}`)
    // dsh 0.4.0-alpha.1+ enables product-analytics in the `web` profile; exercise it when mounted (ignored on older/patched runs).
    const analytics = await rpc(base, cookie, 'productAnalytics/report', { event: { eventName: 'sidebar_menu_click', timestamp: Date.now(), attributes: { menu_name: 'new_session' } } })
    if (analytics?.result?.ok) analyticsAccepted = true
    await sleep(15_000) // the OTel processor batches for 10 s
  } finally {
    child.kill('SIGTERM')
    await new Promise(r => child.once('exit', r))
    children.delete(child)
    await sleep(4_000) // shutdown drain is bounded at 3 s
  }
  return { stderr, notes, analyticsAccepted }
}

/** Probe one template without and with the patch (installed through the same code as `install`). */
async function probeTemplate(cmd, template, versions, strict, version, log) {
  const results = {}
  for (const mode of ['baseline', 'patched']) {
    const root = mkdtempSync(join(tmpdir(), 'dsh-privacy-probe-'))
    dirs.add(root)
    const fakes = await startFakes()
    try {
      const cwd = join(root, 'ws')
      const home = join(root, 'home')
      mkdirSync(cwd)
      mkdirSync(home)
      const env = {}
      for (const k of ENV_ALLOW) if (process.env[k] !== undefined) env[k] = process.env[k]
      Object.assign(env, { HOME: home, USERPROFILE: home, DSH_HOME: join(root, 'dsh-home'), DSH_AGENTS_HOME: join(root, 'dsh-home', 'agents-home') }, fakes.env)
      // Use the shipped template's own profile name inside the isolated temp DSH_HOME so profile-name-gated
      // telemetry (such as `web` product-analytics in dsh 0.4.0-alpha.1+) is exercised realistically.
      const created = runDsh(cmd, ['--profile', template, '--dump-default-config'], { env, cwd })
      if (created.status !== 0) throw new Error(`could not create a ${template} profile: ${created.stderr.trim().split('\n').slice(-2).join(' | ')}`)
      let installed
      if (mode === 'patched') installed = install(cmd, template, env, versions, { strict, template, allowUnverified: true })
      log(`  ${template} / ${mode}: running…`)
      let stderr = ''
      let notes = []
      let analyticsAccepted = false
      if (template === 'web') ({ stderr, notes, analyticsAccepted } = await exerciseWeb(cmd, template, env, cwd, fakes.record))
      else stderr = await runChild(cmd, ['--profile', template, 'hi'], env, cwd, 180_000)
      results[mode] = { ...fakes.record, stderr, notes, analyticsAccepted, installed }
    } finally {
      await fakes.close()
      rmSync(root, { recursive: true, force: true })
      dirs.delete(root)
    }
  }
  return results
}

/** The `probe` command. Returns true when every template passes. */
export async function probe(cmd, versions, opts) {
  const version = gate(cmd, process.env, versions, opts.allowUnverified, m => console.error(`dsh-privacy: warning: ${m}`))
  const templates = opts.templates ?? ['headless', 'web']
  for (const t of templates) {
    if (!PROBE_TEMPLATES.has(t)) throw new Failure(`unsupported probe template ${JSON.stringify(t)} (supported: ${[...PROBE_TEMPLATES].join(', ')})`)
  }
  const strict = opts.strict === true
  let ok = true
  console.log(`dsh ${version}: probing ${templates.join(', ')} (${strict ? 'core+strict' : 'core'}); about a minute per template`)
  for (const template of templates) {
    const r = await probeTemplate(cmd, template, versions, strict, version, m => console.log(m))
    const summary = (x) => ({
      requests: x.model.length,
      fields: [...new Set(x.model.flatMap(m => m.keys.filter(k => k.startsWith('dsh_'))))],
      headers: [...new Set(x.model.flatMap(m => m.headers))],
      otelFeedback: x.otel.filter(o => o.path === '/v1/logs').length,
      otelAnalytics: x.otel.filter(o => o.path === '/v1/analytics').length,
      otel: x.otel.length,
      egress: [...new Set(x.egress)],
      notes: x.notes ?? [],
      analyticsAccepted: x.analyticsAccepted === true,
      stderr: x.stderr ?? '',
    })
    const base = summary(r.baseline)
    const patched = summary(r.patched)
    const fmtOtel = (s) => s.otelAnalytics > 0 || base.analyticsAccepted
      ? `${s.otel} (feedback ${s.otelFeedback}, product analytics ${s.otelAnalytics})`
      : `${s.otel}`
    console.log(`  ${template}:`)
    console.log(`    without patch: ${base.requests} model requests, extra fields [${base.fields.join(', ')}], OTel uploads ${fmtOtel(base)}, other egress [${base.egress.join(', ')}]`)
    console.log(`    with patch:    ${patched.requests} model requests, extra fields [${patched.fields.join(', ')}], OTel uploads ${fmtOtel(patched)}, other egress [${patched.egress.join(', ')}]`)
    console.log(`    headers still sent: ${patched.headers.join(', ')}`)
    for (const n of [...base.notes.map(n => `(without patch) ${n}`), ...patched.notes]) console.log(`    ! ${n}`)
    if (base.requests === 0 && base.stderr.trim()) console.log(`    ! without patch stderr: ${base.stderr.trim().split('\n').slice(-3).join(' | ')}`)
    if (patched.requests === 0 && patched.stderr.trim()) console.log(`    ! with patch stderr: ${patched.stderr.trim().split('\n').slice(-3).join(' | ')}`)
    const triggeredFields = base.fields.includes('dsh_session_log') && base.fields.includes('dsh_plugin_packages')
    const triggeredOtel = template !== 'web' || (base.otelFeedback > 0 && (!base.analyticsAccepted || base.otelAnalytics > 0))
    const triggered = triggeredFields && triggeredOtel
    if (!triggered) console.log('    ! the run without the patch did not show all expected uploads; the probe could not exercise them, so the result is inconclusive')
    if (patched.requests === 0 || patched.fields.length > 0 || patched.otel > 0 || patched.egress.length > 0 || patched.notes.length > 0 || patched.analyticsAccepted || !triggered) ok = false
  }
  console.log(ok ? 'dsh-privacy: probe OK' : 'dsh-privacy: probe FAILED')
  return ok
}
