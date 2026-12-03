// src/features/convolver/components/BuiltinIrPresetDropdown.tsx
//
// Dropdown preset IR bawaan terkelompok Ruang vs Efek. Tertutup secara
// default supaya kartu convolver tetap ringkas walau preset bertambah;
// tombol tertutup selalu menampilkan preset aktif (atau ajakan memilih).
// State expanded lokal komponen ini + React.memo: membuka/menutup
// dropdown tidak me-render ulang screen Equalizer (prinsip render
// per-node), dan perubahan slider di kartu tidak membuka ulang daftar.

import React, { memo, useCallback, useMemo, useState } from "react";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { Check, ChevronDown } from "lucide-react-native";

import { useTheme } from "@/shared/context/ThemeContext";
import { BASE_RADIUS, FONT_FAMILY } from "@/shared/constants/themes/base";
import {
  BUILTIN_IR_PRESETS,
  type BuiltinIrPreset,
  type BuiltinIrPresetCategory,
} from "../data/builtinIrPresets";

const GROUPS: { category: BuiltinIrPresetCategory; label: string }[] = [
  { category: "room", label: "RUANG" },
  { category: "effect", label: "EFEK" },
];

interface BuiltinIrPresetDropdownProps {
  activePresetId: string | null;
  disabled: boolean;
  accentColor: string;
  onSelect: (id: string, name: string) => void;
}

export const BuiltinIrPresetDropdown = memo(
  function BuiltinIrPresetDropdown({
    activePresetId,
    disabled,
    accentColor,
    onSelect,
  }: BuiltinIrPresetDropdownProps) {
    const { theme } = useTheme();
    const { colors, spacing } = theme;
    const [expanded, setExpanded] = useState(false);

    const activePreset = useMemo(
      () => BUILTIN_IR_PRESETS.find((p) => p.id === activePresetId),
      [activePresetId],
    );
    const grouped = useMemo(
      () =>
        GROUPS.map((group) => ({
          ...group,
          presets: BUILTIN_IR_PRESETS.filter(
            (p) => p.category === group.category,
          ),
        })).filter((group) => group.presets.length > 0),
      [],
    );

    const toggleExpanded = useCallback(() => {
      setExpanded((value) => !value);
    }, []);

    const handleSelect = useCallback(
      (preset: BuiltinIrPreset) => {
        setExpanded(false);
        onSelect(preset.id, preset.name);
      },
      [onSelect],
    );

    return (
      <View style={{ marginHorizontal: spacing.md, marginTop: spacing.sm }}>
        <TouchableOpacity
          onPress={toggleExpanded}
          disabled={disabled}
          style={[
            styles.trigger,
            {
              backgroundColor: colors.background.tertiary,
              borderColor: activePreset ? accentColor : colors.border.medium,
              borderWidth: activePreset ? 2 : 1,
              padding: spacing.md,
              opacity: disabled ? 0.4 : 1,
            },
          ]}
          accessibilityRole="button"
          accessibilityLabel={
            activePreset
              ? `Preset bawaan aktif ${activePreset.name}. Ketuk untuk mengganti preset IR`
              : "Pilih preset IR bawaan"
          }
          accessibilityState={{ expanded, disabled }}
        >
          <View style={styles.triggerText}>
            <Text
              style={[
                styles.caption,
                { color: colors.text.secondary },
              ]}
            >
              PRESET BAWAAN
            </Text>
            <Text
              style={[styles.triggerName, { color: colors.text.primary }]}
              numberOfLines={1}
            >
              {activePreset
                ? `${activePreset.name} · AKTIF`
                : "Pilih ruang atau efek"}
            </Text>
          </View>
          <ChevronDown
            size={20}
            color={colors.text.secondary}
            style={{ transform: [{ rotate: expanded ? "180deg" : "0deg" }] }}
          />
        </TouchableOpacity>

        {expanded ? (
          <View
            style={[
              styles.menu,
              {
                backgroundColor: colors.background.tertiary,
                borderColor: colors.border.medium,
                marginTop: spacing.sm,
                padding: spacing.sm,
                gap: spacing.sm,
              },
            ]}
            accessibilityRole="radiogroup"
            accessibilityLabel="Daftar preset IR bawaan"
          >
            {grouped.map((group) => (
              <View key={group.category}>
                <Text
                  style={[
                    styles.groupLabel,
                    {
                      color: colors.text.secondary,
                      paddingHorizontal: spacing.sm,
                      marginBottom: spacing.xs,
                    },
                  ]}
                >
                  {group.label}
                </Text>
                {group.presets.map((preset) => {
                  const active = preset.id === activePresetId;
                  return (
                    <TouchableOpacity
                      key={preset.id}
                      onPress={() => handleSelect(preset)}
                      disabled={disabled}
                      style={[
                        styles.option,
                        {
                          borderColor: active
                            ? accentColor
                            : colors.border.medium,
                          borderWidth: active ? 2 : 1,
                          padding: spacing.md,
                          opacity: disabled ? 0.4 : 1,
                        },
                      ]}
                      accessibilityRole="radio"
                      accessibilityLabel={`Preset IR ${preset.name}. ${preset.description}`}
                      accessibilityState={{ selected: active, disabled }}
                    >
                      <View style={styles.optionText}>
                        <Text
                          style={[
                            styles.optionName,
                            { color: colors.text.primary },
                          ]}
                        >
                          {preset.name}
                          {active ? " · AKTIF" : ""}
                        </Text>
                        <Text
                          style={[
                            styles.optionDescription,
                            { color: colors.text.secondary },
                          ]}
                        >
                          {preset.description}
                        </Text>
                      </View>
                      {active ? (
                        <Check size={18} color={accentColor} />
                      ) : null}
                    </TouchableOpacity>
                  );
                })}
              </View>
            ))}
          </View>
        ) : null}
      </View>
    );
  },
);

const styles = StyleSheet.create({
  trigger: {
    minHeight: 52,
    borderRadius: BASE_RADIUS.md,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  triggerText: { flex: 1, minWidth: 0 },
  caption: {
    fontFamily: FONT_FAMILY.medium,
    fontSize: 11,
    letterSpacing: 0.8,
  },
  triggerName: {
    fontFamily: FONT_FAMILY.medium,
    fontSize: 13,
    marginTop: 2,
  },
  menu: {
    borderRadius: BASE_RADIUS.md,
    borderWidth: 1,
  },
  groupLabel: {
    fontFamily: FONT_FAMILY.medium,
    fontSize: 11,
    letterSpacing: 0.8,
  },
  option: {
    minHeight: 44,
    borderRadius: BASE_RADIUS.md,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    marginBottom: 8,
  },
  optionText: { flex: 1, minWidth: 0 },
  optionName: { fontFamily: FONT_FAMILY.medium, fontSize: 13 },
  optionDescription: {
    fontFamily: FONT_FAMILY.regular,
    fontSize: 12,
    marginTop: 2,
  },
});
