// `sed -i.bak`: the engine edits in place and makes no copy, so the copy of each file it is about to edit is made first.

import { resolve } from 'path/posix'
import fsp from '../fs/promises.js'
import type { CommandContext } from './engine.js'

/** A backup that could not be made, in GNU sed's words. */
export interface SedRefusal { readonly stderr: string, readonly exitCode: 4 }

/** The arguments without `-i`'s suffix, after the copies it asks for are made; a copy that fails ends the command with nothing edited. */
export async function sedBackups (args: readonly string[], context: CommandContext): Promise<string[] | SedRefusal> {
  let suffix: string | undefined
  let scripted = false
  const operands: string[] = []
  const rest: string[] = []
  for (let at = 0; at < args.length; at++) {
    let arg = args[at] as string
    // What follows names files, and the engine refuses a line that has it: nothing is copied for a run that edits nothing.
    if (arg === '--') return [...args]
    const long = /^--in-place=(.+)$/.exec(arg)
    const short = /^-([nErsz]*)i(.+)$/.exec(arg)
    if (long !== null) {
      suffix = long[1]
      arg = '--in-place'
    } else if (short !== null) {
      suffix = short[2]
      arg = `-${short[1] ?? ''}i`
    }
    rest.push(arg)
    if (arg === '-e' || arg === '-f' || /^-[nErsz]*[ef]$/.test(arg)) {
      scripted = true
      rest.push(args[++at] ?? '')
    } else if (/^(--expression|--file)=|^-[ef]./.test(arg)) scripted = true
    else if (arg === '-' || !arg.startsWith('-')) operands.push(arg)
  }
  if (suffix !== undefined) {
    for (const file of scripted ? operands : operands.slice(1)) {
      const path = resolve(context.cwd, file)
      // `*` in the suffix stands for the file's own name.
      const copy = suffix.includes('*') ? resolve(path, '..', suffix.replaceAll('*', file.slice(file.lastIndexOf('/') + 1))) : `${path}${suffix}`
      if (copy === path) continue
      try {
        await backUp(path, copy)
      } catch (error) {
        const { code } = error as NodeJS.ErrnoException
        const why = code === undefined ? (error as Error).message : REASONS[code] ?? code
        return { stderr: `sed: cannot rename ${file}: ${why}\n`, exitCode: 4 }
      }
    }
  }
  return rest
}

const REASONS: Readonly<Record<string, string>> = { ENOENT: 'No such file or directory', EISDIR: 'Is a directory', ENOSPC: 'No space left on device', EACCES: 'Permission denied', ENAMETOOLONG: 'File name too long' }

/** GNU renames the original over the backup's name, so a link that has that name is replaced, never written through. */
async function backUp (path: string, copy: string): Promise<void> {
  // A file that is not there, or is no file, is what `sed` then says, and leaves the backup's name alone.
  if (!await fsp.stat(path).then((stats) => (stats as { isFile: () => boolean }).isFile(), () => false)) return
  // Copied beside and renamed over, so a copy that fails leaves what had the name.
  const held = resolve(copy, '..', `.sed${Math.random().toString(36).slice(2, 8)}`)
  try {
    await fsp.copyFile(path, held)
    await fsp.rename(held, copy)
  } catch (error) {
    await fsp.unlink(held).catch(() => {})
    throw error
  }
}
