import React, { memo, useCallback } from "react";
import { StyleSheet, Switch, Text, View } from "react-native";
import Slider from "@react-native-community/slider";
import { useTheme } from "@/shared/context/ThemeContext";
import { FONT_FAMILY, BASE_RADIUS } from "@/shared/constants/themes/base";
import { useIsDSPDisabled } from "@/features/equalizer/hooks/useEqualizer";
import {
  useEqualizerStore,
  formatHighPassHz,
  formatLowPassHz,
  formatChannelDelayMs,
  CHANNEL_DELAY_MAX_MS,
  formatLoudnessStrength,
  formatConvolverWetMix,
  HIGH_PASS_MAX_HZ,
  LOW_PASS_MIN_HZ,
  LOW_PASS_MAX_HZ,
} from "@/features/equalizer/store/equalizerStore";

// Kontrol utilitas DSP (2026-12-02): tiap baris memo + langganan
// sempit ke potongan state-nya sendiri (prinsip render per-node).
// Semua di luar preset EQ, persist di equalizerStore, gate
// isEQEnabled + mode DSP (bit-perfect/Solfeggio beku).

interface UtilitySliderRowProps {
  label: string;
  value: number;
  formatted: string;
  min: number;
  max: number;
  step: number;
  disabled: boolean;
  onChange: (value: number) => void;
  onComplete: () => void;
}

export const UtilitySliderRow = memo(
  ({
    label,
    value,
    formatted,
    min,
    max,
    step,
    disabled,
    onChange,
    onComplete,
  }: UtilitySliderRowProps) => {
    const { theme } = useTheme();
    const colors = theme.colors;
    return (
      <View style={styles.row}>
        <View style={styles.labels}>
          <Text style={[styles.label, { color: colors.text.secondary }]}>
            {label}
          </Text>
          <Text style={[styles.value, { color: colors.text.primary }]}>
            {formatted}
          </Text>
        </View>
        <Slider
          style={styles.slider}
          minimumValue={min}
          maximumValue={max}
          step={step}
          value={value}
          onValueChange={onChange}
          onSlidingComplete={onComplete}
          minimumTrackTintColor={colors.accent.primary}
          maximumTrackTintColor={colors.background.tertiary}
          thumbTintColor={colors.accent.primary}
          disabled={disabled}
          accessibilityLabel={label}
          accessibilityRole="adjustable"
        />
      </View>
    );
  },
);

interface UtilityToggleRowProps {
  label: string;
  value: boolean;
  disabled: boolean;
  onChange: (value: boolean) => void;
}

export const UtilityToggleRow = memo(
  ({ label, value, disabled, onChange }: UtilityToggleRowProps) => {
    const { theme } = useTheme();
    const colors = theme.colors;
    return (
      <View style={styles.toggleRow}>
        <Text style={[styles.label, { color: colors.text.secondary }]}>
          {label}
        </Text>
        <Switch
          value={value}
          onValueChange={onChange}
          disabled={disabled}
          accessibilityLabel={label}
        />
      </View>
    );
  },
);

export const UtilityCard = memo(
  ({
    title,
    caption,
    children,
  }: {
    title: string;
    caption?: string;
    children: React.ReactNode;
  }) => {
    const { theme } = useTheme();
    const colors = theme.colors;
    const spacing = theme.spacing;
    return (
      <View
        style={[
          styles.card,
          {
            backgroundColor: colors.background.secondary,
            borderColor: colors.border.medium,
            padding: spacing.md,
          },
        ]}
      >
        <Text style={[styles.title, { color: colors.text.primary }]}>
          {title}
        </Text>
        {caption ? (
          <Text
            style={[styles.caption, { color: colors.text.secondary }]}
          >
            {caption}
          </Text>
        ) : null}
        {children}
      </View>
    );
  },
);

export const useUtilityDisabled = (): boolean => {
  const isEQEnabled = useEqualizerStore((s) => s.isEQEnabled);
  const isDSPDisabled = useIsDSPDisabled();
  return isDSPDisabled || !isEQEnabled;
};

