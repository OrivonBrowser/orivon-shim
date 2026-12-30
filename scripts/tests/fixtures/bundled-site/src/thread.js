import { parentPort, workerData } from 'node:worker_threads'
import { spawnSync } from 'node:child_process'
import { kept } from './lib.js'
parentPort.postMessage({ twice: workerData * 2, kept: kept('thread.txt', 'from a thread'), program: spawnSync('/threads.wasm', ['2'], { encoding: 'utf8' }).stdout.trim() })
