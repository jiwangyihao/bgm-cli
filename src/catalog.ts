import { TYPES, paginate, table, type Args, type Context, type Result } from './core.ts';

interface Subject {
  id: number;
  name: string;
  name_cn?: string;
  type: number;
  date?: string;
  rating?: { score: number; total: number; rank?: number };
  summary?: string;
  tags?: { name: string }[];
}

interface CalendarDay {
  weekday: { id: number; cn: string };
  items: Subject[];
}

const typeNames: Record<number, string> = { 1: '书籍', 2: '动画', 3: '音乐', 4: '游戏', 6: '三次元' };
const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function subjectTable(items: Subject[]): string {
  return table(['ID', '标题', '类型', '评分'], items.map(s => [
    s.id, s.name_cn || s.name, typeNames[s.type], s.rating?.score || '暂无',
  ]));
}

export async function runCatalog(args: Args, { api }: Context): Promise<Result> {
  switch (args.command) {
    case 'search': {
      if (!args.arg?.trim()) throw new Error('请输入搜索关键词');
      const body = args.type && args.type !== 'all'
        ? { keyword: args.arg, filter: { type: [TYPES[args.type]] } }
        : { keyword: args.arg };
      const data = await paginate<Subject>((limit, offset) => api('/v0/search/subjects', {
        method: 'POST', query: { limit, offset }, body,
      }), args.limit ?? 10, 50);
      return { data, text: () => data.length ? subjectTable(data) : '没有找到匹配的条目' };
    }
    case 'subject': {
      const s = await api<Subject>(`/v0/subjects/${args.arg}`);
      return { data: s, text: () => [
        `标题：${s.name_cn || s.name}`, `原名：${s.name}`, `ID：${s.id}`,
        `类型：${typeNames[s.type] ?? '未知'}`, `日期：${s.date || '暂无'}`,
        `评分：${s.rating?.total ? `${s.rating.score}（${s.rating.total} 人评分）` : '暂无'}`,
        `标签：${s.tags?.map(tag => tag.name).join('、') || '暂无'}`,
        '', `简介：${s.summary?.trim() || '暂无'}`,
      ].join('\n') };
    }
    case 'calendar': {
      let data = await api<CalendarDay[]>('/calendar');
      if (args.today) {
        const day = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'Asia/Shanghai' }).format(new Date());
        const id = weekdays.indexOf(day) + 1;
        data = data.filter(group => group.weekday.id === id);
      }
      return { data, text: () => data.map(group => `${group.weekday.cn}\n${group.items.length ? subjectTable(group.items) : '没有放送条目'}`).join('\n\n') || '没有放送条目' };
    }
    default: throw new Error('未知的条目命令');
  }
}