export const DspFilterCard = memo(() => {
  const disabled = useUtilityDisabled();
  const highPassHz = useEqualizerStore((s) => s.highPassHz);
  const lowPassHz = useEqualizerStore((s) => s.lowPassHz);
  const setHighPassHz = useEqualizerStore((s) => s.setHighPassHz);
  const setLowPassHz = useEqualizerStore((s) => s.setLowPassHz);
  const flushUtilityDrag = useEqualizerStore((s) => s.flushUtilityDrag);
  const onHigh = useCallback(
    (v: number) => setHighPassHz(v),
    [setHighPassHz],
  );
  const onLow = useCallback(
    (v: number) => setLowPassHz(v),
    [setLowPassHz],
  );
  return (
    <UtilityCard
      title="FILTER"
      caption="High-pass membuang rumble, low-pass meredam desisi. Di luar preset."
    >
      <UtilitySliderRow
        label="HIGH-PASS"
        value={highPassHz}
        formatted={formatHighPassHz(highPassHz)}
        min={0}
        max={HIGH_PASS_MAX_HZ}
        step={5}
        disabled={disabled}
        onChange={onHigh}
        onComplete={flushUtilityDrag}
      />
      <UtilitySliderRow
        label="LOW-PASS"
        value={lowPassHz}
        formatted={formatLowPassHz(lowPassHz)}
        min={LOW_PASS_MIN_HZ}
        max={LOW_PASS_MAX_HZ}
        step={250}
        disabled={disabled}
        onChange={onLow}
        onComplete={flushUtilityDrag}
      />
    </UtilityCard>
  );
});

export const DspChannelCard = memo(() => {
  const disabled = useUtilityDisabled();
  const monoEnabled = useEqualizerStore((s) => s.monoEnabled);
  const setMonoEnabled = useEqualizerStore((s) => s.setMonoEnabled);
  const swapChannelsEnabled = useEqualizerStore(
    (s) => s.swapChannelsEnabled,
  );
  const setSwapChannelsEnabled = useEqualizerStore(
    (s) => s.setSwapChannelsEnabled,
  );
  const invertLeftEnabled = useEqualizerStore((s) => s.invertLeftEnabled);
  const invertRightEnabled = useEqualizerStore(
    (s) => s.invertRightEnabled,
  );
  const setInvertLeftEnabled = useEqualizerStore(
    (s) => s.setInvertLeftEnabled,
  );
  const setInvertRightEnabled = useEqualizerStore(
    (s) => s.setInvertRightEnabled,
  );
  const leftDelayMs = useEqualizerStore((s) => s.leftDelayMs);
  const rightDelayMs = useEqualizerStore((s) => s.rightDelayMs);
  const setLeftDelayMs = useEqualizerStore((s) => s.setLeftDelayMs);
  const setRightDelayMs = useEqualizerStore((s) => s.setRightDelayMs);
  const flushUtilityDrag = useEqualizerStore((s) => s.flushUtilityDrag);
  const onMono = useCallback(
    (v: boolean) => setMonoEnabled(v),
    [setMonoEnabled],
  );
  const onSwap = useCallback(
    (v: boolean) => setSwapChannelsEnabled(v),
    [setSwapChannelsEnabled],
  );
  const onInvertLeft = useCallback(
    (v: boolean) => setInvertLeftEnabled(v),
    [setInvertLeftEnabled],
  );
  const onInvertRight = useCallback(
    (v: boolean) => setInvertRightEnabled(v),
    [setInvertRightEnabled],
  );
  const onLeftDelay = useCallback(
    (v: number) => setLeftDelayMs(v),
    [setLeftDelayMs],
  );
  const onRightDelay = useCallback(
    (v: number) => setRightDelayMs(v),
    [setRightDelayMs],
  );
  return (
    <UtilityCard
      title="KANAL"
      caption="Utilitas kanal di luar preset. Mono diterapkan di akhir rantai spasial."
    >
      <UtilityToggleRow
        label="TUKAR KANAL L/R"
        value={swapChannelsEnabled}
        disabled={disabled}
        onChange={onSwap}
      />
      <UtilityToggleRow
        label="INVERT FASA KIRI"
        value={invertLeftEnabled}
        disabled={disabled}
        onChange={onInvertLeft}
      />
      <UtilityToggleRow
        label="INVERT FASA KANAN"
        value={invertRightEnabled}
        disabled={disabled}
        onChange={onInvertRight}
      />
      <UtilitySliderRow
        label="DELAY KIRI"
        value={leftDelayMs}
        formatted={formatChannelDelayMs(leftDelayMs)}
        min={0}
        max={CHANNEL_DELAY_MAX_MS}
        step={0.1}
        disabled={disabled}
        onChange={onLeftDelay}
        onComplete={flushUtilityDrag}
      />
      <UtilitySliderRow
        label="DELAY KANAN"
        value={rightDelayMs}
        formatted={formatChannelDelayMs(rightDelayMs)}
        min={0}
        max={CHANNEL_DELAY_MAX_MS}
        step={0.1}
        disabled={disabled}
        onChange={onRightDelay}
        onComplete={flushUtilityDrag}
      />
      <UtilityToggleRow
        label="MONO DOWNMIX"
        value={monoEnabled}
        disabled={disabled}
        onChange={onMono}
      />
    </UtilityCard>
  );
});

