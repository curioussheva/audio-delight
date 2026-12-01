// src/features/visualizer/services/VisualizerService.ts

import { AppState, AppStateStatus } from "react-native";
import type { SharedValue } from "react-native-reanimated";
import NativeVisualizerBridgeSpec from "../../../specs/NativeVisualizerBridge";
import { isDragActive } from "../../equalizer/api/dragState";
import {
  arraysCloseEnough,
  SPECTRUM_CHANGE_EPSILON,
} from "../api/analyzerSpectrum";

// ============================================================================
// Types
// ============================================================================

interface NativeVisualizerBridgeType {
  startVisualizer(audioSessionId: number): Promise<boolean>;
  stopVisualizer(): void;
  getFFTData(): Promise<number[]>;
}

interface VisualizerConfig {
  smoothingFactor?: number; // 0-1, default 0.3
  minDecibels?: number;     // informational, tidak dipakai native saat ini
  maxDecibels?: number;     // informational
  pollingIntervalMs?: number; // default 50 (E1 2026-11-19: 100 -> 50; FFT sudah di C++ sehingga beban bridge per tick turun — pembalikan eksperimen B 2026-11-13 yang menaikkan 50 -> 100 saat FFT masih di Kotlin)
}

// ============================================================================
// Module Resolution
// ============================================================================

const NativeVisualizerBridge = NativeVisualizerBridgeSpec as
  | NativeVisualizerBridgeType
  | undefined;

// ============================================================================
// Service Class
// ============================================================================

class VisualizerService {
  // Output targets — MULTI-SUBSCRIBER (2026-11-10).
  //
  // Sebelumnya hanya ada SATU slot (frequencyData ATAU dataCallback): komponen
  // yang terakhir memanggil setDataCallback()/initialize() menang, yang lain
  // berhenti menerima data tanpa pemberitahuan. Tiga layar memakai service
  // ini sekaligus (tab Analyzer + tab Visualizer + SpectogramView di player),
  // jadi satu slot selalu membuat salah satu beku — dan stop() dari satu
  // layar mematikan polling untuk semuanya. Sekarang setiap subscriber
  // terdaftar di Set dan semuanya menerima data yang sama; polling berhenti
  // hanya kalau sudah tidak ada subscriber sama sekali.
  private dataCallbacks = new Set<(data: number[]) => void>();
  private sharedValues = new Set<SharedValue<number[]>>();

  private appStateSubscription: ReturnType<
    typeof AppState.addEventListener
  > | null = null;

  private pollingTimer: ReturnType<typeof setInterval> | null = null;

  // J1-1 (Batch JS-1): penjaga overlap poll. Tanpa ini, tick setInterval yang
  // async bisa menumpuk kalau satu getFFTData() > interval polling (50 ms,
  // E1) — pola yang sama dengan _posInFlight di playerStore. Tick yang
  // datang saat poll masih jalan dilewati saja — data terbaru datang di
  // tick berikut.
  private pollInFlight = false;

  // Item 2 (2026-11-21): penanda skip drag. Selama drag aktif (flag
  // module-level dragState, ditulis gesture Band / VerticalSlider /
  // Graph), tick poll dilewati setiap tick genap — efektif 100 ms
  // (10 Hz), bukan beku total. Toggle dibalik tiap tick drag; saat drag
  // selesai, tick berikutnya langsung jalan lagi (50 ms penuh).
  private skipNextPollForDrag = false;

  // Status
  private isStarted: boolean = false;
  private isPaused: boolean = false;
  // VS-1: ditahan engine (masuk bit-perfect / exclusive) — native tidak
  // boleh jalan selama flag ini hidup, dari arah mana pun (engine,
  // AppState, start() susulan). Dicabut hanya oleh resume() engine
  // (keluar bit-perfect).
  private isSuspended: boolean = false;
  private lastSessionId: number = 0;
  private pendingSessionId: number = 0; // dipakai saat start() dipanggil sebelum target diset
  private retryCount: number = 0;
  private readonly maxRetries = 3;

