import { expect, test } from 'bun:test'
import type { Api, Context } from '../src/core.ts'
import { runProgress } from '../src/progress.ts'

const path = '/v0/users/-/collections/42'
const episodePath = `${path}/episodes`
type Options = NonNullable<Parameters<Api>[1]>
function context(handler: (path: string, options: Options) => unknown, token = true): Context {
  return { config: token ? { token: 'fixture' } : {}, api: async <T>(url: string, options: Options = {}) =>
    await handler(url, options) as T }
}
function row(id: number, sort: number, state = 0, type = 0) {
  return { episode: { id, sort, ep: id, name: '', name_cn: `分集${id}`, type }, type: state }
}
const mark = { command: 'mark', arg: '42' }

test('已登录展示已看、想看，公开分集保留未知状态', async () => {
  const rows = [row(1, 13, 2), row(2, 14, 1)]
  const args = { command: 'episodes', arg: '42', all: true }
  const personal = await runProgress(args, context((url, options) => {
    if (url === '/v0/me') return { username: 'owner' }
    if (url === '/v0/users/owner/collections/42') return { private: true }
    expect(url).toBe(episodePath)
    expect(options.query?.limit).toBeLessThanOrEqual(1000)
    return { data: rows, total: 2 }
  }))
  expect(personal.data).toMatchObject([{ id: 1, watched: true, private: true }, { id: 2, watched: false, private: true }])
  expect(personal.text()).toContain('[私密]')
  expect(personal.text()).toContain('想看')
  const publicRows = await runProgress(args, context((url, options) => {
    expect(url).toBe('/v0/episodes')
    expect(options.query?.subject_id).toBe('42')
    expect(options.query?.limit).toBeLessThanOrEqual(200)
    return { data: rows.map(r => r.episode), total: 2 }
  }, false))
  expect(publicRows.data).toEqual(rows.map(({ episode }) => ({ ...episode, watched: null, collection_type: null })))
})

test('已公开和未收藏的分集均不显示私密，未收藏不标记为公开', async () => {
  const entry = row(1, 1)
  for (const privacy of [false, undefined]) {
    const result = await runProgress({ command: 'episodes', arg: '42' }, context(url => {
      if (url === episodePath) return { data: [entry], total: 1 }
      if (url === '/v0/me') return { username: 'owner' }
      if (privacy === undefined) throw Object.assign(new Error('未收藏'), { status: 404 })
      return { private: privacy }
    }))
    expect(result.text()).not.toContain('[私密]')
    expect(result.data).toEqual([{ ...entry.episode, watched: false, collection_type: 0,
      ...(privacy === undefined ? {} : { private: false }) }])
  }
})

test('分集接口 404 和隐私接口的权限错误会传给调用者', async () => {
  const args = { command: 'episodes', arg: '42' }
  const error = Object.assign(new Error('条目不存在'), { status: 404 })
  await expect(runProgress(args, context(() => { throw error }))).rejects.toThrow('条目不存在')
  await expect(runProgress(args, context(url => {
    if (url === episodePath) return { data: [], total: 0 }
    if (url === '/v0/me') return { username: 'owner' }
    throw Object.assign(new Error('权限不足'), { status: 403 })
  }))).rejects.toThrow('权限不足')
})

test('按本篇的播出编号顺序补标，保留特别篇、已看及后续集数', async () => {
  const rows = [row(4, 15, 2), row(3, 14), row(9, 13, 0, 1), row(1, 12, 2), row(2, 13)]
  const writes: unknown[] = []
  const result = await runProgress({ ...mark, ep: 14, comment: '' }, context((url, options) => {
    if (!options.method) {
      expect(options.query?.episode_type).toBe(0)
      return { total: rows.length, data: rows }
    }
    writes.push([url, options.method, options.body])
  }))
  expect(writes).toEqual([[path, 'PATCH', { comment: '' }], [episodePath, 'PATCH', { episode_id: [2, 3], type: 2 }]])
  expect(result.data).toMatchObject({ through_episode: 14, episodes_marked: 2 })
})

test('不能到达的目标在写入评分之前报错', async () => {
  const ctx = context((_url, options) => {
    expect(options.method).toBeUndefined()
    return { total: 2, data: [row(1, 1), row(3, 3)] }
  })
  await expect(runProgress({ ...mark, ep: 2, rate: 9 }, ctx)).rejects.toThrow('找不到编号为 2')
})

test('首次收藏后，明确报告已成功批次和未确认的分集写入', async () => {
  const rows = Array.from({ length: 101 }, (_, i) => row(i + 1, i + 1))
  const writes: unknown[] = []
  const ctx = context((url, options) => {
    if (!options.method) return { total: rows.length, data: rows }
    writes.push([url, options.method, options.body])
    if (url === path && options.method === 'PATCH') throw Object.assign(new Error('未收藏'), { status: 404 })
    if (writes.length === 4) throw new Error('网络错误')
  })
  await expect(runProgress({ ...mark, ep: 101 }, ctx)).rejects.toThrow('条目已加入在看。已确认标记 100/101 集')
  expect(writes).toEqual([
    [path, 'PATCH', {}], [path, 'POST', {}],
    [episodePath, 'PATCH', { episode_id: rows.slice(0, 100).map(r => r.episode.id), type: 2 }],
    [episodePath, 'PATCH', { episode_id: [101], type: 2 }],
  ])
})
