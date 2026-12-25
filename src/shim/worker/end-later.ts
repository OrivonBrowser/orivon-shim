// How the page ends the Worker of a WASIX program that is over. That Worker closes itself once the Workers of its threads
// are gone (runtime-spawn-wasix.ts): ended here at once, it would leave them running in the browser, each with the
// program's memory.

const ENDED_WORKER_MS = 1000

export function endLater (worker: { terminate: () => void } | undefined): void {
  setTimeout(() => { worker?.terminate() }, ENDED_WORKER_MS)
}
