let miState = {
    domainSlug: null,
    sessionId: null,
    pendingNext: null,
    lastDone: false
};

function miEl(id) {
    return document.getElementById(id);
}

function miNoticeBanner() {
    let banner = miEl("mi-status-banner");
    if (!banner) {
        const host = document.querySelector("#mock-interview-modal .mi-modal") || document.querySelector(".mi-page-container");
        if (!host) return null;
        banner = document.createElement("div");
        banner.id = "mi-status-banner";
        banner.className = "ui-status-banner is-error hidden";
        banner.setAttribute("role", "alert");
        banner.setAttribute("aria-live", "assertive");
        host.prepend(banner);
    }
    return banner;
}

function miShowNotice(message) {
    const banner = miNoticeBanner();
    if (!banner) return;
    banner.textContent = message;
    banner.classList.remove("hidden");
}

function miClearNotice() {
    const banner = miEl("mi-status-banner");
    if (!banner) return;
    banner.textContent = "";
    banner.classList.add("hidden");
}

function miShowPanel(panelId) {
    ["mi-domain-select", "mi-mode-select", "mi-interview-body", "mi-feedback-body", "mi-summary-body", "mi-loading"].forEach((id) => {
        const el = miEl(id);
        if (el) el.classList.toggle("hidden", id !== panelId);
    });
}

window.openMockInterviewModal = function (domainSlug) {
    miState = { domainSlug: domainSlug, sessionId: null, pendingNext: null, lastDone: false };
    miClearNotice();
    miEl("mock-interview-modal").classList.remove("hidden");
    miShowPanel("mi-mode-select");
};

function closeMockInterviewModal() {
    miClearNotice();
    miEl("mock-interview-modal").classList.add("hidden");
}

async function miStartInterview(mode) {
    miClearNotice();
    miShowPanel("mi-loading");
    try {
        const projectContext = miEl("mi-project-context")?.value?.trim() || "";
        const payload = {
            domain_slug: miState.domainSlug,
            mode: mode,
            num_questions: 5,
            ...(projectContext ? { project_context: projectContext } : {})
        };
        const res = await authFetch("/mock-interview/start", {
            method: "POST",
            body: payload
        });
        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            miShowNotice("Could not start interview: " + (err.detail || "Server error"));
            miShowPanel("mi-mode-select");
            return;
        }
        const data = await res.json();
        miState.sessionId = data.session_id;
        miRenderQuestion(data);
    } catch (e) {
        console.error("Mock interview start error:", e);
        miShowNotice("Connection error starting interview.");
        miShowPanel("mi-mode-select");
    }
}

function miRenderQuestion(data) {
    miState.questionNumber = data.question_number;
    miEl("mi-progress-text").textContent = `Question ${data.question_number} of ${data.total_questions}`;
    miEl("mi-category-badge").textContent = `${data.category} · ${data.difficulty || "intermediate"}`;
    miEl("mi-question-text").textContent = data.question;
    miEl("mi-answer-input").value = "";
    miEl("mi-explain-more-output").classList.add("hidden");
    miEl("mi-explain-more-output").textContent = "";
    miShowPanel("mi-interview-body");
}

async function miSubmitAnswer() {
    const input = miEl("mi-answer-input");
    const answer = input.value.trim();
    if (!answer) {
        miShowNotice("Please type an answer before submitting.");
        input.focus();
        return;
    }
    miClearNotice();
    miShowPanel("mi-loading");
    try {
        const res = await authFetch("/mock-interview/answer", {
            method: "POST",
            body: {
                session_id: miState.sessionId,
                answer: answer,
                question_number: miState.questionNumber
            }
        });
        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            miShowNotice("Could not submit answer: " + (err.detail || "Server error"));
            miShowPanel("mi-interview-body");
            return;
        }
        const data = await res.json();
        miState.lastDone = data.done;
        miState.pendingNext = data.done ? null : {
            question_number: data.question_number,
            total_questions: data.total_questions,
            category: data.category,
            difficulty: data.difficulty,
            question: data.question
        };
        miState.pendingSummary = data.summary || null;
        miRenderFeedback(data.feedback);
    } catch (e) {
        console.error("Mock interview answer error:", e);
        miShowNotice("Connection error submitting answer.");
        miShowPanel("mi-interview-body");
    }
}

