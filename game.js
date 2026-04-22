import {
  HandLandmarker,
  FilesetResolver,
} from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/+esm";

// --- DOM ---
const mazeCanvas = document.getElementById("maze");
const mctx = mazeCanvas.getContext("2d");
const video = document.getElementById("cam");
const overlay = document.getElementById("overlay");
const octx = overlay.getContext("2d");
const statusEl = document.getElementById("status");
const timeEl = document.getElementById("time");
const bumpsEl = document.getElementById("bumps");
const effortFill = document.getElementById("effortFill");
const gestureEl = document.getElementById("gesture");
const newMazeBtn = document.getElementById("newMaze");
const sizeSelect = document.getElementById("size");

// --- Maze generation (recursive backtracker) ---
// walls array per cell: [N, E, S, W] as 1=present, 0=open
function makeMaze(cols, rows) {
  const cells = Array.from({ length: cols * rows }, () => ({ walls: [1, 1, 1, 1], visited: false }));
  const at = (x, y) => cells[y * cols + x];
  const stack = [];
  const start = { x: 0, y: 0 };
  at(start.x, start.y).visited = true;
  stack.push(start);
  const dirs = [
    { dx: 0, dy: -1, a: 0, b: 2 }, // N
    { dx: 1, dy: 0, a: 1, b: 3 },  // E
    { dx: 0, dy: 1, a: 2, b: 0 },  // S
    { dx: -1, dy: 0, a: 3, b: 1 }, // W
  ];
  while (stack.length) {
    const cur = stack[stack.length - 1];
    const options = dirs.filter(d => {
      const nx = cur.x + d.dx, ny = cur.y + d.dy;
      return nx >= 0 && ny >= 0 && nx < cols && ny < rows && !at(nx, ny).visited;
    });
    if (!options.length) { stack.pop(); continue; }
    const d = options[Math.floor(Math.random() * options.length)];
    at(cur.x, cur.y).walls[d.a] = 0;
    const nx = cur.x + d.dx, ny = cur.y + d.dy;
    at(nx, ny).walls[d.b] = 0;
    at(nx, ny).visited = true;
    stack.push({ x: nx, y: ny });
  }
  return { cols, rows, cells };
}

// --- Game state ---
let game;

function startGame(cols, rows) {
  const maze = makeMaze(cols, rows);
  const w = mazeCanvas.width;
  const h = mazeCanvas.height;
  const cellW = w / cols;
  const cellH = h / rows;
  const radius = Math.min(cellW, cellH) * 0.3;
  game = {
    maze,
    cellW, cellH, radius,
    player: { x: cellW / 2, y: cellH / 2 },
    cursor: { x: cellW / 2, y: cellH / 2, active: false },
    lastMove: { x: 0, y: 0 },
    trail: [],
    bumps: 0,
    bumpCooldown: 0,
    effort: 0,
    startTime: null,
    elapsed: 0,
    paused: false,
    finished: false,
  };
  updateHud();
}

// --- Collision: resolve circle against maze walls ---
function resolveCollisions(px, py, r) {
  const { maze, cellW: w, cellH: h } = game;
  const { cols, rows, cells } = maze;
  let penetrated = false;
  const minCx = Math.max(0, Math.floor((px - r) / w) - 1);
  const maxCx = Math.min(cols - 1, Math.floor((px + r) / w) + 1);
  const minCy = Math.max(0, Math.floor((py - r) / h) - 1);
  const maxCy = Math.min(rows - 1, Math.floor((py + r) / h) + 1);

  const pushFromSegment = (x1, y1, x2, y2) => {
    const horizontal = y1 === y2;
    let cx, cy;
    if (horizontal) {
      cx = Math.max(x1, Math.min(px, x2));
      cy = y1;
    } else {
      cx = x1;
      cy = Math.max(y1, Math.min(py, y2));
    }
    const dx = px - cx;
    const dy = py - cy;
    const d2 = dx * dx + dy * dy;
    if (d2 < r * r) {
      const d = Math.sqrt(d2) || 1e-6;
      const push = (r - d) / d;
      px += dx * push;
      py += dy * push;
      penetrated = true;
    }
  };

  for (let cy = minCy; cy <= maxCy; cy++) {
    for (let cx = minCx; cx <= maxCx; cx++) {
      const { walls } = cells[cy * cols + cx];
      const x0 = cx * w, x1 = (cx + 1) * w;
      const y0 = cy * h, y1 = (cy + 1) * h;
      if (walls[0]) pushFromSegment(x0, y0, x1, y0); // N
      if (walls[1]) pushFromSegment(x1, y0, x1, y1); // E
      if (walls[2]) pushFromSegment(x0, y1, x1, y1); // S
      if (walls[3]) pushFromSegment(x0, y0, x0, y1); // W
    }
  }

  // Keep inside outer bounds
  px = Math.max(r, Math.min(mazeCanvas.width - r, px));
  py = Math.max(r, Math.min(mazeCanvas.height - r, py));
  return { x: px, y: py, penetrated };
}

