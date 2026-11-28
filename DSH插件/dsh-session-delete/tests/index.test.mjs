/**
 * 宿主侧逻辑的单元测试。
 * 用 node:test，不依赖任何测试框架 —— 这个插件是纯 ESM，直接 import 即可。
 *
 * 重点覆盖三件事：
 *   1. assertSessionId 必须挡住目录穿越（这是唯一能把任意路径传进文件系统的入口）
 *   2. inspectSession 要能正确统计磁盘占用
 *   3. detachFromWorkspaceIndex 要把三处索引都摘干净（只摘归档集合会让会话「复活」）
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

// 插件在模块顶层读了 DSH_HOME，所以必须在 import 之前设好环境变量。
const sandbox = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-session-delete-test-'))
process.env.DSH_HOME = sandbox

const { assertSessionId, inspectSession, detachFromWorkspaceIndex, SESSION_ID_RE } = await import(
  '../lib/index.js'
)

const SESSIONS_ROOT = path.join(sandbox, 'sessions')
const PROJCACHE_ROOT = path.join(sandbox, 'storages', 'session_projcache', 'sessions')
const WORKSPACE_FILE = path.join(sandbox, 'storages', 'workspace.json')

const SESSION_A = 'session-11111111-2222-3333-4444-555555555555'
const SESSION_B = 'session-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
const PROJECT = '--Users-jincan-project--'

test.after(async () => {
  await fsp.rm(sandbox, { recursive: true, force: true })
})

/** 造一条完整会话：日志目录 + 投影缓存 + 工作区索引里的三条记录。 */
async function seedSession(id, { archived = false, logBytes = 128 } = {}) {
  const dir = path.join(SESSIONS_ROOT, PROJECT, id)
  await fsp.mkdir(dir, { recursive: true })
  await fsp.writeFile(path.join(dir, 'session.v4.jsonl.zstd'), Buffer.alloc(logBytes, 7))
  await fsp.writeFile(path.join(dir, 'session.lock'), '')
  await fsp.mkdir(PROJCACHE_ROOT, { recursive: true })
  await fsp.writeFile(path.join(PROJCACHE_ROOT, `${id}.json`), JSON.stringify({ version: 7, record: {} }))
  return dir
}

async function seedWorkspaceIndex(ids, archivedIds = []) {
  await fsp.mkdir(path.dirname(WORKSPACE_FILE), { recursive: true })
  const state = {
    unit: { name: 'workspace', version: 2 },
    global: {
      initialized: true,
      workspaceIds: ['ws-1'],
      archivedSessionIds: archivedIds,
      pinnedSessionIds: archivedIds.filter(() => false),
    },
    tables: {
      workspaces: {
        'ws-1': {
          path: '/Users/jincan/project',
          title: 'project',
          sessionIds: ids,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      },
    },
  }
  await fsp.writeFile(WORKSPACE_FILE, JSON.stringify(state, null, 2))
  return state
}

test('assertSessionId 接受合法 ID', () => {
  assert.equal(assertSessionId(SESSION_A), SESSION_A)
  assert.ok(SESSION_ID_RE.test(SESSION_B))
})

test('assertSessionId 挡住目录穿越与畸形输入', () => {
  const bad = [
    '../../etc/passwd',
    'session-11111111-2222-3333-4444-555555555555/../../x',
    '/etc/passwd',
    'session-11111111-2222-3333-4444-55555555555', // 少一位
    'session-11111111-2222-3333-4444-5555555555555', // 多一位
    'SESSION-11111111-2222-3333-4444-555555555555', // 大写
    'session-zzzzzzzz-2222-3333-4444-555555555555', // 非 hex
    '',
    null,
    undefined,
    123,
  ]
  for (const value of bad) {
    assert.throws(() => assertSessionId(value), /非法的会话 ID/, `应拒绝：${JSON.stringify(value)}`)
  }
})

test('inspectSession 统计日志与缓存占用', async () => {
  const dir = await seedSession(SESSION_A, { logBytes: 256 })
  const info = await inspectSession(SESSION_A)
  assert.deepEqual(info.dirs, [dir])
  assert.equal(info.logs.length, 1, '只认 session.v*.jsonl[.zstd]，session.lock 不算')
  assert.equal(info.logs[0].bytes, 256)
  assert.ok(info.cacheBytes > 0)
  assert.equal(info.totalBytes, 256 + info.cacheBytes)
})

test('inspectSession 对不存在的会话返回空痕迹而不是抛错', async () => {
  const ghost = 'session-99999999-8888-7777-6666-555555555555'
  const info = await inspectSession(ghost)
  assert.deepEqual(info.dirs, [])
  assert.deepEqual(info.logs, [])
  assert.equal(info.cacheBytes, 0)
  assert.equal(info.totalBytes, 0)
})

test('inspectSession 能认出归档状态', async () => {
  await seedSession(SESSION_B)
  await seedWorkspaceIndex([SESSION_B], [SESSION_B])
  const info = await inspectSession(SESSION_B)
  assert.equal(info.archived, true)
  assert.equal(info.accounted, true)
})

test('detachFromWorkspaceIndex 把三处索引都摘干净', async () => {
  await seedSession(SESSION_A)
  await seedSession(SESSION_B)
  await seedWorkspaceIndex([SESSION_A, SESSION_B], [SESSION_A])

  const result = await detachFromWorkspaceIndex(SESSION_A)
  assert.equal(result.changed, true)

  const state = JSON.parse(await fsp.readFile(WORKSPACE_FILE, 'utf8'))
  assert.deepEqual(state.global.archivedSessionIds, [], '归档集合必须摘掉')
  assert.deepEqual(
    state.tables.workspaces['ws-1'].sessionIds,
    [SESSION_B],
    '工作区记账必须摘掉，否则会话会以未分组身份复活',
  )
})

test('detachFromWorkspaceIndex 对无关会话不改文件', async () => {
  await seedWorkspaceIndex([SESSION_B], [])
  const before = await fsp.readFile(WORKSPACE_FILE, 'utf8')
  const ghost = 'session-99999999-8888-7777-6666-555555555555'
  const result = await detachFromWorkspaceIndex(ghost)
  assert.equal(result.changed, false)
  assert.equal(await fsp.readFile(WORKSPACE_FILE, 'utf8'), before)
})

test('detachFromWorkspaceIndex 在 workspace.json 缺失时安全返回', async () => {
  await fsp.rm(WORKSPACE_FILE, { force: true })
  const result = await detachFromWorkspaceIndex(SESSION_A)
  assert.equal(result.changed, false)
  assert.match(result.reason, /不存在/)
})

test('删除后 inspectSession 看不到任何痕迹', async () => {
  await seedSession(SESSION_A, { logBytes: 64 })
  await seedWorkspaceIndex([SESSION_A], [SESSION_A])

  const before = await inspectSession(SESSION_A)
  assert.ok(before.dirs.length > 0)

  // 模拟宿主侧永久删除的三步
  for (const dir of before.dirs) await fsp.rm(dir, { recursive: true, force: true })
  await fsp.rm(before.cacheFile, { force: true })
  await detachFromWorkspaceIndex(SESSION_A)

  const after = await inspectSession(SESSION_A)
  assert.deepEqual(after.dirs, [])
  assert.equal(after.cacheBytes, 0)
  assert.equal(after.archived, false)
  assert.equal(after.accounted, false)
  assert.equal(after.totalBytes, 0)
})
