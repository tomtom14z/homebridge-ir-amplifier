/** Libellés reconnus sur l’afficheur du DAV-S880. */
export type LabelId =
  | 'dvd'
  | 'video1'
  | 'video2'
  | 'tuner'
  | 'auto'
  | 'nsurround'
  | 'csex-a'
  | 'csex-b'
  | 'csex-c'
  | 'hall'
  | 'jazz'
  | 'concert'
  | 'game'
  | 'stereo'
  | 'pliimovie'
  | 'pliimusic'
  | 'prologic'
  | 'spsetup'
  | 'level'
  | 'mode2ch'
  | 'customize'
  | 'ttone'
  | 'clevel'
  | 'rlevel'
  | 'swlev'
  | 'fbalance'
  | 'rbalance'
  | 'dolbydigital'
  | 'dts';

export interface DisplayReading {
  raw: string;
  labels: LabelId[];
}

const PHRASES: { id: LabelId; re: RegExp }[] = [
  { id: 'dolbydigital', re: /DOLBY\s+DIGITAL/ },
  { id: 'pliimovie', re: /PL\s*II\s+MOV(?:IE)?|PLII\s+MOV(?:IE)?/ },
  { id: 'pliimusic', re: /PL\s*II\s+MUS(?:IC)?|PLII\s+MUS(?:IC)?/ },
  { id: 'prologic', re: /PRO\s+LOGIC/ },
  { id: 'dts', re: /\bDTS\b/ },
  { id: 'video2', re: /V[I1][DB]E[DO0]\s*2|IDEO\s*2|VIDEO\s*2/ },
  { id: 'video1', re: /V[I1][DB]E[DO0]\s*1|IDEO\s*1|VIDEO\s*1/ },
  { id: 'tuner', re: /\bTUNER\b/ },
  { id: 'dvd', re: /\bDVD\b/ },
  { id: 'stereo', re: /2\s*CH\s+STEREO/ },
  { id: 'mode2ch', re: /2\s*CH\s+MODE/ },
  { id: 'nsurround', re: /\bN\s+SURROUND|NORMAL\s+SURROUND/ },
  { id: 'auto', re: /AUTO\s+DECO/ },
  { id: 'csex-a', re: /C\s+S\s+EX\s+A/ },
  { id: 'csex-b', re: /C\s+S\s+EX\s+B/ },
  { id: 'csex-c', re: /C\s+S\s+EX\s+C/ },
  { id: 'jazz', re: /JAZZ\s+CLUB/ },
  { id: 'concert', re: /L\s+CONCERT|LIVE\s+CONCERT/ },
  { id: 'hall', re: /\bHALL\b/ },
  { id: 'game', re: /\bGAME\b/ },
  { id: 'spsetup', re: /SP\s+SETUP/ },
  { id: 'customize', re: /CUSTOMIZE/ },
  { id: 'clevel', re: /C\s+LEVEL/ },
  { id: 'rlevel', re: /R\s+LEVEL/ },
  { id: 'swlev', re: /S\s+W\s+LEV/ },
  { id: 'ttone', re: /T\s+TONE/ },
  { id: 'fbalance', re: /\bF\s+(?:BAL|I{3,})/ },
  { id: 'rbalance', re: /\bR\s+(?:BAL|I{3,})/ },
  { id: 'level', re: /\bLEVEL\b/ },
];

export function normalizeDisplay(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export function parseDisplay(raw: string): DisplayReading {
  const text = normalizeDisplay(raw);
  const labels: LabelId[] = [];
  for (const phrase of PHRASES) {
    if (phrase.re.test(text)) {
      labels.push(phrase.id);
    }
  }
  return { raw: raw.replace(/\s+/g, ' ').trim(), labels };
}

export function hasLabel(reading: DisplayReading, id: LabelId): boolean {
  return reading.labels.includes(id);
}
