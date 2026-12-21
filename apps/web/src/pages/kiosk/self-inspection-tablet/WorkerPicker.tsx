import { useMutation } from '@tanstack/react-query';
import { useMemo, useState } from 'react';

import { api, getResolvedClientKey, type SelfInspectionMeasurementActorAuthenticationDto } from '../../../api/client';
import { useKioskEmployees } from '../../../api/hooks';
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
  const workers = useMemo(() => {
    const department = plant === 'sendai' ? '仙台 製造部' : '製造部';
    const matches = employees.data?.filter(worker => worker.department === department && worker.section === '機械課');
    return matches?.length ? matches : employees.data;
  }, [employees.data, plant]);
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
