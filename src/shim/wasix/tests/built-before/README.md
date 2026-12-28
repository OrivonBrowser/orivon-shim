# Programs built before a change of the C library

A program somebody has published is not built again when the library or the host changes, so these stay as they were built:
from `../fixtures/<name>.c` of their time, with the library of their time. Their sources are not kept here and they are
never rebuilt. `../built-before.test.ts` runs them and holds what each prints to `expected/`.

What they stand for:

| Program | Built before | What it holds the host to |
|---|---|---|
| `files` | the library took Linux's `O_*` numbers and `d_type` | open's flags and `struct dirent` of the earlier numbering |
| `waiting` | the same, and `<sys/epoll.h>` followed `<poll.h>` through calls of its own | the plain `epoll_*` symbols and WASI's event bits |
| `sockets` | the same | the earlier socket flag and option answers |
| `fd-three` | the library took a program's folders out of its sight | the stream at descriptor 3 over the folder that has its number (`../fd-three.test.ts` runs it) |
| `fd-three-types` | the library passed the mark that asks for Linux's `S_IF*` numbers, which it had already | those numbers for the stream at descriptor 3 (`../fd-three.test.ts` runs it) |
| `linux-programs` | as `files` | the arena from the start, by the export `__orivon_shared`, with `vfork` and signals |
| `filetypes` | the library took Linux's `S_IF*` numbers | the types `stat`, `fstat` and `statx` answer a named pipe and a socket, and `mknod` of a named pipe |
| `casts-prepared` | the host made the conversions no branch of a program foresaw; prepared by the `runnable()` of orivon-shim 0.12.0 | a program made ready ahead by an earlier version, whose table of hooks has one place |
| `mapped-files` | the library told the host what it maps | following a copy by the calls the library makes for it (`../mapped-files.test.ts` runs it) |

A line that changes here changes what a published program does: it is right only where Linux answers the new line.
