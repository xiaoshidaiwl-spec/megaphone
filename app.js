const ui = {
  badge: document.getElementById("statusBadge"),
  levelText: document.getElementById("levelText"),
  levelBar: document.getElementById("levelBar"),
  toggleBtn: document.getElementById("toggleBtn"),
  muteBtn: document.getElementById("muteBtn"),
  gainRange: document.getElementById("gainRange"),
  gainValue: document.getElementById("gainValue"),
  micSelect: document.getElementById("micSelect"),
  echoToggle: document.getElementById("echoToggle"),
  noiseToggle: document.getElementById("noiseToggle"),
  highpassToggle: document.getElementById("highpassToggle"),
  limiterToggle: document.getElementById("limiterToggle"),
  mediaOutToggle: document.getElementById("mediaOutToggle"),
  gateToggle: document.getElementById("gateToggle"),
  gateRange: document.getElementById("gateRange"),
  gateValue: document.getElementById("gateValue"),
  outAudio: document.getElementById("outAudio"),
  hint: document.getElementById("hintText"),
};

let audioCtx = null;
let stream = null;
let sourceNode = null;
let highpassNode = null;
let gateGainNode = null;
let gainNode = null;
let limiterNode = null;
let analyserNode = null;
let mediaDestNode = null;
let lastOpenAt = 0;
let gateOpen = true;
let lastAppliedGate = null;
const SETTINGS_KEY = "megaphone_settings_v1";

function saveSettings() {
  try {
    const data = {
      gain: ui.gainRange.value,
      echo: ui.echoToggle.checked,
      noise: ui.noiseToggle.checked,
      highpass: ui.highpassToggle.checked,
      limiter: ui.limiterToggle.checked,
      mediaOut: ui.mediaOutToggle.checked,
      gate: ui.gateToggle.checked,
      gateRange: ui.gateRange.value,
    };
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(data));
  } catch {}
}

function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return;
    const d = JSON.parse(raw);
    if (d.gain !== undefined) ui.gainRange.value = d.gain;
    if (typeof d.echo === "boolean") ui.echoToggle.checked = d.echo;
    if (typeof d.noise === "boolean") ui.noiseToggle.checked = d.noise;
    if (typeof d.highpass === "boolean") ui.highpassToggle.checked = d.highpass;
    if (typeof d.limiter === "boolean") ui.limiterToggle.checked = d.limiter;
    if (typeof d.mediaOut === "boolean") ui.mediaOutToggle.checked = d.mediaOut;
    if (typeof d.gate === "boolean") ui.gateToggle.checked = d.gate;
    if (d.gateRange !== undefined) ui.gateRange.value = d.gateRange;
  } catch {}
  ui.gainValue.textContent = `${ui.gainRange.value}%`;
  ui.gateValue.textContent = `${ui.gateRange.value}%`;
}
let meterRaf = null;
let wakeLock = null;
let isRunning = false;
let isMuted = false;

function setStatus(text, type, hintMsg) {
  ui.badge.textContent = text;
  ui.badge.className = `badge ${type}`;
  if (hintMsg) ui.hint.textContent = hintMsg;
}

function updateGain() {
  const pct = Number(ui.gainRange.value);
  ui.gainValue.textContent = `${pct}%`;
  if (gainNode && audioCtx) {
    const target = isMuted ? 0 : pct / 100;
    gainNode.gain.setTargetAtTime(target, audioCtx.currentTime, 0.02);
  }
}

async function refreshMicList() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  const current = ui.micSelect.value;
  const devices = await navigator.mediaDevices.enumerateDevices();
  const mics = devices.filter((d) => d.kind === "audioinput");
  ui.micSelect.innerHTML = `<option value="">默认麦克风</option>`;
  mics.forEach((mic, idx) => {
    const opt = document.createElement("option");
    opt.value = mic.deviceId;
    opt.textContent = mic.label || `麦克风 ${idx + 1}`;
    ui.micSelect.appendChild(opt);
  });
  if ([...ui.micSelect.options].some((o) => o.value === current)) {
    ui.micSelect.value = current;
  }
}

