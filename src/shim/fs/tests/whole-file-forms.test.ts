// `readFile`, `appendFile`, `mkdir`, `mkdtemp`, `rm`, `rmdir` and `open` as Node 24 answers them: the options each takes and
// checks, a descriptor or a FileHandle in place of a path, an `AbortSignal`, what `mkdir` answers, the six characters of a
// `mkdtemp` name and where its errors point. Each case runs on the running Node's own `fs` and on the shim's over a real
// directory, and the outcomes (a value, or an error's name, code and message) must be equal; where a message holds the
// directory (which differs by side) the code and the syscall are what is held equal. The shim answers as Node on Linux; a
// case Node on macOS or Windows answers as its own system does (its paths, its names, its errors) runs on a Linux host.

import nodeFs from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { HOST_IS_LINUX } from '../../tests/support/linux-errno.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { VIRTUAL_ROOT } from '../../virtual-root.js'
import { nodeScratch, outcomeOf, outcomeOfAsync, outcomeOfCallback, type Outcome } from './support/beside-node.js'

const SYNCHRONOUS = Symbol.for('orivon.synchronous')
type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
type Loose = Record<string, (...args: unknown[]) => unknown>
type LooseFs = Loose & { promises: Loose, constants: Record<string, number> }
interface Side { readonly fs: LooseFs, readonly at: (name: string) => string, readonly base: string }

let disk: RealDiskFs | undefined
let scratch: ReturnType<typeof nodeScratch> | undefined

afterEach(async () => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.restoreAllMocks()
  vi.resetModules()
  await disk?.cleanup()
  disk = undefined
  scratch?.cleanup()
  scratch = undefined
})

async function sides (): Promise<{ node: Side, shim: Side }> {
  scratch = nodeScratch()
  disk = await createRealDiskFs()
  ;(globalThis as GlobalWithOrivon).orivon = { ...disk.orivon, [SYNCHRONOUS]: { fs: disk.syncFs } } as unknown as Orivon
  const dir = scratch.dir
  return {
    node: { fs: nodeFs as unknown as LooseFs, at: (name) => join(dir, name), base: dir },
    shim: { fs: await import('../fs.js') as unknown as LooseFs, at: (name) => name, base: VIRTUAL_ROOT }
  }
}

/** An outcome with what differs by side taken out: a path's directory, and for an error only its code and syscall. */
function plain (outcome: Outcome, side: Side): unknown {
  if ('error' in outcome) return { error: { name: outcome.error.name, code: outcome.error.code } }
  return typeof outcome.value === 'string' ? { value: outcome.value.split(side.base).join('<base>') } : outcome
}

/** Runs `scenario` on each side, each on a directory seeded with `data.txt` holding `0123456789`, and holds the outcomes equal. */
async function same (scenario: (side: Side) => Promise<Outcome> | Outcome, { exact = true }: { exact?: boolean } = {}): Promise<unknown> {
  const { node, shim } = await sides()
  for (const side of [node, shim]) side.fs.writeFileSync!(side.at('data.txt'), '0123456789')
  const onNode = await scenario(node)
  const onShim = await scenario(shim)
  if (exact) expect(onShim).toEqual(onNode)
  else expect(plain(onShim, shim)).toEqual(plain(onNode, node))
  return onNode
}

/** Two calls to compare, never by their message (it names a directory). */
const inexact = { exact: false }

