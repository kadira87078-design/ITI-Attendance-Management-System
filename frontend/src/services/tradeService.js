import { collection, getDocs, query, where } from 'firebase/firestore';
import { db } from '../firebase/client';
import { getSessionRole, getSessionUid, getCachedProfile } from '../firebase/session';
import { getTeacherScopeIds } from '../utils/teacherScope';
import { callFunction, fromBackendStatus, normalizeError } from './api';
import {
  CANONICAL_TRADE_COLLECTION,
  LEGACY_TRADE_COLLECTION,
  mergeTradeCollections
} from '../utils/trades';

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
      let tradesQuery = collection(db, CANONICAL_TRADE_COLLECTION);
      if ((role === 'principal' || role === 'admin') && status) {
        tradesQuery = query(tradesQuery, where('status', '==', status));
      }
      const snapshot = await getDocs(tradesQuery);
      const canonicalTrades = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));

      // Compatibility: historical production trades live in capital
      // `Trades`. Read it best-effort (deployed rules may deny it) and
      // merge de-duplicated by code — canonical wins, nothing is
      // silently ignored, and a legacy-read failure never hides the
      // canonical list.
      let legacyTrades = [];
      try {
        const legacySnap = await getDocs(collection(db, LEGACY_TRADE_COLLECTION));
        legacyTrades = legacySnap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
        if ((role === 'principal' || role === 'admin') && status) {
          legacyTrades = legacyTrades.filter((trade) => trade.status === status);
        }
      } catch {
        legacyTrades = [];
      }
      const trades = mergeTradeCollections(canonicalTrades, legacyTrades);

      // Enrollment counts must respect what the caller may read under
      // security rules (rules do not filter list queries): PRINCIPAL
      // counts all trades; TEACHER counts only assigned trades; STUDENT
      // counts only their own record. Unassigned trades report 0.
      const countMap = {};
      const listedTradeIds = trades.map((trade) => trade.id);
      const countForTrades = async (tradeIds) => {
        for (const group of chunk(tradeIds)) {
          const studentsSnap = await getDocs(
            query(collection(db, 'students'), where('tradeId', 'in', group))
          );
          studentsSnap.forEach((studentDoc) => {
            const tradeId = studentDoc.data()?.tradeId;
            if (typeof tradeId === 'string' && tradeId.length > 0) {
              countMap[tradeId] = (countMap[tradeId] || 0) + 1;
            }
          });
        }
      };
      // Enrollment counts are enrichment only: any failure here (rules,
      // query limits, scope lookup) must degrade to 0 counts and never
      // hide the trade list itself.
      try {
      if (role === 'principal' || role === 'admin') {
        await countForTrades(listedTradeIds);
      } else if (role === 'teacher') {
        const scope = await getTeacherScopeIds(getSessionUid());
        await countForTrades(listedTradeIds.filter((id) => scope.tradeIds.includes(id)));
      } else if (role === 'student') {
        // Student docs are keyed by studentKey (not the Auth UID), so a
        // direct students/{uid} read misses current-format students. Use
        // the cached profile tradeId first, then the backend getStudent
        // lookup (which resolves by UID server-side) as fallback.
        let ownTradeId = getCachedProfile()?.tradeId || null;
        if (!ownTradeId) {
          const uid = getSessionUid();
          if (uid) {
            try {
              const own = await callFunction('getStudent', { studentUid: uid });
              ownTradeId = own?.tradeId || null;
            } catch {
              ownTradeId = null;
            }
          }
        }
        // Phase 2.2 (B2): match case-insensitively against canonical IDs.
        const ownTradeCode = ownTradeId ? String(ownTradeId).trim().toUpperCase() : '';
        const listedMatch = listedTradeIds.find(
          (id) => String(id).trim().toUpperCase() === ownTradeCode
        );
        if (listedMatch) {
          countMap[listedMatch] = 1;
        }
      }
      } catch {
        // Non-fatal by design: counts fall back to 0 for every trade.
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
