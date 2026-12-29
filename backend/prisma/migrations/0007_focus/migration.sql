CREATE TABLE "FiscalTransmission" (
"id" TEXT PRIMARY KEY, "orderId" TEXT NOT NULL REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
"environment" TEXT NOT NULL CHECK ("environment" IN ('test','production')),
"model" TEXT NOT NULL CHECK ("model" IN ('nfe','nfce')),
"issuer" TEXT NOT NULL, "reference" TEXT NOT NULL UNIQUE,
"status" TEXT NOT NULL CHECK ("status" IN ('PROCESSING','AUTHORIZED','CANCELLED','REJECTED','UNKNOWN','NOT_FOUND','DENIED')),
"message" TEXT, "payload" JSONB NOT NULL, "accessKey" TEXT, "protocol" TEXT,
"xml" TEXT, "cancellationXml" TEXT, "danfePath" TEXT, "lease" TEXT, "leaseUntil" TIMESTAMP(3),
"createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
UNIQUE ("orderId","environment"), UNIQUE ("environment","accessKey"),
CHECK ("status" NOT IN ('AUTHORIZED','CANCELLED') OR ("accessKey" IS NOT NULL AND "xml" IS NOT NULL AND "protocol" IS NOT NULL)),
CHECK ("status" <> 'CANCELLED' OR "cancellationXml" IS NOT NULL)
);
CREATE INDEX "FiscalTransmission_issuer_environment_model_status_idx" ON "FiscalTransmission"("issuer","environment","model","status");
