import cron from 'node-cron';
import { logger } from '../../lib/logger.js';
import { runPlanningBoardMountAutoCompletion } from './grinding-planning-board/mount-auto-completion.js';

let task: cron.ScheduledTask | undefined;
let active: Promise<void> | undefined;

export const planningBoardMountAutoCompletionScheduler = {
  start(): void {
    task ??= cron.schedule('* * * * *', () => {
      active ??= runPlanningBoardMountAutoCompletion()
        .catch((error) => logger.error({ err: error }, 'Planning board mount scheduler tick failed'))
        .finally(() => { active = undefined; });
    });
  },
  async stop(): Promise<void> {
    task?.stop();
    task = undefined;
    await active;
  }
};
