import { describe, expect, it, vi } from 'vitest'
import { ElectronShimError } from '../errors.js'
import { createShell, type ShellDeps } from '../shell.js'

/** How a test's `fs` moves a path: a recorder that moves nothing unless told how. */
type Rm = (path: string, options: { recursive: true }) => Promise<void>

/** `fs.promises` as far as `trashItem` calls it, `rename` answered by `move`. */
function files (move: Rm): ReturnType<ShellDeps['fs']> {
  return {
    lstat: async () => ({}),
    realpath: async (path: string) => path,
    mkdir: async () => {},
    readdir: async () => [],
    readFile: (async () => '') as never,
    writeFile: async () => {},
    rename: async (from: string) => { await move(from, { recursive: true }) },
    rm: async () => {},
    open: async () => { throw new Error('not opened by a move') },
    stat: async () => ({ isFile: () => false })
  }
}

function deps (open: ShellDeps['open'], fs: ShellDeps['fs'], realm: ShellDeps['realm'] = {}): ShellDeps {
  return { open, fs, home: () => '/orivon/app', realm, theme: () => ({ shouldUseDarkColors: false, on: () => {}, removeListener: () => {} }) }
}

function setup (open: (url: string, target: string, features: string) => unknown = () => null, rm: Rm = async () => {}) {
  const windowOpen = vi.fn(open)
  const removed = vi.fn(rm)
  return { windowOpen, removed, shell: createShell(deps(windowOpen, () => files(removed))) }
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
  it('moves the file, or the folder with what it holds, through the fs of the site\'s own files, and resolves undefined', async () => {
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
    await new Promise((resolve) => { setTimeout(resolve, 0) })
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

  it('rejects, and moves nothing, for a picked path whose pick is gone', async () => {
    const { shell, removed } = setup()
    await expect(shell.trashItem('/orivon/picked/0123abcd/film.mp4')).rejects.toThrow(
      'Failed to move item to trash: the pick behind /orivon/picked/0123abcd/film.mp4 did not survive a reload, or was revoked: ask the person to pick it again')
    expect(removed).not.toHaveBeenCalled()
  })

  it('rejects, never throws, when the page has no file system to delete from', async () => {
    const shell = createShell(deps(() => null, () => undefined))
    let promise: Promise<unknown> | undefined
    expect(() => { promise = shell.trashItem('/orivon/app/a') }).not.toThrow()
    await expect(promise).rejects.toThrow('Failed to move item to trash: this page has no file system of the site\'s own to delete from')
  })

  it.each([undefined, null, 5, {}, ['/orivon/app/a'], ''])('rejects the argument %j with invalid-usage and moves nothing', async (value) => {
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
    const shell = createShell(deps(() => null, () => fs === undefined ? undefined : files(fs.rm)))
    await expect(shell.trashItem('/orivon/app/a')).rejects.toThrow('no file system')
    const removed = vi.fn<Rm>(async () => {})
    fs = { rm: removed }
    await expect(shell.trashItem('/orivon/app/a')).resolves.toBeUndefined()
    expect(removed).toHaveBeenCalledOnce()
  })
})

/** A disk in memory with what the trash and `openPath` call. */
function disk (start: Record<string, string>) {
  const held = new Map(Object.entries(start))
  const missing = (path: string): Error => nodeError('ENOENT', path)
  const fs = {
    lstat: async (path: string) => { if (!held.has(path)) throw missing(path) },
    realpath: async (path: string) => path,
    stat: async (path: string) => { if (!held.has(path)) throw missing(path); return { isFile: () => held.get(path) !== 'dir' } },
    mkdir: async () => {},
    readdir: async (folder: string) => [...held.keys()].filter((key) => key.startsWith(`${folder}/`)).map((key) => key.slice(folder.length + 1)),
    readFile: async (path: string, encoding?: string) => {
      const text = held.get(path)
      if (text === undefined) throw missing(path)
      return encoding === undefined ? new TextEncoder().encode(text) : text
    },
    writeFile: async (path: string, data: string) => {
      if (held.has(path)) throw nodeError('EEXIST', path)
      held.set(path, data)
    },
    rename: async (from: string, to: string) => {
      const value = held.get(from)
      if (value === undefined) throw missing(from)
      held.delete(from)
      held.set(to, value)
    },
    rm: async (path: string) => { held.delete(path) }
  }
  return { held, fs: fs as unknown as NonNullable<ReturnType<ShellDeps['fs']>> }
}

const TRASH = '/orivon/app/.local/share/Trash'

describe('shell.trashItem keeps what it deletes', () => {
  it('moves into the trash of the site\'s folder with a .trashinfo, and a second of the same name gets its own entry', async () => {
    const { held, fs } = disk({ '/orivon/app/a/n.txt': 'one', '/orivon/app/b/n.txt': 'two' })
    const shell = createShell(deps(() => null, () => fs))
    await shell.trashItem('/orivon/app/a/n.txt')
    await shell.trashItem('/orivon/app/b/n.txt')
    expect([held.get(`${TRASH}/files/n.txt`), held.get(`${TRASH}/files/n.txt.2`)]).toEqual(['one', 'two'])
    expect(held.get(`${TRASH}/info/n.txt.trashinfo`)).toMatch(/^\[Trash Info\]\nPath=\/orivon\/app\/a\/n\.txt\nDeletionDate=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\n$/)
  })

  it('removes entries older than 30 days', async () => {
    const { held, fs } = disk({
      '/orivon/app/x': '', [`${TRASH}/files/old`]: 'o', [`${TRASH}/info/old.trashinfo`]: '[Trash Info]\nDeletionDate=2000-01-01T00:00:00\n'
    })
    await createShell(deps(() => null, () => fs)).trashItem('/orivon/app/x')
    expect([held.has(`${TRASH}/files/old`), held.has(`${TRASH}/info/old.trashinfo`), held.has(`${TRASH}/files/x`)]).toEqual([false, false, true])
  })

  it('rejects a folder that holds the trash, and the info file of a move that fails is taken away', async () => {
    const { held, fs } = disk({ '/orivon/app': 'dir', '/orivon/app/x': '' })
    const shell = createShell(deps(() => null, () => fs))
    await expect(shell.trashItem('/orivon/app')).rejects.toThrow('Failed to move item to trash')
    fs.rename = async () => { throw nodeError('EACCES', 'no') }
    await expect(shell.trashItem('/orivon/app/x')).rejects.toThrow('EACCES')
    expect(held.has(`${TRASH}/info/x.trashinfo`)).toBe(false)
  })
})

/** A window's `Blob`, object URLs, anchor and timer, recording what is handed to the browser. */
function browser () {
  const blobs: Blob[] = []
  const links: Array<{ href: string, download: string }> = []
  const opened: string[] = []
  const realm = {
    Blob,
    URL: { createObjectURL: (blob: Blob) => { blobs.push(blob); return `blob:${String(blobs.length)}` }, revokeObjectURL: () => {} },
    document: { createElement: () => { const link = { href: '', download: '', click: () => { links.push(link) } }; return link } },
    setTimeout: () => 0
  }
  return { realm: realm as unknown as ShellDeps['realm'], blobs, links, opened, open: (url: string) => { opened.push(url) } }
}

describe('shell.openPath', () => {
  it('opens a type the browser shows in a tab, and never a page\'s own markup, which is downloaded', async () => {
    const { fs } = disk({ '/orivon/app/p.PNG': 'png', '/orivon/app/h.html': '<script></script>' })
    const window = browser()
    const shell = createShell(deps(window.open, () => fs, window.realm))
    await expect(shell.openPath('/orivon/app/p.PNG')).resolves.toBe('')
    await expect(shell.openPath('/orivon/app/h.html')).resolves.toBe('')
    expect(window.opened).toEqual(['blob:1'])
    expect(window.blobs.map((blob) => blob.type)).toEqual(['image/png', 'application/octet-stream'])
    expect(window.links).toMatchObject([{ href: 'blob:2', download: 'h.html' }])
  })

  it('answers Electron\'s error text for a folder, a missing file and a page with no file system', async () => {
    const { fs } = disk({ '/orivon/app/d': 'dir' })
    const shell = createShell(deps(() => null, () => fs, browser().realm))
    await expect(shell.openPath('/orivon/app/d')).resolves.toBe('Failed to open path')
    await expect(shell.openPath('/orivon/app/none')).resolves.toBe('Failed to open path')
    await expect(createShell(deps(() => null, () => undefined)).openPath('/a')).resolves.toBe('Failed to open path')
  })
})

describe('the rest of shell', () => {
  it('beep sounds a 200 ms tone, and does nothing with no Web Audio', () => {
    const calls: unknown[] = []
    const node = { connect: (next: unknown) => next, frequency: { value: 0 }, gain: { value: 0 }, start: () => { calls.push('start') }, stop: (at: number) => { calls.push(at) } }
    class Context { currentTime = 1; destination = {}; createOscillator = () => node; createGain = () => node }
    createShell(deps(() => null, () => undefined, { AudioContext: Context as unknown as typeof AudioContext })).beep()
    expect(calls).toEqual(['start', 1.2])
    expect(() => { createShell(deps(() => null, () => undefined)).beep() }).not.toThrow()
  })

  it('the shortcut calls read undefined, as on Linux', () => {
    const { shell } = setup()
    expect([shell.readShortcutLink, shell.writeShortcutLink]).toEqual([undefined, undefined])
  })

  it('a name Electron does not have is undefined, as on Electron\'s', () => {
    const { shell } = setup()
    expect((shell as unknown as Record<string, unknown>).somethingElse).toBeUndefined()
  })
})
