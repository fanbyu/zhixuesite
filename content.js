(() => {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const DEFAULT_SETTINGS = {
    postAction: "enter",
    buttonSelector: "",
    targetSelector: "",
    continuousMode: false
  };

  let settings = { ...DEFAULT_SETTINGS };
  let recognition = null;
  let isListening = false;
  let shouldKeepListening = false;
  let isRecognizing = false;
  let isWaitingGap = false;
  let nextStartAt = 0;

  const GAP_DEFAULT_MS = 250;
  const GAP_AFTER_ENTER_MS = 350;
  const GAP_AFTER_CLICK_MS = 700;





  function loadSettings() {
    return new Promise((resolve) => {
      chrome.storage.sync.get(DEFAULT_SETTINGS, (items) => {
        settings = items;
        resolve(settings);
      });
    });
  }

  function isEditable(el) {
    if (!el) return false;
    const tag = el.tagName?.toLowerCase();
    if (tag === "input" || tag === "textarea") return !el.disabled && !el.readOnly;
    if (el.isContentEditable) return true;
    return false;
  }

  function getDocuments() {
    const docs = [document];
    const iframes = Array.from(document.querySelectorAll("iframe"));
    for (const frame of iframes) {
      try {
        const doc = frame.contentDocument;
        if (doc) docs.push(doc);
      } catch (err) {
        // Ignore cross-origin frames
      }
    }
    return docs;
  }

  function getActiveElementDeep(doc) {
    let active = doc.activeElement;
    while (active && active.shadowRoot && active.shadowRoot.activeElement) {
      active = active.shadowRoot.activeElement;
    }
    return active;
  }

  function querySelectorSafe(doc, selector) {
    try {
      return doc.querySelector(selector);
    } catch (err) {
      return null;
    }
  }

  function querySelectorAllSafe(doc, selector) {
    try {
      return Array.from(doc.querySelectorAll(selector));
    } catch (err) {
      return [];
    }
  }

  function findTargetElement() {
    const docs = getDocuments();

    if (settings.targetSelector) {
      for (const doc of docs) {
        const target = querySelectorSafe(doc, settings.targetSelector);
        if (isEditable(target)) return target;
      }
    }

    for (const doc of docs) {
      const active = getActiveElementDeep(doc);
      if (isEditable(active)) return active;
    }

    for (const doc of docs) {
      const fallbackList = querySelectorAllSafe(
        doc,
        "input[type='text'], input:not([type]), textarea, [contenteditable='true']"
      );
      for (const el of fallbackList) {
        if (isEditable(el)) return el;
      }
    }

    return null;
  }


  function setNativeValue(el, value) {
    const descriptor = Object.getOwnPropertyDescriptor(el, "value");
    const prototype = Object.getPrototypeOf(el);
    const prototypeDescriptor = Object.getOwnPropertyDescriptor(prototype, "value");
    if (prototypeDescriptor && prototypeDescriptor.set) {
      prototypeDescriptor.set.call(el, value);
      return true;
    }
    if (descriptor && descriptor.set) {
      descriptor.set.call(el, value);
      return true;
    }
    el.value = value;
    return true;
  }

  function dispatchInputEvent(el, value) {
    try {
      el.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          data: String(value),
          inputType: "insertText"
        })
      );
    } catch (err) {
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }

  function setValue(el, value) {
    if (!el) return false;
    el.focus();
    if (el.isContentEditable) {
      el.innerText = value;
    } else {
      setNativeValue(el, value);
    }
    dispatchInputEvent(el, value);
    setTimeout(() => {
      const current = el.isContentEditable ? el.innerText : el.value;
      if (String(current) === String(value)) {
        el.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }, 120);
    return true;
  }

  function applyValueWithRetries(el, value) {
    let attempts = 0;
    const maxAttempts = 3;
    const tryApply = () => {
      attempts += 1;
      setValue(el, value);
      const current = el.isContentEditable ? el.innerText : el.value;
      if (String(current) !== String(value) && attempts < maxAttempts) {
        setTimeout(tryApply, 80);
      }
    };
    tryApply();
  }


  function triggerEnter(el) {
    if (!el) return;
    const eventInit = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true };
    el.dispatchEvent(new KeyboardEvent("keydown", eventInit));
    el.dispatchEvent(new KeyboardEvent("keyup", eventInit));
  }

  function triggerClick(selector, preferredDoc) {
    if (!selector) return false;
    const docs = preferredDoc
      ? [preferredDoc, ...getDocuments().filter((doc) => doc !== preferredDoc)]
      : getDocuments();
    for (const doc of docs) {
      const btn = querySelectorSafe(doc, selector);
      if (btn) {
        btn.click();
        return true;
      }
    }
    return false;
  }


  function parseChineseNumber(text) {
    const map = { "零": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9 };
    const units = { "十": 10, "百": 100, "千": 1000 };

    let integerPart = 0;
    let current = 0;
    let hasNumber = false;

    for (const ch of text) {
      if (map.hasOwnProperty(ch)) {
        current = map[ch];
        hasNumber = true;
      } else if (units[ch]) {
        if (current === 0) current = 1;
        integerPart += current * units[ch];
        current = 0;
        hasNumber = true;
      }
    }
    integerPart += current;

    if (!hasNumber) return null;
    return integerPart;
  }

  function parseScore(transcript) {
    if (!transcript) return null;
    const digitMatch = transcript.match(/\d+(?:\.\d+)?/);
    if (digitMatch) return digitMatch[0];

    if (transcript.includes("点")) {
      const [intText, decText] = transcript.split("点");
      const intVal = parseChineseNumber(intText);
      if (intVal === null) return null;
      let dec = "";
      for (const ch of decText) {
        const val = { "零": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9 }[ch];
        if (val === undefined) continue;
        dec += String(val);
      }
      return dec ? `${intVal}.${dec}` : String(intVal);
    }

    const intVal = parseChineseNumber(transcript);
    if (intVal === null) return null;
    return String(intVal);
  }

  function ensureRecognition() {
    if (!SpeechRecognition) return null;
    if (recognition) return recognition;
    recognition = new SpeechRecognition();
    recognition.lang = "zh-CN";
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => {
      setWaitingGap(false);
      setRecognizing(true);
    };

    recognition.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript?.trim();

      const score = parseScore(transcript);
      if (!score) {
        updateStatus("未识别到有效分数，请重试");
        return;
      }

      const target = findTargetElement();
      if (!target) {
        updateStatus("未找到可填写的输入框");
        return;
      }

      applyValueWithRetries(target, score);
      let gapMs = GAP_DEFAULT_MS;
      if (settings.postAction === "enter") {
        triggerEnter(target);
        gapMs = GAP_AFTER_ENTER_MS;
      } else if (settings.postAction === "click") {
        gapMs = GAP_AFTER_CLICK_MS;
        setTimeout(() => {
          triggerClick(settings.buttonSelector, target.ownerDocument || document);
        }, 300);
      }

      if (shouldKeepListening) {
        nextStartAt = Date.now() + gapMs;
        setWaitingGap(true);
        updateStatus(`已填写分数：${score}，等待页面响应...`);
      } else {
        updateStatus(`已填写分数：${score}`);
      }


    };

    recognition.onerror = (event) => {
      const error = event.error || "未知错误";
      if (error === "no-speech") {
        updateStatus(shouldKeepListening ? "未检测到语音，继续等待" : "未检测到语音");
        return;
      }
      updateStatus(`识别错误：${error}`);
    };


    recognition.onend = () => {
      setRecognizing(false);
      if (shouldKeepListening) {
        setWaitingGap(true);
        const delay = Math.max(GAP_DEFAULT_MS, nextStartAt - Date.now());
        setTimeout(() => {
          if (!recognition) return;
          try {
            recognition.start();
          } catch (err) {
            isListening = false;
            updateButton();
            setWaitingGap(false);
          }
        }, delay);
        return;
      }
      isListening = false;
      updateButton();
      setWaitingGap(false);
    };





    return recognition;
  }

  function startListening() {
    if (isListening) return;
    if (!SpeechRecognition) {
      updateStatus("当前浏览器不支持语音识别");
      return;
    }
    const rec = ensureRecognition();
    if (!rec) return;
    shouldKeepListening = Boolean(settings.continuousMode);
    isListening = true;
    updateButton();
    updateStatus(shouldKeepListening ? "连续识别中，请说出分数" : "正在聆听，请说出分数");
    setRecognizing(true);
    rec.start();

  }

  function stopListening() {
    if (!isListening || !recognition) return;
    shouldKeepListening = false;
    setRecognizing(false);
    setWaitingGap(false);
    recognition.stop();


  }


  const logoUrl = chrome.runtime.getURL("logo/logo.jpg");
  const container = document.createElement("div");
  container.id = "voice-score-container";
  container.innerHTML = `
    <img id="voice-score-logo" src="${logoUrl}" alt="二维码logo" />
    <button id="voice-score-toggle" type="button">语音打分</button>
    <div id="voice-score-status">点击开始语音输入</div>
    <label id="voice-score-continuous" for="voice-score-continuous-toggle">
      <input id="voice-score-continuous-toggle" type="checkbox" />
      连续语音识别
    </label>
    <div id="voice-score-progress" aria-hidden="true"></div>
  `;


  document.documentElement.appendChild(container);

  const toggleButton = container.querySelector("#voice-score-toggle");
  const statusEl = container.querySelector("#voice-score-status");
  const continuousToggle = container.querySelector("#voice-score-continuous-toggle");


  function updateStatus(text) {
    statusEl.textContent = text;
  }

  function updateButton() {
    toggleButton.textContent = isListening ? "停止识别" : "语音打分";
  }

  function setRecognizing(active) {
    isRecognizing = active;
    container.classList.toggle("is-recognizing", active);
  }

  function setWaitingGap(active) {
    isWaitingGap = active;
    container.classList.toggle("is-waiting-gap", active);
  }




  toggleButton.addEventListener("click", async () => {
    await loadSettings();
    if (isListening) {
      stopListening();
    } else {
      startListening();
    }
  });

  continuousToggle.addEventListener("change", () => {
    const enabled = continuousToggle.checked;
    settings.continuousMode = enabled;
    chrome.storage.sync.set({ continuousMode: enabled });
    if (isListening) {
      shouldKeepListening = enabled;
      updateStatus(enabled ? "连续识别中，请说出分数" : "正在聆听，请说出分数");
    }
  });

  loadSettings().then(() => {
    continuousToggle.checked = Boolean(settings.continuousMode);
  });


  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "sync") {
      for (const key of Object.keys(changes)) {
        settings[key] = changes[key].newValue;
      }
      if (typeof changes.continuousMode !== "undefined") {
        continuousToggle.checked = Boolean(settings.continuousMode);
      }
      if (isListening) {
        shouldKeepListening = Boolean(settings.continuousMode);
        updateStatus(shouldKeepListening ? "连续识别中，请说出分数" : "正在聆听，请说出分数");
      }

    }
  });


})();

