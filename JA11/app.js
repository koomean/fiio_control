import {
  BAND_COUNT,
  EQ_PRESET_NAMES,
  JA11_FILTERS,
  PEQ_LIMITS,
  REPORT_ID,
  parseInputReport,
  requestBandPacket,
  requestDeviceVolumePacket,
  requestEqPresetPacket,
  requestFirmwareVersionPacket,
  requestInlineControlPacket,
  requestMasterGainPacket,
  requestSampleRatePacket,
  requestUacModePacket,
  savePacket,
  setBandPacket,
  setDeviceVolumePacket,
  setEqPresetPacket,
  setInlineControlPacket,
  setMasterGainPacket,
  setUacModePacket,
  validatePeqSnapshot,
} from "./protocol.js";
import { curves, responseAt } from "./equalizer.js";

const NS = "http://www.w3.org/2000/svg";
const DEVICE_COMMAND_INTERVAL = 200;
const EMPTY_HARDWARE_STATE = Object.freeze({
  deviceVolume: null,
  sampleRate: null,
  firmwareVersion: null,
  inlineControl: null,
  eqPreset: null,
  uacMode: null,
});

let device;
let state = structuredClone(curves.studio);
let originalState = structuredClone(state);
let pendingPeq;
let synchronized = false;
let hasDeviceValues = false;
let busy = false;
let audition;
let feedback;
let deviceConnectionActive = false;
let pendingResponse;
let hardwareState = { ...EMPTY_HARDWARE_STATE };
let volumeDraft = null;
let uacDraft = null;
let presetDraft = null;
let armedVolume = null;
let expectedRestart = null;
let history = [];
let future = [];
let activeInputKey;
let dragStart;
let dragIndex;
let comparingOriginal = false;

const $ = (selector) => document.querySelector(selector);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clone = (value) => structuredClone(value);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function quantizePeqNumber(value, limits) {
  const scale = 10 ** limits.decimals;
  const bounded = clamp(value, limits.min, limits.max);
  const quantized = Math.round(bounded * scale) / scale;
  return Object.is(quantized, -0) ? 0 : clamp(quantized, limits.min, limits.max);
}

function formatPeqNumber(value, limits) {
  return Number(value).toFixed(limits.decimals);
}

function hasValidPeqNumber(input) {
  return input.value !== "" && Number.isFinite(input.valueAsNumber) && input.validity.valid;
}

function markInputValidity(input, valid) {
  if (valid) input.removeAttribute("aria-invalid");
  else input.setAttribute("aria-invalid", "true");
}

function normalizePeqInput(input, previousValue, limits) {
  const raw = input.valueAsNumber;
  if (input.value === "" || !Number.isFinite(raw)) {
    input.value = formatPeqNumber(previousValue, limits);
    markInputValidity(input, true);
    return { value: previousValue, restored: true, adjusted: false };
  }

  const value = quantizePeqNumber(raw, limits);
  input.value = formatPeqNumber(value, limits);
  markInputValidity(input, true);
  return { value, restored: false, adjusted: Math.abs(value - raw) > 1e-9 };
}

function hasInvalidPeqInputs() {
  return [...document.querySelectorAll('#masterGain, #bands input[type="number"]')]
    .some((input) => !hasValidPeqNumber(input));
}

function canonical(value) {
  return JSON.stringify({
    masterGain: Number(value.masterGain),
    bands: value.bands.map((band) => ({
      type: band.type,
      freq: Number(band.freq),
      gain: Number(band.gain),
      q: Number(band.q),
    })),
  });
}

function isDirty() {
  return canonical(state) !== canonical(originalState);
}

function isDeviceConnected() {
  return deviceConnectionActive && Boolean(device?.opened);
}

const t = (en, th) => document.documentElement.lang === "th" ? th : en;
const icon = (button, name) => $(button + " use").setAttribute("href", `./assets/icons.svg#${name}`);

function remember(key, value) {
  try { localStorage.setItem(key, value); } catch {} // Still usable without storage.
}

function translate() {
  for (const node of document.querySelectorAll("[data-th]")) {
    node.dataset.en ??= node.textContent;
    node.textContent = t(node.dataset.en, node.dataset.th);
  }
  for (const node of document.querySelectorAll("[data-label-th]")) {
    node.dataset.labelEn ??= node.getAttribute("aria-label");
    const label = t(node.dataset.labelEn, node.dataset.labelTh);
    node.setAttribute("aria-label", label);
    if (node.tagName === "BUTTON") node.title = label;
  }
  $("#language span").textContent = t("EN", "TH");
  $("#language").title = t("เปลี่ยนเป็นภาษาไทย", "Switch to English");
  $("#language").setAttribute("aria-label", t("EN, change language to Thai", "TH, เปลี่ยนเป็นภาษาอังกฤษ"));
  $("#preview").title = t("Listen to this draft without saving", "ลองฟังฉบับร่างโดยไม่บันทึกถาวร");
  $("#save").title = t("Write User 1 to device memory", "บันทึก User 1 ลงหน่วยความจำของ JA11");
}

function updateThemeControl() {
  const dark = document.documentElement.dataset.theme === "dark";
  icon("#themeToggle", dark ? "sun" : "moon");
  $("#themeToggle").setAttribute("aria-pressed", String(dark));
  $("#themeToggle").title = dark ? t("Light mode", "โหมดสว่าง") : t("Dark mode", "โหมดมืด");
}

