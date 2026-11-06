import { execFile } from 'child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { promisify } from 'util';
import { Logger } from 'homebridge';
import { CameraController } from './camera/cameraController';
import { CameraRoi, IRAmplifierConfig } from './types';

const execFileAsync = promisify(execFile);
// @ts-ignore
import * as cron from 'node-cron';
import { createWorker } from 'tesseract.js';

export interface OCRResult {
  volume: number | null;
  source: string | null;
  confidence: number;
}

export class OCRController {
  private worker: any;
  private isInitialized = false;
  private readonly camera?: CameraController;
  private captureTimer: NodeJS.Timeout | null = null;
  private capturing = false;
  private onResult?: (result: OCRResult) => void;

  constructor(
    private log: Logger,
    private config: IRAmplifierConfig,
  ) {
    this.camera = this.config.ocr ? new CameraController(this.log, this.config) : undefined;
    if (this.config.ocr?.recognize) {
      this.initializeWorker();
    } else if (this.camera) {
      this.log.info('[CAMERA] Capture après rafale volume — pas de reconnaissance continue');
    } else {
      this.log.info('OCR/camera disabled in configuration');
    }
  }

  onCaptureResult(callback: (result: OCRResult) => void): void {
    this.onResult = callback;
  }

  canReadVolume(): boolean {
    return !!this.camera;
  }

  captureForRecall(): Promise<{ path: string; finishedAt: number } | null> {
    if (!this.camera) {
      return Promise.resolve(null);
    }
    return this.camera.captureImmediate();
  }

  /** Photo distincte du cadrage : prise pendant que l'afficheur montre VOLUME. */
  captureVolumeFrame(): Promise<{ path: string; finishedAt: number } | null> {
    if (!this.camera) {
      return Promise.resolve(null);
    }
    return this.camera.captureImmediate(this.camera.volumeSnapshotPath());
  }

  captureGuideFrame(): Promise<{ path: string; finishedAt: number } | null> {
    if (!this.camera) {
      return Promise.resolve(null);
    }
    return this.camera.captureImmediate(this.camera.guideSnapshotPath());
  }

  snapshotPath(): string | null {
    return this.camera?.lastSnapshotPath() ?? null;
  }

  volumeSnapshotPath(): string | null {
    return this.camera?.volumeSnapshotPath() ?? null;
  }

  guideSnapshotPath(): string | null {
    return this.camera?.guideSnapshotPath() ?? null;
  }

  private cropFile(): string | null {
    return this.camera?.cropFilePath() ?? null;
  }

  readCrop(): CameraRoi | null {
    const file = this.cropFile();
    if (!file || !existsSync(file)) {
      return null;
    }
    try {
      return parseCrop(JSON.parse(readFileSync(file, 'utf8')));
    } catch (error) {
      this.log.warn('[CAMERA] Cadre illisible, détection automatique:', error);
      return null;
    }
  }

