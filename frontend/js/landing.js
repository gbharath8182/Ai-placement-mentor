(function () {
    const tabs = [...document.querySelectorAll('[data-example]')];
    function select(tab, focus = false) {
        tabs.forEach(item => {
            const active = item === tab;
            item.setAttribute('aria-selected', String(active));
            item.tabIndex = active ? 0 : -1;
            document.getElementById(item.getAttribute('aria-controls')).hidden = !active;
        });
        if (focus) tab.focus();
    }
    tabs.forEach((tab, index) => {
        tab.addEventListener('click', () => select(tab));
        tab.addEventListener('keydown', event => {
            let target;
            if (event.key === 'ArrowRight') target = (index + 1) % tabs.length;
            if (event.key === 'ArrowLeft') target = (index + tabs.length - 1) % tabs.length;
            if (event.key === 'Home') target = 0;
            if (event.key === 'End') target = tabs.length - 1;
            if (target !== undefined) { event.preventDefault(); select(tabs[target], true); }
        });
    });

    const demoBtn = document.getElementById('landing-demo-btn');
    const demoStatus = document.getElementById('landing-demo-status');
    if (demoBtn) {
        demoBtn.addEventListener('click', async () => {
            demoBtn.disabled = true;
            const prev = demoBtn.textContent;
            demoBtn.textContent = 'Starting demo...';
            try {
                const res = await fetch('/auth/demo', { method: 'POST', credentials: 'same-origin' });
                if (res.ok) {
                    const data = await res.json();
                    localStorage.removeItem('access_token');
                    localStorage.removeItem('refresh_token');
                    if (data.user) localStorage.setItem('user', JSON.stringify(data.user));
                    window.location.href = '/dashboard';
                    return;
                }
                if (demoStatus) demoStatus.textContent = 'Demo login is temporarily unavailable. Please sign in or browse lessons.';
            } catch {
                if (demoStatus) demoStatus.textContent = 'Connection failed while starting demo. You can still explore public lessons.';
            } finally {
                demoBtn.disabled = false;
                demoBtn.textContent = prev;
            }
        });
    }
    const heroRunBtn = document.getElementById('hero-py-run');
    const heroCode = document.getElementById('hero-py-code');
    const heroStatus = document.getElementById('hero-py-status');
    if (heroRunBtn && heroCode && heroStatus) {
        heroRunBtn.addEventListener('click', async () => {
            if (!window.BrowserCodeRunner?.supports('python')) {
                heroStatus.textContent = 'Browser Python runner unavailable.';
                return;
            }
            heroRunBtn.disabled = true;
            heroStatus.className = 'hero-py-status';
            heroStatus.textContent = 'Loading Python WebAssembly runtime…';
            try {
                const tests = [
                    { input: '4', expected_output: 'True' },
                    { input: '7', expected_output: 'False' },
                ];
                const result = await window.BrowserCodeRunner.run('python', heroCode.value, tests, msg => {
                    heroStatus.textContent = msg;
                });
                const passed = (result.results || []).filter(r => r.passed).length;
                if (result.overall_passed) {
                    heroStatus.className = 'hero-py-status is-pass';
                    heroStatus.textContent = `✓ ${passed}/${tests.length} passed in browser — launch demo or open Lesson 1 next.`;
                } else {
                    const fail = (result.results || []).find(r => !r.passed);
                    const detail = fail?.stderr
                        ? fail.stderr.split(/\r?\n/).find(Boolean)
                        : fail ? `expected ${fail.expected}, got ${(fail.actual || '').trim() || 'nothing'}` : 'check your return logic';
                    heroStatus.className = 'hero-py-status is-fail';
                    heroStatus.textContent = `${passed}/${tests.length} passed (${detail})`;
                }
            } catch (err) {
                heroStatus.className = 'hero-py-status is-fail';
                heroStatus.textContent = err?.message || 'Could not run Python in browser.';
            } finally {
                heroRunBtn.disabled = false;
            }
        });
    }
    if (typeof navigator !== 'undefined' && navigator.onLine !== false && document.head && !document.getElementById('google-fonts-css')) {
        window.addEventListener('load', () => {
            if (navigator.onLine === false || document.getElementById('google-fonts-css')) return;
            const fonts = document.createElement('link');
            fonts.id = 'google-fonts-css';
            fonts.rel = 'stylesheet';
            fonts.href = 'https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700&family=Space+Grotesk:wght@500;600;700&display=swap';
            document.head.appendChild(fonts);
        });
    }
})();
