const languages = [
  { id: "ar", speech: "ar-SA", label: "Arabic" },
  { id: "en", speech: "en-US", label: "English" },
  { id: "hi", speech: "hi-IN", label: "Hindi" },
  { id: "ur", speech: "ur-PK", label: "Urdu" },
  { id: "es", speech: "es-ES", label: "Spanish" },
  { id: "fr", speech: "fr-FR", label: "French" },
  { id: "de", speech: "de-DE", label: "German" },
  { id: "zh", speech: "zh-CN", label: "Chinese" },
  { id: "ja", speech: "ja-JP", label: "Japanese" },
  { id: "pt", speech: "pt-BR", label: "Portuguese" },
  { id: "ru", speech: "ru-RU", label: "Russian" },
  { id: "tr", speech: "tr-TR", label: "Turkish" },
  { id: "bn", speech: "bn-IN", label: "Bengali" },
  { id: "ta", speech: "ta-IN", label: "Tamil" },
  { id: "id", speech: "id-ID", label: "Indonesian" },
];

const sourceLang = document.getElementById("sourceLang");
const targetLang = document.getElementById("targetLang");
const recordBtn = document.getElementById("recordBtn");
const translateBtn = document.getElementById("translateBtn");
const statusEl = document.getElementById("status");
const timerEl = document.getElementById("timer");
const transcriptEl = document.getElementById("transcript");
const translationEl = document.getElementById("translation");
const playerEl = document.getElementById("player");
const newBtn = document.getElementById("newBtn");
const clearBtn = document.getElementById("clearBtn");
const historyBtn = document.getElementById("historyBtn");
const closeHistoryBtn = document.getElementById("closeHistoryBtn");
const historyPanel = document.getElementById("historyPanel");
const historyList = document.getElementById("historyList");
const recordBar = document.querySelector(".record-bar");
const HISTORY_KEY = "meeting-voice-history";

const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
const isIOS =
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

let recognition = null;
let mediaRecorder = null;
let mediaStream = null;
let audioChunks = [];
let recording = false;
let committedTranscript = "";
let sessionFinal = "";
let sessionInterim = "";
let startedAt = 0;
let timerId = null;
let recordedUrl = null;
let liveTranslateTimer = null;
let translateSeq = 0;
let restartTimer = null;
let sessionStartedAt = 0;
let quickEndCount = 0;
let wakeLock = null;
let hearingSpeech = false;

function fillLanguageSelects() {
  for (const language of languages) {
    sourceLang.append(new Option(language.label, language.id));
    targetLang.append(new Option(language.label, language.id));
  }
  sourceLang.value = "ar";
  targetLang.value = "en";
}

function selectedLanguage(select) {
  return languages.find((language) => language.id === select.value) || languages[0];
}

function setStatus(message) {
  statusEl.textContent = message;
}

function listeningStatus() {
  const language = selectedLanguage(sourceLang).label;
  if (hearingSpeech) {
    return `Hearing ${language} speech... Keep talking.`;
  }
  return `Listening in ${language}... Speak clearly, then pause briefly.`;
}

function formatTime(ms) {
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = String(Math.floor(totalSeconds / 60)).padStart(2, "0");
  const seconds = String(totalSeconds % 60).padStart(2, "0");
  return `${minutes}:${seconds}`;
}

function startTimer() {
  startedAt = Date.now();
  timerEl.textContent = "00:00";
  timerId = setInterval(() => {
    timerEl.textContent = formatTime(Date.now() - startedAt);
  }, 250);
}

function stopTimer() {
  clearInterval(timerId);
  timerId = null;
}

function setTranslation(text, empty = false) {
  translationEl.textContent = text;
  translationEl.classList.toggle("empty", empty);
}

