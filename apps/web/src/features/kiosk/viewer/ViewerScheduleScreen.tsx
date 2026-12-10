import { Route, Routes, useMatch } from 'react-router-dom';

import { HaizenScheduleDetail } from '../../mobile-placement/haizen/HaizenScheduleDetail';
import { HaizenScheduleList } from '../../mobile-placement/haizen/HaizenScheduleList';

const detailPath = '/kiosk/mobile-placement/schedule-seibans/:fseiban';

export default function ViewerScheduleScreen() {
  // The list stays mounted under a seiban's page, so going back does not draw every row again.
  const detail = useMatch(detailPath) !== null;
  return <>
    <div hidden={detail} className={detail ? undefined : 'contents'}><HaizenScheduleList embedded /></div>
    <Routes>
      <Route path={detailPath} element={<HaizenScheduleDetail embedded />} />
      <Route path="*" element={null} />
    </Routes>
  </>;
}
