// `sed -i.bak`: the engine edits in place and makes no copy, so the copy of each file it is about to edit is made first.

import { resolve } from 'path/posix'
import fsp from '../fs/promises.js'
import type { CommandContext } from './engine.js'

/** The arguments without `-i`'s suffix, after the copies it asks for are made. */
export async function sedBackups (args: readonly string[], context: CommandContext): Promise<string[]> {
  let suffix: string | undefined
  let scripted = false
  const operands: string[] = []
  const rest: string[] = []
  for (let at = 0; at < args.length; at++) {
    let arg = args[at] as string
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
      // A file that is not there is what `sed` then says.
      await fsp.copyFile(path, copy).catch(() => {})
    }
  }
  return rest
}
