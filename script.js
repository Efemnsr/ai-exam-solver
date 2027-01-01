/* ==========================================================
   AI Exam Solver - Frontend
   GÜVENLİK: Bu dosyaya KESİNLİKLE API anahtarı eklemeyin.
   Cloudflare Worker dağıtıldıktan sonra yalnızca Worker
   URL'sini aşağıya yazın.
   ========================================================== */
const API_BASE_URL = "https://ai-exam-solver-api.efedev0x.workers.dev";
const SOLVE_ENDPOINT = `${API_BASE_URL.replace(/\/$/, "")}/api/solve`;
const SOLVE_ONE_ENDPOINT = `${API_BASE_URL.replace(/\/$/, "")}/api/solve-one`;

const MAX_FILES = 10;
const MAX_IMAGE_DIM = 2048;      // Keskin OCR (eksi, virgül, üs, kök) için ideal çözünürlük
const JPEG_QUALITY = 0.88;
const MAX_PDF_BYTES = 12 * 1024 * 1024; // 12 MB
const REQUEST_TIMEOUT_MS = 300000;      // 5 dakika (arkalı-önlü sınavlar için)

// DOM Elements
const uploadScreen = document.getElementById("uploadScreen");
const loadingScreen = document.getElementById("loadingScreen");
const resultScreen = document.getElementById("resultScreen");

const dropZone = document.getElementById("dropZone");
const cameraBtn = document.getElementById("cameraBtn");
const galleryBtn = document.getElementById("galleryBtn");
const cameraInput = document.getElementById("cameraInput");
const galleryInput = document.getElementById("galleryInput");

const previewSection = document.getElementById("previewSection");
const previewGrid = document.getElementById("previewGrid");
const fileCountLabel = document.getElementById("fileCountLabel");
const clearAllBtn = document.getElementById("clearAllBtn");
const solveBtn = document.getElementById("solveBtn");

const loadingTitle = document.getElementById("loadingTitle");
const progressBar = document.getElementById("progressBar");

const answersList = document.getElementById("answersList");
const copyBtn = document.getElementById("copyBtn");
const exportTxtBtn = document.getElementById("exportTxtBtn");
const exportPdfBtn = document.getElementById("exportPdfBtn");
const newExamBtn = document.getElementById("newExamBtn");

const alertBox = document.getElementById("alertBox");
const alertText = document.getElementById("alertText");
const alertClose = document.getElementById("alertClose");
const networkBadge = document.getElementById("networkBadge");
const toast = document.getElementById("toast");

// State
let uploadedItems = []; // { id, name, kind: 'image'|'pdf', mimeType, dataUrl, base64 }
let finalAnswers = [];
  lastExamLanguage = "";  // [{ number, answer, uncertain }]
let lastExamLanguage = "";
let progressTimer = null;

// Init PWA Service Worker
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("service-worker.js").catch(() => {
      // Service worker kaydı sessizce atlanır
    });
  });
}

// Network status monitoring
function updateNetworkStatus() {
  if (navigator.onLine) {
    networkBadge.classList.add("hidden");
  } else {
    networkBadge.classList.remove("hidden");
  }
}
window.addEventListener("online", updateNetworkStatus);
window.addEventListener("offline", updateNetworkStatus);
updateNetworkStatus();

// UI helpers
function showAlert(message) {
  alertText.textContent = message;
  alertBox.classList.remove("hidden");
}

function hideAlert() {
  alertBox.classList.add("hidden");
  alertText.textContent = "";
}

let toastTimer = null;
function showToast(message) {
  toast.textContent = message;
  toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.add("hidden"), 2200);
}

function switchScreen(target) {
  [uploadScreen, loadingScreen, resultScreen].forEach((el) => {
    el.classList.add("hidden");
    el.classList.remove("active");
  });
  target.classList.remove("hidden");
  target.classList.add("active");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

alertClose.addEventListener("click", hideAlert);

// Upload triggers (iOS Safari için native <label> + overlay input kullanılır, JS .click() çağrılmaz)
[cameraBtn, galleryBtn, dropZone].forEach((el) => {
  if (el) el.addEventListener("click", () => hideAlert());
});

// Drag & drop
["dragenter", "dragover"].forEach((evt) => {
  dropZone.addEventListener(evt, (e) => {
    e.preventDefault();
    dropZone.classList.add("drag-over");
  });
});

["dragleave", "drop"].forEach((evt) => {
  dropZone.addEventListener(evt, (e) => {
    e.preventDefault();
    dropZone.classList.remove("drag-over");
  });
});

dropZone.addEventListener("drop", (e) => {
  if (e.dataTransfer && e.dataTransfer.files?.length) {
    handleFiles(e.dataTransfer.files);
  }
});

async function onFileInputChange(e) {
  const input = e.target;
  const files = input.files ? Array.from(input.files) : [];
  if (!files.length) return;
  try {
    await handleFiles(files);
    if (uploadedItems.length > 0) {
      showToast(`${uploadedItems.length} dosya hazır`);
    }
  } finally {
    input.value = "";
  }
}
cameraInput.addEventListener("change", onFileInputChange);
galleryInput.addEventListener("change", onFileInputChange);

// File processing & image optimization
function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("Dosya okunamadı."));
    reader.readAsDataURL(file);
  });
}

