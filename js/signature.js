// Podpisové pole pro Apple Pencil i prst – tloušťka čáry podle přítlaku
export function signaturePad(canvas, { color = '#1F2A55', onChange } = {}) {
  const ctx = canvas.getContext('2d');
  let strokes = [];
  let current = null;

  function resize() {
    const r = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(r.width * dpr);
    canvas.height = Math.round(r.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    redraw();
  }

  const widthFor = (p) => 1.2 + (p.pressure || 0.5) * 3.2;

  function drawSegment(a, b) {
    ctx.strokeStyle = color;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = (widthFor(a) + widthFor(b)) / 2;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }

  function redraw() {
    const r = canvas.getBoundingClientRect();
    ctx.clearRect(0, 0, r.width, r.height);
    for (const s of strokes) for (let i = 1; i < s.length; i++) drawSegment(s[i - 1], s[i]);
  }

  const point = (e) => {
    const r = canvas.getBoundingClientRect();
    // prst nemá přítlak (0 nebo 0.5) – použít střední hodnotu
    const pressure = e.pointerType === 'pen' ? Math.max(0.1, e.pressure) : 0.5;
    return { x: e.clientX - r.left, y: e.clientY - r.top, pressure };
  };

  canvas.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    current = [point(e)];
    strokes.push(current);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!current) return;
    e.preventDefault();
    const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const ev of events) {
      const p = point(ev);
      drawSegment(current[current.length - 1], p);
      current.push(p);
    }
  });
  const end = () => { if (current) { current = null; onChange?.(); } };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.style.touchAction = 'none';

  resize();
  window.addEventListener('resize', resize);

  return {
    clear() { strokes = []; redraw(); onChange?.(); },
    isEmpty: () => !strokes.some((s) => s.length > 1),
    // PNG s průhledným pozadím, oříznuté na podpis
    toDataURL() {
      if (!strokes.length) return null;
      const pts = strokes.flat();
      const pad = 8;
      const minX = Math.min(...pts.map((p) => p.x)) - pad, maxX = Math.max(...pts.map((p) => p.x)) + pad;
      const minY = Math.min(...pts.map((p) => p.y)) - pad, maxY = Math.max(...pts.map((p) => p.y)) + pad;
      const scale = 3;
      const out = document.createElement('canvas');
      out.width = Math.max(1, Math.round((maxX - minX) * scale));
      out.height = Math.max(1, Math.round((maxY - minY) * scale));
      const o = out.getContext('2d');
      o.setTransform(scale, 0, 0, scale, -minX * scale, -minY * scale);
      o.strokeStyle = color; o.lineCap = 'round'; o.lineJoin = 'round';
      for (const s of strokes) for (let i = 1; i < s.length; i++) {
        o.lineWidth = (widthFor(s[i - 1]) + widthFor(s[i])) / 2;
        o.beginPath(); o.moveTo(s[i - 1].x, s[i - 1].y); o.lineTo(s[i].x, s[i].y); o.stroke();
      }
      return out.toDataURL('image/png');
    },
  };
}

// Fotka razítka → průhledné pozadí, oříznutí, modrá barva zachována
export async function stampFromPhoto(file) {
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file); });
  const maxW = 900;
  const scale = Math.min(1, maxW / img.width);
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
  const x = c.getContext('2d');
  x.drawImage(img, 0, 0, c.width, c.height);
  const data = x.getImageData(0, 0, c.width, c.height);
  const d = data.data;
  let minX = c.width, minY = c.height, maxX = 0, maxY = 0;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    const light = (r + g + b) / 3;
    const sat = Math.max(r, g, b) - Math.min(r, g, b);
    // světlé a nebarevné = papír → průhledné
    const alpha = light > 200 && sat < 40 ? 0 : Math.min(255, Math.max(0, (235 - light) * 3 + sat * 2));
    d[i + 3] = alpha;
    if (alpha > 60) {
      const px = (i / 4) % c.width, py = Math.floor(i / 4 / c.width);
      if (px < minX) minX = px; if (px > maxX) maxX = px; if (py < minY) minY = py; if (py > maxY) maxY = py;
    }
  }
  x.putImageData(data, 0, 0);
  if (maxX <= minX || maxY <= minY) return c.toDataURL('image/png');
  const pad = 6;
  const out = document.createElement('canvas');
  out.width = maxX - minX + pad * 2; out.height = maxY - minY + pad * 2;
  out.getContext('2d').drawImage(c, minX - pad, minY - pad, out.width, out.height, 0, 0, out.width, out.height);
  return out.toDataURL('image/png');
}

