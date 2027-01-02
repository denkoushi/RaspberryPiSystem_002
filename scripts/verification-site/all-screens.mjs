// 「全画面を開く点検」の行き先の表と判定(ブラウザを使わない部分)。開くのは scenarios/all-screens-review.mjs。
// App.tsx に画面を足したら、ここに行き先を足す(足し忘れは台本と単体テストが不合格にする)。

const TABLET = '/kiosk/viewer';
const KIOSK = '/kiosk';
const PM = `${KIOSK}/part-measurement`;
const SELF = `${PM}/self-inspection`;

// ---- 実在の ID の取り方 ----
// sql は1行目を使う。列の名前が道の :名前 を埋め、残りの列は query / history の state に入る(use で指定)
const LIVE_SESSION = `from "SelfInspectionSession" where "invalidatedAt" is null and "supersededAt" is null`;
const SESSION = { sql: `select id as "sessionId" ${LIVE_SESSION} order by ("completedAt" is null) desc, "updatedAt" desc, id limit 1` };
const REPORT = { sql: `select id as "reportId" from "SelfInspectionPaperReport" where "supersededAt" is null and "cancelledAt" is null order by "issuedAt" desc, id limit 1` };
const DRAWING = { sql: `select id as "templateId" from "PartMeasurementTemplate" where "isActive" and "visualTemplateId" is not null order by "updatedAt" desc, id limit 1` };
const DRAFT = (join = '') => ({ sql: `select s.id as "sheetId" from "PartMeasurementSheet" s ${join} where s.status = 'DRAFT' and s."invalidatedAt" is null and s."cancelledAt" is null order by s."updatedAt" desc, s.id limit 1` });
// 開始の画面は、進行中の検査と同じ値を query で渡す(サーバーはその検査を開き直す)。値が欠けると画面は「開始情報が不足」になるので、揃う行だけ使う
// 開き直せるのは、テンプレートが今も有効で、日程の資源と検査の資源が同じ検査だけ
const REOPENABLE = `exists(select 1 from "PartMeasurementTemplate" t where t.id = "SelfInspectionSession"."templateId" and t."isActive" and t."templateScope" = 'THREE_KEY' and t."visualTemplateId" is not null) and coalesce("scheduleResourceCd", "resourceCd") = "resourceCd"`;
const START = { use: 'query', sql: `select "templateId", "productNo", lower("processGroup"::text) as "processGroup", "resourceCd", "scheduleRowId", fseiban, fhincd, fhinmei, "machineName" ${LIVE_SESSION} and "completedAt" is null and "scheduleRowId" <> '' and fseiban <> '' and fhinmei <> '' and ${REOPENABLE} order by "updatedAt" desc, id limit 1` };
// テンプレートの選択・新規は、前の画面から受け取る値(history の state)が要る
const TEMPLATE_CONTEXT = { use: 'state', sql: `select "productNo", coalesce(fseiban, '-') as fseiban, fhincd, fhinmei, "resourceCd", lower("processGroup"::text) as "processGroup" ${LIVE_SESSION} order by "updatedAt" desc, id limit 1` };

const at = (dev, paths) => paths.map((p) => (typeof p === 'string' ? { path: p, dev } : { dev, ...p }));
const under = (base, names) => names.split(' ').map((n) => `${base}/${n}`);

