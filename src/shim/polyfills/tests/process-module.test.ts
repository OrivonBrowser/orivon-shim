import { describe, expect, it } from 'vitest'
import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR, type GlobalsTarget } from '../../globals.js'
import processModule, * as named from '../process.js'

describe('process module', () => {
  it('is the process global, as require(\'process\') is in Node', () => {
    expect((processModule as unknown as { pid: number }).pid).toBe(process.pid)
    expect(named.env).toBe(process.env)
    expect(named.argv).toBe(process.argv)
    expect(named.platform).toBe(process.platform)
  })

  it('forwards its functions to the global at call time', () => {
    const original = process.cwd
    process.cwd = () => '/patched'
    try {
      expect(named.cwd()).toBe('/patched')
    } finally {
      process.cwd = original
    }
    expect(typeof named.hrtime.bigint()).toBe('bigint')
    expect(named.hrtime()).toHaveLength(2)
  })

  it('nextTick runs a callback with its arguments', async () => {
    const seen = await new Promise<number[]>((resolve) => { named.nextTick((a: unknown, b: unknown) => { resolve([a as number, b as number]) }, 1, 2) })
    expect(seen).toEqual([1, 2])
  })

  it('forwards binding to the global, which answers as Node does: a table for constants, `No such module` for a name it cannot', async () => {
    await import('../cjs-builtins.js')
    const target: GlobalsTarget = {}
    installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
    const nodeProcess = process as unknown as { binding: unknown }
    const original = nodeProcess.binding
    nodeProcess.binding = (target.process as unknown as { binding: unknown }).binding
    try {
      expect(Object.keys(named.binding('constants') as object)).toEqual(['os', 'fs', 'crypto', 'zlib', 'trace', 'internal'])
      expect(() => named.binding('v8')).toThrow('No such module: v8')
      expect(() => named.binding()).toThrow('No such module: undefined')
    } finally {
      nodeProcess.binding = original
    }
  }, 60_000)
})
