(() => {
  const panel = $('#voicePanel');
  const speak = $('#voiceSpeak');
  const interrupt = $('#voiceInterrupt');
  const approval = $('#voiceApproval');
  const state = $('#voiceState');
  const visual = createVoiceVisual($('#voiceSignal'));
  let phase = 'idle';
  let player;
  let analyser;
  let playback;
  let turn;
  let pendingId;

  function show(value, label) {
    phase = value;
    panel.dataset.phase = value;
    visual.phase(value);
    if (state.textContent !== label) state.textContent = label;
    speak.querySelector('span').textContent = value === 'recording' ? 'Enviar audio' : 'Hablar';
    speak.hidden = !['idle', 'recording', 'preparing', 'transcribing'].includes(value);
    speak.disabled = value === 'preparing' || value === 'transcribing';
    interrupt.hidden = value === 'idle';
  }

  function level(input) {
    visual.sample(input);
  }

  async function play(text, token) {
    const controller = new AbortController();
    const audio = { controller, sources: new Set(), next: 0, rate: 16000 };
    playback = audio;
    const res = await fetch(BASE + '/api/voice/speech', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({ text }), signal: controller.signal
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || 'No se pudo iniciar la síntesis.');
    }
    const samples = new Float32Array(analyser.fftSize);
    const animate = () => {
      if (playback !== audio) return;
      analyser.getFloatTimeDomainData(samples);
      level(Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length));
      audio.frame = requestAnimationFrame(animate);
    };
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let pending = '';
    let completed = false;
    try {
      while (playback === audio && turn === token) {
        const chunk = await reader.read();
        if (chunk.done) break;
        pending += decoder.decode(chunk.value, { stream: true });
        let end;
        while ((end = pending.indexOf('\n\n')) >= 0) {
          const envelope = pending.slice(0, end);
          pending = pending.slice(end + 2);
          const line = envelope.split('\n').find(row => row.startsWith('data:'));
          if (!line) continue;
          const event = JSON.parse(line.slice(5));
          if (event.kind === 'format') audio.rate = event.data.sample_rate;
          if (event.kind === 'error') throw new Error(event.data.message);
          if (event.kind === 'done') completed = true;
          if (event.kind !== 'audio') continue;
          if (phase !== 'speaking') {
            show('speaking', 'Lampson está hablando');
            audio.frame = requestAnimationFrame(animate);
          }
          const bytes = Uint8Array.from(atob(event.data.audio), value => value.charCodeAt(0));
          const pcm = new DataView(bytes.buffer);
          const buffer = player.createBuffer(1, bytes.length / 2, audio.rate);
          const samples = buffer.getChannelData(0);
          for (let i = 0; i < samples.length; i++) samples[i] = pcm.getInt16(i * 2, true) / 32768;
          const source = player.createBufferSource();
          source.buffer = buffer;
          source.connect(analyser);
          source.onended = () => audio.sources.delete(source);
          audio.sources.add(source);
          const start = Math.max(audio.next, player.currentTime + 0.035);
          source.start(start);
          audio.next = start + buffer.duration;
          while (playback === audio && audio.next > player.currentTime + 1) {
            await new Promise(resolve => setTimeout(resolve, 100));
          }
          if (playback !== audio) return;
        }
      }
      if (playback === audio && !completed) throw new Error('Se interrumpió el audio de la respuesta.');
      while (playback === audio && audio.sources.size) await new Promise(resolve => setTimeout(resolve, 80));
    } finally {
      reader.cancel().catch(() => {});
      if (playback === audio) stopPlayback();
    }
  }

  function stopPlayback() {
    const audio = playback;
    playback = null;
    if (audio) {
      audio.controller.abort();
      cancelAnimationFrame(audio.frame);
      audio.sources.forEach(source => { try { source.stop(); } catch {} });
    }
    level(0);
  }

  function stopTurn() {
    const token = turn;
    releaseTurn();
    if (token && activeRun?.onEvent === token.onEvent) $('#stop').click();
  }

  function releaseTurn() {
    turn = null;
    pendingId = null;
    approval.hidden = true;
    stopPlayback();
  }

  async function readReply(token) {
    if (!panel.open || turn !== token) return;
    if (!token.segments.length) {
      releaseTurn();
      show('idle', 'El turno terminó sin una respuesta de voz.');
      return;
    }
    const delivery = {};
    token.delivery = delivery;
    try {
      show('synthesizing', 'Preparando la respuesta de voz');
      for (const segment of token.segments) {
        await play(segment, token);
        if (turn !== token || token.delivery !== delivery) return;
      }
      releaseTurn();
      listen();
    } catch (error) {
      if (turn === token && token.delivery === delivery) {
        releaseTurn();
        show('idle', error.message);
      }
    }
  }

  function listen() {
    const activity = voiceActivity(() => window.lampsonVoiceCapture.stop());
    window.lampsonVoiceCapture.start({
      level,
      ...activity,
      phase(value, label) {
        if (!panel.open) return;
        if (value === 'idle') show(label ? 'idle' : 'starting', label || 'Enviando tu mensaje');
        else if (value === 'uploading' || value === 'transcribing') show('transcribing', 'Transcribiendo tu mensaje');
        else show(value, label);
      },
      noSpeech() {
        if (panel.open) listen();
      },
      transcript: sendVoice
    });
  }

  async function sendVoice(text) {
    if (!panel.open) return;
    if (/^(par[aá]|detente|stop)[.! ]*$/iu.test(text)) return show('idle', 'Listo para escuchar');
    const token = { session };
    turn = token;
    token.onEvent = (kind, data) => {
      if (turn !== token) return;
      if (kind === 'session') token.session = data;
      if (kind === 'busy' && !pendingId) {
        if (data.kind === 'llm') show('thinking', 'Lampson está pensando');
        if (data.kind === 'tool') show('working', 'Lampson está usando una herramienta');
        if (data.kind === 'subagents') show('working', 'Lampson está esperando a sus subagentes');
      }
      if (kind === 'tool_call' && !pendingId) show('working', 'Lampson está preparando una herramienta');
      if (kind === 'approval_request') {
        pendingId = data.id;
        $('#voiceApprovalText').textContent = data.why + ' ' + describe({ name: data.name, args: data.args });
        approval.hidden = false;
        show('approval', 'Esperando tu aprobación');
      }
      if (kind === 'approval_result') {
        approval.hidden = true;
        pendingId = null;
        show('working', data.approved ? 'Aprobado. Lampson está continuando' : 'Lampson está continuando');
      }
      if (kind === 'done') token.result = data;
    };
    try {
      // A new recording can finish while the previous tool is still stopping.
      if (busy && activeRun) await activeRun.finished;
      if (turn !== token) return;
      if (session !== token.session) {
        releaseTurn();
        show('idle', 'Volvé a la conversación anterior para continuar.');
        return;
      }
      await send(text, [], undefined, { voice: true, onEvent: token.onEvent });
      if (turn !== token) return;
      const answer = token.result?.text;
      const spoken = answer && !String(token.result.stopped).startsWith('error') ? spokenText(answer) : '';
      token.segments = (spoken.match(/[\s\S]{1,1800}(?:\s|$)|[\s\S]{1,1800}/gu) || [])
        .map(segment => segment.trim()).filter(Boolean);
      await readReply(token);
    } catch (error) {
      if (turn === token) {
        releaseTurn();
        show('idle', error.message);
      }
    }
  }

  function resumePlayer() {
    if (!player) {
      player = new AudioContext();
      analyser = player.createAnalyser();
      analyser.fftSize = 256;
      analyser.connect(player.destination);
    }
    player.resume().catch(() => {});
  }

  function closeVoice() {
    const unsent = phase === 'transcribing' ||
      (phase === 'recording' && window.lampsonVoiceCapture.heardSpeech());
    if (unsent && !confirm('¿Volver al chat y descartar el audio que todavía no enviaste?')) return;
    panel.close();
    window.lampsonVoiceCapture.cancel();
    if (turn) turn.delivery = null;
    stopPlayback();
    visual.stop();
  }

  $('#voiceOpen').onclick = () => {
    if (turn) {
      const current = activeRun?.onEvent === turn.onEvent ? activeRun.session || turn.session : turn.session;
      if (current !== session) releaseTurn();
    }
    panel.showModal();
    resumePlayer();
    if (turn?.segments) readReply(turn);
    else if (turn) show(phase, state.textContent);
    else listen();
  };
  $('#voiceClose').onclick = closeVoice;
  panel.addEventListener('cancel', event => {
    event.preventDefault();
    closeVoice();
  });
  speak.onclick = () => {
    if (phase === 'recording') return window.lampsonVoiceCapture.stop();
    resumePlayer();
    listen();
  };
  interrupt.onclick = () => {
    window.lampsonVoiceCapture.cancel();
    stopTurn();
    show('idle', 'Listo para escuchar');
  };
  async function decide(decision) {
    const id = pendingId;
    if (!id) return;
    const result = await api(BASE + '/api/approve', { id, decision });
    if (pendingId === id && (!result.ok || !result.data.ok)) show('approval', 'La aprobación ya no está activa.');
  }
  $('#voiceAllow').onclick = () => decide(true);
  $('#voiceDeny').onclick = () => decide(false);
})();
