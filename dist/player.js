const video = document.querySelector('#video');
const picture = document.querySelector('.picture');
const image = document.querySelector('.image-mix');
const trail = document.querySelector('#trail');
const trailContext = trail.getContext('2d');
const playButton = document.querySelector('#playButton');
const playLabel = document.querySelector('#playButtonLabel');
const resetButton = document.querySelector('#resetButton');
const fullscreenButton = document.querySelector('#fullscreenButton');
const status = document.querySelector('#status');
const stemButtons = [...document.querySelectorAll('[data-stem]')];
const controls = ['echo', 'drive', 'speed', 'loop']
  .map((id) => document.getElementById(id));
const outputs = new Map(controls.map((input) => [
  input, document.querySelector(`output[for="${input.id}"]`),
]));
const selectedValue = (input) => input.dataset.values
  ? Number(input.dataset.values.split('|')[input.valueAsNumber])
  : input.valueAsNumber;
const stemIsOn = (button) => button.getAttribute('aria-pressed') === 'true';

function setStemOn(button, on) {
  button.setAttribute('aria-pressed', String(on));
  button.querySelector('span').textContent = on ? 'On' : 'Off';
}

function updateKnobs() {
  for (const input of controls) {
    const text = input.dataset.labels?.split('|')[input.valueAsNumber]
      ?? (input.id === 'speed' ? `${input.valueAsNumber.toFixed(2)}×` : `${Math.round(input.valueAsNumber * 100)}%`);
    const min = Number(input.min);
    const angle = -135 + 270 * (input.valueAsNumber - min) / (Number(input.max) - min);
    input.parentElement.style.setProperty('--knob-angle', `${angle}deg`);
    outputs.get(input).value = text;
    input.setAttribute('aria-valuetext', text);
  }
}

function bindKnob(input) {
  let drag;
  const stepped = input.step !== 'any';
  const min = Number(input.min);
  const max = Number(input.max);
  function setValue(value) {
    const next = Math.max(min, Math.min(max, stepped ? Math.round(value) : value));
    if (next === input.valueAsNumber) return;
    input.value = String(next);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  input.addEventListener('pointerdown', (event) => {
    if (input.disabled || event.button !== 0 || drag) return;
    event.preventDefault();
    input.focus({ preventScroll: true });
    input.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY,
      initial: input.valueAsNumber, moved: false };
  });
  input.addEventListener('pointermove', (event) => {
    if (drag?.id !== event.pointerId) return;
    const dx = event.clientX - drag.x;
    const dy = drag.y - event.clientY;
    if (Math.hypot(dx, dy) >= 5) drag.moved = true;
    if (!drag.moved) return;
    const movement = Math.abs(dx) > Math.abs(dy) ? dx : dy;
    setValue(drag.initial + (stepped ? movement / 18 : movement * (max - min) / 140));
  });
  input.addEventListener('pointerup', (event) => {
    if (drag?.id !== event.pointerId) return;
    if (!drag.moved && stepped) setValue(input.valueAsNumber >= max ? min : input.valueAsNumber + 1);
  });
  input.addEventListener('lostpointercapture', () => { drag = undefined; });
}

let audio;
let stemSyncTimer;
let trailFrame = null;
let previousVideoTime = -1;
let echoAmount = 0;
let starting = false;
let repeatLength = 0;
let repeatStart = 0;

function setupAudio() {
  const AudioContext = window.AudioContext || window.webkitAudioContext;
  const context = new AudioContext();
  const source = context.createMediaElementSource(video);
  const original = context.createGain();
  const mix = context.createGain();
  const stems = stemButtons.map((button) => {
    const media = new Audio(`./media/stems/${button.dataset.stem}.m4a`);
    media.preload = 'auto';
    media.loop = true;
    media.preservesPitch = false;
    if ('webkitPreservesPitch' in media) media.webkitPreservesPitch = false;
    const gain = context.createGain();
    gain.gain.value = 0;
    context.createMediaElementSource(media).connect(gain).connect(mix);
    media.addEventListener('error', () => {
      stemButtons.forEach((item) => { item.disabled = true; });
      showError('The individual stems couldn’t load. Reset Mix to hear the original soundtrack.');
      updateStemMix();
    });
    return { button, media, gain };
  });
  const delay = context.createDelay(1);
  const feedback = context.createGain();
  const wet = context.createGain();
  const clean = context.createGain();
  const driveInput = context.createGain();
  const saturator = context.createWaveShaper();
  const driveWet = context.createGain();
  const effected = context.createGain();
  const transport = context.createGain();
  const masterMute = context.createGain();

  delay.delayTime.value = 0.28;
  transport.gain.value = 0;
  wet.gain.value = 0;
  feedback.gain.value = 0;
  driveWet.gain.value = 0;
  saturator.curve = Float32Array.from({ length: 2049 }, (_, i) =>
    0.85 * Math.tanh((i / 1024 - 1) * 2) / Math.tanh(2));
  saturator.oversample = '2x';

  source.connect(original).connect(mix);
  mix.connect(clean).connect(effected);
  mix.connect(driveInput).connect(saturator).connect(driveWet).connect(effected);
  effected.connect(transport).connect(masterMute).connect(context.destination);
  effected.connect(delay).connect(wet).connect(transport);
  delay.connect(feedback).connect(delay);
  return { context, original, stems, wet, feedback, clean, driveInput, driveWet, transport, masterMute };
}

