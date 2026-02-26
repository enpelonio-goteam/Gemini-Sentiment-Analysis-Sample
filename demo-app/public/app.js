const form = document.getElementById("analyzeForm");
const statusEl = document.getElementById("status");
const resultsEl = document.getElementById("results");
const overallSummaryEl = document.getElementById("overallSummary");
const overallSentimentEl = document.getElementById("overallSentiment");
const overallToneShiftsEl = document.getElementById("overallToneShifts");
const speakerCardsEl = document.getElementById("speakerCards");
const rawJsonEl = document.getElementById("rawJson");
const copyJsonBtn = document.getElementById("copyJson");
const modelNameEl = document.getElementById("modelName");

fetch("/config")
  .then((res) => res.json())
  .then((data) => {
    if (data?.model) modelNameEl.textContent = data.model;
  })
  .catch(() => {});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  setStatus("Uploading and analyzing audio...");
  resultsEl.classList.add("hidden");
  speakerCardsEl.innerHTML = "";

  const formData = new FormData(form);
  try {
    const response = await fetch("/analyze", {
      method: "POST",
      body: formData
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data?.detail || data?.error || "Request failed.");
    }

    renderResults(data);
  } catch (error) {
    setStatus(error.message, true);
  }
});

copyJsonBtn.addEventListener("click", () => {
  if (!rawJsonEl.textContent) return;
  navigator.clipboard.writeText(rawJsonEl.textContent);
  copyJsonBtn.textContent = "Copied!";
  setTimeout(() => {
    copyJsonBtn.textContent = "Copy JSON";
  }, 1500);
});

function setStatus(message, isError = false) {
  statusEl.textContent = message;
  statusEl.classList.remove("hidden", "error");
  if (isError) statusEl.classList.add("error");
}

function renderResults(payload) {
  statusEl.classList.add("hidden");
  resultsEl.classList.remove("hidden");

  if (payload?.warning && payload?.rawText) {
    overallSummaryEl.textContent = payload.warning;
    rawJsonEl.textContent = payload.rawText;
    overallSentimentEl.innerHTML = "";
    overallToneShiftsEl.innerHTML = "";
    return;
  }

  const overall = payload.overall || {};
  overallSummaryEl.textContent = overall.summary || "No summary provided.";
  renderPills(overallSentimentEl, [
    formatSentiment(overall.overall_sentiment)
  ]);

  const toneShiftPills = (overall.notable_tone_shifts || []).map((shift) => {
    return `${formatRange(shift.start_sec, shift.end_sec)} ${shift.description}`;
  });
  renderPills(overallToneShiftsEl, toneShiftPills);

  (payload.speakers || []).forEach((speaker) => {
    speakerCardsEl.appendChild(renderSpeakerCard(speaker));
  });

  rawJsonEl.textContent = JSON.stringify(payload, null, 2);
}

function renderSpeakerCard(speaker) {
  const card = document.createElement("div");
  card.className = "speaker-card";

  const title = document.createElement("h3");
  title.textContent = speaker.id || "Speaker";
  card.appendChild(title);

  const summary = document.createElement("p");
  summary.textContent = speaker.summary || "No summary available.";
  card.appendChild(summary);

  const sentimentLine = document.createElement("div");
  sentimentLine.className = "metric";
  sentimentLine.textContent = `Overall sentiment: ${formatSentiment(
    speaker.overall_sentiment
  )}`;
  card.appendChild(sentimentLine);

  const emotions = (speaker.emotions || [])
    .map((emotion) => `${emotion.label} (${formatConfidence(emotion.confidence)})`)
    .join(", ");
  if (emotions) {
    const emotionsLine = document.createElement("div");
    emotionsLine.className = "metric";
    emotionsLine.textContent = `Emotions: ${emotions}`;
    card.appendChild(emotionsLine);
  }

  const toneProfile = (speaker.tone_profile || []).join(", ");
  if (toneProfile) {
    const toneLine = document.createElement("div");
    toneLine.className = "metric";
    toneLine.textContent = `Tone profile: ${toneProfile}`;
    card.appendChild(toneLine);
  }

  const toneChanges = (speaker.tone_changes || []).map((shift) => {
    return `${formatRange(shift.start_sec, shift.end_sec)} ${shift.from_tone} -> ${shift.to_tone}`;
  });
  if (toneChanges.length) {
    card.appendChild(buildList("Tone changes", toneChanges));
  }

  const sarcasmFlags = (speaker.sarcasm_flags || []).map((flag) => {
    return `${formatRange(flag.start_sec, flag.end_sec)} ${flag.text}`;
  });
  if (sarcasmFlags.length) {
    card.appendChild(buildList("Sarcasm flags", sarcasmFlags));
  }

  return card;
}

function buildList(title, items) {
  const wrapper = document.createElement("div");
  const label = document.createElement("div");
  label.className = "metric";
  label.textContent = title;
  wrapper.appendChild(label);

  const pills = document.createElement("div");
  pills.className = "pill-group";
  items.forEach((item) => {
    const pill = document.createElement("div");
    pill.className = "pill";
    pill.textContent = item;
    pills.appendChild(pill);
  });
  wrapper.appendChild(pills);
  return wrapper;
}

function renderPills(target, items) {
  target.innerHTML = "";
  (items || []).filter(Boolean).forEach((item) => {
    const pill = document.createElement("div");
    pill.className = "pill";
    pill.textContent = item;
    target.appendChild(pill);
  });
}

function formatSentiment(sentiment) {
  if (!sentiment) return "unknown";
  const label = sentiment.label || "unknown";
  const conf = formatConfidence(sentiment.confidence);
  return `${label} (${conf})`;
}

function formatConfidence(value) {
  if (typeof value !== "number") return "n/a";
  return `${Math.round(value * 100)}%`;
}

function formatRange(start, end) {
  if (typeof start !== "number" || typeof end !== "number") return "";
  return `[${start.toFixed(1)}s-${end.toFixed(1)}s]`;
}
