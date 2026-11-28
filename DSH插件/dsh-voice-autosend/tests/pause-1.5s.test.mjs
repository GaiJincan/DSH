/**
 * 停顿判定 = 1.5 秒（设置里最快的档位）的端到端时序验证。
 *
 * 除了判定本身，还覆盖「设置里选 1.5 秒 → 存进 localStorage → 真的按 1.5 秒收尾」
 * 这条完整链路，避免出现「界面能选但行为没跟上」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  QUIET, SPEECH, lastSpeechSampleAt, loadClient, realtimePause, runTimeline, speakThenPause,
} from './helpers/pause-harness.mjs'

const PAUSE = 1500

test('说完停 1.5 秒：最后一次说话后 1.5 秒结束（±1 个采样）', () => {
  const { client } = loadClient()
  const step = client.SAMPLE_MS
  const result = runTimeline(client, speakThenPause(1200), { durationMs: 10000, silenceMs: PAUSE })
  assert.equal(result.action, 'stop')
  assert.equal(result.lastVoice, 1200)
  assert.ok(result.pause >= PAUSE, `停顿 ${result.pause}ms 就结束了，短于 1500ms`)
  assert.ok(result.pause <= PAUSE + step, `停顿 ${result.pause}ms 才结束，超过 1500+${step}ms`)
  // 3 秒档位要等到 4200ms，1.5 秒档位应该明显更早。
  assert.ok(result.at <= 1200 + PAUSE + step, `结束时刻 ${result.at}ms 偏晚`)
})

test('1.5 秒边界：停 1.44 秒不动，满 1.5 秒才结束', () => {
  const { client } = loadClient()
  const step = client.SAMPLE_MS
  const last = lastSpeechSampleAt(1000, step)
  const justUnder = runTimeline(client, speakThenPause(1000), { durationMs: last + 1440, silenceMs: PAUSE })
  assert.equal(justUnder.action, 'continue', '1.44 秒的停顿不该触发结束')

  const exact = runTimeline(client, speakThenPause(1000), { durationMs: last + 1600, silenceMs: PAUSE })
  assert.equal(exact.action, 'stop')
  assert.ok(exact.pause >= PAUSE, `停顿 ${exact.pause}ms 就结束，短于 1500ms`)
  assert.ok(exact.pause <= PAUSE + step)
})

test('同一个 2 秒停顿：1.5 秒档位会结束，3 秒档位不会', () => {
  const { client } = loadClient()
  const timeline = speakThenPause(1000)
  const fast = runTimeline(client, timeline, { durationMs: 3500, silenceMs: 1500 })
  const slow = runTimeline(client, timeline, { durationMs: 3500, silenceMs: 3000 })
  assert.equal(fast.action, 'stop', '1.5 秒档位下，停 2 秒应该已经收尾')
  assert.equal(slow.action, 'continue', '3 秒档位下，停 2 秒还不到收尾')
})

test('换气 1.2 秒不打断，1.8 秒会收尾（1.5 秒档位的取舍）', () => {
  const { client } = loadClient()
  // 说话 2 秒 → 换气 1.2 秒 → 继续说：不应该被打断。
  const breath = (now) => {
    const phase = now % 3200
    return phase <= 2000 ? SPEECH : QUIET
  }
  assert.equal(runTimeline(client, breath, { durationMs: 20000, silenceMs: PAUSE }).action, 'continue',
    '1.2 秒的换气不该被当成说完了')

  // 说完 1 秒就安静：1.8 秒后收尾。
  const result = runTimeline(client, speakThenPause(1000), { durationMs: 4000, silenceMs: PAUSE })
  assert.equal(result.action, 'stop')
  assert.ok(result.pause <= 2100, `停顿 ${result.pause}ms 才收尾，1.5 秒档位不该拖这么久`)
})

test('1.5 秒档位不影响无语音超时：一句没说仍然是 12 秒', () => {
  const { client } = loadClient()
  const result = runTimeline(client, () => QUIET, { durationMs: 20000, silenceMs: PAUSE })
  assert.equal(result.action, 'silent')
  assert.ok(result.at >= client.NO_SPEECH_MS, `无语音收尾发生在 ${result.at}ms`)
  assert.ok(result.at <= client.NO_SPEECH_MS + client.SAMPLE_MS)
})

test('设置里选 1.5 秒会真的存下来，并驱动 1.5 秒收尾', () => {
  const { client, storage } = loadClient()
  const store = client.prefsStore()
  store.patch({ silenceMs: 1500 })
  assert.deepEqual(store.getSnapshot(), { autoStop: true, autoSend: true, silenceMs: 1500 })
  const persisted = JSON.parse(storage.get('dsh-voice-autosend:prefs'))
  assert.equal(persisted.silenceMs, 1500)
  // 存下来的值再喂回判定：停顿 1.5 秒就收尾。
  const preferences = { autoStop: true, silenceMs: persisted.silenceMs }
  const active = { lastSampleAt: 0, watchdog: client.createWatchdog(0) }
  let stoppedAt
  for (let now = client.SAMPLE_MS; now <= 5000; now += client.SAMPLE_MS) {
    const amplitude = now <= 1000 ? SPEECH : QUIET
    if (client.advanceWatchdog(active, now, amplitude, preferences) !== 'continue') { stoppedAt = now; break }
  }
  // 采样落在 60ms 整数倍：最后一个说话采样是 960ms，+1500ms = 2460ms 收尾。
  assert.equal(stoppedAt, 2460, '1.0 秒说话 + 1.5 秒停顿 = 2.46 秒收尾（60ms 采样）')
})

test('真实计时（60ms 定时器）：1.5 秒档位墙钟约 1.5 秒后触发', async () => {
  const { client } = loadClient()
  const measured = await realtimePause(client, 1000, PAUSE)
  // 定时器抖动时可能跳过一跳采样，允许少算一个采样周期。
  assert.ok(measured.pause >= PAUSE - client.SAMPLE_MS, `墙钟停顿 ${Math.round(measured.pause)}ms，比 1500ms 少太多`)
  assert.ok(measured.pause <= PAUSE + 400, `墙钟停顿 ${Math.round(measured.pause)}ms，超出 1.5 秒 + 定时器抖动太多`)
})
