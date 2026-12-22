// The holiday games' short retro sounds, made by the browser (no files). Only on /holidays, only
// after the first tap, and never while muted.
export type HolidaySound = "drop" | "hit" | "perfect" | "miss" | "over" | "burst";

/** One beep: when it starts, how long it is, from which pitch to which, and how loud. */
type Beep = [at: number, length: number, from: number, to: number, loud: number, wave?: OscillatorType];
const SOUNDS: Record<HolidaySound, Beep[]> = {
  drop: [[0, 0.16, 520, 210, 0.05, "triangle"]],
  hit: [[0, 0.07, 660, 660, 0.05], [0.07, 0.1, 880, 880, 0.05]],
  perfect: [[0, 0.06, 660, 660, 0.05], [0.06, 0.06, 880, 880, 0.05], [0.12, 0.16, 1320, 1320, 0.05]],
  miss: [[0, 0.18, 190, 110, 0.06]],
  over: [[0, 0.14, 440, 440, 0.05], [0.15, 0.14, 330, 330, 0.05], [0.3, 0.3, 220, 200, 0.05]],
  burst: [[0, 0.06, 320, 90, 0.08, "sawtooth"]],
};

const KEY = "toki.holidayMuted";
let chosen: boolean | null = null;
export function muted(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return chosen ?? false;
  }
}
export function setMuted(on: boolean) {
  chosen = on;
  try {
    if (on) localStorage.setItem(KEY, "1");
    else localStorage.removeItem(KEY);
  } catch {
    /* only for this visit then */
  }
}

let audio: AudioContext | null = null;
/** To be called by a tap: browsers only allow sound after one. */
export function wakeSound() {
  try {
    if (typeof AudioContext === "undefined") return;
    audio ??= new AudioContext();
    if (audio.state === "suspended") void audio.resume().catch(() => {});
  } catch {
    audio = null;
  }
}

export function playSound(name: HolidaySound) {
  if (!audio || audio.state !== "running" || muted()) return;
  try {
    const now = audio.currentTime;
    for (const [at, length, from, to, loud, wave = "square"] of SOUNDS[name]) {
      const tone = audio.createOscillator();
      const volume = audio.createGain();
      tone.type = wave;
      tone.frequency.setValueAtTime(from, now + at);
      tone.frequency.linearRampToValueAtTime(to, now + at + length);
      volume.gain.setValueAtTime(loud, now + at);
      volume.gain.exponentialRampToValueAtTime(0.0001, now + at + length);
      tone.connect(volume).connect(audio.destination);
      tone.start(now + at);
      tone.stop(now + at + length + 0.02);
    }
    if (name === "burst") hiss(now);
  } catch {
    /* no sound then */
  }
}

/** The crackle of a firework: short noise that fades. */
function hiss(now: number) {
  if (!audio) return;
  const length = 0.35;
  const data = audio.createBuffer(1, Math.ceil(audio.sampleRate * length), audio.sampleRate);
  const samples = data.getChannelData(0);
  for (let i = 0; i < samples.length; i++) samples[i] = (Math.random() * 2 - 1) * (1 - i / samples.length) ** 2;
  const noise = audio.createBufferSource();
  const volume = audio.createGain();
  volume.gain.value = 0.05;
  noise.buffer = data;
  noise.connect(volume).connect(audio.destination);
  noise.start(now);
}