function requireDeviceConnection() {
  if (!isDeviceConnected()) throw new Error(t("Connect the JA11 first.", "กรุณาเชื่อมต่อ JA11 ก่อน"));
}

function setStatus(message, kind = "") {
  feedback = message && { message, kind };
  renderStatus();
}

function renderStatus() {
  const connected = isDeviceConnected();
  const invalid = hasInvalidPeqInputs();
  const dirty = isDirty();
  const previewed = audition && canonical(audition) === canonical(state);
  let title, detail;
  let kind = "";
  if (!connected) {
    title = dirty ? t("Offline draft", "ฉบับร่างออฟไลน์") : t("Offline preview", "พรีวิวออฟไลน์");
    detail = dirty || hasDeviceValues
      ? t("Connect your JA11 to listen or save.", "เชื่อมต่อ JA11 เพื่อลองฟังหรือบันทึก")
      : t("Drag the points to try the sample EQ. Connect to load your JA11.", "ลองลากจุดเพื่อปรับ EQ ตัวอย่าง หรือเชื่อมต่อเพื่ออ่านค่าจาก JA11");
    if (!navigator.hid) {
      detail = t("Use desktop Chrome or Edge over HTTPS or localhost to connect.", "เชื่อมต่อผ่าน Chrome หรือ Edge บนคอมพิวเตอร์ด้วย HTTPS หรือ localhost");
    }
  } else if (expectedRestart) {
    title = t("Restarting JA11", "กำลังรีสตาร์ต JA11");
    detail = t("Reconnect when the device is ready.", "เชื่อมต่อใหม่เมื่ออุปกรณ์พร้อม");
    kind = "warning";
  } else if (!synchronized) {
    title = busy ? t("Reading JA11", "กำลังอ่านค่า JA11") : t("Incomplete read", "อ่านค่าไม่ครบ");
    detail = t("Read the device again before sending EQ settings.", "อ่านค่าอุปกรณ์อีกครั้งก่อนส่งค่า EQ");
    kind = busy ? "" : "warning";
  } else {
    title = dirty ? t("Unsaved changes", "ยังไม่ได้บันทึก") : t("User 1 synced", "ซิงค์ User 1 แล้ว");
    kind = dirty ? "" : "ok";
    if (comparingOriginal) detail = t("Listening to the last User 1 read.", "กำลังฟังค่า User 1 ที่อ่านล่าสุด");
    else if (previewed) detail = t("Listening to your draft.", "กำลังฟังฉบับร่าง");
    else if (audition) detail = t("Preview again to hear the latest edits.", "กดลองฟังอีกครั้งเพื่อฟังค่าล่าสุด");
    else detail = dirty ? t("Preview your draft before saving.", "ลองฟังฉบับร่างก่อนบันทึก") : t("Ready to edit.", "พร้อมปรับเสียง");
  }
  if (feedback) ({message:detail, kind} = feedback);
  if (invalid) {
    title = t("Check the highlighted value", "ตรวจสอบค่าที่ไฮไลต์");
    detail = t("Enter a valid number to continue.", "กรอกตัวเลขที่ถูกต้องเพื่อดำเนินการต่อ");
    kind = "error";
  }
  $(".commit-state").dataset.kind = kind;
  icon(".commit-state", kind === "ok" ? "circle-check" : kind ? "circle-alert" : "info");
  if ($("#commitTitle").textContent !== title) $("#commitTitle").textContent = title;
  if ($("#status").textContent !== detail) $("#status").textContent = detail;
}

function updateHistoryControls() {
  $("#undo").disabled = !history.length;
  $("#redo").disabled = !future.length;
}

function updateChangeState() {
  const invalid = hasInvalidPeqInputs();
  const canSend = isDeviceConnected() && synchronized && !expectedRestart && !invalid && !busy;
  $("#preview").disabled = !canSend;
  $("#save").disabled = !canSend;
  $("#compare").disabled = !canSend;
  $("#export").disabled = invalid;
  $("#read").disabled = !isDeviceConnected() || Boolean(expectedRestart) || busy;
  $("#connect").disabled = !navigator.hid || busy;
  $("#compare span").textContent = comparingOriginal ? t("Back to draft", "กลับไปฟังฉบับร่าง") : t("Compare", "เปรียบเทียบ");
  $("#compare").title = comparingOriginal ? t("Listen to your draft", "ฟังฉบับร่าง") : t("Listen to the last User 1 read", "ฟังค่า User 1 ที่อ่านล่าสุด");
  $("#compare").setAttribute("aria-pressed", String(comparingOriginal));
  const name = Object.keys(curves).find(key => canonical(curves[key]) === canonical(state));
  $("#curve").value = hasDeviceValues && !isDirty() ? "device" : name || "custom";
  $("#curve [value=device]").disabled = !hasDeviceValues;
  $("#revert").hidden = !hasDeviceValues || !isDirty();
  updateHistoryControls();
  renderStatus();
}

function paintRange(input) {
  const pct = (input.valueAsNumber - Number(input.min)) * 100 / (input.max - input.min);
  const start = input.closest(".gain") ? 50 : 0;
  input.style.setProperty("--from", Math.min(start, pct) + "%");
  input.style.setProperty("--to", Math.max(start, pct) + "%");
}

