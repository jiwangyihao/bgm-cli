// SPDX-License-Identifier: MPL-2.0
import { STATUSES, TYPES, type Args } from './core.ts';

const flags = {
  'auth set': ['username', 'token', 'token-stdin'], 'auth status': [], me: [],
  'auth app': ['client-id', 'client-secret'], 'auth login': ['no-browser', 'port', 'token', 'token-stdin'],
  watching: ['type', 'limit', 'all'], list: ['type', 'status', 'search', 'limit', 'all'],
  episodes: ['limit', 'all'], search: ['type', 'limit'], subject: [], calendar: ['today'],
  mark: ['status', 'rate', 'ep', 'comment'],
} as const;
const switches = { json: true, all: true, today: true, 'token-stdin': true, 'no-browser': true } as const;

export const HELP = `bgm · Bangumi 追番记录查询与管理

用法：bgm <命令> [参数] [--json]

  auth set [--username ID] [--token-stdin | --token PAT]  保存用户名或令牌
  auth app --client-id ID --client-secret SECRET         配置 OAuth 应用
  auth login [--no-browser] [--port 18923]               使用官方 OAuth 登录
  auth login (--token PAT | --token-stdin)               用个人令牌登录
  auth status | me                                      验证令牌或公开身份
  watching [用户名] [--type 类型] [--limit N | --all]    在看列表（默认动画）
  list [用户名] [--status 状态] [--type 类型]             全部收藏类型、状态
       [--search 关键词] [--limit N | --all]
  episodes <条目ID> [--limit N | --all]                  分集；有令牌时显示个人进度
  search <关键词> [--type 类型] [--limit N]               条目搜索（默认 10 条）
  subject <条目ID>                                       条目详情、评分、标签、简介
  calendar [--today]                                     每周放送表（按北京时间）
  mark <条目ID> [--status 状态] [--rate 1-10]             更新自己的收藏（需令牌）
       [--ep N] [--comment 短评]                         将正片标记为看到第 N 集

类型：anime / book / music / game / real / all
状态：wish / done / doing / on_hold / dropped / all（写入时不能用 all）
--json 输出结构化数据；--help 显示帮助；--version 显示版本。`;

function integer(value: string, flag: string, max = Number.MAX_SAFE_INTEGER): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < 1 || n > max)
    throw new Error(`--${flag} 需要${Number.isSafeInteger(max) && max < Number.MAX_SAFE_INTEGER ? ` 1–${max} 的整数` : '正整数'}`);
  return n;
}

export function parseArgs(argv: readonly string[]): Args {
  if (!argv.length) return { command: 'help' };
  let command: string | undefined, arg: string | undefined, literal = false;
  const args: Args = { command: '' };
  const seen = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const word = argv[i]!;
    if (!literal && word === '--') { literal = true; continue; }
    if (!literal && (word === '--help' || word === '-h')) return { command: 'help' };
    if (!literal && (word === '--version' || word === '-V')) return { command: 'version' };
    if (!literal && word.startsWith('-') && word !== '-') {
      if (!word.startsWith('--')) throw new Error('不支持此短选项，请查看 bgm --help');
      const end = word.indexOf('=');
      const flag = word.slice(2, end < 0 ? undefined : end);
      // Never echo unknown command-line input: it may be a misplaced credential.
      if (flag !== 'json' && !(command && Object.hasOwn(flags, command) &&
        (flags[command as keyof typeof flags] as readonly string[]).includes(flag)))
        throw new Error('命令不支持此选项，请查看 bgm --help');
      if (seen.has(flag)) throw new Error('不能重复指定同一选项');
      seen.add(flag);
      if (Object.hasOwn(switches, flag)) {
        if (end >= 0) throw new Error(`--${flag} 不接受值`);
        if (flag === 'token-stdin') args.tokenStdin = true;
        else if (flag === 'no-browser') args.noBrowser = true;
        else args[flag as 'json' | 'all' | 'today'] = true;
        continue;
      }
      const value = end >= 0 ? word.slice(end + 1) : argv[++i];
      if (value === undefined || (end < 0 && value.startsWith('--')) || (!value.trim() && flag !== 'comment'))
        throw new Error(`--${flag} 缺少有效值`);
      switch (flag) {
        case 'type':
          if (value !== 'all' && !Object.hasOwn(TYPES, value)) throw new Error('未知条目类型，请查看 bgm --help');
          args.type = value as Args['type']; break;
        case 'status':
          if (!(value === 'all' && command !== 'mark') && !Object.hasOwn(STATUSES, value)) throw new Error('无效的收藏状态');
          args.status = value as Args['status']; break;
        case 'ep': case 'limit': case 'rate': args[flag] = integer(value, flag, flag === 'rate' ? 10 : undefined); break;
        case 'port': args.port = integer(value, flag, 65535); break;
        case 'client-id': args.clientId = value; break;
        case 'client-secret': args.clientSecret = value; break;
        case 'username': case 'token': case 'comment': case 'search': args[flag] = value; break;
      }
      continue;
    }
    if (command === undefined) command = word;
    else if (command === 'auth') command = `auth ${word}`;
    else if (arg === undefined) arg = word;
    else throw new Error('位置参数过多；含空格的关键词请用引号括起');
  }
  if (!command || !Object.hasOwn(flags, command)) throw new Error('未知或不完整的命令，请查看 bgm --help');
  if (command === 'search' && !arg?.trim()) throw new Error('请指定搜索关键词');
  if (['subject', 'episodes', 'mark'].includes(command) &&
      (!arg || !/^\d+$/.test(arg) || !Number.isSafeInteger(Number(arg)) || Number(arg) < 1)) throw new Error('条目 ID 必须为正整数');
  if (arg !== undefined && !['subject', 'episodes', 'mark', 'search', 'list', 'watching'].includes(command)) throw new Error('此命令不接受位置参数');
  if (args.all && args.limit !== undefined) throw new Error('--all 和 --limit 只能选择一个');
  if (args.token && args.tokenStdin) throw new Error('--token 与 --token-stdin 不能同时使用');
  if (command === 'auth set' && !args.token && !args.tokenStdin && !args.username) throw new Error('请指定用户名或令牌');
  if (command === 'auth login' && (args.token || args.tokenStdin) && (args.noBrowser || args.port))
    throw new Error('使用个人令牌登录时无需指定浏览器或回调端口');
  if (command === 'auth app' && (!args.clientId || !args.clientSecret)) throw new Error('请同时指定 --client-id 和 --client-secret');
  if (command === 'mark' && !args.status && !args.rate && !args.ep && args.comment === undefined) throw new Error('请指定要更新的状态、评分、进度或短评');
  args.command = command;
  if (arg !== undefined) args.arg = arg;
  return args;
}
