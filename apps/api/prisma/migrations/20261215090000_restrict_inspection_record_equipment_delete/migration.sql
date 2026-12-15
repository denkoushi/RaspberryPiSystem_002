ALTER TABLE "InspectionRecord"
  DROP CONSTRAINT "InspectionRecord_measuringInstrumentId_fkey",
  ADD CONSTRAINT "InspectionRecord_measuringInstrumentId_fkey"
    FOREIGN KEY ("measuringInstrumentId") REFERENCES "MeasuringInstrument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "InspectionRecord"
  DROP CONSTRAINT "InspectionRecord_inspectionItemId_fkey",
  ADD CONSTRAINT "InspectionRecord_inspectionItemId_fkey"
    FOREIGN KEY ("inspectionItemId") REFERENCES "InspectionItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "RiggingInspectionRecord"
  DROP CONSTRAINT "RiggingInspectionRecord_riggingGearId_fkey",
  ADD CONSTRAINT "RiggingInspectionRecord_riggingGearId_fkey"
    FOREIGN KEY ("riggingGearId") REFERENCES "RiggingGear"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
