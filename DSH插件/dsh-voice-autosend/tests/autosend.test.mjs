import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'client.js'), 'utf8')

/** 一个最小的 localStorage 替身。 */
function makeStorage(initial = {}) {
  const data = new Map(Object.entries(initial))
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => { data.set(key, String(value)) },
    removeItem: (key) => { data.delete(key) },
    snapshot: () => Object.fromEntries(data),
  }
}

/**
 * 在 Node 里跑浏览器半边：伪造 window / navigator / localStorage / React。
 * @returns {{module: object, storage: object, window: object}}
 */
function loadClient({ storage = makeStorage(), now = 1000 } = {}) {
  const window = {
    localStorage: storage,
    addEventListener() {},
    removeEventListener() {},
    __ModuleLoader__: { load: ({ factory }) => { module = factory(fakeRequire) } },
  }
  const document = { hidden: false, addEventListener() {}, removeEventListener() {} }
  const performance = { now: () => now }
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
  let module
  const run = new Function('window', 'document', 'navigator', 'performance', 'console', source)
  run(window, document, { mediaDevices: undefined }, performance, console)
  return { module, storage, window }
}

/** @returns the module's test surface. */
function load() {
  return loadClient().module.__test
}

test('clampPrefs keeps defaults and clamps the pause length', () => {
  const { clampPrefs, DEFAULT_PREFS } = load()
  assert.deepEqual(clampPrefs(undefined), DEFAULT_PREFS)
  assert.deepEqual(clampPrefs('nonsense'), DEFAULT_PREFS)
  assert.deepEqual(clampPrefs({ autoStop: false, silenceMs: 2500 }), { autoStop: false, autoSend: true, silenceMs: 2500 })
  assert.equal(clampPrefs({ silenceMs: 10 }).silenceMs, 600)
  assert.equal(clampPrefs({ silenceMs: 90000 }).silenceMs, 15000)
  assert.equal(clampPrefs({ silenceMs: Number.NaN }).silenceMs, DEFAULT_PREFS.silenceMs)
})

test('the watchdog waits for speech, then stops after the configured pause', () => {
  const { sampleAutoStop, createWatchdog, SPEECH_THRESHOLD } = load()
  const options = { threshold: SPEECH_THRESHOLD, silenceMs: 3000, noSpeechMs: 12000 }
  let state = createWatchdog(0)

  // 一直安静：先继续，12 秒后放弃。
  let result = sampleAutoStop(state, { ...options, now: 4000, amplitude: 0 })
  assert.equal(result.action, 'continue')
  state = result.state
  result = sampleAutoStop(state, { ...options, now: 12000, amplitude: 0 })
  assert.equal(result.action, 'silent')

  // 说一句：说话期间不会停。
  state = createWatchdog(0)
  result = sampleAutoStop(state, { ...options, now: 1000, amplitude: 0.2 })
  assert.equal(result.action, 'continue')
  state = result.state
  assert.equal(state.heardSpeech, true)

  // 停顿 2.9 秒仍然继续，3.0 秒停止。
  result = sampleAutoStop(state, { ...options, now: 3900, amplitude: 0 })
  assert.equal(result.action, 'continue')
  state = result.state
  result = sampleAutoStop(state, { ...options, now: 4000, amplitude: 0 })
  assert.equal(result.action, 'stop')

  // 连续说话不会因为总时长而停。
  state = createWatchdog(0)
  let now = 0
  while (now < 20000) {
    now += 500
    result = sampleAutoStop(state, { ...options, now, amplitude: 0.05 })
    state = result.state
    assert.equal(result.action, 'continue')
  }
})