// Obrázek s razítkem a podpisem (sken / foto): odstraní papír a rozdělí podle barvy –
// černé/tmavé = razítko, modré = podpis. Vrací { stamp, sign } (sign null, když modrá chybí).
export async function inkFromImage(file) {
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file); });
  const scale = Math.min(1, 1100 / img.width);
  const W = Math.round(img.width * scale), H = Math.round(img.height * scale);
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, W, H);
  x.drawImage(img, 0, 0, W, H);
  const src = x.getImageData(0, 0, W, H).data;
  const layers = { stamp: new ImageData(W, H), sign: new ImageData(W, H) };
  const rows = { stamp: new Uint32Array(H), sign: new Uint32Array(H) };
  const cols = { stamp: new Uint32Array(W), sign: new Uint32Array(W) };
  for (let i = 0; i < src.length; i += 4) {
    const r = src[i], g = src[i + 1], b = src[i + 2];
    const light = (r + g + b) / 3;
    const ink = Math.min(255, Math.max(0, (225 - light) * 2.4));
    if (ink < 8) continue;
    // modrost vůči sytosti: i světlý modrý tah je modrý, šedý okraj černé ne
    const blueness = (b - Math.max(r, g * 0.85)) / Math.max(1, 255 - light);
    if (blueness > 0.1 && blueness <= 0.22) continue; // nejasný přechod – raději vynechat
    const kind = blueness > 0.22 && b - r > 10 ? 'sign' : 'stamp';
    const L = layers[kind].data;
    L[i] = r; L[i + 1] = g; L[i + 2] = b;
    L[i + 3] = kind === 'sign' ? Math.min(255, Math.max(ink, (b - r) * 4)) : ink;
    if (L[i + 3] > 140) { const px = (i / 4) % W, py = (i / 4 - px) / W; rows[kind][py]++; cols[kind][px]++; }
  }
  // ořez podle souvislé hmoty – osamělé tečky a zbytky na okraji se nepočítají
  const span = (arr, min) => { let a0 = 0, a1 = arr.length - 1; while (a0 < arr.length && arr[a0] < min) a0++; while (a1 > a0 && arr[a1] < min) a1--; return [a0, a1]; };
  const crop = (kind) => {
    const total = rows[kind].reduce((x, y) => x + y, 0);
    if (total < 400) return null;
    const rmax = Math.max(...rows[kind]), cmax = Math.max(...cols[kind]);
    const k = kind === 'stamp' ? 0.04 : 0.01; // u razítka odfiltrovat i zbytky tahu podpisu
    const [y0, y1] = span(rows[kind], Math.max(3, rmax * k)), [x0, x1] = span(cols[kind], Math.max(3, cmax * k));
    if (x1 <= x0 || y1 <= y0) return null;
    const t = document.createElement('canvas'); t.width = W; t.height = H;
    t.getContext('2d').putImageData(layers[kind], 0, 0);
    const pad = 6, o = document.createElement('canvas');
    o.width = x1 - x0 + pad * 2; o.height = y1 - y0 + pad * 2;
    o.getContext('2d').drawImage(t, x0 - pad, y0 - pad, o.width, o.height, 0, 0, o.width, o.height);
    return o.toDataURL('image/png');
  };
  // obojí dohromady přesně jak je na obrázku (podpis přes razítko)
  const both = (() => {
    if (!crop('stamp') || !crop('sign')) return null;
    const L = new ImageData(W, H), a = layers.stamp.data, b2 = layers.sign.data;
    const rb = new Uint32Array(H), cb = new Uint32Array(W);
    for (let i = 0; i < L.data.length; i += 4) {
      const pick = b2[i + 3] > a[i + 3] ? b2 : a;
      L.data[i] = pick[i]; L.data[i + 1] = pick[i + 1]; L.data[i + 2] = pick[i + 2]; L.data[i + 3] = pick[i + 3];
    }
    for (const k of ['stamp', 'sign']) { rows[k].forEach((v, i) => { rb[i] += v; }); cols[k].forEach((v, i) => { cb[i] += v; }); }
    const [y0, y1] = span(rb, 3), [x0, x1] = span(cb, 3);
    const t = document.createElement('canvas'); t.width = W; t.height = H;
    t.getContext('2d').putImageData(L, 0, 0);
    const pad = 6, o = document.createElement('canvas');
    o.width = x1 - x0 + pad * 2; o.height = y1 - y0 + pad * 2;
    o.getContext('2d').drawImage(t, x0 - pad, y0 - pad, o.width, o.height, 0, 0, o.width, o.height);
    return o.toDataURL('image/png');
  })();
  return { stamp: crop('stamp'), sign: crop('sign'), both };
}

// Velké podpisové okno přes celou obrazovku – podpis se pak sám ořízne a zmenší do dokumentu.
// Vrací PNG (data URL), nebo null při zavření křížkem.
export function signSheet({ title = 'Podpis', sub = '' } = {}) {
  return new Promise((resolve) => {
    const el = document.createElement('div');
    el.className = 'sign-overlay';
    el.innerHTML = `
      <div class="sign-top">
        <div><div class="sign-title"></div><div class="sign-sub"></div></div>
        <button type="button" class="pdf-close" aria-label="Zavřít">✕</button>
      </div>
      <div class="sign-area"><canvas aria-label="Podpisové pole"></canvas><div class="sign-line"></div><span class="sign-x">✕</span></div>
      <div class="sign-actions">
        <button type="button" class="btn" data-a="clear">Smazat a začít znovu</button>
        <button type="button" class="btn primary big" data-a="ok" disabled>Hotovo</button>
      </div>`;
    el.querySelector('.sign-title').textContent = title;
    el.querySelector('.sign-sub').textContent = sub;
    document.body.append(el);
    const ok = el.querySelector('[data-a="ok"]');
    const pad = signaturePad(el.querySelector('canvas'), { onChange: () => { ok.disabled = pad.isEmpty(); } });
    const close = (v) => { el.remove(); resolve(v); };
    el.querySelector('.pdf-close').addEventListener('click', () => close(null));
    el.querySelector('[data-a="clear"]').addEventListener('click', () => pad.clear());
    ok.addEventListener('click', () => close(pad.isEmpty() ? null : pad.toDataURL()));
  });
}
