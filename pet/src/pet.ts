/**
 * Desktop-pet page: the avatar alone, with idle motions, plus optional microphone lip sync.
 *
 * The mouth only follows the voice while the runtime is told it is speaking: motion.js gates
 * the voice level behind setSpeaking(), so setVoiceLevel() alone moves nothing.
 */
import { createAvatarView } from '/src/live/avatar-view';
import { viewSettings } from '/src/live/settings';

interface PetBridge {
  onMic?: (callback: (enabled: boolean) => void) => void;
  report?: (state: { mic: 'on' | 'off' | 'blocked' | 'unavailable' }) => void;
}
const bridge = (window as unknown as { pet?: PetBridge }).pet;

const settings = viewSettings(location.search);
document.documentElement.style.background = settings.background;
const canvas = document.querySelector<HTMLCanvasElement>('#avatar')!;

interface MicRig {
  context: AudioContext;
  analyser: AnalyserNode;
  samples: Float32Array;
  stream: MediaStream;
}
let mic: MicRig | null = null;
let starting = false;
let smoothing = 0;
let speakingUntil = 0;

const rms = (samples: Float32Array): number => {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
};

async function startMic(): Promise<void> {
  if (mic || starting) return;
  starting = true;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    const context = new AudioContext();
    await context.resume();
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    context.createMediaStreamSource(stream).connect(analyser);
    mic = { context, analyser, samples: new Float32Array(analyser.fftSize), stream };
    stream.getAudioTracks()[0]?.addEventListener('ended', () => stopMic('unavailable'), { once: true });
    bridge?.report?.({ mic: 'on' });
  } catch (error) {
    const blocked = error instanceof DOMException && error.name === 'NotAllowedError';
    bridge?.report?.({ mic: blocked ? 'blocked' : 'unavailable' });
  } finally {
    starting = false;
  }
}

function stopMic(state: 'off' | 'unavailable' = 'off'): void {
  if (!mic) return;
  mic.stream.getTracks().forEach((track) => track.stop());
  void mic.context.close().catch(() => undefined);
  mic = null;
  smoothing = 0;
  speakingUntil = 0;
  bridge?.report?.({ mic: state });
}

bridge?.onMic?.((enabled) => {
  if (enabled) void startMic();
  else stopMic();
});

createAvatarView(canvas, settings, (avatar, now) => {
  if (!mic) {
    avatar.setSpeaking(false);
    avatar.setVoiceLevel(0);
    return;
  }
  mic.analyser.getFloatTimeDomainData(mic.samples);
  const level = rms(mic.samples);
  // Noise gate plus a soft curve: room noise keeps the mouth shut, speech opens it quickly.
  const gated = level < 0.010 ? 0 : Math.min(1, (level - 0.010) * 8);
  smoothing += (gated - smoothing) * (gated > smoothing ? 0.7 : 0.2);  // fast attack, slow release
  if (smoothing > 0.04) speakingUntil = now + 260;
  avatar.setSpeaking(now < speakingUntil);
  avatar.setVoiceLevel(smoothing);
}).catch(() => {
  canvas.dataset.state = 'error';
});
