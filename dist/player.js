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
const controls = ['speed', 'filter', 'echo', 'level', 'pan', 'repeat', 'drive', 'distance']
  .map((id) => document.getElementById(id));
const panControl = document.getElementById('pan');
const distanceControl = document.getElementById('distance');
const effectGrid = document.getElementById('effectGrid');
const homePositions = new Map(['speed', 'filter', 'echo', 'level', 'drive', 'repeat']
  .map((id, index) => [document.getElementById(id), [0, 0.04, 0.26, 0.64, 0.75, 0.98][index]]));
const positions = new Map(homePositions);
const outputs = new Map([...controls, ...stemButtons].map((input) => [
  input, document.querySelector(`output[for="${input.id}"]`),
]));
const selectedValue = (input) => input.dataset.values.split('|')[input.valueAsNumber];

const clamp = (value) => Math.min(1, Math.max(0, value));
const gridWidthAt = (depth) => 0.9 - depth * 0.2;

function updateControls() {
  for (const input of outputs.keys()) {
    const text = input.dataset.labels?.split('|')[input.valueAsNumber]
      ?? (input.valueAsNumber ? 'On' : 'Muted');
    const depth = input.valueAsNumber / Number(input.max);
    if (input === distanceControl || positions.has(input)) {
      const x = input === distanceControl
        ? panControl.valueAsNumber / Number(panControl.max)
        : positions.get(input);
      input.parentElement.style.left = `${50 + (x - 0.5) * gridWidthAt(depth) * 100}%`;
      input.parentElement.style.top = `${82 - depth * 64}%`;
    } else if (input !== panControl) {
      input.parentElement.style.setProperty('--knob-angle', `${-135 + 270 * depth}deg`);
    }
    outputs.get(input).value = text;
    input.setAttribute('aria-valuetext', text);
  }
}

