// SPDX-License-Identifier: MPL-2.0
import { expect, spyOn, test } from 'bun:test'
import { PassThrough } from 'node:stream'
import { USER_AGENT } from '../src/core.ts'
import { authorize, exchangeRefresh } from '../src/oauth.ts'

const app = { clientId: 'test-public-app', clientSecret: 'test-private-app-secret' }
const privateCode = 'test-private-code'
const tokens = { access_token: 'test-private-access', refresh_token: 'test-private-refresh', expires_in: 604800 }
const loopbackFetch = globalThis.fetch.bind(globalThis)

function reservePort() {
  return Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response(null, { status: 404 }) })
}

async function withLogin(
  options: { noBrowser: boolean; occupied?: boolean; defaultPort?: boolean },
  interact: (session: {
    callback: string; state: string; stdin: PassThrough; login: Promise<{ expires_at: number }>
  }) => Promise<void>,
) {
  const reservation = options.defaultPort ? undefined : reservePort()
  const port = reservation?.port ?? 18923
  if (!options.occupied) await reservation?.stop(true)
  const stdin = new PassThrough()
  const original = Object.getOwnPropertyDescriptor(process, 'stdin')!
  Object.defineProperty(process, 'stdin', { configurable: true, value: stdin })
  let stderr = ''
  const output = spyOn(process.stderr, 'write').mockImplementation(chunk => { stderr += String(chunk); return true })
  const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true)
  const browser = spyOn(Bun, 'spawn').mockImplementation(() => { throw new Error('no browser available') })
  const login = authorize(app, { port: options.defaultPort ? undefined : port, noBrowser: options.noBrowser })
  void login.catch(() => {})
  const callback = `http://127.0.0.1:${port}/callback`
  let state = ''
  try {
    const url = new URL(stderr.match(/^https:\/\/bgm\.tv\/oauth\/authorize\?\S+$/mu)![0])
    state = url.searchParams.get('state')!
    expect(url.searchParams.get('response_type')).toBe('code')
    expect(url.searchParams.get('client_id')).toBe(app.clientId)
    expect(url.searchParams.get('redirect_uri')).toBe(callback)
    expect(state).toBeTruthy()
    if (options.noBrowser) expect(browser).not.toHaveBeenCalled()
    else expect(browser.mock.calls[0]?.[0]).toContain(url.href)
    await interact({ callback, state, stdin, login })
    expect(stdout).not.toHaveBeenCalled()
    for (const secret of [privateCode, app.clientSecret, tokens.access_token, tokens.refresh_token]) expect(stderr).not.toContain(secret)
  } finally {
    if (options.noBrowser && !stdin.writableEnded) stdin.end('!\n')
    else if (!options.noBrowser && state) await loopbackFetch(`${callback}?state=${state}&error=access_denied`).catch(() => {})
    await login.catch(() => {})
    browser.mockRestore()
    stdout.mockRestore()
    output.mockRestore()
    Object.defineProperty(process, 'stdin', original)
    if (options.occupied) await reservation?.stop(true)
  }
}

function captureGrant() {
  const requests: Request[] = []
  const fetcher = spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
    requests.push(new Request(url, options))
    return Response.json(tokens)
  })
  return { requests, fetcher }
}

async function grantFields(request: Request) {
  expect(request.url).toBe('https://bgm.tv/oauth/access_token')
  expect(request.method).toBe('POST')
  expect(request.redirect).toBe('manual')
  expect(request.headers.get('user-agent')).toBe(USER_AGENT)
  expect(request.headers.get('content-type')).toBe('application/x-www-form-urlencoded')
  return Object.fromEntries(new URLSearchParams(await request.text()))
}

test('浏览器回调忽略未授权请求，使用匹配的状态一次性交换授权码', async () => {
  const { requests, fetcher } = captureGrant()
  try {
    await withLogin({ noBrowser: false }, async ({ callback, stdin, login, state }) => {
      stdin.write(`${privateCode}\n`)
      for (const query of [`code=${privateCode}`, `code=${privateCode}&state=wrong`, `error=access_denied&state=wrong`,
        `code=${privateCode}&state=${state}&state=x`, `code=x&code=y&state=${state}`, privateCode]) {
        const response = await loopbackFetch(`${callback}?${query}`)
        expect(response.status).toBe(400)
        expect(await response.text()).not.toContain(privateCode)
      }
      const valid = `?code=${privateCode}&state=${state}`
      expect((await loopbackFetch(`${callback}/extra${valid}`)).status).toBe(400)
      expect((await loopbackFetch(`${callback}${valid}`, { method: 'POST' })).status).toBe(400)
      expect(requests).toHaveLength(0)
      const start = Math.floor(Date.now() / 1000)
      const response = await loopbackFetch(`${callback}${valid}`)
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(await response.text()).not.toContain(privateCode)
      const result = await login
      expect(result).toMatchObject({ token: tokens.access_token, refresh_token: tokens.refresh_token, redirect_uri: callback })
      const expires = result.expires_at
      expect(expires).toBeGreaterThanOrEqual(start + tokens.expires_in)
      expect(expires).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + tokens.expires_in)
      expect(requests).toHaveLength(1)
      expect(await grantFields(requests[0]!)).toEqual({ grant_type: 'authorization_code', code: privateCode, state,
        client_id: app.clientId, client_secret: app.clientSecret, redirect_uri: callback })
      const replay = await loopbackFetch(`${callback}${valid}`).catch(() => null)
      expect(replay?.ok ?? false).toBe(false)
      expect(requests).toHaveLength(1)
    })
  } finally { fetcher.mockRestore() }
})

