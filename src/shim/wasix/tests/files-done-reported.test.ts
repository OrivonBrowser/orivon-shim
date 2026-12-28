// A call that was made is never answered as failed because something after it was refused: what failed calls are asked
// again, and a removal asked twice says the file was never there.

import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { encodeRecord } from '../../fs/link-store.js'
import { recordNameFor } from '../../fs/store-keys.js'
import { site, type Before, type Site } from './support/two-kernels.js'

let here: Site

afterEach(async () => { await here.end() })

const RECORDS = '.orivon-shim-links'

/** A site whose files have a mode kept, and a store that keeps refusing to hand over the one of `d/t2`. */
async function refused (): Promise<{ before: Before }> {
  here = await site()
  await mkdir(join(here.disk.root, RECORDS))
  for (const key of ['d/t1', 'd/t2']) await writeFile(join(here.disk.root, RECORDS, recordNameFor(key)), encodeRecord(key, { mode: 0o600 }))
  const before: Before = (call) => {
    if (call === `readFile ${RECORDS}/${recordNameFor('d/t2')}`) throw Object.assign(new Error('too many calls'), { name: 'OrivonError', code: 'limit' })
  }
  return { before }
}

const names = async (): Promise<string[]> => (await readdir(join(here.disk.root, 'd'))).sort()

describe('a change of the site\'s files whose records cannot all be read', () => {
  it('unlink answers that it removed the file', { timeout: 30_000 }, async () => {
    const { before } = await refused()
    const vfs = await here.family(before)
    await here.of(vfs).unlinkFile(vfs, undefined, '/', 'd/t1')
    expect(await names()).toEqual(['t2'])
  })

  it('rename answers that it moved the file', { timeout: 30_000 }, async () => {
    const { before } = await refused()
    const vfs = await here.family(before)
    await here.of(vfs).renamePath(vfs, undefined, '/', 'd/t1', '/', 'd/moved')
    expect(await names()).toEqual(['moved', 't2'])
  })

  it('link answers that it made the name', { timeout: 30_000 }, async () => {
    const { before } = await refused()
    const vfs = await here.family(before)
    await here.of(vfs).makeHardLink(vfs, undefined, '/', 'd/t1', false, '/', 'd/second')
    expect(await names()).toEqual(['second', 't1', 't2'])
  })
})
