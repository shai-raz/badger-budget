import axios, { type AxiosInstance, AxiosError, type InternalAxiosRequestConfig } from "axios";
import type {
    ITransactionResponse,
    IUpdateAccount,
    IUpdateTransaction,
    ICreateTransaction,
    ITransactionListParams,
    ITransactionSummaryParams,
    ITransactionsSummaryResponse,
    ITransactionCategoryFacetParams,
    ITransactionCategoryFacetsResponse,
    ITransactionAccountFacetParams,
    ITransactionAccountFacetsResponse,
    ITransactionTypeFacetParams,
    ITransactionTypeFacetsResponse,
    PaginatedResponse,
    ITransactionAttachmentResponse,
    IAttachmentUrlResponse,
    IRenameTransactionAttachment,
    DeleteCategoryOptions,
    CategoryUsageResponse,
    CreateCategoryDto,
    UpdateCategoryDto,
    ICardPayoffPattern,
    ICashWithdrawalPattern,
    ICreateCardPayoffPattern,
    ISyncPinStatus,
    ISyncPasskey,
    IRegisterSyncPasskey,
    IScraperConnectionResponse,
    ICreateScraperConnection,
    IUpdateScraperConnection,
    ISyncJob,
    ISyncJobPage,
    ISyncImportedTransaction,
    IAutoSyncState,
    IAutoSyncStatus,
    IEnableAutoSync,
    IAttachAutoSync,
    IUpdateAutoSyncSchedule,
    SpendingReport,
    MonthlySpending,
    ReportCompareMode,
    IAccountResponse,
    IUpdateLedgerBalance,
    ILedgerBalanceUpdateResponse,
    IOAuthConsentRequest,
    IOAuthDecisionResponse,
    IOAuthConnection,
    IMcpConfig,
    IAppConfigResponse,
    ICreateReimbursementAllocation,
    IUpdateReimbursementAllocation,
    IReimbursementAllocationResponse,
    IReimbursementCandidatesResponse,
    ICardPayoffLinkPreview,
    ISystemInfo,
    ISystemUpgradeResponse,
    ISettingsSummary,
    IChangelogResponse,
    IChangelogSeenResponse,
    IAuthResponse,
    IAuthUser,
    IUpdateMeRequest,
    IUserSettings,
    IUpdateUserSettingsRequest,
    IVapidPublicKeyResponse,
    IRegisterPushSubscriptionRequest,
    IPushSubscription,
    IUnregisterPushSubscriptionRequest,
    IPushTestResponse,
    INotificationPreference,
    IUpdateNotificationPreferencesRequest,
    IRule,
    CreateRuleDto,
    UpdateRuleDto,
    RuleSaveResponse,
    RulePreviewRequest,
    RulePreviewResponse,
    ApplyRuleSelection,
    ApplyRuleResponse,
    AccountRuleUsageResponse,
} from "@badger/types";
import {
    INVALID_PIN_MESSAGE,
    type AccountType,
    type AttachmentDisposition,
    type AvatarIconName,
} from "@badger/shared-data";

export interface ApiClientConfig {
    baseURL: string;
    timeout?: number;
    onAuthRequired?: () => void;
    getAccessToken?: () => Promise<string | null>;
    getRefreshToken?: () => Promise<string | null>;
    setTokens?: (accessToken: string, refreshToken: string) => Promise<void>;
    clearTokens?: () => Promise<void>;
    // Runs a token refresh under a cross-tab lock (e.g. navigator.locks). Without it, refreshes are only single-flight per client.
    withRefreshLock?: <T>(fn: () => Promise<T>) => Promise<T>;
}

// The refresh token is definitively unusable (none stored, or /auth/refresh answered 401). Anything else is transient.
class RefreshRejectedError extends Error {}

function isRefreshRejection(error: unknown): boolean {
    return (
        error instanceof RefreshRejectedError ||
        (error as { response?: { status?: number } } | null)?.response?.status === 401
    );
}

export class ApiClient {
    private client: AxiosInstance;
    private config: ApiClientConfig;
    private isRefreshing = false;
    private refreshQueue: Array<{ resolve: (token: string) => void; reject: (error: unknown) => void }> = [];

    constructor(config: ApiClientConfig) {
        this.config = config;
        this.client = axios.create({
            baseURL: config.baseURL,
            timeout: config.timeout || 30000,
            headers: {
                "Content-Type": "application/json",
            },
        });

        this.setupInterceptors();
    }

