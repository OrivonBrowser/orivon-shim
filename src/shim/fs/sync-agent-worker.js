// The page's synchronous helper: a forked child that does, through its own `orivon.fs`, the file work a page's blocking
// channel is too small for (sync-agent.ts is the page's half). It runs in another thread, so it goes on while the page
// spins, and answers by writing a reply file the page polls with a synchronous read. Plain JavaScript with no import: it
// is shipped as it is (bundler's `shimAssets()`), and uses only the `process` and `orivon` every forked child has.
/*! orivon-shim, MIT License. Copyright (c) 2026 Davide Martinico. The full licence text: https://github.com/OrivonBrowser/orivon-shim/blob/main/LICENSE */

const ROOT = '.orivon-shim-sync'
const LOCK = 'orivon-shim-sync:'
/** A reply file: the request's number (written last), 0 or 1 for done or failed, the body's length, then the body. */
const HEADER = 12
/** The most one answer carries, so the page reads the reply file in one call. */
const PART = 2 * 1024 * 1024 - HEADER

const fs = () => globalThis.orivon.fs
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** How often a refusal is asked again, 20 ms apart: the origin's call budget is shared with the page, which spends it polling, and on Windows a file somebody else has open is refused for a moment. */
function patience (error) {
  if (error?.code === 'limit' && /too frequently/.test(error.message)) return 100
  // As while-held.ts's isHeld.
  const refused = error?.code === 'denied' && error.message === 'the filesystem operation failed' && /^win/i.test(globalThis.navigator?.platform ?? '')
  return refused || ['EPERM', 'EBUSY'].includes(error?.platformCode) ? 25 : 0
}

async function admitted (run) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run()
    } catch (error) {
      if (attempt >= patience(error)) throw error
      await pause(20)
    }
  }
}

let folder
let reply
/** The file a read in parts is reading, open from its first part to its last. */
let source

async function removeStale (own) {
  const locks = globalThis.navigator?.locks
  if (locks === undefined) return
  // Listed before the locks are asked: a helper that starts in between holds its lock and is not in the list.
  const names = await admitted(() => fs().readdir(ROOT))
  const held = new Set((await locks.query()).held.map((lock) => lock.name))
  for (const name of names) {
    // `large` is no helper's folder: it records that the site holds a file over the page's cap (sync-agent.ts).
    if (name !== own && name !== 'large' && !held.has(LOCK + name)) await admitted(() => fs().rm(`${ROOT}/${name}`, { recursive: true })).catch(() => {})
  }
}

/** Holds the Web Lock `name` until this child ends, once it is granted. */
async function hold (name) {
  const locks = globalThis.navigator?.locks
  if (locks === undefined) return
  await new Promise((resolve) => { locks.request(name, () => { resolve(); return new Promise(() => {}) }).catch(resolve) })
}

const REALM = 'orivon-sqlite-holder:'

/**
 * The pages whose helper runs, and the realms of this child's lock manager, read as every realm that opens a database
 * reads them (sqlite/realm-presence.ts): under one lock, with a number above every living one's.
 */
async function realms (name) {
  const locks = globalThis.navigator?.locks
  if (locks?.query === undefined) return {}
  const held = async (prefix) => (await locks.query()).held.flatMap((lock) => lock.name.startsWith(prefix) ? [lock.name.slice(prefix.length)] : [])
  return await locks.request('orivon-sqlite-birth', async () => {
    const born = Math.max(Date.now(), ...(await held(REALM)).map((realm) => parseInt(realm, 36) + 1).filter(Number.isFinite))
    const by = `${born.toString(36)}-${name.replace('.', '')}-h`
    await hold(REALM + by)
    return { helpers: (await held(LOCK)).map((each) => each.split('.')[0]), view: { manager: 'h', by, born, held: await held(REALM) } }
  })
}

async function hello (name) {
  folder = `${ROOT}/${name}`
  // Held until this child ends, so a later agent knows which folders have none.
  await hold(LOCK + name)
  await admitted(() => fs().mkdir(folder, { recursive: true }))
  reply = await admitted(() => fs().open(`${folder}/reply`, 'w+'))
  await removeStale(name).catch(() => {})
}

async function read ({ path, position, length }) {
  if (position === 0 || source?.path !== path) {
    await source?.handle.close().catch(() => {})
    source = { path, handle: await admitted(() => fs().open(path, 'r')) }
  }
  const bytes = await source.handle.read({ position, length })
  if (bytes.length < length || position + length >= (await source.handle.stat()).size) {
    await source.handle.close()
    source = undefined
  }
  return bytes
}

/** The result of the last synchronous child, asked for in parts. */
let result

/** The module that runs a child (child-process/sync-run.ts, built beside this file). */
async function runner (modules) {
  let failure
  for (const url of modules) {
    try {
      return await import(url)
    } catch (error) {
      failure = error
    }
  }
  throw new Error(`no synchronous child can run: the site serves no orivon-shim-sync-run.js, which its manifest lists in assets (${String(failure?.message ?? failure)})`)
}

/** Runs a child, counting in bytes 4 to 8 of the reply file while it does, so the page knows the helper is alive. */
async function runChild ({ modules, spawn }) {
  const { run: start } = await runner(modules)
  await reply.truncate(HEADER)
  let beats = 1
  let beating = Promise.resolve()
  const timer = setInterval(() => {
    const count = new Uint8Array(4)
    new DataView(count.buffer).setUint32(0, ++beats)
    beating = beating.then(() => write(4, count)).catch(() => {})
  }, 2000)
  try {
    result = await start(spawn)
  } finally {
    clearInterval(timer)
    await beating
  }
  const first = result.subarray(0, PART - 4)
  const body = new Uint8Array(4 + first.length)
  new DataView(body.buffer).setUint32(0, result.length)
  body.set(first, 4)
  return body
}

