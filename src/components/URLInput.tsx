import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FiClipboard, FiLoader, FiUploadCloud } from 'react-icons/fi';
import { api } from '../api/client';
import type { UploadedFile } from '../types';
import './URLInput.css';

interface URLInputProps {
  onUrlSubmit: (url: string) => void;
  onFileSelected: (file: UploadedFile) => void;
  isLoading: boolean;
}

const MEDIA_URL_RE = /youtube\.com|youtu\.be|facebook\.com|fb\.watch|tiktok\.com/i;

export const URLInput: React.FC<URLInputProps> = ({ onUrlSubmit, onFileSelected, isLoading }) => {
  const { t } = useTranslation();
  const [url, setUrl] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [isValidUrl, setIsValidUrl] = useState<boolean | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadPercent, setUploadPercent] = useState(0);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const busy = isLoading || isUploading;

  useEffect(() => {
    if (!url.trim()) {
      setIsValidUrl(null);
      return;
    }
    setIsValidUrl(MEDIA_URL_RE.test(url) || /^https?:\/\//i.test(url.trim()));
  }, [url]);

  const handlePaste = async () => {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      setUrl(text);
      if (/^https?:\/\//i.test(text)) {
        onUrlSubmit(text);
      }
    } catch (err) {
      console.error('Failed to read clipboard contents:', err);
    }
  };

  const importBrowserFile = async (file: File) => {
    setIsUploading(true);
    setUploadPercent(0);
    setUploadError(null);
    try {
      const uploaded = await api.uploadFile(file, setUploadPercent);
      onFileSelected(uploaded);
    } catch (err) {
      console.error('Upload failed:', err);
      setUploadError((err as Error).message);
    } finally {
      setIsUploading(false);
      setUploadPercent(0);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = () => {
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void importBrowserFile(file);
  };

  const handleUrlSubmitClick = (e: React.FormEvent) => {
    e.preventDefault();
    if (url.trim() && isValidUrl) {
      onUrlSubmit(url.trim());
    }
  };

  return (
    <div
      className={`drop-area-container glass-panel ${isDragging ? 'dragging' : ''}`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div className="waveform-decor">
        <span className="bar bar-1" />
        <span className="bar bar-2" />
        <span className="bar bar-3" />
        <span className="bar bar-4" />
        <span className="bar bar-5" />
        <span className="bar bar-6" />
        <span className="bar bar-7" />
      </div>

      <h3 className="drop-title">{t('urlInput.dropTitle')}</h3>
      <p className="drop-subtitle">{t('urlInput.dropSubtitle')}</p>

      <div className="drop-actions">
        <input
          ref={fileInputRef}
          type="file"
          accept="video/*,audio/*,.mp4,.mov,.mkv,.mp3,.wav,.m4a,.flac,.opus,.webm"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void importBrowserFile(file);
          }}
        />
        <button className="btn-secondary browse-btn" onClick={() => fileInputRef.current?.click()} disabled={busy}>
          {isUploading ? <FiLoader className="spin" /> : <FiUploadCloud />}{' '}
          {isUploading ? t('urlInput.uploading', { percent: uploadPercent }) : t('urlInput.browse')}
        </button>
      </div>
      {uploadError && (
        <p className="drop-subtitle" style={{ color: 'var(--color-error)' }}>
          {uploadError}
        </p>
      )}

      <form className="url-paste-form" onSubmit={handleUrlSubmitClick}>
        <div className="url-input-wrapper">
          <input
            type="text"
            className="input-field url-field"
            placeholder={t('urlInput.placeholder')}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            disabled={busy}
          />
          <button
            type="button"
            className="btn-ghost paste-btn"
            onClick={() => void handlePaste()}
            title={t('urlInput.paste')}
            disabled={busy}
          >
            <FiClipboard />
          </button>
        </div>
        <button
          type="submit"
          className="btn-primary submit-url-btn"
          disabled={!isValidUrl || !url.trim() || busy}
          style={{ width: 'auto', padding: '0 20px', minWidth: '90px' }}
        >
          {isLoading ? <FiLoader className="spin" /> : t('common.extract')}
        </button>
      </form>
    </div>
  );
};
