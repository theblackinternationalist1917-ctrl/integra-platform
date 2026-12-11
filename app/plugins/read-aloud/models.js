'use strict';
/*
 * Kokoro-82M, Apache-2.0 (https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX). Pinned to one revision
 * with each file's size and SHA-256, like the app's local language models: a file that changed upstream or
 * arrived damaged is refused. The voices ship in runtime/voices (about 0.5 MB each); only the 326 MB full-precision network is downloaded. The 8-bit build is smaller but sounds flatter and runs slower on Apple chips.
 */
const REVISION = '1939ad2a8e416c0acfeecc08a694d14ef25f2231';
const BASE = `https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/${REVISION}/`;
const FILES = [
  { path: 'config.json', bytes: 44, sha256: 'df34b4f930b23447cd4dc410fabfb42eb3f24e803e6c3f97d618fb359380a36f' },
  { path: 'tokenizer.json', bytes: 3497, sha256: '77a02c8e164413299b4b4c403b14f8e0e1c1b727db4d46a09d6327b861060a34' },
  { path: 'tokenizer_config.json', bytes: 113, sha256: 'be1cb066d6ef6b074b3f15e6a6dd21ac88ff3cdaedf325f0aaed686c70f75d20' },
  { path: 'onnx/model.onnx', bytes: 325532232, sha256: '8fbea51ea711f2af382e88c833d9e288c6dc82ce5e98421ea61c058ce21a34cb' },
];
const VOICES = [
  { id: 'af_heart', name: 'Heart', note: 'American, warm' },
  { id: 'af_bella', name: 'Bella', note: 'American, bright' },
  { id: 'af_nicole', name: 'Nicole', note: 'American, soft' },
  { id: 'af_sarah', name: 'Sarah', note: 'American, even' },
  { id: 'af_sky', name: 'Sky', note: 'American, light' },
  { id: 'am_adam', name: 'Adam', note: 'American, deep' },
  { id: 'am_michael', name: 'Michael', note: 'American, steady' },
  { id: 'bf_emma', name: 'Emma', note: 'British, warm' },
  { id: 'bf_isabella', name: 'Isabella', note: 'British, clear' },
  { id: 'bf_alice', name: 'Alice', note: 'British, gentle' },
  { id: 'bm_george', name: 'George', note: 'British, grounded' },
  { id: 'bm_lewis', name: 'Lewis', note: 'British, calm' },
];

/*
 * Kitten TTS micro 0.8, Apache-2.0 (https://huggingface.co/KittenML/kitten-tts-micro-0.8): 41 MB, runs several times faster
 * than real time on a laptop and in a phone's web view. Plainer than Kokoro, and the choice where memory or space is tight.
 */
const KITTEN = {
  base: 'https://huggingface.co/KittenML/kitten-tts-micro-0.8/resolve/1ccf72b2c2048fd17efac7de2fab32d10e225084/',
  files: [{ path: 'kitten_tts_micro_v0_8.onnx', bytes: 41384970, sha256: '95481626fee1ba70ce683e69c534fc7cb38433c46ce42d3abbeafb4b9f1a4123' }],
  voices: [
    { id: 'k:expr-voice-5-f', name: 'Kiki', note: 'Light, bright' }, { id: 'k:expr-voice-2-f', name: 'Bella', note: 'Light, warm' },
    { id: 'k:expr-voice-3-f', name: 'Luna', note: 'Light, soft' }, { id: 'k:expr-voice-4-f', name: 'Rosie', note: 'Light, clear' },
    { id: 'k:expr-voice-5-m', name: 'Leo', note: 'Light, steady' }, { id: 'k:expr-voice-2-m', name: 'Jasper', note: 'Light, easy' },
    { id: 'k:expr-voice-3-m', name: 'Bruno', note: 'Light, deep' }, { id: 'k:expr-voice-4-m', name: 'Hugo', note: 'Light, calm' },
  ],
};
module.exports = { BASE, FILES, VOICES, REVISION, KITTEN };

