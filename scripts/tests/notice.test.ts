// The package's root NOTICE holds the notice of every piece of third-party code the package ships. A collector of
// licences reads a package's root, and a minified bundle drops the comments that hold a notice in a source file, so a
// notice that lives only in a source comment does not reach whoever bundles the package. This test fails when one is
// missing: a LICENSE file below src/ whose text NOTICE lacks, a source file that names a copyright other than the
// package's own and is not covered by a section of NOTICE, a section that names a path the package does not hold, or a
// package.json whose `files` leaves NOTICE out.

import { describe, expect, it } from 'vitest'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
/** The copyright holders of the package's own code: their notice is LICENSE's. */
const OWN_HOLDERS = ['Davide Martinico']
/**
 * Files that hold copies of other files' notices, built from the files a section covers (NOTICE says so): their
 * copyright lines are checked against NOTICE's text, and they need no section of their own.
 */
const BUILT_FROM_COVERED_FILES = new Set(['src/shim/worker/runtime.generated.json', 'src/shim/worker/runtime-wasix.generated.json', 'src/shim/worker/runtime-wasix-window.generated.json', 'src/shim/worker/runtime-notices.generated.js'])
const TEXT_EXTENSIONS = new Set(['.ts', '.js', '.mjs', '.cjs', '.json', '.md', '.txt', '.zstd'])

const squash = (text: string): string => text.replace(/\s+/g, ' ').trim()
const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The files of src/ the package ships, as package.json's `files` says: everything but the tests, whose support files
 * and fixtures are kept. Paths are POSIX, relative to the package root.
 */
function shippedSources (): string[] {
  return readdirSync(join(ROOT, 'src'), { recursive: true, encoding: 'utf8' })
    .map((path) => path.split(sep).join('/'))
    .filter((path) => statSync(join(ROOT, 'src', path)).isFile())
    .map((path) => `src/${path}`)
    .filter((path) => {
      const parts = path.split('/')
      const tests = parts.indexOf('tests')
      return tests < 0 || parts[tests + 1] === 'support' || parts[tests + 1] === 'fixtures'
    })
    .sort()
}

/** The holder a `Copyright` mention names, as far as its first one or two capitalised words: `Joyent`, `Matteo Collina`. */
const COPYRIGHT = /Copyright (?:\([cC]\) )?(?:\d[\d, -]*(?:by )?)?(?:the )?([A-Z][\w.]*(?: [A-Z][\w.]*)?)/g

function foreignHolders (text: string): string[] {
  return [...new Set([...text.matchAll(COPYRIGHT)].map((match) => match[1]!.replace(/\.$/, '')))].filter((holder) => !OWN_HOLDERS.includes(holder))
}

interface Section { readonly title: string, readonly covers: readonly string[], readonly body: string }

/** The sections of NOTICE: a rule line, a title, the paths it covers, its source, then the notice's text. */
function sectionsOf (notice: string): Section[] {
  const rule = /^-{78}\n/m
  return notice.split(rule).slice(1).map((chunk) => {
    const match = /^(.+)\n\nCovers:\n((?: {2}.+\n)+)\nSource: .+\n\n([\s\S]+)$/.exec(chunk)
    if (match === null) throw new Error(`a section of NOTICE has no title, "Covers:" list and "Source:" line: ${chunk.slice(0, 80)}`)
    return {
      title: match[1]!,
      covers: match[2]!.split('\n').filter((line) => line !== '').map((line) => /^ {2}(\S+)/.exec(line)![1]!),
      body: match[3]!
    }
  })
}

const covered = (path: string, covers: readonly string[]): boolean => covers.some((cover) => cover.endsWith('/') ? path.startsWith(cover) : path === cover)

const notice = existsSync(join(ROOT, 'NOTICE')) ? readFileSync(join(ROOT, 'NOTICE'), 'utf8') : ''
const sources = shippedSources()