describe('readFile', () => {
  it('reads with the flag it is given: a write-only flag cannot read, `r+` can', async () => {
    await same(async (side) => await outcomeOfAsync(async () => await side.fs.promises.readFile!(side.at('data.txt'), { flag: 'w' })), inexact)
    await same((side) => outcomeOf(() => String(side.fs.readFileSync!(side.at('data.txt'), { flag: 'r+', encoding: 'utf8' }))))
    await same(async (side) => await outcomeOfAsync(async () => await side.fs.promises.readFile!(side.at('data.txt'), { flag: 'r+', encoding: 'utf8' })))
  })

  it('answers `encoding: \'buffer\'` as Node 24 does, an unknown encoding, and says what an invalid options is', async () => {
    for (const options of ['buffer', { encoding: 'buffer' }, 'nope', { encoding: 'nope' }]) {
      await same((side) => outcomeOf(() => side.fs.readFileSync!(side.at('data.txt'), options)))
      await same(async (side) => await outcomeOfAsync(async () => await side.fs.promises.readFile!(side.at('data.txt'), options)))
      await same(async (side) => await outcomeOfCallback((done) => { side.fs.readFile!(side.at('data.txt'), options, done) }))
    }
    for (const options of [5, true, { flag: 1 }, { flag: 'nope' }, { signal: 5 }]) {
      await same(async (side) => await outcomeOfAsync(async () => await side.fs.promises.readFile!(side.at('data.txt'), options)))
      await same(async (side) => await outcomeOfCallback((done) => { side.fs.readFile!(side.at('data.txt'), options, done) }))
    }
  })

  it('reads from a descriptor, from where it stands, and from a FileHandle', async () => {
    await same(async (side) => {
      const fd = await new Promise<number>((resolve) => { side.fs.open!(side.at('data.txt'), 'r', (_error: unknown, opened: number) => { resolve(opened) }) })
      await new Promise<void>((resolve) => { side.fs.read!(fd, Buffer.alloc(3), 0, 3, null, () => { resolve() }) })
      const rest = await outcomeOfCallback((done) => { side.fs.readFile!(fd, 'utf8', done) })
      await new Promise<void>((resolve) => { side.fs.close!(fd, () => { resolve() }) })
      return rest
    })
    await same(async (side) => {
      const handle = await side.fs.promises.open!(side.at('data.txt'), 'r') as { read: (...args: unknown[]) => Promise<unknown>, close: () => Promise<void> }
      await handle.read(Buffer.alloc(4), 0, 4, null)
      const rest = await outcomeOfAsync(async () => await side.fs.promises.readFile!(handle, 'utf8'))
      await handle.close()
      return rest
    })
  })

  it('reads the whole file with an append flag, which opens it for appending but reads from its start', async () => {
    for (const flag of ['a+', 'as+']) {
      await same(async (side) => await outcomeOfAsync(async () => await side.fs.promises.readFile!(side.at('data.txt'), { flag, encoding: 'utf8' })))
      await same(async (side) => await outcomeOfCallback((done) => { side.fs.readFile!(side.at('data.txt'), { flag, encoding: 'utf8' }, done) }))
    }
    // The flag creates a file that is not there, and reads it empty.
    await same(async (side) => await outcomeOfAsync(async () => await side.fs.promises.readFile!(side.at('made.txt'), { flag: 'a+', encoding: 'utf8' })))
    // A file longer than one read piece is read to its last byte.
    await same(async (side) => {
      side.fs.writeFileSync!(side.at('big.txt'), 'x'.repeat(2_500_000))
      const outcome = await outcomeOfAsync(async () => String(await side.fs.promises.readFile!(side.at('big.txt'), { flag: 'a+', encoding: 'utf8' })).length)
      return outcome
    })
  })

  it('fails with an AbortError when the signal aborts after the call has started, in the promise and the callback form', async () => {
    for (const options of [{}, { encoding: 'utf8' }, { flag: 'rs' }]) {
      await same(async (side) => {
        const controller = new AbortController()
        const pending = outcomeOfAsync(async () => await side.fs.promises.readFile!(side.at('data.txt'), { ...options, signal: controller.signal }))
        controller.abort()
        return await pending
      })
      await same(async (side) => {
        const controller = new AbortController()
        return await outcomeOfCallback((done) => { side.fs.readFile!(side.at('data.txt'), { ...options, signal: controller.signal }, done); controller.abort() })
      })
    }
    await same(async (side) => {
      const controller = new AbortController()
      const pending = outcomeOfAsync(async () => await side.fs.promises.readFile!(side.at('data.txt'), { signal: controller.signal }))
      await Promise.resolve()
      controller.abort()
      return await pending
    })
  })

  it('an aborted signal fails the call with an AbortError before anything is read, in the promise and the callback form', async () => {
    const aborted = (): AbortSignal => AbortSignal.abort()
    await same(async (side) => await outcomeOfAsync(async () => await side.fs.promises.readFile!(side.at('data.txt'), { signal: aborted() })))
    await same(async (side) => await outcomeOfCallback((done) => { side.fs.readFile!(side.at('data.txt'), { signal: aborted() }, done) }))
    await same((side) => outcomeOf(() => side.fs.readFile!(side.at('data.txt'), { signal: 5 }, () => {})))
    const reason = new Error('stop')
    const error = await (async () => { try { await (await sides()).shim.fs.promises.readFile!('data.txt', { signal: AbortSignal.abort(reason) }) } catch (caught) { return caught as Error & { code?: string } } })()
    expect(error).toMatchObject({ name: 'AbortError', code: 'ABORT_ERR', message: 'The operation was aborted' })
    expect(error?.cause).toBe(reason)
  })
})

