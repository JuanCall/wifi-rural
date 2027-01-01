import { doc, runTransaction, serverTimestamp, Timestamp } from 'firebase/firestore';
import { db } from '../firebase.js';

export const DAY_MS = 24 * 60 * 60 * 1000;

// Adds days to a house and marks it active. If the house is not active or is
// already expired, the days start counting from now. `extra` carries portal
// data (label, ga*) only when approving a request.
export async function extendHouse(mac, days, extra = {}) {
  const ref = doc(db, 'houses', mac);
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    const cur = snap.exists() ? snap.data() : {};
    const now = Date.now();
    const base = cur.status === 'active' && cur.expiresAt?.toMillis?.() > now ? cur.expiresAt.toMillis() : now;
    const expiresAt = Timestamp.fromMillis(base + days * DAY_MS);
    tx.set(
      ref,
      {
        mac,
        label: cur.label || extra.label || mac,
        gaCmac: cur.gaCmac || extra.gaCmac || '',
        gaApMac: cur.gaApMac || extra.gaApMac || '',
        gaQv: extra.gaQv || cur.gaQv || '',
        gaSsid: cur.gaSsid || extra.gaSsid || '',
        gaSrvr: cur.gaSrvr || extra.gaSrvr || '',
        gaNasId: cur.gaNasId || extra.gaNasId || '',
        status: 'active',
        planDays: days,
        expiresAt,
        updatedAt: serverTimestamp(),
      },
      { merge: true },
    );
    return expiresAt;
  });
}
