(function() {
  console.log('[VibeVoice] Initializing Intelligent Speech & Polish Engine v50...');

  const NativeSpeechRecognition = window.webkitSpeechRecognition || window.SpeechRecognition;
  if (!NativeSpeechRecognition) {
    console.warn('[VibeVoice] Native SpeechRecognition not available in this browser');
    return;
  }

  window.__vf_speech_state = {
    isListening: false,
    isPolishing: false,
    lastPolishedText: '',
    recognitionInstance: null
  };

  function getComposerTextarea() {
    return document.querySelector('textarea.resize-none') || 
           document.querySelector('textarea[placeholder*="Enter"]') ||
           document.querySelector('textarea.block.w-full') ||
           document.querySelector('textarea');
  }

  function setComposerText(val) {
    const input = getComposerTextarea();
    if (!input) return false;
    try {
      const proto = Object.getPrototypeOf(input);
      const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set ||
                           Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
      if (nativeSetter) {
        nativeSetter.call(input, val);
      } else {
        input.value = val;
      }
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    } catch(err) {
      console.error('[VibeVoice] Failed to set composer text:', err);
      input.value = val;
      return true;
    }
  }

  function showStatusBadge(text, type = 'info', duration = 3000) {
    let badge = document.getElementById('vtm-voice-polish-badge');
    if (!badge) {
      badge = document.createElement('div');
      badge.id = 'vtm-voice-polish-badge';
      badge.style.cssText = `
        position: fixed;
        bottom: 95px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 99999;
        padding: 8px 18px;
        border-radius: 9999px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 13px;
        font-weight: 500;
        letter-spacing: -0.01em;
        box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.5), 0 0 15px rgba(168, 85, 247, 0.2);
        display: flex;
        align-items: center;
        gap: 8px;
        pointer-events: none;
        transition: all 0.25s cubic-bezier(0.16, 1, 0.3, 1);
        opacity: 0;
      `;
      document.body.appendChild(badge);
    }

    if (type === 'polishing') {
      badge.style.background = 'rgba(24, 24, 27, 0.95)';
      badge.style.border = '1px solid rgba(168, 85, 247, 0.4)';
      badge.style.color = '#e9d5ff';
      badge.innerHTML = `<span style="display:inline-block;animation:vtm-spin 1s linear infinite;color:#c084fc;">✦</span> <span>${text}</span>`;
    } else if (type === 'success') {
      badge.style.background = 'rgba(24, 24, 27, 0.95)';
      badge.style.border = '1px solid rgba(34, 197, 94, 0.4)';
      badge.style.color = '#86efac';
      badge.innerHTML = `<span style="color:#22c55e;">✓</span> <span>${text}</span>`;
    } else if (type === 'error') {
      badge.style.background = 'rgba(24, 24, 27, 0.95)';
      badge.style.border = '1px solid rgba(239, 68, 68, 0.4)';
      badge.style.color = '#fca5a5';
      badge.innerHTML = `<span style="color:#ef4444;">✕</span> <span>${text}</span>`;
    }

    badge.style.opacity = '1';
    badge.style.transform = 'translateX(-50%) translateY(0)';

    if (badge._hideTimeout) clearTimeout(badge._hideTimeout);
    if (duration > 0) {
      badge._hideTimeout = setTimeout(() => {
        badge.style.opacity = '0';
        badge.style.transform = 'translateX(-50%) translateY(10px)';
      }, duration);
    }
  }

  function getActiveProjectName() {
    if (window.__vf_detectedProject) return window.__vf_detectedProject;
    try {
      if (window.__vf_U && window.__vf_U.sessions && window.__vf_U.activeSessionId) {
        const s = window.__vf_U.sessions.find(x => x.id === window.__vf_U.activeSessionId);
        if (s) {
          const p = s.path || s.cwd || s.projectPath || s.repo || '';
          if (p) return p.split('/').filter(Boolean).pop();
        }
      }
    } catch(e) {}

    const projEl = document.querySelector('.vtm-project-name') ||
                   document.querySelector('button[title*="проект"]') ||
                   document.querySelector('[data-project-name]');
    if (projEl) {
      const name = projEl.textContent.trim().replace(/^📁\s*/, '');
      if (name) return name;
    }

    return localStorage.getItem('vibecodetm.activeProject') || 'vertex-siam';
  }

  async function runSmartPolish(force = false) {
    if (window.__vf_speech_state.isPolishing) {
      console.log('[VibeVoice] Already polishing, skipping');
      return;
    }

    const textarea = getComposerTextarea();
    if (!textarea) return;

    const rawText = (textarea.value || '').trim();
    if (!rawText || rawText.length < 5) return;
    if (!force && rawText === window.__vf_speech_state.lastPolishedText) return;

    window.__vf_speech_state.isPolishing = true;
    showStatusBadge('Осмысление и знаки препинания (Gemini Flash)...', 'polishing', 0);

    const project = getActiveProjectName();
    console.log('[VibeVoice] Polishing text for project:', project, 'raw:', rawText);

    try {
      const res = await fetch('/api/audio/smart-polish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: rawText, project: project })
      });

      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();

      if (data && data.ok && data.polished) {
        window.__vf_speech_state.lastPolishedText = data.polished;
        setComposerText(data.polished);
        showStatusBadge('Текст осмыслен и расставлены знаки', 'success', 2500);
        console.log('[VibeVoice] Successfully polished:', data.polished);
      } else {
        throw new Error('Invalid response structure');
      }
    } catch(err) {
      console.error('[VibeVoice] Polish failed:', err);
      showStatusBadge('Не удалось обработать (оставлен оригинал)', 'error', 3000);
    } finally {
      window.__vf_speech_state.isPolishing = false;
    }
  }

  window.__vf_run_smart_polish = runSmartPolish;

  class BulletproofSpeechRecognition {
    constructor() {
      this.continuous = true;
      this.interimResults = false;
      this.lang = navigator.language || 'ru-RU';
      this.maxAlternatives = 1;

      this.onresult = null;
      this.onerror = null;
      this.onend = null;
      this.onstart = null;
      this.onaudiostart = null;
      this.onaudioend = null;
      this.onspeechstart = null;
      this.onspeechend = null;
      this.onnomatch = null;

      this._native = null;
      this._isListening = false;
      this._isExplicitStop = false;
      this._restartTimer = null;
      this._sessionRestartCount = 0;
      this._lastEmittedText = '';
      this._lastEmittedTime = 0;
    }

    start() {
      this._isListening = true;
      this._isExplicitStop = false;
      this._sessionRestartCount = 0;
      this._lastEmittedText = '';
      this._lastEmittedTime = 0;
      window.__vf_speech_state.isListening = true;
      window.__vf_speech_state.recognitionInstance = this;
      this._startNative();
    }

    _startNative() {
      if (this._restartTimer) {
        clearTimeout(this._restartTimer);
        this._restartTimer = null;
      }

      if (this._native) {
        try {
          this._native.onend = null;
          this._native.onerror = null;
          this._native.onresult = null;
          this._native.onstart = null;
          this._native.abort();
        } catch(e) {}
        this._native = null;
      }

      try {
        const rec = new NativeSpeechRecognition();
        this._native = rec;
        rec.continuous = this.continuous;
        rec.interimResults = this.interimResults;
        rec.lang = this.lang;
        rec.maxAlternatives = this.maxAlternatives;

        const currentSessionIndices = new Set();

        rec.onstart = (e) => {
          if (this._sessionRestartCount === 0 && typeof this.onstart === 'function') {
            try { this.onstart(e); } catch(err) { console.error(err); }
          }
        };

        rec.onresult = (e) => {
          const results = e.results;
          if (!results || results.length === 0) return;

          const newResultsList = [];
          for (let i = 0; i < results.length; i++) {
            const item = results[i];
            if (!item) continue;

            if (item.isFinal) {
              if (!currentSessionIndices.has(i)) {
                const phrase = (item[0] && item[0].transcript) ? item[0].transcript.trim() : '';
                const now = Date.now();
                if (phrase && (phrase !== this._lastEmittedText || (now - this._lastEmittedTime > 1500))) {
                  currentSessionIndices.add(i);
                  this._lastEmittedText = phrase;
                  this._lastEmittedTime = now;
                  newResultsList.push(item);
                } else if (phrase) {
                  currentSessionIndices.add(i);
                }
              }
            } else if (this.interimResults) {
              newResultsList.push(item);
            }
          }

          if (newResultsList.length === 0) return;

          const syntheticEvent = {
            resultIndex: 0,
            results: {
              length: newResultsList.length,
              item: function(idx) { return newResultsList[idx]; }
            }
          };
          for (let j = 0; j < newResultsList.length; j++) {
            syntheticEvent.results[j] = newResultsList[j];
          }

          if (typeof this.onresult === 'function') {
            try {
              this.onresult(syntheticEvent);
            } catch(err) {
              console.error('[VibeVoice] onresult callback error:', err);
            }
          }
        };

        rec.onerror = (e) => {
          const errName = e && e.error;
          if (errName === 'no-speech') return;
          if (errName === 'aborted' && (this._isExplicitStop || !this._isListening)) return;
          if (errName === 'not-allowed' || errName === 'audio-capture' || errName === 'service-not-allowed') {
            this._isListening = false;
            this._isExplicitStop = true;
            window.__vf_speech_state.isListening = false;
            if (typeof this.onerror === 'function') {
              try { this.onerror(e); } catch(err) { console.error(err); }
            }
            return;
          }
          if (errName === 'network') {
            console.warn('[VibeVoice] Network glitch encountered, auto-recovering...');
            return;
          }
        };

        rec.onend = (e) => {
          if (this._isListening && !this._isExplicitStop) {
            this._sessionRestartCount++;
            this._restartTimer = setTimeout(() => {
              if (this._isListening && !this._isExplicitStop) {
                this._startNative();
              }
            }, 60);
            return;
          }

          this._isListening = false;
          window.__vf_speech_state.isListening = false;

          if (typeof this.onend === 'function') {
            try { this.onend(e || new Event('end')); } catch(err) { console.error(err); }
          }
        };

        rec.start();
      } catch(err) {
        console.error('[VibeVoice] Error initiating native speech recognition:', err);
        if (this._isListening && !this._isExplicitStop) {
          this._restartTimer = setTimeout(() => {
            if (this._isListening && !this._isExplicitStop) {
              this._startNative();
            }
          }, 200);
        } else {
          this._isListening = false;
          window.__vf_speech_state.isListening = false;
          if (typeof this.onend === 'function') {
            try { this.onend(new Event('end')); } catch(e) {}
          }
        }
      }
    }

    stop() {
      console.log('[VibeVoice] Stop called');
      this._isExplicitStop = true;
      this._isListening = false;
      window.__vf_speech_state.isListening = false;

      if (this._restartTimer) {
        clearTimeout(this._restartTimer);
        this._restartTimer = null;
      }
      if (this._native) {
        try {
          this._native.onend = null;
          this._native.onerror = null;
          this._native.onresult = null;
          this._native.stop();
        } catch(e) {}
        this._native = null;
      }
      if (typeof this.onend === 'function') {
        try { this.onend(new Event('end')); } catch(e) {}
      }

      setTimeout(() => {
        runSmartPolish();
      }, 350);
    }

    abort() {
      this._isExplicitStop = true;
      this._isListening = false;
      window.__vf_speech_state.isListening = false;
      if (this._restartTimer) {
        clearTimeout(this._restartTimer);
        this._restartTimer = null;
      }
      if (this._native) {
        try {
          this._native.onend = null;
          this._native.onerror = null;
          this._native.onresult = null;
          this._native.abort();
        } catch(e) {}
        this._native = null;
      }
      if (typeof this.onend === 'function') {
        try { this.onend(new Event('end')); } catch(e) {}
      }
    }
  }

  window.webkitSpeechRecognition = BulletproofSpeechRecognition;
  window.SpeechRecognition = BulletproofSpeechRecognition;
  window.__bulletproof_speech_installed = true;

  if (!document.getElementById('vtm-voice-styles')) {
    const style = document.createElement('style');
    style.id = 'vtm-voice-styles';
    style.textContent = `
      @keyframes vtm-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
      .vtm-btn-ai-polish {
        height: 24px;
        padding: 0 8px;
        font-size: 11px;
        font-weight: 500;
        border-radius: 6px;
        display: inline-flex;
        align-items: center;
        gap: 4px;
        background: rgba(168, 85, 247, 0.12);
        color: #d8b4fe;
        border: 1px solid rgba(168, 85, 247, 0.25);
        cursor: pointer;
        transition: all 0.15s ease;
      }
      .vtm-btn-ai-polish:hover {
        background: rgba(168, 85, 247, 0.22);
        border-color: rgba(168, 85, 247, 0.45);
        color: #f3e8ff;
      }
      .vtm-btn-ai-polish:active {
        transform: scale(0.97);
      }
    `;
    document.head.appendChild(style);
  }

  let lastMicListeningState = false;
  setInterval(() => {
    const micBtn = document.querySelector('button[data-mic]');
    if (micBtn) {
      const isListening = micBtn.getAttribute('data-mic') === 'listening' || micBtn.getAttribute('aria-pressed') === 'true';
      if (lastMicListeningState && !isListening) {
        console.log('[VibeVoice] Detected mic stop via DOM attribute change');
        setTimeout(() => {
          runSmartPolish();
        }, 400);
      }
      lastMicListeningState = isListening;

      const container = micBtn.parentElement;
      if (container && !container.querySelector('.vtm-btn-ai-polish')) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'vtm-btn-ai-polish';
        btn.title = 'Осмыслить текст и расставить знаки (Gemini Flash)';
        btn.innerHTML = '<span>✨</span><span>AI Редактор</span>';
        btn.onclick = (e) => {
          e.preventDefault();
          e.stopPropagation();
          runSmartPolish(true);
        };
        container.insertBefore(btn, micBtn.nextSibling);
      }
    }
  }, 300);

  console.log('[VibeVoice] Intelligent Speech & Polish Engine v50 active.');
})();