describe('appendFile', () => {
  const appended = (side: Side): string => String(side.fs.readFileSync!(side.at('data.txt'), 'utf8'))

  it('appends, and honours the flag, the encoding and a mode that is checked', async () => {
    await same((side) => { side.fs.appendFileSync!(side.at('data.txt'), 'abc'); return { value: appended(side) } })
    await same((side) => { side.fs.appendFileSync!(side.at('data.txt'), 'abc', { flag: 'w' }); return { value: appended(side) } })
    await same((side) => { side.fs.appendFileSync!(side.at('data.txt'), '4142', 'hex'); return { value: appended(side) } })
    await same(async (side) => { await side.fs.promises.appendFile!(side.at('data.txt'), 'abc', { flag: 'w' }); return { value: appended(side) } })
    for (const options of [{ mode: 'abc' }, { mode: -1 }, { mode: '0644' }, 5, { encoding: 'nope' }, { flag: 1 }, { flag: 'nope' }]) {
      await same(async (side) => await outcomeOfAsync(async () => { await side.fs.promises.appendFile!(side.at('data.txt'), 'abc', options) }))
      await same(async (side) => await outcomeOfCallback((done) => { side.fs.appendFile!(side.at('data.txt'), 'abc', options, done) }))
    }
  })

  it('checks its data and its callback before it opens anything', async () => {
    await same(async (side) => await outcomeOfAsync(async () => { await side.fs.promises.appendFile!(side.at('data.txt'), {}) }))
    await same(async (side) => await outcomeOfAsync(async () => { await side.fs.promises.appendFile!(side.at('data.txt'), 5) }))
    await same((side) => outcomeOf(() => { side.fs.appendFile!(side.at('data.txt'), 'x') }))
    await same((side) => outcomeOf(() => { side.fs.appendFile!(side.at('data.txt'), 'x', {}, 5) }))
  })

  it('appends to a descriptor, and to a FileHandle', async () => {
    await same(async (side) => {
      const fd = await new Promise<number>((resolve) => { side.fs.open!(side.at('data.txt'), 'a', (_error: unknown, opened: number) => { resolve(opened) }) })
      await new Promise<void>((resolve) => { side.fs.appendFile!(fd, 'tail', () => { resolve() }) })
      await new Promise<void>((resolve) => { side.fs.close!(fd, () => { resolve() }) })
      return { value: appended(side) }
    })
    await same(async (side) => {
      const handle = await side.fs.promises.open!(side.at('data.txt'), 'a') as { close: () => Promise<void> }
      await side.fs.promises.appendFile!(handle, 'tail')
      await handle.close()
      return { value: appended(side) }
    })
  })

  it('an aborted signal fails the call with an AbortError and appends nothing', async () => {
    await same(async (side) => {
      const outcome = await outcomeOfAsync(async () => { await side.fs.promises.appendFile!(side.at('data.txt'), 'abc', { signal: AbortSignal.abort() }) })
      return { value: [outcome, appended(side)] }
    })
    await same(async (side) => {
      const outcome = await outcomeOfCallback((done) => { side.fs.appendFile!(side.at('data.txt'), 'abc', { signal: AbortSignal.abort() }, done) })
      return { value: [outcome, appended(side)] }
    })
  })
})