// --- Render ---
function drawMaze() {
  const { maze, cellW: w, cellH: h, player, cursor, trail, radius } = game;
  const { cols, rows, cells } = maze;

  mctx.fillStyle = "#0b0e13";
  mctx.fillRect(0, 0, mazeCanvas.width, mazeCanvas.height);

  // Goal cell
  mctx.fillStyle = "rgba(34,197,94,0.22)";
  mctx.fillRect((cols - 1) * w, (rows - 1) * h, w, h);
  mctx.fillStyle = "rgba(34,197,94,0.9)";
  mctx.beginPath();
  mctx.arc((cols - 0.5) * w, (rows - 0.5) * h, Math.min(w, h) * 0.18, 0, Math.PI * 2);
  mctx.fill();

  // Walls
  mctx.strokeStyle = "#e6edf3";
  mctx.lineWidth = Math.max(2, Math.min(w, h) * 0.08);
  mctx.lineCap = "square";
  mctx.beginPath();
  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      const { walls } = cells[cy * cols + cx];
      const x0 = cx * w, x1 = (cx + 1) * w;
      const y0 = cy * h, y1 = (cy + 1) * h;
      if (walls[0]) { mctx.moveTo(x0, y0); mctx.lineTo(x1, y0); }
      if (walls[1]) { mctx.moveTo(x1, y0); mctx.lineTo(x1, y1); }
      if (walls[2]) { mctx.moveTo(x0, y1); mctx.lineTo(x1, y1); }
      if (walls[3]) { mctx.moveTo(x0, y0); mctx.lineTo(x0, y1); }
    }
  }
  mctx.stroke();

  // Trail
  if (trail.length > 1) {
    mctx.strokeStyle = "rgba(245,158,11,0.35)";
    mctx.lineWidth = Math.max(1.5, radius * 0.45);
    mctx.lineJoin = "round";
    mctx.beginPath();
    mctx.moveTo(trail[0].x, trail[0].y);
    for (let i = 1; i < trail.length; i++) mctx.lineTo(trail[i].x, trail[i].y);
    mctx.stroke();
  }

  // Cursor
  if (cursor.active) {
    mctx.strokeStyle = "#22d3ee";
    mctx.lineWidth = 2;
    mctx.beginPath();
    mctx.arc(cursor.x, cursor.y, radius * 0.9, 0, Math.PI * 2);
    mctx.stroke();
  }

  // Player ball
  mctx.fillStyle = "#f59e0b";
  mctx.beginPath();
  mctx.arc(player.x, player.y, radius, 0, Math.PI * 2);
  mctx.fill();

  if (game.finished) {
    mctx.fillStyle = "rgba(0,0,0,0.55)";
    mctx.fillRect(0, 0, mazeCanvas.width, mazeCanvas.height);
    mctx.fillStyle = "#22c55e";
    mctx.font = "bold 48px system-ui, sans-serif";
    mctx.textAlign = "center";
    mctx.fillText("Solved!", mazeCanvas.width / 2, mazeCanvas.height / 2 - 20);
    mctx.fillStyle = "#e6edf3";
    mctx.font = "20px system-ui, sans-serif";
    mctx.fillText(
      `${game.elapsed.toFixed(1)} s · ${game.bumps} bump${game.bumps === 1 ? "" : "s"}`,
      mazeCanvas.width / 2, mazeCanvas.height / 2 + 18
    );
    mctx.font = "16px system-ui, sans-serif";
    mctx.fillStyle = "#8b949e";
    mctx.fillText("Open palm to start a new maze", mazeCanvas.width / 2, mazeCanvas.height / 2 + 48);
  }
}

