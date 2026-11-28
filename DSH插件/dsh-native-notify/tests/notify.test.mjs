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

/** 在 Node 里跑浏览器半边：伪造 window / document / navigator / Notification / react。 */
function loadClient({ focused = false, language = 'zh-CN', storage = makeStorage() } = {}) {
  const shown = []
  const storageListeners = new Set()
  class FakeNotification {
    static permission = 'granted'
    static requestPermission() { return Promise.resolve('granted') }
    constructor(title, options) {
      this.title = title
      this.options = options
      shown.push(this)
    }
    close() { this.closed = true }
  }
  const document = {
    visibilityState: 'visible',
    hasFocus: () => focused,
    documentElement: { getAttribute: () => '' },
  }
  const window = {
    focus() { window.focused = true },
    addEventListener(type, listener) { if (type === 'storage') storageListeners.add(listener) },
    removeEventListener(type, listener) { if (type === 'storage') storageListeners.delete(listener) },
    __ModuleLoader__: { load: ({ factory }) => { module = factory(fakeRequire) } },
  }
  const fakeRequire = (name) => {
    if (name === 'react') {
      return {
        createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
        useSyncExternalStore: (_subscribe, get) => get(),
        useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
      }
    }
    throw new Error(`unexpected require: ${name}`)
  }
  const emitStorage = (key) => {
    for (const listener of storageListeners) listener({ key })
  }
  let module
  globalThis.Notification = FakeNotification
  globalThis.localStorage = storage
  const run = new Function('window', 'document', 'navigator', 'console', 'localStorage', source)
  run(window, document, { language }, console, storage)
  return { module, shown, document, window, storage, emitStorage }
}

/** 一套最小的客户端上下文：会话列表、会话状态源、任务服务、设置 slot。 */
function makeContext({ title = '测试会话', withJobs = true, byId, ids } = {}) {
  const row = { displayTitle: title, retainedBy: { mainView: 1 } }
  const rows = byId ?? { s1: row }
  const list = {
    snapshot: { byId: rows, ids: ids ?? Object.keys(rows), phase: 'ready' },
    listeners: new Set(),
    getSnapshot() { return this.snapshot },
    subscribe(listener) {
      this.listeners.add(listener)
      return () => this.listeners.delete(listener)
    },
  }

  const statusListeners = new Set()
  const status = {
    snapshot: new Map(),
    getSnapshot() { return this.snapshot },
    subscribe(listener) {
      statusListeners.add(listener)
      return () => statusListeners.delete(listener)
    },
    set(next) {
      this.snapshot = next
      for (const listener of statusListeners) listener()
    },
  }

  const jobListeners = new Set()
  const jobsState = {
    snapshot: { rows: {}, observed: {} },
    getSnapshot() { return this.snapshot },
    subscribe(listener) {
      jobListeners.add(listener)
      return () => jobListeners.delete(listener)
    },
    set(next) {
      this.snapshot = next
      for (const listener of jobListeners) listener()
    },
  }
  const jobsService = {
    state: jobsState,
    watchRows() { return () => {} },
  }

  const slots = {
    registrations: [],
    inject(_name, callback) { callback() },
    register(options, component) {
      slots.registrations.push({ options, component })
      return () => {}
    },
  }
  const locale = {
    namespaces: [],
    register(namespace, dictionaries) { locale.namespaces.push({ namespace, dictionaries }) },
    bind() { return (key) => key },
  }

  const ctx = {
    sessions: { list },
    uiSession: { sessionStatus: status },
    slots,
    locale,
    effect(fn) { fn() },
    inject(names, callback) {
      if (withJobs && names.includes('jobs')) callback({ jobs: jobsService, effect(fn) { fn() } })
    },
  }
  return { ctx, status, jobsState, list, slots, locale }
}

/** 测试通知的文案（中文环境）。 */
function textBodyForTest() {
  return '这是一条测试通知——能看到它，说明通知通道正常。'
}

/** 把一条 running 状态推进到 false，触发「回合结束」。 */
function finishTurn(status) {
  status.set(new Map([['s1', { running: true, pendingInteraction: undefined }]]))
  status.set(new Map([['s1', { running: false, pendingInteraction: undefined }]]))
}

test('默认（仅后台）：窗口不在前台时，回合结束会弹原生通知', () => {
  const { module, shown } = loadClient({ focused: false })
  const { ctx, status } = makeContext()
  module.apply(ctx)

  finishTurn(status)

  assert.equal(shown.length, 1)
  assert.equal(shown[0].title, '测试会话')
  assert.equal(shown[0].options.body, '回合已完成')
  assert.equal(shown[0].options.silent, false)
})

