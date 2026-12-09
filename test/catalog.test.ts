import { expect, setSystemTime, test } from 'bun:test';
import { runCatalog } from '../src/catalog.ts';
import type { Api } from '../src/core.ts';

test('search combines pages in order and preserves the type filter', async () => {
  const subjects = Array.from({ length: 151 }, (_, i) => ({ id: i + 1, type: 2, name: `条目${i + 1}` }));
  const api: Api = async <T>(path: string, options?: Parameters<Api>[1]) => {
    expect(path).toBe('/v0/search/subjects');
    expect(options?.method).toBe('POST');
    expect(options?.body).toEqual({ keyword: '条目', filter: { type: [2] } });
    const offset = Number(options?.query?.offset);
    const limit = Number(options?.query?.limit);
    return { total: subjects.length, data: subjects.slice(offset, offset + limit) } as T;
  };
  const result = await runCatalog({ command: 'search', arg: '条目', type: 'anime', limit: 125 }, { config: {}, api });
  expect(result.data).toEqual(subjects.slice(0, 125));
});

test('today includes only Monday just after Shanghai midnight on UTC Sunday', async () => {
  const monday = { weekday: { id: 1, cn: '星期一' }, items: [{ id: 7, type: 2, name: '周一动画' }] };
  const sunday = { weekday: { id: 7, cn: '星期日' }, items: [] };
  const api: Api = async <T>(path: string) => {
    expect(path).toBe('/calendar');
    return [sunday, monday] as T;
  };
  setSystemTime(new Date('2026-12-06T16:01:00Z'));
  try {
    const result = await runCatalog({ command: 'calendar', today: true }, { config: {}, api });
    expect(result.data).toEqual([monday]);
    expect(result.text()).toContain('周一动画');
    expect(result.text()).not.toContain('星期日');
  } finally {
    setSystemTime();
  }
});
