import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FiCheck, FiLoader, FiMusic } from 'react-icons/fi';
import { api, type MusikPlaylist } from '../api/client';

// Shared across instances (history rows render many) so the server is asked once.
let playlistsPromise: Promise<MusikPlaylist[]> | null = null;
let statusPromise: Promise<boolean> | null = null;
const loadPlaylists = () =>
  (playlistsPromise ??= api.musikPlaylists().catch(() => ((playlistsPromise = null), [] as MusikPlaylist[])));
const loadAvailable = () =>
  (statusPromise ??= api
    .serverStatus()
    .then((s) => s.musik)
    .catch(() => ((statusPromise = null), false)));

/** "Add to Musik" control: optional playlist picker + button. Hidden when Musik isn't configured. */
export const SendToMusik: React.FC<{ outputPath: string; compact?: boolean }> = ({ outputPath, compact }) => {
  const { t } = useTranslation();
  const [available, setAvailable] = useState(false);
  const [playlists, setPlaylists] = useState<MusikPlaylist[]>([]);
  const [playlistId, setPlaylistId] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'done' | 'error'>('idle');
  const [message, setMessage] = useState('');

  useEffect(() => {
    void loadAvailable().then(setAvailable);
  }, []);

  useEffect(() => {
    if (!available) return;
    void loadPlaylists().then(setPlaylists);
  }, [available]);

  if (!available) return null;

  const send = async () => {
    setState('sending');
    try {
      const result = await api.importToMusik(outputPath, playlistId ? Number(playlistId) : undefined);
      playlistsPromise = null;
      setState('done');
      setMessage(
        result.playlist
          ? t('musik.addedTo', { name: result.playlist.name })
          : t('musik.added'),
      );
    } catch (e) {
      setState('error');
      setMessage((e as Error).message);
    }
  };

  return (
    <span className="send-to-musik" title={t('musik.hint')}>
      {playlists.length > 0 && state !== 'done' && (
        <select
          className="input-field select-field send-to-musik__select"
          value={playlistId}
          onChange={(e) => setPlaylistId(e.target.value)}
          aria-label="Musik playlist"
        >
          <option value="">{t('musik.libraryOnly')}</option>
          {playlists.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      )}
      <button
        className="btn-secondary"
        onClick={() => void send()}
        disabled={state === 'sending' || state === 'done'}
        title={state === 'error' ? message : t('musik.send')}
      >
        {state === 'sending' ? <FiLoader className="spin" /> : state === 'done' ? <FiCheck /> : <FiMusic />}
        {!compact && (
          <>
            {' '}
            {state === 'done' ? message : state === 'sending' ? t('musik.sending') : t('musik.send')}
          </>
        )}
      </button>
      {state === 'error' && <span className="send-to-musik__error">{message}</span>}
    </span>
  );
};
