// Panduan per mode audio (Fase 4, 2026-12-04): tiap mode punya
// edukasinya sendiri. DSP memakai isi dspGuide yang sudah ada;
// Bit-Perfect dan Solfeggio tidak lagi membuka panduan DSP.
// Modul murni supaya isi + pemetaan mode bisa diuji jest.

import type { AudioMode } from "@/features/player/store/playerStore";
import {
  DSP_GUIDE_EXAMPLES,
  DSP_GUIDE_QUICK_TIPS,
  DSP_GUIDE_SECTIONS,
  type DspGuideExample,
  type DspGuideSection,
} from "@/features/equalizer/api/dspGuide";

export interface ModeGuide {
  mode: AudioMode;
  /** Judul tombol akses + judul modal. */
  title: string;
  /** Satu baris petunjuk di bawah judul tombol. */
  hint: string;
  intro: string;
  sections: DspGuideSection[];
  examplesTitle: string;
  examples: DspGuideExample[];
  tipsTitle: string;
  tips: string[];
}

export const DSP_MODE_GUIDE: ModeGuide = {
  mode: "dsp",
  title: "Panduan DSP",
  hint: "Fungsi tiap efek, contoh pakai, dan quick tips",
  intro:
    "DSP mengubah suara sebelum sampai ke telinga. Tiap efek punya tugas sendiri — pakai seperlunya, bukan semuanya sekaligus.",
  sections: DSP_GUIDE_SECTIONS,
  examplesTitle: "Contoh Pakai",
  examples: DSP_GUIDE_EXAMPLES,
  tipsTitle: "Quick Tips",
  tips: DSP_GUIDE_QUICK_TIPS,
};

