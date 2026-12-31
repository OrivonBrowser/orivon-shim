// The shell and the utilities the package carries (../programs/), where the site ships none (fixtures/linux-shell.c).

import esbuild from 'esbuild'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

describe('a site that ships no shell', () => {
  it('has one, with the utilities and a font', async () => {
    const run = await runProgram(fixture('linux-shell'), { guestSource })
    expect(run.stdout).toBe('from the shell\nls\nsh\nsystem 0\npopen a\npopen b\nwordexp 0 [one] [two] [5]\nscript ran\ndd 5243392\nfont 1\nfonts.conf 1\nenv 1\n')
    expect(run.code).toBe(0)
  }, 60_000)

  it('names what to add where its build laid no files', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const run = await runProgram(fixture('linux-shell'), { guestSource, packaged: false, args: ['shell', 'system'] })
    expect(run.stdout).toBe('system 127\n')
    warned.mockRestore()
  }, 30_000)

  it('runs its own /bin/sh where it serves one', async () => {
    const site = mkdtempSync(join(tmpdir(), 'orivon-wasix-site-'))
    try {
      mkdirSync(join(site, 'bin'))
      const dash = gunzipSync(readFileSync(new URL('../programs/dash.wasm.gz', import.meta.url)))
      // Its own shell is the carried one behind a script, so that what ran is told apart.
      writeFileSync(join(site, 'bin', 'sh'), '#!/bin/dash\necho its own shell\n')
      writeFileSync(join(site, 'bin', 'dash'), dash)
      const run = await runProgram(fixture('linux-shell'), { guestSource, serve: site, args: ['shell', 'system'] })
      expect(run.stdout).toBe('its own shell\nsystem 0\n')
    } finally {
      rmSync(site, { recursive: true, force: true })
    }
  }, 60_000)

  // A count of 0 is nothing of the input, unlike "+0", which is all of it: as GNU tail has it.
  it('has a tail that writes nothing for a count of 0', async () => {
    const toybox = new Uint8Array(gunzipSync(readFileSync(new URL('../programs/toybox.wasm.gz', import.meta.url))))
    const tail = async (...args: string[]): Promise<string> => {
      const run = await runProgram(toybox, { guestSource, args: ['tail', ...args], stdin: 'a\nb\n' })
      expect(run.code).toBe(0)
      return run.stdout
    }
    expect([await tail('-n', '0'), await tail('-c', '0'), await tail('-0'), await tail('-n', '-0')]).toEqual(['', '', '', ''])
    expect([await tail('-n', '+0'), await tail('-n', '1'), await tail('-1'), await tail('-c', '2'), await tail('-n', '+2')]).toEqual(['a\nb\n', 'b\n', 'b\n', 'b\n', 'b\n'])
  }, 60_000)
})
