/**
 * src/features/library/store/libraryStore.ts
 */

import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { ScanStoreState, ScanStoreActions, LibraryTab } from "../types/scan";
import { LibraryScanner } from "../api/scanner";
import { mergeTrackList } from "./trackListMerge";

// Definisi MediaTrack tetap sama seperti kode Anda...
export interface MediaTrack {
  id: string;
  uri: string;
  originalUri?: string;
  filename: string;
  title: string;
  artist: string;
  album: string;
  // SEL-2: identitas album (lihat Song) — dibawa store supaya AlbumGrid
  // bisa mengelompokkan kompilasi; diisi dbRowToSong dari kolom DB.
  albumId?: number;
  albumArtist?: string;
  compilation?: boolean;
  genre: string;
  duration: number;
  fileSize?: number;
  sampleRate: number;
  bitDepth: number;
  bitrate?: number;
  codec: string;
  folder: string;
  artwork?: string;
  trackNumber?: number;
  discNumber?: number;
  year?: number;
  label?: string;
  publisher?: string;
  dateAdded: number;
  playCount: number;
  isFavorite: boolean;
  isHiRes?: boolean;
  isEnriched: boolean;
  enrichedAt?: number;
  modificationTime?: number;
  lastSeenAt: number;
  channels?: number;
  last_enriched_at?: number;
  artist_bio?: string;
  artist_image_url?: string;
  // L1: lirik lokal (lihat Song).
  lyrics?: string;
  lyricsSynced?: string;
  // L2: penanda I3 (`edited_fields`) — store perlu membawanya supaya
  // guard lirik di enrichment backfill + lazy-load bisa membaca dari
  // track store (dbRowToSong sudah memetakannya dari DB).
  editedFields?: string[];
}

/**
 * FIX 1: Update LibraryState Interface
 * Tambahkan isAutoScanEnabled dan toggleAutoScanEnabled agar dikenali TS
 */
