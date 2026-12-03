// src/features/settings/backupIO.ts
//
// Lapisan IO ekspor/impor cadangan + preset (bukan logika murni —
// modul ini mengimpor expo + store, jadi TIDAK diuji Jest node;
// yang diuji adalah backup.ts).
//
// Memakai fasilitas yang SUDAH ADA di aplikasi (jangan tambah dependensi):
// - expo-file-system/legacy: tulis/baca file JSON (pola DevDBManager).
// - expo-sharing: share sheet (pola DevDBManager).
// - expo-document-picker: pilih file cadangan (pola impor M3U di Library).
//
// ATURAN TERAPKAN (lihat backup.ts): merge, bukan wipe. Seksi yang
// tidak ada di file dibiarkan; preset/profil digabung by id; IR
// convolver hanya dipulihkan bila file-nya masih ada di perangkat ini.

import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import * as DocumentPicker from "expo-document-picker";
import Constants from "expo-constants";

import { useEqualizerStore } from "@/features/equalizer/store/equalizerStore";
import { ALL_PRESETS } from "@/features/equalizer/constants/presets";
import {
  VISIBLE_SECTIONS_KEY,
  parseVisibleSections,
  serializeVisibleSections,
} from "@/features/equalizer/utils/visibleSections";
import { useHeadphoneStore } from "@/features/headphone/store/headphoneStore";
import { useHrtfStore } from "@/features/hrtf/store/hrtfStore";
import { useReplayGainStore } from "@/features/replaygain/store/replayGainStore";
import { useCrossfadeStore } from "@/features/crossfade/store/crossfadeStore";
import { useConvolverStore } from "@/features/convolver/store/convolverStore";
import { useOutputProfileStore } from "@/features/outputprofile/store/outputProfileStore";
import { usePlayerStore } from "@/features/player/store/playerStore";
import { useLibraryStore } from "@/features/library/store/libraryStore";
import { useArtworkDisplayStore } from "@/features/player/store/artworkDisplayStore";
import { BackgroundScanTask } from "@/features/library/services/BackgroundScanTask";
import PlaylistService from "@/features/playlist/api/service";
import { LibraryScanner } from "@/features/library/api/scanner";
import { db } from "@/shared/lib/sqlite";
import type {
  EqualizerBand,
  EqualizerStore,
  Preset,
} from "@/features/equalizer/types";
import {
  BACKUP_FORMAT_VERSION,
  backupFileName,
  buildBackup,
  buildPlaylistBackup,
  buildPresetFile,
  mergeHeadphoneProfiles,
  mergePresets,
  parseImportFile,
  parsePlaylistBackupFile,
  playlistBackupFileName,
  presetFileName,
  resolveImportedPreset,
  resolvePlaylistSongKeys,
  sanitizePreset,
  type BackupSettings,
  type PlaylistBackup,
  type PlaylistBackupEntry,
  type PlaylistSongKey,
  type SettingsBackup,
  type SongRowForResolve,
} from "./backup";

// Versi dibaca dari app.json seperti Settings → Tentang.
const getAppVersion = (): string =>
  Constants.expoConfig?.version ??
  (Constants.manifest as { version?: string } | null)?.version ??
  "-";

const errorMessage = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

// ─── Kumpul snapshot ────────────────────────────────────────────────────────

/**
 * Baca SEMUA pengaturan yang bisa dicadangkan dari store yang sedang
 * berjalan. Tema dilewatkan pemanggil (Settings punya useTheme) supaya
 * modul ini tidak menduplikasi kunci storage ThemeContext.
 *
 * TIDAK ikut: isi library, sesi pemutaran (lagu/antrean/posisi terakhir),
 * antrean scan, status onboarding, file audio IR (hanya metadata-nya).
 */
