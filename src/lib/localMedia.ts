import type { Playlist, Track } from '../types';
import { isNativeApp } from './native/platform';

const STORAGE_KEY = 'sc9000:local_library';
const NATIVE_MEDIA_DIR = 'local-media';

export interface LocalMediaState {
  playlists: Playlist[];
  tracks: Track[];
}

export function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export async function loadLocalMedia(): Promise<LocalMediaState> {
  // Try Electron desktop storage first
  if (window.desktop?.loadLocalLibrary) {
    try {
      const res = await window.desktop.loadLocalLibrary();
      if (res.ok && res.data) {
        return {
          playlists: Array.isArray(res.data.playlists) ? res.data.playlists : [],
          tracks: Array.isArray(res.data.tracks) ? res.data.tracks : [],
        };
      }
    } catch (err) {
      console.warn('[localMedia] load from desktop failed, using localStorage fallback:', err);
    }
  }

  // Fallback to localStorage
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        playlists: Array.isArray(parsed.playlists) ? parsed.playlists : [],
        tracks: Array.isArray(parsed.tracks) ? parsed.tracks : [],
      };
    }
  } catch {}

  return { playlists: [], tracks: [] };
}

export async function saveLocalMedia(state: LocalMediaState): Promise<void> {
  // Save to localStorage
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (err) {
    console.warn('[localMedia] localStorage save failed:', err);
  }

  // Save to Electron desktop storage
  if (window.desktop?.saveLocalLibrary) {
    try {
      await window.desktop.saveLocalLibrary(state);
    } catch (err) {
      console.warn('[localMedia] desktop save failed:', err);
    }
  }
}

export function createServerTrack(
  url: string,
  title?: string,
  artist?: string,
  artwork?: string
): Track {
  let defaultTitle = 'Server Stream';
  let defaultArtist = 'Web Server';

  try {
    const parsed = new URL(url);
    const pathSegments = parsed.pathname.split('/').filter(Boolean);
    if (pathSegments.length > 0) {
      const last = pathSegments[pathSegments.length - 1];
      defaultTitle = decodeURIComponent(last.replace(/\.[a-zA-Z0-9]+$/, '')) || parsed.hostname;
    } else {
      defaultTitle = parsed.hostname;
    }
    defaultArtist = parsed.hostname;
  } catch {}

  const finalTitle = (title?.trim() || defaultTitle).trim();
  const finalArtist = (artist?.trim() || defaultArtist).trim();
  const id = `server:${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  return {
    id,
    title: finalTitle,
    artist: finalArtist,
    duration: 0,
    durationFormatted: '0:00',
    artwork: artwork?.trim() || '',
    genre: 'Server Stream',
    permalinkUrl: url,
    streamUrl: url,
    source: 'server',
  };
}

export function createLocalPlaylist(
  title: string,
  tracks: Track[] = [],
  description = ''
): Playlist {
  const id = `local:pl:${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  return {
    id,
    title: title.trim() || 'Local Playlist',
    description: description || `Created locally with ${tracks.length} tracks`,
    artwork: tracks[0]?.artwork || '',
    trackCount: tracks.length,
    tracks,
    isLocal: true,
    source: 'local',
  };
}

/** Fallback parser for browser File objects (drag & drop or file input) */
export async function parseBrowserAudioFiles(files: FileList | File[]): Promise<Track[]> {
  const tracks: Track[] = [];
  const native = isNativeApp();

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const name = file.name;
    const baseName = name.replace(/\.[^/.]+$/, '');
    const parts = baseName.split(/\s*[-â€“â€”]\s*/);

    let artist = 'Local Artist';
    let title = baseName;
    if (parts.length > 1) {
      artist = parts[0].trim();
      title = parts.slice(1).join(' - ').trim();
    }

    const id = `local:blob:${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`;

    // On Android a blob: URL dies with the page, so the file is copied into
    // app storage and served through Capacitor's local file handler. Desktop
    // (and the plain browser) keep the cheap object URL.
    let streamUrl: string;
    if (native) {
      try {
        streamUrl = await persistNativeAudio(file, id);
      } catch (err) {
        console.warn('[localMedia] could not persist file, using session URL:', err);
        streamUrl = URL.createObjectURL(file);
      }
    } else {
      streamUrl = URL.createObjectURL(file);
    }

    tracks.push({
      id,
      title,
      artist,
      duration: 0,
      durationFormatted: '0:00',
      artwork: '',
      genre: 'Local',
      permalinkUrl: name,
      streamUrl,
      source: 'local',
    });
  }

  return tracks;
}

/**
 * Copies a picked audio file into the app's private data directory so the
 * track keeps working after a restart. Files are streamed in chunks: a
 * whole-file base64 string for a 100 MB FLAC would spike memory on a phone.
 */
async function persistNativeAudio(file: File, id: string): Promise<string> {
  const capCore = '@capacitor/core';
  const capFs = '@capacitor/filesystem';
  const [{ Capacitor }, { Directory, Filesystem }] = await Promise.all([
    import(/* @vite-ignore */ capCore),
    import(/* @vite-ignore */ capFs),
  ]) as any[];

  const extMatch = /\.([a-z0-9]{1,8})$/i.exec(file.name);
  const ext = extMatch ? `.${extMatch[1].toLowerCase()}` : '';
  // Colons are legal on Android but not on every filesystem, so the id is
  // reduced to characters that are safe everywhere.
  const path = `${NATIVE_MEDIA_DIR}/${id.replace(/[^a-z0-9_-]/gi, '_')}${ext}`;

  const chunkSize = 3 * 1024 * 1024;
  let offset = 0;
  let first = true;

  while (offset < file.size) {
    const chunk = file.slice(offset, Math.min(offset + chunkSize, file.size));
    const data = await blobToBase64(chunk);
    if (first) {
      await Filesystem.writeFile({
        path,
        data,
        directory: Directory.Data,
        recursive: true,
      });
      first = false;
    } else {
      await Filesystem.appendFile({ path, data, directory: Directory.Data });
    }
    offset += chunkSize;
  }

  if (first) {
    await Filesystem.writeFile({ path, data: '', directory: Directory.Data, recursive: true });
  }

  const { uri } = await Filesystem.getUri({ path, directory: Directory.Data });
  return Capacitor.convertFileSrc(uri);
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error('Could not read audio file'));
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.readAsDataURL(blob);
  });
}

