import { getMessaging, getToken, isSupported } from 'firebase/messaging';
import { doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { app, db, firebaseConfig, vapidKey } from '../firebase.js';

// Returns the current notification state for this device:
// 'unsupported' | 'denied' | 'off' (not asked yet) | 'granted'.
export async function pushStatus() {
  if (!('serviceWorker' in navigator) || !('Notification' in window)) return 'unsupported';
  if (!(await isSupported())) return 'unsupported';
  if (!vapidKey) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  if (Notification.permission === 'granted') return 'granted';
  return 'off';
}

// Asks for notification permission, registers the FCM service worker and
// stores the device token for the Apps Script webhook.
export async function enablePush() {
  if (!('serviceWorker' in navigator) || !('Notification' in window)) {
    throw new Error('Este navegador no soporta notificaciones.');
  }
  if (!(await isSupported())) {
    throw new Error('Este navegador no soporta notificaciones push.');
  }
  if (!vapidKey) {
    throw new Error('Falta VITE_FIREBASE_VAPID_KEY en el archivo .env.');
  }
  if (Notification.permission !== 'granted') {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      throw new Error('Permiso de notificaciones denegado.');
    }
  }
  const swUrl = `/firebase-messaging-sw.js?config=${encodeURIComponent(btoa(JSON.stringify(firebaseConfig)))}`;
  const registration = await navigator.serviceWorker.register(swUrl);
  const token = await getToken(getMessaging(app), { vapidKey, serviceWorkerRegistration: registration });
  if (!token) throw new Error('No se obtuvo un token de notificaciones.');
  await setDoc(doc(db, 'fcmTokens', token), {
    token,
    ua: navigator.userAgent.slice(0, 200),
    updatedAt: serverTimestamp(),
  });
  return token;
}