async function optimizeImage(file) {
  // iOS Safari'de createObjectURL yerine FileReader çok daha stabil çalışır
  const rawDataUrl = await fileToDataUrl(file);
  const rawMime = file.type && file.type.startsWith("image/") ? file.type : "image/jpeg";
  const rawBase64 = rawDataUrl.split(",")[1] || "";

  return new Promise((resolve) => {
    let settled = false;
    const finishRaw = () => {
      if (settled) return;
      settled = true;
      resolve({ mimeType: rawMime, dataUrl: rawDataUrl, base64: rawBase64 });
    };

    // 5 sn içinde canvas sıkıştırması bitmezse orijinal görselle devam et (ÇÖZ asla kilitli kalmaz!)
    const timer = setTimeout(finishRaw, 5000);

    const img = new Image();
    img.onload = () => {
      if (settled) return;
      try {
        let { width, height } = img;
        const maxSide = Math.max(width, height);
        if (maxSide > MAX_IMAGE_DIM) {
          const ratio = MAX_IMAGE_DIM / maxSide;
          width = Math.round(width * ratio);
          height = Math.round(height * ratio);
        }

        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);

        const dataUrl = canvas.toDataURL("image/jpeg", JPEG_QUALITY);
        const base64 = dataUrl.split(",")[1];
        if (!base64 || base64.length < 100) {
          clearTimeout(timer);
          finishRaw();
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve({ mimeType: "image/jpeg", dataUrl, base64 });
      } catch {
        clearTimeout(timer);
        finishRaw();
      }
    };
    img.onerror = () => {
      clearTimeout(timer);
      finishRaw();
    };
    img.src = rawDataUrl;
  });
}

async function handleFiles(fileList) {
  hideAlert();
  const files = Array.from(fileList || []);
  if (!files.length) return;

  if (uploadedItems.length + files.length > MAX_FILES) {
    showAlert(`Tek seferde en fazla ${MAX_FILES} dosya yükleyebilirsiniz.`);
    return;
  }

  for (const file of files) {
    try {
      const isPdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
      const isImage = !isPdf && (file.type.startsWith("image/") || /\.(jpe?g|png|webp|heic|heif)$/i.test(file.name) || file.type === "");

      if (!isPdf && !isImage) {
        showAlert(`"${file.name}" desteklenmiyor. Fotoğraf veya PDF yükleyin.`);
        continue;
      }

      if (isPdf) {
        if (file.size > MAX_PDF_BYTES) {
          showAlert(`"${file.name}" çok büyük (maksimum 12 MB).`);
          continue;
        }
        const dataUrl = await fileToDataUrl(file);
        uploadedItems.push({
          id: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`,
          name: file.name,
          kind: "pdf",
          mimeType: "application/pdf",
          dataUrl,
          base64: dataUrl.split(",")[1],
        });
      } else {
        const optimized = await optimizeImage(file);
        uploadedItems.push({
          id: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`,
          name: file.name || "sinav-sayfa.jpg",
          kind: "image",
          mimeType: optimized.mimeType,
          dataUrl: optimized.dataUrl,
          base64: optimized.base64,
        });
      }
    } catch (err) {
      showAlert(err.message || "Dosya yüklenirken bir hata oluştu.");
    }
  }

  renderPreviews();
}

function moveItem(index, delta) {
  const newIndex = index + delta;
  if (newIndex < 0 || newIndex >= uploadedItems.length) return;
  const copy = [...uploadedItems];
  const [moved] = copy.splice(index, 1);
  copy.splice(newIndex, 0, moved);
  uploadedItems = copy;
  renderPreviews();
}

function removeItem(index) {
  uploadedItems.splice(index, 1);
  renderPreviews();
}