  // Item 28 (2026-12-01): guard in-flight — `isStarted` baru true
  // SESUDAH `await startVisualizer()`, jadi dua pemanggil yang datang
  // dalam satu tick (efek komponen: subscribeSharedValue lalu start())
  // masing-masing lolos dan masuk `doStart` — dua "Started" 1 ms apart
  // (#28). Satu janji in-flight per sesi: pemanggil kedua menunggu
  // janji yang sama, bukan `doStart` kedua.
  private startingSessionId: number = 0;
  private startFlight: Promise<boolean> | null = null;

  /**
   * Berapa kali berturut-turut pembacaan data gagal.
   *
   * Dipakai untuk memisahkan "gagal sekali" dari "gagal terus". Kegagalan
   * sekali wajar (sesi audio baru dibuat, buffer belum terisi); kegagalan
   * terus berarti ada yang salah dan perlu dilaporkan - tapi hanya sekali,
   * karena polling berjalan 10x per detik.
   */
  private consecutiveFailures: number = 0;

  /**
   * Handler kegagalan polling FFT native — ADITIF (Set), sama seperti
   * data callback multi-subscriber.
   *
   * U-P2-27: kanal ini dulu SATU slot `private onError` tanpa setter
   * dan tanpa satu pun penugasan di seluruh `src` — komentarnya
   * mengklaim "Dilihat layar analyzer" padahal tidak ada layar yang
   * melihatnya, jadi kegagalan polling FFT native sunyi total di UI.
   * Sekarang ada setter publik dan dua konsumen: SpectrumAnalyzer
   * (tab Analyzer + Visualizer) dan SpectogramView (player).
   * Dipanggil sekali saat kegagalan pertama dalam satu rentetan
   * (consecutiveFailures === 1), bukan tiap frame polling.
   */
  private errorHandlers = new Set<(error: unknown) => void>();

  /**
   * Handler perubahan suspend (VS-1) — ADITIF, sama seperti errorHandlers.
   * Dipanggil dengan nilai flag terbaru tiap suspend()/resume()/stop()
   * yang mengubahnya; UI (Analyzer/Parametric) menampilkan "tidak
   * tersedia di bit-perfect" dari kanal ini.
   */
  private suspendHandlers = new Set<(suspended: boolean) => void>();

  /**
   * Handler perubahan started (log #29, item 2) — ADITIF, sama seperti
   * suspendHandlers. Dipanggil dengan nilai isStarted terbaru tiap
   * transisi start/pause/suspend/stop; UI (Parametric) menahan Canvas
   * sampai service benar-benar Started, bukan sekadar satu frame
   * sesudah fokus (onset gagal #29 di detik mount, sebelum start).
   * lastNotifiedStarted menahan notifikasi ganda saat nilai tidak
   * berubah (mis. doStart gagal — isStarted memang sudah false).
   */
  private startedHandlers = new Set<(started: boolean) => void>();
  private lastNotifiedStarted = false;

  /**
   * Daftarkan handler perubahan suspend. Mengembalikan unsubscribe.
   */
  setOnSuspendChange(handler: (suspended: boolean) => void): () => void {
    this.suspendHandlers.add(handler);
    return () => {
      this.suspendHandlers.delete(handler);
    };
  }

  private notifySuspendChange(): void {
    for (const handler of this.suspendHandlers) {
      try {
        handler(this.isSuspended);
      } catch {}
    }
  }

  /**
   * Daftarkan handler perubahan started. Mengembalikan unsubscribe.
   */
  setOnStartedChange(handler: (started: boolean) => void): () => void {
    this.startedHandlers.add(handler);
    return () => {
      this.startedHandlers.delete(handler);
    };
  }

  private notifyStartedChange(): void {
    if (this.lastNotifiedStarted === this.isStarted) return;
    this.lastNotifiedStarted = this.isStarted;
    for (const handler of this.startedHandlers) {
      try {
        handler(this.isStarted);
      } catch {}
    }
  }

