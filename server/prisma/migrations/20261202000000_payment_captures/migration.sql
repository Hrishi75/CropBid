-- CreateEnum
CREATE TYPE "PaymentIssue" AS ENUM ('UNKNOWN_ORDER', 'DUPLICATE', 'ORDER_CLOSED', 'WRONG_AMOUNT');

-- CreateTable
CREATE TABLE "PaymentCapture" (
    "id" TEXT NOT NULL,
    "paymentAccount" TEXT NOT NULL,
    "providerPaymentId" TEXT NOT NULL,
    "providerOrderId" TEXT,
    "amountPaise" BIGINT NOT NULL,
    "currency" TEXT NOT NULL,
    "transactionId" TEXT,
    "retailPaymentId" TEXT,
    "walletId" TEXT,
    "issue" "PaymentIssue",
    "issueAmountPaise" BIGINT,
    "resolvedAt" TIMESTAMP(3),
    "resolvedById" TEXT,
    "resolutionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaymentCapture_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SellerPayment" (
    "id" TEXT NOT NULL,
    "transactionId" TEXT NOT NULL,
    "amountPaise" BIGINT NOT NULL,
    "reference" TEXT,
    "note" TEXT,
    "recordedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SellerPayment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PaymentCapture_issue_resolvedAt_createdAt_idx" ON "PaymentCapture"("issue", "resolvedAt", "createdAt");

-- CreateIndex
CREATE INDEX "PaymentCapture_transactionId_idx" ON "PaymentCapture"("transactionId");

-- CreateIndex
CREATE INDEX "PaymentCapture_retailPaymentId_idx" ON "PaymentCapture"("retailPaymentId");

-- CreateIndex
CREATE INDEX "PaymentCapture_walletId_idx" ON "PaymentCapture"("walletId");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentCapture_paymentAccount_providerPaymentId_key" ON "PaymentCapture"("paymentAccount", "providerPaymentId");

-- CreateIndex
CREATE UNIQUE INDEX "SellerPayment_transactionId_key" ON "SellerPayment"("transactionId");

-- AddForeignKey
ALTER TABLE "PaymentCapture" ADD CONSTRAINT "PaymentCapture_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "Transaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentCapture" ADD CONSTRAINT "PaymentCapture_retailPaymentId_fkey" FOREIGN KEY ("retailPaymentId") REFERENCES "RetailPayment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentCapture" ADD CONSTRAINT "PaymentCapture_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "Wallet"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SellerPayment" ADD CONSTRAINT "SellerPayment_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "Transaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
