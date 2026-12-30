import { spawn } from 'node:child_process'
import path from 'node:path'
import { kept } from './lib.js'
const answer = { buffer: Buffer.from('hi').toString('hex'), platform: process.platform, join: path.join('a', '..', 'b') }
try { answer.kept = kept('worker.txt', 'from a Worker') } catch (error) { answer.kept = error.message }
spawn('/threads.wasm', ['2']).on('error', (error) => { postMessage({ ...answer, program: error.message }) })
  .stdout.on('data', (data) => { postMessage({ ...answer, program: String(data).trim() }) })