  /**
   * Daftarkan handler kegagalan polling. Mengembalikan unsubscribe;
   * panggil saat komponen tidak butuh lagi (unmount).
   */
  setOnError(handler: (error: unknown) => void): () => void {
    this.errorHandlers.add(handler);
    return () => {
      this.errorHandlers.delete(handler);
    };
  }

  // Config
  private config: VisualizerConfig = {
    smoothingFactor: 0.3,
    minDecibels: -100,
    maxDecibels: -30,
    pollingIntervalMs: 50,
  };

  // Data smoothing
  private previousData: number[] | null = null;

  // ITEM 4 (2026-11-21): array terakhir yang di-fan-out ke subscriber.
  // handleFftData membandingkan smoothed dengan ini (epsilon) dan
  // melewati penulisan SharedValue + callback bila tidak berubah —
  // sunyi/jeda antar lagu tidak lagi membanjiri UI thread 20x/detik.
  private lastFannedOut: number[] | null = null;

  constructor() {
    this.setupAppStateListener();
  }

  // ============================================================================
  // Lifecycle Management
  // ============================================================================

  private setupAppStateListener() {
    this.cleanupAppStateListener();
    this.appStateSubscription = AppState.addEventListener(
      "change",
      this.handleAppStateChange,
    );
  }

  private cleanupAppStateListener() {
    if (this.appStateSubscription) {
      this.appStateSubscription.remove();
      this.appStateSubscription = null;
    }
  }

  private handleAppStateChange = (nextAppState: AppStateStatus) => {
    const isInactive =
      nextAppState === "inactive" || nextAppState === "background";
    const isActive = nextAppState === "active";

    if (isInactive && this.isStarted && !this.isPaused) {
      console.log(
        "[VisualizerService] Pausing due to app state:",
        nextAppState,
      );
      this.pause();
    } else if (
      isActive &&
      this.isPaused &&
      // VS-1: tahanan engine (bit-perfect) tidak boleh dicabut event
      // foreground — hanya resume() engine (keluar bit-perfect) yang
      // mencabutnya. Tanpa gate ini, kembali foreground saat masih
      // bit-perfect akan me-restart native yang sengaja dihentikan.
      !this.isSuspended &&
      this.lastSessionId !== 0
    ) {
      console.log("[VisualizerService] Resuming due to active state");
      this.resume();
    }
  };

  // ============================================================================
  // Public API — Setup output target
  // ============================================================================

  /**
   * Daftarkan callback penerima FFT data. ADITIF — memanggilnya dari dua
   * komponen TIDAK saling menimpa (beda dengan perilaku lama yang satu
   * slot). Mengembalikan fungsi unsubscribe; panggil saat komponen tidak
   * butuh data lagi (pause/unmount). Bila ada sesi yang tertunda dari
   * start() yang dipanggil sebelum ada subscriber, polling langsung
   * dimulai.
   */
  setDataCallback(
    callback: (data: number[]) => void,
    config?: Partial<VisualizerConfig>,
  ): () => void {
    if (typeof callback !== "function") {
      console.error(
        "[VisualizerService] setDataCallback() requires a function",
      );
      return () => {};
    }
    return this.subscribeDataCallback(callback, config);
  }

  subscribeDataCallback(
    callback: (data: number[]) => void,
    config?: Partial<VisualizerConfig>,
  ): () => void {
    if (config) this.config = { ...this.config, ...config };
    this.dataCallbacks.add(callback);
    this.maybeStartForSubscribers();
    return () => this.unsubscribeDataCallback(callback);
  }

  unsubscribeDataCallback(callback: (data: number[]) => void): void {
    if (this.dataCallbacks.delete(callback)) {
      this.maybeStopWhenIdle();
    }
  }

  /**
   * Daftarkan SharedValue Reanimated sebagai penerima data. Aditif, sama
   * seperti setDataCallback. Mengembalikan unsubscribe. (Tidak ada pemakai
   * saat ini — semua layar memakai setDataCallback — tapi kontraknya tetap
   * dijaga supaya tidak ada yang mengira mode SharedValue sudah mati.)
   */
  initialize(
    sharedValue: SharedValue<number[]>,
    config?: Partial<VisualizerConfig>,
  ): () => void {
    if (!sharedValue || typeof sharedValue.value === "undefined") {
      console.error("[VisualizerService] Invalid SharedValue provided");
      return () => {};
    }
    return this.subscribeSharedValue(sharedValue, config);
  }

