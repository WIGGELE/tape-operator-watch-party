(() => {
  if (globalThis.__tapeWatchPartyLoaded) return;
  globalThis.__tapeWatchPartyLoaded = true;

  let currentVideo = null;
  let applyingRemoteUntil = 0;
  let lastSentAt = 0;
  let seekTimer = null;

  function visibleVideo() {
    const videos = [...document.querySelectorAll("video")];
    const candidates = videos.map(video => {
      const rect = video.getBoundingClientRect();
      const style = getComputedStyle(video);
      const visible = rect.width > 80 && rect.height > 60 &&
        style.display !== "none" && style.visibility !== "hidden" &&
        Number(style.opacity || 1) > 0;
      return { video, area: visible ? rect.width * rect.height : 0 };
    }).filter(x => x.area > 0 && Number.isFinite(x.video.duration));
    candidates.sort((a, b) => b.area - a.area);
    return candidates[0]?.video || null;
  }

  function snapshot() {
    const v = currentVideo || visibleVideo();
    if (!v) return null;
    return {
      time: Number.isFinite(v.currentTime) ? v.currentTime : 0,
      paused: v.paused,
      rate: v.playbackRate || 1
    };
  }

  function emit() {
    if (Date.now() < applyingRemoteUntil) return;
    const state = snapshot();
    if (!state) return;
    chrome.runtime.sendMessage({ type: "PLAYER_EVENT", state }).catch(() => {});
  }

  function emitAfterSeek() {
    clearTimeout(seekTimer);
    // Wait until the browser has committed the final slider position.
    seekTimer = setTimeout(emit, 90);
  }

  function bindVideo(video) {
    if (currentVideo === video) return;
    if (currentVideo) {
      for (const event of ["play", "pause", "seeked", "ratechange"]) {
        currentVideo.removeEventListener(event, event === "seeked" ? emitAfterSeek : emit);
      }
      currentVideo.removeEventListener("seeking", emitAfterSeek);
    }
    currentVideo = video;
    if (!video) return;
    chrome.runtime.sendMessage({ type: "PLAYER_READY" }).catch(() => {});
    for (const event of ["play", "pause", "ratechange"]) {
      video.addEventListener(event, emit);
    }
    video.addEventListener("seeked", emitAfterSeek);
    // Some players implement seeking by repeatedly updating currentTime.
    video.addEventListener("seeking", emitAfterSeek);
  }

  function scan() {
    const next = visibleVideo();
    if (next !== currentVideo) bindVideo(next);
  }

  function apply(state) {
    scan();
    const v = currentVideo;
    if (!v || !state || !Number.isFinite(state.time)) return;

    applyingRemoteUntil = Date.now() + 1200;
    const elapsed = state.paused ? 0 : Math.max(0, (Date.now() - (state.serverTime || Date.now())) / 1000);
    const target = Math.max(0, state.time + elapsed * (state.rate || 1));
    const drift = target - v.currentTime;

    if (Math.abs(drift) > 0.9 && Number.isFinite(v.duration)) {
      try { v.currentTime = Math.min(target, Math.max(0, v.duration - 0.15)); } catch {}
    }

    const targetRate = Number.isFinite(state.rate) ? state.rate : 1;
    if (state.paused) {
      if (!v.paused) v.pause();
      try { v.playbackRate = targetRate; } catch {}
    } else {
      if (Math.abs(drift) <= 0.9 && Math.abs(drift) > 0.12) {
        try { v.playbackRate = targetRate * (drift > 0 ? 1.035 : 0.965); } catch {}
      } else {
        try { v.playbackRate = targetRate; } catch {}
      }
      if (v.paused) {
        const promise = v.play();
        if (promise?.catch) promise.catch(() => {
          chrome.runtime.sendMessage({ type: "PLAYER_BLOCKED" }).catch(() => {});
        });
      }
    }
  }

  chrome.runtime.onMessage.addListener(message => {
    if (message?.type === "WATCH_PARTY_APPLY") apply(message.state);
  });

  // A share link opened in Chrome carries the room and WebSocket address.
  // The host and server must match; this avoids using an invite to connect to an unrelated host.
  if (window.top === window.self && location.pathname === "/join") {
    const params = new URLSearchParams(location.search);
    const room = (params.get("room") || "").toUpperCase();
    const server = params.get("server") || "";
    try {
      const ws = new URL(server);
      const expectedProtocol = location.protocol === "https:" ? "wss:" : "ws:";
      if (/^[A-Z0-9]{4,10}$/.test(room) && ws.host === location.host && ws.protocol === expectedProtocol) {
        chrome.runtime.sendMessage({
          type: "JOIN_INVITE",
          config: { server: ws.href, room, name: "Гость" }
        }).then(response => {
          const box = document.getElementById("invite-status");
          if (box) box.textContent = response?.ok
            ? "Расширение подключается к комнате. Открой значок Watch Party, чтобы проверить статус."
            : (response?.error || "Не удалось подключиться по приглашению.");
        }).catch(() => {});
      }
    } catch {}
  }

  setInterval(() => {
    scan();
    if (!currentVideo || currentVideo.paused) return;
    const now = Date.now();
    if (now - lastSentAt >= 1800) {
      lastSentAt = now;
      emit();
    }
  }, 500);

  scan();
  new MutationObserver(scan).observe(document.documentElement, { childList: true, subtree: true });
})();
