// What is remembered of a site's files (kernel/vfs/remember.ts): a look that was just made costs no call, and a change
// from outside is never missed for longer than Linux's answer could differ.

import { mkdir, rm, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import esbuild from 'esbuild'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { announce, madeElsewhere } from '../../fs/notices.js'
import { useLinkFs } from '../../fs/link-store.js'
import { flushRecords, holdingWrites, setRecord } from '../../fs/records.js'
import { LINK_DIR } from '../../fs/store-keys.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { remembered, type Remembered } from '../kernel/vfs/remember.js'
import { heardOutside, LIFE_MS } from '../kernel/vfs/seen.js'
import { countFs, type Counted } from './support/count-fs.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { InputQueue, runProgram } from './support/run-program.js'

let disk: RealDiskFs | undefined
let held: Remembered | undefined

afterEach(async () => {
  held?.release()
  held = undefined
  await disk?.cleanup()
  disk = undefined
})

async function start (): Promise<{ fs: Remembered, calls: Counted, root: string }> {
  disk = await createRealDiskFs()
  const calls = countFs()
  held = remembered(calls.over(disk.orivon.fs))
  await held.mkdir('d')
  await writeFile(join(disk.root, 'd/a'), 'one')
  heardOutside()
  calls.reset()
  return { fs: held, calls, root: disk.root }
}

const missing = async (run: Promise<unknown>): Promise<void> => { await expect(run).rejects.toMatchObject({ code: 'notFound' }) }

describe('a look that was made', () => {
  it('is made again after a change that went around this realm\'s fs, as a link another realm or the blocking twin makes', async () => {
    const { fs, root } = await start()
    await missing(fs.stat('d/link'))
    await writeFile(join(root, 'd/link'), '')
    madeElsewhere()
    expect((await fs.stat('d/link')).size).toBe(0)
  })

  it('is not made again, nor one that a listing answers', async () => {
    const { fs, calls } = await start()
    await fs.readdir('d')
    await fs.stat('d/a')
    await fs.stat('d/a')
    await missing(fs.stat('d/no'))
    await missing(fs.open('d/no', 'r'))
    expect(calls.paths).toEqual(['readdir d', 'stat d/a'])
  })

  it('follows what the family itself does, by name and through a handle', async () => {
    const { fs, calls } = await start()
    const handle = await fs.open('d/b', 'w')
    await handle.write({ position: 0, data: new TextEncoder().encode('hello') })
    await handle.close()
    expect((await fs.stat('d/b')).size).toBe(5)
    await fs.rename('d/b', 'd/c')
    await missing(fs.stat('d/b'))
    expect((await fs.stat('d/c')).size).toBe(5)
    await fs.rm('d/c')
    await missing(fs.stat('d/c'))
    // The written file was looked at through its handle, which is free.
    expect(calls.paths).toEqual(['open d/b w', 'rename d/b d/c', 'stat d/c', 'rm d/c'])
  })

  it('keeps a file open under its new name', async () => {
    const { fs } = await start()
    const handle = await fs.open('d/a', 'r+')
    await fs.rename('d/a', 'd/z')
    await handle.write({ position: 3, data: new TextEncoder().encode('more') })
    expect((await fs.stat('d/z')).size).toBe(7)
    await handle.close()
  })
})

describe('the state of the links', () => {
  it('is read once, and again when something from outside has reached a program', async () => {
    const { fs, calls, root } = await start()
    const state = `${LINK_DIR}/lock/free`
    await mkdir(join(root, LINK_DIR, 'lock'), { recursive: true })
    await writeFile(join(root, state), '1')
    heardOutside()
    const read = async (): Promise<string> => new TextDecoder().decode(await fs.readFile(state))
    expect([await read(), await read()]).toEqual(['1', '1'])
    expect(calls.paths).toEqual([`readFile ${state}`])
    await writeFile(join(root, state), '2')
    heardOutside()
    expect(await read()).toBe('2')
  })
})

describe('a change from outside', () => {
  it('is seen at once when something from outside has reached a program', async () => {
    const { fs, root } = await start()
    expect((await fs.stat('d/a')).size).toBe(3)
    await missing(fs.stat('d/new'))
    await writeFile(join(root, 'd/a'), 'longer now')
    await writeFile(join(root, 'd/new'), 'x')
    heardOutside()
    expect((await fs.stat('d/a')).size).toBe(10)
    expect((await fs.stat('d/new')).size).toBe(1)
  })

  it('is seen at once when the page tells of it', async () => {
    const { fs, root } = await start()
    await fs.readdir('d')
    await fs.stat('d/a')
    await rm(join(root, 'd/a'))
    announce('d/a', 'rename', true)
    await new Promise((resolve) => setTimeout(resolve, 0))
    await missing(fs.stat('d/a'))
    expect(await fs.readdir('d')).toEqual([])
  })

  it('that nobody tells of is seen within the time a look is kept, and then all else is asked again', async () => {
    const { fs, root } = await start()
    await fs.stat('d/a')
    await missing(fs.stat('d/flag'))
    await writeFile(join(root, 'd/a'), 'changed')
    await writeFile(join(root, 'd/flag'), '')
    await new Promise((resolve) => setTimeout(resolve, LIFE_MS + 20))
    expect((await fs.stat('d/flag')).size).toBe(0)
    expect((await fs.stat('d/a')).size).toBe(7)
  })
})

describe('a program', () => {
  let guestSource = ''
  beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)
  const shell = new Uint8Array(gunzipSync(readFileSync(new URL('../programs/dash.wasm.gz', import.meta.url))))

  it('that was told of a change from outside sees the new size and the new file', async () => {
    disk = await createRealDiskFs()
    await writeFile(join(disk.root, 'f'), 'one')
    const stdin = new InputQueue()
    let out = ''
    const result = await runProgram(shell, {
      guestSource,
      dir: disk.root,
      path: '/bin/sh',
      stdin,
      args: ['sh', '-c', 'stat -c %s f; stat g 2>/dev/null || echo none; echo ready; read x; stat -c %s f g'],
      env: ['PATH=/bin'],
      stdout: async (data) => {
        out += new TextDecoder().decode(data)
        if (!out.endsWith('ready\n')) return
        await writeFile(join(disk!.root, 'f'), 'three')
        await writeFile(join(disk!.root, 'g'), 'xx')
        stdin.push(new TextEncoder().encode('go\n'))
      }
    })
    expect({ code: result.code, out }).toEqual({ code: 0, out: '3\nnone\nready\n5\n2\n' })
  })

  const run = async (script: string, calls: Counted): Promise<string> => {
    const result = await runProgram(shell, { guestSource, dir: disk!.root, path: '/bin/sh', over: calls.over, args: ['sh', '-c', script], env: ['PATH=/bin'] })
    expect(result.stderr).toBe('')
    return result.stdout
  }

  it('asks once about a file it has just looked at', async () => {
    disk = await createRealDiskFs()
    for (const name of ['a', 'b']) await writeFile(join(disk.root, name), name)
    const calls = countFs()
    expect(await run('stat -c %s a b a b', calls)).toBe('1\n1\n1\n1\n')
    for (const name of ['a', 'b']) expect(calls.paths.filter((each) => each === `stat ${name}`)).toHaveLength(1)
  })

  it('writes the mode and the times it gives one file once, and the next program reads them', async () => {
    disk = await createRealDiskFs()
    await writeFile(join(disk.root, 'a'), 'x')
    await run('chmod 640 a; touch -m -d @1000 a', countFs())
    const calls = countFs()
    // What is set of a file is held a moment so that it is one write. The moment does not pass here: a busy computer's
    // cp takes longer than it between its two changes, and the program's end writes what is held.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await run('cp -p a b', calls)
    } finally {
      vi.useRealTimers()
    }
    expect(calls.paths.filter((each) => each.startsWith(`writeFile ${LINK_DIR}/m`))).toHaveLength(1)
    expect(await run('stat -c "%a %Y" b', countFs())).toBe('640 1000\n')
  })
})

describe('a change to a file that is held back', () => {
  it('costs nothing where the file is gone before it was written', async () => {
    disk = await createRealDiskFs()
    const calls = countFs()
    useLinkFs(calls.over(disk.orivon.fs))
    holdingWrites(() => { setRecord('gone', { mode: 0o600 }) })
    setRecord('gone', null)
    await flushRecords()
    expect(calls.paths).toEqual([])
  })
})
