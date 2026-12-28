// The ways programs save safely (fixtures/picked-save.c), on a file the person picked, its calls crossing to the page's
// side and judged by what is on the disk after. The lines a program prints are those of the same source on a Linux disk,
// where the folder also lists the program itself.

import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import esbuild from 'esbuild'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { FileHandle } from '../../../contracts/handles.js'
import { registerPickedFile } from '../../../shim-electron/picked-paths.js'
import { fileHandle } from '../../../shim-electron/tests/support/disk-handles.js'
import { createPickedServer, type PickedServer } from '../../child-process/picked-serve.js'
import { BESIDE_LIMITS } from '../../fs/picked-beside.js'
import { createPickedChannel } from '../../worker/picked-client.js'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

let folder = ''
let disk = ''
const servers: PickedServer[] = []
const keep = BESIDE_LIMITS.keep
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'picked-save-'))
  disk = join(folder, 'notes.txt')
  writeFileSync(disk, 'old')
})
afterEach(() => {
  for (const server of servers.splice(0)) server.dispose()
  BESIDE_LIMITS.keep = keep
  rmSync(folder, { recursive: true, force: true })
})

/** One program of the page, with its own server, on `path`. */
const run = async (path: string, ...ways: string[]): Promise<RunResult> => {
  const channel = createPickedChannel((call) => { server.receive(structuredClone(call)) })
  const server = createPickedServer((reply) => { channel.receive(structuredClone(reply)) })
  servers.push(server)
  const result = await runProgram(fixture('picked-save'), { guestSource, args: ['picked-save.wasm', path, ...ways], over: (own) => channel.fs(own) as typeof own })
  server.dispose()
  return result
}

const failing = (at: string, code: string, fails: (position: number, length: number) => boolean): FileHandle => {
  const real = fileHandle(at)
  return {
    ...real,
    write: async (opts) => {
      if (fails(opts.position, opts.data.length)) throw Object.assign(new Error(code), { code, platformCode: code })
      return await real.write(opts)
    }
  } as FileHandle
}

const onDisk = (): string => readFileSync(disk, 'utf8')

describe('a file the person picked, saved by a program', () => {
  it('takes each safe way of saving as a Linux disk does', async () => {
    const result = await run(registerPickedFile(fileHandle(disk), 'notes.txt'), 'tmp', 'hidden', 'away', 'link', 'inplace')
    expect(result).toEqual({
      code: 0,
      signal: null,
      stderr: '',
      stdout: `== tmp
make: ok
write: ok
before: old
rename over: ok
now: saved tmp
list: notes.txt
== hidden
make: ok
stat: ok
chmod: ok
write: ok
rename over: ok
sync folder: ok
now: saved hidden
list: notes.txt
== away
rename aside: ok
name free: ENOENT
backup: saved hidden
make: ok
write: ok
backup: saved hidden
remove backup: ok
now: saved away
list: notes.txt
== link
link: ok
link again: EEXIST
write: ok
rename over: ok
backup: saved away
remove backup: ok
now: saved link
list: notes.txt
== inplace
open: ok
write: ok
now: saved inplace
list: notes.txt
`
    })
    expect(onDisk()).toBe('saved inplace')
    expect(readdirSync(folder)).toEqual(['notes.txt'])
  })

  it.each([['denied', 'EACCES'], ['revoked', 'EIO']])('keeps the old content where the save is refused (%s)', async (code, errno) => {
    const result = await run(registerPickedFile(failing(disk, code, () => true), 'notes.txt'), 'refused')
    expect(result.stdout).toContain(`rename over: ${errno}\nstill: old\nremove: ok\nnow: old\nlist: notes.txt\n`)
    expect(onDisk()).toBe('old')
  })

  it('keeps the old content where the disk is full', async () => {
    writeFileSync(disk, 'old content')
    // Room for what is there and no more: the new content is longer.
    const result = await run(registerPickedFile(failing(disk, 'ENOSPC', (at, length) => at + length > 11), 'notes.txt'), 'refused')
    expect(result.stdout).toContain('rename over: ENOSPC\nstill: old content\n')
    expect(onDisk()).toBe('old content')
  })

  it('writes the old content back where a later write fails', async () => {
    writeFileSync(disk, 'old content')
    let failed = false
    const handle = failing(disk, 'EIO', (at) => !failed && at === 0 && (failed = true))
    const result = await run(registerPickedFile(handle, 'notes.txt'), 'refused')
    expect(result.stdout).toContain('rename over: EIO\nstill: old content\n')
    expect(onDisk()).toBe('old content')
  })

  it('takes a save of a file too large to hold twice, and no second name of it', async () => {
    BESIDE_LIMITS.keep = 2
    const result = await run(registerPickedFile(fileHandle(disk), 'notes.txt'), 'link')
    expect(result.stdout).toContain('link: EPERM\nlink again: EPERM\nwrite: ok\nrename over: ok\n')
    expect(onDisk()).toBe('saved link')
  })

  it('shows one program of the page what another made beside the file, and empties the folder with the last', async () => {
    const path = registerPickedFile(fileHandle(disk), 'notes.txt')
    const channel = createPickedChannel((call) => { first.receive(structuredClone(call)) })
    const first = createPickedServer((reply) => { channel.receive(structuredClone(reply)) })
    servers.push(first)
    const own = { fs: channel.fs({} as never) }
    await (await own.fs.open(path.slice(1), 'r')).close()
    await run(path, 'leave')
    expect([...await own.fs.readdir(path.slice(1, path.lastIndexOf('/')))].sort()).toEqual(['notes.txt', 'notes.txt.left'])
    first.dispose()
    const after = await run(path, 'inplace')
    expect(after.stdout).toContain('list: notes.txt\n')
  })

  it('saves nothing of a file a program was ended half through writing', async () => {
    const path = registerPickedFile(fileHandle(disk), 'notes.txt').slice(1)
    const channel = createPickedChannel((call) => { server.receive(structuredClone(call)) })
    const server = createPickedServer((reply) => { channel.receive(structuredClone(reply)) })
    const fs = channel.fs({} as never)
    await fs.rename(path, `${path}~`)
    const half = await fs.open(path, 'wx')
    await half.write({ position: 0, data: new TextEncoder().encode('half') })
    server.dispose()
    expect(onDisk()).toBe('old')
  })

  it('saves both of two programs at once', async () => {
    const path = registerPickedFile(fileHandle(disk), 'notes.txt')
    const results = await Promise.all([run(path, 'hidden'), run(path, 'hidden')])
    for (const result of results) expect(result.stdout).toContain('rename over: ok\nsync folder: ok\nnow: saved hidden\n')
    expect(onDisk()).toBe('saved hidden')
  })

  it('reaches nothing else of the disk', async () => {
    writeFileSync(join(folder, 'secret'), 'secret')
    const path = registerPickedFile(fileHandle(disk), 'notes.txt')
    const result = await run(path.replace(/notes\.txt$/, 'secret'), 'inplace')
    expect(result.stdout).toContain('open: ENOENT\n')
    expect(result.stdout).toContain('list: notes.txt\n')
  })
})
