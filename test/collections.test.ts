// SPDX-License-Identifier: MPL-2.0
import { expect, test } from 'bun:test';
import { runCollections } from '../src/collections.ts';
import type { Api } from '../src/core.ts';

function collection(id: number, name: string, name_cn: string) {
  return {
    subject_id: id, subject_type: 1, type: 3, ep_status: 4, vol_status: 2,
    private: false, rate: 8, updated_at: '2026-12-01T08:00:00Z',
    subject: { name, name_cn, eps: 0, volumes: 4, score: 7.5 },
  };
}

test('list searches both names across pages before counting matching rows', async () => {
  const records = Array.from({ length: 51 }, (_, index) => collection(index + 1, 'Other', '其他'));
  const matches = [collection(52, 'MY星', ''), collection(53, 'Other', 'my星译名')];
  records.push(...matches, collection(54, 'my星三', ''));
  const api: Api = async <T>(path: string, options?: Parameters<Api>[1]) => {
    expect(path).toBe('/v0/users/reader/collections');
    const query = options!.query!;
    expect(query.subject_type).toBeUndefined();
    expect(query.type).toBeUndefined();
    const offset = Number(query.offset);
    const limit = Number(query.limit);
    expect(limit).toBeLessThanOrEqual(50);
    return { total: records.length, data: records.slice(offset, offset + limit) } as T;
  };
  const result = await runCollections({ command: 'list', arg: 'reader', search: 'my星', limit: 2 }, {
    api, config: { username: 'another', token: 'token' },
  });
  expect(result.data).toEqual(matches);
  const text = result.text();
  for (const label of ['MY星', 'my星译名', '4/?话 2/4册', '站点评分', '个人评分', '7.5']) {
    expect(text).toContain(label);
  }
});

test('watching resolves a legacy token owner before listing their anime in progress', async () => {
  const api: Api = async <T>(path: string, options?: Parameters<Api>[1]) => {
    if (path === '/v0/me') return { username: 'owner' } as T;
    expect(path).toBe('/v0/users/owner/collections');
    expect(options?.query).toMatchObject({ subject_type: 2, type: 3 });
    return { total: 0, data: [] } as T;
  };
  const result = await runCollections({ command: 'watching' }, {
    api, config: { token: 'fixture', username: 'stale' },
  });
  expect(result.data).toEqual([]);
});

test('list uses the verified OAuth owner and preserves privacy per row in text and JSON', async () => {
  const records = [
    { ...collection(1, 'Private title', ''), private: true },
    collection(2, 'Public title', ''),
  ];
  const api: Api = async <T>(path: string) => {
    expect(path).toBe('/v0/users/owner/collections');
    return { total: records.length, data: records } as T;
  };
  const result = await runCollections({ command: 'list' }, {
    api, config: { token: 'access-fixture', refresh_token: 'refresh-fixture', user_id: 9, username: 'owner' },
  });
  expect(result.data).toEqual(records);
  const text = result.text();
  for (const secret of ['access-fixture', 'refresh-fixture']) {
    expect(text).not.toContain(secret);
    expect(JSON.stringify(result.data)).not.toContain(secret);
  }
  const [, privateRow, publicRow] = text.split('\n');
  expect(privateRow).toContain('Private title');
  expect(privateRow).toContain('[私密]');
  expect(publicRow).toContain('Public title');
  expect(publicRow).not.toContain('[私密]');
});

test('list propagates owner lookup failures even with a saved public username', async () => {
  const api: Api = async path => {
    expect(path).toBe('/v0/me');
    throw new Error('HTTP 401');
  };
  await expect(runCollections({ command: 'list' }, {
    api, config: { username: 'stale', token: 'fixture' },
  })).rejects.toThrow('HTTP 401');
});

test('list uses the configured public username without credentials', async () => {
  const api: Api = async <T>(path: string) => {
    expect(path).toBe('/v0/users/reader/collections');
    return { total: 0, data: [] } as T;
  };
  const result = await runCollections({ command: 'list' }, { api, config: { username: 'reader' } });
  expect(result.data).toEqual([]);
});
