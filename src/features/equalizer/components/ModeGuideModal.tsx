import React, { memo, useCallback, useState } from "react";
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { BookOpen, ChevronRight, X } from "lucide-react-native";
import { useTheme } from "@/shared/context/ThemeContext";
import { FONT_FAMILY, BASE_RADIUS } from "@/shared/constants/themes/base";
import {
  getModeGuide,
  type ModeGuide,
} from "@/features/equalizer/api/modeGuides";
import { usePlayerStore } from "@/features/player/store/playerStore";

// Panduan per mode (Fase 4, 2026-12-04): tombol ringkas satu baris di
// layar Equalizer/Audio membuka edukasi mode aktif — DSP, Bit-Perfect,
// atau Solfeggio. Komponen ini hanya melanggan audioMode (render
// per-node): ganti mode hanya me-render ulang tombol/modal panduan,
// bukan layar; isi panduan statis dari api/modeGuides.

export const ModeGuideAccess = memo(function ModeGuideAccess() {
  const audioMode = usePlayerStore((s) => s.audioMode);
  const guide = getModeGuide(audioMode);
  const { theme } = useTheme();
  const colors = theme.colors;
  const spacing = theme.spacing;
  const [visible, setVisible] = useState(false);
  const open = useCallback(() => setVisible(true), []);
  const close = useCallback(() => setVisible(false), []);

  return (
    <>
      <TouchableOpacity
        onPress={open}
        accessibilityRole="button"
        accessibilityLabel={`Buka ${guide.title}: ${guide.hint}`}
        style={[
          styles.accessBtn,
          {
            backgroundColor: colors.background.secondary,
            borderColor: colors.border.medium,
            marginHorizontal: spacing.md,
            marginBottom: spacing.md,
            paddingHorizontal: spacing.md,
          },
        ]}
      >
        <BookOpen size={18} color={colors.accent.primary} />
        <View style={styles.accessText}>
          <Text style={[styles.accessTitle, { color: colors.text.primary }]}>
            {guide.title}
          </Text>
          <Text style={[styles.accessHint, { color: colors.text.secondary }]}>
            {guide.hint}
          </Text>
        </View>
        <ChevronRight size={18} color={colors.text.secondary} />
      </TouchableOpacity>
      <ModeGuideModal guide={guide} visible={visible} onClose={close} />
    </>
  );
});

interface ModeGuideModalProps {
  guide: ModeGuide;
  visible: boolean;
  onClose: () => void;
}

export const ModeGuideModal = memo(function ModeGuideModal({
  guide,
  visible,
  onClose,
}: ModeGuideModalProps) {
  const { theme } = useTheme();
  const colors = theme.colors;
  const spacing = theme.spacing;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <View style={styles.overlay}>
        <Pressable
          style={styles.overlayTap}
          onPress={onClose}
          accessibilityLabel={`Tutup ${guide.title}`}
        />
        <View
          style={[
            styles.sheet,
            {
              backgroundColor: colors.background.secondary,
              borderColor: colors.border.medium,
              paddingHorizontal: spacing.md,
            },
          ]}
        >
          <View style={styles.header}>
            <Text style={[styles.title, { color: colors.text.primary }]}>
              {guide.title}
            </Text>
            <TouchableOpacity
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel={`Tutup ${guide.title}`}
              style={styles.closeBtn}
            >
              <X size={20} color={colors.text.secondary} />
            </TouchableOpacity>
          </View>
          <ScrollView
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ paddingBottom: spacing.lg }}
          >
            <Text style={[styles.intro, { color: colors.text.secondary }]}>
              {guide.intro}
            </Text>

            {guide.sections.map((section) => (
              <View key={section.id} style={styles.section}>
                <Text
                  style={[
                    styles.sectionTitle,
                    { color: colors.accent.primary },
                  ]}
                >
                  {section.title}
                </Text>
                {section.items.map((item) => (
                  <View key={item.name} style={styles.item}>
                    <Text
                      style={[styles.itemName, { color: colors.text.primary }]}
                    >
                      {item.name}
                    </Text>
                    <Text
                      style={[
                        styles.itemDesc,
                        { color: colors.text.secondary },
                      ]}
                    >
                      {item.description}
                    </Text>
                  </View>
                ))}
              </View>
            ))}

            <View style={styles.section}>
              <Text
                style={[styles.sectionTitle, { color: colors.accent.primary }]}
              >
                {guide.examplesTitle}
              </Text>
              {guide.examples.map((example) => (
                <View key={example.title} style={styles.item}>
                  <Text
                    style={[styles.itemName, { color: colors.text.primary }]}
                  >
                    {example.title}
                  </Text>
                  <Text
                    style={[styles.itemDesc, { color: colors.text.secondary }]}
                  >
                    {example.recipe}
                  </Text>
                </View>
              ))}
            </View>

            <View style={styles.section}>
              <Text
                style={[styles.sectionTitle, { color: colors.accent.primary }]}
              >
                {guide.tipsTitle}
              </Text>
              {guide.tips.map((tip) => (
                <View key={tip} style={styles.tipRow}>
                  <Text
                    style={[styles.tipBullet, { color: colors.accent.primary }]}
                  >
                    •
                  </Text>
                  <Text
                    style={[
                      styles.itemDesc,
                      styles.tipText,
                      { color: colors.text.secondary },
                    ]}
                  >
                    {tip}
                  </Text>
                </View>
              ))}
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
});

const styles = StyleSheet.create({
  accessBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderWidth: 1,
    borderRadius: BASE_RADIUS.md,
    paddingVertical: 12,
    minHeight: 44,
  },
  accessText: {
    flex: 1,
  },
  accessTitle: {
    fontSize: 14,
    fontFamily: FONT_FAMILY.semiBold,
    lineHeight: 19,
  },
  accessHint: {
    fontSize: 12,
    fontFamily: FONT_FAMILY.regular,
    lineHeight: 16,
  },
  overlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.6)",
    justifyContent: "flex-end",
  },
  overlayTap: {
    flex: 1,
  },
  sheet: {
    maxHeight: "88%",
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderWidth: 1,
    paddingTop: 16,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 8,
  },
  title: {
    fontSize: 20,
    fontFamily: FONT_FAMILY.displayBold,
    lineHeight: 28,
  },
  closeBtn: {
    minWidth: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  intro: {
    fontSize: 13,
    fontFamily: FONT_FAMILY.regular,
    lineHeight: 19,
    marginBottom: 16,
  },
  section: {
    marginBottom: 20,
  },
  sectionTitle: {
    fontSize: 13,
    fontFamily: FONT_FAMILY.bold,
    letterSpacing: 0.5,
    lineHeight: 18,
    marginBottom: 10,
    textTransform: "uppercase",
  },
  item: {
    marginBottom: 12,
  },
  itemName: {
    fontSize: 14,
    fontFamily: FONT_FAMILY.semiBold,
    lineHeight: 19,
    marginBottom: 2,
  },
  itemDesc: {
    fontSize: 13,
    fontFamily: FONT_FAMILY.regular,
    lineHeight: 19,
  },
  tipRow: {
    flexDirection: "row",
    gap: 8,
    marginBottom: 8,
  },
  tipBullet: {
    fontSize: 13,
    lineHeight: 19,
  },
  tipText: {
    flex: 1,
  },
});
