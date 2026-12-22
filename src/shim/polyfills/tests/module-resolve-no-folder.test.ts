// A bare name is looked for in the app's own folder. Where there is none to look in (no `orivon` at all, or a Worker of an app
// that is not cross-origin isolated, whose synchronous reads refuse), nothing is there: the search ends as Node's
// MODULE_NOT_FOUND, which a `try { require('bufferutil') } catch (e) { if (e.code !== 'MODULE_NOT_FOUND') throw e }` relies on, and
// the refusal is kept as its `cause`. A relative or absolute request names a file, so it keeps the refusal itself.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { VIRTUAL_ROOT } from '../../virtual-root.js'
import Module from '../module.js'

type Req = ((id: string) => unknown) & { resolve: (id: string) => string }
const { createRequire } = Module as unknown as { createRequire: (filename: string) => Req }

const NO_SYNC_READ = 'orivon.fs.readFileSync is not available in a Worker of an app that is not cross-origin isolated: use the asynchronous fs calls'

/** The refusal a Worker of an app that is not cross-origin isolated answers a synchronous read with (worker/orivon-client.ts). */
function nonIsolatedWorkerOrivon (): unknown {
  return {
    fs: {
      readFileSync: () => { throw Object.assign(new Error(NO_SYNC_READ), { name: 'OrivonShimError', api: 'orivon.fs.readFileSync', reason: 'not-applicable' }) }
    }
  }
}

/** What a call throws, as far as a program can tell, with the `cause` it carries. */
function caught (call: () => unknown): { code: unknown, message: string, requireStack: unknown, cause: string | undefined } {
  try {
    call()
  } catch (error) {
    const { code, message, requireStack, cause } = error as { code?: unknown, message: string, requireStack?: unknown, cause?: { name: string, message: string } }
    return { code, message: message.split('\n')[0] as string, requireStack, cause: cause === undefined ? undefined : `${cause.name}: ${cause.message}` }
  }
  throw new Error('the call did not throw')
}

afterEach(() => { vi.unstubAllGlobals() })

describe('a bare name with no app folder to search', () => {
  const requireFrom = createRequire(`${VIRTUAL_ROOT}/main.js`)

  it('is MODULE_NOT_FOUND when there is no orivon, with the refusal as the cause', () => {
    vi.stubGlobal('orivon', undefined)
    for (const call of [() => requireFrom('lodash'), () => requireFrom.resolve('lodash'), () => Module._resolveFilename('@scope/pkg/sub', null), () => requireFrom('#internal')]) {
      expect(caught(call)).toMatchObject({ code: 'MODULE_NOT_FOUND', cause: expect.stringContaining('window.orivon is not present') as string })
    }
    expect(caught(() => requireFrom('lodash')).requireStack).toEqual([`${VIRTUAL_ROOT}/main.js`])
    // A builtin never looks in the folder.
    expect(typeof (requireFrom('path') as { join: unknown }).join).toBe('function')
  })

  it('is MODULE_NOT_FOUND in a Worker of an app that is not cross-origin isolated, with the refusal as the cause', () => {
    vi.stubGlobal('orivon', nonIsolatedWorkerOrivon())
    expect(caught(() => requireFrom('bufferutil'))).toMatchObject({ code: 'MODULE_NOT_FOUND', message: "Cannot find module 'bufferutil'", cause: `OrivonShimError: ${NO_SYNC_READ}` })
    expect(caught(() => requireFrom.resolve('utf-8-validate'))).toMatchObject({ code: 'MODULE_NOT_FOUND' })
  })

  it('keeps the named refusal for a relative or an absolute request, which names a file', () => {
    vi.stubGlobal('orivon', undefined)
    for (const request of ['./x', '../y', '/orivon/app/z.js', '.']) {
      expect(caught(() => requireFrom(request)), request).toMatchObject({ code: 'internal', message: expect.stringContaining('window.orivon is not present') as string })
    }
    vi.stubGlobal('orivon', nonIsolatedWorkerOrivon())
    for (const request of ['./x', '../y', '/orivon/app/z.js']) {
      expect(caught(() => requireFrom(request)), request).toMatchObject({ code: 'internal', message: NO_SYNC_READ })
    }
  })

  it('does not hide another failure of the app\'s fs: a bare name still throws it', () => {
    vi.stubGlobal('orivon', { fs: { readFileSync: () => { throw new RangeError('the broker failed') } } })
    expect(caught(() => requireFrom('lodash'))).toMatchObject({ code: 'internal', message: 'the broker failed' })
  })
})
