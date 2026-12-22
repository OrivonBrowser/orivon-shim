// The support table's note on `dialog.showOpenDialog` says what the synchronous `fs` calls do with a picked path
// (shim-electron/picked-paths.ts). This file runs every one of them on a picked file and folder and holds the note
// to the answers: which calls answer, which throw `ENOSYS`, and that the note names them (support.json says it as
// shim-electron/support-rows/dialog.ts writes it).

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import type { SupportTable } from '../../support-table.js'
import { createFakeDirectoryHandle } from '../../tests/support/fake-directory-handle.js'
import { createFakeFileHandle } from '../../tests/support/fake-file-handle.js'
import { withNoLinksOrivon } from '../../tests/support/link-table.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

const SYNCHRONOUS = Symbol.for('orivon.synchronous')

afterEach(() => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
})

/** The page's own synchronous twin: every call on it fails, so a call that reaches it shows as `wire`. */
function installPageTwin (): void {
  const wire = (): never => { throw new Error('reached the synchronous wire') }
  const twin = { stat: wire, readFile: wire, writeFile: wire, mkdir: wire, readdir: wire, rm: wire, rename: wire }
  ;(globalThis as GlobalWithOrivon).orivon = withNoLinksOrivon({ fs: { readFileSync: wire }, [SYNCHRONOUS]: { fs: twin } } as unknown as Orivon)
}

/** The `*Sync` calls that take a file descriptor: `openSync` of a pick throws, so no descriptor ever names one. */
const BY_DESCRIPTOR = new Set([
  'closeSync', 'readSync', 'writeSync', 'fstatSync', 'fchmodSync', 'fchownSync', 'fdatasyncSync', 'fsyncSync', 'ftruncateSync',
  'futimesSync', 'readvSync', 'writevSync'
])

type Answer = 'ENOSYS' | 'named refusal' | `answers ${string}`

/** What one call does with a picked path: `ENOSYS`, the refusal of an `fs` member the shim has not built (it names the member), or an answer. */
function answerOf (call: () => unknown): Answer {
  try {
    const value = call()
    return `answers ${typeof value === 'boolean' ? String(value) : 'a value'}`
  } catch (error) {
    const { code, message } = error as { code?: string, message?: string }
    if (code === 'ENOSYS') return 'ENOSYS'
    if (code === undefined && /not implemented/.test(message ?? '')) return 'named refusal'
    return `answers ${code ?? String(message)}`
  }
}

/** Every path-based `*Sync` member of `fs` run on `target`, with the arguments Node's own signature takes. */
async function syncAnswers (target: string): Promise<Record<string, Answer>> {
  const fs = await import('../fs.js') as unknown as Record<string, (...args: unknown[]) => unknown>
  const names = Object.keys(fs).filter((name) => name.endsWith('Sync') && !BY_DESCRIPTOR.has(name)).sort()
  const argumentsOf = (name: string): unknown[] => {
    if (name === 'writeFileSync' || name === 'appendFileSync') return [target, 'x']
    if (['renameSync', 'copyFileSync', 'cpSync', 'linkSync'].includes(name)) return [target, `${target}2`]
    if (name === 'symlinkSync') return ['elsewhere', target]
    if (name === 'chmodSync' || name === 'lchmodSync') return [target, 0o644]
    if (name === 'utimesSync' || name === 'lutimesSync') return [target, 1, 1]
    if (name === 'chownSync' || name === 'lchownSync') return [target, 0, 0]
    if (name === 'mkdtempSync' || name === 'mkdtempDisposableSync') return [`${target}-`]
    return [target]
  }
  return Object.fromEntries(names.map((name) => [name, answerOf(() => fs[name]?.(...argumentsOf(name)))]))
}

const notENOSYS = (answers: Record<string, Answer>): Record<string, Answer> =>
  Object.fromEntries(Object.entries(answers).filter(([, answer]) => answer !== 'ENOSYS' && answer !== 'named refusal'))

describe('the synchronous calls on a picked path', () => {
  it('throw ENOSYS or name an fs member the shim lacks, except existsSync, linkSync, readlinkSync and symlinkSync, on a file the person picked', async () => {
    installPageTwin()
    const { registerPickedFile } = await import('../../../shim-electron/picked-paths.js')
    const file = registerPickedFile(createFakeFileHandle(new TextEncoder().encode('x')).handle, 'a.txt')
    const answers = await syncAnswers(file)
    expect(answers.readFileSync).toBe('ENOSYS')
    expect(answers.copyFileSync).toBe('ENOSYS')
    expect(answers.mkdtempSync).toBe('ENOSYS')
    expect(notENOSYS(answers)).toEqual({ existsSync: 'answers true', linkSync: 'answers EXDEV', readlinkSync: 'answers EINVAL', symlinkSync: 'answers EPERM' })
  })

  it('and on a folder the person picked, the same four', async () => {
    installPageTwin()
    const { registerPickedDirectory } = await import('../../../shim-electron/picked-paths.js')
    const folder = registerPickedDirectory(createFakeDirectoryHandle().handle)
    expect(notENOSYS(await syncAnswers(folder))).toEqual({ existsSync: 'answers true', linkSync: 'answers EXDEV', readlinkSync: 'answers EINVAL', symlinkSync: 'answers EPERM' })
    expect(notENOSYS(await syncAnswers(`${folder}/inside.txt`))).toEqual({ existsSync: 'answers false', symlinkSync: 'answers EPERM' })
  })

  it('answer for a pick that is gone as they do for a path that is not there', async () => {
    installPageTwin()
    await import('../../../shim-electron/picked-paths.js')
    expect(notENOSYS(await syncAnswers('/orivon/picked/aaaaaaaaaaaaaaaaaaaaaaaa/a.txt'))).toEqual({
      existsSync: 'answers false', linkSync: 'answers EXDEV', readlinkSync: 'answers ENOENT', symlinkSync: 'answers EPERM'
    })
  })
})

describe('the notes of dialog.showOpenDialog and dialog.showSaveDialog', () => {
  const table = JSON.parse(readFileSync(fileURLToPath(new URL('../../support.json', import.meta.url)), 'utf8')) as SupportTable
  const noteOf = (member: string): string =>
    table.modules.find((module) => module.name === 'electron.dialog')?.rows.find((row) => row.members.includes(member))?.note ?? ''

  it('say the asynchronous calls serve a pick, the synchronous ones throw ENOSYS, and which three answer', () => {
    const note = noteOf('showOpenDialog')
    expect(note).toMatch(/asynchronous `fs` calls read and write/)
    expect(note).toMatch(/synchronous ones throw `ENOSYS`/)
    expect(note).toMatch(/`existsSync`/)
    expect(note).toMatch(/`readlinkSync`/)
    expect(note).toMatch(/`symlinkSync`/)
  })

  it('say of the path a save answers that the asynchronous calls write it', () => {
    expect(noteOf('showSaveDialog')).toMatch(/stand-in path that the asynchronous `fs` calls write/)
  })
})
