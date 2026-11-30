// The guard's own tests. It exists so a link written for another tree does not ship as a dead one, and the ways
// one slips past a loose check -- a link in a code fence, an anchor on a file, a reference definition, a target
// that only leaves the repository by `..` -- each get a test of their own.
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkLinks, linkTargets, markdownFiles } from '../check-links.mjs'

/** A folder holding exactly the given files. */
const tree = (files: Record<string, string>): string => {
  const root = mkdtempSync(join(tmpdir(), 'orivon-links-'))
  for (const [name, body] of Object.entries(files)) {
    const full = join(root, name)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, body)
  }
  return root
}

const check = (files: Record<string, string>) => {
  const root = tree(files)
  return checkLinks(root, Object.keys(files).filter((f) => f.endsWith('.md')))
}

describe('what resolves', () => {
  it('passes a link to a sibling file, a parent file and a folder', () => {
    expect(check({
      'README.md': '[a](docs/a.md) and [dir](docs/) and [dir](docs)',
      'docs/a.md': '[up](../README.md) [peer](b.md) [self](a.md)',
      'docs/b.md': ''
    })).toEqual({ ok: true, broken: [] })
  })

  it('passes URLs, mail links and same-page anchors', () => {
    expect(check({
      'README.md': '[x](https://example.com/a.md) [y](mailto:a@b.c) [z](#heading) [w](HTTP://EXAMPLE.COM/../x)'
    }).ok).toBe(true)
  })

  it('ignores a fragment, a query and a title on a file link', () => {
    expect(check({
      'README.md': '[a](a.md#top) [b](a.md?x=1) [c](a.md "the title") [d](<a.md>) [e](./a.md#x)',
      'a.md': ''
    }).ok).toBe(true)
  })

  it('reads a percent-encoded name', () => {
    expect(check({ 'README.md': '[a](a%20b.md)', 'a b.md': '' }).ok).toBe(true)
  })

  it('reads a root-absolute link from the repository root', () => {
    expect(check({ 'docs/x.md': '[a](/README.md)', 'README.md': '' }).ok).toBe(true)
  })
})

describe('what fails', () => {
  it('fails on a missing file, naming the file, the line and the path', () => {
    expect(check({ 'docs/a.md': 'one\n\n[gone](missing.md)' })).toEqual({
      ok: false,
      broken: [{ file: 'docs/a.md', line: 3, target: 'missing.md', reason: 'names a missing file (docs/missing.md)' }]
    })
  })

  it('fails on a link that leaves the repository, even when the target exists there', () => {
    const root = tree({ 'repo/docs/a.md': '[out](../../outside.md)', 'outside.md': '' })
    const result = checkLinks(join(root, 'repo'), ['docs/a.md'])
    expect(result.broken).toEqual([
      { file: 'docs/a.md', line: 1, target: '../../outside.md', reason: 'leaves the repository' }
    ])
  })

  it('fails on a reference definition and on an image', () => {
    const result = check({ 'README.md': '![pic](pic.png)\n\n[ref]: ../up.md\n' })
    expect(result.broken.map((b) => [b.line, b.target])).toEqual([[1, 'pic.png'], [3, '../up.md']])
  })

  it('fails on a folder that is not there', () => {
    expect(check({ 'README.md': '[d](nothing/)' }).ok).toBe(false)
  })

  it('reports every broken link of a line', () => {
    expect(check({ 'README.md': '[a](a.md) [b](b.md)' }).broken).toHaveLength(2)
  })
})

describe('what it does not read', () => {
  it('skips fenced code of either fence', () => {
    expect(check({
      'README.md': '```md\n[a](a.md)\n```\n\n~~~\n[b](b.md)\n~~~\n\n````\n```\n[c](c.md)\n```\n````\n'
    }).ok).toBe(true)
  })

  it('reads on after a fence closes', () => {
    expect(check({ 'README.md': '```\nx\n```\n[a](a.md)' }).broken).toHaveLength(1)
  })

  it('skips an inline code span, but not the link around one', () => {
    const result = check({ 'README.md': 'Write `[a](a.md)` or ``[b](b.md)`` as [`code`](c.md).' })
    expect(result.broken.map((b) => b.target)).toEqual(['c.md'])
  })

  it('skips the files SOURCE.json records as copied from Orivon', () => {
    const files = {
      'SOURCE.json': JSON.stringify({ files: { 'src/contracts/README.md': 'sha256:0' } }),
      'src/contracts/README.md': '[a](../../docs/a.md)',
      'README.md': '[b](b.md)'
    }
    const root = tree(files)
    const result = checkLinks(root, ['src/contracts/README.md', 'README.md'])
    expect(result.broken.map((b) => b.file)).toEqual(['README.md'])
  })
})

describe('linkTargets', () => {
  it('numbers lines from 1 and reads CRLF text', () => {
    expect(linkTargets('a\r\n[x](x.md)\r\n')).toEqual([{ line: 2, target: 'x.md' }])
  })
})

describe('markdownFiles', () => {
  it('lists tracked and untracked Markdown files, and leaves ignored ones out', () => {
    const root = tree({ 'a.md': '', 'sub/b.md': '', 'c.txt': '', 'ignored/d.md': '', '.gitignore': 'ignored/\n' })
    execFileSync('git', ['init', '-q'], { cwd: root })
    execFileSync('git', ['add', 'a.md', '.gitignore'], { cwd: root })
    expect(markdownFiles(root).sort()).toEqual(['a.md', 'sub/b.md'])
  })
})
