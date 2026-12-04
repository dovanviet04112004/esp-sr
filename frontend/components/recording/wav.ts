// The one sample format the web keeps (KEHOACH 10.7): 16 kHz, mono, 16-bit PCM in a 44-byte WAV header.
const RATE_HZ = 16000;
const BYTES_PER_SAMPLE = 2;
const HEADER_BYTES = 44;
const INT16_MAX = 0x7fff;
// Frames a script processor hands over at once: ~0.26 s at 16 kHz, often enough for a level meter.
const BUFFER_FRAMES = 4096;

/** A take from the microphone as it runs: its level for a meter, then its WAV, or nothing when cancelled. */
export interface Take {
  /** Peak of the newest frames, 0..1. */
  level: () => number;
  seconds: () => number;
  stop: () => Promise<Blob>;
  cancel: () => void;
}

/** Why the browser gave no microphone: a page not served over HTTPS or localhost has none (KEHOACH 10.7). */
export class MicrophoneError extends Error {
  constructor(readonly code: "INSECURE" | "DENIED" | "MISSING") {
    super(code);
  }
}

/** Start a take with the microphone as it is: no noise suppression, echo cancelling or gain control, as a board's
 *  microphone hears; the browser resamples to 16 kHz where it can, and the WAV is resampled where it could not. */
export async function startTake(): Promise<Take> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new MicrophoneError("INSECURE");
  }
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
  } catch (fell) {
    throw new MicrophoneError((fell as DOMException).name === "NotFoundError" ? "MISSING" : "DENIED");
  }
  const context = new AudioContext({ sampleRate: RATE_HZ });
  const source = context.createMediaStreamSource(stream);
  const node = context.createScriptProcessor(BUFFER_FRAMES, 1, 1);
  const chunks: Float32Array[] = [];
  let peak = 0;
  let frames = 0;
  node.onaudioprocess = (event) => {
    const data = event.inputBuffer.getChannelData(0);
    chunks.push(new Float32Array(data));
    frames += data.length;
    peak = data.reduce((most, one) => Math.max(most, Math.abs(one)), 0);
  };
  source.connect(node);
  // A script processor runs only while it leads somewhere; it writes nothing, so nothing is heard.
  node.connect(context.destination);
  const release = () => {
    node.disconnect();
    source.disconnect();
    stream.getTracks().forEach((track) => track.stop());
    void context.close();
  };
  return {
    level: () => peak,
    seconds: () => frames / context.sampleRate,
    stop: async () => {
      release();
      return encode(resampled(joined(chunks), context.sampleRate));
    },
    cancel: release,
  };
}

function joined(chunks: Float32Array[]): Float32Array {
  const out = new Float32Array(chunks.reduce((sum, one) => sum + one.length, 0));
  let at = 0;
  for (const one of chunks) {
    out.set(one, at);
    at += one.length;
  }
  return out;
}

// Linear interpolation, for the browsers that keep the microphone's own rate.
function resampled(input: Float32Array, rateHz: number): Float32Array {
  if (rateHz === RATE_HZ) {
    return input;
  }
  const out = new Float32Array(Math.floor((input.length * RATE_HZ) / rateHz));
  const step = rateHz / RATE_HZ;
  for (let at = 0; at < out.length; at += 1) {
    const from = at * step;
    const left = Math.floor(from);
    const right = Math.min(left + 1, input.length - 1);
    out[at] = input[left] + (input[right] - input[left]) * (from - left);
  }
  return out;
}

function encode(samples: Float32Array): Blob {
  const file = new DataView(new ArrayBuffer(HEADER_BYTES + samples.length * BYTES_PER_SAMPLE));
  const text = (at: number, value: string) => [...value].forEach((ch, i) => file.setUint8(at + i, ch.charCodeAt(0)));
  text(0, "RIFF");
  file.setUint32(4, 36 + samples.length * BYTES_PER_SAMPLE, true);
  text(8, "WAVEfmt ");
  file.setUint32(16, 16, true);
  file.setUint16(20, 1, true);
  file.setUint16(22, 1, true);
  file.setUint32(24, RATE_HZ, true);
  file.setUint32(28, RATE_HZ * BYTES_PER_SAMPLE, true);
  file.setUint16(32, BYTES_PER_SAMPLE, true);
  file.setUint16(34, 16, true);
  text(36, "data");
  file.setUint32(40, samples.length * BYTES_PER_SAMPLE, true);
  samples.forEach((one, at) => file.setInt16(HEADER_BYTES + at * BYTES_PER_SAMPLE, Math.round(Math.max(-1, Math.min(1, one)) * INT16_MAX), true));
  return new Blob([file.buffer], { type: "audio/wav" });
}