  writeCrop(crop: CameraRoi): void {
    const file = this.cropFile();
    const valid = parseCrop(crop);
    if (!file || !valid) {
      throw new Error('Cadre hors de la photo');
    }
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(valid));
    renameSync(tmp, file);
    this.log.info(
      `[CAMERA] Cadre enregistré x=${valid.x} y=${valid.y} w=${valid.width} h=${valid.height}`,
    );
  }

  clearCrop(): void {
    const file = this.cropFile();
    if (file && existsSync(file)) {
      unlinkSync(file);
      this.log.info('[CAMERA] Cadre manuel retiré');
    }
  }

  async suggestCrop(imagePath: string): Promise<CameraRoi | null> {
    try {
      const { stdout } = await execFileAsync('python3', [this.readerScript(), imagePath, '--suggest'], {
        timeout: 8000,
      });
      const parts = stdout.trim().split(/\s+/).map(Number);
      if (parts.length !== 4) {
        return null;
      }
      return parseCrop({ x: parts[0], y: parts[1], width: parts[2], height: parts[3] });
    } catch (error) {
      const stderr = (error as { stderr?: string }).stderr?.trim();
      this.log.info(`[CAMERA] Pas de vitre détectée${stderr ? `: ${stderr}` : ''}`);
      return null;
    }
  }

  async readDisplayedVolume(imagePath: string, crop?: CameraRoi | null): Promise<number | null> {
    const box = crop === undefined ? this.readCrop() : crop;
    const args = [this.readerScript(), imagePath];
    if (box) {
      args.push('--crop', String(box.x), String(box.y), String(box.width), String(box.height));
    }
    try {
      const { stdout } = await execFileAsync('python3', args, { timeout: 4000 });
      const value = Number(stdout.trim());
      if (!Number.isInteger(value) || value < 0 || value > 100) {
        return null;
      }
      return value;
    } catch (error) {
      const stderr = (error as { stderr?: string }).stderr?.trim();
      this.log.info(`[CAMERA] Volume affiché illisible${stderr ? `: ${stderr}` : ''}`);
      return null;
    }
  }

  private readerScript(): string {
    return join(__dirname, '..', 'scripts', 'read-display-volume.py');
  }

  /**
   * Reset a timer on each volume IR. Capture only after the sequence has settled
   * so VOLUME is still on the VFD (~2s window) without blocking commands.
   */
  scheduleAfterVolumeBurst(): void {
    const delayMs = this.config.ocr?.captureAfterVolumeMs ?? 400;
    if (delayMs <= 0 || !this.camera) {
      return;
    }

    if (this.captureTimer) {
      clearTimeout(this.captureTimer);
    }

    this.captureTimer = setTimeout(() => {
      this.captureTimer = null;
      void this.runSettledCapture('volume');
    }, delayMs);
  }

  async captureNow(reason: string): Promise<void> {
    await this.runSettledCapture(reason);
  }

  private async runSettledCapture(reason: string): Promise<void> {
    if (!this.camera || this.capturing) {
      return;
    }

    this.capturing = true;
    const frames = Math.max(1, this.config.ocr?.captureFrames ?? 2);
    const gapMs = this.config.ocr?.captureFrameGapMs ?? 120;
    this.log.info(`[CAMERA] Capturing after ${reason} idle (${frames} frame(s))`);

    try {
      for (let i = 0; i < frames; i++) {
        const imageBuffer = await this.camera.capture();
        if (imageBuffer && this.config.ocr?.recognize) {
          const result = await this.processImage(imageBuffer);
          this.onResult?.(result);
        }
        if (i < frames - 1) {
          await new Promise(resolve => setTimeout(resolve, gapMs));
        }
      }
    } catch (error) {
      this.log.error('[CAMERA] Settled capture failed:', error);
    } finally {
      this.capturing = false;
    }
  }

  private async initializeWorker() {
    try {
      this.worker = await createWorker({
        logger: (m: any) => {
          if (m.status === 'recognizing text') {
            this.log.debug('OCR progress:', Math.round(m.progress * 100) + '%');
          }
        },
      });

      await this.worker.loadLanguage('eng');
      await this.worker.initialize('eng');

      await this.worker.setParameters({
        tessedit_char_whitelist: '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz: -',
        tessedit_pageseg_mode: '8',
      });

      this.isInitialized = true;
      this.log.info('OCR worker initialized');
    } catch (error) {
      this.log.error('Failed to initialize OCR worker:', error);
      this.isInitialized = false;
    }
  }

  async captureScreen(): Promise<Buffer | null> {
    if (!this.camera) {
      return null;
    }
    return this.camera.capture();
  }

  async extractVolumeFromText(text: string): Promise<number | null> {
    const volumePatterns = [
      /vol[ume]*\s*:?\s*(\d+)/i,
      /(\d+)\s*%/,
      /volume\s*(\d+)/i,
    ];

    for (const pattern of volumePatterns) {
      const match = text.match(pattern);
      if (match) {
        const volume = parseInt(match[1], 10);
        if (volume >= 0 && volume <= 100) {
          return volume;
        }
      }
    }

    return null;
  }

  async extractSourceFromText(text: string): Promise<string | null> {
    const sourcePatterns = [
      /source\s*:?\s*([a-zA-Z0-9\s]+)/i,
      /input\s*:?\s*([a-zA-Z0-9\s]+)/i,
      /video\s*(\d+)/i,
    ];

    for (const pattern of sourcePatterns) {
      const match = text.match(pattern);
      if (match) {
        return match[1].trim();
      }
    }

    return null;
  }

  async processImage(imageBuffer: Buffer): Promise<OCRResult> {
    if (!this.isInitialized || !this.worker) {
      return { volume: null, source: null, confidence: 0 };
    }

    try {
      const { data: { text, confidence } } = await this.worker.recognize(imageBuffer);
      this.log.debug('OCR Text:', text);
      this.log.debug('OCR Confidence:', confidence);

      return {
        volume: await this.extractVolumeFromText(text),
        source: await this.extractSourceFromText(text),
        confidence: confidence / 100,
      };
    } catch (error) {
      this.log.error('OCR processing failed:', error);
      return { volume: null, source: null, confidence: 0 };
    }
  }

  async getVolumeAndSource(): Promise<OCRResult> {
    if (!this.config.ocr?.recognize) {
      return { volume: null, source: null, confidence: 0 };
    }

    const imageBuffer = await this.captureScreen();
    if (!imageBuffer) {
      return { volume: null, source: null, confidence: 0 };
    }

    return this.processImage(imageBuffer);
  }

  startPeriodicCheck(callback: (result: OCRResult) => void) {
    if (!this.config.ocr?.periodic) {
      this.log.info('[CAMERA] Periodic capture disabled (event-driven only)');
      return;
    }

    const interval = this.config.ocr.checkInterval || 30000;
    cron.schedule(`*/${Math.floor(interval / 1000)} * * * * *`, async () => {
      try {
        const result = await this.getVolumeAndSource();
        if (result.volume !== null || result.source !== null) {
          callback(result);
        }
      } catch (error) {
        this.log.error('Error in periodic OCR check:', error);
      }
    });
  }

  async terminate() {
    if (this.captureTimer) {
      clearTimeout(this.captureTimer);
      this.captureTimer = null;
    }
    if (this.worker) {
      await this.worker.terminate();
      this.log.info('OCR worker terminated');
    }
  }
}

function parseCrop(value: unknown): CameraRoi | null {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const box = value as Partial<CameraRoi>;
  const x = Number(box.x);
  const y = Number(box.y);
  const width = Number(box.width);
  const height = Number(box.height);
  if (![x, y, width, height].every(number => Number.isFinite(number))) {
    return null;
  }
  if (width < 0.02 || height < 0.02 || width > 1 || height > 1) {
    return null;
  }
  if (x < 0 || y < 0 || x + width > 1.001 || y + height > 1.001) {
    return null;
  }
  return {
    x: roundCrop(x),
    y: roundCrop(y),
    width: roundCrop(width),
    height: roundCrop(height),
  };
}

function roundCrop(value: number): number {
  return Math.round(value * 10000) / 10000;
}
