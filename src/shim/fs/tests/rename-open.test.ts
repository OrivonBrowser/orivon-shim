// A rename past files the app holds open, on the system the page says it runs on: Linux moves them, Windows refuses, and
// there the shim moves the open file aside or gives a folder's files back first. The answers are Node's on Linux either way.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeDirectoryHandle } from '../../tests/support/fake-directory-handle.js'
import { windowsRules } from '../../tests/support/windows-host.js'
import { loadShim, rejectionOf, unloadShim } from './support/shim-on-disk.js'

afterEach(async () => {
  vi.unstubAllGlobals()
  await unloadShim()
})

async function on (system: 'Linux x86_64' | 'Win32') {
  vi.stubGlobal('navigator', { platform: system })
  const loaded = await loadShim()
  const rules = system === 'Win32' ? windowsRules((globalThis as unknown as { orivon: { fs: Parameters<typeof windowsRules>[0] } }).orivon.fs) : undefined
  return { ...loaded, rules }
}

const text = async (handle: { read: (b: Uint8Array, o: number, l: number, p: number) => Promise<{ bytesRead: number }> }): Promise<string> => {
  const bytes = new Uint8Array(32)
  const { bytesRead } = await handle.read(bytes, 0, 32, 0)
  return new TextDecoder().decode(bytes.subarray(0, bytesRead))
}

describe.each(['Linux x86_64', 'Win32'] as const)('rename with files open, on %s', (system) => {
  // A Windows disk under the Linux case would refuse what the case says Linux does.
  const hostCannot = system === 'Linux x86_64' && process.platform === 'win32'

  it.skipIf(hostCannot)('moves a folder with an open file in it, and the file is still the one read and written', async () => {
    const { fs, rules } = await on(system)
    await fs.promises.mkdir('d')
    await fs.promises.writeFile('d/f', 'one')
    const handle = await fs.promises.open('d/f', 'r+')
    await fs.promises.rename('d', 'e')
    await handle.write('two', 0)
    expect(await text(handle)).toBe('two')
    expect(await fs.promises.readFile('e/f', 'utf8')).toBe('two')
    await handle.close()
    expect(rules?.heldOpen() ?? []).toEqual([])
  })

  it.skipIf(hostCannot)('renames a file onto an open one, which the open descriptor still reads', async () => {
    const { fs } = await on(system)
    await fs.promises.writeFile('old', 'old bytes')
    await fs.promises.writeFile('new', 'new bytes')
    const handle = await fs.promises.open('old', 'r')
    await fs.promises.rename('new', 'old')
    expect(await fs.promises.readFile('old', 'utf8')).toBe('new bytes')
    expect(await text(handle)).toBe('old bytes')
    expect(await fs.promises.readdir('.')).toEqual(['old'])
    await handle.close()
  })

  it.skipIf(hostCannot)('opens a file made with w again without emptying it', async () => {
    const { fs } = await on(system)
    await fs.promises.mkdir('d')
    const handle = await fs.promises.open('d/f', 'w+')
    await handle.write('kept', 0)
    await fs.promises.rename('d', 'e')
    expect(await text(handle)).toBe('kept')
    await handle.close()
  })

  it('does the same in a picked folder', async () => {
    const { fs } = await on(system)
    const { registerPickedDirectory } = await import('../../../shim-electron/picked-paths.js')
    const fake = createFakeDirectoryHandle()
    fake.put('old', 'old bytes')
    fake.put('new', 'new bytes')
    if (system === 'Win32') windowsRules(fake.handle)
    const folder = registerPickedDirectory(fake.handle)
    const handle = await fs.promises.open(`${folder}/old`, 'r')
    await fs.promises.rename(`${folder}/new`, `${folder}/old`)
    expect(new TextDecoder().decode(fake.bytes('old'))).toBe('new bytes')
    await handle.close()
  })
})

it('passes on a refusal that no open file explains', async () => {
  const { fs } = await on('Win32')
  await fs.promises.writeFile('a', 'a')
  const files = (globalThis as unknown as { orivon: { fs: { rename: unknown } } }).orivon.fs
  files.rename = async () => { throw Object.assign(new Error('the filesystem operation failed'), { code: 'denied', platformCode: 'EACCES' }) }
  expect(await rejectionOf(async () => { await fs.promises.rename('a', 'b') })).toMatchObject({ code: 'denied' })
})
