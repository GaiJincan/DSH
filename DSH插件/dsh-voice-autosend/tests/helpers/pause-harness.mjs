/**
 * 停顿判定的测试夹具。
 *
 * 这些用例驱动 client.js 里真正跑在浏览器中的那一步 `advanceWatchdog`
 * （60 ms 采样门、autoStop 开关、音量阈值、停顿时长、无语音超时全部取自模块本身），
 * 只把麦克风换成合成包络：说话段 RMS 0.05，安静段 0.002（阈值 0.012）。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

export const SPEECH = 0.05
export const QUIET = 0.002

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', '..', 'client.js'), 'utf8')

/** @returns 在伪浏览器环境里加载后的 `__test` 面。 */
export function loadClient() {
  const storage = new Map()
  const window = {
    localStorage: {
      getItem: (key) => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => { storage.set(key, String(value)) },
      removeItem: (key) => { storage.delete(key) },
    },
    addEventListener() {},
    removeEventListener() {},
    __ModuleLoader__: { load: ({ factory }) => { loaded = factory(fakeRequire) } },
  }
  const fakeRequire = (name) => {
    if (name === 'react-dom') return { createPortal: (node) => node }
    if (name !== 'react') throw new Error(`unexpected require: ${name}`)
    const identity = (value) => value
    return {
      createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
      Fragment: 'Fragment',
      useCallback: identity,
      useEffect() {},
      useLayoutEffect() {},
      useRef: (initial) => ({ current: initial }),
      useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
      useSyncExternalStore: (_subscribe, get) => get(),
    }
  }
  let loaded
  const run = new Function('window', 'document', 'navigator', 'performance', 'console', source)
  run(window, { hidden: false, addEventListener() {}, removeEventListener() {} }, { mediaDevices: undefined }, { now: () => 0 }, console)
  return { client: loaded.__test, storage }
}

/** 采样只落在 60 ms 的整数倍上：说话段最后一个「被采到的」时刻。 */
export function lastSpeechSampleAt(speechMs, step) {
  return Math.floor(speechMs / step) * step
}

/**
 * 用合成包络跑一条录音时间线。
 * @param client - `loadClient().client`。
 * @param envelope - 毫秒 → 振幅。
 * @param options - 时间线长度、静音判定、autoStop 开关。
 * @returns 首个非 continue 的动作、发生时刻、停顿长度与最后一次说话时刻。
 */
export function runTimeline(client, envelope, options) {
  const step = client.SAMPLE_MS
  const active = { lastSampleAt: 0, watchdog: client.createWatchdog(0) }
  const preferences = { autoStop: options.autoStop !== false, silenceMs: options.silenceMs ?? 3000 }
  let samples = 0
  let lastVoice = 0
  for (let now = step; now <= options.durationMs; now += step) {
    const amplitude = envelope(now)
    if (amplitude >= client.SPEECH_THRESHOLD) lastVoice = now
    samples += 1
    const action = client.advanceWatchdog(active, now, amplitude, preferences)
    if (action !== 'continue') {
      return { action, at: now, pause: now - lastVoice, lastVoice, samples }
    }
  }
  return { action: 'continue', at: undefined, pause: undefined, lastVoice, samples }
}

/** @returns 前 speechMs 说话、之后安静的包络。 */
export function speakThenPause(speechMs) {
  return (now) => (now <= speechMs ? SPEECH : QUIET)
}

/**
 * 用真实计时器跑一次录音：说 speechMs，然后安静。
 * @param client - `loadClient().client`。
 * @param speechMs - 说话时长。
 * @param silenceMs - 停顿判定。
 * @returns 墙钟上的停顿长度与结束时刻。
 */
export async function realtimePause(client, speechMs, silenceMs) {
  const active = { lastSampleAt: 0, watchdog: client.createWatchdog(0) }
  const preferences = { autoStop: true, silenceMs }
  const startedAt = performance.now()
  let lastVoice = 0
  const stoppedAt = await new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      const now = performance.now() - startedAt
      const amplitude = now <= speechMs ? SPEECH : QUIET
      if (amplitude >= client.SPEECH_THRESHOLD) lastVoice = now
      if (client.advanceWatchdog(active, now, amplitude, preferences) !== 'continue') {
        clearInterval(timer)
        resolve(now)
      }
      if (now > speechMs + 12000) {
        clearInterval(timer)
        reject(new Error(`${silenceMs}ms 停顿在超时前没有触发`))
      }
    }, client.SAMPLE_MS)
  })
  // 计时器按 60ms 一跳，边界那一跳可能已经落在静音区：停顿要从「最后一个
  // 被判定为说话」的那一跳算起，才是真正的静音时长。
  return { at: stoppedAt, pause: stoppedAt - lastVoice, lastVoice }
}
