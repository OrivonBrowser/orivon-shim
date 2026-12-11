// A hidden frame's script and the page's Node modules, in two realms. This realm stands for the tab: the modules are
// the ones a page bundle gets (`vitest.config.ts`), evaluated here, and they make and test their values with this
// realm's classes. A bare realm (`support/two-realms.ts`) stands for the frame: its script gets every module from
// the tab, as a frame's `require` answers it, and `first` keeps the classes the realm began with, which is what a
// frame's own platform goes on making its values from.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BYTE_CLASSES, ERROR_CLASSES, joinTabRealm } from '../frame-realm.js'
import type { RealmGlobal } from '../seams.js'
import type { Orivon } from '../../contracts/capability-api.js'
import { loadBuiltin } from '../../shim/polyfills/cjs-builtins.js'
import { bareRealm, type TestRealm } from './support/two-realms.js'

type WithOrivon = typeof globalThis & { orivon?: Orivon }

/** The files the tab's `orivon.fs` holds: what `fs` of the tab wrote, by its path under the app's folder. */
const files = new Map<string, Uint8Array>()

/** The tab's realm as a frame reads it: this realm's classes, and Node's globals with the `Buffer` the modules use. */
function tabGlobal (): RealmGlobal {
  const here = globalThis as unknown as Record<string, unknown>
  const classes = Object.fromEntries([...BYTE_CLASSES, ...ERROR_CLASSES].map((name) => [name, here[name]]))
  return { ...classes, Buffer: (loadBuiltin('buffer') as { Buffer: unknown }).Buffer, process: here.process, setImmediate, clearImmediate, global: here } as unknown as RealmGlobal
}

function frameRealm (join: boolean): TestRealm {
  const frame = bareRealm()
  frame.run(`globalThis.first = { ${[...BYTE_CLASSES, ...ERROR_CLASSES].join(', ')} }`)
  Object.assign(frame.global, { require: (name: string) => loadBuiltin(name), setTimeout })
  if (join) joinTabRealm(frame.global, tabGlobal())
  else frame.global.Buffer = tabGlobal().Buffer
  return frame
}

/** Runs `body`, the body of an async function, as a script of `frame`. */
const run = async (frame: TestRealm, body: string): Promise<unknown> => await (frame.run(`(async () => { ${body} })()`) as Promise<unknown>)

/** A stream of the tab's that the frame's script writes `chunk` to: what came out of it, or the code of the error it emitted. */
const WRITTEN = (chunk: string): string => `
  const { PassThrough } = require('stream')
  const stream = new PassThrough()
  return await new Promise((resolve) => {
    stream.once('error', (error) => { resolve('error ' + error.code) })
    stream.once('data', (data) => { resolve('data ' + data.length) })
    stream.write(${chunk})
  })`

beforeEach(() => {
  files.clear()
  ;(globalThis as WithOrivon).orivon = {
    fs: {
      readFile: async (path: string) => {
        const data = files.get(path)
        if (data === undefined) throw Object.assign(new Error('no such file'), { name: 'OrivonError', code: 'notFound', platformCode: 'ENOENT' })
        return data
      },
      writeFile: async (path: string, data: Uint8Array) => { files.set(path, data) },
      mkdir: async () => {},
      stat: async () => { throw Object.assign(new Error('no such file'), { name: 'OrivonError', code: 'notFound' }) }
    }
  } as unknown as Orivon
})

afterEach(() => {
  delete (globalThis as WithOrivon).orivon
})

describe('a frame left as the browser made it, over the tab\'s modules', () => {
  it('finds the bytes a module makes no instance of its Uint8Array, and a stream of the tab refuses the bytes it makes', async () => {
    const frame = frameRealm(false)
    expect(await run(frame, "return require('crypto').randomBytes(20) instanceof Uint8Array")).toBe(false)
    expect(await run(frame, "return Buffer.from('e') instanceof Uint8Array")).toBe(false)
    expect(await run(frame, WRITTEN('new Uint8Array(3)'))).toBe('error ERR_INVALID_ARG_TYPE')
    expect(await run(frame, "try { require('path').join(1) } catch (error) { return error instanceof TypeError }")).toBe(false)
  })
})

