import React, { memo, useState, useEffect, useRef, useCallback } from "react";
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Platform,
  Alert,
  BackHandler,
  PermissionsAndroid,
  ActivityIndicator,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { useRouter, useLocalSearchParams } from "expo-router";
import { useTheme } from "@/shared/context/ThemeContext";
import { BASE_RADIUS, FONT_FAMILY } from "@/shared/constants/themes/base";
import type { ThemeColors } from "@/shared/constants/themes/types";
import { accentOn } from "@/shared/utils/contrast";
import {
  resolveOnboardingBack,
  shouldRedirectFromOnboarding,
} from "@/shared/utils/onboardingGuard";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Haptics from "expo-haptics";
import * as MediaLibrary from "expo-media-library";
import { Image } from "expo-image";
import { usePlayerStore } from "@/features/player/store/playerStore";

type AudioMode = "bit-perfect" | "dsp" | "immersive";

interface ModeCardProps {
  mode: AudioMode;
  isSelected: boolean;
  onSelect: (mode: AudioMode) => void;
  title: string;
  description: string;
  icon: keyof typeof Ionicons.glyphMap;
  tags: string[];
  colors: ThemeColors;
}

// Per-node render (2026-11-22): ModeCard memo — pilih satu mode hanya
// me-render ulang kartu yang `isSelected`-nya berubah. `tags` harus
// referensi modul (lihat MODE_TAGS di bawah): array inline baru tiap
// render membatalkan memo komparator default.
const MODE_TAGS: Record<AudioMode, string[]> = {
  "bit-perfect": ["LOSSLESS", "DAC"],
  dsp: ["EQ", "FX"],
  immersive: ["SPATIAL", "RESONANCE"],
};

