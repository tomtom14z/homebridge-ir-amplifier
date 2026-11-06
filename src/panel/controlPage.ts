export const CONTROL_HTML = `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="apple-mobile-web-app-capable" content="yes">
<title>Contrôle ampli</title>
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
  #readout, #status { min-height: 1.4em; font-weight: 600; color: #f2f2f2; }
  #guide { display: block; width: 100%; height: auto; border-radius: 10px; background: #000; margin-top: 8px; }
  #guide[hidden] { display: none; }
  .grid { display: grid; grid-template-columns: 8.5em 1fr; gap: 4px 10px; margin: 8px 0; }
  .grid span { color: #9a9a9a; }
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
  button:disabled { opacity: .4; }
  section { margin-top: 18px; }
  h2 { font-size: 15px; letter-spacing: .04em; text-transform: uppercase; color: #9a9a9a; margin: 0 0 8px; }
</style>
</head>
<body>
  <h1>Contrôle</h1>
  <p><a href="/">Cadrage de la photo</a></p>
  <div class="grid">
    <span>Source</span><strong id="source">—</strong>
    <span>Volume</span><strong id="level">—</strong>
    <span>Champ</span><strong id="field">—</strong>
    <span>Flux</span><strong id="stream">—</strong>
  </div>
  <p id="readout"></p>
  <img id="guide" alt="Afficheur" hidden>
  <p id="status"></p>

  <section>
    <h2>Lecture</h2>
    <div class="row">
      <button id="read" class="primary" type="button">Lire l’afficheur</button>
    </div>
    <p>Cette lecture n’envoie aucune touche. Les actions suivantes s’arrêtent dès que l’afficheur ne confirme plus l’écran attendu.</p>
  </section>

  <section>
    <h2>Volume</h2>
    <div class="row">
      <button id="down" type="button">Volume −</button>
      <button id="up" class="primary" type="button">Volume +</button>
    </div>
  </section>

  <section>
    <h2>Source</h2>
    <div class="row">
      <button id="video2" type="button">VIDEO 2</button>
    </div>
    <p>Input, puis lecture, jusqu’à VIDEO 2.</p>
  </section>

  <section>
    <h2>Écoute</h2>
    <div class="row">
      <button id="movie" type="button">Film</button>
      <button id="music" type="button">Musique</button>
      <button id="stereo" type="button">Stéréo</button>
    </div>
    <p>Film et Musique passent en Normal surround, puis Pro Logic II Movie ou Music. Stéréo cherche 2CH STEREO. Un flux Dolby Digital ou DTS est laissé tel quel.</p>
  </section>

  <section>
    <h2>Enceintes</h2>
    <p>Un pas à la fois, dans le menu LEVEL, seulement si la ligne est lue.</p>
    <div class="row">
      <button type="button" data-level="front" data-direction="down">Balance gauche</button>
      <button type="button" data-level="front" data-direction="up">Balance droite</button>
    </div>
    <div class="row">
      <button type="button" data-level="center" data-direction="down">Centre −</button>
      <button type="button" data-level="center" data-direction="up">Centre +</button>
    </div>
    <div class="row">
      <button type="button" data-level="rear" data-direction="down">Arrières −</button>
      <button type="button" data-level="rear" data-direction="up">Arrières +</button>
    </div>
    <div class="row">
      <button type="button" data-level="sub" data-direction="down">Caisson −</button>
      <button type="button" data-level="sub" data-direction="up">Caisson +</button>
    </div>
    <div class="row">
      <button type="button" data-level="rearBalance" data-direction="down">Arrières gauche</button>
      <button type="button" data-level="rearBalance" data-direction="up">Arrières droite</button>
    </div>
  </section>

<script>
const NAMES = {
  video2: 'VIDEO 2', video1: 'VIDEO 1', dvd: 'DVD', tuner: 'TUNER',
  auto: 'Auto', nsurround: 'Normal surround',
  'csex-a': 'Cinema Studio A', 'csex-b': 'Cinema Studio B', 'csex-c': 'Cinema Studio C',
  hall: 'Hall', jazz: 'Jazz', concert: 'Live', game: 'Game', stereo: 'Stéréo',
  pliimovie: 'Pro Logic II Movie', pliimusic: 'Pro Logic II Music', prologic: 'Pro Logic',
  dolbydigital: 'Dolby Digital', dts: 'DTS',
};
const FIELDS = ['auto','nsurround','csex-a','csex-b','csex-c','hall','jazz','concert','game','stereo'];
const SOURCES = ['video2','video1','dvd','tuner'];
const status = document.getElementById('status');
let busy = false;

function setStatus(text) { status.textContent = text; }

function pick(labels, ids) {
  for (const id of ids) if (labels.includes(id)) return NAMES[id];
  return '—';
}

function show(data) {
  if (data.reading) {
    const labels = data.reading.labels || [];
    document.getElementById('source').textContent = pick(labels, SOURCES);
    document.getElementById('field').textContent = [pick(labels, FIELDS), pick(labels, ['pliimovie','pliimusic','prologic'])]
      .filter(function (part) { return part !== '—'; }).join(' · ') || '—';
    document.getElementById('stream').textContent = labels.includes('dolbydigital') ? 'Dolby Digital'
      : labels.includes('dts') ? 'DTS' : (labels.length ? 'Stéréo ou non indiqué' : '—');
    document.getElementById('readout').textContent = data.reading.raw ? ('Lu : ' + data.reading.raw) : '';
    const blocked = labels.includes('dolbydigital') || labels.includes('dts');
    ['movie','music','stereo'].forEach(function (id) {
      document.getElementById(id).disabled = blocked;
    });
    const shot = document.getElementById('guide');
    shot.hidden = false;
    shot.src = '/guide.jpg?t=' + Date.now();
  }
  if (data.volume !== undefined) {
    document.getElementById('level').textContent = data.volume + (data.power ? ' · allumé' : ' · arrêté');
  }
}

async function api(path, body) {
  const response = await fetch(path, body === undefined ? undefined : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(function () { return {}; });
  if (!response.ok) throw new Error(data.error || data.message || ('Erreur ' + response.status));
  return data;
}

async function run(path, body, label) {
  if (busy) return;
  busy = true;
  setStatus(label + '…');
  try {
    const data = await api(path, body);
    show(data);
    setStatus(data.message || label);
  } catch (error) {
    setStatus(error.message);
  } finally {
    busy = false;
  }
}

document.getElementById('read').onclick = function () { run('/api/control/read', {}, 'Lecture'); };
document.getElementById('down').onclick = function () { run('/api/volume', { direction: 'down' }, 'Volume −'); };
document.getElementById('up').onclick = function () { run('/api/volume', { direction: 'up' }, 'Volume +'); };
document.getElementById('video2').onclick = function () { run('/api/control/video2', {}, 'VIDEO 2'); };
document.getElementById('movie').onclick = function () { run('/api/control/mode', { mode: 'movie' }, 'Film'); };
document.getElementById('music').onclick = function () { run('/api/control/mode', { mode: 'music' }, 'Musique'); };
document.getElementById('stereo').onclick = function () { run('/api/control/mode', { mode: 'stereo' }, 'Stéréo'); };
document.querySelectorAll('[data-level]').forEach(function (button) {
  button.onclick = function () {
    run('/api/control/level', {
      parameter: button.getAttribute('data-level'),
      direction: button.getAttribute('data-direction'),
    }, button.textContent);
  };
});

api('/api/state').then(function (state) {
  document.getElementById('level').textContent = state.volume + (state.power ? ' · allumé' : ' · arrêté');
}).catch(function (error) { setStatus(error.message); });
</script>
</body>
</html>
`;
