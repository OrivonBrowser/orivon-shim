import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { kept } from './lib.js'

process.on('message', async (message) => {
  const { extra } = await import('./extra.js')
  process.send({
    message, arg: process.argv[2], given: process.env.GIVEN, file: import.meta.filename, kept: kept(`child-${process.argv[2]}.txt`, 'from a child'), extra,
    program: spawnSync('/threads.wasm', ['3'], { encoding: 'utf8' }).stdout.trim(), shell: execFileSync('/bin/sh', ['-c', 'echo in sh'], { encoding: 'utf8' }).trim(), base: path.basename(process.argv[1]).replace(/\.m?js$/, '')
  })
})
