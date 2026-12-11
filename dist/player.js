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
const controls = ['delay', 'drive', 'speed', 'loop']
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

let activeEffect = controls[0];

function selectEffect(input) {
  activeEffect.closest('label').classList.remove('is-selected');
  activeEffect = input;
  activeEffect.closest('label').classList.add('is-selected');
}

function handleMixKey(event) {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const target = event.target;
  if (target instanceof HTMLElement && (target.isContentEditable ||
      (target.matches('input, textarea, select') && !controls.includes(target)))) return;

  if (/^[1-4]$/.test(event.key)) {
    event.preventDefault();
    if (!event.repeat) stemButtons[Number(event.key) - 1].click();
    return;
  }

  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault();
    const direction = event.key === 'ArrowRight' ? 1 : -1;
    const next = (controls.indexOf(activeEffect) + direction + controls.length) % controls.length;
    controls[next].focus({ preventScroll: true });
    return;
  }

  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
  event.preventDefault();
  const min = Number(activeEffect.min);
  const max = Number(activeEffect.max);
  const step = activeEffect.step === 'any' ? (max - min) / 50 : Number(activeEffect.step);
  const direction = event.key === 'ArrowUp' ? 1 : -1;
  const value = Math.min(max, Math.max(min, activeEffect.valueAsNumber + direction * step));
  if (value === activeEffect.valueAsNumber) return;
  activeEffect.value = String(value);
  activeEffect.dispatchEvent(new Event('input', { bubbles: true }));
}