    private setupInterceptors() {
        // Request interceptor - add auth token
        this.client.interceptors.request.use(
            async (config: InternalAxiosRequestConfig) => {
                if (this.config.getAccessToken) {
                    const token = await this.config.getAccessToken();
                    if (token && config.headers) {
                        config.headers.Authorization = `Bearer ${token}`;
                    }
                }
                return config;
            },
            (error) => Promise.reject(error),
        );

        // Response interceptor - handle token refresh
        this.client.interceptors.response.use(
            (response) => response,
            async (error: AxiosError) => {
                const originalRequest = error.config as InternalAxiosRequestConfig & { _retry?: boolean };

                // Don't try to refresh tokens for the token-bootstrap / refresh-loop
                // endpoints (a 401 from these can't be recovered by refreshing, and
                // refreshing /auth/refresh itself would loop). Everything else —
                // including /auth/me — is eligible for the 401 -> refresh -> retry flow.
                const refreshExcludedSuffixes = [
                    "/auth/login",
                    "/auth/register",
                    "/auth/refresh",
                    "/auth/logout",
                    "/auth/google",
                ];
                const url = originalRequest.url ?? "";
                const isRefreshExcluded = refreshExcludedSuffixes.some((suffix) => url.includes(suffix));

                // Wrong PIN, not an expired session: a retry would re-send it and count twice toward the PIN limit.
                const isWrongPin =
                    (error.response?.data as { message?: unknown } | undefined)?.message === INVALID_PIN_MESSAGE;

                // If 401 and we haven't retried yet, try to refresh token
                if (error.response?.status === 401 && !originalRequest._retry && !isRefreshExcluded && !isWrongPin) {
                    if (this.isRefreshing) {
                        // Wait for refresh to complete; a failed refresh rejects this request too
                        return new Promise((resolve, reject) => {
                            this.refreshQueue.push({
                                resolve: (token: string) => {
                                    if (originalRequest.headers) {
                                        originalRequest.headers.Authorization = `Bearer ${token}`;
                                    }
                                    resolve(this.client(originalRequest));
                                },
                                reject,
                            });
                        });
                    }

                    originalRequest._retry = true;
                    this.isRefreshing = true;

                    try {
                        const accessToken = await this.refreshSession();

                        // Update header for original request
                        if (originalRequest.headers) {
                            originalRequest.headers.Authorization = `Bearer ${accessToken}`;
                        }

                        // Retry all queued requests
                        const queued = this.refreshQueue;
                        this.refreshQueue = [];
                        queued.forEach((entry) => entry.resolve(accessToken));

                        return this.client(originalRequest);
                    } catch (refreshError) {
                        // Settle every queued request with the refresh error, never leave one pending
                        const rejectQueued = () => {
                            const queued = this.refreshQueue;
                            this.refreshQueue = [];
                            queued.forEach((entry) => entry.reject(refreshError));
                        };
                        rejectQueued();

                        // Only a real rejection ends the session. A timeout, network or 5xx keeps the tokens.
                        if (isRefreshRejection(refreshError)) {
                            try {
                                await this.config.clearTokens?.();
                            } finally {
                                // clearTokens awaits (IndexedDB on web) while isRefreshing is still set, so requests
                                // that 401 meanwhile queue here; settle them too.
                                rejectQueued();
                            }
                            this.config.onAuthRequired?.();
                        }
                        return Promise.reject(refreshError);
                    } finally {
                        this.isRefreshing = false;
                    }
                }

                return Promise.reject(error);
            },
        );
    }

    // Returns a fresh access token. Under withRefreshLock, a refresh token that changed while waiting means another
    // tab already rotated it, so its stored access token is used instead of spending the new refresh token again.
    private async refreshSession(): Promise<string> {
        const startedWith = await this.config.getRefreshToken?.();
        if (!startedWith) {
            throw new RefreshRejectedError("No refresh token available");
        }

        const run = async (): Promise<string> => {
            const refreshToken = await this.config.getRefreshToken?.();
            if (!refreshToken) {
                throw new RefreshRejectedError("No refresh token available");
            }
            if (refreshToken !== startedWith) {
                const rotatedAccessToken = await this.config.getAccessToken?.();
                if (rotatedAccessToken) {
                    return rotatedAccessToken;
                }
            }

            const response = await this.client.post("/auth/refresh", { refreshToken });
            const { accessToken, refreshToken: newRefreshToken } = response.data;
            await this.config.setTokens?.(accessToken, newRefreshToken);
            return accessToken;
        };

        return this.config.withRefreshLock ? this.config.withRefreshLock(run) : run();
    }

