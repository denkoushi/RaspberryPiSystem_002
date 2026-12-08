import { useEffect, useState } from 'react';

import { resolveKioskDocumentPageImageUrl } from '../../api/domains/signage';
import { useProtectedImageBlobUrl } from '../../hooks/useProtectedImageBlobUrl';

import { isAssemblyProcedureImagePath } from './KioskDocumentPageImage';

export const DEFAULT_PROCEDURE_PAGE_ASPECT = 1 / 1.414;

export function useAssemblyProcedurePageSize(path: string | undefined) {
  const protectedPath = path && isAssemblyProcedureImagePath(path);
  const { blobUrl } = useProtectedImageBlobUrl(protectedPath ? path : null);
  const src = protectedPath ? blobUrl : path && resolveKioskDocumentPageImageUrl(path);
  const [measured, setMeasured] = useState<{ src: string; width: number; height: number }>();
  useEffect(() => {
    if (!src) return;
    const image = new Image();
    image.onload = () => {
      const { naturalWidth: width, naturalHeight: height } = image;
      if (width && height) setMeasured({ src, width, height });
    };
    image.src = src;
    return () => { image.onload = null; };
  }, [src]);
  return measured?.src === src ? measured : undefined;
}
