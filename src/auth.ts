// SPDX-License-Identifier: MPL-2.0
import { Database } from 'bun:sqlite'
import { constants } from 'node:fs'
import { mkdir, open, rename, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { USER_AGENT, type Api, type Args, type Config, type Context, type Result } from './core.ts'
import { authorize, exchangeRefresh } from './oauth.ts'

const origin = 'https://api.bgm.tv'

function configDirectory(): string {
  return join(process.env.HOME || homedir(), '.config', 'bgm')
}

function cleanUsername(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || /[\s/\\?#\x00-\x1f\x7f]/u.test(value.trim()) || /^\.{1,2}$/.test(value.trim())) {
    throw new Error('用户名格式无效。')
  }
  return value.trim()
}

function cleanToken(value: unknown): string {
  if (typeof value !== 'string' || !/^[\x21-\x7e]+$/.test(value.trim())) throw new Error('Token 为空或包含无效字符。')
  return value.trim()
}

export async function loadConfig(): Promise<Config> {
  return readConfig(configDirectory())
}

async function readConfig(directory: string): Promise<Config> {
  const path = join(directory, 'config.json')
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined
    throw new Error('无法安全打开 Bangumi 配置文件，请检查权限。')
  })
  if (!file) return {}
  try {
    const stat = await file.stat()
    if (!stat.isFile()) throw new Error()
    if ((stat.mode & 0o7777) !== 0o600) await file.chmod(0o600)
    const data: unknown = JSON.parse(await file.readFile('utf8'))
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error()
    // Keep fields added by other versions when updating only part of the file.
    const config: Config = { ...data }
    if ('username' in data) config.username = cleanUsername(data.username)
    for (const key of ['token', 'refresh_token', 'client_id', 'client_secret', 'redirect_uri'] as const) {
      if (Object.hasOwn(config, key)) config[key] = cleanToken(config[key])
    }
    for (const key of ['user_id', 'expires_at'] as const) {
      const value = config[key]
      if (value !== undefined && (!Number.isSafeInteger(value) || value < (key === 'user_id' ? 1 : 0))) throw new Error()
    }
    return config
  } catch {
    throw new Error('无法读取 Bangumi 配置，请检查 config.json 的内容和权限。')
  } finally {
    await file.close()
  }
}

async function saveConfig(directory: string, config: Config) {
  const temporary = join(directory, `.config-${randomUUID()}`)
  try {
    const file = await open(temporary, 'wx', 0o600)
    try {
      await file.chmod(0o600)
      await file.writeFile(`${JSON.stringify(config)}\n`, 'utf8')
      await file.sync()
    } finally {
      await file.close()
    }
    await rename(temporary, join(directory, 'config.json'))
  } catch {
    throw new Error('无法保存 Bangumi 配置，请检查配置目录的写入权限。')
  } finally {
    await rm(temporary, { force: true }).catch(() => {})
  }
}

// SQLite releases the write lock on process exit. Async polling lets a holder
// in the same Bun event loop finish its network request and release the lock.
async function updateConfig(change: (current: Config) => Config | undefined | Promise<Config | undefined>): Promise<Config> {
  const directory = configDirectory()
  let lock: Database | undefined
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    lock = new Database(join(directory, 'config.lock'), { create: true })
    lock.exec('PRAGMA busy_timeout = 0')
    const deadline = performance.now() + 45_000
    for (;;) {
      try {
        lock.exec('BEGIN IMMEDIATE')
        break
      } catch (error) {
        if (!(error instanceof Error) || !('code' in error) || error.code !== 'SQLITE_BUSY' || performance.now() >= deadline) throw error
        await Bun.sleep(30)
      }
    }
  } catch {
    lock?.close()
    throw new Error('无法锁定 Bangumi 配置，请检查权限或稍后重试。')
  }
  try {
    const current = await readConfig(directory)
    const patch = await change(current)
    if (!patch) return current
    const next = { ...current, ...patch }
    await saveConfig(directory, next)
    return next
  } finally {
    lock.close()
  }
}

