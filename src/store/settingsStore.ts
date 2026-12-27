import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import i18n from '../i18n';
import type { AppSettings } from '../types';
import { DEFAULT_SETTINGS } from '../utils/constants';

interface SettingsStore {
  settings: AppSettings;
  updateSettings: (updates: Partial<AppSettings>) => void;
  resetSettings: () => void;
}

export const useSettingsStore = create<SettingsStore>()(
  persist(
    (set) => ({
      settings: { ...DEFAULT_SETTINGS },
      updateSettings: (updates) => {
        if (updates.language) {
          void i18n.changeLanguage(updates.language);
        }
        set((state) => ({
          settings: { ...state.settings, ...updates },
        }));
      },
      resetSettings: () => {
        void i18n.changeLanguage(DEFAULT_SETTINGS.language);
        set({ settings: { ...DEFAULT_SETTINGS } });
      },
    }),
    {
      name: 'audioextract-settings-store',
      merge: (persistedState, currentState) => {
        const persisted = (persistedState as { settings?: Partial<AppSettings> } | undefined)?.settings;
        const merged: AppSettings = {
          defaultFormat: persisted?.defaultFormat ?? currentState.settings.defaultFormat,
          defaultQuality: persisted?.defaultQuality ?? currentState.settings.defaultQuality,
          theme: persisted?.theme ?? currentState.settings.theme,
          language: persisted?.language ?? currentState.settings.language,
          concurrentDownloads: persisted?.concurrentDownloads ?? currentState.settings.concurrentDownloads,
          maxRetries: persisted?.maxRetries ?? currentState.settings.maxRetries,
        };
        return { ...currentState, settings: merged };
      },
      onRehydrateStorage: () => (state) => {
        if (state?.settings.language) {
          void i18n.changeLanguage(state.settings.language);
        }
      },
    },
  ),
);
