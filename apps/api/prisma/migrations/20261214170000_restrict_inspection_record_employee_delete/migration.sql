ALTER TABLE "InspectionRecord"
  DROP CONSTRAINT "InspectionRecord_employeeId_fkey",
  ADD CONSTRAINT "InspectionRecord_employeeId_fkey"
    FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "RiggingInspectionRecord"
  DROP CONSTRAINT "RiggingInspectionRecord_employeeId_fkey",
  ADD CONSTRAINT "RiggingInspectionRecord_employeeId_fkey"
    FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