function resolveApp(config: Config) {
  const clientId = process.env.BGM_CLIENT_ID ?? config.client_id
  const clientSecret = process.env.BGM_CLIENT_SECRET ?? config.client_secret
  if (!clientId || !clientSecret) throw new Error('请设置 BGM_CLIENT_ID 和 BGM_CLIENT_SECRET 或运行 bgm auth app 配置 OAuth 应用。')
  return { clientId: cleanToken(clientId), clientSecret: cleanToken(clientSecret) }
}

async function refresh(config: Config, used: Config) {
  const current = await updateConfig(async disk => {
    if (!disk.token || !disk.refresh_token || !disk.redirect_uri || disk.user_id !== used.user_id) {
      throw new Error('登录配置已更改或不完整，请重新运行命令或使用 bgm auth login 登录。')
    }
    if (disk.refresh_token !== used.refresh_token || disk.token !== used.token) {
      // A concurrent request already rotated this account's token pair.
      if (!used.user_id) throw new Error('登录身份已更改，请重新运行命令。')
      return
    }
    return exchangeRefresh(resolveApp(disk), disk.refresh_token, disk.redirect_uri)
  })
  Object.assign(config, { token: current.token, refresh_token: current.refresh_token, expires_at: current.expires_at, redirect_uri: current.redirect_uri })
}

function networkMessage(error: unknown): string {
  const failure = error as { code?: string; name?: string; cause?: { code?: string } } | null
  const code = failure?.code ?? failure?.cause?.code
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return '无法解析 api.bgm.tv，请检查 DNS。'
  if (code === 'ETIMEDOUT' || failure?.name === 'TimeoutError') return '连接 api.bgm.tv 超时，请稍后重试。'
  if (code === 'ECONNREFUSED' || code === 'ECONNRESET') return '连接 api.bgm.tv 被拒绝或中断，请检查网络和代理。'
  return '访问 api.bgm.tv 失败，请检查网络、代理和 TLS 连接。'
}

const httpMessages: Record<number, string> = {
  400: '请求参数无效。', 401: 'Token 无效或已过期。', 403: '无权访问，请检查 Token 权限。',
  404: '找不到资源或资源未公开。', 422: '提交的数据未通过校验。', 429: '请求过于频繁，请稍后重试。',
}

export function createApi(config: Config): Api {
  return async <T>(path: string, options: NonNullable<Parameters<Api>[1]> = {}): Promise<T> => {
    if (!path.startsWith('/') || path.startsWith('//') || /[\\\x00-\x1f]/.test(path)) throw new Error('无效的 Bangumi API 路径。')
    const url = new URL(path, origin)
    if (url.origin !== origin) throw new Error('无效的 Bangumi API 地址。')
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value))
    }
    const body = JSON.stringify(options.body)
    const send = async (token: string | undefined) => {
      const headers: Record<string, string> = { 'User-Agent': USER_AGENT, Accept: 'application/json' }
      if (token) headers.Authorization = `Bearer ${token}`
      if (body !== undefined) headers['Content-Type'] = 'application/json'
      try {
        return await fetch(url, { method: options.method ?? 'GET', headers, body, redirect: 'manual', signal: AbortSignal.timeout(15000) })
      } catch (error) {
        throw new Error(networkMessage(error))
      }
    }
    if (config.refresh_token && config.expires_at !== undefined && config.expires_at <= Date.now() / 1000 + 60) {
      await refresh(config, { token: config.token, refresh_token: config.refresh_token, user_id: config.user_id })
    }
    const used = config.refresh_token ? { token: config.token, refresh_token: config.refresh_token, user_id: config.user_id } : undefined
    let response = await send(config.token)
    if (response.status === 401 && used) {
      await response.body?.cancel().catch(() => {})
      await refresh(config, used)
      response = await send(config.token)
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      throw Object.assign(new Error(`Bangumi API HTTP ${response.status}，${httpMessages[response.status] ?? '服务端未能完成请求。'}`), { status: response.status })
    }
    const text = await response.text().catch(() => { throw new Error('读取 Bangumi API 响应时连接中断。') })
    if (!text.trim()) return undefined as T
    try {
      return JSON.parse(text) as T
    } catch {
      throw new Error('Bangumi API 返回了无法解析的数据。')
    }
  }
}

type Identity = { id: number; username: string; nickname: string }

