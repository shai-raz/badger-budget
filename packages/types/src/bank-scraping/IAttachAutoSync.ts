/** Re-links a detached grant to a live device subscription. `key` is the device-held key, base64url, 32 bytes. */
export interface IAttachAutoSync {
    key: string;
    pushSubscriptionId: string;
}
