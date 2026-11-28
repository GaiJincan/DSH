/**
 * dsh-native-notify —— 浏览器半边。
 *
 * 目标：窗口不在前台时，用 macOS 原生通知（右上角横幅 + 系统提示音）提醒三类事情：
 *   1. 某个会话的回合跑完了（running: true → false）
 *   2. 需要你确认/审批，或者在等你回答（pendingInteraction 从无到有）
 *   3. 你正在看的会话里，后台任务结束了（job status → completed/failed/killed）
 *
 * 数据全部来自 DSH 已有的客户端服务：
 *   - ctx.uiSession.sessionStatus  — 每个会话的 running / pendingInteraction / completionUnread
 *   - ctx.sessions.list            — 会话标题与 retainedBy.mainView
 *   - ctx.jobs.state               — 会话可见的后台任务列表（需 watchRows 才会有数据）
 *
 * 用 `new Notification()` 而不是 osascript，原因：在 DSH Desktop（Electron）里它由
 * 应用本身投递，横幅显示 DSH 的名字和图标，跟钉钉那种「系统原生」效果一致；
 * osascript 的 display notification 会挂到 Script Editor 名下，图标不对。
 *
 * 只在窗口不在前台时弹——你正看着界面时不打扰。
 */
window.__ModuleLoader__.load({
  id: 'dsh-native-notify',
  factory: (require) => {
    const react = require('react')
    const h = react.createElement

    const APP_TITLE = 'DeepSeek Harness'
    const TAG_PREFIX = 'dsh-native-notify'
    const NS = 'native-notify'
    const MODE_KEY = 'dsh-native-notify:mode'
    const EVENTS_KEY = 'dsh-native-notify:events'
    const MODES = ['always', 'background', 'off']
    /**
     * 提醒内容三档，各自独立开关：
     *   turn    回合跑完（默认开）
     *   pending 等你确认 / 回答（默认开）
     *   job     后台任务完成（默认关——后台任务本来就是异步的，跑完看结果即可）
     */
    const EVENT_DEFAULTS = { turn: true, pending: true, job: false }
    const EVENT_ORDER = ['turn', 'pending', 'job']

    /**
     * 提醒模式，存在 localStorage 里（跟机器/浏览器走，不跨设备同步）：
     *   always     总提醒：不管窗口在不在前台
     *   background 仅后台提醒：只有窗口不在前台时才弹（默认）
     *   off        关闭：什么都不弹
     */
    let mode = readMode()
    let events = readEvents()
    const preferenceListeners = new Set()

    function readMode() {
      try {
        const stored = localStorage.getItem(MODE_KEY)
        return MODES.includes(stored) ? stored : 'background'
      } catch {
        return 'background'
      }
    }

    function setMode(next) {
      if (!MODES.includes(next) || next === mode) return
      mode = next
      try {
        localStorage.setItem(MODE_KEY, next)
      } catch {
        // 存不了就只在本页生效
      }
      for (const listener of preferenceListeners) listener()
    }

    function readEvents() {
      const next = { ...EVENT_DEFAULTS }
      try {
        const raw = localStorage.getItem(EVENTS_KEY)
        if (raw === null) return next
        const parsed = JSON.parse(raw)
        for (const key of EVENT_ORDER) {
          if (typeof parsed?.[key] === 'boolean') next[key] = parsed[key]
        }
      } catch {
        // 坏数据或读不到就回默认值
      }
      return next
    }

    function setEvent(key, enabled) {
      if (!EVENT_ORDER.includes(key) || events[key] === enabled) return
      events = { ...events, [key]: enabled }
      try {
        localStorage.setItem(EVENTS_KEY, JSON.stringify(events))
      } catch {
        // 存不了就只在本页生效
      }
      for (const listener of preferenceListeners) listener()
    }

    function subscribePreference(listener) {
      preferenceListeners.add(listener)
      return () => { preferenceListeners.delete(listener) }
    }

    const settingsZh = {
      'mode.title': '桌面通知',
      'mode.description': '任务跑完、等待确认或后台任务结束时，弹 macOS 原生通知。只控制弹不弹和什么时候弹；系统权限仍在「系统设置 → 通知 → DeepSeek Harness」里管理。',
      'mode.always': '总提醒',
      'mode.background': '仅后台提醒',
      'mode.off': '关闭',
      'event.title': '提醒内容',
      'event.turn': '回合完成',
      'event.pending': '等待确认',
      'event.job': '后台任务',
      'mode.test': '测试通知',
      'status.granted': '通知权限：已允许',
      'status.default': '通知权限：未授权（点「测试通知」触发授权）',
      'status.denied': '通知权限：已被系统拒绝',
      'status.unsupported': '当前环境没有 Notification API',
      'test.sent': '已发送测试通知。看不到请检查「系统设置 → 通知」和专注模式。',
      'test.pending': '已申请通知权限，授权后再点一次「测试通知」。',
      'test.denied': '系统拒绝了通知权限：请在「系统设置 → 通知 → DeepSeek Harness」里允许。',
      'test.unsupported': '当前环境没有 Notification API，无法发送。',
    }
    const settingsEn = {
      'mode.title': 'Desktop notifications',
      'mode.description': 'Native macOS notifications when a turn finishes, DSH waits for your confirmation, or a background job completes. This only controls whether and when they appear; system permission lives in System Settings → Notifications → DeepSeek Harness.',
      'mode.always': 'Always',
      'mode.background': 'Background only',
      'mode.off': 'Off',
      'event.title': 'Notify about',
      'event.turn': 'Turn completed',
      'event.pending': 'Needs attention',
      'event.job': 'Background jobs',
      'mode.test': 'Test notification',
      'status.granted': 'Notification permission: allowed',
      'status.default': 'Notification permission: not granted (click Test notification)',
      'status.denied': 'Notification permission: denied by the system',
      'status.unsupported': 'No Notification API in this environment',
      'test.sent': 'Test notification sent. If nothing appears, check System Settings → Notifications and Focus.',
      'test.pending': 'Permission requested; click Test notification again after allowing it.',
      'test.denied': 'The system denied notifications: allow them in System Settings → Notifications → DeepSeek Harness.',
      'test.unsupported': 'No Notification API here, so nothing can be sent.',
    }

    /** 一个进程只提示一次「权限被拒 / 不支持」，别刷屏。 */
    let warnedUnsupported = false
    let warnedDenied = false
    let requestedPermission = false

    const zh = /^zh\b/i.test(navigator.language || '')
      || /^zh/i.test(document.documentElement.getAttribute('lang') || '')
    const text = zh
      ? {
          turnDone: '回合已完成',
          approval: (tool) => (tool ? `需要你确认：${tool}` : '需要你确认'),
          question: '在等你回答问题',
          jobTitle: (title) => `${title} · 后台任务`,
          jobDone: '已完成',
          jobFailed: '失败',
          jobStopped: '已停止',
          testBody: '这是一条测试通知——能看到它，说明通知通道正常。',
        }
      : {
          turnDone: 'Turn completed',
          approval: (tool) => (tool ? `Needs your approval: ${tool}` : 'Needs your approval'),
          question: 'Waiting for your answer',
          jobTitle: (title) => `${title} · Background job`,
          jobDone: 'completed',
          jobFailed: 'failed',
          jobStopped: 'stopped',
          testBody: 'Test notification — if you see this, delivery works.',
        }

    /** 设置行样式：对齐「设置 → 通用」中 DSH 自带行的间距与令牌。 */
    const rowStyles = {
      block: {
        borderBottom: '0.5px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.25))',
      },
      row: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '24px',
        padding: '16px 0',
      },
      rowSecondary: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '24px',
        padding: '0 0 16px',
      },
      secondaryLabel: {
        fontSize: '12px',
        lineHeight: '18px',
        color: 'var(--dsw-alias-label-secondary, GrayText)',
      },
      title: {
        fontSize: '14px',
        lineHeight: '20px',
        color: 'var(--dsw-alias-label-primary, CanvasText)',
      },
      description: {
        marginTop: '4px',
        fontSize: '12px',
        lineHeight: '18px',
        color: 'var(--dsw-alias-label-secondary, GrayText)',
        maxWidth: '520px',
      },
      group: {
        display: 'inline-flex',
        flexShrink: 0,
        padding: '2px',
        borderRadius: '8px',
        background: 'var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.08))',
        border: '0.5px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.25))',
      },
      option: {
        border: 'none',
        background: 'transparent',
        padding: '4px 10px',
        borderRadius: '6px',
        fontFamily: 'inherit',
        fontSize: '12px',
        lineHeight: '18px',
        cursor: 'pointer',
        color: 'var(--dsw-alias-label-secondary, GrayText)',
        whiteSpace: 'nowrap',
      },
      optionActive: {
        background: 'var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.16))',
        color: 'var(--dsw-alias-label-primary, CanvasText)',
        fontWeight: 500,
      },
      testRow: {
        display: 'flex',
        alignItems: 'baseline',
        flexWrap: 'wrap',
        gap: '10px',
        marginTop: '6px',
      },
      testButton: {
        padding: 0,
        border: 'none',
        background: 'transparent',
        fontFamily: 'inherit',
        fontSize: '12px',
        lineHeight: '18px',
        color: 'var(--dsw-alias-label-secondary, GrayText)',
        textDecoration: 'underline',
        cursor: 'pointer',
      },
      status: {
        fontSize: '12px',
        lineHeight: '18px',
        color: 'var(--dsw-alias-label-secondary, GrayText)',
      },
      statusError: {
        color: 'var(--dsw-alias-state-error-primary, #d9463f)',
      },
    }

    /** 窗口是否真的在前台：可见 + 有焦点（切到别的 App、最小化、别的 Space 都算不在）。 */
    function isForeground() {
      try {
        return document.visibilityState === 'visible' && document.hasFocus()
      } catch {
        return true
      }
    }

    function notificationSupported() {
      return typeof Notification !== 'undefined'
    }

    /**
     * 保证有权限。Electron 的宿主会给非 media 权限直接放行；
     * 普通浏览器里这里会弹一次授权请求（首次可能因为没有用户手势而被忽略，
     * 下一次真实事件会再试一次）。
     */
    function ensurePermission() {
      if (!notificationSupported()) return
      try {
        if (Notification.permission !== 'default' || requestedPermission) return
        requestedPermission = true
        void Notification.requestPermission().catch(() => {})
      } catch {
        // 忽略：没权限就只是不弹通知，不影响其他功能
      }
    }

    function truncate(value, max) {
      const s = String(value ?? '').trim()
      if (s.length <= max) return s
      return `${s.slice(0, max - 1)}…`
    }

    /**
     * 弹一条原生通知。
     * @param {'turn'|'pending'|'job'} kind 事件类型，对应设置里的内容开关
     * @param {string} title 第一行（会话名）
     * @param {string} body  第二行（发生了什么）
     * @param {string} tag   同类事件去重键：同 tag 的新通知替换旧横幅，不叠一摞
     */
    function deliver(title, body, tag) {
      if (!notificationSupported()) {
        if (!warnedUnsupported) {
          warnedUnsupported = true
          console.warn('[native-notify] 当前环境没有 Notification API，无法弹原生通知')
        }
        return
      }
      try {
        if (Notification.permission === 'denied') {
          if (!warnedDenied) {
            warnedDenied = true
            console.warn('[native-notify] 通知权限被拒绝，请在系统设置 → 通知里允许 DeepSeek Harness')
          }
          return
        }
        if (Notification.permission !== 'granted') {
          ensurePermission()
          return
        }
        const notification = new Notification(truncate(title, 80) || APP_TITLE, {
          body: truncate(body, 140),
          tag,
          silent: false,
        })
        notification.onclick = () => {
          try {
            window.focus()
            notification.close()
          } catch {
            // 忽略
          }
        }
      } catch (error) {
        console.warn('[native-notify] 弹通知失败', error)
      }
    }

    /** 当前通知权限：granted / denied / default / unsupported。 */
    function permissionState() {
      if (!notificationSupported()) return 'unsupported'
      try {
        return Notification.permission
      } catch {
        return 'unsupported'
      }
    }

    /**
     * 设置里的「测试通知」：故意不看档位、不看焦点，只验证投递链路。
     * 返回值是给设置行显示的状态 key，让「点了没反应」不再靠猜。
     */
    function preview() {
      const state = permissionState()
      if (state === 'unsupported') return 'unsupported'
      if (state === 'denied') return 'denied'
      if (state === 'granted') {
        deliver(APP_TITLE, text.testBody, `${TAG_PREFIX}:test`)
        return 'sent'
      }
      try {
        void Notification.requestPermission()
          .then((next) => {
            if (next === 'granted') deliver(APP_TITLE, text.testBody, `${TAG_PREFIX}:test`)
          })
          .catch(() => {})
      } catch {
        return 'unsupported'
      }
      return 'pending'
    }

    function notify(kind, title, body, tag) {
      if (mode === 'off') return
      if (events[kind] !== true) return
      if (mode === 'background' && isForeground()) return
      deliver(title, body, tag)
    }

    function apply(ctx) {
      const sessions = ctx.sessions

      const titleOf = (sessionId) => {
        try {
          const row = sessions.list.getSnapshot().byId[sessionId]
          return row?.displayTitle || row?.title || APP_TITLE
        } catch {
          return APP_TITLE
        }
      }

      /**
       * 只有 Host 真实会话列表（`ids`）里的会话才提醒。
       *
       * 子智能体（subagent）不在 `ids` 里，只在 `byId` 里有行且 `origin: 'subagent'`：
       * 它们跑完是主会话内部的步骤，不是用户眼里「一个任务结束了」，所以不弹。
       * 这里两道过滤都留着——`ids` 是正式口径，`origin` 是防御性兜底，
       * 万一将来某个版本把子智能体行也塞进 `ids`，仍然不会吵到用户。
       */
      const notifiableSessions = () => {
        const notifiable = new Set()
        try {
          const snapshot = sessions.list.getSnapshot()
          for (const id of snapshot.ids ?? []) {
            if (snapshot.byId?.[id]?.origin === 'subagent') continue
            notifiable.add(id)
          }
        } catch {
          // 读不到列表时宁可少弹
        }
        return notifiable
      }

      // 启动时就试着拿权限，避免第一条真实通知因为「正在请求」而被吞掉。
      ensurePermission()

      // ── 0. 设置 → 通用 → 桌面通知：提醒时机 + 提醒内容 ────────────────
      ctx.effect(() => ctx.locale.register(NS, { zh: settingsZh, en: settingsEn }), 'native-notify: dictionaries')
      const t = ctx.locale.bind(NS)

      // 另一个窗口改了设置（localStorage 的 storage 事件）时，本窗口同步。
      const onStorage = (event) => {
        if (event?.key !== MODE_KEY && event?.key !== EVENTS_KEY) return
        if (event.key === MODE_KEY) mode = readMode()
        else events = readEvents()
        for (const listener of preferenceListeners) listener()
      }
      try {
        window.addEventListener('storage', onStorage)
      } catch {
        // 忽略
      }
      ctx.effect(() => () => {
        try {
          window.removeEventListener('storage', onStorage)
        } catch {
          // 忽略
        }
      }, 'native-notify: storage sync')

      function NotificationModeRow(props) {
        const translate = props?.t || t
        const [feedback, setFeedback] = react.useState(null)
        const permission = permissionState()
        const snapshot = react.useSyncExternalStore(
          subscribePreference,
          () => `${mode}|${events.turn}|${events.pending}|${events.job}`,
          () => `${mode}|${events.turn}|${events.pending}|${events.job}`,
        )
        const current = snapshot.slice(0, snapshot.indexOf('|'))
        const modeOptions = [
          ['always', translate('mode.always')],
          ['background', translate('mode.background')],
          ['off', translate('mode.off')],
        ]
        const eventOptions = [
          ['turn', translate('event.turn')],
          ['pending', translate('event.pending')],
          ['job', translate('event.job')],
        ]
        return h(
          'div',
          { style: rowStyles.block },
          h(
            'div',
            { style: rowStyles.row },
            h(
              'div',
              null,
              h('div', { style: rowStyles.title }, translate('mode.title')),
              h('div', { style: rowStyles.description }, translate('mode.description')),
              h(
                'div',
                { style: rowStyles.testRow },
                h(
                  'button',
                  { type: 'button', style: rowStyles.testButton, onClick: () => setFeedback(preview()) },
                  translate('mode.test'),
                ),
                h(
                  'span',
                  {
                    style: permission === 'denied' || feedback === 'denied' || feedback === 'unsupported'
                      ? { ...rowStyles.status, ...rowStyles.statusError }
                      : rowStyles.status,
                  },
                  feedback === null
                    ? translate(`status.${permission}`)
                    : translate(`test.${feedback}`),
                ),
              ),
            ),
            h(
              'div',
              { role: 'radiogroup', 'aria-label': translate('mode.title'), style: rowStyles.group },
              ...modeOptions.map(([value, label]) => h(
                'button',
                {
                  key: value,
                  type: 'button',
                  role: 'radio',
                  'aria-checked': current === value,
                  style: current === value
                    ? { ...rowStyles.option, ...rowStyles.optionActive }
                    : rowStyles.option,
                  onClick: () => setMode(value),
                },
                label,
              )),
            ),
          ),
          h(
            'div',
            { style: rowStyles.rowSecondary },
            h('div', { style: rowStyles.secondaryLabel }, translate('event.title')),
            h(
              'div',
              { role: 'group', 'aria-label': translate('event.title'), style: rowStyles.group },
              ...eventOptions.map(([key, label]) => {
                const active = events[key] === true
                return h(
                  'button',
                  {
                    key,
                    type: 'button',
                    'aria-pressed': active,
                    style: active
                      ? { ...rowStyles.option, ...rowStyles.optionActive }
                      : rowStyles.option,
                    onClick: () => setEvent(key, !active),
                  },
                  label,
                )
              }),
            ),
          ),
        )
      }

      ctx.slots.inject('settings.general.item', () => ctx.slots.register({
        name: 'settings.general.item',
        id: 'native-notify',
        order: 20,
        locale: NS,
      }, NotificationModeRow))

      // ── 1. 回合结束 / 等待确认 ────────────────────────────────────────
      const statusSource = ctx.uiSession.sessionStatus
      const snapshotOf = (map) => {
        const out = new Map()
        for (const [id, status] of map) {
          out.set(id, {
            running: status?.running === true,
            pending: status?.pendingInteraction !== undefined
              ? status.pendingInteraction
              : undefined,
          })
        }
        return out
      }

      let previous = snapshotOf(statusSource.getSnapshot())

      const stopStatus = statusSource.subscribe(() => {
        const next = statusSource.getSnapshot()
        const notifiable = notifiableSessions()
        for (const [sessionId, current] of next) {
          const before = previous.get(sessionId)
          if (before === undefined) continue

          // 1a. 新出现的待确认/待回答：优先于「回合完成」，避免同一刻弹两条。
          if (!before.pending && current.pendingInteraction !== undefined) {
            const pending = current.pendingInteraction
            const isApproval = pending?.kind === 'approval' || typeof pending?.toolName === 'string'
            const tool = isApproval ? String(pending?.toolName ?? '').trim() : ''
            const reason = pending?.displayReason
            const localizedReason = reason
              ? (zh ? reason.zh : reason.en) || reason.en || ''
              : ''
            const detail = localizedReason || pending?.reason || ''
            const body = isApproval
              ? text.approval(tool || truncate(detail, 40))
              : text.question
            notify('pending', titleOf(sessionId), body, `${TAG_PREFIX}:pending:${sessionId}`)
            continue
          }

          // 1b. running 从 true 落到 false：这一轮结束了。
          //     仍挂着待确认时不发完成通知（那是同一件事的另一种表现）。
          //     子智能体的回合结束不算任务完成，不提醒。
          if (before.running && !current.running && current.pendingInteraction === undefined) {
            if (!notifiable.has(sessionId)) continue
            notify('turn', titleOf(sessionId), text.turnDone, `${TAG_PREFIX}:turn:${sessionId}`)
          }
        }
        previous = snapshotOf(next)
      })

      ctx.effect(() => stopStatus, 'native-notify: session status')

      // ── 2. 后台任务完成 ──────────────────────────────────────────────
      // 只盯「主视图正在看」的会话，避免为历史会话各开一条 job 流。
      ctx.inject(['jobs'], (scope) => {
        const jobs = scope.jobs
        const watched = new Map()
        const jobStatus = new Map() // `${sessionId}\0${jobId}` -> status
        const jobLabel = new Map()

        const syncWatched = () => {
          let byId = {}
          try {
            byId = sessions.list.getSnapshot().byId
          } catch {
            byId = {}
          }
          const wanted = new Set()
          for (const id of Object.keys(byId)) {
            const retained = byId[id]?.retainedBy
            if (retained && (retained.mainView ?? 0) > 0) wanted.add(id)
          }
          for (const [id, stop] of watched) {
            if (!wanted.has(id)) {
              try {
                stop()
              } catch {
                // 忽略
              }
              watched.delete(id)
            }
          }
          for (const id of wanted) {
            if (watched.has(id)) continue
            try {
              watched.set(id, jobs.watchRows(id))
            } catch {
              // 忽略：单条流失败不该影响其他会话
            }
          }
        }

        const stopList = sessions.list.subscribe(syncWatched)
        scope.effect(() => () => {
          stopList()
          for (const stop of watched.values()) {
            try {
              stop()
            } catch {
              // 忽略
            }
          }
          watched.clear()
        }, 'native-notify: watched job rosters')
        syncWatched()

        const stopJobs = jobs.state.subscribe(() => {
          let rows = {}
          try {
            rows = jobs.state.getSnapshot().rows
          } catch {
            return
          }
          const notifiable = notifiableSessions()
          for (const sessionId of Object.keys(rows)) {
            if (!notifiable.has(sessionId)) continue
            for (const job of rows[sessionId] ?? []) {
              if (!job || !job.id) continue
              const key = `${sessionId}\u0000${job.id}`
              const status = String(job.status || '')
              const before = jobStatus.get(key)
              jobStatus.set(key, status)
              if (job.label) jobLabel.set(key, job.label)
              if (before === undefined) continue
              if (before !== 'running' && before !== 'stopping') continue
              if (status !== 'completed' && status !== 'failed' && status !== 'killed') continue
              const suffix = status === 'completed'
                ? text.jobDone
                : status === 'failed' ? text.jobFailed : text.jobStopped
              const label = jobLabel.get(key) || job.id
              notify(
                'job',
                text.jobTitle(titleOf(sessionId)),
                `${truncate(label, 80)} · ${suffix}`,
                `${TAG_PREFIX}:job:${job.id}`,
              )
            }
          }
        })

        scope.effect(() => stopJobs, 'native-notify: job roster')
      })
    }

    return {
      inject: ['sessions', 'uiSession', 'slots', 'locale'],
      apply,
    }
  },
})