test('默认（仅后台）：窗口在前台时不打扰', () => {
  const { module, shown } = loadClient({ focused: true })
  const { ctx, status } = makeContext()
  module.apply(ctx)

  finishTurn(status)

  assert.equal(shown.length, 0)
})

test('总提醒：窗口在前台也弹', () => {
  const { module, shown } = loadClient({ focused: true, storage: makeStorage({ 'dsh-native-notify:mode': 'always' }) })
  const { ctx, status } = makeContext()
  module.apply(ctx)

  finishTurn(status)

  assert.equal(shown.length, 1)
})

test('关闭：窗口不在前台也不弹', () => {
  const { module, shown } = loadClient({ focused: false, storage: makeStorage({ 'dsh-native-notify:mode': 'off' }) })
  const { ctx, status } = makeContext()
  module.apply(ctx)

  finishTurn(status)

  assert.equal(shown.length, 0)
})

test('出现在途审批时弹「需要你确认」，并且不再补一条「回合完成」', () => {
  const { module, shown } = loadClient({ focused: false })
  const { ctx, status } = makeContext()
  module.apply(ctx)

  status.set(new Map([['s1', { running: true, pendingInteraction: undefined }]]))
  const pending = { kind: 'approval', toolName: 'bash' }
  status.set(new Map([['s1', { running: false, pendingInteraction: pending }]]))

  assert.equal(shown.length, 1)
  assert.equal(shown[0].options.body, '需要你确认：bash')
})

test('问题卡片按「在等你回答问题」提醒', () => {
  const { module, shown } = loadClient({ focused: false })
  const { ctx, status } = makeContext()
  module.apply(ctx)

  status.set(new Map([['s1', { running: true, pendingInteraction: undefined }]]))
  status.set(new Map([['s1', { running: true, pendingInteraction: { kind: 'question' } }]]))

  assert.equal(shown.length, 1)
  assert.equal(shown[0].options.body, '在等你回答问题')
})

test('后台任务默认不提醒', () => {
  const { module, shown } = loadClient({ focused: false })
  const { ctx, jobsState } = makeContext()
  module.apply(ctx)

  const job = (status) => ({ id: 'bash-1', kind: 'bash', label: 'npm test', status, startedAt: 1 })
  jobsState.set({ rows: { s1: [job('running')] }, observed: {} })
  jobsState.set({ rows: { s1: [job('completed')] }, observed: {} })

  assert.equal(shown.length, 0)
})

test('在设置里打开「后台任务」后才提醒，且只提一次', () => {
  const { module, shown } = loadClient({
    focused: false,
    storage: makeStorage({ 'dsh-native-notify:events': JSON.stringify({ turn: true, pending: true, job: true }) }),
  })
  const { ctx, jobsState } = makeContext()
  module.apply(ctx)

  const job = (status) => ({ id: 'bash-1', kind: 'bash', label: 'npm test', status, startedAt: 1 })
  jobsState.set({ rows: { s1: [job('running')] }, observed: {} })
  jobsState.set({ rows: { s1: [job('completed')] }, observed: {} })
  jobsState.set({ rows: { s1: [job('completed')] }, observed: {} })

  assert.equal(shown.length, 1)
  assert.equal(shown[0].title, '测试会话 · 后台任务')
  assert.match(shown[0].options.body, /npm test · 已完成/)
})

test('子智能体会话跑完不弹通知', () => {
  const { module, shown } = loadClient({ focused: false })
  const { ctx, status } = makeContext({
    byId: {
      s1: { displayTitle: '主会话', retainedBy: { mainView: 1 } },
      'sub-1': { displayTitle: '子智能体', origin: 'subagent', retainedBy: {} },
    },
    ids: ['s1'],
  })
  module.apply(ctx)

  status.set(new Map([['sub-1', { running: true, pendingInteraction: undefined }]]))
  status.set(new Map([['sub-1', { running: false, pendingInteraction: undefined }]]))

  assert.equal(shown.length, 0)
})

test('子智能体行即使混进 ids 也不弹完成通知', () => {
  const { module, shown } = loadClient({ focused: false })
  const { ctx, status } = makeContext({
    byId: {
      s1: { displayTitle: '主会话', retainedBy: { mainView: 1 } },
      'sub-1': { displayTitle: '子智能体', origin: 'subagent', retainedBy: {} },
    },
    ids: ['s1', 'sub-1'],
  })
  module.apply(ctx)

  status.set(new Map([['sub-1', { running: true, pendingInteraction: undefined }]]))
  status.set(new Map([['sub-1', { running: false, pendingInteraction: undefined }]]))

  assert.equal(shown.length, 0)
})

