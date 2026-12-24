// The stages of a program's start, each a mark in the timings of the developer tools' Performance panel, on the thread it
// happened on. Only for the Workers of a kernel and its guests: a page's marks are the app's. Nothing is kept.

export function stamp (stage: string): void {
  const label = `orivon program: ${stage}`
  globalThis.performance.mark(label)
  globalThis.performance.clearMarks(label)
}
