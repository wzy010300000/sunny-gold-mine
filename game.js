/**
 * 阳光金矿 · 像素黄金矿工（暗色夜矿精修版）
 * 纯原生实现：320x240 逻辑画布 + 整数坐标方块绘制，CSS 整数倍放大呈现像素风。
 * 机制约定：发射瞬间锁定角度，钩爪笔直抵达终点（矿物/边界）后才收回，中途不受输入影响。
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
  const AIM_SPEED = 1.8;
  const EXTEND_SPEED = 145;
  const RETRACT_SPEED = 105;
  const ROUND_TIME = 60;

  // 矿物：尺寸 / 分值 / 重量 / 发光色
  const TYPES = {
    goldSmall:  { w: 12, h: 11, value: 100, weight: 1.0, glow: 'rgba(245,197,24,0.13)', spark: '#ffe066' },
    goldBig:    { w: 20, h: 18, value: 250, weight: 2.2, glow: 'rgba(245,197,24,0.13)', spark: '#ffe066' },
    stoneSmall: { w: 13, h: 12, value: 20,  weight: 2.0, glow: null, spark: '#9aa0a6' },
    stoneBig:   { w: 20, h: 19, value: 50,  weight: 3.4, glow: null, spark: '#9aa0a6' },
    diamond:    { w: 11, h: 11, value: 500, weight: 0.6, glow: 'rgba(79,216,239,0.15)', spark: '#b8f4ff' }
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
  let particles = [];
  let animTime = 0;
  let clawOpen = 1;   // 1=张开，0=闭合
  let winchSpin = 0;
  let lastTs = 0;
  let lastTickSecond = -1;
  let flash = 0;
  let flashText = '';
  let audioCtx = null;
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

  // ---- 粒子系统 ----
  function spawnSparks(x, y, color, count) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = 20 + Math.random() * 45;
      particles.push({
        x, y,
        vx: Math.cos(a) * s,
        vy: Math.sin(a) * s - 12,
        life: 0.35 + Math.random() * 0.35,
        max: 0.7,
        color
      });
    }
  }

  function updateParticles(dt) {
    particles = particles.filter(p => {
      p.life -= dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += 90 * dt; // 重力
      return p.life > 0;
    });
  }

  function drawParticles() {
    particles.forEach(p => {
      ctx.globalAlpha = Math.max(0, Math.min(1, p.life / p.max));
      px(p.x, p.y, 2, 2, p.color);
    });
    ctx.globalAlpha = 1;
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
    stars = [];
    for (let i = 0; i < 46; i++) {
      stars.push({
        x: randInt(2, W - 2),
        y: randInt(2, GROUND_Y - 8),
        phase: Math.random() * Math.PI * 2,
        c: i % 6 === 0 ? '#dbe9ff' : i % 3 === 0 ? '#9db8e8' : '#6f8ab8'
      });
    }
    const dirtColors = ['#3b2a1c', '#4a3524', '#2c2016', '#5a3f28'];
    dirtDots = [];
    for (let i = 0; i < 110; i++) {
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
    particles = [];
    clawOpen = 1;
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
      // 角度自此刻锁定，直到收回完毕——中途输入不改变 hook.angle
      sfx('fire');
    }
  }

  // ---- 瞄准 ----
  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function angleFromPointer() {
    const dx = pointer.x - PIVOT.x;
    const dy = pointer.y - PIVOT.y;
    if (dy < 4) return hook.angle;
    return clamp(Math.atan2(dx, dy), -SWING_LIMIT, SWING_LIMIT);
  }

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
    animTime += dt;
    clouds.forEach(c => {
      c.x -= c.speed * dt;
      if (c.x < -70 * c.scale) c.x = W + 20;
    });
    if (flash > 0) flash = Math.max(0, flash - dt);
  }

  function update(dt) {
    updateAmbient(dt);
    updateParticles(dt);

    // 爪子开合：装载时闭合，其余张开
    const wantOpen = (state === 'retract' && hook.carrying) ? 0 : 1;
    clawOpen += (wantOpen - clawOpen) * Math.min(1, dt * 14);

    if (state === 'swing') {
      if (keys.left || keys.right) {
        const dir = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
        hook.angle = clamp(hook.angle + dir * AIM_SPEED * dt, -SWING_LIMIT, SWING_LIMIT);
        hook.dir = dir || hook.dir;
      } else if (usePointerAim) {
        const target = angleFromPointer();
        const diff = target - hook.angle;
        hook.angle += diff * Math.min(1, dt * 18);
        hook.dir = diff >= 0 ? 1 : -1;
      } else {
        hook.angle += hook.dir * AIM_SPEED * dt;
        if (hook.angle > SWING_LIMIT) { hook.angle = SWING_LIMIT; hook.dir = -1; }
        if (hook.angle < -SWING_LIMIT) { hook.angle = -SWING_LIMIT; hook.dir = 1; }
      }
    } else if (state === 'extend') {
      hook.len += EXTEND_SPEED * dt;
      winchSpin += dt * 9;
      const tip = hookTip();
      const hit = minerals.find(m => pointInRect(tip.x, tip.y, m, 2));
      if (hit) {
        hook.carrying = hit;
        minerals = minerals.filter(m => m !== hit);
        state = 'retract';
        spawnSparks(tip.x, tip.y, TYPES[hit.type].spark, 10);
        sfx(hit.type === 'diamond' ? 'diamond' : hit.type.startsWith('gold') ? 'gold' : 'stone');
      } else if (tip.x < 2 || tip.x > W - 2 || tip.y > H - 2) {
        state = 'retract';
      }
    } else if (state === 'retract') {
      const weight = hook.carrying ? TYPES[hook.carrying.type].weight : 0;
      hook.len -= (RETRACT_SPEED / (1 + weight * 0.55)) * dt;
      winchSpin -= dt * 7;
      if (hook.len <= HOOK_START) {
        hook.len = HOOK_START;
        if (hook.carrying) {
          const value = TYPES[hook.carrying.type].value;
          score += value;
          flashText = '+' + value;
          flash = 0.9;
          spawnSparks(PIVOT.x, GROUND_Y + 18, '#ffe066', 14);
          hook.carrying = null;
          syncHud();
        }
        state = 'swing';
      }
    }

    timeLeft -= dt;
    if (timeLeft <= 0) {
      timeLeft = 0;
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
    const bands = ['#080c18', '#0d1428', '#131d39', '#1a2749', '#243458', '#30426a'];
    const bandH = Math.ceil(GROUND_Y / bands.length);
    bands.forEach((c, i) => px(0, i * bandH, W, bandH, c));

    // 星点：三档亮度 + 轻微呼吸
    stars.forEach(s => {
      const t = Math.sin(animTime * 1.6 + s.phase);
      const c = t > 0.55 ? '#eaf2ff' : t > -0.25 ? s.c : null;
      if (c) px(s.x, s.y, 1, 1, c);
    });

    // 月晕（低透明像素环 + 十字星芒）
    px(268, 19, 48, 1, 'rgba(245,239,208,0.07)');
    px(292, -5, 1, 48, 'rgba(245,239,208,0.07)');
    px(274, 7, 36, 24, 'rgba(245,239,208,0.05)');
    px(280, 11, 24, 16, 'rgba(245,239,208,0.05)');

    // 月亮：像素月牙
    px(286, 12, 16, 16, '#f5efd0');
    px(283, 15, 22, 10, '#f5efd0');
    px(288, 9, 12, 22, '#f5efd0');
    px(290, 13, 12, 12, '#0d1428');
    px(288, 16, 12, 8, '#0d1428');
    px(289, 12, 8, 3, '#fffbe8');

    // 暗云：三层明暗
    clouds.forEach(c => {
      const x = c.x, y = c.y, s = c.scale;
      px(x + 6 * s, y + 2 * s, 18 * s, 6 * s, '#2b3a5e');
      px(x + 2 * s, y + 6 * s, 30 * s, 6 * s, '#2b3a5e');
      px(x + 10 * s, y, 12 * s, 4 * s, '#2b3a5e');
      px(x + 2 * s, y + 11 * s, 30 * s, 2 * s, '#1c2846');
      px(x + 6 * s, y + 8 * s, 18 * s, 3 * s, '#3b4c74');
      px(x + 12 * s, y + 3 * s, 8 * s, 1 * s, '#465a86');
    });

    // 远山剪影 + 顶部轮廓光
    const peaks = [[8, 24, 30], [66, 18, 44], [126, 28, 26], [196, 22, 40], [262, 26, 34]];
    peaks.forEach(([x, h, w]) => {
      for (let i = 0; i < h; i += 2) {
        const inset = Math.floor((i / h) * (w / 2));
        const y = GROUND_Y - 2 - h + i;
        px(x + inset, y, w - inset * 2, 2, i < h * 0.5 ? '#243354' : '#1a2642');
        if (i < 4) px(x + inset, y, Math.min(4, w - inset * 2), 1, '#38507e');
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

    // 土层分界高光
    px(0, GROUND_Y + 8, W, 1, '#5a412a');
    px(0, GROUND_Y + 60, W, 1, '#422f1d');
    px(0, GROUND_Y + 120, W, 1, '#392817');

    dirtDots.forEach(d => px(d.x, d.y, d.w, d.h, d.c));

    // 草丛：长短错落
    for (let x = 0; x < W; x += 8) {
      px(x, GROUND_Y - 2, 2, 2, '#4a7c55');
      if (x % 16 === 0) px(x + 3, GROUND_Y - 3, 1, 3, '#3e6b49');
    }
  }

  function drawMineral(m) {
    const x = m.x, y = m.y, w = m.w, h = m.h;
    const spec = TYPES[m.type];

    // 发光底层（金/钻）
    if (spec.glow) {
      px(x - 2, y - 2, w + 4, h + 4, spec.glow);
      px(x, y, w, h, spec.glow);
    }

    if (m.type === 'goldSmall' || m.type === 'goldBig') {
      px(x, y + 2, w, h - 2, '#f5c518');
      px(x + 1, y, w - 3, 3, '#ffe066');
      px(x + w - 3, y + 3, 3, h - 5, '#c8900a');
      px(x + 2, y + 4, 2, 2, '#fff6c0');
      px(x + 3, y + h - 3, w - 6, 2, '#d9a411');
      px(x + 4, y + 3, 1, 1, '#fffbe0');
    } else if (m.type === 'stoneSmall' || m.type === 'stoneBig') {
      px(x, y + 2, w, h - 2, '#9aa0a6');
      px(x + 1, y, w - 3, 3, '#c7ccd1');
      px(x + w - 3, y + 4, 3, h - 6, '#6b7075');
      px(x + 3, y + 6, 3, 2, '#7a7f84');
      px(x + 5, y + 9, 2, 2, '#5c6166');
    } else if (m.type === 'diamond') {
      px(x + 3, y, 5, 2, '#c9f7ff');
      px(x + 1, y + 2, 9, 2, '#7fe4f7');
      px(x, y + 4, 11, 3, '#3fc9e8');
      px(x + 2, y + 7, 7, 2, '#1d9cc4');
      px(x + 4, y + 9, 3, 2, '#11789e');
      px(x + 3, y + 3, 2, 3, '#ffffff');
      // 闪烁星芒
      if (Math.sin(animTime * 3 + m.x * 0.7) > 0.3) {
        px(x - 2, y + 5, w + 4, 1, 'rgba(184,244,255,0.55)');
        px(x + 5, y - 2, 1, h + 4, 'rgba(184,244,255,0.55)');
      }
    }
  }

  function drawMiner() {
    const x = 148, y = GROUND_Y - 20;
    // 影子
    px(x - 3, GROUND_Y - 1, 30, 2, '#1d3a28');
    // 腿
    px(x + 4, y + 15, 4, 6, '#33456b');
    px(x + 13, y + 15, 4, 6, '#33456b');
    px(x + 3, y + 20, 6, 2, '#1e2b45');
    px(x + 12, y + 20, 6, 2, '#1e2b45');
    // 身体 + 高光
    px(x + 3, y + 8, 15, 8, '#e07a1f');
    px(x + 3, y + 8, 15, 2, '#f0972e');
    px(x + 15, y + 10, 3, 6, '#a85614');
    // 手臂
    px(x, y + 9, 4, 6, '#f2c18b');
    px(x + 17, y + 9, 4, 6, '#f2c18b');
    // 头
    px(x + 6, y, 10, 9, '#f2c18b');
    px(x + 8, y + 4, 2, 2, '#2b2013');
    px(x + 12, y + 4, 2, 2, '#2b2013');
    px(x + 10, y + 7, 2, 1, '#c98a5f');
    // 安全帽 + 矿灯
    px(x + 5, y - 3, 12, 4, '#f5c518');
    px(x + 3, y + 1, 16, 2, '#c8900a');
    px(x + 6, y - 2, 10, 1, '#fff0a0');
    px(x + 9, y - 2, 3, 2, '#fffbe8');
    // 矿灯光束（朝向爪子，低透明）
    const tip = hookTip();
    const beamLen = Math.min(38, Math.hypot(tip.x - (x + 10), tip.y - (y - 1)));
    const bang = Math.atan2(tip.x - (x + 10), tip.y - (y - 1));
    const bx = x + 10 + Math.sin(bang) * beamLen * 0.5;
    const by = y - 1 + Math.cos(bang) * beamLen * 0.5;
    px(bx - 3, by - 2, 6, 4, 'rgba(255,246,192,0.05)');
    px(bx - 2, by - 1, 4, 2, 'rgba(255,246,192,0.06)');
  }

  // 绞盘：带旋转辐条的金属轮
  function drawWinch() {
    const cx = PIVOT.x;
    const cy = PIVOT.y + 2;
    px(cx - 7, cy - 2, 14, 7, '#3c2a1c');
    px(cx - 6, cy - 4, 12, 9, '#6b4c32');
    px(cx - 5, cy - 3, 10, 7, '#8a6a45');
    // 旋转辐条
    for (let i = 0; i < 4; i++) {
      const a = winchSpin + i * Math.PI / 2;
      const sx = cx + Math.round(Math.cos(a) * 3);
      const sy = cy + Math.round(Math.sin(a) * 3);
      px(sx, sy, 2, 2, '#e0cda6');
    }
    px(cx - 1, cy - 1, 2, 2, '#ffe066');
    px(cx - 5, cy - 3, 2, 2, '#fff0c0');
  }

  // 逼真绳索：链节明暗交替 + 负重轻微垂坠 + 高光
  function drawRope(tip, load) {
    const dx = tip.x - PIVOT.x;
    const dy = tip.y - PIVOT.y;
    const dist = Math.hypot(dx, dy) || 1;
    const ux = dx / dist, uy = dy / dist;
    const nx = -uy, ny = ux;
    const sag = load > 0 ? Math.min(2.4, load * 0.7) : 0;
    const segments = Math.max(1, Math.floor(dist / 3));

    for (let i = 1; i <= segments; i++) {
      const t = i / segments;
      const d = t * dist;
      const sagOffset = Math.sin(t * Math.PI) * sag;
      const x = PIVOT.x + ux * d + nx * sagOffset;
      const y = PIVOT.y + uy * d + ny * sagOffset;
      const light = i % 2 === 0;
      const c = load > 0
        ? (light ? '#8f8268' : '#5c4f3c')
        : (light ? '#b8a988' : '#6f6047');
      px(x, y, 2, 2, c);
      if (light && i % 4 === 0) px(x, y, 1, 1, '#e8dcc0');
    }
  }

  // 爪子：金属质感 + 开合动画
  function drawClaw(tip) {
    ctx.save();
    ctx.translate(Math.round(tip.x), Math.round(tip.y));
    ctx.rotate(-hook.angle);
    const spread = Math.round(clawOpen * 3);
    // 连接环
    px(-2, -6, 4, 3, '#788393');
    px(-1, -5, 2, 2, '#d8e0e8');
    // 爪身
    px(-1, -3, 2, 8, '#9aa4b0');
    px(0, -3, 1, 8, '#e2e8ef');
    // 左爪
    px(-4 - spread, 1, 2, 5, '#b8c2ce');
    px(-6 - spread, 5, 4, 2, '#d8e0e8');
    px(-6 - spread, 5, 2, 1, '#ffffff');
    // 右爪
    px(2 + spread, 1, 2, 5, '#b8c2ce');
    px(2 + spread, 5, 4, 2, '#d8e0e8');
    px(4 + spread, 5, 2, 1, '#ffffff');
    // 中心轴
    px(-2, 4, 4, 2, '#6f7885');
    ctx.restore();
  }

  function drawHook() {
    const tip = hookTip();
    const load = hook.carrying ? TYPES[hook.carrying.type].weight : 0;
    drawRope(tip, load);
    drawClaw(tip);
    drawWinch();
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
    const ux = dx / dist, uy = dy / dist;

    let maxLen = 260;
    if (ux > 0.0001) maxLen = Math.min(maxLen, (W - PIVOT.x) / ux);
    if (ux < -0.0001) maxLen = Math.min(maxLen, (0 - PIVOT.x) / ux);
    if (uy > 0.0001) maxLen = Math.min(maxLen, (H - PIVOT.y) / uy);
    for (let d = hook.len + 8; d < maxLen; d += 6) {
      const fade = 1 - d / maxLen;
      px(PIVOT.x + ux * d, PIVOT.y + uy * d, 2, 2,
        `rgba(184,244,255,${(0.2 + fade * 0.35).toFixed(2)})`);
    }

    // 准星：随呼吸微动的像素十字
    const cx = Math.round(pointer.x);
    const cy = Math.round(pointer.y);
    const pulse = Math.sin(animTime * 4) > 0.5 ? 1 : 0;
    px(cx - 9, cy, 6, 1, '#0d1b2a'); px(cx + 4, cy, 6, 1, '#0d1b2a');
    px(cx, cy - 9, 1, 6, '#0d1b2a'); px(cx, cy + 4, 1, 6, '#0d1b2a');
    px(cx - 8, cy, 4, 1, '#eaf2ff'); px(cx + 5, cy, 4, 1, '#eaf2ff');
    px(cx, cy - 8, 1, 4, '#eaf2ff'); px(cx, cy + 5, 1, 4, '#eaf2ff');
    px(cx, cy, 1, 1, pulse ? '#ffffff' : '#ffe066');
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
    drawParticles();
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
  canvas.addEventListener('pointermove', e => updatePointer(e));
  canvas.addEventListener('pointerdown', e => {
    e.preventDefault();
    updatePointer(e);
    usePointerAim = true;
    fire();
  });
  canvas.addEventListener('pointerleave', () => { usePointerAim = false; });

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