function readIdentity(profile: Partial<Identity> | null, credentials: (string | undefined)[]): Identity {
  if (!profile || typeof profile.id !== 'number' || !Number.isSafeInteger(profile.id) || profile.id < 1) throw new Error('Bangumi API 返回了无效的用户资料。')
  const username = cleanUsername(profile.username)
  const nickname = typeof profile.nickname === 'string' ? profile.nickname : ''
  if (credentials.some(secret => secret && (username.includes(secret) || nickname.includes(secret)))) {
    throw new Error('Bangumi API 返回了异常的用户资料。')
  }
  return { id: profile.id, username, nickname }
}

function secrets(config: Config) {
  return [config.token, config.refresh_token, config.client_secret, process.env.BGM_CLIENT_SECRET]
}

const oauthFieldsToClear = { refresh_token: undefined, expires_at: undefined, redirect_uri: undefined }

export async function runAuth(args: Args, ctx: Context): Promise<Result> {
  const { config, api } = ctx
  if (args.command === 'auth app') {
    if (!args.clientId || !args.clientSecret) throw new Error('请同时指定 --client-id 和 --client-secret。')
    const app = { client_id: cleanToken(args.clientId), client_secret: cleanToken(args.clientSecret) }
    await updateConfig(() => app)
    return { data: { saved: true }, text: () => 'OAuth 应用配置已保存。' }
  }
  const hasPat = args.token !== undefined || !!args.tokenStdin
  if (args.tokenStdin && args.token !== undefined) throw new Error('请只选择一种 Token 输入方式。')
  const pat = hasPat ? cleanToken(args.tokenStdin ? await Bun.stdin.text() : args.token) : undefined
  if (args.command === 'auth set') {
    if (!pat && args.username === undefined) throw new Error('请提供 --username、--token 或 --token-stdin。')
    const patch: Config = {}
    if (args.username !== undefined) patch.username = cleanUsername(args.username)
    if (pat) Object.assign(patch, oauthFieldsToClear, { token: pat })
    const next = await updateConfig(current => {
      if (pat || (patch.username && patch.username !== current.username)) patch.user_id = undefined
      return patch
    })
    return { data: { saved: true, hasUsername: !!next.username, hasToken: !!next.token }, text: () => '配置已保存。可运行 bgm auth status 验证身份。' }
  }
  if (args.command === 'auth login') {
    const app = pat ? undefined : resolveApp(config)
    const credentials: Config = app ? await authorize(app, args) : { ...oauthFieldsToClear, token: pat }
    const profile = await createApi({ token: credentials.token })<Identity>('/v0/me')
    const identity = readIdentity(profile, [...secrets(config), ...secrets(credentials)])
    await updateConfig(disk => {
      if (app) {
        const currentApp = resolveApp(disk)
        if (app.clientId !== currentApp.clientId || app.clientSecret !== currentApp.clientSecret) throw new Error('OAuth 应用配置已更改，请重新登录。')
      }
      return { ...credentials, username: identity.username, user_id: identity.id }
    })
    const credentialType = app ? 'oauth' : 'pat'
    return { data: { mode: 'token', credentialType, authenticated: true, ...identity }, text: () => `${app ? 'OAuth' : 'PAT'} 登录成功　${identity.username}（ID ${identity.id}）` }
  }
  const mode = config.token ? 'token' : config.username ? 'public' : 'anonymous'
  if (mode === 'anonymous') {
    const message = '当前为匿名模式。运行 bgm auth set --username 用户名可查询公开收藏，或使用 bgm auth login 登录。'
    if (args.command === 'me') throw new Error(message)
    return { data: { mode, authenticated: false }, text: () => message }
  }
  const path = config.token ? '/v0/me' : `/v0/users/${encodeURIComponent(cleanUsername(config.username))}`
  const previousSecrets = secrets(config)
  const profile = await api<Identity>(path)
  const identity = readIdentity(profile, [...previousSecrets, ...secrets(config)])
  const method = config.token ? { credentialType: config.refresh_token ? 'oauth' : 'pat' } : {}
  const data = { mode, authenticated: mode === 'token', ...method, ...identity }
  const label = config.token ? (config.refresh_token ? 'OAuth' : 'PAT') : '公开用户'
  return { data, text: () => `${label} 已验证　${identity.nickname || identity.username}（${identity.username}，ID ${identity.id}）` }
}
