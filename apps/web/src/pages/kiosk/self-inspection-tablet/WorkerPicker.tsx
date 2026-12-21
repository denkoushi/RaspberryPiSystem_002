import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';

import { api, getResolvedClientKey, type SelfInspectionMeasurementActorAuthenticationDto } from '../../../api/client';
import { useKioskEmployees } from '../../../api/hooks';
import { KIOSK_PLANT_NAMES } from '../../../features/kiosk/plant/plantNames';
import { useKioskPlant } from '../../../features/kiosk/plant/useKioskPlant';
import { getApiErrorMessage } from '../../../api/errors';

import './tabletInspection.css';

type Authentication = SelfInspectionMeasurementActorAuthenticationDto;

export function WorkerPicker(props: {
  sessionId: string;
  inspector?: boolean;
  onAuthenticated: (authentication: Authentication) => void;
} | {
  onSelect: (worker: { id: string; displayName: string }) => void;
  pending?: boolean;
  onCancel?: () => void;
}) {
  const [plant] = useKioskPlant();
  const inline = 'onSelect' in props;
  const inspector = !inline && props.inspector;
  const label = inspector ? '検査員' : '作業者';
  const [open, setOpen] = useState(true);
  const clientKey = getResolvedClientKey();
  const employees = useKioskEmployees(clientKey);
  const workers = employees.data?.filter(worker => {
    if (!inline && !inspector) return true;
    const department = worker.department ?? '';
    const section = worker.section?.trim() || department;
    const affiliation = department + section;
    return section.includes('機械課') &&
      (!/三島|仙台/.test(affiliation) || affiliation.includes(KIOSK_PLANT_NAMES[plant]));
  });
  const confirm = useMutation({
    mutationFn: async (employeeId: string) => {
      if (inline) throw new Error('測定セッションが必要です');
      const { data } = await api.post<{ authentication: Authentication }>(
        `/part-measurement/self-inspection/sessions/${props.sessionId}/measurement-actor-name-authentications`,
        inspector ? { employeeId, measurementMode: 'inspector' } : { employeeId }
      );
      return data.authentication;
    }
  });
  const choices = <div className={`grid grid-cols-3 gap-2 overflow-y-auto ${inline ? 'max-h-[40vh]' : ''}`}>
    {workers?.map(worker => <button type="button" className="tsi-btn text-white" key={worker.id}
      disabled={inline ? props.pending : confirm.isPending}
      onClick={() => inline ? props.onSelect(worker) : confirm.mutate(worker.id, { onSuccess: props.onAuthenticated })}>
      {worker.displayName}
    </button>)}
  </div>;
  if (inline) return <div className="grid gap-2">
    {choices}
    {props.onCancel && <button type="button" className="tsi-btn" disabled={props.pending} onClick={props.onCancel}>やめる</button>}
  </div>;
  return <div className="tsi-gate">
    <div>
      <button className="text-lg font-bold text-cyan-200" aria-expanded={open} onClick={() => setOpen(!open)}>{label}</button>
      {confirm.isError && <p role="alert">{getApiErrorMessage(confirm.error, `${label}の確認に失敗しました。`, { responseOnly: true })}</p>}
      {open && choices}
    </div>
  </div>;
}
