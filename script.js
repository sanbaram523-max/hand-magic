const video = document.getElementById('video');
const canvas = document.getElementById('overlay');
const ctx = canvas.getContext('2d');
const whiteout = document.getElementById('whiteout');
const spellText = document.getElementById('spellText');
const stage = document.getElementById('stage');
const statusEl = document.getElementById('status');
const startBtn = document.getElementById('startBtn');

let camera = null;

const DEFAULT_STATUS = '🤞 손가락 꼬기 / 👊 두 주먹 모으기 / 🙏 양손 검지·중지 합장';

// ---------- Gesture state ----------
const HOLD_TIME = 350;     // ms - 제스처 유지 시간 (오작동 방지)
const COOLDOWN_TIME = 5500; // ms - 효과 재발동 쿨다운

let heldGesture = null;
let gestureHoldStart = null;
let lastTriggerTime = -Infinity;

// ---------- Effect state ----------
const PHASE = { IDLE: 'idle', FORM: 'form', COLLAPSE: 'collapse', FLASH: 'flash', FADE: 'fade' };
let phase = PHASE.IDLE;
let phaseStart = 0;
let effectCenter = { x: 0, y: 0 };
let particles = [];
let shockwaves = [];
let currentEffect = null;

const EFFECTS = {
  gargantua: {
    incantation: '영역전개. 무량공처',
    forming: '🌀 가르강튀아 생성 중...',
    climax: '✨ 모든 것이 하얗게...',
    flashColor: '255,255,255',
    durations: { form: 1600, collapse: 1000, flash: 900, fade: 1000 },
    hueRange: [25, 65],
  },
  mahaera: {
    incantation: '후루베유라유라...',
    forming: '👹 마기가 모여든다...',
    climax: '💥 마허라!!',
    flashColor: '120,0,0',
    durations: { form: 1000, collapse: 700, flash: 700, fade: 1000 },
    hueRange: [0, 12],
  },
  bokma: {
    incantation: '영역전개. 복마어주자',
    forming: '💧 물방울이 떨어진다...',
    climax: '⛩️ 영역전개...',
    flashColor: '10,30,40',
    durations: { form: 1100, collapse: 1400, flash: 2200, fade: 1200 },
    hueRange: [185, 200],
  },
};

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

// 관절(b)에서 a->b 와 b->c 벡터 사이의 굽힘 각도 (0 = 일직선/펴짐, 클수록 굽음)
// 손목 기준 거리와 달리 손이 회전/뒤집혀도 손가락 자체의 굽은 정도는 거의 그대로라 안정적
function jointBendAngle(a, b, c) {
  const v1x = b.x - a.x;
  const v1y = b.y - a.y;
  const v2x = c.x - b.x;
  const v2y = c.y - b.y;
  const m1 = Math.hypot(v1x, v1y);
  const m2 = Math.hypot(v2x, v2y);
  if (m1 === 0 || m2 === 0) return 0;
  const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (m1 * m2)));
  return Math.acos(cos);
}

const CURL_THRESHOLD = 0.6;   // 이 이상 굽으면 "접힘"
const EXTEND_THRESHOLD = 0.4; // 이 이하로 펴져 있으면 "폄"

function fingerBend(lm, mcpIdx, pipIdx, tipIdx) {
  return jointBendAngle(lm[mcpIdx], lm[pipIdx], lm[tipIdx]);
}

// 검지 + 중지를 꼰 모양 감지 (다른 손가락은 접힘)
function isCrossedFingers(lm) {
  const indexExtended = fingerBend(lm, 5, 6, 8) < EXTEND_THRESHOLD;
  const middleExtended = fingerBend(lm, 9, 10, 12) < EXTEND_THRESHOLD;
  const ringCurled = fingerBend(lm, 13, 14, 16) > CURL_THRESHOLD;
  const pinkyCurled = fingerBend(lm, 17, 18, 20) > CURL_THRESHOLD;

  const handScale = dist(lm[0], lm[9]) || 0.001;
  const tipDist = dist(lm[8], lm[12]);
  const crossed = tipDist < handScale * 0.6;

  return indexExtended && middleExtended && ringCurled && pinkyCurled && crossed;
}

