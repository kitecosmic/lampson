// La transcripción vuelve al compositor como borrador editable.
(() => {
  const button = $('#dictate');
  const tape = $('#dictationTape');
  const action = $('#dictationFinish');
  const cancel = $('#dictateCancel');
  const phaseLabel = $('#dictationPhase');
  const timer = $('#dictationTime');
  const wave = $('#dictationWave');
  const status = $('#dictationStatus');
  const sampleRate = 16000;
  let active = null;

  function show(phase, label = '') {
    const idle = phase === 'idle';
    button.hidden = !idle;
    tape.hidden = idle;
    tape.dataset.phase = phase;
    action.hidden = phase !== 'recording';
    cancel.textContent = phase === 'recording' ? 'Descartar' : 'Cancelar';
    phaseLabel.textContent = idle ? '' : label;
    status.textContent = idle ? label : '';
    status.hidden = !idle || !label;
  }

  function release(run) {
    clearTimeout(run.timer);
    cancelAnimationFrame(run.frame);
    if (run.meter && run.meter.state !== 'closed') run.meter.close().catch(() => {});
    run.stream?.getTracks().forEach(track => track.stop());
  }

  function report(run, phase, label = '') {
    if (run.voice) run.voice.phase(phase, label);
    else show(phase, label);
  }

  function cancelJob(run) {
    if (!run.job) return;
    fetch(BASE + '/api/dictation/jobs/' + encodeURIComponent(run.job) + '/cancel', {
      method: 'POST', keepalive: true
    }).catch(() => {});
  }

  window.cancelDictation = () => {
    const run = active;
    if (!run) return;
    active = null;
    run.controller.abort();
    if (run.recorder?.state === 'recording') run.recorder.stop();
    cancelJob(run);
    release(run);
    report(run, 'idle');
  };

  async function request(run, path, body) {
    const options = { signal: run.controller.signal, cache: 'no-store' };
    if (body !== undefined) Object.assign(options, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const res = await fetch(BASE + '/api/dictation' + path, options);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const error = new Error(data.error || 'No se pudo conectar con el dictado de Lampson.');
      error.status = res.status;
      throw error;
    }
    return data;
  }

  async function wavBytes(blob, maxSeconds) {
    const context = new OfflineAudioContext(1, 1, sampleRate);
    const decoded = await context.decodeAudioData(await blob.arrayBuffer());
    const channels = Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i));
    const frames = Math.min(decoded.length, sampleRate * maxSeconds);
    const bytes = new Uint8Array(44 + frames * 2);
    const view = new DataView(bytes.buffer);
    const label = (i, text) => bytes.set(new TextEncoder().encode(text), i);
    label(0, 'RIFF');
    view.setUint32(4, bytes.length - 8, true);
    label(8, 'WAVEfmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    label(36, 'data');
    view.setUint32(40, frames * 2, true);
    for (let i = 0; i < frames; i++) {
      const mixed = channels.reduce((sum, channel) => sum + channel[i], 0) / channels.length;
      const sample = Math.min(1, Math.max(-1, mixed));
      view.setInt16(44 + i * 2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
    }
    return bytes;
  }

  function toBase64(bytes) {
    let binary = '';
    for (let i = 0; i < bytes.length; i += 16384) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
    }
    return btoa(binary);
  }

  function startMeter(run) {
    const start = performance.now();
    timer.textContent = '0:00';
    const ctx = run.voice ? null : wave.getContext('2d');
    const history = Array(40).fill(0);
    const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let analyser;
    let samples;
    try {
      run.meter = new AudioContext();
      analyser = run.meter.createAnalyser();
      analyser.fftSize = 256;
      samples = new Float32Array(analyser.fftSize);
      run.meter.createMediaStreamSource(run.stream).connect(analyser);
      run.meter.resume().catch(() => {});
    } catch {}
    const color = getComputedStyle(tape).getPropertyValue('--rubric').trim() || '#ab3c34';
    let last = -Infinity;
    let lastSecond = 0;
    function frame(now) {
      if (active !== run || run.recorder.state !== 'recording') return;
      const elapsed = Math.floor((now - start) / 1000);
      if (elapsed !== lastSecond) {
        timer.textContent = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')}`;
        lastSecond = elapsed;
      }
      if ((ctx || run.voice?.level) && now - last >= (reduceMotion ? 160 : 48)) {
        last = now;
        let level = 0;
        if (analyser) {
          analyser.getFloatTimeDomainData(samples);
          level = Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length);
          run.voice?.sample?.(level, now);
        }
        if (run.recorder.state !== 'recording') return;
        if (run.voice?.level) run.voice.level(level);
        if (ctx) {
          history.shift();
          history.push(Math.min(1, Math.sqrt(Math.max(0, level - 0.006) * 7)));
          ctx.clearRect(0, 0, wave.width, wave.height);
          ctx.fillStyle = color;
          const step = wave.width / history.length;
          history.forEach((value, i) => {
            const h = 2 + value * (wave.height - 4);
            ctx.globalAlpha = (0.26 + i / history.length * 0.68) * (value > 0.01 ? 1 : 0.55);
            ctx.fillRect(i * step, (wave.height - h) / 2, 2, h);
          });
        }
      }
      run.frame = requestAnimationFrame(frame);
    }
    run.frame = requestAnimationFrame(frame);
  }

  async function waitForResult(run, path) {
    let failures = 0;
    const deadline = Date.now() + 205000;
    while (active === run && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, failures ? 1500 : 950));
      if (active !== run) return null;
      let result;
      try {
        result = await request(run, path);
        failures = 0;
      } catch (error) {
        if (error.status && error.status < 500) throw error;
        if (++failures >= 6) throw error;
        continue;
      }
      if (result.phase === 'done') return result;
      if (result.phase === 'error') throw new Error(result.error);
      if (result.phase === 'cancelled') return null;
    }
    if (active !== run) return null;
    throw new Error('La transcripción tardó demasiado. Probá con un fragmento más corto.');
  }

  function finish(run, message, noSpeech = false) {
    release(run);
    if (active !== run) return;
    active = null;
    if (noSpeech && run.voice?.noSpeech) return run.voice.noSpeech();
    report(run, 'idle', message);
  }

  async function transcribe(run) {
    release(run);
    if (active !== run) return;
    report(run, 'uploading', 'Preparando grabación…');
    try {
      const clip = new Blob(run.chunks, { type: run.recorder.mimeType });
      if (!clip.size) return finish(run, 'La grabación quedó vacía.', true);
      const audio = await wavBytes(clip, run.maxSeconds);
      if (active !== run) return;
      const started = await request(run, '/jobs', { mode: run.mode });
      run.job = started.id;
      if (active !== run) return cancelJob(run);
      const path = '/jobs/' + encodeURIComponent(run.job);
      for (let offset = 0, index = 0; offset < audio.length; offset += run.chunkBytes, index++) {
        const end = Math.min(audio.length, offset + run.chunkBytes);
        await request(run, path, { audio: toBase64(audio.subarray(offset, end)), index, final: end === audio.length });
      }
      if (active !== run) return;
      const transcriber = { whisper: 'Whisper', parakeet: 'Parakeet' }[run.mode];
      report(run, 'transcribing', transcriber ? `${transcriber} está transcribiendo…` : 'Transcribiendo…');
      const result = await waitForResult(run, path);
      if (active !== run || session !== run.session) return;
      if (!result) return finish(run, '');
      const transcript = result.text?.trim();
      if (!transcript || (run.voice && !/[\p{L}\p{N}]/u.test(transcript))) {
        return finish(run, 'No se reconoció voz en la grabación.', true);
      }
      if (run.voice) {
        finish(run, '');
        return run.voice.transcript(transcript);
      }
      const input = $('#in');
      const gap = input.value && !/\s$/.test(input.value) ? ' ' : '';
      input.value += gap + transcript;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
      finish(run, 'Dictado agregado al borrador.');
    } catch (error) {
      cancelJob(run);
      finish(run, error.message || 'No se pudo transcribir la grabación.');
    }
  }

  async function startRecording(voice = null) {
    if (active || sessionLoading) {
      voice?.phase('idle', 'El micrófono ya está en uso.');
      return;
    }
    const run = { session, voice, controller: new AbortController(), chunks: [] };
    active = run;
    timer.textContent = '0:00';
    report(run, 'preparing', 'Preparando micrófono…');
    try {
      const config = await request(run, '');
      if (active !== run) return;
      if (!config.ready) {
        finish(run, voice ? 'Configurá un transcriptor desde Dictado.' : '');
        if (!voice) openCfg('dictation');
        return;
      }
      run.mode = config.mode;
      run.maxSeconds = config.max_seconds;
      run.chunkBytes = config.chunk_bytes;
      if (!Number.isInteger(run.chunkBytes) || run.chunkBytes < 3 || run.chunkBytes % 3 !== 0) {
        return finish(run, 'Recargá la página para actualizar el dictado.');
      }
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined' || typeof OfflineAudioContext === 'undefined') {
        return finish(run, 'El micrófono requiere un navegador compatible y acceso por HTTPS o localhost.');
      }
      run.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true } });
      if (active !== run) return release(run);
      run.recorder = new MediaRecorder(run.stream);
      run.recorder.ondataavailable = event => { if (event.data.size) run.chunks.push(event.data); };
      run.recorder.onstop = () => transcribe(run);
      run.recorder.onerror = () => finish(run, 'El navegador interrumpió la grabación.');
      run.recorder.start();
      startMeter(run);
      run.timer = setTimeout(() => {
        if (run.recorder.state !== 'recording') return;
        if (run.voice?.heardSpeech && !run.voice.heardSpeech()) finish(run, '', true);
        else run.recorder.stop();
      }, run.maxSeconds * 1000);
      report(run, 'recording', voice ? 'Escuchando' : 'Grabando');
      if (!voice) action.focus({ preventScroll: true });
      timer.title = `Se detiene a los ${run.maxSeconds} segundos`;
    } catch (error) {
      const message = error.name === 'NotAllowedError' ? 'El navegador denegó el acceso al micrófono.' : error.message;
      finish(run, message || 'No se pudo abrir el micrófono.');
    }
  }

  function stopRecording() {
    if (active?.recorder?.state === 'recording') active.recorder.stop();
  }
  window.lampsonVoiceCapture = {
    start: startRecording,
    stop: () => { if (active?.voice) stopRecording(); },
    cancel: () => { if (active?.voice) window.cancelDictation(); },
    heardSpeech: () => active?.voice?.heardSpeech?.() === true
  };
  button.onclick = () => startRecording();
  action.onclick = stopRecording;
  cancel.onclick = window.cancelDictation;
  window.addEventListener('pagehide', window.cancelDictation);
})();
