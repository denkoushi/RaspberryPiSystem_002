import { useQuery } from '@tanstack/react-query';

import { getViewerDataFromApp, getViewerDataFromServer, NATIVE_VIEWER_DATA_KEY } from '../../../api/domains/kiosk-viewer';
import { isHaizenNativeAvailable } from '../../../features/mobile-placement/haizenNative';

function viewerDataSource(native: boolean) {
  return {
    queryKey: native ? NATIVE_VIEWER_DATA_KEY : ['kiosk-viewer', 'server'],
    queryFn: native ? getViewerDataFromApp : getViewerDataFromServer
  };
}

/** In the app the saved file is read; in a plain browser the server is asked once. */
export function useViewerData(refetchOnMount = true) {
  const native = isHaizenNativeAvailable();
  return useQuery({
    ...viewerDataSource(native),
    staleTime: native ? 0 : Infinity,
    refetchInterval: native ? 60_000 : false,
    refetchOnMount,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false
  });
}

/** Observe the last successful read without starting another fetch. */
export function useViewerDataUpdatedAt() {
  return useQuery({
    ...viewerDataSource(isHaizenNativeAvailable()),
    enabled: false,
    notifyOnChangeProps: ['dataUpdatedAt']
  }).dataUpdatedAt;
}
