/**
 * Webhook de avisos para WiFi Rural (solicitudes y gracia de 10 minutos).
 * Se publica como Web App: Ejecutar como "Yo", acceso "Cualquier persona".
 *
 * Script Properties:
 *   FIREBASE_SERVICE_ACCOUNT   JSON completo de la cuenta de servicio (Firebase)
 *   FIREBASE_PROJECT_ID        ID del proyecto Firebase
 *   ADMIN_EMAIL                correo(s) que reciben los avisos, separados por coma
 *   CNMAESTRO_PORTAL_URL       URL base del portal EasyPass Third-Party Integration
 *                              (ejemplo: https://us-e1.api.cloud.cambiumnetworks.com)
 *   CNMAESTRO_SECRET_KEY       Secret Key del portal EasyPass (pestaña Secret Key)
 * Opcionales:
 *   CNMAESTRO_GUEST_USER       usuario si el WLAN usa RADIUS o cuenta local
 *   CNMAESTRO_GUEST_PASS       contraseña del usuario anterior
 *   SITE_URL                   https://tu-proyecto.web.app (enlace de la notificacion)
 *
 * El script solo actua si el documento existe en Firestore (requests/{id} o
 * graceRequests/{MAC}_{YYYY-MM}), asi nadie puede abusar del webhook.
 */

var GRACE_MINUTES = 10;

function doPost(e) {
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var p = PropertiesService.getScriptProperties();
    var pid = p.getProperty('FIREBASE_PROJECT_ID');
    if (!pid) return out_({ ok: false, error: 'missing_project_id' });
    var token = googleToken_(p);
    var origin = 'https://firestore.googleapis.com/v1/projects/' + pid + '/databases/(default)/documents';

    if (body.type === 'request' && body.id) {
      var doc = fsGet_(origin + '/requests/' + encodeURIComponent(String(body.id)), token);
      if (!doc) return out_({ ok: false, error: 'not_found' });
      var d = values_(doc);
      notify_(p, token, pid,
        'Nueva solicitud: ' + d.house + ' (' + d.planDays + ' dias)',
        d.name + ' | ' + d.mac + ' | ' + d.planDays + ' dias | S/ ' + Number(d.amount || 0).toFixed(2) + ' | ' + d.method +
        ' | ' + (d.gaQv ? 'MAC vinculada al portal' : 'SIN firma ga_Qv'));
      return out_({ ok: true });
    }

    if (body.type === 'grace' && body.mac && body.cycle) {
      var url = origin + '/graceRequests/' + encodeURIComponent(String(body.mac) + '_' + String(body.cycle));
      var gdoc = fsGet_(url, token);
      if (!gdoc) return out_({ ok: false, error: 'not_found' });
      var g = values_(gdoc);
      if (g.applied === true) return out_({ ok: true, already: true });
      try {
        cnLogin_(p, g);
        var until = new Date(Date.now() + GRACE_MINUTES * 60000).toISOString();
        fsPatch_(url, token, {
          applied: { booleanValue: true },
          graceUntil: { timestampValue: until },
          graceEnded: { booleanValue: false },
        });
        notify_(p, token, pid, 'Gracia de ' + GRACE_MINUTES + ' min activada', 'MAC ' + g.mac + ' | hasta ' + until);
        return out_({ ok: true });
      } catch (err) {
        var msg = String((err && err.message) || err).slice(0, 300);
        fsPatch_(url, token, { applied: { booleanValue: true }, error: { stringValue: msg } });
        notify_(p, token, pid, 'Gracia fallida', 'MAC ' + g.mac + ' | ' + msg);
        return out_({ ok: false, error: msg });
      }
    }

    return out_({ ok: false, error: 'bad_request' });
  } catch (err) {
    return out_({ ok: false, error: String((err && err.message) || err) });
  }
}

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function values_(doc) {
  var out = {};
  var f = doc.fields || {};
  Object.keys(f).forEach(function (k) {
    var v = f[k];
    if (v.stringValue !== undefined) out[k] = v.stringValue;
    else if (v.integerValue !== undefined) out[k] = Number(v.integerValue);
    else if (v.doubleValue !== undefined) out[k] = Number(v.doubleValue);
    else if (v.booleanValue !== undefined) out[k] = v.booleanValue;
    else if (v.timestampValue !== undefined) out[k] = v.timestampValue;
    else out[k] = null;
  });
  return out;
}

function b64url_(bytes) {
  return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/, '');
}

