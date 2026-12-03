// Panduan DSP untuk user (2026-12-03): isi murni, tanpa dependensi UI,
// supaya bisa diuji jest dan dipakai ulang. Bahasa Indonesia sederhana.
// Hanya menyebut efek yang benar-benar ada di app; bila efek ditambah /
// dihapus, perbarui daftar ini (tes dspGuide.test.ts mengunci cakupannya).

export interface DspGuideItem {
  name: string;
  description: string;
}

export interface DspGuideSection {
  id: string;
  title: string;
  items: DspGuideItem[];
}

export const DSP_GUIDE_SECTIONS: DspGuideSection[] = [
  {
    id: "nada-koreksi",
    title: "Nada & Koreksi",
    items: [
      {
        name: "EQ 10-band",
        description:
          "Mengatur keras-lembutnya tiap rentang nada, dari bass sampai treble. Naikkan sedikit saja — perubahan kecil biasanya sudah cukup.",
      },
      {
        name: "Koreksi headphone",
        description:
          "Preset yang meluruskan karakter headphone/IEM tertentu supaya suaranya lebih rata. Ini koreksi alat, bukan selera — nyalakan dulu sebelum menyetel EQ.",
      },
      {
        name: "Bass Boost",
        description:
          "Menambah bobot bass. Enak untuk lagu yang terasa tipis, tapi terlalu banyak membuat vokal tertutup.",
      },
    ],
  },
  {
    id: "ruang-stereo",
    title: "Ruang & Stereo",
    items: [
      {
        name: "Pelebar stereo (widener)",
        description:
          "Membuat panggung suara terasa lebih lebar. Bekerja di output stereo; di speaker HP mono efeknya tidak terdengar.",
      },
      {
        name: "HRTF — Virtual Speaker",
        description:
          "Menaruh suara seolah datang dari speaker di depan, bukan di dalam kepala. Khusus headphone/IEM/TWS.",
      },
      {
        name: "Crossfeed",
        description:
          "Mencampur sedikit kanal kiri ke kanan dan sebaliknya, seperti mendengar speaker. Mengurangi rasa lelah di headphone. Khusus headphone/IEM/TWS.",
      },
      {
        name: "Balance",
        description:
          "Menggeser suara ke kiri atau kanan. Berguna bila satu sisi terdengar lebih pelan.",
      },
    ],
  },
  {
    id: "gema-karakter",
    title: "Gema & Karakter (Reverb vs Convolver)",
    items: [
      {
        name: "Reverb",
        description:
          "Gema ruangan buatan: Ruang Kecil sampai Aula Besar dan Plate. Cepat dan ringan, cocok untuk rasa ruang umum.",
      },
      {
        name: "Convolver — preset Ruang",
        description:
          "Memakai rekaman karakter ruang asli (impulse response/IR), misalnya Phantom Room Studio/Live/Theater dan Chamber. Rasanya lebih nyata daripada reverb biasa, tapi lebih berat di prosesor.",
      },
      {
        name: "Convolver — preset Efek",
        description:
          "IR juga bisa meniru alat: Old Radio, TOA/Megaphone, Telepon, dan Guitar Cabinet. Suara sengaja dibuat sempit/berkarakter, seperti lewat alat itu.",
      },
      {
        name: "Wet / Mix",
        description:
          "Porsi suara efek (wet) dibanding suara asli (dry) pada convolver. Mulai dari rendah, naikkan pelan-pelan sampai pas.",
      },
    ],
  },
  {
    id: "dinamika-level",
    title: "Dinamika & Level",
    items: [
      {
        name: "Kompresor",
        description:
          "Meratakan bagian keras dan pelan: yang terlalu keras ditahan, yang pelan jadi lebih terdengar. Berguna untuk dengar malam hari, tapi berlebihan membuat musik terasa datar.",
      },
      {
        name: "Loudness compensation",
        description:
          "Saat volume kecil, telinga kurang peka ke bass dan treble. Fitur ini mengangkat keduanya supaya suara tetap penuh di volume pelan.",
      },
      {
        name: "ReplayGain",
        description:
          "Menyamakan volume antar lagu dari tag di file (diatur di Pengaturan). Lagu tanpa tag tidak diubah volumenya.",
      },
      {
        name: "Limiter",
        description:
          "Pengaman otomatis di ujung rantai DSP yang menahan puncak suara supaya tidak pecah (clipping). Kalau sering bekerja keras, suara jadi terdistorsi — turunkan gain/boost.",
      },
      {
        name: "Master gain",
        description:
          "Level akhir keseluruhan. Beri ruang napas (headroom): jangan mentok, apalagi bersamaan dengan boost lain.",
      },
    ],
  },
  {
    id: "filter-kanal",
    title: "Filter & Kanal",
    items: [
      {
        name: "High-pass / Low-pass",
        description:
          "High-pass memotong nada sangat rendah (misalnya gemuruh), low-pass memotong nada sangat tinggi (misalnya desis). Berguna membersihkan rekaman, bukan untuk harian.",
      },
      {
        name: "Mono downmix",
        description:
          "Menggabungkan stereo jadi mono. Berguna untuk speaker tunggal atau cek apakah lagu tetap enak di mono.",
      },
      {
        name: "Tukar kanal L/R, invert fasa, delay kanal",
        description:
          "Alat koreksi teknis: menukar kiri-kanan, membalik fasa, atau menunda satu kanal. Pakai hanya bila memang ada masalah kanal/fasa.",
      },
    ],
  },
  {
    id: "lainnya",
    title: "Lainnya",
    items: [
      {
        name: "Dither TPDF 16-bit",
        description:
          "Menambah noise sangat halus saat menurunkan ke 16-bit supaya detail pelan tidak kasar. Efeknya halus, untuk output 16-bit.",
      },
      {
        name: "Tuning (A=440 / A=432)",
        description:
          "Menggeser tinggi nada dasar lagu tanpa mengubah tempo. Berlaku di mode DSP dan Solfeggio.",
      },
      {
        name: "Solfeggio & denyut binaural",
        description:
          "Mode sendiri: resonansi pada frekuensi template (396–963 Hz) dan denyut binaural dua nada berbeda di tiap telinga. Binaural butuh headphone/IEM/TWS. Di mode ini EQ dan efek DSP mati.",
      },
      {
        name: "Bit-Perfect",
        description:
          "Mode tanpa pemrosesan: EQ dan semua DSP dimatikan supaya sinyal file dikirim apa adanya. Pakai bila ingin suara asli tanpa sentuhan.",
      },
    ],
  },
];

