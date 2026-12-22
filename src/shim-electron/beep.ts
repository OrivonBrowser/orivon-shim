// `shell.beep`: a 200 ms tone of the realm's Web Audio. The browser keeps a page that has had no click silent, as it
// would keep any sound of the page's.

export interface BeepRealm { readonly AudioContext?: typeof AudioContext }

export function createBeep (realm: BeepRealm): () => void {
  let audio: AudioContext | undefined
  return () => {
    const Audio = realm.AudioContext
    if (Audio === undefined) return
    try {
      audio ??= new Audio()
      void audio.resume?.()
      const tone = audio.createOscillator()
      const volume = audio.createGain()
      tone.frequency.value = 800
      volume.gain.value = 0.1
      tone.connect(volume).connect(audio.destination)
      tone.start()
      tone.stop(audio.currentTime + 0.2)
    } catch (error) {
      console.warn('shell.beep: no tone could be made', error)
    }
  }
}