/** The open files of the page's descriptors, by the page's number for each, and the first failure of each. */
const files = new Map()

const wire = (error) => ({ code: error?.code, platformCode: error?.platformCode, message: error?.message })

async function openFile ({ id, path, flags }) {
  const file = { handle: undefined, error: undefined }
  files.set(id, file)
  file.handle = await admitted(() => fs().open(path, flags))
}

async function readAll (handle, position, length) {
  const out = new Uint8Array(length)
  let done = 0
  while (done < length) {
    const bytes = await admitted(() => handle.read({ position: position + done, length: length - done }))
    if (bytes.length === 0) break
    out.set(bytes, done)
    done += bytes.length
  }
  return out.subarray(0, done)
}

async function writeAll (handle, position, data) {
  for (let done = 0; done < data.length;) done += await admitted(() => handle.write({ position: position + done, data: data.subarray(done) }))
}

/** A call on a descriptor's handle. A failure the file already holds is thrown in place of the call, once. */
async function onFile (request) {
  if (request.op === 'barrier') {
    const failed = []
    for (const [id, file] of files) {
      if (file.error !== undefined) failed.push([id, wire(file.error)])
      file.error = undefined
    }
    return new TextEncoder().encode(JSON.stringify(failed))
  }
  if (request.op === 'open') {
    await openFile(request)
    return new Uint8Array(0)
  }
  const file = files.get(request.id)
  if (file === undefined) throw Object.assign(new Error('bad file descriptor'), { code: 'invalid', platformCode: 'EBADF' })
  if (request.op === 'close') files.delete(request.id)
  const held = file.error
  if (held !== undefined) {
    file.error = undefined
    if (request.op === 'close') await file.handle?.close().catch(() => {})
    throw held
  }
  const { handle } = file
  // A change made under a lock that may be another's by now (sqlite/lock-folder.ts).
  if (request.before !== undefined && Date.now() > request.before && (request.op === 'pwrite' || request.op === 'ftruncate')) {
    throw Object.assign(new Error('the call was carried out too late: what it was made under may have ended'), { code: 'timeout', platformCode: 'ETIMEDOUT' })
  }
  if (request.op === 'pread') return await readAll(handle, request.position, request.length)
  if (request.op === 'pwrite') await writeAll(handle, request.position, request.data)
  else if (request.op === 'ftruncate') await admitted(() => handle.truncate(request.length))
  else if (request.op === 'fsync') await admitted(() => handle.sync())
  else if (request.op === 'close') await handle.close()
  else {
    const { size, isFile, isDirectory, mtimeMs } = await admitted(() => handle.stat())
    return new TextEncoder().encode(JSON.stringify({ size, isFile, isDirectory, mtimeMs }))
  }
  return new Uint8Array(0)
}

const FILE_OPS = new Set(['barrier', 'open', 'pread', 'pwrite', 'fstat', 'ftruncate', 'fsync', 'close'])

/** A message nothing waits for: its failure is kept for the next call on the descriptor. */
async function posted (request) {
  try {
    await onFile(request)
  } catch (error) {
    const file = files.get(request.id)
    if (file !== undefined) file.error ??= error
  }
}

/** The page is gone: what it posted is done, then this child ends, unless something more arrives meanwhile. */
let arrived = 0

async function end () {
  const seen = arrived
  await pause(1000)
  if (seen !== arrived) return
  for (const file of files.values()) await file.handle?.close().catch(() => {})
  process.exit(0)
}

async function run (request) {
  if (FILE_OPS.has(request.op)) return await onFile(request)
  if (request.op === 'run') return await runChild(request)
  if (request.op === 'more') return result.subarray(request.position, request.position + PART)
  if (request.op === 'read') return await read(request)
  if (request.op === 'write') await admitted(() => fs().writeFile(request.path, request.data))
  else if (request.op === 'rm') await admitted(() => fs().rm(request.path, { recursive: true }))
  else throw new Error(`unknown request '${request.op}'`)
  return new Uint8Array(0)
}

async function write (position, data) {
  for (let done = 0; done < data.length;) done += await reply.write({ position: position + done, data: data.subarray(done) })
}

async function answer (seq, failed, body) {
  const rest = new Uint8Array(HEADER - 4 + body.length)
  const view = new DataView(rest.buffer)
  view.setUint32(0, failed)
  view.setUint32(4, body.length)
  rest.set(body, HEADER - 4)
  await reply.truncate(HEADER + body.length)
  await write(4, rest)
  const head = new Uint8Array(4)
  new DataView(head.buffer).setUint32(0, seq)
  await write(0, head)
}

let queue = Promise.resolve()
let realmsSaid

process.on('message', (request) => {
  arrived += 1
  if (request.op === 'bye') {
    queue.then(end).catch(() => {})
    return
  }
  queue = queue.then(async () => {
    if (request.op === 'hello') {
      try {
        await hello(request.name)
      } catch (error) {
        // Said, and ended: the page waits for one of the two.
        console.error('orivon shim sync helper:', error)
        process.send({ ready: false })
        setTimeout(() => process.exit(1), 100)
        return
      }
      process.send({ ready: true })
      return
    }
    if (request.op === 'realms') {
      realmsSaid ??= realms(folder.slice(ROOT.length + 1))
      process.send({ realms: await realmsSaid.catch(() => ({})) })
      return
    }
    if (request.seq === undefined) {
      await posted(request)
      return
    }
    try {
      await answer(request.seq, 0, await run(request))
    } catch (error) {
      const { code, platformCode, message } = error ?? {}
      await answer(request.seq, 1, new TextEncoder().encode(JSON.stringify({ code, platformCode, message })))
    }
  }).catch((error) => { console.error('orivon shim sync helper:', error) })
})
