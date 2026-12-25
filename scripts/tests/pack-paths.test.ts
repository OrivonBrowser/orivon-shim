// No file the package ships, and no recording under scripts/data/, holds a path of a developer's computer: in its text, or in the compiled test programs it
// holds deflated in base64, where a compiler writes the path of a source it asserts in.

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { inflateRawSync } from 'node:zlib'
import { expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))

/**
 * Home folders that are no developer's: a toolchain's placeholder (`user`, `web_user`), the builders of Node's own
 * TypeScript stripper (`node`, `.cargo`), and the account of the machine that builds the C library of the test programs.

 * Each alternative begins with a fixed text: one that begins with a run of letters takes seconds for each megabyte.
 */
const PATH = /orivon-heavy-tmp[\w.-]*|\/home\/(?!user\b|web_user\b|node\b|\.cargo\b|orv\/)[\w.-]+\/|\/Users\/[\w.-]+\/|[A-Za-z]:\\+Users\\+[\w.-]+/

/** What `package.json`'s `files` ships of the checkout's own files (`dist/` is built from `src/`), and the recordings. */
const shipped = (file: string): boolean => /^(?:src|docs|scripts\/data)\/|^(?:scripts\/wasix-run\.mjs|README\.md|NOTICE|SOURCE\.json)$/.test(file) && (!/\/tests\//.test(file) || /\/tests\/(?:support|fixtures)\//.test(file))

/** The programs a generated file holds deflated, as text. */
function programs (text: string): string[] {
  // The length is tested after the match: a counted repetition overflows the engine's stack over megabytes.
  return [...text.matchAll(/"([A-Za-z0-9+/]+={0,2})"/g)].flatMap(([, held]) => {
    if (held!.replace(/=+$/, '').length < 1000) return []
    try { return [inflateRawSync(Buffer.from(held!, 'base64')).toString('latin1')] } catch { return [] }
  })
}

it('names no folder of a developer in what it publishes or records', () => {
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 }).split('\0').filter(shipped)
  expect(files.length).toBeGreaterThan(500)
  const found = files.flatMap((file) => {
    const text = readFileSync(`${ROOT}${file}`, 'latin1')
    return [text, ...file.endsWith('.generated.json') ? programs(text) : []].flatMap((each) => PATH.exec(each)?.[0] ?? []).slice(0, 1).map((path) => `${file}: ${path}`)
  })
  expect(found).toEqual([])
}, 60_000)
