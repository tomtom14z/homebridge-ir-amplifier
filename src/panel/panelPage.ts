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
  #photo, #volume-photo { display: block; width: 100%; height: auto; border-radius: 10px; }
  #volume-shot[hidden] { display: none; }
  .shade { position: absolute; background: rgba(0,0,0,.45); pointer-events: none; }
  #box {
    position: absolute;
    border: 2px solid #ffcc33;
    box-sizing: border-box;
  }
  .handle {
    position: absolute;
    width: 28px;
    height: 28px;
    margin: -8px;
    border-radius: 14px;
    background: #ffcc33;
    border: 2px solid #111;
  }
  .nw { left: 0; top: 0; }
  .ne { right: 0; top: 0; }
  .sw { left: 0; bottom: 0; }
  .se { right: 0; bottom: 0; }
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
  <p>Encadrez la vitre sombre, chiffres compris. Cette photo sert au cadre. Lire le chiffre en prend une autre, après une impulsion volume.</p>
  <div id="stage">
    <img id="photo" alt="Afficheur">
    <div id="shade-t" class="shade"></div>
    <div id="shade-b" class="shade"></div>
    <div id="shade-l" class="shade"></div>
    <div id="shade-r" class="shade"></div>
    <div id="box">
      <span class="handle nw" data-handle="nw"></span>
      <span class="handle ne" data-handle="ne"></span>
      <span class="handle sw" data-handle="sw"></span>
      <span class="handle se" data-handle="se"></span>
    </div>
  </div>
  <div class="row">
    <button id="shoot" type="button">Nouvelle photo</button>
    <button id="detect" type="button">Détecter</button>
  </div>
  <div class="row">
    <button id="save" class="primary" type="button">Enregistrer le cadre</button>
    <button id="read" type="button">Lire le chiffre</button>
  </div>
  <p id="status"></p>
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
    <p>Les modes sonores (stéréo, cinéma, musique) n’ont pas de code infrarouge enregistré. Cette touche fait défiler les entrées.</p>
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
const box = document.getElementById('box');
const status = document.getElementById('status');
const level = document.getElementById('level');
let crop = { x: 0.32, y: 0.08, width: 0.14, height: 0.84 };
let drag = null;

function layout() {
  box.style.left = (crop.x * 100) + '%';
  box.style.top = (crop.y * 100) + '%';
  box.style.width = (crop.width * 100) + '%';
  box.style.height = (crop.height * 100) + '%';
  const bottom = crop.y + crop.height;
  const right = crop.x + crop.width;
  document.getElementById('shade-t').style.cssText = 'left:0;top:0;width:100%;height:' + (crop.y * 100) + '%';
  document.getElementById('shade-b').style.cssText = 'left:0;top:' + (bottom * 100) + '%;width:100%;bottom:0';
  document.getElementById('shade-l').style.cssText = 'left:0;top:' + (crop.y * 100) + '%;width:' + (crop.x * 100) + '%;height:' + (crop.height * 100) + '%';
  document.getElementById('shade-r').style.cssText = 'left:' + (right * 100) + '%;top:' + (crop.y * 100) + '%;right:0;height:' + (crop.height * 100) + '%';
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

box.addEventListener('pointerdown', (event) => {
  const rect = stage.getBoundingClientRect();
  drag = {
    handle: event.target.dataset.handle || 'move',
    px: event.clientX,
    py: event.clientY,
    crop: Object.assign({}, crop),
    w: rect.width,
    h: rect.height,
  };
  box.setPointerCapture(event.pointerId);
  event.preventDefault();
});

box.addEventListener('pointermove', (event) => {
  if (!drag) return;
  const dx = (event.clientX - drag.px) / drag.w;
  const dy = (event.clientY - drag.py) / drag.h;
  let x = drag.crop.x;
  let y = drag.crop.y;
  let width = drag.crop.width;
  let height = drag.crop.height;
  if (drag.handle === 'move') {
    x += dx;
    y += dy;
  } else {
    if (drag.handle.indexOf('w') >= 0) { x += dx; width -= dx; }
    if (drag.handle.indexOf('e') >= 0) width += dx;
    if (drag.handle.indexOf('n') >= 0) { y += dy; height -= dy; }
    if (drag.handle.indexOf('s') >= 0) height += dy;
  }
  width = Math.max(0.04, width);
  height = Math.max(0.04, height);
  x = Math.min(Math.max(0, x), 1 - width);
  y = Math.min(Math.max(0, y), 1 - height);
  crop = { x: x, y: y, width: width, height: height };
  layout();
});

box.addEventListener('pointerup', () => { drag = null; });
box.addEventListener('pointercancel', () => { drag = null; });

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
    crop = data.crop;
    layout();
    setStatus('Cadre proposé, pas encore enregistré');
  } catch (error) {
    setStatus(error.message);
  }
};

document.getElementById('save').onclick = async () => {
  setStatus('Enregistrement…');
  try {
    await api('/api/crop', crop);
    setStatus('Cadre enregistré');
  } catch (error) {
    setStatus(error.message);
  }
};

document.getElementById('read').onclick = async () => {
  setStatus('Impulsion volume, puis photo…');
  try {
    const data = await api('/api/read', crop);
    const shot = document.getElementById('volume-shot');
    shot.hidden = false;
    document.getElementById('volume-photo').src = '/volume.jpg?t=' + Date.now();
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

api('/api/state').then((state) => {
  showLevel(state);
  if (state.crop) {
    crop = state.crop;
    layout();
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
