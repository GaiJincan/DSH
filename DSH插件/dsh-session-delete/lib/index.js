/**
 * dsh-session-delete —— 宿主侧插件
 *
 * DSH 原生只有「归档 / 取消归档」，归档只是把会话从侧栏隐藏，日志与缓存仍在磁盘上。
 * 本插件补上真正的「删除」：把一条会话从磁盘上彻底抹掉，并让 UI 立刻同步。
 *
 * 一条会话在磁盘上有三处痕迹：
 *   1. 会话日志   ~/.dsh/sessions/<项目目录>/<sessionId>/session.v<格式>.jsonl[.zstd]
 *   2. 投影缓存   ~/.dsh/storages/session_projcache/sessions/<sessionId>.json
 *   3. 工作区索引 ~/.dsh/storages/workspace.json 的 archivedSessionIds / pinnedSessionIds / sessionIds
 *
 * 实时性靠两步（缺一不可）：
 *   - 索引走 workspaceRegistry 的公开 API（unarchiveSession / detachSession），
 *     这样内存状态、磁盘状态、以及推给 UI 的增量帧三者一致；
 *   - 删完 emit('api-session/removed')，这是 DSH 已声明的转发事件，
 *     浏览器收到后立刻把这一行从列表里摘掉，不用刷新页面。
 *
 * 安全约束：
 *   - 正在运行的会话不能删（Agent 还持有它），必须先在 UI 里停掉。
 *   - 默认软删除：文件挪进 ~/.dsh/session-delete-trash/<时间戳>/，而不是直接 rm。
 *   - 所有写操作都过 connection.requestRejection 的信任栅栏，栅栏不可用时 fail-closed。
 */
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const SESSIONS_ROOT = path.join(DSH_HOME, 'sessions')
const PROJCACHE_ROOT = path.join(DSH_HOME, 'storages', 'session_projcache', 'sessions')
const WORKSPACE_FILE = path.join(DSH_HOME, 'storages', 'workspace.json')
const TRASH_ROOT = path.join(DSH_HOME, 'session-delete-trash')

/** 会话 ID 的形状：session-<uuid>。同时用于防目录穿越。 */
const SESSION_ID_RE = /^session-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** 会话日志文件的形状：session.v4.jsonl.zstd / session.v4.jsonl */
const LOG_FILE_RE = /^session\.v\d+\.jsonl(\.zstd)?$/

/**
 * 校验会话 ID。
 * 不允许任何路径分隔符或 `..`：这个值会被拼进文件路径，不校验就是目录穿越漏洞。
 */
function assertSessionId(value) {
  const id = String(value ?? '')
  if (!SESSION_ID_RE.test(id)) {
    const error = new Error(`非法的会话 ID：${JSON.stringify(value)}`)
    error.code = 'invalid-session-id'
    throw error
  }
  return id
}

