const assert = require('node:assert/strict');
const fs = require('node:fs');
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
            await page.locator('.mi-domain-card').first().click();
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
            assert.equal(await page.locator('#spoken-transcript').count(), 0, 'manual typing textarea must be removed from hands-free room');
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
            await page.locator('#spoken-retry-transcript').click();
            await page.waitForFunction(() => document.getElementById('spoken-progress').textContent.includes('2 of 3') && document.getElementById('spoken-question').textContent.includes('Leaf'));
            await page.locator('#spoken-transcript-toggle').click();
            await page.waitForSelector('#spoken-transcript-drawer:not(.hidden)');
            assert.ok((await page.locator('#spoken-transcript-log').innerText()).includes('Leaf'));
            await page.locator('#spoken-drawer-close').click();
            const savedIdentifier = await page.evaluate(() => sessionStorage.getItem('spoken-interview:fixture-user'));
            await page.reload({ waitUntil: 'networkidle' });
            await page.locator('.mi-domain-card').first().click();
            await page.locator('#spoken-open').click();
            await page.locator('#spoken-consent').check();
            await page.locator('#spoken-saved').selectOption(savedIdentifier);
            await page.locator('#spoken-resume').click();
            await page.waitForFunction(() => document.getElementById('spoken-progress').textContent.includes('2 of 3'));
            await page.waitForFunction(() => document.getElementById('spoken-progress').textContent.includes('3 of 3'), { timeout: 20000 });
            await page.waitForSelector('#spoken-report:not(.hidden)', { timeout: 25000 });
            assert.equal(await page.locator('#spoken-video').evaluate(video => video.srcObject), null);
            assert.equal(await page.locator('.spoken-review-turn').count(), 3);
            assert.ok((await page.locator('#spoken-report').innerText()).includes('Leaf'));
            assert.ok((await page.locator('#spoken-report-limitations').innerText()).includes('eye contact'));
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
            await page.screenshot({ path: `artifacts/spoken/report-${width}.png`, fullPage: true });
            const deletedIdentifier = await page.evaluate(() => sessionStorage.getItem('spoken-interview:fixture-user'));
            await page.locator('#spoken-delete').click();
            await page.waitForFunction(() => {
                const el = document.getElementById('spoken-setup-status');
                return el && el.textContent.includes('deleted');
            });
            assert.equal((await context.request.get(base + '/mock-interview/spoken/session/' + deletedIdentifier)).status(), 404);
            assert.deepEqual(errors, []);
            console.log(JSON.stringify({ width, consent: true, separate_camera_and_mic: true, no_typing_box: true, transcript_drawer: true, silence_auto_stop: true, hands_free_transcribe_submit_follow_up: true, transcription_retry: true, saved_session_audio_resume: true, report: true, deleted: true, transcription_requests: transcriptionRequests }));
            await context.close();
            await browser.close();
            browser = await launch();
        }
        // Camera-denied case must still keep mic working without blocking recording!
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
        await context.addInitScript(() => {
            localStorage.setItem('access_token', 'fixture-not-real');
            localStorage.setItem('user', JSON.stringify({ id: 'fixture-user', name: 'Alex Morgan' }));
            const origGUM = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
            navigator.mediaDevices.getUserMedia = async (constraints) => {
                if (constraints && constraints.video) throw new DOMException('Camera blocked by user', 'NotAllowedError');
                return origGUM(constraints);
            };
            window.confirm = () => true;
        });
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(base + '/mock-interview');
        await page.locator('.mi-domain-card').first().click();
        await page.locator('#spoken-open').click();
        await page.locator('#spoken-consent').check();
        await page.locator('#spoken-count').selectOption('3');
        await page.locator('#spoken-start').click();
        await page.waitForSelector('#spoken-session:not(.hidden)');
        await page.waitForFunction(() => !document.getElementById('spoken-stop').disabled, { timeout: 15000 });
        assert.equal(await page.locator('#spoken-video').evaluate(video => video.srcObject), null);
        assert.deepEqual(errors, []);
        console.log(JSON.stringify({ camera_denied_mic_still_records: true }));
        await context.close();
    } finally { await browser.close(); }
}
main().catch(error => { console.error(error.stack); process.exitCode = 1; });
