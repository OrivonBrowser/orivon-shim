import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { checkContracts, syncContracts } from '../sync-contracts.mjs'

const scratch: string[] = []
const temp = (name: string): string => {
  const dir = mkdtempSync(join(tmpdir(), `orivon-shim-${name}-`))
  scratch.push(dir)
  return dir
}
afterAll(() => { for (const dir of scratch) rmSync(dir, { recursive: true, force: true }) })

const IDENTITY = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' }
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...IDENTITY } }).trim()

/** An Orivon-shaped checkout whose `origin/main` is its HEAD, and a function that commits files onto it. */
function orivon (): { dir: string, commit: (files: Record<string, string | null>) => string } {
  const dir = temp('orivon')
  git(dir, 'init', '-q', '-b', 'main')
  return {
    dir,
    commit (files) {
      for (const [name, body] of Object.entries(files)) {
        const path = join(dir, name)
        if (body === null) rmSync(path)
        else { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, body) }
      }
      git(dir, 'add', '-A')
      git(dir, 'commit', '-q', '-m', 'change')
      git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
      return git(dir, 'rev-parse', 'HEAD')
    }
  }
}

const files = (dir: string): string[] => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(dir.length + 1).replaceAll('\\', '/')).sort()

describe('syncContracts', () => {
  it('copies the contracts of a merged commit without their tests, and records their hashes', () => {
    const source = orivon()
    const first = source.commit({ 'src/contracts/a.ts': 'export const a = 1\n', 'src/contracts/tests/a.test.ts': 'test\n', 'src/other.ts': 'x\n' })
    const root = temp('root')
    const result = syncContracts(root, source.dir, undefined)
    expect(result.commit).toBe(first)
    expect(files(root)).toEqual(['SOURCE.json', 'src/contracts/a.ts'])
    const record = JSON.parse(readFileSync(join(root, 'SOURCE.json'), 'utf8'))
    expect(record.commit).toBe(first)
    expect(Object.keys(record.files)).toEqual(['src/contracts/a.ts'])
    expect(checkContracts(root)).toEqual({ ok: true, problems: [] })
  })

  it('removes a file the commit no longer has, and copies at a named ancestor', () => {
    const source = orivon()
    const first = source.commit({ 'src/contracts/a.ts': '1\n', 'src/contracts/b.ts': '2\n' })
    source.commit({ 'src/contracts/b.ts': null, 'src/contracts/c.ts': '3\n' })
    const root = temp('root')
    syncContracts(root, source.dir, undefined)
    expect(files(root)).toEqual(['SOURCE.json', 'src/contracts/a.ts', 'src/contracts/c.ts'])
    expect(syncContracts(root, source.dir, first.slice(0, 10)).removed).toEqual(['c.ts'])
    expect(files(root)).toEqual(['SOURCE.json', 'src/contracts/a.ts', 'src/contracts/b.ts'])
  })

  it('refuses a commit that is not an ancestor of origin/main', () => {
    const source = orivon()
    source.commit({ 'src/contracts/a.ts': '1\n' })
    git(source.dir, 'checkout', '-q', '-b', 'side')
    const side = source.commit({ 'src/contracts/a.ts': 'side\n' })
    git(source.dir, 'update-ref', 'refs/remotes/origin/main', 'main')
    expect(() => syncContracts(temp('root'), source.dir, side)).toThrow(/not an ancestor of origin\/main/)
  })

  it('refuses a name that is no commit', () => {
    const source = orivon()
    source.commit({ 'src/contracts/a.ts': '1\n' })
    expect(() => syncContracts(temp('root'), source.dir, 'deadbeef')).toThrow(/is not a commit/)
  })
})

describe('checkContracts', () => {
  const synced = (): string => {
    const source = orivon()
    source.commit({ 'src/contracts/a.ts': '1\n', 'src/contracts/b.ts': '2\n' })
    const root = temp('root')
    syncContracts(root, source.dir, undefined)
    return root
  }

  it('names an edited, a missing and an extra file', () => {
    const root = synced()
    writeFileSync(join(root, 'src/contracts/a.ts'), 'edited\n')
    rmSync(join(root, 'src/contracts/b.ts'))
    writeFileSync(join(root, 'src/contracts/c.ts'), 'new\n')
    expect(checkContracts(root)).toEqual({
      ok: false,
      problems: ['changed: src/contracts/a.ts', 'missing: src/contracts/b.ts', 'extra: src/contracts/c.ts']
    })
  })

  it('fails when SOURCE.json is absent', () => {
    expect(checkContracts(temp('empty')).ok).toBe(false)
  })
})