describe('a frame that has joined the tab\'s realm, over the tab\'s modules', () => {
  it('finds the bytes each module makes instances of its Uint8Array', async () => {
    const frame = frameRealm(true)
    files.set('a.bin', Uint8Array.of(1, 2, 3))
    const made: Record<string, string> = {
      'crypto.randomBytes': "require('crypto').randomBytes(20)",
      'Buffer.from': "Buffer.from('e')",
      'Buffer.alloc().buffer': 'new Uint8Array(Buffer.alloc(4).buffer)',
      'fs.promises.readFile': "await require('fs').promises.readFile('/orivon/app/a.bin')",
      'zlib.deflateSync': "require('zlib').deflateSync(Buffer.from('aaaa'))",
      'a hash digest': "require('crypto').createHash('sha1').update('a').digest()",
      'a chunk of a stream': "await new Promise((resolve) => { const stream = new (require('stream').PassThrough)(); stream.once('data', resolve); stream.write('abc') })"
    }
    for (const [what, source] of Object.entries(made)) expect([what, await run(frame, `return (${source}) instanceof Uint8Array`)]).toEqual([what, true])
    expect(await run(frame, 'return Buffer.alloc(4).buffer instanceof ArrayBuffer')).toBe(true)
  })

  it('hands a module the bytes its script made, and the bytes its platform made', async () => {
    const frame = frameRealm(true)
    for (const bytes of ['new Uint8Array([1, 2, 3])', 'new first.Uint8Array([1, 2, 3])']) {
      expect([bytes, await run(frame, `return Buffer.concat([${bytes}, Buffer.from('a')]).length`)]).toEqual([bytes, 4])
      expect([bytes, await run(frame, WRITTEN(bytes))]).toEqual([bytes, 'data 3'])
      expect([bytes, await run(frame, `return require('crypto').createHash('sha256').update(${bytes}).digest('hex')`)]).toEqual([bytes, '039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81'])
      await run(frame, `await require('fs').promises.writeFile('/orivon/app/made.bin', ${bytes})`)
      // The file reaches `orivon` as bytes of the tab's realm.
      expect([bytes, files.get('made.bin') instanceof Uint8Array, Array.from(files.get('made.bin') ?? [])]).toEqual([bytes, true, [1, 2, 3]])
      files.clear()
    }
  })

  it('finds an error a module throws an Error, and a module finds the frame\'s own one', async () => {
    const frame = frameRealm(true)
    expect(await run(frame, "try { await require('fs').promises.readFile('/orivon/app/none') } catch (error) { return [error instanceof Error, error.code].join() }")).toBe('true,ENOENT')
    expect(await run(frame, "try { require('path').join(1) } catch (error) { return [error instanceof TypeError, error instanceof Error].join() }")).toBe('true,true')
    expect(await run(frame, "try { require('assert').throws(() => require('path').join(1), TypeError); return 'passes' } catch (error) { return 'fails' }")).toBe('passes')
    // An emitter of the tab's throws the frame's own error as it is, and the engine's.
    const thrownAsGiven = (make: string): string => `const mine = ${make}; try { new (require('events'))().emit('error', mine) } catch (error) { return error === mine }`
    expect(await run(frame, thrownAsGiven("new Error('mine')"))).toBe(true)
    expect(await run(frame, thrownAsGiven('(() => { try { null.missing } catch (error) { return error } })()'))).toBe(true)
  })

  it('finds an array or a plain object a module returns its realm\'s own', async () => {
    const frame = frameRealm(true)
    expect(await run(frame, "const list = require('os').cpus(); return [Array.isArray(list), list instanceof Array].join()")).toBe('true,false')
    expect(await run(frame, "const parsed = require('path').parse('/a/b.c'); return [parsed.base, parsed instanceof Object].join()")).toBe('b.c,false')
  })
})
