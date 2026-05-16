// Tell background we're ready to receive messages
chrome.runtime.sendMessage({ type: 'offscreen-ready' });

chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (msg.target !== 'offscreen') return false;
  if (msg.action === 'create-blob-url') {
    try {
      var blob = new Blob([msg.buffer], { type: 'application/zip' });
      var url = URL.createObjectURL(blob);
      setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
      sendResponse({ ok: true, url: url });
    } catch (e) {
      sendResponse({ ok: false, error: e.message });
    }
  }
  return true;
});
