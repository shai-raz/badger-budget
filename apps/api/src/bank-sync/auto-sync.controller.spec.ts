import { GUARDS_METADATA } from "@nestjs/common/constants";
import { ThrottlerGuard } from "@nestjs/throttler";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { AutoSyncController } from "./auto-sync.controller";
import { AutoSyncService } from "./auto-sync.service";
import { AttachAutoSyncDto } from "./dto";

describe("AutoSyncController attach", () => {
    it("is JWT-guarded, and throttled on its own route", () => {
        const classGuards: unknown[] = Reflect.getMetadata(GUARDS_METADATA, AutoSyncController) ?? [];
        const methodGuards: unknown[] = Reflect.getMetadata(GUARDS_METADATA, AutoSyncController.prototype.attach) ?? [];

        expect(classGuards).toContain(JwtAuthGuard);
        expect(methodGuards).toContain(ThrottlerGuard);
        expect(Reflect.getMetadata("path", AutoSyncController.prototype.attach)).toBe("attach");
        expect(Reflect.getMetadata("THROTTLER:LIMITdefault", AutoSyncController.prototype.attach)).toBe(10);
        expect(Reflect.getMetadata("THROTTLER:TTLdefault", AutoSyncController.prototype.attach)).toBe(60_000);
    });

    it("hands the signed-in user and the body to the service", async () => {
        const service = { attach: jest.fn().mockResolvedValue({ id: "grant-1" }) };
        const controller = new AutoSyncController(service as unknown as AutoSyncService);
        const dto = Object.assign(new AttachAutoSyncDto(), { key: "a".repeat(43), pushSubscriptionId: "x" });

        await expect(controller.attach(dto, { id: "user-1" })).resolves.toEqual({ id: "grant-1" });
        expect(service.attach).toHaveBeenCalledWith("user-1", dto);
    });
});
