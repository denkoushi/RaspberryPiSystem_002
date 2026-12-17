import { useState } from 'react';

import { useProcedureManualsByPart, useWorkInstructionGroup, useWorkInstructionGroups } from '../../api/hooks';
import { Dialog } from '../../components/ui/Dialog';
import { WorkInstructionViewerDialog } from '../work-instructions/WorkInstructionViewerDialog';

export function JigInstructions({ part }: { part: string }) {
  const photos = useWorkInstructionGroups(part);
  const manuals = useProcedureManualsByPart(part);
  const [source, setSource] = useState<'段取写真' | '手順書' | null>(null);
  const [target, setTarget] = useState('');
  const processes = manuals.data?.processes ?? [];
  const options = source === '段取写真' ? photos.data?.map(g => g.shootingTarget) ?? [] : processes.map(p => p.processName);
  const selected = target || (options.length === 1 ? options[0] : '');
  const group = useWorkInstructionGroup(part, source === '段取写真' ? selected : '');
  const close = () => { setSource(null); setTarget(''); };

  return (
    <div className="mt-auto flex flex-wrap gap-2">
      <button className="jig-button" disabled={!photos.data?.length} onClick={() => setSource('段取写真')}>段取写真</button>
      <button className="jig-button" disabled={!processes.length} onClick={() => setSource('手順書')}>手順書</button>
      {(photos.isError || manuals.isError) && <span role="alert">資料を取得できません</span>}
      <Dialog isOpen={!!source && !selected} title={source ?? ''} onClose={close}>
        <div className="flex flex-wrap gap-2">
          {options.map(name => <button key={name} className="jig-button" onClick={() => setTarget(name)}>{name}</button>)}
          <button className="jig-button" onClick={close}>閉じる</button>
        </div>
      </Dialog>
      {source && selected && <WorkInstructionViewerDialog isOpen partNumber={part} shootingTarget={selected}
        group={group.data} isLoading={source === '段取写真' && group.isLoading}
        hasWorkInstruction={source === '段取写真'}
        manualSequence={source === '手順書' ? processes.find(p => p.processName === selected)?.sequence : undefined}
        errorMessage={group.isError ? '段取写真を取得できません' : undefined} onClose={close} />}
    </div>
  );
}
