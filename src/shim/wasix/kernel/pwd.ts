// $PWD of a program that starts. `/` and the virtual root are one folder, and `pwd`, a shell and Perl's `cwd` take
// $PWD for the working folder's name wherever it names the same folder. So it is given in the spelling the program's
// working folder has: after `chdir("/")` a child is in `/`, whatever the page's own $PWD says.

import { VIRTUAL_ROOT } from '../../virtual-root.js'

/** The path as below `/`, whichever of the two names the site's folder has in it. */
const belowRoot = (path: string): string =>
  path === VIRTUAL_ROOT ? '/' : path.startsWith(`${VIRTUAL_ROOT}/`) ? path.slice(VIRTUAL_ROOT.length) : path

export function withOwnPwd (env: readonly string[], cwd: string): readonly string[] {
  const at = env.findIndex((entry) => entry.startsWith('PWD='))
  const pwd = env[at]?.slice(4)
  if (pwd === undefined || pwd === cwd || belowRoot(pwd) !== belowRoot(cwd)) return env
  return env.with(at, `PWD=${cwd}`)
}
