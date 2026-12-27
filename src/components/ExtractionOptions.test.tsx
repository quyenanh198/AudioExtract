import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import '../i18n';
import { ExtractionOptions } from './ExtractionOptions';

describe('ExtractionOptions', () => {
  const baseProps = {
    selectedFormat: 'MP3',
    onFormatChange: vi.fn(),
    selectedQuality: '192',
    onQualityChange: vi.fn(),
    useFullTrack: false,
    onUseFullTrackChange: vi.fn(),
    startTime: 10,
    onStartTimeChange: vi.fn(),
    endTime: 30,
    onEndTimeChange: vi.fn(),
    estimatedSize: '480 KB',
    isPlaylist: false,
    canExtract: true,
    onExtract: vi.fn(),
  };

  it('maps quality slider step 1 to 64 kbps and step 2 to 128 kbps distinctly', () => {
    const onQualityChange = vi.fn();
    render(<ExtractionOptions {...baseProps} onQualityChange={onQualityChange} />);

    const slider = screen.getByRole('slider');
    fireEvent.change(slider, { target: { value: '1' } });
    expect(onQualityChange).toHaveBeenCalledWith('64');

    fireEvent.change(slider, { target: { value: '2' } });
    expect(onQualityChange).toHaveBeenCalledWith('128');

    fireEvent.change(slider, { target: { value: '4' } });
    expect(onQualityChange).toHaveBeenCalledWith('320');
  });

  it('omits duplicate disabled End Time input and disables trim controls for playlists', () => {
    render(<ExtractionOptions {...baseProps} isPlaylist={true} />);

    const numberInputs = screen.getAllByRole('spinbutton');
    expect(numberInputs).toHaveLength(2);
    numberInputs.forEach((input) => expect(input).toBeDisabled());
    expect(screen.queryByDisplayValue(/\.000$/)).not.toBeInTheDocument();
  });
});
