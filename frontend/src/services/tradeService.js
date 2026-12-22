import { callFunction, fromBackendStatus, normalizeError } from './api';

const VALID_STATUSES = ['ACTIVE', 'INACTIVE', 'SUSPENDED'];

export const mapTrade = (trade) => ({
  id: trade.id || trade.code,
  code: trade.code || trade.id,
  short: trade.code || trade.id,
  name: trade.fullName || trade.name || '',
  tradeName: trade.name || trade.fullName || '',
  fullName: trade.fullName || trade.name || '',
  level: trade.level || '',
  capacity: Number(trade.capacity || 0),
  currentEnrollment: Number(trade.currentEnrollment || 0),
  status: fromBackendStatus(trade.status),
  backendStatus: trade.status
});

export const tradeService = {
  // Listing goes through the trusted backend `listTrades` callable
  // (Phase 12B Task 6): the previous direct Client-SDK reads fail under
  // the deny-by-default Firestore rules (list queries cannot be proven
  // for Trades/Students), leaving dropdowns empty. The backend scopes
  // enrollment counts per caller (exact for ADMIN/PRINCIPAL, assigned
  // trades for TEACHER, own trade for STUDENT) and honors the status
  // filter for ADMIN/PRINCIPAL only — behavior is unchanged, only the
  // transport moved server-side. Mutations already used callables.
  async getTrades(status) {
    if (status && !VALID_STATUSES.includes(status)) {
      const err = new Error(
        `Invalid status. Allowed values: ${VALID_STATUSES.join(', ')}.`
      );
      err.code = 'invalid-argument';
      throw err;
    }
    try {
      const data = await callFunction('listTrades', status ? { status } : {});
      const trades = Array.isArray(data?.trades) ? data.trades : [];
      return trades.map((trade) =>
        mapTrade({ ...trade, currentEnrollment: Number(trade.currentEnrollment || 0) })
      );
    } catch (err) {
      throw normalizeError(err);
    }
  },

  async getTradeByCode(code) {
    const target = String(code || '').toUpperCase();
    const trades = await this.getTrades();
    return trades.find((t) => t.code.toUpperCase() === target) || null;
  },

  async createTrade(data) {
    const payload = {
      code: String(data.code || '').trim().toUpperCase(),
      name: String(data.name || '').trim(),
      level: String(data.level || 'Foundation').trim(),
      capacity: Number(data.capacity || 50)
    };
    if (data.status) payload.status = String(data.status).toUpperCase();
    return callFunction('createTrade', payload);
  },

  async updateTrade(code, data) {
    const payload = { tradeId: String(code || '').trim().toUpperCase() };
    if (data.name) payload.name = String(data.name).trim();
    if (data.level) payload.level = String(data.level).trim();
    if (data.capacity !== undefined) payload.capacity = Number(data.capacity);
    if (data.status) payload.status = String(data.status).toUpperCase();
    return callFunction('updateTrade', payload);
  },

  // The backend has no delete endpoint; trades are deactivated by status.
  async deleteTrade(code) {
    return callFunction('updateTrade', {
      tradeId: String(code || '').trim().toUpperCase(),
      status: 'INACTIVE'
    });
  },

  async deactivateTrade(code) {
    return this.deleteTrade(code);
  },

  // Permanent deletion (ADMIN only, backend reference-checked): succeeds
  // only when nothing references the trade; historical attendance blocks it.
  async permanentDeleteTrade(code, expectedTradeCode) {
    return callFunction('permanentDeleteTrade', {
      tradeId: String(code || '').trim().toUpperCase(),
      expectedTradeCode: String(expectedTradeCode || '').trim().toUpperCase(),
    });
  }
};
