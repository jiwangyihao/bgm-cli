// SPDX-License-Identifier: MPL-2.0
import { expect, spyOn, test } from 'bun:test'
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApi, loadConfig, runAuth } from '../src/auth.ts'
import type { Config } from '../src/core.ts'
import * as oauth from '../src/oauth.ts'

const redirectUri = 'http://127.0.0.1:18923/callback'
const profile = { id: 42, username: 'reader', nickname: '读者' }

function session(): Config {
  return {
    token: crypto.randomUUID(), refresh_token: crypto.randomUUID(), expires_at: Math.floor(Date.now() / 1000) + 3600,
    redirect_uri: redirectUri, username: profile.username, user_id: profile.id,
    client_id: 'test-app', client_secret: crypto.randomUUID(),
  }
}

async function withConfig(initial: Config, run: (path: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'bgm-oauth-'))
  const scoped = ['HOME', 'BGM_CLIENT_ID', 'BGM_CLIENT_SECRET'] as const
  const previous = scoped.map(key => process.env[key])
  process.env.HOME = directory
  delete process.env.BGM_CLIENT_ID
  delete process.env.BGM_CLIENT_SECRET
  try {
    const parent = join(directory, '.config', 'bgm')
    const path = join(parent, 'config.json')
    await mkdir(parent, { recursive: true, mode: 0o700 })
    await writeFile(path, JSON.stringify(initial), { mode: 0o600 })
    await run(path)
  } finally {
    scoped.forEach((key, index) => {
      if (previous[index] === undefined) delete process.env[key]
      else process.env[key] = previous[index]
    })
    await rm(directory, { recursive: true, force: true })
  }
}

test('配置文件在创建时和重新加载后均为 0600，分次设置保留已有字段', async () => {
  const previous = process.env.HOME
  const directory = await mkdtemp(join(tmpdir(), 'bgm-auth-'))
  process.env.HOME = directory
  try {
    const path = join(directory, '.config', 'bgm', 'config.json')
    const token = 'test-private-value'
    const ctx = { config: {}, api: createApi({}) }
    await runAuth({ command: 'auth set', username: 'sai' }, ctx)
    expect((await stat(path)).mode & 0o777).toBe(0o600)
    const result = await runAuth({ command: 'auth set', token }, { ...ctx, config: await loadConfig() })
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ username: 'sai', token })
    expect(JSON.stringify(result.data) + result.text()).not.toContain(token)
    await chmod(path, 0o644)
    expect(await loadConfig()).toEqual({ username: 'sai', token })
    expect((await stat(path)).mode & 0o777).toBe(0o600)
  } finally {
    if (previous === undefined) delete process.env.HOME
    else process.env.HOME = previous
    await rm(directory, { recursive: true, force: true })
  }
})

test('凭据仅发往官方域名，HTTP 错误不回显敏感响应', async () => {
  const token = 'test-private-value'
  const api = createApi({ token })
  const fetcher = spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
    expect(String(url)).toBe('https://api.bgm.tv/v0/me')
    const headers = new Headers(options?.headers)
    expect(headers.get('Authorization')).toBe(`Bearer ${token}`)
    expect(headers.get('User-Agent')).toContain('https://github.com/jiwangyihao/bgm-cli')
    expect(options?.redirect).toBe('manual')
    return new Response(token, { status: 401, statusText: token })
  })
  try {
    await expect(api('//example.org/path')).rejects.toThrow('无效')
    expect(fetcher).not.toHaveBeenCalled()
    const error = await runAuth({ command: 'auth status' }, { config: { token }, api }).catch(error => String(error))
    expect(error).toContain('HTTP 401')
    expect(error).not.toContain(token)
    expect(fetcher).toHaveBeenCalledTimes(1)
  } finally {
    fetcher.mockRestore()
  }
})

test('公开身份通过用户端点验证且不携带凭据', async () => {
  const config = { username: 'reader' }
  const fetcher = spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
    expect(String(url)).toBe('https://api.bgm.tv/v0/users/reader')
    expect(new Headers(options?.headers).has('Authorization')).toBe(false)
    return Response.json({ ...profile, email: 'hidden' })
  })
  try {
    const result = await runAuth({ command: 'me' }, { config, api: createApi(config) })
    expect(result.data).toEqual({ mode: 'public', authenticated: false, ...profile })
    expect(result.text()).toContain('公开用户')
  } finally {
    fetcher.mockRestore()
  }
})

