// Tes properti sumber (bukan hitungan render — repo tanpa testing-library):
// layar Analyzer harus memenuhi prinsip render per-node:
// - poll bit-perfect / output tidak membangunkan pemakai saat nilainya diam
// - drag slider batas frekuensi hanya me-render ulang kartu spektrum
// - baris info memo
import { readFileSync } from "fs";
import { resolve } from "path";

const read = (rel: string) =>
  readFileSync(resolve(__dirname, rel), "utf8");

describe("analyzer node render", () => {
  test("useBitPerfectStatus: poll hanya setState bila ada field berubah", () => {
    const src = read(
      "../../../features/player/hooks/useBitPerfectStatus.ts",
    );
    expect(src).toContain("sameBitPerfectStatus");
    expect(src).toContain("setStatus((prev) =>");
    expect(src).toContain("sameBitPerfectStatus(prev, next) ? prev : next");
  });

  test("useAudioOutput: sync 3 detik hanya setState bila perangkat/status berubah", () => {
    // POLL-1: guard pindah dari hook ke audioOutputStore (satu poller
    // bersama); hook kini selector tipis.
    const src = read(
      "../../../features/hardware/store/audioOutputStore.ts",
    );
    expect(src).toContain("sameDevice");
    expect(src).toContain("sameStatus");
    expect(src).toContain(
      "sameStatus(prev.status, nextStatus) ? prev.status : nextStatus",
    );
    expect(src).toContain(
      "sameDevice(prev.currentDevice, nextDevice) ? prev.currentDevice : nextDevice",
    );
    // guard membandingkan semua field tampilan perangkat + status jalur
    expect(src).toContain("prev.sampleRate === next.sampleRate");
    expect(src).toContain("prev.rateHonored === next.rateHonored");
  });

  test("Analyzer: SpectrumCard memo + pemilik state freqMaxHz", () => {
    const src = read("../../../app/(drawer)/(tabs)/analyzer.tsx");
    expect(src).toContain("const SpectrumCard = memo(function SpectrumCard");
    expect(src).toContain("const [freqMaxHz, setFreqMaxHz]");
    // induk tidak lagi menyimpan freqMaxHz / menghitung effectiveFreqMax
    // (komentar penjelas dihapus dulu — yang diuji kodenya)
    const screenBody = src
      .slice(
        src.indexOf("export default function AnalyzerScreen"),
        src.indexOf("const SpectrumCard = memo"),
      )
      .replace(/\/\/.*$/gm, "")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    expect(screenBody).not.toContain("freqMaxHz");
    expect(screenBody).not.toContain("effectiveFreqMax");
    expect(screenBody).not.toContain("streamNyquist");
    // retry tetap useCallback stabil supaya memo kartu tidak batal
    expect(src).toContain("const handleRetrySession = useCallback");
    expect(src).toContain("onRetrySession={handleRetrySession}");
  });

  test("Analyzer: InfoRow memo", () => {
    const src = read("../../../app/(drawer)/(tabs)/analyzer.tsx");
    expect(src).toContain("const InfoRow = memo(");
  });

  test("Analyzer: langganan player per nilai, bukan seluruh store", () => {
    const src = read("../../../app/(drawer)/(tabs)/analyzer.tsx");
    expect(src).toContain(
      "usePlayerStore((state) => state.currentSong)",
    );
    expect(src).toContain(
      "usePlayerStore((state) => state.isPlaying)",
    );
    expect(src).toContain(
      "usePlayerStore((state) => state.audioSessionId)",
    );
    expect(src).not.toMatch(/usePlayerStore\(\);/);
    expect(src).not.toMatch(/const \{[^}]*\} = usePlayerStore\(\);/);
  });

  test("VS-12: langganan visualizer ikut isFocused (kedua komponen)", () => {
    // Bukan freezeOnBlur: hanya unsubscribe langganan FFT saat layar
    // tidak fokus; playback tidak disentuh; kembali fokus = re-subscribe.
    const analyzer = read(
      "../../../features/visualizer/components/AnalyzerSpectrum.tsx",
    );
    expect(analyzer).toContain(
      "isPlaying && audioSessionId && audioSessionId > 0 && isFocused;",
    );
    expect(analyzer).toContain(
      "}, [isPlaying, audioSessionId, barCount, isFocused]);",
    );
    const parametric = read(
      "../../../features/visualizer/components/ParametricSpectrumView.tsx",
    );
    expect(parametric).toContain(
      'import { useIsFocused } from "@react-navigation/native";',
    );
    expect(parametric).toContain("const isFocused = useIsFocused();");
    expect(parametric).toContain(
      "isPlaying && audioSessionId && audioSessionId > 0 && isFocused;",
    );
    expect(parametric).toContain(
      "}, [isPlaying, audioSessionId, barCount, isFocused]);",
    );
  });

  test("F1/F2 (item 27): Parametric suspend ikut fokus + Canvas tertunda sampai ready", () => {
    // F1: paritas dengan ITEM 6 Analyzer — suspend = AppState tidak
    // active ATAU tidak fokus (dulu AppState saja).
    // F2: Canvas baru di-render satu frame sesudah fokus (readyToDraw)
    // supaya surface native sudah attach (onset updateAndRelease #28
    // +0,6 dtk sesudah start).
    const parametric = read(
      "../../../features/visualizer/components/ParametricSpectrumView.tsx",
    );
    expect(parametric).toContain(
      'AppState.currentState !== "active" || !isFocused',
    );
    expect(parametric).toContain(
      "isSuspendedSV.value = !appActiveRef.current || !isFocused;",
    );
    expect(parametric).toContain("const [readyToDraw, setReadyToDraw]");
    expect(parametric).toContain("{readyToDraw && (");
  });

  test("F2b (log #29): Canvas lepas juga saat AppState background", () => {
    // Badai updateAndRelease 21/dtk saat background: route tetap
    // "fokus" di navigator, jadi gate fokus saja tidak melepas Canvas.
    // readyToDraw juga false bila AppState bukan active (dan bila
    // service belum Started — gate item 2).
    const parametric = read(
      "../../../features/visualizer/components/ParametricSpectrumView.tsx",
    );
    expect(parametric).toContain(
      "if (!isFocused || !appActive || !serviceStarted) {",
    );
    expect(parametric).toContain(
      "}, [isFocused, appActive, serviceStarted]);",
    );
  });

  test("Started gate (log #29, item 2): Canvas tahan sampai service Started", () => {
    // Onset gagal #29 di detik mount, sebelum service start — satu
    // frame sesudah fokus tidak cukup. Komponen melanggan kanal
    // setOnStartedChange service.
    const parametric = read(
      "../../../features/visualizer/components/ParametricSpectrumView.tsx",
    );
    expect(parametric).toContain(
      "const [serviceStarted, setServiceStarted] = useState(",
    );
    expect(parametric).toContain(
      "visualizerService.setOnStartedChange(setServiceStarted)",
    );
    const service = read(
      "../../../features/visualizer/services/VisualizerService.ts",
    );
    expect(service).toContain(
      "setOnStartedChange(handler: (started: boolean) => void)",
    );
  });

  test("Normalisasi bar ke kanvas (2026-12-02): puncak frame diskalakan, kanvas tetap 108", () => {
    // Inversi kanvas/bar: kanvas TETAP VISUALIZER_CANVAS_HEIGHT (108),
    // bar yang menyesuaikan — bukan kanvas yang dibesarkan tiap kali
    // bar pin (64→96→108). processedData menghitung target mentah +
    // puncak frame, lalu normalizeBarScale; jepit keras di 1,0 sebagai
    // satu-satunya penskala sudah tidak ada di jalur data nyata.
    const parametric = read(
      "../../../features/visualizer/components/ParametricSpectrumView.tsx",
    );
    expect(parametric).toContain("normalizeBarScale");
    expect(parametric).toContain("const scale = normalizeBarScale(frameMax)");
    expect(parametric).toContain("rawTargets[i] = target;");
    // Normalisasi di dalam useDerivedValue (worklet) — tanpa setState
    // per frame, tanpa render ulang screen.
    const derivedStart = parametric.indexOf(
      "const processedData = useDerivedValue",
    );
    const derived = parametric.slice(
      derivedStart,
      parametric.indexOf("useAnimatedReaction(", derivedStart),
    );
    expect(derived).toContain("normalizeBarScale(frameMax)");
    expect(derived).not.toContain("setHasRealDataState");
    // Kanvas tetap: tinggi dari konstanta layout, bukan dari data.
    const player = read("../../../app/player/index.tsx");
    expect(player).toContain("height={VISUALIZER_CANVAS_HEIGHT}");
    const layout = read(
      "../../../features/player/utils/playerLayout.ts",
    );
    expect(layout).toContain("VISUALIZER_CANVAS_HEIGHT = 108");
    expect(layout).toContain("PLAYER_CHROME_DP = 528");
  });

  test("F2b Analyzer (log #31): Canvas Analyzer juga ter-gate readyToDraw", () => {
    // Badai updateAndRelease() foreground 400× log #31: Canvas
    // Analyzer mount tanpa syarat (termasuk sebelum service start dan
    // saat tab tidak fokus) sementara Canvas Player sudah ter-gate —
    // dua surface hidup bersamaan. Gate yang sama dengan Parametric.
    const analyzer = read(
      "../../../features/visualizer/components/AnalyzerSpectrum.tsx",
    );
    expect(analyzer).toContain(
      "const [serviceStarted, setServiceStarted] = useState(",
    );
    expect(analyzer).toContain(
      "visualizerService.setOnStartedChange(setServiceStarted)",
    );
    expect(analyzer).toContain("const [readyToDraw, setReadyToDraw]");
    expect(analyzer).toContain("{readyToDraw && (");
    expect(analyzer).toContain(
      "if (!isFocused || !appActive || !serviceStarted) {",
    );
    expect(analyzer).toContain(
      "}, [isFocused, appActive, serviceStarted]);",
    );
    // Tab Analyzer tetap "rapi": tidak ada perubahan UI — Canvas
    // dibungkus gate saja, View luar tetap berukuran tetap.
    expect(analyzer).toContain(
      "<View style={{ width: contentWidth, height: barsHeight }}>",
    );
  });

  test("bit-perfect: visualizer tidak di-gate mode/exclusive", () => {
    // Tap FFT native hanya menyalin PCM final ke ring buffer dan
    // tidak mengubah output, jadi engine tidak boleh men-suspend
    // service saat exclusive/bit-perfect dan UI tidak boleh
    // menampilkan overlay "tidak tersedia di bit-perfect".
    const engine = read("../../../features/player/api/engine.ts");
    expect(engine).not.toContain("visualizerService.suspend");
    expect(engine).not.toContain("visualizerService.resume");
    const service = read(
      "../../../features/visualizer/services/VisualizerService.ts",
    );
    expect(service).not.toContain("setOnSuspendChange");
    expect(service).not.toContain("isSuspended");
    for (const rel of [
      "../../../features/visualizer/components/AnalyzerSpectrum.tsx",
      "../../../features/visualizer/components/ParametricSpectrumView.tsx",
    ]) {
      const src = read(rel);
      expect(src).not.toContain("Visualizer tidak tersedia di bit-perfect");
      expect(src).not.toContain("visualizerSuspended");
      // Gate anti-RNSkia tetap: fokus + foreground + service Started.
      expect(src).toContain(
        "if (!isFocused || !appActive || !serviceStarted) {",
      );
    }
  });

  test("satu canvas aktif: grafik EQ ikut gate fokus + foreground", () => {
    // Tab Equalizer tetap mount saat Player/Analyzer tampil; tanpa
    // gate ini Canvas grafik EQ hidup bersamaan dengan canvas
    // visualizer (dua surface Skia, satu tak terlihat).
    const graph = read("../../../features/equalizer/components/Graph.tsx");
    expect(graph).toContain("const isFocused = useIsFocused();");
    expect(graph).toContain("if (!isFocused || !appActive) {");
    expect(graph).toContain("{readyToDraw && (");
    expect(graph).toContain(
      "const raf = requestAnimationFrame(() => setReadyToDraw(true));",
    );
  });
});