export async function collectBackupSettings(
  themeId?: string,
): Promise<BackupSettings> {
  const eq = useEqualizerStore.getState();
  const hp = useHeadphoneStore.getState();
  const rg = useReplayGainStore.getState();
  const xf = useCrossfadeStore.getState();
  const conv = useConvolverStore.getState();
  const out = useOutputProfileStore.getState();
  const player = usePlayerStore.getState();
  const lib = useLibraryStore.getState();
  const artwork = useArtworkDisplayStore.getState();

  // Seksi tampil Equalizer: hanya bila user pernah menyimpannya.
  // Kunci tidak ada = belum pernah diubah = jangan tulis default ke
  // dalam file (impor file itu tidak boleh menimpa pilihan orang lain
  // dengan default kita).
  const visibleRaw = await AsyncStorage.getItem(VISIBLE_SECTIONS_KEY).catch(
    () => null,
  );

  const settings: BackupSettings = {
    equalizer: {
      bands: eq.bands,
      activePresetId: eq.activePresetId,
      customPresets: eq.customPresets,
      isEQEnabled: eq.isEQEnabled,
      isBassEnabled: eq.isBassEnabled,
      isVirtualizerEnabled: eq.isVirtualizerEnabled,
      isReverbEnabled: eq.isReverbEnabled,
      bassStrength: eq.bassStrength,
      virtualizerLevel: eq.virtualizerLevel,
      reverbPreset: eq.reverbPreset,
      masterGain: eq.masterGain,
      eqEnabledBeforeBitPerfect: eq.eqEnabledBeforeBitPerfect,
    },
    headphone: {
      profiles: hp.profiles,
      deviceProfiles: hp.deviceProfiles,
      activeProfileId: hp.activeProfileId,
      enabled: hp.enabled,
    },
    hrtf: { isHrtfEnabled: useHrtfStore.getState().isHrtfEnabled },
    replayGain: {
      isReplayGainEnabled: rg.isReplayGainEnabled,
      replayGainMode: rg.replayGainMode,
    },
    crossfade: { crossfadeSeconds: xf.crossfadeSeconds },
    convolver: {
      isConvolverEnabled: conv.isConvolverEnabled,
      ir: conv.ir,
    },
    outputProfile: { enabled: out.enabled, mapping: out.mapping },
    player: {
      playbackSpeed: player.playbackSpeed,
      tuningCents: player.tuningCents,
      resonanceIntensity: player.resonanceIntensity,
      solfeggioFreq: player.solfeggioFreq,
      solfeggioTemplateId: player.solfeggioTemplateId,
      brainwaveFreq: player.brainwaveFreq,
      brainwaveIntensity: player.brainwaveIntensity,
      solfeggioEnabled: player.solfeggioEnabled,
      audioMode: player.audioMode,
    },
    library: {
      isAutoScanEnabled: lib.isAutoScanEnabled,
      isAutoEnrichingEnabled: lib.isAutoEnrichingEnabled,
    },
    artwork: { artworkFit: artwork.artworkFit },
  };
  if (themeId) settings.theme = { themeId };
  if (visibleRaw !== null) {
    settings.equalizerSections = parseVisibleSections(visibleRaw);
  }
  return settings;
}

// ─── Ekspor ───────────────────────────────────────────────────────────────

export type ExportResult =
  | { ok: true; kind: "exported"; fileName: string }
  | { ok: false; kind: "error"; error: string };

async function writeAndShare(
  json: string,
  fileName: string,
  dialogTitle: string,
): Promise<ExportResult> {
  try {
    const uri = `${FileSystem.cacheDirectory}${fileName}`;
    await FileSystem.writeAsStringAsync(uri, json, {
      encoding: FileSystem.EncodingType.UTF8,
    });
    if (!(await Sharing.isAvailableAsync())) {
      return {
        ok: false,
        kind: "error",
        error: "Berbagi file tidak tersedia di perangkat ini.",
      };
    }
    await Sharing.shareAsync(uri, {
      mimeType: "application/json",
      dialogTitle,
      UTI: "public.json",
    });
    return { ok: true, kind: "exported", fileName };
  } catch (e) {
    console.warn("[Backup] tulis/bagi file gagal:", e);
    return {
      ok: false,
      kind: "error",
      error: `Gagal menulis file cadangan: ${errorMessage(e)}`,
    };
  }
}

/** Ekspor semua pengaturan + preset ke satu file JSON, lalu buka share sheet. */
export async function exportSettingsBackup(
  themeId?: string,
): Promise<ExportResult> {
  try {
    const settings = await collectBackupSettings(themeId);
    const backup = buildBackup(settings, getAppVersion());
    return writeAndShare(
      JSON.stringify(backup, null, 2),
      backupFileName(),
      "Bagikan cadangan PristineAudio",
    );
  } catch (e) {
    console.warn("[Backup] ekspor gagal:", e);
    return {
      ok: false,
      kind: "error",
      error: `Gagal membuat cadangan: ${errorMessage(e)}`,
    };
  }
}

/**
 * Bagikan SATU preset EQ sebagai file. Yang dibagikan adalah preset yang
 * sedang AKTIF sesuai bunyinya saat ini (kurva + bass/widener/reverb
 * yang sedang berlaku) — bukan salinan preset tersimpan yang mungkin
 * sudah diedit sesudahnya.
 */
export async function sharePresetFile(input: {
  name: string;
  bands: EqualizerBand[];
  bassBoost?: number;
  virtualizer?: number;
  reverb?: number;
}): Promise<ExportResult> {
  const warnings: string[] = [];
  const preset = sanitizePreset(
    {
      id: `shared-${Date.now().toString(36)}`,
      name: input.name,
      isCustom: true,
      bands: input.bands,
      bassBoost: input.bassBoost,
      virtualizer: input.virtualizer,
      reverb: input.reverb,
    },
    warnings,
    "preset",
  );
  if (!preset) {
    return {
      ok: false,
      kind: "error",
      error: "Preset saat ini tidak valid, tidak bisa dibagikan.",
    };
  }
  const file = buildPresetFile(preset, getAppVersion());
  return writeAndShare(
    JSON.stringify(file, null, 2),
    presetFileName(preset.name),
    `Bagikan preset "${preset.name}"`,
  );
}

