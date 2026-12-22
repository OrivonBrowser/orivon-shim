'use strict'
// node --expose-internals replay-node.cjs <events.json> <spec|dot|tap|junit|lcov>
// Feeds one recorded event list to Node's own reporter and prints what it writes, so the shim's reporters have
// byte-for-byte references that do not depend on timing. Paths in the events are already rewritten to /fx.
const fs = require('node:fs')
const assert = require('node:assert')
const { Readable } = require('node:stream')
const { codes: { ERR_TEST_FAILURE } } = require('internal/errors')

function rebuild (o) {
  if (o === null || typeof o !== 'object') return o
  if (o.$bigint !== undefined) return BigInt(o.$bigint)
  if (Array.isArray(o)) return o.map(rebuild)
  if (o.$error) {
    let e
    if (o.code === 'ERR_TEST_FAILURE') {
      e = new ERR_TEST_FAILURE(o.cause ? rebuild(o.cause) : o.message, o.failureType)
    } else {
      // Plain errors carrying the recorded own properties in the recorded order, as support/rebuild-events.ts builds them.
      const C = globalThis[o.name] ?? Error
      e = new C(o.message)
      if (e.name !== o.name) Object.defineProperty(e, 'name', { value: o.name, configurable: true, writable: true })
      for (const key of ['generatedMessage', 'code', 'actual', 'expected', 'operator', 'diff']) {
        if (o[key] !== undefined) e[key] = rebuild(o[key])
      }
    }
    e.stack = o.stack
    return e
  }
  const r = {}
  for (const k of Object.keys(o)) r[k] = rebuild(o[k])
  return r
}

const [, , file, name] = process.argv
const events = rebuild(JSON.parse(fs.readFileSync(file, 'utf8')))
process.cwd = () => '/fx'
// The junit reporter writes the machine's name into every suite: a fixed one keeps the expected files the same everywhere.
require('node:os').hostname = () => 'fx-host'
const reporters = require('node:test/reporters')

async function main () {
  const source = Readable.from(events, { objectMode: true })
  let out = ''
  if (name === 'spec' || name === 'lcov') {
    const r = name === 'spec' ? new reporters.spec() : new reporters.lcov()
    source.pipe(r)
    for await (const chunk of r) out += chunk
  } else {
    for await (const chunk of reporters[name](source)) out += chunk
  }
  process.stdout.write(out)
}
main()
