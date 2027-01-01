// The page both runs of `worklet-text-browser.test.ts` open: what an app does with an audio worklet made from text. `window.report`
// holds one answer a case, in words, so that the page under Orivon's policy can be held to the one under none.
const address = (text, type = 'text/javascript') => URL.createObjectURL(new Blob([text], { type }))
const offline = (length = 1280) => new OfflineAudioContext(1, length, 44100)
/** A processor called `name` whose output is `level`, after `first`. */
const steady = (name, level = '0.5', first = '') => `${first}\nregisterProcessor(${JSON.stringify(name)}, class extends AudioWorkletProcessor { process (_in, [[out]]) { out.fill(${level}); return true } })`
/** The level a context plays once `name` is connected in it. */
async function level (context, name) {
  new AudioWorkletNode(context, name).connect(context.destination)
  return (await context.startRendering()).getChannelData(0)[600]
}
/** What the processor `name` posts as it is made. */
const posted = (context, name) => new Promise((resolve) => { const node = new AudioWorkletNode(context, name); window.kept = node; node.port.onmessage = ({ data }) => { resolve(data) } })
const refusal = (promise) => promise.then(() => 'taken', (error) => `refused: ${error.name}`)

const cases = {
  'plays what the text says': async () => {
    const context = offline()
    await context.audioWorklet.addModule(address(steady('half')))
    return await level(context, 'half')
  },
  'in a context that is suspended': async () => {
    const context = new AudioContext()
    await context.suspend()
    await context.audioWorklet.addModule(address(steady('asleep')))
    new AudioWorkletNode(context, 'asleep')
    return context.state
  },
  'an address taken back before': async () => {
    const url = address(steady('late'))
    URL.revokeObjectURL(url)
    return await refusal(offline().audioWorklet.addModule(url))
  },
  'the same address twice, and at once': async () => {
    const context = offline()
    const url = address(steady('twice'))
    await Promise.all([context.audioWorklet.addModule(url), context.audioWorklet.addModule(url)])
    await context.audioWorklet.addModule(url)
    return await level(context, 'twice')
  },
  'the same address in two contexts': async () => {
    const url = address(steady('both'))
    const [one, two] = [offline(), offline()]
    await one.audioWorklet.addModule(url)
    await two.audioWorklet.addModule(url)
    return [await level(one, 'both'), await level(two, 'both')].join(' ')
  },
  'a URL object, and a hash': async () => {
    const context = offline()
    await context.audioWorklet.addModule(new URL(`${address(steady('hash'))}#part`))
    return await level(context, 'hash')
  },
  'a text with import.meta': async () => {
    const context = offline()
    const url = address('registerProcessor("meta", class extends AudioWorkletProcessor { constructor () { super(); this.port.postMessage(import.meta.url) } process () { return false } })')
    await context.audioWorklet.addModule(url)
    return await posted(context, 'meta') === url ? 'its own address' : 'another address'
  },
  'a text that exports': async () => {
    const context = offline()
    await context.audioWorklet.addModule(address(steady('exports', 'level', 'export const level = 0.25\nexport { level as loud }\nexport default class {}')))
    return await level(context, 'exports')
  },
  'a text that waits at its top level': async () => {
    const context = offline()
    await context.audioWorklet.addModule(address(steady('waits', 'level', 'const level = await Promise.resolve(0.75)')))
    return await level(context, 'waits')
  },
  'two texts with the same names at their top level': async () => {
    const context = offline()
    await context.audioWorklet.addModule(address(steady('first', 'level', 'const level = 0.1')))
    await context.audioWorklet.addModule(address(steady('second', 'level', 'const level = 0.5')))
    return await level(context, 'second')
  },
  'a global the text leaves, read by the next': async () => {
    const context = offline()
    await context.audioWorklet.addModule(address('globalThis.shared = 0.5'))
    await context.audioWorklet.addModule(address(steady('shared', 'shared')))
    return await level(context, 'shared')
  },
  'strict, as a module is': async () => {
    const context = offline()
    await context.audioWorklet.addModule(address('registerProcessor("strict", class extends AudioWorkletProcessor { constructor () { super(); this.port.postMessage((function () { return this === undefined })()) } process () { return false } })'))
    return await posted(context, 'strict')
  },
  'a text that is no script': async () => await refusal(offline().audioWorklet.addModule(address('this is no script'))),
  'a module that is no script': async () => await refusal(offline().audioWorklet.addModule(address('export const = 1'))),
  'a text that throws': async () => await refusal(offline().audioWorklet.addModule(address('throw new RangeError("on purpose")'))),
  'a name that is taken': async () => {
    const context = offline()
    await context.audioWorklet.addModule(address(steady('taken')))
    return await refusal(context.audioWorklet.addModule(address(steady('taken'))))
  },
  'an empty text': async () => await refusal(offline().audioWorklet.addModule(address(''))),
  'a file of the site': async () => {
    const context = offline()
    await context.audioWorklet.addModule('file-worklet.js')
    return await level(context, 'file')
  },
  'a text beside a file of the site': async () => {
    const context = offline()
    await context.audioWorklet.addModule('file-worklet.js')
    await context.audioWorklet.addModule(address(steady('beside', '0.3')))
    return (await level(context, 'beside')).toFixed(2)
  },
  'a text that imports a file of the site': async () => {
    const context = offline()
    const added = await refusal(context.audioWorklet.addModule(address(steady('imports', 'level', `import { level } from ${JSON.stringify(new URL('level.js', document.baseURI).href)}`))))
    return added === 'taken' ? await level(context, 'imports') : added
  },
  'an import() in the text': async () => {
    const context = offline()
    await context.audioWorklet.addModule(address(`registerProcessor("dynamic", class extends AudioWorkletProcessor { constructor () { super(); import(${JSON.stringify(new URL('level.js', document.baseURI).href)}).then(() => this.port.postMessage("taken"), (error) => this.port.postMessage("refused: " + error.name)) } process () { return false } })`))
    return await posted(context, 'dynamic')
  },
  'a script made from text': async () => await new Promise((resolve) => {
    const script = document.createElement('script')
    script.src = address('window.ranAsAScript = true')
    script.onload = () => { resolve(window.ranAsAScript === true ? 'ran' : 'did not run') }
    script.onerror = () => { resolve('refused') }
    document.head.append(script)
  }),
  'an import() of a text': async () => await import(address('export const answer = 42')).then(({ answer }) => answer, () => 'refused'),
  'the methods of the page': async () => {
    const shape = (holder, name) => { const { configurable, enumerable, writable, value } = Object.getOwnPropertyDescriptor(holder, name); return [name, configurable, enumerable, writable, value.name, value.length].join(',') }
    return [shape(URL, 'createObjectURL'), shape(URL, 'revokeObjectURL'), shape(Worklet.prototype, 'addModule')].join(' ')
  }
}
const within = (promise) => Promise.race([promise, new Promise((resolve) => { setTimeout(() => { resolve('no answer in 8 s') }, 8000) })])
window.report = (async () => {
  const answers = {}
  for (const [name, run] of Object.entries(cases)) answers[name] = String(await within(run().catch((error) => `failed: ${error.name}: ${error.message}`)))
  return answers
})()
