CREATE TABLE "NetworkDevice" (
    "id" TEXT NOT NULL,
    "bssid" TEXT,
    "ssid" TEXT,
    "autoMaker" TEXT,
    "autoModel" TEXT,
    "autoSpec" TEXT,
    "modelNumber" TEXT,
    "deviceName" TEXT,
    "lastSeenAt" TIMESTAMP(3),
    "role" TEXT,
    "maker" TEXT,
    "model" TEXT,
    "spec" TEXT,
    "included" BOOLEAN NOT NULL DEFAULT true,
    CONSTRAINT "NetworkDevice_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "NetworkDevice_bssid_key" ON "NetworkDevice"("bssid");

CREATE TABLE "ClientInventory" (
    "clientId" TEXT NOT NULL,
    "body" TEXT,
    "cpu" TEXT,
    "memory" TEXT,
    "storage" TEXT,
    "storageType" TEXT,
    "capacity" TEXT,
    "manfid" TEXT,
    "bssid" TEXT,
    "frequency" INTEGER,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ClientInventory_pkey" PRIMARY KEY ("clientId"),
    CONSTRAINT "ClientInventory_bssid_fkey" FOREIGN KEY ("bssid")
        REFERENCES "NetworkDevice"("bssid") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "ClientInventory_bssid_idx" ON "ClientInventory"("bssid");
