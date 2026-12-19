import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Compass, Loader2, Cloud, Users, Upload, Menu } from 'lucide-react';
import clsx from 'clsx';
import { Sidebar, type View } from './components/Sidebar';
import { isNativeApp } from './lib/native/platform';
import { SearchBar } from './components/SearchBar';
import { Artwork } from './components/Artwork';
import { PlayerBar } from './components/PlayerBar';
import { SimilarView } from './components/SimilarView';
import { DiscoverView } from './components/DiscoverView';
import { DetailView } from './components/DetailView';
import { TitleBar, WindowControls } from './components/TitleBar';
import { AddMediaModal } from './components/AddMediaModal';
import { PlaylistContextMenu, type PlaylistContextMenuState } from './components/PlaylistContextMenu';
import { TrackContextMenu, type TrackContextMenuState } from './components/TrackContextMenu';
import { ArtistContextMenu, type ArtistContextMenuState } from './components/ArtistContextMenu';
import { savePictureToDisk } from './lib/pictureSave';
import { EditPlaylistArtworkModal } from './components/EditPlaylistArtworkModal';
import { getPlaylistArtworkOverride, setPlaylistArtworkOverride, initPlaylistArtworkOverrides } from './lib/playlistArtwork';
import { loadLocalMedia, saveLocalMedia, createLocalPlaylist, parseBrowserAudioFiles } from './lib/localMedia';
import { SearchView, LibraryView, SettingsView } from './components/Views';
import { AtmosphereLayer } from './components/AtmosphereLayer';
import { QueueDrawer } from './components/QueueDrawer';
import { PlaylistAddButton } from './components/PlaylistAddButton';
import { SoundHeardle } from './components/SoundHeardle';
import { Toasts } from './components/Toasts';
import { ListenTogetherView } from './components/ListenTogetherView';
import { FriendsPopover } from './components/FriendsPopover';
import { useListenTogether } from './hooks/useListenTogether';
import { UpdateBanner } from './components/UpdateBanner';
import { useAutoUpdater } from './hooks/useAutoUpdater';
import { useSoundCloud } from './hooks/useSoundCloud';
import { useSpotify } from './hooks/useSpotify';
import { usePrefs, useAnimationClass, useLowResourceClass, loadPrefs, defaultPrefs } from './lib/prefs';
import { useRenderActivityInit, useSoftwareRenderingClass } from './lib/renderActivity';
import { applyOrder, orderFrom } from './lib/playlistOrder';
import { searchAudius, trendingAudius, isSoundCloudTrack } from './lib/audius';
import {
  useAudioEngine,
  EQ_RANGE,
  EQ_BAND_COUNTS,
  bandsFor,
  migrateEq,
  type BandCount,
} from './hooks/useAudioEngine';
import { VISUALIZER_MODES, type VisualizerMode } from './components/Visualizer';
import {
  BUILT_IN_THEMES,
  applyTheme,
  resolveTheme,
  matchTheme,
  loadCustomThemes,
  saveCustomThemes,
  themeFromAccent,
  THEME_ACTIVE_KEY,
  type ThemeDef,
  type ThemeMode,
} from './lib/themes';
import type { Playlist, Track, User } from './types';
import { desktopLogin, desktopLogout, setAuthToken, clearAuthToken, type StreamCandidate, type StreamPolicy, fmtTime } from './lib/soundcloud';
import { spotifyRedirectUri } from './lib/spotify';
import { StatsView } from './components/StatsView';
import { recordCompletedPlay } from './lib/stats';
import { sendLastFmNowPlaying, scrobbleLastFmTrack } from './lib/lastfm';
import { useArtworkColor } from './lib/artworkColor';
import { applyDynamicArtworkAccent, resetDynamicArtworkAccent } from './lib/themes';
import { detectSilenceFromWaveform } from './lib/waveformSilence';
import { applyCustomCss } from './lib/customCss';

/** Active EQ band count. Stored apart from the curve so the two stay in sync. */
const EQ_BAND_COUNT_KEY = 'sc9000:eqBands';

/** Anything other than 4, 8 or 16 falls back to 8. */
function readStoredBandCount(): BandCount {
  const raw = localStorage.getItem(EQ_BAND_COUNT_KEY);
  return raw === '4' || raw === '8' || raw === '16' ? (Number(raw) as BandCount) : 8;
}

/**
 * One entry of the view history behind the back / forward buttons.
 *
 * The buttons have to *work*, not merely look disabled, so each entry carries
 * what is needed to put that view back on screen: a playlist or artist has to be
 * re-shown, not just re-selected. `key` makes two visits to the same list
 * interchangeable - returning to where you already are is not a new step.
 */
type NavEntry =
  | { view: 'discover' | 'library' | 'friends' | 'settings' | 'stats'; key: string }
  | { view: 'search'; query: string; key: string }
  | { view: 'playlist'; playlist: Playlist; key: string }
  | { view: 'artist'; user: User; key: string }
  | { view: 'similar'; seed: Track; key: string };

