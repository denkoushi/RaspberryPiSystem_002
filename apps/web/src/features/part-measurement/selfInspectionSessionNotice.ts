export type SelfInspectionSessionNoticeTone = 'amber' | 'red' | 'cyan' | 'neutral';

export type SelfInspectionSessionNotice = {
  message: string;
  tone: SelfInspectionSessionNoticeTone;
};

type Inputs = {
  actionError?: string | null;
  nfcMessage?: string | null;
  guideHint?: string | null;
  saveReason?: string | null;
  saveReasonIsOutOfTolerance?: boolean;
  /** 保存する変更が無いだけの理由。完了できない理由があるときは、そちらを先に出す。 */
  saveReasonIsNoChanges?: boolean;
  completeHint?: string | null;
};

/** Selects the single header notice without mutating or coupling the underlying workflow states. */
export function resolveSelfInspectionSessionNotice({
  actionError,
  nfcMessage,
  guideHint,
  saveReason,
  saveReasonIsOutOfTolerance = false,
  saveReasonIsNoChanges = false,
  completeHint
}: Inputs): SelfInspectionSessionNotice | null {
  if (actionError) return { message: actionError, tone: 'amber' };
  if (nfcMessage) return { message: nfcMessage, tone: 'amber' };
  if (guideHint) return { message: guideHint, tone: 'cyan' };
  if (saveReason && !(saveReasonIsNoChanges && completeHint)) {
    return { message: saveReason, tone: saveReasonIsOutOfTolerance ? 'red' : 'neutral' };
  }
  if (completeHint) return { message: completeHint, tone: 'cyan' };
  return null;
}
