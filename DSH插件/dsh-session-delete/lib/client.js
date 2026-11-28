/**
 * dsh-session-delete —— 客户端半边
 *
 * 在会话右键菜单里加一项「删除会话…」，点击后弹确认框，确认后调宿主真正删除。
 *
 * 两个曾经踩过的坑（都已在下面修掉）：
 *   1. 样式用了不存在的 CSS 变量（--dsh-surface-raised 之类）→ 回退成近黑色，
 *      在浅色主题下就是「一个黑框」。现在统一用 DSH 真实设计令牌 --dsw-alias-*，
 *      它们随主题切换，浅色/深色都对。
 *   2. 「删除」按钮只在 phase === 'ready' 时渲染 → 一旦 inspect 失败就只剩「取消」，
 *      用户完全不知道发生了什么。现在两个按钮**始终渲染**，删除按钮只在加载中/运行中
 *      等明确状态下禁用，并把状态原因直接写在框里。
 *
 * 另外：locale 必须在 bind 之前注册，否则 t() 可能拿到空字典。
 */
window.__ModuleLoader__.load({
  id: 'dsh-session-delete',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const react = require('react')
    const h = react.createElement

    const API = '/dsh-session-delete/api'
    const NS = 'session-delete'

    /** 中英文案。DSH 的 locale 服务按 namespace 注册，其余语言回退英文。 */
    const zh = {
      'menu.deleteSession': '删除会话…',
      'confirm.title': '彻底删除此会话？',
      'confirm.body': '将删除「{title}」的会话日志、投影缓存与工作区索引条目。',
      'confirm.archived': '这条会话当前处于归档状态。',
      'confirm.irreversible': '此操作不可撤销。',
      'confirm.loading': '正在检查磁盘…',
      'confirm.pending': '正在删除…',
      'confirm.action': '删除',
      'confirm.cancel': '取消',
      'confirm.close': '关闭',
      'confirm.size': '占用 {size}',
      'confirm.running': '该会话正在运行，请先停止它再删除。',
      'confirm.notFound': '磁盘上找不到这条会话，可能已经被删除。',
      'confirm.done': '已删除，释放 {size}。',
      'confirm.failed': '删除失败：{message}',
      'confirm.inspectFailed': '无法读取磁盘信息（{message}），仍可尝试删除。',
    }
    const en = {
      'menu.deleteSession': 'Delete session…',
      'confirm.title': 'Permanently delete this session?',
      'confirm.body': 'This removes the session log, projection cache, and workspace index entry for “{title}”.',
      'confirm.archived': 'This session is currently archived.',
      'confirm.irreversible': 'This cannot be undone.',
      'confirm.loading': 'Checking disk…',
      'confirm.pending': 'Deleting…',
      'confirm.action': 'Delete',
      'confirm.cancel': 'Cancel',
      'confirm.close': 'Close',
      'confirm.size': 'Uses {size}',
      'confirm.running': 'This session is running. Stop it before deleting.',
      'confirm.notFound': 'This session is not on disk; it may already be deleted.',
      'confirm.done': 'Deleted, freed {size}.',
      'confirm.failed': 'Delete failed: {message}',
      'confirm.inspectFailed': 'Could not read disk info ({message}). You can still try deleting.',
    }

    /** 字节数转人类可读。 */
    function formatBytes(bytes) {
      const n = Number(bytes) || 0
      if (n < 1024) return `${n} B`
      if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
      return `${(n / 1024 / 1024).toFixed(1)} MB`
    }

    /** 调宿主 API；{ ok:false } 也当异常抛，调用点只写一处判断。 */
    async function callApi(path, options) {
      const response = await fetch(`${API}${path}`, {
        credentials: 'same-origin',
        headers: { accept: 'application/json' },
        ...options,
      })
      let text
      try {
        text = await response.text()
      } catch {
        throw new Error(`HTTP ${response.status}（读取响应失败）`)
      }
      let payload
      try {
        payload = JSON.parse(text)
      } catch {
        // 信任栅栏拒绝时是空 body，这里把状态码带出来，别让用户只看到「非 JSON」。
        throw new Error(`HTTP ${response.status}${text ? `：${text.slice(0, 120)}` : '（无响应体）'}`)
      }
      if (payload?.ok !== true) {
        const error = new Error(payload?.error ?? `HTTP ${response.status}`)
        error.code = payload?.code
        throw error
      }
      return payload
    }

    /**
     * 确认框样式。全部走 DSH 真实设计令牌（--dsw-alias-*），随主题切换。
     * 结构照抄 DSH 自己的 modal：全屏 overlay + mask + panel。
     */
    const styles = {
      overlay: {
        position: 'fixed',
        inset: 0,
        zIndex: 1000,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      },
      mask: {
        position: 'absolute',
        inset: 0,
        background: 'var(--dsw-alias-bg-mask-1, rgba(0, 0, 0, 0.25))',
        backdropFilter: 'var(--dsw-mask-blur, blur(2px))',
      },
      panel: {
        position: 'relative',
        zIndex: 1,
        boxSizing: 'border-box',
        width: 'min(460px, calc(100vw - 48px))',
        padding: '20px 22px 16px',
        borderRadius: 'var(--dsw-radius-lg, 16px)',
        background: 'var(--dsw-alias-bg-layer-2, Canvas)',
        color: 'var(--dsw-alias-label-primary, CanvasText)',
        boxShadow: 'var(--dsw-elevation-prominent, 0 12px 40px rgba(0, 0, 0, 0.28))',
        fontFamily: 'var(--dsw-font-family, inherit)',
        fontSize: '13px',
        lineHeight: 1.55,
      },
      title: {
        fontSize: '15px',
        fontWeight: 600,
        lineHeight: 1.4,
        marginBottom: '10px',
        color: 'var(--dsw-alias-label-primary, CanvasText)',
      },
      line: {
        fontSize: '13px',
        marginBottom: '6px',
        wordBreak: 'break-word',
        color: 'var(--dsw-alias-label-secondary, GrayText)',
      },
      danger: {
        color: 'var(--dsw-alias-state-error-primary, #d9463f)',
      },
      footer: {
        display: 'flex',
        justifyContent: 'flex-end',
        gap: '10px',
        marginTop: '20px',
      },
      button: {
        boxSizing: 'border-box',
        height: '32px',
        padding: '0 16px',
        borderRadius: 'var(--dsw-radius-sm, 8px)',
        fontFamily: 'inherit',
        fontSize: '13px',
        fontWeight: 500,
        cursor: 'pointer',
      },
      cancel: {
        border: '0.5px solid var(--dsw-alias-border-l4, rgba(128, 128, 128, 0.4))',
        background: 'transparent',
        color: 'var(--dsw-alias-label-primary, CanvasText)',
      },
      confirm: {
        border: 'none',
        background: 'var(--dsw-alias-state-error-primary, #d9463f)',
        color: '#fff',
      },
      disabled: {
        opacity: 0.45,
        cursor: 'not-allowed',
      },
    }

    /**
     * 确认框。挂在 shell.overlay 上。
     * phase: loading → ready / blocked / notfound / deleting → done / error
     * 关键：两个按钮始终渲染，只改 disabled 与文案，避免「只剩取消」。
     */
    function DeleteDialog({ request, t, onClose }) {
      const [phase, setPhase] = react.useState('loading')
      const [info, setInfo] = react.useState(null)
      const [error, setError] = react.useState(null)
      const [warning, setWarning] = react.useState(null)
      const [result, setResult] = react.useState(null)

      const { sessionId, displayTitle } = request

      react.useEffect(() => {
        let cancelled = false
        ;(async () => {
          try {
            const data = await callApi(`/inspect?sessionId=${encodeURIComponent(sessionId)}`)
            if (cancelled) return
            setInfo(data)
            if (data.running) setPhase('blocked')
            else if (data.dirs.length === 0 && data.cacheBytes === 0 && !data.accounted && !data.archived)
              setPhase('notfound')
            else setPhase('ready')
          } catch (cause) {
            if (cancelled) return
            // 读不到磁盘信息不是致命错误：删除接口自己会再校验一遍。
            // 这里只降级成一条警告，仍然允许用户点删除。
            setWarning(t('confirm.inspectFailed', { message: String(cause?.message ?? cause) }))
            setPhase('ready')
          }
        })()
        return () => {
          cancelled = true
        }
      }, [sessionId, t])

      // Esc 关闭（删除进行中不响应）
      react.useEffect(() => {
        const onKey = (event) => {
          if (event.key !== 'Escape') return
          if (phase === 'deleting') return
          event.stopPropagation()
          onClose()
        }
        window.addEventListener('keydown', onKey, true)
        return () => window.removeEventListener('keydown', onKey, true)
      }, [phase, onClose])

      const confirm = async () => {
        setPhase('deleting')
        setError(null)
        try {
          const data = await callApi('/delete', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId }),
          })
          setResult(data)
          setPhase('done')
        } catch (cause) {
          setError(String(cause?.message ?? cause))
          setPhase('error')
        }
      }

      const title = displayTitle || sessionId
      const busy = phase === 'deleting'
      // 只有这些状态才允许点删除。其余（运行中/不存在/已完成）都禁用。
      const canDelete = phase === 'ready'

      const lines = []
      if (phase === 'loading') {
        lines.push({ text: t('confirm.loading') })
      } else if (phase === 'ready' || phase === 'deleting') {
        lines.push({ text: t('confirm.body', { title }) })
        if (info?.archived) lines.push({ text: t('confirm.archived') })
        if (info !== null) lines.push({ text: t('confirm.size', { size: formatBytes(info.totalBytes) }) })
        lines.push({ text: t('confirm.irreversible'), tone: 'danger' })
        if (phase === 'deleting') lines.push({ text: t('confirm.pending') })
      } else if (phase === 'blocked') {
        lines.push({ text: t('confirm.running'), tone: 'danger' })
      } else if (phase === 'notfound') {
        lines.push({ text: t('confirm.notFound') })
      } else if (phase === 'done') {
        lines.push({ text: t('confirm.done', { size: formatBytes(result?.freedBytes) }) })
      } else if (phase === 'error') {
        lines.push({ text: t('confirm.failed', { message: error }), tone: 'danger' })
      }
      if (warning !== null && phase !== 'done') lines.push({ text: warning, tone: 'danger' })

      const confirmLabel = phase === 'deleting' ? t('confirm.pending') : t('confirm.action')
      const cancelLabel = phase === 'done' || phase === 'error' ? t('confirm.close') : t('confirm.cancel')

      return h(
        'div',
        { style: styles.overlay, onPointerDown: (event) => event.stopPropagation() },
        h('div', { style: styles.mask }),
        h(
          'div',
          { style: styles.panel, role: 'dialog', 'aria-modal': 'true' },
          h('div', { style: styles.title }, t('confirm.title')),
          ...lines.map((line, index) =>
            h(
              'div',
              { key: String(index), style: line.tone === 'danger' ? { ...styles.line, ...styles.danger } : styles.line },
              line.text,
            ),
          ),
          h(
            'div',
            { style: styles.footer },
            h(
              'button',
              { type: 'button', style: { ...styles.button, ...styles.cancel }, disabled: busy, onClick: onClose },
              cancelLabel,
            ),
            // 完成/失败后不再提供删除按钮，避免重复点击
            phase === 'done' || phase === 'error'
              ? null
              : h(
                  'button',
                  {
                    type: 'button',
                    style: {
                      ...styles.button,
                      ...styles.confirm,
                      ...(canDelete && !busy ? {} : styles.disabled),
                    },
                    disabled: !canDelete || busy,
                    onClick: confirm,
                  },
                  confirmLabel,
                ),
          ),
        ),
      )
    }

    /** 极小的外部 store：够 useSyncExternalStore 用，不引入额外依赖。 */
    function createStore(initial) {
      let value = initial
      const listeners = new Set()
      return {
        get: () => value,
        set: (next) => {
          value = next
          for (const listener of listeners) listener()
        },
        subscribe: (listener) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
      }
    }

    function apply(ctx) {
      // 1) 先注册字典，再 bind —— 顺序反了 t() 可能拿到空字典。
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'session-delete: dictionaries')
      const t = ctx.locale.bind(NS)

      const requestStore = createStore(null)
      let seq = 0

      // 2) 菜单项。order 900 让它排在归档（600）之后、落在菜单底部。
      ctx.effect(
        () =>
          ctx.contextMenus.register({
            id: 'session.delete',
            target: 'session',
            order: 900,
            resolve: (target) => [
              {
                id: 'delete',
                label: t('menu.deleteSession'),
                icon: { key: 'workspace.delete' },
                danger: true,
                separatorBefore: true,
                afterContent: true,
                failureLabel: t('confirm.failed', { message: '' }).trim(),
                run: () => {
                  requestStore.set({ key: ++seq, sessionId: target.sessionId, displayTitle: target.displayTitle })
                },
              },
            ],
          }),
        'session-delete: delete menu',
      )

      // 3) 确认框宿主：读 requestStore，有请求就渲染 DeleteDialog。
      function DeleteDialogHost() {
        const request = react.useSyncExternalStore(requestStore.subscribe, requestStore.get, requestStore.get)
        if (request === null) return null
        return h(DeleteDialog, {
          key: request.key,
          request,
          t,
          onClose: () => requestStore.set(null),
        })
      }

      ctx.effect(
        () =>
          ctx.slots.inject('shell.overlay', () =>
            ctx.slots.register({ name: 'shell.overlay', id: 'session-delete-dialog' }, DeleteDialogHost),
          ),
        'session-delete: confirm dialog',
      )
    }

    exports.apply = apply
    exports.inject = ['contextMenus', 'slots', 'locale']
    exports.locale = { zh, en }
    return module.exports
  },
})
