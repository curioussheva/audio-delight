// src/features/library/components/SongRow.tsx
//
// LIST-6: SATU baris lagu bersama — menggantikan 7 implementasi:
//   SongListItem (library.tsx 2 situs + playlist.tsx), AlbumSongRow,
//   ArtistSongRow, FileTypeSongRow, FolderSongRow, GenreSongRow,
//   PickerSongRow (AddSongsModal).
//
// Perbedaan visual antar baris dipertahankan lewat prop `variant`
// (leading, baris sub/teknis, ukuran hati, activeOpacity, warna latar
// saat diputar) — bukan lewat 7 komponen. Perilaku yang disatukan:
//   - komparator REFERENSI (item === item + flag + callback stabil),
//     bukan per-field: mergeTrackList mempertahankan referensi lagu
//     yang tak berubah, jadi update metadata/enrichment tetap tampil
//     lewat objek baru (pola LIST-2 SongListItem);
//   - onPress stabil via ref DI INDUK (useStableQueuePress / pola
//     LIST-1) — baris hanya memanggil onPress(item); komparator ikut
//     membandingkan onPress/onLongPress/onToggleFavorite (dulu
//     diabaikan karena arrow inline di renderItem selalu baru —
//     mekanisme basi yang sama dengan LIST-1);
//   - reset imgError per sel (ArtworkThumb, LIST-3) — varian tanpa
//     artwork tidak punya state gambar;
//   - long-press → Song Detail dikirim dari induk (LIST-5) — baris
//     TIDAK lagi memanggil useRouter sendiri; induk melakukan haptics
//     + navigasi (satu haptic saja — dulu SongListItem melakukan
//     haptics DI BARIS + induk juga, jadi dobel);
//   - favorit optimistik (dulu hanya AlbumSongRow): flip langsung,
//     sinkron dengan hasil toggleFavorite, rollback bila gagal.
//     toggleFavorite store bersifat sinkron (zustand set), jadi visual
//     jalur sukses tidak berubah untuk varian lain — hanya jalur gagal
//     yang membaik.
import React, { memo, useState, useEffect, useCallback } from "react";
import {
  TouchableOpacity,
  View,
  Text,
  StyleSheet,
  Platform,
} from "react-native";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import type { Song } from "@/shared/types/audio";
import type { ThemeColors } from "@/shared/constants/themes/types";
import {
  isFailedArtworkUri,
  markArtworkUriFailed,
} from "@/features/library/utils/failedArtworkUris";
import { formatTime } from "@/shared/utils/time";
import { DURATION_FONT_FAMILY } from "@/shared/utils/typography";
import QualityBadge from "@/shared/components/ui/QualityBadge";
import { getSongFormat } from "@/features/library/services/songFileFilter";
import { pickReadable, AA_NORMAL } from "@/shared/utils/contrast";
import { FONT_FAMILY, BASE_RADIUS } from "@/shared/constants/themes/base";
import {
  Music2,
  AudioLines,
  Heart,
  X,
  User,
  FileAudio,
  Check,
  Plus,
} from "lucide-react-native";

export type SongRowVariant =
  | "default"
  | "album"
  | "artist"
  | "folder"
  | "filetype"
  | "genre"
  | "picker";

export interface SongRowProps {
  item: Song;
  /** Varian visual — default = SongListItem lama. */
  variant?: SongRowVariant;
  isNowPlaying: boolean;
  isFavorite: boolean;
  colors: ThemeColors;
  /** Stabil dari induk (useStableQueuePress / pola LIST-1). */
  onPress: (song: Song) => void;
  /** Long-press → Song Detail dari induk (LIST-5); picker: kosong. */
  onLongPress?: (song: Song) => void;
  onToggleFavorite?: (id: string) => void | boolean | Promise<boolean>;
  /** Bila diisi, tombol × muncul (CRUD playlist — hanya varian default). */
  onRemove?: (song: Song) => void;
  /** Picker saja: sudah ada di playlist → centang + tidak bisa ditekan. */
  added?: boolean;
}

// ─── Artwork Thumbnail (varian default) ───────────────────────────────────────

