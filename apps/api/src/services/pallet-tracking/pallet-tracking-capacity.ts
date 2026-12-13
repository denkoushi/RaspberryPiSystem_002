import { WatchCameraCapacity } from '../watch-camera/watch-camera-processor.js';

/**
 * 保存容量の管理(作りは WatchCameraCapacity と同じ)。
 * 上限に達したら新しいコマを断らず、古いコマから消して上限の 90% まで空ける。
 */
export class PalletTrackingCapacity extends WatchCameraCapacity {
  constructor(deps: {
    now: () => number; maxBytes: number; aggregate: () => Promise<number>; warn: (message: string) => void;
    /** 古いコマから少なくとも bytesToFree を消し、実際に消した量を返す */
    pruneOldest: (bytesToFree: number) => Promise<number>;
  }) {
    super({
      ...deps,
      messages: { full: 'Pallet tracking capacity limit reached; deleting the oldest frames', nearFull: 'Pallet tracking capacity exceeds 80%' },
    });
  }
}