function connectAudioGraph() {
  if (!sourceNode || !highpassNode || !gateGainNode || !gainNode || !limiterNode || !analyserNode || !audioCtx) return;
  sourceNode.disconnect();
  highpassNode.disconnect();
  analyserNode.disconnect();
  gateGainNode.disconnect();
  gainNode.disconnect();
  limiterNode.disconnect();

  if (ui.highpassToggle.checked) {
    sourceNode.connect(highpassNode);
    highpassNode.connect(analyserNode);
  } else {
    sourceNode.connect(analyserNode);
  }
  analyserNode.connect(gateGainNode);
  gateGainNode.connect(gainNode);

  let tail = gainNode;
  if (ui.limiterToggle.checked) {
    gainNode.connect(limiterNode);
    tail = limiterNode;
  }

  if (ui.mediaOutToggle.checked && mediaDestNode) {
    tail.connect(mediaDestNode);
    ui.outAudio.srcObject = mediaDestNode.stream;
    ui.outAudio.play().catch(() => {
      ui.hint.textContent = "媒体输出被浏览器暂停，请点一下“停止扩音”后重新开始。";
    });
  } else {
    ui.outAudio.pause();
    ui.outAudio.srcObject = null;
    tail.connect(audioCtx.destination);
  }
}

function startMeter() {
  const data = new Uint8Array(analyserNode.fftSize);
  const loop = () => {
    if (!isRunning || !analyserNode) return;
    analyserNode.getByteTimeDomainData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i += 1) {
      const v = (data[i] - 128) / 128;
      sum += v * v;
    }
    const rms = Math.sqrt(sum / data.length);
    const pct = isMuted ? 0 : Math.min(100, Math.round(rms * 240));
    if (gateGainNode && audioCtx) {
      let targetOpen = true;
      if (ui.gateToggle.checked) {
        const openThreshold = Number(ui.gateRange.value);
        const closeThreshold = Math.max(1, openThreshold * 0.6);
        const now = performance.now();
        if (pct >= openThreshold || (gateOpen && pct >= closeThreshold)) {
          lastOpenAt = now;
          gateOpen = true;
        } else if (now - lastOpenAt >= 450) {
          gateOpen = false;
        }
        targetOpen = gateOpen;
      } else {
        gateOpen = true;
      }
      if (lastAppliedGate !== targetOpen) {
        lastAppliedGate = targetOpen;
        gateGainNode.gain.setTargetAtTime(targetOpen ? 1 : 0, audioCtx.currentTime, targetOpen ? 0.015 : 0.08);
      }
    }
    ui.levelBar.style.width = `${pct}%`;
    ui.levelText.textContent = `${pct}%`;
    meterRaf = requestAnimationFrame(loop);
  };
  loop();
}

async function requestWakeLock() {
  if (!("wakeLock" in navigator)) return;
  try {
    wakeLock = await navigator.wakeLock.request("screen");
  } catch {
    wakeLock = null;
  }
}

async function releaseWakeLock() {
  if (wakeLock) {
    try { await wakeLock.release(); } catch {}
    wakeLock = null;
  }
}

async function startMegaphone() {
  if (!navigator.mediaDevices?.getUserMedia) {
    setStatus("不支持", "error", "请使用 HTTPS 链接并在 iPhone Safari 中打开此页面。");
    return;
  }
  try {
    setStatus("连接中", "idle", "正在请求麦克风权限...");
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!audioCtx) audioCtx = new AudioContextClass({ latencyHint: "interactive" });
    if (audioCtx.state === "suspended") await audioCtx.resume();

    const selectedId = ui.micSelect.value;
    const constraints = {
      audio: {
        ...(selectedId ? { deviceId: { exact: selectedId } } : {}),
        echoCancellation: ui.echoToggle.checked,
        noiseSuppression: ui.noiseToggle.checked,
        autoGainControl: false,
      },
      video: false,
    };

    stream = await navigator.mediaDevices.getUserMedia(constraints);
    sourceNode = audioCtx.createMediaStreamSource(stream);
    highpassNode = audioCtx.createBiquadFilter();
    highpassNode.type = "highpass";
    highpassNode.frequency.value = 110;
    highpassNode.Q.value = 0.7;
    gateGainNode = audioCtx.createGain();
    gateOpen = !ui.gateToggle.checked;
    lastOpenAt = 0;
    lastAppliedGate = gateOpen;
    gateGainNode.gain.value = gateOpen ? 1 : 0;
    gainNode = audioCtx.createGain();
    limiterNode = audioCtx.createDynamicsCompressor();
    limiterNode.threshold.value = -6;
    limiterNode.knee.value = 6;
    limiterNode.ratio.value = 12;
    limiterNode.attack.value = 0.003;
    limiterNode.release.value = 0.12;
    analyserNode = audioCtx.createAnalyser();
    analyserNode.fftSize = 512;
    mediaDestNode = audioCtx.createMediaStreamDestination();

    isRunning = true;
    isMuted = false;
    connectAudioGraph();
    updateGain();
    startMeter();
    await refreshMicList();
    await requestWakeLock();

    ui.toggleBtn.textContent = "停止扩音";
    ui.toggleBtn.classList.add("active");
    ui.muteBtn.disabled = false;
    ui.muteBtn.textContent = "一键静音";
    ui.muteBtn.classList.remove("muted");
    setStatus("扩音中", "live", "扩音已开启。若出现刺耳啸叫，请立刻点“一键静音”或调低增益。");
  } catch (err) {
    stopMegaphone();
    setStatus("启动失败", "error", `无法开启麦克风：${err?.message || "请检查权限与 HTTPS 环境"}`);
  }
}