  subscribeSharedValue(
    sharedValue: SharedValue<number[]>,
    config?: Partial<VisualizerConfig>,
  ): () => void {
    if (config) this.config = { ...this.config, ...config };
    this.sharedValues.add(sharedValue);
    this.maybeStartForSubscribers();
    return () => this.unsubscribeSharedValue(sharedValue);
  }

  unsubscribeSharedValue(sharedValue: SharedValue<number[]>): void {
    if (this.sharedValues.delete(sharedValue)) {
      this.maybeStopWhenIdle();
    }
  }

  /**
   * Satu-satunya pintu ke doStart — dipakai start(),
   * maybeStartForSubscribers(), dan resume(). Bila satu start untuk
   * sesi yang sama sudah meluncur, kembalikan janji yang sama.
   */
  private ensureStarted(sessionId: number): Promise<boolean> {
    if (this.isStarted && this.lastSessionId === sessionId) {
      return Promise.resolve(true);
    }
    if (this.startFlight && this.startingSessionId === sessionId) {
      return this.startFlight;
    }
    this.startingSessionId = sessionId;
    this.startFlight = this.doStart(sessionId).finally(() => {
      if (this.startingSessionId === sessionId) {
        this.startingSessionId = 0;
        this.startFlight = null;
      }
    });
    return this.startFlight;
  }

  /**
   * Mulai polling untuk subscriber yang baru mendaftar, bila ada sesi yang
   * tertunda dari start() yang dipanggil sebelum ada subscriber. (Hanya
   * pending — sesi yang sudah berjalan dihidupkan lagi lewat start().)
   */
  private maybeStartForSubscribers(): void {
    if (this.isStarted || this.isPaused || this.isSuspended) return;
    if (this.pendingSessionId <= 0) return;
    const sid = this.pendingSessionId;
    this.pendingSessionId = 0;
    this.ensureStarted(sid).catch(() => {});
  }

  /**
   * Hentikan polling kalau sudah tidak ada subscriber. Dipanggil tiap
   * unsubscribe. Sesi dipertahankan (lastSessionId) supaya subscribe +
   * start berikutnya bisa lanjut tanpa membuat sesi baru.
   */
  private maybeStopWhenIdle(): void {
    if (!this.isStarted) return;
    if (this.dataCallbacks.size > 0 || this.sharedValues.size > 0) return;
    this.isStarted = false;
    this.notifyStartedChange();
    this.stopPolling();
    this.stopNativeVisualizer();
  }

  // ============================================================================
  // Public API — Start/Stop
  // ============================================================================

  /**
   * Start visualizer dengan session ID.
   * Aman dipanggil sebelum setDataCallback()/initialize() — akan di-queue.
   */
  async start(sessionId: number = 0): Promise<boolean> {
    if (!NativeVisualizerBridge) {
      console.warn("[VisualizerService] Native module not available");
      return false;
    }

    if (sessionId <= 0) {
      console.warn("[VisualizerService] Invalid session ID:", sessionId);
      return false;
    }

    // VS-1: ditahan engine (bit-perfect) — jangan start native; sesi
    // dicatat supaya resume() engine menghidupkan sesi terbaru.
    if (this.isSuspended) {
      this.lastSessionId = sessionId;
      return false;
    }

    if (this.isStarted && this.lastSessionId === sessionId) {
      return true;
    }

    if (this.isStarted && this.lastSessionId !== sessionId) {
      this.stopNativeVisualizer();
      this.isStarted = false;
      this.notifyStartedChange();
    }

    this.lastSessionId = sessionId;
    this.isPaused = false;
    this.retryCount = 0;

    // Jika belum ada subscriber, simpan pending session ID — polling
    // dimulai saat subscriber pertama mendaftar (lihat
    // maybeStartForSubscribers).
    if (this.dataCallbacks.size === 0 && this.sharedValues.size === 0) {
      console.log(
        "[VisualizerService] Output target not set yet, queuing session",
        sessionId,
      );
      this.pendingSessionId = sessionId;
      return false;
    }

    return this.ensureStarted(sessionId);
  }

