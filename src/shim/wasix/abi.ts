// Every function a program may import, with the type of each argument: `i` an i32, `I` an i64. The types are the ones the
// WASIX C library v2026-10-02.1 imports them with. A call is known on the channel (channel.ts) by its place in CALL_NAMES.

/** Which module a program imports a function from. The WASIX module also serves every function of preview 1. */
export const PREVIEW1 = 'wasi_snapshot_preview1'
export const WASIX = 'wasix_32v1'
export const THREADS = 'wasi'
/** Linux calls WASIX has no function for, by number (kernel/calls/linux.ts), and the engine's Intl. */
export const ORIVON = 'orivon_32v1'

export const SIGNATURES = {
  // wasi_snapshot_preview1
  args_get: 'ii', args_sizes_get: 'ii', clock_res_get: 'ii', clock_time_get: 'iIi', environ_get: 'ii',
  environ_sizes_get: 'ii', fd_advise: 'iIIi', fd_allocate: 'iII', fd_close: 'i', fd_datasync: 'i',
  fd_fdstat_get: 'ii', fd_fdstat_set_flags: 'ii', fd_fdstat_set_rights: 'iII', fd_filestat_get: 'ii',
  fd_filestat_set_size: 'iI', fd_filestat_set_times: 'iIIi', fd_pread: 'iiiIi', fd_prestat_dir_name: 'iii',
  fd_prestat_get: 'ii', fd_pwrite: 'iiiIi', fd_read: 'iiii', fd_readdir: 'iiiIi', fd_renumber: 'ii', fd_seek: 'iIii',
  fd_sync: 'i', fd_tell: 'ii', fd_write: 'iiii', path_create_directory: 'iii', path_filestat_get: 'iiiii',
  path_filestat_set_times: 'iiiiIIi', path_link: 'iiiiiii', path_open: 'iiiiiIIii', path_readlink: 'iiiiii',
  path_remove_directory: 'iii', path_rename: 'iiiiii', path_symlink: 'iiiii', path_unlink_file: 'iii',
  poll_oneoff: 'iiii', proc_exit: 'i', proc_raise: 'i', random_get: 'ii', sched_yield: '', sock_accept: 'iii',
  sock_recv: 'iiiiii', sock_send: 'iiiii', sock_shutdown: 'ii',
  // wasix_32v1
  call_dynamic: 'iiiiii', callback_signal: 'ii', chdir: 'ii', clock_time_set: 'iI', closure_allocate: 'i',
  closure_free: 'i', closure_prepare: 'iiiiiii', context_create: 'ii', context_destroy: 'I', context_switch: 'I',
  dl_invalid_handle: 'i', dlopen: 'iiiiiiii', dlsym: 'iiiiii', epoll_create: 'i', epoll_ctl: 'iiii',
  epoll_wait: 'iiiIi', fd_dup: 'ii', fd_dup2: 'iiii', fd_event: 'Iii', fd_fdflags_get: 'ii', fd_fdflags_set: 'ii',
  fd_pipe: 'ii', futex_wait: 'iiii', futex_wake: 'ii', futex_wake_all: 'ii', getcwd: 'ii', path_open2: 'iiiiiIIiii',
  port_addr_add: 'i', port_addr_clear: '', port_addr_list: 'ii', port_addr_remove: 'i', port_bridge: 'iiiii',
  port_dhcp_acquire: '', port_gateway_set: 'i', port_mac: 'i', port_route_add: 'iiii', port_route_clear: '',
  port_route_list: 'ii', port_route_remove: 'i', port_unbridge: '', proc_exec: 'iiii', proc_exec2: 'iiiiii',
  proc_exec3: 'iiiiiiiii', proc_exec4: 'iiiiiiiii', proc_exit2: 'i', proc_fork: 'ii', proc_fork_env: 'i',
  proc_id: 'i', proc_join: 'iii', proc_parent: 'ii', proc_raise_interval: 'iIi', proc_signal: 'ii',
  proc_signals_get: 'i', proc_signals_sizes_get: 'i', proc_snapshot: '', proc_spawn: 'iiiiiiiiiiiii',
  proc_spawn2: 'iiiiiiiiiiiiii', proc_spawn3: 'iiiiiiiiiiiiii', reflect_signature: 'iiiiii', resolve: 'iiiiii',
  sock_accept_v2: 'iiii', sock_addr_local: 'ii', sock_addr_peer: 'ii', sock_bind: 'ii', sock_connect: 'ii',
  sock_get_opt_flag: 'iii', sock_get_opt_size: 'iii', sock_get_opt_time: 'iii', sock_join_multicast_v4: 'iii',
  sock_join_multicast_v6: 'iii', sock_leave_multicast_v4: 'iii', sock_leave_multicast_v6: 'iii', sock_listen: 'ii',
  sock_open: 'iiii', sock_pair: 'iiiii', sock_recv_from: 'iiiiiii', sock_send_file: 'iiIIi', sock_send_to: 'iiiiii',
  sock_set_opt_flag: 'iii', sock_set_opt_size: 'iiI', sock_set_opt_time: 'iii', sock_status: 'ii',
  stack_checkpoint: 'ii', stack_restore: 'iI', thread_exit: 'i', thread_id: 'i', thread_join: 'i',
  thread_parallelism: 'i', thread_signal: 'ii', thread_sleep: 'I', thread_spawn_v2: 'ii', tty_get: 'i', tty_set: 'i',
  // wasi
  'thread-spawn': 'i',
  // An older name of thread_spawn_v2 that Wasmer still answers to.
  thread_spawn: 'ii',
  // orivon_32v1: (number, a, b, c, d, e, f), answered with an i64.
  syscall: 'iIIIIII',
  // orivon_32v1: (operation, handle, in, its length, out, its length), answered in the guest (guest/local/intl.ts).
  intl: 'iiiiii'
} as const satisfies Readonly<Record<string, string>>

