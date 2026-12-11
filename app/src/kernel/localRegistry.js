'use strict';
/*
 * Clean-Slate Local Model & Multi-LoRA Specialist Registry (`Red` + `Blue`).
 *
 * Fixes every local-model limitation of legacy `localModels.js` / `local_server.py`:
 * - Supports BYO local GGUFs (e.g., Red-4B imatrix Q4_K_M / Q5_K_M) alongside curated defaults.
 * - Unlocks 8 GB Apple Silicon Macs (`minMemoryGb: 8`, adaptive 8K/16K context).
 * - Native simultaneous Multi-LoRA (`--lora red.gguf --lora blue.gguf --lora-init-without-apply`)
 *   so BOTH `Red` (research/OSINT/theory/SWE) AND `Blue` (Plans/Curricula/pedagogy) stay resident
 *   on one shared base GGUF for <100 MB extra RAM with dedicated per-specialist slot KV isolation.
 * - Hardware-aware GPU offload & physical CPU thread probing; optional LAN-only llama.cpp RPC.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { hashBytes } = require('./mesh/crypto');

const BUILTIN_PROFILES = Object.freeze([
  {
    id: 'qwen3.5-4b-base',
    label: 'Qwen 3.5 4B (Universal Base for Red + Blue LoRAs)',
    minMemoryGb: 8,
    quant: 'Q4_K_M',
    defaultContext: { lowRam: 8192, highRam: 16384 },
    supportsVision: true,
    defaultThinkingBudget: 0,
  },
  {
    id: 'red-4b-mopd',
    label: 'Red-4B (MOPD Distilled Flagship — Research, Theory, OSINT, SWE)',
    minMemoryGb: 8,
    quant: 'Q4_K_M',
    defaultContext: { lowRam: 8192, highRam: 16384 },
    supportsVision: true,
    defaultThinkingBudget: 320,
  },
  {
    id: 'red-9b-mopd',
    label: 'Red-9B (High-Capacity Local — 16 GB+ Machines)',
    minMemoryGb: 16,
    quant: 'Q4_K_M',
    defaultContext: { lowRam: 8192, highRam: 16384 },
    supportsVision: true,
    defaultThinkingBudget: 320,
  },
]);

function detectHardware({ totalMemBytes = os.totalmem(), platform = process.platform, cpus = os.cpus().length, hasDiscreteGpu = false } = {}) {
  const ramGb = Math.round(totalMemBytes / (1024 ** 3));
  const isAppleSilicon = platform === 'darwin' && process.arch === 'arm64';
  const gpuLayers = isAppleSilicon || hasDiscreteGpu ? 99 : 0;
  const physicalThreads = Math.max(2, Math.floor(cpus / 2));
  const recommendedContext = ramGb <= 10 ? 8192 : 16384;
  return { ramGb, platform, isAppleSilicon, hasDiscreteGpu, gpuLayers, physicalThreads, recommendedContext };
}

class LocalModelRegistry {
  constructor(dataDir, hardwareOverride = null) {
    this.dataDir = path.resolve(dataDir);
    this.manifestFile = path.join(this.dataDir, 'models.v2.json');
    this.hardware = detectHardware(hardwareOverride || {});
    this.models = new Map();     // modelId -> entry
    this.adapters = new Map();   // specialistId ('red' | 'blue' | custom) -> { id, path, baseModelId, casHash, slotId, thinkingBudget, surfaces[] }
    this.#load();
  }

  #load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.manifestFile, 'utf8'));
      for (const m of raw.models || []) this.models.set(m.id, m);
      for (const a of raw.adapters || []) this.adapters.set(a.id, a);
    } catch {
      // Fresh registry.
    }
  }

  save() {
    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(this.manifestFile, JSON.stringify({
      version: 2,
      models: [...this.models.values()],
      adapters: [...this.adapters.values()],
    }, null, 2), { mode: 0o600 });
  }

  /** Register any local BYO GGUF (e.g. Red-4B imatrix GGUF) without touching hardcoded catalogs. */
  registerModel({ id, filePath, label = null, minMemoryGb = 8, supportsVision = true, defaultThinkingBudget = 320, casHash = null }) {
    if (!id || !/^[a-z0-9][a-z0-9._-]{1,63}$/i.test(id)) throw new Error(`Invalid model id: ${id}`);
    const abs = path.resolve(filePath);
    if (!fs.existsSync(abs)) throw new Error(`Model file not found: ${abs}`);
    const stat = fs.statSync(abs);
    const entry = {
      id,
      label: label || id,
      filePath: abs,
      sizeBytes: stat.size,
      minMemoryGb,
      supportsVision: Boolean(supportsVision),
      defaultThinkingBudget: Number(defaultThinkingBudget) || 0,
      casHash,
      compatible: this.hardware.ramGb >= minMemoryGb,
      registeredAt: Date.now(),
    };
    this.models.set(id, entry);
    this.save();
    return entry;
  }

  /** Register a specialist LoRA adapter (`red`, `blue`, or Forge-trained delta) pinned to a base GGUF. */
  registerAdapter({
    id,
    filePath,
    baseModelId,
    casHash = null,
    thinkingBudget = 0,
    surfaces = [],
    label = null,
  }) {
    if (!id || !/^[a-z0-9][a-z0-9._-]{1,47}$/i.test(id)) throw new Error(`Invalid adapter id: ${id}`);
    const abs = path.resolve(filePath);
    if (!fs.existsSync(abs)) throw new Error(`LoRA adapter file not found: ${abs}`);
    const bytes = fs.readFileSync(abs);
    const actualHash = hashBytes(bytes, 'integra:lora:v2');
    if (casHash && casHash !== actualHash) throw new Error('LoRA adapter hash mismatch');
    const existing = this.adapters.get(id);
    const loraIndex = existing ? existing.loraIndex : this.adapters.size;
    const entry = {
      id,
      label: label || id,
      filePath: abs,
      baseModelId,
      loraIndex,
      slotId: loraIndex + 1, // Dedicated llama-server slot prevents KV-cache bleed across specialists!
      casHash: actualHash,
      sizeBytes: bytes.length,
      thinkingBudget: Number(thinkingBudget) || 0,
      surfaces: [...surfaces],
      registeredAt: Date.now(),
    };
    this.adapters.set(id, entry);
    this.save();
    return entry;
  }

  /**
   * Build the exact `llama-server` CLI arguments for a base GGUF + all attached specialist LoRAs
   * (simultaneous Red + Blue with `--lora-init-without-apply` and isolated KV slots).
   */
  buildServerArgs(baseModelId, { port = 8089, host = '127.0.0.1', lanRpcPeers = [] } = {}) {
    const model = this.models.get(baseModelId);
    if (!model) throw new Error(`Unknown registered model: ${baseModelId}`);
    const attached = [...this.adapters.values()]
      .filter((a) => a.baseModelId === baseModelId)
      .sort((a, b) => a.loraIndex - b.loraIndex);

    // Reserve 1 slot for base + 1 isolated slot per specialist LoRA (Red, Blue, etc.).
    const parallelSlots = Math.max(2, 1 + attached.length);
    const ctxPerSlot = this.hardware.recommendedContext;
    const args = [
      '-m', model.filePath,
      '--host', host,
      '--port', String(port),
      '-c', String(ctxPerSlot * parallelSlots),
      '-np', String(parallelSlots),
      '-fa', 'on',
      '-ctk', 'q8_0',
      '-ctv', 'q8_0',
      '--jinja',
      '-ngl', String(this.hardware.gpuLayers),
      '-t', String(this.hardware.physicalThreads),
    ];

    if (attached.length) {
      for (const a of attached) args.push('--lora', a.filePath);
      args.push('--lora-init-without-apply');
    }

    // Optional llama.cpp RPC strictly restricted to private LAN / loopback addresses (never WAN!).
    const safeLan = (lanRpcPeers || []).filter((addr) => /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|localhost)/.test(String(addr)));
    if (safeLan.length) args.push('--rpc', safeLan.join(','));

    return {
      args,
      baseModelId,
      hardware: this.hardware,
      parallelSlots,
      adapters: attached.map((a, idx) => ({ id: a.id, loraIndex: idx, slotId: idx + 1, thinkingBudget: a.thinkingBudget })),
    };
  }

  /** Produce the exact per-request payload options for a target specialist (`red`, `blue`, or base). */
  requestOptionsFor(specialistId, { baseModelId = null, reasoning = 'auto' } = {}) {
    const adapter = this.adapters.get(specialistId);
    if (!adapter) {
      const m = baseModelId ? this.models.get(baseModelId) : null;
      const budget = reasoning === 'off' ? 0 : (m?.defaultThinkingBudget || 0);
      return { slotId: 0, lora: [], thinkingBudget: budget };
    }
    const siblings = [...this.adapters.values()]
      .filter((a) => a.baseModelId === adapter.baseModelId)
      .sort((a, b) => a.loraIndex - b.loraIndex);
    const idx = siblings.findIndex((a) => a.id === adapter.id);
    const budget = reasoning === 'off' ? 0 : reasoning === 'deep' ? Math.max(320, adapter.thinkingBudget) : adapter.thinkingBudget;
    return {
      slotId: idx + 1,
      lora: [{ id: idx, scale: 1.0 }],
      thinkingBudget: budget,
      adapterHash: adapter.casHash,
    };
  }

  summary() {
    return {
      hardware: this.hardware,
      builtins: BUILTIN_PROFILES,
      models: [...this.models.values()],
      adapters: [...this.adapters.values()],
    };
  }
}

module.exports = { LocalModelRegistry, BUILTIN_PROFILES, detectHardware };
