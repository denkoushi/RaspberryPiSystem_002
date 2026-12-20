import { useState } from 'react';

import { resolveKioskDocumentPageImageUrl } from '../../api/domains/signage';
import { useProtectedImageBlobUrl } from '../../hooks/useProtectedImageBlobUrl';
import { invalidateKioskImageCache } from '../kiosk/offlineImageCache/kioskImageBlobLoader';
import { isKioskImageLocalCacheEnabled, isKioskPdfPageImagePath } from '../kiosk/offlineImageCache/kioskImageCachePolicy';

import type { ReactEventHandler, ReactNode } from 'react';

export function isAssemblyProcedureImagePath(imagePath: string): boolean {
  return imagePath.includes('/storage/assembly-procedure-images/');
}

export function usesProtectedPageImage(path: string): boolean {
  return isAssemblyProcedureImagePath(path) || (isKioskPdfPageImagePath(path) && isKioskImageLocalCacheEnabled());
}

type KioskDocumentPageImageProps = {
  pageUrl: string;
  alt?: string;
  className?: string;
  loadingFallback?: ReactNode;
  errorFallback?: ReactNode;
  onLoad?: ReactEventHandler<HTMLImageElement>;
};

export function KioskDocumentPageImage({
  pageUrl,
  alt = '',
  className,
  loadingFallback = null,
  errorFallback = null,
  onLoad
}: KioskDocumentPageImageProps) {
  const protectedPath = usesProtectedPageImage(pageUrl);
  const { blobUrl, error } = useProtectedImageBlobUrl(protectedPath ? pageUrl : null);

  const [decodeFailure, setDecodeFailure] = useState<{ pageUrl: string; blobUrl: string } | null>(null);
  const decodeFailed = decodeFailure?.pageUrl === pageUrl && (blobUrl === null || decodeFailure.blobUrl === blobUrl);

  if (protectedPath) {
    if (error || decodeFailed) {
      return <>{errorFallback ?? <p className="text-sm text-red-600">{error ?? '画像の読み込みに失敗しました'}</p>}</>;
    }
    if (!blobUrl) {
      return <>{loadingFallback}</>;
    }
    return (
      <img
        src={blobUrl}
        alt={alt}
        className={className}
        draggable={false}
        onLoad={onLoad}
        onError={() => {
          setDecodeFailure({ pageUrl, blobUrl });
          invalidateKioskImageCache(pageUrl);
        }}
      />
    );
  }

  return (
    <img
      src={resolveKioskDocumentPageImageUrl(pageUrl)}
      alt={alt}
      className={className}
      draggable={false}
      onLoad={onLoad}
    />
  );
}
