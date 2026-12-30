import { describe, expect, it, vi } from 'vitest'
import type { StoreFs } from '../../fs/link-store.js'
import { ungrantedAsEmpty } from '../ungranted-fs.js'

const refusal = (): Error => Object.assign(new Error('refused'), { name: 'OrivonError', code: 'denied' })
const refuse = async (): Promise<never> => { throw refusal() }
const store = (over: object = {}): StoreFs => ({ stat: refuse, readdir: refuse, readFile: refuse, open: refuse, mkdir: refuse, writeFile: refuse, rm: refuse, rename: refuse, ...over }) as unknown as StoreFs

describe('the files of a site with no files permission', () => {
  it('are an empty folder that nothing can be made in, told to the developer once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const fs = ungrantedAsEmpty(store())
    expect((await fs.stat('.')).isDirectory).toBe(true)
    expect(await fs.stat('.')).toMatchObject({ barred: true })
    expect(await fs.readdir('.')).toEqual([])
    for (const look of [fs.stat('a'), fs.readdir('a'), fs.readFile('a'), fs.open('a', 'r'), fs.open('a', 'r+')]) await expect(look).rejects.toMatchObject({ code: 'notFound' })
    for (const change of [fs.open('a', 'w'), fs.open('a', 'wx'), fs.mkdir('a'), fs.rename('a', 'b')]) await expect(change).rejects.toMatchObject({ code: 'denied' })
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })
  // The older browsers refuse the root itself to every site.
  it.each([['', async () => ({ size: 0, isFile: false, isDirectory: true, mtimeMs: 0 })], [', and none of its root', refuse]] as const)('keep each refusal where the site may read some%s', async (_which, root) => {
    const missing = async (): Promise<never> => { throw Object.assign(new Error('nothing there'), { name: 'OrivonError', code: 'notFound' }) }
    const fs = ungrantedAsEmpty(store({ stat: async (path: string) => await (path === '.' ? root() : path === 'a link that leads out' ? refuse() : missing()) }))
    expect(await fs.stat('.').then((stat) => (stat as { barred?: boolean }).barred, (error: { code: string }) => error.code)).toBe(root === refuse ? 'denied' : undefined)
    await expect(fs.stat('a link that leads out')).rejects.toMatchObject({ code: 'denied' })
    await expect(fs.open('a link that leads out', 'r')).rejects.toMatchObject({ code: 'denied' })
  })
})
