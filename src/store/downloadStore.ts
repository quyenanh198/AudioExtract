import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { DownloadTask, DownloadHistoryItem, ServerFile } from '../types';

interface DownloadStore {
  tasks: DownloadTask[];
  history: DownloadHistoryItem[];
  addTask: (task: DownloadTask) => void;
  updateTask: (taskId: string, updates: Partial<DownloadTask>) => void;
  completeTask: (taskId: string, outputPath: string, fileSize: number) => void;
  failTask: (taskId: string, error: string) => void;
  cancelTask: (taskId: string) => void;
  removeFromHistory: (id: string) => void;
  updateHistoryItem: (id: string, updates: Partial<DownloadHistoryItem>) => void;
  syncServerFiles: (files: ServerFile[]) => void;
  clearHistory: () => void;
}

const stripExt = (filename: string) => filename.replace(/\.[^.]+$/, '');

export const useDownloadStore = create<DownloadStore>()(
  persist(
    (set) => ({
      tasks: [],
      history: [],
      addTask: (task) => set((state) => ({ tasks: [...state.tasks, task] })),
      updateTask: (taskId, updates) =>
        set((state) => ({
          tasks: state.tasks.map((t) => (t.id === taskId ? { ...t, ...updates } : t)),
        })),
      completeTask: (taskId, outputPath, fileSize) =>
        set((state) => {
          const task = state.tasks.find((t) => t.id === taskId);
          // A task cancelled locally must not be resurrected by a late event.
          if (task && task.status !== 'cancelled') {
            const historyItem: DownloadHistoryItem = {
              id: task.id,
              title: task.title || 'Unknown Title',
              url: task.url,
              outputPath,
              fileSize,
              completedAt: Date.now(),
            };
            return {
              tasks: state.tasks.map((t) =>
                t.id === taskId ? { ...t, status: 'completed', outputPath, fileSize } : t,
              ),
              history: [historyItem, ...state.history.filter((h) => h.outputPath !== outputPath)],
            };
          }
          return state;
        }),
      failTask: (taskId, error) =>
        set((state) => ({
          tasks: state.tasks.map((t) =>
            t.id === taskId && t.status !== 'cancelled' ? { ...t, status: 'failed', error } : t,
          ),
        })),
      cancelTask: (taskId) =>
        set((state) => ({
          tasks: state.tasks.map((t) => (t.id === taskId ? { ...t, status: 'cancelled' } : t)),
        })),
      removeFromHistory: (id) =>
        set((state) => ({
          history: state.history.filter((h) => h.id !== id),
        })),
      updateHistoryItem: (id, updates) =>
        set((state) => ({
          history: state.history.map((h) => (h.id === id ? { ...h, ...updates } : h)),
        })),
      syncServerFiles: (files) =>
        set((state) => {
          const byPath = new Map(state.history.map((h) => [h.outputPath, h]));
          const synced: DownloadHistoryItem[] = files.map((file) => {
            const existing = byPath.get(file.path);
            return {
              id: existing?.id ?? file.path,
              title: stripExt(file.name),
              url: existing?.url ?? '',
              outputPath: file.path,
              fileSize: file.size,
              completedAt: new Date(file.updatedAt).getTime() || existing?.completedAt || Date.now(),
            };
          });
          return { history: synced };
        }),
      clearHistory: () => set({ history: [] }),
    }),
    {
      name: 'audioextract-download-store',
      partialize: (state) => ({ history: state.history }),
    },
  ),
);
