-- AlterTable
ALTER TABLE "transactions" ADD COLUMN "scraper_job_id" UUID;

-- CreateIndex
CREATE INDEX "transactions_scraper_job_id_idx" ON "transactions"("scraper_job_id");

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_scraper_job_id_fkey" FOREIGN KEY ("scraper_job_id") REFERENCES "scraper_jobs"("id") ON DELETE SET NULL ON UPDATE CASCADE;