function joinSpeech(...parts) {
  return parts
    .map((part) => String(part || "").trim())
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function currentTranscript() {
  return joinSpeech(committedTranscript, sessionFinal, sessionInterim);
}

function renderTranscript() {
  transcriptEl.value = currentTranscript();
  transcriptEl.scrollTop = transcriptEl.scrollHeight;
}

function commitSessionText() {
  committedTranscript = joinSpeech(committedTranscript, sessionFinal, sessionInterim);
  sessionFinal = "";
  sessionInterim = "";
  renderTranscript();
}

function chunkText(text, maxLength = 450) {
  const clean = text.trim();
  if (clean.length <= maxLength) {
    return [clean];
  }

  const chunks = [];
  let remaining = clean;
  while (remaining.length > maxLength) {
    let cut = remaining.lastIndexOf(" ", maxLength);
    if (cut < maxLength * 0.5) {
      cut = maxLength;
    }
    chunks.push(remaining.slice(0, cut).trim());
    remaining = remaining.slice(cut).trim();
  }
  if (remaining) {
    chunks.push(remaining);
  }
  return chunks;
}

async function translateWithLocalApi(text, from, to) {
  const response = await fetch("/api/translate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, from, to }),
  });
  if (!response.ok) {
    throw new Error("Local translation API unavailable");
  }
  const data = await response.json();
  if (!data.translatedText) {
    throw new Error(data.error || "Translation failed");
  }
  return data.translatedText;
}

async function translateWithPublicApi(text, from, to) {
  if (from === to) {
    return text;
  }

  const translatedChunks = [];
  for (const chunk of chunkText(text)) {
    const url = new URL("https://api.mymemory.translated.net/get");
    url.searchParams.set("q", chunk);
    url.searchParams.set("langpair", `${from}|${to}`);
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error("Translation service failed");
    }
    const data = await response.json();
    const translated = data?.responseData?.translatedText;
    if (!translated) {
      throw new Error(data?.responseDetails || "Translation failed");
    }
    translatedChunks.push(translated);
  }
  return translatedChunks.join(" ");
}

async function translateText(text, from, to) {
  try {
    return await translateWithLocalApi(text, from, to);
  } catch {
    return translateWithPublicApi(text, from, to);
  }
}

function scheduleLiveTranslation() {
  clearTimeout(liveTranslateTimer);
  liveTranslateTimer = setTimeout(() => {
    liveTranslateCurrentText();
  }, 400);
}

async function liveTranslateCurrentText() {
  const text = transcriptEl.value.trim();
  if (!text) {
    return;
  }

  const seq = ++translateSeq;
  try {
    const translatedText = await translateText(text, sourceLang.value, targetLang.value);
    if (seq !== translateSeq) {
      return;
    }
    setTranslation(translatedText);
    if (recording) {
      setStatus(listeningStatus());
    }
  } catch {
    if (seq !== translateSeq) {
      return;
    }
    if (recording) {
      setStatus("Listening... live translation will retry.");
    }
  }
}

async function translateCurrentText() {
  const text = transcriptEl.value.trim();
  if (!text) {
    setTranslation("Speak or type something first.", true);
    return;
  }

  clearTimeout(liveTranslateTimer);
  const seq = ++translateSeq;
  translateBtn.disabled = true;
  setStatus("Translating...");
  try {
    const translatedText = await translateText(text, sourceLang.value, targetLang.value);
    if (seq !== translateSeq) {
      return;
    }
    setTranslation(translatedText);
    setStatus("Translation ready.");
  } catch (error) {
    if (seq !== translateSeq) {
      return;
    }
    setTranslation(error.message, true);
    setStatus("Translation failed. You can try again.");
  } finally {
    translateBtn.disabled = false;
  }
}

async function keepScreenAwake() {
  if (!navigator.wakeLock?.request) {
    return;
  }
  try {
    wakeLock = await navigator.wakeLock.request("screen");
  } catch {
    wakeLock = null;
  }
}

async function releaseScreenAwake() {
  if (!wakeLock) {
    return;
  }
  try {
    await wakeLock.release();
  } catch {
    // Ignore release errors after the page already hid the lock.
  }
  wakeLock = null;
}

function setListeningUi(active) {
  recordBar.classList.toggle("listening", active);
  recordBtn.classList.toggle("recording", active);
  recordBtn.textContent = active ? "Stop recording" : "Start recording";
}

