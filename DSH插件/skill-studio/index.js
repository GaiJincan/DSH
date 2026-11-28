/**
 * Skill Studio, Host half.
 *
 * One service owns every skill file operation: discover the roots the local
 * skill provider reads, parse a SKILL.md, read and edit its text, create a
 * skill, and delete one.
 *
 * Transport: the browser half talks to this over a route the plugin registers
 * on the Host web server (JSON in, JSON out). It does not use the Client
 * `ctx.remote` namespace table: that table is a fixed list imported by
 * `@deepseek-ai/dsh-api-remotes`, so a third-party bundle cannot add a
 * namespace to it, and a Typert Remote contribution needs the code generator.
 * A route is a documented Host capability and needs neither.
 *
 * This file imports nothing from the Harness on purpose. A locally linked
 * bundle lives outside the installation's module tree, so a runtime dependency
 * on `@deepseek-ai/*` would fail to resolve; every framework access goes
 * through the context object instead.
 *
 * @module @local/skill-studio
 */

import { createHash } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { mkdir, readFile, readdir, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'

/** Plugin name. */
export const name = 'skillStudio'

/** Host requirements: the web server carries the transport; the sandbox gates writes. */
export const inject = ['webServer']

/** Largest SKILL.md the editor reads or writes, in bytes. */
const MAX_SKILL_BYTES = 1024 * 1024

/** Frontmatter `name` grammar, mirroring the local skill provider. */
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u

/** Origin buckets a root can carry, mirroring the local provider's ranks. */
const SOURCE_RANKS = {
  'project-dsh': 100,
  'project-agents': 200,
  custom: 300,
  'user-dsh': 400,
  'user-agents': 500,
}

/** Wire failures carry a code the browser and the tooler can branch on. */
class RemoteError extends Error {
  /**
   * @param {string} code - stable failure code.
   * @param {string} message - readable text.
   * @param {Record<string, unknown>} [details] - extra structured context.
   */
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'RemoteError'
    this.code = code
    this.details = details
  }
}

/**
 * Skill Studio Host service: the single implementation of every skill file
 * operation, called by the plugin's route handler.
 */
export class SkillStudio {
  /** Roots and write behaviour; permissive so a bad row degrades to defaults. */
  static Config = {
    customSkillDirs: { type: 'array', default: [] },
    includeProjectRoots: { type: 'boolean', default: true },
    snapshots: { type: 'boolean', default: true },
  }

  /**
   * @param {any} ctx - Host context.
   * @param {{ customSkillDirs?: string[], includeProjectRoots?: boolean, snapshots?: boolean }} [config] - row config.
   */
  constructor(ctx, config = {}) {
    this.ctx = ctx
    this.svc = ctx
    this.config = {
      customSkillDirs: Array.isArray(config.customSkillDirs) ? config.customSkillDirs : [],
      includeProjectRoots: config.includeProjectRoots !== false,
      snapshots: config.snapshots !== false,
    }
  }

  /**
   * List skill roots in discovery order.
   * @param {string | undefined} cwd - working directory whose project roots are included.
   * @returns {Promise<{ roots: object[] }>} the roots, highest precedence first.
   */
  async roots(cwd) {
    return { roots: await this.resolveRoots(cwd) }
  }

  /**
   * List every installed skill, keeping shadowed duplicates visible.
   * @param {string | undefined} cwd - working directory whose project roots participate.
   * @param {AbortSignal | undefined} signal - caller cancellation.
   * @returns {Promise<object>} the catalog, roots, and any root that failed to read.
   */
  async list(cwd, signal) {
    const roots = await this.resolveRoots(cwd)
    const warnings = []
    const discovered = []
    for (const root of roots) {
      throwIfAborted(signal)
      try {
        discovered.push(...await scanRoot(root, signal))
      } catch (error) {
        throwIfAborted(signal)
        warnings.push(`root "${root.path}": ${messageOf(error)}`)
      }
    }
    const winners = new Map()
    const ranks = new Map()
    for (const { root, entry } of discovered) {
      const rank = SOURCE_RANKS[root.source] ?? 300
      const winner = winners.get(entry.name)
      if (winner === undefined) {
        winners.set(entry.name, { ...entry, shadowed: [] })
        ranks.set(entry.name, rank)
        continue
      }
      const winnerRank = ranks.get(entry.name) ?? 300
      if (rank < winnerRank) {
        winners.set(entry.name, { ...entry, shadowed: [shadowedOf(winner), ...winner.shadowed] })
        ranks.set(entry.name, rank)
      } else {
        winners.set(entry.name, { ...winner, shadowed: [...winner.shadowed, shadowedOf(entry)] })
      }
    }
    const skills = [...winners.values()].sort((a, b) => a.name.localeCompare(b.name))
    return { skills, roots, incomplete: warnings.length > 0, warnings }
  }

