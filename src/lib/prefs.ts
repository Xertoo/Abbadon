/**
 * User preferences.
 *
 * One flat object in localStorage, read once at boot and written back whenever
 * something changes. Kept apart from `themes.ts` because these are behavioural
 * choices rather than colours, and apart from the settings.json reader because
 * that file only seeds defaults on launch.
 */

import { useCallback, useEffect, useState } from 'react';

export interface Prefs {
  /**
   * When the queue runs out, ask SoundCloud for something related instead of
   * stopping. Suspended while Repeat or Shuffle is engaged.
   */
  autodiscovery: boolean;
  /** Master animation switch. Mirrors `prefers-reduced-motion` by default. */
  animations: boolean;
  /** Master low resource / power saver mode: disables blurs, heavy GPU effects, and lowers canvas frame rates. */
  lowResourceMode: boolean;
  /** Reapply the last used volume on launch. */
  rememberVolume: boolean;
  volume: number;
  /** Tighter track rows, so more of the list fits above the fold. */
  compactRows: boolean;
  /** Cover art in every track row. */
  showArtwork: boolean;
  /**
   * Which music catalog search and browsing operate on.
   *
   * SoundCloud is the home catalog; Audius is a fully open one (CC / Creative
   * Commons material), played the same way - search and play, no account. The
   * switch never touches the library: likes, playlists and history stay on the
   * SoundCloud account either way.
   *
   * Spotify is the third catalog and the only one that needs a sign-in (OAuth
   * PKCE with the user's own app Client ID). Full-length playback runs through
   * the Web Playback SDK, which is why it stays marked experimental.
   */
  source: 'soundcloud' | 'audius' | 'spotify';
  /**
   * Spotify app Client ID, pasted by the user from developer.spotify.com.
   * Kept here (not a secret) so the PKCE sign-in can run without a build step.
   */
  spotifyClientId: string;
  /** Left-side playlist order the user dragged into place. */
  playlistOrder: string[];
  /**
   * Playback speed multiplier, applied to every new track.
   *
   * Pitch is corrected by default: a speed change that also drags the vocal up
   * an octave is a karaoke trick, not a listening mode.
   */
  playbackRate: number;
  /** False switches the speed control to full pitch-shift (chipmunk) mode. */
  preservePitch: boolean;
  /**
   * Crossfade length in seconds (0..12). 0 is a hard cut.
   *
   * The outgoing track keeps playing while the next one is resolved and then
   * fades out over this window, so switching tracks never drops to silence.
   */
  crossfade: number;
  /** Playlists hidden by the user. */
  hiddenPlaylistIds: string[];
  /** Visualizer noise gate threshold (0..0.5). */
  visualizerThreshold: number;
  /** Visualizer amplitude gain/sensitivity (0.5..3.0). */
  visualizerSensitivity: number;
  /** Visualizer falloff smoothing (0.1..0.95). */
  visualizerSmoothing: number;
  /** Visualizer bar density (24..64). */
  visualizerBars: number;
  /** Background & Atmosphere mode. */
  bgMode: 'cosmic' | 'stars' | 'aurora' | 'particles' | 'minimal' | 'off';
  /** Shooting stars / meteors streaking across the sky. */
  bgShootingStars: boolean;
  /** React to audio frequencies & launch shooting stars on bass hits. */
  bgAudioReactive: boolean;
  /** Music responsiveness gain (0.5..2.5). */
  bgSensitivity: number;
  /** Star and particle density multiplier (0.5..2.5). */
  bgStarDensity: number;
  /** Animation speed multiplier (0.5..2.0). */
  bgSpeed: number;
  /** Background glow intensity/brightness (0.2..1.8). */
  bgIntensity: number;
  /** Color source for atmospheric glow and stars. */
  bgColorSource: 'artwork' | 'theme' | 'neon';
  /**
   * How much the background changes while music plays (0..1).
   *
   * Zero pins the palette: one hue, fixed star tint, no drift. One keeps the
   * glow slowly cycling through hues and spreads star colours wide, so no two
   * tracks ever sit against quite the same sky.
   */
  bgVariation: number;
  /** Master proxy toggle for unblocking regional tracks. */
  proxyEnabled: boolean;
  /** Proxy mode: built-in unblock pool or custom user proxy. */
  proxyMode: 'builtin' | 'custom';
  /** Preset for proxy / geo bypass. */
  proxyPreset: 'system' | string;
  /** Custom proxy protocol. */
  proxyCustomProtocol: 'http' | 'https' | 'socks5' | 'socks4';
  /** Custom proxy host/IP. */
  proxyCustomHost: string;
  /** Custom proxy port. */
  proxyCustomPort: string;
  /** Custom proxy authentication toggle. */
  proxyCustomAuth: boolean;
  /** Custom proxy username. */
  proxyCustomUser: string;
  /** Custom proxy password. */
  proxyCustomPass: string;
  /** Custom full proxy URL string. */
  proxyCustomUrl: string;
  /** Auto loudness normalization / dynamics limiter. */
  loudnessEqualizer: boolean;
  /** Stereo widener with a mid/side matrix and gentle presence shaping. */
  spatialAudio: boolean;
  /** Adaptive theme accents dynamically extracted from current track artwork. */
  dynamicArtworkTheme: boolean;
  /** Last.fm scrobbler integration. */
  lastFmEnabled: boolean;
  /** Discord Rich Presence. Turning it off closes the IPC link and keeps it off at startup. */
  discordRpcEnabled: boolean;
  lastFmUsername: string;
  lastFmApiKey: string;
  lastFmSessionKey: string;
  /** Typing sound effects when music is paused. */
  typingSoundEnabled: boolean;
  /** Typing sound volume multiplier (0..1). */
  typingSoundVolume: number;
  /** Mechanical switch profile sound. */
  typingSoundSwitch: 'tactile' | 'clicky' | 'thock' | 'typewriter';
  /** Track change desktop notifications. */
  notificationsEnabled: boolean;
  /** High quality audio streaming preference. */
  highQualityAudio: boolean;
  /** Automatically skip 30s leading/trailing copyright silences in tracks. */
  autoTrimSilence: boolean;
  /** Custom destination folder for track downloads (empty string = default Windows Music). */
  downloadPath: string;
  /** Mini Player preferences */
  miniAlwaysOnTop: boolean;
  miniOpacity: number;
  miniBlur: 'none' | 'tinted' | 'solid';
  miniShowProgress: boolean;
  miniShowVolume: boolean;
  miniShowVisualizer: boolean;
  miniShowPrevNext: boolean;
  miniShowLike: boolean;
  miniShowShuffle: boolean;
  miniShowRepeat: boolean;
  /** Global Media Shortcuts */
  globalShortcutsEnabled: boolean;
  shortcutToggle: string;
  shortcutNext: string;
  shortcutPrev: string;
  shortcutVolumeUp: string;
  shortcutVolumeDown: string;
  shortcutMiniPlayer: string;
  /** Custom window title bar (aesthetic top bar like Discord). */
  customTitleBar: boolean;
  /** Custom window button style: Discord vs Windows. */
  titleBarButtons: 'discord' | 'windows';
  /** Preferred playlist sorting mode ('default' = order, 'newest' = recent). */
  playlistSort: 'default' | 'newest';
  /** Custom CSS master toggle. */
  customCssEnabled: boolean;
  /** Custom CSS stylesheet text. */
  customCss: string;
}

