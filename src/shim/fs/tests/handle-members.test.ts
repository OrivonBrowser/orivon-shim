// The members `FileHandle` gained beside `read` and `write`: `readv`, `utimes`, `chown` and `getAsyncId`, and what a
// closed handle does with every member. Each case runs on the handle Node's `fs/promises.open` gives and on the shim's,
// over a file with the same content, and the two have to agree: the answer, the bytes in the views, where the cursor
// stands, and the code, syscall and words of each error.

import { describe, expect, it } from 'vitest'
import { filled, onBothSides, settle, textOf, type Side } from './support/both-sides.js'

const FILES = { 'r.txt': '0123456789' }
type Handle = Awaited<ReturnType<Side['promises']['open']>>
type Case = [string, (handle: Handle) => Promise<unknown>]

async function agree (cases: readonly Case[], flags = 'r+'): Promise<void> {
  for (const [name, run] of cases) {
    const { node, shim } = await onBothSides(FILES, async (side) => {
      const handle = await side.promises.open(side.path('r.txt'), flags)
      try {
        return await settle(async () => await run(handle))
      } finally {
        await handle.close()
      }
    })
    expect(shim, name).toEqual(node)
  }
}

describe('FileHandle#readv', () => {
  it('reads the views in order from a position, as Node does', async () => {
    await agree([
      ['two views at a position', async (h) => { const a = filled(3, 46); const b = filled(4, 46); const r = await h.readv([a, b], 0); return [r.bytesRead, textOf(a), textOf(b), r.buffers[0] === a, r.buffers.length] }],
      ['views as long as the file', async (h) => { const a = filled(4, 46); const b = filled(6, 46); return [(await h.readv([a, b], 0)).bytesRead, textOf(a), textOf(b)] }],
      ['a short read leaves the rest of the views as they were', async (h) => { const a = filled(4, 120); const b = filled(4, 121); return [(await h.readv([a, b], 8)).bytesRead, textOf(a), textOf(b)] }],
      ['a read past the end', async (h) => { const a = filled(3, 122); return [(await h.readv([a], 100)).bytesRead, textOf(a)] }],
      ['the cursor with no position, moving as it reads', async (h) => { const a = filled(2, 46); const b = filled(2, 46); return [(await h.readv([a])).bytesRead, (await h.readv([b], null as never)).bytesRead, textOf(a), textOf(b)] }],
      ['an explicit position leaves the cursor where it was', async (h) => { const a = filled(2, 46); const b = filled(2, 46); const c = filled(2, 46); return [(await h.readv([a])).bytesRead, (await h.readv([b], 6)).bytesRead, (await h.readv([c])).bytesRead, textOf(a), textOf(b), textOf(c)] }],
      ['a typed array of two bytes an element', async (h) => { const v = new Uint16Array(2); return [(await h.readv([v], 0)).bytesRead, [...v]] }],
      ['a DataView', async (h) => { const v = new DataView(new ArrayBuffer(3)); return [(await h.readv([v], 0)).bytesRead, v.getUint8(0)] }],
      ['an empty list', async (h) => await h.readv([], 0)],
      ['a view with no bytes', async (h) => (await h.readv([filled(0, 0)], 0)).bytesRead]
    ])
  })

  it('reads at the cursor for a position that is not a number Node reads, and at the position for one it does', async () => {
    const odd: Array<[string, unknown]> = [['a fraction', 1.5], ['a string', '4'], ['a bigint', 4n], ['negative', -1], ['NaN', Number.NaN], ['beyond the safe integers', 2 ** 60], ['zero', 0]]
    await agree(odd.map(([name, position]): Case => [name, async (h) => {
      const a = filled(2, 46)
      const b = filled(2, 46)
      return [(await h.readv([a])).bytesRead, (await h.readv([b], position as number)).bytesRead, textOf(a), textOf(b)]
    }]))
  })

  it('refuses what is not a list of views, in Node\'s words', async () => {
    const wrong = (h: Handle, buffers: unknown): Promise<unknown> => (h.readv as unknown as (b: unknown) => Promise<unknown>)(buffers)
    await agree([
      ['nothing', async (h) => await wrong(h, undefined)],
      ['a buffer', async (h) => await wrong(h, filled(2, 1))],
      ['a list with a string', async (h) => await wrong(h, [filled(2, 1), 'x'])],
      ['a string', async (h) => await wrong(h, 'abc')]
    ])
  })
})

describe('FileHandle#utimes and #chown', () => {
  it('utimes keeps the times for the file and reads its arguments as Node does', async () => {
    await agree([
      ['numbers, read back by stat', async (h) => { await h.utimes(1000, 2000); const s = await h.stat(); return [s.atimeMs, s.mtimeMs] }],
      ['a Date and a numeric string', async (h) => { await h.utimes(new Date(5000), '7'); const s = await h.stat(); return [s.atimeMs, s.mtimeMs] }],
      ['no answer', async (h) => await h.utimes(1, 2)],
      ['an atime that is no time', async (h) => await h.utimes({} as unknown as number, 1)],
      ['an mtime that is no time', async (h) => await h.utimes(1, 'x' as unknown as number)],
      ['no arguments', async (h) => await (h.utimes as unknown as () => Promise<void>)()],
      ['NaN', async (h) => await h.utimes(Number.NaN, 1)],
      ['Infinity', async (h) => await h.utimes(Number.POSITIVE_INFINITY, 1)]
    ])
  })

  it('chown checks the ids as Node does and sets nothing', async () => {
    const chown = (h: Handle, uid: unknown, gid: unknown): Promise<void> => (h.chown as unknown as (u: unknown, g: unknown) => Promise<void>)(uid, gid)
    await agree([
      ['the ids of the process', async (h) => await chown(h, process.getuid?.() ?? 0, process.getgid?.() ?? 0)],
      ['-1 and -1', async (h) => await chown(h, -1, -1)],
      ['the largest ids', async (h) => await chown(h, 4294967295, 4294967295)],
      ['a uid that is a string', async (h) => await chown(h, 'a', 1)],
      ['a gid that is a fraction', async (h) => await chown(h, 1, 1.5)],
      ['no arguments', async (h) => await chown(h, undefined, undefined)],
      ['a uid past the range', async (h) => await chown(h, 2 ** 32, 1)],
      ['a uid below the range', async (h) => await chown(h, -2, 1)]
    ])
  })
})

describe('FileHandle#getAsyncId', () => {
  it('is an integer of its own for each handle, and the same after the close', async () => {
    const { node, shim } = await onBothSides(FILES, async (side) => {
      const first = await side.promises.open(side.path('r.txt'))
      const second = await side.promises.open(side.path('r.txt'))
      const before = first.getAsyncId()
      await first.close()
      const answer = [typeof before, Number.isInteger(before), before > 0, before !== second.getAsyncId(), first.getAsyncId() === before]
      await second.close()
      return answer
    })
    expect(shim).toEqual(node)
    expect(node).toEqual(['number', true, true, true, true])
  })
})
