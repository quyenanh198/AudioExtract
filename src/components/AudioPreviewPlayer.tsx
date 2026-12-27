import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FiPause, FiPlay, FiRepeat, FiSave, FiVolume2, FiVolumeX } from 'react-icons/fi';
import { formatDuration } from '../utils/formatUtils';

interface AudioPreviewPlayerProps {
  audioUrl: string;
  downloadUrl: string;
  duration: number;
}

export const AudioPreviewPlayer: React.FC<AudioPreviewPlayerProps> = ({
  audioUrl,
  downloadUrl,
  duration,
}) => {
  const { t } = useTranslation();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [volume, setVolume] = useState(0.8);
  const [isMuted, setIsMuted] = useState(false);
  const [loop, setLoop] = useState(false);
  const [speed, setSpeed] = useState('1.0');

  useEffect(() => {
    setIsPlaying(false);
    setCurrentTime(0);
  }, [audioUrl]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const onTimeUpdate = () => setCurrentTime(audio.currentTime);
    const onEnded = () => setIsPlaying(false);
    audio.addEventListener('timeupdate', onTimeUpdate);
    audio.addEventListener('ended', onEnded);
    return () => {
      audio.removeEventListener('timeupdate', onTimeUpdate);
      audio.removeEventListener('ended', onEnded);
    };
  }, [audioUrl]);

  const togglePlay = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (isPlaying) {
      audio.pause();
      setIsPlaying(false);
    } else {
      audio.play().catch((err) => console.error(err));
      setIsPlaying(true);
    }
  };

  const toggleMute = () => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.muted = !isMuted;
    setIsMuted(!isMuted);
  };

  const handleVolumeChange = (val: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.volume = val;
    setVolume(val);
    setIsMuted(val === 0);
  };

  const handleSpeedChange = (val: string) => {
    setSpeed(val);
    if (audioRef.current) audioRef.current.playbackRate = parseFloat(val);
  };

  return (
    <div className="preview-player-card glass-panel">
      <audio ref={audioRef} src={audioUrl} loop={loop} />

      <div className="avatar preview-avatar">🎵</div>

      <div className="preview-info">
        <div className="preview-title">{t('preview.title')}</div>
        <div className="preview-time">
          {formatDuration(currentTime)} / {formatDuration(duration)}
        </div>
      </div>

      <button
        className="btn-primary preview-play-btn"
        onClick={togglePlay}
        aria-label={isPlaying ? 'Pause' : 'Play'}
      >
        {isPlaying ? <FiPause /> : <FiPlay />}
      </button>

      <div className="preview-volume">
        <button
          className="btn-ghost"
          onClick={toggleMute}
          title={isMuted ? t('preview.unmute') : t('preview.mute')}
        >
          {isMuted ? <FiVolumeX /> : <FiVolume2 />}
        </button>
        <input
          type="range"
          min="0"
          max="1"
          step="0.05"
          value={volume}
          onChange={(e) => handleVolumeChange(parseFloat(e.target.value))}
          className="preview-volume-slider"
        />
      </div>

      <a className="btn-secondary preview-download-link" href={downloadUrl} download>
        <FiSave /> {t('history.download')}
      </a>

      <button
        className={`btn-ghost preview-loop-btn ${loop ? 'active-loop' : ''}`}
        onClick={() => setLoop(!loop)}
        title={t('preview.loop')}
      >
        <FiRepeat />
      </button>

      <select
        value={speed}
        aria-label={t('preview.speed')}
        onChange={(e) => handleSpeedChange(e.target.value)}
        className="input-field preview-speed-select"
      >
        <option value="0.5">0.5x</option>
        <option value="1.0">1.0x</option>
        <option value="1.5">1.5x</option>
        <option value="2.0">2.0x</option>
      </select>
    </div>
  );
};
