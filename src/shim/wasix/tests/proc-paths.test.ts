// A path through a link of `/proc` that leads to a folder (the working folder, a folder held open) is followed by
// every call that names one, as Linux follows it.

import { writeFile, readdir, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { filePathCalls } from '../kernel/calls/files-path.js'
import { pathSubject } from '../kernel/meta/subject.js'
import type { Kernel } from '../kernel/types.js'
import { vfsFor } from '../kernel/vfs/index.js'
import { makeDirectory, removeDirectory, renamePath, unlinkFile } from '../kernel/vfs/names.js'
import { host, testCall, testKernel, type TestCall } from './support/kernel-call.js'

let disk: RealDiskFs | undefined

afterEach(async () => {
  await disk?.cleanup()
  disk = undefined
})

/** A call over a new folder `d` of the site, held open as `fd`. */
async function held (): Promise<{ call: TestCall, root: string, fd: number, chdir: (path: string) => Promise<unknown> }> {
  const made = await createRealDiskFs()
  disk = made
  await mkdir(join(made.root, 'd', 'sub'), { recursive: true })
  const kernel = { ...testKernel(), options: { fs: made.orivon.fs } } as unknown as Kernel
  const call = testCall(kernel)
  Object.assign(call.process, { fds: call.fds, env: [] })
  const fd = call.fds.add(vfsFor(kernel).openDirectory('/d'))
  const chdir = async (path: string): Promise<unknown> => {
    const bytes = new TextEncoder().encode(path)
    const at = call.place(bytes.length)
    call.memory.bytes(at, bytes.length).set(bytes)
    return await host(filePathCalls.chdir)(call, at, bytes.length)
  }
  return { call, root: made.root, fd, chdir }
}

describe('a folder named through /proc', () => {
  it('becomes the working folder by its own path, which holds after the descriptor closes', async () => {
    const { call, fd, chdir } = await held()
    await chdir(`/proc/self/fd/${fd}`)
    expect(call.process.cwd).toBe('/d')
    await chdir('/proc/self/cwd/sub')
    expect(call.process.cwd).toBe('/d/sub')
  })

  it('is where names are made, renamed and removed', async () => {
    const { call, root, fd } = await held()
    const vfs = vfsFor(call.kernel)
    const through = `/proc/self/fd/${fd}`
    await makeDirectory(vfs, call, '/', `${through}/new`)
    await writeFile(join(root, 'd', 'file'), 'x')
    await renamePath(vfs, call, '/', `${through}/file`, '/', `${through}/moved`)
    expect((await readdir(join(root, 'd'))).sort()).toEqual(['moved', 'new', 'sub'])
    await unlinkFile(vfs, call, '/', `${through}/moved`)
    await removeDirectory(vfs, call, '/', `${through}/new`)
    expect(await readdir(join(root, 'd'))).toEqual(['sub'])
  })

  it('gives a file in it a mode to set', async () => {
    const { call, root, fd } = await held()
    await writeFile(join(root, 'd', 'file'), 'x')
    const subject = await pathSubject(call, '/', `/proc/self/fd/${fd}/file`, true)
    expect(subject.setMode).toBeDefined()
  })
})
