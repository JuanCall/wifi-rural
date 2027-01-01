import { useEffect, useState } from 'react';
import { collection, onSnapshot } from 'firebase/firestore';
import { db } from '../../firebase.js';
import { MAX_DEVICES, createHome, cutHome, extendHome, removeDevice } from '../../lib/houses.js';
import { fmtDate, statusOf } from '../../lib/plans.js';

const EXTRA_DAYS = [1, 3, 7, 14, 30];

export default function HousesTab() {
  const [homes, setHomes] = useState([]);
  const [devices, setDevices] = useState([]);
  const [newLabel, setNewLabel] = useState('');
  const [days, setDays] = useState({});
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    return onSnapshot(
      collection(db, 'homes'),
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        list.sort((a, b) => String(a.label || '').localeCompare(String(b.label || ''), 'es'));
        setHomes(list);
        setError('');
      },
      (e) => setError('No se pudieron cargar las casas: ' + e.message),
    );
  }, []);

  useEffect(() => {
    return onSnapshot(
      collection(db, 'devices'),
      (snap) => setDevices(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
      () => {},
    );
  }, []);

  function devicesOf(homeId) {
    return devices.filter((d) => d.homeId === homeId).sort((a, b) => String(a.mac).localeCompare(String(b.mac)));
  }

  async function addHome(ev) {
    ev.preventDefault();
    if (busy) return;
    setBusy('new');
    setMessage('');
    setError('');
    try {
      await createHome(newLabel);
      setNewLabel('');
      setMessage('Casa creada. Ya aparece en la lista del portal.');
    } catch (e) {
      console.error(e);
      setError('No se pudo crear la casa: ' + e.message);
    } finally {
      setBusy('');
    }
  }

  async function addDays(home) {
    const d = Number(days[home.id] ?? 1);
    if (!EXTRA_DAYS.includes(d) || busy) return;
    setBusy(home.id);
    setMessage('');
    setError('');
    try {
      const until = await extendHome(home.id, d);
      setMessage(`${home.label || 'Casa'}: +${d} ${d === 1 ? 'día' : 'días'}. Vence ${fmtDate(until)}. Se aplica en cnMaestro en ≤ 5 min.`);
    } catch (e) {
      console.error(e);
      setError('No se pudo sumar días: ' + e.message);
    } finally {
      setBusy('');
    }
  }

  async function cutNow(home) {
    if (busy) return;
    if (!window.confirm(`¿Cortar el acceso de ${home.label || 'esta casa'} ahora? Se cortan todos sus dispositivos.`)) return;
    setBusy(home.id);
    setMessage('');
    setError('');
    try {
      await cutHome(home.id);
      setMessage(`${home.label || 'Casa'}: corte solicitado. Se aplica en cnMaestro en ≤ 5 min.`);
    } catch (e) {
      console.error(e);
      setError('No se pudo cortar: ' + e.message);
    } finally {
      setBusy('');
    }
  }

  async function removeDev(home, dev) {
    if (busy) return;
    if (!window.confirm(`¿Quitar el dispositivo ${dev.mac} de ${home.label || 'esta casa'}? Su acceso se corta en el próximo ciclo (≤ 5 min) y se libera un cupo.`)) return;
    setBusy('del:' + dev.mac);
    setMessage('');
    setError('');
    try {
      await removeDevice(home.id, dev.mac);
      setMessage(`Dispositivo ${dev.mac} quitado de ${home.label || 'la casa'}.`);
    } catch (e) {
      console.error(e);
      setError('No se pudo quitar el dispositivo: ' + e.message);
    } finally {
      setBusy('');
    }
  }

  return (
    <div>
      {error && <div className="note err" style={{ marginTop: 12 }}>{error}</div>}
      {message && <div className="note ok" style={{ marginTop: 12 }}>{message}</div>}

      <form className="card stack" onSubmit={addHome} noValidate>
        <h2>Nueva casa</h2>
        <p className="small muted">
          Cada casa puede tener hasta {MAX_DEVICES} dispositivos. Si cualquiera de ellos paga, toda la casa queda activa hasta
          el vencimiento.
        </p>
        <div className="actions">
          <label className="field grow">
            Nombre de la casa
            <input
              type="text"
              maxLength={30}
              placeholder="Ej.: Casa 6"
              value={newLabel}
              onChange={(e) => setNewLabel(e.target.value)}
            />
          </label>
          <button type="submit" className="btn primary" disabled={busy === 'new' || !newLabel.trim()}>
            {busy === 'new' ? 'Creando…' : 'Crear casa'}
          </button>
        </div>
      </form>

      <p className="small muted" style={{ marginTop: 12 }}>
        Los cambios se envían a cnMaestro en el próximo ciclo automático (cada 5 min). El estado de cnMaestro indica si
        ya se aplicó.
      </p>

      <div className="list">
        {homes.length === 0 && (
          <div className="card center muted">Aún no hay casas. Crea la primera para que aparezca en el portal.</div>
        )}
        {homes.map((h) => {
          const st = statusOf(h);
          const selected = Number(days[h.id] ?? 1);
          const list = devicesOf(h.id);
          const full = list.length >= MAX_DEVICES;
          return (
            <div className="card stack" key={h.id}>
              <div className="row between top-align">
                <div className="grow">
                  <strong>{h.label || 'Casa'}</strong>
                  <div className="small muted">
                    Dispositivos: {list.length}/{MAX_DEVICES}
                    {full ? ' · cupo lleno' : ''}
                  </div>
                </div>
                <span className={'chip ' + (st === 'activa' ? 'ok' : st === 'cortada' ? 'err' : 'warn')}>{st}</span>
              </div>
              <div className="small">
                {h.status === 'active' && h.expiresAt ? `Vence: ${fmtDate(h.expiresAt)}` : h.expiresAt ? `Último vencimiento: ${fmtDate(h.expiresAt)}` : 'Sin vencimiento registrado'}
                {h.planDays ? ` · Plan de ${h.planDays} ${h.planDays === 1 ? 'día' : 'días'}` : ''}
              </div>

              <div className="stack" style={{ gap: 6 }}>
                {list.length === 0 && <div className="small muted">Sin dispositivos registrados.</div>}
                {list.map((d) => {
                  const cn = d.cnStatus === 'authorized' ? 'autorizado' : d.cnStatus === 'blocked' ? 'bloqueado' : 'pendiente';
                  return (
                    <div className="pay" key={d.id}>
                      <div className="grow">
                        <div className="mono small break">{d.mac}</div>
                        <div className="small muted">
                          cnMaestro: {cn}
                          {d.cnSyncedAt ? ` (${fmtDate(d.cnSyncedAt)})` : ''}
                        </div>
                        {d.cnError && <div className="small break" style={{ color: 'var(--danger)' }}>{d.cnError}</div>}
                      </div>
                      <button
                        type="button"
                        className="btn small danger"
                        disabled={busy === 'del:' + d.mac}
                        onClick={() => removeDev(h, d)}
                      >
                        {busy === 'del:' + d.mac ? 'Quitando…' : 'Quitar'}
                      </button>
                    </div>
                  );
                })}
              </div>

              <div className="actions">
                <label className="field">
                  Sumar
                  <select value={selected} onChange={(e) => setDays((s) => ({ ...s, [h.id]: Number(e.target.value) }))}>
                    {EXTRA_DAYS.map((d) => (
                      <option key={d} value={d}>
                        {d} {d === 1 ? 'día' : 'días'}
                      </option>
                    ))}
                  </select>
                </label>
                <button type="button" className="btn primary" disabled={busy === h.id} onClick={() => addDays(h)}>
                  {busy === h.id ? 'Aplicando…' : 'Sumar días'}
                </button>
                <button type="button" className="btn danger" disabled={busy === h.id || h.status === 'cut'} onClick={() => cutNow(h)}>
                  Cortar ahora
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