export interface DspGuideExample {
  title: string;
  recipe: string;
}

export const DSP_GUIDE_EXAMPLES: DspGuideExample[] = [
  {
    title: "Musik kamar yang hangat",
    recipe:
      "Koreksi headphone nyala, EQ datar, convolver Phantom Room Studio dengan wet/mix rendah. Reverb biasa matikan supaya ruangnya tidak dobel.",
  },
  {
    title: "Vokal lebih jelas",
    recipe:
      "Turunkan bass boost, naikkan sedikit band tengah-atas di EQ, pelebar stereo secukupnya. Hindari reverb/convolver besar yang menenggelamkan vokal.",
  },
  {
    title: "Dengar malam volume pelan",
    recipe:
      "Loudness compensation nyala, kompresor ringan, master gain rendah. Bagian pelan tetap terdengar tanpa ledakan di bagian keras.",
  },
  {
    title: "Speaker kecil",
    recipe:
      "Bass boost kecil saja (speaker kecil tidak sanggup bass besar), high-pass ringan untuk mengurangi gemuruh, mono bila speakernya tunggal.",
  },
  {
    title: "Efek khusus",
    recipe:
      "Convolver preset Efek: Old Radio untuk nuansa jadul, TOA/Megaphone untuk suara pengeras suara, Telepon untuk suara sempit, Guitar Cabinet untuk karakter ampli gitar. Wet/mix tinggi membuat efeknya makin terasa.",
  },
];

export const DSP_GUIDE_QUICK_TIPS: string[] = [
  "Korektif dulu, selera kemudian: nyalakan koreksi headphone dan ReplayGain sebelum menambah efek rasa.",
  "Ubah satu hal dalam satu waktu, lalu bandingkan nyala-mati (A/B). Kalau tidak terdengar bedanya, matikan saja.",
  "Jangan hidupkan semua efek sekaligus — level menumpuk, limiter bekerja keras, suara bisa pecah dan dinamika hilang.",
  "Hindari ruang dobel: reverb + convolver preset Ruang bersamaan biasanya membuat suara berlumpur. Pilih satu.",
  "Jaga headroom: sisakan ruang di master gain, jangan semua boost mentok.",
  "Wet/mix mulai dari rendah, naikkan pelan-pelan sampai efeknya terasa pas.",
  "Makin banyak efek hidup, makin besar beban prosesor dan baterai — convolver IR panjang yang paling berat.",
  "Mode Bit-Perfect mematikan semua DSP. Kalau efek terasa tidak bekerja, cek dulu mode yang aktif.",
];