// 주먹(손가락이 모두 접힘) 감지
function isFist(lm) {
  const indexCurled = fingerBend(lm, 5, 6, 8) > CURL_THRESHOLD;
  const middleCurled = fingerBend(lm, 9, 10, 12) > CURL_THRESHOLD;
  const ringCurled = fingerBend(lm, 13, 14, 16) > CURL_THRESHOLD;
  const pinkyCurled = fingerBend(lm, 17, 18, 20) > CURL_THRESHOLD;
  return indexCurled && middleCurled && ringCurled && pinkyCurled;
}

// 두 주먹을 위/아래로 가까이 모은 모양 감지
function isFistStack(lm1, lm2) {
  if (!isFist(lm1) || !isFist(lm2)) return false;

  const c1 = lm1[9];
  const c2 = lm2[9];
  const scale = (dist(lm1[0], lm1[9]) + dist(lm2[0], lm2[9])) / 2 || 0.001;

  const dx = Math.abs(c1.x - c2.x);
  const dy = Math.abs(c1.y - c2.y);

  // 두 주먹이 위아래로 가깝게(거의 맞닿게) 모여 있는지 확인
  return dx < scale * 1.1 && dy < scale * 1.8;
}

// 양손 검지+중지를 펴서 손끝을 맞댄 합장 모양 감지 (영역전개)
function isDomainSteeple(lm1, lm2) {
  for (const lm of [lm1, lm2]) {
    const indexExtended = fingerBend(lm, 5, 6, 8) < EXTEND_THRESHOLD;
    const middleExtended = fingerBend(lm, 9, 10, 12) < EXTEND_THRESHOLD;
    const ringCurled = fingerBend(lm, 13, 14, 16) > CURL_THRESHOLD;
    const pinkyCurled = fingerBend(lm, 17, 18, 20) > CURL_THRESHOLD;
    const pointingUp = lm[8].y < lm[0].y;
    if (!(indexExtended && middleExtended && ringCurled && pinkyCurled && pointingUp)) return false;
  }

  const scale = (dist(lm1[0], lm1[9]) + dist(lm2[0], lm2[9])) / 2 || 0.001;
  const tipGap = dist(lm1[8], lm2[8]);
  return tipGap < scale * 0.9;
}

// ---------- Particle system ----------
function spawnParticles(cx, cy, w, h, hueRange) {
  particles = [];
  const maxRadius = Math.hypot(w, h) / 1.6;
  const count = 220;
  for (let i = 0; i < count; i++) {
    particles.push({
      angle: Math.random() * Math.PI * 2,
      radius: maxRadius * (0.4 + Math.random() * 0.6),
      angularSpeed: (0.4 + Math.random() * 1.2) * (Math.random() < 0.5 ? 1 : -1) * 0.001,
      size: 1 + Math.random() * 2.5,
      hue: hueRange[0] + Math.random() * (hueRange[1] - hueRange[0]),
    });
  }
}

