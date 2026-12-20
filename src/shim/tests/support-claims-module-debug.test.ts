// The facts behind the support.json row of `module._debug`, which say what a presence check cannot: where its output goes,
// how its message is formatted and that Node's warns where this one does not. Node's own `node:module` runs in a child
// process beside the shim's, which reads `NODE_DEBUG` once, when it loads, so the variable is set before anything is
// imported, in a file of its own (as module-debug.test.ts does).

import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import type { SupportTable } from '../support-table.js'

vi.hoisted(() => { process.env.NODE_DEBUG = 'module' })

const ARGS = ['%s|%i|%o|%d', { a: 1 }, 5.5, [1], '7']

/** What a fresh Node writes on stderr and which warnings it emits when it calls `Module._debug(...ARGS)`. */
function nodeRun (flags: string[]): { line: string | undefined, warnings: string[] } {
  const script = `
    const warnings = []
    process.on('warning', (warning) => warnings.push(warning.code))
    require('module')._debug(...${JSON.stringify(ARGS)})
    setImmediate(() => process.stdout.write(JSON.stringify(warnings)))
  `
  const run = spawnSync(process.execPath, [...flags, '-e', script], { env: { ...process.env, NODE_DEBUG: 'module' }, encoding: 'utf8' })
  return { line: run.stderr.split('\n').find((line) => line.includes('|5|')), warnings: JSON.parse(run.stdout) as string[] }
}

describe('module._debug beside Node\'s', () => {
  it('writes through console.error where Node writes through process.stderr.write', async () => {
    const node = nodeRun([])
    expect(node.line?.replace(/^MODULE \d+: /, '')).toBe('{ a: 1 }|5|[ 1, [length]: 1 ]|7')

    const consoleCalls: unknown[][] = []
    vi.spyOn(console, 'error').mockImplementation((...parts: unknown[]) => { consoleCalls.push(parts) })
    const stderrWrites: unknown[] = []
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => { stderrWrites.push(chunk); return true })
    const { default: Module } = await import('../polyfills/module.js')
    ;(Module as unknown as { _debug: (...args: unknown[]) => void })._debug(...ARGS)
    vi.restoreAllMocks()

    expect(stderrWrites).toEqual([])
    expect(consoleCalls).toHaveLength(1)
    const [template, set, pid, message] = consoleCalls[0] as [string, string, number, string]
    expect([template, set, typeof pid]).toEqual(['%s %d: %s', 'MODULE', 'number'])
    // The message is `util.format`'s, which reads neither `%i` nor `%o` and writes an object under `%s` as `[object Object]`.
    expect(message).toBe('[object Object]|%i|%o|5.5 [ 1 ] 7')
  }, 60_000)

  it('never warns DEP0077, which Node does under --pending-deprecation', async () => {
    expect(nodeRun([]).warnings).toEqual([])
    expect(nodeRun(['--pending-deprecation']).warnings).toContain('DEP0077')

    vi.stubEnv('NODE_PENDING_DEPRECATION', '1')
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const warned: unknown[] = []
    vi.spyOn(process, 'emitWarning').mockImplementation((...parts: unknown[]) => { warned.push(parts) })
    const { default: Module } = await import('../polyfills/module.js')
    ;(Module as unknown as { _debug: (...args: unknown[]) => void })._debug('a message')
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    expect(warned).toEqual([])
  }, 60_000)

  it('has a row at different whose note names each of these differences', () => {
    const table = JSON.parse(readFileSync(fileURLToPath(new URL('../support.json', import.meta.url)), 'utf8')) as SupportTable
    const row = table.modules.find((module) => module.runtime === 'node' && module.name === 'module')?.rows.find((candidate) => candidate.members.includes('_debug'))
    expect(row?.members).toEqual(['_debug'])
    expect(row?.level).toBe('different')
    for (const word of ['console.error', 'process.stderr', 'util.format', '%i', '%o', 'DEP0077']) expect(row?.note, word).toContain(word)
  })
})
