ALTER TABLE "Product" ADD COLUMN "wholesalePrice" DECIMAL(12,2) CHECK ("wholesalePrice" >= 0),
  ADD COLUMN "packages" JSONB NOT NULL DEFAULT '{}';

ALTER TABLE "OrderItem" ADD COLUMN "packaging" TEXT NOT NULL DEFAULT 'UN',
  ADD COLUMN "unitsPerPackage" INTEGER NOT NULL DEFAULT 1 CHECK ("unitsPerPackage" > 0),
  ADD COLUMN "priceTier" TEXT NOT NULL DEFAULT 'RETAIL' CHECK ("priceTier" IN ('RETAIL', 'WHOLESALE'));

ALTER TABLE "PurchaseOrderItem" ADD COLUMN "packaging" TEXT NOT NULL DEFAULT 'UN',
  ADD COLUMN "unitsPerPackage" INTEGER NOT NULL DEFAULT 1 CHECK ("unitsPerPackage" > 0);

CREATE TABLE "OrderReversal" (
  "id" TEXT PRIMARY KEY,
  "orderId" TEXT NOT NULL UNIQUE REFERENCES "Order"("id") ON DELETE RESTRICT,
  "requestId" TEXT NOT NULL UNIQUE,
  "refundTitleId" TEXT UNIQUE REFERENCES "FinancialTransaction"("id") ON DELETE RESTRICT,
  "reason" TEXT NOT NULL,
  "externalReference" TEXT,
  "refundAmount" DECIMAL(12,2) NOT NULL CHECK ("refundAmount" >= 0),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdById" TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT
);