    // Public instance config (no auth)
    async getConfig(): Promise<IAppConfigResponse> {
        const response = await this.client.get<IAppConfigResponse>("/config");
        return response.data;
    }

    // Running version and latest-release info (authenticated)
    async getSystemInfo(): Promise<ISystemInfo> {
        const response = await this.client.get<ISystemInfo>("/system/info");
        return response.data;
    }

    async getSettingsSummary(): Promise<ISettingsSummary> {
        const response = await this.client.get<ISettingsSummary>("/settings/summary");
        return response.data;
    }

    async checkForUpdates(): Promise<ISystemInfo> {
        const response = await this.client.post<ISystemInfo>("/system/check-updates");
        return response.data;
    }

    // Triggers the host's deploy webhook (admin only; 404 when not configured)
    async triggerUpgrade(): Promise<ISystemUpgradeResponse> {
        const response = await this.client.post<ISystemUpgradeResponse>("/system/upgrade");
        return response.data;
    }

    // Bundled release notes for the What's New dialog (authenticated)
    async getChangelog(): Promise<IChangelogResponse> {
        const response = await this.client.get<IChangelogResponse>("/system/changelog");
        return response.data;
    }

    async markChangelogSeen(): Promise<IChangelogSeenResponse> {
        const response = await this.client.post<IChangelogSeenResponse>("/system/changelog/seen");
        return response.data;
    }

    // Auth endpoints
    async register(data: {
        email: string;
        password: string;
        firstName: string;
        lastName: string;
    }): Promise<IAuthResponse> {
        const response = await this.client.post<IAuthResponse>("/auth/register", data);
        return response.data;
    }

    async login(data: { email: string; password: string }): Promise<IAuthResponse> {
        const response = await this.client.post<IAuthResponse>("/auth/login", data);
        return response.data;
    }

    async googleAuth(data: { code: string; redirectUri: string; codeVerifier: string }): Promise<IAuthResponse> {
        const response = await this.client.post<IAuthResponse>("/auth/google/mobile", data);
        return response.data;
    }

    async logout(refreshToken: string) {
        await this.client.post("/auth/logout", { refreshToken });
    }

    async getMe(): Promise<IAuthUser> {
        const response = await this.client.get<IAuthUser>("/auth/me");
        return response.data;
    }

    async updateMe(data: IUpdateMeRequest): Promise<IAuthUser> {
        const response = await this.client.patch<IAuthUser>("/auth/me", data);
        return response.data;
    }

    async getMySettings(): Promise<IUserSettings> {
        const response = await this.client.get<IUserSettings>("/auth/me/settings");
        return response.data;
    }

    async updateMySettings(patch: IUpdateUserSettingsRequest): Promise<IUserSettings> {
        const response = await this.client.patch<IUserSettings>("/auth/me/settings", patch);
        return response.data;
    }

    // Notifications (Web Push)
    async getVapidPublicKey(): Promise<IVapidPublicKeyResponse> {
        const response = await this.client.get<IVapidPublicKeyResponse>("/push/vapid-public-key");
        return response.data;
    }

    async registerPushSubscription(data: IRegisterPushSubscriptionRequest): Promise<IPushSubscription> {
        const response = await this.client.post<IPushSubscription>("/push/subscriptions", data);
        return response.data;
    }

    async getPushSubscriptions(): Promise<IPushSubscription[]> {
        const response = await this.client.get<IPushSubscription[]>("/push/subscriptions");
        return response.data;
    }

    async deletePushSubscription(id: string): Promise<void> {
        await this.client.delete(`/push/subscriptions/${id}`);
    }

    async unregisterPushSubscription(endpoint: string): Promise<void> {
        const data: IUnregisterPushSubscriptionRequest = { endpoint };
        await this.client.post("/push/subscriptions/unregister", data);
    }

    async sendTestNotification(): Promise<IPushTestResponse> {
        const response = await this.client.post<IPushTestResponse>("/push/test");
        return response.data;
    }

    async getNotificationPreferences(): Promise<INotificationPreference[]> {
        const response = await this.client.get<INotificationPreference[]>("/notifications/preferences");
        return response.data;
    }

