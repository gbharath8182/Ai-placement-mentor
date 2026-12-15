let aiBusy = false;
let activeAIRequest = null;

async function restoreTutorHistory() {
    const signedIn = typeof isAuthenticated === "function"
        ? isAuthenticated()
        : Boolean((typeof getUser === "function" && getUser()) || (typeof getAccessToken === "function" && getAccessToken()));
    if (!signedIn || !currentTopicSlug) return;
    setAIBusy(true);
    try {
        const response = await authFetch(`/ai/history/${encodeURIComponent(currentTopicSlug)}`);
        if (!response.ok) throw new Error("history_unavailable");
        const payload = await response.json();
        const messages = (Array.isArray(payload.messages) ? payload.messages : []).filter(message =>
            ["user", "assistant"].includes(message.role) && typeof message.content === "string"
        ).slice(-20);
        if (messages.length) {
            document.getElementById("ai-chat-logs").replaceChildren();
            messages.forEach(message => {
                if (message.role === "user") appendUserBubble(message.content);
                else window.appendAssistantMessage(message.content);
            });
        }
    } catch {
        const notice = document.createElement("p");
        notice.className = "ai-error";
        notice.textContent = "Saved conversation could not be loaded. You can still ask a new question.";
        document.getElementById("ai-chat-logs").appendChild(notice);
    } finally {
        setAIBusy(false);
    }
}

document.addEventListener("DOMContentLoaded", () => {
    const form = document.getElementById("ai-chat-form");
    if (!form) return;
    form.addEventListener("submit", async event => {
        event.preventDefault();
        const input = document.getElementById("chat-input");
        const message = input.value.trim();
        if (!message || aiBusy) return;
        input.value = "";
        await sendUserMessage(message);
    });
    document.getElementById("chip-explain-simply")?.addEventListener("click", () => runExplainEndpoint("fresher", "Explain Simply"));
    document.getElementById("chip-deep-dive")?.addEventListener("click", () => runExplainEndpoint("experienced", "Deeper Dive"));
    document.getElementById("chip-quiz")?.addEventListener("click", () => sendUserMessage("Quiz me on the selected lesson section. Ask one question and wait for my answer."));
    const actionsBar = typeof document.querySelector === "function" ? document.querySelector(".ai-actions-bar") : null;
    let interviewChip = document.getElementById("chip-interview-prep");
    if (!interviewChip && actionsBar && typeof document.createElement === "function") {
        interviewChip = document.createElement("button");
        interviewChip.type = "button";
        interviewChip.id = "chip-interview-prep";
        interviewChip.className = "btn-chip";
        interviewChip.textContent = "Interview Prep";
        actionsBar.appendChild(interviewChip);
    }
    interviewChip?.addEventListener("click", () => sendUserMessage("Give me 2 realistic placement interview follow-up questions and edge cases for the selected lesson section."));
    let simulateChip = document.getElementById("chip-simulate");
    if (!simulateChip && actionsBar && typeof document.createElement === "function") {
        simulateChip = document.createElement("button");
        simulateChip.type = "button";
        simulateChip.id = "chip-simulate";
        simulateChip.className = "btn-chip";
        simulateChip.textContent = "Simulate";
        simulateChip.title = "Open visual algorithm simulation studio for this topic";
        actionsBar.appendChild(simulateChip);
    }
    simulateChip?.addEventListener("click", () => {
        const slug = typeof currentTopicSlug === "string" && currentTopicSlug ? currentTopicSlug : "general-mentor";
        window.location.href = `/mentor?topic=${encodeURIComponent(slug)}&mode=simulate`;
    });
    const sidebarHeader = typeof document.querySelector === "function" ? document.querySelector(".ai-sidebar-header") : null;
    let fullWindowBtn = document.getElementById("ai-fullwindow-btn");
    if (!fullWindowBtn && sidebarHeader && typeof document.createElement === "function") {
        fullWindowBtn = document.createElement("a");
        fullWindowBtn.id = "ai-fullwindow-btn";
        fullWindowBtn.className = "btn-chip ai-fullwindow-btn";
        fullWindowBtn.textContent = "Full Window";
        fullWindowBtn.title = "Open AI Mentor in full window with saved chats & simulator";
        const slug = typeof currentTopicSlug === "string" && currentTopicSlug ? currentTopicSlug : "general-mentor";
        fullWindowBtn.href = `/mentor?topic=${encodeURIComponent(slug)}`;
        sidebarHeader.appendChild(fullWindowBtn);
    }
    let clearButton = document.getElementById("ai-clear-btn");
    if (!clearButton && sidebarHeader && typeof document.createElement === "function") {
        clearButton = document.createElement("button");
        clearButton.type = "button";
        clearButton.id = "ai-clear-btn";
        clearButton.className = "btn-chip ai-clear-btn";
        clearButton.textContent = "Clear";
        clearButton.title = "Clear chat history for this lesson";
        sidebarHeader.appendChild(clearButton);
    }
    clearButton?.addEventListener("click", async () => {
        if (aiBusy) return;
        const rawSlug = typeof currentTopicSlug === "string" && currentTopicSlug
            ? currentTopicSlug
            : (window.location?.pathname || "").split("/").pop();
        let slug = rawSlug || "";
        try {
            slug = decodeURIComponent(slug);
        } catch {
            return;
        }
        if (!slug || typeof authFetch !== "function") return;
        setAIBusy(true);
        try {
            const res = await authFetch(`/ai/history/${encodeURIComponent(slug)}`, { method: "DELETE" });
            if (res.ok) {
                const logs = document.getElementById("ai-chat-logs");
                if (logs) {
                    logs.replaceChildren();
                    if (typeof document.createElement === "function") {
                        const bubble = document.createElement("div");
                        bubble.className = "chat-bubble bubble-assistant";
                        bubble.innerHTML = formatTutorText("Chat cleared. Ask anything about this lesson whenever you are ready.");
                        logs.appendChild(bubble);
                    }
                }
            }
        } finally {
            setAIBusy(false);
        }
    });
    document.getElementById("chip-debug-code")?.addEventListener("click", () => {
        const context = typeof window.getTutorContext === "function" ? window.getTutorContext() : null;
        const prompt = context?.code?.trim()
            ? "Look at my current editor code and test results. Give me one Socratic hint about what might be wrong without giving away the full solution."
            : "Give me a starting hint for the coding problem in this lesson without spoiling the solution.";
        sendUserMessage(prompt, { socratic: true });
    });
    const stop = document.createElement("button");
    stop.type = "button";
    stop.className = "btn-chip";
    stop.id = "ai-stop-btn";
    stop.textContent = "Stop reply";
    stop.hidden = true;
    stop.addEventListener("click", () => activeAIRequest?.abort());
    form.parentElement.appendChild(stop);
    window.addEventListener("pagehide", () => activeAIRequest?.abort());
});