function ensureRecognition() {
  if (!SpeechRecognition) {
    return null;
  }
  if (recognition) {
    recognition.lang = selectedLanguage(sourceLang).speech;
    return recognition;
  }

  const instance = new SpeechRecognition();
  instance.continuous = true;
  instance.interimResults = true;
  instance.maxAlternatives = 1;
  instance.lang = selectedLanguage(sourceLang).speech;

  instance.onstart = () => {
    sessionStartedAt = Date.now();
    if (recording) {
      setStatus(listeningStatus());
    }
  };

  instance.onsoundstart = () => {
    if (recording) {
      setStatus(`Listening in ${selectedLanguage(sourceLang).label}... Sound detected.`);
    }
  };

  instance.onspeechstart = () => {
    hearingSpeech = true;
    if (recording) {
      setStatus(listeningStatus());
    }
  };

  instance.onspeechend = () => {
    hearingSpeech = false;
    if (recording) {
      setStatus(listeningStatus());
    }
  };

  instance.onresult = (event) => {
    let nextFinal = "";
    let nextInterim = "";
    for (let i = 0; i < event.results.length; i += 1) {
      const piece = event.results[i][0]?.transcript || "";
      if (event.results[i].isFinal) {
        nextFinal = joinSpeech(nextFinal, piece);
      } else {
        nextInterim = joinSpeech(nextInterim, piece);
      }
    }
    sessionFinal = nextFinal;
    sessionInterim = nextInterim;
    if (sessionFinal || sessionInterim) {
      quickEndCount = 0;
      hearingSpeech = Boolean(sessionInterim) || hearingSpeech;
    }
    renderTranscript();
    scheduleLiveTranslation();
    if (recording) {
      setStatus(listeningStatus());
    }
  };

  instance.onerror = (event) => {
    if (event.error === "no-speech" || event.error === "aborted") {
      return;
    }
    if (event.error === "not-allowed" || event.error === "service-not-allowed") {
      recording = false;
      setListeningUi(false);
      stopTimer();
      setStatus("Microphone permission denied. Allow the microphone, then tap Start recording again.");
      return;
    }
    if (event.error === "audio-capture") {
      setStatus("The microphone is busy. Close other apps using it, then try again.");
      return;
    }
    if (event.error === "network") {
      setStatus("Speech service needs a network connection. Listening will retry.");
      return;
    }
    setStatus(`Speech recognition error: ${event.error}`);
  };

  instance.onend = () => {
    hearingSpeech = false;
    if (!recording) {
      return;
    }

    commitSessionText();
    const livedMs = Date.now() - sessionStartedAt;
    if (livedMs < 800) {
      quickEndCount += 1;
    } else {
      quickEndCount = 0;
    }

    if (quickEndCount >= 5) {
      recording = false;
      setListeningUi(false);
      stopTimer();
      releaseScreenAwake();
      setStatus("Listening stopped. Tap Start recording and speak after the Listening message.");
      return;
    }

    const delay = Math.min(250 + quickEndCount * 150, 800);
    clearTimeout(restartTimer);
    restartTimer = setTimeout(() => {
      restartTimer = null;
      if (!recording) {
        return;
      }
      startRecognitionEngine();
    }, delay);
  };

  recognition = instance;
  return recognition;
}

function startRecognitionEngine() {
  const instance = ensureRecognition();
  if (!instance) {
    return false;
  }
  instance.lang = selectedLanguage(sourceLang).speech;
  try {
    instance.start();
    return true;
  } catch {
    return true;
  }
}

function stopRecognitionEngine() {
  clearTimeout(restartTimer);
  restartTimer = null;
  if (!recognition) {
    return;
  }
  try {
    recognition.stop();
  } catch {
    // Ignore stop errors after the session already ended.
  }
}

function markRecordingUi() {
  recording = true;
  setListeningUi(true);
  startTimer();
  keepScreenAwake();
}

function prepareListeningSession() {
  committedTranscript = transcriptEl.value.trim();
  sessionFinal = "";
  sessionInterim = "";
  hearingSpeech = false;
  quickEndCount = 0;
  if (!committedTranscript) {
    setTranslation("Live translation will appear here as you speak.", true);
  }
  playerEl.hidden = true;
}

function startIosListening() {
  if (!window.isSecureContext) {
    setStatus("Open this page with HTTPS on iPhone so Safari can use the microphone.");
    return;
  }
  if (!SpeechRecognition) {
    setStatus("This iPhone browser cannot convert speech to text. Open the link in Safari.");
    return;
  }

  prepareListeningSession();
  markRecordingUi();
  if (!startRecognitionEngine()) {
    recording = false;
    stopTimer();
    setListeningUi(false);
    releaseScreenAwake();
    setStatus("This iPhone browser cannot convert speech to text. Open the link in Safari.");
    return;
  }
  setStatus(`Listening in ${selectedLanguage(sourceLang).label}... Speak now. Keep Safari open.`);
}

