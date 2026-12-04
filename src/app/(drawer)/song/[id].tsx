// src/app/(drawer)/song/[id].tsx
import React, {
  memo,
  useMemo,
  useState,
  useEffect,
  useCallback,
  useRef,
} from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  TextInput,
  StyleProp,
  ViewStyle,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Image } from "expo-image";
import * as Haptics from "expo-haptics";
import * as DocumentPicker from "expo-document-picker";
import * as FileSystem from "expo-file-system/legacy";
import { ConfirmDialog } from "@/shared/components/ui/ConfirmDialog";
import { SectionCard } from "@/shared/components/ui/SectionCard";
import { PristineTextInput } from "@/shared/components/ui/PristineTextInput";
import { useToastStore } from "@/shared/store/toastStore";
import { FONT_FAMILY, BASE_RADIUS } from "@/shared/constants/themes/base";
import type { ThemeColors } from "@/shared/constants/themes/types";
import { safeGoBack } from "@/shared/utils/navigation";
import {
  ArrowLeft,
  Heart,
  Play,
  Music,
  AlertCircle,
  Database,
  Info,
  Disc,
  Folder,
  Edit3,
  Check,
  X,
  User,
} from "lucide-react-native";

import { useTheme } from "@/shared/context/ThemeContext";
import { pickReadable, accentOn, AA_NORMAL } from "@/shared/utils/contrast";
import { useLibraryStore } from "@/features/library/store/libraryStore";
import {
  isFailedArtworkUri,
  markArtworkUriFailed,
} from "@/features/library/utils/failedArtworkUris";
import { usePlayerStore } from "@/features/player/store/playerStore";
import { LibraryScanner } from "@/features/library/api/scanner";
import OnlineMetadataService from "@/features/library/services/OnlineMetadataService";
import { MetadataSyncModal } from "@/features/library/components/MetadataSyncModal";
import QualityBadge from "@/shared/components/ui/QualityBadge";
import { getSongFormat } from "@/features/library/services/songFileFilter";
import { Song, formatDuration, formatFileSize } from "@/shared/types/audio";
import {
  missingMetadataFields,
  isFieldMissing,
  fillEmptyFields,
  FILLABLE_FIELD_LABELS,
  type FillableField,
} from "@/features/library/utils/metadataCompleteness";
// L2: menu Lirik — logika murni status/parse/penanda manual + baris
// lirik dari DB untuk pratinjau & player store.
import {
  getLyricsKind,
  lyricsLineCount,
  parsePastedLyrics,
  lyricsToDisplayText,
  mergeEditedFields,
} from "@/features/library/utils/lyricsEdit";
import { songLyricsToLines } from "@/features/library/services/lyricsSource";

// ─── Types ────────────────────────────────────────────────────────────────────

interface AppliedMeta {
  title?: string;
  artist?: string;
  album?: string;
  year?: string;
  label?: string;
  releaseId?: string;
}

interface EditFormData {
  title: string;
  artist: string;
  album: string;
  genre: string;
  year: string;
  trackNumber: string;
  discNumber: string;
  composer: string;
  publisher: string;
  label: string;
}

// ─── Sub-Components ───────────────────────────────────────────────────────────

interface DetailRowProps {
  label: string;
  value: string | undefined;
  colors: ThemeColors;
}

// AUD2-5: memo — baris detail hanya me-render ulang bila label/nilai/
// warna berubah, bukan tiap render layar (mis. saat overlay lirik sibuk).
const DetailRow = memo(({ label, value, colors }: DetailRowProps) => (
  <View style={[styles.detailRow, { borderBottomColor: colors.border.light }]}>
    <Text style={[styles.detailLabel, { color: colors.text.secondary }]}>
      {label}
    </Text>
    <Text
      style={[styles.detailValue, { color: colors.text.primary }]}
      numberOfLines={1}
      ellipsizeMode="tail"
    >
      {value ?? "-"}
    </Text>
  </View>
));

interface EditFieldProps {
  label: string;
  value: string;
  // AUD2-5: field + handler bersama (bukan onChangeText inline) —
  // closure inline di pemanggil berganti identitas tiap render dan
  // membatalkan memo; dengan `field` + `onFieldChange` yang stabil,
  // hanya field yang nilainya berubah yang me-render ulang.
  field: keyof EditFormData;
  onFieldChange: (field: keyof EditFormData, text: string) => void;
  keyboardType?: "default" | "numeric";
  style?: StyleProp<ViewStyle>;
  // U-P2-05: placeholder wajib diisi pemanggil — dulu placeholderTextColor
  // disetel tapi tidak pernah ada placeholder, jadi field kosong tidak
  // memberi petunjuk format yang diharapkan.
  placeholder: string;
}

// FASE 3 additional: form edit memakai PristineTextInput (Fase 2) — label
// + input + fokus/error dari token yang sama dengan form lain. Warna label
// mengikuti builder (text.secondary); tinggi 48 + radius md sama seperti
// sebelumnya, latar container secondary (dulu tertiary) + border medium.
const EditField = memo(
  ({
    label,
    value,
    field,
    onFieldChange,
    keyboardType = "default",
    style,
    placeholder,
  }: EditFieldProps) => (
    <PristineTextInput
      label={label}
      value={value}
      onChangeText={(text) => onFieldChange(field, text)}
      keyboardType={keyboardType}
      placeholder={placeholder}
      style={[styles.editFieldContainer, style]}
    />
  ),
);

interface EditFormProps {
  editForm: EditFormData;
  colors: ThemeColors;
  accentOnElevated: string;
  panelStyle: StyleProp<ViewStyle>;
  onFieldChange: (field: keyof EditFormData, text: string) => void;
  onCancel: () => void;
  onSave: () => void;
}

// AUD2-5: dulu render-fn inline `renderEditForm()` di dalam komponen —
// tiap render induk membuat ulang seluruh subtree form (React tidak
// bisa memo). Sekarang komponen level-modul + memo: form hanya
// me-render ulang bila editForm / callback-nya berubah, bukan saat
// layar me-render ulang karena alasan lain (lirik, overlay, dsb.).
const EditForm = memo(
  ({
    editForm,
    colors,
    accentOnElevated,
    panelStyle,
    onFieldChange,
    onCancel,
    onSave,
  }: EditFormProps) => (
    <SectionCard style={panelStyle}>
      <View style={styles.sectionHeader}>
        <Edit3 size={16} color={accentOnElevated} />
        <Text style={[styles.sectionTitle, { color: accentOnElevated }]}>
          EDIT METADATA
        </Text>
        <View style={{ flex: 1 }} />
        <TouchableOpacity
          onPress={onCancel}
          style={styles.iconBtnSmall}
          accessibilityRole="button"
          accessibilityLabel="Batalkan edit"
        >
          <X size={20} color={colors.text.tertiary} />
        </TouchableOpacity>
        <TouchableOpacity
          onPress={onSave}
          style={styles.iconBtnSmall}
          accessibilityRole="button"
          accessibilityLabel="Simpan metadata"
        >
          <Check size={20} color={colors.status.success} />
        </TouchableOpacity>
      </View>

      <EditField
        label="Judul"
        value={editForm.title}
        field="title"
        onFieldChange={onFieldChange}
        placeholder="Judul lagu"
      />
      <EditField
        label="Artis"
        value={editForm.artist}
        field="artist"
        onFieldChange={onFieldChange}
        placeholder="Nama artis"
      />
      <EditField
        label="Album"
        value={editForm.album}
        field="album"
        onFieldChange={onFieldChange}
        placeholder="Nama album"
      />
      <EditField
        label="Genre"
        value={editForm.genre}
        field="genre"
        onFieldChange={onFieldChange}
        placeholder="Genre"
      />
      <View style={styles.rowFields}>
        <EditField
          label="Tahun"
          value={editForm.year}
          field="year"
          onFieldChange={onFieldChange}
          keyboardType="numeric"
          style={{ flex: 1, marginRight: 8 }}
          placeholder="2024"
        />
        <EditField
          label="Track No."
          value={editForm.trackNumber}
          field="trackNumber"
          onFieldChange={onFieldChange}
          keyboardType="numeric"
          style={{ flex: 1 }}
          placeholder="1"
        />
      </View>
      {/* U-P2-05: discNumber ada di EditFormData dan ikut tersimpan, tapi
          tidak pernah bisa diubah dari UI — tambahkan field-nya. */}
      <EditField
        label="Disc No."
        value={editForm.discNumber}
        field="discNumber"
        onFieldChange={onFieldChange}
        keyboardType="numeric"
        placeholder="1"
      />
      <EditField
        label="Label"
        value={editForm.label}
        field="label"
        onFieldChange={onFieldChange}
        placeholder="Label rekaman"
      />
      <EditField
        label="Publisher"
        value={editForm.publisher}
        field="publisher"
        onFieldChange={onFieldChange}
        placeholder="Publisher"
      />
      <EditField
        label="Komposer"
        value={editForm.composer}
        field="composer"
        onFieldChange={onFieldChange}
        placeholder="Nama komposer"
      />
    </SectionCard>
  ),
);

