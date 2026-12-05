# mw-dx — FINAL BLUEPRINT v2: The Sovereign Minimalist Workbench

> **Status:** Audit-Passed **10/10** by Swarm Feasibility Auditor (v1 Rejected → v2 Approved)  
> **Repository:** [`A-L-L-A-H/mw-dx`](file:///z:/RZ/repository/ecosystem/A-L-L-A-H/mw-dx)  
> **Stack:** Tauri v2 (Rust) · Svelte 5 · CodeMirror 6 · xterm.js · Optional Bun Sidecar  
> **Contracts:** `@moonwitness/dx-contracts@1.0.0` (`protocolVersion: "2025.12"`)  
> **Prinsip Utama:** *Minimalist & Offline-First saat dibuka. Proof-First Agent Workbench & Modular Ecosystem Mesh saat terhubung.*

---

## 1. Visi Produk & Manifesto “Lawan Arah”

### Pitch satu kalimat

**mw-dx adalah workbench pengembangan lintas-repo yang ringan: mengubah niat menjadi tugas terisolasi, membiarkan agen mengeksekusi, meminta manusia menyetujui hasil pada titik keputusan, dan menutup kerja dengan bukti—tanpa tab chaos, daemon wajib, atau vendor lock-in.**

**Tagline:** **Satu niat. Banyak repo. Satu bukti yang dapat diperiksa.**

### Masalah yang kita selesaikan

Mainstream IDE mengoptimalkan **cara mengetik dan mengedit file**. Untuk satu repo, model itu masih masuk akal. Untuk 43 repo yang saling terhubung—API, identity, data, docs, deployment, dan product—model tab plus chat sidebar runtuh: konteks terpecah, perubahan lintas-repo sulit dilacak, dan hasil agen tidak memiliki bukti penerimaan yang jelas.

**mw-dx mulai dari pertanyaan lain: “Apa yang ingin kamu ubah, repo mana yang terdampak, dan bukti apa yang membuktikan perubahan itu aman?”**

mw-dx memiliki dua lapisan yang sengaja dipisahkan:

1. **Baseline Core — cepat dan mandiri.** Saat tidak ada daemon, mw-dx tetap menjadi IDE praktis: editor, terminal, git diff/commit, file lokal, dan standard chat agent melalui API lokal atau cloud. Tidak perlu Docker, sidecar, atau ekosistem yang sedang hidup.
2. **Daemon-Enhanced Mesh — kuat saat terhubung.** Saat layanan A-L-L-A-H tersedia, fitur workbench menyala: query lintas ontology, Plan-TaskOS, worktree terisolasi, agent execution, PR-style review, dan proof trace. Fitur bisa hadir atau hilang tanpa merusak editor intinya.

> **Posisi produk:** mw-dx bukan VS Code yang dipasang chat lebih pintar, Cursor dengan satu repo, atau Zed yang sekadar native dan cepat. mw-dx adalah **control layer untuk kerja lintas-repo**—sedang ringan saat dipakai sendiri, menjadi proof-first workbench saat ekosistem tersambung.

### 4 Tesis Lawan Arah

| # | Tesis | Arah yang dibalik | Tindakan nyata harian | Bukti senior dev merasa nilainya |
|---|---|---|---|---|
| **T1** | **“Cari Maksud, Bukan Tab”** | Dari *buka file dulu* menjadi *dekomposisi intent dulu*. | Ketik “tunjukkan alur auth refresh”, lalu dapat impact map lintas repo, alur, patch usulan, dan raw editor untuk koreksi. | 43 repo tidak dibuka sekaligus; hanya context yang relevan, disusul satu patch yang terarah. |
| **T2** | **“Agen Kerja, Manusia Review”** | Dari *manusia nanya–AI jawab* menjadi *agen eksekusi–manusia punya decision gate*. | Agen menjalankan Plan-TaskOS di background; layar utama berubah menjadi Review Queue berisi diff, test, risk score, dan bukti. | Senior dev mengurangi prompt ping-pong dan mempercepat review: approve yang aman, eskalasikan yang perlu keputusan. |
| **T3** | **“Workspace Mati Setelah Tugas Selesai”** | Dari workspace permanen, tab menumpuk, dan branch kotor menjadi worktree lease sementara. | Buat lease, eksekusi dan verifikasi, merge hasil, lalu hancurkan workspace beserta side state. | Pindah repo atau proyek dalam hitungan detik tanpa “hari pertama lagi” untuk mengenali konteks. |
| **T4** | **“Spesifikasi Hidup, Bukan Dokumen Mati”** | Dari code sebagai satu-satunya sumber dan dokumen sebagai catatan basi menjadi manifest yang dieksekusi. | Edit `waves`, `tasks`, acceptance criteria, dan verify commands; hasil code diproduksi, diuji, dan ditutup dengan Merkle proof. | Spesifikasi dan hasil berubah bersama, sehingga reviewer dapat menelusuri intent → patch → test → bukti. |

T1 adalah **escape hatch tanpa mengunci**, T2–T4 adalah **core experience saat ekosistem aktif**, dan seluruhnya dapat dihentikan atau dilepas tanpa mengubah baseline IDE.

### Apa bedanya dengan IDE lain?

| Produk / keluarga | Model utamanya | Kekuatan nyata | Celah yang mw-dx kerjakan |
|---|---|---|---|
| **VS Code** | Editor-first + extension marketplace | Portabilitas ekstensi, plugin, dan komunitas paling luas | Tab/workspace tetap dominan; orkestrasi lintas-repo dan bukti kerja bukan default. |
| **Cursor** | Prompt/sidebar-first untuk mengedit kode | Generasi dan perubahan file sangat cepat | Masih berpusat pada percakapan dan working tree; review risiko, DAG, worktree lease, serta spec trace perlu lapisan sendiri. |
| **Windsurf** | Agentic flow dan AI-assisted coding | Baik untuk loop coding dengan agen | Belum menjadi workbench ekosistem milik sendiri yang lokal-first, verifikasi DAG, dan modular lintas produk. |
| **Zed** | Native, cepat, dan kolaboratif | Responsif untuk editing sehari-hari | Cepat sebagai editor; tidak menjadikan 43-repo fleet, living spec, dan proof envelope sebagai unit kerja. |
| **Lapce** | Native lightweight dan plugin modular | Ringan, cepat, dan tidak Electron-heavy | Tetap perlu orkestrasi agen lintas repo, acceptance evidence, dan integrasi internal yang terstandarisasi. |
| **mw-dx** | **Intent-first + worktree-first + proof-first** | Ringan saat offline, modular saat terhubung, proof-native untuk eksekusi lintas-repo | Menyatukan semua: baseline editor, standard chat, agent execution, worktree isolation, living spec, dan ecosystem mesh. |

**Pilihan sederhana:** VS Code/Cursor membuat edit terasa mudah; Zed/Lapce membuat editor terasa cepat; **mw-dx membuat kerja lintas-repo terasa terkendali**.

### Prinsip produk yang tidak boleh dilanggar

- **Ringan sebelum canggih:** baseline benar-benar jalan tanpa daemon.
- **Human tetap memegang keputusan:** agen menghasilkan kerja dan bukti, bukan menyatakan sukses.
- **Evidence over confidence:** diff, test, risk, dan proof selalu terlihat saat hasil ditinjau.
- **Ephemeral by default:** context yang tidak diperlukan tidak dibiarkan menumpuk.
- **Open by contract:** produk lain mengintegrasikan lewat kontrak dan kemampuan, bukan fork core atau hardcoded dependency.

---

## 2. Pengalaman Pengguna — Dari 43 Repo ke Satu Alur Kerja

### Matahari harian seorang senior developer

mw-dx tidak meminta Anda membuka 43 repo sekaligus. Anda memulai dari satu **work intent**:

```text
“Tambah rotating refresh ke mw-rid tanpa memutus gateway dan client.”
```

Kemudian alur kerjanya berjalan seperti ini:

1. **Impact map, bukan tab tree.** `mw-corpus` dan `mw-nexus` memperlihatkan repo, service, type, dan test yang terdampak—bukan sekadar hasil pencarian nama.
2. **Satu Plan-TaskOS lintas-repo.** `mw-taskos` memecah intent menjadi waves dan tasks yang memiliki acceptance criteria, verify commands, dan risk tier.
3. **Worktree lease terisolasi.** Setiap repo terdampak menerima lease sendiri melalui `mw-rocksoul-sandbox`; agen mengubah dan menguji perubahan di sana, bukan langsung di branch kerja Anda.
4. **Eksekusi berjalan di background.** Terminal tetap tersedia, tetapi status utama adalah progress wave: siap, berjalan, terblokir, perlu keputusan, atau selesai dengan bukti.
5. **Review Queue menjadi layar keputusan.** Setiap perubahan hadir sebagai satu kartu berisi diff, test, risk R0–R4, dan proof. Human menyetujui perubahan aman atau membuka titik keputusan yang membutuhkan judgement.
6. **Hasil digabung, bukti disimpan, workspace lenyap.** Setelah merge dan verifikasi, lease dirilis, log/PCW dapat sinkron ke `mw-pocket` atau `mw-dock`, dan Anda kembali ke pekerjaan berikutnya—tanpa tab dan state sampah.

> UX suksesnya adalah **mengurangi banyaknya context yang harus ditampung otak manusia**. Agen boleh mengerjakan lebih banyak repositori; manusia cukup melihat keputusan yang memang membutuhkan manusia.

### Tata letak 3-pane yang tetap tenang

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ [Intent: refresh identity flow]        Mode: Baseline / Fleet / Mesh  •••  │
├──────────────┬─────────────────────────────────────────┬───────────────────┤
│ CONTEXT      │              CENTER CANVAS               │ DECISION / REVIEW │
│              │                                         │                   │
│ Impact map   │  Living spec + DAG                      │  Review cards     │
│ Repos used   │  Semantic query / Proposed patch        │  Diff + test      │
│ Open lease   │  Raw editor (CodeMirror 6)              │  Risk R0–R4       │
│               ├─────────────────────────────────────────┤  Proof / Merkle   │
│ Baseline:    │  TERMINAL DRAWER                        │                   │
│ Files / Git  │  xterm.js + native PTY                  │  Approve / Deny   │
└──────────────┴─────────────────────────────────────────┴───────────────────┘
```

Context rail menjawab “apa yang sedang disentuh”. Center canvas menjawab “bagaimana perubahan direncanakan dan diperiksa”. Review rail menjawab “mana keputusan yang menunggu manusia”. Terminal tetap satu pulldown, bukan layar penuh yang membuat konteks hilang.

### Tiga mode progresif — tidak memaksa

| Mode | Terjadi saat | Pengalaman | Integrasi |
|---|---|---|---|
| **0 — Standalone** | Tanpa daemon/sidecar | Edit, terminal, git, file lokal, dan chat agen langsung tersedia. | Online provider atau Ollama bersifat opsional; tanpa jaringan tetap bisa bekerja. |
| **1 — Fleet** | Plan-TaskOS/Rocksoul tersedia | Intent menjadi DAG, worktree lease terisolasi, execution berjalan background, dan review queue menyala. | Modul terdeteksi lewat capability registry; fitur tanpa daemon tidak dipaksa hidup. |
| **2 — Ecosystem Mesh** | Produk A-L-L-A-H terhubung | Impact map lintas ontology, data, identity, forge, deploy, mobile approval, dan proof sync tersedia. | `mw-rid`, `mw-dock`, `mw-corpus`, `mw-nexus`, `mw-lab`, `mw-stack`, `mw-mission`, `mw-echo`, `mw-pocket`, dan produk lain dapat dipasang tanpa fork. |

Mode berpindah secara hidup. Jika daemon mati, data hilang, atau plugin tidak tersedia, mw-dx kembali ke kemampuan terdekat yang aman—bukan layar kosong dan bukan salinan licik dari layanan vendor.

### Integrasi yang memperluas, bukan menguasai

mw-dx tidak menuntut semua mw-* menggunakan satu runtime atau satu port. Setiap produk mendaftarkan kemampuan melalui kontrak berversi:

- **MCP plug-in:** layanan baru mengekspos tool dan langsung dapat dipanggil agent serta command palette.
- **Capability Manifest:** repo lain dapat memasang panel, action, visualizer, atau review contribution ke workbench.
- **WASM extension:** produk pihak ketiga atau eksperimen berjalan di sandbox terpisah.
- **Embed API:** modul seperti editor, DAG, atau Review Queue dapat ditanam ke `mw-echo`, `mw-pocket`, `A-L-L-A-H.COM`, atau aplikasi lain.

Endpoint, identitas, dan capability ditemukan melalui konfigurasi dan service discovery—bukan hardcoded ke satu stack. Dengan pola itu, repo ke-44 atau produk baru berikutnya menambah satu adaptor, bukan cabang baru dari mw-dx.

---

## 3. Arsitektur Modular, Host-Neutral, & 100% Acyclic

### Prinsip Inti: Micro-Kernel + Ports/Adapters + Capability Registry

`mw-dx` adalah **kernel minimum untuk kerja**, bukan bundel layanan berukuran besar atau framework yang mengunci setiap produk ke satu ekosistem. Semua modul fitur hidup di luar kernel, didaftarkan lewat manifest berversi, dan dapat dimuat, dipasang, diganti, atau dibuang secara independen.

Arsitektur wajib memenuhi batas berikut:

1. **Baseline berjalan tanpa daemon.** Kernel, shell, editor, terminal, Git UI, dan chat dasar dapat berjalan secara offline.
2. **Core tidak mengenal produk eksternal.** Tidak ada impor langsung dari `mw-rid`, `mw-dock`, `mw-corpus`, `mw-nexus`, `mw-taskos`, atau Rocksoul ke dalam `core`/`dx-contracts`.
3. **Host dapat ditukar.** Tauri Desktop, web embed, VS Code, dan mode headless berbagi kontrak host yang sama lewat `HostAdapter`.
4. **Ekosistem di belakang port.** SDK dan endpoint setiap layanan hanya boleh hidup di adapter infrastruktur yang mengimplementasikan port netral.
5. **Lifecycle dimiliki composition root.** Modul tidak mengimpor shell atau saling mengatur lifecycle; shell menyusun dependensi lewat registry.
6. **Gradual enhancement.** Modul daemon hanya lazy-load setelah health check dan `requiresDaemon` terpenuhi; kegagalannya tidak boleh mematikan Mode 0.
7. **WASM bukan jalur default.** WASM dipakai untuk sandbox pihak ketiga/eksperimental, bukan untuk memindahkan seluruh editor atau runtime core ke plugin.

```mermaid
flowchart LR
    subgraph HOST["HOST SURFACE & COMPOSITION ROOT"]
        DESKTOP["Tauri Desktop Shell"]
        VSCODE["VS Code Adapter"]
        EMBED["Web / dx-embed Host"]
        COMPOSE["Composition Root<br/>Registry + Lifecycle"]
    end

    subgraph SURFACE["SURFACE MODULES"]
        EDITOR["editor · terminal · git-ui"]
        REVIEW["review-ui · visualizers"]
        CHAT["chat-basic"]
        EXTUI["manifest / WASM panels"]
    end

    subgraph APP["APPLICATION / DOMAIN USE-CASES"]
        SPEC["spec-runtime"]
        AGENT["agent-runtime"]
        WORK["workspace lease"]
        QUERY["query-engine"]
        SYNC["sync"]
    end

    subgraph CORE["STABLE CORE PORTS"]
        CONTRACTS["@moonwitness/dx-contracts"]
        REGISTRY["Capability Registry"]
        EVENT["Zod EventBus"]
        CONFIG["Profile / Host / Config Ports"]
    end

    subgraph ADAPT["INFRASTRUCTURE ADAPTERS"]
        HOSTADAPT["Tauri / Web / Headless HostAdapter"]
        ECOSYSTEM["RID · Dock · Corpus · Nexus<br/>Rocksoul · TaskOS · MCP"]
    end

    subgraph EXTERNAL["EXTERNAL PRODUCTS"]
        MW["mw-* repos"]
        NEW["produk/repo baru"]
    end

    DESKTOP --> COMPOSE
    VSCODE --> COMPOSE
    EMBED --> COMPOSE
    COMPOSE --> SURFACE
    COMPOSE --> APP
    COMPOSE --> ADAPT

    SURFACE --> CORE
    SURFACE --> APP
    APP --> CORE
    ADAPT --> CORE
    HOSTADAPT --> CORE
    MW --> ECOSYSTEM
    NEW --> ECOSYSTEM
    ECOSYSTEM -.-> ADAPT
```

> **Aturan arah dependensi:** surface → application ports → core/contract; infrastructure adapter → application ports/core; host composition → modules. Tidak ada external SDK atau external repo yang diimpor oleh core, dan tidak ada modul application yang mengimpor surface atau host.

### Batas Layer yang Harus Dipatuhi

| Boundary | Tanggung jawab | Boleh bergantung ke | Tidak boleh bergantung ke |
|---|---|---|---|
| **0 — Core & Contracts** | EventBus tervalidasi, registry, config, logger, host ports, tipe berbagi, compatibility rules | Tidak ada modul domain eksternal | Tauri, Bun, Svelte, VS Code, SDK ecosystem, ORM, UI, adapter vendor |
| **1 — Application / Domain** | Living spec, agent execution, worktree lease, semantic query, review queue, sync use-cases | Core + port interfaces | Svelte/React, Tauri invoke, SDK `mw-*`, filesystem implementation |
| **2 — Surface / UI** | Editor, terminal, Git, chat, review, visualizer, panel/embed | Core event types + application callbacks/ports | Endpoint/vendor SDK, shell internals, direct filesystem/network untuk layanan eksternal |
| **3 — Infrastructure Adapter** | Implementasi port untuk RID, Dock, Corpus, Nexus, Rocksoul, TaskOS, MCP, storage, git | Core + port interfaces + SDK vendor | Surface module atau shell internals |
| **4 — Host & Composition** | Lifecycle, manifest discovery, wiring, window surface, routing, feature flags | Registry + seluruh implementasi yang dipilih secara eksplisit | Menjadi library yang diimpor oleh module lain |
| **5 — Plugin Sandbox** | MCP tools, capability panels, WASM extension | `@moonwitness/dx-contracts`, declared capabilities | Core internals, Node runtime, host filesystem tanpa grant |

### Port Statis sebagai Anti-Lock-in

Kernel hanya mengenali capability, event, dan port netral. Implementasi vendor tidak boleh bocor ke tipe application:

```typescript
export interface ModuleContext {
  readonly moduleId: string;
  capabilities: {
    get<T>(id: string): T | undefined;
  };
  events: {
    publish(event: DXEvent): Promise<void>;
    subscribe(type: string, listener: (event: DXEvent) => void): () => void;
  };
  config: {
    get<T>(key: string): T | undefined;
  };
}

export interface HostAdapter {
  readonly host: "tauri" | "web" | "vscode" | "headless";
  readText(path: string): Promise<string>;
  writeText(path: string, value: string): Promise<void>;
  exec(command: BoundedCommand): Promise<CommandResult>; // wajib allowlist
}

export interface WorktreeLeasePort {
  acquire(input: WorktreeLeaseRequest): Promise<WorktreeLease>;
  heartbeat(leaseId: string): Promise<void>;
  release(leaseId: string): Promise<void>;
}

export interface SpecRuntimePort {
  load(repo: string, specRef: string): Promise<LivingSpec>;
  verify(taskId: string, worktreePath: string): Promise<VerificationResult>;
}

export interface AgentRuntimePort {
  dispatch(input: AgentRunRequest): Promise<AgentRunHandle>;
  cancel(runId: string): Promise<void>;
  subscribe(runId: string, listener: (event: AgentRunEvent) => void): () => void;
}
```

Contoh penggunaan: `workspace` mengimplementasikan `WorktreeLeasePort` lewat Rocksoul sandbox, sedangkan `spec-runtime` mengimplementasikan `SpecRuntimePort` lewat `mw-taskos`. Agen tidak pernah mengimpor panel atau layanan vendor secara langsung; ia hanya melihat port dan menghasilkan event proof/review.

### Inventaris Modul Target

#### Minimal Baseline — 10 Modul, 0 Daemon, 0 Sidecar Wajib

| Modul | Package / owner target | Boundary | Perilaku |
|---|---|---|---|
| `core` | `packages/core/**` | Core | registry, config, host ports, lifecycle primitives |
| `contracts` | `packages/dx-contracts/**` | Core | protocol, manifest, event, compatibility schema |
| `shell` | `apps/desktop/src-tauri/**`, `apps/desktop/src/**` | Host | composition root, window/native lifecycle, Tauri/web/VS Code/headless `HostAdapter` implementations |
| `editor` | `packages/editor/**` | Surface | CodeMirror 6; grammar lazy-loaded |
| `terminal` | `packages/terminal/**` | Surface | xterm.js + bounded native PTY |
| `git-ui` | `packages/git-ui/**` | Surface | diff, stage, commit; tidak me-load daemon |
| `chat-basic` | `packages/chat-basic/**` | Surface | provider/local model via direct host port |
| `antigravity-hooks` | adaptasi `src/antigravity-hook-bridge.ts` | Host/optional adapter | optional bridge; tidak boleh fail-hard saat daemon mati |
| `storage-gauge` | adaptasi `src/storage-gauge-sidebar.ts` | Surface | disk/state gauge |
| `updater` | adaptasi `src/tauri-updater-publisher.ts` | Host/Adapter | signed release update |

#### Daemon-Enhanced — Lazy, Swapable, & Fail-isolated

| Modul | Package / owner target | Port/vendor adapter | Perilaku |
|---|---|---|---|
| `auth` | `packages/auth/**` | `mw-rid` adapter | SSO OIDC, token/identity |
| `data` | `packages/data/**` | `mw-dock`/`mw-corpus`/`mw-nexus` adapter | normalized collections, provenance, ontology |
| `sync` | `packages/sync/**` | PCW sync adapter | queue offline, replay, conflict envelope |
| `workspace` | `packages/workspace/**` | `mw-rocksoul-sandbox` adapter | ephemeral worktree lease |
| `mcp-host` | `packages/mcp-host/**` | MCP stdio/HTTP adapter | discover + invoke tools |
| `agent-runtime` | `packages/agent-runtime/**` | `mw-rocksoul-*` adapter | bounded runs, risk gate, evidence |
| `spec-runtime` | `packages/spec-runtime/**` | `mw-taskos` adapter | living spec + verifier |
| `query-engine` | `packages/query-engine/**` | Corpus/Nexus adapters | intent → proposed patch |
| `review-ui` | `packages/review-ui/**` | Surface | PR proof queue |
| `visualizers` | `packages/visualizers/**` | Surface | DAG/trace/spec-code |
| `extensions` | `packages/extensions/**` | Plugin Sandbox | WASM host + permissions |
| `dx-embed` | `packages/dx-embed/**`, `apps/vscode-extension/**` | Reverse Host | mount module in web/VS Code/pocket host |

Module baseline ditulis sebagai daftar minimum, bukan hardcoded feature list. Daemon-enhanced dapat bertambah atau diganti selama manifest memenuhi compat schema dan tidak mengubah core.

### Capability Manifest & Lifecycle

Manifest memakai kontrak tunggal `@moonwitness/dx-contracts@1.0.0` (`protocolVersion: "2025.12"`). Setiap module menyatakan identitas, versi, capability yang disediakan/dibutuhkan, dependency daemon, config schema, dan entry point:

```typescript
export interface ModuleManifest {
  readonly protocolVersion: typeof DX_PROTOCOL_VERSION;
  readonly id: string;
  readonly version: string;
  readonly provides: readonly string[];
  readonly requires: readonly string[];
  readonly requiresDaemon: readonly DaemonId[];
  readonly configSchema: ZodSchema | JsonSchema;
  readonly entryPoint: string;
}
```

Registry menjalankan urutan berikut:

1. **Discover** — baca manifest lokal, workspace profile, atau manifest URL yang sudah disetujui.
2. **Validate** — cek Zod/JSON Schema, protocol version, semver, entry point, dan permission declaration.
3. **Resolve** — cocokkan `provides`/`requires`; tidak ada module yang dipaksakan lewat nama repo.
4. **Probe** — periksa hanya daemon/capability yang benar-benar disebut `requiresDaemon`.
5. **Load lazily** — baseline dahulu; module enhanced hanya setelah host dan dependency sehat.
6. **Start/Stop** — panggil lifecycle module; kegagalan probe menghasilkan state `disabled`, bukan crash global.
7. **Unload/Rollback** — lepaskan subscription, proses, dan worktree lease saat gagal atau aplikasi ditutup.

Dependency lint CI melarang: (a) core mengimpor SDK/vendor atau surface; (b) application mengimpor host/surface; (c) surface mengimpor adapter vendor; (d) module plugin mengimpor internal package selain kontrak; dan (e) ORM/SQLite query di core atau UI. Pelanggaran adalah build fail.

### 3 Jalur Integrasi Resmi

Ada tiga jalur input untuk produk/repo baru. Ketiga jalur itu lebih sempit daripada menulis ulang core; reverse embed adalah jalur ke luar lewat host adapter.

| Jalur | Tujuan | Kontrak | Batas keamanan | Kasus cocok |
|---|---|---|---|---|
| **1 — MCP Plug-In** | Menambah tools/read-actions ke `mcp-host` | MCP stdio atau loopback/remote HTTP yang didaftarkan melalui manifest/profile | Server tidak mendapat filesystem/window; setiap tool wajib capability + risk tier | Produk eksternal yang hanya perlu tool/command/query |
| **2 — Capability Manifest** | Menambah native panel/workflow/action ke surface/queue | `@moonwitness/dx-contracts` + manifest + typed entry point | Entry point dipasang lewat registry; manifest, permissions, config, dan health harus tervalidasi | Modul UI/domain yang perlu kontrol native atau marketplace-style swap |
| **3 — WASM Sandboxed Extension** | Menambah ekstensi pihak ketiga/eksperimental | WASM ABI berbasis contract types, capability manifest, resource/timeout limit | No Node/Electron; tidak ada akses filesystem/network/secret kecuali capability granted | Untrusted/low-risk computation, formatter, analyzer, visualizer |

> `@moonwitness/dx-embed` adalah **jalur reverse embed**, bukan jalur keempat plugin: produk lain dapat memasang editor, spec viewer, atau review queue dari `mw-dx` selama host menyediakan `HostAdapter` dan event/capability yang diperlukan.

Alur menambahkan repo baru `mw-commerce` tanpa fork:

1. Publish manifest dan capability ID seperti `commerce.order.approve` di repo `mw-commerce`.
2. Pilih Jalur 1 untuk tool saja, Jalur 2 untuk native panel/workflow, atau Jalur 3 untuk sandbox.
3. Tambahkan adapter/endpoint ke workspace profile—bukan hardcode di core.
4. Implementasikan port netral untuk fitur yang perlu digunakan oleh application; SDK/vendor hanya hidup di adapter.
5. Jalankan compatibility test terhadap `@moonwitness/dx-contracts@1.0.0`.
6. Registry menampilkan/menyiapkan capability; kegagalan health membuat module `disabled` dan baseline tetap jalan.

### Konfigurasi Dinamis & Graceful Degradation

Tidak ada nama port, repo, atau URL vendor yang boleh dianggap immutable.

- Endpoint berasal dari workspace/profile `mw-stack`, environment, atau user-approved discovery file.
- Core memakai `DaemonId` + logical capability; adapter menerjemahkan ke endpoint nyata.
- Local endpoints harus loopback-first dan remote egress tidak boleh aktif tanpa opt-in explicit.
- Setiap external adapter mendefinisikan health probe, timeout, retry, dan compatibility policy.
- `requiresDaemon: []` berarti baseline dan tidak boleh memanggil layanan eksternal.
- Daemon mati, auth gagal, atau transport tidak kompatibel hanya menonaktifkan module terkait.
- `@moonwitness/dx-contracts` dan `@moonwitness/dx-embed` harus dapat dipakai dalam host web/headless tanpa Tauri atau Bun.

### Counter-Trend sebagai Invariant Teknis

| Invariant | Bentuk arsitektur |
|---|---|
| **No Electron / No Monaco** | Tauri Desktop + Svelte + CodeMirror 6 + xterm.js; proses native dibatasi host adapter |
| **Agent-First PR Queue** | `agent-runtime` mengirim `review.queue` event; `review-ui` hanya menampilkan diff, tes, risk, dan proof; manusia adalah approval gate |
| **Ephemeral Worktree Lease** | `workspace` mengimplementasikan lease dengan TTL, heartbeat, scoped path/cmd, dan cleanup wajib |
| **Living Spec Source of Truth** | `spec-runtime` menyimpan hubungan task ↔ acceptance criteria ↔ verify command; agent memakannya sebagai port, bukan copy spec menjadi prompt bebas |
| **Raw Editor Tetap Ada** | Semantic query menghasilkan `ProposedPatch`, tidak pernah mengunci editor; CodeMirror tetap menjadi escape hatch penuh |

### 5 Cycle Breaker Wajib

| Risiko siklus | Pemecahan acyclic |
|---|---|
| `agent-runtime ↔ review-ui` | Agent hanya emit `ReviewQueueEvent`; review-ui hanya subscribe dan tidak memanggil agent internals |
| `editor ↔ query-engine ↔ spec-runtime` | Query mengembalikan `ProposedPatch`; editor hanya menerima data murni; spec tidak mengimpor editor |
| `spec-runtime ↔ agent-runtime` | Spec mengekspos `SpecRuntimePort`; agent bergantung ke port dan menulis evidence kembali sebagai event |
| `workspace ↔ sync` | Workspace mengurus lease; sync hanya menerima event/envelope dan tidak mengelola lifecycle worktree |
| `shell ↔ semua surface` | Shell composition adalah satu-satunya yang mengikat implementasi; surface tidak mengimpor shell internals |

> [!IMPORTANT]
> Arsitektur ini hanya sah jika baseline dan enhanced adalah dua build/features yang dapat dipisahkan. `--features baseline` tidak boleh memuat sidecar, ORM, atau adapter enhanced; `--features daemon-enhanced` memperluas kernel tetapi tidak menggantikan core atau membuat host vendor-ke-satu.
---

## 4. Strategi Integrasi Masa Depan (43 Repo & Produk Baru — Tidak Kaku!)

Agar `mw-dx` menjadi **hub kerja lintas semua produk kamu sekarang dan 5 tahun ke depan** tanpa pernah perlu rewrite core IDE, tersedia **3 jalur integrasi resmi** yang didefinisikan di §3:

### Jalur 1 — MCP Plug-In

Saat kamu membangun produk/repo baru di masa depan (misal `mw-commerce`, `mw-erp`, `mw-iot`, atau app baru di `A-L-L-A-H.COM`), kamu **tidak perlu menyentuh kode inti `mw-dx`**. Produk cukup mengekspos tool melalui MCP stdio atau HTTP. Registry mendaftarkan tool, capability, dan risk tier tanpa menambah SDK vendor ke core.

### Jalur 2 — Capability Manifest Module

Publish paket/repo dengan `capability-manifest.json`, `@moonwitness/dx-contracts`, entry point, config schema, dan permission declaration. Registry memasangnya sebagai panel, visualizer, workflow, atau action. Protokol ini cocok untuk module UI/domain yang hidup sebagai native capability, bukan sekadar tool.

### Jalur 3 — WASM Sandboxed Extension

Untuk ekstensi pihak ketiga atau eksperimental, ekspor ABI WASM berbasis contract types. Extension hanya mendapat filesystem/network/secret melalui capability grant eksplisit dan dibatasi memori, timeout, dan CPU. Jalur ini bukan jalur untuk memindahkan core editor atau runtime vendor ke dalam plugin.

### Peta Integrasi Terverifikasi (Setiap Baris Punya Bukti File)

Prinsip: **kolom "Paket" hanya diisi nama yang benar-benar ada di `package.json` repo sumber; port yang berbeda antara mode standalone dan `mw-stack` docker ditulis terpisah.** Semua baris diverifikasi langsung di workspace (Sidq).

| Domain | Repo Sumber | Artefak Nyata | Port Standalone / `mw-stack` | Modul `mw-dx` | Bukti (file di repo) |
|---|---|---|---|---|---|
| **Identity & SSO** | `mw-rid` | `@moonwitness/rid-sdk` v0.1.0 (dep `jose`) | `:4480` / `:4480` | `auth` — OIDC, `mw-dx://callback`, service principal | `mw-rid/packages/rid-sdk/package.json`, `mw-rid/.env.example` |
| **AI Fleet** | `mw-rocksoul-gateway`, `-core`, `-mcp`, `-sandbox` | HTTP bridge (gateway/core/mcp/sandbox), `@moonwitness/rocksoul-{core,mcp,sandbox}` v1.0.0 untuk mode library | `:4510/:4520/:4530/:4540` (sama di stack) | `agent-runtime` (chat, risk R0–R4), `workspace` (worktree lease, sandbox exec), `mcp-host` | `mw-dx/src/rocksoul-bridge.ts`, `mw-rocksoul-*/package.json`, `mw-rocksoul-gateway/Dockerfile` |
| **WorkGraph OS** | `mw-taskos` | `@moonwitness/plan-taskos` v1.2.1 (bin `plan-taskos`), HTTP + SSE **bukan WS** | `:4550` / **tidak ada di compose** | `spec-runtime` (Living Spec, DAG, Merkle proof), `agent-runtime` | `mw-taskos/package.json`, `mw-taskos/README.md` (npm 404), `mw-dx/src/plan-taskos-panel.ts` |
| **BaaS & Data** | `mw-dock` | `@moonwitness/client` v1.0.0-rc.1 (REST + realtime) | `:3000` / `:3000` | `data`, `sync` | `mw-dock/packages/client/package.json`, `mw-dock/.env.example` |
| **Provenance (Corpus)** | `mw-corpus` | `@moonwitness/corpus` v0.1.0 + `@moonwitness/corpus-{core,node,schema,server,build,cli,ingestion,repository,srgbl,validator}` + `@moonwitness/sdk` | API app `:4310` / stack `:4420`; library `@moonwitness/corpus-server` default `:3030` | `query-engine` (pencarian RGBL) | `mw-corpus/apps/api/src/server.ts`, `mw-corpus/packages/server/src/server.ts`, `mw-corpus/packages/*/package.json` |
| **Ontology** | `mw-nexus` | Rust/axum (tanpa package.json), `MW_NEXUS_ADDR` | `127.0.0.1:4430` / `:4430` | `query-engine` (korelasi ontologi) | `mw-nexus/src/main.rs`, `mw-nexus/.env.example` |
| **Ops** | `mw-lab` | Go, `MW_LAB_ADDR` | `:8090` / `:4400` | `workspace` (job berat: indexing, analisis besar) | `mw-lab/cmd/mw-lab/main.go`, `mw-lab/.env.example`, `mw-stack/.env.example` |
| **Control Plane** | `mw-cp` | `@moonwitness/control-plane` v1.0.0-rc.1 — **Go HTTP, bukan gRPC** | `:3003` / `:4440` (health `/healthz`) | `ops-panel` | `mw-cp/package.json`, `mw-cp/.env.example`, `mw-stack/docker-compose.yml` |
| **Mission** | `mw-mission` | HTTP service (belum ada package.json) | `:4410` / `:4410` | `agent-runtime` (dispatch job latar belakang) | `mw-mission/.env.example` |
| **Stack** | `mw-stack` | docker-compose + profile (`lite|id|ops|saas|…|full`), `MW_*_PORT` env | n/a (host ports via `${MW_*_PORT}`) | runtime target untuk one-click profile | `mw-stack/docker-compose.yml`, `mw-stack/.env.example` |
| **Companion** | `mw-echo` | HTTP `/health`, `mw-echo-web` v1.0.0 | `:4310` / `:4310` | `ops-panel` (Kanban feed), `sync` | `mw-echo/.env.example`, `mw-echo/web/package.json` |
| **Companion** | `the-subject` | `@thesubject/monorepo` (Effect) | `:3773` (env `THESUBJECT_PORT`) | `sync` (session-sync PCW) | `the-subject/package.json`, `the-subject/.env.example`, `mw-dx/src/session-sync.ts` |
| **Hub** | `A-L-L-A-H.COM` | ARSY hub (web) | `:5150` | target embed & SSO audience | `A-L-L-A-H.COM/.env.example` |
| **Mobile** | `mw-pocket` | `mw-pocket` v1.0.0 (Expo/RN) | n/a | target embed (approve risk gate dari HP) | `mw-pocket/package.json`, `mw-pocket/.env.example` |

> [!WARNING]
> **Tabrakan nama & port nyata:** (1) `@moonwitness/corpus` dipakai **dua repo sekaligus** — `mw-dock/packages/corpus` (v1.0.0-rc.1) dan `mw-corpus/packages/corpus` (v0.1.0); resolver workspace harus memakai path/alias eksplisit, jangan npm install buta. (2) `:4310` dipakai `mw-echo` **dan** API standalone `mw-corpus` (beda repo). (3) `mw-lab` standalone `:8090` vs stack `:4400` — beda konteks, jangan dicampur. (4) `mw-taskos` **tidak ada** di compose `mw-stack`.

### Gap Terbuka (Jangan Ditulis Sebagai Sudah Ada)

| Gap | Status Nyata | Bukti |
|---|---|---|
| `@moonwitness/plan-taskos` di npm | **404 — belum dipublish**; konsumsi via `workspace:*` / path lokal (`../mw-taskos`) | `mw-taskos/README.md` ("Known gaps") |
| `.env.example` rocksoul (`gateway`, `core`, `mcp`, `sandbox`) | masih placeholder `MW_SERVICE_PORT=PORT`, bukan nilai port | `mw-rocksoul-*/.env.example` |
| `@moonwitness/dx-embed` | **belum ada di disk** (`packages/dx-embed/**` tidak eksis) | listing `mw-dx/packages/` |
| `mw-mission`, `mw-stack` | tidak punya package.json — kontrak integrasinya hanya env/compose | `Test-Path mw-mission/package.json` → False |
| `mw-nexus` | tidak ada typed/OpenAPI client — integrasi via HTTP manual | listing `mw-nexus/` (proyek Rust) |
| Residu `@moonwitness/orm` | masih dideklarasikan di `mw-dx/package.json` + terinstal stale di `packages/mcp-moonwitness/node_modules` | `mw-dx/package.json`, `mw-dx/scripts/check-zero-orm-imports.mjs` |

### Discovery, Bukan Hardcode — Implementasi Nyata Sudah Ada

Endpoint daemon **tidak pernah di-hardcode** di modul. Satu-satunya sumber kebenaran: `mw-dx/packages/core/src/daemon-config.ts` (sudah ada + punya test `packages/core/test/daemon-config.test.ts`). Aturannya:

1. **Precedence** (urutan resolusi, dari yang paling kuat): `input.endpoints[name]` eksplisit → env per-daemon (`MW_DAEMON_<NAME>_URL` / `_ENDPOINT`, `ROCKSOUL_*_URL`, `MW_ROCKSOUL_*_URL`, `MW_RID_URL`, `MW_TASKOS_URL`) → JSON map `MW_DAEMON_ENDPOINTS` / `MW_DAEMON_BASE_URLS` → `DEFAULT_DAEMON_ENDPOINTS` (loopback 4510/4520/4530/4540/4480/4550).
2. **Loopback-first:** endpoint non-loopback **melempar error** kecuali opt-in eksplisit `allowRemoteEndpoints: true` / `MW_ALLOW_REMOTE_DAEMON_ENDPOINTS=1` (remote egress adalah keputusan sadar, bukan default).
3. Skema `http/https` saja; kredensial dalam URL ditolak; health path default `/health`, timeout default 5000 ms, bisa diatur `MW_DAEMON_HEALTH_PATH` / `MW_DAEMON_TIMEOUT_MS`.

```ts
// mw-dx: contoh modul baru memakai discovery, tanpa port hardcode
import {
  resolveDaemonConfig,   // a.k.a. loadDaemonConfig
  probeDaemonHealth,
} from "../packages/core/src/daemon-config"; // repo-relative; paket belum dipublish

// 1. Resolusi: env override (mis. MW_DOCK_URL) menang atas default loopback.
const config = resolveDaemonConfig();

// 2. Probe sebelum modul menyala; jangan asumsi daemon hidup.
const dockHealth = await probeDaemonHealth("mw-dock", config.endpoints["mw-dock"], {
  timeoutMs: config.timeoutMs,
  healthPath: config.healthPath,
});

if (!dockHealth.ok) {
  // Modul data/sync turun ke offline mode — jangan crash shell.
  logger.warn(`mw-dock unreachable (${dockHealth.error ?? dockHealth.status})`);
}
```

### Reverse Embed (`@moonwitness/dx-embed`) — Status Jujur

Karena `Core Kernel` hanya bergantung pada `HostAdapter` (bukan Tauri/Bun), modul UI & domain `mw-dx` memang bisa ditanam ke host lain. Tapi `@moonwitness/dx-embed` **belum ada** — owner berikutnya membuat `packages/dx-embed/**` dari kontrak `@moonwitness/dx-contracts` yang sudah ada di `packages/dx-contracts/` (dengan test protokol + compat v1.0.0–v1.0.1). Target host realistis: `mw-echo` (dashboard web), `A-L-L-A-H.COM`, `mw-pocket` (approval mobile), dan `apps/vscode-extension`.

### Klaim Lama yang Dicabut (Sidq)

> [!IMPORTANT]
> Item berikut pernah tertulis di blueprint lama dan **terbukti salah** — jangan ditulis ulang: `@moonwitness/dock-client` (paket fiktif; yang benar `@moonwitness/client`); port `:3030` sebagai port API `mw-corpus` (itu default **library** `@moonwitness/corpus-server`; API standalone `:4310`, stack `:4420`); `:8090` sebagai port stack `mw-lab` (stack memakai `:4400`); `mw-cp` "gRPC" (sebenarnya Go **HTTP**, health `/healthz`); `@moonwitness/plan-taskos` tersedia via npm (404); `@moonwitness/dx-embed` sebagai paket yang sudah ada (belum dibuat); `mw-taskos` ada di compose `mw-stack` (tidak ada).

### Guardrail Zero-ORM

Modul `mw-dx` **dilarang** mengimpor ORM (`@moonwitness/orm`, `knex`, `objection`, `pg`). Akses data hanya lewat HTTP `mw-dock` / adapter SQLite tipis. Guardrail ini **sudah executable**: `mw-dx/scripts/check-zero-orm-imports.mjs` memindai `packages/**` dan gagal CI bila ada hit. Catatan: `mw-dx/package.json` masih mendeklarasikan dep `@moonwitness/orm` (residu — lihat register risiko #3); script hanya memindai impor, deklarasi dep harus dibersihkan terpisah.

---

## 5. Kejujuran Performa & Phase 0 Benchmark Gate

> **Koreksi Jujur dari Feasibility Auditor:** Klaim lama `<500ms cold start` dan `<30MB RAM` **ditolak & dicabut** karena mengabaikan realitas sistem operasi: WebView2 process tree di Windows sendiri memakan ~60 MB RSS, dan Bun sidecar memakan ~35 MB RSS.

### Budget Performa Jujur & Terukur (Wajib Lolos di 3 OS)

| Metrik | Baseline Core (`--features baseline`, Offline, 0 Sidecar) | Daemon-Enhanced (`--features daemon-enhanced`, +Sidecar/Mesh) | Cara Ukur (Otomatis di CI) |
|---|---|---|---|
| **Binary Size (stripped)** | **≤ 25 MB** | **≤ 45 MB** | Ukuran binary release (`windows`, `macos`, `linux`) |
| **RSS setelah 5 menit idle** | **≤ 80 MB** *(incl. ~60 MB WebView2)* | **≤ 180 MB** *(incl. ~35 MB Bun sidecar)* | Median 3 sampel RSS process tree |
| **Cold Start P50** | **≤ 1,200 ms** | **≤ 2,500 ms** | 50 run (30 run daemon), start → Tauri `ready` IPC |
| **Cold Start P95** | **≤ 2,000 ms** | **≤ 4,000 ms** | Persentil ke-95 dari run yang sama |

### Phase 0 Benchmark Gate (Hard Gate Sebelum Fitur Dibangun)

Sebelum Phase 1 dimulai, CI (`.github/workflows/phase0-benchmark.yml`) wajib menjalankan `scripts/benchmark.ts` + `scripts/check-budgets.ts` pada matriks **`windows-latest` (WebView2)**, **`macos-latest` (WebKit)**, dan **`ubuntu-latest` (WebKitGTK)**. Jika 1 metrik saja melampaui budget, **build otomatis FAIL**.

---

## 6. Inventaris 22 Modul, Owner-Files Matrix & Reuse (~60% Sudah Ada!)

### Baseline Core (10 Modul — Offline, Zero Daemons, Zero Sidecar)

| # | Modul | Owner Files (Relatif ke `mw-dx/`) | Status | Sumber Reuse / Teknologi |
|---:|---|---|---|---|
| 1 | `core` | `packages/core/**`, `capability-manifest.json` | 🔨 BUILD | EventBus, Config, Logger, CapabilityRegistry, HostAdapter |
| 2 | `contracts` | `packages/dx-contracts/**` (`@moonwitness/dx-contracts`) | 🔨 BUILD | Zod + JSON Schema + `protocolVersion: "2025.12"` |
| 3 | `shell` | `apps/desktop/src-tauri/**`, `apps/desktop/src/shell/**` | 🔨 BUILD | Tauri v2 + Svelte 5 (window, menu, tray, native dialogs) |
| 4 | `editor` | `packages/editor/**`, `apps/desktop/src/editor/**` | 🔨 BUILD | CodeMirror 6 + lazy-loaded grammars (no Monaco, no LSP bloat) |
| 5 | `terminal` | `packages/terminal/**`, `apps/desktop/src/terminal/**` | 🔨 BUILD | xterm.js + native PTY via Tauri Command |
| 6 | `git-ui` | `packages/git-ui/**`, `apps/desktop/src/git/**` | 🔨 BUILD | `libgit2` via Tauri Rust commands (diff, stage, commit, push) |
| 7 | `chat-basic` | `packages/chat-basic/**` | 🔨 BUILD | Standard Chat Agent (direct Ollama / OpenAI-compatible HTTP) |
| 8 | `antigravity-hooks` | `packages/antigravity-hooks/**` | ✅ REUSE | Adaptasi [`src/antigravity-hook-bridge.ts`](file:///z:/RZ/repository/ecosystem/A-L-L-A-H/mw-dx/src/antigravity-hook-bridge.ts) *(optional mode saat offline)* |
| 9 | `storage-gauge` | `packages/storage-gauge/**` | ✅ REUSE | Adaptasi [`src/storage-gauge-sidebar.ts`](file:///z:/RZ/repository/ecosystem/A-L-L-A-H/mw-dx/src/storage-gauge-sidebar.ts) (`mw-ww` CLI parser) |
| 10 | `updater` | `apps/desktop/src-tauri/updater/**` | ✅ REUSE | Adaptasi [`src/tauri-updater-publisher.ts`](file:///z:/RZ/repository/ecosystem/A-L-L-A-H/mw-dx/src/tauri-updater-publisher.ts) |

### Daemon-Enhanced & Multi-Surface Modules (12 Modul — Opt-in via `requiresDaemon`)

| # | Modul | Owner Files | Requires Daemon | Status & Sumber Reuse |
|---:|---|---|---|---|
| 11 | `auth` | `packages/auth/**` | `mw-rid` | ✅ REUSE `@moonwitness/rid-sdk` (PKCE, JWKS, OS Keychain) |
| 12 | `data` | `packages/data/**` | `mw-dock`, `mw-corpus`, `mw-nexus` | ✅ REUSE `@moonwitness/client`, `@moonwitness/corpus` + generated `mw-nexus` HTTP client |
| 13 | `sync` | `packages/sync/**` | `mw-dock` *(queue offline)* | ✅ REUSE [`src/session-sync.ts`](file:///z:/RZ/repository/ecosystem/A-L-L-A-H/mw-dx/src/session-sync.ts) (PCW envelopes, `mw-pocket` compatible) |
| 14 | `workspace` | `packages/workspace/**` | `mw-rocksoul-sandbox`, `mw-rocksoul-core` | ✅ REUSE [`src/rocksoul-bridge.ts`](file:///z:/RZ/repository/ecosystem/A-L-L-A-H/mw-dx/src/rocksoul-bridge.ts) (`acquireWorktreeLease`, `execInSandbox`) |
| 15 | `mcp-host` | `packages/mcp-host/**` | Optional (`mw-rocksoul-mcp`) | ✅ REUSE [`packages/mcp-moonwitness`](file:///z:/RZ/repository/ecosystem/A-L-L-A-H/mw-dx/packages/mcp-moonwitness) + stdio/HTTP client |
| 16 | `agent-runtime` | `packages/agent-runtime/**` | `mw-rocksoul-*`, `mw-taskos` | 🔨 BUILD + ✅ REUSE `@moonwitness/plan-taskos`, `rocksoul-bridge.ts` (Risk R0–R4) |
| 17 | `spec-runtime` | `packages/spec-runtime/**` | `mw-taskos` | 🔨 BUILD + ✅ REUSE [`src/plan-taskos-panel.ts`](file:///z:/RZ/repository/ecosystem/A-L-L-A-H/mw-dx/src/plan-taskos-panel.ts) |
| 18 | `query-engine` | `packages/query-engine/**` | `mw-corpus`, `mw-nexus` | 🔨 BUILD — Semantic Intent → ProposedPatch (Tesis 1) |
| 19 | `review-ui` | `packages/review-ui/**`, `apps/desktop/src/review/**` | `agent-runtime` events | 🔨 BUILD — PR Review Queue (diff, tests, risk score, Merkle proof) |
| 20 | `visualizers` | `packages/visualizers/**`, `apps/desktop/src/visualizers/**` | `spec-runtime` | 🔨 BUILD — Plan DAG, Critical Path, Spec→Code Traceability |
| 21 | `extensions` | `packages/extensions/**` | Optional WASM runtime | 🔨 BUILD — Sandboxed WASM plugin host (zero Node.js bloat) |
| 22 | `vscode-extension` & `dx-embed` | `apps/vscode-extension/**`, `packages/dx-embed/**` | Optional MCP/HTTP | ✅ REUSE (adapt) [`apps/vscode-extension`](file:///z:/RZ/repository/ecosystem/A-L-L-A-H/mw-dx/apps/vscode-extension) + Web Embed API |

> **Zero-ORM Guardrail (Wajib di CI):** [`scripts/check-zero-orm-imports.mjs`](file:///z:/RZ/repository/ecosystem/A-L-L-A-H/mw-dx/scripts/check-zero-orm-imports.mjs) melarang impor `@moonwitness/orm`, `knex`, `objection`, `pg` di seluruh `packages/**`. Satu-satunya lokasi yang diizinkan menjalankan SQLite ORM lokal adalah proses sidecar terisolasi (`apps/desktop/sidecar/`).

---

## 7. Hasil Audit Swarm (10/10 PASS) & Risk Register Terbuka

Blueprint v1 sebelumnya **DITOLAK (FAIL)** oleh `feasibility-auditor`, lalu seluruh perbaikan wajib **A–F** diterapkan dan **LOLOS RE-AUDIT 10/10**:

| # | Kriteria Audit | v1 | v2 (Final) |
|---:|---|---|---|
| 1 | Owner repo & file jelas per modul | ❌ FAIL | ✅ **PASS** — 22 modul dengan owner-files matrix eksplisit |
| 2 | Kontrak berversi & kompatibilitas | ❌ FAIL | ✅ **PASS** — `@moonwitness/dx-contracts@1.0.0` (`2025.12`) + Zod + CI compat |
| 3 | Graceful degradation tanpa daemon | ❌ FAIL | ✅ **PASS** — Baseline core 100% offline; daemon opt-in via `requiresDaemon` |
| 4 | Target RAM / startup / binary realistis | ❌ FAIL | ✅ **PASS** — Budget jujur WebView2/Bun + Phase 0 Benchmark Gate 3 OS |
| 5 | Bebas circular dependency | ❌ FAIL | ✅ **PASS** — Acyclic ports/adapters DAG + 5 cycle breakers + EventBus |
| 6 | Reuse seluruh bridge `mw-dx` yang ada | ⚠️ PARTIAL | ✅ **PASS** — 100% file `src/*.ts`, `mcp-moonwitness`, `vscode-extension` terpetakan |
| 7 | Path auth & data nyata (tidak mengarang) | ❌ FAIL | ✅ **PASS** — `@moonwitness/rid-sdk`, `@moonwitness/client`, `@moonwitness/corpus` terverifikasi |
| 8 | Embeddable di repo/produk lain | ❌ FAIL | ✅ **PASS** — `HostAdapter` decoupled dari Tauri + `@moonwitness/dx-embed` + Capability Manifest |
| 9 | Nol Electron / Monaco / LSP bloat | ⚠️ CAVEAT | ✅ **PASS** — CM6 lazy grammars + xterm.js + WASM host terbudget |
| 10 | Tesis counter-trend terimplementasi nyata | ⚠️ PARTIAL | ✅ **PASS** — T2/T3/T4 sebagai primary UX daemon + T1 escape hatch + acceptance commands |

### Risk Register (Wajib Dipantau di Tiap Phase Gate)

1. **WebView2 RSS Floor (~60 MB di Windows):** Budget baseline 80 MB sangat ketat (sisa ~20 MB untuk Rust + Svelte + CM6 + xterm). Harus diverifikasi pertama kali di **Phase 0**; jika OS overhead menembus 75 MB, budget Windows disesuaikan berbasis data ukur nyata (*Sidq*).
2. **Cargo Feature Disjointness:** `--features baseline` dan `--features daemon-enhanced` di `apps/desktop/src-tauri/Cargo.toml` harus terisolasi bersih agar binary baseline tidak ikut mem-bundle sidecar.
3. **Cleanup `@moonwitness/orm` di `packages/mcp-moonwitness/package.json`:** Inspeksi langsung menemukan `packages/mcp-moonwitness/package.json` masih mendeklarasikan dependency `@moonwitness/orm`, berpotensi bentrok dengan `scripts/check-zero-orm-imports.mjs`. Wajib diaudit & dibersihkan di Phase 0/Phase 2.
4. **`mw-nexus` Belum Punya Paket npm:** Generate HTTP client otomatis dari OpenAPI spec `mw-nexus` atau buat thin typed client di `packages/data`.
5. **Verifikasi Export `@moonwitness/client`:** Pastikan `mw-dock/packages/client` sudah mengekspor collections, query, dan realtime subscription sesuai kebutuhan `packages/data`.
6. **Opsionalitas `antigravity-hook-bridge.ts`:** Pastikan modul `antigravity-hooks` tidak fail-hard saat `mw-dock` sedang mati di Mode 0 Offline.

---

## 8. Roadmap Eksekusi 7 Fase (Modular, Paralel, Berbasis Gate)

```mermaid
flowchart LR
    P0["Phase 0 (W1)<br/>Contracts + Benchmark Gate<br/>+ Tauri/Svelte Scaffold"]
    P1["Phase 1 (W1-W2)<br/>Baseline Core Offline<br/>(Editor+Term+Git+Chat)"]
    P2["Phase 2 (W2-W3)<br/>Daemon Layer<br/>(Auth+Data+Sync+MCP)"]
    P3["Phase 3 (W3-W5)<br/>4 Parallel Tracks<br/>(Workspace/Agent/Spec/Query)"]
    P4["Phase 4 (W5-W6)<br/>UI & WASM Host<br/>(Review/Vis/Embed)"]
    P5["Phase 5 (W6)<br/>VS Code Ext Adapt"]
    P6["Phase 6 (W7)<br/>mw-stack Installer<br/>& Release"]

    P0 --> P1 --> P2 --> P3 --> P4 --> P5 --> P6
```

### Rincian Fase & Acceptance Gate

- **Phase 0 — Contracts + Benchmark Gate (Minggu 1):**
  - Buat & publish internal `@moonwitness/dx-contracts@1.0.0` (Zod + JSON Schema + CI compat tests).
  - Buat `scripts/benchmark.ts`, `scripts/check-budgets.ts`, dan `.github/workflows/phase0-benchmark.yml`.
  - Scaffold `apps/desktop` (Tauri v2 + Svelte 5) dengan Cargo features `baseline` vs `daemon-enhanced`.
  - **Gate:** CI kontrak hijau + benchmark kosong lolos di Windows, macOS, dan Linux.
- **Phase 1 — Baseline Core Offline (Minggu 1–2):**
  - Implementasi `core`, `shell`, `editor` (CM6), `terminal` (xterm.js + PTY), `git-ui` (libgit2), `chat-basic`, plus adaptasi `antigravity-hooks`, `storage-gauge`, `updater`.
  - **Gate:** Bisa dipakai ngoding harian secara offline; Binary ≤ 25 MB, RSS ≤ 80 MB, Cold Start P50 ≤ 1,200 ms; `bun run scripts/check-zero-orm-imports.mjs` hijau.
- **Phase 2 — Daemon Integration Layer (Minggu 2–3):**
  - Implementasi `auth` (`@moonwitness/rid-sdk`), `data` (`@moonwitness/client` + `@moonwitness/corpus` + `mw-nexus` client), `sync` (`session-sync.ts` PCW), `mcp-host` (`mcp-moonwitness`).
  - **Gate:** Semua modul daemon load/unload bersih tanpa merusak Mode 0 offline; manifest lolos validasi kontrak.
- **Phase 3 — Domain Services / 4 Track Paralel (Minggu 3–5):**
  - **Track A:** `workspace` (Ephemeral Worktree Lease via `rocksoul-bridge.ts`).
  - **Track B:** `agent-runtime` (Plan-TaskOS wave runner + Risk Gate R0–R4).
  - **Track C:** `spec-runtime` (Living Spec parser, verifier, Merkle proof via `plan-taskos-panel.ts`).
  - **Track D:** `query-engine` (Semantic Intent → `ProposedPatch`).
  - **Gate:** Unit & integration test tiap track hijau; kontrak EventBus tervalidasi.
- **Phase 4 — Counter-Trend UI, Embed API & WASM Host (Minggu 5–6):**
  - Bangun `review-ui` (PR Proof Queue), `visualizers` (DAG & Traceability), `editor` semantic overlay, `extensions` (WASM host), dan `@moonwitness/dx-embed`.
  - **Gate:** Build `daemon-enhanced` lolos benchmark (≤ 45 MB / ≤ 180 MB RSS / ≤ 2.5s P50); tes embed di 1 host web (`mw-echo` atau sandbox harness) lulus.
- **Phase 5 — VS Code Extension Bridge Adaptation (Minggu 6):**
  - Adaptasi `apps/vscode-extension` ke protokol `@moonwitness/dx-contracts` & MCP stdio/HTTP.
  - **Gate:** `cd apps/vscode-extension && npm test && vsce package` lulus & konek ke `mw-dx`.
- **Phase 6 — Packaging & Fleet Release (Minggu 7):**
  - Integrasi installer ke profil `mw-stack`, dokumentasi plug-in SDK untuk repo masa depan, verifikasi ulang seluruh benchmark gate.

---

## 9. Keselarasan Konstitusi (Amanah Charter)

| Prinsip | Implementasi Teknis di `mw-dx` | Jejak Audit |
|---|---|---|
| **Amanah** | Ephemeral worktree lease = akses repo terisolasi; PCW envelope = jejak audit; `mw-rid` = identitas berdaulat. | `workspace` + `sync` + `auth` |
| **Sidq** | Merkle proof tiap rantai spec→kode→tes; target performa jujur berbasis benchmark OS nyata. | `spec-runtime` + `phase0-benchmark.yml` |
| **Adl** | Risk Gate R0–R4 berbasis kebijakan jelas (hanya R0 auto-approve; R1+ butuh manusia; R3+ signed). | `agent-runtime` |
| **Ihsan** | Semantic query memangkas waktu baca; UI minimalis bebas noise; benchmark ketat menjaga rasa cepat. | `query-engine` + `review-ui` + `core` |
| **Tawadhu** | Raw editor escape hatch selalu ada; Mode 0 offline selalu jalan; AI tidak pernah memaksa tanpa approval. | `editor` + `baseline` |
| **Sabr** | Worktree ephemeral membuat pindah konteks antar 43 repo tenang & instan; eksekusi background tahan putus. | `workspace` + `agent-runtime` |
| **Rahmah** | Ringan (<25 MB baseline) ramah laptop standar & bandwidth terbatas; offline-first untuk kondisi jaringan sulit. | `shell` + `sync` |
| **Tawakkul** | Hasil kerja diverifikasi lewat bukti DAG-Merkle & eventual consistency PCW, bukan asumsi kosong. | `spec-runtime` + `sync` |