async function startRecording() {
  prepareListeningSession();

  if (navigator.mediaDevices?.getUserMedia) {
    mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    });
    audioChunks = [];
    const mimeType = MediaRecorder.isTypeSupported("audio/mp4")
      ? "audio/mp4"
      : MediaRecorder.isTypeSupported("audio/webm")
        ? "audio/webm"
        : "";
    mediaRecorder = mimeType ? new MediaRecorder(mediaStream, { mimeType }) : new MediaRecorder(mediaStream);
    mediaRecorder.ondataavailable = (event) => {
      if (event.data.size > 0) {
        audioChunks.push(event.data);
      }
    };
    mediaRecorder.start(250);
  }

  markRecordingUi();
  if (startRecognitionEngine()) {
    setStatus(`Listening in ${selectedLanguage(sourceLang).label}... Live translation on.`);
  } else if (mediaStream) {
    setStatus("Recording audio. Live speech-to-text is not supported in this browser.");
  } else {
    recording = false;
    stopTimer();
    setListeningUi(false);
    releaseScreenAwake();
    setStatus("This browser cannot access the microphone.");
  }
}

function currentTranslationText() {
  return translationEl.classList.contains("empty") ? "" : translationEl.textContent.trim();
}

function hasSessionContent() {
  return Boolean(transcriptEl.value.trim() || currentTranslationText());
}

function loadHistory() {
  try {
    return JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
  } catch {
    return [];
  }
}

function saveHistory(items) {
  localStorage.setItem(HISTORY_KEY, JSON.stringify(items.slice(0, 50)));
}

function saveCurrentSession() {
  if (!hasSessionContent()) {
    return false;
  }

  const transcript = transcriptEl.value.trim();
  const translation = currentTranslationText();
  const items = loadHistory();
  const latest = items[0];
  if (
    latest &&
    latest.transcript === transcript &&
    latest.translation === translation &&
    latest.source === sourceLang.value &&
    latest.target === targetLang.value
  ) {
    return true;
  }

  items.unshift({
    id: String(Date.now()),
    createdAt: new Date().toISOString(),
    source: sourceLang.value,
    target: targetLang.value,
    transcript,
    translation,
  });
  saveHistory(items);
  return true;
}

function resetSession(statusMessage) {
  clearTimeout(liveTranslateTimer);
  translateSeq += 1;
  committedTranscript = "";
  sessionFinal = "";
  sessionInterim = "";
  transcriptEl.value = "";
  setTranslation("The translated text will appear here.", true);
  timerEl.textContent = "00:00";
  playerEl.pause();
  playerEl.removeAttribute("src");
  playerEl.hidden = true;
  if (recordedUrl) {
    URL.revokeObjectURL(recordedUrl);
    recordedUrl = null;
  }
  setStatus(statusMessage);
}

async function stopIfRecording() {
  if (recording) {
    await stopRecording();
  }
}

function renderHistory() {
  const items = loadHistory();
  historyList.innerHTML = "";

  if (!items.length) {
    const empty = document.createElement("p");
    empty.className = "history-empty";
    empty.textContent = "No saved sessions yet. Tap New after a recording to keep it here.";
    historyList.append(empty);
    return;
  }

  for (const item of items) {
    const row = document.createElement("article");
    row.className = "history-item";

    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "open-history";
    openBtn.innerHTML = `
      <div class="history-meta">${new Date(item.createdAt).toLocaleString()} · ${item.source.toUpperCase()} → ${item.target.toUpperCase()}</div>
      <p class="history-preview"></p>
    `;
    openBtn.querySelector(".history-preview").textContent = item.transcript || item.translation || "Empty session";
    openBtn.addEventListener("click", () => openHistoryItem(item.id));

    const actions = document.createElement("div");
    actions.className = "history-actions";
    const deleteBtn = document.createElement("button");
    deleteBtn.type = "button";
    deleteBtn.className = "ghost-btn";
    deleteBtn.textContent = "Delete";
    deleteBtn.addEventListener("click", () => {
      saveHistory(loadHistory().filter((entry) => entry.id !== item.id));
      renderHistory();
    });
    actions.append(deleteBtn);

    row.append(openBtn, actions);
    historyList.append(row);
  }
}

function openHistoryPanel() {
  renderHistory();
  historyPanel.hidden = false;
}

function closeHistoryPanel() {
  historyPanel.hidden = true;
}

