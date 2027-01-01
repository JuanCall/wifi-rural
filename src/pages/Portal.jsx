import { useEffect, useState } from 'react';
import { addDoc, collection, doc, onSnapshot, serverTimestamp, setDoc } from 'firebase/firestore';
import { db } from '../firebase.js';
import { DEFAULT_PRICES, GRACE_MINUTES, PLAN_DAYS, currentCycle, isMac, money, normalizeMac } from '../lib/plans.js';
import { compressProof } from '../lib/image.js';

const WEBHOOK = import.meta.env.VITE_APPS_SCRIPT_URL || '';

// cnMaestro/AP captive portal parameters. ga_* is the signature cnMaestro
// needs later to authorize the client through /api/v2/ext-portals/login.
function readParams() {
  const p = new URLSearchParams(window.location.search);
  const pick = (...keys) => {
    for (const k of keys) {
      const v = p.get(k);
      if (v && v.trim()) return v.trim();
    }
    return '';
  };
  const macRaw = pick('ga_cmac', 'client_mac', 'mac', 'callingstationid', 'macaddress', 'sta_mac');
  return {
    mac: normalizeMac(macRaw),
    gaCmac: pick('ga_cmac'),
    gaApMac: pick('ga_ap_mac', 'ap_mac'),
    gaQv: pick('ga_Qv', 'ga_qv'),
    gaSsid: pick('ga_ssid', 'ssid').slice(0, 32),
    gaSrvr: pick('ga_srvr', 'ga_srv').slice(0, 60),
    gaNasId: pick('ga_nas_id').slice(0, 40),
  };
}

// Fire-and-forget call to the Apps Script webhook. text/plain avoids a CORS
// preflight.
async function notify(payload) {
  if (!WEBHOOK) return { ok: false, error: 'missing_webhook' };
  try {
    const res = await fetch(WEBHOOK, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) return { ok: false, error: 'http_' + res.status };
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (data && data.ok === false) return { ok: false, error: data.error || 'error' };
    return { ok: true };
  } catch {
    return { ok: false, error: 'network' };
  }
}

function portalFields(link, mac) {
  return {
    mac,
    gaCmac: link.gaCmac.slice(0, 20),
    gaApMac: link.gaApMac.slice(0, 20),
    gaQv: link.gaQv.slice(0, 400),
    gaSsid: link.gaSsid,
    gaSrvr: link.gaSrvr.slice(0, 60),
    gaNasId: link.gaNasId.slice(0, 40),
  };
}