test('默认回调为已注册的地址，拒绝授权不会发送令牌请求', async () => {
  const { requests, fetcher } = captureGrant()
  try {
    await withLogin({ noBrowser: true, defaultPort: true }, async ({ callback, state, stdin, login }) => {
      expect(callback).toBe('http://127.0.0.1:18923/callback')
      stdin.write(`${callback}?state=${state}&error=access_denied\n`)
      await expect(login).rejects.toThrow('未获批准')
      expect(requests).toHaveLength(0)
    })
  } finally { fetcher.mockRestore() }
})

test('手动输入支持已注册的回调地址或纯授权码，即使本机端口被占用', async () => {
  const { requests, fetcher } = captureGrant()
  const states = new Set<string>()
  try {
    for (const raw of [false, true]) {
      await withLogin({ noBrowser: true, occupied: true }, async ({ callback, state, stdin, login }) => {
        states.add(state)
        stdin.end(`${raw ? privateCode : `${callback}?code=${privateCode}&state=${state}`}\n`)
        await login
        expect(await grantFields(requests.at(-1)!)).toMatchObject({ code: privateCode, state, redirect_uri: callback })
      })
    }
    expect(states.size).toBe(2)
  } finally { fetcher.mockRestore() }
})

test('粘贴的 URL 严格校验协议、主机、端口、路径、片段和状态，错误不泄露授权信息', async () => {
  const { requests, fetcher } = captureGrant()
  try {
    for (const shape of ['https', 'host', 'port', 'path', 'credentials', 'fragment', 'wrong-state', 'no-state', 'normalized-path', 'error']) {
      await withLogin({ noBrowser: true }, async ({ callback, state, stdin, login }) => {
        const valid = `${callback}?state=${state}&code=${privateCode}`
        const values: Record<string, string> = {
          https: valid.replace('http:', 'https:'), host: valid.replace('127.0.0.1', 'localhost'),
          port: valid.replace(/:\d+\/callback/u, ':/callback'), path: valid.replace('/callback', '/different'),
          credentials: valid.replace('//127', '//user@127'), fragment: `${valid}#fragment`, 'wrong-state': valid.replace(state, 'wrong'),
          'no-state': `${callback}?code=${privateCode}`, 'normalized-path': valid.replace('/callback', '/extra/../callback'),
          error: `${callback}?state=${state}&error=${privateCode}&error_description=${app.clientSecret}`,
        }
        stdin.write(`${values[shape]}\n`)
        await expect(login).rejects.toThrow(shape === 'error' ? '未获批准' : '无效')
        const message = await login.catch(String)
        expect(message).not.toContain(privateCode)
        expect(message).not.toContain(app.clientSecret)
      })
    }
    expect(requests).toHaveLength(0)
  } finally { fetcher.mockRestore() }
})

test('刷新使用原回调地址与表单编码，拒绝无效回调地址', async () => {
  const { requests, fetcher } = captureGrant()
  try {
    const callback = 'http://127.0.0.1:18923/callback'
    await expect(exchangeRefresh(app, tokens.refresh_token, 'https://example.org/callback')).rejects.toThrow('回调地址无效')
    const refresh = 'private+refresh/old=value'
    const result = await exchangeRefresh(app, refresh, callback)
    expect(requests).toHaveLength(1)
    expect(await grantFields(requests[0]!)).toEqual({ grant_type: 'refresh_token', refresh_token: refresh, redirect_uri: callback,
      client_id: app.clientId, client_secret: app.clientSecret })
    expect(result.token).toBe(tokens.access_token)
    expect(result.refresh_token).toBe(tokens.refresh_token)
    expect(result.redirect_uri).toBe(callback)
  } finally { fetcher.mockRestore() }
})

test('令牌服务的重定向、异常、无效响应均不泄露凭据', async () => {
  const fetcher = spyOn(globalThis, 'fetch')
  try {
    for (const response of [new Response(app.clientSecret, { status: 302, statusText: tokens.refresh_token }),
      new Response(app.clientSecret), Response.json({ ...tokens, refresh_token: '' }),
      Response.json({ ...tokens, expires_in: 0 }), Response.json({ ...tokens, expires_in: Number.MAX_SAFE_INTEGER }), null]) {
      fetcher.mockImplementationOnce(async () => { if (response) return response; throw new Error(app.clientSecret) })
      const grant = exchangeRefresh(app, tokens.refresh_token, 'http://127.0.0.1:18923/callback')
      await expect(grant).rejects.toThrow(/OAuth/u)
      const message = await grant.catch(String)
      for (const secret of [app.clientSecret, tokens.refresh_token, tokens.access_token]) expect(message).not.toContain(secret)
    }
  } finally { fetcher.mockRestore() }
})
