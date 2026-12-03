// src/app/(drawer)/stats.tsx
//
// Statistik Mendengarkan / "Wrapped" lokal (item 10 deep-insight §6).
//
// Semua angka dihitung LOKAL dari SQLite perangkat ini — tidak ada data
// yang keluar kecuali lewat tombol Bagikan (Share sheet, teks).
//
// ── Yang TIDAK ada di layar ini (dicatat jujur, bukan disembunyikan) ──
// - Kartu gambar (image) untuk dibagikan: TIDAK ADA. Tidak ada pustaka
//   tangkap-layar di dependensi (react-native-view-shot tidak terpasang)
//   dan tugas melarang tambah dependensi berat — jadi Bagikan mengirim
//   teks ringkasan lewat Share sheet bawaan React Native, bukan gambar.
//   Bila suatu saat view-shot ditambahkan, kartu gambar bisa dirender
//   dari tampilan yang sama.
// - Jam didengarkan HISTORIS: tidak ada (recent_plays.play_duration
//   selalu 0 sejak dulu). Jam baru terhitung sejak versi ini
//   (daily_listening) — lihat catatan kaki di bawah layar.

import React, { memo, useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { useFocusEffect } from "expo-router";
import {
  CalendarDays,
  Clock,
  Flame,
  Music2,
  Play,
  Share2,
  TrendingUp,
} from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useTheme } from "@/shared/context/ThemeContext";
import { DrawerMenuButton } from "@/shared/components/ui/DrawerMenuButton";
import { EmptyState } from "@/shared/components/ui/EmptyState";
import { PristineButton } from "@/shared/components/ui/PristineButton";
import { useToastStore } from "@/shared/store/toastStore";
import { FONT_FAMILY, BASE_RADIUS } from "@/shared/constants/themes/base";
import type { ThemeColors } from "@/shared/constants/themes/types";
import { accentOn } from "@/shared/utils/contrast";
import { getStats } from "@/features/stats/api/statsService";
import {
  buildShareText,
  formatListeningDuration,
  STATS_RANGE_DEFS,
  STATS_RANGES,
  type ListeningStats,
  type StatsRange,
} from "@/features/stats/utils/listeningStats";

// Penpot Stats: chip rentang, panel streak, kartu ringkasan 2×2, lalu
// daftar artis/lagu teratas. Tiap node visual di-memo dengan prop
// primitifnya sendiri supaya perubahan satu nilai tidak me-render ulang
// node lain yang tidak berubah.
interface RangeChipProps {
  range: StatsRange;
  active: boolean;
  colors: ThemeColors;
  onSelect: (range: StatsRange) => void;
}

const RangeChip = memo(function RangeChip({
  range,
  active,
  colors,
  onSelect,
}: RangeChipProps) {
  return (
    <TouchableOpacity
      onPress={() => onSelect(range)}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      accessibilityLabel={`Rentang ${STATS_RANGE_DEFS[range].label}`}
      style={[
        styles.rangeChip,
        {
          backgroundColor: active
            ? colors.accent.primary
            : colors.background.secondary,
          borderColor: active ? colors.accent.primary : colors.border.light,
        },
      ]}
    >
      <Text
        style={[
          styles.rangeChipText,
          {
            color: active ? colors.accent.onPrimary : colors.text.secondary,
          },
        ]}
        numberOfLines={1}
      >
        {STATS_RANGE_DEFS[range].label}
      </Text>
    </TouchableOpacity>
  );
});

interface StreakBannerProps {
  streakDays: number;
  colors: ThemeColors;
  accentColor: string;
}

const StreakBanner = memo(function StreakBanner({
  streakDays,
  colors,
  accentColor,
}: StreakBannerProps) {
  return (
    <View
      style={[
        styles.streakBanner,
        {
          backgroundColor: colors.background.secondary,
          borderColor: colors.border.light,
        },
      ]}
    >
      <Flame size={28} color={accentColor} strokeWidth={2.2} />
      <View style={styles.streakText}>
        <Text style={[styles.streakValue, { color: colors.text.primary }]}>
          Streak {streakDays} hari
        </Text>
        <Text style={[styles.streakLabel, { color: colors.text.secondary }]}>
          Hari berturut-turut dengan setidaknya satu lagu diputar.
        </Text>
      </View>
    </View>
  );
});

