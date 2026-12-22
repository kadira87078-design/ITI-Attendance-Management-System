"use strict";
/**
 * Idempotent legacy-trades copy (Phase 3/4, Stage F/K).
 * Copies each capital `Trades/{id}` document into lowercase
 * `trades/{id}` ONLY when the canonical document does not already
 * exist. Legacy documents are never modified or deleted. Re-running
 * is a no-op for already-copied trades. Run backup-export first.
 */
const admin = require("firebase-admin");

const SA_PATH =
  "C:/secrets/iti-attendance-system-dd901-firebase-adminsdk-fbsvc-f0c6b43dd3.json";

async function main() {
  admin.initializeApp({
    credential: admin.credential.cert(SA_PATH),
    projectId: "iti-attendance-system-dd901",
  });
  const db = admin.firestore();
  const legacy = await db.collection("Trades").get();
  let copied = 0;
  let skipped = 0;
  for (const doc of legacy.docs) {
    const ref = db.collection("trades").doc(doc.id);
    const existing = await ref.get();
    if (existing.exists) {
      skipped += 1;
      console.log(`SKIP existing trades/${doc.id}`);
      continue;
    }
    await ref.create({ ...(doc.data() || {}), migratedFromLegacyTrade: true });
    copied += 1;
    console.log(`COPIED Trades/${doc.id} -> trades/${doc.id}`);
  }
  const after = await db.collection("trades").get();
  console.log(`DONE copied=${copied} skipped=${skipped} canonicalTradesNow=${after.size} legacyTrades=${legacy.size}`);
}

main().then(() => process.exit(0)).catch((e) => { console.error("COPY_FAILED", e.code || e.message); process.exit(1); });
