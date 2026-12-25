// One start of scripts/program-start.mjs in plain Node, in a process of its own: `spawn` with `inPage`, the kernel in a Worker
// and each thread in another, the app's files in a real folder. Prints the stages as JSON.

import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawn } from '../../src/shim/child-process/index.js'
import { createRealDiskFs } from '../../src/shim/tests/support/real-disk-fs.js'
import { enableEngineFeatures, guestFile } from '../../src/shim/wasix/tests/support/run-program.js'
import { NodeKernelWorker } from '../../src/shim/worker/tests/support/kernel-worker.js'
import { kernel } from './node-kernel.js'

const { site, start, lines, guest, root } = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as {
  site: string
  start: { command: string, argv0: string, args: string[], env: Record<string, string>, cwd: string, sha256: string, files: Array<{ path: string, url: string, sha256: string }> }
  lines: number
  guest: string
  root: string
}
const ORIGIN = 'https://app.test'
const PREFIX = 'orivon program: '
const now = (): number => performance.timeOrigin + performance.now()

enableEngineFeatures()
mkdirSync(root, { recursive: true })
const stages: Array<[string, number]> = []
// Told by each Worker (TELL in ../program-start.mjs).
const marks = new BroadcastChannel('orivon-marks') as unknown as { onmessage: (event: { data: [string, number] }) => void, close: () => void }
marks.onmessage = ({ data: [name, at] }) => { stages.push([name.slice(PREFIX.length), at]) }
const disk = await createRealDiskFs(root)
const guestScript = guestFile(guest)
const read = (url: string): Uint8Array => new Uint8Array(readFileSync(join(site, new URL(url, ORIGIN).pathname)))
Object.assign(globalThis, { location: { origin: ORIGIN }, orivon: disk.orivon, fetch: async (url: string) => new Response(read(url).slice()) })
const served = Object.fromEntries([start.command, ...start.files.map((file) => file.url)].map((path) => [new URL(path, ORIGIN).href, read(path)]))
kernel.make = () => new NodeKernelWorker(ORIGIN, guestScript, served)

const from = now()
const child = spawn(start.command, start.args, { argv0: start.argv0, cwd: start.cwd, env: start.env, stdio: ['pipe', 'pipe', 'pipe', 'pipe'], inPage: { sha256: start.sha256, files: start.files } })
const decoder = new TextDecoder()
let said = ''
for (const stream of [child.stdout, child.stderr]) stream?.on('data', (data: Uint8Array) => { said += decoder.decode(data) })
child.on('error', (error) => { console.error(error.message); process.exit(1) })
let seen = 0
for await (const data of child.stdio[3] as unknown as AsyncIterable<Uint8Array>) {
  for (const byte of data) if (byte === 10) stages.push([`line ${String(++seen)}`, now()])
  if (seen >= lines) break
}
// The marks of other threads arrive as messages.
await new Promise((resolve) => { setTimeout(resolve, 50) })
if (seen < lines) { console.error(`the program left: ${said}`); process.exit(1) }
process.stdout.write(JSON.stringify({ stages: stages.map(([name, at]) => [name, at - from]), said }), () => { process.exit(0) })
