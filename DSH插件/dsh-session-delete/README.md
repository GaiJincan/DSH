# dsh-session-delete

给 DeepSeek Harness（DSH）补一个**真正删除会话**的功能，删完**立刻从侧栏消失**，不用刷新页面。

DSH 原生只有「归档 / 取消归档」——归档只是把会话从侧栏隐藏，日志和缓存仍然躺在磁盘上。
装了这个插件之后，会话右键菜单里会多一项 **「删除会话…」**。

## 它到底删了什么

一条会话在 `~/.dsh` 下有三处痕迹，插件三处都会清：

| # | 位置 | 内容 |
|---|------|------|
| 1 | `~/.dsh/sessions/<项目目录>/<sessionId>/` | 会话日志 `session.v*.jsonl[.zstd]`、`session.lock` |
| 2 | `~/.dsh/storages/session_projcache/sessions/<sessionId>.json` | 投影缓存（标题、统计等派生数据） |
| 3 | 工作区索引 | `archivedSessionIds` / `pinnedSessionIds` / 工作区 `sessionIds` |

**第 3 步是关键**：只删日志文件、不摘索引的话，侧栏仍然会把它列出来。

## 为什么能实时生效

删除后 UI 立刻更新，靠的是两件事：

1. **索引走 `workspaceRegistry` 的公开 API**（`unarchiveSession` + `entity.detachSession`），
   而不是直接改 `workspace.json`。这样内存快照、磁盘状态、以及推给浏览器的增量帧三者一致。
   直接改 JSON 只动磁盘，运行中的 Host 仍用内存里的旧值——那正是「删了但侧栏还在」的根因。
2. **广播 `api-session/removed`**。这是 DSH 已声明的转发事件（`API_REMOTE_FORWARDED_EVENTS`），
   浏览器收到后会把这一行从 `summaries` 里删掉，行当场消失。

## 安装

```bash
dsh plugin --profile desktop add "link:/Users/jincan/百度网盘/Untitled/DSH插件/dsh-session-delete"
```

或手动改 `~/.dsh/profiles/desktop/package.json`：

```json
{
  "dependencies": {
    "dsh-session-delete": "link:/Users/jincan/百度网盘/Untitled/DSH插件/dsh-session-delete"
  }
}
```

再在 `~/.dsh/profiles/desktop/cordis.patch.yml` 末尾追加：

```yaml
- insert:
    - id: dsh-session-delete
      name: dsh-session-delete
```

然后**重启 DSH**（插件在启动时加载）。

### 插件行为什么只声明一次

上面那句 `insert` 是**唯一**的挂载点，本包的 `cordis.patch.yml` 故意是空数组 `[]`。

原因：同一个 id 在两处 `insert`（包自带补丁 + profile 补丁）会让这一行失去唯一的补丁目标，
插件管理器报 `unaddressable`，GUI 开关、`plugin_manager` 的 `set_plugin` 全部失效，
`remove_bundle` 还会报 `bundle-in-use`。只保留 profile 一侧后，行照常挂载，开关实时生效。

## 用法

1. 侧栏里右键某个会话（或点 `…`）
2. 菜单底部红色的 **「删除会话…」**
3. 确认框显示这条会话占多少空间、是否归档
4. 点「删除」→ 行立刻消失

会话**正在运行**时不能删——先停掉它。UI 和宿主各拦一次。

## 确认框的状态

两个按钮**始终都在**，只改禁用状态和文案，不会出现「只剩取消」：

| 状态 | 删除按钮 | 说明 |
|------|---------|------|
| `loading` | 禁用 | 正在读磁盘占用 |
| `ready` | **可点** | 正常 |
| `blocked` | 禁用 | 会话正在运行 |
| `notfound` | 禁用 | 磁盘上找不到 |
| `deleting` | 禁用 | 正在删 |
| `done` / `error` | 隐藏 | 已结束，只留「关闭」 |

读不到磁盘信息（inspect 失败）时**不阻断删除**，只显示一条警告——删除接口自己会再校验。

## 安全设计

- **信任栅栏**：所有路由都过 `connection.requestRejection`。DSH 的 Web 端口是回环地址，但浏览器里任意网页都能向回环发请求——不加栅栏等于把「删文件」开放给任意页面。栅栏不可用时 **fail-closed**（返回 503），绝不放行。
- **会话 ID 白名单**：只接受 `session-<uuid>` 形状，直接挡住目录穿越（`../../etc/passwd` 之类）。有测试覆盖 10 种畸形输入。
- **默认软删除**：文件先挪进 `~/.dsh/session-delete-trash/<时间戳>/`，而不是直接 `rm`。确认无误后调 `/api/purge` 清空回收站。想一步到位就在请求体里带 `permanent: true`。
- **原子写索引**：文件级兜底改 `workspace.json` 时用「写临时文件 + rename」，中途崩溃不会留下半个 JSON。

## HTTP API

| 方法 | 路径 | 说明 |
|------|------|------|
| `GET` | `/dsh-session-delete/api/inspect?sessionId=<id>` | 查占用、归档状态、是否在运行 |
| `POST` | `/dsh-session-delete/api/delete` | 删除。body: `{ "sessionId": "...", "permanent": false }` |
| `POST` | `/dsh-session-delete/api/purge` | 清空回收站 |
| `GET` | `/dsh-session-delete/api/trash` | 看回收站里有什么 |

`delete` 的返回：

```json
{
  "ok": true,
  "sessionId": "session-...",
  "permanent": false,
  "moved": ["/Users/jincan/.dsh/session-delete-trash/2026-11-06T.../sessions/..."],
  "removed": [],
  "trashDir": "/Users/jincan/.dsh/session-delete-trash/2026-11-06T...",
  "workspaceIndexChanged": true,
  "workspaceIndexVia": "registry",
  "freedBytes": 903166
}
```

`workspaceIndexVia` 是 `registry`（首选）或 `file`（registry 不可用时的兜底）。

## 开发

```bash
node --test tests/*.test.mjs
```

17 个测试，覆盖：

- **单测**：会话 ID 校验（10 种畸形输入）、痕迹统计、索引三处摘除、缺失文件安全返回
- **集成**：真发 HTTP 请求走完 inspect/delete，验证文件进回收站、索引摘干净、
  `api-session/removed` 被广播、registry 与文件级兜底两条路径、permanent 模式、
  404/409/503 各错误码

## 已知限制

- 会话**正在运行**时拒绝删除（设计如此，避免删掉 Agent 正在写的文件）。
- 只处理 `~/.dsh` 下的默认布局。`DSH_HOME` 指到别处时插件会跟着走（读环境变量），
  但自定义的会话存储后端（非 jsonl）不覆盖。
- 删除后如果该会话在别的窗口里正开着，那个窗口会显示为已删除状态；这是 DSH 自身的行为。
