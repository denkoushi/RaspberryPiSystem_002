import { createWorker, PSM } from 'tesseract.js';

import type { ImageOcrInput, ImageOcrPort, ImageOcrResult } from '../ports/image-ocr.port.js';
import type {
  ImageOcrLayoutPort,
  ImageOcrLayoutResult,
  ImageOcrLayoutWord
} from '../ports/image-ocr-layout.port.js';

type Worker = Awaited<ReturnType<typeof createWorker>>;
type WorkerParams = Parameters<Worker['setParameters']>[0];

const DRAWING_DIMENSION_WHITELIST = '0123456789.,+-';

/**
 * tesseract.js による画像 OCR。
 * 用途別プロファイル（言語・PSM・whitelist）を切り替える。
 */
export class TesseractJsImageOcrAdapter implements ImageOcrPort, ImageOcrLayoutPort {
  private readonly workers = new Map<string, Promise<Worker>>();

  async terminate(): Promise<void> {
    const workers = [...this.workers.values()];
    this.workers.clear();
    await Promise.all(
      workers.map(async (workerPromise) => {
        // 準備に失敗した worker は止める対象がない
        const worker = await workerPromise.catch(() => null);
        await worker?.terminate();
      })
    );
  }

  async runOcrOnImage(input: ImageOcrInput): Promise<ImageOcrResult> {
    if (input.profile == null) {
      return this.runLegacyJpnEng(input);
    }
    switch (input.profile) {
      case 'partMeasurementDrawingDimensions':
        return this.runPartMeasurementDrawingDimensions(input);
    }
  }

  async runLayoutOcrOnImage(input: ImageOcrInput): Promise<ImageOcrLayoutResult> {
    const worker =
      input.profile === 'partMeasurementDrawingDimensions'
        ? await this.getWorkerEng()
        : await this.getWorkerJpnEng();
    await worker.setParameters(this.paramsForProfile(input.profile));
    const { data } = await worker.recognize(input.imageBytes);
    return {
      text: data.text.trim(),
      engine: 'tesseract.js',
      words: this.extractWords(data)
    };
  }

  /** 従来どおり単一パス jpn+eng（profile 省略時の互換） */
  private async runLegacyJpnEng(input: ImageOcrInput): Promise<ImageOcrResult> {
    const worker = await this.getWorkerJpnEng();
    await worker.setParameters(this.defaultJpnEngParams());
    const {
      data: { text }
    } = await worker.recognize(input.imageBytes);
    return {
      text: text.trim(),
      engine: 'tesseract.js'
    };
  }

  private async runPartMeasurementDrawingDimensions(input: ImageOcrInput): Promise<ImageOcrResult> {
    const worker = await this.getWorkerEng();
    await worker.setParameters(this.partMeasurementDrawingParams());
    const {
      data: { text }
    } = await worker.recognize(input.imageBytes);
    return {
      text: text.trim(),
      engine: 'tesseract.js'
    };
  }

  private defaultJpnEngParams(): WorkerParams {
    return {
      tessedit_pageseg_mode: PSM.AUTO,
      user_defined_dpi: '300'
    };
  }

  private partMeasurementDrawingParams(): WorkerParams {
    return {
      tessedit_pageseg_mode: PSM.SPARSE_TEXT,
      tessedit_char_whitelist: DRAWING_DIMENSION_WHITELIST,
      user_defined_dpi: '300'
    };
  }

  private paramsForProfile(profile: ImageOcrInput['profile']): WorkerParams {
    switch (profile) {
      case 'partMeasurementDrawingDimensions':
        return this.partMeasurementDrawingParams();
      default:
        return this.defaultJpnEngParams();
    }
  }

  private extractWords(data: unknown): ImageOcrLayoutWord[] {
    const words = (data as { words?: unknown }).words;
    if (!Array.isArray(words)) {
      return [];
    }
    return words.flatMap((word): ImageOcrLayoutWord[] => {
      if (!word || typeof word !== 'object') return [];
      const w = word as {
        text?: unknown;
        confidence?: unknown;
        bbox?: { x0?: unknown; y0?: unknown; x1?: unknown; y1?: unknown };
      };
      const text = typeof w.text === 'string' ? w.text.trim() : '';
      const bbox = w.bbox;
      const x0 = Number(bbox?.x0);
      const y0 = Number(bbox?.y0);
      const x1 = Number(bbox?.x1);
      const y1 = Number(bbox?.y1);
      if (!text || !Number.isFinite(x0) || !Number.isFinite(y0) || !Number.isFinite(x1) || !Number.isFinite(y1)) {
        return [];
      }
      const confidence = Number(w.confidence);
      return [
        {
          text,
          confidence: Number.isFinite(confidence) ? confidence : null,
          bbox: { x0, y0, x1, y1 }
        }
      ];
    });
  }

  private getWorkerJpnEng(): Promise<Worker> {
    return this.getWorker('jpn+eng');
  }

  private getWorkerEng(): Promise<Worker> {
    return this.getWorker('eng');
  }

  /** 準備に失敗した Promise は持ち続けず、次の読み取りで作り直す。 */
  private getWorker(langs: string): Promise<Worker> {
    const cached = this.workers.get(langs);
    if (cached) return cached;
    const created = createReadyWorker(langs);
    this.workers.set(langs, created);
    created.catch(() => {
      if (this.workers.get(langs) === created) this.workers.delete(langs);
    });
    return created;
  }
}

/**
 * tesseract.js は言語データの読み込みに失敗しても createWorker の Promise を解決も reject もせず、
 * errorHandler が無いと捕まえられない例外を投げる。errorHandler から reject して、その読み取りだけの失敗にする。
 */
function createReadyWorker(langs: string): Promise<Worker> {
  return new Promise<Worker>((resolve, reject) => {
    createWorker(langs, undefined, {
      errorHandler: (error: unknown) =>
        reject(error instanceof Error ? error : new Error(`tesseract.js worker failed: ${String(error)}`))
    }).then(resolve, reject);
  });
}
