(function () {
    const SELF_SCRIPT_SRC = document.currentScript?.src || '';
    const ASSET_ORIGIN = (() => {
        try {
            return SELF_SCRIPT_SRC ? new URL(SELF_SCRIPT_SRC).origin : window.location.origin;
        } catch {
            return window.location.origin;
        }
    })();

    const MODEL_URL = `${ASSET_ORIGIN}/static/models/talking-avatar/viseme-model.bin`;
    const LOCAL_FEMALE_URL = `${ASSET_ORIGIN}/static/models/talking-avatar/female.glb`;

    const PRESETS = {
        hannah: { label: 'Hannah', url: LOCAL_FEMALE_URL, source: 'self-hosted' },
        freya: { label: 'Freya', url: 'https://avatars.talking-avatar.dev/freya.glb', source: 'cdn' },
        maya: { label: 'Maya', url: 'https://avatars.talking-avatar.dev/maya.glb', source: 'cdn' },
    };

    let modulePromise = null;
    let instance = null;
    let activeContainer = null;
    let activePreset = 'hannah';
    let mountToken = 0;

    function supportsWebGL() {
        try {
            const canvas = document.createElement('canvas');
            return Boolean(window.WebGLRenderingContext && (canvas.getContext('webgl2') || canvas.getContext('webgl')));
        } catch {
            return false;
        }
    }

    function presetInfo(key) {
        if (key === 'off') return null;
        return PRESETS[key] || PRESETS.hannah;
    }

    async function loadModule() {
        if (!modulePromise) {
            modulePromise = import('@interviewflowai/talking-avatar').catch(err => {
                modulePromise = null;
                throw err;
            });
        }
        return modulePromise;
    }

    function dispose() {
        mountToken += 1;
        if (instance) {
            try { instance.stopSpeaking?.(); } catch {}
            try { instance.dispose?.(); } catch {}
            instance = null;
        }
        if (activeContainer) {
            activeContainer.replaceChildren();
            activeContainer = null;
        }
    }

    async function mount(container, preset = 'hannah', callbacks = {}) {
        const info = presetInfo(preset);
        if (!container || !info) {
            dispose();
            return false;
        }
        if (!supportsWebGL()) {
            dispose();
            callbacks.onError?.(new Error('WebGL is unavailable in this browser.'));
            return false;
        }
        if (instance && activeContainer === container) {
            if (activePreset !== preset) {
                try {
                    await instance.setAvatar(info.url);
                    activePreset = preset;
                } catch (err) {
                    callbacks.onError?.(err);
                    return false;
                }
            }
            return true;
        }

        dispose();
        const token = ++mountToken;
        activeContainer = container;
        activePreset = preset;
        callbacks.onLoading?.(`Loading ${info.label} (3D)…`);

        try {
            const mod = await loadModule();
            if (token !== mountToken) return false;
            const { TalkingAvatar } = mod;
            if (typeof TalkingAvatar !== 'function') {
                throw new Error('TalkingAvatar module export missing.');
            }
            const avatar = new TalkingAvatar({
                container,
                avatarUrl: info.url,
                modelUrl: MODEL_URL,
                onError: err => {
                    console.error('[interviewer-avatar]', err);
                    callbacks.onError?.(err);
                },
            });
            await avatar.ready;
            if (token !== mountToken) {
                try { avatar.dispose?.(); } catch {}
                return false;
            }
            instance = avatar;
            callbacks.onReady?.(info);
            return true;
        } catch (err) {
            if (token === mountToken) {
                console.error('[interviewer-avatar] mount failed', err);
                dispose();
                callbacks.onError?.(err);
            }
            return false;
        }
    }

    async function speak(audioBlob) {
        if (!instance || !audioBlob) throw new Error('3D avatar is not mounted.');
        await instance.speak(audioBlob);
    }

    function stopSpeaking() {
        if (!instance) return;
        try { instance.stopSpeaking?.(); } catch {}
    }

    function setStatus(status) {
        if (!instance) return;
        const safe = status === 'thinking' ? 'thinking' : 'listening';
        try { instance.setStatus?.(safe); } catch {}
    }

    window.InterviewerAvatar = {
        PRESETS,
        MODEL_URL,
        LOCAL_FEMALE_URL,
        supportsWebGL,
        presetInfo,
        isMounted: () => Boolean(instance),
        activePreset: () => activePreset,
        mount,
        speak,
        stopSpeaking,
        setStatus,
        dispose,
    };
})();
