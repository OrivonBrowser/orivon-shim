import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { describe, expect, it, vi } from 'vitest'
import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR, type GlobalsErrorReporter, type GlobalsTarget } from '../globals.js'

const PATHS = { root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }

// Every test installs onto a throwaway object, never onto the real
// globalThis -- that is the property under test as much as any single
// assertion is: this file must never need `afterEach(() => delete
// globalThis.process)` cleanup, because it never touched globalThis at all.
//
// reportError is typed to GlobalsErrorReporter explicitly (`vi.fn<...>()`,
// not a bare `vi.fn()`) so a future signature change to installGlobals fails
// this file at typecheck, not by tests quietly asserting on the wrong shape.
function install (reportError = vi.fn<GlobalsErrorReporter>()) {
  const target: GlobalsTarget = {}
  installGlobals({ reportError, ...PATHS }, target)
  return { target, reportError }
}

describe('installGlobals', () => {
  // A151 (docs/open-questions.md): `target` is now the trailing, defaulted
  // parameter so a production caller can supply only `options` and let the
  // default apply to its own real main-world `window` -- see globals.ts's
  // own doc on installGlobals for why. Under this file's plain Node test
  // environment there is no `window`, so the default is `{}`; this only
  // proves the call is legal with `target` omitted, not what it defaults to.
  it('accepts options with target omitted, matching the shape a production caller uses', () => {
    expect(() => installGlobals({ reportError: vi.fn<GlobalsErrorReporter>(), ...PATHS })).not.toThrow()
  })

  it('writes process and the timer functions onto the target object, not globalThis', () => {
    // Captured BEFORE the install, and compared by identity after. The
    // earlier version of this test only checked that globalThis.process was
    // not the same object as target.process -- which passes even if
    // installGlobals clobbered globalThis with some OTHER object, and never
    // looked at setImmediate/clearImmediate at all.
    const names = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate'] as const
    const ambient = globalThis as Record<string, unknown>
    const before: Record<string, unknown> = { process: ambient['process'], ...Object.fromEntries(names.map((name) => [name, ambient[name]])) }

    const { target } = install()

    expect(target.process).toBeDefined()
    for (const name of names) {
      expect(typeof target[name]).toBe('function')
      expect(target[name]).not.toBe(before[name])
      expect(ambient[name]).toBe(before[name])
    }
    expect(ambient['process']).toBe(before['process'])
  })

  describe('process surface', () => {
    // d-0594: the platform is the one whose rules the app's files follow. The fs shim is POSIX on every
    // host (virtual-root.ts), so a library on 'linux' takes path.posix and XDG directories under $HOME
    // and never looks for a drive letter, on a Windows or macOS host too.
    it('reports linux, the platform whose rules the virtual file system follows', () => {
      const { target } = install()
      expect(target.process).toBeDefined()
      expect(target.process?.platform).toBe('linux')
    })

    it('has no browser flag, so a dependency guarding on process.browser takes its Node path', () => {
      // bittorrent-tracker, crypto-browserify, debug and webtorrent read process.browser to pick the browser
      // branch. Absent, as in Node, each takes the branch it takes under Node and Electron (d-0594).
      const { target } = install()
      expect(target.process).toBeDefined()
      expect('browser' in (target.process ?? {})).toBe(false)
    })

    it('seeds env with the directory variables and a fixed PATH only, never the ambient environment', () => {
      const { target } = install()
      expect(target.process?.env).toEqual({
        HOME: VIRTUAL_ROOT,
        USERPROFILE: VIRTUAL_ROOT,
        APPDATA: VIRTUAL_ROOT,
        TMPDIR: VIRTUAL_TMPDIR,
        TMP: VIRTUAL_TMPDIR,
        TEMP: VIRTUAL_TMPDIR,
        // A Node process always has one, and libraries split it (npm-run-path); nothing is found through it.
        PATH: '/usr/local/bin:/usr/bin:/bin',
        USER: 'user',
        LOGNAME: 'user',
        SHELL: '/bin/sh',
        LANG: 'C.UTF-8',
        PWD: VIRTUAL_ROOT
      })
    })

    it('gives env a fresh object per install, so one install cannot see another\'s mutations', () => {
      const first = install()
      const second = install()
      if (first.target.process === undefined || second.target.process === undefined) throw new Error('setup failed')
      first.target.process.env['DEBUG'] = '*'
      expect(second.target.process.env['DEBUG']).toBeUndefined()
    })

    it('reports a Node version, the one the shim is measured against', () => {
      const { target } = install()
      expect(target.process?.version).toBe(`v${NODE_IDENTITY.node}`)
      expect(target.process?.versions['node']).toBe(NODE_IDENTITY.node)
    })

    // Node's path.posix.resolve() (src/shim/polyfills/path-node.ts) calls process.cwd() for any argument list that
    // is still relative once fully processed -- before cwd() existed at all, that threw
    // `TypeError: process.cwd is not a function` for any relative path.resolve() call, which is most of them.
    it('exposes cwd() as a function, so path.resolve() does not throw', () => {
      const { target } = install()
      expect(typeof target.process?.cwd).toBe('function')
      expect(typeof target.process?.cwd()).toBe('string')
    })

    it('cwd() is the virtual root the fs shim maps onto the app\'s files', () => {
      const { target } = install()
      expect(target.process?.cwd()).toBe(VIRTUAL_ROOT)
    })

    // Node's `process.chdir`: the new directory is relative to the current one, `..` climbs, nothing is returned, and a bad
    // argument is Node's own error. A directory outside the app's files is refused as every path outside them is.
    it('chdir() moves cwd() to a directory under the root, relative paths resolving from where it is, and returns undefined', () => {
      const { target } = install()
      const process = target.process
      if (process === undefined) throw new Error('setup failed')
      expect(process.chdir('sub')).toBeUndefined()
      expect(process.cwd()).toBe(`${VIRTUAL_ROOT}/sub`)
      process.chdir('./a/../b/')
      expect(process.cwd()).toBe(`${VIRTUAL_ROOT}/sub/b`)
      process.chdir('..')
      process.chdir('..')
      expect(process.cwd()).toBe(VIRTUAL_ROOT)
      process.chdir(`${VIRTUAL_ROOT}/other`)
      expect(process.cwd()).toBe(`${VIRTUAL_ROOT}/other`)
    })

    it('chdir() refuses a directory outside the app\'s files with EACCES, and keeps the directory it had', () => {
      const { target } = install()
      const process = target.process
      if (process === undefined) throw new Error('setup failed')
      process.chdir('sub')
      for (const outside of ['../..', '/', '/etc', `${VIRTUAL_ROOT}/../elsewhere`, `${VIRTUAL_TMPDIR}/../..`]) {
        expect(() => process.chdir(outside), outside).toThrow(expect.objectContaining({ code: 'EACCES', syscall: 'chdir' }))
        expect(process.cwd(), outside).toBe(`${VIRTUAL_ROOT}/sub`)
      }
    })

    it('chdir() answers a missing or wrong argument as Node does', async () => {
      const { target } = install()
      const process = target.process
      if (process === undefined) throw new Error('setup failed')
      const { spawnSync } = await import('node:child_process')
      const shown = (error: unknown, cwd: string): string => `${(error as Error).name} ${String((error as { code?: unknown }).code)}: ${(error as Error).message.replace(cwd, '<cwd>')}`
      const node = spawnSync(globalThis.process.execPath, ['-e', `const out = []
        for (const value of [undefined, 5, null, {}, '']) {
          try { process.chdir(value); out.push('did not throw') } catch (error) { out.push(error.name + ' ' + error.code + ': ' + error.message.replace(process.cwd(), '<cwd>')) }
        }
        console.log(JSON.stringify(out))`], { encoding: 'utf8' })
      const here: string[] = []
      for (const value of [undefined, 5, null, {}, '']) {
        try { process.chdir(value as string); here.push('did not throw') } catch (error) { here.push(shown(error, process.cwd())) }
      }
      expect(here).toEqual(JSON.parse(node.stdout))
    })
  })

  describe('process.nextTick', () => {
    // A tick queued behind the ones under test: when it runs, they have.
    const ticked = async (target: GlobalsTarget): Promise<void> => {
      await new Promise<void>((resolve) => { target.process?.nextTick(resolve) })
    }

    it('defers the callback past the current synchronous run', async () => {
      const { target } = install()
      const order: string[] = []
      target.process?.nextTick(() => order.push('tick'))
      order.push('sync')
      await ticked(target)
      expect(order).toEqual(['sync', 'tick'])
    })

    it('forwards extra arguments to the callback, like real Node', async () => {
      const { target } = install()
      const seen: unknown[] = []
      target.process?.nextTick((a: unknown, b: unknown) => { seen.push(a, b) }, 'x', 42)
      await ticked(target)
      expect(seen).toEqual(['x', 42])
    })

    // A callback that throws must be observed, not dropped: reportError is the channel that must see it, never a
    // throw left to where the engine sends one of a microtask.
    it('routes a thrown exception to reportError instead of swallowing it', async () => {
      const { target, reportError } = install()
      const boom = new Error('nextTick callback blew up')

      expect(() => target.process?.nextTick(() => { throw boom })).not.toThrow()
      expect(reportError).not.toHaveBeenCalled() // not yet -- nextTick is deferred

      await ticked(target)

      expect(reportError).toHaveBeenCalledExactlyOnceWith(boom, 'nextTick')
    })

    it('still runs a later nextTick callback after an earlier one throws', async () => {
      const { target, reportError } = install()
      const after = vi.fn()

      target.process?.nextTick(() => { throw new Error('first callback blows up') })
      target.process?.nextTick(after)
      await ticked(target)

      expect(after).toHaveBeenCalledOnce()
      expect(reportError).toHaveBeenCalledOnce()
    })

    it('reports each throwing callback independently, in order', async () => {
      const { target, reportError } = install()
      const first = new Error('first')
      const second = new Error('second')

      target.process?.nextTick(() => { throw first })
      target.process?.nextTick(() => { throw second })
      await ticked(target)

      expect(reportError).toHaveBeenNthCalledWith(1, first, 'nextTick')
      expect(reportError).toHaveBeenNthCalledWith(2, second, 'nextTick')
    })
  })

  describe('setImmediate / clearImmediate', () => {
    // A macrotask, unlike nextTick's microtask. The shim's immediates share
    // one MessageChannel, whose messages arrive in order, so a sentinel
    // immediate scheduled last runs after every earlier one; a fixed timer
    // wait raced the channel's first delivery on a loaded machine.
    const flushMacrotask = async (target: GlobalsTarget): Promise<void> => {
      await new Promise<void>((resolve) => { target.setImmediate?.(resolve) })
    }

    it('defers the callback past the current synchronous run', async () => {
      const { target } = install()
      const order: string[] = []
      target.setImmediate?.(() => order.push('immediate'))
      order.push('sync')
      await flushMacrotask(target)
      expect(order).toEqual(['sync', 'immediate'])
    })

    it('forwards extra arguments to the callback', async () => {
      const { target } = install()
      const seen: unknown[] = []
      target.setImmediate?.((a: unknown, b: unknown) => { seen.push(a, b) }, 'x', 42)
      await flushMacrotask(target)
      expect(seen).toEqual(['x', 42])
    })

    // Same rule as nextTick, proven independently rather than assumed from
    // nextTick's pass -- handle-contracts.md SSWhat the shim must do, rule 2
    // calls out setImmediate by name, not just "whatever nextTick does".
    it('routes a thrown exception to reportError instead of swallowing it', async () => {
      const { target, reportError } = install()
      const boom = new Error('setImmediate callback blew up')

      expect(() => target.setImmediate?.(() => { throw boom })).not.toThrow()
      expect(reportError).not.toHaveBeenCalled() // not yet -- setImmediate is deferred

      await flushMacrotask(target)

      expect(reportError).toHaveBeenCalledExactlyOnceWith(boom, 'setImmediate')
    })

    it('still runs a later setImmediate callback after an earlier one throws', async () => {
      const { target, reportError } = install()
      const after = vi.fn()

      target.setImmediate?.(() => { throw new Error('first callback blows up') })
      target.setImmediate?.(after)
      await flushMacrotask(target)

      expect(after).toHaveBeenCalledOnce()
      expect(reportError).toHaveBeenCalledOnce()
    })

    it('clearImmediate prevents a pending callback from ever running', async () => {
      const { target } = install()
      const callback = vi.fn()

      const handle = target.setImmediate?.(callback)
      expect(handle).toBeDefined()
      if (handle !== undefined) target.clearImmediate?.(handle)

      await flushMacrotask(target)
      expect(callback).not.toHaveBeenCalled()
    })

    // The handle is Node's Immediate: ref, unref and hasRef, which on a page change only what hasRef answers. It has no
    // Timeout members (refresh, close), which Node's Immediate lacks too: the type says so, and `npm run typecheck`
    // fails the directive below if a Timeout member ever reaches it.
    it('returns an Immediate, which has ref, unref and hasRef and none of a Timeout\'s other members', () => {
      const { target } = install()
      const handle = target.setImmediate?.(() => {})

      expect(typeof handle).toBe('object')
      expect(handle?.hasRef()).toBe(true)
      expect(handle?.unref()).toBe(handle)
      expect(handle?.hasRef()).toBe(false)
      expect(handle?.ref()).toBe(handle)
      expect(handle?.hasRef()).toBe(true)
      // @ts-expect-error an Immediate cannot be refreshed
      void handle?.refresh
      expect((handle as unknown as { refresh?: unknown }).refresh).toBeUndefined()

      if (handle !== undefined) target.clearImmediate?.(handle)
    })
  })

  describe('process.emitWarning', () => {
    it('wraps a string warning in an Error and reports it, defaulting the name to Warning', async () => {
      const { target, reportError } = install()

      target.process?.emitWarning('deprecated thing')
      expect(reportError).not.toHaveBeenCalled() // Node emits 'warning' on a later tick, never inside the call
      await vi.waitFor(() => { expect(reportError).toHaveBeenCalledOnce() })

      const [reported, origin] = reportError.mock.calls[0] as [Error, string]
      expect(origin).toBe('warning')
      expect(reported).toBeInstanceOf(Error)
      expect(reported.message).toBe('deprecated thing')
      expect(reported.name).toBe('Warning')
    })

    it('uses the given type as the reported error name', async () => {
      const { target, reportError } = install()

      target.process?.emitWarning('old API', 'DeprecationWarning')
      await vi.waitFor(() => { expect(reportError).toHaveBeenCalledOnce() })

      const [reported] = reportError.mock.calls[0] as [Error, string]
      expect(reported.name).toBe('DeprecationWarning')
    })

    // Node's documented signature has TWO forms:
    //   emitWarning(warning[, type[, code]][, ctor])
    //   emitWarning(warning[, options])            <- options: {type, code, detail}
    // Only the first was handled. Passing the options form assigned the
    // whole object to error.name, which stringifies to '[object Object]' --
    // a warning that arrives unreadable rather than not at all, which is
    // the quiet-failure mode this file is supposed to be free of.
    it('accepts the options-object form and uses its type as the reported name', async () => {
      const { target, reportError } = install()

      target.process?.emitWarning('old API', { type: 'DeprecationWarning' })
      await vi.waitFor(() => { expect(reportError).toHaveBeenCalledOnce() })

      const [reported] = reportError.mock.calls[0] as [Error, string]
      expect(reported.name).toBe('DeprecationWarning')
      expect(reported.message).toBe('old API')
    })

    it('carries code and detail from the options object onto the reported error', async () => {
      const { target, reportError } = install()

      target.process?.emitWarning('old API', { type: 'DeprecationWarning', code: 'DEP0001', detail: 'use the new one' })
      await vi.waitFor(() => { expect(reportError).toHaveBeenCalledOnce() })

      const [reported] = reportError.mock.calls[0] as [Error & { code?: string, detail?: string }, string]
      expect(reported.code).toBe('DEP0001')
      expect(reported.detail).toBe('use the new one')
    })

    it('accepts the fully positional form, code included', async () => {
      const { target, reportError } = install()

      target.process?.emitWarning('old API', 'DeprecationWarning', 'DEP0001')
      await vi.waitFor(() => { expect(reportError).toHaveBeenCalledOnce() })

      const [reported] = reportError.mock.calls[0] as [Error & { code?: string }, string]
      expect(reported.name).toBe('DeprecationWarning')
      expect(reported.code).toBe('DEP0001')
    })

    it('defaults the name to Warning when the options object omits type', async () => {
      const { target, reportError } = install()

      target.process?.emitWarning('no type given', { code: 'DEP0002' })
      await vi.waitFor(() => { expect(reportError).toHaveBeenCalledOnce() })

      const [reported] = reportError.mock.calls[0] as [Error, string]
      expect(reported.name).toBe('Warning')
    })

    it('passes an Error warning through unchanged, ignoring type', async () => {
      const { target, reportError } = install()
      const warning = new Error('already an error')
      warning.name = 'CustomWarning'

      target.process?.emitWarning(warning, 'DeprecationWarning')
      await vi.waitFor(() => { expect(reportError).toHaveBeenCalledOnce() })

      expect(reportError).toHaveBeenCalledExactlyOnceWith(warning, 'warning')
      expect(warning.name).toBe('CustomWarning') // untouched, not overwritten by type
    })

    it('runs a \'warning\' listener after the calling code, on a later tick, as Node does', async () => {
      const { target } = install()
      const seen: string[] = []
      target.process?.on('warning', () => { seen.push('listener') })

      target.process?.emitWarning('later')
      seen.push('after the call')
      await vi.waitFor(() => { expect(seen).toEqual(['after the call', 'listener']) })
    })
  })
})

