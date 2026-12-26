import { useEffect, useRef } from 'react';

/** 画面に居る間だけ true。離れた後に終わる通信の扱いを変えるために使う。 */
export function useMountedRef() {
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return mounted;
}