function updateKnobs() {
  for (const input of controls) {
    let text = input.dataset.labels?.split('|')[input.valueAsNumber]
      ?? (input.id === 'speed' ? `${input.valueAsNumber.toFixed(2)}×` : `${Math.round(input.valueAsNumber * 100)}%`);
    if (input.id === 'delay') {
      text = input.valueAsNumber ? `${Math.max(1, Math.round(input.valueAsNumber * 1000))} ms` : 'Off';
    } else if (input.id === 'drive') {
      const value = Math.round(input.valueAsNumber);
      text = value === 0 ? '0' : `${value > 0 ? '+' : '−'}${Math.abs(value)}`;
    }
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
let delaySeconds = 0;
const frameWidth = 160;
const frameHeight = 90;
const frameTimes = new Float64Array(32).fill(-Infinity);
const history = document.createElement('canvas');
history.width = frameWidth * 8;
history.height = frameHeight * 4;
const historyContext = history.getContext('2d');
let nextFrame = 0;
let lastCapture = -Infinity;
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
  const delayDry = context.createGain();
  const wet = context.createGain();
  const clean = context.createGain();
  const darkFilter = context.createBiquadFilter();
  const darkWet = context.createGain();
  const driveInput = context.createGain();
  const saturator = context.createWaveShaper();
  const driveWet = context.createGain();
  const effected = context.createGain();
  const transport = context.createGain();
  const masterMute = context.createGain();

  delay.delayTime.value = 0;
  transport.gain.value = 0;
  wet.gain.value = 0;
  feedback.gain.value = 0;
  driveWet.gain.value = 0;
  darkFilter.type = 'lowpass';
  darkFilter.Q.value = -3;
  darkWet.gain.value = 0;
  saturator.curve = Float32Array.from({ length: 2049 }, (_, i) =>
    0.85 * Math.tanh((i / 1024 - 1) * 2) / Math.tanh(2));
  saturator.oversample = '2x';

  source.connect(original).connect(mix);
  mix.connect(clean).connect(effected);
  mix.connect(darkFilter).connect(darkWet).connect(effected);
  mix.connect(driveInput).connect(saturator).connect(driveWet).connect(effected);
  effected.connect(delayDry).connect(transport).connect(masterMute).connect(context.destination);
  effected.connect(delay).connect(wet).connect(transport);
  delay.connect(feedback).connect(delay);
  return {
    context, original, stems, delay, delayDry, wet, feedback, clean,
    darkFilter, darkWet, driveInput, driveWet, transport, masterMute,
  };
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
  frameTimes.fill(-Infinity);
  lastCapture = -Infinity;
  nextFrame = 0;
  trailContext.clearRect(0, 0, trail.width, trail.height);
}

function drawTrail(now = performance.now()) {
  trailFrame = null;
  if (video.paused || !delaySeconds) return;

  if (video.readyState >= 2 && !video.seeking) {
    if (now - lastCapture >= 1000 / 30) {
      historyContext.drawImage(video, nextFrame % 8 * frameWidth,
        Math.floor(nextFrame / 8) * frameHeight, frameWidth, frameHeight);
      frameTimes[nextFrame] = now;
      nextFrame = (nextFrame + 1) % frameTimes.length;
      lastCapture = now;
    }
    const target = now - delaySeconds * 1000;
    let closest = -1;
    for (let i = 0; i < frameTimes.length; i++) {
      if (!Number.isFinite(frameTimes[i])) continue;
      if (closest < 0 || Math.abs(frameTimes[i] - target) < Math.abs(frameTimes[closest] - target)) closest = i;
    }
    if (closest >= 0) trailContext.drawImage(history, closest % 8 * frameWidth,
      Math.floor(closest / 8) * frameHeight, frameWidth, frameHeight, 0, 0, trail.width, trail.height);
  }
  trailFrame = requestAnimationFrame(drawTrail);
}

function applyMix() {
  const [delay, drive, speed, length] = controls.map(selectedValue);
  updateKnobs();

  const driveOffset = drive / 100;
  const darkness = Math.max(0, -driveOffset);
  const saturation = Math.max(0, driveOffset);
  const brightness = 1 + driveOffset * (driveOffset < 0 ? 0.75 : 0.5);
  image.style.filter = `brightness(${brightness})`;
  video.playbackRate = speed;
  if (repeatLength !== length) {
    repeatLength = length;
    anchorRepeat();
  }
  delaySeconds = delay;
  const delayAmount = delay / Number(controls[0].max);
  const wetAmount = Math.sqrt(delayAmount);
  trail.style.opacity = String(wetAmount * 0.5);
  if (!delay) clearTrail();
  else if (!video.paused && trailFrame === null) drawTrail();

  if (audio) {
    const now = audio.context.currentTime;
    for (const { media } of audio.stems) media.playbackRate = speed;
    audio.delay.delayTime.setTargetAtTime(delay, now, 0.025);
    // Make room for the delayed signal so the dry mix doesn't mask the repeats.
    audio.delayDry.gain.setTargetAtTime(1 - wetAmount * 0.8, now, 0.025);
    audio.wet.gain.setTargetAtTime(wetAmount * 0.55, now, 0.025);
    audio.feedback.gain.setTargetAtTime(wetAmount * 0.62, now, 0.025);
    const darkBlend = Math.min(1, darkness * 4);
    const darkGain = 10 ** (-12 * darkness / 20);
    audio.clean.gain.setTargetAtTime((1 - saturation) * (1 - darkBlend) * darkGain, now, 0.025);
    audio.darkFilter.frequency.setTargetAtTime(18000 * (380 / 18000) ** darkness, now, 0.025);
    audio.darkWet.gain.setTargetAtTime(darkBlend * darkGain, now, 0.025);
    audio.driveInput.gain.setTargetAtTime(1 + 2 * saturation, now, 0.025);
    audio.driveWet.gain.setTargetAtTime(saturation, now, 0.025);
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
  playButton.title = playing ? 'Pause the video and audio' : 'Play the video and audio';
  if (audio) {
    audio.transport.gain.setTargetAtTime(playing ? 1 : 0, audio.context.currentTime, 0.01);
  }
  if (playing && delaySeconds && trailFrame === null) drawTrail();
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
controls.forEach((control) => {
  control.addEventListener('focus', () => selectEffect(control));
  control.addEventListener('input', applyMix);
});
selectEffect(activeEffect);
document.addEventListener('keydown', handleMixKey);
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