// ─── Ekspor/impor playlist + favorit + rating (BK-1) ─────────────────────
//
// Terpisah dari cadangan pengaturan (yang TIDAK mencakup ketiganya).
// Kunci lagu diambil langsung dari DB (JOIN playlist_songs → songs):
// mapRowToSong PlaylistService TIDAK memetakan originalUri/fileSize,
// jadi kunci dari objek Song hasil getAllPlaylists tidak lengkap.

type PlaylistSongRow = {
  playlist_id: string;
  uri: string;
  originalUri: string | null;
  filename: string;
  title: string;
  fileSize: number | null;
};

function songKeyFromRow(row: {
  uri?: unknown;
  originalUri?: unknown;
  filename?: unknown;
  title?: unknown;
  fileSize?: unknown;
}): PlaylistSongKey | null {
  const uri = typeof row.uri === "string" ? row.uri : "";
  const filename = typeof row.filename === "string" ? row.filename : "";
  if (!uri || !filename) return null;
  const key: PlaylistSongKey = {
    uri,
    filename,
    title: typeof row.title === "string" ? row.title : filename,
    fileSize:
      typeof row.fileSize === "number" && Number.isFinite(row.fileSize)
        ? Math.max(0, Math.floor(row.fileSize))
        : 0,
  };
  if (typeof row.originalUri === "string" && row.originalUri) {
    key.originalUri = row.originalUri;
  }
  return key;
}

/** Kumpulkan playlist buatan + favorit + rating untuk diekspor. */
export async function collectPlaylistBackup(): Promise<{
  playlists: PlaylistBackupEntry[];
  favorites: PlaylistSongKey[];
  ratings: Array<PlaylistSongKey & { rating: number }>;
}> {
  const playlistsMeta = await PlaylistService.getAllPlaylists();
  // Satu JOIN untuk SEMUA lagu playlist (urut posisi) — bukan satu
  // query per playlist.
  const playlistRows = (db.execute(
    `SELECT ps.playlist_id, s.uri, s.originalUri, s.filename, s.title, s.fileSize
     FROM playlist_songs ps
     JOIN songs s ON s.id = ps.song_id
     ORDER BY ps.playlist_id, ps.position`,
  ).rows?._array ?? []) as PlaylistSongRow[];
  const songsByPlaylist = new Map<string, PlaylistSongKey[]>();
  for (const row of playlistRows) {
    const key = songKeyFromRow(row);
    if (!key) continue;
    const list = songsByPlaylist.get(row.playlist_id) ?? [];
    list.push(key);
    songsByPlaylist.set(row.playlist_id, list);
  }
  const playlists: PlaylistBackupEntry[] = playlistsMeta.map((p) => {
    const entry: PlaylistBackupEntry = {
      name: p.name,
      songs: songsByPlaylist.get(p.id) ?? [],
    };
    if (p.description) entry.description = p.description;
    return entry;
  });
  const favRows = (db.execute(
    `SELECT uri, originalUri, filename, title, fileSize FROM songs WHERE isFavorite = 1`,
  ).rows?._array ?? []) as Array<Record<string, unknown>>;
  const favorites: PlaylistSongKey[] = [];
  for (const row of favRows) {
    const key = songKeyFromRow(row);
    if (key) favorites.push(key);
  }
  const ratingRows = (db.execute(
    `SELECT uri, originalUri, filename, title, fileSize, rating FROM songs WHERE rating > 0`,
  ).rows?._array ?? []) as Array<Record<string, unknown>>;
  const ratings: Array<PlaylistSongKey & { rating: number }> = [];
  for (const row of ratingRows) {
    const key = songKeyFromRow(row);
    const rating =
      typeof row.rating === "number" && Number.isFinite(row.rating)
        ? Math.min(5, Math.max(0, Math.round(row.rating)))
        : 0;
    if (key && rating > 0) ratings.push({ ...key, rating });
  }
  return { playlists, favorites, ratings };
}

/** Ekspor playlist + favorit + rating ke satu file JSON, lalu share sheet. */
export async function exportPlaylistBackup(): Promise<ExportResult> {
  try {
    const data = await collectPlaylistBackup();
    const backup = buildPlaylistBackup(data, getAppVersion());
    return writeAndShare(
      JSON.stringify(backup, null, 2),
      playlistBackupFileName(),
      "Bagikan cadangan playlist PristineAudio",
    );
  } catch (e) {
    console.warn("[Backup] ekspor playlist gagal:", e);
    return {
      ok: false,
      kind: "error",
      error: `Gagal membuat cadangan playlist: ${errorMessage(e)}`,
    };
  }
}

