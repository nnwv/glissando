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
const stemButtons = [...document.querySelectorAll('[data-stem]')];
const controls = ['speed', 'filter', 'echo', 'level'].map((id) => document.getElementById(id));

let audio;
let stemSyncTimer;
let trailFrame = null;
let previousVideoTime = -1;
let echoAmount = 0;
let starting = false;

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
      showError('The individual stems couldn’t load. The original mix is still available.');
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
  const transport = context.createGain();

  filter.type = 'lowpass';
  filter.Q.value = 0;
  delay.delayTime.value = 0.28;
  transport.gain.value = 0;
  filtered.gain.value = 0;
  wet.gain.value = 0;
  feedback.gain.value = 0;

  source.connect(original).connect(mix);
  mix.connect(dry).connect(level);
  mix.connect(filter).connect(filtered).connect(level);
  level.connect(transport).connect(context.destination);
  level.connect(delay).connect(wet).connect(transport);
  delay.connect(feedback).connect(delay);
  return { context, original, stems, filter, dry, filtered, wet, feedback, level, transport };
}

function updateStemMix() {
  if (!audio) return;
  const ready = audio.stems.every(({ media }) => !media.paused && media.readyState >= 2 && !media.error);
  const useStems = ready && stemButtons.some((button) => button.getAttribute('aria-pressed') === 'true');
  const now = audio.context.currentTime;
  audio.original.gain.setTargetAtTime(useStems ? 0 : 1, now, 0.015);
  for (const { button, gain } of audio.stems) {
    if (ready) button.disabled = false;
    gain.gain.setTargetAtTime(useStems && button.getAttribute('aria-pressed') === 'false' ? 1 : 0, now, 0.015);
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
  const [speed, filter, echo, level] = controls.map((control) => Number(control.value));

  video.playbackRate = speed;
  picture.style.filter = `brightness(${level}) blur(${filter * 7}px)`;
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
controls.forEach((control) => control.addEventListener('change', applyMix));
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

resetButton.addEventListener('click', () => {
  controls.forEach((control) => {
    control.selectedIndex = [...control.options].findIndex((option) => option.defaultSelected);
  });
  if (audio) audio.wet.gain.setValueAtTime(0, audio.context.currentTime);
  applyMix();
  clearTrail();
  video.currentTime = 0;
  stemButtons.forEach((button) => button.setAttribute('aria-pressed', 'false'));
  updateStemMix();
  startPlayback();
});

stemButtons.forEach((button) => {
  button.addEventListener('click', () => {
    button.setAttribute('aria-pressed', String(button.getAttribute('aria-pressed') === 'false'));
    updateStemMix();
  });
});

applyMix();
