// The index of an app's packed files: what the parser takes, and each malformed case it refuses by name.

import { describe, expect, it } from 'vitest'
import { FILES_PART_BYTES, parseFilesIndex, type FilesIndex, type FilesIndexReason } from '../boot-contract.js'
import { packFiles } from './support/packed-files.js'

/** Sixteen bytes in two parts: the second file begins in the first part and ends in the second. */
const INDEX: FilesIndex = {
  schema: 1,
  stamp: 'a1b2',
  parts: [{ url: 'orivon-electron/files-0.bin', size: 10 }, { url: 'orivon-electron/files-1.bin', size: 6 }],
  files: [
    { path: 'package.json', size: 4, hash: 'aa', part: 0, offset: 0 },
    { path: 'static/sound/done.wav', size: 9, hash: 'bb', part: 0, offset: 4 },
    { path: 'static/empty.txt', size: 0, hash: 'e3', part: 1, offset: 3 },
    { path: 'static/poster.jpg', size: 3, hash: 'cc', part: 1, offset: 3 }
  ]
}

type Loose = Record<string, unknown>

/** The index with one change made to a copy of it, as text. */
function changed (change: (index: { parts: Loose[], files: Loose[] } & Loose) => void): string {
  const copy = structuredClone(INDEX) as unknown as { parts: Loose[], files: Loose[] } & Loose
  change(copy)
  return JSON.stringify(copy)
}

function refusal (text: string): { name?: string, reason?: FilesIndexReason, message?: string } {
  try { parseFilesIndex(text) } catch (error) { return error as Record<string, string> }
  throw new Error('the index was taken')
}

