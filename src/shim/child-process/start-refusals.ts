// What Node refuses at the call and not as the child's failure: libuv reports a folder that is a file, and a descriptor
// nothing holds open, with codes `spawn` throws (`EACCES`, `ENOENT` and a few more arrive as 'error').

import { statSync } from '../fs/fs.js'
import { openFiles } from '../fs/open-files.js'
import { VIRTUAL_ROOT } from '../virtual-root.js'
import type { Stdio } from './stdio.js'

const refusal = (code: 'EBADF' | 'ENOTDIR', errno: number): Error => Object.assign(new Error(`spawn ${code}`), { errno, code, syscall: 'spawn' })

/** `cwd` below the app's folder that is a file, or below one. Nothing there is the child's failure, as in Node. */
export function refuseFolder (cwd: string): void {
  if (!cwd.startsWith(`${VIRTUAL_ROOT}/`)) return
  let folder: boolean
  try {
    folder = statSync(cwd, { throwIfNoEntry: true })?.isDirectory() !== false
  } catch (error) {
    // Where nothing can be asked at once the start itself asks (`missingDirectory`).
    folder = (error as { code?: unknown }).code !== 'ENOTDIR'
  }
  if (!folder) throw refusal('ENOTDIR', -20)
}

/** A descriptor of `stdio` that is no open file and no pipe of this process. */
export function refuseClosed ({ redirects, extra }: Pick<Stdio, 'redirects' | 'extra'>): void {
  const pipes = (globalThis as unknown as Record<symbol, Map<number, unknown> | undefined>)[Symbol.for('orivon.process.pipes')]
  for (const redirect of [...redirects, ...extra.map((one) => one.redirect)]) {
    if (redirect?.kind === 'fd' && redirect.fd > 2 && redirect.held === undefined && !openFiles.has(redirect.fd) && pipes?.has(redirect.fd) !== true) throw refusal('EBADF', -9)
  }
}
