import { DisplayReading, hasLabel, LabelId } from './displayLabels';

export type GuideKey = 'inputNext' | 'soundField' | 'menu' | 'up' | 'down' | 'left' | 'right';

export type ListenMode = 'movie' | 'music' | 'stereo';
export type LevelParam = 'front' | 'center' | 'rear' | 'sub' | 'rearBalance';

export type Goal =
  | { kind: 'video2' }
  | { kind: 'mode'; mode: ListenMode }
  | { kind: 'level'; parameter: LevelParam; direction: 'down' | 'up' };

export interface GuideState {
  counts: Partial<Record<GuideKey, number>>;
  nudged: boolean;
  fieldLocked: boolean;
  modePage: boolean;
  lastField: string | null;
  lastSource: string | null;
  lastMenu: string | null;
  lastValue: string | null;
}

export type GuideStep =
  | { type: 'done'; message: string }
  | { type: 'stop'; message: string }
  | { type: 'press'; key: GuideKey; state: GuideState };

export interface GuideOutcome {
  ok: boolean;
  message: string;
  reading: DisplayReading | null;
}

const LIMIT: Record<GuideKey, number> = {
  inputNext: 4,
  soundField: 12,
  menu: 6,
  up: 8,
  down: 8,
  left: 1,
  right: 4,
};

const FIELDS: LabelId[] = [
  'auto', 'nsurround', 'csex-a', 'csex-b', 'csex-c', 'hall', 'jazz', 'concert', 'game', 'stereo',
];

const PARAM: Record<LevelParam, LabelId> = {
  front: 'fbalance',
  center: 'clevel',
  rear: 'rlevel',
  sub: 'swlev',
  rearBalance: 'rbalance',
};

const KEY_NAME: Record<GuideKey, string> = {
  inputNext: 'Input',
  soundField: 'Sound Field',
  menu: 'AMP MENU',
  up: 'Haut',
  down: 'Bas',
  left: 'Gauche',
  right: 'Droite',
};

export function initialGuideState(): GuideState {
  return {
    counts: {},
    nudged: false,
    fieldLocked: false,
    modePage: false,
    lastField: null,
    lastSource: null,
    lastMenu: null,
    lastValue: null,
  };
}

export function isListenMode(value: unknown): value is ListenMode {
  return value === 'movie' || value === 'music' || value === 'stereo';
}

export function isLevelParam(value: unknown): value is LevelParam {
  return value === 'front' || value === 'center' || value === 'rear'
    || value === 'sub' || value === 'rearBalance';
}

export function nextGuideStep(goal: Goal, reading: DisplayReading | null, state: GuideState): GuideStep {
  if (!reading || reading.labels.length === 0) {
    const sent = Object.values(state.counts).some(count => (count ?? 0) > 0);
    const seen = reading?.raw ? ` Lu : ${reading.raw}.` : '';
    return stop(sent
      ? `Afficheur non reconnu.${seen} Séquence arrêtée.`
      : `Afficheur non reconnu.${seen} Aucune touche envoyée.`);
  }

  if (goal.kind === 'video2') {
    return nextVideo2(reading, state);
  }
  if (goal.kind === 'mode') {
    return nextMode(goal.mode, reading, state);
  }
  return nextLevel(goal.parameter, goal.direction, reading, state);
}

export async function runGuide(args: {
  goal: Goal;
  read: () => Promise<DisplayReading | null>;
  press: (key: GuideKey) => Promise<boolean>;
  pauseMs?: number;
}): Promise<GuideOutcome> {
  const pauseMs = args.pauseMs ?? 350;
  let state = initialGuideState();
  let reading = await args.read();

  for (let guard = 0; guard < 24; guard++) {
    const step = nextGuideStep(args.goal, reading, state);
    if (step.type === 'done') {
      return { ok: true, message: step.message, reading };
    }
    if (step.type === 'stop') {
      return { ok: false, message: step.message, reading };
    }

    const sent = await args.press(step.key);
    if (!sent) {
      return {
        ok: false,
        message: `${KEY_NAME[step.key]} non envoyée. Séquence arrêtée.`,
        reading,
      };
    }

    await delay(pauseMs);
    state = step.state;
    reading = await args.read();
  }

  return { ok: false, message: 'Séquence trop longue, arrêtée.', reading };
}

