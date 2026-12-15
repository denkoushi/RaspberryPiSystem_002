import { prisma } from '../lib/prisma.js';

/** Deletes assembly and torque-wrench test rows in foreign-key order. Shared by the torque integration tests. */
export async function resetAssemblyTorqueTables(): Promise<void> {
  await prisma.torqueWrenchUsageLeaseHistory.deleteMany({});
  await prisma.torqueWrenchUsageLease.deleteMany({});
  await prisma.assemblyTorqueAgentEvent.deleteMany({});
  await prisma.assemblyTorqueRecord.deleteMany({});
  await prisma.assemblyTorqueWrenchConfirmation.deleteMany({});
  await prisma.assemblyWorkSessionOperatorAccess.deleteMany({});
  await prisma.assemblyWorkUnitInvalidation.deleteMany({});
  await prisma.assemblyWorkSessionApproval.deleteMany({});
  await prisma.assemblyAreaRestartLog.deleteMany({});
  await prisma.assemblyCheckRecord.deleteMany({});
  await prisma.assemblyWorkSession.deleteMany({});
  await prisma.assemblyLotSerial.deleteMany({});
  await prisma.assemblyLot.deleteMany({});
  await prisma.assemblyFormalIdentifierAssignment.deleteMany({});
  await prisma.assemblyWorkUnitComposition.deleteMany({});
  await prisma.assemblyWorkUnit.deleteMany({});
  await prisma.assemblyTemplateBolt.deleteMany({});
  await prisma.assemblyTemplateArea.deleteMany({});
  await prisma.assemblyTemplate.deleteMany({});
  await prisma.assemblyProcedureDocumentPage.deleteMany({});
  await prisma.assemblyProcedureDocument.deleteMany({});
  await prisma.torqueWrenchSettingHistory.deleteMany({});
  await prisma.torqueWrenchCapabilityGroupModel.deleteMany({});
  await prisma.torqueWrenchCapabilityGroup.deleteMany({});
  await prisma.torqueWrenchProfile.deleteMany({});
  await prisma.torqueWrenchModel.deleteMany({});
  await prisma.inspectionRecord.deleteMany({});
  await prisma.measuringInstrument.deleteMany({});
  await prisma.clientDevice.deleteMany({});
  await prisma.user.deleteMany({});
}
