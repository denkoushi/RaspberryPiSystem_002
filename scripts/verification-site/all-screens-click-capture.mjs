// 「全画面クリック素材収集」の純粋ロジック(ブラウザを使わない部分)。
// 実行本体は scenarios/all-screens-click-capture.mjs。
import { createHash } from 'node:crypto';
import { DEFAULT_OPEN_TIMEOUT_MS, filterScreens } from './all-screens.mjs';

export const DEFAULT_OPTIONS = Object.freeze({
  only: [],
  startScreen: 1,
  maxClicks: 10,
  maxScreens: null,
  openTimeoutMs: DEFAULT_OPEN_TIMEOUT_MS,
  clickTimeoutMs: 5_000,
  settleQuietMs: 600,
  baseUrl: null,
  help: false,
});

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/**
 * 安全ガード: 検証場(127.0.0.1)またはローカル開発環境(localhost / ::1)のみ許可する。
 * 本番 Pi5(LAN/Tailscale IP、.local、外部ホスト、認証情報付き URL 等)は起動時に拒否して止める。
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
  if (parsed.username || parsed.password) {
    throw new Error('安全ガード: 認証情報を含む URL は拒否します');
  }
  const host = parsed.hostname.toLowerCase();
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new Error(
      `安全ガード: 検証場またはローカル開発環境(127.0.0.1 / localhost / ::1)以外への接続は禁止されています(検出: ${host})`,
    );
  }
  return parsed.origin;
}

/**
 * 安全ガード: 接続先が安全なローカル環境であり、かつ起動時の origin と完全一致(スキーム・ホスト・ポート一致)することを保証する。
 */
