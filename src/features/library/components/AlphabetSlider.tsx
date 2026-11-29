/**
 * src/features/library/components/AlphabetSlider.tsx
 *
 * Strip indeks alfabet (2026-11-30) — dipakai semua tab list Library
 * yang urutannya alfabetis. Strip vertikal A–Z + "#" di tepi kanan area
 * list (absolute, 24 dp — jangan ditumpuk tombol lain di bawahnya;
 * pemakai memberi paddingRight pada konten list bila barisnya punya
 * tombol di ujung kanan, mis. hati/durasi di tab Songs).
 *
 * Interaksi: ketuk huruf → onSelectLetter(huruf); geser jari → huruf di
 * bawah jari aktif (highlight) + onSelectLetter ter-throttle (maks 1× /
 * 90 ms, huruf terakhir selalu dieksekusi via trailing call). Huruf yang
 * tidak ada di indeks tampil redup — ketuknya tetap diteruskan ke
 * pemanggil (pemanggil yang memutuskan: clamp ke huruf terdekat, atau
 * loadMore dulu bila halaman belum termuat).
 *
 * Komponen ini TIDAK tahu soal daftar: pemanggil yang menghitung indeks
 * (buildAlphabetIndex) dan yang melakukan scroll (scrollToIndex).
 * onScrollToIndexFailed list ditangani helper di bawah — lompat jauh ke
 * indeks yang belum terukur gagal diam-diam tanpa handler ini.
 */

import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { PanResponder, StyleSheet, Text, View } from "react-native";

import { useTheme } from "@/shared/context/ThemeContext";
import { FONT_FAMILY } from "@/shared/constants/themes/base";
import {
  ALPHABET_LETTERS,
  type AlphabetIndex,
} from "@/features/library/utils/alphabetIndex";

// Jeda minimum antar lompat saat jari digeser — tanpa ini satu geseran
// cepat memicu puluhan scrollToIndex; dengan ini strip tetap mengikuti
// jari (huruf terakhir selalu dieksekusi via trailing call).
const DRAG_THROTTLE_MS = 90;

/** Subset API list yang dipakai slider — FlashList dan FlatList sama-sama cocok. */
export interface AlphabetScrollable {
  scrollToIndex: (params: {
    index: number;
    animated?: boolean;
    viewPosition?: number;
  }) => void;
  scrollToOffset: (params: { offset: number; animated?: boolean }) => void;
}

/**
 * Handler onScrollToIndexFailed bersama (FlashList + FlatList): lompat
 * ke offset perkiraan (rata-rata panjang item × indeks — untuk grid,
 * × nomor baris) lalu coba scrollToIndex sekali lagi sesudah layout.
 * Tanpa ini, lompat jauh ke indeks yang belum terukur gagal diam-diam
 * (daftar tidak bergerak, tanpa galat).
 */
export function createScrollToIndexFailedHandler(
  getList: () => AlphabetScrollable | null | undefined,
  numColumns = 1,
) {
  return (info: {
    index: number;
    highestMeasuredFrameIndex: number;
    averageItemLength: number;
  }) => {
    const list = getList();
    if (!list) return;
    const row =
      numColumns > 1 ? Math.floor(info.index / numColumns) : info.index;
    list.scrollToOffset({ offset: row * info.averageItemLength, animated: false });
    setTimeout(() => {
      getList()?.scrollToIndex({
        index: info.index,
        animated: false,
        viewPosition: 0,
      });
    }, 100);
  };
}

interface AlphabetSliderProps {
  index: AlphabetIndex;
  onSelectLetter: (letter: string) => void;
}