test('a pause resets whenever speech resumes', () => {
  const { sampleAutoStop, createWatchdog, SPEECH_THRESHOLD } = load()
  const options = { threshold: SPEECH_THRESHOLD, silenceMs: 3000, noSpeechMs: 12000 }
  let state = createWatchdog(0)
  let result = sampleAutoStop(state, { ...options, now: 500, amplitude: 0.1 })
  state = result.state
  result = sampleAutoStop(state, { ...options, now: 3000, amplitude: 0 }) // 停顿 2.5s
  state = result.state
  assert.equal(result.action, 'continue')
  result = sampleAutoStop(state, { ...options, now: 3500, amplitude: 0.1 }) // 又说话
  state = result.state
  result = sampleAutoStop(state, { ...options, now: 6000, amplitude: 0 }) // 距最后一次说话 2.5s
  state = result.state
  assert.equal(result.action, 'continue')
  result = sampleAutoStop(state, { ...options, now: 6500, amplitude: 0 }) // 3.0s
  assert.equal(result.action, 'stop')
})

test('the threshold separates quiet room noise from speech', () => {
  const { sampleAutoStop, createWatchdog, SPEECH_THRESHOLD } = load()
  const options = { threshold: SPEECH_THRESHOLD, silenceMs: 3000, noSpeechMs: 12000 }
  const state = createWatchdog(0)
  const quiet = sampleAutoStop(state, { ...options, now: 1000, amplitude: SPEECH_THRESHOLD - 0.001 })
  assert.equal(quiet.state.heardSpeech, false)
  const loud = sampleAutoStop(state, { ...options, now: 1000, amplitude: SPEECH_THRESHOLD + 0.001 })
  assert.equal(loud.state.heardSpeech, true)
})

test('applyTranscript inserts and only then schedules the send', () => {
  const { applyTranscript } = load()
  const calls = []
  const pending = []
  const inputActions = {
    insertText: (text, span) => { calls.push(['insert', text, span]); return true },
    submit: () => { calls.push(['submit']) },
  }
  const outcome = applyTranscript({
    text: '你好',
    span: { rev: 1 },
    inputActions,
    autoSend: true,
    schedule: (task) => { pending.push(task) },
  })
  assert.equal(outcome, 'sent')
  assert.deepEqual(calls, [['insert', '你好', { rev: 1 }]])
  assert.equal(pending.length, 1, '提交必须延后一拍，等编辑器提交草稿')
  pending[0]()
  assert.deepEqual(calls[1], ['submit'])
})

test('applyTranscript reports empty, conflict, and manual insertion', () => {
  const { applyTranscript } = load()
  const refused = { insertText: () => false, submit: () => { throw new Error('must not send') } }
  assert.equal(applyTranscript({ text: '   ', span: {}, inputActions: refused, autoSend: true, schedule: () => {} }), 'empty')
  assert.equal(applyTranscript({ text: 'hi', span: {}, inputActions: refused, autoSend: true, schedule: () => {} }), 'conflict')

  let submitted = 0
  const accepted = { insertText: () => true, submit: () => { submitted += 1 } }
  const scheduled = []
  assert.equal(applyTranscript({ text: 'hi', span: {}, inputActions: accepted, autoSend: false, schedule: (task) => { scheduled.push(task) } }), 'inserted')
  assert.deepEqual(scheduled, [])
  assert.equal(submitted, 0)
})

test('encodeWave writes a canonical 16 kHz mono PCM16 WAV', () => {
  const { encodeWave } = load()
  const samples = new Float32Array([0, 0.5, -0.5, 1, -1])
  const bytes = encodeWave(samples)
  const view = new DataView(bytes.buffer)
  assert.equal(bytes.length, 44 + samples.length * 2)
  assert.equal(String.fromCharCode(...bytes.subarray(0, 4)), 'RIFF')
  assert.equal(String.fromCharCode(...bytes.subarray(8, 12)), 'WAVE')
  assert.equal(String.fromCharCode(...bytes.subarray(36, 40)), 'data')
  assert.equal(view.getUint16(20, true), 1, 'PCM')
  assert.equal(view.getUint16(22, true), 1, 'mono')
  assert.equal(view.getUint32(24, true), 16000)
  assert.equal(view.getUint32(40, true), samples.length * 2)
  assert.equal(view.getInt16(44, true), 0)
  assert.equal(view.getInt16(46, true), Math.round(0.5 * 32767))
  assert.equal(view.getInt16(50, true), 32767)
  assert.equal(view.getInt16(52, true), -32768)
})