const KEY = 'sc9000:prefs';

/**
 * The factory defaults.
 *
 * Exported so "reset all settings" can rebuild the whole set in one go instead
 * of clearing fields one by one, which would strand any preference added later.
 */
export function defaultPrefs(): Prefs {
  return {
    autodiscovery: true,
    animations: true,
    lowResourceMode: false,
    rememberVolume: false,
    volume: 0.55,
    compactRows: false,
    showArtwork: true,
    source: 'soundcloud',
    spotifyClientId: '',
    playlistOrder: [],
    playbackRate: 1,
    preservePitch: true,
    crossfade: 3,
    hiddenPlaylistIds: [],
    visualizerThreshold: 0.05,
    visualizerSensitivity: 1.0,
    visualizerSmoothing: 0.8,
    visualizerBars: 48,
    bgMode: 'cosmic',
    bgShootingStars: true,
    bgAudioReactive: true,
    bgSensitivity: 1.0,
    bgStarDensity: 1.0,
    bgSpeed: 1.0,
    bgIntensity: 1.0,
    bgColorSource: 'artwork',
    bgVariation: 0.4,
    proxyEnabled: false,
    proxyMode: 'builtin',
    proxyPreset: 'system',
    proxyCustomProtocol: 'http',
    proxyCustomHost: '',
    proxyCustomPort: '',
    proxyCustomAuth: false,
    proxyCustomUser: '',
    proxyCustomPass: '',
    proxyCustomUrl: '',
    loudnessEqualizer: false,
    spatialAudio: false,
    dynamicArtworkTheme: true,
    lastFmEnabled: false,
    discordRpcEnabled: true,
    lastFmUsername: '',
    lastFmApiKey: '',
    lastFmSessionKey: '',
    typingSoundEnabled: true,
    typingSoundVolume: 0.6,
    typingSoundSwitch: 'tactile',
    notificationsEnabled: true,
    highQualityAudio: true,
    autoTrimSilence: true,
    downloadPath: '',
    miniAlwaysOnTop: true,
    miniOpacity: 0.65,
    miniBlur: 'tinted',
    miniShowProgress: true,
    miniShowVolume: true,
    miniShowVisualizer: true,
    miniShowPrevNext: true,
    miniShowLike: false,
    miniShowShuffle: false,
    miniShowRepeat: false,
    globalShortcutsEnabled: true,
    shortcutToggle: 'Ctrl+Alt+Space',
    shortcutNext: 'Ctrl+Alt+Right',
    shortcutPrev: 'Ctrl+Alt+Left',
    shortcutVolumeUp: 'Ctrl+Alt+Up',
    shortcutVolumeDown: 'Ctrl+Alt+Down',
    shortcutMiniPlayer: 'Ctrl+Alt+M',
    customTitleBar: true,
    titleBarButtons: 'discord',
    playlistSort: 'default',
    customCssEnabled: true,
    customCss: '',
  };
}

