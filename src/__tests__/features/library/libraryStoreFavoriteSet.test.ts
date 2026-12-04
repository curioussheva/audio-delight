// FAV-1 — `favoriteIdSet: Set<string>` di store adalah cermin O(1)
// favorit DB seluruhnya (syncFavoritesFromDb + toggleFavorite;
// halaman tracks baru tidak mengecilkan Set).
// Sinkronisasi WAJIB di semua penulis isFavorite: setTracks,
// toggleFavorite, updateTrack, clearLibrary (+ defensif di
// markAsEnriched/markTracksEnriched). Bila Set drift dari tracks,
// isFavorite() (dipakai semua hati di daftar) berbohong.
//
// Harness mengikuti libraryStoreSetTracks.test.ts: resetModules per
// test supaya tiap test mendapat instance store segar.

import * as fs from "fs";
import * as path from "path";

const backing = new Map<string, string>();

jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (key: string) => backing.get(key) ?? null),
    setItem: jest.fn(async (key: string, value: string) => {
      backing.set(key, value);
    }),
    removeItem: jest.fn(async (key: string) => {
      backing.delete(key);
    }),
  },
}));

jest.mock("@/features/library/api/scanner", () => ({
  LibraryScanner: {},
}));

async function loadStore() {
  jest.resetModules();
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { useLibraryStore } = require("@/features/library/store/libraryStore");
  await useLibraryStore.persist.rehydrate();
  return useLibraryStore;
}

const track = (over: Record<string, unknown> = {}) => ({
  id: "1",
  uri: "content://media/1",
  filename: "lagu.mp3",
  title: "Judul",
  artist: "Artis",
  album: "Album",
  genre: "Pop",
  duration: 180,
  codec: "MP3",
  sampleRate: 44100,
  bitDepth: 16,
  folder: "Music",
  dateAdded: 1700000000000,
  playCount: 0,
  isFavorite: false,
  isEnriched: false,
  lastSeenAt: 1700000000000,
  ...over,
});

// Invarian halaman: Set == id isFavorite di tracks bila semua
// favorit ada di halaman (test DB-wide di bawah mengecualikannya).
function expectSetInSync(store: any) {
  const state = store.getState();
  const fromTracks = state.tracks
    .filter((t: any) => t.isFavorite)
    .map((t: any) => t.id)
    .sort();
  expect([...state.favoriteIdSet].sort()).toEqual(fromTracks);
}

