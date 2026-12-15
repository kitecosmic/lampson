// Detect the end of a turn from microphone energy while playback is stopped.
function voiceActivity(onSilence) {
  let noise = 0.004;
  let candidate = null;
  let lastVoice = null;
  let speaking = false;
  let finished = false;

  function sample(level, now) {
    if (finished) return;
    if (level >= Math.max(0.012, noise * 3)) {
      candidate ??= now;
      if (now - candidate >= 210) speaking = true;
      if (speaking) lastVoice = now;
      return;
    }
    candidate = null;
    if (!speaking) {
      noise = noise * 0.9 + level * 0.1;
    } else if (now - lastVoice >= 1400) {
      finished = true;
      onSilence();
    }
  }

  return { sample, heardSpeech: () => speaking };
}