/** 读一个 JSON 文件；不存在返回 undefined，坏掉则抛（不能把坏文件当成空文件覆盖掉）。 */
async function readJson(file) {
  let text
  try {
    text = await fsp.readFile(file, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined
    throw error
  }
  return JSON.parse(text)
}

/** 原子写：先写临时文件再 rename，避免中途崩溃留下半个 JSON。 */
async function writeJsonAtomic(file, value) {
  const temp = `${file}.tmp.${process.pid}.${Date.now()}`
  await fsp.writeFile(temp, JSON.stringify(value, null, 2) + '\n', 'utf8')
  await fsp.rename(temp, file)
}

/**
 * 在 ~/.dsh/sessions 下找出某条会话的所有目录。
 * 布局是 sessions/<项目目录>/<sessionId>/，项目目录名由 cwd 编码而来，所以不能直接拼，
 * 必须逐个项目目录去找 —— 一条会话也可能同时出现在多个项目目录下（历史迁移的残留）。
 */
async function findSessionDirs(sessionId) {
  const found = []
  let projects
  try {
    projects = await fsp.readdir(SESSIONS_ROOT, { withFileTypes: true })
  } catch (error) {
    if (error?.code === 'ENOENT') return found
    throw error
  }
  for (const project of projects) {
    if (!project.isDirectory()) continue
    const candidate = path.join(SESSIONS_ROOT, project.name, sessionId)
    try {
      const stat = await fsp.stat(candidate)
      if (stat.isDirectory()) found.push(candidate)
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
  }
  return found
}

/** 列出某条会话在磁盘上留下的全部痕迹（只读，不改任何东西）。 */
async function inspectSession(sessionId) {
  const id = assertSessionId(sessionId)
  const dirs = await findSessionDirs(id)
  const logs = []
  for (const dir of dirs) {
    let entries
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true })
    } catch (error) {
      if (error?.code === 'ENOENT') continue
      throw error
    }
    for (const entry of entries) {
      if (!entry.isFile()) continue
      if (!LOG_FILE_RE.test(entry.name)) continue
      const file = path.join(dir, entry.name)
      const stat = await fsp.stat(file)
      logs.push({ path: file, bytes: stat.size })
    }
  }
  const cacheFile = path.join(PROJCACHE_ROOT, `${id}.json`)
  let cacheBytes = 0
  try {
    cacheBytes = (await fsp.stat(cacheFile)).size
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  const workspace = await readJson(WORKSPACE_FILE)
  const archived = workspace?.global?.archivedSessionIds?.includes(id) === true
  const pinned = workspace?.global?.pinnedSessionIds?.includes(id) === true
  const accounted = Object.values(workspace?.tables?.workspaces ?? {}).some((record) =>
    Array.isArray(record?.sessionIds) && record.sessionIds.includes(id),
  )
  return {
    sessionId: id,
    dirs,
    logs,
    cacheFile,
    cacheBytes,
    archived,
    pinned,
    accounted,
    totalBytes: logs.reduce((sum, log) => sum + log.bytes, 0) + cacheBytes,
  }
}

/** 把一条路径挪进回收站，保留相对结构，便于回滚。 */
async function moveToTrash(sourcePath, trashDir) {
  const relative = path.relative(DSH_HOME, sourcePath)
  const target = path.join(trashDir, relative)
  await fsp.mkdir(path.dirname(target), { recursive: true })
  await fsp.rename(sourcePath, target)
  return target
}

/**
 * 从 workspace.json 里摘掉一条会话（文件级兜底，仅在 registry 不可用时使用）。
 * 三处都要摘：归档集合、置顶集合、以及工作区记账的 sessionIds。
 * 只摘归档集合的话，会话会「复活」成未分组里的一条普通会话。
 */
async function detachFromWorkspaceIndex(sessionId) {
  const state = await readJson(WORKSPACE_FILE)
  if (state === undefined) return { changed: false, reason: 'workspace.json 不存在' }
  let changed = false
  const drop = (list) => {
    if (!Array.isArray(list)) return list
    const next = list.filter((id) => id !== sessionId)
    if (next.length !== list.length) changed = true
    return next
  }
  if (state.global !== undefined) {
    state.global.archivedSessionIds = drop(state.global.archivedSessionIds)
    state.global.pinnedSessionIds = drop(state.global.pinnedSessionIds)
  }
  for (const record of Object.values(state.tables?.workspaces ?? {})) {
    if (Array.isArray(record?.sessionIds)) record.sessionIds = drop(record.sessionIds)
  }
  if (changed) await writeJsonAtomic(WORKSPACE_FILE, state)
  return { changed }
}

/**
 * 通过 workspaceRegistry 摘掉一条会话的索引。
 *
 * 这是首选路径，因为它同时更新三处：内存快照、磁盘状态、以及推给浏览器的增量帧。
 * 直接改 workspace.json 只动磁盘，运行中的 Host 仍用内存里的旧值 —— 那正是
 * 「删了但侧栏还在」的根因。
 *
 * @returns 是否改动了索引；registry 不可用时返回 undefined，交给文件级兜底。
 */
async function detachViaRegistry(ctx, sessionId) {
  const registry = ctx.get('workspaceRegistry')
  if (registry === undefined || typeof registry.list !== 'function') return undefined
  let changed = false
  for (const entity of registry.list()) {
    if (typeof entity?.detachSession !== 'function') continue
    if (!entity.sessionIds.includes(sessionId)) continue
    await entity.detachSession(sessionId)
    changed = true
  }
  if (typeof registry.unarchiveSession === 'function') {
    if (registry.archivedSessionIds.includes(sessionId)) changed = true
    await registry.unarchiveSession(sessionId)
  }
  return changed
}

