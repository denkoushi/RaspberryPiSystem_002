/** 保存容量の予約。合計は 60 秒ごとに数え直し、80% と上限で警告を 1 時間に 1 回出す(WatchCameraCapacity と同じ作り)。 */
export class PalletTrackingCapacity {
  private total = 0;
  private refreshedAt = -Infinity;
  private refreshing: Promise<void> | undefined;
  private lastWarningAt = -Infinity;

  constructor(private readonly deps: {
    now: () => number; maxBytes: number; aggregate: () => Promise<number>; warn: (message: string) => void;
  }) {}

  async reserve(bytes: number): Promise<boolean> {
    const now = this.deps.now();
    if (now - this.refreshedAt >= 60_000) {
      this.refreshing ??= this.deps.aggregate().then((total) => {
        this.total = total; this.refreshedAt = now;
      }).finally(() => { this.refreshing = undefined; });
      await this.refreshing;
    }
    const full = this.total >= this.deps.maxBytes || this.total + bytes > this.deps.maxBytes;
    if ((full || this.total + bytes > this.deps.maxBytes * 0.8) && now - this.lastWarningAt >= 3600_000) {
      this.deps.warn(full ? 'Pallet tracking capacity limit reached' : 'Pallet tracking capacity exceeds 80%');
      this.lastWarningAt = now;
    }
    if (full) return false;
    this.total += bytes;
    return true;
  }

  release(bytes: number): void { this.total -= bytes; }
}