export const BIT_PERFECT_GUIDE: ModeGuide = {
  mode: "bit-perfect",
  title: "Panduan Bit-Perfect",
  hint: "PCM apa adanya, exclusive, USB Direct, dan batas DAC",
  intro:
    "Bit-Perfect adalah tujuan: PCM dari file sampai ke DAC tanpa diubah. Exclusive mode dan USB Direct adalah jalan menuju tujuan itu — bukan jaminan otomatis.",
  sections: [
    {
      id: "bp-syarat",
      title: "Syarat Bit-Perfect",
      items: [
        {
          name: "PCM tanpa diubah",
          description:
            "Sampel hasil decode dikirim apa adanya. App hanya memakai fade anti-klik sangat singkat saat mulai, berhenti, seek, dan resume.",
        },
        {
          name: "Sample rate dan bit depth sama",
          description:
            "Laju dan kedalaman bit output harus sama persis dengan file. File 96 kHz yang keluar 48 kHz sudah di-resample, jadi tidak bit-perfect.",
        },
        {
          name: "Tanpa pemrosesan",
          description:
            "Tidak boleh ada resampling, mixer, volume digital, EQ, koreksi headphone, retune, atau DSP lain di jalur sinyal.",
        },
      ],
    },
    {
      id: "bp-jalur",
      title: "Jalur ke DAC",
      items: [
        {
          name: "Exclusive mode (AAudio/MM...)",
          description:
            "Jalur AAudio exclusive — bila perangkat mendukung MMAP — meminta akses langsung supaya stream tidak dicampur mixer Android. Perangkat bisa menolaknya.",
        },
        {
          name: "USB Direct",
          description:
            "Backend USB audio (UAC2) yang mengirim PCM langsung ke DAC USB, melewati mixer Android. Jalur ini bergantung pada DAC dan izin USB.",
        },
        {
          name: "DAC saja tidak cukup",
          description:
            "Mencolok DAC tidak otomatis melewati mixer. Lewat jalur audio Android biasa, DAC tetap menerima hasil mixer/resampling; app harus memakai exclusive atau USB Direct.",
        },
        {
          name: "Gate dan batas DAC",
          description:
            "Setiap DAC punya batas sample rate dan bit depth. File di atas batas itu tidak bisa bit-perfect lewat DAC tersebut; menurunkannya berarti resampling/konversi.",
        },
      ],
    },
    {
      id: "bp-status",
      title: "Membaca Status",
      items: [
        {
          name: "Exclusive + laju sama",
          description:
            "Bit-perfect tercapai bila jalur langsung diterima dan laju stream sama dengan file. Keduanya harus benar.",
        },
        {
          name: "Fallback shared",
          description:
            "Bila exclusive ditolak, audio tetap berbunyi lewat mixer Android. Status ditampilkan jujur sebagai fallback shared — itu bukan bit-perfect.",
        },
        {
          name: "Laju berbeda",
          description:
            "Exclusive bisa diterima tetapi laju stream berbeda dari file. Itu berarti ada resampling, jadi klaim bit-perfect tetap gugur.",
        },
        {
          name: "Visualizer tetap boleh jalan",
          description:
            "Visualizer hanya menyalin PCM ke ring buffer untuk FFT (tap copy-only). Buffer output tidak diubah, jadi visualizer tidak merusak bit-perfect.",
        },
      ],
    },
  ],
  examplesTitle: "Contoh Keadaan",
  examples: [
    {
      title: "File 44,1 kHz, output 44,1 kHz exclusive",
      recipe: "Syarat jalur dan laju terpenuhi, tanpa DSP: ini bit-perfect.",
    },
    {
      title: "File 96 kHz, output 48 kHz",
      recipe:
        "Ada resampling 96 ke 48 kHz. Suara tetap bisa bagus, tetapi tidak bit-perfect.",
    },
    {
      title: "DAC USB lewat jalur Android biasa",
      recipe:
        "DAC menerima sinyal sesudah mixer Android. Tanpa exclusive/USB Direct, jangan klaim bit-perfect.",
    },
    {
      title: "Exclusive ditolak perangkat",
      recipe:
        "App jatuh ke fallback shared dan menampilkannya apa adanya. Musik tetap jalan, klaim bit-perfect tidak.",
    },
  ],
  tipsTitle: "Quick Tips",
  tips: [
    "Cek dua hal: jalur langsung diterima dan laju output sama dengan file.",
    "Bandingkan laju file dengan laju stream/hardware di kartu Jalur sinyal.",
    "DAC yang lebih mahal tidak otomatis bit-perfect — jalurnya yang menentukan.",
    "Kalau ingin EQ, koreksi headphone, atau retune, pindah ke DSP/Solfeggio; itu memang bukan bit-perfect.",
    "Status exclusive baru pasti saat musik memutar; saat pause yang tampil keadaan terakhir diketahui.",
  ],
};

