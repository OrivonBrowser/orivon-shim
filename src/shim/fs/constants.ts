// fs.constants -- every name and value of Node 24's Linux `fs.constants`, in Node's order, as the plain numbers a ported
// dependency reads as DATA (`fs.constants.F_OK`, `O_CREAT`), never calls -- so this is an object, never routed through
// refusingProxy/otherFsMember the way an unbuilt function-shaped member is (README.md's A169 design note already names
// `constants` as one of the two members that can never honestly be a throwing function). Like Node's, it has no
// prototype and every property is read-only, and `fs.promises.constants` is the same object.
//
// The values are Linux's, which is what Node reports on the platform the broker runs on (the flat `constants` module's
// snapshot, polyfills/constants.generated.json, holds the same ones: tests/constants.test.ts compares the two).
// The four access() modes, and the O_* open flags a dependency passes to `fs.open` as a number, which flags.ts maps onto
// the string flags orivon.fs takes and refuses by name where nothing here can honour one. The S_* mode bits and the
// UV_DIRENT_* kinds are data a program reads: `stat` answers a mode of 0o600 or 0o700 (stats.ts), and a `Dirent`
// has its own `isFile`.

const VALUES = {
  UV_FS_SYMLINK_DIR: 1,
  UV_FS_SYMLINK_JUNCTION: 2,
  O_RDONLY: 0,
  O_WRONLY: 1,
  O_RDWR: 2,
  UV_DIRENT_UNKNOWN: 0,
  UV_DIRENT_FILE: 1,
  UV_DIRENT_DIR: 2,
  UV_DIRENT_LINK: 3,
  UV_DIRENT_FIFO: 4,
  UV_DIRENT_SOCKET: 5,
  UV_DIRENT_CHAR: 6,
  UV_DIRENT_BLOCK: 7,
  S_IFMT: 61440,
  S_IFREG: 32768,
  S_IFDIR: 16384,
  S_IFCHR: 8192,
  S_IFBLK: 24576,
  S_IFIFO: 4096,
  S_IFLNK: 40960,
  S_IFSOCK: 49152,
  O_CREAT: 64,
  O_EXCL: 128,
  UV_FS_O_FILEMAP: 0,
  O_NOCTTY: 256,
  O_TRUNC: 512,
  O_APPEND: 1024,
  O_DIRECTORY: 65536,
  O_NOATIME: 262144,
  O_NOFOLLOW: 131072,
  O_SYNC: 1052672,
  O_DSYNC: 4096,
  O_DIRECT: 16384,
  O_NONBLOCK: 2048,
  S_IRWXU: 448,
  S_IRUSR: 256,
  S_IWUSR: 128,
  S_IXUSR: 64,
  S_IRWXG: 56,
  S_IRGRP: 32,
  S_IWGRP: 16,
  S_IXGRP: 8,
  S_IRWXO: 7,
  S_IROTH: 4,
  S_IWOTH: 2,
  S_IXOTH: 1,
  F_OK: 0,
  R_OK: 4,
  W_OK: 2,
  X_OK: 1,
  UV_FS_COPYFILE_EXCL: 1,
  COPYFILE_EXCL: 1,
  UV_FS_COPYFILE_FICLONE: 2,
  COPYFILE_FICLONE: 2,
  UV_FS_COPYFILE_FICLONE_FORCE: 4,
  COPYFILE_FICLONE_FORCE: 4
} as const

/** Node's table: no prototype, and every name a read-only number that shows when the table is listed. */
function readOnlyTable (): Readonly<typeof VALUES> {
  const descriptors = Object.fromEntries(Object.entries(VALUES).map(([name, value]) => [name, { value, enumerable: true, writable: false, configurable: false }]))
  // orivon:locked-global -- the object is fs.constants, a table of numbers Node locks read-only, never a page global
  return Object.defineProperties(Object.create(null) as object, descriptors) as Readonly<typeof VALUES>
}

export const FS_CONSTANTS: Readonly<typeof VALUES> = readOnlyTable()