// OAuth2 access token for Firestore + FCM using the Firebase service account.
function googleToken_(p) {
  var cache = CacheService.getScriptCache();
  var hit = cache.get('g_token');
  if (hit) return hit;
  var sa = JSON.parse(p.getProperty('FIREBASE_SERVICE_ACCOUNT'));
  var now = Math.floor(Date.now() / 1000);
  var header = b64url_(Utilities.newBlob(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).getBytes());
  var claim = b64url_(Utilities.newBlob(JSON.stringify({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  })).getBytes());
  var signature = b64url_(Utilities.computeRsaSha256Signature(header + '.' + claim, sa.private_key));
  var res = UrlFetchApp.fetch('https://oauth2.googleapis.com/token', {
    method: 'post',
    payload: {
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: header + '.' + claim + '.' + signature,
    },
    muteHttpExceptions: true,
  });
  if (res.getResponseCode() !== 200) throw new Error('Google token ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 200));
  var token = JSON.parse(res.getContentText()).access_token;
  cache.put('g_token', token, 3000);
  return token;
}

function fsGet_(url, token) {
  var res = UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return null;
  return JSON.parse(res.getContentText());
}

function fsPatch_(url, token, fields) {
  var mask = Object.keys(fields).map(function (k) {
    return 'updateMask.fieldPaths=' + encodeURIComponent(k);
  }).join('&');
  var res = UrlFetchApp.fetch(url + '?' + mask, {
    method: 'patch',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + token },
    payload: JSON.stringify({ fields: fields }),
    muteHttpExceptions: true,
  });
  if (res.getResponseCode() !== 200) {
    throw new Error('Firestore PATCH ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 200));
  }
}

function cnBase_(p) {
  return (p.getProperty('CNMAESTRO_PORTAL_URL') || '').replace(/\/+$/, '');
}

// POST {portal}/api/v1/easypass/external-portal/login with the ga_* signature captured by the portal.
// Auth: Authorization: Bearer <Secret Key> (EasyPass Third-Party Integration; works on Essentials).
function cnLogin_(p, d) {
  if (!d.gaApMac || !d.gaQv || !d.mac) throw new Error('Faltan datos ga_* del portal');
  var base = cnBase_(p);
  var key = p.getProperty('CNMAESTRO_SECRET_KEY');
  if (!base || !key) throw new Error('Falta CNMAESTRO_PORTAL_URL o CNMAESTRO_SECRET_KEY');
  var body = { ga_ap_mac: d.gaApMac, ga_cmac: d.gaCmac || d.mac, ga_Qv: d.gaQv };
  if (p.getProperty('CNMAESTRO_GUEST_USER')) body.ga_user = p.getProperty('CNMAESTRO_GUEST_USER');
  if (p.getProperty('CNMAESTRO_GUEST_PASS')) body.ga_pass = p.getProperty('CNMAESTRO_GUEST_PASS');
  var res = UrlFetchApp.fetch(base + '/api/v1/easypass/external-portal/login', {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' },
    payload: JSON.stringify(body),
    muteHttpExceptions: true,
  });
  var code = res.getResponseCode();
  var text = res.getContentText();
  if (code !== 200) throw new Error('cnMaestro login HTTP ' + code + ': ' + text.slice(0, 160));
  var parsed = {};
  try { parsed = JSON.parse(text) || {}; } catch (err) { parsed = {}; }
  var status = (parsed.data && typeof parsed.data.status === 'number') ? parsed.data.status : parsed.status;
  if (typeof status === 'number' && status !== 0) throw new Error('cnMaestro login status ' + status);
}

function notify_(p, token, pid, title, text) {
  try {
    var to = p.getProperty('ADMIN_EMAIL');
    if (to) {
      var emails = to.split(',').map(function (s) { return s.trim(); }).filter(Boolean).join(', ');
      if (emails) MailApp.sendEmail({ to: emails, subject: '[WiFi Rural] ' + title, body: text });
    }
  } catch (err) {
    console.error('Mail: ' + err);
  }
  try {
    var res = UrlFetchApp.fetch(
      'https://firestore.googleapis.com/v1/projects/' + pid + '/databases/(default)/documents/fcmTokens?pageSize=20',
      { headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true }
    );
    if (res.getResponseCode() !== 200) return;
    var docs = JSON.parse(res.getContentText()).documents || [];
    var site = p.getProperty('SITE_URL');
    docs.forEach(function (doc) {
      var t = values_(doc).token;
      if (!t) return;
      var message = { token: t, notification: { title: title, body: text }, data: { url: '/admin' } };
      if (site) message.webpush = { fcm_options: { link: site.replace(/\/+$/, '') + '/admin' } };
      UrlFetchApp.fetch('https://fcm.googleapis.com/v1/projects/' + pid + '/messages:send', {
        method: 'post',
        contentType: 'application/json',
        headers: { Authorization: 'Bearer ' + token },
        payload: JSON.stringify({ message: message }),
        muteHttpExceptions: true,
      });
    });
  } catch (err) {
    console.error('FCM: ' + err);
  }
}