test('主会话和子智能体同时跑完时，只提醒主会话', () => {
  const { module, shown } = loadClient({ focused: false })
  const { ctx, status } = makeContext({
    byId: {
      s1: { displayTitle: '主会话', retainedBy: { mainView: 1 } },
      'sub-1': { displayTitle: '子智能体', origin: 'subagent', retainedBy: {} },
    },
    ids: ['s1'],
  })
  module.apply(ctx)

  status.set(new Map([
    ['s1', { running: true, pendingInteraction: undefined }],
    ['sub-1', { running: true, pendingInteraction: undefined }],
  ]))
  status.set(new Map([
    ['s1', { running: false, pendingInteraction: undefined }],
    ['sub-1', { running: false, pendingInteraction: undefined }],
  ]))

  assert.equal(shown.length, 1)
  assert.equal(shown[0].title, '主会话')
})

test('子智能体需要你确认时仍会提醒（那不是「任务完成」）', () => {
  const { module, shown } = loadClient({ focused: false })
  const { ctx, status } = makeContext({
    byId: {
      s1: { displayTitle: '主会话', retainedBy: { mainView: 1 } },
      'sub-1': { displayTitle: '子智能体', origin: 'subagent', retainedBy: {} },
    },
    ids: ['s1'],
  })
  module.apply(ctx)

  status.set(new Map([['sub-1', { running: true, pendingInteraction: undefined }]]))
  status.set(new Map([['sub-1', { running: false, pendingInteraction: { kind: 'approval', toolName: 'bash' } }]]))

  assert.equal(shown.length, 1)
  assert.equal(shown[0].title, '子智能体')
  assert.equal(shown[0].options.body, '需要你确认：bash')
})

test('子智能体会话里的后台任务结束不提醒', () => {
  const { module, shown } = loadClient({ focused: false })
  const { ctx, jobsState } = makeContext({
    byId: {
      s1: { displayTitle: '主会话', retainedBy: { mainView: 1 } },
      'sub-1': { displayTitle: '子智能体', origin: 'subagent', retainedBy: { mainView: 1 } },
    },
    ids: ['s1'],
  })
  module.apply(ctx)

  const job = (status) => ({ id: 'bash-9', kind: 'bash', label: 'sub task', status, startedAt: 1 })
  jobsState.set({ rows: { 'sub-1': [job('running')] }, observed: {} })
  jobsState.set({ rows: { 'sub-1': [job('completed')] }, observed: {} })

  assert.equal(shown.length, 0)
})

test('首次看到就已经结束的任务不补通知', () => {
  const { module, shown } = loadClient({ focused: false })
  const { ctx, jobsState } = makeContext()
  module.apply(ctx)

  jobsState.set({ rows: { s1: [{ id: 'bash-2', label: 'old', status: 'completed', startedAt: 1 }] }, observed: {} })
  assert.equal(shown.length, 0)
})

test('通知权限被拒绝时不弹，也不抛异常', () => {
  const { module, shown } = loadClient({ focused: false })
  globalThis.Notification.permission = 'denied'
  const { ctx, status } = makeContext()
  module.apply(ctx)

  finishTurn(status)

  assert.equal(shown.length, 0)
  globalThis.Notification.permission = 'granted'
})

test('注册「设置 → 通用」里的三档开关，并默认选中「仅后台提醒」', () => {
  const { module, storage } = loadClient({ focused: false })
  const { ctx } = makeContext()
  module.apply(ctx)

  const entry = ctx.slots.registrations.find(item => item.options.name === 'settings.general.item')
  assert.ok(entry, '应注册 settings.general.item')
  assert.equal(entry.options.id, 'native-notify')
  assert.equal(entry.options.locale, 'native-notify')

  const tree = entry.component({ t: (key) => key })
  const modeButtons = tree.children[0].children[1].children
  assert.equal(modeButtons.length, 3)
  assert.deepEqual(modeButtons.map(button => button.children[0]), ['mode.always', 'mode.background', 'mode.off'])
  assert.equal(modeButtons[1].props['aria-checked'], true)

  const eventButtons = tree.children[1].children[1].children
  assert.deepEqual(eventButtons.map(button => button.children[0]), ['event.turn', 'event.pending', 'event.job'])
  assert.deepEqual(eventButtons.map(button => button.props['aria-pressed']), [true, true, false])
  assert.equal(storage.snapshot()['dsh-native-notify:mode'], undefined)
  assert.equal(storage.snapshot()['dsh-native-notify:events'], undefined)
})

