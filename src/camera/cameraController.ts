import { ChildProcess, execFile, spawn } from 'child_process';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'fs';
import { join } from 'path';
import { promisify } from 'util';
import axios from 'axios';
import { Logger } from 'homebridge';
import { CameraBackend, CameraRoi, IRAmplifierConfig } from '../types';

const execFileAsync = promisify(execFile);

const STILL_BINARIES = ['rpicam-still', 'libcamera-still', 'raspistill'];

export class CameraController {
  private stillBinary: string | null | undefined;
  private readonly snapshotDir: string;
  private readonly width: number;
  private readonly height: number;
  private readonly roi?: CameraRoi;
  private readonly backend: CameraBackend;
  private cameraMissingLogged = false;
  private cameraRetryAfter = 0;
  private previewProcess?: ChildProcess;
  private previewTimer?: NodeJS.Timeout;
  private previewRestart?: NodeJS.Timeout;
  private previewWanted = false;
  private previewStarting = false;
  private previewFailures = 0;
  private sawPreviewFrame = false;
  private lastFrameMtime = 0;
  private latest: { path: string; finishedAt: number } | null = null;
  private frameListener?: (frame: { path: string; finishedAt: number }) => void;
  private frameWaiters: Array<{
    after: number;
    resolve: (frame: { path: string; finishedAt: number } | null) => void;
    timer: NodeJS.Timeout;
  }> = [];

  constructor(
    private readonly log: Logger,
    private readonly config: IRAmplifierConfig,
  ) {
    const ocr = config.ocr;
    this.backend = ocr?.backend ?? (ocr?.cameraUrl ? 'http' : 'rpicam');
    this.snapshotDir = ocr?.snapshotDir ?? '/var/lib/homebridge/ir-amplifier/camera';
    this.width = ocr?.width ?? 1920;
    this.height = ocr?.height ?? 672;
    this.roi = ocr?.roi;
    this.log.info(
      `[CAMERA] backend=${this.backend}, size=${this.width}x${this.height}` +
      (this.roi ? `, roi=${this.roi.x},${this.roi.y},${this.roi.width},${this.roi.height}` : '') +
      `, snapshots=${this.snapshotDir}`,
    );
  }

  lastSnapshotPath(): string {
    return join(this.snapshotDir, 'last.jpg');
  }

  cropFilePath(): string {
    return join(this.snapshotDir, 'crop.json');
  }

  volumeSnapshotPath(): string {
    return join(this.snapshotDir, 'volume.jpg');
  }

  guideSnapshotPath(): string {
    return join(this.snapshotDir, 'guide.jpg');
  }

  straightSnapshotPath(): string {
    return join(this.snapshotDir, 'straight.jpg');
  }

  displaySnapshotPath(): string {
    return join(this.snapshotDir, 'display.jpg');
  }

  volumeViewSnapshotPath(): string {
    return join(this.snapshotDir, 'volume-view.jpg');
  }

  private liveLinkPath(): string {
    return join(this.snapshotDir, 'live.jpg');
  }

  private stableFramePath(): string {
    return join(this.snapshotDir, 'live-stable.jpg');
  }

  private rollDir(): string {
    return join(this.snapshotDir, 'roll');
  }

  /**
   * Keep rpicam open and save a still about once a second.
   * Relaunching rpicam-still for every photo costs about 1.8s, so a
   * persistent timelapse is what makes a sub-second cadence possible.
   */
  startPreview(): void {
    if (this.backend !== 'rpicam' || this.previewWanted) {
      return;
    }
    this.previewFailures = 0;
    this.previewWanted = true;
    void this.launchPreview();
  }

