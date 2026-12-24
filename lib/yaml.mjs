// A strict parser for the YAML subset that `dsh --dump-config` prints.
// It is deliberately small and refuses anything it does not understand (anchors, aliases, multi-line plain
// scalars, unknown tags, documents markers ...): a privacy check must fail rather than guess.
// Supported: block mappings and sequences, plain / single- / double-quoted scalars, block scalars (| > with
// chomping), `!!js` tagged scalars (kept as { tag, value }), and simple flow collections.

export class YamlSubsetError extends Error {}

const fail = (line, why) => { throw new YamlSubsetError(`line ${line + 1}: ${why}`) }

/** Strip a trailing ` # comment` from a plain value (quotes are handled before this is called). */
function stripComment(text) {
  const match = /(^|\s)#/.exec(text)
  return (match ? text.slice(0, match.index) : text).trimEnd()
}

function plainScalar(text, line) {
  const value = stripComment(text)
  if (value === '' || value === '~' || value === 'null') return null
  if (value === 'true') return true
  if (value === 'false') return false
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value)
  if (/^[&*!|>%@`]/.test(value)) fail(line, `unsupported value ${JSON.stringify(value)}`)
  return value
}

/** Parse a single-line scalar or flow collection. Returns the value and the unparsed remainder. */
function inlineValue(text, line) {
  const t = text.trimStart()
  if (t.startsWith("'")) {
    const m = /^'((?:[^']|'')*)'/.exec(t)
    if (!m) fail(line, 'unterminated single-quoted string')
    return { value: m[1].replace(/''/g, "'"), rest: t.slice(m[0].length) }
  }
  if (t.startsWith('"')) {
    const m = /^"((?:[^"\\]|\\.)*)"/.exec(t)
    if (!m) fail(line, 'unterminated double-quoted string')
    try { return { value: JSON.parse(`"${m[1]}"`), rest: t.slice(m[0].length) } } catch { fail(line, 'unsupported escape in double-quoted string') }
  }
  if (t.startsWith('!!js ')) {
    const inner = inlineValue(t.slice(5), line)
    if (typeof inner.value === 'object' && inner.value !== null) fail(line, '!!js on a collection')
    return { value: { tag: '!!js', value: String(inner.value) }, rest: inner.rest }
  }
  if (t.startsWith('[') || t.startsWith('{')) return flow(t, line)
  return { value: plainScalar(t, line), rest: '' }
}

/** Minimal flow collections: [a, 'b', {k: v}] and {k: v, k2: [..]}; one line only. */
function flow(text, line) {
  let i = 0
  const ws = () => { while (text[i] === ' ') i++ }
  const scalarUntil = (stops) => {
    ws()
    if (text.startsWith('!!js ', i)) {
      i += 5; ws()
      if (text[i] === '[' || text[i] === '{') fail(line, '!!js on a collection')
      const value = scalarUntil(stops)
      return { tag: '!!js', value: String(value) }
    }
    if (text[i] === "'" || text[i] === '"' || text[i] === '[' || text[i] === '{') {
      if (text[i] === '[' || text[i] === '{') return node()
      const { value, rest } = inlineValue(text.slice(i), line)
      i = text.length - rest.length
      return value
    }
    let j = i
    while (j < text.length && !stops.includes(text[j])) j++
    const raw = text.slice(i, j).trim()
    i = j
    return plainScalar(raw, line)
  }
  const node = () => {
    ws()
    if (text[i] === '[') {
      i++; const out = []; ws()
      if (text[i] === ']') { i++; return out }
      for (;;) {
        out.push(scalarUntil([',', ']'])); ws()
        if (text[i] === ',') { i++; continue }
        if (text[i] === ']') { i++; return out }
        fail(line, 'malformed flow sequence')
      }
    }
    if (text[i] === '{') {
      i++; const out = {}; ws()
      if (text[i] === '}') { i++; return out }
      for (;;) {
        ws()
        let key
        if (text[i] === "'" || text[i] === '"') {
          const parsed = inlineValue(text.slice(i), line)
          key = String(parsed.value)
          i = text.length - parsed.rest.length
          ws()
          if (text[i] !== ':') fail(line, 'malformed flow mapping')
          i++
        } else {
          let j = i
          while (j < text.length && text[j] !== ':' && text[j] !== '}' && text[j] !== ',') j++
          if (text[j] !== ':') fail(line, 'malformed flow mapping')
          key = text.slice(i, j).trim()
          i = j + 1
        }
        out[key] = scalarUntil([',', '}']); ws()
        if (text[i] === ',') { i++; continue }
        if (text[i] === '}') { i++; return out }
        fail(line, 'malformed flow mapping')
      }
    }
    fail(line, 'expected a flow collection')
  }
  const value = node()
  const rest = stripComment(text.slice(i))
  if (rest !== '') fail(line, `unexpected text after flow collection: ${JSON.stringify(rest)}`)
  return { value, rest: '' }
}

const KEY = /^(?:'((?:[^']|'')*)'|"((?:[^"\\]|\\.)*)"|([^\s'"#\-?:,[\]{}&*!|>%@`][^:#]*?|-[^\s:][^:#]*?))\s*:(?:\s+(.*))?$/

/** Parse the whole document. Returns the root value. */
export function parseYaml(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  let pos = 0
  const indentOf = (s) => s.length - s.trimStart().length
  const skip = () => {
    while (pos < lines.length) {
      const t = lines[pos].trim()
      if (t === '' || t.startsWith('#')) { pos++; continue }
      if (lines[pos].includes('\t')) fail(pos, 'tab character')
      if (t === '---' || t === '...' || t.startsWith('%')) fail(pos, 'document markers are not supported')
      return
    }
  }

  /** Block scalar body: every following line indented deeper than `parent`, or blank. */
  function blockScalar(header, parent, startLine) {
    if (!/^[|>][+-]?$/.test(header)) fail(startLine, `unsupported block scalar header ${header}`)
    const body = []
    let indent
    while (pos < lines.length) {
      const raw = lines[pos]
      if (raw.trim() === '') { body.push(''); pos++; continue }
      const ind = indentOf(raw)
      if (ind <= parent) break
      indent ??= ind
      if (ind < indent) fail(pos, 'badly indented block scalar')
      body.push(raw.slice(indent)); pos++
    }
    while (body.length > 0 && body.at(-1) === '') body.pop()
    const joined = header[0] === '|' ? body.join('\n') : body.join(' ')
    return header.endsWith('-') ? joined : `${joined}\n`
  }

  /** A value written after `key:` or `- `: inline scalar, block scalar, or a nested block node on later lines. */
  function valueAfter(rest, parentIndent, line) {
    const t = rest === undefined ? '' : rest.trim()
    if (t === '' || t.startsWith('#')) {
      skip()
      if (pos >= lines.length) return null
      const ind = indentOf(lines[pos])
      // `key:` followed by a sequence at the same indentation is valid YAML.
      if (ind > parentIndent || (ind === parentIndent && lines[pos].trimStart().startsWith('- '))) return block(ind)
      return null
    }
    let tag
    let body = t
    if (body.startsWith('!!js ')) { tag = '!!js'; body = body.slice(5).trimStart() }
    else if (body.startsWith('!')) fail(line, `unsupported tag in ${JSON.stringify(t)}`)
    let value
    if (/^[|>]/.test(body)) value = blockScalar(stripComment(body), parentIndent, line)
    else if (body.startsWith('"') || body.startsWith("'")) value = inlineValue(joinQuoted(body, parentIndent, line), line).value
    else if (body.startsWith('[') || body.startsWith('{')) {
      if (tag) fail(line, '!!js on a flow collection')
      value = inlineValue(body, line).value
    } else {
      // Plain scalar, possibly continued on more-indented lines (folded with spaces).
      let joined = stripComment(body)
      while (pos < lines.length) {
        const raw = lines[pos]
        if (raw.trim() === '') { if (pos + 1 < lines.length && indentOf(lines[pos + 1]) > parentIndent && lines[pos + 1].trim() !== '') { joined += '\n'; pos++; continue } break }
        if (indentOf(raw) <= parentIndent || raw.trim().startsWith('#')) break
        joined += (joined.endsWith('\n') ? '' : ' ') + stripComment(raw.trim())
        pos++
      }
      value = tag ? joined : plainScalar(joined, line)
    }
    if (tag) {
      if (typeof value !== 'string') value = String(value)
      return { tag, value }
    }
    return value
  }

  /**
   * A quoted scalar may continue on more-indented lines; YAML folds each line break into a space
   * (an empty line becomes a newline). Returns the scalar text joined onto one line.
   */
  function joinQuoted(body, parentIndent, line) {
    const quote = body[0]
    const closed = quote === "'" ? /^'((?:[^']|'')*)'/ : /^"((?:[^"\\]|\\.)*)"/
    let joined = body
    while (!closed.test(joined)) {
      if (pos >= lines.length) fail(line, 'unterminated quoted scalar')
      const raw = lines[pos]
      if (raw.trim() !== '' && indentOf(raw) <= parentIndent) fail(pos, 'unterminated quoted scalar')
      joined += raw.trim() === '' ? (quote === '"' ? '\\n' : '\n') : ` ${raw.trim()}`
      pos++
    }
    return joined
  }

  function mapping(indent, first) {
    const out = {}
    let pending = first
    for (;;) {
      let text, line
      if (pending !== undefined) { ({ text, line } = pending); pending = undefined }
      else {
        skip()
        if (pos >= lines.length || indentOf(lines[pos]) !== indent || lines[pos].trimStart().startsWith('- ')) {
          if (pos < lines.length && indentOf(lines[pos]) > indent) fail(pos, 'unexpected indentation')
          return out
        }
        text = lines[pos].slice(indent); line = pos; pos++
      }
      const m = KEY.exec(text)
      if (!m) fail(line, `cannot parse mapping entry ${JSON.stringify(text)}`)
      let key
      if (m[1] !== undefined) key = m[1].replace(/''/g, "'")
      else if (m[2] !== undefined) {
        try { key = JSON.parse(`"${m[2]}"`) } catch { fail(line, 'unsupported escape in double-quoted key') }
      } else key = m[3].trim()
      if (Object.hasOwn(out, key)) fail(line, `duplicate key ${key}`)
      out[key] = valueAfter(m[4], indent, line)
    }
  }

  function sequence(indent) {
    const out = []
    for (;;) {
      skip()
      if (pos >= lines.length || indentOf(lines[pos]) !== indent || !/^- |^-$/.test(lines[pos].trimStart())) {
        if (pos < lines.length && indentOf(lines[pos]) > indent) fail(pos, 'unexpected indentation')
        return out
      }
      const line = pos
      const after = lines[pos].slice(indent + 1)
      pos++
      const content = after.replace(/^ /, '')
      if (content.trim() === '' || content.trim().startsWith('#')) { out.push(valueAfter('', indent, line)); continue }
      // `- key: value` starts a mapping whose keys sit at indent + 2.
      const c = content.trim()
      const quotedKey = /^(?:'(?:[^']|'')*'|"(?:[^"\\]|\\.)*")\s*:(?:\s|$)/.test(c)
      const plainKey = !/^['"[{|>]/.test(c) && KEY.test(c)
      if (quotedKey || plainKey) {
        out.push(mapping(indent + 2, { text: content, line }))
        continue
      }
      out.push(valueAfter(content, indent, line))
    }
  }

  function block(indent) {
    skip()
    if (pos >= lines.length) return null
    const t = lines[pos].trimStart()
    if (t.startsWith('- ') || t === '-') return sequence(indent)
    if (/^[[{]/.test(t)) { const line = pos; pos++; return inlineValue(t, line).value }
    return mapping(indent)
  }

  skip()
  if (pos >= lines.length) return null
  const root = block(indentOf(lines[pos]))
  skip()
  if (pos < lines.length) fail(pos, `unexpected content ${JSON.stringify(lines[pos].trim())}`)
  return root
}
