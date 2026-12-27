-- DropForeignKey
ALTER TABLE "auto_sync_grants" DROP CONSTRAINT "auto_sync_grants_push_subscription_id_fkey";

-- AlterTable
ALTER TABLE "auto_sync_grants" ALTER COLUMN "push_subscription_id" DROP NOT NULL;

-- AddForeignKey
ALTER TABLE "auto_sync_grants" ADD CONSTRAINT "auto_sync_grants_push_subscription_id_fkey" FOREIGN KEY ("push_subscription_id") REFERENCES "push_subscriptions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
