// このファイルは scripts/deploy/generate_client_agent_catalog_ts.py が
// scripts/deploy/client-agent-catalog.json から作る。手で直さない。
export const TERMINAL_AGENTS = ['nfc', 'barcode', 'torque'] as const;
export type TerminalAgent = (typeof TERMINAL_AGENTS)[number];
export const TERMINAL_AGENT_ADMIN_LABELS: Readonly<Record<TerminalAgent, string>> = { nfc: 'NFC', barcode: 'バーコード', torque: 'トルク' };
export const TERMINAL_AGENT_NOTICE_NAMES: Readonly<Record<TerminalAgent, string>> = { nfc: '社員証リーダー', barcode: 'バーコードリーダー', torque: 'トルク測定器' };
export const TERMINAL_AGENT_DISCONNECT_SIGNALS: Readonly<Record<TerminalAgent, string>> = { nfc: 'reader', barcode: 'reader', torque: 'runtime' };
export const TERMINAL_AGENTS_ALERTING_ON_DISCONNECT: readonly TerminalAgent[] = ['nfc', 'barcode'];
