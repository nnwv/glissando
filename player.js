const video = document.querySelector('#video');
const picture = document.querySelector('.picture');
const trail = document.querySelector('#trail');
const trailContext = trail.getContext('2d');
const playButton = document.querySelector('#playButton');
const playLabel = document.querySelector('#playButtonLabel');
const resetButton = document.querySelector('#resetButton');
const fullscreenButton = document.querySelector('#fullscreenButton');
const exitFullscreen = document.querySelector('#exitFullscreen');
const status = document.querySelector('#status');
const table = document.querySelector('#table');
const maximumLevel = 1.5;
const controls = [
  { id: 'speed', homeX: 0.13, homeDepth: 1 / 3 },
  { id: 'filter', homeX: 0.38, homeDepth: 0 },
  { id: 'echo', homeX: 0.63, homeDepth: 0 },
  { id: 'level', homeX: 0.87, homeDepth: 1 / maximumLevel },
].map((control) => ({
  ...control,
  x: control.homeX,
  depth: control.homeDepth,
  object: table.querySelector(`[data-effect="${control.id}"]`),
  output: document.getElementById(control.id + 'Value'),
}));

const clamp = (value) => Math.min(1, Math.max(0, value));
const projectX = (x, depth) => (x - 0.5) * (1 - 0.28 * depth) + 0.5;

function placeObject({ object, x, depth }) {
  object.style.left = `${projectX(x, depth) * 100}%`;
  object.style.top = `${86 - depth * 70}%`;
  object.style.zIndex = String(2 + Math.round((1 - depth) * 100));
}

function bindObject(control) {
  const { object } = control;
  let drag;
  object.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || drag) return;
    const piece = object.getBoundingClientRect();
    drag = {
      id: event.pointerId,
      offsetX: event.clientX - (piece.left + piece.width / 2),
      offsetY: event.clientY - (piece.top + piece.height / 2),
    };
    object.setPointerCapture(event.pointerId);
  });
  object.addEventListener('pointermove', (event) => {
    if (drag?.id !== event.pointerId) return;
    const rect = table.getBoundingClientRect();
    const screenX = (event.clientX - drag.offsetX - rect.left) / rect.width;
    const screenY = (event.clientY - drag.offsetY - rect.top) / rect.height;
    control.depth = clamp((0.86 - screenY) / 0.70);
    control.x = clamp((screenX - 0.5) / (1 - 0.28 * control.depth) + 0.5);
    applyMix();
  });
  object.addEventListener('lostpointercapture', () => { drag = undefined; });
  object.addEventListener('keydown', (event) => {
    switch (event.key) {
      case 'ArrowLeft': control.x = clamp(control.x - 0.05); break;
      case 'ArrowRight': control.x = clamp(control.x + 0.05); break;
      case 'ArrowUp': control.depth = clamp(control.depth + 0.05); break;
      case 'ArrowDown': control.depth = clamp(control.depth - 0.05); break;
      case 'Home': control.depth = 0; break;
      case 'End': control.depth = 1; break;
      default: return;
    }
    event.preventDefault();
    applyMix();
  });
}

let audio;
let trailFrame = null;
let previousVideoTime = -1;
let echoAmount = 0;
let starting = false;

function setupAudio() {
  const AudioContext = window.AudioContext || window.webkitAudioContext;
  const context = new AudioContext();
  const source = context.createMediaElementSource(video);
  const filter = context.createBiquadFilter();
  const dry = context.createGain();
  const filtered = context.createGain();
  const delay = context.createDelay(1);
  const feedback = context.createGain();
  const wet = context.createGain();
  const level = context.createGain();
  const transport = context.createGain();

  filter.type = 'lowpass';
  filter.Q.value = 0;
  delay.delayTime.value = 0.28;
  transport.gain.value = 0;
  filtered.gain.value = 0;
  wet.gain.value = 0;
  feedback.gain.value = 0;

  source.connect(dry).connect(level);
  source.connect(filter).connect(filtered).connect(level);
  level.connect(transport).connect(context.destination);
  level.connect(delay).connect(wet).connect(transport);
  delay.connect(feedback).connect(delay);
  return { context, filter, dry, filtered, wet, feedback, level, transport };
}

function clearTrail() {
  if (trailFrame !== null) cancelAnimationFrame(trailFrame);
  trailFrame = null;
  previousVideoTime = -1;
  trailContext.clearRect(0, 0, trail.width, trail.height);
}

