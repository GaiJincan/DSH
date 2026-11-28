/**
 * dsh-voice-autosend —— 浏览器半边。
 *
 * 目标：把 DSH 自带的「点麦克风开始、再点停止才转写」改成「停顿即结束」：
 *   点麦克风 → 说话 → 停顿约 3 秒 → 自动停止录音 → 本地 SenseVoice 转写
 *   → 文字插入草稿 → 自动发送（可选）。
 *
 * 实现方式：以更小（更优先）的 `priority` 注册到 `conversation.input.activity`
 * 这个 single slot，遮蔽掉语音输入 Bundle 自带的麦克风控件。录音、波形、VAD、
 * 插入和发送都在这里；转写复用语音 Bundle 已经挂载好的 `remote.speech` 远程服务，
 * 所以不需要重复安装或另配识别器。
 *
 * 为什么不用 DOM hack：宿主约定插件不读别的插件的 DOM、不自造 React hook、
 * 也不 require Harness 的 Client 组件包；slot + 客户端服务是唯一稳定入口。
 */
window.__ModuleLoader__.load({
  id: 'dsh-voice-autosend',
  factory(require) {
    const React = require('react')
    const ReactDOM = require('react-dom')
    const h = React.createElement
    const { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } = React

    const NS = 'voice-autosend'
    const PREF_KEY = 'dsh-voice-autosend:prefs'
    /** 语音输入 Bundle 存在浏览器里的麦克风选择，读它才能用同一只麦克风。 */
    const MIC_KEY = 'dsh.voice-input.microphone'
    const ACTIVITY_SLOT = 'conversation.input.activity'
    const SETTINGS_SLOT = 'settings.general.item'
    const HEADER_SLOT = 'conversation.session.header.actions'
    const VOICE_BUNDLE = '@deepseek-ai/dsh-experimental-voice-input-bundle'
    /** single slot 里最小（最优先）的注册者获胜；语音 Bundle 用默认 priority 0。 */
    const ACTIVITY_PRIORITY = -100
    /** 说话音量阈值（RMS）。开了降噪/回声消除后，安静时通常低于 0.006。 */
    const SPEECH_THRESHOLD = 0.012
    /** VAD 采样间隔。 */
    const SAMPLE_MS = 60
    /** 波形推进间隔，与自带控件的 50ms 对齐。 */
    const WAVE_MS = 50
    /** 点了麦克风却始终没检测到说话时，多久收尾（仍然转写，不丢音频）。 */
    const NO_SPEECH_MS = 12000
    /** 识别名册的轮询间隔。 */
    const READINESS_POLL_MS = 3000
    /** 自动发送后，等这么久检查草稿是否真的被清空。 */
    const SEND_CHECK_MS = 1500
    /** 波形条数（72 × 8 = 576 < 640）。 */
    const BAR_COUNT = 72
    /** 静音判定可选值（毫秒）。 */
    const SILENCE_CHOICES = [1500, 2000, 3000, 4000, 5000]
    const DEFAULT_PREFS = { autoStop: true, autoSend: true, silenceMs: 3000 }
    const IDLE_VIEW = { phase: 'idle', message: '', pending: '' }

    // ── 文案（key 用扁平的点分隔写法，与宿主 locale 词典一致）────────────────
    const zh = {
      start: '语音输入（停顿后自动结束）',
      hint: '点一下开始说话；停顿后自动结束并发送',
      hintNoSend: '点一下开始说话；停顿后自动结束，文字插入草稿',
      recordingHint: '停顿 {seconds} 秒后自动结束并发送',
      recordingHintNoSend: '停顿 {seconds} 秒后自动结束',
      recordingManual: '正在录音，点右侧按钮结束',
      requesting: '请允许使用麦克风…',
      transcribing: '正在转写…',
      recordingLabel: '正在录音',
      cancel: '取消',
      stopSend: '结束并发送',
      stop: '结束录音',
      insert: '插入',
      retry: '重试',
      empty: '没有识别到语音，请再说一次',
      conflict: '草稿已被修改，识别文字已保留，可点插入放到当前光标处',
      conflictBusy: '正在发送上一条消息，识别文字已保留，发送完可点插入',
      tooLarge: '录音超出上限，请说短一点再试',
      unsent: '消息没有发送出去，文字已保留在草稿里',
      failed: '转写失败：{message}',
      unavailable: '这个浏览器不支持录音',
      permission: '麦克风权限被拒绝，请在浏览器和系统设置里允许访问',
      deviceMissing: '找不到可用的麦克风',
      interrupted: '麦克风被占用或已断开',
      cancelled: '录音已取消',
      setup: '语音模型还没有下载，需要先到语音输入插件里下载并准备',
      connecting: '正在连接语音识别服务…',
      checking: '正在检查语音模型…',
      notConnected: '识别服务没有连接上，稍后重试或重新打开页面',
      preparing: '语音模型正在准备中，稍等一会再试',
      prepareFailed: '语音模型准备失败，点开语音输入插件详情查看原因',
      'settings.title': '语音输入：停顿自动结束',
      'settings.description': '说话停顿后自动结束录音，转写走「语音输入」插件里的本地 SenseVoice；开启自动发送时，转写完直接把消息发出去。',
      'settings.autoStop': '停顿自动结束',
      'settings.autoSend': '自动发送',
      'settings.silence': '停顿判定',
      'settings.seconds': '{seconds} 秒',
      'settings.openBundle': '打开语音插件详情',
      'answer.title': '语音回答',
      'answer.hint': '点一下说出答案；停顿后自动提交',
      'answer.recording': '正在录音，停顿 {seconds} 秒后自动提交',
      'answer.transcribing': '正在转写答案…',
      'answer.submitted': '答案已提交',
      'answer.allowed': '已允许',
      'answer.rejected': '已拒绝',
      'answer.unmatched': '没听出对应的选项，请再说一次或手动选择',
      'answer.unmatchedApproval': '没听出「允许」或「拒绝」，请再说一次或手动选择',
      'answer.multi': '这个提问有多道题，暂不支持语音回答',
      'answer.requesting': '请允许使用麦克风…',
      'answer.cancel': '取消',
      'answer.close': '关闭',
      'answer.stop': '结束并提交',
      'answer.heard': '听到：{text}',
    }
    const en = {
      start: 'Voice input (stops after a pause)',
      hint: 'Click once and speak; it stops and sends after a pause',
      hintNoSend: 'Click once and speak; the text is inserted into the draft after a pause',
      recordingHint: 'Stops and sends after {seconds} s without speech',
      recordingHintNoSend: 'Stops after {seconds} s without speech',
      recordingManual: 'Recording; press the button to finish',
      requesting: 'Allow microphone access…',
      transcribing: 'Transcribing…',
      recordingLabel: 'Recording',
      cancel: 'Cancel',
      stopSend: 'Finish and send',
      stop: 'Finish recording',
      insert: 'Insert',
      retry: 'Retry',
      empty: 'No speech recognized; try again',
      conflict: 'The draft changed, so the text was kept; press insert to place it at the cursor',
      conflictBusy: 'Another message is being sent, so the text was kept; press insert afterwards',
      tooLarge: 'The recording is over the limit; try a shorter one',
      unsent: 'The message was not sent; the text stayed in the draft',
      failed: 'Transcription failed: {message}',
      unavailable: 'This browser cannot record audio',
      permission: 'Microphone permission was denied; allow it in the browser and system settings',
      deviceMissing: 'No usable microphone was found',
      interrupted: 'The microphone was taken over or disconnected',
      cancelled: 'The recording was cancelled',
      setup: 'The speech model is not downloaded yet; install it from the Voice input plugin details',
      connecting: 'Connecting to the speech recognizer…',
      checking: 'Checking the speech model…',
      notConnected: 'The recognizer is not connected; retry in a moment or reload the page',
      preparing: 'The speech model is still being prepared; try again shortly',
      prepareFailed: 'Preparing the speech model failed; open the Voice input plugin details for the reason',
      'settings.title': 'Voice input: stop on pause',
      'settings.description': 'Ends the recording after you stop speaking and transcribes it with the local SenseVoice recognizer of the Voice input plugin; with automatic sending on, the message is sent right away.',
      'settings.autoStop': 'Stop on pause',
      'settings.autoSend': 'Send automatically',
      'settings.silence': 'Pause detection',
      'settings.seconds': '{seconds} s',
      'settings.openBundle': 'Open the voice plugin details',
      'answer.title': 'Answer by voice',
      'answer.hint': 'Click once and say the answer; it submits after a pause',
      'answer.recording': 'Recording; submits after {seconds} s without speech',
      'answer.transcribing': 'Transcribing the answer…',
      'answer.submitted': 'Answer submitted',
      'answer.allowed': 'Allowed',
      'answer.rejected': 'Rejected',
      'answer.unmatched': 'No matching option was heard; say it again or choose manually',
      'answer.unmatchedApproval': 'Neither allow nor reject was heard; say it again or choose manually',
      'answer.multi': 'This request has several questions; voice answering is not supported yet',
      'answer.requesting': 'Allow microphone access…',
      'answer.cancel': 'Cancel',
      'answer.close': 'Close',
      'answer.stop': 'Finish and submit',
      'answer.heard': 'Heard: {text}',
    }

    // ── 偏好（localStorage，跟着浏览器走）──────────────────────────────────
    /**
     * Validate stored preferences so a hand-edited value cannot hang a recording.
     * @param raw - parsed JSON value, possibly absent or malformed.
     * @returns complete preferences object.
     */
    function clampPrefs(raw) {
      const prefs = { ...DEFAULT_PREFS }
      if (!raw || typeof raw !== 'object') return prefs
      if (typeof raw.autoStop === 'boolean') prefs.autoStop = raw.autoStop
      if (typeof raw.autoSend === 'boolean') prefs.autoSend = raw.autoSend
      if (typeof raw.silenceMs === 'number' && Number.isFinite(raw.silenceMs)) {
        prefs.silenceMs = Math.min(15000, Math.max(600, Math.round(raw.silenceMs)))
      }
      return prefs
    }

    function createPrefs() {
      const listeners = new Set()
      const read = () => {
        try {
          const stored = window.localStorage.getItem(PREF_KEY)
          return clampPrefs(stored === null ? undefined : JSON.parse(stored))
        } catch (_error) {
          return { ...DEFAULT_PREFS }
        }
      }
      let snapshot = read()
      return {
        getSnapshot: () => snapshot,
        subscribe: (listener) => {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        patch(next) {
          snapshot = clampPrefs({ ...snapshot, ...next })
          try { window.localStorage.setItem(PREF_KEY, JSON.stringify(snapshot)) } catch (_error) { /* 隐私模式：仅本次会话生效 */ }
          for (const listener of [...listeners]) {
            try { listener() } catch (error) { console.error('voice-autosend: preference listener failed', error) }
          }
        },
      }
    }

    let prefsInstance
    /** @returns shared preference store, created on first use rather than in the factory. */
    function prefsStore() {
      if (prefsInstance === undefined) prefsInstance = createPrefs()
      return prefsInstance
    }

    function usePrefs() {
      const store = prefsStore()
      return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
    }

    /**
     * Read the microphone chosen on the Voice input plugin page, so dictation
     * records (and detects pauses on) the same device as the shipped control.
     * @returns persisted device id, or '' for the system default.
     */
    function preferredMicrophoneId() {
      try {
        const raw = window.localStorage.getItem(MIC_KEY)
        if (raw === null) return ''
        const parsed = JSON.parse(raw)
        return parsed && typeof parsed.id === 'string' ? parsed.id : ''
      } catch (_error) {
        return ''
      }
    }

    // ── 录音 ────────────────────────────────────────────────────────────────
    /** Recording failure whose kind maps to one localized message. */
    class CaptureError extends Error {
      constructor(kind) {
        super(kind)
        this.name = 'CaptureError'
        this.kind = kind
      }
    }

    /**
     * Encode mono float samples as the canonical PCM16 WAV the Host accepts.
     * @param samples - 16 kHz mono samples.
     * @returns little-endian WAV bytes.
     */
    function encodeWave(samples) {
      const bytes = new Uint8Array(44 + samples.length * 2)
      const view = new DataView(bytes.buffer)
      const text = (at, value) => { for (let index = 0; index < value.length; index += 1) bytes[at + index] = value.charCodeAt(index) }
      text(0, 'RIFF')
      view.setUint32(4, bytes.length - 8, true)
      text(8, 'WAVE')
      text(12, 'fmt ')
      view.setUint32(16, 16, true)
      view.setUint16(20, 1, true)
      view.setUint16(22, 1, true)
      view.setUint32(24, 16000, true)
      view.setUint32(28, 32000, true)
      view.setUint16(32, 2, true)
      view.setUint16(34, 16, true)
      text(36, 'data')
      view.setUint32(40, samples.length * 2, true)
      for (let index = 0; index < samples.length; index += 1) {
        const value = Math.max(-1, Math.min(1, samples[index]))
        view.setInt16(44 + index * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true)
      }
      return bytes
    }

    /**
     * Encode binary audio for the JSON Remote carrier.
     * @param bytes - complete WAV.
     * @returns base64 without a data URL prefix.
     */
    function audioBase64(bytes) {
      let text = ''
      for (let index = 0; index < bytes.length; index += 8192) {
        text += String.fromCharCode(...bytes.subarray(index, index + 8192))
      }
      return btoa(text)
    }

    /**
     * One microphone acquisition: MediaRecorder capture, Web Audio level, and
     * resampling to the Host's 16 kHz mono PCM16 WAV.
     */
    class Capture {
      constructor(deviceId = '') {
        this.deviceId = deviceId
        this.stream = undefined
        this.recorder = undefined
        this.context = undefined
        this.analyser = undefined
        this.samples = new Float32Array(256)
        this.chunks = []
        this.lifetime = new AbortController()
        this.disposal = undefined
      }

      /**
       * Start recording. An explicitly chosen device that is no longer present
       * falls back to the system default instead of failing the whole dictation.
       * @param onError - receives device interruptions while recording.
       * @returns after capture starts.
       */
      async start(onError) {
        if (typeof MediaRecorder === 'undefined') throw new CaptureError('unavailable')
        const devices = navigator.mediaDevices
        if (!devices || typeof devices.getUserMedia !== 'function') throw new CaptureError('unavailable')
        const request = (deviceId) => devices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            ...(deviceId === '' ? {} : { deviceId: { exact: deviceId } }),
          },
          video: false,
        })
        let stream
        try {
          stream = await request(this.deviceId)
        } catch (error) {
          const retryable = error instanceof DOMException && (error.name === 'NotFoundError' || error.name === 'OverconstrainedError')
          if (this.deviceId !== '' && retryable) {
            this.deviceId = ''
            try {
              stream = await request('')
            } catch (fallback) {
              throw translateDeviceError(fallback)
            }
          } else {
            throw translateDeviceError(error)
          }
        }
        if (this.lifetime.signal.aborted) {
          stream.getTracks().forEach((track) => { track.stop() })
          throw new CaptureError('cancelled')
        }
        this.stream = stream
        try {
          this.context = new AudioContext()
          this.analyser = this.context.createAnalyser()
          this.analyser.fftSize = this.samples.length
          this.context.createMediaStreamSource(stream).connect(this.analyser)
          for (const track of stream.getTracks()) {
            track.addEventListener('ended', () => { this.interrupted(onError) }, { signal: this.lifetime.signal })
          }
          this.recorder = new MediaRecorder(stream)
          this.recorder.ondataavailable = (event) => {
            if (!this.lifetime.signal.aborted && event.data.size > 0) this.chunks.push(event.data)
          }
          this.recorder.onerror = () => { this.interrupted(onError) }
          this.recorder.start()
        } catch (error) {
          await this.dispose()
          throw error
        }
      }

      interrupted(onError) {
        if (this.lifetime.signal.aborted) return
        void this.dispose().catch(() => undefined)
        try { onError?.(new CaptureError('interrupted')) } catch (error) {
          console.error('voice-autosend: capture error handler failed', error)
        }
      }

      /** @returns measured RMS level, or zero outside capture. */
      amplitude() {
        if (!this.analyser) return 0
        this.analyser.getFloatTimeDomainData(this.samples)
        let sum = 0
        for (const sample of this.samples) sum += sample * sample
        return Math.sqrt(sum / this.samples.length)
      }

      /**
       * Finish capture and resample to 16 kHz mono.
       * @param maxDurationSeconds - Host limit; longer audio is truncated.
       * @returns complete WAV bytes.
       */
      async stop(maxDurationSeconds) {
        const recorder = this.recorder
        const context = this.context
        if (!recorder || !context || recorder.state !== 'recording') {
          await this.dispose()
          throw new CaptureError('empty')
        }
        try {
          await new Promise((resolve, reject) => {
            recorder.onstop = () => { resolve() }
            recorder.onerror = () => { reject(new CaptureError('empty')) }
            recorder.stop()
          })
          this.stream?.getTracks().forEach((track) => { track.stop() })
          this.lifetime.signal.throwIfAborted()
          const blob = new Blob(this.chunks, { type: recorder.mimeType })
          if (blob.size === 0) throw new CaptureError('empty')
          const decoded = await context.decodeAudioData(await blob.arrayBuffer())
          this.lifetime.signal.throwIfAborted()
          const limit = Math.max(1, Math.floor(Math.min(decoded.duration, Math.max(1, maxDurationSeconds)) * 16000))
          const offline = new OfflineAudioContext(1, limit, 16000)
          const source = offline.createBufferSource()
          source.buffer = decoded
          source.connect(offline.destination)
          source.start()
          const resampled = await offline.startRendering()
          this.lifetime.signal.throwIfAborted()
          return encodeWave(resampled.getChannelData(0))
        } finally {
          await this.dispose()
        }
      }

      /** @returns release promise; safe to call repeatedly. */
      dispose() {
        if (this.disposal === undefined) {
          let resolve
          let reject
          const closing = new Promise((done, fail) => { resolve = done; reject = fail })
          this.disposal = closing
          void this.release().then(resolve, reject)
        }
        return this.disposal
      }

      async release() {
        this.lifetime.abort(new CaptureError('cancelled'))
        if (this.recorder?.state === 'recording') this.recorder.stop()
        this.stream?.getTracks().forEach((track) => { track.stop() })
        this.stream = undefined
        const context = this.context
        this.context = undefined
        this.analyser = undefined
        this.chunks = []
        if (context && context.state !== 'closed') {
          try { await context.close() } catch (_error) { /* 关闭失败不影响已经拿到的音频 */ }
        }
      }
    }

    /** @returns a CaptureError for a getUserMedia rejection. */
    function translateDeviceError(error) {
      if (error instanceof CaptureError) return error
      if (error instanceof DOMException) {
        if (error.name === 'NotAllowedError') return new CaptureError('permission')
        if (error.name === 'NotFoundError' || error.name === 'OverconstrainedError') return new CaptureError('deviceMissing')
      }
      return error
    }

    // ── 停顿判定 ────────────────────────────────────────────────────────────
    /** @returns fresh watchdog state anchored at `now`. */
    function createWatchdog(now) {
      return { startedAt: now, lastVoiceAt: 0, heardSpeech: false }
    }

    /**
     * Decide what the silence watchdog does after one sampled level.
     *
     * Kept pure so the timing rules are testable without a microphone: the
     * caller owns the clock and passes the measured RMS amplitude.
     * @param state - watchdog state from the previous sample.
     * @param sample - amplitude, clock, and thresholds.
     * @returns next state plus `continue`, `stop`, or `silent`.
     */
    function sampleAutoStop(state, sample) {
      const speaking = sample.amplitude >= sample.threshold
      const next = {
        startedAt: state.startedAt,
        lastVoiceAt: speaking ? sample.now : state.lastVoiceAt,
        heardSpeech: state.heardSpeech || speaking,
      }
      if (!next.heardSpeech) {
        return sample.now - next.startedAt >= sample.noSpeechMs
          ? { state: next, action: 'silent' }
          : { state: next, action: 'continue' }
      }
      return sample.now - next.lastVoiceAt >= sample.silenceMs
        ? { state: next, action: 'stop' }
        : { state: next, action: 'continue' }
    }

    /**
     * Advance one recording's silence watchdog by one animation frame's sample.
     *
     * Shared by both microphones so the 60 ms sampling gate, the `autoStop`
     * switch, and the timing rules are the single implementation that the
     * tests drive. `now` is the caller's clock (performance.now in the page).
     * @param active - recording state owning `lastSampleAt` and `watchdog`.
     * @param now - current clock reading in milliseconds.
     * @param amplitude - measured RMS level of this frame.
     * @param preferences - pause length and whether automatic ending is on.
     * @returns `continue`, `stop`, or `silent` (no speech heard in time).
     */
    function advanceWatchdog(active, now, amplitude, preferences) {
      if (now - active.lastSampleAt < SAMPLE_MS) return 'continue'
      active.lastSampleAt = now
      if (preferences.autoStop !== true) return 'continue'
      const result = sampleAutoStop(active.watchdog, {
        now,
        amplitude,
        threshold: SPEECH_THRESHOLD,
        silenceMs: preferences.silenceMs,
        noSpeechMs: NO_SPEECH_MS,
      })
      active.watchdog = result.state
      return result.action
    }

    // ── 转写结果 → 草稿 → 发送 ──────────────────────────────────────────────
    /**
     * Insert a transcript into the Session draft and, when enabled, submit it.
     *
     * The editor applies an insertion as a discrete update whose projection is
     * observable on return, so the send machine reads the transcript even when
     * `submit` follows in the same task.
     * @param options - transcript, captured span, draft actions, preferences, scheduler.
     * @returns `empty`, `conflict`, `inserted`, or `sent`.
     */
    function applyTranscript(options) {
      const { text, span, inputActions, autoSend, schedule } = options
      if (typeof text !== 'string' || text.trim() === '') return 'empty'
      let inserted = false
      try {
        inserted = inputActions.insertText(text, span)
      } catch (error) {
        console.error('voice-autosend: insertText failed', error)
        return 'conflict'
      }
      if (!inserted) return 'conflict'
      if (autoSend) {
        try {
          schedule(() => {
            try { inputActions.submit() } catch (error) {
              console.error('voice-autosend: submit failed', error)
            }
          })
        } catch (error) {
          console.error('voice-autosend: submit scheduling failed', error)
        }
        return 'sent'
      }
      return 'inserted'
    }

    /** @returns failure message, or undefined when the Remote call succeeded. */
    function failureOfResult(result) {
      if (result === undefined || result === null) return 'empty response'
      if (typeof result === 'object' && 'ok' in result) {
        if (result.ok) return undefined
        const error = result.error
        if (error && typeof error.message === 'string' && error.message !== '') return error.message
        return typeof error === 'string' ? error : 'transcription failed'
      }
      return undefined
    }

    /** @returns transcript text from either a RemoteResult or a bare Transcript. */
    function textOfResult(result) {
      if (typeof result === 'string') return result
      if (!result || typeof result !== 'object') return ''
      if (typeof result.text === 'string') return result.text
      if (result.value && typeof result.value.text === 'string') return result.value.text
      return ''
    }

    function messageOf(error) {
      if (error instanceof Error && error.message !== '') return error.message
      return error === undefined || error === null ? 'unknown error' : String(error)
    }

    /** @returns localized text for a capture or transcription failure. */
    function failureText(failure, t) {
      if (failure instanceof CaptureError) {
        return failure.kind === 'empty' ? t('empty') : t(failure.kind)
      }
      return t('failed', { message: messageOf(failure) })
    }

    // ── 识别就绪镜像 ────────────────────────────────────────────────────────
    /**
     * Mirror the Host's provider roster without owning preparation: the Voice
     * input bundle still downloads and prepares the model.
     *
     * The generated stream method ends when the Host connection drops, so this
     * loop reopens it instead of treating one normal end as final.
     * @param ctx - Client runtime with the mounted speech Remote.
     * @returns readiness store and joined cleanup.
     */
    /**
     * Unwrap one generated Remote answer: every non-stream method returns the
     * `{ ok, value }` envelope, so a bare value here would hide the catalog.
     * @param result - Remote result envelope or a bare value.
     * @returns the payload, or undefined when the call failed.
     */
    function unwrapRemote(result) {
      if (result === undefined || result === null) return undefined
      if (typeof result === 'object' && 'ok' in result) return result.ok ? result.value : undefined
      return result
    }

    /**
     * Keep the Host's provider roster around for the composer control.
     *
     * This is a plain `catalog()` request/response poll instead of a live
     * stream: the microphone only needs a recent snapshot, and polling cannot
     * leave the control stuck on a stream that never delivers a first frame.
     * @param ctx - Client runtime with the mounted speech Remote.
     * @returns readiness store and polling cleanup.
     */
    function observeReadiness(ctx) {
      const listeners = new Set()
      let snapshot = { catalog: null, connected: false, error: null }
      let disposed = false
      const store = {
        getSnapshot: () => snapshot,
        subscribe: (listener) => {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        set(next) {
          if (next.catalog === snapshot.catalog && next.connected === snapshot.connected && next.error === snapshot.error) return
          snapshot = next
          for (const listener of [...listeners]) {
            try { listener() } catch (error) { console.error('voice-autosend: readiness listener failed', error) }
          }
        },
      }
      async function read() {
        try {
          const value = unwrapRemote(await ctx.remote.speech.catalog())
          if (value === undefined || typeof value !== 'object') throw new Error('speech catalog is unavailable')
          if (!disposed) store.set({ catalog: value, connected: true, error: null })
          return true
        } catch (error) {
          // 留一份上一次的快照：录音与转写是独立请求，读不到名册不代表不能录。
          if (!disposed) store.set({ catalog: snapshot.catalog, connected: snapshot.catalog !== null, error: messageOf(error) })
          return false
        }
      }
      void read()
      const timer = setInterval(() => { if (!disposed) void read() }, READINESS_POLL_MS)
      return {
        store,
        dispose: async () => {
          disposed = true
          clearInterval(timer)
        },
      }
    }

    // ── 样式与图标 ──────────────────────────────────────────────────────────
    const STYLE_TEXT = `
.dvas-anchor { display: inline-flex; flex: none; }
.dvas-trigger { display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; padding: 0; border: none; border-radius: 8px; background: transparent; color: var(--dsw-alias-label-secondary, #8a8f98); cursor: pointer; flex: none; }
.dvas-row { display: flex; align-items: center; gap: 12px; width: 100%; min-width: 0; min-height: 34px; }
.dvas-round { display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 32px; padding: 0; border: none; border-radius: 50%; background: var(--dsw-specific-selector, var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.12))); color: var(--dsw-alias-label-secondary, #8a8f98); cursor: pointer; flex: none; }
.dvas-round:disabled { opacity: 0.45; cursor: default; }
.dvas-wave { display: block; flex: 1 1 auto; width: 0; height: 24px; min-width: 24px; color: var(--dsw-alias-label-secondary, #8a8f98); }
.dvas-hint { flex: 0 1 auto; min-width: 0; max-width: 45%; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary, #9aa0a6); overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.dvas-message { display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary, #8a8f98); overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.dvas-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--dsw-alias-state-business-primary, #2f6fed); flex: none; animation: dvas-pulse 1.2s ease-in-out infinite; }
@keyframes dvas-pulse { 0%, 100% { opacity: 0.35; } 50% { opacity: 1; } }
.dvas-inline { flex: none; border: 0.5px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.3)); border-radius: 8px; padding: 4px 10px; background: transparent; color: var(--dsw-alias-label-primary, #111); font-family: inherit; font-size: 12px; line-height: 18px; cursor: pointer; }
.dvas-inline:disabled { opacity: 0.45; cursor: default; }
.dvas-answer-hud { position: fixed; top: 64px; left: 50%; transform: translateX(-50%); z-index: 60; display: flex; align-items: center; gap: 10px; max-width: min(560px, calc(100vw - 48px)); padding: 8px 10px 8px 14px; border: 0.5px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.3)); border-radius: 14px; background: var(--dsw-alias-bg-layer-2, rgba(250, 250, 250, 0.98)); box-shadow: 0 8px 24px rgba(0, 0, 0, 0.16); color: var(--dsw-alias-label-primary, #111); }
.dvas-answer-body { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.dvas-answer-text { font-size: 13px; line-height: 18px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.dvas-answer-heard { font-size: 12px; line-height: 16px; color: var(--dsw-alias-label-tertiary, #9aa0a6); overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
@media (hover: hover) {
  .dvas-trigger:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.12)); color: var(--dsw-alias-label-primary, #111); }
  .dvas-round:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover-solid, var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.18))); color: var(--dsw-alias-label-primary, #111); }
  .dvas-inline:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.12)); }
}
@media (prefers-reduced-motion: reduce) {
  .dvas-dot { animation: none; opacity: 1; }
}
@media (max-width: 560px) {
  .dvas-row { gap: 8px; }
  .dvas-hint { display: none; }
}
`

    function StyleSheet() {
      return h('style', null, STYLE_TEXT)
    }

    function micIcon() {
      return h('svg', { viewBox: '0 0 24 24', width: 18, height: 18, fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('rect', { x: 9, y: 3, width: 6, height: 10.5, rx: 3 }),
        h('path', { d: 'M5.8 11.2a6.2 6.2 0 0 0 12.4 0' }),
        h('path', { d: 'M12 17.4V21' }))
    }

    function stopIcon() {
      return h('svg', { viewBox: '0 0 24 24', width: 16, height: 16, fill: 'currentColor', 'aria-hidden': true },
        h('rect', { x: 6, y: 6, width: 12, height: 12, rx: 3.5 }))
    }

    function closeIcon() {
      return h('svg', { viewBox: '0 0 24 24', width: 14, height: 14, fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', 'aria-hidden': true },
        h('path', { d: 'M6 6l12 12' }),
        h('path', { d: 'M18 6L6 18' }))
    }

    function keepFocus(event) {
      event.preventDefault()
    }

    /** @returns the sentence shown when the microphone cannot record yet. */
    function setupMessage(readiness, preparation, t) {
      if (preparation === 'checking') return t('checking')
      if (!readiness.connected) return readiness.error ? t('notConnected') : t('connecting')
      if (preparation === 'downloading' || preparation === 'loading' || preparation === 'waking') return t('preparing')
      if (preparation === 'failed') return t('prepareFailed')
      if (preparation === 'unprepared') return t('setup')
      return t('connecting')
    }

    // ── 输入框活动控件 ──────────────────────────────────────────────────────
    /**
     * Composer activity that records until the speaker pauses, then transcribes,
     * inserts, and optionally sends.
     * @param props - slot runtime (session, draft actions, input state, lock, locale) plus injected actions.
     */
    function VoiceAutoSend(props) {
      const { sessionId, inputActions, useInput, locked, onActiveChange, t, useSpeechReadiness, transcribe, openSettings } = props
      // session 作用域一定有 useInput；万一宿主没有，也不要让整个控件崩掉。
      const input = typeof useInput === 'function' ? useInput((value) => value) : undefined
      const readiness = useSpeechReadiness((value) => value) || { catalog: null, connected: false, error: null }
      const preferences = usePrefs()
      const catalog = readiness.catalog
      const provider = catalog && Array.isArray(catalog.providers)
        ? catalog.providers.find((item) => item && item.id === catalog.selection.providerId)
        : undefined
      const preparation = provider && provider.preparation ? provider.preparation.phase : undefined
      // 只有「模型确实没下载 / 准备失败」才拦录音；名册还没读到、连接抖动都不拦，
      // 转写是独立请求，失败会有明确报错。
      const usable = preparation !== 'unprepared' && preparation !== 'failed'
      const [view, setView] = useState(IDLE_VIEW)
      const session = useRef(undefined)
      const generation = useRef(0)
      const svgRef = useRef(null)
      const preferencesRef = useRef(preferences)
      preferencesRef.current = preferences
      const inputRef = useRef(input)
      inputRef.current = input
      const hooks = useRef({})
      const sendCheck = useRef(undefined)
      const expanded = view.phase !== 'idle'
      const busyInput = input !== undefined && input.phase !== undefined && input.phase !== 'plain'

      useLayoutEffect(() => {
        onActiveChange(expanded)
        return () => { onActiveChange(false) }
      }, [expanded, onActiveChange])

      /** Stop the waveform frame and the Host duration guard. */
      const stopTimers = useCallback((active) => {
        if (active.frame) { cancelAnimationFrame(active.frame); active.frame = 0 }
        if (active.timer !== undefined) { clearTimeout(active.timer); active.timer = undefined }
      }, [])

      /** Release one recording without changing the visible phase. */
      const drop = useCallback((active) => {
        active.abort.abort()
        void active.capture.dispose().catch(() => undefined)
        if (session.current === active) session.current = undefined
      }, [])

      const pushLevel = useCallback((active, level) => {
        const bars = active.bars
        if (!bars || bars.length === 0) return
        const history = active.history
        history.push(Number.isFinite(level) ? Math.max(0, level) : 0)
        while (history.length > bars.length) history.shift()
        const offset = bars.length - history.length
        for (let index = 0; index < bars.length; index += 1) {
          const value = history[index - offset] ?? 0
          const height = 1 + Math.min(1, value * 5) * 17
          bars[index].setAttribute('y1', String(20 - height))
          bars[index].setAttribute('y2', String(20 + height))
        }
      }, [])

      useLayoutEffect(() => {
        if (view.phase !== 'recording') return
        const active = session.current
        if (!active || !svgRef.current) return
        active.bars = Array.from(svgRef.current.querySelectorAll('line'))
        active.history = []
        pushLevel(active, 0)
      }, [view.phase, pushLevel])

      /** After an automatic send, report the case where the Host never took the message. */
      const watchSend = useCallback((text) => {
        if (sendCheck.current !== undefined) clearTimeout(sendCheck.current)
        const probe = text.trim().slice(0, 16)
        sendCheck.current = setTimeout(() => {
          sendCheck.current = undefined
          const state = inputRef.current
          if (state === undefined || state.phase !== 'plain') return
          const draft = typeof state.draft === 'string' ? state.draft : ''
          if (probe !== '' && draft.includes(probe)) setView({ phase: 'feedback', message: t('unsent'), pending: '' })
        }, SEND_CHECK_MS)
      }, [t])

      /** One requestAnimationFrame loop per recording: waveform plus silence watchdog. */
      const pump = useCallback((active) => {
        const tick = (now) => {
          if (session.current !== active || active.phase !== 'recording') return
          const amplitude = active.capture.amplitude()
          if (now - active.lastDrawAt >= WAVE_MS) {
            active.lastDrawAt = now
            pushLevel(active, amplitude)
          }
          // 没听到说话也照样转写：宁可拿到文字，也不静默丢掉这段音频。
          if (advanceWatchdog(active, now, amplitude, preferencesRef.current) !== 'continue') {
            void hooks.current.finish()
            return
          }
          active.frame = requestAnimationFrame(tick)
        }
        active.frame = requestAnimationFrame(tick)
      }, [pushLevel])

      const cancel = useCallback(() => {
        generation.current += 1
        const active = session.current
        session.current = undefined
        if (active) { stopTimers(active); drop(active) }
        setView({ ...IDLE_VIEW })
      }, [drop, stopTimers])

      const finish = useCallback(async () => {
        const active = session.current
        if (!active || active.phase !== 'recording') return
        active.phase = 'transcribing'
        stopTimers(active)
        const run = generation.current
        setView({ phase: 'transcribing', message: '', pending: '' })
        try {
          const audio = await active.capture.stop(active.maxDurationSeconds)
          if (run !== generation.current || session.current !== active) return
          if (active.maxAudioBytes > 0 && audio.byteLength > active.maxAudioBytes) {
            setView({ phase: 'feedback', message: t('tooLarge'), pending: '' })
            return
          }
          const result = await transcribe({
            audioBase64: audioBase64(audio),
            ...(active.providerId === undefined ? {} : { providerId: active.providerId }),
            ...(active.language === undefined || active.language === '' ? {} : { language: active.language }),
          }, active.abort.signal)
          if (run !== generation.current || session.current !== active) return
          const failure = failureOfResult(result)
          if (failure !== undefined) {
            setView({ phase: 'feedback', message: t('failed', { message: failure }), pending: '' })
            return
          }
          const text = textOfResult(result)
          const outcome = applyTranscript({
            text,
            span: active.span,
            inputActions,
            autoSend: preferencesRef.current.autoSend,
            schedule: (task) => { queueMicrotask(task) },
          })
          if (outcome === 'empty') setView({ phase: 'feedback', message: t('empty'), pending: '' })
          else if (outcome === 'conflict') {
            const busy = inputRef.current !== undefined && inputRef.current.phase !== 'plain'
            setView({ phase: 'feedback', message: busy ? t('conflictBusy') : t('conflict'), pending: text })
          } else {
            setView({ ...IDLE_VIEW })
            if (outcome === 'sent') watchSend(text)
          }
        } catch (failure) {
          if (run === generation.current) {
            setView({ phase: 'feedback', message: failureText(failure, t), pending: '' })
          }
        } finally {
          await active.capture.dispose().catch(() => undefined)
          if (run === generation.current) session.current = undefined
        }
      }, [inputActions, stopTimers, t, transcribe, watchSend])

      const start = useCallback(async () => {
        if (!usable || locked || session.current !== undefined) return
        const run = ++generation.current
        const active = {
          capture: new Capture(preferredMicrophoneId()),
          abort: new AbortController(),
          span: inputActions.captureInsertion(),
          providerId: catalog !== null && catalog.selection ? catalog.selection.providerId : undefined,
          language: catalog !== null && catalog.selection ? catalog.selection.language : undefined,
          maxDurationSeconds: Number(catalog !== null ? catalog.maxDurationSeconds : 0) || 120,
          maxAudioBytes: Number(catalog !== null ? catalog.maxAudioBytes : 0) || 0,
          phase: 'requesting',
          watchdog: createWatchdog(performance.now()),
          history: [],
          bars: [],
          frame: 0,
          lastSampleAt: 0,
          lastDrawAt: 0,
          timer: undefined,
        }
        session.current = active
        setView({ phase: 'requesting', message: '', pending: '' })
        try {
          await active.capture.start((failure) => {
            if (run !== generation.current || session.current !== active) return
            stopTimers(active)
            drop(active)
            setView({ phase: 'feedback', message: failureText(failure, t), pending: '' })
          })
          if (run !== generation.current || session.current !== active) return
          active.phase = 'recording'
          active.watchdog = createWatchdog(performance.now())
          active.lastSampleAt = 0
          active.lastDrawAt = 0
          setView({ phase: 'recording', message: '', pending: '' })
          active.timer = setTimeout(() => { void hooks.current.finish() }, Math.max(5, active.maxDurationSeconds) * 1000)
          pump(active)
        } catch (failure) {
          await active.capture.dispose().catch(() => undefined)
          if (run !== generation.current) return
          session.current = undefined
          setView({ phase: 'feedback', message: failureText(failure, t), pending: '' })
        }
      }, [catalog, drop, inputActions, locked, pump, stopTimers, t, usable])

      /**
       * One click on a microphone that cannot record yet: explain in the row.
       * Navigating to the plugin page happens only from the row's own button,
       * so a click on the microphone never leaves the conversation.
       */
      const requestSetup = useCallback(() => {
        setView({ phase: 'feedback', message: setupMessage(readiness, preparation, t), pending: '', setup: true })
      }, [preparation, readiness, t])

      useLayoutEffect(() => { hooks.current = { finish } })

      useEffect(() => () => {
        generation.current += 1
        const active = session.current
        session.current = undefined
        if (active) { stopTimers(active); drop(active) }
        if (sendCheck.current !== undefined) { clearTimeout(sendCheck.current); sendCheck.current = undefined }
      }, [sessionId, drop, stopTimers])

      useEffect(() => {
        const blurred = () => {
          const active = session.current
          if (active && active.phase === 'recording') cancel()
        }
        const hidden = () => {
          const active = session.current
          if (document.hidden && active && active.phase !== 'transcribing') cancel()
        }
        const escaped = (event) => {
          if (event.key === 'Escape' && session.current) {
            event.preventDefault()
            cancel()
          }
        }
        window.addEventListener('blur', blurred)
        document.addEventListener('visibilitychange', hidden)
        document.addEventListener('keydown', escaped)
        return () => {
          window.removeEventListener('blur', blurred)
          document.removeEventListener('visibilitychange', hidden)
          document.removeEventListener('keydown', escaped)
        }
      }, [sessionId, cancel])

      const seconds = String(Math.round(preferences.silenceMs / 100) / 10)
      const recordingHint = preferences.autoStop
        ? t(preferences.autoSend ? 'recordingHint' : 'recordingHintNoSend', { seconds })
        : t('recordingManual')

      const label = usable ? t('start') : setupMessage(readiness, preparation, t)
      const recording = view.phase === 'recording'
      const inFlight = view.phase === 'requesting' || view.phase === 'transcribing'
      const stopLabel = t(preferences.autoSend ? 'stopSend' : 'stop')
      // 一个 <style> 常驻，展开/收起不再重新挂载它。
      return h(React.Fragment, null,
        h(StyleSheet, null),
        expanded
          ? h('div', { className: 'dvas-row', 'data-phase': view.phase },
            h('button', {
              type: 'button',
              className: 'dvas-round',
              'aria-label': t('cancel'),
              title: t('cancel'),
              onMouseDown: keepFocus,
              onClick: cancel,
            }, closeIcon()),
            recording
              ? h('svg', {
                ref: svgRef,
                className: 'dvas-wave',
                viewBox: '0 0 640 40',
                preserveAspectRatio: 'none',
                role: 'img',
                'aria-label': t('recordingLabel'),
              }, Array.from({ length: BAR_COUNT }, (_, index) => h('line', {
                key: index,
                x1: index * 8 + 4,
                x2: index * 8 + 4,
                y1: 19,
                y2: 21,
                stroke: 'currentColor',
                strokeWidth: 3,
                strokeLinecap: 'round',
                opacity: 0.25 + index / 120,
              })))
              : null,
            recording
              ? h('span', { className: 'dvas-hint', title: recordingHint }, recordingHint)
              : h('span', {
                className: 'dvas-message',
                role: 'status',
                'aria-live': 'polite',
                title: view.setup === true && readiness.error ? `${view.message}\n${readiness.error}` : (view.pending || view.message),
              },
                inFlight ? h('span', { className: 'dvas-dot' }) : null,
                h('span', null, view.phase === 'feedback'
                  ? view.message
                  : t(view.phase === 'requesting' ? 'requesting' : 'transcribing'))),
            recording
              ? h('button', {
                type: 'button',
                className: 'dvas-round',
                'aria-label': stopLabel,
                title: stopLabel,
                onMouseDown: keepFocus,
                onClick: () => { void finish() },
              }, stopIcon())
              : null,
            view.phase === 'feedback' && view.pending !== ''
              ? h('button', {
                type: 'button',
                className: 'dvas-inline',
                disabled: busyInput,
                title: busyInput ? t('conflictBusy') : t('insert'),
                onMouseDown: keepFocus,
                onClick: () => {
                  if (inputActions.insertText(view.pending, inputActions.captureInsertion())) setView({ ...IDLE_VIEW })
                },
              }, t('insert'))
              : null,
            view.phase === 'feedback' && view.pending === ''
              ? h('button', {
                type: 'button',
                className: 'dvas-round',
                'aria-label': t('retry'),
                title: t('retry'),
                disabled: !usable || locked,
                onMouseDown: keepFocus,
                onClick: () => { void start() },
              }, micIcon())
              : null)
          : h('span', { className: 'dvas-anchor' },
            h('button', {
              type: 'button',
              className: 'dvas-trigger',
              'aria-label': label,
              title: usable ? t(preferences.autoSend ? 'hint' : 'hintNoSend') : label,
              disabled: locked,
              onMouseDown: keepFocus,
              onClick: () => { if (usable) void start(); else requestSetup() },
            }, micIcon())))
    }

    // ── 语音回答：提问与审批 ────────────────────────────────────────────────
    /** 口述「允许」类说法；命中即可选项里的批准项。 */
    const APPROVE_WORDS = ['批准', '同意', '允许', '确认', '可以', '好的', '好', '行', '是的', '对', 'ok', 'okay', 'yes', 'allow', 'approve', 'confirm', 'accept']
    /** 口述「拒绝」类说法；与 {@link APPROVE_WORDS} 同时命中时以拒绝为准（更安全的默认）。 */
    const REJECT_WORDS = ['拒绝', '不同意', '不允许', '不要', '不行', '不用', '取消', '否', '不是', '不', 'no', 'reject', 'deny', 'cancel', 'decline', 'refuse']
    /** 口述「以后都允许」类说法，仅当选项里有 always 项时生效。 */
    const ALWAYS_WORDS = ['总是', '始终', '一直', '每次', '以后都', '以后', '永久', 'always', 'forever']
    /** 序号说法：第 N 个 / N / 汉字数字 / 拉丁字母。 */
    const ORDINALS = [
      ['一', '1', 'a'], ['二', '2', 'b'], ['三', '3', 'c'], ['四', '4', 'd'], ['五', '5', 'e'],
    ]
    /** HUD 上「已提交」停留多久。 */
    const ANSWER_DONE_MS = 2200
    const ANSWER_IDLE = { phase: 'idle', message: '', heard: '' }

    /**
     * Normalize a spoken answer for comparison: width folding, lower case, and
     * no whitespace or punctuation, so "第一个，可以。" matches "第一个可以".
     * @param text - transcript or option label.
     * @returns comparison key.
     */
    function normalizeSpeech(text) {
      return String(text ?? '')
        .replace(/[\uFF01-\uFF5E]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xFEE0))
        .replace(/\u3000/g, ' ')
        .toLowerCase()
        .replace(/[\s，。、！？；：,.!?;:'"“”‘’()（）\[\]【】<>《》\-—_/\\|~`@#$%^&*+=]/g, '')
    }

    /** @returns whether the normalized transcript contains the word as a whole phrase. */
    function containsWord(said, word) {
      const target = normalizeSpeech(word)
      if (target === '') return false
      // 单字（不/是/好/行）只按「整句等于」判定，避免它出现在任何句子里都算命中。
      return target.length === 1 ? said === target : said.includes(target)
    }

    /**
     * Read an ordinal answer ("第二", "2", "b", "第二个选项").
     * @param said - normalized transcript.
     * @returns 1-based index, or undefined.
     */
    function ordinalIndexOf(said) {
      const cleaned = said.replace(/^第/, '').replace(/个|项|条|选项|option/g, '')
      for (let index = 0; index < ORDINALS.length; index += 1) {
        if (ORDINALS[index].includes(cleaned)) return index + 1
      }
      const digit = /^([1-9])$/.exec(cleaned)
      return digit === null ? undefined : Number(digit[1])
    }

    /**
     * Match one spoken answer against the offered option labels.
     * @param transcript - what was heard.
     * @param labels - option labels, in display order.
     * @returns the label to answer with, or undefined.
     */
    function matchOptionLabel(transcript, labels) {
      const said = normalizeSpeech(transcript)
      if (said === '') return undefined
      let longest
      for (const label of labels) {
        const target = normalizeSpeech(label)
        if (target === '') continue
        if (said === target) return label
        if (target.length >= 2 && said.includes(target) && (longest === undefined || target.length > normalizeSpeech(longest).length)) {
          longest = label
        }
      }
      if (longest !== undefined) return longest
      const ordinal = ordinalIndexOf(said)
      if (ordinal !== undefined && ordinal >= 1 && ordinal <= labels.length) return labels[ordinal - 1]
      return undefined
    }

    /**
     * Decide which option a spoken answer means, including the fixed-verb
     * intents (`approval`, `plan-review`) whose answers must be one of their
     * own labels verbatim.
     * @param transcript - what was heard.
     * @param question - the pending question.
     * @returns the option label, or undefined when nothing matched.
     */
    function choiceFor(transcript, question) {
      const labels = (question.options ?? []).map((option) => option.label)
      const said = normalizeSpeech(transcript)
      const matched = labels.length === 0 ? undefined : matchOptionLabel(transcript, labels)
      if (matched !== undefined) return matched
      const intent = question.intent
      if (intent === undefined) return undefined
      if (intent.kind === 'approval') {
        if (intent.always !== undefined && ALWAYS_WORDS.some((word) => containsWord(said, word))) return intent.always
        if (REJECT_WORDS.some((word) => containsWord(said, word))) return intent.reject
        if (APPROVE_WORDS.some((word) => containsWord(said, word))) return intent.approve
        return undefined
      }
      if (intent.kind === 'plan-review') {
        if (APPROVE_WORDS.some((word) => containsWord(said, word))) return intent.approve
        const decline = labels.find((label) => label !== intent.approve)
        if (decline !== undefined && REJECT_WORDS.some((word) => containsWord(said, word))) return decline
        return undefined
      }
      return undefined
    }

    /**
     * Turn a spoken answer into the one-item batch the Host accepts for a
     * single-question request.
     * @param question - the pending question.
     * @param transcript - what was heard.
     * @returns the answer item, or undefined when the request needs an option
     *   and nothing matched (an intent question cannot take free text).
     */
    function buildQuestionAnswer(question, transcript) {
      const choice = choiceFor(transcript, question)
      if (choice !== undefined) return { id: question.id, selected: [choice] }
      if (question.intent !== undefined) return undefined
      const custom = String(transcript ?? '').trim()
      if (custom === '') return undefined
      return { id: question.id, selected: [], custom }
    }

    /**
     * Map a spoken answer to an approval decision. Rejection wins when both
     * families match, so an ambiguous sentence never grants access.
     * @param transcript - what was heard.
     * @returns the decision, or undefined when nothing matched.
     */
    function approvalDecision(transcript) {
      const said = normalizeSpeech(transcript)
      if (said === '') return undefined
      if (REJECT_WORDS.some((word) => containsWord(said, word))) return 'rejected'
      if (APPROVE_WORDS.some((word) => containsWord(said, word))) return 'allowed-once'
      return undefined
    }

    /**
     * Narrow a pending interaction to the ones a spoken answer can settle.
     * Multi-question requests are excluded: the Host requires one item per
     * question, and speech carries only one answer.
     * @param pending - current pending interaction, if any.
     * @returns the answerable interaction, a blocking reason, or undefined.
     */
    function answerablePending(pending) {
      if (!pending || typeof pending !== 'object') return { pending: undefined }
      if (pending.kind === 'approval') {
        return pending.answerable === false ? { pending: undefined } : { pending, kind: 'approval' }
      }
      if (pending.kind === 'question' || pending.kind === 'plan-review') {
        if (!Array.isArray(pending.questions)) return { pending: undefined }
        if (pending.questions.length !== 1) return { pending: undefined, blocked: 'multi' }
        return { pending, kind: 'question' }
      }
      return { pending: undefined }
    }

    /**
     * Interpret one transcript against a pending interaction.
     * @param pending - answerable interaction.
     * @param transcript - what was heard.
     * @returns what to submit, or why nothing can be submitted.
     */
    function interpretAnswer(pending, transcript) {
      if (pending.kind === 'approval') {
        const decision = approvalDecision(transcript)
        return decision === undefined
          ? { ok: false, reason: 'unmatchedApproval' }
          : { ok: true, decision }
      }
      const question = pending.questions[0]
      const answer = buildQuestionAnswer(question, transcript)
      return answer === undefined ? { ok: false, reason: 'unmatched' } : { ok: true, answer }
    }

    /** Floating HUD rendered into the document body while an answer is dictated. */
    function answerHud(view, t, handlers) {
      const seconds = String(Math.round(prefsStore().getSnapshot().silenceMs / 100) / 10)
      const recording = view.phase === 'recording'
      const busy = view.phase === 'requesting' || view.phase === 'transcribing'
      const finished = view.phase === 'done'
      const body = recording
        ? t('answer.recording', { seconds })
        : view.phase === 'requesting' ? t('answer.requesting')
          : view.phase === 'transcribing' ? t('answer.transcribing')
            : view.message
      return h('div', { className: 'dvas-answer-hud', role: 'status', 'aria-live': 'polite', 'data-phase': view.phase },
        busy ? h('span', { className: 'dvas-dot' }) : null,
        h('div', { className: 'dvas-answer-body' },
          h('span', { className: 'dvas-answer-text', title: view.heard || body }, body),
          view.heard !== '' && (finished || view.phase === 'failed')
            ? h('span', { className: 'dvas-answer-heard', title: view.heard }, t('answer.heard', { text: view.heard }))
            : null),
        recording
          ? h('button', {
            type: 'button',
            className: 'dvas-round',
            'aria-label': t('answer.stop'),
            title: t('answer.stop'),
            onMouseDown: keepFocus,
            onClick: handlers.stop,
          }, stopIcon())
          : null,
        finished || view.phase === 'failed'
          ? h('button', {
            type: 'button',
            className: 'dvas-inline',
            onClick: handlers.dismiss,
          }, t('answer.close'))
          : h('button', {
            type: 'button',
            className: 'dvas-round',
            'aria-label': t('answer.cancel'),
            title: t('answer.cancel'),
            onMouseDown: keepFocus,
            onClick: handlers.cancel,
          }, closeIcon()))
    }

    /**
     * Microphone for the pending question or approval: the composer is taken
     * over by that card, so this lives in the Session header and reports
     * through a floating HUD.
     * @param props - session runtime plus injected transcription and copy.
     */
    function VoiceAnswer(props) {
      const { sessionId, useSessionStatus, t, useSpeechReadiness, transcribe } = props
      const status = typeof useSessionStatus === 'function' ? useSessionStatus((map) => map.get(sessionId)) : undefined
      const readiness = useSpeechReadiness((value) => value) || { catalog: null, connected: false, error: null }
      const catalog = readiness.catalog
      const provider = catalog && Array.isArray(catalog.providers)
        ? catalog.providers.find((item) => item && item.id === catalog.selection.providerId)
        : undefined
      const preparation = provider && provider.preparation ? provider.preparation.phase : undefined
      const usable = preparation !== 'unprepared' && preparation !== 'failed'
      const scope = answerablePending(status ? status.pendingInteraction : undefined)
      const pending = scope.pending
      const [view, setView] = useState(ANSWER_IDLE)
      const session = useRef(undefined)
      const generation = useRef(0)
      const hooks = useRef({})
      const pendingRef = useRef(pending)
      pendingRef.current = pending
      const expanded = view.phase !== 'idle'

      const stopTimers = useCallback((active) => {
        if (active.frame) { cancelAnimationFrame(active.frame); active.frame = 0 }
        if (active.timer !== undefined) { clearTimeout(active.timer); active.timer = undefined }
      }, [])

      const drop = useCallback((active) => {
        active.abort.abort()
        void active.capture.dispose().catch(() => undefined)
        if (session.current === active) session.current = undefined
      }, [])

      const cancel = useCallback(() => {
        generation.current += 1
        const active = session.current
        session.current = undefined
        if (active) { stopTimers(active); drop(active) }
        setView({ ...ANSWER_IDLE })
      }, [drop, stopTimers])

      const finish = useCallback(async () => {
        const active = session.current
        if (!active || active.phase !== 'recording') return
        active.phase = 'transcribing'
        stopTimers(active)
        const run = generation.current
        setView({ phase: 'transcribing', message: '', heard: '' })
        try {
          const audio = await active.capture.stop(active.maxDurationSeconds)
          if (run !== generation.current) return
          const result = await transcribe({
            audioBase64: audioBase64(audio),
            ...(active.providerId === undefined ? {} : { providerId: active.providerId }),
            ...(active.language === undefined || active.language === '' ? {} : { language: active.language }),
          }, active.abort.signal)
          if (run !== generation.current) return
          const failure = failureOfResult(result)
          if (failure !== undefined) {
            setView({ phase: 'failed', message: t('failed', { message: failure }), heard: '' })
            return
          }
          const transcript = textOfResult(result).trim()
          const target = pendingRef.current
          if (target === undefined) {
            setView({ phase: 'failed', message: t('answer.unmatched'), heard: transcript })
            return
          }
          const plan = interpretAnswer(target, transcript)
          if (!plan.ok) {
            setView({ phase: 'failed', message: t(`answer.${plan.reason}`), heard: transcript })
            return
          }
          try {
            if (plan.decision !== undefined) await target.answer(plan.decision)
            else await target.answer({ answers: [plan.answer] })
          } catch (error) {
            setView({ phase: 'failed', message: messageOf(error), heard: transcript })
            return
          }
          setView({
            phase: 'done',
            message: plan.decision === undefined ? t('answer.submitted') : t(plan.decision === 'rejected' ? 'answer.rejected' : 'answer.allowed'),
            heard: transcript,
          })
        } catch (failure) {
          if (run === generation.current) setView({ phase: 'failed', message: failureText(failure, t), heard: '' })
        } finally {
          await active.capture.dispose().catch(() => undefined)
          if (run === generation.current) session.current = undefined
        }
      }, [t, transcribe])

      const pump = useCallback((active) => {
        const tick = (now) => {
          if (session.current !== active || active.phase !== 'recording') return
          const amplitude = active.capture.amplitude()
          if (advanceWatchdog(active, now, amplitude, prefsStore().getSnapshot()) !== 'continue') {
            void hooks.current.finish()
            return
          }
          active.frame = requestAnimationFrame(tick)
        }
        active.frame = requestAnimationFrame(tick)
      }, [])

      const start = useCallback(async () => {
        const target = pendingRef.current
        if (target === undefined || !usable || session.current !== undefined) return
        const run = ++generation.current
        const active = {
          capture: new Capture(preferredMicrophoneId()),
          abort: new AbortController(),
          providerId: catalog !== null && catalog.selection ? catalog.selection.providerId : undefined,
          language: catalog !== null && catalog.selection ? catalog.selection.language : undefined,
          maxDurationSeconds: Number(catalog !== null ? catalog.maxDurationSeconds : 0) || 120,
          phase: 'requesting',
          watchdog: createWatchdog(performance.now()),
          frame: 0,
          lastSampleAt: 0,
          timer: undefined,
        }
        session.current = active
        setView({ phase: 'requesting', message: '', heard: '' })
        try {
          await active.capture.start((failure) => {
            if (run !== generation.current || session.current !== active) return
            stopTimers(active)
            drop(active)
            setView({ phase: 'failed', message: failureText(failure, t), heard: '' })
          })
          if (run !== generation.current || session.current !== active) return
          active.phase = 'recording'
          active.watchdog = createWatchdog(performance.now())
          active.lastSampleAt = 0
          setView({ phase: 'recording', message: '', heard: '' })
          active.timer = setTimeout(() => { void hooks.current.finish() }, Math.max(5, active.maxDurationSeconds) * 1000)
          pump(active)
        } catch (failure) {
          await active.capture.dispose().catch(() => undefined)
          if (run !== generation.current) return
          session.current = undefined
          setView({ phase: 'failed', message: failureText(failure, t), heard: '' })
        }
      }, [catalog, drop, pump, stopTimers, t, usable])

      useLayoutEffect(() => { hooks.current = { finish } })

      // 请求在录音过程中被别处答掉了：立刻停手，不再提交。
      useEffect(() => {
        if (pending !== undefined || session.current === undefined) return
        cancel()
      }, [pending, cancel])

      // 「已提交/失败」的 HUD 过一会自动收起。
      useEffect(() => {
        if (view.phase !== 'done') return
        const timer = setTimeout(() => { setView({ ...ANSWER_IDLE }) }, ANSWER_DONE_MS)
        return () => { clearTimeout(timer) }
      }, [view.phase])

      useEffect(() => () => {
        generation.current += 1
        const active = session.current
        session.current = undefined
        if (active) { stopTimers(active); drop(active) }
      }, [sessionId, drop, stopTimers])

      useEffect(() => {
        if (!expanded) return
        const escaped = (event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            cancel()
          }
        }
        document.addEventListener('keydown', escaped)
        return () => { document.removeEventListener('keydown', escaped) }
      }, [expanded, cancel])

      const interaction = status ? status.pendingInteraction : undefined
      const relevant = interaction !== undefined
        && (interaction.kind === 'question' || interaction.kind === 'plan-review' || interaction.kind === 'approval')
      const disabled = scope.blocked === 'multi' || !pending
      const label = scope.blocked === 'multi' ? t('answer.multi') : !usable ? setupMessage(readiness, preparation, t) : t('answer.title')
      const hud = expanded
        ? (typeof ReactDOM.createPortal === 'function'
          ? ReactDOM.createPortal(answerHud(view, t, { stop: () => { void finish() }, cancel, dismiss: cancel }), document.body)
          : answerHud(view, t, { stop: () => { void finish() }, cancel, dismiss: cancel }))
        : null
      return h(React.Fragment, null,
        h(StyleSheet, null),
        relevant
          ? h('span', { className: 'dvas-anchor' },
            h('button', {
              type: 'button',
              className: 'dvas-trigger dvas-answer-trigger',
              'aria-label': label,
              title: label,
              disabled: !expanded && (disabled || !usable),
              onMouseDown: keepFocus,
              onClick: () => { if (expanded) cancel(); else void start() },
            }, micIcon(), h('span', { className: 'dvas-trigger-label' }, t('answer.title'))))
          : null,
        hud)
    }

    // ── 设置 → 通用 ─────────────────────────────────────────────────────────
    /** Settings row: pause detection, automatic ending, automatic sending. */
    function SettingsRow(props) {
      const translate = props.t
      const preferences = usePrefs()
      const store = prefsStore()
      const styles = {
        block: { borderBottom: '0.5px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.25))' },
        row: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '24px', padding: '16px 0' },
        title: { fontSize: '14px', lineHeight: '20px', color: 'var(--dsw-alias-label-primary, CanvasText)' },
        description: { marginTop: '4px', maxWidth: '520px', fontSize: '12px', lineHeight: '18px', color: 'var(--dsw-alias-label-secondary, GrayText)' },
        control: { display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '8px', flexShrink: 0 },
        group: { display: 'inline-flex', flexWrap: 'wrap', justifyContent: 'flex-end', padding: '2px', borderRadius: '8px', background: 'var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.08))', border: '0.5px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.25))' },
        option: { border: 'none', background: 'transparent', padding: '4px 10px', borderRadius: '6px', fontFamily: 'inherit', fontSize: '12px', lineHeight: '18px', cursor: 'pointer', color: 'var(--dsw-alias-label-secondary, GrayText)', whiteSpace: 'nowrap' },
        optionActive: { background: 'var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.16))', color: 'var(--dsw-alias-label-primary, CanvasText)', fontWeight: 500 },
        link: { marginTop: '10px', border: 'none', background: 'transparent', padding: 0, fontFamily: 'inherit', fontSize: '12px', lineHeight: '18px', color: 'var(--dsw-alias-link, Highlight)', cursor: 'pointer' },
      }
      const toggle = (key, label) => h('button', {
        key,
        type: 'button',
        'aria-pressed': preferences[key] === true,
        style: preferences[key] === true ? { ...styles.option, ...styles.optionActive } : styles.option,
        onClick: () => { store.patch({ [key]: !preferences[key] }) },
      }, label)
      const choices = SILENCE_CHOICES.includes(preferences.silenceMs)
        ? SILENCE_CHOICES
        : [...SILENCE_CHOICES, preferences.silenceMs].sort((left, right) => left - right)
      return h('div', { style: styles.block },
        h('div', { style: styles.row },
          h('div', null,
            h('div', { style: styles.title }, translate('settings.title')),
            h('div', { style: styles.description }, translate('settings.description')),
            h('button', {
              type: 'button',
              style: styles.link,
              onClick: () => { props.openSettings?.() },
            }, translate('settings.openBundle'))),
          h('div', { style: styles.control },
            h('div', { style: styles.group, role: 'radiogroup', 'aria-label': translate('settings.silence') },
              ...choices.map((value) => h('button', {
                key: value,
                type: 'button',
                role: 'radio',
                'aria-checked': preferences.silenceMs === value,
                style: preferences.silenceMs === value ? { ...styles.option, ...styles.optionActive } : styles.option,
                onClick: () => { store.patch({ silenceMs: value }) },
              }, translate('settings.seconds', { seconds: String(value / 1000) })))),
            h('div', { style: styles.group, role: 'group', 'aria-label': translate('settings.autoStop') },
              toggle('autoStop', translate('settings.autoStop')),
              toggle('autoSend', translate('settings.autoSend'))))))
    }

    // ── 插件入口 ────────────────────────────────────────────────────────────
    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'voice-autosend: dictionaries')
      // `remote` 是根服务：只 inject 路径 'remote.speech' 时读 ctx.remote 会被
      // Cordis 的访问守卫拦住（"cannot get property remote without inject"），
      // 所以按语音输入 Bundle 的写法：根服务进 inject，命名空间单独等。
      ctx.inject(['remote.speech', 'slots', 'locale'], (scope) => {
        const readiness = observeReadiness(scope)
        scope.effect(() => readiness.dispose, 'voice-autosend: speech readiness')
        const openSettings = () => {
          try {
            const navigation = scope.get('pluginNavigation')
            if (navigation !== undefined && typeof navigation.openBundle === 'function') {
              navigation.openBundle(VOICE_BUNDLE)
              return true
            }
          } catch (error) {
            console.error('voice-autosend: opening the voice bundle failed', error)
          }
          return false
        }
        const injected = {
          transcribe: async (request, signal) => await scope.remote.speech.transcribe(request, signal),
          openSettings,
          hooks: { speechReadiness: readiness.store },
        }
        scope.slots.inject(ACTIVITY_SLOT, () => scope.slots.register({
          name: ACTIVITY_SLOT,
          priority: ACTIVITY_PRIORITY,
          locale: NS,
          inject: () => injected,
        }, VoiceAutoSend))
        scope.slots.inject(HEADER_SLOT, () => scope.slots.register({
          name: HEADER_SLOT,
          id: 'voice-answer',
          order: 40,
          locale: NS,
          inject: () => ({ transcribe: injected.transcribe, hooks: { speechReadiness: readiness.store } }),
        }, VoiceAnswer))
        scope.slots.inject(SETTINGS_SLOT, () => scope.slots.register({
          name: SETTINGS_SLOT,
          id: 'voice-autosend',
          order: 30,
          locale: NS,
          inject: () => ({ openSettings }),
        }, SettingsRow))
      })
    }

    return {
      inject: ['remote', 'slots', 'locale'],
      apply,
      /** Exposed for `tests/*.test.mjs`; the Host ignores unknown plugin fields. */
      __test: {
        DEFAULT_PREFS,
        SPEECH_THRESHOLD,
        ACTIVITY_PRIORITY,
        MIC_KEY,
        clampPrefs,
        sampleAutoStop,
        advanceWatchdog,
        createWatchdog,
        SAMPLE_MS,
        NO_SPEECH_MS,
        applyTranscript,
        failureOfResult,
        textOfResult,
        encodeWave,
        audioBase64,
        prefsStore,
        preferredMicrophoneId,
        normalizeSpeech,
        matchOptionLabel,
        choiceFor,
        buildQuestionAnswer,
        approvalDecision,
        answerablePending,
        interpretAnswer,
        HEADER_SLOT,
      },
    }
  },
})
