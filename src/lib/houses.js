import {
  addDoc, collection, doc, getDocs, query, runTransaction, serverTimestamp, Timestamp, updateDoc, where, writeBatch,
} from 'firebase/firestore';
import { db } from '../firebase.js';

export const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_DEVICES = 5;

function baseMs(home, now) {
  return home && home.status === 'active' && home.expiresAt?.toMillis?.() > now ? home.expiresAt.toMillis() : now;
}

function gaFields(d) {
  return {
    gaCmac: d.gaCmac || '',
    gaApMac: d.gaApMac || '',
    gaQv: d.gaQv || '',
    gaSsid: d.gaSsid || '',
    gaSrvr: d.gaSrvr || '',
    gaNasId: d.gaNasId || '',
  };
}

// Creates an empty house. It starts as expired until someone pays.
export async function createHome(label) {
  const name = String(label || '').trim().slice(0, 30);
  if (!name) throw new Error('Escribe el nombre de la casa.');
  const ref = await addDoc(collection(db, 'homes'), {
    label: name,
    status: 'expired',
    planDays: 0,
    expiresAt: null,
    devices: [],
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  return ref.id;
}

// Adds days to a house. A payment covers every device of the house.
export async function extendHome(homeId, days) {
  const ref = doc(db, 'homes', homeId);
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error('La casa ya no existe.');
    const home = snap.data();
    const expiresAt = Timestamp.fromMillis(baseMs(home, Date.now()) + days * DAY_MS);
    tx.set(ref, { status: 'active', planDays: days, expiresAt, updatedAt: serverTimestamp() }, { merge: true });
    return expiresAt;
  });
}

export async function cutHome(homeId) {
  await updateDoc(doc(db, 'homes', homeId), { status: 'cut', updatedAt: serverTimestamp() });
}

// Renames a house. The portal shows the new name right away.
export async function renameHome(homeId, label) {
  const name = String(label || '').trim().slice(0, 30);
  if (!name) throw new Error('Escribe el nombre de la casa.');
  await updateDoc(doc(db, 'homes', homeId), { label: name, updatedAt: serverTimestamp() });
}

// Deletes a house. Its device records stay (without a house) so the cron job
// revokes their access in cnMaestro; the MACs can join another house later.
export async function deleteHome(homeId) {
  const snap = await getDocs(query(collection(db, 'devices'), where('homeId', '==', homeId)));
  const batch = writeBatch(db);
  snap.docs.forEach((d) => {
    batch.set(d.ref, { homeId: '', updatedAt: serverTimestamp() }, { merge: true });
  });
  batch.delete(doc(db, 'homes', homeId));
  await batch.commit();
}

// Frees one of the 5 slots: removes the MAC from the house and deletes its
// device record.
export async function removeDevice(homeId, mac) {
  const homeRef = doc(db, 'homes', homeId);
  const devRef = doc(db, 'devices', mac);
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(homeRef);
    if (!snap.exists()) throw new Error('La casa ya no existe.');
    const devices = (snap.data().devices || []).filter((m) => m !== mac);
    tx.set(homeRef, { devices, updatedAt: serverTimestamp() }, { merge: true });
    tx.delete(devRef);
  });
}

// Approves a paid request: registers the device in the chosen house (max 5),
// stores the portal signature on the device and extends the whole house.
// Returns the new expiration Timestamp.
export async function approvePayment(req, days) {
  if (!req.homeId) throw new Error('La solicitud no tiene casa. Recházala y pide al cliente que envíe una nueva.');
  const homeRef = doc(db, 'homes', req.homeId);
  const devRef = doc(db, 'devices', req.mac);
  return runTransaction(db, async (tx) => {
    const homeSnap = await tx.get(homeRef);
    if (!homeSnap.exists()) {
      throw new Error('La casa elegida ya no existe. Rechaza la solicitud y pide al cliente que envíe una nueva.');
    }
    const devSnap = await tx.get(devRef);
    const home = homeSnap.data();
    const cur = devSnap.exists() ? devSnap.data() : null;
    const devices = Array.isArray(home.devices) ? home.devices : [];

    if (cur && cur.homeId && cur.homeId !== req.homeId) {
      throw new Error('Esta MAC ya está registrada en otra casa. Quítala primero en Casas activas.');
    }
    let nextDevices = devices;
    if (!devices.includes(req.mac)) {
      if (devices.length >= MAX_DEVICES) {
        throw new Error(
          `La casa ${home.label || ''} ya tiene ${MAX_DEVICES} dispositivos (${MAX_DEVICES}/${MAX_DEVICES}). Quita uno en Casas activas para liberar cupo.`,
        );
      }
      nextDevices = [...devices, req.mac];
    }

    const expiresAt = Timestamp.fromMillis(baseMs(home, Date.now()) + days * DAY_MS);
    tx.set(
      homeRef,
      { devices: nextDevices, status: 'active', planDays: days, expiresAt, updatedAt: serverTimestamp() },
      { merge: true },
    );
    tx.set(
      devRef,
      {
        mac: req.mac,
        homeId: req.homeId,
        ...gaFields(req),
        registeredAt: cur?.registeredAt || serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
      { merge: true },
    );
    return expiresAt;
  });
}
