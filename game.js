/**
 * 阳光金矿 · 像素黄金矿工
 * 纯原生实现：320x240 逻辑画布 + 整数坐标方块绘制，CSS 整数倍放大呈现像素风。
 */
(() => {
  'use strict';

  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');
  const W = canvas.width;
  const H = canvas.height;

  const ui = {
    score: document.getElementById('score'),
    level: document.getElementById('level'),
    time: document.getElementById('time'),
    overlay: document.getElementById('overlay'),
    title: document.getElementById('overlay-title'),
    msg: document.getElementById('overlay-msg'),
    btn: document.getElementById('overlay-btn'),
    progress: document.getElementById('progress-fill'),
    progressText: document.getElementById('progress-text'),
    timeItem: document.getElementById('time-item')
  };

  // ---- 参数 ----
  const GROUND_Y = 64;
  const PIVOT = { x: 160, y: 58 };
  const HOOK_START = 12;
  const SWING_LIMIT = 1.28;
  const AIM_SPEED = 1.8; // 键盘微调速度（rad/s）
  const EXTEND_SPEED = 145;
  const RETRACT_SPEED = 105;
  const ROUND_TIME = 60;

  // 矿物：尺寸 / 分值 / 重量（重量越大收回越慢）
  const TYPES = {
    goldSmall:  { w: 12, h: 11, value: 100, weight: 1.0 },
    goldBig:    { w: 20, h: 18, value: 250, weight: 2.2 },
    stoneSmall: { w: 13, h: 12, value: 20,  weight: 2.0 },
    stoneBig:   { w: 20, h: 19, value: 50,  weight: 3.4 },
    diamond:    { w: 11, h: 11, value: 500, weight: 0.6 }
  };

  // ---- 运行时状态 ----
  let state = 'menu'; // menu | swing | extend | retract | levelclear | gameover
  let score = 0;
  let level = 1;
  let goal = 650;
  let timeLeft = ROUND_TIME;
  let hook = { angle: 0, dir: 1, len: HOOK_START, carrying: null };
  let minerals = [];
  let clouds = [];
  let dirtDots = [];
  let stars = [];
  let lastTs = 0;
  let lastTickSecond = -1;
  let flash = 0;
  let flashText = '';
  let audioCtx = null;
  // 指针输入：画布 CSS 坐标 + 是否已从指针收到瞄准（无指针时退回自动摆动）
  const pointer = { x: W / 2, y: H / 2, active: false };
  let usePointerAim = false;
  const keys = { left: false, right: false };

  // ---- 工具 ----
  function randInt(min, max) {
    return min + Math.floor(Math.random() * (max - min + 1));
  }

  function px(x, y, w, h, color) {
    ctx.fillStyle = color;
    ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  }

  function rectsOverlap(a, b, pad) {
    return !(
      a.x + a.w + pad < b.x || b.x + b.w + pad < a.x ||
      a.y + a.h + pad < b.y || b.y + b.h + pad < a.y
    );
  }

  function pointInRect(x, y, r, pad) {
    return x >= r.x - pad && x <= r.x + r.w + pad &&
           y >= r.y - pad && y <= r.y + r.h + pad;
  }

  // ---- 音效（Web Audio 合成，无外部资源）----
  function ensureAudio() {
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) audioCtx = new AC();
    }
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
  }

  function tone(freq, dur, type, vol, delay) {
    if (!audioCtx) return;
    const t = audioCtx.currentTime + (delay || 0);
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type || 'square';
    osc.frequency.setValueAtTime(freq, t);
    gain.gain.setValueAtTime(vol || 0.05, t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  function sfx(name) {
    switch (name) {
      case 'fire':
        tone(220, 0.08, 'square', 0.04);
        break;
      case 'gold':
        tone(660, 0.10, 'square', 0.05);
        tone(990, 0.14, 'square', 0.05, 0.09);
        break;
      case 'diamond':
        tone(880, 0.08, 'square', 0.05);
        tone(1320, 0.10, 'square', 0.05, 0.08);
        tone(1760, 0.16, 'square', 0.04, 0.16);
        break;
      case 'stone':
        tone(120, 0.16, 'sawtooth', 0.04);
        break;
      case 'tick':
        tone(880, 0.06, 'square', 0.035);
        break;
      case 'win':
        [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.16, 'square', 0.05, i * 0.12));
        break;
      case 'lose':
        [392, 330, 262, 196].forEach((f, i) => tone(f, 0.20, 'triangle', 0.05, i * 0.14));
        break;
    }
  }

  // ---- 关卡初始化 ----
  function generateMinerals() {
    minerals = [];
    const plan = [
      ['goldSmall', 4], ['goldBig', 2],
      ['stoneSmall', 3], ['stoneBig', 2],
      ['diamond', 2]
    ];
    plan.forEach(([type, count]) => {
      const spec = TYPES[type];
      for (let i = 0; i < count; i++) {
        let placed = false;
        for (let tries = 0; tries < 100 && !placed; tries++) {
          const x = randInt(6, W - 6 - spec.w);
          const y = randInt(GROUND_Y + 22, H - 12 - spec.h);
          const box = { x, y, w: spec.w, h: spec.h };
          if (!minerals.some(m => rectsOverlap(box, m, 4))) {
            minerals.push({ type, ...box });
            placed = true;
          }
        }
      }
    });
  }

  function makeScenery() {
    clouds = [
      { x: 18,  y: 12, scale: 1,    speed: 3 },
      { x: 138, y: 28, scale: 0.75, speed: 2 },
      { x: 205, y: 8,  scale: 1.15, speed: 4 }
    ];
    // 夜空星点（固定分布，避免闪烁）
    stars = [];
    for (let i = 0; i < 40; i++) {
      stars.push({
        x: randInt(2, W - 2),
        y: randInt(2, GROUND_Y - 8),
        c: i % 5 === 0 ? '#cfe3ff' : '#7d97c4'
      });
    }

    const dirtColors = ['#3b2a1c', '#4a3524', '#2c2016'];
    dirtDots = [];
    for (let i = 0; i < 90; i++) {
      dirtDots.push({
        x: randInt(0, W),
        y: randInt(GROUND_Y + 12, H - 4),
        w: randInt(2, 4),
        h: 2,
        c: dirtColors[i % dirtColors.length]
      });
    }
  }

  // ---- 流程控制 ----
  function syncHud() {
    ui.score.textContent = score;
    ui.level.textContent = level;
    ui.time.textContent = Math.ceil(timeLeft);
    const ratio = Math.max(0, Math.min(1, score / goal));
    ui.progress.style.width = (ratio * 100).toFixed(1) + '%';
    ui.progress.setAttribute('aria-valuenow', String(score));
    ui.progressText.textContent = score + ' / ' + goal;
    ui.timeItem.classList.toggle('is-urgent', timeLeft <= 10);
  }

  function showOverlay(title, msg, btnText) {
    ui.title.textContent = title;
    ui.msg.textContent = msg;
    ui.btn.textContent = btnText;
    ui.overlay.classList.remove('hidden');
  }

  function hideOverlay() {
    ui.overlay.classList.add('hidden');
  }

  function startRound() {
    timeLeft = ROUND_TIME;
    lastTickSecond = -1;
    hook = { angle: 0, dir: 1, len: HOOK_START, carrying: null };
    flash = 0;
    generateMinerals();
    state = 'swing';
    hideOverlay();
    syncHud();
  }

  function restart() {
    level = 1;
    score = 0;
    goal = 650;
    startRound();
  }

  function nextLevel() {
    level += 1;
    goal = 650 + (level - 1) * 350;
    startRound();
  }

  function endRound() {
    if (score >= goal) {
      state = 'levelclear';
      sfx('win');
      showOverlay('过关！', `第 ${level} 关完成，得分 ${score} / ${goal}。继续挑战下一关？`, '下一关');
    } else {
      state = 'gameover';
      sfx('lose');
      showOverlay('收工啦', `时间到，得分 ${score}，目标 ${goal}。再来一次！`, '重新挖矿');
    }
  }

  function fire() {
    ensureAudio();
    if (state === 'menu') { restart(); return; }
    if (state === 'levelclear') { nextLevel(); return; }
    if (state === 'gameover') { restart(); return; }
    if (state === 'swing') {
      state = 'extend';
      sfx('fire');
    }
  }

  // ---- 瞄准 ----
  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  // 指针位置 → 爪子角度：以绞盘为顶点，向下为 0，左右各限 SWING_LIMIT
  function angleFromPointer() {
    const dx = pointer.x - PIVOT.x;
    const dy = pointer.y - PIVOT.y;
    if (dy < 4) return hook.angle; // 指针在绞盘上方时保持当前角度，避免翻转
    return clamp(Math.atan2(dx, dy), -SWING_LIMIT, SWING_LIMIT);
  }

  // 画布坐标换算（CSS 像素 → 320x240 逻辑像素）
  function toCanvasPoint(clientX, clientY) {
    const r = canvas.getBoundingClientRect();
    return {
      x: (clientX - r.left) * (W / r.width),
      y: (clientY - r.top) * (H / r.height),
      inside: clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom
    };
  }

  // ---- 更新 ----
  function hookTip() {
    return {
      x: PIVOT.x + Math.sin(hook.angle) * hook.len,
      y: PIVOT.y + Math.cos(hook.angle) * hook.len
    };
  }

  function updateAmbient(dt) {
    clouds.forEach(c => {
      c.x -= c.speed * dt;
      if (c.x < -70 * c.scale) c.x = W + 20;
    });
    if (flash > 0) flash = Math.max(0, flash - dt);
  }

  function update(dt) {
    updateAmbient(dt);

    if (state === 'swing') {
      if (keys.left || keys.right) {
        const dir = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
        hook.angle = clamp(hook.angle + dir * AIM_SPEED * dt, -SWING_LIMIT, SWING_LIMIT);
        hook.dir = dir || hook.dir;
      } else if (usePointerAim) {
        const target = angleFromPointer();
        const diff = target - hook.angle;
        // 平滑跟随，手感稳定但不拖沓
        hook.angle += diff * Math.min(1, dt * 18);
        hook.dir = diff >= 0 ? 1 : -1;
      } else {
        hook.angle += hook.dir * AIM_SPEED * dt;
        if (hook.angle > SWING_LIMIT) { hook.angle = SWING_LIMIT; hook.dir = -1; }
        if (hook.angle < -SWING_LIMIT) { hook.angle = -SWING_LIMIT; hook.dir = 1; }
      }
    } else if (state === 'extend') {
      hook.len += EXTEND_SPEED * dt;
      const tip = hookTip();
      const hit = minerals.find(m => pointInRect(tip.x, tip.y, m, 2));
      if (hit) {
        hook.carrying = hit;
        minerals = minerals.filter(m => m !== hit);
        state = 'retract';
        sfx(hit.type === 'diamond' ? 'diamond' : hit.type.startsWith('gold') ? 'gold' : 'stone');
      } else if (tip.x < 2 || tip.x > W - 2 || tip.y > H - 2) {
        state = 'retract';
      }
    } else if (state === 'retract') {
      const weight = hook.carrying ? TYPES[hook.carrying.type].weight : 0;
      hook.len -= (RETRACT_SPEED / (1 + weight * 0.55)) * dt;
      if (hook.len <= HOOK_START) {
        hook.len = HOOK_START;
        if (hook.carrying) {
          const value = TYPES[hook.carrying.type].value;
          score += value;
          flashText = '+' + value;
          flash = 0.9;
          hook.carrying = null;
          syncHud();
        }
        state = 'swing';
      }
    }

    timeLeft -= dt;
    if (timeLeft <= 0) {
      timeLeft = 0;
      // 时间到时正在携带的矿物照常结算，避免玩家吃亏
      if (hook.carrying) {
        score += TYPES[hook.carrying.type].value;
        hook.carrying = null;
      }
      syncHud();
      endRound();
      return;
    }

    const sec = Math.ceil(timeLeft);
    if (sec <= 5 && sec !== lastTickSecond) {
      lastTickSecond = sec;
      sfx('tick');
    }
    syncHud();
  }

  // ---- 绘制 ----
  function drawSky() {
    // 夜空色带：由深靛蓝渐变到地平线附近的暗紫
    const bands = ['#0a0f20', '#111934', '#182347', '#202e55', '#2a3a63'];
    const bandH = Math.ceil(GROUND_Y / bands.length);
    bands.forEach((c, i) => px(0, i * bandH, W, bandH, c));

    // 星点
    stars.forEach(s => px(s.x, s.y, 1, 1, s.c));

    // 月亮（像素月牙）：外圈暖白 + 内侧挖出夜空色形成弯月
    px(286, 12, 16, 16, '#f5efd0');
    px(283, 15, 22, 10, '#f5efd0');
    px(288, 9, 12, 22, '#f5efd0');
    px(290, 13, 12, 12, '#111934');
    px(288, 16, 12, 8, '#111934');
    px(289, 12, 8, 3, '#fffbe8');

    // 暗色云朵（夜云带冷灰蓝高光）
    clouds.forEach(c => {
      const x = c.x, y = c.y, s = c.scale;
      px(x + 6 * s, y + 2 * s, 18 * s, 6 * s, '#2b3a5e');
      px(x + 2 * s, y + 6 * s, 30 * s, 6 * s, '#2b3a5e');
      px(x + 10 * s, y, 12 * s, 4 * s, '#2b3a5e');
      px(x + 2 * s, y + 11 * s, 30 * s, 2 * s, '#1c2846');
      px(x + 6 * s, y + 8 * s, 18 * s, 3 * s, '#3b4c74');
    });

    // 远山剪影
    const peaks = [[8, 24, 30], [66, 18, 44], [126, 28, 26], [196, 22, 40], [262, 26, 34]];
    peaks.forEach(([x, h, w]) => {
      for (let i = 0; i < h; i += 2) {
        const inset = Math.floor((i / h) * (w / 2));
        px(x + inset, GROUND_Y - 2 - h + i, w - inset * 2, 2, i < h * 0.5 ? '#243354' : '#1a2642');
      }
    });
  }

  function drawGround() {
    px(0, GROUND_Y, W, 5, '#2f5a3e');
    px(0, GROUND_Y + 5, W, 3, '#23412c');
    px(0, GROUND_Y + 8, W, H - GROUND_Y - 8, '#3b2a1c');
    px(0, GROUND_Y + 8, W, 18, '#463221');
    px(0, GROUND_Y + 60, W, 20, '#332417');
    px(0, GROUND_Y + 120, W, H - GROUND_Y - 128, '#2b1e13');
    dirtDots.forEach(d => px(d.x, d.y, d.w, d.h, d.c));
    for (let x = 0; x < W; x += 8) px(x, GROUND_Y - 2, 2, 2, '#4a7c55');
  }

  function drawMineral(m) {
    const x = m.x, y = m.y, w = m.w, h = m.h;
    if (m.type === 'goldSmall' || m.type === 'goldBig') {
      px(x, y + 2, w, h - 2, '#f5c518');
      px(x + 1, y, w - 3, 3, '#ffe066');
      px(x + w - 3, y + 3, 3, h - 5, '#c8900a');
      px(x + 2, y + 4, 2, 2, '#fff6c0');
      px(x + 3, y + h - 3, w - 6, 2, '#d9a411');
    } else if (m.type === 'stoneSmall' || m.type === 'stoneBig') {
      px(x, y + 2, w, h - 2, '#9aa0a6');
      px(x + 1, y, w - 3, 3, '#c7ccd1');
      px(x + w - 3, y + 4, 3, h - 6, '#6b7075');
      px(x + 3, y + 6, 3, 2, '#7a7f84');
    } else if (m.type === 'diamond') {
      px(x + 3, y, 5, 2, '#c9f7ff');
      px(x + 1, y + 2, 9, 2, '#7fe4f7');
      px(x, y + 4, 11, 3, '#3fc9e8');
      px(x + 2, y + 7, 7, 2, '#1d9cc4');
      px(x + 4, y + 9, 3, 2, '#11789e');
      px(x + 3, y + 3, 2, 3, '#ffffff');
    }
  }

  function drawMiner() {
    const x = 148, y = GROUND_Y - 20;
    px(x - 2, GROUND_Y - 1, 28, 2, '#3d6b2c');
    px(x + 4, y + 15, 4, 6, '#33456b');
    px(x + 13, y + 15, 4, 6, '#33456b');
    px(x + 3, y + 8, 15, 8, '#e07a1f');
    px(x + 3, y + 8, 15, 2, '#f0972e');
    px(x, y + 9, 4, 6, '#f2c18b');
    px(x + 17, y + 9, 4, 6, '#f2c18b');
    px(x + 6, y, 10, 9, '#f2c18b');
    px(x + 8, y + 4, 2, 2, '#2b2013');
    px(x + 12, y + 4, 2, 2, '#2b2013');
    px(x + 5, y - 3, 12, 4, '#f5c518');
    px(x + 3, y + 1, 16, 2, '#c8900a');
    px(156, GROUND_Y - 6, 8, 6, '#5a3a1c');
    px(158, GROUND_Y - 4, 4, 2, '#c0c0c0');
  }

  function drawHook() {
    const tip = hookTip();
    const steps = Math.ceil(hook.len / 2);
    for (let i = 1; i <= steps; i++) {
      const f = (i * 2) / hook.len;
      px(
        PIVOT.x + (tip.x - PIVOT.x) * f,
        PIVOT.y + (tip.y - PIVOT.y) * f,
        1, 1, '#3a2a18'
      );
    }

    ctx.save();
    ctx.translate(Math.round(tip.x), Math.round(tip.y));
    ctx.rotate(-hook.angle);
    const open = hook.carrying ? 0 : 2;
    px(-1, -4, 2, 8, '#c9ced4');
    px(-4 - open, 0, 2, 5, '#e2e6ea');
    px(-6 - open, 4, 4, 2, '#e2e6ea');
    px(2 + open, 0, 2, 5, '#e2e6ea');
    px(2 + open, 4, 4, 2, '#e2e6ea');
    px(-2, 3, 4, 2, '#9aa0a6');
    ctx.restore();

    if (hook.carrying) {
      const m = hook.carrying;
      drawMineral({ type: m.type, x: tip.x - m.w / 2, y: tip.y + 3, w: m.w, h: m.h });
    }
  }

  // 瞄准辅助：绞盘到指针的虚线 + 像素准星（仅待机瞄准时显示）
  function drawAimGuide() {
    if (state !== 'swing' || !usePointerAim || pointer.x < 0 || pointer.x > W) return;

    const tip = hookTip();
    const dx = tip.x - PIVOT.x;
    const dy = tip.y - PIVOT.y;
    const dist = Math.hypot(dx, dy) || 1;
    const ux = dx / dist;
    const uy = dy / dist;

    // 虚线：从爪子尖端沿瞄准方向延伸到画布边缘
    let maxLen = 260;
    if (ux > 0.0001) maxLen = Math.min(maxLen, (W - PIVOT.x) / ux);
    if (ux < -0.0001) maxLen = Math.min(maxLen, (0 - PIVOT.x) / ux);
    if (uy > 0.0001) maxLen = Math.min(maxLen, (H - PIVOT.y) / uy);
    for (let d = hook.len + 8; d < maxLen; d += 6) {
      px(PIVOT.x + ux * d, PIVOT.y + uy * d, 2, 2, 'rgba(255,255,255,0.55)');
    }

    // 准星：指针处的像素十字
    const cx = Math.round(pointer.x);
    const cy = Math.round(pointer.y);
    const c = '#ffffff';
    const edge = '#0d1b2a';
    px(cx - 9, cy, 6, 1, edge); px(cx + 4, cy, 6, 1, edge);
    px(cx, cy - 9, 1, 6, edge); px(cx, cy + 4, 1, 6, edge);
    px(cx - 8, cy, 4, 1, c); px(cx + 5, cy, 4, 1, c);
    px(cx, cy - 8, 1, 4, c); px(cx, cy + 5, 1, 4, c);
    px(cx, cy, 1, 1, '#ffe066');
  }

  function drawFlash() {
    if (flash <= 0) return;
    ctx.save();
    ctx.globalAlpha = Math.min(1, flash * 1.5);
    ctx.font = 'bold 14px monospace';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#0d1b2a';
    ctx.fillText(flashText, 161, GROUND_Y + 25);
    ctx.fillStyle = '#ffe066';
    ctx.fillText(flashText, 160, GROUND_Y + 24);
    ctx.restore();
  }

  function draw() {
    ctx.clearRect(0, 0, W, H);
    drawSky();
    drawGround();
    minerals.forEach(drawMineral);
    drawMiner();
    drawAimGuide();
    drawHook();
    drawFlash();
  }

  // ---- 主循环 ----
  function loop(ts) {
    if (!lastTs) lastTs = ts;
    const dt = Math.min(0.05, (ts - lastTs) / 1000);
    lastTs = ts;

    const playing = state === 'swing' || state === 'extend' || state === 'retract';
    if (playing) update(dt);
    else updateAmbient(dt);

    draw();
    requestAnimationFrame(loop);
  }

  // ---- 输入 ----
  function updatePointer(e) {
    const p = toCanvasPoint(e.clientX, e.clientY);
    pointer.x = p.x;
    pointer.y = p.y;
    pointer.active = true;
    if (p.inside) usePointerAim = true;
  }

  ui.btn.addEventListener('pointerdown', e => e.stopPropagation());
  ui.btn.addEventListener('click', e => {
    e.stopPropagation();
    fire();
  });
  ui.overlay.addEventListener('pointerdown', e => {
    e.preventDefault();
    fire();
  });

  canvas.addEventListener('pointermove', e => {
    updatePointer(e);
  });
  canvas.addEventListener('pointerdown', e => {
    e.preventDefault();
    updatePointer(e);
    usePointerAim = true;
    fire();
  });
  canvas.addEventListener('pointerleave', () => {
    // 指针离开画布后停用跟随，交还给键盘/自动摆动
    usePointerAim = false;
  });

  window.addEventListener('keydown', e => {
    if (e.code === 'ArrowLeft') { keys.left = true; e.preventDefault(); }
    if (e.code === 'ArrowRight') { keys.right = true; e.preventDefault(); }
    if (e.code === 'Space' || e.code === 'Enter') {
      e.preventDefault();
      if (!e.repeat) fire();
    }
  });
  window.addEventListener('keyup', e => {
    if (e.code === 'ArrowLeft') keys.left = false;
    if (e.code === 'ArrowRight') keys.right = false;
  });
  window.addEventListener('blur', () => {
    keys.left = false;
    keys.right = false;
  });

  // ---- 启动 ----
  makeScenery();
  generateMinerals();
  syncHud();
  requestAnimationFrame(loop);
})();
