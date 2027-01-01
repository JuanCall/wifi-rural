import { useEffect, useState } from 'react';
import { collection, doc, onSnapshot, serverTimestamp, updateDoc } from 'firebase/firestore';
import { db } from '../../firebase.js';
import { extendHouse } from '../../lib/houses.js';
import { PLAN_DAYS, fmtDate, statusOf } from '../../lib/plans.js';

const EXTRA_DAYS = [1, 3, 7, 14, 30];

export default function HousesTab() {
  const [houses, setHouses] = useState([]);
  const [days, setDays] = useState({});
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    return onSnapshot(
      collection(db, 'houses'),
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        list.sort((a, b) => String(a.label || a.mac).localeCompare(String(b.label || b.mac), 'es'));
        setHouses(list);
        setError('');
      },
      (e) => setError('No se pudieron cargar las casas: ' + e.message),
    );
  }, []);

  async function addDays(house) {
    const d = Number(days[house.mac] ?? 1);
    if (!EXTRA_DAYS.includes(d) || busy) return;
    setBusy(house.mac);
    setMessage('');
    setError('');
    try {
      const until = await extendHouse(house.mac, d);
      setMessage(`${house.label || house.mac}: +${d} ${d === 1 ? 'día' : 'días'}. Vence ${fmtDate(until)}. Se aplica en cnMaestro en ≤ 5 min.`);
    } catch (e) {
      console.error(e);
      setError('No se pudo sumar días: ' + e.message);
    } finally {
      setBusy('');
    }
  }

  async function cutNow(house) {
    if (busy) return;
    if (!window.confirm(`¿Cortar el acceso de ${house.label || house.mac} ahora?`)) return;
    setBusy(house.mac);
    setMessage('');
    setError('');
    try {
      await updateDoc(doc(db, 'houses', house.mac), { status: 'cut', updatedAt: serverTimestamp() });
      setMessage(`${house.label || house.mac}: corte solicitado. Se aplica en cnMaestro en ≤ 5 min.`);
    } catch (e) {
      console.error(e);
      setError('No se pudo cortar: ' + e.message);
    } finally {
      setBusy('');
    }
  }

  return (
    <div>
      {error && <div className="note err" style={{ marginTop: 12 }}>{error}</div>}
      {message && <div className="note ok" style={{ marginTop: 12 }}>{message}</div>}
      <p className="small muted" style={{ marginTop: 12 }}>
        Los cambios se envían a cnMaestro en el próximo ciclo automático (cada 5 min). El estado de cnMaestro indica si
        ya se aplicó.
      </p>

      <div className="list">
        {houses.length === 0 && <div className="card center muted">Aún no hay casas. Aprueba una solicitud para crear la primera.</div>}
        {houses.map((h) => {
          const st = statusOf(h);
          const selected = Number(days[h.mac] ?? 1);
          const cn = h.cnStatus === 'authorized' ? 'autorizado' : h.cnStatus === 'blocked' ? 'bloqueado' : 'pendiente';
          return (
            <div className="card stack" key={h.mac}>
              <div className="row between top-align">
                <div className="grow">
                  <strong>{h.label || h.mac}</strong>
                  <div className="mono small break muted">{h.mac}</div>
                </div>
                <span className={'chip ' + (st === 'activa' ? 'ok' : st === 'cortada' ? 'err' : 'warn')}>{st}</span>
              </div>
              <div className="small">
                {h.status === 'active' && h.expiresAt ? `Vence: ${fmtDate(h.expiresAt)}` : h.expiresAt ? `Último vencimiento: ${fmtDate(h.expiresAt)}` : 'Sin vencimiento registrado'}
              </div>
              <div className="small muted">
                Plan de {h.planDays || '—'} {h.planDays === 1 ? 'día' : 'días'} · cnMaestro: {cn}
                {h.cnSyncedAt ? ` (${fmtDate(h.cnSyncedAt)})` : ''}
              </div>
              {h.cnError && <div className="note err small break">Último error de cnMaestro: {h.cnError}</div>}
              <div className="actions">
                <label className="field">
                  Sumar
                  <select value={selected} onChange={(e) => setDays((s) => ({ ...s, [h.mac]: Number(e.target.value) }))}>
                    {EXTRA_DAYS.map((d) => (
                      <option key={d} value={d}>
                        {d} {d === 1 ? 'día' : 'días'}
                      </option>
                    ))}
                  </select>
                </label>
                <button type="button" className="btn primary" disabled={busy === h.mac} onClick={() => addDays(h)}>
                  {busy === h.mac ? 'Aplicando…' : 'Sumar días'}
                </button>
                <button type="button" className="btn danger" disabled={busy === h.mac || h.status === 'cut'} onClick={() => cutNow(h)}>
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
