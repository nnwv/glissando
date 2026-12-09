const video = document.querySelector('#video');
const picture = document.querySelector('.picture');
const trail = document.querySelector('#trail');
const trailContext = trail.getContext('2d');
const playButton = document.querySelector('#playButton');
const playLabel = document.querySelector('#playButtonLabel');
const resetButton = document.querySelector('#resetButton');
const status = document.querySelector('#status');
const controls = ['speed', 'filter', 'echo', 'level'].map((id) => ({
  input: document.getElementById(id),
  output: document.getElementById(id + 'Value'),
}));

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
  const [speed, filter, echo, level] = controls.map(({ input, output }) => {
    const value = input.valueAsNumber;
    output.value = input.id === 'speed' ? `${value.toFixed(2)}×` : `${value}%`;
    input.setAttribute('aria-valuetext', output.value);
    return input.id === 'speed' ? value : value / 100;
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
controls.forEach(({ input }) => input.addEventListener('input', applyMix));
playButton.addEventListener('click', togglePlayback);
video.addEventListener('click', togglePlayback);
video.addEventListener('play', updateTransport);
video.addEventListener('pause', updateTransport);
video.addEventListener('ended', updateTransport);
video.addEventListener('seeking', clearTrail);
video.addEventListener('seeked', updateTransport);
video.addEventListener('error', () => showError('The video could not load. Reload the page to try again.'));

resetButton.addEventListener('click', () => {
  controls.forEach(({ input }) => { input.value = input.defaultValue; });
  if (audio) audio.wet.gain.setValueAtTime(0, audio.context.currentTime);
  applyMix();
  clearTrail();
  video.currentTime = 0;
  startPlayback();
});

applyMix();
