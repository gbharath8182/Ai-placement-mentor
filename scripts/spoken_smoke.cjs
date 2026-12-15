const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.argv[2] || 'playwright');
const base = process.argv[3] || 'http://127.0.0.1:8882';

async function main() {
    assert.ok(['127.0.0.1', 'localhost'].includes(new URL(base).hostname), 'Use only the isolated spoken interview fixture server');
    const launch = () => chromium.launch({ channel: 'msedge', headless: true, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
    let browser = await launch();
    fs.mkdirSync('artifacts/spoken', { recursive: true });
    try {
        for (const width of [1440, 390]) {
            const context = await browser.newContext({ viewport: { width, height: 1000 } });
            await context.addInitScript(() => {
                localStorage.setItem('access_token', 'fixture-not-real');
                localStorage.setItem('user', JSON.stringify({ id: 'fixture-user', name: 'Alex Morgan', profile: { experience_level: 'fresher' } }));
                localStorage.setItem('theme', 'light');
                window.confirm = () => true;
                const SyntheticAudioContext = class {
                    constructor() { this.state = 'running'; this.startedAt = performance.now(); }
                    createMediaStreamSource() { return { connect() {} }; }
                    createAnalyser() {
                        const startedAt = this.startedAt;
                        return { fftSize: 1024, getByteTimeDomainData(samples) { samples.fill(performance.now() - startedAt < 850 ? 146 : 128); } };
                    }
                    resume() { this.state = 'running'; return Promise.resolve(); }
                    close() { this.state = 'closed'; return Promise.resolve(); }
                };
                Object.defineProperty(window, 'AudioContext', { configurable: true, value: SyntheticAudioContext });
            });
            const page = await context.newPage();
            await page.bringToFront();
            const errors = [];
            page.on('pageerror', error => errors.push(error.message));
            await page.goto(base + '/mock-interview', { waitUntil: 'networkidle' });
            await page.locator('.mi-domain-card').click();
            await page.locator('#spoken-open').click();
            await page.waitForLoadState('networkidle');
            await page.locator('#spoken-consent').check();
            await page.locator('#spoken-count').selectOption('3');
            await page.locator('#spoken-role').fill('Inference engineer');
            await page.locator('#spoken-preview').click();
            await page.waitForFunction(() => !document.getElementById('spoken-preview').disabled);
            await page.screenshot({ path: `artifacts/spoken/setup-${width}.png`, fullPage: true });
            await page.locator('#spoken-start').click();
            await page.waitForSelector('#spoken-session:not(.hidden)');
            await page.waitForFunction(() => !document.getElementById('spoken-stop').disabled, { timeout: 15000 });
            assert.equal(await page.locator('#spoken-video').evaluate(video => video.srcObject.getVideoTracks().length), 1);
            assert.equal(await page.locator('#spoken-session').evaluate(stage => stage.classList.contains('spoken-immersive')), true);
            assert.equal(await page.locator('#spoken-transcript').evaluate(field => getComputedStyle(field).display), 'none');
            const stageBox = await page.locator('#spoken-session').boundingBox();
            assert.ok(Math.abs(stageBox.width - width) <= 2 && Math.abs(stageBox.height - 1000) <= 2, `immersive stage should fill viewport: ${JSON.stringify(stageBox)}`);
            await page.screenshot({ path: `artifacts/spoken/room-${width}.png`, fullPage: true });
            let failedTranscription = false;
            let transcriptionRequests = 0;
            page.on('request', request => { if (request.url().includes('/mock-interview/spoken/transcribe/')) transcriptionRequests += 1; });
            await page.route(base + '/mock-interview/spoken/transcribe/**', async route => {
                if (!failedTranscription) { failedTranscription = true; return route.fulfill({ status: 503, json: { detail: 'Synthetic temporary transcription failure' } }); }
                return route.continue();
            });
            await page.waitForSelector('#spoken-retry-transcript:not(.hidden)', { timeout: 15000 });
            assert.equal(await page.locator('#spoken-stop').isDisabled(), true, 'silence detection should stop recording without a manual click');
            assert.equal(transcriptionRequests, 1);
            assert.equal(await page.locator('#spoken-transcript').inputValue(), '');
            await page.locator('#spoken-retry-transcript').click();
            await page.waitForFunction(() => document.getElementById('spoken-progress').textContent.includes('2 of 3') && document.getElementById('spoken-question').textContent.includes('Leaf'));
            assert.equal(await page.locator('#spoken-transcript').inputValue(), '', 'hands-free answers must not be copied into a typing field');
            const savedIdentifier = await page.evaluate(() => sessionStorage.getItem('spoken-interview:fixture-user'));
            await page.reload({ waitUntil: 'networkidle' });
            await page.locator('.mi-domain-card').click();
            await page.locator('#spoken-open').click();
            await page.locator('#spoken-consent').check();
            await page.locator('#spoken-saved').selectOption(savedIdentifier);
            await page.locator('#spoken-resume').click();
            await page.waitForFunction(() => document.getElementById('spoken-progress').textContent.includes('2 of 3'));
            await page.waitForFunction(() => document.getElementById('spoken-progress').textContent.includes('3 of 3'), { timeout: 18000 }).catch(async error => {
                console.error(JSON.stringify({ width, resume_status: await page.locator('#spoken-status').innerText(), question: await page.locator('#spoken-question').innerText(), timer: await page.locator('#spoken-timer').innerText(), record_disabled: await page.locator('#spoken-record').isDisabled(), stop_disabled: await page.locator('#spoken-stop').isDisabled(), microphone: await page.locator('#spoken-video').evaluate(video => video.srcObject?.getAudioTracks().map(track => track.readyState)), errors }));
                await page.screenshot({ path: `artifacts/spoken/resume-error-${width}.png`, fullPage: true });
                throw error;
            });
            await page.waitForSelector('#spoken-report:not(.hidden)', { timeout: 25000 });
            assert.equal(await page.locator('#spoken-video').evaluate(video => video.srcObject), null);
            assert.equal(await page.locator('.spoken-review-turn').count(), 3);
            assert.ok((await page.locator('#spoken-report').innerText()).includes('Leaf'));
            assert.ok((await page.locator('#spoken-report-limitations').innerText()).includes('eye contact'));
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
            await page.screenshot({ path: `artifacts/spoken/report-${width}.png`, fullPage: true });
            const deletedIdentifier = await page.evaluate(() => sessionStorage.getItem('spoken-interview:fixture-user'));
            await page.locator('#spoken-delete').click();
            await page.waitForFunction(() => document.getElementById('spoken-status').textContent.includes('deleted'));
            assert.equal((await context.request.get(base + '/mock-interview/spoken/session/' + deletedIdentifier)).status(), 404);
            assert.deepEqual(errors, []);
            console.log(JSON.stringify({ width, consent: true, synthetic_camera_and_mic: true, fullscreen_camera_stage: true, silence_auto_stop: true, hands_free_transcribe_submit_follow_up: true, transcription_retry: true, saved_session_audio_resume: true, contextual_follow_up: true, report: true, deleted: true, transcription_requests: transcriptionRequests }));
            await context.close();
            await browser.close();
            browser = await launch();
        }
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
        await context.addInitScript(() => {
            localStorage.setItem('access_token', 'fixture-not-real');
            localStorage.setItem('user', JSON.stringify({ id: 'fixture-user', name: 'Alex Morgan' }));
            Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => { throw new DOMException('Synthetic denied permission', 'NotAllowedError'); } });
            window.confirm = () => true;
        });
        const page = await context.newPage();
        page.on('pageerror', error => console.error('manual-fallback-pageerror:', error.message));
        page.on('requestfailed', request => console.error('manual-fallback-requestfailed:', request.url(), request.failure()?.errorText));
        await page.route(base + '/mock-interview/spoken/speech', route => route.fulfill({ status: 503, json: { detail: 'Synthetic audio playback unavailable' } }));
        await page.goto(base + '/mock-interview');
        await page.locator('.mi-domain-card').click();
        await page.locator('#spoken-open').click();
        await page.locator('#spoken-consent').check();
        await page.locator('#spoken-count').selectOption('3');
        await page.locator('#spoken-turn-mode').selectOption('manual');
        await page.locator('#spoken-start').click();
        await page.waitForSelector('#spoken-session:not(.hidden)');
        await page.waitForFunction(() => !document.getElementById('spoken-submit').disabled);
        assert.equal(await page.locator('#spoken-video').evaluate(video => video.srcObject), null);
        const playbackStatus = await page.locator('#spoken-status').innerText();
        assert.ok(playbackStatus.includes('Using browser speech') || playbackStatus.includes('Voice playback unavailable'), playbackStatus);
        await page.locator('#spoken-transcript').fill('I built Leaf, an inference engine. I implemented its scheduler.');
        await page.locator('#spoken-submit').click();
        await page.waitForFunction(() => document.getElementById('spoken-progress').textContent.includes('2 of'), { timeout: 12000 }).catch(async error => {
            console.error(JSON.stringify({ manual_status: await page.locator('#spoken-status').innerText(), question: await page.locator('#spoken-question').innerText(), transcript: await page.locator('#spoken-transcript').inputValue(), session_class: await page.locator('#spoken-session').getAttribute('class') }));
            throw error;
        });
        await page.waitForFunction(() => !document.getElementById('spoken-submit').disabled);
        await page.locator('#spoken-transcript').fill('Leaf uses continuous batching to share GPU work.');
        await page.locator('#spoken-submit').click();
        await page.waitForFunction(() => document.getElementById('spoken-progress').textContent.includes('3 of'));
        await page.waitForFunction(() => !document.getElementById('spoken-submit').disabled);
        await page.locator('#spoken-transcript').fill('I would evaluate Leaf with realistic request sizes and measure throughput and tail latency.');
        await page.locator('#spoken-submit').click();
        await page.waitForSelector('#spoken-report:not(.hidden)');
        assert.equal(await page.locator('.spoken-review-turn').count(), 3);
        await page.locator('#spoken-delete').click();
        await page.waitForFunction(() => document.getElementById('spoken-status').textContent.includes('deleted'));
        console.log(JSON.stringify({ denied_devices: true, tts_failure: true, typed_fallback: true, automatic_completion: true }));
        await context.close();
    } finally { await browser.close(); }
}
main().catch(error => { console.error(error.stack); process.exitCode = 1; });
