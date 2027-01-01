import { useEffect, useState } from 'react';
import { doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { db } from '../../firebase.js';
import { DEFAULT_PRICES, PLAN_DAYS, money } from '../../lib/plans.js';
import { enablePush, pushStatus } from '../../lib/push.js';

function formFrom(config) {
  const prices = { ...DEFAULT_PRICES, ...(config?.prices || {}) };
  return {
    holder: config?.holder || '',
    yape: config?.yape || '',
    plin: config?.plin || '',
    prices: Object.fromEntries(PLAN_DAYS.map((d) => [String(d), String(prices[String(d)] ?? '')])),
  };
}

export default function SettingsTab({ config }) {
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [push, setPush] = useState({ state: 'idle', text: '' });

  useEffect(() => {
    if (form === null) setForm(formFrom(config));
  }, [config, form]);

  // If permission was already given, refresh the token silently on load so the
  // panel does not ask to activate notifications again.
  useEffect(() => {
    let alive = true;
    (async () => {
      const status = await pushStatus();
      if (!alive) return;
      if (status === 'denied') {
        setPush({ state: 'error', text: 'Los avisos están bloqueados para este sitio. Actívalos en los ajustes del navegador o del celular.' });
        return;
      }
      if (status !== 'granted') return;
      setPush({ state: 'done', text: 'Avisos activados en este dispositivo.' });
      try {
        await enablePush();
      } catch (e) {
        if (alive) setPush({ state: 'error', text: e.message || 'No se pudieron verificar los avisos.' });
      }
    })();
    return () => { alive = false; };
  }, []);

  if (form === null) return null;

  function setField(key, value) {
    setForm((f) => ({ ...f, [key]: value }));
    setMessage('');
    setError('');
  }

  const pricesValid = PLAN_DAYS.every((d) => {
    const n = Number(form.prices[String(d)]);
    return Number.isFinite(n) && n > 0 && n <= 500;
  });
  const valid = form.holder.trim().length > 0 && form.yape.trim().length > 0 && form.plin.trim().length > 0 && pricesValid;

  async function save(ev) {
    ev.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setMessage('');
    setError('');
    const prices = Object.fromEntries(PLAN_DAYS.map((d) => [d, Number(form.prices[String(d)])]));
    const data = {
      holder: form.holder.trim().slice(0, 60),
      yape: form.yape.trim().slice(0, 30),
      plin: form.plin.trim().slice(0, 30),
      prices,
      updatedAt: serverTimestamp(),
    };
    try {
      await setDoc(doc(db, 'config', 'settings'), data, { merge: true });
      setForm(formFrom(data));
      setMessage('Configuración guardada. El portal público ya usa estos datos.');
    } catch (e) {
      console.error(e);
      setError('No se pudo guardar: ' + e.message);
    } finally {
      setBusy(false);
    }
  }

  async function activatePush() {
    setPush({ state: 'sending', text: '' });
    try {
      await enablePush();
      setPush({ state: 'done', text: 'Avisos activados en este dispositivo.' });
    } catch (e) {
      setPush({ state: 'error', text: e.message || 'No se pudieron activar los avisos.' });
    }
  }

  return (
    <div>
      <form className="card stack" onSubmit={save} noValidate style={{ marginTop: 12 }}>
        <h2>Datos de pago y precios</h2>
        <label className="field">
          Titular de Yape / Plin
          <input type="text" maxLength={60} value={form.holder} onChange={(e) => setField('holder', e.target.value)} placeholder="Nombre y apellido" />
        </label>
        <label className="field">
          Número Yape
          <input type="text" inputMode="tel" maxLength={30} value={form.yape} onChange={(e) => setField('yape', e.target.value)} placeholder="999 999 999" />
        </label>
        <label className="field">
          Número Plin
          <input type="text" inputMode="tel" maxLength={30} value={form.plin} onChange={(e) => setField('plin', e.target.value)} placeholder="999 999 999" />
        </label>

        <div className="stack" style={{ gap: 6 }}>
          <span className="field-label">Precio por plan (S/)</span>
          <div className="seg" style={{ gridTemplateColumns: 'repeat(2, 1fr)' }}>
            {PLAN_DAYS.map((d) => (
              <label className="field" key={d}>
                {d} {d === 1 ? 'día' : 'días'}
                <input
                  type="number"
                  inputMode="decimal"
                  min="0.5"
                  max="500"
                  step="0.5"
                  value={form.prices[String(d)]}
                  onChange={(e) => setForm((f) => ({ ...f, prices: { ...f.prices, [String(d)]: e.target.value } }))}
                />
              </label>
            ))}
          </div>
          {!pricesValid && <span className="small" style={{ color: 'var(--danger)' }}>Cada precio debe ser mayor a 0 y hasta 500.</span>}
        </div>

        {error && <div className="note err">{error}</div>}
        {message && <div className="note ok">{message}</div>}

        <button type="submit" className="btn primary" disabled={!valid || busy}>
          {busy ? 'Guardando…' : 'Guardar configuración'}
        </button>
        <p className="small muted">Referencia actual: 1 día {money(form.prices['1'])}, 3 días {money(form.prices['3'])}, 14 días {money(form.prices['14'])}, 30 días {money(form.prices['30'])}.</p>
      </form>

      <div className="card stack">
        <h2>Avisos en este dispositivo</h2>
        <p className="small muted">
          Recibe una notificación cuando llegue una solicitud o se active una gracia. En iPhone, agrega este panel a la
          pantalla de inicio primero.
        </p>
        <button type="button" className="btn" disabled={push.state === 'sending' || push.state === 'done'} onClick={activatePush}>
          {push.state === 'sending' ? 'Activando…' : push.state === 'done' ? 'Avisos activados' : 'Activar avisos en este dispositivo'}
        </button>
        {push.text && <div className={'note ' + (push.state === 'error' ? 'err' : 'ok')}>{push.text}</div>}
      </div>
    </div>
  );
}