// ─── Main Screen ──────────────────────────────────────────────────────────────

// N30: parse angka ketat untuk form edit — dulu `parseInt(editForm.year)
// || song.year` tanpa radix/validasi: "2024abc" diam-diam jadi 2024,
// "0" kembali ke nilai lama, dan field yang sengaja dikosongkan user
// tidak bisa dikosongkan (""/NaN/0 falsy). Sekarang: kosong = bersihkan
// field (null), angka bulat valid = dipakai apa adanya (termasuk 0),
// sisanya = tidak valid.
const parseOptionalInt = (
  raw: string,
): { ok: true; value: number | null } | { ok: false } => {
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (/^\d+$/.test(trimmed)) return { ok: true, value: parseInt(trimmed, 10) };
  return { ok: false };
};

// FASE 3 additional: geometri kartu seksi dipertahankan (margin luar 20/16)
// — SectionCard sendiri yang memberi permukaan elevated + radius md +
// bayangan md dari token (dulu kartu lokal: permukaan secondary, radius 28,
// padding 20).
const sectionCardStyle = { marginHorizontal: 16, marginBottom: 16 };

export default function SongDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();
  const { colors } = theme;

  // Teks/ikon di atas tombol primary[500] — dipilih dari luminansi primary
  // (putih 2,24:1 di Noir, hitam 9,37:1), bukan hardcoded "#FFF".
  const onPrimary =
    pickReadable(["#FFFFFF", "#000000"], colors.primary[500], AA_NORMAL) ??
    "#FFFFFF";

  // FASE 3 additional: judul seksi (teks + ikon) di atas kartu SectionCard
  // (elevated) — primary[500] mentah hanya 3,78 di Ember (diukur dulu),
  // jadi pakai accentOn: amber dipertahankan di mana lolos, jatuh ke
  // accent.orange (6,68 di Ember) bila tidak.
  const accentOnElevated = accentOn(
    [colors.primary[500], colors.accent.orange],
    colors.background.secondary,
    [colors.text.primary, colors.text.secondary],
  );

  // Penpot Song Detail: panel background.secondary radius lg + border
  // light (board Metadata/Lirik), menggantikan permukaan elevated
  // bawaan SectionCard lewat style override.
  const panelStyle = {
    ...sectionCardStyle,
    backgroundColor: colors.background.secondary,
    borderRadius: BASE_RADIUS.lg,
    borderColor: colors.border.light,
  };

  // U-P2-50: tombol "Kembali" harus selalu punya tujuan — masuk via
  // deep link tidak ada history untuk router.back(), jadi fallback ke
  // Library. Pola yang sama dengan search.tsx. (Pesan "id tidak ada"
  // vs "id tidak diberikan" sudah dibedakan sejak U-P1-21.)
  // Sejak 2026-11-12 lewat safeGoBack: canGoBack + fallback + debounce
  // 400ms supaya double-tap tidak mengirim GO_BACK kedua ke layar root.
  const handleBack = useCallback(() => {
    safeGoBack(router);
  }, [router]);

  // Per-node render (2026-11-22): dulu `tracks` SELURUH array dilanggan —
  // update track mana pun (toggle favorit lagu lain, enrichment,
  // refresh) mengganti identitas array dan me-render ulang layar detail
  // ini walau lagu yang dibuka tidak berubah. Sekarang selector
  // mengembalikan SATU objek track-nya saja; updateTrack/toggleFavorite
  // mempertahankan referensi track lain (map: hanya track yang diubah
  // yang jadi objek baru), jadi layar ini hanya bangun bila track ini
  // sendiri berubah. Antrean untuk playSong dibaca via getState() saat
  // tombol ditekan, bukan lewat langganan.
  const song: Song | undefined = useLibraryStore((state) =>
    state.tracks?.find((t) => t.id.toString() === id),
  );
  const setTracks = useLibraryStore((state) => state.setTracks);
  // U-P1-21: sinyal "library belum termuat" — tracks ter-persist di
  // AsyncStorage, tapi sebelum rehydrate / sebelum scan perdana selesai,
  // tracks kosong BUKAN berarti lagunya tidak ada. hasCompletedInitialScan
  // false = scan perdana belum pernah selesai; isAuto/ManualScanning =
  // library masih dipindai saat ini.
  const hasCompletedInitialScan = useLibraryStore(
    (state) => state.hasCompletedInitialScan,
  );
  const isAutoScanning = useLibraryStore((state) => state.isAutoScanning);
  const isManualScanning = useLibraryStore(
    (state) => state.isManualScanning,
  );
  const updateTrackInStore = useLibraryStore((state) => state.updateTrack);
  const toggleFavoriteStore = useLibraryStore((state) => state.toggleFavorite);
  const playSong = usePlayerStore((state) => state.playSong);
  // L2: bila lagu yang diedit liriknya sedang diputar, player store ikut
  // di-update supaya FullLyricsView langsung menampilkan lirik baru.
  // Per-node: hanya id lagu yang diputar yang dilanggan (bukan objek
  // currentSong utuh — ganti metadata lagu yang diputar tidak perlu
  // membangunkan layar ini).
  const currentSongId = usePlayerStore((state) => state.currentSong?.id);
  const setPlayerLyrics = usePlayerStore((state) => state.setLyrics);
  // FASE 3 additional: umpan balik gagal/validasi lewat toast error
  // (Fase 2) — menggantikan Alert.alert di layar ini.
  const showToast = useToastStore((s) => s.showToast);

  const [syncModalVisible, setSyncModalVisible] = useState(false);
  // URI gambar yang gagal di layar ini (negative cache bersama di
  // failedArtworkUris menahan percobaan ulang antar-layar).
  const [failedImageUri, setFailedImageUri] = useState<string | null>(null);
  // L2: menu Lirik — editor tempel + dialog hapus.
  const [lyricsEditorVisible, setLyricsEditorVisible] = useState(false);
  const [lyricsDraft, setLyricsDraft] = useState("");
  const [isLyricsBusy, setIsLyricsBusy] = useState(false);
  const [deleteLyricsVisible, setDeleteLyricsVisible] = useState(false);
  const [isUpdating, setIsUpdating] = useState(false);
  const [isEditMode, setIsEditMode] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  // U-P1-21: retry memuat ulang library dari SQLite saat lagu tidak
  // ketemu / store belum termuat.
  const [isRetrying, setIsRetrying] = useState(false);

  // AUD2-3: dipakai efek fallback getSongById juga — harus di badan
  // komponen (hooks tidak boleh di cabang render), bukan di cabang
  // `if (!song)` seperti dulu.
  const isLoadingLibrary =
    isRetrying ||
    !hasCompletedInitialScan ||
    isAutoScanning ||
    isManualScanning;

  // U1: field mana yang masih kosong — penanda "data belum lengkap",
  // badge tombol sync, dan pratinjau modal. Placeholder "Unknown
  // Artist/Album" dihitung kosong (lihat metadataCompleteness.ts).
  const missingFields: FillableField[] = useMemo(
    () => (song ? missingMetadataFields(song) : []),
    [song],
  );
  const missingCount = missingFields.length;
  const missingLabels = missingFields
    .map((f) => FILLABLE_FIELD_LABELS[f])
    .join(", ");

  // L2: status lirik dari DB — synced (.lrc) menang atas polos, sama
  // seperti player (songLyricsToLines). Dipakai seksi LIRIK.
  const lyricsKind = useMemo(
    () => (song ? getLyricsKind(song) : "none"),
    [song],
  );
  const lyricLines = useMemo(
    () => (song ? songLyricsToLines(song) : []),
    [song],
  );
  const lyricsCount = useMemo(
    () => (song ? lyricsLineCount(song) : 0),
    [song],
  );
  const lyricsStatusText =
    lyricsKind === "synced"
      ? `Lirik tersinkron (.lrc) · ${lyricsCount} baris`
      : lyricsKind === "plain"
        ? `Lirik polos · ${lyricsCount} baris`
        : "Belum ada lirik";
  const lyricPreview = lyricLines.slice(0, 3).map((l) => l.text);

  const [editForm, setEditForm] = useState<EditFormData>({
    title: "",
    artist: "",
    album: "",
    genre: "",
    year: "",
    trackNumber: "",
    discNumber: "",
    composer: "",
    publisher: "",
    label: "",
  });

  // N8: id lagu yang terakhir dipakai mengisi form edit. Tanpa ini,
  // setiap update store (toggle favorit, enrichment markAsEnriched,
  // refresh) membuat objek `song` baru dan efek di bawah me-reset
  // ketikan user yang belum disimpan.
  const editFormSongIdRef = useRef<string | undefined>(undefined);
  // AUD2-4: token pembatal enrichment — tombol Batal di overlay
  // meng-abort controller ini; timeout 10 detik meng-abort controller
  // yang sama (lihat handleApplyMetadata).
  const enrichAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!song) return;
    // N8: isi ulang form hanya bila lagu berganti ATAU saat tidak sedang
    // mengedit. Selagi mengedit lagu yang sama, update store apa pun
    // tidak boleh menyentuh ketikan user; keluar mode edit (simpan /
    // batal) mengisi ulang dari data lagu terkini.
    if (isEditMode && song.id === editFormSongIdRef.current) return;
    editFormSongIdRef.current = song.id;
    setEditForm({
      title: song.title || "",
      artist: song.artist || "",
      album: song.album || "",
      genre: song.genre || "",
      year: song.year?.toString() || "",
      trackNumber: song.trackNumber?.toString() || "",
      discNumber: song.discNumber?.toString() || "",
      composer: song.composer || "",
      publisher: song.publisher || "",
      label: song.label || "",
    });
  }, [song, isEditMode]);

  const handlePlay = async () => {
    if (!song) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    // U-P2-05: jangan navigasi ke Player bila playSong gagal — user
    // dilempar ke layar Player padahal lagu tidak jalan. playSong
    // mengembalikan false + mengisi playError saat native menolak.
    const ok = await playSong(song, useLibraryStore.getState().tracks);
    if (!ok) {
      showToast("Lagu ini tidak bisa diputar. Coba lagu lain.", "error");
      return;
    }
    router.push("/player");
  };

  const handleToggleFavorite = () => {
    if (!song) return;
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    toggleFavoriteStore(song.id);
  };

  // U-P1-21: retry jujur — baca ulang library dari SQLite ke store. Kalau
  // lagu memang ada, `song` terisi dan layar detail muncul sendiri; kalau
  // tetap tidak ada, layar "tidak ditemukan" tetap tampil (bukan loading).
  const handleRetryLoad = async () => {
    setIsRetrying(true);
    try {
      // LIB-50: limit eksplisit — jangan potong store ke halaman 1
      // (retry ini juga me-reload store; halaman termuat harus
      // dipertahankan, termasuk append fallback AUD2-3).
      const loadedCount = useLibraryStore.getState().tracks.length;
      const fresh = await LibraryScanner.getLibrarySongs({
        limit: Math.max(1000, loadedCount),
      });
      if (fresh) setTracks(fresh as any);
    } catch (e) {
      console.warn("[SongDetail] Retry load failed:", e);
    } finally {
      setIsRetrying(false);
    }
  };

  // AUD2-3: lagu di luar 1000 pertama (getLibrarySongs default limit
  // 1000) tampil "Lagu tidak ditemukan" PERMANEN walau ada di DB.
  // Sesudah scan selesai dan lagu tetap tidak ketemu di `tracks`, coba
  // SELECT langsung ke DB sekali per id, lalu APPEND ke store (bukan
  // ganti) supaya jalur downstream ikut melihatnya: handlePlay (antrean),
  // updateTrack (edit), toggleFavorite (hati). `setTracks` memakai
  // mergeTrackList — track lain mempertahankan referensi; reload penuh
  // berikutnya membuang append ini lagi (self-healing: effect jalan
  // ulang saat layar dibuka lagi).
  const fallbackTriedRef = useRef<string | null>(null);
  useEffect(() => {
    if (song || isLoadingLibrary || !id || fallbackTriedRef.current === id)
      return;
    fallbackTriedRef.current = id;
    const found = LibraryScanner.getSongById(id);
    if (found) {
      const current = useLibraryStore.getState().tracks ?? [];
      if (!current.some((t) => t.id.toString() === id)) {
        setTracks([...current, found] as any);
      }
    }
  }, [song, isLoadingLibrary, id, setTracks]);

  // onClose modal stabil (useCallback) — tanpa ini memo
  // MetadataSyncModal batal tiap render layar (onClose baru).
  const handleCloseSyncModal = useCallback(() => setSyncModalVisible(false), []);

  const handleApplyMetadata = useCallback(
    async (newMeta: AppliedMeta) => {
      if (!song) return;
      // AUD2-1: guard in-flight — tanpa ini double-tap hasil di modal
      // (modal tidak menutup sendiri saat pilih) menjalankan dua
      // handleApplyMetadata bersamaan → dua updateMetadata + dua toast.
      // `isUpdating` masuk deps supaya guard membaca nilai terbaru,
      // bukan closure basi. Pola yang sama dengan `isSaving` di
      // handleSaveEdit dan `isLyricsBusy` di applyLyricsChange.
      if (isUpdating) return;
      setIsUpdating(true);

      // AUD2-4: enrichment bisa dibatalkan + batas 10 detik. Sinyal
      // timeout (AbortSignal.timeout) dan tombol Batal sama-sama
      // meng-abort controller ini; sinyalnya diteruskan ke service
      // supaya fetch jaringan benar berhenti — bukan cuma race di UI
      // (fetch yang jalan terus tetap menulis cache/DB di belakang).
      // Fallback setTimeout bila runtime belum menyediakan
      // AbortSignal.timeout. Catatan: delay rate-limit ~1 detik di
      // dalam service tidak abortable — abort yang mendarat di situ
      // menunggu delay habis, lalu fetch menolak langsung.
      const controller = new AbortController();
      enrichAbortRef.current = controller;
      if (typeof AbortSignal.timeout === "function") {
        AbortSignal.timeout(10_000).addEventListener(
          "abort",
          () => controller.abort(),
          { once: true },
        );
      } else {
        setTimeout(() => controller.abort(), 10_000);
      }

      try {
        const artistName = newMeta.artist?.trim() || song.artist;
        const enrichment =
          await OnlineMetadataService.getArtistEnrichment(
            artistName,
            controller.signal,
          );

        // U1: MusicBrainz = "sapu bersih" — isi YANG KOSONG saja. Online
        // hanya mengisi field lokal yang kosong (placeholder "Unknown
        // Artist/Album" dihitung kosong); field lokal yang sudah terisi
        // tidak pernah ada di payload, jadi tidak tertimpa. Cover diisi
        // hanya bila artwork lokal kosong; foto/bio artis juga begitu.
        // Tahun non-numerik dari online diabaikan (lihat fillEmptyFields).
        const filled = fillEmptyFields(song, {
          title: newMeta.title,
          artist: newMeta.artist,
          album: newMeta.album,
          year: newMeta.year,
          label: newMeta.label,
          artwork: newMeta.releaseId
            ? OnlineMetadataService.getCoverArtUrl(newMeta.releaseId)
            : undefined,
          artistImageUrl: enrichment.imageUrl,
          artistBio: enrichment.bio,
        });

        // AUD2-2: `isEnriched` HANYA bila enrichment benar terisi.
        // Dulu ditulis tanpa syarat — termasuk saat enrichment kosong
        // ("Unknown Artist" mengembalikan {imageUrl: null, bio: null}),
        // sehingga worker lokal yang hanya menarget `isEnriched=0`
        // tidak pernah menyentuh lagu ini lagi. Metadata dari modal
        // (newMeta) tetap tersimpan apa pun hasilnya; yang digate
        // hanya penanda enrichment-nya.
        const hasEnrichment = Boolean(
          enrichment.bio || enrichment.imageUrl,
        );
        const updatedData: Partial<Song> = {
          ...filled,
          ...(hasEnrichment
            ? {
                isEnriched: true,
                lastEnrichedAt: enrichment.lastUpdated || Date.now(),
              }
            : {}),
        };

        await LibraryScanner.updateMetadata(song.id, updatedData, {
          // I3 (G2): tandai field yang diterapkan dari MusicBrainz —
          // rescan tidak boleh menimpanya. updateMetadata hanya menandai
          // field yang ada di payload, dan payload U1 hanya berisi field
          // yang benar-benar diisi — jadi yang ditandai = yang diisi.
          markEdited: true,
        });
        updateTrackInStore(song.id, updatedData);

        setSyncModalVisible(false);
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        // FASE 4: lengkapi dari MusicBrainz kini ber-toast sukses (dulu
        // hanya haptic + modal tertutup).
        showToast("Metadata dilengkapi dari MusicBrainz.", "success");
      } catch (error) {
        // AUD2-4: abort (tombol Batal / timeout 10 detik) bukan error —
        // modal tetap terbuka supaya user bisa coba lagi atau menutup.
        // Cek lewat ref (controller dideklarasi di dalam try, tidak
        // terlihat di catch; ref dinol-kan di finally, sesudah catch).
        if (enrichAbortRef.current?.signal.aborted) {
          showToast("Pelengkapan metadata dibatalkan.", "info");
          return;
        }
        console.error("[SongDetail] Failed to apply metadata:", error);
        showToast("Terjadi kesalahan saat menyimpan metadata.", "error");
      } finally {
        enrichAbortRef.current = null;
        setIsUpdating(false);
      }
    },
    // `song` useMemo + aksi store stabil: identitas hanya berubah
    // bila lagu yang dibuka berganti / track-nya di-update.
    // `isUpdating` ikut deps — guard AUD2-1 di atas harus membaca
    // nilai terbaru (tanpa ini closure basi selalu melihat false).
    [song, updateTrackInStore, showToast, isUpdating],
  );

  // AUD2-4: tombol Batal di overlay enrichment — meng-abort controller
  // di enrichAbortRef; handleApplyMetadata menangkapnya sebagai batal
  // (bukan error) dan membuka kunci isUpdating.
  const handleCancelEnrichment = useCallback(() => {
    enrichAbortRef.current?.abort();
  }, []);

  // AUD2-5: useCallback — identitas stabil supaya memo EditForm tidak
  // batal tiap render layar. Deps = semua yang dibaca (editForm berubah
  // tiap ketikan → form memang harus me-render ulang saat itu).
  const handleSaveEdit = useCallback(async () => {
    if (!song) return;
    // U-P2-05: guard double-tap — tanpa ini dua ketukan Check mengirim
    // dua updateMetadata bersamaan.
    if (isSaving) return;
    setIsSaving(true);

    try {
      // N30: angka diparse ketat dulu — nilai tak valid ("2024abc")
      // membatalkan simpan dengan toast (dulu diam-diam jadi 2024),
      // dan field yang dikosongkan benar-benar dibersihkan (dulu
      // `|| song.year` mengembalikannya ke nilai lama).
      const year = parseOptionalInt(editForm.year);
      const trackNumber = parseOptionalInt(editForm.trackNumber);
      const discNumber = parseOptionalInt(editForm.discNumber);
      if (!year.ok || !trackNumber.ok || !discNumber.ok) {
        const bad = [
          !year.ok ? "Tahun" : null,
          !trackNumber.ok ? "Nomor trek" : null,
          !discNumber.ok ? "Nomor disc" : null,
        ]
          .filter(Boolean)
          .join(", ");
        showToast(`${bad} harus berupa angka. Periksa lagi.`, "error");
        return;
      }

      // Dua bentuk payload: DB memakai null untuk field yang dibersihkan
      // (updateMetadata menulis NULL — dbRowToSong memetakannya kembali
      // ke undefined saat dibaca); store memakai undefined untuk field
      // yang sama (spread { ...track, year: undefined } menimpa ke
      // undefined, konsisten dengan isi DB sesudah reload).
      const numericDb = {
        year: year.value,
        trackNumber: trackNumber.value,
        discNumber: discNumber.value,
      };
      const numericStore = {
        year: year.value ?? undefined,
        trackNumber: trackNumber.value ?? undefined,
        discNumber: discNumber.value ?? undefined,
      };

      const updatedData: Partial<Song> = {
        title: editForm.title.trim() || song.title,
        artist: editForm.artist.trim() || song.artist,
        album: editForm.album.trim() || song.album,
        genre: editForm.genre.trim() || song.genre,
        ...numericStore,
        composer: (editForm.composer as any) || (song as any).composer,
        publisher: editForm.publisher.trim() || song.publisher,
        label: editForm.label.trim() || song.label,
      };

      await LibraryScanner.updateMetadata(
        song.id,
        // Cast: Partial<Song> tidak bisa mengekspresikan null, tapi
        // updateMetadata memang menulis null sebagai SQL NULL (hanya
        // undefined yang dilewat).
        { ...updatedData, ...numericDb } as Partial<Song>,
        {
          // I3 (G2): tandai field yang diedit manual — rescan tidak boleh
          // menimpanya.
          markEdited: true,
        },
      );
      updateTrackInStore(song.id, updatedData);

      setIsEditMode(false);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      // FASE 4: simpan edit metadata kini ber-toast sukses (dulu hanya
      // haptic + keluar mode edit).
      showToast("Metadata disimpan.", "success");
    } catch {
      showToast("Terjadi kesalahan saat menyimpan metadata.", "error");
    } finally {
      setIsSaving(false);
    }
  }, [song, editForm, isSaving, updateTrackInStore, showToast]);

  // AUD2-5: useCallback (deps [song]) + handler field stabil (deps [],
  // setState fungsional) — keduanya props EditForm yang di-memo.
  const handleCancelEdit = useCallback(() => {
    if (song) {
      setEditForm({
        title: song.title || "",
        artist: song.artist || "",
        album: song.album || "",
        genre: song.genre || "",
        year: song.year?.toString() || "",
        trackNumber: song.trackNumber?.toString() || "",
        discNumber: song.discNumber?.toString() || "",
        composer: (song as any).composer || "",
        publisher: song.publisher || "",
        label: song.label || "",
      });
    }
    setIsEditMode(false);
  }, [song]);

  const handleEditFieldChange = useCallback(
    (field: keyof EditFormData, text: string) => {
      setEditForm((prev) => ({ ...prev, [field]: text }));
    },
    [],
  );

  // ─── L2: menu Lirik (manual, lokal saja) ─────────────────────────────
  //
  // Satu jalur simpan untuk ketiga aksi (tempel / impor / hapus): tulis
  // ke DB via updateMetadata + markEdited (pola I3 — lirik yang diatur
  // manual tidak dihidupkan lagi enrichment/lazy-load), update store,
  // dan update player store bila lagu ini sedang diputar supaya
  // FullLyricsView langsung menampilkan lirik baru. `payload` selalu
  // memuat KEDUA field supaya yang tidak dipakai ikut dibersihkan
  // (tempel polos menghapus synced lama, dan sebaliknya).

  const applyLyricsChange = async (
    payload: { lyrics: string; lyricsSynced: string },
    lines: { time: number; text: string }[],
  ): Promise<boolean> => {
    if (!song || isLyricsBusy) return false;
    setIsLyricsBusy(true);
    try {
      await LibraryScanner.updateMetadata(song.id, payload, {
        markEdited: true,
      });
      updateTrackInStore(song.id, {
        ...payload,
        editedFields: mergeEditedFields(
          song.editedFields,
          "lyrics",
          "lyricsSynced",
        ),
      });
      if (currentSongId === song.id) setPlayerLyrics(lines);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      return true;
    } catch (error) {
      console.error("[SongDetail] Failed to save lyrics:", error);
      showToast("Terjadi kesalahan saat menyimpan lirik.", "error");
      return false;
    } finally {
      setIsLyricsBusy(false);
    }
  };

  const handleOpenLyricsEditor = () => {
    if (!song) return;
    setLyricsDraft(lyricsToDisplayText(song));
    setLyricsEditorVisible(true);
  };

  const handleSaveLyricsDraft = async () => {
    const parsed = parsePastedLyrics(lyricsDraft);
    if (!parsed) {
      showToast("Tulis atau tempel lirik dulu.", "error");
      return;
    }
    const ok = await applyLyricsChange(
      { lyrics: parsed.lyrics, lyricsSynced: parsed.lyricsSynced },
      parsed.lines,
    );
    if (ok) {
      setLyricsEditorVisible(false);
      // FASE 4: simpan lirik kini ber-toast sukses (dulu hanya haptic).
      showToast("Lirik disimpan.", "success");
    }
  };

  const handleImportLrc = async () => {
    if (!song || isLyricsBusy) return;
    try {
      const result = await DocumentPicker.getDocumentAsync({
        // .lrc tidak punya MIME terdaftar — tampilkan semua file, lalu
        // validasi ekstensi + isi (pola yang sama dengan import M3U di
        // library.tsx: copyToCacheDirectory + file.name asli).
        type: "*/*",
        copyToCacheDirectory: true,
      });
      if (result.canceled || !result.assets || result.assets.length === 0) {
        return;
      }
      const file = result.assets[0];
      if (!/\.lrc$/i.test(file.name ?? "")) {
        showToast("Pilih file dengan ekstensi .lrc.", "error");
        return;
      }
      const text = await FileSystem.readAsStringAsync(file.uri);
      const parsed = parsePastedLyrics(text);
      if (!parsed || parsed.kind !== "synced") {
        showToast(
          "File .lrc tidak berisi baris ber-timestamp [mm:ss.xx].",
          "error",
        );
        return;
      }
      const ok = await applyLyricsChange(
        { lyrics: "", lyricsSynced: parsed.lyricsSynced },
        parsed.lines,
      );
      // FASE 4: impor .lrc kini ber-toast sukses (dulu hanya haptic).
      if (ok) showToast("Lirik dari file .lrc disimpan.", "success");
    } catch (error) {
      console.error("[SongDetail] Failed to import .lrc:", error);
      showToast("File .lrc tidak bisa dibaca.", "error");
    }
  };

  const handleConfirmDeleteLyrics = async () => {
    // Hapus = kedua kolom dikosongkan (string "" TERTULIS oleh
    // updateMetadata, bukan dilewati) + ditandai edited, jadi proses
    // otomatis tidak menghidupkan lagi lirik lagu ini.
    const ok = await applyLyricsChange({ lyrics: "", lyricsSynced: "" }, []);
    if (ok) {
      setDeleteLyricsVisible(false);
      // FASE 4: hapus lirik tetap lewat ConfirmDialog — toast ini hanya
      // umpan balik SESUDAH konfirmasi.
      showToast("Lirik dihapus.", "info");
    }
  };

  const getReadablePath = (path?: string): string => {
    if (!path) return "-";
    return path
      .replace(/^.*\/tree\/primary:|^\/storage\/emulated\/0\//, "")
      .replace(/\/[^/]+$/, "");
  };

  // Bitrate sudah disimpan dalam kbps (MediaStoreModule.kt:26 membagi
  // bps / 1000, metadataAdapter.ts juga) — jangan dibagi lagi (U-P1-07:
  // dulu 1411 kbps tampil "1 kbps"). Bitrate 0 = tidak diketahui, bukan
  // "VBR".
  const bitrateDisplay =
    song?.bitrate && song.bitrate > 0 ? `${Math.round(song.bitrate)} kbps` : "-";
  const channelsDisplay =
    song?.channels === 1
      ? "Mono"
      : song?.channels === 2
        ? "Stereo"
        : `${song?.channels ?? 2}ch`;
  const resolutionDisplay =
    song?.sampleRate && song?.bitDepth
      ? `${(song.sampleRate / 1000).toFixed(1)} kHz / ${song.bitDepth}-bit`
      : song?.sampleRate
        ? `${(song.sampleRate / 1000).toFixed(1)} kHz`
        : "-";

  // U-P1-21: bedakan "belum termuat" dari "benar-benar tidak ada". Dulu
  // layar ini langsung menuduh "Lagu tidak ditemukan" saat store belum
  // terisi (cold start / deep link / library masih scan) — padahal lagunya
  // ada. Cabang loading tampil selama scan perdana belum selesai atau
  // library masih dipindai; "tidak ditemukan" hanya setelah termuat.
  if (!song) {
    if (isLoadingLibrary) {
      return (
        <View
          style={[
            styles.center,
            { backgroundColor: colors.background.primary, padding: 40 },
          ]}
        >
          <ActivityIndicator size="large" color={colors.primary[500]} />
          <Text style={[styles.errorText, { color: colors.text.primary }]}>
            Memuat lagu…
          </Text>
          <Text
            style={[styles.loadingSubtext, { color: colors.text.secondary }]}
          >
            Menunggu library selesai dimuat.
          </Text>
          <TouchableOpacity
            style={[
              styles.backButton,
              { backgroundColor: colors.primary[500] },
            ]}
            onPress={handleRetryLoad}
            disabled={isRetrying}
          >
            <Text style={{ color: onPrimary, fontFamily: FONT_FAMILY.semiBold }}>
              {isRetrying ? "Memuat…" : "Muat ulang"}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[
              styles.backButton,
              { backgroundColor: colors.background.secondary },
            ]}
            onPress={handleBack}
          >
            <Text style={{ color: colors.primary[500], fontFamily: FONT_FAMILY.semiBold }}>
              Kembali
            </Text>
          </TouchableOpacity>
        </View>
      );
    }

    return (
      <View
        style={[
          styles.center,
          { backgroundColor: colors.background.primary, padding: 40 },
        ]}
      >
        <AlertCircle size={48} color={colors.status.error} />
        <Text style={[styles.errorText, { color: colors.text.primary }]}>
          {!id ? "ID lagu tidak diberikan" : "Lagu tidak ditemukan"}
        </Text>
        <TouchableOpacity
          style={[
            styles.backButton,
            { backgroundColor: colors.primary[500] },
          ]}
          onPress={handleRetryLoad}
          disabled={isRetrying}
        >
          <Text style={{ color: onPrimary, fontFamily: FONT_FAMILY.semiBold }}>
            {isRetrying ? "Memuat…" : "Coba lagi"}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[
            styles.backButton,
            { backgroundColor: colors.background.secondary },
          ]}
          onPress={handleBack}
        >
          <Text style={{ color: colors.primary[500], fontFamily: FONT_FAMILY.semiBold }}>
            Kembali
          </Text>
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.background.primary }}>
      <ScrollView showsVerticalScrollIndicator={false}>
        <View style={[styles.hero, { paddingTop: Math.max(insets.top, 20) }]}>
          <View style={styles.navBar}>
            {/* U-P2-09: back berlabel "Kembali" — pola yang sama dengan
                detail Album/Artist/Folder/Format/Genre. */}
            <TouchableOpacity
              onPress={handleBack}
              style={[styles.iconBtn, styles.backBtn]}
              accessibilityRole="button"
              accessibilityLabel="Kembali"
            >
              <ArrowLeft size={26} color={colors.text.primary} />
              <Text
                style={[styles.backLabel, { color: colors.text.primary }]}
              >
                Kembali
              </Text>
            </TouchableOpacity>

            <View style={{ flexDirection: "row", gap: 8 }}>
              {!isEditMode && (
                <TouchableOpacity
                  onPress={() => setIsEditMode(true)}
                  accessibilityRole="button"
                  accessibilityLabel="Edit metadata"
                  style={[
                    styles.iconBtn,
                    {
                      backgroundColor: colors.background.secondary,
                      borderColor: colors.border.light,
                    },
                  ]}
                >
                  <Edit3 size={22} color={colors.primary[500]} />
                </TouchableOpacity>
              )}
              <TouchableOpacity
                onPress={() => setSyncModalVisible(true)}
                accessibilityRole="button"
                accessibilityLabel="Sinkronkan metadata"
                style={[
                  styles.iconBtn,
                  { backgroundColor: `${colors.primary[500]}15` },
                ]}
              >
                <Database size={22} color={colors.primary[500]} />
              </TouchableOpacity>
              <TouchableOpacity
                onPress={handleToggleFavorite}
                style={[
                  styles.iconBtn,
                  {
                    backgroundColor: colors.background.secondary,
                    borderColor: colors.border.light,
                  },
                ]}
                accessibilityRole="button"
                accessibilityLabel={
                  song.isFavorite ? "Hapus dari favorit" : "Tambah ke favorit"
                }
              >
                <Heart
                  size={26}
                  color={
                    song.isFavorite ? colors.status.error : colors.text.primary
                  }
                  fill={song.isFavorite ? colors.status.error : "transparent"}
                />
              </TouchableOpacity>
            </View>
          </View>

          <Text
            style={[styles.screenTitle, { color: colors.text.primary }]}
          >
            Detail Lagu
          </Text>

          <View
            style={[
              styles.artworkWrapper,
              { borderColor: colors.border.light },
            ]}
          >
            <View
              style={[
                StyleSheet.absoluteFill,
                {
                  justifyContent: "center",
                  alignItems: "center",
                  backgroundColor: colors.background.tertiary,
                },
              ]}
            >
              <Music size={80} color={colors.text.secondary} />
            </View>
            {song.artwork &&
              song.artwork !== failedImageUri &&
              !isFailedArtworkUri(song.artwork) && (
                <Image
                  source={{ uri: song.artwork }}
                  style={styles.artwork}
                  contentFit="cover"
                  transition={300}
                  cachePolicy="memory-disk"
                  onError={() => {
                    markArtworkUriFailed(song.artwork);
                    setFailedImageUri(song.artwork ?? null);
                  }}
                />
              )}
          </View>

          <Text
            style={[styles.title, { color: colors.text.primary }]}
            numberOfLines={2}
          >
            {/* U1: judul kosong tampil "-" (konsisten dengan baris detail). */}
            {isFieldMissing(song, "title") ? "-" : song.title}
          </Text>
          <Text style={[styles.artist, { color: colors.text.secondary }]}>
            {/* U1: "Unknown Artist" = kosong → "-". */}
            {isFieldMissing(song, "artist") ? "-" : song.artist}
          </Text>

          <View style={styles.badgeContainer}>
            <QualityBadge
              sampleRate={song.sampleRate}
              bitDepth={song.bitDepth}
              codec={getSongFormat(song.filename, song.codec) ?? song.codec}
            />
          </View>
        </View>

        {/* Penpot Song Detail: Putar Sekarang (primary) + Lengkapi
            Metadata (secondary) sejajar. Sync online tetap HANYA manual
            dari screen ini; saat edit metadata tombol sync disembunyikan
            seperti sebelumnya (form edit yang tampil). */}
        <View style={styles.actionRow}>
          <TouchableOpacity
            style={[
              styles.playButton,
              { backgroundColor: colors.accent.primary },
              theme.shadows.lg,
            ]}
            onPress={handlePlay}
            accessibilityRole="button"
            accessibilityLabel="Putar sekarang"
          >
            <Play
              size={20}
              color={colors.accent.onPrimary}
              fill={colors.accent.onPrimary}
            />
            <Text
              style={[
                styles.playButtonText,
                { color: colors.accent.onPrimary },
              ]}
              numberOfLines={1}
            >
              PUTAR SEKARANG
            </Text>
          </TouchableOpacity>
          {!isEditMode && (
            <TouchableOpacity
              style={[
                styles.syncButton,
                missingCount > 0
                  ? { backgroundColor: colors.accent.primary }
                  : {
                      backgroundColor: colors.background.secondary,
                      borderWidth: 1,
                      borderColor: colors.border.light,
                    },
              ]}
              onPress={() => setSyncModalVisible(true)}
              accessibilityRole="button"
              accessibilityLabel={
                missingCount > 0
                  ? `Lengkapi dari MusicBrainz, ${missingCount} field kosong`
                  : "Lengkapi dari MusicBrainz"
              }
            >
              <Database
                size={18}
                color={
                  missingCount > 0 ? colors.accent.onPrimary : colors.accent.primary
                }
              />
              <Text
                style={[
                  styles.syncButtonText,
                  {
                    color:
                      missingCount > 0 ? colors.accent.onPrimary : colors.text.primary,
                  },
                ]}
              >
                Lengkapi Metadata
              </Text>
              {missingCount > 0 && (
                <View
                  style={[
                    styles.syncBadge,
                    { backgroundColor: colors.accent.onPrimary },
                  ]}
                >
                  <Text
                    style={[
                      styles.syncBadgeText,
                      { color: colors.accent.primary },
                    ]}
                  >
                    {missingCount}
                  </Text>
                </View>
              )}
            </TouchableOpacity>
          )}
        </View>

        {isEditMode ? (
          <EditForm
            editForm={editForm}
            colors={colors}
            accentOnElevated={accentOnElevated}
            panelStyle={panelStyle}
            onFieldChange={handleEditFieldChange}
            onCancel={handleCancelEdit}
            onSave={handleSaveEdit}
          />
        ) : (
          <>
            {/* U1: penanda "data belum lengkap" + tombol sync. Bila ada
                field kosong, tombol DITEKANKAN (latar primary) + badge
                jumlah field kosong; bila lengkap, tampil biasa (tetap
                bisa ditekan, untuk koreksi data yang salah). */}
            {missingCount > 0 && (
              <View style={styles.incompleteNotice}>
                <AlertCircle
                  size={16}
                  color={colors.status.warning ?? colors.primary[500]}
                />
                <Text
                  style={[
                    styles.incompleteNoticeText,
                    { color: colors.status.warning ?? colors.primary[500] },
                  ]}
                >
                  Data belum lengkap: {missingLabels}
                </Text>
              </View>
            )}


            <SectionCard style={panelStyle}>
              <View style={styles.sectionHeader}>
                <Disc size={16} color={accentOnElevated} />
                <Text
                  style={[styles.sectionTitle, { color: accentOnElevated }]}
                >
                  METADATA ALBUM
                </Text>
              </View>
              <DetailRow
                label="Judul"
                value={isFieldMissing(song, "title") ? "-" : song.title}
                colors={colors}
              />
              <DetailRow
                label="Artis"
                value={isFieldMissing(song, "artist") ? "-" : song.artist}
                colors={colors}
              />
              <DetailRow
                label="Album"
                value={isFieldMissing(song, "album") ? "-" : song.album}
                colors={colors}
              />
              <DetailRow
                label="Tahun"
                value={song.year?.toString() || "-"}
                colors={colors}
              />
              <DetailRow
                label="Label"
                value={song.label || "-"}
                colors={colors}
              />
              <DetailRow
                label="Publisher"
                value={song.publisher || "-"}
                colors={colors}
              />
            </SectionCard>

            {/* U1 (Koreksi 2): bio & foto artis dari DB — sebelumnya hanya
                ditulis ke DB (handleApplyMetadata) tapi tidak pernah
                ditampilkan di layar ini. Kosong → "-" (konsisten dengan
                baris detail lain). */}
            <SectionCard style={panelStyle}>
              <View style={styles.sectionHeader}>
                <User size={16} color={accentOnElevated} />
                <Text
                  style={[styles.sectionTitle, { color: accentOnElevated }]}
                >
                  TENTANG ARTIS
                </Text>
              </View>
              {song.artistImageUrl &&
              song.artistImageUrl !== failedImageUri &&
              !isFailedArtworkUri(song.artistImageUrl) ? (
                <Image
                  source={{ uri: song.artistImageUrl }}
                  style={styles.artistImage}
                  contentFit="cover"
                  transition={300}
                  cachePolicy="memory-disk"
                  onError={() => {
                    markArtworkUriFailed(song.artistImageUrl);
                    setFailedImageUri(song.artistImageUrl ?? null);
                  }}
                />
              ) : (
                <DetailRow label="Foto" value="-" colors={colors} />
              )}
              {song.artistBio ? (
                <Text
                  style={[styles.artistBio, { color: colors.text.primary }]}
                >
                  {song.artistBio}
                </Text>
              ) : (
                <DetailRow label="Bio" value="-" colors={colors} />
              )}
            </SectionCard>

            {/* L2: seksi Lirik — status dari DB + aksi manual lokal untuk
                lagu tanpa file .lrc. Tulis/tempel menerima teks polos
                atau LRC; impor membaca file .lrc pilihan user; hapus
                memakai ConfirmDialog (data user). */}
            <SectionCard style={panelStyle}>
              <View style={styles.sectionHeader}>
                <Music size={16} color={accentOnElevated} />
                <Text
                  style={[styles.sectionTitle, { color: accentOnElevated }]}
                >
                  LIRIK
                </Text>
              </View>
              <DetailRow
                label="Status"
                value={lyricsStatusText}
                colors={colors}
              />
              {lyricPreview.length > 0 && (
                <Text
                  style={[
                    styles.lyricsPreview,
                    { color: colors.text.secondary },
                  ]}
                  numberOfLines={3}
                >
                  {lyricPreview.join("\n")}
                </Text>
              )}
              <View style={styles.lyricsActions}>
                <TouchableOpacity
                  style={[
                    styles.lyricsActionBtn,
                    { borderColor: colors.border.light },
                  ]}
                  onPress={handleOpenLyricsEditor}
                  accessibilityRole="button"
                  accessibilityLabel="Tulis atau tempel lirik"
                >
                  <Text
                    style={[
                      styles.lyricsActionBtnText,
                      { color: colors.text.primary },
                    ]}
                  >
                    Tulis / Tempel
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[
                    styles.lyricsActionBtn,
                    { borderColor: colors.border.light },
                  ]}
                  onPress={handleImportLrc}
                  accessibilityRole="button"
                  accessibilityLabel="Impor file .lrc"
                >
                  <Text
                    style={[
                      styles.lyricsActionBtnText,
                      { color: colors.text.primary },
                    ]}
                  >
                    Impor .lrc
                  </Text>
                </TouchableOpacity>
                {lyricsKind !== "none" && (
                  <TouchableOpacity
                    style={[
                      styles.lyricsActionBtn,
                      { borderColor: colors.border.light },
                    ]}
                    onPress={() => setDeleteLyricsVisible(true)}
                    accessibilityRole="button"
                    accessibilityLabel="Hapus lirik"
                  >
                    <Text
                      style={[
                        styles.lyricsActionBtnText,
                        { color: colors.status.error },
                      ]}
                    >
                      Hapus
                    </Text>
                  </TouchableOpacity>
                )}
              </View>
              {lyricsEditorVisible && (
                <View style={styles.lyricsEditor}>
                  <TextInput
                    style={[
                      styles.lyricsEditorInput,
                      {
                        color: colors.text.primary,
                        backgroundColor: colors.background.tertiary,
                        borderColor: colors.border.light,
                      },
                    ]}
                    value={lyricsDraft}
                    onChangeText={setLyricsDraft}
                    multiline
                    numberOfLines={8}
                    textAlignVertical="top"
                    placeholder="Tempel lirik di sini — teks polos atau format LRC [mm:ss.xx]…"
                    placeholderTextColor={colors.text.disabled}
                    accessibilityLabel="Editor lirik"
                  />
                  <Text
                    style={[
                      styles.lyricsEditorHint,
                      { color: colors.text.secondary },
                    ]}
                  >
                    Baris ber-timestamp [mm:ss.xx] disimpan sebagai lirik
                    tersinkron; teks polos disimpan sebagai lirik biasa.
                  </Text>
                  <View style={styles.lyricsActions}>
                    <TouchableOpacity
                      style={[
                        styles.lyricsSaveBtn,
                        { backgroundColor: colors.primary[500] },
                      ]}
                      onPress={handleSaveLyricsDraft}
                      disabled={isLyricsBusy}
                      accessibilityRole="button"
                      accessibilityLabel="Simpan lirik"
                    >
                      <Text
                        style={[
                          styles.lyricsActionBtnText,
                          { color: onPrimary },
                        ]}
                      >
                        {isLyricsBusy ? "Menyimpan…" : "Simpan lirik"}
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[
                        styles.lyricsActionBtn,
                        { borderColor: colors.border.light },
                      ]}
                      onPress={() => setLyricsEditorVisible(false)}
                      accessibilityRole="button"
                      accessibilityLabel="Batalkan tulis lirik"
                    >
                      <Text
                        style={[
                          styles.lyricsActionBtnText,
                          { color: colors.text.primary },
                        ]}
                      >
                        Batal
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>
              )}
            </SectionCard>

            <SectionCard style={panelStyle}>
              <View style={styles.sectionHeader}>
                <Info size={16} color={accentOnElevated} />
                <Text
                  style={[styles.sectionTitle, { color: accentOnElevated }]}
                >
                  SPESIFIKASI AUDIO
                </Text>
              </View>
              <DetailRow
                label="Format"
                value={song.codec?.toUpperCase() || "-"}
                colors={colors}
              />
              <DetailRow
                label="Resolusi"
                value={resolutionDisplay}
                colors={colors}
              />
              <DetailRow
                label="Bitrate"
                value={bitrateDisplay}
                colors={colors}
              />
              <DetailRow
                label="Saluran"
                value={channelsDisplay}
                colors={colors}
              />
              <DetailRow
                label="Durasi"
                value={formatDuration(song.duration)}
                colors={colors}
              />
            </SectionCard>

            <SectionCard style={panelStyle}>
              <View style={styles.sectionHeader}>
                <Folder size={16} color={accentOnElevated} />
                <Text
                  style={[styles.sectionTitle, { color: accentOnElevated }]}
                >
                  LOKASI FILE
                </Text>
              </View>
              <DetailRow
                label="Ukuran"
                value={formatFileSize(song.fileSize || 0)}
                colors={colors}
              />
              <DetailRow
                label="Path"
                value={getReadablePath(song.folder)}
                colors={colors}
              />
              <DetailRow
                label="Filename"
                value={song.filename}
                colors={colors}
              />
            </SectionCard>
          </>
        )}

        <View style={{ height: insets.bottom + 100 }} />
      </ScrollView>

      {(isUpdating || isSaving || isLyricsBusy) && (
        <View style={styles.overlay}>
          <ActivityIndicator size="large" color={colors.primary[500]} />
          {/* AUD2-4: overlay menutup SELURUH layar — tanpa tombol ini
              user terkunci bila jaringan macet (timeout 10 detik tetap
              ada sebagai jaring kedua). Hanya saat enrichment: simpan
              edit / lirik adalah tulis DB lokal yang cepat. */}
          {isUpdating && (
            <TouchableOpacity
              onPress={handleCancelEnrichment}
              style={styles.overlayCancelButton}
              accessibilityRole="button"
              accessibilityLabel="Batalkan pelengkapan metadata"
            >
              <Text style={styles.overlayCancelText}>Batal</Text>
            </TouchableOpacity>
          )}
        </View>
      )}

      {/* L2: hapus lirik = hapus data user → ConfirmDialog (Fase 2).
          File .lrc di penyimpanan TIDAK ikut dihapus. */}
      <ConfirmDialog
        visible={deleteLyricsVisible}
        title="Hapus lirik?"
        message="Lirik lagu ini akan dihapus dari database dan tidak akan dimunculkan lagi oleh scan. File .lrc di penyimpanan tidak dihapus."
        confirmLabel="Hapus"
        onConfirm={handleConfirmDeleteLyrics}
        onCancel={() => setDeleteLyricsVisible(false)}
      />

      <MetadataSyncModal
        visible={syncModalVisible}
        onClose={handleCloseSyncModal}
        initialTitle={song.title}
        initialArtist={song.artist}
        missingFields={missingFields}
        onSelect={handleApplyMetadata}
        colors={colors}
        // AUD2-1: matikan pilihan selama apply berjalan — modal tidak
        // menutup sendiri saat pilih, jadi tanpa ini tap kedua tetap
        // bisa masuk (guard di handleApplyMetadata adalah lapis kedua).
        disabled={isUpdating}
      />
    </View>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: "center", alignItems: "center" },
  hero: { alignItems: "center", paddingHorizontal: 16, paddingBottom: 24 },
  navBar: {
    flexDirection: "row",
    justifyContent: "space-between",
    width: "100%",
    marginBottom: 10,
  },
  // U-P2-01: padding 10 + ikon 22 lama = 42dp, di bawah 44dp.
  // padding 12 → 46dp (ikon 22) / 50dp (ikon 26).
  iconBtn: { padding: 12, borderRadius: BASE_RADIUS.pill, borderWidth: 1, borderColor: "transparent" },
  // U-P2-09: tombol back berlabel (dipakai navBar layar utama).
  backBtn: { flexDirection: "row", alignItems: "center", gap: 4 },
  backLabel: { fontSize: 16, fontFamily: FONT_FAMILY.semiBold },
  // U-P2-01: padding 8 + ikon 20 lama = 36dp, di bawah 44dp.
  // padding 12 → 44dp.
  iconBtnSmall: { padding: 12, marginLeft: 4 },
  screenTitle: {
    alignSelf: "stretch",
    fontSize: 24,
    fontFamily: FONT_FAMILY.displayBold,
    marginTop: 8,
    marginBottom: 16,
  },
  artworkWrapper: {
    width: 248,
    height: 248,
    borderRadius: BASE_RADIUS.xl,
    borderWidth: 1,
    overflow: "hidden",
    marginBottom: 20,
  },
  artwork: { width: "100%", height: "100%" },
  title: {
    fontSize: 28,
    fontFamily: FONT_FAMILY.displayBold,
    textAlign: "center",
    marginBottom: 6,
    paddingHorizontal: 10,
  },
  artist: { fontSize: 16, fontFamily: FONT_FAMILY.regular, textAlign: "center" },
  badgeContainer: { marginTop: 16 },
  actionRow: {
    flexDirection: "row",
    gap: 8,
    marginHorizontal: 16,
    marginBottom: 16,
  },
  playButton: {
    flex: 1,
    flexDirection: "row",
    height: 52,
    borderRadius: BASE_RADIUS.pill,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingHorizontal: 8,
  },
  playButtonText: {
    fontSize: 13,
    fontFamily: FONT_FAMILY.bold,
    // U-P2-04: tanpa `color` — warna teks di-overide inline dengan
    // onPrimary (pickReadable atas primary[500]) di pemakaian style ini.
    letterSpacing: 0.5,
  },
  // U1: tombol sync "Lengkapi dari MusicBrainz" — ditekankan (latar
  // primary) + badge bila ada field kosong, biasa bila sudah lengkap.
  syncButton: {
    flex: 1,
    flexDirection: "row",
    height: 52,
    borderRadius: BASE_RADIUS.pill,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 8,
  },
  syncButtonText: { fontSize: 13, fontFamily: FONT_FAMILY.bold },
  syncBadge: { borderRadius: 12, paddingHorizontal: 8, paddingVertical: 2 },
  syncBadgeText: { fontSize: 12, fontFamily: FONT_FAMILY.bold },
  incompleteNotice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginHorizontal: 16,
    marginBottom: 12,
  },
  incompleteNoticeText: { fontSize: 13, fontFamily: FONT_FAMILY.semiBold, flex: 1 },
  artistImage: {
    width: 120,
    height: 120,
    borderRadius: BASE_RADIUS.xl,
    alignSelf: "center",
    marginBottom: 16,
  },
  artistBio: { fontSize: 14, lineHeight: 20 },
  // L2: seksi Lirik — pratinjau, deret aksi, editor tempel.
  lyricsPreview: { fontSize: 14, lineHeight: 20, marginTop: 4 },
  lyricsActions: { flexDirection: "row", gap: 8, marginTop: 12 },
  lyricsActionBtn: {
    flex: 1,
    borderWidth: 1,
    borderRadius: BASE_RADIUS.pill,
    paddingVertical: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  lyricsActionBtnText: { fontSize: 13, fontFamily: FONT_FAMILY.bold },
  lyricsEditor: { marginTop: 12 },
  lyricsEditorInput: {
    minHeight: 160,
    borderWidth: 1,
    borderRadius: BASE_RADIUS.lg,
    padding: 12,
    fontSize: 14,
    fontFamily: FONT_FAMILY.regular,
    lineHeight: 20,
  },
  lyricsEditorHint: { fontSize: 12, lineHeight: 16, marginTop: 8 },
  lyricsSaveBtn: {
    flex: 1,
    borderRadius: BASE_RADIUS.pill,
    paddingVertical: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 16,
  },
  sectionTitle: { fontSize: 12, fontFamily: FONT_FAMILY.semiBold, letterSpacing: 1.2 },
  detailRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingVertical: 10,
    minHeight: 44,
    alignItems: "center",
    borderBottomWidth: 0.5,
  },
  detailLabel: { fontSize: 14, flex: 0.4 },
  detailValue: {
    fontSize: 14,
    fontFamily: FONT_FAMILY.semiBold,
    flex: 0.6,
    textAlign: "right",
  },
  errorText: { fontSize: 18, fontFamily: FONT_FAMILY.bold, marginTop: 20 },
  loadingSubtext: {
    fontSize: 14,
    fontFamily: FONT_FAMILY.medium,
    marginTop: 8,
    textAlign: "center",
  },
  backButton: {
    marginTop: 20,
    paddingVertical: 12,
    paddingHorizontal: 30,
    borderRadius: BASE_RADIUS.pill,
  },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(0,0,0,0.5)",
    justifyContent: "center",
    alignItems: "center",
    zIndex: 100,
  },
  // AUD2-4: tombol Batal di atas overlay gelap — teks putih polos
  // (bukan warna tema) supaya terbaca di kedua tema.
  overlayCancelButton: {
    marginTop: 20,
    paddingVertical: 10,
    paddingHorizontal: 28,
    borderRadius: 20,
    backgroundColor: "rgba(255,255,255,0.15)",
  },
  overlayCancelText: {
    color: "#fff",
    fontSize: 15,
    fontWeight: "600",
  },
  editFieldContainer: { marginBottom: 16 },
  rowFields: { flexDirection: "row", gap: 8 },
});