describe('mkdir', () => {
  it.skipIf(!HOST_IS_LINUX)('answers the first folder a recursive call made, kept as the app wrote it, and nothing otherwise', async () => {
    await same((side) => {
      const made = (path: string, options?: unknown): unknown => side.fs.mkdirSync!(path, options)
      return { value: [
        made(side.at('a/b/c'), { recursive: true }),
        made(side.at('a/b/c/d/e'), { recursive: true }),
        made(side.at('a/b/c/d/e'), { recursive: true }),
        made(side.at('p'), {}),
        made(side.at('q'), 0o755),
        made(side.at('r'), { recursive: false }),
        made(side.at('s'), { recursive: undefined }),
        made(side.at('t/u/'), { recursive: true })
      ].map((entry) => typeof entry === 'string' ? entry.split(`${side.base}/`).join('') : entry) }
    })
  })

  it.skipIf(!HOST_IS_LINUX)('answers the same through the promise and the callback forms', async () => {
    await same(async (side) => {
      const first = await side.fs.promises.mkdir!(side.at('a/b'), { recursive: true }) as string
      const second = await side.fs.promises.mkdir!(side.at('a/b'), { recursive: true })
      const third = await side.fs.promises.mkdir!(side.at('c'))
      const called = await outcomeOfCallback((done) => { side.fs.mkdir!(side.at('d/e'), { recursive: true }, done) })
      const calledPlain = await outcomeOfCallback((done) => { side.fs.mkdir!(side.at('f'), done) })
      const calledNotRecursive = await outcomeOfCallback((done) => { side.fs.mkdir!(side.at('g'), { recursive: false }, done) })
      const clean = (value: unknown): unknown => typeof value === 'string' ? value.split(`${side.base}/`).join('') : value
      return { value: [clean(first), second, third, 'value' in called ? (called.value as unknown[]).map(clean) : called, calledPlain, calledNotRecursive] }
    })
  })

  it('answers an absolute path as it was written: under the app\'s files, the virtual root', async () => {
    const { shim } = await sides()
    expect(shim.fs.mkdirSync!(`${VIRTUAL_ROOT}/z/y`, { recursive: true })).toBe(`${VIRTUAL_ROOT}/z`)
    expect(shim.fs.mkdirSync!(`${VIRTUAL_ROOT}/z/y/x`, { recursive: true })).toBe(`${VIRTUAL_ROOT}/z/y/x`)
    expect(shim.fs.mkdirSync!(`${VIRTUAL_ROOT}/z/y`, { recursive: true })).toBeUndefined()
  })

  it('checks its mode, its recursive and its path as Node does', async () => {
    for (const options of [{ mode: 'abc' }, { mode: -1 }, { mode: 2 ** 32 }, { mode: '0777' }, { mode: 1.5 }, { recursive: 1 }, { recursive: 'yes' }, 'abc', null]) {
      await same((side) => outcomeOf(() => side.fs.mkdirSync!(side.at('m'), options)))
      await same(async (side) => await outcomeOfAsync(async () => await side.fs.promises.mkdir!(side.at('m'), options)))
    }
    await same((side) => outcomeOf(() => side.fs.mkdirSync!(5)))
    await same(async (side) => await outcomeOfAsync(async () => await side.fs.promises.mkdir!(null)))
    await same((side) => outcomeOf(() => side.fs.mkdir!(side.at('m'), { recursive: true })))
  })

  it('fails as Node does where a path is taken or runs through a file', async () => {
    await same((side) => outcomeOf(() => side.fs.mkdirSync!(side.at('data.txt'), { recursive: true })), inexact)
    await same((side) => outcomeOf(() => side.fs.mkdirSync!(side.at('data.txt/x/y'), { recursive: true })), inexact)
    await same((side) => outcomeOf(() => side.fs.mkdirSync!(side.at('nope/x'))), inexact)
    await same(async (side) => await outcomeOfAsync(async () => await side.fs.promises.mkdir!(side.at('data.txt'))), inexact)
  })
})

