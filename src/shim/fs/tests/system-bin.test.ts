// The programs `fs` answers for (system-bin.ts), beside this computer's Node as a normal user: the same calls give the
// same codes and messages on `/usr/bin/bash` and on a name that is not installed.

import * as real from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import * as fs from '../fs.js'
import promises from '../promises.js'

let disk: RealDiskFs

beforeEach(async () => {
  disk = await createRealDiskFs()
  vi.stubGlobal('orivon', disk.orivon as Orivon)
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await disk.cleanup()
})

const failure = (run: () => unknown): string => {
  try {
    run()
    return 'ok'
  } catch (error) {
    return (error as Error).message
  }
}

type Call = (at: typeof real) => unknown

const SAME: ReadonlyArray<readonly [string, Call]> = [
  ['open for writing', (at) => at.openSync('/usr/bin/bash', 'r+')],
  ['write a new name', (at) => at.writeFileSync('/usr/bin/orivon-nothing', 'x')],
  ['stat a name nothing is installed under', (at) => at.statSync('/usr/bin/orivon-nothing')],
  ['stat through a program', (at) => at.statSync('/usr/bin/bash/x')],
  ['read a folder', (at) => at.readFileSync('/usr/bin')],
  ['list a program', (at) => at.readdirSync('/usr/bin/bash')],
  ['write access', (at) => at.accessSync('/usr/bin/bash', real.constants.W_OK)],
  ['make a folder that is there', (at) => at.mkdirSync('/usr/bin')],
  ['make a folder in one', (at) => at.mkdirSync('/usr/bin/orivon-nothing')],
  ['remove a program', (at) => at.unlinkSync('/usr/bin/bash')],
  ['remove a name not there', (at) => at.unlinkSync('/usr/bin/orivon-nothing')],
  ['change a mode', (at) => at.chmodSync('/usr/bin/bash', 0o600)],
  ['read a link that is none', (at) => at.readlinkSync('/usr/bin/bash')]
]

describe('the programs, beside Node', () => {
  // The system's own folders are read, and root would be let through where an app is not.
  const here = process.platform === 'linux' && process.getuid?.() !== 0 && real.existsSync('/usr/bin/bash') && !real.lstatSync('/usr/bin/bash').isSymbolicLink()

  it.skipIf(!here).each(SAME)('%s', (_name, call) => {
    expect(failure(() => call(fs as unknown as typeof real))).toBe(failure(() => call(real)))
  })

  it.skipIf(!here)('a program is an executable file, its folder a folder, in every form', async () => {
    for (const path of ['/usr/bin/bash', '/usr/bin']) {
      const node = real.statSync(path)
      for (const stats of [fs.statSync(path), fs.lstatSync(path), await promises.stat(path), await promises.lstat(path)]) {
        expect(stats?.isFile()).toBe(node.isFile())
        expect(stats?.isDirectory()).toBe(node.isDirectory())
        expect((Number(stats?.mode) & 0o111) !== 0).toBe(true)
      }
    }
    await promises.access('/usr/bin/bash', real.constants.X_OK | real.constants.R_OK)
    await new Promise<void>((done, fail) => fs.access('/bin/sh', real.constants.X_OK, (error) => error === null ? done() : fail(error)))
    await expect(promises.access('/bin/sh', real.constants.W_OK)).rejects.toMatchObject({ code: 'EACCES' })
    await expect(promises.writeFile('/bin/sh', 'x')).rejects.toMatchObject({ code: 'EACCES' })
    await expect(promises.rename('/bin/sh', 'mine')).rejects.toMatchObject({ code: 'EACCES' })
    await expect(promises.rm('/bin/sh')).rejects.toMatchObject({ code: 'EACCES' })
    await expect(promises.chmod('/bin/sh', 0o644)).rejects.toMatchObject({ code: 'EPERM' })
    await expect(promises.utimes('/bin/sh', 1, 1)).rejects.toMatchObject({ code: 'EACCES' })
  })
})

describe('the list', () => {
  it('holds what the shim runs and nothing else', () => {
    for (const path of ['/bin/sh', '/usr/bin/env', '/bin/ls', '/usr/bin/which', '/usr/local/bin/node']) expect(fs.existsSync(path)).toBe(true)
    for (const path of ['/usr/bin/git', '/usr/bin/python', '/usr/local/bin/npm', '/bin/ffmpeg', '/etc/passwd', '/usr/share']) expect(fs.existsSync(path)).toBe(false)
    expect(() => fs.readFileSync('/etc/passwd')).toThrow(/EACCES/)
    expect(fs.realpathSync('/bin/../bin/sh')).toBe('/bin/sh')
    expect(fs.realpathSync.native('/usr/local/bin/node')).toBe('/usr/local/bin/node')
  })

  it('lists its folders', async () => {
    expect(fs.readdirSync('/bin')).toEqual(expect.arrayContaining(['bash', 'env', 'ls', 'sh']))
    expect(await promises.readdir('/usr/local/bin')).toEqual(['node'])
    const entries = await promises.readdir('/usr/bin', { withFileTypes: true })
    expect(entries.every((entry) => (entry as fs.Dirent).isFile())).toBe(true)
    expect(await new Promise((done) => fs.readdir('/usr', (_error, names) => done(names)))).toEqual(['bin', 'local'])
  })

  it('reads a program as a script that says what it is', async () => {
    expect(String(await promises.readFile('/bin/sh'))).toBe(fs.readFileSync('/bin/sh', 'utf8'))
    expect(fs.readFileSync('/bin/sh', 'utf8')).toMatch(/^#!\/bin\/sh\n# sh: /)
    const fd = fs.openSync('/bin/sh', 'r')
    const bytes = Buffer.alloc(2)
    expect(fs.readSync(fd, bytes, 0, 2, 0)).toBe(2)
    expect(fs.fstatSync(fd).mode & 0o777).toBe(0o755)
    fs.closeSync(fd)
    const handle = await promises.open('/usr/local/bin/node')
    expect((await handle.stat()).isFile()).toBe(true)
    expect(String(await handle.readFile())).toContain('node')
    await handle.close()
    const chunks: string[] = []
    for await (const chunk of fs.createReadStream('/bin/sh')) chunks.push(String(chunk))
    expect(chunks.join('')).toContain('#!/bin/sh')
  })

  it('answers exists', async () => {
    expect(await new Promise((done) => fs.exists('/bin/bash', done))).toBe(true)
    expect(await new Promise((done) => fs.exists('/bin/git', done))).toBe(false)
  })
})
