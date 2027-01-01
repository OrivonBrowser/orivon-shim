import { isAppendFlag } from '../cursor.js'
import { describe, expect, it } from 'vitest'
import { FS_CONSTANTS as C } from '../constants.js'
import { CREATE_IN_PLACE, normalizeOpenFlags, openFlagged, openFlaggedSync, openRequest } from '../flags.js'

describe('normalizeOpenFlags', () => {
  it('passes a string through untouched and defaults a missing flag to "r"', () => {
    expect(normalizeOpenFlags('wx')).toBe('wx')
    expect(normalizeOpenFlags(null)).toBe('r')
    expect(normalizeOpenFlags(undefined)).toBe('r')
  })

  it.each([
    [C.O_RDONLY, 'r'],
    [C.O_RDONLY | C.O_NOFOLLOW | C.O_NONBLOCK, 'r'],
    [C.O_RDWR, 'r+'],
    [C.O_WRONLY, 'r+'],
    [C.O_WRONLY | C.O_CREAT | C.O_TRUNC, 'w'],
    [C.O_RDWR | C.O_CREAT | C.O_TRUNC, 'w+'],
    [C.O_WRONLY | C.O_CREAT | C.O_EXCL, 'wx'],
    [C.O_WRONLY | C.O_CREAT | C.O_EXCL | C.O_TRUNC, 'wx'],
    [C.O_RDWR | C.O_CREAT | C.O_EXCL, 'wx+'],
    [C.O_WRONLY | C.O_CREAT | C.O_APPEND, 'a'],
    [C.O_RDWR | C.O_CREAT | C.O_APPEND, 'a+'],
    [C.O_WRONLY | C.O_CREAT | C.O_APPEND | C.O_EXCL, 'ax'],
    [C.O_WRONLY | C.O_CREAT | C.O_APPEND | C.O_TRUNC, 'a (emptied)'],
    [C.O_RDWR | C.O_CREAT | C.O_APPEND | C.O_TRUNC, 'a (emptied)+'],
    [C.O_WRONLY | C.O_CREAT | C.O_APPEND | C.O_TRUNC | C.O_EXCL, 'ax'],
    [C.O_RDWR | C.O_CREAT, CREATE_IN_PLACE],
    [C.O_WRONLY | C.O_CREAT, CREATE_IN_PLACE]
  ])('maps %i to %s', (flags, expected) => {
    expect(normalizeOpenFlags(flags)).toBe(expected)
  })

  it.each([
    ['an unknown bit', 1 << 20],
    ['access mode 3', 3],
    ['read-only with O_CREAT', C.O_RDONLY | C.O_CREAT],
    ['read-only with O_TRUNC', C.O_RDONLY | C.O_TRUNC],
    ['O_EXCL without O_CREAT', C.O_WRONLY | C.O_EXCL],
    ['O_APPEND without O_CREAT', C.O_WRONLY | C.O_APPEND],
    ['O_TRUNC without O_CREAT', C.O_WRONLY | C.O_TRUNC],
    ['NaN', Number.NaN],
    ['a fraction', 1.5],
    ['a negative number', -1]
  ])('refuses %s with EINVAL', (_name, flags) => {
    expect(() => normalizeOpenFlags(flags)).toThrow(expect.objectContaining({ code: 'EINVAL' }))
  })
})

