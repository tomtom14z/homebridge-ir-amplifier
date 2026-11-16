export const PANEL_HTML = `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="apple-mobile-web-app-capable" content="yes">
<title>Ampli</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font: 17px/1.35 -apple-system, BlinkMacSystemFont, sans-serif;
    background: #111;
    color: #f2f2f2;
    padding: 12px 12px calc(16px + env(safe-area-inset-bottom));
  }
  h1 { font-size: 22px; margin: 4px 0 8px; }
  a { color: #ffcc33; }
  p { margin: 8px 0; color: #c8c8c8; }
  #stage {
    position: relative;
    width: 100%;
    touch-action: none;
    background: #000;
    border-radius: 10px;
    overflow: hidden;
  }
  #photo, #volume-photo, #straight-photo { display: block; width: 100%; height: auto; border-radius: 10px; background: #000; }
  #volume-shot[hidden], #straight-shot[hidden] { display: none; }
  #overlay { position: absolute; inset: 0; width: 100%; height: 100%; touch-action: none; }
  .handle {
    position: absolute;
    width: 34px;
    height: 34px;
    margin-left: -17px;
    margin-top: -17px;
    border-radius: 17px;
    background: #ffcc33;
    border: 3px solid #111;
    z-index: 2;
    touch-action: none;
  }
  .handle.top {
    width: 42px;
    height: 42px;
    margin-left: -21px;
    margin-top: -21px;
    background: #fff;
  }
  .row { display: flex; gap: 8px; margin-top: 10px; }
  button {
    flex: 1;
    min-height: 52px;
    border: 0;
    border-radius: 12px;
    background: #2a2a2a;
    color: #fff;
    font: inherit;
    font-weight: 600;
  }
  button.primary { background: #ffcc33; color: #111; }
  button.danger { background: #6b2a2a; }
  #status { min-height: 1.4em; font-weight: 600; }
  section { margin-top: 18px; }
  h2 { font-size: 15px; letter-spacing: .04em; text-transform: uppercase; color: #9a9a9a; margin: 0 0 8px; }
</style>
</head>
<body>
  <h1>Ampli</h1>
  <p><a href="/controle">Écran de contrôle</a></p>
  <p>Posez les quatre coins sur la vitre. Le coin blanc est le haut gauche du texte. Tourner le fait pivoter d’un quart de tour. Écartez les coins pour rattraper le trapèze : l’aperçu montre l’afficheur remis à plat.</p>
  <div id="stage">
    <img id="photo" alt="Afficheur">
    <svg id="overlay" viewBox="0 0 1000 1000" preserveAspectRatio="none">
      <defs>
        <mask id="hole" maskUnits="userSpaceOnUse">
          <rect width="1000" height="1000" fill="white"></rect>
          <polygon id="holepoly" fill="black"></polygon>
        </mask>
      </defs>
      <rect width="1000" height="1000" fill="rgba(0,0,0,.45)" mask="url(#hole)" pointer-events="none"></rect>
      <polygon id="poly" fill="rgba(255,204,51,.12)" stroke="#ffcc33" stroke-width="4" vector-effect="non-scaling-stroke"></polygon>
    </svg>
    <span class="handle top" id="h0"></span>
    <span class="handle" id="h1"></span>
    <span class="handle" id="h2"></span>
    <span class="handle" id="h3"></span>
  </div>
  <div class="row">
    <button id="shoot" type="button">Nouvelle photo</button>
    <button id="detect" type="button">Détecter</button>
    <button id="turn" type="button">Tourner</button>
  </div>
  <div class="row">
    <button id="save" class="primary" type="button">Enregistrer le cadre</button>
    <button id="read" type="button">Lire le chiffre</button>
  </div>
  <p id="status"></p>
  <section id="straight-shot" hidden>
    <h2>Afficheur remis à plat</h2>
    <img id="straight-photo" alt="Afficheur redressé">
  </section>
  <section id="volume-shot" hidden>
    <h2>Photo après volume</h2>
    <img id="volume-photo" alt="Afficheur pendant le volume">
  </section>

  <section>
    <h2>Volume</h2>
    <div class="row">
      <button id="down" type="button">Volume −</button>
      <button id="up" class="primary" type="button">Volume +</button>
    </div>
    <p id="level"></p>
  </section>

  <section>
    <h2>Source</h2>
    <div class="row">
      <button id="source" type="button">Source suivante</button>
    </div>
    <p>Les modes sonores se règlent depuis l’écran de contrôle.</p>
  </section>

  <section>
    <h2>Alimentation</h2>
    <div class="row">
      <button id="power" class="danger" type="button">Marche / arrêt</button>
    </div>
  </section>

<script>
const stage = document.getElementById('stage');
const photo = document.getElementById('photo');
const poly = document.getElementById('poly');
const holepoly = document.getElementById('holepoly');
const status = document.getElementById('status');
const level = document.getElementById('level');
let corners = cornersFromRect({ x: 0.32, y: 0.08, width: 0.14, height: 0.84 });
let drag = null;
let previewTimer = null;

function cornersFromRect(crop) {
  const right = crop.x + crop.width;
  const bottom = crop.y + crop.height;
  return [
    { x: right, y: crop.y },
    { x: right, y: bottom },
    { x: crop.x, y: bottom },
    { x: crop.x, y: crop.y },
  ];
}

function round4(value) {
  return Math.round(value * 10000) / 10000;
}

function payload() {
  const xs = corners.map((point) => point.x);
  const ys = corners.map((point) => point.y);
  const x = Math.max(0, Math.min.apply(null, xs));
  const y = Math.max(0, Math.min.apply(null, ys));
  const right = Math.min(1, Math.max.apply(null, xs));
  const bottom = Math.min(1, Math.max.apply(null, ys));
  return {
    x: round4(x),
    y: round4(y),
    width: round4(Math.max(0, right - x)),
    height: round4(Math.max(0, bottom - y)),
    corners: corners.map((point) => ({ x: round4(point.x), y: round4(point.y) })),
  };
}

function area(points) {
  let sum = 0;
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index];
    const next = points[(index + 1) % points.length];
    sum += current.x * next.y - next.x * current.y;
  }
  return Math.abs(sum) / 2;
}

function layout() {
  const pts = corners.map((point) => (point.x * 1000) + ',' + (point.y * 1000)).join(' ');
  poly.setAttribute('points', pts);
  holepoly.setAttribute('points', pts);
  corners.forEach((point, index) => {
    const handle = document.getElementById('h' + index);
    handle.style.left = (point.x * 100) + '%';
    handle.style.top = (point.y * 100) + '%';
  });
}

function useCrop(saved) {
  if (saved && saved.corners && saved.corners.length === 4) {
    corners = saved.corners.map((point) => ({ x: Number(point.x), y: Number(point.y) }));
  } else if (saved && Number.isFinite(Number(saved.x))) {
    corners = cornersFromRect(saved);
  }
  layout();
}

function setStatus(text) { status.textContent = text; }

async function api(path, body) {
  const response = await fetch(path, body === undefined ? undefined : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Erreur ' + response.status);
  return data;
}

function showLevel(state) {
  level.textContent = 'Estimation ' + state.volume + (state.power ? ' · allumé' : ' · arrêté');
}

function reloadPhoto() {
  photo.src = '/photo.jpg?t=' + Date.now();
}

function schedulePreview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(showPreview, 200);
}

async function showPreview() {
  try {
    await api('/api/preview', payload());
    const shot = document.getElementById('straight-shot');
    shot.hidden = false;
    document.getElementById('straight-photo').src = '/straight.jpg?t=' + Date.now();
    setStatus('Aperçu à jour. Enregistrez pour que la lecture s’en serve.');
  } catch (error) {
    setStatus(error.message);
  }
}

function clampShift(start, dx, dy) {
  let minDx = -Infinity;
  let maxDx = Infinity;
  let minDy = -Infinity;
  let maxDy = Infinity;
  start.forEach((point) => {
    minDx = Math.max(minDx, -0.02 - point.x);
    maxDx = Math.min(maxDx, 1.02 - point.x);
    minDy = Math.max(minDy, -0.02 - point.y);
    maxDy = Math.min(maxDy, 1.02 - point.y);
  });
  return {
    dx: Math.min(maxDx, Math.max(minDx, dx)),
    dy: Math.min(maxDy, Math.max(minDy, dy)),
  };
}

function startDrag(kind, event) {
  const rect = stage.getBoundingClientRect();
  drag = {
    kind: kind,
    px: event.clientX,
    py: event.clientY,
    start: corners.map((point) => ({ x: point.x, y: point.y })),
    w: rect.width,
    h: rect.height,
  };
  stage.setPointerCapture(event.pointerId);
  event.preventDefault();
}

poly.addEventListener('pointerdown', (event) => startDrag('move', event));
for (let index = 0; index < 4; index += 1) {
  document.getElementById('h' + index).addEventListener('pointerdown', (event) => {
    startDrag(index, event);
    event.stopPropagation();
  });
}

stage.addEventListener('pointermove', (event) => {
  if (!drag) return;
  const dx = (event.clientX - drag.px) / drag.w;
  const dy = (event.clientY - drag.py) / drag.h;
  if (drag.kind === 'move') {
    const shift = clampShift(drag.start, dx, dy);
    corners = drag.start.map((point) => ({ x: point.x + shift.dx, y: point.y + shift.dy }));
  } else {
    const next = drag.start.map((point) => ({ x: point.x, y: point.y }));
    next[drag.kind] = {
      x: Math.min(1.02, Math.max(-0.02, drag.start[drag.kind].x + dx)),
      y: Math.min(1.02, Math.max(-0.02, drag.start[drag.kind].y + dy)),
    };
    if (area(next) >= 0.004) corners = next;
  }
  layout();
});

stage.addEventListener('pointerup', () => {
  if (!drag) return;
  drag = null;
  schedulePreview();
});
stage.addEventListener('pointercancel', () => { drag = null; });

document.getElementById('shoot').onclick = async () => {
  setStatus('Photo…');
  try {
    await api('/api/capture', {});
    reloadPhoto();
    setStatus('Photo à jour');
  } catch (error) {
    setStatus(error.message);
  }
};

document.getElementById('detect').onclick = async () => {
  setStatus('Détection…');
  try {
    const data = await api('/api/suggest', {});
    useCrop(data.crop);
    schedulePreview();
    setStatus('Cadre proposé, pas encore enregistré');
  } catch (error) {
    setStatus(error.message);
  }
};

document.getElementById('turn').onclick = () => {
  corners = [corners[3], corners[0], corners[1], corners[2]];
  layout();
  schedulePreview();
};

document.getElementById('save').onclick = async () => {
  setStatus('Enregistrement…');
  try {
    const data = await api('/api/crop', payload());
    useCrop(data.crop);
    setStatus('Cadre enregistré');
  } catch (error) {
    setStatus(error.message);
  }
};

document.getElementById('read').onclick = async () => {
  setStatus('Impulsion volume, puis photo…');
  try {
    const data = await api('/api/read', payload());
    const shot = document.getElementById('volume-shot');
    shot.hidden = false;
    document.getElementById('volume-photo').src = '/volume-view.jpg?t=' + Date.now();
    setStatus(data.volume === null || data.volume === undefined
      ? (data.reason || 'Chiffre illisible')
      : 'Chiffre lu : ' + data.volume);
  } catch (error) {
    setStatus(error.message);
  }
};

document.getElementById('down').onclick = () => sendKey('/api/volume', { direction: 'down' }, 'Volume −');
document.getElementById('up').onclick = () => sendKey('/api/volume', { direction: 'up' }, 'Volume +');
document.getElementById('source').onclick = () => sendKey('/api/source', {}, 'Source');
document.getElementById('power').onclick = () => {
  if (!confirm('Basculer l’alimentation de l’ampli ?')) return;
  sendKey('/api/power', {}, 'Alimentation');
};

async function sendKey(path, body, label) {
  setStatus(label + '…');
  try {
    const data = await api(path, body);
    if (data.volume !== undefined) showLevel(data);
    setStatus(label + ' envoyé');
  } catch (error) {
    setStatus(error.message);
  }
}

photo.addEventListener('error', () => setStatus('Pas encore de photo'));
photo.addEventListener('load', () => schedulePreview());

api('/api/state').then((state) => {
  showLevel(state);
  if (state.crop) {
    useCrop(state.crop);
    setStatus('Cadre enregistré');
  } else {
    layout();
    document.getElementById('detect').click();
  }
  reloadPhoto();
}).catch((error) => setStatus(error.message));
</script>
</body>
</html>
`;