export const SCREENS = [
  ...at('mac', ['/login']), // ログイン前に開くので先頭に置く
  ...at('mac', [
    '/admin', '/signage', '/signage-lite',
    ...under('/admin/tools', 'raspi-inventory dgx-resource inspection-items inspection-records torque-wrenches assembly-torque-override measuring-instrument-genres part-measurement-templates machines machines-uninspected history'),
    ...under('/admin', 'clients kiosk-settings security import stocktake data-boards production-schedule-settings pallet-machine-illustrations machine-signal jig-placement pallet-tracking-cameras local-llm placement-photos watch-camera photo-loan-label-reviews photo-gallery-seed kiosk-documents signage'),
    ...under('/admin/backup', 'targets config-history history restore'),
    '/admin/part-measurement/self-inspection-reviews', '/admin/gmail/config', '/admin/reports/loan-report',
  ]),
  ...at('aiwa', [
    TABLET,
    `${TABLET}/self-inspection`,
    { path: `${TABLET}/self-inspection/start`, ids: START, movesTo: `${TABLET}/self-inspection/sessions/` },
    { path: `${TABLET}/self-inspection/sessions/:sessionId`, ids: SESSION },
    `${TABLET}/self-inspection/record-approvals`,
    `${TABLET}/self-inspection/reduction`,
    { path: `${TABLET}/self-inspection/sessions/:sessionId/inspector`, ids: SESSION },
    { path: `${TABLET}/self-inspection/paper-reports/:reportId/print`, ids: REPORT },
    `${TABLET}/inspection-drawing`,
    { path: `${TABLET}/inspection-drawing/editor/:templateId?`, ids: DRAWING },
  ]),
  ...at('sendai01', [
    ...under(KIOSK, 'portal procedure-board tag inventory tag-desk photo call production-schedule purchase-order-lookup pallet-visualization documents part-measurement mobile-placement assembly rigging-analytics machine-signal pallet-tracking'),
    ...under(`${KIOSK}/inventory`, 'dashboard settings haizen haizen/verify-history haizen/trail haizen/materials'),
    `${KIOSK}/instruments/borrow`, `${KIOSK}/rigging/borrow`, `${KIOSK}/pallet-visualization/jig-placement`,
    ...under(`${KIOSK}/production-schedule`, 'manual-order leader-order-board progress-overview load-balancing due-management planning-board'),
    ...under(`${KIOSK}/mobile-placement`, 'scan-bench stocktake setup-photos schedule-seibans part-search shelf-master zero2w-status pallet-viz'),
    ...under(`${KIOSK}/assembly`, 'check-sheets arrival manuals manuals/photo-process-draft manuals/workshop training library record-approvals traceability templates/new'),
    { path: `${KIOSK}/procedure-board/:procedureId`, ids: { api: '/api/kiosk/procedure-boards/procedures', pick: (d) => d.procedures?.[0] && { procedureId: d.procedures[0].procedureId } } },
    { path: `${KIOSK}/mobile-placement/schedule-seibans/:fseiban`, ids: { api: '/api/mobile-placement/schedule-seibans', pick: (d) => d.seibans?.[0] && { fseiban: d.seibans[0].fseiban } } },
    { path: `${KIOSK}/assembly/check-sheets/:sheetId`, ids: { sql: `select id as "sheetId" from "AssemblyCheckSheet" order by "startedAt" desc, id limit 1` } },
    { path: `${KIOSK}/assembly/procedure-documents/:documentId/edit`, ids: { sql: `select id as "documentId" from "AssemblyProcedureDocument" where "isActive" order by "updatedAt" desc, id limit 1` } },
    { path: `${KIOSK}/assembly/templates/:templateId/edit`, ids: { sql: `select id as "templateId" from "AssemblyTemplate" where "isActive" order by "updatedAt" desc, id limit 1` } },
    { path: `${KIOSK}/assembly/work-sessions/:sessionId`, ids: { sql: `select id as "sessionId" from "AssemblyWorkSession" where status <> 'CANCELLED' order by "updatedAt" desc, id limit 1` } },
    SELF,
    { path: `${SELF}/work-instructions/edit`, ids: { use: 'query', sql: `select "partNumber", "shootingTarget" from "WorkInstructionRow" where "partNumber" <> '' and "shootingTarget" <> '' order by "updatedAt" desc limit 1` } },
    `${SELF}/record-approvals`, `${SELF}/reduction`,
    { path: `${SELF}/start`, ids: START, movesTo: `${SELF}/sessions/` },
    { path: `${SELF}/sessions/:sessionId`, ids: SESSION },
    { path: `${SELF}/sessions/:sessionId/inspector`, ids: SESSION },
    { path: `${PM}/edit/:sheetId`, ids: DRAFT() },
    { path: `${PM}/template/pick`, ids: TEMPLATE_CONTEXT },
    { path: `${PM}/template/new`, ids: TEMPLATE_CONTEXT },
    `${PM}/finalized`, `${PM}/inspection`, `${PM}/inspection/create`,
    { path: `${PM}/inspection/templates/:templateId/edit`, ids: DRAWING },
    { path: `${PM}/inspection/edit/:sheetId`, ids: DRAFT('join "PartMeasurementTemplate" t on t.id = s."templateId" and t."visualTemplateId" is not null') },
    { path: `${PM}/inspection/templates/:templateId/print`, ids: DRAWING },
    { path: `${PM}/inspection/paper-reports/:reportId/print`, ids: REPORT },
  ]),
];