function renderPreviews() {
  previewGrid.innerHTML = "";

  if (!uploadedItems.length) {
    previewSection.classList.add("hidden");
    solveBtn.disabled = true;
    return;
  }

  previewSection.classList.remove("hidden");
  solveBtn.disabled = false;
  fileCountLabel.textContent = `${uploadedItems.length} dosya yüklendi`;

  uploadedItems.forEach((item, index) => {
    const card = document.createElement("div");
    card.className = "preview-item";

    const thumbWrap = document.createElement("div");
    thumbWrap.className = "preview-thumb-wrap";

    const badge = document.createElement("span");
    badge.className = "page-badge";
    badge.textContent = `${index + 1}`;
    thumbWrap.appendChild(badge);

    if (item.kind === "pdf") {
      const pdfBox = document.createElement("div");
      pdfBox.className = "pdf-thumb";
      pdfBox.innerHTML = `
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6z" stroke="currentColor" stroke-width="1.6"/>
          <path d="M14 2v6h6" stroke="currentColor" stroke-width="1.6"/>
        </svg>
        <span></span>
      `;
      pdfBox.querySelector("span").textContent = item.name;
      thumbWrap.appendChild(pdfBox);
    } else {
      const img = document.createElement("img");
      img.className = "preview-thumb";
      img.src = item.dataUrl;
      img.alt = `Sayfa ${index + 1}`;
      thumbWrap.appendChild(img);
    }

    const controls = document.createElement("div");
    controls.className = "preview-controls";

    const orderGroup = document.createElement("div");
    orderGroup.className = "order-group";

    const upBtn = document.createElement("button");
    upBtn.type = "button";
    upBtn.className = "icon-btn";
    upBtn.title = "Önceki sıraya al";
    upBtn.textContent = "‹";
    upBtn.disabled = index === 0;
    upBtn.addEventListener("click", () => moveItem(index, -1));

    const downBtn = document.createElement("button");
    downBtn.type = "button";
    downBtn.className = "icon-btn";
    downBtn.title = "Sonraki sıraya al";
    downBtn.textContent = "›";
    downBtn.disabled = index === uploadedItems.length - 1;
    downBtn.addEventListener("click", () => moveItem(index, 1));

    orderGroup.append(upBtn, downBtn);

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "icon-btn remove";
    removeBtn.title = "Kaldır";
    removeBtn.textContent = "×";
    removeBtn.addEventListener("click", () => removeItem(index));

    controls.append(orderGroup, removeBtn);
    card.append(thumbWrap, controls);
    previewGrid.appendChild(card);
  });
}

clearAllBtn.addEventListener("click", () => {
  uploadedItems = [];
  renderPreviews();
});

// Minimal loading animation (no model details exposed)
function startProgress() {
  let pct = 10;
  progressBar.style.width = `${pct}%`;
  loadingTitle.textContent = "Sınav analiz ediliyor...";
  clearInterval(progressTimer);
  progressTimer = setInterval(() => {
    if (pct < 88) {
      pct += pct < 45 ? 6 : pct < 72 ? 3 : 1;
      progressBar.style.width = `${pct}%`;
      if (pct >= 45) {
        loadingTitle.textContent = "Çözüm ve doğrulama yapılıyor...";
      }
    }
  }, 1100);
}

function stopProgress() {
  clearInterval(progressTimer);
  progressBar.style.width = "100%";
}

// Solve action
solveBtn.addEventListener("click", async () => {
  hideAlert();

  if (!uploadedItems.length) {
    showAlert("Önce en az bir sınav fotoğrafı veya PDF yükleyin.");
    return;
  }

  if (!navigator.onLine) {
    showAlert("İnternet bağlantısı yok. Bağlantınızı kontrol edip tekrar deneyin.");
    return;
  }

  if (API_BASE_URL.includes("KULLANICI-ADINIZ")) {
    showAlert("Backend adresi henüz yapılandırılmadı. README dosyasındaki Cloudflare Workers kurulum adımlarını tamamlayıp script.js içindeki API_BASE_URL değerini güncelleyin.");
    return;
  }

  switchScreen(loadingScreen);
  startProgress();

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const payload = {
      files: uploadedItems.map((item, idx) => ({
        order: idx + 1,
        mimeType: item.mimeType,
        data: item.base64,
      })),
    };

    const response = await fetch(SOLVE_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    let data = null;
    try {
      data = await response.json();
    } catch {
      throw new Error("Sunucudan geçersiz yanıt alındı.");
    }

    if (!response.ok || !data?.ok) {
      const msg = data?.error || `İşlem başarısız oldu (Kod: ${response.status}).`;
      throw new Error(msg);
    }

    if (!Array.isArray(data.answers) || !data.answers.length) {
      throw new Error("Sınavda okunabilir soru bulunamadı. Lütfen daha net bir fotoğraf yükleyin.");
    }

    stopProgress();
    finalAnswers = data.answers;
    lastExamLanguage = data.examLanguage || "";
    renderAnswers(finalAnswers);
    switchScreen(resultScreen);
  } catch (err) {
    stopProgress();
    switchScreen(uploadScreen);
    if (err.name === "AbortError") {
      showAlert("İşlem zaman aşımına uğradı. Daha az sayfa ile tekrar deneyin.");
    } else if (!navigator.onLine || /Failed to fetch|NetworkError/i.test(err.message)) {
      showAlert("Sunucuya bağlanılamadı. İnternet bağlantınızı ve Worker adresini kontrol edin.");
    } else {
      showAlert(err.message || "Beklenmeyen bir hata oluştu.");
    }
  } finally {
    clearTimeout(timeoutId);
  }
});

