/**
 * 保存容量の管理。合計は 60 秒ごとに数え直す。
 * 上限に達したら新しいコマを断らず、古いコマから消して上限の 90% まで空ける。警告は 1 時間に 1 回(WatchCameraCapacity と同じ作り)。
 */
export class PalletTrackingCapacity {
  private total = 0;
  private refreshedAt = -Infinity;
  private refreshing: Promise<void> | undefined;
  private pruning: Promise<void> | undefined;
  private lastWarningAt = -Infinity;

  constructor(private readonly deps: {
    now: () => number; maxBytes: number; aggregate: () => Promise<number>; warn: (message: string) => void;
    /** 古いコマから少なくとも bytesToFree を消し、実際に消した量を返す */
    pruneOldest: (bytesToFree: number) => Promise<number>;
  }) {}

  async reserve(bytes: number): Promise<boolean> {
    const now = this.deps.now();
    if (now - this.refreshedAt >= 60_000) {
      this.refreshing ??= this.deps.aggregate().then((total) => {
        this.total = total; this.refreshedAt = now;
      }).finally(() => { this.refreshing = undefined; });
      await this.refreshing;
    }
    const { maxBytes } = this.deps;
    const full = this.total + bytes > maxBytes;
    if ((full || this.total + bytes > maxBytes * 0.8) && now - this.lastWarningAt >= 3600_000) {
      this.deps.warn(full ? 'Pallet tracking capacity limit reached; deleting the oldest frames' : 'Pallet tracking capacity exceeds 80%');
      this.lastWarningAt = now;
    }
    if (full) {
      this.pruning ??= this.deps.pruneOldest(this.total + bytes - maxBytes * 0.9).then((freed) => {
        this.total = Math.max(0, this.total - freed);
      }).finally(() => { this.pruning = undefined; });
      await this.pruning;
      if (this.total + bytes > maxBytes) return false;
    }
    this.total += bytes;
    return true;
  }

  release(bytes: number): void { this.total -= bytes; }
}