export interface PlaylistImportReport {
  playlistsCreated: number;
  playlistsMerged: number;
  playlistSongsAdded: number;
  favoritesApplied: number;
  ratingsApplied: number;
  skippedSongs: number;
  warnings: string[];
}

export type PlaylistImportResult =
  | { ok: true; kind: "playlist-backup"; report: PlaylistImportReport }
  | { ok: false; kind: "canceled" }
  | { ok: false; kind: "error"; error: string };

/**
 * Terapkan file cadangan playlist: playlist digabung berdasarkan nama
 * persis (yang sudah ada ditambah lagunya, yang belum dibuat baru —
 * impor tidak pernah menghapus playlist lokal); favorit/rating
 * diterapkan ke lagu yang cocok. Lagu yang tidak ditemukan di library
 * dilewati dan dihitung (skippedSongs) — bukan gagal.
 */
async function applyPlaylistBackup(
  backup: PlaylistBackup,
): Promise<PlaylistImportReport> {
  const warnings: string[] = [];
  // Satu SELECT untuk semua pencocokan kunci (lihat resolvePlaylistSongKeys).
  const rows = (db.execute(
    `SELECT id, uri, originalUri, filename, fileSize FROM songs`,
  ).rows?._array ?? []) as SongRowForResolve[];
  let skippedSongs = 0;
  const resolveCounted = (keys: PlaylistSongKey[]): string[] => {
    const ids = resolvePlaylistSongKeys(keys, rows);
    const out: string[] = [];
    for (const id of ids) {
      if (id) out.push(id);
      else skippedSongs++;
    }
    return out;
  };

  const existing = await PlaylistService.getAllPlaylists();
  const byName = new Map(existing.map((p) => [p.name, p]));
  let playlistsCreated = 0;
  let playlistsMerged = 0;
  let playlistSongsAdded = 0;
  for (const entry of backup.playlists) {
    const ids = resolveCounted(entry.songs);
    if (ids.length === 0) continue;
    const target = byName.get(entry.name);
    if (target) {
      const before = target.songs.length;
      await PlaylistService.addToPlaylist(target.id, ids);
      // INSERT OR IGNORE: duplikat tidak menambah — hitung ulang
      // dari isi sebenarnya, bukan dari jumlah yang dikirim.
      const after =
        (await PlaylistService.getPlaylist(target.id))?.songs.length ??
        before;
      playlistSongsAdded += Math.max(0, after - before);
      playlistsMerged++;
    } else {
      const created = await PlaylistService.createPlaylist({
        name: entry.name,
        description: entry.description,
        songIds: ids,
      });
      byName.set(entry.name, created);
      playlistSongsAdded += ids.length;
      playlistsCreated++;
    }
  }

  let favoritesApplied = 0;
  for (const id of resolveCounted(backup.favorites)) {
    // setFavorite = penulis tunggal kolom isFavorite (scanner.ts).
    if (LibraryScanner.setFavorite(id, true)) favoritesApplied++;
  }

  let ratingsApplied = 0;
  const ratingIds = resolvePlaylistSongKeys(backup.ratings, rows);
  backup.ratings.forEach((item, i) => {
    const id = ratingIds[i];
    if (!id) {
      skippedSongs++;
      return;
    }
    LibraryScanner.updateRating(id, item.rating);
    ratingsApplied++;
  });

  return {
    playlistsCreated,
    playlistsMerged,
    playlistSongsAdded,
    favoritesApplied,
    ratingsApplied,
    skippedSongs,
    warnings,
  };
}

/**
 * Pilih file (.json) → validasi → terapkan cadangan playlist. Pola
 * pemilih file sama dengan importSettingsFile (tipe mime longgar karena
 * sebagian file manager melaporkan .json sebagai octet-stream;
 * gerbangnya validasi isi, bukan filter picker).
 */
export async function importPlaylistBackupFile(): Promise<PlaylistImportResult> {
  try {
    const result = await DocumentPicker.getDocumentAsync({
      type: "*/*",
      copyToCacheDirectory: true,
    });
    if (result.canceled || !result.assets || result.assets.length === 0) {
      return { ok: false, kind: "canceled" };
    }
    const text = await FileSystem.readAsStringAsync(result.assets[0].uri, {
      encoding: FileSystem.EncodingType.UTF8,
    });
    const parsed = parsePlaylistBackupFile(text);
    if (parsed.kind === "error") {
      return { ok: false, kind: "error", error: parsed.error };
    }
    const report = await applyPlaylistBackup(parsed.backup);
    return {
      ok: true,
      kind: "playlist-backup",
      report: {
        ...report,
        warnings: [...parsed.warnings, ...report.warnings],
      },
    };
  } catch (e) {
    console.warn("[Backup] impor playlist gagal:", e);
    return {
      ok: false,
      kind: "error",
      error: `Gagal membaca file: ${errorMessage(e)}`,
    };
  }
}

