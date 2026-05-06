const state = {
  courses: [],
  course: null,
  sentences: [],
  notes: { article_note: "", sentences: {} },
  currentIndex: 0,
  playbackStart: 0,
  playbackEnd: null,
  playbackRequestId: 0,
  saveTimer: null,
  currentRecordingBlob: null,
  currentRecordingUrl: "",
  isRecording: false,
  audioContext: null,
  audioStream: null,
  recorderSource: null,
  recorderNode: null,
  recordedBuffers: [],
  recordingLength: 0,
  recordingSampleRate: 16000,
};

let audioUnlocked = false;
let practiceStarted = false;
let audioUnlockPromise = null;

const $ = (id) => document.getElementById(id);

document.addEventListener("DOMContentLoaded", () => {
  $("courseSelect").addEventListener("change", async () => {
    await unlockAudioPlayback();
    await loadCourse($("courseSelect").value);
  });
  $("startPracticeBtn").addEventListener("click", startPractice);
  $("prevBtn").addEventListener("click", () => moveSentence(-1));
  $("nextBtn").addEventListener("click", () => moveSentence(1));
  $("replayBtn").addEventListener("click", replayCurrentSentence);
  $("saveNotesBtn").addEventListener("click", () => saveNotesForIndex(state.currentIndex));
  $("sentenceNote").addEventListener("input", queueSaveNotes);
  $("articleNote").addEventListener("input", queueSaveNotes);
  $("startRecordBtn").addEventListener("click", toggleRecording);
  $("rerecordBtn").addEventListener("click", rerecord);
  $("checkPronunciationBtn").addEventListener("click", checkPronunciation);
  $("audioPlayer").addEventListener("timeupdate", stopAtSentenceEnd);
  document.addEventListener("pointerdown", unlockAudioPlayback, { once: true });
  document.addEventListener("keydown", handleGlobalKeydown);

  loadCourses();
});

function setStatus(message) {
  $("appStatus").textContent = message;
}

async function loadCourses() {
  try {
    const response = await fetch("/api/courses");
    const data = await response.json();
    state.courses = data.courses || [];

    const select = $("courseSelect");
    select.innerHTML = "";

    if (state.courses.length === 0) {
      setStatus("courses/ 里还没有课程");
      renderEmptyCourse();
      return;
    }

    for (const course of state.courses) {
      const option = document.createElement("option");
      option.value = course.id;
      option.textContent = `${course.title} (${course.sentence_count})`;
      select.appendChild(option);
    }

    await loadCourse(state.courses[0].id);
  } catch (error) {
    setStatus(`读取课程失败：${error.message}`);
  }
}

async function loadCourse(courseId) {
  await saveNotesForIndex(state.currentIndex, true);

  const response = await fetch(`/api/courses/${encodeURIComponent(courseId)}`);
  const data = await response.json();

  if (!response.ok) {
    setStatus(data.error || "课程读取失败");
    return;
  }

  state.course = data;
  state.sentences = data.sentences || [];
  state.notes = data.notes || { article_note: "", sentences: {} };
  state.currentIndex = 0;

  const audio = $("audioPlayer");
  audio.pause();
  if (data.audio_exists) {
    audio.src = data.audio_url;
  } else {
    audio.removeAttribute("src");
  }
  audio.load();

  $("articleNote").value = state.notes.article_note || "";

  if (state.sentences.length === 0) {
    renderNoSentences();
    return;
  }

  loadSentence(0, audioUnlocked);
}

function renderEmptyCourse() {
  state.course = null;
  state.sentences = [];
  state.currentIndex = 0;
  $("courseMeta").textContent = "未选择课程";
  $("sentenceCounter").textContent = "0 / 0";
  $("sentenceTime").textContent = "--";
  $("sentenceText").textContent = "请选择课程";
  $("prevBtn").disabled = true;
  $("nextBtn").disabled = true;
  $("startPracticeBtn").disabled = true;
  $("replayBtn").disabled = true;
  $("sentenceNote").value = "";
  $("articleNote").value = "";
  clearCurrentRecording("尚未录音");
  updateRecordingControls();
}

function renderNoSentences() {
  $("audioPlayer").pause();
  $("courseMeta").textContent = state.course?.metadata?.title || "未选择课程";
  $("sentenceCounter").textContent = "0 / 0";
  $("sentenceTime").textContent = "--";
  $("sentenceText").textContent = "这个课程没有句子";
  $("sentenceNote").value = "";
  $("prevBtn").disabled = true;
  $("nextBtn").disabled = true;
  $("startPracticeBtn").disabled = true;
  $("replayBtn").disabled = true;
  $("comparisonPanel").hidden = true;
  $("recognizedText").textContent = "";
  $("engineMessage").textContent = "等待检查";
  clearCurrentRecording("尚未录音");
  updateRecordingControls();
  setStatus("课程已载入，但 transcript.txt 里没有句子");
}

