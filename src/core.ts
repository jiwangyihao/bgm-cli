// SPDX-License-Identifier: MPL-2.0
import { version } from '../package.json';

export const USER_AGENT = `jiwangyihao/bgm-cli/${version} (https://github.com/jiwangyihao/bgm-cli)`;
export const TYPES = { book: 1, anime: 2, music: 3, game: 4, real: 6 } as const;
export const STATUSES = { wish: 1, done: 2, doing: 3, on_hold: 4, dropped: 5 } as const;

export interface Args {
  command: string;
  arg?: string;
  username?: string;
  token?: string;
  tokenStdin?: boolean;
  noBrowser?: boolean;
  port?: number;
  clientId?: string;
  clientSecret?: string;
  json?: boolean;
  type?: keyof typeof TYPES | 'all';
  status?: keyof typeof STATUSES | 'all';
  search?: string;
  limit?: number;
  all?: boolean;
  today?: boolean;
  rate?: number;
  ep?: number;
  comment?: string;
}

export interface Config {
  username?: string;
  user_id?: number;
  token?: string;
  refresh_token?: string;
  expires_at?: number;
  redirect_uri?: string;
  client_id?: string;
  client_secret?: string;
}

export async function currentUsername({ config, api }: Context): Promise<string> {
  if (config.user_id && config.username) return config.username;
  const profile = await api<{ username: string }>('/v0/me');
  if (!profile?.username) throw new Error('Bangumi API 未返回当前用户名');
  return profile.username;
}
export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT';
  query?: Record<string, string | number | undefined>;
  body?: unknown;
}
export type Api = <T>(path: string, options?: RequestOptions) => Promise<T>;
export interface Context { config: Config; api: Api }
export interface Result { data: unknown; text: () => string }

export async function paginate<T>(
  getPage: (limit: number, offset: number) => Promise<{ data: T[]; total?: number }>,
  limit: number, pageSize = 50, matches?: (item: T) => boolean,
): Promise<T[]> {
  const result: T[] = [];
  let offset = 0;
  while (result.length < limit) {
    const size = matches ? pageSize : Math.min(pageSize, limit - result.length);
    const { data, total } = await getPage(size, offset);
    if (!data.length) break;
    for (const item of data) {
      if (!matches || matches(item)) result.push(item);
      if (result.length === limit) return result;
    }
    offset += data.length;
    if (total != null ? offset >= total : data.length < size) break;
  }
  return result;
}

// Keep multiline prose readable but don't let remote titles/comments control the terminal.
export function terminalText(text: string): string {
  return Bun.stripANSI(text).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, '');
}

let graphemes: Intl.Segmenter | undefined;
function cell(value: string | number | null | undefined): string {
  const text = terminalText(String(value ?? '—')).replace(/\s+/gu, ' ').trim() || '—';
  if (Bun.stringWidth(text) <= 44) return text;
  graphemes ??= new Intl.Segmenter('zh', { granularity: 'grapheme' });
  let end = 0, width = 0;
  for (const { segment } of graphemes.segment(text)) {
    width += Bun.stringWidth(segment);
    if (width > 43) break;
    end += segment.length;
  }
  return text.slice(0, end) + '…';
}

export function table(headers: readonly string[], rows: readonly (readonly (string | number | undefined | null)[])[]): string {
  if (!rows.length) return '无结果';
  const widths = headers.map(h => Bun.stringWidth(h));
  const formatted = rows.map(row => headers.map((_, i) => {
    const text = cell(row[i]);
    widths[i] = Math.max(widths[i]!, Bun.stringWidth(text));
    return text;
  }));
  const line = (row: readonly string[]) => row.map((s, i) =>
    i === row.length - 1 ? s : s + ' '.repeat(widths[i]! - Bun.stringWidth(s))).join('  ');
  return [line(headers), ...formatted.map(line)].join('\n');
}
