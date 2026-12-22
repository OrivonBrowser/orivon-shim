// The page's `setTimeout` and `clearTimeout` as they were when the runner was loaded. A test may turn on `mock.timers`,
// which replaces the page's timer functions, and the runner's own timers (a test's timeout, `t.waitFor`, the tick that
// ends a run) must keep running on real time. Node's runner holds the functions it destructured from `timers` in the
// same way.

const page = globalThis

export const setTimeout = page.setTimeout.bind(page)
export const clearTimeout = page.clearTimeout.bind(page)
