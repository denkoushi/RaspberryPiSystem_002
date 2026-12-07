import { useQuery } from '@tanstack/react-query';

import { getViewerDataFromApp, getViewerDataFromServer, NATIVE_VIEWER_DATA_KEY } from '../../../api/domains/kiosk-viewer';
import { isHaizenNativeAvailable } from '../../../features/mobile-placement/haizenNative';

/** In the app the saved file is read; in a plain browser the server is asked once. */
export function useViewerData(refetchOnMount = true) {
  const native = isHaizenNativeAvailable();
  return useQuery({
    queryKey: native ? NATIVE_VIEWER_DATA_KEY : ['kiosk-viewer', 'server'],
    queryFn: native ? getViewerDataFromApp : getViewerDataFromServer,
    staleTime: native ? 0 : Infinity,
    refetchInterval: native ? 60_000 : false,
    refetchOnMount,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false
  });
}
