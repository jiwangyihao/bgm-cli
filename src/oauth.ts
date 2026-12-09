// SPDX-License-Identifier: MPL-2.0
import { randomBytes } from 'node:crypto'
import { createInterface, type Interface } from 'node:readline'
import { USER_AGENT } from './core.ts'

type App = { clientId: string; clientSecret: string }
type Tokens = { token: string; refresh_token: string; expires_at: number; redirect_uri: string }
type Callback = { code: string } | { denied: true }

function callbackUri(port: number): string {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('OAuth 回调端口必须为 1 至 65535 的整数。')
  return `http://127.0.0.1:${port}/callback`
}

function parseCallback(input: string, redirectUri: string, state: string): Callback | undefined {
  // Compare the supplied address before URL parsing can normalize credentials, backslashes or dot segments.
  const query = input.indexOf('?')
  if (query < 0 || input.includes('#') || /[\x00-\x20\x7f]/u.test(input)) return
  const address = input.slice(0, query)
  if (address !== redirectUri && !(redirectUri === callbackUri(80) && address === 'http://127.0.0.1/callback')) return
  const params = new URLSearchParams(input.slice(query + 1))
  if (params.getAll('state').length !== 1 || params.get('state') !== state) return
  if (params.has('error')) return { denied: true }
  const codes = params.getAll('code')
  if (codes.length === 1 && /^[\x21-\x7e]+$/u.test(codes[0]!)) return { code: codes[0]! }
}

async function grant(app: App, redirectUri: string, fields: Record<string, string>): Promise<Tokens> {
  if (!app.clientId || !app.clientSecret) throw new Error('缺少 OAuth 应用凭据。')
  const body = new URLSearchParams({ client_id: app.clientId, client_secret: app.clientSecret, redirect_uri: redirectUri, ...fields })
  let response: Response
  try {
    response = await fetch('https://bgm.tv/oauth/access_token', {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(30_000),
      headers: { 'User-Agent': USER_AGENT, 'Content-Type': 'application/x-www-form-urlencoded' }, body,
    })
  } catch {
    throw new Error('无法连接到 Bangumi OAuth 服务。')
  }
  if (!response.ok) throw new Error(`Bangumi OAuth 请求失败（HTTP ${response.status}）。`)
  const data = await response.json().catch(() => null)
  const validToken = (value: unknown): value is string => typeof value === 'string' && /^[\x21-\x7e]+$/u.test(value)
  if (!validToken(data?.access_token) || !validToken(data?.refresh_token) || !Number.isSafeInteger(data.expires_in) || data.expires_in <= 0) {
    throw new Error('Bangumi OAuth 返回了无效的凭据或有效期。')
  }
  const expires_at = Math.floor(Date.now() / 1000) + data.expires_in
  if (!Number.isSafeInteger(expires_at)) throw new Error('Bangumi OAuth 返回了无效的有效期。')
  return { token: data.access_token, refresh_token: data.refresh_token, expires_at, redirect_uri: redirectUri }
}

export async function exchangeRefresh(app: App, refreshToken: string, redirectUri: string): Promise<Tokens> {
  const port = /^http:\/\/127\.0\.0\.1:(\d{1,5})\/callback$/u.exec(redirectUri)?.[1]
  if (!port || callbackUri(Number(port)) !== redirectUri) throw new Error('OAuth 回调地址无效。')
  if (!refreshToken) throw new Error('缺少 OAuth 刷新令牌。')
  return grant(app, redirectUri, { grant_type: 'refresh_token', refresh_token: refreshToken })
}

function openBrowser(url: string) {
  const command = process.platform === 'darwin' ? ['open', url] : process.platform === 'win32'
    ? ['rundll32.exe', 'url.dll,FileProtocolHandler', url] : ['xdg-open', url]
  try {
    Bun.spawn(command, { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' }).unref()
  } catch {
    // The link is also available on stderr if there is no working browser launcher.
  }
}

function callbackResponse(status: number, message: string) {
  return new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } })
}

export async function authorize(app: App, opts: { noBrowser?: boolean; port?: number }): Promise<Tokens> {
  if (!app.clientId || !app.clientSecret) throw new Error('缺少 OAuth 应用凭据。')
  const port = opts.port ?? 18923
  const redirectUri = callbackUri(port)
  const state = randomBytes(32).toString('hex')
  const url = new URL('https://bgm.tv/oauth/authorize')
  url.search = new URLSearchParams({ client_id: app.clientId, response_type: 'code', redirect_uri: redirectUri, state }).toString()
  let server: Bun.Server<undefined> | undefined
  let input: Interface | undefined
  let finished = false
  let code: string
  const { promise, resolve, reject } = Promise.withResolvers<string>()
  function finish(callback: Callback) {
    if (finished) return
    finished = true
    if ('code' in callback) resolve(callback.code)
    else reject(new Error('Bangumi 授权未获批准。'))
  }
  const timer = setTimeout(() => reject(new Error('等待 Bangumi 授权超时，请重新登录。')), 180_000)
  try {
    try {
      server = Bun.serve({
        hostname: '127.0.0.1', port, development: false, reusePort: false, idleTimeout: 5,
        fetch(req) {
          const host = req.headers.get('Host')
          if (finished || req.method !== 'GET' || (host !== `127.0.0.1:${port}` && !(port === 80 && host === '127.0.0.1'))) {
            return callbackResponse(400, '回调请求无效。')
          }
          const callback = parseCallback(req.url, redirectUri, state)
          if (!callback) return callbackResponse(400, '回调地址或状态无效。')
          finish(callback)
          return callbackResponse(200, '授权流程已结束，请返回终端。')
        },
      })
    } catch {
      if (!opts.noBrowser) throw new Error('无法监听本机 OAuth 回调端口。可使用 --no-browser 手动粘贴回调地址。')
    }
    if (opts.noBrowser) {
      // readline enables raw mode on a TTY. With no output stream it cannot echo pasted credentials.
      input = createInterface({ input: process.stdin, terminal: !!process.stdin.isTTY })
      input.on('line', line => {
        const value = line.trim()
        const callback = parseCallback(value, redirectUri, state)
        if (callback) finish(callback)
        else if (/^[A-Za-z0-9_.~+=-]+$/u.test(value)) finish({ code: value })
        else reject(new Error('手动输入的授权码、回调地址或状态无效。'))
      })
      input.on('SIGINT', () => reject(new Error('已取消 Bangumi 授权。')))
      input.on('error', () => reject(new Error('无法读取手动授权输入。')))
      input.on('close', () => {
        if (!server && !finished) reject(new Error('手动授权输入已关闭，且无法监听本机回调端口。'))
      })
      process.stderr.write('请在浏览器中授权，然后粘贴完整的回调地址或授权码并按回车。浏览器无法连接时，可从地址栏复制回调地址。\n')
    }
    process.stderr.write(`请打开 Bangumi 授权页面：\n${url.href}\n`)
    if (!opts.noBrowser) openBrowser(url.href)
    code = await promise
  } finally {
    finished = true
    clearTimeout(timer)
    input?.close()
    server?.stop()
  }
  return grant(app, redirectUri, { grant_type: 'authorization_code', code, state })
}