test('PAT 登录先验真，原子替换 OAuth 凭据且保留应用配置', async () => {
  const before = session()
  const pat = crypto.randomUUID()
  await withConfig(before, async path => {
    const inode = (await stat(path)).ino
    const fetcher = spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
      expect(String(url)).toBe('https://api.bgm.tv/v0/me')
      expect(new Headers(options?.headers).get('Authorization')).toBe(`Bearer ${pat}`)
      return Response.json(profile)
    })
    try {
      const result = await runAuth({ command: 'auth login', token: pat }, { config: before, api: createApi(before) })
      expect(result.data).toEqual({ mode: 'token', authenticated: true, credentialType: 'pat', ...profile })
      expect(JSON.stringify(result.data) + result.text()).not.toContain(pat)
      const saved = await loadConfig()
      expect(saved).toEqual({ username: profile.username, user_id: profile.id, token: pat, client_id: before.client_id, client_secret: before.client_secret })
      const info = await stat(path)
      expect(info.ino).not.toBe(inode)
      expect(info.mode & 0o777).toBe(0o600)
      const status = await runAuth({ command: 'auth status' }, { config: saved, api: createApi(saved) })
      expect(status.data).toEqual(result.data)
      expect(status.text()).toContain('PAT')
    } finally {
      fetcher.mockRestore()
    }
  })
})

test('登录失败或返回的身份回显私密字段时保留原配置', async () => {
  const before = session()
  const pat = crypto.randomUUID()
  await withConfig(before, async path => {
    const original = await readFile(path, 'utf8')
    const fetcher = spyOn(globalThis, 'fetch')
    try {
      for (const response of [new Response(pat, { status: 401 }), Response.json({ ...profile, nickname: before.refresh_token }), Response.json({ ...profile, username: before.client_secret })]) {
        fetcher.mockResolvedValueOnce(response)
        const error = await runAuth({ command: 'auth login', token: pat }, { config: before, api: createApi(before) }).then(() => '', e => String(e))
        expect(error).toMatch(/HTTP 401|异常的用户资料/)
        for (const secret of [before.refresh_token!, before.client_secret!, pat]) expect(error).not.toContain(secret)
        expect(await readFile(path, 'utf8')).toBe(original)
      }
    } finally {
      fetcher.mockRestore()
    }
  })
})

test('OAuth 登录采用环境变量覆盖应用设置，验真后只写凭据及身份', async () => {
  const before = { client_id: 'disk-app', client_secret: crypto.randomUUID() }
  await withConfig(before, async path => {
    const clientId = 'env-app'
    const clientSecret = crypto.randomUUID()
    process.env.BGM_CLIENT_ID = clientId
    process.env.BGM_CLIENT_SECRET = clientSecret
    const tokens = { token: crypto.randomUUID(), refresh_token: crypto.randomUUID(), expires_at: Math.floor(Date.now() / 1000) + 3600, redirect_uri: redirectUri }
    const grant = spyOn(oauth, 'authorize').mockResolvedValue(tokens)
    const fetcher = spyOn(globalThis, 'fetch').mockImplementation(async (url, opts) => {
      expect(String(url)).toBe('https://api.bgm.tv/v0/me')
      expect(new Headers(opts?.headers).get('Authorization')).toBe(`Bearer ${tokens.token}`)
      return Response.json(profile)
    })
    try {
      const result = await runAuth({ command: 'auth login', noBrowser: true }, { config: before, api: createApi(before) })
      expect(grant).toHaveBeenCalledWith({ clientId, clientSecret }, expect.objectContaining({ noBrowser: true }))
      const saved = await loadConfig()
      expect(saved).toEqual({ ...before, ...tokens, username: profile.username, user_id: profile.id })
      expect(await readFile(path, 'utf8')).not.toContain(clientSecret)
      expect(result.data).toEqual({ mode: 'token', credentialType: 'oauth', authenticated: true, ...profile })
      const me = await runAuth({ command: 'me' }, { config: saved, api: createApi(saved) })
      expect(me.data).toEqual(result.data)
      for (const secret of [clientSecret, tokens.token, tokens.refresh_token]) expect(me.text() + JSON.stringify(me.data)).not.toContain(secret)
    } finally {
      grant.mockRestore()
      fetcher.mockRestore()
    }
  })
})

test('临期并发访问共享一次刷新，并发配置修改只写指定字段', async () => {
  const before = { ...session(), expires_at: Math.floor(Date.now() / 1000) + 5 }
  const rotated = { access_token: crypto.randomUUID(), refresh_token: crypto.randomUUID(), expires_in: 3600 }
  await withConfig(before, async path => {
    let grants = 0
    const updatedAppSecret = crypto.randomUUID()
    const fetcher = spyOn(globalThis, 'fetch').mockImplementation(async (url, opts) => {
      if (String(url) === 'https://bgm.tv/oauth/access_token') {
        grants++
        const form = new URLSearchParams(String(opts?.body))
        expect(form.get('refresh_token')).toBe(before.refresh_token!)
        expect(form.get('redirect_uri')).toBe(redirectUri)
        expect(form.get('grant_type')).toBe('refresh_token')
        return Response.json(rotated)
      }
      expect(new Headers(opts?.headers).get('Authorization')).toBe(`Bearer ${rotated.access_token}`)
      return Response.json(profile)
    })
    try {
      const api = createApi({ ...before })
      const requests = [api('/v0/me'), api('/v0/me'), createApi({ ...before })('/v0/me')]
      const change = runAuth({ command: 'auth app', clientId: 'updated', clientSecret: updatedAppSecret }, { config: before, api })
      expect(await Promise.all(requests)).toEqual([profile, profile, profile])
      const result = await change
      expect(JSON.stringify(result.data) + result.text()).not.toContain(updatedAppSecret)
      expect(grants).toBe(1)
      const saved = await loadConfig()
      expect(saved).toMatchObject({ user_id: 42, username: 'reader', client_id: 'updated', client_secret: updatedAppSecret, token: rotated.access_token, refresh_token: rotated.refresh_token, redirect_uri: redirectUri })
      expect(saved.expires_at!).toBeGreaterThan(before.expires_at)
      expect((await stat(path)).mode & 0o777).toBe(0o600)
    } finally {
      fetcher.mockRestore()
    }
  })
})

