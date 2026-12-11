// Kokoro-82M (Apache-2.0) through kokoro-js, in its own process. Messages in: {id, text, voice, speed}; out: {id, rate, pcm}.
import { KokoroTTS } from 'kokoro-js';
import { env } from '@huggingface/transformers';
import * as ort from 'onnxruntime-node';
import { phonemize } from 'phonemizer';
import fs from 'node:fs';
import path from 'node:path';
const modelDir = process.env.READ_ALOUD_MODEL;
env.allowRemoteModels = false; env.allowLocalModels = true; env.localModelPath = modelDir.replace(/[^/\\]+$/, '');
let tts = null;
const load = async () => (tts ||= await KokoroTTS.from_pretrained(modelDir.split(/[/\\]/).pop(), { dtype: 'fp32', device: 'cpu' }));
// An Electron utility process talks through parentPort; a plain Node child (tests) through process messages.
const port = process.parentPort;
const post = m => (port ? port.postMessage(m) : process.send(m));
const listen = fn => (port ? port.on('message', e => fn(e.data)) : process.on('message', fn));
// Kitten TTS micro (Apache-2.0): the lighter voice. Same phoneme symbols as Kokoro; a style row picked by text length.
const KITTEN = process.env.READ_ALOUD_KITTEN;
const here = __dirname; // the bundle is CommonJS: this is runtime/bin
const SYMBOLS = [...'$', ...';:,.!?¡¿—…"«»"" ', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz',
  ...'ɑɐɒæɓʙβɔɕçɗɖðʤəɘɚɛɜɝɞɟʄɡɠɢʛɦɧħɥʜɨɪʝɭɬɫɮʟɱɯɰŋɳɲɴøɵɸθœɶʘɹɺɾɻʀʁɽʂʃʈʧʉʊʋⱱʌɣɤʍχʎʏʑʐʒʔʡʕʢǀǁǂǃˈˌːˑʼʴʰʱʲʷˠˤ˞↓↑→↗↘\'̩\'ᵻ'];
const INDEX = new Map(SYMBOLS.map((s, i) => [s, i]));
let kitten = null;
const kittenSession = async () => (kitten ||= await ort.InferenceSession.create(path.join(KITTEN, 'kitten_tts_micro_v0_8.onnx')));
async function kittenSpeak(text, voice, speed) {
  const session = await kittenSession();
  if (!/[.!?,;:]$/.test(text)) text += ',';
  const phonemes = (await phonemize(text, 'en-us')).join(' ');
  const tokens = (phonemes.match(/[\p{L}\p{N}_]+|[^\p{L}\p{N}_\s]/gu) || []).join(' ');
  const ids = [0, ...[...tokens].map(c => INDEX.get(c)).filter(v => v !== undefined), 0];
  const file = fs.readFileSync(path.join(here, '..', 'voices-kitten', `${voice}.npy`));
  const style = new Float32Array(file.buffer.slice(file.byteOffset + 10 + file.readUInt16LE(8), file.byteOffset + file.length));
  const row = Math.min(text.length, style.length / 256 - 1);
  const out = await session.run({ input_ids: new ort.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, ids.length]),
    style: new ort.Tensor('float32', style.slice(row * 256, row * 256 + 256), [1, 256]), speed: new ort.Tensor('float32', [speed], [1]) });
  const wave = out.waveform.data;
  return { audio: wave.slice(0, Math.max(0, wave.length - 5000)), sampling_rate: 24000 };
}

listen(async ({ id, engine: which, text, voice, speed }) => {
  try {
    const audio = which === 'light' ? await kittenSpeak(text, voice, speed) : await (await load()).generate(text, { voice, speed });
    const f = audio.audio, pcm = Buffer.alloc(f.length * 2);
    for (let i = 0; i < f.length; i++) pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(f[i] * 32767))), i * 2);
    post({ id, rate: audio.sampling_rate, pcm: pcm.toString('base64') });
  } catch (error) { post({ id, error: String(error.message || error) }); }
});
post({ ready: true });
