import { useEffect, useState } from 'react';
import { onAuthStateChanged, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { doc, getDoc, onSnapshot } from 'firebase/firestore';
import { auth, db } from '../firebase.js';
import RequestsTab from './admin/RequestsTab.jsx';
import HousesTab from './admin/HousesTab.jsx';
import SettingsTab from './admin/SettingsTab.jsx';

function Login() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(ev) {
    ev.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await signInWithEmailAndPassword(auth, email.trim(), password);
    } catch (e) {
      const code = e?.code || '';
      setError(
        code === 'invalid-credential' || code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found'
          ? 'Correo o contraseña incorrectos.'
          : 'No se pudo iniciar sesión. Revisa tu conexión e intenta de nuevo.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="wrap">
      <form className="card stack" onSubmit={submit} noValidate>
        <h1>Panel de administración</h1>
        <p className="small muted">Ingresa con tu cuenta de administrador.</p>
        <label className="field">
          Correo
          <input type="email" autoComplete="username" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </label>
        <label className="field">
          Contraseña
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        {error && <div className="note err">{error}</div>}
        <button type="submit" className="btn primary block" disabled={busy || !email || !password}>
          {busy ? 'Ingresando…' : 'Ingresar'}
        </button>
      </form>
    </div>
  );
}

export default function Admin() {
  const [user, setUser] = useState(undefined);
  const [isAdmin, setIsAdmin] = useState(null);
  const [tab, setTab] = useState('requests');
  const [config, setConfig] = useState(null);
  const [pendingCount, setPendingCount] = useState(0);

  useEffect(() => {
    return onAuthStateChanged(auth, (u) => {
      setUser(u);
      if (!u) {
        setIsAdmin(null);
        setConfig(null);
      }
    });
  }, []);

  useEffect(() => {
    if (!user) return undefined;
    let alive = true;
    getDoc(doc(db, 'admins', user.uid))
      .then((snap) => alive && setIsAdmin(snap.exists()))
      .catch(() => alive && setIsAdmin(false));
    return () => {
      alive = false;
    };
  }, [user]);

  useEffect(() => {
    if (!isAdmin) return undefined;
    return onSnapshot(
      doc(db, 'config', 'settings'),
      (snap) => setConfig(snap.exists() ? snap.data() : null),
      () => setConfig(null),
    );
  }, [isAdmin]);

  if (user === undefined) {
    return <div className="wrap"><div className="card center muted">Cargando…</div></div>;
  }
  if (!user) return <Login />;
  if (isAdmin === null) {
    return <div className="wrap"><div className="card center muted">Verificando permisos…</div></div>;
  }
  if (!isAdmin) {
    return (
      <div className="wrap">
        <div className="card stack">
          <h1>Sin acceso</h1>
          <div className="note warn">
            La cuenta <strong>{user.email}</strong> no es administradora. Pide que agreguen tu UID a la colección{' '}
            <span className="mono">admins</span>.
          </div>
          <button type="button" className="btn" onClick={() => signOut(auth)}>Cerrar sesión</button>
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="top">
        <div>
          <h1>WiFi Rural · Administración</h1>
          <div className="sub">{user.email}</div>
        </div>
        <button type="button" className="btn small on-dark" onClick={() => signOut(auth)}>Cerrar sesión</button>
      </div>

      <div className="wrap wide" style={{ paddingTop: 0 }}>
        <div className="tabs" style={{ padding: '10px 0 0' }}>
          <button type="button" className={tab === 'requests' ? 'on' : ''} onClick={() => setTab('requests')}>
            Solicitudes {pendingCount > 0 && <span className="count">({pendingCount})</span>}
          </button>
          <button type="button" className={tab === 'houses' ? 'on' : ''} onClick={() => setTab('houses')}>
            Casas activas
          </button>
          <button type="button" className={tab === 'settings' ? 'on' : ''} onClick={() => setTab('settings')}>
            Configuración
          </button>
        </div>

        {tab === 'requests' && <RequestsTab config={config} onPendingCount={setPendingCount} />}
        {tab === 'houses' && <HousesTab />}
        {tab === 'settings' && <SettingsTab config={config} />}
      </div>
    </div>
  );
}