describe('the descriptors it installs', () => {
  // ADR-0021: these stand in for Node globals, so each carries the descriptor
  // the platform gives its own and an app can replace, wrap or shadow it.
  // They are plain assignments for exactly that reason. What this guards is
  // someone later "hardening" one into a locked defineProperty, which would
  // kill any bundle that ponyfills it -- mid-evaluation, naming no cause.
  // scripts/check-page-globals.mjs catches that in the source text; this
  // catches it in the behaviour, which is the half a text scan cannot see.
  it.each(['process', 'global', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate'] as const)('installs %s as a property an app can replace', (name) => {
    const { target } = install()

    expect(Object.getOwnPropertyDescriptor(target, name)).toMatchObject({
      writable: true,
      configurable: true,
      enumerable: true
    })
  })
})

describe('installGlobals -- serialisation safety', () => {
  // installGlobals is handed to contextBridge.executeInMainWorld, which
  // serialises it with Function.prototype.toString() and re-evaluates that
  // text alone in the page. A reference to anything outside its own body
  // compiles, typechecks and passes every other test in this file -- Node
  // resolves the module scope -- then throws ReferenceError in a real page,
  // where the injection silently never happens and the app sees no `process`
  // or `setImmediate` at all. Both siblings already guard this
  // (main-world-socket.test.ts's P-F6, routed/tests/fetch.test.ts's own); this file
  // did not, and globals.ts holds no module-level value today only because
  // nothing had yet stopped one appearing.
  const source = installGlobals.toString()

  it('pulls in nothing at runtime', () => {
    expect(source).not.toMatch(/\brequire\s*\(/)
    expect(source).not.toMatch(/\bimport\s*\(/)
  })

  it('runs against only the main-world globals it is entitled to', () => {
    // Deliberately weaker than main-world-socket.test.ts's P-F6, which pulls
    // installOrivon out of the SHIPPED bundle and so also catches a bundler
    // rename. This reads the per-module copy, which is what catches the
    // mistake actually available here: naming a module-level const.
    const factory = new Function(
      'queueMicrotask', 'setTimeout', 'clearTimeout',
      `"use strict";\nreturn ${source};`
    )
    const reconstructed = factory(queueMicrotask, setTimeout, clearTimeout) as typeof installGlobals

    const target: GlobalsTarget = {}
    expect(() => { reconstructed({ reportError: vi.fn<GlobalsErrorReporter>(), ...PATHS }, target) }).not.toThrow()
    expect(typeof target.setImmediate).toBe('function')
    expect(typeof target.process?.nextTick).toBe('function')
    // The handles' classes and the tables behind them live inside the body too, so they come through the same text.
    const timer = target.setTimeout?.(() => {}, 60_000)
    expect(timer?.unref()).toBe(timer)
    expect(timer?.hasRef()).toBe(false)
    target.clearTimeout?.(timer)
    const immediate = target.setImmediate?.(() => {})
    expect(immediate?.unref()).toBe(immediate)
    target.clearImmediate?.(immediate)
  })

  // A host that bundles this file for a target below ES2022 (Vite's default build target is ES2020) lowers a class field to
  // a helper it puts outside the function, which the page then evaluates alone: the page would get no `process` at all.
  it('stands alone when a host bundles it for es2020, which has no class fields', async () => {
    const built = await esbuild.build({
      entryPoints: [fileURLToPath(new URL('../globals.ts', import.meta.url))], bundle: true, platform: 'neutral', format: 'iife',
      globalName: 'Lowered', target: 'es2020', write: false, logLevel: 'silent'
    })
    const lowered = new Function(`${built.outputFiles[0]?.text ?? ''}\nreturn Lowered`)() as { installGlobals: typeof installGlobals }
    const alone = new Function(`return (${lowered.installGlobals.toString()})`)() as typeof installGlobals
    const target: GlobalsTarget = {}
    expect(() => { alone({ reportError: vi.fn<GlobalsErrorReporter>(), ...PATHS }, target) }).not.toThrow()
    const process = target.process as NonNullable<GlobalsTarget['process']>
    // The members the class fields held: both stdio stand-ins, and the flag set whose internal slot is a symbol-keyed field.
    const stdout = process.stdout as unknown as Record<string, unknown>
    const stdin = process.stdin as unknown as Record<string, unknown>
    expect(Object.keys(stdout)).toEqual(expect.arrayContaining(['fd', 'readable', 'autoClose', '_type', '_isStdio']))
    expect([stdout['fd'], stdout['readable'], stdout['autoClose'], stdout['_type'], stdout['_isStdio']]).toEqual([1, false, false, 'fs', true])
    expect([stdin['fd'], stdin['readable']]).toEqual([0, true])
    expect(process.allowedNodeEnvironmentFlags.has('--max-old-space-size')).toBe(true)
    expect(typeof target.setImmediate).toBe('function')
  })
})