  private async doStart(sessionId: number): Promise<boolean> {
    try {
      const success = await NativeVisualizerBridge!.startVisualizer(sessionId);
      if (success) {
        this.isStarted = true;
        this.retryCount = 0;
        this.lastSessionId = sessionId;
        this.startPolling();
        console.log("[VisualizerService] Started for session", sessionId);
        this.notifyStartedChange();
        return true;
      }
      throw new Error("Native returned false");
    } catch (error) {
      this.isStarted = false;
      this.notifyStartedChange();

      if (this.retryCount < this.maxRetries) {
        this.retryCount++;
        console.log(
          `[VisualizerService] Retrying (${this.retryCount}/${this.maxRetries})...`,
        );
        await this.delay(100 * this.retryCount);
        return this.doStart(sessionId);
      }

      console.error("[VisualizerService] Start failed after retries:", error);
      return false;
    }
  }

  /**
   * Pause (stop native, tapi jangan hancurkan state)
   */
  pause(): void {
    if (!this.isStarted || this.isPaused) return;

    this.isPaused = true;
    this.isStarted = false;
    this.notifyStartedChange();
    this.stopPolling();
    this.stopNativeVisualizer();
    console.log("[VisualizerService] Paused");
  }

  /**
   * Suspend visualizer (VS-1): masuk bit-perfect / exclusive.
   *
   * Stream exclusive tidak bisa dibaca Visualizer — native dihentikan
   * LEWAT SERVICE (bukan lewat bridge dari engine), supaya state
   * service jujur: start(sesiSama) sesudahnya tidak lagi no-op (V-3),
   * polling 20 Hz berhenti (tidak lagi menembak native yang sudah
   * berhenti), dan resume() engine menghidupkan lagi sesi yang sama.
   * Idempotent; tidak mengubah langganan/subscriber maupun sesi.
   */
  suspend(): void {
    if (this.isSuspended) return;
    this.isSuspended = true;
    if (this.isStarted) {
      this.isStarted = false;
      this.notifyStartedChange();
      this.stopPolling();
      this.stopNativeVisualizer();
    }
    console.log("[VisualizerService] Suspended (bit-perfect)");
    this.notifySuspendChange();
  }

  /**
   * Resume dari pause (AppState) ATAU suspend (VS-1, bit-perfect).
   *
   * Satu pintu, dua pemanggil — dengan aturan: handler AppState
   * (foreground) hanya memanggil bila TIDAK suspended (di-gate di
   * call-site), jadi pemanggilan resume() selalu berarti "tahanan
   * engine sudah dicabut" atau "bukan tahanan engine". Engine
   * (keluar bit-perfect) memanggil untuk mencabut tahanan + start
   * ulang sesi yang diingat.
   *
   * Bila app masih background, start ditunda lewat flag pause —
   * handler AppState akan memanggil resume() lagi saat foreground
   * (flag suspend sudah bersih, jadi tidak terhalang).
   */
  async resume(): Promise<boolean> {
    const wasSuspended = this.isSuspended;
    this.isSuspended = false;
    if (wasSuspended) {
      this.notifySuspendChange();
    }

    if (!this.isPaused && !wasSuspended) {
      return this.isStarted;
    }

    if (this.lastSessionId === 0) {
      return false;
    }

    // (currentState undefined di test = anggap active.)
    if (
      AppState.currentState === "background" ||
      AppState.currentState === "inactive"
    ) {
      this.isPaused = true;
      return false;
    }

    // Belum ada subscriber — antre sesi seperti start(); polling jalan
    // saat subscriber pertama mendaftar (maybeStartForSubscribers).
    if (
      wasSuspended &&
      this.dataCallbacks.size === 0 &&
      this.sharedValues.size === 0
    ) {
      this.pendingSessionId = this.lastSessionId;
      return false;
    }

    // Item 28: resume juga lewat guard in-flight — resume pasca-
    // background tidak boleh balapan dengan efek komponen.
    const success = await this.ensureStarted(this.lastSessionId);
    if (success) {
      this.isPaused = false;
    }
    return success;
  }