describe('mkdtemp', () => {
  it('adds six characters from letters and digits, every time, and never the same twice', async () => {
    const { shim } = await sides()
    const names = new Set<string>()
    const seen = new Set<string>()
    for (let call = 0; call < 300; call++) {
      const made = shim.fs.mkdtempSync!('p-') as string
      expect(made).toMatch(/^p-[A-Za-z0-9]{6}$/)
      names.add(made)
      for (const character of made.slice(2)) seen.add(character)
    }
    expect(names.size).toBe(300)
    // 1800 draws from 62 letters and digits leave none of them out, with a chance of failing of about 1 in 10^40.
    expect(seen.size).toBe(62)
  })

  it.skipIf(!HOST_IS_LINUX)('fails as Node does for a missing parent, a file for a parent and an empty prefix, in the synchronous form', async () => {
    await same((side) => outcomeOf(() => side.fs.mkdtempSync!(side.at('no/such/dir/x-'))), inexact)
    await same((side) => outcomeOf(() => side.fs.mkdtempSync!(side.at('data.txt/x-'))), inexact)
    await same((side) => outcomeOf(() => side.fs.mkdtempSync!('')))
    const { node, shim } = await sides()
    const onNode = outcomeOf(() => node.fs.mkdtempSync!(node.at('no/such/dir/x-'))) as { error: { message: string } }
    const onShim = outcomeOf(() => shim.fs.mkdtempSync!(shim.at('no/such/dir/x-'))) as { error: { message: string } }
    expect(onNode.error.message).toContain('mkdtemp \'')
    expect(onNode.error.message.endsWith('/x-XXXXXX\'')).toBe(true)
    expect(onShim.error.message).toBe(`ENOENT: no such file or directory, mkdtemp 'no/such/dir/x-XXXXXX'`)
  })

  it.skipIf(!HOST_IS_LINUX)('names the folder it tried in the errors of the callback and promise forms, as Node does, and the template in the empty one', async () => {
    const { node, shim } = await sides()
    for (const side of [node, shim]) side.fs.writeFileSync!(side.at('data.txt'), 'x')
    for (const side of [node, shim]) {
      const forms = [
        await outcomeOfCallback((done) => { side.fs.mkdtemp!(side.at('no/such/dir/x-'), done) }),
        await outcomeOfAsync(async () => await side.fs.promises.mkdtemp!(side.at('no/such/dir/x-'))),
        await outcomeOfCallback((done) => { side.fs.mkdtemp!(side.at('data.txt/x-'), done) })
      ]
      for (const outcome of forms) {
        const { error } = outcome as { error: { code: string, message: string } }
        expect(error.message).toMatch(new RegExp(`^${error.code}: [a-z ]+, mkdtemp '[^']*x-[A-Za-z0-9]{6}'$`))
        expect(error.message).not.toContain('XXXXXX')
      }
      expect(forms.map((outcome) => (outcome as { error: { code: string } }).error.code)).toEqual(['ENOENT', 'ENOENT', 'ENOTDIR'])
      for (const outcome of [await outcomeOfCallback((done) => { side.fs.mkdtemp!('', done) }), await outcomeOfAsync(async () => await side.fs.promises.mkdtemp!(''))]) {
        expect(outcome).toMatchObject({ error: { code: 'EINVAL', message: 'EINVAL: invalid argument, mkdtemp \'XXXXX\'' } })
      }
    }
  })

  it('checks its prefix and its options as Node does, and answers a Buffer for `buffer`', async () => {
    for (const prefix of [5, null, undefined, {}]) {
      await same((side) => outcomeOf(() => side.fs.mkdtempSync!(prefix)))
      await same(async (side) => await outcomeOfAsync(async () => await side.fs.promises.mkdtemp!(prefix)))
    }
    await same((side) => outcomeOf(() => side.fs.mkdtempSync!(side.at('x-'), 'nope')))
    await same((side) => outcomeOf(() => side.fs.mkdtempSync!(side.at('x-'), 5)))
    const { node, shim } = await sides()
    for (const side of [node, shim]) {
      const made = side.fs.mkdtempSync!(side.at('b-'), 'buffer')
      expect(made instanceof Uint8Array).toBe(true)
      expect((made as Uint8Array).length).toBe(side.at('b-').length + 6)
    }
  })
})