function CopyNumber({ label, number }) {
  const [copied, setCopied] = useState(false);
  if (!number) return null;
  async function copy() {
    try {
      await navigator.clipboard.writeText(number);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }
  return (
    <div className="pay">
      <div className="grow">
        <div className="small muted">{label}</div>
        <div className="pay-num break">{number}</div>
      </div>
      <button type="button" className="btn small" onClick={copy}>
        {copied ? 'Copiado' : 'Copiar número'}
      </button>
    </div>
  );
}

export default function Portal() {
  const [link] = useState(readParams);
  const [manualMac, setManualMac] = useState('');
  const mac = link.mac || normalizeMac(manualMac);

  const [config, setConfig] = useState(null);
  const [configLoaded, setConfigLoaded] = useState(false);

  const [homes, setHomes] = useState([]);
  const [homesLoaded, setHomesLoaded] = useState(false);
  const [homeId, setHomeId] = useState('');
  const [name, setName] = useState('');
  const [planDays, setPlanDays] = useState(30);
  const [method, setMethod] = useState('yape');
  const [touched, setTouched] = useState(false);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');

  const [grace, setGrace] = useState('idle');

  const [proof, setProof] = useState('');
  const [proofBusy, setProofBusy] = useState(false);
  const [proofError, setProofError] = useState('');
  const [proofKey, setProofKey] = useState(0);

  useEffect(() => {
    return onSnapshot(
      collection(db, 'homes'),
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, label: String(d.data().label || 'Casa') }));
        list.sort((a, b) => a.label.localeCompare(b.label, 'es'));
        setHomes(list);
        setHomesLoaded(true);
      },
      () => setHomesLoaded(true),
    );
  }, []);

  useEffect(() => {
    return onSnapshot(
      doc(db, 'config', 'settings'),
      (snap) => {
        setConfig(snap.exists() ? snap.data() : null);
        setConfigLoaded(true);
      },
      () => setConfigLoaded(true),
    );
  }, []);

  const prices = { ...DEFAULT_PRICES, ...(config?.prices || {}) };
  const amount = Number(prices[String(planDays)] ?? 0);
  const home = homes.find((h) => h.id === homeId) || null;
  const homeLabel = home ? home.label : '';
  const houseOk = Boolean(home);
  const nameOk = name.trim().length > 0;
  const macOk = isMac(mac);
  const formOk = houseOk && nameOk && macOk && amount > 0 && Boolean(proof);
  const linked = Boolean(link.gaApMac && link.gaQv);

  async function onProofChange(ev) {
    const file = ev.target.files && ev.target.files[0];
    if (!file) return;
    setProofBusy(true);
    setProofError('');
    try {
      const dataUrl = await compressProof(file);
      setProof(dataUrl);
    } catch (e) {
      setProof('');
      setProofError(e?.message || 'No se pudo procesar la imagen.');
    } finally {
      setProofBusy(false);
    }
  }

  function clearProof() {
    setProof('');
    setProofError('');
    setProofKey((k) => k + 1);
  }

  async function submit(ev) {
    ev.preventDefault();
    setTouched(true);
    if (!formOk || sending) return;
    setSending(true);
    setError('');
    try {
      const proofId = doc(collection(db, 'paymentProofs')).id;
      await setDoc(doc(db, 'paymentProofs', proofId), {
        proof,
        mac,
        createdAt: serverTimestamp(),
      });
      const ref = await addDoc(collection(db, 'requests'), {
        ...portalFields(link, mac),
        proofId,
        homeId,
        house: homeLabel.slice(0, 30),
        name: name.trim().slice(0, 60),
        planDays,
        amount,
        method,
        status: 'pending',
        createdAt: serverTimestamp(),
      });
      notify({ type: 'request', id: ref.id });
      setSent(true);
    } catch (e) {
      console.error(e);
      setError('No se pudo enviar la solicitud. Revisa tu conexión e intenta de nuevo.');
    } finally {
      setSending(false);
    }
  }

  async function requestGrace() {
    if (!macOk || !linked || !houseOk || grace === 'sending' || grace === 'done') return;
    setGrace('sending');
    const cycle = currentCycle();
    try {
      await setDoc(doc(db, 'graceRequests', `${mac}_${cycle}`), {
        ...portalFields(link, mac),
        homeId,
        cycle,
        applied: false,
        createdAt: serverTimestamp(),
      });
    } catch (e) {
      // The rules only allow create: an existing doc means grace was used.
      setGrace(e?.code === 'permission-denied' || e?.code === 'already-exists' ? 'used' : 'error');
      return;
    }
    const res = await notify({ type: 'grace', mac, cycle });
    if (res.ok) setGrace('done');
    else if (res.error === 'full') setGrace('full');
    else setGrace('fallback');
  }

  function resetForm() {
    setSent(false);
    setTouched(false);
    setName('');
    setError('');
    setProof('');
    setProofError('');
    setProofKey((k) => k + 1);
  }

  if (!configLoaded) {
    return (
      <div className="wrap">
        <div className="card center muted">Cargando…</div>
      </div>
    );
  }

  return (
    <div className="wrap">
      <div className="stack">
        <div>
          <h1>Internet Wi-Fi rural</h1>
          <p className="small muted">Solicita la activación de tu servicio o usa la gracia para pagar.</p>
        </div>

        {!config ? (
          <div className="note warn">El portal aún no está configurado. Avisa al administrador.</div>
        ) : (
          <>
            <div className="card stack">
              <div className="row between top-align">
                <div className="grow">
                  <h2>Pago por Yape o Plin</h2>
                  <p className="small muted" style={{ marginTop: 4 }}>
                    Titular: <strong className="ink">{config.holder || '—'}</strong>
                  </p>
                </div>
                <div className="price-hero">
                  <span className="small muted">Plan 30 días</span>
                  <strong>{money(prices['30'])}</strong>
                </div>
              </div>
              <CopyNumber label="Yape" number={config.yape} />
              <CopyNumber label="Plin" number={config.plin} />
              <p className="small muted">Paga el monto del plan y luego envía tu solicitud con tus datos.</p>
            </div>

            {sent ? (
              <div className="card stack">
                <div className="note ok">
                  Solicitud enviada para <strong>{homeLabel}</strong>. El administrador revisará tu captura y activará tu
                  acceso.
                </div>
                <button type="button" className="btn block" onClick={resetForm}>
                  Enviar otra solicitud
                </button>
              </div>
            ) : (
              <>
                <form className="card stack" onSubmit={submit} noValidate>
                  <h2>Tus datos</h2>

                  {!macOk && (
                    <label className="field">
                      MAC de tu dispositivo
                      <input
                        type="text"
                        inputMode="text"
                        autoCapitalize="characters"
                        placeholder="AA:BB:CC:DD:EE:FF"
                        value={manualMac}
                        onChange={(e) => setManualMac(e.target.value)}
                        aria-invalid={touched && !macOk}
                      />
                      <span className="hint">No se recibió la MAC desde el Wi-Fi. Escríbela o abre esta página desde el aviso de inicio de sesión.</span>
                    </label>
                  )}
                  {macOk && (
                    <p className="small muted">
                      Dispositivo: <span className="mono">{mac}</span>
                    </p>
                  )}

                  {macOk && !linked && (
                    <div className="note warn">
                      Esta página no se abrió desde el aviso del Wi-Fi. Para activar tu acceso, reconéctate a la red y
                      abre el portal desde el aviso de inicio de sesión.
                    </div>
                  )}

                  <label className="field">
                    Casa
                    <select
                      value={homeId}
                      onChange={(e) => setHomeId(e.target.value)}
                      aria-invalid={touched && !houseOk}
                    >
                      <option value="">Elige tu casa</option>
                      {homes.map((h) => (
                        <option key={h.id} value={h.id}>
                          {h.label}
                        </option>
                      ))}
                    </select>
                    {homesLoaded && homes.length === 0 && (
                      <span className="hint">Aún no hay casas registradas. Avisa al administrador.</span>
                    )}
                    {touched && !houseOk && homes.length > 0 && (
                      <span className="hint" style={{ color: 'var(--danger)' }}>Elige tu casa.</span>
                    )}
                  </label>

                  <label className="field">
                    Nombre
                    <input
                      type="text"
                      autoComplete="name"
                      maxLength={60}
                      placeholder="Nombre de quien paga"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      aria-invalid={touched && !nameOk}
                    />
                    {touched && !nameOk && <span className="hint" style={{ color: 'var(--danger)' }}>Escribe tu nombre.</span>}
                  </label>

                  <div className="field stack" style={{ gap: 6 }}>
                    <span className="field-label">Plan</span>
                    <div className="seg" role="group" aria-label="Plan">
                      {PLAN_DAYS.map((d) => (
                        <button
                          key={d}
                          type="button"
                          className={planDays === d ? 'on' : ''}
                          aria-pressed={planDays === d}
                          onClick={() => setPlanDays(d)}
                        >
                          {d} {d === 1 ? 'día' : 'días'}
                          <span>{money(prices[String(d)])}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="field stack" style={{ gap: 6 }}>
                    <span className="field-label">Pagaste con</span>
                    <div className="seg two" role="group" aria-label="Medio de pago">
                      <button type="button" className={method === 'yape' ? 'on' : ''} aria-pressed={method === 'yape'} onClick={() => setMethod('yape')}>
                        Yape
                      </button>
                      <button type="button" className={method === 'plin' ? 'on' : ''} aria-pressed={method === 'plin'} onClick={() => setMethod('plin')}>
                        Plin
                      </button>
                    </div>
                  </div>

                  <div className="field stack" style={{ gap: 6 }}>
                    <label className="field" htmlFor="proof-file">
                      Captura del pago
                      <input
                        key={proofKey}
                        id="proof-file"
                        type="file"
                        accept="image/*"
                        onChange={onProofChange}
                        aria-invalid={touched && !proof}
                      />
                      <span className="hint">Sube una foto o captura de tu Yape o Plin. Solo la ven los administradores.</span>
                    </label>
                    {proofBusy && <span className="small muted">Procesando imagen…</span>}
                    {proofError && <span className="small" style={{ color: 'var(--danger)' }}>{proofError}</span>}
                    {touched && !proof && !proofBusy && (
                      <span className="small" style={{ color: 'var(--danger)' }}>Adjunta la captura de tu pago.</span>
                    )}
                    {proof && (
                      <div className="stack" style={{ gap: 6 }}>
                        <img className="proof-preview" src={proof} alt="Vista previa de la captura" />
                        <button type="button" className="btn small" onClick={clearProof}>
                          Quitar captura
                        </button>
                      </div>
                    )}
                  </div>

                  {error && <div className="note err">{error}</div>}

                  <button type="submit" className="btn primary block cta-sticky" disabled={sending || proofBusy}>
                    {sending ? 'Enviando…' : `Ya pagué: enviar solicitud (${money(amount)})`}
                  </button>
                  {touched && !macOk && <p className="small" style={{ color: 'var(--danger)' }}>Falta una MAC válida (AA:BB:CC:DD:EE:FF).</p>}
                  {touched && !proof && !proofBusy && proofError === '' && (
                    <p className="small" style={{ color: 'var(--danger)' }}>Falta la captura del pago.</p>
                  )}
                </form>

                <div className="card stack">
                  <h2>¿Aún no pagaste?</h2>
                  <p className="small muted">
                    Activa {GRACE_MINUTES} minutos de internet para pagar. Se puede usar una vez por mes.
                  </p>
                  <button
                    type="button"
                    className="btn block"
                    disabled={!macOk || !linked || !houseOk || grace === 'sending' || grace === 'done'}
                    onClick={requestGrace}
                  >
                    {grace === 'sending' ? 'Activando…' : `Activar ${GRACE_MINUTES} min de gracia para pagar`}
                  </button>
                  {grace === 'done' && (
                    <div className="note ok">
                      Gracia activada por {GRACE_MINUTES} minutos. Conéctate al Wi-Fi, paga y envía tu solicitud.
                    </div>
                  )}
                  {grace === 'fallback' && (
                    <div className="note info">
                      Aviso recibido. La gracia se activa en menos de 2 minutos; vuelve a conectarte al Wi-Fi.
                    </div>
                  )}
                  {grace === 'used' && (
                    <div className="note warn">Ya usaste tu gracia este mes. Envía tu solicitud y paga para reactivar el servicio.</div>
                  )}
                  {grace === 'error' && <div className="note err">No se pudo activar la gracia. Intenta de nuevo.</div>}
                  {grace === 'full' && (
                    <div className="note warn">
                      Tu casa ya tiene 5 dispositivos registrados. Pide al administrador que libere un dispositivo para activar la gracia.
                    </div>
                  )}
                  {!linked && macOk && (
                    <p className="small muted">La gracia necesita que abras esta página desde el aviso del Wi-Fi.</p>
                  )}
                  {linked && macOk && !houseOk && (
                    <p className="small muted">Elige tu casa arriba para activar la gracia.</p>
                  )}
                </div>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
