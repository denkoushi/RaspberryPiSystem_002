-- CreateTable
CREATE TABLE "AssemblyProcedureDocumentReview" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "revisionRootId" TEXT NOT NULL,
    "editVersion" INTEGER NOT NULL,
    "scope" TEXT NOT NULL,
    "pageIndex" INTEGER NOT NULL,
    "elementId" TEXT,
    "promptVersion" TEXT NOT NULL,
    "knowledgeIds" JSONB NOT NULL,
    "modelInput" TEXT,
    "returnedCount" INTEGER NOT NULL,
    "rejected" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssemblyProcedureDocumentReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssemblyProcedureDocumentReviewItem" (
    "id" TEXT NOT NULL,
    "reviewId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "pageIndex" INTEGER NOT NULL,
    "elementId" TEXT NOT NULL,
    "elementTextHash" TEXT NOT NULL,
    "anchor" TEXT NOT NULL,
    "before" TEXT,
    "after" TEXT,
    "note" TEXT NOT NULL,
    "options" JSONB,

    CONSTRAINT "AssemblyProcedureDocumentReviewItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AssemblyProcedureDocumentReview_documentId_createdAt_idx" ON "AssemblyProcedureDocumentReview"("documentId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "AssemblyProcedureDocumentReviewItem_reviewId_position_key" ON "AssemblyProcedureDocumentReviewItem"("reviewId", "position");

-- AddForeignKey
ALTER TABLE "AssemblyProcedureDocumentReview" ADD CONSTRAINT "AssemblyProcedureDocumentReview_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "AssemblyProcedureDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssemblyProcedureDocumentReviewItem" ADD CONSTRAINT "AssemblyProcedureDocumentReviewItem_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "AssemblyProcedureDocumentReview"("id") ON DELETE CASCADE ON UPDATE CASCADE;
