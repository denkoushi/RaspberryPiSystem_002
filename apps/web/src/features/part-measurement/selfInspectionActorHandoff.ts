/**
 * 測定画面と使用前点検画面の間で、測定者を引き継ぐ。画面の移動に付ける状態(history state)だけで運ぶ。
 * 点検でかざした社員証が測定者のタグと同じときだけ、戻った測定画面でその人のまま続ける。
 */
export type SelfInspectionActorHandoff = {
  authenticationId: string;
  employeeDisplayName: string;
  employeeTagUid: string;
  sessionId: string;
  mode: 'operator' | 'inspector';
};

const HANDOFF_KEY = 'selfInspectionActorHandoff';

export function sameEmployeeTagUid(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = a?.trim() ?? '';
  return left !== '' && left === (b?.trim() ?? '');
}

export function toSelfInspectionActorHandoffState(handoff: SelfInspectionActorHandoff) {
  return { [HANDOFF_KEY]: handoff };
}

/** 測定者のタグ番号が分かるときだけ、移動に付ける状態を作る。 */
export function buildSelfInspectionActorHandoffState(
  actor: { id: string; employeeDisplayName: string; employeeTagUid?: string | null } | null,
  target: { sessionId: string; mode: 'operator' | 'inspector' }
): ReturnType<typeof toSelfInspectionActorHandoffState> | undefined {
  const employeeTagUid = actor?.employeeTagUid?.trim();
  if (!actor || !actor.id || !employeeTagUid || !target.sessionId) return undefined;
  return toSelfInspectionActorHandoffState({
    authenticationId: actor.id,
    employeeDisplayName: actor.employeeDisplayName,
    employeeTagUid,
    sessionId: target.sessionId,
    mode: target.mode
  });
}

export function hasSelfInspectionActorHandoffState(state: unknown): boolean {
  return typeof state === 'object' && state !== null && HANDOFF_KEY in state;
}

export function readSelfInspectionActorHandoff(state: unknown): SelfInspectionActorHandoff | null {
  if (!hasSelfInspectionActorHandoffState(state)) return null;
  const value = (state as Record<string, unknown>)[HANDOFF_KEY] as Partial<SelfInspectionActorHandoff> | null;
  if (
    !value ||
    typeof value.authenticationId !== 'string' || !value.authenticationId ||
    typeof value.employeeDisplayName !== 'string' ||
    typeof value.employeeTagUid !== 'string' || !value.employeeTagUid ||
    typeof value.sessionId !== 'string' || !value.sessionId ||
    (value.mode !== 'operator' && value.mode !== 'inspector')
  ) {
    return null;
  }
  return value as SelfInspectionActorHandoff;
}

/** 検査の id・モード(・点検に渡した認証 id)が今の画面と一致するときだけ使える。 */
export function matchSelfInspectionActorHandoff(
  state: unknown,
  target: { sessionId: string; mode: 'operator' | 'inspector'; authenticationId?: string }
): SelfInspectionActorHandoff | null {
  const handoff = readSelfInspectionActorHandoff(state);
  if (!handoff || handoff.sessionId !== target.sessionId || handoff.mode !== target.mode) return null;
  if (target.authenticationId !== undefined && handoff.authenticationId !== target.authenticationId) return null;
  return handoff;
}

/** 点検で社員証をかざした人が測定者と同じときだけ、戻る移動に付ける状態を返す。番号の手入力(scannedTagUid なし)では引き継がない。 */
export function returnSelfInspectionActorHandoffState(
  state: unknown,
  target: { sessionId: string; mode: 'operator' | 'inspector'; authenticationId: string },
  employee: { scannedTagUid: string | null; submittedTagUid: string }
): ReturnType<typeof toSelfInspectionActorHandoffState> | undefined {
  const handoff = matchSelfInspectionActorHandoff(state, target);
  if (!handoff || !sameEmployeeTagUid(employee.scannedTagUid, employee.submittedTagUid)) return undefined;
  return sameEmployeeTagUid(handoff.employeeTagUid, employee.scannedTagUid)
    ? toSelfInspectionActorHandoffState(handoff)
    : undefined;
}
