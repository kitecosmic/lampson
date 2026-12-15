function createVoiceVisual(canvas) {
  const ctx = canvas.getContext('2d');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const nodes = [
    [465, 71], [433, 66], [402, 80], [377, 105], [361, 138], [350, 175],
    [367, 210], [394, 237], [424, 256], [452, 260], [468, 238],
    [464, 104], [433, 101], [401, 121], [379, 155], [390, 185],
    [380, 204], [412, 220], [453, 222], [450, 193], [421, 185],
    [425, 149], [459, 151], [448, 125], [462, 178], [404, 154]
  ];
  const links = [
    [0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7], [7, 8], [8, 9], [9, 10],
    [0, 11], [1, 12], [2, 12], [3, 13], [4, 14], [5, 14], [6, 16], [7, 17], [8, 17],
    [9, 18], [10, 18], [11, 12], [11, 23], [12, 13], [12, 23], [13, 25], [14, 15],
    [14, 25], [15, 16], [15, 20], [16, 17], [17, 18], [17, 20], [18, 19], [19, 20],
    [19, 24], [20, 21], [21, 22], [21, 23], [21, 25], [22, 23], [22, 24]
  ];
  const outline = new Path2D('M474 89C469 64 447 54 425 59C408 59 396 68 388 82C366 83 351 102 352 124C335 138 331 160 340 176C332 197 344 220 364 226C369 243 387 252 403 248C414 272 440 279 460 264C471 256 475 246 474 227Z');
  const input = '#9bffda';
  const reply = '#ffa575';
  const thought = '#bfb4ff';
  const levels = Array(31).fill(0);
  let phase = 'idle';
  let frame = 0;
  let level = 0;
  let lastSample = 0;
  let width = 0;
  let height = 0;

  function dot(x, y, radius) {
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
  }

  function perimeter(outer, color, rotation) {
    ctx.save();
    ctx.strokeStyle = '#5a867b';
    ctx.lineWidth = 1;
    for (const side of [1, -1]) {
      ctx.save();
      ctx.translate(480, 0);
      ctx.scale(side, 1);
      for (const [index, offset] of [0, 10, 20].entries()) {
        ctx.globalAlpha = 0.54 - index * 0.1;
        ctx.beginPath();
        ctx.moveTo(460 - outer, 113 - offset);
        ctx.lineTo(302 - offset, 113 - offset);
        ctx.lineTo(262 - offset, 76 - offset);
        ctx.lineTo(157, 76 - offset);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(460 - outer, 236 + offset);
        ctx.lineTo(312 - offset, 236 + offset);
        ctx.lineTo(271 - offset, 280 + offset);
        ctx.lineTo(173, 280 + offset);
        ctx.stroke();
      }
      ctx.restore();
    }

    ctx.translate(480, 175);
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.29;
    ctx.beginPath();
    ctx.ellipse(0, 0, 166, 132, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    for (let i = 0; i < 80; i++) {
      const angle = i * Math.PI / 40;
      const x = Math.cos(angle);
      const y = Math.sin(angle);
      const long = i % 10 === 0 ? 8 : 3;
      ctx.moveTo(x * 176, y * 142);
      ctx.lineTo(x * (176 + long), y * (142 + long));
    }
    ctx.stroke();
    ctx.globalAlpha = 0.9;
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (const side of [0, Math.PI]) {
      const start = side + rotation + Math.PI * 0.22;
      ctx.ellipse(0, 0, 176, 142, 0, start, start + Math.PI * 0.17);
      ctx.stroke();
      ctx.beginPath();
    }
    ctx.restore();
  }

  function channel(from, to, active, color, y, seconds) {
    ctx.strokeStyle = '#426b66';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(from, y);
    ctx.lineTo(to, y);
    ctx.stroke();
    ctx.fillStyle = active ? color : '#6f9c8f';
    dot(from, y, 3.2);
    dot(to, y, 3.2);
    if (!active) return;
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.shadowColor = color;
    ctx.shadowBlur = 10;
    ctx.beginPath();
    levels.forEach((_, index) => {
      const position = index / (levels.length - 1);
      const x = from + (to - from) * position;
      const amplitude = levels[levels.length - 1 - index];
      const peak = Math.sin(Math.PI * position) * Math.min(1, amplitude * 8) * 58;
      const offset = index % 2 === 0 ? peak : -peak;
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y + offset);
    });
    ctx.stroke();
    ctx.shadowBlur = 0;
    if (level > 0.008 && !reducedMotion.matches) {
      const progress = (seconds * 1.6) % 1;
      ctx.globalAlpha = Math.sin(progress * Math.PI);
      ctx.shadowColor = color;
      ctx.shadowBlur = 12;
      dot(from + (to - from) * progress, y, 4);
      ctx.shadowBlur = 0;
      ctx.globalAlpha = 1;
    }
  }

  function hemisphere(right, color, motion, seconds) {
    ctx.save();
    if (right) {
      ctx.translate(960, 0);
      ctx.scale(-1, 1);
    }
    ctx.save();
    ctx.translate(-4, 6);
    ctx.fillStyle = '#081416';
    ctx.fill(outline);
    ctx.strokeStyle = '#477369';
    ctx.stroke(outline);
    ctx.restore();
    const fill = ctx.createLinearGradient(336, 240, 474, 66);
    fill.addColorStop(0, '#0e2225');
    fill.addColorStop(0.55, '#193333');
    fill.addColorStop(1, '#2a4a47');
    ctx.fillStyle = fill;
    ctx.fill(outline);
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.88;
    ctx.shadowColor = color;
    ctx.shadowBlur = 17;
    ctx.lineWidth = 1.45;
    ctx.stroke(outline);
    ctx.shadowBlur = 0;
    ctx.globalAlpha = 1;
    ctx.strokeStyle = '#6c9f92';
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    for (const [a, b] of links) {
      ctx.moveTo(...nodes[a]);
      ctx.lineTo(...nodes[b]);
    }
    ctx.stroke();
    for (const [index, [x, y]] of nodes.entries()) {
      ctx.fillStyle = index % 4 === 0 ? color : '#8bbcaf';
      if (index % 4 === 0) {
        ctx.shadowColor = color;
        ctx.shadowBlur = 8;
        ctx.fillRect(x - 2, y - 2, 4, 4);
        ctx.shadowBlur = 0;
      } else dot(x, y, 1.6);
    }
    if (motion) {
      ctx.fillStyle = color;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.4;
      for (let pulse = 0; pulse < 6; pulse++) {
        const progress = seconds * 1.35 + pulse * 0.29 + (right ? 0.65 : 0);
        const edge = (Math.floor(progress) + pulse * 7) % links.length;
        const [a, b] = links[edge];
        const [x, y] = nodes[a];
        const [endX, endY] = nodes[b];
        const t = progress % 1;
        const trail = Math.max(0, t - 0.45);
        const tipX = x + (endX - x) * t;
        const tipY = y + (endY - y) * t;
        const brightness = Math.sin(t * Math.PI);
        ctx.globalAlpha = brightness * 0.62;
        ctx.beginPath();
        ctx.moveTo(x + (endX - x) * trail, y + (endY - y) * trail);
        ctx.lineTo(tipX, tipY);
        ctx.stroke();
        ctx.globalAlpha = brightness;
        ctx.shadowColor = color;
        ctx.shadowBlur = 9;
        dot(tipX, tipY, 3.7);
        ctx.shadowBlur = 0;
      }
    }
    ctx.restore();
  }

  function draw(now) {
    frame = 0;
    if (!width || !height) return;
    const scale = Math.min(width / 720, height / 360);
    const outer = Math.max(28, (960 - width / scale) / 2 + 20);
    const listening = phase === 'recording';
    const speaking = phase === 'speaking';
    const processing = ['thinking', 'working', 'transcribing', 'synthesizing'].includes(phase);
    const motion = !reducedMotion.matches;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.setTransform(scale, 0, 0, scale, width / 2 - 480 * scale, height / 2 - 180 * scale);
    if (now - lastSample > 42) {
      levels.shift();
      levels.push(level);
      lastSample = now;
    }
    const accent = speaking ? reply : processing ? thought : input;
    perimeter(outer, accent, processing && motion ? now / 3600 : 0);
    channel(outer, 332, listening, input, 175, now / 1000);
    channel(628, 960 - outer, speaking, reply, 175, now / 1000);
    hemisphere(false, listening ? input : processing ? thought : '#7fa697', processing && motion, now / 1000);
    hemisphere(true, speaking ? reply : processing ? thought : '#7fa697', processing && motion, now / 1000);
    if (processing && motion) schedule();
  }

  function schedule() {
    if (ctx && !frame && canvas.getClientRects().length) frame = requestAnimationFrame(draw);
  }

  const resize = new ResizeObserver(([entry]) => {
    const pixelRatio = Math.min(2, devicePixelRatio || 1);
    width = Math.round(entry.contentRect.width * pixelRatio);
    height = Math.round(entry.contentRect.height * pixelRatio);
    if (!width || !height) return;
    canvas.width = width;
    canvas.height = height;
    schedule();
  });
  resize.observe(canvas);
  reducedMotion.addEventListener('change', schedule);

  return {
    phase(value) {
      if (value !== phase) {
        level = 0;
        levels.fill(0);
      }
      phase = value;
      schedule();
    },
    sample(value) {
      level = value;
      if (!reducedMotion.matches) schedule();
    },
    stop() {
      cancelAnimationFrame(frame);
      frame = 0;
    }
  };
}
