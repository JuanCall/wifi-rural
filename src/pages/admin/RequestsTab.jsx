import { useEffect, useState } from 'react';
import { collection, doc, getDoc, limit, onSnapshot, orderBy, query, updateDoc } from 'firebase/firestore';
import { auth, db } from '../../firebase.js';
import { extendHouse } from '../../lib/houses.js';
import { DEFAULT_PRICES, GRACE_MINUTES, PLAN_DAYS, fmtDate, money } from '../../lib/plans.js';
import { serverTimestamp } from 'firebase/firestore';

export default function RequestsTab({ config, onPendingCount }) {
  const [requests, setRequests] = useState([]);
  const [graces, setGraces] = useState([]);
  const [filter, setFilter] = useState('pending');
  const [days, setDays] = useState({});
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState(null);
  const [error, setError] = useState('');
  const [proofView, setProofView] = useState({ open: false, reqId: '', url: '', loading: false, error: '' });

  const prices = { ...DEFAULT_PRICES, ...(config?.prices || {}) };

  useEffect(() => {
    const q = query(collection(db, 'requests'), orderBy('createdAt', 'desc'), limit(100));
    return onSnapshot(
      q,
      (snap) => {
        setRequests(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
        setError('');
      },
      (e) => setError('No se pudieron cargar las solicitudes: ' + e.message),
    );
  }, []);

  useEffect(() => {
    const q = query(collection(db, 'graceRequests'), orderBy('createdAt', 'desc'), limit(15));
    return onSnapshot(q, (snap) => setGraces(snap.docs.map((d) => ({ id: d.id, ...d.data() }))), () => {});
  }, []);

  const pending = requests.filter((r) => r.status === 'pending');
  useEffect(() => {
    onPendingCount(pending.length);
  }, [pending.length, onPendingCount]);

  const shown = filter === 'pending' ? pending : requests;

  async function approve(req) {
    const chosen = Number(days[req.id] ?? req.planDays);
    if (!PLAN_DAYS.includes(chosen) || busy) return;
    setBusy(req.id);
    setMessage(null);
    setError('');
    try {
      const until = await extendHouse(req.mac, chosen, {
        label: req.house,
        gaCmac: req.gaCmac,
        gaApMac: req.gaApMac,
        gaQv: req.gaQv,
        gaSsid: req.gaSsid,
        gaSrvr: req.gaSrvr,
        gaNasId: req.gaNasId,
      });
      await updateDoc(doc(db, 'requests', req.id), {
        status: 'approved',
        planDays: chosen,
        amount: Number(prices[String(chosen)] ?? req.amount),
        expiresAt: until,
        approvedAt: serverTimestamp(),
        approvedBy: auth.currentUser ? auth.currentUser.uid : '',
      });
      setMessage(`Solicitud de ${req.house} aprobada (${chosen} días). El acceso se activa en el próximo ciclo de cnMaestro (≤ 5 min).`);
    } catch (e) {
      console.error(e);
      setError('No se pudo aprobar: ' + e.message);
    } finally {
      setBusy('');
    }
  }

  async function openProof(req) {
    if (!req.proofId) {
      setProofView({ open: true, reqId: req.id, url: '', loading: false, error: 'Esta solicitud no tiene captura adjunta.' });
      return;
    }
    setProofView({ open: true, reqId: req.id, url: '', loading: true, error: '' });
    try {
      const snap = await getDoc(doc(db, 'paymentProofs', req.proofId));
      if (!snap.exists()) {
        setProofView({ open: true, reqId: req.id, url: '', loading: false, error: 'No se encontró la captura. Pudo haberse eliminado.' });
        return;
      }
      setProofView({ open: true, reqId: req.id, url: snap.data().proof || '', loading: false, error: '' });
    } catch (e) {
      setProofView({ open: true, reqId: req.id, url: '', loading: false, error: 'No se pudo cargar la captura: ' + e.message });
    }
  }

  function closeProof() {
    setProofView({ open: false, reqId: '', url: '', loading: false, error: '' });
  }

  async function reject(req) {
    if (busy) return;
    if (!window.confirm(`¿Rechazar la solicitud de ${req.house} (${req.mac})?`)) return;
    setBusy(req.id);
    setMessage(null);
    setError('');
    try {
      await updateDoc(doc(db, 'requests', req.id), { status: 'rejected', rejectedAt: serverTimestamp() });
      setMessage(`Solicitud de ${req.house} rechazada.`);
    } catch (e) {
      console.error(e);
      setError('No se pudo rechazar: ' + e.message);
    } finally {
      setBusy('');
    }
  }

  return (
    <div>
      {error && <div className="note err" style={{ marginTop: 12 }}>{error}</div>}
      {message && <div className="note ok" style={{ marginTop: 12 }}>{message}</div>}

      <div className="row wrap between" style={{ marginTop: 12 }}>
        <div className="seg two" style={{ maxWidth: 340, flex: '1 1 220px' }} role="group" aria-label="Filtro">
          <button type="button" className={filter === 'pending' ? 'on' : ''} onClick={() => setFilter('pending')}>
            Pendientes ({pending.length})
          </button>
          <button type="button" className={filter === 'all' ? 'on' : ''} onClick={() => setFilter('all')}>
            Todas
          </button>
        </div>
        {config === null && <span className="small muted">Configuración sin guardar: se usan precios por defecto.</span>}
      </div>

      <div className="list">
        {shown.length === 0 && (
          <div className="card center muted">
            {filter === 'pending' ? 'No hay solicitudes pendientes.' : 'Todavía no hay solicitudes.'}
          </div>
        )}
        {shown.map((r) => {
          const selected = Number(days[r.id] ?? r.planDays);
          const active = r.status === 'pending';
          return (
            <div className="card stack" key={r.id}>
              <div className="row between top-align">
                <div className="grow">
                  <strong>{r.house}</strong>
                  <div className="small muted">{r.name}</div>
                </div>
                <span className={'chip ' + (r.status === 'pending' ? 'warn' : r.status === 'approved' ? 'ok' : 'err')}>
                  {r.status === 'pending' ? 'Pendiente' : r.status === 'approved' ? 'Aprobada' : 'Rechazada'}
                </span>
              </div>
              <div className="small break">
                <span className="mono">{r.mac}</span> · Plan {r.planDays} {r.planDays === 1 ? 'día' : 'días'} · {money(r.amount)} ·{' '}
                {r.method === 'yape' ? 'Yape' : 'Plin'}
              </div>
              <div className="small muted">{fmtDate(r.createdAt)}</div>
              <div>
                {r.proofId ? (
                  <button
                    type="button"
                    className="btn small"
                    disabled={proofView.loading && proofView.reqId === r.id}
                    onClick={() => openProof(r)}
                  >
                    {proofView.loading && proofView.reqId === r.id ? 'Cargando captura…' : 'Ver captura del pago'}
                  </button>
                ) : (
                  <span className="small muted">Sin captura adjunta.</span>
                )}
              </div>
              {!r.gaQv && <div className="note warn small">Sin firma del portal (ga_Qv). La activación puede fallar hasta que el cliente reconecte y abra el portal.</div>}
              {active ? (
                <div className="actions">
                  <label className="field">
                    Días a aprobar
                    <select value={selected} onChange={(e) => setDays((d) => ({ ...d, [r.id]: Number(e.target.value) }))}>
                      {PLAN_DAYS.map((d) => (
                        <option key={d} value={d}>
                          {d} {d === 1 ? 'día' : 'días'} · {money(prices[String(d)])}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button type="button" className="btn primary" disabled={busy === r.id} onClick={() => approve(r)}>
                    {busy === r.id ? 'Aprobando…' : 'Aprobar'}
                  </button>
                  <button type="button" className="btn danger" disabled={busy === r.id} onClick={() => reject(r)}>
                    Rechazar
                  </button>
                </div>
              ) : (
                <div className="small muted">
                  {r.status === 'approved'
                    ? `Aprobada ${fmtDate(r.approvedAt)} · vence ${fmtDate(r.expiresAt)}`
                    : `Rechazada ${fmtDate(r.rejectedAt)}`}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <h2 style={{ marginTop: 22 }}>Gracia reciente</h2>
      <p className="small muted">Activaciones de {GRACE_MINUTES} minutos (una por mes y por dispositivo).</p>
      <div className="list">
        {graces.length === 0 && <div className="card center muted">Sin usos de gracia.</div>}
        {graces.map((g) => {
          const state = !g.applied ? 'Pendiente' : g.error ? 'Error' : g.graceEnded ? 'Finalizada' : 'Activa';
          const cls = state === 'Activa' ? 'ok' : state === 'Error' ? 'err' : 'warn';
          return (
            <div className="card" key={g.id}>
              <div className="row between">
                <span className="mono small break">{g.mac}</span>
                <span className={'chip ' + cls}>{state}</span>
              </div>
              <div className="small muted">
                Ciclo {g.cycle} · {fmtDate(g.createdAt)}
                {g.graceUntil ? ` · hasta ${fmtDate(g.graceUntil)}` : ''}
              </div>
              {g.error && <div className="small break" style={{ color: 'var(--danger)' }}>{g.error}</div>}
            </div>
          );
        })}
      </div>

      {proofView.open && (
        <div className="modal" role="dialog" aria-modal="true" aria-label="Captura del pago" onClick={closeProof}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <div className="row between">
              <strong>Captura del pago</strong>
              <button type="button" className="btn small" onClick={closeProof}>
                Cerrar
              </button>
            </div>
            {proofView.loading && <div className="muted small">Cargando captura…</div>}
            {proofView.error && <div className="note err">{proofView.error}</div>}
            {proofView.url && <img className="proof-full" src={proofView.url} alt="Captura del pago" />}
          </div>
        </div>
      )}
    </div>
  );
}