const ArtworkThumb = memo(
  ({
    uri,
    isNowPlaying,
    colors,
  }: {
    uri?: string | null;
    isNowPlaying: boolean;
    colors: ThemeColors;
  }) => {
    const [imgError, setImgError] = useState(false);
    // LIST-3: FlashList v2 MENDAUR ULANG sel — instans komponen dipakai
    // ulang untuk item lain. Tanpa reset, satu artwork yang pernah gagal
    // membuat sel itu tampil placeholder selamanya walau artwork item
    // berikutnya valid. Reset saat uri berubah.
    useEffect(() => setImgError(false), [uri]);
    // Lewati URI yang sudah terbukti gagal (negative cache) — jangan
    // coba lagi tiap remount saat fling.
    const showImage =
      !!uri && !imgError && !isNowPlaying && !isFailedArtworkUri(uri);

    if (isNowPlaying) {
      // LIST-5: pickReadable hanya dihitung di cabang ini — dulu
      // dihitung tiap render walau baris tidak sedang diputar.
      // Ikon di atas thumb primary[500] (lagu sedang diputar) — dipilih
      // dari luminansi primary (background.primary 1,12:1 di
      // charcoal-black), bukan warna latar mentah.
      const onPrimary =
        pickReadable(["#FFFFFF", "#000000"], colors.primary[500], AA_NORMAL) ??
        "#FFFFFF";
      return (
        <View
          style={[
            styles.artworkContainer,
            { backgroundColor: colors.primary[500] },
          ]}
        >
          <AudioLines size={20} color={onPrimary} strokeWidth={2.5} />
        </View>
      );
    }

    if (showImage) {
      return (
        <View style={styles.artworkContainer}>
          <Image
            source={{ uri }}
            style={StyleSheet.absoluteFillObject}
            contentFit="cover"
            cachePolicy="memory-disk"
            // LIST-3: kunci daur ulang — artwork lama tidak berkedip di
            // sel yang dipakai ulang FlashList (expo-image ~55.0.11).
            recyclingKey={uri ?? undefined}
            onError={() => {
              // Catat URI gagal ke negative cache supaya remount
              // berikutnya (fling) tidak mencoba lagi.
              markArtworkUriFailed(uri);
              setImgError(true);
            }}
          />
        </View>
      );
    }

    return (
      <View
        style={[
          styles.artworkContainer,
          { backgroundColor: colors.background.secondary },
        ]}
      >
        <Music2 size={20} color={colors.text.tertiary} strokeWidth={1.5} />
      </View>
    );
  },
);

// ─── SongRow ──────────────────────────────────────────────────────────────────

