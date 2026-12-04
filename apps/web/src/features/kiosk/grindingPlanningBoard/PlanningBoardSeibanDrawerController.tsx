import { forwardRef, useImperativeHandle, useState } from 'react';

import { useKioskGrindingPlanningBoardSeibanCandidates } from '../../../api/hooks';

import { usePlanningBoardOffline } from './offline/planningBoardOfflineContext';
import { useOfflineCandidates } from './offline/planningBoardOfflineQueries';
import { PlanningBoardSeibanDrawer } from './PlanningBoardSeibanDrawer';

import type { PlanningBoardSeibanDrawerProps } from './PlanningBoardSeibanDrawer';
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
> & { category: GrindingPlanningBoardCategory };

export const PlanningBoardSeibanDrawerController = forwardRef<PlanningBoardSeibanDrawerHandle, Props>(
  function PlanningBoardSeibanDrawerController({ category, ...props }, ref) {
    const offline = usePlanningBoardOffline();
    const [isOpen, setIsOpen] = useState(false);
    const [showCompletedCandidates, setShowCompletedCandidates] = useState(false);
    const [registrationError, setRegistrationError] = useState<string | null>(null);
    useImperativeHandle(ref, () => ({ open: () => setIsOpen(true), setRegistrationError }), []);

    const useCandidates = offline.enabled ? useOfflineCandidates : useKioskGrindingPlanningBoardSeibanCandidates;
    const candidateQuery = useCandidates({ category, completionFilter: showCompletedCandidates ? 'all' : 'incomplete' }, { enabled: isOpen });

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
        candidateScopeKey={category}
        showCompletedCandidates={showCompletedCandidates}
        onShowCompletedCandidatesChange={(value) => { if (!offline.frozen || offline.gate.attempt()) setShowCompletedCandidates(value); }}
      />
    );
  }
);
