// このファイルは scripts/deploy/generate_client_agent_catalog_ts.py が
// scripts/deploy/client-agent-catalog.json から作る。手で直さない。
export const TERMINAL_AGENTS = ['nfc', 'barcode', 'torque', 'hand'] as const;
export type TerminalAgent = (typeof TERMINAL_AGENTS)[number];
export const TERMINAL_AGENT_ADMIN_LABELS: Readonly<Record<TerminalAgent, string>> = { nfc: 'NFC', barcode: 'バーコード', torque: 'トルク', hand: '手認識' };
export const TERMINAL_AGENT_NOTICE_NAMES: Readonly<Record<TerminalAgent, string>> = { nfc: '社員証リーダー', barcode: 'バーコードリーダー', torque: 'トルク測定器', hand: '手認識カメラ' };
export const TERMINAL_AGENT_DISCONNECT_SIGNALS: Readonly<Record<TerminalAgent, string>> = { nfc: 'reader', barcode: 'reader', torque: 'runtime', hand: 'camera' };
export const TERMINAL_AGENTS_ALERTING_ON_DISCONNECT: readonly TerminalAgent[] = ['nfc', 'barcode'];
