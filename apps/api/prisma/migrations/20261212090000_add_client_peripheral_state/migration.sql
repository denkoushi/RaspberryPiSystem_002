-- 端末の周辺機器(NFC・バーコード・トルク)のつながり状態。外れたときの通知を1回だけにするために保持する。
CREATE TABLE "ClientPeripheralState" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "agent" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "pendingState" TEXT,
    "pendingCount" INTEGER NOT NULL DEFAULT 0,
    "alertId" TEXT,
    "changedAt" TIMESTAMP(3) NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClientPeripheralState_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ClientPeripheralState_clientId_agent_key" ON "ClientPeripheralState"("clientId", "agent");
