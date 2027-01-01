// A page's `fs` and a program of the site give a file one number: device-file writes the number down in a folder, and what
// stands on it (corestore) refuses the folder where another number comes back.
import { afterEach, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { withNoLinksOrivon } from '../../tests/support/link-table.js'
import { inodeFor } from '../../wasi/inode.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

afterEach(() => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
})

it('numbers a file as the kernel of a program numbers the same path, however the page writes it', async () => {
  ;(globalThis as GlobalWithOrivon).orivon = withNoLinksOrivon({
    fs: { stat: async () => ({ size: 1, isFile: true, isDirectory: false, mtimeMs: 1 }) }
  } as unknown as Orivon)
  const fs = (await import('../fs.js')).default
  for (const path of ['store/CORESTORE', './store/CORESTORE', '/orivon/app/store/CORESTORE']) {
    expect((await fs.promises.stat(path)).ino, path).toBe(Number(inodeFor('store/CORESTORE')))
    expect((await fs.promises.stat(path, { bigint: true })).ino, path).toBe(inodeFor('store/CORESTORE'))
  }
})
