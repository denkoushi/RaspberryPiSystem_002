CREATE TABLE "AssemblyProcedureDocumentMailDelivery" (
    "revisionRootId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AssemblyProcedureDocumentMailDelivery_pkey" PRIMARY KEY ("revisionRootId")
);