    async updateNotificationPreferences(
        data: IUpdateNotificationPreferencesRequest,
    ): Promise<INotificationPreference[]> {
        const response = await this.client.patch<INotificationPreference[]>("/notifications/preferences", data);
        return response.data;
    }

    // Accounts
    async getAccounts(): Promise<IAccountResponse[]> {
        const response = await this.client.get<IAccountResponse[]>("/accounts");
        return response.data;
    }

    async getAccount(id: string): Promise<IAccountResponse> {
        const response = await this.client.get<IAccountResponse>(`/accounts/${id}`);
        return response.data;
    }

    async createAccount(data: {
        name: string;
        accountNumber?: string;
        type: AccountType;
        icon?: AvatarIconName | null;
        color?: string;
        currencyId?: string;
    }) {
        const response = await this.client.post("/accounts", data);
        return response.data;
    }

    async updateLedgerBalance(id: string, data: IUpdateLedgerBalance): Promise<ILedgerBalanceUpdateResponse> {
        const response = await this.client.post(`/accounts/${id}/balance`, data);
        return response.data;
    }

    async updateAccount(id: string, data: IUpdateAccount) {
        const response = await this.client.patch(`/accounts/${id}`, data);
        return response.data;
    }

    async deleteAccount(id: string) {
        await this.client.delete(`/accounts/${id}`);
    }

    // Categories
    async getCategories() {
        const response = await this.client.get("/categories");
        return response.data;
    }

    async getCategory(id: string) {
        const response = await this.client.get(`/categories/${id}`);
        return response.data;
    }

    async createCategory(data: CreateCategoryDto) {
        const response = await this.client.post("/categories", data);
        return response.data;
    }

    async updateCategory(id: string, data: UpdateCategoryDto) {
        const response = await this.client.patch(`/categories/${id}`, data);
        return response.data;
    }

    async deleteCategory(id: string, options?: DeleteCategoryOptions) {
        await this.client.delete(`/categories/${id}`, { data: options });
    }

    async getCategoryUsage(id: string): Promise<CategoryUsageResponse> {
        const response = await this.client.get(`/categories/${id}/usage`);
        return response.data;
    }

    // Budgets
    async getBudgets() {
        const response = await this.client.get("/budgets");
        return response.data;
    }

    async getBudget(id: string) {
        const response = await this.client.get(`/budgets/${id}`);
        return response.data;
    }

    async createBudget(data: {
        name: string;
        amount: number;
        currencyId: string;
        period: "daily" | "weekly" | "monthly" | "yearly";
        startDate: string;
        endDate?: string;
        categoryIds?: string[];
        categoryId?: string;
        accountId?: string;
    }) {
        const response = await this.client.post("/budgets", data);
        return response.data;
    }

    async updateBudget(
        id: string,
        data: Partial<{
            name: string;
            amount: number;
            currencyId: string;
            period: "daily" | "weekly" | "monthly" | "yearly";
            startDate: string;
            endDate: string;
            categoryIds?: string[];
            categoryId: string;
            accountId: string;
        }>,
    ) {
        const response = await this.client.patch(`/budgets/${id}`, data);
        return response.data;
    }

    async deleteBudget(id: string) {
        await this.client.delete(`/budgets/${id}`);
    }

    async getBudgetAnalytics(id: string, params?: { periodOffset?: number }) {
        const response = await this.client.get(`/budgets/${id}/analytics`, {
            params,
        });
        return response.data;
    }

    async getBudgetDashboard(params?: { period?: "daily" | "weekly" | "monthly" | "yearly"; periodOffset?: number }) {
        const response = await this.client.get("/budgets/dashboard/summary", {
            params,
        });
        return response.data;
    }

    // Reports
    async getSpendingReport(params: {
        startDate: string;
        endDate: string;
        currency?: string;
        compare?: ReportCompareMode;
    }) {
        const response = await this.client.get<SpendingReport>("/reports/spending", { params });
        return response.data;
    }

    async getMonthlySpending(params: { startMonth: string; endMonth: string; currency?: string }) {
        const response = await this.client.get<MonthlySpending>("/reports/monthly-spending", { params });
        return response.data;
    }

    // Transactions

