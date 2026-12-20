/* Dance Party - pose definitions, judging math and stick-figure guides
 * Landmark indices follow MediaPipe Pose (33 landmarks).
 * All analysis is done in "mirror space": X = (1 - x) * aspect, Y = y
 * so that X grows toward the RIGHT side of the mirrored preview.
 */
(function () {
  'use strict';
  const DP = (window.DP = window.DP || {});

  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
  const ramp = (v, lo, hi) => clamp01((v - lo) / (hi - lo));
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  function angleDeg(a, b, c) {
    const v1x = a.x - b.x, v1y = a.y - b.y, v2x = c.x - b.x, v2y = c.y - b.y;
    const den = Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y) || 1e-6;
    const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / den));
    return (Math.acos(cos) * 180) / Math.PI;
  }

  // ---------------------------------------------------------------- info
  function buildInfo(lms, aspect) {
    const P = (i) => {
      const l = lms[i];
      return {
        x: (1 - l.x) * aspect,
        y: l.y,
        v: l.visibility == null ? 1 : l.visibility,
      };
    };
    const nose = P(0);
    const shL = P(11), shR = P(12);
    const elL = P(13), elR = P(14);
    const wrL = P(15), wrR = P(16);
    const hipL = P(23), hipR = P(24);
    const knL = P(25), knR = P(26);
    const anL = P(27), anR = P(28);
    const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, v: Math.min(a.v, b.v) });
    const shMid = mid(shL, shR);
    const hipMid = mid(hipL, hipR);
    const sw = Math.max(dist(shL, shR), 0.09); // shoulder width
    const torsoLen = Math.max(dist(shMid, hipMid), 0.001);
    const legsOk = (kn, an) => kn.v > 0.25 && an.v > 0.25;
    const kneeL = legsOk(knL, anL) ? angleDeg(hipL, knL, anL) : null;
    const kneeR = legsOk(knR, anR) ? angleDeg(hipR, knR, anR) : null;
    return {
      nose, shL, shR, elL, elR, wrL, wrR, hipL, hipR, knL, knR, anL, anR,
      shMid, hipMid, sw, torsoLen, kneeL, kneeR,
    };
  }

  // ------------------------------------------------------------ evaluators
  const EVAL = {
    // 🙌 양손 만세
    both_up(I) {
      const sL = ramp(I.nose.y - I.wrL.y, 0.05 * I.sw, 0.45 * I.sw);
      const sR = ramp(I.nose.y - I.wrR.y, 0.05 * I.sw, 0.45 * I.sw);
      const score = Math.min(sL, sR);
      return { score, match: score >= 0.6 };
    },
    // 🖐️ 왼손 번쩍 (subject's left hand = landmark 15)
    left_up(I) {
      const sL = ramp(I.nose.y - I.wrL.y, 0.05 * I.sw, 0.45 * I.sw);
      const rDown = ramp(I.wrR.y - I.shR.y, -0.15 * I.sw, 0.15 * I.sw);
      const score = sL * (0.5 + 0.5 * rDown);
      return { score, match: score >= 0.6 && sL >= 0.6 };
    },
    // ✋ 오른손 번쩍
    right_up(I) {
      const sR = ramp(I.nose.y - I.wrR.y, 0.05 * I.sw, 0.45 * I.sw);
      const lDown = ramp(I.wrL.y - I.shL.y, -0.15 * I.sw, 0.15 * I.sw);
      const score = sR * (0.5 + 0.5 * lDown);
      return { score, match: score >= 0.6 && sR >= 0.6 };
    },
    // 🅃 T자 포즈
    t_pose(I) {
      const side = (sh, el, wr, dir) => {
        const reach = ramp(dist(sh, wr), 0.85 * I.sw, 1.45 * I.sw);
        const horiz = ramp(0.4 * I.sw - Math.abs(wr.y - sh.y), 0, 0.35 * I.sw);
        const outward = ramp((wr.x - sh.x) * dir, 0.25 * I.sw, 0.65 * I.sw);
        const elbow = ramp(angleDeg(sh, el, wr), 110, 155);
        return Math.min(reach, horiz, outward) * (0.7 + 0.3 * elbow);
      };
      const sL = side(I.shL, I.elL, I.wrL, -1);
      const sR = side(I.shR, I.elR, I.wrR, 1);
      const score = Math.min(sL, sR);
      return { score, match: score >= 0.55 };
    },
    // ❌ X자 크로스 (forearms crossed in front of the chest)
    x_cross(I) {
      const inside = (wr) => {
        const dx = Math.abs(wr.x - I.shMid.x) / I.sw;
        const inX = ramp(1.55 - dx, 0, 0.95); // 1 when within ~0.6 sw of centre
        const yn = (wr.y - I.shMid.y) / I.torsoLen; // 0 shoulders, 1 hips
        const inY = Math.min(ramp(yn + 0.35, 0, 0.35), ramp(1.35 - yn, 0, 0.35));
        return Math.min(inX, inY);
      };
      const cross = ramp(I.wrL.x - I.wrR.x, -0.2 * I.sw, 0.25 * I.sw);
      const score = cross * Math.min(inside(I.wrL), inside(I.wrR));
      return { score, match: score >= 0.5 };
    },
    // 💖 머리 위 하트
    heart(I) {
      const upL = ramp(I.nose.y - I.wrL.y, 0.05 * I.sw, 0.4 * I.sw);
      const upR = ramp(I.nose.y - I.wrR.y, 0.05 * I.sw, 0.4 * I.sw);
      const up = Math.min(upL, upR);
      const close = 1 - ramp(dist(I.wrL, I.wrR), 0.25 * I.sw, 0.8 * I.sw);
      const elbowsOut = ramp(Math.abs(I.elL.x - I.elR.x), 0.9 * I.sw, 1.6 * I.sw);
      let score = 0.55 * up + 0.35 * close + 0.1 * elbowsOut;
      if (up < 0.25) score = Math.min(score, 0.35);
      return { score, match: score >= 0.64 };
    },
    // ⬅️ 왼쪽 기울기 (lean toward screen-left)
    lean_left(I) {
      const dx = I.shMid.x - I.hipMid.x;
      const deg = (Math.atan2(dx, Math.max(I.hipMid.y - I.shMid.y, 0.02)) * 180) / Math.PI;
      const s = ramp(-deg, 8, 26);
      return { score: s, match: s >= 0.55 };
    },
    // ➡️ 오른쪽 기울기
    lean_right(I) {
      const dx = I.shMid.x - I.hipMid.x;
      const deg = (Math.atan2(dx, Math.max(I.hipMid.y - I.shMid.y, 0.02)) * 180) / Math.PI;
      const s = ramp(deg, 8, 26);
      return { score: s, match: s >= 0.55 };
    },
    // 🏋️ 무릎 굽히기
    squat(I) {
      const legs = [];
      if (I.kneeL != null) legs.push(I.kneeL);
      if (I.kneeR != null) legs.push(I.kneeR);
      if (!legs.length) return { score: 0, match: false };
      const s = Math.min(...legs.map((k) => ramp(160 - k, 5, 45)));
      return { score: s, match: s >= 0.5 };
    },
    // ⭐ 스타 점프
    star(I) {
      const legs = ramp(dist(I.anL, I.anR), 0.85 * I.sw, 1.5 * I.sw);
      const upL = ramp(I.shL.y - I.wrL.y, 0.05 * I.sw, 0.4 * I.sw);
      const upR = ramp(I.shR.y - I.wrR.y, 0.05 * I.sw, 0.4 * I.sw);
      const wide = ramp(dist(I.wrL, I.wrR), 1.0 * I.sw, 1.7 * I.sw);
      const arms = Math.min(upL, upR, wide);
      const score = 0.5 * legs + 0.5 * arms;
      return { score, match: score >= 0.6 && legs >= 0.45 };
    },
    // 🦩 한 발 들기
    knee_up(I) {
      if (I.kneeL == null && I.kneeR == null) return { score: 0, match: false };
      const side = (kn, an, anOther, knOther, kneeAngle) => {
        if (kneeAngle == null) return 0;
        const bend = ramp(165 - kneeAngle, 10, 60);
        const liftAnk = ramp(anOther.y - an.y, 0.015, 0.11);
        const liftKn = ramp(knOther.y - kn.y, 0.015, 0.09);
        const lift = Math.max(liftAnk, liftKn * 0.88);
        return Math.min(bend, lift);
      };
      const sL = side(I.knL, I.anL, I.anR, I.knR, I.kneeL);
      const sR = side(I.knR, I.anR, I.anL, I.knL, I.kneeR);
      const score = Math.max(sL, sR);
      return { score, match: score >= 0.55 };
    },
    // 🙇 숙여서 인사
    bow(I) {
      const ratio = I.torsoLen / I.sw;
      const torsoScore = ramp(1.0 - ratio, 0.12, 0.45);
      const headNear = ramp(0.6 * I.sw - (I.shMid.y - I.nose.y), 0, 0.45 * I.sw);
      const straight =
        I.kneeL != null && I.kneeR != null
          ? Math.min(ramp(I.kneeL - 135, 0, 25), ramp(I.kneeR - 135, 0, 25))
          : 0.7;
      let score = 0.7 * torsoScore + 0.2 * headNear + 0.1 * straight;
      if (headNear < 0.12) score = Math.min(score, 0.42);
      return { score, match: score >= 0.6 };
    },
  };

  // -------------------------------------------------------------- metadata
  const POSES = [
    { id: 'both_up', name: '양손 만세', emoji: '🙌', hint: '두 손을 하늘로 번쩍!', color: '#ff5fa2' },
    { id: 'left_up', name: '왼손 번쩍', emoji: '🖐️', hint: '왼손을 높이 올려!', color: '#38bdf8' },
    { id: 'right_up', name: '오른손 번쩍', emoji: '✋', hint: '오른손을 높이 올려!', color: '#ffb020' },
    { id: 't_pose', name: 'T자 포즈', emoji: '🅃', hint: '양팔을 옆으로 쭉!', color: '#7c5cff' },
    { id: 'x_cross', name: 'X자 크로스', emoji: '❌', hint: '양팔을 교차해서 X!', color: '#ff4d6d' },
    { id: 'heart', name: '머리 위 하트', emoji: '💖', hint: '머리 위로 하트 만들기!', color: '#ff6fd8' },
    { id: 'lean_left', name: '왼쪽 기울기', emoji: '⬅️', hint: '몸을 화면 왼쪽으로 꺾어!', color: '#2ec5ff' },
    { id: 'lean_right', name: '오른쪽 기울기', emoji: '➡️', hint: '몸을 화면 오른쪽으로 꺾어!', color: '#ffa63d' },
    { id: 'squat', name: '무릎 굽히기', emoji: '🏋️', hint: '무릎을 굽혀 앉았다 일어나!', color: '#4ade80' },
    { id: 'star', name: '스타 점프', emoji: '⭐', hint: '팔은 V, 다리는 벌려!', color: '#ffd60a' },
    { id: 'knee_up', name: '한 발 들기', emoji: '🦩', hint: '한쪽 무릎을 높이 들어!', color: '#ff7a59' },
    { id: 'bow', name: '숙여서 인사', emoji: '🙇', hint: '허리를 굽혀 인사!', color: '#c084fc' },
  ];
  const POSE_BY_ID = {};
  for (const p of POSES) POSE_BY_ID[p.id] = p;

  function evaluate(poseId, landmarks, aspect) {
    const fn = EVAL[poseId];
    if (!fn) return { score: 0, match: false };
    try {
      return fn(buildInfo(landmarks, aspect));
    } catch (e) {
      return { score: 0, match: false };
    }
  }

  // ------------------------------------------------------------ stick figure
  const BASE = () => ({
    head: { x: 60, y: 24, r: 11 },
    neck: { x: 60, y: 37 },
    shL: { x: 49, y: 46 }, shR: { x: 71, y: 46 },
    elL: { x: 40, y: 64 }, elR: { x: 80, y: 64 },
    wrL: { x: 38, y: 84 }, wrR: { x: 82, y: 84 },
    hipL: { x: 55, y: 83 }, hipR: { x: 65, y: 83 },
    knL: { x: 53, y: 112 }, knR: { x: 67, y: 112 },
    anL: { x: 51, y: 140 }, anR: { x: 69, y: 140 },
    deco: null,
  });
  const set = (j, o) => { for (const k in o) j[k] = Object.assign({}, j[k], o[k]); return j; };
  const mirrorJ = (j) => {
    const out = {};
    for (const k of Object.keys(j)) {
      if (k === 'deco') { out.deco = j.deco; continue; }
      const cur = j[k];
      out[k] = Object.assign({}, cur, { x: 120 - cur.x });
    }
    // swap limbs left <-> right
    const swap = (a, b) => { const t = out[a]; out[a] = out[b]; out[b] = t; };
    swap('shL', 'shR'); swap('elL', 'elR'); swap('wrL', 'wrR');
    swap('hipL', 'hipR'); swap('knL', 'knR'); swap('anL', 'anR');
    return out;
  };

  function stickJoints(poseId) {
    const j = BASE();
    switch (poseId) {
      case 'both_up':
        return set(j, { elL: { x: 42, y: 32 }, wrL: { x: 34, y: 8 }, elR: { x: 78, y: 32 }, wrR: { x: 86, y: 8 } });
      case 'left_up':
        return set(j, { elL: { x: 40, y: 32 }, wrL: { x: 33, y: 8 } });
      case 'right_up':
        return set(j, { elR: { x: 80, y: 32 }, wrR: { x: 87, y: 8 } });
      case 't_pose':
        return set(j, { elL: { x: 28, y: 46 }, wrL: { x: 8, y: 44 }, elR: { x: 92, y: 46 }, wrR: { x: 112, y: 44 } });
      case 'x_cross':
        return set(j, { elL: { x: 41, y: 61 }, wrL: { x: 78, y: 56 }, elR: { x: 79, y: 61 }, wrR: { x: 42, y: 66 } });
      case 'heart':
        return set(j, { elL: { x: 34, y: 34 }, wrL: { x: 56, y: 8 }, elR: { x: 86, y: 34 }, wrR: { x: 64, y: 8 }, deco: 'heart' });
      case 'lean_left': {
        const k = set(j, {
          head: { x: 42, y: 26 }, neck: { x: 44, y: 38 },
          shL: { x: 33, y: 46 }, shR: { x: 55, y: 46 },
          elL: { x: 17, y: 44 }, wrL: { x: 4, y: 34 },
          elR: { x: 70, y: 40 }, wrR: { x: 86, y: 28 },
        });
        return k;
      }
      case 'lean_right': {
        const k = set(j, {
          head: { x: 78, y: 26 }, neck: { x: 76, y: 38 },
          shL: { x: 65, y: 46 }, shR: { x: 87, y: 46 },
          elL: { x: 50, y: 40 }, wrL: { x: 34, y: 28 },
          elR: { x: 103, y: 44 }, wrR: { x: 116, y: 34 },
        });
        return k;
      }
      case 'squat':
        return set(j, {
          head: { x: 60, y: 40 }, neck: { x: 60, y: 52 },
          shL: { x: 49, y: 58 }, shR: { x: 71, y: 58 },
          elL: { x: 37, y: 72 }, wrL: { x: 22, y: 62 },
          elR: { x: 83, y: 72 }, wrR: { x: 98, y: 62 },
          hipL: { x: 54, y: 98 }, hipR: { x: 66, y: 98 },
          knL: { x: 34, y: 112 }, anL: { x: 46, y: 140 },
          knR: { x: 86, y: 112 }, anR: { x: 74, y: 140 },
        });
      case 'star':
        return set(j, {
          elL: { x: 32, y: 32 }, wrL: { x: 11, y: 8 }, elR: { x: 88, y: 32 }, wrR: { x: 109, y: 8 },
          knL: { x: 44, y: 110 }, anL: { x: 27, y: 138 }, knR: { x: 76, y: 110 }, anR: { x: 93, y: 138 },
          deco: 'sparkle',
        });
      case 'knee_up':
        return set(j, {
          elL: { x: 30, y: 40 }, wrL: { x: 8, y: 31 }, elR: { x: 90, y: 40 }, wrR: { x: 112, y: 31 },
          knR: { x: 87, y: 94 }, anR: { x: 68, y: 104 },
        });
      case 'bow':
        return set(j, {
          head: { x: 99, y: 62 }, neck: { x: 86, y: 66 },
          shL: { x: 84, y: 68 }, shR: { x: 88, y: 70 },
          elL: { x: 84, y: 86 }, wrL: { x: 86, y: 106 },
          elR: { x: 92, y: 84 }, wrR: { x: 96, y: 104 },
          hipL: { x: 44, y: 84 }, hipR: { x: 50, y: 84 },
          knL: { x: 42, y: 112 }, anL: { x: 40, y: 140 },
          knR: { x: 52, y: 112 }, anR: { x: 54, y: 140 },
        });
      default:
        return j;
    }
  }

  function line(a, b) {
    return `<line x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}"/>`;
  }
  function circle(p, r) {
    return `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${r}"/>`;
  }

  function stickSVG(poseId) {
    const j = stickJoints(poseId);
    const hipMid = { x: (j.hipL.x + j.hipR.x) / 2, y: (j.hipL.y + j.hipR.y) / 2 };
    const belt = { x: (j.shL.x + j.shR.x) / 2, y: (j.shL.y + j.shR.y) / 2 };
    let deco = '';
    if (j.deco === 'heart') {
      deco = `<text x="60" y="3" text-anchor="middle" font-size="15" class="stick-deco">💖</text>`;
    } else if (j.deco === 'sparkle') {
      deco = `<text x="14" y="16" font-size="12" class="stick-deco">✨</text><text x="96" y="20" font-size="12" class="stick-deco">✨</text>`;
    }
    return (
      `<svg class="stick-svg" viewBox="0 -10 120 160" xmlns="http://www.w3.org/2000/svg" role="img" aria-hidden="true">` +
      `<g class="stick-body">` +
      `<line class="stick-limb" x1="${hipMid.x.toFixed(1)}" y1="${hipMid.y.toFixed(1)}" x2="${j.hipL.x.toFixed(1)}" y2="${j.hipL.y.toFixed(1)}"/>` +
      `<line class="stick-limb" x1="${hipMid.x.toFixed(1)}" y1="${hipMid.y.toFixed(1)}" x2="${j.hipR.x.toFixed(1)}" y2="${j.hipR.y.toFixed(1)}"/>` +
      `<polyline class="stick-limb" points="${j.hipL.x},${j.hipL.y} ${j.knL.x},${j.knL.y} ${j.anL.x},${j.anL.y}"/>` +
      `<polyline class="stick-limb" points="${j.hipR.x},${j.hipR.y} ${j.knR.x},${j.knR.y} ${j.anR.x},${j.anR.y}"/>` +
      `<line class="stick-torso" x1="${j.neck.x.toFixed(1)}" y1="${j.neck.y.toFixed(1)}" x2="${hipMid.x.toFixed(1)}" y2="${hipMid.y.toFixed(1)}"/>` +
      `<line class="stick-limb" x1="${j.shL.x.toFixed(1)}" y1="${j.shL.y.toFixed(1)}" x2="${j.shR.x.toFixed(1)}" y2="${j.shR.y.toFixed(1)}"/>` +
      `<polyline class="stick-limb" points="${j.shL.x},${j.shL.y} ${j.elL.x},${j.elL.y} ${j.wrL.x},${j.wrL.y}"/>` +
      `<polyline class="stick-limb" points="${j.shR.x},${j.shR.y} ${j.elR.x},${j.elR.y} ${j.wrR.x},${j.wrR.y}"/>` +
      `<circle class="stick-head" cx="${j.head.x}" cy="${j.head.y}" r="${j.head.r}"/>` +
      `<circle class="stick-hand" cx="${j.wrL.x}" cy="${j.wrL.y}" r="4.2"/>` +
      `<circle class="stick-hand" cx="${j.wrR.x}" cy="${j.wrR.y}" r="4.2"/>` +
      `<circle class="stick-foot" cx="${j.anL.x}" cy="${j.anL.y}" r="3.2"/>` +
      `<circle class="stick-foot" cx="${j.anR.x}" cy="${j.anR.y}" r="3.2"/>` +
      `</g>${deco}</svg>`
    );
  }

  DP.poses = { POSES, POSE_BY_ID, evaluate, stickSVG, buildInfo, _EVAL: EVAL };
})();
