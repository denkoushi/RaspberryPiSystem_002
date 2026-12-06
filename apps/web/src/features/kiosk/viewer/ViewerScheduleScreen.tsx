import { Route, Routes } from 'react-router-dom';

import { HaizenScheduleDetail } from '../../mobile-placement/haizen/HaizenScheduleDetail';
import { HaizenScheduleList } from '../../mobile-placement/haizen/HaizenScheduleList';

export default function ViewerScheduleScreen() {
  return <Routes>
    <Route path="/kiosk/mobile-placement/schedule-seibans/:fseiban" element={<HaizenScheduleDetail embedded />} />
    <Route path="*" element={<HaizenScheduleList embedded />} />
  </Routes>;
}
