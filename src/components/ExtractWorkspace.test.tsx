import '@testing-library/jest-dom/vitest';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '../i18n';
import { api } from '../api/client';
import { useDownloadStore } from '../store/downloadStore';
import { ExtractWorkspace } from './ExtractWorkspace';

vi.mock('../api/client', () => ({
  api: {
    fetchVideoInfo: vi.fn(),
    startDownload: vi.fn(),
    trimAudio: vi.fn(),
    uploadFile: vi.fn(),
    renameFile: vi.fn(),
    fileUrl: (p: string) => `/api/files/${p}`,
    downloadUrl: (p: string) => `/api/files/${p}?download=1`,
    serverStatus: vi.fn().mockResolvedValue({ musik: false, cookies: { present: false } }),
    musikPlaylists: vi.fn().mockResolvedValue([]),
  },
}));

describe('ExtractWorkspace trim validation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useDownloadStore.setState({ tasks: [], history: [] });
  });

  it('shows error and skips API call when URL trim range has endTime <= startTime', async () => {
    vi.mocked(api.fetchVideoInfo).mockResolvedValue([
      {
        id: 'v1',
        title: 'Test Video',
        duration: 120,
        uploader: 'Tester',
        platform: 'YouTube',
      },
    ]);

    render(<ExtractWorkspace />);
    const urlInput = screen.getByPlaceholderText(/YouTube/i);
    fireEvent.change(urlInput, { target: { value: 'https://youtube.com/watch?v=123' } });
    fireEvent.submit(urlInput.closest('form')!);

    await waitFor(() => expect(screen.getByText('Test Video')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('checkbox'));
    const [startInput, endInput] = screen.getAllByRole('spinbutton');
    fireEvent.change(startInput, { target: { value: '30' } });
    fireEvent.change(endInput, { target: { value: '10' } });

    fireEvent.click(screen.getByRole('button', { name: /extract audio|trích xuất âm thanh/i }));

    await waitFor(() =>
      expect(screen.getByText(/end time must be greater|kết thúc phải lớn hơn/i)).toBeInTheDocument(),
    );
    expect(api.startDownload).not.toHaveBeenCalled();
  });
});
