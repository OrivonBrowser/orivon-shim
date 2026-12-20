// `util.debuglog` and `util.debug`, run through one scenario under Node 24.11.1 in a child process and under the shim in
// this one, for each value of `NODE_DEBUG`: which sections are enabled, what a logger writes to `process.stderr`, the
// callback, and the warning for `http`. The id of the process is the one thing that differs, so it is replaced by `PID`.

import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'

/** The scenario, in plain JavaScript, so both runtimes run the same text: the shim's side calls it here, Node's in a child. */
const debuglogScenario = createRequire(import.meta.url)('./debuglog-scenario.cjs') as (util: unknown) => unknown
const NODE_RUNNER = fileURLToPath(new URL('./debuglog-scenario-node.cjs', import.meta.url))

const VALUES: Array<string | undefined> = [undefined, '', 'foo', 'FOO,bar', 'ba*', '*', 'foo,baz-one', 'f*o', 'a.b', 'http', 'foo , bar', 'x|y']

function underNode (value: string | undefined): unknown {
  const env: Record<string, string | undefined> = { ...process.env, NODE_DEBUG: value }
  delete env.FORCE_COLOR
  delete env.NO_COLOR
  delete env.NODE_DISABLE_COLORS
  if (value === undefined) delete env.NODE_DEBUG
  return JSON.parse(execFileSync(process.execPath, [NODE_RUNNER], { env: env as NodeJS.ProcessEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }))
}

async function underShim (value: string | undefined): Promise<unknown> {
  const names = ['NODE_DEBUG', 'FORCE_COLOR', 'NO_COLOR', 'NODE_DISABLE_COLORS']
  const saved = names.map((name) => process.env[name])
  for (const name of names) delete process.env[name]
  if (value !== undefined) process.env.NODE_DEBUG = value
  try {
    vi.resetModules()
    const mod = await import('../util.js')
    return JSON.parse(JSON.stringify(debuglogScenario({ debuglog: mod.debuglog, debug: mod.debug })))
  } finally {
    names.forEach((name, index) => {
      if (saved[index] === undefined) delete process.env[name]
      else process.env[name] = saved[index]
    })
  }
}

describe('util.debuglog', () => {
  afterEach(() => { vi.resetModules() })

  it.each(VALUES)('does what Node does with NODE_DEBUG=%j', async (value) => {
    expect(await underShim(value)).toEqual(underNode(value))
  })

  it('is silent with NODE_DEBUG unset, writes `SECTION PID: message` when it matches, and takes `*` for any text', async () => {
    const silent = await underShim(undefined) as { written: string[], results: { enabled: boolean[] } }
    expect(silent.written).toEqual([])
    expect(silent.results.enabled).toEqual([false, false, false, false, false, false])
    const matched = await underShim('foo,ba*') as { written: string[], results: { enabled: boolean[] } }
    expect(matched.results.enabled).toEqual([true, true, true, false, false, false])
    expect(matched.written.slice(0, 3)).toEqual(['FOO PID: hello world 3\n', 'BAR PID: { x: [ 1, { y: 2 } ] }\n', "BAZ-ONE PID: several [ 'a' ] 1n Symbol(s)\n"])
  })

  it('reads NODE_DEBUG once, when it loads, as Node reads it at start', async () => {
    const outcome = await underShim('foo') as { results: { afterChange: boolean } }
    expect(outcome.results.afterChange).toBe(false)
  })

  it('warns for `http` that the log may carry secrets, once, as Node does', async () => {
    const outcome = await underShim('http') as { written: string[] }
    expect(outcome.written.filter((line) => line.startsWith('WARNING'))).toEqual([
      "WARNING Setting the NODE_DEBUG environment variable to 'http' can expose sensitive data (such as passwords, tokens and authentication headers) in the resulting log."
    ])
  })

  it('is the same function as util.debug', async () => {
    const mod = await import('../util.js')
    expect(mod.debug).toBe(mod.debuglog)
    expect(mod.default.debug).toBe(mod.default.debuglog)
  })
})
