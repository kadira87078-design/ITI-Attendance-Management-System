import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fetchAllPages } from '../src/services/studentPaging.js';

describe('fetchAllPages', () => {
  it('fetches every page until hasMore is false', async () => {
    const calls = [];
    const rows = await fetchAllPages(async (page, pageSize) => {
      calls.push([page, pageSize]);
      const all = ['a', 'b', 'c', 'd', 'e'];
      const slice = all.slice((page - 1) * 2, page * 2);
      return { students: slice, hasMore: page * 2 < all.length };
    }, { pageSize: 2 });
    assert.deepEqual(rows, ['a', 'b', 'c', 'd', 'e']);
    assert.deepEqual(calls, [[1, 2], [2, 2], [3, 2]]);
  });

  it('infers hasMore from a full page when the flag is absent', async () => {
    const rows = await fetchAllPages(async (page) => {
      if (page === 1) return { students: ['a', 'b'] };
      return { students: ['c'] };
    }, { pageSize: 2 });
    assert.deepEqual(rows, ['a', 'b', 'c']);
  });

  it('stops on an empty page even if hasMore claims otherwise', async () => {
    let calls = 0;
    const rows = await fetchAllPages(async () => {
      calls += 1;
      return { students: [], hasMore: true };
    }, { pageSize: 2 });
    assert.deepEqual(rows, []);
    assert.equal(calls, 1);
  });

  it('tolerates missing students/key data', async () => {
    const rows = await fetchAllPages(async () => null, { pageSize: 2 });
    assert.deepEqual(rows, []);
  });

  it('never exceeds maxPages', async () => {
    let calls = 0;
    const rows = await fetchAllPages(async (page) => {
      calls += 1;
      return { students: [`s${page}`], hasMore: true };
    }, { pageSize: 1, maxPages: 3 });
    assert.equal(calls, 3);
    assert.deepEqual(rows, ['s1', 's2', 's3']);
  });
});
