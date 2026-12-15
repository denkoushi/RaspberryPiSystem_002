ALTER TABLE "OrderPlacementEvent"
    ADD COLUMN "suggested_shelf_codes" JSONB,
    ADD COLUMN "picked_via" TEXT,
    ADD COLUMN "pick_ms" INTEGER;
