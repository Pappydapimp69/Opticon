// Animated splash. Loops forever until the player gives input; never auto-advances.
// Sequence: rain and fog, the tower rises, the eye opens, the searchlight sweeps
// and lights the letters of OPTICON one by one, the tagline fades in, then the
// prompt pulses. All drawn procedurally.

export function startSplash(canvas, { reduced = false } = {}) {
  const ctx = canvas.getContext('2d');
  let w = 0, h = 0, dpr = 1, raf = 0, t0 = performance.now(), running = true;
  const drops = Array.from({ length: 160 }, () => ({ x: Math.random(), y: Math.random(), v: 0.5 + Math.random() }));
  const fog = Array.from({ length: 7 }, (_, k) => ({ y: 0.55 + k * 0.06, s: 0.02 + Math.random() * 0.03, o: Math.random() }));
  const windows = Array.from({ length: 40 }, () => ({ x: Math.random(), y: Math.random(), on: Math.random() < 0.3 }));
  let prompt = 'Tap or press any button';

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = window.innerWidth; h = window.innerHeight;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  }
  resize();
  window.addEventListener('resize', resize);

  const ease = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : 1 - Math.pow(1 - x, 3));

  function frame(now) {
    if (!running) return;
    raf = requestAnimationFrame(frame);
    const t = (now - t0) / 1000;
    const T = reduced ? t + 6 : t; // reduced motion: start at the finished frame
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // night sky
    const sky = ctx.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, '#05070b'); sky.addColorStop(0.6, '#0b0f15'); sky.addColorStop(1, '#030405');
    ctx.fillStyle = sky; ctx.fillRect(0, 0, w, h);

    const u = Math.min(w, h);
    const cx = w / 2;
    const ground = h * 0.86;
    // distant prison walls (silhouette ring)
    ctx.fillStyle = '#0d1117';
    ctx.beginPath(); ctx.moveTo(0, ground);
    for (let x = 0; x <= w; x += u * 0.05) ctx.lineTo(x, ground - u * (0.1 + 0.015 * Math.sin(x * 0.07)));
    ctx.lineTo(w, h); ctx.lineTo(0, h); ctx.closePath(); ctx.fill();
    for (const win of windows) {
      if (!win.on) continue;
      ctx.fillStyle = `rgba(255,210,140,${0.25 + 0.2 * Math.sin(t * 2 + win.x * 20)})`;
      ctx.fillRect(win.x * w, ground - u * 0.09 + win.y * u * 0.06, u * 0.006, u * 0.01);
    }

    // the tower rises
    const rise = ease((T - 0.2) / 2.2);
    const towerW = u * 0.16, towerH = u * 0.55;
    const top = ground - towerH * rise;
    const tg = ctx.createLinearGradient(cx - towerW / 2, 0, cx + towerW / 2, 0);
    tg.addColorStop(0, '#0e0f11'); tg.addColorStop(0.5, '#25231f'); tg.addColorStop(1, '#0b0c0d');
    ctx.fillStyle = tg;
    ctx.beginPath();
    ctx.moveTo(cx - towerW * 0.62, ground); ctx.lineTo(cx - towerW * 0.45, top + towerW * 0.4);
    ctx.lineTo(cx + towerW * 0.45, top + towerW * 0.4); ctx.lineTo(cx + towerW * 0.62, ground); ctx.closePath(); ctx.fill();
    // cap
    ctx.fillStyle = '#1b1a18';
    ctx.fillRect(cx - towerW * 0.6, top + towerW * 0.28, towerW * 1.2, towerW * 0.14);
    ctx.beginPath(); ctx.moveTo(cx - towerW * 0.5, top + towerW * 0.28); ctx.lineTo(cx, top - towerW * 0.15); ctx.lineTo(cx + towerW * 0.5, top + towerW * 0.28); ctx.closePath(); ctx.fill();
    // stone courses
    ctx.strokeStyle = 'rgba(0,0,0,0.4)'; ctx.lineWidth = 1;
    for (let y = top + towerW * 0.6; y < ground; y += u * 0.03) { ctx.beginPath(); ctx.moveTo(cx - towerW * 0.5, y); ctx.lineTo(cx + towerW * 0.5, y); ctx.stroke(); }

    // the eye opens
    const eyeY = top + towerW * 0.62;
    const open = ease((T - 2.3) / 0.9);
    const eyeW = towerW * 0.36, eyeH = towerW * 0.18 * open;
    if (rise > 0.98) {
      const glow = ctx.createRadialGradient(cx, eyeY, 0, cx, eyeY, eyeW * 3);
      glow.addColorStop(0, `rgba(255,224,160,${0.5 * open})`); glow.addColorStop(1, 'rgba(255,200,120,0)');
      ctx.fillStyle = glow; ctx.beginPath(); ctx.arc(cx, eyeY, eyeW * 3, 0, 6.3); ctx.fill();
      ctx.fillStyle = '#fff1cf';
      ctx.beginPath(); ctx.ellipse(cx, eyeY, eyeW, Math.max(0.5, eyeH), 0, 0, 6.3); ctx.fill();
      ctx.fillStyle = '#0a0806';
      ctx.beginPath(); ctx.arc(cx + Math.sin(t * 0.7) * eyeW * 0.35 * open, eyeY, Math.max(0.5, eyeH * 0.8), 0, 6.3); ctx.fill();
    }

    // searchlight sweep and the title it reveals
    const titleY = h * 0.2 + u * 0.02;
    const fontSize = Math.min(w / 7.2, u * 0.16);
    const letters = 'OPTICON'.split('');
    ctx.font = `600 ${fontSize}px "Iowan Old Style", Palatino, Georgia, serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const track = fontSize * 0.28;
    const widths = letters.map((ch) => ctx.measureText(ch).width);
    const total = widths.reduce((a, b) => a + b, 0) + track * (letters.length - 1);
    const xs = []; let acc = cx - total / 2;
    for (let k = 0; k < letters.length; k++) { xs.push(acc + widths[k] / 2); acc += widths[k] + track; }
    const spacing = total / letters.length;
    const startX = xs[0];
    const sweepT = (T - 3.2) / 2.2; // 0..1 across the title, then idle sweeping
    const beamX = sweepT < 1 ? startX - spacing + ease(sweepT) * spacing * (letters.length + 1) : cx + Math.sin((T - 5.4) * 0.6) * w * 0.42;
    if (T > 3.0) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const ang = Math.atan2(titleY - eyeY, beamX - cx);
      const spread = 0.13;
      const len = Math.hypot(beamX - cx, titleY - eyeY) * 1.6;
      const bg = ctx.createRadialGradient(cx, eyeY, 0, cx, eyeY, len);
      bg.addColorStop(0, 'rgba(255,232,170,0.38)'); bg.addColorStop(1, 'rgba(255,214,140,0)');
      ctx.fillStyle = bg;
      ctx.beginPath(); ctx.moveTo(cx, eyeY);
      ctx.lineTo(cx + Math.cos(ang - spread) * len, eyeY + Math.sin(ang - spread) * len);
      ctx.lineTo(cx + Math.cos(ang + spread) * len, eyeY + Math.sin(ang + spread) * len);
      ctx.closePath(); ctx.fill();
      ctx.restore();
    }
    letters.forEach((ch, k) => {
      const lx = xs[k];
      const litOnce = sweepT * (letters.length + 1) > k + 1;
      const near = Math.max(0, 1 - Math.abs(lx - beamX) / (spacing * 1.2));
      const a = (litOnce ? 0.75 : 0.06) + near * 0.25;
      ctx.fillStyle = `rgba(243,216,146,${Math.min(1, a)})`;
      ctx.shadowColor = 'rgba(243,216,146,0.6)'; ctx.shadowBlur = near * fontSize * 0.4;
      ctx.fillText(ch, lx, titleY);
    });
    ctx.shadowBlur = 0;
    const tag = ease((T - 5.2) / 1.2);
    ctx.font = `italic ${Math.max(14, u * 0.035)}px "Iowan Old Style", Palatino, Georgia, serif`;
    ctx.fillStyle = `rgba(200,190,170,${0.85 * tag})`;
    ctx.fillText('You are always watched. Maybe.', cx, titleY + fontSize * 0.72);

    // fog bands
    for (const f of fog) {
      const x = ((t * f.s + f.o) % 1) * w * 1.6 - w * 0.3;
      const fg = ctx.createRadialGradient(x, f.y * h, 0, x, f.y * h, u * 0.5);
      fg.addColorStop(0, 'rgba(150,160,175,0.07)'); fg.addColorStop(1, 'rgba(150,160,175,0)');
      ctx.fillStyle = fg; ctx.fillRect(0, 0, w, h);
    }
    // rain
    if (!reduced) {
      ctx.strokeStyle = 'rgba(170,190,215,0.22)'; ctx.lineWidth = 1; ctx.beginPath();
      for (const d of drops) {
        const y = ((d.y + t * d.v * 0.9) % 1) * h, x = ((d.x + t * 0.03 * d.v) % 1) * w;
        ctx.moveTo(x, y); ctx.lineTo(x - 4, y + 16 * d.v);
      }
      ctx.stroke();
    }
    // prompt
    if (T > 5.8) {
      const pa = 0.45 + 0.55 * Math.abs(Math.sin((T - 5.8) * 2.2));
      ctx.font = `600 ${Math.max(15, u * 0.034)}px system-ui, sans-serif`;
      ctx.fillStyle = `rgba(243,216,146,${pa})`;
      ctx.fillText(prompt, cx, h * 0.94 - parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sab') || 0));
    }
  }
  raf = requestAnimationFrame(frame);

  return {
    setPrompt(p) { prompt = p; },
    elapsed: () => (performance.now() - t0) / 1000,
    stop() { running = false; cancelAnimationFrame(raf); window.removeEventListener('resize', resize); },
  };
}