// ─── Terapkan cadangan ─────────────────────────────────────────────────────

export interface ApplyReport {
  applied: string[];
  warnings: string[];
}

export interface BackupIOHooks {
  /** Dipanggil bila cadangan membawa themeId (Settings meneruskan setTheme). */
  applyThemeId?: (themeId: string) => Promise<void>;
}

type EqPatch = Partial<
  Pick<
    EqualizerStore,
    | "bands"
    | "activePresetId"
    | "customPresets"
    | "isEQEnabled"
    | "isBassEnabled"
    | "isVirtualizerEnabled"
    | "isReverbEnabled"
    | "bassStrength"
    | "virtualizerLevel"
    | "reverbPreset"
    | "masterGain"
    | "eqEnabledBeforeBitPerfect"
  >
>;

async function applyEqualizer(
  section: NonNullable<BackupSettings["equalizer"]>,
  report: ApplyReport,
): Promise<void> {
  const eq = useEqualizerStore.getState();
  const mergedCustom = mergePresets(
    eq.customPresets,
    section.customPresets ?? [],
  );
  const patch: EqPatch = { customPresets: mergedCustom };
  if (section.bands !== undefined) patch.bands = section.bands;
  if (section.activePresetId !== undefined) {
    const known = new Set([
      ...ALL_PRESETS.map((p) => p.id),
      ...mergedCustom.map((p) => p.id),
    ]);
    // activePresetId yang tidak dikenal (presetnya tidak ada di file)
    // jatuh ke "custom": kurva tetap diterapkan, label tidak berbohong.
    patch.activePresetId = known.has(section.activePresetId)
      ? section.activePresetId
      : "custom";
  }
  if (section.isEQEnabled !== undefined)
    patch.isEQEnabled = section.isEQEnabled;
  if (section.isBassEnabled !== undefined)
    patch.isBassEnabled = section.isBassEnabled;
  if (section.isVirtualizerEnabled !== undefined)
    patch.isVirtualizerEnabled = section.isVirtualizerEnabled;
  if (section.isReverbEnabled !== undefined)
    patch.isReverbEnabled = section.isReverbEnabled;
  if (section.bassStrength !== undefined)
    patch.bassStrength = section.bassStrength;
  if (section.virtualizerLevel !== undefined)
    patch.virtualizerLevel = section.virtualizerLevel;
  if (section.reverbPreset !== undefined)
    patch.reverbPreset = section.reverbPreset;
  if (section.masterGain !== undefined) patch.masterGain = section.masterGain;
  if (section.eqEnabledBeforeBitPerfect !== undefined)
    patch.eqEnabledBeforeBitPerfect = section.eqEnabledBeforeBitPerfect;
  useEqualizerStore.setState(patch);
  // EQ menyala = dorong ke native (setEQEnabled(true) yang sudah
  // idempotent: flag + applyAllEffects). EQ mati = state cukup;
  // dorongan terjadi saat user menyalakannya nanti.
  if (useEqualizerStore.getState().isEQEnabled) {
    try {
      await useEqualizerStore.getState().setEQEnabled(true);
    } catch (e) {
      report.warnings.push(
        `Equalizer dipulihkan tapi gagal didorong ke native: ${errorMessage(e)}`,
      );
    }
  }
  report.applied.push("Equalizer + preset");
}

async function applyHeadphone(
  section: NonNullable<BackupSettings["headphone"]>,
  report: ApplyReport,
): Promise<void> {
  const hp = useHeadphoneStore.getState();
  const mergedProfiles = mergeHeadphoneProfiles(
    hp.profiles,
    section.profiles ?? [],
  );
  useHeadphoneStore.setState({
    profiles: mergedProfiles,
    deviceProfiles: {
      ...hp.deviceProfiles,
      ...section.deviceProfiles,
    },
  });
  if (section.enabled && section.activeProfileId) {
    // activateProfile mem-parse presetText di native dan hanya
    // menandai aktif bila native menerimanya — penolakan tidak
    // boleh mengklaim koreksi menyala.
    const ok = await hp.activateProfile(section.activeProfileId);
    if (!ok) {
      useHeadphoneStore.setState({
        activeProfileId: section.activeProfileId,
        enabled: false,
      });
      report.warnings.push(
        "Profil headphone tersimpan, tapi native menolak presetnya — koreksi dimatikan.",
      );
    }
  } else {
    useHeadphoneStore.setState({
      activeProfileId: section.activeProfileId ?? hp.activeProfileId,
    });
    if (section.enabled === false && hp.enabled) {
      await hp.deactivate();
    } else if (section.enabled && !section.activeProfileId) {
      report.warnings.push(
        "Cadangan menyalakan koreksi headphone tanpa profil aktif — koreksi dimatikan.",
      );
    }
  }
  report.applied.push("Koreksi headphone");
}

