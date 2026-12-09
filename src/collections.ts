// SPDX-License-Identifier: MPL-2.0
import { currentUsername, paginate, STATUSES, table, TYPES, type Args, type Context, type Result } from './core.ts';

interface Collection {
  subject_id: number;
  subject_type: number;
  type: number;
  private: boolean;
  ep_status: number;
  vol_status: number;
  rate: number;
  updated_at: string;
  subject?: {
    name: string;
    name_cn: string;
    eps: number;
    volumes: number;
    score: number;
  };
}

const mediaLabels: Record<number, string> = {
  [TYPES.book]: '书籍', [TYPES.anime]: '动画', [TYPES.music]: '音乐',
  [TYPES.game]: '游戏', [TYPES.real]: '三次元',
};
const statusLabels: Record<number, string> = {
  [STATUSES.wish]: '想', [STATUSES.done]: '完成', [STATUSES.doing]: '进行中',
  [STATUSES.on_hold]: '搁置', [STATUSES.dropped]: '抛弃',
};

function progress(item: Collection): string {
  const chapters = `${item.ep_status}/${item.subject?.eps || '?'}`;
  if (item.subject_type === TYPES.book) {
    return `${chapters}话 ${item.vol_status}/${item.subject?.volumes || '?'}册`;
  }
  if (item.subject_type === TYPES.anime || item.subject_type === TYPES.real) return `${chapters}集`;
  if (item.ep_status || item.subject?.eps) return `${chapters}章`;
  return '—';
}

export async function runCollections(args: Args, ctx: Context): Promise<Result> {
  const username = args.arg || args.username || (ctx.config.token ? await currentUsername(ctx) : ctx.config.username);
  if (!username) throw new Error('请提供用户名，或使用 bgm auth set 配置用户名或令牌。');
  const watching = args.command === 'watching';
  const media = args.type ?? (watching ? 'anime' : 'all');
  const status = args.status ?? (watching ? 'doing' : 'all');
  const keyword = args.search?.trim().toLowerCase();
  const path = `/v0/users/${encodeURIComponent(username)}/collections`;
  const items = await paginate<Collection>(
    (limit, offset) => ctx.api(path, { query: {
      limit, offset,
      subject_type: media === 'all' ? undefined : TYPES[media],
      type: status === 'all' ? undefined : STATUSES[status],
    } }),
    args.all ? Infinity : (args.limit ?? 30), 50,
    keyword ? item => !!(item.subject?.name_cn?.toLowerCase().includes(keyword)
      || item.subject?.name?.toLowerCase().includes(keyword)) : undefined,
  );
  return {
    data: items,
    text: () => items.length ? table(
      ['条目 ID', '中文名', '原名', '类型', '状态', '进度', '个人评分', '站点评分', '更新时间'],
      items.map(item => [
        item.subject_id, item.subject?.name_cn || '—', item.subject?.name || '—',
        mediaLabels[item.subject_type] ?? item.subject_type,
        `${statusLabels[item.type] ?? item.type}${item.private === true ? ' [私密]' : ''}`,
        progress(item), item.rate || '—', item.subject?.score || '—', item.updated_at,
      ]),
    ) : '未找到符合条件的收藏。',
  };
}
