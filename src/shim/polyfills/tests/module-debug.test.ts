// Module._debug, the logger of the `module` section of NODE_DEBUG: with the section on it prints what Node prints. The
// section is read once, when the modules load, so the variable is set before anything is imported, in a file of its own.

import { spawnSync } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'

vi.hoisted(() => { process.env.NODE_DEBUG = 'module' })

/** The lines the logger writes to the process's stderr, as `util.debuglog` writes them. */
function captureStderr (printed: string[]): void {
  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => { printed.push(String(chunk).replace(/\n$/, '')); return true }) as never)
}

describe('Module._debug with NODE_DEBUG=module', () => {
  it('prints `MODULE <pid>: <message>` on stderr, as Node does', async () => {
    const node = spawnSync(process.execPath, ['-e', "require('module')._debug('hello %d %s', 5, 'there')"], { env: { ...process.env, NODE_DEBUG: 'module' }, encoding: 'utf8' })
    const nodeLine = node.stderr.split('\n').find((line) => line.includes('hello'))
    expect(nodeLine).toMatch(/^MODULE \d+: hello 5 there$/)

    const printed: string[] = []
    captureStderr(printed)
    const { default: Module } = await import('../module.js')
    ;(Module as unknown as { _debug: (...args: unknown[]) => void })._debug('hello %d %s', 5, 'there')
    expect(printed.find((line) => line.includes('hello'))?.replace(/\d+/, '<pid>')).toBe(nodeLine?.replace(/\d+/, '<pid>'))
  })

  it('says what it loads, as the load of a file does', async () => {
    const printed: string[] = []
    captureStderr(printed)
    const { default: Module } = await import('../module.js')
    new (Module as unknown as new (id: string) => { require: (id: string) => unknown })('/orivon/app/p.js').require('fs')
    expect(printed.some((line) => /^MODULE \d+: Module\._load REQUEST fs parent: \/orivon\/app\/p\.js$/.test(line))).toBe(true)
  })
})