async function openHistoryItem(id) {
  await stopIfRecording();
  const item = loadHistory().find((entry) => entry.id === id);
  if (!item) {
    return;
  }

  sourceLang.value = item.source;
  targetLang.value = item.target;
  committedTranscript = item.transcript || "";
  sessionFinal = "";
  sessionInterim = "";
  transcriptEl.value = committedTranscript;
  if (item.translation) {
    setTranslation(item.translation);
  } else {
    setTranslation("The translated text will appear here.", true);
  }
  closeHistoryPanel();
  setStatus("Opened a saved session from History.");
}

async function clearSession() {
  await stopIfRecording();
  resetSession("Cleared. Ready for a new recording.");
}

async function startNewSession() {
  await stopIfRecording();
  const saved = saveCurrentSession();
  resetSession(saved ? "Saved to History. Ready for a new recording." : "Ready for a new recording.");
  closeHistoryPanel();
}

async function stopRecording() {
  recording = false;
  hearingSpeech = false;
  stopTimer();
  setListeningUi(false);
  stopRecognitionEngine();
  commitSessionText();
  await releaseScreenAwake();

  if (!isIOS) {
    const recorderStopped = new Promise((resolve) => {
      if (!mediaRecorder || mediaRecorder.state === "inactive") {
        resolve();
        return;
      }
      mediaRecorder.onstop = resolve;
      mediaRecorder.stop();
    });

    await recorderStopped;

    if (mediaStream) {
      mediaStream.getTracks().forEach((track) => track.stop());
      mediaStream = null;
    }

    if (audioChunks.length) {
      if (recordedUrl) {
        URL.revokeObjectURL(recordedUrl);
      }
      const blob = new Blob(audioChunks, { type: mediaRecorder?.mimeType || "audio/webm" });
      recordedUrl = URL.createObjectURL(blob);
      playerEl.src = recordedUrl;
      playerEl.hidden = false;
    }
  }

  if (transcriptEl.value.trim()) {
    await translateCurrentText();
    saveCurrentSession();
  } else {
    setStatus("No speech was recognized. Speak closer to the phone, then tap Start recording again.");
  }
}

recordBtn.addEventListener("click", async () => {
  try {
    if (recording) {
      await stopRecording();
      return;
    }

    if (isIOS) {
      startIosListening();
      return;
    }

    await startRecording();
  } catch (error) {
    recording = false;
    stopTimer();
    setListeningUi(false);
    releaseScreenAwake();
    if (!transcriptEl.value.trim()) {
      setTranslation("The translated text will appear here.", true);
    }
    if (error?.name === "NotAllowedError" || /permission denied/i.test(error.message || "")) {
      setStatus("Microphone permission denied. Allow the microphone, then tap Start recording again.");
    } else if (error?.name === "NotFoundError") {
      setStatus("No microphone was found on this device.");
    } else {
      setStatus(error.message || "Could not start recording.");
    }
  }
});

translateBtn.addEventListener("click", () => {
  translateCurrentText();
});

transcriptEl.addEventListener("input", () => {
  committedTranscript = transcriptEl.value.trim();
  sessionFinal = "";
  sessionInterim = "";
  scheduleLiveTranslation();
});

sourceLang.addEventListener("change", () => {
  if (recognition) {
    recognition.lang = selectedLanguage(sourceLang).speech;
  }
  scheduleLiveTranslation();
});

targetLang.addEventListener("change", () => {
  scheduleLiveTranslation();
});

newBtn.addEventListener("click", () => {
  startNewSession();
});

clearBtn.addEventListener("click", () => {
  clearSession();
});

historyBtn.addEventListener("click", () => {
  openHistoryPanel();
});

closeHistoryBtn.addEventListener("click", () => {
  closeHistoryPanel();
});

document.addEventListener("visibilitychange", () => {
  if (!recording) {
    return;
  }
  if (document.hidden) {
    setStatus("Listening paused because Safari went to the background. Return to this page.");
    return;
  }
  keepScreenAwake();
  startRecognitionEngine();
  setStatus(listeningStatus());
});

fillLanguageSelects();
ensureRecognition();

if (!window.isSecureContext) {
  setStatus("Microphone needs HTTPS. Open the GitHub Pages link on your iPhone.");
} else if (isIOS) {
  setStatus("On iPhone, open this link in Safari, tap Start recording, and allow the microphone.");
} else if (!SpeechRecognition) {
  setStatus("Live speech-to-text needs Chrome, Edge, or Safari. Recording and translation still work.");
}