/**
 * 判断一条会话是否正在运行。
 * 有 Agent 持有它就不能删：文件被删掉而 Agent 还在写，会得到半截日志。
 */
function isRunning(ctx, sessionId) {
  try {
    const agents = ctx.get('agents')
    if (agents === undefined) return false
    for (const agent of agents.list?.() ?? []) {
      if (agent?.session?.id !== sessionId) continue
      if (agent.status === 'running') return true
    }
  } catch {}
  return false
}

/** 响应工具：统一 JSON 输出。 */
function json(res, status, value) {
  const body = JSON.stringify(value)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(body)
}

/** 读请求体（带上限，别让一个超大 body 把内存吃光）。 */
function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('请求体过大'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

export default {
  name: 'dsh-session-delete',
  inject: ['webServer', 'connection'],
  apply(ctx) {
    /** 信任栅栏：不可用时 fail-closed，绝不放行写操作。 */
    const rejected = (req, res) => {
      let conn
      try {
        conn = ctx.get('connection') || ctx.connection
      } catch {}
      if (!conn || typeof conn.requestRejection !== 'function') {
        json(res, 503, { ok: false, error: '信任栅栏不可用，拒绝访问（fail-closed）' })
        return true
      }
      try {
        const code = conn.requestRejection(req)
        if (code === undefined || code === null || code === false) return false
        res.statusCode = typeof code === 'number' ? code : 403
        res.end()
        return true
      } catch {
        json(res, 503, { ok: false, error: '信任栅栏异常，拒绝访问（fail-closed）' })
        return true
      }
    }

    const disposers = []
    const route = (kind, pathname, handler) => {
      disposers.push(
        ctx.webServer.register({
          kind,
          path: pathname,
          handler: async (req, res) => {
            if (rejected(req, res)) return
            try {
              await handler(req, res)
            } catch (error) {
              const status = error?.code === 'invalid-session-id' ? 400 : 500
              json(res, status, { ok: false, error: String(error?.message ?? error) })
            }
          },
        }),
      )
    }

    // 只读：查一条会话在磁盘上占了多少、是不是还归档着。UI 用它填确认框。
    route('exact', '/dsh-session-delete/api/inspect', async (req, res) => {
      if (req.method !== 'GET') {
        json(res, 405, { ok: false, error: '只支持 GET' })
        return
      }
      const url = new URL(req.url ?? '/', 'http://localhost')
      const sessionId = url.searchParams.get('sessionId')
      const info = await inspectSession(sessionId)
      json(res, 200, { ok: true, ...info, running: isRunning(ctx, info.sessionId) })
    })

    // 写：删除一条会话。默认软删除（进回收站），带 permanent=true 才直接抹掉。
    route('exact', '/dsh-session-delete/api/delete', async (req, res) => {
      if (req.method !== 'POST') {
        json(res, 405, { ok: false, error: '只支持 POST' })
        return
      }
      const body = JSON.parse((await readBody(req)) || '{}')
      const sessionId = assertSessionId(body.sessionId)
      const permanent = body.permanent === true

      if (isRunning(ctx, sessionId)) {
        json(res, 409, {
          ok: false,
          error: '该会话正在运行，请先停止它再删除',
          code: 'session-running',
        })
        return
      }

      const info = await inspectSession(sessionId)
      if (info.dirs.length === 0 && info.cacheBytes === 0 && !info.accounted && !info.archived) {
        json(res, 404, { ok: false, error: '磁盘上找不到这条会话', code: 'session-not-found' })
        return
      }

      const trashDir = path.join(TRASH_ROOT, new Date().toISOString().replace(/[:.]/g, '-'))
      const moved = []
      const removed = []

      // 1. 会话日志目录
      for (const dir of info.dirs) {
        if (permanent) {
          await fsp.rm(dir, { recursive: true, force: true })
          removed.push(dir)
        } else {
          moved.push(await moveToTrash(dir, trashDir))
        }
      }

      // 2. 投影缓存
      if (info.cacheBytes > 0) {
        if (permanent) {
          await fsp.rm(info.cacheFile, { force: true })
          removed.push(info.cacheFile)
        } else {
          moved.push(await moveToTrash(info.cacheFile, trashDir))
        }
      }

      // 3. 工作区索引。优先走 registry —— 它同时更新内存、磁盘和推给 UI 的增量帧。
      let indexChanged = false
      let indexVia = 'none'
      try {
        const viaRegistry = await detachViaRegistry(ctx, sessionId)
        if (viaRegistry === undefined) {
          const viaFile = await detachFromWorkspaceIndex(sessionId)
          indexChanged = viaFile.changed
          indexVia = 'file'
        } else {
          indexChanged = viaRegistry
          indexVia = 'registry'
        }
      } catch (error) {
        // 索引摘除失败不该让整个删除失败：文件已经没了，索引下次启动会自愈。
        ctx.logger?.warn?.(`[session-delete] 摘除 ${sessionId} 的工作区索引失败：${String(error)}`)
        indexVia = 'failed'
      }

      // 4. 让浏览器立刻把这一行摘掉。api-session/removed 是 DSH 已声明的转发事件，
      //    客户端收到后会从 summaries 里删除该行 —— 不需要刷新页面。
      try {
        ctx.emit('api-session/removed', sessionId)
      } catch (error) {
        ctx.logger?.warn?.(`[session-delete] 广播 api-session/removed 失败：${String(error)}`)
      }

      ctx.logger?.info?.(
        `[session-delete] ${permanent ? '永久删除' : '移入回收站'} ${sessionId}：` +
          `日志 ${info.logs.length} 个、缓存 ${info.cacheBytes} 字节、索引 ${indexVia}${indexChanged ? '（已更新）' : ''}`,
      )

      json(res, 200, {
        ok: true,
        sessionId,
        permanent,
        moved,
        removed,
        trashDir: permanent ? undefined : trashDir,
        workspaceIndexChanged: indexChanged,
        workspaceIndexVia: indexVia,
        freedBytes: info.totalBytes,
      })
    })

    // 写：清空回收站。用户确认删除无误后调它把软删除的痕迹真正抹掉。
    route('exact', '/dsh-session-delete/api/purge', async (req, res) => {
      if (req.method !== 'POST') {
        json(res, 405, { ok: false, error: '只支持 POST' })
        return
      }
      let entries
      try {
        entries = await fsp.readdir(TRASH_ROOT, { withFileTypes: true })
      } catch (error) {
        if (error?.code === 'ENOENT') {
          json(res, 200, { ok: true, purged: [] })
          return
        }
        throw error
      }
      const purged = []
      for (const entry of entries) {
        if (!entry.isDirectory()) continue
        const target = path.join(TRASH_ROOT, entry.name)
        await fsp.rm(target, { recursive: true, force: true })
        purged.push(entry.name)
      }
      json(res, 200, { ok: true, purged })
    })

    // 只读：回收站里有什么。UI 用来判断要不要提示「还有 N 条可彻底清除」。
    route('exact', '/dsh-session-delete/api/trash', async (req, res) => {
      if (req.method !== 'GET') {
        json(res, 405, { ok: false, error: '只支持 GET' })
        return
      }
      let entries = []
      try {
        entries = await fsp.readdir(TRASH_ROOT, { withFileTypes: true })
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error
      }
      const batches = []
      for (const entry of entries) {
        if (!entry.isDirectory()) continue
        const dir = path.join(TRASH_ROOT, entry.name)
        const sessions = []
        // 回收站里保留了 ~/.dsh 下的相对结构，所以会话目录在 sessions/<项目>/<id>
        const sessionsRoot = path.join(dir, 'sessions')
        try {
          for (const project of await fsp.readdir(sessionsRoot, { withFileTypes: true })) {
            if (!project.isDirectory()) continue
            for (const session of await fsp.readdir(path.join(sessionsRoot, project.name), { withFileTypes: true })) {
              if (session.isDirectory()) sessions.push(session.name)
            }
          }
        } catch (error) {
          if (error?.code !== 'ENOENT') throw error
        }
        batches.push({ batch: entry.name, sessions })
      }
      json(res, 200, { ok: true, batches })
    })

    ctx.effect(() => () => {
      for (const dispose of disposers) {
        try {
          dispose()
        } catch {}
      }
    })

    try {
      console.log(`[session-delete] 已挂载：/dsh-session-delete/api/* · 回收站 ${TRASH_ROOT}`)
    } catch {}
  },
}

export { inspectSession, detachFromWorkspaceIndex, detachViaRegistry, assertSessionId, SESSION_ID_RE }
