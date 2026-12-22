// The classes `http` and `https` hand an app keep Node's names in a bundle built through the plugin, plain and
// minified: agents and requests are told apart by `constructor.name`, which a minifier would rename.

import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../esbuild-plugin.js'

const PROGRAM = String.raw`
import shimHttp from 'http'
import shimHttps from 'https'
const names = (http, https) => {
  const request = http.request({ host: 'x', agent: { protocol: 'http:', addRequest () {} } })
  return {
    agent: http.Agent.name, agentInstance: new http.Agent().constructor.name, globalAgent: http.globalAgent.constructor.name,
    httpsAgent: https.Agent.name, httpsGlobalAgent: https.globalAgent.constructor.name,
    clientRequest: http.ClientRequest.name, requestInstance: request.constructor.name
  }
}
console.log(JSON.stringify({ shim: names(shimHttp, shimHttps), node: names(process.getBuiltinModule('node:http'), process.getBuiltinModule('node:https')) }))
`

let dir = ''
const outs = new Map<boolean, { shim: Record<string, string>, node: Record<string, string> }>()

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'orivon-http-names-'))
  const entry = join(dir, 'entry.mjs')
  writeFileSync(entry, PROGRAM)
  for (const minify of [false, true]) {
    const built = await esbuild.build({
      entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent', minify,
      plugins: [orivonShimPlugin()], nodePaths: [fileURLToPath(new URL('../../../../node_modules', import.meta.url))]
    })
    const bundle = join(dir, `bundle-${String(minify)}.mjs`)
    writeFileSync(bundle, built.outputFiles[0]?.text ?? '')
    const run = spawnSync(process.execPath, ['--no-warnings', bundle], { encoding: 'utf8', cwd: dir, maxBuffer: 1 << 24 })
    if (run.status !== 0) throw new Error(`the bundle failed: ${run.stderr.slice(0, 600)}`)
    outs.set(minify, JSON.parse(run.stdout) as { shim: Record<string, string>, node: Record<string, string> })
  }
}, 120_000)

afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

describe.each([false, true])('http and https in a bundle built through the plugin (minified: %s)', (minify) => {
  it('names their agents and ClientRequest as Node does', () => {
    const out = outs.get(minify)
    expect(out?.shim).toEqual(out?.node)
  })
})
