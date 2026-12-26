import type { BackupConfig } from './backup-config.js';
import { logger } from '../../lib/logger.js';
import { AdaptiveRateController } from './adaptive-rate-controller.js';
import { GmailRequestGateService } from './gmail-request-gate.service.js';

type CsvImportSchedule = NonNullable<BackupConfig['csvImports']>[number];

function hasCsvDashboardTarget(schedule: CsvImportSchedule): boolean {
  return Array.isArray(schedule.targets) && schedule.targets.some((target) => target.type === 'csvDashboards');
}

function isGmailProvider(schedule: CsvImportSchedule, fallbackProvider: BackupConfig['storage']['provider']): boolean {
  return (schedule.provider ?? fallbackProvider) === 'gmail';
}

/**
 * Gmail csvDashboards 取り込みを単一サイクルで調停するオーケストレータ。
 */
export class GmailImportOrchestrator {
  private running = false;
  private stopped = false;
  private config?: BackupConfig;
  private readonly waiting: Array<{ id: string; queuedAt: number }> = [];
  private readonly gate = new GmailRequestGateService();
  private readonly rateController = AdaptiveRateController.getInstance();

  constructor(
    private readonly deps: {
      runningImports?: Set<string>;
      executeSchedule: (params: {
        config: BackupConfig;
        importSchedule: CsvImportSchedule;
        isManual: boolean;
      }) => Promise<unknown>;
    }
  ) {}

  isRunning() {
    return this.running;
  }

  stop(discardWaiting = true) {
    this.stopped = true;
    if (discardWaiting) this.waiting.length = 0;
  }

  resume(config?: BackupConfig) {
    if (config) {
      this.config = config;
      this.stopped = false;
    }
    void this.drain();
  }

  async runCycle(params: { config: BackupConfig; triggerScheduleId: string; isManual: boolean }): Promise<void> {
    if (this.stopped) return;
    this.config = params.config;
    await this.enqueue(params.triggerScheduleId);
  }

  async enqueue(id: string) {
    if (!this.waiting.some(entry => entry.id === id)) this.waiting.push({ id, queuedAt: Date.now() });
    if (this.running || this.deps.runningImports?.has(id) || this.waiting.length > 1) {
      logger?.info({ triggerScheduleId: id }, '[GmailImportOrchestrator] Waiting for import turn');
    }
    await this.drain();
  }

  private async drain() {
    if (this.running) return;
    while (!this.stopped && this.config && this.waiting.length) {
      // A manual run of one id must not hold the others.
      const next = this.waiting.find(entry => !this.deps.runningImports?.has(entry.id));
      if (!next) return;
      const { id, queuedAt } = next;
      this.running = true;
      this.deps.runningImports?.add(id);
      try {
        const gateState = await this.gate.getStateSnapshot()
          .catch(() => ({ state: 'NORMAL', cooldownUntil: null, relockLevel: 0 }));
        const index = this.waiting.indexOf(next);
        if (this.stopped || index < 0) continue;
        this.waiting.splice(index, 1);
        const config = this.config;
        const triggerSchedule = config.csvImports?.find(schedule => schedule.id === id);
        if (!triggerSchedule?.enabled || !hasCsvDashboardTarget(triggerSchedule)
          || !isGmailProvider(triggerSchedule, config.storage.provider)) continue;
        logger?.info({
          triggerScheduleId: id, waitedMs: Date.now() - queuedAt,
          state: gateState.state, cooldownUntil: gateState.cooldownUntil, relockLevel: gateState.relockLevel,
          effectiveBatchSize: this.rateController.getBatchSize()
        }, '[GmailImportOrchestrator] Starting Gmail import cycle');
        await this.deps.executeSchedule({ config, importSchedule: triggerSchedule, isManual: false });
      } catch (err) {
        logger?.error({ err, triggerScheduleId: id }, '[GmailImportOrchestrator] Scheduled import failed');
      } finally {
        this.deps.runningImports?.delete(id);
        this.running = false;
      }
    }
  }
}