test('点设置里的「关闭」后立刻生效并持久化', () => {
  const { module, shown, storage } = loadClient({ focused: false })
  const { ctx, status } = makeContext()
  module.apply(ctx)

  const entry = ctx.slots.registrations.find(item => item.options.name === 'settings.general.item')
  const tree = entry.component({ t: (key) => key })
  const offButton = tree.children[0].children[1].children.find(button => button.children[0] === 'mode.off')
  offButton.props.onClick()

  assert.equal(storage.snapshot()['dsh-native-notify:mode'], 'off')
  finishTurn(status)
  assert.equal(shown.length, 0)
})

test('在设置里关掉「回合完成」后，回合结束不再提醒', () => {
  const { module, shown, storage } = loadClient({ focused: false })
  const { ctx, status } = makeContext()
  module.apply(ctx)

  const entry = ctx.slots.registrations.find(item => item.options.name === 'settings.general.item')
  const tree = entry.component({ t: (key) => key })
  const turnButton = tree.children[1].children[1].children.find(button => button.children[0] === 'event.turn')
  turnButton.props.onClick()

  assert.equal(JSON.parse(storage.snapshot()['dsh-native-notify:events']).turn, false)
  finishTurn(status)
  assert.equal(shown.length, 0)
})

test('在设置里打开「后台任务」后，任务结束会提醒', () => {
  const { module, shown } = loadClient({ focused: false })
  const { ctx, jobsState } = makeContext()
  module.apply(ctx)

  const entry = ctx.slots.registrations.find(item => item.options.name === 'settings.general.item')
  const jobButton = entry.component({ t: (key) => key }).children[1].children[1].children
    .find(button => button.children[0] === 'event.job')
  jobButton.props.onClick()

  const job = (status) => ({ id: 'bash-3', kind: 'bash', label: 'build', status, startedAt: 1 })
  jobsState.set({ rows: { s1: [job('running')] }, observed: {} })
  jobsState.set({ rows: { s1: [job('completed')] }, observed: {} })

  assert.equal(shown.length, 1)
  assert.match(shown[0].options.body, /build · 已完成/)
})

test('另一个窗口切换模式时，storage 事件会同步过来', () => {
  const storage = makeStorage()
  const { module, shown, emitStorage } = loadClient({ focused: false, storage })
  const { ctx, status } = makeContext()
  module.apply(ctx)

  storage.setItem('dsh-native-notify:mode', 'off')
  emitStorage('dsh-native-notify:mode')

  finishTurn(status)
  assert.equal(shown.length, 0)
})


test('另一个窗口改「提醒内容」时，storage 事件也会同步', () => {
  const storage = makeStorage()
  const { module, shown, emitStorage } = loadClient({ focused: false, storage })
  const { ctx, status } = makeContext()
  module.apply(ctx)

  storage.setItem('dsh-native-notify:events', JSON.stringify({ turn: false, pending: true, job: true }))
  emitStorage('dsh-native-notify:events')

  finishTurn(status)
  assert.equal(shown.length, 0)
})


test('设置里的「测试通知」不受档位和焦点限制，点一下就能验证投递', () => {
  const { module, shown } = loadClient({ focused: true })
  const { ctx } = makeContext()
  module.apply(ctx)

  const entry = ctx.slots.registrations.find(item => item.options.name === 'settings.general.item')
  const tree = entry.component({ t: (key) => key })
  const testRow = tree.children[0].children[0].children[2]
  const testButton = testRow.children[0]
  assert.equal(testButton.children[0], 'mode.test')
  assert.equal(testRow.children[1].children[0], 'status.granted')
  testButton.props.onClick()

  assert.equal(shown.length, 1)
  assert.equal(shown[0].title, 'DeepSeek Harness')
  assert.equal(shown[0].options.body, textBodyForTest())
})

test('「测试通知」在没有权限时也只静默失败', () => {
  const { module, shown } = loadClient({ focused: true })
  globalThis.Notification.permission = 'denied'
  const { ctx } = makeContext()
  module.apply(ctx)

  const entry = ctx.slots.registrations.find(item => item.options.name === 'settings.general.item')
  const tree = entry.component({ t: (key) => key })
  const testRow = tree.children[0].children[0].children[2]
  assert.equal(testRow.children[1].children[0], 'status.denied')
  testRow.children[0].props.onClick()
  assert.equal(shown.length, 0)
  globalThis.Notification.permission = 'granted'
})