export const DspDynamicsCard = memo(() => {
  const disabled = useUtilityDisabled();
  const ditherEnabled = useEqualizerStore((s) => s.ditherEnabled);
  const setDitherEnabled = useEqualizerStore((s) => s.setDitherEnabled);
  const loudnessStrength = useEqualizerStore((s) => s.loudnessStrength);
  const setLoudnessStrength = useEqualizerStore(
    (s) => s.setLoudnessStrength,
  );
  const flushUtilityDrag = useEqualizerStore((s) => s.flushUtilityDrag);
  const compressorEnabled = useEqualizerStore((s) => s.compressorEnabled);
  const compressorThresholdDb = useEqualizerStore(
    (s) => s.compressorThresholdDb,
  );
  const compressorRatio = useEqualizerStore((s) => s.compressorRatio);
  const compressorAttackMs = useEqualizerStore(
    (s) => s.compressorAttackMs,
  );
  const compressorReleaseMs = useEqualizerStore(
    (s) => s.compressorReleaseMs,
  );
  const compressorKneeDb = useEqualizerStore((s) => s.compressorKneeDb);
  const compressorMakeupDb = useEqualizerStore(
    (s) => s.compressorMakeupDb,
  );
  const setCompressorEnabled = useEqualizerStore(
    (s) => s.setCompressorEnabled,
  );
  const setCompressorThresholdDb = useEqualizerStore(
    (s) => s.setCompressorThresholdDb,
  );
  const setCompressorRatio = useEqualizerStore(
    (s) => s.setCompressorRatio,
  );
  const setCompressorAttackMs = useEqualizerStore(
    (s) => s.setCompressorAttackMs,
  );
  const setCompressorReleaseMs = useEqualizerStore(
    (s) => s.setCompressorReleaseMs,
  );
  const setCompressorKneeDb = useEqualizerStore(
    (s) => s.setCompressorKneeDb,
  );
  const setCompressorMakeupDb = useEqualizerStore(
    (s) => s.setCompressorMakeupDb,
  );
  const onDither = useCallback(
    (v: boolean) => setDitherEnabled(v),
    [setDitherEnabled],
  );
  const onLoudness = useCallback(
    (v: number) => setLoudnessStrength(v),
    [setLoudnessStrength],
  );
  const onCompressor = useCallback(
    (v: boolean) => setCompressorEnabled(v),
    [setCompressorEnabled],
  );
  const onThreshold = useCallback(
    (v: number) => setCompressorThresholdDb(v),
    [setCompressorThresholdDb],
  );
  const onRatio = useCallback(
    (v: number) => setCompressorRatio(v),
    [setCompressorRatio],
  );
  const onAttack = useCallback(
    (v: number) => setCompressorAttackMs(v),
    [setCompressorAttackMs],
  );
  const onRelease = useCallback(
    (v: number) => setCompressorReleaseMs(v),
    [setCompressorReleaseMs],
  );
  const onKnee = useCallback(
    (v: number) => setCompressorKneeDb(v),
    [setCompressorKneeDb],
  );
  const onMakeup = useCallback(
    (v: number) => setCompressorMakeupDb(v),
    [setCompressorMakeupDb],
  );
  return (
    <UtilityCard
      title="DINAMIKA"
      caption="Di luar preset. Dither TPDF 16-bit diterapkan paling akhir."
    >
      <UtilitySliderRow
        label="LOUDNESS COMPENSATION"
        value={loudnessStrength}
        formatted={formatLoudnessStrength(loudnessStrength)}
        min={0}
        max={1}
        step={0.01}
        disabled={disabled}
        onChange={onLoudness}
        onComplete={flushUtilityDrag}
      />
      <UtilityToggleRow
        label="KOMPRESOR"
        value={compressorEnabled}
        disabled={disabled}
        onChange={onCompressor}
      />
      <UtilitySliderRow
        label="THRESHOLD"
        value={compressorThresholdDb}
        formatted={`${Math.round(compressorThresholdDb)} dB`}
        min={-36}
        max={0}
        step={1}
        disabled={disabled || !compressorEnabled}
        onChange={onThreshold}
        onComplete={flushUtilityDrag}
      />
      <UtilitySliderRow
        label="RATIO"
        value={compressorRatio}
        formatted={`${compressorRatio.toFixed(1)}:1`}
        min={1}
        max={20}
        step={0.5}
        disabled={disabled || !compressorEnabled}
        onChange={onRatio}
        onComplete={flushUtilityDrag}
      />
      <UtilitySliderRow
        label="ATTACK"
        value={compressorAttackMs}
        formatted={`${Math.round(compressorAttackMs)} ms`}
        min={1}
        max={100}
        step={1}
        disabled={disabled || !compressorEnabled}
        onChange={onAttack}
        onComplete={flushUtilityDrag}
      />
      <UtilitySliderRow
        label="RELEASE"
        value={compressorReleaseMs}
        formatted={`${Math.round(compressorReleaseMs)} ms`}
        min={50}
        max={1000}
        step={10}
        disabled={disabled || !compressorEnabled}
        onChange={onRelease}
        onComplete={flushUtilityDrag}
      />
      <UtilitySliderRow
        label="KNEE"
        value={compressorKneeDb}
        formatted={`${Math.round(compressorKneeDb)} dB`}
        min={0}
        max={24}
        step={1}
        disabled={disabled || !compressorEnabled}
        onChange={onKnee}
        onComplete={flushUtilityDrag}
      />
      <UtilitySliderRow
        label="MAKEUP GAIN"
        value={compressorMakeupDb}
        formatted={`+${compressorMakeupDb.toFixed(1)} dB`}
        min={0}
        max={12}
        step={0.5}
        disabled={disabled || !compressorEnabled}
        onChange={onMakeup}
        onComplete={flushUtilityDrag}
      />
      <UtilityToggleRow
        label="DITHER TPDF 16-BIT"
        value={ditherEnabled}
        disabled={disabled}
        onChange={onDither}
      />
    </UtilityCard>
  );
});

