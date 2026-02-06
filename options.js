const DEFAULT_SETTINGS = {
  postAction: "enter",
  buttonSelector: "",
  targetSelector: "",
  continuousMode: false
};

const statusEl = document.getElementById("status");
const targetSelectorEl = document.getElementById("targetSelector");
const buttonSelectorEl = document.getElementById("buttonSelector");
const continuousModeEl = document.getElementById("continuousMode");
const saveBtn = document.getElementById("save");

function loadSettings() {
  chrome.storage.sync.get(DEFAULT_SETTINGS, (items) => {
    targetSelectorEl.value = items.targetSelector || "";
    buttonSelectorEl.value = items.buttonSelector || "";
    continuousModeEl.checked = Boolean(items.continuousMode);
    const radio = document.querySelector(`input[name='postAction'][value='${items.postAction}']`);
    if (radio) radio.checked = true;
  });
}

function saveSettings() {
  const postAction = document.querySelector("input[name='postAction']:checked")?.value || "none";
  chrome.storage.sync.set(
    {
      postAction,
      buttonSelector: buttonSelectorEl.value.trim(),
      targetSelector: targetSelectorEl.value.trim(),
      continuousMode: continuousModeEl.checked
    },
    () => {
      statusEl.textContent = "已保存";
      setTimeout(() => {
        statusEl.textContent = "";
      }, 1500);
    }
  );
}


saveBtn.addEventListener("click", saveSettings);

document.addEventListener("DOMContentLoaded", loadSettings);
