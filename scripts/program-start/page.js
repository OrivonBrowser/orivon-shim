// The page's side of scripts/program-start.mjs: a `window.orivon` whose files are kept in memory, each call answered after
// `delay` milliseconds as one that crosses to another process is, and the count of what was asked. A classic script, run
// before the boot. `STORED` (the files an earlier run left, base64 by path, with when each changed) and `DELAY` are written in front of it.

/* global STORED, DELAY, scheduler */
(() => {
  const files = new Map(Object.entries(STORED).map(([path, { text }]) => [path, Uint8Array.from(atob(text), (c) => c.charCodeAt(0))]))
  const changed = new Map(Object.entries(STORED).map(([path, { time }]) => [path, time]))
  const put = (path, bytes) => { files.set(path, bytes); changed.set(path, Date.now()) }
  const folders = new Set(['.'])
  const asked = {}
  const failed = (code, what) => Object.assign(new Error(`${what}: ${code}`), { name: 'OrivonError', code })
  const clean = (path) => path.split('/').filter((part) => part !== '' && part !== '.').join('/') || '.'
  const parent = (path) => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '.'
  const addFolder = (path) => { for (let at = path; at !== '.'; at = parent(at)) folders.add(at) }
  for (const path of files.keys()) addFolder(parent(path))
  const call = (name, work) => async (...args) => {
    asked[name] = (asked[name] ?? 0) + 1
    globalThis.programStart.last = [...globalThis.programStart.last.slice(-20), `${name} ${typeof args[0] === 'string' ? args[0] : JSON.stringify(args[0], (key, value) => key === 'data' ? value.length : value)}`]
    if (DELAY > 0) await scheduler.postTask(() => {}, { delay: DELAY })
    return work(...args)
  }
  const each = (prefix, members) => Object.fromEntries(Object.entries(members).map(([name, work]) => [name, call(prefix + name, work)]))
  const statOf = (path) => {
    if (files.has(path)) return { size: files.get(path).length, isFile: true, isDirectory: false, mtimeMs: changed.get(path) ?? 1 }
    if (folders.has(path)) return { size: 0, isFile: false, isDirectory: true, mtimeMs: 1 }
    throw failed('notFound', path)
  }
  let handles = 0
  const open = (given, flags = 'r') => {
    const path = clean(given)
    // A folder opens for reading, as on Linux: a database syncs it.
    if (folders.has(path) && flags !== 'r') throw failed('invalid', path)
    if (!files.has(path) && !folders.has(path)) {
      if (flags.startsWith('r')) throw failed('notFound', path)
      if (!folders.has(parent(path))) throw failed('notFound', path)
      put(path, new Uint8Array(0))
    } else if (flags.includes('x')) throw failed('exists', path)
    else if (flags.startsWith('w')) put(path, new Uint8Array(0))
    // A handle goes on after its file is renamed or removed.
    const held = { bytes: () => files.get(path) ?? new Uint8Array(0), put: (bytes) => { if (files.has(path)) put(path, bytes) } }
    const resized = (size) => { const next = new Uint8Array(size); next.set(held.bytes().subarray(0, size)); return next }
    return {
      id: `file-${++handles}`,
      closed: new Promise(() => {}),
      ...each('handle.', {
        read: ({ position, length }) => held.bytes().slice(position, position + length),
        write: ({ position, data }) => {
          const next = resized(Math.max(held.bytes().length, position + data.length))
          next.set(data, position)
          held.put(next)
          return data.length
        },
        truncate: (size) => { held.put(resized(typeof size === 'number' ? size : size?.length ?? 0)) },
        stat: () => folders.has(path) ? statOf(path) : { size: held.bytes().length, isFile: true, isDirectory: false, mtimeMs: changed.get(path) ?? 1 },
        sync: () => {},
        close: () => {}
      })
    }
  }
  const fs = each('', {
    open,
    stat: (path) => statOf(clean(path)),
    readFile: (path) => files.get(clean(path))?.slice() ?? (() => { throw failed('notFound', path) })(),
    writeFile: (path, data) => { put(clean(path), new Uint8Array(data)) },
    readdir: (path) => {
      const folder = clean(path)
      if (!folders.has(folder)) throw failed('notFound', path)
      return [...files.keys(), ...folders].filter((at) => at !== '.' && parent(at) === folder).map((at) => at.slice(at.lastIndexOf('/') + 1))
    },
    mkdir: (path, options) => {
      const folder = clean(path)
      if (folders.has(folder) && options?.recursive !== true) throw failed('exists', path)
      addFolder(folder)
    },
    rm: (path) => { const at = clean(path); for (const all of [files, folders]) for (const each of [...all.keys()]) if (each === at || each.startsWith(`${at}/`)) all.delete(each) },
    rename: (from, to) => {
      const [was, is] = [clean(from), clean(to)]
      if (files.has(was)) { files.set(is, files.get(was)); changed.set(is, changed.get(was)); files.delete(was); return }
      for (const each of [...files.keys()]) if (each.startsWith(`${was}/`)) { files.set(is + each.slice(was.length), files.get(each)); files.delete(each) }
      addFolder(is)
      folders.delete(was)
    }
  })
  globalThis.global = globalThis
  globalThis.process = {
    versions: { node: '24.11.1' }, version: 'v24.11.1', env: {}, platform: 'linux', arch: 'x64', argv: ['node', '/orivon/app/main.js'], execArgv: [], execPath: '/orivon/app/node', pid: 1,
    cwd: () => '/orivon/app', nextTick: (work, ...args) => { queueMicrotask(() => { work(...args) }) },
    on () { return this }, once () { return this }, off () { return this }, removeListener () { return this }, emit: () => false
  }
  globalThis.orivon = {
    fs,
    app: {
      manifest: async () => ({ capabilities: { fs: {} } }),
      grants: async () => [{ capability: 'fs' }]
    }
  }
  globalThis.programStart = {
    said: [],
    asked,
    last: [],
    files: () => Object.fromEntries([...files].map(([path, bytes]) => {
      let text = ''
      for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
      return [path, { text: btoa(text), time: changed.get(path) }]
    }))
  }
})()
