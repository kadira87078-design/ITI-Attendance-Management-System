import { collection, getDocs, query, where } from 'firebase/firestore';
import { db } from '../firebase/client';
import { getSessionRole } from '../firebase/session';
import { callFunction, fromBackendStatus, normalizeError } from './api';

const VALID_STATUSES = ['ACTIVE', 'INACTIVE', 'SUSPENDED'];
const IN_QUERY_LIMIT = 10;

const chunk = (items, size = IN_QUERY_LIMIT) => {
  const groups = [];
  for (let i = 0; i < items.length; i += size) groups.push(items.slice(i, i + size));
  return groups;
};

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
  // Hybrid migration: listing is a pure read with no audit side-effects, so
  // it now uses the Client SDK directly (Firestore rules already allow
  // reads for ACTIVE users and scope student visibility). Enrollment counts
  // are computed from students readable by the caller (exact for PRINCIPAL,
  // and for TEACHERs within their assigned trades; a STUDENT only sees
  // their own record). Status filtering is PRINCIPAL-only, mirroring the
  // former listTrades callable exactly.
  // createTrade/updateTrade intentionally remain callable (trusted
  // backend): they write audit_logs, which clients may not write without
  // weakening audit integrity.
  async getTrades(status) {
    if (status && !VALID_STATUSES.includes(status)) {
      const err = new Error(
        `Invalid status. Allowed values: ${VALID_STATUSES.join(', ')}.`
      );
      err.code = 'invalid-argument';
      throw err;
    }
    try {
      const role = await getSessionRole();
      let tradesQuery = collection(db, 'trades');
      if (role === 'principal' && status) {
        tradesQuery = query(tradesQuery, where('status', '==', status));
      }
      const snapshot = await getDocs(tradesQuery);
      const trades = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));

      const countMap = {};
      const tradeIds = trades.map((trade) => trade.id);
      for (const group of chunk(tradeIds)) {
        const studentsSnap = await getDocs(
          query(collection(db, 'students'), where('tradeId', 'in', group))
        );
        studentsSnap.forEach((doc) => {
          const tradeId = doc.data()?.tradeId;
          if (typeof tradeId === 'string' && tradeId.length > 0) {
            countMap[tradeId] = (countMap[tradeId] || 0) + 1;
          }
        });
      }

      return trades.map((trade) =>
        mapTrade({ ...trade, currentEnrollment: countMap[trade.id] || 0 })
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
      fullName: String(data.fullName || data.name || '').trim(),
      level: String(data.level || 'Foundation').trim(),
      capacity: Number(data.capacity || 50)
    };
    if (data.status) payload.status = String(data.status).toUpperCase();
    return callFunction('createTrade', payload);
  },

  async updateTrade(code, data) {
    const payload = { tradeId: String(code || '').trim().toUpperCase() };
    if (data.name) payload.name = String(data.name).trim();
    if (data.fullName) payload.fullName = String(data.fullName).trim();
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
  }
};