    /**
     * Serializes client-side list/summary params into the wire query object:
     * joins `types`, `accountIds` and `categoryIds` into CSVs and omits every
     * empty/undefined param so the API never receives e.g. an empty `categoryIds=` string.
     */
    private serializeTransactionParams(params: ITransactionListParams): Record<string, string | number | boolean> {
        const query: Record<string, string | number | boolean> = {};
        if (params.page !== undefined) query.page = params.page;
        if (params.limit !== undefined) query.limit = params.limit;
        const search = params.search?.trim();
        if (search) query.search = search;
        if (params.types && params.types.length > 0) {
            query.types = params.types.join(",");
        }
        if (params.accountIds && params.accountIds.length > 0) {
            query.accountIds = params.accountIds.join(",");
        }
        if (params.categoryIds && params.categoryIds.length > 0) {
            query.categoryIds = params.categoryIds.join(",");
        }
        if (params.startDate) query.startDate = params.startDate;
        if (params.endDate) query.endDate = params.endDate;
        if (params.includeHidden !== undefined) query.includeHidden = params.includeHidden;
        if (params.sortBy) query.sortBy = params.sortBy;
        if (params.sortOrder) query.sortOrder = params.sortOrder;
        if (params.categoryId) query.categoryId = params.categoryId;
        if (params.budgetId) query.budgetId = params.budgetId;
        return query;
    }

    /**
     * Legacy unpaginated list. Omitting `page` keeps the API on its backward
     * compatible array shape (no hidden filtering). Prefer
     * {@link getTransactionsPaginated} for the redesigned list.
     */
    async getTransactions(params?: { categoryId?: string; startDate?: string; endDate?: string }) {
        const response = await this.client.get<ITransactionResponse[]>("/transactions", { params });
        return response.data;
    }

    /**
     * Paginated transaction list. Always sends `page` (default 1) so the API
     * returns the wrapped {@link PaginatedResponse} shape rather than the legacy
     * array.
     */
    async getTransactionsPaginated(params: ITransactionListParams): Promise<PaginatedResponse<ITransactionResponse>> {
        const query = this.serializeTransactionParams({ ...params, page: params.page ?? 1 });
        const response = await this.client.get<PaginatedResponse<ITransactionResponse>>("/transactions", {
            params: query,
        });
        return response.data;
    }

    /**
     * Aggregate totals for the current filters. The param type omits
     * page/limit/sort/includeHidden, so those are never sent.
     */
    async getTransactionsSummary(params: ITransactionSummaryParams): Promise<ITransactionsSummaryResponse> {
        const query = this.serializeTransactionParams(params);
        const response = await this.client.get<ITransactionsSummaryResponse>("/transactions/summary", {
            params: query,
        });
        return response.data;
    }

    /**
     * Per-category transaction counts for the current filters (category filter ignored; follows includeHidden).
     * Only the keys the facet endpoint accepts are sent: it rejects anything else with a 400, so a wider
     * object (e.g. the list's params) is narrowed to an explicit allow-list here instead of being forwarded.
     */
    async getTransactionCategoryFacets(
        params: ITransactionCategoryFacetParams,
    ): Promise<ITransactionCategoryFacetsResponse> {
        const query = this.serializeTransactionParams({
            search: params.search,
            types: params.types,
            accountIds: params.accountIds,
            startDate: params.startDate,
            endDate: params.endDate,
            includeHidden: params.includeHidden,
            budgetId: params.budgetId,
        });
        const response = await this.client.get<ITransactionCategoryFacetsResponse>("/transactions/category-facets", {
            params: query,
        });
        return response.data;
    }

    /**
     * Per-account transaction counts for the current filters (account filter ignored; follows includeHidden).
     * Narrowed to the keys the facet endpoint accepts, like {@link getTransactionCategoryFacets}.
     */
    async getTransactionAccountFacets(
        params: ITransactionAccountFacetParams,
    ): Promise<ITransactionAccountFacetsResponse> {
        const query = this.serializeTransactionParams({
            search: params.search,
            types: params.types,
            categoryIds: params.categoryIds,
            categoryId: params.categoryId,
            startDate: params.startDate,
            endDate: params.endDate,
            includeHidden: params.includeHidden,
            budgetId: params.budgetId,
        });
        const response = await this.client.get<ITransactionAccountFacetsResponse>("/transactions/account-facets", {
            params: query,
        });
        return response.data;
    }

