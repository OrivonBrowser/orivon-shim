// `fs.promises` as a whole, and its `readFile`, `appendFile` and `mkdtempDisposable`, each case run on the shim over a
// real folder and on Node 24.11.1.

import nodeFs from 'node:fs'
import nodeFsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR, type GlobalsTarget } from '../../globals.js'
import { loadShim, unloadShim } from './support/shim-on-disk.js'

const made: string[] = []
afterEach(async () => {
  vi.unstubAllGlobals()
  await unloadShim()
  for (const folder of made.splice(0)) await nodeFsPromises.rm(folder, { recursive: true, force: true })
})

/* eslint-disable @typescript-eslint/no-explicit-any */
type Promises = any

/** What a call answered, bytes as hex, and an error without the folder its path is under. */
async function answer (run: () => unknown): Promise<unknown> {
  try {
    const value = await run()
    return ['ok', value instanceof Uint8Array ? Buffer.from(value).toString('hex') : value]
  } catch (error) {
    const { name, code, syscall, message } = error as NodeJS.ErrnoException
    return [name, code, syscall, message.replace(/ '.*'$/, '')]
  }
}

async function readsAndAppends (p: Promises, at: (name: string) => string): Promise<unknown[]> {
  const seen: unknown[] = []
  const fresh = async (): Promise<void> => { await p.writeFile(at('a'), 'h\u00e9llo') }
  const options = [undefined, null, 'utf8', 'buffer', { encoding: 'hex' }, { flag: 'r+' }, { flag: '' }, { flag: 'w' }, { flag: 'qq' }, 'zz', 5, { signal: AbortSignal.abort() }, { signal: 1 }, { mode: 0o600 }]
  for (const option of options) {
    await fresh()
    seen.push(await answer(async () => await p.readFile(at('a'), option)))
  }
  seen.push(await answer(async () => await p.readFile(at('missing'))))
  await fresh()
  const handle = await p.open(at('a'), 'r+')
  seen.push(await answer(async () => await p.readFile(handle, 'utf8')), await answer(async () => await p.appendFile(handle, 'Z')))
  await handle.close()
  seen.push(await answer(async () => await p.readFile(handle)), await answer(async () => await p.appendFile(handle, 'y')), await answer(async () => await p.readFile(at('a'), 'utf8')))

  async function * pieces (): AsyncGenerator<string> { yield 'c'; yield 'd' }
  const appends: Array<[unknown, unknown?]> = [
    ['x'], [Buffer.from('b')], ['41', 'hex'], ['q', { mode: 0o600, flush: true }], ['W', { flag: 'w' }], ['W', { flag: 'wx' }], ['W', { flag: 'r' }],
    ['x', { flush: 'y' }], [5], [undefined], [['a', 'b']], [['a', 'b'], { flag: 'w' }], [pieces(), undefined], [['a', 5]], ['x', { signal: AbortSignal.abort() }], ['x', 'zz'], [['x'], { mode: 'zz' }]
  ]
  for (const [data, option] of appends) {
    await p.writeFile(at('b'), 'B')
    seen.push(await answer(async () => await p.appendFile(at('b'), data, option)), await answer(async () => await p.readFile(at('b'), 'utf8')))
  }
  seen.push(await answer(async () => await p.appendFile(at('new'), ['n'])), await answer(async () => await p.readFile(at('new'), 'utf8')))
  seen.push(await answer(async () => await p.appendFile(at('no/dir'), 'n')))
  return seen
}

async function disposables (p: Promises, at: (name: string) => string): Promise<unknown[]> {
  const folder = await p.mkdtempDisposable(at('t-'))
  const seen: unknown[] = [
    Object.keys(folder), Object.getOwnPropertySymbols(folder).map(String), Object.getPrototypeOf(folder),
    folder.remove.name, folder.remove.length, folder[Symbol.asyncDispose].name, folder.path.slice(at('').length).length
  ]
  await p.writeFile(`${folder.path}/f`, 'x')
  seen.push(await answer(async () => await folder.remove()), await answer(async () => await folder.remove()), await answer(async () => await folder[Symbol.asyncDispose]()))
  seen.push(await answer(async () => { await p.stat(folder.path) }))
  for (const [prefix, option] of [[at('no/t-')], [5], [at('t-'), 'buffer'], [at('t-'), 'zz'], [at('t-'), 5]]) {
    seen.push(await answer(async () => { await p.mkdtempDisposable(prefix, option) }))
  }
  return seen
}

async function beside (measure: (p: Promises, at: (name: string) => string) => Promise<unknown[]>): Promise<void> {
  const { fs } = await loadShim('worker')
  const root = nodeFs.mkdtempSync(join(tmpdir(), 'orivon-beside-'))
  made.push(root)
  expect(await measure(fs.promises, (name) => name)).toEqual(await measure(nodeFsPromises, (name) => `${root}/${name}`))
}

// Many calls on a real folder, which a loaded machine runs past the default 5 s.
describe('fs.promises', { timeout: 60000 }, () => {
  it('is the fs/promises module, with every member Node\'s has', async () => {
    const { fs } = await loadShim('worker')
    expect(fs.promises).toBe((await import('../promises.js')).default)
    expect(Object.keys(fs.promises).sort()).toEqual(Object.keys(nodeFsPromises).filter((name) => name !== 'default').sort())
    for (const name of Object.keys(fs.promises)) expect(typeof (fs.promises as unknown as Record<string, unknown>)[name], name).toBe(typeof (nodeFsPromises as unknown as Record<string, unknown>)[name])
  })

  it('readFile and appendFile answer and fail as Node\'s do', async () => {
    await beside(readsAndAppends)
  })

  it('mkdtempDisposable makes and removes a folder as Node\'s does', async () => {
    await beside(disposables)
  })

  it('mkdtempDisposable removes the folder it made after the program has changed directory, as Node\'s does', async () => {
    const { fs, disk } = await loadShim('worker')
    const target: Record<string, unknown> = {}
    installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target as unknown as GlobalsTarget)
    vi.stubGlobal('process', target.process)
    await fs.promises.mkdir('elsewhere')
    const folder = await fs.promises.mkdtempDisposable('t-')
    const sync = fs.mkdtempDisposableSync('s-')
    process.chdir('elsewhere')
    await folder.remove()
    sync.remove()
    expect([await disk.existsOnDisk(folder.path), await disk.existsOnDisk(sync.path)]).toEqual([false, false])
  })
})