export const SOLFEGGIO_GUIDE: ModeGuide = {
  mode: "immersive",
  title: "Panduan Solfeggio",
  hint: "Template resonansi, binaural, tuning, dan kontrol yang tetap berlaku",
  intro:
    "Solfeggio adalah mode resonansi dan denyut binaural. Ini bukan DSP umum dan bukan bit-perfect: suara memang diproses, tetapi dengan rantai yang berbeda.",
  sections: [
    {
      id: "sol-template",
      title: "Template Resonansi",
      items: [
        {
          name: "Template 396–963 Hz",
          description:
            "Template memilih frekuensi resonansi yang ditonjolkan pada musik: 396, 417, 528, 639, 741, 852, dan 963 Hz, masing-masing dengan intensitas awal.",
        },
        {
          name: "Off",
          description:
            "Off mematikan resonator, harmonic exciter, dan kedalaman spatial. Lebar stereo dan binaural tetap independen; memilih template atau menggeser frekuensi menghidupkannya lagi.",
        },
        {
          name: "Frekuensi kustom",
          description:
            "Slider frekuensi 100–2000 Hz membuat pilihan di luar template. Sesudah diubah dari template, keadaan aktif menjadi Kustom.",
        },
        {
          name: "Intensitas resonansi",
          description:
            "Slider ini mengatur kuat resonansi, exciter, dan kedalaman spatial. Ia tidak mengatur volume binaural.",
        },
      ],
    },
    {
      id: "sol-binaural",
      title: "Denyut Binaural",
      items: [
        {
          name: "Carrier dan beat",
          description:
            "Dua nada carrier sekitar 200 Hz dimainkan berbeda di telinga kiri dan kanan. Selisihnya adalah beat yang dirasakan: Delta 2,5, Theta 6, Alpha 10, Beta 18, atau Gamma 40 Hz.",
        },
        {
          name: "Intensitas binaural terpisah",
          description:
            "Volume denyut punya slider sendiri, terpisah dari intensitas resonansi. Resonansi bisa Off sementara binaural tetap jalan, dan sebaliknya.",
        },
        {
          name: "Butuh headphone/IEM/TWS",
          description:
            "Tiap telinga harus menerima nadanya sendiri. Di speaker, suara kedua kanal bercampur di udara dan cue binaural hilang.",
        },
      ],
    },
    {
      id: "sol-tetap-berlaku",
      title: "Yang Tetap Berlaku",
      items: [
        {
          name: "Tuning A=440 / A=432",
          description:
            "Tuning menggeser nada dasar tanpa mengubah tempo. A=440 adalah standar/default; A=432 tersedia sebagai preset. Tuning berlaku di Solfeggio dan DSP, mati di Bit-Perfect.",
        },
        {
          name: "Koreksi headphone",
          description:
            "Koreksi headphone tetap memproses di Solfeggio dengan switch yang sama seperti di DSP, dan mati di Bit-Perfect.",
        },
        {
          name: "Lebar stereo / widener",
          description:
            "Nilai widener dari DSP menggerakkan lebar spatial di Solfeggio. Off pada template tidak mematikan lebar stereo ini.",
        },
        {
          name: "Yang tidak berlaku",
          description:
            "EQ 10-band, bass boost, reverb, HRTF, dan master gain DSP tidak memproses di mode ini.",
        },
      ],
    },
    {
      id: "sol-beda-mode",
      title: "Beda dari Mode Lain",
      items: [
        {
          name: "Solfeggio vs DSP",
          description:
            "DSP adalah kotak efek umum untuk membentuk suara. Solfeggio fokus pada resonansi template, binaural, tuning, koreksi headphone, dan lebar spatial.",
        },
        {
          name: "Solfeggio vs Bit-Perfect",
          description:
            "Bit-Perfect mengirim PCM tanpa pemrosesan. Solfeggio sengaja mengubah sinyal, jadi tidak pernah bit-perfect.",
        },
      ],
    },
  ],
  examplesTitle: "Contoh Pakai",
  examples: [
    {
      title: "Resonansi saja",
      recipe:
        "Pilih template, atur intensitas resonansi secukupnya, binaural Mati.",
    },
    {
      title: "Binaural saja",
      recipe:
        "Template Off, pilih pita binaural, atur intensitas binaural sendiri, pakai headphone/IEM/TWS.",
    },
    {
      title: "Keduanya bersama",
      recipe:
        "Template aktif plus binaural aktif; seimbangkan dua slider intensitas secara terpisah.",
    },
    {
      title: "Tanpa resonansi dan binaural",
      recipe:
        "Template Off dan binaural Mati. Koreksi headphone, tuning, dan lebar stereo masih bisa berlaku.",
    },
  ],
  tipsTitle: "Quick Tips",
  tips: [
    "Mulai intensitas resonansi dan binaural dari rendah, naikkan satu per satu.",
    "Kalau denyut tidak terdengar, cek headphone dan slider intensitas binaural — bukan slider resonansi.",
    "Off hanya mematikan resonansi/exciter/kedalaman spatial; binaural dan lebar stereo tetap independen.",
    "Nama template adalah atribusi tradisional, bukan klaim medis atau penyembuhan.",
    "Butuh EQ/efek umum? Pindah ke DSP. Butuh PCM apa adanya? Pindah ke Bit-Perfect.",
  ],
};

export const MODE_GUIDES: Record<AudioMode, ModeGuide> = {
  dsp: DSP_MODE_GUIDE,
  "bit-perfect": BIT_PERFECT_GUIDE,
  immersive: SOLFEGGIO_GUIDE,
};

export function getModeGuide(mode: AudioMode): ModeGuide {
  return MODE_GUIDES[mode];
}