async function applyConvolver(
  section: NonNullable<BackupSettings["convolver"]>,
  report: ApplyReport,
): Promise<void> {
  const conv = useConvolverStore.getState();
  if (section.ir) {
    // File IR tidak ikut di dalam JSON — pulihkan hanya bila file-nya
    // masih ada di perangkat ini (impor ulang di perangkat yang sama).
    // Di perangkat lain: IR lokal dipertahankan, convolver dimatikan.
    const info = await FileSystem.getInfoAsync(section.ir.path).catch(
      () => null,
    );
    if (info?.exists) {
      useConvolverStore.setState({
        ir: section.ir,
        isConvolverEnabled: section.isConvolverEnabled ?? false,
      });
      await conv.restoreToNative();
    } else {
      useConvolverStore.setState({ isConvolverEnabled: false });
      report.warnings.push(
        `File IR "${section.ir.name}" tidak ditemukan di perangkat ini — convolver dimatikan, IR lokal dipertahankan.`,
      );
    }
  } else {
    if (section.isConvolverEnabled) {
      report.warnings.push(
        "Cadangan menyalakan convolver tanpa file IR — convolver dimatikan.",
      );
    }
    useConvolverStore.setState({ isConvolverEnabled: false });
  }
  report.applied.push("Convolver");
}

async function applyPlayer(
  section: NonNullable<BackupSettings["player"]>,
  report: ApplyReport,
): Promise<void> {
  const player = usePlayerStore.getState();
  // Template dulu (ia ikut mengatur freq + intensitas), lalu nilai
  // eksplisit bila ada — nilai eksplisit menang atas template.
  const steps: Array<[string, () => Promise<void>]> = [];
  if (section.solfeggioTemplateId !== undefined) {
    steps.push([
      "template Solfeggio",
      () => player.setSolfeggioTemplate(section.solfeggioTemplateId!),
    ]);
  }
  if (section.solfeggioFreq !== undefined) {
    steps.push([
      "frekuensi Solfeggio",
      () => player.setSolfeggioFreq(section.solfeggioFreq!),
    ]);
  }
  if (section.resonanceIntensity !== undefined) {
    steps.push([
      "intensitas resonansi",
      () => player.setResonanceIntensity(section.resonanceIntensity!),
    ]);
  }
  if (section.playbackSpeed !== undefined) {
    steps.push([
      "kecepatan putar",
      () => player.setPlaybackSpeed(section.playbackSpeed!),
    ]);
  }
  if (section.tuningCents !== undefined) {
    steps.push(["tuning", () => player.setTuningCents(section.tuningCents!)]);
  }
  if (section.brainwaveFreq !== undefined) {
    steps.push([
      "frekuensi brainwave",
      () => player.setBrainwaveFreq(section.brainwaveFreq!),
    ]);
  }
  // Backup lama belum punya slider binaural terpisah: volumenya dulu
  // mengikuti resonanceIntensity, jadi pulihkan dari nilai itu.
  const brainwaveIntensity =
    section.brainwaveIntensity ?? section.resonanceIntensity;
  if (brainwaveIntensity !== undefined) {
    steps.push([
      "intensitas binaural",
      () => player.setBrainwaveIntensity(brainwaveIntensity),
    ]);
  }
  // Enabled diterapkan sesudah template/freq/intensitas: freq manual
  // menghidupkan resonansi, jadi Off dari backup harus menang terakhir.
  if (section.solfeggioEnabled !== undefined) {
    steps.push([
      "template Solfeggio aktif/mati",
      () => player.setSolfeggioEnabled(section.solfeggioEnabled!),
    ]);
  }
  // Mode PALING AKHIR: ganti mode memicu DSP Guard / reset rantai.
  if (section.audioMode !== undefined) {
    steps.push(["mode audio", () => player.setAudioMode(section.audioMode!)]);
  }
  for (const [label, run] of steps) {
    try {
      await run();
    } catch (e) {
      report.warnings.push(
        `Pemutar: ${label} gagal dipulihkan: ${errorMessage(e)}`,
      );
    }
  }
  report.applied.push("Pemutar");
}

