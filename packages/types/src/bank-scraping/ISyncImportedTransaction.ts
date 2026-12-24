import type { ITransactionResponse } from "../transactions";

/** One transaction a sync inserted, for the sync details dialog. Mirrors are never listed. */
export interface ISyncImportedTransaction {
    id: string;
    description: string;
    /** UTC-midnight date. */
    transactionDate: Date;
    amount: number;
    currencyCode: string;
    type: ITransactionResponse["type"];
    transferDirection: ITransactionResponse["transferDirection"];
    deleted: boolean;
}
