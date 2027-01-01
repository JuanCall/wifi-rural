# WiFi Rural · Acceso y cobro (Starlink + Cambium XV2-2T + cnMaestro Cloud)

Sistema para ~5 casas rurales: portal público de solicitud/gracia, panel privado de administración y sincronización automática con cnMaestro Cloud (portal EasyPass Third-Party Integration, gratis en Essentials).

## Reparto de responsabilidades

| Parte | Dónde corre | Qué hace |
| --- | --- | --- |
| Portal `/portal` y panel `/admin` | Firebase Hosting (`*.web.app`) | UI React + Vite, Auth (correo/contraseña), Firestore en tiempo real, PWA + FCM |
| Webhook de avisos | Google Apps Script (`apps-script/Code.gs`, `doPost`) | Correo y notificación push inmediata por solicitud o gracia; activa la gracia de 10 min en cnMaestro |
| Cron de vencimientos y lotes | GitHub Actions (`.github/workflows/check-expirations.yml` → `scripts/cron.mjs`) | Autoriza casas activas, bloquea casas vencidas/cortadas, finaliza gracias, reintenta gracias no procesadas |

Los secretos viven solo en GitHub Secrets y en Script Properties de Apps Script. El frontend nunca habla con cnMaestro.

## Estructura

```
src/pages/Portal.jsx            Portal público (captura parámetros del portal cautivo)
src/pages/Admin.jsx             Login y pestañas del panel
src/pages/admin/*.jsx           Solicitudes, Casas activas, Configuración
src/lib/*.js                    Utilidades (MAC, planes, fechas, extensión de casa, push FCM)
src/firebase.js                 Inicialización de Firebase
public/manifest.json            PWA
public/firebase-messaging-sw.js Service worker de FCM
public/icons/*.png              Iconos 192 y 512
firestore.rules                 Reglas estrictas de Firestore
apps-script/Code.gs             Webhook (correo + push + gracia cnMaestro)
scripts/cron.mjs                Cron (Firebase Admin + cnMaestro)
scripts/cnmaestro.mjs           Cliente de la API de cnMaestro
```

## Modelo de datos (Firestore)

- `config/settings`: `holder`, `yape`, `plin`, `prices { "1","3","14","30" }`, `updatedAt`. Lectura pública, escritura solo admin.
- `admins/{uid}`: lista de administradores. Se crea a mano en la consola; nadie puede escribirla desde la app.
- `houses/{MAC}`: `label`, `status` (`active` | `cut` | `expired`), `planDays`, `expiresAt`, `ga*` (firma del portal), `cnStatus` (`authorized` | `blocked` | null), `cnError`, `cnSyncedAt`. Solo admin.
- `requests/{id}`: solicitud creada por el portal: `mac`, `ga*`, `house`, `name`, `planDays`, `amount`, `method`, `status` (`pending` | `approved` | `rejected`), `createdAt`, `proofId` (opcional). El público solo puede crear con `status: pending`; solo admin lee/actualiza.
- `paymentProofs/{proofId}`: captura del pago en base64 (JPEG, máximo 450,000 caracteres, ~330 KB). El portal la crea antes de la solicitud; solo admin la lee. En el panel, "Ver captura del pago" la carga a demanda.
- `graceRequests/{MAC}_{YYYY-MM}`: gracia de 10 min. El ID incluye el mes (UTC), así que una segunda creación en el mismo mes es rechazada por las reglas. Las reglas exigen que `cycle` sea el mes UTC del servidor (`request.time`), no el del celular. Campos: `mac`, `cycle`, `applied`, `createdAt`, `ga*`; el webhook/cron agrega `graceUntil`, `graceEnded`, `error`.
- `fcmTokens/{token}`: tokens push de los dispositivos admin.

## Flujos

**Solicitud de pago.** El portal comprime la captura (JPEG, lado máximo 1000 px), crea `paymentProofs/{proofId}`, crea `requests/{id}` con `proofId` y llama al webhook → Apps Script envía correo y push al admin. El admin ve la captura con "Ver captura del pago" antes de aprobar. El admin aprueba con los días elegidos (1/3/14/30): se actualiza `houses/{MAC}` (`status: active`, `expiresAt = max(ahora, vencimiento actual) + días`) y la solicitud queda `approved`. El siguiente ciclo del cron (cada 5 min) llama a `POST /api/v1/easypass/external-portal/login` y marca `cnStatus: authorized`.

**Gracia de 10 min.** El portal crea `graceRequests/{MAC}_{mes}` y llama al webhook. Apps Script verifica que el documento exista, llama a `POST /api/v1/easypass/external-portal/login`, marca `applied: true`, `graceUntil = ahora + 10 min` y avisa al admin. Si el webhook falla, el cron activa la gracia tras 90 s. Al cumplirse los 10 min, el cron llama a `POST /api/v1/easypass/external-portal/logout` (salvo que la casa ya esté pagada y activa).

