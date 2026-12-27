import React from 'react';
import { useTranslation } from 'react-i18next';
import { FiDownload, FiSettings } from 'react-icons/fi';
import { QUALITY_OPTIONS, SUPPORTED_FORMATS } from '../utils/constants';

export interface ExtractionOptionsProps {
  selectedFormat: string;
  onFormatChange: (format: string) => void;
  selectedQuality: string;
  onQualityChange: (quality: string) => void;
  useFullTrack: boolean;
  onUseFullTrackChange: (value: boolean) => void;
  startTime: number;
  onStartTimeChange: (value: number) => void;
  endTime: number;
  onEndTimeChange: (value: number) => void;
  estimatedSize: string;
  isPlaylist: boolean;
  canExtract: boolean;
  onExtract: () => void;
}

export const ExtractionOptions: React.FC<ExtractionOptionsProps> = ({
  selectedFormat,
  onFormatChange,
  selectedQuality,
  onQualityChange,
  useFullTrack,
  onUseFullTrackChange,
  startTime,
  onStartTimeChange,
  endTime,
  onEndTimeChange,
  estimatedSize,
  isPlaylist,
  canExtract,
  onExtract,
}) => {
  const { t } = useTranslation();
  const qualityIndex = Math.max(0, QUALITY_OPTIONS.indexOf(selectedQuality as (typeof QUALITY_OPTIONS)[number]));
  const trimDisabled = isPlaylist || useFullTrack;

  return (
    <aside className="right-panel">
      <h4 className="options-title">
        <FiSettings /> {t('options.title')}
      </h4>

      <div className="options-group">
        <label className="options-label" htmlFor="extract-format">
          {t('options.format')}
        </label>
        <select
          id="extract-format"
          value={selectedFormat}
          onChange={(e) => onFormatChange(e.target.value)}
          className="input-field"
        >
          {SUPPORTED_FORMATS.map((fmt) => (
            <option key={fmt} value={fmt}>
              {fmt}
            </option>
          ))}
        </select>
      </div>

      <div className="options-group">
        <div className="options-row-between">
          <span className="options-label">{t('options.quality')}</span>
          <span className="options-quality-value">{selectedQuality} kbps</span>
        </div>
        <input
          type="range"
          min="1"
          max={QUALITY_OPTIONS.length}
          step="1"
          value={qualityIndex + 1}
          aria-label={t('options.quality')}
          onChange={(e) => {
            const idx = Math.min(QUALITY_OPTIONS.length - 1, Math.max(0, parseInt(e.target.value, 10) - 1));
            onQualityChange(QUALITY_OPTIONS[idx]);
          }}
          className="options-range"
        />
        <div className="options-range-ticks">
          {QUALITY_OPTIONS.map((q) => (
            <span key={q}>{q}</span>
          ))}
        </div>
      </div>

      <div className="options-group">
        <div className="options-row-between">
          <span className="options-label">{t('trimmer.title')}</span>
          <label className={`options-checkbox-label ${useFullTrack && !isPlaylist ? 'checked' : ''}`}>
            <input
              type="checkbox"
              checked={isPlaylist ? true : useFullTrack}
              disabled={isPlaylist}
              onChange={(e) => onUseFullTrackChange(e.target.checked)}
            />
            {t('trimmer.useFullTrack')}
          </label>
        </div>

        <div className="options-trim-grid">
          <div className="options-trim-field">
            <label className="options-trim-label" htmlFor="trim-start">
              {t('trimmer.start')}
            </label>
            <input
              id="trim-start"
              type="number"
              min="0"
              className="input-field"
              value={startTime}
              disabled={trimDisabled}
              onChange={(e) => onStartTimeChange(Math.max(0, parseFloat(e.target.value) || 0))}
            />
          </div>
          <div className="options-trim-field">
            <label className="options-trim-label" htmlFor="trim-end">
              {t('trimmer.end')}
            </label>
            <input
              id="trim-end"
              type="number"
              min="0"
              className="input-field"
              value={endTime}
              disabled={trimDisabled}
              onChange={(e) => onEndTimeChange(Math.max(0, parseFloat(e.target.value) || 0))}
            />
          </div>
        </div>
        {isPlaylist && <p className="options-hint">{t('options.playlistTrimDisabled')}</p>}
      </div>

      <button
        className="btn-primary options-extract-btn"
        onClick={onExtract}
        disabled={!canExtract}
      >
        <FiDownload /> {t('download.start')}
      </button>

      <div className="options-estimate">{t('options.estimatedSize', { size: estimatedSize })}</div>
    </aside>
  );
};