function nextVideo2(reading: DisplayReading, state: GuideState): GuideStep {
  const source = sourceOf(reading);
  if (source === 'video2') {
    return done('Source VIDEO 2.');
  }
  if (!source) {
    return stop(pressed(state, 'inputNext')
      ? 'Source non lue. Séquence arrêtée.'
      : 'Source non lue. Aucune touche envoyée.');
  }
  if (source === state.lastSource && pressed(state, 'inputNext')) {
    return stop('La source n’a pas changé. Séquence arrêtée.');
  }
  return press(state, 'inputNext', { lastSource: source });
}

function nextMode(mode: ListenMode, reading: DisplayReading, state: GuideState): GuideStep {
  if (hasLabel(reading, 'dolbydigital') || hasLabel(reading, 'dts')) {
    return stop('Flux Dolby Digital ou DTS : le décodage du flux reste tel quel.');
  }

  if (mode === 'stereo') {
    return nextStereo(reading, state);
  }

  const target: LabelId = mode === 'movie' ? 'pliimovie' : 'pliimusic';
  if (state.modePage || hasLabel(reading, 'mode2ch') || hasLabel(reading, 'pliimovie') || hasLabel(reading, 'pliimusic')) {
    return nextDecodeValue(mode, target, reading, state);
  }

  const field = soundFieldOf(reading);
  const locked = state.fieldLocked || field === 'nsurround';

  if (!locked) {
    if (menuOpen(reading) && !field) {
      return stop('Un menu est ouvert. Attends quelques secondes qu’il se ferme, puis réessaie.');
    }
    if (field && field === state.lastField && pressed(state, 'soundField')) {
      return stop('Le champ sonore n’a pas changé. Séquence arrêtée.');
    }
    if (field || !pressed(state, 'soundField')) {
      return press(state, 'soundField', { lastField: field });
    }
    return stop('Champ sonore non lu. Séquence arrêtée.');
  }

  const page = menuPageId(reading);
  if (page && page === state.lastMenu && pressed(state, 'menu')) {
    return stop('Le menu n’a pas changé. Séquence arrêtée.');
  }
  if (!pressed(state, 'menu') || page === 'spsetup' || page === 'level' || page === 'customize' || levelFamily(reading)) {
    return press({ ...state, fieldLocked: true }, 'menu', { lastMenu: page });
  }
  return stop('Menu 2CH MODE non lu. Séquence arrêtée.');
}

function nextDecodeValue(
  mode: ListenMode,
  target: LabelId,
  reading: DisplayReading,
  state: GuideState,
): GuideStep {
  if (hasLabel(reading, target)) {
    return done(mode === 'movie' ? 'Film : Pro Logic II Movie.' : 'Musique : Pro Logic II Music.');
  }

  const value = decodeValue(reading);
  const valueShown = value === 'pliimovie' || value === 'pliimusic'
    || (value === 'prologic' && !sourceOf(reading));
  if (valueShown) {
    if (value === state.lastValue && pressed(state, 'right')) {
      return stop('Le mode 2 canaux n’a pas changé. Séquence arrêtée.');
    }
    return press({ ...state, fieldLocked: true, modePage: true }, 'right', { lastValue: value });
  }

  if (hasLabel(reading, 'mode2ch')) {
    if (!pressed(state, 'down')) {
      return press({ ...state, fieldLocked: true, modePage: true }, 'down');
    }
    return stop('Valeur 2CH MODE non lue. Séquence arrêtée.');
  }
  return stop('Valeur 2CH MODE non lue. Séquence arrêtée.');
}

function nextStereo(reading: DisplayReading, state: GuideState): GuideStep {
  const field = soundFieldOf(reading);
  if (field === 'stereo') {
    return done('Stéréo.');
  }
  if (menuOpen(reading) && !field) {
    return stop('Un menu est ouvert. Attends quelques secondes qu’il se ferme, puis réessaie.');
  }
  if (field && field === state.lastField && pressed(state, 'soundField')) {
    return stop('Le champ sonore n’a pas changé. Séquence arrêtée.');
  }
  if (field || !pressed(state, 'soundField')) {
    return press(state, 'soundField', { lastField: field });
  }
  return stop('Champ sonore non lu. Séquence arrêtée.');
}

