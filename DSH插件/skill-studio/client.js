window.__ModuleLoader__.load({
  id: '@local/skill-studio',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState } = React

    const NS = 'skill-studio'

    /** Panel id shared by the main-column page and the left-sidebar row. */
    const PANEL_ID = 'skill-studio'

    /** Frontmatter fence and the fields the local provider reads. */
    const FENCE = '---'
    const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

    // ---------------------------------------------------------------------
    // Copy
    // ---------------------------------------------------------------------

    const zh = {
      title: '技能工作室',
      navTitle: '技能工作室',
      intro: '查看并直接修改本机安装的所有 skill。保存时会校验 frontmatter 格式，并把上一版留成 .bak 快照。',
      search: '搜索名称或描述…',
      refresh: '刷新',
      loading: '正在读取技能…',
      loadFailed: '读取技能列表失败',
      retry: '重试',
      emptyCatalog: '还没有安装任何 skill。',
      emptyFilter: '没有匹配的技能。',
      clearFilter: '清除筛选',
      listLabel: '技能列表',
      sources: '来源',
      allSources: '全部来源',
      writable: '可编辑',
      readOnly: '只读',
      unreadable: '无法解析',
      selectPrompt: '从左侧选择一个 skill 开始查看或编辑。',
      readFailed: '读取这个 skill 失败',
      unsaved: '有未保存的修改',
      saved: '已保存',
      save: '保存',
      saving: '保存中…',
      revert: '放弃修改',
      create: '新建 skill',
      creating: '创建中…',
      remove: '删除',
      confirmRemove: '确定删除？会保留一份 .bak 快照。',
      cancel: '取消',
      confirm: '确定',
      frontmatter: 'Frontmatter',
      body: '正文',
      siblings: '随附文件',
      shadowed: '被覆盖的同名副本',
      warnings: '部分目录读取失败',
      valid: '格式正确，可被加载',
      invalid: '原文件不会被加载',
      noFence: '这个文件没有 frontmatter 段，只能按正文修改；保存后仍不会被加载。',
      sha: '指纹',
      size: '大小',
      modified: '修改时间',
      modelOff: '模型不可调用',
      slashOff: '斜杠命令不可用',
      nameField: '名称',
      nameHint: '小写字母、数字与连字符，例如 my-new-skill',
      nameInvalid: '只能用 kebab-case：小写字母、数字、连字符',
      descField: '描述',
      descRequired: '描述不能为空',
      whenField: '何时使用（可选）',
      rootField: '根目录',
      bodyField: '正文 Markdown',
      noWritableRoot: '没有可写入的根目录。',
      staleWarn: '这个文件在磁盘上已被改动，你的修改没有写入。',
      reload: '重新载入磁盘版本',
      forceSave: '仍然覆盖',
      savedBackup: '上一版',
      errorPrefix: '操作失败',
      switchWarn: '当前 skill 有未保存的修改，切换会丢失这些修改。',
      discardSwitch: '丢弃修改并切换',
      saveSwitch: '保存并切换',
      stayHere: '留在这里',
      roHint: '此目录由其他工具管理，只读',
      sandboxBlocked: '保存被文件权限策略阻止',
      notWritableRoot: '这个 skill 不在可写入的目录里',
      tooLarge: '文件太大，无法在这里编辑',
      notFound: '文件已不存在',
      exists: '同名目录已存在',
      refreshDone: '已刷新',
    }
    const en = {
      title: 'Skill Studio',
      navTitle: 'Skill studio',
      intro: 'Browse and edit every skill installed on this machine. Saving validates the frontmatter and keeps the previous version as a .bak snapshot.',
      search: 'Search names or descriptions…',
      refresh: 'Refresh',
      loading: 'Reading skills…',
      loadFailed: 'Could not read the skill list',
      retry: 'Retry',
      emptyCatalog: 'No skills are installed yet.',
      emptyFilter: 'No skill matches.',
      clearFilter: 'Clear filters',
      listLabel: 'Skill list',
      sources: 'Source',
      allSources: 'All sources',
      writable: 'Editable',
      readOnly: 'Read-only',
      unreadable: 'Unparseable',
      selectPrompt: 'Pick a skill on the left to read or edit it.',
      readFailed: 'Could not read this skill',
      unsaved: 'Unsaved changes',
      saved: 'Saved',
      save: 'Save',
      saving: 'Saving…',
      revert: 'Revert',
      create: 'New skill',
      creating: 'Creating…',
      remove: 'Delete',
      confirmRemove: 'Delete this skill? A .bak snapshot is kept.',
      cancel: 'Cancel',
      confirm: 'Confirm',
      frontmatter: 'Frontmatter',
      body: 'Body',
      siblings: 'Files that travel with it',
      shadowed: 'Shadowed copies of the same name',
      warnings: 'Some roots could not be read',
      valid: 'Valid, loads as a skill',
      invalid: 'The file on disk will not load',
      noFence: 'This file has no frontmatter block, so only the body can be edited; it will still not load after saving.',
      sha: 'Fingerprint',
      size: 'Size',
      modified: 'Modified',
      modelOff: 'Model invocation off',
      slashOff: 'Slash command off',
      nameField: 'Name',
      nameHint: 'Lowercase letters, digits, and hyphens, such as my-new-skill',
      nameInvalid: 'Kebab-case only: lowercase letters, digits, and hyphens',
      descField: 'Description',
      descRequired: 'Description must not be empty',
      whenField: 'When to use (optional)',
      rootField: 'Root',
      bodyField: 'Body markdown',
      noWritableRoot: 'No writable root is available.',
      staleWarn: 'This file changed on disk, so your edit was not written.',
      reload: 'Reload from disk',
      forceSave: 'Overwrite anyway',
      savedBackup: 'Previous version',
      errorPrefix: 'Action failed',
      switchWarn: 'This skill has unsaved changes; switching discards them.',
      discardSwitch: 'Discard and switch',
      saveSwitch: 'Save and switch',
      stayHere: 'Stay here',
      roHint: 'Managed by another tool; read-only',
      sandboxBlocked: 'The file permission policy blocked the save',
      notWritableRoot: 'This skill is not inside a writable root',
      tooLarge: 'The file is too large to edit here',
      notFound: 'The file is gone',
      exists: 'A directory with that name already exists',
      refreshDone: 'Refreshed',
    }

    // ---------------------------------------------------------------------
    // Text <-> fields
    // ---------------------------------------------------------------------

    /**
     * Split a SKILL.md into its frontmatter and body. Pure, and computed on
     * every render rather than cached on the draft: a cached split is what
     * made the frontmatter box silently reject typing.
     * @param text - the whole file.
     * @returns the two editable halves, or `frontmatter: null` when the file has no block.
     */
    function splitText(text) {
      const source = typeof text === 'string' ? text : ''
      const firstBreak = source.indexOf('\n')
      if (firstBreak < 0 || source.slice(0, firstBreak).replace(/\r$/u, '') !== FENCE) {
        return { frontmatter: null, body: source }
      }
      const start = firstBreak + 1
      let lineStart = start
      while (lineStart <= source.length) {
        const nextBreak = source.indexOf('\n', lineStart)
        const lineEnd = nextBreak < 0 ? source.length : nextBreak
        if (source.slice(lineStart, lineEnd).replace(/\r$/u, '') === FENCE) {
          const bodyStart = nextBreak < 0 ? source.length : nextBreak + 1
          return {
            frontmatter: source.slice(start, lineStart),
            body: source.slice(bodyStart).replace(/^\n/u, ''),
          }
        }
        if (nextBreak < 0) break
        lineStart = nextBreak + 1
      }
      return { frontmatter: null, body: source }
    }

    /**
     * Join the two halves back into one file.
     * @param frontmatter - text between the fences.
     * @param body - text after the closing fence.
     * @returns the file text.
     */
    function joinText(frontmatter, body) {
      return `${FENCE}\n${frontmatter.replace(/\n+$/u, '')}\n${FENCE}\n\n${body.replace(/^\n+/u, '')}`
    }

    // ---------------------------------------------------------------------
    // Shared micro-components
    // ---------------------------------------------------------------------

    function Button({ children, onClick, disabled, tone, ...rest }) {
      return h('button', {
        type: 'button',
        className: `ss-btn${tone === 'primary' ? ' ss-btn-primary' : ''}${tone === 'danger' ? ' ss-btn-danger' : ''}`,
        onClick,
        disabled: disabled === true,
        ...rest,
      }, children)
    }

    function Chip({ children, tone }) {
      return h('span', { className: `ss-chip${tone === undefined ? '' : ` ss-chip-${tone}`}` }, children)
    }

    function Tag({ children, tone, title }) {
      return h('span', { className: `ss-tag${tone === undefined ? '' : ` ss-tag-${tone}`}`, title }, children)
    }

    function Banner({ kind, children, role, action }) {
      return h('div', {
        className: `ss-banner ss-banner-${kind}`,
        ...(role === undefined ? {} : { role }),
      }, [
        h('span', { key: 'text', className: 'ss-banner-text' }, children),
        action === undefined ? null : h('span', { key: 'action', className: 'ss-banner-action' }, action),
      ].filter(Boolean))
    }

    function relativeTime(timestamp, language) {
      const minutes = Math.round((Date.now() - timestamp) / 60000)
      if (minutes < 1) return language === 'zh' ? '刚刚' : 'just now'
      if (minutes < 60) return language === 'zh' ? `${minutes} 分钟前` : `${minutes} min ago`
      const hours = Math.round(minutes / 60)
      if (hours < 24) return language === 'zh' ? `${hours} 小时前` : `${hours} h ago`
      const days = Math.round(hours / 24)
      if (days < 30) return language === 'zh' ? `${days} 天前` : `${days} d ago`
      return new Date(timestamp).toLocaleDateString(language === 'zh' ? 'zh-CN' : 'en-US')
    }

    function formatBytes(bytes) {
      if (bytes < 1024) return `${bytes} B`
      if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
      return `${(bytes / 1024 / 1024).toFixed(1)} MB`
    }

    const SOURCE_LABELS = {
      'user-dsh': '~/.dsh/skills',
      'user-agents': '~/.agents/skills',
      'project-dsh': '.dsh/skills',
      'project-agents': '.agents/skills',
      custom: 'custom',
    }
    const SOURCE_TONES = {
      'user-dsh': 'outline',
      'user-agents': 'business',
      'project-dsh': 'success',
      'project-agents': 'success',
      custom: 'muted',
    }

    // ---------------------------------------------------------------------
    // Host failure -> readable text
    // ---------------------------------------------------------------------

    /**
     * Turn a host failure into localized text, keeping the raw message as the
     * tooltip so a code this page does not know still says something useful.
     * @param failure - the rejection value.
     * @param t - translator.
     * @returns `{ text, code, detail, stale }` for the banner and its actions.
     */
    function describeFailure(failure, t) {
      const code = typeof failure?.code === 'string' ? failure.code : undefined
      const detail = String(failure?.message ?? failure)
      const known = {
        'skill-studio/stale': t('staleWarn'),
        'skill-studio/read-only': t('notWritableRoot'),
        'skill-studio/sandbox': `${t('sandboxBlocked')}: ${detail}`,
        'skill-studio/too-large': t('tooLarge'),
        'skill-studio/not-found': t('notFound'),
        'skill-studio/exists': t('exists'),
        'skill-studio/bad-request': detail,
      }
      return {
        text: known[code] ?? `${t('errorPrefix')}: ${detail}`,
        detail,
        code,
        stale: code === 'skill-studio/stale',
      }
    }

    // ---------------------------------------------------------------------
    // Styles: theme tokens only, rendered as an element so unmounting removes them
    // ---------------------------------------------------------------------

    const CSS = `
.ss-root { display: flex; flex-direction: column; box-sizing: border-box; width: 100%; height: 100%; min-width: 0;
  min-height: 0; container-type: inline-size; color: var(--dsw-alias-label-primary); font-size: 13px; }
.ss-bar { flex: none; display: flex; flex-direction: column; gap: 8px;
  padding: calc(20px + var(--dsh-frame-top-clearance, 0px)) clamp(16px, 3vw, 32px) 12px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l2); }
.ss-title { margin: 0; font-size: 18px; font-weight: 600; }
.ss-intro { margin: 0; font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-tertiary); }
.ss-body { flex: 1 1 auto; min-height: 0; overflow: hidden; display: flex; flex-direction: column; gap: 10px;
  padding: 12px clamp(16px, 3vw, 32px) 16px; }
.ss-toolbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; flex: none; }
.ss-search { flex: 1 1 200px; min-width: 140px; height: 30px; padding: 0 10px; border-radius: 8px;
  border: 0.5px solid var(--dsw-alias-border-l3); background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary); font: inherit; }
.ss-select { height: 30px; padding: 0 8px; border-radius: 8px; border: 0.5px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font: inherit; }
.ss-btn { height: 28px; padding: 0 10px; border-radius: 8px; border: 0.5px solid var(--dsw-alias-border-l3);
  background: transparent; color: var(--dsw-alias-label-primary); font: inherit; cursor: pointer; white-space: nowrap; }
.ss-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.ss-btn:disabled { opacity: 0.45; cursor: default; }
.ss-btn-primary { background: var(--dsw-alias-brand-primary); border-color: transparent;
  color: var(--dsw-alias-label-primary-foreground); }
.ss-btn-primary:hover:not(:disabled) { opacity: 0.9; }
.ss-btn-danger { color: var(--dsw-alias-state-error-primary); border-color: var(--dsw-alias-border-l3); }
.ss-btn-danger:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover-danger); }
.ss-panes { display: grid; grid-template-columns: minmax(220px, 300px) minmax(0, 1fr); gap: 12px;
  flex: 1 1 auto; min-height: 0; min-width: 0; }
@container (max-width: 760px) { .ss-panes { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 32%) minmax(0, 1fr); } }
.ss-list { display: flex; flex-direction: column; gap: 2px; min-height: 0; overflow: auto; padding: 4px;
  border: 0.5px solid var(--dsw-alias-border-l2); border-radius: 10px; background: var(--dsw-alias-bg-base); }
.ss-item { display: flex; flex-direction: column; gap: 2px; padding: 7px 9px; border-radius: 8px; border: 0;
  border-left: 2px solid transparent; background: transparent; text-align: left; font: inherit; color: inherit; cursor: pointer; }
.ss-item:hover { background: var(--dsw-alias-interactive-bg-hover); }
.ss-item[aria-current="true"] { background: var(--dsw-alias-interactive-bg-hover);
  border-left-color: var(--dsw-alias-label-primary); }
.ss-item[aria-current="true"] .ss-item-name { font-weight: 700; }
.ss-item-name { font-weight: 600; font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ss-item-desc { color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 16px;
  overflow: hidden; text-overflow: ellipsis; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.ss-item-meta { display: flex; gap: 4px; align-items: center; flex-wrap: wrap; margin-top: 1px; }
.ss-detail { display: flex; flex-direction: column; gap: 10px; min-width: 0; min-height: 0; overflow: auto; }
.ss-card { display: flex; flex-direction: column; gap: 8px; padding: 12px; border-radius: 10px;
  border: 0.5px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-base); }
.ss-detail > .ss-card:first-child { position: sticky; top: 0; z-index: 1; }
.ss-card-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.ss-card-title { margin: 0; font-size: 15px; font-weight: 600; word-break: break-all; }
.ss-spacer { flex: 1 1 auto; }
.ss-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.ss-path { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px;
  color: var(--dsw-alias-label-tertiary); word-break: break-all; }
.ss-textarea { width: 100%; box-sizing: border-box; min-height: 88px; resize: vertical; padding: 8px 10px; border-radius: 8px;
  border: 0.5px solid var(--dsw-alias-border-l3); background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary); font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px; line-height: 18px; }
.ss-textarea[data-body="true"] { min-height: 260px; }
.ss-textarea[aria-readonly="true"] { background: var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-base));
  color: var(--dsw-alias-label-secondary); }
.ss-input { width: 100%; box-sizing: border-box; height: 30px; padding: 0 10px; border-radius: 8px;
  border: 0.5px solid var(--dsw-alias-border-l3); background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary); font: inherit; }
.ss-label { font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-secondary); }
.ss-field { display: flex; flex-direction: column; gap: 4px; }
.ss-hint { font-size: 11.5px; color: var(--dsw-alias-label-tertiary); }
.ss-hint[data-error="true"] { color: var(--dsw-alias-state-error-primary); }
.ss-chip { display: inline-flex; align-items: center; gap: 4px; height: 20px; padding: 0 7px; border-radius: 999px;
  font-size: 11px; background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-secondary); }
.ss-chip-warn { background: var(--dsw-alias-state-warn-tertiary, var(--dsw-alias-interactive-bg-hover));
  color: var(--dsw-alias-label-primary); }
.ss-chip-danger { background: var(--dsw-alias-state-error-tertiary, var(--dsw-alias-interactive-bg-hover-danger));
  color: var(--dsw-alias-label-primary); }
.ss-tag { display: inline-flex; align-items: center; height: 18px; padding: 0 6px; border-radius: 5px; font-size: 11px;
  border: 0.5px solid var(--dsw-alias-border-l3); color: var(--dsw-alias-label-secondary); background: transparent; }
.ss-tag-business { color: var(--dsw-alias-state-business-primary); border-color: var(--dsw-alias-state-business-primary); }
.ss-tag-success { color: var(--dsw-alias-state-success-primary); border-color: var(--dsw-alias-state-success-primary); }
.ss-tag-warn { color: var(--dsw-alias-state-warn-label, var(--dsw-alias-label-secondary));
  border-color: var(--dsw-alias-state-warn-label, var(--dsw-alias-border-l3)); }
.ss-tag-error { color: var(--dsw-alias-state-error-primary); border-color: var(--dsw-alias-state-error-primary); }
.ss-tag-muted, .ss-tag-outline { color: var(--dsw-alias-label-tertiary); }
.ss-banner { display: flex; align-items: flex-start; gap: 8px; padding: 8px 10px; border-radius: 8px;
  font-size: 12px; line-height: 18px; border: 0.5px solid transparent; }
.ss-banner-text { flex: 1 1 auto; min-width: 0; }
.ss-banner-action { flex: none; display: flex; gap: 6px; }
.ss-banner-error { color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-state-error-tertiary, var(--dsw-alias-interactive-bg-hover-danger));
  border-color: var(--dsw-alias-state-error-primary); }
.ss-banner-warn { color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-state-warn-tertiary, var(--dsw-alias-interactive-bg-hover));
  border-color: var(--dsw-alias-state-warn-label, var(--dsw-alias-border-l2)); }
.ss-banner-ok { color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-state-success-tertiary, var(--dsw-alias-interactive-bg-hover));
  border-color: var(--dsw-alias-state-success-primary); }
.ss-muted { color: var(--dsw-alias-label-tertiary); font-size: 12px; }
.ss-empty { display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 28px 12px;
  text-align: center; color: var(--dsw-alias-label-tertiary); }
.ss-inline-list { display: flex; flex-wrap: wrap; gap: 6px; }
.ss-mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.ss-dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; display: inline-block; }
.ss-center { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px;
  flex: 1 1 auto; min-height: 180px; }
`

    function Styles() {
      return h('style', null, CSS)
    }

    // ---------------------------------------------------------------------
    // Page
    // ---------------------------------------------------------------------

    function SkillStudioPage(props) {
      const studio = props.studio
      const language = props.language
      const t = useCallback(key => (language === 'zh' ? zh : en)[key] ?? en[key] ?? key, [language])

      const [catalog, setCatalog] = useState({ status: 'loading' })
      const [query, setQuery] = useState('')
      const [sourceFilter, setSourceFilter] = useState('all')
      const [selected, setSelected] = useState(undefined)
      const [draft, setDraft] = useState(undefined)
      const [readState, setReadState] = useState({ status: 'idle' })
      const [busy, setBusy] = useState(undefined)
      const [failure, setFailure] = useState(undefined)
      const [notice, setNotice] = useState(undefined)
      const [creating, setCreating] = useState(false)
      const [pendingRemove, setPendingRemove] = useState(false)
      const [pendingSwitch, setPendingSwitch] = useState(undefined)
      const mounted = useRef(true)
      // Token so a slow read cannot overwrite a newer selection.
      const readToken = useRef(0)
      useEffect(() => () => { mounted.current = false }, [])

      const asFailure = useCallback(value => describeFailure(value, t), [t])

      const load = useCallback(async () => {
        setFailure(undefined)
        try {
          const result = await studio.list(undefined, undefined)
          if (!mounted.current) return
          setCatalog({ status: 'ready', ...result })
          setSelected(current => (current !== undefined && result.skills.some(skill => skill.path === current) ? current : undefined))
        } catch (error) {
          if (!mounted.current) return
          setCatalog({ status: 'error' })
          setFailure(asFailure(error))
        }
      }, [asFailure, studio])

      useEffect(() => { void load() }, [load])

      const openNow = useCallback(async (entry) => {
        const token = readToken.current + 1
        readToken.current = token
        setSelected(entry.path)
        setDraft(undefined)
        setReadState({ status: 'reading' })
        setPendingSwitch(undefined)
        setPendingRemove(false)
        setNotice(undefined)
        try {
          const detail = await studio.read(entry.path)
          if (!mounted.current || readToken.current !== token) return
          setDraft({ ...detail, dirty: false })
          setReadState({ status: 'ready' })
        } catch (error) {
          if (!mounted.current || readToken.current !== token) return
          setReadState({ status: 'error', failure: asFailure(error) })
        }
      }, [asFailure, studio])

      const open = useCallback(async (entry) => {
        if (draft?.dirty === true && draft.path !== entry.path) {
          setPendingSwitch(entry)
          return
        }
        await openNow(entry)
      }, [draft, openNow])

      const updateText = useCallback((text) => {
        setDraft(current => (current === undefined ? current : { ...current, text, dirty: true }))
        setNotice(undefined)
        setFailure(undefined)
      }, [])

      const reloadFromDisk = useCallback(async () => {
        if (draft === undefined) return
        await openNow({ path: draft.path })
      }, [draft, openNow])

      const save = useCallback(async (force) => {
        if (draft === undefined) return
        setBusy('save')
        setFailure(undefined)
        try {
          const result = await studio.write(draft.path, draft.text, force === true ? undefined : draft.sha256, undefined)
          if (!mounted.current) return
          const detail = await studio.read(result.path)
          if (!mounted.current) return
          setDraft({ ...detail, dirty: false })
          setReadState({ status: 'ready' })
          setNotice({
            kind: result.valid ? 'ok' : 'warn',
            text: result.valid
              ? t('saved')
              : `${t('invalid')}: ${(result.errors ?? []).join('; ')}`,
            backup: result.backupPath,
          })
          await load()
        } catch (error) {
          if (mounted.current) setFailure(asFailure(error))
        } finally {
          if (mounted.current) setBusy(undefined)
        }
      }, [asFailure, draft, load, studio, t])

      const remove = useCallback(async () => {
        if (draft === undefined) return
        setBusy('remove')
        try {
          await studio.remove(draft.path)
          if (!mounted.current) return
          setPendingRemove(false)
          setDraft(undefined)
          setSelected(undefined)
          setReadState({ status: 'idle' })
          setNotice(undefined)
          await load()
        } catch (error) {
          if (mounted.current) setFailure(asFailure(error))
        } finally {
          if (mounted.current) setBusy(undefined)
        }
      }, [asFailure, draft, load, studio])

      const create = useCallback(async (form) => {
        setBusy('create')
        setFailure(undefined)
        try {
          const result = await studio.create(form)
          if (!mounted.current) return
          setCreating(false)
          await load()
          if (mounted.current) await openNow({ path: result.path })
        } catch (error) {
          if (mounted.current) setFailure(asFailure(error))
        } finally {
          if (mounted.current) setBusy(undefined)
        }
      }, [asFailure, load, openNow, studio])

      const discardAndSwitch = useCallback(async () => {
        const target = pendingSwitch
        if (target === undefined) return
        await openNow(target)
      }, [openNow, pendingSwitch])

      const saveAndSwitch = useCallback(async () => {
        const target = pendingSwitch
        if (target === undefined || draft === undefined) return
        setBusy('save')
        try {
          await studio.write(draft.path, draft.text, draft.sha256, undefined)
          if (!mounted.current) return
          setPendingSwitch(undefined)
          await openNow(target)
          await load()
        } catch (error) {
          if (mounted.current) setFailure(asFailure(error))
        } finally {
          if (mounted.current) setBusy(undefined)
        }
      }, [asFailure, draft, load, openNow, pendingSwitch, studio])

      // ---- Derived view state ----

      const skills = catalog.status === 'ready' ? catalog.skills : []
      const roots = catalog.status === 'ready' ? catalog.roots : []
      const warnings = catalog.status === 'ready' ? catalog.warnings : []
      const writableRoots = roots.filter(root => root.writable)
      const rowWritable = skill => writableRoots.some(root => skill.path.startsWith(`${root.path}/`))
      const sources = useMemo(() => [...new Set(skills.map(skill => skill.source))].sort(), [skills])
      const needle = query.trim().toLowerCase()
      const filtered = useMemo(() => skills.filter((skill) => {
        if (sourceFilter !== 'all' && skill.source !== sourceFilter) return false
        if (needle.length === 0) return true
        return skill.name.toLowerCase().includes(needle) || skill.description.toLowerCase().includes(needle)
      }), [skills, needle, sourceFilter])

      // Writability follows the file's own path, not the list row: a save that
      // makes a file unparseable must not also make it look read-only.
      const editable = draft !== undefined && rowWritable({ path: draft.path })
      const draftWritableRoot = draft === undefined
        ? undefined
        : writableRoots.find(root => draft.path.startsWith(`${root.path}/`))
      const dirty = draft?.dirty === true
      const readOnlyReason = draftWritableRoot === undefined
        ? (roots.find(root => !root.writable && draft !== undefined && draft.path.startsWith(`${root.path}/`))?.readOnlyReason ?? t('notWritableRoot'))
        : undefined

      // ---- Render ----

      const header = h('div', { key: 'bar', className: 'ss-bar' }, [
        h('h1', { key: 'title', className: 'ss-title' }, t('title')),
        h('p', { key: 'intro', className: 'ss-intro' }, t('intro')),
        h('div', { key: 'toolbar', className: 'ss-toolbar' }, [
          h('input', {
            key: 'search',
            className: 'ss-search',
            type: 'search',
            value: query,
            placeholder: t('search'),
            'aria-label': t('search'),
            onChange: event => setQuery(event.target.value),
          }),
          h('select', {
            key: 'sources',
            className: 'ss-select',
            value: sourceFilter,
            'aria-label': t('sources'),
            onChange: event => setSourceFilter(event.target.value),
          }, [
            h('option', { key: 'all', value: 'all' }, `${t('allSources')} (${skills.length})`),
            ...sources.map(source => h('option', { key: source, value: source },
              `${SOURCE_LABELS[source] ?? source} (${skills.filter(skill => skill.source === source).length})`)),
          ]),
          h(Button, {
            key: 'new',
            onClick: () => { setCreating(true); setFailure(undefined) },
            disabled: writableRoots.length === 0,
            title: writableRoots.length === 0 ? t('noWritableRoot') : undefined,
          }, t('create')),
          h(Button, { key: 'refresh', onClick: () => { void load() }, disabled: busy !== undefined }, t('refresh')),
        ]),
      ])

      if (catalog.status === 'loading') {
        return h('div', { className: 'ss-root' }, [
          h(Styles, { key: 'styles' }),
          header,
          h('div', { key: 'body', className: 'ss-body' },
            h('div', { className: 'ss-center' }, h('p', { className: 'ss-muted' }, t('loading')))),
        ])
      }

      if (catalog.status === 'error') {
        return h('div', { className: 'ss-root' }, [
          h(Styles, { key: 'styles' }),
          header,
          h('div', { key: 'body', className: 'ss-body' },
            h('div', { className: 'ss-center' }, [
              h(Banner, { key: 'b', kind: 'error', role: 'alert' }, `${t('loadFailed')}: ${failure?.text ?? ''}`),
              h(Button, { key: 'retry', tone: 'primary', onClick: () => { void load() } }, t('retry')),
            ])),
        ])
      }

      const draftPane = draft !== undefined
        ? h(Editor, {
          key: 'editor',
          t,
          language,
          entry: skills.find(skill => skill.path === draft.path),
          draft,
          editable,
          dirty,
          busy,
          pendingRemove,
          readOnlyReason,
          failure,
          onText: updateText,
          onSave: () => { void save(false) },
          onForceSave: () => { void save(true) },
          onReload: () => { void reloadFromDisk() },
          onRequestRemove: () => setPendingRemove(true),
          onCancelRemove: () => setPendingRemove(false),
          onConfirmRemove: () => { void remove() },
        })
        : readState.status === 'reading'
          ? h('div', { key: 'reading', className: 'ss-card ss-center' }, h('p', { className: 'ss-muted' }, t('loading')))
          : readState.status === 'error'
            ? h('div', { key: 'read-failed', className: 'ss-card ss-center' }, [
              h(Banner, { key: 'b', kind: 'error', role: 'alert' }, `${t('readFailed')}: ${readState.failure?.text ?? ''}`),
              h(Button, { key: 'retry', onClick: () => { if (selected !== undefined) void openNow({ path: selected }) } }, t('retry')),
            ])
            : h('div', { key: 'idle', className: 'ss-card ss-center' }, h('p', { className: 'ss-muted' }, t('selectPrompt')))

      return h('div', { className: 'ss-root' }, [
        h(Styles, { key: 'styles' }),
        header,
        h('div', { key: 'body', className: 'ss-body' }, [
          // One feedback slot, above the panes, so a stale-save or a read-only
          // refusal is visible next to the action that caused it.
          failure === undefined ? null : h(Banner, { key: 'failure', kind: 'error', role: 'alert' }, [
            failure.text,
            failure.stale
              ? h('span', { key: 'actions' }, [
                h(Button, { key: 'reload', onClick: () => { void reloadFromDisk() } }, t('reload')),
                h(Button, { key: 'force', tone: 'danger', onClick: () => { void save(true) } }, t('forceSave')),
              ])
              : null,
          ].filter(Boolean)),
          notice === undefined ? null : h(Banner, { key: 'notice', kind: notice.kind, role: 'status' },
            `${notice.text}${notice.backup === undefined ? '' : ` · ${t('savedBackup')} ${notice.backup.split('/').pop()}`}`),
          warnings.length === 0 ? null : h(Banner, { key: 'warn', kind: 'warn' }, `${t('warnings')}: ${warnings.join(' · ')}`),
          pendingSwitch === undefined ? null : h(Banner, { key: 'switch', kind: 'warn' }, [
            t('switchWarn'),
            h('span', { key: 'a', className: 'ss-row' }, [
              h(Button, { key: 'save', tone: 'primary', onClick: () => { void saveAndSwitch() }, disabled: busy !== undefined }, t('saveSwitch')),
              h(Button, { key: 'discard', tone: 'danger', onClick: () => { void discardAndSwitch() }, disabled: busy !== undefined }, t('discardSwitch')),
              h(Button, { key: 'stay', onClick: () => setPendingSwitch(undefined) }, t('stayHere')),
            ]),
          ]),
          creating ? h(CreateForm, {
            key: 'create',
            t,
            roots: writableRoots,
            busy: busy === 'create',
            onCancel: () => setCreating(false),
            onSubmit: form => { void create(form) },
          }) : null,
          h('div', { key: 'panes', className: 'ss-panes' }, [
            h('div', { key: 'list', className: 'ss-list', role: 'group', 'aria-label': t('listLabel') },
              filtered.length === 0
                ? h('div', { className: 'ss-empty' }, [
                  h('span', { key: 'm' }, skills.length === 0 ? t('emptyCatalog') : t('emptyFilter')),
                  skills.length === 0
                    ? null
                    : h(Button, { key: 'clear', onClick: () => { setQuery(''); setSourceFilter('all') } }, t('clearFilter')),
                  skills.length === 0 && writableRoots.length > 0
                    ? h(Button, { key: 'new', tone: 'primary', onClick: () => setCreating(true) }, t('create'))
                    : null,
                ].filter(Boolean))
                : filtered.map(skill => h('button', {
                  key: skill.path,
                  type: 'button',
                  className: 'ss-item',
                  'aria-current': skill.path === selected ? 'true' : undefined,
                  title: skill.path,
                  onClick: () => { void open(skill) },
                }, [
                  h('span', { key: 'name', className: 'ss-item-name' }, skill.name),
                  h('span', { key: 'desc', className: 'ss-item-desc' }, skill.description.length === 0 ? '—' : skill.description),
                  h('span', { key: 'meta', className: 'ss-item-meta' }, [
                    h(Tag, { key: 'source', tone: SOURCE_TONES[skill.source] }, SOURCE_LABELS[skill.source] ?? skill.source),
                    rowWritable(skill) ? null : h(Tag, { key: 'ro', tone: 'muted', title: t('roHint') }, t('readOnly')),
                    skill.valid === false ? h(Tag, { key: 'bad', tone: 'error', title: skill.problem }, t('unreadable')) : null,
                    skill.modelInvocable ? null : h(Tag, { key: 'model', tone: 'muted' }, t('modelOff')),
                    skill.userInvocable ? null : h(Tag, { key: 'slash', tone: 'muted' }, t('slashOff')),
                    (skill.shadowed?.length ?? 0) === 0 ? null
                      : h(Tag, { key: 'shadow', tone: 'muted' }, `+${skill.shadowed.length}`),
                  ].filter(Boolean)),
                ]))),
            h('div', { key: 'detail', className: 'ss-detail' }, draftPane),
          ]),
        ]),
      ])
    }

    // ---------------------------------------------------------------------
    // Editor
    // ---------------------------------------------------------------------

    function Editor({
      t, language, entry, draft, editable, dirty, busy, pendingRemove, readOnlyReason, failure,
      onText, onSave, onForceSave, onReload, onRequestRemove, onCancelRemove, onConfirmRemove,
    }) {
      // Derived on every render; never cached on the draft.
      const { frontmatter, body } = splitText(draft.text)
      const errors = draft.errors ?? []
      const disabled = busy !== undefined
      const readOnly = !editable

      return [
        h('div', { key: 'head', className: 'ss-card' }, [
          h('div', { key: 'title-row', className: 'ss-card-head' }, [
            h('h2', { key: 'name', className: 'ss-card-title' }, draft.name ?? entry?.name ?? 'SKILL.md'),
            h(Tag, { key: 'source', tone: SOURCE_TONES[entry?.source] }, SOURCE_LABELS[entry?.source] ?? entry?.source ?? ''),
            editable ? h(Tag, { key: 'rw', tone: 'success' }, t('writable')) : h(Tag, { key: 'ro', tone: 'muted', title: readOnlyReason }, t('readOnly')),
            dirty ? h(Chip, { key: 'dirty', tone: 'warn' }, h('span', { className: 'ss-dot' }), t('unsaved')) : null,
            h('span', { key: 'spacer', className: 'ss-spacer' }),
            ...(editable ? [
              h(Button, { key: 'save', tone: 'primary', disabled: disabled || !dirty, onClick: onSave }, busy === 'save' ? t('saving') : t('save')),
              h(Button, { key: 'revert', disabled: disabled || !dirty, onClick: onReload }, t('revert')),
              h(Button, { key: 'remove', tone: 'danger', disabled, onClick: onRequestRemove }, t('remove')),
            ] : []),
          ]),
          h('div', { key: 'path', className: 'ss-row' }, h('span', { className: 'ss-path' }, draft.path)),
          h('div', { key: 'facts', className: 'ss-row ss-muted' }, [
            h('span', { key: 'size' }, `${t('size')} ${formatBytes(draft.size)}`),
            h('span', { key: 'modified' }, `${t('modified')} ${relativeTime(draft.modifiedAt, language)}`),
            h('span', { key: 'sha', className: 'ss-mono', title: draft.sha256 }, `${t('sha')} ${draft.sha256.slice(0, 8)}`),
          ]),
          errors.length === 0
            ? h(Banner, { key: 'valid', kind: 'ok' }, t('valid'))
            : h(Banner, { key: 'invalid', kind: 'warn' }, `${t('invalid')}: ${errors.join('; ')}`),
          readOnly
            ? h(Banner, { key: 'ro-note', kind: 'warn' }, readOnlyReason ?? t('roHint'))
            : null,
          pendingRemove ? h('div', { key: 'confirm', className: 'ss-row' }, [
            h('span', { key: 'q', className: 'ss-muted' }, t('confirmRemove')),
            h(Button, { key: 'yes', tone: 'danger', disabled, onClick: onConfirmRemove }, t('confirm')),
            h(Button, { key: 'no', disabled, onClick: onCancelRemove }, t('cancel')),
          ]) : null,
        ]),
        frontmatter === null
          ? h(Banner, { key: 'nofence', kind: 'warn' }, t('noFence'))
          : h('div', { key: 'frontmatter', className: 'ss-card' }, [
            h('label', { key: 'label', className: 'ss-label', htmlFor: 'ss-frontmatter' }, t('frontmatter')),
            h('textarea', {
              key: 'fm',
              id: 'ss-frontmatter',
              className: 'ss-textarea',
              spellCheck: false,
              readOnly,
              'aria-readonly': String(readOnly),
              'aria-label': t('frontmatter'),
              value: frontmatter,
              onChange: event => onText(joinText(event.target.value, body)),
            }),
          ]),
        h('div', { key: 'body', className: 'ss-card' }, [
          h('label', { key: 'label', className: 'ss-label', htmlFor: 'ss-body' }, t('body')),
          h('textarea', {
            key: 'body',
            id: 'ss-body',
            className: 'ss-textarea',
            'data-body': 'true',
            spellCheck: false,
            readOnly,
            'aria-readonly': String(readOnly),
            'aria-label': t('body'),
            value: body,
            onChange: event => onText(joinText(frontmatter ?? '', event.target.value)),
          }),
        ]),
        (draft.siblings?.length ?? 0) === 0 ? null : h('div', { key: 'siblings', className: 'ss-card' }, [
          h('span', { key: 'label', className: 'ss-label' }, t('siblings')),
          h('div', { key: 'list', className: 'ss-inline-list' },
            draft.siblings.map(item => h(Tag, { key: item.name, tone: 'muted' }, `${item.name}${item.kind === 'directory' ? '/' : ''}`))),
        ]),
        (entry?.shadowed?.length ?? 0) === 0 ? null : h('div', { key: 'shadowed', className: 'ss-card' }, [
          h('span', { key: 'label', className: 'ss-label' }, t('shadowed')),
          h('div', { key: 'list', className: 'ss-inline-list' },
            entry.shadowed.map(copy => h('span', { key: copy.path, className: 'ss-path' }, `${SOURCE_LABELS[copy.source] ?? copy.source} · ${copy.path}`))),
        ]),
      ].filter(Boolean)
    }

    // ---------------------------------------------------------------------
    // Create form
    // ---------------------------------------------------------------------

    function CreateForm({ t, roots, busy, onCancel, onSubmit }) {
      const [root, setRoot] = useState(roots[0]?.path ?? '')
      const [name, setName] = useState('')
      const [description, setDescription] = useState('')
      const [whenToUse, setWhenToUse] = useState('')
      const [body, setBody] = useState('')
      const [touched, setTouched] = useState(false)

      if (roots.length === 0) {
        return h('div', { className: 'ss-card' }, [
          h('span', { key: 'l', className: 'ss-label' }, t('create')),
          h('p', { key: 'm', className: 'ss-muted' }, t('noWritableRoot')),
          h('div', { key: 'a', className: 'ss-row' }, h(Button, { onClick: onCancel }, t('cancel'))),
        ])
      }

      const nameOk = NAME_RE.test(name)
      const descOk = description.trim().length > 0
      const showNameError = touched && name.length > 0 && !nameOk
      const showDescError = touched && !descOk

      return h('div', { className: 'ss-card' }, [
        h('span', { key: 'l', className: 'ss-label' }, t('create')),
        h('div', { key: 'root', className: 'ss-field' }, [
          h('label', { key: 'l', className: 'ss-hint', htmlFor: 'ss-create-root' }, t('rootField')),
          h('select', {
            key: 's',
            id: 'ss-create-root',
            className: 'ss-input',
            value: root,
            onChange: event => setRoot(event.target.value),
          }, roots.map(candidate => h('option', { key: candidate.path, value: candidate.path }, candidate.path))),
        ]),
        h('div', { key: 'name', className: 'ss-field' }, [
          h('label', { key: 'l', className: 'ss-hint', htmlFor: 'ss-create-name' }, t('nameField')),
          h('input', {
            key: 'i',
            id: 'ss-create-name',
            className: 'ss-input',
            value: name,
            placeholder: 'my-new-skill',
            'aria-invalid': showNameError ? 'true' : undefined,
            'aria-describedby': showNameError ? 'ss-create-name-error' : 'ss-create-name-hint',
            onChange: event => { setName(event.target.value); setTouched(true) },
          }),
          h('span', {
            key: 'hint',
            id: showNameError ? 'ss-create-name-error' : 'ss-create-name-hint',
            className: 'ss-hint',
            'data-error': showNameError ? 'true' : undefined,
          }, showNameError ? t('nameInvalid') : t('nameHint')),
        ]),
        h('div', { key: 'desc', className: 'ss-field' }, [
          h('label', { key: 'l', className: 'ss-hint', htmlFor: 'ss-create-desc' }, t('descField')),
          h('input', {
            key: 'i',
            id: 'ss-create-desc',
            className: 'ss-input',
            value: description,
            'aria-invalid': showDescError ? 'true' : undefined,
            'aria-describedby': showDescError ? 'ss-create-desc-error' : undefined,
            onChange: event => { setDescription(event.target.value); setTouched(true) },
          }),
          showDescError
            ? h('span', { key: 'err', id: 'ss-create-desc-error', className: 'ss-hint', 'data-error': 'true' }, t('descRequired'))
            : null,
        ].filter(Boolean)),
        h('div', { key: 'when', className: 'ss-field' }, [
          h('label', { key: 'l', className: 'ss-hint', htmlFor: 'ss-create-when' }, t('whenField')),
          h('input', { key: 'i', id: 'ss-create-when', className: 'ss-input', value: whenToUse, onChange: event => setWhenToUse(event.target.value) }),
        ]),
        h('div', { key: 'body', className: 'ss-field' }, [
          h('label', { key: 'l', className: 'ss-hint', htmlFor: 'ss-create-body' }, t('bodyField')),
          h('textarea', { key: 't', id: 'ss-create-body', className: 'ss-textarea', value: body, onChange: event => setBody(event.target.value) }),
        ]),
        h('div', { key: 'actions', className: 'ss-row' }, [
          h(Button, {
            key: 'go',
            tone: 'primary',
            disabled: busy || !nameOk || !descOk,
            onClick: () => { setTouched(true); onSubmit({ root, name: name.trim(), description: description.trim(), whenToUse: whenToUse.trim(), body }) },
          }, busy ? t('creating') : t('create')),
          h(Button, { key: 'cancel', disabled: busy, onClick: onCancel }, t('cancel')),
        ]),
      ])
    }

    // ---------------------------------------------------------------------
    // Sidebar row glyph
    // ---------------------------------------------------------------------

    /**
     * The left-sidebar glyph: a closed document with a folded corner and three
     * ruled lines. Drawn on the same 16-unit grid and 1.3 stroke weight as the
     * shipped row icons so it sits level with them; the sidebar supplies the
     * accessible name, so the SVG is hidden from assistive technology.
     * @param props - `{ size, active }` from the sidebar's icon seat.
     */
    function PanelIcon({ size = 16 }) {
      return h('svg', {
        viewBox: '0 0 16 16', width: size, height: size, fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, focusable: false, style: { display: 'block' },
      }, [
        h('path', { key: 'sheet', d: 'M3.25 1.75h6.25l3.25 3.25v9.25H3.25z' }),
        h('path', { key: 'fold', d: 'M9.5 1.75v3.25h3.25' }),
        h('path', { key: 'rules', d: 'M5.5 8h5M5.5 10.5h5M5.5 13h2.75' }),
      ])
    }

    // ---------------------------------------------------------------------
    // Host transport
    // ---------------------------------------------------------------------

    /** Route registered by the Host half. */
    const ROUTE = '/__skill-studio/rpc'

    /**
     * Call one Host operation over the plugin's own route. The Client `remote`
     * namespace table is a fixed list owned by `@deepseek-ai/dsh-api-remotes`,
     * so a third-party bundle cannot mount a namespace of its own; a same-origin
     * route carries the same JSON instead.
     * @param op - operation name.
     * @param args - operation arguments.
     * @returns the operation result.
     */
    async function callHost(op, args) {
      const response = await fetch(ROUTE, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ op, args }),
        cache: 'no-store',
      })
      if (!response.ok) {
        const error = new Error(`Host route responded ${response.status}`)
        error.code = 'skill-studio/http'
        throw error
      }
      const payload = await response.json()
      if (payload?.ok === false) {
        const error = new Error(payload.error?.message ?? 'Host operation failed')
        error.code = payload.error?.code
        throw error
      }
      return payload.value
    }

    /** The service face the page consumes, backed by the Host route. */
    function createStudio() {
      return {
        list: cwd => callHost('list', { cwd }),
        read: path => callHost('read', { path }),
        write: (path, text, expectedSha, _signal, cwd) => callHost('write', { path, text, expectedSha, cwd }),
        create: input => callHost('create', input),
        remove: (path, cwd) => callHost('remove', { path, cwd }),
      }
    }

    // ---------------------------------------------------------------------
    // Client plugin body
    // ---------------------------------------------------------------------

    /** Required client services. Without this declaration `apply` receives a
     * context with no services and throws on the first call, registering
     * nothing at all and failing silently. */
    const inject = ['slots', 'locale']

    /** The active built-in locale id, defaulting to English when unavailable. */
    function activeLanguage(ctx) {
      try {
        const active = ctx.locale.getSnapshot?.()?.active
        return typeof active === 'string' && active.toLowerCase().startsWith('zh') ? 'zh' : 'en'
      } catch {
        return 'en'
      }
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'skill-studio: dictionaries')
      const injectPage = () => ({
        studio: createStudio(),
        // Resolved per injection, so a language switch re-resolves the page copy.
        language: activeLanguage(ctx),
      })

      // A left-sidebar row is two registrations under one id: a keyed `main`
      // panel for the center column, and a `sidebar.panellist` entry whose
      // component the sidebar renders as the row glyph. Clicking the row
      // selects the panel.
      ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: PANEL_ID,
        locale: NS,
        inject: injectPage,
      }, SkillStudioPage))

      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist',
        id: PANEL_ID,
        // After 插件 (0), ANT (4), 企业扩展 (5), 自动化任务 (10).
        order: 60,
        // A plain string: the sidebar resolves labels through its own
        // projection, and a thunk is the one input this plugin cannot verify
        // outside the browser.
        label: activeLanguage(ctx) === 'zh' ? zh.navTitle : en.navTitle,
      }, PanelIcon))
    }

    return { inject, apply }
  },
})
