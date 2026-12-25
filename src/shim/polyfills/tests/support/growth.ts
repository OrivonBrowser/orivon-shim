// How the cost of a call grows with its input, for the tests of inputs that used to hold the page: a quadratic reader costs
// 64 times as much for 8 times the input, a linear one 8 times. The two sizes are timed in one process and in turns, so
// that a machine busy for a while is busy for both, each the best of several samples and each sample repeated until it
// lasts a few milliseconds. What is asserted is a ratio, which a slow or loaded machine moves far less than any number of
// milliseconds.

const SAMPLES = 9
const SAMPLE_MILLISECONDS = 4
/** A ratio above this one is sampled further, to tell a busy machine from a costly reader, whose ratio stays. */
const CLEARLY_LINEAR = 20
const MOST_SAMPLES = 4 * SAMPLES

function timed (run: () => void, repeats: number): number {
  const start = performance.now()
  for (let again = 0; again < repeats; again++) run()
  return (performance.now() - start) / repeats
}

/** The cost per call of `large` over that of `small`, each a call prepared outside the timing. */
export function costRatio (small: () => void, large: () => void): number {
  small()
  large()
  const once = Math.max(timed(small, 1), 0.001)
  const repeats = Math.max(1, Math.ceil(SAMPLE_MILLISECONDS / once))
  // Unit costs: the large call is timed for one repeat in `repeats` so that a call that lasts seconds does not make a test that does.
  const largeRepeats = Math.max(1, Math.ceil(repeats / 8))
  let ofSmall = Infinity
  let ofLarge = Infinity
  for (let sample = 0; sample < SAMPLES || (sample < MOST_SAMPLES && ofLarge / ofSmall > CLEARLY_LINEAR); sample++) {
    ofSmall = Math.min(ofSmall, timed(small, repeats))
    ofLarge = Math.min(ofLarge, timed(large, largeRepeats))
  }
  return ofLarge / ofSmall
}