/**
 * BK-4: pembungkus per seksi — SATU seksi yang melempar tidak boleh
 * menggugurkan seksi-seksi sesudahnya (dan laporan `applied` yang
 * sudah jalan). Jalur abort nyata sebelum ini: `applyConvolver` →
 * `preloadConvolverIr` di luar try/catch — sekali melempar,
 * `applyBackup` berhenti dan seksi Library/Tema/dst tidak pernah
 * diterapkan, tanpa jejak di laporan. `applyEqualizer` melindungi
 * push native-nya sendiri secara internal dan `activateProfile`
 * tidak pernah melempar, tapi jaring ini menutup semuanya seragam.
 */
async function runSection(
  label: string,
  report: ApplyReport,
  fn: () => Promise<void> | void,
): Promise<void> {
  try {
    await fn();
  } catch (e) {
    report.warnings.push(`${label} gagal dipulihkan: ${errorMessage(e)}`);
  }
}

/** Terapkan cadangan yang sudah tervalidasi. Seksi yang tidak ada = dibiarkan. */
export async function applyBackup(
  backup: SettingsBackup,
  hooks: BackupIOHooks = {},
): Promise<ApplyReport> {
  const report: ApplyReport = { applied: [], warnings: [] };
  const s = backup.settings;

  const eqSection = s.equalizer;
  if (eqSection) {
    await runSection("Equalizer", report, () =>
      applyEqualizer(eqSection, report),
    );
  }
  const hpSection = s.headphone;
  if (hpSection) {
    await runSection("Koreksi headphone", report, () =>
      applyHeadphone(hpSection, report),
    );
  }
  const hrtfSection = s.hrtf;
  if (hrtfSection) {
    await runSection("HRTF", report, async () => {
      await useHrtfStore.getState().setHrtfEnabled(hrtfSection.isHrtfEnabled);
      report.applied.push("HRTF");
    });
  }
  const rgSection = s.replayGain;
  if (rgSection) {
    await runSection("ReplayGain", report, () => {
      const rg = useReplayGainStore.getState();
      rg.setReplayGainEnabled(rgSection.isReplayGainEnabled);
      rg.setReplayGainMode(rgSection.replayGainMode);
      report.applied.push("ReplayGain");
    });
  }
  const xfSection = s.crossfade;
  if (xfSection) {
    await runSection("Crossfade", report, async () => {
      await useCrossfadeStore
        .getState()
        .setCrossfadeSeconds(xfSection.crossfadeSeconds);
      report.applied.push("Crossfade");
    });
  }
  const convSection = s.convolver;
  if (convSection) {
    await runSection("Convolver", report, () =>
      applyConvolver(convSection, report),
    );
  }
  const outSection = s.outputProfile;
  if (outSection) {
    await runSection("Profil per output", report, () => {
      const out = useOutputProfileStore.getState();
      if (outSection.enabled !== undefined) {
        out.setEnabled(outSection.enabled);
      }
      if (outSection.mapping) {
        // Gabung per kategori (bukan timpa buta): kategori yang tidak
        // disebut di file mempertahankan pemetaan lokal.
        const next = { ...out.mapping, ...outSection.mapping };
        useOutputProfileStore.setState({ mapping: next });
      }
      report.applied.push("Profil per output");
    });
  }
  const playerSection = s.player;
  if (playerSection) {
    await runSection("Pemutar", report, () =>
      applyPlayer(playerSection, report),
    );
  }
  const librarySection = s.library;
  if (librarySection) {
    await runSection("Library", report, async () => {
      // Toggle store adalah flip polos (tanpa efek samping — registrasi
      // tugas background diurus di bawah ini): bandingkan dulu supaya
      // impor menjadi SET, bukan toggle buta.
      const lib = useLibraryStore.getState();
      let didEnableAutoScan = false;
      if (
        librarySection.isAutoScanEnabled !== undefined &&
        librarySection.isAutoScanEnabled !== lib.isAutoScanEnabled
      ) {
        lib.toggleAutoScanEnabled();
        didEnableAutoScan = librarySection.isAutoScanEnabled === true;
      }
      if (
        librarySection.isAutoEnrichingEnabled !== undefined &&
        librarySection.isAutoEnrichingEnabled !== lib.isAutoEnrichingEnabled
      ) {
        lib.toggleAutoEnrichingEnabled();
      }
      // Auto Discovery: tugas background mengikuti flag — sama seperti
      // handler toggle di Settings (register 240 menit / unregister).
      // Auto Enriching: worker mengikuti flag saat resume (lihat
      // resumeEnrichment), jadi tidak perlu di-start di sini.
      if (librarySection.isAutoScanEnabled === true) {
        // BK-3: `register(240)` mengembalikan false bila izin
        // media/notifikasi ditolak — hasil itu dulu diabaikan (hanya
        // `.catch`), sementara flag sudah ON. Cek hasilnya: gagal =
        // kembalikan flag yang baru dibalik restore ini (rollback
        // seperti handler toggle di Settings) + peringatan.
        let ok = false;
        try {
          ok = await BackgroundScanTask.register(240);
        } catch (e) {
          report.warnings.push(
            `Auto Discovery diaktifkan, tapi tugas background gagal didaftarkan: ${errorMessage(e)}`,
          );
        }
        if (!ok) {
          if (didEnableAutoScan) lib.toggleAutoScanEnabled();
          report.warnings.push(
            "Auto Discovery gagal diaktifkan — tugas background tidak berjalan (periksa izin media & notifikasi); flag dikembalikan ke OFF.",
          );
        }
      } else if (librarySection.isAutoScanEnabled === false) {
        await BackgroundScanTask.unregister().catch((e) =>
          report.warnings.push(
            `Auto Discovery dimatikan, tapi tugas background gagal dibatalkan: ${errorMessage(e)}`,
          ),
        );
      }
      report.applied.push("Library");
    });
  }
  const artworkSection = s.artwork;
  if (artworkSection) {
    await runSection("Tampilan sampul", report, () => {
      useArtworkDisplayStore
        .getState()
        .setArtworkFit(artworkSection.artworkFit);
      report.applied.push("Tampilan sampul");
    });
  }
  const themeSection = s.theme;
  if (themeSection && hooks.applyThemeId) {
    await runSection("Tema", report, async () => {
      await hooks.applyThemeId!(themeSection.themeId);
      report.applied.push("Tema");
    });
  }
  const eqSectionsSection = s.equalizerSections;
  if (eqSectionsSection) {
    await runSection("Tampilan seksi Equalizer", report, async () => {
      await AsyncStorage.setItem(
        VISIBLE_SECTIONS_KEY,
        serializeVisibleSections(eqSectionsSection),
      ).catch((e) =>
        report.warnings.push(
          `Tampilan seksi Equalizer gagal dipulihkan: ${errorMessage(e)}`,
        ),
      );
      report.applied.push("Tampilan seksi Equalizer");
    });
  }
  return report;
}

