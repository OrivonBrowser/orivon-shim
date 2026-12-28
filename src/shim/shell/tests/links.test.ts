// The shell's own commands and symbolic links in the folders they work on, beside what GNU's tools do with them.

import { readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { exec } from '../../child-process/index.js'
import fsp from '../../fs/promises.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'

let disk: RealDiskFs

beforeEach(async () => {
  disk = await createRealDiskFs()
  vi.stubGlobal('location', { origin: 'https://app.test' })
  vi.stubGlobal('orivon', disk.orivon as Orivon)
  vi.stubGlobal('fetch', async () => new Response(null, { status: 404 }))
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await disk.cleanup()
})

const run = async (line: string): Promise<{ stdout: string, stderr: string, code: number }> => await new Promise((done) => {
  exec(line, { cwd: '/orivon/app', env: { PATH: '/usr/bin:/bin' } }, (error, stdout, stderr) => { done({ stdout: String(stdout), stderr: String(stderr), code: Number(error?.code ?? 0) }) })
})
const here = (path: string): string => join(disk.root, path)
const text = async (path: string): Promise<string> => String(await fsp.readFile(`/orivon/app/${path}`, 'utf8'))
const texts = async (...paths: string[]): Promise<string[]> => await Promise.all(paths.map(text))
const isLink = async (path: string): Promise<boolean> => (await fsp.lstat(`/orivon/app/${path}`) as unknown as { isSymbolicLink: () => boolean }).isSymbolicLink()

describe('sed -i and a link', () => {
  beforeEach(async () => {
    writeFileSync(here('kept'), 'kept\n')
    writeFileSync(here('a.js'), 'a\n')
  })

  it('writes the backup in place of a link that has its name', { timeout: 60_000 }, async () => {
    await fsp.symlink('kept', '/orivon/app/a.js.bak')
    expect((await run('sed -i.bak s/a/b/ a.js')).code).toBe(0)
    expect(await texts('a.js', 'a.js.bak', 'kept')).toEqual(['b\n', 'a\n', 'kept\n'])
    expect(await isLink('a.js.bak')).toBe(false)
  })

  it('edits a link as a file of its own and leaves its target', { timeout: 60_000 }, async () => {
    await fsp.symlink('a.js', '/orivon/app/l')
    expect((await run('sed -i s/a/b/ l')).code).toBe(0)
    expect(await texts('l', 'a.js')).toEqual(['b\n', 'a\n'])
    expect(await isLink('l')).toBe(false)
  })

  it.each(['-inodir/*', '-i.bak'])('edits nothing where the backup cannot be made (%s)', { timeout: 60_000 }, async (flag) => {
    await fsp.mkdir('/orivon/app/a.js.bak')
    const ran = await run(`sed '${flag}' s/a/b/ a.js`)
    expect([ran.code, ran.stderr]).toEqual([4, expect.stringMatching(/^sed: cannot rename a\.js: /)])
    expect(await text('a.js')).toBe('a\n')
    expect((await fsp.readdir('/orivon/app')).filter((name) => String(name).startsWith('.sed'))).toEqual([])
  })

  it('keeps the file a suffix of `*` names as its own backup', { timeout: 60_000 }, async () => {
    expect((await run('sed \'-i*\' s/a/b/ a.js')).code).toBe(0)
    expect(await text('a.js')).toBe('b\n')
  })
})

describe('tar -x and links', () => {
  const header = (name: string, type: 'file' | 'symlink' | 'directory', size: number, linkname?: string): { name: string, type: string, size: number, mode: number, mtime: Date, linkname?: string } =>
    ({ name, type, size, mode: 0o644, mtime: new Date(0), ...(linkname === undefined ? {} : { linkname }) })
  const file = (name: string, content: string) => ({ header: header(name, 'file', content.length), data: new TextEncoder().encode(content) })
  const link = (name: string, target: string) => ({ header: header(name, 'symlink', 0, target) })

  async function archive (entries: unknown[]): Promise<void> {
    const engine = await import('../engine.generated.mjs') as unknown as { packTar: (entries: unknown[]) => Promise<Uint8Array> }
    writeFileSync(here('t.tar'), await engine.packTar(entries))
    await fsp.mkdir('/orivon/app/out', { recursive: true })
  }

  beforeEach(() => { writeFileSync(here('kept'), 'kept\n') })

  it.each([['up and out', '..'], ['absolute', '/orivon/app']])('writes nothing through a link of the archive that leads %s', { timeout: 60_000 }, async (_name, to) => {
    await archive([link('up', to), file('up/kept', 'new\n')])
    await run('tar -xf t.tar -C out')
    expect(await text('kept')).toBe('kept\n')
  })

  it('replaces a link at the name of a file or a folder it unpacks', { timeout: 60_000 }, async () => {
    await archive([file('f', 'new\n'), { header: header('d/', 'directory', 0) }, file('d/g', 'g\n')])
    await fsp.symlink('../kept', '/orivon/app/out/f')
    await fsp.symlink('..', '/orivon/app/out/d')
    expect((await run('tar -xf t.tar -C out')).code).toBe(0)
    expect(await texts('out/f', 'out/d/g', 'kept')).toEqual(['new\n', 'g\n', 'kept\n'])
    expect([await isLink('out/f'), await isLink('out/d')]).toEqual([false, false])
  })

  it('makes no hard link to a file through a link that leads out of the folder', { timeout: 60_000 }, async () => {
    await archive([{ header: header('second', 'link' as 'symlink', 0, 'up/kept') }])
    await fsp.symlink('..', '/orivon/app/out/up')
    const ran = await run('tar -xf t.tar -C out')
    expect(ran.code).toBe(2)
    expect(ran.stderr).toContain('tar: second: Cannot hard link to')
    await expect(text('out/second')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('refuses to unpack below a link already there that leads out of the folder', { timeout: 60_000 }, async () => {
    await archive([file('up/kept', 'new\n')])
    await fsp.symlink('..', '/orivon/app/out/up')
    const ran = await run('tar -xf t.tar -C out')
    expect(ran.code).toBe(2)
    expect(ran.stderr).toContain('up/kept')
    expect(await text('kept')).toBe('kept\n')
  })

  it('makes the links that stay inside and, after everything else, those that may not', { timeout: 60_000 }, async () => {
    await archive([file('v1/a', 'a\n'), link('current', 'v1'), file('current/b', 'b\n'), link('bin/a', '../v1/a'), link('abs', '/orivon/app/kept')])
    expect((await run('tar -xf t.tar -C out')).code).toBe(0)
    expect(await texts('out/v1/b', 'out/bin/a', 'out/abs')).toEqual(['b\n', 'a\n', 'kept\n'])
    expect(await Promise.all(['out/current', 'out/bin/a', 'out/abs'].map(isLink))).toEqual([true, true, true])
  })
})

describe('tar -c and links', () => {
  beforeEach(async () => {
    writeFileSync(here('kept'), 'kept\n')
    await fsp.mkdir('/orivon/app/s', { recursive: true })
    await fsp.symlink('../kept', '/orivon/app/s/l')
    await fsp.symlink('gone', '/orivon/app/s/dangling')
    await fsp.symlink('.', '/orivon/app/s/self')
  })

  it('stores a link as a link', { timeout: 60_000 }, async () => {
    expect((await run('tar -cf t.tar s && mkdir out && tar -xf t.tar -C out && readlink out/s/l out/s/dangling out/s/self')).stdout).toBe('../kept\ngone\n.\n')
  })

  it('keeps a target too long for the header', { timeout: 60_000 }, async () => {
    const target = `${'folder/'.repeat(20)}file`
    await fsp.symlink(target, '/orivon/app/s/long')
    expect((await run('tar -cf t.tar s && mkdir out && tar -xf t.tar -C out && readlink out/s/long')).stdout).toBe(`${target}\n`)
  })

  it.each(['-h', '--dereference'])('follows links with %s', { timeout: 60_000 }, async (option) => {
    await fsp.rm('/orivon/app/s/dangling')
    await fsp.rm('/orivon/app/s/self')
    expect((await run(`tar ${option} -cf t.tar s && mkdir out && tar -xf t.tar -C out && cat out/s/l`)).stdout).toBe('kept\n')
    expect(await isLink('out/s/l')).toBe(false)
  })
})

describe('names after --', () => {
  it('are names to ln, whatever they look like', { timeout: 60_000 }, async () => {
    writeFileSync(here('b'), 'kept\n')
    expect((await run('ln -- -f b')).code).not.toBe(0)
    expect(await text('b')).toBe('kept\n')
    writeFileSync(here('-f'), 'dash\n')
    expect((await run('ln -- -f c')).code).toBe(0)
    expect(await text('c')).toBe('dash\n')
  })

  it('make sed copy nothing', { timeout: 60_000 }, async () => {
    writeFileSync(here('a'), 'a\n')
    expect((await run('sed -n -- p a -i.bak')).code).not.toBe(0)
    expect(readdirSync(disk.root)).toEqual(['a'])
  })
})

describe('tar -x and a file with two names', () => {
  it('unpacks over one name as GNU tar does, leaving the other as it was', { timeout: 60_000 }, async () => {
    writeFileSync(here('b'), 'new\n')
    writeFileSync(here('kept'), 'kept\n')
    const ran = await run('tar -cf t.tar b && mkdir out && cp kept out/a && ln out/a out/b && tar -xf t.tar -C out')
    expect([ran.code, ran.stderr]).toEqual([0, ''])
    expect(await texts('out/a', 'out/b')).toEqual(['kept\n', 'new\n'])
  })
})
