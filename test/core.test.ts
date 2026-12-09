import { expect, test } from 'bun:test';
import { parseArgs } from '../src/args.ts';
import { paginate, table } from '../src/core.ts';

test('解析公开查询、全局 JSON 和全部条目类型', () => {
  expect(parseArgs(['--json', 'list', 'sai', '--status', 'doing', '--type=all', '--search', '星', '--limit', '3'])).toEqual({
    command: 'list', arg: 'sai', status: 'doing', type: 'all', search: '星', limit: 3, json: true,
  });
  expect(parseArgs(['search', '--', '--keyword']).arg).toBe('--keyword');
  for (const type of ['anime', 'book', 'music', 'game', 'real', 'all'])
    expect(parseArgs(['watching', '--type', type, '--all']).type).toBe(type);
});

test('解析更新、清空短评及两种配置模式', () => {
  for (const status of ['wish', 'done', 'doing', 'on_hold', 'dropped'])
    expect(parseArgs(['mark', '123', '--status', status, '--rate', '10', '--ep=3', '--comment='])).toEqual({
      command: 'mark', arg: '123', status, rate: 10, ep: 3, comment: '',
    });
  expect(parseArgs(['auth', 'set', '--username', 'sai']).username).toBe('sai');
  expect(parseArgs(['auth', 'set', '--token-stdin']).tokenStdin).toBe(true);
  expect(parseArgs(['auth', 'set', '--token', 'test-value']).token).toBe('test-value');
});

test('解析 OAuth 应用、无头授权和个人令牌登录', () => {
  expect(parseArgs(['auth', 'login', '--no-browser', '--port', '18923', '--json'])).toEqual({
    command: 'auth login', noBrowser: true, port: 18923, json: true,
  });
  expect(parseArgs(['auth', 'login', '--token-stdin']).tokenStdin).toBe(true);
  expect(parseArgs(['auth', 'app', '--client-id', 'fixture', '--client-secret', 'fixture'])).toEqual({
    command: 'auth app', clientId: 'fixture', clientSecret: 'fixture',
  });
  for (const argv of [
    ['auth', 'login', '--port', '65536'], ['auth', 'login', '--token-stdin', '--no-browser'],
    ['auth', 'app', '--client-id', 'incomplete'],
  ]) expect(() => parseArgs(argv)).toThrow();
});

test('写入前拒绝无效参数、冲突选项、重复项和越界数值', () => {
  for (const argv of [
    ['auth', 'set', '--token-stdin', '--token', 'secret'], ['auth', 'set'],
    ['list', '--status', 'other'], ['list', '--type', 'constructor'], ['list', '--limit', '0'],
    ['list', '--all', '--limit', '2'], ['list', '--type', 'anime', '--type', 'book'],
    ['calendar', '--ep', '2'], ['search'], ['subject', '1e2'], ['episodes', '-1'],
    ['mark', '2'], ['mark', '2', '--status', 'all'], ['mark', '2', '--rate', '0'],
    ['mark', '2', '--rate', '11'], ['mark', '2', '--ep', '2.5'],
  ]) expect(() => parseArgs(argv)).toThrow();
  try { parseArgs(['auth', 'set', '--token', 'test-secret', '--test-secret']); }
  catch (error) { expect(String(error)).not.toContain('test-secret'); }
});

test('分页：按原始行数前移，筛选空页继续，命中上限即停止', async () => {
  const offsets: number[] = [];
  const records = [1, 2, 3, 4, 5, 6, 7];
  const result = await paginate(async (limit, offset) => {
    offsets.push(offset);
    return { total: records.length, data: records.slice(offset, offset + limit) };
  }, 2, 2, n => n === 4 || n === 5);
  expect(result).toEqual([4, 5]);
  expect(offsets).toEqual([0, 2, 4]);
});

test('分页：服务端缩短单页但 total 未耗尽；没有 total 时遇到空页终止', async () => {
  const ids = [1, 2, 3, 4];
  expect(await paginate(async (_, offset) => ({ data: ids.slice(offset, offset + 1), total: 4 }), Infinity)).toEqual(ids);
  const offsets: number[] = [];
  expect(await paginate(async (size, offset) => {
    offsets.push(offset); return { data: ids.slice(offset, offset + size) };
  }, Infinity, 2)).toEqual(ids);
  expect(offsets).toEqual([0, 2, 4]);
});

test('中文、人名与 ASCII 按显示宽度对齐，标题不可注入 ANSI 或换行', () => {
  const rendered = table(['标题', '评分'], [['AB', 8], ['中文', 9], ['\x1b[31m星\x1b[0m\nA', 7]]);
  const lines = rendered.split('\n');
  expect(lines).toEqual(['标题  评分', 'AB    8', '中文  9', '星 A  7']);
  expect(lines.map(s => Bun.stringWidth(s.slice(0, s.lastIndexOf('  ') + 2)))).toEqual([6, 6, 6, 6]);
  expect(table(['名'], [['星'.repeat(50)]])).toContain('…');
  expect(table(['名'], [])).toBe('无结果');
});