function drawTrail() {
  trailFrame = null;
  if (video.paused || !echoAmount) return;

  if (video.readyState >= 2 && video.currentTime !== previousVideoTime) {
    if (video.currentTime < previousVideoTime) {
      trailContext.clearRect(0, 0, trail.width, trail.height);
    }
    trailContext.globalAlpha = previousVideoTime < 0 ? 1 : 0.32 - 0.25 * echoAmount;
    trailContext.drawImage(video, 0, 0, trail.width, trail.height);
    previousVideoTime = video.currentTime;
  }
  trailFrame = requestAnimationFrame(drawTrail);
}

function applyMix() {
  const [speed, filter, echo, level] = controls.map((control) => {
    const { id, depth, output } = control;
    placeObject(control);
    let value = depth;
    if (id === 'speed') value = 0.5 + 1.5 * depth;
    if (id === 'level') value *= maximumLevel;
    const label = id === 'speed' ? `${value.toFixed(2)}×` : `${Math.round(value * 100)}%`;
    if (output.textContent !== label) output.textContent = label;
    return value;
  });

  video.playbackRate = speed;
  picture.style.filter = `brightness(${level}) blur(${filter * 7}px)`;
  echoAmount = echo;
  trail.style.opacity = String(echo * 0.8);
  if (!echo) clearTrail();
  else if (!video.paused && trailFrame === null) drawTrail();

  if (audio) {
    const now = audio.context.currentTime;
    audio.filter.frequency.setTargetAtTime(19000 * (420 / 19000) ** filter, now, 0.025);
    audio.dry.gain.setTargetAtTime(filter === 0 ? 1 : 0, now, 0.025);
    // Bypass the filter entirely at zero.
    audio.filtered.gain.setTargetAtTime(filter === 0 ? 0 : 1, now, 0.025);
    audio.wet.gain.setTargetAtTime(echo * 0.45, now, 0.025);
    audio.feedback.gain.setTargetAtTime(echo * 0.4, now, 0.025);
    audio.level.gain.setTargetAtTime(level, now, 0.025);
  }
}

function updateTransport() {
  const playing = !video.paused && !video.ended;
  playButton.setAttribute('aria-pressed', String(playing));
  playLabel.textContent = playing ? 'Pause' : 'Play';
  if (audio) {
    audio.transport.gain.setTargetAtTime(playing ? 1 : 0, audio.context.currentTime, 0.01);
  }
  if (playing && echoAmount && trailFrame === null) drawTrail();
  if (!playing) clearTrail();
}

function showError(message) {
  status.textContent = message;
  status.hidden = false;
}

async function enterFullscreen() {
  try {
    if (document.fullscreenEnabled && picture.requestFullscreen) {
      await picture.requestFullscreen();
      exitFullscreen.focus();
    } else if (video.webkitEnterFullscreen) {
      video.webkitEnterFullscreen();
    } else {
      showError('Fullscreen is unavailable in this browser.');
    }
  } catch {
    showError('Fullscreen could not open. Try again once the video has loaded.');
  }
}

async function startPlayback() {
  if (starting) return;
  starting = true;
  status.hidden = true;
  try {
    audio ??= setupAudio();
    applyMix();
    await Promise.all([audio.context.resume(), video.play()]);
  } catch {
    video.pause();
    showError('Playback could not start. Press Play to try again.');
  } finally {
    starting = false;
    updateTransport();
  }
}

function togglePlayback() {
  if (video.paused) startPlayback();
  else video.pause();
}

video.preservesPitch = false;
if ('webkitPreservesPitch' in video) video.webkitPreservesPitch = false;
controls.forEach(bindObject);
playButton.addEventListener('click', togglePlayback);
fullscreenButton.addEventListener('click', enterFullscreen);
exitFullscreen.addEventListener('click', () => document.exitFullscreen());
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement && document.activeElement === exitFullscreen) {
    fullscreenButton.focus();
  }
});
video.addEventListener('click', togglePlayback);
video.addEventListener('play', updateTransport);
video.addEventListener('pause', updateTransport);
video.addEventListener('ended', updateTransport);
video.addEventListener('seeking', clearTrail);
video.addEventListener('seeked', updateTransport);
video.addEventListener('error', () => showError('The video could not load. Reload the page to try again.'));

resetButton.addEventListener('click', () => {
  controls.forEach((control) => {
    control.x = control.homeX;
    control.depth = control.homeDepth;
  });
  if (audio) audio.wet.gain.setValueAtTime(0, audio.context.currentTime);
  applyMix();
  clearTrail();
  video.currentTime = 0;
  startPlayback();
});

applyMix();
