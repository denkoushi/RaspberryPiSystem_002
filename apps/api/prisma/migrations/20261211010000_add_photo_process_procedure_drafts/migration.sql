CREATE TABLE "PhotoProcessProcedureDraft" (
    "id" TEXT NOT NULL,
    "partNumber" VARCHAR(200) NOT NULL,
    "documentId" TEXT NOT NULL,
    "steps" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PhotoProcessProcedureDraft_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PhotoProcessProcedureDraft_documentId_key" ON "PhotoProcessProcedureDraft"("documentId");

ALTER TABLE "PhotoProcessProcedureDraft" ADD CONSTRAINT "PhotoProcessProcedureDraft_documentId_fkey"
    FOREIGN KEY ("documentId") REFERENCES "AssemblyProcedureDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE;
