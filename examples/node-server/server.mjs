// An ordinary Node server: it uses fs, net, http, child_process and node:sqlite as any Node program does.
// Bundled with the Orivon shim (build.mjs), those modules run over window.orivon in the Orivon browser.

// First: it finishes the SQLite engine's asynchronous start-up before node:sqlite is used.
import 'orivon-node-shim/sqlite-ready'
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createConnection } from 'node:net'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'

// process.cwd() is the app's own directory (the shim's virtualRoot), the only place its files live.
const dataDir = join(process.cwd(), 'data')
mkdirSync(dataDir, { recursive: true })
writeFileSync(join(dataDir, 'started.txt'), `${new Date().toISOString()}\n`)

const db = new DatabaseSync(join(dataDir, 'notes.db'))
db.exec('CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL)')
const insert = db.prepare('INSERT INTO notes (text) VALUES (?)')
const list = db.prepare('SELECT id, text FROM notes ORDER BY id')

/** Resolves true when a TCP connection to host:port opens. The app's manifest must grant the host. */
function reachable (host, port) {
  return new Promise((resolve) => {
    const socket = createConnection({ host, port }, () => { socket.end(); resolve(true) })
    socket.on('error', () => resolve(false))
  })
}

/** Runs a WASI program shipped in the app's bundle; nothing here calls it until a route asks. */
export function runProgram (path, args = []) {
  return spawn(path, args)
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost')
  if (req.method === 'GET' && url.pathname === '/notes') {
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(list.all()))
  } else if (req.method === 'POST' && url.pathname === '/notes') {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    insert.run(Buffer.concat(chunks).toString('utf8'))
    res.statusCode = 201
    res.end()
  } else if (url.pathname === '/probe') {
    const ok = await reachable(url.searchParams.get('host') ?? 'example.com', 443)
    res.end(String(ok))
  } else {
    res.statusCode = 404
    res.end()
  }
})

server.listen(8080)
