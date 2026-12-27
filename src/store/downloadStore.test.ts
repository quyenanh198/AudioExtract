import { describe, it, expect, beforeEach } from 'vitest';
import { useDownloadStore } from './downloadStore';

describe('downloadStore.syncServerFiles', () => {
  beforeEach(() => {
    useDownloadStore.setState({
      tasks: [],
      history: [
        {
          id: 'local-1',
          title: 'Old Title',
          url: 'https://youtube.com/watch?v=123',
          outputPath: 't1/song.mp3',
          fileSize: 100,
          completedAt: 1000,
        },
        {
          id: 'local-deleted',
          title: 'Deleted On Server',
          url: 'https://youtube.com/watch?v=999',
          outputPath: 't9/gone.mp3',
          fileSize: 50,
          completedAt: 900,
        },
      ],
    });
  });

  it('merges server files with local URL metadata, drops deleted files, and keeps server order', () => {
    useDownloadStore.getState().syncServerFiles([
      { path: 't2/newer.flac', name: 'newer.flac', size: 2048, updatedAt: '2026-12-27T10:00:00.000Z' },
      { path: 't1/song.mp3', name: 'song.mp3', size: 1024, updatedAt: '2026-12-27T09:00:00.000Z' },
    ]);

    const { history } = useDownloadStore.getState();
    expect(history).toHaveLength(2);
    expect(history[0].outputPath).toBe('t2/newer.flac');
    expect(history[0].title).toBe('newer');
    expect(history[0].fileSize).toBe(2048);
    expect(history[0].url).toBe('');

    expect(history[1].outputPath).toBe('t1/song.mp3');
    expect(history[1].id).toBe('local-1');
    expect(history[1].url).toBe('https://youtube.com/watch?v=123');
    expect(history[1].fileSize).toBe(1024);
  });
});
