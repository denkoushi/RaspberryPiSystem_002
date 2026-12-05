import { useEffect } from 'react';

import { getResolvedClientKey, setClientKeyHeader } from '../../api/http';

export function useKioskSessionBootstrap(pathname: string) {
  useEffect(() => {
    setClientKeyHeader(getResolvedClientKey());
  }, []);

  useEffect(() => {
    const path = pathname.replace(/\/$/, '');
    if (path.startsWith('/kiosk/')) {
      sessionStorage.setItem('kiosk-last-path', path);
    }
  }, [pathname]);
}
