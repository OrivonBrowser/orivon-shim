// The `url` rows of support.json against what a run in Chromium measures, which the unit tests of this folder cannot see
// (they run Node's own `URL`), and the sources of `url` and `querystring` against any marker of how they were written.

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { SupportTable } from '../../support-table.js'

const table = JSON.parse(readFileSync(fileURLToPath(new URL('../../support.json', import.meta.url)), 'utf8')) as SupportTable
const rows = table.modules.find((module) => module.runtime === 'node' && module.name === 'url')?.rows ?? []
const rowOf = (name: string): (typeof rows)[number] | undefined => rows.find((row) => row.members.includes(name))

describe('the url rows of support.json', () => {
  it.each([
    'parse', 'format', 'resolve', 'resolveObject', 'fileURLToPath', 'fileURLToPathBuffer', 'domainToASCII', 'domainToUnicode', 'URLPattern'
  ])('%s is limited: the engine\'s parser answers where Node\'s ada does, and the note says what a run in Chromium measured', (name) => {
    const row = rowOf(name)
    expect(row?.level).toBe('partial')
    expect(row?.note).toMatch(/Chromium 151/)
    expect(row?.report).not.toBe('')
  })

  it('pathToFileURL is different: one path of sixty is written another way', () => {
    expect(rowOf('pathToFileURL')?.level).toBe('different')
    expect(rowOf('pathToFileURL')?.note).toMatch(/Chromium 151/)
  })

  it.each(['URL', 'URLSearchParams', 'Url', 'urlToHttpOptions'])('%s is full', (name) => {
    expect(rowOf(name)?.level).toBe('full')
  })

  it('names, for the file URL conversions, the strings Chromium parses differently', () => {
    for (const name of ['fileURLToPath', 'fileURLToPathBuffer']) {
      const note = rowOf(name)?.note ?? ''
      for (const input of ['C|', '////', '..', 'file://C:/x']) expect(note, `${name}: ${input}`).toContain(input)
    }
  })

  it('names, for the domain conversions, each group of domains Chromium answers differently', () => {
    const note = rowOf('domainToASCII')?.note ?? ''
    for (const text of ['bidi', 'U+0C5C', '%20', '%2A']) expect(note, text).toContain(text)
    expect(rowOf('domainToUnicode')).toBe(rowOf('domainToASCII'))
  })

  it('names, for URLPattern, the code and message a refused pattern lacks', () => {
    const note = rowOf('URLPattern')?.note ?? ''
    for (const text of ['ERR_INVALID_URL_PATTERN', 'Failed to construct URLPattern', 'escaped backslash']) expect(note, text).toContain(text)
  })

  it('says in the note of parse that a host is the engine\'s IDNA\'s to decide', () => {
    expect(rowOf('parse')?.note).toMatch(/engine's IDNA tables decide/)
  })
})

describe('the sources of url and querystring', () => {
  const FILES = ['url.ts', 'url-idna.ts', 'url-file.ts', 'url-legacy.ts', 'querystring.ts', 'internal-querystring.ts']

  it.each(FILES)('%s carries no marker of the lane or block it was written in', (file) => {
    const text = readFileSync(fileURLToPath(new URL(`../${file}`, import.meta.url)), 'utf8')
    expect(text).not.toMatch(/^\s*\/\/\s*(?:url|querystring)-[a-z]\s*$/m)
    expect(text).not.toMatch(/\bin no block\b|\bgrouped by the names built together\b/)
  })
})