function loadSentence(index, autoplay = true) {
  const sentence = state.sentences[index];
  if (!sentence) {
    return;
  }

  $("audioPlayer").pause();
  state.currentIndex = index;
  state.playbackStart = sentence.start;
  state.playbackEnd = sentence.end;

  // 简化设计：每次切换句子都清空浏览器里的临时录音，
  // 避免把上一句的录音误用于当前句；录音不会写入磁盘。
  clearCurrentRecording("尚未录音");

  $("courseMeta").textContent = state.course?.metadata?.title || "未选择课程";
  $("sentenceCounter").textContent = `${index + 1} / ${state.sentences.length}`;
  $("sentenceTime").textContent = formatSentenceTime(sentence);
  $("sentenceText").textContent = sentence.text;
  $("sentenceNote").value = state.notes.sentences[String(index)] || "";

  $("prevBtn").disabled = index === 0;
  $("nextBtn").disabled = index >= state.sentences.length - 1;
  $("startPracticeBtn").disabled = !state.course.audio_exists;
  $("startPracticeBtn").hidden = practiceStarted;
  $("replayBtn").disabled = !state.course.audio_exists;
  $("comparisonPanel").hidden = true;
  $("recognizedText").textContent = "";
  $("engineMessage").textContent = "等待检查";
  updateRecordingControls();

  if (!state.course.audio_exists) {
    setStatus("当前课程缺少 audio.mp3，已禁用播放");
    return;
  }

  setStatus(audioUnlocked ? "当前句已载入" : "点击“开始练习”后开始播放");
  if (autoplay && audioUnlocked) {
    playSentenceAudio();
  }
}

async function startPractice() {
  await unlockAudioPlayback();
  practiceStarted = true;
  updateStartPracticeButton();

  if (state.sentences.length === 0) {
    return;
  }

  loadSentence(0, true);
}

async function moveSentence(delta) {
  await unlockAudioPlayback();

  const nextIndex = state.currentIndex + delta;
  if (nextIndex < 0 || nextIndex >= state.sentences.length) {
    return;
  }

  await saveNotesForIndex(state.currentIndex, true);
  loadSentence(nextIndex, true);
}

async function replayCurrentSentence() {
  await unlockAudioPlayback();
  playSentenceAudio();
}

function playSentenceAudio() {
  const sentence = state.sentences[state.currentIndex];
  if (!sentence || !state.course?.audio_exists) {
    return;
  }

  const audio = $("audioPlayer");
  const requestId = state.playbackRequestId + 1;
  state.playbackRequestId = requestId;
  audio.playbackRate = Number($("speedSelect").value);

  const startPlayback = () => {
    if (requestId !== state.playbackRequestId) {
      return;
    }

    audio.currentTime = state.playbackStart;
    safePlay(audio);
  };

  if (audio.readyState < 1) {
    audio.addEventListener("loadedmetadata", startPlayback, { once: true });
    audio.load();
  } else {
    startPlayback();
  }
}

async function unlockAudioPlayback() {
  if (audioUnlockPromise) {
    await audioUnlockPromise;
    return;
  }

  if (audioUnlocked) {
    return;
  }

  audioUnlocked = true;
  audioUnlockPromise = (async () => {
    const audio = $("audioPlayer");
    if (!audio || !state.course?.audio_exists) {
      updateStartPracticeButton();
      return;
    }

    const originalMuted = audio.muted;
    const originalVolume = audio.volume;

    try {
      audio.muted = true;
      audio.volume = 0;
      audio.currentTime = state.playbackStart || 0;
      await safePlay(audio);
      audio.pause();
    } finally {
      audio.muted = originalMuted;
      audio.volume = originalVolume;
      updateStartPracticeButton();
    }
  })();

  await audioUnlockPromise;
}

async function safePlay(audio) {
  try {
    await audio.play();
  } catch (err) {
    console.warn("Audio play blocked:", err);
  }
}

function updateStartPracticeButton() {
  const hasPlayableCourse = Boolean(state.course?.audio_exists && state.sentences.length > 0);
  $("startPracticeBtn").disabled = !hasPlayableCourse;
  $("startPracticeBtn").hidden = practiceStarted;
}

function stopAtSentenceEnd() {
  if (state.playbackEnd === null) {
    return;
  }

  const audio = $("audioPlayer");
  if (audio.currentTime >= state.playbackEnd) {
    audio.pause();
    audio.currentTime = state.playbackEnd;
  }
}

