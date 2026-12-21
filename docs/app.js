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
let finalTranscript = "";
let startedAt = 0;
let timerId = null;
let recordedUrl = null;
let liveTranslateTimer = null;
let translateSeq = 0;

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
      setStatus(`Listening in ${selectedLanguage(sourceLang).label}... Live translation on.`);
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

function setupRecognition() {
  if (!SpeechRecognition) {
    return null;
  }

  const instance = new SpeechRecognition();
  instance.continuous = !isIOS;
  instance.interimResults = true;
  instance.lang = selectedLanguage(sourceLang).speech;

  instance.onresult = (event) => {
    let interim = "";
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      const piece = event.results[i][0].transcript;
      if (event.results[i].isFinal) {
        finalTranscript = `${finalTranscript} ${piece}`.trim();
      } else {
        interim += piece;
      }
    }
    transcriptEl.value = `${finalTranscript} ${interim}`.trim();
    scheduleLiveTranslation();
  };

  instance.onerror = (event) => {
    if (event.error === "no-speech" || event.error === "aborted") {
      return;
    }
    if (event.error === "not-allowed") {
      setStatus("Microphone permission denied. Allow the microphone, then tap Start recording again.");
      return;
    }
    setStatus(`Speech recognition error: ${event.error}`);
  };

  instance.onend = () => {
    if (recording) {
      try {
        recognition = setupRecognition();
        recognition.lang = selectedLanguage(sourceLang).speech;
        recognition.start();
      } catch {
        // Safari can throw if start() is called too quickly.
      }
    }
  };

  return instance;
}

function markRecordingUi() {
  recording = true;
  recordBtn.textContent = "Stop recording";
  recordBtn.classList.add("recording");
  startTimer();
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

  finalTranscript = "";
  transcriptEl.value = "";
  setTranslation("Live translation will appear here as you speak.", true);
  playerEl.hidden = true;

  recognition = setupRecognition();
  recognition.lang = selectedLanguage(sourceLang).speech;
  recognition.start();
  markRecordingUi();
  setStatus(`Listening in ${selectedLanguage(sourceLang).label}... Speak now.`);
}

async function startRecording() {
  if (!navigator.mediaDevices?.getUserMedia) {
    setStatus("This browser cannot access the microphone.");
    return;
  }

  mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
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
  mediaRecorder.start();

  finalTranscript = "";
  transcriptEl.value = "";
  setTranslation("Live translation will appear here as you speak.", true);

  recognition = setupRecognition();
  if (recognition) {
    recognition.lang = selectedLanguage(sourceLang).speech;
    recognition.start();
    setStatus(`Listening in ${selectedLanguage(sourceLang).label}... Live translation on.`);
  } else {
    setStatus("Recording audio. Live speech-to-text is not supported in this browser.");
  }

  markRecordingUi();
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
  finalTranscript = "";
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
  transcriptEl.value = item.transcript || "";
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
  stopTimer();
  recordBtn.textContent = "Start recording";
  recordBtn.classList.remove("recording");

  if (recognition) {
    recognition.onend = null;
    try {
      recognition.stop();
    } catch {
      // Ignore stop errors after the session already ended.
    }
  }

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

  if (!transcriptEl.value.trim() && finalTranscript) {
    transcriptEl.value = finalTranscript;
  }

  if (transcriptEl.value.trim()) {
    await translateCurrentText();
    saveCurrentSession();
  } else {
    setStatus("No speech was recognized. You can type the text and tap Translate.");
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
    recordBtn.textContent = "Start recording";
    recordBtn.classList.remove("recording");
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

fillLanguageSelects();

if (!window.isSecureContext) {
  setStatus("Microphone needs HTTPS. Open the GitHub Pages link on your iPhone.");
} else if (isIOS) {
  setStatus("On iPhone, open this link in Safari, tap Start recording, and allow the microphone.");
} else if (!SpeechRecognition) {
  setStatus("Live speech-to-text needs Chrome, Edge, or Safari. Recording and translation still work.");
}