export default function App() {
  const [toasts, setToasts] = useState<Array<{ id: number; msg: string }>>([]);
  const notify = useCallback((msg: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-2), { id, msg }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4000);
  }, []);

  const api = useSoundCloud(notify);
  const engine = useAudioEngine();
  const { prefs, update: setPref, replace: replacePrefs } = usePrefs();
  useAnimationClass(prefs.animations);
  useLowResourceClass(prefs.lowResourceMode);
  useRenderActivityInit();
  useSoftwareRenderingClass();
  const autoUpdater = useAutoUpdater();

  const [view, setView] = useState<View>('discover');
  const [query, setQuery] = useState('');
  const [activeQuery, setActiveQuery] = useState('');

  /* -------------------------- view history -------------------------- */

  /**
   * Back / forward for the whole app.
   *
   * A stack of entries plus an index into it. Opening something from anywhere
   * records a step and throws away whatever was ahead; reaching a view *through*
   * back or forward only moves the index. Doing both at once is what makes a
   * second press on Back undo the first press instead of going further back.
   *
   * The stack lives in a ref as well as state because the handlers need the
   * current index *inside* the same update that writes it. Deriving it from
   * state would mean calling `setHistory` with an updater that reads
   * `histIndex`, and that updater runs twice under StrictMode - the index would
   * be incremented twice for one click.
   */
  const [history, setHistory] = useState<NavEntry[]>([{ view: 'discover', key: 'discover' }]);
  const [histIndex, setHistIndex] = useState(0);
  const historyRef = useRef(history);
  const histIndexRef = useRef(0);

  /**
   * Bridges the drawer state into the long-lived hardware-back listener below.
   * The listener is registered before the drawer state exists, and re-binding it
   * on every drawer toggle would also re-bind the keyboard handlers.
   */
  const mobileNavRef = useRef<{ open: boolean; close: () => void }>({
    open: false,
    close: () => undefined,
  });

  /** Records a step. Re-opening the view already on screen is not a new step. */
  const pushNav = useCallback((entry: NavEntry) => {
    const h = historyRef.current;
    const i = histIndexRef.current;
    if (h[i]?.key === entry.key) return;
    const grown = [...h.slice(0, i + 1), entry];
    // 60 steps is far more than anyone clicks; the cap only stops an accidental
    // loop from growing the array without bound.
    const overflow = Math.max(0, grown.length - 60);
    const next = overflow ? grown.slice(overflow) : grown;
    const index = next.length - 1;
    historyRef.current = next;
    histIndexRef.current = index;
    setHistory(next);
    setHistIndex(index);
  }, []);

  const [settingsSection, setSettingsSection] = useState<string | undefined>(undefined);

  /** Switches view from a plain navigation control, and records the step. */
  const navTo = useCallback(
    (view: View, opts?: { section?: string }) => {
      if (view === 'settings') {
        setSettingsSection(opts?.section);
      } else {
        setSettingsSection(undefined);
      }
      if (view === 'search') {
        // The search view keeps whatever results it already has, so there is no
        // new query to carry; record it by view name alone.
        pushNav({ view: 'search', query: activeQuery, key: `search:${activeQuery}` });
        setView('search');
        return;
      }
      if (view === 'similar') {
        /*
         * The similar view is defined by its seed, so an entry without one
         * cannot be restored - Back would read `seed.id` off nothing. Recording
         * it only when a seed is already in memory keeps every entry restorable;
         * otherwise this is a plain view switch.
         */
        const seed = api.relatedSeed;
        if (seed) pushNav({ view: 'similar', seed, key: `similar:${seed.id}` });
        setView('similar');
        return;
      }
      pushNav({ view, key: view } as NavEntry);
      setView(view);
    },
    [pushNav, activeQuery, api.relatedSeed]
  );

  /**
   * Re-opens an entry.
   *
   * The playlist and artist branches reuse the object already on screen when the
   * ids match, so Back is instant instead of flashing a skeleton and refetching
   * a list that is still in memory.
   */
  const restoreNav = useCallback(
    (entry: NavEntry) => {
      if (entry.view === 'search') {
        setActiveQuery(entry.query);
        setView('search');
        return;
      }
      if (entry.view === 'playlist') {
        setView('playlist');
        if (api.currentPlaylist?.id !== entry.playlist.id) void api.loadPlaylist(entry.playlist);
        return;
      }
      if (entry.view === 'artist') {
        setView('playlist');
        if (api.currentPlaylist?.id !== `user-${entry.user.id}`) {
          void api.loadUserTracks(entry.user);
        }
        return;
      }
      if (entry.view === 'similar') {
        setView('similar');
        if (api.relatedSeed?.id !== entry.seed.id) void api.loadRelated(entry.seed);
        return;
      }
      setView(entry.view);
    },
    [api]
  );

  /** Steps the index without touching the stack. Shared by both directions. */
  const stepNav = useCallback(
    (delta: number) => {
      const target = histIndexRef.current + delta;
      const h = historyRef.current;
      if (target < 0 || target >= h.length) return;
      histIndexRef.current = target;
      setHistIndex(target);
      restoreNav(h[target]);
    },
    [restoreNav]
  );

  const goBack = useCallback(() => stepNav(-1), [stepNav]);
  const goForward = useCallback(() => stepNav(1), [stepNav]);

  /**
   * Alt+Left / Alt+Right.
   *
   * Safe to bind now that the Electron menu is gone - the old application menu
   * claimed Alt as its own accelerator, and it fired browser-style navigation
   * while typing in the search box. Inputs are skipped so the shortcut does not
   * fight with text editing.
   */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || (e.target as HTMLElement)?.isContentEditable) {
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goBack();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        goForward();
      }
    };

    /**
     * Mouse side buttons (back / forward).
     * Button 3 is Back (Mouse 4), Button 4 is Forward (Mouse 5).
     */
    const onMouseUp = (e: MouseEvent) => {
      if (e.button === 3) {
        e.preventDefault();
        e.stopPropagation();
        goBack();
      } else if (e.button === 4) {
        e.preventDefault();
        e.stopPropagation();
        goForward();
      }
    };

    const onAuxClick = (e: MouseEvent) => {
      if (e.button === 3 || e.button === 4) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    window.addEventListener('keydown', onKey);
    window.addEventListener('mouseup', onMouseUp);
    window.addEventListener('auxclick', onAuxClick);

    // Shell-level navigation command from Electron
    const offNav = window.desktop?.onNavCommand?.((action) => {
      if (action === 'back') {
        // On Android this is the hardware/gesture back button. An open drawer
        // closes first, then the app's own history, and only then the app.
        if (mobileNavRef.current.open) {
          mobileNavRef.current.close();
          return;
        }
        if (histIndexRef.current > 0) goBack();
        else if (isNativeApp()) void window.desktop?.minimizeWindow?.();
      } else if (action === 'forward') goForward();
    });

    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mouseup', onMouseUp);
      window.removeEventListener('auxclick', onAuxClick);
      offNav?.();
    };
  }, [goBack, goForward]);

  const [sidebarPlaylists, setSidebarPlaylists] = useState<Playlist[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [loginPending, setLoginPending] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [manualToken, setManualToken] = useState('');
  const [manualPending, setManualPending] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [friendsDrawerOpen, setFriendsDrawerOpen] = useState(false);
  const [statsFriendCode, setStatsFriendCode] = useState<string | null>(null);
  const [heardleOpen, setHeardleOpen] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  mobileNavRef.current.open = mobileSidebarOpen;
  mobileNavRef.current.close = () => setMobileSidebarOpen(false);

  // Local & Server Media Library state
  const [localPlaylists, setLocalPlaylists] = useState<Playlist[]>([]);
  const [localTracks, setLocalTracks] = useState<Track[]>([]);
  const [addMediaOpen, setAddMediaOpen] = useState(false);
  const [addMediaTargetPlaylistId, setAddMediaTargetPlaylistId] = useState<string | null>(null);
  const [addMediaInitialTab, setAddMediaInitialTab] = useState<'pc' | 'server' | 'spotify' | 'youtube'>('pc');
  const [playlistContextMenu, setPlaylistContextMenu] = useState<PlaylistContextMenuState | null>(null);
  const [trackContextMenu, setTrackContextMenu] = useState<TrackContextMenuState | null>(null);
  const [artistContextMenu, setArtistContextMenu] = useState<ArtistContextMenuState | null>(null);
  const [editingArtworkPlaylist, setEditingArtworkPlaylist] = useState<Playlist | null>(null);
  const [artworkSyncCounter, setArtworkSyncCounter] = useState(0);
  const [isWindowDragging, setIsWindowDragging] = useState(false);

  // Load saved local and server media on boot, and initialize persistent artwork overrides
  useEffect(() => {
    initPlaylistArtworkOverrides().then(() => {
      setArtworkSyncCounter((c) => c + 1);
    });

    loadLocalMedia().then(({ playlists, tracks }) => {
      if (playlists?.length) {
        const withOverrides = playlists.map((pl) => {
          const override = getPlaylistArtworkOverride(pl.id);
          return override ? { ...pl, artwork: override } : pl;
        });
        setLocalPlaylists(withOverrides);
      }
      if (tracks?.length) setLocalTracks(tracks);
    });
  }, []);

  // Player state
  const [track, setTrack] = useState<Track | null>(null);
  const [queue, setQueue] = useState<Track[]>([]);
  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [time, setTime] = useState(0);
  const [dur, setDur] = useState(0);
  /**
   * Volume starts at the remembered level when the user asked for that, and at
   * the default otherwise. Read once at mount: re-deriving it on every
   * preference change would yank the volume back up the moment it was nudged
   * down with the mouse.
   */
  const [volume, setVolume] = useState(() => {
    const saved = loadPrefs();
    return saved.rememberVolume ? saved.volume : 0.55;
  });
  const [muted, setMuted] = useState(false);
  const [rate, setRateState] = useState<number>(() => loadPrefs().playbackRate);
  const [preservePitch, setPreservePitchState] = useState<boolean>(
    () => loadPrefs().preservePitch
  );
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState<'off' | 'all' | 'one'>('off');
  // Audius catalog state: results and the query they answered, separate from
  // the SoundCloud search so switching sources never clobbers either one.
  const [audiusResults, setAudiusResults] = useState<Track[]>([]);
  const [audiusResultsQuery, setAudiusResultsQuery] = useState('');
  const [audiusSearching, setAudiusSearching] = useState(false);
  // Spotify catalog state, mirroring Audius: results are kept apart so switching
  // sources never clobbers another catalog's list.
  const [spotifyResults, setSpotifyResults] = useState<Track[]>([]);
  const [spotifyResultsQuery, setSpotifyResultsQuery] = useState('');
  const [spotifySearching, setSpotifySearching] = useState(false);
  const [spotifyLiked, setSpotifyLiked] = useState<Track[]>([]);
  const [spotifyPlaylists, setSpotifyPlaylists] = useState<Playlist[]>([]);
  const [spotifyLibLoading, setSpotifyLibLoading] = useState(false);
  const [spotifyLibLoaded, setSpotifyLibLoaded] = useState(false);
  const [spotifyLoginPending, setSpotifyLoginPending] = useState(false);
  const [spotifyError, setSpotifyError] = useState<string | null>(null);
  const [spotifyPlaylist, setSpotifyPlaylist] = useState<Playlist | null>(null);
  const [spotifyRedirect, setSpotifyRedirect] = useState('http://127.0.0.1:8888/callback');
  const [trending, setTrending] = useState<Track[]>([]);
  const [trendingLoading, setTrendingLoading] = useState(false);
  const trendingFetchedRef = useRef(false);
  const [themes, setThemes] = useState<ThemeDef[]>(() => {
    const built = [...BUILT_IN_THEMES];
    try {
      return [...loadCustomThemes(), ...built];
    } catch {
      return built;
    }
  });
  const [themeId, setThemeId] = useState<string>(
    () => localStorage.getItem(THEME_ACTIVE_KEY) ?? BUILT_IN_THEMES[0].id
  );
  const [clientIdReady, setClientIdReady] = useState(false);
  const [eqCount, setEqCountState] = useState<BandCount>(() => readStoredBandCount());
  const [eq, setEq] = useState<number[]>(() => {
    // The saved curve is resampled to whatever band count is active, so an 8
    // band user keeps the shape of a curve they tuned while on 16.
    const count = readStoredBandCount();
    try {
      const raw = localStorage.getItem('sc9000:eq');
      if (raw) {
        const saved = JSON.parse(raw) as number[];
        if (Array.isArray(saved)) return migrateEq(saved, count);
      }
    } catch {
      /* ignore a corrupt value */
    }
    return bandsFor(count).map(() => 0);
  });
  // 'bars' is no longer offered, so it is not the fallback either: a profile that
// still has it stored fails the VISUALIZER_MODES check below and lands here.
const [visualizer, setVisualizer] = useState<VisualizerMode>('wave');

  /**
   * Themes are a set of CSS custom properties on <html>; nothing else needs to
   * know a theme name exists. The active theme is re-applied whenever the
   * picker or settings.json changes which one is selected.
   */
  useEffect(() => {
    const active = resolveTheme(themeId, themes);
    applyTheme(active);
    try {
      localStorage.setItem(THEME_ACTIVE_KEY, active.id);
    } catch {
      /* ignore */
    }
  }, [themeId, themes]);

  /**
   * Custom CSS live styling (Vencord style).
   * Injects or updates <style id="abbadon-custom-css"> instantly in real-time.
   */
  useEffect(() => {
    applyCustomCss(prefs.customCss, prefs.customCssEnabled);
  }, [prefs.customCss, prefs.customCssEnabled]);

  /**
   * Syncs custom.css file from disk and listens to external edits (e.g. from VS Code).
   */
  useEffect(() => {
    const bridge = window.desktop;
    if (!bridge?.loadCustomCss) return;

    void bridge.loadCustomCss().then((res) => {
      if (res?.ok && typeof res.content === 'string') {
        if (res.content.trim() && res.content !== prefs.customCss) {
          setPref('customCss', res.content);
        } else if (!res.content.trim() && prefs.customCss.trim() && bridge.saveCustomCss) {
          void bridge.saveCustomCss(prefs.customCss);
        }
      }
    });

    const cleanup = bridge.onCustomCssChange?.((content) => {
      setPref('customCss', content);
      notify('Custom CSS reloaded from disk');
    });

    return () => {
      cleanup?.();
    };
  }, []);

  /**
   * Debounced persistence of Custom CSS to disk file.
   */
  useEffect(() => {
    const bridge = window.desktop;
    if (!bridge?.saveCustomCss) return;
    const timer = setTimeout(() => {
      void bridge.saveCustomCss!(prefs.customCss);
    }, 400);
    return () => clearTimeout(timer);
  }, [prefs.customCss]);

  /**
   * Persists the EQ so the chosen curve survives a restart. On boot the saved
   * curve is resampled to the active band count, which is what keeps a 4-band
   * user from being handed a 16-band curve.
   */
  useEffect(() => {
    try {
      const raw = localStorage.getItem('sc9000:eq');
      if (raw) {
        const saved = JSON.parse(raw) as number[];
        if (Array.isArray(saved)) {
          const gains = migrateEq(saved, eqCount);
          setEq(gains);
          engine.setEq(gains);
        }
      }
      const v = localStorage.getItem('sc9000:visualizer') as VisualizerMode | null;
      if (v && VISUALIZER_MODES.some((m) => m.id === v)) setVisualizer(v);
    } catch {
      /* ignore a corrupt value */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Switching band count resamples the current curve instead of resetting it,
   * so the user's shape is preserved when they compare 8 against 16 bands.
   * The stored count and curve are updated together so they never disagree.
   */
  const changeBandCount = useCallback(
    (count: BandCount) => {
      const next = migrateEq(eqRef.current, count);
      engine.setBandCount(count);
      setEqCountState(count);
      setEq(next);
      engine.setEq(next);
      try {
        localStorage.setItem(EQ_BAND_COUNT_KEY, String(count));
        localStorage.setItem('sc9000:eq', JSON.stringify(next));
      } catch {
        /* ignore */
      }
    },
    [engine]
  );

  /**
   * settings.json in the Electron userData folder seeds the state on launch
   * and overrides whatever localStorage holds, which is how a preset gets
   * shipped without touching the UI. Runs after the localStorage read above,
   * so a value present in the file always wins.
   */
  useEffect(() => {
    const bridge = window.desktop;
    if (!bridge?.loadSettings) return;

    let cancelled = false;
    void bridge.loadSettings().then((res) => {
      if (cancelled || !res?.ok || !res.data) return;
      const d = res.data;

      if (Array.isArray(d.eq)) {
        // The band count has to be settled before the curve, so a file that
        // ships both is applied in the order they depend on each other.
        const declared = d.eqBands === 4 || d.eqBands === 8 || d.eqBands === 16
          ? (d.eqBands as BandCount)
          : eqCount;
        const gains = migrateEq(d.eq, declared);
        changeBandCount(declared);
        setEq(gains);
        engine.setEq(gains);
        try {
          localStorage.setItem('sc9000:eq', JSON.stringify(gains));
        } catch {
          /* ignore */
        }
      }

      // A theme can be a built-in name, a custom theme id, or a full object for
      // a one-off accent, so all three are accepted. An unknown name is
      // ignored rather than silently snapping to the default.
if (typeof d.theme === 'string') {
        const known = matchTheme(d.theme, themes);
        if (known) setThemeId(known.id);
      } else if (d.theme && typeof d.theme === 'object') {
        const made = themeFromAccent(
          (d.theme as { accent?: string }).accent ?? BUILT_IN_THEMES[0].accent,
          ((d.theme as { mode?: string }).mode as ThemeMode) ?? 'dark'
        );
        setThemes((prev) => [made, ...prev.filter((t) => t.id !== made.id)]);
        setThemeId(made.id);
      }

      const v = d.visualizer as VisualizerMode | undefined;
      if (v && VISUALIZER_MODES.some((m) => m.id === v)) {
        setVisualizer(v);
        changeVisualizer(v);
      }

      if (d.autodiscovery === 'on' || d.autodiscovery === 'off') {
        localStorage.setItem('sc9000:autodiscovery', d.autodiscovery);
      }

      if (d.proxy && typeof d.proxy === 'object') {
        const p = d.proxy as any;
        if (typeof p.enabled === 'boolean') setPref('proxyEnabled', p.enabled);
        if (p.mode) setPref('proxyMode', p.mode);
        if (p.preset) setPref('proxyPreset', p.preset);
      }

      if (typeof d.customTitleBar === 'boolean') {
        setPref('customTitleBar', d.customTitleBar);
      }
      if (d.titleBarButtons === 'discord' || d.titleBarButtons === 'windows') {
        setPref('titleBarButtons', d.titleBarButtons);
      }
      // The main process uses the same file to decide whether to open a Discord
      // IPC socket, so keep the visible toggle in sync with a shipped preset.
      if (typeof d.discordRpcEnabled === 'boolean') {
        setPref('discordRpcEnabled', d.discordRpcEnabled);
      }
    });

    // Synchronize saved proxy preferences with the Electron network session
    if (bridge?.setProxyConfig && prefs.proxyEnabled) {
      void bridge.setProxyConfig({
        enabled: prefs.proxyEnabled,
        mode: prefs.proxyMode,
        preset: prefs.proxyPreset,
        customProtocol: prefs.proxyCustomProtocol,
        customHost: prefs.proxyCustomHost,
        customPort: prefs.proxyCustomPort,
        customAuth: prefs.proxyCustomAuth,
        customUser: prefs.proxyCustomUser,
        customPass: prefs.proxyCustomPass,
        customUrl: prefs.proxyCustomUrl,
      });
    }

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const changeVisualizer = useCallback((m: VisualizerMode) => {
    setVisualizer(m);
    try {
      localStorage.setItem('sc9000:visualizer', m);
    } catch {
      /* ignore */
    }
  }, []);

  /**
   * EQ drags fire at the pointer's polling rate, which can be several hundred
   * events per second. Routing every one of them straight into setState made
   * dragging feel heavy, and writing localStorage synchronously on each event
   * blocked the main thread. Now only the newest value of a frame is applied,
   * and the write happens once the drag settles.
   */
  const pendingEq = useRef<number[] | null>(null);
  const eqFrame = useRef(0);
  const eqSaveTimer = useRef(0);

  /**
   * The live curve, readable from callbacks. changeEq is throttled through a
   * frame, so reading React state here would hand back a stale array.
   */
  const eqRef = useRef<number[]>(eq);
  eqRef.current = eq;

  const changeEq = useCallback(
    (gains: number[]) => {
      pendingEq.current = gains;
      if (eqFrame.current) return;

      eqFrame.current = requestAnimationFrame(() => {
        eqFrame.current = 0;
        const next = pendingEq.current;
        pendingEq.current = null;
        if (!next) return;
        setEq(next);
        engine.setEq(next);

        window.clearTimeout(eqSaveTimer.current);
        eqSaveTimer.current = window.setTimeout(() => {
          try {
            localStorage.setItem('sc9000:eq', JSON.stringify(next));
          } catch {
            /* ignore */
          }
        }, 400);
      });
    },
    [engine]
  );

  // Make sure a drag that ends with the window closing still gets persisted.
  useEffect(
    () => () => {
      if (eqFrame.current) {
        cancelAnimationFrame(eqFrame.current);
        eqFrame.current = 0;
      }
      const last = pendingEq.current;
      pendingEq.current = null;
      if (last) {
        try {
          localStorage.setItem('sc9000:eq', JSON.stringify(last));
        } catch {
          /* ignore */
        }
      }
    },
    []
  );

  const queueRef = useRef<Track[]>([]);
  queueRef.current = queue;
  const trackRef = useRef<Track | null>(null);
  trackRef.current = track;
  const playingRef = useRef(false);
  playingRef.current = playing;
  const timeRef = useRef(0);
  timeRef.current = time;

  // Spotify lives entirely on its own transport (the Web Playback SDK owns the
  // audio), so its state is mirrored back into the same playing/time/dur state
  // the player bar already renders - but only while a Spotify track is current,
  // otherwise a stray SDK event would fight the HTMLAudioElement engine.
  const spotify = useSpotify({
    onState: (s) => {
      if (trackRef.current?.source !== 'spotify') return;
      setPlaying(!s.paused);
      setTime(s.position / 1000);
      if (s.duration > 0) setDur(s.duration / 1000);
      // Spotify advances its own queue; follow the current track so the title,
      // art and duration do not keep describing the track we started with.
      const meta = s.track;
      if (meta && meta.uri && meta.uri !== trackRef.current.uri) {
        const secs = Math.round(meta.durationMs / 1000);
        setTrack({
          id: meta.id ?? meta.uri,
          title: meta.title,
          artist: meta.artist,
          duration: secs,
          durationFormatted: `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`,
          artwork: meta.artwork,
          genre: '',
          permalinkUrl: meta.uri,
          source: 'spotify',
          uri: meta.uri,
        });
      }
    },
    onError: (message) => notify(`Spotify: ${message}`),
  });
  // Kept in a ref so callbacks below can reach the (identity-unstable) hook
  // result without taking it as a dependency and being rebuilt every render.
  const spotifyRef = useRef(spotify);
  spotifyRef.current = spotify;

  // The library is the account's own likes. It used to be derived by
  // intersecting `charts` (a fixed list of ~24 popular tracks) with the liked
  // ids, which is why it was always empty for real accounts.
  const likedTracks = api.likedTracks;

  const stats = api.stats();

  /* ----------------------------- playback ----------------------------- */

  /**
   * The formats available for the track currently loaded, and how far the
   * retry ladder has walked. A stream that errors is not necessarily dead:
   * SoundCloud issues a separate CDN link per transcoding, and one codec can
   * 403 while another plays fine, so the next candidate is tried before the
   * track is declared unplayable.
   */
  const streamsRef = useRef<StreamCandidate[]>([]);
  const streamPolicyRef = useRef<StreamPolicy>('UNKNOWN');
  /**
   * Fetches the next format when the current one is refused. Nothing is
   * resolved past the first link until playback proves it needs more, because
   * walking every transcoding up front is what made each track wait on a
   * request per codec before its first second of audio.
   */
  const streamNextRef = useRef<(() => Promise<StreamCandidate | null>) | null>(null);
  /** Keeps a second error event from walking two rungs during one resolution. */
  const advancingRef = useRef(false);
  /**
   * Whether the loaded track is only a 30 second preview. Kept alongside the
   * policy flag because the end of a preview is a normal end event, and without
   * this the queue just silently advanced as if the whole track had played.
   */
  const previewRef = useRef(false);
  const retryIndexRef = useRef(0);

  /**
   * Monotonic token for "which track is being switched to".
   *
   * Comparing against React state after the await was unreliable: state is not
   * committed until React re-renders, so a stale resolution could win the race
   * and load the previous track while the UI already showed the new one. This
   * is set synchronously, so only the newest request can ever write to the
   * player.
   */
  const loadTokenRef = useRef(0);

  /** True while a track switch is waiting on its stream link. */
  const switchingRef = useRef(false);

  /** Consecutive playback resolution failures to prevent infinite skip storms. */
  const consecutiveFailuresRef = useRef(0);

  /** Reference to listenTogether api for remote control state and stopSync. */
  const listenTogetherRef = useRef<ReturnType<typeof useListenTogether> | null>(null);

  /** Track id that fired nearEnd to prevent duplicate nearEnd triggers. */
  const nearFiredTrackIdRef = useRef<string | null>(null);

  /** Tracking for 95% listen completion (stats, history, last.fm) */
  const trackStartTimeRef = useRef<number>(Math.floor(Date.now() / 1000));
  const hasCompletedPlayRef = useRef<boolean>(false);

  const playTrack = useCallback(
    async (t: Track, q: Track[] = [], forcePlay = false) => {
      // If the user manually picks a track while following a friend, exit following mode
      if (!forcePlay && listenTogetherRef.current?.syncSession.mode === 'following') {
        listenTogetherRef.current.stopSync();
      }

      // An explicit pick supersedes any related-track request still in flight.
      navToken.current += 1;
      setQueue(q.length ? q : [t]);

      // Spotify is a second transport: the Web Playback SDK owns the audio, so
      // there is no stream to resolve and nothing for the HTML engine to load.
      if (t.source === 'spotify') {
        if (trackRef.current?.id === t.id && trackRef.current?.source === 'spotify') {
          if (forcePlay) {
            if (!playingRef.current) void spotifyRef.current.resume();
            return;
          }
          if (playingRef.current) void spotifyRef.current.pause();
          else void spotifyRef.current.resume();
          return;
        }
        // Silence the element engine so it cannot bleed over the SDK.
        engine.pause();
        setTrack(t);
        setPlaying(true);
        setBuffering(false);
        setTime(0);
        setDur(t.duration);
        retryIndexRef.current = 0;
        streamsRef.current = [];
        const uris = (q.length ? q : [t])
          .filter((x) => x.source === 'spotify' && x.uri)
          .map((x) => x.uri as string);
        hasCompletedPlayRef.current = false;
        trackStartTimeRef.current = Math.floor(Date.now() / 1000);
        if (prefs.lastFmEnabled) {
          void sendLastFmNowPlaying(t, prefs);
        }
        void spotifyRef.current.playTrack(t, uris).catch((err) => {
          setPlaying(false);
          notify(err instanceof Error ? err.message : 'Spotify playback failed');
        });
        return;
      }

      if (trackRef.current?.id === t.id) {
        if (switchingRef.current) {
          // Track is already in the middle of loading/switching; ignore duplicate rapid clicks
          return;
        }

        const active = engine.getActive();
        const hasValidAudio =
          active &&
          Boolean(active.src || active.currentSrc) &&
          !active.error &&
          streamsRef.current.length > 0;

        if (hasValidAudio) {
          if (!forcePlay) {
            setPlaying((p) => {
              if (p) engine.pause();
              else void engine.play();
              return !p;
            });
            return;
          } else if (playingRef.current) {
            // Already actively playing this track; ignore redundant start command
            return;
          }
        }
      }

      // Switching away from a Spotify track onto an element-engine track: stop
      // the SDK device so the two transports are never audible at once.
      if (trackRef.current?.source === 'spotify') void spotifyRef.current.pause();

      const token = ++loadTokenRef.current;
      // Without a crossfade the outgoing track stops immediately. Leaving it
      // running while the next link resolves was what made a skip look like it
      // had been ignored: the previous track kept playing over the new metadata.
      // With one, it stays audible so `play()` can fade it out underneath the
      // incoming track - exactly the overlap the setting promises.
      if (engine.crossfade() <= 0) engine.pause();
      switchingRef.current = true;

      setTrack(t);
      setPlaying(true);
      setTime(0);
      setDur(t.duration);
      retryIndexRef.current = 0;
      streamsRef.current = [];
      streamPolicyRef.current = 'UNKNOWN';
      streamNextRef.current = null;
      advancingRef.current = false;
      previewRef.current = false;

      let buffTimer: number | null = window.setTimeout(() => {
        setBuffering(true);
      }, 250);

      if (prefs.autoTrimSilence && t.waveformUrl && t.duration > 5) {
        void detectSilenceFromWaveform(t.waveformUrl, t.duration).then((bounds) => {
          if (bounds && (bounds.startSilenceSec > 0 || bounds.endSilenceSec < t.duration)) {
            engine.setSilenceBounds(bounds.startSilenceSec, bounds.endSilenceSec);
          }
        });
      }

      let resolveTimer: number | undefined;
      try {
        // A resolve that never settles left the optimistic spinner on screen
        // forever; cap it and fall through to the normal error path.
        const resolved = await Promise.race([
          api.resolveStreams(t),
          new Promise<never>((_, reject) => {
            resolveTimer = window.setTimeout(
              () => reject(new Error('Stream lookup timed out')),
              20000
            );
          }),
        ]);
        const { candidates, policy, previewOnly, drmOnly, next, unblockedFull, actualDuration, waveformUrl } =
          resolved;
        if (token !== loadTokenRef.current) return;

        streamsRef.current = candidates;
        streamPolicyRef.current = policy;
        streamNextRef.current = next ?? null;
        previewRef.current = previewOnly;
        switchingRef.current = false;

        if (actualDuration && actualDuration > 0) {
          setDur(actualDuration);
          setTrack((prev) =>
            prev ? { ...prev, duration: actualDuration, durationFormatted: fmtTime(actualDuration) } : prev
          );
        }

        if (prefs.autoTrimSilence) {
          const wUrl = waveformUrl || t.waveformUrl;
          const durSec = actualDuration || t.duration;
          if (wUrl && durSec > 5) {
            void detectSilenceFromWaveform(wUrl, durSec).then((bounds) => {
              if (bounds && (bounds.startSilenceSec > 0 || bounds.endSilenceSec < durSec)) {
                engine.setSilenceBounds(bounds.startSilenceSec, bounds.endSilenceSec);
              }
            });
          }
        }

        if (candidates.length === 0) {
          consecutiveFailuresRef.current += 1;
          engine.load(null);
          setBuffering(false);
          setPlaying(false);
          if (consecutiveFailuresRef.current >= 3) {
            notify(
              'Playback stopped: multiple tracks in a row failed to load (possible SoundCloud rate limit or network issue)'
            );
            return;
          }
          notify(
            policy === 'BLOCK'
              ? `"${t.title}" is not available in this region`
              : drmOnly
                ? `"${t.title}" is DRM protected and cannot be played here`
                : `"${t.title}" is no longer available on SoundCloud`
          );
          return;
        }

        consecutiveFailuresRef.current = 0;

        if (unblockedFull) {
          notify(`"${t.title}" — Full track unblocked`);
        } else if (previewOnly) {
          notify(`"${t.title}" (SoundCloud Go+) — 30s preview`);
        }

        engine.load(candidates[0].url);
        await engine.play();
        hasCompletedPlayRef.current = false;
        trackStartTimeRef.current = Math.floor(Date.now() / 1000);
        if (prefs.lastFmEnabled) {
          void sendLastFmNowPlaying(t, prefs);
        }
      } catch (err) {
        if (token !== loadTokenRef.current) return;
        engine.load(null);
        setBuffering(false);
        setPlaying(false);
        notify(
          `Could not play "${t.title}": ${err instanceof Error ? err.message : 'failed to resolve stream'}`
        );
      } finally {
        if (resolveTimer) window.clearTimeout(resolveTimer);
        if (buffTimer) {
          window.clearTimeout(buffTimer);
          buffTimer = null;
        }
        if (token === loadTokenRef.current) {
          switchingRef.current = false;
        }
      }
    },
    [api, engine, notify]
  );

  const next = useCallback(() => {
    const q = queueRef.current;
    if (q.length === 0) return;
    if (shuffle) {
      const pick = q[Math.floor(Math.random() * q.length)];
      void playTrack(pick, q);
      return;
    }
    const cur = trackRef.current;
    const i = cur ? q.findIndex((t) => t.id === cur.id) : -1;
    const n = (i + 1) % q.length;
    void playTrack(q[n], q);
  }, [playTrack, shuffle]);

  /**
   * Autodiscovery: instead of looping whatever queue the track came from, ask
   * SoundCloud for something in the same vein and keep the run going.
   *
   * `discoverRef` stays locked for the whole fetch so a second track ending
   * cannot stack requests, and it is only released once the new queue is in
   * place, which is what makes the related list the queue. A seed with nothing
   * to offer falls back to the normal queue so playback never dead-ends.
   */
  const discoverRef = useRef(false);

  /**
   * Bumped whenever the listener picks a track by hand. A pending related
   * request that lands afterwards would otherwise yank playback away from the
   * track the user just chose.
   */
  const navToken = useRef(0);

  const discoverMore = useCallback(
    async (seed: Track) => {
      if (discoverRef.current) return;
      discoverRef.current = true;
      const token = navToken.current;
      let found: Track[] = [];
      try {
        found = (await api.loadRelated(seed)).filter(
          (t) => t.id !== seed.id && t.duration > 0
        );
      } catch {
        found = [];
      }
      discoverRef.current = false;

      // Stale: the user moved on while the request was in flight.
      if (token !== navToken.current) return;

      if (found.length > 0) {
        // The related list becomes the queue, so this can keep drifting.
        await playTrack(found[0], found);
        notify(`Playing something like ${seed.title}`);
      } else {
        notify(`Nothing new for ${seed.title}`);
        setPlaying(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [api.loadRelated, playTrack, notify]
  );

  const [loadingSimilarQueue, setLoadingSimilarQueue] = useState(false);

  /**
   * Fill the rest of the queue on demand.
   *
   * Fetches related tracks and inserts them right after the current one, so they
   * play next rather than at the end, without interrupting what is playing.
   */
  const triggerEndOfQueue = useCallback(async () => {
    const cur = trackRef.current;
    const seed = cur || queueRef.current[queueRef.current.length - 1];
    if (!seed) {
      notify('Play a track first to fill the queue');
      return;
    }
    setLoadingSimilarQueue(true);
    notify(`Looking for tracks similar to "${seed.title}"...`);
    try {
      const found = (await api.loadRelated(seed)).filter(
        (t) => t.id !== seed.id && t.duration > 0
      );
      if (found.length > 0) {
        const currentQueue = queueRef.current;
        const curIdx = cur ? currentQueue.findIndex((t) => t.id === cur.id) : -1;

        // Drop anything already queued.
        const existingIds = new Set(currentQueue.map((t) => t.id));
        const uniqueFound = found.filter((t) => !existingIds.has(t.id));
        const toAdd = uniqueFound.length > 0 ? uniqueFound : found;

        let nextQueue: Track[];
        if (curIdx !== -1) {
          // Insert straight after the playing track so these are the next ones heard.
          nextQueue = [
            ...currentQueue.slice(0, curIdx + 1),
            ...toAdd,
            ...currentQueue.slice(curIdx + 1),
          ];
        } else if (cur) {
          nextQueue = [cur, ...toAdd];
        } else {
          nextQueue = [...currentQueue, ...toAdd];
        }

        queueRef.current = nextQueue;
        setQueue(nextQueue);
        notify(`Added ${toAdd.length} tracks to the queue - they play after "${seed.title}"`);
      } else {
        notify(`No similar tracks found for "${seed.title}"`);
      }
    } catch {
      notify('Could not load similar tracks');
    } finally {
      setLoadingSimilarQueue(false);
    }
  }, [api, notify]);

  /**
   * Append related tracks to the end of the queue, based on the last queued
   * track, without interrupting playback.
   */
  const appendSimilarToQueue = useCallback(async () => {
    const q = queueRef.current;
    const seed = q.length > 0 ? q[q.length - 1] : trackRef.current;
    if (!seed) {
      notify('The queue is empty - play something first');
      return;
    }
    setLoadingSimilarQueue(true);
    notify('Fetching similar tracks for the end of the queue...');
    try {
      const existingIds = new Set(q.map((t) => t.id));
      const found = (await api.loadRelated(seed)).filter(
        (t) => !existingIds.has(t.id) && t.duration > 0
      );
      if (found.length > 0) {
        setQueue((prev) => [...prev, ...found]);
        notify(`Added ${found.length} similar tracks to the end of the queue`);
      } else {
        notify(`No new similar tracks for "${seed.title}"`);
      }
    } catch {
      notify('Could not load similar tracks');
    } finally {
      setLoadingSimilarQueue(false);
    }
  }, [api, notify]);

  const clearQueue = useCallback(() => {
    if (trackRef.current) {
      setQueue([trackRef.current]);
      notify('Queue cleared (kept the current track)');
    } else {
      setQueue([]);
      notify('Queue cleared');
    }
  }, [notify]);

  /**
   * Appends one track to the end of the queue.
   *
   * Unlike `appendSimilarToQueue` this never fetches anything and never touches
   * playback: it is the explicit "play this later" action, so a track that is
   * already queued is reported rather than added twice.
   */
  const addToQueue = useCallback(
    (t: Track) => {
      if (queueRef.current.some((q) => q.id === t.id)) {
        notify(`"${t.title}" is already in the queue`);
        return;
      }
      setQueue((prev) => [...prev, t]);
      notify(`Added "${t.title}" to the queue`);
    },
    [notify]
  );

  /**
   * Inserts one track right after the currently playing track in the queue,
   * so it will play as the very next track.
   */
  const playNext = useCallback(
    (t: Track) => {
      const cur = trackRef.current;
      setQueue((prev) => {
        const remaining = prev.filter((q) => q.id !== t.id);
        if (!cur) {
          return [t, ...remaining];
        }
        const curIndex = remaining.findIndex((q) => q.id === cur.id);
        if (curIndex === -1) {
          return [t, ...remaining];
        }
        const nextQueue = [...remaining];
        nextQueue.splice(curIndex + 1, 0, t);
        return nextQueue;
      });
      notify(`"${t.title}" will play next`);
    },
    [notify]
  );

  const prev = useCallback(() => {
    const q = queueRef.current;
    if (q.length === 0) return;
    const cur = trackRef.current;
    const pos = cur?.source === 'spotify' ? timeRef.current : engine.currentTime();
    if (pos > 3) {
      if (cur?.source === 'spotify') void spotifyRef.current.seek(0);
      else engine.seek(0);
      return;
    }
    const i = cur ? q.findIndex((t) => t.id === cur.id) : -1;
    const p = (i - 1 + q.length) % q.length;
    void playTrack(q[p], q);
  }, [engine, playTrack]);

  const toggle = useCallback(() => {
    if (!trackRef.current) return;
    // Spotify's SDK reports its own paused/playing state, so there is no
    // optimistic flip here - the state callback drives the UI.
    if (trackRef.current.source === 'spotify') {
      if (playingRef.current) void spotifyRef.current.pause();
      else void spotifyRef.current.resume();
      return;
    }
    setPlaying((p) => {
      if (p) engine.pause();
      else void engine.play();
      return !p;
    });
  }, [engine]);

  /** Time-bar seeking that follows whichever transport the track uses. */
  const seekTo = useCallback(
    (sec: number) => {
      if (trackRef.current?.source === 'spotify') void spotifyRef.current.seek(sec * 1000);
      else engine.seek(sec);
      listenTogetherRef.current?.broadcastSeek(sec);
    },
    [engine]
  );

  /* ---------------------- listen together / friends ---------------------- */
  const listenTogether = useListenTogether({
    currentTrack: track,
    isPlaying: playing,
    currentTime: time,
    duration: dur,
    defaultUsername: api.me?.username,
    defaultAvatarUrl: api.me?.avatarUrl,
    onPlayTrack: async (remoteTrack) => {
      await playTrack(remoteTrack, [remoteTrack], true);
    },
    onPlay: () => {
      if (!playingRef.current) {
        if (trackRef.current?.source === 'spotify') void spotifyRef.current.resume();
        else void engine.play();
        setPlaying(true);
      }
    },
    onPause: () => {
      if (playingRef.current) {
        if (trackRef.current?.source === 'spotify') void spotifyRef.current.pause();
        else engine.pause();
        setPlaying(false);
      }
    },
    onSeek: (seconds) => {
      if (trackRef.current?.source === 'spotify') void spotifyRef.current.seek(seconds * 1000);
      else engine.seek(seconds);
    },
    notify,
  });
  listenTogetherRef.current = listenTogether;

  const onlineFriendsCount = useMemo(() => {
    return listenTogether.friends.filter((f) => listenTogether.presences[f.code]?.online).length;
  }, [listenTogether.friends, listenTogether.presences]);

  // Media element -> React state
  useEffect(() => {
    // Media element -> React state. The engine owns two playback elements and
    // only one is audible at a time, so handlers are attached to both and each
    // one ignores events from elements that are not the current or next target.
    // Otherwise a crossfade's outgoing pause, or the standby element quietly
    // buffering, would read as the user pausing the track they asked for.
    const els = engine.audioElements();
    if (!els.length) return;

    let stallTimer: number | null = null;
    const clearStallTimer = () => {
      if (stallTimer) {
        window.clearTimeout(stallTimer);
        stallTimer = null;
      }
    };

    let lastReportedTime = 0;
    // A `timeupdate` can keep firing while a stream is stalled, so the stall
    // timer is only cleared when the playhead actually moves forward.
    let lastSeenTime = 0;
    let lastProgressAt = Date.now();
    let lastSrc = '';
    const onTime = (a: HTMLAudioElement) => () => {
      if (a !== engine.getActive()) return;
      const curTime = a.currentTime;
      if (curTime > lastSeenTime + 0.05 || curTime < lastSeenTime) {
        lastSeenTime = curTime;
        lastProgressAt = Date.now();
        clearStallTimer();
      }
      if (Math.abs(curTime - lastReportedTime) >= 0.5 || curTime < lastReportedTime) {
        lastReportedTime = curTime;
        setTime(curTime);
      }

      // Accurate 95% listen completion tracking
      if (!hasCompletedPlayRef.current && a.duration > 8 && a.currentTime >= a.duration * 0.95) {
        hasCompletedPlayRef.current = true;
        const cur = trackRef.current;
        if (cur && !previewRef.current) {
          recordCompletedPlay(cur);
          api.pushHistory(cur);
          if (prefs.lastFmEnabled) {
            void scrobbleLastFmTrack(cur, trackStartTimeRef.current, prefs);
          }
        }
      }
    };
    const onMeta = (a: HTMLAudioElement) => () => {
      if (a !== engine.getActive()) return;
      lastSeenTime = a.currentTime;
      lastProgressAt = Date.now();
      setDur(isFinite(a.duration) ? a.duration : 0);
    };
    const scheduleStallRetry = (a: HTMLAudioElement) => {
      clearStallTimer();
      stallTimer = window.setTimeout(() => {
        if (a !== engine.getActive() || !playingRef.current) return;
        if (a.readyState >= 3 && !a.paused && a.currentTime > lastSeenTime) return;
        console.warn('[AudioEngine] Playback stalled for 12s, triggering format retry');
        lastProgressAt = Date.now();
        void onError(a)();
      }, 12000);
    };
    const onWaiting = (a: HTMLAudioElement) => () => {
      if (a !== engine.getActive()) return;
      setBuffering(true);
      scheduleStallRetry(a);
    };
    const onStalled = (a: HTMLAudioElement) => () => {
      if (a !== engine.getActive()) return;
      setBuffering(true);
      scheduleStallRetry(a);
    };
    const onCanPlay = (a: HTMLAudioElement) => () => {
      if (a !== engine.getActive() || a.paused) return;
      clearStallTimer();
      lastProgressAt = Date.now();
      setBuffering(false);
    };
    const onPlaying = (a: HTMLAudioElement) => () => {
      if (a !== engine.getActive()) return;
      clearStallTimer();
      lastProgressAt = Date.now();
      setBuffering(false);
      setPlaying(true);
    };
    // The outgoing track is paused on purpose when switching, and that pause
    // must not be read as the user pressing pause on the new one.
    const onPause = (a: HTMLAudioElement) => () => {
      if (a !== engine.getActive()) return;
      if (switchingRef.current) return;
      setPlaying(false);
    };
    /**
     * A stream that fails is walked forward one format at a time before the
     * track is called unplayable. Silent once a candidate is loading, because
     * a geo-restricted track that recovers should not produce a scary message.
     *
     * The walk resolves one format at a time rather than reading a list that was
     * built up front: the other formats are still reachable, they are just no
     * longer paid for before playback has established that the first one fails.
     *
     * The staged element is not the active one yet, which is why the guard has
     * to accept it too: its refusal to load is still the cue to retry.
     */
    const onError = (a: HTMLAudioElement) => async () => {
      clearStallTimer();
      lastProgressAt = Date.now();
      if (a !== engine.getActive() && !engine.isMediaTarget(a)) return;
      // Changing src aborts whatever was loading, which Chromium reports as error code 1 (MEDIA_ERR_ABORTED).
      if (a.error && a.error.code === 1) return;
      if (advancingRef.current) return;

      advancingRef.current = true;
      const token = loadTokenRef.current;
      try {
        const rung = retryIndexRef.current + 1;
        let candidate = streamsRef.current[rung];
        if (!candidate) {
          const fetched = await streamNextRef.current?.();
          if (token !== loadTokenRef.current) return;
          if (fetched) {
            streamsRef.current = [...streamsRef.current, fetched];
            candidate = fetched;
          }
        }

        if (candidate) {
          retryIndexRef.current = rung;
          engine.load(candidate.url);
          void engine.play();
          return;
        }

        engine.load(null);
        if (trackRef.current) {
          api.invalidateStreamCache(trackRef.current.id);
        }
        setBuffering(false);
        setPlaying(false);
        notify(
          streamPolicyRef.current === 'BLOCK'
            ? `"${trackRef.current?.title ?? 'That track'}" is not available in this region`
            : 'Could not play that stream - every available format was refused'
        );
      } catch {
        engine.load(null);
        setBuffering(false);
        setPlaying(false);
      } finally {
        advancingRef.current = false;
      }
    };
    for (const a of els) {
      a.addEventListener('timeupdate', onTime(a));
      a.addEventListener('loadedmetadata', onMeta(a));
      a.addEventListener('waiting', onWaiting(a));
      a.addEventListener('stalled', onStalled(a));
      a.addEventListener('canplay', onCanPlay(a));
      a.addEventListener('playing', onPlaying(a));
      a.addEventListener('pause', onPause(a));
      a.addEventListener('error', onError(a));
    }
    // Catches streams that hang without ever emitting `waiting` (a play()
    // promise that never settles, or a stalled resolve followed by no events).
    const watchdog = window.setInterval(() => {
      const a = engine.getActive();
      if (!a || !playingRef.current) return;
      if (a.src !== lastSrc) {
        lastSrc = a.src;
        lastSeenTime = a.currentTime;
        lastProgressAt = Date.now();
        return;
      }
      if (a.ended) return;
      if (!a.paused && a.currentTime > lastSeenTime + 0.05) {
        lastSeenTime = a.currentTime;
        lastProgressAt = Date.now();
        clearStallTimer();
        return;
      }
      if (Date.now() - lastProgressAt > 15000) {
        console.warn('[AudioEngine] No playback progress for 15s, retrying stream');
        lastProgressAt = Date.now();
        void onError(a);
      }
    }, 3000);
    return () => {
      window.clearInterval(watchdog);
      clearStallTimer();
      for (const a of els) {
        a.removeEventListener('timeupdate', onTime(a));
        a.removeEventListener('loadedmetadata', onMeta(a));
        a.removeEventListener('waiting', onWaiting(a));
        a.removeEventListener('stalled', onStalled(a));
        a.removeEventListener('canplay', onCanPlay(a));
        a.removeEventListener('playing', onPlaying(a));
        a.removeEventListener('pause', onPause(a));
        a.removeEventListener('error', onError(a));
      }
    };
  }, [engine, notify]);

  /**
   * Hands playback over to the next thing when the active track is done.
   *
   * Runs both from the `ended` event (the track already stopped, so the switch
   * is a cut) and from the engine's near-end callback (the track is still
   * audible, so `play()` can crossfade it into the next one). The one split
   * between the two is repeat-once: there the near-end does nothing and the
   * ended event restarts the same track.
   */
  const advanceOnEnd = useCallback(
    (near: boolean) => {
      // A pause during a switch can surface as an end event on some builds.
      // Acting on it would advance a second time and skip a track the user
      // never asked to leave.
      if (switchingRef.current) return;

      // In co-listening mode, only the advance leader triggers natural track-end advance.
      // This completely avoids race condition where both clients fetch different related tracks.
      const session = listenTogetherRef.current?.syncSession;
      if (session?.mode === 'co-listening') {
        const isLeader = listenTogetherRef.current?.isAdvanceLeader ?? true;
        if (!isLeader) {
          // Follower on natural track end waits for leader's PLAY_TRACK command
          if (near) return;
          setPlaying(false);
          return;
        }
      }

      // When following a friend or in a room without control, the follower must NEVER
      // advance local queue or run autodiscovery. The leader controls what plays next.
      const isRemoteControlled =
        session &&
        (session.mode === 'following' ||
          (session.mode === 'room' && !session.isHost && !session.allowGuestsControl));

      if (isRemoteControlled) {
        if (near) return;
        setPlaying(false);
        return;
      }

      const cur = trackRef.current;
      if (near) {
        if (cur && nearFiredTrackIdRef.current === cur.id) return;
        if (cur) nearFiredTrackIdRef.current = cur.id;
      } else {
        nearFiredTrackIdRef.current = null;
        if (cur && !previewRef.current && !hasCompletedPlayRef.current) {
          hasCompletedPlayRef.current = true;
          recordCompletedPlay(cur);
          api.pushHistory(cur);
          if (prefs.lastFmEnabled) {
            void scrobbleLastFmTrack(cur, trackStartTimeRef.current, prefs);
          }
        }
      }

      if (repeat === 'one') {
        // Near the end there is nothing to hand over - the same track plays
        // again. Let it finish; the ended event restarts it cleanly.
        if (near) return;
        engine.seek(0);
        void engine.play();
        return;
      }

      const q = queueRef.current;
      const idx = cur ? q.findIndex((t) => t.id === cur.id) : -1;

      // A preview ending is not the track ending. Without this the queue moved
      // on and the 30 second cut was indistinguishable from a normal finish,
      // which is what made restricted tracks look like a broken player. Warned
      // at the point of actually advancing, so the near-end handover and the
      // real end do not toast twice.
      const warnPreview = () =>
        notify(`Preview ended - "${cur?.title ?? 'that track'}" requires SoundCloud Go+ (30s preview)`);

      // Only the real end of the queue hands over to autodiscovery. Without
      // this check every finished track abandoned the playlist and jumped
      // straight to a related one.
      const atEnd = idx === -1 || idx >= q.length - 1;

      /**
       * Autodiscovery is always on. It fires only at the true end of the
       * queue, and never while a loop is engaged: repeat 'one' already
       * returned above, and repeat 'all' means the user asked to hear the
       * queue again. Shuffle also opts out, because jumping to a related
       * track would fight the shuffled order.
       */
      if (repeat !== 'all' && !shuffle && atEnd && !discoverRef.current && cur) {
        if (previewRef.current) warnPreview();
        void discoverMore(cur);
        return;
      }

      if (repeat === 'off' && q.length <= 1) {
        // Near the end the track is still running its final crossfade out for
        // nothing - there is no next one. Let it finish on its own.
        if (near) return;
        if (previewRef.current) warnPreview();
        setPlaying(false);
        return;
      }

      if (previewRef.current) warnPreview();
      next();
    },
    [engine, next, repeat, shuffle, discoverMore, notify]
  );

  useEffect(() => engine.onEnded(() => advanceOnEnd(false)), [engine, advanceOnEnd]);

  useEffect(() => engine.onNearEnd(() => advanceOnEnd(true)), [engine, advanceOnEnd]);

  // Volume drives both transports: the element engine and the Spotify device.
  useEffect(() => {
    const v = muted ? 0 : volume;
    engine.setVolume(v);
    void spotifyRef.current.setVolume(v);
  }, [engine, volume, muted]);

  // Audio enhancements: Loudness Equalizer, Spatial 3D Audio, and Auto-Silence Trimmer
  useEffect(() => {
    engine.setLoudnessEqualizer(Boolean(prefs.loudnessEqualizer));
  }, [engine, prefs.loudnessEqualizer]);

  useEffect(() => {
    engine.setSpatialAudio(Boolean(prefs.spatialAudio));
  }, [engine, prefs.spatialAudio]);

  useEffect(() => {
    engine.setAutoTrimSilence(Boolean(prefs.autoTrimSilence));
  }, [engine, prefs.autoTrimSilence]);

  // Dynamic Artwork Accent
  const artworkColor = useArtworkColor(track?.artwork || null);
  useEffect(() => {
    if (prefs.dynamicArtworkTheme && artworkColor.hex) {
      applyDynamicArtworkAccent(artworkColor.hex);
    } else {
      resetDynamicArtworkAccent();
    }
  }, [prefs.dynamicArtworkTheme, artworkColor.hex]);

  /**
   * Speed and pitch are pushed into the element from state, not the other way
   * round, so a stored preference is applied on launch and both values land in
   * the same commit. `setPref` also persists them, which is why there is no
   * separate write here.
   */
  const setRate = useCallback(
    (r: number) => {
      setRateState(r);
      setPref('playbackRate', r);
    },
    [setPref]
  );
  const setPreservePitch = useCallback(
    (on: boolean) => {
      setPreservePitchState(on);
      setPref('preservePitch', on);
    },
    [setPref]
  );

  useEffect(() => engine.setRate(rate), [engine, rate]);
  useEffect(() => engine.setPreservePitch(preservePitch), [engine, preservePitch]);
  useEffect(() => engine.setCrossfade(prefs.crossfade), [engine, prefs.crossfade]);

  /**
   * Warms the track that comes after the current one.
   *
   * The real switch still resolves its own stream, but the fifteen-minute
   * stream cache turns that into a memory hit and the buffer element fills the
   * HTTP cache in the meantime - so the next track starts warm instead of
   * waiting on a fresh fetch over the network.
   */
  useEffect(() => {
    if (!playing || !track) return;
    const q = queueRef.current;
    if (q.length <= 1) return;
    let alive = true;
    const timer = window.setTimeout(async () => {
      try {
        let nxt: Track | null = null;
        if (shuffle) {
          const others = q.filter((t) => t.id !== track.id);
          nxt = others.length ? others[Math.floor(Math.random() * others.length)] : null;
        } else {
          const i = q.findIndex((t) => t.id === track.id);
          nxt = i >= 0 ? q[(i + 1) % q.length] : q[0];
        }
        if (!nxt || nxt.id === track.id || !alive) return;
        const info = await api.resolveStreams(nxt);
        if (!alive) return;
        const first = info.candidates[0];
        if (first) engine.preload(first.url);

        // Pre-resolve the track after next into cache in background
        if (!shuffle && q.length > 2) {
          const i = q.findIndex((t) => t.id === track.id);
          const nextNext = q[(i + 2) % q.length];
          if (nextNext && nextNext.id !== track.id && alive) {
            void api.resolveStreams(nextNext).catch(() => {});
          }
        }
      } catch {
        /* best-effort; the real switch resolves on its own */
      }
    }, 400);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [playing, track, api, engine, shuffle]);

  useEffect(() => {
    if (heardleOpen && playing) {
      engine.pause();
      setPlaying(false);
    }
  }, [heardleOpen, playing, engine]);

  /**
   * Persists the volume, but only when "remember volume" is on.
   *
   * Written on a timer rather than on every frame: the slider emits far faster
   * than the disk does, and the preference is not worth a synchronous write per
   * pointer move.
   */
  const volumeRef = useRef(volume);
  volumeRef.current = volume;
  useEffect(() => {
    if (!prefs.rememberVolume) return;
    const t = window.setTimeout(() => setPref('volume', volumeRef.current), 400);
    return () => window.clearTimeout(t);
  }, [volume, muted, prefs.rememberVolume, setPref]);

  // Hardware media keys & Global Shortcuts from the Electron shell
  useEffect(() => {
    const off = window.desktop?.onMediaCommand((action: string) => {
      if (action === 'toggle') toggle();
      else if (action === 'next') next();
      else if (action === 'prev') prev();
      else if (action === 'like') { if (track) void api.toggleLike(track); }
      else if (action === 'shuffle') setShuffle((s) => !s);
      else if (action === 'repeat') setRepeat((r) => (r === 'off' ? 'all' : r === 'all' ? 'one' : 'off'));
      else if (action === 'volume-up') setVolume((v) => Math.min(1, Number((v + 0.05).toFixed(2))));
      else if (action === 'volume-down') setVolume((v) => Math.max(0, Number((v - 0.05).toFixed(2))));
      else setPlaying(false);
    });
    return () => off?.();
  }, [toggle, next, prev, setVolume, track, api]);

  // Sync Global Shortcuts to Electron main process
  useEffect(() => {
    if (window.desktop?.updateGlobalShortcuts) {
      window.desktop.updateGlobalShortcuts({
        enabled: prefs.globalShortcutsEnabled,
        toggle: prefs.shortcutToggle,
        next: prefs.shortcutNext,
        prev: prefs.shortcutPrev,
        volumeUp: prefs.shortcutVolumeUp,
        volumeDown: prefs.shortcutVolumeDown,
        miniPlayer: prefs.shortcutMiniPlayer,
      });
    }
  }, [
    prefs.globalShortcutsEnabled,
    prefs.shortcutToggle,
    prefs.shortcutNext,
    prefs.shortcutPrev,
    prefs.shortcutVolumeUp,
    prefs.shortcutVolumeDown,
    prefs.shortcutMiniPlayer,
  ]);

  // Sync Mini Player preferences to Electron main process & tray window
  useEffect(() => {
    if (window.desktop?.sendMiniPrefs) {
      window.desktop.sendMiniPrefs(prefs);
    }
  }, [
    prefs.miniBlur,
    prefs.miniOpacity,
    prefs.miniAlwaysOnTop,
    prefs.miniShowProgress,
    prefs.miniShowVolume,
    prefs.miniShowVisualizer,
    prefs.miniShowPrevNext,
    prefs.miniShowLike,
    prefs.miniShowShuffle,
    prefs.miniShowRepeat,
  ]);

  // Desktop integration: Tray, Discord Rich Presence, and OS Notifications
  useEffect(() => {
    if (!window.desktop?.updatePlayerState) return;
    window.desktop.updatePlayerState({
      track: track
        ? {
            id: track.id,
            title: track.title,
            artist: track.artist,
            artwork: track.artwork,
            permalinkUrl: track.permalinkUrl,
          }
        : null,
      isPlaying: playing,
      currentTime: time,
      duration: dur,
      volume: muted ? 0 : volume,
      friendCode: listenTogether.profile.code,
      shareDiscordFriendCode: Boolean(listenTogether.profile.shareWithDiscord),
      showDiscordButtons: listenTogether.profile.showDiscordButtons !== false,
    });
  }, [track, playing, Math.floor(time / 5), dur, volume, muted, listenTogether.profile.code, listenTogether.profile.shareWithDiscord, listenTogether.profile.showDiscordButtons]);

  // Tray Mini-player seek & volume IPC listeners
  useEffect(() => {
    const unsubSeek = window.desktop?.onSeekCommand?.((t) => {
      engine.seek(t);
      setTime(t);
    });
    const unsubVol = window.desktop?.onVolumeCommand?.((v) => {
      setVolume(v);
      setMuted(v === 0);
      engine.setVolume(v);
    });
    return () => {
      unsubSeek?.();
      unsubVol?.();
    };
  }, [engine]);

  // Track Radio generator
  const startTrackRadio = useCallback(
    async (seedTrack: Track) => {
      // 1. Instantly navigate to the Similar / Radio view so the interface updates immediately
      setView('similar');
      pushNav({ view: 'similar', seed: seedTrack, key: `similar:${seedTrack.id}` });
      notify(`Starting radio for "${seedTrack.title}"...`);

      try {
        const related = await api.loadRelated(seedTrack);
        const radioTracks = related.length > 0 ? related : [];

        // 2. DO NOT change or restart the currently playing track!
        if (track && playing) {
          // Keep current track playing uninterrupted!
          // Put the radio tracks in the queue following the current track
          const otherRadioTracks = radioTracks.filter((t) => t.id !== track.id);
          setQueue([track, ...otherRadioTracks]);
          notify(`Radio started: "${seedTrack.title}" (${radioTracks.length} tracks queued)`);
        } else {
          // If nothing is playing, queue seed + radio and start playback
          const radioQueue = [seedTrack, ...radioTracks.filter((t) => t.id !== seedTrack.id)];
          setQueue(radioQueue);
          await playTrack(seedTrack, radioQueue, true);
          notify(`Radio started: "${seedTrack.title}" (${radioQueue.length} tracks queued)`);
        }
      } catch (err) {
        notify(`Failed to start radio: ${err instanceof Error ? err.message : 'network error'}`);
      }
    },
    [api, notify, playTrack, pushNav, track, playing]
  );

  // Discord Rich Presence & Deep-link friend auto-add listener
  useEffect(() => {
    if (!window.desktop?.onDiscordJoinFriend) return;
    const unsub = window.desktop.onDiscordJoinFriend((code) => {
      if (!code) return;
      listenTogether.addFriend(code);
    });
    return () => unsub?.();
  }, [listenTogether]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        const searchInput = document.querySelector<HTMLInputElement>(
          'input[type="search"], input[placeholder*="Search"]'
        );
        if (searchInput) {
          searchInput.focus();
          searchInput.select();
        } else {
          navTo('search');
        }
        return;
      }

      if (e.code === 'Space') {
        e.preventDefault();
        toggle();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (e.shiftKey) next();
        else
          seekTo(
            Math.min(dur, (trackRef.current?.source === 'spotify' ? timeRef.current : engine.currentTime()) + 5)
          );
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (e.shiftKey) prev();
        else
          seekTo(
            Math.max(0, (trackRef.current?.source === 'spotify' ? timeRef.current : engine.currentTime()) - 5)
          );
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setVolume((v) => Math.min(1, Math.round((v + 0.05) * 100) / 100));
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setVolume((v) => Math.max(0, Math.round((v - 0.05) * 100) / 100));
      } else if (e.key.toLowerCase() === 'm') {
        setMuted((m) => !m);
      } else if (e.key.toLowerCase() === 'l' && track) {
        void api.toggleLike(track);
      } else if (e.key.toLowerCase() === 's') {
        setShuffle((s) => !s);
      } else if (e.key.toLowerCase() === 'r') {
        setRepeat((r) => (r === 'off' ? 'all' : r === 'all' ? 'one' : 'off'));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggle, next, prev, engine, dur, track, api, navTo, setVolume, seekTo]);

  /* ------------------------------ data flow ------------------------------ */

  /**
   * The sidebar list.
   *
   * Only the signed-in account's own playlists - community/trending lists were
   * merged in before, which made it look like the user had saved them - and in
   * the order the user dragged them into on the left. The saved order is applied
   * here rather than at fetch time so a reorder shows instantly without waiting
   * on the network.
   */
  const basePlaylists = useMemo(
    () =>
      [...localPlaylists, ...api.accountPlaylists.slice(0, 50)].map((p) => {
        const override = getPlaylistArtworkOverride(p.id);
        return override ? { ...p, artwork: override } : p;
      }),
    [localPlaylists, api.accountPlaylists, artworkSyncCounter]
  );

  useEffect(() => {
    setClientIdReady(true);
    setSidebarPlaylists(applyOrder(prefs.playlistOrder, basePlaylists));
  }, [basePlaylists, prefs.playlistOrder]);

  /** Persists a drag result and shows it without a refetch. */
  const reorderPlaylists = useCallback(
    (next: Playlist[]) => {
      setSidebarPlaylists(next);
      setPref('playlistOrder', orderFrom(next));
    },
    [setPref]
  );

  /** Back to whatever order SoundCloud returns. */
  const resetPlaylistOrder = useCallback(() => {
    setPref('playlistOrder', []);
  }, [setPref]);

  /** Puts every preference back to its default, including the sidebar order. */
  const resetPrefs = useCallback(() => {
    replacePrefs(defaultPrefs());
    notify('Settings reset to defaults');
  }, [replacePrefs, notify]);

  /**
   * True when the stored order differs from the fetched one, which is what the
   * sidebar's reset button keys off.
   */
  const orderCustomized = useMemo(() => {
    if (!prefs.playlistOrder.length || prefs.playlistOrder.length !== basePlaylists.length) {
      return false;
    }
    return prefs.playlistOrder.some((id, i) => basePlaylists[i]?.id !== id);
  }, [prefs.playlistOrder, basePlaylists]);

  const doSearch = useCallback(
    (q: string) => {
      const trimmed = q.trim();
      if (!trimmed) return;
      setActiveQuery(trimmed);
      setView('search');
      pushNav({ view: 'search', query: trimmed, key: `search:${trimmed.toLowerCase()}` });
      if (prefs.source === 'audius') {
        setAudiusResultsQuery(trimmed);
        setAudiusSearching(true);
        void searchAudius(trimmed)
          .then(setAudiusResults)
          .catch(() => setAudiusResults([]))
          .finally(() => setAudiusSearching(false));
        return;
      }
      if (prefs.source === 'spotify') {
        if (!spotifyRef.current.connected) {
          setSpotifyError('Connect a Spotify account in Settings to search its catalog');
          return;
        }
        setSpotifyResultsQuery(trimmed);
        setSpotifySearching(true);
        void spotifyRef.current
          .search(trimmed)
          .then(setSpotifyResults)
          .catch((e) => {
            setSpotifyResults([]);
            setSpotifyError(e instanceof Error ? e.message : 'Spotify search failed');
          })
          .finally(() => setSpotifySearching(false));
        return;
      }
      void api.runSearch(trimmed);
    },
    [api, pushNav, prefs.source]
  );

  /**
   * Audius has no per-account library, so the library view doubles as a home
   * screen when that source is active: it shows the trending chart, fetchable
   * without a token. Fetched once per session and reused.
   */
  useEffect(() => {
    if (prefs.source !== 'audius') return;
    if (trendingFetchedRef.current) return;
    trendingFetchedRef.current = true;
    setTrendingLoading(true);
    void trendingAudius()
      .then(setTrending)
      .catch(() => setTrending([]))
      .finally(() => setTrendingLoading(false));
  }, [prefs.source]);

  /**
   * Load the Spotify library once per session, when that source is active and an
   * account is connected. Liked songs are the guaranteed-playable core (playlists
   * are listed alongside them); a failure only surfaces a message, it never
   * blocks the rest of the app.
   */
  useEffect(() => {
    if (prefs.source !== 'spotify' || !spotify.connected) return;
    if (spotifyLibLoaded) return;
    setSpotifyLibLoaded(true);
    setSpotifyLibLoading(true);
    setSpotifyError(null);
    void Promise.all([
      spotifyRef.current.loadLiked().catch(() => [] as Track[]),
      spotifyRef.current.loadPlaylists().catch(() => [] as Playlist[]),
    ])
      .then(([liked, playlists]) => {
        setSpotifyLiked(liked);
        setSpotifyPlaylists(playlists);
      })
      .finally(() => setSpotifyLibLoading(false));
  }, [prefs.source, spotify.connected, spotifyLibLoaded]);

  // The redirect URI is fixed by the main process; show it so the user can
  // paste the exact same value into their Spotify app's redirect allow-list.
  useEffect(() => {
    let cancelled = false;
    void spotifyRedirectUri().then((uri) => {
      if (!cancelled) setSpotifyRedirect(uri);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const openSimilar = useCallback(
    (seed: Track) => {
      void startTrackRadio(seed);
    },
    [startTrackRadio]
  );

  /**
   * Discover, from the header.
   *
   * It lives there rather than in the player bar because it is navigation, not
   * transport: it opens the similar view and never touches the audio. Sitting
   * among shuffle and repeat it read as a fifth playback control, and it was
   * pressed expecting a skip.
   */
  /**
   * Loads the Discover feed when the home view is shown.
   *
   * `loadDiscover` guards itself, so re-entering the view (including through
   * Back) reuses the feed already in memory; the view's refresh button is the
   * only thing that forces a rebuild.
   */
  useEffect(() => {
    if (view === 'discover') void api.loadDiscover();
  }, [view, api.loadDiscover]);

  /**
   * The playlist row action, shared by every list that can offer it.
   *
   * Declared here rather than per view because the account playlists, the busy
   * flag and the two mutations all live in one place. Views pass it to
   * `TrackList` through `renderActions`.
   */
  const openPlaylist = useCallback(
    (p: Playlist) => {
      setView('playlist');
      pushNav({ view: 'playlist', playlist: p, key: `playlist:${p.id}` });
      void api.loadPlaylist(p);
    },
    [api, pushNav]
  );

  const handleAddPlaylist = useCallback(
    async (newPlaylist: Playlist) => {
      const updatedPlaylists = [newPlaylist, ...localPlaylists.filter((p) => p.id !== newPlaylist.id)];
      const updatedTracks = [
        ...localTracks,
        ...(newPlaylist.tracks || []).filter((t) => !localTracks.some((lt) => lt.id === t.id)),
      ];
      setLocalPlaylists(updatedPlaylists);
      setLocalTracks(updatedTracks);
      await saveLocalMedia({ playlists: updatedPlaylists, tracks: updatedTracks });
      notify(`Added playlist "${newPlaylist.title}" (${newPlaylist.trackCount} tracks)`);
      openPlaylist(newPlaylist);
    },
    [localPlaylists, localTracks, notify, openPlaylist]
  );

  const handleAddTracks = useCallback(
    async (tracks: Track[], targetPlaylistId?: string | null, newPlaylistName?: string) => {
      if (!tracks.length) return;

      if (newPlaylistName) {
        const pl = createLocalPlaylist(newPlaylistName, tracks);
        await handleAddPlaylist(pl);
        return;
      }

      if (targetPlaylistId) {
        const targetLocal = localPlaylists.find((p) => p.id === targetPlaylistId);
        if (targetLocal) {
          const existingIds = new Set((targetLocal.tracks || []).map((t) => t.id));
          const toAdd = tracks.filter((t) => !existingIds.has(t.id));
          const mergedTracks = [...(targetLocal.tracks || []), ...toAdd];
          const updatedPlaylist: Playlist = {
            ...targetLocal,
            tracks: mergedTracks,
            trackCount: mergedTracks.length,
            artwork: targetLocal.artwork || toAdd[0]?.artwork || '',
          };
          const updatedPlaylists = localPlaylists.map((p) => (p.id === targetPlaylistId ? updatedPlaylist : p));
          const updatedTracks = [
            ...localTracks,
            ...tracks.filter((t) => !localTracks.some((lt) => lt.id === t.id)),
          ];
          setLocalPlaylists(updatedPlaylists);
          setLocalTracks(updatedTracks);
          await saveLocalMedia({ playlists: updatedPlaylists, tracks: updatedTracks });
          if (api.currentPlaylist?.id === targetPlaylistId) {
            api.setCurrentPlaylist(updatedPlaylist);
          }
          notify(`Added ${toAdd.length} track${toAdd.length === 1 ? '' : 's'} to "${targetLocal.title}"`);
          return;
        }
      }

      // Default library destination: "Local Files" playlist
      let defaultPl = localPlaylists.find((p) => p.id === 'local:library' || p.title === 'Local Files');
      if (!defaultPl) {
        defaultPl = createLocalPlaylist('Local Files', tracks);
        defaultPl.id = 'local:library';
        const updatedPlaylists = [defaultPl, ...localPlaylists];
        const updatedTracks = [
          ...localTracks,
          ...tracks.filter((t) => !localTracks.some((lt) => lt.id === t.id)),
        ];
        setLocalPlaylists(updatedPlaylists);
        setLocalTracks(updatedTracks);
        await saveLocalMedia({ playlists: updatedPlaylists, tracks: updatedTracks });
        notify(`Added ${tracks.length} track${tracks.length === 1 ? '' : 's'} to "Local Files"`);
        openPlaylist(defaultPl);
      } else {
        const targetPl = defaultPl;
        const existingIds = new Set((targetPl.tracks || []).map((t) => t.id));
        const toAdd = tracks.filter((t) => !existingIds.has(t.id));
        const mergedTracks = [...(targetPl.tracks || []), ...toAdd];
        const updatedPlaylist: Playlist = {
          ...targetPl,
          tracks: mergedTracks,
          trackCount: mergedTracks.length,
          artwork: targetPl.artwork || toAdd[0]?.artwork || '',
        };
        const updatedPlaylists = localPlaylists.map((p) => (p.id === targetPl.id ? updatedPlaylist : p));
        const updatedTracks = [
          ...localTracks,
          ...tracks.filter((t) => !localTracks.some((lt) => lt.id === t.id)),
        ];
        setLocalPlaylists(updatedPlaylists);
        setLocalTracks(updatedTracks);
        await saveLocalMedia({ playlists: updatedPlaylists, tracks: updatedTracks });
        if (api.currentPlaylist?.id === targetPl.id) {
          api.setCurrentPlaylist(updatedPlaylist);
        }
        notify(`Added ${toAdd.length} track${toAdd.length === 1 ? '' : 's'} to "${targetPl.title}"`);
      }
    },
    [localPlaylists, localTracks, handleAddPlaylist, notify, openPlaylist, api]
  );

  const handleDeleteLocalPlaylist = useCallback(
    async (playlistId: string) => {
      const pl = localPlaylists.find((p) => p.id === playlistId);
      if (!pl) return;
      const updatedPlaylists = localPlaylists.filter((p) => p.id !== playlistId);
      setLocalPlaylists(updatedPlaylists);
      await saveLocalMedia({ playlists: updatedPlaylists, tracks: localTracks });
      notify(`Deleted playlist "${pl.title}"`);
      if (api.currentPlaylist?.id === playlistId) {
        navTo('library');
      }
    },
    [localPlaylists, localTracks, notify, api.currentPlaylist, navTo]
  );

  const handleDeletePlaylist = useCallback(
    async (playlist: Playlist) => {
      const pid = playlist.id;
      if (playlist.isLocal) {
        await handleDeleteLocalPlaylist(pid);
        return;
      }

      const owns = Boolean(
        api.me &&
        (playlist.owner?.id === api.me.id ||
         api.accountPlaylists.some((p) => p.id === pid))
      );

      if (owns) {
        const ok = await api.deletePlaylist(pid);
        if (ok) {
          if (api.currentPlaylist?.id === pid) {
            navTo('library');
          }
        }
      } else {
        const next = [...(prefs.hiddenPlaylistIds || []), pid];
        setPref('hiddenPlaylistIds', next);
        notify(`Removed "${playlist.title}" from sidebar`);
        if (api.currentPlaylist?.id === pid) {
          navTo('library');
        }
      }
    },
    [api, handleDeleteLocalPlaylist, navTo, prefs.hiddenPlaylistIds, setPref, notify]
  );

  const handleRemoveFromPlaylist = useCallback(
    async (playlist: Playlist, t: Track) => {
      if (playlist.isLocal || playlist.source === 'local' || playlist.source === 'server') {
        const remainingTracks = (playlist.tracks || []).filter((trackItem) => trackItem.id !== t.id);
        const updatedPlaylist: Playlist = {
          ...playlist,
          tracks: remainingTracks,
          trackCount: remainingTracks.length,
        };
        const updatedPlaylists = localPlaylists.map((p) => (p.id === playlist.id ? updatedPlaylist : p));
        setLocalPlaylists(updatedPlaylists);
        await saveLocalMedia({ playlists: updatedPlaylists, tracks: localTracks });
        api.setCurrentPlaylist(updatedPlaylist);
        notify(`Removed "${t.title}" from "${playlist.title}"`);
        return;
      }
      void api.removeFromPlaylist(playlist, t);
    },
    [localPlaylists, localTracks, api, notify]
  );

  const handleSavePicture = useCallback(
    (url: string, title: string) => {
      void savePictureToDisk(url, title, notify);
    },
    [notify]
  );

  const handleUpdatePlaylistDetails = useCallback(
    async (id: string, details: { title?: string; description?: string; artwork?: string }) => {
      if (details.artwork !== undefined) {
        setArtworkSyncCounter((c) => c + 1);
      }
      const isLocal = localPlaylists.some((p) => p.id === id);
      if (isLocal) {
        if (details.artwork !== undefined) {
          setPlaylistArtworkOverride(id, details.artwork);
        }
        const updatedPlaylists = localPlaylists.map((p) => {
          if (p.id !== id) return p;
          return {
            ...p,
            title: details.title ?? p.title,
            description: details.description ?? p.description,
            artwork: details.artwork !== undefined ? details.artwork : p.artwork,
          };
        });
        setLocalPlaylists(updatedPlaylists);
        await saveLocalMedia({ playlists: updatedPlaylists, tracks: localTracks });
        const current = updatedPlaylists.find((p) => p.id === id);
        if (current && api.currentPlaylist?.id === id) {
          api.setCurrentPlaylist(current);
        }
        notify('Playlist updated');
        return true;
      }
      return api.updatePlaylistDetails(id, details);
    },
    [localPlaylists, localTracks, api, notify]
  );

  const handleReorderPlaylistTracks = useCallback(
    async (id: string, tracks: Track[]) => {
      const isLocal = localPlaylists.some((p) => p.id === id);
      if (isLocal) {
        const updatedPlaylists = localPlaylists.map((p) => {
          if (p.id !== id) return p;
          return {
            ...p,
            tracks,
            trackCount: tracks.length,
          };
        });
        setLocalPlaylists(updatedPlaylists);
        await saveLocalMedia({ playlists: updatedPlaylists, tracks: localTracks });
        const current = updatedPlaylists.find((p) => p.id === id);
        if (current && api.currentPlaylist?.id === id) {
          api.setCurrentPlaylist(current);
        }
        return true;
      }
      return api.reorderPlaylistTracks(id, tracks);
    },
    [localPlaylists, localTracks, api]
  );

  const handleAddToPlaylist = useCallback(
    async (playlist: Playlist, trackToAdd: Track) => {
      if (playlist.isLocal || playlist.source === 'local' || playlist.source === 'server') {
        const existingIds = new Set((playlist.tracks || []).map((t) => String(t.id)));
        if (existingIds.has(String(trackToAdd.id))) return;
        const mergedTracks = [...(playlist.tracks || []), trackToAdd];
        const updatedPlaylist: Playlist = {
          ...playlist,
          tracks: mergedTracks,
          trackCount: mergedTracks.length,
          artwork: playlist.artwork || trackToAdd.artwork || '',
        };
        const updatedPlaylists = localPlaylists.map((p) => (p.id === playlist.id ? updatedPlaylist : p));
        const updatedTracks = localTracks.some((lt) => String(lt.id) === String(trackToAdd.id))
          ? localTracks
          : [...localTracks, trackToAdd];
        setLocalPlaylists(updatedPlaylists);
        setLocalTracks(updatedTracks);
        await saveLocalMedia({ playlists: updatedPlaylists, tracks: updatedTracks });
        if (api.currentPlaylist?.id === playlist.id) {
          api.setCurrentPlaylist(updatedPlaylist);
        }
        notify(`Added "${trackToAdd.title}" to ${playlist.title}`);
        return;
      }
      void api.addToPlaylist(playlist, trackToAdd);
    },
    [localPlaylists, localTracks, api, notify]
  );

  const handleCreatePlaylist = useCallback(
    async (title: string, initialTrack?: Track): Promise<Playlist | null> => {
      const isLocalTrack =
        initialTrack?.source === 'local' ||
        initialTrack?.source === 'server' ||
        (initialTrack ? !isSoundCloudTrack(initialTrack) : false);

      // If it's a local track or user is not signed in to SoundCloud, create local playlist
      if (isLocalTrack || !api.me) {
        const initial = initialTrack ? [initialTrack] : [];
        const pl = createLocalPlaylist(title, initial);
        await handleAddPlaylist(pl);
        return pl;
      }

      // Try creating on SoundCloud account
      try {
        const initial = initialTrack ? [initialTrack] : [];
        const made = await api.createPlaylist(title, initial);
        if (made) {
          return made;
        }
      } catch (err) {
        console.warn('[App] SoundCloud createPlaylist failed, falling back to local playlist:', err);
      }

      // If SoundCloud creation failed (e.g. 404 or network issue), create locally so the user is never blocked!
      const initial = initialTrack ? [initialTrack] : [];
      const fallbackPl = createLocalPlaylist(title, initial);
      await handleAddPlaylist(fallbackPl);
      notify(`Created "${title}" locally (SoundCloud sync unavailable)`);
      return fallbackPl;
    },
    [api, handleAddPlaylist, notify]
  );

  // Global drag-and-drop support for local audio files and playlists.
  //
  // Only OS file drags belong here. Internal drags (e.g. reordering the
  // sidebar playlists) must be left alone: forcing `dropEffect = 'copy'` on
  // those conflicts with the `effectAllowed = 'move'` set at dragstart, which
  // makes the browser treat every target as invalid and never fire `drop`.
  useEffect(() => {
    const hasFiles = (e: DragEvent) => Boolean(e.dataTransfer?.types.includes('Files'));

    const onDragOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer!.dropEffect = 'copy';
      setIsWindowDragging(true);
    };

    const onDragLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.relatedTarget || (e.relatedTarget as HTMLElement).nodeName === 'HTML') {
        setIsWindowDragging(false);
      }
    };

    const onDrop = async (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      setIsWindowDragging(false);

      const files = e.dataTransfer?.files;
      if (!files || files.length === 0) return;

      const filePaths: string[] = [];
      const webFiles: File[] = [];
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        const p = (f as unknown as { path?: string }).path;
        if (p) {
          filePaths.push(p);
        } else {
          webFiles.push(f);
        }
      }

      if (window.desktop?.parseMediaPaths && filePaths.length > 0) {
        try {
          const res = await window.desktop.parseMediaPaths(filePaths);
          if (res.ok && res.items) {
            if (res.items.playlists?.length) {
              for (const pl of res.items.playlists) {
                await handleAddPlaylist(pl);
              }
            }
            if (res.items.songs?.length) {
              await handleAddTracks(res.items.songs, api.currentPlaylist?.id);
            }
            return;
          }
        } catch (err) {
          console.error('Failed to parse dropped media paths:', err);
        }
      }

      if (webFiles.length > 0) {
        const tracks = await parseBrowserAudioFiles(webFiles);
        if (tracks.length > 0) {
          await handleAddTracks(tracks, api.currentPlaylist?.id);
        }
      }
    };

    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);

    return () => {
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [handleAddTracks, handleAddPlaylist, api.currentPlaylist]);

  /**
   * Opens an artist page.
   *
   * The known user id is authoritative. Searching "ily" and then re-resolving
   * the username sent people to a different, empty same-named account (and a
   * 500 on the way), so an id we already have is never re-resolved.
   */
  const openArtist = useCallback(
    (
      artist:
        | User
        | { id?: string; username: string; permalinkUrl?: string; artistId?: string; artistUrl?: string }
    ) => {
      const numericId =
        'artistId' in artist && artist.artistId && /^\d+$/.test(artist.artistId)
          ? artist.artistId
          : 'id' in artist && artist.id && /^\d+$/.test(String(artist.id).replace(/^soundcloud:users:/, ''))
          ? String(artist.id).replace(/^soundcloud:users:/, '')
          : '';

      const explicitUrl =
        ('artistUrl' in artist && artist.artistUrl) ||
        ('permalinkUrl' in artist && artist.permalinkUrl) ||
        '';

      // Local/YouTube imports have no SoundCloud user id. Building a fake
      // soundcloud.com/<name> link made the lookup fail and cleared the view,
      // so show an artist view assembled from the local library instead.
      if (!numericId && artist.username.trim()) {
        const name = artist.username.trim();
        const key = name.toLocaleLowerCase();
        const pool = [...localTracks, ...likedTracks, ...(api.currentPlaylist?.tracks ?? [])];
        const matches = pool.filter((t) => t.artist?.trim().toLocaleLowerCase() === key);
        const user: User = {
          id: `local:${key}`,
          username: name,
          fullName: name,
          avatarUrl: matches.find((t) => t.artwork)?.artwork || '',
          permalinkUrl: '',
          followersCount: 0,
          trackCount: matches.length,
          location: '',
        };
        const playlist: Playlist = {
          id: `user-local:${key}`,
          title: name,
          description: `Tracks by ${name} in your library`,
          artwork: user.avatarUrl,
          trackCount: matches.length,
          owner: user,
          tracks: matches,
          isLocal: true,
          source: 'local',
        };
        setView('playlist');
        pushNav({ view: 'playlist', playlist, key: `artist:local:${key}` });
        api.setCurrentPlaylist(playlist);
        if (!matches.length) notify(`No tracks by "${name}" found in your library`);
        return;
      }

      const permalink = explicitUrl || `https://soundcloud.com/${encodeURIComponent(artist.username)}`;

      const user: User = {
        id: numericId,
        username: artist.username,
        fullName: 'fullName' in artist && artist.fullName ? artist.fullName : artist.username,
        avatarUrl: 'avatarUrl' in artist && artist.avatarUrl ? artist.avatarUrl : '',
        permalinkUrl: permalink,
        followersCount: 'followersCount' in artist ? artist.followersCount : 0,
        followingsCount:
          'followingsCount' in artist ? artist.followingsCount : undefined,
        trackCount: 'trackCount' in artist ? artist.trackCount : 0,
        location: 'location' in artist ? artist.location : '',
      };
      setView('playlist');
      pushNav({ view: 'artist', user, key: `artist:${user.id || user.username}` });
      void api.loadUserTracks(user);
    },
    [api, likedTracks, localTracks, notify, pushNav]
  );

  const signIn = useCallback(async () => {
    setLoginError(null);
    setLoginPending(true);
    try {
      const res = await desktopLogin();
      if (!res.ok) {
        setLoginError(
          res.reason === 'closed'
            ? 'Login window was closed before finishing.'
            : res.reason === 'timeout'
              ? 'Timed out waiting for sign-in.'
              : 'Sign-in is only available in the desktop app.'
        );
        return;
      }
      // The token is already stored by desktopLogin; verify it works.
      setSyncing(true);
      await api.syncLikes();
      setSyncing(false);
      // Now that the account is known, rebuild the feed with the taste signal
      // the likes just provided.
      void api.loadDiscover({ force: true });
      notify('Signed in to SoundCloud');
    } catch {
      setLoginError('Could not complete sign-in. Please try again.');
    } finally {
      setLoginPending(false);
    }
  }, [api, notify]);

  /**
   * Spotify connect. Runs the PKCE flow in the main process and, on success,
   * the hook swaps in a live Web Playback SDK device on its own.
   */
  const spotifyConnect = useCallback(async () => {
    const clientId = prefs.spotifyClientId.trim();
    if (!clientId) {
      setSpotifyError('Paste your Spotify app Client ID above first');
      return;
    }
    setSpotifyError(null);
    setSpotifyLoginPending(true);
    try {
      await spotifyRef.current.login(clientId);
      setSpotifyLibLoaded(false);
      setSpotifyLiked([]);
      setSpotifyPlaylists([]);
      notify('Connected to Spotify');
    } catch (e) {
      setSpotifyError(e instanceof Error ? e.message : 'Spotify sign-in failed');
    } finally {
      setSpotifyLoginPending(false);
    }
  }, [prefs.spotifyClientId, notify]);

  const spotifyDisconnect = useCallback(() => {
    spotifyRef.current.logout();
    setSpotifyLiked([]);
    setSpotifyPlaylists([]);
    setSpotifyLibLoaded(false);
    setSpotifyResults([]);
    notify('Disconnected from Spotify');
  }, [notify]);

  /** Opens a Spotify playlist by loading its tracks into the shared detail view. */
  const openSpotifyPlaylist = useCallback(
    (p: Playlist) => {
      if (p.tracks.length) {
        setSpotifyPlaylist(p);
        setView('playlist');
        pushNav({ view: 'playlist', playlist: p, key: `sp-playlist:${p.id}` });
        return;
      }
      setSpotifyLibLoading(true);
      void spotifyRef.current
        .loadPlaylistTracks(p.id)
        .then((tracks) => {
          const full = { ...p, tracks, trackCount: tracks.length };
          setSpotifyPlaylist(full);
          setView('playlist');
          pushNav({ view: 'playlist', playlist: full, key: `sp-playlist:${p.id}` });
        })
        .catch((e) => setSpotifyError(e instanceof Error ? e.message : 'Could not load that playlist'))
        .finally(() => setSpotifyLibLoading(false));
    },
    [pushNav]
  );

  /**
   * The playlist row action, shared by every list that can offer it.
   *
   * Declared here rather than per view because the account playlists, the busy
   * flag and the two mutations all live in one place. Views pass it to
   * `TrackList` through `renderActions`.
   */
  const playlistAction = useCallback(
    (t: Track, alwaysVisible = false) => {
      // Allow for SoundCloud tracks as well as local/server tracks
      if (!isSoundCloudTrack(t) && t.source !== 'local' && t.source !== 'server') return null;
      return (
        <div className="flex items-center gap-0.5">
          <PlaylistAddButton
            track={t}
            playlists={basePlaylists}
            busy={api.playlistBusy}
            signedIn={Boolean(api.me) || basePlaylists.length > 0}
            onLogin={signIn}
            onAdd={handleAddToPlaylist}
            onCreate={(title) => handleCreatePlaylist(title, t)}
            alwaysVisible={alwaysVisible}
          />
        </div>
      );
    },
    [basePlaylists, api.playlistBusy, api.me, signIn, handleAddToPlaylist, handleCreatePlaylist]
  );

  /** Like requests are SoundCloud-only too; hide them is not enough everywhere. */
  const toggleLike = useCallback(
    (t: Track) => {
      if (!isSoundCloudTrack(t)) return;
      void api.toggleLike(t);
    },
    [api]
  );

  const saveManualToken = useCallback(async () => {
    const token = manualToken.trim();
    if (token.length < 10) return;
    setManualPending(true);
    setLoginError(null);
    setAuthToken(token);
    try {
      setSyncing(true);
      await api.syncLikes();
      setSyncing(false);
      setManualToken('');
      notify('Token accepted');
    } catch {
      setLoginError('SoundCloud rejected that token.');
      clearAuthToken();
    } finally {
      setManualPending(false);
    }
  }, [manualToken, api, notify]);

  const logout = useCallback(() => {
    void desktopLogout();
    api.setMe(null);
    notify('Disconnected from SoundCloud');
  }, [api, notify]);

  /* ------------------------------- render ------------------------------- */

  const playingId = playing ? track?.id ?? null : null;
  const isCustomTitleBar = Boolean(window.desktop && !isNativeApp() && prefs.customTitleBar);

  return (
    <div className="h-full flex flex-col bg-sc-bg text-sc-fg overflow-hidden">
      {isCustomTitleBar && (
        <TitleBar
          buttonStyle={prefs.titleBarButtons}
          currentTrack={track}
          isPlaying={playing}
        />
      )}

      <div
        className="relative z-20 flex-1 flex min-h-0 bg-sc-bg text-sc-fg overflow-hidden"
        style={{ isolation: 'isolate' }}
      >
        <AtmosphereLayer
        track={track}
        isPlaying={playing}
        prefs={prefs}
        getFreq={engine.getFreq}
      />

      <Sidebar
        view={view}
        onNavigate={(v) => {
          setMobileSidebarOpen(false);
          navTo(v);
        }}
        playlists={sidebarPlaylists}
        likedCount={api.likedIds.length}
        clientIdReady={clientIdReady}
        onPickPlaylist={(p) => {
          setMobileSidebarOpen(false);
          openPlaylist(p);
        }}
        onReorder={reorderPlaylists}
        orderCustomized={orderCustomized}
        onResetOrder={resetPlaylistOrder}
        activePlaylistId={view === 'playlist' ? (api.currentPlaylist?.id ?? null) : null}
        hiddenPlaylistIds={prefs.hiddenPlaylistIds}
        onHidePlaylist={(id) => {
          const next = [...(prefs.hiddenPlaylistIds || []), id];
          setPref('hiddenPlaylistIds', next);
          notify('Playlist hidden');
        }}
        onDeleteLocalPlaylist={handleDeleteLocalPlaylist}
        onContextMenuPlaylist={(pl, x, y) => setPlaylistContextMenu({ playlist: pl, x, y })}
        onOpenAddMedia={(tab = 'pc') => {
          setMobileSidebarOpen(false);
          setAddMediaTargetPlaylistId(null);
          setAddMediaInitialTab(tab);
          setAddMediaOpen(true);
        }}
        onOpenHeardle={() => {
          setMobileSidebarOpen(false);
          if (playing) {
            engine.pause();
            setPlaying(false);
          }
          setHeardleOpen(true);
        }}
        proxyEnabled={prefs.proxyEnabled}
        proxyPreset={prefs.proxyPreset}
        onlineFriendsCount={onlineFriendsCount}
        isSyncActive={listenTogether.syncSession.mode !== 'idle'}
        friendsDrawerOpen={friendsDrawerOpen}
        onToggleFriendsDrawer={() => setFriendsDrawerOpen((prev) => !prev)}
        mobileOpen={mobileSidebarOpen}
      />

      {mobileSidebarOpen && (
        <div
          className="mobile-nav-backdrop"
          onClick={() => setMobileSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      <div className="relative z-10 flex-1 flex flex-col min-w-0">
        {/*
          Header layout.

          Both side columns are `flex-1 min-w-0`, so they are always the same
          width and the search field sits over the true middle of the window at
          any size. The `min-w-0` is load-bearing: a flex item defaults to
          `min-width: auto`, so the column holding the Settings button refused to
          shrink below its content and pushed the field off-centre on a narrow
          window. Equal `flex-1` columns also mean the field is squeezed only
          after both sides have given ground equally.
        */}
        <header
          onDoubleClick={!isCustomTitleBar && !isNativeApp() && Boolean(window.desktop) ? () => void window.desktop?.toggleMaximizeWindow?.() : undefined}
          className={clsx(
            "app-header relative z-50 h-16 shrink-0 flex items-center justify-between px-4 sm:px-6 border-b border-white/[0.06] backdrop-blur-sm bg-sc-panel/80 select-none",
            !isCustomTitleBar && !isNativeApp() && Boolean(window.desktop) && "app-drag-region"
          )}
        >
          {/* Left: Navigation history */}
          <div className="app-header-history app-no-drag flex items-center gap-1 z-10 shrink-0">
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(true)}
              title="Open navigation"
              aria-label="Open navigation"
              className="mobile-only w-9 h-9 rounded-lg items-center justify-center text-sc-muted transition-all duration-150 hover:bg-sc-fill/6 hover:text-sc-fg active:scale-90 cursor-pointer"
            >
              <Menu className="w-5 h-5" />
            </button>
            <button
              onClick={goBack}
              disabled={histIndex === 0}
              title="Go back (Alt+Left or Mouse 4)"
              aria-label="Go back"
              className="w-8 h-8 rounded-lg flex items-center justify-center text-sc-muted transition-all duration-150 hover:bg-sc-fill/6 hover:text-sc-fg hover:scale-110 active:scale-90 active:-translate-x-0.5 disabled:opacity-25 disabled:hover:scale-100 disabled:hover:bg-transparent disabled:hover:text-sc-muted cursor-pointer"
            >
              <ChevronLeft className="w-[18px] h-[18px]" />
            </button>
            <button
              onClick={goForward}
              disabled={histIndex >= history.length - 1}
              title="Go forward (Alt+Right or Mouse 5)"
              aria-label="Go forward"
              className="w-8 h-8 rounded-lg flex items-center justify-center text-sc-muted transition-all duration-150 hover:bg-sc-fill/6 hover:text-sc-fg hover:scale-110 active:scale-90 active:translate-x-0.5 disabled:opacity-25 disabled:hover:scale-100 disabled:hover:bg-transparent disabled:hover:text-sc-muted cursor-pointer"
            >
              <ChevronRight className="w-[18px] h-[18px]" />
            </button>
          </div>

          {/* Center: SearchBar (precisely centered in window with top-layer z-index) */}
          <div className="app-header-search absolute left-1/2 -translate-x-1/2 w-full max-w-[540px] px-4 pointer-events-none z-50">
            <div className="app-no-drag pointer-events-auto w-full">
              <SearchBar
                query={query}
                onQueryChange={setQuery}
                onSubmit={doSearch}
                isMusicPlaying={playing}
                typingSoundEnabled={prefs.typingSoundEnabled}
                typingSoundVolume={prefs.typingSoundVolume}
                typingSoundSwitch={prefs.typingSoundSwitch}
                loading={
                  prefs.source === 'audius'
                    ? audiusSearching
                    : prefs.source === 'spotify'
                      ? spotifySearching
                      : api.isSearching
                }
                placeholder={
                  prefs.source === 'audius'
                    ? 'Search the open Audius catalog...'
                    : prefs.source === 'spotify'
                      ? 'Search Spotify...'
                      : 'Search tracks, artists, or paste a SoundCloud link...'
                }
                ariaLabel={
                  prefs.source === 'audius'
                    ? 'Search Audius'
                    : prefs.source === 'spotify'
                      ? 'Search Spotify'
                      : 'Search SoundCloud'
                }
              />
            </div>
          </div>

          {/* Right: Friends button & own profile */}
          <div className="app-no-drag flex items-center gap-2 z-10 shrink-0">
            {/* Friends popover trigger button - bare icon with subtle online outline glow, no distracting blinking */}
            <button
              onClick={() => setFriendsDrawerOpen((prev) => !prev)}
              title={
                listenTogether.syncSession.mode !== 'idle'
                  ? 'Listening together with friend'
                  : onlineFriendsCount > 0
                    ? `Friends (${onlineFriendsCount} online)`
                    : 'Friends & Activity'
              }
              aria-label="Friends and Activity"
              className={clsx(
                'relative p-2 rounded-xl flex items-center justify-center transition-all duration-200 cursor-pointer hover:scale-110 active:scale-95 group',
                friendsDrawerOpen
                  ? 'text-sc-orange'
                  : onlineFriendsCount > 0
                    ? 'text-emerald-400'
                    : 'text-sc-muted hover:text-sc-fg'
              )}
            >
              <Users
                className={clsx(
                  'w-5 h-5 transition-all duration-300',
                  onlineFriendsCount > 0 &&
                    'drop-shadow-[0_0_8px_rgba(52,211,153,0.85)] filter stroke-[2.2]'
                )}
              />
              {onlineFriendsCount > 0 && (
                <span className="absolute top-1 right-1 w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_6px_#34d399] ring-2 ring-sc-bg" />
              )}
            </button>

            {api.me ? (
              <button
                onClick={() => openArtist(api.me!)}
                title={`Your profile - ${api.me.username}`}
                aria-label="Open your profile"
                className="group relative w-9 h-9 rounded-full overflow-hidden ring-2 ring-transparent hover:ring-sc-orange transition-all duration-200 hover:scale-105 active:scale-95 cursor-pointer"
              >
                <Artwork
                  src={api.me.avatarUrl}
                  seed={api.me.id}
                  size={67}
                  rounded="rounded-full"
                  className="w-full h-full"
                />
                <span className="absolute inset-0 bg-sc-orange/0 group-hover:bg-sc-orange/20 transition-colors" />
              </button>
            ) : (
              <button
                onClick={signIn}
                title="Sign in to SoundCloud"
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-sc-orange text-sc-fg text-[12px] font-bold hover:bg-sc-orange-soft hover:text-sc-bg transition-all active:scale-95 cursor-pointer"
              >
                Sign in
              </button>
            )}

            {/* Window controls embedded in header when custom top bar is disabled */}
            {!isCustomTitleBar && !isNativeApp() && Boolean(window.desktop) && (
              <div className="flex items-center ml-1 border-l border-white/[0.08] pl-2 h-7">
                <WindowControls buttonStyle={prefs.titleBarButtons} />
              </div>
            )}
          </div>
        </header>

        <main className="flex-1 overflow-y-auto scroll-rail min-h-0">
          <div
            key={
              view === 'playlist'
                ? api.currentPlaylist?.id ?? 'playlist'
                : view === 'search'
                  ? `search:${activeQuery}`
                  : view === 'similar'
                    ? `similar:${api.relatedSeed?.id ?? 'seed'}`
                    : view
            }
            className="animate-view min-h-full"
          >
          {view === 'discover' && (
            <DiscoverView
              sections={api.discoverSections}
              loading={api.isDiscoverLoading}
              likedIds={api.likedIds}
              playingId={playingId}
              isPlaying={playing}
              onPlay={playTrack}
              onToggleLike={toggleLike}
              onOpenArtist={openArtist}
              onFindSimilar={openSimilar}
              onPlayNext={playNext}
              onAddToQueue={addToQueue}
              onContextMenuTrack={(t, x, y) => setTrackContextMenu({ track: t, x, y })}
              onRefresh={() => void api.loadDiscover({ force: true })}
              renderActions={playlistAction}
            />
          )}

          {view === 'search' && (
            <SearchView
              query={
                prefs.source === 'audius'
                  ? audiusResultsQuery || activeQuery
                  : prefs.source === 'spotify'
                    ? spotifyResultsQuery || activeQuery
                    : activeQuery
              }
              tracks={
                prefs.source === 'audius'
                  ? audiusResults
                  : prefs.source === 'spotify'
                    ? spotifyResults
                    : api.searchResults
              }
              artists={prefs.source !== 'soundcloud' ? [] : api.searchArtists}
              playlists={prefs.source !== 'soundcloud' ? [] : api.searchPlaylists}
              loading={
                prefs.source === 'audius'
                  ? audiusSearching
                  : prefs.source === 'spotify'
                    ? spotifySearching
                    : api.isSearching
              }
              likedIds={api.likedIds}
              playingId={playingId}
              isPlaying={playing}
              onPlay={playTrack}
              onToggleLike={toggleLike}
              onOpenArtist={openArtist}
              onOpenPlaylist={openPlaylist}
              onFindSimilar={openSimilar}
              onPlayNext={playNext}
              onAddToQueue={addToQueue}
              onContextMenuTrack={(t, x, y, q) => setTrackContextMenu({ track: t, x, y, queue: q })}
              onContextMenuArtist={(a, x, y) => setArtistContextMenu({ artist: a, x, y })}
              renderActions={playlistAction}
              compact={prefs.compactRows}
              showArtwork={prefs.showArtwork}
            />
          )}

          {view === 'similar' && (
            <SimilarView
              seed={api.relatedSeed}
              tracks={api.relatedTracks}
              loading={api.isRelatedLoading}
              currentTrack={track}
              history={api.history}
              likedIds={api.likedIds}
              playingId={playingId}
              isPlaying={playing}
              onPick={api.loadRelated}
              onPlay={playTrack}
              onToggleLike={toggleLike}
              onOpenArtist={openArtist}
              onFindSimilar={openSimilar}
              onPlayNext={playNext}
              onAddToQueue={addToQueue}
              onOpenSearch={() => navTo('search')}
              renderActions={playlistAction}
              compact={prefs.compactRows}
              showArtwork={prefs.showArtwork}
            />
          )}

          {view === 'library' && (
            <LibraryView
              tracks={
                prefs.source === 'audius'
                  ? trending
                  : prefs.source === 'spotify'
                    ? spotifyLiked
                    : likedTracks
              }
              title={
                prefs.source === 'audius'
                  ? 'Trending on Audius'
                  : prefs.source === 'spotify'
                    ? 'Spotify library'
                    : undefined
              }
              subtitle={
                prefs.source === 'audius'
                  ? 'Open catalog, played the same way as SoundCloud. Nothing is tied to an account.'
                  : prefs.source === 'spotify'
                    ? 'Your liked songs, plus your playlists. Full playback needs Spotify Premium.'
                    : undefined
              }
              playlists={prefs.source === 'spotify' ? spotifyPlaylists : undefined}
              onOpenPlaylist={prefs.source === 'spotify' ? openSpotifyPlaylist : undefined}
              loading={
                prefs.source === 'audius' ? trendingLoading : prefs.source === 'spotify' ? spotifyLibLoading : false
              }
              showSignIn={prefs.source !== 'audius'}
              signInPrompt={
                prefs.source === 'spotify'
                  ? 'Connect a Spotify account in Settings to load your library. Full playback needs Premium.'
                  : undefined
              }
              signInLabel={prefs.source === 'spotify' ? 'Open Spotify settings' : undefined}
              likedIds={api.likedIds}
              playingId={playingId}
              isPlaying={playing}
              onPlay={playTrack}
              onToggleLike={toggleLike}
              onOpenArtist={openArtist}
              onFindSimilar={openSimilar}
              onPlayNext={playNext}
              onAddToQueue={addToQueue}
              signedIn={prefs.source === 'spotify' ? spotify.connected : Boolean(api.me)}
              onLogin={prefs.source === 'spotify' ? () => navTo('settings') : signIn}
              renderActions={playlistAction}
              compact={prefs.compactRows}
              showArtwork={prefs.showArtwork}
              onOpenAddMedia={() => {
                setAddMediaTargetPlaylistId(null);
                setAddMediaOpen(true);
              }}
              onContextMenuPlaylist={(pl, x, y) => setPlaylistContextMenu({ playlist: pl, x, y })}
              onContextMenuTrack={(t, x, y, q) => setTrackContextMenu({ track: t, x, y, queue: q })}
            />
          )}

          {view === 'playlist' && (
            <DetailView
              playlist={prefs.source === 'spotify' ? spotifyPlaylist : api.currentPlaylist}
              loading={prefs.source === 'spotify' ? false : api.status === 'loading'}
              likedIds={api.likedIds}
              playingId={playingId}
              isPlaying={playing}
              onPlay={playTrack}
              onToggleLike={toggleLike}
              onOpenArtist={openArtist}
              onBack={goBack}
              onPlayAll={(tracks) => tracks[0] && playTrack(tracks[0], tracks)}
              onPlayNext={playNext}
              onAddToQueue={addToQueue}
              signedIn={Boolean(api.me) || Boolean(api.currentPlaylist?.isLocal)}
              accountPlaylists={basePlaylists}
              playlistTrackIds={(api.currentPlaylist?.tracks ?? []).map((t) => t.id)}
              playlistBusy={api.playlistBusy}
              onAddToPlaylist={handleAddToPlaylist}
              onRemoveFromPlaylist={handleRemoveFromPlaylist}
              onCreatePlaylist={(title) => handleCreatePlaylist(title)}
              onCopyPlaylist={async (p, title) => {
                const copied = await api.copyPlaylist(p, title);
                if (copied) {
                  openPlaylist(copied);
                }
                return copied;
              }}
              onUpdatePlaylistDetails={handleUpdatePlaylistDetails}
              onEditArtwork={(pl) => setEditingArtworkPlaylist(pl)}
              onReorderPlaylistTracks={handleReorderPlaylistTracks}
              onDeletePlaylist={handleDeletePlaylist}
              onContextMenuPlaylist={(pl, x, y) => setPlaylistContextMenu({ playlist: pl, x, y })}
              onContextMenuTrack={(t, x, y, q) => setTrackContextMenu({ track: t, x, y, queue: q })}
              onContextMenuArtist={(a, x, y) => setArtistContextMenu({ artist: a, x, y })}
              onOpenAddMedia={() => {
                setAddMediaTargetPlaylistId(api.currentPlaylist?.id ?? null);
                setAddMediaOpen(true);
              }}
              onDownload={(t) => void api.downloadTrack(t)}
              downloadingIds={api.downloadingIds}
              onLogin={signIn}
              compactRows={prefs.compactRows}
              showArtwork={prefs.showArtwork}
              currentTrack={track}
              currentTime={time}
              me={api.me}
              notify={notify}
              onSeekTo={seekTo}
            />
          )}

          {view === 'settings' && (
            <SettingsView
              prefs={prefs}
              onPref={setPref}
              onResetPrefs={resetPrefs}
              notify={notify}
              onClearCache={() => {
                void api.clearCache();
              }}
              onClearHistory={api.resetHistory}
              stats={stats}
              status={api.status}
              error={api.error}
              auth={{
                me: api.me,
                loginPending,
                loginError,
                onLogin: signIn,
                manualToken,
                onManualTokenChange: setManualToken,
                onManualTokenSave: saveManualToken,
                manualPending,
                onLogout: logout,
                onSync: () => {
                  setSyncing(true);
                  void api.syncLikes().finally(() => setSyncing(false));
                },
                syncing,
              }}
              eq={eq}
              onEq={changeEq}
              bandCount={eqCount}
              onBandCount={changeBandCount}
              visualizer={visualizer}
              onVisualizer={changeVisualizer}
              themes={themes}
              themeId={themeId}
              onTheme={setThemeId}
              onSaveCustomTheme={(theme) => {
                setThemes((prev) => {
                  const next = [theme, ...prev.filter((t) => t.id !== theme.id)];
                  saveCustomThemes(next.filter((t) => t.custom));
                  return next;
                });
                setThemeId(theme.id);
              }}
              onDeleteCustomTheme={(id) => {
                setThemes((prev) => {
                  const next = prev.filter((t) => t.id !== id);
                  saveCustomThemes(next.filter((t) => t.custom));
                  return next;
                });
                if (themeId === id) setThemeId(BUILT_IN_THEMES[0].id);
              }}
              focusSection={settingsSection}
              accountPlaylists={basePlaylists}
              spotify={{
                available: spotify.available,
                connected: spotify.connected,
                accountName: spotify.accountName,
                product: spotify.product,
                playerReady: spotify.playerReady,
                clientId: prefs.spotifyClientId,
                onClientIdChange: (v) => setPref('spotifyClientId', v),
                redirectUri: spotifyRedirect,
                loginPending: spotifyLoginPending,
                error: spotifyError,
                onConnect: () => void spotifyConnect(),
                onDisconnect: spotifyDisconnect,
              }}
            />
          )}

          {view === 'friends' && (
            <ListenTogetherView
              profile={listenTogether.profile}
              updateProfile={listenTogether.updateProfile}
              friends={listenTogether.friends}
              presences={listenTogether.presences}
              connectionStatus={listenTogether.connectionStatus}
              syncSession={listenTogether.syncSession}
              incomingInvites={listenTogether.incomingInvites}
              chatMessages={listenTogether.chatMessages}
              reactions={listenTogether.reactions}
              currentTrack={track}
              isPlaying={playing}
              onAddFriend={listenTogether.addFriend}
              onRemoveFriend={listenTogether.removeFriend}
              onRenameFriend={listenTogether.renameFriend}
              onFollowFriend={listenTogether.followFriend}
              onStopSync={listenTogether.stopSync}
              incomingSessionRequests={listenTogether.incomingSessionRequests}
              pendingOutgoingRequestTo={listenTogether.pendingOutgoingRequestTo}
              onRequestListenTogether={listenTogether.requestListenTogether}
              onAcceptSessionRequest={listenTogether.acceptSessionRequest}
              onDeclineSessionRequest={listenTogether.declineSessionRequest}
              onCancelSessionRequest={listenTogether.cancelSessionRequest}
              onInviteFriend={listenTogether.inviteFriend}
              onAcceptInvite={listenTogether.acceptInvite}
              onDismissInvite={listenTogether.dismissInvite}
              onCreateRoom={listenTogether.createRoom}
              onJoinRoom={listenTogether.joinRoom}
              onSendChatMessage={listenTogether.sendChatMessage}
              onSendReaction={listenTogether.sendReaction}
              onConnectToFriend={listenTogether.connectToFriend}
              collabPlaylists={listenTogether.collabPlaylists}
              onCreateCollabPlaylist={listenTogether.createCollabPlaylist}
              onInviteFriendToCollab={listenTogether.inviteFriendToCollab}
              onAddTrackToCollab={listenTogether.addTrackToCollab}
              onRemoveTrackFromCollab={listenTogether.removeTrackFromCollab}
              onDeleteCollabPlaylist={listenTogether.deleteCollabPlaylist}
              onPlayCollabPlaylist={(tracks) => {
                if (tracks.length > 0) {
                  setQueue(tracks);
                  void playTrack(tracks[0], tracks, true);
                }
              }}
              onOpenFriendInStatsView={(code) => {
                setStatsFriendCode(code);
                setView('stats');
              }}
              onPlayTrack={(t) => void playTrack(t, [t])}
              onOpenArtist={(artist) => void openArtist(artist)}
            />
          )}

          {view === 'stats' && (
            <StatsView
              friends={listenTogether.friends}
              presences={listenTogether.presences}
              onPlayTrack={(t, q) => void playTrack(t, q || [t])}
              onOpenArtist={(artist) => void openArtist(artist)}
              initialFriendCode={statsFriendCode || undefined}
            />
          )}
          </div>
        </main>

        <PlayerBar
          track={track}
          isPlaying={playing}
          onContextMenuTrack={(t, x, y) => setTrackContextMenu({ track: t, x, y })}
          onStartRadio={startTrackRadio}
          isBuffering={buffering}
          currentTime={time}
          duration={dur}
          volume={volume}
          muted={muted}
          liked={track ? api.likedIds.includes(track.id) : false}
          queue={queue}
          shuffle={shuffle}
          repeat={repeat}
          getFreq={engine.getFreq}
          onTogglePlay={toggle}
          onNext={next}
          onPrev={prev}
          onSeek={seekTo}
          onVolume={setVolume}
          onMute={() => setMuted((m) => !m)}
          rate={rate}
          onRate={setRate}
          preservePitch={preservePitch}
          onPreservePitch={setPreservePitch}
          onToggleLike={() => track && api.toggleLike(track)}
          onShuffle={() => setShuffle((s) => !s)}
          onRepeat={() => setRepeat((r) => (r === 'off' ? 'all' : r === 'all' ? 'one' : 'off'))}
          onOpenQueue={() => setQueueOpen((o) => !o)}
          queueOpen={queueOpen}
          onOpenFriends={() => setFriendsDrawerOpen((o) => !o)}
          isSyncActive={listenTogether.syncSession.mode !== 'idle'}
          syncTargetName={listenTogether.syncSession.targetName || listenTogether.syncSession.partnerName || listenTogether.syncSession.roomName}
          friends={listenTogether.friends}
          presences={listenTogether.presences}
          onFollowFriend={listenTogether.followFriend}
          onRequestListenTogether={listenTogether.requestListenTogether}
          pendingOutgoingRequestTo={listenTogether.pendingOutgoingRequestTo}
          syncSession={listenTogether.syncSession}
          onStopSync={listenTogether.stopSync}
          eq={eq}
          onEq={changeEq}
          visualizer={visualizer}
          visualizerThreshold={prefs.visualizerThreshold}
          visualizerSensitivity={prefs.visualizerSensitivity}
          visualizerSmoothing={prefs.visualizerSmoothing}
          visualizerBars={prefs.visualizerBars}
          lowResourceMode={prefs.lowResourceMode}
          renderPlaylistAction={playlistAction}
          onAddToQueue={addToQueue}
          onOpenSettings={(section) => navTo('settings', { section })}
          onOpenArtist={openArtist}
          me={api.me}
          signedIn={Boolean(api.me)}
          notify={notify}
          onRequireSignIn={() => navTo('settings', { section: 'account' })}
          bandCount={eqCount}
          onDownload={() => track && void api.downloadTrack(track)}
          downloading={Boolean(track && api.downloadingIds.includes(track.id))}
          onTriggerEndOfQueue={triggerEndOfQueue}
          loadingSimilarQueue={loadingSimilarQueue}
        />
      </div>

      {/* Floating Incoming Co-Listening Request Notification */}
      {listenTogether.incomingSessionRequests.length > 0 && (
        <div
          className={`fixed ${isCustomTitleBar ? 'top-11' : 'top-6'} left-1/2 -translate-x-1/2 z-[100] max-w-md w-[calc(100vw-32px)] flex flex-col gap-2 pointer-events-auto animate-in slide-in-from-top-4 duration-200`}
        >
          {listenTogether.incomingSessionRequests.map((req) => (
            <div
              key={req.senderCode}
              className="p-4 rounded-2xl bg-sc-panel/95 backdrop-blur-xl border border-sc-orange/40 shadow-2xl flex items-center gap-3.5"
            >
              <img
                src={req.senderAvatar || `https://api.dicebear.com/7.x/identicon/svg?seed=${req.senderCode}`}
                alt=""
                className="w-11 h-11 rounded-full border border-sc-line flex-shrink-0 object-cover"
              />
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-sc-orange animate-pulse" />
                  <p className="text-[11px] font-bold uppercase tracking-wider text-sc-orange">
                    Listening Together Invitation
                  </p>
                </div>
                <p className="text-[13px] font-semibold text-sc-fg truncate mt-0.5">
                  <span className="text-sc-orange">{req.senderName}</span> invited you to listen together
                </p>
                <p className="text-[11px] text-sc-muted">
                  Both of you will control playback in real-time sync
                </p>
              </div>
              <div className="flex items-center gap-1.5 flex-shrink-0">
                <button
                  type="button"
                  onClick={() => listenTogether.acceptSessionRequest(req.senderCode)}
                  className="px-3 py-1.5 rounded-lg bg-sc-orange hover:bg-sc-orange-soft text-black text-[12px] font-bold shadow-md hover:scale-105 active:scale-95 transition-all"
                >
                  Accept
                </button>
                <button
                  type="button"
                  onClick={() => listenTogether.declineSessionRequest(req.senderCode)}
                  className="px-2.5 py-1.5 rounded-lg bg-sc-surface hover:bg-sc-line text-sc-muted hover:text-sc-fg text-[12px] font-medium transition-all"
                >
                  Decline
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {!clientIdReady && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-sc-bg/85 backdrop-blur-md animate-fade-in pointer-events-none">
          <div className="flex flex-col items-center gap-4 p-8 rounded-3xl border border-sc-line bg-sc-panel shadow-2xl max-w-sm w-full mx-4 text-center pointer-events-auto">
            <div className="relative">
              <div className="w-16 h-16 rounded-2xl bg-sc-orange/15 flex items-center justify-center text-sc-orange">
                <Cloud className="w-8 h-8 animate-pulse" />
              </div>
              <span className="absolute -top-1 -right-1 w-3.5 h-3.5 rounded-full bg-sc-orange animate-ping opacity-75" />
            </div>
            <div>
              <h3 className="text-lg font-bold text-sc-fg tracking-tight">Connecting to SoundCloud</h3>
              <p className="text-[12px] text-sc-muted mt-1 leading-relaxed">
                Establishing connection and loading your music library...
              </p>
            </div>
            <div className="w-full h-1.5 rounded-full bg-sc-fill/10 overflow-hidden relative mt-1">
              <div className="absolute inset-y-0 w-1/3 bg-gradient-to-r from-sc-orange to-sc-orange-soft rounded-full animate-indeterminate" />
            </div>
          </div>
        </div>
      )}

      <FriendsPopover
        isOpen={friendsDrawerOpen}
        onClose={() => setFriendsDrawerOpen(false)}
        profile={listenTogether.profile}
        updateProfile={listenTogether.updateProfile}
        friends={listenTogether.friends}
        presences={listenTogether.presences}
        connectionStatus={listenTogether.connectionStatus}
        syncSession={listenTogether.syncSession}
        incomingInvites={listenTogether.incomingInvites}
        chatMessages={listenTogether.chatMessages}
        reactions={listenTogether.reactions}
        currentTrack={track}
        isPlaying={playing}
        soundCloudUser={api.me}
        onAddFriend={listenTogether.addFriend}
        onRemoveFriend={listenTogether.removeFriend}
        onRenameFriend={listenTogether.renameFriend}
        onFollowFriend={listenTogether.followFriend}
        onStopSync={listenTogether.stopSync}
        incomingSessionRequests={listenTogether.incomingSessionRequests}
        pendingOutgoingRequestTo={listenTogether.pendingOutgoingRequestTo}
        onRequestListenTogether={listenTogether.requestListenTogether}
        onAcceptSessionRequest={listenTogether.acceptSessionRequest}
        onDeclineSessionRequest={listenTogether.declineSessionRequest}
        onCancelSessionRequest={listenTogether.cancelSessionRequest}
        onInviteFriend={listenTogether.inviteFriend}
        onAcceptInvite={listenTogether.acceptInvite}
        onDismissInvite={listenTogether.dismissInvite}
        onCreateRoom={listenTogether.createRoom}
        onJoinRoom={listenTogether.joinRoom}
        onSendChatMessage={listenTogether.sendChatMessage}
        onSendReaction={listenTogether.sendReaction}
        onConnectToFriend={listenTogether.connectToFriend}
        onOpenFriendInStatsView={(code) => {
          setStatsFriendCode(code);
          setView('stats');
          setFriendsDrawerOpen(false);
        }}
        onPlayTrack={(t) => void playTrack(t, [t])}
        onOpenArtist={(artist) => void openArtist(artist)}
      />

      {queueOpen && (
        <QueueDrawer
          queue={queue}
          currentId={track?.id ?? null}
          onClose={() => setQueueOpen(false)}
          onPlay={playTrack}
          onOpenArtist={openArtist}
          onTriggerEndOfQueue={triggerEndOfQueue}
          onAppendSimilar={appendSimilarToQueue}
          onClearQueue={clearQueue}
          loadingSimilar={loadingSimilarQueue}
        />
      )}

      <SoundHeardle
        isOpen={heardleOpen}
        onClose={() => setHeardleOpen(false)}
        likedTracks={api.likedTracks}
        playlists={sidebarPlaylists}
        resolvePlayable={api.resolvePlayable}
        onPlayFullTrack={(t) => {
          setHeardleOpen(false);
          void playTrack(t, [t]);
        }}
      />

      {!autoUpdater.dismissed && (
        <UpdateBanner
          updateState={autoUpdater.updateState}
          onDownload={autoUpdater.downloadUpdate}
          onInstall={autoUpdater.quitAndInstall}
          onDismiss={autoUpdater.dismiss}
          hasCustomTitleBar={isCustomTitleBar}
        />
      )}

      {addMediaOpen && (
        <AddMediaModal
          isOpen={addMediaOpen}
          onClose={() => {
            setAddMediaOpen(false);
            setAddMediaTargetPlaylistId(null);
          }}
          playlists={localPlaylists}
          defaultPlaylistId={addMediaTargetPlaylistId}
          initialTab={addMediaInitialTab}
          onAddTracks={handleAddTracks}
          onAddPlaylist={handleAddPlaylist}
          onPlayTrack={(t, q) => void playTrack(t, q || [t])}
          onAddToQueue={(tracks) => {
            setQueue((prev) => {
              const existing = new Set(prev.map((x) => x.id));
              const fresh = tracks.filter((x) => !existing.has(x.id));
              return [...prev, ...fresh];
            });
            notify(`Added ${tracks.length} ${tracks.length === 1 ? 'track' : 'tracks'} to queue`);
          }}
          onPlayNext={(t) => playNext(t)}
          onTogglePlayPause={() => {
            if (playing) {
              engine.pause();
              setPlaying(false);
            } else {
              void engine.play();
              setPlaying(true);
            }
          }}
          playingId={playingId}
          isPlaying={playing}
          notify={notify}
        />
      )}

      {isWindowDragging && (
        <div className="fixed inset-0 z-50 pointer-events-none flex items-center justify-center bg-black/70 backdrop-blur-sm border-2 border-dashed border-orange-500 m-3 rounded-2xl animate-in fade-in duration-150">
          <div className="flex flex-col items-center gap-3 p-8 rounded-2xl bg-zinc-900/90 border border-white/10 shadow-2xl text-center">
            <div className="w-16 h-16 rounded-2xl bg-orange-500/20 text-orange-400 flex items-center justify-center">
              <Upload className="w-8 h-8 animate-bounce" />
            </div>
            <div>
              <h3 className="text-xl font-bold text-white">Drop music files here</h3>
              <p className="text-sm text-zinc-400 mt-1 max-w-sm">
                Add audio files (.mp3, .flac, .wav, .m4a) or playlists (.m3u, .pls) to your library
              </p>
            </div>
          </div>
        </div>
      )}

      <PlaylistContextMenu
        state={playlistContextMenu}
        onClose={() => setPlaylistContextMenu(null)}
        onPlay={(pl) => {
          if (pl.tracks && pl.tracks[0]) {
            playTrack(pl.tracks[0], pl.tracks);
          } else {
            openPlaylist(pl);
          }
        }}
        onPlayNext={(tracks) => {
          if (!tracks.length) return;
          [...tracks].reverse().forEach((t) => playNext(t));
          notify(`Added ${tracks.length} track${tracks.length === 1 ? '' : 's'} to play next`);
        }}
        onAddToQueue={(tracks) => {
          if (!tracks.length) return;
          tracks.forEach(addToQueue);
          notify(`Added ${tracks.length} track${tracks.length === 1 ? '' : 's'} to queue`);
        }}
        onCopyPlaylist={async (pl) => {
          const copied = await api.copyPlaylist(pl, pl.title);
          if (copied) openPlaylist(copied);
        }}
        onHidePlaylist={(id) => {
          const next = [...(prefs.hiddenPlaylistIds || []), id];
          setPref('hiddenPlaylistIds', next);
          notify('Playlist hidden from sidebar');
        }}
        onDeletePlaylist={handleDeletePlaylist}
        onOpenAddMedia={(id) => {
          setAddMediaTargetPlaylistId(id);
          setAddMediaOpen(true);
        }}
        onEditArtwork={(pl) => setEditingArtworkPlaylist(pl)}
        onSaveCover={handleSavePicture}
        ownsPlaylist={Boolean(
          playlistContextMenu &&
            (playlistContextMenu.playlist.isLocal ||
              playlistContextMenu.playlist.source === 'server' ||
              (api.me && playlistContextMenu.playlist.owner?.id === api.me.id) ||
              api.accountPlaylists.some((p) => p.id === playlistContextMenu.playlist.id))
        )}
      />

      <TrackContextMenu
        state={trackContextMenu}
        onClose={() => setTrackContextMenu(null)}
        onPlay={(t, q) => playTrack(t, q || [t])}
        onPlayNext={playNext}
        onAddToQueue={addToQueue}
        onToggleLike={toggleLike}
        isLiked={Boolean(trackContextMenu && api.likedIds.includes(trackContextMenu.track.id))}
        onOpenArtist={openArtist}
        onSaveArtwork={handleSavePicture}
      />

      <ArtistContextMenu
        state={artistContextMenu}
        onClose={() => setArtistContextMenu(null)}
        onOpenArtist={openArtist}
        onSaveAvatar={handleSavePicture}
      />

      {editingArtworkPlaylist && (
        <EditPlaylistArtworkModal
          isOpen={Boolean(editingArtworkPlaylist)}
          playlist={editingArtworkPlaylist}
          onClose={() => setEditingArtworkPlaylist(null)}
          onSave={async (newArtwork) => {
            await handleUpdatePlaylistDetails(editingArtworkPlaylist.id, { artwork: newArtwork });
          }}
          notify={notify}
        />
      )}

      <Toasts toasts={toasts} />
      </div>
    </div>
  );
}

export { App };