const clamp01 = (n: unknown, fallback: number) =>
  typeof n === 'number' && isFinite(n) ? Math.min(1, Math.max(0, n)) : fallback;

/** Kept in step with the rate steps the control itself offers. */
const clampRange = (n: unknown, fallback: number, min: number, max: number) =>
  typeof n === 'number' && isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;

const VALID_BG_MODES = ['cosmic', 'stars', 'aurora', 'particles', 'minimal', 'off'] as const;
const VALID_BG_COLORS = ['artwork', 'theme', 'neon'] as const;
const VALID_SOURCES = ['soundcloud', 'audius', 'spotify'] as const;

export function loadPrefs(): Prefs {
  const base = defaultPrefs();
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return base;
    const saved = JSON.parse(raw) as Partial<Prefs>;
    return {
      autodiscovery: typeof saved.autodiscovery === 'boolean' ? saved.autodiscovery : base.autodiscovery,
      animations: typeof saved.animations === 'boolean' ? saved.animations : base.animations,
      lowResourceMode:
        typeof saved.lowResourceMode === 'boolean' ? saved.lowResourceMode : base.lowResourceMode,
      rememberVolume:
        typeof saved.rememberVolume === 'boolean' ? saved.rememberVolume : base.rememberVolume,
      volume: clamp01(saved.volume, base.volume),
      compactRows: typeof saved.compactRows === 'boolean' ? saved.compactRows : base.compactRows,
      showArtwork: typeof saved.showArtwork === 'boolean' ? saved.showArtwork : base.showArtwork,
      source:
        saved.source && VALID_SOURCES.includes(saved.source as any)
          ? saved.source
          : base.source,
      spotifyClientId:
        typeof saved.spotifyClientId === 'string' ? saved.spotifyClientId.trim() : base.spotifyClientId,
      playlistOrder: Array.isArray(saved.playlistOrder)
        ? saved.playlistOrder.filter((v): v is string => typeof v === 'string')
        : [],
      playbackRate: clampRange(saved.playbackRate, base.playbackRate, 0.5, 2),
      preservePitch: typeof saved.preservePitch === 'boolean' ? saved.preservePitch : base.preservePitch,
      crossfade: clampRange(saved.crossfade, base.crossfade, 0, 12),
      hiddenPlaylistIds: Array.isArray(saved.hiddenPlaylistIds)
        ? saved.hiddenPlaylistIds.filter((v): v is string => typeof v === 'string')
        : [],
      visualizerThreshold:
        typeof saved.visualizerThreshold === 'number' ? saved.visualizerThreshold : base.visualizerThreshold,
      visualizerSensitivity:
        typeof saved.visualizerSensitivity === 'number' ? saved.visualizerSensitivity : base.visualizerSensitivity,
      visualizerSmoothing:
        typeof saved.visualizerSmoothing === 'number' ? saved.visualizerSmoothing : base.visualizerSmoothing,
      visualizerBars:
        typeof saved.visualizerBars === 'number' ? saved.visualizerBars : base.visualizerBars,
      bgMode:
        saved.bgMode && VALID_BG_MODES.includes(saved.bgMode as any)
          ? saved.bgMode
          : base.bgMode,
      bgShootingStars:
        typeof saved.bgShootingStars === 'boolean' ? saved.bgShootingStars : base.bgShootingStars,
      bgAudioReactive:
        typeof saved.bgAudioReactive === 'boolean' ? saved.bgAudioReactive : base.bgAudioReactive,
      bgSensitivity: clampRange(saved.bgSensitivity, base.bgSensitivity, 0.5, 2.5),
      bgStarDensity: clampRange(saved.bgStarDensity, base.bgStarDensity, 0.5, 2.5),
      bgSpeed: clampRange(saved.bgSpeed, base.bgSpeed, 0.5, 2.0),
      bgIntensity: clampRange(saved.bgIntensity, base.bgIntensity, 0.2, 1.8),
      bgColorSource:
        saved.bgColorSource && VALID_BG_COLORS.includes(saved.bgColorSource as any)
          ? saved.bgColorSource
          : base.bgColorSource,
      bgVariation: clampRange(saved.bgVariation, base.bgVariation, 0, 1),
      proxyEnabled: typeof saved.proxyEnabled === 'boolean' ? saved.proxyEnabled : base.proxyEnabled,
      proxyMode: saved.proxyMode === 'custom' || saved.proxyMode === 'builtin' ? saved.proxyMode : base.proxyMode,
      proxyPreset: typeof saved.proxyPreset === 'string' && saved.proxyPreset ? saved.proxyPreset : base.proxyPreset,
      proxyCustomProtocol: ['http', 'https', 'socks5', 'socks4'].includes(saved.proxyCustomProtocol as any) ? (saved.proxyCustomProtocol as any) : base.proxyCustomProtocol,
      proxyCustomHost: typeof saved.proxyCustomHost === 'string' ? saved.proxyCustomHost : base.proxyCustomHost,
      proxyCustomPort: typeof saved.proxyCustomPort === 'string' ? saved.proxyCustomPort : (saved.proxyCustomPort ? String(saved.proxyCustomPort) : base.proxyCustomPort),
      proxyCustomAuth: typeof saved.proxyCustomAuth === 'boolean' ? saved.proxyCustomAuth : base.proxyCustomAuth,
      proxyCustomUser: typeof saved.proxyCustomUser === 'string' ? saved.proxyCustomUser : base.proxyCustomUser,
      proxyCustomPass: typeof saved.proxyCustomPass === 'string' ? saved.proxyCustomPass : base.proxyCustomPass,
      proxyCustomUrl: typeof saved.proxyCustomUrl === 'string' ? saved.proxyCustomUrl : base.proxyCustomUrl,
      loudnessEqualizer: typeof saved.loudnessEqualizer === 'boolean' ? saved.loudnessEqualizer : base.loudnessEqualizer,
      spatialAudio: typeof saved.spatialAudio === 'boolean' ? saved.spatialAudio : base.spatialAudio,
      dynamicArtworkTheme: typeof saved.dynamicArtworkTheme === 'boolean' ? saved.dynamicArtworkTheme : base.dynamicArtworkTheme,
      lastFmEnabled: typeof saved.lastFmEnabled === 'boolean' ? saved.lastFmEnabled : base.lastFmEnabled,
      discordRpcEnabled:
        typeof saved.discordRpcEnabled === 'boolean' ? saved.discordRpcEnabled : base.discordRpcEnabled,
      lastFmUsername: typeof saved.lastFmUsername === 'string' ? saved.lastFmUsername : base.lastFmUsername,
      lastFmApiKey: typeof saved.lastFmApiKey === 'string' ? saved.lastFmApiKey : base.lastFmApiKey,
      lastFmSessionKey: typeof saved.lastFmSessionKey === 'string' ? saved.lastFmSessionKey : base.lastFmSessionKey,
      typingSoundEnabled:
        typeof saved.typingSoundEnabled === 'boolean' ? saved.typingSoundEnabled : base.typingSoundEnabled,
      typingSoundVolume: clamp01(saved.typingSoundVolume, base.typingSoundVolume),
      typingSoundSwitch: ['tactile', 'clicky', 'thock', 'typewriter'].includes(saved.typingSoundSwitch as any)
        ? (saved.typingSoundSwitch as any)
        : base.typingSoundSwitch,
      notificationsEnabled:
        typeof saved.notificationsEnabled === 'boolean' ? saved.notificationsEnabled : base.notificationsEnabled,
      highQualityAudio:
        typeof saved.highQualityAudio === 'boolean' ? saved.highQualityAudio : base.highQualityAudio,
      autoTrimSilence:
        typeof saved.autoTrimSilence === 'boolean' ? saved.autoTrimSilence : base.autoTrimSilence,
      downloadPath:
        typeof saved.downloadPath === 'string' ? saved.downloadPath : base.downloadPath,
      miniAlwaysOnTop:
        typeof saved.miniAlwaysOnTop === 'boolean' ? saved.miniAlwaysOnTop : base.miniAlwaysOnTop,
      miniOpacity: clampRange(saved.miniOpacity, base.miniOpacity, 0.15, 1.0),
      miniBlur: ['none', 'tinted', 'solid'].includes(saved.miniBlur as any)
        ? (saved.miniBlur as any)
        : (saved.miniBlur === 'solid' ? 'solid' : (saved.miniBlur === 'none' ? 'none' : 'tinted')),
      miniShowProgress:
        typeof saved.miniShowProgress === 'boolean' ? saved.miniShowProgress : base.miniShowProgress,
      miniShowVolume:
        typeof saved.miniShowVolume === 'boolean' ? saved.miniShowVolume : base.miniShowVolume,
      miniShowVisualizer:
        typeof saved.miniShowVisualizer === 'boolean' ? saved.miniShowVisualizer : base.miniShowVisualizer,
      miniShowPrevNext:
        typeof saved.miniShowPrevNext === 'boolean' ? saved.miniShowPrevNext : base.miniShowPrevNext,
      miniShowLike:
        typeof saved.miniShowLike === 'boolean' ? saved.miniShowLike : base.miniShowLike,
      miniShowShuffle:
        typeof saved.miniShowShuffle === 'boolean' ? saved.miniShowShuffle : base.miniShowShuffle,
      miniShowRepeat:
        typeof saved.miniShowRepeat === 'boolean' ? saved.miniShowRepeat : base.miniShowRepeat,
      globalShortcutsEnabled:
        typeof saved.globalShortcutsEnabled === 'boolean' ? saved.globalShortcutsEnabled : base.globalShortcutsEnabled,
      shortcutToggle:
        typeof saved.shortcutToggle === 'string' && saved.shortcutToggle ? saved.shortcutToggle : base.shortcutToggle,
      shortcutNext:
        typeof saved.shortcutNext === 'string' && saved.shortcutNext ? saved.shortcutNext : base.shortcutNext,
      shortcutPrev:
        typeof saved.shortcutPrev === 'string' && saved.shortcutPrev ? saved.shortcutPrev : base.shortcutPrev,
      shortcutVolumeUp:
        typeof saved.shortcutVolumeUp === 'string' && saved.shortcutVolumeUp ? saved.shortcutVolumeUp : base.shortcutVolumeUp,
      shortcutVolumeDown:
        typeof saved.shortcutVolumeDown === 'string' && saved.shortcutVolumeDown ? saved.shortcutVolumeDown : base.shortcutVolumeDown,
      shortcutMiniPlayer:
        typeof saved.shortcutMiniPlayer === 'string' && saved.shortcutMiniPlayer ? saved.shortcutMiniPlayer : base.shortcutMiniPlayer,
      customTitleBar:
        typeof saved.customTitleBar === 'boolean' ? saved.customTitleBar : base.customTitleBar,
      titleBarButtons:
        saved.titleBarButtons === 'windows' ? 'windows' : 'discord',
      playlistSort:
        saved.playlistSort === 'newest' ? 'newest' : 'default',
      customCssEnabled:
        typeof saved.customCssEnabled === 'boolean' ? saved.customCssEnabled : base.customCssEnabled,
      customCss:
        typeof saved.customCss === 'string' ? saved.customCss : base.customCss,
    };
  } catch {
    return base;
  }
}