function nextLevel(
  parameter: LevelParam,
  direction: 'down' | 'up',
  reading: DisplayReading,
  state: GuideState,
): GuideStep {
  const param = PARAM[parameter];
  if (state.nudged) {
    return hasLabel(reading, param)
      ? done(`Réglage visible : ${reading.raw}`)
      : stop('Le pas est parti, la ligne n’est plus lisible.');
  }
  if (hasLabel(reading, param)) {
    return press(state, direction === 'down' ? 'left' : 'right', { nudged: true });
  }

  const mark = menuMark(reading);
  if (mark && mark === state.lastMenu && (pressed(state, 'down') || pressed(state, 'menu'))) {
    return stop('La ligne du menu n’a pas changé. Séquence arrêtée.');
  }
  if (hasLabel(reading, 'customize') || hasLabel(reading, 'spsetup') || hasLabel(reading, 'mode2ch')) {
    return press(state, 'menu', { lastMenu: mark });
  }
  if (levelFamily(reading)) {
    return press(state, 'down', { lastMenu: mark });
  }
  if (!pressed(state, 'menu')) {
    return press(state, 'menu', { lastMenu: mark ?? 'ferme' });
  }
  return stop('Menu LEVEL non lu. Séquence arrêtée.');
}

function sourceOf(reading: DisplayReading): 'video2' | 'video1' | 'dvd' | 'tuner' | null {
  const found = (['video2', 'video1', 'dvd', 'tuner'] as const).filter(id => hasLabel(reading, id));
  return found.length === 1 ? found[0] : null;
}

function soundFieldOf(reading: DisplayReading): LabelId | null {
  return FIELDS.find(id => hasLabel(reading, id)) ?? null;
}

function menuOpen(reading: DisplayReading): boolean {
  return hasLabel(reading, 'spsetup')
    || hasLabel(reading, 'level')
    || hasLabel(reading, 'mode2ch')
    || hasLabel(reading, 'customize')
    || levelFamily(reading);
}

function levelFamily(reading: DisplayReading): boolean {
  return hasLabel(reading, 'level')
    || hasLabel(reading, 'ttone')
    || hasLabel(reading, 'clevel')
    || hasLabel(reading, 'rlevel')
    || hasLabel(reading, 'swlev')
    || hasLabel(reading, 'fbalance')
    || hasLabel(reading, 'rbalance');
}

function decodeValue(reading: DisplayReading): string | null {
  if (hasLabel(reading, 'pliimovie')) {
    return 'pliimovie';
  }
  if (hasLabel(reading, 'pliimusic')) {
    return 'pliimusic';
  }
  if (hasLabel(reading, 'prologic')) {
    return 'prologic';
  }
  return null;
}

function menuPageId(reading: DisplayReading): string | null {
  const ids: LabelId[] = ['mode2ch', 'customize', 'spsetup', 'level'];
  return ids.find(id => hasLabel(reading, id)) ?? null;
}

function menuMark(reading: DisplayReading): string | null {
  const ids: LabelId[] = [
    'clevel', 'rlevel', 'swlev', 'fbalance', 'rbalance', 'ttone',
    'customize', 'spsetup', 'mode2ch', 'level',
  ];
  return ids.find(id => hasLabel(reading, id)) ?? null;
}

function pressed(state: GuideState, key: GuideKey): boolean {
  return (state.counts[key] ?? 0) > 0;
}

function press(state: GuideState, key: GuideKey, patch: Partial<GuideState> = {}): GuideStep {
  const count = state.counts[key] ?? 0;
  if (count >= LIMIT[key]) {
    return stop('Trop de touches sans voir l’écran attendu. Séquence arrêtée.');
  }
  return {
    type: 'press',
    key,
    state: {
      ...state,
      ...patch,
      counts: { ...state.counts, [key]: count + 1 },
    },
  };
}

function done(message: string): GuideStep {
  return { type: 'done', message };
}

function stop(message: string): GuideStep {
  return { type: 'stop', message };
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
