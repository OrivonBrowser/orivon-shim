// `fs.constants` carries every name Node 24 has on Linux, with Node's values, in Node's order, on an object with no
// prototype whose properties cannot be written; `fs.promises.constants` is the same object. Beside Node's own table where the
// host is the platform the shim presents (Linux on x86-64), and beside the flat `constants` module's snapshot everywhere.

import nodeFs from 'node:fs'
import { describe, expect, it } from 'vitest'
import flat from '../../polyfills/constants.js'
import { FS_CONSTANTS } from '../constants.js'
import { promises } from '../promises.js'
import fs from '../fs.js'

const HOST_IS_LINUX_X64 = process.platform === 'linux' && process.arch === 'x64'

describe('fs.constants', () => {
  it.skipIf(!HOST_IS_LINUX_X64)('has the names and values of Node\'s own table, in its order', () => {
    expect(Object.entries(FS_CONSTANTS)).toEqual(Object.entries(nodeFs.constants))
  })

  it('has 56 names, and the open flags, file modes and access modes agree with the flat constants module, whatever the host', () => {
    expect(Object.keys(FS_CONSTANTS)).toHaveLength(56)
    const shared = Object.entries(FS_CONSTANTS).filter(([name]) => /^(O_|S_|[FRWX]_OK$)/.test(name) && name !== 'UV_FS_O_FILEMAP')
    expect(shared.length).toBeGreaterThan(30)
    for (const [name, value] of shared) expect((flat as Record<string, unknown>)[name], name).toBe(value)
  })

  it('carries the names a version of Node adds around the open flags, so a dependency that reads them sees a number', () => {
    for (const name of ['UV_FS_SYMLINK_DIR', 'UV_FS_SYMLINK_JUNCTION', 'UV_DIRENT_FILE', 'UV_DIRENT_DIR', 'UV_DIRENT_LINK', 'UV_FS_O_FILEMAP', 'O_DSYNC', 'O_SYNC', 'O_DIRECT', 'O_NOATIME', 'COPYFILE_EXCL', 'COPYFILE_FICLONE', 'COPYFILE_FICLONE_FORCE', 'UV_FS_COPYFILE_EXCL', 'S_IRWXU', 'S_IXOTH']) {
      expect(typeof (FS_CONSTANTS as Record<string, unknown>)[name], name).toBe('number')
    }
  })

  it('has no prototype and no property of it that can be written, deleted or redefined, as in Node', () => {
    expect(Object.getPrototypeOf(FS_CONSTANTS)).toBeNull()
    for (const name of Object.keys(FS_CONSTANTS)) {
      expect(Object.getOwnPropertyDescriptor(FS_CONSTANTS, name), name).toMatchObject({ writable: false, enumerable: true, configurable: false })
    }
    expect(() => { (FS_CONSTANTS as Record<string, number>).O_CREAT = 1 }).toThrow(TypeError)
    expect(() => { delete (FS_CONSTANTS as Record<string, number>).O_CREAT }).toThrow(TypeError)
    // Node's table is not frozen: a name may be added to it, which only a program that wants it does.
    expect(Object.isFrozen(FS_CONSTANTS)).toBe(false)
    expect(FS_CONSTANTS.O_CREAT).toBe(64)
  })

  it('is one object, at fs.constants and at fs.promises.constants', () => {
    expect(fs.constants).toBe(FS_CONSTANTS)
    expect(promises.constants).toBe(FS_CONSTANTS)
  })
})
