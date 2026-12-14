/** 研削の計画ボードを先に作り直し終えた拠点を、ボードの外(業務チャットの前もって作る答え)へ知らせる口。 */
type GrindingWarmListener = (siteKey: string) => Promise<void>;

let listener: GrindingWarmListener | undefined;

export function setGrindingPlanningBoardWarmListener(next: GrindingWarmListener | undefined): void {
  listener = next;
}

export async function notifyGrindingPlanningBoardWarmed(siteKey: string): Promise<void> {
  await listener?.(siteKey);
}