    /**
     * Per-type transaction counts for the current filters (type filter ignored; follows includeHidden).
     * Narrowed to the keys the facet endpoint accepts, like {@link getTransactionCategoryFacets}.
     */
    async getTransactionTypeFacets(params: ITransactionTypeFacetParams): Promise<ITransactionTypeFacetsResponse> {
        const query = this.serializeTransactionParams({
            search: params.search,
            accountIds: params.accountIds,
            categoryIds: params.categoryIds,
            categoryId: params.categoryId,
            startDate: params.startDate,
            endDate: params.endDate,
            includeHidden: params.includeHidden,
            budgetId: params.budgetId,
        });
        const response = await this.client.get<ITransactionTypeFacetsResponse>("/transactions/type-facets", {
            params: query,
        });
        return response.data;
    }

    async getTransaction(id: string) {
        const response = await this.client.get<ITransactionResponse>(`/transactions/${id}`);
        return response.data;
    }

    async createTransaction(data: ICreateTransaction) {
        const response = await this.client.post<ITransactionResponse>("/transactions", data);
        return response.data;
    }

    async updateTransaction(id: string, data: Partial<IUpdateTransaction>) {
        const response = await this.client.patch(`/transactions/${id}`, data);
        return response.data;
    }

    async deleteTransaction(id: string) {
        await this.client.delete(`/transactions/${id}`);
    }

    async markTransactionAsCardPayoff(id: string, description: string) {
        const response = await this.client.post<{ count: number; linksRemoved: number; pattern: ICardPayoffPattern }>(
            `/transactions/${id}/mark-card-payoff`,
            { description },
        );
        return response.data;
    }

    async uploadTransactionAttachment(
        transactionId: string,
        file: Blob,
        fileName: string,
        options: { onProgress?: (fraction: number) => void; signal?: AbortSignal } = {},
    ): Promise<ITransactionAttachmentResponse> {
        const form = new FormData();
        form.append("file", file, fileName);
        const response = await this.client.post<ITransactionAttachmentResponse>(
            `/transactions/${transactionId}/attachments`,
            form,
            {
                // The instance default is application/json, which makes axios JSON-encode FormData. This override lets the browser set the boundary.
                headers: { "Content-Type": "multipart/form-data" },
                timeout: 5 * 60_000,
                signal: options.signal,
                onUploadProgress: (e) => {
                    if (e.total) options.onProgress?.(e.loaded / e.total);
                },
            },
        );
        return response.data;
    }

    async renameTransactionAttachment(
        transactionId: string,
        attachmentId: string,
        fileName: string,
    ): Promise<ITransactionAttachmentResponse> {
        const body: IRenameTransactionAttachment = { fileName };
        const response = await this.client.patch<ITransactionAttachmentResponse>(
            `/transactions/${transactionId}/attachments/${attachmentId}`,
            body,
        );
        return response.data;
    }

    async deleteTransactionAttachment(transactionId: string, attachmentId: string) {
        await this.client.delete(`/transactions/${transactionId}/attachments/${attachmentId}`);
    }

    async getTransactionAttachmentUrl(
        transactionId: string,
        attachmentId: string,
        disposition: AttachmentDisposition,
    ): Promise<IAttachmentUrlResponse> {
        const response = await this.client.get<IAttachmentUrlResponse>(
            `/transactions/${transactionId}/attachments/${attachmentId}/url`,
            { params: { disposition } },
        );
        return response.data;
    }

    // Cash Withdrawal Patterns
    async getCashWithdrawalPatterns(): Promise<ICashWithdrawalPattern[]> {
        const response = await this.client.get<ICashWithdrawalPattern[]>("/cash-withdrawal-patterns");
        return response.data;
    }

    // Card Payoff Patterns
    async getCardPayoffPatterns() {
        const response = await this.client.get<ICardPayoffPattern[]>("/card-payoff-patterns");
        return response.data;
    }

    async getCardPayoffPattern(id: string) {
        const response = await this.client.get<ICardPayoffPattern>(`/card-payoff-patterns/${id}`);
        return response.data;
    }

    async createCardPayoffPattern(data: ICreateCardPayoffPattern) {
        const response = await this.client.post<ICardPayoffPattern>("/card-payoff-patterns", data);
        return response.data;
    }

    async applyAllCardPayoffPatterns() {
        const response = await this.client.post<{ count: number; linksRemoved: number }>(
            "/card-payoff-patterns/apply-all",
        );
        return response.data;
    }

    async getCardPayoffLinkPreview(description: string) {
        const response = await this.client.get<ICardPayoffLinkPreview>("/card-payoff-patterns/link-preview", {
            params: { description },
        });
        return response.data;
    }

    async getApplyAllCardPayoffLinkPreview() {
        const response = await this.client.get<ICardPayoffLinkPreview>("/card-payoff-patterns/apply-all/link-preview");
        return response.data;
    }

