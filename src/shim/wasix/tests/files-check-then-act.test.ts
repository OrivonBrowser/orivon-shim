// What was looked at before a wait is asked again before it is acted on.

import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Oflags } from '../../wasi/preview1/flags.js'
import type { Call } from '../kernel/types.js'
import { Handles } from '../kernel/vfs/handles.js'
import { Nodes } from '../kernel/vfs/nodes.js'
import type { WasiFs } from '../../wasi/context.js'
import { site, type Site } from './support/two-kernels.js'

let here: Site | undefined

afterEach(async () => {
  await here?.end()
  here = undefined
})

describe('a file another made between the look and the create', () => {
  it('does not get the mode this open asked for its own new file', async () => {
    here = await site()
    let armed = true
    const vfs = await here.family(async (call) => {
      if (!armed || call !== 'open d/new wx') return
      armed = false
      await writeFile(join(here!.disk.root, 'd/new'), 'theirs')
    })
    const call = { thread: {}, process: { umask: 0o22, pid: 1, cwd: '/' } } as unknown as Call
    here.of(vfs).willCreate(call.thread, 0o600)
    await (await here.of(vfs).openPath(vfs, call, { base: '/', path: 'd/new', follow: true, oflags: Oflags.CREAT, rights: 64n, fdflags: 0 })).release()
    expect((await vfs.stat('/', 'd/new', true, undefined)).mode).not.toBe(0o600)
  })
})

describe('a handle turned to append mode by two writers at once', () => {
  it('holds one handle of the store, and gives back every other', async () => {
    const unclosed = new Set<object>()
    const fs = {
      open: async () => {
        await new Promise((resolve) => setTimeout(resolve, 5))
        const real = { stat: async () => ({ size: 0, isFile: true, isDirectory: false, mtimeMs: 0 }), close: async () => { unclosed.delete(real) } }
        unclosed.add(real)
        return real
      },
      stat: async () => ({ size: 0, isFile: true, isDirectory: false, mtimeMs: 0 })
    } as unknown as WasiFs
    const nodes = new Nodes()
    const handles = new Handles(fs, nodes)
    const handle = await handles.open('f', 'r+')
    handle.adopt(nodes.of('f'))
    await Promise.all([handle.appending(true), handle.appending(true)])
    await handle.close()
    expect(unclosed.size).toBe(0)
  })
})
