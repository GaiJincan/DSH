/**
 * 3 秒停顿的端到端时序验证。
 *
 * 这些用例驱动的是 client.js 里真正在浏览器中跑的那一步（`advanceWatchdog`），
 * 不是另写一份判定：60 ms 采样门、autoStop 开关、阈值、静音时长、无语音超时
 * 全部来自模块本身。音频用合成包络代替麦克风：
 *   - 说话段振幅 0.05（远高于 0.012 阈值）
 *   - 环境静音振幅 0.002（远低于阈值）
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'client.js'), 'utf8')

const SPEECH = 0.05
const QUIET = 0.002

function loadClient() {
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
  return loaded.__test
}

/**
 * 用合成包络跑一条录音时间线。
 * @param envelope - 毫秒 → 振幅。
 * @param options - 时间线长度、静音判定、autoStop 开关。
 * @returns 首个非 continue 的动作、发生时刻、以及采样次数。
 */
function runTimeline(envelope, options) {
  const client = loadClient()
  const step = client.SAMPLE_MS
  const active = { lastSampleAt: 0, watchdog: client.createWatchdog(0) }
  const preferences = { autoStop: options.autoStop !== false, silenceMs: options.silenceMs ?? 3000 }
  let samples = 0
  for (let now = step; now <= options.durationMs; now += step) {
    const action = client.advanceWatchdog(active, now, envelope(now), preferences)
    samples += 1
    if (action !== 'continue') return { action, at: now, samples }
  }
  return { action: 'continue', at: undefined, samples }
}

/** 采样只落在 60ms 的整数倍上：说话段最后一个「被采到的」时刻。 */
function lastSpeechSampleAt(speechMs, step) {
  return Math.floor(speechMs / step) * step
}

/** @returns 前 speechMs 说话、之后安静的包络。 */
function speakThenPause(speechMs) {
  return (now) => (now <= speechMs ? SPEECH : QUIET)
}

test('说完停 3 秒：自动结束发生在最后一次说话后 3.0 秒（±1 个采样）', () => {
  const { SAMPLE_MS } = loadClient()
  const result = runTimeline(speakThenPause(1200), { durationMs: 20000 })
  assert.equal(result.action, 'stop')
  const pauseAfterSpeech = result.at - 1200
  assert.ok(
    pauseAfterSpeech >= 3000 && pauseAfterSpeech <= 3000 + SAMPLE_MS,
    `停顿 ${pauseAfterSpeech}ms 后结束，期望 3000–${3000 + SAMPLE_MS}ms`,
  )
  // 说 1.2 秒 + 静音 3 秒 ≈ 4.26 秒结束，而不是拖到 12 秒的无语音超时。
  assert.ok(result.at < 5000, `结束时刻 ${result.at}ms 过晚`)
  assert.ok(result.at > 4000, `结束时刻 ${result.at}ms 过早，像是没等满 3 秒`)
})

test('短停顿不结束：2.9 秒继续，满 3.0 秒才结束（边界）', () => {
  const { SAMPLE_MS } = loadClient()
  const last = lastSpeechSampleAt(1000, SAMPLE_MS)
  // 时间线只跑到「最后一次说话 + 2.9 秒」：必须还没结束。
  const justUnder = runTimeline((now) => (now <= 1000 ? SPEECH : QUIET), { durationMs: last + 2900 })
  assert.equal(justUnder.action, 'continue', '2.9 秒的停顿不该触发结束')

  const exact = runTimeline((now) => (now <= 1000 ? SPEECH : QUIET), { durationMs: last + 4000 })
  assert.equal(exact.action, 'stop')
  assert.ok(exact.at - last >= 3000, `停顿 ${exact.at - last}ms 时结束，不足 3000ms`)
  assert.ok(exact.at - last <= 3000 + SAMPLE_MS, `停顿 ${exact.at - last}ms 时结束，超过 3000+${SAMPLE_MS}ms`)
})

test('停顿判定可配：配成 5 秒时，3 秒的停顿不动，满 5 秒才结束', () => {
  const { SAMPLE_MS } = loadClient()
  const last = lastSpeechSampleAt(1000, SAMPLE_MS)
  const at3s = runTimeline((now) => (now <= 1000 ? SPEECH : QUIET), { durationMs: last + 3100, silenceMs: 5000 })
  assert.equal(at3s.action, 'continue', '配成 5 秒时，3 秒停顿不能结束')
  const at5s = runTimeline((now) => (now <= 1000 ? SPEECH : QUIET), { durationMs: last + 6000, silenceMs: 5000 })
  assert.equal(at5s.action, 'stop')
  assert.ok(at5s.at - last >= 5000)
  assert.ok(at5s.at - last <= 5000 + SAMPLE_MS)
})

test('连续说话 20 秒不会被打断（普通过程中的换气停顿 < 3 秒）', () => {
  // 说话 2.5 秒 → 换气 1 秒 → 再说话 2.5 秒 → 换气 1 秒 …… 始终不断。
  const envelope = (now) => {
    const phase = now % 3500
    return phase <= 2500 ? SPEECH : QUIET
  }
  const result = runTimeline(envelope, { durationMs: 20000 })
  assert.equal(result.action, 'continue', '换气停顿不该被当成说完了')
})

test('一次都没说话：按 12 秒无语音超时收尾，不会按 3 秒误判', () => {
  const { NO_SPEECH_MS, SAMPLE_MS } = loadClient()
  const result = runTimeline(() => QUIET, { durationMs: 20000 })
  assert.equal(result.action, 'silent')
  assert.ok(result.at >= NO_SPEECH_MS, `无语音收尾发生在 ${result.at}ms，早于 ${NO_SPEECH_MS}ms`)
  assert.ok(result.at <= NO_SPEECH_MS + SAMPLE_MS)
  assert.ok(result.at > 3000, '不能因为静音 3 秒就当成「说完了」')
})

test('关掉「停顿自动结束」后，静音 60 秒也不会自动结束', () => {
  const result = runTimeline(speakThenPause(1200), { durationMs: 60000, autoStop: false })
  assert.equal(result.action, 'continue')
})

test('真实计时（60ms 定时器）：墙钟约 3 秒后触发结束', async () => {
  const { advanceWatchdog, createWatchdog, SAMPLE_MS } = loadClient()
  const active = { lastSampleAt: 0, watchdog: createWatchdog(0) }
  const preferences = { autoStop: true, silenceMs: 3000 }
  const startedAt = performance.now()
  const speechUntil = 1000
  const amplitudeAt = () => (performance.now() - startedAt <= speechUntil ? SPEECH : QUIET)
  const stoppedAt = await new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      const now = performance.now() - startedAt
      if (advanceWatchdog(active, now, amplitudeAt(), preferences) !== 'continue') {
        clearInterval(timer)
        resolve(now)
      }
      if (now > 15000) {
        clearInterval(timer)
        reject(new Error('15 秒内没有触发停顿结束'))
      }
    }, SAMPLE_MS)
  })
  const pause = stoppedAt - speechUntil
  // 定时器抖动时可能跳过一跳采样，允许少算一个采样周期。
  assert.ok(pause >= 3000 - SAMPLE_MS, `墙钟停顿 ${Math.round(pause)}ms，比 3 秒少太多`)
  assert.ok(pause <= 3000 + 400, `墙钟停顿 ${Math.round(pause)}ms，超出 3 秒 + 计时抖动太多`)
})