test('audioBase64 round-trips through Node base64', () => {
  const { audioBase64, encodeWave } = load()
  const bytes = encodeWave(new Float32Array(64).fill(0.25))
  const encoded = audioBase64(bytes)
  assert.deepEqual(Buffer.from(encoded, 'base64'), Buffer.from(bytes))
  assert.equal(encoded.length, Math.ceil(bytes.length / 3) * 4)
})

test('preferences persist, notify, and survive a malformed value', () => {
  const storage = makeStorage()
  const { module } = loadClient({ storage })
  const store = module.__test.prefsStore()
  assert.deepEqual(store.getSnapshot(), { autoStop: true, autoSend: true, silenceMs: 3000 })
  let notified = 0
  const unsubscribe = store.subscribe(() => { notified += 1 })
  store.patch({ autoSend: false, silenceMs: 1500 })
  assert.equal(notified, 1)
  assert.deepEqual(store.getSnapshot(), { autoStop: true, autoSend: false, silenceMs: 1500 })
  assert.deepEqual(JSON.parse(storage.getItem('dsh-voice-autosend:prefs')), { autoStop: true, autoSend: false, silenceMs: 1500 })
  unsubscribe()
  store.patch({ silenceMs: 2000 })
  assert.equal(notified, 1)

  storage.setItem('dsh-voice-autosend:prefs', '{oops')
  const { module: reloaded } = loadClient({ storage })
  assert.deepEqual(reloaded.__test.prefsStore().getSnapshot(), { autoStop: true, autoSend: true, silenceMs: 3000 })
})

test('Remote results are read in both generated shapes', () => {
  const { failureOfResult, textOfResult } = load()
  assert.equal(failureOfResult({ ok: true, value: { text: 'hi' } }), undefined)
  assert.equal(failureOfResult({ ok: false, error: { message: 'boom' } }), 'boom')
  assert.equal(failureOfResult({ ok: false, error: 'boom' }), 'boom')
  assert.equal(failureOfResult(undefined), 'empty response')
  assert.equal(textOfResult({ ok: true, value: { text: 'hi' } }), 'hi')
  assert.equal(textOfResult({ text: 'hi' }), 'hi')
  assert.equal(textOfResult({ ok: true, value: { text: '' } }), '')
  assert.equal(textOfResult({ ok: true }), '')
})

/** @returns a client context stub that records slot registrations and drives readiness. */
function makeContext(catalog, { followScript } = {}) {
  const registrations = []
  const effects = []
  const dictionaries = new Map()
  const attempts = []
  const calls = { transcribe: [], openBundle: [], catalog: 0 }
  const ctx = {
    locale: {
      register: (ns, dicts) => { dictionaries.set(ns, dicts); return () => { dictionaries.delete(ns) } },
      bind: (ns) => (key, params) => {
        const template = dictionaries.get(ns)?.zh?.[key] ?? key
        return params === undefined ? template : template.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match))
      },
    },
    slots: {
      inject: (key, callback) => callback(),
      register: (options, component) => { registrations.push({ options, component }); return () => {} },
    },
    effect: (factory) => { const cleanup = factory(); effects.push(cleanup); return () => {} },
    // Cordis 的 ctx.inject(keys, cb)：cb 拿到一个已注入这些服务的子作用域。
    inject: (keys, callback) => { callback(ctx); return { dispose: async () => {} } },
    get: (name) => (name === 'pluginNavigation' ? { openBundle: (id) => { calls.openBundle.push(id) } } : undefined),
    remote: {
      // 与 @deepseek-ai/dsh-api-gateway 的 RemoteStream 行为一致：正常结束会抛 ended()
      $stream: (options) => {
        const generation = new AbortController()
        return {
          async * [Symbol.asyncIterator]() {
            for await (const value of options.open(generation.signal)) {
              yield { generation: 1, value, signal: generation.signal, accept() {} }
            }
            throw options.ended(false)
          },
          restart() {},
          dispose: async () => { generation.abort(new Error('disposed')) },
        }
      },
      speech: {
        follow: async function* (signal) {
          const index = attempts.length
          attempts.push(signal)
          if (followScript !== undefined) {
            yield* followScript(index, signal, catalog)
            return
          }
          // 真实的识别就绪流是长连接：发布首帧后挂起，直到调用方中止。
          yield catalog
          await new Promise((resolve) => {
            if (signal.aborted) return resolve()
            signal.addEventListener('abort', () => { resolve() }, { once: true })
          })
        },
        catalog: async () => { calls.catalog += 1; return { ok: true, value: catalog } },
        transcribe: async (request, signal) => {
          calls.transcribe.push([request, signal])
          return { ok: true, value: { text: '你好', audioSeconds: 1, inferenceSeconds: 0.2 } }
        },
      },
    },
  }
  const dispose = async () => {
    for (const cleanup of effects) {
      if (typeof cleanup === 'function') await cleanup()
    }
  }
  return { ctx, registrations, effects, dictionaries, attempts, calls, dispose }
}