  stopPreview(): Promise<void> {
    this.previewWanted = false;
    if (this.previewRestart) {
      clearTimeout(this.previewRestart);
      this.previewRestart = undefined;
    }
    if (this.previewTimer) {
      clearInterval(this.previewTimer);
      this.previewTimer = undefined;
    }
    for (const waiter of this.frameWaiters) {
      clearTimeout(waiter.timer);
      waiter.resolve(null);
    }
    this.frameWaiters = [];
    const child = this.previewProcess;
    this.previewProcess = undefined;
    if (!child || child.exitCode !== null) {
      return Promise.resolve();
    }
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        resolve();
      }, 1500);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      child.kill('SIGTERM');
    });
  }

  onFrame(listener: (frame: { path: string; finishedAt: number }) => void): void {
    this.frameListener = listener;
  }

  previewActive(): boolean {
    return this.previewWanted;
  }

  /**
   * Copy a timelapse frame into output. `after` is a timestamp: the frame
   * must have been written at that time or later. Zero accepts a frame from
   * the last 1.5s, or the next one.
   */
  async takeFrame(
    output = this.lastSnapshotPath(),
    after = 0,
    timeoutMs = 2500,
  ): Promise<{ path: string; finishedAt: number } | null> {
    if (!this.previewWanted) {
      return this.captureImmediate(output);
    }
    const min = after > 0 ? after : Date.now() - 1500;
    const frame = await this.frameAfter(min, timeoutMs);
    if (!frame) {
      return null;
    }
    this.ensureSnapshotDir();
    copyFileSync(frame.path, output);
    return { path: output, finishedAt: frame.finishedAt };
  }

  /**
   * One still as soon as the sensor is ready. Used to catch the volume
   * recall screen, which only stays up for about 1.5s.
   */
  private async launchPreview(): Promise<void> {
    if (!this.previewWanted || this.previewProcess || this.previewStarting) {
      return;
    }
    this.previewStarting = true;
    try {
      const binary = await this.resolveStillBinary();
      if (!binary || binary === 'raspistill') {
        this.previewWanted = false;
        this.log.info('[CAMERA] Timelapse indisponible, photos à la demande');
        return;
      }
      this.ensureSnapshotDir();
      mkdirSync(this.rollDir(), { recursive: true });
      const link = this.liveLinkPath();
      try {
        lstatSync(link);
        unlinkSync(link);
      } catch {
        // no previous symlink
      }

      const mode = this.width === 1920 && this.height === 1080
        ? [
          '--viewfinder-width', '1920',
          '--viewfinder-height', '1080',
          '--mode', '1920:1080:10:P',
          '--viewfinder-mode', '1920:1080:10:P',
        ]
        : [];
      const args = [
        '--nopreview',
        '--verbose', '0',
        '--timeout', '0',
        '--timelapse', '500',
        '--width', String(this.width),
        '--height', String(this.height),
        ...mode,
        '--denoise', 'off',
        '--quality', '90',
        '--encoding', 'jpg',
        ...(this.roiToString() ? ['--roi', this.roiToString() as string] : []),
        '--output', join(this.rollDir(), 'frame%d.jpg'),
        '--wrap', '8',
        '--latest', link,
      ];

      let stderr = '';
      const child = spawn(binary, args, { stdio: ['ignore', 'ignore', 'pipe'] });
      this.previewProcess = child;
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr = (stderr + chunk.toString()).slice(-400);
      });
      child.on('exit', () => {
        if (this.previewProcess !== child) {
          return;
        }
        this.previewProcess = undefined;
        if (!this.previewWanted) {
          return;
        }
        this.previewFailures += 1;
        const detail = stderr.trim();
        if (this.previewFailures === 1 || this.previewFailures === 5) {
          this.log.warn(`[CAMERA] Timelapse interrompu${detail ? `: ${detail}` : ''}`);
        }
        if (this.previewFailures >= 5) {
          this.previewWanted = false;
          this.log.error('[CAMERA] Timelapse abandonné, retour aux photos à la demande');
          return;
        }
        this.previewRestart = setTimeout(() => {
          this.previewRestart = undefined;
          void this.launchPreview();
        }, 3000);
      });

      if (!this.previewTimer) {
        this.previewTimer = setInterval(() => this.noteLatest(), 200);
      }
      this.log.info('[CAMERA] Photos en continu, environ une par seconde');
    } finally {
      this.previewStarting = false;
    }
  }

  private noteLatest(): void {
    if (!this.previewWanted) {
      return;
    }
    try {
      const file = this.liveLinkPath();
      const stamp = lstatSync(file).mtimeMs;
      if (stamp === this.lastFrameMtime) {
        return;
      }
      const buffer = readFileSync(file);
      if (!this.completeJpeg(buffer)) {
        return;
      }
      this.lastFrameMtime = stamp;
      const part = `${this.stableFramePath()}.part`;
      writeFileSync(part, buffer);
      renameSync(part, this.stableFramePath());
      const frame = { path: this.stableFramePath(), finishedAt: stamp };
      this.latest = frame;
      this.previewFailures = 0;
      if (!this.sawPreviewFrame) {
        this.sawPreviewFrame = true;
        this.log.info('[CAMERA] Première photo continue reçue');
      }
      this.frameListener?.(frame);
      for (const waiter of [...this.frameWaiters]) {
        if (frame.finishedAt >= waiter.after) {
          clearTimeout(waiter.timer);
          this.frameWaiters = this.frameWaiters.filter(item => item !== waiter);
          waiter.resolve(frame);
        }
      }
    } catch {
      // The first still has not been linked yet.
    }
  }

  private completeJpeg(buffer: Buffer): boolean {
    return buffer.length > 1000
      && buffer[0] === 0xff
      && buffer[1] === 0xd8
      && buffer[buffer.length - 2] === 0xff
      && buffer[buffer.length - 1] === 0xd9;
  }

  private frameAfter(
    after: number,
    timeoutMs: number,
  ): Promise<{ path: string; finishedAt: number } | null> {
    if (this.latest && this.latest.finishedAt >= after) {
      return Promise.resolve(this.latest);
    }
    return new Promise(resolve => {
      const waiter = {
        after,
        resolve,
        timer: setTimeout(() => {
          this.frameWaiters = this.frameWaiters.filter(item => item !== waiter);
          resolve(this.latest && this.latest.finishedAt >= after ? this.latest : null);
        }, timeoutMs),
      };
      this.frameWaiters.push(waiter);
    });
  }

  async captureImmediate(output = this.lastSnapshotPath()): Promise<{ path: string; finishedAt: number } | null> {
    if (Date.now() < this.cameraRetryAfter) {
      return null;
    }

    try {
      if (this.backend === 'http') {
        const buffer = await this.captureHttp();
        if (!buffer) {
          return null;
        }
        this.ensureSnapshotDir();
        writeFileSync(output, buffer);
        if (output === this.lastSnapshotPath()) {
          this.saveDebugSnapshots(buffer);
        }
        return { path: output, finishedAt: Date.now() };
      }

      const binary = await this.resolveStillBinary();
      if (!binary) {
        return null;
      }
      this.ensureSnapshotDir();
      await execFileAsync(binary, this.buildStillArgs(binary, output, true), { timeout: 8000 });
      if (!existsSync(output)) {
        return null;
      }
      return { path: output, finishedAt: Date.now() };
    } catch (error) {
      this.handleCaptureError(error);
      return null;
    }
  }

  async capture(): Promise<Buffer | null> {
    if (Date.now() < this.cameraRetryAfter) {
      return null;
    }

    if (this.previewWanted) {
      const frame = this.latest && Date.now() - this.latest.finishedAt < 2000
        ? this.latest
        : await this.frameAfter(Date.now() - 500, 2000);
      if (!frame) {
        return null;
      }
      return readFileSync(frame.path);
    }

    try {
      const buffer = this.backend === 'http'
        ? await this.captureHttp()
        : await this.capturePiCamera();

      if (buffer) {
        this.saveDebugSnapshots(buffer);
      }
      return buffer;
    } catch (error) {
      this.handleCaptureError(error);
      return null;
    }
  }

  private handleCaptureError(error: unknown): void {
    const text = error instanceof Error
      ? `${error.message}\n${(error as Error & { stderr?: string }).stderr ?? ''}`
      : String(error);
    const noCamera = /no cameras available/i.test(text);

    if (noCamera) {
      this.cameraRetryAfter = Date.now() + 5 * 60 * 1000;
      if (!this.cameraMissingLogged) {
        this.cameraMissingLogged = true;
        this.log.error(
          '[CAMERA] rpicam-still ne voit aucune caméra CSI. ' +
          'Le process Homebridge n\'a pas les groupes video/render. ' +
          'À lancer une fois : sudo usermod -aG video,render homebridge && sudo hb-service restart',
        );
      }
      return;
    }

    if (/in use by another process/i.test(text)) {
      this.log.warn('[CAMERA] Capteur déjà occupé, capture ignorée');
      return;
    }

    this.log.error('[CAMERA] Capture failed:', error);
  }

  private async captureHttp(): Promise<Buffer | null> {
    const url = this.config.ocr?.cameraUrl;
    if (!url) {
      this.log.error('[CAMERA] cameraUrl manquant pour le backend http');
      return null;
    }

    const response = await axios.get(url, {
      responseType: 'arraybuffer',
      timeout: 5000,
    });
    return Buffer.from(response.data);
  }

  private async capturePiCamera(): Promise<Buffer | null> {
    const binary = await this.resolveStillBinary();
    if (!binary) {
      this.log.error('[CAMERA] Aucun outil de capture CSI trouvé (rpicam-still, libcamera-still, raspistill)');
      return null;
    }

    this.ensureSnapshotDir();
    const output = this.lastSnapshotPath();
    const args = this.buildStillArgs(binary, output, false);

    this.log.info(`[CAMERA] Capturing with ${binary} ${args.join(' ')}`);
    await execFileAsync(binary, args, { timeout: 15000 });

    if (!existsSync(output)) {
      this.log.error(`[CAMERA] Fichier non créé: ${output}`);
      return null;
    }

    return readFileSync(output);
  }

  private buildStillArgs(binary: string, output: string, immediate: boolean): string[] {
    const roi = this.roiToString();
    if (binary === 'raspistill') {
      return [
        '-n', '-t', immediate ? '1' : '1000',
        '-w', String(this.width),
        '-h', String(this.height),
        '-q', '92',
        ...(roi ? ['-roi', roi] : []),
        '-o', output,
      ];
    }
    return [
      '--nopreview',
      ...(immediate ? ['--immediate'] : ['--timeout', '1000']),
      '--width', String(this.width),
      '--height', String(this.height),
      '--quality', '92',
      '--encoding', 'jpg',
      ...(roi ? ['--roi', roi] : []),
      '--output', output,
    ];
  }

  private roiToString(): string | undefined {
    if (!this.roi) {
      return undefined;
    }
    return `${this.roi.x},${this.roi.y},${this.roi.width},${this.roi.height}`;
  }

  private async resolveStillBinary(): Promise<string | null> {
    if (this.stillBinary !== undefined) {
      return this.stillBinary;
    }

    for (const binary of STILL_BINARIES) {
      try {
        const { stdout } = await execFileAsync('which', [binary]);
        if (stdout.trim()) {
          this.stillBinary = binary;
          this.log.info(`[CAMERA] Outil CSI: ${binary}`);
          return binary;
        }
      } catch {
        // try next
      }
    }

    this.stillBinary = null;
    return null;
  }

  private saveDebugSnapshots(buffer: Buffer): void {
    if (this.config.ocr?.saveSnapshots === false) {
      return;
    }

    try {
      this.ensureSnapshotDir();
      const last = this.lastSnapshotPath();
      writeFileSync(last, buffer);

      if (this.config.ocr?.debugSnapshots) {
        const stamped = join(this.snapshotDir, `shot-${Date.now()}.jpg`);
        copyFileSync(last, stamped);
        this.log.info(`[CAMERA] Snapshot debug: ${stamped}`);
      } else {
        this.log.debug(`[CAMERA] Snapshot: ${last} (${buffer.length} bytes)`);
      }
    } catch (error) {
      this.log.warn('[CAMERA] Impossible d\'écrire le snapshot de debug:', error);
    }
  }

  private ensureSnapshotDir(): void {
    if (!existsSync(this.snapshotDir)) {
      mkdirSync(this.snapshotDir, { recursive: true });
    }
  }
}