  /**
   * Read one SKILL.md together with its parse state.
   * @param {string} path - absolute instruction file path from `list`.
   * @param {AbortSignal | undefined} signal - caller cancellation.
   * @returns {Promise<object>} the text, the parse result, and the file's siblings.
   */
  async read(path, signal) {
    throwIfAborted(signal)
    const file = resolveSkillFile(path)
    const info = await stat(file).catch(() => undefined)
    if (info === undefined || !info.isFile()) {
      throw new RemoteError('skill-studio/not-found', `no SKILL.md at "${file}"`, { path: file })
    }
    if (info.size > MAX_SKILL_BYTES) {
      throw new RemoteError('skill-studio/too-large', `"${file}" exceeds the ${MAX_SKILL_BYTES} byte editing cap`, { path: file, size: info.size })
    }
    const text = await readFile(file, 'utf8')
    throwIfAborted(signal)
    const parsed = parseSkillFile(text)
    return {
      path: file,
      text,
      ...parsed.name === undefined ? {} : { name: parsed.name },
      ...parsed.data.description === undefined ? {} : { description: parsed.data.description },
      body: parsed.body,
      errors: parsed.errors,
      valid: parsed.errors.length === 0,
      size: info.size,
      modifiedAt: info.mtimeMs,
      sha256: sha256(text),
      siblings: await listSiblings(file),
    }
  }

  /**
   * Replace the whole text of one SKILL.md after validating it.
   * @param {string} path - absolute instruction file path.
   * @param {string} text - the complete new file content.
   * @param {string | undefined} expectedSha - hash the caller read; a mismatch refuses the write.
   * @param {AbortSignal | undefined} signal - caller cancellation.
   * @param {string | undefined} [cwd] - working directory whose project roots may own the file.
   * @returns {Promise<object>} the new file state and its parse result.
   */
  async write(path, text, expectedSha, signal, cwd) {
    throwIfAborted(signal)
    if (typeof text !== 'string') throw new RemoteError('skill-studio/bad-request', 'text must be a string', {})
    if (Buffer.byteLength(text, 'utf8') > MAX_SKILL_BYTES) {
      throw new RemoteError('skill-studio/too-large', `the text exceeds the ${MAX_SKILL_BYTES} byte editing cap`, {})
    }
    const file = resolveSkillFile(path)
    const existing = await stat(file).catch(() => undefined)
    if (existing === undefined || !existing.isFile()) {
      throw new RemoteError('skill-studio/not-found', `no SKILL.md at "${file}"`, { path: file })
    }
    if (await this.writableRootOf(file, cwd) === undefined) {
      throw new RemoteError('skill-studio/read-only', `"${file}" is outside every writable skill root`, { path: file })
    }
    if (typeof expectedSha === 'string' && expectedSha.length > 0) {
      const current = sha256(await readFile(file, 'utf8'))
      if (current !== expectedSha) {
        throw new RemoteError('skill-studio/stale', `"${file}" changed on disk since it was read`, { path: file, expected: expectedSha, actual: current })
      }
    }
    const parsed = parseSkillFile(text)
    const errors = mergeFolderWarning(parsed.errors, parsed.name, basename(dirname(file)))
    const backupPath = this.config.snapshots ? await snapshot(file, false) : undefined
    const staging = `${file}.${process.pid}.${Date.now()}.tmp`
    await writeFile(staging, text, 'utf8')
    await rename(staging, file)
    throwIfAborted(signal)
    const after = await stat(file)
    return {
      path: file,
      sha256: sha256(text),
      size: after.size,
      modifiedAt: after.mtimeMs,
      errors,
      valid: errors.length === 0,
      ...backupPath === undefined ? {} : { backupPath },
    }
  }

