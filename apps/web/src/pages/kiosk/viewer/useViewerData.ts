import { useQuery } from '@tanstack/react-query';

import { getViewerDataFromApp, getViewerDataFromServer } from '../../../api/domains/kiosk-viewer';
import { isHaizenNativeAvailable } from '../../../features/mobile-placement/haizenNative';

const isNative = isHaizenNativeAvailable;

/** In the app the saved file is read; in a plain browser the server is asked once. */
export function useViewerData(refetchOnMount = true) {
  const native = isNative();
  return useQuery({
    queryKey: ['kiosk-viewer', native ? 'native' : 'server'],
    queryFn: native ? getViewerDataFromApp : getViewerDataFromServer,
    staleTime: native ? 0 : Infinity,
    refetchInterval: native ? 60_000 : false,
    refetchOnMount,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false
  });
}