/**
 * Calls the guest's own runtime makes, which no program can import: the kernel's half of what a guest function starts.
 * Add at the end, with the area of the call as a prefix.
 */
export const PRIVATE_SIGNATURES = {
  /** The entry function returned: (kind of ending, value). */
  $ended: 'ii',
  /** fork: (where the child's number goes, the saved stack's address, its length). */
  $fork_copy: 'iii',
  /** vfork: (where the child's number goes); the thread is the child until it leaves. */
  $fork_borrow: 'i',
  /** A first shared mapping: (the saved stack's address, its length). The thread goes on in a module with the arena. */
  $share_memory: 'ii',
  /** A signal's default action ran and the program ends by it: (signal). */
  $signal_exit: 'i',
  // Libraries (kernel/calls/libraries.ts): the record of what every thread has to hold, and the files behind it.
  $dl_lock: '',
  $dl_unlock: '',
  $dl_needed: '',
  $dl_open: 'iiiii',
  $dl_bytes: 'ii',
  /** The next four are followed by JSON in the channel's data: (its length). */
  $dl_commit: 'i',
  $dl_functions: 'ii',
  $dl_unload: 'i',
  $dl_give: 'i',
  /** (handle), or 0 to be told alone what holds libraries. */
  $dl_close: 'i',
  /** A table slot a closed library left, or the end of the longest table, negative. */
  $dl_slot: '',
  $dl_slots: 'ii',
  $dl_log: 'i',
  $dl_applied: 'i',
  $dl_fail: 'iii',
  $dl_closure: 'iiiiiii',
  $dl_closure_free: 'i',
  /** Followed by JSON, as `$dl_commit`: closure slots that are given up. */
  $dl_clear: 'i',
  $dl_level: '',
  /** A write the thread goes on from without an answer: (the file's place, the bytes in the channel's data, the write's number). */
  $post: 'iii',
  /** A thread that does nothing but yield asks whether the family waits for the browser; answered once it does not, or AGAIN after a moment. */
  $yield: '',
  /** A wait on a futex for some milliseconds ended much later than it said. */
  $clock: ''
} as const satisfies Readonly<Record<string, string>>

export type CallName = keyof typeof SIGNATURES
export type PrivateCallName = keyof typeof PRIVATE_SIGNATURES
export type AnyCallName = CallName | PrivateCallName
/** What a program imports from `orivon_32v1` that a guest answers itself, so it has no number on the channel. */
export type GuestOnlyName = 'dl_modules' | 'dl_address' | 'dl_next' | 'dl_close' | 'preempt' | 'context_own_stack' | 'context_rest' | 'code_slots' | 'code_fill' | 'code_install' | 'code_keep'

export const CALL_NAMES: readonly AnyCallName[] = [...Object.keys(SIGNATURES), ...Object.keys(PRIVATE_SIGNATURES)] as AnyCallName[]
const NUMBERS: ReadonlyMap<string, number> = new Map(CALL_NAMES.map((name, index) => [name, index]))

export function callNumber (name: AnyCallName): number {
  return NUMBERS.get(name) as number
}

export function signatureOf (name: AnyCallName): string {
  return name in SIGNATURES ? SIGNATURES[name as CallName] : PRIVATE_SIGNATURES[name as PrivateCallName]
}

/** The calls whose result is an i64. The channel carries 32 bits of it, which every answer here fits. */
export const WIDE_RESULT: ReadonlySet<string> = new Set<CallName>(['syscall'])

/** The calls that never answer an errno: the program declares them with no result. */
export const NO_RESULT: ReadonlySet<string> = new Set<CallName>([
  'proc_exit', 'proc_exit2', 'proc_exec', 'proc_exec2', 'thread_exit', 'stack_restore', 'callback_signal'
])