export function savePrefs(prefs: Prefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    /* quota - the in-memory preferences still apply for this session */
  }
}

/** Writes one key. The function identity is stable, so effects can depend on it. */
export function setPref<K extends keyof Prefs>(key: K, value: Prefs[K]): void {
  const next = { ...loadPrefs(), [key]: value };
  savePrefs(next);
}

/**
 * Preferences as state, plus a stable setter.
 *
 * Every consumer shares one object rather than each keeping its own copy of a
 * flag, which is what stops the sidebar's order and the player's volume from
 * disagreeing after a restart.
 */
export function usePrefs(): {
  prefs: Prefs;
  update: <K extends keyof Prefs>(key: K, value: Prefs[K]) => void;
  replace: (next: Prefs) => void;
} {
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);

  const update = useCallback(<K extends keyof Prefs>(key: K, value: Prefs[K]) => {
    setPrefs((prev) => {
      const next = { ...prev, [key]: value };
      savePrefs(next);
      return next;
    });
  }, []);

  const replace = useCallback((next: Prefs) => {
    setPrefs(next);
    savePrefs(next);
  }, []);

  return { prefs, update, replace };
}

/**
 * Applies the animation preference to the document.
 *
 * A class rather than a media query, because the user can override the OS
 * setting in either direction and `prefers-reduced-motion` cannot do that.
 */
export function useAnimationClass(enabled: boolean): void {
  useEffect(() => {
    document.documentElement.classList.toggle('no-anim', !enabled);
  }, [enabled]);
}

/**
 * Applies low-resource mode to the document.
 * CSS turns off blur and decorative animations; the canvas components read the
 * same preference and stop their animation loops entirely.
 */
export function useLowResourceClass(enabled: boolean): void {
  useEffect(() => {
    document.documentElement.classList.toggle('low-resource-mode', Boolean(enabled));
  }, [enabled]);
}