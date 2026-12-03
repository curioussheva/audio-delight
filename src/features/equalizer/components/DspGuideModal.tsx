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
  DSP_GUIDE_EXAMPLES,
  DSP_GUIDE_QUICK_TIPS,
  DSP_GUIDE_SECTIONS,
} from "@/features/equalizer/api/dspGuide";

// Panduan DSP (2026-12-03): tombol ringkas satu baris di layar
// Equalizer/Audio membuka modal panduan yang bisa di-scroll. State
// buka/tutup dimiliki komponen ini sendiri (render per-node): membuka
// panduan tidak me-render ulang layar, dan panduan tidak melanggan
// store DSP apa pun — isinya statis dari api/dspGuide.

export const DspGuideAccess = memo(function DspGuideAccess() {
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
        accessibilityLabel="Buka panduan DSP: fungsi efek dan quick tips"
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
          <Text
            style={[styles.accessTitle, { color: colors.text.primary }]}
          >
            Panduan DSP
          </Text>
          <Text
            style={[styles.accessHint, { color: colors.text.secondary }]}
          >
            Fungsi tiap efek, contoh pakai, dan quick tips
          </Text>
        </View>
        <ChevronRight size={18} color={colors.text.secondary} />
      </TouchableOpacity>
      <DspGuideModal visible={visible} onClose={close} />
    </>
  );
});

interface DspGuideModalProps {
  visible: boolean;
  onClose: () => void;
}

export const DspGuideModal = memo(function DspGuideModal({
  visible,
  onClose,
}: DspGuideModalProps) {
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
          accessibilityLabel="Tutup panduan DSP"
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
              Panduan DSP
            </Text>
            <TouchableOpacity
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel="Tutup panduan DSP"
              style={styles.closeBtn}
            >
              <X size={20} color={colors.text.secondary} />
            </TouchableOpacity>
          </View>
          <ScrollView
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ paddingBottom: spacing.lg }}
          >
            <Text
              style={[styles.intro, { color: colors.text.secondary }]}
            >
              DSP mengubah suara sebelum sampai ke telinga. Tiap efek punya
              tugas sendiri — pakai seperlunya, bukan semuanya sekaligus.
            </Text>

            {DSP_GUIDE_SECTIONS.map((section) => (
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
                      style={[
                        styles.itemName,
                        { color: colors.text.primary },
                      ]}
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
                style={[
                  styles.sectionTitle,
                  { color: colors.accent.primary },
                ]}
              >
                Contoh Pakai
              </Text>
              {DSP_GUIDE_EXAMPLES.map((example) => (
                <View key={example.title} style={styles.item}>
                  <Text
                    style={[
                      styles.itemName,
                      { color: colors.text.primary },
                    ]}
                  >
                    {example.title}
                  </Text>
                  <Text
                    style={[
                      styles.itemDesc,
                      { color: colors.text.secondary },
                    ]}
                  >
                    {example.recipe}
                  </Text>
                </View>
              ))}
            </View>

            <View style={styles.section}>
              <Text
                style={[
                  styles.sectionTitle,
                  { color: colors.accent.primary },
                ]}
              >
                Quick Tips
              </Text>
              {DSP_GUIDE_QUICK_TIPS.map((tip) => (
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
