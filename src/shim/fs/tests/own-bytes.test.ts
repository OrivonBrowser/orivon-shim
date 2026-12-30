// What a write hands to `orivon.fs`: the bytes it is of and no more, since a call to the browser copies the whole buffer a view lies in; and the very
// buffer it was given where that is all of it.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadShim, type Fs, unloadShim } from './support/shim-on-disk.js'

afterEach(async () => { vi.unstubAllGlobals(); await unloadShim() })

const SYNCHRONOUS = Symbol.for('orivon.synchronous')
type Members = Record<'writeFile' | 'open', (...args: unknown[]) => unknown>
interface Written { write: (options: { position: number, data: Uint8Array }) => unknown }

/** The shim's `fs`, and the bytes each write of it gave the browser, by `writeFile` or an open file's `write`, waited for or not. */
async function seen (): Promise<{ fs: Fs, given: Uint8Array[] }> {
  const { fs } = await loadShim('worker')
  const given: Uint8Array[] = []
  const { orivon } = globalThis as unknown as { orivon: { fs: Members } & Record<symbol, { fs: Members }> }
  const noted = <T extends Written>(handle: T): T => {
    const { write } = handle
    handle.write = (options) => { given.push(options.data); return write.call(handle, options) }
    return handle
  }
  for (const members of [orivon.fs, orivon[SYNCHRONOUS]!.fs]) {
    const { writeFile, open } = members
    members.writeFile = (...args) => { given.push(args[1] as Uint8Array); return writeFile(...args) }
    members.open = (...args) => { const made = open(...args); return made instanceof Promise ? made.then(noted) : noted(made as Written) }
  }
  return { fs, given }
}

const archive = Uint8Array.from({ length: 1 << 20 }, (_, n) => n * 7 + (n >> 8))
const [FROM, SIZE] = [100, 1000]
const part = archive.subarray(FROM, FROM + SIZE)

const WAYS: ReadonlyArray<readonly [string, (fs: Fs) => unknown]> = [
  ['writeFile', async (fs) => { await fs.promises.writeFile('a', part) }],
  ['writeFile of a Buffer', async (fs) => { await fs.promises.writeFile('a', Buffer.from(archive.buffer, FROM, SIZE)) }],
  ['writeFile of a DataView', async (fs) => { await fs.promises.writeFile('a', new DataView(archive.buffer, FROM, SIZE)) }],
  ['writeFile with a flag', async (fs) => { await fs.promises.writeFile('a', part, { flag: 'wx' }) }],
  ['appendFile', async (fs) => { await fs.promises.appendFile('a', part) }],
  ['an open file', async (fs) => { const file = await fs.promises.open('a', 'w'); await file.write(archive, FROM, SIZE); await file.close() }],
  ['an open file that appends', async (fs) => { const file = await fs.promises.open('a', 'a'); await file.write(archive, FROM, SIZE); await file.close() }],
  ['writev', async (fs) => { const file = await fs.promises.open('a', 'w'); await file.writev([part]); await file.close() }],
  ['a stream', async (fs) => { await new Promise((resolve, reject) => { fs.createWriteStream('a').on('error', reject).on('finish', resolve).end(part) }) }],
  ['writeFileSync', (fs) => { fs.writeFileSync('a', part) }],
  ['appendFileSync', (fs) => { fs.appendFileSync('a', part) }],
  ['writeSync', (fs) => { const fd = fs.openSync('a', 'w'); fs.writeSync(fd, archive, FROM, SIZE); fs.closeSync(fd) }]
]

// The calls of the two others go another way (../cased-fs.ts).
describe.each(['Linux x86_64', 'Win32', 'MacIntel'])('a write of a part of a buffer on %s', (platform) => {
  it.each(WAYS)('hands over that part alone: %s', async (_, way) => {
    vi.stubGlobal('navigator', { platform, locks: navigator.locks })
    const { fs, given } = await seen()
    await way(fs)
    const [bytes] = given.filter((each) => each.byteLength > 0)
    expect([bytes?.byteLength, bytes?.buffer.byteLength]).toEqual([SIZE, SIZE])
    expect(Buffer.compare(await fs.promises.readFile('a') as Uint8Array, part)).toBe(0)
  })
})

it('hands a whole buffer over as it is', async () => {
  const { fs, given } = await seen()
  const whole = archive.slice()
  await fs.promises.writeFile('a', whole)
  fs.writeFileSync('b', whole)
  const file = await fs.promises.open('c', 'w')
  await file.write(whole)
  await file.close()
  expect(given.filter(({ length }) => length > 0).map(({ buffer }) => buffer === whole.buffer)).toEqual([true, true, true])
})