describe('the notices of the third-party code the package ships', () => {
  it('has a NOTICE at the package root, and package.json ships it with LICENSE', () => {
    expect(existsSync(join(ROOT, 'NOTICE'))).toBe(true)
    const files = (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { files: string[] }).files
    expect(files).toContain('NOTICE')
    expect(files).toContain('LICENSE')
  })

  it('reproduces the text of every LICENSE, COPYING and NOTICE file below src/', () => {
    const licenceFiles = sources.filter((path) => /^(LICEN[CS]E|COPYING|NOTICE)([-.]|$)/i.test(path.split('/').pop()!))
    expect(licenceFiles).toEqual(['src/shim/brotli/LICENSE-brotli.txt', 'src/shim/crypto-engine/LICENSE.openssl', 'src/shim/http2/LICENSE.nghttp2', 'src/shim/llhttp/LICENSE-llhttp.txt', 'src/shim/tls-engine/LICENSE.openssl', 'src/shim/wasix/programs/LICENSE.dash.txt', 'src/shim/wasix/programs/LICENSE.dejavu.txt', 'src/shim/wasix/programs/LICENSE.toybox.txt', 'src/shim/zlib/LICENSE.zlib', 'src/shim/zstd/LICENSE.zstd'])
    for (const path of licenceFiles) {
      const text = squash(readFileSync(join(ROOT, path), 'utf8'))
      expect(squash(notice), `${path} is not reproduced in NOTICE`).toContain(text)
    }
  })

  it('names, for every copyright other than the package\'s own that a shipped file mentions, a "Copyright" line in NOTICE', () => {
    const missing: string[] = []
    for (const path of sources) {
      if (!TEXT_EXTENSIONS.has(path.slice(path.lastIndexOf('.')))) continue
      for (const holder of foreignHolders(readFileSync(join(ROOT, path), 'utf8'))) {
        if (!new RegExp(`Copyright[^\\n]*${escapeRegExp(holder)}`).test(notice)) missing.push(`${path}: Copyright ${holder}`)
      }
    }
    expect(missing).toEqual([])
  })

  it('covers every shipped file that names such a copyright by a section of NOTICE, by file or by folder', () => {
    const covers = sectionsOf(notice).flatMap((section) => section.covers)
    const uncovered = sources.filter((path) => {
      if (!TEXT_EXTENSIONS.has(path.slice(path.lastIndexOf('.'))) || BUILT_FROM_COVERED_FILES.has(path)) return false
      return foreignHolders(readFileSync(join(ROOT, path), 'utf8')).length > 0 && !covered(path, covers)
    })
    expect(uncovered).toEqual([])
  })

  it('has sections that each name paths the package holds and carry a notice\'s text', () => {
    const sections = sectionsOf(notice)
    expect(sections.length).toBeGreaterThanOrEqual(10)
    for (const section of sections) {
      expect(section.covers.length, section.title).toBeGreaterThan(0)
      for (const cover of section.covers) expect(existsSync(join(ROOT, cover)), `${section.title} covers ${cover}, which the package does not hold`).toBe(true)
      // Mozilla's root store states no copyright line: the notice its licence asks for is the whole text.
      if (/^This Source Code Form is subject to the terms of the Mozilla Public\s+License, v\. 2\.0\./m.test(section.body)) continue
      expect(section.body, section.title).toMatch(/Copyright/)
      expect(section.body, section.title).toMatch(/Permission is hereby granted|Permission to use, copy, modify|Redistribution and use|Copying and\s+distribution of this file|Apache License\s+Version 2\.0/)
    }
  })

  it('holds the notices of Node.js, Zstandard and Brotli in sections of their own', () => {
    const titles = sectionsOf(notice).map((section) => section.title)
    expect(titles.some((title) => /Node\.js contributors/.test(title))).toBe(true)
    expect(titles.some((title) => /joyent\/node/.test(title))).toBe(true)
    expect(titles.some((title) => /^\d+\. Zstandard/.test(title))).toBe(true)
    expect(titles.some((title) => /^\d+\. Brotli/.test(title))).toBe(true)
  })

  it('leaves LICENSE the package\'s own MIT text', () => {
    const licence = readFileSync(join(ROOT, 'LICENSE'), 'utf8')
    expect(licence).toMatch(/^MIT License\n\nCopyright \(c\) 2026 Davide Martinico\n/)
    expect(statSync(join(ROOT, 'LICENSE')).size).toBeLessThan(2000)
  })
})
