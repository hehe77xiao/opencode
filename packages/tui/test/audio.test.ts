import { expect, jest, test } from "bun:test"
import { defaultSoundPath } from "#attention-sounds"
import { dispose, isStarted, loadSoundFile, play, watchUntilIdle } from "../src/audio"

// The release watch has only getStats() to read, so the fake answers one entry per poll;
// null means a failed stats read, and the last entry repeats forever. 40 polls fit the
// 10s the cases advance the clock by, so a bounded watch always ends inside them.
function fakeEngine(reads: Array<number | null>) {
  const state = { stopCount: 0, statsReads: 0 }
  let index = 0
  return {
    state,
    engine: {
      getStats: () => {
        state.statsReads += 1
        const voicesActive = reads[Math.min(index++, reads.length - 1)]
        if (voicesActive === null) return null
        return { soundsLoaded: 1, voicesActive, framesMixed: 0n, lockMisses: 0, lastPeak: 0, lastRms: 0 }
      },
      stop: () => {
        state.stopCount += 1
        return true
      },
    },
  }
}

test("holds the device through the silence window, then stops it exactly once", () => {
  jest.useFakeTimers()
  try {
    const { engine, state } = fakeEngine([0])
    watchUntilIdle(engine)
    let polls = 0
    while (state.stopCount === 0 && polls < 40) {
      jest.advanceTimersToNextTimer()
      polls += 1
    }
    expect(polls).toBeGreaterThan(1)
    expect(polls).toBeLessThan(40)
    expect(state.stopCount).toBe(1)
    jest.advanceTimersByTime(10_000)
    expect(state.stopCount).toBe(1)
    expect(state.statsReads).toBe(polls)
  } finally {
    jest.useRealTimers()
  }
})

test("keeps the device claimed while a voice is still playing", () => {
  jest.useFakeTimers()
  try {
    const { engine, state } = fakeEngine([1])
    watchUntilIdle(engine)
    jest.advanceTimersByTime(30_000)
    expect(state.stopCount).toBe(0)
    expect(state.statsReads).toBeGreaterThan(1)
  } finally {
    jest.useRealTimers()
  }
})

test("counts a failed stats read as playing, then ends a watch that never reads stats again", () => {
  jest.useFakeTimers()
  try {
    const { engine, state } = fakeEngine([null])
    watchUntilIdle(engine)
    jest.advanceTimersByTime(10_000)
    expect(state.statsReads).toBe(40)
    expect(state.stopCount).toBe(0)
    jest.advanceTimersByTime(10_000)
    expect(state.statsReads).toBe(40)
  } finally {
    jest.useRealTimers()
  }
})

test("keeps the release watch across a transient stats failure", () => {
  jest.useFakeTimers()
  try {
    const { engine, state } = fakeEngine([null, 1, 0])
    watchUntilIdle(engine)
    let polls = 0
    while (state.stopCount === 0 && polls < 40) {
      jest.advanceTimersToNextTimer()
      polls += 1
    }
    expect(state.stopCount).toBe(1)
    expect(state.statsReads).toBe(6)
  } finally {
    jest.useRealTimers()
  }
})

test("dispose cancels a pending release", () => {
  jest.useFakeTimers()
  try {
    const { engine, state } = fakeEngine([0])
    watchUntilIdle(engine)
    dispose()
    jest.advanceTimersByTime(10_000)
    expect(state.statsReads).toBe(0)
    expect(state.stopCount).toBe(0)
  } finally {
    jest.useRealTimers()
  }
})

// The same contract on a real device and engine. CI runners have no audio device, so
// play() returns null there and this case is a no-op; it exercises the actual CoreAudio
// claim wherever one exists.
test("play starts the device and the idle watch stops it after the sound finishes", async () => {
  const sound = await loadSoundFile(defaultSoundPath)
  if (sound == null) return
  const voice = play(sound, { volume: 0 })
  if (voice == null) return
  try {
    expect(isStarted()).toBe(true)
    const deadline = Date.now() + 10_000
    while (isStarted() && Date.now() < deadline) await Bun.sleep(50)
    expect(isStarted()).toBe(false)
  } finally {
    dispose()
  }
})