function bindGridPiece(input) {
  let drag;
  input.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || drag) return;
    event.preventDefault();
    input.focus({ preventScroll: true });
    const rect = input.parentElement.getBoundingClientRect();
    drag = {
      id: event.pointerId,
      x: event.clientX - rect.left - rect.width / 2,
      y: event.clientY - rect.top - rect.height / 2,
    };
    input.setPointerCapture(event.pointerId);
  });
  input.addEventListener('pointermove', (event) => {
    if (drag?.id !== event.pointerId) return;
    const rect = effectGrid.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = (event.clientX - drag.x - rect.left) / rect.width;
    const y = (event.clientY - drag.y - rect.top) / rect.height;
    const max = Number(input.max);
    const step = Math.round(clamp((0.82 - y) / 0.64) * max);
    const across = clamp((x - 0.5) / gridWidthAt(step / max) + 0.5);
    let panChanged = false;
    if (input === distanceControl) {
      const panStep = Math.round(across * Number(panControl.max));
      panChanged = panStep !== panControl.valueAsNumber;
      panControl.value = String(panStep);
    } else {
      positions.set(input, across);
    }
    if (step === input.valueAsNumber && !panChanged) {
      updateControls();
      return;
    }
    input.value = String(step);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  input.addEventListener('lostpointercapture', () => { drag = undefined; });
}

function bindKnob(input) {
  let drag;
  function setStep(step) {
    const next = Math.max(0, Math.min(Number(input.max), step));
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
    setStep(drag.initial + Math.round(movement / 18));
  });
  input.addEventListener('pointerup', (event) => {
    if (drag?.id !== event.pointerId) return;
    if (!drag.moved) setStep((input.valueAsNumber + 1) % (Number(input.max) + 1));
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

function makeDriveCurve(amount) {
  const strength = 1 + amount * 7;
  return Float32Array.from({ length: 2048 }, (_, index) =>
    Math.tanh((index / 2047 * 2 - 1) * strength) / Math.tanh(strength));
}

function makeReverb(context) {
  const length = Math.floor(context.sampleRate * 1.2);
  const impulse = context.createBuffer(2, length, context.sampleRate);
  for (let channel = 0; channel < 2; channel++) {
    const samples = impulse.getChannelData(channel);
    for (let index = 0; index < length; index++) {
      samples[index] = (Math.random() * 2 - 1) * (1 - index / length) ** 3;
    }
  }
  return impulse;
}

function setupGrain() {
  const tile = document.createElement('canvas');
  tile.width = tile.height = 96;
  const context = tile.getContext('2d');
  if (!context) return;
  const pixels = context.createImageData(96, 96);
  for (let i = 0; i < pixels.data.length; i += 4) {
    const shade = Math.random() < 0.5 ? 0 : 255;
    pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = shade;
    pixels.data[i + 3] = 100;
  }
  context.putImageData(pixels, 0, 0);
  image.style.setProperty('--grain-tile', `url("${tile.toDataURL()}")`);
}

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
  const filter = context.createBiquadFilter();
  const dry = context.createGain();
  const filtered = context.createGain();
  const delay = context.createDelay(1);
  const feedback = context.createGain();
  const wet = context.createGain();
  const level = context.createGain();
  const tone = context.createGain();
  const shaper = context.createWaveShaper();
  const driveWet = context.createGain();
  const driveDry = context.createGain();
  const pan = context.createStereoPanner();
  const direct = context.createGain();
  const reverb = context.createConvolver();
  const reverbWet = context.createGain();
  const transport = context.createGain();
  const masterMute = context.createGain();

  filter.type = 'lowpass';
  filter.Q.value = 0;
  delay.delayTime.value = 0.28;
  transport.gain.value = 0;
  filtered.gain.value = 0;
  wet.gain.value = 0;
  feedback.gain.value = 0;
  driveWet.gain.value = 0;
  reverbWet.gain.value = 0;
  shaper.oversample = '2x';
  reverb.buffer = makeReverb(context);

  source.connect(original).connect(mix);
  mix.connect(dry).connect(tone);
  mix.connect(filter).connect(filtered).connect(tone);
  tone.connect(driveDry).connect(level);
  tone.connect(shaper).connect(driveWet).connect(level);
  level.connect(pan);
  level.connect(delay).connect(wet).connect(pan);
  pan.connect(direct).connect(transport).connect(masterMute).connect(context.destination);
  pan.connect(reverb).connect(reverbWet).connect(transport);
  delay.connect(feedback).connect(delay);
  return { context, original, stems, filter, dry, filtered, wet, feedback, level,
    shaper, driveWet, driveDry, pan, direct, reverbWet, transport, masterMute };
}

function updateStemMix() {
  if (!audio) return;
  const ready = audio.stems.every(({ media }) => !media.paused && media.readyState >= 2 && !media.error);
  const hasMutedStem = stemButtons.some((button) => button.valueAsNumber === 0);
  const allMuted = stemButtons.every((button) => button.valueAsNumber === 0);
  const useStems = ready && hasMutedStem;
  const now = audio.context.currentTime;
  // A seek can temporarily make the stems unavailable. Never bypass active mutes.
  audio.original.gain.value = hasMutedStem ? 0 : 1;
  audio.masterMute.gain.value = allMuted ? 0 : 1;
  for (const { button, gain } of audio.stems) {
    if (ready) button.disabled = false;
    gain.gain.setTargetAtTime(useStems ? button.valueAsNumber : 0, now, 0.015);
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
  const [speed, filter, echo, level, pan, length, drive, distance] =
    controls.map((control) => Number(selectedValue(control)));
  updateControls();

  video.playbackRate = speed;
  image.style.filter = `brightness(${level}) blur(${filter * 7}px) contrast(${1 + drive * 0.65})`;
  const imageScale = (1 - distance * 0.3).toFixed(3);
  image.style.transform = `translateX(${pan * 9}%) scale(${imageScale})`;
  image.style.setProperty('--grain-opacity', String(drive * 0.45));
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
    audio.stems.forEach(({ media }) => { media.playbackRate = speed; });
    audio.filter.frequency.setTargetAtTime(19000 * (420 / 19000) ** filter, now, 0.025);
    audio.dry.gain.setTargetAtTime(filter === 0 ? 1 : 0, now, 0.025);
    // Bypass the filter entirely at zero.
    audio.filtered.gain.setTargetAtTime(filter === 0 ? 0 : 1, now, 0.025);
    audio.wet.gain.setTargetAtTime(echo * 0.45, now, 0.025);
    audio.feedback.gain.setTargetAtTime(echo * 0.4, now, 0.025);
    audio.level.gain.setTargetAtTime(level, now, 0.025);
    if (drive && audio.drive !== drive) audio.shaper.curve = makeDriveCurve(drive);
    audio.drive = drive;
    audio.driveDry.gain.setTargetAtTime(1 - drive * 0.7, now, 0.025);
    audio.driveWet.gain.setTargetAtTime(drive * 0.7, now, 0.025);
    audio.pan.pan.setTargetAtTime(pan, now, 0.025);
    audio.direct.gain.setTargetAtTime(1 - distance * 0.6, now, 0.025);
    audio.reverbWet.gain.setTargetAtTime(distance * 0.65, now, 0.025);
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
controls.filter((input) => input !== panControl).forEach(bindGridPiece);
stemButtons.forEach(bindKnob);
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
  for (const [input, position] of homePositions) positions.set(input, position);
  stemButtons.forEach((button) => { button.value = button.defaultValue; });
  if (audio) audio.wet.gain.setValueAtTime(0, audio.context.currentTime);
  applyMix();
  updateStemMix();
});

stemButtons.forEach((button) => {
  button.addEventListener('input', () => {
    updateControls();
    updateStemMix();
  });
});

setupGrain();
applyMix();