test('apply owns the composer activity at a higher priority than the shipped control', async () => {
  const { module } = loadClient()
  const catalog = { providers: [{ id: 'sensevoice-local', preparation: { phase: 'ready' } }], selection: { providerId: 'sensevoice-local', language: 'zh' }, maxAudioBytes: 1000, maxDurationSeconds: 120 }
  const harness = makeContext(catalog)
  module.apply(harness.ctx)

  const activity = harness.registrations.find((entry) => entry.options.name === 'conversation.input.activity')
  assert.ok(activity, '必须注册到输入框活动 slot')
  assert.equal(activity.options.priority, module.__test.ACTIVITY_PRIORITY)
  assert.ok(activity.options.priority < 0, 'single slot 里更小的 priority 才会遮住自带麦克风')
  assert.equal(typeof activity.component, 'function')

  const settings = harness.registrations.find((entry) => entry.options.name === 'settings.general.item')
  assert.ok(settings, '设置 → 通用 里要有一行')
  assert.equal(settings.options.id, 'voice-autosend')

  assert.equal(harness.effects.length, 2, '词典与识别就绪镜像都要进 effect')
  assert.ok(harness.dictionaries.get('voice-autosend').zh['settings.openBundle'])
  await harness.dispose()
})

test('injected actions delegate transcription and open the voice bundle', async () => {
  const { module } = loadClient()
  const catalog = { providers: [], selection: { providerId: 'sensevoice-local', language: '' }, maxAudioBytes: 10, maxDurationSeconds: 5 }
  const harness = makeContext(catalog)
  module.apply(harness.ctx)
  const activity = harness.registrations.find((entry) => entry.options.name === 'conversation.input.activity')
  const injected = activity.options.inject()
  const controller = new AbortController()
  const result = await injected.transcribe({ audioBase64: 'AAAA' }, controller.signal)
  assert.deepEqual(result, { ok: true, value: { text: '你好', audioSeconds: 1, inferenceSeconds: 0.2 } })
  assert.equal(harness.calls.transcribe[0][0].audioBase64, 'AAAA')
  assert.equal(injected.openSettings(), true)
  assert.deepEqual(harness.calls.openBundle, ['@deepseek-ai/dsh-experimental-voice-input-bundle'])
  await harness.dispose()
})

test('the readiness mirror unwraps the Remote answer and keeps polling', async () => {
  const { module } = loadClient()
  const catalog = { providers: [{ id: 'p', preparation: { phase: 'standby' } }], selection: { providerId: 'p', language: 'zh' }, maxAudioBytes: 1, maxDurationSeconds: 1 }
  const harness = makeContext(catalog)
  try {
    module.apply(harness.ctx)
    const activity = harness.registrations.find((entry) => entry.options.name === 'conversation.input.activity')
    const store = activity.options.inject().hooks.speechReadiness
    await new Promise((resolve) => setTimeout(resolve, 20))
    // catalog() 返回的是 { ok, value } 信封，必须取出 value，否则 providers 丢了。
    assert.deepEqual(store.getSnapshot(), { catalog, connected: true, error: null })
    assert.ok(harness.calls.catalog >= 1)
  } finally {
    await harness.dispose()
  }
})