function renderHardwareState() {
  const connected = isDeviceConnected();
  const active = connected && !expectedRestart && !busy;
  const {deviceVolume, inlineControl, uacMode, eqPreset} = hardwareState;
  $("#connectionBadge").dataset.state = !connected ? "offline" : expectedRestart ? "restarting" : "connected";
  $("#connectionText").textContent = !connected ? t("Disconnected", "ยังไม่เชื่อมต่อ")
    : expectedRestart ? t("Restarting", "กำลังรีสตาร์ต") : t("Connected", "เชื่อมต่อแล้ว");
  $("#connect span").textContent = connected ? t("Reconnect", "เชื่อมต่อใหม่") : t("Connect JA11", "เชื่อมต่อ JA11");
  $("#sampleRate").textContent = hardwareState.sampleRate ?? "—";
  $("#firmwareVersion").textContent = hardwareState.firmwareVersion ?? "—";

  const volumeChanged = Number.isInteger(deviceVolume) && Number.isInteger(volumeDraft) && deviceVolume !== volumeDraft;
  const volume = $("#deviceVolume");
  const number = $("#deviceVolumeNumber");
  volume.value = volumeDraft ?? 0;
  if (number !== document.activeElement || !active) number.value = volumeDraft ?? "";
  volume.disabled = number.disabled = !active || deviceVolume === null;
  paintRange(volume);
  $("#applyVolume").disabled = !active || !volumeChanged;
  $("#applyVolume").hidden = !volumeChanged;
  const verb = armedVolume === volumeDraft ? t("Confirm", "ยืนยัน") : t("Set volume", "ปรับระดับเสียง");
  $("#applyVolume").textContent = `${verb}  ${deviceVolume} → ${volumeDraft}`;

  $("#inlineControl").checked = inlineControl === true;
  $("#inlineControl").disabled = !active || inlineControl === null;
  const unknown = connected ? "—" : t("Not connected", "ยังไม่เชื่อมต่อ");
  for (const select of [$("#uacMode"), $("#eqPreset")]) select.options[0].textContent = unknown;
  $("#uacMode").value = uacDraft ?? "";
  $("#uacMode").disabled = !active || uacMode === null;
  $("#applyUac").hidden = uacMode === null || uacDraft === uacMode;
  $("#applyUac").disabled = !active || $("#applyUac").hidden;
  $("#eqPreset").value = presetDraft ?? "";
  $("#eqPreset").disabled = !active || eqPreset === null;
  $("#applyPreset").hidden = eqPreset === null || presetDraft === eqPreset;
  $("#applyPreset").disabled = !active || $("#applyPreset").hidden;
  $("#activePreset").textContent = EQ_PRESET_NAMES[eqPreset] ?? "—";
  $("#activePreset").hidden = $("#applyPreset").hidden;
}

function resetHardware() {
  hardwareState = { ...EMPTY_HARDWARE_STATE };
  volumeDraft = uacDraft = presetDraft = armedVolume = null;
  synchronized = comparingOriginal = false;
  audition = undefined;
}

function setConnected(connected) {
  deviceConnectionActive = connected;
  if (!connected) resetHardware();
  renderHardwareState();
  updateChangeState();
}

const filterPaths = {
  PK: "M1 12H4C8 12 8 4 12 4S16 12 20 12H23",
  LSC: "M1 5H7C13 5 11 13 17 13H23",
  HSC: "M1 13H7C13 13 11 5 17 5H23",
};

function bandRow(band, index) {
  const filters = { PK: t("Peak","พีก"), LSC: t("Low shelf","เชลฟ์ต่ำ"), HSC: t("High shelf","เชลฟ์สูง") };
  const name = t(`Band ${index + 1}`, `ย่าน ${index + 1}`);
  function field(key, title, unit) {
    const limits = PEQ_LIMITS[key];
    const input = `<input data-key="${key}" aria-label="${name} ${title}" type="number" min="${limits.min}" max="${limits.max}" step="${limits.step}" value="${formatPeqNumber(band[key], limits)}" required>`;
    return unit ? `<div class="value-box">${input}<span>${unit}</span></div>` : input;
  }
  return `<tr data-index="${index}" style="--band:var(--band${index + 1});--point:var(--point${index + 1})">
    <th scope="row"><span class="band-id">${index + 1}</span></th>
    <td><div class="select-wrap filter">
      <svg aria-hidden="true" viewBox="0 0 24 18"><path d="${filterPaths[band.type]}"/></svg>
      <select data-key="type" aria-label="${name} ${t("filter type", "ชนิดฟิลเตอร์")}">
        ${Object.entries(filters).map(([value,label]) => `<option value="${value}" ${band.type === value ? "selected" : ""}>${label}</option>`).join("")}
      </select>
      <svg aria-hidden="true"><use href="./assets/icons.svg#chevron-down"/></svg>
    </div></td>
    <td>${field("freq", t("frequency", "ความถี่"), "Hz")}</td>
    <td><div class="gain">
      <input type="range" min="-12" max="12" step="0.1" value="${band.gain}" aria-label="${name} ${t("gain slider","เลื่อนปรับเกน")}">
      ${field("gain", t("gain", "เกน"), "dB")}
    </div></td>
    <td><span class="q-label">Q</span>${field("q", "Q")}</td>
  </tr>`;
}

function syncSliders() {
  $("#masterGainRange").value = state.masterGain;
  paintRange($("#masterGainRange"));
  $("#bands").querySelectorAll("tr").forEach((row,index) => {
    const slider = row.querySelector("input[type=range]");
    slider.value = state.bands[index].gain;
    paintRange(slider);
    row.querySelector(".filter path").setAttribute("d", filterPaths[state.bands[index].type]);
  });
}

function updateDraft() {
  feedback = undefined;
  syncSliders();
  drawResponse();
  updateChangeState();
}

