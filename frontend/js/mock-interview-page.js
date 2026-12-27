let miDomainsList = [];

function miFormatDate(iso) {
    if (!iso) return "";
    try {
        const d = new Date(iso);
        return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    } catch { return ""; }
}

function miUpdateActiveDomainUI() {
    const pill = document.getElementById("mi-active-domain-pill");
    const active = miDomainsList.find(d => d.slug === miState.domainSlug) || miDomainsList[0];
    if (active) miState.domainSlug = active.slug;
    if (pill) {
        pill.textContent = active ? `Focus: ${active.title || active.slug}` : "Focus: No domain selected";
    }
    document.querySelectorAll(".mi-domain-card").forEach(card => {
        const isSel = card.getAttribute("data-slug") === miState.domainSlug;
        card.classList.toggle("is-selected", isSel);
        card.setAttribute("aria-pressed", String(isSel));
    });
}

async function miLoadLastSession() {
    const titleEl = document.getElementById("mi-last-session-title");
    const metaEl = document.getElementById("mi-last-session-meta");
    const actionsEl = document.getElementById("mi-last-session-actions");
    if (!titleEl || !metaEl || !actionsEl) return;

    try {
        const [spokenRes, textRes, progressRes] = await Promise.allSettled([
            authFetch("/mock-interview/spoken/sessions"),
            authFetch("/mock-interview/sessions"),
            authFetch("/mock-interview/spoken/progress"),
        ]);
        const spokenList = spokenRes.status === "fulfilled" && spokenRes.value.ok ? await spokenRes.value.json().catch(() => []) : [];
        const textList = textRes.status === "fulfilled" && textRes.value.ok ? await textRes.value.json().catch(() => []) : [];
        const progressData = progressRes.status === "fulfilled" && progressRes.value.ok ? await progressRes.value.json().catch(() => null) : null;
        const deltaEl = document.getElementById("mi-spoken-delta");
        if (deltaEl && progressData?.delta?.headline) {
            deltaEl.textContent = `Trend (${progressData.delta.sessions_compared} rounds): ${progressData.delta.headline}`;
            deltaEl.classList.remove("hidden");
        } else if (deltaEl) {
            deltaEl.textContent = "";
            deltaEl.classList.add("hidden");
        }

        const candidates = [];
        if (Array.isArray(spokenList) && spokenList.length) {
            const latestSpoken = spokenList[0];
            candidates.push({
                kind: "spoken",
                ts: new Date(latestSpoken.created_at || 0).getTime() || 0,
                data: latestSpoken,
            });
        }
        if (Array.isArray(textList) && textList.length) {
            const latestText = textList[0];
            candidates.push({
                kind: "text",
                ts: new Date(latestText.updated_at || 0).getTime() || 0,
                data: latestText,
            });
        }

        actionsEl.replaceChildren();
        if (!candidates.length) {
            titleEl.textContent = "No interview sessions recorded yet.";
            metaEl.textContent = "Pick any mode below to complete your first round—your scores, transcript notes, and resume button will appear here.";
            const quickBtn = document.createElement("button");
            quickBtn.type = "button";
            quickBtn.className = "btn-secondary";
            quickBtn.textContent = "Try Voice Studio →";
            quickBtn.addEventListener("click", () => {
                window.openSpokenStudioPreset?.({ domainSlug: miState.domainSlug, interviewType: "technical", proctorMode: "practice" });
            });
            actionsEl.appendChild(quickBtn);
            return;
        }

        candidates.sort((a, b) => b.ts - a.ts);
        const top = candidates[0];
        if (top.kind === "spoken") {
            const s = top.data;
            const trackLabel = (s.interview_type || "technical").replace(/^\w/, c => c.toUpperCase());
            const statusLabel = s.status === "completed" ? "Completed" : s.status === "ended" ? "Ended" : "In progress";
            const proctorLabel = s.proctored ? "Formal Interview" : "Practice mode";
            titleEl.textContent = `${trackLabel} Spoken Round · ${s.domain || s.domain_slug || "Interview"}`;
            const parts = [statusLabel, proctorLabel];
            if (typeof s.answered === "number") parts.push(`${s.answered}/${s.num_questions || 5} stages`);
            if (typeof s.average_score === "number") parts.push(`Avg ${s.average_score}/10`);
            const when = miFormatDate(s.created_at);
            if (when) parts.push(when);
            metaEl.textContent = parts.join(" · ");

            const resumeBtn = document.createElement("button");
            resumeBtn.type = "button";
            resumeBtn.className = "btn-primary";
            resumeBtn.textContent = s.status === "active" ? "Resume session →" : "Open review & studio →";
            resumeBtn.addEventListener("click", () => {
                window.openSpokenStudioPreset?.({
                    domainSlug: s.domain_slug || miState.domainSlug,
                    interviewType: s.interview_type || "technical",
                    proctorMode: s.proctored ? "exam" : "practice",
                    selectSessionId: s.session_id,
                });
            });
            actionsEl.appendChild(resumeBtn);
        } else {
            const t = top.data;
            const modeLabel = (t.mode || "mixed").toUpperCase();
            titleEl.textContent = `Written ${modeLabel} Round · ${t.domain_slug || "Workspace"}`;
            const parts = [t.status === "completed" ? "Completed" : t.status === "ended" ? "Ended" : "Active"];
            parts.push(`${t.answered || 0}/${t.total_questions || 5} answered`);
            if (typeof t.average_score === "number") parts.push(`Avg ${t.average_score}/10`);
            const when = miFormatDate(t.updated_at);
            if (when) parts.push(when);
            metaEl.textContent = parts.join(" · ");

            const startAnotherBtn = document.createElement("button");
            startAnotherBtn.type = "button";
            startAnotherBtn.className = "btn-secondary";
            startAnotherBtn.textContent = "Start fresh round →";
            startAnotherBtn.addEventListener("click", () => {
                if (!miState.domainSlug && t.domain_slug) miState.domainSlug = t.domain_slug;
                miStartInterview(t.mode || "mixed");
            });
            actionsEl.appendChild(startAnotherBtn);
        }
    } catch {
        titleEl.textContent = "Recent sessions unavailable.";
        metaEl.textContent = "Choose any format below to begin a fresh practice interview.";
    }
}

