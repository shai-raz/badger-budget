import { describe, expect, it, vi } from "vitest";

// The active-at-load flag and the reloading guard are module state, so each test loads a fresh copy of the module.
const loadSwUpdate = async () => {
    vi.resetModules();
    return import("./useSwUpdate");
};

describe("handleControllerChange", () => {
    it("reloads after a hard reload: the page has an active worker but no controller", async () => {
        const { setActiveAtLoad, handleControllerChange } = await loadSwUpdate();
        const reload = vi.fn();
        setActiveAtLoad(true);

        handleControllerChange(reload);

        expect(reload).toHaveBeenCalledTimes(1);
    });

    it("does not reload on a first install, when no worker was active at load (AC7)", async () => {
        const { setActiveAtLoad, handleControllerChange } = await loadSwUpdate();
        const reload = vi.fn();
        setActiveAtLoad(false);

        handleControllerChange(reload);

        expect(reload).not.toHaveBeenCalled();
    });

    it("reloads on a later swap after a first install's claim, when the page opened with no worker", async () => {
        const { setActiveAtLoad, handleControllerChange } = await loadSwUpdate();
        const reload = vi.fn();
        setActiveAtLoad(false);

        handleControllerChange(reload);
        expect(reload).not.toHaveBeenCalled();

        handleControllerChange(reload);
        expect(reload).toHaveBeenCalledTimes(1);
    });

    it("reloads at most once, however many controller changes follow", async () => {
        const { setActiveAtLoad, handleControllerChange } = await loadSwUpdate();
        const reload = vi.fn();
        setActiveAtLoad(true);

        handleControllerChange(reload);
        handleControllerChange(reload);

        expect(reload).toHaveBeenCalledTimes(1);
    });
});
