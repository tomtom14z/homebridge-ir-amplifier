import { createServer, IncomingMessage, ServerResponse } from 'http';
import { existsSync, readFileSync } from 'fs';
import { networkInterfaces } from 'os';
import { Logger } from 'homebridge';
import { CameraRoi } from '../types';
import { isLevelParam, isListenMode } from '../amp/guide';
import { PANEL_HTML } from './panelPage';
import { CONTROL_HTML } from './controlPage';

export interface PanelSnapshot {
  ok: boolean;
  message: string;
  reading: { raw: string; labels: string[] } | null;
  volume: number;
  power: boolean;
}

export interface PanelControls {
  port: number;
  log: Logger;
  snapshotPath: () => string | null;
  capture: () => Promise<string | null>;
  readCrop: () => CameraRoi | null;
  writeCrop: (crop: CameraRoi) => void;
  suggestCrop: (imagePath: string) => Promise<CameraRoi | null>;
  volumeSnapshotPath: () => string | null;
  guideSnapshotPath: () => string | null;
  readDigit: (crop: CameraRoi) => Promise<{ volume: number | null; reason?: string }>;
  readDisplay: () => Promise<PanelSnapshot>;
  video2: () => Promise<PanelSnapshot>;
  mode: (mode: 'movie' | 'music' | 'stereo') => Promise<PanelSnapshot>;
  level: (parameter: 'front' | 'center' | 'rear' | 'sub' | 'rearBalance', direction: 'down' | 'up') => Promise<PanelSnapshot>;
  volume: (direction: 'up' | 'down') => Promise<void>;
  source: () => Promise<void>;
  power: () => Promise<void>;
  status: () => { volume: number; power: boolean };
}

export function startControlPanel(controls: PanelControls): void {
  const server = createServer((request, response) => {
    void handle(request, response, controls).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : 'Erreur interne';
      controls.log.error('[PANEL]', error);
      if (!response.headersSent) {
        sendJson(response, 500, { error: message });
      }
    });
  });

  server.on('error', (error: NodeJS.ErrnoException) => {
    controls.log.error(`[PANEL] Port ${controls.port} inutilisable: ${error.message}`);
  });

  server.listen(controls.port, '0.0.0.0', () => {
    controls.log.info(`[PANEL] http://${lanAddress()}:${controls.port}`);
  });
}

async function handle(
  request: IncomingMessage,
  response: ServerResponse,
  controls: PanelControls,
): Promise<void> {
  const url = new URL(request.url ?? '/', 'http://panel.local');
  const path = url.pathname;
  const method = request.method ?? 'GET';

  if (method === 'GET' && (path === '/' || path === '/index.html')) {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(PANEL_HTML);
    return;
  }

  if (method === 'GET' && path === '/controle') {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(CONTROL_HTML);
    return;
  }

  if (method === 'GET' && (path === '/photo.jpg' || path === '/volume.jpg' || path === '/guide.jpg')) {
    const photo = path === '/volume.jpg'
      ? controls.volumeSnapshotPath()
      : path === '/guide.jpg'
        ? controls.guideSnapshotPath()
        : controls.snapshotPath();
    if (!photo || !existsSync(photo)) {
      sendJson(response, 404, { error: 'Pas encore de photo' });
      return;
    }
    response.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' });
    response.end(readFileSync(photo));
    return;
  }

  if (method === 'GET' && path === '/api/state') {
    sendJson(response, 200, { ...controls.status(), crop: controls.readCrop() });
    return;
  }

  if (method !== 'POST') {
    sendJson(response, 404, { error: 'Introuvable' });
    return;
  }

  const body = await readBody(request);
  let payload: Record<string, unknown> = {};
  if (body) {
    try {
      const parsed = JSON.parse(body) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        sendJson(response, 400, { error: 'JSON illisible' });
        return;
      }
      payload = parsed as Record<string, unknown>;
    } catch {
      sendJson(response, 400, { error: 'JSON illisible' });
      return;
    }
  }

  if (path === '/api/capture') {
    const photo = await controls.capture();
    if (!photo) {
      sendJson(response, 503, { error: 'Caméra occupée ou absente' });
      return;
    }
    sendJson(response, 200, { ok: true });
    return;
  }

  if (path === '/api/suggest') {
    const photo = controls.snapshotPath();
    if (!photo || !existsSync(photo)) {
      sendJson(response, 404, { error: 'Pas encore de photo' });
      return;
    }
    const crop = await controls.suggestCrop(photo);
    if (!crop) {
      sendJson(response, 404, { error: 'Vitre introuvable sur cette photo' });
      return;
    }
    sendJson(response, 200, { crop });
    return;
  }

  if (path === '/api/crop') {
    const crop = asCrop(payload);
    if (!crop) {
      sendJson(response, 400, { error: 'Cadre hors de la photo' });
      return;
    }
    controls.writeCrop(crop);
    sendJson(response, 200, { ok: true, crop });
    return;
  }

  if (path === '/api/read') {
    const crop = asCrop(payload);
    if (!crop) {
      sendJson(response, 400, { error: 'Cadre hors de la photo' });
      return;
    }
    const result = await controls.readDigit(crop);
    sendJson(response, 200, result);
    return;
  }

  if (path === '/api/volume') {
    const direction = payload.direction === 'down' ? 'down' : payload.direction === 'up' ? 'up' : null;
    if (!direction) {
      sendJson(response, 400, { error: 'Direction manquante' });
      return;
    }
    await controls.volume(direction);
    sendJson(response, 200, { ok: true, ...controls.status() });
    return;
  }

  if (path === '/api/source') {
    await controls.source();
    sendJson(response, 200, { ok: true, ...controls.status() });
    return;
  }

  if (path === '/api/power') {
    await controls.power();
    sendJson(response, 200, { ok: true, ...controls.status() });
    return;
  }

  if (path === '/api/control/read') {
    sendJson(response, 200, await controls.readDisplay());
    return;
  }

  if (path === '/api/control/video2') {
    sendJson(response, 200, await controls.video2());
    return;
  }

  if (path === '/api/control/mode') {
    if (!isListenMode(payload.mode)) {
      sendJson(response, 400, { error: 'Mode inconnu' });
      return;
    }
    sendJson(response, 200, await controls.mode(payload.mode));
    return;
  }

  if (path === '/api/control/level') {
    const direction = payload.direction === 'down' || payload.direction === 'up' ? payload.direction : null;
    if (!isLevelParam(payload.parameter) || !direction) {
      sendJson(response, 400, { error: 'Réglage inconnu' });
      return;
    }
    sendJson(response, 200, await controls.level(payload.parameter, direction));
    return;
  }

  sendJson(response, 404, { error: 'Introuvable' });
}

function asCrop(value: Record<string, unknown>): CameraRoi | null {
  const x = Number(value.x);
  const y = Number(value.y);
  const width = Number(value.width);
  const height = Number(value.height);
  if (![x, y, width, height].every(number => Number.isFinite(number))) {
    return null;
  }
  if (width < 0.02 || height < 0.02 || x < 0 || y < 0 || x + width > 1.001 || y + height > 1.001) {
    return null;
  }
  return { x, y, width, height };
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 20000) {
        reject(new Error('Corps trop grand'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}

function lanAddress(): string {
  const found: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const net of list ?? []) {
      const family = String(net.family);
      if ((family === 'IPv4' || family === '4') && !net.internal) {
        found.push(net.address);
      }
    }
  }
  return found.find(ip => ip.startsWith('192.168.')) ?? found[0] ?? '0.0.0.0';
}