async function miPageLoadDomains() {
    miShowPanel("mi-loading");
    try {
        const res = await authFetch("/domains/with-details");
        if (!res.ok) {
            console.error("Failed to load domains with details");
            miShowPanel("mi-domain-select");
            return;
        }
        const domains = await res.json();
        miDomainsList = Array.isArray(domains) ? domains : [];
        const grid = document.getElementById("mi-domain-grid");
        const empty = document.getElementById("mi-domain-empty");
        grid.innerHTML = "";

        if (!miDomainsList.length) {
            empty.classList.remove("hidden");
            miUpdateActiveDomainUI();
            miShowPanel("mi-domain-select");
            return;
        }
        empty.classList.add("hidden");
        if (!miState.domainSlug) miState.domainSlug = miDomainsList[0].slug;

        miDomainsList.forEach((domain) => {
            const card = document.createElement("button");
            card.type = "button";
            card.className = "mi-domain-card";
            card.setAttribute("data-slug", domain.slug);
            const title = document.createElement("h3");
            title.textContent = domain.title || domain.slug;
            const description = document.createElement("p");
            description.textContent = domain.description || "";
            const hint = document.createElement("span");
            hint.className = "mi-domain-cta";
            hint.textContent = "Configure text or spoken options →";
            card.append(title, description, hint);
            card.addEventListener("click", () => {
                miState.domainSlug = domain.slug;
                miUpdateActiveDomainUI();
                miPageShowModeStep();
            });
            grid.appendChild(card);
        });

        miUpdateActiveDomainUI();
        miPageShowDomainStep();
        miShowPanel("mi-domain-select");
    } catch (e) {
        console.error("Error loading domains:", e);
        miShowPanel("mi-domain-select");
    }
}

function miPageShowDomainStep() {
    document.getElementById("mi-domain-grid-wrap").classList.remove("hidden");
    document.getElementById("mi-mode-grid-wrap").classList.add("hidden");
}

function miPageShowModeStep() {
    document.getElementById("mi-domain-grid-wrap").classList.add("hidden");
    document.getElementById("mi-mode-grid-wrap").classList.remove("hidden");
}

