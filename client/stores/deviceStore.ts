import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";

/** Choices about this device, not the account: kept in localStorage, also after signing out. */
interface DeviceState {
  /** Notifications say who wrote, not what (S34) */
  hideNotificationText: boolean;
  setHideNotificationText: (hide: boolean) => void;
}

export const DEVICE_STORAGE_KEY = "chat2vent:device";

export const useDeviceStore = create<DeviceState>()(
  persist(
    (set) => ({
      hideNotificationText: false,
      setHideNotificationText: (hideNotificationText) => set({ hideNotificationText }),
    }),
    { name: DEVICE_STORAGE_KEY, storage: createJSONStorage(() => localStorage) },
  ),
);