function formatSentenceTime(sentence) {
  const start = formatTime(sentence.start);
  const end = sentence.end === null ? "结束" : formatTime(sentence.end);
  return `${start} - ${end}`;
}

function formatTime(totalSeconds) {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = Math.floor(totalSeconds % 60);
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

async function handleGlobalKeydown(event) {
  if (isTextEditingTarget(event.target)) {
    return;
  }

  if (event.code === "Space") {
    event.preventDefault();
    await unlockAudioPlayback();
    $("replayBtn").click();
    return;
  }

  if (event.key === "ArrowLeft") {
    event.preventDefault();
    await unlockAudioPlayback();
    $("prevBtn").click();
    return;
  }

  if (event.key === "ArrowRight") {
    event.preventDefault();
    await unlockAudioPlayback();
    $("nextBtn").click();
  }
}

function isTextEditingTarget(target) {
  const tagName = target?.tagName?.toLowerCase();
  return (
    tagName === "input" ||
    tagName === "textarea" ||
    tagName === "select" ||
    target?.isContentEditable
  );
}

function queueSaveNotes() {
  window.clearTimeout(state.saveTimer);
  state.saveTimer = window.setTimeout(() => saveNotesForIndex(state.currentIndex), 600);
}

async function saveNotesForIndex(index, quiet = false) {
  if (!state.course) {
    return;
  }

  window.clearTimeout(state.saveTimer);
  state.notes.article_note = $("articleNote").value;
  state.notes.sentences[String(index)] = $("sentenceNote").value;

  try {
    const response = await fetch(`/api/courses/${encodeURIComponent(state.course.id)}/notes`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        article_note: state.notes.article_note,
        sentence_index: index,
        sentence_note: state.notes.sentences[String(index)],
      }),
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.error || "保存失败");
    }
    state.notes = data.notes;
    if (!quiet) {
      setStatus("备注已保存");
    }
  } catch (error) {
    if (!quiet) {
      setStatus(`备注保存失败：${error.message}`);
    }
  }
}

async function startRecording() {
  if (!navigator.mediaDevices?.getUserMedia) {
    $("recordingStatus").textContent = "当前浏览器不支持录音";
    return;
  }

  $("audioPlayer").pause();
  clearCurrentRecording("尚未录音");

  try {
    state.recordedBuffers = [];
    state.recordingLength = 0;
    state.audioStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    state.audioContext = new AudioContextClass();
    state.recordingSampleRate = state.audioContext.sampleRate;
    state.recorderSource = state.audioContext.createMediaStreamSource(state.audioStream);
    state.recorderNode = state.audioContext.createScriptProcessor(4096, 1, 1);
  } catch (error) {
    state.isRecording = false;
    stopRecordingResources();
    $("recordingStatus").textContent = `无法开始录音：${error.message}`;
    updateRecordingControls();
    return;
  }

  state.recorderNode.onaudioprocess = (event) => {
    if (!state.isRecording) {
      return;
    }

    const input = event.inputBuffer.getChannelData(0);
    const output = event.outputBuffer.getChannelData(0);
    output.fill(0);
    state.recordedBuffers.push(new Float32Array(input));
    state.recordingLength += input.length;
  };

  state.recorderSource.connect(state.recorderNode);
  state.recorderNode.connect(state.audioContext.destination);
  state.isRecording = true;

  updateRecordingControls();
  $("recordingStatus").textContent = "正在录音……";
}

async function stopRecording() {
  if (!state.isRecording) {
    return;
  }

  state.isRecording = false;
  const rawSamples = mergeBuffers(state.recordedBuffers, state.recordingLength);
  stopRecordingResources();

  const samples16k = resampleTo16k(rawSamples, state.recordingSampleRate);
  state.currentRecordingBlob = encodeWav(samples16k, 16000);
  state.currentRecordingUrl = URL.createObjectURL(state.currentRecordingBlob);

  const player = $("recordingPlayer");
  player.src = state.currentRecordingUrl;
  player.hidden = false;

  updateRecordingControls();
  $("recordingStatus").textContent = "录音完成，可以使用下方播放器回听";
}

function stopRecordingResources() {
  if (state.recorderNode) {
    try {
      state.recorderNode.disconnect();
    } catch (error) {
      // The node may already be disconnected if recording was cancelled mid-switch.
    }
  }
  if (state.recorderSource) {
    try {
      state.recorderSource.disconnect();
    } catch (error) {
      // Same as above: disconnect should be best-effort cleanup.
    }
  }
  if (state.audioStream) {
    state.audioStream.getTracks().forEach((track) => track.stop());
  }
  if (state.audioContext && state.audioContext.state !== "closed") {
    state.audioContext.close().catch(() => {});
  }

  state.audioContext = null;
  state.audioStream = null;
  state.recorderSource = null;
  state.recorderNode = null;
}