// 検証場に無い物を使うので、ここでは確かめられない画面(2027-01-02 ユーザー決定)。開いて記録はするが、
// 結果に関係なく合否に数えず、名前と理由を出す。検証場に用意できたら行を消す
export const SITE_CANNOT = {
  '/admin/tools/dgx-resource': 'DGX を使う',
  '/admin/local-llm': 'DGX を使う',
  '/kiosk/pallet-visualization/jig-placement': 'カメラを使う',
  '/kiosk/procedure-board': '手順づくりを切ってある',
  '/kiosk/procedure-board/:procedureId': '手順づくりを切ってある',
  '/kiosk/assembly/procedure-documents/:documentId/edit': '要領書の添削を切ってある',
};

export const DEFAULT_OPEN_TIMEOUT_MS = 30_000;

/** 道の絞り込み(指定が空なら全画面、指定があれば部分一致) */
export function filterScreens(screens, only = []) {
  return screens.filter((s) => !only.length || only.some((o) => s.path.includes(o)));
}

/** 結果を、不合格と「検証場では確かめられない」に分ける */
export function splitFailures(results, cannot = SITE_CANNOT) {
  return { failed: results.filter((r) => r.reasons.length && !cannot[r.screen]), unverifiable: results.filter((r) => cannot[r.screen]) };
}

/** App.tsx の画面(coverage.mjs の readRoutes の結果)のうち、表に行き先が無いもの / 表にあるが画面一覧に無いもの */
export function compareScreens(routes, table = SCREENS) {
  const app = new Set(routes.filter((r) => r.kind === 'screen').map((r) => r.path));
  const known = new Set(table.map((s) => s.path));
  return { missing: [...app].filter((p) => !known.has(p)), stale: [...known].filter((p) => !app.has(p)) };
}

/** 道の :名前 を row の値で埋め、残りを query にする。省ける :名前? は、値が無ければ消す。埋まらなければ null */
export function screenUrl(path, row = {}, use) {
  const rest = { ...row };
  let unfilled = false;
  const url = path.replace(/\/:(\w+)(\?)?/g, (_, name, optional) => {
    const value = rest[name];
    delete rest[name];
    if (value) return `/${encodeURIComponent(value)}`;
    unfilled ||= !optional;
    return '';
  });
  if (unfilled) return null;
  const query = use === 'query' ? new URLSearchParams(Object.entries(rest).filter(([, v]) => v != null && v !== '')).toString() : '';
  return query ? `${url}?${query}` : url;
}

const ERROR_TEXT = /.{0,30}(画面を表示できませんでした|に失敗|失敗しました|エラーが発生|取得できません|読み込めません|表示できません|通信できません|開始情報が不足|指定されていません|権限がありません).{0,30}/;

/** サイネージの縮小画像は、予定の一覧が届くと画面がカードを作り直し、古い通信を自分で取り消す。失敗に数えない */
export function cancelledByScreen(path, errorText) {
  return errorText === 'net::ERR_ABORTED' && path.startsWith('/api/signage/switcher/thumbnail/');
}

const NAV_MOVED_TO_PREFIX = '移るはずの画面へ移らない';
const NAV_OTHER_SCREEN_PREFIX = '別の画面へ移った';

/** judge が返す「別の画面へ移った / 移るはずの画面へ移らない」理由かどうか */
export function isNavigationDeviation(reasons) {
  return reasons.some((r) => r.startsWith(NAV_OTHER_SCREEN_PREFIX) || r.startsWith(NAV_MOVED_TO_PREFIX));
}

/** 開いた画面の様子から、不合格の理由を並べる(空なら合格) */
export function judge({ expected, movesTo, actual, text, mainBlank, media, alerts, problems, timedOut }) {
  const reasons = [...problems];
  if (timedOut) reasons.push(`開き終わらない(${timedOut})`);
  // movesTo のある画面は、その下の1件(ID)へ移って合格。移らなければ不合格
  if (movesTo) {
    if (!actual.startsWith(movesTo) || !/^[^/]+$/.test(actual.slice(movesTo.length))) reasons.push(`${NAV_MOVED_TO_PREFIX}: ${actual}`);
  } else if (decodeURI(actual) !== decodeURI(expected)) reasons.push(`${NAV_OTHER_SCREEN_PREFIX}: ${actual}`);
  if ((!text.trim() && !media) || mainBlank) reasons.push('白い画面');
  for (const a of alerts) reasons.push(`エラー表示: ${a.replace(/\s+/g, ' ').slice(0, 120)}`);
  const hit = text.replace(/\s+/g, ' ').match(ERROR_TEXT);
  if (hit && !alerts.length) reasons.push(`エラー表示: ${hit[0].trim()}`);
  return reasons;
}