type LibraryState = ScanStoreState &
  ScanStoreActions & {
    tracks: MediaTrack[];
    // FAV-1: cermin O(1) id favorit — TURUNAN dari tracks.isFavorite,
    // bukan sumber kebenaran kedua. Dirawat di setTracks /
    // toggleFavorite / updateTrack (+ defensif di markAsEnriched /
    // markTracksEnriched bila metadata menyentuh isFavorite) /
    // clearLibrary. TIDAK dipersist (Set bukan JSON; tracks juga
    // tidak dipersist — dibangun ulang saat setTracks pertama sesudah
    // rehydrate).
    favoriteIdSet: Set<string>;
    // Lagu favorit SELURUH DB (getFavoriteSongs), bukan subset
    // halaman tracks termuat — sumber count/detail "Lagu Disukai".
    // Diisi syncFavoritesFromDb + toggleFavorite; tidak dipersist.
    favoriteSongs: MediaTrack[];
    favoritesSynced: boolean;
    activeTab: LibraryTab;
    selectedTracks: string[];
    searchQuery: string;

    // Properti Baru
    // `isAutoScanEnabled` = gerbang Auto Discovery (resume quickDiff,
    // autoScan, background task). Kunci persist DIPAKAI ULANG dengan
    // sengaja: bagi instalasi lama nilainya selalu berarti pilihan
    // soal pemindaian otomatis berkelanjutan, jadi tidak ada migrasi
    // dan tidak ada risiko nilai tersimpan hilang.
    // (Riwayat: scan-split 2026-11-18 sempat menambah
    // `isInitialScanEnabled` sebagai gerbang scan perdana; toggle itu
    // DIHAPUS 2026-11-18 — initial scan jalan secara default saat
    // fresh install, tanpa setting.)
    isAutoScanEnabled: boolean;
    hasCompletedInitialScan: boolean; // 👈 NEW: Flag untuk scan perdana

    // LIB-47: stempel full diff berkala (persist). `lastFullDiffAt`
    // = kapan terakhir library direkonsiliasi penuh
    // (`runMediaStoreDiff` sukses / initial scan selesai);
    // `lastFullDiffAppVersion` = versi app saat stempel itu dibuat.
    // quickDiff naik tingkat jadi full diff bila jadwal jatuh tempo
    // (belum pernah / > 7 hari / versi app berubah) — jaring pengaman
    // sampai `getGeneration` native ada. Keduanya null di instalasi
    // lama / fresh install → full diff pertama jatuh tempo sekali.
    lastFullDiffAt: number | null;
    lastFullDiffAppVersion: string | null;

    // `isAutoEnrichingEnabled` = gerbang Auto Enriching (start OTOMATIS
    // worker enrichment pasca scan — initial/resume/background task).
    // Default OFF (keputusan csheva 2026-11-20): enrichment TIDAK
    // jalan otomatis; user menyalakannya lewat Settings bila mau.
    // Instalasi lama dimigrasikan ke OFF (persist v1→v2). Aksi
    // eksplisit (modal manual, Rescan Library, menyalakan toggle ON)
    // TIDAK melewati gerbang ini — lihat autoEnrichingGuard.ts.
    isAutoEnrichingEnabled: boolean;

    // --- Actions ---
    setTracks: (tracks: MediaTrack[]) => void;
    setActiveTab: (tab: LibraryTab) => void;
    setSearchQuery: (query: string) => void;
    setSelectedTracks: (ids: string[]) => void;

    toggleAutoScanEnabled: () => void;
    toggleAutoEnrichingEnabled: () => void;
    setInitialScanCompleted: () => void; // 👈 NEW: Action untuk menandai scan perdana selesai
    // LIB-47: tandai full diff sukses (dipanggil runMediaStoreDiff
    // sesudah sukses + initial scan sesudah selesai).
    setFullDiffCompleted: (appVersion: string) => void;

    updateTrack: (trackId: string, updatedData: Partial<MediaTrack>) => void;
    toggleFavorite: (trackId: string) => void;
    // Baca ulang favorit (id + lagu) dari DB. Gagal query = cermin
    // lama dipertahankan (bukan dikosongkan).
    syncFavoritesFromDb: (force?: boolean) => void;

    clearLibrary: () => void;
    markAsEnriched: (trackId: string, metadata?: Partial<MediaTrack>) => void;
    // LIB-49/SCR-3: batch — satu set() untuk N lagu (lihat implementasi).
    markTracksEnriched: (
      updates: Array<{ trackId: string; metadata?: Partial<MediaTrack> }>,
    ) => void;
    getUnenrichedSongs: () => MediaTrack[];
  };

// Set favorit DB-wide sesudah halaman tracks baru dimuat: id di
// halaman mengikuti flag halaman (baru dibaca dari DB), id di luar
// halaman dipertahankan dari cermin DB sebelumnya — halaman 1000
// pertama tidak lagi menghapus favorit di luar halaman dari Set.
function favoriteSetAfterPageLoad(
  tracks: MediaTrack[],
  prev: Set<string>,
): Set<string> {
  const next = new Set(prev);
  for (const t of tracks) {
    if (t.isFavorite) next.add(t.id);
    else next.delete(t.id);
  }
  if (next.size === prev.size) {
    let same = true;
    for (const id of next)
      if (!prev.has(id)) {
        same = false;
        break;
      }
    if (same) return prev;
  }
  return next;
}

// Satu id masuk/keluar Set (updateTrack/markEnriched/toggle) tanpa
// membangun ulang dari halaman tracks.
function favoriteSetWith(
  prev: Set<string>,
  id: string,
  favorite: boolean,
): Set<string> {
  if (prev.has(id) === favorite) return prev;
  const next = new Set(prev);
  if (favorite) next.add(id);
  else next.delete(id);
  return next;
}