async function miPageEndInterviewNow() {
    const btn = document.getElementById("mi-end-btn");
    if (typeof miClearNotice === "function") miClearNotice();
    btn.disabled = true;
    btn.textContent = "Calculating score...";
    try {
        const res = await authFetch("/mock-interview/end", {
            method: "POST",
            body: { session_id: miState.sessionId }
        });
        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            const msg = "Could not end interview: " + (err.detail || "Server error");
            if (typeof miShowNotice === "function") miShowNotice(msg);
            return;
        }
        const data = await res.json();
        miRenderSummary(data.summary);
    } catch (e) {
        console.error("End interview error:", e);
        if (typeof miShowNotice === "function") miShowNotice("Connection error ending interview.");
    } finally {
        btn.disabled = false;
        btn.textContent = "End Interview Now & See Score";
    }
}

document.addEventListener("DOMContentLoaded", () => {
    Promise.allSettled([miPageLoadDomains(), miLoadLastSession()]);

    document.getElementById("mi-back-to-domains").addEventListener("click", () => {
        miPageShowDomainStep();
    });

    document.querySelectorAll(".mi-mode-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
            miStartInterview(btn.getAttribute("data-mode"));
        });
    });

    document.querySelectorAll(".mi-quick-text-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
            const mode = btn.getAttribute("data-quick-mode") || "technical";
            if (!miState.domainSlug && miDomainsList.length) {
                miState.domainSlug = miDomainsList[0].slug;
            }
            if (!miState.domainSlug) {
                if (typeof miShowNotice === "function") miShowNotice("No domain loaded yet to start a written interview.");
                return;
            }
            miStartInterview(mode);
        });
    });

    document.getElementById("mi-quick-voice")?.addEventListener("click", () => {
        window.openSpokenStudioPreset?.({ domainSlug: miState.domainSlug, interviewType: "technical", proctorMode: "practice" });
    });
    document.getElementById("mi-quick-hr")?.addEventListener("click", () => {
        window.openSpokenStudioPreset?.({ domainSlug: miState.domainSlug, interviewType: "hr", proctorMode: "practice" });
    });
    document.getElementById("mi-quick-exam")?.addEventListener("click", () => {
        window.openSpokenStudioPreset?.({ domainSlug: miState.domainSlug, interviewType: "panel", proctorMode: "exam" });
    });

    document.getElementById("mi-submit-btn").addEventListener("click", miSubmitAnswer);
    document.getElementById("mi-explain-more-btn").addEventListener("click", miExplainMore);
    document.getElementById("mi-next-btn").addEventListener("click", miGoNext);
    document.getElementById("mi-end-btn").addEventListener("click", miPageEndInterviewNow);

    document.getElementById("mi-restart-btn").addEventListener("click", () => {
        miPageShowModeStep();
        miShowPanel("mi-domain-select");
    });

    document.getElementById("mi-new-domain-btn").addEventListener("click", () => {
        miPageShowDomainStep();
        miShowPanel("mi-domain-select");
    });

    document.querySelectorAll(".mi-load-projects-btn").forEach((btn) => {
        btn.addEventListener("click", async () => {
            const targetId = btn.getAttribute("data-target");
            const textarea = targetId ? document.getElementById(targetId) : null;
            if (!textarea || btn.disabled) return;
            const prev = btn.textContent;
            btn.disabled = true;
            btn.textContent = "Loading…";
            try {
                const res = await authFetch("/resume/projects");
                const data = res.ok ? await res.json().catch(() => ({})) : {};
                const list = Array.isArray(data.projects) ? data.projects : [];
                if (!list.length) {
                    if (typeof miShowNotice === "function") miShowNotice("No projects saved yet — generate a resume in Resume Studio first to link your project portfolio.");
                    return;
                }
                const summary = list.map((p) => {
                    const tech = Array.isArray(p.technologies) && p.technologies.length ? ` [${p.technologies.join(", ")}]` : "";
                    return `${p.title}${tech}: ${p.description}`;
                }).join("\n").slice(0, 4000);
                textarea.value = summary;
                if (typeof miClearNotice === "function") miClearNotice();
            } catch {
                if (typeof miShowNotice === "function") miShowNotice("Could not load saved Resume Studio projects.");
            } finally {
                btn.disabled = false;
                btn.textContent = prev;
            }
        });
    });
});
