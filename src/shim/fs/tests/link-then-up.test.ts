// A `..` after a link is the parent of where the link leads, however the path is written.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { VIRTUAL_ROOT } from '../../virtual-root.js'
import { loadShim, unloadShim } from './support/shim-on-disk.js'

afterEach(unloadShim)

async function linked (): Promise<Awaited<ReturnType<typeof loadShim>>['fs']> {
  const { fs } = await loadShim('worker')
  fs.mkdirSync('releases/2', { recursive: true })
  fs.writeFileSync('releases/shared', 'beside the release')
  fs.writeFileSync('shared', 'at the root')
  fs.symlinkSync('releases/2', 'current')
  fs.symlinkSync(`${VIRTUAL_ROOT}/current/../shared`, 'through')
  return fs
}

describe('a `..` after a link', () => {
  it('is read the same from a relative path, an absolute one and an absolute link target', async () => {
    const fs = await linked()
    for (const path of ['current/../shared', `${VIRTUAL_ROOT}/current/../shared`, `${VIRTUAL_ROOT}/../app/current/../shared`, 'through']) {
      expect(fs.readFileSync(path, 'utf8'), path).toBe('beside the release')
      expect(await fs.promises.readFile(path, 'utf8'), path).toBe('beside the release')
    }
  })

  it('is followed by a page that has asked for nothing yet, where the text alone names the root', async () => {
    const fs = await linked()
    vi.resetModules()
    const again = await import('../fs.js')
    expect(await again.promises.readdir(`${VIRTUAL_ROOT}/current/..`)).toEqual(fs.readdirSync('releases'))
  })
})
