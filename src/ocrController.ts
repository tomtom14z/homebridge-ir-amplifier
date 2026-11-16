import { execFile } from 'child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { promisify } from 'util';
import { Logger } from 'homebridge';
import { CameraController } from './camera/cameraController';
import { normalizeCrop, pythonCropArgs } from './camera/crop';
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
    return this.camera.takeFrame(this.camera.lastSnapshotPath(), Date.now());
  }

  /**
   * Frame taken while VOLUME is on the VFD.
   * `after` is the earliest acceptable timestamp, just after the recall key.
   */
  captureVolumeFrame(after = 0): Promise<{ path: string; finishedAt: number } | null> {
    if (!this.camera) {
      return Promise.resolve(null);
    }
    return this.camera.takeFrame(this.camera.volumeSnapshotPath(), after, 2200);
  }

  captureGuideFrame(after = 0): Promise<{ path: string; finishedAt: number } | null> {
    if (!this.camera) {
      return Promise.resolve(null);
    }
    return this.camera.takeFrame(this.camera.guideSnapshotPath(), after, 2200);
  }

  liveViewRunning(): boolean {
    return this.camera?.previewActive() ?? false;
  }

  startLiveView(): void {
    if (!this.camera) {
      return;
    }
    this.camera.onFrame((frame) => {
      void this.publishLive(frame.path);
    });
    this.camera.startPreview();
  }

  stopLiveView(): Promise<void> {
    return this.camera?.stopPreview() ?? Promise.resolve();
  }

  private pendingLive: string | null = null;
  private liveBusy = false;

  private async publishLive(source: string): Promise<void> {
    this.pendingLive = source;
    if (this.liveBusy) {
      return;
    }
    this.liveBusy = true;
    try {
      while (this.pendingLive) {
        const path = this.pendingLive;
        this.pendingLive = null;
        const dest = this.displaySnapshotPath();
        if (!dest) {
          continue;
        }
        const crop = this.readCrop();
        if (!crop) {
          copyFileSync(path, dest);
          continue;
        }
        await this.straightenTo(path, dest, crop);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.log.info(`[CAMERA] Afficheur continu non redressé: ${message}`);
    } finally {
      this.liveBusy = false;
      if (this.pendingLive) {
        void this.publishLive(this.pendingLive);
      }
    }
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

  straightSnapshotPath(): string | null {
    return this.camera?.straightSnapshotPath() ?? null;
  }

  displaySnapshotPath(): string | null {
    return this.camera?.displaySnapshotPath() ?? null;
  }

  volumeViewSnapshotPath(): string | null {
    return this.camera?.volumeViewSnapshotPath() ?? null;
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
      return normalizeCrop(JSON.parse(readFileSync(file, 'utf8')));
    } catch (error) {
      this.log.warn('[CAMERA] Cadre illisible, détection automatique:', error);
      return null;
    }
  }

  writeCrop(crop: CameraRoi): void {
    const file = this.cropFile();
    const valid = normalizeCrop(crop);
    if (!file || !valid) {
      throw new Error('Cadre hors de la photo');
    }
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(valid));
    renameSync(tmp, file);
    this.log.info(
      `[CAMERA] Cadre enregistré x=${valid.x} y=${valid.y} w=${valid.width} h=${valid.height}` +
      (valid.corners ? ' trapèze' : ''),
    );
    void this.refreshSavedViews();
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
      return normalizeCrop({ x: parts[0], y: parts[1], width: parts[2], height: parts[3] });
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
      args.push(...pythonCropArgs(box));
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

  /** Writes the upright display from the current framing photo. */
  async previewStraight(crop: CameraRoi): Promise<void> {
    const source = this.snapshotPath();
    const dest = this.straightSnapshotPath();
    if (!source || !dest) {
      throw new Error('Pas encore de photo');
    }
    await this.straightenTo(source, dest, crop);
  }

  /** Upright color image of one frame, using the saved crop unless one is passed. */
  async straightenTo(source: string, dest: string, crop?: CameraRoi | null): Promise<void> {
    const box = crop === undefined ? this.readCrop() : crop;
    if (!box) {
      throw new Error('Pas de cadre');
    }
    if (!existsSync(source)) {
      throw new Error('Pas encore de photo');
    }
    const script = join(__dirname, '..', 'scripts', 'crop-display.py');
    mkdirSync(dirname(dest), { recursive: true });
    try {
      await execFileAsync('python3', [script, source, dest, ...pythonCropArgs(box)], { timeout: 8000 });
    } catch (error) {
      const stderr = (error as { stderr?: string }).stderr?.trim();
      throw new Error(stderr || 'Redressement impossible');
    }
  }

  /** Rebuilds the upright views of the last guide and volume photos. */
  async refreshSavedViews(): Promise<void> {
    const crop = this.readCrop();
    if (!crop) {
      return;
    }
    const pairs: Array<[string | null, string | null]> = [
      [this.guideSnapshotPath(), this.displaySnapshotPath()],
      [this.volumeSnapshotPath(), this.volumeViewSnapshotPath()],
    ];
    for (const [source, dest] of pairs) {
      if (!source || !dest || !existsSync(source)) {
        continue;
      }
      try {
        await this.straightenTo(source, dest, crop);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.log.info(`[CAMERA] Aperçu non redressé: ${message}`);
      }
    }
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

