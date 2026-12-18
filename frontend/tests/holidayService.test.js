import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normalizeBankHolidays, fetchBankHolidays } from '../src/services/holidayService.js';

const nagerPayload = [
  { date: '2026-01-15', name: 'Republic Day', types: ['Public'], counties: [] },
  { date: '2026-01-20', name: 'Maharashtra Day', types: ['Public'], counties: ['MH'] },
  { date: '2026-01-21', name: 'Some Day', types: ['Bank'], counties: [] }
];

describe('normalizeBankHolidays', () => {
  it('normalizes Nager.Date payloads and keeps only Public-type national entries', () => {
    const list = normalizeBankHolidays(nagerPayload);
    assert.equal(list.length, 1);
    assert.equal(list[0].date, '2026-01-15');
    assert.equal(list[0].title, 'Republic Day');
  });
  it('filters county-specific entries unless the state code matches', () => {
    assert.equal(normalizeBankHolidays(nagerPayload).some((h) => h.date === '2026-01-20'), false);
    const withState = normalizeBankHolidays(nagerPayload, 'MH');
    assert.equal(withState.some((h) => h.date === '2026-01-20'), true);
  });
  it('accepts wrapped payload shapes and drops invalid/duplicate dates', () => {
    const list = normalizeBankHolidays({ holidays: nagerPayload.concat([{ date: 'bad-date', name: 'x' }]) });
    assert.equal(list.length, 1);
  });
});

describe('fetchBankHolidays', () => {
  it('fetches from a configured URL using the injected fetch', async () => {
    const calls = [];
    const fetchImpl = async (url) => {
      calls.push(url);
      return { ok: true, json: async () => nagerPayload };
    };
    const list = await fetchBankHolidays({ fetchImpl, url: 'https://example.test/holidays', stateCode: 'IN' });
    assert.equal(calls.length, 1);
    assert.equal(list.length, 1);
    assert.equal(list[0].date, '2026-01-15');
  });
  it('rejects failed responses', async () => {
    const fetchImpl = async () => ({ ok: false, status: 500 });
    await assert.rejects(
      () => fetchBankHolidays({ fetchImpl, url: 'https://example.test/holidays' }),
      /Bank holiday request failed/
    );
  });
});