  /**
   * Create a new skill directory holding one SKILL.md.
   * @param {object} input - root, name, description, optional whenToUse, and body.
   * @param {AbortSignal | undefined} signal - caller cancellation.
   * @returns {Promise<object>} the created file's state.
   */
  async create(input, signal) {
    throwIfAborted(signal)
    const rootPath = resolve(String(input?.root ?? ''))
    const skillName = String(input?.name ?? '').trim()
    const description = String(input?.description ?? '').trim()
    if (!SKILL_NAME.test(skillName)) {
      throw new RemoteError('skill-studio/bad-request', `"${skillName}" is not a kebab-case skill name`, { name: skillName })
    }
    if (description.length === 0) throw new RemoteError('skill-studio/bad-request', 'description must not be empty', {})
    const directory = join(rootPath, skillName)
    if (await this.writableRootOf(join(directory, 'SKILL.md'), input?.cwd) === undefined) {
      throw new RemoteError('skill-studio/read-only', `"${rootPath}" is not a writable skill root`, { root: rootPath })
    }
    if (existsSync(directory)) throw new RemoteError('skill-studio/exists', `"${directory}" already exists`, { directory })
    await mkdir(directory, { recursive: false })
    const text = composeSkillFile({
      name: skillName,
      description,
      ...typeof input?.whenToUse === 'string' && input.whenToUse.trim().length > 0 ? { whenToUse: input.whenToUse.trim() } : {},
      body: typeof input?.body === 'string' ? input.body : '',
    })
    const file = join(directory, 'SKILL.md')
    await writeFile(file, text, 'utf8')
    const after = await stat(file)
    const parsed = parseSkillFile(text)
    return {
      path: file,
      directory,
      sha256: sha256(text),
      size: after.size,
      modifiedAt: after.mtimeMs,
      errors: parsed.errors,
      valid: parsed.errors.length === 0,
    }
  }

  /**
   * Delete one skill, keeping a snapshot of its instructions.
   * @param {string} path - absolute instruction file path.
   * @param {string | undefined} [cwd] - working directory whose project roots may own the file.
   * @returns {Promise<{ removed: boolean, keptAt?: string }>} the outcome and the kept copy.
   */
  async remove(path, cwd) {
    const file = resolveSkillFile(path)
    const root = await this.writableRootOf(file, cwd)
    if (root === undefined) {
      throw new RemoteError('skill-studio/read-only', `"${file}" is outside every writable skill root`, { path: file })
    }
    const info = await stat(file).catch(() => undefined)
    if (info === undefined) return { removed: false }
    const directory = dirname(file)
    const keptAt = this.config.snapshots ? await snapshot(file, true) : undefined
    if (basename(file) === 'SKILL.md' && directory !== root.path) {
      const remaining = (await readdir(directory).catch(() => [])).filter(entry => !entry.endsWith('.bak'))
      if (remaining.length === 0) {
        await rm(directory, { recursive: true, force: true })
        return keptAt === undefined ? { removed: true } : { removed: true, keptAt }
      }
    }
    // A folder that keeps other resources: remove only the instruction file.
    await rm(file, { force: true })
    await rmdir(directory).catch(() => {})
    return keptAt === undefined ? { removed: true } : { removed: true, keptAt }
  }

  /**
   * Roots computed from the environment, matching the local provider's defaults.
   * @param {string | undefined} cwd - working directory for project roots.
   * @returns {Promise<object[]>} roots in precedence order.
   */
  async resolveRoots(cwd) {
    const homes = harnessHomes()
    const roots = []
    if (this.config.includeProjectRoots && typeof cwd === 'string' && cwd.length > 0) {
      const projectRoot = findProjectRoot(resolve(cwd))
      if (projectRoot !== undefined) {
        roots.push(rootOf(join(projectRoot, '.dsh', 'skills'), 'project-dsh', 'project', true))
        roots.push(rootOf(join(projectRoot, '.agents', 'skills'), 'project-agents', 'project', true))
      }
    }
    for (const dir of this.config.customSkillDirs) {
      roots.push(rootOf(resolve(dir), 'custom', 'custom', false, 'configured as a read-only root', 'cordis.patch.yml'))
    }
    roots.push(rootOf(join(homes.dshHome, 'skills'), 'user-dsh', 'dsh', true))
    roots.push(rootOf(join(homes.agentsHome, 'skills'), 'user-agents', 'agents', true))
    return roots.map(markManaged)
  }

