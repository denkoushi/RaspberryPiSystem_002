// 「全画面クリック素材収集」の純粋ロジック(ブラウザを使わない部分)。
// 実行本体は scenarios/all-screens-click-capture.mjs。
import { createHash } from 'node:crypto';

export const DEFAULT_OPTIONS = Object.freeze({
  only: [],
  maxClicks: 10,
  maxScreens: null,
  openTimeoutMs: 30_000,
  clickTimeoutMs: 5_000,
  settleQuietMs: 600,
  baseUrl: null,
  outDir: null,
  help: false,
});

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/**
 * 安全ガード: 検証場(127.0.0.1)またはローカル開発環境(localhost / ::1)のみ許可する。
 * 本番 Pi5(LAN/Tailscale IP、.local、外部ホスト等)は起動時に拒否して止める。
 */
export function assertSafeTargetOrigin(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new Error('安全ガード: 接続先 URL が空のため停止しました');
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`安全ガード: 不正な接続先 URL のため停止しました: ${rawUrl.slice(0, 80)}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`安全ガード: http/https 以外の接続先は拒否します: ${parsed.protocol}`);
  }
  const host = parsed.hostname.toLowerCase();
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new Error(
      `安全ガード: 検証場またはローカル開発環境(127.0.0.1 / localhost / ::1)以外への接続は禁止されています(検出: ${host})`,
    );
  }
  return parsed.origin;
}

function parseNonNegativeInt(raw, flagName, min = 0) {
  if (raw == null || !/^\d+$/.test(String(raw))) {
    throw new Error(`${flagName} には ${min} 以上の整数を指定してください(入力: ${raw ?? 'なし'})`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min) {
    throw new Error(`${flagName} には ${min} 以上の整数を指定してください(入力: ${raw})`);
  }
  return value;
}

export function parseCliArgs(argv = [], env = {}) {
  const opts = {
    ...DEFAULT_OPTIONS,
    only: [],
    baseUrl: env.CLICK_CAPTURE_BASE_URL?.trim() || null,
    outDir: env.OUT_DIR?.trim() || null,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
      continue;
    }
    const nextValue = (name) => {
      if (i + 1 >= argv.length) throw new Error(`${name} の値がありません`);
      i += 1;
      return argv[i];
    };
    if (arg === '--only') {
      for (const part of nextValue('--only').split(',').map((s) => s.trim()).filter(Boolean)) opts.only.push(part);
    } else if (arg.startsWith('--only=')) {
      for (const part of arg.slice('--only='.length).split(',').map((s) => s.trim()).filter(Boolean)) opts.only.push(part);
    } else if (arg === '--max-clicks') {
      opts.maxClicks = parseNonNegativeInt(nextValue('--max-clicks'), '--max-clicks', 0);
    } else if (arg.startsWith('--max-clicks=')) {
      opts.maxClicks = parseNonNegativeInt(arg.slice('--max-clicks='.length), '--max-clicks', 0);
    } else if (arg === '--max-screens') {
      opts.maxScreens = parseNonNegativeInt(nextValue('--max-screens'), '--max-screens', 1);
    } else if (arg.startsWith('--max-screens=')) {
      opts.maxScreens = parseNonNegativeInt(arg.slice('--max-screens='.length), '--max-screens', 1);
    } else if (arg === '--open-timeout-ms') {
      opts.openTimeoutMs = parseNonNegativeInt(nextValue('--open-timeout-ms'), '--open-timeout-ms', 1000);
    } else if (arg.startsWith('--open-timeout-ms=')) {
      opts.openTimeoutMs = parseNonNegativeInt(arg.slice('--open-timeout-ms='.length), '--open-timeout-ms', 1000);
    } else if (arg === '--click-timeout-ms') {
      opts.clickTimeoutMs = parseNonNegativeInt(nextValue('--click-timeout-ms'), '--click-timeout-ms', 500);
    } else if (arg.startsWith('--click-timeout-ms=')) {
      opts.clickTimeoutMs = parseNonNegativeInt(arg.slice('--click-timeout-ms='.length), '--click-timeout-ms', 500);
    } else if (arg === '--base-url') {
      opts.baseUrl = nextValue('--base-url').trim();
    } else if (arg.startsWith('--base-url=')) {
      opts.baseUrl = arg.slice('--base-url='.length).trim();
    } else if (arg === '--out') {
      opts.outDir = nextValue('--out').trim();
    } else if (arg.startsWith('--out=')) {
      opts.outDir = arg.slice('--out='.length).trim();
    } else if (arg.startsWith('-')) {
      throw new Error(`不明なオプションです: ${arg}`);
    } else if (arg.trim()) {
      opts.only.push(arg.trim());
    }
  }

  if (opts.baseUrl) {
    opts.baseUrl = assertSafeTargetOrigin(opts.baseUrl);
  }
  return opts;
}

export function selectTargetScreens(screens, { only = [], maxScreens = null } = {}) {
  const filtered = screens.filter((s) => !only.length || only.some((pattern) => s.path.includes(pattern)));
  return maxScreens == null ? filtered : filtered.slice(0, maxScreens);
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 秘密の値・個人名を JSON/ログに出さないためのサニタイザ。
 * DB から読んだ社員名一覧(任意)と、パターンベースの伏字化を組み合わせる。
 */
export function createSanitizer({ names = [], secrets = [] } = {}) {
  const secretList = [...new Set(secrets.filter((s) => typeof s === 'string' && s.length >= 4))]
    .sort((a, b) => b.length - a.length);

  const nameSet = new Set();
  for (const raw of names) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim().replace(/\s+/g, ' ');
    if (trimmed.length >= 2) nameSet.add(trimmed);
    const compact = trimmed.replace(/\s+/g, '');
    if (compact.length >= 2) nameSet.add(compact);
  }
  const nameList = [...nameSet].sort((a, b) => b.length - a.length);
  const nameRegex = nameList.length
    ? new RegExp(nameList.map(escapeRegExp).join('|'), 'g')
    : null;

  return function sanitize(input, maxLen = 120) {
    if (input == null) return '';
    let text = String(input).replace(/\s+/g, ' ').trim();
    if (!text) return '';

    for (const secret of secretList) {
      text = text.split(secret).join('<redacted>');
    }
    text = text
      .replace(/\b(clientKey|apiKey|api_key|password|passwd|secret|token|authorization)\s*[:=]\s*[^\s&;,]+/gi, '$1=<redacted>')
      .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer <redacted>')
      .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '<redacted>')
      .replace(/\b[A-Fa-f0-9]{32,}\b/g, '<redacted>')
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '<email>')
      .replace(
        /(氏名|担当者|作業者|測定者|承認者|検査員|社員名)\s*[:：]\s*[^\s,、/()（）]{1,20}(?:\s+[^\s,、/()（）]{1,20})?/g,
        '$1: <person>',
      );

    if (nameRegex) {
      text = text.replace(nameRegex, '<person>');
    }
    if (text.length > maxLen) {
      text = `${text.slice(0, maxLen - 1)}…`;
    }
    return text;
  };
}

/** ファイル名用の安全な ASCII スラッグ(日本語や個人名を含めない) */
export function slugifySegment(text, fallback = 'item') {
  const ascii = String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36);
  if (ascii) return ascii;
  const hash = createHash('sha256').update(String(text ?? fallback)).digest('hex').slice(0, 6);
  return `${fallback}-${hash}`;
}

function isSafeHref(href) {
  if (!href) return true;
  const trimmed = String(href).trim();
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('/')) return true;
  if (/^(mailto:|tel:|javascript:)/i.test(trimmed)) return false;
  try {
    assertSafeTargetOrigin(trimmed);
    return true;
  } catch {
    return false;
  }
}

/**
 * 画面上の候補要素から、1回ずつ押す対象を最大 maxClicks 件選ぶ。
 * - 非表示・無効・外部リンクは除外
 * - 同じ (tag, role, label) の繰り返し(表の各行ボタン等)は最初の1件だけを採用
 */
export function pickClickTargets(candidates, maxClicks = DEFAULT_OPTIONS.maxClicks) {
  if (!maxClicks || maxClicks <= 0) return [];
  const picked = [];
  const seenLabels = new Set();

  for (const c of candidates) {
    if (!c || !c.visible || c.disabled) continue;
    if (!isSafeHref(c.href)) continue;
    const tag = String(c.tag ?? '').toLowerCase();
    const role = String(c.role ?? '').toLowerCase();
    const label = String(c.label ?? '').replace(/\s+/g, ' ').trim();
    if (label) {
      const dedupeKey = `${tag}|${role}|${label}`;
      if (seenLabels.has(dedupeKey)) continue;
      seenLabels.add(dedupeKey);
    }
    picked.push({
      candidateIndex: c.candidateIndex,
      tag,
      role: role || tag,
      label,
    });
    if (picked.length >= maxClicks) break;
  }
  return picked;
}

export function summarizeCapture(entries, { screensTargeted = 0, screensOpened = 0, screensSkippedNoData = 0 } = {}) {
  const clicks = entries.filter((e) => e.kind === 'click');
  return {
    screensTargeted,
    screensOpened,
    screensSkippedNoData,
    clicksAttempted: clicks.length,
    clicksWithErrors: clicks.filter((e) => e.hasError).length,
    imagesSaved: entries.filter((e) => Boolean(e.image)).length,
  };
}

export function formatUsage() {
  return [
    '使い方: site.sh [--site N] run all-screens-click-capture [オプション] [道の絞り込み…]',
    '  --only <文字>            対象画面の絞り込み(カンマ区切り・複数指定可。位置引数も同じ)',
    '  --max-clicks <N>         1画面あたりの最大クリック数(既定: 10、0 で初期表示のみ)',
    '  --max-screens <N>        対象画面の最大数(試し実行用。既定: 全対象)',
    '  --open-timeout-ms <N>    画面を開く待機上限ミリ秒(既定: 30000)',
    '  --click-timeout-ms <N>   1クリックあたりの上限ミリ秒(既定: 5000)',
    '  --base-url <URL>         ローカル開発環境向け URL(127.0.0.1 / localhost / ::1 のみ許可)',
    '  --out <dir>              保存先ディレクトリ(既定: OUT_DIR または /out)',
  ].join('\n');
}
