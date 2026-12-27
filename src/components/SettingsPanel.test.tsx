import '@testing-library/jest-dom/vitest';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import i18n from '../i18n';
import { DEFAULT_SETTINGS } from '../utils/constants';
import { useSettingsStore } from '../store/settingsStore';
import { SettingsPanel } from './SettingsPanel';

vi.mock('./CookiesSettings', () => ({
  CookiesSettings: () => <div data-testid="cookies-settings">cookies</div>,
}));

describe('SettingsPanel', () => {
  beforeEach(() => {
    useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS } });
    vi.restoreAllMocks();
  });

  it('omits output directory browse and auto-update toggle while rendering CookiesSettings', () => {
    render(<SettingsPanel />);
    expect(screen.queryByRole('button', { name: /browse|duyệt/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.getByTestId('cookies-settings')).toBeInTheDocument();
  });

  it('switches language via store and i18n when clicking EN', () => {
    const spy = vi.spyOn(i18n, 'changeLanguage').mockResolvedValue(i18n.t);
    render(<SettingsPanel />);

    fireEvent.click(screen.getByRole('button', { name: /EN/ }));
    expect(useSettingsStore.getState().settings.language).toBe('en');
    expect(spy).toHaveBeenCalledWith('en');
  });

  it('preserves unsaved form edits when switching language immediately', () => {
    vi.spyOn(i18n, 'changeLanguage').mockResolvedValue(i18n.t);
    render(<SettingsPanel />);

    const formatSelect = screen.getByLabelText(/default format|định dạng mặc định/i) as HTMLSelectElement;
    fireEvent.change(formatSelect, { target: { value: 'FLAC' } });
    expect(formatSelect.value).toBe('FLAC');

    fireEvent.click(screen.getByRole('button', { name: /EN/ }));
    expect(formatSelect.value).toBe('FLAC');
  });
});
