/**
 * 删除流程的集成测试：用假 ctx 把 apply() 跑起来，捕获注册的路由，
 * 然后真的发一个 POST /delete，验证文件被清掉、索引被摘干净、事件被广播。
 *
 * 这一层测的是「宿主侧端到端」，比单测更接近真实调用路径。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const sandbox = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-session-delete-e2e-'))
process.env.DSH_HOME = sandbox

const plugin = await import('../lib/index.js')

const SESSIONS_ROOT = path.join(sandbox, 'sessions')
const PROJCACHE_ROOT = path.join(sandbox, 'storages', 'session_projcache', 'sessions')
const WORKSPACE_FILE = path.join(sandbox, 'storages', 'workspace.json')
const TRASH_ROOT = path.join(sandbox, 'session-delete-trash')

const SESSION = 'session-11111111-2222-3333-4444-555555555555'
const PROJECT = '--Users-jincan-project--'

test.after(async () => {
  await fsp.rm(sandbox, { recursive: true, force: true })
})

/** 造一条会话的完整磁盘痕迹 + 工作区索引。 */
async function seed() {
  const dir = path.join(SESSIONS_ROOT, PROJECT, SESSION)
  await fsp.mkdir(dir, { recursive: true })
  await fsp.writeFile(path.join(dir, 'session.v4.jsonl.zstd'), Buffer.alloc(512, 1))
  await fsp.writeFile(path.join(dir, 'session.lock'), '')
  await fsp.mkdir(PROJCACHE_ROOT, { recursive: true })
  await fsp.writeFile(path.join(PROJCACHE_ROOT, `${SESSION}.json`), '{"version":7}')
  await fsp.mkdir(path.dirname(WORKSPACE_FILE), { recursive: true })
  await fsp.writeFile(
    WORKSPACE_FILE,
    JSON.stringify({
      unit: { name: 'workspace', version: 2 },
      global: {
        initialized: true,
        workspaceIds: ['ws-1'],
        archivedSessionIds: [SESSION],
        pinnedSessionIds: [],
      },
      tables: {
        workspaces: {
          'ws-1': {
            path: '/Users/jincan/project',
            title: 'project',
            sessionIds: [SESSION],
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
        },
      },
    }),
  )
  return dir
}

/**
 * 起一个假 Host：捕获路由与广播事件。
 * @param options.registry - 传入则模拟 workspaceRegistry 可用
 */
function makeHost(options = {}) {
  const routes = new Map()
  const emitted = []
  const ctx = {
    get(name) {
      if (name === 'connection') return { requestRejection: () => undefined }
      if (name === 'workspaceRegistry') return options.registry
      return undefined
    },
    connection: { requestRejection: () => undefined },
    webServer: {
      register: ({ kind, path: routePath, handler }) => {
        routes.set(`${kind}:${routePath}`, handler)
        return () => routes.delete(`${kind}:${routePath}`)
      },
    },
    effect: (fn) => {
      const dispose = fn()
      return typeof dispose === 'function' ? dispose : () => {}
    },
    emit: (event, ...args) => emitted.push([event, ...args]),
    logger: { info: () => {}, warn: () => {} },
  }
  plugin.default.apply(ctx)
  return { routes, emitted }
}

/** 构造一个够用的 req/res 对。 */
function callRoute(handler, { method = 'GET', url = '/', body } = {}) {
  const req = {
    method,
    url,
    headers: { host: '127.0.0.1:1234' },
    on(event, listener) {
      if (event === 'data' && body !== undefined) listener(Buffer.from(JSON.stringify(body)))
      if (event === 'end') listener()
      return req
    },
  }
  let statusCode = 0
  let payload = ''
  const res = {
    set statusCode(value) {
      statusCode = value
    },
    get statusCode() {
      return statusCode
    },
    setHeader() {},
    end(chunk) {
      if (chunk !== undefined) payload += String(chunk)
    },
  }
  return handler(req, res).then(() => ({ status: statusCode, json: payload ? JSON.parse(payload) : undefined }))
}

test('inspect 路由返回真实占用', async () => {
  await seed()
  const { routes } = makeHost()
  const handler = routes.get('exact:/dsh-session-delete/api/inspect')
  assert.ok(handler, 'inspect 路由应已注册')
  const { status, json } = await callRoute(handler, {
    url: `/dsh-session-delete/api/inspect?sessionId=${SESSION}`,
  })
  assert.equal(status, 200)
  assert.equal(json.ok, true)
  assert.equal(json.sessionId, SESSION)
  assert.ok(json.totalBytes > 512)
  assert.equal(json.archived, true)
})

test('inspect 拒绝非法会话 ID（目录穿越）', async () => {
  const { routes } = makeHost()
  const handler = routes.get('exact:/dsh-session-delete/api/inspect')
  const { status, json } = await callRoute(handler, {
    url: '/dsh-session-delete/api/inspect?sessionId=../../etc/passwd',
  })
  assert.equal(status, 400)
  assert.equal(json.ok, false)
  assert.match(json.error, /非法的会话 ID/)
})

test('delete 走 registry：摘索引 + 广播 api-session/removed + 文件进回收站', async () => {
  const dir = await seed()
  const detached = []
  const unarchived = []
  const registry = {
    list: () => [
      {
        sessionIds: [SESSION],
        detachSession: async (id) => {
          detached.push(id)
        },
      },
    ],
    archivedSessionIds: [SESSION],
    unarchiveSession: async (id) => {
      unarchived.push(id)
    },
  }
  const { routes, emitted } = makeHost({ registry })
  const handler = routes.get('exact:/dsh-session-delete/api/delete')
  assert.ok(handler, 'delete 路由应已注册')

  const { status, json } = await callRoute(handler, {
    method: 'POST',
    url: '/dsh-session-delete/api/delete',
    body: { sessionId: SESSION },
  })

  assert.equal(status, 200)
  assert.equal(json.ok, true)
  assert.equal(json.workspaceIndexVia, 'registry')
  assert.equal(json.workspaceIndexChanged, true)

  // 索引：registry 的两个方法都被调用
  assert.deepEqual(detached, [SESSION])
  assert.deepEqual(unarchived, [SESSION])

  // 实时性：必须广播 api-session/removed，浏览器才会立刻摘掉这一行
  assert.deepEqual(emitted, [['api-session/removed', SESSION]])

  // 文件：默认软删除，原位置没了、回收站里有
  await assert.rejects(fsp.stat(dir), /ENOENT/)
  const batches = await fsp.readdir(TRASH_ROOT)
  assert.equal(batches.length, 1)
  const trashed = await fsp.readdir(path.join(TRASH_ROOT, batches[0], 'sessions', PROJECT))
  assert.deepEqual(trashed, [SESSION])
})

test('delete 在 registry 不可用时退回文件级摘除', async () => {
  await seed()
  const { routes, emitted } = makeHost({ registry: undefined })
  const handler = routes.get('exact:/dsh-session-delete/api/delete')

  const { status, json } = await callRoute(handler, {
    method: 'POST',
    url: '/dsh-session-delete/api/delete',
    body: { sessionId: SESSION },
  })

  assert.equal(status, 200)
  assert.equal(json.workspaceIndexVia, 'file')
  assert.equal(json.workspaceIndexChanged, true)

  // 文件级兜底也要把三处索引都摘掉
  const state = JSON.parse(await fsp.readFile(WORKSPACE_FILE, 'utf8'))
  assert.deepEqual(state.global.archivedSessionIds, [])
  assert.deepEqual(state.tables.workspaces['ws-1'].sessionIds, [])
  assert.deepEqual(emitted, [['api-session/removed', SESSION]])
})

test('delete 的 permanent 模式直接抹掉文件', async () => {
  const dir = await seed()
  // 前面的软删除用例可能已经建过回收站，这里比较「批次数量有没有增加」而不是假设它不存在
  const batchesBefore = await fsp.readdir(TRASH_ROOT).catch(() => [])

  const { routes } = makeHost({ registry: undefined })
  const handler = routes.get('exact:/dsh-session-delete/api/delete')

  const { status, json } = await callRoute(handler, {
    method: 'POST',
    url: '/dsh-session-delete/api/delete',
    body: { sessionId: SESSION, permanent: true },
  })

  assert.equal(status, 200)
  assert.equal(json.permanent, true)
  assert.ok(json.removed.length >= 1)
  await assert.rejects(fsp.stat(dir), /ENOENT/)

  // permanent 不进回收站：批次数量不变
  const batchesAfter = await fsp.readdir(TRASH_ROOT).catch(() => [])
  assert.equal(batchesAfter.length, batchesBefore.length)
})

test('delete 对不存在的会话返回 404', async () => {
  await fsp.rm(SESSIONS_ROOT, { recursive: true, force: true })
  await fsp.rm(WORKSPACE_FILE, { force: true })
  await fsp.rm(PROJCACHE_ROOT, { recursive: true, force: true })
  const { routes } = makeHost({ registry: undefined })
  const handler = routes.get('exact:/dsh-session-delete/api/delete')

  const { status, json } = await callRoute(handler, {
    method: 'POST',
    url: '/dsh-session-delete/api/delete',
    body: { sessionId: 'session-99999999-8888-7777-6666-555555555555' },
  })
  assert.equal(status, 404)
  assert.equal(json.code, 'session-not-found')
})

test('delete 拒绝正在运行的会话', async () => {
  await seed()
  const routes = new Map()
  const ctx = {
    get(name) {
      if (name === 'connection') return { requestRejection: () => undefined }
      if (name === 'agents') return { list: () => [{ session: { id: SESSION }, status: 'running' }] }
      return undefined
    },
    connection: { requestRejection: () => undefined },
    webServer: {
      register: ({ kind, path: routePath, handler }) => {
        routes.set(`${kind}:${routePath}`, handler)
        return () => {}
      },
    },
    effect: (fn) => {
      const dispose = fn()
      return typeof dispose === 'function' ? dispose : () => {}
    },
    emit: () => {},
    logger: { info: () => {}, warn: () => {} },
  }
  plugin.default.apply(ctx)
  const handler = routes.get('exact:/dsh-session-delete/api/delete')

  const { status, json } = await callRoute(handler, {
    method: 'POST',
    url: '/dsh-session-delete/api/delete',
    body: { sessionId: SESSION },
  })
  assert.equal(status, 409)
  assert.equal(json.code, 'session-running')
})

test('信任栅栏不可用时 fail-closed', async () => {
  const routes = new Map()
  const ctx = {
    get: () => undefined,
    connection: undefined,
    webServer: {
      register: ({ kind, path: routePath, handler }) => {
        routes.set(`${kind}:${routePath}`, handler)
        return () => {}
      },
    },
    effect: (fn) => {
      const dispose = fn()
      return typeof dispose === 'function' ? dispose : () => {}
    },
    emit: () => {},
    logger: { info: () => {}, warn: () => {} },
  }
  plugin.default.apply(ctx)
  const handler = routes.get('exact:/dsh-session-delete/api/delete')
  const { status, json } = await callRoute(handler, {
    method: 'POST',
    url: '/dsh-session-delete/api/delete',
    body: { sessionId: SESSION },
  })
  assert.equal(status, 503)
  assert.equal(json.ok, false)
})