describe('parseFilesIndex', () => {
  it('answers the index as written, without a member it does not know', () => {
    expect(parseFilesIndex(JSON.stringify(INDEX))).toEqual(INDEX)
    const extra = changed((index) => { index.madeBy = 'a build'; index.files[0]!.mode = 0o644; index.parts[0]!.note = 'first' })
    expect(parseFilesIndex(extra)).toEqual(INDEX)
  })

  it('takes a file that ends where its part ends, an empty file at a part\'s end, and a set with no file at all', () => {
    const cut = packFiles({ 'a.bin': 'aaaa', 'b.bin': 'bbbb', 'last-and-empty': '' }, 's1', 4)
    expect(cut.index.files.map(({ part, offset }) => [part, offset])).toEqual([[0, 0], [1, 0], [1, 4]])
    expect(parseFilesIndex(JSON.stringify(cut.index))).toEqual(cut.index)
    // An empty file between two parts may name either side of the cut.
    const between = { ...cut.index, files: [cut.index.files[0], { path: 'between', size: 0, hash: 'e3', part: 0, offset: 4 }, cut.index.files[1]] }
    expect(parseFilesIndex(JSON.stringify(between)).files[1]).toMatchObject({ part: 0, offset: 4 })

    const none: FilesIndex = { schema: 1, stamp: 's0', parts: [], files: [] }
    expect(parseFilesIndex(JSON.stringify(none))).toEqual(none)
    const onlyEmpty: FilesIndex = { schema: 1, stamp: 's0', parts: [], files: [{ path: 'empty', size: 0, hash: 'e3', part: 0, offset: 0 }] }
    expect(parseFilesIndex(JSON.stringify(onlyEmpty))).toEqual(onlyEmpty)
  })

  it('takes a part of the largest size and refuses one a byte larger', () => {
    const full = (size: number): string => JSON.stringify({ schema: 1, stamp: 's', parts: [{ url: 'p.bin', size }], files: [{ path: 'big', size, hash: 'h', part: 0, offset: 0 }] })
    expect(FILES_PART_BYTES).toBe(32 * 1024 * 1024)
    expect(parseFilesIndex(full(FILES_PART_BYTES)).parts[0]?.size).toBe(FILES_PART_BYTES)
    expect(refusal(full(FILES_PART_BYTES + 1)).reason).toBe('part-size')
  })

  it.each<[FilesIndexReason, string, string, string]>([
    ['not-json', 'text that is not JSON', '{ "schema": 1,', 'is not JSON'],
    ['not-an-object', 'a list', '[]', 'is not an object'],
    ['not-an-object', 'null', 'null', 'is not an object'],
    ['schema', 'another schema', changed((index) => { index.schema = 2 }), 'has schema 2'],
    ['stamp', 'no stamp', changed((index) => { delete index.stamp }), 'has no stamp'],
    ['stamp', 'an empty stamp', changed((index) => { index.stamp = '' }), 'has no stamp'],
    ['parts', 'no parts', changed((index) => { index.parts = undefined as never }), 'has no list of parts'],
    ['part-url', 'a part with no url', changed((index) => { delete index.parts[1]!.url }), 'parts[1]'],
    ['part-url', 'a part that is a string', changed((index) => { index.parts[0] = 'files-0.bin' as unknown as Loose }), 'parts[0]'],
    ['part-size', 'an empty part', changed((index) => { index.parts[1]!.size = 0 }), "parts[1] ('orivon-electron/files-1.bin')"],
    ['part-size', 'a part whose size is text', changed((index) => { index.parts[0]!.size = '10' }), 'the size "10"'],
    ['files', 'files that are no list', changed((index) => { index.files = {} as unknown as Loose[] }), 'has no list of files'],
    ['file-path', 'a file with no path', changed((index) => { delete index.files[2]!.path }), 'files[2]'],
    ['file-path', 'an absolute path', changed((index) => { index.files[0]!.path = '/etc/passwd' }), '"/etc/passwd"'],
    ['file-path', 'a path that climbs', changed((index) => { index.files[0]!.path = 'static/../../other' }), '"static/../../other"'],
    ['file-path', 'a path with a backslash', changed((index) => { index.files[0]!.path = 'static\\a.txt' }), 'files[0]'],
    ['file-path', 'a path that ends in a slash', changed((index) => { index.files[0]!.path = 'static/' }), 'files[0]'],
    ['file-twice', 'a path listed twice', changed((index) => { index.files[3]!.path = 'package.json' }), "lists 'package.json' twice"],
    ['file-twice', 'a file that is a folder of an earlier one', changed((index) => { index.files[3]!.path = 'static/sound' }), "lists 'static/sound' as a file and as a folder"],
    ['file-twice', 'a file inside an earlier file', changed((index) => { index.files[3]!.path = 'package.json/inner' }), "lists 'package.json' as a file and as a folder"],
    ['file-size', 'a negative size', changed((index) => { index.files[1]!.size = -1 }), "'static/sound/done.wav'"],
    ['file-size', 'a size that is no whole number', changed((index) => { index.files[1]!.size = 1.5 }), 'the size 1.5'],
    ['file-hash', 'a file with no hash', changed((index) => { delete index.files[1]!.hash }), "has no hash for 'static/sound/done.wav'"],
    ['file-place', 'a file placed a byte late', changed((index) => { index.files[1]!.offset = 5 }), "places 'static/sound/done.wav' at offset 5 of part 0, and its first byte is byte 4"],
    ['file-place', 'a file placed in a part that is not listed', changed((index) => { index.files[3]!.part = 2; index.files[3]!.offset = 0 }), "places 'static/poster.jpg'"],
    ['file-place', 'a file with bytes placed at the end of a part', changed((index) => { index.files = [{ path: 'a', size: 10, hash: 'a', part: 0, offset: 0 }, { path: 'b', size: 6, hash: 'b', part: 0, offset: 10 }] }), "places 'b' at offset 10 of part 0"],
    ['file-place', 'a file with no place', changed((index) => { delete index.files[0]!.part }), "places 'package.json'"],
    ['bytes', 'parts that hold more than the files', changed((index) => { index.parts[1]!.size = 7 }), 'files of 16 bytes in all and parts of 17'],
    ['bytes', 'files with bytes and no part', changed((index) => { index.parts = []; index.files = [{ path: 'a', size: 3, hash: 'a', part: 0, offset: 0 }] }), 'files of 3 bytes in all and parts of 0']
  ])('refuses by the name %s: %s', (reason, _what, text, said) => {
    const thrown = refusal(text)
    expect([thrown.name, thrown.reason]).toEqual(['FilesIndexError', reason])
    expect(thrown.message).toContain(said)
    expect(thrown.message?.startsWith("The index of the app's packed files ")).toBe(true)
  })
})
