// End-to-end probe: run dsh in a throw-away DSH_HOME against local fake endpoints and record what leaves.
// Nothing here touches the user's own DSH_HOME, and nothing is sent off the machine:
// the model endpoint and the OTel collector are local fakes, and every other connection goes through
// a local proxy that records the target and refuses it.
import { createServer } from 'node:http'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { runDsh, startDsh } from './dsh.mjs'
import { managedBlock, mergeBlock, parseTopLevelRows } from './config.mjs'

const FAKE_KEY = 'sk-00000000000000000000000000000000'

/** Start an HTTP server on a free loopback port; `handler(req, body)` returns [status, json]. */
async function listen(onRequest, onConnect) {
  const server = createServer((req, res) => {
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
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => k.startsWith('x-deepseek-harness-') || k === 'user-agent'))
    record.model.push({ path: req.url, keys, headers })
    return [400, { error: { message: 'dsh-privacy probe: fake endpoint', type: 'invalid_request_error' } }]
  })
  const otel = await listen((req, body) => {
    let size = body.length
    try { if (req.headers['content-encoding'] === 'gzip') size = gunzipSync(body).length } catch { /* keep raw size */ }
    record.otel.push({ path: req.url, bytes: size })
    return [200, {}]
  })
  const proxy = await listen((req) => {
    record.egress.push(req.url)
    return [403, {}]
  }, (req, socket) => {
    record.egress.push(`CONNECT ${req.url}`)
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
  })
  return {
    record,
    env: {
      DEEPSEEK_BASE_URL: `http://127.0.0.1:${model.port}`,
      DEEPSEEK_API_KEY: FAKE_KEY,
      DSH_TELEMETRY_OTLP_URL: `http://127.0.0.1:${otel.port}/v1/logs`,
      DSH_PRODUCT_ANALYTICS_OTLP_URL: `http://127.0.0.1:${otel.port}/v1/analytics`,
      HTTPS_PROXY: `http://127.0.0.1:${proxy.port}`,
      HTTP_PROXY: `http://127.0.0.1:${proxy.port}`,
    },
    close: () => Promise.all([model, otel, proxy].map(({ server }) => new Promise(r => server.close(r)))),
  }
}

const sleep = ms => new Promise(r => setTimeout(r, ms))

/** One Web RPC call, the same envelope the Web UI uses. */
async function rpc(base, cookie, method, args) {
  const response = await fetch(`${base}/api/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ type: 'client-request', rpcId: `probe-${Math.random().toString(36).slice(2)}`, method, payload: { args } }),
  })
  return response.json()
}

/** Exercise a web-template profile: create a session, send a prompt, record feedback. */
async function exerciseWeb(cmd, profile, env, cwd, record) {
  const free = await listen(() => [200, {}])
  const port = free.port
  await new Promise(r => free.server.close(r))
  const child = startDsh(cmd, [profile, '--no-open', '--port', String(port)], { env, cwd })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', c => { stdout += c })
  child.stderr.on('data', c => { stderr += c })
  const notes = []
  try {
    let url
    for (let i = 0; i < 120 && url === undefined; i++) {
      url = /^dsh web: (\S+)$/m.exec(stdout)?.[1]
      if (url === undefined) await sleep(500)
    }
    if (url === undefined) throw new Error(`web server did not start: ${stderr.trim().split('\n').slice(-3).join(' | ')}`)
    const base = url.split('?')[0].replace(/\/$/, '')
    const login = await fetch(url, { redirect: 'manual' })
    const cookie = (login.headers.getSetCookie?.() ?? []).map(c => c.split(';')[0]).join('; ')
    const created = await rpc(base, cookie, 'session/create', { request: { cwd, agentPreset: 'standard' } })
    const sessionId = created?.result?.ok ? created.result.value.sessionId : undefined
    if (sessionId === undefined) throw new Error(`session/create failed: ${JSON.stringify(created).slice(0, 300)}`)
    const before = record.model.length
    await rpc(base, cookie, 'session/prompt', { request: { requestId: `probe-${Date.now()}`, sessionId, mode: 'queue', content: [{ type: 'text', text: 'hi' }] } })
    for (let i = 0; i < 60 && record.model.length === before; i++) await sleep(500)
    const presets = await rpc(base, cookie, 'agentPresets/list', {})
    for (const preset of presets?.result?.value?.presets ?? []) {
      if (preset.broken) notes.push(`preset ${preset.id} is broken: ${preset.broken}`)
    }
    const feedback = await rpc(base, cookie, 'sessionFeedback/record', { request: { sessionId, text: 'dsh-privacy probe' } })
    if (!feedback?.result?.ok) notes.push(`feedback could not be recorded: ${JSON.stringify(feedback).slice(0, 200)}`)
    await sleep(15_000) // the OTel processor batches for 10 s
  } finally {
    child.kill('SIGTERM')
    await new Promise(r => child.once('exit', r))
    await sleep(4_000) // shutdown drain is bounded at 3 s
  }
  return { stderr, notes }
}

/**
 * Probe one template, with and without the patch.
 * @returns { baseline, patched } each { model, otel, egress, stderr, notes }
 */
export async function probeTemplate(cmd, template, rows, meta, log) {
  const results = {}
  for (const mode of ['baseline', 'patched']) {
    const home = mkdtempSync(join(tmpdir(), 'dsh-privacy-probe-'))
    const fakes = await startFakes()
    try {
      const cwd = join(home, 'ws')
      mkdirSync(cwd)
      const env = { ...process.env, DSH_HOME: join(home, 'home'), DSH_AGENTS_HOME: join(home, 'home', 'agents-home'), ...fakes.env }
      delete env.DSH_TELEMETRY_DISABLED
      delete env.DSH_TELEMETRY_MODE
      delete env.NO_PROXY
      delete env.no_proxy
      const created = runDsh(cmd, ['probe', '--from-default-profile', template, '--dump-default-config'], { env, cwd })
      if (created.status !== 0) throw new Error(`could not create a ${template} profile: ${created.stderr.trim()}`)
      if (mode === 'patched') {
        // Same selection as `install`: only rows this template has at top level.
        const present = parseTopLevelRows(created.stdout)
        const file = join(env.DSH_HOME, 'profiles', 'probe', 'cordis.patch.yml')
        writeFileSync(file, mergeBlock(readFileSync(file, 'utf8'), managedBlock(rows.filter(r => present.has(r.id)), meta), rows).text)
      }
      log(`  ${template} / ${mode}: running…`)
      let stderr = ''
      let notes = []
      if (template === 'web') {
        ({ stderr, notes } = await exerciseWeb(cmd, 'probe', env, cwd, fakes.record))
      } else {
        // Async on purpose: a synchronous spawn would block this process, and with it the fake endpoints.
        const child = startDsh(cmd, ['probe', 'hi'], { env, cwd })
        child.stderr.on('data', c => { stderr += c })
        child.stdout.resume()
        const timer = setTimeout(() => child.kill('SIGTERM'), 180_000)
        await new Promise(r => child.once('exit', r))
        clearTimeout(timer)
      }
      results[mode] = { ...fakes.record, stderr, notes }
    } finally {
      await fakes.close()
      rmSync(home, { recursive: true, force: true })
    }
  }
  return results
}
