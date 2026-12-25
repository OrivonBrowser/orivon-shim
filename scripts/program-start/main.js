// The main process of the app scripts/program-start.mjs measures: it starts the program the boot config names in `early`, with
// the same values, and marks when the program says its first line at descriptor 3 and each line after it. `START` and `LINES`
// are the build's.

/* global START, LINES */
const { spawn } = require('child_process')

const mark = (stage) => { performance.mark(`orivon program: ${stage}`) }
mark('main runs')
let text = ''
let lines = 0
const child = spawn(START.command, START.args, {
  argv0: START.argv0,
  cwd: START.cwd,
  env: START.env,
  stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
  inPage: { sha256: START.sha256, files: START.files }
})
mark('the app asked')
const { said } = globalThis.programStart
globalThis.programStart.done = new Promise((resolve, reject) => {
  child.stdio[3].on('data', (data) => {
    text += new TextDecoder().decode(data)
    for (let at; (at = text.indexOf('\n')) !== -1; text = text.slice(at + 1)) {
      mark(`line ${String(++lines)}`)
      if (lines === LINES) resolve(said.join(''))
    }
  })
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => { said.push(new TextDecoder().decode(data)) })
  child.on('error', reject)
  child.on('exit', (code) => { reject(new Error(`the program left with ${String(code)}: ${said.join('')}`)) })
})
