import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrivonShimError } from '../../errors.js'
import { splitCommand } from '../command-line.js'
import { loadProgram, programUrls } from '../program.js'

const ORIGIN = 'https://app.test'
const WASM = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])
const ELF = new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0])

function serve (files: Record<string, Uint8Array<ArrayBuffer>>): ReturnType<typeof vi.fn> {
  const fetchStub = vi.fn(async (url: string) => {
    const bytes = files[new URL(url).pathname]
    return bytes === undefined ? new Response(null, { status: 404 }) : new Response(bytes)
  })
  vi.stubGlobal('fetch', fetchStub)
  return fetchStub
}

afterEach(() => { vi.unstubAllGlobals() })

describe('programUrls', () => {
  it('looks for the program at its path on the app\'s origin, then with .wasm added', () => {
    expect(programUrls('/bin/tool', ORIGIN)).toEqual([`${ORIGIN}/bin/tool`, `${ORIGIN}/bin/tool.wasm`])
    expect(programUrls('tool', ORIGIN)).toEqual([`${ORIGIN}/tool`, `${ORIGIN}/tool.wasm`])
    expect(programUrls('/bin/tool.wasm', ORIGIN)).toEqual([`${ORIGIN}/bin/tool.wasm`])
  })

  it('names nothing on another origin', () => {
    expect(programUrls('//elsewhere.test/tool', ORIGIN)).toEqual([])
  })
})

describe('loadProgram', () => {
  it('compiles a WebAssembly program found under its .wasm name, and fetches it once', async () => {
    const fetchStub = serve({ '/bin/cached.wasm': WASM })
    expect((await loadProgram('/bin/cached', [], ORIGIN)) as { kind: string, module: unknown }).toMatchObject({ kind: 'core', module: expect.any(WebAssembly.Module) })
    await loadProgram('/bin/cached', [], ORIGIN)
    expect(fetchStub.mock.calls.filter(([url]) => String(url).endsWith('cached.wasm'))).toHaveLength(1)
  })

  it('has a second asker wait for the first, for a program that is still compiling', async () => {
    // A module that imports a shared memory is the WASIX host's: `env.memory`, one page, at most two.
    const shared = new Uint8Array([...WASM, 2, 16, 1, 3, 101, 110, 118, 6, 109, 101, 109, 111, 114, 121, 2, 3, 1, 2])
    const fetchStub = serve({ '/bin/twice.wasm': shared })
    const first = loadProgram('/bin/twice.wasm', [], ORIGIN)
    // Late enough that the module is compiling, early enough that it is not compiled.
    await new Promise((resolve) => queueMicrotask(() => resolve(undefined)))
    const second = loadProgram('/bin/twice.wasm', [], ORIGIN)
    expect((await Promise.all([first, second])).map((program) => program.kind)).toEqual(['threaded', 'threaded'])
    expect(fetchStub.mock.calls.filter(([url]) => String(url).endsWith('twice.wasm'))).toHaveLength(1)
  })

  it('refuses a native program by name, as ENOEXEC', async () => {
    serve({ '/bin/native': ELF })
    await expect(loadProgram('/bin/native', ['-v'], ORIGIN)).rejects.toMatchObject({
      code: 'ENOEXEC', syscall: 'spawn /bin/native', path: '/bin/native', spawnargs: ['-v'], reason: 'excluded'
    })
  })

  it('is ENOENT for a program that is not there, as Node reports a missing one', async () => {
    serve({})
    await expect(loadProgram('git', ['--version'], ORIGIN)).rejects.toMatchObject({ code: 'ENOENT', errno: -2, message: 'spawn git ENOENT' })
  })

  it('is EACCES for a program on another origin, and ENOEXEC for bytes that are not valid WebAssembly', async () => {
    serve({ '/bin/broken.wasm': new Uint8Array([0x00, 0x61, 0x73, 0x6d, 9, 9, 9, 9]) })
    await expect(loadProgram('//elsewhere.test/tool', [], ORIGIN)).rejects.toMatchObject({ code: 'EACCES' })
    await expect(loadProgram('/bin/broken.wasm', [], ORIGIN)).rejects.toMatchObject({ code: 'ENOEXEC' })
  })
})

describe('splitCommand', () => {
  it('splits words and honours quotes and backslashes, as a shell splits a simple command', () => {
    expect(splitCommand('git  clone "a b" \'c d\' e\\ f')).toEqual(['git', 'clone', 'a b', 'c d', 'e f'])
    expect(splitCommand('say "quote \\" inside"')).toEqual(['say', 'quote " inside'])
    expect(splitCommand('empty ""')).toEqual(['empty', ''])
    expect(splitCommand('issue#42 "#quoted"')).toEqual(['issue#42', '#quoted'])
  })

  it('refuses by name a command that needs a shell: pipes, redirects, variables, globs', () => {
    for (const command of ['a | b', 'a > out', 'echo $HOME', 'ls *.txt', 'a && b', 'echo "$HOME"', 'unterminated "quote', 'tool --flag # a comment']) {
      expect(() => splitCommand(command)).toThrow(OrivonShimError)
    }
  })
})