  /**
   * The writable root owning a target, or `undefined` when the sandbox or the
   * root list refuses it.
   * @param {string} file - absolute path about to be written or deleted.
   * @param {string | undefined} [cwd] - working directory whose project roots participate.
   * @returns {Promise<object | undefined>} the owning writable root.
   */
  async writableRootOf(file, cwd) {
    const roots = await this.resolveRoots(cwd)
    const root = roots.find(candidate => candidate.writable && isInside(candidate.path, file))
    if (root === undefined) return undefined
    const policy = this.svc.get('sandboxPolicy')
    const guard = policy?.assertAllowed ?? policy?.check
    if (typeof guard === 'function') {
      try {
        await guard.call(policy, file, 'write')
      } catch (error) {
        throw new RemoteError('skill-studio/sandbox', messageOf(error), { path: file, root: root.path })
      }
    }
    return root
  }
}

/** Absolute instruction file path, refusing anything that is not Markdown. */
function resolveSkillFile(path) {
  const resolved = resolve(String(path ?? ''))
  if (!resolved.endsWith('.md')) {
    throw new RemoteError('skill-studio/bad-request', `"${resolved}" is not a Markdown instruction file`, { path: resolved })
  }
  return resolved
}

/** Whether `child` lives under `parent`. */
function isInside(parent, child) {
  if (child === parent) return true
  const base = parent.endsWith(sep) ? parent : `${parent}${sep}`
  return child.startsWith(base)
}

/** Home directories the local provider reads, honouring the same environment overrides. */
function harnessHomes() {
  const env = process.env
  return {
    dshHome: resolveHome(env.DSH_HOME, join(homedir(), '.dsh')),
    agentsHome: resolveHome(env.DSH_AGENTS_HOME, join(homedir(), '.agents')),
  }
}

/** Expand `~` and relative overrides the way the provider does. */
function resolveHome(value, fallback) {
  const configured = typeof value === 'string' ? value.trim() : ''
  if (configured.length === 0) return fallback
  if (configured === '~') return homedir()
  if (configured.startsWith('~/')) return join(homedir(), configured.slice(2))
  return resolve(configured)
}

/** Build one root record. */
function rootOf(path, source, origin, writable, reason, managedBy) {
  return {
    path,
    source,
    origin,
    writable,
    ...managedBy === undefined ? {} : { managedBy },
    ...reason === undefined ? {} : { readOnlyReason: reason },
  }
}

/** Mark a root another tool owns as read-only. */
function markManaged(root) {
  if (!root.writable) return root
  const owner = managedOwner(root.path)
  return owner === undefined
    ? root
    : { ...root, writable: false, managedBy: owner, readOnlyReason: `${owner} manages the skills in this directory` }
}

/** A tool that writes into a root and records that ownership beside it. */
function managedOwner(root) {
  if (existsSync(join(dirname(root), 'skills-state.json'))) return 'the dws CLI'
  const entries = listNamesSync(root)
  if (entries.some(entry => existsSync(join(root, entry, '.ant-managed.json')))) return 'the ANT plugin'
  return undefined
}

/** Directory entry names, or an empty list when it cannot be read. */
function listNamesSync(directory) {
  try {
    return readdirSync(directory)
  } catch {
    return []
  }
}

/** Nearest ancestor holding a project marker, or `undefined` at the filesystem root. */
function findProjectRoot(start) {
  let current = start
  for (;;) {
    for (const marker of ['.git', 'package.json', 'pnpm-workspace.yaml', '.dsh', '.agents']) {
      if (existsSync(join(current, marker))) return current
    }
    const parent = dirname(current)
    if (parent === current) return undefined
    current = parent
  }
}

