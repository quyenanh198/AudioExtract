import { describe, it, expect, beforeEach, vi } from 'vitest';
import i18n from '../i18n';
import { DEFAULT_SETTINGS } from '../utils/constants';
import { useSettingsStore } from './settingsStore';

describe('settingsStore', () => {
  beforeEach(() => {
    useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS } });
    vi.restoreAllMocks();
  });

  it('DEFAULT_SETTINGS omits removed desktop fields', () => {
    expect('outputDir' in DEFAULT_SETTINGS).toBe(false);
    expect('autoUpdate' in DEFAULT_SETTINGS).toBe(false);
    expect(DEFAULT_SETTINGS.defaultQuality).toBe('320');
  });

  it('calls i18n.changeLanguage when language setting updates', () => {
    const spy = vi.spyOn(i18n, 'changeLanguage').mockResolvedValue(i18n.t);
    useSettingsStore.getState().updateSettings({ language: 'en' });
    expect(useSettingsStore.getState().settings.language).toBe('en');
    expect(spy).toHaveBeenCalledWith('en');
  });
});