function updateAndDrawParticles(cx, cy, dt, progress) {
  // progress: 0(시작) ~ 1(완전 수축)
  const pull = 0.05 + progress * 0.6;
  for (const p of particles) {
    p.radius -= (p.radius * pull * dt) / 1000 + 0.05;
    p.angle += p.angularSpeed * dt * (1 + progress * 6);
    if (p.radius < 2) p.radius = 2;

    const x = cx + Math.cos(p.angle) * p.radius;
    const y = cy + Math.sin(p.angle) * p.radius * 0.55; // 납작한 강착원반 형태
    const alpha = Math.min(1, p.radius / 40) * (1 - progress * 0.7);

    ctx.beginPath();
    ctx.fillStyle = `hsla(${p.hue}, 100%, ${60 + progress * 30}%, ${Math.max(0, alpha)})`;
    ctx.arc(x, y, p.size, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawAccretionDisk(cx, cy, radius, glowStrength) {
  ctx.save();
  ctx.translate(cx, cy);

  // 강착원반 (납작한 타원, 그라데이션)
  const diskGrad = ctx.createLinearGradient(-radius * 1.8, 0, radius * 1.8, 0);
  diskGrad.addColorStop(0, 'rgba(255,255,255,0)');
  diskGrad.addColorStop(0.35, `rgba(255,200,120,${0.85 * glowStrength})`);
  diskGrad.addColorStop(0.5, `rgba(255,255,255,${glowStrength})`);
  diskGrad.addColorStop(0.65, `rgba(255,200,120,${0.85 * glowStrength})`);
  diskGrad.addColorStop(1, 'rgba(255,255,255,0)');

  ctx.scale(1, 0.45);
  ctx.beginPath();
  ctx.arc(0, 0, radius * 1.8, 0, Math.PI * 2);
  ctx.fillStyle = diskGrad;
  ctx.fill();
  ctx.restore();

  // 빛이 휘어 보이는 위쪽 고리
  ctx.save();
  ctx.translate(cx, cy);
  ctx.beginPath();
  ctx.ellipse(0, 0, radius * 1.5, radius * 1.5, 0, Math.PI, Math.PI * 2);
  ctx.strokeStyle = `rgba(255,235,200,${glowStrength})`;
  ctx.lineWidth = radius * 0.18;
  ctx.shadowColor = 'rgba(255,200,120,0.9)';
  ctx.shadowBlur = radius * 0.6;
  ctx.stroke();
  ctx.restore();

  // 중심 블랙홀 (사건의 지평선)
  ctx.beginPath();
  ctx.fillStyle = '#000';
  ctx.arc(cx, cy, radius * 0.85, 0, Math.PI * 2);
  ctx.fill();
}

function drawShockwaves(cx, cy) {
  for (const ring of shockwaves) {
    if (ring.alpha <= 0) continue;
    ctx.beginPath();
    ctx.arc(cx, cy, ring.radius, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(255,60,40,${ring.alpha})`;
    ctx.lineWidth = 6;
    ctx.shadowColor = 'rgba(255,40,20,0.9)';
    ctx.shadowBlur = 20;
    ctx.stroke();
  }
}

function updateShockwaves(dt) {
  for (const ring of shockwaves) {
    ring.radius += dt * 0.8;
    ring.alpha -= dt * 0.0015;
  }
}

function drawMahaeraStamp(cx, cy, t, w, h) {
  // t: 0(임팩트 직후, 크고 투명) -> 1(안착, 작고 진함)
  const ease = 1 - Math.pow(1 - t, 3);
  const baseSize = Math.min(w, h) * 0.5;
  const size = baseSize * (2.4 - 1.4 * ease);
  const alpha = Math.min(1, t * 2);

  ctx.save();
  ctx.translate(cx, cy);
  ctx.font = `900 ${size}px "Noto Serif KR", serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = `rgba(220,20,20,${alpha})`;
  ctx.shadowColor = 'rgba(255,30,30,0.9)';
  ctx.shadowBlur = size * 0.25;
  ctx.fillText('魔', 0, 0);
  ctx.restore();
}

// ---------- 복마어주자 (영역전개) ----------
function drawDroplet(cx, y, size, alpha) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  ctx.ellipse(cx, y, size * 0.55, size, 0, 0, Math.PI * 2);
  const grad = ctx.createRadialGradient(cx - size * 0.2, y - size * 0.3, size * 0.1, cx, y, size);
  grad.addColorStop(0, 'rgba(220,250,255,0.95)');
  grad.addColorStop(1, 'rgba(80,180,210,0.55)');
  ctx.fillStyle = grad;
  ctx.shadowColor = 'rgba(120,220,255,0.9)';
  ctx.shadowBlur = size * 1.2;
  ctx.fill();
  ctx.restore();
}

function drawRipples(cx, cy, t, w) {
  // t: 0~1, 물방울 착수 후 퍼지는 동심원
  for (let i = 0; i < 3; i++) {
    const rt = t - i * 0.15;
    if (rt <= 0) continue;
    const radius = rt * w * 0.5;
    const alpha = Math.max(0, 0.8 * (1 - rt));
    ctx.beginPath();
    ctx.ellipse(cx, cy, radius, radius * 0.35, 0, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(140,230,255,${alpha})`;
    ctx.lineWidth = 3;
    ctx.shadowColor = 'rgba(120,220,255,0.8)';
    ctx.shadowBlur = 12;
    ctx.stroke();
  }
  ctx.shadowBlur = 0;
}

function drawShrine(cx, baseY, size, alpha, mirrored) {
  // 단순화한 어주자(불당) 실루엣: 기단 + 기둥 + 2단 지붕
  ctx.save();
  ctx.translate(cx, baseY);
  if (mirrored) ctx.scale(1, -1);
  ctx.globalAlpha = alpha;

  const fill = '#120303';
  const glow = 'rgba(255,90,30,0.95)';
  ctx.lineWidth = Math.max(1.5, size * 0.02);
  ctx.strokeStyle = glow;
  ctx.shadowColor = 'rgba(255,70,20,0.8)';
  ctx.shadowBlur = size * 0.12;

  // 기단 (2단)
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.rect(-size * 0.75, -size * 0.1, size * 1.5, size * 0.1);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.rect(-size * 0.6, -size * 0.22, size * 1.2, size * 0.12);
  ctx.fill();
  ctx.stroke();

  // 기둥
  for (const px of [-0.45, -0.15, 0.15, 0.45]) {
    ctx.beginPath();
    ctx.rect(px * size - size * 0.035, -size * 0.62, size * 0.07, size * 0.4);
    ctx.fill();
    ctx.stroke();
  }

  // 1층 지붕 (끝이 올라간 곡선)
  ctx.beginPath();
  ctx.moveTo(-size * 0.85, -size * 0.62);
  ctx.quadraticCurveTo(-size * 0.5, -size * 0.78, 0, -size * 0.78);
  ctx.quadraticCurveTo(size * 0.5, -size * 0.78, size * 0.85, -size * 0.62);
  ctx.quadraticCurveTo(size * 0.4, -size * 0.72, 0, -size * 0.72);
  ctx.quadraticCurveTo(-size * 0.4, -size * 0.72, -size * 0.85, -size * 0.62);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // 2층 몸체 + 지붕
  ctx.beginPath();
  ctx.rect(-size * 0.3, -size * 1.0, size * 0.6, size * 0.25);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-size * 0.55, -size * 1.0);
  ctx.quadraticCurveTo(-size * 0.3, -size * 1.16, 0, -size * 1.16);
  ctx.quadraticCurveTo(size * 0.3, -size * 1.16, size * 0.55, -size * 1.0);
  ctx.quadraticCurveTo(size * 0.25, -size * 1.1, 0, -size * 1.1);
  ctx.quadraticCurveTo(-size * 0.25, -size * 1.1, -size * 0.55, -size * 1.0);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // 어둠 속 입(이빨) - 가운데 입구
  ctx.shadowBlur = 0;
  ctx.fillStyle = 'rgba(0,0,0,0.95)';
  ctx.beginPath();
  ctx.rect(-size * 0.28, -size * 0.58, size * 0.56, size * 0.36);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,120,50,0.7)';
  ctx.stroke();
  ctx.fillStyle = 'rgba(230,230,220,0.85)';
  for (let i = 0; i < 6; i++) {
    const tx = -size * 0.24 + i * size * 0.09;
    ctx.beginPath();
    ctx.moveTo(tx, -size * 0.58);
    ctx.lineTo(tx + size * 0.045, -size * 0.58);
    ctx.lineTo(tx + size * 0.022, -size * 0.48);
    ctx.closePath();
    ctx.fill();
  }

  ctx.restore();
}

function drawDomainScene(w, h, alpha, time) {
  const horizon = h * 0.62;

  ctx.save();
  ctx.globalAlpha = alpha;

  // 붉은 소용돌이 하늘
  const sky = ctx.createLinearGradient(0, 0, 0, horizon);
  sky.addColorStop(0, '#3a0006');
  sky.addColorStop(0.6, '#52050c');
  sky.addColorStop(1, '#1a0204');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, horizon);

  // 하늘 소용돌이 구름
  for (let i = 0; i < 5; i++) {
    const cy = horizon * (0.15 + i * 0.16);
    const drift = Math.sin(time * 0.0004 + i * 1.7) * w * 0.05;
    ctx.beginPath();
    ctx.ellipse(w / 2 + drift, cy, w * (0.45 - i * 0.05), horizon * 0.08, 0, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(120,10,20,${0.25 - i * 0.03})`;
    ctx.fill();
  }

  // 푸른 수면
  const water = ctx.createLinearGradient(0, horizon, 0, h);
  water.addColorStop(0, '#0a4a58');
  water.addColorStop(0.5, '#06323e');
  water.addColorStop(1, '#021a22');
  ctx.fillStyle = water;
  ctx.fillRect(0, horizon, w, h - horizon);

  // 수면 반짝임
  for (let i = 0; i < 14; i++) {
    const ly = horizon + ((h - horizon) * (i + 0.5)) / 14;
    const shimmer = Math.sin(time * 0.002 + i * 2.1) * 0.5 + 0.5;
    ctx.fillStyle = `rgba(110,220,240,${0.05 + shimmer * 0.08})`;
    ctx.fillRect(0, ly, w, 1.5);
  }

  // 어주자 + 수면 반사
  const shrineSize = Math.min(w, h) * 0.28;
  drawShrine(w / 2, horizon, shrineSize, 1, false);
  ctx.globalAlpha = alpha * 0.35;
  drawShrine(w / 2, horizon, shrineSize, 1, true);

  ctx.restore();
}

function runBokma(now, w, h) {
  const elapsed = now - phaseStart;
  const d = currentEffect.durations;
  const cx = effectCenter.x;
  const horizon = h * 0.62;

  if (phase === PHASE.FORM) {
    // 물방울이 화면 위에서 수면 위치까지 떨어진다
    const t = Math.min(1, elapsed / d.form);
    ctx.fillStyle = `rgba(0,8,12,${t * 0.75})`;
    ctx.fillRect(0, 0, w, h);

    const dropY = t * t * horizon; // 중력 가속 느낌
    drawDroplet(cx, dropY, Math.min(w, h) * 0.02, Math.min(1, t * 3));

    if (t >= 1) {
      phase = PHASE.COLLAPSE;
      phaseStart = now;
    }
  } else if (phase === PHASE.COLLAPSE) {
    // 착수 파문 + 공간이 영역으로 전환
    const t = Math.min(1, elapsed / d.collapse);
    ctx.fillStyle = 'rgba(0,8,12,0.85)';
    ctx.fillRect(0, 0, w, h);

    drawDomainScene(w, h, t, now);
    drawRipples(cx, horizon, t, w);

    statusEl.textContent = currentEffect.climax;

    if (t >= 1) {
      phase = PHASE.FLASH;
      phaseStart = now;
    }
  } else if (phase === PHASE.FLASH) {
    // 영역 유지
    const t = Math.min(1, elapsed / d.flash);
    drawDomainScene(w, h, 1, now);

    if (t >= 1) {
      phase = PHASE.FADE;
      phaseStart = now;
    }
  } else if (phase === PHASE.FADE) {
    const t = Math.min(1, elapsed / d.fade);
    ctx.clearRect(0, 0, w, h);
    drawDomainScene(w, h, 1 - t, now);

    if (t >= 1) {
      phase = PHASE.IDLE;
      whiteout.style.opacity = '0';
      spellText.classList.remove('show');
      currentEffect = null;
      statusEl.textContent = DEFAULT_STATUS;
    }
  }
}

function shakeStage(intensity) {
  const dx = (Math.random() - 0.5) * intensity;
  const dy = (Math.random() - 0.5) * intensity;
  stage.style.transform = `translate(${dx}px, ${dy}px)`;
}

function resetStageShake() {
  stage.style.transform = 'translate(0, 0)';
}

// ---------- Effect runners ----------
function runGargantua(now, w, h) {
  const elapsed = now - phaseStart;
  const cx = effectCenter.x;
  const cy = effectCenter.y;
  const d = currentEffect.durations;

  if (phase === PHASE.FORM) {
    const darken = Math.min(1, elapsed / d.form);
    ctx.fillStyle = `rgba(5,0,15,${darken * 0.6})`;
    ctx.fillRect(0, 0, w, h);

    updateAndDrawParticles(cx, cy, 16, darken * 0.4);
    drawAccretionDisk(cx, cy, 10 + darken * 50, darken);

    if (elapsed >= d.form) {
      phase = PHASE.COLLAPSE;
      phaseStart = now;
    }
  } else if (phase === PHASE.COLLAPSE) {
    const t = Math.min(1, elapsed / d.collapse);
    ctx.fillStyle = `rgba(5,0,15,${0.6 + t * 0.4})`;
    ctx.fillRect(0, 0, w, h);

    updateAndDrawParticles(cx, cy, 16, 0.4 + t * 0.6);
    drawAccretionDisk(cx, cy, 60 + t * Math.hypot(w, h), 1);

    statusEl.textContent = currentEffect.forming;

    if (t >= 1) {
      phase = PHASE.FLASH;
      phaseStart = now;
    }
  } else if (phase === PHASE.FLASH) {
    const t = Math.min(1, elapsed / d.flash);
    whiteout.style.opacity = String(Math.min(1, t * 1.5));
    ctx.clearRect(0, 0, w, h);

    statusEl.textContent = currentEffect.climax;

    if (t >= 1) {
      phase = PHASE.FADE;
      phaseStart = now;
    }
  } else if (phase === PHASE.FADE) {
    finishFade(now, w, h, d);
  }
}

function runMahaera(now, w, h) {
  const elapsed = now - phaseStart;
  const cx = effectCenter.x;
  const cy = effectCenter.y;
  const d = currentEffect.durations;

  if (phase === PHASE.FORM) {
    const t = Math.min(1, elapsed / d.form);
    ctx.fillStyle = `rgba(20,0,0,${t * 0.7})`;
    ctx.fillRect(0, 0, w, h);

    updateAndDrawParticles(cx, cy, 16, t * 0.5);
    shakeStage(t * 4);

    if (t >= 1) {
      shockwaves = [
        { radius: 5, alpha: 1 },
        { radius: 5, alpha: 0.8 },
        { radius: 5, alpha: 0.6 },
      ];
      phase = PHASE.COLLAPSE;
      phaseStart = now;
    }
  } else if (phase === PHASE.COLLAPSE) {
    const t = Math.min(1, elapsed / d.collapse);
    ctx.fillStyle = `rgba(20,0,0,${0.7 + t * 0.3})`;
    ctx.fillRect(0, 0, w, h);

    updateShockwaves(16);
    drawShockwaves(cx, cy);
    drawMahaeraStamp(cx, cy, t, w, h);
    shakeStage(10 * (1 - t) + 1);

    statusEl.textContent = currentEffect.climax;

    if (t >= 1) {
      resetStageShake();
      phase = PHASE.FLASH;
      phaseStart = now;
    }
  } else if (phase === PHASE.FLASH) {
    const t = Math.min(1, elapsed / d.flash);
    whiteout.style.opacity = String(Math.min(1, t * 1.5));
    ctx.clearRect(0, 0, w, h);

    if (t >= 1) {
      phase = PHASE.FADE;
      phaseStart = now;
    }
  } else if (phase === PHASE.FADE) {
    finishFade(now, w, h, d);
  }
}

function finishFade(now, w, h, d) {
  const elapsed = now - phaseStart;
  const t = Math.min(1, elapsed / d.fade);
  whiteout.style.opacity = String(1 - t);
  ctx.clearRect(0, 0, w, h);

  if (t >= 1) {
    phase = PHASE.IDLE;
    whiteout.style.opacity = '0';
    spellText.classList.remove('show');
    currentEffect = null;
    statusEl.textContent = DEFAULT_STATUS;
  }
}

function runEffectFrame(now, w, h) {
  if (phase === PHASE.IDLE || !currentEffect) return;
  if (currentEffect === EFFECTS.gargantua) {
    runGargantua(now, w, h);
  } else if (currentEffect === EFFECTS.bokma) {
    runBokma(now, w, h);
  } else {
    runMahaera(now, w, h);
  }
}

function triggerEffect(name, cx, cy, w, h, now) {
  currentEffect = EFFECTS[name];
  effectCenter = { x: cx, y: cy };
  spawnParticles(cx, cy, w, h, currentEffect.hueRange);
  whiteout.style.backgroundColor = `rgb(${currentEffect.flashColor})`;

  spellText.textContent = currentEffect.incantation;
  spellText.classList.toggle('mahaera', name === 'mahaera');
  spellText.classList.toggle('bokma', name === 'bokma');
  spellText.classList.add('show');

  phase = PHASE.FORM;
  phaseStart = now;
  lastTriggerTime = now;
  heldGesture = null;
  gestureHoldStart = null;
  statusEl.textContent = currentEffect.forming;
}

// ---------- Hand landmark drawing (idle) ----------
function drawHandSkeleton(landmarksList) {
  for (const lm of landmarksList) {
    if (window.drawConnectors) {
      drawConnectors(ctx, lm, HAND_CONNECTIONS, { color: '#a78bfa', lineWidth: 2 });
    }
    if (window.drawLandmarks) {
      drawLandmarks(ctx, lm, { color: '#ec4899', lineWidth: 1, radius: 3 });
    }
  }
}

// ---------- MediaPipe Hands setup ----------
const hands = new Hands({
  locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/hands/${file}`,
});
hands.setOptions({
  maxNumHands: 2,
  modelComplexity: 1,
  minDetectionConfidence: 0.7,
  minTrackingConfidence: 0.6,
});

hands.onResults((results) => {
  const w = canvas.width;
  const h = canvas.height;
  const now = performance.now();

  if (phase !== PHASE.IDLE) {
    runEffectFrame(now, w, h);
    return;
  }

  ctx.clearRect(0, 0, w, h);

  const landmarksList = results.multiHandLandmarks || [];
  drawHandSkeleton(landmarksList);

  let candidate = null;
  let centerX = w / 2;
  let centerY = h / 2;

  if (landmarksList.length === 2 && isDomainSteeple(landmarksList[0], landmarksList[1])) {
    candidate = 'bokma';
    centerX = ((landmarksList[0][8].x + landmarksList[1][8].x) / 2) * w;
    centerY = ((landmarksList[0][8].y + landmarksList[1][8].y) / 2) * h;
  } else if (landmarksList.length === 2 && isFistStack(landmarksList[0], landmarksList[1])) {
    candidate = 'mahaera';
    const c1 = landmarksList[0][9];
    const c2 = landmarksList[1][9];
    centerX = ((c1.x + c2.x) / 2) * w;
    centerY = ((c1.y + c2.y) / 2) * h;
  } else if (landmarksList.length >= 1) {
    const lm = landmarksList[0];
    if (isCrossedFingers(lm)) {
      candidate = 'gargantua';
      centerX = ((lm[8].x + lm[12].x) / 2) * w;
      centerY = ((lm[8].y + lm[12].y) / 2) * h;
    }
  }

  if (candidate && now - lastTriggerTime > COOLDOWN_TIME) {
    if (heldGesture !== candidate) {
      heldGesture = candidate;
      gestureHoldStart = now;
    }
    const held = now - gestureHoldStart;
    const icon = candidate === 'mahaera' ? '👊' : candidate === 'bokma' ? '🙏' : '🤞';
    statusEl.textContent = `${icon} 감지됨... 유지하세요 (${Math.min(100, Math.round((held / HOLD_TIME) * 100))}%)`;

    if (held >= HOLD_TIME) {
      triggerEffect(candidate, centerX, centerY, w, h, now);
    }
  } else {
    heldGesture = null;
    gestureHoldStart = null;
    if (now - lastTriggerTime > COOLDOWN_TIME) {
      statusEl.textContent = DEFAULT_STATUS;
    }
  }
});

// ---------- Camera ----------
startBtn.addEventListener('click', async () => {
  startBtn.disabled = true;
  startBtn.textContent = '카메라 켜는 중...';

  camera = new Camera(video, {
    onFrame: async () => {
      // 캔버스 크기를 비디오 실제 해상도에 맞춤
      if (canvas.width !== video.videoWidth && video.videoWidth > 0) {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
      }
      await hands.send({ image: video });
    },
    width: 640,
    height: 480,
  });

  await camera.start();
  startBtn.textContent = '카메라 작동 중';
});