/** Scan one root into candidate rows the local provider would accept. */
async function scanRoot(root, signal) {
  const rows = []
  const entries = await readdir(root.path, { withFileTypes: true }).catch(() => [])
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    throwIfAborted(signal)
    if (entry.name.startsWith('.')) continue
    const file = entry.isDirectory()
      ? join(root.path, entry.name, 'SKILL.md')
      : entry.isFile() && entry.name.endsWith('.md') ? join(root.path, entry.name) : undefined
    if (file === undefined) continue
    const info = await stat(file).catch(() => undefined)
    if (info === undefined || !info.isFile() || info.size > MAX_SKILL_BYTES) continue
    const text = await readFile(file, 'utf8').catch(() => undefined)
    if (text === undefined) continue
    // Unparseable files stay in the catalog: dropping them would make a skill
    // vanish from the page the moment a save introduced a frontmatter typo,
    // leaving it unfixable from the UI. The row carries its problem instead.
    const parsed = parseSkillFile(text)
    const folderName = entry.name.replace(/\.md$/u, '')
    rows.push({
      root,
      entry: {
        name: parsed.name ?? folderName,
        description: parsed.data.description ?? '',
        ...parsed.data.whenToUse === undefined ? {} : { whenToUse: parsed.data.whenToUse },
        modelInvocable: parsed.data.modelInvocable,
        userInvocable: parsed.data.userInvocable,
        path: file,
        directory: dirname(file),
        source: root.source,
        provider: 'filesystem',
        size: info.size,
        modifiedAt: info.mtimeMs,
        valid: parsed.errors.length === 0,
        ...parsed.errors.length === 0 ? {} : { problem: parsed.errors.join('; ') },
      },
    })
  }
  return rows
}

/** The losing copy shape carried on a winner. */
function shadowedOf(entry) {
  return { path: entry.path, source: entry.source, provider: entry.provider }
}

