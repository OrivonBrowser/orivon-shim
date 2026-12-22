// The support table's notes on the file dialogs say what the synchronous `fs` calls do with a picked path
// (shim-electron/picked-paths.ts). This file runs every one of them on a picked file and folder and holds the note
// to the answers: which calls refuse, and that the note names them (support.json says it as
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

/** The `*Sync` calls that take a file descriptor, which are not asked about a path. */
const BY_DESCRIPTOR = new Set([
  'closeSync', 'readSync', 'writeSync', 'fstatSync', 'fchmodSync', 'fchownSync', 'fdatasyncSync', 'fsyncSync', 'ftruncateSync',
  'futimesSync', 'readvSync', 'writevSync'
])

/** The calls the note says a pick refuses, with the forms of theirs `fs` also has. */
const NAMED = ['chmodSync', 'lchmodSync', 'chownSync', 'lchownSync', 'linkSync', 'statfsSync', 'utimesSync', 'lutimesSync', 'mkdtempSync', 'mkdtempDisposableSync']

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

const refused = (answers: Record<string, Answer>): string[] =>
  Object.entries(answers).filter(([, answer]) => answer === 'ENOSYS').map(([name]) => name)

const bytes = new TextEncoder().encode('x')

describe('the synchronous calls on a picked path', () => {
  it('refuse on a picked file only the calls the note names', async () => {
    installPageTwin()
    const { holdPickedFile } = await import('../../../shim-electron/picked-sync.js')
    const file = await holdPickedFile(createFakeFileHandle(bytes).handle, 'a.txt', () => {})
    const answers = await syncAnswers(file)
    expect(answers.readFileSync).toBe('answers a value')
    expect(answers.symlinkSync).toBe('answers EPERM')
    expect(refused(answers).filter((name) => !NAMED.includes(name))).toEqual([])
  })

  it('and on a folder the person picked', async () => {
    installPageTwin()
    const { holdPickedDirectory } = await import('../../../shim-electron/picked-sync.js')
    const folder = await holdPickedDirectory(createFakeDirectoryHandle().handle, () => {})
    expect(refused(await syncAnswers(folder)).filter((name) => !NAMED.includes(name))).toEqual([])
  })
})

describe('the notes of the file dialogs', () => {
  const table = JSON.parse(readFileSync(fileURLToPath(new URL('../../support.json', import.meta.url)), 'utf8')) as SupportTable
  const noteOf = (member: string): string =>
    table.modules.find((module) => module.name === 'electron.dialog')?.rows.find((row) => row.members.includes(member))?.note ?? ''

  it('say the synchronous calls work on a pick, their limits, and which refuse', () => {
    const note = noteOf('showOpenDialog')
    expect(note).toMatch(/synchronously too/)
    expect(note).toMatch(/64 MiB/)
    for (const name of ['chmodSync', 'chownSync', 'linkSync', 'statfsSync', 'fs.watch']) expect(note).toContain(`\`${name}\``)
    expect(noteOf('showSaveDialog')).toMatch(/`writeFileSync` returns at once/)
    for (const member of ['showSaveDialog', 'showSaveDialogSync']) expect(noteOf(member)).not.toContain('ENOSYS')
  })
})
