// A program's rename and removal in what the person picked are the pick's alone: the site's store of links and dates is
// about the site's own files, also where the realms of the site share it.

import { describe, expect, it, vi } from 'vitest'
import { useLinkFs, type StoreFs } from '../link-store.js'
import { isShared } from '../links.js'
import { namedFs } from '../named-fs.js'

describe('namedFs on a picked path, in a realm that shares the store', () => {
  it('hands a rename and a removal to the fs as they are', async () => {
    const fs = { rename: vi.fn(async () => {}), rm: vi.fn(async () => {}) }
    useLinkFs({} as StoreFs)
    isShared(true)
    const named = namedFs(fs as never)
    await named.rename('orivon/picked/ab/.notes.tmp', 'orivon/picked/ab/notes.txt')
    await named.rm('orivon/picked/ab/notes.txt~')
    expect(fs.rename).toHaveBeenCalledWith('orivon/picked/ab/.notes.tmp', 'orivon/picked/ab/notes.txt')
    expect(fs.rm).toHaveBeenCalledWith('orivon/picked/ab/notes.txt~', undefined)
  })
})