export const useLibraryStore = create<LibraryState>()(
  persist(
    (set, get) => ({
      // --- 1. PHYSICAL STATE ---
      tracks: [],
      favoriteIdSet: new Set(),
      favoriteSongs: [],
      favoritesSynced: false,
      activeTab: "song",
      selectedTracks: [],
      searchQuery: "",

      isAutoScanning: false,
      autoScanProgress: null,
      isManualScanning: false,
      manualScanProgress: null,
      isEnriching: false,
      enrichmentProgress: null,
      enrichmentQueueSize: 0,
      lastScanAt: null,
      lastEnrichmentAt: null,
      unenrichedCount: 0,
      pendingArtistImages: 0,

      // Default Value
      // `isAutoScanEnabled` = gerbang Auto Discovery (default OFF —
      // dipertahankan). Initial scan tidak punya toggle (jalan secara
      // default saat fresh install — spek butir 1).
      isAutoScanEnabled: false, // 👈 FIX: Default OFF
      hasCompletedInitialScan: false, // 👈 FIX: Default belum pernah scan
      // LIB-47: belum pernah full diff (null → jatuh tempo sekali).
      lastFullDiffAt: null,
      lastFullDiffAppVersion: null,
      // Auto Enriching default OFF (keputusan csheva 2026-11-20) —
      // enrichment hanya jalan bila user menyalakannya lewat Settings.
      isAutoEnrichingEnabled: false,

      // --- 2. CORE ACTIONS ---
      // Item 2 (spike completion scan): JANGAN ganti seluruh array
      // bila isinya sama — `mergeTrackList` melewatkan `set()` bila
      // `next` sama persis (id + urutan + semua field), dan memakai
      // kembali referensi objek lama untuk lagu yang tidak berubah bila
      // daftar benar-benar berubah. Tanpa ini, tiap scan selesai
      // (termasuk resume TANPA lagu baru/hilang, dan set ganda
      // refreshLibrary + reload) me-render ulang penuh LibraryScreen +
      // FlashList ~100 baris. Merge DI LUAR `set()` (baca `get()`
      // dulu) supaya saat tidak berubah `set()` tidak dipanggil sama
      // sekali: bukan hanya subscriber tidak diberitahu (vanilla
      // `Object.is`), tapi wrapper persist zustand juga tidak menulis
      // AsyncStorage — wrapper itu memanggil setItem SETIAP `set()`,
      // bahkan bila updater mengembalikan state yang sama. Daftar
      // akhir (isi + urutan) identik dengan `setTracks` mentah —
      // hanya identitas referensi yang dipertahankan.
      setTracks: (tracks) => {
        const merged = mergeTrackList(get().tracks, tracks);
        if (!merged.changed) return;
        set({
          tracks: merged.tracks,
          unenrichedCount: merged.tracks.filter((t) => !t.isEnriched)
            .length,
          // FAV-1: cermin Set DB-wide — halaman baru memperbarui id
          // di halaman, favorit di luar halaman tidak hilang.
          favoriteIdSet: favoriteSetAfterPageLoad(
            merged.tracks,
            get().favoriteIdSet,
          ),
        });
      },

      setActiveTab: (activeTab) => set({ activeTab }),
      setSearchQuery: (searchQuery) => set({ searchQuery }),
      setSelectedTracks: (selectedTracks) => set({ selectedTracks }),

      toggleAutoScanEnabled: () =>
        set((state) => ({
          isAutoScanEnabled: !state.isAutoScanEnabled,
        })),

      toggleAutoEnrichingEnabled: () =>
        set((state) => ({
          isAutoEnrichingEnabled: !state.isAutoEnrichingEnabled,
        })),

      setInitialScanCompleted: () => set({ hasCompletedInitialScan: true }), // 👈 NEW: Implementasi
      // LIB-47: stempel full diff sukses — satu set() untuk keduanya.
      setFullDiffCompleted: (appVersion: string) =>
        set({
          lastFullDiffAt: Date.now(),
          lastFullDiffAppVersion: appVersion,
        }),

      updateTrack: (trackId, updatedData) =>
        set((state) => {
          const newTracks = state.tracks.map((t) =>
            t.id === trackId ? { ...t, ...updatedData } : t,
          );
          return {
            tracks: newTracks,
            unenrichedCount: newTracks.filter((t) => !t.isEnriched).length,
            // FAV-1: hanya bila isFavorite disentuh — pemanggil saat ini
            // (lyricsSource) hanya menulis lyricsSynced, jadi Set
            // biasanya dipakai ulang (identitas sama → subscriber Set
            // tidak bangun).
            ...(updatedData.isFavorite !== undefined
              ? {
                  favoriteIdSet: favoriteSetWith(
                    state.favoriteIdSet,
                    trackId,
                    updatedData.isFavorite,
                  ),
                }
              : {}),
          };
        }),

      // U-P1-17: SATU-SATUNYA jalur toggle favorit di UI. Dulu hanya flip
      // flag di memori (tanpa tulis DB — hilang saat restart), sementara
      // hati tab Songs menulis tabel `favorites` terpisah. Sekarang tulis
      // ke kolom songs.isFavorite lewat LibraryScanner.toggleFavorite
      // (penulis tunggal) lalu cerminkan status barunya ke tracks, supaya
      // Song Detail, tab Songs, detail view, dan player membaca nilai yang
      // sama. Gagal tulis = tracks tidak berubah.
      toggleFavorite: (trackId) => {
        const next = LibraryScanner.toggleFavorite(trackId);
        const track = get().tracks.find((t) => t.id === trackId);
        // Lagu di luar halaman termuat (detail album/artis/genre/
        // folder/format) tetap harus membalik Set + daftar favorit
        // DB — dulu return dini membuat hati tidak berubah walau DB
        // sudah tertulis.
        if (track && track.isFavorite === next && get().favoritesSynced) {
          // DB tidak berubah (tulis gagal / status sama) — cermin
          // sudah benar, jangan sentuh apa pun.
          if (get().favoriteIdSet.has(trackId) === next) return;
        }
        set((state) => ({
          tracks: state.tracks.map((t) =>
            t.id === trackId ? { ...t, isFavorite: next } : t,
          ),
          favoriteIdSet: favoriteSetWith(state.favoriteIdSet, trackId, next),
        }));
        // Daftar favorit DB ikut segar (lagu bisa di luar halaman).
        get().syncFavoritesFromDb(true);
      },

      syncFavoritesFromDb: (force = false) => {
        // Sudah tersinkron dan tidak dipaksa: jangan query ulang
        // tiap mount/pagination (toggle + refresh memaksa).
        if (!force && get().favoritesSynced) return;
        try {
          if (typeof LibraryScanner.getFavoriteIds !== "function") return;
          const ids = LibraryScanner.getFavoriteIds();
          const prev = get().favoriteIdSet;
          const same =
            prev.size === ids.size && [...ids].every((id) => prev.has(id));
          // Lagu favorit dibaca async (query DB yang sama); Set id
          // diperbarui sinkron supaya hati langsung benar.
          if (!same || !get().favoritesSynced) {
            set({ favoriteIdSet: same ? prev : ids, favoritesSynced: true });
          }
          if (typeof LibraryScanner.getFavoriteSongs === "function") {
            void LibraryScanner.getFavoriteSongs()
              .then((songs) => {
                set({ favoriteSongs: songs as unknown as MediaTrack[] });
              })
              .catch(() => {
                // Daftar lama dipertahankan bila query gagal.
              });
          }
        } catch {
          // Cermin lama dipertahankan bila query gagal.
        }
      },

      startAutoScan: () =>
        set({
          isAutoScanning: true,
          autoScanProgress: { phase: "discover", current: 0, total: 0 },
        }),
      updateAutoScanProgress: (progress) => set({ autoScanProgress: progress }),
      finishAutoScan: () =>
        set({
          isAutoScanning: false,
          autoScanProgress: null,
          lastScanAt: Date.now(),
        }),

      startManualScan: () =>
        set({
          isManualScanning: true,
          manualScanProgress: { phase: "discover", current: 0, total: 0 },
        }),
      updateManualScanProgress: (progress) =>
        set({ manualScanProgress: progress }),
      finishManualScan: () =>
        set({
          isManualScanning: false,
          manualScanProgress: null,
          lastScanAt: Date.now(),
        }),

      startEnrichment: (level, total) =>
        set({
          isEnriching: true,
          enrichmentProgress: {
            level,
            current: 0,
            total,
            success: 0,
            failed: 0,
          },
        }),
      updateEnrichmentProgress: (progress) =>
        set({ enrichmentProgress: progress }),
      finishEnrichment: () =>
        set({
          isEnriching: false,
          enrichmentProgress: null,
          lastEnrichmentAt: Date.now(),
        }),

      setEnrichmentQueueSize: (size) => set({ enrichmentQueueSize: size }),
      setUnenrichedCount: (count) => set({ unenrichedCount: count }),
      setPendingArtistImages: (count) => set({ pendingArtistImages: count }),

      getUnenrichedSongs: () => get().tracks.filter((t) => !t.isEnriched),

      markAsEnriched: (trackId, metadata = {}) =>
        set((state) => {
          const updated = state.tracks.map((track) =>
            track.id === trackId
              ? {
                  ...track,
                  ...metadata,
                  isEnriched: true,
                  enrichedAt: Date.now(),
                }
              : track,
          );
          return {
            tracks: updated,
            unenrichedCount: updated.filter((t) => !t.isEnriched).length,
            // FAV-1 (defensif): metadata enrichment tidak pernah
            // membawa isFavorite — tapi bila suatu hari membawanya,
            // Set harus ikut; bila tidak, tetap pakai instans lama.
            ...(metadata.isFavorite !== undefined
              ? {
                  favoriteIdSet: favoriteSetWith(
                    state.favoriteIdSet,
                    trackId,
                    metadata.isFavorite,
                  ),
                }
              : {}),
          };
        }),

      // LIB-49/SCR-3: batch — satu set() untuk N lagu. markAsEnriched
      // per lagu mengganti identitas array `tracks` tiap item → layar
      // Library re-render penuh + 4 memo turunan O(n) dihitung ulang
      // per lagu (worker: tiap 1000 ms; batch manual: tanpa jeda —
      // 200 lagu = 200 set()). MetadataEnricher menampung update lalu
      // flush per 5 + di akhir/stop. Bar progres TIDAK membaca tracks
      // (updateEnrichmentProgress terpisah, tetap per item), jadi
      // batching tidak menunda progres.
      markTracksEnriched: (updates) =>
        set((state) => {
          const byId = new Map(
            updates.map((u) => [u.trackId, u.metadata ?? {}]),
          );
          let changed = false;
          const updated = state.tracks.map((track) => {
            const meta = byId.get(track.id);
            if (!meta) return track;
            changed = true;
            return {
              ...track,
              ...meta,
              isEnriched: true,
              enrichedAt: Date.now(),
            };
          });
          // Batch berisi lagu yang sudah tak ada di tracks (dihapus
          // selagi enrichment jalan) = tidak ada yang berubah — jangan
          // set() supaya subscriber tidak diberitahu sia-sia.
          if (!changed) return state;
          const favoriteUpdates = updates.filter(
            (u) => u.metadata?.isFavorite !== undefined,
          );
          let favoriteIdSet = state.favoriteIdSet;
          for (const u of favoriteUpdates) {
            favoriteIdSet = favoriteSetWith(
              favoriteIdSet,
              u.trackId,
              u.metadata!.isFavorite!,
            );
          }
          return {
            tracks: updated,
            unenrichedCount: updated.filter((t) => !t.isEnriched).length,
            // FAV-1 (defensif, sama seperti markAsEnriched).
            ...(favoriteUpdates.length > 0 ? { favoriteIdSet } : {}),
          };
        }),

      clearLibrary: () =>
        set({
          tracks: [],
          // FAV-1: Set + daftar favorit DB ikut dikosongkan.
          favoriteIdSet: new Set(),
          favoriteSongs: [],
          favoritesSynced: false,
          isAutoScanning: false,
          isManualScanning: false,
          isEnriching: false,
          enrichmentQueueSize: 0,
          unenrichedCount: 0,
          lastScanAt: null,
          // Catatan: jangan reset hasCompletedInitialScan saat clear library
          // kecuali kamu benar-benar ingin scan otomatis jalan lagi dari nol.
        }),

    }),
    {
      name: "@pristineaudio/library",
      storage: createJSONStorage(() => AsyncStorage),
      // J2-6: `tracks` TIDAK lagi dipersist. Dulu tiap set() (termasuk
      // markAsEnriched per lagu selesai enrich) menulis ulang SELURUH
      // library ke AsyncStorage — N lagu = N kali serialisasi + tulis
      // JSON seluruh library. SQLite sudah sumber kebenaran; rehidrasi
      // dari SQLite saat mount (useLibrary auto-load). Yang tetap
      // dipersist: flag/timestamp/gerbang scan + unenrichedCount.
      // Catatan perilaku: cold start kini menampilkan daftar kosong
      // sesaat sampai useLibrary selesai memuat dari SQLite (dulu daftar
      // langsung tampil dari rehydrate). Initial scan tetap aman:
      // gerbangnya hasCompletedInitialScan (persist), bukan tracks.length
      // semata — instalasi lama yang sudah pernah scan tidak mengulang
      // scan perdana hanya karena tracks belum termuat.
      version: 2,
      migrate: (persistedState: any, version: number) => {
        if (!persistedState || typeof persistedState !== "object") {
          return persistedState;
        }
        // Buang `tracks` dari state tersimpan instalasi lama — kalau
        // tidak, rehydrate pertama sesudah update masih memuat daftar
        // basi dari storage lama.
        const { tracks: _dropped, ...rest } = persistedState;
        // v1→v2 (2026-11-20, keputusan csheva): default Auto Enriching
        // berubah ON → OFF. Instalasi lama yang tersimpan di v1 ikut
        // dipindah ke OFF — enrichment mati kecuali user menyalakannya
        // lagi lewat Settings. Yang sudah OFF eksplisit tetap OFF.
        if (version < 2) {
          return { ...rest, isAutoEnrichingEnabled: false };
        }
        return rest;
      },
      partialize: (state) => ({
        // FAV-1: favoriteIdSet TIDAK dipersist (Set bukan JSON; tracks
        // juga tidak dipersist — dibangun ulang di setTracks pertama
        // sesudah rehydrate).
        lastScanAt: state.lastScanAt,
        lastEnrichmentAt: state.lastEnrichmentAt,
        unenrichedCount: state.unenrichedCount,
        isAutoScanEnabled: state.isAutoScanEnabled,
        // Auto Enriching dipersist supaya pilihan OFF user tidak hilang
        // saat restart (perilaku sama seperti toggle Auto Discovery).
        isAutoEnrichingEnabled: state.isAutoEnrichingEnabled,
        // Kunci `isInitialScanEnabled` (scan-split) TIDAK lagi
        // dipersist: field + toggle-nya dihapus 2026-11-18. Kunci yang
        // tertinggal di storage instalasi lama tidak dibaca lagi —
        // tidak berbahaya; hilang sendiri saat persist berikutnya
        // ditulis tanpa kunci itu.
        hasCompletedInitialScan: state.hasCompletedInitialScan, // 👈 NEW: Wajib ada agar disimpan di memori HP
        // LIB-47: stempel full diff berkala — tanpa ini jadwal reset
        // tiap restart dan full diff jalan di tiap resume pertama.
        lastFullDiffAt: state.lastFullDiffAt,
        lastFullDiffAppVersion: state.lastFullDiffAppVersion,
      }),
    },
  ),
);
