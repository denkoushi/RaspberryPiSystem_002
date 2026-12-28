import { createHash, randomUUID } from 'node:crypto';
import { access, mkdir, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
type LanguageHashes = Readonly<Record<string, string | undefined>>;
const LANGUAGE_SHA256: LanguageHashes = {
  eng: 'RbTLNGckrBd08cNvQvGCuIe82yjr5j5v/5CsQfP8/5E=',
  jpn: 'K2Pr+/FITeSgjOU7Ke+YocF2WKk8vTistmXX0xbQvog='
};

/**
 * tesseract.js による画像 OCR。
 * 用途別プロファイル（言語・PSM・whitelist）を切り替える。
 */
export class TesseractJsImageOcrAdapter implements ImageOcrPort, ImageOcrLayoutPort {
  private readonly workers = new Map<string, Promise<Worker>>();

  constructor(private readonly languageHashes: LanguageHashes = LANGUAGE_SHA256) {}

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
    const created = createReadyWorker(langs, this.languageHashes);
    this.workers.set(langs, created);
    created.catch(() => {
      if (this.workers.get(langs) === created) this.workers.delete(langs);
    });
    return created;
  }
}

/** tesseract.js が既定で取りに行く場所(LSTM のみの版)。版を固定し、中身は LANGUAGE_SHA256 で確かめる。 */
const languageDataUrl = (lang: string) =>
  `https://cdn.jsdelivr.net/npm/@tesseract.js-data/${lang}@1.0.0/4.0.0_best_int/${lang}.traineddata.gz`;
const LANGUAGE_DATA_TIMEOUT_MS = 60_000;

/**
 * 言語データを worker より先に手元へ置く。worker の中で取得に失敗すると、
 * tesseract.js はその worker を止める手段を返さず、失敗のたびに worker が残るため。
 */
async function ensureLanguageData(langs: string, hashes: LanguageHashes): Promise<string> {
  const dir = join(tmpdir(), 'tesseract-lang');
  await mkdir(dir, { recursive: true });
  await Promise.all(langs.split('+').map(async (lang) => {
    const expected = hashes[lang];
    if (!expected) throw new Error(`Missing OCR language data SHA-256: ${lang}`);
    const file = join(dir, `${lang}.traineddata`);
    if (await access(file).then(() => true, () => false)) return;
    const response = await fetch(languageDataUrl(lang), { signal: AbortSignal.timeout(LANGUAGE_DATA_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`OCR language data download failed: ${lang} HTTP ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (createHash('sha256').update(bytes).digest('base64') !== expected) {
      throw new Error(`OCR language data SHA-256 mismatch: ${lang}`);
    }
    // 書きかけのファイルを読まれないよう、別名で書いてから改名する
    const partial = `${file}.${randomUUID()}`;
    await writeFile(partial, bytes);
    await rename(partial, file);
  }));
  return dir;
}

/** errorHandler が無いと、準備の失敗で捕まえられない例外が飛び API ごと落ちる。その読み取りだけの失敗にする。 */
async function createReadyWorker(langs: string, hashes: LanguageHashes): Promise<Worker> {
  const cachePath = await ensureLanguageData(langs, hashes);
  return new Promise<Worker>((resolve, reject) => {
    const fail = (error: unknown) =>
      reject(error instanceof Error ? error : new Error(`tesseract.js worker failed: ${String(error)}`));
    createWorker(langs, undefined, { cachePath, errorHandler: fail }).then(resolve, fail);
  });
}
