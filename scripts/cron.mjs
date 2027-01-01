// Cron job (GitHub Actions): syncs houses/devices and grace grants with cnMaestro.
// Secrets (env): FIREBASE_SERVICE_ACCOUNT, CNMAESTRO_PORTAL_URL,
// CNMAESTRO_SECRET_KEY, optional CNMAESTRO_GUEST_USER, CNMAESTRO_GUEST_PASS.
//
// Data model:
//   homes/{homeId}   = { label, status, expiresAt, planDays, devices: [MAC, ...] }  (max 5)
//   devices/{MAC}    = { mac, homeId, ga*, cnStatus, cnError, cnSyncedAt }
// A payment covers the whole house: every device of an active house is
// authorized, and every device of a cut/expired house is revoked.

import { cert, initializeApp } from 'firebase-admin/app';
import { FieldValue, Timestamp, getFirestore } from 'firebase-admin/firestore';
import { authorizeClient, revokeClient } from './cnmaestro.mjs';

const GRACE_MINUTES = 10;
const GRACE_FALLBACK_MS = 90 * 1000; // give the Apps Script webhook time first
const MAX_DEVICES = 5;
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
    mac: d.mac || doc.id,
    gaCmac: d.gaCmac || '',
    gaApMac: d.gaApMac || '',
    gaQv: d.gaQv || '',
    gaSsid: d.gaSsid || '',
    gaSrvr: d.gaSrvr || '',
    gaNasId: d.gaNasId || '',
  };
}

