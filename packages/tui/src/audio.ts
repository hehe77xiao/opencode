import { Audio, type AudioErrorContext, type AudioPlayOptions, type AudioSound } from "@opentui/core"
import { readFile } from "node:fs/promises"

const IDLE_POLL_MS = 250
// Chimes are 0.4-0.7s and notifications arrive in bursts (several subagent_done in one
// second, a question followed by a permission). Requiring this many consecutive idle
// polls keeps one burst on a single device session instead of stopping and restarting it.
const IDLE_RELEASE_POLLS = 4
// A stats read that fails counts as still playing so it cannot cut a chime short; this
// bounds those reads so an engine that stopped reporting is not polled for the rest of
// the process.
const IDLE_STATS_POLLS = 40

let audio: Audio | null | undefined
const sounds = new Map<string, Promise<AudioSound | null>>()
let cancelIdleWatch: (() => void) | undefined

function getAudio() {
  if (audio !== undefined) return audio
  try {
    const next = Audio.create({ autoStart: false })
    next.on("error", (error: Error, context: AudioErrorContext) => {
      console.debug("tui audio error", { error, context })
    })
    audio = next
    return next
  } catch (error) {
    console.debug("failed to create tui audio", { error })
    audio = null
    return null
  }
}

export function loadSoundFile(file: string) {
  const current = getAudio()
  if (!current) return Promise.resolve(null)
  const cached = sounds.get(file)
  if (cached) return cached
  const task = readFile(file)
    .then((bytes) => current.loadSound(bytes))
    .catch((error) => {
      console.debug("failed to load tui sound", { file, error })
      return null
    })
  sounds.set(file, task)
  return task
}

export function play(sound: AudioSound, options?: AudioPlayOptions) {
  const current = getAudio()
  if (!current) return null
  if (!current.isStarted() && !current.start()) return null
  const voice = current.play(sound, options)
  if (current.isStarted()) watchUntilIdle(current)
  return voice
}

export function isStarted() {
  return audio?.isStarted() ?? false
}

export function dispose() {
  cancelIdleWatch?.()
  cancelIdleWatch = undefined
  audio?.dispose()
  audio = undefined
  sounds.clear()
}

// A running playback device holds a system-wide sleep assertion while it is
// open (on macOS coreaudiod prevents idle sleep for every process with an
// active audio output), so stop it once the attention sound is over.
// The next play() starts the device again. OpenTUI Audio has no per-voice
// ended event, so finish detection polls the mixer's active voice count and
// waits out IDLE_RELEASE_POLLS quiet polls before releasing the device.
export type AudioDevice = Pick<Audio, "getStats" | "stop">

export function watchUntilIdle(device: AudioDevice) {
  cancelIdleWatch?.()
  let idlePolls = 0
  let unreadablePolls = 0
  const timer = setInterval(() => {
    const stats = device.getStats()
    if (stats === null) {
      unreadablePolls += 1
      if (unreadablePolls < IDLE_STATS_POLLS) return
      // The engine stopped reporting, so the device is already released: end the
      // watch without calling stop(), which would only re-emit the same failure.
      stopWatch()
      return
    }
    unreadablePolls = 0
    if (stats.voicesActive > 0) {
      idlePolls = 0
      return
    }
    idlePolls += 1
    if (idlePolls < IDLE_RELEASE_POLLS) return
    stopWatch()
    device.stop()
  }, IDLE_POLL_MS)
  timer.unref()

  function stopWatch() {
    clearInterval(timer)
    cancelIdleWatch = undefined
  }
  cancelIdleWatch = stopWatch
}