// ─── Impor ────────────────────────────────────────────────────────────────

export type ImportResult =
  | {
      ok: true;
      kind: "backup";
      applied: string[];
      warnings: string[];
    }
  | { ok: true; kind: "preset"; presetName: string; warnings: string[] }
  // Sama seperti ParseImportResult: diskriminan `kind` (string), bukan
  // `ok` (boolean) — lihat komentar di backup.ts.
  | { ok: false; kind: "canceled" }
  | { ok: false; kind: "error"; error: string };

/**
 * Pilih file (.json) → validasi → terapkan. Menerima cadangan lengkap
 * MAUPUN file preset EQ tunggal: file preset menambahkan preset itu ke
 * daftar profil (id bentrok → id baru, nama dipertahankan).
 */
export async function importSettingsFile(
  hooks: BackupIOHooks = {},
): Promise<ImportResult> {
  try {
    const result = await DocumentPicker.getDocumentAsync({
      // "*/*": sebagian file manager melaporkan .json sebagai
      // application/octet-stream — filter mime yang ketat akan
      // menyembunyikan file cadangan yang sah. Gerbangnya adalah
      // validasi isi (parseImportFile), bukan filter picker.
      type: "*/*",
      copyToCacheDirectory: true,
    });
    if (result.canceled || !result.assets || result.assets.length === 0) {
      return { ok: false, kind: "canceled" };
    }
    const text = await FileSystem.readAsStringAsync(result.assets[0].uri, {
      encoding: FileSystem.EncodingType.UTF8,
    });
    const parsed = parseImportFile(text);
    if (parsed.kind === "error") {
      return { ok: false, kind: "error", error: parsed.error };
    }
    if (parsed.kind === "preset") {
      const existingIds = new Set([
        ...ALL_PRESETS.map((p) => p.id),
        ...useEqualizerStore.getState().customPresets.map((p) => p.id),
      ]);
      const { preset, renamed } = resolveImportedPreset(
        existingIds,
        parsed.preset,
      );
      useEqualizerStore.setState({
        customPresets: [...useEqualizerStore.getState().customPresets, preset],
      });
      const warnings = [...parsed.warnings];
      if (renamed) {
        warnings.push(
          "ID preset bentrok dengan preset yang sudah ada — disimpan dengan ID baru.",
        );
      }
      return { ok: true, kind: "preset", presetName: preset.name, warnings };
    }
    const report = await applyBackup(parsed.backup, hooks);
    return {
      ok: true,
      kind: "backup",
      applied: report.applied,
      warnings: [...parsed.warnings, ...report.warnings],
    };
  } catch (e) {
    console.warn("[Backup] impor gagal:", e);
    return {
      ok: false,
      kind: "error",
      error: `Gagal membaca file: ${errorMessage(e)}`,
    };
  }
}

// Re-export supaya pemanggil UI tidak perlu mengimpor dua modul.
export { BACKUP_FORMAT_VERSION };
export type { Preset };