describe('rm and rmdir', () => {
  it('rm looks first: a missing path is ENOENT from `lstat`, a folder without recursive ERR_FS_EISDIR, and force ignores a missing path', async () => {
    await same((side) => outcomeOf(() => side.fs.rmSync!(side.at('gone'))), inexact)
    await same((side) => outcomeOf(() => side.fs.rmSync!(side.at('gone'), { force: true })))
    await same((side) => { side.fs.mkdirSync!(side.at('dir')); return outcomeOf(() => side.fs.rmSync!(side.at('dir'))) }, inexact)
    await same((side) => { side.fs.mkdirSync!(side.at('dir')); return outcomeOf(() => side.fs.rmSync!(side.at('dir'), { force: true })) }, inexact)
    await same(async (side) => await outcomeOfAsync(async () => await side.fs.promises.rm!(side.at('gone'))), inexact)
    await same((side) => outcomeOf(() => { side.fs.rmSync!(side.at('data.txt')); return side.fs.existsSync!(side.at('data.txt')) }))
    await same((side) => { side.fs.mkdirSync!(side.at('dir/sub'), { recursive: true }); return outcomeOf(() => { side.fs.rmSync!(side.at('dir'), { recursive: true }); return side.fs.existsSync!(side.at('dir')) }) })
  })

  it.skipIf(!HOST_IS_LINUX)('rmdir needs a folder, an empty one without recursive, and looks first with it', async () => {
    await same((side) => outcomeOf(() => side.fs.rmdirSync!(side.at('data.txt'))), inexact)
    await same((side) => outcomeOf(() => side.fs.rmdirSync!(side.at('gone'))), inexact)
    await same((side) => { side.fs.mkdirSync!(side.at('full')); side.fs.writeFileSync!(side.at('full/x'), 'x'); return outcomeOf(() => side.fs.rmdirSync!(side.at('full'))) }, inexact)
    await same((side) => { side.fs.mkdirSync!(side.at('empty')); return outcomeOf(() => { side.fs.rmdirSync!(side.at('empty')); return side.fs.existsSync!(side.at('empty')) }) })
    await same((side) => outcomeOf(() => side.fs.rmdirSync!(side.at('data.txt'), { recursive: true })), inexact)
    await same(async (side) => await outcomeOfAsync(async () => await side.fs.promises.rmdir!(side.at('gone'), { recursive: true })), inexact)
    await same((side) => { side.fs.mkdirSync!(side.at('dir/sub'), { recursive: true }); return outcomeOf(() => { side.fs.rmdirSync!(side.at('dir'), { recursive: true }); return side.fs.existsSync!(side.at('dir')) }) })
  })

  it('check their options as Node does, and their path before the options are used', async () => {
    for (const options of [{ recursive: 'yes' }, { force: 1 }, { retryDelay: -1 }, { maxRetries: -1 }, { maxRetries: 1.5 }, 5, null, { maxRetries: 3, retryDelay: 10 }]) {
      await same((side) => outcomeOf(() => side.fs.rmSync!(side.at('data.txt'), options)), inexact)
      await same((side) => outcomeOf(() => side.fs.rmdirSync!(side.at('gone'), options)), inexact)
    }
    await same((side) => outcomeOf(() => side.fs.rmSync!(5)))
    await same((side) => outcomeOf(() => side.fs.rmdirSync!(5)))
    await same(async (side) => await outcomeOfAsync(async () => await side.fs.promises.rm!({})))
  })
})

describe('open', () => {
  it('checks its mode and its flags as Node does, and keeps no mode', async () => {
    for (const mode of ['abc', -1, 2 ** 32, 1.5, '0644', 0o600]) {
      await same((side) => outcomeOf(() => { const fd = side.fs.openSync!(side.at('data.txt'), 'r', mode) as number; side.fs.closeSync!(fd) }))
    }
    for (const flags of ['nope', 'rr', {}, 'r', 'R']) {
      await same((side) => outcomeOf(() => { const fd = side.fs.openSync!(side.at('data.txt'), flags) as number; side.fs.closeSync!(fd) }))
    }
  })

  it.skipIf(!HOST_IS_LINUX)('opens with the O_* bits it can honour: O_SYNC writes through, O_DIRECTORY wants a folder', async () => {
    await same((side) => outcomeOf(() => {
      const { O_RDWR, O_SYNC, O_DSYNC } = side.fs.constants
      const fd = side.fs.openSync!(side.at('data.txt'), O_RDWR! | O_SYNC!) as number
      side.fs.writeSync!(fd, 'abc', 0)
      side.fs.closeSync!(fd)
      const dsync = side.fs.openSync!(side.at('data.txt'), O_RDWR! | O_DSYNC!) as number
      side.fs.writeSync!(dsync, 'z', 5)
      side.fs.closeSync!(dsync)
      return String(side.fs.readFileSync!(side.at('data.txt'), 'utf8'))
    }))
    await same((side) => outcomeOf(() => side.fs.openSync!(side.at('data.txt'), side.fs.constants.O_RDONLY! | side.fs.constants.O_DIRECTORY!)), inexact)
    await same((side) => outcomeOf(() => { const fd = side.fs.openSync!(side.at('.'), side.fs.constants.O_RDONLY! | side.fs.constants.O_DIRECTORY!) as number; side.fs.closeSync!(fd) }), { exact: false })
  })

  it('refuses the O_* bits it cannot honour by name, and honours the ones that change nothing here', async () => {
    const { shim } = await sides()
    shim.fs.writeFileSync!('data.txt', 'x')
    const { O_RDONLY, O_DIRECT } = shim.fs.constants
    expect(() => shim.fs.openSync!('data.txt', O_RDONLY! | O_DIRECT!)).toThrow(expect.objectContaining({ code: 'EINVAL', syscall: 'open', path: 'data.txt' }))
    for (const name of ['O_NONBLOCK', 'O_NOFOLLOW', 'O_NOCTTY', 'O_NOATIME']) {
      const fd = shim.fs.openSync!('data.txt', O_RDONLY! | shim.fs.constants[name]!) as number
      shim.fs.closeSync!(fd)
    }
  })
})
