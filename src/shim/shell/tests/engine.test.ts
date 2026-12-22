// engine.generated.mjs is just-bash and the packages its browser build imports, bundled by
// scripts/build-shell-engine.ts. The build needs the network, so this checks the module against what the script records
// of it, and that the shell's utilities are the ones `spawn` knows by name. After a change to the script, rewrite the
// module with ORIVON_WRITE_SHELL_ENGINE=1 (the packages fetched, or SHELL_SOURCE_DIR naming them unpacked) and read
// the diff.

import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { GENERATED_MODULE, INLINED, LICENCE_FILE, PACKAGES, writeShellEngine } from '../../../../scripts/build-shell-engine.js'
import { UTILITIES } from '../../child-process/shell.js'
import { getCommandNames } from '../engine.generated.mjs'

// test:changed reads src/shim/ scripts/

it('is rebuilt from the released packages when asked to', async () => {
  if (process.env.ORIVON_WRITE_SHELL_ENGINE !== '1') return
  await writeShellEngine()
}, 600_000)

it('names each package it holds, and carries each one\'s licence', () => {
  const header = readFileSync(GENERATED_MODULE, 'utf8').slice(0, 1000)
  const licences = readFileSync(LICENCE_FILE, 'utf8')
  for (const { name, version } of PACKAGES) {
    expect(header).toContain(`${name} ${version}`)
    expect(licences).toContain(`${name} ${version}\n`)
  }
  for (const { name, version } of INLINED) expect(licences).toContain(`${name} ${version}\n`)
})

it('holds the utilities `spawn` takes by name', () => {
  // The shells and the engine's own helpers are not spawned as utilities; `uname` and `tar` are this package's.
  const spawned = getCommandNames().filter((name) => !['sh', 'bash', 'alias', 'unalias', 'history', 'help', 'html-to-markdown', 'time'].includes(name))
  expect([...UTILITIES].sort()).toEqual([...spawned, 'uname', 'tar'].sort())
})
