ALTER TABLE "FinancialTransaction"
  ADD COLUMN "installmentNumber" INTEGER,
  ADD COLUMN "installmentCount" INTEGER,
  ADD CONSTRAINT "valid_installment" CHECK (
    ("installmentNumber" IS NULL AND "installmentCount" IS NULL) OR
    ("installmentNumber" IS NOT NULL AND "installmentCount" IS NOT NULL
     AND "orderId" IS NOT NULL AND "clientId" IS NOT NULL
     AND "type" = 'RECEIVABLE' AND "amount" > 0
     AND "installmentNumber" BETWEEN 1 AND "installmentCount"
     AND "installmentCount" BETWEEN 1 AND 24)
  );
CREATE UNIQUE INDEX "FinancialTransaction_orderId_installmentNumber_key"
  ON "FinancialTransaction" ("orderId", "installmentNumber");
