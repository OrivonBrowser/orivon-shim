# `src/shim/shell/`: the shell behind `child_process`

**What lives here.** The POSIX shell `exec`, `options.shell`, `sh -c` and the utilities (`ls`, `grep`, `sed` and the rest) run on.
The interpreter and the utilities are [`just-bash`](https://github.com/vercel-labs/just-bash), bundled with `modern-tar` by
[`../../../scripts/build-shell-engine.ts`](../../../scripts/build-shell-engine.ts) into `engine.generated.mjs`
(licences in `LICENSES.engine.txt`), and loaded on the first command that needs it. It runs in the realm that started the
command, over the app's own files (`files.ts`, on `fs/promises`); no operating-system process exists. The build's
`PATCHES` hold the few places where just-bash is changed: its `PATH` search, and the reading of quoted text, which stays
data inside braces, inside `name[`, inside `@(...)` and in an array given to `declare`, as in `sh`.

`run.ts`, the entry, is `shellWorker(request, startProgram)`: the worker of a `ChildProcess`, so `kill()`, `timeout`, `signal`,
`maxBuffer` and the `stdio` modes are the child's own. `../child-process/shell.ts` decides which `spawn` goes there.
`session.ts` runs one line, `script.ts` and `rewrite.ts` read it first, `jobs.ts` and `pipe.ts` run what goes beside it, `tools.ts` adds `uname` and `tar` (`tar-extract.ts` keeps what it unpacks inside its folder, and links are stored and made as GNU tar does), `env.ts`, `xargs.ts` and `builtins.ts` (dash's `echo`, `nohup`, `nice`) stand in for what the engine does otherwise, `options.ts` refuses the options a utility does not have, `messages.ts` words the shell's errors.

**Depends on** `../fs/`, `../polyfills/` (`os`, `zlib`) and types of `../child-process/` and `../worker/`. **Never imports** `electron`.

## Design notes

**A name in a command line** is a shell builtin, a utility, `node`, or else a program of the app (`spawnProgram`, the same
lookup as `spawn`), and otherwise `/bin/sh: 1: name: not found` with status 127. Spawned by name, a program the app ships
wins over the utility of the same name.

**Output is written as it comes, where the order allows** (`script.ts`). The engine answers a command's output when the whole
line has ended, so each command whose output is the shell's own is rewritten to write at once. A line with a function
definition, `eval`, `source`, a printing builtin (`export -p`, `type`, `command -v`, `set`) or a command named by a variable keeps
all of its output to the end, so nothing is ever out of order.

**Only the line itself is rewritten to write as it goes.** A command a utility runs (`find -exec`, `xargs`, `env`,
`timeout`) is parsed again by the engine, and its output goes where the utility's does.

**A loop takes turns** (`script.ts`): each turn of a `for` or `while` may yield to the page, since a loop of builtins never
leaves the microtask queue, and `kill()` and `timeout` would not reach it. What `eval` and `source` run is paced the same
way (`paced.ts`).

**One input, read in turn** (`rewrite.ts`): the engine hands every command the whole of the shell's input, so where a script
has more than one reader, each takes what it read out of it after it ends, `head` its lines and the others all of it.
**`exec >file`** puts the redirection on each command that follows, so each one's output lands as it ends.
`fixups.ts` puts right the arguments or output of the utilities that differ from GNU's.

**What the engine does not run is rewritten** (`rewrite.ts`) into commands of the shell's own, and each shell that runs
beside another is an engine of its own over the same files, given the variables and functions as text:

- A list followed by `&` is a job (`jobs.ts`): `$!`, `wait`, `jobs`, `kill`. Its process id is made up. The shell ends
  when its line does, as `sh` does, and says that jobs run on: their output is still told, its end once no job holds it, and a signal to
  the child's group (`process.kill(-pid)`) ends them. A shell whose output is collected (`$( )`) waits for them.
- A pipeline whose left side may never end (a program, `yes`, `tail -f`, a loop) runs its commands beside each other
  (`pipe.ts`), and a writer whose reader has gone is ended by SIGPIPE. `cat`, `head`, and plain `grep`, `sed s`, `tr` and
  `cut` pass input on as it comes; every other utility, and a `while read`, takes it whole. Any other pipeline is the engine's.
- `trap` keeps the command; the one for `EXIT` runs with the variables the shell ended with. A signal reaches a trap only
  from the line's own `kill`; `child.kill()` ends the shell and everything in it at once.

`eval` and `source` hand their text to the engine alone: a `&` in it runs in turn, as one does where the output is not the
shell's own (`$( )`, a redirected group, the left side of a pipe).

**Standard input is taken whole** where a utility of the line reads it, since the engine reads it as one string; a program of
the app that the line runs takes it as it arrives.

**The words are `sh`'s** for `/bin/sh` (dash's, as on Linux) and bash's for `bash`. A utility's own messages are the engine's,
which differ from GNU's in places.