type SummaryIcon = typeof Clock;

interface SummaryCardProps {
  icon: SummaryIcon;
  value: string;
  label: string;
  colors: ThemeColors;
  accentColor: string;
}

const SummaryCard = memo(function SummaryCard({
  icon: Icon,
  value,
  label,
  colors,
  accentColor,
}: SummaryCardProps) {
  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: colors.background.secondary,
          borderColor: colors.border.light,
        },
      ]}
    >
      <Icon size={20} color={accentColor} strokeWidth={2.2} />
      <Text style={[styles.cardValue, { color: colors.text.primary }]}>
        {value}
      </Text>
      <Text style={[styles.cardLabel, { color: colors.text.secondary }]}>
        {label}
      </Text>
    </View>
  );
});

interface RankRowProps {
  rank: number;
  title: string;
  subtitle?: string;
  plays: number;
  colors: ThemeColors;
  accentColor: string;
}

const RankRow = memo(function RankRow({
  rank,
  title,
  subtitle,
  plays,
  colors,
  accentColor,
}: RankRowProps) {
  return (
    <View style={[styles.rankRow, { borderBottomColor: colors.border.light }]}>
      <Text style={[styles.rankNum, { color: accentColor }]}>{rank}</Text>
      <View style={styles.rankText}>
        <Text
          style={[styles.rankName, { color: colors.text.primary }]}
          numberOfLines={1}
        >
          {title}
        </Text>
        {subtitle ? (
          <Text
            style={[styles.rankSub, { color: colors.text.secondary }]}
            numberOfLines={1}
          >
            {subtitle}
          </Text>
        ) : null}
      </View>
      <Text style={[styles.rankCount, { color: colors.text.secondary }]}>
        {plays}x
      </Text>
    </View>
  );
});