function gaFields(ga) {
  return {
    gaCmac: ga.gaCmac || '',
    gaApMac: ga.gaApMac || '',
    gaQv: ga.gaQv || '',
    gaSsid: ga.gaSsid || '',
    gaSrvr: ga.gaSrvr || '',
    gaNasId: ga.gaNasId || '',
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

// Adds the MAC to the house (max 5) and creates/updates the device record with
// its portal signature. Throws an error with code 'full' when the house has 5.
async function registerDevice(mac, homeId, ga) {
  if (!homeId) throw new Error('La gracia no tiene casa (homeId).');
  const homeRef = db.collection('homes').doc(homeId);
  const devRef = db.collection('devices').doc(mac);
  return db.runTransaction(async (tx) => {
    const homeSnap = await tx.get(homeRef);
    const devSnap = await tx.get(devRef);
    if (!homeSnap.exists) throw new Error('La casa elegida ya no existe.');
    const home = homeSnap.data();
    const devices = Array.isArray(home.devices) ? home.devices : [];
    const cur = devSnap.exists ? devSnap.data() : null;
    if (cur && cur.homeId && cur.homeId !== homeId) throw new Error('La MAC ya está registrada en otra casa.');
    if (!devices.includes(mac)) {
      if (devices.length >= MAX_DEVICES) {
        const err = new Error('full');
        err.code = 'full';
        throw err;
      }
      tx.set(homeRef, { devices: [...devices, mac], updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    }
    tx.set(
      devRef,
      {
        mac,
        homeId,
        ...gaFields(ga),
        registeredAt: cur?.registeredAt || FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    );
  });
}

// 1. Homes: mark expired ones. Devices: authorize when their house is active,
//    revoke when the house is cut or expired.
async function syncDevices() {
  const homesSnap = await db.collection('homes').get();
  const homes = new Map();
  await runBatched('home', homesSnap.docs, async (homesDoc) => {
    const h = homesDoc.data();
    const expiresMs = h.expiresAt?.toMillis ? h.expiresAt.toMillis() : 0;
    if (h.status === 'active' && expiresMs <= now) {
      await homesDoc.ref.set({ status: 'expired', updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      h.status = 'expired';
      logOk('home', `${h.label || homesDoc.id} vencida`);
    }
    homes.set(homesDoc.id, h);
  });

  const snap = await db.collection('devices').get();
  await runBatched('device', snap.docs, async (doc) => {
    const dev = doc.data();
    const home = homes.get(dev.homeId) || null;
    const name = (home && home.label) || dev.homeId || doc.id;
    const expiresMs = home?.expiresAt?.toMillis ? home.expiresAt.toMillis() : 0;
    const active = Boolean(home) && home.status === 'active' && expiresMs > now;
    const ga = gaOf(doc);

    if (active) {
      if (dev.cnStatus === 'authorized') return;
      try {
        await authorizeClient(ga);
      } catch (e) {
        await doc.ref.set({ cnError: String(e?.message || e).slice(0, 300), cnErrorAt: FieldValue.serverTimestamp() }, { merge: true });
        throw e;
      }
      await doc.ref.set(
        { cnStatus: 'authorized', cnError: null, cnSyncedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() },
        { merge: true },
      );
      logOk('device', `${name} / ${doc.id} autorizado hasta ${new Date(expiresMs).toISOString()}`);
      return;
    }

    const patch = {};
    if (dev.cnStatus === 'authorized') {
      try {
        await revokeClient(ga);
      } catch (e) {
        await doc.ref.set({ cnError: String(e?.message || e).slice(0, 300), cnErrorAt: FieldValue.serverTimestamp() }, { merge: true });
        throw e;
      }
      patch.cnStatus = 'blocked';
      patch.cnSyncedAt = FieldValue.serverTimestamp();
      patch.cnError = null;
      logOk('device', `${name} / ${doc.id} bloqueado (${home && home.status === 'cut' ? 'corte manual' : 'vencido o sin casa'})`);
    } else if (dev.cnStatus == null) {
      patch.cnStatus = 'blocked';
    }
    if (dev.cnError) patch.cnError = null;
    if (Object.keys(patch).length) {
      patch.updatedAt = FieldValue.serverTimestamp();
      await doc.ref.set(patch, { merge: true });
    }
  });
}

// 2. Grace grants that the webhook did not process (webhook down or slow).
//    If the house is full (5 devices), the grace is blocked and the admin is
//    notified: the pending document is removed so the client can retry later.
async function grantPendingGraces() {
  const snap = await db.collection('graceRequests').where('applied', '==', false).get();
  const due = snap.docs.filter((doc) => {
    const created = doc.data().createdAt?.toMillis ? doc.data().createdAt.toMillis() : 0;
    return created > 0 && now - created >= GRACE_FALLBACK_MS;
  });
  await runBatched('grace', due, async (doc) => {
    const g = doc.data();
    const ga = gaOf(doc);
    try {
      await registerDevice(ga.mac, g.homeId, ga);
    } catch (e) {
      if (e?.code === 'full') {
        await doc.ref.delete();
        logOk('grace', `${doc.id} bloqueada: la casa ${g.homeId} ya tiene ${MAX_DEVICES} dispositivos`);
        return;
      }
      await doc.ref.set({ applied: true, error: String(e?.message || e).slice(0, 300) }, { merge: true });
      throw e;
    }
    try {
      await authorizeClient(ga);
    } catch (e) {
      await doc.ref.set({ applied: true, error: String(e?.message || e).slice(0, 300) }, { merge: true });
      throw e;
    }
    await db.collection('devices').doc(ga.mac).set(
      { cnStatus: 'authorized', cnError: null, cnSyncedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() },
      { merge: true },
    );
    await doc.ref.set(
      { applied: true, error: null, graceUntil: Timestamp.fromMillis(Date.now() + GRACE_MINUTES * 60000), graceEnded: false },
      { merge: true },
    );
    logOk('grace', `${doc.id} activada por ${GRACE_MINUTES} min (respaldo del cron)`);
  });
}

// 3. End graces whose 10 minutes passed (unless the device's house is paid and active).
async function endExpiredGraces() {
  const snap = await db.collection('graceRequests').where('applied', '==', true).get();
  const due = snap.docs.filter((doc) => {
    const g = doc.data();
    return g.graceEnded !== true && !g.error && g.graceUntil?.toMillis && g.graceUntil.toMillis() <= now;
  });
  await runBatched('grace-end', due, async (doc) => {
    const g = doc.data();
    const devSnap = await db.collection('devices').doc(g.mac).get();
    const dev = devSnap.exists ? devSnap.data() : null;
    const homeSnap = dev?.homeId ? await db.collection('homes').doc(dev.homeId).get() : null;
    const home = homeSnap && homeSnap.exists ? homeSnap.data() : null;
    const paid = Boolean(home && home.status === 'active' && home.expiresAt?.toMillis?.() > now);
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
    await syncDevices();
  } catch (e) {
    logErr('devices', e);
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
