import { latestQuery, writeQuery } from "../../utils/queryHistory";
import { syncDialogJobId, syncDialogOpenIds, withSyncDialog, withoutSyncDialog } from "../../utils/syncRunDialogQuery";

/**
 * Opens the sync details dialog for one run. The open state lives in the route query (`sync`, `open`), so refresh and
 * browser back restore it. `state` holds only transient data the URL cannot: the job kept through the hide animation,
 * and a connection to expand once its run loads. One dialog is mounted in the layout, so all entry points share it.
 */
export const useSyncRunDialog = () => {
    const route = useRoute();
    const router = useRouter();
    const state = useState<{ jobId: string | null; expandConnectionId: string | null }>("sync-run-dialog", () => ({
        jobId: null,
        expandConnectionId: null,
    }));

    const query = computed(() => latestQuery(router, route.query));
    const visibleJobId = computed(() => syncDialogJobId(query.value));
    const visible = computed(() => visibleJobId.value !== null);
    const openIds = computed(() => new Set(syncDialogOpenIds(query.value)));

    const open = (jobId: string, opts?: { expandConnectionId?: string }) => {
        state.value = { jobId, expandConnectionId: opts?.expandConnectionId ?? null };
        writeQuery(router, withSyncDialog(query.value, jobId, []), { kind: "replace" });
    };

    const close = () => {
        writeQuery(router, withoutSyncDialog(query.value), { kind: "replace" });
    };

    const setOpenIds = (ids: Iterable<string>) => {
        const jobId = visibleJobId.value;
        if (jobId === null) return;
        writeQuery(router, withSyncDialog(query.value, jobId, ids), { kind: "replace" });
    };

    return { state, visible, visibleJobId, openIds, open, close, setOpenIds };
};
