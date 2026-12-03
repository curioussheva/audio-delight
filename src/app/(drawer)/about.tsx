import React from "react";
import {
  Alert,
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Linking,
} from "react-native";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import Constants from "expo-constants";
import { useTheme } from "@/shared/context/ThemeContext";
import { DrawerMenuButton } from "@/shared/components/ui/DrawerMenuButton";
import { accentOn } from "@/shared/utils/contrast";
import { FONT_FAMILY, BASE_RADIUS } from "@/shared/constants/themes/base";

// Versi dibaca dari app.json supaya tidak menyimpang dari APK yang terpasang.
// Sebelumnya label di sini hardcoded "v1.0.0-PRO" sementara app.json sudah di
// 1.0.37 - dua angka berbeda yang sama-sama mengaku versi aplikasi.
const APP_VERSION =
  Constants.expoConfig?.version ??
  (Constants.manifest as { version?: string } | null)?.version ??
  "-";

export default function AboutScreen() {
  const { theme } = useTheme();
  const { colors, spacing, typography } = theme;

  // U-P2-37: aksen sebagai TEKS/IKON diukur seperti Equalizer, bukan
  // primary[500] mentah (gagal 4,5 di 9/22 tema sebagai teks, gagal 3,0 di
  // 8 tema sebagai ikon — mis. charcoal-black 1,12). Judul di atas
  // ikon di atas kartu background.secondary.
  const accentOnSecondary = accentOn(
    [colors.primary[500]],
    colors.background.secondary,
    [colors.text.primary, colors.text.secondary],
  );

  const features = [
    {
      icon: "infinite",
      title: "Lossless Support",
      desc: "FLAC, ALAC, WAV, & DSF playback",
    },
    {
      icon: "pulse",
      title: "Visualizer Pro",
      desc: "Real-time spectral & peak analysis",
    },
    // Klaim "Adaptive UI — Dynamic themes based on album art" DIHAPUS
    // (U-P1-08): tidak ada kode yang menurunkan tema dari sampul album —
    // satu-satunya komponen itu (DynamicBackground) mati, tema hanya
    // dipilih manual lewat ThemePicker.
    {
      icon: "options",
      title: "Bit-Perfect",
      desc: "Direct audio processing engine",
    },
    {
      icon: "sparkles",
      title: "DSP & Solfeggio",
      desc: "EQ, convolver, retune 432",
    },
  ];

  // U-P2-46: kegagalan buka link DULU ditelan diam-diam (`catch (() => {})`)
  // — user mengetuk, tidak terjadi apa-apa, tanpa penjelasan. Sekarang
  // gagal dibuka disampaikan lewat Alert.
  const openLink = (url: string) => {
    Linking.openURL(url).catch(() => {
      Alert.alert(
        "Tidak bisa membuka tautan",
        "Periksa aplikasi email/browser di perangkat ini, lalu coba lagi.",
      );
    });
  };

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: colors.background.primary }]}
      contentContainerStyle={{ paddingBottom: 100 }}
    >
      {/* U-P2-49: hamburger buka drawer. Header branding (logo + nama +
          versi) tetap di tengah seperti semula — tombol ini baris
          tersendiri di atasnya, bukan pengganti header branding. */}
      <View style={styles.menuRow}>
        <DrawerMenuButton />
        <Text
          style={[
            styles.screenTitle,
            { color: colors.text.primary, fontSize: typography.h4.fontSize },
          ]}
        >
          Tentang
        </Text>
      </View>

      {/* Header Section */}
      <View style={[styles.header, { marginTop: spacing.lg }]}>
        <Image
          source={
            theme.isDark
              ? require("../../../assets/images/dev-logo-transparent-light.png")
              : require("../../../assets/images/dev-logo-transparent-dark.png")
          }
          style={styles.logo}
          contentFit="contain"
        />
        <Text style={[styles.title, { color: colors.text.primary }]}>
          PristineAudio
        </Text>
        <Text style={[styles.version, { color: colors.text.secondary }]}>
          v{APP_VERSION}
        </Text>
        {/* Banner "Curious Sheva" — aset branding (2026-11-11): kredit
            developer di bawah header About. */}
        <Image
          source={require("../../../assets/images/curious-sheva-banner.png")}
          style={styles.banner}
          contentFit="cover"
        />
      </View>

      {/* Features Grid */}
      <View style={styles.section}>
        <Text style={[styles.sectionTitle, { color: colors.text.secondary }]}>
          CORE FEATURES
        </Text>
        <View style={styles.featuresGrid}>
          {features.map((f, i) => (
            <View
              key={i}
              style={[
                styles.featureCard,
                {
                  backgroundColor: colors.background.secondary,
                  borderColor: colors.border.light,
                },
              ]}
            >
              <Ionicons
                name={f.icon as any}
                size={24}
                color={accentOnSecondary}
              />
              <Text
                style={[styles.featureTitle, { color: colors.text.primary }]}
              >
                {f.title}
              </Text>
              <Text
                style={[styles.featureDesc, { color: colors.text.secondary }]}
              >
                {f.desc}
              </Text>
            </View>
          ))}
        </View>
      </View>

      {/* Developer & Contact Section */}
      <View style={styles.section}>
        <Text style={[styles.sectionTitle, { color: colors.text.secondary }]}>
          CONNECT
        </Text>

        <View
          style={[
            styles.connectPanel,
            {
              backgroundColor: colors.background.secondary,
              borderColor: colors.border.light,
            },
          ]}
        >
          <TouchableOpacity
            style={styles.linkRow}
            onPress={() =>
              openLink("https://www.facebook.com/share/1BC9oPdjdP/")
            }
          >
            <Ionicons name="logo-facebook" size={20} color="#1877F2" />
            <Text style={[styles.linkText, { color: colors.text.primary }]}>
              Facebook Page
            </Text>
            <Ionicons
              name="chevron-forward"
              size={16}
              color={colors.text.tertiary}
            />
          </TouchableOpacity>

          <View
            style={[
              styles.connectDivider,
              { backgroundColor: colors.border.light },
            ]}
          />
          <TouchableOpacity
            style={styles.linkRow}
            onPress={() => openLink("mailto:curioussheva@gmail.com")}
          >
            <Ionicons name="mail-outline" size={20} color={accentOnSecondary} />
            <Text style={[styles.linkText, { color: colors.text.primary }]}>
              curioussheva@gmail.com
            </Text>
            {/* U-P2-46: ikon ekor DULU `copy-outline` padahal aksinya membuka
              aplikasi mail (bukan menyalin). Sekarang chevron seperti baris
              Facebook — aksi yang sama, ikon yang sama. */}
            <Ionicons
              name="chevron-forward"
              size={16}
              color={colors.text.tertiary}
            />
          </TouchableOpacity>
        </View>
      </View>

      <Text style={[styles.footer, { color: colors.text.tertiary }]}>
        Crafted with Precision for Audiophiles.
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: { alignItems: "center", marginBottom: 28, paddingHorizontal: 16 },
  // U-P2-49: baris hamburger buka drawer di atas header branding.
  menuRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingTop: 16,
  },
  screenTitle: { fontFamily: FONT_FAMILY.displayBold, lineHeight: 28 },
  logo: {
    width: 220,
    aspectRatio: 1746 / 467,
    borderRadius: BASE_RADIUS.xl,
    marginBottom: 16,
  },
  banner: {
    width: "92%",
    aspectRatio: 1600 / 427,
    borderRadius: BASE_RADIUS.lg,
    marginTop: 18,
  },
  title: { fontSize: 28, fontFamily: FONT_FAMILY.displayBold, lineHeight: 36 },
  version: {
    fontSize: 14,
    fontFamily: FONT_FAMILY.regular,
    lineHeight: 20,
    marginTop: 2,
  },
  section: { paddingHorizontal: 16, marginBottom: 28 },
  sectionTitle: {
    fontSize: 16,
    fontFamily: FONT_FAMILY.semiBold,
    lineHeight: 24,
    marginBottom: 12,
  },
  featuresGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  featureCard: {
    width: "48.8%",
    minHeight: 104,
    padding: 14,
    borderRadius: BASE_RADIUS.lg,
    borderWidth: 1,
  },
  featureTitle: {
    fontSize: 16,
    fontFamily: FONT_FAMILY.semiBold,
    lineHeight: 24,
    marginTop: 8,
  },
  featureDesc: {
    fontSize: 12,
    fontFamily: FONT_FAMILY.regular,
    marginTop: 2,
    lineHeight: 16,
  },
  connectPanel: {
    borderRadius: BASE_RADIUS.lg,
    borderWidth: 1,
    overflow: "hidden",
  },
  connectDivider: { height: 1, marginHorizontal: 16 },
  linkRow: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 46,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  linkText: {
    flex: 1,
    marginLeft: 12,
    fontSize: 14,
    fontFamily: FONT_FAMILY.semiBold,
    lineHeight: 20,
  },
  footer: {
    textAlign: "center",
    fontSize: 12,
    fontFamily: FONT_FAMILY.regular,
    lineHeight: 16,
    marginTop: 4,
    paddingHorizontal: 16,
  },
});
