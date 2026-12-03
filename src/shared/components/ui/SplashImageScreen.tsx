// shared/components/ui/SplashImageScreen.tsx
//
// Interstitial splash.png: gambar yang sama dengan splash native
// (app.json → expo-splash-screen → splash.png) ditampilkan lagi sebagai
// gambar in-app sesaat setelah splash native hilang, sebelum rute tampil.
// `contain` — bukan `cover`: splash.png potret 752×1376 dengan teks di
// atas ("Experience Pure Sound") dan bawah ("Curious Sheva"); `cover`
// di layar 360×800 akan memotong kedua teks itu.
//
// Latar disamakan persis dengan backgroundColor splash native di
// app.json (#040B13), bukan background tema: letterbox `contain` menyatu
// dengan gambar dan transisi dari splash native tidak meloncat warna
// saat tema aktif terang.
import React from "react";
import { View, StyleSheet } from "react-native";
import { Image } from "expo-image";

export default function SplashImageScreen() {
  return (
    <View style={styles.container}>
      <Image
        source={require("../../../../assets/images/splash.png")}
        style={styles.image}
        contentFit="contain"
        accessibilityLabel="Pristine Audio — Experience Pure Sound"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#040B13",
    justifyContent: "center",
    alignItems: "center",
  },
  image: { flex: 1, width: "100%" },
});