  /**
   * Stop TOTAL (kill-switch global): hentikan polling + native, hapus sesi,
   * kirim array nol ke SEMUA subscriber.
   *
   * JANGAN dipakai untuk lifecycle satu layar — unsubscribe-lah, supaya layar
   * lain yang masih butuh data tidak ikut mati. Dipakai destroy() dan
   * pemakaian lama (useAudioAnalyzer, saat ini mati).
   */
  stop(): void {
    console.log("[VisualizerService] Stopping...");

    this.isStarted = false;
    this.notifyStartedChange();
    this.isPaused = false;
    // Item 28: kill-switch juga membersihkan janji in-flight — start
    // berikutnya untuk sesi yang sama harus `doStart` baru, bukan
    // janji lama yang sudah selesai (yang akan melaporkan true tanpa
    // pernah menyalakan polling).
    this.startingSessionId = 0;
    this.startFlight = null;
    // VS-1: kill-switch global juga mencabut tahanan suspend — stop()
    // berarti "tidak ada sesi lagi", bukan "tahan sementara".
    const wasSuspended = this.isSuspended;
    this.isSuspended = false;
    this.lastSessionId = 0;
    this.pendingSessionId = 0;
    this.retryCount = 0;
    this.previousData = null;
    this.lastFannedOut = null;
    // ITEM 4: stop() mengirim nol ke subscriber, jadi cache fan-out
    // harus ikut reset — kalau tidak, data pertama sesi berikut yang
    // kebetulan ≈ array lama akan dilewati padahal subscriber memegang
    // nol. (pause() TIDAK reset: subscriber tetap memegang nilai
    // terakhir, jadi perbandingan saat resume tetap valid.)

    this.stopPolling();
    this.stopNativeVisualizer();

    // Kirim nol ke semua subscriber supaya tidak ada yang menampilkan
    // data basi. Subscriber tetap terdaftar — start() berikutnya
    // melanjutkan ke mereka.
    const zeros = Array.from({ length: 128 }, () => 0);
    for (const sv of this.sharedValues) {
      sv.value = [...zeros];
    }
    for (const cb of this.dataCallbacks) {
      try {
        cb([...zeros]);
      } catch {}
    }

    if (wasSuspended) {
      this.notifySuspendChange();
    }
  }

  /**
   * Cleanup complete
   */
  destroy(): void {
    this.stop();
    this.cleanupAppStateListener();
    this.dataCallbacks.clear();
    this.sharedValues.clear();
    this.errorHandlers.clear();
    this.suspendHandlers.clear();
    this.startedHandlers.clear();
  }

  // ============================================================================
  // Polling Engine
  // ============================================================================

  private startPolling(): void {
    if (this.pollingTimer) return;

    const intervalMs = this.config.pollingIntervalMs ?? 50;
    this.pollingTimer = setInterval(async () => {
      if (!this.isStarted) return;
      // Item 2: selama drag aktif, lewati setiap tick genap (efektif
      // 100 ms). Interval normal tetap 50 ms, guard pollInFlight di
      // bawah tidak berubah.
      if (isDragActive()) {
        this.skipNextPollForDrag = !this.skipNextPollForDrag;
        if (this.skipNextPollForDrag) return;
      }
      // J1-1: jangan tumpuk — lewati tick kalau poll sebelumnya belum selesai.
      if (this.pollInFlight) return;
      this.pollInFlight = true;

      try {
        const data = await NativeVisualizerBridge?.getFFTData();
        if (data && Array.isArray(data)) {
          this.handleFftData(data);
          this.consecutiveFailures = 0;
        }
      } catch (error) {
        // Native sekarang menolak (reject) saat terjadi kegagalan nyata -
        // sebelumnya ia mengembalikan array kosong sehingga masalahnya tidak
        // terlihat. Log pertama saja, lalu naikkan hitungan supaya kesalahan
        // yang berulang tidak membanjiri log 10x per detik.
        this.consecutiveFailures++;
        if (this.consecutiveFailures === 1) {
          console.warn(
            "[VisualizerService] Gagal membaca data visualizer:",
            error,
          );
          for (const handler of this.errorHandlers) {
            try {
              handler(error);
            } catch {}
          }
        }
      } finally {
        this.pollInFlight = false;
      }
    }, intervalMs);
  }

