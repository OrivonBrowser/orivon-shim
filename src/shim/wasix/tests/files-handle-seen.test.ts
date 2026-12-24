// What an open file answers of itself is not remembered of its path for longer than the path can be trusted to be that
// file: another program, or the page, may have given the name to another since.

import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { announce, madeElsewhere } from '../../fs/notices.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { remembered, type Remembered } from '../kernel/vfs/remember.js'
import { LIFE_MS } from '../kernel/vfs/seen.js'

let disk: RealDiskFs | undefined
let held: Remembered | undefined

afterEach(async () => {
  held?.release()
  held = undefined
  await disk?.cleanup()
  disk = undefined
})

async function start (): Promise<{ fs: Remembered, root: string }> {
  disk = await createRealDiskFs()
  held = remembered(disk.orivon.fs)
  await mkdir(join(disk.root, 'd'))
  await writeFile(join(disk.root, 'd/f'), 'one')
  await writeFile(join(disk.root, 'd/longer'), 'thirteen here')
  return { fs: held, root: disk.root }
}

/** Windows gives an open file's name to no other file, whoever asks, so there what these say cannot come about. */
const onWindows = process.platform === 'win32'

const wait = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }

describe('a file that is open while its name is given to another', () => {
  it.skipIf(onWindows)('does not keep the path answering for the old file', async () => {
    const { fs, root } = await start()
    const handle = await fs.open('d/f', 'r')
    expect((await handle.stat()).size).toBe(3)
    await rename(join(root, 'd/longer'), join(root, 'd/f'))
    for (let round = 0; round < 8; round++) {
      await wait(LIFE_MS / 4)
      await handle.stat()
      await fs.stat('d/f')
    }
    expect((await fs.stat('d/f')).size).toBe(13)
    await handle.close()
  })

  it('does not have a removed name refused to who makes it anew', async () => {
    const { fs, root } = await start()
    const handle = await fs.open('d/f', 'r')
    await rm(join(root, 'd/f'))
    await wait(LIFE_MS + 100)
    await handle.stat()
    await (await fs.open('d/f', 'wx')).close()
    await handle.close()
  })

  it.skipIf(onWindows)('is cut from the path when a notice names it, even one that is then written', async () => {
    const { fs, root } = await start()
    const handle = await fs.open('d/f', 'r+')
    await rename(join(root, 'd/longer'), join(root, 'd/f'))
    announce('d/f', 'rename')
    await wait(0)
    await handle.write({ position: 0, data: new TextEncoder().encode('x') })
    await handle.close()
    expect((await fs.stat('d/f')).size).toBe(13)
  })

  it('has its name forgotten after a change made around this memory, so that close makes nothing of it', async () => {
    const { fs, root } = await start()
    const handle = await fs.open('d/t', 'w')
    await handle.write({ position: 0, data: new TextEncoder().encode('abc') })
    // As the page does for a kernel: renamed past this memory, and said only so.
    await rename(join(root, 'd/t'), join(root, 'd/g'))
    madeElsewhere()
    await handle.write({ position: 3, data: new TextEncoder().encode('def') })
    await handle.close()
    await expect(fs.stat('d/t')).rejects.toMatchObject({ code: 'notFound' })
  })
})
