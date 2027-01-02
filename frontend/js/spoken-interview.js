document.addEventListener('DOMContentLoaded', () => {
    const element = id => document.getElementById('spoken-' + id);
    if (!element('open')) return;

    const api = '/mock-interview/spoken';
    const SILENCE_PREF_KEY = 'spoken-silence-ms';
    const AVATAR_PREF_KEY = 'spoken-avatar-preset';
    const VALID_AVATARS = new Set(['hannah', 'freya', 'maya', 'off']);
    let avatarPreset = (() => {
        try {
            const saved = localStorage.getItem(AVATAR_PREF_KEY);
            return VALID_AVATARS.has(saved) ? saved : 'hannah';
        } catch { return 'hannah'; }
    })();
    let avatarReady = false;
    const TTS_TIMEOUT_MS = 8000;
    const VALID_SILENCE_MS = new Set([1500, 2000, 2700, 3500]);
    let silenceTimeoutMs = (() => {
        try {
            const saved = Number(localStorage.getItem(SILENCE_PREF_KEY));
            return VALID_SILENCE_MS.has(saved) ? saved : 2700;
        } catch { return 2700; }
    })();
    const RING_CIRCUMFERENCE = 69.12;
    const MAX_RECORDING_SECONDS = 180;
    const MAX_RECORDING_BYTES = 8 * 1024 * 1024;

    let session = null;
    // Strictly separate camera preview and microphone recording streams
    // so camera toggle or video-only permissions can never break MediaRecorder.
    let cameraStream = null;
    let boundVideoTrackId = '';
    let micStream = null;
    let recorder = null;
    let activeMimeType = '';
    let audio = null;
    let audioURL = null;
    let questionAudio = null;
    let questionAudioPromise = null;
    let questionAudioKey = '';
    let lastReportData = null;
    let lastSttMs = null;
    let lastAiMs = null;
    let lastTtsMs = null;
    let recordingBlob = null;
    let duration = 0;
    let timer = null;
    let recordingStarted = 0;
    let vadTimer = null;
    let vadContext = null;
    let speechRecognition = null;
    let interimCaption = '';
    let autoRecordTimer = null;
    let speechKeepAlive = null;
    let speechWatchdog = null;
    let busy = false;
    let cameraBusy = false;
    let micBusy = false;
    let generation = 0;
    let proctoredActive = false;
    let suppressBlurGuard = false;
    let integrityWarnings = 0;
    let lastViolationAt = 0;
    let ignoreNextRecorderResult = false;
    let lastCoachingHint = '';
    let transcriptTurns = [];
    let requestController = new AbortController();

    const account = getUser();
    const storageKey = 'spoken-interview:' + (account?.id || account?.email || 'current-user');

    const STAGE_CRITERIA = {
        '3': [
            'Stage 1: Domain / Role Opener (Clarity & Relevance)',
            'Stage 2: Trade-offs & Edge Cases (Technical Reasoning & Evidence)',
            'Stage 3: Debugging / Ownership Probe (Specific Evidence)'
        ],
        '5': [
            'Stage 1: Domain / Project Opener (Clarity & Relevance)',
            'Stage 2: Core Internals & Mechanics (Technical Reasoning)',
            'Stage 3: Architecture & Complexity Trade-offs (Reasoning & Evidence)',
            'Stage 4: Failure Modes & Edge Cases (Specific Evidence)',
            'Stage 5: Ownership & Behavioral Follow-up (Clarity & Evidence)'
        ],
        '8': [
            'Stage 1: Background & Role Opener (Clarity & Relevance)',
            'Stage 2–3: Core Domain Internals & Implementation Deep-Dive',
            'Stage 4–5: Architecture Scaling & Algorithmic Complexity Reasoning',
            'Stage 6: Production Failure / Debugging Scenario',
            'Stage 7–8: Collaboration (STAR) & Design Critique Reflection'
        ]
    };

    const TRACK_SUMMARY = {
        technical: 'Drills domain concepts, architecture choices, edge cases, and failure modes unique to your chosen domain.',
        project: 'Probes your own systems, bottlenecks, personal ownership, metrics, and trade-offs.',
        coding: 'Walks aloud through problem decomposition, brute-force vs optimal Big-O complexity, and edge cases.',
        behavioral: 'Explores STAR ownership, technical disagreement, production mistakes, and delivery clarity.',
        hr: 'Evaluates motivation, adaptability, conflict resolution, and teamwork values in plain language.',
        communication: 'Coaches clear structure, crispness, simple plain-English explanations, and direct ownership.',
        panel: 'Simulates a full placement loop blending project defense, domain depth, problem-solving, and STAR.'
    };

    const logError = (scope, err) => {
        console.error(`[spoken-interview] ${scope}`, err);
    };

    const formatErr = (err) => {
        if (!err) return 'Unknown error';
        if (err.name && err.message) return `${err.name}: ${err.message}`;
        return err.message || String(err);
    };

    const show = (id, visible) => element(id)?.classList.toggle('hidden', !visible);

    const textNode = (tag, text, className = '') => {
        const node = document.createElement(tag);
        node.textContent = text;
        if (className) node.className = className;
        return node;
    };

    const setStatus = (text, isError = false) => {
        const msg = text || '';
        const inSession = !element('session')?.classList.contains('hidden');
        const setupEl = element('setup-status');
        const roomEl = element('status');
        const roomText = element('status-text');

        if (setupEl) {
            setupEl.textContent = inSession ? '' : msg;
            setupEl.hidden = inSession || !msg;
            setupEl.classList.toggle('is-error', Boolean(!inSession && isError && msg));
        }
        if (roomEl) {
            if (roomText) roomText.textContent = inSession ? msg : '';
            else roomEl.textContent = inSession ? msg : '';
            roomEl.hidden = !inSession || !msg;
            roomEl.classList.toggle('is-error', Boolean(inSession && isError && msg));
        }
    };

    const setSubtitle = (tag, text) => {
        const tagEl = element('subtitle-tag');
        const txtEl = element('subtitle-text');
        const barEl = element('subtitle-bar');
        if (tagEl && tagEl.textContent !== tag) tagEl.textContent = tag;
        if (txtEl && txtEl.textContent !== text) txtEl.textContent = text;
        if (barEl) barEl.scrollTop = barEl.scrollHeight;
    };

    const setSilenceRing = (progress01, label = 'Done Speaking') => {
        const fg = element('silence-ring-fg');
        if (fg) {
            const clamped = Math.max(0, Math.min(1, progress01));
            fg.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - clamped));
        }
        const labelEl = element('stop-label');
        if (labelEl) labelEl.textContent = label;
    };

    const setWaveform = (level01, mode = 'idle') => {
        const wrap = element('waveform');
        if (!wrap) return;
        wrap.classList.toggle('is-speaking', mode === 'speaking');
        wrap.classList.toggle('is-listening', mode === 'listening');
        const bars = wrap.querySelectorAll('span');
        const base = Math.max(0, Math.min(1, level01));
        const now = performance.now() / 160;
        bars.forEach((bar, idx) => {
            const shape = mode === 'idle'
                ? 0.08
                : Math.max(0.14, base * (0.55 + 0.45 * Math.abs(Math.sin(now + idx * 0.9))));
            bar.style.height = `${Math.round(5 + shape * 21)}px`;
        });
    };

    const setOrbState = (state) => {
        const orb = element('presence-orb');
        const stateEl = element('ai-state');
        const recordBtn = element('record');
        const recordLbl = element('record-label');
        if (orb) {
            orb.classList.toggle('is-speaking', state === 'speaking');
            orb.classList.toggle('is-listening', state === 'listening');
        }
        if (recordBtn) recordBtn.classList.toggle('is-listening', state === 'listening');
        if (recordLbl) {
            recordLbl.textContent = state === 'listening' ? 'Listening…' : (state === 'processing' ? 'Thinking…' : 'Mic on');
        }
        if (stateEl) {
            if (state === 'speaking') stateEl.textContent = 'Speaking question…';
            else if (state === 'listening') stateEl.textContent = 'Listening to your answer…';
            else if (state === 'processing') stateEl.textContent = 'Transcribing & thinking…';
            else stateEl.textContent = 'Ready';
        }
        if (state === 'speaking') setWaveform(0.65, 'speaking');
        else if (state === 'idle' || state === 'processing') setWaveform(0, 'idle');
        if (avatarReady && state !== 'speaking') {
            window.InterviewerAvatar?.setStatus?.(state === 'processing' ? 'thinking' : 'listening');
        }
    };

    function syncAvatarUI() {
        const stage = element('video-stage');
        const tile = element('ai-avatar-tile');
        const badge = element('ai-avatar-badge');
        const toggleBtn = element('avatar-toggle');
        const info = window.InterviewerAvatar?.presetInfo?.(avatarPreset) || null;
        const active3d = Boolean(info && avatarPreset !== 'off');
        if (stage) stage.classList.toggle('has-3d-avatar', active3d && avatarReady);
        if (tile) tile.hidden = !(active3d && avatarReady);
        if (badge && info) badge.textContent = `${info.label} · 3D AI interviewer`;
        if (toggleBtn) {
            toggleBtn.textContent = avatarReady ? '3D on' : '3D off';
            toggleBtn.setAttribute('aria-pressed', String(avatarReady));
        }
    }

    async function ensureAvatarMounted() {
        const stage = element('ai-avatar-stage');
        const tile = element('ai-avatar-tile');
        const loading = element('ai-avatar-loading');
        const videoStage = element('video-stage');
        const info = window.InterviewerAvatar?.presetInfo?.(avatarPreset) || null;
        if (!stage || !info || avatarPreset === 'off') {
            avatarReady = false;
            window.InterviewerAvatar?.dispose?.();
            syncAvatarUI();
            return false;
        }
        if (tile) tile.hidden = false;
        if (videoStage) videoStage.classList.add('has-3d-avatar');
        if (loading) {
            loading.textContent = `Loading ${info.label} (3D)…`;
            loading.hidden = false;
        }
        const ok = await window.InterviewerAvatar.mount(stage, avatarPreset, {
            onLoading: msg => { if (loading) { loading.textContent = msg; loading.hidden = false; } },
            onReady: () => { if (loading) loading.hidden = true; },
            onError: err => {
                logError('3D interviewer unavailable, falling back to audio orb', err);
                if (loading) loading.hidden = true;
                avatarReady = false;
                syncAvatarUI();
                setStatus('3D interviewer unavailable here — continuing with audio orb.');
            },
        });
        avatarReady = Boolean(ok);
        if (loading) loading.hidden = true;
        syncAvatarUI();
        return avatarReady;
    }

    const isExamMode = () => Boolean(session ? session.proctored : element('proctor-mode')?.value === 'exam');

    function syncModePickerUI(modeValue) {
        const value = modeValue === 'exam' ? 'exam' : 'practice';
        if (element('proctor-mode')) element('proctor-mode').value = value;
        document.querySelectorAll('.spoken-mode-option').forEach(btn => {
            const selected = btn.getAttribute('data-mode-choice') === value;
            btn.classList.toggle('is-selected', selected);
            btn.setAttribute('aria-checked', String(selected));
        });
        const startBtn = element('start');
        if (startBtn) {
            startBtn.textContent = value === 'exam' ? 'Start Formal Interview' : 'Start Practice Mode';
        }
        renderCriteriaPreview();
    }

    function updateModeControls() {
        const exam = isExamMode();
        const badge = element('proctor-badge');
        if (badge) {
            badge.classList.toggle('is-formal', exam);
            badge.classList.toggle('has-warnings', exam && integrityWarnings > 0);
            badge.textContent = exam
                ? `Formal · ${integrityWarnings}/3 warnings`
                : 'Practice mode';
        }
        show('replay', !exam);
        show('hint-btn', !exam && Boolean(lastCoachingHint));
        if (exam) {
            show('hint-card', false);
        }
        const offSub = element('camera-off-sub');
        if (offSub) {
            offSub.textContent = exam
                ? 'Formal mode expects camera on. Turn camera on below.'
                : 'Audio-only Practice mode. Microphone stays active.';
        }
    }

    function appendTranscriptTurn(role, text) {
        const clean = String(text || '').trim();
        if (!clean) return;
        transcriptTurns.push({ role, text: clean });
        const log = element('transcript-log');
        if (!log) return;
        log.querySelector('.vc-transcript-empty')?.remove();
        const item = textNode('div', '', `vc-turn-item ${role === 'user' ? 'is-user' : 'is-ai'}`);
        item.append(
            textNode('span', role === 'user' ? 'You (transcribed)' : 'AI Interviewer', 'vc-turn-role'),
            textNode('p', clean)
        );
        log.appendChild(item);
        log.scrollTop = log.scrollHeight;
    }

    function resetTranscriptLog() {
        transcriptTurns = [];
        interimCaption = '';
        const log = element('transcript-log');
        if (log) {
            log.replaceChildren(textNode('p', 'Transcript turns appear automatically after each spoken answer.', 'vc-transcript-empty'));
        }
        show('live-interim-wrap', false);
        if (element('live-interim')) element('live-interim').textContent = '';
    }

    function enterImmersiveMode(enableProctoring = isExamMode()) {
        proctoredActive = Boolean(enableProctoring);
        document.body.classList.add('spoken-immersive-active');
        element('session')?.classList.add('spoken-immersive');
        updateModeControls();
        ensureAvatarMounted().catch(() => null);
        if (proctoredActive) {
            const target = element('studio') || document.documentElement;
            if (target?.requestFullscreen && !document.fullscreenElement) {
                target.requestFullscreen().catch(err => {
                    logError('requestFullscreen failed', err);
                    setStatus(`Fullscreen blocked (${formatErr(err)}). Click the stage to enable fullscreen for Formal mode.`, true);
                });
            }
        }
    }

    function exitImmersiveMode() {
        proctoredActive = false;
        show('proctor-gate', false);
        document.body.classList.remove('spoken-immersive-active');
        element('session')?.classList.remove('spoken-immersive');
        element('transcript-drawer')?.classList.add('hidden');
        element('stage-grid')?.classList.remove('has-drawer');
        avatarReady = false;
        window.InterviewerAvatar?.dispose?.();
        syncAvatarUI();
        if (document.fullscreenElement && document.exitFullscreen) {
            document.exitFullscreen().catch(() => null);
        }
    }

    function warmUpSpeechAndAudio() {
        try {
            if (!audio) audio = new Audio();
            audio.muted = false;
        } catch (err) {
            logError('Audio warmup failed', err);
        }
        try {
            if (typeof window !== 'undefined' && window.speechSynthesis && typeof SpeechSynthesisUtterance !== 'undefined') {
                const warm = new SpeechSynthesisUtterance('');
                warm.volume = 0;
                window.speechSynthesis.speak(warm);
            }
        } catch (err) {
            logError('speechSynthesis warmup failed', err);
        }
    }

    function renderCriteriaPreview() {
        const box = element('criteria-box');
        if (!box) return;
        const count = element('count')?.value || '5';
        const track = element('type')?.value || 'technical';
        const exam = element('proctor-mode')?.value === 'exam';
        const stages = STAGE_CRITERIA[count] || STAGE_CRITERIA['5'];
        box.replaceChildren();
        box.appendChild(textNode(
            'strong',
            `${exam ? 'Formal Interview' : 'Practice Mode'} · ${count} stages · Hands-free auto turn-taking`
        ));
        box.appendChild(textNode('p', TRACK_SUMMARY[track] || ''));
        const list = document.createElement('ul');
        stages.forEach(item => list.appendChild(textNode('li', item)));
        box.appendChild(list);
    }

    async function call(path, body, options = {}) {
        const response = await authFetch(api + path, {
            method: body === undefined ? 'GET' : 'POST',
            body,
            signal: requestController.signal,
            ...options
        });
        if (!response.ok) {
            const data = await response.json().catch(() => ({}));
            throw new Error(typeof data.detail === 'string' ? data.detail : `Request failed (HTTP ${response.status}).`);
        }
        return response;
    }

    async function loadSavedSessions() {
        const recent = await (await call('/sessions')).json();
        const saved = sessionStorage.getItem(storageKey);
        const selectEl = element('saved');
        if (!selectEl) return;
        selectEl.replaceChildren(textNode('option', 'Select a saved session'));
        selectEl.firstChild.value = '';
        recent.forEach(item => {
            const opt = textNode('option', `${item.domain} · ${item.proctored ? 'Formal' : 'Practice'} · ${item.status} · ${new Date(item.created_at).toLocaleDateString()}`);
            opt.value = item.session_id;
            selectEl.appendChild(opt);
        });
        if (recent.some(item => item.session_id === saved)) selectEl.value = saved;
        show('resume', recent.length > 0);
        show('delete-saved', recent.length > 0);
    }

    function refreshButtons() {
        const recording = recorder?.state === 'recording';
        if (element('record')) element('record').disabled = busy || recording || !session || session.status !== 'active';
        if (element('stop')) element('stop').disabled = !recording;
        if (element('replay')) element('replay').disabled = busy || recording || isExamMode();
        if (element('end')) element('end').disabled = busy;
        if (element('start')) element('start').disabled = busy;
        if (element('resume')) element('resume').disabled = busy;
        if (element('preview')) element('preview').disabled = busy;
        show('hint-btn', !isExamMode() && Boolean(lastCoachingHint));
    }

    function stopSpeechRecognition() {
        if (speechRecognition) {
            const rec = speechRecognition;
            speechRecognition = null;
            try {
                rec.onresult = null;
                rec.onerror = null;
                rec.onend = null;
                rec.stop();
            } catch (err) {
                logError('SpeechRecognition stop failed', err);
            }
        }
        show('live-interim-wrap', false);
    }

    function startSpeechRecognition(current) {
        stopSpeechRecognition();
        const SR = typeof window !== 'undefined' ? (window.SpeechRecognition || window.webkitSpeechRecognition) : null;
        if (!SR) return;
        try {
            const rec = new SR();
            rec.lang = 'en-US';
            rec.continuous = true;
            rec.interimResults = true;
            let finalText = '';
            rec.onresult = (event) => {
                if (current !== generation) return;
                let interim = '';
                for (let i = event.resultIndex; i < event.results.length; i++) {
                    const phrase = event.results[i][0]?.transcript || '';
                    if (event.results[i].isFinal) finalText += phrase + ' ';
                    else interim += phrase;
                }
                interimCaption = (finalText + interim).trim();
                if (interimCaption) {
                    setSubtitle('CAPTION', interimCaption);
                    const interimWrap = element('live-interim-wrap');
                    const interimEl = element('live-interim');
                    if (interimWrap && interimWrap.classList.contains('hidden')) {
                        interimWrap.classList.remove('hidden');
                    }
                    if (interimEl && interimEl.textContent !== interimCaption) {
                        interimEl.textContent = interimCaption;
                    }
                    if (interimWrap) interimWrap.scrollTop = interimWrap.scrollHeight;
                }
            };
            rec.onerror = (event) => {
                // Non-fatal: Whisper backend STT remains authoritative. Log explicitly.
                logError('SpeechRecognition interim caption error', event?.error || event);
            };
            rec.onend = () => {
                if (speechRecognition === rec) speechRecognition = null;
            };
            rec.start();
            speechRecognition = rec;
        } catch (err) {
            logError('SpeechRecognition init failed', err);
            // Non-blocking warning in console only; Whisper STT handles transcription.
        }
    }

    function stopSilenceMonitor() {
        if (vadTimer) { clearInterval(vadTimer); vadTimer = null; }
        if (vadContext) {
            const ctx = vadContext;
            vadContext = null;
            try { ctx.close(); } catch (err) { logError('AudioContext close failed', err); }
        }
        setSilenceRing(0, 'Done Speaking');
    }

    function clearAutoRecordTimer() {
        if (autoRecordTimer) { clearTimeout(autoRecordTimer); autoRecordTimer = null; }
    }

    function clearSpeechTimers() {
        if (speechKeepAlive) { clearInterval(speechKeepAlive); speechKeepAlive = null; }
        if (speechWatchdog) { clearTimeout(speechWatchdog); speechWatchdog = null; }
    }

    function stopPlayback() {
        clearAutoRecordTimer();
        clearSpeechTimers();
        setOrbState('idle');
        window.InterviewerAvatar?.stopSpeaking?.();
        if (audio) {
            audio.onended = null;
            audio.onerror = null;
            audio.pause();
            audio.removeAttribute('src');
            audio.load?.();
        }
        if (audioURL) { URL.revokeObjectURL(audioURL); audioURL = null; }
        if (typeof window !== 'undefined' && window.speechSynthesis) {
            try { window.speechSynthesis.cancel(); } catch (err) { logError('speechSynthesis cancel failed', err); }
        }
    }

    function syncVideoElement() {
        const videoTracks = cameraStream?.getVideoTracks().filter(t => t.readyState === 'live') || [];
        const hasVideo = videoTracks.length > 0;
        const nextTrackId = hasVideo ? (videoTracks[0].id || 'live') : '';
        const vidEl = element('video');
        if (vidEl && boundVideoTrackId !== nextTrackId) {
            const nextStream = hasVideo ? cameraStream : null;
            if (vidEl.srcObject !== nextStream) {
                vidEl.srcObject = nextStream;
            }
            boundVideoTrackId = nextTrackId;
        }
        const placeholder = element('camera-placeholder');
        if (placeholder) placeholder.classList.toggle('hidden', hasVideo);
        const toggleBtn = element('camera-toggle');
        const nextLabel = hasVideo ? 'Camera off' : 'Camera on';
        if (toggleBtn && toggleBtn.textContent !== nextLabel) {
            toggleBtn.textContent = nextLabel;
        }
    }

    function stopCameraStream() {
        if (cameraStream) {
            cameraStream.getTracks().forEach(track => {
                try { track.stop(); } catch (err) { logError('camera track stop failed', err); }
            });
            cameraStream = null;
        }
        syncVideoElement();
    }

    function stopMicRecordingOnly() {
        clearAutoRecordTimer();
        stopSilenceMonitor();
        stopSpeechRecognition();
        if (timer) { clearInterval(timer); timer = null; }
        if (recorder?.state === 'recording') {
            ignoreNextRecorderResult = true;
            recorder.onstop = null;
            try { recorder.stop(); } catch (err) { logError('recorder stop failed', err); }
        }
        recorder = null;
    }

    function stopMicStream() {
        stopMicRecordingOnly();
        if (micStream) {
            micStream.getTracks().forEach(track => {
                try { track.stop(); } catch (err) { logError('mic track stop failed', err); }
            });
            micStream = null;
        }
        if (element('timer')) element('timer').textContent = 'Ready';
        setWaveform(0, 'idle');
    }

    function stopDevices() {
        stopMicStream();
        stopCameraStream();
        stopPlayback();
        refreshButtons();
    }

    function cancelWork() {
        generation += 1;
        requestController.abort();
        requestController = new AbortController();
        busy = false;
        stopDevices();
    }

    async function acquireMicStream(current) {
        if (micStream?.getAudioTracks().some(t => t.readyState === 'live')) {
            return micStream;
        }
        if (!navigator.mediaDevices?.getUserMedia || !window.isSecureContext) {
            const msg = 'Microphone capture requires HTTPS or localhost.';
            logError('acquireMicStream insecure context', msg);
            setStatus(msg, true);
            return null;
        }
        if (micBusy) return null;
        micBusy = true;
        suppressBlurGuard = true;
        try {
            let media;
            try {
                media = await navigator.mediaDevices.getUserMedia({
                    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
                    video: false
                });
            } catch (constraintErr) {
                logError('getUserMedia audio constraints failed, retrying { audio: true }', constraintErr);
                media = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
            }
            if (current !== generation) {
                media.getTracks().forEach(t => t.stop());
                return null;
            }
            const audioTracks = media.getAudioTracks();
            if (!audioTracks.length || audioTracks[0].readyState !== 'live') {
                media.getTracks().forEach(t => t.stop());
                throw new Error('No live audio track was returned by the browser.');
            }
            // Strip any accidental non-audio tracks so micStream is guaranteed audio-only
            media.getVideoTracks().forEach(t => t.stop());
            micStream = new MediaStream(audioTracks);
            audioTracks.forEach(track => {
                track.enabled = true;
                track.addEventListener('ended', () => {
                    if (micStream && micStream.getAudioTracks().includes(track)) {
                        logError('Microphone track ended unexpectedly', track.label || 'audio');
                        stopMicStream();
                        setStatus('Microphone disconnected. Click Mic on to reconnect.', true);
                        refreshButtons();
                    }
                });
            });
            return micStream;
        } catch (err) {
            logError('acquireMicStream failed', err);
            setStatus(`Microphone error — ${formatErr(err)}. Check browser mic permissions and click Mic on.`, true);
            return null;
        } finally {
            micBusy = false;
            setTimeout(() => { suppressBlurGuard = false; }, 350);
        }
    }

    async function acquireCameraStream(current) {
        if (!navigator.mediaDevices?.getUserMedia || !window.isSecureContext) {
            const msg = 'Camera preview requires HTTPS or localhost.';
            logError('acquireCameraStream insecure context', msg);
            setStatus(msg, true);
            return false;
        }
        if (cameraBusy) return false;
        cameraBusy = true;
        suppressBlurGuard = true;
        const btn = element('camera-toggle');
        if (btn) { btn.disabled = true; btn.textContent = 'Starting camera…'; }
        try {
            const camMedia = await navigator.mediaDevices.getUserMedia({
                video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
                audio: false
            });
            if (current !== generation) {
                camMedia.getTracks().forEach(t => t.stop());
                return false;
            }
            stopCameraStream();
            const videoTracks = camMedia.getVideoTracks();
            camMedia.getAudioTracks().forEach(t => t.stop());
            if (!videoTracks.length) {
                throw new Error('No live video track returned.');
            }
            cameraStream = new MediaStream(videoTracks);
            syncVideoElement();
            if (element('camera')) element('camera').checked = true;
            return true;
        } catch (err) {
            logError('acquireCameraStream failed', err);
            syncVideoElement();
            if (element('camera')) element('camera').checked = false;
            setStatus(
                isExamMode()
                    ? `Camera unavailable (${formatErr(err)}). Voice continues, or enable camera permissions.`
                    : `Camera unavailable (${formatErr(err)}). Continuing audio-only in Practice mode.`,
                isExamMode()
            );
            return false;
        } finally {
            cameraBusy = false;
            if (btn) btn.disabled = false;
            setTimeout(() => { suppressBlurGuard = false; }, 350);
        }
    }

    async function connectDevices(current) {
        if (!element('consent').checked) {
            setStatus('Read and accept the audio/transcript notice before enabling devices.', true);
            return;
        }
        const wantsCamera = isExamMode() || Boolean(element('camera')?.checked);
        // Acquire microphone FIRST and independently so camera issues never block recording.
        const mic = await acquireMicStream(current);
        if (wantsCamera) {
            await acquireCameraStream(current);
        } else {
            syncVideoElement();
        }
        if (mic) {
            setStatus(wantsCamera && cameraStream ? 'Devices ready. Local camera mirror active.' : 'Microphone ready.');
        }
        refreshButtons();
    }

    function scheduleAutoNextTurn(current) {
        clearAutoRecordTimer();
        if (current !== generation || !session || session.status !== 'active') return;
        if (proctoredActive && !element('proctor-gate')?.classList.contains('hidden')) return;
        setSubtitle('READY', 'Opening microphone automatically…');
        autoRecordTimer = setTimeout(() => {
            autoRecordTimer = null;
            if (current === generation && !busy && session?.status === 'active' && recorder?.state !== 'recording') {
                record();
            }
        }, 320);
    }

    function speakWithBrowserFallback(text, current, note = '', onFinished = null) {
        if (current !== generation || typeof window === 'undefined' || !window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') {
            return false;
        }
        try {
            window.speechSynthesis.cancel();
            const spokenStr = String(text || '').trim();
            if (!spokenStr) return false;

            const startSpeaking = () => {
                if (current !== generation) return;
                const utterance = new SpeechSynthesisUtterance(spokenStr);
                utterance.lang = 'en-US';
                utterance.rate = 1.02;
                const voices = window.speechSynthesis.getVoices?.() || [];
                const english = voices.find(v => /^en/i.test(v.lang));
                if (english) utterance.voice = english;

                let completed = false;
                const completeOnce = () => {
                    if (completed || current !== generation) return;
                    completed = true;
                    clearSpeechTimers();
                    setOrbState('idle');
                    if (onFinished) onFinished();
                };
                utterance.onend = completeOnce;
                utterance.onerror = (ev) => {
                    logError('speechSynthesis utterance error', ev?.error || ev);
                    completeOnce();
                };
                const words = Math.max(4, spokenStr.split(/\s+/).length);
                speechKeepAlive = setInterval(() => {
                    try {
                        if (window.speechSynthesis.speaking) window.speechSynthesis.resume();
                        else if (!window.speechSynthesis.pending) completeOnce();
                    } catch (err) {
                        logError('speechSynthesis keepAlive error', err);
                    }
                }, 1200);
                speechWatchdog = setTimeout(completeOnce, Math.min(24000, Math.max(4500, words * 450 + 2500)));

                setOrbState('speaking');
                setSubtitle('AI', spokenStr);
                window.speechSynthesis.speak(utterance);
                setStatus(note || 'Interviewer speaking…');
            };

            const existingVoices = window.speechSynthesis.getVoices?.() || [];
            if (!existingVoices.length && typeof window.speechSynthesis.addEventListener === 'function') {
                const onVoices = () => {
                    window.speechSynthesis.removeEventListener('voiceschanged', onVoices);
                    startSpeaking();
                };
                window.speechSynthesis.addEventListener('voiceschanged', onVoices, { once: true });
                setTimeout(() => {
                    window.speechSynthesis.removeEventListener('voiceschanged', onVoices);
                    if (current === generation && !speechKeepAlive) startSpeaking();
                }, 300);
            } else {
                startSpeaking();
            }
            return true;
        } catch (err) {
            logError('speakWithBrowserFallback failed', err);
            setStatus(`Browser speech failed (${formatErr(err)}). Read the question and speak.`, true);
            return false;
        }
    }

    async function playBlob(blob, current, onFinished = null) {
        if (current !== generation) return;
        clearAutoRecordTimer();
        clearSpeechTimers();
        if (!audio) audio = new Audio();
        audio.onended = null;
        audio.onerror = null;
        audio.pause();
        if (audioURL) URL.revokeObjectURL(audioURL);
        audioURL = URL.createObjectURL(blob);
        audio.src = audioURL;

        let completed = false;
        const completeOnce = () => {
            if (completed || current !== generation) return;
            completed = true;
            clearSpeechTimers();
            setOrbState('idle');
            if (onFinished) onFinished();
        };
        audio.onended = completeOnce;
        audio.onerror = (err) => {
            logError('audio element playback error', err);
            completeOnce();
        };
        setOrbState('speaking');
        if (avatarReady && window.InterviewerAvatar?.isMounted?.()) {
            try {
                speechWatchdog = setTimeout(completeOnce, 28000);
                await window.InterviewerAvatar.speak(blob);
                completeOnce();
                return;
            } catch (err) {
                logError('3D avatar lip-sync playback failed, falling back to audio element', err);
                clearSpeechTimers();
            }
        }
        await audio.play();
        const estMs = Number.isFinite(audio.duration) && audio.duration > 0 ? (audio.duration * 1000 + 1800) : 20000;
        speechWatchdog = setTimeout(completeOnce, Math.min(28000, Math.max(5000, estMs)));
    }

    function formatMs(ms) {
        if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—';
        return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
    }

    function updateLatencyNote() {
        const el = element('latency-note');
        if (!el) return;
        const parts = [];
        if (lastSttMs !== null) parts.push(`STT ${formatMs(lastSttMs)}`);
        if (lastAiMs !== null) parts.push(`AI ${formatMs(lastAiMs)}`);
        if (lastTtsMs !== null) parts.push(`TTS ${formatMs(lastTtsMs)}`);
        el.textContent = parts.length ? parts.join(' · ') : 'Turn latency appears after your first answer.';
    }

    function prefetchQuestionAudio(targetSession) {
        if (!targetSession || targetSession.status !== 'active' || !targetSession.session_id) return null;
        const key = `${targetSession.session_id}:${targetSession.question_number}`;
        if (questionAudio && questionAudioKey === key) return Promise.resolve(questionAudio);
        if (questionAudioPromise && questionAudioKey === key) return questionAudioPromise;
        questionAudioKey = key;
        const started = performance.now();
        questionAudioPromise = call('/speech', {
            session_id: targetSession.session_id,
            question_number: targetSession.question_number,
        })
            .then(async (response) => {
                if (!response.headers.get('content-type')?.includes('audio/')) {
                    throw new Error('Speech endpoint did not return playable audio.');
                }
                const blob = await response.blob();
                if (questionAudioKey === key) {
                    questionAudio = blob;
                    lastTtsMs = performance.now() - started;
                    updateLatencyNote();
                }
                return blob;
            })
            .catch((err) => {
                if (questionAudioKey === key) questionAudioPromise = null;
                throw err;
            });
        return questionAudioPromise;
    }

    async function speakQuestion() {
        if (!session || busy || recorder?.state === 'recording') return;
        const current = generation;
        busy = true;
        refreshButtons();
        setOrbState('processing');
        setSubtitle('AI', session.question);
        setStatus('Interviewer preparing voice…');
        const fullLine = session.reaction ? `${session.reaction} ${session.question}` : session.question;

        let finishedTriggered = false;
        const finishTurn = () => {
            if (finishedTriggered || current !== generation) return;
            finishedTriggered = true;
            busy = false;
            refreshButtons();
            scheduleAutoNextTurn(current);
        };

        try {
            const key = `${session.session_id}:${session.question_number}`;
            if (!questionAudio || questionAudioKey !== key) {
                const fetchPromise = prefetchQuestionAudio(session);
                let timerId = null;
                const timeoutPromise = new Promise((_, reject) => {
                    timerId = setTimeout(() => reject(new Error('Voice synthesis took over 8s; switching to browser speech')), TTS_TIMEOUT_MS);
                });
                try {
                    questionAudio = await Promise.race([fetchPromise, timeoutPromise]);
                } finally {
                    if (timerId) clearTimeout(timerId);
                }
            }
            if (current !== generation) return;
            await playBlob(questionAudio, current, finishTurn);
            if (current === generation && !finishedTriggered) setStatus('Interviewer speaking…');
        } catch (err) {
            if (current !== generation) return;
            logError('speakQuestion failed, using browser fallback', err);
            const spokeFallback = speakWithBrowserFallback(
                fullLine,
                current,
                `Using browser speech (${formatErr(err)}).`,
                finishTurn
            );
            if (!spokeFallback) {
                setStatus(`Voice playback unavailable (${formatErr(err)}). Read the question and speak.`, true);
                busy = false;
                refreshButtons();
                scheduleAutoNextTurn(current);
            }
        }
    }

    function renderQuestion(data) {
        const nextKey = `${data.session_id}:${data.question_number}`;
        session = data;
        sessionStorage.setItem(storageKey, data.session_id);
        if (questionAudioKey !== nextKey) {
            questionAudio = null;
            questionAudioPromise = null;
            questionAudioKey = '';
        }
        recordingBlob = null;
        duration = 0;
        interimCaption = '';

        element('question').textContent = data.question;
        const reactionEl = element('reaction');
        if (reactionEl) {
            const reaction = (data.reaction || '').trim();
            reactionEl.textContent = reaction ? `Note: ${reaction}` : '';
            reactionEl.classList.toggle('hidden', !reaction);
        }
        element('progress').textContent = `Question ${data.question_number} of ${data.total_questions}`;
        const stageEl = element('stage-badge');
        if (stageEl) {
            stageEl.textContent = `${data.stage_label || 'Interview turn'} · ${data.stage_criteria || ''}`.replace(/ · $/, '');
        }
        const voiceName = data.voice ? data.voice[0].toUpperCase() + data.voice.slice(1) : 'AI';
        element('interviewer-label').textContent = `${voiceName} / AI interviewer`;
        element('timer').textContent = 'Listening soon…';

        appendTranscriptTurn('ai', data.reaction ? `${data.reaction} ${data.question}` : data.question);

        if (data.coaching_hint && !isExamMode()) {
            lastCoachingHint = data.coaching_hint;
            if (element('hint-text')) element('hint-text').textContent = data.coaching_hint;
        } else if (isExamMode()) {
            lastCoachingHint = '';
            show('hint-card', false);
        }

        show('setup', false);
        show('session', true);
        show('report', false);
        show('retry-transcript', false);
        show('retry-submit', false);
        updateModeControls();
        refreshButtons();
    }

    let pendingAnswerText = '';

    async function submitTranscribedAnswer(answerText) {
        const clean = String(answerText || pendingAnswerText || '').trim();
        if (busy || !session || recorder?.state === 'recording') return;
        if (!clean) {
            setStatus('No speech transcript was captured. Click Mic on and speak clearly.', true);
            return;
        }
        pendingAnswerText = clean;
        stopPlayback();
        show('retry-submit', false);
        const current = generation;
        busy = true;
        setOrbState('processing');
        setSubtitle('EVALUATING', 'Analyzing your answer and preparing a follow-up…');
        refreshButtons();
        setStatus('Evaluating your spoken answer…');
        const aiStart = performance.now();
        try {
            const data = await (await call('/answer', {
                session_id: session.session_id,
                question_number: session.question_number,
                answer: clean,
                duration_seconds: duration,
                delivery: 'spoken'
            })).json();
            if (current !== generation) return;
            lastAiMs = performance.now() - aiStart;
            updateLatencyNote();
            pendingAnswerText = '';
            session = data;
            if (data.done) {
                busy = false;
                refreshButtons();
                renderReport(data.summary);
            } else {
                // Start synthesizing next question TTS immediately before painting DOM
                prefetchQuestionAudio(data)?.catch(() => null);
                renderQuestion(data);
                busy = false;
                refreshButtons();
                await speakQuestion();
            }
        } catch (err) {
            if (current === generation) {
                logError('submitTranscribedAnswer failed', err);
                busy = false;
                setOrbState('idle');
                show('retry-submit', true);
                refreshButtons();
                setStatus(`Could not send answer (${formatErr(err)}). Click Retry send.`, true);
            }
        }
    }

    async function transcribeRecording() {
        if (!recordingBlob || !session || busy) return;
        if (recordingBlob.size < 32) {
            logError('transcribeRecording skipped tiny blob', { size: recordingBlob.size, type: recordingBlob.type });
            recordingBlob = null;
            setStatus('Recording was empty or too short. Check your mic input and try again.', true);
            return;
        }
        const current = generation;
        busy = true;
        setOrbState('processing');
        setSubtitle('TRANSCRIBING', 'Converting your speech to text with Whisper…');
        show('retry-transcript', false);
        refreshButtons();
        setStatus('Transcribing your spoken answer…');

        const baseMime = (activeMimeType || recordingBlob.type || 'audio/webm').split(';')[0].trim().toLowerCase();
        const sttStart = performance.now();
        try {
            const response = await call(
                `/transcribe/${encodeURIComponent(session.session_id)}/${session.question_number}`,
                recordingBlob,
                { headers: { 'Content-Type': baseMime } }
            );
            const data = await response.json();
            if (current !== generation) return;
            lastSttMs = performance.now() - sttStart;
            updateLatencyNote();
            const transcript = String(data.transcript || '').trim();
            recordingBlob = null;
            if (!transcript || transcript.length < 2) {
                busy = false;
                setOrbState('idle');
                refreshButtons();
                setStatus('No clear speech detected — listening again. Speak closer to your microphone.', true);
                scheduleAutoNextTurn(current);
                return;
            }
            appendTranscriptTurn('user', transcript);
            setSubtitle('YOU', transcript);
            busy = false;
            refreshButtons();
            await submitTranscribedAnswer(transcript);
        } catch (err) {
            if (current === generation) {
                logError('transcribeRecording failed', { baseMime, size: recordingBlob?.size, err });
                busy = false;
                setOrbState('idle');
                show('retry-transcript', true);
                refreshButtons();
                setStatus(`Transcription failed (${formatErr(err)}). Click Retry STT or Mic on.`, true);
            }
        }
    }

    function startSilenceMonitor(mediaStream, current) {
        stopSilenceMonitor();
        const AudioCtx = typeof window !== 'undefined' ? (window.AudioContext || window.webkitAudioContext) : null;
        if (!AudioCtx) {
            logError('AudioContext unavailable', 'Silence detection requires Web Audio API; use Done Speaking button.');
            setStatus('Auto-silence detection unavailable in this browser. Click Done Speaking when finished.');
            return;
        }
        try {
            const audioTracks = mediaStream.getAudioTracks().filter(t => t.readyState === 'live');
            if (!audioTracks.length) {
                throw new Error('No live audio track available for silence monitor.');
            }
            vadContext = new AudioCtx();
            if (vadContext.state === 'suspended') {
                vadContext.resume?.().catch(err => logError('AudioContext resume failed', err));
            }
            const source = vadContext.createMediaStreamSource(new MediaStream(audioTracks));
            const analyser = vadContext.createAnalyser();
            analyser.fftSize = 1024;
            source.connect(analyser);
            const samples = new Uint8Array(analyser.fftSize);
            let calibFrames = 0;
            let calibSum = 0;
            let noiseFloor = 0.008;
            let speechFrames = 0;
            let quietStart = null;

            vadTimer = setInterval(() => {
                if (current !== generation || recorder?.state !== 'recording') {
                    stopSilenceMonitor();
                    return;
                }
                analyser.getByteTimeDomainData(samples);
                let sumSq = 0;
                for (let i = 0; i < samples.length; i++) {
                    const centered = (samples[i] - 128) / 128;
                    sumSq += centered * centered;
                }
                const rms = Math.sqrt(sumSq / samples.length);
                const level01 = Math.min(1, rms * 14);
                setWaveform(level01, 'listening');

                if (calibFrames < 4) {
                    calibSum += rms;
                    calibFrames += 1;
                    noiseFloor = Math.min(0.02, calibSum / calibFrames);
                }
                const speechThreshold = Math.max(0.011, noiseFloor * 2.35);
                const quietThreshold = Math.max(0.008, noiseFloor * 1.55);
                const elapsed = performance.now() - recordingStarted;

                if (rms > speechThreshold) {
                    speechFrames += 1;
                    quietStart = null;
                    setSilenceRing(0, 'Done Speaking');
                    if (speechFrames === 2) {
                        setStatus(`Hearing you — pause ~${(silenceTimeoutMs / 1000).toFixed(1)}s when finished, or tap Done Speaking.`);
                    }
                } else if (speechFrames >= 2 && elapsed >= 1500 && rms <= quietThreshold) {
                    if (quietStart === null) quietStart = performance.now();
                    const quietElapsed = performance.now() - quietStart;
                    const progress = Math.min(1, quietElapsed / silenceTimeoutMs);
                    const remaining = Math.max(0, (silenceTimeoutMs - quietElapsed) / 1000);
                    setSilenceRing(progress, `Sending ${remaining.toFixed(1)}s`);
                    setSubtitle('PAUSE', `Finishing in ${remaining.toFixed(1)}s… keep speaking to continue.`);
                    if (quietElapsed >= silenceTimeoutMs) {
                        stopSilenceMonitor();
                        if (recorder?.state === 'recording') {
                            setStatus('Pause detected — transcribing your answer…');
                            try { recorder.requestData?.(); } catch {}
                            recorder.stop();
                        }
                    }
                }
            }, 100);
        } catch (err) {
            logError('startSilenceMonitor failed', err);
            stopSilenceMonitor();
            setStatus(`Voice level meter error (${formatErr(err)}). Click Done Speaking when finished.`, true);
        }
    }

    function createAudioRecorder(audioOnlyStream) {
        if (typeof MediaRecorder === 'undefined') {
            throw new Error('MediaRecorder is not supported in this browser.');
        }
        const candidates = [
            'audio/webm;codecs=opus',
            'audio/webm',
            'audio/mp4',
            'audio/ogg;codecs=opus'
        ].filter(type => {
            try { return MediaRecorder.isTypeSupported(type); }
            catch { return false; }
        });

        let lastErr = null;
        for (const mimeType of candidates) {
            try {
                const instance = new MediaRecorder(audioOnlyStream, { mimeType, audioBitsPerSecond: 64000 });
                return { instance, mimeType };
            } catch (err) {
                lastErr = err;
                logError(`MediaRecorder(${mimeType}, bitrate) failed`, err);
            }
            try {
                const instance = new MediaRecorder(audioOnlyStream, { mimeType });
                return { instance, mimeType };
            } catch (err) {
                lastErr = err;
                logError(`MediaRecorder(${mimeType}) failed`, err);
            }
        }
        try {
            const instance = new MediaRecorder(audioOnlyStream);
            return { instance, mimeType: instance.mimeType || 'audio/webm' };
        } catch (err) {
            lastErr = err;
            logError('MediaRecorder default constructor failed', err);
        }
        throw lastErr || new Error('No supported audio recording MIME type found.');
    }

    async function record() {
        clearAutoRecordTimer();
        if (busy || !session || session.status !== 'active') return;
        const current = generation;

        const mic = await acquireMicStream(current);
        if (!mic) return;
        const liveAudioTracks = mic.getAudioTracks().filter(t => t.readyState === 'live');
        if (!liveAudioTracks.length) {
            setStatus('No live microphone track found. Click Mic on and check mic permissions.', true);
            return;
        }
        // Always pass a pure audio-only MediaStream into MediaRecorder — never cameraStream!
        const audioOnlyStream = new MediaStream(liveAudioTracks);

        stopPlayback();
        const chunks = [];
        let size = 0;
        let tooLarge = false;
        ignoreNextRecorderResult = false;

        try {
            const created = createAudioRecorder(audioOnlyStream);
            recorder = created.instance;
            activeMimeType = (recorder.mimeType || created.mimeType || 'audio/webm').split(';')[0].trim().toLowerCase();

            recorder.ondataavailable = event => {
                if (!event.data || event.data.size === 0) return;
                size += event.data.size;
                if (size > MAX_RECORDING_BYTES) {
                    tooLarge = true;
                    if (recorder?.state === 'recording') recorder.stop();
                } else {
                    chunks.push(event.data);
                }
            };

            recorder.onerror = event => {
                const err = event?.error || new Error('MediaRecorder reported an unexpected error.');
                logError('MediaRecorder runtime error', err);
                stopMicRecordingOnly();
                setOrbState('idle');
                setStatus(`Recording error (${formatErr(err)}). Click Mic on to retry.`, true);
                refreshButtons();
            };

            recorder.onstop = async () => {
                stopSilenceMonitor();
                stopSpeechRecognition();
                setOrbState('idle');
                if (timer) { clearInterval(timer); timer = null; }
                duration = Math.min(MAX_RECORDING_SECONDS, Math.max(0, (performance.now() - recordingStarted) / 1000));
                const chosenType = activeMimeType || 'audio/webm';
                recorder = null;

                if (ignoreNextRecorderResult || current !== generation) {
                    ignoreNextRecorderResult = false;
                    refreshButtons();
                    return;
                }
                if (tooLarge) {
                    setStatus('Recording exceeded 8 MB. Record a shorter answer.', true);
                    refreshButtons();
                    return;
                }
                if (!chunks.length) {
                    logError('recorder.onstop produced zero chunks', { chosenType, duration });
                    setStatus('No audio data captured from microphone. Verify your mic is unmuted and click Mic on.', true);
                    refreshButtons();
                    return;
                }
                recordingBlob = new Blob(chunks, { type: chosenType });
                if (element('timer')) element('timer').textContent = `${Math.round(duration)}s captured`;
                refreshButtons();
                await transcribeRecording();
            };

            recordingStarted = performance.now();
            duration = 0;
            recordingBlob = null;
            interimCaption = '';
            recorder.start(250);
            setOrbState('listening');
            setSubtitle('LISTENING', `Speak naturally — auto-sends ~${(silenceTimeoutMs / 1000).toFixed(1)}s after you pause.`);
            startSilenceMonitor(audioOnlyStream, current);
            startSpeechRecognition(current);

            timer = setInterval(() => {
                const seconds = Math.floor((performance.now() - recordingStarted) / 1000);
                if (element('timer')) {
                    element('timer').textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')} / 3:00`;
                }
                if (seconds >= MAX_RECORDING_SECONDS && recorder?.state === 'recording') {
                    recorder.stop();
                }
            }, 250);

            setStatus(`Listening… speak naturally (auto-advances ~${(silenceTimeoutMs / 1000).toFixed(1)}s after you pause).`);
            refreshButtons();
        } catch (err) {
            logError('record() initialization failed', err);
            stopMicRecordingOnly();
            setOrbState('idle');
            setStatus(`Could not start microphone recording (${formatErr(err)}). Check browser permissions and audio device.`, true);
            refreshButtons();
        }
    }

    async function toggleCamera() {
        if (cameraBusy) return;
        const activeVideoTracks = cameraStream?.getVideoTracks().filter(t => t.readyState === 'live') || [];
        if (activeVideoTracks.length) {
            stopCameraStream();
            if (element('camera')) element('camera').checked = false;
            return;
        }
        if (!element('consent')?.checked) {
            setStatus('Accept the audio/transcript notice before enabling camera.', true);
            return;
        }
        await acquireCameraStream(generation);
    }

    async function triggerProctorViolation(eventType, reasonText) {
        if (!proctoredActive || !session || session.status !== 'active') return;
        const now = Date.now();
        if (now - lastViolationAt < 1200) return;
        lastViolationAt = now;

        stopMicRecordingOnly();
        stopPlayback();

        integrityWarnings += 1;
        updateModeControls();
        try {
            const res = await call('/integrity', { session_id: session.session_id, event_type: eventType });
            const info = await res.json();
            integrityWarnings = info.warnings ?? integrityWarnings;
            updateModeControls();
            if (info.terminated) {
                await finishAndRenderReport(true);
                return;
            }
        } catch (err) {
            logError('integrity event report failed', err);
        }

        if (integrityWarnings >= 3) {
            await finishAndRenderReport(true);
            return;
        }
        if (element('proctor-reason')) element('proctor-reason').textContent = reasonText;
        if (element('proctor-count')) element('proctor-count').textContent = `Integrity warning ${integrityWarnings} of 3 — reaching 3 ends the interview.`;
        show('proctor-gate', true);
    }

    async function finishAndRenderReport(terminatedByProctor = false) {
        const activeSessionId = session?.session_id;
        exitImmersiveMode();
        cancelWork();
        if (!activeSessionId) return;
        busy = true;
        refreshButtons();
        setStatus(
            terminatedByProctor
                ? 'Interview ended after reaching the focus-guard warning limit.'
                : 'Preparing your post-interview evaluation report…',
            terminatedByProctor
        );
        try {
            const data = await (await call('/end', { session_id: activeSessionId })).json();
            if (session) session.status = 'ended';
            recordingBlob = null;
            renderReport(data.summary);
        } catch (err) {
            logError('finishAndRenderReport failed', err);
            setStatus(`Could not finalize report (${formatErr(err)}). Resume the session to retry.`, true);
        } finally {
            busy = false;
            refreshButtons();
        }
    }

    function renderReport(report) {
        lastReportData = report;
        exitImmersiveMode();
        stopDevices();
        show('session', false);
        show('setup', false);
        show('report', true);

        const integrityNote = report.integrity?.proctored
            ? (report.integrity.warnings
                ? ` Formal interview log: ${report.integrity.warnings} focus warning(s)${report.integrity.ended_by_proctor ? ' (terminated at limit).' : '.'}`
                : ' Formal interview log: 0 focus warnings.')
            : ' Mode: Practice Mode (flexible).';
        element('report-limitations').textContent = report.limitations + integrityNote;

        element('scores').replaceChildren();
        const labels = { clarity: 'Clarity', relevance: 'Relevance', specificity: 'Specific evidence', technical_reasoning: 'Reasoning' };
        Object.entries(labels).forEach(([key, label]) => {
            const box = textNode('div', '', 'spoken-score');
            box.append(textNode('strong', report.scores[key] === null ? 'Not assessed' : `${report.scores[key]}/10`), textNode('span', label));
            element('scores').appendChild(box);
        });

        element('review-turns').replaceChildren();
        report.turns.forEach((turn, index) => {
            const section = textNode('section', '', 'spoken-review-turn');
            section.append(textNode('h3', `${index + 1}. ${turn.question}`), textNode('blockquote', turn.answer));
            if (turn.review.interviewer_thought) section.append(textNode('p', 'Interviewer note: ' + turn.review.interviewer_thought));
            if (turn.review.context_quote) section.append(textNode('p', 'Context carried forward: “' + turn.review.context_quote + '”'));
            for (const [field, label] of [['strengths', 'Build on'], ['improvements', 'Improve next']]) {
                section.appendChild(textNode('h4', label));
                const list = document.createElement('ul');
                turn.review[field].forEach(text => list.appendChild(textNode('li', text)));
                section.appendChild(list);
            }
            section.appendChild(textNode('p', 'Practice: ' + turn.review.practice));
            const metrics = turn.metrics;
            const styleExtras = [];
            if (metrics.conciseness_signal) styleExtras.push(`style: ${metrics.conciseness_signal}`);
            if (metrics.hedge_phrases !== undefined) styleExtras.push(`${metrics.hedge_phrases} hedges`);
            const wpmText = metrics.estimated_words_per_minute === null ? '' : ` · ~${metrics.estimated_words_per_minute} wpm`;
            section.appendChild(textNode('p', `${metrics.words} words · ${metrics.filler_phrases} fillers${styleExtras.length ? ' · ' + styleExtras.join(' · ') : ''}${wpmText}`, 'spoken-small'));
            element('review-turns').appendChild(section);
        });
        setStatus(report.answered ? 'Interview complete. Review your transcript-backed feedback below.' : 'Session ended without a submitted answer. No scores were fabricated.');
        element('report').setAttribute('tabindex', '-1');
        element('report').focus();
    }

    async function openSpokenStudioPreset({ domainSlug = null, interviewType = null, proctorMode = null, selectSessionId = null } = {}) {
        if (domainSlug && window.miState) window.miState.domainSlug = domainSlug;
        if (interviewType && element('type')) element('type').value = interviewType;
        syncModePickerUI(proctorMode || element('proctor-mode')?.value || 'practice');
        document.getElementById('mi-domain-select')?.classList.add('hidden');
        show('studio', true);
        show('setup', true);
        show('session', false);
        show('report', false);
        setStatus('Select your interview mode, accept the audio privacy notice, and click Start.');
        try {
            const data = await (await call('/capabilities')).json();
            if (!data.configured) setStatus('Spoken interviews require Groq audio access configured on the server.', true);
            await loadSavedSessions();
            if (selectSessionId && element('saved')) {
                const opt = [...element('saved').options].find(o => o.value === selectSessionId);
                if (opt) {
                    element('saved').value = selectSessionId;
                    show('resume', true);
                    show('delete-saved', true);
                }
            }
        } catch (err) {
            logError('openSpokenStudioPreset failed', err);
            setStatus(formatErr(err), true);
        }
    }

    window.openSpokenStudioPreset = openSpokenStudioPreset;

    document.querySelectorAll('.spoken-mode-option').forEach(btn => {
        btn.addEventListener('click', () => syncModePickerUI(btn.getAttribute('data-mode-choice')));
    });
    element('count')?.addEventListener('change', renderCriteriaPreview);
    element('type')?.addEventListener('change', renderCriteriaPreview);
    element('proctor-mode')?.addEventListener('change', () => syncModePickerUI(element('proctor-mode').value));
    element('open').addEventListener('click', () => openSpokenStudioPreset());

    element('preview')?.addEventListener('click', async () => {
        if (busy) return;
        warmUpSpeechAndAudio();
        const current = generation;
        busy = true;
        refreshButtons();
        setStatus('Loading voice preview…');
        try {
            const response = await call('/preview-voice', { voice: element('voice').value });
            await playBlob(await response.blob(), current);
            if (current === generation) setStatus('Playing interviewer voice preview.');
        } catch (err) {
            if (current === generation) {
                logError('voice preview failed', err);
                const usedBrowser = speakWithBrowserFallback(
                    'Hello. I will listen closely and ask follow-up questions based on your technical decisions.',
                    current,
                    `Groq voice preview unavailable (${formatErr(err)}); using browser voice fallback.`
                );
                if (!usedBrowser) setStatus(`Voice preview unavailable (${formatErr(err)}).`, true);
            }
        } finally {
            if (current === generation) { busy = false; refreshButtons(); }
        }
    });

    element('start').addEventListener('click', async () => {
        if (busy) return;
        if (!element('consent').checked) {
            setStatus('Please check the audio & privacy consent box before starting.', true);
            return;
        }
        warmUpSpeechAndAudio();
        cancelWork();
        resetTranscriptLog();
        lastCoachingHint = '';
        pendingAnswerText = '';
        integrityWarnings = 0;

        const current = generation;
        const useExamMode = element('proctor-mode')?.value === 'exam';
        busy = true;
        refreshButtons();
        enterImmersiveMode(useExamMode);
        show('setup', false);
        show('session', true);
        setStatus(useExamMode ? 'Starting Private / Formal Interview…' : 'Starting Practice Mode…');

        try {
            const projectContext = element('project-context')?.value?.trim() || '';
            const payload = {
                domain_slug: miState.domainSlug,
                target_role: element('role').value.trim(),
                interview_type: element('type')?.value || 'technical',
                difficulty: element('difficulty')?.value || 'intermediate',
                interview_mode: useExamMode ? 'formal' : 'practice',
                ...(projectContext ? { project_context: projectContext } : {}),
                num_questions: Number(element('count').value),
                voice: element('voice').value,
                proctored: useExamMode,
                consent: true
            };
            const data = await (await call('/start', payload)).json();
            if (current !== generation) return;
            // Start synthesizing Question 1 audio IN PARALLEL with camera/mic permission prompts
            const prefetch = prefetchQuestionAudio(data);
            prefetch?.catch(() => null);
            renderQuestion(data);
            await connectDevices(current);
            busy = false;
            refreshButtons();
            await speakQuestion();
        } catch (err) {
            if (current === generation) {
                logError('start interview failed', err);
                exitImmersiveMode();
                show('session', false);
                show('setup', true);
                setStatus(formatErr(err), true);
            }
        } finally {
            if (current === generation) { busy = false; refreshButtons(); }
        }
    });

    element('resume')?.addEventListener('click', async () => {
        if (!element('consent').checked) {
            setStatus('Accept the audio privacy notice to resume this session.', true);
            return;
        }
        if (busy) return;
        warmUpSpeechAndAudio();
        resetTranscriptLog();
        lastCoachingHint = '';
        pendingAnswerText = '';
        const current = generation;
        busy = true;
        refreshButtons();
        try {
            const id = element('saved').value || sessionStorage.getItem(storageKey);
            if (!id) throw new Error('Select a saved session first.');
            const data = await (await call('/session/' + encodeURIComponent(id))).json();
            if (current !== generation) return;
            session = data;
            sessionStorage.setItem(storageKey, data.session_id);
            if (data.status !== 'active') {
                renderReport(data.summary);
            } else {
                enterImmersiveMode(Boolean(data.proctored));
                prefetchQuestionAudio(data)?.catch(() => null);
                renderQuestion(data);
                await connectDevices(current);
                busy = false;
                refreshButtons();
                await speakQuestion();
            }
        } catch (err) {
            logError('resume session failed', err);
            exitImmersiveMode();
            show('session', false);
            show('setup', true);
            setStatus(formatErr(err), true);
        } finally {
            if (current === generation) { busy = false; refreshButtons(); }
        }
    });

    element('record').addEventListener('click', record);
    element('stop').addEventListener('click', () => {
        stopSilenceMonitor();
        if (recorder?.state === 'recording') {
            try { recorder.requestData?.(); } catch {}
            recorder.stop();
        }
    });
    element('retry-transcript')?.addEventListener('click', transcribeRecording);
    element('retry-submit')?.addEventListener('click', () => submitTranscribedAnswer(pendingAnswerText));
    element('camera-toggle').addEventListener('click', toggleCamera);
    element('replay')?.addEventListener('click', () => {
        if (!isExamMode()) { warmUpSpeechAndAudio(); speakQuestion(); }
    });
    element('hint-btn')?.addEventListener('click', () => {
        if (isExamMode() || !lastCoachingHint) return;
        const card = element('hint-card');
        if (card) card.classList.toggle('hidden');
    });
    element('hide-question')?.addEventListener('click', () => {
        const concealed = element('question').classList.toggle('spoken-question-concealed');
        element('hide-question').setAttribute('aria-pressed', String(concealed));
        element('hide-question').textContent = concealed ? 'Show text' : 'Hide text';
    });

    const toggleDrawer = (forceState) => {
        const drawer = element('transcript-drawer');
        const grid = element('stage-grid');
        const btn = element('transcript-toggle');
        if (!drawer) return;
        const shouldOpen = typeof forceState === 'boolean' ? forceState : drawer.classList.contains('hidden');
        drawer.classList.toggle('hidden', !shouldOpen);
        grid?.classList.toggle('has-drawer', shouldOpen);
        btn?.setAttribute('aria-expanded', String(shouldOpen));
    };
    element('transcript-toggle')?.addEventListener('click', () => toggleDrawer());
    element('drawer-close')?.addEventListener('click', () => toggleDrawer(false));

    async function handleManualEndClick() {
        if (busy || !session) return;
        suppressBlurGuard = true;
        try {
            if (session.answered === 0 && !window.confirm('No answers submitted yet. End interview and view summary?')) return;
        } finally {
            setTimeout(() => { suppressBlurGuard = false; }, 350);
        }
        await finishAndRenderReport(false);
    }
    element('end').addEventListener('click', handleManualEndClick);

    element('proctor-resume')?.addEventListener('click', () => {
        warmUpSpeechAndAudio();
        show('proctor-gate', false);
        enterImmersiveMode(true);
        if (session?.status === 'active') speakQuestion();
    });
    element('proctor-end')?.addEventListener('click', () => finishAndRenderReport(false));

    async function deleteSaved() {
        const inReport = !element('report').classList.contains('hidden');
        const id = inReport ? session?.session_id : element('saved').value || sessionStorage.getItem(storageKey);
        if (!id || busy) return;
        suppressBlurGuard = true;
        let ok = false;
        try { ok = window.confirm('Permanently delete the saved transcript and feedback for this session?'); }
        finally { setTimeout(() => { suppressBlurGuard = false; }, 350); }
        if (!ok) return;
        exitImmersiveMode();
        cancelWork();
        busy = true;
        refreshButtons();
        try {
            await call('/session/' + encodeURIComponent(id), undefined, { method: 'DELETE' });
            sessionStorage.removeItem(storageKey);
            session = null;
            recordingBlob = null;
            resetTranscriptLog();
            show('report', false);
            show('session', false);
            show('setup', true);
            show('resume', false);
            show('delete-saved', false);
            setStatus('Session transcript and feedback deleted.');
            await loadSavedSessions();
        } catch (err) {
            logError('deleteSaved failed', err);
            setStatus(formatErr(err), true);
        } finally {
            busy = false;
            refreshButtons();
        }
    }

    element('back').addEventListener('click', () => {
        exitImmersiveMode();
        cancelWork();
        recordingBlob = null;
        show('studio', false);
        miShowPanel('mi-domain-select');
        miPageShowDomainStep();
    });
    element('again').addEventListener('click', async () => {
        exitImmersiveMode();
        cancelWork();
        show('report', false);
        show('setup', true);
        syncModePickerUI(element('proctor-mode')?.value || 'practice');
        try { await loadSavedSessions(); } catch (err) { setStatus(formatErr(err), true); }
    });
    element('delete').addEventListener('click', deleteSaved);
    element('delete-saved').addEventListener('click', deleteSaved);

    // Silence pause preference persistence
    const silenceSelect = element('silence-ms');
    if (silenceSelect) {
        silenceSelect.value = String(silenceTimeoutMs);
        silenceSelect.addEventListener('change', () => {
            const val = Number(silenceSelect.value);
            if (VALID_SILENCE_MS.has(val)) {
                silenceTimeoutMs = val;
                try { localStorage.setItem(SILENCE_PREF_KEY, String(val)); } catch {}
            }
        });
    }

    // 3D interviewer appearance preference & mid-call toggle
    const avatarSelect = element('avatar-preset');
    if (avatarSelect) {
        avatarSelect.value = avatarPreset;
        avatarSelect.addEventListener('change', () => {
            const val = VALID_AVATARS.has(avatarSelect.value) ? avatarSelect.value : 'hannah';
            avatarPreset = val;
            try { localStorage.setItem(AVATAR_PREF_KEY, val); } catch {}
            syncAvatarUI();
        });
    }
    element('avatar-toggle')?.addEventListener('click', async () => {
        if (avatarReady || avatarPreset !== 'off' && window.InterviewerAvatar?.isMounted?.()) {
            avatarReady = false;
            window.InterviewerAvatar?.dispose?.();
            syncAvatarUI();
            setStatus('Switched to Audio Orb mode.');
        } else {
            if (avatarPreset === 'off') avatarPreset = 'hannah';
            if (avatarSelect) avatarSelect.value = avatarPreset;
            await ensureAvatarMounted();
        }
    });

    // Export completed evaluation report as Markdown or print to PDF
    element('export-md')?.addEventListener('click', () => {
        if (!lastReportData) return;
        const r = lastReportData;
        const mode = r.integrity?.proctored ? 'Private / Formal Interview' : 'Practice Mode';
        const lines = [
            '# Mock Interview Evaluation Report',
            '',
            `- **Date:** ${new Date().toISOString().slice(0, 10)}`,
            `- **Mode:** ${mode}`,
            `- **Turns answered:** ${r.answered}`,
            `- **Clarity:** ${r.scores.clarity ?? 'Not assessed'}${r.scores.clarity !== null ? '/10' : ''}`,
            `- **Relevance:** ${r.scores.relevance ?? 'Not assessed'}${r.scores.relevance !== null ? '/10' : ''}`,
            `- **Specific evidence:** ${r.scores.specificity ?? 'Not assessed'}${r.scores.specificity !== null ? '/10' : ''}`,
            `- **Technical reasoning:** ${r.scores.technical_reasoning ?? 'Not assessed'}${r.scores.technical_reasoning !== null ? '/10' : ''}`,
            '',
            `> ${r.limitations}`,
            '',
        ];
        (r.turns || []).forEach((turn, idx) => {
            lines.push(`## ${idx + 1}. ${turn.question}`, '', `> ${turn.answer}`, '');
            if (turn.review.interviewer_thought) lines.push(`**Interviewer note:** ${turn.review.interviewer_thought}`, '');
            if (turn.review.strengths?.length) {
                lines.push('**Build on:**');
                turn.review.strengths.forEach(s => lines.push(`- ${s}`));
                lines.push('');
            }
            if (turn.review.improvements?.length) {
                lines.push('**Improve next:**');
                turn.review.improvements.forEach(s => lines.push(`- ${s}`));
                lines.push('');
            }
            if (turn.review.practice) lines.push(`**Practice:** ${turn.review.practice}`, '');
        });
        const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `interview-report-${new Date().toISOString().slice(0, 10)}.md`;
        a.click();
        URL.revokeObjectURL(url);
    });
    element('print-report')?.addEventListener('click', () => window.print());

    // Formal Mode fullscreen/focus enforcement
    document.addEventListener('fullscreenchange', () => {
        if (proctoredActive && !document.fullscreenElement && session?.status === 'active') {
            triggerProctorViolation('fullscreen_exit', 'You exited fullscreen mode. Private / Formal Interview mode requires fullscreen.');
        }
    });
    document.addEventListener('visibilitychange', () => {
        if (document.hidden && proctoredActive && session?.status === 'active') {
            triggerProctorViolation('tab_switch', 'You switched tabs or minimized the browser during a Formal Interview.');
        }
    });
    window.addEventListener('blur', () => {
        if (suppressBlurGuard || !proctoredActive || session?.status !== 'active') return;
        setTimeout(() => {
            if (!suppressBlurGuard && proctoredActive && session?.status === 'active' && !document.hasFocus()) {
                triggerProctorViolation('window_blur', 'Focus left the interview window.');
            }
        }, 250);
    });
    element('studio')?.addEventListener('copy', (e) => {
        if (proctoredActive && !e.target?.closest?.('#spoken-transcript-log')) e.preventDefault();
    });
    element('studio')?.addEventListener('cut', (e) => {
        if (proctoredActive) e.preventDefault();
    });
    element('studio')?.addEventListener('contextmenu', (e) => {
        if (proctoredActive) e.preventDefault();
    });
    document.addEventListener('keydown', (e) => {
        if (proctoredActive && (e.ctrlKey || e.metaKey) && ['k', 'f', 'p'].includes(e.key.toLowerCase())) {
            e.preventDefault();
            e.stopPropagation();
        }
    }, true);

    window.addEventListener('pagehide', () => {
        exitImmersiveMode();
        cancelWork();
        recordingBlob = null;
    });
});