function clearCurrentRecording(message = "尚未录音") {
  if (state.isRecording) {
    state.isRecording = false;
    stopRecordingResources();
  }

  if (state.currentRecordingUrl) {
    URL.revokeObjectURL(state.currentRecordingUrl);
  }

  state.currentRecordingBlob = null;
  state.currentRecordingUrl = "";
  state.recordedBuffers = [];
  state.recordingLength = 0;

  const player = $("recordingPlayer");
  player.pause();
  player.removeAttribute("src");
  player.hidden = true;

  $("recordingStatus").textContent = message;
  updateRecordingControls();
}

function updateRecordingControls() {
  const hasSentence = Boolean(state.sentences[state.currentIndex]);
  const hasRecording = Boolean(state.currentRecordingBlob);

  $("startRecordBtn").disabled = !hasSentence;
  $("startRecordBtn").textContent = state.isRecording ? "停止录音" : "开始录音";
  $("rerecordBtn").disabled = state.isRecording || !hasRecording;
  $("checkPronunciationBtn").disabled = state.isRecording || !hasRecording || !hasSentence;
}

async function toggleRecording() {
  if (state.isRecording) {
    await stopRecording();
  } else {
    await startRecording();
  }
}

function rerecord() {
  clearCurrentRecording("尚未录音");
}

async function checkPronunciation() {
  if (!state.currentRecordingBlob || !state.course) {
    return;
  }

  const formData = new FormData();
  formData.append("course_id", state.course.id);
  formData.append("sentence_index", String(state.currentIndex));
  formData.append("audio", state.currentRecordingBlob, "recording.wav");

  $("checkPronunciationBtn").disabled = true;
  $("engineMessage").textContent = "正在检查...";

  try {
    const response = await fetch("/api/check-pronunciation", {
      method: "POST",
      body: formData,
    });
    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || "检查失败");
    }

    renderComparison(data);
  } catch (error) {
    $("engineMessage").textContent = `检查失败：${error.message}`;
  } finally {
    updateRecordingControls();
  }
}

function renderComparison(data) {
  $("comparisonPanel").hidden = false;
  $("engineMessage").textContent = data.message;
  $("recognizedText").textContent = data.recognized_text || "无识别文本";

  const expectedWords = $("expectedWords");
  expectedWords.innerHTML = "";

  for (const item of data.diff.expected) {
    const span = document.createElement("span");
    span.className = `word ${item.status}`;
    span.textContent = item.word;
    if (item.status === "wrong") {
      span.title = `疑似读错，识别为：${item.heard}`;
    } else if (item.status === "missing") {
      span.title = "疑似漏读";
    } else {
      span.title = "匹配";
    }
    expectedWords.appendChild(span);
  }

  const extraWords = $("extraWords");
  extraWords.innerHTML = "";

  if (data.diff.extra.length === 0) {
    extraWords.textContent = "无";
    return;
  }

  for (const word of data.diff.extra) {
    const span = document.createElement("span");
    span.className = "extra-word";
    span.textContent = word;
    extraWords.appendChild(span);
  }
}

function mergeBuffers(buffers, totalLength) {
  const result = new Float32Array(totalLength);
  let offset = 0;

  for (const buffer of buffers) {
    result.set(buffer, offset);
    offset += buffer.length;
  }

  return result;
}

function resampleTo16k(samples, sourceRate) {
  if (sourceRate === 16000) {
    return samples;
  }

  const targetRate = 16000;
  const ratio = sourceRate / targetRate;
  const newLength = Math.round(samples.length / ratio);
  const result = new Float32Array(newLength);

  for (let i = 0; i < newLength; i += 1) {
    const start = Math.floor(i * ratio);
    const end = Math.min(Math.floor((i + 1) * ratio), samples.length);
    let sum = 0;
    let count = 0;

    for (let j = start; j < end; j += 1) {
      sum += samples[j];
      count += 1;
    }

    result[i] = count > 0 ? sum / count : samples[start] || 0;
  }

  return result;
}

function encodeWav(samples, sampleRate) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);

  writeString(view, 0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  writeString(view, 8, "WAVE");
  writeString(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(view, 36, "data");
  view.setUint32(40, samples.length * 2, true);

  floatTo16BitPcm(view, 44, samples);
  return new Blob([view], { type: "audio/wav" });
}

function floatTo16BitPcm(view, offset, samples) {
  for (let i = 0; i < samples.length; i += 1, offset += 2) {
    const sample = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
  }
}

function writeString(view, offset, text) {
  for (let i = 0; i < text.length; i += 1) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}
