import { describe, expect, it, vi } from 'vitest'
import { ElectronShimError } from '../errors.js'
import { createShell } from '../shell.js'

/** `fs.promises.rm` of the shim's `fs`, as far as `trashItem` calls it: a recorder that deletes nothing unless told how. */
type Rm = (path: string, options: { recursive: true }) => Promise<void>

function setup (open: (url: string, target: string, features: string) => unknown = () => null, rm: Rm = async () => {}) {
  const windowOpen = vi.fn(open)
  const removed = vi.fn(rm)
  return { windowOpen, removed, shell: createShell({ open: windowOpen, fs: () => ({ rm: removed }) }) }
}

const reasonOf = async (promise: Promise<unknown>): Promise<ElectronShimError> => {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(ElectronShimError)
    return error as ElectronShimError
  }
  throw new Error('expected a rejection')
}

describe('shell.openExternal', () => {
  it('opens the URL in a new tab that cannot reach back to the app, and resolves undefined', async () => {
    const { shell, windowOpen } = setup()
    await expect(shell.openExternal('https://example.com/a?b=c')).resolves.toBeUndefined()
    expect(windowOpen).toHaveBeenCalledWith('https://example.com/a?b=c', '_blank', 'noopener,noreferrer')
  })

  it('hands a non-http scheme to the same call, so the browser\'s external-link question decides', async () => {
    const { shell, windowOpen } = setup()
    await shell.openExternal('magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567')
    expect(windowOpen).toHaveBeenCalledOnce()
  })

  it('accepts and ignores Electron\'s options', async () => {
    const { shell, windowOpen } = setup()
    await shell.openExternal('https://example.com/', { activate: false })
    expect(windowOpen).toHaveBeenCalledOnce()
  })

  it.each([undefined, null, 5, {}, ['https://example.com']])('rejects %s with invalid-usage and opens nothing', async (value) => {
    const { shell, windowOpen } = setup()
    const error = await reasonOf(shell.openExternal(value as never))
    expect(error.reason).toBe('invalid-usage')
    expect(error.api).toBe('shell.openExternal')
    expect(windowOpen).not.toHaveBeenCalled()
  })

  it.each(['', 'not a url', '/relative/path', 'example.com'])('rejects the unparseable string %j with invalid-usage', async (value) => {
    const { shell, windowOpen } = setup()
    expect((await reasonOf(shell.openExternal(value))).reason).toBe('invalid-usage')
    expect(windowOpen).not.toHaveBeenCalled()
  })

  it('rejects, never throws synchronously, when the browser refuses window.open', async () => {
    const { shell } = setup(() => { throw new DOMException('blocked', 'SecurityError') })
    let promise: Promise<unknown> | undefined
    expect(() => { promise = shell.openExternal('https://example.com/') }).not.toThrow()
    await expect(promise).rejects.toBeInstanceOf(ElectronShimError)
  })

  it('returns a promise even for a bad argument', () => {
    const { shell } = setup()
    const result = shell.openExternal(1 as never)
    expect(result).toBeInstanceOf(Promise)
    return result.catch(() => {})
  })
})

/** Node's own error for a path the call could not remove, as the shim's `fs` raises it. */
const nodeError = (code: string, text: string): Error => Object.assign(new Error(`${code}: ${text}`), { code })

