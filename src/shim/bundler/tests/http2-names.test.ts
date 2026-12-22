// `http2` in a bundle built through the plugin, which does not ask esbuild to keep names: its classes and functions answer
// `name` as Node's do, and a session runs over any duplex the app gives it, here a pair of streams, with the engine
// compiled into the bundle. One program is bundled and run in a fresh Node.

import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../esbuild-plugin.js'

const PROGRAM = String.raw`
import http2 from 'http2'
import { duplexPair } from 'stream'
const real = process.getBuiltinModule('node:http2')
const realStream = process.getBuiltinModule('node:stream')
const run = async (api, pair) => {
  const [near, far] = pair()
  const names = { functions: ['connect', 'createServer', 'createSecureServer', 'performServerHandshake', 'Http2ServerRequest', 'Http2ServerResponse'].map((name) => api[name].name) }
  const server = api.performServerHandshake(far)
  server.on('stream', (stream) => {
    names.serverStream = stream.constructor.name
    stream.respond({ ':status': 200 })
    stream.end('ok')
  })
  const session = api.connect('http://app.invalid', { createConnection: () => near })
  const request = session.request()
  names.classes = [server.constructor.name, session.constructor.name, request.constructor.name]
  request.setEncoding('utf8')
  let body = ''
  request.on('data', (chunk) => { body += chunk })
  await new Promise((resolve, reject) => { request.on('end', resolve); request.on('error', reject) })
  names.body = body
  session.destroy()
  server.destroy()
  return names
}
Promise.all([run(http2, duplexPair), run(real, realStream.duplexPair)]).then(([shim, node]) => {
  console.log(JSON.stringify({ shim, node }))
  process.exit(0)
})
`

let dir: string
let out: { shim: Record<string, unknown>, node: Record<string, unknown> }

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'orivon-http2-names-'))
  const entry = join(dir, 'entry.mjs')
  writeFileSync(entry, PROGRAM)
  const built = await esbuild.build({
    entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
    plugins: [orivonShimPlugin()], nodePaths: [fileURLToPath(new URL('../../../../node_modules', import.meta.url))]
  })
  const bundle = join(dir, 'bundle.mjs')
  writeFileSync(bundle, built.outputFiles[0]?.text ?? '')
  const run = spawnSync(process.execPath, ['--no-warnings', bundle], { encoding: 'utf8', cwd: dir, maxBuffer: 1 << 24, timeout: 60_000 })
  if (run.status !== 0) throw new Error(`the bundle failed: ${run.stderr.slice(0, 600)}`)
  out = JSON.parse(run.stdout) as typeof out
}, 120_000)

afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

describe('http2 in a bundle built without keepNames', () => {
  it('carries an exchange over a pair of streams, and names its functions and classes as Node does', () => {
    expect(out.shim).toEqual(out.node)
    expect(out.shim.body).toBe('ok')
  })
})