function renderState() {
  $("#masterGain").value = formatPeqNumber(state.masterGain, PEQ_LIMITS.masterGain);
  markInputValidity($("#masterGain"), true);
  $("#bands").innerHTML = state.bands.map(bandRow).join("");
  updateDraft();
}

function checkpoint(previous) {
  if (canonical(previous) !== canonical(state)) {
    history.push(previous);
    if (history.length > 50) history.shift();
    future = [];
  }
  activeInputKey = undefined;
  updateHistoryControls();
}

function beginInputHistory(key) {
  if (activeInputKey === key) return;
  history.push(clone(state));
  if (history.length > 50) history.shift();
  future = [];
  activeInputKey = key;
  updateHistoryControls();
}

function makeSvg(name, attributes = {}) {
  const node = document.createElementNS(NS, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node;
}

// Compute the SVG in CSS pixels so handles and pointer coordinates share one scale.
const plot = $("#responsePlot");
let frame;
const xForFrequency = hz => frame.left + Math.log10(hz / 20) * frame.width / 3;
const frequencyForX = x => 20 * 10 ** (3 * clamp((x - frame.left) / frame.width, 0, 1));
const yForGain = db => frame.top + (1 - clamp(db / frame.limit, -1, 1)) * frame.height / 2;

function renderPlotGrid() {
  const {left, top, width, height, limit} = frame;
  const grid = $("#plotGrid");
  grid.replaceChildren();
  const major = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
  const sparse = width < 430;
  for (const base of [10, 100, 1000, 10000]) {
    for (let n = 1; n <= 9; n++) {
      const hz = base * n;
      if (hz < 20 || hz > 20000) continue;
      const x = xForFrequency(hz);
      const labeled = major.includes(hz) && (!sparse || [20,100,500,2000,10000,20000].includes(hz));
      grid.append(makeSvg("line", {x1:x, y1:top, x2:x, y2:top + height, class:labeled ? "grid-line" : "grid-line minor"}));
      if (!labeled) continue;
      const label = makeSvg("text", {x, y:top + height + 23, class:"axis-label", "text-anchor":"middle"});
      label.textContent = hz === 20 ? "20 Hz" : hz >= 1000 ? `${hz / 1000}k` : String(hz);
      grid.append(label);
    }
  }
  for (let n = -4; n <= 4; n++) {
    const db = limit * n / 4;
    const y = yForGain(db);
    const lineClass = n === 0 ? "zero-line" : n % 2 ? "grid-line minor" : "grid-line";
    grid.append(makeSvg("line", {x1:left, y1:y, x2:left + width, y2:y, class:lineClass}));
    if (n % 2) continue;
    const label = makeSvg("text", {x:left - (db === 0 ? 8 : 12), y:y + 4, class:"axis-label", "text-anchor":"end"});
    label.textContent = db === 0 ? "0 dB" : (db > 0 ? "+" : "−") + Math.abs(db);
    grid.append(label);
  }
  $("#spectrum").setAttribute("gradientUnits", "userSpaceOnUse");
  $("#spectrum").setAttribute("x1", left);
  $("#spectrum").setAttribute("x2", left + width);
}

function initHandles() {
  for (let index = 0; index < BAND_COUNT; index++) {
    const group = makeSvg("g", {style:`--band:var(--band${index + 1});--point:var(--point${index + 1})`});
    const circle = makeSvg("circle", {
      class:"band-handle", tabindex:0, role:"slider", "data-index":index,
      "aria-valuemin":-12, "aria-valuemax":12, "aria-orientation":"vertical",
      "aria-keyshortcuts":"ArrowUp ArrowDown ArrowLeft ArrowRight",
    });
    const label = makeSvg("text", {y:4.2, class:"handle-label"});
    label.textContent = index + 1;
    group.append(makeSvg("line", {class:"handle-stem"}), circle, label);
    $("#plotHandles").append(group);
  }
}

function drawResponse() {
  const width = plot.clientWidth, height = plot.clientHeight;
  if (!width || !height) return;
  const points = Array.from({length:441}, (_,i) => {
    const hz = 20 * 10 ** (3 * i / 440);
    return [hz, responseAt(state, hz)];
  });
  const max = Math.max(...points.map(([,gain]) => Math.abs(gain)));
  const limit = dragStart ? frame.limit : Math.max(12, Math.ceil((max - 1e-6) / 6) * 6);
  const left = width < 450 ? 36 : 42;
  if (!frame || width !== frame.total || height !== frame.fullHeight || limit !== frame.limit) {
    frame = {total:width, fullHeight:height, width:width - left - 19, height:height - 48, left, top:16, limit};
    renderPlotGrid();
  }
  const d = points.map(([hz, db],i) => `${i ? "L" : "M"}${xForFrequency(hz).toFixed(2)},${yForGain(db).toFixed(2)}`).join(" ");
  $("#responsePath").setAttribute("d", d);
  $("#responseFill").setAttribute("d", `${d} V${frame.top + frame.height} H${frame.left} Z`);
  state.bands.forEach((band, index) => {
    const x = xForFrequency(band.freq);
    const y = yForGain(responseAt(state, band.freq));
    const [stem, handle, label] = $("#plotHandles").children[index].children;
    const name = t(`Band ${index+1}`, `ย่าน ${index+1}`);
    handle.setAttribute("aria-label", name);
    handle.setAttribute("aria-valuenow", band.gain);
    handle.setAttribute("aria-valuetext", `${band.freq} Hz, ${band.gain.toFixed(1)} dB`);
    handle.setAttribute("cx", x);
    handle.setAttribute("cy", y);
    handle.setAttribute("r", width < 440 ? 12 : 14);
    label.setAttribute("transform", `translate(${x} ${y})`);
    stem.setAttribute("x1", x);
    stem.setAttribute("x2", x);
    stem.setAttribute("y1", y);
    stem.setAttribute("y2", yForGain(0));
  });
}

function highlight(index, showValue = false) {
  $("#plotHandles").querySelectorAll("circle").forEach((node,i) => {
    node.classList.toggle("active", index === i);
    $("#bands").rows[i]?.classList.toggle("active", index === i);
  });
  const probe = $("#probe");
  probe.hidden = !showValue;
  if (!showValue) return;
  const band = state.bands[index];
  const y = yForGain(responseAt(state, band.freq));
  probe.textContent = `${band.freq} Hz   ${band.gain > 0 ? "+" : ""}${band.gain.toFixed(1)} dB`;
  const offset = probe.offsetWidth / 2;
  probe.style.left = clamp(xForFrequency(band.freq), offset, frame.total - offset) + "px";
  probe.style.top = (y < 45 ? y + 54 : y - 20) + "px";
}

function updateBandInputs(index) {
  const row = $(`#bands tr[data-index="${index}"]`);
  if (!row) return;
  const frequency = row.querySelector('[data-key="freq"]');
  const gain = row.querySelector('[data-key="gain"]');
  frequency.value = formatPeqNumber(state.bands[index].freq, PEQ_LIMITS.freq);
  gain.value = formatPeqNumber(state.bands[index].gain, PEQ_LIMITS.gain);
  markInputValidity(frequency, true);
  markInputValidity(gain, true);
}

function onInputReport(event) {
  const bytes = new Uint8Array(event.data.buffer, event.data.byteOffset, event.data.byteLength);
  const includesReportId = bytes[0] === REPORT_ID && (bytes[1] === 0xbb || bytes[1] === 0xaa);
  const command = bytes[includesReportId ? 5 : 4];
  const message = parseInputReport(bytes);
  if (!message || !isDeviceConnected()) return;
  if (pendingResponse?.command === command && pendingResponse.index === message.index) pendingResponse.resolve(true);

  if (message.type === "masterGain" || message.type === "band") {
    // A partial read or an echo of a live write must never replace an edit.
    if (!pendingPeq) return;
    if (message.type === "masterGain") pendingPeq.masterGain = message.value;
    else if (message.index < BAND_COUNT) pendingPeq.bands[message.index] = message.value;
    return;
  }
  if (message.type === "deviceVolume") {
    volumeDraft = hardwareState.deviceVolume = message.value;
    armedVolume = null;
  } else if (message.type === "eqPreset") {
    presetDraft = hardwareState.eqPreset = message.code;
    if (message.code !== 3) {
      comparingOriginal = false;
      audition = undefined;
      if (!busy) {
        feedback = undefined;
        updateChangeState();
      }
    }
  } else if (message.type === "uacMode") {
    uacDraft = hardwareState.uacMode = message.code;
  } else {
    hardwareState[message.type] = message.value;
  }
  renderHardwareState();
}

async function connect() {
  setStatus();
  const authorized = await navigator.hid.getDevices();
  const isJa11 = (item) => JA11_FILTERS.some(
    (filter) => item.vendorId === filter.vendorId && item.productId === filter.productId,
  );
  let selected = authorized.find(isJa11);
  if (!selected) [selected] = await navigator.hid.requestDevice({ filters: JA11_FILTERS });
  if (!selected) return;

  if (device?.opened) {
    device.removeEventListener("inputreport", onInputReport);
    setConnected(false);
    await device.close();
  }
  device = selected;
  await device.open();
  device.addEventListener("inputreport", onInputReport);
  expectedRestart = null;
  setConnected(true);
  await readDevice();
}

async function sendAndWait(packet, timeoutMs = 650) {
  requireDeviceConnection();
  const started = performance.now();
  const token = { command: packet[4], index: packet[5] === 1 ? packet[6] : undefined };
  const response = new Promise((resolve) => { token.resolve = resolve; });
  pendingResponse = token;
  await device.sendReport(REPORT_ID, packet);
  const matched = await Promise.race([response, sleep(timeoutMs).then(() => false)]);
  if (pendingResponse === token) pendingResponse = undefined;
  const remainingInterval = DEVICE_COMMAND_INTERVAL - (performance.now() - started);
  if (remainingInterval > 0) await sleep(remainingInterval);
  requireDeviceConnection();
  return matched;
}

async function readDevice() {
  requireDeviceConnection();
  const keepDraft = isDirty();
  resetHardware();
  renderHardwareState();
  setStatus(t("Reading device settings…", "กำลังอ่านค่าจากอุปกรณ์…"));
  pendingPeq = {bands:[]};
  const reads = [
    [requestUacModePacket(), "USB"],
    [requestInlineControlPacket(), t("mic", "ไมค์")],
    [requestDeviceVolumePacket(), t("volume", "ระดับเสียง")],
    [requestEqPresetPacket(), t("EQ program", "โปรแกรม EQ")],
    [requestSampleRatePacket(), t("sample rate", "อัตราสุ่มสัญญาณ")],
    [requestFirmwareVersionPacket(), t("firmware", "เฟิร์มแวร์")],
    [requestMasterGainPacket(), t("preamp", "ปรีแอมป์")],
    ...Array.from({length:BAND_COUNT}, (_,i) => [requestBandPacket(i), t("band ","ย่าน ") + (i + 1)]),
  ];
  const missing = [];
  for (const [packet, label] of reads) {
    if (!await sendAndWait(packet)) missing.push(label);
  }
  if (pendingPeq.masterGain !== undefined && pendingPeq.bands.filter(Boolean).length === BAND_COUNT) {
    originalState = validatePeqSnapshot(pendingPeq);
    synchronized = hasDeviceValues = true;
    if (!keepDraft) {
      state = clone(originalState);
      history = [];
      future = [];
    }
    activeInputKey = undefined;
    renderState();
  }
  if (missing.length) {
    setStatus(t("Read again. Missing ", "อ่านอีกครั้ง ขาดข้อมูล ") + missing.join(", "), "warning");
  } else if (isDirty()) {
    setStatus(t("Draft kept. Restore JA11 loads the device values.", "เก็บฉบับร่างไว้แล้ว กดคืนค่า JA11 เพื่อใช้ค่าจากเครื่อง"), "ok");
  } else {
    setStatus(t("Device settings loaded.", "อ่านค่าอุปกรณ์แล้ว"), "ok");
  }
}

async function writeAndVerify({writePacket, readPacket, expected, current, label}) {
  requireDeviceConnection();
  await device.sendReport(REPORT_ID, writePacket);
  await sleep(DEVICE_COMMAND_INTERVAL);
  if (!await sendAndWait(readPacket) || current() !== expected) {
    throw new Error(t(`Could not verify ${label}. Read the device again.`, `ยืนยันค่า${label}ไม่ได้ กรุณาอ่านอุปกรณ์อีกครั้ง`));
  }
}

function updateVolumeDraft(event) {
  const input = event.currentTarget;
  volumeDraft = input.value !== "" && input.validity.valid ? input.valueAsNumber : null;
  armedVolume = null;
  setStatus();
  renderHardwareState();
}

async function applyDeviceVolume() {
  const currentVolume = hardwareState.deviceVolume;
  const target = volumeDraft;
  if (!Number.isInteger(currentVolume) || !Number.isInteger(target) || target === currentVolume) return;

  if (target > currentVolume + 10 && armedVolume !== target) {
    armedVolume = target;
    setStatus(t(`Large increase from ${currentVolume} to ${target}. Confirm to continue.`,
      `เพิ่มระดับเสียงจาก ${currentVolume} เป็น ${target} กดยืนยันเพื่อดำเนินการต่อ`), "warning");
    return;
  }

  setStatus(t("Setting volume…", "กำลังปรับระดับเสียง…"));
  await writeAndVerify({
    writePacket: setDeviceVolumePacket(target),
    readPacket: requestDeviceVolumePacket(),
    expected: target,
    current: () => hardwareState.deviceVolume,
    label: t("device volume", "ระดับเสียง"),
  });
  armedVolume = null;
  setStatus(t("Output volume set to ", "ปรับระดับเสียงแล้ว ") + target + " / 60", "ok");
}

async function applyEqPreset() {
  const target = presetDraft;
  if (!Number.isInteger(target) || target === hardwareState.eqPreset) return;
  setStatus(t("Switching EQ program…", "กำลังเปลี่ยนโปรแกรม EQ…"));
  await writeAndVerify({
    writePacket: setEqPresetPacket(target),
    readPacket: requestEqPresetPacket(),
    expected: target,
    current: () => hardwareState.eqPreset,
    label: t("EQ program", "โปรแกรม EQ"),
  });
  setStatus(t("Active EQ program is ", "กำลังใช้โปรแกรม EQ ") + EQ_PRESET_NAMES[target], "ok");
}

async function restartWith(packet) {
  requireDeviceConnection();
  expectedRestart = true;
  renderHardwareState();
  setStatus(t("Reconnect after your JA11 restarts.", "เชื่อมต่อใหม่หลัง JA11 รีสตาร์ต"), "warning");
  try {
    await device.sendReport(REPORT_ID, packet);
  } catch (error) {
    expectedRestart = null;
    throw error;
  }
}

async function sendSnapshot(snapshot, persist = false) {
  requireDeviceConnection();
  const valid = validatePeqSnapshot(snapshot);
  await device.sendReport(REPORT_ID, setEqPresetPacket(3));
  await sleep(DEVICE_COMMAND_INTERVAL);
  requireDeviceConnection();
  hardwareState.eqPreset = 3;
  presetDraft = 3;
  renderHardwareState();
  for (let index = 0; index < BAND_COUNT; index += 1) {
    requireDeviceConnection();
    await device.sendReport(REPORT_ID, setBandPacket(index, valid.bands[index]));
    await sleep(DEVICE_COMMAND_INTERVAL);
  }
  requireDeviceConnection();
  await device.sendReport(REPORT_ID, setMasterGainPacket(valid.masterGain));
  if (persist) {
    await sleep(DEVICE_COMMAND_INTERVAL);
    requireDeviceConnection();
    await device.sendReport(REPORT_ID, savePacket());
  }
}

async function playDraft(compare = false) {
  const useOriginal = compare && !comparingOriginal;
  const next = useOriginal ? originalState : state;
  setStatus(t("Activating User 1…", "กำลังเปิดใช้งาน User 1…"));
  await sendSnapshot(next);
  comparingOriginal = useOriginal;
  audition = clone(next);
  setStatus();
}

async function saveToDevice() {
  setStatus(t("Saving User 1 to your JA11…", "กำลังบันทึก User 1 ลง JA11…"));
  await sendSnapshot(state, true);
  originalState = clone(state);
  history = [];
  future = [];
  activeInputKey = audition = undefined;
  comparingOriginal = false;
  renderState();
  setStatus(t("Saved to JA11. The device may restart.", "บันทึกลง JA11 แล้ว อุปกรณ์อาจรีสตาร์ต"), "ok");
}

function loadCurve(curve) {
  const previous = state;
  state = clone(curve);
  checkpoint(previous);
  renderState();
}

function undo() {
  if (!history.length) return;
  future.push(state);
  state = history.pop();
  activeInputKey = undefined;
  renderState();
}

function redo() {
  if (!future.length) return;
  history.push(state);
  state = future.pop();
  activeInputKey = undefined;
  renderState();
}

function downloadConfig() {
  const snapshot = validatePeqSnapshot(state);
  const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `ja11-eq-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  URL.revokeObjectURL(link.href);
}

async function importConfig(event) {
  const file = event.target.files[0];
  if (!file) return;
  try {
    const snapshot = validatePeqSnapshot(JSON.parse(await file.text()));
    loadCurve(snapshot);
    setStatus(t("Imported as a local draft.", "นำเข้าเป็นฉบับร่างแล้ว"), "ok");
  } catch (error) {
    setStatus(t("Check your JSON file. " + error.message, "นำเข้าไม่ได้ ตรวจสอบไฟล์ JSON และค่า EQ ทั้ง 5 ย่าน"), "error");
  } finally {
    event.target.value = "";
  }
}

// Serialize HID operations. Keep both the visible draft and the pending packet sequence stable.
function guard(action) {
  return async (...args) => {
    if (busy) return;
    busy = true;
    $(".workspace").inert = true;
    $("#language").disabled = true;
    updateChangeState();
    try {
      await action(...args);
    } catch (error) {
      if (error.name !== "NotFoundError" && (deviceConnectionActive || !feedback)) {
        setStatus(t(error.message, "ดำเนินการไม่สำเร็จ ตรวจสอบ JA11 แล้วลองอีกครั้ง"), "error");
      }
    } finally {
      busy = false;
      pendingResponse = pendingPeq = undefined;
      $(".workspace").inert = false;
      $("#language").disabled = false;
      renderHardwareState();
      updateChangeState();
    }
  };
}

function handleEdit(event) {
  const input = event.target;
  const row = input.closest("tr");
  const index = Number(row?.dataset.index);
  const target = row ? state.bands[index] : state;
  const key = row ? input.dataset.key || "gain" : "masterGain";
  const historyKey = row ? `band:${index}:${key}` : "preamp";
  const valid = key === "type" || hasValidPeqNumber(input);
  markInputValidity(input, valid);
  if (valid) {
    const value = key === "type" ? input.value : quantizePeqNumber(input.valueAsNumber, PEQ_LIMITS[key]);
    if (target[key] !== value) {
      beginInputHistory(historyKey);
      target[key] = value;
    }
    if (input.type === "range") {
      const number = row ? row.querySelector("[data-key=gain]") : $("#masterGain");
      number.value = formatPeqNumber(value, PEQ_LIMITS[key]);
      markInputValidity(number, true);
    }
    updateDraft();
  } else {
    updateChangeState();
  }
}

function commitEdit(event) {
  const input = event.target;
  if (input.type === "number") {
    const row = input.closest("tr");
    const key = input.dataset.key || "masterGain";
    const target = row ? state.bands[Number(row.dataset.index)] : state;
    const result = normalizePeqInput(input, target[key], PEQ_LIMITS[key]);
    if (result.value !== target[key]) handleEdit(event);
    updateChangeState();
    if (result.restored || result.adjusted) {
      const message = result.restored ? t("Restored to ", "คืนค่าเป็น ") : t("Limited to ", "ปรับให้อยู่ในช่วงที่รองรับเป็น ");
      setStatus(message + formatPeqNumber(result.value, PEQ_LIMITS[key]), "warning");
    }
  }
  activeInputKey = undefined;
}

for (const node of [$("#bands"), $("#masterGain"), $("#masterGainRange")]) {
  node.addEventListener("input", handleEdit);
  node.addEventListener("change", commitEdit);
  node.addEventListener("focusout", commitEdit);
}

$("#bands").addEventListener("focusin", e => highlight(Number(e.target.closest("tr")?.dataset.index)));
$("#bands").addEventListener("focusout", () => highlight());
plot.addEventListener("pointerover", e => {
  if (!dragStart && e.target.matches(".band-handle")) highlight(Number(e.target.dataset.index), true);
});
plot.addEventListener("pointerout", e => {
  if (!dragStart && e.target.matches(".band-handle")) highlight();
});
plot.addEventListener("focusin", e => highlight(Number(e.target.dataset.index), true));
plot.addEventListener("focusout", () => highlight());

// SVG shapes do not consistently honor touch-action in mobile browsers.
// Only claim touches that start on a point, leaving the rest of the plot scrollable.
plot.addEventListener("touchstart", event => {
  if (event.cancelable && event.target.matches(".band-handle")) event.preventDefault();
}, {passive:false});
plot.addEventListener("pointerdown", (event) => {
  if (!event.target.matches(".band-handle") || event.button !== 0 || dragStart) return;
  dragIndex = Number(event.target.dataset.index);
  dragStart = {state:clone(state), x:event.clientX, y:event.clientY, id:event.pointerId};
  plot.setPointerCapture(event.pointerId);
  highlight(dragIndex, true);
});
plot.addEventListener("pointermove", (event) => {
  if (dragStart?.id !== event.pointerId) return;
  const start = dragStart.state.bands[dragIndex];
  const band = state.bands[dragIndex];
  band.freq = Math.round(frequencyForX(xForFrequency(start.freq) + event.clientX - dragStart.x));
  const delta = (dragStart.y - event.clientY) * frame.limit * 2 / frame.height;
  // A shelf reaches half its specified gain at the cutoff.
  band.gain = quantizePeqNumber(start.gain + delta * (band.type === "PK" ? 1 : 2), PEQ_LIMITS.gain);
  updateBandInputs(dragIndex);
  updateDraft();
  highlight(dragIndex, true);
});
function finishDrag(event) {
  if (event.pointerId !== dragStart?.id) return;
  checkpoint(dragStart.state);
  dragStart = dragIndex = undefined;
  highlight();
  drawResponse();
}
for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) plot.addEventListener(type, finishDrag);

plot.addEventListener("keydown", (event) => {
  if (!event.target.matches(".band-handle") || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  const previous = clone(state);
  const index = Number(event.target.dataset.index);
  const band = state.bands[index];
  const gainStep = event.shiftKey ? 1 : 0.1;
  const frequencyRatio = event.shiftKey ? 1.25 : 1.05;
  if (event.key === "ArrowLeft") band.freq = Math.round(clamp(band.freq / frequencyRatio, 20, 20000));
  if (event.key === "ArrowRight") band.freq = Math.round(clamp(band.freq * frequencyRatio, 20, 20000));
  if (event.key === "ArrowUp") band.gain = quantizePeqNumber(band.gain + gainStep, PEQ_LIMITS.gain);
  if (event.key === "ArrowDown") band.gain = quantizePeqNumber(band.gain - gainStep, PEQ_LIMITS.gain);
  if (event.key === "Home") band.gain = -12;
  if (event.key === "End") band.gain = 12;
  checkpoint(previous);
  updateBandInputs(index);
  updateDraft();
  highlight(index, true);
});

$("#themeToggle").addEventListener("click", () => {
  const root = document.documentElement;
  root.dataset.theme = root.dataset.theme === "dark" ? "light" : "dark";
  remember("ja11-theme", root.dataset.theme);
  updateThemeControl();
});
$("#language").addEventListener("click", () => {
  document.documentElement.lang = t("th", "en");
  remember("ja11-language", document.documentElement.lang);
  translate();
  updateThemeControl();
  renderState();
  renderHardwareState();
});
$("#help").addEventListener("click", () => $("#guide").showModal());
$("#closeGuide").addEventListener("click", () => $("#guide").close());
$("#connect").addEventListener("click", guard(connect));
$("#read").addEventListener("click", guard(readDevice));
$("#deviceVolume").addEventListener("input", updateVolumeDraft);
$("#deviceVolumeNumber").addEventListener("input", updateVolumeDraft);
$("#deviceVolumeNumber").addEventListener("blur", () => {
  volumeDraft ??= hardwareState.deviceVolume;
  renderHardwareState();
});
$("#applyVolume").addEventListener("click", guard(applyDeviceVolume));
$("#inlineControl").addEventListener("change", guard(event => restartWith(setInlineControlPacket(event.target.checked))));
$("#uacMode").addEventListener("change", (event) => {
  uacDraft = Number(event.currentTarget.value);
  renderHardwareState();
});
$("#applyUac").addEventListener("click", guard(() => restartWith(setUacModePacket(uacDraft))));
$("#eqPreset").addEventListener("change", (event) => {
  presetDraft = Number(event.currentTarget.value);
  renderHardwareState();
});
$("#applyPreset").addEventListener("click", guard(applyEqPreset));
$("#compare").addEventListener("click", guard(() => playDraft(true)));
$("#preview").addEventListener("click", guard(() => playDraft()));
$("#save").addEventListener("click", guard(saveToDevice));
$("#curve").addEventListener("change", (event) => {
  const key = event.target.value;
  loadCurve(key === "device" ? originalState : curves[key]);
});
$("#flat").addEventListener("click", () => loadCurve(curves.flat));
$("#revert").addEventListener("click", () => loadCurve(originalState));
$("#undo").addEventListener("click", undo);
$("#redo").addEventListener("click", redo);
document.addEventListener("keydown", event => {
  if (busy || dragStart || $("#guide").open || event.target.matches("input[type=number]")) return;
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
    event.preventDefault();
    if (event.shiftKey) redo();
    else undo();
  }
});
$("#export").addEventListener("click", downloadConfig);
$("#import").addEventListener("click", () => $("#importFile").click());
$("#importFile").addEventListener("change", guard(importConfig));

navigator.hid?.addEventListener("disconnect", (event) => {
  if (event.device !== device) return;
  device.removeEventListener("inputreport", onInputReport);
  pendingResponse?.resolve(false);
  setConnected(false);
  setStatus(expectedRestart
    ? t("JA11 restarted. Connect again to read its settings.", "JA11 รีสตาร์ตแล้ว เชื่อมต่ออีกครั้งเพื่ออ่านค่า")
    : t("JA11 disconnected. Your draft is still here.", "JA11 หยุดเชื่อมต่อแล้ว ยังเก็บฉบับร่างไว้"), "warning");
  expectedRestart = null;
});

translate();
updateThemeControl();
initHandles();
renderState();
setConnected(false);
new ResizeObserver(drawResponse).observe(plot);
