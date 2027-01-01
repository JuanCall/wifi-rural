// Turn a payment screenshot into a small JPEG data URL so it can be stored
// as a string in Firestore (limit ~450,000 characters, well under 1 MiB).

const MAX_CHARS = 450000;
const MAX_INPUT_BYTES = 20 * 1024 * 1024;

async function loadBitmap(file) {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      // Fall through to the <img> path.
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('No se pudo leer la imagen.'));
      el.src = url;
    });
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function toJpeg(bitmap, maxSide, quality) {
  const w = bitmap.width || bitmap.naturalWidth;
  const h = bitmap.height || bitmap.naturalHeight;
  const scale = Math.min(1, maxSide / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', quality);
}

export async function compressProof(file) {
  if (!file || !String(file.type).startsWith('image/')) {
    throw new Error('Formato no válido. Usa una foto o captura de imagen.');
  }
  if (file.size > MAX_INPUT_BYTES) {
    throw new Error('La imagen es muy grande. Usa una captura de pantalla.');
  }
  let bitmap;
  try {
    bitmap = await loadBitmap(file);
  } catch {
    throw new Error('No se pudo leer la imagen.');
  }
  try {
    let side = 1000;
    let quality = 0.72;
    for (let i = 0; i < 7; i += 1) {
      const dataUrl = toJpeg(bitmap, side, quality);
      if (dataUrl.length <= MAX_CHARS) return dataUrl;
      side = Math.round(side * 0.8);
      if (i >= 3) quality = Math.max(0.5, quality - 0.08);
      if (side < 200) break;
    }
    throw new Error('No se pudo reducir la imagen. Prueba con otra captura.');
  } finally {
    if (bitmap && typeof bitmap.close === 'function') bitmap.close();
  }
}