test('a failed catalog read keeps the last roster so the microphone stays usable', async () => {
  const { module } = loadClient()
  const catalog = { providers: [{ id: 'p', preparation: { phase: 'standby' } }], selection: { providerId: 'p', language: 'zh' }, maxAudioBytes: 1, maxDurationSeconds: 1 }
  const harness = makeContext(catalog)
  try {
    module.apply(harness.ctx)
    const activity = harness.registrations.find((entry) => entry.options.name === 'conversation.input.activity')
    const store = activity.options.inject().hooks.speechReadiness
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(store.getSnapshot().connected, true)
    // 之后每次读取都失败：名册保留，只记录错误。
    harness.ctx.remote.speech.catalog = async () => { throw new Error('offline') }
    await new Promise((resolve) => setTimeout(resolve, 3200))
    assert.equal(store.getSnapshot().connected, true, '读失败不把麦克风判死')
    assert.equal(store.getSnapshot().catalog, catalog)
    assert.equal(store.getSnapshot().error, 'offline')
  } finally {
    await harness.dispose()
  }
})

test('the microphone chosen on the voice plugin page is reused', () => {
  const storage = makeStorage({ 'dsh.voice-input.microphone': JSON.stringify({ id: 'mic-42', label: 'AirPods' }) })
  const { module } = loadClient({ storage })
  assert.equal(module.__test.preferredMicrophoneId(), 'mic-42')
  const broken = makeStorage({ 'dsh.voice-input.microphone': '{nope' })
  assert.equal(loadClient({ storage: broken }).module.__test.preferredMicrophoneId(), '')
  assert.equal(module.__test.preferredMicrophoneId(), 'mic-42')
})

// ── 语音回答：口述 → 选项 / 自由文本 / 审批决定 ───────────────────────────
const approvalIntent = { kind: 'approval', approve: '允许一次', reject: '拒绝', always: '总是允许' }
const planIntent = { kind: 'plan-review', approve: '批准计划' }

test('spoken answers are normalized for comparison', () => {
  const { normalizeSpeech } = load()
  assert.equal(normalizeSpeech('  第一个，可以。 '), '第一个可以')
  assert.equal(normalizeSpeech('ＯＫ！'), 'ok')
  assert.equal(normalizeSpeech('Run tests?'), 'runtests')
  assert.equal(normalizeSpeech(undefined), '')
})

test('an option is matched by label, by containment, or by ordinal', () => {
  const { matchOptionLabel } = load()
  const labels = ['先跑测试', '直接改代码', '先看文档']
  assert.equal(matchOptionLabel('先跑测试', labels), '先跑测试')
  assert.equal(matchOptionLabel('那就先跑测试吧', labels), '先跑测试')
  assert.equal(matchOptionLabel('第二个', labels), '直接改代码')
  assert.equal(matchOptionLabel('2', labels), '直接改代码')
  assert.equal(matchOptionLabel('b', labels), '直接改代码')
  assert.equal(matchOptionLabel('第三个选项', labels), '先看文档')
  assert.equal(matchOptionLabel('我不知道', labels), undefined)
  assert.equal(matchOptionLabel('', labels), undefined)
})

test('fixed-verb intents map approval and plan-review speech to their own labels', () => {
  const { choiceFor } = load()
  const approval = { id: 'q', question: '允许执行吗？', options: [{ label: '允许一次' }, { label: '拒绝' }, { label: '总是允许' }], intent: approvalIntent }
  assert.equal(choiceFor('允许', approval), '允许一次')
  assert.equal(choiceFor('可以，执行吧', approval), '允许一次')
  assert.equal(choiceFor('不允许', approval), '拒绝')
  assert.equal(choiceFor('不要', approval), '拒绝')
  assert.equal(choiceFor('以后都允许', approval), '总是允许')
  assert.equal(choiceFor('嗯……', approval), undefined)

  const plan = { id: 'p', question: '批准计划吗？', options: [{ label: '批准计划' }, { label: '再改改' }], intent: planIntent }
  assert.equal(choiceFor('批准', plan), '批准计划')
  assert.equal(choiceFor('拒绝', plan), '再改改')
  assert.equal(choiceFor('我再看看', plan), undefined)
})