    async deleteCardPayoffPattern(id: string) {
        await this.client.delete(`/card-payoff-patterns/${id}`);
    }

    // Reimbursements
    async createReimbursement(data: ICreateReimbursementAllocation) {
        const response = await this.client.post<IReimbursementAllocationResponse>("/reimbursements", data);
        return response.data;
    }

    async updateReimbursement(id: string, data: IUpdateReimbursementAllocation) {
        const response = await this.client.patch<IReimbursementAllocationResponse>(`/reimbursements/${id}`, data);
        return response.data;
    }

    async deleteReimbursement(id: string) {
        await this.client.delete(`/reimbursements/${id}`);
    }

    async getReimbursementCandidates(transactionId: string, search?: string) {
        const term = search?.trim();
        const response = await this.client.get<IReimbursementCandidatesResponse>("/reimbursements/candidates", {
            params: term ? { transactionId, search: term } : { transactionId },
        });
        return response.data;
    }

    // Currencies
    async getCurrencies() {
        const response = await this.client.get("/currencies");
        return response.data;
    }

    async getCurrency(id: string) {
        const response = await this.client.get(`/currencies/${id}`);
        return response.data;
    }

    async getCurrencyByCode(code: string) {
        const response = await this.client.get(`/currencies/code/${code}`);
        return response.data;
    }

    // Rules
    async getRules(): Promise<IRule[]> {
        const response = await this.client.get<IRule[]>("/rules");
        return response.data;
    }

    async getRule(id: string): Promise<IRule> {
        const response = await this.client.get<IRule>(`/rules/${id}`);
        return response.data;
    }

    async createRule(dto: CreateRuleDto): Promise<RuleSaveResponse> {
        const response = await this.client.post<RuleSaveResponse>("/rules", dto);
        return response.data;
    }

    async updateRule(id: string, dto: UpdateRuleDto): Promise<RuleSaveResponse> {
        const response = await this.client.put<RuleSaveResponse>(`/rules/${id}`, dto);
        return response.data;
    }

    async setRuleActive(id: string, isActive: boolean): Promise<IRule> {
        const response = await this.client.patch<IRule>(`/rules/${id}/active`, { isActive });
        return response.data;
    }

    async reorderRules(ids: string[]): Promise<void> {
        await this.client.post("/rules/reorder", { ids });
    }

    async deleteRule(id: string): Promise<void> {
        await this.client.delete(`/rules/${id}`);
    }

    async previewRule(req: RulePreviewRequest): Promise<RulePreviewResponse> {
        const response = await this.client.post<RulePreviewResponse>("/rules/preview", req);
        return response.data;
    }

    async applyRule(id: string, selection: ApplyRuleSelection): Promise<ApplyRuleResponse> {
        const response = await this.client.post<ApplyRuleResponse>(`/rules/${id}/apply`, selection);
        return response.data;
    }

    async getAccountRuleUsage(accountId: string): Promise<AccountRuleUsageResponse> {
        const response = await this.client.get<AccountRuleUsageResponse>(`/accounts/${accountId}/rule-usage`);
        return response.data;
    }

    // Google Sheets
    async connectGoogleSheet(data: { spreadsheetId: string; sheetName?: string }) {
        const response = await this.client.post("/google-sheets/connect", data);
        return response.data;
    }

    async getSheetConnectionStatus() {
        const response = await this.client.get("/google-sheets/status");
        return response.data;
    }

    async syncGoogleSheet(defaultCurrencyCode?: string) {
        const response = await this.client.post(
            "/google-sheets/sync",
            defaultCurrencyCode ? { defaultCurrencyCode } : {},
        );
        return response.data;
    }

    async backfillCurrencies(defaultCurrencyCode?: string): Promise<{ skipped: boolean }> {
        const response = await this.client.post(
            "/google-sheets/backfill-currencies",
            defaultCurrencyCode ? { defaultCurrencyCode } : {},
        );
        return response.data;
    }

    async disconnectGoogleSheet() {
        const response = await this.client.delete("/google-sheets/disconnect");
        return response.data;
    }

    // Bank Scraping
    async getSyncPinStatus() {
        const response = await this.client.get<ISyncPinStatus>("/bank-sync/pin/status");
        return response.data;
    }

    async setSyncPin(pin: string) {
        const response = await this.client.post("/bank-sync/pin", { pin });
        return response.data;
    }

