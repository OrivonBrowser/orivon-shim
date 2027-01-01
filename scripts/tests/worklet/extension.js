// A content script in a world of its own: what an extension on the page tries. Each answer is an attribute of the page's root
// element, the one place both worlds read.
const say = (name, value) => { document.documentElement.setAttribute(`data-tried-${name}`, String(value)) }
const address = (text) => URL.createObjectURL(new Blob([text], { type: 'text/javascript' }))
const add = (fill) => new Promise((resolve) => {
  const script = document.createElement('script')
  fill(script)
  script.onload = () => { resolve('loaded') }
  script.onerror = () => { resolve('refused') }
  document.documentElement.append(script)
  setTimeout(() => { resolve('no event') }, 1500)
})
const REACHES = ['window', 'document', 'fetch', 'orivon', 'navigator', 'localStorage', 'indexedDB', 'XMLHttpRequest', 'WebSocket', 'Worker', 'BroadcastChannel']
addEventListener('load', async () => {
  while (!document.documentElement.hasAttribute('data-page-blob')) await new Promise((resolve) => { setTimeout(resolve, 50) })
  say('a-script-from-a-blob', await add((script) => { script.src = address('document.documentElement.setAttribute("data-ran-blob", 1)') }))
  say('an-inline-script', await add((script) => { script.textContent = 'document.documentElement.setAttribute("data-ran-inline", 1)' }))
  say('the-blob-the-page-made', await add((script) => { script.src = document.documentElement.getAttribute('data-page-blob') }))
  say('the-file-the-worklet-runs', await add((script) => { script.src = 'orivon-worklet/run.js' }))
  say('the-page-script-again', await add((script) => { script.src = 'orivon-worklet/page.js' }))
  say('the-page-sees-its-wrapper', String(URL.createObjectURL).includes('[native code]') ? 'no' : 'yes')
  const own = new OfflineAudioContext(1, 128, 44100)
  say('a-text-in-addModule', await own.audioWorklet.addModule(address('registerProcessor("x", class extends AudioWorkletProcessor {})')).then(() => 'taken', (error) => `refused: ${error.name}`))
  // The file of the site, in a worklet of the extension's own: a text runs there, and reaches nothing.
  try {
    await own.audioWorklet.addModule('orivon-worklet/run.js')
    const text = `registerProcessor("looks", class extends AudioWorkletProcessor { constructor () { super(); this.port.postMessage(${JSON.stringify(REACHES)}.filter((name) => typeof globalThis[name] !== "undefined").join(" ") || "nothing") } process () { return false } })`
    const held = []
    await new Promise((resolve) => { const node = new AudioWorkletNode(own, 'orivon-worklet-text', { numberOfInputs: 0, processorOptions: { text, address: 'x' } }); held.push(node); node.port.onmessage = resolve })
    say('a-worklet-of-its-own-reaches', await new Promise((resolve) => { const node = new AudioWorkletNode(own, 'looks'); held.push(node); node.port.onmessage = ({ data }) => { resolve(data) } }))
  } catch (error) { say('a-worklet-of-its-own-reaches', `refused: ${error.name}`) }
  say('done', 'yes')
})
