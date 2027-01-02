/**
 * エリアやり直しより前の締付記録は、記録としては残すが、締付済みには数えない。
 * 完了した作業は、その時点で受け付けた結果のまま読む(過去の記録の見え方を変えない)。
 */
type Session = {
  status: string;
  template: { areas: readonly { id: string; bolts: readonly { id: string }[] }[] };
  restartLogs: readonly { areaId: string; createdAt: Date }[];
};

type TorqueRecord = { templateBoltId: string; createdAt: Date };

/** 記録順は、作業をロックした中で付く createdAt どうしで比べる(recordedAt はロック待ちの前の時刻)。 */
export function isSupersededByAreaRestart(session: Session, record: TorqueRecord): boolean {
  if (session.status === 'COMPLETED') return false;
  const area = session.template.areas.find((candidate) => candidate.bolts.some((bolt) => bolt.id === record.templateBoltId));
  return session.restartLogs.some((log) => log.areaId === area?.id && log.createdAt.getTime() >= record.createdAt.getTime());
}

export function acceptedOkRecords<T extends TorqueRecord & { accepted: boolean; judgement: string }>(
  session: Session & { torqueRecords: readonly T[] }
): T[] {
  return session.torqueRecords.filter(
    (record) => record.accepted && record.judgement === 'OK' && !isSupersededByAreaRestart(session, record)
  );
}
