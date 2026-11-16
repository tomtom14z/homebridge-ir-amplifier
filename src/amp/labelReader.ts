import { execFile } from 'child_process';
import { dirname, join, parse } from 'path';
import { promisify } from 'util';
import { Logger } from 'homebridge';
import { createWorker, PSM } from 'tesseract.js';
import { pythonCropArgs } from '../camera/crop';
import { CameraRoi } from '../types';
import { DisplayReading, parseDisplay } from './displayLabels';

const execFileAsync = promisify(execFile);

let workerPromise: Promise<{ recognize(image: string): Promise<{ data: { text?: string } }> }> | null = null;

function engine(): Promise<{ recognize(image: string): Promise<{ data: { text?: string } }> }> {
  if (!workerPromise) {
    workerPromise = (async () => {
      const created = await createWorker({
        logger: () => undefined,
      });
      await created.loadLanguage('eng');
      await created.initialize('eng');
      await created.setParameters({
        tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 ',
        tessedit_pageseg_mode: PSM.RAW_LINE,
      });
      return created;
    })().catch((error: unknown) => {
      workerPromise = null;
      throw error;
    });
  }
  return workerPromise;
}

export async function readDisplayLabels(
  imagePath: string,
  log: Logger,
  crop?: CameraRoi | null,
): Promise<DisplayReading | null> {
  const script = join(__dirname, '..', '..', 'scripts', 'crop-display.py');
  const dest = join(dirname(imagePath), `${parse(imagePath).name}-label.png`);
  const args = [script, imagePath, dest, '--ocr'];
  if (crop) {
    args.push(...pythonCropArgs(crop));
  }
  try {
    await execFileAsync('python3', args, { timeout: 8000 });
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr?.trim();
    log.info(`[DISPLAY] Recadrage impossible${stderr ? `: ${stderr}` : ''}`);
    return null;
  }

  try {
    const worker = await engine();
    const result = await worker.recognize(dest);
    const raw = String(result?.data?.text ?? '').replace(/\s+/g, ' ').trim();
    if (!raw) {
      log.info('[DISPLAY] Aucun texte');
      return null;
    }
    const reading = parseDisplay(raw);
    log.info(`[DISPLAY] ${raw} -> ${reading.labels.join(', ') || 'aucun libellé'}`);
    return reading;
  } catch (error) {
    workerPromise = null;
    log.error('[DISPLAY] Lecture échouée:', error);
    return null;
  }
}