function miRenderFeedback(feedback) {
    miEl("mi-score-value").textContent = feedback.score;

    const strengthsList = miEl("mi-strengths-list");
    strengthsList.innerHTML = "";
    (feedback.strengths || []).forEach((s) => {
        const li = document.createElement("li");
        li.textContent = s;
        strengthsList.appendChild(li);
    });
    if ((feedback.strengths || []).length === 0) {
        strengthsList.innerHTML = "<li>None noted.</li>";
    }

    const weaknessesList = miEl("mi-weaknesses-list");
    weaknessesList.innerHTML = "";
    (feedback.weaknesses || []).forEach((w) => {
        const li = document.createElement("li");
        li.textContent = w;
        weaknessesList.appendChild(li);
    });
    if ((feedback.weaknesses || []).length === 0) {
        weaknessesList.innerHTML = "<li>None noted.</li>";
    }

    miEl("mi-hint-text").textContent = feedback.model_answer_hint || "";
    miEl("mi-next-btn").textContent = miState.lastDone ? "View Summary" : "Next Question";
    miShowPanel("mi-feedback-body");
}

function miAppendFormattedText(container, text) {
    container.replaceChildren();
    const lines = String(text || "").split(/\r?\n/);
    lines.forEach((rawLine, idx) => {
        if (idx > 0 && !rawLine.trim()) return;
        const hMatch = rawLine.match(/^#{2,4}\s+(.+)$/);
        const bMatch = rawLine.match(/^(?:[-*]|\d+\.)\s+(.+)$/);
        const block = document.createElement(hMatch ? "h4" : bMatch ? "li" : "p");
        const content = hMatch ? hMatch[1] : bMatch ? bMatch[1] : rawLine;
        const parts = content.split(/(\*\*[^*]+\*\*|`[^`\n]+`)/g);
        parts.forEach(part => {
            if (!part) return;
            if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
                const strong = document.createElement("strong");
                strong.textContent = part.slice(2, -2);
                block.appendChild(strong);
            } else if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
                const code = document.createElement("code");
                code.textContent = part.slice(1, -1);
                block.appendChild(code);
            } else {
                block.appendChild(document.createTextNode(part));
            }
        });
        container.appendChild(block);
    });
}

async function miExplainMore() {
    const btn = miEl("mi-explain-more-btn");
    miClearNotice();
    btn.disabled = true;
    btn.textContent = "Loading...";
    try {
        const res = await authFetch("/mock-interview/explain-more", {
            method: "POST",
            body: { session_id: miState.sessionId }
        });
        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            miShowNotice("Could not fetch explanation: " + (err.detail || "Server error"));
            return;
        }
        const data = await res.json();
        const out = miEl("mi-explain-more-output");
        miAppendFormattedText(out, data.explanation);
        out.classList.add("mi-markdown-body");
        out.classList.remove("hidden");
    } catch (e) {
        console.error("Explain more error:", e);
        miShowNotice("Connection error fetching explanation.");
    } finally {
        btn.disabled = false;
        btn.textContent = "Explain More";
    }
}

function miGoNext() {
    miClearNotice();
    if (miState.lastDone) {
        miRenderSummary(miState.pendingSummary);
    } else if (miState.pendingNext) {
        miRenderQuestion(miState.pendingNext);
    }
}

function miRenderSummary(summary) {
    if (!summary) {
        miShowPanel("mi-mode-select");
        return;
    }
    miEl("mi-avg-score").textContent = summary.average_score ?? "Not assessed";
    const list = miEl("mi-summary-list");
    list.innerHTML = "";
    (summary.per_question || []).forEach((item, i) => {
        const div = document.createElement("div");
        div.className = "mi-summary-item";
        const heading = document.createElement("strong");
        heading.textContent = `Q${i + 1} · ${item.category} · ${item.difficulty || "intermediate"} · ${item.score}/10`;
        const question = document.createElement("p");
        question.textContent = item.question;
        div.append(heading, question);
        list.appendChild(div);
    });
    miShowPanel("mi-summary-body");
}

document.addEventListener("DOMContentLoaded", () => {
    const modal = miEl("mock-interview-modal");
    if (!modal) return;

    miEl("mi-close-btn").addEventListener("click", closeMockInterviewModal);

    document.querySelectorAll(".mi-mode-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
            miStartInterview(btn.getAttribute("data-mode"));
        });
    });

    miEl("mi-submit-btn").addEventListener("click", miSubmitAnswer);
    miEl("mi-explain-more-btn").addEventListener("click", miExplainMore);
    miEl("mi-next-btn").addEventListener("click", miGoNext);
    miEl("mi-restart-btn").addEventListener("click", () => {
        miShowPanel("mi-mode-select");
    });
});