function updateHud() {
  timeEl.textContent = `${(game.elapsed).toFixed(1)} s`;
  bumpsEl.textContent = `${game.bumps}`;
  effortFill.style.width = `${Math.min(100, game.effort)}%`;
  statusEl.textContent = game.finished
    ? "solved"
    : game.paused
    ? "paused"
    : game.cursor.active
    ? "tracking"
    : "show your hand";
}

// --- Hand tracking ---
let handLandmarker = null;
let lastVideoTime = -1;
let smoothed = null; // {x, y} in normalized video coords
let lastGesture = "none";

async function initHands() {
  statusEl.textContent = "loading model…";
  const vision = await FilesetResolver.forVisionTasks(
    "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm"
  );
  try {
    handLandmarker = await HandLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath:
          "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
        delegate: "GPU",
      },
      runningMode: "VIDEO",
      numHands: 1,
    });
  } catch (err) {
    handLandmarker = await HandLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath:
          "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
        delegate: "CPU",
      },
      runningMode: "VIDEO",
      numHands: 1,
    });
  }
}

async function initCamera() {
  statusEl.textContent = "requesting camera…";
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { width: 640, height: 480, facingMode: "user" },
    audio: false,
  });
  video.srcObject = stream;
  await new Promise(res => video.addEventListener("loadedmetadata", res, { once: true }));
  await video.play();
  overlay.width = video.videoWidth;
  overlay.height = video.videoHeight;
}

function classifyGesture(lm) {
  const wrist = lm[0];
  const d = p => Math.hypot(p.x - wrist.x, p.y - wrist.y);
  const tips = [8, 12, 16, 20];
  const pips = [6, 10, 14, 18];
  const ext = tips.map((t, i) => (d(lm[t]) > d(lm[pips[i]]) * 1.15 ? 1 : 0));
  const [i, m, r, p] = ext;
  if (i && m && r && p) return "open";
  if (!i && !m && !r && !p) return "fist";
  if (i && !m && !r && !p) return "point";
  return "other";
}

function drawLandmarks(lm) {
  octx.clearRect(0, 0, overlay.width, overlay.height);
  const connections = [
    [0,1],[1,2],[2,3],[3,4],
    [0,5],[5,6],[6,7],[7,8],
    [5,9],[9,10],[10,11],[11,12],
    [9,13],[13,14],[14,15],[15,16],
    [13,17],[17,18],[18,19],[19,20],
    [0,17],
  ];
  octx.strokeStyle = "rgba(34,211,238,0.85)";
  octx.lineWidth = 2;
  octx.beginPath();
  for (const [a, b] of connections) {
    octx.moveTo(lm[a].x * overlay.width, lm[a].y * overlay.height);
    octx.lineTo(lm[b].x * overlay.width, lm[b].y * overlay.height);
  }
  octx.stroke();
  octx.fillStyle = "#f59e0b";
  for (let k = 0; k < lm.length; k++) {
    const isTip = k === 8;
    octx.beginPath();
    octx.arc(lm[k].x * overlay.width, lm[k].y * overlay.height, isTip ? 6 : 3, 0, Math.PI * 2);
    octx.fill();
  }
}

function detectHand(nowMs) {
  if (!handLandmarker || video.readyState < 2) return null;
  if (video.currentTime === lastVideoTime) return null;
  lastVideoTime = video.currentTime;
  const result = handLandmarker.detectForVideo(video, nowMs);
  if (!result.landmarks?.length) {
    octx.clearRect(0, 0, overlay.width, overlay.height);
    gestureEl.textContent = "no hand";
    return null;
  }
  const lm = result.landmarks[0];
  drawLandmarks(lm);
  const gesture = classifyGesture(lm);
  gestureEl.textContent = gesture;
  return { lm, gesture };
}

