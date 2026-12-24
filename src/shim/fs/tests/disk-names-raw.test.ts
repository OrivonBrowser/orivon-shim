// A name the disk already holds that looks like one the shim made, but is none: the page's, or a person's. It is listed,
// opened and removed under its own name.

import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { diskNames } from '../disk-names.js'

let disk: RealDiskFs | undefined

afterEach(async () => {
  await disk?.cleanup()
  disk = undefined
})

const NAME = '\uf015.txt'

async function start (): Promise<ReturnType<typeof diskNames<RealDiskFs['orivon']['fs']>>> {
  disk = await createRealDiskFs()
  mkdirSync(join(disk.root, 'd'))
  writeFileSync(join(disk.root, 'd', NAME), 'the page\'s')
  return diskNames(disk.orivon.fs)
}

describe('a name in the range the shim moves characters to', () => {
  it('is looked at and removed under the name it is listed with', async () => {
    const fs = await start()
    const [listed] = await fs.readdir('d')
    expect(listed).toBe(NAME)
    expect((await fs.stat(`d/${listed as string}`)).size).toBe(10)
    await fs.rm(`d/${listed as string}`)
    expect(readdirSync(join(disk!.root, 'd'))).toEqual([])
  })

  it('is found by who names it without listing', async () => {
    const fs = await start()
    expect((await fs.stat(`d/${NAME}`)).size).toBe(10)
  })

  it('is still another file than the one a program makes and the shim keeps under another name', async () => {
    const fs = await start()
    await fs.writeFile('d/\uf016', new TextEncoder().encode('a program\'s'))
    expect([...await fs.readdir('d')].sort()).toEqual([NAME, '\uf016'].sort())
    expect(new TextDecoder().decode(await fs.readFile('d/\uf016'))).toBe('a program\'s')
  })
})

/** A name no other test here has met: what is seen as it is stays known. */
const OTHER = '\uf017.txt'

describe('a name seen as it is in one folder', () => {
  it('does not hide the file of that name a program made in another', async () => {
    const fs = await start()
    writeFileSync(join(disk!.root, 'd', OTHER), 'the page\'s')
    await fs.mkdir('x')
    await fs.writeFile(`x/${OTHER}`, new TextEncoder().encode('a program\'s own'))
    await fs.readdir('d')
    expect(await fs.readdir('x')).toEqual([OTHER])
    expect((await fs.stat(`x/${OTHER}`)).size).toBe(15)
    await fs.rm(`x/${OTHER}`)
    expect(readdirSync(join(disk!.root, 'x'))).toEqual([])
    expect(readdirSync(join(disk!.root, 'd')).sort()).toEqual([NAME, OTHER].sort())
  })
})