describe("libraryStore.favoriteIdSet — FAV-1", () => {
  beforeEach(() => {
    backing.clear();
    jest.clearAllMocks();
  });

  it("setTracks membangun Set dari tracks; kosong saat tidak ada favorit", async () => {
    const store = await loadStore();
    store
      .getState()
      .setTracks([
        track({ id: "1", isFavorite: true }),
        track({ id: "2", isFavorite: false }),
        track({ id: "3", isFavorite: true }),
      ]);
    expect([...store.getState().favoriteIdSet].sort()).toEqual(["1", "3"]);
    expectSetInSync(store);
  });

  it("setTracks: favorit sama → instans Set dipakai ulang (subscriber tidak bangun)", async () => {
    const store = await loadStore();
    store
      .getState()
      .setTracks([
        track({ id: "1", isFavorite: true }),
        track({ id: "2", isFavorite: false }),
      ]);
    const prevSet = store.getState().favoriteIdSet;
    // Daftar BERUBAH (judul lagu non-favorit) tapi favoritnya sama.
    store
      .getState()
      .setTracks([
        track({ id: "1", isFavorite: true }),
        track({ id: "2", isFavorite: false, title: "Dua (baru)" }),
      ]);
    expect(store.getState().favoriteIdSet).toBe(prevSet);
    expectSetInSync(store);
  });

  it("toggleFavorite menambah/menghapus id dari Set", async () => {
    const store = await loadStore();
    store
      .getState()
      .setTracks([
        track({ id: "1", isFavorite: false }),
        track({ id: "2", isFavorite: true }),
      ]);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { LibraryScanner } = require("@/features/library/api/scanner");
    LibraryScanner.toggleFavorite = jest.fn((id: string) => id === "1");
    store.getState().toggleFavorite("1"); // false -> true
    expect(store.getState().favoriteIdSet.has("1")).toBe(true);
    expectSetInSync(store);
    LibraryScanner.toggleFavorite = jest.fn((id: string) => id !== "2");
    store.getState().toggleFavorite("2"); // true -> false
    expect(store.getState().favoriteIdSet.has("2")).toBe(false);
    expectSetInSync(store);
  });

  it("updateTrack: isFavorite disentuh → Set ikut; tidak disentuh → instans sama", async () => {
    const store = await loadStore();
    store
      .getState()
      .setTracks([
        track({ id: "1", isFavorite: false }),
        track({ id: "2", isFavorite: true }),
      ]);
    const prevSet = store.getState().favoriteIdSet;
    // Hanya lyricsSynced (pemanggil nyata saat ini) — Set tidak berubah.
    store.getState().updateTrack("1", { lyricsSynced: "[00:01] la" } as any);
    expect(store.getState().favoriteIdSet).toBe(prevSet);
    // isFavorite: true → masuk Set; false → keluar Set.
    store.getState().updateTrack("1", { isFavorite: true });
    expect(store.getState().favoriteIdSet.has("1")).toBe(true);
    expectSetInSync(store);
    store.getState().updateTrack("2", { isFavorite: false });
    expect(store.getState().favoriteIdSet.has("2")).toBe(false);
    expectSetInSync(store);
  });

  it("markAsEnriched tanpa isFavorite → Set tidak berubah; dengan isFavorite → ikut", async () => {
    const store = await loadStore();
    store
      .getState()
      .setTracks([track({ id: "1", isFavorite: false })]);
    const prevSet = store.getState().favoriteIdSet;
    store.getState().markAsEnriched("1", { title: "Judul Baru" });
    expect(store.getState().favoriteIdSet).toBe(prevSet);
    store.getState().markAsEnriched("1", { isFavorite: true } as any);
    expect(store.getState().favoriteIdSet.has("1")).toBe(true);
    expectSetInSync(store);
  });

  it("clearLibrary mengosongkan Set", async () => {
    const store = await loadStore();
    store
      .getState()
      .setTracks([
        track({ id: "1", isFavorite: true }),
        track({ id: "2", isFavorite: true }),
      ]);
    store.getState().clearLibrary();
    expect(store.getState().favoriteIdSet.size).toBe(0);
    expectSetInSync(store);
  });

  it("setTracks halaman baru tidak menghapus favorit di luar halaman", async () => {
    const store = await loadStore();
    // Cermin DB: favorit "ekor" di luar halaman termuat.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { LibraryScanner } = require("@/features/library/api/scanner");
    LibraryScanner.getFavoriteIds = jest.fn(() => new Set(["ekor", "1"]));
    LibraryScanner.getFavoriteSongs = jest.fn(async () => [
      track({ id: "ekor", isFavorite: true }),
      track({ id: "1", isFavorite: true }),
    ]);
    store.getState().syncFavoritesFromDb();
    expect([...store.getState().favoriteIdSet].sort()).toEqual(["1", "ekor"]);
    // Halaman pertama hanya memuat lagu 1 (favorit) + 2 (bukan).
    store
      .getState()
      .setTracks([
        track({ id: "1", isFavorite: true }),
        track({ id: "2", isFavorite: false }),
      ]);
    expect([...store.getState().favoriteIdSet].sort()).toEqual(["1", "ekor"]);
    // Lagu favorit DB ikut tersimpan untuk count/detail Lagu Disukai.
    await Promise.resolve();
    expect(store.getState().favoriteSongs.map((t: any) => t.id)).toEqual([
      "ekor",
      "1",
    ]);
  });

  it("toggleFavorite lagu di luar halaman membalik Set", async () => {
    const store = await loadStore();
    store.getState().setTracks([track({ id: "1", isFavorite: false })]);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { LibraryScanner } = require("@/features/library/api/scanner");
    LibraryScanner.toggleFavorite = jest.fn(() => true);
    LibraryScanner.getFavoriteIds = jest.fn(() => new Set(["ekor"]));
    LibraryScanner.getFavoriteSongs = jest.fn(async () => [
      track({ id: "ekor", isFavorite: true }),
    ]);
    store.getState().toggleFavorite("ekor");
    expect(store.getState().favoriteIdSet.has("ekor")).toBe(true);
  });

  it("favoriteIdSet TIDAK dipersist (Set bukan JSON)", async () => {
    const store = await loadStore();
    store.getState().setTracks([track({ id: "1", isFavorite: true })]);
    const raw = backing.get("@pristineaudio/library");
    expect(raw).toBeDefined();
    expect(raw).not.toContain("favoriteIdSet");
  });
});

describe("useFavorites — FAV-1 (pola sumber)", () => {
  it("isFavorite = Set.has O(1), bukan includes O(n); favoriteIds dari Set", () => {
    const src = fs.readFileSync(
      path.resolve(
        __dirname,
        "../../../features/favorites/hooks/useFavorites.ts",
      ),
      "utf8",
    );
    expect(src).toContain("favoriteIdSet.has(songId)");
    expect(src).toContain("[...state.favoriteIdSet]");
    expect(src).not.toContain("favoriteIds.includes(songId)");
    expect(src).not.toContain(
      "state.tracks.filter((t) => t.isFavorite).map((t) => t.id)",
    );
  });

  it("library.tsx membaca Set store langsung, bukan membangun dari array", () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, "../../../app/(drawer)/(tabs)/library.tsx"),
      "utf8",
    );
    expect(src).toContain(
      "useLibraryStore((s) => s.favoriteIdSet)",
    );
    expect(src).not.toContain("new Set(favoriteIds)");
  });
});