export const ConvolverWetMixSlider = memo(() => {
  const disabled = useUtilityDisabled();
  const convolverWetMix = useEqualizerStore((s) => s.convolverWetMix);
  const setConvolverWetMix = useEqualizerStore(
    (s) => s.setConvolverWetMix,
  );
  const flushUtilityDrag = useEqualizerStore((s) => s.flushUtilityDrag);
  const onChange = useCallback(
    (v: number) => setConvolverWetMix(v),
    [setConvolverWetMix],
  );
  return (
    <View style={{ paddingHorizontal: 16 }}>
      <UtilitySliderRow
        label="WET / MIX"
        value={convolverWetMix}
        formatted={formatConvolverWetMix(convolverWetMix)}
        min={0}
        max={1}
        step={0.01}
        disabled={disabled}
        onChange={onChange}
        onComplete={flushUtilityDrag}
      />
    </View>
  );
});

const styles = StyleSheet.create({
  card: {
    borderRadius: BASE_RADIUS.xl,
    borderWidth: 1,
  },
  title: {
    fontFamily: FONT_FAMILY.bold,
    fontSize: 11,
    letterSpacing: 1.5,
  },
  caption: {
    fontFamily: FONT_FAMILY.regular,
    fontSize: 11,
    marginTop: 4,
  },
  row: {
    marginTop: 12,
  },
  labels: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  label: {
    fontFamily: FONT_FAMILY.bold,
    fontSize: 10,
    letterSpacing: 1,
  },
  value: {
    fontFamily: FONT_FAMILY.bold,
    fontSize: 13,
  },
  slider: {
    flex: 1,
  },
  toggleRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    minHeight: 44,
    marginTop: 4,
  },
});