export const SongRow = memo(
  ({
    item,
    variant = "default",
    isNowPlaying,
    isFavorite,
    colors,
    onPress,
    onLongPress,
    onToggleFavorite,
    onRemove,
    added = false,
  }: SongRowProps) => {
    // Favorit optimistik (dulu hanya AlbumSongRow): flip langsung,
    // sinkron dengan prop dari store, rollback bila toggle gagal.
    const [localFav, setLocalFav] = useState(isFavorite);
    useEffect(() => {
      setLocalFav(isFavorite);
    }, [isFavorite]);

    const handlePress = useCallback(() => {
      // Haptics tekan hanya varian default + genre (sesuai aslinya —
      // Album/Artist/Folder/FileType tidak punya haptics tekan).
      if (Platform.OS !== "web" && (variant === "default" || variant === "genre")) {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      }
      onPress(item);
    }, [variant, onPress, item]);

    const handleLongPress = useCallback(() => {
      // Haptics + navigasi milik induk (onLongPress) — baris hanya
      // meneruskan (LIST-5; dulu dobel haptics di SongListItem).
      if (onLongPress) onLongPress(item);
    }, [onLongPress, item]);

    const handleFavPress = useCallback(async () => {
      if (!onToggleFavorite) return;
      // Haptics hati hanya varian album + genre (sesuai aslinya).
      if (Platform.OS !== "web" && (variant === "album" || variant === "genre")) {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      }
      const optimistic = !localFav;
      setLocalFav(optimistic);
      try {
        const result = await onToggleFavorite(item.id);
        if (typeof result === "boolean") setLocalFav(result);
      } catch {
        setLocalFav(!optimistic);
      }
    }, [localFav, onToggleFavorite, item.id, variant]);

    // ── Varian picker: judul + artis • durasi + Check/Plus ──────────────
    if (variant === "picker") {
      return (
        <TouchableOpacity
          onPress={handlePress}
          disabled={added}
          activeOpacity={0.7}
          style={[styles.pickerRow, added && { opacity: 0.5 }]}
          accessibilityRole="button"
          accessibilityLabel={
            added
              ? `${item.title} sudah di playlist`
              : `Tambah ${item.title} ke playlist`
          }
        >
          <View style={styles.pickerInfo}>
            <Text
              style={[styles.pickerTitle, { color: colors.text.primary }]}
              numberOfLines={1}
            >
              {item.title || item.filename}
            </Text>
            <Text
              style={[styles.pickerSub, { color: colors.text.secondary }]}
              numberOfLines={1}
            >
              {item.artist} • {formatTime(item.duration)}
            </Text>
          </View>
          {added ? (
            <Check size={20} color={colors.accent.primary} />
          ) : (
            <Plus size={20} color={colors.accent.primary} />
          )}
        </TouchableOpacity>
      );
    }

    // ── Leading per varian ────────────────────────────────────────────────
    const leading =
      variant === "default" ? (
        <ArtworkThumb
          uri={item.artwork}
          isNowPlaying={isNowPlaying}
          colors={colors}
        />
      ) : variant === "album" ? (
        <View style={styles.leadingAlbum}>
          {isNowPlaying ? (
            <AudioLines size={18} color={colors.primary[500]} />
          ) : (
            <Text style={[styles.trackNum, { color: colors.text.disabled }]}>
              {item.trackNumber || "–"}
            </Text>
          )}
        </View>
      ) : variant === "artist" ? (
        <View style={styles.leadingArtist}>
          {isNowPlaying ? (
            <AudioLines size={18} color={colors.primary[500]} />
          ) : (
            <User size={16} color={colors.text.disabled} />
          )}
        </View>
      ) : variant === "folder" ? (
        <View style={styles.leadingFolder}>
          {isNowPlaying ? (
            <AudioLines size={18} color={colors.primary[500]} />
          ) : (
            <FileAudio
              size={18}
              color={colors.text.disabled}
              strokeWidth={1.5}
            />
          )}
        </View>
      ) : variant === "filetype" ? (
        <View style={styles.leadingFiletype}>
          <Music2
            size={18}
            color={isNowPlaying ? colors.primary[500] : colors.text.disabled}
          />
        </View>
      ) : (
        // genre: kotak ikon (musical-note / stats-chart saat diputar)
        <View
          style={[
            styles.leadingGenre,
            {
              backgroundColor: isNowPlaying
                ? `${colors.primary[500]}20`
                : colors.background.secondary,
            },
          ]}
        >
          <Ionicons
            name={isNowPlaying ? "stats-chart" : "musical-note"}
            size={18}
            color={isNowPlaying ? colors.primary[500] : colors.text.tertiary}
          />
        </View>
      );

    // ── Baris sub/teknis per varian ───────────────────────────────────────
    const sub =
      variant === "default" ? (
        <Text
          style={[styles.subText, { color: colors.text.secondary }]}
          numberOfLines={1}
        >
          {item.artist}
          <Text style={{ opacity: 0.4 }}> • </Text>
          {item.album}
        </Text>
      ) : variant === "album" ? (
        <Text style={[styles.subAlbum, { color: colors.text.tertiary }]}>
          {/* Tanpa data jangan klaim terukur (U-P1-05). */}
          {item.bitDepth > 0 ? `${item.bitDepth}bit` : "-"} •{" "}
          {item.sampleRate > 0
            ? `${(item.sampleRate / 1000).toFixed(1)} kHz`
            : "-"}
        </Text>
      ) : variant === "artist" ? (
        <Text
          style={[styles.subArtist, { color: colors.text.tertiary }]}
          numberOfLines={1}
        >
          {item.album || "Unknown Album"}
        </Text>
      ) : variant === "folder" ? (
        <Text style={[styles.subFolder, { color: colors.text.tertiary }]}>
          {item.artist} • {item.codec?.toUpperCase()}{" "}
          {item.bitDepth ? `${item.bitDepth}bit` : ""}
        </Text>
      ) : variant === "filetype" ? (
        <Text style={[styles.subFiletype, { color: colors.text.tertiary }]}>
          {item.artist} •{" "}
          {/* Tanpa data jangan klaim terukur (U-P1-05). */}
          {item.sampleRate ? `${Math.round(item.sampleRate / 1000)}kHz` : "-"}
        </Text>
      ) : (
        // genre
        <Text
          style={[styles.subGenre, { color: colors.text.secondary }]}
          numberOfLines={1}
        >
          {item.artist || "Unknown Artist"}
          {item.album ? ` · ${item.album}` : ""}
        </Text>
      );

    // Judul: default + folder jatuh ke filename bila judul kosong.
    const title =
      variant === "default" || variant === "folder"
        ? item.title || item.filename
        : item.title;
    const showBadge =
      variant !== "genre" || !!(item.sampleRate || item.codec);

    // ── Hati per varian ───────────────────────────────────────────────────
    const heartSize =
      variant === "default" ? 17 : variant === "album" ? 16 : variant === "artist" ? 18 : variant === "genre" ? 18 : 16;
    const heartHitSlop =
      variant === "artist"
        ? { top: 10, bottom: 10, left: 10, right: 10 }
        : variant === "folder" || variant === "filetype"
          ? undefined
          : { top: 12, bottom: 12, left: 12, right: 12 };
    const heart =
      variant === "genre" ? (
        <Ionicons
          name={localFav ? "heart" : "heart-outline"}
          size={18}
          color={localFav ? colors.status.error : colors.text.tertiary}
        />
      ) : (
        <Heart
          size={heartSize}
          color={localFav ? colors.status.error : colors.text.disabled}
          fill={localFav ? colors.status.error : "transparent"}
          strokeWidth={localFav ? 0 : 2}
        />
      );
    // Folder/FileType aslinya tanpa hitSlop (hanya padding 4) — hati
    // default/album/artist/genre memakai hitSlop seperti aslinya.
    const heartButtonStyle =
      variant === "folder" || variant === "filetype"
        ? { padding: 4 }
        : styles.iconButton;

    const nowPlayingBg =
      variant === "artist"
        ? { backgroundColor: `${colors.primary[500]}15` }
        : variant === "genre"
          ? { backgroundColor: colors.background.tertiary }
          : { backgroundColor: `${colors.primary[500]}10` };

    return (
      <TouchableOpacity
        style={[
          variant === "default"
            ? styles.container
            : variant === "genre"
              ? styles.containerGenre
              : styles.containerDetail,
          isNowPlaying && nowPlayingBg,
        ]}
        onPress={handlePress}
        onLongPress={onLongPress ? handleLongPress : undefined}
        activeOpacity={variant === "genre" ? 0.6 : 0.7}
      >
        {leading}

        <View
          style={
            variant === "default"
              ? styles.infoContent
              : variant === "genre"
                ? styles.infoGenre
                : variant === "artist"
                  ? styles.infoArtist
                  : styles.infoDetail
          }
        >
          <View
            style={
              variant === "default"
                ? styles.topRow
                : variant === "genre"
                  ? styles.titleRowGenre
                  : styles.titleRowDetail
            }
          >
            <Text
              style={[
                variant === "default"
                  ? styles.title
                  : variant === "album"
                    ? styles.titleDetail
                    : variant === "artist"
                      ? styles.titleArtist
                      : variant === "folder"
                        ? styles.titleFolder
                        : variant === "filetype"
                          ? styles.titleDetail
                          : styles.titleGenre,
                {
                  color: isNowPlaying
                    ? colors.primary[500]
                    : colors.text.primary,
                },
              ]}
              numberOfLines={1}
            >
              {title}
            </Text>
            {showBadge && (
              <QualityBadge
                sampleRate={item.sampleRate}
                bitDepth={item.bitDepth}
                // Format efektif (ekstensi dulu, codec fallback) —
                // definisi yang sama dengan filter Lossless/Hi-Res.
                codec={
                  getSongFormat(item.filename, item.codec) ?? item.codec
                }
              />
            )}
          </View>

          {sub}

          {variant === "default" && (
            <Text style={[styles.techInfo, { color: colors.text.tertiary }]}>
              {item.codec?.toUpperCase()}
              {" | "}
              {/* Tanpa data jangan klaim terukur (U-P1-05): dulu bitDepth
                  kosong tampil "16bit" dan sampleRate kosong "44.1 kHz". */}
              {item.bitDepth > 0 ? `${item.bitDepth}bit` : "-"}
              {" | "}
              {item.sampleRate > 0
                ? `${(item.sampleRate / 1000).toFixed(1)} kHz`
                : "-"}
            </Text>
          )}
        </View>

        <View
          style={
            variant === "default"
              ? styles.actions
              : variant === "genre"
                ? styles.actionsGenre
                : styles.actionsDetail
          }
        >
          {variant === "default" ? (
            <View style={styles.actionRow}>
              <TouchableOpacity
                onPress={handleFavPress}
                style={styles.iconButton}
                // U-P2-01: ikon 17 + padding 2 + hitSlop 8 lama = ±37dp.
                // hitSlop 12 → 17 + 4 + 24 = 45dp.
                hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                accessibilityRole="button"
                accessibilityLabel={
                  localFav ? "Hapus dari favorit" : "Tambah ke favorit"
                }
              >
                {heart}
              </TouchableOpacity>
              {/* Item CRUD playlist: tombol × hanya bila onRemove diisi. */}
              {onRemove ? (
                <TouchableOpacity
                  onPress={() => onRemove(item)}
                  style={styles.iconButton}
                  hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                  accessibilityRole="button"
                  accessibilityLabel="Hapus dari playlist"
                >
                  <X size={17} color={colors.text.tertiary} strokeWidth={2} />
                </TouchableOpacity>
              ) : null}
            </View>
          ) : variant === "genre" ? (
            // Genre aslinya hanya tampil bila onToggleFavorite diisi.
            onToggleFavorite && (
              <TouchableOpacity
                onPress={handleFavPress}
                style={heartButtonStyle}
                {...(heartHitSlop ? { hitSlop: heartHitSlop } : {})}
                accessibilityRole="button"
                accessibilityLabel={
                  localFav ? "Hapus dari favorit" : "Tambah ke favorit"
                }
              >
                {heart}
              </TouchableOpacity>
            )
          ) : (
            // Album/Artist/Folder/FileType aslinya SELALU menampilkan
            // hati (tap tanpa handler = no-op) — jangan sembunyikan.
            <TouchableOpacity
              onPress={handleFavPress}
              style={heartButtonStyle}
              {...(heartHitSlop ? { hitSlop: heartHitSlop } : {})}
              accessibilityRole="button"
              accessibilityLabel={
                localFav ? "Hapus dari favorit" : "Tambah ke favorit"
              }
            >
              {heart}
            </TouchableOpacity>
          )}
          <Text
            style={[
              variant === "default"
                ? styles.duration
                : variant === "artist"
                  ? styles.durationArtist
                  : variant === "genre"
                    ? styles.durationGenre
                    : styles.durationDetail,
              {
                color:
                  variant === "default"
                    ? colors.text.tertiary
                    : colors.text.disabled,
              },
            ]}
          >
            {formatTime(item.duration)}
          </Text>
        </View>
      </TouchableOpacity>
    );
  },
  // Komparator REFERENSI (LIST-6): item dibandingkan by-reference
  // (mergeTrackList mempertahankan referensi lagu yang tak berubah;
  // update metadata/enrichment menghasilkan objek baru) + flag +
  // callback stabil dari induk (LIST-1: identitas stabil via ref —
  // arrow baru tiap render akan selalu menggagalkan memo).
  // colors by-reference: objek tema di-memo provider.
  (prev, next) =>
    prev.item === next.item &&
    prev.variant === next.variant &&
    prev.isNowPlaying === next.isNowPlaying &&
    prev.isFavorite === next.isFavorite &&
    prev.added === next.added &&
    prev.onRemove === next.onRemove &&
    prev.onPress === next.onPress &&
    prev.onLongPress === next.onLongPress &&
    prev.onToggleFavorite === next.onToggleFavorite &&
    prev.colors === next.colors,
);

