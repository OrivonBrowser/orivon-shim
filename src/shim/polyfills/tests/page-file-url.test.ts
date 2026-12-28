// An address of the page's own origin is a file of the app (page-file-url.ts): where Node is given `import.meta.url`, a
// bundle holds that address. The path made from it loads what is served there.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { moduleUrl } from '../../child-process/fork.js'
import { VIRTUAL_ROOT } from '../../virtual-root.js'
import { createRequire } from '../module-load.js'
import { servedAddress, servedAddresses } from '../page-file-url.js'
import { fileURLToPath, fileURLToPathBuffer } from '../url.js'

const ORIGIN = 'https://app.test'

beforeEach(() => { vi.stubGlobal('location', { origin: ORIGIN }) })
afterEach(() => { vi.unstubAllGlobals() })

describe('an address of the page\'s own origin', () => {
  it('converts as the file at its path below the app\'s folder', () => {
    expect(fileURLToPath(`${ORIGIN}/dist/a%20b.js?v=1`)).toBe(`${VIRTUAL_ROOT}/dist/a b.js`)
    expect(fileURLToPath(new URL(`${ORIGIN}${VIRTUAL_ROOT}/main.js`))).toBe(`${VIRTUAL_ROOT}/main.js`)
    expect(String(fileURLToPathBuffer(`${ORIGIN}/main.js`))).toBe(`${VIRTUAL_ROOT}/main.js`)
    expect(createRequire(`${ORIGIN}/dist/main.js`).resolve.paths('./x')).toEqual([`${VIRTUAL_ROOT}/dist`])
    // A page's own script sits at the root of its address, which is the app's folder and not the root of the disk.
    expect(createRequire(`${ORIGIN}/page.js`).resolve.paths('./x')).toEqual([VIRTUAL_ROOT])
  })

  it('keeps Node\'s refusal for another origin and for an encoded slash', () => {
    expect(() => fileURLToPath('https://other.test/main.js')).toThrow(expect.objectContaining({ code: 'ERR_INVALID_URL_SCHEME' }))
    expect(() => fileURLToPath(`${ORIGIN}/a%2fb.js`)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_FILE_URL_PATH' }))
  })

  it('leaves the address the build registered, keeps a bounded number of the others, and none for a refused address', () => {
    const served = new Map([[`${VIRTUAL_ROOT}/child.js`, `${ORIGIN}/orivon-child/child.mjs`]])
    const scope = globalThis as unknown as Record<symbol, Map<string, string>>
    scope[Symbol.for('orivon.shim.served')] = served
    try {
      fileURLToPath(`${ORIGIN}/child.js?from=elsewhere`)
      expect(servedAddress(`${VIRTUAL_ROOT}/child.js`)).toBe(`${ORIGIN}/orivon-child/child.mjs`)
      expect(() => fileURLToPath(`${ORIGIN}/a%2fz.js`)).toThrow()
      expect(servedAddress(`${VIRTUAL_ROOT}/a/z.js`)).toBeUndefined()
      for (let at = 0; at < 2000; at++) fileURLToPath(`${ORIGIN}/public/${at}`)
      expect(servedAddresses().length).toBeLessThan(500)
      expect(served.size).toBe(1)
      expect(servedAddress(`${VIRTUAL_ROOT}/public/1999`)).toBe(`${ORIGIN}/public/1999`)
    } finally { delete scope[Symbol.for('orivon.shim.served')] }
  })

  it('is what fork and new Worker load for the path made from it', () => {
    const path = fileURLToPath(`${ORIGIN}/dist/worker.js?v=2`)
    expect(moduleUrl(path, ORIGIN, 'child_process.fork', 'a forked module')).toBe(`${ORIGIN}/dist/worker.js?v=2`)
    expect(moduleUrl('/other.js', ORIGIN, 'child_process.fork', 'a forked module')).toBe(`${ORIGIN}/other.js`)
  })
})
