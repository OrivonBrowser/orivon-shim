// A lock folder in `proper-lockfile`'s style: its time is refreshed with `utimes` and it is given back with `rmdir`.
// Where the browser has no `utimes`, the refresh makes a file in the folder for a moment, which `rmdir` does not count.

import { afterEach, describe, expect, it } from 'vitest'
import { loadShim, rejectionOf, thrownBy, unloadShim } from './support/shim-on-disk.js'

afterEach(unloadShim)

const LEFT = '.orivon-shim-touch-abc12345'

describe('rmdir of a folder that holds only a refresh left half done', () => {
  it('takes it, asynchronously and synchronously', async () => {
    const { fs } = await loadShim('worker')
    fs.mkdirSync('lock')
    fs.writeFileSync(`lock/${LEFT}`, '')
    await fs.promises.rmdir('lock')
    expect(fs.existsSync('lock')).toBe(false)
    fs.mkdirSync('lock')
    fs.writeFileSync(`lock/${LEFT}`, '')
    fs.rmdirSync('lock')
    expect(fs.existsSync('lock')).toBe(false)
  })

  it('still refuses a folder that holds anything else', async () => {
    const { fs } = await loadShim('worker')
    fs.mkdirSync('lock')
    fs.writeFileSync(`lock/${LEFT}`, '')
    fs.writeFileSync('lock/owner', 'me')
    expect((await rejectionOf(async () => { await fs.promises.rmdir('lock') }))?.code).toBe('ENOTEMPTY')
    expect(thrownBy(() => { fs.rmdirSync('lock') })?.code).toBe('ENOTEMPTY')
    expect(fs.readdirSync('lock').map(String).sort()).toEqual([LEFT, 'owner'])
  })
})