  private stopPolling(): void {
    if (this.pollingTimer) {
      clearInterval(this.pollingTimer);
      this.pollingTimer = null;
    }
    // Item 2: episode polling baru mulai dari keadaan bersih — tick
    // drag pertama sesudah start (bila drag masih aktif) dilewati.
    this.skipNextPollForDrag = false;
  }

  // ============================================================================
  // Data Processing
  // ============================================================================

  private handleFftData = (data: number[]) => {
    if (!this.isStarted) return;

    if (!Array.isArray(data) || data.length !== 128) {
      console.warn("[VisualizerService] Invalid FFT data:", data?.length);
      return;
    }

    const smoothed = this.applySmoothing(data);

    // ITEM 4: data tidak berubah (dalam epsilon) -> lewati fan-out
    // tick ini. Perbandingan terhadap array TERAKHIR YANG DI-FAN-OUT
    // (bukan tick sebelumnya) supaya drift kumulatif tetap lolos
    // begitu melewati epsilon. Smoothing tetap jalan tiap tick
    // (previousData diperbarui di applySmoothing) sehingga nilai yang
    // akhirnya di-fan-out sudah benar; polling native juga tetap jalan
    // (getFFTData tetap dipanggil tiap tick).
    if (
      this.lastFannedOut &&
      arraysCloseEnough(
        this.lastFannedOut,
        smoothed,
        SPECTRUM_CHANGE_EPSILON,
      )
    ) {
      return;
    }
    this.lastFannedOut = smoothed;

    // Fan-out ke SEMUA subscriber (multi-subscriber, 2026-11-10).
    for (const sv of this.sharedValues) {
      sv.value = smoothed;
    }
    for (const cb of this.dataCallbacks) {
      try {
        cb(smoothed);
      } catch (e) {
        console.error("[VisualizerService] Data callback error:", e);
      }
    }
  };

  private applySmoothing(data: number[]): number[] {
    if (!this.previousData || this.previousData.length !== data.length) {
      this.previousData = [...data];
      return data;
    }

    const { smoothingFactor = 0.3 } = this.config;
    const smoothed = Array.from<number>({ length: data.length });

    for (let i = 0; i < data.length; i++) {
      smoothed[i] =
        this.previousData[i] * (1 - smoothingFactor) +
        data[i] * smoothingFactor;
    }

    this.previousData = smoothed;
    return smoothed;
  }

  // ============================================================================
  // Getters
  // ============================================================================

  getStatus(): {
    isStarted: boolean;
    isPaused: boolean;
    isSuspended: boolean;
    sessionId: number;
    isInitialized: boolean;
    subscriberCount: number;
  } {
    return {
      isStarted: this.isStarted,
      isPaused: this.isPaused,
      isSuspended: this.isSuspended,
      sessionId: this.lastSessionId,
      isInitialized:
        this.dataCallbacks.size > 0 || this.sharedValues.size > 0,
      subscriberCount: this.dataCallbacks.size + this.sharedValues.size,
    };
  }

  // ============================================================================
  // Helpers
  // ============================================================================

  private stopNativeVisualizer(): void {
    if (NativeVisualizerBridge) {
      try {
        NativeVisualizerBridge.stopVisualizer();
      } catch (e) {
        console.warn("[VisualizerService] Error stopping native:", e);
      }
    }
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}

// ============================================================================
// Export
// ============================================================================

export const visualizerService = new VisualizerService();
export default visualizerService;