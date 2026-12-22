"use strict";

/**
 * Phase 2 trade-collection compatibility:
 * - canonical collection is lowercase `trades` (all writes target it)
 * - legacy capital `Trades` records remain visible to existence /
 *   duplicate checks so they are never silently ignored or duplicated
 * - findTradeDocCompat prefers canonical, falls back to legacy
 */

process.env.FIRESTORE_EMULATOR_HOST =
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  TRADE_COLLECTIONS,
  findTradeDocCompat,
  tradeCodeExistsCompat,
} = require("../src/handlers");

// Minimal Firestore-shaped fake over { collectionName: { docId: data } }.
function fakeDb(collections) {
  const snapFor = (id, data) => ({
    exists: data !== undefined,
    id,
    data: () => data,
  });
  return {
    collection(name) {
      const docs = collections[name] || {};
      return {
        doc(id) {
          return { get: async () => snapFor(id, docs[id]) };
        },
        where(field, op, value) {
          return {
            limit: () => ({
              get: async () => {
                const hits = Object.entries(docs)
                  .filter(([, data]) => data && data[field] === value)
                  .map(([id, data]) => snapFor(id, data));
                return { empty: hits.length === 0, docs: hits };
              },
            }),
          };
        },
      };
    },
  };
}

describe("trade collection compatibility (Phase 2/5 reconciled)", () => {
  it("declares Trades canonical, legacy trades second", () => {
    assert.deepEqual(TRADE_COLLECTIONS, ["Trades", "trades"]);
  });

  it("finds a canonical Trades trade first", async () => {
    const db = fakeDb({
      Trades: { ELEC: { code: "ELEC", name: "Electrician" } },
      trades: { ELEC: { code: "ELEC", name: "Legacy Electrician" } },
    });
    const snap = await findTradeDocCompat("elec", db);
    assert.equal(snap.exists, true);
    assert.equal(snap.data().name, "Electrician");
  });

  it("falls back to legacy lowercase trades when canonical is empty", async () => {
    const db = fakeDb({
      Trades: {},
      trades: { PP: { code: "PP", name: "Python" } },
    });
    const snap = await findTradeDocCompat("PP", db);
    assert.equal(snap.exists, true);
    assert.equal(snap.id, "PP");
  });

  it("returns null when the trade exists in neither collection", async () => {
    const db = fakeDb({ trades: {}, Trades: {} });
    assert.equal(await findTradeDocCompat("NOPE", db), null);
    assert.equal(await findTradeDocCompat("", db), null);
  });

  it("duplicate guard sees legacy-only codes (prevents duplication)", async () => {
    const db = fakeDb({
      Trades: {},
      trades: { TESTT: { code: "TESTT", name: "Test Trade" } },
    });
    assert.equal(await tradeCodeExistsCompat("TESTT", db), true);
    assert.equal(await tradeCodeExistsCompat("BRANDNEW", db), false);
  });

  it("duplicate guard also matches legacy docs by document ID", async () => {
    const db = fakeDb({
      Trades: {},
      trades: { VV: { name: "Electrician" } },
    });
    assert.equal(await tradeCodeExistsCompat("VV", db), true);
  });
});
