import type { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';

type RowNoteUpsertInput = {
  csvDashboardId: string;
  csvDashboardRowId: string;
  note?: string;
  dueDate?: Date | null;
  processingType?: string | null;
};

type SeibanDueDateUpsertInput = {
  csvDashboardId: string;
  fseiban: string;
  dueDate: Date;
};

type PartProcessingTypeUpsertInput = {
  csvDashboardId: string;
  fhincd: string;
  processingType: string;
};

export const sharedScheduleFieldsRepository = {
  findRowNoteByRowId(csvDashboardRowId: string, client: Prisma.TransactionClient = prisma) {
    return client.productionScheduleRowNote.findUnique({
      where: { csvDashboardRowId }
    });
  },

  findRowNotesByRowIds(csvDashboardId: string, rowIds: string[]) {
    return prisma.productionScheduleRowNote.findMany({
      where: {
        csvDashboardId,
        csvDashboardRowId: { in: rowIds }
      },
      select: {
        csvDashboardRowId: true,
        processingType: true,
        dueDate: true
      }
    });
  },

  updateRowNoteFields(csvDashboardRowId: string, data: Pick<RowNoteUpsertInput, 'note' | 'dueDate' | 'processingType'>, client: Prisma.TransactionClient = prisma) {
    return client.productionScheduleRowNote.updateMany({
      where: { csvDashboardRowId },
      data
    });
  },

  upsertRowNote(input: RowNoteUpsertInput, client: Prisma.TransactionClient = prisma) {
    return client.productionScheduleRowNote.upsert({
      where: { csvDashboardRowId: input.csvDashboardRowId },
      create: {
        csvDashboardId: input.csvDashboardId,
        csvDashboardRowId: input.csvDashboardRowId,
        note: input.note ?? '',
        dueDate: input.dueDate ?? null,
        processingType: input.processingType ?? null
      },
      update: {
        note: input.note,
        dueDate: input.dueDate,
        processingType: input.processingType
      }
    });
  },

  findSeibanDueDate(csvDashboardId: string, fseiban: string, client: Prisma.TransactionClient = prisma) {
    return client.productionScheduleSeibanDueDate.findUnique({
      where: {
        csvDashboardId_fseiban: {
          csvDashboardId,
          fseiban
        }
      },
      select: { dueDate: true }
    });
  },

  deleteSeibanDueDate(csvDashboardId: string, fseiban: string, client: Prisma.TransactionClient = prisma) {
    return client.productionScheduleSeibanDueDate.deleteMany({
      where: {
        csvDashboardId,
        fseiban
      }
    });
  },

  upsertSeibanDueDate(input: SeibanDueDateUpsertInput, client: Prisma.TransactionClient = prisma) {
    return client.productionScheduleSeibanDueDate.upsert({
      where: {
        csvDashboardId_fseiban: {
          csvDashboardId: input.csvDashboardId,
          fseiban: input.fseiban
        }
      },
      create: {
        csvDashboardId: input.csvDashboardId,
        fseiban: input.fseiban,
        dueDate: input.dueDate
      },
      update: {
        dueDate: input.dueDate
      }
    });
  },

  deletePartProcessingType(csvDashboardId: string, fhincd: string, client: Prisma.TransactionClient = prisma) {
    return client.productionSchedulePartProcessingType.deleteMany({
      where: {
        csvDashboardId,
        fhincd
      }
    });
  },

  upsertPartProcessingType(input: PartProcessingTypeUpsertInput, client: Prisma.TransactionClient = prisma) {
    return client.productionSchedulePartProcessingType.upsert({
      where: {
        csvDashboardId_fhincd: {
          csvDashboardId: input.csvDashboardId,
          fhincd: input.fhincd
        }
      },
      create: {
        csvDashboardId: input.csvDashboardId,
        fhincd: input.fhincd,
        processingType: input.processingType
      },
      update: {
        processingType: input.processingType
      }
    });
  }
};
