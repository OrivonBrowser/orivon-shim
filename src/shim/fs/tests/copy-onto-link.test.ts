// An exclusive copy does not write through a link that stands at the destination, as Node's does not.

import { afterEach, describe, expect, it } from 'vitest'
import { loadShim, thrownBy, unloadShim } from './support/shim-on-disk.js'

afterEach(unloadShim)

describe.each(['worker', 'page'] as const)('copyFileSync with COPYFILE_EXCL on a %s', (twin) => {
  it('is EEXIST where the destination is a link that leads nowhere, and copies to a free name', async () => {
    const { fs } = await loadShim(twin)
    fs.writeFileSync('from', 'x')
    fs.symlinkSync('elsewhere', 'to')
    const error = thrownBy(() => { fs.copyFileSync('from', 'to', fs.constants.COPYFILE_EXCL) })
    expect([error?.code, error?.syscall, error?.dest]).toEqual(['EEXIST', 'copyfile', 'to'])
    expect(fs.existsSync('elsewhere')).toBe(false)
    fs.copyFileSync('from', 'free', fs.constants.COPYFILE_EXCL)
    fs.copyFileSync('from', 'to')
    expect([fs.readFileSync('free', 'utf8'), fs.readFileSync('elsewhere', 'utf8')]).toEqual(['x', 'x'])
  })
})