test('free text becomes the custom answer when no option matches', () => {
  const { buildQuestionAnswer } = load()
  const open = { id: 'q1', question: '叫什么名字？' }
  assert.deepEqual(buildQuestionAnswer(open, ' 张三 '), { id: 'q1', selected: [], custom: '张三' })
  assert.equal(buildQuestionAnswer(open, '   '), undefined)

  const withOptions = { id: 'q2', question: '怎么做？', options: [{ label: '甲' }, { label: '乙' }] }
  assert.deepEqual(buildQuestionAnswer(withOptions, '丙方案'), { id: 'q2', selected: [], custom: '丙方案' })
  assert.deepEqual(buildQuestionAnswer(withOptions, '第二个'), { id: 'q2', selected: ['乙'] })

  const fixed = { id: 'q3', question: '执行吗？', options: [{ label: '允许一次' }, { label: '拒绝' }], intent: approvalIntent }
  assert.deepEqual(buildQuestionAnswer(fixed, '允许'), { id: 'q3', selected: ['允许一次'] })
  assert.equal(buildQuestionAnswer(fixed, '随便'), undefined, '固定选项的提问不能拿自由文本凑答案')
})

test('approval decisions prefer rejection when the words are ambiguous', () => {
  const { approvalDecision } = load()
  assert.equal(approvalDecision('允许'), 'allowed-once')
  assert.equal(approvalDecision('可以，跑吧'), 'allowed-once')
  assert.equal(approvalDecision('拒绝'), 'rejected')
  assert.equal(approvalDecision('不要执行'), 'rejected')
  assert.equal(approvalDecision('不允许也不拒绝'), 'rejected')
  assert.equal(approvalDecision('嗯'), undefined)
})

test('only single-question requests and live approvals are voice answerable', () => {
  const { answerablePending } = load()
  const single = { kind: 'question', questions: [{ id: 'a', question: 'A' }] }
  assert.equal(answerablePending(single).kind, 'question')
  assert.equal(answerablePending({ kind: 'question', questions: [{ id: 'a' }, { id: 'b' }] }).blocked, 'multi')
  assert.equal(answerablePending({ kind: 'plan-review', questions: [{ id: 'p' }] }).kind, 'question')
  assert.equal(answerablePending({ kind: 'approval', answerable: true }).kind, 'approval')
  assert.equal(answerablePending({ kind: 'approval', answerable: false }).pending, undefined)
  assert.equal(answerablePending(undefined).pending, undefined)
})

test('a transcript is interpreted into something submittable', () => {
  const { interpretAnswer } = load()
  const single = { kind: 'question', questions: [{ id: 'q', question: '怎么做？', options: [{ label: '甲' }, { label: '乙' }] }] }
  assert.deepEqual(interpretAnswer(single, '乙'), { ok: true, answer: { id: 'q', selected: ['乙'] } })
  const open = { kind: 'question', questions: [{ id: 'q', question: '说点什么' }] }
  assert.deepEqual(interpretAnswer(open, '随便说'), { ok: true, answer: { id: 'q', selected: [], custom: '随便说' } })
  const approval = { kind: 'approval' }
  assert.deepEqual(interpretAnswer(approval, '拒绝'), { ok: true, decision: 'rejected' })
  assert.deepEqual(interpretAnswer(approval, '嗯'), { ok: false, reason: 'unmatchedApproval' })
})

test('apply also owns a voice answer control in the session header', async () => {
  const { module } = loadClient()
  const catalog = { providers: [], selection: { providerId: 'p', language: '' }, maxAudioBytes: 1, maxDurationSeconds: 1 }
  const harness = makeContext(catalog)
  module.apply(harness.ctx)
  const header = harness.registrations.find((entry) => entry.options.name === 'conversation.session.header.actions')
  assert.ok(header, '提问/审批那一步需要在会话头部有麦克风')
  assert.equal(header.options.id, 'voice-answer')
  assert.equal(typeof header.component, 'function')
  await harness.dispose()
})
