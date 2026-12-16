document.addEventListener('DOMContentLoaded', () => {
    const element = id => document.getElementById('spoken-' + id);
    if (!element('open')) return;
    const api = '/mock-interview/spoken';
    let session = null;
    let stream = null;
    let recorder = null;
    let audio = null;
    let audioURL = null;
    let questionAudio = null;
    let recordingBlob = null;
    let duration = 0;
    let timer = null;
    let recordingStarted = 0;
    let vadTimer = null;
    let vadContext = null;
    let autoRecordTimer = null;
    let speechKeepAlive = null;
    let speechWatchdog = null;
    let busy = false;
    let cameraBusy = false;
    let generation = 0;
    let proctoredActive = false;
    let suppressBlurGuard = false;
    let integrityWarnings = 0;
    let lastViolationAt = 0;
    let ignoreNextRecorderResult = false;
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

    const isHandsFree = () => Boolean(element('auto-submit')?.checked);

    const status = (text, isError = false) => {
        const el = element('status');
        if (!el) return;
        el.textContent = text || '';
        el.hidden = !text;
        el.classList.toggle('is-error', Boolean(isError && text));
    };
    const show = (id, visible) => element(id)?.classList.toggle('hidden', !visible);
    const textNode = (tag, text, className = '') => {
        const node = document.createElement(tag);
        node.textContent = text;
        if (className) node.className = className;
        return node;
    };

    function setOrbState(state) {
        const orb = element('presence-orb');
        if (!orb) return;
        orb.classList.toggle('is-speaking', state === 'speaking');
        orb.classList.toggle('is-listening', state === 'listening');
    }

    function setVoiceMeter(pct) {
        const meter = element('voice-meter');
        if (meter) meter.style.width = `${Math.max(0, Math.min(100, Math.round(pct)))}%`;
    }

    const isExamMode = () => Boolean(session ? session.proctored : element('proctor-mode')?.value === 'exam');

    function updateProctorBadge() {
        const badge = element('proctor-badge');
        if (!badge) return;
        if (!proctoredActive) {
            badge.textContent = 'Practice mode · Notes & tabs allowed';
            badge.classList.remove('has-warnings');
            return;
        }
        badge.textContent = `Exam Mode · ${integrityWarnings}/3 warnings`;
        badge.classList.toggle('has-warnings', integrityWarnings > 0);
    }

    function enterImmersiveMode(enableProctoring = isExamMode()) {
        proctoredActive = Boolean(enableProctoring);
        document.body.classList.add('spoken-immersive-active');
        element('session')?.classList.add('spoken-immersive');
        updateProctorBadge();
        if (proctoredActive) {
            const target = element('studio') || document.documentElement;
            if (target?.requestFullscreen && !document.fullscreenElement) {
                target.requestFullscreen().catch(() => null);
            }
        }
    }

    function exitImmersiveMode() {
        proctoredActive = false;
        show('proctor-gate', false);
        document.body.classList.remove('spoken-immersive-active');
        element('session')?.classList.remove('spoken-immersive', 'spoken-manual-open');
        if (document.fullscreenElement && document.exitFullscreen) {
            document.exitFullscreen().catch(() => null);
        }
    }

    function warmUpSpeechAndAudio() {
        try {
            if (!audio) audio = new Audio();
            audio.muted = false;
        } catch {}
        try {
            if (typeof window !== 'undefined' && window.speechSynthesis && typeof SpeechSynthesisUtterance !== 'undefined') {
                const warm = new SpeechSynthesisUtterance('');
                warm.volume = 0;
                window.speechSynthesis.speak(warm);
            }
        } catch {}
    }

    function renderCriteriaPreview() {
        const box = element('criteria-box');
        if (!box) return;
        const count = element('count')?.value || '5';
        const track = element('type')?.value || 'technical';
        const modeLabel = element('proctor-mode')?.value === 'exam' ? 'Exam simulation (fullscreen locked)' : 'Practice mode (flexible)';
        const stages = STAGE_CRITERIA[count] || STAGE_CRITERIA['5'];
        box.replaceChildren();
        const heading = textNode('strong', `Round plan (${count} stages) · ${modeLabel} · Evaluates Clarity, Relevance, Evidence, Reasoning & Conciseness`);
        heading.style.display = 'block';
        heading.style.marginBottom = '6px';
        const trackLine = textNode('p', TRACK_SUMMARY[track] || '');
        trackLine.style.margin = '0 0 8px';
        const list = document.createElement('ul');
        list.style.margin = '0';
        list.style.paddingLeft = '18px';
        stages.forEach(item => list.appendChild(textNode('li', item)));
        box.append(heading, trackLine, list);
    }

    async function loadSavedSessions() {
        const recent = await (await call('/sessions')).json();
        const saved = sessionStorage.getItem(storageKey);
        element('saved').replaceChildren(textNode('option', 'Select a saved session'));
        element('saved').firstChild.value = '';
        recent.forEach(item => {
            const option = textNode('option', `${item.domain} · ${item.status} · ${new Date(item.created_at).toLocaleDateString()}`);
            option.value = item.session_id;
            element('saved').appendChild(option);
        });
        if (recent.some(item => item.session_id === saved)) element('saved').value = saved;
        show('resume', recent.length > 0);
        show('delete-saved', recent.length > 0);
    }

    async function call(path, body, options = {}) {
        const response = await authFetch(api + path, { method: body === undefined ? 'GET' : 'POST', body, signal: requestController.signal, ...options });
        if (!response.ok) {
            const data = await response.json().catch(() => ({}));
            throw new Error(typeof data.detail === 'string' ? data.detail : 'The interview request failed. Your answer has not been discarded. Retry or resume the saved session.');
        }
        return response;
    }

    function refreshButtons() {
        const recording = recorder?.state === 'recording';
        if (element('record')) element('record').disabled = busy || recording || !session || session.status !== 'active';
        if (element('stop')) element('stop').disabled = !recording;
        if (element('submit')) element('submit').disabled = busy || recording || !session || session.status !== 'active';
        if (element('replay')) element('replay').disabled = busy || recording;
        if (element('end')) element('end').disabled = busy;
        if (element('start')) element('start').disabled = busy;
        if (element('resume')) element('resume').disabled = busy;
        if (element('preview')) element('preview').disabled = busy;
    }

    function stopSilenceMonitor() {
        if (vadTimer) { clearInterval(vadTimer); vadTimer = null; }
        if (vadContext) {
            try { vadContext.close(); } catch {}
            vadContext = null;
        }
        setVoiceMeter(0);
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
        if (audio) {
            audio.onended = null;
            audio.onerror = null;
            audio.pause();
            audio.removeAttribute('src');
            audio.load?.();
        }
        if (audioURL) { URL.revokeObjectURL(audioURL); audioURL = null; }
        if (typeof window !== 'undefined' && window.speechSynthesis) {
            try { window.speechSynthesis.cancel(); } catch {}
        }
    }

    function syncVideoElements(videoTracks) {
        const hasVideo = videoTracks.length > 0;
        const vidStream = hasVideo ? new MediaStream(videoTracks) : null;
        if (element('video')) element('video').srcObject = vidStream;
        if (element('video-backdrop')) element('video-backdrop').srcObject = vidStream;
        show('camera-placeholder', !hasVideo);
        if (element('camera-toggle')) element('camera-toggle').textContent = hasVideo ? 'Turn camera off' : 'Turn camera on';
    }

    function scheduleAutoNextTurn(current) {
        clearAutoRecordTimer();
        if (!isHandsFree() || current !== generation || !session || session.status !== 'active') return;
        if (proctoredActive && !element('proctor-gate')?.classList.contains('hidden')) return;
        const hasAudioInput = stream?.getAudioTracks().some(t => t.readyState === 'live');
        if (!hasAudioInput) {
            element('session')?.classList.add('spoken-manual-open');
            status('Microphone unavailable — type your answer below or click Reconnect devices.');
            return;
        }
        status('Listening for your answer…');
        autoRecordTimer = setTimeout(() => {
            autoRecordTimer = null;
            if (current === generation && isHandsFree() && !busy && session?.status === 'active' && recorder?.state !== 'recording') {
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
            const spokenStr = String(text || '');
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
                else status('Your turn. Speak naturally or use controls below.');
            };

            utterance.onend = completeOnce;
            utterance.onerror = completeOnce;
            const words = Math.max(4, spokenStr.trim().split(/\s+/).length);
            speechKeepAlive = setInterval(() => {
                try {
                    if (window.speechSynthesis.speaking) window.speechSynthesis.resume();
                    else if (!window.speechSynthesis.pending) completeOnce();
                } catch {}
            }, 1200);
            speechWatchdog = setTimeout(completeOnce, Math.min(24000, Math.max(4500, words * 450 + 2500)));

            setOrbState('speaking');
            window.speechSynthesis.speak(utterance);
            status(note || 'Interviewer speaking…');
            return true;
        } catch {
            return false;
        }
    }

    function stopDevices() {
        clearAutoRecordTimer();
        stopSilenceMonitor();
        if (timer) clearInterval(timer);
        timer = null;
        if (recorder?.state === 'recording') {
            ignoreNextRecorderResult = true;
            recorder.onstop = null;
            try { recorder.stop(); } catch {}
        }
        recorder = null;
        if (stream) stream.getTracks().forEach(track => track.stop());
        stream = null;
        syncVideoElements([]);
        if (element('timer')) element('timer').textContent = 'Not recording';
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

    async function connectDevices() {
        if (!element('consent').checked) { status('Read and accept the audio/transcript notice before enabling devices.', true); return; }
        const current = generation;
        if (!navigator.mediaDevices?.getUserMedia || !window.isSecureContext) {
            status('Camera and microphone require HTTPS or localhost. Type your answer below.');
            element('session')?.classList.add('spoken-manual-open');
            return;
        }
        stopDevices();
        suppressBlurGuard = true;
        try {
            const media = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: element('camera').checked ? { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } } : false });
            if (current !== generation) { media.getTracks().forEach(track => track.stop()); return; }
            stream = media;
            syncVideoElements(media.getVideoTracks());
            status('Proctored devices ready. Camera stays local.');
            media.getAudioTracks().forEach(track => track.addEventListener('ended', () => {
                if (stream === media) { stopDevices(); status('Microphone disconnected. Reconnect devices or type your answer.'); }
            }));
        } catch {
            status('Camera or microphone permission unavailable. Use Type answer below to continue.');
            element('session')?.classList.add('spoken-manual-open');
        } finally {
            setTimeout(() => { suppressBlurGuard = false; }, 350);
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
            else status('Your turn. Speak or type your answer.');
        };

        audio.onended = completeOnce;
        audio.onerror = completeOnce;
        setOrbState('speaking');
        await audio.play();
        const estMs = Number.isFinite(audio.duration) && audio.duration > 0 ? (audio.duration * 1000 + 1800) : 20000;
        speechWatchdog = setTimeout(completeOnce, Math.min(28000, Math.max(5000, estMs)));
    }

    async function speakQuestion() {
        if (!session || busy || recorder?.state === 'recording') return;
        const current = generation;
        busy = true;
        refreshButtons();
        status('Interviewer preparing response…');
        const fullLine = session.reaction ? `${session.reaction} ${session.question}` : session.question;
        let finishedTriggered = false;
        let speechStatusOverride = '';
        const finishTurn = () => {
            if (finishedTriggered || current !== generation) return;
            finishedTriggered = true;
            busy = false;
            refreshButtons();
            if (isHandsFree()) scheduleAutoNextTurn(current);
            else status(speechStatusOverride || 'Your turn. Click Start microphone or Type answer.');
        };
        try {
            if (!questionAudio) {
                const response = await call('/speech', { session_id: session.session_id, question_number: session.question_number });
                if (!response.headers.get('content-type')?.includes('audio/')) throw new Error('The service did not return playable audio.');
                questionAudio = await response.blob();
            }
            await playBlob(questionAudio, current, finishTurn);
            if (current === generation && !finishedTriggered) status('Interviewer speaking…');
        } catch (error) {
            if (current !== generation) return;
            speechStatusOverride = `Using browser speech fallback — ${error.message}. Click Start microphone or Type answer.`;
            const spokeFallback = speakWithBrowserFallback(
                fullLine,
                current,
                `Using browser speech fallback — ${error.message}.`,
                finishTurn
            );
            if (!spokeFallback) {
                speechStatusOverride = `Voice playback unavailable (${error.message}). Read question above and type or speak.`;
                busy = false;
                refreshButtons();
                finishTurn();
            }
        }
    }

    function renderQuestion(data) {
        session = data;
        sessionStorage.setItem(storageKey, data.session_id);
        questionAudio = null;
        recordingBlob = null;
        duration = 0;
        element('transcript').value = '';
        element('question').textContent = data.question;
        const reactionEl = element('reaction');
        if (reactionEl) {
            const reaction = (data.reaction || '').trim();
            reactionEl.textContent = reaction ? `Interviewer’s note: ${reaction}` : '';
            reactionEl.classList.toggle('hidden', !reaction);
        }
        element('progress').textContent = `Question ${data.question_number} of ${data.total_questions}`;
        const stageEl = element('stage-badge');
        if (stageEl) {
            const stageLabel = data.stage_label || 'Interview stage';
            const stageCriteria = data.stage_criteria || 'Clarity, Relevance, Evidence & Reasoning';
            stageEl.textContent = `${stageLabel} · ${stageCriteria}`;
        }
        element('interviewer-label').textContent = `${data.voice[0].toUpperCase() + data.voice.slice(1)} / AI interviewer`;
        element('timer').textContent = isHandsFree() ? 'Hands-free active' : 'Ready';
        show('setup', false); show('session', true); show('report', false);
        show('retry-transcript', false); show('retry-submit', false);
        refreshButtons();
    }

    async function submitConfirmedAnswer() {
        if (busy || !session || recorder?.state === 'recording') return;
        const answer = element('transcript').value.trim();
        if (!answer) { status('Record or type an answer before sending.', true); return; }
        stopPlayback();
        show('retry-submit', false);
        const current = generation;
        busy = true;
        refreshButtons();
        status('Evaluating your answer and forming next follow-up…');
        try {
            const data = await (await call('/answer', {
                session_id: session.session_id,
                question_number: session.question_number,
                answer,
                duration_seconds: duration,
                delivery: duration > 0 ? 'spoken' : 'typed'
            })).json();
            if (current !== generation) return;
            session = data;
            if (data.done) {
                busy = false;
                refreshButtons();
                renderReport(data.summary);
            } else {
                renderQuestion(data);
                busy = false;
                refreshButtons();
                await speakQuestion();
            }
        } catch (error) {
            if (current === generation) {
                busy = false;
                refreshButtons();
                show('retry-submit', true);
                element('session')?.classList.add('spoken-manual-open');
                status(error.message + ' Click Retry sending answer or Send answer.', true);
            }
        }
    }

    async function transcribeRecording() {
        if (!recordingBlob || !session || busy) return;
        const current = generation;
        busy = true;
        refreshButtons();
        show('retry-transcript', false);
        status('Transcribing your spoken answer…');
        try {
            const response = await call(`/transcribe/${encodeURIComponent(session.session_id)}/${session.question_number}`, recordingBlob, { headers: { 'Content-Type': recordingBlob.type } });
            const data = await response.json();
            if (current !== generation) return;
            const transcript = (data.transcript || '').trim();
            element('transcript').value = transcript;
            recordingBlob = null;
            if (isHandsFree()) {
                if (!transcript || transcript.length < 2) {
                    busy = false;
                    refreshButtons();
                    status('No clear speech detected — listening again. Speak clearly into your mic.');
                    scheduleAutoNextTurn(current);
                    return;
                }
                busy = false;
                refreshButtons();
                await submitConfirmedAnswer();
                return;
            }
            status('Transcript ready below. Edit if needed, then press Send answer.');
            element('session')?.classList.add('spoken-manual-open');
            element('transcript').focus();
        } catch (error) {
            if (current === generation) {
                show('retry-transcript', true);
                element('session')?.classList.add('spoken-manual-open');
                status(error.message + ' Click Retry transcription or Type answer.', true);
            }
        } finally {
            if (current === generation) { busy = false; refreshButtons(); }
        }
    }

    function startSilenceMonitor(mediaStream, current) {
        stopSilenceMonitor();
        if (!isHandsFree()) return;
        const AudioCtx = typeof window !== 'undefined' ? (window.AudioContext || window.webkitAudioContext) : null;
        if (!AudioCtx) return;
        try {
            vadContext = new AudioCtx();
            if (vadContext.state === 'suspended') vadContext.resume?.().catch(() => null);
            const source = vadContext.createMediaStreamSource(new MediaStream(mediaStream.getAudioTracks()));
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
                if (current !== generation || !isHandsFree() || recorder?.state !== 'recording') {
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
                setVoiceMeter(Math.min(100, rms * 1400));
                if (calibFrames < 3) {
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
                    if (speechFrames === 2) {
                        status('Hearing you speak — pause ~2s when finished.');
                    }
                } else if (speechFrames >= 2 && elapsed >= 1800 && rms <= quietThreshold) {
                    if (quietStart === null) quietStart = performance.now();
                    else if (performance.now() - quietStart >= 2000) {
                        stopSilenceMonitor();
                        if (recorder?.state === 'recording') {
                            status('Pause detected — wrapping up your answer…');
                            recorder.stop();
                        }
                    }
                }
            }, 120);
        } catch {
            stopSilenceMonitor();
        }
    }

    async function record() {
        clearAutoRecordTimer();
        if (busy || !session || session.status !== 'active') return;
        if (!isHandsFree() && element('transcript').value.trim() && !window.confirm('Replace this unsent draft with a new recording?')) return;
        if (!stream?.getAudioTracks().some(track => track.readyState === 'live')) await connectDevices();
        if (!stream?.getAudioTracks().some(track => track.readyState === 'live')) return;
        if (typeof MediaRecorder === 'undefined') {
            status('Audio recording unsupported here. Use Type answer below.', true);
            element('session')?.classList.add('spoken-manual-open');
            return;
        }
        stopPlayback();
        const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/webm'].find(type => MediaRecorder.isTypeSupported(type));
        if (!mimeType) {
            status('No supported recording codec. Use Type answer below.', true);
            element('session')?.classList.add('spoken-manual-open');
            return;
        }
        const chunks = [];
        let size = 0;
        let tooLarge = false;
        ignoreNextRecorderResult = false;
        const current = generation;
        try {
            recorder = new MediaRecorder(new MediaStream(stream.getAudioTracks()), { mimeType, audioBitsPerSecond: 64000 });
            recorder.ondataavailable = event => {
                size += event.data.size;
                if (size > 8 * 1024 * 1024) { tooLarge = true; if (recorder?.state === 'recording') recorder.stop(); }
                else chunks.push(event.data);
            };
            recorder.onerror = () => { setOrbState('idle'); stopDevices(); status('Recording failed. Type answer below or reconnect.', true); };
            recorder.onstop = async () => {
                stopSilenceMonitor();
                setOrbState('idle');
                if (timer) clearInterval(timer);
                timer = null;
                duration = Math.min(180, (performance.now() - recordingStarted) / 1000);
                recorder = null;
                if (ignoreNextRecorderResult || current !== generation) {
                    ignoreNextRecorderResult = false;
                    refreshButtons();
                    return;
                }
                if (tooLarge) { status('Recording exceeded 8 MB. Record a shorter answer.', true); refreshButtons(); return; }
                recordingBlob = new Blob(chunks, { type: mimeType });
                element('timer').textContent = `${Math.round(duration)}s recorded`;
                refreshButtons();
                await transcribeRecording();
            };
            recordingStarted = performance.now();
            duration = 0;
            recordingBlob = null;
            recorder.start(1000);
            setOrbState('listening');
            startSilenceMonitor(stream, current);
            timer = setInterval(() => {
                const seconds = Math.floor((performance.now() - recordingStarted) / 1000);
                element('timer').textContent = `Listening ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')} / 3:00`;
                if (seconds >= 180 && recorder?.state === 'recording') recorder.stop();
            }, 250);
            status(isHandsFree() ? 'Listening… speak naturally (auto-advances ~2s after you pause).' : 'Recording… click Finish answer now when done.');
            refreshButtons();
        } catch {
            setOrbState('idle');
            stopDevices();
            status('Could not start microphone recording. Use Type answer below.', true);
        }
    }

    async function triggerProctorViolation(eventType, reasonText) {
        if (!proctoredActive || !session || session.status !== 'active') return;
        const now = Date.now();
        if (now - lastViolationAt < 1200) return;
        lastViolationAt = now;

        clearAutoRecordTimer();
        stopSilenceMonitor();
        stopPlayback();
        if (recorder?.state === 'recording') {
            ignoreNextRecorderResult = true;
            try { recorder.stop(); } catch {}
        }

        integrityWarnings += 1;
        updateProctorBadge();
        try {
            const res = await call('/integrity', { session_id: session.session_id, event_type: eventType });
            const info = await res.json();
            integrityWarnings = info.warnings ?? integrityWarnings;
            updateProctorBadge();
            if (info.terminated) {
                await finishAndRenderReport(true);
                return;
            }
        } catch {}

        if (integrityWarnings >= 3) {
            await finishAndRenderReport(true);
            return;
        }
        if (element('proctor-reason')) element('proctor-reason').textContent = reasonText;
        if (element('proctor-count')) element('proctor-count').textContent = `Integrity warning ${integrityWarnings} of 3 — reaching 3 warnings ends the assessment.`;
        show('proctor-gate', true);
    }

    async function finishAndRenderReport(terminatedByProctor = false) {
        const activeSessionId = session?.session_id;
        exitImmersiveMode();
        cancelWork();
        if (!activeSessionId) return;
        busy = true;
        refreshButtons();
        status(terminatedByProctor ? 'Session ended due to repeated fullscreen/tab-switch violations.' : 'Devices stopped. Preparing your session review…', terminatedByProctor);
        try {
            const data = await (await call('/end', { session_id: activeSessionId })).json();
            if (session) session.status = 'ended';
            recordingBlob = null;
            renderReport(data.summary);
        } catch (error) {
            status(error.message + ' Your devices are off. Resume the session to retry ending it.', true);
        } finally {
            busy = false;
            refreshButtons();
        }
    }

    function renderReport(report) {
        exitImmersiveMode();
        stopDevices();
        show('session', false); show('setup', false); show('report', true);
        const integrityNote = report.integrity?.proctored
            ? (report.integrity.warnings
                ? ` Exam simulation proctor log: ${report.integrity.warnings} warning(s)${report.integrity.ended_by_proctor ? ' (session terminated after reaching limit).' : '.'}`
                : ' Exam simulation proctor log: 0 fullscreen/focus warnings.')
            : ' Session mode: Practice mode (flexible, unproctored).';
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
            if (turn.review.interviewer_thought) section.append(textNode('p', 'Interviewer evaluation note: ' + turn.review.interviewer_thought));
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
            if (metrics.hedge_phrases !== undefined) styleExtras.push(`${metrics.hedge_phrases} hedge phrases`);
            const wpmText = metrics.estimated_words_per_minute === null ? '' : ` · approximately ${metrics.estimated_words_per_minute} words/minute (recording-time estimate)`;
            section.appendChild(textNode('p', `${metrics.words} words · ${metrics.filler_phrases} filler phrases` + (styleExtras.length ? ` · ${styleExtras.join(' · ')}` : '') + wpmText, 'spoken-small'));
            section.appendChild(textNode('p', metrics.note, 'spoken-small'));
            element('review-turns').appendChild(section);
        });
        status(report.answered ? 'Session complete. Review your evidence and pick one area to practice next.' : 'Session ended without a submitted answer. No scores were fabricated.');
        element('report').setAttribute('tabindex', '-1');
        element('report').focus();
    }

    async function toggleCamera() {
        if (cameraBusy) return;
        const btn = element('camera-toggle');
        const activeVideoTracks = stream?.getVideoTracks().filter(t => t.readyState === 'live') || [];

        if (activeVideoTracks.length) {
            syncVideoElements([]);
            if (element('camera')) element('camera').checked = false;
            activeVideoTracks.forEach(track => {
                try { stream.removeTrack(track); } catch {}
                try { track.stop(); } catch {}
            });
            return;
        }

        if (!element('consent')?.checked) {
            status('Read and accept the audio/transcript notice before enabling camera.', true);
            return;
        }
        if (!navigator.mediaDevices?.getUserMedia || !window.isSecureContext) {
            status('Camera preview requires HTTPS or localhost.', true);
            return;
        }

        cameraBusy = true;
        if (btn) { btn.disabled = true; btn.textContent = 'Starting camera…'; }
        suppressBlurGuard = true;
        const current = generation;
        try {
            const camMedia = await navigator.mediaDevices.getUserMedia({
                video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
                audio: false,
            });
            if (current !== generation) {
                camMedia.getTracks().forEach(t => t.stop());
                return;
            }
            const camTracks = camMedia.getVideoTracks();
            if (!stream) stream = new MediaStream();
            camTracks.forEach(t => stream.addTrack(t));
            syncVideoElements(camTracks);
            if (element('camera')) element('camera').checked = camTracks.length > 0;
        } catch {
            syncVideoElements([]);
            if (element('camera')) element('camera').checked = false;
            status('Camera permission unavailable. Voice and microphone continue working.');
        } finally {
            cameraBusy = false;
            if (btn) btn.disabled = false;
            setTimeout(() => { suppressBlurGuard = false; }, 350);
        }
    }

    element('count')?.addEventListener('change', renderCriteriaPreview);
    element('type')?.addEventListener('change', renderCriteriaPreview);
    element('proctor-mode')?.addEventListener('change', renderCriteriaPreview);
    element('turn-mode')?.addEventListener('change', () => {
        if (element('auto-submit')) element('auto-submit').checked = element('turn-mode').value === 'handsfree';
    });

    async function openSpokenStudioPreset({ domainSlug = null, interviewType = null, proctorMode = null, selectSessionId = null } = {}) {
        if (domainSlug && window.miState) {
            window.miState.domainSlug = domainSlug;
        }
        if (interviewType && element('type')) {
            element('type').value = interviewType;
        }
        if (proctorMode && element('proctor-mode')) {
            element('proctor-mode').value = proctorMode;
        }
        miEl('mi-domain-select')?.classList.add('hidden');
        show('studio', true); show('setup', true); show('session', false); show('report', false);
        renderCriteriaPreview();
        const saved = sessionStorage.getItem(storageKey);
        show('resume', Boolean(saved)); show('delete-saved', Boolean(saved));
        status('Choose your interview track, stage depth, and turn mode below, then accept the privacy notice.');
        try {
            const data = await (await call('/capabilities')).json();
            if (!data.configured) status('Spoken interviews need Groq audio access configured by the server admin.', true);
            await loadSavedSessions();
            if (selectSessionId && element('saved')) {
                const opt = [...element('saved').options].find(o => o.value === selectSessionId);
                if (opt) {
                    element('saved').value = selectSessionId;
                    show('resume', true);
                    show('delete-saved', true);
                }
            }
        } catch (error) { status(error.message, true); }
    }

    window.openSpokenStudioPreset = openSpokenStudioPreset;

    element('open').addEventListener('click', () => {
        openSpokenStudioPreset();
    });

    element('preview').addEventListener('click', async () => {
        if (busy) return;
        warmUpSpeechAndAudio();
        const current = generation;
        busy = true;
        refreshButtons();
        status('Loading voice sample…');
        try {
            const response = await call('/preview-voice', { voice: element('voice').value });
            await playBlob(await response.blob(), current);
            if (current === generation) status('Voice sample playing.');
        } catch (error) {
            if (current === generation) {
                const usedBrowser = speakWithBrowserFallback(
                    'Hello. I will explore your technical decisions and trade-offs across each stage.',
                    current,
                    `Groq voice sample unavailable (${error.message}); previewing with browser voice fallback.`
                );
                if (!usedBrowser) status('Voice sample unavailable: ' + error.message, true);
            }
        } finally {
            if (current === generation) { busy = false; refreshButtons(); }
        }
    });

    element('start').addEventListener('click', async () => {
        if (busy) return;
        if (!element('consent').checked) { status('Please check the consent box before starting.', true); return; }
        if (element('auto-submit') && element('turn-mode')) {
            element('auto-submit').checked = element('turn-mode').value === 'handsfree';
        }
        warmUpSpeechAndAudio();
        cancelWork();
        integrityWarnings = 0;
        const current = generation;
        busy = true;
        refreshButtons();
        const useExamMode = element('proctor-mode')?.value === 'exam';
        status(useExamMode ? 'Entering proctored exam fullscreen and starting interview…' : 'Starting flexible voice & camera practice session…');
        enterImmersiveMode(useExamMode);
        try {
            const projectContext = element('project-context')?.value?.trim() || '';
            const payload = {
                domain_slug: miState.domainSlug,
                target_role: element('role').value.trim(),
                interview_type: element('type')?.value || 'technical',
                difficulty: element('difficulty')?.value || 'intermediate',
                ...(projectContext ? { project_context: projectContext } : {}),
                num_questions: Number(element('count').value),
                voice: element('voice').value,
                proctored: useExamMode,
                consent: true
            };
            const data = await (await call('/start', payload)).json();
            if (current !== generation) return;
            renderQuestion(data);
            await connectDevices();
            busy = false;
            refreshButtons();
            await speakQuestion();
        } catch (error) {
            if (current === generation) {
                exitImmersiveMode();
                status(error.message, true);
            }
        } finally {
            if (current === generation) { busy = false; refreshButtons(); }
        }
    });

    element('resume').addEventListener('click', async () => {
        if (!element('consent').checked) { status('Accept the notice to resume this session.', true); return; }
        if (busy) return;
        warmUpSpeechAndAudio();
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
                renderQuestion(data);
                await connectDevices();
                busy = false;
                refreshButtons();
                await speakQuestion();
            }
        } catch (error) {
            exitImmersiveMode();
            if (current === generation) status(error.message + ' You may delete the saved session and start again.', true);
        } finally {
            if (current === generation) { busy = false; refreshButtons(); }
        }
    });

    element('submit').addEventListener('click', submitConfirmedAnswer);
    element('retry-submit')?.addEventListener('click', submitConfirmedAnswer);

    async function handleManualEndClick() {
        if (busy || !session) return;
        suppressBlurGuard = true;
        try {
            if (element('transcript').value.trim()) {
                if (!window.confirm('You still have an unsent draft answer in the text box. End without submitting it?')) return;
            } else if (session.answered === 0) {
                if (!window.confirm('No answers have been submitted yet. End proctored interview with an empty review?')) return;
            }
        } finally {
            setTimeout(() => { suppressBlurGuard = false; }, 350);
        }
        await finishAndRenderReport(false);
    }

    element('end').addEventListener('click', handleManualEndClick);
    element('fullscreen-exit')?.addEventListener('click', handleManualEndClick);

    element('proctor-resume')?.addEventListener('click', () => {
        warmUpSpeechAndAudio();
        show('proctor-gate', false);
        enterImmersiveMode(true);
        if (session?.status === 'active') speakQuestion();
    });
    element('proctor-end')?.addEventListener('click', () => finishAndRenderReport(false));

    element('manual-toggle')?.addEventListener('click', () => {
        const opened = element('session')?.classList.toggle('spoken-manual-open');
        if (opened) element('transcript')?.focus();
    });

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
            element('transcript').value = '';
            show('report', false); show('session', false); show('setup', true); show('resume', false); show('delete-saved', false);
            status('Session transcript and feedback deleted.');
            await loadSavedSessions();
        } catch (error) {
            status(error.message, true);
        } finally {
            busy = false;
            refreshButtons();
        }
    }

    element('back').addEventListener('click', () => { exitImmersiveMode(); cancelWork(); recordingBlob = null; show('studio', false); miShowPanel('mi-domain-select'); miPageShowModeStep(); });
    element('again').addEventListener('click', async () => { exitImmersiveMode(); cancelWork(); show('report', false); show('setup', true); renderCriteriaPreview(); try { await loadSavedSessions(); } catch (error) { status(error.message, true); } });
    element('delete').addEventListener('click', deleteSaved);
    element('delete-saved').addEventListener('click', deleteSaved);
    element('record').addEventListener('click', record);
    element('stop').addEventListener('click', () => { stopSilenceMonitor(); if (recorder?.state === 'recording') recorder.stop(); });
    element('retry-transcript').addEventListener('click', transcribeRecording);
    element('replay').addEventListener('click', () => { warmUpSpeechAndAudio(); speakQuestion(); });
    element('reconnect').addEventListener('click', () => { if (!busy && recorder?.state !== 'recording') connectDevices(); });
    element('camera-toggle').addEventListener('click', toggleCamera);
    element('hide-question').addEventListener('click', () => {
        const concealed = element('question').classList.toggle('spoken-question-concealed');
        element('hide-question').setAttribute('aria-pressed', String(concealed));
        element('hide-question').textContent = concealed ? 'Show question' : 'Hide question';
    });

    // Proctoring integrity enforcement while interview is active
    document.addEventListener('fullscreenchange', () => {
        if (proctoredActive && !document.fullscreenElement && session?.status === 'active') {
            triggerProctorViolation('fullscreen_exit', 'You exited fullscreen mode. Proctored interviews require fullscreen to stay active.');
        }
    });
    document.addEventListener('visibilitychange', () => {
        if (document.hidden && proctoredActive && session?.status === 'active') {
            triggerProctorViolation('tab_switch', 'You switched tabs or left the browser window during a proctored assessment.');
        }
    });
    window.addEventListener('blur', () => {
        if (suppressBlurGuard || !proctoredActive || session?.status !== 'active') return;
        setTimeout(() => {
            if (!suppressBlurGuard && proctoredActive && session?.status === 'active' && !document.hasFocus()) {
                triggerProctorViolation('window_blur', 'Focus left the assessment window (another app or screen clicked).');
            }
        }, 250);
    });
    element('studio')?.addEventListener('copy', (e) => {
        if (proctoredActive && e.target?.id !== 'spoken-transcript') e.preventDefault();
    });
    element('studio')?.addEventListener('cut', (e) => {
        if (proctoredActive && e.target?.id !== 'spoken-transcript') e.preventDefault();
    });
    element('studio')?.addEventListener('contextmenu', (e) => {
        if (proctoredActive && e.target?.id !== 'spoken-transcript') e.preventDefault();
    });
    document.addEventListener('keydown', (e) => {
        if (proctoredActive && (e.ctrlKey || e.metaKey) && ['k', 'f', 'p'].includes(e.key.toLowerCase())) {
            e.preventDefault();
            e.stopPropagation();
        }
    }, true);

    window.addEventListener('pagehide', () => { exitImmersiveMode(); cancelWork(); recordingBlob = null; });
});