export const AlphabetSlider = memo(function AlphabetSlider({
  index,
  onSelectLetter,
}: AlphabetSliderProps) {
  const { theme } = useTheme();
  const { colors } = theme;
  const [activeLetter, setActiveLetter] = useState<string | null>(null);

  const containerRef = useRef<View>(null);
  const metricsRef = useRef({ pageY: 0, height: 1 });
  const lastLetterRef = useRef<string | null>(null);
  const lastFireRef = useRef(0);
  const pendingRef = useRef<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Ukur posisi layar strip — locationY event tidak bisa dipakai (relatif
  // ke anak Text yang tersentuh, bukan ke strip), jadi hitung dari pageY.
  const measure = useCallback(() => {
    containerRef.current?.measure((_x, _y, _w, h, _pageX, pageY) => {
      metricsRef.current = { pageY, height: h || 1 };
    });
  }, []);

  const fireLetter = useCallback(
    (letter: string) => {
      lastLetterRef.current = letter;
      lastFireRef.current = Date.now();
      setActiveLetter(letter);
      onSelectLetter(letter);
    },
    [onSelectLetter],
  );

  const letterAtPageY = useCallback((pageY: number): string => {
    const { pageY: top, height } = metricsRef.current;
    const y = pageY - top;
    const idx = Math.max(
      0,
      Math.min(
        ALPHABET_LETTERS.length - 1,
        Math.floor((y / height) * ALPHABET_LETTERS.length),
      ),
    );
    return ALPHABET_LETTERS[idx];
  }, []);

  const handleTouch = useCallback(
    (pageY: number) => {
      const letter = letterAtPageY(pageY);
      if (letter === lastLetterRef.current) return;
      const now = Date.now();
      if (now - lastFireRef.current >= DRAG_THROTTLE_MS) {
        if (timerRef.current) {
          clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        pendingRef.current = null;
        fireLetter(letter);
        return;
      }
      if (pendingRef.current !== letter) {
        pendingRef.current = letter;
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          const pending = pendingRef.current;
          pendingRef.current = null;
          if (pending) fireLetter(pending);
        }, DRAG_THROTTLE_MS);
      }
    },
    [letterAtPageY, fireLetter],
  );

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: (evt) => {
          measure();
          handleTouch(evt.nativeEvent.pageY);
        },
        onPanResponderMove: (evt) => {
          handleTouch(evt.nativeEvent.pageY);
        },
        onPanResponderRelease: () => {
          if (timerRef.current) {
            clearTimeout(timerRef.current);
            timerRef.current = null;
          }
          const pending = pendingRef.current;
          pendingRef.current = null;
          if (pending) fireLetter(pending);
          setActiveLetter(null);
          lastLetterRef.current = null;
        },
        onPanResponderTerminate: () => {
          if (timerRef.current) {
            clearTimeout(timerRef.current);
            timerRef.current = null;
          }
          pendingRef.current = null;
          setActiveLetter(null);
          lastLetterRef.current = null;
        },
      }),
    [handleTouch, measure, fireLetter],
  );

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    [],
  );

  return (
    <View
      ref={containerRef}
      onLayout={measure}
      style={styles.strip}
      {...panResponder.panHandlers}
      accessibilityRole="adjustable"
      accessibilityLabel="Indeks alfabet"
    >
      {ALPHABET_LETTERS.map((letter) => {
        const available = index.map[letter] !== undefined;
        const active = letter === activeLetter;
        return (
          <View key={letter} style={styles.letterCell}>
            <Text
              style={[
                styles.letter,
                {
                  color: available
                    ? colors.text.tertiary
                    : colors.text.disabled,
                  opacity: available ? 1 : 0.45,
                },
                active && {
                  color: colors.primary[500],
                  fontFamily: FONT_FAMILY.bold,
                  fontSize: 12,
                },
              ]}
            >
              {letter}
            </Text>
          </View>
        );
      })}
    </View>
  );
});

const styles = StyleSheet.create({
  strip: {
    position: "absolute",
    right: 0,
    top: 0,
    bottom: 0,
    width: 24,
    zIndex: 2,
  },
  letterCell: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  letter: {
    fontSize: 10,
    fontFamily: FONT_FAMILY.medium,
    textAlign: "center",
  },
});