**Corte y vencimiento.** "Cortar ahora" pone `status: cut`. El cron detecta `status != active` o `expiresAt <= ahora`, llama a `logout` y marca `cnStatus: blocked` (y `status: expired` si venció solo).

**Sumar días.** Actualiza `expiresAt` y `status: active`. Si `cnStatus` ya es `authorized`, el cron no vuelve a llamar a cnMaestro; si estaba bloqueada, la reautoriza con la firma `ga*` guardada.

## Límites conocidos y decisiones

- **Firma del portal (`ga_ap_mac`, `ga_cmac`, `ga_Qv`).** La API de login de EasyPass exige la firma que la AP entrega en la URL del portal cautivo. Por eso el portal guarda `ga*` en cada solicitud/gracia/casa. Si el cliente se desconectó o la firma caducó, cnMaestro rechaza el login y la casa queda con `cnError`; el cliente debe reconectarse al Wi-Fi y abrir el portal otra vez. La página `/portal` debe abrirse desde el aviso del Wi-Fi; si se abre a mano, muestra un aviso.
- **Duración de la gracia.** El login de EasyPass no acepta un tiempo de sesión por cliente (el timeout se configura en el WLAN de cnMaestro). Los 10 min se cumplen cortando con `logout` desde el cron, que corre cada 5 min: la gracia efectiva puede durar entre 10 y ~15 min. Para que sea exacta, baja el tiempo de sesión/inactividad del WLAN o usa un cron más frecuente.
- **Latencia del cron.** GitHub Actions no garantiza la hora exacta; en la práctica la aprobación/corte se aplica en 5–15 min. El panel lo indica en cada acción.
- **Precios por defecto.** El enunciado da S/ 40.00 para el plan de 30 días. Los demás planes usan valores iniciales editables en Configuración (1 día S/ 5, 3 días S/ 10, 14 días S/ 25, 30 días S/ 40).
- **Gracia "una vez por ciclo".** El ciclo es el mes calendario UTC, validado por las reglas con la hora del servidor (`request.time`). Cambiar la fecha del celular no permite otra gracia. En Perú el mes UTC cambia a las 7 p. m. del último día del mes; si prefieres otro corte, cambia `currentCycle()` y la regla a la vez.
- **Capturas de pago en Firestore.** Se guardan como texto base64 en `paymentProofs`, sin Firebase Storage. Límite del documento: 450,000 caracteres; si la imagen no cabe, el portal reduce el tamaño antes de enviar. Las reglas solo aceptan JPEG con prefijo `data:image/jpeg;base64,`.
- **Cuota gratuita.** Firestore (Spark): 50k lecturas/día, 20k escrituras/día, 1 GiB. El panel lee como máximo 100 solicitudes y 15 gracias recientes. FCM y Apps Script (correos: 100/día en cuenta Gmail) son gratuitos en este volumen. GitHub Actions es gratuito en repos públicos; en privados consume minutos (un ciclo cada 5 min ≈ 8,640 min/mes, puede superar los 2,000 min gratis: revisa el plan).
- **cnMaestro (costo 0).** No hace falta cnMaestro X. En **Network Services → EasyPass → Add Portal → Third-Party Integration** crea el portal `wifirural`, copia la URL base y genera la **Secret Key**. La API solo permite login y logout y funciona en **cnMaestro Essentials** (gratis). Configura las variables `CNMAESTRO_PORTAL_URL` y `CNMAESTRO_SECRET_KEY` en GitHub Secrets y como Script Properties de Apps Script. Asigna el portal EasyPass al WLAN de la XV2-2T en cnMaestro. La key se muestra una sola vez; si se filtra, revócala y genera otra.
- **Correos de aviso.** `ADMIN_EMAIL` acepta uno o varios correos separados por coma (por ejemplo `juan@ejemplo.com, omar@ejemplo.com`). Las notificaciones push llegan a cada administrador que active los avisos en su dispositivo desde la pestaña Configuración.
- **Autenticación de admin.** El panel lee `config/settings` (público) y valida `admins/{uid}`. Sin esa validación, el usuario entra pero no puede leer ni escribir nada (las reglas lo bloquean).

## Límites de seguridad

- Las reglas de Firestore validan tipo, longitud y valores de cada campo público. Nada público puede leer `requests`, `houses`, `admins` ni `fcmTokens`.
- El webhook solo actúa si el documento existe en Firestore; no acepta MACs arbitrarias.
- `CNMAESTRO_SECRET_KEY`, la cuenta de servicio y las credenciales de invitado nunca llegan al navegador.
