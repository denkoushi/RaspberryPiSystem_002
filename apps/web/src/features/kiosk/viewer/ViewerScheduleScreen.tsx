import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { Route, Routes, useMatch } from 'react-router-dom';

import { scheduleSeibanQueryKey } from '../../../api/hooks/schedule-seibans';
import { HaizenScheduleDetail } from '../../mobile-placement/haizen/HaizenScheduleDetail';
import { HaizenScheduleList } from '../../mobile-placement/haizen/HaizenScheduleList';
import { scheduleDetailRoute } from '../../mobile-placement/haizen/scheduleDisplay';

export default function ViewerScheduleScreen() {
  // The list stays mounted under a seiban's page, so going back does not draw every row again.
  const detail = useMatch(scheduleDetailRoute) !== null;
  const client = useQueryClient();
  const wasDetail = useRef(detail);
  useEffect(() => {
    // Read the list again on the way back, as it was when the list was mounted anew.
    if (wasDetail.current && !detail) void client.invalidateQueries({ queryKey: scheduleSeibanQueryKey });
    wasDetail.current = detail;
  }, [detail, client]);
  return <>
    <div hidden={detail} className={detail ? undefined : 'contents'}><HaizenScheduleList embedded /></div>
    <Routes>
      <Route path={scheduleDetailRoute} element={<HaizenScheduleDetail embedded />} />
      <Route path="*" element={null} />
    </Routes>
  </>;
}