function stopMegaphone() {
  isRunning = false;
  isMuted = false;
  if (meterRaf) cancelAnimationFrame(meterRaf);
  meterRaf = null;
  if (stream) {
    stream.getTracks().forEach((t) => t.stop());
    stream = null;
  }
  if (sourceNode) sourceNode.disconnect();
  if (highpassNode) highpassNode.disconnect();
  if (gateGainNode) gateGainNode.disconnect();
  if (gainNode) gainNode.disconnect();
  if (limiterNode) limiterNode.disconnect();
  if (analyserNode) analyserNode.disconnect();
  if (ui.outAudio) { ui.outAudio.pause(); ui.outAudio.srcObject = null; }
  sourceNode = highpassNode = gateGainNode = gainNode = limiterNode = analyserNode = mediaDestNode = null;
  lastOpenAt = 0;
  gateOpen = true;
  lastAppliedGate = null;
  releaseWakeLock();

  ui.levelBar.style.width = "0%";
  ui.levelText.textContent = "0%";
  ui.toggleBtn.textContent = "开始扩音";
  ui.toggleBtn.classList.remove("active");
  ui.muteBtn.disabled = true;
  ui.muteBtn.textContent = "一键静音";
  ui.muteBtn.classList.remove("muted");
  setStatus("未启动", "idle", "提示：先连接蓝牙音响，再点击“开始扩音”。请将麦克风远离音响以免啸叫。");
}

ui.toggleBtn.addEventListener("click", () => (isRunning ? stopMegaphone() : startMegaphone()));
ui.muteBtn.addEventListener("click", () => {
  if (!isRunning) return;
  isMuted = !isMuted;
  updateGain();
  ui.muteBtn.textContent = isMuted ? "取消静音" : "一键静音";
  ui.muteBtn.classList.toggle("muted", isMuted);
  setStatus(isMuted ? "已静音" : "扩音中", isMuted ? "muted" : "live");
});
ui.gainRange.addEventListener("input", () => { updateGain(); saveSettings(); });
ui.highpassToggle.addEventListener("change", () => { connectAudioGraph(); saveSettings(); });
ui.limiterToggle.addEventListener("change", () => { connectAudioGraph(); saveSettings(); });
ui.mediaOutToggle.addEventListener("change", () => { connectAudioGraph(); saveSettings(); });
ui.gateToggle.addEventListener("change", () => { lastAppliedGate = null; saveSettings(); });
ui.gateRange.addEventListener("input", () => {
  ui.gateValue.textContent = `${ui.gateRange.value}%`;
  saveSettings();
});
ui.micSelect.addEventListener("change", async () => { if (isRunning) { stopMegaphone(); await startMegaphone(); } });
ui.echoToggle.addEventListener("change", async () => { saveSettings(); if (isRunning) { stopMegaphone(); await startMegaphone(); } });
ui.noiseToggle.addEventListener("change", async () => { saveSettings(); if (isRunning) { stopMegaphone(); await startMegaphone(); } });

navigator.mediaDevices?.addEventListener?.("devicechange", refreshMicList);
document.addEventListener("visibilitychange", async () => {
  if (document.visibilityState === "visible" && isRunning) {
    if (audioCtx?.state === "suspended") await audioCtx.resume();
    await requestWakeLock();
  }
});
loadSettings();
refreshMicList();
