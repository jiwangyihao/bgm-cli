import { currentUsername, paginate, STATUSES, table, type Args, type Context, type Result } from './core.ts'

interface Episode {
  id: number
  type: number
  sort: number
  ep?: number
  name: string
  name_cn: string
}

interface CollectedEpisode {
  episode: Episode
  type: number
}

type Page<T> = { data: T[], total?: number }
const WATCHED = 2
const BATCH_SIZE = 100

function personalEpisodes(ctx: Context, path: string, limit: number, episodeType?: number) {
  return paginate((size, offset) => ctx.api<Page<CollectedEpisode>>(path, {
    query: { limit: size, offset, episode_type: episodeType },
  }), limit, 1000)
}

function isNotFound(error: unknown): error is { status: 404 } {
  return typeof error === 'object' && error !== null && 'status' in error && error.status === 404
}

async function collectionPrivacy(ctx: Context, subjectId: string): Promise<boolean | undefined> {
  const username = await currentUsername(ctx)
  try {
    const collection = await ctx.api<{ private?: boolean }>(`/v0/users/${encodeURIComponent(username)}/collections/${subjectId}`)
    return collection.private
  } catch (error) {
    if (isNotFound(error)) return undefined
    throw error
  }
}

async function episodes(args: Args, ctx: Context, collectionPath: string): Promise<Result> {
  const limit = args.all ? Infinity : args.limit ?? 100
  let privacy: boolean | undefined
  let data: (Episode & { collection_type: number | null, watched: boolean | null, private?: boolean })[]
  if (ctx.config.token) {
    const rows = await personalEpisodes(ctx, `${collectionPath}/episodes`, limit)
    privacy = await collectionPrivacy(ctx, args.arg!)
    data = rows.map(({ episode, type }) => ({
      ...episode, collection_type: type, watched: type === WATCHED,
      ...(privacy === undefined ? {} : { private: privacy }),
    }))
  } else {
    const rows = await paginate((size, offset) => ctx.api<Page<Episode>>('/v0/episodes', {
      query: { subject_id: args.arg, limit: size, offset },
    }), limit, 200)
    data = rows.map(episode => ({ ...episode, collection_type: null, watched: null }))
  }

  const statuses = ['未看', '想看', '已看', '抛弃']
  return { data, text: () => (privacy === true ? '[私密]\n' : '') + table(['分集 ID', '集数', '名称', '个人状态'], data.map(row => [
    row.id, row.sort, row.name_cn || row.name || '—',
    row.collection_type === null ? '未知' : statuses[row.collection_type],
  ])) }
}

async function pendingEpisodes(ctx: Context, path: string, target: number): Promise<number[]> {
  const rows = await personalEpisodes(ctx, path, Infinity, 0)
  const normal = rows.filter(({ episode }) => episode.type === 0 && episode.sort <= target)
  if (!normal.some(({ episode }) => episode.sort === target)) {
    throw new Error(`找不到编号为 ${target} 的本篇分集，请用 bgm episodes 查看集数。`)
  }
  return normal.filter(row => row.type !== WATCHED)
    .sort((a, b) => a.episode.sort - b.episode.sort || a.episode.id - b.episode.id)
    .map(row => row.episode.id)
}

async function mark(args: Args, ctx: Context, path: string): Promise<Result> {
  if (!ctx.config.token) throw new Error('标记进度需要 Token，请先运行 bgm auth set --token-stdin。')
  if (args.status === 'all') throw new Error('请选择具体的收藏状态。')
  const body: { type?: number, rate?: number, comment?: string } = {}
  if (args.status !== undefined) body.type = STATUSES[args.status]
  if (args.rate !== undefined) body.rate = args.rate
  if (args.comment !== undefined) body.comment = args.comment
  const hasFields = Object.keys(body).length > 0
  if (!hasFields && args.ep === undefined) throw new Error('请指定 --status、--rate、--comment 或 --ep。')

  const episodePath = `${path}/episodes`
  const pending = args.ep === undefined ? [] : await pendingEpisodes(ctx, episodePath, args.ep)
  let created = false
  if (body.type !== undefined) {
    await ctx.api(path, { method: 'POST', body })
  } else if (hasFields || pending.length) {
    try {
      await ctx.api(path, { method: 'PATCH', body })
    } catch (error) {
      if (!isNotFound(error)) throw error
      // POST applies only supplied fields and creates missing collections as 在看.
      await ctx.api(path, { method: 'POST', body })
      created = true
    }
  }

  let confirmed = 0
  while (confirmed < pending.length) {
    const batch = pending.slice(confirmed, confirmed + BATCH_SIZE)
    try {
      await ctx.api(episodePath, { method: 'PATCH', body: { episode_id: batch, type: WATCHED } })
    } catch (error) {
      const subjectChange = created ? '条目已加入在看。' : hasFields ? '条目收藏已更新。' : ''
      const reason = error instanceof Error ? ` ${error.message}` : ''
      throw new Error(`${subjectChange}已确认标记 ${confirmed}/${pending.length} 集，本批结果未确认。请重试 --ep ${args.ep}。${reason}`)
    }
    confirmed += batch.length
  }

  const data = { subject_id: Number(args.arg), ...body, ...(created ? { type: STATUSES.doing } : {}),
    ...(args.ep === undefined ? {} : { through_episode: args.ep, episodes_marked: confirmed }) }
  return { data, text: () => [
    `条目 ${args.arg}${created ? ' 已加入在看' : ' 已更新'}`,
    ...(args.ep === undefined ? [] : [`已看至第 ${args.ep} 集（本次标记 ${confirmed} 集）`]),
  ].join('，') }
}

export async function runProgress(args: Args, ctx: Context): Promise<Result> {
  const path = `/v0/users/-/collections/${args.arg}`
  return args.command === 'episodes' ? episodes(args, ctx, path) : mark(args, ctx, path)
}