/** Files and folders that travel with a skill. */
async function listSiblings(file) {
  const directory = dirname(file)
  if (basename(file) !== 'SKILL.md') return []
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
  return entries
    .filter(entry => entry.name !== 'SKILL.md' && !entry.name.endsWith('.bak'))
    .map(entry => ({ name: entry.name, kind: entry.isDirectory() ? 'directory' : 'file' }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * Keep the previous content beside the file.
 * @param {string} file - instruction file.
 * @param {boolean} move - rename the original instead of copying it.
 * @returns {Promise<string | undefined>} the snapshot path.
 */
async function snapshot(file, move) {
  const stamp = new Date().toISOString().replace(/[-:]/gu, '').replace('T', '-').slice(0, 15)
  const backup = `${file}.${stamp}.bak`
  try {
    if (move) await rename(file, backup)
    else await writeFile(backup, await readFile(file, 'utf8'), 'utf8')
    return backup
  } catch {
    return undefined
  }
}

/**
 * Parse a SKILL.md the way the local provider does, reporting instead of dropping.
 * @param {string} text - file content.
 * @returns {{ name?: string, data: object, body: string, errors: string[] }} the parse result.
 */
export function parseSkillFile(text) {
  const errors = []
  const source = String(text ?? '').replace(/^\uFEFF/u, '')
  const firstLineEnd = source.indexOf('\n')
  if (firstLineEnd < 0 || source.slice(0, firstLineEnd).replace(/\r$/u, '') !== '---') {
    return {
      data: { modelInvocable: true, userInvocable: true },
      body: source,
      errors: ['the file must start with a --- frontmatter block'],
    }
  }
  const start = firstLineEnd + 1
  let lineStart = start
  let closing
  while (lineStart <= source.length) {
    const nextNewline = source.indexOf('\n', lineStart)
    const lineEnd = nextNewline < 0 ? source.length : nextNewline
    if (source.slice(lineStart, lineEnd).replace(/\r$/u, '') === '---') {
      closing = { start: lineStart, bodyStart: nextNewline < 0 ? source.length : nextNewline + 1 }
      break
    }
    if (nextNewline < 0) break
    lineStart = nextNewline + 1
  }
  if (closing === undefined) {
    return { data: { modelInvocable: true, userInvocable: true }, body: source, errors: ['the frontmatter block is never closed with ---'] }
  }
  const fields = parseFrontmatterFields(source.slice(start, closing.start))
  const name = stringField(fields, 'name', errors)
  const description = stringField(fields, 'description', errors)
  const whenToUse = stringField(fields, 'whenToUse', errors)
  if (name === undefined) errors.push('frontmatter requires a name')
  else if (!SKILL_NAME.test(name)) errors.push(`"${name}" is not a kebab-case skill name`)
  if (description === undefined) errors.push('frontmatter requires a description')
  const disableModel = booleanField(fields, 'disable-model-invocation', errors)
  const userInvocable = booleanField(fields, 'user-invocable', errors)
  for (const legacy of ['disableModelInvocation', 'modelInvocable', 'userInvocable']) {
    if (Object.hasOwn(fields, legacy)) {
      errors.push(`"${legacy}" is unsupported; use "disable-model-invocation" or "user-invocable"`)
    }
  }
  return {
    ...name === undefined ? {} : { name },
    data: {
      ...name === undefined ? {} : { name },
      ...description === undefined ? {} : { description },
      ...whenToUse === undefined ? {} : { whenToUse },
      modelInvocable: disableModel !== true,
      userInvocable: userInvocable !== false,
    },
    body: source.slice(closing.bodyStart).trim(),
    errors,
  }
}

/**
 * Warnings the folder name adds on top of the parse result.
 * @param {string[]} errors - parse errors.
 * @param {string | undefined} name - parsed name.
 * @param {string} folderName - containing folder.
 * @returns {string[]} errors plus at most one folder warning.
 */
function mergeFolderWarning(errors, name, folderName) {
  if (name === undefined || name === folderName) return [...errors]
  return [...errors, `the frontmatter name "${name}" differs from its folder "${folderName}"; other tools may address it by folder`]
}

/**
 * A deliberately small YAML reader: top-level `key: value` pairs, quoted or
 * plain, plus the `|` and `>` block scalars authors use for descriptions.
 * @param {string} raw - frontmatter text between the fences.
 * @returns {Record<string, unknown>} parsed fields.
 */
function parseFrontmatterFields(raw) {
  const result = {}
  const lines = raw.split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    const line = (lines[index] ?? '').replace(/\r$/u, '')
    if (line.trim().length === 0 || line.trimStart().startsWith('#')) continue
    if (/^\s/u.test(line)) continue
    const match = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/u.exec(line)
    if (match === null) continue
    const key = match[1]
    const rest = (match[2] ?? '').trim()
    if (/^[|>][+-]?$/u.test(rest)) {
      const block = []
      while (index + 1 < lines.length && (/^\s/u.test(lines[index + 1] ?? '') || (lines[index + 1] ?? '').trim() === '')) {
        index += 1
        block.push((lines[index] ?? '').replace(/\r$/u, ''))
      }
      const indents = block.filter(item => item.trim().length > 0).map(item => (/^\s*/u.exec(item)?.[0] ?? '').length)
      const indent = indents.length === 0 ? 0 : Math.min(...indents)
      result[key] = rest.startsWith('>') ? block.map(item => item.slice(indent)).join(' ').trim() : block.map(item => item.slice(indent)).join('\n').trim()
      continue
    }
    result[key] = unquote(rest)
  }
  return result
}

/** Strip matching quotes from a scalar and read the two booleans YAML spells plainly. */
function unquote(value) {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1).replace(/\\"/gu, '"').replace(/\\n/gu, '\n').replace(/\\\\/gu, '\\')
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replace(/''/gu, "'")
  if (value === 'true') return true
  if (value === 'false') return false
  return value
}

/** Read a string field, reporting a non-string value. */
function stringField(fields, key, errors) {
  if (!Object.hasOwn(fields, key)) return undefined
  const value = fields[key]
  if (typeof value === 'string') return value.trim().length === 0 ? undefined : value.trim()
  errors.push(`frontmatter "${key}" must be a string`)
  return undefined
}

/** Read a boolean field, reporting a non-boolean value. */
function booleanField(fields, key, errors) {
  if (!Object.hasOwn(fields, key)) return undefined
  const value = fields[key]
  if (typeof value === 'boolean') return value
  if (value === 1 || value === '1' || value === 'true') return true
  if (value === 0 || value === '0' || value === 'false') return false
  errors.push(`frontmatter "${key}" must be true or false`)
  return undefined
}

/**
 * Compose a new SKILL.md.
 * @param {{ name: string, description: string, whenToUse?: string, body: string }} input - skill fields.
 * @returns {string} the file text.
 */
export function composeSkillFile(input) {
  const lines = ['---', `name: ${input.name}`, `description: ${quoteIfNeeded(input.description)}`]
  if (input.whenToUse !== undefined) lines.push(`whenToUse: ${quoteIfNeeded(input.whenToUse)}`)
  lines.push('---', '')
  lines.push(input.body.trim().length === 0 ? `# ${input.name}` : input.body.trim())
  lines.push('')
  return lines.join('\n')
}

/** Quote a YAML scalar when writing it plainly would change its meaning. */
function quoteIfNeeded(value) {
  const plain = /^[A-Za-z0-9][A-Za-z0-9 .,:;/()'’\-–_&]*$/u.test(value) && !/[:#]\s/u.test(value) && !value.includes(' #')
  if (plain) return value
  return `"${value.replace(/\\/gu, '\\\\').replace(/"/gu, '\\"')}"`
}

/** SHA-256 of a string. */
function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** Throw when the caller already gave up. */
function throwIfAborted(signal) {
  if (signal !== undefined && signal !== null) signal.throwIfAborted()
}

/** Readable message from any thrown value. */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** Route path the browser half posts to. */
const ROUTE = '/__skill-studio/rpc'

/** Largest request body the route accepts, in bytes. */
const MAX_BODY_BYTES = 4 * 1024 * 1024

/**
 * Read a JSON request body with a hard size cap.
 * @param {import('node:http').IncomingMessage} req - the request.
 * @returns {Promise<unknown>} the parsed body.
 */
async function readJsonBody(req) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > MAX_BODY_BYTES) throw new RemoteError('skill-studio/too-large', 'request body is too large', {})
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.length === 0) return {}
  try {
    return JSON.parse(text)
  } catch {
    throw new RemoteError('skill-studio/bad-request', 'request body is not valid JSON', {})
  }
}