export function assertSameSafeOrigin(rawUrl, expectedOrigin) {
  const safeExpected = assertSafeTargetOrigin(expectedOrigin);
  const safeActual = assertSafeTargetOrigin(rawUrl);
  if (safeActual !== safeExpected) {
    throw new Error(
      `安全ガード: 許可された接続先(${safeExpected})以外への遷移・通信は禁止されています(検出: ${safeActual})`,
    );
  }
  return safeActual;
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
    } else if (arg === '--start-screen') {
      opts.startScreen = parseNonNegativeInt(nextValue('--start-screen'), '--start-screen', 1);
    } else if (arg.startsWith('--start-screen=')) {
      opts.startScreen = parseNonNegativeInt(arg.slice('--start-screen='.length), '--start-screen', 1);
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

export function selectTargetScreens(screens, { only = [], startScreen = 1, maxScreens = null } = {}) {
  const filtered = filterScreens(screens, only);
  const startIdx = Math.max(0, startScreen - 1);
  return maxScreens == null ? filtered.slice(startIdx) : filtered.slice(startIdx, startIdx + maxScreens);
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * テキスト・画面の両方で使う伏字ルール(単一の正本)。
 * 各要素は [RegExp.source, RegExp.flags, replacement]。
 * 順序重要: Bearer/Basic は authorization: Bearer ... の値を先に伏せるため key=value より前に置く。
 */
const SECRET_KEY_PATTERN = '["\']?\\b(?:x-client-key|clientKey|apiKey|api_key|password|passwd|secret|token|authorization|cookie)\\b["\']?\\s*[:=]\\s*';

export const REDACTION_RULES = Object.freeze([
  ['\\b(Bearer|Basic)\\s+[^\\s"\'&;,}]+', 'gi', '$1 <redacted>'],
  [`(${SECRET_KEY_PATTERN})"(?:\\\\.|[^"\\\\])*"`, 'gi', '$1"<redacted>"'],
  [`(${SECRET_KEY_PATTERN})'(?:\\\\.|[^'\\\\])*'`, 'gi', "$1'<redacted>'"],
  [`(${SECRET_KEY_PATTERN})[^\\s&;,"'}\\]]+`, 'gi', '$1<redacted>'],
  ['\\bclient-key-[A-Za-z0-9_-]+\\b', 'gi', '<redacted>'],
  ['\\beyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\b', 'g', '<redacted>'],
  ['\\b[A-Fa-f0-9]{32,}\\b', 'g', '<redacted>'],
  ['[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}', 'gi', '<email>'],
  ['(氏名|担当者|作業者|測定者|承認者|検査員|社員名)\\s*[:：]\\s*[^\\s,、/()（）]{1,20}(?:\\s+[^\\s,、/()（）]{1,20})?', 'g', '$1: <person>'],
]);

const COMPILED_REDACTION_RULES = REDACTION_RULES.map(([source, flags, replacement]) => [new RegExp(source, flags), replacement]);

/** 伏字対象リスト(秘密値・社員名とその空白除去版)を長い順に正規化する */
export function buildRedactionLists({ names = [], secrets = [] } = {}) {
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
  return { secretList, nameList };
}

/**
 * 秘密の値・個人名を JSON/ログに出さないためのサニタイザ。
 * DB から読んだ社員名一覧(任意)と、REDACTION_RULES を組み合わせる。
 */
export function createSanitizer({ names = [], secrets = [] } = {}) {
  const { secretList, nameList } = buildRedactionLists({ names, secrets });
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
    for (const [regex, replacement] of COMPILED_REDACTION_RULES) {
      text = text.replace(regex, replacement);
    }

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

/**
 * href が安全な同一ローカル遷移かを検証する。
 * プロトコル相対(//example.com)・バックスラッシュ(\\example.com)・mailto/tel/javascript/data/外部ホストは拒否する。
 */
export function isSafeHref(href, baseOrigin = 'http://127.0.0.1') {
  if (!href) return true;
  const trimmed = String(href).trim();
  if (!trimmed || trimmed.startsWith('#')) return true;
  if (trimmed.startsWith('//') || trimmed.startsWith('\\\\')) return false;
  if (/^(mailto:|tel:|javascript:|data:|blob:|file:)/i.test(trimmed)) return false;
  try {
    const resolved = new URL(trimmed, baseOrigin);
    assertSameSafeOrigin(resolved.href, baseOrigin);
    return true;
  } catch {
    return false;
  }
}

const normalizeCandidate = (c) => ({
  candidateIndex: c.candidateIndex,
  tag: String(c.tag ?? '').toLowerCase(),
  role: String(c.role ?? c.tag ?? '').toLowerCase(),
  label: String(c.label ?? '').replace(/\s+/g, ' ').trim(),
  href: String(c.href ?? '').trim(),
});

/**
 * 画面上の候補要素から、1回ずつ押す対象を最大 maxClicks 件選ぶ。
 * - 非表示・無効・外部リンクは除外
 * - 同じ (tag, role, label) の繰り返し(表の各行ボタン等)は最初の1件だけを採用
 */
export function pickClickTargets(candidates, maxClicks = DEFAULT_OPTIONS.maxClicks, baseOrigin = 'http://127.0.0.1') {
  if (!maxClicks || maxClicks <= 0) return [];
  const picked = [];
  const seenLabels = new Set();

  for (const c of candidates) {
    if (!c || !c.visible || c.disabled) continue;
    if (!isSafeHref(c.href, baseOrigin)) continue;
    const norm = normalizeCandidate(c);
    if (norm.label) {
      const dedupeKey = `${norm.tag}|${norm.role}|${norm.label}`;
      if (seenLabels.has(dedupeKey)) continue;
      seenLabels.add(dedupeKey);
    }
    picked.push(norm);
    if (picked.length >= maxClicks) break;
  }
  return picked;
}

/**
 * 押下直前に現在の画面候補と対象要素を照合し、安全な一致要素の candidateIndex を返す。
 * 順番ずれ・要素消滅・非表示化・無効化・外部リンク化があれば null を返し誤押下を防ぐ。
 */
export function matchClickTarget(currentCandidates, target, baseOrigin = 'http://127.0.0.1') {
  const isSame = (c) => {
    if (!c || !c.visible || c.disabled) return false;
    if (!isSafeHref(c.href, baseOrigin)) return false;
    const norm = normalizeCandidate(c);
    return (
      norm.tag === target.tag &&
      norm.role === target.role &&
      norm.label === target.label &&
      norm.href === (target.href ?? '')
    );
  };
  const atIndex = currentCandidates.find((c) => c?.candidateIndex === target.candidateIndex);
  if (atIndex && isSame(atIndex)) return atIndex.candidateIndex;
  // ラベルが空の要素は位置が変わると別要素と区別できないため、元の順番のみ許可する
  if (!target.label) return null;
  const fallback = currentCandidates.find(isSame);
  return fallback ? fallback.candidateIndex : null;
}

export function summarizeCapture(entries, { screensTargeted = 0, screensOpened = 0, screensSkippedNoData = 0 } = {}) {
  const clicks = entries.filter((e) => e.kind === 'click');
  const attempted = clicks.filter((e) => !e.skipped);
  return {
    screensTargeted,
    screensOpened,
    screensSkippedNoData,
    clicksAttempted: attempted.length,
    clicksSkipped: clicks.length - attempted.length,
    clicksWithErrors: attempted.filter((e) => e.hasError).length,
    imagesSaved: entries.filter((e) => Boolean(e.image)).length,
  };
}

export function formatUsage() {
  return [
    '使い方: site.sh [--site N] run all-screens-click-capture [オプション] [道の絞り込み…]',
    '  --only <文字>            対象画面の絞り込み(カンマ区切り・複数指定可。位置引数も同じ)',
    '  --start-screen <N>       開始する画面番号(1始まり。20分上限で分割実行する用、既定: 1)',
    '  --max-clicks <N>         1画面あたりの最大クリック数(既定: 10、0 で初期表示のみ)',
    '  --max-screens <N>        対象画面の最大数(試し実行・分割実行用。既定: 全対象)',
    '  --open-timeout-ms <N>    画面を開く待機上限ミリ秒(既定: 30000)',
    '  --click-timeout-ms <N>   1クリックあたりの上限ミリ秒(既定: 5000)',
    '  --base-url <URL>         ローカル開発環境向け URL(127.0.0.1 / localhost / ::1 のみ許可)',
    '  保存先: 環境変数 OUT_DIR(既定: /out) の click-capture/ 以下',
  ].join('\n');
}