describe('shell.trashItem', () => {
  it('deletes the file, or the folder with what it holds, through the fs of the site\'s own files, and resolves undefined', async () => {
    const { shell, removed } = setup()
    await expect(shell.trashItem('/orivon/app/Downloads/film.mp4')).resolves.toBeUndefined()
    await expect(shell.trashItem('/orivon/app/Downloads')).resolves.toBeUndefined()
    expect(removed.mock.calls).toEqual([
      ['/orivon/app/Downloads/film.mp4', { recursive: true }],
      ['/orivon/app/Downloads', { recursive: true }]
    ])
  })

  it('resolves only after the deletion has finished', async () => {
    let finish: () => void = () => {}
    const { shell } = setup(undefined, async () => await new Promise<void>((resolve) => { finish = resolve }))
    let settled = false
    const result = shell.trashItem('/orivon/app/a').then(() => { settled = true })
    await Promise.resolve()
    expect(settled).toBe(false)
    finish()
    await result
    expect(settled).toBe(true)
  })

  it('rejects with Electron\'s error, and the reason after it, where there is nothing to delete', async () => {
    const missing = nodeError('ENOENT', 'no such file or directory, lstat \'/orivon/app/gone\'')
    const { shell } = setup(undefined, async () => { throw missing })
    const error = await shell.trashItem('/orivon/app/gone').then(() => undefined, (rejection: unknown) => rejection) as Error
    expect(error).toBeInstanceOf(Error)
    expect(error).not.toBeInstanceOf(ElectronShimError)
    expect(error.message).toBe('Failed to move item to trash: ENOENT: no such file or directory, lstat \'/orivon/app/gone\'')
    expect(error.cause).toBe(missing)
  })

  it('rejects the same way for a path that is not one of the site\'s files', async () => {
    const outside = nodeError('EACCES', 'permission denied (outside this app\'s files, which live under /orivon/app)')
    const { shell } = setup(undefined, async () => { throw outside })
    await expect(shell.trashItem('/home/person/film.mp4')).rejects.toThrow(
      'Failed to move item to trash: EACCES: permission denied (outside this app\'s files, which live under /orivon/app)')
  })

  it('rejects, and deletes nothing, for a file or folder the person picked: it is not one of the site\'s own', async () => {
    const { shell, removed } = setup()
    await expect(shell.trashItem('/orivon/picked/0123abcd/film.mp4')).rejects.toThrow(
      'Failed to move item to trash: /orivon/picked/0123abcd/film.mp4 is a file or folder the person picked, not one of this site\'s own files')
    expect(removed).not.toHaveBeenCalled()
  })

  it('rejects, never throws, when the page has no file system to delete from', async () => {
    const shell = createShell({ open: () => null, fs: () => undefined })
    let promise: Promise<unknown> | undefined
    expect(() => { promise = shell.trashItem('/orivon/app/a') }).not.toThrow()
    await expect(promise).rejects.toThrow('Failed to move item to trash: this page has no file system of the site\'s own to delete from')
  })

  it.each([undefined, null, 5, {}, ['/orivon/app/a'], ''])('rejects the argument %j with invalid-usage and deletes nothing', async (value) => {
    const { shell, removed } = setup()
    let promise: Promise<unknown> | undefined
    expect(() => { promise = shell.trashItem(value as never) }).not.toThrow()
    const error = await reasonOf(promise!)
    expect(error.reason).toBe('invalid-usage')
    expect(error.api).toBe('shell.trashItem')
    expect(removed).not.toHaveBeenCalled()
  })

  it('reads the fs at the call, so one that arrives after the shell was made is found', async () => {
    let fs: { rm: Rm } | undefined
    const shell = createShell({ open: () => null, fs: () => fs })
    await expect(shell.trashItem('/orivon/app/a')).rejects.toThrow('no file system')
    const removed = vi.fn<Rm>(async () => {})
    fs = { rm: removed }
    await expect(shell.trashItem('/orivon/app/a')).resolves.toBeUndefined()
    expect(removed).toHaveBeenCalledOnce()
  })
})

describe('the rest of shell', () => {
  it.each(['openPath', 'showItemInFolder', 'beep'])('%s refuses by name as a desktop-shell call', (member) => {
    const { shell } = setup()
    const each = shell as unknown as Record<string, () => unknown>
    expect(() => each[member]).not.toThrow()
    try {
      each[member]!()
      expect.unreachable()
    } catch (error) {
      expect(error).toBeInstanceOf(ElectronShimError)
      expect((error as ElectronShimError).reason).toBe('desktop-shell')
      expect((error as ElectronShimError).api).toBe(`shell.${member}`)
      expect((error as ElectronShimError).message).toContain('out of scope for a Web3site by design')
    }
  })

  it('a name Electron does not have is undefined, as on Electron\'s', () => {
    const { shell } = setup()
    expect((shell as unknown as Record<string, unknown>).somethingElse).toBeUndefined()
  })

  it.each(['writeShortcutLink', 'readShortcutLink'])('%s refuses by name as unimplemented', (member) => {
    const { shell } = setup()
    const each = shell as unknown as Record<string, () => unknown>
    try {
      each[member]!()
      expect.unreachable()
    } catch (error) {
      expect((error as ElectronShimError).reason).toBe('unimplemented')
      expect((error as ElectronShimError).api).toBe(`shell.${member}`)
    }
  })
})