/**
 * Dispatch one operation onto the service.
 * @param {SkillStudio} studio - the service.
 * @param {string} op - operation name.
 * @param {any} args - operation arguments.
 * @returns {Promise<unknown>} the operation result.
 */
async function dispatch(studio, op, args = {}) {
  switch (op) {
    case 'list': return studio.list(args.cwd, undefined)
    case 'read': return studio.read(args.path, undefined)
    case 'write': return studio.write(args.path, args.text, args.expectedSha, undefined, args.cwd)
    case 'create': return studio.create(args, undefined)
    case 'remove': return studio.remove(args.path, args.cwd)
    default:
      throw new RemoteError('skill-studio/bad-request', `unknown operation "${String(op)}"`, { op })
  }
}

/**
 * Mount the route that carries the browser half's calls.
 * @param {any} ctx - Host context.
 * @param {object} [config] - row config.
 */
export function apply(ctx, config = {}) {
  const studio = new SkillStudio(ctx, config)
  if (typeof ctx.effect !== 'function') return
  ctx.effect(() => {
    const server = ctx.get('webServer')
    if (server === undefined || typeof server.register !== 'function') return () => {}
    return server.register({
      kind: 'exact',
      path: ROUTE,
      handler: async (req, res) => {
        const send = (status, payload) => {
          const body = JSON.stringify(payload)
          res.writeHead(status, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          })
          res.end(body)
        }
        if (req.method !== 'POST') {
          send(405, { ok: false, error: { code: 'skill-studio/bad-request', message: 'POST required' } })
          return
        }
        try {
          const body = await readJsonBody(req)
          const value = await dispatch(studio, String(body?.op ?? ''), body?.args ?? {})
          send(200, { ok: true, value })
        } catch (error) {
          send(200, {
            ok: false,
            error: {
              code: typeof error?.code === 'string' ? error.code : 'skill-studio/failed',
              message: error instanceof Error ? error.message : String(error),
            },
          })
        }
      },
    })
  }, 'skill-studio: rpc route')
}