function setAIBusy(busy) {
    aiBusy = busy;
    document.querySelectorAll(".ai-actions-bar button, #chat-send-btn").forEach(button => { button.disabled = busy; });
    const status = document.getElementById("ai-status-text");
    if (status) status.textContent = busy ? "Thinking…" : "Lesson companion";
    const stop = document.getElementById("ai-stop-btn");
    if (stop) stop.hidden = !busy;
}

function appendUserBubble(text) {
    const logs = document.getElementById("ai-chat-logs");
    const bubble = document.createElement("div");
    bubble.className = "chat-bubble bubble-user";
    bubble.textContent = text;
    logs.appendChild(bubble);
    logs.scrollTop = logs.scrollHeight;
}

function formatTutorText(text) {
    let escaped = String(text || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const codeBlocks = [];
    escaped = escaped.replace(/```[\w+-]*\n([\s\S]*?)```/g, (_, code) => {
        const token = `\u0000CODEBLOCK${codeBlocks.length}\u0000`;
        codeBlocks.push(`<pre><code>${code.trim()}</code></pre>`);
        return token;
    });
    const formatInline = segment => segment
        .replace(/`([^`\n]+)`/g, "<code>$1</code>")
        .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    const lines = escaped.split("\n");
    const rendered = [];
    for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        const headingMatch = line.match(/^#{2,4}\s+(.+)$/);
        if (headingMatch) {
            rendered.push(`<div class="ai-subhead">${formatInline(headingMatch[1].trim())}</div>`);
            continue;
        }
        const bulletMatch = line.match(/^(?:[-*]|\d+\.)\s+(.+)$/);
        if (bulletMatch) {
            rendered.push(`<div class="ai-bullet">&bull; ${formatInline(bulletMatch[1])}</div>`);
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
    return out.replace(/\u0000CODEBLOCK(\d+)\u0000/g, (_, idx) => codeBlocks[Number(idx)]);
}

function createAssistantPlaceholder() {
    const logs = document.getElementById("ai-chat-logs");
    const bubble = document.createElement("div");
    bubble.className = "chat-bubble bubble-assistant";
    bubble.textContent = "Thinking…";
    bubble.setAttribute("aria-busy", "true");
    logs.appendChild(bubble);
    let content = "";
    return {
        update(text) {
            content += text;
            bubble.innerHTML = formatTutorText(content);
            logs.scrollTop = logs.scrollHeight;
        },
        fail(message, retry) {
            const notice = document.createElement("p");
            notice.className = "ai-error";
            notice.textContent = message;
            if (!content) bubble.replaceChildren();
            bubble.appendChild(notice);
            if (retry) {
                const button = document.createElement("button");
                button.type = "button";
                button.className = "btn-chip";
                button.textContent = "Retry";
                button.addEventListener("click", () => { if (!aiBusy) { button.remove(); retry(); } });
                bubble.appendChild(button);
            }
        },
        finish() {
            bubble.setAttribute("aria-busy", "false");
        }
    };
}

function safeAIError(payload) {
    const allowed = new Set(["authentication", "model_unavailable", "rate_limit", "service", "timeout", "network", "invalid_request", "invalid_response", "not_configured", "database", "safety_blocked"]);
    const error = payload?.error;
    if (error && allowed.has(error.code) && typeof error.message === "string") return error;
    return { message: "The assistant is temporarily unavailable. Please retry shortly.", retryable: true };
}

async function sendUserMessage(messageText, extraOptions = {}) {
    if (aiBusy) return;
    appendUserBubble(messageText);
    const placeholder = createAssistantPlaceholder();
    activeAIRequest = new AbortController();
    setAIBusy(true);
    let reader;
    let completed = false;
    let failed = false;
    const context = typeof window.getTutorContext === "function" ? window.getTutorContext() : null;
    const requestBody = {
        topic_slug: currentTopicSlug,
        message: messageText,
        subtopic_title: document.getElementById("subtopic-title-badge")?.textContent || null,
    };
    if (context && typeof context.code === "string" && context.code.trim()) requestBody.code = context.code.slice(0, 16000);
    if (context && typeof context.language === "string" && context.language) requestBody.language = context.language;
    if (context && typeof context.test_summary === "string" && context.test_summary.trim()) requestBody.test_summary = context.test_summary.slice(0, 3800);
    if (extraOptions && extraOptions.socratic) requestBody.socratic = true;
    try {
        const response = await authFetch("/ai/chat", {
            method: "POST", signal: activeAIRequest.signal,
            body: requestBody
        });
        if (!response.ok) {
            const error = safeAIError(await response.json().catch(() => ({})));
            placeholder.fail(error.message, error.retryable ? () => sendUserMessage(messageText, extraOptions) : null);
            return;
        }
        reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (true) {
            const { value, done } = await reader.read();
            buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
            const lines = buffer.split("\n");
            buffer = done ? "" : lines.pop();
            for (const line of lines) {
                if (!line.startsWith("data:")) continue;
                const data = line.slice(5).trim();
                if (data === "[DONE]") { completed = true; continue; }
                const event = JSON.parse(data);
                if (event.error) {
                    const error = safeAIError(event);
                    placeholder.fail(error.message, error.retryable ? () => sendUserMessage(messageText, extraOptions) : null);
                    failed = true;
                } else {
                    placeholder.update(event.choices?.[0]?.delta?.content || "");
                }
            }
            if (done || completed || failed) break;
        }
        if (!completed && !failed) placeholder.fail("The reply was interrupted. Please retry.", () => sendUserMessage(messageText, extraOptions));
    } catch (error) {
        placeholder.fail(error.name === "AbortError" ? "Reply stopped." : "The connection was interrupted. Please retry.", () => sendUserMessage(messageText, extraOptions));
    } finally {
        if (reader) { await reader.cancel().catch(() => {}); reader.releaseLock(); }
        placeholder.finish();
        setAIBusy(false);
        activeAIRequest = null;
    }
}

window.askTutorWithContext = async (message, options = {}) => {
    const toggle = document.getElementById("ai-panel-toggle");
    const panel = document.getElementById("ai-panel");
    if (panel && panel.hidden && toggle && typeof toggle.click === "function") toggle.click();
    await sendUserMessage(message, options);
};

async function runExplainEndpoint(level, actionName) {
    if (aiBusy) return;
    appendUserBubble(`${actionName} requested.`);
    const placeholder = createAssistantPlaceholder();
    activeAIRequest = new AbortController();
    setAIBusy(true);
    try {
        const response = await authFetch("/ai/explain", { method: "POST", signal: activeAIRequest.signal, body: { topic_slug: currentTopicSlug, level } });
        const data = await response.json();
        if (response.ok) placeholder.update(data.explanation);
        else {
            const error = safeAIError(data);
            placeholder.fail(error.message, error.retryable ? () => runExplainEndpoint(level, actionName) : null);
        }
    } catch (error) {
        placeholder.fail(error.name === "AbortError" ? "Reply stopped." : "The connection was interrupted. Please retry.", () => runExplainEndpoint(level, actionName));
    } finally {
        placeholder.finish();
        setAIBusy(false);
        activeAIRequest = null;
    }
}

window.appendAssistantMessage = message => {
    const placeholder = createAssistantPlaceholder();
    placeholder.update(message);
    placeholder.finish();
};