const ModeCard = memo(function ModeCard({
  mode,
  isSelected,
  onSelect,
  title,
  description,
  icon,
  tags,
  colors,
}: ModeCardProps) {
  // Penpot Onboarding: panel secondary radius lg; pilihan aktif ditandai
  // border aksen 2 dp + lingkaran centang. Aksen sebagai teks/ikon diukur
  // terhadap panel supaya tetap terbaca di semua tema.
  const accentColor = accentOn(
    [colors.accent.primary],
    colors.background.secondary,
    [colors.text.primary, colors.text.secondary],
  );

  return (
    <TouchableOpacity
      activeOpacity={0.7}
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${description}`}
      accessibilityState={{ selected: isSelected }}
      style={[
        styles.modeCard,
        {
          backgroundColor: colors.background.secondary,
          borderColor: isSelected
            ? colors.accent.primary
            : colors.border.light,
          borderWidth: isSelected ? 2 : 1,
        },
      ]}
      onPress={() => onSelect(mode)}
    >
      <View
        style={[
          styles.iconCircle,
          { backgroundColor: colors.background.tertiary },
        ]}
      >
        <Ionicons name={icon} size={26} color={accentColor} />
      </View>
      <View style={styles.cardContent}>
        <Text style={[styles.cardTitle, { color: colors.text.primary }]}>
          {title}
        </Text>
        <Text
          style={[styles.cardDescription, { color: colors.text.secondary }]}
        >
          {description}
        </Text>
        <Text style={[styles.tag, { color: accentColor }]}>
          {tags.join(" · ")}
        </Text>
      </View>
      <View
        style={[
          styles.selectedMark,
          {
            backgroundColor: isSelected
              ? colors.accent.primary
              : "transparent",
            borderColor: isSelected
              ? colors.accent.primary
              : colors.border.medium,
          },
        ]}
      >
        {isSelected && (
          <Ionicons
            name="checkmark"
            size={16}
            color={colors.accent.onPrimary}
          />
        )}
      </View>
    </TouchableOpacity>
  );
});

export default function OnboardingScreen() {
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();
  const { colors } = theme;
  const router = useRouter();
  const setAudioMode = usePlayerStore((s) => s.setAudioMode);
  const [selectedMode, setSelectedMode] = useState<AudioMode | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // U-P2-48: guard re-entry. `index.tsx` memang me-Redirect berdasarkan
  // `has_onboarded`, tapi deep link `pristineaudio://onboarding` melewati
  // index dan membuka layar ini lagi walau user sudah selesai — dan
  // menyelesaikannya menimpa `audio_mode_preference`. Satu-satunya
  // pengecualian: dibuka sengaja dengan param `reopen=true`.
  // Selama status belum terbaca, tampilkan loading (bukan kartu mode)
  // supaya user yang sudah onboarded tidak sempat melihat/menekan kartu.
  const { reopen } = useLocalSearchParams<{ reopen?: string }>();
  const reopenedIntentionally = reopen === "true";
  const [alreadyOnboarded, setAlreadyOnboarded] = useState<boolean | null>(
    null,
  );
  useEffect(() => {
    let cancelled = false;
    AsyncStorage.getItem("has_onboarded")
      .then((value) => {
        if (cancelled) return;
        const done = value === "true";
        setAlreadyOnboarded(done);
        if (shouldRedirectFromOnboarding(done, reopenedIntentionally)) {
          router.replace("/(drawer)/(tabs)/library");
        }
      })
      .catch(() => {
        // Gagal baca storage: jangan blokir onboarding baru. User yang
        // sudah onboarded tapi storagenya gagal dibaca akan melihat layar
        // ini lagi — itu lebih baik daripada layar loading selamanya.
        if (!cancelled) setAlreadyOnboarded(false);
      });
    return () => {
      cancelled = true;
    };
  }, [reopenedIntentionally, router]);

  // U-P2-32: navigasi setTimeout dulu tanpa cleanup — bila layar unmount
  // sebelum 100ms, router.replace tetap jalan di layar yang sudah tidak ada.
  const navTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    return () => {
      if (navTimeout.current !== null) {
        clearTimeout(navTimeout.current);
      }
    };
  }, []);

  // U-P2-48: hardware back dulu berputar — di luar `isSubmitting` back
  // kembali ke `index`, yang langsung me-Redirect ke onboarding lagi bila
  // belum onboarded, jadi tombol back tampak tidak berfungsi. Sekarang
  // arah back diputuskan `resolveOnboardingBack` (lihat onboardingGuard):
  // submit -> tahan; sudah onboarded (dibuka sengaja) -> Library; belum
  // onboarded -> keluar aplikasi (tidak ada layar sebelumnya).
  useEffect(() => {
    const backHandler = BackHandler.addEventListener(
      "hardwareBackPress",
      () => {
        const action = resolveOnboardingBack({
          isSubmitting,
          alreadyOnboarded: alreadyOnboarded === true,
        });
        if (action === "block") return true;
        if (action === "go-library") {
          router.replace("/(drawer)/(tabs)/library");
          return true;
        }
        BackHandler.exitApp();
        return true;
      },
    );

    return () => backHandler.remove();
  }, [isSubmitting, alreadyOnboarded, router]);

  // Per-node render (2026-11-22): useCallback supaya memo ModeCard
  // tidak batal oleh onSelect baru tiap render induk.
  const handleSelectMode = useCallback((mode: AudioMode) => {
    console.log(`🔘 [Onboarding] Mode dipilih: ${mode}`);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setSelectedMode(mode);
  }, []);

  const handleFinish = async () => {
    if (!selectedMode || isSubmitting) return;

    setIsSubmitting(true);

    try {
      console.log(`[Onboarding] Requesting permissions...`);

      // 🟢 1. Request Permission Media & Notifikasi
      if (Platform.OS === "android") {
        // Media Library Permission
        const { status: mediaStatus } = await MediaLibrary.requestPermissionsAsync();
        if (mediaStatus !== "granted") {
          Alert.alert(
            "Izin Diperlukan",
            "PristineAudio memerlukan izin akses media penyimpanan untuk memindai dan memutar file lagu di HP kamu.",
            [{ text: "OK", onPress: () => setIsSubmitting(false) }]
          );
          await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
          return;
        }

        // Notification Permission (Android 13+ / API 33+)
        if (Platform.Version >= 33) {
          const hasNotifPermission = await PermissionsAndroid.check(
            PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS
          );

          if (!hasNotifPermission) {
            console.log("[Onboarding] Requesting POST_NOTIFICATIONS...");
            const notifResult = await PermissionsAndroid.request(
              PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS,
            );
            // U-P2-32: hasil request DULU diabaikan — ditolak pun aplikasi
            // lanjut diam-diam seolah notifikasi diizinkan. Sekarang
            // penolakan dicatat dan disampaikan jujur: lanjut TANPA
            // notifikasi, bukan pura-pura diizinkan. Notifikasi di sini
            // opsional (pemutaran tetap jalan), jadi penolakan tidak
            // menghentikan onboarding — user cukup mengetuk "Lanjutkan".
            if (notifResult !== PermissionsAndroid.RESULTS.GRANTED) {
              console.log(
                "[Onboarding] POST_NOTIFICATIONS ditolak — lanjut tanpa notifikasi.",
              );
              await new Promise<void>((resolve) => {
                Alert.alert(
                  "Notifikasi dimatikan",
                  "Izin notifikasi ditolak, jadi PristineAudio tidak akan menampilkan notifikasi pemutaran. Bisa diaktifkan lagi di Pengaturan sistem.",
                  [{ text: "Lanjutkan", onPress: () => resolve() }],
                );
              });
            }
          }
        }
      } else if (Platform.OS === "ios") {
        const { status: mediaStatus } = await MediaLibrary.requestPermissionsAsync();
        if (mediaStatus !== "granted") {
          Alert.alert(
            "Izin Diperlukan",
            "PristineAudio memerlukan izin akses ke Media Library kamu.",
            [{ text: "OK", onPress: () => setIsSubmitting(false) }]
          );
          await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
          return;
        }
      }

      console.log(`[Onboarding] Finishing with mode: ${selectedMode}`);

      // 🟢 2. Simpan Preferensi
      await AsyncStorage.setItem("audio_mode_preference", selectedMode);
      await AsyncStorage.setItem("has_onboarded", "true");

      // 🟢 3. Set Processing Mode + jalur exclusive (hanya bit-perfect)
      //
      // 🔥 FIX (2026-10-09): onboarding hanya mengirim mode PEMROSESAN
      // (setProcessingMode) tapi tidak pernah memanggil setAudioMode(). Mode
      // jalur (exclusive mode Oboe) tidak pernah dinyalakan saat pertama kali
      // user memilih bit-perfect di onboarding.
      //
      // Dampaknya: setelah onboarding, stream masih SharedMode → sampel lewat
      // AudioFlinger mixer (resample + gain) — bit-perfect hanya namanya.
      // Audio tetap berbunyi, jadi user tidak tahu kalau exclusive mati.
      // Log yang membuktikan: "[Onboarding] Finishing with mode: bit-perfect"
      // tapi tidak ada "💎 [AudioEngine] Stream: exclusive=..." — baris
      // "🚀 [AudioEngine] Exclusive Mode: ON" TIDAK bisa jadi bukti, karena
      // itu hanya mencatat yang DIMINTA, bukan yang diberikan (F3, 2026-11-16).
      //
      // setAudioMode() melakukan DUA hal sekaligus (lihat playerStore):
      //   1. setProcessingMode
      //   2. toggleExclusiveMode(true) untuk bit-perfect
      // Ini juga cara Settings mengganti mode (handleSelectMode), jadi
      // onboarding sekarang konsisten dengan Settings.
      //
      // J3-5: panggilan DSPPipeline.setProcessingMode() yang dulu ada di sini
      // DIHAPUS — redundan, karena setAudioMode() di bawah sudah memanggil
      // audioEngine.setProcessingMode(mode) yang sama (satu bridge call
      // mode-switch, bukan dua).
      await setAudioMode(selectedMode);

      // Success haptic feedback
      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);

      // 🟢 4. Navigasi ke Library
      navTimeout.current = setTimeout(() => {
        router.replace("/(drawer)/(tabs)/library");
      }, 100);
    } catch (error) {
      console.error("❌ [Onboarding] Error:", error);
      Alert.alert(
        "Setup Error",
        "Failed to complete setup. Please try again.",
        [{ text: "OK", onPress: () => setIsSubmitting(false) }],
      );
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    }
  };

  // U-P2-48: selama guard membaca `has_onboarded`, jangan tampilkan
  // kartu mode — deep link dari user yang sudah onboarded dialihkan ke
  // Library sebelum sempat berinteraksi.
  if (alreadyOnboarded === null) {
    return (
      <View
        style={[
          styles.container,
          styles.guardLoading,
          { backgroundColor: colors.background.primary },
        ]}
      >
        <ActivityIndicator size="large" color={colors.accent.primary} />
        <Text style={[styles.hintText, { color: colors.text.secondary }]}>
          Memuat...
        </Text>
      </View>
    );
  }

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: colors.background.primary,
          paddingTop: insets.top,
          paddingBottom: insets.bottom + 24,
          paddingLeft: insets.left,
          paddingRight: insets.right,
        },
      ]}
    >
      <View style={styles.header}>
        <Image
          source={require("../../assets/images/icon.png")}
          style={styles.logo}
          contentFit="contain"
        />
        <Text style={[styles.welcomeText, { color: colors.text.primary }]}>
          PristineAudio
        </Text>
        <Text style={[styles.subtitle, { color: colors.text.secondary }]}>
          Choose Your Audio Experience
        </Text>
      </View>

      <View style={styles.optionsContainer}>
        <ModeCard
          mode="bit-perfect"
          title="Bit-Perfect Mode"
          description="Output lossless tanpa DSP. Terbaik untuk USB DAC & High-Res Audio."
          icon="lock-closed"
          tags={MODE_TAGS["bit-perfect"]}
          isSelected={selectedMode === "bit-perfect"}
          onSelect={handleSelectMode}
          colors={colors}
        />

        <ModeCard
          mode="dsp"
          title="DSP Mode"
          description="EQ parametrik, bass, widener, reverb, convolver, dan koreksi headphone."
          icon="pulse"
          tags={MODE_TAGS["dsp"]}
          isSelected={selectedMode === "dsp"}
          onSelect={handleSelectMode}
          colors={colors}
        />

        <ModeCard
          mode="immersive"
          title="Solfeggio Mode"
          description="DSP + resonansi solfeggio, harmonic exciter, & spatial field."
          icon="planet"
          tags={MODE_TAGS["immersive"]}
          isSelected={selectedMode === "immersive"}
          onSelect={handleSelectMode}
          colors={colors}
        />
      </View>

      <View style={styles.footer}>
        {/* Tombol ini MENGIRIM IZIN setelah mode dipilih.
            Dulu tidak ada petunjuk apa pun bahwa menekan "Continue" akan
            memunculkan dialog izin media + notifikasi; user hanya melihat
            dialog sistem muncul tanpa penjelasan. Label sekarang menyebutkan
            apa langkah berikutnya. Tombol pill aksen mengikuti komponen
            Button Primary Penpot; teksnya memakai token onPrimary. */}
        <TouchableOpacity
          disabled={!selectedMode || isSubmitting}
          accessibilityRole="button"
          accessibilityLabel={
            isSubmitting
              ? "Menyiapkan"
              : selectedMode
                ? "Lanjut, lalu minta izin media dan notifikasi"
                : "Pilih mode dulu untuk melanjutkan"
          }
          accessibilityState={{ disabled: !selectedMode || isSubmitting }}
          style={[
            styles.nextButton,
            {
              backgroundColor:
                selectedMode && !isSubmitting
                  ? colors.accent.primary
                  : colors.background.tertiary,
            },
          ]}
          onPress={handleFinish}
        >
          <Text
            style={[
              styles.nextButtonText,
              {
                color:
                  selectedMode && !isSubmitting
                    ? colors.accent.onPrimary
                    : colors.text.disabled,
              },
            ]}
          >
            {isSubmitting ? "Menyiapkan..." : "Lanjut"}
          </Text>
        </TouchableOpacity>

        {selectedMode && !isSubmitting ? (
          <Text style={[styles.hintText, { color: colors.text.tertiary }]}>
            Langkah berikutnya: izin akses media &amp; notifikasi
          </Text>
        ) : !selectedMode ? (
          <Text style={[styles.hintText, { color: colors.text.tertiary }]}>
            Select a mode to continue
          </Text>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    alignItems: "center",
    paddingHorizontal: 16,
    marginTop: 32,
    marginBottom: 24,
  },
  logo: {
    width: 80,
    height: 80,
    marginBottom: 12,
    borderRadius: BASE_RADIUS.xl,
  },
  welcomeText: {
    fontFamily: FONT_FAMILY.displayBold,
    fontSize: 32,
    lineHeight: 40,
    textAlign: "center",
  },
  subtitle: {
    fontFamily: FONT_FAMILY.regular,
    fontSize: 16,
    lineHeight: 24,
    marginTop: 8,
    textAlign: "center",
  },
  optionsContainer: { flex: 1, paddingHorizontal: 16, gap: 16 },
  modeCard: {
    minHeight: 122,
    padding: 20,
    borderRadius: BASE_RADIUS.lg,
    flexDirection: "row",
    alignItems: "center",
  },
  iconCircle: {
    width: 48,
    height: 48,
    borderRadius: BASE_RADIUS.pill,
    justifyContent: "center",
    alignItems: "center",
  },
  cardContent: { flex: 1, marginLeft: 16, marginRight: 12 },
  cardTitle: {
    fontFamily: FONT_FAMILY.semiBold,
    fontSize: 20,
    lineHeight: 28,
    marginBottom: 4,
  },
  cardDescription: {
    fontFamily: FONT_FAMILY.regular,
    fontSize: 14,
    lineHeight: 20,
  },
  tag: {
    fontFamily: FONT_FAMILY.semiBold,
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 1,
    marginTop: 8,
  },
  selectedMark: {
    width: 24,
    height: 24,
    borderRadius: BASE_RADIUS.pill,
    borderWidth: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  footer: { paddingHorizontal: 16, paddingBottom: 8, alignItems: "center" },
  nextButton: {
    width: 168,
    height: 52,
    borderRadius: BASE_RADIUS.pill,
    justifyContent: "center",
    alignItems: "center",
  },
  nextButtonText: {
    fontFamily: FONT_FAMILY.semiBold,
    fontSize: 16,
    lineHeight: 24,
  },
  hintText: {
    fontFamily: FONT_FAMILY.regular,
    fontSize: 12,
    lineHeight: 16,
    marginTop: 12,
    textAlign: "center",
  },
  guardLoading: { justifyContent: "center", alignItems: "center", gap: 12 },
});