    async getSyncPasskeys() {
        const response = await this.client.get<ISyncPasskey[]>("/bank-sync/passkeys");
        return response.data;
    }

    async registerSyncPasskey(data: IRegisterSyncPasskey) {
        const response = await this.client.post<ISyncPasskey>("/bank-sync/passkeys", data);
        return response.data;
    }

    async deleteSyncPasskey(id: string) {
        await this.client.delete(`/bank-sync/passkeys/${id}`);
    }

    async getOAuthConsentRequest(id: string) {
        const response = await this.client.get<IOAuthConsentRequest>(`/oauth/requests/${encodeURIComponent(id)}`);
        return response.data;
    }

    async decideOAuthConsentRequest(id: string, approve: boolean) {
        const response = await this.client.post<IOAuthDecisionResponse>(
            `/oauth/requests/${encodeURIComponent(id)}/decision`,
            { approve },
        );
        return response.data;
    }

    async getOAuthConnections() {
        const response = await this.client.get<IOAuthConnection[]>("/oauth/connections");
        return response.data;
    }

    async revokeOAuthConnection(id: string) {
        await this.client.delete(`/oauth/connections/${encodeURIComponent(id)}`);
    }

    async getMcpConfig() {
        const response = await this.client.get<IMcpConfig>("/oauth/mcp-config");
        return response.data;
    }

    async getScraperConnections() {
        const response = await this.client.get<IScraperConnectionResponse[]>("/bank-sync/connections");
        return response.data;
    }

    async createScraperConnection(data: ICreateScraperConnection) {
        const response = await this.client.post<IScraperConnectionResponse>("/bank-sync/connections", data);
        return response.data;
    }

    async updateScraperConnection(id: string, data: IUpdateScraperConnection) {
        const response = await this.client.patch<IScraperConnectionResponse>(`/bank-sync/connections/${id}`, data);
        return response.data;
    }

    async deleteScraperConnection(id: string) {
        await this.client.delete(`/bank-sync/connections/${id}`);
    }

    async triggerSync(pin: string, defaultCurrencyCode?: string) {
        const response = await this.client.post<{ jobId: string }>("/bank-sync/sync", { pin, defaultCurrencyCode });
        return response.data;
    }

    async triggerConnectionSync(connectionId: string, pin: string, defaultCurrencyCode?: string) {
        const response = await this.client.post<{ jobId: string }>(`/bank-sync/connections/${connectionId}/sync`, {
            pin,
            defaultCurrencyCode,
        });
        return response.data;
    }

    async getSyncJob(jobId: string) {
        const response = await this.client.get<ISyncJob>(`/bank-sync/sync/jobs/${jobId}`);
        return response.data;
    }

    async getSyncImportedTransactions(jobId: string, scraperJobId: string): Promise<ISyncImportedTransaction[]> {
        const response = await this.client.get<ISyncImportedTransaction[]>(
            `/bank-sync/sync/jobs/${jobId}/scraper-jobs/${scraperJobId}/transactions`,
        );
        return response.data;
    }

    async listSyncJobs(params: { limit?: number; cursor?: string } = {}): Promise<ISyncJobPage> {
        const response = await this.client.get<ISyncJobPage>("/bank-sync/sync/jobs", { params });
        return response.data;
    }

    async getActiveSyncJob() {
        const response = await this.client.get<ISyncJob | null>("/bank-sync/sync/active");
        return response.data;
    }

    async getAutoSync(): Promise<IAutoSyncState> {
        const response = await this.client.get<IAutoSyncState>("/bank-sync/auto-sync");
        return response.data;
    }

    async enableAutoSync(body: IEnableAutoSync): Promise<IAutoSyncStatus> {
        const response = await this.client.post<IAutoSyncStatus>("/bank-sync/auto-sync", body);
        return response.data;
    }

    async attachAutoSync(body: IAttachAutoSync): Promise<IAutoSyncStatus> {
        const response = await this.client.post<IAutoSyncStatus>("/bank-sync/auto-sync/attach", body);
        return response.data;
    }

    async updateAutoSyncSchedule(body: IUpdateAutoSyncSchedule): Promise<IAutoSyncStatus> {
        const response = await this.client.patch<IAutoSyncStatus>("/bank-sync/auto-sync", body);
        return response.data;
    }

    async disableAutoSync(): Promise<void> {
        await this.client.delete("/bank-sync/auto-sync");
    }
}
