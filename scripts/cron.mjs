// Cron job (GitHub Actions): syncs houses and grace grants with cnMaestro.
// Secrets (env): FIREBASE_SERVICE_ACCOUNT, CNMAESTRO_PORTAL_URL,
// CNMAESTRO_SECRET_KEY, optional CNMAESTRO_GUEST_USER, CNMAESTRO_GUEST_PASS.

import { cert, initializeApp } from 'firebase-admin/app';
import { FieldValue, Timestamp, getFirestore } from 'firebase-admin/firestore';
import { authorizeClient, revokeClient } from './cnmaestro.mjs';

const GRACE_MINUTES = 10;
const GRACE_FALLBACK_MS = 90 * 1000; // give the Apps Script webhook time first
const BATCH = 5;

let sa;
try {
  sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || '{}');
} catch {
  sa = {};
}
if (!sa.project_id || !sa.private_key || !sa.client_email) {
  console.error('Falta el secreto FIREBASE_SERVICE_ACCOUNT (JSON de la cuenta de servicio).');
  process.exit(1);
}
initializeApp({ credential: cert(sa) });

const db = getFirestore();
const now = Date.now();
let failures = 0;

function gaOf(doc) {
  const d = doc.data() || {};
  return {
    mac: doc.id,
    gaCmac: d.gaCmac || '',
    gaApMac: d.gaApMac || '',
    gaQv: d.gaQv || '',
    gaSsid: d.gaSsid || '',
    gaSrvr: d.gaSrvr || '',
    gaNasId: d.gaNasId || '',
  };
}

function logOk(name, msg) {
  console.log(`[ok] ${name}: ${msg}`);
}
function logErr(name, err) {
  failures += 1;
  console.error(`[error] ${name}: ${err?.message || err}`);
}

// Runs fn over items in small batches. A failure in one item never stops the rest.
async function runBatched(label, items, fn) {
  for (let i = 0; i < items.length; i += BATCH) {
    const slice = items.slice(i, i + BATCH);
    const results = await Promise.allSettled(slice.map(fn));
    results.forEach((r, j) => {
      if (r.status === 'rejected') logErr(`${label} ${slice[j].id}`, r.reason);
    });
  }
}

// 1. Houses: authorize active ones, revoke expired/cut ones, mark expired.
async function syncHouses() {
  const snap = await db.collection('houses').get();
  await runBatched('houses', snap.docs, async (doc) => {
    const h = doc.data();
    const ga = gaOf(doc);
    const name = h.label || doc.id;
    const expiresMs = h.expiresAt?.toMillis ? h.expiresAt.toMillis() : 0;
    const active = h.status === 'active' && expiresMs > now;

    if (active) {
      if (h.cnStatus === 'authorized') return;
      try {
        await authorizeClient(ga);
      } catch (e) {
        await doc.ref.set({ cnError: String(e?.message || e).slice(0, 300), cnErrorAt: FieldValue.serverTimestamp() }, { merge: true });
        throw e;
      }
      await doc.ref.set({ cnStatus: 'authorized', cnError: null, cnSyncedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      logOk('house', `${name} (${doc.id}) autorizado hasta ${new Date(expiresMs).toISOString()}`);
      return;
    }

    const patch = {};
    if (h.status === 'active') patch.status = 'expired';
    if (h.cnStatus === 'authorized') {
      try {
        await revokeClient(ga);
      } catch (e) {
        if (Object.keys(patch).length) await doc.ref.set(patch, { merge: true });
        await doc.ref.set({ cnError: String(e?.message || e).slice(0, 300), cnErrorAt: FieldValue.serverTimestamp() }, { merge: true });
        throw e;
      }
      patch.cnStatus = 'blocked';
      patch.cnSyncedAt = FieldValue.serverTimestamp();
      patch.cnError = null;
      logOk('house', `${name} (${doc.id}) bloqueado (${h.status === 'cut' ? 'corte manual' : 'vencido'})`);
    } else if (h.cnStatus == null) {
      patch.cnStatus = 'blocked';
    }
    if (Object.keys(patch).length) patch.updatedAt = FieldValue.serverTimestamp();
    if (h.cnError) patch.cnError = null;
    if (Object.keys(patch).length) await doc.ref.set(patch, { merge: true });
  });
}

// 2. Grace grants that the webhook did not process (webhook down or slow).
async function grantPendingGraces() {
  const snap = await db.collection('graceRequests').where('applied', '==', false).get();
  const due = snap.docs.filter((doc) => {
    const created = doc.data().createdAt?.toMillis ? doc.data().createdAt.toMillis() : 0;
    return created > 0 && now - created >= GRACE_FALLBACK_MS;
  });
  await runBatched('grace', due, async (doc) => {
    const ga = gaOf(doc);
    try {
      await authorizeClient(ga);
    } catch (e) {
      await doc.ref.set({ applied: true, error: String(e?.message || e).slice(0, 300) }, { merge: true });
      throw e;
    }
    await doc.ref.set(
      { applied: true, error: null, graceUntil: Timestamp.fromMillis(Date.now() + GRACE_MINUTES * 60000), graceEnded: false },
      { merge: true },
    );
    logOk('grace', `${doc.id} activada por ${GRACE_MINUTES} min (respaldo del cron)`);
  });
}

// 3. End graces whose 10 minutes passed (unless the house is paid and active).
async function endExpiredGraces() {
  const snap = await db.collection('graceRequests').where('applied', '==', true).get();
  const due = snap.docs.filter((doc) => {
    const g = doc.data();
    return g.graceEnded !== true && !g.error && g.graceUntil?.toMillis && g.graceUntil.toMillis() <= now;
  });
  await runBatched('grace-end', due, async (doc) => {
    const g = doc.data();
    const house = await db.collection('houses').doc(g.mac).get();
    const h = house.exists ? house.data() : null;
    const paid = h && h.status === 'active' && h.expiresAt?.toMillis?.() > now;
    if (paid) {
      await doc.ref.set({ graceEnded: true, graceEndedAt: FieldValue.serverTimestamp() }, { merge: true });
      return;
    }
    await revokeClient(gaOf(doc));
    await doc.ref.set({ graceEnded: true, graceEndedAt: FieldValue.serverTimestamp() }, { merge: true });
    logOk('grace-end', `${doc.id} finalizada`);
  });
}

async function main() {
  try {
    await syncHouses();
  } catch (e) {
    logErr('houses', e);
  }
  try {
    await grantPendingGraces();
  } catch (e) {
    logErr('grace', e);
  }
  try {
    await endExpiredGraces();
  } catch (e) {
    logErr('grace-end', e);
  }
  console.log(failures ? `Terminado con ${failures} error(es).` : 'Terminado sin errores.');
  process.exit(failures ? 1 : 0);
}

main();