test('401 续期并仅重发一次，网络中断时不重发写操作', async () => {
  const before = session()
  const rotated = { access_token: crypto.randomUUID(), refresh_token: crypto.randomUUID(), expires_in: 3600 }
  await withConfig(before, async () => {
    const api = createApi({ ...before })
    const fetcher = spyOn(globalThis, 'fetch')
    try {
      fetcher.mockResolvedValueOnce(new Response(null, { status: 401 }))
        .mockResolvedValueOnce(Response.json(rotated))
        .mockResolvedValueOnce(new Response(rotated.access_token, { status: 401 }))
      const patch = { method: 'PATCH', body: { rate: 8 } } as const
      await expect(api('/v0/test', patch)).rejects.toThrow('HTTP 401')
      expect(fetcher).toHaveBeenCalledTimes(3)
      const [oldRequest, grant, retry] = fetcher.mock.calls
      expect(String(grant![0])).toBe('https://bgm.tv/oauth/access_token')
      expect(oldRequest![1]?.body).toBe(retry![1]?.body)
      expect(retry![1]?.method).toBe('PATCH')
      expect(new Headers(retry![1]?.headers).get('Authorization')).toBe(`Bearer ${rotated.access_token}`)
      fetcher.mockReset().mockRejectedValueOnce(new Error(rotated.refresh_token))
      const error = await api('/v0/test', patch).then(() => '', e => String(e))
      expect(error).toContain('api.bgm.tv')
      expect(error).not.toContain(rotated.refresh_token)
      expect(fetcher).toHaveBeenCalledTimes(1)
    } finally {
      fetcher.mockRestore()
    }
  })
})

test('刷新授权被拒绝时不发送业务请求，不覆盖本地凭据', async () => {
  const before = { ...session(), expires_at: 0 }
  await withConfig(before, async path => {
    const original = await readFile(path, 'utf8')
    const fetcher = spyOn(globalThis, 'fetch').mockResolvedValue(new Response(before.refresh_token, { status: 400 }))
    try {
      const error = await createApi(before)('/v0/me').then(() => '', e => String(e))
      expect(error).toContain('HTTP 400')
      expect(error).not.toContain(before.refresh_token!)
      expect(fetcher).toHaveBeenCalledTimes(1)
      expect(await readFile(path, 'utf8')).toBe(original)
    } finally {
      fetcher.mockRestore()
    }
  })
})

test('手工修改用户名或令牌会清除旧身份绑定，令牌支持标准输入', async () => {
  const before = session()
  const pat = crypto.randomUUID()
  await withConfig(before, async () => {
    const ctx = { config: before, api: createApi(before) }
    await runAuth({ command: 'auth set', username: 'other' }, ctx)
    const changed = await loadConfig()
    expect(changed.username).toBe('other')
    expect(changed.user_id).toBeUndefined()
    expect(changed.refresh_token).toBe(before.refresh_token)
    const module = JSON.stringify(import.meta.resolve('../src/auth.ts'))
    const child = Bun.spawn([process.execPath, '-e', `
      import { createApi, loadConfig, runAuth } from ${module};
      const config = await loadConfig();
      globalThis.fetch = async () => Response.json(${JSON.stringify(profile)});
      const result = await runAuth({ command: 'auth login', tokenStdin: true }, { config, api: createApi(config) });
      console.log(JSON.stringify(result.data));
    `], { env: { ...process.env, HOME: process.env.HOME! }, stdin: new Blob([pat + '\n']), stdout: 'pipe', stderr: 'pipe' })
    const [code, output, errors] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
    expect(errors).toBe('')
    expect(code).toBe(0)
    expect(JSON.parse(output)).toEqual({ mode: 'token', authenticated: true, credentialType: 'pat', ...profile })
    expect((await loadConfig()).token).toBe(pat)
    const replacement = crypto.randomUUID()
    await runAuth({ command: 'auth set', token: replacement }, ctx)
    expect(await loadConfig()).toEqual({ token: replacement, username: 'reader', client_id: before.client_id, client_secret: before.client_secret })
  })
})
