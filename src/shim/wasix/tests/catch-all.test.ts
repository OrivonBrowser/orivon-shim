// Which programs act on an exception they do not know: those a dropped context must not throw one through.
import { describe, expect, it } from 'vitest'
import { catchesAll } from '../catch-all.js'
import { readModuleInfo } from '../module-info.js'

/** A program with contexts and one function, `() -> ()` with an exnref local. */
function program (code: readonly number[], imported = 'context_create'): Uint8Array {
  const section = (id: number, body: readonly number[]): number[] => [id, body.length, ...body]
  const name = [...new TextEncoder().encode(imported)]
  const body = [1, 1, 0x69, ...code, 0x0b]
  return new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, ...section(1, [1, 0x60, 0, 0]), ...section(2, [1, 1, 119, name.length, ...name, 0, 0]), ...section(3, [1, 0]), ...section(10, [1, body.length, ...body])])
}
const acts = (code: readonly number[], imported?: string): boolean => { const bytes = program(code, imported); return catchesAll(bytes, readModuleInfo(bytes)) }
/** block (result exnref) try_table (catch_all_ref 0) call 0 end unreachable end */
const taken = [0x02, 0x69, 0x1f, 0x40, 1, 3, 0, 0x10, 0, 0x0b, 0x00, 0x0b]

describe('a catch_all of a program with contexts', () => {
  it.each([
    ['nothing caught', [0x10, 0], false],
    ['one tag caught', [0x02, 0x40, 0x1f, 0x40, 1, 0, 0, 0, 0x10, 0, 0x0b, 0x0b], false],
    ['thrown on at once', [...taken, 0x0a], false],
    ['thrown on by way of a local', [...taken, 0x21, 0, 0x20, 0, 0x0a], false],
    ['a call before it is thrown on', [...taken, 0x21, 0, 0x10, 0, 0x20, 0, 0x0a], true],
    ['swallowed', [0x02, 0x40, 0x1f, 0x40, 1, 2, 0, 0x10, 0, 0x0b, 0x0b], true],
    ['tried again', [0x03, 0x40, 0x1f, 0x40, 1, 2, 0, 0x10, 0, 0x0b, 0x0b], true],
    ['the older form, thrown on', [0x06, 0x40, 0x10, 0, 0x19, 0x09, 0, 0x0b], false],
    ['the older form, swallowed', [0x06, 0x40, 0x10, 0, 0x19, 0x0b], true]
  ])('%s', (_, code, answer) => { expect(acts(code)).toBe(answer) })

  it('is supposed of a program without contexts', () => { expect(acts([0x10, 0], 'fd_read')).toBe(true) })
})
