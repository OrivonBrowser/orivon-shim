// How the cost of a call grows with its input, for the tests of inputs that used to hold the page: a quadratic reader costs
// 64 times as much for 8 times the input, a linear one 8 times. The two sizes are timed in one process, each the best of
// several samples and each sample repeated until it lasts a few milliseconds, so what is asserted is a ratio, which a slow
// or loaded machine moves far less than any number of milliseconds.

const SAMPLES = 9
const SAMPLE_MILLISECONDS = 4

function best (run: () => void, repeats: number): number {
  let fastest = Infinity
  for (let sample = 0; sample < SAMPLES; sample++) {
    const start = performance.now()
    for (let again = 0; again < repeats; again++) run()
    fastest = Math.min(fastest, performance.now() - start)
  }
  return fastest
}

/** The cost per call of `large` over that of `small`, each a call prepared outside the timing. */
export function costRatio (small: () => void, large: () => void): number {
  small()
  large()
  const probe = performance.now()
  small()
  const once = Math.max(performance.now() - probe, 0.001)
  const repeats = Math.max(1, Math.ceil(SAMPLE_MILLISECONDS / once))
  // Unit costs: the large call is timed for one repeat in `repeats` so that a call that lasts seconds does not make a test that does.
  const largeRepeats = Math.max(1, Math.ceil(repeats / 8))
  return (best(large, largeRepeats) / largeRepeats) / (best(small, repeats) / repeats)
}