function updateStemMix() {
  if (!audio) return;
  const ready = audio.stems.every(({ media }) => !media.paused && media.readyState >= 2 && !media.error);
  const hasMutedStem = stemButtons.some((button) => !stemIsOn(button));
  const allMuted = stemButtons.every((button) => !stemIsOn(button));
  const useStems = ready && hasMutedStem;
  const now = audio.context.currentTime;
  // A seek can temporarily make the stems unavailable. Never bypass active mutes.
  audio.original.gain.value = hasMutedStem ? 0 : 1;
  audio.masterMute.gain.value = allMuted ? 0 : 1;
  for (const { button, gain } of audio.stems) {
    if (ready) button.disabled = false;
    gain.gain.setTargetAtTime(useStems && stemIsOn(button) ? 1 : 0, now, 0.015);
  }
}

function syncStems(force = false) {
  if (!audio) return;
  for (const { media } of audio.stems) {
    if (!Number.isFinite(media.duration) || !media.duration) continue;
    const target = video.currentTime % media.duration;
    const difference = Math.abs(media.currentTime - target);
    if (force || Math.min(difference, media.duration - difference) > 0.10) media.currentTime = target;
  }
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
  const [echo, drive, speed, length] = controls.map(selectedValue);
  updateKnobs();

  image.style.filter = `brightness(${1 + drive * 0.5})`;
  video.playbackRate = speed;
  if (repeatLength !== length) {
    repeatLength = length;
    anchorRepeat();
  }
  echoAmount = echo;
  trail.style.opacity = String(echo * 0.8);
  if (!echo) clearTrail();
  else if (!video.paused && trailFrame === null) drawTrail();

  if (audio) {
    const now = audio.context.currentTime;
    for (const { media } of audio.stems) media.playbackRate = speed;
    audio.wet.gain.setTargetAtTime(echo * 0.45, now, 0.025);
    audio.feedback.gain.setTargetAtTime(echo * 0.4, now, 0.025);
    audio.clean.gain.setTargetAtTime(1 - drive, now, 0.025);
    audio.driveInput.gain.setTargetAtTime(1 + 2 * drive, now, 0.025);
    audio.driveWet.gain.setTargetAtTime(drive, now, 0.025);
  }
}

function resetEffects() {
  controls.forEach((control) => {
    control.value = control.defaultValue;
  });
}

function anchorRepeat() {
  repeatStart = Number.isFinite(video.duration)
    ? Math.min(video.currentTime, Math.max(0, video.duration - repeatLength - 0.1))
    : video.currentTime;
}

function repeatSection() {
  if (!repeatLength || video.paused || video.seeking || video.readyState < 2) return;
  if (video.currentTime >= repeatStart + repeatLength || video.currentTime < repeatStart - 0.05) {
    video.currentTime = repeatStart;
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

function stopStems() {
  clearInterval(stemSyncTimer);
  audio?.stems.forEach(({ media }) => media.pause());
}

function playStems() {
  if (!audio || video.paused) return;
  clearInterval(stemSyncTimer);
  syncStems(true);
  for (const { media } of audio.stems) {
    if (media.paused) media.play().then(updateStemMix, updateStemMix);
  }
  stemSyncTimer = setInterval(() => {
    syncStems();
    updateStemMix();
  }, 200);
}

function showError(message) {
  status.textContent = message;
  status.hidden = false;
}

function updateFullscreenButton() {
  const active = document.fullscreenElement === picture;
  const label = active ? 'Exit fullscreen' : 'Enter fullscreen';
  fullscreenButton.setAttribute('aria-label', label);
  fullscreenButton.title = label;
}

async function toggleFullscreen() {
  try {
    if (document.fullscreenElement === picture) {
      await document.exitFullscreen();
    } else if (document.fullscreenEnabled && picture.requestFullscreen) {
      await picture.requestFullscreen();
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
    const playback = video.play();
    playStems();
    await Promise.all([audio.context.resume(), playback]);
  } catch {
    video.pause();
    stopStems();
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
controls.forEach(bindKnob);
controls.forEach((control) => control.addEventListener('input', applyMix));
playButton.addEventListener('click', togglePlayback);
fullscreenButton.addEventListener('click', toggleFullscreen);
document.addEventListener('fullscreenchange', updateFullscreenButton);
video.addEventListener('click', togglePlayback);
video.addEventListener('play', updateTransport);
video.addEventListener('playing', () => {
  updateTransport();
  if (!audio?.stems.every(({ media }) => !media.paused)) playStems();
});
video.addEventListener('waiting', () => {
  stopStems();
  if (audio) audio.transport.gain.setTargetAtTime(0, audio.context.currentTime, 0.01);
});
video.addEventListener('pause', () => {
  if (!video.paused) return;
  stopStems();
  updateTransport();
});
video.addEventListener('ended', updateTransport);
video.addEventListener('seeking', clearTrail);
video.addEventListener('seeked', () => {
  syncStems(true);
  updateTransport();
});
video.addEventListener('error', () => showError('The video could not load. Reload the page to try again.'));
video.addEventListener('loadedmetadata', anchorRepeat);
if (video.requestVideoFrameCallback) {
  const onFrame = () => {
    repeatSection();
    video.requestVideoFrameCallback(onFrame);
  };
  video.requestVideoFrameCallback(onFrame);
} else {
  video.addEventListener('timeupdate', repeatSection);
}

resetButton.addEventListener('click', () => {
  resetEffects();
  stemButtons.forEach((button) => setStemOn(button, true));
  if (audio) audio.wet.gain.setValueAtTime(0, audio.context.currentTime);
  applyMix();
  updateStemMix();
});

stemButtons.forEach((button) => {
  button.addEventListener('click', () => {
    setStemOn(button, !stemIsOn(button));
    updateStemMix();
  });
});

applyMix();