export default function StatsScreen() {
  const { theme } = useTheme();
  const { colors, spacing } = theme;
  const insets = useSafeAreaInsets();
  const showToast = useToastStore((s) => s.showToast);

  const [range, setRange] = useState<StatsRange>("30d");
  const [stats, setStats] = useState<ListeningStats | null>(null);
  const [loading, setLoading] = useState(true);

  // Aksen Penpot diukur terhadap permukaan tempatnya duduk: panel
  // secondary untuk streak/kartu, latar primary untuk nomor peringkat.
  const accentOnPanel = accentOn(
    [colors.accent.primary],
    colors.background.secondary,
    [colors.text.primary, colors.text.secondary],
  );
  const accentOnBackground = accentOn(
    [colors.accent.primary],
    colors.background.primary,
    [colors.text.primary, colors.text.secondary],
  );

  const load = useCallback(() => {
    setLoading(true);
    try {
      setStats(getStats(range));
    } catch (e) {
      console.warn("[Stats] gagal memuat statistik:", e);
      setStats(null);
    } finally {
      setLoading(false);
    }
  }, [range]);

  useEffect(load, [load]);
  // Angka berubah saat lagu diputar di layar lain — baca ulang tiap
  // kali layar ini dibuka (drawer tidak me-remount layar yang sudah
  // pernah dibuka).
  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  const handleSelectRange = useCallback((nextRange: StatsRange) => {
    setRange(nextRange);
  }, []);

  const handleShare = useCallback(async () => {
    if (!stats || stats.totalPlays === 0) {
      showToast("Belum ada data untuk dibagikan.", "info");
      return;
    }
    try {
      await Share.share({
        message: buildShareText(stats, STATS_RANGE_DEFS[range].label),
      });
    } catch (e) {
      console.warn("[Stats] berbagi gagal:", e);
      showToast("Gagal membuka berbagi.", "error");
    }
  }, [stats, range, showToast]);

  // Urutan kartu mengikuti board Penpot. Kartu keempat tetap Hari Aktif
  // dari data nyata existing — tidak ada hitungan artis unik di
  // ListeningStats, jadi angka artis board tidak dikarang dari daftar
  // teratas yang terpotong.
  const summaryCards = stats
    ? [
        {
          icon: Play,
          value: String(stats.totalPlays),
          label: "Total Putar",
        },
        {
          icon: Clock,
          value: formatListeningDuration(stats.totalSeconds),
          label: "Waktu Dengar",
        },
        {
          icon: Music2,
          value: String(stats.distinctTracks),
          label: "Lagu Unik",
        },
        {
          icon: CalendarDays,
          value: String(stats.distinctDays),
          label: "Hari Aktif",
        },
      ]
    : [];

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: colors.background.primary }]}
      contentContainerStyle={{
        paddingTop: insets.top + spacing.sm,
        paddingBottom: 100,
        paddingHorizontal: spacing.md,
      }}
    >
      {/* Header Penpot: drawer + judul Playfair; keterangan privasi
          existing tetap tampil sebagai caption di bawah judul. */}
      <View style={styles.headerRow}>
        <DrawerMenuButton />
        <View style={styles.headerText}>
          <Text style={[styles.title, { color: colors.text.primary }]}>
            Statistik Mendengarkan
          </Text>
          <Text style={[styles.subtitle, { color: colors.text.secondary }]}>
            Dihitung lokal di perangkat ini — tidak ada data yang dikirim ke
            mana pun.
          </Text>
        </View>
      </View>

      {/* Rentang */}
      <View style={[styles.rangeRow, { marginTop: spacing.lg }]}>
        {STATS_RANGES.map((r) => (
          <RangeChip
            key={r}
            range={r}
            active={r === range}
            colors={colors}
            onSelect={handleSelectRange}
          />
        ))}
      </View>

      {loading || !stats ? (
        <View style={styles.loading}>
          <ActivityIndicator size="large" color={colors.accent.primary} />
        </View>
      ) : stats.totalPlays === 0 ? (
        <EmptyState
          title="Belum ada statistik"
          message="Putar lagu dulu — artis teratas, jam mendengarkan, dan streak muncul setelah ada lagu yang diputar."
          icon={<TrendingUp size={48} color={colors.text.tertiary} />}
          style={{ marginTop: spacing.xxl }}
        />
      ) : (
        <>
          {/* Streak */}
          <View style={{ marginTop: spacing.md }}>
            <StreakBanner
              streakDays={stats.streakDays}
              colors={colors}
              accentColor={accentOnPanel}
            />
          </View>

          {/* Ringkasan 2x2 */}
          <View style={[styles.grid, { marginTop: spacing.sm }]}>
            {summaryCards.map((c) => (
              <SummaryCard
                key={c.label}
                icon={c.icon}
                value={c.value}
                label={c.label}
                colors={colors}
                accentColor={accentOnPanel}
              />
            ))}
          </View>

          {/* Artis teratas */}
          {stats.topArtists.length > 0 && (
            <View style={{ marginTop: spacing.lg }}>
              <Text
                style={[styles.sectionTitle, { color: colors.text.secondary }]}
              >
                ARTIS TERATAS
              </Text>
              {stats.topArtists.map((a, i) => (
                <RankRow
                  key={a.name}
                  rank={i + 1}
                  title={a.name}
                  plays={a.plays}
                  colors={colors}
                  accentColor={accentOnBackground}
                />
              ))}
            </View>
          )}

          {/* Lagu teratas */}
          {stats.topTracks.length > 0 && (
            <View style={{ marginTop: spacing.lg }}>
              <Text
                style={[styles.sectionTitle, { color: colors.text.secondary }]}
              >
                LAGU TERATAS
              </Text>
              {stats.topTracks.map((t, i) => (
                <RankRow
                  key={t.id}
                  rank={i + 1}
                  title={t.title}
                  subtitle={t.artist || undefined}
                  plays={t.plays}
                  colors={colors}
                  accentColor={accentOnBackground}
                />
              ))}
            </View>
          )}

          {/* Bagikan */}
          <View style={{ marginTop: spacing.xl }}>
            <PristineButton
              label="Bagikan Statistik"
              onPress={() => void handleShare()}
              variant="primary"
              fullWidth
              icon={<Share2 size={16} color={colors.accent.onPrimary} />}
            />
          </View>

          {/* Catatan kaki — jujur soal batas data. */}
          <Text
            style={[
              styles.footnote,
              { color: colors.text.secondary, marginTop: spacing.lg },
            ]}
          >
            Jam didengarkan mulai dihitung sejak versi ini — putaran sebelum
            pembaruan ini tidak punya data durasi, jadi hanya jumlah putaran,
            artis, dan lagu teratas yang tampil untuk rentang lama.
          </Text>
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  headerRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  headerText: { flex: 1 },
  title: {
    fontSize: 20,
    lineHeight: 28,
    fontFamily: FONT_FAMILY.displayBold,
  },
  subtitle: {
    fontSize: 12,
    lineHeight: 16,
    fontFamily: FONT_FAMILY.regular,
    marginTop: 2,
  },
  rangeRow: { flexDirection: "row", gap: 8 },
  rangeChip: {
    flex: 1,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 8,
    paddingVertical: 10,
    borderRadius: BASE_RADIUS.pill,
    borderWidth: 1,
  },
  rangeChipText: {
    fontSize: 13,
    lineHeight: 20,
    fontFamily: FONT_FAMILY.semiBold,
  },
  loading: { marginTop: 64, alignItems: "center" },
  streakBanner: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 76,
    padding: 16,
    borderRadius: BASE_RADIUS.lg,
    borderWidth: 1,
  },
  streakText: { flex: 1, marginLeft: 16 },
  streakValue: {
    fontSize: 20,
    lineHeight: 28,
    fontFamily: FONT_FAMILY.bold,
  },
  streakLabel: {
    fontSize: 12,
    lineHeight: 16,
    fontFamily: FONT_FAMILY.regular,
    marginTop: 2,
  },
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  card: {
    flexGrow: 1,
    flexBasis: "48%",
    minHeight: 92,
    padding: 14,
    borderRadius: BASE_RADIUS.lg,
    borderWidth: 1,
  },
  cardValue: {
    fontSize: 20,
    lineHeight: 28,
    fontFamily: FONT_FAMILY.bold,
    marginTop: 6,
  },
  cardLabel: {
    fontSize: 12,
    lineHeight: 16,
    fontFamily: FONT_FAMILY.regular,
    marginTop: 2,
  },
  sectionTitle: {
    fontSize: 12,
    lineHeight: 16,
    fontFamily: FONT_FAMILY.semiBold,
    letterSpacing: 1.2,
    marginBottom: 4,
  },
  rankRow: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 44,
    paddingVertical: 10,
    borderBottomWidth: 1,
    gap: 12,
  },
  rankNum: {
    width: 20,
    textAlign: "center",
    fontSize: 16,
    lineHeight: 24,
    fontFamily: FONT_FAMILY.semiBold,
  },
  rankText: { flex: 1 },
  rankName: {
    fontSize: 16,
    lineHeight: 24,
    fontFamily: FONT_FAMILY.medium,
  },
  rankSub: {
    fontSize: 12,
    lineHeight: 16,
    fontFamily: FONT_FAMILY.regular,
    marginTop: 1,
  },
  rankCount: {
    fontSize: 14,
    lineHeight: 20,
    fontFamily: FONT_FAMILY.regular,
  },
  footnote: {
    fontSize: 12,
    lineHeight: 16,
    fontFamily: FONT_FAMILY.regular,
  },
});
