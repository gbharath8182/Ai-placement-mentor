(function () {
    let sessions = [];
    let activeSessionId = null;
    let activeTopicSlug = "general-mentor";
    let activeTitle = "General Placement Mentor";
    let activeMessages = [];
    let activeController = null;
    let busy = false;
    let topicTitleMap = { "general-mentor": "General Placement Mentor" };

    function safeError(payload) {
        const allowed = new Set(["authentication", "model_unavailable", "rate_limit", "service", "timeout", "network", "invalid_request", "invalid_response", "not_configured", "database", "safety_blocked"]);
        const err = payload?.error;
        if (err && allowed.has(err.code) && typeof err.message === "string") return err;
        return { message: typeof payload?.detail === "string" ? payload.detail : "The assistant is temporarily unavailable. Please retry.", retryable: true };
    }

    function formatMentorText(text) {
        let escaped = String(text || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        const codeBlocks = [];
        escaped = escaped.replace(/```([\w+-]*)\n([\s\S]*?)```/g, (_, lang, code) => {
            const token = `\u0000CODEBLOCK${codeBlocks.length}\u0000`;
            const safeLang = (lang || "python").toLowerCase().replace(/[^a-z0-9+_-]/g, "");
            codeBlocks.push({ lang: safeLang, code: code.trim() });
            return token;
        });
        const formatInline = seg => seg
            .replace(/`([^`\n]+)`/g, "<code>$1</code>")
            .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
        const lines = escaped.split("\n");
        const rendered = [];
        for (let i = 0; i < lines.length; i += 1) {
            const line = lines[i];
            const hMatch = line.match(/^#{2,4}\s+(.+)$/);
            if (hMatch) {
                rendered.push(`<div class="ai-subhead">${formatInline(hMatch[1].trim())}</div>`);
                continue;
            }
            const bMatch = line.match(/^(?:[-*]|\d+\.)\s+(.+)$/);
            if (bMatch) {
                rendered.push(`<div class="ai-bullet">&bull; ${formatInline(bMatch[1])}</div>`);
                continue;
            }
            rendered.push(formatInline(line));
        }
        let out = "";
        for (let i = 0; i < rendered.length; i += 1) {
            const cur = rendered[i];
            const prev = i > 0 ? rendered[i - 1] : null;
            if (i > 0 && !cur.startsWith("<div ") && !prev.startsWith("<div ")) {
                out += "<br>";
            }
            out += cur;
        }
        return {
            html: out.replace(/\u0000CODEBLOCK(\d+)\u0000/g, (_, idx) => `<pre><code>${codeBlocks[Number(idx)].code}</code></pre>`),
            codeBlocks,
        };
    }

    function decodeEntities(raw) {
        return raw.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    }

    function attachCodeActions(bubble, codeBlocks) {
        if (!codeBlocks || !codeBlocks.length) return;
        const runnable = codeBlocks.find(b => ["python", "py", "javascript", "js", "cpp", "c", "java"].includes(b.lang)) || codeBlocks[0];
        if (!runnable) return;
        const normalizedLang = runnable.lang === "py" ? "python" : (runnable.lang === "js" ? "javascript" : (["python", "javascript", "cpp", "c", "java"].includes(runnable.lang) ? runnable.lang : "python"));
        const actionBar = document.createElement("div");
        actionBar.className = "mentor-bubble-actions";
        const runBtn = document.createElement("button");
        runBtn.type = "button";
        runBtn.className = "btn-chip";
        runBtn.textContent = "Run in Code Workspace";
        runBtn.addEventListener("click", () => {
            try {
                sessionStorage.setItem("mentor_playground_preload", JSON.stringify({
                    language: normalizedLang,
                    code: decodeEntities(runnable.code),
                }));
            } catch { }
            window.location.href = "/playground";
        });
        actionBar.appendChild(runBtn);
        bubble.appendChild(actionBar);
    }

    function setBusyState(flag) {
        busy = flag;
        const sendBtn = document.getElementById("mentor-send-btn");
        const stopBtn = document.getElementById("mentor-stop-btn");
        const input = document.getElementById("mentor-input");
        if (sendBtn) sendBtn.disabled = flag;
        if (input) input.disabled = flag;
        if (stopBtn) stopBtn.hidden = !flag;
        document.querySelectorAll(".mentor-chips-bar button").forEach(btn => { btn.disabled = flag; });
    }

    function extractMcqOptions(rawText) {
        const lines = String(rawText || "").split(/\r?\n/);
        const options = [];
        const matchedIndices = new Set();
        let inFence = false;
        for (let i = 0; i < lines.length; i += 1) {
            const line = lines[i];
            if (/^\s*```/.test(line)) {
                inFence = !inFence;
                continue;
            }
            if (inFence) continue;
            const match = line.match(/^\s*(?:[-*]\s+)?(?:\*\*)?([A-D])(?:\*\*)?[).:]\s+(.+?)\s*$/);
            if (match) {
                const letter = match[1].toUpperCase();
                if (!options.some(item => item.letter === letter)) {
                    options.push({ letter, text: match[2].replace(/\*\*/g, "").trim() });
                    matchedIndices.add(i);
                }
            }
        }
        const letters = options.map(o => o.letter).join("");
        if (options.length < 3 || !letters.startsWith("ABC")) return null;
        const kept = lines.filter((_, idx) => !matchedIndices.has(idx));
        const strippedText = kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
        return { options, strippedText };
    }

    function attachMcqPills(bubble, rawOrOptions) {
        if (!bubble || !rawOrOptions || bubble.querySelector(".mentor-mcq-grid")) return;
        const options = Array.isArray(rawOrOptions)
            ? rawOrOptions
            : (extractMcqOptions(rawOrOptions)?.options || []);
        if (options.length < 3) return;

        const grid = document.createElement("div");
        grid.className = "mentor-mcq-grid";
        grid.setAttribute("role", "group");
        grid.setAttribute("aria-label", "Choose an answer");
        options.forEach(opt => {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "mentor-mcq-pill";
            const badge = document.createElement("span");
            badge.className = "mentor-mcq-letter";
            badge.textContent = opt.letter;
            const label = document.createElement("span");
            label.textContent = opt.text;
            btn.append(badge, label);
            btn.addEventListener("click", () => {
                if (busy) return;
                grid.querySelectorAll(".mentor-mcq-pill").forEach(p => { p.disabled = true; });
                btn.classList.add("is-selected");
                sendMentorMessage(`My answer is ${opt.letter}) ${opt.text}. Please check if I am right and briefly explain why.`);
            });
            grid.appendChild(btn);
        });
        bubble.appendChild(grid);
    }

    function defaultPresetForTopic(slug) {
        const key = String(slug || "").toLowerCase();
        if (/quick|merge|bubble|insertion|sort/.test(key)) return { preset: "sorting:quick_sort", synced: true };
        if (/two-?pointer|two-?sum/.test(key)) return { preset: "searching:two_sum_sorted", synced: true };
        if (/binary|search/.test(key)) return { preset: "searching:binary_search", synced: true };
        if (/fib|recursion|dynamic|dp/.test(key)) return { preset: "recursion:fibonacci", synced: true };
        if (/bst|tree/.test(key)) return { preset: "data_structure:bst", synced: true };
        if (/stack/.test(key)) return { preset: "data_structure:stack", synced: true };
        if (/queue/.test(key)) return { preset: "data_structure:queue", synced: true };
        if (/dfs/.test(key)) return { preset: "graph:dfs", synced: true };
        if (/graph|bfs/.test(key)) return { preset: "graph:bfs", synced: true };
        return { preset: "sorting:quick_sort", synced: false };
    }

    function syncSimulationToTopic(slug, force = false) {
        const subtitle = document.getElementById("mentor-sim-subtitle");
        const selectEl = document.getElementById("mentor-sim-preset");
        const match = defaultPresetForTopic(slug);
        if (subtitle) {
            const topicName = topicTitleMap[slug] || slug;
            subtitle.textContent = match.synced
                ? `Synced to ${topicName}`
                : "Standalone Algorithm Sandbox · pick a preset or run AI Simulate";
        }
        if ((force || match.synced) && selectEl && [...selectEl.options].some(o => o.value === match.preset)) {
            selectEl.value = match.preset;
            loadPresetSimulation(match.preset);
        }
    }

    function appendMessage(role, content) {
        const container = document.getElementById("mentor-messages");
        if (!container) return null;
        const bubble = document.createElement("div");
        bubble.className = `chat-bubble ${role === "user" ? "bubble-user" : "bubble-assistant"}`;
        if (role === "user") {
            bubble.textContent = content;
        } else {
            const mcq = extractMcqOptions(content);
            const formatted = formatMentorText(mcq ? mcq.strippedText : content);
            bubble.innerHTML = formatted.html;
            attachCodeActions(bubble, formatted.codeBlocks);
            if (mcq) attachMcqPills(bubble, mcq.options);
        }
        container.appendChild(bubble);
        container.scrollTop = container.scrollHeight;
        return bubble;
    }

    function renderMessages(messages, emptyGreeting) {
        const container = document.getElementById("mentor-messages");
        if (!container) return;
        container.replaceChildren();
        activeMessages = Array.isArray(messages) ? messages.slice() : [];
        if (!activeMessages.length) {
            appendMessage("assistant", emptyGreeting || "Welcome to Full-Window AI Mentor. Ask a question, paste code to debug, switch chat windows on the left, or launch an interactive simulation on the right.");
            return;
        }
        activeMessages.forEach(msg => {
            if (msg && (msg.role === "user" || msg.role === "assistant")) {
                appendMessage(msg.role, msg.content || "");
            }
        });
    }

    function setHistoryDrawer(open) {
        const pane = document.getElementById("mentor-sessions-pane");
        const backdrop = document.getElementById("mentor-sessions-backdrop");
        const toggle = document.getElementById("mentor-history-toggle-btn");
        const visible = Boolean(open);
        pane?.classList.toggle("is-open", visible);
        if (backdrop) backdrop.hidden = !visible;
        toggle?.setAttribute("aria-expanded", String(visible));
    }

    function updateHistoryToggleLabel() {
        const toggle = document.getElementById("mentor-history-toggle-btn");
        if (!toggle) return;
        toggle.textContent = sessions.length ? `Chats (${sessions.length})` : "Chats";
    }

    function renderSessionList(filterText = "") {
        updateHistoryToggleLabel();
        const list = document.getElementById("mentor-session-list");
        if (!list) return;
        list.replaceChildren();
        const q = filterText.trim().toLowerCase();
        const filtered = sessions.filter(s => {
            if (!q) return true;
            return (s.title || "").toLowerCase().includes(q)
                || (s.topic_slug || "").toLowerCase().includes(q)
                || (s.preview || "").toLowerCase().includes(q);
        });
        if (!filtered.length) {
            const p = document.createElement("p");
            p.className = "mentor-muted";
            p.textContent = q ? "No matching chat windows." : "No saved chats yet. Start a conversation!";
            list.appendChild(p);
            return;
        }
        filtered.forEach(sess => {
            const item = document.createElement("div");
            item.className = `mentor-session-item${sess.session_id === activeSessionId ? " is-active" : ""}`;
            item.setAttribute("role", "listitem");

            const openBtn = document.createElement("button");
            openBtn.type = "button";
            openBtn.className = "mentor-session-open";
            openBtn.addEventListener("click", () => selectSession(sess.session_id));

            const titleEl = document.createElement("strong");
            titleEl.className = "mentor-session-title";
            titleEl.textContent = sess.title || sess.topic_slug;

            const metaEl = document.createElement("span");
            metaEl.className = "mentor-session-meta";
            metaEl.textContent = `${sess.mode === "lesson" ? "Lesson" : "Chat"} · ${sess.message_count || 0} msgs`;

            const prevEl = document.createElement("span");
            prevEl.className = "mentor-session-preview";
            prevEl.textContent = sess.preview || "Empty chat window";

            openBtn.append(titleEl, metaEl, prevEl);

            const delBtn = document.createElement("button");
            delBtn.type = "button";
            delBtn.className = "mentor-session-del";
            delBtn.textContent = "×";
            delBtn.title = "Delete this chat window";
            delBtn.setAttribute("aria-label", `Delete ${sess.title || sess.topic_slug}`);
            delBtn.addEventListener("click", async event => {
                event.stopPropagation();
                await deleteSession(sess.session_id);
            });

            item.append(openBtn, delBtn);
            list.appendChild(item);
        });
    }

    async function loadSessions({ selectFirst = false } = {}) {
        try {
            const res = await authFetch("/ai/sessions");
            if (!res.ok) return;
            const data = await res.json();
            sessions = Array.isArray(data.sessions) ? data.sessions : [];
            const search = document.getElementById("mentor-session-search")?.value || "";
            renderSessionList(search);
            if (selectFirst && sessions.length && !activeSessionId) {
                await selectSession(sessions[0].session_id);
            }
        } catch { }
    }

    async function loadTopicChoices() {
        const select = document.getElementById("mentor-topic-select");
        if (!select) return;
        try {
            const res = await fetch("/curriculum");
            if (!res.ok) return;
            const data = await res.json();
            (data.topics || []).forEach(topic => {
                topicTitleMap[topic.slug] = topic.title;
                const opt = document.createElement("option");
                opt.value = topic.slug;
                opt.textContent = topic.title;
                select.appendChild(opt);
            });
            select.value = activeTopicSlug;
        } catch { }
    }

    async function selectSession(sessionId) {
        if (!sessionId || busy) return;
        try {
            const res = await authFetch(`/ai/sessions/${encodeURIComponent(sessionId)}`);
            if (!res.ok) return;
            const doc = await res.json();
            activeSessionId = doc.session_id;
            activeTopicSlug = doc.topic_slug || "general-mentor";
            activeTitle = doc.title || topicTitleMap[activeTopicSlug] || activeTopicSlug;
            updateChatHeader();
            renderMessages(doc.messages || []);
            renderSessionList(document.getElementById("mentor-session-search")?.value || "");
            const select = document.getElementById("mentor-topic-select");
            if (select && [...select.options].some(o => o.value === activeTopicSlug)) {
                select.value = activeTopicSlug;
            }
            syncSimulationToTopic(activeTopicSlug, false);
            setHistoryDrawer(false);
        } catch { }
    }

    async function createNewChat(topicSlug = null, customTitle = null) {
        if (busy) return;
        const slug = topicSlug || document.getElementById("mentor-topic-select")?.value || "general-mentor";
        const title = customTitle || (slug === "general-mentor" ? "New Mentor Chat" : (topicTitleMap[slug] || slug));
        try {
            const res = await authFetch("/ai/sessions", {
                method: "POST",
                body: { topic_slug: slug, title, mode: "mentor" },
            });
            if (!res.ok) return;
            const created = await res.json();
            activeSessionId = created.session_id;
            activeTopicSlug = created.topic_slug;
            activeTitle = created.title;
            updateChatHeader();
            renderMessages([]);
            await loadSessions();
        } catch { }
    }

    async function deleteSession(sessionId) {
        try {
            const res = await authFetch(`/ai/sessions/${encodeURIComponent(sessionId)}`, { method: "DELETE" });
            if (!res.ok) return;
            sessions = sessions.filter(s => s.session_id !== sessionId);
            if (activeSessionId === sessionId) {
                activeSessionId = null;
                activeMessages = [];
                renderMessages([]);
                updateChatHeader();
            }
            renderSessionList(document.getElementById("mentor-session-search")?.value || "");
        } catch { }
    }

    function updateChatHeader() {
        const titleEl = document.getElementById("mentor-chat-title");
        const topicEl = document.getElementById("mentor-chat-topic");
        if (titleEl) {
            const label = activeTitle || "General Placement Mentor";
            if (label === "General Placement Mentor") {
                const accent = document.createElement("span");
                accent.className = "title-accent";
                accent.textContent = "Mentor.";
                titleEl.replaceChildren(document.createTextNode("General Placement "), accent);
            } else {
                titleEl.textContent = label;
            }
        }
        if (topicEl) topicEl.textContent = `Context: ${topicTitleMap[activeTopicSlug] || activeTopicSlug} · Safety & Hybrid RAG active`;
    }

    async function sendMentorMessage(messageText, { socratic = false } = {}) {
        const clean = (messageText || "").trim();
        if (!clean || busy) return;
        if (!activeSessionId) {
            await createNewChat(activeTopicSlug, clean.slice(0, 60));
        }
        setBusyState(true);
        appendMessage("user", clean);
        activeMessages.push({ role: "user", content: clean });

        const logs = document.getElementById("mentor-messages");
        const placeholder = document.createElement("div");
        placeholder.className = "chat-bubble bubble-assistant";
        placeholder.textContent = "Thinking…";
        logs?.appendChild(placeholder);
        if (logs) logs.scrollTop = logs.scrollHeight;

        const codeInput = document.getElementById("mentor-code-input");
        const codeLang = document.getElementById("mentor-code-lang")?.value || "python";
        const body = {
            topic_slug: activeTopicSlug || "general-mentor",
            message: clean,
            socratic,
        };
        if (activeSessionId && !activeSessionId.startsWith("topic:")) {
            body.session_id = activeSessionId;
        }
        if (codeInput && codeInput.value.trim()) {
            body.code = codeInput.value;
            body.language = codeLang;
        }

        let content = "";
        activeController = new AbortController();
        try {
            const response = await authFetch("/ai/chat", {
                method: "POST",
                signal: activeController.signal,
                body,
            });
            if (!response.ok) {
                const err = safeError(await response.json().catch(() => ({})));
                placeholder.classList.add("ai-error");
                placeholder.textContent = err.message;
                return;
            }
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = "";
            let finished = false;
            while (!finished) {
                const { done, value } = await reader.read();
                buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
                const records = buffer.split("\n\n");
                buffer = records.pop() || "";
                for (const record of records) {
                    const line = record.split("\n").find(part => part.startsWith("data:"));
                    if (!line) continue;
                    const payloadStr = line.slice(5).trim();
                    if (payloadStr === "[DONE]") {
                        finished = true;
                        await reader.cancel().catch(() => {});
                        break;
                    }
                    const parsed = JSON.parse(payloadStr);
                    if (parsed.error) {
                        const err = safeError(parsed);
                        placeholder.textContent = content ? `${content}\n\n${err.message}` : err.message;
                        finished = true;
                        break;
                    }
                    const delta = parsed.choices?.[0]?.delta?.content;
                    if (delta) {
                        content += delta;
                        const formatted = formatMentorText(content);
                        placeholder.innerHTML = formatted.html;
                        if (logs) logs.scrollTop = logs.scrollHeight;
                    }
                }
                if (done) break;
            }
            if (content) {
                const mcq = extractMcqOptions(content);
                const formatted = formatMentorText(mcq ? mcq.strippedText : content);
                placeholder.innerHTML = formatted.html;
                attachCodeActions(placeholder, formatted.codeBlocks);
                if (mcq) attachMcqPills(placeholder, mcq.options);
                activeMessages.push({ role: "assistant", content });
                await loadSessions();
            }
        } catch (err) {
            if (err?.name !== "AbortError") {
                placeholder.textContent = content || "Connection interrupted while streaming. Please retry.";
            }
        } finally {
            activeController = null;
            setBusyState(false);
        }
    }

    function loadPresetSimulation(presetKey) {
        const [model, algorithm] = String(presetKey || "sorting:quick_sort").split(":");
        const defaults = {
            sorting: { title: `${algorithm.replace("_", " ").toUpperCase()} Simulation`, model, algorithm, array: [29, 10, 14, 37, 13, 22], explanation: "Step through comparisons, swaps, and partitions to verify worst-case vs average complexity.", checkpoint_question: "Which index invariants hold after each pass?" },
            searching: { title: `${algorithm.replace(/_/g, " ").toUpperCase()} Simulation`, model, algorithm, array: [2, 5, 8, 12, 16, 23, 38, 56], target: 23, explanation: "Watch the pointer boundaries shrink logarithmically or linearly each comparison.", checkpoint_question: "Why must the input array be sorted for binary search?" },
            recursion: { title: `Recursion Call Stack (${algorithm})`, model, algorithm, input_n: 4, explanation: "Observe frames pushed onto the call stack until the base case triggers unwinding.", checkpoint_question: "How does stack space O(depth) relate to the base case?" },
            data_structure: { title: `${algorithm.toUpperCase()} Simulator`, model, algorithm, array: algorithm === "bst" ? [40, 20, 60, 10, 30, 50, 70] : [12, 25, 38, 49], explanation: "Trace state transitions and structural invariants step by step.", checkpoint_question: "What is the time complexity of each primary operation?" },
            graph: { title: `Graph ${algorithm.toUpperCase()} Traversal`, model, algorithm, explanation: "Track frontier discovery order and visited states across vertices.", checkpoint_question: "When would you prefer BFS over DFS in an interview graph problem?" },
        };
        const spec = defaults[model] || defaults.sorting;
        window.SimulationStudio?.createStudio(document.getElementById("mentor-sim-stage"), spec, q => sendMentorMessage(q));
    }

    async function generateAISimulation(promptText) {
        const prompt = (promptText || "").trim();
        if (!prompt) return;
        const btn = document.getElementById("mentor-sim-generate-btn");
        if (btn) { btn.disabled = true; btn.textContent = "Generating…"; }
        try {
            const res = await authFetch("/ai/simulate", {
                method: "POST",
                body: { prompt, topic_slug: activeTopicSlug || "general-mentor" },
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                appendMessage("assistant", safeError(data).message);
                return;
            }
            if (data.simulation) {
                window.SimulationStudio?.createStudio(
                    document.getElementById("mentor-sim-stage"),
                    data.simulation,
                    q => sendMentorMessage(q)
                );
            }
        } finally {
            if (btn) { btn.disabled = false; btn.textContent = "AI Simulate"; }
        }
    }

    document.addEventListener("DOMContentLoaded", async () => {
        const params = new URLSearchParams(window.location?.search || "");
        const topicParam = params.get("topic");
        const modeParam = params.get("mode");
        if (topicParam) activeTopicSlug = topicParam;

        let dsaPreload = null;
        try {
            const rawDsa = sessionStorage.getItem("mentor_dsa_preload");
            if (rawDsa) {
                sessionStorage.removeItem("mentor_dsa_preload");
                dsaPreload = JSON.parse(rawDsa);
            }
        } catch { }

        await loadTopicChoices();
        updateChatHeader();
        await loadSessions({ selectFirst: false });

        if (topicParam && sessions.length) {
            const match = sessions.find(s => s.topic_slug === topicParam);
            if (match) {
                await selectSession(match.session_id);
            } else {
                activeTitle = topicTitleMap[topicParam] || topicParam;
                activeSessionId = `topic:${topicParam}`;
                await selectSession(activeSessionId);
            }
        } else if (sessions.length) {
            await selectSession(sessions[0].session_id);
        } else {
            renderMessages([]);
        }

        if (modeParam === "simulate") {
            loadPresetSimulation("searching:binary_search");
            const subtitle = document.getElementById("mentor-sim-subtitle");
            if (subtitle) subtitle.textContent = "Interactive Binary Search Sandbox";
        } else {
            syncSimulationToTopic(activeTopicSlug, true);
        }

        if (dsaPreload) {
            const panel = document.getElementById("mentor-code-panel");
            const codeEl = document.getElementById("mentor-code-input");
            const langEl = document.getElementById("mentor-code-lang");
            const inputEl = document.getElementById("mentor-input");
            if (panel) panel.hidden = false;
            if (codeEl && typeof dsaPreload.code === "string") codeEl.value = dsaPreload.code;
            if (langEl && typeof dsaPreload.language === "string") langEl.value = dsaPreload.language;
            if (inputEl && dsaPreload.title) {
                inputEl.value = `Give me a Socratic hint for "${dsaPreload.title}" (${dsaPreload.pattern}, ${dsaPreload.difficulty}) based on my attached code.`;
            }
        }

        document.getElementById("mentor-form")?.addEventListener("submit", async e => {
            e.preventDefault();
            const input = document.getElementById("mentor-input");
            const val = input.value.trim();
            if (!val || busy) return;
            input.value = "";
            await sendMentorMessage(val);
        });
        document.getElementById("mentor-stop-btn")?.addEventListener("click", () => activeController?.abort());
        document.getElementById("mentor-new-chat-btn")?.addEventListener("click", () => createNewChat());
        document.getElementById("mentor-session-search")?.addEventListener("input", e => renderSessionList(e.target.value));
        document.getElementById("mentor-topic-select")?.addEventListener("change", e => {
            const slug = e.target.value || "general-mentor";
            syncSimulationToTopic(slug, false);
            createNewChat(slug, slug === "general-mentor" ? "General Mentor Chat" : (topicTitleMap[slug] || slug));
        });
        document.getElementById("mentor-code-toggle-btn")?.addEventListener("click", () => {
            const panel = document.getElementById("mentor-code-panel");
            if (panel) panel.hidden = !panel.hidden;
        });
        document.getElementById("mentor-sim-toggle-btn")?.addEventListener("click", () => {
            const collapsed = document.getElementById("mentor-sim-pane")?.classList.toggle("is-collapsed");
            document.getElementById("mentor-workspace")?.classList.toggle("is-sim-collapsed", Boolean(collapsed));
            document.getElementById("mentor-sim-toggle-btn")?.setAttribute("aria-expanded", String(!collapsed));
        });
        document.getElementById("mentor-history-toggle-btn")?.addEventListener("click", () => {
            const pane = document.getElementById("mentor-sessions-pane");
            setHistoryDrawer(!pane?.classList.contains("is-open"));
        });
        document.getElementById("mentor-history-close-btn")?.addEventListener("click", () => setHistoryDrawer(false));
        document.getElementById("mentor-sessions-backdrop")?.addEventListener("click", () => setHistoryDrawer(false));
        document.addEventListener("keydown", e => {
            if (e.key === "Escape" && document.getElementById("mentor-sessions-pane")?.classList.contains("is-open")) {
                setHistoryDrawer(false);
            }
        });
        document.getElementById("mentor-export-btn")?.addEventListener("click", () => {
            const lines = activeMessages.map(m => `[${String(m.role || "").toUpperCase()}]\n${m.content || ""}`);
            const text = lines.join("\n\n---\n\n") || "No messages to export.";
            const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `${activeTopicSlug || "mentor"}-chat.txt`;
            a.click();
            URL.revokeObjectURL(url);
        });
        document.getElementById("mentor-chip-explain")?.addEventListener("click", () => sendMentorMessage("Explain the core concept clearly with intuition, time/space complexity, and one short runnable example."));
        document.getElementById("mentor-chip-compare")?.addEventListener("click", () => sendMentorMessage("Compare the key approaches and tradeoffs in a placement interview format."));
        document.getElementById("mentor-chip-interview")?.addEventListener("click", () => sendMentorMessage("Ask me 2 realistic placement interview follow-up questions and edge cases, then wait for my answer."));
        document.getElementById("mentor-chip-debug")?.addEventListener("click", () => {
            const panel = document.getElementById("mentor-code-panel");
            if (panel) panel.hidden = false;
            sendMentorMessage("Inspect my attached code using Socratic hints: identify the bug or edge case without giving away the entire rewritten solution immediately.", { socratic: true });
        });
        document.getElementById("mentor-chip-simulate")?.addEventListener("click", () => {
            const inputVal = document.getElementById("mentor-input")?.value.trim();
            const topicHint = topicTitleMap[activeTopicSlug] || activeTopicSlug;
            const simPrompt = inputVal || `Simulate a core algorithm for ${topicHint}`;
            const simInput = document.getElementById("mentor-sim-prompt");
            if (simInput) simInput.value = simPrompt;
            document.getElementById("mentor-sim-pane")?.classList.remove("is-collapsed");
            generateAISimulation(simPrompt);
        });
        document.getElementById("mentor-sim-preset-btn")?.addEventListener("click", () => {
            loadPresetSimulation(document.getElementById("mentor-sim-preset")?.value);
        });
        document.getElementById("mentor-sim-form")?.addEventListener("submit", async e => {
            e.preventDefault();
            await generateAISimulation(document.getElementById("mentor-sim-prompt")?.value);
        });
    });

    window.MentorStudio = {
        formatMentorText,
        extractMcqOptions,
        safeError,
        loadPresetSimulation,
    };
})();