const styles = StyleSheet.create({
  // Varian default (SongListItem lama)
  container: {
    // Penpot SongRow: cover 60, judul body1, sub secondary.
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 8,
    paddingHorizontal: 16,
    borderRadius: BASE_RADIUS.lg,
    marginVertical: 2,
  },
  // Varian detail (album/artist/folder/filetype)
  containerDetail: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 12,
    paddingHorizontal: 20,
  },
  // Varian genre (tinggi tetap 64)
  containerGenre: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    height: 64,
  },

  artworkContainer: {
    width: 56,
    height: 56,
    borderRadius: BASE_RADIUS.md,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },

  infoContent: {
    flex: 1,
    marginLeft: 12,
    gap: 3,
  },
  infoDetail: {
    flex: 1,
    paddingRight: 10,
  },
  infoArtist: {
    flex: 1,
    marginLeft: 10,
    marginRight: 10,
  },
  infoGenre: {
    flex: 1,
    marginHorizontal: 12,
  },
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  titleRowDetail: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  titleRowGenre: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  title: {
    fontSize: 16,
    fontFamily: FONT_FAMILY.semiBold,
    flexShrink: 1,
    marginRight: 6,
  },
  titleDetail: {
    fontSize: 15,
    fontFamily: FONT_FAMILY.semiBold,
    flexShrink: 1,
  },
  titleArtist: {
    fontSize: 15,
    fontFamily: FONT_FAMILY.semiBold,
    flex: 1,
  },
  titleFolder: {
    fontSize: 14,
    fontFamily: FONT_FAMILY.semiBold,
    flexShrink: 1,
  },
  titleGenre: {
    fontSize: 15,
    fontFamily: FONT_FAMILY.semiBold,
    flex: 1,
    marginRight: 4,
  },
  subText: {
    fontSize: 12,
    fontFamily: FONT_FAMILY.regular,
  },
  subAlbum: {
    fontSize: 11,
    marginTop: 2,
    fontFamily: FONT_FAMILY.medium,
  },
  subArtist: {
    fontSize: 12,
    fontFamily: FONT_FAMILY.regular,
    marginTop: 4,
  },
  subFolder: {
    fontSize: 11,
    fontFamily: FONT_FAMILY.regular,
    marginTop: 2,
  },
  subFiletype: {
    fontSize: 11,
    fontFamily: FONT_FAMILY.regular,
    marginTop: 2,
  },
  subGenre: {
    fontSize: 12,
    fontFamily: FONT_FAMILY.regular,
    marginTop: 1,
  },
  techInfo: {
    fontSize: 10,
    fontFamily: FONT_FAMILY.regular,
    letterSpacing: 0.2,
  },

  actions: {
    alignItems: "flex-end",
    justifyContent: "flex-start",
    marginLeft: 8,
    paddingTop: 2,
    gap: 6,
  },
  actionsDetail: {
    alignItems: "flex-end",
    gap: 4,
  },
  actionsGenre: {
    alignItems: "flex-end",
    gap: 4,
  },
  actionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  iconButton: {
    padding: 2,
  },
  duration: {
    fontSize: 11,
    fontVariant: ["tabular-nums"],
    fontFamily: DURATION_FONT_FAMILY,
  },
  // Durasi varian detail: disabled + redup (album/folder/filetype 10,
  // artist 11 + marginTop 4, genre 10 tanpa redup) — sesuai aslinya.
  durationDetail: {
    fontSize: 10,
    opacity: 0.6,
    fontFamily: DURATION_FONT_FAMILY,
  },
  durationArtist: {
    fontSize: 11,
    marginTop: 4,
    opacity: 0.6,
    fontFamily: DURATION_FONT_FAMILY,
  },
  durationGenre: {
    fontSize: 10,
    fontFamily: DURATION_FONT_FAMILY,
  },

  // Leading varian detail
  leadingAlbum: { width: 30, alignItems: "flex-start" },
  leadingArtist: { width: 30 },
  leadingFolder: { width: 32 },
  leadingFiletype: { width: 32 },
  leadingGenre: {
    width: 40,
    height: 40,
    borderRadius: BASE_RADIUS.sm,
    justifyContent: "center",
    alignItems: "center",
  },
  trackNum: { fontSize: 12, fontFamily: FONT_FAMILY.semiBold },

  // Varian picker
  pickerRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 10,
    paddingHorizontal: 4,
    gap: 12,
  },
  pickerInfo: {
    flex: 1,
    gap: 2,
  },
  pickerTitle: {
    fontSize: 15,
    fontWeight: "600",
  },
  pickerSub: {
    fontSize: 12,
  },
});
