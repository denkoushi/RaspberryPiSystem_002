/** 棚の写真と棚卸の票読みで同じカメラを使い回すため、カメラの条件はここだけで作る */
export function isPortraitScreen(): boolean {
  const media = window.matchMedia?.('(orientation: portrait)');
  return media?.matches ?? window.innerHeight > window.innerWidth;
}

export function shelfPhotoCameraConstraints(portrait: boolean): MediaStreamConstraints {
  return {
    audio: false,
    video: {
      facingMode: 'environment',
      width: { ideal: portrait ? 960 : 1280 },
      height: { ideal: portrait ? 1280 : 960 },
      aspectRatio: { ideal: portrait ? 3 / 4 : 4 / 3 }
    }
  };
}

export const stocktakeCameraConstraints = (): MediaStreamConstraints => shelfPhotoCameraConstraints(isPortraitScreen());
