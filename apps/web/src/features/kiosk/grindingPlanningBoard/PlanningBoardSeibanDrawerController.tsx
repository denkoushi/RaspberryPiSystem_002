import { forwardRef, useImperativeHandle, useState } from 'react';

import { useKioskGrindingPlanningBoardSeibanCandidates } from '../../../api/hooks';

import { usePlanningBoardOffline } from './offline/planningBoardOfflineContext';
import { useOfflineCandidates } from './offline/planningBoardOfflineQueries';
import { PlanningBoardSeibanDrawer } from './PlanningBoardSeibanDrawer';

import type { PlanningBoardSeibanDrawerProps } from './PlanningBoardSeibanDrawer';
import type { PlanningBoardPlant } from '../../../api/domains/production-schedule/grinding-planning-board';
import type { GrindingPlanningBoardCategory } from '@raspi-system/shared-types';
import type { Dispatch, SetStateAction } from 'react';

export type PlanningBoardSeibanDrawerHandle = {
  open: () => void;
  setRegistrationError: Dispatch<SetStateAction<string | null>>;
};

type Props = Omit<PlanningBoardSeibanDrawerProps,
  'isOpen' | 'onClose' | 'registrationError' | 'candidates' | 'candidatesToday' |
  'candidatesRangeStart' | 'candidatesRangeEnd' | 'candidatesLoading' | 'candidatesError' |
  'candidateScopeKey' | 'showCompletedCandidates' | 'onShowCompletedCandidatesChange'
> & { plant?: PlanningBoardPlant; category: GrindingPlanningBoardCategory };

export const PlanningBoardSeibanDrawerController = forwardRef<PlanningBoardSeibanDrawerHandle, Props>(
  function PlanningBoardSeibanDrawerController({ category, plant, ...props }, ref) {
    const offline = usePlanningBoardOffline();
    const [isOpen, setIsOpen] = useState(false);
    const [showCompletedCandidates, setShowCompletedCandidates] = useState(false);
    const [registrationError, setRegistrationError] = useState<string | null>(null);
    useImperativeHandle(ref, () => ({ open: () => setIsOpen(true), setRegistrationError }), []);

    const params = { plant, category, completionFilter: showCompletedCandidates ? 'all' as const : 'incomplete' as const };
    const offlineCandidates = useOfflineCandidates(params, { enabled: isOpen });
    const onlineCandidates = useKioskGrindingPlanningBoardSeibanCandidates(params, { enabled: isOpen && !offline.enabled });
    const candidateQuery = offline.enabled ? offlineCandidates : onlineCandidates;

    return (
      <PlanningBoardSeibanDrawer
        {...props}
        isOpen={isOpen}
        onClose={() => { setIsOpen(false); setRegistrationError(null); }}
        registrationError={registrationError}
        candidates={candidateQuery.data?.candidates}
        candidatesToday={candidateQuery.data?.today}
        candidatesRangeStart={candidateQuery.data?.rangeStart}
        candidatesRangeEnd={candidateQuery.data?.rangeEnd}
        candidatesLoading={candidateQuery.isLoading || candidateQuery.isFetching}
        candidatesError={candidateQuery.isError}
        candidateScopeKey={`${plant}:${category}`}
        showCompletedCandidates={showCompletedCandidates}
        onShowCompletedCandidatesChange={(value) => { if (!offline.frozen || offline.gate.attempt()) setShowCompletedCandidates(value); }}
      />
    );
  }
);