// --- Main loop ---
function tick(nowMs) {
  requestAnimationFrame(tick);
  if (!game) return;

  const hand = detectHand(nowMs);
  handleGestures(hand?.gesture);

  if (hand && !game.finished) {
    // Index fingertip (landmark 8), mirrored X to match user perspective
    const tip = hand.lm[8];
    const tx = 1 - tip.x;
    const ty = tip.y;
    if (smoothed === null) smoothed = { x: tx, y: ty };
    else {
      // Exponential smoothing
      const a = 0.35;
      smoothed.x = smoothed.x * (1 - a) + tx * a;
      smoothed.y = smoothed.y * (1 - a) + ty * a;
    }
    // Map to maze coords with a small deadzone around the edges
    const pad = 0.05;
    const nx = (Math.max(pad, Math.min(1 - pad, smoothed.x)) - pad) / (1 - 2 * pad);
    const ny = (Math.max(pad, Math.min(1 - pad, smoothed.y)) - pad) / (1 - 2 * pad);
    game.cursor.x = nx * mazeCanvas.width;
    game.cursor.y = ny * mazeCanvas.height;
    game.cursor.active = hand.gesture === "point" || hand.gesture === "other";
  } else {
    game.cursor.active = false;
  }

  if (game.cursor.active && !game.paused && !game.finished) {
    if (game.startTime === null) game.startTime = performance.now();
    game.elapsed = (performance.now() - game.startTime) / 1000;

    // Move player toward cursor, limited by max speed per frame
    const maxSpeed = Math.min(game.cellW, game.cellH) * 0.35;
    const dx = game.cursor.x - game.player.x;
    const dy = game.cursor.y - game.player.y;
    const dist = Math.hypot(dx, dy);
    if (dist > 0.5) {
      const step = Math.min(dist, maxSpeed);
      const mx = (dx / dist) * step;
      const my = (dy / dist) * step;
      const { x, y, penetrated } = resolveCollisions(
        game.player.x + mx,
        game.player.y + my,
        game.radius
      );
      // Effort: direction change vs last move
      const lm = game.lastMove;
      const prevMag = Math.hypot(lm.x, lm.y);
      if (prevMag > 0.1 && step > 0.1) {
        const cos = (lm.x * mx + lm.y * my) / (prevMag * step);
        if (cos < 0.6) game.effort = Math.min(100, game.effort + (1 - cos) * 3);
      }
      game.lastMove.x = mx;
      game.lastMove.y = my;
      game.player.x = x;
      game.player.y = y;
      if (penetrated && game.bumpCooldown <= 0) {
        game.bumps++;
        game.bumpCooldown = 20;
      }
      // Trail
      const last = game.trail[game.trail.length - 1];
      if (!last || Math.hypot(last.x - x, last.y - y) > game.radius * 0.6) {
        game.trail.push({ x, y });
        if (game.trail.length > 400) game.trail.shift();
      }
    }
    if (game.bumpCooldown > 0) game.bumpCooldown--;
    game.effort = Math.max(0, game.effort - 0.25);

    // Win condition
    const goalX = (game.maze.cols - 0.5) * game.cellW;
    const goalY = (game.maze.rows - 0.5) * game.cellH;
    if (Math.hypot(goalX - game.player.x, goalY - game.player.y) < Math.min(game.cellW, game.cellH) * 0.35) {
      game.finished = true;
    }
  }

  drawMaze();
  updateHud();
}

let gestureHold = { name: null, since: 0 };
function handleGestures(g) {
  if (!g) { gestureHold.name = null; return; }
  const now = performance.now();
  if (gestureHold.name !== g) {
    gestureHold.name = g;
    gestureHold.since = now;
    return;
  }
  const held = now - gestureHold.since;
  if (g === "fist" && held > 300 && !game.paused) {
    game.paused = true;
  } else if (g !== "fist" && game.paused) {
    game.paused = false;
  }
  if (g === "open" && held > 700 && (game.finished || game.elapsed > 1)) {
    startGame(game.maze.cols, game.maze.rows);
    gestureHold.since = now + 99999; // debounce until gesture changes
  }
}

// --- Wiring ---
newMazeBtn.addEventListener("click", () => startGame(Number(sizeSelect.value), Number(sizeSelect.value)));
sizeSelect.addEventListener("change", () => startGame(Number(sizeSelect.value), Number(sizeSelect.value)));

startGame(Number(sizeSelect.value), Number(sizeSelect.value));

(async () => {
  try {
    await initHands();
    await initCamera();
    statusEl.textContent = "show your hand";
    requestAnimationFrame(tick);
  } catch (err) {
    console.error(err);
    statusEl.textContent = `error: ${err.message || err}`;
  }
})();