// STRICT Final Answer Key rendering (NO explanations, NO model names)
function renderAnswers(answers) {
  answersList.innerHTML = "";
  answers.forEach((item, idx) => {
    const qNum = item.number || idx + 1;
    const rawAns = String(item.answer ?? "").trim() || "Okunamadı";
    const isUncertain =
      Boolean(item.uncertain) ||
      rawAns.endsWith("?") ||
      /okunamadı|doğrulanamadı|eksik görünüyor/i.test(rawAns);
    const cleanAns = rawAns.replace(/\?+$/, "").trim();

    const li = document.createElement("li");
    li.className = "answer-row";

    const num = document.createElement("span");
    num.className = "answer-num";
    num.textContent = `${qNum}.`;

    const val = document.createElement("span");
    val.className = "answer-val";
    val.textContent = cleanAns;

    li.append(num, val);

    if (isUncertain) {
      const retryBtn = document.createElement("button");
      retryBtn.type = "button";
      retryBtn.className = "retry-q-btn";
      retryBtn.textContent = "?";
      retryBtn.title = "Bu soruyu tekrar çöz";
      retryBtn.setAttribute("aria-label", `${qNum}. soruyu tekrar çöz`);
      retryBtn.addEventListener("click", () => retrySingleQuestion(idx, retryBtn, val));
      li.appendChild(retryBtn);
    }

    answersList.appendChild(li);
  });
}

async function retrySingleQuestion(idx, btn, valEl) {
  const item = finalAnswers[idx];
  if (!item || !uploadedItems.length) {
    showAlert("Tekrar çözmek için sınav fotoğrafı yüklü olmalıdır.");
    return;
  }
  if (!navigator.onLine) {
    showAlert("İnternet bağlantısı yok.");
    return;
  }

  btn.disabled = true;
  btn.classList.add("spinning");
  btn.textContent = "↻";

  try {
    const payload = {
      questionNumber: String(item.number || idx + 1),
      previousAnswer: String(item.answer || ""),
      examLanguage: lastExamLanguage,
      files: uploadedItems.map((u, i) => ({
        order: i + 1,
        mimeType: u.mimeType,
        data: u.base64,
      })),
    };

    const res = await fetch(SOLVE_ONE_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok || !data?.answer) {
      throw new Error(data?.error || "Soru yeniden çözülemedi.");
    }

    finalAnswers[idx] = {
      number: data.answer.number,
      answer: data.answer.answer,
      uncertain: Boolean(data.answer.uncertain),
    };
    valEl.textContent = finalAnswers[idx].answer;

    if (!finalAnswers[idx].uncertain) {
      btn.remove();
      showToast(`${item.number}. soru doğrulandı`);
    } else {
      btn.disabled = false;
      btn.classList.remove("spinning");
      btn.textContent = "?";
      showToast("Tekrar denendi");
    }
  } catch (err) {
    btn.disabled = false;
    btn.classList.remove("spinning");
    btn.textContent = "?";
    showAlert(err?.message || "Tekrar çözüm başarısız oldu.");
  }
}

function buildPlainTextAnswers() {
  const lines = ["SINAV CEVAPLARI", ...finalAnswers.map((a, i) => `${a.number || i + 1}. ${String(a.answer ?? "").trim()}`)];
  return lines.join("\n");
}

// Copy button
copyBtn.addEventListener("click", async () => {
  const text = buildPlainTextAnswers();
  try {
    await navigator.clipboard.writeText(text);
    showToast("Cevaplar kopyalandı");
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
    showToast("Cevaplar kopyalandı");
  }
});

// Export TXT
exportTxtBtn.addEventListener("click", () => {
  const text = buildPlainTextAnswers();
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "sinav-cevaplari.txt";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showToast("TXT indirildi");
});

// Export PDF (Türkçe karakterleri kusursuz destekleyen yazdırma/PDF çıktısı)
exportPdfBtn.addEventListener("click", () => {
  window.print();
});

// New exam
newExamBtn.addEventListener("click", () => {
  uploadedItems = [];
  finalAnswers = [];
  lastExamLanguage = "";
  hideAlert();
  renderPreviews();
  switchScreen(uploadScreen);
});
