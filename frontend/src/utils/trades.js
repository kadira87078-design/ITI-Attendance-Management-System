// Trade collection compatibility (Phase 2).
//
// Canonical collection is lowercase `trades`. Production historically
// accumulated records in capital `Trades` before the canonicalization.
// Reads merge both collections (canonical wins on duplicate codes) so
// existing records are never silently ignored or duplicated; writes
// always target the canonical lowercase collection. No data migration
// is performed by this helper.

export const CANONICAL_TRADE_COLLECTION = 'trades';
export const LEGACY_TRADE_COLLECTION = 'Trades';

export const tradeCodeKey = (trade) =>
  String(trade?.code || trade?.id || '').trim().toUpperCase();

// Merge canonical + legacy trade docs, de-duplicated by upper-case code.
// Canonical (`trades`) entries win; legacy-only entries are appended in
// their original order. Entries without a code/id are dropped.
export const mergeTradeCollections = (canonical = [], legacy = []) => {
  const byCode = new Map();
  const merged = [];
  for (const trade of [...(canonical || []), ...(legacy || [])]) {
    const key = tradeCodeKey(trade);
    if (!key || byCode.has(key)) continue;
    byCode.set(key, trade);
    merged.push(trade);
  }
  return merged;
};