describe('openRequest', () => {
  it('reads what the flags ask beside the string orivon.fs takes: O_SYNC and O_DSYNC write through, O_DIRECTORY wants a folder', () => {
    expect(openRequest(C.O_RDWR | C.O_SYNC)).toEqual({ flags: 'r+', synchronous: true, directory: false })
    expect(openRequest(C.O_WRONLY | C.O_CREAT | C.O_TRUNC | C.O_DSYNC)).toEqual({ flags: 'w', synchronous: true, directory: false })
    expect(openRequest(C.O_RDONLY | C.O_DIRECTORY)).toEqual({ flags: 'r', synchronous: false, directory: true })
    expect(openRequest('r+')).toEqual({ flags: 'r+', synchronous: false, directory: false })
    expect(openRequest(null)).toEqual({ flags: 'r', synchronous: false, directory: false })
  })

  it('carries O_NOFOLLOW to the open, which refuses a link with it', () => {
    expect(openRequest(C.O_RDONLY | C.O_NOFOLLOW)).toEqual({ flags: 'r', synchronous: false, directory: false, noFollow: true })
  })

  it('drops the bits that change nothing here (O_NONBLOCK, O_NOCTTY, O_NOATIME)', () => {
    for (const bit of [C.O_NONBLOCK, C.O_NOCTTY, C.O_NOATIME]) {
      expect(openRequest(C.O_RDONLY | bit)).toEqual({ flags: 'r', synchronous: false, directory: false })
    }
  })

  it('drops O_DIRECT, and refuses O_DIRECTORY on a call that writes by its name', () => {
    expect(openRequest(C.O_RDONLY | C.O_DIRECT)).toEqual({ flags: 'r', synchronous: false, directory: false })
    expect(() => openRequest(C.O_RDWR | C.O_DIRECTORY)).toThrow(expect.objectContaining({ code: 'EINVAL' }))
  })

  it('checks a string as Node does: a flag Node does not know is ERR_INVALID_ARG_VALUE naming `flags`', () => {
    for (const flags of ['nope', 'rr', 'R', '']) {
      expect(() => openRequest(flags)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_VALUE', message: expect.stringContaining("The argument 'flags' is invalid") }))
    }
    expect(() => openRequest({} as never)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_VALUE' }))
    for (const flags of ['r', 'r+', 'rs', 'rs+', 'w', 'wx', 'w+', 'wx+', 'a', 'a+', 'ax', 'ax+']) expect(openRequest(flags).flags).toBe(flags)
  })
})

describe('the other spellings Node takes', () => {
  it.each([
    ['sr', 'rs', false], ['sr+', 'rs+', false], ['xw', 'wx', false], ['xw+', 'wx+', false], ['xa', 'ax', false], ['xa+', 'ax+', false],
    ['as', 'a', true], ['sa', 'a', true], ['as+', 'a+', true], ['sa+', 'a+', true]
  ])('opens %s as %s', (given, taken, synchronous) => {
    expect(openRequest(given)).toEqual({ flags: taken, synchronous, directory: false })
  })
})

/** A disk of names, where 'r+' needs the file and 'wx+' needs it absent, as orivon.fs answers them. */
function fakeDisk (files: Set<string>, onOpen: (path: string, flags: string) => void = () => {}) {
  const calls: string[] = []
  const fail = (code: string): Error => Object.assign(new Error(code), { code })
  const open = (path: string, flags: string): string => {
    calls.push(flags)
    onOpen(path, flags)
    if (flags === 'r+' && !files.has(path)) throw fail('notFound')
    if (flags === 'wx+' && files.has(path)) throw fail('exists')
    files.add(path)
    return `${flags}:${path}`
  }
  return { calls, open }
}

describe('openFlagged: O_CREAT without O_TRUNC, as random-access-file opens every file', () => {
  it('keeps an existing file: one r+ open', async () => {
    const disk = fakeDisk(new Set(['a']))
    expect(await openFlagged(async (p, f) => disk.open(p, f), 'a', CREATE_IN_PLACE)).toBe('r+:a')
    expect(disk.calls).toEqual(['r+'])
  })

  it('creates a missing file without truncating anything: r+, then wx+', async () => {
    const disk = fakeDisk(new Set())
    expect(await openFlagged(async (p, f) => disk.open(p, f), 'a', CREATE_IN_PLACE)).toBe('wx+:a')
    expect(disk.calls).toEqual(['r+', 'wx+'])
  })

  it('opens the file another opener created between the two steps', async () => {
    const files = new Set<string>()
    const disk = fakeDisk(files, (path, flags) => { if (flags === 'wx+' && !files.has(path)) files.add(path) })
    expect(await openFlagged(async (p, f) => disk.open(p, f), 'a', CREATE_IN_PLACE)).toBe('r+:a')
    expect(disk.calls).toEqual(['r+', 'wx+', 'r+'])
  })

  it('passes any other error through, and any other flag straight to open', async () => {
    const denied = async (): Promise<string> => { throw Object.assign(new Error('denied'), { code: 'denied' }) }
    await expect(openFlagged(denied, 'a', CREATE_IN_PLACE)).rejects.toMatchObject({ code: 'denied' })
    const disk = fakeDisk(new Set())
    expect(await openFlagged(async (p, f) => disk.open(p, f), 'a', 'w+')).toBe('w+:a')
    expect(disk.calls).toEqual(['w+'])
  })

  it('does the same synchronously', () => {
    const disk = fakeDisk(new Set())
    expect(openFlaggedSync((p, f) => disk.open(p, f), 'a', CREATE_IN_PLACE)).toBe('wx+:a')
    expect(openFlaggedSync((p, f) => disk.open(p, f), 'a', CREATE_IN_PLACE)).toBe('r+:a')
    expect(disk.calls).toEqual(['r+', 'wx+', 'r+'])
  })
})

describe('openFlagged: O_APPEND with O_TRUNC, as localdrive writes every file', () => {
  const disk = (): { calls: string[], open: (path: string, flags: string) => { flags: string, close: () => void } } => {
    const calls: string[] = []
    return { calls, open: (_path, flags) => { calls.push(flags); return { flags, close: () => { calls.push(`close ${flags}`) } } } }
  }

  it('empties the file with one open, closes it, and hands back an open that appends', async () => {
    const { calls, open } = disk()
    const flags = normalizeOpenFlags(C.O_WRONLY | C.O_CREAT | C.O_TRUNC | C.O_APPEND)
    expect((await openFlagged(async (p, f) => open(p, f), 'a', flags)).flags).toBe('a')
    expect(calls).toEqual(['w', 'close w', 'a'])
  })

  it('does the same synchronously, and reads where the flags ask to', () => {
    const { calls, open } = disk()
    expect(openFlaggedSync(open, 'a', normalizeOpenFlags(C.O_RDWR | C.O_CREAT | C.O_TRUNC | C.O_APPEND)).flags).toBe('a+')
    expect(calls).toEqual(['w', 'close w', 'a+'])
  })

  it('leaves the cursor of an append: every write at the end', () => {
    for (const extra of [0, C.O_RDWR]) expect(isAppendFlag(normalizeOpenFlags((extra === 0 ? C.O_WRONLY : extra) | C.O_CREAT | C.O_TRUNC | C.O_APPEND))).toBe(true)
  })
})

