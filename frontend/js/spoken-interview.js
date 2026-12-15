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
    let pendingSpokenAnswer = '';
    let duration = 0;
    let timer = null;
    let recordingStarted = 0;
    let vadTimer = null;
    let vadContext = null;
    let autoRecordTimer = null;
    let busy = false;
    let cameraBusy = false;
    let generation = 0;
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

    const isHandsFree = () => (element('turn-mode')?.value || 'handsfree') === 'handsfree';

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

    function requestImmersive() {
        if (!isHandsFree()) return Promise.resolve();
        document.body.classList.add('spoken-immersive-active');
        const stage = element('studio');
        if (stage?.requestFullscreen && !document.fullscreenElement) {
            try { return stage.requestFullscreen().catch(() => {}); } catch { return Promise.resolve(); }
        }
        return Promise.resolve();
    }

    function leaveImmersive() {
        document.body.classList.remove('spoken-immersive-active');
        element('session')?.classList.remove('spoken-immersive');
        if (document.fullscreenElement && document.exitFullscreen) {
            try { document.exitFullscreen().catch(() => {}); } catch {}
        }
    }

    function renderCriteriaPreview() {
        const box = element('criteria-box');
        if (!box) return;
        const count = element('count')?.value || '5';
        const track = element('type')?.value || 'technical';
        const stages = STAGE_CRITERIA[count] || STAGE_CRITERIA['5'];
        box.replaceChildren();
        const heading = textNode('strong', `Round plan (${count} stages) · Evaluates Clarity, Relevance, Specific Evidence, Technical Reasoning & Conciseness`);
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
    }

    function clearAutoRecordTimer() {
        if (autoRecordTimer) { clearTimeout(autoRecordTimer); autoRecordTimer = null; }
    }

    function stopPlayback() {
        clearAutoRecordTimer();
        if (audio) { audio.pause(); audio.src = ''; audio = null; }
        if (audioURL) { URL.revokeObjectURL(audioURL); audioURL = null; }
        if (typeof window !== 'undefined' && window.speechSynthesis) {
            try { window.speechSynthesis.cancel(); } catch {}
        }
    }

    function scheduleAutoNextTurn(current, delay = 420) {
        clearAutoRecordTimer();
        if (!isHandsFree() || current !== generation || !session || session.status !== 'active') return;
        const hasAudioInput = stream?.getAudioTracks().some(t => t.readyState === 'live');
        if (!hasAudioInput) {
            status('Your microphone is not connected. Select Start microphone or Reconnect devices to continue.');
            return;
        }
        status('Interviewer finished. Starting your microphone in a moment…');
        autoRecordTimer = setTimeout(() => {
            autoRecordTimer = null;
            if (current === generation && isHandsFree() && !busy && session?.status === 'active' && recorder?.state !== 'recording') {
                record();
            }
        }, delay);
    }

    function speakWithBrowserFallback(text, current, note = '', onFinished = null) {
        if (current !== generation || typeof window === 'undefined' || !window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') {
            return false;
        }
        try {
            window.speechSynthesis.cancel();
            const utterance = new SpeechSynthesisUtterance(String(text || ''));
            utterance.lang = 'en-US';
            utterance.rate = 1.0;
            const voices = window.speechSynthesis.getVoices?.() || [];
            const english = voices.find(v => /^en/i.test(v.lang));
            if (english) utterance.voice = english;
            utterance.onend = () => {
                if (current !== generation) return;
                if (onFinished) onFinished();
                else status('Your turn. Start the microphone when you are ready.');
            };
            window.speechSynthesis.speak(utterance);
            status(note || 'Interviewer speaking (browser speech)…');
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
        if (recorder?.state === 'recording') { recorder.onstop = null; recorder.stop(); }
        recorder = null;
        if (stream) stream.getTracks().forEach(track => track.stop());
        stream = null;
        if (element('video')) element('video').srcObject = null;
        if (element('video-backdrop')) element('video-backdrop').srcObject = null;
        show('camera-placeholder', true);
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
            status('Camera and microphone need HTTPS or localhost. Open this page securely to practice aloud.', true);
            return;
        }
        stopDevices();
        let audioTracks = [];
        let videoTracks = [];
        let audioError = '';
        let videoError = '';
        try {
            const audioMedia = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: false });
            audioTracks = audioMedia.getAudioTracks();
        } catch (error) { audioError = error?.name || 'permission unavailable'; }
        if (element('camera').checked) {
            try {
                const videoMedia = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 960 } } });
                videoTracks = videoMedia.getVideoTracks();
            } catch (error) { videoError = error?.name || 'permission unavailable'; }
        }
        if (current !== generation) { [...audioTracks, ...videoTracks].forEach(track => track.stop()); return; }
        stream = new MediaStream([...audioTracks, ...videoTracks]);
        element('video').srcObject = videoTracks.length ? new MediaStream(videoTracks) : null;
        if (element('video-backdrop')) element('video-backdrop').srcObject = videoTracks.length ? new MediaStream(videoTracks) : null;
        if (videoTracks.length) {
            element('video').play?.().catch(() => {});
            element('video-backdrop')?.play?.().catch(() => {});
        }
        show('camera-placeholder', videoTracks.length === 0);
        element('camera-toggle').textContent = videoTracks.length ? 'Turn camera off' : 'Turn camera on';
        if (!audioTracks.length) status(`Microphone unavailable${audioError ? ` (${audioError})` : ''}. Enable it to answer aloud.`, true);
        else if (element('camera').checked && !videoTracks.length) status(`Microphone ready. Camera unavailable${videoError ? ` (${videoError})` : ''}; reconnect the camera if needed.`);
        else status(videoTracks.length ? 'Camera preview is local. The microphone is ready.' : 'Microphone ready. Camera is off.');
        audioTracks.forEach(track => track.addEventListener('ended', () => {
            if (stream?.getAudioTracks().includes(track)) { stopDevices(); status('Microphone disconnected. Reconnect devices to continue the spoken interview.', true); }
        }));
    }

    async function playBlob(blob, current, onFinished = null) {
        if (current !== generation) return;
        stopPlayback();
        audioURL = URL.createObjectURL(blob);
        audio = new Audio(audioURL);
        audio.onended = () => {
            if (current !== generation) return;
            if (onFinished) onFinished();
            else status('Your turn. Start the microphone when you are ready.');
        };
        await audio.play();
    }

    async function speakQuestion() {
        if (!session || busy || recorder?.state === 'recording') return;
        const current = generation;
        busy = true;
        refreshButtons();
        status('Preparing the interviewer’s response…');
        const fullLine = session.reaction ? `${session.reaction} ${session.question}` : session.question;
        const finishTurn = () => {
            if (current !== generation) return;
            if (isHandsFree()) scheduleAutoNextTurn(current);
            else status('Your turn. Start the microphone when you are ready.');
        };
        try {
            if (!questionAudio) {
                const response = await call('/speech', { session_id: session.session_id, question_number: session.question_number });
                if (!response.headers.get('content-type')?.includes('audio/')) throw new Error('The service did not return playable audio.');
                questionAudio = await response.blob();
            }
            await playBlob(questionAudio, current, finishTurn);
            if (current === generation) status('Interviewer speaking…');
        } catch (error) {
            if (current !== generation) return;
            const spokeFallback = speakWithBrowserFallback(
                fullLine,
                current,
                `Using browser speech (${error.message}). Click Listen / Replay question anytime.`,
                finishTurn
            );
            if (!spokeFallback) {
                status('Voice playback unavailable (' + error.message + '). Read the question below or click Listen / Replay question.', true);
            }
        } finally {
            if (current === generation) { busy = false; refreshButtons(); }
        }
    }

    function renderQuestion(data) {
        session = data;
        pendingSpokenAnswer = '';
        element('session').classList.toggle('spoken-immersive', isHandsFree());
        document.body.classList.toggle('spoken-immersive-active', isHandsFree());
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
            stageEl.textContent = `${stageLabel} · Evaluates: ${stageCriteria}`;
        }
        element('interviewer-label').textContent = `${data.voice[0].toUpperCase() + data.voice.slice(1)} / AI interviewer`;
        element('timer').textContent = 'Not recording';
        show('setup', false); show('session', true); show('report', false); show('retry-transcript', false); show('retry-submit', false);
        refreshButtons();
        element('question').focus();
    }

    async function submitConfirmedAnswer(answerOverride = null) {
        if (busy || !session || recorder?.state === 'recording') return;
        const answer = (typeof answerOverride === 'string' ? answerOverride : element('transcript').value).trim();
        if (!answer) { status(isHandsFree() ? 'I did not catch that answer. I will listen again.' : 'Record or type an answer before sending.', true); return; }
        stopPlayback();
        const current = generation;
        busy = true;
        refreshButtons();
        status('Evaluating your answer, forming thoughts, and preparing the next follow-up…');
        try {
            const data = await (await call('/answer', {
                session_id: session.session_id,
                question_number: session.question_number,
                answer,
                duration_seconds: duration,
                delivery: duration > 0 ? 'spoken' : 'typed'
            })).json();
            if (current !== generation) return;
            pendingSpokenAnswer = '';
            recordingBlob = null;
            session = data;
            if (data.done) {
                renderReport(data.summary);
            } else {
                renderQuestion(data);
                busy = false;
                refreshButtons();
                await speakQuestion();
            }
        } catch (error) {
            if (current === generation) {
                if (isHandsFree() && answerOverride !== null) {
                    pendingSpokenAnswer = answer;
                    show('retry-submit', true);
                    status(error.message + ' Your transcribed answer is saved here. Retry sending it when the connection is back.', true);
                } else {
                    status(error.message + ' Your draft text is preserved below—click Send answer to retry.', true);
                }
            }
        } finally {
            if (current === generation) { busy = false; refreshButtons(); }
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
            const transcript = typeof data.transcript === 'string' ? data.transcript.trim() : '';
            if (isHandsFree() && transcript) {
                pendingSpokenAnswer = transcript;
                busy = false;
                refreshButtons();
                await submitConfirmedAnswer(transcript);
                return;
            }
            recordingBlob = null;
            element('transcript').value = transcript;
            if (isHandsFree()) {
                pendingSpokenAnswer = '';
                show('retry-transcript', false);
                status('I did not catch a clear answer. Take a breath; I am reopening the microphone.');
                scheduleAutoNextTurn(current, 900);
                return;
            }
            status('Transcript ready below. Review or edit it, then send your answer to continue.');
            element('transcript').focus();
        } catch (error) {
            if (current === generation) {
                show('retry-transcript', true);
                status(error.message + (isHandsFree() ? ' Retry transcription, or reconnect your microphone.' : ' Retry transcription without re-recording, or edit the transcript.'), true);
            }
        } finally {
            if (current === generation) { busy = false; refreshButtons(); }
        }
    }

    async function startSilenceMonitor(mediaStream, current) {
        stopSilenceMonitor();
        if (!isHandsFree()) return;
        const AudioCtx = typeof window !== 'undefined' ? (window.AudioContext || window.webkitAudioContext) : null;
        if (!AudioCtx) return;
        try {
            vadContext = new AudioCtx();
            if (vadContext.state === 'suspended') await vadContext.resume().catch(() => {});
            const source = vadContext.createMediaStreamSource(new MediaStream(mediaStream.getAudioTracks()));
            const analyser = vadContext.createAnalyser();
            analyser.fftSize = 1024;
            source.connect(analyser);
            const samples = new Uint8Array(analyser.fftSize);
            let speechFrames = 0;
            let quietStart = null;
            let ambientRms = 0.004;
            let lastQuietRms = ambientRms;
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
                const elapsed = performance.now() - recordingStarted;
                if (speechFrames === 0 && elapsed < 1200) {
                    ambientRms = ambientRms * 0.8 + rms * 0.2;
                    lastQuietRms = ambientRms;
                }
                const speechThreshold = Math.min(0.045, Math.max(0.009, lastQuietRms * 2.2, ambientRms + 0.006));
                if (rms > speechThreshold) {
                    speechFrames += 1;
                    quietStart = null;
                } else if (speechFrames >= 3 && elapsed >= 1800) {
                    if (quietStart === null) quietStart = performance.now();
                    else if (performance.now() - quietStart >= 1700) {
                        stopSilenceMonitor();
                        if (recorder?.state === 'recording') {
                            status('Pause detected — wrapping up your answer…');
                            recorder.stop();
                        }
                    }
                } else if (speechFrames === 0 && elapsed >= 25000) {
                    stopSilenceMonitor();
                    if (recorder?.state === 'recording') {
                        status('I could not hear speech. I will reopen the microphone so you can try again.', true);
                        recorder.stop();
                    }
                }
            }, 120);
        } catch {
            stopSilenceMonitor();
        }
    }

    async function record() {
        clearAutoRecordTimer();
        if (busy || !session) return;
        if (!isHandsFree() && element('transcript').value.trim() && !window.confirm('Replace this unsent draft with a new recording?')) return;
        if (!stream?.getAudioTracks().some(track => track.readyState === 'live')) await connectDevices();
        if (!stream?.getAudioTracks().some(track => track.readyState === 'live')) return;
        if (typeof MediaRecorder === 'undefined') { status('This browser cannot record audio. Type an answer below.', true); return; }
        stopPlayback();
        const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/webm'].find(type => MediaRecorder.isTypeSupported(type));
        if (!mimeType) { status('No supported audio recording format. Type your answer below.', true); return; }
        const chunks = [];
        let size = 0;
        let tooLarge = false;
        const current = generation;
        try {
            recorder = new MediaRecorder(new MediaStream(stream.getAudioTracks()), { mimeType, audioBitsPerSecond: 64000 });
            recorder.ondataavailable = event => {
                size += event.data.size;
                if (size > 8 * 1024 * 1024) { tooLarge = true; if (recorder?.state === 'recording') recorder.stop(); }
                else chunks.push(event.data);
            };
            recorder.onerror = () => { stopDevices(); status('Recording failed. Reconnect devices or type your answer.', true); };
            recorder.onstop = async () => {
                stopSilenceMonitor();
                if (timer) clearInterval(timer);
                timer = null;
                duration = Math.min(180, (performance.now() - recordingStarted) / 1000);
                recorder = null;
                if (current !== generation) return;
                if (tooLarge) { status('Recording exceeded 8 MB. Record a shorter answer.', true); refreshButtons(); return; }
                recordingBlob = new Blob(chunks, { type: mimeType });
                element('timer').textContent = `${Math.round(duration)} seconds recorded`;
                refreshButtons();
                await transcribeRecording();
            };
            recordingStarted = performance.now();
            duration = 0;
            recordingBlob = null;
            recorder.start(1000);
            startSilenceMonitor(stream, current);
            timer = setInterval(() => {
                const seconds = Math.floor((performance.now() - recordingStarted) / 1000);
                element('timer').textContent = `Recording ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')} / 3:00`;
                if (seconds >= 180 && recorder?.state === 'recording') recorder.stop();
            }, 250);
            status(isHandsFree() ? 'Listening… your answer will be transcribed and sent after you pause.' : 'Recording audio… Select Finish answer now when you are done.');
            refreshButtons();
        } catch {
            stopDevices();
            status('Could not start recording. Reconnect devices or type your answer.', true);
        }
    }

    function renderReport(report) {
        leaveImmersive();
        stopDevices();
        show('session', false); show('setup', false); show('report', true);
        element('report-limitations').textContent = report.limitations;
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

    element('count')?.addEventListener('change', renderCriteriaPreview);
    element('type')?.addEventListener('change', renderCriteriaPreview);
    element('turn-mode')?.addEventListener('change', () => {
        if (element('auto-submit')) element('auto-submit').checked = element('turn-mode').value === 'handsfree';
    });

    element('open').addEventListener('click', async () => {
        miEl('mi-domain-select').classList.add('hidden');
        show('studio', true); show('setup', true); show('session', false); show('report', false);
        renderCriteriaPreview();
        const saved = sessionStorage.getItem(storageKey);
        show('resume', Boolean(saved)); show('delete-saved', Boolean(saved));
        status('Choose your interview track, stage depth, and turn mode below, then accept the privacy notice.');
        try {
            const data = await (await call('/capabilities')).json();
            if (!data.configured) status('Spoken interviews need Groq audio access configured by the server admin.', true);
            await loadSavedSessions();
        } catch (error) { status(error.message, true); }
    });

    element('preview').addEventListener('click', async () => {
        if (busy) return;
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
        void requestImmersive();
        cancelWork();
        const current = generation;
        busy = true;
        refreshButtons();
        status('Starting your tailored interview round…');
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
            if (current === generation) status(error.message, true);
        } finally {
            if (current === generation) { busy = false; refreshButtons(); }
        }
    });

    element('resume').addEventListener('click', async () => {
        if (!element('consent').checked) { status('Accept the notice to resume this session.', true); return; }
        if (busy) return;
        void requestImmersive();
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
            if (data.status !== 'active') renderReport(data.summary);
            else {
                renderQuestion(data);
                await connectDevices();
                busy = false;
                refreshButtons();
                await speakQuestion();
            }
        } catch (error) {
            if (current === generation) status(error.message + ' You may delete the saved session and start again.', true);
        } finally {
            if (current === generation) { busy = false; refreshButtons(); }
        }
    });

    element('submit').addEventListener('click', () => submitConfirmedAnswer());
    element('retry-submit').addEventListener('click', () => submitConfirmedAnswer(pendingSpokenAnswer));

    element('end').addEventListener('click', async () => {
        if (busy || !session) return;
        if (pendingSpokenAnswer) {
            if (!window.confirm('A transcribed answer has not been accepted yet. End the interview without including that answer in your review?')) return;
        } else if (element('transcript').value.trim()) {
            if (!window.confirm('You still have an unsent draft answer in the text box. End without submitting it?')) return;
        } else if (session.answered === 0) {
            if (!window.confirm('No answers have been submitted yet. End session with an empty review?')) return;
        }
        pendingSpokenAnswer = '';
        recordingBlob = null;
        cancelWork();
        busy = true;
        refreshButtons();
        status('Devices stopped. Preparing your session review…');
        try {
            const data = await (await call('/end', { session_id: session.session_id })).json();
            session.status = 'ended';
            recordingBlob = null;
            renderReport(data.summary);
        } catch (error) {
            status(error.message + ' Your devices are off. Resume the session to retry ending it.', true);
        } finally {
            busy = false;
            refreshButtons();
        }
    });

    async function deleteSaved() {
        const inReport = !element('report').classList.contains('hidden');
        const id = inReport ? session?.session_id : element('saved').value || sessionStorage.getItem(storageKey);
        if (!id || busy || !window.confirm('Permanently delete the saved transcript and feedback for this session?')) return;
        cancelWork();
        busy = true;
        refreshButtons();
        try {
            await call('/session/' + encodeURIComponent(id), undefined, { method: 'DELETE' });
            sessionStorage.removeItem(storageKey);
            session = null;
            recordingBlob = null;
            pendingSpokenAnswer = '';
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

    element('back').addEventListener('click', () => { cancelWork(); recordingBlob = null; show('studio', false); miShowPanel('mi-domain-select'); miPageShowModeStep(); });
    element('again').addEventListener('click', async () => { cancelWork(); show('report', false); show('setup', true); renderCriteriaPreview(); try { await loadSavedSessions(); } catch (error) { status(error.message, true); } });
    element('delete').addEventListener('click', deleteSaved);
    element('delete-saved').addEventListener('click', deleteSaved);
    element('record').addEventListener('click', record);
    element('stop').addEventListener('click', () => { stopSilenceMonitor(); if (recorder?.state === 'recording') recorder.stop(); });
    element('retry-transcript').addEventListener('click', transcribeRecording);
    element('replay').addEventListener('click', speakQuestion);
    element('reconnect').addEventListener('click', () => { if (!busy && recorder?.state !== 'recording') connectDevices(); });
    async function toggleCamera() {
        if (cameraBusy) return;
        const btn = element('camera-toggle');
        const videoEl = element('video');
        const activeVideoTracks = stream?.getVideoTracks().filter(t => t.readyState === 'live') || [];

        if (activeVideoTracks.length) {
            if (videoEl) videoEl.srcObject = null;
            if (element('video-backdrop')) element('video-backdrop').srcObject = null;
            show('camera-placeholder', true);
            if (element('camera')) element('camera').checked = false;
            if (btn) btn.textContent = 'Turn camera on';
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
            if (videoEl) { videoEl.srcObject = camTracks.length ? new MediaStream(camTracks) : null; if (camTracks.length) videoEl.play?.().catch(() => {}); }
            if (element('video-backdrop')) { element('video-backdrop').srcObject = camTracks.length ? new MediaStream(camTracks) : null; if (camTracks.length) element('video-backdrop').play?.().catch(() => {}); }
            show('camera-placeholder', camTracks.length === 0);
            if (element('camera')) element('camera').checked = camTracks.length > 0;
            if (btn) btn.textContent = camTracks.length ? 'Turn camera off' : 'Turn camera on';
        } catch {
            show('camera-placeholder', true);
            if (element('camera')) element('camera').checked = false;
            if (btn) btn.textContent = 'Turn camera on';
            status('Camera permission unavailable. Voice and microphone continue working.');
        } finally {
            cameraBusy = false;
            if (btn) btn.disabled = false;
        }
    }

    element('camera-toggle').addEventListener('click', toggleCamera);
    element('fullscreen-exit').addEventListener('click', leaveImmersive);
    element('hide-question').addEventListener('click', () => {
        const concealed = element('question').classList.toggle('spoken-question-concealed');
        element('hide-question').setAttribute('aria-pressed', String(concealed));
        element('hide-question').textContent = concealed ? 'Show question text' : 'Hide question text';
    });
    window.addEventListener('pagehide', () => { cancelWork(); recordingBlob = null; leaveImmersive(); });
    document.addEventListener('visibilitychange', () => {
        if (document.hidden && !element('session').classList.contains('hidden')) {
            cancelWork(); recordingBlob = null; status('Practice paused because the tab was hidden. Devices are off. Reconnect to continue; confirmed answers remain saved.');
        }
    });
});
