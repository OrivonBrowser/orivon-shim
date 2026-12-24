// Memory shared between the programs of a family (fixtures/linux-shared.c). Each expected text is what the same source
// prints on Linux.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture, type FixtureBuild } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const run = async (mode: string, build: FixtureBuild): Promise<RunResult> =>
  await runProgram(fixture('linux-shared', build), { guestSource, args: ['linux-shared.wasm', mode] })

const done = (stdout: string): RunResult => ({ code: 0, signal: null, stderr: '', stdout })

describe('shared memory', () => {
  it('attaches System V segments, across fork and after removal', async () => {
    expect(await run('segments', 'asyncify')).toEqual(done('id >= 0 1\nshmget(key, 100000, IPC_CREAT | IPC_EXCL | 0600) == -1 && errno == EEXIST 1\nshmget(key, 1, 0) == id 1\nshmget(key, 200000, 0) == -1 && errno == EINVAL 1\nshmget(key + 9, 100, 0) == -1 && errno == ENOENT 1\nshmget(IPC_PRIVATE, 0, 0600) == -1 && errno == EINVAL 1\np != (char *)-1 1\np[0] == 0 && p[99999] == 0 1\nshmctl(id, IPC_STAT, &ds) 0\nds.shm_segsz == 100000 1\nds.shm_nattch 1\nds.shm_cpid == getpid() 1\nds.shm_lpid == getpid() 1\n(ds.shm_perm.mode & 0777) == 0600 1\nds.shm_perm.uid == getuid() 1\nds.shm_atime > 0 1\nds.shm_dtime == 0 1\nds.shm_nattch 2\nstrcmp(p, "from the parent") == 0 1\nq != (char *)-1 && strcmp(q, "from the child") == 0 1\nshmdt(q) 0\nWEXITSTATUS(status) 3\nparent reads: from the child\nds.shm_nattch 1\nds.shm_lpid == child 1\nds.shm_dtime > 0 1\nshmctl(id, IPC_RMID, NULL) 0\nshmget(key, 1, 0) == -1 && errno == ENOENT 1\n(ds.shm_perm.mode & 01000) != 0 1\nafter RMID: still there\nshmdt(p) 0\nshmctl(id, IPC_STAT, &ds) == -1 && errno == EINVAL 1\nshmdt(p) == -1 && errno == EINVAL 1\nshmat(id, NULL, 0) == (void *)-1 && errno == EINVAL 1\nread(kernel_reads[0], r, 12) == 12 1\ninto shared\nwrite(kernel_reads[1], r, 4) == 4 1\nftok("/nonexistent", \'a\') == -1 && errno == ENOENT 1\n'))
  })

  it('shares anonymous memory and process-shared locks with the children of fork', async () => {
    expect(await run('mapped', 'asyncify')).toEqual(done('s != MAP_FAILED 1\nprivate != MAP_FAILED 1\npthread_mutexattr_setpshared(&ma, PTHREAD_PROCESS_SHARED) 0\npthread_mutex_init(&s->lock, &ma) 0\npthread_condattr_setpshared(&ca, PTHREAD_PROCESS_SHARED) 0\npthread_rwlockattr_setpshared(&ra, PTHREAD_PROCESS_SHARED) 0\npthread_barrierattr_setpshared(&ba, PTHREAD_PROCESS_SHARED) 0\npthread_barrier_init(&s->barrier, &ba, 4) 0\nsem_init(&s->go, 1, 0) 0\nsem_init(&s->done, 1, 0) 0\natomic_load(&s->counter) 60000\ns->plain 60000\nordinary 1\nprivate[0] 0\nwritten by a child and its child\nmadvise(s, sizeof *s, MADV_NORMAL) 0\nmincore(s, 4096, in) 0\nin[0] & 1 1\nmprotect(s, 4096, PROT_READ | PROT_WRITE) 0\nmsync(s, 4096, MS_SYNC) 0\nmunmap(s, sizeof *s) 0\nbigger != MAP_FAILED 1\nbigger[(3 << 20) - 1] 7\nmunmap(bigger, 5 << 20) 0\n'))
  })

  it('maps files shared: memory, read and write see each other', async () => {
    expect(await run('files', 'asyncify')).toEqual(done('--- file\na != MAP_FAILED 1\nmapped: in the file\nsecond view: through memory\nread before msync: through memory\nmemory after write: through a write\nparent: from the child\nftruncate(fd, 100000) 0\nmsync(a, 8192, MS_SYNC) 0\nafter msync: from the child\nftruncate(fd, 4) 0\na[0] == \'f\' && a[4] == 0 1\nst.st_size 4\nmunmap(a, 8192) 0\nmunmap(b, 8192) 0\nshm >= 0 1\n--- shm_open\na != MAP_FAILED 1\nmapped: in the file\nsecond view: through memory\nread before msync: through memory\nmemory after write: through a write\nparent: from the child\nftruncate(fd, 100000) 0\nmsync(a, 8192, MS_SYNC) 0\nafter msync: from the child\nftruncate(fd, 4) 0\na[0] == \'f\' && a[4] == 0 1\nst.st_size 4\nmunmap(a, 8192) 0\nmunmap(b, 8192) 0\nshm_unlink("/orivon-test") 0\n--- memfd\na != MAP_FAILED 1\nmapped: in the file\nsecond view: through memory\nread before msync: through memory\nmemory after write: through a write\nparent: from the child\nftruncate(fd, 100000) 0\nmsync(a, 8192, MS_SYNC) 0\nafter msync: from the child\nftruncate(fd, 4) 0\na[0] == \'f\' && a[4] == 0 1\nst.st_size 4\nmunmap(a, 8192) 0\nmunmap(b, 8192) 0\nafter close: written by a gone child\nfile after munmap: written by a gon\nmmap(NULL, 4096, PROT_WRITE, MAP_SHARED, fd, 0) == MAP_FAILED && errno == EACCES 1\n'))
  })

  it('hands a robust mutex on when its owner is gone', async () => {
    expect(await run('robust', 'asyncify')).toEqual(done('pthread_mutexattr_setpshared(&ma, PTHREAD_PROCESS_SHARED) 0\npthread_mutexattr_setrobust(&ma, PTHREAD_MUTEX_ROBUST) 0\npthread_mutex_init(&s->lock, &ma) 0\n--- the owner exits\ngot == EOWNERDEAD 1\npthread_mutex_consistent(&s->lock) 0\npthread_mutex_unlock(&s->lock) 0\npthread_mutex_lock(&s->lock) 0\npthread_mutex_unlock(&s->lock) 0\n--- the owner is killed\ngot == EOWNERDEAD 1\npthread_mutex_consistent(&s->lock) 0\npthread_mutex_unlock(&s->lock) 0\npthread_mutex_lock(&s->lock) 0\npthread_mutex_unlock(&s->lock) 0\n'))
  })

  it('gives two views of one file the same bytes', async () => {
    expect(await run('views', 'exceptions')).toEqual(done('strcmp(a + 65536, "one file") == 0 1\nstrcmp(c, "one file") == 0 1\nmunmap(b, 200000) 0\nmunmap(c, 4096) 0\none file\nmunmap(a, 200000) 0\none file\nm[0] 5\nmunmap(m, 4096) 0\n'))
  })

  it('shares named memory with a program it spawns, as it grows', async () => {
    expect(await run('spawned', 'exceptions')).toEqual(done('S != MAP_FAILED 1\nposix_spawn(&child, "/proc/self/exe", NULL, NULL, args, environ) 0\nbig != MAP_FAILED 1\natomic_fetch_add(&big[(8 << 20) / 4 - 1], 1) 41\natomic_load(&big[(8 << 20) / 4 - 1]) 42\nstatus 0\natomic_load(&S->hits) 20000\nS->plain 20000\n'))
  })
})
