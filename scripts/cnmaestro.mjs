// cnMaestro EasyPass Third-Party Integration API for the external captive portal.
// Guide: https://docs.cloud.cambiumnetworks.com/easyPass/cnMaestro-External-Captive-Portal-Integration-Guide.pdf
// Auth: Authorization: Bearer <secret key> (EasyPass > portal > Secret Key tab)
// Login:  POST {CNMAESTRO_PORTAL_URL}/api/v1/easypass/external-portal/login
// Logout: POST {CNMAESTRO_PORTAL_URL}/api/v1/easypass/external-portal/logout
// Works on cnMaestro Essentials (free). No cnMaestro X or API Clients needed.
// Response: { data: { status: 0 login ok | 8 logout ok | other = error, ... } }.

const BASE = (process.env.CNMAESTRO_PORTAL_URL || '').replace(/\/+$/, '');
const SECRET = process.env.CNMAESTRO_SECRET_KEY || '';

function statusOf(data) {
  const s = data?.data?.status ?? data?.status;
  return typeof s === 'number' ? s : null;
}

async function post(path, payload) {
  if (!BASE || !SECRET) {
    throw new Error('Faltan CNMAESTRO_PORTAL_URL o CNMAESTRO_SECRET_KEY');
  }
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${SECRET}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) throw new Error(`cnMaestro ${path} HTTP ${res.status}: ${text.slice(0, 200)}`);
  if (data && data.success === false) {
    throw new Error(`cnMaestro ${path}: ${data.message || 'request failed'}`);
  }
  return data;
}

// `ga` = { mac, gaCmac, gaApMac, gaQv } captured by the portal from the captive portal URL.
export function hasPortalSignature(ga) {
  return Boolean(ga && ga.gaApMac && ga.gaQv && (ga.gaCmac || ga.mac));
}

export async function authorizeClient(ga) {
  if (!hasPortalSignature(ga)) {
    throw new Error('Sin firma del portal (ga_ap_mac / ga_Qv). El cliente debe reconectarse y abrir el portal.');
  }
  const payload = {
    ga_ap_mac: ga.gaApMac,
    ga_cmac: ga.gaCmac || ga.mac,
    ga_Qv: ga.gaQv,
  };
  if (process.env.CNMAESTRO_GUEST_USER) payload.ga_user = process.env.CNMAESTRO_GUEST_USER;
  if (process.env.CNMAESTRO_GUEST_PASS) payload.ga_pass = process.env.CNMAESTRO_GUEST_PASS;
  const data = await post('/api/v1/easypass/external-portal/login', payload);
  const status = statusOf(data);
  if (status !== null && status !== 0) {
    throw new Error(`cnMaestro login rechazado, status ${status}`);
  }
  return data;
}

export async function revokeClient(ga) {
  if (!hasPortalSignature(ga)) return null;
  const data = await post('/api/v1/easypass/external-portal/logout', {
    ga_ap_mac: ga.gaApMac,
    ga_cmac: ga.gaCmac || ga.mac,
    ga_Qv: ga.gaQv,
  });
  const status = statusOf(data);
  if (status !== null && status !== 8) {
    throw new Error(`cnMaestro logout rechazado, status ${status}`);
  }
  return data;
}
