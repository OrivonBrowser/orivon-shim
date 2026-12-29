// What `spawn` throws at the call, as Node does: a descriptor nothing holds open. The folder that is a file is asked of the
// browser's own disk, in the site of scripts/tests/fixtures/bundled-site.

import { afterEach, describe, expect, it } from 'vitest'
import { refuseClosed } from '../start-refusals.js'
import { readStdio } from '../stdio.js'

const PIPES = Symbol.for('orivon.process.pipes')
const scope = globalThis as unknown as Record<symbol, unknown>
const code = (stdio: unknown): string | undefined => {
  try { refuseClosed(readStdio(stdio)); return undefined } catch (error) {
    const { message, errno, code, syscall } = error as Error & { errno: number, code: string, syscall: string }
    return [message, errno, code, syscall].join(' ')
  }
}

describe('a descriptor in stdio', () => {
  afterEach(() => { Reflect.deleteProperty(scope, PIPES) })

  it('that nothing holds open is EBADF, in any place', () => {
    for (const stdio of [[99], ['pipe', 99], ['ignore', 'pipe', 99], ['pipe', 'pipe', 'pipe', 99]]) expect(code(stdio)).toBe('spawn EBADF -9 EBADF spawn')
  })

  it('that is one of the three standard ones, or a pipe of this process, is taken', () => {
    for (const stdio of [[0, 1, 2], [2, 0, 1], 'inherit', 'pipe', undefined]) expect(code(stdio)).toBeUndefined()
    scope[PIPES] = new Map([[5, {}]])
    expect(code(['pipe', 5])).toBeUndefined()
    expect(code(['pipe', 6])).toBe('spawn EBADF -9 EBADF spawn')
  })
})
